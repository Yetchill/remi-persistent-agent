//! Native transport. A lost response is never retried: the tool may already have run.
use crate::window;
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, PermissionsExt},
        net::UnixStream,
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

pub struct Desktop {
    pub root: PathBuf,
    source: PathBuf,
    startup: Mutex<()>,
    ready: Mutex<Option<String>>,
    _lock: fs::File,
}

fn python(source: &Path) -> io::Result<PathBuf> {
    let home = PathBuf::from(env::var_os("HOME").unwrap_or_default());
    [
        env::var_os("REMI_PYTHON").map(PathBuf::from),
        Some(source.join(".venv/bin/python")),
        Some(home.join(".local/bin/python3.12")),
        Some("/opt/homebrew/bin/python3.12".into()),
        Some("/usr/local/bin/python3.12".into()),
    ]
    .into_iter()
    .flatten()
    .find(|p| p.is_absolute() && p.is_file())
    .ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotFound,
            "请安装 Python 3.12 或设置 REMI_PYTHON",
        )
    })
}

impl Desktop {
    pub fn open(root: PathBuf, source: PathBuf) -> io::Result<Self> {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&root)?;
        let meta = root.metadata()?;
        if meta.permissions().mode() & 0o077 != 0
            || meta.uid() != fs::metadata(env::var_os("HOME").unwrap_or_default())?.uid()
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Remi 数据目录必须为个人私有目录",
            ));
        }
        let lock = fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(root.join("desktop.lock"))?;
        lock.try_lock()
            .map_err(|_| io::Error::new(io::ErrorKind::AlreadyExists, "Remi 已运行"))?;
        Ok(Self {
            root,
            source,
            startup: Mutex::new(()),
            ready: Mutex::new(None),
            _lock: lock,
        })
    }

    fn connect(&self) -> io::Result<UnixStream> {
        let path = self.root.join("agent.sock");
        let _guard = self
            .startup
            .lock()
            .map_err(|_| io::Error::other("启动锁异常"))?;
        match UnixStream::connect(&path) {
            Ok(stream) => return Ok(stream),
            Err(e)
                if matches!(
                    e.kind(),
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
                ) => {}
            Err(e) => return Err(e),
        }
        let mut child = Command::new(python(&self.source)?)
            .args([
                "-I",
                "-B",
                "-c",
                "import sys; sys.path.insert(0,sys.argv[1]); from remi.server import main; main()",
            ])
            .arg(&self.source)
            .env("REMI_HOME", &self.root)
            .current_dir(&self.root)
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        thread::spawn(move || {
            let _ = child.wait();
        });
        for _ in 0..100 {
            thread::sleep(Duration::from_millis(30));
            if let Ok(stream) = UnixStream::connect(&path) {
                return Ok(stream);
            }
        }
        Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "无法启动 Python 服务",
        ))
    }

    pub fn rpc(&self, cmd: &str, args: Value) -> Result<Value, String> {
        self.exchange(cmd, args, None)
    }

    fn exchange(
        &self,
        cmd: &str,
        args: Value,
        desktop: Option<&AppHandle>,
    ) -> Result<Value, String> {
        let mut stream = self.connect().map_err(|e| e.to_string())?;
        let send = || "服务连接中断，请检查操作结果".to_owned();
        stream
            .set_read_timeout(Some(Duration::from_secs(match cmd {
                "codex_models" => 320,
                "chat" | "heartbeat" => 180,
                "tick" | "ack" => 5,
                _ => 175,
            })))
            .map_err(|_| send())?;
        stream
            .set_write_timeout(Some(Duration::from_secs(5)))
            .map_err(|_| send())?;
        let mut data = serde_json::to_vec(&json!({"cmd":cmd,"args":args})).map_err(|_| send())?;
        data.push(b'\n');
        stream.write_all(&data).map_err(|_| send())?;
        let receive = |socket: &UnixStream| -> Result<Value, String> {
            let mut reply = String::new();
            BufReader::new(socket.take(8388610))
                .read_line(&mut reply)
                .map_err(|_| send())?;
            if !reply.ends_with('\n') {
                return Err(send());
            }
            serde_json::from_str(&reply).map_err(|_| send())
        };
        let mut response = receive(&stream)?;
        if cmd == "heartbeat" && response["check"] == "visible" {
            let app = desktop.ok_or_else(send)?;
            let visible = window::is_chat_bubble_visible(app.clone()).unwrap_or(true);
            writeln!(stream, "{}", json!({"visible":visible})).map_err(|_| send())?;
            response = receive(&stream)?;
        }
        if let Some(error) = response["error"].as_str() {
            return Err(error.to_owned());
        }
        Ok(response["value"].take())
    }

    pub fn get_active_pet_pack_id(&self) -> Result<String, String> {
        self.rpc("get_pack", json!({}))?
            .as_str()
            .map(String::from)
            .ok_or("无效外观".into())
    }
    pub fn set_active_pet_pack_id(&self, id: &str) -> Result<(), String> {
        self.rpc("set_pack", json!({"id":id})).map(|_| ())
    }
}

