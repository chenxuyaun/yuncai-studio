//! 云章 · 对话式小说创作、智能拆书与小说转漫剧剧本引擎（Novel AGI Upgrade）
//!
//! - P0 对话优先写小说：自由对话中识别开书、续写、局部改写、去 AI 味、3 走向分支、
//!   转漫剧剧本与拆书意图；在 `DialogueThread.active_novel_target` 持久记录当前正在创作的
//!   书与章；每次采纳覆盖正文前强制写入 `NovelRevision` 快照备份。
//! - P1-A 智能拆书 / 拆剧本模板库：安全分段抽样（≤ 12000 字），仅提炼黄金三章钩子、节奏曲线、
//!   人物原型、章节节拍骨架与文风指纹（绝不复制原文台词与段落），原子落盘 `saios/novel-templates.json`，
//!   支持「按此骨架开新书」生成 100% 原创新书。
//! - P1-B 小说转标准剧本 & 漫剧分镜：将章节结构化为带景别、台词、旁白、`durationSecs <= 10`、
//!   `imagePrompt`、`videoPrompt` 的标准漫剧分镜表，与对话生图/5 秒图生视频无缝衔接。

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::dialogue_media::{
    looks_like_direct_image_draw, looks_like_pure_question_or_discussion, looks_like_video_domain,
    new_msg_id,
};
use crate::dsh_bridge::{ChatMessageInput, chat_complete_v2_blocking, saios_dir};
use crate::saios_store::{
    DialogueMessage, DialogueNovelTarget, NovelBook, NovelChapter, NovelCharacterState,
    NovelRevision, NovelWorldRule, load_novels_books, new_id, novel_ai_assist, novel_save,
    now_secs, update_dialogue_store,
};

// ── 模板库持久化（saios/novel-templates.json） ─────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DeconstructSegment {
    pub stage: String,
    pub title: String,
    pub function: String,
    pub beat_summary: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelDeconstructTemplate {
    pub id: String,
    pub name: String,
    /// "novel" | "script"
    pub source_kind: String,
    pub genre: String,
    pub core_hook: String,
    pub pacing_curve: String,
    pub character_archetypes: Vec<String>,
    pub world_rules_pattern: Vec<String>,
    pub chapter_beat_template: Vec<String>,
    pub style_fingerprint: Vec<String>,
    pub chapter_breakdown: Vec<DeconstructSegment>,
    pub source_char_count: usize,
    pub created_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct NovelTemplateStore {
    templates: Vec<NovelDeconstructTemplate>,
}

fn template_mutex() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn templates_path(root: &Path) -> PathBuf {
    saios_dir(root).join("novel-templates.json")
}

fn load_template_store(path: &Path) -> NovelTemplateStore {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<NovelTemplateStore>(&s).ok())
        .unwrap_or_default()
}

fn save_template_store(path: &Path, store: &NovelTemplateStore) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建拆书模板目录失败：{e}"))?;
    }
    let text =
        serde_json::to_string_pretty(store).map_err(|e| format!("序列化拆书模板库失败：{e}"))?;
    crate::write_text_atomic(path, &text).map_err(|e| format!("写入拆书模板库失败：{e}"))
}

fn update_template_store<R>(
    root: &Path,
    mutator: impl FnOnce(&mut NovelTemplateStore) -> Result<R, String>,
) -> Result<R, String> {
    let _guard = template_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let path = templates_path(root);
    let _file_lock = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = load_template_store(&path);
    let out = mutator(&mut store)?;
    save_template_store(&path, &store)?;
    Ok(out)
}

// ── 剧本 / 漫剧分镜结构 ──────────────────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelScriptDialogueLine {
    pub speaker: String,
    pub line: String,
    pub emotion: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelScriptScene {
    pub scene_no: u32,
    pub location: String,
    pub time_of_day: String,
    pub characters: Vec<String>,
    pub action: String,
    pub dialogue: Vec<NovelScriptDialogueLine>,
    pub narration: String,
    pub camera_shot: String,
    pub duration_secs: u32,
    pub image_prompt: String,
    pub video_prompt: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelScriptStoryboard {
    pub book_id: String,
    pub book_title: String,
    pub chapter_id: String,
    pub chapter_title: String,
    pub title: String,
    pub target_duration_secs: u32,
    pub scenes: Vec<NovelScriptScene>,
    pub used_context_sources: Vec<String>,
    pub created_at: u64,
}

// ── 对话入参结构 ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatNovelSubmitArgs {
    pub thread_id: String,
    pub content: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub raw_text: Option<String>,
    #[serde(default)]
    pub source_title: Option<String>,
    #[serde(default)]
    pub source_kind: Option<String>,
    #[serde(default)]
    pub force_novel: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueNovelCommitArgs {
    pub thread_id: String,
    pub message_id: String,
    /// "create_book_only" | "create_book_and_draft_ch1" | "adopt_chapter_draft" | "adopt_branch"
    pub action: String,
    /// "replace" | "append"
    #[serde(default)]
    pub apply_mode: Option<String>,
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

// ── JSON 鲁棒解析工具 ────────────────────────────────────────────────────────

pub(crate) fn extract_json_object(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        if v.is_object() {
            return Some(v);
        }
    }
    // 剥离 markdown 代码块围栏
    let stripped = if let Some(start) = trimmed.find("```") {
        let after = &trimmed[start + 3..];
        let body = after
            .strip_prefix("json")
            .or_else(|| after.strip_prefix("JSON"))
            .unwrap_or(after);
        if let Some(end) = body.rfind("```") {
            body[..end].trim()
        } else {
            body.trim()
        }
    } else {
        trimmed
    };
    if let Ok(v) = serde_json::from_str::<Value>(stripped) {
        if v.is_object() {
            return Some(v);
        }
    }
    // 扫描最外层配对 `{ ... }`
    let bytes = stripped.as_bytes();
    let mut start_idx: Option<usize> = None;
    let mut depth: i32 = 0;
    let mut in_string = false;
    let mut escape = false;
    for (i, &b) in bytes.iter().enumerate() {
        if in_string {
            if escape {
                escape = false;
            } else if b == b'\\' {
                escape = true;
            } else if b == b'"' {
                in_string = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'{' => {
                if depth == 0 {
                    start_idx = Some(i);
                }
                depth += 1;
            }
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    if let Some(s) = start_idx {
                        if let Ok(v) = serde_json::from_str::<Value>(&stripped[s..=i]) {
                            if v.is_object() {
                                return Some(v);
                            }
                        }
                    }
                    start_idx = None;
                }
            }
            _ => {}
        }
    }
    None
}

fn str_field(obj: &Value, key: &str, fallback: &str) -> String {
    obj.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .to_owned()
}

fn str_vec_field(obj: &Value, key: &str) -> Vec<String> {
    obj.get(key)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(str::trim))
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// 长文本安全抽样（≤ 12,000 字符）：短文本全文输入，长文本抽样开篇 + 中段转折 + 高潮尾声。
pub fn sample_text_for_deconstruct(raw_text: &str) -> String {
    let chars: Vec<char> = raw_text.trim().chars().collect();
    if chars.len() <= 12_000 {
        return chars.into_iter().collect();
    }
    let head: String = chars[..5_000].iter().collect();
    let mid_start = (chars.len() / 2).saturating_sub(1_750);
    let mid_end = (mid_start + 3_500).min(chars.len());
    let mid: String = chars[mid_start..mid_end].iter().collect();
    let tail_start = chars.len().saturating_sub(3_500);
    let tail: String = chars[tail_start..].iter().collect();
    format!(
        "【开篇节选（前 5000 字）】\n{head}\n\n【中段转折节选（3500 字）】\n{mid}\n\n【高潮/尾声节选（末 3500 字）】\n{tail}"
    )
}

// ── 意图分类与防误抢守卫 ─────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NovelChatIntent {
    DeconstructText,
    OpenBook,
    ToScript,
    ContinueBranches,
    DeslopChapter,
    WriteNextChapter,
    EditActiveChapter,
}

fn looks_like_visual_only_edit(text: &str) -> bool {
    let visual_cues = [
        "背景",
        "招牌",
        "灯光",
        "字体",
        "文字小",
        "文字大",
        "暖一点",
        "冷一点",
        "亮一点",
        "暗一点",
        "暗些",
        "色调",
        "滤镜",
        "水印",
        "构图",
        "海报",
        "图片",
        "这张图",
        "第二张",
        "第2张",
        "第一张",
        "第1张",
    ];
    let novel_cues = [
        "小说",
        "这一章",
        "本章",
        "下一章",
        "章节",
        "主角",
        "对白",
        "台词",
        "剧情",
        "大纲",
        "细纲",
        "描写",
        "伏笔",
        "去ai味",
        "去 ai 味",
        "漫剧",
        "剧本",
        "拆书",
        "走向",
    ];
    let lower = text.to_lowercase();
    visual_cues.iter().any(|k| lower.contains(k)) && !novel_cues.iter().any(|k| lower.contains(k))
}

