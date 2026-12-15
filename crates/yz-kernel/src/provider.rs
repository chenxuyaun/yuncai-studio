//! 图像服务商适配接口：文生图与图生图共用同一契约。
//!
//! 首版不硬编码任何供应商请求/响应，保持「未连接」状态；
//! 服务商 API 明确后再实现具体 provider。

use std::path::Path;

use crate::{ImageJobRequest, ImageOperation};
use crate::credentials::{self, MEDIA_BRIDGE_TARGET, VOLC_TARGET};
use crate::prompts::TokenOrigin;
use crate::settings::AppSettings;
use crate::user_data::default_data_root;

/// 本地媒体桥的默认地址（`PC_BRIDGE_URL` 或 settings.json 的 `bridgeUrl` 可覆盖）。
pub const DEFAULT_BRIDGE_URL: &str = "http://127.0.0.1:8792";

/// 火山方舟（Ark）默认 API 基址；`PC_VOLC_URL` 或 settings.json 的 `volcUrl` 可覆盖。
pub const DEFAULT_VOLC_URL: &str = "https://ark.cn-beijing.volces.com/api/v3";

/// 火山方舟默认出图模型（即梦 4.5）。账号里可用的模型可能不同，界面可改。
pub const DEFAULT_VOLC_MODEL: &str = "doubao-seedream-4-5-251128";

/// seedream 4.5 要求 `size` 至少这么多像素（实测 1024×1024 会被 400 拒绝）。
pub const VOLC_MIN_PIXELS: u32 = 3_686_400;

/// 图生图的源图大小上限（§9「对大图片明确大小限制」）。
///
/// 源图会被整个读进内存、base64 后塞进 `data:` URI；没有上限时，大图只会在上游以
/// 413/超时炸掉，用户看到的是不可读的错误。这里先量文件大小，超限直接给可操作的中文错误。
pub const MAX_SOURCE_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

/// 图生图的参考图 → data URL 列表（顺序即 `sources()`；每张都过 20MB 上限）。
/// 单图请求返回 1 个元素，行为与扩展前一致；多图时由各 provider 决定怎么发。
fn source_data_urls(request: &ImageJobRequest, label: &str) -> Result<Vec<String>, String> {
    let sources = request.sources();
    if sources.is_empty() {
        return Err(format!("「{label}」图生图需要一张参考图"));
    }
    use base64::Engine;
    let mut urls = Vec::with_capacity(sources.len());
    for path in sources {
        let bytes = read_source_image(path)?;
        if bytes.is_empty() {
            return Err(format!("参考图是空文件：{}", path.display()));
        }
        let mime = image_mime_for(path);
        urls.push(format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ));
    }
    Ok(urls)
}

/// 校验源图大小（纯函数，便于单测；也避免为测试真的写 20MB 文件）。
fn ensure_source_image_size(size: u64, path: &Path) -> Result<(), String> {
    if size <= MAX_SOURCE_IMAGE_BYTES {
        return Ok(());
    }
    Err(format!(
        "原图 {} 有 {:.1} MB，超过上限 {} MB：请换一张小一点的图，或先压缩再试",
        path.display(),
        size as f64 / (1024.0 * 1024.0),
        MAX_SOURCE_IMAGE_BYTES / (1024 * 1024)
    ))
}

/// 读源图字节：先按 `metadata` 判大小，再整读（避免超限图把内存/带宽拖垮）。
fn read_source_image(path: &Path) -> Result<Vec<u8>, String> {
    let size = std::fs::metadata(path)
        .map_err(|error| format!("读取原图失败：{error}"))?
        .len();
    ensure_source_image_size(size, path)?;
    std::fs::read(path).map_err(|error| format!("读取原图失败：{error}"))
}

/// 火山方舟配置：API Key（凭据管理器）+ 模型 + 基址。
#[derive(Clone, Debug, Default)]
pub struct VolcengineConfig {
    pub key: String,
    pub model: String,
    pub url: String,
}

impl VolcengineConfig {
    pub fn resolve() -> Self {
        Self::resolve_with(&default_data_root(), VOLC_TARGET)
    }

    pub fn resolve_with(root: &Path, target: &str) -> Self {
        let settings = AppSettings::load(root);
        let key = std::env::var("PC_VOLC_KEY")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .or_else(|| credentials::load(target))
            .unwrap_or_default();
        let model = std::env::var("PC_VOLC_MODEL")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .or(settings.volc_model)
            .unwrap_or_else(|| DEFAULT_VOLC_MODEL.to_owned());
        let url = std::env::var("PC_VOLC_URL")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .or(settings.volc_url)
            .unwrap_or_else(|| DEFAULT_VOLC_URL.to_owned());
        Self {
            key: key.trim().to_owned(),
            model,
            url,
        }
    }

    pub fn is_configured(&self) -> bool {
        !self.key.is_empty()
    }
}

/// 保存火山方舟配置：密钥进凭据管理器，模型/基址进 settings.json。
pub fn save_volcengine_config(key: &str, model: &str, url: &str) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() {
        return Err("API Key 不能为空".to_owned());
    }
    credentials::save(VOLC_TARGET, key)?;
    let root = default_data_root();
    let mut settings = AppSettings::load(&root);
    let model = model.trim();
    settings.volc_model = (!model.is_empty()).then(|| model.to_owned());
    let url = url.trim();
    settings.volc_url = (!url.is_empty()).then(|| url.to_owned());
    settings.save(&root)
}

/// 清除火山方舟配置（删凭据 + 清 settings）。
pub fn delete_volcengine_config() -> Result<(), String> {
    credentials::delete(VOLC_TARGET)?;
    let root = default_data_root();
    let mut settings = AppSettings::load(&root);
    settings.volc_model = None;
    settings.volc_url = None;
    settings.save(&root)
}


pub trait ImageProvider: Send + Sync {
    /// 服务商展示名。
    fn name(&self) -> &'static str;

    /// 是否已连接（配置好并可发起请求）。
    fn is_connected(&self) -> bool {
        false
    }

    /// 是否支持「运行中取消」。
    ///
    /// 当前所有实现（媒体桥 / 火山方舟 / OpenAI 兼容 / 演示）都是阻塞同步请求：
    /// 请求发出后只能等响应，没有可撤回的句柄 —— 所以默认 false。
    /// 只有真正实现了异步取消的 provider 才允许覆写为 true；
    /// 前端必须据此如实展示，不能假装取消成功。
    fn supports_cancel_running(&self) -> bool {
        false
    }

    /// 文生图：返回成功时为 PNG 字节。
    fn generate(&self, _request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        Err("图片服务尚未连接".to_owned())
    }

    /// 图生图：返回成功时为 PNG 字节。
    fn edit(&self, _request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        Err("图片服务尚未连接".to_owned())
    }
}

/// 未连接占位 provider：保持接口形状，明确提示缺配置。
pub struct DisconnectedProvider;

impl ImageProvider for DisconnectedProvider {
    fn name(&self) -> &'static str {
        "disconnected"
    }
}

/// 本地演示 provider：程序化生成占位图，用于在未接入真实服务商时
/// 验证「提交 → 生成 → 保存资产 → 历史」完整链路。
/// **不是真实图片模型**：界面需明确标注演示模式。
pub struct MockImageProvider;

impl ImageProvider for MockImageProvider {
    fn name(&self) -> &'static str {
        "demo"
    }

    fn is_connected(&self) -> bool {
        true
    }

    fn generate(&self, request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        mock_image(request.width, request.height, &request.prompt)
    }

    fn edit(&self, request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        mock_image(request.width, request.height, &request.prompt)
    }
}

/// 本地媒体桥的连接配置：地址 + 令牌 + 令牌来源。
///
/// 解析优先级：
/// - 令牌：`PC_BRIDGE_TOKEN` → `PC_BRIDGE_TOKEN_FILE` → Windows 凭据管理器
///   （目标名 [`MEDIA_BRIDGE_TARGET`]）→ 空
/// - 地址：`PC_BRIDGE_URL` → `settings.json` 的 `bridgeUrl` → [`DEFAULT_BRIDGE_URL`]
///
/// 环境变量优先是有意的：临时换桥或在 CI 里跑，不该被系统里保存的旧值挡住。
/// 界面按 [`BridgeConfig::origin`] 如实显示令牌来源（env / credential / none）。
#[derive(Clone, Debug, PartialEq)]
pub struct BridgeConfig {
    pub url: String,
    pub token: String,
    pub origin: TokenOrigin,
}

impl BridgeConfig {
    /// 从环境变量 + 系统凭据 + 数据目录的 settings.json 解析。**不缓存**。
    pub fn resolve() -> Self {
        Self::resolve_with(&default_data_root(), MEDIA_BRIDGE_TARGET)
    }

