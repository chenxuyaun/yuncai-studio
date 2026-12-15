//! DSH runtime client: spawn the runtime, JSON-RPC 2.0 over stdio.
//!
//! Ported from the Python SDK (`deepseek_harness/client.py`), which is the
//! reference for the wire format:
//!
//! * one JSON object per line on stdin/stdout (no Content-Length framing);
//! * launch: `<exe> --profile <profile> [--patch <abs path> ...]`;
//! * env: `DSH_HOME` (required), `DEEPSEEK_BASE_URL`, `DEEPSEEK_API_KEY`;
//! * methods used by the harness: `initialize`, `session/prompt`,
//!   `session/resume`, `shutdown`; everything else arrives as notifications.
//!
//! No tokio: the runtime is a single child process, so one reader thread and a
//! channel is the whole concurrency this needs.
//!
//! `start_guarded` loads a final tool guard inside DSH and waits for its
//! registration before the client can submit a prompt. The guard handles tool
//! dispatch only. Trusted profile plugins and OS/network confinement remain
//! the responsibility of the deployment. `start` is the legacy unscoped path.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

pub struct RuntimeConfig {
    pub exe: String,
    pub profile: String,
    pub patches: Vec<String>,
    pub dsh_home: String,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub cwd: String,
    pub provider: String,
    pub model: String,
    pub init_timeout: Duration,
    pub prompt_timeout: Duration,
}

pub struct Runtime {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Value>,
    registry_rx: Receiver<Vec<String>>,
    next_id: u64,
    registered_tool_names: Vec<String>,
    _guard_files: Option<GuardFiles>,
}

struct GuardFiles {
    dir: PathBuf,
    nonce: String,
}

impl GuardFiles {
    fn create(cfg: &RuntimeConfig, allowed: &[String], denied: &[String]) -> Result<Self, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        let next = NEXT.fetch_add(1, Ordering::Relaxed);
        let nonce = format!("{}-{timestamp}-{next}", std::process::id());
        let dir = std::env::temp_dir().join(format!("yuncai-dsh-policy-{nonce}"));
        std::fs::create_dir(&dir).map_err(|err| format!("无法创建工具策略目录: {err}"))?;
        let files = Self { dir, nonce };
        std::fs::write(files.dir.join("guard.cjs"), include_str!("tool-guard.cjs"))
            .map_err(|err| format!("无法写入工具策略插件: {err}"))?;
        let workspace = Path::new(&cfg.cwd).canonicalize()
            .map_err(|err| format!("无法定位策略工作区: {err}"))?;
        let config = json!({
            "workspace": workspace,
            "allowedTools": allowed,
            "deniedTools": denied,
            "nonce": files.nonce,
        });
        let patch = format!(
            "- insert:\n  - id: yuncai-tool-policy\n    name: ./guard.cjs\n    config: {config}\n"
        );
        std::fs::write(files.dir.join("guard.yml"), patch)
            .map_err(|err| format!("无法写入工具策略配置: {err}"))?;
        Ok(files)
    }
}

impl Drop for GuardFiles {
    fn drop(&mut self) {
        for filename in ["guard.cjs", "guard.yml"] {
            let _ = std::fs::remove_file(self.dir.join(filename));
        }
        let _ = std::fs::remove_dir(&self.dir);
    }
}

impl Runtime {
    /// Spawn the runtime and start the reader thread.
    pub fn start(cfg: &RuntimeConfig) -> Result<Self, String> {
        Self::spawn(cfg, None)
    }

    /// Start a runtime only when its final tool guard has registered.
    pub fn start_guarded(
        cfg: &RuntimeConfig,
        allowed_tools: &[String],
        denied_tools: &[String],
    ) -> Result<Self, String> {
        Self::spawn(cfg, Some(GuardFiles::create(cfg, allowed_tools, denied_tools)?))
    }

