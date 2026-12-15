//! 图片服务（本地媒体桥）配置 + harness 下单/实时命令。
//!
//! 两件互不相干的事放在一个模块里，是因为它们都属于「前端要读本地服务/配置」的
//! 桥接层，而且都不需要 AppState：
//!
//! 1. **媒体桥配置**：令牌进 Windows 凭据管理器（`YunZhang/MediaBridge`），
//!    地址进 settings.json 的 `bridgeUrl`。命令返回的 [`ProviderState`] 就是设置面板
//!    显示的内容。**令牌永远不回传给前端**，只回「有没有 / 从哪来」。
//! 2. **harness 服务**：把 `POST /api/start` 与 `GET /api/live` 包成命令，免得前端
//!    在 WebView 里直接跨域 fetch。请求体字段名是 `max_rounds`（下划线，harness 的契约）。
//!
//! 所有阻塞操作都在 `spawn_blocking` 里跑，不占 WebView 主线程。

use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::time::Duration;

use serde::Serialize;
use tauri::Manager;
use yz_kernel::{
    BridgeConfig, BridgeProvider, DEFAULT_BRIDGE_URL, ImageProvider, MockImageProvider, TokenOrigin,
    delete_bridge_config, resolve_bridge_config, save_bridge_config,
};

/// 探测媒体桥是否在监听：只做 TCP 连接，不依赖 `/health` 之类可能不存在的端点。
const BRIDGE_PROBE_TIMEOUT: Duration = Duration::from_millis(300);

/// 设置面板看到的图片服务状态。
///
/// 故意**不含令牌**：前端只需要知道配没配、从哪来、通不通。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderState {
    /// 有没有令牌（决定生成走真实桥还是演示图）。
    pub configured: bool,
    /// 当前会用的 provider 名：`bridge`（真实媒体桥）或 `demo`（演示占位图）。
    pub provider: String,
    /// 配置了且能连上桥（demo 模式永远 false）。
    pub connected: bool,
    pub url: String,
    /// 令牌来源：`env` / `credential` / `none`。
    pub origin: String,
    /// 直接给用户看的一句话。
    pub message: String,
}

// ── 图片服务配置 ──────────────────────────────────────────────────────

/// 当前图片服务状态。
#[tauri::command]
pub async fn provider_state() -> ProviderState {
    tauri::async_runtime::spawn_blocking(collect_state)
        .await
        .unwrap_or_else(|error| ProviderState {
            configured: false,
            provider: "demo".to_owned(),
            connected: false,
            url: DEFAULT_BRIDGE_URL.to_owned(),
            origin: "none".to_owned(),
            message: format!("读取图片服务配置失败：{error}"),
        })
}

/// 保存图片服务配置（令牌 → 凭据管理器，地址 → settings.json），返回新状态。
#[tauri::command]
pub async fn save_provider(token: String, url: String) -> Result<ProviderState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_bridge_config(&token, &url)?;
        Ok::<ProviderState, String>(collect_state())
    })
    .await
    .map_err(|error| format!("保存图片服务配置失败：{error}"))?
}

/// 清除图片服务配置（凭据管理器里的令牌 + settings.json 里的地址）。
#[tauri::command]
pub async fn clear_provider() -> Result<ProviderState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        delete_bridge_config()?;
        Ok::<ProviderState, String>(collect_state())
    })
    .await
    .map_err(|error| format!("清除图片服务配置失败：{error}"))?
}

pub(crate) fn collect_state() -> ProviderState {
    let config = resolve_bridge_config();
    // 没配置令牌就不必探测：界面显示「未配置」即可。
    let reachable = config.is_configured() && bridge_reachable(&config.url);
    build_state(&config, reachable)
}

// ── 媒体桥体检 ────────────────────────────────────────────────────────

/// 媒体桥体检结果：健康、任务队列积压、最近成败。
///
/// 队列积压是「Muse worker 离线」最直接的信号：桥还在、任务进得去、但没人消费，
/// 于是 `pending` 会一直涨，生成最终超时。设置面板用它把这句话说清楚。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDiagnostics {
    pub reachable: bool,
    pub health: bool,
    pub jobs_pending: usize,
    pub jobs_done: usize,
    pub jobs_error: usize,
    pub message: String,
}

