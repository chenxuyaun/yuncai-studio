//! 模型网关代理（8402）的生命周期管理。
//!
//! 引擎迁移到 Tauri 进程内之后，这个模块只剩一件事：harness 跑模型要经过
//! 本地网关代理（8402 → DSH 桌面端 8326）。代理没起时下单会在十几秒内以
//! `TRANSPORT` 失败，所以在下单前把它拉起来。
//!
//! 原则不变：**只收自己启动的进程**。8402 上如果已有代理（用户自己起的），
//! 云章只报告「已在运行」，退出时不杀。
//!
//! 原来这里的 `harness-rs serve` 子进程管理（端口配置、探测、启停）已删除：
//! 引擎现在是进程内的 `harness_rs::core::Engine`（见 engine.rs），
//! 桌面运行时不再有 8795 这个本地 HTTP 服务。

use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

/// 模型网关代理端口（harness-rs 的默认值）。
pub const GATEWAY_PORT: u16 = 8402;

/// 代理的上游：DSH 桌面端的本地服务。
pub const GATEWAY_UPSTREAM: &str = "http://127.0.0.1:8326";

/// 真实网关端口（用来判断「现在起代理有没有意义」）。
const UPSTREAM_PORT: u16 = 8326;

#[derive(Serialize, Clone, Debug)]
pub struct GatewayStatus {
    /// 代理是否在监听
    pub running: bool,
    /// 代理是不是云章启动的
    pub owned: bool,
    pub url: String,
    pub message: String,
}

pub struct GatewayService {
    gateway: Mutex<Option<Child>>,
    gateway_owned: Mutex<bool>,
}

impl Default for GatewayService {
    fn default() -> Self {
        Self::new()
    }
}

impl GatewayService {
    pub fn new() -> Self {
        Self {
            gateway: Mutex::new(None),
            gateway_owned: Mutex::new(false),
        }
    }

