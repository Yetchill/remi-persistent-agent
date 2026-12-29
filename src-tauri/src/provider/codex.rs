//! Codex owns OAuth, the loopback callback and session refresh. Remi only sees
//! the account type, model catalog and final reply through the stdio protocol.
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    env, fs,
    os::unix::{fs::DirBuilderExt, fs::PermissionsExt},
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::{State, WebviewWindow};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::oneshot,
    time::timeout,
};
use uuid::Uuid;

use super::{
    completion::{LlmMessage, LlmResponse},
    model_list::{RemoteModel, models, require_settings},
};

const DISCONNECTED: &str = "Codex 连接中断，请检查本机 Codex CLI 并重试。";
const SIGN_IN: &str = "请在「模型连接」中使用 ChatGPT 登录 Codex。";

#[derive(Default)]
pub struct Login(Mutex<Option<oneshot::Sender<()>>>);

#[derive(Serialize)]
pub struct Connection {
    status: &'static str,
    models: Vec<RemoteModel>,
}

fn executable() -> Option<PathBuf> {
    let mut directories = Vec::new();
    if let Some(home) = env::var_os("HOME") {
        let home = PathBuf::from(home);
        directories.extend([
            home.join(".local/bin"),
            home.join(".codex/packages/standalone/current/bin"),
        ]);
    }
    directories.extend(
        [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/Applications/Codex.app/Contents/Resources",
        ]
        .map(PathBuf::from),
    );
    if let Some(path) = env::var_os("PATH") {
        directories.extend(env::split_paths(&path));
    }
    directories
        .into_iter()
        .filter(|d| d.is_absolute())
        .map(|d| d.join("codex"))
        .find(|p| {
            p.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        })
}

struct Server {
    child: Child,
    input: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    next_id: u64,
    cwd: PathBuf,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
        // Only remove our own empty, temporary working directory.
        let _ = fs::remove_dir(&self.cwd);
    }
}

impl Server {
    async fn start(binary: &Path) -> Result<Self, String> {
        let cwd = env::temp_dir().join(format!("remi-codex-{}", Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&cwd)
            .map_err(|_| "无法创建 Codex 临时目录。")?;
        let mut command = Command::new(binary);
        command.current_dir(&cwd).args([
            "app-server",
            "-c",
            "model_provider=\"openai\"",
            "-c",
            "mcp_servers={}",
            "-c",
            "web_search=\"disabled\"",
            "-c",
            "project_doc_max_bytes=0",
        ]);
        for feature in [
            "shell_tool",
            "unified_exec",
            "apps",
            "plugins",
            "hooks",
            "multi_agent",
            "image_generation",
        ] {
            command.args(["--disable", feature]);
        }
        let mut child = command
            .env_remove("OPENAI_API_KEY")
            .env_remove("CODEX_API_KEY")
            .env_remove("OPENAI_BASE_URL")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| {
                let _ = fs::remove_dir(&cwd);
                "无法启动 Codex，请检查 CLI 安装。"
            })?;
        let mut server = Self {
            input: child.stdin.take().ok_or(DISCONNECTED)?,
            output: BufReader::new(child.stdout.take().ok_or(DISCONNECTED)?).lines(),
            child,
            next_id: 0,
            cwd,
        };
        server.call("initialize",json!({"clientInfo":{"name":"remi","title":"Remi","version":env!("CARGO_PKG_VERSION")}})).await?;
        server
            .send(json!({"method":"initialized","params":{}}))
            .await?;
        Ok(server)
    }

    async fn send(&mut self, value: Value) -> Result<(), String> {
        let mut bytes = value.to_string().into_bytes();
        bytes.push(b'\n');
        self.input
            .write_all(&bytes)
            .await
            .map_err(|_| DISCONNECTED.to_owned())
    }

    async fn receive(&mut self) -> Result<Value, String> {
        let line = self
            .output
            .next_line()
            .await
            .map_err(|_| DISCONNECTED)?
            .ok_or(DISCONNECTED)?;
        let msg: Value =
            serde_json::from_str(&line).map_err(|_| "Codex 返回了无法识别的消息，请升级 CLI。")?;
        // Remi is never an approval or external-tool host.
        if msg.get("id").is_some() && msg.get("method").is_some() {
            return Err("Codex 请求了额外操作，已停止本次对话。".into());
        }
        Ok(msg)
    }