/// 设置面板「检测」按钮：打 `/health` 与 `/api/jobs`，返回能直接看懂的一句话。
#[tauri::command]
pub async fn bridge_status() -> BridgeDiagnostics {
    tauri::async_runtime::spawn_blocking(probe_bridge)
        .await
        .unwrap_or_else(|error| BridgeDiagnostics {
            reachable: false,
            health: false,
            jobs_pending: 0,
            jobs_done: 0,
            jobs_error: 0,
            message: format!("体检失败：{error}"),
        })
}

pub(crate) fn probe_bridge() -> BridgeDiagnostics {
    probe_bridge_with(&resolve_bridge_config())
}

pub(crate) fn probe_bridge_with(config: &BridgeConfig) -> BridgeDiagnostics {
    if !config.is_configured() {
        return BridgeDiagnostics {
            reachable: false,
            health: false,
            jobs_pending: 0,
            jobs_done: 0,
            jobs_error: 0,
            message: "还没有配置媒体桥令牌：先在设置里保存地址与令牌".to_owned(),
        };
    }
    if let Err(err) = yz_kernel::validate_credential_url(&config.url, false) {
        return BridgeDiagnostics {
            reachable: false,
            health: false,
            jobs_pending: 0,
            jobs_done: 0,
            jobs_error: 0,
            message: err,
        };
    }
    let base = config.url.trim().trim_end_matches('/').to_owned();
    let reachable = bridge_reachable(&config.url);
    let health = ureq::get(&format!("{base}/health"))
        .timeout(Duration::from_secs(3))
        .call()
        .ok()
        .and_then(|response| response.into_json::<serde_json::Value>().ok())
        .and_then(|value| value.get("ok").and_then(|ok| ok.as_bool()))
        .unwrap_or(false);
    let jobs = ureq::get(&format!("{base}/api/jobs"))
        .set("X-Bridge-Token", &config.token)
        .timeout(Duration::from_secs(5))
        .call()
        .ok()
        .and_then(|response| response.into_json::<serde_json::Value>().ok());

    let mut pending = 0usize;
    let mut done = 0usize;
    let mut errored = 0usize;
    let mut listed = false;
    if let Some(list) = jobs
        .as_ref()
        .and_then(|value| value.get("jobs"))
        .and_then(|value| value.as_array())
    {
        listed = true;
        for job in list {
            match job
                .get("status")
                .and_then(|status| status.as_str())
                .unwrap_or("")
            {
                "pending" => pending += 1,
                "done" => done += 1,
                "error" => errored += 1,
                _ => {}
            }
        }
    }

    let message = if !health && !reachable {
        format!("连不上媒体桥 {base}：确认桥已启动、地址与令牌正确")
    } else if !health {
        "地址能连上，但 /health 没返回 ok：这可能不是云章的媒体桥".to_owned()
    } else if !listed {
        "桥在线，但读不到任务列表（令牌可能不对）".to_owned()
    } else if pending > 0 {
        format!(
            "桥在线，但有 {pending} 个任务在排队 —— Muse worker 可能离线（那台机器没开），生成会一直等到超时"
        )
    } else {
        format!("桥在线，队列空闲（历史完成 {done} / 失败 {errored}）")
    };

    BridgeDiagnostics {
        reachable,
        health,
        jobs_pending: pending,
        jobs_done: done,
        jobs_error: errored,
        message,
    }
}