pub fn classify_novel_intent(
    text: &str,
    has_active_novel: bool,
    has_raw_text: bool,
    force_novel: bool,
) -> Option<NovelChatIntent> {
    let t = text.trim();
    if t.is_empty() {
        return None;
    }
    let lower = t.to_lowercase();

    // 1. 严格不抢视频/生图命令（漫剧剧本除外，它不属于图生视频）
    let mentions_comic_script = [
        "漫剧剧本",
        "漫剧分镜",
        "转成剧本",
        "改成剧本",
        "改编成剧本",
        "拆成漫剧",
        "转剧本",
        "分镜剧本",
    ]
    .iter()
    .any(|k| lower.contains(k));

    if !mentions_comic_script && (looks_like_video_domain(t) || looks_like_direct_image_draw(t)) {
        return None;
    }

    // 2. 拆书 / 拆剧本（显式传 raw_text，或用户在对话框里粘贴了一段待拆文本）
    let deconstruct_cues = [
        "拆书",
        "拆剧本",
        "拆解小说",
        "拆解剧本",
        "提取爆款骨架",
        "拆一下这篇",
    ];
    if deconstruct_cues.iter().any(|k| lower.contains(k)) {
        if has_raw_text || t.chars().count() >= 140 {
            return Some(NovelChatIntent::DeconstructText);
        }
    }

    // 3. 显式开新书意图（无需提前建项目/建书）
    let open_book_cues = [
        "开一本",
        "写一本",
        "新建一本",
        "开新书",
        "开部小说",
        "写部小说",
        "写个小说",
        "帮我开书",
        "开书：",
        "开书:",
        "创作一本",
        "构思一本",
    ];
    let asking_how = [
        "怎么写",
        "如何写",
        "是什么",
        "有什么区别",
        "推荐几本",
        "有哪些",
    ]
    .iter()
    .any(|k| lower.contains(k));
    if !asking_how && open_book_cues.iter().any(|k| lower.contains(k)) {
        return Some(NovelChatIntent::OpenBook);
    }

    // 4. 以下操作需要存在当前激活书籍（或用户显式 force_novel）
    if !has_active_novel && !force_novel {
        return None;
    }

    // 5. 小说转剧本 / 漫剧分镜
    if mentions_comic_script {
        return Some(NovelChatIntent::ToScript);
    }

    // 6. 三走向多分支续写
    let branch_cues = [
        "三个走向",
        "3个走向",
        "三个后续",
        "3个后续",
        "三个剧情",
        "3个剧情",
        "三条走向",
        "3条走向",
        "多分支",
        "给几个走向",
        "三个方向",
        "3个方向",
    ];
    if branch_cues.iter().any(|k| lower.contains(k)) {
        return Some(NovelChatIntent::ContinueBranches);
    }

    // 7. 去 AI 味 / 精修润色
    let deslop_cues = [
        "去ai味",
        "去 ai 味",
        "去掉ai味",
        "去掉 ai 味",
        "去一下ai味",
        "去味道",
        "润色这一章",
        "润色本章",
        "这一章润色",
        "本章润色",
        "文风自然一点",
    ];
    if deslop_cues.iter().any(|k| lower.contains(k)) {
        return Some(NovelChatIntent::DeslopChapter);
    }

    // 8. 写下一章 / 写第 N 章
    let next_chapter_cues = [
        "写下一章",
        "续写下一章",
        "开下一章",
        "进入下一章",
        "生成下一章",
    ];
    if next_chapter_cues.iter().any(|k| lower.contains(k))
        || ((t.contains("写第") || t.contains("生成第")) && t.contains('章'))
    {
        return Some(NovelChatIntent::WriteNextChapter);
    }

    // 9. 普通问答与纯视觉改图防护（激活了小说后，用户仍可正常问「赛博朋克是什么」「暖色是什么」或改图）
    if looks_like_pure_question_or_discussion(t) || looks_like_visual_only_edit(t) {
        return None;
    }

    // 10. 激活书籍下的自然追改与续写指令
    let active_edit_cues = [
        "这一章",
        "本章",
        "这章",
        "主角",
        "反派",
        "女主",
        "男主",
        "配角",
        "对白",
        "对话",
        "台词",
        "描写",
        "紧张感",
        "冲突",
        "节奏",
        "文风",
        "续写",
        "接着写",
        "继续写",
        "改写",
        "重写",
        "扩写",
        "精修",
        "伏笔",
        "悬念",
        "收尾",
        "开头",
        "动作戏",
        "心理描写",
        "写狠",
        "写燃",
        "写冷",
        "写细腻",
        "写短",
        "再狠",
        "再燃",
        "更狠",
        "更紧凑",
        "更有张力",
        "加一段",
        "删掉一段",
        "把结尾",
        "把开头",
    ];
    if force_novel || active_edit_cues.iter().any(|k| lower.contains(k)) {
        return Some(NovelChatIntent::EditActiveChapter);
    }

    None
}

// ── 剧本 JSON 规整解析器 ─────────────────────────────────────────────────────