#[tauri::command]
pub fn set_reminder_ui_ready(
    state: tauri::State<'_, Desktop>,
    registration_id: String,
    ready: bool,
) -> Result<(), String> {
    let mut current = state.ready.lock().map_err(|_| "提醒状态异常")?;
    if ready {
        *current = Some(registration_id)
    } else if current.as_ref() == Some(&registration_id) {
        *current = None
    }
    Ok(())
}

fn tick(app: &AppHandle, pending_ack: &mut Option<Value>) -> Result<(), String> {
    let state = app.state::<Desktop>();
    // If Python died after a bubble opened, retry only its acknowledgement.
    if let Some(ack) = pending_ack.as_ref() {
        state.rpc("ack", ack.clone())?;
        *pending_ack = None;
    }
    let ready = || state.ready.lock().is_ok_and(|r| r.is_some());
    let visible = window::is_chat_bubble_visible(app.clone())?;
    let next = state.rpc("tick", json!({"visible":visible,"ready":ready()}))?;
    if let Some(item) = next.get("reminder") {
        let title = item["title"].as_str().ok_or("无效提醒")?;
        let duration = (3200 + title.chars().count() as u64 * 85).clamp(5000, 20000);
        let shown = ready()
            && matches!(
                window::open_reminder_bubble(app.clone(), format!("⏰ {title}"), duration),
                Ok(Some(_))
            );
        let ack = json!({"id":item["id"],"token":item["deliveryClaimedAt"],"shown":shown});
        *pending_ack = Some(ack.clone());
        state.rpc("ack", ack)?;
        *pending_ack = None;
    } else if next["heartbeat"] == true {
        app.emit_to(
            "pet-window",
            "run-agent-heartbeat",
            json!({"source":"scheduler","gateMode":"production"}),
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn start(app: &AppHandle) -> io::Result<()> {
    let root = env::var_os("REMI_HOME").map(PathBuf::from).unwrap_or(
        app.path()
            .home_dir()
            .map_err(io::Error::other)?
            .join("Library/Application Support/RemiAgent"),
    );
    let resources = app.path().resource_dir().map_err(io::Error::other)?;
    let source = if cfg!(debug_assertions) && !resources.ends_with("Resources") {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .to_path_buf()
    } else {
        resources.join("agent-runtime")
    };
    app.manage(Desktop::open(root, source)?);
    let handle = app.clone();
    thread::spawn(move || {
        let mut pending_ack = None;
        loop {
            let delay = if tick(&handle, &mut pending_ack).is_ok() {
                1
            } else {
                4
            };
            thread::sleep(Duration::from_secs(delay));
        }
    });
    Ok(())
}

pub fn forward(invoke: tauri::ipc::Invoke<tauri::Wry>) -> bool {
    use tauri::ipc::{InvokeBody, InvokeError};
    let web = invoke.message.webview();
    let cmd = invoke.message.command().to_owned();
    let InvokeBody::Json(mut args) = invoke.message.payload().clone() else {
        return false;
    };
    let allowed = match cmd.as_str() {
        "chat"
        | "heartbeat"
        | "app_started"
        | "app_closing"
        | "pet_click"
        | "pet_drag"
        | "clear_current_conversation" => web.label() == "pet-window",
        "get_recent_messages"
        | "get_pet_state"
        | "update_pet_state"
        | "get_app_settings"
        | "update_app_settings"
        | "get_provider_catalog"
        | "get_soul"
        | "report_heartbeat_stage"
        | "set_active_model" => true,
        "get_runtime_overview"
        | "get_heartbeat_diagnostics"
        | "get_memory_viewer"
        | "get_memory_detail"
        | "edit_memory"
        | "delete_memory"
        | "archive_memory"
        | "restore_memory"
        | "pin_memory"
        | "consolidate_memories"
        | "update_soul"
        | "get_relationship_summary"
        | "retrieve_memories"
        | "request_log"
        | "request_detail"
        | "set_log_bodies"
        | "clear_request_log"
        | "list_provider_models"
        | "codex_models"
        | "cancel_codex_login"
        | "save_provider"
        | "set_provider_credential"
        | "replace_provider_credential"
        | "remove_provider_credential"
        | "delete_provider"
        | "export_companion_profile"
        | "preview_companion_profile"
        | "import_companion_profile"
        | "create_note"
        | "update_note"
        | "delete_note"
        | "search_notes"
        | "create_task_item"
        | "list_task_items"
        | "set_task_item_status"
        | "delete_task_item" => web.label() == "settings-window",
        _ => false,
    };
    if !allowed {
        return false;
    }
    let app = web.app_handle().clone();
    invoke.resolver.respond_async(async move {
        tauri::async_runtime::spawn_blocking(move || {
            if cmd == "heartbeat" {
                args["visible"] = json!(window::is_chat_bubble_visible(app.clone())?);
                if !cfg!(debug_assertions) {
                    args["force"] = json!(false);
                }
            }
            if cmd == "update_app_settings" && !cfg!(debug_assertions) {
                args["settings"]["heartbeatDevMode"] = json!(false);
            }
            app.state::<Desktop>().exchange(&cmd, args, Some(&app))
        })
        .await
        .map_err(|_| InvokeError::from("通信任务失败"))?
        .map_err(InvokeError::from)
    });
    true
}
