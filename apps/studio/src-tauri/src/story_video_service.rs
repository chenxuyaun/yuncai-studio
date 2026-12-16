//! 云章 Story-to-Video OS P1 生产服务编排层。
//!
//! 职责：
//! 1. 桥接 `crates/yz-story-video`（28 张表 SQLite WAL + Commit Barrier + Outbox + L1 JEV）
//!    与云章现有能力：多参考图生图（Seedream 4.5 / Muse / Mock）、商业视频协议
//!    （火山方舟 Seedance / 硅基流动 Wan2.2-14B / Muse）、LLM 结构化拆剧、SHA-256 CAS
//!    与 FFmpeg 媒体观测/拼接导出。
//! 2. 严格遵守“诚实能力与零静默降级”原则：
//!    - LLM 不可用时显式标注 `generationSource: "deterministic_fallback"`；
//!    - 仅在显式演练模式（`YZ_FORCE_MOCK=1` 或 `provider_mode::is_mock`）下生成测试短片；
//!    - 所有生成成片必须经 FFmpeg 抽首/中/尾帧并计算真实帧差（`mean_frame_l1_delta`）
//!      进入 `Observed → JEV Reviewed → Story Commit Barrier → Committed` 闭环。

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};

use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use yz_kernel::{ImageJobRequest, ImageOperation, UserData};
use yz_story_video::compiler::{
    ReferencePackOverrides, assemble_reference_pack, assemble_reference_pack_with_overrides,
    compile_shot_prompts,
};
use yz_story_video::engine::{
    NewTakeInput, activate_asset_version, commit_shot_take, dispatch_outbox, load_reference_pack,
    load_shot, load_take, reconcile_on_startup, record_take_generated, record_take_observed,
    record_take_reviewed, rollback_shot_commit, upsert_asset_story_state,
};
use yz_story_video::experience::{
    ExperienceRule, create_candidate_experience, delete_experience, list_experiences,
    update_experience_status,
};
use yz_story_video::fixture::seed_golden_12_shot_story;
use yz_story_video::jev::{
    DEFAULT_MAX_AUTO_RETRIES, ExternalTierSignals, audit_shot_before_generation_with_tiers,
    build_l2_question_pack, build_l2_systemone_questions, make_jev_finding,
    review_observed_take_with_tiers,
};
use yz_story_video::models::{
    AdaptationPolicy, AssetCanonicalSpec, AssetVisualSlot, DslAudioSpec, DslCameraSpec,
    DslCastItem, DslDialogueLine, DslLightingSpec, DslLocationRef, DslPropRef, DslTransitionSpec,
    FindingSeverity, JevDomain, JevFinding, JevReport, JevStage, MediaObservation, RepairAction,
    RepairPlan, ShotLifecycleState, ShotRecord, StoryBible, StoryFilmDsl, TakeLifecycleState,
    TakeRecord, new_prefixed_id, now_ms,
};
use yz_story_video::nkg::{
    add_event_causal_edge, query_nkg_snapshot, upsert_character_knowledge, upsert_nkg_relation,
};
use yz_story_video::providers::{
    DEFAULT_SILICONFLOW_WAN_I2V_MODEL, DEFAULT_VOLCENGINE_SEEDANCE_MODEL, PROTOCOL_MUSE_VIDEO,
    PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE, PROTOCOL_VOLCENGINE_SEEDREAM,
    SiliconFlowWanConfig, VideoGenerateRequest, VideoPollOutcome, VideoReferenceInput,
    VolcengineSeedanceConfig, all_provider_capabilities, detect_video_protocol,
    download_video_verified, encode_image_file_as_data_uri, is_valid_video_magic, seedance_poll,
    seedance_submit, siliconflow_poll, siliconflow_submit,
};
use yz_story_video::schema::StoryVideoDb;

static DB_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn lock_db() -> std::sync::MutexGuard<'static, ()> {
    DB_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

fn open_db(root: &Path) -> Result<StoryVideoDb, String> {
    StoryVideoDb::open_under_data_root(root)
}

