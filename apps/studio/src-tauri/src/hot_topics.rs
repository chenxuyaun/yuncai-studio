//! 01 选题发现 · 免登录公开热榜实时采集（0 封号风险）。
//!
//! 安全红线：
//! - 只请求无需登录、无需 Cookie 的官方公开热榜 JSON（抖音公开热榜 / B站全站热门 / 微博公开热搜）。
//! - 不碰用户主号 Cookie，不模拟登录，不高频轮询，单次请求 8 秒超时，任一源失败自动降级。
//! - 严禁伪造点赞/收藏/粉丝数据：源接口没有的指标一律给 `None`，真实热度写进 `summary` 与 `popularityScore`。

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

const TIMEOUT: Duration = Duration::from_secs(8);
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveHotTopic {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub hook: String,
    pub category: String,
    /// 匹配前端 TopicPlatform（"douyin" | "xiaohongshu"）用于平台筛选与适配建议
    pub platform: String,
    pub source_type: String,
    pub source_label: String,
    pub original_url: String,
    pub cover_url: Option<String>,
    pub author_name: String,
    pub likes: Option<u64>,
    pub favorites: Option<u64>,
    pub comments: Option<u64>,
    pub hot_value: Option<u64>,
    pub published_at: u64,
    pub is_hotspot: bool,
    pub popularity_score: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotSourceStatus {
    pub name: String,
    pub count: usize,
    pub ok: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveHotTopicsResponse {
    pub fetched_at: u64,
    pub compliance_note: String,
    pub sources: Vec<HotSourceStatus>,
    pub items: Vec<LiveHotTopic>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for b in input.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn infer_category(text: &str) -> &'static str {
    let lower = text.to_lowercase();
    if lower.contains("ai")
        || text.contains("大模型")
        || text.contains("人工智能")
        || text.contains("效率")
        || text.contains("工具")
        || text.contains("编程")
        || text.contains("软件")
    {
        return "AI效率";
    }
    if text.contains("职场")
        || text.contains("面试")
        || text.contains("打工")
        || text.contains("副业")
        || text.contains("简历")
        || text.contains("裁员")
        || text.contains("考研")
    {
        return "职场成长";
    }
    if text.contains("穿搭")
        || text.contains("家居")
        || text.contains("装修")
        || text.contains("摄影")
        || text.contains("美食")
        || text.contains("旅行")
        || text.contains("咖啡")
        || text.contains("美学")
    {
        return "生活美学";
    }
    if text.contains("测评")
        || text.contains("开箱")
        || text.contains("手机")
        || text.contains("数码")
        || text.contains("平替")
        || text.contains("好物")
        || text.contains("避坑")
    {
        return "好物测评";
    }
    if text.contains("科普")
        || text.contains("教程")
        || text.contains("原理")
        || text.contains("为什么")
        || text.contains("揭秘")
        || text.contains("健康")
        || text.contains("科学")
    {
        return "干货科普";
    }
    "热点观点"
}

fn infer_target_platform(category: &str, default_platform: &str) -> String {
    if matches!(category, "生活美学" | "好物测评" | "职场成长") {
        "xiaohongshu".to_owned()
    } else {
        default_platform.to_owned()
    }
}

fn normalize_cover_url(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("//") {
        Some(format!("https:{trimmed}"))
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        Some(format!("https://{rest}"))
    } else if trimmed.starts_with("https://") {
        Some(trimmed.to_owned())
    } else {
        None
    }
}

fn format_hot_value(val: u64) -> String {
    if val >= 10_000 {
        format!("{:.1}万", val as f64 / 10_000.0)
    } else {
        val.to_string()
    }
}

fn get_json(url: &str, referer: &str) -> Result<Value, String> {
    let res = ureq::get(url)
        .timeout(TIMEOUT)
        .set("User-Agent", USER_AGENT)
        .set("Accept", "application/json, text/plain, */*")
        .set("Referer", referer)
        .call()
        .map_err(|e| format!("请求失败：{e}"))?;
    res.into_json::<Value>()
        .map_err(|e| format!("JSON 解析失败：{e}"))
}

pub fn parse_toutiao_hot(val: &Value, now: u64, limit: usize) -> Vec<LiveHotTopic> {
    let Some(list) = val.get("data").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| {
            let word = item.get("Title")?.as_str()?.trim();
            if word.is_empty() {
                return None;
            }
            let hot = item
                .get("HotValue")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                })
                .unwrap_or(0);
            let cid = item
                .get("ClusterIdStr")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| {
                    format!(
                        "tt-{}",
                        url_encode(&word.chars().take(12).collect::<String>())
                    )
                });
            let url = item
                .get("Url")
                .and_then(|v| v.as_str())
                .filter(|s| s.starts_with("http"))
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| {
                    format!(
                        "https://www.toutiao.com/search/?keyword={}",
                        url_encode(word)
                    )
                });
            let cover_url = normalize_cover_url(
                item.pointer("/Image/url")
                    .and_then(|v| v.as_str())
                    .or_else(|| item.get("Image").and_then(|v| v.as_str())),
            );
            let category = infer_category(word);
            let score = ((hot as f64 / 350_000.0).min(100.0).max(60.0)) as u64;
            Some(LiveHotTopic {
                id: format!("live-tt-{cid}"),
                title: word.to_owned(),
                summary: format!(
                    "字节系公开热榜实时词条 · 当前热度 {}",
                    format_hot_value(hot)
                ),
                hook: format!("全网热议「{word}」，30 秒带你拆清核心看点与机会！"),
                category: category.to_owned(),
                platform: "douyin".to_owned(),
                source_type: "platform".to_owned(),
                source_label: "今日头条热榜".to_owned(),
                original_url: url,
                cover_url,
                author_name: "今日头条热榜".to_owned(),
                likes: None,
                favorites: None,
                comments: None,
                hot_value: Some(hot),
                published_at: now,
                is_hotspot: true,
                popularity_score: score,
            })
        })
        .take(limit)
        .collect()
}