fn build_state(config: &BridgeConfig, reachable: bool) -> ProviderState {
    let bridge = BridgeProvider::from_config_value(config.clone());
    let configured = bridge.is_configured();
    let provider = if configured {
        bridge.name().to_owned()
    } else {
        MockImageProvider.name().to_owned()
    };
    let connected = configured && reachable;
    let message = if !configured {
        "还没有配置媒体桥令牌：填好令牌与地址后保存".to_owned()
    } else if !connected {
        format!(
            "令牌已配置，但连不上媒体桥 {}：确认桥已启动或换个地址",
            config.url
        )
    } else if config.origin() == TokenOrigin::Env {
        "已连接（令牌来自环境变量 PC_BRIDGE_TOKEN，优先级高于界面保存的值）".to_owned()
    } else {
        "已连接（令牌保存在 Windows 凭据管理器，地址在 settings.json）".to_owned()
    };
    ProviderState {
        configured,
        provider,
        connected,
        url: config.url.clone(),
        origin: origin_label(config.origin()).to_owned(),
        message,
    }
}

fn origin_label(origin: TokenOrigin) -> &'static str {
    match origin {
        TokenOrigin::Env => "env",
        TokenOrigin::CredentialStore => "credential",
        TokenOrigin::None => "none",
    }
}

// ── 可信侧桥出图（令牌不出 Rust）──────────────────────────────────────

/// 「交给 Harness 出图」的受控调用参数：只有画面描述与尺寸，**没有任何令牌字段**。
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeGeneratePayload {
    prompt: String,
    ratio: String,
    long_edge: u32,
    source_image: Option<String>,
    /// 多参考图（M2-4）：按顺序的完整列表；缺省 = 单图旧调用。
    #[serde(default)]
    source_images: Option<Vec<String>>,
    /// 局部重绘遮罩图路径。
    #[serde(default)]
    mask_image: Option<String>,
    /// 反向约束（负向提示词）：None = 没填；传空串也按没填处理。
    #[serde(default)]
    negative_prompt: Option<String>,
    /// 语义路由指定的模型服务 ID。
    #[serde(default)]
    provider_id: Option<String>,
}

/// 受控出图的结果：本地路径 + 溯源（job id / 桥地址 / 令牌来源）。
/// **不含令牌**：origin 只说「从哪来」（env / credential / none），永不回传值。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeImageResult {
    /// 图片落盘路径（应用资产目录）。
    pub path: String,
    /// 媒体桥异步任务 id（同步直接出图时为 None）。
    pub job_id: Option<String>,
    pub bytes: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// 实际使用的媒体桥地址（来自本机配置：env → settings.json → 默认）。
    pub url: String,
    /// 令牌来源：env / credential / none。
    pub origin: String,
    /// 附加问题（如历史未入库）；一切正常为 None。
    pub message: Option<String>,
}