    fn resolve_with(root: &Path, target: &str) -> Self {
        let (token, origin) = pick_token(
            std::env::var("PC_BRIDGE_TOKEN").ok(),
            std::env::var("PC_BRIDGE_TOKEN_FILE").ok(),
            credentials::load(target),
        );
        let url = pick_url(
            std::env::var("PC_BRIDGE_URL").ok(),
            AppSettings::load(root).bridge_url.as_deref(),
        );
        Self { url, token, origin }
    }

    /// 有没有令牌。没有时界面直接提示怎么配，不发请求。
    pub fn is_configured(&self) -> bool {
        !self.token.is_empty()
    }

    /// 令牌从哪来（界面显示用）。
    pub fn origin(&self) -> TokenOrigin {
        self.origin
    }

    /// 校验界面提交的配置（保存前）。返回去掉首尾空白后的值。
    pub fn validate(token: &str, url: &str) -> Result<(String, String), String> {
        let token = token.trim();
        if token.is_empty() {
            return Err("请填写媒体桥令牌".to_owned());
        }
        let url = url.trim();
        if !is_http_url(url) {
            return Err("媒体桥地址必须以 http:// 或 https:// 开头".to_owned());
        }
        // F3：保存时就拦住「远程 http + 令牌」，避免留下一个一请求就被拒的半套配置。
        // 回环 http（本地媒体桥）按豁免矩阵放行。
        validate_credential_url(url, false)?;
        Ok((token.to_owned(), url.to_owned()))
    }
}

/// 读取当前媒体桥配置。界面与生成工作线程都走这里（**每个任务重新解析**）。
pub fn resolve_bridge_config() -> BridgeConfig {
    BridgeConfig::resolve()
}

/// 保存媒体桥配置：令牌进 Windows 凭据管理器，地址进 settings.json。
pub fn save_bridge_config(token: &str, url: &str) -> Result<(), String> {
    save_bridge_config_with(&default_data_root(), MEDIA_BRIDGE_TARGET, token, url)
}

/// 清除媒体桥配置：删掉凭据管理器里的令牌 + settings.json 里的 `bridgeUrl`。
pub fn delete_bridge_config() -> Result<(), String> {
    delete_bridge_config_with(&default_data_root(), MEDIA_BRIDGE_TARGET)
}

fn save_bridge_config_with(
    root: &Path,
    target: &str,
    token: &str,
    url: &str,
) -> Result<(), String> {
    let (token, url) = BridgeConfig::validate(token, url)?;
    // 先写凭据：写不进去就别留下一个「有地址没令牌」的半套配置。
    credentials::save(target, &token)?;
    let mut settings = AppSettings::load(root);
    settings.bridge_url = Some(url);
    settings.save(root)
}

fn delete_bridge_config_with(root: &Path, target: &str) -> Result<(), String> {
    credentials::delete(target)?;
    let mut settings = AppSettings::load(root);
    settings.bridge_url = None;
    settings.save(root)
}

fn clean(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

/// 令牌解析优先级：环境变量 → 令牌文件 → 系统凭据 → 空。
fn pick_token(
    env: Option<String>,
    env_file: Option<String>,
    stored: Option<String>,
) -> (String, TokenOrigin) {
    if let Some(token) = clean(env) {
        return (token, TokenOrigin::Env);
    }
    if let Some(path) = clean(env_file)
        && let Some(token) = clean(std::fs::read_to_string(path).ok())
    {
        return (token, TokenOrigin::Env);
    }
    if let Some(token) = clean(stored) {
        return (token, TokenOrigin::CredentialStore);
    }
    (String::new(), TokenOrigin::None)
}

/// 地址解析优先级：环境变量 → settings.json → 默认。非法地址会被跳过。
fn pick_url(env: Option<String>, from_settings: Option<&str>) -> String {
    if let Some(url) = clean(env).filter(|url| is_http_url(url)) {
        return url;
    }
    if let Some(url) = clean(from_settings.map(str::to_owned)).filter(|url| is_http_url(url)) {
        return url;
    }
    DEFAULT_BRIDGE_URL.to_owned()
}

/// 用 URL 解析器（复用 ureq 自带的 `RequestUrl`）校验地址格式：
/// scheme 必须是 http/https、必须有主机。返回小写的 `(scheme, host)`。
fn parse_service_url(url: &str) -> Result<(String, String), String> {
    let raw = url.trim();
    let parsed = ureq::get(raw).request_url().map_err(|_| {
        format!("地址格式不对：请填完整的 http(s)://主机[:端口][/路径]，收到「{raw}」")
    })?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    let host = parsed.host().to_ascii_lowercase();
    match scheme.as_str() {
        "http" | "https" => {}
        other => return Err(format!("只支持 http:// 或 https://，收到「{other}://」")),
    }
    if host.is_empty() {
        return Err("地址缺少主机名（例如 https://api.example.com/v1）".to_owned());
    }
    Ok((scheme, host))
}

/// 本机回环主机（F3 硬约束的豁免矩阵）：本地媒体桥默认跑在这些地址上，
/// 明文 http 的字节不会离开本机，因此允许带令牌走 http。
fn is_loopback_host(host: &str) -> bool {
    // URL 解析器把 IPv6 主机序列化成 `[::1]`，去掉方括号再比对。
    let h = host.trim_matches(|c| c == '[' || c == ']');
    matches!(h, "localhost" | "127.0.0.1" | "::1")
}

/// 校验「会带凭据」的服务地址：**非回环地址默认强制 HTTPS**。
///
/// provider 的请求会带 `Authorization: Bearer <key>` 或 `X-Bridge-Token`；
/// 明文 http 会把密钥/令牌暴露在链路上。`allow_insecure_http = true` 仅供
/// 「用户已显式二次确认的远程 HTTP」场景使用：本模块所有保存/请求入口一律传
/// `false`，既不静默放行、也不给未确认的远程 http 留通道。
pub fn validate_credential_url(url: &str, allow_insecure_http: bool) -> Result<(), String> {
    let (scheme, host) = parse_service_url(url)?;
    if scheme == "https" || is_loopback_host(&host) || allow_insecure_http {
        return Ok(());
    }
    Err(format!(
        "非回环地址必须使用 HTTPS，否则凭据会明文传输（当前为 http://{host}）；\
         本地媒体桥请填 127.0.0.1 / ::1 / localhost"
    ))
}

/// 取媒体桥令牌前先校验传输通道：非回环 http 绝不把 `X-Bridge-Token` 交出去。
fn checked_bridge_token(provider: &BridgeProvider) -> Result<&str, String> {
    validate_credential_url(&provider.url, false)?;
    Ok(&provider.token)
}

/// 取 `Authorization` 前先校验本次请求的完整 URL：非回环 http 绝不交出 Bearer 密钥。
fn guarded_authorization<'a>(authorization: &'a str, url: &str) -> Result<&'a str, String> {
    validate_credential_url(url, false)?;
    Ok(authorization)
}

/// 是否是一个格式正确的 http(s) 地址（从 env/settings 解析历史配置时用）。
/// 这里只校验格式、不强制 HTTPS —— 真正的凭据保护在请求点（见
/// [`checked_bridge_token`] / [`guarded_authorization`]）：读取旧配置不会被追溯打断，
/// 但任何带凭据的请求仍一律被拒。
fn is_http_url(url: &str) -> bool {
    parse_service_url(url).is_ok()
}

/// 本地媒体桥服务商（pc-bridge，OpenAI 风格图片 API）。
///
/// - 端点：[`DEFAULT_BRIDGE_URL`]（`PC_BRIDGE_URL` / settings.json `bridgeUrl` 覆盖）
/// - 鉴权：`PC_BRIDGE_TOKEN`，或 Windows 凭据管理器 `YunZhang/MediaBridge`
///   （经 `X-Bridge-Token` 发送；**secret 绝不写入源码/settings.json/EXE/日志**）
/// - `POST /v1/images/generations`：文生图，同步等待返回 `data[].b64_json`
/// - `POST /v1/images/edits`：图生图，参考图以 data URL 传给 `image` 字段
///
/// 产品路径用 [`Self::from_config`]（环境变量 + 凭据管理器 + settings.json），
/// [`Self::from_env`] 保留给还没接入设置界面的旧壳。
pub struct BridgeProvider {
    url: String,
    token: String,
}

