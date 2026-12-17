//! Local image inspiration records. Image bytes live under assets/uploads;
//! this file stores editable metadata and references to those assets.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

static STORE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn store_lock() -> &'static Mutex<()> {
    STORE_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInspiration {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub source_url: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub image_path: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    items: Vec<ImageInspiration>,
}

fn store_path(root: &Path) -> PathBuf {
    root.join("image-inspirations.json")
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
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
        .map_err(|error| format!("序列化美图收藏失败：{error}"))?;
    crate::write_text_atomic(&store_path(root), &text)
        .map_err(|error| format!("保存美图收藏失败：{error}"))
}

fn state(store: &Store) -> Value {
    let mut items = store.items.clone();
    items.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    json!({ "items": items })
}

fn is_builtin_path(path: &str) -> bool {
    let Some(filename) = path.strip_prefix("/home/") else {
        return false;
    };
    !filename.is_empty()
        && !filename.contains('/')
        && !filename.contains('\\')
        && filename.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '.' | '-' | '_')
        })
        && filename.to_ascii_lowercase().ends_with(".webp")
}

fn validate_asset_path(root: &Path, path: &str) -> Result<(), String> {
    if is_builtin_path(path) {
        return Ok(());
    }
    let uploads = root
        .join("assets")
        .join("uploads")
        .canonicalize()
        .map_err(|_| "图片必须先保存到云章图片库".to_owned())?;
    let candidate = Path::new(path)
        .canonicalize()
        .map_err(|_| "找不到这张本地图片，请重新导入".to_owned())?;
    if !candidate.starts_with(&uploads) || !candidate.is_file() {
        return Err("图片必须位于云章数据目录的上传图片库内".to_owned());
    }
    Ok(())
}

fn normalize_source(source: &str) -> Result<String, String> {
    let source = source.trim();
    if source.is_empty() {
        return Ok(String::new());
    }
    let lower = source.to_ascii_lowercase();
    if ![
        "https://x.com/",
        "https://www.x.com/",
        "https://twitter.com/",
        "https://www.twitter.com/",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
    {
        return Err("来源链接请填写 X 的 https://x.com 或 twitter.com 地址".to_owned());
    }
    Ok(source.to_owned())
}

fn normalize(mut entry: ImageInspiration, root: &Path) -> Result<ImageInspiration, String> {
    entry.id = entry.id.trim().to_owned();
    if entry.id.is_empty()
        || entry.id.len() > 100
        || !entry
            .id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        return Err("美图条目标识无效".to_owned());
    }
    entry.title = entry.title.trim().chars().take(120).collect();
    if entry.title.is_empty() {
        return Err("请填写图片标题".to_owned());
    }
    entry.category = entry.category.trim().chars().take(40).collect();
    entry.source_url = normalize_source(&entry.source_url)?;
    entry.notes = entry.notes.trim().chars().take(4000).collect();
    entry.tags = entry
        .tags
        .into_iter()
        .map(|tag| tag.trim().chars().take(40).collect::<String>())
        .filter(|tag| !tag.is_empty())
        .take(20)
        .collect();
    entry.image_path = entry.image_path.trim().to_owned();
    validate_asset_path(root, &entry.image_path)?;
    Ok(entry)
}

pub fn list(root: &Path) -> Value {
    state(&load(root))
}

pub fn upsert(root: &Path, entry: ImageInspiration) -> Result<Value, String> {
    let _guard = store_lock()
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let mut store = load(root);
    let mut record = normalize(entry, root)?;
    if let Some(index) = store.items.iter().position(|item| item.id == record.id) {
        record.created_at = if record.created_at == 0 {
            store.items[index].created_at
        } else {
            record.created_at
        };
        record.updated_at = now_ms();
        store.items[index] = record;
    } else {
        let timestamp = now_ms();
        record.created_at = if record.created_at == 0 {
            timestamp
        } else {
            record.created_at
        };
        record.updated_at = timestamp;
        store.items.push(record);
    }
    save(root, &store)?;
    Ok(state(&store))
}

pub fn delete(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = store_lock()
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let mut store = load(root);
    let before = store.items.len();
    store.items.retain(|item| item.id != id);
    if store.items.len() != before {
        save(root, &store)?;
    }
    Ok(state(&store))
}