pub fn parse_storyboard_json(
    raw: &str,
    book_id: &str,
    book_title: &str,
    chapter_id: &str,
    chapter_title: &str,
    default_target_secs: u32,
    used_sources: Vec<String>,
) -> NovelScriptStoryboard {
    let parsed = extract_json_object(raw).unwrap_or_else(|| json!({}));
    let title = str_field(&parsed, "title", &format!("{book_title} · {chapter_title}"));
    let mut scenes: Vec<NovelScriptScene> = Vec::new();
    if let Some(arr) = parsed.get("scenes").and_then(|v| v.as_array()) {
        for (idx, sc) in arr.iter().enumerate() {
            let scene_no = sc
                .get("sceneNo")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32)
                .filter(|&n| n > 0)
                .unwrap_or((idx + 1) as u32);
            let raw_dur = sc
                .get("durationSecs")
                .and_then(|v| v.as_u64())
                .map(|n| n as u32)
                .unwrap_or(5);
            let duration_secs = raw_dur.clamp(1, 10);
            let dialogue = sc
                .get("dialogue")
                .and_then(|v| v.as_array())
                .map(|darr| {
                    darr.iter()
                        .filter_map(|item| {
                            let line = item
                                .get("line")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .unwrap_or("");
                            if line.is_empty() {
                                return None;
                            }
                            Some(NovelScriptDialogueLine {
                                speaker: str_field(item, "speaker", "角色"),
                                line: line.to_owned(),
                                emotion: str_field(item, "emotion", "平静"),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let action = str_field(sc, "action", "镜头推进，展示人物与场景互动。");
            let location = str_field(sc, "location", "主场景");
            let time_of_day = str_field(sc, "timeOfDay", "夜");
            let camera_shot = str_field(sc, "cameraShot", "中景缓慢推进");
            let image_prompt = str_field(
                sc,
                "imagePrompt",
                &format!("国漫电影质感，{location}，{time_of_day}，{action}，精细光影"),
            );
            let video_prompt = str_field(
                sc,
                "videoPrompt",
                &format!("{camera_shot}，{action}，稳定运镜，5秒动态漫剧镜头"),
            );
            scenes.push(NovelScriptScene {
                scene_no,
                location,
                time_of_day,
                characters: str_vec_field(sc, "characters"),
                action,
                dialogue,
                narration: str_field(sc, "narration", ""),
                camera_shot,
                duration_secs,
                image_prompt,
                video_prompt,
            });
        }
    }
    if scenes.is_empty() {
        scenes.push(NovelScriptScene {
            scene_no: 1,
            location: "主场景".to_owned(),
            time_of_day: "夜".to_owned(),
            characters: Vec::new(),
            action: raw.chars().take(160).collect(),
            dialogue: Vec::new(),
            narration: String::new(),
            camera_shot: "中景缓慢推进".to_owned(),
            duration_secs: 5,
            image_prompt: format!("国漫电影质感，{book_title} {chapter_title} 关键画面，高清细节"),
            video_prompt: "中景缓慢推进，氛围粒子流动，5秒动态漫剧镜头".to_owned(),
        });
    }
    let total_secs: u32 = scenes.iter().map(|s| s.duration_secs).sum();
    let target_duration_secs = parsed
        .get("targetDurationSecs")
        .and_then(|v| v.as_u64())
        .map(|n| n as u32)
        .filter(|&n| n > 0)
        .unwrap_or(if total_secs > 0 {
            total_secs
        } else {
            default_target_secs
        });

    NovelScriptStoryboard {
        book_id: book_id.to_owned(),
        book_title: book_title.to_owned(),
        chapter_id: chapter_id.to_owned(),
        chapter_title: chapter_title.to_owned(),
        title,
        target_duration_secs,
        scenes,
        used_context_sources: used_sources,
        created_at: now_secs(),
    }
}

// ── P1-A：智能拆书 / 拆剧本 & 模板库 ─────────────────────────────────────────

pub fn list_novel_templates(root: &Path) -> Value {
    let _guard = template_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let store = load_template_store(&templates_path(root));
    json!({ "templates": store.templates })
}

pub fn delete_novel_template(root: &Path, id: &str) -> Result<Value, String> {
    let clean = id.trim();
    if clean.is_empty() {
        return Err("模板 ID 不能为空".to_owned());
    }
    let templates = update_template_store(root, |store| {
        store.templates.retain(|t| t.id != clean);
        Ok(store.templates.clone())
    })?;
    Ok(json!({ "templates": templates }))
}

pub fn deconstruct_novel_text(
    root: &Path,
    title: Option<&str>,
    source_kind: Option<&str>,
    raw_text: &str,
    model: Option<&str>,
) -> Result<Value, String> {
    let trimmed = raw_text.trim();
    if trimmed.chars().count() < 40 {
        return Err("待拆解文本过短（至少需要 40 字），请粘贴或上传小说/剧本片段。".to_owned());
    }
    let char_count = trimmed.chars().count();
    let kind = match source_kind.map(str::trim) {
        Some("script") => "script",
        _ => "novel",
    };
    let sampled = sample_text_for_deconstruct(trimmed);
    let label = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(if kind == "script" {
            "未命名剧本拆解"
        } else {
            "未命名小说拆解"
        });

    let sys = "你是资深网文与漫剧结构拆解师。请只从『叙事结构、钩子机制、节奏曲线、人物原型关系、世界规则模式、章节节拍公式、文风指纹』维度对给定样本做抽象拆解，生成可复用的原创写作骨架模板。\n\
        【绝对合规红线】严禁照抄原文句子、严禁保留原文具体人名地名或特定桥段细节，所有输出必须是高度抽象的结构方法论与风格特征。\n\
        严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：\
        {\"name\": \"模板名称（体现题材与爽点结构）\", \"genre\": \"题材标签\", \"coreHook\": \"黄金三章核心钩子与开篇抓手设计\", \"pacingCurve\": \"情绪起伏与爽点密度曲线说明\", \"characterArchetypes\": [\"主角原型与核心反差\", \"对手/搭档原型\"], \"worldRulesPattern\": [\"核心规则或金手指运转法则\"], \"chapterBeatTemplate\": [\"开篇钩子节拍\", \"冲突升级节拍\", \"情绪反转/断章钩子节拍\"], \"styleFingerprint\": [\"句式节奏特征\", \"对白风格与描写密度\"], \"chapterBreakdown\": [{\"stage\": \"开篇/铺垫/爆发\", \"title\": \"阶段结构名\", \"function\": \"叙事功能\", \"beatSummary\": \"抽象节拍说明\"}]}。";

    let user = format!(
        "样本名称：{label}\n样本类型：{}\n总字数约：{char_count}\n\n待拆解文本样本：\n{sampled}",
        if kind == "script" {
            "剧本 / 短剧"
        } else {
            "小说"
        }
    );

    let res = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: sys.to_owned(),
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: user,
            },
        ],
        None,
        model,
        Some(3072),
        Some(0.4),
    )?;

    let parsed = extract_json_object(&res.content).unwrap_or_else(|| json!({}));
    let breakdown = parsed
        .get("chapterBreakdown")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|seg| DeconstructSegment {
                    stage: str_field(seg, "stage", "阶段"),
                    title: str_field(seg, "title", "结构段"),
                    function: str_field(seg, "function", "推进冲突"),
                    beat_summary: str_field(seg, "beatSummary", "核心节拍"),
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let mut tpl = NovelDeconstructTemplate {
        id: new_id("ntpl"),
        name: str_field(&parsed, "name", &format!("{label} · 结构骨架")),
        source_kind: kind.to_owned(),
        genre: str_field(
            &parsed,
            "genre",
            if kind == "script" {
                "短剧 / 漫剧"
            } else {
                "网文"
            },
        ),
        core_hook: str_field(
            &parsed,
            "coreHook",
            "开篇即抛出高危异常事件与主角反差底牌，三章内完成首次立威或局势翻转。",
        ),
        pacing_curve: str_field(
            &parsed,
            "pacingCurve",
            "开篇强悬念入场 → 中段压迫升级 → 尾声反转留钩子。",
        ),
        character_archetypes: str_vec_field(&parsed, "characterArchetypes"),
        world_rules_pattern: str_vec_field(&parsed, "worldRulesPattern"),
        chapter_beat_template: str_vec_field(&parsed, "chapterBeatTemplate"),
        style_fingerprint: str_vec_field(&parsed, "styleFingerprint"),
        chapter_breakdown: breakdown,
        source_char_count: char_count,
        created_at: now_secs(),
    };
    if tpl.chapter_beat_template.is_empty() {
        tpl.chapter_beat_template = vec![
            "强钩子开场：直接切入正在发生的危机或异常".to_owned(),
            "阻力加码：外部压迫与信息差双重逼近".to_owned(),
            "反击与断章钩子：亮出破局手段同时抛出更大悬念".to_owned(),
        ];
    }
    if tpl.style_fingerprint.is_empty() {
        tpl.style_fingerprint = vec![
            "短句推进动作与危机，减少大段抽象心理总结".to_owned(),
            "对白带有明确潜台词与立场交锋".to_owned(),
        ];
    }

    let templates = update_template_store(root, |store| {
        store.templates.insert(0, tpl.clone());
        if store.templates.len() > 60 {
            store.templates.truncate(60);
        }
        Ok(store.templates.clone())
    })?;

    Ok(json!({
        "template": tpl,
        "templates": templates,
        "model": res.model,
        "latencyMs": res.latency_ms,
    }))
}

// ── P1-3 一键开篇 ──────────────────────────────────────────────────────
// 参考蛙蛙写作 opening-flow（灵感选择 → 生成开篇 → 创建作品），
// 云章去掉登录/计费前置，保留核心：灵感卡驱动，一次性产出
// 「全书方案 + 第一章细纲 + 第一章开篇正文」，直接落库成书。

/// 一键开篇：由灵感卡（或自定义书名/创意）生成带开篇正文的第一章并建书。
pub fn quick_opening(
    root: &Path,
    inspiration: Option<&str>,
    title: Option<&str>,
    model: Option<&str>,
) -> Result<Value, String> {
    let clean_title = title.unwrap_or("").trim();
    let inspire = inspiration.unwrap_or("").trim();
    if clean_title.is_empty() && inspire.is_empty() {
        return Err("请至少选择一个灵感卡或输入书名".to_owned());
    }

    let mut sys = "你是网文开篇策划与主笔（Quick Opening）。请根据给定的灵感卡与用户创意，\
        一次性完成：①全书方案（书名、题材、120字核心梗概、1-3条世界规则、1-3个核心人物、2条文风要求）\
        ②第一章开篇正文（800-1200字，强钩子开场、画面感强、直接切入危机或异常，不要解释性铺垫）。\n\
        严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：\
        {\"title\": \"书名\", \"genre\": \"题材\", \"summary\": \"120字全书核心梗概\",\
        \"worldRules\": [{\"category\": \"规则\", \"title\": \"规则名\", \"content\": \"规则详情\"}],\
        \"characters\": [{\"name\": \"角色名\", \"role\": \"身份\", \"desire\": \"核心欲望\", \"fear\": \"最大恐惧\", \"belief\": \"信念\", \"secret\": \"秘密\", \"currentState\": \"开局状态\", \"knowledgeBoundary\": \"开局不知道的真相\"}],\
        \"styleRules\": [\"文风要求1\", \"文风要求2\"],\
        \"chapters\": [{\"title\": \"第 1 章 标题\", \"pov\": \"主角名\", \"outline\": \"第一章因果细纲（含开篇钩子与断章悬念）\", \"sceneBeats\": [\"节拍1\", \"节拍2\", \"节拍3\"], \"openingText\": \"第一章开篇正文800-1200字\"}]}（只规划第一章，全书后续章节由作者续写时再生成）。".to_owned();
    // P0-2 作者高频词库：一键开篇同样注入，让开篇就带作者本人用词印记
    if let Ok(words) = crate::novel_db::list_user_words(root) {
        if !words.is_empty() {
            sys.push_str(&format!(
                "\n\n[作者高频词库]\n开篇正文写作时自然贴入以下作者常用词，符合语境才用、不必全用，禁止刻意堆砌：{}",
                words.join("、")
            ));
        }
    }

    let user = format!(
        "用户选择的书名：{}\n灵感卡/核心创意：{}",
        if clean_title.is_empty() {
            "（由你起一个有网文吸引力的原创书名）"
        } else {
            clean_title
        },
        if inspire.is_empty() {
            clean_title
        } else {
            inspire
        },
    );

    let res = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: sys,
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: user,
            },
        ],
        None,
        model,
        Some(3500),
        Some(0.8),
    )?;

    let parsed = extract_json_object(&res.content).unwrap_or_else(|| json!({}));
    let fallback_title = if clean_title.is_empty() {
        "未命名作品".to_owned()
    } else {
        clean_title.to_owned()
    };
    let fallback_genre = parsed
        .get("genre")
        .and_then(|v| v.as_str())
        .unwrap_or("都市幻想")
        .to_owned();
    let mut book =
        build_book_from_proposal_json(&parsed, &fallback_title, &fallback_genre, inspire);
    // 把开篇正文塞进第一章：模板开书只给细纲，一键开篇直接给可读正文
    let opening = parsed
        .get("chapters")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|ch| ch.get("openingText"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();
    if let Some(ch0) = book.chapters.first_mut() {
        if !opening.is_empty() {
            ch0.content = opening.clone();
            ch0.words = opening.chars().filter(|c| !c.is_whitespace()).count();
            ch0.status = "draft".to_owned();
        }
    }

    let saved = novel_save(root, book.clone())?;
    let first_ch = book.chapters.first().cloned().unwrap_or_default();

    Ok(json!({
        "book": book,
        "chapterId": first_ch.id,
        "books": saved.get("books").cloned().unwrap_or_else(|| json!([])),
        "model": res.model,
        "latencyMs": res.latency_ms,
    }))
}

/// 根据拆书模板一键开一本 100% 原创新书，并可选绑定到当前对话线程。
pub fn create_book_from_template(
    root: &Path,
    template_id: &str,
    new_title: &str,
    new_premise: &str,
    thread_id: Option<&str>,
    model: Option<&str>,
) -> Result<Value, String> {
    let tpl = {
        let _guard = template_mutex().lock().unwrap_or_else(|e| e.into_inner());
        let store = load_template_store(&templates_path(root));
        store
            .templates
            .into_iter()
            .find(|t| t.id == template_id)
            .ok_or_else(|| format!("找不到拆书模板：{template_id}"))?
    };

    let clean_title = new_title.trim();
    let clean_premise = new_premise.trim();
    if clean_premise.is_empty() && clean_title.is_empty() {
        return Err("请至少输入新书书名或核心创意设定".to_owned());
    }

    let tpl_json = serde_json::to_string_pretty(&tpl).unwrap_or_default();
    let sys = "你是长篇网文总策划。请仅复用给定骨架模板的『节奏曲线、钩子结构、章节节拍公式与文风指纹』，结合用户的全新创意，策划一本 100% 原创的新书方案（全新世界观、全新角色名、全新主线冲突，绝不复用任何旧作品要素）。\n\
        严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：\
        {\"title\": \"原创书名\", \"genre\": \"题材\", \"summary\": \"120字全书核心梗概\", \"worldRules\": [{\"category\": \"规则\", \"title\": \"规则名\", \"content\": \"规则详情\"}], \"characters\": [{\"name\": \"角色名\", \"role\": \"身份\", \"desire\": \"核心欲望\", \"fear\": \"最大恐惧\", \"belief\": \"信念\", \"secret\": \"秘密\", \"currentState\": \"开局状态\", \"knowledgeBoundary\": \"开局不知道的真相\"}], \"styleRules\": [\"文风要求1\", \"文风要求2\"], \"chapters\": [{\"title\": \"第 1 章 标题\", \"pov\": \"主角名\", \"outline\": \"因果细纲\", \"sceneBeats\": [\"节拍1\", \"节拍2\", \"节拍3\"]}]}（至少规划 3 章）。";
    let user = format!(
        "参考结构骨架模板：\n{tpl_json}\n\n用户新书书名：{}\n用户新书核心创意：{}",
        if clean_title.is_empty() {
            "（由你起一个有网文吸引力的原创书名）"
        } else {
            clean_title
        },
        if clean_premise.is_empty() {
            clean_title
        } else {
            clean_premise
        }
    );

    let res = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: sys.to_owned(),
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: user,
            },
        ],
        None,
        model,
        Some(3500),
        Some(0.75),
    )?;

    let parsed = extract_json_object(&res.content).unwrap_or_else(|| json!({}));
    let fallback_title = if clean_title.is_empty() {
        format!("{} · 原创新篇", tpl.genre)
    } else {
        clean_title.to_owned()
    };
    let mut book =
        build_book_from_proposal_json(&parsed, &fallback_title, &tpl.genre, clean_premise);
    // 继承模板的文风指纹作为隐性文风记忆
    for s in &tpl.style_fingerprint {
        if !book.style_memory.iter().any(|m| m == s) {
            book.style_memory.push(s.clone());
        }
    }

    let saved = novel_save(root, book.clone())?;
    let first_ch = book.chapters.first().cloned().unwrap_or_default();

    let mut updated_threads: Option<Value> = None;
    if let Some(tid) = thread_id.map(str::trim).filter(|s| !s.is_empty()) {
        let target = DialogueNovelTarget {
            book_id: book.id.clone(),
            book_title: book.title.clone(),
            chapter_id: first_ch.id.clone(),
            chapter_title: first_ch.title.clone(),
            updated_at: now_secs(),
        };
        if let Ok(threads) = update_dialogue_store(root, |store| {
            if let Some(t) = store.threads.iter_mut().find(|th| th.id == tid) {
                t.active_novel_target = Some(target.clone());
                t.updated_at = now_secs();
            }
            Ok(store.threads.clone())
        }) {
            updated_threads = Some(json!(threads));
        }
    }

    Ok(json!({
        "book": book,
        "chapterId": first_ch.id,
        "books": saved.get("books").cloned().unwrap_or_else(|| json!([])),
        "threads": updated_threads,
        "templateId": tpl.id,
        "model": res.model,
    }))
}