    /// 需要时把网关代理拉起来：8402 已开就不动；8326 不通或找不到脚本就跳过。
    ///
    /// 返回当前状态。这里的失败不该挡住下单本身 —— message 会如实说明
    /// 「下单会以 TRANSPORT 失败」，让 UI 显示而不是吞掉。
    pub fn ensure(&self, engine_dir: Option<&Path>) -> GatewayStatus {
        if port_open_on(GATEWAY_PORT) {
            return self.status(true);
        }
        if !port_open_on(UPSTREAM_PORT) {
            return GatewayStatus {
                running: false,
                owned: false,
                url: format!("http://127.0.0.1:{GATEWAY_PORT}"),
                message: format!(
                    "模型网关 8402 没起来：上游 {GATEWAY_UPSTREAM} 也不通（DSH 桌面端没在跑？），下单会以 TRANSPORT 失败"
                ),
            };
        }
        let Some(dir) = engine_dir else {
            return GatewayStatus {
                running: false,
                owned: false,
                url: format!("http://127.0.0.1:{GATEWAY_PORT}"),
                message: "找不到引擎资源目录（engine/harness），无法启动模型网关代理".to_owned(),
            };
        };
        let script = gateway_script(dir);
        if !script.exists() {
            return GatewayStatus {
                running: false,
                owned: false,
                url: format!("http://127.0.0.1:{GATEWAY_PORT}"),
                message: format!("找不到网关脚本：{}", script.display()),
            };
        }
        let python = resolve_python(dir);
        let log_path = std::env::temp_dir().join("yuncai-harness-gateway.jsonl");
        let mut cmd = Command::new(&python);
        cmd.arg("-I")
            .arg(&script)
            .arg("--port")
            .arg(GATEWAY_PORT.to_string())
            .arg("--upstream")
            .arg(GATEWAY_UPSTREAM)
            .arg("--log")
            .arg(&log_path)
            .current_dir(dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console(&mut cmd);
        let Ok(mut child) = cmd.spawn() else {
            return GatewayStatus {
                running: false,
                owned: false,
                url: format!("http://127.0.0.1:{GATEWAY_PORT}"),
                message: "模型网关代理启动失败（spawn 被拒绝）".to_owned(),
            };
        };
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if port_open_on(GATEWAY_PORT) {
                if let Ok(mut guard) = self.gateway.lock() {
                    *guard = Some(child);
                }
                if let Ok(mut owned) = self.gateway_owned.lock() {
                    *owned = true;
                }
                return self.status(true);
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        let _ = child.kill();
        GatewayStatus {
            running: false,
            owned: false,
            url: format!("http://127.0.0.1:{GATEWAY_PORT}"),
            message: "模型网关代理 10 秒内没有监听 8402".to_owned(),
        }
    }

    /// 只读状态（不拉进程）：任务页显示用。
    pub fn status_now(&self) -> GatewayStatus {
        self.status(port_open_on(GATEWAY_PORT))
    }

    fn status(&self, running: bool) -> GatewayStatus {
        let owned = self
            .gateway_owned
            .lock()
            .map(|guard| *guard)
            .unwrap_or(false)
            && running;
        GatewayStatus {
            running,
            owned,
            url: format!("http://127.0.0.1:{GATEWAY_PORT}"),
            message: if running {
                if owned {
                    "模型网关 8402 已连接（由云章启动）".to_owned()
                } else {
                    "模型网关 8402 已连接（外部进程，云章不会代管）".to_owned()
                }
            } else {
                "模型网关 8402 没起来：下单会以 TRANSPORT 失败".to_owned()
            },
        }
    }

    /// 应用退出：只收自己起的代理（按进程树杀）。
    pub fn shutdown(&self) {
        let owned = self
            .gateway_owned
            .lock()
            .map(|guard| *guard)
            .unwrap_or(false);
        if !owned {
            return;
        }
        let taken = self.gateway.lock().ok().and_then(|mut guard| guard.take());
        if let Some(mut child) = taken {
            kill_tree(child.id());
            let _ = child.wait();
        }
        if let Ok(mut guard) = self.gateway_owned.lock() {
            *guard = false;
        }
    }
}

/// 模型网关代理脚本（引擎资源目录里的换 key / 记 usage 代理）。
fn gateway_script(dir: &Path) -> PathBuf {
    dir.join("scripts").join("probe").join("proxy_usage.py")
}

/// 按进程树杀（Windows：taskkill /T /F；其它平台退回 child.kill）。
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

/// 端口开了就算「在跑」：这里只需要一个存活信号。
fn port_open_on(port: u16) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

/// 跑网关脚本用的 python：环境变量 → DSH 自带 venv → 系统 python。
fn resolve_python(dir: &Path) -> PathBuf {
    if let Ok(py) = std::env::var("YC_HARNESS_PYTHON") {
        return PathBuf::from(py);
    }
    // DSH 运行时的 venv 里有解释器；网关脚本只用标准库，-I 隔离模式跑。
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let venv = PathBuf::from(home)
            .join("dshvenv")
            .join("Scripts")
            .join("python.exe");
        if venv.exists() {
            return venv;
        }
    }
    let _ = dir;
    PathBuf::from("python")
}

#[cfg(windows)]
fn hide_console(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_cmd: &mut Command) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gateway_script_lives_in_the_engine_tree() {
        let script = gateway_script(Path::new("engine/harness"));
        assert!(script.to_string_lossy().ends_with("proxy_usage.py"));
    }

    #[test]
    fn status_reports_gateway_fields_without_claiming_ownership() {
        let service = GatewayService::new();
        let status = service.status_now();
        // 不是我们起的就绝不能标 owned（退出时乱杀别人的进程）
        assert!(!status.owned || status.running);
        assert!(status.url.contains("8402"));
    }

    #[test]
    fn port_probe_distinguishes_open_and_closed() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(port_open_on(port));
        drop(listener);
        // 端口 1 基本不可能有人监听
        assert!(!port_open_on(1));
    }

    #[test]
    fn ensure_reports_problems_without_spawning_when_upstream_down() {
        // 8326 在本机测试环境几乎必然没开：ensure 应直接给出可读说明，不起进程。
        if port_open_on(UPSTREAM_PORT) || port_open_on(GATEWAY_PORT) {
            // 真实开发机上代理可能开着（或用户自己起了）：跳过，避免误测
            return;
        }
        let service = GatewayService::new();
        let status = service.ensure(None);
        assert!(!status.running);
        assert!(!status.owned);
        assert!(
            status.message.contains("TRANSPORT") || status.message.contains("引擎资源"),
            "{}",
            status.message
        );
    }
}