/// 可信侧出图：令牌按现有优先级（env → 令牌文件 → Windows 凭据管理器）在 Rust 里取，
/// 地址来自本机配置（默认 `http://127.0.0.1:8792`，**不做任何代理替换**），
/// 调媒体桥 `/v1/images/generations`（图生图走 `/v1/images/edits`）；
/// 504+job_id 时轮询 `/api/jobs/<id>` 并从 `/api/jobs/<id>/files/<名>` 下载成品，
/// 结果落资产目录、入历史，返回路径与 job id。
///
/// 令牌绝不进入返回值 / 前端 / 订单文本 / 事件日志。未配置令牌如实报错；
/// worker 离线导致长时间 pending 时到总时限（45 分钟）如实失败，不伪造图片。
/// 长任务在 `spawn_blocking` 里跑，不占 WebView 线程。
#[tauri::command]
pub async fn bridge_generate(
    state: tauri::State<'_, crate::AppState>,
    payload: BridgeGeneratePayload,
) -> Result<BridgeImageResult, String> {
    let prompt = payload.prompt.trim().to_owned();
    if prompt.is_empty() {
        return Err("请先写下画面描述".to_owned());
    }
    // 与 submit_job 共用同一套比例 → 宽高映射（真实比例，16:9 / 3:4 不再映射成 3:2 / 2:3）。
    let (ratio, width, height) = crate::ratio_dimensions(&payload.ratio, payload.long_edge);
    // 多参考图（M2-4）：只要给了任意一张参考图就走 Edit，不能因为单值为空而误判成文生图。
    let has_sources = payload.source_image.is_some()
        || payload
            .source_images
            .as_ref()
            .is_some_and(|list| list.iter().any(|item| !item.trim().is_empty()));
    let operation = if has_sources {
        yz_kernel::ImageOperation::Edit
    } else {
        yz_kernel::ImageOperation::Generate
    };
    let request = yz_kernel::ImageJobRequest {
        operation,
        prompt,
        source_image: payload.source_image.clone().map(PathBuf::from),
        source_images: payload
            .source_images
            .clone()
            .unwrap_or_default()
            .into_iter()
            .map(PathBuf::from)
            .collect(),
        mask_image: payload.mask_image.clone().map(PathBuf::from),
        negative_prompt: payload
            .negative_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        preferred_provider_id: payload.provider_id.clone(),
        aspect_ratio: ratio,
        width,
        height,
        count: 1,
    };
    // 与 AppState.data 同根：资产目录 / 历史库路径同源。
    let data = yz_kernel::UserData::at(state.data_root().to_path_buf());
    tauri::async_runtime::spawn_blocking(move || {
        // 每单重新解析配置（现有模式）：设置改完不必重启。
        let config = resolve_bridge_config();
        let provider = BridgeProvider::from_config_value(config.clone());
        let (bytes, job_id) = provider.generate_blocking(&request, 30, 10, 45 * 60)?;

        data.ensure_assets_dir()
            .map_err(|_| "无法创建资产目录".to_owned())?;
        let ext = yz_kernel::detect_image_ext(&bytes).unwrap_or("png");
        let path = data.allocate_asset_path(operation, ext);
        std::fs::write(&path, &bytes).map_err(|error| format!("写入图片失败：{error}"))?;
        let dims = yz_kernel::image_dimensions(&path);

        // 历史入库：失败不判负这一单（图已真实落盘），但如实带出说明。
        let mut message: Option<String> = None;
        match yz_kernel::HistoryDb::open(data.history_db_path()) {
            Ok(mut db) => {
                let entry = yz_kernel::HistoryEntry {
                    id: uuid::Uuid::new_v4().to_string(),
                    operation,
                    prompt: request.prompt.clone(),
                    asset_path: path.clone(),
                    width: dims.map(|d| d.0),
                    height: dims.map(|d| d.1),
                    created_at: chrono::Local::now().format("%Y-%m-%d %H:%M").to_string(),
                };
                if let Err(error) = db.insert(&entry) {
                    message = Some(format!("历史写入失败：{error}"));
                }
            }
            Err(error) => message = Some(format!("历史库打不开：{error}")),
        }

        // 先取来源再移动 url：config.url 是 String，移动后不能再借 config。
        let origin = origin_label(config.origin()).to_owned();
        Ok(BridgeImageResult {
            path: path.to_string_lossy().to_string(),
            job_id,
            bytes: bytes.len() as u64,
            width: dims.map(|d| d.0),
            height: dims.map(|d| d.1),
            url: config.url,
            origin,
            message,
        })
    })
    .await
    .map_err(|error| format!("出图请求异常：{error}"))?
}

/// 媒体桥是否在监听。解析不出主机名时返回 false；域名（要走 DNS）不猜，直接当作可达。
fn bridge_reachable(url: &str) -> bool {
    let Some((host, port)) = host_port(url) else {
        return false;
    };
    let is_literal = host.parse::<std::net::IpAddr>().is_ok() || host.eq_ignore_ascii_case("localhost");
    if !is_literal {
        return true;
    }
    let Ok(mut addrs) = (host.as_str(), port).to_socket_addrs() else {
        return false;
    };
    let Some(addr) = addrs.next() else {
        return false;
    };
    TcpStream::connect_timeout(&addr, BRIDGE_PROBE_TIMEOUT).is_ok()
}