impl BridgeProvider {
    /// 显式构造（主要用于测试）。
    pub fn new(url: impl Into<String>, token: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            token: token.into(),
        }
    }

    /// 按当前配置构造（环境变量 → 凭据管理器；URL 环境变量 → settings.json → 默认）。
    ///
    /// **不缓存**：生成工作线程每个任务都调用一次，设置改完不必重启应用。
    pub fn from_config() -> Self {
        Self::from_config_value(BridgeConfig::resolve())
    }

    /// 用已经解析好的配置构造（调用方已经拿过 [`resolve_bridge_config`] 时避免重复读凭据）。
    pub fn from_config_value(config: BridgeConfig) -> Self {
        Self {
            url: config.url,
            token: config.token,
        }
    }

    /// 只读环境变量（旧壳兼容路径，不读凭据管理器/settings.json）。
    pub fn from_env() -> Self {
        let (token, _) = pick_token(
            std::env::var("PC_BRIDGE_TOKEN").ok(),
            std::env::var("PC_BRIDGE_TOKEN_FILE").ok(),
            None,
        );
        let url = pick_url(std::env::var("PC_BRIDGE_URL").ok(), None);
        Self { url, token }
    }

    /// 是否已配置令牌（未配置视为不可用，界面显示未连接）。
    pub fn is_configured(&self) -> bool {
        !self.token.is_empty()
    }

    fn wait_seconds(&self) -> u32 {
        std::env::var("PC_BRIDGE_TIMEOUT_SECS")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(600)
            .clamp(1, 900)
    }

    fn authed_post_json(&self, path: &str, body: serde_json::Value) -> Result<serde_json::Value, String> {
        let url = format!("{}{}", self.url.trim_end_matches('/'), path);
        // F3：非回环 http 绝不把 X-Bridge-Token 交出去（请求点必须在 set 之前校验）。
        let token = checked_bridge_token(self)?;
        let timeout = self.wait_seconds() as u64 + 30;
        let response = ureq::post(&url)
            .timeout(std::time::Duration::from_secs(timeout))
            .set("X-Bridge-Token", token)
            .send_json(body)
            .map_err(|error| {
                let text = bridge_error_text("提交失败", &error);
                if text.contains("HTTP 504") {
                    format!("{text}（生成超时：请确认媒体桥的 worker 已运行）")
                } else {
                    text
                }
            })?;
        let status = response.status();
        let value: serde_json::Value = response
            .into_json()
            .map_err(|error| format!("响应解析失败（HTTP {status}）：{error}"))?;
        if status != 200 {
            let message = value
                .pointer("/error/message")
                .and_then(|value| value.as_str())
                .unwrap_or("未知服务错误");
            return Err(format!("图片服务错误（HTTP {status}）：{message}"));
        }
        Ok(value)
    }

    fn decode_first_image(&self, value: &serde_json::Value) -> Result<Vec<u8>, String> {
        use base64::Engine;
        let b64 = value
            .pointer("/data/0/b64_json")
            .and_then(|value| value.as_str())
            .ok_or_else(|| "响应缺少 data[0].b64_json".to_owned())?;
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|error| format!("Base64 解码失败：{error}"))
    }
}

fn bridge_error_text(prefix: &str, error: &ureq::Error) -> String {
    match error {
        ureq::Error::Status(code, _) => format!("{prefix}（HTTP {code}）"),
        ureq::Error::Transport(transport) => {
            format!("{prefix}：无法连接媒体桥（{transport}）")
        }
    }
}

impl ImageProvider for BridgeProvider {
    fn name(&self) -> &'static str {
        "bridge"
    }

    fn is_connected(&self) -> bool {
        self.is_configured()
    }

    fn generate(&self, request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        let body = serde_json::json!({
            "prompt": request.prompt,
            "n": request.count.clamp(1, 4),
            // `size` 用 OpenAI 兼容图片 API 的 `"宽x高"` 写法。
            // 不加这个字段的话，用户在界面上选的「图片比例 / 图片尺寸」根本传不到桥，
            // 生成出来的尺寸完全由桥自己决定 —— 等于选项是摆设。
            // 契约是**加性**的：桥不认识 `size` 时按自己的默认尺寸返回即可。
            "size": format!("{}x{}", request.width, request.height),
            "wait": self.wait_seconds(),
        });
        let value = self.authed_post_json("/v1/images/generations", body)?;
        self.decode_first_image(&value)
    }

    fn edit(&self, request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        // 多参考图（M2-4）：`image` 保持单图旧契约，多图时**加性**带 `images` 数组。
        let urls = source_data_urls(request, self.name())?;
        let mut body = serde_json::json!({
            "prompt": request.prompt,
            "image": urls[0],
            "n": 1,
            // 同文生图：让用户选的输出尺寸真的传到桥（加性字段，桥可忽略）。
            "size": format!("{}x{}", request.width, request.height),
            "wait": self.wait_seconds(),
        });
        // 反向约束：加性字段，桥不认识时忽略。
        if let Some(neg) = request.negative_prompt.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            body["negative_prompt"] = serde_json::json!(neg);
        }
        if urls.len() > 1 {
            body["images"] = serde_json::json!(urls);
        }
        let value = self.authed_post_json("/v1/images/edits", body)?;
        self.decode_first_image(&value)
    }
}

// ── 可信侧桥出图：提交 → 504+job_id 轮询 → 成品下载 ─────────────────────
//
// 令牌只在本模块与桥的请求头（X-Bridge-Token）之间流动：不进任何返回值、
// 错误文本或日志。调用方（Tauri 命令 / 旧壳）拿到的只有图片字节与 job id。
// 地址一律来自 [`BridgeConfig`]（env → settings.json → 本机默认），不做任何代理替换。

/// 提交结果：桥同步返回了图，或给了 job_id 让轮询。
enum SubmitOutcome {
    Image(Vec<u8>),
    Pending(String),
}

/// 轮询到的任务状态。
enum JobPoll {
    Pending,
    Done(Vec<String>),
    Failed(String),
}

/// 任务 id / 成品文件名只允许字母数字与 `-_.`（会拼进 URL，挡路径穿越）；
/// 单独的 `.` / `..` 也拒绝。
fn safe_bridge_id(value: &str) -> Result<&str, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err("缺少任务 id 或文件名".to_owned());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("任务 id 或文件名不合法".to_owned());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err("任务 id 或文件名不合法".to_owned());
    }
    Ok(trimmed)
}

impl BridgeProvider {
    /// 构造出图请求（文生图 / 图生图），返回 (端点, body)。
    fn image_body(
        &self,
        request: &ImageJobRequest,
        wait_secs: u32,
    ) -> Result<(&'static str, serde_json::Value), String> {
        let size = format!("{}x{}", request.width, request.height);
        match request.operation {
            ImageOperation::Generate => {
                if request.mask_image.is_some() {
                    return Err("局部遮罩重绘需要同时提供原图（sourceImage）".to_owned());
                }
                Ok((
                    "/v1/images/generations",
                    serde_json::json!({
                        "prompt": request.prompt,
                        "n": 1,
                        "size": size,
                        "wait": wait_secs,
                    }),
                ))
            }
            ImageOperation::Edit => {
                let urls = source_data_urls(request, "媒体桥")?;
                let mut body = serde_json::json!({
                    "prompt": request.prompt,
                    "image": urls[0],
                    "n": 1,
                    "size": size,
                    "wait": wait_secs,
                });
                if urls.len() > 1 {
                    body["images"] = serde_json::json!(urls);
                }
                if let Some(mask_path) = request.mask_image.as_deref() {
                    let mask_bytes = read_source_image(mask_path)?;
                    if mask_bytes.is_empty() {
                        return Err(format!("遮罩图是空文件：{}", mask_path.display()));
                    }
                    use base64::Engine;
                    let mime = image_mime_for(mask_path);
                    body["mask"] = serde_json::json!(format!(
                        "data:{mime};base64,{}",
                        base64::engine::general_purpose::STANDARD.encode(&mask_bytes)
                    ));
                }
                Ok(("/v1/images/edits", body))
            }
        }
    }

