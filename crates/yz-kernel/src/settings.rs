//! 非机密的本地设置：存在数据目录的 `settings.json`，可直接用「设置 → 打开目录」查看。
//!
//! **只放非机密信息**（上次登录用的邮箱、上次的窗口尺寸、媒体桥地址）。令牌走
//! Windows 凭据管理器，密码从不落盘 —— 这条别混进来。

use std::path::{Path, PathBuf};

use serde_json::Value;

/// 应用设置。字段都用默认值兜底，文件缺失/损坏时界面照常能用。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AppSettings {
    /// 上次成功登录的邮箱。只为了下次自动填上，不含任何凭据。
    pub prompt_email: String,
    /// 上次的窗口内尺寸（逻辑像素）。只记尺寸不记位置：
    /// 位置在多显示器/分辨率变化后经常落在屏幕外，交给系统摆放更稳。
    pub window_size: Option<[f32; 2]>,
    /// 本地媒体桥地址（如 `http://127.0.0.1:8792`）。**不含令牌**：
    /// 令牌在 Windows 凭据管理器里（见 `credentials::MEDIA_BRIDGE_TARGET`）。
    pub bridge_url: Option<String>,
    /// 火山方舟（Ark）模型 id，如 `doubao-seedream-4-5-251128`。**不含密钥**：
    /// 密钥在 Windows 凭据管理器（见 `credentials::VOLC_TARGET`）。
    pub volc_model: Option<String>,
    /// 火山方舟 API 基址（默认 `https://ark.cn-beijing.volces.com/api/v3`）。
    pub volc_url: Option<String>,
}

fn settings_path(root: &Path) -> PathBuf {
    root.join("settings.json")
}