// ── P1-B：小说章节转标准剧本 / 漫剧分镜 ─────────────────────────────────────

pub fn novel_chapter_to_script(
    root: &Path,
    book_id: &str,
    chapter_id: &str,
    target_duration_secs: Option<u32>,
    style_hint: Option<&str>,
    model: Option<&str>,
) -> Result<Value, String> {
    let books = load_novels_books(root);
    let book = books
        .into_iter()
        .find(|b| b.id == book_id)
        .ok_or_else(|| "找不到目标小说".to_owned())?;
    let chapter = book
        .chapters
        .iter()
        .find(|c| c.id == chapter_id)
        .or_else(|| book.chapters.first())
        .ok_or_else(|| "该小说还没有章节".to_owned())?;

    let target_secs = target_duration_secs.unwrap_or(30).clamp(10, 120);
    let mut extra = format!(
        "目标总时长约 {target_secs} 秒，单镜时长严格控制在 5 秒以内（最大不超过 10 秒），每个镜头必须输出高质量中文 imagePrompt 与 videoPrompt。"
    );
    if let Some(hint) = style_hint.map(str::trim).filter(|s| !s.is_empty()) {
        extra.push_str(&format!(" 画面风格偏好：{hint}。"));
    }

    let source_text = if chapter.content.trim().is_empty() {
        format!("（本章暂未落笔，请依据细纲改编）\n{}", chapter.outline)
    } else {
        chapter.content.clone()
    };

    let res = novel_ai_assist(
        root,
        "to_script",
        &book.title,
        &chapter.title,
        &chapter.outline,
        &source_text,
        Some(&extra),
        model,
        Some(&book.id),
    )?;
    let generated = res.get("generated").and_then(|v| v.as_str()).unwrap_or("");
    let used_sources: Vec<String> = res
        .get("usedContextSources")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();

    let storyboard = parse_storyboard_json(
        generated,
        &book.id,
        &book.title,
        &chapter.id,
        &chapter.title,
        target_secs,
        used_sources,
    );

    Ok(json!({
        "storyboard": storyboard,
        "model": res.get("model").cloned().unwrap_or(Value::Null),
        "latencyMs": res.get("latencyMs").cloned().unwrap_or(Value::Null),
    }))
}

// ── P0：对话内活跃小说目标管理 + 开书/追改/分支/采纳闭环 ──────────────────