/// 从 `http(s)://host[:port][/path]` 取出 (host, port)。解析失败返回 None。
fn host_port(url: &str) -> Option<(String, u16)> {
    let trimmed = url.trim();
    let (rest, default_port) = if let Some(rest) = trimmed.strip_prefix("https://") {
        (rest, 443u16)
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        (rest, 80u16)
    } else {
        return None;
    };
    let authority = rest
        .split(['/', '?', '#'])
        .next()
        .filter(|authority| !authority.is_empty())?;
    if let Some(rest_v6) = authority.strip_prefix('[') {
        let (host, after) = rest_v6.split_once(']')?;
        if host.is_empty() {
            return None;
        }
        if after.is_empty() {
            return Some((host.to_owned(), default_port));
        }
        let port = after.strip_prefix(':')?.parse().ok()?;
        return Some((host.to_owned(), port));
    }
    match authority.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() => Some((host.to_owned(), port.parse().ok()?)),
        Some(_) => None,
        None => Some((authority.to_owned(), default_port)),
    }
}

// ── harness（进程内引擎）─────────────────────────────────────────────

/// 给 harness 下一单：直接调进程内引擎（不再 POST /api/start，也不经过 HTTP）。
///
/// 参数名按前端契约是 `maxRounds`（Tauri 默认 camelCase ↔ Rust snake_case）。
#[tauri::command(rename_all = "camelCase")]
pub async fn harness_order(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    goal: String,
    workspace: String,
    max_rounds: u32,
) -> Result<serde_json::Value, String> {
    // 默认模型服务：地址/模型在 Rust 侧读，密钥不进前端。
    let target = crate::models::default_target(state.data_root());
    let body = order_body(&goal, &workspace, max_rounds, target)?;
    tauri::async_runtime::spawn_blocking(move || {
        let engine = app
            .state::<crate::engine::EmbeddedEngine>()
            .engine
            .clone();
        engine.start(body)
    })
    .await
    .map_err(|error| format!("下单请求异常：{error}"))?
}

/// 读取某个 run 的实时状态：进程内直接读账本。
#[tauri::command]
pub async fn harness_live(app: tauri::AppHandle, dir: String) -> Result<serde_json::Value, String> {
    let dir = dir.trim().to_owned();
    if dir.is_empty() {
        return Err("缺少任务目录".to_owned());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let engine = app
            .state::<crate::engine::EmbeddedEngine>()
            .engine
            .clone();
        engine.live(&dir)
    })
    .await
    .map_err(|error| format!("读取实时状态异常：{error}"))?
}

