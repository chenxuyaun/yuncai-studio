//! 自媒体创作资产索引、高仁去 AI 味引擎与公众号三节点共创持久层。
//!
//! - 外置数据集（10.4 万选题库 / 5,200 低粉爆文 / 3,800 爆图 / 热点快照）从可配置本地目录
//!   按需惰性读取并分页检索，不把 36 MB 原始 JSON 编进代码仓库。
//! - 高仁去 AI 味：支持确定性 20 词替换 + 标点净化 + GR 风险扫描，并可串联 DSH 模型深改。
//! - 公众号共创文稿：原子 JSON 落盘于 `<data_root>/saios/wechat-articles.json`，保留修订版本。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};

use crate::dsh_bridge::{ChatMessageInput, chat_complete_v2_blocking, saios_dir};
use crate::saios_store::{new_id, now_secs, store_mutex};

const DEFAULT_HANDOFF_DATA_DIR: &str =
    r"D:\software\data\kuake\自媒体工作台_AI交接完整包_20261123\data";
const MAX_ARTICLES: usize = 200;
const MAX_REVISIONS_PER_ARTICLE: usize = 20;

static ASSET_CACHE: OnceLock<Mutex<AssetCache>> = OnceLock::new();

fn cache_mutex() -> &'static Mutex<AssetCache> {
    ASSET_CACHE.get_or_init(|| Mutex::new(AssetCache::default()))
}

#[derive(Default)]
struct AssetCache {
    dir: Option<PathBuf>,
    topics: Option<Arc<Vec<CreatorTopicItem>>>,
    lowfans: Option<Arc<Vec<CreatorLowfanItem>>>,
    images: Option<Arc<Vec<CreatorImageItem>>>,
    hotspots: Option<Arc<HotspotSnapshot>>,
}

fn de_lossy_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let v = Option::<Value>::deserialize(deserializer)?;
    Ok(match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s,
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(other) => other.to_string(),
    })
}

fn de_lossy_u64<'de, D>(deserializer: D) -> Result<u64, D::Error>
where
    D: Deserializer<'de>,
{
    let v = Option::<Value>::deserialize(deserializer)?;
    Ok(match v {
        Some(Value::Number(n)) => n
            .as_u64()
            .unwrap_or_else(|| n.as_f64().unwrap_or(0.0) as u64),
        Some(Value::String(s)) => s
            .trim()
            .trim_end_matches('+')
            .parse::<f64>()
            .map(|x| x.max(0.0) as u64)
            .unwrap_or(0),
        _ => 0,
    })
}

fn de_lossy_f64<'de, D>(deserializer: D) -> Result<f64, D::Error>
where
    D: Deserializer<'de>,
{
    let v = Option::<Value>::deserialize(deserializer)?;
    Ok(match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(0.0),
        _ => 0.0,
    })
}

