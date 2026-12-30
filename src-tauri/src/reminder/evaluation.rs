//! Stdio adapter for the opt-in Agent evaluation. All files are rooted in a
//! fresh temporary directory. No window, configured account or scheduler runs.
use super::{Database, ReminderState, dispatch_due_once_if_ready};
use crate::memory::{self, MemoryCandidate};
use serde_json::{Value, from_value, json};
use std::{
    fs,
    io::{self, BufRead, Write},
    path::PathBuf,
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct Sandbox {
    dir: PathBuf,
    db: Option<Database>,
    reminders: ReminderState,
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        self.db.take();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

impl Sandbox {
    fn new() -> Result<Self> {
        let dir = std::env::temp_dir().join(format!("remi-eval-{}", Uuid::new_v4()));
        fs::create_dir(&dir)?;
        let db = Database::open(dir.join("data"))?;
        Ok(Self {
            dir,
            db: Some(db),
            reminders: ReminderState::new(),
        })
    }

    fn handle(&mut self, request: &Value) -> Result<Value> {
        let cmd = request["cmd"].as_str().ok_or("missing command")?;
        let a = &request["args"];
        let now = request["now"].as_i64().ok_or("missing clock")?;
        crate::TEST_TIME_MS.set(Some(now));
        if matches!(cmd, "reset" | "save" | "restore") {
            // Close the last connection before cloning a file so SQLite checkpoints its WAL.
            self.db.take();
            let file = self.dir.join("data");
            let checkpoint = self
                .dir
                .join(format!("snapshot-{}", a["index"].as_u64().unwrap_or(0)));
            match cmd {
                "reset" => fs::remove_file(&file)?,
                "save" => {
                    fs::copy(&file, &checkpoint)?;
                }
                "restore" => {
                    fs::copy(&checkpoint, &file)?;
                }
                _ => {}
            }
            self.db = Some(Database::open(file)?);
            self.reminders = ReminderState::new();
            return Ok(Value::Null);
        }
        let db = self.db.as_ref().ok_or("no database")?;
        let text = |key: &str| a[key].as_str().ok_or("missing string argument");
        let limit = a["limit"].as_u64().unwrap_or(6) as usize;
        Ok(match cmd {
            "snapshot" => json!({
                "memories":db.list_memories(None,None)?,
                "relations":db.list_memory_relations()?,
                "messages":db.get_recent_messages(100)?,
                "tasks":db.list_task_items(None,true)?,
                "notes":db.search_notes("",50)?,
                "pet":db.get_pet_state()?,
            }),
            "get_recent_messages" => json!(db.get_recent_messages(limit)?),
            "persist_message" => json!(db.persist_message(&from_value(a["message"].clone())?)?),
            "clear_current_conversation" => json!(db.clear_current_conversation(now)?),
            "get_pet_state" => json!(db.get_pet_state()?),
            "update_pet_state" => json!(db.update_pet_state(&from_value(a["patch"].clone())?)?),
            "get_app_settings" => json!(db.get_app_settings()?),
            "update_app_settings" => {
                json!(db.save_app_settings(&from_value(a["settings"].clone())?)?)
            }
            "trace_event" => json!(db.insert_event(&from_value(a["trace"].clone())?)?),
            "trace_action" => json!(db.insert_action(&from_value(a["trace"].clone())?)?),
            "get_recent_proactive_speech_timestamps" => {
                json!(db.get_recent_proactive_speech_timestamps(now - 21_600_000)?)
            }
            "write_memory" => {
                let mut candidate: MemoryCandidate = from_value(a["candidate"].clone())?;
                candidate.occurred_at = Some(now);
                json!(memory::write_candidate(db, candidate)?)
            }
            "retrieve_memories" => json!(memory::retrieve(db, text("query")?, limit, now)?),
            "get_relationship_summary" => json!(
                db.list_active_memories()?
                    .into_iter()
                    .filter(|m| m.kind == "relationship")
                    .take(3)
                    .map(|m| m.content)
                    .collect::<Vec<_>>()
                    .join("; ")
            ),
            "edit_memory" => json!(memory::user_edit(
                db,
                text("memoryId")?,
                from_value(a["edit"].clone())?,
                now
            )?),
            "get_memory_detail" => json!(memory::detail(db, text("memoryId")?)?),
            "consolidate_memories" => json!(memory::consolidate(db, now)?),
            "create_note" => json!(db.create_note(text("content")?)?),
            "search_notes" => json!(db.search_notes(text("query")?, limit.clamp(1, 50))?),
            "update_note" => json!(db.update_note(text("id")?, text("content")?)?),
            "delete_note" => json!(db.delete_note(text("id")?)?),
            "create_task_item" => {
                json!(db.create_task_item(text("kind")?, text("title")?, a["dueAt"].as_i64())?)
            }
            "list_task_items" => json!(db.list_task_items(
                a["kind"].as_str(),
                a["includeCompleted"].as_bool().unwrap_or(false)
            )?),
            "set_task_item_status" => json!(db.set_task_item_status(text("id")?, text("status")?)?),
            "delete_task_item" => json!(db.delete_task_item(text("id")?)?),
            "dispatch" => {
                self.reminders
                    .set_ui_ready("eval".into(), a["ready"] == true)?;
                let mut shown = Vec::new();
                let outcome = dispatch_due_once_if_ready(db, &self.reminders, now, |title, _| {
                    let tasks = db
                        .list_task_items(Some("reminder"), false)
                        .map_err(|e| e.to_string())?;
                    let claimed = tasks
                        .iter()
                        .find(|t| t.delivery_claimed_at == Some(now))
                        .ok_or("missing claim")?;
                    shown.push(json!({"title":title,"id":claimed.id,"claimedAt":now}));
                    Ok(true)
                })?;
                json!({"outcome":format!("{outcome:?}"),"callback":shown})
            }
            _ => return Err(format!("unsupported evaluation command {cmd}").into()),
        })
    }
}

#[test]
#[ignore = "Driven over stdin by npm run eval:agent"]
fn stdio() -> Result<()> {
    let mut sandbox = Sandbox::new()?;
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let request: Value = serde_json::from_str(&line?)?;
        let result = match sandbox.handle(&request) {
            Ok(value) => json!({"value":value}),
            Err(error) => json!({"error":error.to_string()}),
        };
        writeln!(out, "REMI_EVAL {result}")?;
        out.flush()?;
    }
    Ok(())
}
