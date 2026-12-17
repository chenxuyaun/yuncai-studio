//! 模型配置存储：providers.json（不含密钥），首次运行从云章配置只读导入。

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub provider: String,
}

impl Provider {
    pub fn kind_normalized(&self) -> &str {
        match self.kind.as_str() {
            "chat" | "image" | "edit" | "video" | "speech" | "embedding" => self.kind.as_str(),
            "" => "chat",
            _ => "chat",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KbConfig {
    /// 方法论文档目录（相对仓库根或绝对路径），默认 ["docs"]。
    #[serde(default)]
    pub doc_dirs: Vec<String>,
    /// 语料库 JSONL（每行 {"title","text"}），默认 <数据目录>/kb/corpus.jsonl。
    #[serde(default)]
    pub corpus_jsonl: String,
    /// 是否索引云章作品库（只读 novels.db）。
    #[serde(default = "default_true")]
    pub include_works: bool,
}

fn default_true() -> bool {
    true
}

impl Default for KbConfig {
    fn default() -> Self {
        Self {
            doc_dirs: Vec::new(),
            corpus_jsonl: String::new(),
            include_works: true,
        }
    }
}

impl KbConfig {
    pub fn effective_doc_dirs(&self) -> Vec<String> {
        if self.doc_dirs.is_empty() {
            vec!["docs".to_owned()]
        } else {
            self.doc_dirs.clone()
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoreFile {
    #[serde(default)]
    providers: Vec<Provider>,
    #[serde(default)]
    default_chat_id: String,
    #[serde(default)]
    default_embedding_id: String,
    #[serde(default)]
    kb: KbConfig,
}

pub struct ConfigStore {
    root: PathBuf,
    file: StoreFile,
}

pub fn data_root() -> PathBuf {
    if let Ok(custom) = std::env::var("YZ_GATEWAY_DATA") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("云章")
        .join("model-gateway")
}

/// 云章 studio 的模型配置（只读，用于首次导入）。
fn studio_store_path() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("云章")
        .join("model-providers.json")
}

fn import_from_studio() -> StoreFile {
    let Ok(raw) = std::fs::read_to_string(studio_store_path()) else {
        return StoreFile::default();
    };
    let Ok(value) = serde_json::from_str::<Value>(&raw) else {
        return StoreFile::default();
    };
    let mut providers = Vec::new();
    if let Some(items) = value.get("providers").and_then(|v| v.as_array()) {
        for item in items {
            let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(base) = item.get("baseUrl").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(model) = item.get("model").and_then(|v| v.as_str()) else {
                continue;
            };
            providers.push(Provider {
                id: id.to_owned(),
                name: item
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_owned(),
                base_url: base.to_owned(),
                model: model.to_owned(),
                kind: item
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .unwrap_or("chat")
                    .to_owned(),
                provider: item
                    .get("provider")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_owned(),
            });
        }
    }
    let default_chat_id = value
        .get("defaultId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    StoreFile {
        providers,
        default_chat_id,
        default_embedding_id: String::new(),
        kb: KbConfig::default(),
    }
}

pub fn validate_url(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("服务地址不能为空".to_owned());
    }
    let url = reqwest::Url::parse(trimmed).map_err(|e| format!("服务地址不合法：{e}"))?;
    match url.scheme() {
        "https" => Ok(()),
        "http" => {
            let host = url.host_str().unwrap_or("");
            let loopback = matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]");
            if loopback {
                Ok(())
            } else {
                Err("非本机地址必须用 https（避免密钥明文传输）".to_owned())
            }
        }
        other => Err(format!("不支持的协议：{other}")),
    }
}

pub fn now_id() -> String {
    format!("m{}", uuid::Uuid::new_v4().simple())
}

impl ConfigStore {
    pub fn load() -> Self {
        let root = data_root();
        let file_path = root.join("providers.json");
        let file = match std::fs::read_to_string(&file_path) {
            Ok(raw) => serde_json::from_str::<StoreFile>(&raw).unwrap_or_default(),
            Err(_) => {
                let imported = import_from_studio();
                let store = Self {
                    root: root.clone(),
                    file: imported,
                };
                // 首次运行：把导入结果落盘（密钥仍只在凭据管理器，不复制）
                let _ = store.persist();
                return store;
            }
        };
        Self { root, file }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn persist(&self) -> Result<(), String> {
        std::fs::create_dir_all(&self.root).map_err(|e| format!("创建数据目录失败：{e}"))?;
        let text =
            serde_json::to_string_pretty(&self.file).map_err(|e| format!("序列化配置失败：{e}"))?;
        let path = self.root.join("providers.json");
        crate::util::write_atomic(&path, text.as_bytes()).map_err(|e| format!("写入配置失败：{e}"))
    }

    pub fn providers(&self) -> &[Provider] {
        &self.file.providers
    }

    pub fn kb(&self) -> &KbConfig {
        &self.file.kb
    }

    pub fn default_chat(&self) -> Option<&Provider> {
        self.file
            .providers
            .iter()
            .find(|p| p.id == self.file.default_chat_id)
            .or_else(|| {
                self.file
                    .providers
                    .iter()
                    .find(|p| p.kind_normalized() == "chat")
            })
    }

    pub fn default_embedding(&self) -> Option<&Provider> {
        self.file
            .providers
            .iter()
            .find(|p| p.id == self.file.default_embedding_id)
            .or_else(|| {
                self.file
                    .providers
                    .iter()
                    .find(|p| p.kind_normalized() == "embedding")
            })
    }

    pub fn save_provider(
        &mut self,
        id: Option<String>,
        name: String,
        base_url: String,
        model: String,
        kind: String,
        key: Option<String>,
        make_default: bool,
    ) -> Result<Provider, String> {
        if name.trim().is_empty() || model.trim().is_empty() {
            return Err("服务名称与模型名不能为空".to_owned());
        }
        validate_url(&base_url)?;
        let kind = match kind.as_str() {
            "embedding" => "embedding",
            "image" | "edit" | "video" | "speech" => kind.as_str(),
            _ => "chat",
        }
        .to_owned();
        let existing = id
            .as_ref()
            .and_then(|wanted| self.file.providers.iter().position(|p| &p.id == wanted));
        let provider = Provider {
            id: id.unwrap_or_else(now_id),
            name: name.trim().to_owned(),
            base_url: base_url.trim().trim_end_matches('/').to_owned(),
            model: model.trim().to_owned(),
            kind: kind.clone(),
            provider: String::new(),
        };
        if let Some(key) = key.filter(|k| !k.trim().is_empty()) {
            crate::secrets::save_model_key(&provider.id, key.trim())?;
        }
        match existing {
            Some(index) => {
                // 编辑时保留旧密钥（未填 key 表示不修改）
                self.file.providers[index] = provider.clone();
            }
            None => {
                self.file.providers.push(provider.clone());
                if kind == "chat" && self.file.default_chat_id.is_empty() {
                    self.file.default_chat_id = provider.id.clone();
                }
                if kind == "embedding" && self.file.default_embedding_id.is_empty() {
                    self.file.default_embedding_id = provider.id.clone();
                }
            }
        }
        if make_default {
            match kind.as_str() {
                "chat" => self.file.default_chat_id = provider.id.clone(),
                "embedding" => self.file.default_embedding_id = provider.id.clone(),
                _ => return Err("只有 chat / embedding 类型可以设为默认".to_owned()),
            }
        }
        self.persist()?;
        Ok(provider)
    }

    pub fn delete_provider(&mut self, id: &str) -> Result<(), String> {
        let before = self.file.providers.len();
        self.file.providers.retain(|p| p.id != id);
        if self.file.providers.len() == before {
            return Err("未找到该服务".to_owned());
        }
        if self.file.default_chat_id == id {
            self.file.default_chat_id = String::new();
        }
        if self.file.default_embedding_id == id {
            self.file.default_embedding_id = String::new();
        }
        let _ = crate::secrets::delete_model_key(id);
        self.persist()
    }

    pub fn set_default(&mut self, id: &str) -> Result<(), String> {
        let provider = self
            .file
            .providers
            .iter()
            .find(|p| p.id == id)
            .ok_or("未找到该服务")?;
        match provider.kind_normalized() {
            "chat" => self.file.default_chat_id = id.to_owned(),
            "embedding" => self.file.default_embedding_id = id.to_owned(),
            _ => return Err("只有 chat / embedding 类型可以设为默认".to_owned()),
        }
        self.persist()
    }

    pub fn set_kb(&mut self, kb: KbConfig) -> Result<(), String> {
        self.file.kb = kb;
        self.persist()
    }

    /// 去掉密钥后的对外视图。
    pub fn view(&self) -> Value {
        let providers: Vec<Value> = self
            .file
            .providers
            .iter()
            .map(|p| {
                serde_json::json!({
                    "id": p.id,
                    "name": p.name,
                    "baseUrl": p.base_url,
                    "model": p.model,
                    "kind": p.kind_normalized(),
                    "provider": p.provider,
                    "hasKey": crate::secrets::load_model_key(&p.id).is_some(),
                    "isDefaultChat": p.id == self.file.default_chat_id,
                    "isDefaultEmbedding": p.id == self.file.default_embedding_id,
                })
            })
            .collect();
        serde_json::json!({
            "providers": providers,
            "defaultChatId": self.file.default_chat_id,
            "defaultEmbeddingId": self.file.default_embedding_id,
            "kb": self.file.kb,
        })
    }
}

pub struct AppState {
    pub store: Mutex<ConfigStore>,
    pub client: reqwest::Client,
    pub gateway_token: String,
    /// 知识库索引缓存（首次用到时从磁盘懒加载，重建后替换）。
    pub kb_index: tokio::sync::RwLock<Option<std::sync::Arc<crate::kb::Index>>>,
}

impl AppState {
    pub fn new() -> Self {
        let store = ConfigStore::load();
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(180))
            .build()
            .expect("构建 HTTP 客户端失败");
        let gateway_token = crate::secrets::ensure_gateway_token();
        Self {
            store: Mutex::new(store),
            client,
            gateway_token,
            kb_index: tokio::sync::RwLock::new(None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_plain_http_non_loopback() {
        assert!(validate_url("http://api.example.com/v1").is_err());
        assert!(validate_url("http://127.0.0.1:3425/v1").is_ok());
        assert!(validate_url("https://api.example.com/v1").is_ok());
    }

    #[test]
    fn kind_defaults_to_chat() {
        let p = Provider {
            kind: String::new(),
            ..Default::default()
        };
        assert_eq!(p.kind_normalized(), "chat");
        let p = Provider {
            kind: "embed".to_owned(),
            ..Default::default()
        };
        assert_eq!(p.kind_normalized(), "chat");
        let p = Provider {
            kind: "embedding".to_owned(),
            ..Default::default()
        };
        assert_eq!(p.kind_normalized(), "embedding");
    }
}
