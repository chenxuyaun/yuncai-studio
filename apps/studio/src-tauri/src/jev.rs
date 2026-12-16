//! Jev 决策层密钥的宿主侧接线（云章进程）。
//!
//! 职责边界：
//! - 引擎里的 `harness_rs::jev` 负责「用 JEV_API_KEY 调 API / 回退」，代码在
//!   `engine/harness/src/jev.rs`（另一个 crate，与本文件不冲突）。
//! - 本文件只负责把用户填的 key **安全地存到 Windows 凭据管理器**，并在启动引擎前
//!   注入到进程环境变量 `JEV_API_KEY`。每条 run 是 `harness-rs run` 子进程，
//!   `Command::spawn` 默认继承父进程环境变量，于是 key 自动传到子进程。
//! - key 从不写进 settings.json / 日志 / 事件 / 账本 / 前端返回值。

use std::path::Path;

use serde::Serialize;
use yz_kernel::{delete_secret, load_secret, save_secret};

/// 凭据目标名：与 `YunZhang/Model/<id>`、`YunZhang/PromptLibrary` 并列，互不覆盖。
const JEV_TARGET: &str = "YunZhang/Jev";

/// 非机密配置，落 `<dataDir>/settings.json`（由 AppSettings 管辖也行，这里独立写一份
/// 更清楚：Jev 的开关/基址/模型与图片服务不是一回事）。
const CONFIG_FILE: &str = "jev.json";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JevState {
    /// 是否已配置 key（只回布尔，不回 key 本身）
    pub configured: bool,
    /// key 从哪里来：env（外部注入）/ credential（凭据管理器）/ none
    pub origin: String,
    pub enabled: bool,
    pub base_url: String,
    pub model: String,
}

#[derive(Clone, Debug, Default, serde::Deserialize, serde::Serialize)]
struct JevConfigFile {
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    base_url: String,
    #[serde(default)]
    model: String,
}

fn config_path(root: &Path) -> std::path::PathBuf {
    root.join(CONFIG_FILE)
}

fn read_config(root: &Path) -> JevConfigFile {
    let Ok(text) = std::fs::read_to_string(config_path(root)) else {
        return JevConfigFile::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn write_config(root: &Path, cfg: &JevConfigFile) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|e| format!("创建数据目录失败：{e}"))?;
    crate::write_text_atomic(
        &config_path(root),
        &serde_json::to_string_pretty(cfg).unwrap_or_default(),
    )
    .map_err(|e| format!("写入 Jev 配置失败：{e}"))
}

/// 解析 key 的优先级：环境变量（CI/脚本覆盖）> 凭据管理器 > 无。
pub(crate) fn resolve_key() -> Option<(String, &'static str)> {
    if let Ok(key) = std::env::var("JEV_API_KEY") {
        if !key.trim().is_empty() {
            return Some((key, "env"));
        }
    }
    if let Ok(key) = std::env::var("TYPESAFE_API_KEY") {
        if !key.trim().is_empty() {
            return Some((key, "env"));
        }
    }
    load_secret(JEV_TARGET)
        .filter(|k| !k.trim().is_empty())
        .map(|k| (k, "credential"))
}

/// 把 key 注入到本进程环境变量，供 run 子进程继承。
///
/// 启动时调一次；用户在设置里保存 key 后也调一次（立即对后续新单生效）。
/// 没有 key 时**显式移除** `JEV_API_KEY`，避免旧值残留让引擎误判为已配置。
///
/// 线程安全说明：edition 2024 起 set_var/remove_var 是 unsafe —— 别的线程同时读
/// env 会竞态。这里的调用点都在应用启动/用户保存时，run 子进程只在这之后 spawn
/// 才继承环境；接受这个边界，不新增并发写点（要更严谨可改为 spawn 时显式 .env()）。
pub fn inject_key() {
    match resolve_key() {
        Some((key, _)) => unsafe { std::env::set_var("JEV_API_KEY", key) },
        None => unsafe { std::env::remove_var("JEV_API_KEY") },
    }
    if let Some(cfg) = current_config() {
        if !cfg.base_url.is_empty() {
            unsafe { std::env::set_var("JEV_BASE_URL", &cfg.base_url) };
        }
        if !cfg.model.is_empty() {
            unsafe { std::env::set_var("JEV_MODEL", &cfg.model) };
        }
        unsafe { std::env::set_var("JEV_ENABLED", if cfg.enabled { "1" } else { "0" }) };
    }
}