// ── 数据集模型与配置 ────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CreatorAssetsConfig {
    pub assets_dir: String,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CreatorTopicItem {
    #[serde(deserialize_with = "de_lossy_string")]
    pub id: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub category: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub track: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub title: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub tag: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub reason: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CreatorLowfanItem {
    #[serde(alias = "art_id", deserialize_with = "de_lossy_string")]
    pub id: String,
    #[serde(alias = "wx_name", deserialize_with = "de_lossy_string")]
    pub account_name: String,
    #[serde(alias = "wx_type", deserialize_with = "de_lossy_string")]
    pub category: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub title: String,
    #[serde(alias = "art_url", deserialize_with = "de_lossy_string")]
    pub url: String,
    #[serde(alias = "pub_time", deserialize_with = "de_lossy_string")]
    pub pub_time: String,
    #[serde(alias = "read_num", deserialize_with = "de_lossy_u64")]
    pub read_num: u64,
    #[serde(alias = "like_num", deserialize_with = "de_lossy_u64")]
    pub like_num: u64,
    #[serde(alias = "boost_ratio", deserialize_with = "de_lossy_f64")]
    pub boost_ratio: f64,
    #[serde(alias = "burst_score", deserialize_with = "de_lossy_f64")]
    pub burst_score: f64,
    #[serde(alias = "publish_name", deserialize_with = "de_lossy_string")]
    pub region: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CreatorImageItem {
    #[serde(alias = "sn", deserialize_with = "de_lossy_string")]
    pub id: String,
    #[serde(alias = "wx_type", deserialize_with = "de_lossy_string")]
    pub category: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub title: String,
    #[serde(alias = "art_url", deserialize_with = "de_lossy_string")]
    pub url: String,
    #[serde(alias = "pic_url", deserialize_with = "de_lossy_string")]
    pub pic_url: String,
    #[serde(alias = "cover_url", deserialize_with = "de_lossy_string")]
    pub cover_url: String,
    #[serde(alias = "pub_time", deserialize_with = "de_lossy_string")]
    pub pub_time: String,
    #[serde(alias = "read_num", deserialize_with = "de_lossy_u64")]
    pub read_num: u64,
    #[serde(alias = "like_num", deserialize_with = "de_lossy_u64")]
    pub like_num: u64,
    #[serde(deserialize_with = "de_lossy_string")]
    pub excerpt: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct HotspotItem {
    #[serde(deserialize_with = "de_lossy_string")]
    pub id: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub platform: String,
    #[serde(alias = "platform_zh", deserialize_with = "de_lossy_string")]
    pub platform_zh: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub title: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub url: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub hot: String,
    #[serde(deserialize_with = "de_lossy_u64")]
    pub rank: u64,
    #[serde(deserialize_with = "de_lossy_string")]
    pub excerpt: String,
    #[serde(alias = "total_score", deserialize_with = "de_lossy_f64")]
    pub total_score: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct HotspotPlatform {
    #[serde(deserialize_with = "de_lossy_string")]
    pub id: String,
    #[serde(deserialize_with = "de_lossy_string")]
    pub name: String,
    #[serde(deserialize_with = "de_lossy_u64")]
    pub count: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct HotspotSnapshot {
    pub items: Vec<HotspotItem>,
    pub platforms: Vec<HotspotPlatform>,
    #[serde(alias = "updated_at", deserialize_with = "de_lossy_string")]
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryCount {
    pub name: String,
    pub count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PagedCreatorResult<T: Serialize> {
    pub configured: bool,
    pub source_dir: String,
    pub total: usize,
    pub categories: Vec<CategoryCount>,
    pub items: Vec<T>,
}

#[derive(Deserialize)]
struct WrappedAll<T> {
    #[serde(default = "Vec::new")]
    all: Vec<T>,
}

fn config_path(root: &Path) -> PathBuf {
    saios_dir(root).join("creator-assets-config.json")
}

fn has_any_dataset(dir: &Path) -> bool {
    dir.is_dir()
        && (dir.join("topic_library.json").is_file()
            || dir.join("lowfans.json").is_file()
            || dir.join("image_board.json").is_file()
            || dir.join("hotspots.json").is_file())
}

pub fn resolve_assets_dir(root: &Path) -> Option<PathBuf> {
    if let Ok(raw) = std::fs::read_to_string(config_path(root)) {
        if let Ok(cfg) = serde_json::from_str::<CreatorAssetsConfig>(&raw) {
            let trimmed = cfg.assets_dir.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if has_any_dataset(&p) {
                    return Some(p);
                }
            }
        }
    }
    if let Ok(env_dir) = std::env::var("YUNCAI_CREATOR_ASSETS_DIR") {
        let p = PathBuf::from(env_dir.trim());
        if has_any_dataset(&p) {
            return Some(p);
        }
    }
    let local_dir = root.join("creator-assets");
    if has_any_dataset(&local_dir) {
        return Some(local_dir);
    }
    let handoff = PathBuf::from(DEFAULT_HANDOFF_DATA_DIR);
    if has_any_dataset(&handoff) {
        return Some(handoff);
    }
    None
}

fn ensure_cache_dir(dir: &Path) {
    let Ok(mut guard) = cache_mutex().lock() else {
        return;
    };
    if guard.dir.as_deref() != Some(dir) {
        *guard = AssetCache {
            dir: Some(dir.to_path_buf()),
            ..Default::default()
        };
    }
}

fn load_wrapped<T: for<'de> Deserialize<'de>>(
    dir: &Path,
    filename: &str,
) -> Result<Vec<T>, String> {
    let path = dir.join(filename);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw =
        std::fs::read_to_string(&path).map_err(|e| format!("读取 {} 失败：{e}", path.display()))?;
    let wrapped: WrappedAll<T> =
        serde_json::from_str(&raw).map_err(|e| format!("解析 {filename} 失败：{e}"))?;
    Ok(wrapped.all)
}

fn load_topics(dir: &Path) -> Result<Arc<Vec<CreatorTopicItem>>, String> {
    ensure_cache_dir(dir);
    if let Ok(guard) = cache_mutex().lock() {
        if let Some(cached) = &guard.topics {
            return Ok(Arc::clone(cached));
        }
    }
    let items = Arc::new(load_wrapped::<CreatorTopicItem>(dir, "topic_library.json")?);
    if let Ok(mut guard) = cache_mutex().lock() {
        if guard.dir.as_deref() == Some(dir) {
            guard.topics = Some(Arc::clone(&items));
        }
    }
    Ok(items)
}

fn load_lowfans(dir: &Path) -> Result<Arc<Vec<CreatorLowfanItem>>, String> {
    ensure_cache_dir(dir);
    if let Ok(guard) = cache_mutex().lock() {
        if let Some(cached) = &guard.lowfans {
            return Ok(Arc::clone(cached));
        }
    }
    let items = Arc::new(load_wrapped::<CreatorLowfanItem>(dir, "lowfans.json")?);
    if let Ok(mut guard) = cache_mutex().lock() {
        if guard.dir.as_deref() == Some(dir) {
            guard.lowfans = Some(Arc::clone(&items));
        }
    }
    Ok(items)
}

fn load_images(dir: &Path) -> Result<Arc<Vec<CreatorImageItem>>, String> {
    ensure_cache_dir(dir);
    if let Ok(guard) = cache_mutex().lock() {
        if let Some(cached) = &guard.images {
            return Ok(Arc::clone(cached));
        }
    }
    let items = Arc::new(load_wrapped::<CreatorImageItem>(dir, "image_board.json")?);
    if let Ok(mut guard) = cache_mutex().lock() {
        if guard.dir.as_deref() == Some(dir) {
            guard.images = Some(Arc::clone(&items));
        }
    }
    Ok(items)
}

fn load_hotspots(dir: &Path) -> Result<Arc<HotspotSnapshot>, String> {
    ensure_cache_dir(dir);
    if let Ok(guard) = cache_mutex().lock() {
        if let Some(cached) = &guard.hotspots {
            return Ok(Arc::clone(cached));
        }
    }
    let path = dir.join("hotspots.json");
    let snap = if path.is_file() {
        let raw = std::fs::read_to_string(&path)
            .map_err(|e| format!("读取 {} 失败：{e}", path.display()))?;
        serde_json::from_str::<HotspotSnapshot>(&raw)
            .map_err(|e| format!("解析 hotspots.json 失败：{e}"))?
    } else {
        HotspotSnapshot::default()
    };
    let arc = Arc::new(snap);
    if let Ok(mut guard) = cache_mutex().lock() {
        if guard.dir.as_deref() == Some(dir) {
            guard.hotspots = Some(Arc::clone(&arc));
        }
    }
    Ok(arc)
}

fn filter_and_paginate<T: Clone + Serialize>(
    source_dir: &Path,
    all: &[T],
    text: &str,
    category: Option<&str>,
    offset: usize,
    limit: usize,
    cat_of: impl Fn(&T) -> &str,
    matches_text: impl Fn(&T, &str) -> bool,
) -> PagedCreatorResult<T> {
    let needle = text.trim().to_lowercase();
    let wanted_cat = category.map(str::trim).filter(|c| !c.is_empty());

    let mut counts: HashMap<String, usize> = HashMap::new();
    let mut matched: Vec<&T> = Vec::new();
    for item in all {
        if !needle.is_empty() && !matches_text(item, &needle) {
            continue;
        }
        let cat = cat_of(item).trim();
        let cat_label = if cat.is_empty() { "未分类" } else { cat };
        *counts.entry(cat_label.to_owned()).or_insert(0) += 1;
        if let Some(target) = wanted_cat {
            if cat_label != target {
                continue;
            }
        }
        matched.push(item);
    }

    let mut categories: Vec<CategoryCount> = counts
        .into_iter()
        .map(|(name, count)| CategoryCount { name, count })
        .collect();
    categories.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
    categories.truncate(30);

    let total = matched.len();
    let capped_limit = limit.clamp(1, 100);
    let page_items = matched
        .into_iter()
        .skip(offset)
        .take(capped_limit)
        .cloned()
        .collect();

    PagedCreatorResult {
        configured: true,
        source_dir: source_dir.display().to_string(),
        total,
        categories,
        items: page_items,
    }
}

fn empty_page<T: Serialize>() -> PagedCreatorResult<T> {
    PagedCreatorResult {
        configured: false,
        source_dir: String::new(),
        total: 0,
        categories: Vec::new(),
        items: Vec::new(),
    }
}

pub fn assets_status(root: &Path) -> Value {
    let Some(dir) = resolve_assets_dir(root) else {
        return json!({
            "configured": false,
            "sourceDir": "",
            "topicsCount": 0,
            "lowfansCount": 0,
            "imagesCount": 0,
            "hotspotsCount": 0,
        });
    };
    let topics_count = load_topics(&dir).map(|v| v.len()).unwrap_or(0);
    let lowfans_count = load_lowfans(&dir).map(|v| v.len()).unwrap_or(0);
    let images_count = load_images(&dir).map(|v| v.len()).unwrap_or(0);
    let hotspots_count = load_hotspots(&dir).map(|v| v.items.len()).unwrap_or(0);
    json!({
        "configured": true,
        "sourceDir": dir.display().to_string(),
        "topicsCount": topics_count,
        "lowfansCount": lowfans_count,
        "imagesCount": images_count,
        "hotspotsCount": hotspots_count,
    })
}

pub fn set_assets_dir(root: &Path, dir_str: &str) -> Result<Value, String> {
    let trimmed = dir_str.trim();
    if trimmed.is_empty() {
        return Err(
            "请填写自媒体创作资产目录路径（需包含 topic_library.json 等数据文件）。".to_owned(),
        );
    }
    let dir = PathBuf::from(trimmed);
    if !has_any_dataset(&dir) {
        return Err(format!(
            "目录 {} 中未找到 topic_library.json / lowfans.json / image_board.json / hotspots.json。",
            dir.display()
        ));
    }
    let cfg = CreatorAssetsConfig {
        assets_dir: dir.display().to_string(),
        updated_at: now_secs(),
    };
    let p = config_path(root);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
    }
    let json_text =
        serde_json::to_string_pretty(&cfg).map_err(|e| format!("序列化配置失败：{e}"))?;
    crate::write_text_atomic(&p, &json_text).map_err(|e| format!("保存配置失败：{e}"))?;
    if let Ok(mut guard) = cache_mutex().lock() {
        *guard = AssetCache::default();
    }
    Ok(assets_status(root))
}

pub fn search_topics(
    root: &Path,
    text: &str,
    category: Option<&str>,
    offset: usize,
    limit: usize,
) -> Result<PagedCreatorResult<CreatorTopicItem>, String> {
    let Some(dir) = resolve_assets_dir(root) else {
        return Ok(empty_page());
    };
    let all = load_topics(&dir)?;
    Ok(filter_and_paginate(
        &dir,
        &all,
        text,
        category,
        offset,
        limit,
        |item| &item.category,
        |item, needle| {
            item.title.to_lowercase().contains(needle)
                || item.track.to_lowercase().contains(needle)
                || item.reason.to_lowercase().contains(needle)
                || item.tag.to_lowercase().contains(needle)
                || item.category.to_lowercase().contains(needle)
        },
    ))
}

pub fn search_lowfans(
    root: &Path,
    text: &str,
    category: Option<&str>,
    offset: usize,
    limit: usize,
) -> Result<PagedCreatorResult<CreatorLowfanItem>, String> {
    let Some(dir) = resolve_assets_dir(root) else {
        return Ok(empty_page());
    };
    let all = load_lowfans(&dir)?;
    Ok(filter_and_paginate(
        &dir,
        &all,
        text,
        category,
        offset,
        limit,
        |item| &item.category,
        |item, needle| {
            item.title.to_lowercase().contains(needle)
                || item.account_name.to_lowercase().contains(needle)
                || item.category.to_lowercase().contains(needle)
        },
    ))
}

pub fn search_images(
    root: &Path,
    text: &str,
    category: Option<&str>,
    offset: usize,
    limit: usize,
) -> Result<PagedCreatorResult<CreatorImageItem>, String> {
    let Some(dir) = resolve_assets_dir(root) else {
        return Ok(empty_page());
    };
    let all = load_images(&dir)?;
    Ok(filter_and_paginate(
        &dir,
        &all,
        text,
        category,
        offset,
        limit,
        |item| &item.category,
        |item, needle| {
            item.title.to_lowercase().contains(needle)
                || item.excerpt.to_lowercase().contains(needle)
                || item.category.to_lowercase().contains(needle)
        },
    ))
}

pub fn list_hotspots(
    root: &Path,
    platform: Option<&str>,
    text: &str,
    offset: usize,
    limit: usize,
) -> Result<Value, String> {
    if let Ok(guard) = cache_mutex().lock() {
        if let Some(snap) = &guard.hotspots {
            if !snap.items.is_empty() && snap.updated_at.starts_with("实时") {
                let source_label = resolve_assets_dir(root)
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|| "http://127.0.0.1:6688".to_owned());
                let page = filter_and_paginate(
                    Path::new(&source_label),
                    &snap.items,
                    text,
                    platform,
                    offset,
                    limit,
                    |item| &item.platform,
                    |item, needle| {
                        item.title.to_lowercase().contains(needle)
                            || item.excerpt.to_lowercase().contains(needle)
                            || item.platform_zh.to_lowercase().contains(needle)
                    },
                );
                return Ok(json!({
                    "configured": true,
                    "sourceDir": source_label,
                    "updatedAt": snap.updated_at,
                    "platforms": snap.platforms,
                    "total": page.total,
                    "items": page.items,
                }));
            }
        }
    }
    let Some(dir) = resolve_assets_dir(root) else {
        return Ok(json!({
            "configured": false,
            "sourceDir": "",
            "updatedAt": "",
            "platforms": [],
            "total": 0,
            "items": [],
        }));
    };
    let snap = load_hotspots(&dir)?;
    let page = filter_and_paginate(
        &dir,
        &snap.items,
        text,
        platform,
        offset,
        limit,
        |item| &item.platform,
        |item, needle| {
            item.title.to_lowercase().contains(needle)
                || item.excerpt.to_lowercase().contains(needle)
                || item.platform_zh.to_lowercase().contains(needle)
        },
    );
    Ok(json!({
        "configured": true,
        "sourceDir": page.source_dir,
        "updatedAt": snap.updated_at,
        "platforms": snap.platforms,
        "total": page.total,
        "items": page.items,
    }))
}

const DAILYHOT_PLATFORMS: &[(&str, &str)] = &[
    ("weibo", "微博"),
    ("zhihu", "知乎"),
    ("douyin", "抖音"),
    ("toutiao", "今日头条"),
    ("baidu", "百度热搜"),
    ("bilibili", "B站热门"),
    ("sspai", "少数派"),
    ("thepaper", "澎湃热榜"),
];

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

fn format_hot_score(v: f64, idx: usize) -> String {
    if v >= 10000.0 {
        format!("热度 {:.1}万", v / 10000.0)
    } else if v > 0.0 {
        format!("热度 {}", v as u64)
    } else {
        format!("热榜 #{}", idx + 1)
    }
}

fn format_now_label() -> String {
    chrono::Local::now()
        .format("实时联网 %Y-%m-%d %H:%M:%S")
        .to_string()
}

fn try_dailyhot_server(base_trimmed: &str) -> (Vec<HotspotItem>, Vec<HotspotPlatform>, usize) {
    // 若无测试覆盖，先用极短 TCP 探测确认 6688 是否存在，避免逐平台串行等待连接拒绝。
    if let Some(host_port) = base_trimmed
        .strip_prefix("http://")
        .and_then(|s| s.split('/').next())
    {
        if let Ok(addrs) = std::net::ToSocketAddrs::to_socket_addrs(&host_port) {
            let reachable = addrs.into_iter().any(|addr| {
                std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(300))
                    .is_ok()
            });
            if !reachable {
                return (Vec::new(), Vec::new(), 0);
            }
        }
    }

    let mut live_items = Vec::new();
    let mut live_platforms = Vec::new();
    let mut ok_platforms = 0usize;

    for &(plat_id, plat_name) in DAILYHOT_PLATFORMS {
        let url = format!("{base_trimmed}/{plat_id}");
        let Ok(resp) = ureq::get(&url)
            .timeout(std::time::Duration::from_secs(2))
            .call()
        else {
            continue;
        };
        let Ok(body) = resp.into_json::<Value>() else {
            continue;
        };
        let Some(arr) = body.get("data").and_then(|v| v.as_array()) else {
            continue;
        };
        let mut count = 0u64;
        for (idx, row) in arr.iter().take(25).enumerate() {
            let title = row
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            if title.is_empty() {
                continue;
            }
            let hot = match row.get("hot") {
                Some(Value::Number(n)) => format_hot_score(n.as_f64().unwrap_or(0.0), idx),
                Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_owned(),
                _ => format!("热榜 #{}", idx + 1),
            };
            let item_url = row
                .get("url")
                .or_else(|| row.get("mobileUrl"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let excerpt = row
                .get("desc")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            count += 1;
            live_items.push(HotspotItem {
                id: format!("{plat_id}-{}", idx + 1),
                platform: plat_id.to_owned(),
                platform_zh: plat_name.to_owned(),
                title,
                url: item_url,
                hot,
                rank: (idx + 1) as u64,
                excerpt,
                total_score: 0.0,
            });
        }
        if count > 0 {
            ok_platforms += 1;
            live_platforms.push(HotspotPlatform {
                id: plat_id.to_owned(),
                name: plat_name.to_owned(),
                count,
            });
        }
    }
    (live_items, live_platforms, ok_platforms)
}

fn fetch_json_url(url: &str, referer: Option<&str>) -> Option<Value> {
    let mut req = ureq::get(url)
        .set("User-Agent", BROWSER_UA)
        .set("Accept", "application/json, text/plain, */*")
        .set("Accept-Language", "zh-CN,zh;q=0.9");
    if let Some(ref_url) = referer {
        req = req.set("Referer", ref_url);
    }
    let resp = req.timeout(std::time::Duration::from_secs(3)).call().ok()?;
    resp.into_json::<Value>().ok()
}

fn percent_encode_utf8(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else if b == b' ' {
            out.push_str("%20");
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn fetch_direct_platform(plat_id: &str) -> Vec<HotspotItem> {
    let mut items = Vec::new();
    match plat_id {
        "weibo" => {
            if let Some(v) = fetch_json_url(
                "https://weibo.com/ajax/statuses/hot_band",
                Some("https://weibo.com/"),
            ) {
                if let Some(arr) = v
                    .get("data")
                    .and_then(|d| d.get("band_list"))
                    .and_then(|l| l.as_array())
                {
                    for (idx, row) in arr.iter().take(25).enumerate() {
                        let word = row
                            .get("word")
                            .or_else(|| row.get("note"))
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        if word.is_empty() {
                            continue;
                        }
                        let num = row.get("num").and_then(|x| x.as_f64()).unwrap_or(0.0);
                        let cat = row
                            .get("category")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim();
                        let q = percent_encode_utf8(&word);
                        items.push(HotspotItem {
                            id: format!("weibo-{}", idx + 1),
                            platform: "weibo".to_owned(),
                            platform_zh: "微博".to_owned(),
                            title: word,
                            url: format!("https://s.weibo.com/weibo?q=%23{q}%23"),
                            hot: format_hot_score(num, idx),
                            rank: (idx + 1) as u64,
                            excerpt: if cat.is_empty() {
                                String::new()
                            } else {
                                format!("分类：{cat}")
                            },
                            total_score: num,
                        });
                    }
                }
            }
        }
        "baidu" => {
            if let Some(v) = fetch_json_url(
                "https://top.baidu.com/api/board?platform=wise&tab=realtime",
                Some("https://top.baidu.com/"),
            ) {
                if let Some(arr) = v
                    .get("data")
                    .and_then(|d| d.get("cards"))
                    .and_then(|c| c.get(0))
                    .and_then(|c| c.get("content"))
                    .and_then(|c| c.get(0))
                    .and_then(|c| c.get("content"))
                    .and_then(|c| c.as_array())
                {
                    for (idx, row) in arr.iter().take(25).enumerate() {
                        let title = row
                            .get("word")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        if title.is_empty() {
                            continue;
                        }
                        let score = row
                            .get("hotScore")
                            .and_then(|x| x.as_str())
                            .and_then(|s| s.parse::<f64>().ok())
                            .or_else(|| row.get("hotScore").and_then(|x| x.as_f64()))
                            .unwrap_or(0.0);
                        let excerpt = row
                            .get("desc")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        let url = row
                            .get("url")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        items.push(HotspotItem {
                            id: format!("baidu-{}", idx + 1),
                            platform: "baidu".to_owned(),
                            platform_zh: "百度热搜".to_owned(),
                            title,
                            url,
                            hot: format_hot_score(score, idx),
                            rank: (idx + 1) as u64,
                            excerpt,
                            total_score: score,
                        });
                    }
                }
            }
        }
        "toutiao" => {
            if let Some(v) = fetch_json_url(
                "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc",
                Some("https://www.toutiao.com/"),
            ) {
                if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                    for (idx, row) in arr.iter().take(25).enumerate() {
                        let title = row
                            .get("Title")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        if title.is_empty() {
                            continue;
                        }
                        let score = row
                            .get("HotValue")
                            .and_then(|x| x.as_str())
                            .and_then(|s| s.parse::<f64>().ok())
                            .or_else(|| row.get("HotValue").and_then(|x| x.as_f64()))
                            .unwrap_or(0.0);
                        let url = row
                            .get("Url")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        let label = row
                            .get("LabelDesc")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim();
                        items.push(HotspotItem {
                            id: format!("toutiao-{}", idx + 1),
                            platform: "toutiao".to_owned(),
                            platform_zh: "今日头条".to_owned(),
                            title,
                            url,
                            hot: format_hot_score(score, idx),
                            rank: (idx + 1) as u64,
                            excerpt: label.to_owned(),
                            total_score: score,
                        });
                    }
                }
            }
        }
        "zhihu" => {
            if let Some(v) = fetch_json_url(
                "https://api.zhihu.com/topstory/hot-lists/total?limit=25",
                Some("https://www.zhihu.com/hot"),
            ) {
                if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                    for (idx, row) in arr.iter().take(25).enumerate() {
                        let Some(target) = row.get("target") else {
                            continue;
                        };
                        let title = target
                            .get("title")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        if title.is_empty() {
                            continue;
                        }
                        let qid = target
                            .get("id")
                            .and_then(|x| x.as_u64())
                            .map(|n| n.to_string())
                            .unwrap_or_default();
                        let hot = row
                            .get("detail_text")
                            .and_then(|x| x.as_str())
                            .filter(|s| !s.trim().is_empty())
                            .map(|s| s.trim().to_owned())
                            .unwrap_or_else(|| format!("热榜 #{}", idx + 1));
                        let excerpt = target
                            .get("excerpt")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        items.push(HotspotItem {
                            id: format!("zhihu-{}", idx + 1),
                            platform: "zhihu".to_owned(),
                            platform_zh: "知乎".to_owned(),
                            title,
                            url: if qid.is_empty() {
                                "https://www.zhihu.com/hot".to_owned()
                            } else {
                                format!("https://www.zhihu.com/question/{qid}")
                            },
                            hot,
                            rank: (idx + 1) as u64,
                            excerpt,
                            total_score: 0.0,
                        });
                    }
                }
            }
        }
        "bilibili" => {
            if let Some(v) = fetch_json_url(
                "https://api.bilibili.com/x/web-interface/popular?ps=25&pn=1",
                Some("https://www.bilibili.com/"),
            ) {
                if let Some(arr) = v
                    .get("data")
                    .and_then(|d| d.get("list"))
                    .and_then(|l| l.as_array())
                {
                    for (idx, row) in arr.iter().take(25).enumerate() {
                        let title = row
                            .get("title")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        if title.is_empty() {
                            continue;
                        }
                        let bvid = row.get("bvid").and_then(|x| x.as_str()).unwrap_or("");
                        let views = row
                            .get("stat")
                            .and_then(|s| s.get("view"))
                            .and_then(|x| x.as_f64())
                            .unwrap_or(0.0);
                        let excerpt = row
                            .get("desc")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        items.push(HotspotItem {
                            id: format!("bilibili-{}", idx + 1),
                            platform: "bilibili".to_owned(),
                            platform_zh: "B站热门".to_owned(),
                            title,
                            url: if bvid.is_empty() {
                                "https://www.bilibili.com/v/popular/all".to_owned()
                            } else {
                                format!("https://www.bilibili.com/video/{bvid}")
                            },
                            hot: if views >= 10000.0 {
                                format!("播放 {:.1}万", views / 10000.0)
                            } else {
                                format!("热榜 #{}", idx + 1)
                            },
                            rank: (idx + 1) as u64,
                            excerpt,
                            total_score: views,
                        });
                    }
                }
            }
        }
        "sspai" => {
            if let Some(v) = fetch_json_url(
                "https://sspai.com/api/v1/article/tag/page/get?limit=20&offset=0&tag=%E7%83%AD%E9%97%A8%E6%96%87%E7%AB%A0&released=false",
                Some("https://sspai.com/"),
            ) {
                if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                    for (idx, row) in arr.iter().take(20).enumerate() {
                        let title = row
                            .get("title")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        if title.is_empty() {
                            continue;
                        }
                        let id_num = row.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
                        let likes = row.get("like_count").and_then(|x| x.as_u64()).unwrap_or(0);
                        let excerpt = row
                            .get("summary")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        items.push(HotspotItem {
                            id: format!("sspai-{}", idx + 1),
                            platform: "sspai".to_owned(),
                            platform_zh: "少数派".to_owned(),
                            title,
                            url: format!("https://sspai.com/post/{id_num}"),
                            hot: if likes > 0 {
                                format!("点赞 {likes}")
                            } else {
                                format!("推荐 #{}", idx + 1)
                            },
                            rank: (idx + 1) as u64,
                            excerpt,
                            total_score: likes as f64,
                        });
                    }
                }
            }
        }
        "thepaper" => {
            if let Some(v) = fetch_json_url(
                "https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar",
                Some("https://www.thepaper.cn/"),
            ) {
                if let Some(arr) = v
                    .get("data")
                    .and_then(|d| d.get("hotNews"))
                    .and_then(|h| h.as_array())
                {
                    for (idx, row) in arr.iter().take(20).enumerate() {
                        let title = row
                            .get("name")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim()
                            .to_owned();
                        if title.is_empty() {
                            continue;
                        }
                        let cont_id = row
                            .get("contId")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim();
                        let pub_time = row
                            .get("pubTime")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim();
                        let praise = row
                            .get("praiseTimes")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .trim();
                        items.push(HotspotItem {
                            id: format!("thepaper-{}", idx + 1),
                            platform: "thepaper".to_owned(),
                            platform_zh: "澎湃热榜".to_owned(),
                            title,
                            url: if cont_id.is_empty() {
                                "https://www.thepaper.cn/".to_owned()
                            } else {
                                format!("https://www.thepaper.cn/newsDetail_forward_{cont_id}")
                            },
                            hot: if !praise.is_empty() {
                                format!("赞 {praise}")
                            } else if !pub_time.is_empty() {
                                pub_time.to_owned()
                            } else {
                                format!("热榜 #{}", idx + 1)
                            },
                            rank: (idx + 1) as u64,
                            excerpt: if pub_time.is_empty() {
                                String::new()
                            } else {
                                format!("发布于 {pub_time}")
                            },
                            total_score: praise.parse::<f64>().unwrap_or(0.0),
                        });
                    }
                }
            }
        }
        _ => {}
    }
    items
}

fn fetch_direct_live_hotspots() -> (Vec<HotspotItem>, Vec<HotspotPlatform>, usize) {
    let direct_platforms: &[(&str, &str)] = &[
        ("baidu", "百度热搜"),
        ("weibo", "微博"),
        ("zhihu", "知乎"),
        ("toutiao", "今日头条"),
        ("bilibili", "B站热门"),
        ("thepaper", "澎湃热榜"),
        ("sspai", "少数派"),
    ];
    let per_platform: Vec<(&str, &str, Vec<HotspotItem>)> = std::thread::scope(|scope| {
        let handles: Vec<_> = direct_platforms
            .iter()
            .map(|&(id, name)| scope.spawn(move || (id, name, fetch_direct_platform(id))))
            .collect();
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    });

    let mut all_items = Vec::new();
    let mut platforms = Vec::new();
    let mut ok_platforms = 0usize;
    for (id, name, list) in per_platform {
        let count = list.len() as u64;
        if count > 0 {
            ok_platforms += 1;
            platforms.push(HotspotPlatform {
                id: id.to_owned(),
                name: name.to_owned(),
                count,
            });
            all_items.extend(list);
        }
    }
    (all_items, platforms, ok_platforms)
}

pub fn refresh_hotspots(root: &Path, base_url_override: Option<&str>) -> Value {
    let explicit_override = base_url_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let base = explicit_override
        .clone()
        .or_else(|| std::env::var("YUNCAI_DAILYHOT_URL").ok())
        .unwrap_or_else(|| "http://127.0.0.1:6688".to_owned());
    let base_trimmed = base.trim_end_matches('/');

    let (mut live_items, mut live_platforms, mut ok_platforms) = try_dailyhot_server(base_trimmed);
    let mut source_label = base_trimmed.to_owned();

    // 当传入明确测试地址（如离线单测 http://127.0.0.1:1）时不绕过直连，默认刷新则自动直连公开热点 API。
    if live_items.is_empty() && explicit_override.is_none() {
        let (direct_items, direct_platforms, direct_ok) = fetch_direct_live_hotspots();
        if !direct_items.is_empty() {
            live_items = direct_items;
            live_platforms = direct_platforms;
            ok_platforms = direct_ok;
            source_label = "全网公开榜单直连".to_owned();
        }
    }

    if live_items.is_empty() {
        let fallback_total = resolve_assets_dir(root)
            .and_then(|d| load_hotspots(&d).ok())
            .map(|s| s.items.len())
            .unwrap_or(0);
        return json!({
            "liveOk": false,
            "refreshedPlatforms": 0,
            "total": fallback_total,
            "source": "snapshot",
            "message": format!("未检测到 {base_trimmed} 或公网实时热点连接，当前展示本地离线快照。"),
        });
    }

    let total = live_items.len();
    let updated_at = format_now_label();
    let snap = Arc::new(HotspotSnapshot {
        items: live_items,
        platforms: live_platforms,
        updated_at: updated_at.clone(),
    });
    if let Ok(mut guard) = cache_mutex().lock() {
        guard.hotspots = Some(Arc::clone(&snap));
    }

    json!({
        "liveOk": true,
        "refreshedPlatforms": ok_platforms,
        "total": total,
        "updatedAt": updated_at,
        "source": source_label,
        "message": format!("已联网拉取 {ok_platforms} 个平台共 {total} 条实时热点（{updated_at}）。"),
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSearchItem {
    pub id: String,
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub source: String,
}

fn decode_html_entities(input: &str) -> String {
    let pre = input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&ensp;", " ")
        .replace("&emsp;", " ")
        .replace("&thinsp;", " ")
        .replace("&middot;", " · ")
        .replace("&#0183;", " · ")
        .replace("&#183;", " · ")
        .replace("&mdash;", "—")
        .replace("&ndash;", "-");
    let mut out = String::with_capacity(pre.len());
    let mut rest = pre.as_str();
    while let Some(pos) = rest.find("&#") {
        out.push_str(&rest[..pos]);
        let after = &rest[pos + 2..];
        if let Some(semi) = after.find(';') {
            let code = &after[..semi];
            if code.len() <= 8 {
                let parsed =
                    if let Some(hex) = code.strip_prefix('x').or_else(|| code.strip_prefix('X')) {
                        u32::from_str_radix(hex, 16).ok()
                    } else {
                        code.parse::<u32>().ok()
                    };
                if let Some(ch) = parsed.and_then(char::from_u32) {
                    out.push(ch);
                    rest = &after[semi + 1..];
                    continue;
                }
            }
        }
        out.push_str("&#");
        rest = after;
    }
    out.push_str(rest);
    out
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    decode_html_entities(&out)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn extract_between<'a>(haystack: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let s_idx = haystack.find(start)? + start.len();
    let rest = &haystack[s_idx..];
    let e_idx = rest.find(end)?;
    Some(&rest[..e_idx])
}

pub fn parse_bing_search_html(html: &str) -> Vec<WebSearchItem> {
    let mut results = Vec::new();
    for (idx, chunk) in html
        .split("<li class=\"b_algo\"")
        .skip(1)
        .take(12)
        .enumerate()
    {
        let block = chunk.split("</li>").next().unwrap_or(chunk);
        let Some(h2_inner) = extract_between(block, "<h2>", "</h2>") else {
            continue;
        };
        let Some(raw_href) = extract_between(h2_inner, "href=\"", "\"") else {
            continue;
        };
        let Some(a_close) = h2_inner.find('>') else {
            continue;
        };
        let raw_title = h2_inner[a_close + 1..].trim_end_matches("</a>");
        let title = strip_html_tags(raw_title);
        if title.is_empty() || !raw_href.starts_with("http") {
            continue;
        }
        let raw_snippet = extract_between(block, "<p", "</p>")
            .and_then(|s| s.find('>').map(|p| &s[p + 1..]))
            .unwrap_or("");
        let snippet = strip_html_tags(raw_snippet);
        let source = raw_href
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .split('/')
            .next()
            .unwrap_or("web")
            .to_owned();
        results.push(WebSearchItem {
            id: format!("web-{}", idx + 1),
            title,
            url: raw_href.replace("&amp;", "&"),
            snippet,
            source,
        });
    }
    results
}

fn extract_json_str_field(chunk: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\":\"");
    let start = chunk.find(&needle)? + needle.len();
    let rest = &chunk[start..];
    let mut escaped = false;
    let mut end_idx = None;
    for (idx, ch) in rest.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '"' {
            end_idx = Some(idx);
            break;
        }
    }
    let raw_inner = &rest[..end_idx?];
    let quoted = format!("\"{raw_inner}\"");
    serde_json::from_str::<String>(&quoted).ok()
}

pub fn parse_toutiao_search_html(html: &str) -> Vec<WebSearchItem> {
    let mut results = Vec::new();
    let mut seen_titles = std::collections::HashSet::new();
    for part in html.split("\"article_url\":\"http").skip(1) {
        let block_prefix_start = part.len().min(900);
        let chunk = &part[..block_prefix_start];
        let Some(url_tail) = chunk.split('"').next() else {
            continue;
        };
        let url = format!("http{url_tail}");
        if !url.contains("toutiao.com") && !url.starts_with("http") {
            continue;
        }
        // 在 article_url 前后 2500 字节窗口内查找 title / abstract / media_name
        let pos_in_html = (part.as_ptr() as usize).saturating_sub(html.as_ptr() as usize);
        let win_start = html.floor_char_boundary(pos_in_html.saturating_sub(2500));
        let win_end = html.ceil_char_boundary((pos_in_html + 2500).min(html.len()));
        let window = &html[win_start..win_end];

        let Some(raw_title) = extract_json_str_field(window, "title") else {
            continue;
        };
        let title = strip_html_tags(&raw_title);
        if title.chars().count() < 5 || !seen_titles.insert(title.clone()) {
            continue;
        }
        let snippet = extract_json_str_field(window, "abstract")
            .or_else(|| extract_json_str_field(window, "summary"))
            .map(|s| strip_html_tags(&s))
            .unwrap_or_default();
        let source = extract_json_str_field(window, "media_name")
            .or_else(|| extract_json_str_field(window, "source"))
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "头条资讯".to_owned());

        results.push(WebSearchItem {
            id: format!("web-{}", results.len() + 1),
            title,
            url,
            snippet,
            source,
        });
        if results.len() >= 10 {
            break;
        }
    }
    results
}

fn parse_360_search_html(html: &str) -> Vec<WebSearchItem> {
    let mut results = Vec::new();
    let mut seen_titles = std::collections::HashSet::new();
    for part in html.split("res-title").skip(1).take(10) {
        let block = part.split("</li>").next().unwrap_or(part);
        let Some(h3_inner) = block.split("</h3>").next() else {
            continue;
        };
        let Some(raw_href) = extract_between(h3_inner, "href=\"", "\"") else {
            continue;
        };
        let url = raw_href.replace("&amp;", "&");
        if !url.starts_with("http") {
            continue;
        }
        let raw_title = h3_inner
            .split("</a>")
            .next()
            .and_then(|s| s.rsplit('>').next())
            .unwrap_or("");
        let title = strip_html_tags(raw_title);
        if title.chars().count() < 6 || !seen_titles.insert(title.clone()) {
            continue;
        }
        let raw_snip = extract_between(block, "res-desc", "</p>")
            .or_else(|| extract_between(block, "<p", "</p>"))
            .and_then(|s| s.find('>').map(|idx| &s[idx + 1..]))
            .unwrap_or("");
        let snippet = strip_html_tags(raw_snip);
        let source = url
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .split('/')
            .next()
            .unwrap_or("360搜索")
            .to_owned();
        results.push(WebSearchItem {
            id: format!("web360-{}", results.len() + 1),
            title,
            url,
            snippet,
            source,
        });
    }
    results
}

fn fetch_article_excerpt(url: &str) -> String {
    if url.contains("toutiao.com") || url.contains("so.com/link") {
        return String::new();
    }
    let Ok(resp) = ureq::get(url)
        .set("User-Agent", BROWSER_UA)
        .set("Accept-Language", "zh-CN,zh;q=0.9")
        .timeout(std::time::Duration::from_secs(4))
        .call()
    else {
        return String::new();
    };
    let Ok(html) = resp.into_string() else {
        return String::new();
    };
    let mut paras = Vec::new();
    let mut total_chars = 0usize;
    for chunk in html.split("<p").skip(1) {
        let Some(gt) = chunk.find('>') else {
            continue;
        };
        let Some(end) = chunk[gt + 1..].find("</p>") else {
            continue;
        };
        let text = strip_html_tags(&chunk[gt + 1..gt + 1 + end]);
        let trimmed = text.trim();
        let len = trimmed.chars().count();
        if len < 22
            || trimmed.contains("Copyright")
            || trimmed.contains("备案")
            || trimmed.contains("责任编辑")
        {
            continue;
        }
        paras.push(trimmed.to_owned());
        total_chars += len;
        if paras.len() >= 4 || total_chars >= 480 {
            break;
        }
    }
    paras.join(" ")
}

fn is_forbidden_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                // CGNAT 100.64.0.0/10
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64)
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_forbidden_ip(std::net::IpAddr::V4(mapped));
            }
            let seg0 = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // ULA fc00::/7
                || (seg0 & 0xfe00) == 0xfc00
                // Link-local fe80::/10
                || (seg0 & 0xffc0) == 0xfe80
        }
    }
}

