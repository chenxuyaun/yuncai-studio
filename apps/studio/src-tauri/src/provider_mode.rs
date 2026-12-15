//! 出图模式：**演练** vs **正常**。
//!
//! 为什么单独存一个文件：RISK R22 记录过两次"以为在演练、实际打了真上游并扣费"。
//! 之前只有一个环境变量 `YZ_FORCE_MOCK` 能强制演练，普通用户根本不会去设。
//! 这里把它变成界面上能勾选的持久设置：
//!
//! - `mock`  → 只用本地假实现，**绝不**回落到火山方舟 / 模型中心 / 媒体桥（哪怕都配好了）
//! - `auto`  → 按原有优先级：环境变量 > 模型中心图片服务 > 火山 > 媒体桥 > 演示
//!
//! 文件很小（`<dataDir>/provider-mode.json`），用原子写避免半截 JSON。

use std::path::Path;

use serde::{Deserialize, Serialize};

const FILE: &str = "provider-mode.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderMode {
    /// 按配置自动选择（可能调用付费上游）。
    Auto,
    /// 强制演练：只走本地假实现。
    Mock,
}

impl Default for ProviderMode {
    fn default() -> Self {
        Self::Auto
    }
}

#[derive(Serialize, Deserialize)]
struct Stored {
    mode: ProviderMode,
}

fn path_of(root: &Path) -> std::path::PathBuf {
    root.join(FILE)
}

/// 读当前模式。
/// - 文件首次不存在（`NotFound`）：按 `auto`；
/// - 文件存在但读取/解析失败（损坏）：安全锁定为 `mock`，避免因坏文件意外触发真实计费。
pub fn get(root: &Path) -> ProviderMode {
    let path = path_of(root);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return ProviderMode::Auto,
        Err(error) => {
            eprintln!("[provider-mode] 读取失败，安全锁定为 mock：{error}");
            return ProviderMode::Mock;
        }
    };
    match serde_json::from_str::<Stored>(&text) {
        Ok(stored) => stored.mode,
        Err(error) => {
            eprintln!("[provider-mode] 配置损坏，安全锁定为 mock：{error}");
            ProviderMode::Mock
        }
    }
}

/// 只问"现在是不是演练模式"。
pub fn is_mock(root: &Path) -> bool {
    matches!(get(root), ProviderMode::Mock)
}

/// 写入模式（原子替换）。真实付费风险相关的开关，写失败要如实报错，不能静默吞。
pub fn set(root: &Path, mode: ProviderMode) -> Result<ProviderMode, String> {
    let text = serde_json::to_string_pretty(&Stored { mode })
        .map_err(|error| format!("序列化出图模式失败：{error}"))?;
    crate::write_text_atomic(&path_of(root), &text)
        .map_err(|error| format!("保存出图模式失败：{error}"))?;
    Ok(mode)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yc-provider-mode-{name}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_file_means_auto() {
        let root = temp_root("missing");
        assert_eq!(get(&root), ProviderMode::Auto);
        assert!(!is_mock(&root));
    }

    #[test]
    fn round_trips_and_corrupt_locks_to_mock() {
        let root = temp_root("roundtrip");
        assert_eq!(set(&root, ProviderMode::Mock).unwrap(), ProviderMode::Mock);
        assert!(is_mock(&root), "写进去的 mock 必须读得回来");
        std::fs::write(path_of(&root), "{ 这不是 JSON ]").unwrap();
        assert_eq!(
            get(&root),
            ProviderMode::Mock,
            "坏文件必须安全锁定为 mock，不能静默回退到付费 auto"
        );
    }
}