/// 读当前非机密配置（给 inject_key 用；不需要 AppState）。
fn current_config() -> Option<JevConfigFile> {
    let root = yz_kernel::default_data_root();
    Some(read_config(&root))
}

/// 前端可读的 Jev 状态（**不含 key**）。
pub(crate) fn state_of(root: &Path) -> JevState {
    let cfg = read_config(root);
    let (configured, origin) = match resolve_key() {
        Some((_, origin)) => (true, origin.to_owned()),
        None => (false, "none".to_owned()),
    };
    JevState {
        configured,
        origin,
        enabled: cfg.enabled,
        base_url: if cfg.base_url.is_empty() {
            "https://api.typesafe.ai/v1/systemone".to_owned()
        } else {
            cfg.base_url
        },
        model: if cfg.model.is_empty() {
            "jev-1.14".to_owned()
        } else {
            cfg.model
        },
    }
}

/// 保存 Jev 配置（纯路径接口）。
pub(crate) fn save_of(
    root: &Path,
    key: Option<String>,
    enabled: bool,
    base_url: String,
    model: String,
) -> Result<JevState, String> {
    let cfg = JevConfigFile {
        enabled,
        base_url: base_url.trim().to_owned(),
        model: model.trim().to_owned(),
    };
    write_config(root, &cfg)?;
    if let Some(key) = key {
        let key = key.trim();
        if !key.is_empty() {
            save_secret(JEV_TARGET, key)?;
        }
    }
    inject_key();
    Ok(state_of(root))
}

/// 清除 Jev key（纯路径接口）。
pub(crate) fn clear_of(root: &Path) -> Result<JevState, String> {
    delete_secret(JEV_TARGET)?;
    // 同 inject_key：启动/用户操作时机调用，见那里的线程安全说明。
    unsafe {
        std::env::remove_var("JEV_API_KEY");
        std::env::remove_var("TYPESAFE_API_KEY");
    }
    Ok(state_of(root))
}

/// 前端可读的 Jev 状态（**不含 key**）。
#[tauri::command]
pub fn jev_state(state: tauri::State<'_, crate::AppState>) -> JevState {
    state_of(state.data.root())
}

/// 保存 Jev 配置。key 只进凭据管理器，不落盘；保存后立刻注入环境变量。
#[tauri::command]
pub fn save_jev(
    state: tauri::State<'_, crate::AppState>,
    key: Option<String>,
    enabled: bool,
    base_url: String,
    model: String,
) -> Result<JevState, String> {
    save_of(state.data.root(), key, enabled, base_url, model)
}

/// 清除 Jev key（凭据 + 环境变量），非机密配置保留。
#[tauri::command]
pub fn clear_jev(state: tauri::State<'_, crate::AppState>) -> Result<JevState, String> {
    clear_of(state.data.root())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_roundtrip_keeps_no_secret() {
        let base = std::env::temp_dir().join(format!("yc-jev-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).unwrap();
        let cfg = JevConfigFile {
            enabled: true,
            base_url: "https://example.test/v1/systemone".to_owned(),
            model: "jev-latest".to_owned(),
        };
        write_config(&base, &cfg).unwrap();
        let text = std::fs::read_to_string(config_path(&base)).unwrap();
        assert!(!text.contains("sk-"), "配置文件里不能出现 key");
        let back = read_config(&base);
        assert!(back.enabled);
        assert_eq!(back.base_url, cfg.base_url);
        let _ = std::fs::remove_dir_all(&base);
    }
}