fn build_book_from_proposal_json(
    proposal: &Value,
    fallback_title: &str,
    fallback_genre: &str,
    fallback_summary: &str,
) -> NovelBook {
    let now = now_secs();
    let title = str_field(proposal, "title", fallback_title);
    let genre = str_field(proposal, "genre", fallback_genre);
    let summary = str_field(proposal, "summary", fallback_summary);

    let world_rules: Vec<NovelWorldRule> = proposal
        .get("worldRules")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|r| NovelWorldRule {
                    id: new_id("wr"),
                    category: str_field(r, "category", "规则"),
                    title: str_field(r, "title", "核心设定"),
                    content: str_field(r, "content", ""),
                    source_chapter: "开书设定".to_owned(),
                    source_excerpt: String::new(),
                    confidence: "fact".to_owned(),
                    canon_status: "confirmed".to_owned(),
                    effective_from: "第 1 章".to_owned(),
                    version: 1,
                })
                .filter(|r| !r.content.is_empty() || !r.title.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let character_states: Vec<NovelCharacterState> = proposal
        .get("characters")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|c| NovelCharacterState {
                    id: new_id("cs"),
                    name: str_field(c, "name", "主角"),
                    role: str_field(c, "role", "主角"),
                    desire: str_field(c, "desire", ""),
                    fear: str_field(c, "fear", ""),
                    belief: str_field(c, "belief", ""),
                    secret: str_field(c, "secret", ""),
                    current_state: str_field(c, "currentState", "刚踏入主线冲突"),
                    knowledge_boundary: str_field(c, "knowledgeBoundary", "尚未洞悉幕后真相"),
                    relationships: str_field(c, "relationships", ""),
                    source_chapter: "开书设定".to_owned(),
                    source_excerpt: String::new(),
                    confidence: "fact".to_owned(),
                    canon_status: "confirmed".to_owned(),
                    effective_from: "第 1 章".to_owned(),
                    version: 1,
                    state_timeline: Vec::new(),
                })
                .filter(|c| !c.name.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let style_memory = str_vec_field(proposal, "styleRules");

    let mut chapters: Vec<NovelChapter> = proposal
        .get("chapters")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .enumerate()
                .map(|(i, ch)| {
                    let beats = str_vec_field(ch, "sceneBeats");
                    NovelChapter {
                        id: new_id("ch"),
                        title: str_field(ch, "title", &format!("第 {} 章 开篇", i + 1)),
                        outline: str_field(ch, "outline", ""),
                        content: String::new(),
                        words: 0,
                        updated_at: now,
                        volume: "第一卷".to_owned(),
                        status: "draft".to_owned(),
                        pov: str_field(
                            ch,
                            "pov",
                            character_states
                                .first()
                                .map(|c| c.name.as_str())
                                .unwrap_or("主角"),
                        ),
                        summary: String::new(),
                        scene_beats: beats,
                        revisions: Vec::new(),
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    if chapters.is_empty() {
        chapters.push(NovelChapter {
            id: new_id("ch"),
            title: "第 1 章 开端".to_owned(),
            outline: summary.clone(),
            content: String::new(),
            words: 0,
            updated_at: now,
            volume: "第一卷".to_owned(),
            status: "draft".to_owned(),
            pov: character_states
                .first()
                .map(|c| c.name.clone())
                .unwrap_or_else(|| "主角".to_owned()),
            summary: String::new(),
            scene_beats: vec![
                "切入核心场景与异常事件".to_owned(),
                "冲突正面爆发".to_owned(),
                "抛出下一章悬念钩子".to_owned(),
            ],
            revisions: Vec::new(),
        });
    }

    NovelBook {
        id: new_id("book"),
        title,
        genre,
        summary,
        target_words: 100_000,
        updated_at: now,
        chapters,
        world_rules,
        character_states,
        foreshadows: Vec::new(),
        timeline: Vec::new(),
        style_memory,
        ..Default::default()
    }
}

pub fn set_active_novel_target(
    root: &Path,
    thread_id: &str,
    book_id: Option<&str>,
    chapter_id: Option<&str>,
) -> Result<Value, String> {
    let next_target = match book_id.map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(bid) => {
            let books = load_novels_books(root);
            let book = books
                .into_iter()
                .find(|b| b.id == bid)
                .ok_or_else(|| format!("找不到指定小说：{bid}"))?;
            let chapter = chapter_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .and_then(|cid| book.chapters.iter().find(|c| c.id == cid))
                .or_else(|| book.chapters.first())
                .ok_or_else(|| "该小说还没有章节".to_owned())?;
            Some(DialogueNovelTarget {
                book_id: book.id.clone(),
                book_title: book.title.clone(),
                chapter_id: chapter.id.clone(),
                chapter_title: chapter.title.clone(),
                updated_at: now_secs(),
            })
        }
    };

    let threads = update_dialogue_store(root, |store| {
        let thread = store
            .threads
            .iter_mut()
            .find(|t| t.id == thread_id)
            .ok_or_else(|| "对话线程不存在".to_owned())?;
        thread.active_novel_target = next_target.clone();
        thread.updated_at = now_secs();
        Ok(store.threads.clone())
    })?;

    Ok(json!({
        "activeNovelTarget": next_target,
        "threads": threads,
    }))
}

/// 对话优先小说入口：若当前输入命中开书/追改/去AI味/3走向/转剧本/拆书，
/// 直接在本会话落盘用户消息 + 带 `novelCard` 的助手回复并返回 `{ handled: true, ... }`；
/// 若未命中，返回 `{ handled: false }` 交回普通对话/智能体流处理，绝不误抢。
pub fn try_chat_novel(root: &Path, args: ChatNovelSubmitArgs) -> Result<Value, String> {
    let user_text = args.content.trim();
    if user_text.is_empty()
        && args
            .raw_text
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .is_empty()
    {
        return Ok(json!({ "handled": false }));
    }

    // 读取当前线程状态（校验线程存在并取出 active_novel_target）
    let (active_target, thread_model) = {
        let store = crate::saios_store::read_dialogue_store(root);
        let Some(thread) = store.threads.iter().find(|t| t.id == args.thread_id) else {
            return Err("对话线程不存在".to_owned());
        };
        (thread.active_novel_target.clone(), thread.model.clone())
    };

    let has_raw = args
        .raw_text
        .as_deref()
        .map(|s| s.trim().chars().count() >= 40)
        .unwrap_or(false);
    let Some(intent) = classify_novel_intent(
        user_text,
        active_target.is_some(),
        has_raw,
        args.force_novel,
    ) else {
        return Ok(json!({ "handled": false }));
    };

    let chosen_model = args
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or(thread_model);

    match intent {
        NovelChatIntent::DeconstructText => {
            let sample = args
                .raw_text
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(user_text);
            let res = deconstruct_novel_text(
                root,
                args.source_title.as_deref(),
                args.source_kind.as_deref(),
                sample,
                Some(&chosen_model),
            )?;
            let tpl = res.get("template").cloned().unwrap_or(Value::Null);
            let tpl_name = tpl
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("拆书骨架");
            let user_display = if has_raw {
                if user_text.is_empty() {
                    format!(
                        "请帮我拆解参考文本「{}」的爆款结构骨架",
                        args.source_title.as_deref().unwrap_or("上传文稿")
                    )
                } else {
                    user_text.to_owned()
                }
            } else {
                user_text.chars().take(240).collect::<String>()
            };
            let card = json!({
                "kind": "deconstruct_report",
                "template": tpl,
            });
            let assistant_text = format!(
                "已完成结构拆解并沉淀至模板库《{tpl_name}》（仅提炼钩子、节奏曲线、节拍骨架与文风指纹，未复制原文）。你可以直接点击下方「按此骨架开新书」生成 100% 原创作品。"
            );
            append_chat_novel_turn(
                root,
                &args.thread_id,
                &user_display,
                &assistant_text,
                &chosen_model,
                "chat_novel_deconstruct",
                card,
                None,
            )
        }

        NovelChatIntent::OpenBook => {
            let sys = "你是资深中文网文与小说总策划。用户想直接通过对话开一本新书，请根据用户需求输出一套完整、可执行、有强开篇钩子的开书方案。\n\
                严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：\
                {\"title\": \"书名\", \"genre\": \"题材分类\", \"summary\": \"120字以内核心梗概与主线冲突\", \"worldRules\": [{\"category\": \"规则\", \"title\": \"世界规则名\", \"content\": \"硬性规则描述\"}], \"characters\": [{\"name\": \"角色名\", \"role\": \"身份定位\", \"desire\": \"核心欲望\", \"fear\": \"最大恐惧\", \"belief\": \"核心信念\", \"secret\": \"隐秘底牌\", \"currentState\": \"开局状态\", \"knowledgeBoundary\": \"开局未知信息\"}], \"styleRules\": [\"文风规则1\", \"文风规则2\"], \"chapters\": [{\"title\": \"第 1 章 标题\", \"pov\": \"视角角色\", \"outline\": \"因果细纲（触发→选择→后果）\", \"sceneBeats\": [\"节拍1\", \"节拍2\", \"节拍3\"]}]}（规划 3 章起步）。";
            let res = chat_complete_v2_blocking(
                root,
                &[
                    ChatMessageInput {
                        role: "system".to_owned(),
                        content: sys.to_owned(),
                    },
                    ChatMessageInput {
                        role: "user".to_owned(),
                        content: user_text.to_owned(),
                    },
                ],
                None,
                Some(&chosen_model),
                Some(3200),
                Some(0.75),
            )?;
            let mut proposal = extract_json_object(&res.content).unwrap_or_else(|| {
                json!({
                    "title": "未命名新书",
                    "genre": "原创小说",
                    "summary": user_text,
                    "worldRules": [],
                    "characters": [],
                    "styleRules": ["注重画面细节与人物动作，避免抽象空话"],
                    "chapters": [{
                        "title": "第 1 章 初露端倪",
                        "pov": "主角",
                        "outline": user_text,
                        "sceneBeats": ["开场钩子", "冲突升级", "尾声悬念"]
                    }]
                })
            });
            // 补齐兜底标题/章节
            if proposal
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
            {
                proposal["title"] = json!("未命名新书");
            }
            let title = proposal["title"]
                .as_str()
                .unwrap_or("未命名新书")
                .to_owned();
            let genre = proposal
                .get("genre")
                .and_then(|v| v.as_str())
                .unwrap_or("原创小说");
            let card = json!({
                "kind": "book_proposal",
                "status": "pending",
                "committed": false,
                "proposal": proposal,
            });
            let assistant_text = format!(
                "已为你拟好《{title}》（{genre}）的开书方案，包含核心世界规则、主角档案与前几章细纲。确认后点下方「一键建书并写第 1 章」即可直接开写，后续在对话里一句话就能追改。"
            );
            append_chat_novel_turn(
                root,
                &args.thread_id,
                user_text,
                &assistant_text,
                &res.model,
                "chat_novel",
                card,
                None,
            )
        }

        NovelChatIntent::ToScript => {
            let target = active_target.ok_or_else(|| {
                "当前对话尚未绑定正在创作的小说，请先开书或选择一本小说。".to_owned()
            })?;
            let res = novel_chapter_to_script(
                root,
                &target.book_id,
                &target.chapter_id,
                Some(30),
                Some(user_text),
                Some(&chosen_model),
            )?;
            let sb = res.get("storyboard").cloned().unwrap_or(Value::Null);
            let scene_count = sb
                .get("scenes")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            let card = json!({
                "kind": "script_storyboard",
                "storyboard": sb,
            });
            let assistant_text = format!(
                "已将《{}》{} 改编为 {scene_count} 镜标准漫剧剧本分镜（单镜 ≤ 10 秒）。你可以直接点任意镜头的「画这镜关键帧」在对话里出图，或一键送入视频/漫画编辑器。",
                target.book_title, target.chapter_title
            );
            append_chat_novel_turn(
                root,
                &args.thread_id,
                user_text,
                &assistant_text,
                &chosen_model,
                "chat_novel_script",
                card,
                None,
            )
        }

        NovelChatIntent::ContinueBranches => {
            let target = active_target.ok_or_else(|| {
                "当前对话尚未绑定正在创作的小说，请先开书或选择一本小说。".to_owned()
            })?;
            let (book, chapter) = resolve_active_book_chapter(root, &target)?;
            let res = novel_ai_assist(
                root,
                "continue_branches",
                &book.title,
                &chapter.title,
                &chapter.outline,
                &chapter.content,
                Some(user_text),
                Some(&chosen_model),
                Some(&book.id),
            )?;
            let generated = res.get("generated").and_then(|v| v.as_str()).unwrap_or("");
            let branches = parse_branches_json(generated);
            let card = json!({
                "kind": "continue_branches",
                "bookId": book.id,
                "bookTitle": book.title,
                "chapterId": chapter.id,
                "chapterTitle": chapter.title,
                "branches": branches,
                "adoptedBranchId": Value::Null,
                "usedContextSources": res.get("usedContextSources").cloned().unwrap_or_else(|| json!([])),
            });
            let assistant_text = format!(
                "已围绕《{}》{} 构思了 3 条不同后续走向（爽点推进 / 意外反转 / 暗线深化）。选中一条点「采纳此走向续写」，写入前会自动为原稿建版本快照。",
                book.title, chapter.title
            );
            append_chat_novel_turn(
                root,
                &args.thread_id,
                user_text,
                &assistant_text,
                res.get("model")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&chosen_model),
                "chat_novel",
                card,
                None,
            )
        }

        NovelChatIntent::WriteNextChapter => {
            let target = active_target.ok_or_else(|| {
                "当前对话尚未绑定正在创作的小说，请先开书或选择一本小说。".to_owned()
            })?;
            let books = load_novels_books(root);
            let mut book = books
                .into_iter()
                .find(|b| b.id == target.book_id)
                .ok_or_else(|| "找不到当前激活的小说，请重新选择。".to_owned())?;
            let cur_idx = book
                .chapters
                .iter()
                .position(|c| c.id == target.chapter_id)
                .unwrap_or(0);
            let next_chapter = if cur_idx + 1 < book.chapters.len() {
                book.chapters[cur_idx + 1].clone()
            } else {
                let next_no = book.chapters.len() + 1;
                let prev_pov = book
                    .chapters
                    .last()
                    .map(|c| c.pov.clone())
                    .unwrap_or_else(|| "主角".to_owned());
                let ch = NovelChapter {
                    id: new_id("ch"),
                    title: format!("第 {next_no} 章 新章"),
                    outline: format!("承接上一章剧情继续推进：{user_text}"),
                    content: String::new(),
                    words: 0,
                    updated_at: now_secs(),
                    volume: book
                        .chapters
                        .last()
                        .map(|c| c.volume.clone())
                        .unwrap_or_else(|| "第一卷".to_owned()),
                    status: "draft".to_owned(),
                    pov: prev_pov,
                    summary: String::new(),
                    scene_beats: Vec::new(),
                    revisions: Vec::new(),
                };
                book.chapters.push(ch.clone());
                novel_save(root, book.clone())?;
                ch
            };

            let res = novel_ai_assist(
                root,
                "continue",
                &book.title,
                &next_chapter.title,
                &next_chapter.outline,
                &next_chapter.content,
                Some(user_text),
                Some(&chosen_model),
                Some(&book.id),
            )?;
            let proposed = res
                .get("generated")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let new_target = DialogueNovelTarget {
                book_id: book.id.clone(),
                book_title: book.title.clone(),
                chapter_id: next_chapter.id.clone(),
                chapter_title: next_chapter.title.clone(),
                updated_at: now_secs(),
            };
            let card = json!({
                "kind": "chapter_draft",
                "mode": "next_chapter",
                "applyMode": if next_chapter.content.trim().is_empty() { "replace" } else { "append" },
                "bookId": book.id,
                "bookTitle": book.title,
                "chapterId": next_chapter.id,
                "chapterTitle": next_chapter.title,
                "instruction": user_text,
                "previousContent": next_chapter.content,
                "proposedContent": proposed,
                "usedContextSources": res.get("usedContextSources").cloned().unwrap_or_else(|| json!([])),
                "adopted": false,
            });
            let assistant_text = format!(
                "已为你起草《{}》{} 的初稿，并将对话焦点切换到该章。确认无误后点「采纳写入章节」即可落盘。",
                book.title, next_chapter.title
            );
            append_chat_novel_turn(
                root,
                &args.thread_id,
                user_text,
                &assistant_text,
                res.get("model")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&chosen_model),
                "chat_novel",
                card,
                Some(new_target),
            )
        }

        NovelChatIntent::DeslopChapter | NovelChatIntent::EditActiveChapter => {
            let target = active_target.ok_or_else(|| {
                "当前对话尚未绑定正在创作的小说，请先开书或选择一本小说。".to_owned()
            })?;
            let (book, chapter) = resolve_active_book_chapter(root, &target)?;
            let is_deslop = intent == NovelChatIntent::DeslopChapter;
            let wants_append = !is_deslop
                && ["续写", "接着写", "继续写", "加一段", "往后写"]
                    .iter()
                    .any(|k| user_text.contains(k));
            let mode = if is_deslop {
                "deslop"
            } else if wants_append || chapter.content.trim().is_empty() {
                "continue"
            } else {
                "polish"
            };
            let apply_mode = if wants_append && !chapter.content.trim().is_empty() {
                "append"
            } else {
                "replace"
            };

            let res = novel_ai_assist(
                root,
                mode,
                &book.title,
                &chapter.title,
                &chapter.outline,
                &chapter.content,
                Some(user_text),
                Some(&chosen_model),
                Some(&book.id),
            )?;
            let proposed = res
                .get("generated")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned();
            let card = json!({
                "kind": "chapter_draft",
                "mode": mode,
                "applyMode": apply_mode,
                "bookId": book.id,
                "bookTitle": book.title,
                "chapterId": chapter.id,
                "chapterTitle": chapter.title,
                "instruction": user_text,
                "previousContent": chapter.content,
                "proposedContent": proposed,
                "usedContextSources": res.get("usedContextSources").cloned().unwrap_or_else(|| json!([])),
                "adopted": false,
            });
            let action_label = if is_deslop {
                "去 AI 味精修稿"
            } else if apply_mode == "append" {
                "续写片段"
            } else {
                "修订稿"
            };
            let assistant_text = format!(
                "已基于《{}》{}（附带正史人物与设定上下文）生成{action_label}。确认后点「采纳写入章节」，原稿会自动保存为历史快照。",
                book.title, chapter.title
            );
            append_chat_novel_turn(
                root,
                &args.thread_id,
                user_text,
                &assistant_text,
                res.get("model")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&chosen_model),
                "chat_novel",
                card,
                None,
            )
        }
    }
}

