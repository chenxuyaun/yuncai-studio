//! DeepSeek Harness (DSH) 原生集成层 + 系统运行遥测。
//!
//! 职责：
//! 1. **环境发现与探活**：识别 `~/.dsh`、`dshvenv` 运行时（`deepseek-harness-sdk-runtime-win-x64.exe`）、
//!    Magpie 本地网关 (`127.0.0.1:3425`)、媒体桥 (`8792`)、DSH Web UI (`3080`) 与模型代理 (`8402`)。
//! 2. **安全配置解析**：读取 `~/.dsh/settings.yaml` 模型目录与 `~/.dsh/.env` 变量（密钥只在服务端请求头
//!    使用，绝不落入返回体或前端），并与 YunZhang 模型中心无缝融合。
//! 3. **增强多轮对话与模型路由**：支持指定模型/提供商、多轮上下文、`reasoning_content` 思维链提取、
//!    真实延迟测速（probe）、回退链（fallback chain）及真实调用统计持久化。
//! 4. **Skills / Sessions / MCP Tool Normalizer / SDK Runtime**：直读 `~/.dsh/skills`、`.agents/skills`、
//!    `~/.dsh/sessions`、`tool-normalizer-summary.json`、`tool-normalizer-events.jsonl`，并可拉起
//!    `harness_rs::dsh::Runtime`（`--profile sdk`）与 `--profile web` 服务。
//! 5. **系统主机遥测**：通过 Win32 API 实时采集 CPU、内存、磁盘容量及端口在线状态。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::{Read, Seek, SeekFrom};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::models;

const DSH_WEB_PORT: u16 = 3080;
const MAGPIE_DEFAULT_BASE: &str = "http://127.0.0.1:3425/v1";
const MAX_HTTP_ERROR_CHARS: usize = 200;
const MAX_CHAT_VISION_IMAGES: usize = 4;
const MAX_CHAT_VISION_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_CHAT_VISION_TOTAL_BYTES: u64 = 40 * 1024 * 1024;

/// DSH Web 守护进程托管（用户主动拉起时才启动，退出时随宿主关闭）。
static DSH_WEB_CHILD: OnceLock<Mutex<Option<Child>>> = OnceLock::new();

#[cfg(windows)]
static PREV_CPU_TIMES: OnceLock<Mutex<Option<(u64, u64, u64)>>> = OnceLock::new();

fn dsh_web_mutex() -> &'static Mutex<Option<Child>> {
    DSH_WEB_CHILD.get_or_init(|| Mutex::new(None))
}

// ── 路径与环境发现 ────────────────────────────────────────────────────

pub fn dsh_home() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("DSH_HOME") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    dirs::home_dir().map(|h| h.join(".dsh"))
}

pub fn dsh_runtime_exe() -> Option<PathBuf> {
    if let Ok(custom) = std::env::var("DSH_RUNTIME") {
        let p = PathBuf::from(custom.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let home = dirs::home_dir()?;
    let candidates = [
        home.join("dshvenv")
            .join("Lib")
            .join("site-packages")
            .join("deepseek_harness_runtime")
            .join("runtime")
            .join("deepseek-harness-sdk-runtime-win-x64.exe"),
        home.join("dshvenv")
            .join("Lib")
            .join("site-packages")
            .join("deepseek_harness_runtime")
            .join("runtime")
            .join("deepseek-harness-sdk-runtime"),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

pub fn dsh_venv_python() -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    let p = home.join("dshvenv").join("Scripts").join("python.exe");
    p.is_file().then_some(p)
}

pub fn workspace_root() -> Option<PathBuf> {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    for anc in manifest_dir.ancestors() {
        if anc.join("Cargo.toml").is_file() && anc.join("engine").join("harness").is_dir() {
            return Some(anc.to_path_buf());
        }
    }
    None
}

pub(crate) fn probe_local_port(port: u16) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    TcpStream::connect_timeout(&addr, Duration::from_millis(60)).is_ok()
}

pub(crate) fn saios_dir(root: &Path) -> PathBuf {
    root.join("saios")
}

pub(crate) fn read_json_valid<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<T>(&raw).ok()
}

pub(crate) fn read_json_or<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    read_json_valid(path).unwrap_or_default()
}

/// 读-改-写 JSON 的统一闸门（Q5）：拿跨进程文件锁 → 读 → 调 `mutate` → 原子写。
/// 锁按**目标文件**粒度；同线程重入安全；拿不到锁如实报错，绝不静默覆盖别人的写入。
/// 返回 `mutate` 的结果；`mutate` 返回 Err 时整个操作失败、文件不动。
pub(crate) fn with_json_lock<T, R, F>(path: &Path, mutate: F) -> Result<R, String>
where
    F: FnOnce(T) -> Result<(T, R), String>,
    T: serde::de::DeserializeOwned + Default + Serialize,
{
    let _guard = crate::store_lock::FileLock::acquire(path)?;
    let store: T = read_json_or(path);
    let (store, result) = mutate(store)?;
    write_json_atomic(path, &store)?;
    Ok(result)
}

pub(crate) fn write_json_atomic<T: Serialize>(path: &Path, data: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let raw = serde_json::to_string_pretty(data).map_err(|e| format!("序列化失败：{e}"))?;
    crate::write_text_atomic(path, &raw).map_err(|e| format!("写入失败：{e}"))
}

// ── .env 安全读取（仅内存使用，永不输出） ─────────────────────────────

pub fn load_env_file(path: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(text) = std::fs::read_to_string(path) else {
        return map;
    };
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim().trim_start_matches("export ").trim();
        let mut val = v.trim();
        if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
            || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
        {
            val = &val[1..val.len() - 1];
        }
        if !key.is_empty() && !val.is_empty() {
            map.insert(key.to_owned(), val.to_owned());
        }
    }
    map
}

fn load_dsh_env_map() -> HashMap<String, String> {
    let Some(home) = dsh_home() else {
        return HashMap::new();
    };
    load_env_file(&home.join(".env"))
}

fn resolve_dsh_env_secret_with_map(
    var_name: &str,
    env_map: Option<&HashMap<String, String>>,
) -> Option<String> {
    let name = var_name.trim();
    if name.is_empty() {
        return None;
    }
    if let Ok(v) = std::env::var(name) {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_owned());
        }
    }
    if let Some(map) = env_map {
        return map.get(name).cloned();
    }
    let home = dsh_home()?;
    load_env_file(&home.join(".env")).get(name).cloned()
}

fn resolve_dsh_env_secret(var_name: &str) -> Option<String> {
    resolve_dsh_env_secret_with_map(var_name, None)
}

// ── ~/.dsh/settings.yaml 模型目录解析 ─────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DshYamlModel {
    pub id: String,
    pub name: String,
    pub provider_key: String,
    pub provider_name: String,
    pub base_url: String,
    #[serde(skip)]
    pub api_key_env: String,
    pub context_window: Option<u64>,
    pub input_modalities: Vec<String>,
    pub supports_reasoning: bool,
    pub has_key: bool,
}

#[derive(Default)]
struct PartialProvider {
    display_name: String,
    base_url: String,
    api_key_env: String,
    has_inline_key: bool,
    models: Vec<DshYamlModel>,
}

fn unquote_yaml(raw: &str) -> String {
    let s = raw.trim();
    if (s.starts_with('"') && s.ends_with('"') && s.len() >= 2)
        || (s.starts_with('\'') && s.ends_with('\'') && s.len() >= 2)
    {
        s[1..s.len() - 1].to_owned()
    } else {
        s.to_owned()
    }
}

/// 从 `~/.dsh/settings.yaml` 提取 `llm-pi-ai.providers` 下声明的模型及端点元数据。
///
/// 只检查密钥存在性（env 是否可读/是否有配置字段），绝不提取、回传或记录密钥明文。
pub fn parse_dsh_settings_models(yaml_text: &str) -> Vec<DshYamlModel> {
    let env_map = load_dsh_env_map();
    parse_dsh_settings_models_with_env(yaml_text, Some(&env_map))
}

fn parse_dsh_settings_models_with_env(
    yaml_text: &str,
    env_map: Option<&HashMap<String, String>>,
) -> Vec<DshYamlModel> {
    let mut out = Vec::new();
    let mut in_llm_section = false;
    let mut in_providers = false;
    let mut current_provider_id: Option<String> = None;
    let mut current_provider = PartialProvider::default();
    let mut in_models = false;
    let mut current_model: Option<DshYamlModel> = None;

    let flush_model =
        |prov_id: &str, prov: &mut PartialProvider, cur: &mut Option<DshYamlModel>| {
            if let Some(mut m) = cur.take() {
                m.provider_key = prov_id.to_owned();
                m.provider_name = if prov.display_name.is_empty() {
                    prov_id.to_owned()
                } else {
                    prov.display_name.clone()
                };
                m.base_url = prov.base_url.clone();
                m.api_key_env = prov.api_key_env.clone();
                m.has_key = prov.has_inline_key
                    || (!prov.api_key_env.is_empty()
                        && resolve_dsh_env_secret_with_map(&prov.api_key_env, env_map).is_some());
                prov.models.push(m);
            }
        };

    let flush_provider = |prov_id: &mut Option<String>,
                          prov: &mut PartialProvider,
                          cur_m: &mut Option<DshYamlModel>,
                          all: &mut Vec<DshYamlModel>| {
        if let Some(pid) = prov_id.take() {
            flush_model(&pid, prov, cur_m);
            all.extend(prov.models.drain(..));
        }
        *prov = PartialProvider::default();
    };

    for raw in yaml_text.lines() {
        let stripped = raw.trim();
        if stripped.is_empty() || stripped.starts_with('#') {
            continue;
        }
        let indent = raw.len() - raw.trim_start().len();

        if indent == 0 {
            flush_provider(
                &mut current_provider_id,
                &mut current_provider,
                &mut current_model,
                &mut out,
            );
            in_llm_section = stripped.starts_with("llm-pi-ai:");
            in_providers = false;
            in_models = false;
            continue;
        }
        if !in_llm_section {
            continue;
        }

        if indent == 2 {
            flush_provider(
                &mut current_provider_id,
                &mut current_provider,
                &mut current_model,
                &mut out,
            );
            in_providers = stripped.starts_with("providers:");
            in_models = false;
            continue;
        }
        if !in_providers {
            continue;
        }

        if indent == 4 && stripped.ends_with(':') {
            flush_provider(
                &mut current_provider_id,
                &mut current_provider,
                &mut current_model,
                &mut out,
            );
            current_provider_id = Some(stripped.trim_end_matches(':').trim().to_owned());
            in_models = false;
            continue;
        }

        let Some(ref pid) = current_provider_id.clone() else {
            continue;
        };

        if indent == 6 {
            if stripped.starts_with("models:") {
                in_models = true;
                continue;
            }
            in_models = false;
            if let Some((k, v)) = stripped.split_once(':') {
                let val = unquote_yaml(v);
                match k.trim() {
                    "displayName" => current_provider.display_name = val,
                    "baseURL" | "baseUrl" => current_provider.base_url = val,
                    "apiKeyEnv" => current_provider.api_key_env = val,
                    "apiKey" => current_provider.has_inline_key = !val.is_empty(),
                    _ => {}
                }
            }
            continue;
        }

        if in_models && indent >= 8 {
            if let Some(rest) = stripped.strip_prefix("- id:") {
                flush_model(pid, &mut current_provider, &mut current_model);
                current_model = Some(DshYamlModel {
                    id: unquote_yaml(rest),
                    name: String::new(),
                    provider_key: pid.clone(),
                    provider_name: String::new(),
                    base_url: String::new(),
                    api_key_env: String::new(),
                    context_window: None,
                    input_modalities: vec!["text".to_owned()],
                    supports_reasoning: false,
                    has_key: false,
                });
                continue;
            }
            if let Some(ref mut m) = current_model {
                if let Some((k, v)) = stripped.split_once(':') {
                    match k.trim() {
                        "name" => m.name = unquote_yaml(v),
                        "contextWindow" => m.context_window = unquote_yaml(v).parse().ok(),
                        "reasoningEfforts" => m.supports_reasoning = true,
                        "input" => {
                            let inner = v.trim().trim_start_matches('[').trim_end_matches(']');
                            let mods: Vec<String> = inner
                                .split(',')
                                .map(|x| unquote_yaml(x))
                                .filter(|x| !x.is_empty())
                                .collect();
                            if !mods.is_empty() {
                                m.input_modalities = mods;
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }

    flush_provider(
        &mut current_provider_id,
        &mut current_provider,
        &mut current_model,
        &mut out,
    );
    // 去重相同 model.id（magpie 与 magpie-responses 可能重用同一 model id）
    let mut seen = BTreeSet::new();
    out.into_iter()
        .filter(|m| seen.insert(m.id.clone()))
        .collect()
}

static DSH_MODELS_CACHE: OnceLock<Mutex<Option<(PathBuf, Instant, Vec<DshYamlModel>)>>> =
    OnceLock::new();
static ROUTER_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn router_mutex() -> &'static Mutex<()> {
    ROUTER_LOCK.get_or_init(|| Mutex::new(()))
}

pub fn load_dsh_models_from_disk() -> Vec<DshYamlModel> {
    let Some(home) = dsh_home() else {
        return Vec::new();
    };
    let cache = DSH_MODELS_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ref cached_home, ts, ref items)) = *guard {
            if cached_home == &home && ts.elapsed() < Duration::from_millis(2000) {
                return items.clone();
            }
        }
    }
    let parsed = match std::fs::read_to_string(home.join("settings.yaml")) {
        Ok(yaml) => {
            let env_map = load_env_file(&home.join(".env"));
            parse_dsh_settings_models_with_env(&yaml, Some(&env_map))
        }
        Err(_) => Vec::new(),
    };
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((home, Instant::now(), parsed.clone()));
    }
    parsed
}

// ── 对话服务解析与统计 ─────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessageInput {
    pub role: String,
    pub content: String,
}

/// 校验聊天视觉输入路径并返回 canonical 路径。只允许读取应用数据目录内的图片，
/// 同时限制图片数量、格式、单文件与本轮总大小，避免路径逃逸和超大请求体。
pub fn validate_chat_image_paths(root: &Path, paths: &[String]) -> Result<Vec<PathBuf>, String> {
    if paths.len() > MAX_CHAT_VISION_IMAGES {
        return Err(format!("一次最多发送 {MAX_CHAT_VISION_IMAGES} 张图片"));
    }
    let canonical_root = root
        .canonicalize()
        .map_err(|_| "无法校验云章数据目录，图片未发送".to_owned())?;
    let mut total_bytes = 0u64;
    let mut result = Vec::with_capacity(paths.len());
    for raw in paths {
        let raw = raw.trim();
        if raw.is_empty() {
            return Err("图片路径为空，请移除后重新添加图片".to_owned());
        }
        let path = Path::new(raw)
            .canonicalize()
            .map_err(|_| "有一张参考图片已不存在，请重新添加后发送".to_owned())?;
        if !path.starts_with(&canonical_root) {
            return Err("出于安全考虑，对话只能读取云章数据目录内的图片".to_owned());
        }
        if !path.is_file() {
            return Err("参考图片不是可读取的文件，请重新添加".to_owned());
        }
        let ext = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif") {
            return Err("视觉问答仅支持 PNG、JPG、WebP 或 GIF 图片".to_owned());
        }
        let size = std::fs::metadata(&path)
            .map_err(|_| "无法读取参考图片信息，请重新添加".to_owned())?
            .len();
        if size == 0 || size > MAX_CHAT_VISION_IMAGE_BYTES {
            return Err("单张图片为空或超过 20 MB，请更换或压缩后再试".to_owned());
        }
        total_bytes = total_bytes.saturating_add(size);
        if total_bytes > MAX_CHAT_VISION_TOTAL_BYTES {
            return Err("本轮图片总大小超过 40 MB，请减少图片或先压缩".to_owned());
        }
        let normalized = normalize_windows_verbatim_path(&path);
        if !result.contains(&normalized) {
            result.push(normalized);
        }
    }
    Ok(result)
}

/// `canonicalize` returns Windows verbatim paths (`\\?\C:\...`). They work for Rust I/O,
/// but leaking them into persisted UI attachment paths breaks normal file URL conversion.
fn normalize_windows_verbatim_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(local) = value.strip_prefix(r"\\?\") {
            return PathBuf::from(local);
        }
    }
    path.to_path_buf()
}

fn chat_image_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/png",
    }
}

