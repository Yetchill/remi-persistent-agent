use super::{Database, schema};
use crate::{
    memory::NewMemory,
    pet_state::PetStatePatch,
    provider::{ModelConfig, ProviderConfig},
    trace::LlmCallTrace,
    working_memory::WorkingMessage,
};
use uuid::Uuid;

#[test]
fn new_profile_is_stationary_and_old_movement_preference_survives_reopen() {
    let dir = std::env::temp_dir().join(format!("remi-motion-{}.sqlite3", Uuid::new_v4()));
    {
        let db = Database::open(&dir).unwrap();
        let mut settings = db.get_app_settings().unwrap();
        assert!(!settings.auto_wander);
        settings.auto_wander = true;
        db.save_app_settings(&settings).unwrap();
        db.conn()
            .execute("UPDATE pet_state SET energy=41,boredom=72,x=150", [])
            .unwrap();
    }
    {
        let db = Database::open(&dir).unwrap();
        assert!(db.get_app_settings().unwrap().auto_wander);
        let saved = db
            .update_pet_state(&PetStatePatch {
                opacity: Some(0.8),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(saved.x, 150);
        let json = serde_json::to_value(saved).unwrap();
        assert!(json.get("energy").is_none() && json.get("boredom").is_none());
        let legacy: (f64, f64) = db
            .conn()
            .query_row("SELECT energy,boredom FROM pet_state", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(legacy, (41.0, 72.0));
    }
    let _ = std::fs::remove_file(dir);
}

#[test]
fn request_history_is_bounded_on_read_and_clears_independently() {
    let db = Database::in_memory().unwrap();
    db.create_note("keep this note").unwrap();
    db.persist_message(&WorkingMessage {
        id: "m".into(),
        role: "user".into(),
        content: "hello".into(),
        timestamp: 1,
    })
    .unwrap();
    for n in 0..55 {
        db.insert_llm_call(&LlmCallTrace {
            id: n.to_string(),
            event_id: "e".into(),
            provider: "local".into(),
            model: "test".into(),
            event_type: "USER_MESSAGE".into(),
            timestamp: n,
            request_json: if n == 54 {
                r#"{"body":"private"}"#.into()
            } else {
                "{}".into()
            },
            response_json: None,
            input_tokens: Some(100),
            output_tokens: None,
            latency_ms: 250,
            success: true,
            error: None,
        })
        .unwrap();
    }
    let entries = db.request_summaries().unwrap();
    assert_eq!(entries.len(), 50);
    assert_eq!(entries[0].id, "54");
    assert!(entries[0].has_body && !entries[1].has_body);
    assert!(!serde_json::to_string(&entries).unwrap().contains("private"));
    assert!(db.request_detail("54").unwrap().0.contains("private"));
    assert_eq!(db.clear_request_log().unwrap(), 55);
    assert!(db.request_summaries().unwrap().is_empty());
    assert!(db.request_detail("54").is_err());
    assert_eq!(db.get_recent_messages(12).unwrap().len(), 1);
    assert_eq!(db.search_notes("keep", 10).unwrap().len(), 1);
}

#[test]
fn next_deadline_ignores_todos_and_respects_a_delivery_in_progress() {
    let db = Database::in_memory().unwrap();
    db.create_task_item("todo", "not a reminder", Some(1))
        .unwrap();
    assert_eq!(db.next_reminder_at(30_000).unwrap(), None);
    db.create_task_item("reminder", "first", Some(200)).unwrap();
    let later = db.create_task_item("reminder", "later", Some(500)).unwrap();
    assert_eq!(db.next_reminder_at(30_000).unwrap(), Some(200));
    db.claim_next_due_reminder(210, 0).unwrap().unwrap();
    assert_eq!(db.next_reminder_at(30_000).unwrap(), Some(500));
    db.set_task_item_status(&later.id, "cancelled").unwrap();
    assert_eq!(db.next_reminder_at(30_000).unwrap(), Some(30_210));
}

#[test]
fn initializes_observability_tables() {
    let database = Database::in_memory().unwrap();
    let connection = database.conn();
    for table in [
        "agent_events",
        "agent_actions",
        "llm_calls",
        "pet_state",
        "conversations",
        "messages",
        "memories",
        "memory_relations",
        "memory_operations",
        "app_settings",
        "providers",
        "provider_models",
        "provider_selection",
    ] {
        let count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [table],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "missing table {table}");
    }
}

#[test]
fn persists_validated_pet_state() {
    let database = Database::in_memory().unwrap();
    let state = database
        .update_pet_state(&PetStatePatch {
            opacity: Some(2.0),
            mood: Some("curious".to_string()),
            x: Some(840),
            ..PetStatePatch::default()
        })
        .unwrap();
    assert_eq!(state.opacity, 1.0);
    assert_eq!(state.mood, "curious");
    assert_eq!(database.get_pet_state().unwrap().x, 840);
}

#[test]
fn persists_working_memory_in_chronological_order() {
    let database = Database::in_memory().unwrap();
    for (id, timestamp) in [("later", 20), ("earlier", 10)] {
        database
            .persist_message(&WorkingMessage {
                id: id.to_string(),
                role: "user".to_string(),
                content: id.to_string(),
                timestamp,
            })
            .unwrap();
    }
    let messages = database.get_recent_messages(10).unwrap();
    assert_eq!(messages[0].id, "earlier");
    assert_eq!(messages[1].id, "later");
}

#[test]
fn clears_working_conversation_without_deleting_long_term_memory() {
    let database = Database::in_memory().unwrap();
    database
        .persist_message(&WorkingMessage {
            id: "recent-message".to_string(),
            role: "user".to_string(),
            content: "temporary chat".to_string(),
            timestamp: 10,
        })
        .unwrap();
    database
        .insert_memory(&NewMemory {
            id: "durable-memory".to_string(),
            kind: "semantic".to_string(),
            content: "User prefers tea".to_string(),
            importance: 0.8,
            confidence: 1.0,
            created_at: 10,
            valid_from: None,
            valid_to: None,
            source_type: "user_explicit".to_string(),
            source_ref: Some("test".to_string()),
        })
        .unwrap();

    assert_eq!(database.clear_current_conversation(20).unwrap(), 1);
    assert!(database.get_recent_messages(10).unwrap().is_empty());
    assert_eq!(
        database.get_memory("durable-memory").unwrap().status,
        "active"
    );
}

#[test]
fn persists_multiple_providers_models_and_active_selection() {
    let database = Database::in_memory().unwrap();
    for provider_id in ["openai", "deepseek"] {
        database
            .save_provider(&ProviderConfig {
                id: provider_id.to_string(),
                display_name: provider_id.to_string(),
                provider_type: "openai-compatible".to_string(),
                base_url: format!("https://{provider_id}.example/v1"),
                enabled: true,
                credential_configured: false,
                models: vec![
                    ModelConfig {
                        id: format!("{provider_id}-chat"),
                        display_name: "Chat".to_string(),
                        model_id: "chat-model".to_string(),
                        enabled: true,
                    },
                    ModelConfig {
                        id: format!("{provider_id}-reasoner"),
                        display_name: "Reasoner".to_string(),
                        model_id: "reasoner-model".to_string(),
                        enabled: true,
                    },
                ],
            })
            .unwrap();
    }
    database
        .set_active_model("deepseek", "deepseek-reasoner")
        .unwrap();

    let catalog = database.load_provider_catalog().unwrap();
    assert_eq!(catalog.providers.len(), 2);
    assert!(
        catalog
            .providers
            .iter()
            .all(|provider| provider.models.len() == 2)
    );
    assert_eq!(catalog.active_provider_id.as_deref(), Some("deepseek"));
    assert_eq!(
        catalog.active_model_id.as_deref(),
        Some("deepseek-reasoner")
    );
}

#[test]
fn notes_reminders_and_todos_survive_database_reopen() {
    let path = std::env::temp_dir().join(format!("remi-items-{}.sqlite3", Uuid::new_v4()));
    let note_id;
    let reminder_id;
    {
        let database = Database::open(&path).unwrap();
        note_id = database.create_note("继续看 Agentic RL survey").unwrap().id;
        reminder_id = database
            .create_task_item("reminder", "晚上十点看论文", Some(2_000_000))
            .unwrap()
            .id;
        database
            .create_task_item("todo", "整理阅读笔记", None)
            .unwrap();
    }
    {
        let database = Database::open(&path).unwrap();
        let notes = database.search_notes("Agentic RL", 10).unwrap();
        assert_eq!(notes[0].id, note_id);
        let reminders = database.list_task_items(Some("reminder"), false).unwrap();
        assert_eq!(reminders[0].id, reminder_id);
        assert_eq!(reminders[0].due_at, Some(2_000_000));
        assert_eq!(
            database.list_task_items(Some("todo"), false).unwrap().len(),
            1
        );
        assert_eq!(
            database
                .set_task_item_status(&reminder_id, "done")
                .unwrap()
                .status,
            "done"
        );
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn pending_and_overdue_reminders_recover_across_reopen_without_repeating() {
    let path = std::env::temp_dir().join(format!("remi-scheduler-{}.sqlite3", Uuid::new_v4()));
    let reminder_id;
    {
        let database = Database::open(&path).unwrap();
        reminder_id = database
            .create_task_item("reminder", "二十分钟后喝水", Some(1_200_000))
            .unwrap()
            .id;
        assert!(
            database
                .claim_next_due_reminder(1_199_999, 0)
                .unwrap()
                .is_none()
        );
    }
    {
        let database = Database::open(&path).unwrap();
        let claimed = database
            .claim_next_due_reminder(1_300_000, 0)
            .unwrap()
            .unwrap();
        assert_eq!(claimed.id, reminder_id);
        assert_eq!(claimed.status, "pending");
        let token = claimed.delivery_claimed_at.unwrap();
        assert!(
            database
                .finish_reminder_delivery(&reminder_id, token, 1_300_001)
                .unwrap()
        );
    }
    {
        let database = Database::open(&path).unwrap();
        assert!(
            database
                .claim_next_due_reminder(2_000_000, 0)
                .unwrap()
                .is_none()
        );
        let delivered = database
            .list_task_items(Some("reminder"), true)
            .unwrap()
            .into_iter()
            .find(|item| item.id == reminder_id)
            .unwrap();
        assert_eq!(delivered.status, "done");
        assert_eq!(delivered.delivered_at, Some(1_300_001));
    }
    let _ = std::fs::remove_file(path);
}

#[test]
fn cancellation_invalidates_an_in_flight_delivery_lease() {
    let database = Database::in_memory().unwrap();
    let reminder = database
        .create_task_item("reminder", "刚才创建的提醒", Some(1_000))
        .unwrap();
    let claimed = database.claim_next_due_reminder(2_000, 0).unwrap().unwrap();
    let token = claimed.delivery_claimed_at.unwrap();

    assert_eq!(
        database
            .set_task_item_status(&reminder.id, "cancelled")
            .unwrap()
            .status,
        "cancelled"
    );
    assert!(
        !database
            .finish_reminder_delivery(&reminder.id, token, 2_001)
            .unwrap()
    );
    assert!(
        database
            .claim_next_due_reminder(3_000, 0)
            .unwrap()
            .is_none()
    );
}

#[test]
fn abandoned_claim_only_recovers_after_its_lease_expires() {
    let database = Database::in_memory().unwrap();
    let reminder = database
        .create_task_item("reminder", "重启后补发", Some(1_000))
        .unwrap();
    let first = database.claim_next_due_reminder(2_000, 0).unwrap().unwrap();
    assert_eq!(first.id, reminder.id);
    assert!(
        database
            .claim_next_due_reminder(31_999, 1_999)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        database
            .claim_next_due_reminder(32_000, 2_000)
            .unwrap()
            .unwrap()
            .id,
        reminder.id
    );
}

#[test]
fn migrates_the_legacy_enabled_heartbeat_but_blocked_speech_state_once() {
    let database = Database::in_memory().unwrap();
    {
        let connection = database.conn();
        connection
            .execute(
                "UPDATE app_settings SET agent_heartbeat = 1, proactive_interaction = 0",
                [],
            )
            .unwrap();
        connection
            .execute(
                "DELETE FROM agent_metadata WHERE key = 'heartbeat_proactive_migration_v2'",
                [],
            )
            .unwrap();
    }
    schema::initialize(&mut database.conn()).unwrap();
    assert!(database.get_app_settings().unwrap().proactive_interaction);

    let mut settings = database.get_app_settings().unwrap();
    settings.proactive_interaction = false;
    database.save_app_settings(&settings).unwrap();
    schema::initialize(&mut database.conn()).unwrap();
    assert!(!database.get_app_settings().unwrap().proactive_interaction);
}

#[test]
fn older_tables_gain_missing_columns_without_overwriting_saved_preferences() {
    let mut conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE app_settings (
            id INTEGER PRIMARY KEY, pet_name TEXT, pet_size TEXT, auto_wander INTEGER,
            wander_interval_seconds INTEGER, movement_speed TEXT,
            proactive_interaction INTEGER, agent_heartbeat INTEGER
        );
        INSERT INTO app_settings VALUES (1, '旧名字', 'small', 1, 60, 'slow', 0, 0);
        CREATE TABLE task_items (
            id TEXT PRIMARY KEY, kind TEXT, title TEXT, due_at INTEGER,
            status TEXT, created_at INTEGER, updated_at INTEGER
        );
        INSERT INTO task_items VALUES ('old', 'reminder', '喝水', 42, 'pending', 1, 1);",
    )
    .unwrap();
    schema::initialize(&mut conn).unwrap();
    schema::initialize(&mut conn).unwrap();
    let db = Database {
        connection: std::sync::Mutex::new(conn),
    };
    let settings = db.get_app_settings().unwrap();
    assert_eq!(settings.pet_name, "旧名字");
    assert!(settings.auto_wander);
    assert!(!settings.agent_heartbeat);
    assert_eq!(settings.quiet_hours_start, "23:00");
    let task = db.claim_next_due_reminder(42, 0).unwrap().unwrap();
    assert_eq!(task.id, "old");
    assert_eq!(task.delivery_claimed_at, Some(42));
}

#[test]
fn concurrent_connections_cannot_both_claim_the_same_reminder() {
    let path = std::env::temp_dir().join(format!("remi-claim-{}.sqlite3", Uuid::new_v4()));
    let first = Database::open(&path).unwrap();
    let second = Database::open(&path).unwrap();
    let reminder = first
        .create_task_item("reminder", "喝水", Some(100))
        .unwrap();
    let start = std::sync::Barrier::new(2);
    let claimed = std::thread::scope(|scope| {
        let workers = [first, second].map(|db| {
            let barrier = &start;
            scope.spawn(move || {
                barrier.wait();
                db.claim_next_due_reminder(200, 0)
                    .unwrap()
                    .map(|task| task.id)
            })
        });
        workers
            .into_iter()
            .filter_map(|worker| worker.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(claimed, [reminder.id]);
    let _ = std::fs::remove_file(path);
}

#[test]
fn note_and_task_writes_validate_and_return_the_persisted_row() {
    let db = Database::in_memory().unwrap();
    assert!(db.create_note("  ").is_err());
    let note = db.create_note("  原文  ").unwrap();
    assert_eq!(note.content, "原文");
    assert!(db.update_note(&note.id, " ").is_err());
    let updated = db.update_note(&note.id, &"水".repeat(10_001)).unwrap();
    assert_eq!(updated.created_at, note.created_at);
    assert_eq!(updated.content.chars().count(), 10_000);
    assert_eq!(
        db.search_notes("水", 2).unwrap()[0].content,
        updated.content
    );
    assert!(matches!(
        db.update_note("missing", "x"),
        Err(rusqlite::Error::QueryReturnedNoRows)
    ));
    assert!(matches!(
        db.set_task_item_status("missing", "done"),
        Err(rusqlite::Error::QueryReturnedNoRows)
    ));
}

#[test]
fn a_failed_replacement_rolls_back_the_new_fact() {
    let db = Database::in_memory().unwrap();
    let draft = NewMemory {
        id: "new".to_owned(),
        kind: "semantic".to_owned(),
        content: "A fact".to_owned(),
        importance: 0.6,
        confidence: 1.0,
        created_at: 42,
        valid_from: None,
        valid_to: None,
        source_type: "user_explicit".to_owned(),
        source_ref: None,
    };
    assert!(db.supersede_memory("missing", &draft, false).is_err());
    assert!(db.list_active_memories().unwrap().is_empty());
    assert!(db.list_memory_relations().unwrap().is_empty());
}