// ── 内置 X (Twitter) 逛图一键同步回环服务（127.0.0.1:18421）──────────────────

const X_SYNC_PORT: u16 = 18421;
const X_SYNC_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct XSyncPayload {
    #[serde(default)]
    images: Vec<String>,
    #[serde(default)]
    title: String,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    author: String,
    #[serde(default)]
    source_url: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    tags: Vec<String>,
}

fn upgrade_x_image_candidates(url: &str) -> Vec<String> {
    let clean = url.trim();
    if !clean.contains("pbs.twimg.com/media/") {
        return vec![clean.to_owned()];
    }
    let (base, query) = clean.split_once('?').unwrap_or((clean, ""));
    let mut format_val = String::new();
    let mut other_params = Vec::new();
    for pair in query.split('&').filter(|s| !s.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        if k.eq_ignore_ascii_case("format") {
            format_val = v.to_ascii_lowercase().replace("jpeg", "jpg");
        } else if !k.eq_ignore_ascii_case("name") {
            other_params.push(format!("{k}={v}"));
        }
    }
    if format_val.is_empty() {
        let lower = base.to_ascii_lowercase();
        if lower.ends_with(".png") {
            format_val = "png".to_owned();
        } else if lower.ends_with(".webp") {
            format_val = "webp".to_owned();
        } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
            format_val = "jpg".to_owned();
        }
    }
    let build_with_name = |name: &str| {
        let mut params = other_params.clone();
        if !format_val.is_empty() {
            params.push(format!("format={format_val}"));
        }
        params.push(format!("name={name}"));
        format!("{base}?{}", params.join("&"))
    };
    let mut out = Vec::new();
    for cand in [
        build_with_name("orig"),
        build_with_name("large"),
        clean.to_owned(),
    ] {
        if !out.contains(&cand) {
            out.push(cand);
        }
    }
    out
}

fn infer_image_ext(url: &str, content_type: &str) -> &'static str {
    let ct = content_type.to_ascii_lowercase();
    if ct.contains("png") {
        return "png";
    }
    if ct.contains("webp") {
        return "webp";
    }
    if ct.contains("jpeg") || ct.contains("jpg") {
        return "jpg";
    }
    let lower = url.to_ascii_lowercase();
    if lower.contains("format=png") || lower.ends_with(".png") {
        "png"
    } else if lower.contains("format=webp") || lower.ends_with(".webp") {
        "webp"
    } else {
        "jpg"
    }
}