pub fn parse_bilibili_popular(val: &Value, now: u64, limit: usize) -> Vec<LiveHotTopic> {
    let Some(list) = val.pointer("/data/list").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| {
            let title = item.get("title")?.as_str()?.trim();
            let bvid = item.get("bvid")?.as_str()?.trim();
            if title.is_empty() || bvid.is_empty() {
                return None;
            }
            let desc = item
                .get("desc")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "-")
                .unwrap_or("B站全站实时热门视频");
            let owner = item
                .pointer("/owner/name")
                .and_then(|v| v.as_str())
                .unwrap_or("UP主");
            let stat = item.get("stat");
            let likes = stat.and_then(|s| s.get("like")).and_then(|v| v.as_u64());
            let favorites = stat
                .and_then(|s| s.get("favorite"))
                .and_then(|v| v.as_u64());
            let comments = stat.and_then(|s| s.get("reply")).and_then(|v| v.as_u64());
            let views = stat
                .and_then(|s| s.get("view"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let pubdate = item
                .get("pubdate")
                .and_then(|v| v.as_u64())
                .map(|s| s * 1000)
                .unwrap_or(now);
            let cover_url = normalize_cover_url(item.get("pic").and_then(|v| v.as_str()));
            let category = infer_category(&format!("{title} {desc}"));
            let platform = infer_target_platform(category, "douyin");
            let score = ((views as f64 / 20_000.0).min(98.0).max(62.0)) as u64;
            Some(LiveHotTopic {
                id: format!("live-bili-{bvid}"),
                title: title.to_owned(),
                summary: format!(
                    "B站全站热门 · 播放 {} · {}",
                    format_hot_value(views),
                    desc.chars().take(72).collect::<String>()
                ),
                hook: format!("刷屏热门：{title}"),
                category: category.to_owned(),
                platform,
                source_type: "platform".to_owned(),
                source_label: "B站全站热门".to_owned(),
                original_url: format!("https://www.bilibili.com/video/{bvid}"),
                cover_url,
                author_name: format!("B站 · {owner}"),
                likes,
                favorites,
                comments,
                hot_value: Some(views),
                published_at: pubdate,
                is_hotspot: true,
                popularity_score: score,
            })
        })
        .take(limit)
        .collect()
}