pub fn validate_public_article_url(raw_url: &str) -> Result<(String, u16), String> {
    let clean = raw_url.trim();
    if clean.is_empty() {
        return Err("请输入以 https:// 或 http:// 开头的公众号或文章链接。".to_string());
    }
    let (scheme, rest) = if let Some(r) = clean.strip_prefix("https://") {
        ("https", r)
    } else if let Some(r) = clean.strip_prefix("http://") {
        ("http", r)
    } else {
        return Err(
            "仅支持 https:// 或 http:// 公开网页链接（禁止 file:// 或本地协议）。".to_string(),
        );
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("链接格式无效：缺少域名或包含不允许的认证信息。".to_string());
    }
    let (host, port) = if authority.starts_with('[') {
        let Some(close_idx) = authority.find(']') else {
            return Err("IPv6 地址格式无效。".to_string());
        };
        let h = &authority[1..close_idx];
        let port = authority[close_idx + 1..]
            .strip_prefix(':')
            .and_then(|p| p.parse::<u16>().ok())
            .unwrap_or(if scheme == "https" { 443 } else { 80 });
        (h.to_ascii_lowercase(), port)
    } else if let Some((h, p)) = authority.rsplit_once(':') {
        let port = p
            .parse::<u16>()
            .map_err(|_| "链接端口号无效。".to_string())?;
        (h.to_ascii_lowercase(), port)
    } else {
        (
            authority.to_ascii_lowercase(),
            if scheme == "https" { 443 } else { 80 },
        )
    };
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host == "metadata.google.internal"
    {
        return Err(
            "禁止访问本机或内网地址，请使用公开文章 URL 或直接粘贴 HTML 源码。".to_string(),
        );
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        if is_forbidden_ip(ip) {
            return Err("禁止访问私网、回环或云元数据 IP 地址。".to_string());
        }
    }
    Ok((host, port))
}