fn chat_wire_messages(
    root: &Path,
    messages: &[ChatMessageInput],
    image_paths: &[PathBuf],
) -> Result<Vec<Value>, String> {
    if messages.is_empty() {
        return Err("没有可发送的消息内容".to_owned());
    }
    let validated = if image_paths.is_empty() {
        Vec::new()
    } else {
        let raw = image_paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        validate_chat_image_paths(root, &raw)?
    };
    let image_message_index = if validated.is_empty() {
        None
    } else {
        Some(
            messages
                .iter()
                .rposition(|message| message.role == "user")
                .ok_or_else(|| "视觉输入缺少对应的用户消息".to_owned())?,
        )
    };
    let mut image_parts = Vec::with_capacity(validated.len());
    for path in &validated {
        let bytes =
            std::fs::read(path).map_err(|_| "读取参考图片失败，请重新添加后再试".to_owned())?;
        let data_url = format!(
            "data:{};base64,{}",
            chat_image_mime(path),
            base64::engine::general_purpose::STANDARD.encode(bytes)
        );
        image_parts.push(json!({ "type": "image_url", "image_url": { "url": data_url } }));
    }

    let mut wire = Vec::with_capacity(messages.len());
    for (index, message) in messages.iter().enumerate() {
        if Some(index) == image_message_index {
            let mut content = Vec::with_capacity(image_parts.len() + 1);
            if !message.content.trim().is_empty() {
                content.push(json!({ "type": "text", "text": message.content }));
            }
            content.extend(image_parts.iter().cloned());
            wire.push(json!({ "role": message.role, "content": content }));
        } else if !message.content.trim().is_empty() {
            wire.push(json!({ "role": message.role, "content": message.content }));
        }
    }
    if wire.is_empty() {
        return Err("没有可发送的消息内容".to_owned());
    }
    Ok(wire)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatV2Response {
    pub content: String,
    pub reasoning: String,
    pub model: String,
    pub provider_label: String,
    pub latency_ms: u64,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
    pub finish_reason: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCallMetric {
    pub calls: u64,
    pub failures: u64,
    pub total_latency_ms: u64,
    pub last_latency_ms: u64,
    pub total_tokens: u64,
    pub last_used_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelRouterConfig {
    pub strategy: String,
    pub primary_model: String,
    pub fallback_chain: Vec<String>,
    pub stats: BTreeMap<String, ModelCallMetric>,
}

fn router_path(root: &Path) -> PathBuf {
    saios_dir(root).join("model-router.json")
}

/// 路由回退的单次对话尝试上限（主模型 + 回退链去重后截断）。
const ROUTER_MAX_FALLBACK_ATTEMPTS: usize = 5;

// 当前线程是否正按路由器链路尝试（给 ChatV2Response.provider_label 标注「· 路由」）。
thread_local! {
    static ROUTER_ACTIVE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub fn load_router_config(root: &Path) -> ModelRouterConfig {
    let mut cfg: ModelRouterConfig = read_json_or(&router_path(root));
    if cfg.strategy.is_empty() {
        cfg.strategy = "balanced".to_owned();
    }
    if cfg.primary_model.is_empty() {
        cfg.primary_model = models::default_target(root)
            .map(|(_, _, model, _, _)| model)
            .unwrap_or_else(|| "loomy/DeepSeek-V4.1-Flash".to_owned());
    }
    if cfg.fallback_chain.is_empty() {
        cfg.fallback_chain = vec![
            cfg.primary_model.clone(),
            "auto/glm-5.3-flash".to_owned(),
            "auto/gemini-3.1-flash-lite".to_owned(),
            "qoder-cn/qfmodel".to_owned(),
        ];
    }
    cfg
}

fn summarize_latency(m: &ModelCallMetric) -> (u64, u64) {
    let ok_calls = m.calls.saturating_sub(m.failures);
    if ok_calls > 0 {
        (m.total_latency_ms / ok_calls, m.last_latency_ms)
    } else {
        (0, 0)
    }
}

fn record_model_stat(root: &Path, model: &str, ok: bool, latency_ms: u64, tokens: u64) {
    let _guard = router_mutex().lock();
    let path = router_path(root);
    let mut cfg = load_router_config(root);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let entry = cfg.stats.entry(model.to_owned()).or_default();
    entry.calls += 1;
    if ok {
        entry.total_latency_ms += latency_ms;
        entry.last_latency_ms = latency_ms;
    } else {
        entry.failures += 1;
    }
    entry.total_tokens += tokens;
    entry.last_used_at = now;
    let _ = write_json_atomic(&path, &cfg);
}

#[derive(Clone)]
pub struct ResolvedChatEndpoint {
    pub label: String,
    pub base_url: String,
    pub model: String,
    key: String,
}

/// 解析可用的对话服务端点与凭据（只在 Rust 内部使用）。
///
/// 优先级：
/// 1. 显式 `provider_id`（如果在模型中心里存在）；
/// 2. 模型中心默认服务（若指向 `127.0.0.1:3425` 且凭据库未存密钥，自动兜底 `.dsh/.env` `MAGPIE_GATEWAY_KEY`）；
/// 3. `~/.dsh/settings.yaml` 的 Magpie 本地网关（`127.0.0.1:3425` + `MAGPIE_GATEWAY_KEY`）。
pub fn resolve_chat_endpoint(
    root: &Path,
    provider_id: Option<&str>,
    model_override: Option<&str>,
) -> Result<ResolvedChatEndpoint, String> {
    let requested_model = model_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    // 0) 隔离测试或显式环境变量覆盖（仅放行回环 HTTP 或 HTTPS，防误打真实付费上游）
    if let Ok(env_base) = std::env::var("YC_CHAT_BASE_URL") {
        let base_url = env_base.trim().to_owned();
        if !base_url.is_empty() {
            yz_kernel::validate_credential_url(&base_url, false)?;
            let key = std::env::var("YC_CHAT_KEY")
                .unwrap_or_default()
                .trim()
                .to_owned();
            let env_model = std::env::var("YC_CHAT_MODEL")
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "mock-novel-llm".to_owned());
            return Ok(ResolvedChatEndpoint {
                label: "环境变量模型通道".to_owned(),
                base_url,
                model: requested_model.unwrap_or(env_model),
                key,
            });
        }
    }

    // 1) 若指定了 provider_id 或希望优先匹配模型中心的 chat 服务
    if let Some(pid) = provider_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((label, base_url, model, maybe_key)) = models::chat_service_by_id(root, pid) {
            let key = resolve_key_with_dsh_fallback(&base_url, maybe_key);
            if !key.is_empty() || is_local_magpie(&base_url) {
                yz_kernel::validate_credential_url(&base_url, false)?;
                return Ok(ResolvedChatEndpoint {
                    label,
                    base_url,
                    model: requested_model.unwrap_or(model),
                    key,
                });
            }
        }
    }

    // 2) 若 requested_model 是 DSH settings.yaml 里声明的模型（且当前默认服务不是同地址或需要 Magpie），优先走对应端点
    if let Some(ref model_name) = requested_model {
        let dsh_models = load_dsh_models_from_disk();
        if let Some(found) = dsh_models.iter().find(|m| m.id == *model_name) {
            let base = if found.base_url.is_empty() {
                MAGPIE_DEFAULT_BASE.to_owned()
            } else {
                found.base_url.clone()
            };
            let local_magpie = is_local_magpie(&base);
            let key = if !found.api_key_env.is_empty() {
                resolve_dsh_env_secret(&found.api_key_env)
                    .or_else(|| {
                        local_magpie
                            .then(|| resolve_dsh_env_secret("MAGPIE_GATEWAY_KEY"))
                            .flatten()
                    })
                    .unwrap_or_default()
            } else if local_magpie {
                resolve_dsh_env_secret("MAGPIE_GATEWAY_KEY").unwrap_or_default()
            } else {
                String::new()
            };
            let ready = if local_magpie {
                !key.is_empty() || probe_local_port(3425)
            } else {
                !key.is_empty()
            };
            if ready {
                yz_kernel::validate_credential_url(&base, false)?;
                return Ok(ResolvedChatEndpoint {
                    label: if found.provider_name.is_empty() {
                        "DSH Magpie".to_owned()
                    } else {
                        found.provider_name.clone()
                    },
                    base_url: base,
                    model: model_name.clone(),
                    key,
                });
            }
        }
    }

    // 3) 模型中心默认对话服务
    if let Some((label, base_url, model, key)) = models::chat_service(root) {
        yz_kernel::validate_credential_url(&base_url, false)?;
        return Ok(ResolvedChatEndpoint {
            label,
            base_url,
            model: requested_model.unwrap_or(model),
            key,
        });
    }

    // 4) 默认 target 无 OS 凭据但指向本机 3425 / DSH .env
    if let Some((_, base_url, model, maybe_key, _)) = models::default_target(root) {
        let key = resolve_key_with_dsh_fallback(&base_url, maybe_key);
        if !key.is_empty() || is_local_magpie(&base_url) {
            yz_kernel::validate_credential_url(&base_url, false)?;
            return Ok(ResolvedChatEndpoint {
                label: "Magpie · DSH".to_owned(),
                base_url,
                model: requested_model.unwrap_or(model),
                key,
            });
        }
    }

    // 5) 直接回退到 DSH Magpie（如果 3425 在线）
    if probe_local_port(3425) {
        let key = resolve_dsh_env_secret("MAGPIE_GATEWAY_KEY").unwrap_or_default();
        return Ok(ResolvedChatEndpoint {
            label: "DSH Magpie".to_owned(),
            base_url: MAGPIE_DEFAULT_BASE.to_owned(),
            model: requested_model.unwrap_or_else(|| "auto/glm-5.3-flash".to_owned()),
            key,
        });
    }

    Err("还没有可用的对话模型服务：请配置模型服务或在本地启动 Magpie / DSH 网关".to_owned())
}

fn is_local_magpie(url: &str) -> bool {
    let trimmed = url.trim().trim_end_matches('/');
    trimmed.starts_with("http://127.0.0.1:3425") || trimmed.starts_with("http://localhost:3425")
}

fn resolve_key_with_dsh_fallback(base_url: &str, maybe_key: Option<String>) -> String {
    if let Some(k) = maybe_key.filter(|s| !s.trim().is_empty()) {
        return k;
    }
    if is_local_magpie(base_url) {
        return resolve_dsh_env_secret("MAGPIE_GATEWAY_KEY").unwrap_or_default();
    }
    String::new()
}

#[derive(Clone, Debug)]
pub struct ChatStreamOutcome {
    pub response: ChatV2Response,
    pub stopped: bool,
    pub used_streaming: bool,
}

pub fn chat_complete_v2_stream<F>(
    root: &Path,
    messages: &[ChatMessageInput],
    provider_id: Option<&str>,
    model_override: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    cancel: &std::sync::atomic::AtomicBool,
    on_delta: F,
) -> Result<ChatStreamOutcome, String>
where
    F: FnMut(&str, &str),
{
    chat_complete_v2_stream_with_images(
        root,
        messages,
        provider_id,
        model_override,
        max_tokens,
        temperature,
        cancel,
        &[],
        on_delta,
    )
}

pub fn chat_complete_v2_stream_with_images<F>(
    root: &Path,
    messages: &[ChatMessageInput],
    provider_id: Option<&str>,
    model_override: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    cancel: &std::sync::atomic::AtomicBool,
    image_paths: &[PathBuf],
    mut on_delta: F,
) -> Result<ChatStreamOutcome, String>
where
    F: FnMut(&str, &str),
{
    use std::io::{BufRead, BufReader};
    use std::sync::atomic::Ordering;

    let wire_messages = chat_wire_messages(root, messages, image_paths)?;

    let endpoint = match model_override {
        Some(m) => match models::chat_service_by_model(root, m) {
            Some((label, base_url, model, maybe_key)) => {
                let key = resolve_key_with_dsh_fallback(&base_url, maybe_key);
                if !key.is_empty() || is_local_magpie(&base_url) {
                    yz_kernel::validate_credential_url(&base_url, false)?;
                    ResolvedChatEndpoint {
                        label,
                        base_url,
                        model,
                        key,
                    }
                } else {
                    resolve_chat_endpoint(root, provider_id, model_override)?
                }
            }
            None => resolve_chat_endpoint(root, provider_id, model_override)?,
        },
        None => resolve_chat_endpoint(root, provider_id, None)?,
    };
    yz_kernel::validate_credential_url(&endpoint.base_url, false)?;

    let mut payload = json!({
        "model": endpoint.model,
        "messages": wire_messages,
        "stream": true,
    });
    if let Some(mt) = max_tokens.filter(|&v| v > 0) {
        payload["max_tokens"] = json!(mt);
    }
    if let Some(temp) = temperature {
        payload["temperature"] = json!(temp);
    }

    let url = format!(
        "{}/chat/completions",
        endpoint.base_url.trim_end_matches('/')
    );
    let started = Instant::now();
    let mut req = ureq::post(&url)
        .set("Content-Type", "application/json")
        .set("Accept", "text/event-stream, application/json")
        .timeout(Duration::from_secs(120));
    if !endpoint.key.is_empty() {
        req = req.set("Authorization", &format!("Bearer {}", endpoint.key));
    }

    let response = match req.send_string(&payload.to_string()) {
        Ok(resp) => resp,
        Err(ureq::Error::Status(code, resp)) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            record_model_stat(root, &endpoint.model, false, latency_ms, 0);
            let body = resp.into_string().unwrap_or_default();
            let reason = yz_kernel::error_reason(&body);
            let brief: String = if reason.is_empty() {
                format!("HTTP {code}")
            } else {
                reason.chars().take(MAX_HTTP_ERROR_CHARS).collect()
            };
            if !image_paths.is_empty() && matches!(code, 400 | 413 | 415 | 422) {
                return Err(format!(
                    "带图请求被模型服务拒绝（{}，HTTP {code}）：{brief}。请确认当前模型支持视觉输入，或减少图片大小/数量。",
                    endpoint.label
                ));
            }
            return Err(format!("对话请求失败（{}）：{brief}", endpoint.label));
        }
        Err(ureq::Error::Transport(err)) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            record_model_stat(root, &endpoint.model, false, latency_ms, 0);
            return Err(format!("连不上 {}（{url}）：{err}", endpoint.label));
        }
    };

    let ctype = response.content_type().to_lowercase();
    if !ctype.contains("text/event-stream") {
        let latency_ms = started.elapsed().as_millis() as u64;
        let body: Value = response
            .into_json()
            .map_err(|e| format!("模型响应不是有效 JSON：{e}"))?;
        let choice = body
            .get("choices")
            .and_then(|c| c.as_array())
            .and_then(|arr| arr.first());
        let message = choice.and_then(|c| c.get("message"));
        let finish_reason = choice
            .and_then(|c| c.get("finish_reason"))
            .and_then(|v| v.as_str())
            .unwrap_or("stop")
            .to_owned();
        let raw_content = message
            .and_then(|m| m.get("content"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let reasoning = message
            .and_then(|m| m.get("reasoning_content"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let content = if !raw_content.is_empty() {
            raw_content
        } else if !reasoning.is_empty() {
            format!("（思考过程摘要）\n{reasoning}")
        } else {
            record_model_stat(root, &endpoint.model, false, latency_ms, 0);
            return Err("模型返回内容为空".to_owned());
        };
        let usage = body.get("usage");
        let prompt_tokens = usage
            .and_then(|u| u.get("prompt_tokens"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let completion_tokens = usage
            .and_then(|u| u.get("completion_tokens"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let total_tokens = usage
            .and_then(|u| u.get("total_tokens"))
            .and_then(|v| v.as_u64())
            .unwrap_or(prompt_tokens + completion_tokens);
        record_model_stat(root, &endpoint.model, true, latency_ms, total_tokens);
        return Ok(ChatStreamOutcome {
            response: ChatV2Response {
                content,
                reasoning,
                model: endpoint.model,
                provider_label: endpoint.label,
                latency_ms,
                prompt_tokens,
                completion_tokens,
                total_tokens,
                finish_reason,
            },
            stopped: false,
            used_streaming: false,
        });
    }

    let mut reader = BufReader::new(response.into_reader());
    let mut line = String::new();
    let mut content_acc = String::new();
    let mut reasoning_acc = String::new();
    let mut finish_reason = "stop".to_owned();
    let mut total_tokens = 0u64;
    let mut prompt_tokens = 0u64;
    let mut completion_tokens = 0u64;
    let mut response_model = endpoint.model.clone();
    let mut stopped = false;

    loop {
        if cancel.load(Ordering::Relaxed) {
            stopped = true;
            finish_reason = "stopped".to_owned();
            break;
        }
        line.clear();
        let n = reader
            .read_line(&mut line)
            .map_err(|e| format!("读取流式响应中断：{e}"))?;
        if n == 0 {
            break;
        }
        if cancel.load(Ordering::Relaxed) {
            stopped = true;
            finish_reason = "stopped".to_owned();
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with(':') {
            continue;
        }
        let Some(data) = trimmed.strip_prefix("data:") else {
            continue;
        };
        let data = data.trim();
        if data == "[DONE]" {
            break;
        }
        let Ok(chunk) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        if let Some(m) = chunk
            .get("model")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            response_model = m.to_owned();
        }
        if let Some(u) = chunk.get("usage") {
            prompt_tokens = u
                .get("prompt_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(prompt_tokens);
            completion_tokens = u
                .get("completion_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(completion_tokens);
            total_tokens = u
                .get("total_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(prompt_tokens + completion_tokens);
        }
        if let Some(choice) = chunk
            .get("choices")
            .and_then(|c| c.as_array())
            .and_then(|a| a.first())
        {
            if let Some(fr) = choice.get("finish_reason").and_then(|v| v.as_str()) {
                finish_reason = fr.to_owned();
            }
            if let Some(delta) = choice.get("delta") {
                let dc = delta.get("content").and_then(|v| v.as_str()).unwrap_or("");
                let dr = delta
                    .get("reasoning_content")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !dc.is_empty() || !dr.is_empty() {
                    content_acc.push_str(dc);
                    reasoning_acc.push_str(dr);
                    on_delta(dc, dr);
                }
            }
        }
    }

    let latency_ms = started.elapsed().as_millis() as u64;
    if !stopped && content_acc.trim().is_empty() && reasoning_acc.trim().is_empty() {
        record_model_stat(root, &endpoint.model, false, latency_ms, 0);
        return Err("模型流式返回内容为空".to_owned());
    }
    record_model_stat(root, &endpoint.model, !stopped, latency_ms, total_tokens);
    Ok(ChatStreamOutcome {
        response: ChatV2Response {
            content: content_acc,
            reasoning: reasoning_acc,
            model: response_model,
            provider_label: endpoint.label,
            latency_ms,
            prompt_tokens,
            completion_tokens,
            total_tokens,
            finish_reason,
        },
        stopped,
        used_streaming: true,
    })
}

pub fn chat_complete_v2_blocking(
    root: &Path,
    messages: &[ChatMessageInput],
    provider_id: Option<&str>,
    model_override: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
) -> Result<ChatV2Response, String> {
    chat_complete_v2_blocking_with_tier(
        root,
        messages,
        provider_id,
        model_override,
        None,
        max_tokens,
        temperature,
    )
}

pub fn chat_complete_v2_blocking_with_tier(
    root: &Path,
    messages: &[ChatMessageInput],
    provider_id: Option<&str>,
    model_override: Option<&str>,
    tier: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
) -> Result<ChatV2Response, String> {
    chat_complete_v2_with_timeout_and_images_and_tier(
        root,
        messages,
        provider_id,
        model_override,
        tier,
        max_tokens,
        temperature,
        &[],
        Duration::from_secs(90),
    )
}

pub fn chat_complete_v2_blocking_with_images(
    root: &Path,
    messages: &[ChatMessageInput],
    provider_id: Option<&str>,
    model_override: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    image_paths: &[PathBuf],
) -> Result<ChatV2Response, String> {
    chat_complete_v2_blocking_with_images_and_tier(
        root,
        messages,
        provider_id,
        model_override,
        None,
        max_tokens,
        temperature,
        image_paths,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn chat_complete_v2_blocking_with_images_and_tier(
    root: &Path,
    messages: &[ChatMessageInput],
    provider_id: Option<&str>,
    model_override: Option<&str>,
    tier: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    image_paths: &[PathBuf],
) -> Result<ChatV2Response, String> {
    chat_complete_v2_with_timeout_and_images_and_tier(
        root,
        messages,
        provider_id,
        model_override,
        tier,
        max_tokens,
        temperature,
        image_paths,
        Duration::from_secs(90),
    )
}

fn chat_complete_v2_with_timeout(
    root: &Path,
    messages: &[ChatMessageInput],
    provider_id: Option<&str>,
    model_override: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    timeout: Duration,
) -> Result<ChatV2Response, String> {
    chat_complete_v2_with_timeout_and_images_and_tier(
        root,
        messages,
        provider_id,
        model_override,
        None,
        max_tokens,
        temperature,
        &[],
        timeout,
    )
}

fn is_fast_model_id(model_id: &str) -> bool {
    let lower = model_id.to_ascii_lowercase();
    lower.contains("flash-lite")
        || lower.contains("flash")
        || lower.contains("lite")
        || lower.contains("mini")
        || lower.contains("haiku")
        || lower.contains("nano")
        || lower.contains("qfmodel")
        || lower.ends_with(":4b")
        || lower.ends_with(":3b")
        || lower.ends_with(":2b")
}

fn is_strong_model_id(model_id: &str, supports_reasoning: bool) -> bool {
    if is_fast_model_id(model_id) {
        return false;
    }
    if supports_reasoning {
        return true;
    }
    let lower = model_id.to_ascii_lowercase();
    lower.contains("opus")
        || lower.contains("sonnet")
        || lower.contains("gpt-5")
        || lower.contains("gpt-6")
        || lower.contains("deepseek-r1")
        || lower.contains("deepseek-v4")
        || lower.contains("qwen3.5-plus")
        || lower.contains("-pro")
        || lower.contains("-max")
}

fn push_unique_model(list: &mut Vec<String>, candidate: &str) {
    let clean = candidate.trim();
    if !clean.is_empty() && !list.iter().any(|existing| existing == clean) {
        list.push(clean.to_owned());
    }
}

/// 图 03 分级路由：按 `fast` / `strong` / `balanced` 重排路由器候选模型。
/// 返回 `(候选模型列表, 是否把分级候选排在通用默认模型之前)`。
fn build_tiered_router_candidates(
    cfg: &ModelRouterConfig,
    tier: Option<&str>,
    dsh_models: &[DshYamlModel],
) -> (Vec<String>, bool) {
    let norm_tier = tier
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| matches!(s.as_str(), "fast" | "strong" | "balanced"));

    let mut base_chain: Vec<String> = Vec::new();
    push_unique_model(&mut base_chain, &cfg.primary_model);
    for m in &cfg.fallback_chain {
        push_unique_model(&mut base_chain, m);
    }

    let mut dsh_pool: Vec<String> = base_chain.clone();
    for dm in dsh_models.iter().filter(|m| m.has_key) {
        push_unique_model(&mut dsh_pool, &dm.id);
    }
    let reasoning_of = |id: &str| {
        dsh_models
            .iter()
            .find(|dm| dm.id == id)
            .is_some_and(|dm| dm.supports_reasoning)
    };

    match norm_tier.as_deref() {
        Some("fast") => {
            let mut ordered: Vec<String> = Vec::new();
            for m in &dsh_pool {
                if is_fast_model_id(m) {
                    push_unique_model(&mut ordered, m);
                }
            }
            for m in &base_chain {
                push_unique_model(&mut ordered, m);
            }
            ordered.truncate(ROUTER_MAX_FALLBACK_ATTEMPTS);
            (ordered, true)
        }
        Some("strong") => {
            let mut ordered: Vec<String> = Vec::new();
            for m in &dsh_pool {
                if is_strong_model_id(m, reasoning_of(m)) {
                    push_unique_model(&mut ordered, m);
                }
            }
            for m in &base_chain {
                push_unique_model(&mut ordered, m);
            }
            ordered.truncate(ROUTER_MAX_FALLBACK_ATTEMPTS);
            (ordered, true)
        }
        _ => {
            base_chain.truncate(ROUTER_MAX_FALLBACK_ATTEMPTS);
            (base_chain, false)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn chat_complete_v2_with_timeout_and_images_and_tier(
    root: &Path,
    messages: &[ChatMessageInput],
    provider_id: Option<&str>,
    model_override: Option<&str>,
    tier: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    image_paths: &[PathBuf],
    timeout: Duration,
) -> Result<ChatV2Response, String> {
    if messages.is_empty()
        || messages.iter().all(|m| m.content.trim().is_empty()) && image_paths.is_empty()
    {
        return Err("没有可发送的消息内容".to_owned());
    }

    // 问题 3 + 图 03：model-router.json 根据未指定 model 的调用自动走主模型 + 回退链；
    // 若调用方声明了 tier ("fast" | "strong")，则动态重排候选，实现快省模型与强推理模型分流。
    let (router_candidates, prioritize_tier_chain) = if provider_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
        && model_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
    {
        let cfg = load_router_config(root);
        let dsh_models = if tier.is_some() {
            load_dsh_models_from_disk()
        } else {
            Vec::new()
        };
        build_tiered_router_candidates(&cfg, tier, &dsh_models)
    } else {
        (Vec::new(), false)
    };

    let wire_messages = chat_wire_messages(root, messages, image_paths)?;

    let mut candidates: Vec<Option<&str>> = if router_candidates.is_empty() {
        vec![None]
    } else if prioritize_tier_chain {
        let mut all: Vec<Option<&str>> =
            router_candidates.iter().map(|m| Some(m.as_str())).collect();
        all.push(None);
        all
    } else {
        // 优先尊重「模型中心」当前设置的默认对话服务，失败后再按 model-router.json 回退链重试
        let mut all: Vec<Option<&str>> = vec![None];
        for m in &router_candidates {
            all.push(Some(m.as_str()));
        }
        all
    };

    // 携带真实图片时：若模型中心单独配了 VLM（如 Qwen3-VL / GLM-4V-Flash），优先路由到具备视觉能力的模型，
    // 避免把图像报文直接发给纯文本默认对话模型（如 deepseek-flash）导致报错。
    let vision_candidates = if !image_paths.is_empty()
        && provider_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
        && model_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none()
    {
        models::vision_chat_models(root)
    } else {
        Vec::new()
    };
    if !vision_candidates.is_empty() {
        let mut merged_vision: Vec<Option<&str>> =
            vision_candidates.iter().map(|m| Some(m.as_str())).collect();
        for c in candidates {
            if let Some(m) = c {
                if !merged_vision.iter().any(|existing| *existing == Some(m)) {
                    merged_vision.push(Some(m));
                }
            } else {
                merged_vision.push(None);
            }
        }
        candidates = merged_vision;
    }
    let router_gated = !router_candidates.is_empty();
    let total = candidates.len();
    let mut failures: Vec<String> = Vec::new();
    ROUTER_ACTIVE.with(|c| c.set(router_gated));
    let result = (|| {
        for (idx, model) in candidates.into_iter().enumerate() {
            let model_label = model.unwrap_or("默认");
            let attempt_note = if total > 1 {
                format!("（路由 {}/{}：{model_label}）", idx + 1, total)
            } else {
                String::new()
            };
            // 路由路径里 model 是候选；显式路径候选为 None，透传原始 model_override。
            let effective_override = model.or(model_override);
            match chat_once_attempt(
                root,
                &wire_messages,
                provider_id,
                effective_override,
                max_tokens,
                temperature,
                timeout,
            ) {
                Ok(resp) => return Ok(resp),
                Err(err) => {
                    if idx + 1 < total {
                        eprintln!(
                            "[yuncai] 模型路由回退：{model_label} 失败（{err}），尝试下一个候选"
                        );
                    }
                    failures.push(if attempt_note.is_empty() {
                        err
                    } else {
                        format!("{err} {attempt_note}")
                    });
                }
            }
        }
        Err(failures.join("；"))
    })();
    ROUTER_ACTIVE.with(|c| c.set(false));
    result
}

/// 按单个候选模型解析端点并发送一次请求（问题 3 的路由重试单元）。
#[allow(clippy::too_many_arguments)]
fn chat_once_attempt(
    root: &Path,
    wire_messages: &[Value],
    provider_id: Option<&str>,
    model_override: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    timeout: Duration,
) -> Result<ChatV2Response, String> {
    // 路由候选（走到这里时 model_override 一定是 Some，显式调用者是 None）：
    // 先按「模型 id → 服务」在模型中心找该模型专属端点（有密钥才算）；
    // 没登记过该模型时退回默认服务，把模型名作为 override 发出去，由服务端自行裁决。
    let endpoint = match model_override {
        Some(m) => match models::chat_service_by_model(root, m) {
            Some((label, base_url, model, maybe_key)) => {
                let key = resolve_key_with_dsh_fallback(&base_url, maybe_key);
                if !key.is_empty() || is_local_magpie(&base_url) {
                    yz_kernel::validate_credential_url(&base_url, false)?;
                    ResolvedChatEndpoint {
                        label,
                        base_url,
                        model,
                        key,
                    }
                } else {
                    resolve_chat_endpoint(root, provider_id, model_override)?
                }
            }
            None => resolve_chat_endpoint(root, provider_id, model_override)?,
        },
        None => resolve_chat_endpoint(root, provider_id, None)?,
    };
    yz_kernel::validate_credential_url(&endpoint.base_url, false)?;

    let mut payload = json!({
        "model": endpoint.model,
        "messages": wire_messages,
    });
    if let Some(mt) = max_tokens.filter(|&v| v > 0) {
        payload["max_tokens"] = json!(mt);
    }
    if let Some(temp) = temperature {
        payload["temperature"] = json!(temp);
    }

    let url = format!(
        "{}/chat/completions",
        endpoint.base_url.trim_end_matches('/')
    );
    let started = Instant::now();
    let mut req = ureq::post(&url)
        .set("Content-Type", "application/json")
        .timeout(timeout);
    if !endpoint.key.is_empty() {
        req = req.set("Authorization", &format!("Bearer {}", endpoint.key));
    }

    let response = match req.send_string(&payload.to_string()) {
        Ok(resp) => resp,
        Err(ureq::Error::Status(code, resp)) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            record_model_stat(root, &endpoint.model, false, latency_ms, 0);
            let body = resp.into_string().unwrap_or_default();
            let reason = yz_kernel::error_reason(&body);
            let brief: String = if reason.is_empty() {
                format!("HTTP {code}")
            } else {
                let r: String = reason.chars().take(MAX_HTTP_ERROR_CHARS).collect();
                format!("HTTP {code}：{r}")
            };
            return Err(format!("对话请求失败（{}）：{brief}", endpoint.label));
        }
        Err(ureq::Error::Transport(err)) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            record_model_stat(root, &endpoint.model, false, latency_ms, 0);
            return Err(format!("连不上 {}（{url}）：{err}", endpoint.label));
        }
    };

    let latency_ms = started.elapsed().as_millis() as u64;
    let body: Value = response
        .into_json()
        .map_err(|e| format!("模型响应不是有效 JSON：{e}"))?;

    let choice = body
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|arr| arr.first());
    let message = choice.and_then(|c| c.get("message"));
    let finish_reason = choice
        .and_then(|c| c.get("finish_reason"))
        .and_then(|v| v.as_str())
        .unwrap_or("stop")
        .to_owned();

    let raw_content = message
        .and_then(|m| m.get("content"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();
    let reasoning = message
        .and_then(|m| m.get("reasoning_content"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();

    let content = if !raw_content.is_empty() {
        raw_content
    } else if !reasoning.is_empty() {
        format!("（思考过程摘要）\n{reasoning}")
    } else {
        record_model_stat(root, &endpoint.model, false, latency_ms, 0);
        return Err("模型返回内容为空".to_owned());
    };

    let usage = body.get("usage");
    let prompt_tokens = usage
        .and_then(|u| u.get("prompt_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let completion_tokens = usage
        .and_then(|u| u.get("completion_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let total_tokens = usage
        .and_then(|u| u.get("total_tokens"))
        .and_then(|v| v.as_u64())
        .unwrap_or(prompt_tokens + completion_tokens);
    let response_model = body
        .get("model")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(&endpoint.model)
        .to_owned();

    record_model_stat(root, &endpoint.model, true, latency_ms, total_tokens);

    // 路由器挑选的候选与显式请求的路径区分开，前端能看出这次是谁选的模型。
    let provider_label = if ROUTER_ACTIVE.with(|c| c.get()) && !endpoint.label.is_empty() {
        format!("{} · 路由", endpoint.label)
    } else {
        endpoint.label
    };

    Ok(ChatV2Response {
        content,
        reasoning,
        model: response_model,
        provider_label,
        latency_ms,
        prompt_tokens,
        completion_tokens,
        total_tokens,
        finish_reason,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiFunctionCallOut {
    pub name: String,
    pub args: Value,
    #[serde(default)]
    pub id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiComputerUseResponse {
    pub text: String,
    pub function_calls: Vec<GeminiFunctionCallOut>,
    pub model: String,
    pub provider_label: String,
    pub latency_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiSafetyAckInput {
    pub call_name: String,
    pub call_args: Value,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub acknowledged: bool,
}

pub fn is_native_gemini_endpoint(base_url: &str) -> bool {
    let low = base_url.trim().to_ascii_lowercase();
    low.contains("generativelanguage.googleapis.com") && !low.contains("/openai")
}

pub fn build_gemini_generate_url(base_url: &str, model: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    let model_clean = model
        .trim()
        .trim_start_matches("models/")
        .trim_start_matches("google/");
    if trimmed.ends_with("/v1beta") || trimmed.ends_with("/v1") {
        format!("{trimmed}/models/{model_clean}:generateContent")
    } else {
        format!("{trimmed}/v1beta/models/{model_clean}:generateContent")
    }
}

fn split_image_data_url(data_url: &str) -> Option<(String, String)> {
    let trimmed = data_url.trim();
    let (meta, b64) = trimmed.split_once(',')?;
    if !meta.starts_with("data:image/") {
        return None;
    }
    let mime = meta
        .trim_start_matches("data:")
        .split(';')
        .next()
        .unwrap_or("image/jpeg")
        .to_owned();
    let clean_b64: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
    if clean_b64.is_empty() {
        return None;
    }
    Some((mime, clean_b64))
}

pub fn build_gemini_computer_use_payload(
    system_prompt: &str,
    user_prompt: &str,
    screenshot_data_url: Option<&str>,
    safety_ack: Option<&GeminiSafetyAckInput>,
    temperature: Option<f32>,
) -> Value {
    let mut user_parts: Vec<Value> = vec![json!({ "text": user_prompt })];
    if let Some((mime, b64)) = screenshot_data_url.and_then(split_image_data_url) {
        user_parts.push(json!({
            "inlineData": {
                "mimeType": mime,
                "data": b64
            }
        }));
    }

    let mut contents: Vec<Value> = vec![json!({
        "role": "user",
        "parts": user_parts
    })];

    if let Some(ack) = safety_ack {
        contents.push(json!({
            "role": "model",
            "parts": [{
                "functionCall": {
                    "name": ack.call_name,
                    "args": ack.call_args
                }
            }]
        }));
        contents.push(json!({
            "role": "user",
            "parts": [{
                "functionResponse": {
                    "name": ack.call_name,
                    "response": {
                        "url": ack.url,
                        "safety_acknowledgement": if ack.acknowledged { "true" } else { "false" }
                    }
                }
            }]
        }));
    }

    let mut payload = json!({
        "contents": contents,
        "tools": [{
            "computer_use": {
                "environment": "ENVIRONMENT_BROWSER",
                "enable_prompt_injection_detection": true
            }
        }],
        "generationConfig": {
            "temperature": temperature.unwrap_or(0.1)
        }
    });
    if !system_prompt.trim().is_empty() {
        payload["system_instruction"] = json!({
            "parts": [{ "text": system_prompt.trim() }]
        });
    }
    payload
}

pub fn parse_gemini_computer_use_response(
    body: &Value,
    model: &str,
    provider_label: &str,
    latency_ms: u64,
) -> Result<GeminiComputerUseResponse, String> {
    let parts = body
        .pointer("/candidates/0/content/parts")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Gemini Computer Use 响应缺少 candidates[0].content.parts".to_owned())?;
    let mut text_parts = Vec::new();
    let mut function_calls = Vec::new();
    for part in parts {
        if let Some(txt) = part.get("text").and_then(|v| v.as_str()) {
            let trimmed = txt.trim();
            if !trimmed.is_empty() {
                text_parts.push(trimmed.to_owned());
            }
        }
        if let Some(fc) = part.get("functionCall") {
            let name = fc
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            if !name.is_empty() {
                function_calls.push(GeminiFunctionCallOut {
                    name,
                    args: fc.get("args").cloned().unwrap_or_else(|| json!({})),
                    id: fc.get("id").and_then(|v| v.as_str()).map(str::to_owned),
                });
            }
        }
    }
    Ok(GeminiComputerUseResponse {
        text: text_parts.join("\n"),
        function_calls,
        model: model.to_owned(),
        provider_label: provider_label.to_owned(),
        latency_ms,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn gemini_computer_use_blocking(
    root: &Path,
    system_prompt: &str,
    user_prompt: &str,
    screenshot_data_url: Option<&str>,
    safety_ack: Option<&GeminiSafetyAckInput>,
    provider_id: Option<&str>,
    model_override: Option<&str>,
    temperature: Option<f32>,
) -> Result<GeminiComputerUseResponse, String> {
    let endpoint = resolve_chat_endpoint(root, provider_id, model_override)?;
    yz_kernel::validate_credential_url(&endpoint.base_url, false)?;

    let url = build_gemini_generate_url(&endpoint.base_url, &endpoint.model);
    let payload = build_gemini_computer_use_payload(
        system_prompt,
        user_prompt,
        screenshot_data_url,
        safety_ack,
        temperature,
    );

    let started = Instant::now();
    let mut req = ureq::post(&url)
        .set("Content-Type", "application/json")
        .timeout(Duration::from_secs(90));
    if !endpoint.key.is_empty() {
        if is_native_gemini_endpoint(&endpoint.base_url) {
            req = req.set("x-goog-api-key", &endpoint.key);
        } else {
            req = req.set("Authorization", &format!("Bearer {}", endpoint.key));
        }
    }

    let response = match req.send_string(&payload.to_string()) {
        Ok(resp) => resp,
        Err(ureq::Error::Status(code, resp)) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            record_model_stat(root, &endpoint.model, false, latency_ms, 0);
            let body = resp.into_string().unwrap_or_default();
            let reason = yz_kernel::error_reason(&body);
            let brief = if reason.is_empty() {
                format!("HTTP {code}")
            } else {
                let r: String = reason.chars().take(MAX_HTTP_ERROR_CHARS).collect();
                format!("HTTP {code}：{r}")
            };
            return Err(format!(
                "Gemini Computer Use 请求失败（{}）：{brief}",
                endpoint.label
            ));
        }
        Err(ureq::Error::Transport(err)) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            record_model_stat(root, &endpoint.model, false, latency_ms, 0);
            return Err(format!("连不上 {}（{url}）：{err}", endpoint.label));
        }
    };

    let latency_ms = started.elapsed().as_millis() as u64;
    let body: Value = response
        .into_json()
        .map_err(|e| format!("Gemini 响应不是有效 JSON：{e}"))?;
    let parsed =
        parse_gemini_computer_use_response(&body, &endpoint.model, &endpoint.label, latency_ms)?;
    let total_tokens = body
        .pointer("/usageMetadata/totalTokenCount")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    record_model_stat(root, &endpoint.model, true, latency_ms, total_tokens);
    Ok(parsed)
}

// ── DSH 状态与 Web 服务管理 ────────────────────────────────────────────

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DshRuntimeStatus {
    pub dsh_home: String,
    pub dsh_home_exists: bool,
    pub runtime_exe: Option<String>,
    pub python_exe: Option<String>,
    pub magpie_online: bool,
    pub magpie_url: String,
    pub magpie_has_key: bool,
    pub bridge_online: bool,
    pub bridge_url: String,
    pub dsh_web_online: bool,
    pub dsh_web_url: String,
    pub gateway_proxy_online: bool,
    pub skills_count: usize,
    pub sessions_count: usize,
    pub dsh_models_count: usize,
}

static DSH_STATUS_CACHE: OnceLock<Mutex<Option<(Instant, DshRuntimeStatus)>>> = OnceLock::new();

pub fn invalidate_dsh_status_cache() {
    if let Some(m) = DSH_STATUS_CACHE.get() {
        if let Ok(mut guard) = m.lock() {
            *guard = None;
        }
    }
}

pub fn collect_dsh_status() -> DshRuntimeStatus {
    const TTL: Duration = Duration::from_millis(1500);
    let cache = DSH_STATUS_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref cached)) = *guard {
            if ts.elapsed() < TTL {
                return cached.clone();
            }
        }
    }

    let home = dsh_home();
    let home_exists = home.as_ref().is_some_and(|p| p.is_dir());
    let ws_skills_count = workspace_root()
        .map(|ws| count_skill_dirs(&ws.join(".agents").join("skills")))
        .unwrap_or(0);
    let skills_count = home
        .as_ref()
        .map(|h| count_skill_dirs(&h.join("skills")) + count_skill_dirs(&h.join(".agent-presets")))
        .unwrap_or(0)
        + ws_skills_count;
    let sessions_count = home
        .as_ref()
        .map(|h| count_session_dirs(&h.join("sessions")))
        .unwrap_or(0);
    let dsh_models_count = load_dsh_models_from_disk().len();
    // 并发探测 4 个本地端口，避免未启动服务的 TCP 超时串行累加
    let (magpie_online, bridge_online, dsh_web_online, gateway_proxy_online) =
        std::thread::scope(|s| {
            let h_magpie = s.spawn(|| probe_local_port(3425));
            let h_bridge = s.spawn(|| probe_local_port(8792));
            let h_web = s.spawn(|| probe_local_port(DSH_WEB_PORT));
            let h_proxy = s.spawn(|| probe_local_port(8402));
            (
                h_magpie.join().unwrap_or(false),
                h_bridge.join().unwrap_or(false),
                h_web.join().unwrap_or(false),
                h_proxy.join().unwrap_or(false),
            )
        });
    let status = DshRuntimeStatus {
        dsh_home: home
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_default(),
        dsh_home_exists: home_exists,
        runtime_exe: dsh_runtime_exe().map(|p| p.display().to_string()),
        python_exe: dsh_venv_python().map(|p| p.display().to_string()),
        magpie_online,
        magpie_url: MAGPIE_DEFAULT_BASE.to_owned(),
        magpie_has_key: resolve_dsh_env_secret("MAGPIE_GATEWAY_KEY").is_some(),
        bridge_online,
        bridge_url: "http://127.0.0.1:8792".to_owned(),
        dsh_web_online,
        dsh_web_url: format!("http://127.0.0.1:{DSH_WEB_PORT}"),
        gateway_proxy_online,
        skills_count,
        sessions_count,
        dsh_models_count,
    };
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

fn count_dirs(dir: &Path) -> usize {
    std::fs::read_dir(dir)
        .ok()
        .map(|rd| rd.flatten().filter(|e| e.path().is_dir()).count())
        .unwrap_or(0)
}

fn count_skill_dirs(dir: &Path) -> usize {
    std::fs::read_dir(dir)
        .ok()
        .map(|rd| {
            rd.flatten()
                .filter(|e| {
                    let p = e.path();
                    p.is_dir() && p.join("SKILL.md").is_file()
                })
                .count()
        })
        .unwrap_or(0)
}

fn count_session_dirs(sessions_root: &Path) -> usize {
    let Ok(workspaces) = std::fs::read_dir(sessions_root) else {
        return 0;
    };
    workspaces
        .flatten()
        .filter(|w| w.path().is_dir())
        .map(|w| count_dirs(&w.path()))
        .sum()
}

pub fn ensure_dsh_web_running() -> Result<Value, String> {
    if probe_local_port(DSH_WEB_PORT) {
        return Ok(json!({
            "running": true,
            "url": format!("http://127.0.0.1:{DSH_WEB_PORT}"),
            "owned": false,
            "message": "DSH Web 服务已在端口 3080 运行"
        }));
    }
    let exe = dsh_runtime_exe()
        .ok_or_else(|| "未找到 deepseek-harness-sdk-runtime，请检查 ~/dshvenv 安装".to_owned())?;
    let mut guard = dsh_web_mutex()
        .lock()
        .map_err(|_| "DSH 进程锁被占用".to_owned())?;
    if let Some(ref mut child) = *guard {
        if matches!(child.try_wait(), Ok(None)) {
            return Ok(json!({
                "running": true,
                "url": format!("http://127.0.0.1:{DSH_WEB_PORT}"),
                "owned": true,
                "message": "DSH Web 服务正在启动中"
            }));
        }
    }

    let mut cmd = Command::new(&exe);
    cmd.args([
        "--profile",
        "web",
        "--host",
        "127.0.0.1",
        "--port",
        &DSH_WEB_PORT.to_string(),
        "--no-open",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    if let Some(home) = dsh_home() {
        cmd.env("DSH_HOME", home);
    }
    hide_window(&mut cmd);

    let child = cmd.spawn().map_err(|e| format!("启动 DSH Web 失败：{e}"))?;
    *guard = Some(child);

    // 等最多 3.5 秒直到端口就绪
    let deadline = Instant::now() + Duration::from_millis(3500);
    while Instant::now() < deadline {
        if probe_local_port(DSH_WEB_PORT) {
            invalidate_dsh_status_cache();
            return Ok(json!({
                "running": true,
                "url": format!("http://127.0.0.1:{DSH_WEB_PORT}"),
                "owned": true,
                "message": "DSH Web 服务已启动于 http://127.0.0.1:3080"
            }));
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    Ok(json!({
        "running": false,
        "url": format!("http://127.0.0.1:{DSH_WEB_PORT}"),
        "owned": true,
        "message": "DSH Web 进程已拉起，端口仍在初始化"
    }))
}

pub fn shutdown_dsh_web() {
    if let Ok(mut guard) = dsh_web_mutex().lock() {
        if let Some(mut child) = guard.take() {
            crate::harness::kill_tree(child.id());
            let _ = child.wait();
        }
    }
}

#[cfg(windows)]
fn hide_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_window(_cmd: &mut Command) {}

pub fn creator_deslop_text_blocking(
    text: &str,
    mode: Option<&str>,
    endpoint: Option<&str>,
) -> Result<Value, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("待去 AI 味的文本不能为空".to_owned());
    }
    let mode_val = mode
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or("short_video")
        .to_owned();
    let url = endpoint
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            std::env::var("YC_DESLOP_URL")
                .ok()
                .map(|u| u.trim().to_owned())
                .filter(|u| !u.is_empty())
        })
        .unwrap_or_else(|| "http://172.168.10.160:18760/v1/deslop".to_owned());

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(5))
        .timeout_read(Duration::from_secs(45))
        .timeout_write(Duration::from_secs(5))
        .build();
    let resp = agent
        .post(&url)
        .send_json(json!({
            "text": trimmed,
            "mode": mode_val,
        }))
        .map_err(|e| format!("去 AI 味服务暂不可达（{url}）：{e}"))?;
    resp.into_json::<Value>()
        .map_err(|e| format!("解析去 AI 味服务响应失败：{e}"))
}

pub fn creator_deslop_health_blocking(endpoint: Option<&str>) -> Value {
    let base = endpoint
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            std::env::var("YC_DESLOP_URL")
                .ok()
                .map(|u| u.trim().to_owned())
                .filter(|u| !u.is_empty())
        })
        .unwrap_or_else(|| "http://172.168.10.160:18760/v1/deslop".to_owned());
    let health_url = if let Some(prefix) = base.strip_suffix("/v1/deslop") {
        format!("{prefix}/health")
    } else {
        format!("{}/health", base.trim_end_matches('/'))
    };
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(3))
        .timeout_read(Duration::from_secs(3))
        .build();
    match agent.get(&health_url).call() {
        Ok(resp) => {
            let val = resp
                .into_json::<Value>()
                .unwrap_or_else(|_| json!({"ok": true}));
            json!({
                "ok": val.get("ok").and_then(|v| v.as_bool()).unwrap_or(true),
                "model": val.get("model").and_then(|v| v.as_str()).unwrap_or("160-deslop"),
                "url": health_url,
            })
        }
        Err(err) => json!({
            "ok": false,
            "error": err.to_string(),
            "url": health_url,
        }),
    }
}

// ── DSH Model Router ───────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RouterModelRow {
    pub id: String,
    pub name: String,
    pub provider_id: String,
    pub provider_name: String,
    pub base_url: String,
    pub kind: String,
    pub context_window: u64,
    pub supports_reasoning: bool,
    pub has_key: bool,
    pub online: bool,
    pub calls: u64,
    pub failures: u64,
    pub avg_latency_ms: u64,
    pub last_latency_ms: u64,
    pub total_tokens: u64,
    pub cost_hint: String,
    pub source: String,
}

fn infer_cost_hint(model_id: &str) -> String {
    let lower = model_id.to_ascii_lowercase();
    if lower.contains("flash-lite") || lower.contains("qfmodel") {
        "¥0.50 / $0.07".to_owned()
    } else if lower.contains("flash") {
        "¥1.20 / $0.18".to_owned()
    } else if lower.contains("opus") {
        "¥105 / $15.0".to_owned()
    } else if lower.contains("sonnet") || lower.contains("gpt-6") || lower.contains("pro") {
        "¥21 / $3.00".to_owned()
    } else {
        "¥2.00 / $0.28".to_owned()
    }
}

/// 获取完整模型路由视图：融合 ModelCenter + `~/.dsh/settings.yaml` + Magpie 实时状态 + 调用遥测。
pub fn model_router_overview(root: &Path) -> Value {
    let router = load_router_config(root);
    let mc_view = models::state(root);
    let magpie_online = probe_local_port(3425);
    let magpie_has_key = resolve_dsh_env_secret("MAGPIE_GATEWAY_KEY").is_some();

    let mut rows: Vec<RouterModelRow> = Vec::new();
    let mut seen_ids = BTreeSet::new();

    if let Some(providers) = mc_view.get("providers").and_then(|v| v.as_array()) {
        for p in providers {
            let model_id = p
                .get("model")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            if model_id.is_empty() {
                continue;
            }
            let base_url = p
                .get("baseUrl")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let pid = p
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let pname = p
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let kind = p
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("chat")
                .to_owned();
            let has_key = p.get("hasKey").and_then(|v| v.as_bool()).unwrap_or(false)
                || (is_local_magpie(&base_url) && magpie_has_key);
            let metric = router.stats.get(&model_id).cloned().unwrap_or_default();
            let (avg, last_ms) = summarize_latency(&metric);
            seen_ids.insert(model_id.clone());
            rows.push(RouterModelRow {
                id: model_id.clone(),
                name: pname.clone(),
                provider_id: pid,
                provider_name: pname,
                base_url: base_url.clone(),
                kind,
                context_window: 131_072,
                supports_reasoning: model_id.to_ascii_lowercase().contains("flash")
                    || model_id.to_ascii_lowercase().contains("reason"),
                has_key,
                online: if is_local_magpie(&base_url) {
                    magpie_online
                } else {
                    has_key
                },
                calls: metric.calls,
                failures: metric.failures,
                avg_latency_ms: avg,
                last_latency_ms: last_ms,
                total_tokens: metric.total_tokens,
                cost_hint: infer_cost_hint(&model_id),
                source: "model-center".to_owned(),
            });
        }
    }

    for dm in load_dsh_models_from_disk() {
        if !seen_ids.insert(dm.id.clone()) {
            continue;
        }
        let metric = router.stats.get(&dm.id).cloned().unwrap_or_default();
        let (avg, last_ms) = summarize_latency(&metric);
        let online = if is_local_magpie(&dm.base_url) {
            magpie_online
        } else {
            dm.has_key
        };
        rows.push(RouterModelRow {
            id: dm.id.clone(),
            name: if dm.name.is_empty() {
                dm.id.clone()
            } else {
                dm.name
            },
            provider_id: format!("dsh:{}", dm.provider_key),
            provider_name: dm.provider_name,
            base_url: dm.base_url,
            kind: "chat".to_owned(),
            context_window: dm.context_window.unwrap_or(131_072),
            supports_reasoning: dm.supports_reasoning,
            has_key: dm.has_key,
            online,
            calls: metric.calls,
            failures: metric.failures,
            avg_latency_ms: avg,
            last_latency_ms: last_ms,
            total_tokens: metric.total_tokens,
            cost_hint: infer_cost_hint(&dm.id),
            source: "dsh-settings".to_owned(),
        });
    }

    let total_calls: u64 = router.stats.values().map(|s| s.calls).sum();
    let total_failures: u64 = router.stats.values().map(|s| s.failures).sum();
    let total_tokens: u64 = router.stats.values().map(|s| s.total_tokens).sum();

    json!({
        "models": rows,
        "router": router,
        "magpieOnline": magpie_online,
        "magpieUrl": MAGPIE_DEFAULT_BASE,
        "totals": {
            "calls": total_calls,
            "failures": total_failures,
            "tokens": total_tokens,
            "successRate": if total_calls > 0 {
                ((total_calls - total_failures) as f64 * 100.0) / total_calls as f64
            } else {
                100.0
            }
        }
    })
}

pub fn save_router_preferences(
    root: &Path,
    primary_model: String,
    fallback_chain: Vec<String>,
    strategy: String,
) -> Result<Value, String> {
    {
        let _guard = router_mutex().lock();
        let rpath = router_path(root);
        // Q5：跨进程文件锁与进程内 router_mutex 叠加。
        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
        let mut cfg = load_router_config(root);
        if !primary_model.trim().is_empty() {
            cfg.primary_model = primary_model.trim().to_owned();
        }
        if !fallback_chain.is_empty() {
            cfg.fallback_chain = fallback_chain
                .into_iter()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
                .collect();
        }
        if !strategy.trim().is_empty() {
            cfg.strategy = strategy.trim().to_owned();
        }
        write_json_atomic(&rpath, &cfg)?;
    }
    Ok(model_router_overview(root))
}

pub fn probe_model_endpoint(
    root: &Path,
    provider_id: Option<&str>,
    model_id: Option<&str>,
    run_chat_ping: bool,
) -> Result<Value, String> {
    let endpoint = resolve_chat_endpoint(root, provider_id, model_id)?;
    yz_kernel::validate_credential_url(&endpoint.base_url, false)?;

    let started = Instant::now();
    if run_chat_ping {
        let reply = chat_complete_v2_with_timeout(
            root,
            &[ChatMessageInput {
                role: "user".to_owned(),
                content: "Reply OK".to_owned(),
            }],
            provider_id,
            model_id,
            Some(64),
            Some(0.0),
            Duration::from_secs(20),
        )?;
        return Ok(json!({
            "ok": true,
            "mode": "chat-ping",
            "model": reply.model,
            "providerLabel": reply.provider_label,
            "latencyMs": reply.latency_ms,
            "tokens": reply.total_tokens,
            "message": format!("实测回复成功（{} ms）", reply.latency_ms)
        }));
    }

    let url = format!("{}/models", endpoint.base_url.trim_end_matches('/'));
    let mut req = ureq::get(&url).timeout(Duration::from_secs(10));
    if !endpoint.key.is_empty() {
        req = req.set("Authorization", &format!("Bearer {}", endpoint.key));
    }
    let resp = req.call().map_err(|e| format!("连通性测试失败：{e}"))?;
    let latency_ms = started.elapsed().as_millis() as u64;
    let body: Value = resp
        .into_json()
        .map_err(|e| format!("解析 /models 失败：{e}"))?;
    let count = body
        .get("data")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);
    record_model_stat(root, &endpoint.model, true, latency_ms, 0);
    Ok(json!({
        "ok": true,
        "mode": "models-list",
        "model": endpoint.model,
        "providerLabel": endpoint.label,
        "latencyMs": latency_ms,
        "modelCount": count,
        "message": format!("端点在线（{latency_ms} ms · {count} 个可用模型）")
    }))
}

// ── DSH Skills 扫描与状态管理 ──────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub source: String,
    pub path: String,
    pub enabled: bool,
    pub chars: usize,
    pub preview: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkillsStateFile {
    disabled: BTreeSet<String>,
}

fn parse_frontmatter(md: &str) -> (Option<String>, Option<String>, String) {
    let trimmed = md.trim_start();
    if let Some(after_start) = trimmed.strip_prefix("---") {
        if let Some(end_idx) = after_start.find("\n---") {
            let fm = &after_start[..end_idx];
            let body = after_start[end_idx + 4..].trim().to_owned();
            let mut name = None;
            let mut desc = None;
            let lines: Vec<&str> = fm.lines().collect();
            let mut idx = 0usize;
            while idx < lines.len() {
                let line = lines[idx];
                if !line.starts_with(' ') && !line.starts_with('\t') {
                    if let Some((k, v)) = line.split_once(':') {
                        let key = k.trim();
                        let val_raw = v.trim();
                        if matches!(val_raw, ">" | ">-" | "|" | "|-") {
                            let mut parts: Vec<&str> = Vec::new();
                            let mut j = idx + 1;
                            while j < lines.len() {
                                let next = lines[j];
                                if next.trim().is_empty() {
                                    j += 1;
                                    continue;
                                }
                                if !next.starts_with(' ') && !next.starts_with('\t') {
                                    break;
                                }
                                parts.push(next.trim());
                                j += 1;
                            }
                            let joined = parts.join(" ");
                            if key == "name" && !joined.is_empty() {
                                name = Some(joined);
                            } else if key == "description" && !joined.is_empty() {
                                desc = Some(joined);
                            }
                            idx = j;
                            continue;
                        }
                        let val = unquote_yaml(v);
                        if key == "name" && !val.is_empty() {
                            name = Some(val);
                        } else if key == "description" && !val.is_empty() {
                            desc = Some(val);
                        }
                    }
                }
                idx += 1;
            }
            return (name, desc, body);
        }
    }
    (None, None, md.trim().to_owned())
}

fn infer_skill_category(id: &str, desc: &str) -> &'static str {
    let hay = format!("{id} {desc}").to_ascii_lowercase();
    let has_ui_word = hay
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|w| w == "ui" || w == "ux" || w == "uiux");
    if hay.contains("fiction")
        || hay.contains("humaniz")
        || hay.contains("ai-tell")
        || hay.contains("chinese")
        || hay.contains("writing")
        || hay.contains("story")
    {
        "写作润色"
    } else if has_ui_word
        || hay.contains("design")
        || hay.contains("frontend")
        || hay.contains("react")
    {
        "界面工程"
    } else if hay.contains("data")
        || hay.contains("sql")
        || hay.contains("audit")
        || hay.contains("fail-log")
        || hay.contains("debug")
    {
        "研发效能"
    } else {
        "通用技能"
    }
}

fn collect_skills_in_dir(
    dir: &Path,
    source: &str,
    disabled: &BTreeSet<String>,
    out: &mut Vec<SkillEntry>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let skill_md = p.join("SKILL.md");
        if !skill_md.is_file() {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&skill_md) else {
            continue;
        };
        let folder = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("unknown")
            .to_owned();
        let (fm_name, fm_desc, body) = parse_frontmatter(&raw);
        let name = fm_name.unwrap_or_else(|| folder.clone());
        let description = fm_desc.unwrap_or_else(|| "本地安装的 DSH / 工作区技能".to_owned());
        let id = format!("{source}:{folder}");
        let preview: String = body.chars().take(480).collect();
        let category = infer_skill_category(&folder, &description).to_owned();
        out.push(SkillEntry {
            id: id.clone(),
            name,
            description,
            category,
            source: source.to_owned(),
            path: skill_md.display().to_string(),
            enabled: !disabled.contains(&id),
            chars: raw.chars().count(),
            preview,
        });
    }
}

fn skills_cache() -> &'static Mutex<HashMap<PathBuf, (Instant, Value)>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (Instant, Value)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn invalidate_dsh_skills_cache(root: &Path) {
    if let Ok(mut guard) = skills_cache().lock() {
        guard.remove(root);
    }
}

pub fn list_dsh_skills(root: &Path) -> Value {
    const TTL: Duration = Duration::from_millis(1500);
    if let Ok(guard) = skills_cache().lock() {
        if let Some((ts, cached)) = guard.get(root) {
            if ts.elapsed() < TTL {
                return cached.clone();
            }
        }
    }

    let state: SkillsStateFile = read_json_or(&saios_dir(root).join("skills-state.json"));
    let mut skills = Vec::new();
    collect_skills_in_dir(
        &saios_dir(root).join("skills"),
        "saios-custom",
        &state.disabled,
        &mut skills,
    );
    if let Some(home) = dsh_home() {
        collect_skills_in_dir(&home.join("skills"), "dsh", &state.disabled, &mut skills);
        collect_skills_in_dir(
            &home.join(".agent-presets"),
            "dsh-preset",
            &state.disabled,
            &mut skills,
        );
    }
    if let Some(ws) = workspace_root() {
        collect_skills_in_dir(
            &ws.join(".agents").join("skills"),
            "workspace",
            &state.disabled,
            &mut skills,
        );
    }
    skills.sort_by(|a, b| a.source.cmp(&b.source).then_with(|| a.name.cmp(&b.name)));
    let enabled_count = skills.iter().filter(|s| s.enabled).count();
    let payload = json!({
        "total": skills.len(),
        "enabled": enabled_count,
        "items": skills
    });
    if let Ok(mut guard) = skills_cache().lock() {
        guard.insert(root.to_path_buf(), (Instant::now(), payload.clone()));
    }
    payload
}

pub fn toggle_dsh_skill(root: &Path, id: &str, enabled: bool) -> Result<Value, String> {
    let path = saios_dir(root).join("skills-state.json");
    let mut state: SkillsStateFile = read_json_or(&path);
    if enabled {
        state.disabled.remove(id);
    } else {
        state.disabled.insert(id.to_owned());
    }
    write_json_atomic(&path, &state)?;
    invalidate_dsh_skills_cache(root);
    Ok(list_dsh_skills(root))
}

fn sanitize_skill_slug(raw: &str) -> Result<String, String> {
    let trimmed_raw = raw.trim();
    if trimmed_raw.contains("..") || trimmed_raw.contains('/') || trimmed_raw.contains('\\') {
        return Err("技能标识（slug）禁止包含路径分隔符或 ..".to_owned());
    }
    let slug: String = trimmed_raw
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = slug.trim_matches('-').to_owned();
    if trimmed.is_empty() {
        return Err("技能标识（slug）只能包含字母、数字、连字符或下划线".to_owned());
    }
    Ok(trimmed)
}

pub fn save_dsh_skill(
    root: &Path,
    slug: &str,
    name: &str,
    description: &str,
    body: &str,
) -> Result<Value, String> {
    let clean_slug = sanitize_skill_slug(slug)?;
    let clean_name = if name.trim().is_empty() {
        clean_slug.as_str()
    } else {
        name.trim()
    };
    let clean_desc = if description.trim().is_empty() {
        "用户自定义工作区技能"
    } else {
        description.trim()
    };
    let clean_body = if body.trim().is_empty() {
        "按照用户任务拆解步骤并返回清晰、可核查的结果。"
    } else {
        body.trim()
    };
    let skill_dir = saios_dir(root).join("skills").join(&clean_slug);
    std::fs::create_dir_all(&skill_dir).map_err(|e| format!("创建技能目录失败：{e}"))?;
    let md = format!("---\nname: {clean_name}\ndescription: {clean_desc}\n---\n\n{clean_body}\n");
    std::fs::write(skill_dir.join("SKILL.md"), md)
        .map_err(|e| format!("写入 SKILL.md 失败：{e}"))?;
    invalidate_dsh_skills_cache(root);
    invalidate_dsh_status_cache();
    Ok(list_dsh_skills(root))
}

fn find_skill_md_path(root: Option<&Path>, skill_id: &str) -> Option<PathBuf> {
    let (source, folder) = skill_id.split_once(':').unwrap_or(("dsh", skill_id));
    if folder.is_empty() || folder.contains("..") || folder.contains('/') || folder.contains('\\') {
        return None;
    }
    let mut candidates: Vec<Option<PathBuf>> = Vec::new();
    if let Some(r) = root {
        candidates.push(Some(
            saios_dir(r).join("skills").join(folder).join("SKILL.md"),
        ));
    }
    if source == "workspace" {
        candidates.push(workspace_root().map(|w| {
            w.join(".agents")
                .join("skills")
                .join(folder)
                .join("SKILL.md")
        }));
    }
    if source == "dsh-preset" {
        candidates.push(dsh_home().map(|h| h.join(".agent-presets").join(folder).join("SKILL.md")));
    }
    candidates.push(dsh_home().map(|h| h.join("skills").join(folder).join("SKILL.md")));
    candidates.push(dsh_home().map(|h| h.join(".agent-presets").join(folder).join("SKILL.md")));
    candidates.push(workspace_root().map(|w| {
        w.join(".agents")
            .join("skills")
            .join(folder)
            .join("SKILL.md")
    }));
    candidates.into_iter().flatten().find(|p| p.is_file())
}

pub fn get_dsh_skill_detail(root: &Path, id: &str) -> Result<Value, String> {
    let path = find_skill_md_path(Some(root), id)
        .ok_or_else(|| "未找到该技能的 SKILL.md 文件".to_owned())?;
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("读取 SKILL.md 失败：{e}"))?;
    Ok(json!({
        "id": id,
        "path": path.display().to_string(),
        "content": raw,
    }))
}

pub fn load_skill_prompt_text_in(root: &Path, skill_id: &str) -> Option<String> {
    let path = find_skill_md_path(Some(root), skill_id)?;
    let raw = std::fs::read_to_string(path).ok()?;
    Some(raw.chars().take(2400).collect())
}

pub fn load_skill_prompt_text(skill_id: &str) -> Option<String> {
    let path = find_skill_md_path(None, skill_id)?;
    let raw = std::fs::read_to_string(path).ok()?;
    Some(raw.chars().take(2400).collect())
}

// ── DSH Sessions 扫描与 SDK Runtime 调度 ──────────────────────────────

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DshSessionInfo {
    pub id: String,
    pub workspace_slug: String,
    pub workspace_name: String,
    pub modified_at: u64,
    pub bytes: u64,
    pub format: String,
}

fn decode_workspace_slug(slug: &str) -> String {
    let trimmed = slug.trim_matches('-');
    if let Some((drive, rest)) = trimmed.split_once('-') {
        if drive.len() == 1 && drive.chars().all(|c| c.is_ascii_alphabetic()) {
            return format!("{}:\\{}", drive, rest.replace('-', "\\"));
        }
    }
    slug.to_owned()
}

pub fn list_dsh_sessions(limit: usize) -> Value {
    let mut sessions = Vec::new();
    let Some(home) = dsh_home() else {
        return json!({ "total": 0, "items": sessions });
    };
    let root = home.join("sessions");
    let Ok(workspaces) = std::fs::read_dir(&root) else {
        return json!({ "total": 0, "items": sessions });
    };

    for ws_entry in workspaces.flatten() {
        let ws_path = ws_entry.path();
        if !ws_path.is_dir() {
            continue;
        }
        let slug = ws_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_owned();
        let workspace_name = decode_workspace_slug(&slug);
        let Ok(sess_dirs) = std::fs::read_dir(&ws_path) else {
            continue;
        };
        for s_entry in sess_dirs.flatten() {
            let s_path = s_entry.path();
            if !s_path.is_dir() {
                continue;
            }
            let sid = s_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_owned();
            let mut max_mtime = 0u64;
            let mut total_bytes = 0u64;
            let mut fmt = "session".to_owned();
            if let Ok(files) = std::fs::read_dir(&s_path) {
                for f in files.flatten() {
                    if let Ok(meta) = f.metadata() {
                        total_bytes += meta.len();
                        if let Ok(mtime) = meta.modified() {
                            let secs = mtime
                                .duration_since(UNIX_EPOCH)
                                .map(|d| d.as_secs())
                                .unwrap_or(0);
                            max_mtime = max_mtime.max(secs);
                        }
                    }
                    let fname = f.file_name().to_string_lossy().to_string();
                    if fname.ends_with(".zstd") {
                        fmt = "v4.jsonl.zstd".to_owned();
                    } else if fname.ends_with(".jsonl") && fmt == "session" {
                        fmt = "jsonl".to_owned();
                    }
                }
            }
            sessions.push(DshSessionInfo {
                id: sid,
                workspace_slug: slug.clone(),
                workspace_name: workspace_name.clone(),
                modified_at: max_mtime,
                bytes: total_bytes,
                format: fmt,
            });
        }
    }

    sessions.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    let total = sessions.len();
    sessions.truncate(limit.clamp(1, 200));
    json!({
        "total": total,
        "items": sessions
    })
}

/// 通过受限 DSH SDK Runtime（或无工具的 Magpie 文本通道）执行一轮自主智能体指令。
pub fn run_dsh_agent_turn(
    root: &Path,
    prompt: &str,
    model: Option<&str>,
    prefer_sdk_runtime: bool,
    bot_id: Option<&str>,
) -> Result<Value, String> {
    let trimmed = prompt.trim();
    if trimmed.is_empty() {
        return Err("指令不能为空".to_owned());
    }

    let bot = match bot_id.map(str::trim).filter(|value| !value.is_empty()) {
        Some(id) => {
            if !prefer_sdk_runtime {
                return Err(
                    "Bot 工具权限只在受限 SDK Runtime 中执行，请先切换到 SDK Stdio Runtime"
                        .to_owned(),
                );
            }
            let bot = crate::saios_store::agent_bot_profile(root, id)
                .ok_or_else(|| "所选 Bot 不存在".to_owned())?;
            if !bot.enabled {
                return Err("所选 Bot 已停用".to_owned());
            }
            if !crate::saios_store::bot_allows_workflow(&bot, "text") {
                return Err("所选 Bot 未获准执行文本工作流".to_owned());
            }
            Some(bot)
        }
        None => None,
    };

    // 桌面端 Tauri 命令与 saios-server RPC 都走本函数，一处闸门两处生效。
    crate::saios_store::agent_os_gate(root, "learning-agent", "dsh_run_agent_turn", true)?;

    let selected_model =
        model.or_else(|| bot.as_ref().and_then(|profile| profile.model.as_deref()));
    let run_prompt = bot.as_ref().map_or_else(
        || trimmed.to_owned(),
        |profile| {
            format!(
                "【Bot：{}】\n{}\n\n【用户任务】\n{}",
                profile.name, profile.instructions, trimmed,
            )
        },
    );

    // Bot 运行必须使用调用前守卫；缺运行时、密钥或守卫时明确失败，不降级绕过配置。
    if prefer_sdk_runtime {
        match guarded_sdk_runtime_config(root, selected_model, bot.is_some()) {
            Ok(cfg) => {
                let cwd = workspace_root().unwrap_or_else(|| root.to_path_buf());
                let policy_path = saios_dir(root).join("mcp-policies.json");
                let policy: McpPolicyFile = read_json_or(&policy_path);
                let denied: Vec<String> = policy.disabled_tools.into_iter().collect();
                let allowed: Vec<String> = bot.as_ref().map_or_else(Vec::new, |profile| {
                    ["read", "read_image", "write", "edit"]
                        .into_iter()
                        .filter(|name| crate::saios_store::agent_bot_allows_dsh_tool(profile, name))
                        .map(str::to_owned)
                        .collect()
                });
                match harness_rs::dsh::Runtime::start_guarded(&cfg, &allowed, &denied) {
                    Ok(mut rt) => {
                        let init = rt.request(
                            "initialize",
                            json!({
                                "cwd": cwd.display().to_string(),
                                "provider": "deepseek-official",
                                "model": selected_model.unwrap_or("deepseek-chat"),
                            }),
                            Duration::from_secs(20),
                        );
                        if let Err(error) = init {
                            rt.shutdown();
                            if bot.is_some() {
                                return Err(format!("受限 DSH Runtime 初始化失败：{error}"));
                            }
                        } else {
                            let sid = format!("saios-{}", uuid::Uuid::new_v4().simple());
                            let turn = rt.request_until_event(
                                "session/prompt",
                                json!({
                                    "sessionId": sid,
                                    "contentBlocks": [{ "type": "text", "text": run_prompt }],
                                }),
                                Duration::from_secs(90),
                                "turn/end",
                            );
                            rt.shutdown();
                            match turn {
                                Ok((_receipt, events)) => {
                                    let called_tools: Vec<String> = events
                                        .iter()
                                        .filter_map(|ev| {
                                            let name = harness_rs::dsh::event_data(ev)
                                                .get("name")
                                                .and_then(|v| v.as_str())
                                                .map(str::to_owned);
                                            name.filter(|_| {
                                                harness_rs::dsh::notification_kind(ev)
                                                    == "tool/call"
                                            })
                                        })
                                        .collect();
                                    crate::saios_store::agent_os_audit_disabled_tools(
                                        root,
                                        &called_tools,
                                    )?;

                                    let summary_events: Vec<Value> = events
                                        .iter()
                                        .map(|ev| {
                                            json!({
                                                "kind": harness_rs::dsh::notification_kind(ev),
                                                "data": harness_rs::dsh::event_data(ev),
                                            })
                                        })
                                        .collect();
                                    let reply_text = extract_sdk_assistant_text(&events);
                                    return Ok(json!({
                                        "engine": "dsh-sdk-runtime",
                                        "sessionId": sid,
                                        "reply": reply_text,
                                        "eventsCount": summary_events.len(),
                                        "events": summary_events,
                                    }));
                                }
                                Err(error) if bot.is_some() => {
                                    return Err(format!("受限 DSH Bot 执行失败：{error}"));
                                }
                                Err(_) => {}
                            }
                        }
                    }
                    Err(error) if bot.is_some() => {
                        return Err(format!("受限 DSH Bot 启动失败：{error}"));
                    }
                    Err(_) => {}
                }
            }
            Err(error) if bot.is_some() => return Err(error),
            Err(_) => {}
        }
    }

    if bot.is_some() {
        return Err("受限 DSH Bot 没有可用执行通道".to_owned());
    }

    // Magpie 这里只接收文本消息，不提供 DSH 工具派发能力。
    let sys_prompt = "你是接入云章 Studio 的 DeepSeek Harness (DSH) 自主执行助手。请直接给出准确、可执行的中文回答与步骤结论。";
    let res = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: sys_prompt.to_owned(),
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: trimmed.to_owned(),
            },
        ],
        None,
        selected_model,
        Some(2048),
        Some(0.3),
    )?;

    Ok(json!({
        "engine": "dsh-magpie-gateway",
        "sessionId": format!("magpie-{}", uuid::Uuid::new_v4().simple()),
        "reply": res.content,
        "reasoning": res.reasoning,
        "model": res.model,
        "latencyMs": res.latency_ms,
        "totalTokens": res.total_tokens,
        "eventsCount": 2,
        "events": [
            { "kind": "session/start", "data": { "model": res.model } },
            { "kind": "turn/end", "data": { "latencyMs": res.latency_ms, "totalTokens": res.total_tokens } }
        ]
    }))
}

fn guarded_sdk_runtime_config(
    root: &Path,
    model: Option<&str>,
    require_api_key: bool,
) -> Result<harness_rs::dsh::RuntimeConfig, String> {
    let exe = dsh_runtime_exe().ok_or_else(|| "未找到 DSH SDK Runtime".to_owned())?;
    let api_key = resolve_dsh_env_secret("DEEPSEEK_API_KEY");
    if require_api_key && api_key.is_none() {
        return Err("Bot 的受限 DSH Runtime 需要配置 DEEPSEEK_API_KEY".to_owned());
    }
    let cwd = workspace_root().unwrap_or_else(|| root.to_path_buf());
    Ok(harness_rs::dsh::RuntimeConfig {
        exe: exe.display().to_string(),
        profile: "sdk".to_owned(),
        patches: Vec::new(),
        dsh_home: dsh_home()
            .map(|home| home.display().to_string())
            .filter(|home| !home.trim().is_empty())
            .unwrap_or_else(|| root.display().to_string()),
        base_url: None,
        api_key,
        cwd: cwd.display().to_string(),
        provider: "deepseek-official".to_owned(),
        model: model.unwrap_or("deepseek-chat").to_owned(),
        init_timeout: Duration::from_secs(20),
        prompt_timeout: Duration::from_secs(90),
    })
}

/// Return only file tools both registered by the installed DSH runtime and bounded by v1 policy.
pub fn dsh_tool_registry(root: &Path) -> Result<Value, String> {
    let mut cfg = guarded_sdk_runtime_config(root, None, false)?;
    // Registry discovery must never contact a model provider.
    cfg.base_url = Some("http://127.0.0.1:1".to_owned());
    cfg.api_key
        .get_or_insert_with(|| "catalog-no-network".to_owned());
    let cwd = workspace_root().unwrap_or_else(|| root.to_path_buf());
    let mut runtime = harness_rs::dsh::Runtime::start_guarded(&cfg, &[], &[])?;
    runtime.request(
        "initialize",
        json!({
            "cwd": cwd.display().to_string(),
            "provider": "deepseek-official",
            "model": "deepseek-chat",
        }),
        Duration::from_secs(20),
    )?;
    let registered_tool_names = runtime
        .refresh_registered_tool_names(Duration::from_millis(300), Duration::from_secs(3))
        .to_vec();
    let titles = [
        ("read", "读取工作区文件"),
        ("read_image", "读取工作区图片"),
        ("write", "写入工作区文件"),
        ("edit", "编辑工作区文件"),
    ];
    let tools: Vec<Value> = registered_tool_names.iter()
        .filter(|name| titles.iter().any(|(known, _)| *known == name.as_str()))
        .map(|name| json!({
            "name": name,
            "title": titles.iter().find(|(known, _)| *known == name.as_str()).map(|(_, title)| *title).unwrap_or(name),
            "workspaceOnly": true,
        }))
        .collect();
    drop(runtime);
    Ok(json!({ "tools": tools }))
}
fn extract_sdk_assistant_text(events: &[Value]) -> String {
    let mut parts = Vec::new();
    for ev in events {
        let kind = harness_rs::dsh::event_type(ev);
        if kind.contains("assistant") || kind.contains("message") || kind.contains("text") {
            let data = harness_rs::dsh::event_data(ev);
            if let Some(text) = data.get("text").and_then(|v| v.as_str()) {
                parts.push(text.to_owned());
            } else if let Some(content) = data.get("content").and_then(|v| v.as_str()) {
                parts.push(content.to_owned());
            }
        }
    }
    if parts.is_empty() {
        format!("DSH SDK 任务完成（共收到 {} 条运行时事件）", events.len())
    } else {
        parts.join("\n")
    }
}

// ── DSH MCP 与工具规范化治理 ──────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct McpPolicyFile {
    /// crate 内可见（Q2）：saios_store 的事后核账要读这份禁用清单。
    pub(crate) disabled_tools: BTreeSet<String>,
}

/// 只读快照（Q2）：跨模块核账用 —— 判断工具是否被禁用，不做任何写入。
pub(crate) type McpPoliciesSnapshot = McpPolicyFile;

fn classify_tool(name: &str) -> (&'static str, &'static str, &'static str) {
    let lower = name.to_ascii_lowercase();
    if lower.contains("pwsh")
        || lower.contains("bash")
        || lower.contains("shell")
        || lower.contains("kill")
        || lower.contains("open_application")
    {
        ("exec", "high", "系统终端与进程执行服务")
    } else if lower.contains("write")
        || lower.contains("edit")
        || lower.contains("computer")
        || lower.contains("todo")
        || lower.contains("update")
    {
        ("write", "medium", "工作区文件与桌面控制服务")
    } else if lower.contains("web") || lower.contains("fetch") {
        ("network", "medium", "外部网页检索服务")
    } else if lower.contains("hindsight") || lower.contains("memory") || lower.contains("goal") {
        ("memory", "low", "长期记忆与目标管理服务")
    } else if lower.contains("agent") || lower.contains("send_message") || lower.contains("spawn") {
        ("agent", "medium", "多智能体协作调度服务")
    } else {
        ("read", "low", "本地上下文只读探测服务")
    }
}

fn read_tail_lines(path: &Path, max_bytes: u64, limit: usize) -> Vec<String> {
    let Ok(mut file) = std::fs::File::open(path) else {
        return Vec::new();
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return Vec::new();
    };
    let seeked = len > max_bytes;
    if seeked {
        let offset = len.saturating_sub(max_bytes);
        if file.seek(SeekFrom::Start(offset)).is_err() {
            return Vec::new();
        }
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return Vec::new();
    }
    let slice = if seeked {
        // 截断头部可能落在行中或 UTF-8 多字节字符中间，跳到首个完整换行后再解析。
        match buf.iter().position(|&b| b == b'\n') {
            Some(idx) => &buf[idx + 1..],
            None => &[],
        }
    } else {
        &buf[..]
    };
    let text = String::from_utf8_lossy(slice);
    let mut lines: Vec<String> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
        .collect();
    let start = lines.len().saturating_sub(limit);
    lines.drain(..start);
    lines
}

pub fn mcp_governance_state(root: &Path, engine_audit: Option<&Value>) -> Value {
    let policy_path = saios_dir(root).join("mcp-policies.json");
    let policies: McpPolicyFile = read_json_or(&policy_path);

    let mut summary_raw = Value::Null;
    let mut recent_events: Vec<Value> = Vec::new();
    let mut tool_last_seen: HashMap<String, u64> = HashMap::new();

    if let Some(home) = dsh_home() {
        if let Ok(raw) = std::fs::read_to_string(home.join("tool-normalizer-summary.json")) {
            summary_raw = serde_json::from_str(&raw).unwrap_or(Value::Null);
        }
        for line in read_tail_lines(&home.join("tool-normalizer-events.jsonl"), 65_536, 35) {
            if let Ok(v) = serde_json::from_str::<Value>(&line) {
                if let (Some(tn), Some(tm)) = (
                    v.get("toolName").and_then(|x| x.as_str()),
                    v.get("time").and_then(|x| x.as_u64()),
                ) {
                    tool_last_seen
                        .entry(tn.to_owned())
                        .and_modify(|cur| *cur = (*cur).max(tm))
                        .or_insert(tm);
                }
                recent_events.push(json!({
                    "id": v.get("id").and_then(|x| x.as_str()).unwrap_or(""),
                    "time": v.get("time").and_then(|x| x.as_u64()).unwrap_or(0),
                    "toolName": v.get("toolName").and_then(|x| x.as_str()).unwrap_or(""),
                    "category": v.get("category").and_then(|x| x.as_str()).unwrap_or(""),
                    "wasHealed": v.get("wasHealed").and_then(|x| x.as_bool()).unwrap_or(false),
                    "status": v.get("status").and_then(|x| x.as_str()).unwrap_or("ok"),
                }));
            }
        }
        recent_events.reverse();
    }

    let mut tools_map: BTreeMap<String, u64> = BTreeMap::new();
    if let Some(by_tool) = summary_raw.get("byTool").and_then(|v| v.as_object()) {
        for (k, v) in by_tool {
            tools_map.insert(k.clone(), v.as_u64().unwrap_or(0));
        }
    }
    if let Some(audit) = engine_audit {
        if let Some(calls) = audit.get("tools").and_then(|v| v.as_array()) {
            for row in calls {
                if let Some(name) = row.get("tool").and_then(|v| v.as_str()) {
                    let count = row.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
                    tools_map
                        .entry(name.to_owned())
                        .and_modify(|c| *c = (*c).max(count))
                        .or_insert(count);
                }
            }
        }
    }

    let mut rows: Vec<Value> = tools_map
        .into_iter()
        .map(|(name, count)| {
            let (kind, risk, server) = classify_tool(&name);
            let enabled = !policies.disabled_tools.contains(&name);
            json!({
                "name": name,
                "server": server,
                "status": if enabled { "enabled" } else { "disabled" },
                "enabled": enabled,
                "type": kind,
                "riskLevel": risk,
                "calls": count,
                "lastUsed": tool_last_seen.get(&name).copied().unwrap_or(0),
            })
        })
        .collect();
    rows.sort_by(|a, b| {
        let ca = a.get("calls").and_then(|v| v.as_u64()).unwrap_or(0);
        let cb = b.get("calls").and_then(|v| v.as_u64()).unwrap_or(0);
        cb.cmp(&ca)
    });

    let total_tools = rows.len();
    let enabled_tools = rows
        .iter()
        .filter(|r| r.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false))
        .count();
    let high_risk = rows
        .iter()
        .filter(|r| r.get("riskLevel").and_then(|v| v.as_str()) == Some("high"))
        .count();
    let write_or_exec = rows
        .iter()
        .filter(|r| {
            matches!(
                r.get("type").and_then(|v| v.as_str()),
                Some("write") | Some("exec") | Some("network")
            )
        })
        .count();

    json!({
        "summary": {
            "totalTools": total_tools,
            "enabledTools": enabled_tools,
            "highRiskTools": high_risk,
            "writeOrExecTools": write_or_exec,
            "totalIntercepted": summary_raw.get("totalIntercepted").and_then(|v| v.as_u64()).unwrap_or(0),
            "healedSuccess": summary_raw.get("healedSuccess").and_then(|v| v.as_u64()).unwrap_or(0),
            "healedFailed": summary_raw.get("healedFailed").and_then(|v| v.as_u64()).unwrap_or(0),
            "estimatedTokensSaved": summary_raw.get("estimatedTokensSaved").and_then(|v| v.as_u64()).unwrap_or(0),
            "updatedAt": summary_raw.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0),
        },
        "tools": rows,
        "recentEvents": recent_events,
    })
}

pub fn toggle_mcp_tool(root: &Path, tool_name: &str, enabled: bool) -> Result<Value, String> {
    let trimmed = tool_name.trim();
    if trimmed.is_empty() {
        return Err("工具名不能为空".to_owned());
    }
    let path = saios_dir(root).join("mcp-policies.json");
    // Q5：读-改-写全程持跨进程文件锁（桌面端与 saios-server 都会改这份策略）。
    with_json_lock::<McpPolicyFile, (), _>(&path, |mut policies| {
        if enabled {
            policies.disabled_tools.remove(trimmed);
        } else {
            policies.disabled_tools.insert(trimmed.to_owned());
        }
        Ok((policies, ()))
    })?;
    Ok(mcp_governance_state(root, None))
}

// ── 系统硬件与运行遥测 ──────────────────────────────────────────────────

#[cfg(windows)]
fn filetime_to_u64(ft: windows_sys::Win32::Foundation::FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
}

#[cfg(windows)]
fn sample_cpu_percent() -> f64 {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::GetSystemTimes;

    let read_times = || -> Option<(u64, u64, u64)> {
        let mut idle = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut kernel = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut user = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
        if ok == 0 {
            return None;
        }
        Some((
            filetime_to_u64(idle),
            filetime_to_u64(kernel),
            filetime_to_u64(user),
        ))
    };

    let mutex = PREV_CPU_TIMES.get_or_init(|| Mutex::new(None));
    let Ok(mut guard) = mutex.lock() else {
        return 0.0;
    };
    let prev = if let Some(p) = *guard {
        p
    } else {
        let first = match read_times() {
            Some(t) => t,
            None => return 0.0,
        };
        std::thread::sleep(Duration::from_millis(30));
        first
    };
    let Some(curr) = read_times() else {
        return 0.0;
    };
    *guard = Some(curr);

    let idle_delta = curr.0.saturating_sub(prev.0);
    let kernel_delta = curr.1.saturating_sub(prev.1);
    let user_delta = curr.2.saturating_sub(prev.2);
    let total = kernel_delta.saturating_add(user_delta);
    if total == 0 {
        return 0.0;
    }
    let busy = total.saturating_sub(idle_delta);
    ((busy as f64 / total as f64) * 100.0).clamp(0.0, 100.0)
}

#[cfg(not(windows))]
fn sample_cpu_percent() -> f64 {
    0.0
}

#[cfg(windows)]
fn sample_memory() -> (u64, u64, u32) {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut mem: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    mem.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    let ok = unsafe { GlobalMemoryStatusEx(&mut mem) };
    if ok == 0 {
        return (0, 0, 0);
    }
    let total = mem.ullTotalPhys;
    let used = total.saturating_sub(mem.ullAvailPhys);
    (used, total, mem.dwMemoryLoad)
}

#[cfg(not(windows))]
fn sample_memory() -> (u64, u64, u32) {
    (0, 0, 0)
}

#[cfg(windows)]
fn sample_disk(path: &Path) -> (u64, u64) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let check_path = if path.exists() {
        path
    } else {
        Path::new("C:\\")
    };
    let wide: Vec<u16> = check_path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free_avail = 0u64;
    let mut total_bytes = 0u64;
    let mut total_free = 0u64;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_avail,
            &mut total_bytes,
            &mut total_free,
        )
    };
    if ok == 0 {
        return (0, 0);
    }
    (total_bytes.saturating_sub(free_avail), total_bytes)
}

#[cfg(not(windows))]
fn sample_disk(_path: &Path) -> (u64, u64) {
    (0, 0)
}

pub fn collect_system_metrics(root: &Path) -> Value {
    let cpu = sample_cpu_percent();
    let (mem_used, mem_total, mem_pct) = sample_memory();
    let (disk_used, disk_total) = sample_disk(root);
    let dsh = collect_dsh_status();
    let router = load_router_config(root);
    let total_calls: u64 = router.stats.values().map(|s| s.calls).sum();
    let total_tokens: u64 = router.stats.values().map(|s| s.total_tokens).sum();

    json!({
        "cpuPercent": (cpu * 10.0).round() / 10.0,
        "memoryUsedBytes": mem_used,
        "memoryTotalBytes": mem_total,
        "memoryPercent": mem_pct,
        "diskUsedBytes": disk_used,
        "diskTotalBytes": disk_total,
        "diskPercent": if disk_total > 0 { ((disk_used as f64 * 100.0) / disk_total as f64).round() } else { 0.0 },
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "dsh": dsh,
        "inferenceCalls": total_calls,
        "inferenceTokens": total_tokens,
        "timestamp": SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 极简 HTTP 应答服务：按序返回预设响应，记录收到的请求体。
    /// 供路由回退测试使用（主模型 500 → 回退 200）。
    fn scripted_chat_server(
        responses: Vec<(u16, String)>,
    ) -> (String, std::sync::mpsc::Receiver<String>) {
        use std::io::{Read, Write};
        use std::sync::mpsc;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("addr");
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut pending = responses;
            while let Ok((mut stream, _)) = listener.accept() {
                let Some((status, body)) = pending.first().cloned() else {
                    let _ = stream.shutdown(std::net::Shutdown::Both);
                    break;
                };
                pending.remove(0);
                let mut buffer = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    let read = stream.read(&mut chunk).unwrap_or(0);
                    if read == 0 {
                        break;
                    }
                    buffer.extend_from_slice(&chunk[..read]);
                    if let Some(header_end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head =
                            String::from_utf8_lossy(&buffer[..header_end]).to_ascii_lowercase();
                        let length = head
                            .lines()
                            .find_map(|line| line.strip_prefix("content-length:"))
                            .and_then(|value| value.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        if buffer.len() >= header_end + 4 + length {
                            break;
                        }
                    }
                }
                let _ = tx.send(String::from_utf8_lossy(&buffer).to_string());
                let reason = if status == 200 {
                    "OK"
                } else {
                    "Internal Server Error"
                };
                let head = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(body.as_bytes());
                let _ = stream.flush();
                // 写完别立刻 drop：Windows 上带未读入站数据 close 会发 RST。
                let _ = stream.shutdown(std::net::Shutdown::Write);
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(300)));
                let mut drain = [0u8; 256];
                loop {
                    match stream.read(&mut drain) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => continue,
                    }
                }
            }
        });
        (format!("http://{address}"), rx)
    }

    /// 路由器配置落盘（问题 3）：写入 model-router.json。
    fn write_router_config(root: &Path, primary: &str, chain: &[&str]) {
        let cfg = json!({
            "strategy": "balanced",
            "primaryModel": primary,
            "fallbackChain": chain,
            "stats": {}
        });
        std::fs::create_dir_all(crate::dsh_bridge::saios_dir(root)).unwrap();
        let path = crate::dsh_bridge::saios_dir(root).join("model-router.json");
        std::fs::write(path, serde_json::to_string_pretty(&cfg).unwrap()).unwrap();
    }

    fn chat_body(model: &str) -> String {
        json!({
            "model": model,
            "choices": [{"message": {"content": format!("hi from {model}")}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 2, "total_tokens": 3}
        })
        .to_string()
    }

    /// 问题 3：路由器主模型 + 回退链要真的参与请求——主模型 500 时按链路
    /// 重试下一个候选，最终返回成功候选的回复，并把实际服务的模型如实带出。
    #[test]
    fn chat_v2_follows_router_config_with_fallback_chain() {
        let root =
            std::env::temp_dir().join(format!("yz-router-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();

        // 模型 id 全部带 uuid：避免与真实 DSH settings.yaml / 凭据库串扰，
        // 保证测试在任何机器上都走同一条解析路径。
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let primary = format!("{tag}-primary");
        let fb = format!("{tag}-fb");
        let provider_id = format!("{tag}-chat");

        // 默认对话服务（model=primary）先试 500，再按路由链 primary 500 -> fb 200。
        let (url, requests) = scripted_chat_server(vec![
            (500, r#"{"error":{"message":"default down"}}"#.to_owned()),
            (500, r#"{"error":{"message":"primary down"}}"#.to_owned()),
            (200, chat_body(&fb)),
        ]);
        std::fs::write(
            root.join("model-providers.json"),
            json!({
                "providers": [{
                    "id": provider_id,
                    "name": "对话服务",
                    "baseUrl": url,
                    "model": primary,
                    "provider": "",
                    "kind": "chat"
                }],
                "defaultId": provider_id,
                "imageId": ""
            })
            .to_string(),
        )
        .unwrap();
        yz_kernel::save_secret(&format!("YunZhang/Model/{provider_id}"), "sk-test").unwrap();

        write_router_config(&root, &primary, &[&fb]);

        let reply = chat_complete_v2_blocking(
            &root,
            &[ChatMessageInput {
                role: "user".to_owned(),
                content: "你好".to_owned(),
            }],
            None,
            None,
            None,
            None,
        )
        .expect("回退后应当成功");

        assert_eq!(reply.content, format!("hi from {fb}"));
        assert_eq!(reply.model, fb);
        assert!(
            reply.provider_label.contains("路由"),
            "应标注路由来源：{}",
            reply.provider_label
        );

        // 统计要如实：默认模型（即 primary）和路由 primary 各失败 1 次，回退模型成功 1 次。
        let cfg = load_router_config(&root);
        assert_eq!(cfg.stats.get(&primary).map(|m| m.failures), Some(2));
        let fb_stat = cfg.stats.get(&fb).expect("回退模型应有成功统计");
        assert!(fb_stat.calls >= 1 && fb_stat.failures == 0);

        // 收到的三个请求里 model 字段依次是默认模型（primary）、路由 primary、回退模型 fb。
        let req1 = requests
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        let req2 = requests
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        let req3 = requests
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        let m1: Value = serde_json::from_str(req1.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap();
        let m2: Value = serde_json::from_str(req2.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap();
        let m3: Value = serde_json::from_str(req3.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap();
        assert_eq!(m1["model"], primary, "第一个请求应发默认模型");
        assert_eq!(m2["model"], primary, "第二个请求应发路由主模型");
        assert_eq!(m3["model"], fb, "第三个请求应发回退模型");

        let _ = yz_kernel::delete_secret(&format!("YunZhang/Model/{provider_id}"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 显式指定模型（对话页传 selected_model）时不受路由器影响：一次请求，
    /// 不会被改写成主模型，也不标注「· 路由」。
    #[test]
    fn chat_v2_explicit_model_bypasses_router() {
        let root = std::env::temp_dir().join(format!(
            "yz-router-explicit-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();

        let (url, requests) = scripted_chat_server(vec![(200, chat_body("explicit-model"))]);
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let provider_id = format!("{tag}-chat");
        std::fs::write(
            root.join("model-providers.json"),
            json!({
                "providers": [{
                    "id": provider_id,
                    "name": "对话服务",
                    "baseUrl": url,
                    "model": "chat-default",
                    "provider": "",
                    "kind": "chat"
                }],
                "defaultId": provider_id,
                "imageId": ""
            })
            .to_string(),
        )
        .unwrap();
        yz_kernel::save_secret(&format!("YunZhang/Model/{provider_id}"), "sk-test").unwrap();
        write_router_config(&root, "router-primary", &["router-fallback"]);

        let reply = chat_complete_v2_blocking(
            &root,
            &[ChatMessageInput {
                role: "user".to_owned(),
                content: "你好".to_owned(),
            }],
            None,
            Some("explicit-model"),
            None,
            None,
        )
        .expect("显式模型应当直接成功");

        assert_eq!(reply.model, "explicit-model");
        assert!(
            !reply.provider_label.contains("路由"),
            "显式路径不应标注路由：{}",
            reply.provider_label
        );

        let req = requests
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        let body_v: Value =
            serde_json::from_str(req.split("\r\n\r\n").nth(1).unwrap_or("")).unwrap();
        assert_eq!(body_v["model"], "explicit-model");

        let cfg = load_router_config(&root);
        assert!(
            cfg.stats.get("router-primary").is_none(),
            "显式路径不应写主模型统计"
        );
        assert!(
            cfg.stats.get("explicit-model").is_some(),
            "应记录实际使用的模型统计"
        );

        let _ = yz_kernel::delete_secret(&format!("YunZhang/Model/{provider_id}"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 全链路都失败时，最后一条错误要带上每个候选的失败原因（可诊断）。
    #[test]
    fn chat_v2_router_reports_all_candidates_failed() {
        let root =
            std::env::temp_dir().join(format!("yz-router-fail-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();

        let (url, _requests) = scripted_chat_server(vec![
            (500, r#"{"error":{"message":"default down"}}"#.to_owned()),
            (500, r#"{"error":{"message":"a down"}}"#.to_owned()),
            (500, r#"{"error":{"message":"b down"}}"#.to_owned()),
        ]);
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let primary = format!("{tag}-primary");
        let fb = format!("{tag}-fb");
        let provider_id = format!("{tag}-chat");
        std::fs::write(
            root.join("model-providers.json"),
            json!({
                "providers": [{
                    "id": provider_id,
                    "name": "对话服务",
                    "baseUrl": url,
                    "model": "chat-default",
                    "provider": "",
                    "kind": "chat"
                }],
                "defaultId": provider_id,
                "imageId": ""
            })
            .to_string(),
        )
        .unwrap();
        yz_kernel::save_secret(&format!("YunZhang/Model/{provider_id}"), "sk-test").unwrap();
        write_router_config(&root, &primary, &[&fb]);

        let err = chat_complete_v2_blocking(
            &root,
            &[ChatMessageInput {
                role: "user".to_owned(),
                content: "你好".to_owned(),
            }],
            None,
            None,
            None,
            None,
        )
        .expect_err("全链失败应当报错");

        assert!(err.contains("路由 1/3"), "应标注候选序号：{err}");
        assert!(err.contains("路由 2/3"), "应标注候选序号：{err}");
        assert!(err.contains("路由 3/3"), "应标注候选序号：{err}");

        let cfg = load_router_config(&root);
        assert_eq!(cfg.stats.get(&primary).map(|m| m.failures), Some(1));
        assert_eq!(cfg.stats.get(&fb).map(|m| m.failures), Some(1));

        let _ = yz_kernel::delete_secret(&format!("YunZhang/Model/{provider_id}"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn parses_dsh_settings_yaml_models_without_exposing_secrets() {
        let yaml = r#"
llm-pi-ai:
  providers:
    magpie:
      displayName: Magpie
      apiKeyEnv: MAGPIE_GATEWAY_KEY
      apiKey: super-secret-should-not-leak
      api: openai-completions
      baseURL: http://127.0.0.1:3425/v1
      models:
        - id: auto/glm-5.3-flash
          name: GLM-5.3-Flash
          contextWindow: 1048576
          input: [text, image]
          reasoningEfforts:
            low: low
        - id: loomy/DeepSeek-V4.1-Flash
          name: DeepSeek V4.1
          contextWindow: 1048576
          input: [text]
telemetry:
  enabled: true
"#;
        let parsed = parse_dsh_settings_models(yaml);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, "auto/glm-5.3-flash");
        assert_eq!(parsed[0].provider_name, "Magpie");
        assert_eq!(parsed[0].base_url, "http://127.0.0.1:3425/v1");
        assert!(parsed[0].supports_reasoning);
        assert!(parsed[0].has_key);
        assert_eq!(parsed[0].api_key_env, "MAGPIE_GATEWAY_KEY");
        let serialized = serde_json::to_string(&parsed).unwrap();
        assert!(!serialized.contains("super-secret-should-not-leak"));
        assert!(!serialized.contains("MAGPIE_GATEWAY_KEY"));

        let mut env_map = HashMap::new();
        env_map.insert("CUSTOM_ENV_KEY".to_owned(), "sk-secret".to_owned());
        let custom_yaml = "llm-pi-ai:\n  providers:\n    custom:\n      displayName: Custom\n      baseURL: https://api.example.com/v1\n      apiKeyEnv: CUSTOM_ENV_KEY\n      models:\n        - id: custom/model-1\n          name: Custom 1\n";
        let custom_parsed = parse_dsh_settings_models_with_env(custom_yaml, Some(&env_map));
        assert_eq!(custom_parsed.len(), 1);
        assert!(custom_parsed[0].has_key);
        assert_eq!(custom_parsed[0].api_key_env, "CUSTOM_ENV_KEY");
        let custom_json = serde_json::to_string(&custom_parsed).unwrap();
        assert!(!custom_json.contains("CUSTOM_ENV_KEY"));
        assert!(!custom_json.contains("sk-secret"));
    }

    #[test]
    fn skill_frontmatter_and_mcp_policy_toggle_work() {
        let md = "---\nname: fiction-humanizer-zh\ndescription: 去AI味小说润色\n---\n# Body\nKeep natural.";
        let (name, desc, body) = parse_frontmatter(md);
        assert_eq!(name.as_deref(), Some("fiction-humanizer-zh"));
        assert_eq!(desc.as_deref(), Some("去AI味小说润色"));
        assert!(body.starts_with("# Body"));

        let folded_md = "---\nname: folded-skill\ndescription: >\n  First line of summary\n  second line of summary.\nversion: 1.0\n---\nBody text";
        let (f_name, f_desc, f_body) = parse_frontmatter(folded_md);
        assert_eq!(f_name.as_deref(), Some("folded-skill"));
        assert_eq!(
            f_desc.as_deref(),
            Some("First line of summary second line of summary.")
        );
        assert_eq!(f_body, "Body text");

        let root =
            std::env::temp_dir().join(format!("yz-dsh-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        let after_disable = toggle_mcp_tool(&root, "pwsh", false).unwrap();
        let policy_raw =
            std::fs::read_to_string(saios_dir(&root).join("mcp-policies.json")).unwrap();
        assert!(policy_raw.contains("pwsh"), "应记录禁用工具：{policy_raw}");
        if let Some(arr) = after_disable["tools"].as_array() {
            if let Some(pwsh) = arr.iter().find(|t| t["name"].as_str() == Some("pwsh")) {
                assert_eq!(pwsh["enabled"].as_bool(), Some(false));
            }
        }
        let after_enable = toggle_mcp_tool(&root, "pwsh", true).unwrap();
        let policy_raw_after =
            std::fs::read_to_string(saios_dir(&root).join("mcp-policies.json")).unwrap();
        assert!(
            !policy_raw_after.contains("pwsh"),
            "启用后应移除禁用记录：{policy_raw_after}"
        );
        if let Some(arr) = after_enable["tools"].as_array() {
            if let Some(pwsh) = arr.iter().find(|t| t["name"].as_str() == Some("pwsh")) {
                assert_eq!(pwsh["enabled"].as_bool(), Some(true));
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn custom_skill_save_detail_and_slug_validation_work() {
        let root =
            std::env::temp_dir().join(format!("yz-skill-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();

        let err = save_dsh_skill(&root, "../../bad", "Bad", "desc", "body").unwrap_err();
        assert!(err.contains("slug") || !err.is_empty());

        let list = save_dsh_skill(
            &root,
            "my-custom-skill",
            "Custom Skill",
            "测试技能",
            "# Rule\nStay crisp.",
        )
        .unwrap();
        let items = list["items"].as_array().unwrap();
        assert!(
            items
                .iter()
                .any(|it| it["id"].as_str() == Some("saios-custom:my-custom-skill"))
        );

        let detail = get_dsh_skill_detail(&root, "saios-custom:my-custom-skill").unwrap();
        assert!(detail["content"].as_str().unwrap().contains("Stay crisp."));
        assert!(
            load_skill_prompt_text_in(&root, "saios-custom:my-custom-skill")
                .unwrap()
                .contains("Custom Skill")
        );
        assert_eq!(
            infer_skill_category("fail-log-guide", "自动记录的工具失败实录"),
            "研发效能"
        );
        assert_eq!(
            infer_skill_category("yuncai-ui-ux-expert", "UI/UX design"),
            "界面工程"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn env_loader_handles_quotes_and_comments() {
        let root =
            std::env::temp_dir().join(format!("yz-env-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        let p = root.join(".env");
        std::fs::write(
            &p,
            "# comment\nMAGPIE_GATEWAY_KEY=\"test-val\"\nOTHER='abc'\n",
        )
        .unwrap();
        let map = load_env_file(&p);
        assert_eq!(
            map.get("MAGPIE_GATEWAY_KEY").map(String::as_str),
            Some("test-val")
        );
        assert_eq!(map.get("OTHER").map(String::as_str), Some("abc"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn failed_calls_do_not_poison_model_latency_stats() {
        let root =
            std::env::temp_dir().join(format!("yz-stat-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        record_model_stat(&root, "auto/glm-5.3-flash", true, 320, 50);
        record_model_stat(&root, "auto/glm-5.3-flash", false, 90_000, 0);
        let cfg = load_router_config(&root);
        let st = cfg.stats.get("auto/glm-5.3-flash").unwrap();
        assert_eq!(st.calls, 2);
        assert_eq!(st.failures, 1);
        assert_eq!(st.last_latency_ms, 320);
        assert_eq!(summarize_latency(st), (320, 320));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn read_tail_lines_reads_only_recent_complete_lines() {
        let root =
            std::env::temp_dir().join(format!("yz-tail-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        let p = root.join("events.jsonl");

        // Short file below window: returns trailing N complete lines.
        std::fs::write(&p, "{\"n\":1}\n{\"n\":2}\n{\"n\":3}\n{\"n\":4}\n").unwrap();
        assert_eq!(read_tail_lines(&p, 1024, 2), vec!["{\"n\":3}", "{\"n\":4}"]);

        // Larger file exceeding tail byte budget: drops potentially truncated first line.
        let mut big = String::new();
        for i in 0..80 {
            big.push_str(&format!("{{\"idx\":{i},\"payload\":\"abcdefghij\"}}\n"));
        }
        std::fs::write(&p, &big).unwrap();
        let tail = read_tail_lines(&p, 240, 4);
        assert_eq!(tail.len(), 4);
        for (k, line) in tail.iter().enumerate() {
            let v: Value = serde_json::from_str(line).expect("tail line must be valid JSON");
            assert_eq!(v["idx"].as_u64(), Some((76 + k) as u64));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn vision_chat_wire_payload_keeps_text_and_encodes_local_image() {
        let root =
            std::env::temp_dir().join(format!("yz-vision-wire-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(root.join("assets/uploads")).unwrap();
        let image = root.join("assets/uploads/reference.png");
        std::fs::write(&image, [0x89, b'P', b'N', b'G', 1, 2, 3]).unwrap();
        let messages = vec![
            ChatMessageInput {
                role: "system".to_owned(),
                content: "system".to_owned(),
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: "图里有什么？".to_owned(),
            },
        ];
        let wire = chat_wire_messages(&root, &messages, std::slice::from_ref(&image)).unwrap();
        assert_eq!(wire[0]["content"], "system");
        assert_eq!(wire[1]["content"][0]["type"], "text");
        assert_eq!(wire[1]["content"][0]["text"], "图里有什么？");
        assert_eq!(wire[1]["content"][1]["type"], "image_url");
        assert!(
            wire[1]["content"][1]["image_url"]["url"]
                .as_str()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn vision_chat_paths_reject_outside_root_and_unsupported_formats() {
        let root =
            std::env::temp_dir().join(format!("yz-vision-path-{}", uuid::Uuid::new_v4().simple()));
        let outside = std::env::temp_dir().join(format!(
            "yz-vision-outside-{}.png",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(root.join("assets/uploads")).unwrap();
        std::fs::write(&outside, [1, 2, 3]).unwrap();
        assert!(
            validate_chat_image_paths(&root, &[outside.to_string_lossy().into_owned()]).is_err()
        );

        let svg = root.join("assets/uploads/reference.svg");
        std::fs::write(&svg, b"<svg/>").unwrap();
        assert!(validate_chat_image_paths(&root, &[svg.to_string_lossy().into_owned()]).is_err());
        assert!(validate_chat_image_paths(&root, &vec![String::new(); 5]).is_err());
        let _ = std::fs::remove_file(outside);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn tiered_router_prioritizes_fast_or_strong_models_deterministically() {
        let cfg = ModelRouterConfig {
            strategy: "balanced".to_owned(),
            primary_model: "anthropic/claude-sonnet-4".to_owned(),
            fallback_chain: vec![
                "auto/glm-5.3-flash".to_owned(),
                "auto/gemini-3.1-flash-lite".to_owned(),
            ],
            stats: BTreeMap::new(),
        };
        let dsh = vec![DshYamlModel {
            id: "anthropic/claude-opus-4".to_owned(),
            name: "Claude Opus".to_owned(),
            provider_key: "anth".to_owned(),
            provider_name: "Anthropic".to_owned(),
            base_url: "https://example.invalid/v1".to_owned(),
            api_key_env: "ANTHROPIC_KEY".to_owned(),
            context_window: Some(200_000),
            input_modalities: vec!["text".to_owned()],
            supports_reasoning: true,
            has_key: true,
        }];

        let (fast_chain, fast_prio) = build_tiered_router_candidates(&cfg, Some("fast"), &dsh);
        assert!(fast_prio);
        assert_eq!(fast_chain[0], "auto/glm-5.3-flash");
        assert_eq!(fast_chain[1], "auto/gemini-3.1-flash-lite");

        let (strong_chain, strong_prio) =
            build_tiered_router_candidates(&cfg, Some("strong"), &dsh);
        assert!(strong_prio);
        assert_eq!(strong_chain[0], "anthropic/claude-sonnet-4");
        assert_eq!(strong_chain[1], "anthropic/claude-opus-4");

        let (bal_chain, bal_prio) = build_tiered_router_candidates(&cfg, Some("balanced"), &dsh);
        assert!(!bal_prio);
        assert_eq!(bal_chain[0], "anthropic/claude-sonnet-4");
    }

    #[test]
    fn builds_and_parses_native_gemini_computer_use_payload() {
        assert!(is_native_gemini_endpoint(
            "https://generativelanguage.googleapis.com/v1beta"
        ));
        assert!(!is_native_gemini_endpoint(
            "https://generativelanguage.googleapis.com/v1beta/openai"
        ));

        assert_eq!(
            build_gemini_generate_url(
                "https://generativelanguage.googleapis.com",
                "models/gemini-2.5-computer-use-preview-10-2025",
            ),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-computer-use-preview-10-2025:generateContent"
        );
        assert_eq!(
            build_gemini_generate_url(
                "https://generativelanguage.googleapis.com/v1beta/",
                "gemini-2.5-computer-use-preview-10-2025",
            ),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-computer-use-preview-10-2025:generateContent"
        );

        let ack = GeminiSafetyAckInput {
            call_name: "click_at".to_owned(),
            call_args: json!({ "x": 810, "y": 910 }),
            url: "https://creator.xiaohongshu.com/publish/publish".to_owned(),
            acknowledged: true,
        };
        let payload = build_gemini_computer_use_payload(
            "安全执行网页操作",
            "点击发布",
            Some("data:image/jpeg;base64,AAAA"),
            Some(&ack),
            Some(0.1),
        );
        assert_eq!(
            payload
                .pointer("/tools/0/computer_use/environment")
                .and_then(|v| v.as_str()),
            Some("ENVIRONMENT_BROWSER")
        );
        assert_eq!(
            payload
                .pointer("/contents/2/parts/0/functionResponse/response/safety_acknowledgement")
                .and_then(|v| v.as_str()),
            Some("true")
        );

        let raw_resp = json!({
            "candidates": [{
                "content": {
                    "parts": [
                        { "text": "准备点击发布按钮" },
                        {
                            "functionCall": {
                                "name": "click_at",
                                "args": {
                                    "x": 820,
                                    "y": 900,
                                    "safety_decision": {
                                        "decision": "require_confirmation",
                                        "explanation": "即将提交发布内容"
                                    }
                                }
                            }
                        }
                    ]
                }
            }]
        });
        let parsed = parse_gemini_computer_use_response(
            &raw_resp,
            "gemini-2.5-computer-use-preview-10-2025",
            "Google Gemini",
            120,
        )
        .unwrap();
        assert_eq!(parsed.text, "准备点击发布按钮");
        assert_eq!(parsed.function_calls.len(), 1);
        assert_eq!(parsed.function_calls[0].name, "click_at");
    }
}