impl AppSettings {
    /// 从数据目录读取。读不到或解析失败都返回默认值（不阻断启动）。
    pub fn load(root: &Path) -> Self {
        let Ok(text) = std::fs::read_to_string(settings_path(root)) else {
            return Self::default();
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            return Self::default();
        };
        Self {
            prompt_email: value
                .get("promptEmail")
                .and_then(|value| value.as_str())
                .unwrap_or_default()
                .to_owned(),
            window_size: value.get("windowSize").and_then(|value| {
                let array = value.as_array()?;
                let width = array.first()?.as_f64()? as f32;
                let height = array.get(1)?.as_f64()? as f32;
                // 明显不合理的值（0、负数、超大）当作没有：宁可用默认尺寸，
                // 也别让用户下次打开是一块看不见的窗口。
                (width >= 800.0 && height >= 560.0 && width <= 10_000.0 && height <= 10_000.0)
                    .then_some([width, height])
            }),
            bridge_url: value
                .get("bridgeUrl")
                .and_then(|value| value.as_str())
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned),
            volc_model: value
                .get("volcModel")
                .and_then(|value| value.as_str())
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned),
            volc_url: value
                .get("volcUrl")
                .and_then(|value| value.as_str())
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_owned),
        }
    }

    /// 写回数据目录。目录不存在时先建。
    pub fn save(&self, root: &Path) -> Result<(), String> {
        std::fs::create_dir_all(root).map_err(|error| format!("创建数据目录失败：{error}"))?;
        let mut value = serde_json::json!({ "promptEmail": self.prompt_email });
        if let Some([width, height]) = self.window_size {
            value["windowSize"] = serde_json::json!([width, height]);
        }
        if let Some(url) = self
            .bridge_url
            .as_deref()
            .map(str::trim)
            .filter(|url| !url.is_empty())
        {
            value["bridgeUrl"] = serde_json::json!(url);
        }
        if let Some(model) = self
            .volc_model
            .as_deref()
            .map(str::trim)
            .filter(|model| !model.is_empty())
        {
            value["volcModel"] = serde_json::json!(model);
        }
        if let Some(url) = self
            .volc_url
            .as_deref()
            .map(str::trim)
            .filter(|url| !url.is_empty())
        {
            value["volcUrl"] = serde_json::json!(url);
        }
        let text = serde_json::to_string_pretty(&value)
            .map_err(|error| format!("序列化设置失败：{error}"))?;
        std::fs::write(settings_path(root), text).map_err(|error| format!("写入设置失败：{error}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("yz-settings-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn roundtrip_email() {
        let root = temp_root("roundtrip");
        let settings = AppSettings {
            prompt_email: "me@example.com".to_owned(),
            window_size: Some([1440.0, 900.0]),
            bridge_url: None,
            volc_model: None,
            volc_url: None,
        };
        settings.save(&root).expect("应当能保存");
        assert_eq!(AppSettings::load(&root), settings);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_file_is_default_not_panic() {
        let root = temp_root("missing");
        assert_eq!(AppSettings::load(&root), AppSettings::default());
    }

    #[test]
    fn corrupt_file_falls_back_to_default() {
        let root = temp_root("corrupt");
        std::fs::create_dir_all(&root).expect("建目录");
        std::fs::write(settings_path(&root), "{ 这不是 json").expect("写坏文件");
        assert_eq!(AppSettings::load(&root), AppSettings::default());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn writes_camel_case_key() {
        let root = temp_root("key");
        AppSettings {
            prompt_email: "a@b.com".to_owned(),
            window_size: Some([1200.0, 800.0]),
            bridge_url: Some("http://127.0.0.1:8792".to_owned()),
            volc_model: None,
            volc_url: None,
        }
        .save(&root)
        .expect("保存");
        let text = std::fs::read_to_string(settings_path(&root)).expect("读回");
        assert!(text.contains("\"promptEmail\""), "键名应保持一致：{text}");
        assert!(text.contains("\"windowSize\""), "窗口尺寸也要写进去：{text}");
        assert!(text.contains("\"bridgeUrl\""), "桥地址键名也要保持一致：{text}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn window_size_roundtrip() {
        let root = temp_root("window");
        let settings = AppSettings {
            prompt_email: String::new(),
            window_size: Some([1320.0, 760.0]),
            bridge_url: None,
            volc_model: None,
            volc_url: None,
        };
        settings.save(&root).expect("保存");
        assert_eq!(AppSettings::load(&root).window_size, Some([1320.0, 760.0]));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn bridge_url_roundtrip_and_clear() {
        let root = temp_root("bridge-url");
        let settings = AppSettings {
            prompt_email: "a@b.com".to_owned(),
            window_size: None,
            bridge_url: Some("http://127.0.0.1:9900".to_owned()),
            volc_model: None,
            volc_url: None,
        };
        settings.save(&root).expect("保存");
        assert_eq!(
            AppSettings::load(&root).bridge_url.as_deref(),
            Some("http://127.0.0.1:9900")
        );
        // 清掉桥地址后，其它设置要保留（别把邮箱一起丢了）。
        let cleared = AppSettings {
            bridge_url: None,
            volc_model: None,
            volc_url: None,
            ..settings
        };
        cleared.save(&root).expect("清空后保存");
        let loaded = AppSettings::load(&root);
        assert_eq!(loaded.bridge_url, None);
        assert_eq!(loaded.prompt_email, "a@b.com");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn blank_bridge_url_is_treated_as_missing() {
        let root = temp_root("bridge-url-blank");
        std::fs::create_dir_all(&root).expect("建目录");
        for raw in [r#"{"bridgeUrl":""}"#, r#"{"bridgeUrl":"   "}"#, r#"{"bridgeUrl":1}"#] {
            std::fs::write(settings_path(&root), raw).expect("写");
            assert_eq!(AppSettings::load(&root).bridge_url, None, "应当忽略：{raw}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn absurd_window_size_is_ignored() {
        let root = temp_root("window-bad");
        std::fs::create_dir_all(&root).expect("建目录");
        // 太小 / 负数 / 超大 / 类型不对：都当作没有，免得下次打开是一块看不见的窗口
        for raw in [
            r#"{"windowSize":[10,10]}"#,
            r#"{"windowSize":[-900,-900]}"#,
            r#"{"windowSize":[999999,999999]}"#,
            r#"{"windowSize":"bad"}"#,
            r#"{"windowSize":[1200]}"#,
        ] {
            std::fs::write(settings_path(&root), raw).expect("写");
            assert_eq!(AppSettings::load(&root).window_size, None, "应当忽略：{raw}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}