pub fn fetch_article_html(url: &str) -> Result<String, String> {
    let clean = url.trim();
    let (host, port) = validate_public_article_url(clean)?;
    use std::net::ToSocketAddrs;
    let resolved: Vec<std::net::SocketAddr> = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|e| {
            format!(
                "无法解析文章域名（{}），请检查网络或直接粘贴文章 HTML 源码。",
                e
            )
        })?
        .collect();
    if resolved.is_empty() || resolved.iter().any(|addr| is_forbidden_ip(addr.ip())) {
        return Err("目标域名解析到了本地或内网地址，已拦截该请求。".to_string());
    }
    let resp = ureq::get(clean)
        .set("User-Agent", BROWSER_UA)
        .set("Accept", "text/html,application/xhtml+xml,*/*;q=0.8")
        .set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.7")
        .timeout(std::time::Duration::from_secs(8))
        .call()
        .map_err(|e| format!("抓取文章页面失败（{}），如遇公众号反爬校验，请在浏览器打开文章并复制页面 HTML 源码直接导入。", e))?;
    use std::io::Read;
    const MAX_BYTES: u64 = 2 * 1024 * 1024;
    let mut buf = Vec::new();
    resp.into_reader()
        .take(MAX_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取文章页面内容失败：{}", e))?;
    if buf.len() as u64 > MAX_BYTES {
        buf.truncate(MAX_BYTES as usize);
    }
    let html = String::from_utf8_lossy(&buf).to_string();
    if html.trim().is_empty() {
        return Err("页面返回内容为空，请直接粘贴文章 HTML 源码进行皮肤学习。".to_string());
    }
    Ok(html)
}