fn resolve_active_book_chapter(
    root: &Path,
    target: &DialogueNovelTarget,
) -> Result<(NovelBook, NovelChapter), String> {
    let books = load_novels_books(root);
    let book = books
        .into_iter()
        .find(|b| b.id == target.book_id)
        .ok_or_else(|| {
            format!(
                "当前对话关联的小说《{}》不存在或已被删除",
                target.book_title
            )
        })?;
    let chapter = book
        .chapters
        .iter()
        .find(|c| c.id == target.chapter_id)
        .or_else(|| book.chapters.first())
        .cloned()
        .ok_or_else(|| "当前小说没有可用章节".to_owned())?;
    Ok((book, chapter))
}

fn parse_branches_json(raw: &str) -> Vec<Value> {
    if let Some(obj) = extract_json_object(raw) {
        if let Some(arr) = obj.get("branches").and_then(|v| v.as_array()) {
            let mut out = Vec::new();
            let default_tags = ["爽点推进", "意外反转", "暗线深化"];
            for (i, item) in arr.iter().take(3).enumerate() {
                let prose = str_field(item, "prose", "");
                if prose.is_empty() {
                    continue;
                }
                out.push(json!({
                    "id": str_field(item, "id", &format!("b{}", i + 1)),
                    "tag": str_field(item, "tag", default_tags.get(i).copied().unwrap_or("剧情分支")),
                    "hook": str_field(item, "hook", "新剧情看点"),
                    "summary": str_field(item, "summary", "承接上文展开新冲突"),
                    "prose": prose,
                }));
            }
            if !out.is_empty() {
                return out;
            }
        }
    }
    let clean = raw.trim();
    vec![json!({
        "id": "b1",
        "tag": "爽点推进",
        "hook": "正面破局",
        "summary": "顺接当前冲突直接推进高潮",
        "prose": if clean.is_empty() { "（模型未返回正文，请重试）" } else { clean },
    })]
}