fn download_x_image(url: &str) -> Result<(Vec<u8>, &'static str), String> {
    use std::io::Read;
    let mut last_err = String::new();
    for cand in upgrade_x_image_candidates(url) {
        let resp = ureq::get(&cand)
            .set("User-Agent", X_SYNC_UA)
            .set("Referer", "https://x.com/")
            .timeout(std::time::Duration::from_secs(20))
            .call();
        match resp {
            Ok(r) => {
                let ct = r.header("Content-Type").unwrap_or("").to_owned();
                let mut buf = Vec::new();
                if r.into_reader()
                    .take(20 * 1024 * 1024)
                    .read_to_end(&mut buf)
                    .is_ok()
                    && buf.len() >= 256
                {
                    return Ok((buf, infer_image_ext(&cand, &ct)));
                }
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(format!("下载图片失败 ({url}): {last_err}"))
}

fn extract_prompt_from_tweet(tweet_text: &str) -> Option<String> {
    let text = tweet_text.trim();
    if text.is_empty() {
        return None;
    }
    if let Some(start) = text.find("```") {
        let rest = &text[start + 3..];
        let body = rest.split_once('\n').map(|(_, b)| b).unwrap_or(rest);
        if let Some(end) = body.find("```") {
            let block = body[..end].trim();
            if block.chars().count() >= 20 {
                return Some(block.to_owned());
            }
        }
    }
    for prefix in [
        "prompt:",
        "prompt：",
        "prompts:",
        "提示词:",
        "提示词：",
        "咒语:",
        "咒语：",
    ] {
        let lower = text.to_ascii_lowercase();
        if let Some(idx) = lower.find(prefix) {
            let after = text[idx + prefix.len()..].trim();
            if after.chars().count() >= 15 {
                return Some(after.to_owned());
            }
        }
    }
    let lower = text.to_ascii_lowercase();
    if ["--ar ", "--v ", "--niji", "--style", "--sref", "--cref"]
        .iter()
        .any(|flag| lower.contains(flag))
    {
        return Some(text.to_owned());
    }
    let alpha_count = text.chars().filter(|c| c.is_ascii_alphabetic()).count();
    if text.chars().count() >= 55 && alpha_count * 10 > text.len() * 6 {
        if [
            "lighting",
            "cinematic",
            "portrait",
            "illustration",
            "anime",
            "photorealistic",
            "render",
            "8k",
            "4k",
            "glow",
            "texture",
        ]
        .iter()
        .any(|kw| lower.contains(kw))
        {
            return Some(text.to_owned());
        }
    }
    None
}

struct VisionReverseResult {
    title: String,
    category: String,
    prompt: String,
    prompt_zh: String,
    tags: Vec<String>,
}

fn resolve_vision_endpoint(root: &Path) -> Option<(String, String, String)> {
    if let Some((_, base_url, model, key)) = crate::models::chat_service(root) {
        return Some((base_url, model, key));
    }
    let providers_path = root.join("model-providers.json");
    let text = std::fs::read_to_string(providers_path).ok()?;
    let cfg: Value = serde_json::from_str(&text).ok()?;
    let providers = cfg.get("providers")?.as_array()?;
    let default_id = cfg.get("defaultId").and_then(|v| v.as_str()).unwrap_or("");
    let chosen = providers
        .iter()
        .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(default_id))
        .or_else(|| {
            providers
                .iter()
                .find(|p| p.get("kind").and_then(|v| v.as_str()) == Some("chat"))
        })?;
    let base_url = chosen
        .get("baseUrl")
        .or_else(|| chosen.get("base_url"))
        .and_then(|v| v.as_str())?
        .trim()
        .to_owned();
    if !(base_url.starts_with("http://127.0.0.1") || base_url.starts_with("http://localhost")) {
        return None;
    }
    let model = chosen
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or("auto")
        .trim()
        .to_owned();
    Some((base_url, model, "local".to_owned()))
}

fn reverse_prompt_with_default_model(
    root: &Path,
    img_bytes: &[u8],
    ext: &str,
    tweet_text: &str,
) -> Option<VisionReverseResult> {
    use base64::Engine as _;
    let (base_url, model, key) = resolve_vision_endpoint(root)?;
    let mime = match ext {
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "image/jpeg",
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(img_bytes);
    let data_url = format!("data:{mime};base64,{b64}");
    let sys_prompt = "你是资深 AI 绘画视觉分析师。请分析图片并输出严格 JSON：\
        {\"title\":\"4-12字中文意境标题\",\"category\":\"赤焰|冷色|白紫|鎏金|自选 五选一\",\
        \"prompt\":\"高质量英文绘画提示词(含主体、构图、光线、色调、材质、风格)\",\
        \"promptZh\":\"一句中文画面与光影拆解\",\"tags\":[\"标签1\",\"标签2\",\"标签3\"]}。";
    let mut user_text = "请反推这张图的绘画提示词并归类。".to_owned();
    if !tweet_text.trim().is_empty() {
        let clip: String = tweet_text.trim().chars().take(300).collect();
        user_text.push_str(&format!("\n原帖文字参考：{clip}"));
    }
    let endpoint = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let body = json!({
        "model": model,
        "temperature": 0.3,
        "max_tokens": 2000,
        "messages": [
            { "role": "system", "content": sys_prompt },
            {
                "role": "user",
                "content": [
                    { "type": "text", "text": user_text },
                    { "type": "image_url", "image_url": { "url": data_url } }
                ]
            }
        ]
    });
    let resp = ureq::post(&endpoint)
        .set("Content-Type", "application/json")
        .set("Authorization", &format!("Bearer {key}"))
        .timeout(std::time::Duration::from_secs(30))
        .send_json(body)
        .ok()?;
    let val: Value = resp.into_json().ok()?;
    let raw_content = val
        .get("choices")?
        .as_array()?
        .first()?
        .get("message")?
        .get("content")?
        .as_str()?
        .trim();
    let cleaned =
        if let (Some(s), Some(e)) = (raw_content.find("<think>"), raw_content.find("</think>")) {
            format!("{}{}", &raw_content[..s], &raw_content[e + 8..])
        } else {
            raw_content.to_owned()
        };
    let json_start = cleaned.find('{')?;
    let json_end = cleaned.rfind('}')?;
    let parsed: Value = serde_json::from_str(&cleaned[json_start..=json_end]).ok()?;
    let raw_cat = parsed
        .get("category")
        .and_then(|v| v.as_str())
        .unwrap_or("自选")
        .trim();
    let category = if ["赤焰", "冷色", "白紫", "鎏金", "自选"].contains(&raw_cat) {
        raw_cat.to_owned()
    } else {
        "自选".to_owned()
    };
    let tags = parsed
        .get("tags")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::trim))
                .filter(|s| !s.is_empty())
                .take(5)
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default();
    Some(VisionReverseResult {
        title: parsed
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .chars()
            .take(120)
            .collect(),
        category,
        prompt: parsed
            .get("prompt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned(),
        prompt_zh: parsed
            .get("promptZh")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned(),
        tags,
    })
}

fn handle_x_sync_post(root: &Path, payload: XSyncPayload) -> Result<Value, String> {
    use sha2::{Digest, Sha256};
    let images: Vec<String> = payload
        .images
        .into_iter()
        .map(|u| u.trim().to_owned())
        .filter(|u| u.starts_with("http"))
        .take(9)
        .collect();
    if images.is_empty() {
        return Err("未收到有效的图片 URL".to_owned());
    }
    let source_url = normalize_source(&payload.source_url).unwrap_or_default();
    let uploads_dir = root.join("assets").join("uploads");
    std::fs::create_dir_all(&uploads_dir).map_err(|e| format!("创建上传目录失败：{e}"))?;

    let mut downloaded = Vec::new();
    for img_url in &images {
        let (bytes, ext) = download_x_image(img_url)?;
        let mut hasher = Sha256::new();
        hasher.update(format!("{source_url}|{img_url}").as_bytes());
        let hex: String = hasher
            .finalize()
            .iter()
            .take(8)
            .map(|b| format!("{b:02x}"))
            .collect();
        let entry_id = format!("x-sync-{hex}");
        let dest = uploads_dir.join(format!("inspiration-{entry_id}.{ext}"));
        std::fs::write(&dest, &bytes).map_err(|e| format!("写入图片失败：{e}"))?;
        downloaded.push((entry_id, dest, bytes, ext));
    }

    let extracted_prompt = extract_prompt_from_tweet(&payload.notes);
    let mut prompt_mode = if extracted_prompt.is_some() {
        "tweet-prompt"
    } else {
        "image-only"
    };
    let mut category = if payload.category.trim().is_empty() {
        "自选".to_owned()
    } else {
        payload.category.trim().chars().take(40).collect()
    };
    let mut tags: Vec<String> = payload
        .tags
        .into_iter()
        .map(|t| t.trim().chars().take(40).collect::<String>())
        .filter(|t| !t.is_empty())
        .collect();
    if !tags.iter().any(|t| t == "X同步") {
        tags.insert(0, "X同步".to_owned());
    }

    let vision = if extracted_prompt.is_none() {
        downloaded
            .first()
            .and_then(|(_, _, bytes, ext)| {
                reverse_prompt_with_default_model(root, bytes, ext, &payload.notes)
            })
            .filter(|v| !v.prompt.is_empty())
    } else {
        None
    };

    if let Some(ref v) = vision {
        prompt_mode = "ai-vision";
        category = v.category.clone();
        for vt in &v.tags {
            if !tags.iter().any(|t| t == vt) {
                tags.push(vt.clone());
            }
        }
    }
    match prompt_mode {
        "tweet-prompt" => tags.push("自带提示词".to_owned()),
        "ai-vision" => tags.push("AI反推提示词".to_owned()),
        _ => tags.push("纯图风格参考".to_owned()),
    }

    let total = downloaded.len();
    let mut saved_entries = Vec::new();
    for (idx, (entry_id, dest, _, _)) in downloaded.into_iter().enumerate() {
        let base_title = vision
            .as_ref()
            .map(|v| v.title.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                let t = payload.title.trim();
                if t.is_empty() { None } else { Some(t) }
            })
            .unwrap_or("X 灵感收藏");
        let title = if total > 1 {
            format!("{base_title} ({}/{total})", idx + 1)
        } else {
            base_title.to_owned()
        };

        let mut notes_parts = Vec::new();
        if let Some(ref p) = extracted_prompt {
            notes_parts.push(format!("【原帖提示词】\n{p}"));
        } else if let Some(ref v) = vision {
            notes_parts.push(format!("【AI 视觉反推提示词】\n{}", v.prompt));
            if !v.prompt_zh.is_empty() {
                notes_parts.push(format!("【画面拆解】{}", v.prompt_zh));
            }
        } else {
            notes_parts.push("【纯图风格参考】原帖未附带提示词，可在云章「美图」中直接点「选为参考」做视觉风格参考。".to_owned());
        }
        if !payload.author.trim().is_empty() {
            notes_parts.push(format!("作者：{}", payload.author.trim()));
        }
        if !payload.notes.trim().is_empty()
            && extracted_prompt.as_deref() != Some(payload.notes.trim())
        {
            notes_parts.push(format!("原帖内容：{}", payload.notes.trim()));
        }

        let entry = ImageInspiration {
            id: entry_id,
            title,
            category: category.clone(),
            source_url: source_url.clone(),
            notes: notes_parts.join("\n\n"),
            tags: tags.clone(),
            image_path: dest.to_string_lossy().into_owned(),
            created_at: 0,
            updated_at: 0,
        };
        upsert(root, entry.clone())?;
        saved_entries.push(entry);
    }

    Ok(json!({
        "ok": true,
        "savedCount": saved_entries.len(),
        "promptMode": prompt_mode,
        "entries": saved_entries,
    }))
}

fn write_x_sync_json(mut stream: std::net::TcpStream, status: u16, body: &Value) {
    use std::io::Write;
    let raw = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        _ => "Not Found",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nConnection: close\r\n\r\n",
        raw.len()
    );
    let _ = stream.write_all(head.as_bytes());
    if status != 204 {
        let _ = stream.write_all(&raw);
    }
}