fn is_entertainment_noise(query: &str, item: &WebSearchItem) -> bool {
    let q = query.trim();
    if ["剧情", "大结局", "剧透", "主演", "热播", "短剧", "小说"]
        .iter()
        .any(|kw| q.contains(kw))
    {
        return false;
    }
    let text = format!("{} {}", item.title, item.snippet);
    [
        "大结局",
        "剧情介绍",
        "全集免费",
        "小说阅读",
        "主角是",
        "第1集",
        "霸榜前三全",
    ]
    .iter()
    .any(|noise| text.contains(noise))
}

pub fn web_search_creator(query: &str) -> Value {
    let clean = query.trim();
    if clean.is_empty() {
        return json!({
            "ok": false,
            "query": "",
            "source": "",
            "fetchedAt": "",
            "items": [],
            "message": "请输入搜索关键词。",
        });
    }
    let encoded = percent_encode_utf8(clean);
    let mut merged: Vec<WebSearchItem> = Vec::new();
    let mut seen_titles = std::collections::HashSet::new();
    let mut source_labels = Vec::new();

    let toutiao_url = format!(
        "https://so.toutiao.com/search?keyword={encoded}&pd=information&source=input&dvpf=pc"
    );
    if let Ok(resp) = ureq::get(&toutiao_url)
        .set("User-Agent", BROWSER_UA)
        .set("Accept-Language", "zh-CN,zh;q=0.9")
        .timeout(std::time::Duration::from_secs(4))
        .call()
    {
        if let Ok(html) = resp.into_string() {
            let items = parse_toutiao_search_html(&html);
            if !items.is_empty() {
                source_labels.push("头条资讯");
                for it in items {
                    if !is_entertainment_noise(clean, &it) && seen_titles.insert(it.title.clone()) {
                        merged.push(it);
                    }
                }
            }
        }
    }

    // 补充 360 搜索并尝试对前 2 篇静态新闻页深抓正文摘要，提升事实密度
    let so360_url = format!("https://www.so.com/s?q={encoded}");
    if let Ok(resp) = ureq::get(&so360_url)
        .set("User-Agent", BROWSER_UA)
        .set("Accept-Language", "zh-CN,zh;q=0.9")
        .timeout(std::time::Duration::from_secs(4))
        .call()
    {
        if let Ok(html) = resp.into_string() {
            let mut extra = parse_360_search_html(&html);
            if !extra.is_empty() {
                source_labels.push("全网新闻正文深抓");
                let mut attempted_excerpts = 0usize;
                for it in &mut extra {
                    if attempted_excerpts < 2 {
                        attempted_excerpts += 1;
                        let excerpt = fetch_article_excerpt(&it.url);
                        if excerpt.chars().count() >= 60 {
                            it.snippet = if it.snippet.is_empty() {
                                excerpt
                            } else {
                                format!("{} | 正文摘录：{}", it.snippet, excerpt)
                            };
                        }
                    }
                    if !is_entertainment_noise(clean, it)
                        && seen_titles.insert(it.title.clone())
                        && merged.len() < 10
                    {
                        merged.push(it.clone());
                    }
                }
            }
        }
    }

    if !merged.is_empty() {
        for (idx, it) in merged.iter_mut().enumerate() {
            it.id = format!("web-{}", idx + 1);
        }
        let count = merged.len();
        let src_label = if source_labels.is_empty() {
            "全网检索".to_owned()
        } else {
            source_labels.join(" + ")
        };
        return json!({
            "ok": true,
            "query": clean,
            "source": src_label,
            "fetchedAt": format_now_label(),
            "items": merged,
            "message": format!("已联网检索并深抓正文「{clean}」，返回 {count} 条参考事实。"),
        });
    }

    let url = format!("https://cn.bing.com/search?q={encoded}");
    let Ok(resp) = ureq::get(&url)
        .set("User-Agent", BROWSER_UA)
        .set("Accept-Language", "zh-CN,zh;q=0.9")
        .timeout(std::time::Duration::from_secs(6))
        .call()
    else {
        return json!({
            "ok": false,
            "query": clean,
            "source": "bing-cn",
            "fetchedAt": format_now_label(),
            "items": [],
            "message": "联网搜索请求超时或网络不可达，请稍后重试。",
        });
    };
    let Ok(html) = resp.into_string() else {
        return json!({
            "ok": false,
            "query": clean,
            "source": "bing-cn",
            "fetchedAt": format_now_label(),
            "items": [],
            "message": "读取联网搜索响应失败。",
        });
    };
    let items = parse_bing_search_html(&html);
    let count = items.len();
    json!({
        "ok": count > 0,
        "query": clean,
        "source": "Bing 实时检索",
        "fetchedAt": format_now_label(),
        "items": items,
        "message": if count > 0 {
            format!("已联网检索「{clean}」，返回 {count} 条最新全网结果。")
        } else {
            format!("未从实时搜索页提取到「{clean}」结果，请换关键词重试。")
        },
    })
}

// ── 高仁去 AI 味引擎 ────────────────────────────────────────────────────

