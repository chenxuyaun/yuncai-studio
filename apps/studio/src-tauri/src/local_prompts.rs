//! 本地提示词：收藏（快照）与自建条目。
//!
//! 为什么不放数据库：数据量很小（几百条），一个 JSON 文件就够；
//! 收藏存的是**快照**，所以远程库里那条被删了，收藏仍然可用。
//!
//! 文件：`<dataDir>/local-prompts.json`
//! 结构：`{ "favorites": [Entry], "custom": [Entry] }`

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

static PROMPT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn prompt_mutex() -> &'static Mutex<()> {
    PROMPT_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPrompt {
    pub id: String,
    pub title: String,
    pub category: String,
    pub prompt: String,
    #[serde(default)]
    pub source: String,
    /// 创建/收藏时间（毫秒），用于排序。
    #[serde(default)]
    pub saved_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    favorites: Vec<LocalPrompt>,
    #[serde(default)]
    custom: Vec<LocalPrompt>,
}

fn store_path(root: &Path) -> PathBuf {
    root.join("local-prompts.json")
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn load(root: &Path) -> Store {
    let Ok(text) = std::fs::read_to_string(store_path(root)) else {
        return Store::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save(root: &Path, store: &Store) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|error| format!("创建数据目录失败：{error}"))?;
    let text = serde_json::to_string_pretty(store)
        .map_err(|error| format!("序列化本地提示词失败：{error}"))?;
    crate::write_text_atomic(&store_path(root), &text)
        .map_err(|error| format!("写入本地提示词失败：{error}"))
}

fn view(store: &Store) -> Value {
    let by_time = |items: &Vec<LocalPrompt>| {
        let mut sorted = items.clone();
        sorted.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
        sorted
    };
    json!({
        "favorites": by_time(&store.favorites),
        "custom": by_time(&store.custom),
    })
}

pub fn state(root: &Path) -> Value {
    view(&load(root))
}

/// 收藏一条（同一 id 已在收藏里就不重复加）。返回最新状态。
pub fn toggle_favorite(root: &Path, entry: LocalPrompt) -> Result<Value, String> {
    let _guard = prompt_mutex().lock();
    let mut store = load(root);
    let existing = store.favorites.iter().position(|item| item.id == entry.id);
    match existing {
        Some(index) => {
            store.favorites.remove(index);
        }
        None => {
            let mut next = entry;
            if next.saved_at == 0 {
                next.saved_at = now_ms();
            }
            store.favorites.push(next);
        }
    }
    save(root, &store)?;
    Ok(view(&store))
}

/// 新增/更新一条自建提示词（id 为空则生成）。
pub fn upsert_custom(root: &Path, entry: LocalPrompt) -> Result<Value, String> {
    let _guard = prompt_mutex().lock();
    let mut store = load(root);
    let id = if entry.id.trim().is_empty() {
        format!("local-{}", now_ms())
    } else {
        entry.id.trim().to_owned()
    };
    let title = entry.title.trim().to_owned();
    let prompt = entry.prompt.trim().to_owned();
    if prompt.is_empty() {
        return Err("提示词内容不能为空".to_owned());
    }
    let record = LocalPrompt {
        id: id.clone(),
        title: if title.is_empty() {
            "（无标题）".to_owned()
        } else {
            title
        },
        category: if entry.category.trim().is_empty() {
            "我的".to_owned()
        } else {
            entry.category.trim().to_owned()
        },
        prompt,
        source: if entry.source.trim().is_empty() {
            "本地".to_owned()
        } else {
            entry.source.trim().to_owned()
        },
        saved_at: if entry.saved_at == 0 {
            now_ms()
        } else {
            entry.saved_at
        },
    };
    match store.custom.iter().position(|item| item.id == id) {
        Some(index) => store.custom[index] = record,
        None => store.custom.push(record),
    }
    save(root, &store)?;
    Ok(view(&store))
}

/// 从收藏或自建里删除一条。两边都查，删不到也不报错。
pub fn delete(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = prompt_mutex().lock();
    let mut store = load(root);
    store.favorites.retain(|item| item.id != id);
    store.custom.retain(|item| item.id != id);
    save(root, &store)?;
    Ok(view(&store))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("yz-local-prompts-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn entry(id: &str, prompt: &str) -> LocalPrompt {
        LocalPrompt {
            id: id.to_owned(),
            title: "测试".to_owned(),
            category: "分类".to_owned(),
            prompt: prompt.to_owned(),
            source: "unit".to_owned(),
            saved_at: 0,
        }
    }

    #[test]
    fn favorite_toggles_and_survives_reload() {
        let root = temp_root("fav");
        let state = toggle_favorite(&root, entry("p1", "画一只猫")).unwrap();
        assert_eq!(state["favorites"].as_array().unwrap().len(), 1);
        // 重新加载仍存在（真的落盘了）
        assert_eq!(
            super::state(&root)["favorites"].as_array().unwrap().len(),
            1
        );
        // 再点一次取消
        let state = toggle_favorite(&root, entry("p1", "画一只猫")).unwrap();
        assert_eq!(state["favorites"].as_array().unwrap().len(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn custom_prompt_requires_body_and_gets_id() {
        let root = temp_root("custom");
        assert!(upsert_custom(&root, entry("", "   ")).is_err());
        let state = upsert_custom(&root, entry("", "雾天里的老街")).unwrap();
        let items = state["custom"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert!(items[0]["id"].as_str().unwrap().starts_with("local-"));
        let id = items[0]["id"].as_str().unwrap().to_owned();
        let state = delete(&root, &id).unwrap();
        assert_eq!(state["custom"].as_array().unwrap().len(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }
}