    fn spawn(cfg: &RuntimeConfig, guard_files: Option<GuardFiles>) -> Result<Self, String> {
        let mut cmd = Command::new(&cfg.exe);
        cmd.arg("--profile").arg(&cfg.profile);
        for patch in &cfg.patches {
            cmd.arg("--patch").arg(patch);
        }
        if let Some(files) = &guard_files {
            cmd.arg("--patch").arg(files.dir.join("guard.yml"));
            cmd.env_clear();
            for key in [
                "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC",
                "TEMP", "TMP", "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA",
                "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
            ] {
                if let Some(value) = std::env::var_os(key) {
                    cmd.env(key, value);
                }
            }
            cmd.env("DSH_PERMISSION_MODE", "workspace-write");
        }
        cmd.current_dir(&cfg.cwd)
            .env("DSH_HOME", &cfg.dsh_home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(url) = &cfg.base_url {
            cmd.env("DEEPSEEK_BASE_URL", url);
        }
        if let Some(key) = &cfg.api_key {
            cmd.env("DEEPSEEK_API_KEY", key);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // 子进程不需要抢焦点；云章里跑的时候更不能弹控制台
            cmd.creation_flags(0x0800_0000);
        }

        let mut child = cmd.spawn().map_err(|e| format!("无法启动 runtime: {e}"))?;
        let stdin = child.stdin.take().ok_or("runtime 没有 stdin")?;
        let stdout = child.stdout.take().ok_or("runtime 没有 stdout")?;

        let (tx, rx) = channel::<Value>();
        let tx_err = tx.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                match serde_json::from_str::<Value>(trimmed) {
                    Ok(value) => {
                        if tx.send(value).is_err() {
                            break;
                        }
                    }
                    Err(err) => {
                        let _ = tx_err.send(json!({
                            "jsonrpc": "2.0",
                            "method": "client/parse_error",
                            "params": {"error": err.to_string(), "line": trimmed.chars().take(200).collect::<String>()}
                        }));
                    }
                }
            }
        });

        // stderr 单独读走，避免管道写满把 runtime 卡死；只保留最后几行给报错用。
        let ready_marker = guard_files.as_ref()
            .map(|files| format!("YUNCAI_TOOL_GUARD_READY:{}", files.nonce));
        let registry_prefix = guard_files.as_ref()
            .map(|files| format!("YUNCAI_TOOL_REGISTRY:{}:", files.nonce));
        let (ready_tx, ready_rx) = channel::<Result<Vec<String>, String>>();
        let (registry_tx, registry_rx) = channel::<Vec<String>>();
        if let Some(stderr) = child.stderr.take() {
            thread::spawn(move || {
                let mut registered_tool_names: Option<Vec<String>> = None;
                let mut ready_sent = false;
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    let line = line.trim();
                    if let Some(prefix) = registry_prefix.as_deref() {
                        if let Some(payload) = line.strip_prefix(prefix) {
                            registered_tool_names = serde_json::from_str(payload).ok();
                            if let Some(names) = registered_tool_names.as_ref() {
                                let _ = registry_tx.send(names.clone());
                            }
                            continue;
                        }
                    }
                    if ready_marker.as_deref() == Some(line) {
                        if !ready_sent {
                            let result = registered_tool_names
                                .clone()
                                .ok_or_else(|| "DSH 未返回工具目录，已停止受限运行".to_owned());
                            let _ = ready_tx.send(result);
                            ready_sent = true;
                        }
                    } else {
                        eprintln!("[runtime] {line}");
                    }
                }
            });
        }

        let registered_tool_names = if guard_files.is_some() {
            match ready_rx.recv_timeout(cfg.init_timeout) {
                Ok(Ok(names)) => names,
                Ok(Err(error)) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(error);
                }
                Err(_) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("DSH 未确认调用前策略，已停止受限运行".to_owned());
                }
            }
        } else {
            Vec::new()
        };

        Ok(Self {
            child,
            stdin,
            rx,
            registry_rx,
            next_id: 1,
            registered_tool_names,
            _guard_files: guard_files,
        })
    }

    /// Names registered by the guarded runtime before any prompt was submitted.
    pub fn registered_tool_names(&mut self) -> &[String] {
        while let Ok(names) = self.registry_rx.try_recv() {
            self.registered_tool_names = names;
        }
        &self.registered_tool_names
    }

    /// Wait for tool registration changes to settle after DSH initialization.
    pub fn refresh_registered_tool_names(
        &mut self,
        quiet_period: Duration,
        max_wait: Duration,
    ) -> &[String] {
        let deadline = Instant::now() + max_wait;
        let mut received_update = false;
        loop {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let wait = if received_update {
                quiet_period.min(deadline.saturating_duration_since(now))
            } else {
                deadline.saturating_duration_since(now)
            };
            match self.registry_rx.recv_timeout(wait) {
                Ok(names) => {
                    self.registered_tool_names = names;
                    received_update = true;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    if received_update || quiet_period.is_zero() {
                        break;
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        &self.registered_tool_names
    }

    fn write_message(&mut self, message: &Value) -> Result<(), String> {
        let mut text = serde_json::to_string(message).map_err(|e| e.to_string())?;
        text.push('\n');
        self.stdin
            .write_all(text.as_bytes())
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("写入 runtime 失败: {e}"))
    }

    /// Send a request and wait for the matching response, collecting notifications.
    pub fn request(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<(Value, Vec<Value>), String> {
        let id = self.next_id;
        self.next_id += 1;
        let request = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.write_message(&request)?;

        let deadline = Instant::now() + timeout;
        let mut notifications = Vec::new();
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(format!(
                    "{method} 超过 {}s 没有结果（runtime 可能卡住）",
                    timeout.as_secs()
                ));
            }
            let value = match self.rx.recv_timeout(left) {
                Ok(v) => v,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    return Err(format!("{method} 等待响应超时"))
                }
                // 通道断开 = runtime 的 stdout 关了 = 它已经退出。等一下再报，
                // 让 stderr 线程把真实原因打出来。
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    thread::sleep(Duration::from_millis(200));
                    let code = self.child.try_wait().ok().flatten().map(|s| s.to_string());
                    return Err(format!(
                        "{method} 失败：runtime 已退出（{}）",
                        code.unwrap_or_else(|| "退出码未知".to_owned())
                    ));
                }
            };

            // 响应：有 id 且没有 method
            if value.get("method").is_none() {
                if value.get("id").and_then(|v| v.as_u64()) == Some(id) {
                    if let Some(err) = value.get("error") {
                        return Err(format!("{method} 失败: {err}"));
                    }
                    return Ok((value.get("result").cloned().unwrap_or(Value::Null), notifications));
                }
                // 别的 id（不该发生，但别吞掉）
                notifications.push(value);
                continue;
            }

            // runtime 发来的请求（例如审批）——目前直接拒绝，harness 的策略是
            // approval=never，不应有这类请求；记下来让上层能看到。
            if value.get("id").is_some() {
                let reply = json!({
                    "jsonrpc": "2.0",
                    "id": value.get("id").cloned().unwrap_or(Value::Null),
                    "error": {"code": -32601, "message": "harness 未实现该 request"}
                });
                let _ = self.write_message(&reply);
                notifications.push(value);
                continue;
            }

            notifications.push(value);
        }
    }

    #[allow(dead_code)] // 保留：主动通知接口，当前流程用轮询
    pub fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        self.write_message(&json!({"jsonrpc": "2.0", "method": method, "params": params}))
    }

    /// 关闭 runtime：先 shutdown，再给一个有限窗口，最后强杀。
    pub fn shutdown(&mut self) {
        let _ = self.request("shutdown", json!({}), Duration::from_secs(10));
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => thread::sleep(Duration::from_millis(100)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        // 不走 shutdown 的路径（panic/提前返回）也不能留下孤儿进程
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}
/// 通知里的事件类型。
///
/// 真实形状：`{"params": {"event": {"type": "turn/end", "data": {...}},"sessionId":"..."}}`
/// 类型在 `params.event.type` —— 第一版读的是 `params.type`，于是 `turn/end` 永远匹配不到。
pub fn event_type(notification: &Value) -> &str {
    let Some(params) = notification.get("params") else {
        return "";
    };
    params
        .get("event")
        .and_then(|e| e.get("type"))
        .or_else(|| params.get("type"))
        .and_then(|t| t.as_str())
        .unwrap_or("")
}

/// 事件里的 data（usage、message 等都在这里）。
pub fn event_data(notification: &Value) -> Value {
    notification
        .get("params")
        .and_then(|p| p.get("event"))
        .and_then(|e| e.get("data"))
        .cloned()
        .unwrap_or(Value::Null)
}

/// 事件类型；不是 `session.event` 的通知（如 `session.status`）退回方法名，
/// 否则轨迹里会出现空 type 的行。
pub fn notification_kind(notification: &Value) -> String {
    let kind = event_type(notification);
    if !kind.is_empty() {
        return kind.to_owned();
    }
    notification
        .get("method")
        .and_then(|m| m.as_str())
        .unwrap_or("unknown")
        .to_owned()
}
impl Runtime {
    /// 发一个请求，然后一直读通知，直到出现 `stop_type` 事件（例如 `turn/end`）。
    ///
    /// 为什么需要它：`session/prompt` 的响应只是「已受理」（实测 26ms 就返回），
    /// 真正的这一轮结束是 `session.event` 里的 `turn/end`。
    pub fn request_until_event(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
        stop_type: &str,
    ) -> Result<(Value, Vec<Value>), String> {
        let id = self.next_id;
        self.next_id += 1;
        let request = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.write_message(&request)?;

        let deadline = Instant::now() + timeout;
        let mut notifications: Vec<Value> = Vec::new();
        let mut response: Option<Value> = None;
        loop {
            if let Some(response) = response.clone() {
                if notifications
                    .iter()
                    .any(|n| event_type(n) == stop_type)
                {
                    return Ok((response, notifications));
                }
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(format!(
                    "{method} 超过 {}s 没有等到 {stop_type}（收到 {} 个通知）",
                    timeout.as_secs(),
                    notifications.len()
                ));
            }
            let value = match self.rx.recv_timeout(left) {
                Ok(v) => v,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    thread::sleep(Duration::from_millis(200));
                    let code = self.child.try_wait().ok().flatten().map(|s| s.to_string());
                    return Err(format!(
                        "{method} 失败：runtime 已退出（{}）",
                        code.unwrap_or_else(|| "退出码未知".to_owned())
                    ));
                }
            };
            if value.get("method").is_none() {
                if value.get("id").and_then(|v| v.as_u64()) == Some(id) {
                    if let Some(err) = value.get("error") {
                        return Err(format!("{method} 失败: {err}"));
                    }
                    response = Some(value.get("result").cloned().unwrap_or(Value::Null));
                    continue;
                }
            } else if value.get("id").is_some() {
                let reply = json!({
                    "jsonrpc": "2.0",
                    "id": value.get("id").cloned().unwrap_or(Value::Null),
                    "error": {"code": -32601, "message": "harness 未实现该 request"}
                });
                let _ = self.write_message(&reply);
            }
            if std::env::var("HARNESS_RS_DEBUG").is_ok() {
                eprintln!(
                    "[debug] method={} type={}",
                    value.get("method").and_then(|m| m.as_str()).unwrap_or("?"),
                    event_type(&value)
                );
            }
            notifications.push(value);
        }
    }
}