pub fn parse_baidu_hot(val: &Value, now: u64, limit: usize) -> Vec<LiveHotTopic> {
    let list = val
        .pointer("/data/cards/0/content/0/content")
        .or_else(|| val.pointer("/data/cards/0/content"))
        .and_then(|v| v.as_array());
    let Some(list) = list else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| {
            let word = item
                .get("word")
                .or_else(|| item.get("query"))?
                .as_str()?
                .trim();
            if word.is_empty() {
                return None;
            }
            let desc = item
                .get("desc")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("百度实时热搜公共榜单话题");
            let num = item
                .get("hotScore")
                .and_then(|v| {
                    v.as_u64()
                        .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
                })
                .unwrap_or(0);
            let url = item
                .get("appUrl")
                .or_else(|| item.get("url"))
                .and_then(|v| v.as_str())
                .filter(|s| s.starts_with("http"))
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("https://www.baidu.com/s?wd={}", url_encode(word)));
            let cover_url = normalize_cover_url(item.get("img").and_then(|v| v.as_str()));
            let category = infer_category(&format!("{word} {desc}"));
            let platform = infer_target_platform(category, "xiaohongshu");
            let score = ((num as f64 / 75_000.0).min(95.0).max(56.0)) as u64;
            Some(LiveHotTopic {
                id: format!(
                    "live-bd-{}",
                    url_encode(&word.chars().take(16).collect::<String>())
                ),
                title: word.to_owned(),
                summary: format!(
                    "百度实时热搜{} · {}",
                    if num > 0 {
                        format!(" · 热度 {}", format_hot_value(num))
                    } else {
                        String::new()
                    },
                    desc.chars().take(68).collect::<String>()
                ),
                hook: format!("今天都在搜「{word}」，一条讲透背后逻辑与创作切入点！"),
                category: category.to_owned(),
                platform,
                source_type: "platform".to_owned(),
                source_label: "百度实时热搜".to_owned(),
                original_url: url,
                cover_url,
                author_name: "百度实时热搜".to_owned(),
                likes: None,
                favorites: None,
                comments: None,
                hot_value: if num > 0 { Some(num) } else { None },
                published_at: now,
                is_hotspot: true,
                popularity_score: score,
            })
        })
        .take(limit)
        .collect()
}