    /// 提交出图：200 → 图片字节；504 且带 job_id → 转异步轮询。
    /// 其它状态码 / 连不上桥都如实报错，不伪造结果。
    fn submit_image(
        &self,
        request: &ImageJobRequest,
        wait_secs: u32,
    ) -> Result<SubmitOutcome, String> {
        let (path, body) = self.image_body(request, wait_secs)?;
        let url = format!("{}{}", self.url.trim_end_matches('/'), path);
        let token = checked_bridge_token(self)?;
        let response = ureq::post(&url)
            .timeout(std::time::Duration::from_secs(wait_secs as u64 + 30))
            .set("X-Bridge-Token", token)
            .send_json(body);
        match response {
            Ok(response) => {
                let status = response.status();
                let value: serde_json::Value = response
                    .into_json()
                    .map_err(|error| format!("响应解析失败（HTTP {status}）：{error}"))?;
                if status != 200 {
                    let message = value
                        .pointer("/error/message")
                        .and_then(|value| value.as_str())
                        .unwrap_or("未知服务错误");
                    return Err(format!("图片服务错误（HTTP {status}）：{message}"));
                }
                Ok(SubmitOutcome::Image(self.decode_first_image(&value)?))
            }
            Err(ureq::Error::Status(504, response)) => {
                // 生成还没完成：桥给了 job_id，转轮询。拿不到 job_id 就如实报错。
                let text = response.into_string().unwrap_or_default();
                let value: serde_json::Value =
                    serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
                let job_id = value
                    .get("job_id")
                    .and_then(|value| value.as_str())
                    .or_else(|| value.pointer("/error/job_id").and_then(|value| value.as_str()))
                    .map(str::trim)
                    .filter(|id| !id.is_empty());
                match job_id {
                    Some(id) => Ok(SubmitOutcome::Pending(id.to_owned())),
                    None => Err(
                        "媒体桥返回 504（生成未完成）但没带 job_id，无法轮询：请确认桥版本支持异步任务"
                            .to_owned(),
                    ),
                }
            }
            Err(error) => Err(bridge_error_text("提交失败", &error)),
        }
    }

    /// 查异步出图任务：pending / done（results 是文件名）/ error。
    fn poll_image_job(&self, job_id: &str) -> Result<JobPoll, String> {
        let id = safe_bridge_id(job_id)?;
        let url = format!(
            "{}/api/jobs/{id}",
            self.url.trim_end_matches('/')
        );
        let response = ureq::get(&url)
            .timeout(std::time::Duration::from_secs(20))
            .set("X-Bridge-Token", checked_bridge_token(self)?)
            .call()
            .map_err(|error| bridge_error_text("查询任务失败", &error))?;
        let value: serde_json::Value = response
            .into_json()
            .map_err(|error| format!("响应解析失败：{error}"))?;
        match value.get("status").and_then(|value| value.as_str()).unwrap_or("") {
            "done" => {
                let files = value
                    .get("results")
                    .and_then(|value| value.as_array())
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| item.as_str().map(str::to_owned))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                Ok(JobPoll::Done(files))
            }
            "error" => {
                let message = value
                    .get("error")
                    .and_then(|value| value.as_str())
                    .map(str::to_owned)
                    .or_else(|| {
                        value
                            .pointer("/error/message")
                            .and_then(|value| value.as_str())
                            .map(str::to_owned)
                    })
                    .unwrap_or_else(|| "媒体桥没有给出失败原因".to_owned());
                Ok(JobPoll::Failed(message))
            }
            // pending / queued / 其它未知状态：都按「还没完成」处理，不猜成功。
            _ => Ok(JobPoll::Pending),
        }
    }

    /// 下载任务成品文件的原始字节。
    fn download_image_file(&self, job_id: &str, name: &str) -> Result<Vec<u8>, String> {
        use std::io::Read;
        let id = safe_bridge_id(job_id)?;
        let file = safe_bridge_id(name)?;
        let url = format!(
            "{}/api/jobs/{id}/files/{file}",
            self.url.trim_end_matches('/')
        );
        let response = ureq::get(&url)
            .timeout(std::time::Duration::from_secs(120))
            .set("X-Bridge-Token", checked_bridge_token(self)?)
            .call()
            .map_err(|error| bridge_error_text("下载成品失败", &error))?;
        let mut bytes: Vec<u8> = Vec::new();
        response
            .into_reader()
            .read_to_end(&mut bytes)
            .map_err(|error| format!("读成品失败：{error}"))?;
        if bytes.is_empty() {
            return Err("媒体桥返回了空文件，不是有效图片".to_owned());
        }
        Ok(bytes)
    }

    /// 可信侧出图完整流程：提交 →（504 时）按间隔轮询 → 下载成品。
    ///
    /// 返回 `(图片字节, 异步 job id)`：同步直接出图时 job id 为 None。
    /// `max_wait_secs` 是总deadline：worker 离线会让任务永远 pending，
    /// 到期如实失败（错误文本说明可能原因），绝不无限等、也绝不伪造图片。
    /// 令牌只出现在请求头，不进返回值与错误文本。
    pub fn generate_blocking(
        &self,
        request: &ImageJobRequest,
        wait_secs: u32,
        poll_interval_secs: u64,
        max_wait_secs: u64,
    ) -> Result<(Vec<u8>, Option<String>), String> {
        if !self.is_configured() {
            return Err(
                "还没有配置媒体桥令牌：先在设置里保存地址与令牌（令牌只存在本机凭据管理器）"
                    .to_owned(),
            );
        }
        let started = std::time::Instant::now();
        let max_wait = std::time::Duration::from_secs(max_wait_secs.max(1));
        let interval = std::time::Duration::from_secs(poll_interval_secs.max(1));
        match self.submit_image(request, wait_secs)? {
            SubmitOutcome::Image(bytes) => Ok((bytes, None)),
            SubmitOutcome::Pending(job_id) => loop {
                if started.elapsed() >= max_wait {
                    return Err(format!(
                        "生成超时（已等 {} 分钟）：任务 {job_id} 仍在排队 —— 媒体桥的 worker 可能离线（那台机器没开）。如实失败，没有产出图片。",
                        max_wait.as_secs() / 60
                    ));
                }
                std::thread::sleep(interval);
                match self.poll_image_job(&job_id)? {
                    JobPoll::Pending => continue,
                    JobPoll::Failed(message) => {
                        return Err(format!("媒体桥任务 {job_id} 失败：{message}"));
                    }
                    JobPoll::Done(files) => {
                        let name = files.first().ok_or_else(|| {
                            format!("任务 {job_id} 已完成但 results 为空，拿不到成品文件名")
                        })?;
                        let bytes = self.download_image_file(&job_id, name)?;
                        return Ok((bytes, Some(job_id)));
                    }
                }
            },
        }
    }
}

/// 由提示词派生一组稳定色板，绘制渐变 + 同心边框的占位图（PNG 字节）。
fn mock_image(width: u32, height: u32, seed: &str) -> Result<Vec<u8>, String> {
    use image::{Rgba, RgbaImage};

    let width = width.max(1);
    let height = height.max(1);
    let mut hash: u32 = 0x9e37_79b9;
    for byte in seed.bytes() {
        hash ^= byte as u32;
        hash = hash.wrapping_mul(0x85eb_ca6b);
        hash ^= hash >> 13;
    }

    let accent = (hash % 360) as f32; // 色相
    let base_r = (0.60 + 0.25 * (accent / 360.0 * std::f32::consts::TAU).cos()) * 255.0;
    let base_g = (0.55 + 0.25 * ((accent / 360.0 * std::f32::consts::TAU) + 2.094).cos()) * 255.0;
    let base_b = (0.62 + 0.20 * ((accent / 360.0 * std::f32::consts::TAU) + 4.188).cos()) * 255.0;

    let mut img = RgbaImage::new(width, height);
    let ring_count = 3 + (hash % 4) as u32;
    for (x, y, pixel) in img.enumerate_pixels_mut() {
        let nx = x as f32 / width as f32;
        let ny = y as f32 / height as f32;
        // 对角渐变
        let t = (nx + ny) * 0.5;
        let r = (base_r * (0.72 + 0.28 * t)) as u8;
        let g = (base_g * (0.72 + 0.28 * (1.0 - t))) as u8;
        let b = (base_b * (0.78 + 0.22 * t)) as u8;
        // 同心边框（强调色）
        let dcx = nx - 0.5;
        let dcy = ny - 0.5;
        let dist = (dcx * dcx + dcy * dcy).sqrt() * 2.0;
        let ring = (dist * ring_count as f32 * 2.0).fract();
        let emphasize = ring > 0.85;
        *pixel = if emphasize {
            Rgba([240, 90, 54, 255]) // 强调色 #F05A36
        } else {
            Rgba([r, g, b, 255])
        };
    }

    let mut output = std::io::Cursor::new(Vec::new());
    image::write_buffer_with_format(
        &mut output,
        &img.into_raw(),
        width,
        height,
        image::ExtendedColorType::Rgba8,
        image::ImageFormat::Png,
    )
    .map_err(|error| format!("演示图编码失败：{error}"))?;
    Ok(output.into_inner())
}


/// 火山方舟（Ark）出图 provider：`POST {base}/images/generations`，Bearer 鉴权。
///
/// 与本地媒体桥的区别：云端同步返回（实测 4.5 约 8 秒），不需要 worker；
/// 尺寸有下限（[`VOLC_MIN_PIXELS`]），小于该面积会被 400 拒绝，这里自动放大。
pub struct VolcengineProvider {
    cfg: VolcengineConfig,
}