#[allow(clippy::too_many_arguments)]
fn append_chat_novel_turn(
    root: &Path,
    thread_id: &str,
    user_text: &str,
    assistant_text: &str,
    model: &str,
    intent_tag: &str,
    novel_card: Value,
    next_target: Option<DialogueNovelTarget>,
) -> Result<Value, String> {
    let now = now_secs();
    let user_msg = DialogueMessage {
        id: new_msg_id("msg"),
        role: "user".to_owned(),
        content: user_text.to_owned(),
        model: model.to_owned(),
        created_at: now,
        ..Default::default()
    };
    let ai_msg = DialogueMessage {
        id: new_msg_id("msg"),
        role: "assistant".to_owned(),
        content: assistant_text.to_owned(),
        model: model.to_owned(),
        created_at: now + 1,
        intent: Some(intent_tag.to_owned()),
        delivery_status: Some("delivered".to_owned()),
        novel_card: Some(novel_card),
        ..Default::default()
    };
    let (threads, final_target) = update_dialogue_store(root, |store| {
        let thread = store
            .threads
            .iter_mut()
            .find(|t| t.id == thread_id)
            .ok_or_else(|| "对话线程不存在".to_owned())?;
        if thread.messages.is_empty() || thread.title == "新对话" {
            let auto_title: String = user_text.chars().take(24).collect();
            if !auto_title.is_empty() {
                thread.title = auto_title;
            }
        }
        if let Some(t) = next_target.clone() {
            thread.active_novel_target = Some(t);
        }
        thread.messages.push(user_msg.clone());
        thread.messages.push(ai_msg.clone());
        thread.updated_at = now + 1;
        let active = thread.active_novel_target.clone();
        Ok((store.threads.clone(), active))
    })?;

    Ok(json!({
        "handled": true,
        "intent": intent_tag,
        "message": ai_msg,
        "activeNovelTarget": final_target,
        "threads": threads,
    }))
}