fn handle_x_sync_conn(stream: std::net::TcpStream, root: &Path) {
    use std::io::{BufRead, BufReader, Read};
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(30)));
    let Ok(cloned) = stream.try_clone() else {
        return;
    };
    let mut reader = BufReader::new(cloned);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() || request_line.is_empty() {
        return;
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/");
    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() || line.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse().unwrap_or(0);
            }
        }
    }
    if method == "OPTIONS" {
        write_x_sync_json(stream, 204, &json!({}));
        return;
    }
    if method == "GET" && path.trim_end_matches('/') == "/health" {
        let count = load(root).items.len();
        write_x_sync_json(
            stream,
            200,
            &json!({ "ok": true, "builtin": true, "count": count }),
        );
        return;
    }
    if method == "POST" && path.trim_end_matches('/') == "/sync" {
        if content_length == 0 || content_length > 2 * 1024 * 1024 {
            write_x_sync_json(
                stream,
                400,
                &json!({ "ok": false, "error": "Invalid payload size" }),
            );
            return;
        }
        let mut buf = vec![0u8; content_length];
        if reader.read_exact(&mut buf).is_err() {
            write_x_sync_json(
                stream,
                400,
                &json!({ "ok": false, "error": "Failed to read body" }),
            );
            return;
        }
        let parsed: Result<XSyncPayload, _> = serde_json::from_slice(&buf);
        match parsed {
            Ok(payload) => match handle_x_sync_post(root, payload) {
                Ok(res) => write_x_sync_json(stream, 200, &res),
                Err(err) => write_x_sync_json(stream, 400, &json!({ "ok": false, "error": err })),
            },
            Err(err) => write_x_sync_json(
                stream,
                400,
                &json!({ "ok": false, "error": format!("JSON 无效：{err}") }),
            ),
        }
        return;
    }
    write_x_sync_json(stream, 404, &json!({ "ok": false, "error": "Not found" }));
}