/// 校验参数并构造下单请求体（进程内引擎与 HTTP 兼容模式同一形状）。
/// 抽出来是为了不联网也能测参数校验。
fn order_body(
    goal: &str,
    workspace: &str,
    max_rounds: u32,
    target: Option<(String, String, String, Option<String>, String)>,
) -> Result<serde_json::Value, String> {
    let goal = goal.trim();
    if goal.is_empty() {
        return Err("请先写下这一单要达成的目标".to_owned());
    }
    let workspace = workspace.trim();
    if workspace.is_empty() {
        return Err("请先选择工作区目录".to_owned());
    }
    // 0 = 没选轮数：用 harness 的默认预算（6 轮），而不是真的跑 0 轮。
    let max_rounds = if max_rounds == 0 { 6 } else { max_rounds };
    let mut body = serde_json::json!({
        "goal": goal,
        "workspace": workspace,
        // 注意是下划线：harness 的 /api/start 读 max_rounds（不是 maxRounds）。
        "max_rounds": max_rounds,
    });
    if let Some((_id, base_url, model, _key, provider)) = target {
        body["gateway"] = serde_json::json!(base_url);
        body["model"] = serde_json::json!(model);
        if !provider.is_empty() {
            body["provider"] = serde_json::json!(provider);
        }
        // 密钥不再进请求体：服务端从来没读 `apiKey`（run 子进程自己从环境/凭据取），
        // 以前塞着它等于让秘密多走一趟序列化路径，纯风险没有收益。
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    // ── 图片服务状态 ──────────────────────────────────────────────────

    fn config(token: &str, url: &str, origin: TokenOrigin) -> BridgeConfig {
        BridgeConfig {
            url: url.to_owned(),
            token: token.to_owned(),
            origin,
        }
    }

    #[test]
    fn unconfigured_state_uses_demo_and_says_why() {
        let state = build_state(&config("", DEFAULT_BRIDGE_URL, TokenOrigin::None), false);
        assert!(!state.configured);
        assert_eq!(state.provider, "demo");
        assert!(!state.connected);
        assert_eq!(state.origin, "none");
        assert!(state.message.contains("还没有配置"), "{}", state.message);
    }

    #[test]
    fn configured_online_state_uses_bridge() {
        let state = build_state(
            &config("tok", "http://127.0.0.1:8792", TokenOrigin::CredentialStore),
            true,
        );
        assert!(state.configured);
        assert_eq!(state.provider, "bridge");
        assert!(state.connected);
        assert_eq!(state.origin, "credential");
        assert!(state.message.contains("已连接"), "{}", state.message);
    }

    #[test]
    fn configured_offline_state_is_honest() {
        let state = build_state(
            &config("tok", "http://127.0.0.1:9900", TokenOrigin::CredentialStore),
            false,
        );
        assert!(state.configured, "有令牌就算 configured");
        assert!(!state.connected, "连不上就不能说 connected");
        assert!(
            state.message.contains("http://127.0.0.1:9900"),
            "应说清连的是哪个地址：{}",
            state.message
        );
    }

    #[test]
    fn origin_labels_match_frontend_contract() {
        assert_eq!(origin_label(TokenOrigin::Env), "env");
        assert_eq!(origin_label(TokenOrigin::CredentialStore), "credential");
        assert_eq!(origin_label(TokenOrigin::None), "none");
    }

    #[test]
    fn host_port_parses_http_urls() {
        assert_eq!(
            host_port("http://127.0.0.1:8792"),
            Some(("127.0.0.1".to_owned(), 8792))
        );
        assert_eq!(
            host_port("https://bridge.example.com/api"),
            Some(("bridge.example.com".to_owned(), 443))
        );
        assert_eq!(
            host_port(" http://localhost "),
            Some(("localhost".to_owned(), 80))
        );
        assert_eq!(
            host_port("http://[::1]:8792/v1"),
            Some(("::1".to_owned(), 8792))
        );
        assert_eq!(host_port("http://[::1]"), Some(("::1".to_owned(), 80)));
        assert_eq!(host_port("ftp://127.0.0.1:8792"), None);
        assert_eq!(host_port("http://"), None);
    }

    #[test]
    fn probe_bridge_rejects_non_loopback_plaintext_http() {
        let diag = probe_bridge_with(&config("tok", "http://remote-bridge.example.com:8792", TokenOrigin::CredentialStore));
        assert!(!diag.reachable);
        assert!(!diag.health);
        assert!(diag.message.contains("HTTPS"), "{}", diag.message);
    }

    #[test]
    fn bridge_probe_sees_open_and_closed_ports() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        let url = format!("http://{addr}");
        assert!(bridge_reachable(&url), "本地监听中的端口应当探测为可达");
        drop(listener);
        assert!(!bridge_reachable(&url), "端口关掉后应当探测为不可达");
        // 域名不做 DNS 探测，当作可达（宁可显示已连接，也别让设置面板卡在 DNS 上）
        assert!(bridge_reachable("https://bridge.example.com"));
        assert!(!bridge_reachable("不是地址"));
    }

    // ── harness ──────────────────────────────────────────────────────

    #[test]
    fn order_body_validates_and_uses_snake_case_field() {
        assert!(order_body("", "C:/ws", 3, None).is_err(), "空目标应当拒绝");
        assert!(order_body("   ", "C:/ws", 3, None).is_err(), "空白目标应当拒绝");
        assert!(order_body("目标", "", 3, None).is_err(), "空工作区应当拒绝");

        let body = order_body("  写个测试  ", " C:/ws ", 3, None).expect("应当通过");
        assert_eq!(body["goal"], "写个测试");
        assert_eq!(body["workspace"], "C:/ws");
        assert_eq!(body["max_rounds"], 3);
        assert!(body.get("maxRounds").is_none(), "字段名必须是 max_rounds");

        // 0 轮没有意义：用 harness 默认预算 6
        assert_eq!(order_body("目标", "C:/ws", 0, None).unwrap()["max_rounds"], 6);
    }

    /// 密钥不再进请求体（老版本把 apiKey 塞 body，服务端从来没读它）。
    #[test]
    fn order_body_never_carries_the_key() {
        let target = (
            "m-1".to_owned(),
            "http://gw".to_owned(),
            "model-x".to_owned(),
            Some("SECRET-DO-NOT-LEAK".to_owned()),
            "provider-y".to_owned(),
        );
        let body = order_body("目标", "C:/ws", 2, Some(target)).expect("应当通过");
        assert!(body.get("apiKey").is_none(), "密钥不该出现在请求体里");
        assert_eq!(body["gateway"], "http://gw");
        assert_eq!(body["model"], "model-x");
        assert_eq!(body["provider"], "provider-y");
    }

    /// provider 为空串时不写 provider 字段（harness 会用它自己的默认）。
    #[test]
    fn order_body_omits_empty_provider() {
        let target = (
            "m-1".to_owned(),
            "http://gw".to_owned(),
            "model-x".to_owned(),
            None,
            String::new(),
        );
        let body = order_body("目标", "C:/ws", 2, Some(target)).unwrap();
        assert!(body.get("provider").is_none());
    }

    // ── 可信侧出图：令牌不出 Rust 的回归锁 ─────────────────────────────

    /// 订单模板（harnessDraft.ts 源码）绝不能再包含令牌文件路径或令牌读取步骤。
    /// 编译期嵌入真实前端源码：模板一改坏，这条测试立刻红。
    #[test]
    fn harness_order_template_never_reads_tokens() {
        let template = include_str!("../../src/lib/harnessDraft.ts");
        let lower = template.to_lowercase();
        assert!(!lower.contains("pc-token"), "订单模板不能再引用令牌文件");
        assert!(!lower.contains("token"), "订单模板不能出现任何 token 字样");
        assert!(
            !template.contains("X-Bridge-Token"),
            "订单模板不能再出现桥鉴权头写法"
        );
        assert!(
            template.contains("bridge_generate"),
            "订单应引用可信侧受控命令"
        );
        assert!(
            template.contains("out.webp") && template.contains("out.txt"),
            "产物验收要保留"
        );
        assert!(template.contains("acceptance"), "验收块要保留");
    }

    /// 受控出图的返回值只有路径与溯源，没有令牌字段。
    #[test]
    fn bridge_image_result_never_carries_a_token() {
        let result = BridgeImageResult {
            path: "C:/data/assets/gen-x.webp".to_owned(),
            job_id: Some("job-1".to_owned()),
            bytes: 12345,
            width: Some(1536),
            height: Some(1024),
            url: DEFAULT_BRIDGE_URL.to_owned(),
            origin: "credential".to_owned(),
            message: None,
        };
        let value = serde_json::to_value(&result).unwrap();
        assert!(
            !value.to_string().to_lowercase().contains("token"),
            "返回值不能带令牌字段：{value}"
        );
        assert_eq!(value["origin"], "credential", "来源要如实标注");
        assert_eq!(value["url"], DEFAULT_BRIDGE_URL, "地址来自本机默认配置");
        assert!(value.get("jobId").is_some(), "camelCase 契约");
        assert!(value.get("path").is_some());
    }

    // ── 模板库守卫：全部可下单正文都不得含凭据读取步骤 ─────────────────
    //
    // 创作台草稿（harnessDraft.ts）之外，还有两处可直接下单的正文：
    // 前端模板库 order-templates/media.ts 与引擎 /api/templates 首选来源
    // engine/harness/templates/05-yuncai-image.json。两份内容必须一致，
    // 且都只能是「bridge_generate 可信侧出图 + 执行者纯产物验收」的分工。

    const MEDIA_TEMPLATES_TS: &str = include_str!("../../src/lib/order-templates/media.ts");
    const ENGINE_IMAGE_TEMPLATES_JSON: &str =
        include_str!("../../../../engine/harness/templates/05-yuncai-image.json");

    /// 从 TS 模板源码提取 body 模板字符串：反引号以 \` 转义，
    /// 找第一个未转义的反引号收尾，再把 \` 还原成 `。
    fn ts_template_bodies(source: &str) -> Vec<String> {
        let mut bodies = Vec::new();
        let mut rest = source;
        while let Some(start) = rest.find("body: `") {
            let after = &rest[start + "body: `".len()..];
            let bytes = after.as_bytes();
            let mut i = 0;
            let mut end = None;
            while i < bytes.len() {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'`' {
                    end = Some(i);
                    break;
                }
                i += 1;
            }
            let end = end.expect("模板 body 必须闭合");
            bodies.push(after[..end].replace("\\`", "`"));
            rest = &after[end + 1..];
        }
        bodies
    }

    fn assert_clean_order_body(body: &str, label: &str) {
        let lower = body.to_lowercase();
        assert!(!lower.contains("pc-token"), "{label} 引用了令牌文件");
        assert!(!lower.contains("token"), "{label} 含 token 字样");
        assert!(!body.contains("X-Bridge-Token"), "{label} 含桥鉴权头写法");
        assert!(body.contains("bridge_generate"), "{label} 未引用可信命令");
        assert!(body.contains("acceptance"), "{label} 缺验收块");
        assert!(body.contains("不得读取任何凭据文件"), "{label} 缺凭据禁令");
    }

    /// 前端模板库：整个文件与逐条 body 都不得含凭据读取步骤。
    #[test]
    fn media_order_templates_are_trusted_side_only() {
        let lower = MEDIA_TEMPLATES_TS.to_lowercase();
        assert!(!lower.contains("pc-token"), "media.ts 引用了令牌文件");
        assert!(!lower.contains("token"), "media.ts 含 token 字样");
        assert!(
            !MEDIA_TEMPLATES_TS.contains("X-Bridge-Token"),
            "media.ts 含桥鉴权头写法"
        );
        let bodies = ts_template_bodies(MEDIA_TEMPLATES_TS);
        assert_eq!(bodies.len(), 3, "云章出图分类应有 3 条模板");
        for (i, body) in bodies.iter().enumerate() {
            assert_clean_order_body(body, &format!("media.ts body[{i}]"));
        }
    }

    /// 引擎模板（/api/templates 首选来源）：逐条 body/summary 都干净。
    #[test]
    fn engine_image_templates_are_trusted_side_only() {
        let value: serde_json::Value =
            serde_json::from_str(ENGINE_IMAGE_TEMPLATES_JSON).expect("引擎模板 JSON 可解析");
        let items = value.as_array().expect("模板数组");
        assert_eq!(items.len(), 3, "云章出图分类应有 3 条模板");
        for item in items {
            let id = item["id"].as_str().unwrap_or("?");
            assert_clean_order_body(
                item["body"].as_str().unwrap_or(""),
                &format!("engine {id}"),
            );
            let summary = item["summary"].as_str().unwrap_or("");
            assert!(
                !summary.to_lowercase().contains("token") && !summary.contains("pc-token"),
                "engine {id} summary 含凭据字样"
            );
        }
    }

    /// 两份模板源必须逐条一致：前端模板库与引擎 /api/templates 不许各说各话。
    #[test]
    fn frontend_and_engine_image_templates_stay_identical() {
        let ts_bodies = ts_template_bodies(MEDIA_TEMPLATES_TS);
        let value: serde_json::Value =
            serde_json::from_str(ENGINE_IMAGE_TEMPLATES_JSON).expect("引擎模板 JSON 可解析");
        let json_bodies: Vec<&str> = value
            .as_array()
            .expect("模板数组")
            .iter()
            .map(|item| item["body"].as_str().unwrap_or(""))
            .collect();
        assert_eq!(ts_bodies.len(), json_bodies.len(), "两份模板条数不一致");
        for (i, (ts, json)) in ts_bodies.iter().zip(json_bodies.iter()).enumerate() {
            assert_eq!(ts, json, "第 {i} 条模板两份正文不一致");
        }
    }
}



