use super::*;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleAnimeClipResult {
    pub id: String,
    pub title: String,
    pub video_url: String,
    pub preview_url: String,
    pub width: u32,
    pub height: u32,
    pub file_size: u64,
    pub file_ext: String,
    pub tags: Vec<String>,
    pub detail_url: String,
    pub quality_tier: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleAnimeClipSearchResponse {
    pub clips: Vec<NleAnimeClipResult>,
    pub effective_tags: String,
    pub filtered_low_res_count: usize,
}

pub fn expand_anime_search_tags(raw: &str) -> String {
    let clean = raw.trim();
    if clean.is_empty() {
        return "character_acting rating:s".to_owned();
    }
    let mappings: &[(&[&str], &str)] = &[
        (&["麻枝准", "clannad", "团子"], "clannad"),
        (&["京阿尼", "京都动画", "紫罗兰"], "violet_evergarden"),
        (&["新海诚", "你的名字"], "makoto_shinkai"),
        (&["吹响", "上低音号"], "hibike!_euphonium"),
        (&["轻音"], "k-on!"),
        (
            &["背景", "风景", "空镜", "樱花", "雪", "初雪"],
            "background_animation",
        ),
        (&["烟花"], "fireworks"),
        (&["打斗", "战斗", "名场面"], "fighting"),
        (&["特效", "作画"], "effects"),
        (
            &["哭", "泪", "纯爱", "虐", "特写", "人物"],
            "character_acting",
        ),
        (&["奔跑", "跑步"], "running"),
        (&["kanon"], "kanon"),
        (&["air"], "air"),
    ];
    let low = clean.to_ascii_lowercase();
    let mut tags: Vec<String> = Vec::new();
    for (kws, tag) in mappings {
        if kws.iter().any(|k| low.contains(k) || clean.contains(k))
            && !tags.iter().any(|t| t == tag)
        {
            tags.push((*tag).to_owned());
        }
    }
    if tags.is_empty() {
        if clean.is_ascii() {
            for tok in clean.split_whitespace().take(1) {
                let t = tok.trim();
                if !t.is_empty() && !t.starts_with("rating:") {
                    tags.push(t.to_owned());
                }
            }
        } else {
            tags.push("character_acting".to_owned());
        }
    }
    if !tags.iter().any(|t| t.starts_with("rating:")) {
        tags.push("rating:s".to_owned());
    }
    tags.join(" ")
}

pub fn parse_sakugabooru_posts(
    val: &serde_json::Value,
    min_height: u32,
) -> (Vec<NleAnimeClipResult>, usize) {
    let Some(arr) = val.as_array() else {
        return (Vec::new(), 0);
    };
    let mut clips = Vec::new();
    let mut filtered_low_res_count = 0usize;

    for item in arr {
        let rating = item.get("rating").and_then(|v| v.as_str()).unwrap_or("");
        if rating != "s" {
            continue;
        }
        let ext = item
            .get("file_ext")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(ext.as_str(), "mp4" | "webm" | "mov") {
            continue;
        }
        let video_url = item
            .get("file_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !video_url.starts_with("https://") {
            continue;
        }
        let width = item.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let height = item.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        if width < 480 || height < min_height {
            filtered_low_res_count += 1;
            continue;
        }
        let id_num = item.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let preview_url = item
            .get("preview_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let file_size = item.get("file_size").and_then(|v| v.as_u64()).unwrap_or(0);
        let raw_tags = item
            .get("tags")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .split_whitespace()
            .take(6)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let title = if raw_tags.is_empty() {
            format!("Sakuga #{id_num}")
        } else {
            raw_tags
                .iter()
                .take(3)
                .cloned()
                .collect::<Vec<_>>()
                .join(" · ")
        };
        let quality_tier = if height >= 2160 {
            "4K"
        } else if height >= 1080 {
            "1080P+"
        } else if height >= 720 {
            "720P"
        } else if height >= 480 {
            "480P"
        } else {
            "SD"
        }
        .to_owned();

        clips.push(NleAnimeClipResult {
            id: format!("sb-{id_num}"),
            title,
            video_url: video_url.to_owned(),
            preview_url,
            width,
            height,
            file_size,
            file_ext: ext.to_ascii_uppercase(),
            tags: raw_tags,
            detail_url: format!("https://www.sakugabooru.com/post/show/{id_num}"),
            quality_tier,
        });
    }

    clips.sort_by(|a, b| (b.height, b.width, b.file_size).cmp(&(a.height, a.width, a.file_size)));
    (clips, filtered_low_res_count)
}

pub fn search_anime_clips_blocking(
    query: &str,
    min_height: Option<u32>,
    page: Option<u32>,
) -> Result<NleAnimeClipSearchResponse, String> {
    let effective_tags = expand_anime_search_tags(query);
    let min_h = min_height.unwrap_or(480).clamp(360, 2160);
    let pg = page.unwrap_or(1).max(1);
    let url = format!(
        "https://www.sakugabooru.com/post.json?tags={}&limit=24&page={}",
        percent_encode_uri(&effective_tags),
        pg
    );
    let resp = ureq::get(&url)
        .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
        .set("Accept", "application/json")
        .timeout(Duration::from_secs(10))
        .call()
        .map_err(|e| format!("Sakugabooru 原画切片检索失败：{e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Sakugabooru 响应失败：{e}"))?;
    let (mut clips, mut filtered_low_res_count) = parse_sakugabooru_posts(&body, min_h);
    if clips.is_empty() && min_h > 480 {
        let (fb_clips, fb_filtered) = parse_sakugabooru_posts(&body, 480);
        if !fb_clips.is_empty() {
            clips = fb_clips;
            filtered_low_res_count = fb_filtered;
        }
    }
    Ok(NleAnimeClipSearchResponse {
        clips,
        effective_tags,
        filtered_low_res_count,
    })
}