/// 处理对话内小说卡片的确定性落盘动作（建书 / 建书并写第 1 章 / 采纳章节草稿 / 采纳分支续写）。
pub fn commit_dialogue_novel_action(
    root: &Path,
    args: DialogueNovelCommitArgs,
) -> Result<Value, String> {
    // 1. 先定位卡片
    let (card_val, thread_model) = {
        let store = crate::saios_store::read_dialogue_store(root);
        let thread = store
            .threads
            .iter()
            .find(|t| t.id == args.thread_id)
            .ok_or_else(|| "对话线程不存在".to_owned())?;
        let msg = thread
            .messages
            .iter()
            .find(|m| m.id == args.message_id)
            .ok_or_else(|| "找不到目标对话消息".to_owned())?;
        let card = msg
            .novel_card
            .clone()
            .ok_or_else(|| "该消息不含可操作的小说卡片".to_owned())?;
        (card, thread.model.clone())
    };
    let chosen_model = args
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or(thread_model);

    match args.action.as_str() {
        "create_book_only" | "create_book_and_draft_ch1" => {
            let proposal = card_val
                .get("proposal")
                .ok_or_else(|| "开书方案缺少 proposal 数据".to_owned())?;
            let mut book = build_book_from_proposal_json(proposal, "未命名新书", "原创小说", "");
            let mut drafted_msg: Option<DialogueMessage> = None;

            if args.action == "create_book_and_draft_ch1" {
                // 先建书保存正史，让第 1 章能享受完整场景正史召回
                novel_save(root, book.clone())?;
                let ch1 = book.chapters[0].clone();
                let res = novel_ai_assist(
                    root,
                    "continue",
                    &book.title,
                    &ch1.title,
                    &ch1.outline,
                    "",
                    Some("请直接写出精彩、有画面感、带强开篇钩子的第 1 章正文（约 600-900 字）。"),
                    Some(&chosen_model),
                    Some(&book.id),
                )?;
                let ch1_prose = res
                    .get("generated")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim()
                    .to_owned();
                if !ch1_prose.is_empty() {
                    book.chapters[0].content = ch1_prose.clone();
                    novel_save(root, book.clone())?;
                }
                let draft_card = json!({
                    "kind": "chapter_draft",
                    "mode": "ch1_initial",
                    "applyMode": "replace",
                    "bookId": book.id,
                    "bookTitle": book.title,
                    "chapterId": ch1.id,
                    "chapterTitle": ch1.title,
                    "instruction": "一键建书并生成第 1 章",
                    "previousContent": "",
                    "proposedContent": ch1_prose,
                    "usedContextSources": res.get("usedContextSources").cloned().unwrap_or_else(|| json!([])),
                    "adopted": true,
                });
                drafted_msg = Some(DialogueMessage {
                    id: new_msg_id("msg"),
                    role: "assistant".to_owned(),
                    content: format!(
                        "《{}》已建书并写入 {} 正文！你可以直接在下方继续说「把主角对白写狠一点」「这一章去 AI 味」「给三个后续走向」或「改成漫剧剧本」。",
                        book.title, ch1.title
                    ),
                    model: res
                        .get("model")
                        .and_then(|v| v.as_str())
                        .unwrap_or(&chosen_model)
                        .to_owned(),
                    created_at: now_secs(),
                    intent: Some("chat_novel".to_owned()),
                    delivery_status: Some("delivered".to_owned()),
                    novel_card: Some(draft_card),
                    ..Default::default()
                });
            } else {
                novel_save(root, book.clone())?;
            }

            let ch1 = book.chapters[0].clone();
            let target = DialogueNovelTarget {
                book_id: book.id.clone(),
                book_title: book.title.clone(),
                chapter_id: ch1.id.clone(),
                chapter_title: ch1.title.clone(),
                updated_at: now_secs(),
            };

            let threads = update_dialogue_store(root, |store| {
                let thread = store
                    .threads
                    .iter_mut()
                    .find(|t| t.id == args.thread_id)
                    .ok_or_else(|| "对话线程不存在".to_owned())?;
                if let Some(msg) = thread.messages.iter_mut().find(|m| m.id == args.message_id) {
                    if let Some(card) = msg.novel_card.as_mut() {
                        card["committed"] = json!(true);
                        card["status"] = json!("committed");
                        card["bookId"] = json!(book.id);
                        card["chapterId"] = json!(ch1.id);
                    }
                }
                thread.active_novel_target = Some(target.clone());
                if let Some(dmsg) = drafted_msg.clone() {
                    thread.messages.push(dmsg);
                }
                thread.updated_at = now_secs();
                Ok(store.threads.clone())
            })?;

            let books = load_novels_books(root);
            Ok(json!({
                "book": book,
                "chapterId": ch1.id,
                "activeNovelTarget": target,
                "books": books,
                "threads": threads,
            }))
        }

        "adopt_chapter_draft" => {
            let book_id = card_val
                .get("bookId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "草稿卡片缺少 bookId".to_owned())?;
            let chapter_id = card_val
                .get("chapterId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "草稿卡片缺少 chapterId".to_owned())?;
            let proposed = card_val
                .get("proposedContent")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "草稿正文为空，无法采纳".to_owned())?;
            let apply_mode = args
                .apply_mode
                .as_deref()
                .or_else(|| card_val.get("applyMode").and_then(|v| v.as_str()))
                .unwrap_or("replace");

            let books = load_novels_books(root);
            let mut book = books
                .into_iter()
                .find(|b| b.id == book_id)
                .ok_or_else(|| "目标小说不存在".to_owned())?;
            let chapter = book
                .chapters
                .iter_mut()
                .find(|c| c.id == chapter_id)
                .ok_or_else(|| "目标章节不存在".to_owned())?;

            // 强制建修订快照备份，保证作者随时可一键回滚
            if !chapter.content.trim().is_empty() {
                let mode_tag = card_val
                    .get("mode")
                    .and_then(|v| v.as_str())
                    .unwrap_or("edit");
                chapter.revisions.push(NovelRevision {
                    id: new_id("rev"),
                    label: format!("对话采纳前自动快照（{mode_tag}）"),
                    content: chapter.content.clone(),
                    created_at: now_secs(),
                });
            }
            if apply_mode == "append" && !chapter.content.trim().is_empty() {
                chapter.content = format!("{}\n\n{proposed}", chapter.content.trim_end());
            } else {
                chapter.content = proposed.to_owned();
            }
            let target = DialogueNovelTarget {
                book_id: book.id.clone(),
                book_title: book.title.clone(),
                chapter_id: chapter.id.clone(),
                chapter_title: chapter.title.clone(),
                updated_at: now_secs(),
            };
            let saved = novel_save(root, book.clone())?;

            let threads = update_dialogue_store(root, |store| {
                let thread = store
                    .threads
                    .iter_mut()
                    .find(|t| t.id == args.thread_id)
                    .ok_or_else(|| "对话线程不存在".to_owned())?;
                if let Some(msg) = thread.messages.iter_mut().find(|m| m.id == args.message_id) {
                    if let Some(card) = msg.novel_card.as_mut() {
                        card["adopted"] = json!(true);
                        card["adoptedApplyMode"] = json!(apply_mode);
                    }
                }
                thread.active_novel_target = Some(target.clone());
                thread.updated_at = now_secs();
                Ok(store.threads.clone())
            })?;

            Ok(json!({
                "adopted": true,
                "activeNovelTarget": target,
                "books": saved.get("books").cloned().unwrap_or_else(|| json!([])),
                "threads": threads,
            }))
        }

        "adopt_branch" => {
            let book_id = card_val
                .get("bookId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "分支卡片缺少 bookId".to_owned())?;
            let chapter_id = card_val
                .get("chapterId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "分支卡片缺少 chapterId".to_owned())?;
            let branch_id = args
                .branch_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "请选择要采纳的剧情走向分支".to_owned())?;
            let branch = card_val
                .get("branches")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .find(|b| b.get("id").and_then(|v| v.as_str()) == Some(branch_id))
                })
                .ok_or_else(|| format!("找不到分支：{branch_id}"))?;
            let prose = branch
                .get("prose")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "分支正文为空".to_owned())?;
            let tag = branch
                .get("tag")
                .and_then(|v| v.as_str())
                .unwrap_or(branch_id);

            let books = load_novels_books(root);
            let mut book = books
                .into_iter()
                .find(|b| b.id == book_id)
                .ok_or_else(|| "目标小说不存在".to_owned())?;
            let chapter = book
                .chapters
                .iter_mut()
                .find(|c| c.id == chapter_id)
                .ok_or_else(|| "目标章节不存在".to_owned())?;

            if !chapter.content.trim().is_empty() {
                chapter.revisions.push(NovelRevision {
                    id: new_id("rev"),
                    label: format!("采纳分支「{tag}」前备份"),
                    content: chapter.content.clone(),
                    created_at: now_secs(),
                });
                chapter.content = format!("{}\n\n{prose}", chapter.content.trim_end());
            } else {
                chapter.content = prose.to_owned();
            }
            let target = DialogueNovelTarget {
                book_id: book.id.clone(),
                book_title: book.title.clone(),
                chapter_id: chapter.id.clone(),
                chapter_title: chapter.title.clone(),
                updated_at: now_secs(),
            };
            let saved = novel_save(root, book.clone())?;

            let threads = update_dialogue_store(root, |store| {
                let thread = store
                    .threads
                    .iter_mut()
                    .find(|t| t.id == args.thread_id)
                    .ok_or_else(|| "对话线程不存在".to_owned())?;
                if let Some(msg) = thread.messages.iter_mut().find(|m| m.id == args.message_id) {
                    if let Some(card) = msg.novel_card.as_mut() {
                        card["adoptedBranchId"] = json!(branch_id);
                    }
                }
                thread.active_novel_target = Some(target.clone());
                thread.updated_at = now_secs();
                Ok(store.threads.clone())
            })?;

            Ok(json!({
                "adopted": true,
                "adoptedBranchId": branch_id,
                "activeNovelTarget": target,
                "books": saved.get("books").cloned().unwrap_or_else(|| json!([])),
                "threads": threads,
            }))
        }

        other => Err(format!("未知的小说卡片提交动作：{other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intent_guard_never_hijacks_image_video_or_qa() {
        let non_novel = [
            "画两张雨天书店的海报",
            "用第二张，把招牌改成旧书交换日",
            "再暖一点",
            "背景再暗些",
            "文字小一点",
            "把这张做成 5 秒视频，镜头慢慢推进",
            "镜头再慢一点",
            "赛博朋克是什么",
            "暖色是什么",
            "你好",
            "帮我解释一下量子纠缠",
        ];
        for text in non_novel {
            assert_eq!(
                classify_novel_intent(text, false, false, false),
                None,
                "无活跃小说时不应抢占：{text}"
            );
            assert_eq!(
                classify_novel_intent(text, true, false, false),
                None,
                "即使有活跃小说也不应抢占问答/生图/视频：{text}"
            );
        }
    }

    #[test]
    fn intent_classifier_routes_open_book_and_active_followups() {
        assert_eq!(
            classify_novel_intent(
                "帮我开一本赛博玄幻小说，主角是失忆修仙黑客",
                false,
                false,
                false
            ),
            Some(NovelChatIntent::OpenBook)
        );
        assert_eq!(
            classify_novel_intent("把主角对白写狠一点", true, false, false),
            Some(NovelChatIntent::EditActiveChapter)
        );
        assert_eq!(
            classify_novel_intent("这一章去 AI 味", true, false, false),
            Some(NovelChatIntent::DeslopChapter)
        );
        assert_eq!(
            classify_novel_intent("给三个后续走向", true, false, false),
            Some(NovelChatIntent::ContinueBranches)
        );
        assert_eq!(
            classify_novel_intent("把这一章改成漫剧剧本", true, false, false),
            Some(NovelChatIntent::ToScript)
        );
        assert_eq!(
            classify_novel_intent("写下一章", true, false, false),
            Some(NovelChatIntent::WriteNextChapter)
        );
        assert_eq!(
            classify_novel_intent("帮我拆书提取骨架", false, true, false),
            Some(NovelChatIntent::DeconstructText)
        );
    }

    #[test]
    fn extract_json_handles_fenced_and_prose_wrapped_payloads() {
        let fenced = "好的，结果如下：\n```json\n{\"title\": \"星渊纪元\", \"scenes\": [{\"sceneNo\": 1}]}\n```\n请查收。";
        let v = extract_json_object(fenced).expect("应能解析 fenced json");
        assert_eq!(v["title"], "星渊纪元");
    }

    #[test]
    fn storyboard_parser_clamps_duration_and_normalizes_fields() {
        let raw = r#"{"title":"雨夜对峙","scenes":[{"sceneNo":1,"location":"天枢城小巷","timeOfDay":"暴雨夜","characters":["林澈"],"action":"拔刀对峙","dialogue":[{"speaker":"林澈","line":"把日志交出来","emotion":"冷峻"}],"cameraShot":"特写推进","durationSecs":25,"imagePrompt":"雨夜霓虹小巷","videoPrompt":"镜头推进"}]}"#;
        let sb = parse_storyboard_json(raw, "b1", "苍穹回响", "c1", "第 1 章", 30, vec![]);
        assert_eq!(sb.scenes.len(), 1);
        assert_eq!(
            sb.scenes[0].duration_secs, 10,
            "单镜时长必须限制在 10 秒以内"
        );
        assert_eq!(sb.scenes[0].dialogue.len(), 1);
        assert_eq!(sb.scenes[0].image_prompt, "雨夜霓虹小巷");
    }

    #[test]
    fn sample_text_for_deconstruct_bounds_large_novels() {
        let huge: String = "一".repeat(30_000);
        let sampled = sample_text_for_deconstruct(&huge);
        assert!(sampled.chars().count() < 12_500);
        assert!(sampled.contains("【开篇节选"));
        assert!(sampled.contains("【中段转折节选"));
        assert!(sampled.contains("【高潮/尾声节选"));
    }

    #[test]
    fn templates_store_persists_and_deletes_atomically() {
        let root = std::env::temp_dir().join(format!("yuncai_ntpl_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let tpl = NovelDeconstructTemplate {
            id: "ntpl-test-1".to_owned(),
            name: "高燃反转开篇骨架".to_owned(),
            source_kind: "novel".to_owned(),
            genre: "玄幻".to_owned(),
            core_hook: "开篇退婚反杀".to_owned(),
            ..Default::default()
        };
        update_template_store(&root, |s| {
            s.templates.push(tpl.clone());
            Ok(())
        })
        .unwrap();

        let listed = list_novel_templates(&root);
        assert_eq!(listed["templates"].as_array().unwrap().len(), 1);
        assert_eq!(listed["templates"][0]["id"], "ntpl-test-1");

        let after_del = delete_novel_template(&root, "ntpl-test-1").unwrap();
        assert_eq!(after_del["templates"].as_array().unwrap().len(), 0);

        let _ = std::fs::remove_dir_all(&root);
    }
}