impl VolcengineProvider {
    pub fn from_config_value(cfg: VolcengineConfig) -> Self {
        Self { cfg }
    }

    pub fn from_env() -> Self {
        Self {
            cfg: VolcengineConfig::resolve(),
        }
    }

    pub fn is_configured(&self) -> bool {
        self.cfg.is_configured()
    }

    pub fn model(&self) -> &str {
        &self.cfg.model
    }

    /// 把界面选的宽高压到模型允许的范围：面积不足时等比放大并对齐 16 的倍数。
    fn size_for(width: u32, height: u32) -> String {
        let mut w = width.max(64);
        let mut h = height.max(64);
        if w * h < VOLC_MIN_PIXELS {
            let scale = (VOLC_MIN_PIXELS as f64 / (w as f64 * h as f64)).sqrt();
            w = ((w as f64 * scale).round() as u32) / 16 * 16;
            h = ((h as f64 * scale).round() as u32) / 16 * 16;
            while w * h < VOLC_MIN_PIXELS {
                w += 16;
                h += 16;
            }
        }
        format!("{}x{}", w.min(4096), h.min(4096))
    }

    fn post(&self, body: serde_json::Value) -> Result<serde_json::Value, String> {
        let url = format!("{}/images/generations", self.cfg.url.trim_end_matches('/'));
        let authorization = format!("Bearer {}", self.cfg.key);
        // F3：非回环 http 绝不交出 Bearer 密钥。
        let authorization = guarded_authorization(&authorization, &url)?;
        let response = ureq::post(&url)
            .timeout(std::time::Duration::from_secs(300))
            .set("Authorization", authorization)
            .send_json(body);
        match response {
            Ok(response) => response
                .into_json()
                .map_err(|error| format!("火山方舟响应解析失败：{error}")),
            Err(ureq::Error::Status(code, response)) => {
                let text = response.into_string().unwrap_or_default();
                let value: serde_json::Value =
                    serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
                let message = value
                    .pointer("/error/message")
                    .and_then(|value| value.as_str())
                    .unwrap_or(&text);
                Err(format!("火山方舟错误（HTTP {code}）：{message}"))
            }
            Err(error) => Err(format!("无法连接火山方舟：{error}")),
        }
    }
}

impl ImageProvider for VolcengineProvider {
    fn name(&self) -> &'static str {
        "volcengine"
    }

    fn is_connected(&self) -> bool {
        self.is_configured()
    }

    fn generate(&self, request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        if !self.is_configured() {
            return Err("火山方舟未配置 API Key".to_owned());
        }
        if request.mask_image.is_some() {
            return Err("火山方舟直连通道暂不支持局部遮罩（Mask）重绘，请切换到本地媒体桥或去掉遮罩后重试".to_owned());
        }
        let mut body = serde_json::json!({
            "model": self.cfg.model,
            "prompt": request.prompt,
            "size": Self::size_for(request.width, request.height),
            "response_format": "b64_json",
            "watermark": false,
        });
        // 反向约束：火山方舟 seedream 认独立的 `negative_prompt` 字段；留空不发送。
        if let Some(neg) = request.negative_prompt.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            body["negative_prompt"] = serde_json::json!(neg);
        }
        let value = self.post(body)?;
        use base64::Engine;
        let b64 = value
            .pointer("/data/0/b64_json")
            .and_then(|value| value.as_str())
            .ok_or_else(|| {
                let url = value.pointer("/data/0/url").and_then(|v| v.as_str());
                match url {
                    Some(url) => format!("返回了图片 URL 而不是 b64_json：{url}"),
                    None => "响应缺少 data[0].b64_json".to_owned(),
                }
            })?;
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|error| format!("Base64 解码失败：{error}"))
    }

    fn edit(&self, _request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        Err("火山方舟的图生图尚未接入（先用「修改」页的媒体桥）".to_owned())
    }
}

/// 通用的 OpenAI 兼容出图 provider。
///
/// 和 [`VolcengineProvider`] 的区别只是「没有火山专属开关」：地址、模型、密钥都由调用方给，
/// 用于模型中心里登记的任何 `文生图` 服务（火山、OpenAI、第三方网关都可以）。
/// 尺寸处理沿用同一套规则（面积不足时等比放大并按 16 对齐）。
pub struct OpenAiImageProvider {
    base_url: String,
    key: String,
    label: String,
    model: String,
}

impl OpenAiImageProvider {
    pub fn new(label: &str, base_url: &str, model: &str, key: &str) -> Self {
        Self {
            base_url: base_url.trim_end_matches('/').to_owned(),
            key: key.to_owned(),
            label: label.to_owned(),
            model: model.to_owned(),
        }
    }

    pub fn model(&self) -> &str {
        &self.model
    }
}

impl ImageProvider for OpenAiImageProvider {
    fn name(&self) -> &'static str {
        "model-center"
    }

    fn is_connected(&self) -> bool {
        !self.key.trim().is_empty() && !self.base_url.trim().is_empty()
    }

    fn generate(&self, request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        if !self.is_connected() {
            return Err(format!("「{}」没有可用的密钥", self.label));
        }
        if request.mask_image.is_some() {
            return Err(format!("「{}」暂不支持局部遮罩（Mask）重绘，请切换到本地媒体桥或去掉遮罩后重试", self.label));
        }
        let mut body = serde_json::json!({
            "model": self.model,
            "prompt": request.prompt,
            "size": VolcengineProvider::size_for(request.width, request.height),
            // 严格比例：muse2api 这类「比例关键词判定」的服务认 `1:1/16:9/...`，
            // 像素串 `1024x576` 不命中；带上 aspect_ratio 让比例服务有明确依据
            // （火山方舟等忽略未知字段，无副作用）。muse2api 不认 3:2/2:3，
            // 会落到 `elif r.aspect_ratio` 原样拼进提示词——仍比只有像素串强。
            "aspect_ratio": request.aspect_ratio.label(),
            "response_format": "b64_json",
        });
        // 火山方舟认这个开关：关掉「AI 生成」水印（其它服务忽略未知字段）
        if is_ark_host(&self.base_url) {
            body["watermark"] = serde_json::json!(false);
        }
        // 反向约束：按 OpenAI 兼容加性契约发送；不认识的网关会忽略该字段。
        if let Some(neg) = request.negative_prompt.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            body["negative_prompt"] = serde_json::json!(neg);
        }
        let url = format!("{}/images/generations", self.base_url);
        let authorization = format!("Bearer {}", self.key);
        let authorization = guarded_authorization(&authorization, &url)?;
        let response = ureq::post(&url)
            .timeout(std::time::Duration::from_secs(300))
            .set("Authorization", authorization)
            .send_json(body);
        let value = match response {
            Ok(response) => response
                .into_json::<serde_json::Value>()
                .map_err(|error| format!("「{}」响应解析失败：{error}", self.label))?,
            Err(ureq::Error::Status(code, response)) => {
                let text = response.into_string().unwrap_or_default();
                let value: serde_json::Value =
                    serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
                let message = value
                    .pointer("/error/message")
                    .and_then(|value| value.as_str())
                    .unwrap_or(&text);
                return Err(format!("「{}」错误（HTTP {code}）：{message}", self.label));
            }
            Err(error) => return Err(format!("无法连接「{}」：{error}", self.label)),
        };
        use base64::Engine;
        let b64 = value
            .pointer("/data/0/b64_json")
            .and_then(|value| value.as_str())
            .ok_or_else(|| {
                let url = value.pointer("/data/0/url").and_then(|v| v.as_str());
                match url {
                    Some(url) => format!("返回了图片 URL 而不是 b64_json：{url}"),
                    None => "响应缺少 data[0].b64_json".to_owned(),
                }
            })?;
        base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|error| format!("Base64 解码失败：{error}"))
    }

    fn edit(&self, request: &ImageJobRequest) -> Result<Vec<u8>, String> {
        openai_image_edit(
            &self.base_url,
            &self.key,
            &self.model,
            &self.label,
            request,
        )
    }
}

/// 参考图的 MIME：按扩展名判断，未知一律当 JPEG（大多数出图接口接受）。
fn image_mime_for(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_lowercase)
        .as_deref()
    {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => "image/jpeg",
    }
}

/// 这个地址是不是火山方舟 / BytePlus：只有它们认 `watermark` 开关。
fn is_ark_host(base_url: &str) -> bool {
    let host = base_url.to_lowercase();
    host.contains("volces.com") || host.contains("bytepluses.com")
}