const GAOREN_REPLACEMENTS: &[(&str, &str)] = &[
    ("说白了", "也就是"),
    ("说穿了", "直接看"),
    ("先说结论", ""),
    ("其实", ""),
    ("赋能", "帮助"),
    ("抓手", "切入点"),
    ("闭环", "完整流程"),
    ("底层逻辑", "核心原因"),
    ("颗粒度", "具体细节"),
    ("对齐", "保持一致"),
    ("全链路", "全流程"),
    ("本质上", "实际上"),
    ("归根结底", "说到底"),
    ("换句话说", "也就是说"),
    ("核心是", "重点是"),
    ("关键在于", "重点在"),
    ("这意味着", "所以"),
    ("效果不错", "有成效"),
    ("后面会好", "后续会改善"),
    ("大幅提升", "明显增加"),
];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GaorenAuditItem {
    pub rule_id: String,
    pub kind: String,
    pub snippet: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GaorenDeaiResult {
    pub content: String,
    pub changed: bool,
    pub used_ai: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ai_error: Option<String>,
    pub replaced_terms: Vec<String>,
    pub audit_candidates: Vec<GaorenAuditItem>,
    pub summary: String,
}

fn take_sentence_fragment(text: &str, start_byte: usize, max_chars: usize) -> String {
    let slice = &text[start_byte..];
    let mut out = String::new();
    for ch in slice.chars().take(max_chars) {
        if matches!(ch, '。' | '！' | '？' | '\n') {
            break;
        }
        out.push(ch);
    }
    out.trim().to_owned()
}

pub fn scan_gaoren_audit(text: &str) -> Vec<GaorenAuditItem> {
    let mut items = Vec::new();
    for prefix in [
        "我亲测",
        "我实测",
        "我试用",
        "我测试",
        "我用过",
        "我赚了",
        "我成交了",
    ] {
        for (idx, _) in text.match_indices(prefix) {
            items.push(GaorenAuditItem {
                rule_id: "GR04".to_owned(),
                kind: "经历归属待核".to_owned(),
                snippet: take_sentence_fragment(text, idx, 45),
            });
        }
    }
    for term in ["保证", "稳赚", "百分之百", "100%", "100％"] {
        for (idx, _) in text.match_indices(term) {
            items.push(GaorenAuditItem {
                rule_id: "GR06".to_owned(),
                kind: "结果承诺待核".to_owned(),
                snippet: take_sentence_fragment(text, idx, 45),
            });
        }
    }
    for term in ["一句话总结", "先说结论", "说白了", "核心是"] {
        for (idx, _) in text.match_indices(term) {
            items.push(GaorenAuditItem {
                rule_id: "GR15".to_owned(),
                kind: "提示性表达待复核".to_owned(),
                snippet: take_sentence_fragment(text, idx, 45),
            });
        }
    }
    for (idx, _) in text.match_indices("不是") {
        let frag = take_sentence_fragment(text, idx, 60);
        if frag.contains("而是") {
            items.push(GaorenAuditItem {
                rule_id: "GR15".to_owned(),
                kind: "对立句式待复核".to_owned(),
                snippet: frag,
            });
        }
    }
    items.truncate(12);
    items
}

pub fn post_process_clean_gaoren(input: &str) -> (String, Vec<String>) {
    let mut out = input.trim().to_owned();
    let mut replaced = Vec::new();
    for &(word, repl) in GAOREN_REPLACEMENTS {
        if out.contains(word) {
            out = out.replace(word, repl);
            replaced.push(word.to_owned());
        }
    }
    while out.contains("——") {
        out = out.replace("——", "，");
    }
    out = out.replace('—', "，");
    while out.contains("！！") || out.contains("!!") || out.contains("!！") || out.contains("！!")
    {
        out = out
            .replace("！！", "！")
            .replace("!!", "！")
            .replace("!！", "！")
            .replace("！!", "！");
    }
    // 清理替换掉空字符串后留下的多余前导逗号或连续逗号
    while out.contains("，，") {
        out = out.replace("，，", "，");
    }
    out = out.replace("，。", "。");
    // 规范连续空行
    let mut normalized_lines = Vec::new();
    let mut blank_run = 0usize;
    for line in out.lines() {
        let trimmed_end = line.trim_end();
        if trimmed_end.trim().is_empty() {
            blank_run += 1;
            if blank_run <= 1 {
                normalized_lines.push(String::new());
            }
        } else {
            blank_run = 0;
            normalized_lines.push(trimmed_end.to_owned());
        }
    }
    (normalized_lines.join("\n").trim().to_owned(), replaced)
}

fn build_gaoren_prompt(content: &str) -> String {
    format!(
        "你是一位极具穿透力与实战商业经验的自媒体主笔。请对以下原文执行【高仁风格去AI味改写与语言净化】：\n\n\
         【三大铁律】\n\
         1. 禁用黑话与路标套话：说白了、说穿了、先说结论、其实、赋能、抓手、闭环、底层逻辑、颗粒度、对齐、全链路、本质上、归根结底、换句话说、核心是、关键在于、这意味着、效果不错、后面会好、大幅提升。\n\
         2. 斩断做作翻案腔：避免“不是……而是……”“你以为……其实……”等套路，直接正面给判断再给依据。\n\
         3. 信息守恒：原文事实、数据、数字、人名、链接和核心论点 100% 保留，绝不编造经历或数字。\n\
         【语感约束】短句干脆，避免机械破折号（——）与连续感叹号，保留原有小标题层级。只输出改写后正文，不要任何前言或总结。\n\n\
         原文：\n{content}"
    )
}

pub fn gaoren_deai_clean(
    root: &Path,
    content: &str,
    use_model: bool,
    model: Option<&str>,
) -> GaorenDeaiResult {
    let original = content.trim();
    if original.is_empty() {
        return GaorenDeaiResult {
            content: String::new(),
            changed: false,
            used_ai: false,
            ai_error: None,
            replaced_terms: Vec::new(),
            audit_candidates: Vec::new(),
            summary: "原文为空，未执行改写。".to_owned(),
        };
    }

    let mut working = original.to_owned();
    let mut used_ai = false;
    let mut ai_error = None;

    if use_model {
        let messages = vec![ChatMessageInput {
            role: "user".to_owned(),
            content: build_gaoren_prompt(original),
        }];
        match chat_complete_v2_blocking(root, &messages, None, model, Some(4096), Some(0.5)) {
            Ok(resp) if resp.content.trim().chars().count() > 10 => {
                working = resp.content.trim().to_owned();
                used_ai = true;
            }
            Ok(_) => {
                ai_error = Some("模型返回内容过短，已回退到高仁规则确定性净化。".to_owned());
            }
            Err(err) => {
                ai_error = Some(format!("模型改写失败（已回退到确定性净化）：{err}"));
            }
        }
    }

    let (cleaned, replaced_terms) = post_process_clean_gaoren(&working);
    let audit_candidates = scan_gaoren_audit(&cleaned);
    let changed = cleaned != original;
    let summary = if used_ai {
        format!(
            "已完成模型深度改写 + 高仁规则净化（替换 {} 处套话，标记 {} 项待作者复核）。",
            replaced_terms.len(),
            audit_candidates.len()
        )
    } else {
        format!(
            "已完成高仁规则确定性净化（替换 {} 处套话，标记 {} 项待作者复核）。",
            replaced_terms.len(),
            audit_candidates.len()
        )
    };

    GaorenDeaiResult {
        content: cleaned,
        changed,
        used_ai,
        ai_error,
        replaced_terms,
        audit_candidates,
        summary,
    }
}

// ── 公众号共创文章持久化与导出 ──────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WechatOutlineNode {
    pub id: String,
    pub title: String,
    pub points: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WechatArticleRevision {
    pub id: String,
    pub label: String,
    pub draft: String,
    pub word_count: usize,
    pub created_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WechatArticleRecord {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub category: String,
    pub track: String,
    /// "topic" | "lowfan" | "hotspot" | "manual"
    pub source_kind: String,
    pub source_ref: String,
    pub source_title: String,
    /// 1: 出选题 | 2: 调大纲 | 3: 写正文/去AI味
    pub step: u8,
    pub candidate_titles: Vec<String>,
    pub outline: Vec<WechatOutlineNode>,
    pub draft: String,
    pub word_count: usize,
    pub deai_applied: bool,
    pub deai_summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub revisions: Vec<WechatArticleRevision>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct WechatArticleStore {
    articles: Vec<WechatArticleRecord>,
}

fn articles_path(root: &Path) -> PathBuf {
    saios_dir(root).join("wechat-articles.json")
}

fn load_legacy_creations(root: &Path) -> Vec<WechatArticleRecord> {
    let Some(dir) = resolve_assets_dir(root) else {
        return Vec::new();
    };
    let creations_path = dir.join("creations.json");
    let Ok(raw) = std::fs::read_to_string(&creations_path) else {
        return Vec::new();
    };
    let Ok(arr) = serde_json::from_str::<Vec<Value>>(&raw) else {
        return Vec::new();
    };
    let mut records = Vec::new();
    for item in arr {
        let kind = item.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        if !kind.is_empty() && kind != "article" {
            continue;
        }
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let draft = item
            .get("content")
            .or_else(|| item.get("body"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        if title.is_empty() && draft.is_empty() {
            continue;
        }
        let id = item
            .get("id")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| new_id("wxart"));
        let created_at = item
            .get("created_at")
            .and_then(|v| v.as_u64())
            .unwrap_or_else(now_secs);
        let word_count = draft.chars().filter(|c| !c.is_whitespace()).count();
        let track = item
            .get("kind_label")
            .and_then(|v| v.as_str())
            .unwrap_or("历史共创导入")
            .trim()
            .to_owned();
        records.push(WechatArticleRecord {
            id,
            title: if title.is_empty() {
                "未命名公众号文稿".to_owned()
            } else {
                title.clone()
            },
            subtitle: String::new(),
            category: "公众号长文".to_owned(),
            track,
            source_kind: "manual".to_owned(),
            source_ref: "creations.json".to_owned(),
            source_title: title,
            step: 3,
            candidate_titles: Vec::new(),
            outline: Vec::new(),
            draft: draft.clone(),
            word_count,
            deai_applied: true,
            deai_summary: "已从自媒体工作台历史创作自动导入".to_owned(),
            project_id: None,
            revisions: vec![WechatArticleRevision {
                id: new_id("wxrev"),
                label: "工作台历史导入".to_owned(),
                draft,
                word_count,
                created_at,
            }],
            created_at,
            updated_at: created_at,
        });
    }
    records
}

fn load_articles(root: &Path) -> WechatArticleStore {
    let path = articles_path(root);
    if !path.exists() {
        let seeded = load_legacy_creations(root);
        if !seeded.is_empty() {
            let store = WechatArticleStore { articles: seeded };
            let _ = save_articles(root, &store);
            return store;
        }
        return WechatArticleStore::default();
    }
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return WechatArticleStore::default();
    };
    serde_json::from_str::<WechatArticleStore>(&raw).unwrap_or_default()
}

fn save_articles(root: &Path, store: &WechatArticleStore) -> Result<(), String> {
    let p = articles_path(root);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let text = serde_json::to_string_pretty(store)
        .map_err(|e| format!("序列化公众号共创工程失败：{e}"))?;
    crate::write_text_atomic(&p, &text).map_err(|e| format!("写入公众号共创工程失败：{e}"))
}

pub fn wechat_article_list(root: &Path) -> Value {
    let _guard = store_mutex().lock();
    let mut store = load_articles(root);
    store
        .articles
        .sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    json!({ "articles": store.articles })
}

pub fn wechat_article_save(
    root: &Path,
    mut record: WechatArticleRecord,
    revision_label: Option<&str>,
) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let mut store = load_articles(root);
    let now = now_secs();
    if record.id.trim().is_empty() {
        record.id = new_id("wxart");
    }
    if record.created_at == 0 {
        record.created_at = now;
    }
    record.updated_at = now;
    record.word_count = record.draft.chars().filter(|c| !c.is_whitespace()).count();
    if record.step == 0 {
        record.step = 1;
    }

    if let Some(existing) = store.articles.iter().find(|a| a.id == record.id) {
        if record.revisions.is_empty() {
            record.revisions = existing.revisions.clone();
        }
    }

    if let Some(label) = revision_label.map(str::trim).filter(|s| !s.is_empty()) {
        if !record.draft.trim().is_empty() {
            let duplicate = record
                .revisions
                .first()
                .map(|r| r.draft == record.draft)
                .unwrap_or(false);
            if !duplicate {
                record.revisions.insert(
                    0,
                    WechatArticleRevision {
                        id: new_id("wxrev"),
                        label: label.to_owned(),
                        draft: record.draft.clone(),
                        word_count: record.word_count,
                        created_at: now,
                    },
                );
                record.revisions.truncate(MAX_REVISIONS_PER_ARTICLE);
            }
        }
    }

    if let Some(pos) = store.articles.iter().position(|a| a.id == record.id) {
        store.articles[pos] = record.clone();
    } else {
        store.articles.insert(0, record.clone());
    }
    store
        .articles
        .sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    store.articles.truncate(MAX_ARTICLES);
    save_articles(root, &store)?;
    Ok(json!({ "article": record, "articles": store.articles }))
}

pub fn wechat_article_delete(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let mut store = load_articles(root);
    let before = store.articles.len();
    store.articles.retain(|a| a.id != id);
    if store.articles.len() == before {
        return Err(format!("未找到公众号文稿：{id}"));
    }
    save_articles(root, &store)?;
    Ok(json!({ "deleted": id, "articles": store.articles }))
}

fn sanitize_slug(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric()
                || c == '-'
                || c == '_'
                || ('\u{4e00}'..='\u{9fff}').contains(&c)
            {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        "wechat-article".to_owned()
    } else {
        trimmed.chars().take(48).collect()
    }
}

pub fn export_wechat_markdown(
    root: &Path,
    title: &str,
    summary: &str,
    body_markdown: &str,
) -> Result<Value, String> {
    let clean_title = title.trim();
    if clean_title.is_empty() || body_markdown.trim().is_empty() {
        return Err("标题与正文均不能为空，无法导出 Markdown。".to_owned());
    }
    let dir = saios_dir(root).join("wechat-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
    let filename = format!("{}-{}.md", sanitize_slug(clean_title), now_secs());
    let out_path = dir.join(filename);
    let safe_title = clean_title.replace('"', "'");
    let safe_summary = summary.trim().replace('"', "'");
    let full = format!(
        "---\ntitle: \"{safe_title}\"\ndescription: \"{safe_summary}\"\n---\n\n# {clean_title}\n\n{}\n",
        body_markdown.trim()
    );
    crate::write_text_atomic(&out_path, &full).map_err(|e| format!("导出 Markdown 失败：{e}"))?;
    Ok(json!({
        "filePath": out_path.display().to_string(),
        "title": clean_title,
        "bytes": full.len(),
    }))
}

fn baoyu_skill_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| {
        h.join(".gemini")
            .join("config")
            .join("skills")
            .join("baoyu-post-to-wechat")
            .join("scripts")
    })
}

fn read_env_pair(env_path: &Path) -> Option<(String, String)> {
    let text = std::fs::read_to_string(env_path).ok()?;
    let mut app_id = String::new();
    let mut app_secret = String::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("WECHAT_APP_ID=") {
            let v = rest.trim().trim_matches('"').trim_matches('\'');
            if !v.is_empty() && !v.contains("your_appid") {
                app_id = v.to_owned();
            }
        }
        if let Some(rest) = trimmed.strip_prefix("WECHAT_APP_SECRET=") {
            let v = rest.trim().trim_matches('"').trim_matches('\'');
            if !v.is_empty() && !v.contains("your_appsecret") {
                app_secret = v.to_owned();
            }
        }
    }
    if app_id.is_empty() || app_secret.is_empty() {
        None
    } else {
        Some((app_id, app_secret))
    }
}