fn is_mock_mode(root: &Path) -> bool {
    matches!(
        std::env::var("YZ_FORCE_MOCK").as_deref(),
        Ok("1") | Ok("true")
    ) || crate::provider_mode::is_mock(root)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// 将 CAS 哈希解析为可供前端 `saiosAssetUrl` 加载的本地绝对路径（图片走 `assets/cas`，视频走 `videos/cas`，音频走 `music-exports/cas`）。
fn resolve_cas_path(root: &Path, sha: &str) -> Option<String> {
    let clean = sha.trim();
    if clean.is_empty() {
        return None;
    }
    if let Ok(Some(meta)) = crate::design_db::get_asset(root, clean) {
        if Path::new(&meta.file_path).is_file() {
            return Some(meta.file_path);
        }
    }
    let video_cas = root.join("videos").join("cas").join(format!("{clean}.mp4"));
    if video_cas.is_file() {
        return Some(video_cas.to_string_lossy().into_owned());
    }
    for ext in ["mp3", "wav", "ogg", "m4a"] {
        let audio_cas = root
            .join("music-exports")
            .join("cas")
            .join(format!("{clean}.{ext}"));
        if audio_cas.is_file() {
            return Some(audio_cas.to_string_lossy().into_owned());
        }
    }
    None
}

/// 将对白/配音音频字节原子落盘到 `<data_root>/music-exports/cas/<sha256>.<ext>`（复用受控媒体根）。
fn store_audio_cas_bytes(
    root: &Path,
    bytes: &[u8],
    ext: &str,
) -> Result<(String, PathBuf), String> {
    if bytes.is_empty() {
        return Err("音频字节为空，拒绝落盘".to_owned());
    }
    let clean_ext = match ext.to_ascii_lowercase().as_str() {
        "wav" => "wav",
        "ogg" => "ogg",
        "m4a" => "m4a",
        _ => "mp3",
    };
    let sha = sha256_hex(bytes);
    let dir = root.join("music-exports").join("cas");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建音频 CAS 目录失败：{e}"))?;
    let dest = dir.join(format!("{sha}.{clean_ext}"));
    if !dest.exists() {
        let tmp = dir.join(format!("{sha}.{clean_ext}.tmp"));
        std::fs::write(&tmp, bytes).map_err(|e| format!("写入音频临时文件失败：{e}"))?;
        std::fs::rename(&tmp, &dest).map_err(|e| format!("落盘音频 CAS 文件失败：{e}"))?;
    }
    Ok((sha, dest))
}

/// 将真实 MP4 字节原子落盘到 `<data_root>/videos/cas/<sha256>.mp4` 并校验容器魔数。
fn store_video_cas_from_file(root: &Path, src_path: &Path) -> Result<(String, PathBuf), String> {
    let bytes = std::fs::read(src_path)
        .map_err(|e| format!("读取视频成片失败（{}）：{e}", src_path.display()))?;
    if !is_valid_video_magic(&bytes) {
        return Err("视频文件未通过 MP4/WebM 容器魔数校验".to_owned());
    }
    let sha = sha256_hex(&bytes);
    let dir = root.join("videos").join("cas");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建视频 CAS 目录失败：{e}"))?;
    let dest = dir.join(format!("{sha}.mp4"));
    if !dest.exists() {
        let tmp = dir.join(format!("{sha}.mp4.tmp"));
        std::fs::write(&tmp, &bytes).map_err(|e| format!("写入视频 CAS 临时文件失败：{e}"))?;
        std::fs::rename(&tmp, &dest).map_err(|e| format!("落盘视频 CAS 文件失败：{e}"))?;
    }
    Ok((sha, dest))
}

fn collect_provider_runtime_status(root: &Path) -> Value {
    let mock = is_mock_mode(root);
    let image_svc = crate::models::image_service(root);
    let seedance = crate::models::provider_by_host_with_key(
        root,
        "volces.com",
        DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
    );
    let siliconflow = crate::models::provider_by_host_with_key(
        root,
        "siliconflow",
        DEFAULT_SILICONFLOW_WAN_I2V_MODEL,
    );
    let muse = crate::resolve_muse_video_config(root);
    let chat = crate::models::chat_service(root);
    let speech = crate::models::speech_service(root);
    let jev = crate::jev::state_of(root);

    json!({
        "mockMode": mock,
        "chatConfigured": chat.is_some(),
        "chatModel": chat.as_ref().map(|c| c.2.clone()),
        "imageConfigured": mock || image_svc.is_some(),
        "imageProviderLabel": if mock { Some("本地演练生图 (Mock)".to_owned()) } else { image_svc.as_ref().map(|s| format!("{} ({})", s.0, s.2)) },
        "speechConfigured": mock || speech.is_some(),
        "speechProviderLabel": if mock { Some("本地演练配音 (FFmpeg WAV)".to_owned()) } else { speech.as_ref().map(|s| format!("{} ({})", s.0, if s.3.trim().is_empty() { &s.2 } else { &s.3 })) },
        "jevConfigured": jev.configured && jev.enabled,
        "videoEngines": [
            {
                "id": PROTOCOL_VOLCENGINE_SEEDANCE,
                "label": "火山方舟 Seedance",
                "configured": seedance.is_some(),
                "model": seedance.as_ref().map(|s| s.model.clone()).unwrap_or_else(|| DEFAULT_VOLCENGINE_SEEDANCE_MODEL.to_owned()),
                "note": if seedance.is_some() { "已配置火山方舟 Seedance 视频服务" } else { "需在系统设置 → 模型中心配置火山方舟视频服务" },
            },
            {
                "id": PROTOCOL_SILICONFLOW_WAN,
                "label": "硅基流动 Wan2.2-14B",
                "configured": siliconflow.is_some(),
                "model": siliconflow.as_ref().map(|s| s.model.clone()).unwrap_or_else(|| DEFAULT_SILICONFLOW_WAN_I2V_MODEL.to_owned()),
                "note": if siliconflow.is_some() { "已配置硅基流动 Wan2.2 视频服务" } else { "需在系统设置 → 模型中心配置硅基流动视频服务" },
            },
            {
                "id": PROTOCOL_MUSE_VIDEO,
                "label": muse.as_ref().map(|m| m.label.clone()).unwrap_or_else(|| "Muse / OpenAI 视频".to_owned()),
                "configured": muse.is_some(),
                "model": muse.as_ref().map(|m| m.model.clone()).unwrap_or_else(|| "muse-video".to_owned()),
                "note": if muse.is_some() { "已配置 Muse 视频服务" } else { "未配置 Muse 视频服务" },
            }
        ],
        "capabilities": all_provider_capabilities(),
    })
}

/// 1. 列出全部剧集故事（首次访问自动执行跨重启恢复 + Outbox 消费）。
pub fn list_stories(root: &Path) -> Result<Value, String> {
    let _guard = lock_db();
    let mut db = open_db(root)?;
    let _ = reconcile_on_startup(&mut db);
    let _ = dispatch_outbox(&mut db);

    let mut stmt = db
        .conn()
        .prepare(
            "SELECT s.story_id, s.project_id, s.title, s.bible_version, s.status, s.created_at, s.updated_at,
                    (SELECT COUNT(*) FROM shots sh WHERE sh.story_id = s.story_id) AS total_shots,
                    (SELECT COUNT(*) FROM shots sh WHERE sh.story_id = s.story_id AND sh.lifecycle_state = 'committed') AS committed_shots,
                    (SELECT COUNT(*) FROM shots sh WHERE sh.story_id = s.story_id AND sh.lifecycle_state = 'stale') AS stale_shots,
                    (SELECT COUNT(*) FROM assets a WHERE a.story_id = s.story_id) AS total_assets
             FROM stories s
             ORDER BY s.updated_at DESC",
        )
        .map_err(|e| format!("查询剧集列表失败：{e}"))?;

    let rows = stmt
        .query_map([], |r| {
            Ok(json!({
                "storyId": r.get::<_, String>(0)?,
                "projectId": r.get::<_, String>(1)?,
                "title": r.get::<_, String>(2)?,
                "bibleVersion": r.get::<_, i64>(3)?,
                "status": r.get::<_, String>(4)?,
                "createdAt": r.get::<_, i64>(5)?,
                "updatedAt": r.get::<_, i64>(6)?,
                "totalShots": r.get::<_, i64>(7)?,
                "committedShots": r.get::<_, i64>(8)?,
                "staleShots": r.get::<_, i64>(9)?,
                "totalAssets": r.get::<_, i64>(10)?,
            }))
        })
        .map_err(|e| format!("读取剧集行失败：{e}"))?;

    let mut stories = Vec::new();
    for r in rows {
        stories.push(r.map_err(|e| e.to_string())?);
    }

    Ok(json!({
        "stories": stories,
        "providers": collect_provider_runtime_status(root),
    }))
}

/// 2. 一键加载 P0 冻结的 12 镜头《雨夜旧书房的银戒》黄金验收剧集。
pub fn seed_golden_story(root: &Path) -> Result<Value, String> {
    let story_id = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        seed_golden_12_shot_story(&mut db)?
    };
    let _ = crate::design_db::set_work_link(
        root,
        &format!("story-video:{story_id}"),
        Some("prj_golden_01"),
        "video-project",
    );
    story_detail(root, &story_id)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFromNovelArgs {
    pub title: String,
    pub novel_text: String,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub visual_style: Option<String>,
    #[serde(default)]
    pub aspect_ratio: Option<String>,
    #[serde(default)]
    pub target_shots: Option<usize>,
    #[serde(default = "default_true")]
    pub use_ai: bool,
    /// 可选：作者在编剧台审核/修改后的结构化影视剧本正文；传入后导演引擎将严格按剧本拆镜
    #[serde(default)]
    pub screenplay_text: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftScreenplayArgs {
    pub title: String,
    pub novel_text: String,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub visual_style: Option<String>,
    #[serde(default)]
    pub target_shots: Option<usize>,
    #[serde(default = "default_true")]
    pub use_ai: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAssetSpecArgs {
    pub story_id: String,
    pub asset_id: String,
    #[serde(default)]
    pub identity_lock_prompt: Option<String>,
    #[serde(default)]
    pub gender: Option<String>,
    #[serde(default)]
    pub voice_id: Option<String>,
}

/// 硅基流动 FunAudioLLM/CosyVoice2-0.5B 官方 8 套内置音色白名单。
const VALID_COSYVOICE_PRESETS: [&str; 8] = [
    "alex", "benjamin", "charles", "david", "anna", "bella", "claire", "diana",
];

fn infer_character_voice(
    explicit_gender: Option<&str>,
    explicit_voice: Option<&str>,
    visual: &str,
    name: &str,
    char_index: usize,
) -> (String, String) {
    let clean_voice = explicit_voice
        .map(str::trim)
        .map(|s| s.rsplit(':').next().unwrap_or(s).to_ascii_lowercase())
        .filter(|s| VALID_COSYVOICE_PRESETS.contains(&s.as_str()));

    let g_raw = explicit_gender.unwrap_or("").trim().to_ascii_lowercase();
    let hay = format!("{name} {visual}");
    let is_female = if g_raw == "female" || g_raw == "f" || g_raw.contains('女') {
        true
    } else if g_raw == "male" || g_raw == "m" || g_raw.contains('男') {
        false
    } else if hay.contains("女性")
        || hay.contains("女精灵")
        || hay.contains("少女")
        || hay.contains("女子")
        || hay.contains("女侠")
        || hay.contains("女主")
        || hay.contains("长发女子")
        || hay.contains("短辫")
        || hay.contains("女孩")
        || hay.contains("女王")
        || hay.contains("公主")
        || hay.contains("她")
    {
        true
    } else {
        false
    };

    let gender = if is_female { "female" } else { "male" }.to_owned();
    let voice_id = clean_voice.unwrap_or_else(|| {
        if is_female {
            let pool = ["anna", "claire", "bella", "diana"];
            pool[char_index % pool.len()].to_owned()
        } else {
            let pool = ["alex", "benjamin", "charles", "david"];
            pool[char_index % pool.len()].to_owned()
        }
    });
    (gender, voice_id)
}

fn default_true() -> bool {
    true
}

/// 清理 LLM 输出中的 `<think>...</think>` 思考块与 Markdown 代码围栏，并执行括号平衡提取 + 轻量容错修复。
fn strip_think_blocks(raw: &str) -> String {
    let mut s = raw.to_owned();
    loop {
        let lower = s.to_ascii_lowercase();
        let Some(start) = lower.find("<think>") else {
            break;
        };
        if let Some(end_rel) = lower[start + 7..].find("</think>") {
            let end = start + 7 + end_rel + 8;
            s.replace_range(start..end, "\n");
        } else {
            // 未闭合思考标签：截掉思考段本身
            s.truncate(start);
            break;
        }
    }
    s
}

fn find_balanced_json_objects(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut results = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            let start = i;
            let mut depth = 0i32;
            let mut in_str = false;
            let mut escape = false;
            while i < bytes.len() {
                let b = bytes[i];
                if in_str {
                    if escape {
                        escape = false;
                    } else if b == b'\\' {
                        escape = true;
                    } else if b == b'"' {
                        in_str = false;
                    }
                } else {
                    match b {
                        b'"' => in_str = true,
                        b'{' => depth += 1,
                        b'}' => {
                            depth -= 1;
                            if depth == 0 {
                                results.push(&text[start..=i]);
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                i += 1;
            }
        }
        i += 1;
    }
    results
}

fn repair_common_llm_json(src: &str) -> String {
    // 1. 将字符串字面量内部的未转义换行替换为 \n，并移除尾逗号（`,}` / `,]`）
    let mut escaped = String::with_capacity(src.len() + 16);
    let mut in_str = false;
    let mut esc = false;
    for ch in src.chars() {
        if in_str {
            if esc {
                escaped.push(ch);
                esc = false;
            } else if ch == '\\' {
                escaped.push(ch);
                esc = true;
            } else if ch == '"' {
                escaped.push(ch);
                in_str = false;
            } else if ch == '\n' {
                escaped.push_str("\\n");
            } else if ch == '\r' {
                // skip raw CR inside string
            } else if ch == '\t' {
                escaped.push_str("\\t");
            } else {
                escaped.push(ch);
            }
        } else {
            if ch == '"' {
                in_str = true;
            }
            escaped.push(ch);
        }
    }

    // 2. 移除对象/数组闭合前的多余尾逗号
    let chars: Vec<char> = escaped.chars().collect();
    let mut out = String::with_capacity(escaped.len());
    let mut idx = 0;
    in_str = false;
    esc = false;
    while idx < chars.len() {
        let ch = chars[idx];
        if in_str {
            out.push(ch);
            if esc {
                esc = false;
            } else if ch == '\\' {
                esc = true;
            } else if ch == '"' {
                in_str = false;
            }
            idx += 1;
            continue;
        }
        if ch == '"' {
            in_str = true;
            out.push(ch);
            idx += 1;
            continue;
        }
        if ch == ',' {
            let mut look = idx + 1;
            while look < chars.len() && chars[look].is_whitespace() {
                look += 1;
            }
            if look < chars.len() && matches!(chars[look], '}' | ']') {
                idx += 1;
                continue;
            }
        }
        out.push(ch);
        idx += 1;
    }
    out
}

fn try_parse_json_obj(candidate: &str) -> Option<Value> {
    let s = candidate.trim();
    if let Ok(v @ Value::Object(_)) = serde_json::from_str::<Value>(s) {
        return Some(v);
    }
    let repaired = repair_common_llm_json(s);
    if let Ok(v @ Value::Object(_)) = serde_json::from_str::<Value>(&repaired) {
        return Some(v);
    }
    None
}

fn extract_json_object(raw: &str) -> Option<Value> {
    let cleaned = strip_think_blocks(raw);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(v) = try_parse_json_obj(trimmed) {
        return Some(v);
    }
    // 优先提取 Markdown 代码围栏中的 JSON 块
    let mut rest = trimmed;
    while let Some(fence_start) = rest.find("```") {
        let after_ticks = &rest[fence_start + 3..];
        let after_lang = after_ticks
            .find('\n')
            .map(|pos| &after_ticks[pos + 1..])
            .unwrap_or(after_ticks);
        if let Some(fence_end) = after_lang.find("```") {
            let block = &after_lang[..fence_end];
            if let Some(v) = try_parse_json_obj(block) {
                return Some(v);
            }
            for obj in find_balanced_json_objects(block) {
                if let Some(v) = try_parse_json_obj(obj) {
                    return Some(v);
                }
            }
            rest = &after_lang[fence_end + 3..];
        } else {
            break;
        }
    }
    // 括号平衡扫描所有顶层对象，优先返回含 shots 字段的有效对象
    let objs = find_balanced_json_objects(trimmed);
    let mut first_valid: Option<Value> = None;
    for obj in objs {
        if let Some(v) = try_parse_json_obj(obj) {
            if v.get("shots").and_then(|s| s.as_array()).is_some() {
                return Some(v);
            }
            if first_valid.is_none() {
                first_valid = Some(v);
            }
        }
    }
    if first_valid.is_some() {
        return first_valid;
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end > start {
        try_parse_json_obj(&trimmed[start..=end])
    } else {
        None
    }
}

fn extract_first_quoted_dialogue(text: &str) -> String {
    for (open, close) in [('“', '”'), ('「', '」'), ('"', '"')] {
        if let Some(s) = text.find(open) {
            let after = &text[s + open.len_utf8()..];
            if let Some(e) = after.find(close) {
                let dlg = after[..e].trim();
                if !dlg.is_empty() && dlg.chars().count() <= 48 {
                    return dlg.to_owned();
                }
            }
        }
    }
    String::new()
}

/// 确定性兜底剧本生成：在离线或演练模式下将小说均匀整理为标准分场影视剧本。
fn build_deterministic_screenplay(title: &str, novel: &str, target_shots: usize) -> Value {
    let chunks: Vec<String> = novel
        .split(['\n', '。', '！', '？'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let total = chunks.len();
    let mut lines: Vec<String> = vec![
        format!("# 影视分场剧本 · {title}"),
        "【场次 1 · 日/阴 · 主故事场景】".to_owned(),
        String::new(),
    ];
    let mut beats: Vec<Value> = Vec::with_capacity(target_shots);
    let shot_cycle = [
        ("establishing", "wide_establishing", "high_angle"),
        ("single_closeup", "medium_closeup", "over_shoulder_left"),
        ("action_beat", "medium_shot", "eye_level"),
        ("insert_prop", "extreme_closeup", "top_down_insert"),
        ("reaction_closeup", "close_up", "over_shoulder_right"),
    ];
    for idx in 0..target_shots {
        let text = if total == 0 {
            format!("剧情节拍 {}", idx + 1)
        } else if total <= target_shots {
            chunks[idx % total].clone()
        } else {
            let start = (idx * total) / target_shots;
            let end = (((idx + 1) * total) / target_shots)
                .max(start + 1)
                .min(total);
            let joined = chunks[start..end].join("。");
            let mut clipped: String = joined.chars().take(90).collect();
            if joined.chars().count() > 90 {
                clipped.push('…');
            }
            clipped
        };
        let dlg = extract_first_quoted_dialogue(&text);
        let (st, fr, ang) = shot_cycle[idx % shot_cycle.len()];
        lines.push(format!("### 拍点 {} [{} / {}]", idx + 1, fr, ang));
        lines.push(format!("- 画面动作：{text}"));
        if !dlg.is_empty() {
            lines.push(format!("- 台词：「{dlg}」"));
        }
        lines.push(String::new());
        beats.push(json!({
            "beatNo": idx + 1,
            "sceneHeading": "场次 1 · 主故事场景",
            "shotType": st,
            "framing": fr,
            "cameraAngle": ang,
            "visualAction": text,
            "dialogue": dlg,
            "speaker": "",
            "emotion": "克制紧张",
            "sfx": "环境风声与脚步声",
            "durationSec": if dlg.is_empty() { 3.5 } else { 4.0 }
        }));
    }
    json!({
        "logline": novel.chars().take(60).collect::<String>(),
        "hookEnding": "悬念骤起，局势彻底逆转",
        "screenplayText": lines.join("\n"),
        "characters": [],
        "beats": beats,
    })
}

/// 2.5 编剧台：将小说原文先改编为可审核/可编辑的结构化影视分场剧本（含角色性别/音色建议与戏剧节拍）。
pub fn draft_screenplay(root: &Path, args: DraftScreenplayArgs) -> Result<Value, String> {
    let novel = args.novel_text.trim();
    if novel.is_empty() {
        return Err("请先输入小说正文，再生成影视剧本。".to_owned());
    }
    let final_title = if args.title.trim().is_empty() {
        novel.chars().take(16).collect::<String>()
    } else {
        args.title.trim().to_owned()
    };
    let genre = args
        .genre
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("悬疑剧情");
    let visual_style = args
        .visual_style
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("电影写实光影，克制叙事构图，35mm胶片质感");
    let target_shots = args.target_shots.unwrap_or(8).clamp(4, 20);

    let mut generation_source = "deterministic_fallback".to_owned();
    let mut fallback_reason: Option<String> = None;
    let mut parsed: Option<Value> = None;

    if args.use_ai && !is_mock_mode(root) && crate::models::chat_service(root).is_some() {
        let sys_prompt = "你是资深影视短剧/漫剧编剧。任务是将网文小说改编为极具画面感与节奏张力的结构化影视剧本。只输出单个合法 JSON 对象，严禁思考块、严禁 Markdown 围栏、严禁 JSON 外文本，字符串内用 \\n 表示换行、用中文弯引号“”。";
        let user_prompt = format!(
            "请将下面小说改编为 1 集约 {target_shots} 个独立镜头节拍（每拍 3~5 秒、每拍只做 1 个清晰核心动作）的影视剧本，题材：{genre}，视觉风格：{visual_style}。\n\
             必须满足：\n\
             1. characters 列出主要角色（1~4人），标明 gender（male|female）、voiceId（男声选 alex/benjamin/charles/david，女声选 anna/bella/claire/diana）及外貌服饰锚点 visual；\n\
             2. screenplayText 用清晰影视剧本格式写出场次、时间、气氛、逐拍【画面】【机位建议】【拟音】【角色：台词（情绪）】，严禁把3个动作硬塞进1拍；\n\
             3. 明确区分单人特写、过肩正反打、高位俯拍/低位仰拍与道具大特写，严格核对每句台词的真实说话人（不要张冠李戴）；\n\
             输出严格 JSON：\n\
             {{\"logline\":\"一句话核心卖点\",\"hookEnding\":\"结尾强悬念钩子\",\"location\":{{\"name\":\"主场景名\",\"visual\":\"纯空镜环境描述（不含人物）\"}},\"characters\":[{{\"name\":\"角色名\",\"gender\":\"female|male\",\"voiceId\":\"anna|alex|...\",\"visual\":\"性别年龄外貌发型服饰随身器物锚点\"}}],\"props\":[{{\"name\":\"道具名\",\"visual\":\"道具视觉锚点\"}}],\"clue\":\"核心伏笔线索\",\"screenplayText\":\"完整可读影视剧本正文（用\\n分段）\",\"beats\":[{{\"beatNo\":1,\"sceneHeading\":\"场次1·外·雾村口\",\"shotType\":\"establishing|two_shot|single_closeup|ots_over_shoulder|insert_prop|reaction_closeup|action_beat\",\"framing\":\"wide_establishing|medium_shot|medium_closeup|close_up|extreme_closeup\",\"cameraAngle\":\"high_angle|low_angle|eye_level|over_shoulder_left|over_shoulder_right|top_down_insert\",\"visualAction\":\"本拍唯一主动作\",\"dialogue\":\"真实台词(可空)\",\"speaker\":\"精准说话人(可空)\",\"emotion\":\"情绪\",\"sfx\":\"拟音音效\",\"durationSec\":4}}]}}\n\n\
             小说正文：\n{novel}"
        );
        let msgs = vec![
            crate::dsh_bridge::ChatMessageInput {
                role: "system".to_owned(),
                content: sys_prompt.to_owned(),
            },
            crate::dsh_bridge::ChatMessageInput {
                role: "user".to_owned(),
                content: user_prompt,
            },
        ];
        let mut last_err = String::new();
        for attempt in 0..2 {
            let call_msgs = if attempt == 0 {
                msgs.clone()
            } else {
                let mut retry = msgs.clone();
                retry.push(crate::dsh_bridge::ChatMessageInput {
                    role: "user".to_owned(),
                    content: "上一轮 JSON 格式无效。请直接输出以 `{` 开头 `}` 结尾的合法紧凑 JSON，包含 logline、characters、screenplayText 和 beats 数组。".to_owned(),
                });
                retry
            };
            match crate::dsh_bridge::chat_complete_v2_blocking(
                root,
                &call_msgs,
                None,
                None,
                Some(4096),
                Some(if attempt == 0 { 0.35 } else { 0.1 }),
            ) {
                Ok(resp) => {
                    if let Some(val) = extract_json_object(&resp.content) {
                        let has_text = val
                            .get("screenplayText")
                            .and_then(|v| v.as_str())
                            .is_some_and(|s| !s.trim().is_empty());
                        let has_beats = val
                            .get("beats")
                            .and_then(|v| v.as_array())
                            .is_some_and(|a| !a.is_empty());
                        if has_text || has_beats {
                            parsed = Some(val);
                            generation_source = "llm".to_owned();
                            fallback_reason = None;
                            break;
                        } else {
                            last_err = "剧本模型输出缺少 screenplayText/beats".to_owned();
                        }
                    } else {
                        last_err = "剧本模型未返回合法 JSON".to_owned();
                    }
                }
                Err(err) => {
                    last_err = format!("剧本模型调用失败（{err}）");
                }
            }
        }
        if parsed.is_none() && !last_err.is_empty() {
            fallback_reason = Some(format!("{last_err}，已回退本地结构化剧本草稿"));
        }
    } else if !args.use_ai {
        fallback_reason = Some("用户关闭 AI，生成本地结构化剧本草稿".to_owned());
    } else if is_mock_mode(root) {
        fallback_reason = Some("本地演练模式：生成确定性剧本草稿".to_owned());
    } else {
        fallback_reason = Some("尚未配置对话模型，生成本地结构化剧本草稿".to_owned());
    }

    let mut result =
        parsed.unwrap_or_else(|| build_deterministic_screenplay(&final_title, novel, target_shots));
    // 归一化角色音色
    if let Some(chars) = result.get_mut("characters").and_then(|v| v.as_array_mut()) {
        for (idx, c) in chars.iter_mut().enumerate() {
            let name = c.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let vis = c.get("visual").and_then(|v| v.as_str()).unwrap_or("");
            let g = c.get("gender").and_then(|v| v.as_str());
            let vid = c.get("voiceId").and_then(|v| v.as_str());
            let (norm_g, norm_v) = infer_character_voice(g, vid, vis, name, idx);
            c["gender"] = Value::String(norm_g);
            c["voiceId"] = Value::String(norm_v);
        }
    }
    // 若 screenplayText 缺失但 beats 存在，拼装可读剧本正文
    let text_empty = result
        .get("screenplayText")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().is_empty())
        .unwrap_or(true);
    if text_empty {
        if let Some(beats) = result.get("beats").and_then(|v| v.as_array()) {
            let mut buf = vec![format!("# 影视分场剧本 · {final_title}"), String::new()];
            for b in beats {
                let no = b.get("beatNo").and_then(|v| v.as_u64()).unwrap_or(1);
                let heading = b
                    .get("sceneHeading")
                    .and_then(|v| v.as_str())
                    .unwrap_or("主场景");
                let fr = b
                    .get("framing")
                    .and_then(|v| v.as_str())
                    .unwrap_or("medium_shot");
                let ang = b
                    .get("cameraAngle")
                    .and_then(|v| v.as_str())
                    .unwrap_or("eye_level");
                let act = b.get("visualAction").and_then(|v| v.as_str()).unwrap_or("");
                let spk = b.get("speaker").and_then(|v| v.as_str()).unwrap_or("");
                let dlg = b.get("dialogue").and_then(|v| v.as_str()).unwrap_or("");
                let sfx = b.get("sfx").and_then(|v| v.as_str()).unwrap_or("");
                buf.push(format!("### 拍点 {no} · {heading} [{fr} / {ang}]"));
                buf.push(format!("- 画面：{act}"));
                if !dlg.is_empty() {
                    buf.push(format!("- 台词（{spk}）：「{dlg}」"));
                }
                if !sfx.is_empty() {
                    buf.push(format!("- 拟音：{sfx}"));
                }
                buf.push(String::new());
            }
            result["screenplayText"] = Value::String(buf.join("\n"));
        }
    }
    result["title"] = Value::String(final_title);
    result["generationSource"] = Value::String(generation_source);
    result["fallbackReason"] = fallback_reason.map(Value::String).unwrap_or(Value::Null);
    Ok(result)
}

/// 确定性兜底拆镜：按全文均匀分段采样覆盖完整起承转合，交替景别/机位，并自动提取段内对白。
fn build_deterministic_shots_even(novel: &str, target_shots: usize) -> Vec<Value> {
    let chunks: Vec<String> = novel
        .split(['\n', '。', '！', '？'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let total = chunks.len();
    let mut out = Vec::with_capacity(target_shots);
    let patterns = [
        (
            "establishing",
            "wide_establishing",
            "high_angle",
            24u32,
            "slow_push_in",
            "高位建立全景，展现空间层次与人物相对关系",
        ),
        (
            "ots_over_shoulder",
            "medium_closeup",
            "over_shoulder_left",
            85u32,
            "static_tension",
            "85mm过左肩正打构图，前景虚化，焦点锁定对面人物表情",
        ),
        (
            "action_beat",
            "medium_shot",
            "eye_level",
            35u32,
            "steady_track",
            "中景跟拍单一核心动作，保持180度轴线",
        ),
        (
            "insert_prop",
            "extreme_closeup",
            "top_down_insert",
            100u32,
            "slow_push_in",
            "垂直微距大特写聚焦关键道具与局部细节",
        ),
        (
            "reaction_closeup",
            "close_up",
            "over_shoulder_right",
            85u32,
            "slow_tilt_up",
            "85mm过右肩反打近景特写，捕捉强烈微表情反应",
        ),
    ];
    for idx in 0..target_shots {
        let text = if total == 0 {
            format!("剧情画面 {}", idx + 1)
        } else if total <= target_shots {
            chunks[idx % total].clone()
        } else {
            let start = (idx * total) / target_shots;
            let end = (((idx + 1) * total) / target_shots)
                .max(start + 1)
                .min(total);
            let joined = chunks[start..end].join("。");
            let mut clipped: String = joined.chars().take(90).collect();
            if joined.chars().count() > 90 {
                clipped.push('…');
            }
            clipped
        };
        let dlg = extract_first_quoted_dialogue(&text);
        let (st, fr, ang, lens, mot, comp) = if idx == 0 {
            patterns[0]
        } else if idx + 1 == target_shots {
            patterns[4]
        } else {
            patterns[1 + ((idx - 1) % (patterns.len() - 1))]
        };
        out.push(json!({
            "purpose": text,
            "shotType": st,
            "framing": fr,
            "cameraAngle": ang,
            "lensMm": lens,
            "composition": comp,
            "cameraMotion": mot,
            "action": text,
            "dialogue": dlg,
            "speaker": "",
            "durationSec": if dlg.is_empty() { 4.0 } else { 4.5 }
        }));
    }
    out
}

struct NovelStoryPlan {
    logline: String,
    hook_ending: String,
    loc_name: String,
    loc_visual: String,
    /// (name, visual, gender, voice_id)
    char_specs: Vec<(String, String, String, String)>,
    prop_specs: Vec<(String, String)>,
    clue_desc: String,
    shot_specs: Vec<Value>,
    stored_screenplay: String,
}

struct StorySkeletonIds {
    story_id: String,
    project_id: String,
    episode_id: String,
    scene_id: String,
    para_id: String,
    loc_asset_id: String,
    char_asset_ids: Vec<(String, String, String)>,
    prop_assets: Vec<(String, String, String, String)>,
    now: i64,
}

#[inline(never)]
fn plan_novel_storyboard_with_llm(
    root: &Path,
    use_ai: bool,
    novel: &str,
    screenplay_input: Option<&str>,
    target_shots: usize,
    genre: &str,
    visual_style: &str,
) -> (Option<Value>, String, Option<String>) {
    let mut generation_source = "deterministic_fallback".to_owned();
    let mut fallback_reason: Option<String> = None;
    let mut ai_plan: Option<Value> = None;

    if use_ai && !is_mock_mode(root) && crate::models::chat_service(root).is_some() {
        let sys_prompt = "你是电影级 AI 短剧总导演与视听分镜引擎。必须严格遵守电影视听语言（正反打、过肩镜、高低俯仰拍、单人特写、道具大特写、180度轴线、每镜仅1个清晰主动作）。只输出单个合法 JSON 对象：严禁思考过程、严禁 Markdown 围栏、严禁 JSON 外文本，字符串内不换行，引号用中文弯引号“”。";
        let source_block = if let Some(sp) = screenplay_input {
            format!(
                "【作者审核通过的影视剧本（请严格按剧本节拍、情绪与台词拆解分镜）】：\n{sp}\n\n【原著小说参考】：\n{novel}"
            )
        } else {
            format!("【小说正文（请先在脑中改编为紧凑影视剧本，再拆解为电影分镜）】：\n{novel}")
        };
        let user_prompt = format!(
            "请把下面的素材拆解为恰好 {target_shots} 个极具电影感的连续短镜头（每镜 3~5 秒），题材：{genre}，视觉风格：{visual_style}。\n\
             铁律（必须严格执行，违者判废）：\n\
             1. characters 列出主要角色（1~4人），每人必须含 gender（male|female）、voiceId（男声从 alex/benjamin/charles/david 选、女声从 anna/bella/claire/diana 选，男女绝对不能混用）以及明确的外貌/年龄/发型/服饰视觉锚点 visual；\n\
             2. location.visual 必须是纯环境空镜描述（严禁出现人物）；props 数组列出 1~3 个核心道具（如武器、账本等）；\n\
             3. 【严禁每镜都是双人平视面对面站桩！】shots 必须丰富交替使用不同景别与机位：开场用建立全景/高位俯拍或低位仰拍（如树枝上俯视 vs 地面仰视）；对话对峙必须用单人近景特写（castNames 只写 1 人）或过肩正反打（over_shoulder_left / over_shoulder_right，85mm）；关键文字/手背暗纹/武器细节必须切纯道具大特写插入镜（shotType=insert_prop, framing=extreme_closeup, cameraAngle=top_down_insert, castNames=[]）；\n\
             4. 每镜只安排 1 个清晰可视的主动作（不要把 3 个事件塞进 1 镜）；如该镜有 2 人出镜，分别写出 primaryAction 与 secondaryAction；propNames 只填本镜真实出现的道具名；\n\
             5. 对白 speaker 必须精确核对原著/剧本归属（严禁张冠李戴），无对白则 dialogue 与 speaker 均留空。\n\
             输出严格 JSON：\n\
             {{\"logline\":\"一句话梗概\",\"hookEnding\":\"集尾钩子\",\"location\":{{\"name\":\"主场景名\",\"visual\":\"纯环境空镜视觉描述（无人物）\"}},\"characters\":[{{\"name\":\"角色名\",\"gender\":\"female|male\",\"voiceId\":\"anna|alex|...\",\"visual\":\"性别年龄外貌发型服装固定锚点\"}}],\"props\":[{{\"name\":\"道具名\",\"visual\":\"道具视觉锚点\"}}],\"clue\":\"核心伏笔线索\",\"shots\":[{{\"purpose\":\"本镜叙事目的\",\"shotType\":\"establishing|two_shot|single_closeup|ots_over_shoulder|insert_prop|reaction_closeup|action_beat\",\"framing\":\"extreme_wide|wide_establishing|medium_shot|medium_closeup|close_up|extreme_closeup\",\"cameraAngle\":\"high_angle|low_angle|eye_level|over_shoulder_left|over_shoulder_right|dutch_angle|top_down_insert\",\"lensMm\":85,\"composition\":\"具体电影构图说明（如：85mm越过右肩前景虚化聚焦左方人物特写）\",\"cameraMotion\":\"slow_push_in|steady_track|slow_tilt_up|pull_out|static_tension\",\"castNames\":[\"仅填本镜画内出镜角色，单人特写只填1人，道具特写填[]\"],\"primaryAction\":\"本镜唯一主体的具象起始与持续动作\",\"secondaryAction\":\"第二角色具体反应姿态(双人镜必填，否则留空)\",\"propNames\":[\"本镜可见道具名\"],\"dialogue\":\"本镜台词(可空)\",\"speaker\":\"精准说话角色名(可空)\",\"emotion\":\"人物微表情情绪\",\"sfx\":\"本镜拟音音效\",\"durationSec\":4}}]}}\n\n\
             {source_block}"
        );
        let msgs = vec![
            crate::dsh_bridge::ChatMessageInput {
                role: "system".to_owned(),
                content: sys_prompt.to_owned(),
            },
            crate::dsh_bridge::ChatMessageInput {
                role: "user".to_owned(),
                content: user_prompt,
            },
        ];
        let mut last_err = String::new();
        for attempt in 0..2 {
            let call_msgs = if attempt == 0 {
                msgs.clone()
            } else {
                let mut retry_msgs = msgs.clone();
                retry_msgs.push(crate::dsh_bridge::ChatMessageInput {
                    role: "user".to_owned(),
                    content: "上一轮输出不是合法 JSON。请直接以 `{` 开头、以 `}` 结尾输出紧凑合法的单行 JSON 对象，不要包含任何解释或 ``` 围栏，确保包含 characters、props、shots（含 framing/cameraAngle/castNames/primaryAction）。".to_owned(),
                });
                retry_msgs
            };
            let temp = if attempt == 0 { 0.3 } else { 0.1 };
            match crate::dsh_bridge::chat_complete_v2_blocking(
                root,
                &call_msgs,
                None,
                None,
                Some(6144),
                Some(temp),
            ) {
                Ok(resp) => {
                    if let Some(parsed) = extract_json_object(&resp.content) {
                        if parsed
                            .get("shots")
                            .and_then(|v| v.as_array())
                            .is_some_and(|a| !a.is_empty())
                        {
                            ai_plan = Some(parsed);
                            generation_source = "llm".to_owned();
                            fallback_reason = None;
                            break;
                        } else {
                            last_err = "模型输出缺少 shots 数组".to_owned();
                        }
                    } else {
                        let preview: String = resp.content.trim().chars().take(80).collect();
                        last_err = format!("模型未返回可解析 JSON（片段：{preview}）");
                    }
                }
                Err(err) => {
                    last_err = format!("对话模型调用失败（{err}）");
                }
            }
        }
        if ai_plan.is_none() && !last_err.is_empty() {
            fallback_reason = Some(format!("{last_err}，已按全文均匀分段回退确定性拆镜"));
        }
    } else if !use_ai {
        fallback_reason = Some("用户选择快速确定性拆镜".to_owned());
    } else if is_mock_mode(root) {
        fallback_reason = Some("当前处于本地演练模式，使用确定性拆镜".to_owned());
    } else {
        fallback_reason = Some("尚未配置对话模型，使用确定性拆镜".to_owned());
    }

    (ai_plan, generation_source, fallback_reason)
}

#[inline(never)]
fn parse_novel_story_plan(
    ai_plan: Option<&Value>,
    final_title: &str,
    novel: &str,
    screenplay_input: Option<&str>,
    visual_style: &str,
    target_shots: usize,
) -> NovelStoryPlan {
    let logline = ai_plan
        .and_then(|p| p.get("logline").and_then(|v| v.as_str()))
        .map(str::to_owned)
        .unwrap_or_else(|| novel.chars().take(80).collect());
    let hook_ending = ai_plan
        .and_then(|p| p.get("hookEnding").and_then(|v| v.as_str()))
        .unwrap_or("")
        .trim()
        .to_owned();

    let loc_name = ai_plan
        .and_then(|p| p.pointer("/location/name").and_then(|v| v.as_str()))
        .unwrap_or("主故事场景")
        .to_owned();
    let loc_visual = ai_plan
        .and_then(|p| p.pointer("/location/visual").and_then(|v| v.as_str()))
        .unwrap_or(visual_style)
        .to_owned();

    // (name, visual, gender, voice_id)
    let mut char_specs: Vec<(String, String, String, String)> = ai_plan
        .and_then(|p| p.get("characters").and_then(|v| v.as_array()))
        .map(|arr| {
            arr.iter()
                .take(4)
                .enumerate()
                .filter_map(|(ci, c)| {
                    let name = c.get("name")?.as_str()?.trim();
                    if name.is_empty() {
                        return None;
                    }
                    let vis = c
                        .get("visual")
                        .and_then(|v| v.as_str())
                        .unwrap_or("写实电影角色形象，自然光影")
                        .trim();
                    let g = c.get("gender").and_then(|v| v.as_str());
                    let vid = c.get("voiceId").and_then(|v| v.as_str());
                    let (norm_g, norm_v) = infer_character_voice(g, vid, vis, name, ci);
                    Some((name.to_owned(), vis.to_owned(), norm_g, norm_v))
                })
                .collect()
        })
        .unwrap_or_default();
    if char_specs.is_empty() {
        let (g, v) = infer_character_voice(None, None, visual_style, "主角", 0);
        char_specs.push((
            "主角".to_owned(),
            format!("故事主角，写实电影形象，{visual_style}"),
            g,
            v,
        ));
    }

    // 多道具解析：优先读取 props 数组，同时向后兼容旧单数 prop 对象
    let mut prop_specs: Vec<(String, String)> = ai_plan
        .and_then(|p| p.get("props").and_then(|v| v.as_array()))
        .map(|arr| {
            arr.iter()
                .take(3)
                .filter_map(|pr| {
                    let name = pr.get("name")?.as_str()?.trim();
                    if name.is_empty() {
                        return None;
                    }
                    let vis = pr
                        .get("visual")
                        .and_then(|v| v.as_str())
                        .unwrap_or("关键剧情道具，精细电影质感")
                        .trim();
                    Some((name.to_owned(), vis.to_owned()))
                })
                .collect()
        })
        .unwrap_or_default();
    if prop_specs.is_empty() {
        if let Some(pname) = ai_plan
            .and_then(|p| p.pointer("/prop/name").and_then(|v| v.as_str()))
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let pvis = ai_plan
                .and_then(|p| p.pointer("/prop/visual").and_then(|v| v.as_str()))
                .unwrap_or("关键剧情道具，精细质感");
            prop_specs.push((pname.to_owned(), pvis.to_owned()));
        }
    }

    let clue_desc = ai_plan
        .and_then(|p| p.get("clue").and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("串联全集的核心悬念线索")
        .to_owned();

    let shot_specs: Vec<Value> = if let Some(arr) = ai_plan
        .and_then(|p| p.get("shots").and_then(|v| v.as_array()))
        .filter(|a| !a.is_empty())
    {
        arr.iter().take(20).cloned().collect()
    } else {
        build_deterministic_shots_even(screenplay_input.unwrap_or(novel), target_shots)
    };

    let stored_screenplay = screenplay_input.map(str::to_owned).unwrap_or_else(|| {
        let mut lines = vec![
            format!("# 影视分场剧本 · {final_title}"),
            format!("> {logline}"),
            String::new(),
        ];
        for (i, s) in shot_specs.iter().enumerate() {
            let fr = s
                .get("framing")
                .and_then(|v| v.as_str())
                .unwrap_or("medium_shot");
            let ang = s
                .get("cameraAngle")
                .and_then(|v| v.as_str())
                .unwrap_or("eye_level");
            let act = s
                .get("primaryAction")
                .or_else(|| s.get("action"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let spk = s.get("speaker").and_then(|v| v.as_str()).unwrap_or("");
            let dlg = s.get("dialogue").and_then(|v| v.as_str()).unwrap_or("");
            let sfx = s.get("sfx").and_then(|v| v.as_str()).unwrap_or("");
            lines.push(format!("### 镜 {} [{fr} / {ang}]", i + 1));
            if !act.is_empty() {
                lines.push(format!("- 画面：{act}"));
            }
            if !dlg.is_empty() {
                lines.push(format!("- 台词（{spk}）：「{dlg}」"));
            }
            if !sfx.is_empty() {
                lines.push(format!("- 拟音：{sfx}"));
            }
            lines.push(String::new());
        }
        lines.join("\n")
    });

    NovelStoryPlan {
        logline,
        hook_ending,
        loc_name,
        loc_visual,
        char_specs,
        prop_specs,
        clue_desc,
        shot_specs,
        stored_screenplay,
    }
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn insert_story_bootstrap_asset(
    tx: &rusqlite::Transaction<'_>,
    story_id: &str,
    project_id: &str,
    now: i64,
    aid: &str,
    eid: Option<&str>,
    family: &str,
    name: &str,
    prompt: &str,
    gender: Option<&str>,
    voice_id: Option<&str>,
) -> Result<(), String> {
    let spec = AssetCanonicalSpec {
        identity_lock_prompt: prompt.to_owned(),
        immutable_traits: vec![name.to_owned()],
        forbidden_drift: vec!["画风突变为卡通".to_owned(), "人脸变形".to_owned()],
        gender: gender.map(str::to_owned),
        voice_id: voice_id.map(str::to_owned),
    };
    if let Some(entity_id) = eid {
        tx.execute(
            "INSERT INTO nkg_entities (entity_id, story_id, entity_type, name, asset_id, canonical_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![
                entity_id,
                story_id,
                family,
                name,
                aid,
                serde_json::to_string(&spec).unwrap_or_default(),
                now,
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    let ver_id = new_prefixed_id("asv");
    tx.execute(
        "INSERT INTO assets (asset_id, story_id, project_id, entity_id, asset_family, scope, name, aliases_json, canonical_spec_json, active_version_id, lock_status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'story', ?6, '[]', ?7, ?8, 'locked', ?9, ?9)",
        params![
            aid,
            story_id,
            project_id,
            eid,
            family,
            name,
            serde_json::to_string(&spec).unwrap_or_default(),
            ver_id,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO asset_versions (version_id, asset_id, version_no, parent_version_id, approval_status, visual_slots_json, spec_delta_note, created_at)
         VALUES (?1, ?2, 1, NULL, 'approved', '[]', '文本设定初始版（可点击生成定妆图升级）', ?3)",
        params![ver_id, aid, now],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO asset_story_states (state_id, asset_id, story_id, base_version_id, valid_from_day, valid_from_order, valid_to_day, valid_to_order, caused_by_shot_id, caused_by_event_id, state_payload_json, state_visual_override_cas_sha256, commit_status, created_at)
         VALUES (?1, ?2, ?3, ?4, 1, 0, NULL, NULL, NULL, NULL, '{\"status\":\"initial\"}', NULL, 'committed', ?5)",
        params![new_prefixed_id("ass"), aid, story_id, ver_id, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn insert_story_skeleton_rows(
    tx: &rusqlite::Transaction<'_>,
    plan: &NovelStoryPlan,
    final_title: &str,
    novel: &str,
    genre: &str,
    visual_style: &str,
    ratio: &str,
    from_screenplay: bool,
) -> Result<StorySkeletonIds, String> {
    let story_id = new_prefixed_id("sty");
    let project_id = new_prefixed_id("prj");
    let episode_id = new_prefixed_id("ep");
    let seq_id = new_prefixed_id("seq");
    let scene_id = new_prefixed_id("sc");
    let beat_id = new_prefixed_id("bt");
    let now = now_ms();

    let total_dur_est: f64 = plan
        .shot_specs
        .iter()
        .map(|s| {
            s.get("durationSec")
                .and_then(|v| v.as_f64())
                .unwrap_or(4.5)
                .clamp(2.0, 10.0)
        })
        .sum();
    let policy = AdaptationPolicy {
        genre: genre.to_owned(),
        visual_style_summary: visual_style.to_owned(),
        aspect_ratio: ratio.to_owned(),
        target_episode_count: 1,
        target_episode_duration_sec: total_dur_est.round().max(10.0) as u32,
        adaptation_freedom: "faithful_visual".to_owned(),
        language: "zh-CN".to_owned(),
        strict_serial_commit: true,
    };

    let mut char_asset_ids: Vec<(String, String, String)> = Vec::new();
    for (name, vis, _, _) in &plan.char_specs {
        let aid = new_prefixed_id("ast_char");
        let eid = new_prefixed_id("ent_char");
        char_asset_ids.push((aid, eid, format!("{name}::{vis}")));
    }
    let loc_asset_id = new_prefixed_id("ast_loc");
    let loc_entity_id = new_prefixed_id("ent_loc");
    let style_asset_id = new_prefixed_id("ast_style");
    let prop_assets: Vec<(String, String, String, String)> = plan
        .prop_specs
        .iter()
        .map(|(n, vis)| {
            (
                new_prefixed_id("ast_prop"),
                new_prefixed_id("ent_prop"),
                n.clone(),
                vis.clone(),
            )
        })
        .collect();
    let clue_id = new_prefixed_id("clu");

    let bible = StoryBible {
        story_overview: json!({
            "logline": plan.logline,
            "hookEnding": plan.hook_ending,
            "genre": genre,
            "visualStyle": visual_style,
            "screenplayText": plan.stored_screenplay,
            "fromScreenplay": from_screenplay,
        }),
        main_plot: json!({ "sourceExcerpt": novel.chars().take(400).collect::<String>() }),
        character_bible: plan
            .char_specs
            .iter()
            .enumerate()
            .map(|(i, (name, vis, gender, voice_id))| {
                json!({
                    "entityId": char_asset_ids[i].1,
                    "assetId": char_asset_ids[i].0,
                    "name": name,
                    "gender": gender,
                    "voiceId": voice_id,
                    "visualAnchors": vis,
                })
            })
            .collect(),
        clue_registry: vec![yz_story_video::models::ClueSpec {
            clue_id: clue_id.clone(),
            entity_id: prop_assets.first().map(|p| p.1.clone()),
            description: plan.clue_desc.clone(),
            planted_in: Some("sh_1".to_owned()),
            payoff_in: Some(format!("sh_{}", plan.shot_specs.len())),
            status: "planned".to_owned(),
        }],
        ..Default::default()
    };

    tx.execute(
        "INSERT INTO stories (story_id, project_id, title, source_novel_work_key, adaptation_policy_json, bible_version, bible_json, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, NULL, ?4, 1, ?5, 'active', ?6, ?6)",
        params![
            story_id,
            project_id,
            final_title,
            serde_json::to_string(&policy).map_err(|e| e.to_string())?,
            serde_json::to_string(&bible).map_err(|e| e.to_string())?,
            now,
        ],
    )
    .map_err(|e| format!("写入 stories 失败：{e}"))?;

    tx.execute(
        "INSERT INTO clues (clue_id, story_id, entity_id, description, planted_shot_id, payoff_shot_id, status, metadata_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, NULL, NULL, 'planned', '{}', ?5)",
        params![
            clue_id,
            story_id,
            prop_assets.first().map(|p| p.1.as_str()),
            plan.clue_desc,
            now
        ],
    )
    .map_err(|e| e.to_string())?;

    tx.execute(
        "INSERT INTO episodes (episode_id, story_id, episode_no, title, synopsis, target_duration_sec, hook_ending, status, created_at, updated_at)
         VALUES (?1, ?2, 1, ?3, ?4, ?5, ?6, 'storyboarded', ?7, ?7)",
        params![
            episode_id,
            story_id,
            format!("第 1 集 · {final_title}"),
            plan.logline,
            total_dur_est.round().max(10.0) as i64,
            plan.hook_ending,
            now,
        ],
    )
    .map_err(|e| e.to_string())?;

    tx.execute(
        "INSERT INTO sequences (sequence_id, episode_id, sort_order, title, dramatic_arc, pacing_target)
         VALUES (?1, ?2, 1, '主线剧幕', 'main_arc', 'cinematic_fast')",
        params![seq_id, episode_id],
    )
    .map_err(|e| e.to_string())?;

    tx.execute(
        "INSERT INTO scenes (scene_id, sequence_id, episode_id, sort_order, title, location_asset_id, day_index, clock_order, display_time, scene_meta_json)
         VALUES (?1, ?2, ?3, 1, ?4, ?5, 1, 10, 'DAY_001_SCENE_1', ?6)",
        params![
            scene_id,
            seq_id,
            episode_id,
            plan.loc_name,
            loc_asset_id,
            json!({ "fromScreenplay": from_screenplay }).to_string(),
        ],
    )
    .map_err(|e| e.to_string())?;

    // 将审核/生成的影视剧本持久化到既有 script_paragraphs 表（零 Schema 迁移复用）
    let para_id = new_prefixed_id("sp");
    tx.execute(
        "INSERT INTO script_paragraphs (paragraph_id, scene_id, sort_order, payload_json)
         VALUES (?1, ?2, 1, ?3)",
        params![
            para_id,
            scene_id,
            json!({
                "title": final_title,
                "screenplayText": plan.stored_screenplay,
                "sourceExcerpt": novel.chars().take(600).collect::<String>(),
            })
            .to_string(),
        ],
    )
    .map_err(|e| e.to_string())?;

    tx.execute(
        "INSERT INTO beats (beat_id, scene_id, paragraph_id, sort_order, beat_type, dramatic_purpose, payload_json)
         VALUES (?1, ?2, ?3, 1, 'action', '主剧情节拍', '{}')",
        params![beat_id, scene_id, para_id],
    )
    .map_err(|e| e.to_string())?;

    for (i, (name, vis, gender, voice_id)) in plan.char_specs.iter().enumerate() {
        insert_story_bootstrap_asset(
            tx,
            &story_id,
            &project_id,
            now,
            &char_asset_ids[i].0,
            Some(&char_asset_ids[i].1),
            "character",
            name,
            vis,
            Some(gender.as_str()),
            Some(voice_id.as_str()),
        )?;
    }
    insert_story_bootstrap_asset(
        tx,
        &story_id,
        &project_id,
        now,
        &loc_asset_id,
        Some(&loc_entity_id),
        "location",
        &plan.loc_name,
        &plan.loc_visual,
        None,
        None,
    )?;
    for (paid, peid, pname, pvis) in &prop_assets {
        insert_story_bootstrap_asset(
            tx,
            &story_id,
            &project_id,
            now,
            paid,
            Some(peid),
            "prop",
            pname,
            pvis,
            None,
            None,
        )?;
    }
    insert_story_bootstrap_asset(
        tx,
        &story_id,
        &project_id,
        now,
        &style_asset_id,
        None,
        "style",
        "剧集电影影调",
        visual_style,
        None,
        None,
    )?;

    Ok(StorySkeletonIds {
        story_id,
        project_id,
        episode_id,
        scene_id,
        para_id,
        loc_asset_id,
        char_asset_ids,
        prop_assets,
        now,
    })
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn resolve_novel_shot_cast_and_props(
    s: &Value,
    shot_type: &str,
    camera_angle: &str,
    purpose: &str,
    primary_action: &str,
    secondary_action: &str,
    emotion: &str,
    speaker_name: &str,
    speaker_idx: usize,
    char_specs: &[(String, String, String, String)],
    char_asset_ids: &[(String, String, String)],
    prop_assets: &[(String, String, String, String)],
) -> (Vec<DslCastItem>, Vec<DslPropRef>) {
    // 视听化角色绑定：道具大特写允许 0 角色；单人特写仅绑定 1 角色；双人/过肩镜严格区分主/前景角色
    let is_prop_insert = shot_type == "insert_prop" || camera_angle == "top_down_insert";
    let is_single_closeup = matches!(shot_type, "single_closeup" | "reaction_closeup");
    let mut matched_char_indices: Vec<usize> = Vec::new();
    if !is_prop_insert {
        if let Some(arr) = s.get("castNames").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(cname) = item.as_str().map(str::trim).filter(|n| !n.is_empty()) {
                    if let Some(ci) = char_specs.iter().position(|(n, _, _, _)| {
                        n == cname || cname.contains(n.as_str()) || n.contains(cname)
                    }) {
                        if !matched_char_indices.contains(&ci) {
                            matched_char_indices.push(ci);
                        }
                    }
                }
            }
        }
        if matched_char_indices.is_empty() {
            if !speaker_name.is_empty() {
                matched_char_indices.push(speaker_idx);
            } else {
                let hay = format!("{purpose} {primary_action}");
                for (ci, (n, _, _, _)) in char_specs.iter().enumerate() {
                    if hay.contains(n.as_str()) && !matched_char_indices.contains(&ci) {
                        matched_char_indices.push(ci);
                    }
                }
            }
        }
        if matched_char_indices.is_empty() {
            matched_char_indices.push(0);
        }
        if is_single_closeup && matched_char_indices.len() > 1 {
            let focus_ci = if !speaker_name.is_empty() {
                speaker_idx
            } else {
                matched_char_indices[0]
            };
            matched_char_indices = vec![focus_ci];
        }
    }

    let is_ots = camera_angle == "over_shoulder_left" || camera_angle == "over_shoulder_right";
    let cast_items: Vec<DslCastItem> = matched_char_indices
        .iter()
        .enumerate()
        .map(|(pos_idx, &ci)| {
            let screen_position = if matched_char_indices.len() == 1 {
                "center_focus"
            } else if is_ots {
                if pos_idx == 0 {
                    "focus_subject_midground"
                } else {
                    "foreground_shoulder_blurred"
                }
            } else if pos_idx == 0 {
                "left_third"
            } else {
                "right_third"
            };
            let act = if pos_idx == 0 {
                primary_action.to_owned()
            } else if !secondary_action.is_empty() {
                secondary_action.to_owned()
            } else if is_ots {
                "前景虚化过肩背影，凝视对手".to_owned()
            } else {
                "在画内做出紧张戒备的呼应姿态".to_owned()
            };
            let eyeline = if matched_char_indices.len() == 1 {
                if camera_angle == "high_angle" {
                    "down_right"
                } else if camera_angle == "low_angle" {
                    "up_left"
                } else {
                    "offscreen_subject"
                }
            } else if pos_idx == 0 {
                "right"
            } else {
                "left"
            };
            DslCastItem {
                asset_id: char_asset_ids[ci].0.clone(),
                entity_id: Some(char_asset_ids[ci].1.clone()),
                state_version_id: None,
                screen_position: screen_position.to_owned(),
                action: act,
                performance: "自然电影微表情与肢体表演".to_owned(),
                emotion: emotion.to_owned(),
                eyeline: eyeline.to_owned(),
            }
        })
        .collect();

    // 道具按镜头精准绑定（优先 propNames，其次文本语义匹配，道具插入镜必带主道具）
    let mut bound_props: Vec<DslPropRef> = Vec::new();
    let mut matched_prop_indices: Vec<usize> = Vec::new();
    if let Some(arr) = s.get("propNames").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(pname) = item.as_str().map(str::trim).filter(|n| !n.is_empty()) {
                if let Some(pi) = prop_assets.iter().position(|(_, _, n, _)| {
                    n == pname || pname.contains(n.as_str()) || n.contains(pname)
                }) {
                    if !matched_prop_indices.contains(&pi) {
                        matched_prop_indices.push(pi);
                    }
                }
            }
        }
    }
    if matched_prop_indices.is_empty() {
        let hay = format!("{purpose} {primary_action} {secondary_action}");
        for (pi, (_, _, n, _)) in prop_assets.iter().enumerate() {
            if hay.contains(n.as_str()) {
                matched_prop_indices.push(pi);
            }
        }
    }
    if matched_prop_indices.is_empty() && is_prop_insert && !prop_assets.is_empty() {
        matched_prop_indices.push(0);
    }
    for pi in matched_prop_indices {
        let (paid, peid, _, _) = &prop_assets[pi];
        bound_props.push(DslPropRef {
            asset_id: paid.clone(),
            entity_id: Some(peid.clone()),
            state_version_id: None,
            prominence: if is_prop_insert {
                "extreme_macro_focus"
            } else {
                "hero_focus"
            }
            .to_owned(),
            interaction: "key_prop".to_owned(),
        });
    }

    (cast_items, bound_props)
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn insert_novel_shot_row(
    tx: &rusqlite::Transaction<'_>,
    ids: &StorySkeletonIds,
    plan: &NovelStoryPlan,
    genre: &str,
    visual_style: &str,
    idx: usize,
    s: &Value,
) -> Result<(), String> {
    let order = (idx + 1) as i32;
    let shot_id = format!(
        "sh_{}_{order:03}",
        &ids.story_id[4..10.min(ids.story_id.len())]
    );
    let purpose = s
        .get("purpose")
        .and_then(|v| v.as_str())
        .unwrap_or("叙事镜头")
        .to_owned();
    let primary_action = s
        .get("primaryAction")
        .or_else(|| s.get("action"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(&purpose)
        .to_owned();
    let secondary_action = s
        .get("secondaryAction")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
        .to_owned();
    let shot_type = s
        .get("shotType")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("medium_shot");
    let framing = s
        .get("framing")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(match shot_type {
            "establishing" => "wide_establishing",
            "insert_prop" => "extreme_closeup",
            "single_closeup" | "reaction_closeup" => "close_up",
            "ots_over_shoulder" => "medium_closeup",
            _ => "medium_shot",
        })
        .to_owned();
    let camera_angle = s
        .get("cameraAngle")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(match shot_type {
            "insert_prop" => "top_down_insert",
            "ots_over_shoulder" => {
                if idx % 2 == 0 {
                    "over_shoulder_left"
                } else {
                    "over_shoulder_right"
                }
            }
            "establishing" => "high_angle",
            _ => "eye_level",
        })
        .to_owned();
    let lens_mm = s
        .get("lensMm")
        .and_then(|v| v.as_u64())
        .map(|n| (n as u32).clamp(18, 135))
        .unwrap_or_else(|| match framing.as_str() {
            "extreme_wide" | "wide_establishing" => 24,
            "medium_shot" => 35,
            "medium_closeup" | "close_up" => 85,
            "extreme_closeup" => 100,
            _ => 50,
        });
    let composition = s
        .get("composition")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(match camera_angle.as_str() {
            "over_shoulder_left" => {
                "85mm过左肩正打构图，前景左肩浅景深虚化，焦点锁定对面人物面部表情"
            }
            "over_shoulder_right" => {
                "85mm过右肩反打构图，前景右肩浅景深虚化，焦点锁定对面人物面部表情"
            }
            "high_angle" => "高位俯拍纵深构图，强化居高临下压迫感",
            "low_angle" => "低位仰拍构图，增强人物威慑与空间层次",
            "top_down_insert" => "垂直微距道具居中大特写，细节清晰锐利",
            _ => "电影浅景深非对称构图",
        })
        .to_owned();
    let motion = s
        .get("cameraMotion")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or("slow_push_in")
        .to_owned();
    let emotion = s
        .get("emotion")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or("专注克制")
        .to_owned();
    let sfx_list: Vec<String> = s
        .get("sfx")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(|v| vec![v.to_owned()])
        .unwrap_or_default();

    let dlg_text = s
        .get("dialogue")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    let speaker_name = s
        .get("speaker")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    let speaker_idx = if !speaker_name.is_empty() {
        plan.char_specs
            .iter()
            .position(|(n, _, _, _)| {
                n == speaker_name
                    || speaker_name.contains(n.as_str())
                    || n.contains(speaker_name)
            })
            .unwrap_or(0)
    } else {
        0
    };
    // 对白驱动时长校准：避免短台词配超长冷场镜头，同时保留动作呼吸感
    let raw_dur = s
        .get("durationSec")
        .and_then(|v| v.as_f64())
        .unwrap_or(if dlg_text.is_empty() { 4.0 } else { 4.5 });
    let duration_sec = raw_dur.clamp(2.5, 8.0);

    let dialogue = if dlg_text.is_empty() {
        vec![]
    } else {
        vec![DslDialogueLine {
            speaker_asset_id: ids.char_asset_ids[speaker_idx].0.clone(),
            speaker_entity_id: Some(ids.char_asset_ids[speaker_idx].1.clone()),
            text: dlg_text.to_owned(),
            emotion: emotion.clone(),
            start_offset_sec: 0.35,
            referenced_clue_ids: vec![],
        }]
    };

    let (cast_items, bound_props) = resolve_novel_shot_cast_and_props(
        s,
        shot_type,
        &camera_angle,
        &purpose,
        &primary_action,
        &secondary_action,
        &emotion,
        speaker_name,
        speaker_idx,
        &plan.char_specs,
        &ids.char_asset_ids,
        &ids.prop_assets,
    );

    let view_angle = match camera_angle.as_str() {
        "high_angle" => "exterior_high_angle",
        "low_angle" => "exterior_low_angle",
        "top_down_insert" => "macro_insert_closeup",
        "over_shoulder_left" | "over_shoulder_right" => "over_shoulder_depth",
        _ => match framing.as_str() {
            "extreme_wide" | "wide_establishing" => "wide_environment",
            "close_up" | "extreme_closeup" => "shallow_dof_closeup",
            _ => "cinematic_medium",
        },
    };

    // 每镜同步写入独立 beat 记录，保持剧本节拍与镜头可追溯
    let shot_beat_id = format!(
        "bt_{}_{order:03}",
        &ids.story_id[4..10.min(ids.story_id.len())]
    );
    tx.execute(
        "INSERT INTO beats (beat_id, scene_id, paragraph_id, sort_order, beat_type, dramatic_purpose, payload_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            shot_beat_id,
            ids.scene_id,
            ids.para_id,
            order + 1,
            shot_type,
            purpose,
            json!({
                "framing": framing,
                "cameraAngle": camera_angle,
                "sfx": sfx_list,
                "dialogue": dlg_text,
                "speaker": speaker_name,
            })
            .to_string(),
        ],
    )
    .map_err(|e| e.to_string())?;

    let dsl = StoryFilmDsl {
        dsl_version: 1,
        cast: cast_items,
        location: DslLocationRef {
            asset_id: ids.loc_asset_id.clone(),
            state_version_id: None,
            view_angle: view_angle.to_owned(),
        },
        props: bound_props,
        camera: DslCameraSpec {
            framing,
            angle: camera_angle,
            lens_mm: Some(lens_mm),
            composition,
            motion,
            motion_speed: "medium".to_owned(),
            continuity_axis: "keep_180_rule".to_owned(),
        },
        lighting: DslLightingSpec {
            key_light: visual_style.to_owned(),
            fill_and_rim: "自然电影层次逆光与轮廓光".to_owned(),
            atmosphere: genre.to_owned(),
        },
        audio: DslAudioSpec {
            dialogue,
            sfx: sfx_list,
            ambience: "现场自然环境底噪".to_owned(),
            music_cue: "契合情绪的电影配乐".to_owned(),
        },
        start_state_assertions: vec![],
        end_state_deltas: vec![],
        transition_out: DslTransitionSpec {
            r#type: "cut_on_action".to_owned(),
            next_shot_continuity_hint: String::new(),
            inherits_prev_tail_frame: false,
        },
        pin_locked: false,
        is_key_turning_shot: idx + 1 == plan.shot_specs.len(),
    };

    tx.execute(
        "INSERT INTO shots
         (shot_id, story_id, episode_id, scene_id, beat_id, episode_shot_order, day_index, clock_order,
          display_time, shot_purpose, duration_sec, film_dsl_json, reference_pack_id, compiled_prompts_json,
          lifecycle_state, active_take_id, stale_reason, version, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, 'DAY_001_SCENE_1', ?8, ?9, ?10, NULL, NULL, 'draft', NULL, NULL, 1, ?11, ?11)",
        params![
            shot_id,
            ids.story_id,
            ids.episode_id,
            ids.scene_id,
            shot_beat_id,
            order,
            order * 10,
            purpose,
            duration_sec,
            serde_json::to_string(&dsl).map_err(|e| e.to_string())?,
            ids.now,
        ],
    )
    .map_err(|e| format!("写入镜头 {shot_id} 失败：{e}"))?;
    Ok(())
}

/// 3. 从短篇小说文本创建结构化 Story + StoryBible + 资产 + 分镜（优先 LLM，离线/异常明确回退确定性拆镜）。
pub fn create_from_novel(root: &Path, args: CreateFromNovelArgs) -> Result<Value, String> {
    let title = args.title.trim();
    let novel = args.novel_text.trim();
    if novel.is_empty() {
        return Err("请输入短篇小说或故事正文后再创建剧集。".to_owned());
    }
    let final_title = if title.is_empty() {
        novel.chars().take(16).collect::<String>()
    } else {
        title.to_owned()
    };
    let genre = args
        .genre
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("悬疑剧情")
        .to_owned();
    let visual_style = args
        .visual_style
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("电影写实光影，克制叙事构图，35mm胶片质感")
        .to_owned();
    let ratio = args
        .aspect_ratio
        .as_deref()
        .map(str::trim)
        .filter(|s| matches!(*s, "16:9" | "9:16" | "1:1"))
        .unwrap_or("16:9")
        .to_owned();
    let target_shots = args.target_shots.unwrap_or(8).clamp(3, 20);
    let screenplay_input = args
        .screenplay_text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let (ai_plan, generation_source, fallback_reason) = plan_novel_storyboard_with_llm(
        root,
        args.use_ai,
        novel,
        screenplay_input.as_deref(),
        target_shots,
        &genre,
        &visual_style,
    );

    let plan = parse_novel_story_plan(
        ai_plan.as_ref(),
        &final_title,
        novel,
        screenplay_input.as_deref(),
        &visual_style,
        target_shots,
    );

    let (story_id, project_id) = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        let tx = db
            .conn_mut()
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| format!("开启建剧事务失败：{e}"))?;

        let ids = insert_story_skeleton_rows(
            &tx,
            &plan,
            &final_title,
            novel,
            &genre,
            &visual_style,
            &ratio,
            screenplay_input.is_some(),
        )?;

        for (idx, s) in plan.shot_specs.iter().enumerate() {
            insert_novel_shot_row(&tx, &ids, &plan, &genre, &visual_style, idx, s)?;
        }

        tx.commit()
            .map_err(|e| format!("提交新剧集事务失败：{e}"))?;
        (ids.story_id, ids.project_id)
    };

    let _ = crate::design_db::set_work_link(
        root,
        &format!("story-video:{story_id}"),
        Some(&project_id),
        "video-project",
    );

    let mut detail = story_detail(root, &story_id)?;
    detail["generationSource"] = Value::String(generation_source);
    detail["fallbackReason"] = fallback_reason.map(Value::String).unwrap_or(Value::Null);
    Ok(detail)
}

#[inline(never)]
fn load_story_detail_assets(
    root: &Path,
    conn: &rusqlite::Connection,
    story_id: &str,
) -> Result<Vec<Value>, String> {
    let mut assets_out = Vec::new();
    let mut stmt = conn
        .prepare(
            "SELECT asset_id, entity_id, asset_family, scope, name, canonical_spec_json, active_version_id, lock_status
             FROM assets WHERE story_id = ?1 ORDER BY asset_family, name",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![story_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, String>(7)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    for row in rows {
        let (aid, eid, family, scope, name, spec_raw, active_vid, lock_status) =
            row.map_err(|e| e.to_string())?;
        let spec: Value = serde_json::from_str(&spec_raw).unwrap_or_else(|_| json!({}));
        let mut active_ver_no = 1i32;
        let mut preview_path: Option<String> = None;
        let mut active_cas: Option<String> = None;
        if let Some(vid) = active_vid.as_deref() {
            if let Ok(Some((vno, slots_raw))) = conn
                .query_row(
                    "SELECT version_no, visual_slots_json FROM asset_versions WHERE version_id = ?1",
                    params![vid],
                    |r| Ok((r.get::<_, i32>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()
            {
                active_ver_no = vno;
                if let Ok(slots) = serde_json::from_str::<Vec<AssetVisualSlot>>(&slots_raw) {
                    if let Some(first) = slots.first() {
                        active_cas = Some(first.cas_sha256.clone());
                        preview_path = resolve_cas_path(root, &first.cas_sha256);
                    }
                }
            }
        }

        // 故事时刻状态列表
        let mut st_stmt = conn
            .prepare(
                "SELECT state_id, valid_from_day, valid_from_order, caused_by_shot_id, state_payload_json, commit_status
                 FROM asset_story_states WHERE asset_id = ?1 ORDER BY valid_from_day ASC, valid_from_order ASC, created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let states: Vec<Value> = st_stmt
            .query_map(params![&aid], |r| {
                let payload_str: String = r.get(4)?;
                Ok(json!({
                    "stateId": r.get::<_, String>(0)?,
                    "validFromDay": r.get::<_, i32>(1)?,
                    "validFromOrder": r.get::<_, i32>(2)?,
                    "causedByShotId": r.get::<_, Option<String>>(3)?,
                    "statePayload": serde_json::from_str::<Value>(&payload_str).unwrap_or(json!({})),
                    "commitStatus": r.get::<_, String>(5)?,
                }))
            })
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();

        // 全部历史版本列表（支持前端对比与回切触发精确 STALE）
        let mut ver_stmt = conn
            .prepare(
                "SELECT version_id, version_no, approval_status, visual_slots_json, spec_delta_note, created_at
                 FROM asset_versions WHERE asset_id = ?1 ORDER BY version_no DESC",
            )
            .map_err(|e| e.to_string())?;
        let versions: Vec<Value> = ver_stmt
            .query_map(params![&aid], |r| {
                let vid: String = r.get(0)?;
                let vno: i32 = r.get(1)?;
                let status: String = r.get(2)?;
                let slots_raw: String = r.get(3)?;
                let note: String = r.get(4)?;
                let created_at: i64 = r.get(5)?;
                let v_preview = serde_json::from_str::<Vec<AssetVisualSlot>>(&slots_raw)
                    .ok()
                    .and_then(|slots| slots.first().map(|s| s.cas_sha256.clone()))
                    .and_then(|sha| resolve_cas_path(root, &sha));
                Ok(json!({
                    "versionId": vid,
                    "versionNo": vno,
                    "approvalStatus": status,
                    "specDeltaNote": note,
                    "previewPath": v_preview,
                    "isActive": active_vid.as_deref() == Some(vid.as_str()),
                    "createdAt": created_at,
                }))
            })
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();

        assets_out.push(json!({
            "assetId": aid,
            "entityId": eid,
            "assetFamily": family,
            "scope": scope,
            "name": name,
            "canonicalSpec": spec,
            "activeVersionId": active_vid,
            "activeVersionNo": active_ver_no,
            "activeCasSha256": active_cas,
            "previewPath": preview_path,
            "lockStatus": lock_status,
            "versions": versions,
            "storyStates": states,
        }));
    }
    Ok(assets_out)
}

#[inline(never)]
fn load_story_detail_shots(
    root: &Path,
    conn: &rusqlite::Connection,
    story_id: &str,
) -> Result<Vec<Value>, String> {
    let mut shots_out = Vec::new();
    let mut stmt = conn
        .prepare("SELECT shot_id FROM shots WHERE story_id = ?1 ORDER BY episode_shot_order ASC")
        .map_err(|e| e.to_string())?;
    let shot_ids: Vec<String> = stmt
        .query_map(params![story_id], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect();

    for sid in shot_ids {
        let shot = load_shot(conn, &sid)?;
        let rfp = shot
            .reference_pack_id
            .as_deref()
            .and_then(|pid| load_reference_pack(conn, pid).ok());

        let mut t_stmt = conn
            .prepare("SELECT take_id FROM takes WHERE shot_id = ?1 ORDER BY created_at DESC")
            .map_err(|e| e.to_string())?;
        let take_ids: Vec<String> = t_stmt
            .query_map(params![&sid], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();

        let mut takes_json = Vec::new();
        let mut latest_keyframe_path: Option<String> = None;
        let mut latest_video_path: Option<String> = None;
        let mut latest_audio_path: Option<String> = None;
        for tid in take_ids {
            if let Ok(tk) = load_take(conn, &tid) {
                let kf_path = tk
                    .keyframe_cas_sha256
                    .as_deref()
                    .and_then(|h| resolve_cas_path(root, h));
                let vid_path = tk
                    .video_cas_sha256
                    .as_deref()
                    .and_then(|h| resolve_cas_path(root, h));
                let aud_path = tk
                    .audio_cas_sha256
                    .as_deref()
                    .and_then(|h| resolve_cas_path(root, h));
                let first_f = tk
                    .observation
                    .as_ref()
                    .and_then(|o| o.first_frame_cas_sha256.as_deref())
                    .and_then(|h| resolve_cas_path(root, h));
                let mid_f = tk
                    .observation
                    .as_ref()
                    .and_then(|o| o.middle_frame_cas_sha256.as_deref())
                    .and_then(|h| resolve_cas_path(root, h));
                let last_f = tk
                    .observation
                    .as_ref()
                    .and_then(|o| o.last_frame_cas_sha256.as_deref())
                    .and_then(|h| resolve_cas_path(root, h));
                if latest_keyframe_path.is_none() && kf_path.is_some() {
                    latest_keyframe_path = kf_path.clone();
                }
                if latest_video_path.is_none() && vid_path.is_some() {
                    latest_video_path = vid_path.clone();
                }
                if latest_audio_path.is_none() && aud_path.is_some() {
                    latest_audio_path = aud_path.clone();
                }
                let mut v = serde_json::to_value(&tk).unwrap_or_else(|_| json!({}));
                v["keyframePath"] = kf_path.map(Value::String).unwrap_or(Value::Null);
                v["videoPath"] = vid_path.map(Value::String).unwrap_or(Value::Null);
                v["audioPath"] = aud_path.map(Value::String).unwrap_or(Value::Null);
                v["observedFramePaths"] = json!({
                    "first": first_f,
                    "middle": mid_f,
                    "last": last_f,
                });
                takes_json.push(v);
            }
        }

        // 最新 JEV 评审报告
        let latest_jev: Option<Value> = conn
            .query_row(
                "SELECT report_id, stage, verdict, overall_score, domain_scores_json, tier_trace_json, findings_json, repair_plan_json, created_at
                 FROM jev_reports WHERE shot_id = ?1 ORDER BY created_at DESC LIMIT 1",
                params![&sid],
                |r| {
                    let ds: String = r.get(4)?;
                    let tt: String = r.get(5)?;
                    let fn_raw: String = r.get(6)?;
                    let rp_raw: Option<String> = r.get(7)?;
                    Ok(json!({
                        "reportId": r.get::<_, String>(0)?,
                        "stage": r.get::<_, String>(1)?,
                        "verdict": r.get::<_, String>(2)?,
                        "overallScore": r.get::<_, f64>(3)?,
                        "domainScores": serde_json::from_str::<Value>(&ds).unwrap_or(json!({})),
                        "tierTrace": serde_json::from_str::<Value>(&tt).unwrap_or(json!({})),
                        "findings": serde_json::from_str::<Value>(&fn_raw).unwrap_or(json!([])),
                        "repairPlan": rp_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()),
                        "createdAt": r.get::<_, i64>(8)?,
                    }))
                },
            )
            .optional()
            .unwrap_or(None);

        let mut sv = serde_json::to_value(&shot).unwrap_or_else(|_| json!({}));
        sv["referencePack"] = match rfp {
            Some(pack) => {
                let mut pv = serde_json::to_value(&pack).unwrap_or(Value::Null);
                if let Some(arr) = pv.get_mut("items").and_then(|v| v.as_array_mut()) {
                    for (idx, item) in pack.items.iter().enumerate() {
                        if let Some(obj) = arr.get_mut(idx) {
                            obj["previewPath"] = resolve_cas_path(root, &item.cas_sha256)
                                .map(Value::String)
                                .unwrap_or(Value::Null);
                        }
                    }
                }
                pv
            }
            None => Value::Null,
        };
        sv["takes"] = Value::Array(takes_json);
        sv["latestJevReport"] = latest_jev.unwrap_or(Value::Null);
        sv["previewKeyframePath"] = latest_keyframe_path
            .map(Value::String)
            .unwrap_or(Value::Null);
        sv["previewVideoPath"] = latest_video_path.map(Value::String).unwrap_or(Value::Null);
        sv["previewAudioPath"] = latest_audio_path.map(Value::String).unwrap_or(Value::Null);
        shots_out.push(sv);
    }
    Ok(shots_out)
}

#[inline(never)]
fn load_story_detail_clues_and_exports(
    conn: &rusqlite::Connection,
    story_id: &str,
) -> Result<(Vec<Value>, Vec<Value>), String> {
    let clues: Vec<Value> = {
        let mut stmt = conn
            .prepare("SELECT clue_id, entity_id, description, planted_shot_id, payoff_shot_id, status FROM clues WHERE story_id = ?1")
            .map_err(|e| e.to_string())?;
        stmt.query_map(params![story_id], |r| {
            Ok(json!({
                "clueId": r.get::<_, String>(0)?,
                "entityId": r.get::<_, Option<String>>(1)?,
                "description": r.get::<_, String>(2)?,
                "plantedShotId": r.get::<_, Option<String>>(3)?,
                "payoffShotId": r.get::<_, Option<String>>(4)?,
                "status": r.get::<_, String>(5)?,
            }))
        })
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect()
    };

    let exports: Vec<Value> = {
        let mut stmt = conn
            .prepare("SELECT event_id, payload_json, occurred_at FROM domain_events WHERE story_id = ?1 AND event_type = 'episode.exported.v1' ORDER BY seq_no DESC LIMIT 10")
            .map_err(|e| e.to_string())?;
        stmt.query_map(params![story_id], |r| {
            let payload: Value = serde_json::from_str(&r.get::<_, String>(1)?).unwrap_or(json!({}));
            Ok(json!({
                "eventId": r.get::<_, String>(0)?,
                "path": payload.get("path"),
                "durationSec": payload.get("durationSec"),
                "shotCount": payload.get("shotCount"),
                "hasAudio": payload.get("hasAudio").and_then(|v| v.as_bool()).unwrap_or(false),
                "bgmMood": payload.get("bgmMood"),
                "occurredAt": r.get::<_, i64>(2)?,
            }))
        })
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .collect()
    };

    Ok((clues, exports))
}

/// 4. 获取单个故事的完整水合生产快照（Story / Shots / Takes / ReferencePack / Assets / Clues / JEV / Exports）。
pub fn story_detail(root: &Path, story_id: &str) -> Result<Value, String> {
    let _guard = lock_db();
    let db = open_db(root)?;
    let conn = db.conn();

    let (project_id, title, policy_raw, bible_version, bible_raw, status, created_at, updated_at): (
        String,
        String,
        String,
        i64,
        String,
        String,
        i64,
        i64,
    ) = conn
        .query_row(
            "SELECT project_id, title, adaptation_policy_json, bible_version, bible_json, status, created_at, updated_at
             FROM stories WHERE story_id = ?1",
            params![story_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            },
        )
        .map_err(|e| format!("找不到剧集 {story_id}：{e}"))?;

    let policy: Value = serde_json::from_str(&policy_raw).unwrap_or_else(|_| json!({}));
    let bible: Value = serde_json::from_str(&bible_raw).unwrap_or_else(|_| json!({}));

    let assets_out = load_story_detail_assets(root, conn, story_id)?;
    let shots_out = load_story_detail_shots(root, conn, story_id)?;
    let (clues, exports) = load_story_detail_clues_and_exports(conn, story_id)?;
    let experiences = list_experiences(conn, story_id).unwrap_or_default();

    let entity_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM nkg_entities WHERE story_id = ?1",
            params![story_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let knowledge_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM nkg_character_knowledge WHERE story_id = ?1",
            params![story_id],
            |r| r.get(0),
        )
        .unwrap_or(0);

    Ok(json!({
        "story": {
            "storyId": story_id,
            "projectId": project_id,
            "title": title,
            "adaptationPolicy": policy,
            "bibleVersion": bible_version,
            "bible": bible,
            "status": status,
            "createdAt": created_at,
            "updatedAt": updated_at,
        },
        "assets": assets_out,
        "shots": shots_out,
        "clues": clues,
        "exports": exports,
        "experiences": experiences,
        "nkgSummary": {
            "entities": entity_count,
            "knowledgeRecords": knowledge_count,
        },
        "providers": collect_provider_runtime_status(root),
    }))
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateShotArgs {
    pub story_id: String,
    pub shot_id: String,
    #[serde(default)]
    pub shot_purpose: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub camera_motion: Option<String>,
    #[serde(default)]
    pub framing: Option<String>,
    #[serde(default)]
    pub camera_angle: Option<String>,
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub visual_prompt_positive: Option<String>,
    #[serde(default)]
    pub motion_prompt_positive: Option<String>,
    #[serde(default)]
    pub dialogue_text: Option<String>,
    #[serde(default)]
    pub speaker_asset_id: Option<String>,
    #[serde(default)]
    pub pin_locked: Option<bool>,
}

/// 4.5 更新单个资产的视觉锁定提示词、性别与配音音色（无需强制重出定妆图，立即落盘同步）。
pub fn update_asset_spec(root: &Path, args: UpdateAssetSpecArgs) -> Result<Value, String> {
    {
        let _guard = lock_db();
        let db = open_db(root)?;
        let (spec_raw, owner_story): (String, Option<String>) = db
            .conn()
            .query_row(
                "SELECT canonical_spec_json, story_id FROM assets WHERE asset_id = ?1",
                params![&args.asset_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|_| format!("找不到指定资产：{}", args.asset_id))?;
        if owner_story.as_deref() != Some(args.story_id.as_str()) {
            return Err("资产不属于指定剧集".to_owned());
        }
        let mut spec: AssetCanonicalSpec = serde_json::from_str(&spec_raw).unwrap_or_default();
        if let Some(p) = args
            .identity_lock_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            spec.identity_lock_prompt = p.to_owned();
        }
        if let Some(g) = args
            .gender
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            spec.gender = Some(g.to_ascii_lowercase());
        }
        if let Some(v) = args.voice_id.as_deref().map(str::trim) {
            if v.is_empty() {
                spec.voice_id = None;
            } else {
                spec.voice_id = Some(v.to_owned());
            }
        }
        let updated_json = serde_json::to_string(&spec).map_err(|e| e.to_string())?;
        let now = now_ms();
        db.conn()
            .execute(
                "UPDATE assets SET canonical_spec_json = ?1, updated_at = ?2 WHERE asset_id = ?3",
                params![&updated_json, now, &args.asset_id],
            )
            .map_err(|e| format!("更新资产设定失败：{e}"))?;
        let _ = db.conn().execute(
            "UPDATE nkg_entities SET canonical_json = ?1, updated_at = ?2 WHERE asset_id = ?3",
            params![&updated_json, now, &args.asset_id],
        );
    }
    story_detail(root, &args.story_id)
}

/// 5. 编辑镜头 DSL / 提示词 / 钉住保护状态（每次修改立即持久化，重启不丢失）。
pub fn update_shot(root: &Path, args: UpdateShotArgs) -> Result<Value, String> {
    {
        let _guard = lock_db();
        let db = open_db(root)?;
        let mut shot = load_shot(db.conn(), &args.shot_id)?;
        if shot.story_id != args.story_id {
            return Err("镜头不属于指定剧集".to_owned());
        }
        if let Some(p) = args
            .shot_purpose
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            shot.shot_purpose = p;
        }
        if let Some(d) = args.duration_sec {
            shot.duration_sec = d.clamp(1.0, 15.0);
        }
        if let Some(cm) = args
            .camera_motion
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            shot.film_dsl.camera.motion = cm;
        }
        if let Some(fr) = args
            .framing
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            shot.film_dsl.camera.framing = fr;
        }
        if let Some(ang) = args
            .camera_angle
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            shot.film_dsl.camera.angle = ang;
        }
        if let Some(act) = args.action {
            if let Some(first_cast) = shot.film_dsl.cast.first_mut() {
                first_cast.action = act.trim().to_owned();
            }
        }
        if let Some(dlg) = args.dialogue_text {
            let trimmed = dlg.trim();
            if trimmed.is_empty() {
                shot.film_dsl.audio.dialogue.clear();
            } else if let Some(first) = shot.film_dsl.audio.dialogue.first_mut() {
                first.text = trimmed.to_owned();
            } else {
                let speaker = args
                    .speaker_asset_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| (s.to_owned(), None))
                    .unwrap_or_else(|| {
                        shot.film_dsl
                            .cast
                            .first()
                            .map(|c| (c.asset_id.clone(), c.entity_id.clone()))
                            .unwrap_or_else(|| ("narrator".to_owned(), None))
                    });
                shot.film_dsl.audio.dialogue.push(DslDialogueLine {
                    speaker_asset_id: speaker.0,
                    speaker_entity_id: speaker.1,
                    text: trimmed.to_owned(),
                    emotion: "自然".to_owned(),
                    start_offset_sec: 0.35,
                    referenced_clue_ids: vec![],
                });
            }
        }
        if let Some(spk_id) = args
            .speaker_asset_id
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            if let Some(first) = shot.film_dsl.audio.dialogue.first_mut() {
                first.speaker_asset_id = spk_id;
            }
        }
        if let Some(pin) = args.pin_locked {
            shot.film_dsl.pin_locked = pin;
        }
        if let Some(ref mut compiled) = shot.compiled_prompts {
            if let Some(vp) = args.visual_prompt_positive {
                compiled.visual_prompt.positive = vp.trim().to_owned();
            }
            if let Some(mp) = args.motion_prompt_positive {
                compiled.motion_prompt.positive = mp.trim().to_owned();
            }
        }
        let now = now_ms();
        db.conn()
            .execute(
                "UPDATE shots SET shot_purpose = ?1, duration_sec = ?2, film_dsl_json = ?3, compiled_prompts_json = ?4, version = version + 1, updated_at = ?5 WHERE shot_id = ?6",
                params![
                    shot.shot_purpose,
                    shot.duration_sec,
                    serde_json::to_string(&shot.film_dsl).map_err(|e| e.to_string())?,
                    shot.compiled_prompts
                        .as_ref()
                        .map(serde_json::to_string)
                        .transpose()
                        .map_err(|e| e.to_string())?,
                    now,
                    shot.shot_id,
                ],
            )
            .map_err(|e| format!("更新镜头失败：{e}"))?;
    }
    story_detail(root, &args.story_id)
}

/// 6. 编译单镜（支持 P2 ReferencePack 导演槽位覆盖 + 三提示词分离 + L1 JEV 生成前预检）。
pub fn compile_shot(
    root: &Path,
    story_id: &str,
    shot_id: &str,
    target_protocol: Option<&str>,
    overrides: Option<ReferencePackOverrides>,
) -> Result<Value, String> {
    let proto = target_protocol
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(PROTOCOL_VOLCENGINE_SEEDREAM);
    let mut ov = overrides.unwrap_or_default();
    let report: JevReport = {
        let _guard = lock_db();
        let db = open_db(root)?;
        let mut shot = load_shot(db.conn(), shot_id)?;
        if shot.story_id != story_id {
            return Err("镜头不属于指定剧集".to_owned());
        }
        // 若导演显式切换尾帧接戏开关，同步持久化到 film_dsl
        if let Some(inherit_flag) = ov.inherit_prev_tail_frame {
            if shot.film_dsl.transition_out.inherits_prev_tail_frame != inherit_flag {
                shot.film_dsl.transition_out.inherits_prev_tail_frame = inherit_flag;
                db.conn()
                    .execute(
                        "UPDATE shots SET film_dsl_json = ?1, updated_at = ?2 WHERE shot_id = ?3",
                        params![
                            serde_json::to_string(&shot.film_dsl).map_err(|e| e.to_string())?,
                            now_ms(),
                            shot.shot_id,
                        ],
                    )
                    .map_err(|e| e.to_string())?;
            }
        }
        let want_prev_tail = ov
            .inherit_prev_tail_frame
            .unwrap_or(shot.film_dsl.transition_out.inherits_prev_tail_frame);
        let (prev_shot_id, prev_tail): (Option<String>, Option<String>) = if want_prev_tail {
            db.conn()
                .query_row(
                    "SELECT s.shot_id, t.end_frame_cas_sha256 FROM shots s
                     LEFT JOIN takes t ON t.take_id = s.active_take_id
                     WHERE s.episode_id = ?1 AND s.episode_shot_order = ?2",
                    params![shot.episode_id, shot.episode_shot_order - 1],
                    |r| {
                        Ok((
                            r.get::<_, Option<String>>(0)?,
                            r.get::<_, Option<String>>(1)?,
                        ))
                    },
                )
                .optional()
                .unwrap_or(None)
                .unwrap_or((None, None))
        } else {
            (None, None)
        };
        if ov.prev_shot_id.is_none() {
            ov.prev_shot_id = prev_shot_id;
        }
        let pack = assemble_reference_pack_with_overrides(
            db.conn(),
            &shot,
            "keyframe",
            "model_center",
            proto,
            proto,
            None,
            prev_tail.as_deref(),
            &ov,
        )?;
        let shot_reloaded = load_shot(db.conn(), shot_id)?;
        compile_shot_prompts(db.conn(), &shot_reloaded, &pack)?;
        let shot_after = load_shot(db.conn(), shot_id)?;
        let (l2_trace, _escalate, l2_findings) =
            evaluate_l2_tier(root, JevStage::PromptCompileAudit, &shot_after, None);
        let signals = ExternalTierSignals {
            l2_trace: Some(l2_trace),
            l3_trace: Some(json!({"status": "not_applicable"})),
            extra_findings: l2_findings,
        };
        audit_shot_before_generation_with_tiers(
            db.conn(),
            &shot_after,
            Some(&pack),
            proto,
            JevStage::PromptCompileAudit,
            &signals,
        )?
    };

    let mut detail = story_detail(root, story_id)?;
    detail["jevReport"] = serde_json::to_value(&report).unwrap_or(Value::Null);
    Ok(detail)
}

/// 7. 为全局资产生成新定妆参考图（Seedream 4.5 / 模型中心出图 / Mock），升级版本并触发精确 `STALE` 传播。
pub fn generate_asset_visual(
    root: &Path,
    story_id: &str,
    asset_id: &str,
    custom_prompt: Option<&str>,
) -> Result<Value, String> {
    let (asset_name, family, prompt) = {
        let _guard = lock_db();
        let db = open_db(root)?;
        let (name, family, spec_raw): (String, String, String) = db
            .conn()
            .query_row(
                "SELECT name, asset_family, canonical_spec_json FROM assets WHERE asset_id = ?1 AND story_id = ?2",
                params![asset_id, story_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|e| format!("找不到资产 {asset_id}：{e}"))?;
        let spec: AssetCanonicalSpec = serde_json::from_str(&spec_raw).unwrap_or_default();
        let base_prompt = custom_prompt
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| {
                if family == "character" {
                    format!(
                        "电影角色定妆设定图，正面清晰半身像，纯干净中性灰背景，{}，高写实质感",
                        spec.identity_lock_prompt
                    )
                } else if family == "location" {
                    format!(
                        "电影场景环境概念定妆空镜，{}，无人空镜，画面中严禁出现人物或行人，高写实质感",
                        spec.identity_lock_prompt
                    )
                } else {
                    format!("电影美术概念定妆参考图，{}，高写实质感", spec.identity_lock_prompt)
                }
            });
        (name, family, base_prompt)
    };

    let (aspect_ratio, width, height) = if family == "character" {
        crate::ratio_dimensions("3:4", 1365)
    } else {
        crate::ratio_dimensions("16:9", 1536)
    };
    let provider = crate::active_image_provider_for(root, None);
    let req = ImageJobRequest {
        operation: ImageOperation::Generate,
        prompt: prompt.clone(),
        source_image: None,
        source_images: vec![],
        mask_image: None,
        negative_prompt: Some("文字水印、低画质、多人重影、画面残缺".to_owned()),
        preferred_provider_id: None,
        aspect_ratio,
        width,
        height,
        count: 1,
    };
    let bytes = provider.generate(&req)?;
    let cas_meta = crate::design_db::import_asset_bytes(root, &bytes, &format!("{asset_id}.png"))?;

    let dispatch = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        let next_ver_no: i32 = db
            .conn()
            .query_row(
                "SELECT COALESCE(MAX(version_no), 0) + 1 FROM asset_versions WHERE asset_id = ?1",
                params![asset_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let prev_active: Option<String> = db
            .conn()
            .query_row(
                "SELECT active_version_id FROM assets WHERE asset_id = ?1",
                params![asset_id],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None)
            .flatten();
        let new_vid = new_prefixed_id("asv");
        let slots = vec![AssetVisualSlot {
            slot: "front_sheet".to_owned(),
            cas_sha256: cas_meta.sha256.clone(),
            width: cas_meta.width,
            height: cas_meta.height,
            generator_model: provider.name().to_owned(),
            prompt_snapshot: prompt,
        }];
        let now = now_ms();
        // 当用户传入自定义定妆提示词时，同步回写资产身份锁定文本规格，避免纯文生图模型在后续分镜中发生角色/服装漂移
        if let Some(custom_clean) = custom_prompt.map(str::trim).filter(|s| !s.is_empty()) {
            let spec_raw: Option<String> = db
                .conn()
                .query_row(
                    "SELECT canonical_spec_json FROM assets WHERE asset_id = ?1",
                    params![asset_id],
                    |r| r.get(0),
                )
                .optional()
                .unwrap_or(None);
            let mut spec: AssetCanonicalSpec = spec_raw
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_default();
            spec.identity_lock_prompt = custom_clean.to_owned();
            let updated_spec_json = serde_json::to_string(&spec).map_err(|e| e.to_string())?;
            db.conn()
                .execute(
                    "UPDATE assets SET canonical_spec_json = ?1, updated_at = ?2 WHERE asset_id = ?3",
                    params![&updated_spec_json, now, asset_id],
                )
                .map_err(|e| format!("回写资产身份规格失败：{e}"))?;
            let _ = db.conn().execute(
                "UPDATE nkg_entities SET canonical_json = ?1, updated_at = ?2 WHERE asset_id = ?3",
                params![&updated_spec_json, now, asset_id],
            );
        }
        db.conn()
            .execute(
                "INSERT INTO asset_versions (version_id, asset_id, version_no, parent_version_id, approval_status, visual_slots_json, spec_delta_note, created_at)
                 VALUES (?1, ?2, ?3, ?4, 'candidate', ?5, ?6, ?7)",
                params![
                    new_vid,
                    asset_id,
                    next_ver_no,
                    prev_active,
                    serde_json::to_string(&slots).map_err(|e| e.to_string())?,
                    format!("生成「{asset_name}」定妆参考图 v{next_ver_no}"),
                    now,
                ],
            )
            .map_err(|e| format!("写入资产版本失败：{e}"))?;
        db.conn()
            .execute(
                "INSERT OR IGNORE INTO asset_cas_refs (owner_kind, owner_id, cas_sha256, created_at) VALUES ('asset_version', ?1, ?2, ?3)",
                params![new_vid, cas_meta.sha256, now],
            )
            .map_err(|e| e.to_string())?;

        activate_asset_version(&mut db, asset_id, &new_vid)?;
        dispatch_outbox(&mut db)?
    };

    let mut detail = story_detail(root, story_id)?;
    detail["outboxDispatch"] = serde_json::to_value(&dispatch).unwrap_or(Value::Null);
    detail["generatedAssetPath"] = Value::String(cas_meta.file_path);
    Ok(detail)
}

/// 8. 生成单镜首帧图片（自动注入 ReferencePack 多参考图 + CAS 落盘 + Observed + L1 JEV 评审）。
pub fn generate_keyframe(root: &Path, story_id: &str, shot_id: &str) -> Result<Value, String> {
    // 1. 确保已编译（拥有 ReferencePack + CompiledShotPrompts）
    let (shot, pack_ref_paths, ratio_str) = {
        let _guard = lock_db();
        let db = open_db(root)?;
        let shot = load_shot(db.conn(), shot_id)?;
        if shot.story_id != story_id {
            return Err("镜头不属于指定剧集".to_owned());
        }
        let pack = if let Some(pid) = shot.reference_pack_id.as_deref() {
            load_reference_pack(db.conn(), pid)?
        } else {
            assemble_reference_pack(
                db.conn(),
                &shot,
                "keyframe",
                "model_center",
                PROTOCOL_VOLCENGINE_SEEDREAM,
                PROTOCOL_VOLCENGINE_SEEDREAM,
                None,
                None,
            )?
        };
        let shot = load_shot(db.conn(), shot_id)?;
        if shot.compiled_prompts.is_none() {
            compile_shot_prompts(db.conn(), &shot, &pack)?;
        }
        let shot = load_shot(db.conn(), shot_id)?;
        let ref_paths: Vec<PathBuf> = pack
            .items
            .iter()
            .filter_map(|it| resolve_cas_path(root, &it.cas_sha256))
            .map(PathBuf::from)
            .filter(|p| p.is_file())
            .collect();
        let ratio_str: String = db
            .conn()
            .query_row(
                "SELECT adaptation_policy_json FROM stories WHERE story_id = ?1",
                params![story_id],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| {
                v.get("aspectRatio")
                    .and_then(|r| r.as_str())
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| "16:9".to_owned());
        (shot, ref_paths, ratio_str)
    };

    let compiled = shot
        .compiled_prompts
        .as_ref()
        .ok_or_else(|| "镜头缺少编译后的 visualPrompt".to_owned())?;
    let (aspect_ratio, width, height) = crate::ratio_dimensions(&ratio_str, 1536);
    let provider = crate::active_image_provider_for(root, None);
    let use_edit = !pack_ref_paths.is_empty();
    let req = ImageJobRequest {
        operation: if use_edit {
            ImageOperation::Edit
        } else {
            ImageOperation::Generate
        },
        prompt: compiled.visual_prompt.positive.clone(),
        source_image: pack_ref_paths.first().cloned(),
        source_images: pack_ref_paths.clone(),
        mask_image: None,
        negative_prompt: Some(compiled.visual_prompt.negative.clone()),
        preferred_provider_id: None,
        aspect_ratio,
        width,
        height,
        count: 1,
    };

    let img_bytes = if use_edit {
        provider.edit(&req).or_else(|_| provider.generate(&req))?
    } else {
        provider.generate(&req)?
    };
    let cas_meta =
        crate::design_db::import_asset_bytes(root, &img_bytes, &format!("kf-{shot_id}.png"))?;

    let (take_id, report) = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        let take = record_take_generated(
            &mut db,
            NewTakeInput {
                shot_id: shot_id.to_owned(),
                stage: "keyframe".to_owned(),
                provider_id: provider.name().to_owned(),
                protocol: PROTOCOL_VOLCENGINE_SEEDREAM.to_owned(),
                model_id: provider.name().to_owned(),
                provider_params: json!({
                    "ratio": ratio_str,
                    "width": width,
                    "height": height,
                    "referenceCount": pack_ref_paths.len(),
                }),
                upstream_job_id: None,
                idempotency_key: format!("kf:{shot_id}:{}", now_ms()),
                keyframe_cas_sha256: Some(cas_meta.sha256.clone()),
                video_cas_sha256: None,
                end_frame_cas_sha256: None,
                audio_cas_sha256: None,
            },
        )?;
        let obs = MediaObservation {
            magic_valid: true,
            media_kind: "image".to_owned(),
            mime: cas_meta.mime.clone(),
            width: cas_meta.width,
            height: cas_meta.height,
            duration_sec: None,
            fps: None,
            has_audio: false,
            mean_frame_l1_delta: None,
            first_frame_cas_sha256: Some(cas_meta.sha256.clone()),
            middle_frame_cas_sha256: None,
            last_frame_cas_sha256: None,
            visual_summary: Some(format!(
                "首帧已落盘 CAS（{}x{}，注入参考图 {} 张）",
                cas_meta.width,
                cas_meta.height,
                pack_ref_paths.len()
            )),
        };
        let take = record_take_observed(&mut db, &take.take_id, obs)?;
        let shot_now = load_shot(db.conn(), shot_id)?;
        let (l2_trace, _esc, l2_findings) = evaluate_l2_tier(
            root,
            JevStage::KeyframeReview,
            &shot_now,
            take.observation.as_ref(),
        );
        let signals = ExternalTierSignals {
            l2_trace: Some(l2_trace),
            l3_trace: None,
            extra_findings: l2_findings,
        };
        let report = review_observed_take_with_tiers(db.conn(), &shot_now, &take, 0, &signals)?;
        record_take_reviewed(&mut db, &take.take_id, &report, false)?;
        let _ = dispatch_outbox(&mut db);
        (take.take_id, report)
    };

    let mut detail = story_detail(root, story_id)?;
    detail["takeId"] = Value::String(take_id);
    detail["keyframePath"] = Value::String(cas_meta.file_path);
    detail["jevReport"] = serde_json::to_value(&report).unwrap_or(Value::Null);
    Ok(detail)
}

/// 真实 FFmpeg 媒体观测器：验证 MP4 魔数、解析时长、抽首/中/尾帧写入 CAS 并计算真实帧差 `mean_frame_l1_delta`。
fn observe_video_file(root: &Path, video_path: &Path) -> Result<MediaObservation, String> {
    let bytes = std::fs::read(video_path)
        .map_err(|e| format!("读取待观测视频失败（{}）：{e}", video_path.display()))?;
    let magic_valid = is_valid_video_magic(&bytes);
    if !magic_valid {
        return Ok(MediaObservation {
            magic_valid: false,
            media_kind: "video".to_owned(),
            mime: "application/octet-stream".to_owned(),
            ..Default::default()
        });
    }

    let ffmpeg = crate::video_tools::ffmpeg_path()?;
    // 1. 通过 ffmpeg -i stderr 探测真实时长（无需额外部署 ffprobe）
    let probe = Command::new(&ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(video_path)
        .output()
        .map_err(|e| format!("运行 ffmpeg 探测视频信息失败：{e}"))?;
    let stderr = String::from_utf8_lossy(&probe.stderr);
    let duration_sec = parse_ffmpeg_duration(&stderr).unwrap_or(2.0);
    let has_audio = stderr.contains("Audio:");

    let tmp_dir = std::env::temp_dir().join(format!("yz-obs-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&tmp_dir).map_err(|e| e.to_string())?;
    let f1 = tmp_dir.join("first.png");
    let f2 = tmp_dir.join("mid.png");
    let f3 = tmp_dir.join("last.png");

    let mid_ts = (duration_sec * 0.5).max(0.1);
    let last_ts = (duration_sec - 0.12).max(0.15);

    let extract_at = |ts: f64, out: &Path| {
        let _ = Command::new(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-ss",
                &format!("{ts:.3}"),
                "-i",
            ])
            .arg(video_path)
            .args(["-frames:v", "1"])
            .arg(out)
            .status();
    };
    extract_at(0.05, &f1);
    extract_at(mid_ts, &f2);
    extract_at(last_ts, &f3);

    let mut width = 0u32;
    let mut height = 0u32;
    let mut first_cas = None;
    let mut mid_cas = None;
    let mut last_cas = None;

    if f1.is_file() {
        if let Ok(m) = crate::design_db::import_asset_file(root, &f1) {
            width = m.width;
            height = m.height;
            first_cas = Some(m.sha256);
        }
    }
    if f2.is_file() {
        if let Ok(m) = crate::design_db::import_asset_file(root, &f2) {
            mid_cas = Some(m.sha256);
        }
    }
    if f3.is_file() {
        if let Ok(m) = crate::design_db::import_asset_file(root, &f3) {
            last_cas = Some(m.sha256);
        }
    }

    let mean_delta = compute_three_frame_motion_l1(&f1, &f2, &f3);
    let _ = std::fs::remove_dir_all(&tmp_dir);

    Ok(MediaObservation {
        magic_valid: true,
        media_kind: "video".to_owned(),
        mime: "video/mp4".to_owned(),
        width,
        height,
        duration_sec: Some(duration_sec),
        fps: Some(24.0),
        has_audio,
        mean_frame_l1_delta: mean_delta,
        first_frame_cas_sha256: first_cas,
        middle_frame_cas_sha256: mid_cas,
        last_frame_cas_sha256: last_cas,
        visual_summary: Some(format!(
            "实测 {width}x{height} · {:.2}s · 帧差运动量={}",
            duration_sec,
            mean_delta
                .map(|d| format!("{d:.4}"))
                .unwrap_or_else(|| "N/A".to_owned())
        )),
    })
}

fn parse_ffmpeg_duration(stderr: &str) -> Option<f64> {
    let idx = stderr.find("Duration: ")?;
    let rest = &stderr[idx + 10..];
    let token = rest.split(',').next()?.trim();
    let mut parts = token.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let s: f64 = parts.next()?.parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

fn compute_three_frame_motion_l1(f1: &Path, f2: &Path, f3: &Path) -> Option<f64> {
    let load_small = |p: &Path| -> Option<Vec<u8>> {
        let img = image::open(p).ok()?;
        Some(
            img.resize_exact(64, 64, image::imageops::FilterType::Triangle)
                .to_rgb8()
                .into_raw(),
        )
    };
    let a = load_small(f1)?;
    let b = load_small(f2)?;
    let c = load_small(f3)?;
    let pair_l1 = |x: &[u8], y: &[u8]| -> f64 {
        let sum: u64 = x
            .iter()
            .zip(y.iter())
            .map(|(p, q)| (*p as i32 - *q as i32).unsigned_abs() as u64)
            .sum();
        (sum as f64) / (x.len().max(1) as f64 * 255.0)
    };
    Some((pair_l1(&a, &b) + pair_l1(&b, &c)) * 0.5)
}

/// 演练模式专用：用 FFmpeg 生成带真实运动条纹的 2 秒 H.264 MP4，供无界面全链路 CI 验收。
fn render_mock_moving_video_mp4(dest: &Path) -> Result<(), String> {
    let ffmpeg = crate::video_tools::ffmpeg_path()?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let status = Command::new(&ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=640x360:rate=24:duration=2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ])
        .arg(dest)
        .status()
        .map_err(|e| format!("生成演练视频失败：{e}"))?;
    if !status.success() || !dest.is_file() {
        return Err("FFmpeg 演练视频生成未成功".to_owned());
    }
    Ok(())
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateVideoArgs {
    pub story_id: String,
    pub shot_id: String,
    #[serde(default)]
    pub video_engine: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<u32>,
    #[serde(default)]
    pub ratio: Option<String>,
    #[serde(default)]
    pub generate_audio: bool,
    #[serde(default)]
    pub idempotency_key: Option<String>,
}

#[inline(never)]
fn load_video_generation_context(
    root: &Path,
    args: &GenerateVideoArgs,
) -> Result<(ShotRecord, Option<String>, Option<String>, String, u32), String> {
    let _guard = lock_db();
    let db = open_db(root)?;
    let shot = load_shot(db.conn(), &args.shot_id)?;
    if shot.story_id != args.story_id {
        return Err("镜头不属于指定剧集".to_owned());
    }
    // 取最新已审核或已生成的首帧
    let kf_cas: Option<String> = db
        .conn()
        .query_row(
            "SELECT keyframe_cas_sha256 FROM takes
             WHERE shot_id = ?1 AND stage = 'keyframe' AND keyframe_cas_sha256 IS NOT NULL
             ORDER BY created_at DESC LIMIT 1",
            params![&args.shot_id],
            |r| r.get(0),
        )
        .optional()
        .unwrap_or(None)
        .flatten();
    let kf_path = kf_cas.as_deref().and_then(|h| resolve_cas_path(root, h));
    let prior: u32 = db
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM takes WHERE shot_id = ?1 AND stage = 'video' AND lifecycle_state = 'rejected'",
            params![&args.shot_id],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0) as u32;
    let default_ratio: String = db
        .conn()
        .query_row(
            "SELECT adaptation_policy_json FROM stories WHERE story_id = ?1",
            params![&args.story_id],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| {
            v.get("aspectRatio")
                .and_then(|r| r.as_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "16:9".to_owned());
    let ratio = args
        .ratio
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&default_ratio)
        .to_owned();
    Ok((shot, kf_cas, kf_path, ratio, prior))
}

#[inline(never)]
fn generate_video_mock(
    root: &Path,
    args: &GenerateVideoArgs,
    kf_cas: Option<String>,
    ratio: &str,
    idem_key: String,
    prior_video_attempts: u32,
) -> Result<Value, String> {
    let tmp_mp4 =
        std::env::temp_dir().join(format!("yz-mock-{}.mp4", uuid::Uuid::new_v4().simple()));
    render_mock_moving_video_mp4(&tmp_mp4)?;
    let (vid_sha, cas_video_path) = store_video_cas_from_file(root, &tmp_mp4)?;
    let _ = std::fs::remove_file(&tmp_mp4);
    let obs = observe_video_file(root, &cas_video_path)?;

    let (take_id, report) = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        let take = record_take_generated(
            &mut db,
            NewTakeInput {
                shot_id: args.shot_id.clone(),
                stage: "video".to_owned(),
                provider_id: "mock_local".to_owned(),
                protocol: PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
                model_id: "mock-moving-bar-h264".to_owned(),
                provider_params: json!({"mock": true, "ratio": ratio, "durationSec": 2}),
                upstream_job_id: Some(format!("mock-{}", uuid::Uuid::new_v4().simple())),
                idempotency_key: idem_key,
                keyframe_cas_sha256: kf_cas,
                video_cas_sha256: Some(vid_sha),
                end_frame_cas_sha256: obs.last_frame_cas_sha256.clone(),
                audio_cas_sha256: None,
            },
        )?;
        let take = record_take_observed(&mut db, &take.take_id, obs)?;
        let shot_now = load_shot(db.conn(), &args.shot_id)?;
        let (l2_trace, _esc, l2_findings) = evaluate_l2_tier(
            root,
            JevStage::VideoTakeReview,
            &shot_now,
            take.observation.as_ref(),
        );
        let signals = ExternalTierSignals {
            l2_trace: Some(l2_trace),
            l3_trace: None,
            extra_findings: l2_findings,
        };
        let report = review_observed_take_with_tiers(
            db.conn(),
            &shot_now,
            &take,
            prior_video_attempts,
            &signals,
        )?;
        record_take_reviewed(&mut db, &take.take_id, &report, false)?;
        let _ = dispatch_outbox(&mut db);
        (take.take_id, report)
    };
    let mut detail = story_detail(root, &args.story_id)?;
    detail["takeId"] = Value::String(take_id);
    detail["status"] = Value::String("reviewed".to_owned());
    detail["jevReport"] = serde_json::to_value(&report).unwrap_or(Value::Null);
    Ok(detail)
}

#[inline(never)]
fn submit_commercial_video_job(
    root: &Path,
    args: &GenerateVideoArgs,
    kf_path: Option<&str>,
    motion_prompt: &str,
    negative_prompt: Option<String>,
    ratio: &str,
    duration_sec: u32,
) -> Result<(String, String, String, String, String), String> {
    // 真实商业视频提交：按显式选择或自动优先级（火山 Seedance > 硅基流动 Wan2.2 > Muse）
    let engine_choice = args
        .video_engine
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "auto");

    enum Target {
        Seedance(crate::models::VideoServiceRecord),
        SiliconFlow(crate::models::VideoServiceRecord),
        Muse(crate::muse_video::MuseVideoConfig),
    }

    let target = match engine_choice {
        Some(PROTOCOL_VOLCENGINE_SEEDANCE) | Some("seedance") => Target::Seedance(
            crate::models::provider_by_host_with_key(
                root,
                "volces.com",
                DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
            )
            .ok_or_else(|| {
                "尚未配置火山方舟密钥（请在系统设置 → 模型中心添加火山方舟服务）。".to_owned()
            })?,
        ),
        Some(PROTOCOL_SILICONFLOW_WAN) | Some("siliconflow") => Target::SiliconFlow(
            crate::models::provider_by_host_with_key(
                root,
                "siliconflow",
                DEFAULT_SILICONFLOW_WAN_I2V_MODEL,
            )
            .ok_or_else(|| {
                "尚未配置硅基流动密钥（请在系统设置 → 模型中心添加硅基流动服务）。".to_owned()
            })?,
        ),
        Some(PROTOCOL_MUSE_VIDEO) | Some("muse") => Target::Muse(
            crate::resolve_muse_video_config(root)
                .ok_or_else(|| "尚未配置 Muse 视频服务。".to_owned())?,
        ),
        _ => {
            if let Some(m) = crate::resolve_muse_video_config(root) {
                match detect_video_protocol(&m.base_url, &m.model) {
                    Some(PROTOCOL_VOLCENGINE_SEEDANCE) => {
                        Target::Seedance(crate::models::VideoServiceRecord {
                            id: m.provider_id.unwrap_or_else(|| "ark".to_owned()),
                            label: m.label,
                            base_url: m.base_url,
                            model: m.model,
                            key: m.key,
                        })
                    }
                    Some(PROTOCOL_SILICONFLOW_WAN) => {
                        Target::SiliconFlow(crate::models::VideoServiceRecord {
                            id: m.provider_id.unwrap_or_else(|| "siliconflow".to_owned()),
                            label: m.label,
                            base_url: m.base_url,
                            model: m.model,
                            key: m.key,
                        })
                    }
                    _ => Target::Muse(m),
                }
            } else if let Some(s) = crate::models::provider_by_host_with_key(
                root,
                "volces.com",
                DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
            ) {
                Target::Seedance(s)
            } else if let Some(sf) = crate::models::provider_by_host_with_key(
                root,
                "siliconflow",
                DEFAULT_SILICONFLOW_WAN_I2V_MODEL,
            ) {
                Target::SiliconFlow(sf)
            } else {
                return Err("未找到可用视频模型服务。请先在系统设置 → 模型中心配置火山方舟、硅基流动或 Muse 视频服务。".to_owned());
            }
        }
    };

    let mut references = Vec::new();
    if let Some(path_str) = kf_path {
        let data_uri = encode_image_file_as_data_uri(Path::new(path_str))?;
        references.push(VideoReferenceInput {
            role: "first_frame".to_owned(),
            image_data_uri_or_url: data_uri,
        });
    }

    Ok(match target {
        Target::Seedance(rec) => {
            let cfg = VolcengineSeedanceConfig {
                base_url: rec.base_url.clone(),
                api_key: rec.key.clone(),
            };
            let req = VideoGenerateRequest {
                model: rec.model.clone(),
                prompt: motion_prompt.to_owned(),
                negative_prompt,
                ratio: ratio.to_owned(),
                duration_sec,
                generate_audio: args.generate_audio,
                references,
            };
            let res = seedance_submit(&cfg, &req)?;
            (
                rec.id,
                PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
                rec.model,
                rec.base_url,
                res.upstream_job_id,
            )
        }
        Target::SiliconFlow(rec) => {
            let cfg = SiliconFlowWanConfig {
                base_url: rec.base_url.clone(),
                api_key: rec.key.clone(),
            };
            let req = VideoGenerateRequest {
                model: rec.model.clone(),
                prompt: motion_prompt.to_owned(),
                negative_prompt,
                ratio: ratio.to_owned(),
                duration_sec,
                generate_audio: false,
                references,
            };
            let res = siliconflow_submit(&cfg, &req)?;
            (
                rec.id,
                PROTOCOL_SILICONFLOW_WAN.to_owned(),
                rec.model,
                rec.base_url,
                res.upstream_job_id,
            )
        }
        Target::Muse(cfg) => {
            let landscape = ratio != "9:16";
            let res = crate::muse_video::submit(
                &cfg,
                motion_prompt,
                duration_sec,
                landscape,
                kf_path.map(Path::new),
            )?;
            (
                cfg.provider_id.unwrap_or_else(|| "env:muse".to_owned()),
                PROTOCOL_MUSE_VIDEO.to_owned(),
                cfg.model,
                cfg.base_url,
                res.id,
            )
        }
    })
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn record_pending_video_take(
    root: &Path,
    args: &GenerateVideoArgs,
    provider_id: &str,
    protocol: &str,
    model_id: &str,
    base_url: &str,
    upstream_job_id: &str,
    ratio: &str,
    duration_sec: u32,
    idem_key: &str,
    kf_cas: Option<&str>,
) -> Result<String, String> {
    let _guard = lock_db();
    let db = open_db(root)?;
    let next_take_no: i32 = db
        .conn()
        .query_row(
            "SELECT COALESCE(MAX(take_no), 0) + 1 FROM takes WHERE shot_id = ?1 AND stage = 'video'",
            params![&args.shot_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let tid = new_prefixed_id("tk");
    let now = now_ms();
    db.conn()
        .execute(
            "INSERT INTO takes
             (take_id, shot_id, take_no, stage, provider_id, protocol, model_id, provider_params_json,
              upstream_job_id, idempotency_key, keyframe_cas_sha256, lifecycle_state, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'video', ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'reconcile_pending', ?11, ?11)",
            params![
                tid,
                args.shot_id,
                next_take_no,
                provider_id,
                protocol,
                model_id,
                json!({
                    "ratio": ratio,
                    "durationSec": duration_sec,
                    "baseUrl": base_url,
                    "generateAudio": args.generate_audio,
                })
                .to_string(),
                upstream_job_id,
                idem_key,
                kf_cas,
                now,
            ],
        )
        .map_err(|e| format!("记录视频异步 Take 失败：{e}"))?;
    Ok(tid)
}

/// 9. 提交镜头 AI 视频生成（支持火山 Seedance / 硅基流动 Wan2.2-14B / Muse / 显式演练模式）。
pub fn generate_video(root: &Path, args: GenerateVideoArgs) -> Result<Value, String> {
    let (shot, kf_cas, kf_path, ratio, prior_video_attempts) =
        load_video_generation_context(root, &args)?;

    let motion_prompt = shot
        .compiled_prompts
        .as_ref()
        .map(|p| p.motion_prompt.positive.clone())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| shot.shot_purpose.clone());
    let negative_prompt = shot
        .compiled_prompts
        .as_ref()
        .map(|p| p.motion_prompt.negative.clone())
        .filter(|s| !s.trim().is_empty());
    let duration_sec = args
        .duration_sec
        .unwrap_or_else(|| shot.duration_sec.round().clamp(4.0, 10.0) as u32);
    let idem_key = args
        .idempotency_key
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("vid:{}:{}", args.shot_id, now_ms()));

    // 显式演练模式：立刻产出带真实运动条纹的 MP4 并走完 Observed → JEV Reviewed 全链路
    if is_mock_mode(root) {
        return generate_video_mock(root, &args, kf_cas, &ratio, idem_key, prior_video_attempts);
    }

    let (provider_id, protocol, model_id, base_url, upstream_job_id) = submit_commercial_video_job(
        root,
        &args,
        kf_path.as_deref(),
        &motion_prompt,
        negative_prompt,
        &ratio,
        duration_sec,
    )?;

    // 写入 Take（状态为 reconcile_pending 直到上游成片下载完成才进入 generated → observed → reviewed）
    let take_id = record_pending_video_take(
        root,
        &args,
        &provider_id,
        &protocol,
        &model_id,
        &base_url,
        &upstream_job_id,
        &ratio,
        duration_sec,
        &idem_key,
        kf_cas.as_deref(),
    )?;

    let mut detail = story_detail(root, &args.story_id)?;
    detail["takeId"] = Value::String(take_id);
    detail["upstreamJobId"] = Value::String(upstream_job_id);
    detail["status"] = Value::String("running".to_owned());
    Ok(detail)
}

/// 10. 轮询并同步异步视频 Take：下载校验 MP4 → CAS 落盘 → FFmpeg 抽三帧观测 → L1 JEV 评审。
pub fn sync_video_take(root: &Path, story_id: &str, take_id: &str) -> Result<Value, String> {
    let take = {
        let _guard = lock_db();
        let db = open_db(root)?;
        load_take(db.conn(), take_id)?
    };
    if take.lifecycle_state != TakeLifecycleState::ReconcilePending {
        let mut detail = story_detail(root, story_id)?;
        detail["syncStatus"] = Value::String(take.lifecycle_state.as_str().to_owned());
        return Ok(detail);
    }
    let upstream_id = take
        .upstream_job_id
        .as_deref()
        .ok_or_else(|| "该 Take 缺少 upstream_job_id".to_owned())?;
    let expected_url = take
        .provider_params
        .get("baseUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let poll_outcome = match take.protocol.as_str() {
        PROTOCOL_VOLCENGINE_SEEDANCE => {
            let rec = crate::models::provider_by_id_with_key(root, &take.provider_id)
                .ok_or_else(|| format!("找不到原火山方舟服务（ID: {}）", take.provider_id))?;
            if !expected_url.is_empty()
                && rec.base_url.trim_end_matches('/') != expected_url.trim_end_matches('/')
            {
                return Err("原服务基址已变更，已拒绝跨端点误查。".to_owned());
            }
            seedance_poll(
                &VolcengineSeedanceConfig {
                    base_url: rec.base_url,
                    api_key: rec.key,
                },
                upstream_id,
            )?
        }
        PROTOCOL_SILICONFLOW_WAN => {
            let rec = crate::models::provider_by_id_with_key(root, &take.provider_id)
                .ok_or_else(|| format!("找不到原硅基流动服务（ID: {}）", take.provider_id))?;
            if !expected_url.is_empty()
                && rec.base_url.trim_end_matches('/') != expected_url.trim_end_matches('/')
            {
                return Err("原服务基址已变更，已拒绝跨端点误查。".to_owned());
            }
            siliconflow_poll(
                &SiliconFlowWanConfig {
                    base_url: rec.base_url,
                    api_key: rec.key,
                },
                upstream_id,
            )?
        }
        _ => {
            let cfg = crate::resolve_muse_video_config_by_id(root, &take.provider_id)
                .or_else(|| crate::resolve_muse_video_config(root))
                .ok_or_else(|| "找不到原 Muse 视频服务配置".to_owned())?;
            let tmp_dir = root.join("videos");
            match crate::muse_video::poll_detailed(&cfg, &tmp_dir, upstream_id)? {
                crate::muse_video::MusePollOutcome::Queued => {
                    VideoPollOutcome::Pending { progress: None }
                }
                crate::muse_video::MusePollOutcome::Running(p) => {
                    VideoPollOutcome::Running { progress: p }
                }
                crate::muse_video::MusePollOutcome::Succeeded { path } => {
                    VideoPollOutcome::Succeeded {
                        download_url: format!("local://{path}"),
                    }
                }
                crate::muse_video::MusePollOutcome::Failed(e)
                | crate::muse_video::MusePollOutcome::DownloadFailed { error: e, .. } => {
                    VideoPollOutcome::Failed { error: e }
                }
                crate::muse_video::MusePollOutcome::Cancelled => VideoPollOutcome::Cancelled,
            }
        }
    };

    match poll_outcome {
        VideoPollOutcome::Pending { progress } | VideoPollOutcome::Running { progress } => {
            let mut detail = story_detail(root, story_id)?;
            detail["syncStatus"] = Value::String("running".to_owned());
            detail["progress"] = progress.map(|p| json!(p)).unwrap_or(Value::Null);
            Ok(detail)
        }
        VideoPollOutcome::Failed { error } => {
            {
                let _guard = lock_db();
                let db = open_db(root)?;
                db.conn()
                    .execute(
                        "UPDATE takes SET lifecycle_state = 'failed', error_message = ?1, updated_at = ?2 WHERE take_id = ?3",
                        params![error, now_ms(), take_id],
                    )
                    .map_err(|e| e.to_string())?;
            }
            let mut detail = story_detail(root, story_id)?;
            detail["syncStatus"] = Value::String("failed".to_owned());
            detail["error"] = Value::String(error);
            Ok(detail)
        }
        VideoPollOutcome::Cancelled => {
            {
                let _guard = lock_db();
                let db = open_db(root)?;
                db.conn()
                    .execute(
                        "UPDATE takes SET lifecycle_state = 'failed', error_message = '上游已取消', updated_at = ?1 WHERE take_id = ?2",
                        params![now_ms(), take_id],
                    )
                    .map_err(|e| e.to_string())?;
            }
            let mut detail = story_detail(root, story_id)?;
            detail["syncStatus"] = Value::String("cancelled".to_owned());
            Ok(detail)
        }
        VideoPollOutcome::Succeeded { download_url } => {
            let local_mp4 = if let Some(local) = download_url.strip_prefix("local://") {
                PathBuf::from(local)
            } else {
                let tmp_dl = std::env::temp_dir()
                    .join(format!("yz-dl-{}.mp4", uuid::Uuid::new_v4().simple()));
                download_video_verified(&download_url, None, &tmp_dl)?;
                tmp_dl
            };
            let (vid_sha, cas_video_path) = store_video_cas_from_file(root, &local_mp4)?;
            if !download_url.starts_with("local://") {
                let _ = std::fs::remove_file(&local_mp4);
            }
            let obs = observe_video_file(root, &cas_video_path)?;

            let report = {
                let _guard = lock_db();
                let mut db = open_db(root)?;
                // reconcile_pending → generated → observed → reviewed/rejected
                db.conn()
                    .execute(
                        "UPDATE takes SET lifecycle_state = 'generated', video_cas_sha256 = ?1, end_frame_cas_sha256 = ?2, updated_at = ?3 WHERE take_id = ?4",
                        params![vid_sha, obs.last_frame_cas_sha256, now_ms(), take_id],
                    )
                    .map_err(|e| e.to_string())?;
                let take_obs = record_take_observed(&mut db, take_id, obs)?;
                let shot_now = load_shot(db.conn(), &take_obs.shot_id)?;
                let prior: u32 = db
                    .conn()
                    .query_row(
                        "SELECT COUNT(*) FROM takes WHERE shot_id = ?1 AND stage = 'video' AND lifecycle_state = 'rejected'",
                        params![&take_obs.shot_id],
                        |r| r.get::<_, i64>(0),
                    )
                    .unwrap_or(0) as u32;
                let (l2_trace, _esc, l2_findings) = evaluate_l2_tier(
                    root,
                    JevStage::VideoTakeReview,
                    &shot_now,
                    take_obs.observation.as_ref(),
                );
                let signals = ExternalTierSignals {
                    l2_trace: Some(l2_trace),
                    l3_trace: None,
                    extra_findings: l2_findings,
                };
                let report = review_observed_take_with_tiers(
                    db.conn(),
                    &shot_now,
                    &take_obs,
                    prior,
                    &signals,
                )?;
                record_take_reviewed(&mut db, take_id, &report, false)?;
                let _ = dispatch_outbox(&mut db);
                report
            };
            let mut detail = story_detail(root, story_id)?;
            detail["syncStatus"] = Value::String("done".to_owned());
            detail["jevReport"] = serde_json::to_value(&report).unwrap_or(Value::Null);
            Ok(detail)
        }
    }
}

/// 11. 通过 Story Commit Barrier 提交镜头并立即执行全部内置幂等 Hooks。
pub fn commit_shot(
    root: &Path,
    story_id: &str,
    shot_id: &str,
    take_id: &str,
    human_override_reason: Option<&str>,
) -> Result<Value, String> {
    let (event_id, dispatch) = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        let shot = load_shot(db.conn(), shot_id)?;
        if shot.story_id != story_id {
            return Err("镜头不属于指定剧集".to_owned());
        }
        // 如果用户明确提供了人工覆盖原因且 Take 当前在 observed/rejected，则先记为人工审核通过的 reviewed
        let tk = load_take(db.conn(), take_id)?;
        if human_override_reason.is_some()
            && matches!(
                tk.lifecycle_state,
                TakeLifecycleState::Observed | TakeLifecycleState::Rejected
            )
        {
            db.conn()
                .execute(
                    "UPDATE takes SET lifecycle_state = 'reviewed', updated_at = ?1 WHERE take_id = ?2",
                    params![now_ms(), take_id],
                )
                .map_err(|e| e.to_string())?;
        }
        let eid = commit_shot_take(&mut db, shot_id, take_id, human_override_reason)
            .map_err(|e| format!("{}::{}", e.code, e.message))?;
        let summary = dispatch_outbox(&mut db)?;

        // P3：若该镜经历过修复重拍或 JEV 告警后最终被作者采纳提交，自动生成一条候选生产经验（author_confirmed = 0）
        let prior_failed_report: Option<(String, String)> = db
            .conn()
            .query_row(
                "SELECT report_id, findings_json FROM jev_reports
                 WHERE shot_id = ?1 AND verdict IN ('REPAIR_REQUIRED', 'PASS_WITH_WARNINGS', 'HUMAN_REVIEW_REQUIRED')
                 ORDER BY created_at DESC LIMIT 1",
                params![shot_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .unwrap_or(None);
        if let Some((rep_id, findings_raw)) = prior_failed_report {
            let exists: i64 = db
                .conn()
                .query_row(
                    "SELECT COUNT(*) FROM production_experiences WHERE source_report_id = ?1",
                    params![&rep_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if exists == 0 {
                let first_summary = serde_json::from_str::<Vec<Value>>(&findings_raw)
                    .ok()
                    .and_then(|arr| {
                        arr.first().and_then(|f| {
                            f.get("summary").and_then(|s| s.as_str()).map(str::to_owned)
                        })
                    })
                    .unwrap_or_else(|| format!("镜头 #{} 修复后通过提交", shot.episode_shot_order));
                let motion_hint = shot.compiled_prompts.as_ref().map(|p| {
                    p.motion_prompt
                        .positive
                        .chars()
                        .take(120)
                        .collect::<String>()
                });
                let _ = create_candidate_experience(
                    db.conn(),
                    Some(story_id),
                    "story",
                    &tk.protocol,
                    &tk.model_id,
                    "repair_verified",
                    &format!("修复采纳沉淀：{first_summary}"),
                    &ExperienceRule {
                        visual_hint: None,
                        motion_hint,
                        negative_hint: None,
                    },
                    Some(&rep_id),
                );
            }
        }

        (eid, summary)
    };

    let mut detail = story_detail(root, story_id)?;
    detail["commitEventId"] = Value::String(event_id);
    detail["outboxDispatch"] = serde_json::to_value(&dispatch).unwrap_or(Value::Null);
    Ok(detail)
}

/// 12. 导出整集 MP4（复用 `video_tools::render` + P3 对白配音轨与 BGM 混音；诚实区分纯视频镜头 vs 首帧补位）。
pub fn export_episode(
    data: &UserData,
    story_id: &str,
    allow_keyframe_fallback: bool,
    burn_subtitles: bool,
    include_voice_audio: bool,
    bgm_mood: Option<&str>,
) -> Result<Value, String> {
    let root = data.root();
    let (ratio, clips, clip_sources, voice_tracks): (
        String,
        Vec<crate::video_tools::VideoClip>,
        Vec<Value>,
        Vec<(f64, String)>,
    ) = {
        let _guard = lock_db();
        let db = open_db(root)?;
        let ratio: String = db
            .conn()
            .query_row(
                "SELECT adaptation_policy_json FROM stories WHERE story_id = ?1",
                params![story_id],
                |r| r.get::<_, String>(0),
            )
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| {
                v.get("aspectRatio")
                    .and_then(|r| r.as_str())
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| "16:9".to_owned());

        let mut stmt = db
            .conn()
            .prepare(
                "SELECT shot_id FROM shots WHERE story_id = ?1 ORDER BY episode_shot_order ASC",
            )
            .map_err(|e| e.to_string())?;
        let shot_ids: Vec<String> = stmt
            .query_map(params![story_id], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();

        let mut clips = Vec::new();
        let mut sources = Vec::new();
        let mut voices: Vec<(f64, String)> = Vec::new();
        let mut cursor_sec: f64 = 0.0;
        for sid in shot_ids {
            let shot = load_shot(db.conn(), &sid)?;
            if shot.lifecycle_state == ShotLifecycleState::Stale {
                return Err(format!(
                    "导出被门禁拦截：镜头 #{}（{}）处于已过期（stale）状态，请先增量重算后再定版导出。",
                    shot.episode_shot_order,
                    shot.stale_reason.as_deref().unwrap_or("上游资产已变更")
                ));
            }
            // 优先取 active_take_id 的视频，其次取该镜最新视频，其次（若允许）取首帧图
            let mut chosen_path: Option<(String, &str, f64)> = None;
            if let Some(active_tid) = shot.active_take_id.as_deref() {
                if let Ok(tk) = load_take(db.conn(), active_tid) {
                    if let Some(vp) = tk
                        .video_cas_sha256
                        .as_deref()
                        .and_then(|h| resolve_cas_path(root, h))
                    {
                        let dur = tk
                            .observation
                            .as_ref()
                            .and_then(|o| o.duration_sec)
                            .unwrap_or(shot.duration_sec)
                            .clamp(1.0, 15.0);
                        chosen_path = Some((vp, "committed_video", dur));
                    } else if allow_keyframe_fallback {
                        if let Some(kp) = tk
                            .keyframe_cas_sha256
                            .as_deref()
                            .and_then(|h| resolve_cas_path(root, h))
                        {
                            chosen_path = Some((
                                kp,
                                "committed_keyframe",
                                shot.duration_sec.clamp(1.0, 15.0),
                            ));
                        }
                    }
                }
            }
            if chosen_path.is_none() {
                let latest_vid: Option<(String, Option<String>)> = db
                    .conn()
                    .query_row(
                        "SELECT video_cas_sha256, observation_json FROM takes
                         WHERE shot_id = ?1 AND video_cas_sha256 IS NOT NULL
                         ORDER BY created_at DESC LIMIT 1",
                        params![&sid],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .unwrap_or(None);
                if let Some((vsha, obs_raw)) = latest_vid {
                    if let Some(vp) = resolve_cas_path(root, &vsha) {
                        let dur = obs_raw
                            .as_deref()
                            .and_then(|s| serde_json::from_str::<MediaObservation>(s).ok())
                            .and_then(|o| o.duration_sec)
                            .unwrap_or(shot.duration_sec)
                            .clamp(1.0, 15.0);
                        chosen_path = Some((vp, "candidate_video", dur));
                    }
                }
            }
            if chosen_path.is_none() && allow_keyframe_fallback {
                let latest_kf: Option<String> = db
                    .conn()
                    .query_row(
                        "SELECT keyframe_cas_sha256 FROM takes
                         WHERE shot_id = ?1 AND keyframe_cas_sha256 IS NOT NULL
                         ORDER BY created_at DESC LIMIT 1",
                        params![&sid],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap_or(None);
                if let Some(ksha) = latest_kf {
                    if let Some(kp) = resolve_cas_path(root, &ksha) {
                        chosen_path =
                            Some((kp, "keyframe_fallback", shot.duration_sec.clamp(1.0, 15.0)));
                    }
                }
            }

            if let Some((path, kind, dur)) = chosen_path {
                if include_voice_audio {
                    let audio_sha: Option<String> = db
                        .conn()
                        .query_row(
                            "SELECT audio_cas_sha256 FROM takes
                             WHERE shot_id = ?1 AND audio_cas_sha256 IS NOT NULL
                             ORDER BY created_at DESC LIMIT 1",
                            params![&sid],
                            |r| r.get(0),
                        )
                        .optional()
                        .unwrap_or(None);
                    if let Some(ap) = audio_sha.as_deref().and_then(|h| resolve_cas_path(root, h)) {
                        let start_off = shot
                            .film_dsl
                            .audio
                            .dialogue
                            .first()
                            .map(|d| d.start_offset_sec.clamp(0.15, (dur - 0.5).max(0.15)))
                            .unwrap_or(0.25);
                        voices.push((cursor_sec + start_off, ap));
                    }
                }
                let caption = if burn_subtitles {
                    shot.film_dsl
                        .audio
                        .dialogue
                        .first()
                        .map(|d| d.text.clone())
                        .filter(|s| !s.trim().is_empty())
                } else {
                    None
                };
                // 真实视频保留自身运动；若为首帧补位（预览版），自动按镜头运镜意图映射 FFmpeg Ken Burns 缓动，告别静止死图
                let is_still_fallback = matches!(kind, "committed_keyframe" | "keyframe_fallback");
                let clip_motion = if is_still_fallback {
                    let m = shot.film_dsl.camera.motion.to_ascii_lowercase();
                    if m.contains("pull") || m.contains("out") {
                        "out"
                    } else if m.contains("left") {
                        "left"
                    } else if m.contains("track") || m.contains("pan") || m.contains("right") {
                        "right"
                    } else if m.contains("push") || m.contains("in") || m.contains("tilt") {
                        "in"
                    } else if shot.episode_shot_order % 2 == 0 {
                        "out"
                    } else {
                        "in"
                    }
                } else {
                    "none"
                };
                clips.push(crate::video_tools::VideoClip {
                    path: path.clone(),
                    duration: dur,
                    motion: clip_motion.to_owned(),
                    caption,
                });
                sources.push(json!({
                    "shotId": sid,
                    "order": shot.episode_shot_order,
                    "sourceKind": kind,
                    "clipMotion": clip_motion,
                    "path": path,
                    "durationSec": dur,
                    "timelineOffsetSec": cursor_sec,
                }));
                cursor_sec += dur;
            }
        }
        (ratio, clips, sources, voices)
    };

    if clips.is_empty() {
        return Err(if allow_keyframe_fallback {
            "当前剧集还没有任何已生成的首帧或视频镜头，请先生成至少 1 个镜头后再导出。".to_owned()
        } else {
            "当前剧集还没有已生成的视频片段（如需用首帧补位导出预览版，请勾选允许首帧补位）。"
                .to_owned()
        });
    }

    let (width, height) = match ratio.as_str() {
        "9:16" => (720, 1280),
        "1:1" => (960, 960),
        _ => (1280, 720),
    };
    let all_still_preview = clip_sources.iter().all(|c| {
        matches!(
            c["sourceKind"].as_str(),
            Some("committed_keyframe" | "keyframe_fallback")
        )
    });
    let plan = crate::video_tools::VideoPlan {
        clips,
        width,
        height,
        fps: 24,
        transition: if all_still_preview { "fade" } else { "none" }.to_owned(),
        transition_duration: None,
        music: None,
        music_volume: None,
        fit: Some("cover".to_owned()),
        subtitle_preset: None,
        hook_text: None,
        voiceover: None,
    };
    let mut result = crate::video_tools::render(data, &plan)?;
    let clean_bgm = bgm_mood
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "none");
    let mut has_audio = false;
    if !voice_tracks.is_empty() || clean_bgm.is_some() {
        let mixed = mix_episode_audio_tracks(
            root,
            Path::new(&result.path),
            result.duration,
            &voice_tracks,
            clean_bgm,
        )?;
        let _ = std::fs::remove_file(&result.path);
        result.path = mixed.to_string_lossy().into_owned();
        has_audio = true;
    }

    // 记录 episode.exported.v1 领域事件
    {
        let _guard = lock_db();
        let db = open_db(root)?;
        let now = now_ms();
        let eid = new_prefixed_id("evt");
        let payload = json!({
            "path": result.path,
            "width": result.width,
            "height": result.height,
            "durationSec": result.duration,
            "shotCount": clip_sources.len(),
            "allowKeyframeFallback": allow_keyframe_fallback,
            "hasAudio": has_audio,
            "voiceTrackCount": voice_tracks.len(),
            "bgmMood": clean_bgm.unwrap_or("none"),
            "clips": clip_sources,
        });
        db.conn()
            .execute(
                "INSERT INTO domain_events (event_id, story_id, event_type, aggregate_kind, aggregate_id, idempotency_key, payload_json, occurred_at)
                 VALUES (?1, ?2, 'episode.exported.v1', 'story', ?2, ?3, ?4, ?5)",
                params![eid, story_id, format!("export:{story_id}:{now}"), payload.to_string(), now],
            )
            .map_err(|e| e.to_string())?;
    }

    let mut detail = story_detail(root, story_id)?;
    detail["exportResult"] = json!({
        "path": result.path,
        "width": result.width,
        "height": result.height,
        "durationSec": result.duration,
        "shotCount": clip_sources.len(),
        "hasAudio": has_audio,
        "voiceTrackCount": voice_tracks.len(),
        "bgmMood": clean_bgm.unwrap_or("none"),
        "clips": clip_sources,
    });
    Ok(detail)
}

// ── P2：三层叙事知识图谱、资产时间态状态机、历史版本回切与单镜回滚 ────────

pub fn nkg_snapshot(
    root: &Path,
    story_id: &str,
    day_index: Option<i32>,
    clock_order: Option<i32>,
) -> Result<Value, String> {
    let _guard = lock_db();
    let db = open_db(root)?;
    let clock = match (day_index, clock_order) {
        (Some(d), Some(o)) => Some(yz_story_video::models::StoryClock::new(d, "SLICE", o)),
        _ => None,
    };
    let snap = query_nkg_snapshot(db.conn(), story_id, clock)?;
    serde_json::to_value(&snap).map_err(|e| e.to_string())
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NkgUpsertRelationArgs {
    pub story_id: String,
    pub source_entity_id: String,
    pub target_entity_id: String,
    pub relation_type: String,
    #[serde(default = "default_day")]
    pub day_index: i32,
    #[serde(default)]
    pub clock_order: i32,
    #[serde(default)]
    pub note: String,
}

fn default_day() -> i32 {
    1
}

pub fn nkg_upsert_relation(root: &Path, args: NkgUpsertRelationArgs) -> Result<Value, String> {
    {
        let _guard = lock_db();
        let db = open_db(root)?;
        let clock =
            yz_story_video::models::StoryClock::new(args.day_index, "REL", args.clock_order);
        upsert_nkg_relation(
            db.conn(),
            &args.story_id,
            &args.source_entity_id,
            &args.target_entity_id,
            &args.relation_type,
            &clock,
            None,
            &args.note,
        )?;
    }
    nkg_snapshot(
        root,
        &args.story_id,
        Some(args.day_index),
        Some(args.clock_order),
    )
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NkgUpsertKnowledgeArgs {
    pub story_id: String,
    pub character_entity_id: String,
    pub fact_or_clue_id: String,
    pub epistemic_state: String,
    #[serde(default = "default_day")]
    pub day_index: i32,
    #[serde(default)]
    pub clock_order: i32,
    #[serde(default)]
    pub learned_in_shot_id: Option<String>,
    #[serde(default)]
    pub believed_value: Option<String>,
}

pub fn nkg_upsert_knowledge(root: &Path, args: NkgUpsertKnowledgeArgs) -> Result<Value, String> {
    {
        let _guard = lock_db();
        let db = open_db(root)?;
        let clock =
            yz_story_video::models::StoryClock::new(args.day_index, "KNW", args.clock_order);
        upsert_character_knowledge(
            db.conn(),
            &args.story_id,
            &args.character_entity_id,
            &args.fact_or_clue_id,
            &args.epistemic_state,
            &clock,
            args.learned_in_shot_id.as_deref(),
            args.believed_value.as_deref(),
        )?;
    }
    nkg_snapshot(
        root,
        &args.story_id,
        Some(args.day_index),
        Some(args.clock_order),
    )
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NkgAddCausalEdgeArgs {
    pub story_id: String,
    pub from_event_id: String,
    pub to_event_id: String,
    pub edge_type: String,
}

pub fn nkg_add_causal_edge(root: &Path, args: NkgAddCausalEdgeArgs) -> Result<Value, String> {
    {
        let _guard = lock_db();
        let db = open_db(root)?;
        add_event_causal_edge(
            db.conn(),
            &args.from_event_id,
            &args.to_event_id,
            &args.edge_type,
        )?;
    }
    nkg_snapshot(root, &args.story_id, None, None)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetUpsertStateArgs {
    pub story_id: String,
    pub asset_id: String,
    #[serde(default = "default_day")]
    pub day_index: i32,
    #[serde(default)]
    pub clock_order: i32,
    pub state_payload: Value,
    #[serde(default)]
    pub caused_by_shot_id: Option<String>,
}

pub fn asset_upsert_state(root: &Path, args: AssetUpsertStateArgs) -> Result<Value, String> {
    let dispatch = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        let clock =
            yz_story_video::models::StoryClock::new(args.day_index, "STATE", args.clock_order);
        upsert_asset_story_state(
            &mut db,
            &args.story_id,
            &args.asset_id,
            &clock,
            args.state_payload,
            None,
            args.caused_by_shot_id.as_deref(),
        )?;
        dispatch_outbox(&mut db)?
    };
    let mut detail = story_detail(root, &args.story_id)?;
    detail["outboxDispatch"] = serde_json::to_value(&dispatch).unwrap_or(Value::Null);
    Ok(detail)
}

pub fn asset_activate_version(
    root: &Path,
    story_id: &str,
    asset_id: &str,
    version_id: &str,
) -> Result<Value, String> {
    let dispatch = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        activate_asset_version(&mut db, asset_id, version_id)?;
        dispatch_outbox(&mut db)?
    };
    let mut detail = story_detail(root, story_id)?;
    detail["outboxDispatch"] = serde_json::to_value(&dispatch).unwrap_or(Value::Null);
    Ok(detail)
}

pub fn rollback_shot(root: &Path, story_id: &str, shot_id: &str) -> Result<Value, String> {
    let (event_id, dispatch) = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        let shot = load_shot(db.conn(), shot_id)?;
        if shot.story_id != story_id {
            return Err("镜头不属于指定剧集".to_owned());
        }
        let eid = rollback_shot_commit(&mut db, shot_id)?;
        let summary = dispatch_outbox(&mut db)?;
        (eid, summary)
    };
    let mut detail = story_detail(root, story_id)?;
    detail["rollbackEventId"] = Value::String(event_id);
    detail["outboxDispatch"] = serde_json::to_value(&dispatch).unwrap_or(Value::Null);
    Ok(detail)
}

// ── P3：三层混合 JEV（L2 SystemOne + L3 多模态 VLM）+ 靶向修复闭环 + 配音混音 + 生产经验记忆 ──

/// L2 快速结构化判断门（复用 `harness_rs::jev::JevClient` 与 Windows 凭据管理器 `YunZhang/Jev`）。
fn evaluate_l2_tier(
    root: &Path,
    stage: JevStage,
    shot: &ShotRecord,
    observation: Option<&MediaObservation>,
) -> (Value, bool, Vec<JevFinding>) {
    if is_mock_mode(root) {
        return (
            json!({
                "status": "ok",
                "source": "mock_typesafe_jev",
                "model": "jev-mock",
                "latencyMs": 3,
                "escalateToL3": shot.film_dsl.is_key_turning_shot,
            }),
            shot.film_dsl.is_key_turning_shot,
            vec![],
        );
    }

    let state_cfg = crate::jev::state_of(root);
    let Some((api_key, _origin)) = crate::jev::resolve_key() else {
        return (
            json!({
                "status": "fallback",
                "source": "fallback",
                "reason": "jev_key_not_configured",
                "escalateToL3": shot.film_dsl.is_key_turning_shot,
            }),
            shot.film_dsl.is_key_turning_shot,
            vec![],
        );
    };
    if !state_cfg.enabled {
        return (
            json!({
                "status": "fallback",
                "source": "fallback",
                "reason": "jev_disabled_in_settings",
                "escalateToL3": shot.film_dsl.is_key_turning_shot,
            }),
            shot.film_dsl.is_key_turning_shot,
            vec![],
        );
    }

    let pack = build_l2_question_pack(stage, shot, observation);
    let questions = build_l2_systemone_questions(stage);
    let cfg = harness_rs::jev::JevConfig {
        api_key,
        base_url: state_cfg.base_url.clone(),
        model: state_cfg.model.clone(),
        timeout_ms: 1500,
        enabled: true,
        fast_path: false,
    };
    let client = harness_rs::jev::JevClient::new(cfg, harness_rs::jev::UreqTransport);
    let started = std::time::Instant::now();
    match client.evaluate(&json!(pack.state_summary), &questions) {
        Ok(resp) => {
            let mut extra_findings = Vec::new();
            let mut escalate_l3 = shot.film_dsl.is_key_turning_shot;
            if let Some(harness_rs::jev::JevAnswer::Choice { choice, .. }) =
                resp.answers.get("q_escalate_vlm")
            {
                if choice.eq_ignore_ascii_case("yes") {
                    escalate_l3 = true;
                }
            }
            if let Some(harness_rs::jev::JevAnswer::Noul { noul }) =
                resp.answers.get("q_still_pure")
            {
                if *noul < 0.35 {
                    extra_findings.push(make_jev_finding(
                        JevDomain::Cinematic,
                        FindingSeverity::Warn,
                        "CIN_L2_STILL_PROMPT_RISK",
                        format!(
                            "L2 TypeSafe JEV 提示首帧提示词可能混入跨时刻过程描述（置信 {:.2}）",
                            1.0 - noul
                        ),
                        "visual_prompt",
                        Some(RepairAction::RecompileVisualPrompt),
                        vec![json!({"noul": noul})],
                    ));
                }
            }
            if let Some(harness_rs::jev::JevAnswer::Noul { noul }) =
                resp.answers.get("q_motion_clear")
            {
                if *noul < 0.35 {
                    extra_findings.push(make_jev_finding(
                        JevDomain::Cinematic,
                        FindingSeverity::Warn,
                        "CIN_L2_MOTION_PROMPT_WEAK",
                        format!(
                            "L2 TypeSafe JEV 提示运动提示词动作轨迹不够明确（置信 {:.2}）",
                            1.0 - noul
                        ),
                        "motion_prompt",
                        Some(RepairAction::RecompileMotionPrompt),
                        vec![json!({"noul": noul})],
                    ));
                }
            }
            (
                json!({
                    "status": "ok",
                    "source": "typesafe_jev",
                    "model": resp.model,
                    "latencyMs": started.elapsed().as_millis() as u64,
                    "escalateToL3": escalate_l3,
                    "answers": resp.raw_answers,
                }),
                escalate_l3,
                extra_findings,
            )
        }
        Err(reason) => (
            json!({
                "status": "fallback",
                "source": "fallback",
                "reason": reason,
                "escalateToL3": true,
            }),
            true,
            vec![],
        ),
    }
}

/// L3 多模态视觉抽帧核验（复用 `crate::chat::complete_with_images_blocking`，无视觉能力时诚实记录跳过原因）。
fn evaluate_l3_vlm_tier(
    root: &Path,
    shot: &ShotRecord,
    take: &TakeRecord,
    ref_paths: &[PathBuf],
) -> (Value, Vec<JevFinding>) {
    let mut frame_paths: Vec<PathBuf> = Vec::new();
    let mut frame_roles: Vec<&str> = Vec::new();
    if let Some(obs) = take.observation.as_ref() {
        for (role, maybe_sha) in [
            ("first", obs.first_frame_cas_sha256.as_deref()),
            ("middle", obs.middle_frame_cas_sha256.as_deref()),
            ("last", obs.last_frame_cas_sha256.as_deref()),
        ] {
            if let Some(p) = maybe_sha
                .and_then(|s| resolve_cas_path(root, s))
                .map(PathBuf::from)
            {
                if p.is_file() {
                    frame_paths.push(p);
                    frame_roles.push(role);
                }
            }
        }
    }
    if frame_paths.is_empty() {
        if let Some(p) = take
            .keyframe_cas_sha256
            .as_deref()
            .and_then(|s| resolve_cas_path(root, s))
            .map(PathBuf::from)
            .filter(|p| p.is_file())
        {
            frame_paths.push(p);
            frame_roles.push("keyframe");
        }
    }
    if frame_paths.is_empty() {
        return (
            json!({
                "status": "skipped",
                "l3SkippedReason": "no_observed_frames_on_disk",
                "inspectedFrames": [],
            }),
            vec![],
        );
    }

    // 本地演练模式：核查真实落盘的抽帧文件与帧差指标，零外网调用
    if is_mock_mode(root) {
        let motion_delta = take
            .observation
            .as_ref()
            .and_then(|o| o.mean_frame_l1_delta)
            .unwrap_or(0.08);
        let mut findings = Vec::new();
        if take.stage == "video" && motion_delta < 0.025 {
            findings.push(make_jev_finding(
                JevDomain::Cinematic,
                FindingSeverity::Blocker,
                "CIN_STATIC_OR_WEAK_MOTION",
                format!("L3 视觉核验确认首/中/尾帧几乎静止（delta={motion_delta:.4}），未完成预期表演动作"),
                "motion_prompt_or_provider",
                Some(RepairAction::RecompileMotionPrompt),
                vec![json!({"meanFrameL1Delta": motion_delta})],
            ));
        }
        return (
            json!({
                "status": "ok",
                "source": "mock_vlm_vision",
                "model": "mock-vlm-reviewer",
                "inspectedFrames": frame_roles,
                "referenceCount": ref_paths.len().min(2),
                "scores": {
                    "characterConsistency": 92,
                    "propContinuity": 90,
                    "motionCompletion": if findings.is_empty() { 88 } else { 32 }
                }
            }),
            findings,
        );
    }

    let Ok(chat_cfg) = crate::chat::resolve_config(root) else {
        return (
            json!({
                "status": "skipped",
                "l3SkippedReason": "no_vision_model_configured",
                "inspectedFrames": frame_roles,
            }),
            vec![],
        );
    };

    let mut all_images: Vec<PathBuf> = ref_paths.iter().take(2).cloned().collect();
    all_images.extend(frame_paths.iter().cloned());
    let path_refs: Vec<&Path> = all_images.iter().map(PathBuf::as_path).collect();

    let system = "你是电影级 AI 视频质检评审员（L3 VLM）。请严格按 JSON 输出视觉连续性审查结论，禁止输出任何多余解释：\
    {\"characterConsistency\":0-100,\"propContinuity\":0-100,\"motionCompletion\":0-100,\"passed\":true/false,\
    \"findings\":[{\"domain\":\"visual|cinematic|narrative\",\"severity\":\"blocker|warn\",\"code\":\"VIS_CHAR_IDENTITY_DRIFT|VIS_PROP_MISSING_OR_MORPHS|CIN_STATIC_OR_WEAK_MOTION|VIS_OUTFIT_STATE_MISMATCH\",\"summary\":\"中文具体问题\",\"repairAction\":\"RECOMPILE_MOTION_PROMPT|REGEN_KEYFRAME|SWITCH_PROVIDER_OR_SEED|REBIND_REFERENCE_PACK\"}]}";
    let prompt = format!(
        "镜头 #{}（{}）：{}\n起始约束：{}\n结束目标：{}\n前 {} 张为资产参考图，后 {} 张为实测抽帧（{:?}）。请核查人物一致、道具连贯与动作完成度。",
        shot.episode_shot_order,
        shot.story_clock.display_time,
        shot.shot_purpose,
        serde_json::to_string(&shot.film_dsl.start_state_assertions).unwrap_or_default(),
        serde_json::to_string(&shot.film_dsl.end_state_deltas).unwrap_or_default(),
        ref_paths.len().min(2),
        frame_paths.len(),
        frame_roles,
    );

    let started = std::time::Instant::now();
    match crate::chat::complete_with_images_blocking(
        &chat_cfg,
        Some(system),
        &prompt,
        &path_refs,
        700,
    ) {
        Ok(raw) => {
            if let Some(parsed) = extract_json_object(&raw) {
                let mut findings = Vec::new();
                if let Some(arr) = parsed.get("findings").and_then(|v| v.as_array()) {
                    for item in arr {
                        let dom = match item
                            .get("domain")
                            .and_then(|v| v.as_str())
                            .unwrap_or("visual")
                        {
                            "narrative" => JevDomain::Narrative,
                            "cinematic" => JevDomain::Cinematic,
                            "production" => JevDomain::Production,
                            _ => JevDomain::Visual,
                        };
                        let sev = match item
                            .get("severity")
                            .and_then(|v| v.as_str())
                            .unwrap_or("warn")
                        {
                            "blocker" => FindingSeverity::Blocker,
                            "info" => FindingSeverity::Info,
                            _ => FindingSeverity::Warn,
                        };
                        let code = item
                            .get("code")
                            .and_then(|v| v.as_str())
                            .unwrap_or("VIS_L3_CONTINUITY_ISSUE");
                        let summary = item
                            .get("summary")
                            .and_then(|v| v.as_str())
                            .unwrap_or("L3 视觉核验发现画面一致性问题");
                        let act = match item
                            .get("repairAction")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                        {
                            "RECOMPILE_MOTION_PROMPT" => Some(RepairAction::RecompileMotionPrompt),
                            "REGEN_KEYFRAME" => Some(RepairAction::RegenKeyframe),
                            "SWITCH_PROVIDER_OR_SEED" => Some(RepairAction::SwitchProviderOrSeed),
                            "REBIND_REFERENCE_PACK" => Some(RepairAction::RebindReferencePack),
                            "RECOMPILE_VISUAL_PROMPT" => Some(RepairAction::RecompileVisualPrompt),
                            _ => None,
                        };
                        findings.push(make_jev_finding(
                            dom,
                            sev,
                            code,
                            summary,
                            "l3_vlm_inspection",
                            act,
                            vec![json!({"inspectedFrames": frame_roles})],
                        ));
                    }
                }
                (
                    json!({
                        "status": "ok",
                        "source": "vlm_vision",
                        "model": chat_cfg.model,
                        "latencyMs": started.elapsed().as_millis() as u64,
                        "inspectedFrames": frame_roles,
                        "scores": {
                            "characterConsistency": parsed.get("characterConsistency").and_then(|v| v.as_u64()).unwrap_or(80),
                            "propContinuity": parsed.get("propContinuity").and_then(|v| v.as_u64()).unwrap_or(80),
                            "motionCompletion": parsed.get("motionCompletion").and_then(|v| v.as_u64()).unwrap_or(80),
                        }
                    }),
                    findings,
                )
            } else {
                (
                    json!({
                        "status": "skipped",
                        "l3SkippedReason": "vlm_response_not_json",
                        "model": chat_cfg.model,
                        "inspectedFrames": frame_roles,
                    }),
                    vec![],
                )
            }
        }
        Err(err) => (
            json!({
                "status": "skipped",
                "l3SkippedReason": format!("vlm_call_failed: {err}"),
                "model": chat_cfg.model,
                "inspectedFrames": frame_roles,
            }),
            vec![],
        ),
    }
}

/// P3-1. 对单镜执行完整三层 JEV 深度质检（L1 确定性硬规则 + L2 SystemOne + L3 多模态 VLM 抽帧核验）。
pub fn deep_review_shot(
    root: &Path,
    story_id: &str,
    shot_id: &str,
    take_id: Option<&str>,
    run_vlm: bool,
) -> Result<Value, String> {
    let (shot, take, ref_paths, prior_attempts) = {
        let _guard = lock_db();
        let db = open_db(root)?;
        let shot = load_shot(db.conn(), shot_id)?;
        if shot.story_id != story_id {
            return Err("镜头不属于指定剧集".to_owned());
        }
        let target_tid = if let Some(tid) = take_id.map(str::trim).filter(|s| !s.is_empty()) {
            tid.to_owned()
        } else {
            db.conn()
                .query_row(
                    "SELECT take_id FROM takes WHERE shot_id = ?1 AND stage IN ('video', 'keyframe') AND observation_json IS NOT NULL
                     ORDER BY CASE stage WHEN 'video' THEN 0 ELSE 1 END, created_at DESC LIMIT 1",
                    params![shot_id],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "该镜头尚未生成经过观测的首帧或视频，请先生成后再深度质检".to_owned())?
        };
        let take = load_take(db.conn(), &target_tid)?;
        let ref_paths: Vec<PathBuf> = shot
            .reference_pack_id
            .as_deref()
            .and_then(|pid| load_reference_pack(db.conn(), pid).ok())
            .map(|p| {
                p.items
                    .iter()
                    .filter_map(|it| resolve_cas_path(root, &it.cas_sha256))
                    .map(PathBuf::from)
                    .filter(|p| p.is_file())
                    .collect()
            })
            .unwrap_or_default();
        let prior: u32 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM takes WHERE shot_id = ?1 AND stage = ?2 AND lifecycle_state = 'rejected'",
                params![shot_id, &take.stage],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as u32;
        (shot, take, ref_paths, prior)
    };

    let stage = if take.stage == "video" {
        JevStage::VideoTakeReview
    } else {
        JevStage::KeyframeReview
    };
    let (l2_trace, escalate_l3, mut extra_findings) =
        evaluate_l2_tier(root, stage, &shot, take.observation.as_ref());
    let l3_trace = if run_vlm || escalate_l3 || shot.film_dsl.is_key_turning_shot {
        let (l3_val, l3_findings) = evaluate_l3_vlm_tier(root, &shot, &take, &ref_paths);
        extra_findings.extend(l3_findings);
        Some(l3_val)
    } else {
        Some(json!({"status": "skipped", "l3SkippedReason": "not_requested"}))
    };

    let report = {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        let signals = ExternalTierSignals {
            l2_trace: Some(l2_trace),
            l3_trace,
            extra_findings,
        };
        let rep =
            review_observed_take_with_tiers(db.conn(), &shot, &take, prior_attempts, &signals)?;
        if take.lifecycle_state == TakeLifecycleState::Observed {
            record_take_reviewed(&mut db, &take.take_id, &rep, false)?;
            let _ = dispatch_outbox(&mut db);
        }
        rep
    };

    let mut detail = story_detail(root, story_id)?;
    detail["jevReport"] = serde_json::to_value(&report).unwrap_or(Value::Null);
    Ok(detail)
}

/// P3-2. 执行最新 JEV 报告的靶向修复路由（保留已通过首帧、严格遵守单镜最多 2 次自动重试防烧钱护栏）。
pub fn apply_repair(
    root: &Path,
    story_id: &str,
    shot_id: &str,
    report_id: Option<&str>,
    preferred_video_engine: Option<&str>,
) -> Result<Value, String> {
    let (plan, current_protocol, prior_repairs) = {
        let _guard = lock_db();
        let db = open_db(root)?;
        let shot = load_shot(db.conn(), shot_id)?;
        if shot.story_id != story_id {
            return Err("镜头不属于指定剧集".to_owned());
        }
        let rp_raw: Option<String> = if let Some(rid) =
            report_id.map(str::trim).filter(|s| !s.is_empty())
        {
            db.conn()
                .query_row(
                    "SELECT repair_plan_json FROM jev_reports WHERE report_id = ?1 AND shot_id = ?2",
                    params![rid, shot_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .flatten()
        } else {
            db.conn()
                .query_row(
                    "SELECT repair_plan_json FROM jev_reports WHERE shot_id = ?1 AND repair_plan_json IS NOT NULL
                     ORDER BY created_at DESC LIMIT 1",
                    params![shot_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .flatten()
        };
        let plan_json = rp_raw.ok_or_else(|| {
            "当前镜头没有待执行的靶向修复方案（最新 JEV 报告已通过或无 Blocker）".to_owned()
        })?;
        let plan: RepairPlan =
            serde_json::from_str(&plan_json).map_err(|e| format!("解析修复方案失败：{e}"))?;
        let last_proto: String = db
            .conn()
            .query_row(
                "SELECT protocol FROM takes WHERE shot_id = ?1 AND stage = 'video' ORDER BY created_at DESC LIMIT 1",
                params![shot_id],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None)
            .unwrap_or_else(|| PROTOCOL_VOLCENGINE_SEEDANCE.to_owned());
        let prior_repairs: u32 = db
            .conn()
            .query_row(
                "SELECT COUNT(*) FROM takes WHERE shot_id = ?1 AND idempotency_key LIKE 'repair:%'",
                params![shot_id],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0) as u32;
        (plan, last_proto, prior_repairs)
    };

    if plan.action == RepairAction::HumanEscalation || prior_repairs >= DEFAULT_MAX_AUTO_RETRIES {
        return Err(format!(
            "已触达单镜自动修复上限（{prior_repairs}/{DEFAULT_MAX_AUTO_RETRIES} 次）或需人工审批：暂停自动重跑，请导演对比历史 Take 手动处理。"
        ));
    }
    if plan.action == RepairAction::PatchStoryOrBeat {
        return Err(format!(
            "该问题属于叙事/剧本层冲突（{}），请先在「叙事图谱」或镜头对白中修正后再重新编译。",
            plan.patch_hints.join("；")
        ));
    }

    let repair_hint = plan
        .patch_hints
        .first()
        .cloned()
        .unwrap_or_else(|| "强化主体动作幅度与起止完成度".to_owned());

    let mut out = match plan.action {
        RepairAction::RebindReferencePack => compile_shot(root, story_id, shot_id, None, None)?,
        RepairAction::RecompileVisualPrompt | RepairAction::RegenKeyframe => {
            {
                let _guard = lock_db();
                let db = open_db(root)?;
                let mut shot = load_shot(db.conn(), shot_id)?;
                if let Some(ref mut compiled) = shot.compiled_prompts {
                    for bad in ["随后转身离开", "接着跑向", "然后突然爆炸", "先拿起再放下"]
                    {
                        compiled.visual_prompt.positive =
                            compiled.visual_prompt.positive.replace(bad, "");
                    }
                    compiled.visual_prompt.positive = format!(
                        "{}。修复要求：仅保持静止起始瞬间画面，{}",
                        compiled.visual_prompt.positive.trim_end_matches('。'),
                        repair_hint
                    );
                    db.conn()
                        .execute(
                            "UPDATE shots SET compiled_prompts_json = ?1, updated_at = ?2 WHERE shot_id = ?3",
                            params![
                                serde_json::to_string(&compiled).map_err(|e| e.to_string())?,
                                now_ms(),
                                shot_id,
                            ],
                        )
                        .map_err(|e| e.to_string())?;
                }
            }
            generate_keyframe(root, story_id, shot_id)?
        }
        RepairAction::RecompileMotionPrompt
        | RepairAction::RegenVideoTake
        | RepairAction::SwitchProviderOrSeed => {
            {
                let _guard = lock_db();
                let db = open_db(root)?;
                let mut shot = load_shot(db.conn(), shot_id)?;
                if let Some(ref mut compiled) = shot.compiled_prompts {
                    compiled.motion_prompt.positive = format!(
                        "{}。靶向修复加强：{}，动作起止明确流畅",
                        compiled.motion_prompt.positive.trim_end_matches('。'),
                        repair_hint
                    );
                    db.conn()
                        .execute(
                            "UPDATE shots SET compiled_prompts_json = ?1, updated_at = ?2 WHERE shot_id = ?3",
                            params![
                                serde_json::to_string(&compiled).map_err(|e| e.to_string())?,
                                now_ms(),
                                shot_id,
                            ],
                        )
                        .map_err(|e| e.to_string())?;
                }
            }
            let switched_engine = if plan.action == RepairAction::SwitchProviderOrSeed {
                preferred_video_engine.map(str::to_owned).or_else(|| {
                    if current_protocol == PROTOCOL_VOLCENGINE_SEEDANCE {
                        Some(PROTOCOL_SILICONFLOW_WAN.to_owned())
                    } else {
                        Some(PROTOCOL_VOLCENGINE_SEEDANCE.to_owned())
                    }
                })
            } else {
                preferred_video_engine.map(str::to_owned)
            };
            generate_video(
                root,
                GenerateVideoArgs {
                    story_id: story_id.to_owned(),
                    shot_id: shot_id.to_owned(),
                    video_engine: switched_engine,
                    duration_sec: None,
                    ratio: None,
                    generate_audio: false,
                    idempotency_key: Some(format!("repair:{shot_id}:{}", now_ms())),
                },
            )?
        }
        RepairAction::PatchStoryOrBeat | RepairAction::HumanEscalation => unreachable!(),
    };

    out["appliedRepairAction"] = serde_json::to_value(plan.action).unwrap_or(Value::Null);
    out["preservedKeyframe"] = Value::Bool(plan.preserve_keyframe);
    Ok(out)
}

/// 演练模式专用：用 FFmpeg 生成可真实播放的 1.8 秒 WAV 语音占位音频，确保离线混音全链路可验。
fn render_mock_voice_wav_bytes(freq_hz: u32, duration_sec: f64) -> Result<Vec<u8>, String> {
    let ffmpeg = crate::video_tools::ffmpeg_path()?;
    let tmp_wav =
        std::env::temp_dir().join(format!("yz-mock-tts-{}.wav", uuid::Uuid::new_v4().simple()));
    let dur = duration_sec.clamp(0.8, 6.0);
    let fade_st = (dur - 0.25).max(0.1);
    let expr = format!(
        "sine=frequency={freq_hz}:sample_rate=44100:duration={dur:.2},afade=t=in:d=0.08,afade=t=out:st={fade_st:.2}:d=0.25,volume=0.25"
    );
    let status = Command::new(&ffmpeg)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            &expr,
            "-ac",
            "2",
        ])
        .arg(&tmp_wav)
        .status()
        .map_err(|e| format!("生成演练音频失败：{e}"))?;
    if !status.success() || !tmp_wav.is_file() {
        return Err("FFmpeg 生成演练配音 WAV 失败".to_owned());
    }
    let bytes = std::fs::read(&tmp_wav).map_err(|e| format!("读取演练音频失败：{e}"))?;
    let _ = std::fs::remove_file(&tmp_wav);
    Ok(bytes)
}

/// P3-3. 为单镜生成对白配音（真实模式复用模型中心 `voice::speak_blocking`；演练模式生成真实 WAV 并落盘 CAS）。
pub fn generate_shot_audio(
    root: &Path,
    story_id: &str,
    shot_id: &str,
    voice: Option<&str>,
    custom_text: Option<&str>,
) -> Result<Value, String> {
    let (shot, dialogue_text, speaker_bound_voice) = {
        let _guard = lock_db();
        let db = open_db(root)?;
        let shot = load_shot(db.conn(), shot_id)?;
        if shot.story_id != story_id {
            return Err("镜头不属于指定剧集".to_owned());
        }
        let text = custom_text
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| {
                shot.film_dsl
                    .audio
                    .dialogue
                    .iter()
                    .map(|d| d.text.trim())
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join("。")
            });
        if text.is_empty() {
            return Err("该镜头暂无对白文案：请先在镜头表单填写对白，或传入配音文本".to_owned());
        }
        // 自动按说话角色资产绑定的 voice_id / 性别推断音色，杜绝“女角色开口男声”穿帮
        let speaker_voice: Option<String> = shot
            .film_dsl
            .audio
            .dialogue
            .first()
            .map(|d| d.speaker_asset_id.as_str())
            .filter(|id| !id.trim().is_empty())
            .and_then(|aid| {
                db.conn()
                    .query_row(
                        "SELECT name, canonical_spec_json FROM assets WHERE asset_id = ?1",
                        params![aid],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                    )
                    .optional()
                    .ok()
                    .flatten()
                    .map(|(name, spec_raw)| {
                        let spec: AssetCanonicalSpec =
                            serde_json::from_str(&spec_raw).unwrap_or_default();
                        let (_, v) = infer_character_voice(
                            spec.gender.as_deref(),
                            spec.voice_id.as_deref(),
                            &spec.identity_lock_prompt,
                            &name,
                            0,
                        );
                        v
                    })
            });
        (shot, text, speaker_voice)
    };

    let effective_voice_short = voice
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or(speaker_bound_voice);

    let (audio_bytes, ext, provider_name, model_name, resolved_voice_label) = if is_mock_mode(root)
    {
        let freq = match effective_voice_short.as_deref() {
            Some("anna" | "bella" | "claire" | "diana") => 520,
            _ => 340 + ((shot.episode_shot_order.max(1) as u32 % 4) * 35),
        };
        let dur = ((dialogue_text.chars().count() as f64) * 0.14).clamp(1.2, 4.5);
        let bytes = render_mock_voice_wav_bytes(freq, dur)?;
        (
            bytes,
            "wav".to_owned(),
            "mock_local_tts".to_owned(),
            "ffmpeg-mock-tts".to_owned(),
            effective_voice_short
                .clone()
                .unwrap_or_else(|| "alex".to_owned()),
        )
    } else {
        let cfg = crate::voice::resolve_config(root)?;
        let model = if cfg.tts_model.trim().is_empty() {
            cfg.model.clone()
        } else {
            cfg.tts_model.clone()
        };
        // 硅基流动 CosyVoice2 要求音色格式为 `{model}:{speaker}`（如 `FunAudioLLM/CosyVoice2-0.5B:anna`），
        // 优先用用户手工传入音色，其次用说话角色绑定的专属音色，最后才兜底默认音色。
        let resolved_voice: Option<String> = match effective_voice_short.as_deref() {
            Some(v) => {
                if cfg.base_url.to_ascii_lowercase().contains("siliconflow") && !v.contains(':') {
                    Some(format!("{model}:{v}"))
                } else {
                    Some(v.to_owned())
                }
            }
            None => {
                if cfg.base_url.to_ascii_lowercase().contains("siliconflow") {
                    Some(format!("{model}:alex"))
                } else {
                    None
                }
            }
        };
        let (bytes, mime) =
            crate::voice::speak_blocking(&cfg, &dialogue_text, resolved_voice.as_deref())?;
        let ext = if mime.contains("wav") {
            "wav"
        } else if mime.contains("ogg") {
            "ogg"
        } else if mime.contains("mp4") || mime.contains("m4a") {
            "m4a"
        } else {
            "mp3"
        };
        (
            bytes,
            ext.to_owned(),
            cfg.label.clone(),
            model,
            resolved_voice.unwrap_or_else(|| "default".to_owned()),
        )
    };

    let (audio_sha, audio_path) = store_audio_cas_bytes(root, &audio_bytes, &ext)?;

    {
        let _guard = lock_db();
        let mut db = open_db(root)?;
        let now = now_ms();
        // 记录一条 audio Take 持久化配音历史，同时将最新视频 Take 的 audio_cas_sha256 同步关联
        let tk = record_take_generated(
            &mut db,
            NewTakeInput {
                shot_id: shot_id.to_owned(),
                stage: "audio".to_owned(),
                provider_id: provider_name,
                protocol: "openai_tts".to_owned(),
                model_id: model_name,
                provider_params: json!({
                    "voice": resolved_voice_label,
                    "textChars": dialogue_text.chars().count(),
                }),
                upstream_job_id: None,
                idempotency_key: format!("tts:{shot_id}:{now}"),
                keyframe_cas_sha256: None,
                video_cas_sha256: None,
                end_frame_cas_sha256: None,
                audio_cas_sha256: Some(audio_sha.clone()),
            },
        )?;
        db.conn()
            .execute(
                "INSERT OR IGNORE INTO asset_cas_refs (owner_kind, owner_id, cas_sha256, created_at) VALUES ('take_audio', ?1, ?2, ?3)",
                params![tk.take_id, &audio_sha, now],
            )
            .map_err(|e| e.to_string())?;
        // 同步回填到本镜最新的视频 Take（如有），便于单镜与导出直接取用
        let _ = db.conn().execute(
            "UPDATE takes SET audio_cas_sha256 = ?1, updated_at = ?2
             WHERE take_id = (SELECT take_id FROM takes WHERE shot_id = ?3 AND stage = 'video' ORDER BY created_at DESC LIMIT 1)",
            params![&audio_sha, now, shot_id],
        );
        let _ = dispatch_outbox(&mut db);
    }

    let mut detail = story_detail(root, story_id)?;
    detail["audioCasSha256"] = Value::String(audio_sha);
    detail["audioPath"] = Value::String(audio_path.to_string_lossy().into_owned());
    detail["resolvedVoice"] = Value::String(resolved_voice_label);
    Ok(detail)
}

/// 使用 FFmpeg 将单镜对白音轨（按镜头时间轴对齐）与可选 BGM 氛围音轨混音封装到成片 MP4。
fn mix_episode_audio_tracks(
    root: &Path,
    video_only_mp4: &Path,
    total_duration_sec: f64,
    voice_tracks: &[(f64, String)],
    bgm_mood: Option<&str>,
) -> Result<PathBuf, String> {
    let ffmpeg = crate::video_tools::ffmpeg_path()?;
    let output_dir = root.join("videos");
    std::fs::create_dir_all(&output_dir).map_err(|e| e.to_string())?;
    let out_path = output_dir.join(format!(
        "render-audio-{}.mp4",
        uuid::Uuid::new_v4().simple()
    ));
    let dur = total_duration_sec.max(0.5);
    let fade_st = (dur - 1.2).max(0.0);

    let mut cmd = Command::new(&ffmpeg);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(video_only_mp4);

    let mut filter_parts: Vec<String> = Vec::new();
    let mut mix_labels: Vec<String> = Vec::new();
    let mut next_input_idx: usize = 1;

    for (i, (offset_sec, path)) in voice_tracks.iter().enumerate() {
        if !Path::new(path).is_file() {
            continue;
        }
        cmd.arg("-i").arg(path);
        let delay_ms = (*offset_sec * 1000.0).round().max(0.0) as u64;
        let lbl = format!("[va{i}]");
        filter_parts.push(format!(
            "[{next_input_idx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,adelay={delay_ms}|{delay_ms},volume=1.5{lbl}"
        ));
        mix_labels.push(lbl);
        next_input_idx += 1;
    }

    if let Some(mood) = bgm_mood {
        let lavfi_src = match mood {
            "suspense_rain" => Some((
                format!("anoisesrc=d={dur:.2}:c=brown:a=0.08"),
                "lowpass=f=480",
                0.42,
            )),
            "tense_cello" => Some((
                format!("sine=frequency=98:sample_rate=44100:duration={dur:.2}"),
                "lowpass=f=320",
                0.22,
            )),
            "warm_piano" => Some((
                format!("sine=frequency=261.63:sample_rate=44100:duration={dur:.2}"),
                "lowpass=f=600",
                0.18,
            )),
            _ => None,
        };
        if let Some((src, eq, vol)) = lavfi_src {
            cmd.args(["-f", "lavfi", "-i", &src]);
            filter_parts.push(format!(
                "[{next_input_idx}:a]{eq},aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume={vol:.2},afade=t=in:d=0.5,afade=t=out:st={fade_st:.2}:d=1.2[bgm]"
            ));
            mix_labels.push("[bgm]".to_owned());
        } else if Path::new(mood).is_file() {
            cmd.args(["-stream_loop", "-1", "-i", mood]);
            filter_parts.push(format!(
                "[{next_input_idx}:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,volume=0.22,afade=t=out:st={fade_st:.2}:d=1.2[bgm]"
            ));
            mix_labels.push("[bgm]".to_owned());
        }
    }

    if mix_labels.is_empty() {
        return Ok(video_only_mp4.to_path_buf());
    }

    if mix_labels.len() == 1 {
        filter_parts.push(format!("{}apad=whole_dur={dur:.3}[aout]", mix_labels[0]));
    } else {
        filter_parts.push(format!(
            "{}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur={dur:.3}[aout]",
            mix_labels.join(""),
            mix_labels.len()
        ));
    }

    let filter_graph = filter_parts.join(";");
    let output = cmd
        .args([
            "-filter_complex",
            &filter_graph,
            "-map",
            "0:v:0",
            "-map",
            "[aout]",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-t",
            &format!("{dur:.3}"),
            "-movflags",
            "+faststart",
        ])
        .arg(&out_path)
        .output()
        .map_err(|e| format!("调用 FFmpeg 混音失败：{e}"))?;

    if !output.status.success() || !out_path.is_file() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("FFmpeg 音轨混音封装失败：{}", stderr.trim()));
    }
    Ok(out_path)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExperienceCreateArgs {
    pub story_id: String,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub provider_protocol: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    pub pattern_summary: String,
    #[serde(default)]
    pub visual_hint: Option<String>,
    #[serde(default)]
    pub motion_hint: Option<String>,
    #[serde(default)]
    pub negative_hint: Option<String>,
    #[serde(default)]
    pub source_report_id: Option<String>,
}

/// P3-4. 新增候选生产经验（默认 `candidate`，需作者显式确认后才注入 Prompt Compiler）。
pub fn experience_create(root: &Path, args: ExperienceCreateArgs) -> Result<Value, String> {
    let exp_id = {
        let _guard = lock_db();
        let db = open_db(root)?;
        create_candidate_experience(
            db.conn(),
            Some(&args.story_id),
            args.scope.as_deref().unwrap_or("story"),
            args.provider_protocol.as_deref().unwrap_or("any"),
            args.model_id.as_deref().unwrap_or("any"),
            args.category.as_deref().unwrap_or("prompt_guardrail"),
            &args.pattern_summary,
            &ExperienceRule {
                visual_hint: args.visual_hint,
                motion_hint: args.motion_hint,
                negative_hint: args.negative_hint,
            },
            args.source_report_id.as_deref(),
        )?
    };
    let mut detail = story_detail(root, &args.story_id)?;
    detail["createdExperienceId"] = Value::String(exp_id);
    Ok(detail)
}

/// P3-5. 作者确认生效 / 停用某条生产经验（`candidate | confirmed | disabled`）。
pub fn experience_update_status(
    root: &Path,
    story_id: &str,
    experience_id: &str,
    status: &str,
) -> Result<Value, String> {
    {
        let _guard = lock_db();
        let db = open_db(root)?;
        update_experience_status(db.conn(), experience_id, status)?;
    }
    story_detail(root, story_id)
}

/// P3-6. 一键遗忘并删除指定生产经验。
pub fn experience_delete(
    root: &Path,
    story_id: &str,
    experience_id: &str,
) -> Result<Value, String> {
    {
        let _guard = lock_db();
        let db = open_db(root)?;
        delete_experience(db.conn(), experience_id)?;
    }
    story_detail(root, story_id)
}

#[tauri::command]
pub async fn story_video_list(state: tauri::State<'_, crate::AppState>) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || list_stories(&root))
        .await
        .map_err(|e| format!("读取剧集列表失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_seed_golden(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || seed_golden_story(&root))
        .await
        .map_err(|e| format!("载入黄金剧集失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_draft_screenplay(
    state: tauri::State<'_, crate::AppState>,
    title: String,
    novel_text: String,
    genre: Option<String>,
    visual_style: Option<String>,
    target_shots: Option<usize>,
    use_ai: Option<bool>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = DraftScreenplayArgs {
        title,
        novel_text,
        genre,
        visual_style,
        target_shots,
        use_ai: use_ai.unwrap_or(true),
    };
    tauri::async_runtime::spawn_blocking(move || draft_screenplay(&root, args))
        .await
        .map_err(|e| format!("生成影视剧本草稿失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_create_from_novel(
    state: tauri::State<'_, crate::AppState>,
    title: String,
    novel_text: String,
    genre: Option<String>,
    visual_style: Option<String>,
    aspect_ratio: Option<String>,
    target_shots: Option<usize>,
    use_ai: Option<bool>,
    screenplay_text: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = CreateFromNovelArgs {
        title,
        novel_text,
        genre,
        visual_style,
        aspect_ratio,
        target_shots,
        use_ai: use_ai.unwrap_or(true),
        screenplay_text,
    };
    tauri::async_runtime::spawn_blocking(move || create_from_novel(&root, args))
        .await
        .map_err(|e| format!("创建剧集失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_update_asset_spec(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    asset_id: String,
    identity_lock_prompt: Option<String>,
    gender: Option<String>,
    voice_id: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = UpdateAssetSpecArgs {
        story_id,
        asset_id,
        identity_lock_prompt,
        gender,
        voice_id,
    };
    tauri::async_runtime::spawn_blocking(move || update_asset_spec(&root, args))
        .await
        .map_err(|e| format!("保存资产设定失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_detail(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || story_detail(&root, &story_id))
        .await
        .map_err(|e| format!("读取剧集详情失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_update_shot(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: String,
    shot_purpose: Option<String>,
    duration_sec: Option<f64>,
    camera_motion: Option<String>,
    framing: Option<String>,
    camera_angle: Option<String>,
    action: Option<String>,
    visual_prompt_positive: Option<String>,
    motion_prompt_positive: Option<String>,
    dialogue_text: Option<String>,
    speaker_asset_id: Option<String>,
    pin_locked: Option<bool>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = UpdateShotArgs {
        story_id,
        shot_id,
        shot_purpose,
        duration_sec,
        camera_motion,
        framing,
        camera_angle,
        action,
        visual_prompt_positive,
        motion_prompt_positive,
        dialogue_text,
        speaker_asset_id,
        pin_locked,
    };
    tauri::async_runtime::spawn_blocking(move || update_shot(&root, args))
        .await
        .map_err(|e| format!("保存镜头修改失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_compile_shot(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: String,
    target_protocol: Option<String>,
    overrides: Option<ReferencePackOverrides>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        compile_shot(
            &root,
            &story_id,
            &shot_id,
            target_protocol.as_deref(),
            overrides,
        )
    })
    .await
    .map_err(|e| format!("编译镜头失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_generate_asset_visual(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    asset_id: String,
    custom_prompt: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        generate_asset_visual(&root, &story_id, &asset_id, custom_prompt.as_deref())
    })
    .await
    .map_err(|e| format!("生成资产参考图失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_generate_keyframe(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || generate_keyframe(&root, &story_id, &shot_id))
        .await
        .map_err(|e| format!("生成首帧失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_generate_video(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: String,
    video_engine: Option<String>,
    duration_sec: Option<u32>,
    ratio: Option<String>,
    generate_audio: Option<bool>,
    idempotency_key: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = GenerateVideoArgs {
        story_id,
        shot_id,
        video_engine,
        duration_sec,
        ratio,
        generate_audio: generate_audio.unwrap_or(false),
        idempotency_key,
    };
    tauri::async_runtime::spawn_blocking(move || generate_video(&root, args))
        .await
        .map_err(|e| format!("提交视频生成失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_sync_video_take(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    take_id: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || sync_video_take(&root, &story_id, &take_id))
        .await
        .map_err(|e| format!("同步视频状态失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_commit_shot(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: String,
    take_id: String,
    human_override_reason: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        commit_shot(
            &root,
            &story_id,
            &shot_id,
            &take_id,
            human_override_reason.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("提交镜头失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_export_episode(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    allow_keyframe_fallback: Option<bool>,
    burn_subtitles: Option<bool>,
    include_voice_audio: Option<bool>,
    bgm_mood: Option<String>,
) -> Result<Value, String> {
    let data = state.data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        export_episode(
            &data,
            &story_id,
            allow_keyframe_fallback.unwrap_or(false),
            burn_subtitles.unwrap_or(false),
            include_voice_audio.unwrap_or(true),
            bgm_mood.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("导出整集 MP4 失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_nkg_snapshot(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    day_index: Option<i32>,
    clock_order: Option<i32>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        nkg_snapshot(&root, &story_id, day_index, clock_order)
    })
    .await
    .map_err(|e| format!("读取叙事知识图谱失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_nkg_upsert_relation(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    source_entity_id: String,
    target_entity_id: String,
    relation_type: String,
    day_index: Option<i32>,
    clock_order: Option<i32>,
    note: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = NkgUpsertRelationArgs {
        story_id,
        source_entity_id,
        target_entity_id,
        relation_type,
        day_index: day_index.unwrap_or(1),
        clock_order: clock_order.unwrap_or(0),
        note: note.unwrap_or_default(),
    };
    tauri::async_runtime::spawn_blocking(move || nkg_upsert_relation(&root, args))
        .await
        .map_err(|e| format!("保存时态关系失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_nkg_upsert_knowledge(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    character_entity_id: String,
    fact_or_clue_id: String,
    epistemic_state: String,
    day_index: Option<i32>,
    clock_order: Option<i32>,
    learned_in_shot_id: Option<String>,
    believed_value: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = NkgUpsertKnowledgeArgs {
        story_id,
        character_entity_id,
        fact_or_clue_id,
        epistemic_state,
        day_index: day_index.unwrap_or(1),
        clock_order: clock_order.unwrap_or(0),
        learned_in_shot_id,
        believed_value,
    };
    tauri::async_runtime::spawn_blocking(move || nkg_upsert_knowledge(&root, args))
        .await
        .map_err(|e| format!("保存角色认知状态失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_nkg_add_causal_edge(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    from_event_id: String,
    to_event_id: String,
    edge_type: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = NkgAddCausalEdgeArgs {
        story_id,
        from_event_id,
        to_event_id,
        edge_type,
    };
    tauri::async_runtime::spawn_blocking(move || nkg_add_causal_edge(&root, args))
        .await
        .map_err(|e| format!("添加因果边失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_asset_upsert_state(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    asset_id: String,
    day_index: Option<i32>,
    clock_order: Option<i32>,
    state_payload: Value,
    caused_by_shot_id: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = AssetUpsertStateArgs {
        story_id,
        asset_id,
        day_index: day_index.unwrap_or(1),
        clock_order: clock_order.unwrap_or(0),
        state_payload,
        caused_by_shot_id,
    };
    tauri::async_runtime::spawn_blocking(move || asset_upsert_state(&root, args))
        .await
        .map_err(|e| format!("写入资产时间态失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_asset_activate_version(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    asset_id: String,
    version_id: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        asset_activate_version(&root, &story_id, &asset_id, &version_id)
    })
    .await
    .map_err(|e| format!("切换资产版本失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_rollback_shot(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || rollback_shot(&root, &story_id, &shot_id))
        .await
        .map_err(|e| format!("撤回镜头提交失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_deep_review_shot(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: String,
    take_id: Option<String>,
    run_vlm: Option<bool>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        deep_review_shot(
            &root,
            &story_id,
            &shot_id,
            take_id.as_deref(),
            run_vlm.unwrap_or(true),
        )
    })
    .await
    .map_err(|e| format!("三层深度质检失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_apply_repair(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: String,
    report_id: Option<String>,
    preferred_video_engine: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        apply_repair(
            &root,
            &story_id,
            &shot_id,
            report_id.as_deref(),
            preferred_video_engine.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("执行靶向修复失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_generate_shot_audio(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    shot_id: String,
    voice: Option<String>,
    custom_text: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        generate_shot_audio(
            &root,
            &story_id,
            &shot_id,
            voice.as_deref(),
            custom_text.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("生成镜头配音失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_experience_create(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    scope: Option<String>,
    provider_protocol: Option<String>,
    model_id: Option<String>,
    category: Option<String>,
    pattern_summary: String,
    visual_hint: Option<String>,
    motion_hint: Option<String>,
    negative_hint: Option<String>,
    source_report_id: Option<String>,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    let args = ExperienceCreateArgs {
        story_id,
        scope,
        provider_protocol,
        model_id,
        category,
        pattern_summary,
        visual_hint,
        motion_hint,
        negative_hint,
        source_report_id,
    };
    tauri::async_runtime::spawn_blocking(move || experience_create(&root, args))
        .await
        .map_err(|e| format!("写入生产经验失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_experience_update_status(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    experience_id: String,
    status: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        experience_update_status(&root, &story_id, &experience_id, &status)
    })
    .await
    .map_err(|e| format!("更新生产经验状态失败：{e}"))?
}

#[tauri::command]
pub async fn story_video_experience_delete(
    state: tauri::State<'_, crate::AppState>,
    story_id: String,
    experience_id: String,
) -> Result<Value, String> {
    let root = state.data.root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        experience_delete(&root, &story_id, &experience_id)
    })
    .await
    .map_err(|e| format!("删除生产经验失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_p1_pipeline_mock_novel_to_exported_mp4() {
        let dir = std::env::temp_dir().join(format!("yz-p1-e2e-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        // 开启本地隔离演练模式（写 provider_mode 文件，避免修改进程级 env 串扰其他并发测试）
        crate::provider_mode::set(&dir, crate::provider_mode::ProviderMode::Mock).unwrap();
        let user_data = UserData::at(dir.clone());

        // 1. 从小说创建 3 镜剧集
        let created = create_from_novel(
            &dir,
            CreateFromNovelArgs {
                title: "测试短剧".to_owned(),
                novel_text: "雨夜书房灯光摇曳。林砚在桌面发现一枚旧银戒。门外传来急促脚步声。"
                    .to_owned(),
                genre: Some("悬疑".to_owned()),
                visual_style: None,
                aspect_ratio: Some("16:9".to_owned()),
                target_shots: Some(3),
                use_ai: false,
                screenplay_text: None,
            },
        )
        .unwrap();
        let story_id = created["story"]["storyId"].as_str().unwrap().to_owned();
        let first_asset_id = created["assets"][0]["assetId"].as_str().unwrap().to_owned();
        let shot1_id = created["shots"][0]["shotId"].as_str().unwrap().to_owned();
        let shot2_id = created["shots"][1]["shotId"].as_str().unwrap().to_owned();

        // 2. 生成角色定妆图（写入 CAS 并升级版本）
        let after_asset = generate_asset_visual(&dir, &story_id, &first_asset_id, None).unwrap();
        assert!(after_asset["generatedAssetPath"].as_str().is_some());

        // 3. 编译 + 生成首帧 + 生成真实 MP4 视频（含 FFmpeg 抽三帧 + 运动帧差观测 + L1 JEV）+ Commit 提交 Shot 1 & Shot 2
        for sid in [&shot1_id, &shot2_id] {
            compile_shot(&dir, &story_id, sid, None, None).unwrap();
            let kf_res = generate_keyframe(&dir, &story_id, sid).unwrap();
            assert!(kf_res["keyframePath"].as_str().is_some());
            let vid_res = generate_video(
                &dir,
                GenerateVideoArgs {
                    story_id: story_id.clone(),
                    shot_id: sid.clone(),
                    video_engine: None,
                    duration_sec: Some(2),
                    ratio: Some("16:9".to_owned()),
                    generate_audio: false,
                    idempotency_key: None,
                },
            )
            .unwrap();
            let vid_take_id = vid_res["takeId"].as_str().unwrap();
            assert_eq!(vid_res["jevReport"]["verdict"], "PASS");
            commit_shot(&dir, &story_id, sid, vid_take_id, None).unwrap();
        }

        // 4. 导出整集真实可播放 MP4（不需首帧补位，纯视频片段拼接）
        let exported = export_episode(&user_data, &story_id, false, false, false, None).unwrap();
        let mp4_path = exported["exportResult"]["path"].as_str().unwrap();
        assert!(
            Path::new(mp4_path).is_file(),
            "exported mp4 missing: {mp4_path}"
        );
        let mp4_bytes = std::fs::read(mp4_path).unwrap();
        assert!(
            is_valid_video_magic(&mp4_bytes),
            "exported mp4 magic invalid"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn p2_service_nkg_asset_versions_state_and_rollback() {
        let dir = std::env::temp_dir().join(format!("yz-p2-svc-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        crate::provider_mode::set(&dir, crate::provider_mode::ProviderMode::Mock).unwrap();

        // 1. 载入 12 镜黄金样例（包含 NKG 关系、因果边与初始认知记录）
        let seeded = seed_golden_story(&dir).unwrap();
        let story_id = seeded["story"]["storyId"].as_str().unwrap().to_owned();
        let ring_asset = seeded["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["assetId"] == "ast_prop_ring")
            .unwrap();
        let initial_vid = ring_asset["activeVersionId"].as_str().unwrap().to_owned();
        assert!(ring_asset["versions"].as_array().unwrap().len() >= 1);

        // 2. NKG 时态切片 + 新增关系 + 更新认知 + 因果环路拦截
        let snap = nkg_snapshot(&dir, &story_id, Some(1), Some(0)).unwrap();
        assert!(snap["relations"].as_array().unwrap().len() >= 2);
        assert!(snap["eventEdges"].as_array().unwrap().len() >= 4);
        assert!(snap["epistemicMatrix"].as_array().unwrap().len() >= 2);

        let snap_rel = nkg_upsert_relation(
            &dir,
            NkgUpsertRelationArgs {
                story_id: story_id.clone(),
                source_entity_id: "ent_char_lin".to_owned(),
                target_entity_id: "ent_char_su".to_owned(),
                relation_type: "allied_with".to_owned(),
                day_index: 1,
                clock_order: 120,
                note: "揭开真相后暂时结盟".to_owned(),
            },
        )
        .unwrap();
        assert!(
            snap_rel["relations"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["relationType"] == "allied_with" && r["activeAtClock"] == true)
        );

        let snap_knw = nkg_upsert_knowledge(
            &dir,
            NkgUpsertKnowledgeArgs {
                story_id: story_id.clone(),
                character_entity_id: "ent_char_su".to_owned(),
                fact_or_clue_id: "clu_ring_01".to_owned(),
                epistemic_state: "suspects".to_owned(),
                day_index: 1,
                clock_order: 50,
                learned_in_shot_id: Some("sh_005".to_owned()),
                believed_value: None,
            },
        )
        .unwrap();
        assert!(
            snap_knw["epistemicMatrix"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["characterEntityId"] == "ent_char_su"
                    && c["epistemicState"] == "suspects")
        );

        // 因果环路应被拦截（nev_sh_003 -> nev_sh_004 -> nev_sh_011 -> nev_sh_012 已存在，反向应报错）
        let cycle_err = nkg_add_causal_edge(
            &dir,
            NkgAddCausalEdgeArgs {
                story_id: story_id.clone(),
                from_event_id: "nev_sh_012".to_owned(),
                to_event_id: "nev_sh_003".to_owned(),
                edge_type: "causes".to_owned(),
            },
        )
        .unwrap_err();
        assert!(
            cycle_err.contains("环路"),
            "expected cycle guard error, got: {cycle_err}"
        );

        // 3. 编译并提交 Shot 1 & Shot 2（含 ReferencePack 覆盖参数 + 尾帧接戏开关）
        for sid in ["sh_001", "sh_002"] {
            let ov = if sid == "sh_002" {
                Some(ReferencePackOverrides {
                    pinned_asset_ids: vec!["ast_prop_ring".to_owned()],
                    excluded_asset_ids: vec!["ast_loc_study".to_owned()],
                    slot_budget_override: Some(3),
                    inherit_prev_tail_frame: Some(true),
                    prev_shot_id: None,
                })
            } else {
                None
            };
            compile_shot(&dir, &story_id, sid, None, ov).unwrap();
            generate_keyframe(&dir, &story_id, sid).unwrap();
            let vres = generate_video(
                &dir,
                GenerateVideoArgs {
                    story_id: story_id.clone(),
                    shot_id: sid.to_owned(),
                    video_engine: None,
                    duration_sec: Some(2),
                    ratio: Some("16:9".to_owned()),
                    generate_audio: false,
                    idempotency_key: None,
                },
            )
            .unwrap();
            let tid = vres["takeId"].as_str().unwrap();
            commit_shot(&dir, &story_id, sid, tid, None).unwrap();
        }

        // 4. 升级银戒定妆图产生 v2，再切回 v1（应保留 2 个版本并正确激活）
        let after_gen = generate_asset_visual(&dir, &story_id, "ast_prop_ring", None).unwrap();
        let ring_v2 = after_gen["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["assetId"] == "ast_prop_ring")
            .unwrap();
        assert!(ring_v2["versions"].as_array().unwrap().len() >= 2);
        let after_switch =
            asset_activate_version(&dir, &story_id, "ast_prop_ring", &initial_vid).unwrap();
        let ring_back = after_switch["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["assetId"] == "ast_prop_ring")
            .unwrap();
        assert_eq!(
            ring_back["activeVersionId"].as_str(),
            Some(initial_vid.as_str())
        );

        // 5. 手动登记资产故事时间态
        let after_state = asset_upsert_state(
            &dir,
            AssetUpsertStateArgs {
                story_id: story_id.clone(),
                asset_id: "ast_prop_ring".to_owned(),
                day_index: 1,
                clock_order: 20,
                state_payload: json!({ "condition": "沾染雨滴" }),
                caused_by_shot_id: None,
            },
        )
        .unwrap();
        let ring_states = after_state["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["assetId"] == "ast_prop_ring")
            .unwrap()["storyStates"]
            .as_array()
            .unwrap();
        assert!(
            ring_states
                .iter()
                .any(|s| s["statePayload"]["condition"] == "沾染雨滴")
        );

        // 6. 撤回 Shot 1 提交：Shot 1 回到 reviewed，下游 Shot 2 变为 stale
        let after_rb = rollback_shot(&dir, &story_id, "sh_001").unwrap();
        let shots_arr = after_rb["shots"].as_array().unwrap();
        assert_eq!(shots_arr[0]["lifecycleState"], "reviewed");
        assert_eq!(shots_arr[1]["lifecycleState"], "stale");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn p3_service_deep_review_repair_tts_mixed_export_and_experience_memory() {
        let dir = std::env::temp_dir().join(format!("yz-p3-svc-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        crate::provider_mode::set(&dir, crate::provider_mode::ProviderMode::Mock).unwrap();
        let user_data = UserData::at(dir.clone());

        let seeded = seed_golden_story(&dir).unwrap();
        let story_id = seeded["story"]["storyId"].as_str().unwrap().to_owned();

        // 1. 生产经验记忆：创建 candidate -> 确认 confirmed -> 编译注入 -> 停用/删除
        let exp_created = experience_create(
            &dir,
            ExperienceCreateArgs {
                story_id: story_id.clone(),
                scope: Some("story".to_owned()),
                provider_protocol: Some("any".to_owned()),
                model_id: Some("any".to_owned()),
                category: Some("motion_control".to_owned()),
                pattern_summary: "雨夜书房近景保持手部动作连续完整".to_owned(),
                visual_hint: Some("保持银戒处于桌心焦点位置".to_owned()),
                motion_hint: Some("缓慢且连贯地推近镜头并清晰展示手指拾起动作".to_owned()),
                negative_hint: Some("手部突然消失".to_owned()),
                source_report_id: None,
            },
        )
        .unwrap();
        let exp_id = exp_created["createdExperienceId"]
            .as_str()
            .unwrap()
            .to_owned();
        experience_update_status(&dir, &story_id, &exp_id, "confirmed").unwrap();

        // 2. 编译、生首帧、生视频、三层深度质检（含 L2+L3）、生成对白配音
        let cmp = compile_shot(&dir, &story_id, "sh_001", None, None).unwrap();
        let sh1_prompts = &cmp["shots"][0]["compiledPrompts"];
        assert!(
            sh1_prompts["motionPrompt"]["positive"]
                .as_str()
                .unwrap()
                .contains("清晰展示手指拾起动作")
        );
        assert_eq!(cmp["jevReport"]["tierTrace"]["l2"]["status"], "ok");

        generate_keyframe(&dir, &story_id, "sh_001").unwrap();
        let vid = generate_video(
            &dir,
            GenerateVideoArgs {
                story_id: story_id.clone(),
                shot_id: "sh_001".to_owned(),
                video_engine: None,
                duration_sec: Some(2),
                ratio: Some("16:9".to_owned()),
                generate_audio: false,
                idempotency_key: None,
            },
        )
        .unwrap();
        let tid = vid["takeId"].as_str().unwrap().to_owned();

        let deep = deep_review_shot(&dir, &story_id, "sh_001", Some(&tid), true).unwrap();
        assert_eq!(deep["jevReport"]["tierTrace"]["l2"]["status"], "ok");
        assert_eq!(deep["jevReport"]["tierTrace"]["l3"]["status"], "ok");

        // 3. 写入一条可修复的 L1/L3 报告并验证一键靶向修复保留首帧重跑视频
        let forced_report_id = {
            let _guard = lock_db();
            let db = open_db(&dir).unwrap();
            let shot = load_shot(db.conn(), "sh_001").unwrap();
            let tk = load_take(db.conn(), &tid).unwrap();
            let sig = ExternalTierSignals {
                l2_trace: Some(json!({"status": "ok", "source": "mock_typesafe_jev"})),
                l3_trace: Some(json!({"status": "ok", "source": "mock_vlm_vision"})),
                extra_findings: vec![make_jev_finding(
                    JevDomain::Cinematic,
                    FindingSeverity::Blocker,
                    "CIN_STATIC_OR_WEAK_MOTION",
                    "尾帧手部位移不足",
                    "motion_prompt_or_provider",
                    Some(RepairAction::RecompileMotionPrompt),
                    vec![],
                )],
            };
            let rep = review_observed_take_with_tiers(db.conn(), &shot, &tk, 0, &sig).unwrap();
            rep.report_id
        };
        let repaired =
            apply_repair(&dir, &story_id, "sh_001", Some(&forced_report_id), None).unwrap();
        assert_eq!(repaired["preservedKeyframe"], true);
        let repaired_tid = repaired["takeId"].as_str().unwrap().to_owned();
        assert_ne!(repaired_tid, tid);

        // 4. 生成单镜对白配音 + 提交（应自动沉淀 candidate 经验）+ 导出带人声与雨夜 BGM 的有声 MP4
        let aud = generate_shot_audio(
            &dir,
            &story_id,
            "sh_001",
            None,
            Some("暴雨深夜，书房里的银戒透出冷光。"),
        )
        .unwrap();
        assert!(Path::new(aud["audioPath"].as_str().unwrap()).is_file());

        let committed = commit_shot(&dir, &story_id, "sh_001", &repaired_tid, None).unwrap();
        assert!(committed["experiences"].as_array().unwrap().len() >= 2);

        let exported = export_episode(
            &user_data,
            &story_id,
            false,
            false,
            true,
            Some("suspense_rain"),
        )
        .unwrap();
        assert_eq!(exported["exportResult"]["hasAudio"], true);
        assert_eq!(exported["exportResult"]["voiceTrackCount"], 1);
        assert_eq!(exported["exportResult"]["bgmMood"], "suspense_rain");
        let mp4_path = exported["exportResult"]["path"].as_str().unwrap();
        let mp4_bytes = std::fs::read(mp4_path).unwrap();
        assert!(is_valid_video_magic(&mp4_bytes));

        experience_delete(&dir, &story_id, &exp_id).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn novel_json_extractor_even_fallback_and_prompt_state_sync_work() {
        // 1. JSON 容错提取：含 <think> 思考块 + ```json 围栏 + 字符串内换行 + 尾逗号
        let messy = "<think>先构思 {假大括号} 结构</think>\n```json\n{\n  \"logline\": \"银弓对峙\n冷雾空村\",\n  \"shots\": [\n    {\"purpose\": \"开场对峙\", \"action\": \"拉弓瞄准\", \"dialogue\": \"放下。\", \"durationSec\": 5,},\n  ],\n}\n```";
        let parsed = extract_json_object(messy).expect("应成功提取并修复 JSON");
        assert_eq!(parsed["shots"].as_array().unwrap().len(), 1);
        assert_eq!(parsed["shots"][0]["dialogue"], "放下。");

        // 2. 确定性兜底应均匀覆盖全文首尾而非截断前 N 句，且提取引号对白
        let long_novel = "第一句醒来。第二句找路。第三句下坡。第四句见魔蜥。第五句踩树枝。第六句遇袭。第七句重生。第八句发现脚印。第九句“这不是做梦”。第十句刻下歪十字。";
        let even = build_deterministic_shots_even(long_novel, 4);
        assert_eq!(even.len(), 4);
        assert!(even[0]["purpose"].as_str().unwrap().contains("第一句"));
        assert!(even[3]["purpose"].as_str().unwrap().contains("第十句"));
        assert_eq!(even[3]["dialogue"].as_str().unwrap(), "这不是做梦");

        // 3. 资产自定义定妆提示词同步回写 canonical_spec，且编译器注入 shot_purpose + cast.action + 场景时间态
        let dir =
            std::env::temp_dir().join(format!("yz-fix-svc-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        crate::provider_mode::set(&dir, crate::provider_mode::ProviderMode::Mock).unwrap();

        let created = create_from_novel(
            &dir,
            CreateFromNovelArgs {
                title: "银弓单测".to_owned(),
                novel_text: long_novel.to_owned(),
                genre: Some("暗黑悬疑".to_owned()),
                visual_style: Some("无日灰白密林".to_owned()),
                aspect_ratio: Some("16:9".to_owned()),
                target_shots: Some(4),
                use_ai: false,
                screenplay_text: None,
            },
        )
        .unwrap();
        let story_id = created["story"]["storyId"].as_str().unwrap().to_owned();
        let char_id = created["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["assetFamily"] == "character")
            .unwrap()["assetId"]
            .as_str()
            .unwrap()
            .to_owned();
        let loc_id = created["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["assetFamily"] == "location")
            .unwrap()["assetId"]
            .as_str()
            .unwrap()
            .to_owned();
        let shot4_id = created["shots"][3]["shotId"].as_str().unwrap().to_owned();

        let custom_anchor = "26岁亚洲男性青年林彻，黑色短发，左袖撕裂深灰外套，右手握双豁口锈短剑";
        let updated =
            generate_asset_visual(&dir, &story_id, &char_id, Some(custom_anchor)).unwrap();
        let char_after = updated["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["assetId"] == char_id)
            .unwrap();
        assert_eq!(
            char_after["canonicalSpec"]["identityLockPrompt"]
                .as_str()
                .unwrap(),
            custom_anchor
        );

        asset_upsert_state(
            &dir,
            AssetUpsertStateArgs {
                story_id: story_id.clone(),
                asset_id: loc_id,
                day_index: 1,
                clock_order: 30,
                caused_by_shot_id: None,
                state_payload: json!({ "treeBarkMark": "树干已刻歪斜十字" }),
            },
        )
        .unwrap();

        let compiled = compile_shot(&dir, &story_id, &shot4_id, None, None).unwrap();
        let vis_pos = compiled["shots"][3]["compiledPrompts"]["visualPrompt"]["positive"]
            .as_str()
            .unwrap();
        assert!(
            vis_pos.contains("26岁亚洲男性青年林彻"),
            "visualPrompt 应含回写后的角色锁定锚点: {vis_pos}"
        );
        assert!(
            vis_pos.contains("首帧叙事画面"),
            "visualPrompt 应含 shot_purpose: {vis_pos}"
        );
        assert!(
            vis_pos.contains("首帧起始动作与姿态"),
            "visualPrompt 应含 cast.action: {vis_pos}"
        );
        assert!(
            vis_pos.contains("树干已刻歪斜十字"),
            "visualPrompt 应含场景时间态文本: {vis_pos}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn screenplay_director_voice_casting_and_ken_burns_export_work() {
        let dir =
            std::env::temp_dir().join(format!("yz-screenplay-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        crate::provider_mode::set(&dir, crate::provider_mode::ProviderMode::Mock).unwrap();
        let user_data = UserData::at(dir.clone());

        // 1. 角色声线推断：女性自动分配女声，男性自动分配男声
        let (fg, fv) =
            infer_character_voice(Some("female"), None, "年轻女精灵伊芙，银灰短辫", "伊芙", 0);
        assert_eq!(fg, "female");
        assert_eq!(fv, "anna");
        let (mg, mv) = infer_character_voice(None, None, "26岁亚洲青年男性林彻", "林彻", 0);
        assert_eq!(mg, "male");
        assert_eq!(mv, "alex");

        // 2. 编剧台：先将小说转为结构化剧本草稿
        let novel = "雾气弥漫的空村口，女精灵伊芙在树枝上拉满银弓。林彻举起双手护住湿透账本。伊芙冷声道：“那个，不放。”账本末页写着“它来了”。";
        let sp = draft_screenplay(
            &dir,
            DraftScreenplayArgs {
                title: "银弓剧本测试".to_owned(),
                novel_text: novel.to_owned(),
                genre: Some("暗黑奇幻".to_owned()),
                visual_style: Some("冷青电影质感".to_owned()),
                target_shots: Some(5),
                use_ai: false,
            },
        )
        .unwrap();
        let sp_text = sp["screenplayText"].as_str().unwrap();
        assert!(sp_text.contains("银弓剧本测试"));
        assert_eq!(sp["beats"].as_array().unwrap().len(), 5);

        // 3. 按审核后剧本建集，核验机位多样性与剧本落库
        let created = create_from_novel(
            &dir,
            CreateFromNovelArgs {
                title: "银弓剧本测试".to_owned(),
                novel_text: novel.to_owned(),
                genre: Some("暗黑奇幻".to_owned()),
                visual_style: Some("冷青电影质感".to_owned()),
                aspect_ratio: Some("16:9".to_owned()),
                target_shots: Some(5),
                use_ai: false,
                screenplay_text: Some(sp_text.to_owned()),
            },
        )
        .unwrap();
        let story_id = created["story"]["storyId"].as_str().unwrap().to_owned();
        assert_eq!(
            created["story"]["bible"]["storyOverview"]["fromScreenplay"],
            true
        );
        let angles: Vec<String> = created["shots"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| {
                s["filmDsl"]["camera"]["angle"]
                    .as_str()
                    .unwrap_or("")
                    .to_owned()
            })
            .collect();
        assert!(
            angles.iter().any(|a| a == "high_angle"),
            "应含高位俯拍: {angles:?}"
        );
        assert!(
            angles.iter().any(|a| a == "over_shoulder_left"),
            "应含过肩正打: {angles:?}"
        );
        assert!(
            angles.iter().any(|a| a == "top_down_insert"),
            "应含道具俯拍特写: {angles:?}"
        );

        // 4. 修改角色音色为女声 anna -> 单镜配音自动按说话角色绑定音色解析
        let char_id = created["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["assetFamily"] == "character")
            .unwrap()["assetId"]
            .as_str()
            .unwrap()
            .to_owned();
        let updated_asset = update_asset_spec(
            &dir,
            UpdateAssetSpecArgs {
                story_id: story_id.clone(),
                asset_id: char_id.clone(),
                identity_lock_prompt: Some("20代女性精灵伊芙，银灰短辫，墨绿短披".to_owned()),
                gender: Some("female".to_owned()),
                voice_id: Some("anna".to_owned()),
            },
        )
        .unwrap();
        let char_rec = updated_asset["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["assetId"] == char_id)
            .unwrap();
        assert_eq!(char_rec["canonicalSpec"]["voiceId"], "anna");

        let shot1_id = created["shots"][0]["shotId"].as_str().unwrap().to_owned();
        update_shot(
            &dir,
            UpdateShotArgs {
                story_id: story_id.clone(),
                shot_id: shot1_id.clone(),
                shot_purpose: None,
                duration_sec: None,
                camera_motion: None,
                framing: Some("medium_closeup".to_owned()),
                camera_angle: Some("over_shoulder_left".to_owned()),
                action: None,
                visual_prompt_positive: None,
                motion_prompt_positive: None,
                dialogue_text: Some("那个，不放。".to_owned()),
                speaker_asset_id: Some(char_id.clone()),
                pin_locked: None,
            },
        )
        .unwrap();
        let aud = generate_shot_audio(&dir, &story_id, &shot1_id, None, None).unwrap();
        assert_eq!(aud["resolvedVoice"], "anna");

        // 5. 编译首镜确认中文机位/焦段编译，并用首帧导出核验自动 Ken Burns 运镜（不再是 none 死图）
        let compiled = compile_shot(&dir, &story_id, &shot1_id, None, None).unwrap();
        let vis_pos = compiled["shots"][0]["compiledPrompts"]["visualPrompt"]["positive"]
            .as_str()
            .unwrap();
        assert!(
            vis_pos.contains("过左肩正打镜头"),
            "编译器应输出过肩正打中文机位: {vis_pos}"
        );
        let kf = generate_keyframe(&dir, &story_id, &shot1_id).unwrap();
        let kf_take_id = kf["shots"][0]["takes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["stage"] == "keyframe")
            .unwrap()["takeId"]
            .as_str()
            .unwrap()
            .to_owned();
        commit_shot(&dir, &story_id, &shot1_id, &kf_take_id, None).unwrap();
        let exported = export_episode(&user_data, &story_id, true, true, true, None).unwrap();
        assert_ne!(exported["exportResult"]["clips"][0]["clipMotion"], "none");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