/// OpenAI 兼容的「图生图」。
///
/// 协议（2026-11-10 用火山方舟 seedream 4.5 实测）：
/// 仍然打 `POST {base}/images/generations`，把参考图放进 `image` 数组，
/// 元素必须是 **data URL**（`data:image/jpeg;base64,...`）或公网 URL；
/// 直接塞裸 base64 会报 `invalid url specified`。
///
/// 参考图从 `request.source_image` 读，按扩展名判 MIME；
/// 结果和文生图一样取 `data[0].b64_json`。
fn openai_image_edit(
    base_url: &str,
    key: &str,
    model: &str,
    label: &str,
    request: &ImageJobRequest,
) -> Result<Vec<u8>, String> {
    // 火山方舟的 `image` 字段本来就是数组（支持 2–14 张参考图）：这里按顺序全传。
    let urls = source_data_urls(request, label)?;
    let mut body = serde_json::json!({
        "model": model,
        "prompt": request.prompt,
        "image": urls,
        "size": VolcengineProvider::size_for(request.width, request.height),
        // 同文生图：带上严格比例（见 generate 里的注释）
        "aspect_ratio": request.aspect_ratio.label(),
        "response_format": "b64_json",
    });
    // 火山方舟认这个开关：关掉「AI 生成」水印（其它服务忽略未知字段）
    if is_ark_host(base_url) {
        body["watermark"] = serde_json::json!(false);
    }
    // 反向约束：图生图同样按加性契约发送。
    if let Some(neg) = request.negative_prompt.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body["negative_prompt"] = serde_json::json!(neg);
    }
    let url = format!("{}/images/generations", base_url.trim_end_matches('/'));
    let authorization = format!("Bearer {key}");
    let authorization = guarded_authorization(&authorization, &url)?;
    let response = ureq::post(&url)
        .timeout(std::time::Duration::from_secs(300))
        .set("Authorization", authorization)
        .send_json(body);
    let value = match response {
        Ok(response) => response
            .into_json::<serde_json::Value>()
            .map_err(|error| format!("「{label}」响应解析失败：{error}"))?,
        Err(ureq::Error::Status(code, response)) => {
            let text = response.into_string().unwrap_or_default();
            let value: serde_json::Value =
                serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
            let message = value
                .pointer("/error/message")
                .and_then(|value| value.as_str())
                .unwrap_or(&text);
            return Err(format!("「{label}」图生图错误（HTTP {code}）：{message}"));
        }
        Err(error) => return Err(format!("无法连接「{label}」：{error}")),
    };
    let b64 = value
        .pointer("/data/0/b64_json")
        .and_then(|value| value.as_str())
        .ok_or_else(|| "响应缺少 data[0].b64_json".to_owned())?;
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|error| format!("Base64 解码失败：{error}"))
}