fn mask_app_id(id: &str) -> String {
    let chars: Vec<char> = id.chars().collect();
    if chars.len() <= 8 {
        return "wx****".to_owned();
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}****{tail}")
}

fn resolve_baoyu_env_pair(root: &Path) -> (Option<(String, String)>, &'static str, PathBuf) {
    let home_baoyu = dirs::home_dir().map(|h| h.join(".baoyu-skills"));
    let env_path = home_baoyu
        .as_ref()
        .map(|d| d.join(".env"))
        .unwrap_or_else(|| PathBuf::from(".baoyu-skills/.env"));
    let root_env = root.join(".baoyu-skills").join(".env");

    // 优先采用用户在本机配置文件保存的新凭证，其次才回退系统环境变量。
    if let Some(pair) = read_env_pair(&env_path) {
        return (Some(pair), "home-env", env_path);
    }
    if let Some(pair) = read_env_pair(&root_env) {
        return (Some(pair), "root-env", env_path);
    }
    if let (Ok(id), Ok(sec)) = (
        std::env::var("WECHAT_APP_ID"),
        std::env::var("WECHAT_APP_SECRET"),
    ) {
        let id_t = id.trim().to_owned();
        let sec_t = sec.trim().to_owned();
        if !id_t.is_empty() && !sec_t.is_empty() {
            return (Some((id_t, sec_t)), "env", env_path);
        }
    }
    (None, "none", env_path)
}

pub fn baoyu_wechat_status(root: &Path) -> Value {
    let scripts_dir = baoyu_skill_dir();
    let article_script = scripts_dir.as_ref().map(|d| d.join("wechat-article.ts"));
    let api_script = scripts_dir.as_ref().map(|d| d.join("wechat-api.ts"));
    let has_browser_script = article_script.as_ref().is_some_and(|p| p.is_file());
    let has_api_script = api_script.as_ref().is_some_and(|p| p.is_file());

    let home_baoyu = dirs::home_dir().map(|h| h.join(".baoyu-skills"));
    let extend_path = home_baoyu
        .as_ref()
        .map(|d| d.join("baoyu-post-to-wechat").join("EXTEND.md"))
        .unwrap_or_else(|| PathBuf::from(".baoyu-skills/baoyu-post-to-wechat/EXTEND.md"));

    let (pair, source, env_path) = resolve_baoyu_env_pair(root);
    let has_api_credentials = pair.is_some();
    let masked_app_id = pair
        .as_ref()
        .map(|(id, _)| mask_app_id(id))
        .unwrap_or_default();

    json!({
        "hasBrowserScript": has_browser_script,
        "hasApiScript": has_api_script,
        "hasApiCredentials": has_api_credentials,
        "maskedAppId": masked_app_id,
        "credentialSource": source,
        "envPath": env_path.display().to_string(),
        "extendPath": extend_path.display().to_string(),
    })
}

pub fn save_baoyu_wechat_credentials(
    root: &Path,
    app_id: &str,
    app_secret: &str,
) -> Result<Value, String> {
    let id = app_id.trim();
    let secret = app_secret.trim();
    if id.is_empty() || secret.is_empty() {
        return Err("AppID 和 AppSecret 均不能为空。".to_owned());
    }
    if id.chars().any(|c| c == '\r' || c == '\n') || secret.chars().any(|c| c == '\r' || c == '\n')
    {
        return Err("AppID / AppSecret 不能包含换行符。".to_owned());
    }
    let env_path = dirs::home_dir()
        .map(|h| h.join(".baoyu-skills").join(".env"))
        .unwrap_or_else(|| root.join(".baoyu-skills").join(".env"));
    if let Some(parent) = env_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建凭证目录失败：{e}"))?;
    }

    let mut preserved = Vec::new();
    if let Ok(existing) = std::fs::read_to_string(&env_path) {
        for line in existing.lines() {
            let t = line.trim_start();
            if t.starts_with("WECHAT_APP_ID=") || t.starts_with("WECHAT_APP_SECRET=") {
                continue;
            }
            preserved.push(line.to_owned());
        }
    }
    preserved.push(format!("WECHAT_APP_ID={id}"));
    preserved.push(format!("WECHAT_APP_SECRET={secret}"));
    let content = format!("{}\n", preserved.join("\n").trim());
    crate::write_text_atomic(&env_path, &content)
        .map_err(|e| format!("写入微信凭证文件失败：{e}"))?;

    Ok(baoyu_wechat_status(root))
}