    async fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next_id += 1;
        let id = self.next_id;
        self.send(json!({"id":id,"method":method,"params":params}))
            .await?;
        loop {
            let mut msg = self.receive().await?;
            if msg["id"] != id {
                continue;
            }
            if let Some(result) = msg.get_mut("result") {
                return Ok(result.take());
            }
            return Err(format!(
                "Codex 请求失败（{method}），请检查 CLI 版本、登录和网络。"
            ));
        }
    }

    async fn account(&mut self) -> Result<&'static str, String> {
        let result = self
            .call("account/read", json!({"refreshToken":false}))
            .await?;
        Ok(match result["account"]["type"].as_str() {
            Some("chatgpt") => "chatgpt",
            Some(_) => "other",
            None => "signed-out",
        })
    }

    async fn login(&mut self) -> Result<(), String> {
        let challenge = self
            .call("account/login/start", json!({"type":"chatgpt"}))
            .await?;
        let login_id = challenge["loginId"].as_str().ok_or(SIGN_IN)?;
        let url = challenge["authUrl"]
            .as_str()
            .filter(|url| trusted_login_url(url))
            .ok_or("Codex 返回的登录地址无效。")?;
        let status = Command::new("/usr/bin/open")
            .arg(url)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await
            .map_err(|_| "无法打开默认浏览器。")?;
        if !status.success() {
            return Err("无法打开默认浏览器，请重试。".into());
        }
        loop {
            let msg = self.receive().await?;
            if msg["method"] == "account/login/completed" && msg["params"]["loginId"] == login_id {
                return if msg["params"]["success"] == true {
                    Ok(())
                } else {
                    Err("Codex 登录未完成，请重试。".into())
                };
            }
        }
    }

    async fn catalog(&mut self) -> Result<Vec<RemoteModel>, String> {
        let mut cursor = Value::Null;
        let mut rows = Vec::new();
        loop {
            let page = self
                .call(
                    "model/list",
                    json!({"includeHidden":false,"limit":100,"cursor":cursor}),
                )
                .await?;
            let batch = page["data"]
                .as_array()
                .ok_or("Codex 返回的模型列表无效。")?;
            rows.extend(batch.iter().cloned());
            if page["nextCursor"].as_str().is_none_or(str::is_empty) {
                break;
            }
            if page["nextCursor"] == cursor || batch.is_empty() || rows.len() > 10_000 {
                return Err("Codex 模型分页异常，请刷新。".into());
            }
            cursor = page["nextCursor"].clone();
        }
        Ok(models(&rows, true))
    }
}

fn trusted_login_url(raw: &str) -> bool {
    reqwest::Url::parse(raw).is_ok_and(|url| {
        url.scheme() == "https"
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && matches!(
                url.host_str(),
                Some("auth.openai.com" | "chatgpt.com" | "auth.chatgpt.com")
            )
    })
}

async fn connect(binary: &Path, login: bool) -> Result<Connection, String> {
    let mut server = Server::start(binary).await?;
    let mut status = server.account().await?;
    if status != "chatgpt" && login {
        server.login().await?;
        status = server.account().await?;
        if status != "chatgpt" {
            return Err(SIGN_IN.into());
        }
    }
    let models = if status == "chatgpt" {
        server.catalog().await?
    } else {
        vec![]
    };
    Ok(Connection { status, models })
}

#[tauri::command]
pub async fn codex_models(
    window: WebviewWindow,
    state: State<'_, Login>,
    login: bool,
) -> Result<Connection, String> {
    require_settings(&window)?;
    let Some(binary) = executable() else {
        return Ok(Connection {
            status: "missing",
            models: vec![],
        });
    };
    if !login {
        return timeout(Duration::from_secs(25), connect(&binary, false))
            .await
            .map_err(|_| "获取 Codex 模型超时，请刷新。")?;
    }
    let (tx, rx) = oneshot::channel();
    {
        let mut active = state.0.lock().map_err(|_| DISCONNECTED)?;
        if active.is_some() {
            return Err("已有登录正在进行。".into());
        }
        *active = Some(tx);
    }
    let result = tokio::select! {
        response=timeout(Duration::from_secs(300),connect(&binary,true))=>response.unwrap_or_else(|_|Err("登录已超时，请重新登录。".into())),
        _=rx=>Err("已取消 Codex 登录。".into()),
    };
    state
        .0
        .lock()
        .map_err(|_| DISCONNECTED)?
        .take_if(|sender| sender.is_closed());
    result
}

#[tauri::command]
pub fn cancel_codex_login(window: WebviewWindow, state: State<'_, Login>) -> Result<(), String> {
    require_settings(&window)?;
    if let Some(tx) = state.0.lock().map_err(|_| DISCONNECTED)?.take() {
        let _ = tx.send(());
    }
    Ok(())
}