pub fn fetch_live_hot_topics(per_source: usize) -> LiveHotTopicsResponse {
    let limit = per_source.clamp(3, 15);
    let now = now_ms();
    let mut items = Vec::new();
    let mut sources = Vec::new();

    // 1. 今日头条/字节系公开热榜（免登录，实测 HTTP 200）
    match get_json(
        "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc",
        "https://www.toutiao.com/",
    ) {
        Ok(val) => {
            let mut tt = parse_toutiao_hot(&val, now, limit);
            sources.push(HotSourceStatus {
                name: "今日头条热榜".to_owned(),
                count: tt.len(),
                ok: !tt.is_empty(),
                error: if tt.is_empty() {
                    Some("返回为空".to_owned())
                } else {
                    None
                },
            });
            items.append(&mut tt);
        }
        Err(err) => sources.push(HotSourceStatus {
            name: "今日头条热榜".to_owned(),
            count: 0,
            ok: false,
            error: Some(err),
        }),
    }

    // 2. B站全站热门（免登录，实测 HTTP 200，含真实赞藏评）
    match get_json(
        &format!("https://api.bilibili.com/x/web-interface/popular?ps={limit}&pn=1"),
        "https://www.bilibili.com/",
    ) {
        Ok(val) => {
            let mut bili = parse_bilibili_popular(&val, now, limit);
            sources.push(HotSourceStatus {
                name: "B站全站热门".to_owned(),
                count: bili.len(),
                ok: !bili.is_empty(),
                error: if bili.is_empty() {
                    Some("返回为空".to_owned())
                } else {
                    None
                },
            });
            items.append(&mut bili);
        }
        Err(err) => sources.push(HotSourceStatus {
            name: "B站全站热门".to_owned(),
            count: 0,
            ok: false,
            error: Some(err),
        }),
    }

    // 3. 百度实时热搜（免登录，实测 HTTP 200）
    match get_json(
        "https://top.baidu.com/api/board?platform=wise&tab=realtime",
        "https://top.baidu.com/",
    ) {
        Ok(val) => {
            let mut bd = parse_baidu_hot(&val, now, limit);
            sources.push(HotSourceStatus {
                name: "百度实时热搜".to_owned(),
                count: bd.len(),
                ok: !bd.is_empty(),
                error: if bd.is_empty() {
                    Some("返回为空".to_owned())
                } else {
                    None
                },
            });
            items.append(&mut bd);
        }
        Err(err) => sources.push(HotSourceStatus {
            name: "百度实时热搜".to_owned(),
            count: 0,
            ok: false,
            error: Some(err),
        }),
    }

    items.sort_by(|a, b| b.popularity_score.cmp(&a.popularity_score));

    LiveHotTopicsResponse {
        fetched_at: now,
        compliance_note: "仅读取免登录官方公开热榜（0 Cookie / 0 账号风控）；小红书对标请通过「粘贴链接拆解」手动导入。".to_owned(),
        sources,
        items,
    }
}

#[tauri::command]
pub async fn fetch_live_hot_topics_cmd(
    per_source: Option<usize>,
) -> Result<LiveHotTopicsResponse, String> {
    let limit = per_source.unwrap_or(8);
    tauri::async_runtime::spawn_blocking(move || fetch_live_hot_topics(limit))
        .await
        .map_err(|e| format!("拉取实时热榜线程失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_toutiao_bilibili_and_baidu_public_hotlists_honestly() {
        let now = 1_765_065_600_000;
        let tt = parse_toutiao_hot(
            &json!({
                "data": [
                    { "Title": "AI 办公效率神器实测", "HotValue": "11500000", "ClusterIdStr": "1001", "Url": "https://www.toutiao.com/trending/1001/" }
                ]
            }),
            now,
            5,
        );
        assert_eq!(tt.len(), 1);
        assert_eq!(tt[0].category, "AI效率");
        assert_eq!(tt[0].likes, None); // 不伪造点赞
        assert_eq!(tt[0].hot_value, Some(11500000));

        let bili = parse_bilibili_popular(
            &json!({
                "data": {
                    "list": [{
                        "title": "租房改造生活美学全记录",
                        "bvid": "BV1xx411c7mD",
                        "desc": "低预算家居改造",
                        "owner": { "name": "小林家居" },
                        "stat": { "view": 820000, "like": 42000, "favorite": 18000, "reply": 950 },
                        "pubdate": 1765060000
                    }]
                }
            }),
            now,
            5,
        );
        assert_eq!(bili.len(), 1);
        assert_eq!(bili[0].category, "生活美学");
        assert_eq!(bili[0].platform, "xiaohongshu");
        assert_eq!(bili[0].likes, Some(42000));
        assert_eq!(bili[0].favorites, Some(18000));

        let bd = parse_baidu_hot(
            &json!({
                "data": {
                    "cards": [{
                        "content": [{
                            "content": [
                                { "word": "职场面试避坑指南", "desc": "秋招春招必看", "hotScore": "650000" }
                            ]
                        }]
                    }]
                }
            }),
            now,
            5,
        );
        assert_eq!(bd.len(), 1);
        assert_eq!(bd[0].title, "职场面试避坑指南");
        assert_eq!(bd[0].category, "职场成长");
    }
}