fn ensure_default_cover_png(root: &Path) -> Result<PathBuf, String> {
    let dir = saios_dir(root).join("wechat-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
    let cover_path = dir.join("default-cover.png");
    if cover_path.is_file() {
        return Ok(cover_path);
    }
    let width = 900u32;
    let height = 383u32;
    let mut img = image::RgbaImage::new(width, height);
    for (x, y, px) in img.enumerate_pixels_mut() {
        let tx = x as f32 / width as f32;
        let ty = y as f32 / height as f32;
        let r = (28.0 + 18.0 * tx + 10.0 * (1.0 - ty)) as u8;
        let g = (42.0 + 24.0 * tx + 14.0 * ty) as u8;
        let b = (72.0 + 36.0 * (1.0 - tx) + 22.0 * ty) as u8;
        *px = image::Rgba([r, g, b, 255]);
    }
    img.save(&cover_path)
        .map_err(|e| format!("生成默认封面图失败：{e}"))?;
    Ok(cover_path)
}

fn extract_markdown_image_paths(body_markdown: &str, base_dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = body_markdown;
    while let Some(idx) = rest.find("![") {
        let after = &rest[idx + 2..];
        let Some(close_alt) = after.find("](") else {
            break;
        };
        let after_paren = &after[close_alt + 2..];
        let Some(close_url) = after_paren.find(')') else {
            break;
        };
        let raw_url = after_paren[..close_url]
            .trim()
            .trim_matches('"')
            .trim_matches('\'');
        if !raw_url.is_empty() {
            let resolved = if raw_url.starts_with("http://")
                || raw_url.starts_with("https://")
                || Path::new(raw_url).is_absolute()
            {
                raw_url.to_owned()
            } else {
                base_dir.join(raw_url).display().to_string()
            };
            if !out.contains(&resolved) {
                out.push(resolved);
            }
        }
        rest = &after_paren[close_url + 1..];
        if out.len() >= 9 {
            break;
        }
    }
    out
}

pub fn push_wechat_draft(
    root: &Path,
    title: &str,
    summary: &str,
    body_markdown: &str,
    mode: &str,
    theme: &str,
    article_type: &str,
    image_paths: &[String],
) -> Result<Value, String> {
    let normalized_type = if article_type.trim().eq_ignore_ascii_case("newspic") {
        "newspic"
    } else {
        "news"
    };
    let clean_images: Vec<String> = image_paths
        .iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .take(9)
        .collect();

    let has_inline_img = body_markdown.contains("![") || body_markdown.contains("<img");
    if normalized_type == "newspic" && clean_images.is_empty() && !has_inline_img {
        return Err(
            "贴图（newspic）模式至少需要 1 张图片，请先添加配图或在正文中插入图片。".to_owned(),
        );
    }

    let effective_body = if !clean_images.is_empty() {
        let mut img_lines = Vec::new();
        for (idx, p) in clean_images.iter().enumerate() {
            if !body_markdown.contains(p.as_str()) {
                img_lines.push(format!("![贴图{}]({p})", idx + 1));
            }
        }
        if img_lines.is_empty() {
            body_markdown.to_owned()
        } else {
            format!("{}\n\n{}", img_lines.join("\n"), body_markdown.trim())
        }
    } else {
        body_markdown.to_owned()
    };

    let exported = export_wechat_markdown(root, title, summary, &effective_body)?;
    let md_path = exported
        .get("filePath")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "导出 Markdown 路径为空。".to_owned())?
        .to_owned();

    let status = baoyu_wechat_status(root);
    let active_theme = if theme.trim().is_empty() {
        "grace"
    } else {
        theme.trim()
    };
    let scripts_dir = baoyu_skill_dir()
        .ok_or_else(|| "无法定位用户主目录中的 baoyu-post-to-wechat 技能脚本。".to_owned())?;
    let npx_bin = if cfg!(windows) { "npx.cmd" } else { "npx" };

    if mode == "api" {
        if !status
            .get("hasApiScript")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            return Err("未找到 baoyu-post-to-wechat/scripts/wechat-api.ts。".to_owned());
        }
        let (cred_pair, _, env_path) = resolve_baoyu_env_pair(root);
        let Some((app_id, app_secret)) = cred_pair else {
            let ep = env_path.display().to_string();
            return Err(format!(
                "尚未检测到 WECHAT_APP_ID / WECHAT_APP_SECRET，请先在下方填写凭证或配置 {ep}（并添加本机公网 IP 到公众号白名单），或改用 Chrome 扫码推草稿。"
            ));
        };
        let script_path = scripts_dir.join("wechat-api.ts");
        let mut cmd = std::process::Command::new(npx_bin);
        cmd.arg("-y")
            .arg("bun")
            .arg(&script_path)
            .arg(&md_path)
            .arg("--type")
            .arg(normalized_type)
            .arg("--theme")
            .arg(active_theme)
            .env("WECHAT_APP_ID", app_id)
            .env("WECHAT_APP_SECRET", app_secret);
        if normalized_type == "news" && !has_inline_img && clean_images.is_empty() {
            if let Ok(cover_path) = ensure_default_cover_png(root) {
                cmd.arg("--cover").arg(cover_path);
            }
        }
        let output = cmd
            .output()
            .map_err(|e| format!("调用 baoyu wechat-api.ts 失败：{e}"))?;
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        if !output.status.success() {
            return Err(format!(
                "公众号 API 推草稿失败：{}",
                if stderr.is_empty() { stdout } else { stderr }
            ));
        }
        return Ok(json!({
            "ok": true,
            "mode": "api",
            "articleType": normalized_type,
            "filePath": md_path,
            "message": if normalized_type == "newspic" {
                "已通过微信官方 API 成功推送为公众号「贴图（newspic）」草稿。"
            } else {
                "已通过微信官方 API 成功推送到公众号草稿箱。"
            },
            "output": stdout,
        }));
    }

    if normalized_type == "newspic" {
        let browser_script = scripts_dir.join("wechat-browser.ts");
        if !browser_script.is_file() {
            return Err("未找到 baoyu-post-to-wechat/scripts/wechat-browser.ts。".to_owned());
        }
        let md_dir = Path::new(&md_path)
            .parent()
            .unwrap_or_else(|| Path::new("."));
        let browser_imgs = if !clean_images.is_empty() {
            clean_images
        } else {
            extract_markdown_image_paths(&effective_body, md_dir)
        };
        if browser_imgs.is_empty() {
            return Err("贴图（newspic）模式至少需要 1 张有效图片。".to_owned());
        }
        let mut cmd = std::process::Command::new(npx_bin);
        cmd.arg("-y")
            .arg("bun")
            .arg(&browser_script)
            .arg("--markdown")
            .arg(&md_path);
        for img in browser_imgs.iter().take(9) {
            cmd.arg("--image").arg(img);
        }
        cmd.arg("--submit")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let child = cmd
            .spawn()
            .map_err(|e| format!("启动 Chrome 扫码推贴图草稿失败：{e}"))?;
        return Ok(json!({
            "ok": true,
            "mode": "browser",
            "articleType": "newspic",
            "pid": child.id(),
            "filePath": md_path,
            "message": "已拉起 Chrome 公众号「贴图」推草稿流程，请在打开的浏览器中扫码完成保存草稿（不会自动群发）。",
        }));
    }

    if !status
        .get("hasBrowserScript")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Err("未找到 baoyu-post-to-wechat/scripts/wechat-article.ts。".to_owned());
    }
    let script_path = scripts_dir.join("wechat-article.ts");
    let child = std::process::Command::new(npx_bin)
        .arg("-y")
        .arg("bun")
        .arg(&script_path)
        .arg("--markdown")
        .arg(&md_path)
        .arg("--theme")
        .arg(active_theme)
        .arg("--submit")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("启动 Chrome 扫码推草稿失败：{e}"))?;

    Ok(json!({
        "ok": true,
        "mode": "browser",
        "articleType": "news",
        "pid": child.id(),
        "filePath": md_path,
        "message": "已拉起 Chrome 公众号推草稿流程，请在打开的浏览器中扫码完成保存草稿（不会自动群发）。",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gaoren_clean_replaces_banned_terms_and_punctuation() {
        let raw = "说白了，这其实就是AI赋能的底层逻辑——我们抓手不够！！\n\n\n所以效果不错。";
        let (cleaned, terms) = post_process_clean_gaoren(raw);
        assert!(!cleaned.contains("说白了"));
        assert!(!cleaned.contains("其实"));
        assert!(!cleaned.contains("赋能"));
        assert!(!cleaned.contains("底层逻辑"));
        assert!(!cleaned.contains("——"));
        assert!(!cleaned.contains("！！"));
        assert!(terms.contains(&"说白了".to_owned()));
        assert!(terms.contains(&"底层逻辑".to_owned()));
    }

    #[test]
    fn gaoren_audit_detects_experience_promise_and_contrast() {
        let sample = "我亲测一个月赚了三万，保证百分之百见效。这不是偶然，而是必然。";
        let hits = scan_gaoren_audit(sample);
        let rules: Vec<&str> = hits.iter().map(|h| h.rule_id.as_str()).collect();
        assert!(rules.contains(&"GR04"));
        assert!(rules.contains(&"GR06"));
        assert!(rules.contains(&"GR15"));
    }

    #[test]
    fn creator_datasets_filter_and_paginate_from_temp_dir() {
        let dir = std::env::temp_dir().join(format!("yuncai-assets-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let data_dir = dir.join("creator-assets");
        std::fs::create_dir_all(&data_dir).unwrap();

        std::fs::write(
            data_dir.join("topic_library.json"),
            r#"{"all":[
              {"id":"1","category":"科技","track":"AI","title":"AI代理拆解","tag":"干货","reason":"强痛点"},
              {"id":"2","category":"职场","track":"成长","title":"周一早八焦虑","tag":"共鸣","reason":"高共鸣"},
              {"id":"3","category":"科技","track":"硬件","title":"本地大模型主机","tag":"实测","reason":"低成本"}
            ]}"#,
        )
        .unwrap();

        let page = search_topics(&dir, "AI", Some("科技"), 0, 10).unwrap();
        assert!(page.configured);
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].title, "AI代理拆解");
        assert_eq!(page.categories[0].name, "科技");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wechat_article_save_records_revision_and_exports_markdown() {
        let dir = std::env::temp_dir().join(format!("yuncai-wxart-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let base_count = wechat_article_list(&dir)
            .get("articles")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);

        let rec = WechatArticleRecord {
            id: String::new(),
            title: "AI时代普通人怎么挑选题".to_owned(),
            draft: "第一段正文，讲真事不说套话。".to_owned(),
            step: 3,
            ..Default::default()
        };
        let saved = wechat_article_save(&dir, rec, Some("AI初稿")).unwrap();
        let art = saved.get("article").unwrap();
        let id = art.get("id").unwrap().as_str().unwrap().to_owned();
        assert_eq!(art.get("revisions").unwrap().as_array().unwrap().len(), 1);

        let listed = wechat_article_list(&dir);
        assert_eq!(
            listed.get("articles").unwrap().as_array().unwrap().len(),
            base_count + 1
        );

        let exported =
            export_wechat_markdown(&dir, "AI时代普通人怎么挑选题", "摘要测试", "正文").unwrap();
        let export_path = exported.get("filePath").unwrap().as_str().unwrap();
        assert!(Path::new(export_path).is_file());

        let _ = wechat_article_delete(&dir, &id).unwrap();
        let after = wechat_article_list(&dir);
        assert_eq!(
            after.get("articles").unwrap().as_array().unwrap().len(),
            base_count
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refresh_hotspots_falls_back_gracefully_and_parses_live_mock() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let dir = std::env::temp_dir().join(format!("yuncai-hotspot-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let offline = refresh_hotspots(&dir, Some("http://127.0.0.1:1"));
        assert_eq!(offline.get("liveOk").and_then(|v| v.as_bool()), Some(false));

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            for stream in listener.incoming().take(DAILYHOT_PLATFORMS.len()) {
                let Ok(mut sock) = stream else { break };
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf);
                let req_str = String::from_utf8_lossy(&buf);
                let body = if req_str.starts_with("GET /weibo") {
                    r#"{"code":200,"data":[{"title":"AI新热点测试","hot":24000,"url":"https://example.com/1","desc":"测试摘要"}]}"#
                } else {
                    r#"{"code":200,"data":[]}"#
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes());
            }
        });

        let live = refresh_hotspots(&dir, Some(&format!("http://{addr}")));
        let _ = handle.join();
        assert_eq!(live.get("liveOk").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(
            live.get("refreshedPlatforms").and_then(|v| v.as_u64()),
            Some(1)
        );
        assert_eq!(live.get("total").and_then(|v| v.as_u64()), Some(1));

        let page = list_hotspots(&dir, Some("weibo"), "AI新热点", 0, 10).unwrap();
        assert_eq!(page.get("total").and_then(|v| v.as_u64()), Some(1));

        if let Ok(mut guard) = cache_mutex().lock() {
            *guard = AssetCache::default();
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn push_wechat_draft_api_requires_credentials() {
        let dir = std::env::temp_dir().join(format!("yuncai-baoyu-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let status = baoyu_wechat_status(&dir);
        assert!(status.get("envPath").and_then(|v| v.as_str()).is_some());

        if !status
            .get("hasApiCredentials")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
        {
            let err = push_wechat_draft(
                &dir,
                "测试标题",
                "摘要",
                "正文",
                "api",
                "grace",
                "news",
                &[],
            )
            .unwrap_err();
            assert!(err.contains("WECHAT_APP_ID") || err.contains("wechat-api.ts"));
        }

        let newspic_err = push_wechat_draft(
            &dir,
            "贴图标题",
            "摘要",
            "纯文字没有配图",
            "api",
            "grace",
            "newspic",
            &[],
        )
        .unwrap_err();
        assert!(newspic_err.contains("至少需要 1 张图片"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_bing_search_html_extracts_titles_urls_and_snippets() {
        let html = r#"
          <ol id="b_results">
            <li class="b_algo">
              <h2><a href="https://example.com/ai-news">2026年<em>AI</em>最新突破</a></h2>
              <div class="b_caption"><p>今天最新发布的公开数据与分析。</p></div>
            </li>
            <li class="b_algo">
              <h2><a href="https://example.org/other">第二条结果</a></h2>
              <div class="b_caption"><p>另一条摘要 &amp; 说明</p></div>
            </li>
          </ol>
        "#;
        let items = parse_bing_search_html(html);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "2026年AI最新突破");
        assert_eq!(items[0].url, "https://example.com/ai-news");
        assert!(items[0].snippet.contains("公开数据"));
        assert_eq!(items[1].source, "example.org");
    }

    #[test]
    fn parse_toutiao_search_html_extracts_chinese_news_results() {
        let html = r#"{"title":"\u003cem\u003e阿斯麦\u003c/em\u003eCEO谈对华出口政策","article_url":"https://toutiao.com/group/12345/","media_name":"每日经济","abstract":"在Semafor采访中提出相关观点。"}"#;
        let items = parse_toutiao_search_html(html);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "阿斯麦CEO谈对华出口政策");
        assert_eq!(items[0].source, "每日经济");
        assert!(items[0].snippet.contains("Semafor"));
    }

    #[test]
    fn wechat_article_list_seeds_legacy_creations_when_store_absent() {
        let dir = std::env::temp_dir().join(format!("yuncai-legacy-seed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let assets_dir = dir.join("creator-assets");
        std::fs::create_dir_all(&assets_dir).unwrap();
        std::fs::write(
            assets_dir.join("topic_library.json"),
            r#"{"all":[{"id":"t1","category":"科技","title":"占位选题"}]}"#,
        )
        .unwrap();
        std::fs::write(
            assets_dir.join("creations.json"),
            r#"[
              {"id":"proj-1","title":"历史爆款示例","kind":"article","kind_label":"共创爆文","content":"正文第一段。","created_at":1795359134},
              {"id":"proj-img","title":"非文章过滤","kind":"image","content":"忽略"}
            ]"#,
        )
        .unwrap();

        let listed = wechat_article_list(&dir);
        let articles = listed.get("articles").and_then(|v| v.as_array()).unwrap();
        assert_eq!(articles.len(), 1);
        assert_eq!(
            articles[0].get("id").and_then(|v| v.as_str()),
            Some("proj-1")
        );
        assert!(articles_path(&dir).is_file());

        // 删除后不会反复复活旧数据
        wechat_article_delete(&dir, "proj-1").unwrap();
        let after = wechat_article_list(&dir);
        assert_eq!(
            after
                .get("articles")
                .and_then(|v| v.as_array())
                .unwrap()
                .len(),
            0
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mask_app_id_hides_middle_characters() {
        assert_eq!(mask_app_id("wx1234567890abcdef"), "wx12****cdef");
        assert_eq!(mask_app_id("short"), "wx****");
    }

    #[test]
    fn validate_public_article_url_blocks_ssrf_schemes_and_private_ips() {
        assert!(validate_public_article_url("https://mp.weixin.qq.com/s/demo123").is_ok());
        assert!(validate_public_article_url("http://example.com/article").is_ok());
        assert!(validate_public_article_url("file:///etc/passwd").is_err());
        assert!(validate_public_article_url("http://localhost:8080/a").is_err());
        assert!(validate_public_article_url("http://127.0.0.1/admin").is_err());
        assert!(validate_public_article_url("http://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_public_article_url("http://192.168.1.1/").is_err());
        assert!(validate_public_article_url("http://[::1]:3000/").is_err());
        assert!(validate_public_article_url("https://user:pass@example.com/").is_err());
    }
}