/// 对已收藏的美图条目调用默认多模态模型反推绘画提示词并更新记录。
pub fn reverse_prompt_for_entry(root: &Path, id: &str) -> Result<Value, String> {
    let store = load(root);
    let mut entry = store
        .items
        .into_iter()
        .find(|it| it.id == id.trim())
        .ok_or_else(|| "找不到这张美图记录".to_owned())?;
    let bytes = std::fs::read(&entry.image_path)
        .map_err(|_| "该图片文件不在本地目录，暂不支持反推".to_owned())?;
    let ext = Path::new(&entry.image_path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("jpg");
    let vision = reverse_prompt_with_default_model(root, &bytes, ext, &entry.notes)
        .filter(|v| !v.prompt.is_empty())
        .ok_or_else(|| {
            "当前默认对话模型未返回有效的视觉反推提示词，请确认多模态模型已连接。".to_owned()
        })?;

    if !vision.title.is_empty() {
        entry.title = vision.title;
    }
    entry.category = vision.category;
    entry.tags.retain(|t| t != "纯图风格参考");
    for vt in vision.tags {
        if !entry.tags.iter().any(|t| t == &vt) {
            entry.tags.push(vt);
        }
    }
    if !entry.tags.iter().any(|t| t == "AI反推提示词") {
        entry.tags.push("AI反推提示词".to_owned());
    }
    let mut parts = vec![format!("【AI 视觉反推提示词】\n{}", vision.prompt)];
    if !vision.prompt_zh.is_empty() {
        parts.push(format!("【画面拆解】{}", vision.prompt_zh));
    }
    if !entry.notes.trim().is_empty() && !entry.notes.contains("【AI 视觉反推提示词】") {
        parts.push(entry.notes.trim().to_owned());
    }
    entry.notes = parts.join("\n\n");
    upsert(root, entry)
}

/// 在桌面端进程内启动 X 一键同步美图本地监听（127.0.0.1:18421），无需单独起 .bat。
pub fn spawn_x_sync_server(root: PathBuf) {
    let _ = std::thread::Builder::new()
        .name("x-meitu-sync".to_owned())
        .spawn(move || {
            let Ok(listener) = std::net::TcpListener::bind(("127.0.0.1", X_SYNC_PORT)) else {
                log::warn!("X 同步美图端口 127.0.0.1:{X_SYNC_PORT} 已被占用，跳过内置监听");
                return;
            };
            log::info!("X 同步美图内置服务已启动：http://127.0.0.1:{X_SYNC_PORT}");
            for stream in listener.incoming().flatten() {
                let root_clone = root.clone();
                std::thread::spawn(move || handle_x_sync_conn(stream, &root_clone));
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upgrade_x_image_candidates_prefers_orig_then_large() {
        let cands =
            upgrade_x_image_candidates("https://pbs.twimg.com/media/Abc123?format=png&name=small");
        assert_eq!(cands.len(), 3);
        assert!(cands[0].contains("name=orig"));
        assert!(cands[1].contains("name=large"));
    }

    #[test]
    fn extract_prompt_from_tweet_handles_prompt_and_plain_text() {
        let p =
            extract_prompt_from_tweet("Prompt: neon cyberpunk alley, rain reflections --ar 3:4");
        assert!(p.as_deref().unwrap_or("").contains("neon cyberpunk alley"));
        assert!(extract_prompt_from_tweet("今天画的一张图").is_none());
    }

    #[test]
    fn resolve_vision_endpoint_falls_back_to_loopback_provider() {
        let dir =
            std::env::temp_dir().join(format!("yuncai-vision-fallback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("model-providers.json"),
            r#"{"defaultId":"m1","providers":[{"id":"m1","kind":"chat","baseUrl":"http://127.0.0.1:3425/v1","model":"auto/deepseek"}]}"#,
        )
        .unwrap();
        let resolved = resolve_vision_endpoint(&dir).unwrap();
        assert_eq!(resolved.0, "http://127.0.0.1:3425/v1");
        assert_eq!(resolved.1, "auto/deepseek");
        assert_eq!(resolved.2, "local");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