/// 当前生效的 provider：火山方舟（已配置）> 本地媒体桥（已配置）> 演示。
pub fn active_provider() -> Box<dyn ImageProvider> {
    // **显式演练开关**：设了 `YZ_FORCE_MOCK=1` 就只用本地假实现，
    // 哪怕火山方舟/媒体桥都配好了也不许静默升级成付费调用。
    // 起因：RISK R22 记录过两次"以为在演练、其实打了真上游"的意外扣费。
    if matches!(std::env::var("YZ_FORCE_MOCK").as_deref(), Ok("1") | Ok("true")) {
        return Box::new(MockImageProvider);
    }
    let volc = VolcengineConfig::resolve();
    if volc.is_configured() {
        return Box::new(VolcengineProvider::from_config_value(volc));
    }
    let bridge = BridgeConfig::resolve();
    if bridge.is_configured() {
        return Box::new(BridgeProvider::from_config_value(bridge));
    }
    Box::new(MockImageProvider)
}
#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yz-bridge-{name}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn source_image_size_guard_rejects_oversize_with_actionable_message() {
        // 20MB 上限：刚好等于上限放行，超 1 字节就明确拒绝（§9「对大图片明确大小限制」）。
        assert!(ensure_source_image_size(MAX_SOURCE_IMAGE_BYTES, Path::new("C:\\a.png")).is_ok());
        let error = ensure_source_image_size(MAX_SOURCE_IMAGE_BYTES + 1, Path::new("C:\\big.png"))
            .expect_err("超限必须报错");
        assert!(error.contains("超过上限"), "错误要直说超限：{error}");
        assert!(error.contains("20 MB"), "错误要给出上限值：{error}");
        assert!(error.contains("big.png"), "错误要指出是哪张图：{error}");
    }

    #[test]
    fn read_source_image_reads_small_file_and_reports_missing_file() {
        let dir = temp_root("source-size");
        std::fs::create_dir_all(&dir).unwrap();
        let small = dir.join("small.png");
        std::fs::write(&small, b"png").unwrap();
        assert_eq!(read_source_image(&small).unwrap(), b"png");
        let missing = dir.join("nope.png");
        let error = read_source_image(&missing).expect_err("缺失文件必须报错");
        assert!(error.contains("读取原图失败"), "错误要可读：{error}");
        let _ = std::fs::remove_dir_all(&dir);
    }
    #[test]
    fn credential_urls_reject_non_loopback_http_and_allow_the_matrix() {
        // 回环 http：本地媒体桥 / 假桥测试依赖，硬约束必须放行。
        for url in [
            "http://127.0.0.1:8402/v1",
            "http://localhost:8402/v1",
            "http://[::1]:8402/v1",
        ] {
            assert!(
                validate_credential_url(url, false).is_ok(),
                "回环 http 必须放行：{url}"
            );
        }
        // https：任何主机都放行。
        for url in [
            "https://ark.cn-beijing.volces.com/api/v3",
            "https://api.example.com/v1",
        ] {
            assert!(validate_credential_url(url, false).is_ok(), "https 必须放行：{url}");
        }
        // 非回环 http + 凭据：一律拒绝（默认不静默放行）。
        for url in ["http://bridge.example.com/v1", "http://10.0.0.5:8402/v1"] {
            let err = validate_credential_url(url, false).expect_err("非回环 http 必须拒");
            assert!(err.contains("HTTPS"), "{url} → {err}");
        }
        // 显式二次确认开关：只在调用方传 true 时放行（本模块所有入口传 false）。
        assert!(validate_credential_url("http://bridge.example.com/v1", true).is_ok());
        // 非法 URL / 缺主机 / 其它 scheme：拒绝且文案可读。
        for url in ["not-a-url", "ftp://example.com/v1", "http:///v1", ""] {
            assert!(validate_credential_url(url, false).is_err(), "非法地址必须拒：{url}");
        }
    }

    #[test]
    fn image_mime_detection_by_extension() {
        use std::path::Path;
        assert_eq!(image_mime_for(Path::new("a.png")), "image/png");
        assert_eq!(image_mime_for(Path::new("a.PNG")), "image/png");
        assert_eq!(image_mime_for(Path::new("a.webp")), "image/webp");
        assert_eq!(image_mime_for(Path::new("a.gif")), "image/gif");
        assert_eq!(image_mime_for(Path::new("a.jpg")), "image/jpeg");
        // 没扩展名 / 陌生扩展 → JPEG 兜底
        assert_eq!(image_mime_for(Path::new("noext")), "image/jpeg");
        assert_eq!(image_mime_for(Path::new("a.heic")), "image/jpeg");
    }

    #[test]
    fn token_priority_is_env_envfile_credential_none() {
        // 环境变量最优先
        assert_eq!(
            pick_token(Some("env-token".into()), Some("file".into()), Some("stored".into())),
            ("env-token".to_owned(), TokenOrigin::Env)
        );
        // 环境变量缺失/空白 → 令牌文件
        let file = std::env::temp_dir().join(format!(
            "yz-bridge-token-{}.txt",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::write(&file, "  file-token\n").expect("写令牌文件");
        assert_eq!(
            pick_token(
                Some("   ".into()),
                Some(file.display().to_string()),
                Some("stored".into())
            ),
            ("file-token".to_owned(), TokenOrigin::Env)
        );
        // 都缺失 → 凭据管理器
        assert_eq!(
            pick_token(None, None, Some("stored-token".into())),
            ("stored-token".to_owned(), TokenOrigin::CredentialStore)
        );
        // 全都没有 → 空 + none
        assert_eq!(
            pick_token(None, None, None),
            (String::new(), TokenOrigin::None)
        );
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn url_priority_is_env_settings_default() {
        assert_eq!(
            pick_url(Some("http://10.0.0.2:9000".into()), Some("http://127.0.0.1:9900")),
            "http://10.0.0.2:9000"
        );
        assert_eq!(
            pick_url(None, Some("https://bridge.example.com")),
            "https://bridge.example.com"
        );
        // 非法环境变量被跳过，落到 settings
        assert_eq!(
            pick_url(Some("bridge.local:8792".into()), Some("http://127.0.0.1:9900")),
            "http://127.0.0.1:9900"
        );
        // 都没有 → 默认
        assert_eq!(pick_url(None, None), DEFAULT_BRIDGE_URL);
        assert_eq!(pick_url(Some(String::new()), Some("  ")), DEFAULT_BRIDGE_URL);
    }

    #[test]
    fn validate_rejects_blank_token_and_bad_url() {
        assert!(BridgeConfig::validate("", "http://127.0.0.1:8792").is_err());
        assert!(BridgeConfig::validate("   ", "http://127.0.0.1:8792").is_err());
        assert!(BridgeConfig::validate("tok", "").is_err());
        assert!(BridgeConfig::validate("tok", "127.0.0.1:8792").is_err());
        assert!(BridgeConfig::validate("tok", "ftp://127.0.0.1:8792").is_err());
        assert!(BridgeConfig::validate("tok", "http://").is_err());

        let (token, url) =
            BridgeConfig::validate("  tok  ", " https://bridge.example.com ").expect("应当通过");
        assert_eq!(token, "tok");
        assert_eq!(url, "https://bridge.example.com");
    }

    #[test]
    fn save_and_delete_roundtrip() {
        // 用随机目标名，绝不碰用户真实的 YunZhang/MediaBridge；系统凭据写不进去时跳过。
        let target = format!(
            "{}-test-{}",
            MEDIA_BRIDGE_TARGET,
            uuid::Uuid::new_v4().simple()
        );
        if credentials::save(&target, "probe").is_err() {
            eprintln!("系统凭据不可写（非 Windows 或权限不足），跳过保存/清除往返测试");
            return;
        }
        let _ = credentials::delete(&target);

        let root = temp_root("save");
        save_bridge_config_with(&root, &target, "  tok-123  ", " http://127.0.0.1:9900 ")
            .expect("保存应当成功");
        assert_eq!(credentials::load(&target).as_deref(), Some("tok-123"));
        assert_eq!(
            AppSettings::load(&root).bridge_url.as_deref(),
            Some("http://127.0.0.1:9900")
        );

        if std::env::var("PC_BRIDGE_TOKEN").is_err()
            && std::env::var("PC_BRIDGE_TOKEN_FILE").is_err()
        {
            let config = BridgeConfig::resolve_with(&root, &target);
            assert_eq!(config.token, "tok-123");
            assert_eq!(config.origin(), TokenOrigin::CredentialStore);
            assert!(config.is_configured());
            if std::env::var("PC_BRIDGE_URL").is_err() {
                assert_eq!(config.url, "http://127.0.0.1:9900");
            }
        }

        delete_bridge_config_with(&root, &target).expect("清除应当成功");
        assert!(credentials::load(&target).is_none(), "凭据应被删除");
        assert_eq!(AppSettings::load(&root).bridge_url, None, "地址应被清空");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn save_validates_before_writing_anything() {
        let root = temp_root("invalid");
        assert!(
            save_bridge_config_with(&root, "YunZhang/MediaBridge-no-write", "", "http://127.0.0.1:8792")
                .is_err()
        );
        assert!(!root.exists(), "校验失败不该创建数据目录/设置文件");
    }

    #[test]
    fn from_config_value_keeps_url_and_token() {
        let provider = BridgeProvider::from_config_value(BridgeConfig {
            url: "http://127.0.0.1:1".to_owned(),
            token: "tok".to_owned(),
            origin: TokenOrigin::CredentialStore,
        });
        assert!(provider.is_configured());
        assert!(provider.is_connected());
        assert_eq!(provider.name(), "bridge");
    }

    /// 运行中取消能力的如实探测：当前所有 provider 都是阻塞请求，
    /// 一律 false —— 界面据此显示「运行中不可取消」，不假装支持。
    #[test]
    fn no_provider_claims_running_cancel() {
        let providers: Vec<Box<dyn ImageProvider>> = vec![
            Box::new(DisconnectedProvider),
            Box::new(MockImageProvider),
            Box::new(BridgeProvider::new(DEFAULT_BRIDGE_URL, "tok")),
            Box::new(VolcengineProvider::from_config_value(VolcengineConfig::default())),
            Box::new(OpenAiImageProvider::new("测试", "http://127.0.0.1:9", "m", "k")),
        ];
        for provider in providers {
            assert!(
                !provider.supports_cancel_running(),
                "{} 不应谎称支持运行中取消",
                provider.name()
            );
        }
    }

    // ── 可信侧出图流程（假桥只监听 127.0.0.1 随机端口，不碰真实服务）──────

    /// 读满一个请求（头部 + Content-Length 指定的 body）再回应，避免 Windows RST。
    fn read_full_request(stream: &mut std::net::TcpStream) -> Vec<u8> {
        use std::io::Read;
        let mut data: Vec<u8> = Vec::new();
        let mut buffer = [0u8; 4096];
        loop {
            if let Some(pos) = data.windows(4).position(|window| window == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&data[..pos]).to_ascii_lowercase();
                let length = head
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("content-length:")?
                            .trim()
                            .parse::<usize>()
                            .ok()
                    })
                    .unwrap_or(0);
                let body_start = pos + 4;
                while data.len() < body_start + length {
                    match stream.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(count) => data.extend_from_slice(&buffer[..count]),
                    }
                }
                return data;
            }
            match stream.read(&mut buffer) {
                Ok(0) | Err(_) => return data,
                Ok(count) => data.extend_from_slice(&buffer[..count]),
            }
        }
    }

    /// 假桥：按顺序吐 (状态码, body)，并记录请求路径供断言。
    fn fake_image_bridge(
        responses: Vec<(u16, Vec<u8>)>,
    ) -> (String, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        use std::io::{Read, Write};
        use std::sync::{Arc, Mutex};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let paths = Arc::new(Mutex::new(Vec::new()));
        let recorder = Arc::clone(&paths);
        std::thread::spawn(move || {
            for (status, body) in responses {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let request = read_full_request(&mut stream);
                let head = String::from_utf8_lossy(&request);
                let path = head
                    .lines()
                    .next()
                    .unwrap_or("")
                    .split(' ')
                    .nth(1)
                    .unwrap_or("")
                    .to_owned();
                recorder.lock().unwrap().push(path);
                let reason = match status {
                    200 => "OK",
                    504 => "Gateway Timeout",
                    _ => "Error",
                };
                let header = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&body);
                let _ = stream.flush();
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(2)));
                let mut sink = [0u8; 1024];
                while let Ok(count) = stream.read(&mut sink) {
                    if count == 0 {
                        break;
                    }
                }
            }
        });
        (format!("http://{addr}"), paths)
    }

    fn image_request(prompt: &str) -> ImageJobRequest {
        ImageJobRequest {
            operation: ImageOperation::Generate,
            prompt: prompt.to_owned(),
            source_image: None,
            source_images: Vec::new(),
            mask_image: None,
            negative_prompt: None,
            preferred_provider_id: None,
            aspect_ratio: crate::AspectRatio::Landscape,
            width: 1536,
            height: 1024,
            count: 1,
        }
    }

    fn bridge_at(url: &str) -> BridgeProvider {
        BridgeProvider::new(url, "tok")
    }

    /// 同步路径：200 直接返回 b64_json，解码成原始字节，没有 job id。
    #[test]
    fn immediate_image_decodes_b64() {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD.encode([1u8, 2, 3]);
        let body = format!(r#"{{"data":[{{"b64_json":"{b64}"}}]}}"#);
        let (url, paths) = fake_image_bridge(vec![(200, body.into_bytes())]);
        let (bytes, job_id) = bridge_at(&url)
            .generate_blocking(&image_request("一只猫"), 1, 1, 5)
            .unwrap();
        assert_eq!(bytes, vec![1u8, 2, 3]);
        assert!(job_id.is_none(), "同步出图没有异步 job id");
        assert_eq!(paths.lock().unwrap().as_slice(), ["/v1/images/generations"]);
    }

    /// 异步路径：504+job_id → 轮询 pending → done → 按文件名下载原始字节。
    #[test]
    fn async_504_poll_and_download_round_trip() {
        let (url, paths) = fake_image_bridge(vec![
            (504, br#"{"job_id":"job-7"}"#.to_vec()),
            (200, br#"{"status":"pending"}"#.to_vec()),
            (200, br#"{"status":"done","results":["out.webp"]}"#.to_vec()),
            (200, vec![9u8; 2048]),
        ]);
        let (bytes, job_id) = bridge_at(&url)
            .generate_blocking(&image_request("一只猫"), 1, 1, 60)
            .unwrap();
        assert_eq!(bytes, vec![9u8; 2048]);
        assert_eq!(job_id.as_deref(), Some("job-7"));
        assert_eq!(
            paths.lock().unwrap().as_slice(),
            [
                "/v1/images/generations",
                "/api/jobs/job-7",
                "/api/jobs/job-7",
                "/api/jobs/job-7/files/out.webp",
            ],
            "轮询与下载必须打真实契约的端点"
        );
    }

    /// 桥说失败就如实失败，带上桥给的原因。
    #[test]
    fn error_status_reports_bridge_reason() {
        let (url, _paths) = fake_image_bridge(vec![
            (504, br#"{"job_id":"job-9"}"#.to_vec()),
            (200, br#"{"status":"error","error":"worker rejected"}"#.to_vec()),
        ]);
        let error = bridge_at(&url)
            .generate_blocking(&image_request("x"), 1, 1, 60)
            .unwrap_err();
        assert!(error.contains("worker rejected"), "{error}");
        assert!(error.contains("job-9"), "{error}");
    }

    /// worker 离线 → 永远 pending：到 deadline 如实失败，不无限等、不伪造图片。
    #[test]
    fn pending_until_deadline_fails_honestly() {
        let (url, _paths) = fake_image_bridge(vec![
            (504, br#"{"job_id":"job-x"}"#.to_vec()),
            (200, br#"{"status":"pending"}"#.to_vec()),
            (200, br#"{"status":"pending"}"#.to_vec()),
        ]);
        let error = bridge_at(&url)
            .generate_blocking(&image_request("x"), 1, 1, 1)
            .unwrap_err();
        assert!(error.contains("超时"), "{error}");
        assert!(error.contains("worker"), "{error}");
        assert!(error.contains("job-x"), "{error}");
    }

    /// 未配置令牌：不发请求，如实报错。
    #[test]
    fn unconfigured_bridge_fails_before_any_request() {
        let provider = BridgeProvider::new("http://127.0.0.1:1", "");
        let error = provider
            .generate_blocking(&image_request("x"), 1, 1, 5)
            .unwrap_err();
        assert!(error.contains("令牌"), "{error}");
    }

    /// 任务 id / 文件名会拼进 URL：路径穿越一律拒绝。
    #[test]
    fn unsafe_job_ids_and_names_are_rejected() {
        assert!(safe_bridge_id("../etc/passwd").is_err());
        assert!(safe_bridge_id("a/b").is_err());
        assert!(safe_bridge_id("a\\b").is_err());
        assert!(safe_bridge_id("..").is_err());
        assert!(safe_bridge_id(".").is_err());
        assert!(safe_bridge_id("   ").is_err());
        assert_eq!(safe_bridge_id("job-7").unwrap(), "job-7");
        assert_eq!(safe_bridge_id("out.webp").unwrap(), "out.webp");
    }

    /// 令牌绝不出现在错误文本里（504 无 job_id / 鉴权失败两条路径）。
    #[test]
    fn error_texts_never_leak_the_token() {
        let secret = "SECRET-TOK-DO-NOT-LEAK";
        let (url, _paths) = fake_image_bridge(vec![(504, br#"{"error":"no job id"}"#.to_vec())]);
        let provider = BridgeProvider::new(&url, secret);
        let error = provider
            .generate_blocking(&image_request("x"), 1, 1, 5)
            .unwrap_err();
        assert!(!error.contains(secret), "错误文本泄漏令牌：{error}");

        let (url2, _paths2) = fake_image_bridge(vec![(
            401,
            br#"{"error":{"message":"unauthorized"}}"#.to_vec(),
        )]);
        let error2 = BridgeProvider::new(&url2, secret)
            .generate_blocking(&image_request("x"), 1, 1, 5)
            .unwrap_err();
        assert!(!error2.contains(secret), "错误文本泄漏令牌：{error2}");
    }

    /// 图生图走 /v1/images/edits，参考图以 data URL 发送。
    #[test]
    fn edit_endpoint_sends_reference_image() {
        use base64::Engine;
        let dir = std::env::temp_dir().join(format!(
            "yz-bridge-edit-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("src.png");
        std::fs::write(&source, [1u8, 2, 3]).unwrap();
        let b64 = base64::engine::general_purpose::STANDARD.encode([7u8, 8]);
        let body = format!(r#"{{"data":[{{"b64_json":"{b64}"}}]}}"#);
        let (url, paths) = fake_image_bridge(vec![(200, body.into_bytes())]);
        let mut request = image_request("改一下");
        request.operation = ImageOperation::Edit;
        request.source_image = Some(source);
        let (bytes, job_id) = bridge_at(&url)
            .generate_blocking(&request, 1, 1, 5)
            .unwrap();
        assert_eq!(bytes, vec![7u8, 8]);
        assert!(job_id.is_none());
        assert_eq!(paths.lock().unwrap().as_slice(), ["/v1/images/edits"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}




#[cfg(test)]
mod volc_tests {
    use super::*;

    fn parse(size: &str) -> (u32, u32) {
        let (w, h) = size.split_once('x').expect("宽x高");
        (w.parse().unwrap(), h.parse().unwrap())
    }

    #[test]
    fn size_scales_up_to_min_pixels() {
        // 3:2 @1024 只有约 70 万像素，必须被放大到模型下限以上
        let size = VolcengineProvider::size_for(1024, 683);
        let (w, h) = parse(&size);
        assert!(w * h >= VOLC_MIN_PIXELS, "{size} 仍低于下限");
    }

    #[test]
    fn size_keeps_large_input_unchanged() {
        assert_eq!(VolcengineProvider::size_for(2048, 2048), "2048x2048");
    }

    fn edit_request(single: Option<std::path::PathBuf>, many: Vec<std::path::PathBuf>) -> ImageJobRequest {
        ImageJobRequest {
            operation: ImageOperation::Edit,
            prompt: "测试".to_owned(),
            source_image: single,
            source_images: many,
            mask_image: None,
            negative_prompt: None,
            preferred_provider_id: None,
            aspect_ratio: crate::AspectRatio::Landscape,
            width: 1024,
            height: 768,
            count: 1,
        }
    }

    /// 多参考图（M2-4）：单图旧路径行为不变；多图按顺序合并、去重。
    #[test]
    fn sources_merges_single_and_multiple_in_order_and_dedupes() {
        let single_only = edit_request(Some("C:\\a.png".into()), vec![]);
        assert_eq!(single_only.sources().len(), 1, "旧调用（只有 source_image）必须照旧");

        let merged = edit_request(
            Some("C:\\a.png".into()),
            vec!["C:\\b.png".into(), "C:\\a.png".into(), "C:\\c.png".into()],
        );
        let names: Vec<String> = merged
            .sources()
            .iter()
            .map(|path| path.display().to_string())
            .collect();
        assert_eq!(
            names,
            vec!["C:\\a.png", "C:\\b.png", "C:\\c.png"],
            "顺序 = source_image 在前，重复的 a 被去掉"
        );

        let many_only = edit_request(None, vec!["C:\\x.png".into()]);
        assert_eq!(many_only.sources().len(), 1);
    }

    /// 多张参考图都要读进 data URL；空请求/空文件必须给可读错误，不静默。
    #[test]
    fn source_data_urls_reads_every_source_and_rejects_empty_requests() {
        let dir = std::env::temp_dir().join(format!(
            "yz-multi-source-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.png");
        let b = dir.join("b.jpg");
        std::fs::write(&a, b"AAA").unwrap();
        std::fs::write(&b, b"BBB").unwrap();
        let request = edit_request(None, vec![a.clone(), b.clone()]);
        let urls = source_data_urls(&request, "测试").expect("两张图都该读进来");
        assert_eq!(urls.len(), 2);
        assert!(urls[0].starts_with("data:image/png;base64,"), "{}", urls[0]);
        assert!(urls[1].starts_with("data:image/jpeg;base64,"), "{}", urls[1]);

        let empty_request = edit_request(None, vec![]);
        let error = source_data_urls(&empty_request, "测试").expect_err("没有图必须报错");
        assert!(error.contains("需要一张参考图"), "{error}");

        let empty_file = dir.join("empty.png");
        std::fs::write(&empty_file, b"").unwrap();
        let error = source_data_urls(&edit_request(None, vec![empty_file]), "测试")
            .expect_err("空文件必须报错");
        assert!(error.contains("空文件"), "{error}");

        let _ = std::fs::remove_dir_all(&dir);
    }
}