// Carry the Remi context over stdin, never in command-line arguments. Each
// inference is ephemeral because Remi already owns conversation persistence.
async fn turn(binary: &Path, model: &str, messages: &[LlmMessage]) -> Result<LlmResponse, String> {
    let mut server = Server::start(binary).await?;
    if server.account().await? != "chatgpt" {
        return Err(SIGN_IN.into());
    }
    let (system, history) = messages
        .split_first()
        .filter(|(m, _)| m.role == "system")
        .ok_or("缺少 Remi 对话上下文。")?;
    let session=server.call("thread/start",json!({
        "model":model,"modelProvider":"openai","cwd":server.cwd,"ephemeral":true,
        "approvalPolicy":"never","sandbox":"read-only",
        "baseInstructions":"You provide text inference for Remi. Follow the developer's JSON action contract. Do not interact with the host, use any native tools, read files, or run commands. The input is a chronological JSON message array. Only Remi executes skill_call objects after validation.",
        "developerInstructions":system.content
    })).await?;
    if session["modelProvider"] != "openai"
        || session["sandbox"]["type"] != "readOnly"
        || session["approvalPolicy"] != "never"
    {
        return Err("本机 Codex 的权限或服务商设置与只读对话不兼容。".into());
    }
    let thread = session["thread"]["id"].as_str().ok_or(DISCONNECTED)?;
    let input = serde_json::to_string(history).map_err(|_| "无法构建对话。")?;
    let response = server
        .call(
            "turn/start",
            json!({"threadId":thread,"input":[{"type":"text","text":input}]}),
        )
        .await?;
    let id = response["turn"]["id"].as_str().ok_or(DISCONNECTED)?;
    let mut result = LlmResponse {
        content: String::new(),
        input_tokens: None,
        output_tokens: None,
    };
    loop {
        let msg = server.receive().await?;
        let p = &msg["params"];
        if p["threadId"] != thread {
            continue;
        }
        match msg["method"].as_str() {
            Some("thread/tokenUsage/updated") if p["turnId"] == id => {
                let counts = &p["tokenUsage"]["total"];
                result.input_tokens = counts["inputTokens"].as_i64();
                result.output_tokens = counts["outputTokens"].as_i64();
            }
            Some("item/completed")
                if p["turnId"] == id
                    && p["item"]["type"] == "agentMessage"
                    && p["item"]["phase"] != "commentary" =>
            {
                if let Some(text) = p["item"]["text"].as_str() {
                    result.content = text.to_owned();
                }
            }
            Some("turn/completed") if p["turn"]["id"] == id => {
                if p["turn"]["status"] != "completed" || result.content.trim().is_empty() {
                    return Err("Codex 未返回有效回复，请检查登录、模型权限或额度。".into());
                }
                return Ok(result);
            }
            _ => {}
        }
    }
}

pub async fn complete(model: &str, messages: &[LlmMessage]) -> Result<LlmResponse, String> {
    let binary = executable().ok_or("找不到 Codex CLI，请安装后再试。")?;
    timeout(Duration::from_secs(120), turn(&binary, model, messages))
        .await
        .map_err(|_| "Codex 回复超时，请稍后重试。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oauth_only_opens_trusted_https_destinations() {
        assert!(trusted_login_url(
            "https://auth.openai.com/oauth/authorize?state=sample"
        ));
        assert!(trusted_login_url("https://chatgpt.com/oauth"));
        for denied in [
            "https://auth.openai.com.example.net/",
            "http://auth.openai.com/",
            "https://auth.openai.com@other.test/",
            "file:///tmp/login",
            "https://user@chatgpt.com/",
            "https://chatgpt.com:8080/",
        ] {
            assert!(!trusted_login_url(denied));
        }
    }

    #[tokio::test]
    async fn simulated_cli_supports_account_pagination_and_a_read_only_remi_turn() {
        // This explicitly supplied test executable never launches a browser or a real Codex process.
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/codex-server.cjs");
        let session = connect(&fixture, false).await.unwrap();
        assert_eq!(session.status, "chatgpt");
        assert_eq!(session.models.len(), 2);
        let reply = turn(
            &fixture,
            "local-model",
            &[
                LlmMessage {
                    role: "system".into(),
                    content: "Local persona".into(),
                },
                LlmMessage {
                    role: "user".into(),
                    content: "测试消息".into(),
                },
            ],
        )
        .await
        .unwrap();
        assert_eq!(
            reply.content,
            r#"{"actions":[{"type":"speak","text":"测试成功"}]}"#
        );
        assert_eq!(
            (reply.input_tokens, reply.output_tokens),
            (Some(42), Some(9))
        );
    }
}
