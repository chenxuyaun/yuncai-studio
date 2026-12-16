//! 对话原生生图、多轮状态化追改与权威去重底座（Chat-First Batch 1）：
//! - 记录当前正在编辑的目标（稳定 thread_id + message_id + media_id + revision），持久化在 `dialogues.json`；
//! - 支持短句追改（「再暖一点」「文字小一点」「背景再暗些」）沿用当前编辑目标，也支持明确点名（「用原来的第二张」/点回原第 1 张）；
//! - 多候选未选定、跨批次序数歧义、文件失效时返回结构化澄清/恢复选项，绝不瞎猜误下单；
//! - 服务端强制会话隔离：拒绝跨会话引用其他对话的产物图；
//! - 付费路径权威幂等账本（`saios/media-idempotency.json`）：提交前写前置占位，防并发重复下单、回执丢失与重启重复计费。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::saios_store::{
    DialogueEditTarget, DialogueMediaItem, DialogueMessage, DialogueThread, update_dialogue_store,
};
use crate::{AppState, JobView, SubmitPayload, poll_all_jobs_for_sync, submit_job_of};

// ── 权威付费路径幂等账本（供生图与视频共用） ──────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaIdempotencyEntry {
    pub scoped_key: String,
    pub thread_id: String,
    pub idempotency_key: String,
    /// "image" | "video"
    pub kind: String,
    /// "claiming" | "submitted" | "failed"
    pub status: String,
    pub pid: u32,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub job_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub upstream_job_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct MediaIdempotencyLedger {
    entries: Vec<MediaIdempotencyEntry>,
}

#[derive(Debug)]
pub enum IdempotencyClaim {
    Claimed,
    AlreadySubmitted(MediaIdempotencyEntry),
    InFlight(MediaIdempotencyEntry),
    ReconcileNeeded(MediaIdempotencyEntry),
}

fn idempotency_mutex() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn idempotency_ledger_path(root: &Path) -> PathBuf {
    crate::dsh_bridge::saios_dir(root).join("media-idempotency.json")
}

fn load_idempotency_ledger(path: &Path) -> MediaIdempotencyLedger {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<MediaIdempotencyLedger>(&s).ok())
        .unwrap_or_default()
}

fn save_idempotency_ledger(path: &Path, ledger: &MediaIdempotencyLedger) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建幂等账本目录失败：{e}"))?;
    }
    let text =
        serde_json::to_string_pretty(ledger).map_err(|e| format!("序列化幂等账本失败：{e}"))?;
    crate::write_text_atomic(path, &text).map_err(|e| format!("写入幂等账本失败：{e}"))
}

pub(crate) fn scoped_idem_key(thread_id: &str, key: &str) -> String {
    format!("{thread_id}::{}", key.trim())
}

/// 在调用任何外部/队列下单前，原子的占用 `(thread_id, idempotency_key)`。
/// 保证同一请求并发到达、网络回执丢失或进程重启后绝不重复提交。
pub(crate) fn claim_media_idempotency(
    root: &Path,
    thread_id: &str,
    idempotency_key: &str,
    kind: &str,
) -> Result<IdempotencyClaim, String> {
    let clean = idempotency_key.trim();
    if clean.is_empty() {
        return Ok(IdempotencyClaim::Claimed);
    }
    let scoped = scoped_idem_key(thread_id, clean);
    let _guard = idempotency_mutex()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let path = idempotency_ledger_path(root);
    let _file_lock = crate::store_lock::FileLock::acquire(&path)?;
    let mut ledger = load_idempotency_ledger(&path);
    let now = now_secs();
    let my_pid = std::process::id();

    if let Some(existing) = ledger
        .entries
        .iter()
        .find(|e| e.scoped_key == scoped)
        .cloned()
    {
        match existing.status.as_str() {
            "submitted" => return Ok(IdempotencyClaim::AlreadySubmitted(existing)),
            "claiming" => {
                // 同进程并发或另一存活云章进程正在提交中：严格拦截，不双发。
                if existing.pid == my_pid || crate::store_lock::pid_is_yuncai_process(existing.pid)
                {
                    return Ok(IdempotencyClaim::InFlight(existing));
                }
                // 上一进程在提交中途崩溃退出，外部结果未知：要求先对账，禁止盲目重扣费。
                return Ok(IdempotencyClaim::ReconcileNeeded(existing));
            }
            _ => {
                // 明确在下单前/被上游明确拒单失败的条目允许用户重新提交，更新为 claiming
                ledger.entries.retain(|e| e.scoped_key != scoped);
            }
        }
    }

    ledger.entries.insert(
        0,
        MediaIdempotencyEntry {
            scoped_key: scoped,
            thread_id: thread_id.to_owned(),
            idempotency_key: clean.to_owned(),
            kind: kind.to_owned(),
            status: "claiming".to_owned(),
            pid: my_pid,
            created_at: now,
            updated_at: now,
            message_id: None,
            job_ids: Vec::new(),
            upstream_job_ids: Vec::new(),
            error: None,
        },
    );
    // 保留最近 400 条幂等记录，防止无限增长
    if ledger.entries.len() > 400 {
        ledger.entries.truncate(400);
    }
    save_idempotency_ledger(&path, &ledger)?;
    Ok(IdempotencyClaim::Claimed)
}

pub(crate) fn finish_media_idempotency_submitted(
    root: &Path,
    thread_id: &str,
    idempotency_key: &str,
    message_id: &str,
    job_ids: &[String],
    upstream_job_ids: &[String],
) -> Result<(), String> {
    let clean = idempotency_key.trim();
    if clean.is_empty() {
        return Ok(());
    }
    let scoped = scoped_idem_key(thread_id, clean);
    let _guard = idempotency_mutex()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let path = idempotency_ledger_path(root);
    let _file_lock = crate::store_lock::FileLock::acquire(&path)?;
    let mut ledger = load_idempotency_ledger(&path);
    let now = now_secs();
    if let Some(entry) = ledger.entries.iter_mut().find(|e| e.scoped_key == scoped) {
        entry.status = "submitted".to_owned();
        entry.updated_at = now;
        entry.message_id = Some(message_id.to_owned());
        entry.job_ids = job_ids.to_vec();
        entry.upstream_job_ids = upstream_job_ids.to_vec();
        entry.error = None;
    }
    save_idempotency_ledger(&path, &ledger)
}

pub(crate) fn finish_media_idempotency_failed(
    root: &Path,
    thread_id: &str,
    idempotency_key: &str,
    error: &str,
) {
    let clean = idempotency_key.trim();
    if clean.is_empty() {
        return;
    }
    let scoped = scoped_idem_key(thread_id, clean);
    let _guard = idempotency_mutex()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let path = idempotency_ledger_path(root);
    let Ok(_file_lock) = crate::store_lock::FileLock::acquire(&path) else {
        return;
    };
    let mut ledger = load_idempotency_ledger(&path);
    if let Some(entry) = ledger.entries.iter_mut().find(|e| e.scoped_key == scoped) {
        entry.status = "failed".to_owned();
        entry.updated_at = now_secs();
        entry.error = Some(error.to_owned());
    }
    let _ = save_idempotency_ledger(&path, &ledger);
}

/// 当并发同 key 请求命中的条目正处于 `claiming` 时，短等其落盘并返回权威结果，避免误报失败或重复下单。
pub(crate) fn wait_for_inflight_idempotency(
    root: &Path,
    thread_id: &str,
    idempotency_key: &str,
    max_wait: Duration,
) -> Option<MediaIdempotencyEntry> {
    let scoped = scoped_idem_key(thread_id, idempotency_key);
    let path = idempotency_ledger_path(root);
    let started = std::time::Instant::now();
    loop {
        let entry = {
            let _guard = idempotency_mutex()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            load_idempotency_ledger(&path)
                .entries
                .into_iter()
                .find(|e| e.scoped_key == scoped)
        };
        if let Some(ref e) = entry {
            if e.status != "claiming" {
                return entry;
            }
        }
        if started.elapsed() >= max_wait {
            return entry;
        }
        std::thread::sleep(Duration::from_millis(35));
    }
}

// ── 公共类型与参数 ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatImageSubmitArgs {
    pub thread_id: String,
    pub content: String,
    #[serde(default)]
    pub attached_images: Vec<String>,
    #[serde(default)]
    pub attached_label: Option<String>,
    #[serde(default)]
    pub attached_message_id: Option<String>,
    #[serde(default)]
    pub attached_media_id: Option<String>,
    #[serde(default)]
    pub ratio: Option<String>,
    #[serde(default)]
    pub count: Option<u8>,
    #[serde(default)]
    pub long_edge: Option<u32>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub idempotency_key: Option<String>,
    /// 仅当用户主动点击「以生图模式发送」时设为 true，否则由意图检测自动判定。
    #[serde(default)]
    pub force_image: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCandidate {
    pub message_id: String,
    pub media_id: String,
    pub kind: String,
    pub index: u32,
    pub batch_no: u32,
    pub label: String,
    pub file_path: Option<String>,
    pub status: String,
    pub file_missing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatImagePlan {
    pub is_edit: bool,
    pub prompt: String,
    pub ratio: String,
    pub count: u8,
    pub long_edge: u32,
    pub source_images: Vec<String>,
    pub source_label: Option<String>,
    pub source_message_id: Option<String>,
    pub source_media_id: Option<String>,
    pub edit_instruction: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatImageDecision {
    NotHandled,
    Execute(ChatImagePlan),
    Clarify {
        reason: String,
        candidates: Vec<MediaCandidate>,
        file_missing: bool,
    },
}

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub(crate) struct ResolvedMediaTarget {
    pub message_id: String,
    pub media_id: String,
    pub kind: String,
    pub index: u32,
    pub batch_no: u32,
    pub label: String,
    pub file_path: String,
    pub ratio: String,
    pub source_image_path: Option<String>,
    pub prompt: String,
}

#[derive(Debug, Clone)]
pub(crate) enum TargetLookup {
    Found(ResolvedMediaTarget),
    Missing,
    Ambiguous {
        reason: String,
        candidates: Vec<MediaCandidate>,
        file_missing: bool,
    },
}

pub(crate) fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(crate) fn new_msg_id(prefix: &str) -> String {
    format!(
        "{prefix}-{}",
        &uuid::Uuid::new_v4().simple().to_string()[..12]
    )
}

// ── 意图识别与普通问答保护 ──────────────────────────────────────────────────

pub(crate) fn looks_like_video_domain(text: &str) -> bool {
    let lower = text.to_lowercase();
    let video_phrases = [
        "做成视频",
        "生成视频",
        "转成视频",
        "变成视频",
        "做视频",
        "做个视频",
        "5秒视频",
        "5 秒视频",
        "10秒视频",
        "10 秒视频",
        "秒视频",
        "秒短视频",
        "短视频",
        "动态视频",
        "分镜视频",
        "i2v",
        "图生视频",
        "视频，镜头",
        "镜头推进",
        "镜头慢慢推进",
        "镜头拉远",
        "镜头再慢",
        "运镜",
        "让它动起来",
        "动起来",
    ];
    if video_phrases.iter().any(|k| lower.contains(k)) {
        return true;
    }
    // 例如「把这张做成 8 秒视频」「再生成一版 10 秒视频」
    lower.contains("视频")
        && [
            "做成",
            "生成",
            "转成",
            "变成",
            "重做",
            "修改",
            "慢一点",
            "快一点",
            "镜头",
        ]
        .iter()
        .any(|k| lower.contains(k))
}

fn looks_like_non_image_domain(text: &str) -> bool {
    if looks_like_video_domain(text) {
        return true;
    }
    let lower = text.to_lowercase();
    let has_other_media = [
        "写一章小说",
        "续写小说",
        "写小说",
        "开一本",
        "写一本",
        "新小说",
        "这一章",
        "下一章",
        "本章",
        "去ai味",
        "去 ai 味",
        "剧情走向",
        "后续走向",
        "主角对白",
        "对白",
        "台词",
        "漫剧剧本",
        "漫剧分镜",
        "转成剧本",
        "改成剧本",
        "拆剧本",
        "写一首歌",
        "生成音乐",
        "写首歌",
        "作曲",
        "拆书",
        "大纲",
        "分镜脚本",
        "剪辑视频",
    ]
    .iter()
    .any(|k| lower.contains(k));
    has_other_media
}

/// 严格保护普通提问、概念解释与图片视觉分析，不因当前会话有图而误提交改图任务。
pub(crate) fn looks_like_pure_question_or_discussion(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() {
        return false;
    }
    let lower = t.to_lowercase();

    // 明确的纯视觉问答
    let visual_qa = [
        "这张图里有什么",
        "图里有什么",
        "描述一下这张图",
        "分析这张图",
        "帮我看看这张图",
        "图上写的什么",
        "识别图里的字",
        "图里写了什么",
        "这张图是什么",
        "这是什么图",
    ];
    let has_edit_verb = [
        "改", "换", "加", "去", "删", "重绘", "生成", "画", "做", "变", "调", "修", "扩", "放大",
        "缩小",
    ]
    .iter()
    .any(|k| t.contains(k));
    if visual_qa.iter().any(|k| t.contains(k)) && !has_edit_verb {
        return true;
    }

    // 概念科普、普通提问、讨论型句子（「暖色是什么」「冷暖色有什么区别」「为什么雨天显冷」）
    let qa_markers = [
        "是什么",
        "是什么意思",
        "有什么区别",
        "区别是什么",
        "为什么",
        "怎么回事",
        "原理",
        "概念",
        "定义",
        "介绍一下",
        "解释一下",
        "科普",
        "帮我解释",
        "帮我分析",
        "分析一下",
        "怎么理解",
        "有哪些",
        "推荐几个",
        "总结一下",
        "写一段文案",
        "写一篇",
        "怎么写",
        "怎么起标题",
        "你好",
        "谢谢",
        "早上好",
        "晚上好",
    ];
    if qa_markers.iter().any(|k| lower.contains(k)) {
        // 除非明确点名了「把招牌改成…」「画两张…」这类直接执行指令
        let explicit_exec = [
            "把招牌",
            "把背景",
            "把文字",
            "改成",
            "换成",
            "画一张",
            "画两张",
            "画三张",
            "画四张",
            "生成一张",
            "生成两张",
            "做成",
            "转成",
        ]
        .iter()
        .any(|k| t.contains(k));
        if !explicit_exec {
            return true;
        }
    }

    // 以问号结尾且没有明确改图/生图动词
    if (t.ends_with('?') || t.ends_with('？')) && !has_edit_verb {
        return true;
    }
    false
}

/// 是否明确指向「原来的 / 最初的 / 第一轮的」旧批次图
pub(crate) fn wants_original_batch(text: &str) -> bool {
    [
        "原来的",
        "最初的",
        "最初那",
        "原第",
        "原图第",
        "原图",
        "第一次",
        "第一轮",
        "第1轮",
        "最初",
    ]
    .iter()
    .any(|k| text.contains(k))
}

/// 从自然语言中解析引用的序号（1-based）：
/// - `Some(n)` 表示明确指了第 n 张（如「第二张」「第2张」「图2」「#2」）；
/// - `Some(0)` 表示「上一张 / 这张 / 刚才那张 / 最新那张 / 当前这张」；
/// - `None` 表示未提及序数引用。
pub fn parse_ordinal_reference(text: &str) -> Option<usize> {
    let lower = text.to_lowercase();
    let pairs: &[(&[&str], usize)] = &[
        (
            &[
                "第一张",
                "第1张",
                "图一",
                "图1",
                "第一幅",
                "第1幅",
                "#1",
                "原第1张",
                "原第一张",
            ],
            1,
        ),
        (
            &[
                "第二张",
                "第2张",
                "图二",
                "图2",
                "第二幅",
                "第2幅",
                "#2",
                "原第2张",
                "原第二张",
            ],
            2,
        ),
        (
            &[
                "第三张",
                "第3张",
                "图三",
                "图3",
                "第三幅",
                "第3幅",
                "#3",
                "原第3张",
                "原第三张",
            ],
            3,
        ),
        (
            &[
                "第四张",
                "第4张",
                "图四",
                "图4",
                "第四幅",
                "第4幅",
                "#4",
                "原第4张",
                "原第四张",
            ],
            4,
        ),
    ];
    for (keys, idx) in pairs {
        if keys.iter().any(|k| lower.contains(k)) {
            return Some(*idx);
        }
    }
    let latest_keys = [
        "上一张",
        "刚才那张",
        "最新那张",
        "最后那张",
        "刚才的图",
        "当前这张",
        "当前这幅",
        "把这张",
        "用这张",
        "改这张",
        "在这张",
        "把这幅",
        "用这幅",
        "这张图",
    ];
    if latest_keys.iter().any(|k| lower.contains(k)) {
        return Some(0);
    }
    None
}

/// 识别简短追改句式：「再暖一点」「暖一点」「文字小一点」「背景再暗些」「灯光更暖」「去掉左下角文字」等。
pub fn looks_like_short_followup_edit(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty()
        || t.chars().count() > 64
        || looks_like_non_image_domain(t)
        || looks_like_pure_question_or_discussion(t)
        || looks_like_direct_image_draw(t)
    {
        return false;
    }

    // 1. 强程度/微调尾缀或前缀：「再…一点」「更…一点」「…一点」「…一些」「…些」
    let delta_suffixes = ["一点", "一些", "些", "一点儿", "一点点"];
    let visual_attrs = [
        "暖", "冷", "亮", "暗", "黑", "白", "红", "蓝", "绿", "黄", "粉", "紫", "灰", "大", "小",
        "粗", "细", "清晰", "柔和", "锐利", "饱和", "鲜艳", "淡", "深", "浅", "复古", "现代",
        "简约", "极简", "通透", "梦幻", "温暖", "明亮", "昏暗", "高级", "干净", "居中", "靠上",
        "靠下", "靠左", "靠右", "清楚", "突出", "自然", "细腻", "真实",
    ];
    if delta_suffixes.iter().any(|s| t.contains(s)) && visual_attrs.iter().any(|a| t.contains(a)) {
        return true;
    }

    // 2. 明确指向画面局部元素的简短修改指令
    let visual_targets = [
        "背景",
        "招牌",
        "文字",
        "字体",
        "标题",
        "颜色",
        "色调",
        "灯光",
        "光线",
        "光影",
        "氛围",
        "天空",
        "人物",
        "构图",
        "边框",
        "滤镜",
        "细节",
        "水印",
        "阴影",
        "高光",
        "色彩",
        "曝光",
        "对比度",
        "清晰度",
        "风格",
        "画面",
        "雨",
        "雪",
        "雾",
        "夜景",
    ];
    let edit_actions = [
        "改", "换", "调", "加", "去", "删", "保留", "放大", "缩小", "变", "更", "再", "移", "提亮",
        "压暗", "增", "减", "重绘", "微调", "优化", "修", "变成", "换成",
    ];
    if visual_targets.iter().any(|k| t.contains(k)) && edit_actions.iter().any(|a| t.contains(a)) {
        return true;
    }

    // 3. 明确动词起手的单句改图（「把…改成…」「去掉…」「加上…」「换成…」「微调…」）
    let action_prefixes = [
        "把", "去掉", "删除", "加上", "添加", "换成", "改成", "微调", "调暖", "调冷", "调亮",
        "调暗", "提亮", "压暗",
    ];
    if action_prefixes.iter().any(|p| t.starts_with(p)) && t.chars().count() <= 40 {
        return true;
    }

    false
}

fn parse_requested_count(text: &str, default_count: u8) -> u8 {
    let lower = text.to_lowercase();
    let stripped = lower
        .replace("第一张", "")
        .replace("第1张", "")
        .replace("第二张", "")
        .replace("第2张", "")
        .replace("第三张", "")
        .replace("第3张", "")
        .replace("第四张", "")
        .replace("第4张", "");

    if ["四张", "4张", "4 张", "四幅", "4幅"]
        .iter()
        .any(|k| stripped.contains(k))
    {
        return 4;
    }
    if ["三张", "3张", "3 张", "三幅", "3幅"]
        .iter()
        .any(|k| stripped.contains(k))
    {
        return 3;
    }
    if ["两张", "二张", "2张", "2 张", "两幅", "2幅"]
        .iter()
        .any(|k| stripped.contains(k))
    {
        return 2;
    }
    if ["一张", "1张", "1 张", "一幅", "1幅"]
        .iter()
        .any(|k| stripped.contains(k))
    {
        return 1;
    }
    default_count.clamp(1, 4)
}

pub(crate) fn parse_requested_ratio(text: &str, fallback: Option<&str>) -> String {
    let lower = text.to_lowercase();
    if lower.contains("16:9")
        || text.contains("横屏")
        || text.contains("宽屏")
        || text.contains("横版")
    {
        return "16:9".to_owned();
    }
    if lower.contains("9:16") {
        return "9:16".to_owned();
    }
    if lower.contains("3:4")
        || text.contains("竖屏")
        || text.contains("竖版")
        || text.contains("小红书")
    {
        return "3:4".to_owned();
    }
    if lower.contains("2:3") {
        return "2:3".to_owned();
    }
    if lower.contains("3:2") {
        return "3:2".to_owned();
    }
    if lower.contains("1:1") || text.contains("方图") || text.contains("头像") {
        return "1:1".to_owned();
    }
    if let Some(f) = fallback {
        if matches!(f, "1:1" | "16:9" | "3:2" | "3:4" | "2:3" | "9:16") {
            return f.to_owned();
        }
    }
    if text.contains("海报") || text.contains("封面") || text.contains("立绘") {
        "3:4".to_owned()
    } else {
        "1:1".to_owned()
    }
}

pub(crate) fn looks_like_direct_image_draw(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() || looks_like_non_image_domain(t) || looks_like_pure_question_or_discussion(t) {
        return false;
    }
    let draw_verbs = [
        "画一张",
        "画两张",
        "画三张",
        "画四张",
        "画1张",
        "画2张",
        "画3张",
        "画4张",
        "画一幅",
        "画两幅",
        "画个",
        "帮我画",
        "给我画",
        "请画",
        "绘制一张",
        "绘制两张",
        "生成一张",
        "生成两张",
        "生成三张",
        "生成四张",
        "生成1张",
        "生成2张",
        "生成3张",
        "生成4张",
        "生图",
        "出两张",
        "出一张",
        "出图",
        "来两张",
        "来一张",
        "做一张海报",
        "做两张海报",
        "画海报",
        "生成海报",
        "生成图片",
        "生成配图",
        "画配图",
        "生成封面图",
        "画封面",
    ];
    if draw_verbs.iter().any(|k| t.contains(k)) {
        return true;
    }
    let starts_draw = t.starts_with("画")
        || t.starts_with("请画")
        || t.starts_with("帮我画")
        || t.starts_with("生成");
    let mentions_img = [
        "海报", "插画", "图片", "配图", "封面", "壁纸", "头像", "照片", "贴图", "立绘",
    ]
    .iter()
    .any(|k| t.contains(k));
    starts_draw && mentions_img
}

// ── 会话内媒体索引、候选收集与跨会话隔离 ───────────────────────────────────

pub(crate) fn next_batch_no(thread: &DialogueThread, kind: &str) -> u32 {
    let max_recorded = thread
        .messages
        .iter()
        .flat_map(|m| m.media.iter())
        .filter(|it| it.kind == kind)
        .map(|it| it.batch_no)
        .max()
        .unwrap_or(0);
    let msg_batches = thread
        .messages
        .iter()
        .filter(|m| m.media.iter().any(|it| it.kind == kind))
        .count() as u32;
    max_recorded.max(msg_batches) + 1
}

pub(crate) fn format_media_label(
    msg: &DialogueMessage,
    item: &DialogueMediaItem,
    batch_no: u32,
) -> String {
    let same_kind_count = msg.media.iter().filter(|m| m.kind == item.kind).count();
    if item.kind == "video" {
        if batch_no > 0 {
            format!("视频 v{batch_no}")
        } else {
            format!("视频 #{}", item.index)
        }
    } else if same_kind_count > 1 {
        if batch_no > 0 {
            format!("第 {batch_no} 轮 · 第 {} 张", item.index)
        } else {
            format!("第 {} 张", item.index)
        }
    } else if item.source_image_path.is_some() {
        if batch_no > 0 {
            format!("改图 v{batch_no}")
        } else {
            "改图结果".to_owned()
        }
    } else if batch_no > 0 {
        format!("第 {batch_no} 轮 · 第 {} 张", item.index)
    } else {
        format!("第 {} 张", item.index)
    }
}

fn effective_batch_no(thread: &DialogueThread, msg_id: &str, item: &DialogueMediaItem) -> u32 {
    if item.batch_no > 0 {
        return item.batch_no;
    }
    let mut seq = 0u32;
    for m in &thread.messages {
        if m.media.iter().any(|it| it.kind == item.kind) {
            seq += 1;
            if m.id == msg_id {
                return seq;
            }
        }
    }
    1
}

fn file_exists_non_empty(path: &str, check_disk: bool) -> bool {
    if path.trim().is_empty() {
        return false;
    }
    if !check_disk {
        return true;
    }
    Path::new(path).is_file()
}

pub(crate) fn collect_thread_candidates(
    thread: &DialogueThread,
    kind: &str,
    check_disk: bool,
) -> Vec<MediaCandidate> {
    let mut out = Vec::new();
    let mut batch_seq = 0u32;
    for msg in &thread.messages {
        let items: Vec<&DialogueMediaItem> =
            msg.media.iter().filter(|it| it.kind == kind).collect();
        if items.is_empty() {
            continue;
        }
        batch_seq += 1;
        for item in items {
            let bno = if item.batch_no > 0 {
                item.batch_no
            } else {
                batch_seq
            };
            let missing = item.status == "done"
                && item
                    .file_path
                    .as_deref()
                    .map(|p| !file_exists_non_empty(p, check_disk))
                    .unwrap_or(true);
            out.push(MediaCandidate {
                message_id: msg.id.clone(),
                media_id: item.id.clone(),
                kind: item.kind.clone(),
                index: item.index,
                batch_no: bno,
                label: format_media_label(msg, item, bno),
                file_path: item.file_path.clone(),
                status: item.status.clone(),
                file_missing: missing || item.file_missing,
            });
        }
    }
    out
}

pub(crate) fn lookup_media_in_thread(
    thread: &DialogueThread,
    message_id: &str,
    media_id: &str,
    check_disk: bool,
) -> Result<ResolvedMediaTarget, String> {
    let Some(msg) = thread.messages.iter().find(|m| m.id == message_id) else {
        return Err("MEDIA_NOT_FOUND::当前会话中找不到对应的消息记录。".to_owned());
    };
    let Some(item) = msg.media.iter().find(|it| it.id == media_id) else {
        return Err("MEDIA_NOT_FOUND::当前会话中找不到对应的媒体项。".to_owned());
    };
    if item.status != "done" {
        return Err(format!(
            "当前目标（{}）状态为「{}」，尚未完成，请等待完成后再修改。",
            format_media_label(msg, item, effective_batch_no(thread, &msg.id, item)),
            item.status
        ));
    }
    let path = item.file_path.clone().unwrap_or_default();
    if path.is_empty() || item.file_missing || !file_exists_non_empty(&path, check_disk) {
        return Err(format!(
            "FILE_MISSING::所选媒体文件已失效或已被移除（{}），请点选其他可用版本或重新上传。",
            format_media_label(msg, item, effective_batch_no(thread, &msg.id, item))
        ));
    }
    let bno = effective_batch_no(thread, &msg.id, item);
    Ok(ResolvedMediaTarget {
        message_id: msg.id.clone(),
        media_id: item.id.clone(),
        kind: item.kind.clone(),
        index: item.index,
        batch_no: bno,
        label: format_media_label(msg, item, bno),
        file_path: path,
        ratio: item.ratio.clone(),
        source_image_path: item.source_image_path.clone(),
        prompt: item.prompt.clone(),
    })
}

/// 服务端校验外传 `attached_images` 路径的合法性与会话隔离边界：
/// - 必须位于受控媒体白名单内且真实存在；
/// - 允许：本会话内的媒体/附件、用户主动上传目录（`<root>/assets/uploads/`）、以及非其他对话独享的合法资产；
/// - 严禁跨会话引用仅属于其他对话生成的媒体文件（返回 `CROSS_THREAD_DENIED`）。
pub(crate) fn validate_attached_images_for_thread(
    root: &Path,
    all_threads: &[DialogueThread],
    thread: &DialogueThread,
    attached_images: &[String],
) -> Result<(), String> {
    if attached_images.is_empty() {
        return Ok(());
    }

    let canon = |p: &str| -> String {
        std::fs::canonicalize(p)
            .unwrap_or_else(|_| PathBuf::from(p))
            .to_string_lossy()
            .to_ascii_lowercase()
    };

    let mut own_paths: HashSet<String> = HashSet::new();
    for msg in &thread.messages {
        for att in &msg.attached_images {
            own_paths.insert(canon(att));
        }
        for it in &msg.media {
            if let Some(ref fp) = it.file_path {
                own_paths.insert(canon(fp));
            }
            if let Some(ref sp) = it.source_image_path {
                own_paths.insert(canon(sp));
            }
        }
    }

    let mut other_thread_exclusive: HashSet<String> = HashSet::new();
    for other in all_threads {
        if other.id == thread.id {
            continue;
        }
        for msg in &other.messages {
            for it in &msg.media {
                if let Some(ref fp) = it.file_path {
                    let c = canon(fp);
                    if !own_paths.contains(&c) {
                        other_thread_exclusive.insert(c);
                    }
                }
            }
        }
    }

    let uploads_root = std::fs::canonicalize(root.join("assets").join("uploads"))
        .ok()
        .map(|p| p.to_string_lossy().to_ascii_lowercase());

    for raw in attached_images {
        let p = Path::new(raw);
        if !p.is_file() {
            return Err(format!(
                "FILE_MISSING::引用的图片文件不存在或已被移除：{raw}"
            ));
        }
        if crate::http_bridge::is_safe_asset_path(root, p).is_none() {
            return Err(format!(
                "FORBIDDEN_MEDIA_PATH::引用路径不在云章受控媒体范围内：{raw}"
            ));
        }
        let c = canon(raw);
        let in_uploads = uploads_root
            .as_deref()
            .map(|u| c.starts_with(u))
            .unwrap_or(false);
        if !own_paths.contains(&c) && !in_uploads && other_thread_exclusive.contains(&c) {
            return Err(
                "CROSS_THREAD_DENIED::不能跨会话引用其他对话中的图片，请在当前对话重新选择或上传参考图。"
                    .to_owned(),
            );
        }
    }
    Ok(())
}

/// 解析本会话中的图片目标（被对话改图与对话图生视频共同复用）：
/// 1. 文本明确点名序数（含「原来的第二张」回溯原始批次、多批次同名歧义检测）；
/// 2. 文本说「上一张 / 这张」→ 优先 `thread.active_edit_target`，其次唯一最近图片，多候选未选定时返回 `Ambiguous`；
/// 3. 短句追改 → 优先 `thread.active_edit_target`，否则仅当最近一批只有 1 张已完成图时沿用，首次生成多张未选定时返回 `Ambiguous`。
pub(crate) fn resolve_image_target_in_thread(
    thread: &DialogueThread,
    text: &str,
    ordinal: Option<usize>,
    check_disk: bool,
) -> TargetLookup {
    let orig_requested = wants_original_batch(text);

    // 1. 明确 1-based 序数（第一张 ~ 第四张 / #1 ~ #4）
    if let Some(ord) = ordinal.filter(|&o| o >= 1) {
        // 按消息顺序收集所有包含图片的批次
        let mut batches: Vec<(&DialogueMessage, u32, Vec<&DialogueMediaItem>)> = Vec::new();
        let mut seq = 0u32;
        for msg in &thread.messages {
            let imgs: Vec<&DialogueMediaItem> =
                msg.media.iter().filter(|it| it.kind == "image").collect();
            if !imgs.is_empty() {
                seq += 1;
                let bno = imgs
                    .first()
                    .map(|it| if it.batch_no > 0 { it.batch_no } else { seq })
                    .unwrap_or(seq);
                batches.push((msg, bno, imgs));
            }
        }
        if batches.is_empty() {
            return TargetLookup::Ambiguous {
                reason: "当前对话里还没有已生成的图片；请先让我画图，或点击左下角上传/拖入参考图。"
                    .to_owned(),
                candidates: Vec::new(),
                file_missing: false,
            };
        }

        // 找出包含 index == ord（或位置 == ord）的所有批次
        let matching: Vec<(&DialogueMessage, u32, &DialogueMediaItem)> = batches
            .iter()
            .filter_map(|(msg, bno, imgs)| {
                let found = imgs
                    .iter()
                    .find(|it| it.index as usize == ord)
                    .or_else(|| imgs.get(ord.saturating_sub(1)))
                    .copied()?;
                Some((*msg, *bno, found))
            })
            .collect();

        if matching.is_empty() {
            let latest_len = batches.last().map(|(_, _, imgs)| imgs.len()).unwrap_or(0);
            let candidates = collect_thread_candidates(thread, "image", check_disk);
            return TargetLookup::Ambiguous {
                reason: format!(
                    "当前对话最近一组只有 {latest_len} 张图片，找不到第 {ord} 张；请直接点击你想修改的图片，或说「改第 1 张{}」。",
                    if latest_len >= 2 { " / 第 2 张" } else { "" }
                ),
                candidates,
                file_missing: false,
            };
        }

        let chosen = if orig_requested {
            // 「原来的第二张 / 最初的第 1 张」→ 明确指向最早出现该序号的原始批次
            matching.first().copied()
        } else if matching.len() == 1 {
            matching.first().copied()
        } else {
            // 多个批次都有第 ord 张（例如先后画了两批双图，或者画过双图又改过单图）：
            // 如果最新批次本身就包含 >= 2 张图且含 ord，按就近语境取最新批次；
            // 如果最新批次是单图改图而此前有多批多图都有 ord，存在真正歧义 → 让用户选！
            let latest_batch = batches.last().unwrap();
            let multi_batches_with_ord: Vec<_> = matching
                .iter()
                .filter(|(m, _, _)| m.media.iter().filter(|x| x.kind == "image").count() > 1)
                .copied()
                .collect();

            if latest_batch.2.len() >= ord && latest_batch.2.len() > 1 {
                matching.last().copied()
            } else if ord > 1 && multi_batches_with_ord.len() == 1 {
                multi_batches_with_ord.first().copied()
            } else if ord == 1 && latest_batch.2.len() == 1 && batches.len() == 1 {
                matching.last().copied()
            } else if multi_batches_with_ord.len() > 1 {
                let cands: Vec<MediaCandidate> = multi_batches_with_ord
                    .iter()
                    .map(|(m, bno, it)| {
                        let miss = it.status == "done"
                            && it
                                .file_path
                                .as_deref()
                                .map(|p| !file_exists_non_empty(p, check_disk))
                                .unwrap_or(true);
                        MediaCandidate {
                            message_id: m.id.clone(),
                            media_id: it.id.clone(),
                            kind: it.kind.clone(),
                            index: it.index,
                            batch_no: *bno,
                            label: format_media_label(m, it, *bno),
                            file_path: it.file_path.clone(),
                            status: it.status.clone(),
                            file_missing: miss || it.file_missing,
                        }
                    })
                    .collect();
                return TargetLookup::Ambiguous {
                    reason: format!(
                        "当前对话里有多组都包含第 {ord} 张图，请点选你想基于哪一轮的第 {ord} 张继续修改："
                    ),
                    candidates: cands,
                    file_missing: false,
                };
            } else {
                matching.last().copied()
            }
        };

        let (msg, bno, target) = chosen.unwrap();
        if target.status != "done" {
            return TargetLookup::Ambiguous {
                reason: format!(
                    "第 {ord} 张图片当前状态为「{}」，暂不能作为改图底图，请等待完成或点选其他已完成的图片。",
                    target.status
                ),
                candidates: collect_thread_candidates(thread, "image", check_disk),
                file_missing: false,
            };
        }
        let fp = target.file_path.clone().unwrap_or_default();
        if fp.is_empty() || target.file_missing || !file_exists_non_empty(&fp, check_disk) {
            return TargetLookup::Ambiguous {
                reason: format!(
                    "第 {ord} 张图片文件已失效或被移除，请选择其他可用版本或重新上传参考图。"
                ),
                candidates: collect_thread_candidates(thread, "image", check_disk)
                    .into_iter()
                    .filter(|c| !c.file_missing && c.status == "done")
                    .collect(),
                file_missing: true,
            };
        }
        let label = if batches.len() == 1 && !orig_requested {
            format!("第 {ord} 张")
        } else {
            format_media_label(msg, target, bno)
        };
        return TargetLookup::Found(ResolvedMediaTarget {
            message_id: msg.id.clone(),
            media_id: target.id.clone(),
            kind: target.kind.clone(),
            index: target.index,
            batch_no: bno,
            label,
            file_path: fp,
            ratio: target.ratio.clone(),
            source_image_path: target.source_image_path.clone(),
            prompt: target.prompt.clone(),
        });
    }

    // 2. 「上一张 / 这张」或隐式短句追改 → 优先检查 thread.active_edit_target
    if let Some(ref active) = thread.active_edit_target {
        if active.kind == "image" {
            match lookup_media_in_thread(thread, &active.message_id, &active.media_id, check_disk) {
                Ok(found) => return TargetLookup::Found(found),
                Err(err) => {
                    let is_missing = err.starts_with("FILE_MISSING::");
                    let clean = err
                        .split_once("::")
                        .map(|(_, m)| m.to_owned())
                        .unwrap_or(err);
                    return TargetLookup::Ambiguous {
                        reason: clean,
                        candidates: collect_thread_candidates(thread, "image", check_disk)
                            .into_iter()
                            .filter(|c| !c.file_missing && c.status == "done")
                            .collect(),
                        file_missing: is_missing,
                    };
                }
            }
        }
    }

    // 3. 尚未设置 active_edit_target：检查最近一组图片消息
    let latest_msg = thread
        .messages
        .iter()
        .rev()
        .find(|m| m.media.iter().any(|it| it.kind == "image"));
    let Some(msg) = latest_msg else {
        return TargetLookup::Missing;
    };
    let imgs: Vec<&DialogueMediaItem> = msg.media.iter().filter(|it| it.kind == "image").collect();
    if imgs.len() > 1 {
        // 首次生成了多张图且用户尚未选定哪一张 → 不瞎猜，明确让用户选图！
        let bno = effective_batch_no(thread, &msg.id, imgs[0]);
        let cands: Vec<MediaCandidate> = imgs
            .iter()
            .map(|it| {
                let miss = it.status == "done"
                    && it
                        .file_path
                        .as_deref()
                        .map(|p| !file_exists_non_empty(p, check_disk))
                        .unwrap_or(true);
                MediaCandidate {
                    message_id: msg.id.clone(),
                    media_id: it.id.clone(),
                    kind: it.kind.clone(),
                    index: it.index,
                    batch_no: bno,
                    label: format_media_label(msg, it, bno),
                    file_path: it.file_path.clone(),
                    status: it.status.clone(),
                    file_missing: miss || it.file_missing,
                }
            })
            .collect();
        return TargetLookup::Ambiguous {
            reason: format!(
                "刚生成了 {} 张图片，还没确定你要修改哪一张。请点选下方候选图，或直接说「用第 1 张 / 用第 2 张」。",
                imgs.len()
            ),
            candidates: cands,
            file_missing: false,
        };
    }

    // 最近一批只有 1 张图（单图生成或单图改图）
    let only = imgs[0];
    let bno = effective_batch_no(thread, &msg.id, only);
    if only.status != "done" {
        return TargetLookup::Ambiguous {
            reason: format!(
                "上一张图片仍在{}，请稍候完成后再继续修改。",
                if only.status == "running" {
                    "生成中"
                } else {
                    "排队中"
                }
            ),
            candidates: Vec::new(),
            file_missing: false,
        };
    }
    let fp = only.file_path.clone().unwrap_or_default();
    if fp.is_empty() || only.file_missing || !file_exists_non_empty(&fp, check_disk) {
        return TargetLookup::Ambiguous {
            reason: "当前图片文件已失效或被移除，请点选其他可用版本或重新上传参考图。".to_owned(),
            candidates: collect_thread_candidates(thread, "image", check_disk)
                .into_iter()
                .filter(|c| !c.file_missing && c.status == "done")
                .collect(),
            file_missing: true,
        };
    }
    TargetLookup::Found(ResolvedMediaTarget {
        message_id: msg.id.clone(),
        media_id: only.id.clone(),
        kind: only.kind.clone(),
        index: only.index,
        batch_no: bno,
        label: format_media_label(msg, only, bno),
        file_path: fp,
        ratio: only.ratio.clone(),
        source_image_path: only.source_image_path.clone(),
        prompt: only.prompt.clone(),
    })
}

/// 决定这条对话消息是否应进入生图/改图闭环（纯函数核心，支持磁盘检查开关以便单元测试）。
pub fn decide_chat_image_request(
    text: &str,
    attached_images: &[String],
    attached_label: Option<&str>,
    attached_message_id: Option<&str>,
    attached_media_id: Option<&str>,
    ratio_override: Option<&str>,
    count_override: Option<u8>,
    long_edge_override: Option<u32>,
    force_image: bool,
    thread: &DialogueThread,
    check_disk: bool,
) -> ChatImageDecision {
    let trimmed = text.trim();
    if trimmed.is_empty() && attached_images.is_empty() {
        return ChatImageDecision::NotHandled;
    }
    if !force_image && looks_like_non_image_domain(trimmed) {
        return ChatImageDecision::NotHandled;
    }
    if !force_image && looks_like_pure_question_or_discussion(trimmed) {
        return ChatImageDecision::NotHandled;
    }

    let long_edge = long_edge_override.unwrap_or(1024).clamp(512, 2048);
    let ordinal = parse_ordinal_reference(trimmed);

    // 1. 显式点名序数（如「用原来的第二张，文字小一点」「改第一张」）优先于隐式/冲突的附带选图
    if let Some(ord) = ordinal.filter(|&o| o >= 1) {
        let has_edit_intent = force_image
            || !attached_images.is_empty()
            || looks_like_short_followup_edit(trimmed)
            || [
                "改",
                "换",
                "加",
                "去",
                "删",
                "保留",
                "调",
                "修",
                "重绘",
                "把",
                "用第",
                "用原",
                "回到第",
                "选第",
                "基于",
                "生成",
                "做",
                "变",
                "微调",
                "暖",
                "冷",
                "亮",
                "暗",
                "大一点",
                "小一点",
            ]
            .iter()
            .any(|k| trimmed.contains(k));
        if has_edit_intent {
            match resolve_image_target_in_thread(thread, trimmed, Some(ord), check_disk) {
                TargetLookup::Found(target) => {
                    let count = parse_requested_count(trimmed, count_override.unwrap_or(1));
                    let ratio = parse_requested_ratio(
                        trimmed,
                        ratio_override.or(Some(target.ratio.as_str())),
                    );
                    return ChatImageDecision::Execute(ChatImagePlan {
                        is_edit: true,
                        prompt: trimmed.to_owned(),
                        ratio,
                        count,
                        long_edge,
                        source_images: vec![target.file_path],
                        source_label: Some(target.label),
                        source_message_id: Some(target.message_id),
                        source_media_id: Some(target.media_id),
                        edit_instruction: Some(trimmed.to_owned()),
                    });
                }
                TargetLookup::Ambiguous {
                    reason,
                    candidates,
                    file_missing,
                } => {
                    return ChatImageDecision::Clarify {
                        reason,
                        candidates,
                        file_missing,
                    };
                }
                TargetLookup::Missing => {}
            }
        }
    }

    // 2. 显式附带参考图（用户点选气泡「继续修改」或上传/拖入图片）
    if !attached_images.is_empty() {
        let count = parse_requested_count(trimmed, count_override.unwrap_or(1));
        let ratio = parse_requested_ratio(trimmed, ratio_override);
        let prompt = if trimmed.is_empty() {
            "保持原图主体与构图，优化画面清晰度与细节质感".to_owned()
        } else {
            trimmed.to_owned()
        };
        return ChatImageDecision::Execute(ChatImagePlan {
            is_edit: true,
            prompt: prompt.clone(),
            ratio,
            count,
            long_edge,
            source_images: attached_images.to_vec(),
            source_label: attached_label
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .or_else(|| Some(format!("引用参考图 ({} 张)", attached_images.len()))),
            source_message_id: attached_message_id.map(str::to_owned),
            source_media_id: attached_media_id.map(str::to_owned),
            edit_instruction: Some(prompt),
        });
    }

    // 3. 「上一张 / 这张」显式代指
    if ordinal == Some(0) {
        let has_edit_intent = force_image
            || looks_like_short_followup_edit(trimmed)
            || [
                "改",
                "换",
                "加",
                "去",
                "删",
                "保留",
                "调",
                "修",
                "重绘",
                "把",
                "用这",
                "基于",
                "生成",
                "做",
                "变",
                "微调",
                "暖",
                "冷",
                "亮",
                "暗",
                "大一点",
                "小一点",
            ]
            .iter()
            .any(|k| trimmed.contains(k));
        if has_edit_intent {
            match resolve_image_target_in_thread(thread, trimmed, Some(0), check_disk) {
                TargetLookup::Found(target) => {
                    let count = parse_requested_count(trimmed, count_override.unwrap_or(1));
                    let ratio = parse_requested_ratio(
                        trimmed,
                        ratio_override.or(Some(target.ratio.as_str())),
                    );
                    return ChatImageDecision::Execute(ChatImagePlan {
                        is_edit: true,
                        prompt: trimmed.to_owned(),
                        ratio,
                        count,
                        long_edge,
                        source_images: vec![target.file_path],
                        source_label: Some(target.label),
                        source_message_id: Some(target.message_id),
                        source_media_id: Some(target.media_id),
                        edit_instruction: Some(trimmed.to_owned()),
                    });
                }
                TargetLookup::Ambiguous {
                    reason,
                    candidates,
                    file_missing,
                } => {
                    return ChatImageDecision::Clarify {
                        reason,
                        candidates,
                        file_missing,
                    };
                }
                TargetLookup::Missing => {
                    return ChatImageDecision::Clarify {
                        reason: "当前对话里还没有已生成的图片；请先让我画图，或拖入参考图。"
                            .to_owned(),
                        candidates: Vec::new(),
                        file_missing: false,
                    };
                }
            }
        }
    }

    // 4. 简短连续追改（「再暖一点」「文字小一点」「背景再暗些」）
    if looks_like_short_followup_edit(trimmed) {
        // 如果当前编辑目标是视频且句子在谈镜头/节奏，留给视频处理，不抢占
        if thread
            .active_edit_target
            .as_ref()
            .is_some_and(|t| t.kind == "video")
            && [
                "镜头",
                "节奏",
                "慢一点",
                "快一点",
                "推近",
                "拉远",
                "动效",
                "运镜",
            ]
            .iter()
            .any(|k| trimmed.contains(k))
        {
            return ChatImageDecision::NotHandled;
        }
        match resolve_image_target_in_thread(thread, trimmed, None, check_disk) {
            TargetLookup::Found(target) => {
                let count = parse_requested_count(trimmed, count_override.unwrap_or(1));
                let ratio =
                    parse_requested_ratio(trimmed, ratio_override.or(Some(target.ratio.as_str())));
                return ChatImageDecision::Execute(ChatImagePlan {
                    is_edit: true,
                    prompt: trimmed.to_owned(),
                    ratio,
                    count,
                    long_edge,
                    source_images: vec![target.file_path],
                    source_label: Some(target.label),
                    source_message_id: Some(target.message_id),
                    source_media_id: Some(target.media_id),
                    edit_instruction: Some(trimmed.to_owned()),
                });
            }
            TargetLookup::Ambiguous {
                reason,
                candidates,
                file_missing,
            } => {
                return ChatImageDecision::Clarify {
                    reason,
                    candidates,
                    file_missing,
                };
            }
            TargetLookup::Missing => {
                // 会话里根本没有图，退回普通对话
                return ChatImageDecision::NotHandled;
            }
        }
    }

    // 5. 直接文生图（「画两张雨天书店的海报」）
    if force_image || looks_like_direct_image_draw(trimmed) {
        let count = parse_requested_count(trimmed, count_override.unwrap_or(1));
        let ratio = parse_requested_ratio(trimmed, ratio_override);
        return ChatImageDecision::Execute(ChatImagePlan {
            is_edit: false,
            prompt: trimmed.to_owned(),
            ratio,
            count,
            long_edge,
            source_images: Vec::new(),
            source_label: None,
            source_message_id: None,
            source_media_id: None,
            edit_instruction: None,
        });
    }

    ChatImageDecision::NotHandled
}

// ── 切换/清除当前会话的编辑目标 ─────────────────────────────────────────────

pub fn set_active_edit_target(
    root: &Path,
    thread_id: &str,
    message_id: Option<&str>,
    media_id: Option<&str>,
) -> Result<Value, String> {
    let now = now_secs();
    let (active_out, threads) = update_dialogue_store(root, |store| {
        let Some(thread) = store.threads.iter_mut().find(|t| t.id == thread_id) else {
            return Err(format!("THREAD_NOT_FOUND::找不到会话：{thread_id}"));
        };

        let (Some(mid), Some(media_id)) = (
            message_id.map(str::trim).filter(|s| !s.is_empty()),
            media_id.map(str::trim).filter(|s| !s.is_empty()),
        ) else {
            // 清除当前引用，并推进 target_revision 防止后台晚到结果把已清除的目标写回
            thread.target_revision = thread.target_revision.saturating_add(1);
            thread.active_edit_target = None;
            thread.updated_at = now;
            return Ok((None, store.threads.clone()));
        };

        // 严格校验该媒体属于当前 thread_id（拒绝跨会话篡改）
        let resolved = lookup_media_in_thread(thread, mid, media_id, true).map_err(|e| {
            if e.starts_with("MEDIA_NOT_FOUND::") {
                "CROSS_THREAD_DENIED::所选图片/视频不属于当前会话，无法设为本会话编辑目标。"
                    .to_owned()
            } else {
                e
            }
        })?;

        thread.target_revision = thread.target_revision.saturating_add(1);
        let next = DialogueEditTarget {
            message_id: resolved.message_id,
            media_id: resolved.media_id,
            kind: resolved.kind,
            index: resolved.index,
            label: resolved.label,
            file_path: Some(resolved.file_path),
            revision: thread.target_revision,
            updated_at: now,
        };
        thread.active_edit_target = Some(next.clone());
        thread.updated_at = now;
        Ok((Some(next), store.threads.clone()))
    })?;

    Ok(json!({
        "threadId": thread_id,
        "activeEditTarget": active_out,
        "threads": threads,
    }))
}

// ── 对话原生生图/改图提交入口 ───────────────────────────────────────────────

#[inline(never)]
fn claim_or_dedupe_image_idempotency(
    root: &Path,
    all_threads: &[crate::saios_store::DialogueThread],
    thread: &crate::saios_store::DialogueThread,
    thread_id: &str,
    idem: &str,
) -> Result<Option<Value>, String> {
    // 若会话内已有同 key 消息（兼容旧会话），直接幂等返回
    if let Some(existing_msg) = thread
        .messages
        .iter()
        .find(|m| m.role == "assistant" && m.idempotency_key.as_deref() == Some(idem))
    {
        return Ok(Some(json!({
            "handled": true,
            "deduped": true,
            "threadId": thread_id,
            "messageId": existing_msg.id,
            "jobIds": existing_msg.media.iter().map(|it| it.id.clone()).collect::<Vec<_>>(),
            "threads": all_threads,
        })));
    }

    match claim_media_idempotency(root, thread_id, idem, "image")? {
        IdempotencyClaim::Claimed => Ok(None),
        IdempotencyClaim::AlreadySubmitted(entry) => {
            let latest = crate::saios_store::dialogue_list(root).threads;
            Ok(Some(json!({
                "handled": true,
                "deduped": true,
                "threadId": thread_id,
                "messageId": entry.message_id,
                "jobIds": entry.job_ids,
                "threads": latest,
            })))
        }
        IdempotencyClaim::InFlight(_) => {
            // 并发到达：短等首请求写盘，拿到同一个权威回执
            let waited =
                wait_for_inflight_idempotency(root, thread_id, idem, Duration::from_millis(1500));
            let latest = crate::saios_store::dialogue_list(root).threads;
            Ok(Some(json!({
                "handled": true,
                "deduped": true,
                "inFlight": waited.as_ref().map(|e| e.status == "claiming").unwrap_or(true),
                "threadId": thread_id,
                "messageId": waited.as_ref().and_then(|e| e.message_id.clone()),
                "jobIds": waited.map(|e| e.job_ids).unwrap_or_default(),
                "threads": latest,
            })))
        }
        IdempotencyClaim::ReconcileNeeded(entry) => {
            // 上次提交中途进程崩溃：先从 dialogues.json 对账，绝不盲目重复扣费
            let latest = crate::saios_store::dialogue_list(root).threads;
            if let Some(msg) = latest
                .iter()
                .find(|t| t.id == thread_id)
                .and_then(|t| {
                    t.messages.iter().find(|m| {
                        m.role == "assistant" && m.idempotency_key.as_deref() == Some(idem)
                    })
                })
            {
                let jids: Vec<String> = msg.media.iter().map(|it| it.id.clone()).collect();
                let _ = finish_media_idempotency_submitted(
                    root,
                    thread_id,
                    idem,
                    &msg.id,
                    &jids,
                    &[],
                );
                return Ok(Some(json!({
                    "handled": true,
                    "deduped": true,
                    "reconciled": true,
                    "threadId": thread_id,
                    "messageId": msg.id,
                    "jobIds": jids,
                    "threads": latest,
                })));
            }
            Ok(Some(json!({
                "handled": true,
                "reconcilePending": true,
                "deduped": true,
                "threadId": thread_id,
                "message": format!(
                    "检测到上次请求（{}）在提交中途发生中断，后端已拦截自动重发以防重复扣费。请刷新会话核对结果，如需重新生成请修改描述或重新发起。",
                    entry.idempotency_key
                ),
                "threads": latest,
            })))
        }
    }
}

#[inline(never)]
#[allow(clippy::too_many_arguments)]
fn persist_chat_image_submission(
    root: &Path,
    thread: &crate::saios_store::DialogueThread,
    args: &ChatImageSubmitArgs,
    plan: &ChatImagePlan,
    batch_ids: Vec<String>,
    routed_bot_id: Option<String>,
    handoff_from_bot_id: Option<String>,
    idem_clean: Option<String>,
) -> Result<Value, String> {
    let now = now_secs();
    let batch_no = next_batch_no(thread, "image");
    let initiated_rev = thread.target_revision;

    let user_msg = DialogueMessage {
        id: new_msg_id("msg-u"),
        role: "user".to_owned(),
        content: args.content.trim().to_owned(),
        created_at: now,
        idempotency_key: idem_clean.clone(),
        attached_images: plan.source_images.clone(),
        ..Default::default()
    };

    let media_items: Vec<DialogueMediaItem> = batch_ids
        .iter()
        .enumerate()
        .map(|(i, job_id)| DialogueMediaItem {
            id: job_id.clone(),
            index: (i + 1) as u32,
            kind: "image".to_owned(),
            status: "pending".to_owned(),
            file_path: None,
            prompt: plan.prompt.clone(),
            ratio: plan.ratio.clone(),
            long_edge: plan.long_edge,
            source_image_path: plan.source_images.first().cloned(),
            source_label: plan.source_label.clone(),
            source_message_id: plan.source_message_id.clone(),
            source_media_id: plan.source_media_id.clone(),
            edit_instruction: plan.edit_instruction.clone(),
            batch_no,
            initiated_target_revision: initiated_rev,
            mime_type: Some("image/png".to_owned()),
            ..Default::default()
        })
        .collect();

    let reply_text = if plan.is_edit {
        format!(
            "已引用{}发起改图（{} · {} 张），原图已保留，改图完成后会直接展示在这里。",
            plan.source_label.as_deref().unwrap_or("所选图片"),
            plan.ratio,
            media_items.len()
        )
    } else {
        format!(
            "正在为你生成 {} 张图片（{} · 长边 {}px），完成后直接展示在这里，可随时点选或说「改第 1/2 张」。",
            media_items.len(),
            plan.ratio,
            plan.long_edge
        )
    };

    let assistant_msg_id = new_msg_id("msg-a");
    let assistant_msg = DialogueMessage {
        id: assistant_msg_id.clone(),
        role: "assistant".to_owned(),
        content: reply_text,
        model: "image-worker".to_owned(),
        bot_id: routed_bot_id.clone(),
        handoff_from_bot_id,
        created_at: now,
        intent: Some(
            if plan.is_edit {
                "chat_image_edit"
            } else {
                "chat_image_gen"
            }
            .to_owned(),
        ),
        delivery_status: Some("running".to_owned()),
        idempotency_key: idem_clean.clone(),
        media: media_items,
        ..Default::default()
    };

    // 先把已提交的 job_ids 记入权威幂等账本，再落 dialogues.json（即便后者受阻也不会重复下单）
    if let Some(ref idem) = idem_clean {
        let _ = finish_media_idempotency_submitted(
            root,
            &args.thread_id,
            idem,
            &assistant_msg_id,
            &batch_ids,
            &[],
        );
    }

    let updated_threads = update_dialogue_store(root, |store| {
        let Some(t) = store.threads.iter_mut().find(|t| t.id == args.thread_id) else {
            return Err(format!("THREAD_NOT_FOUND::找不到会话：{}", args.thread_id));
        };
        if t.title == "新对话" || t.title.contains("默认工作会话") {
            let short: String = args.content.trim().chars().take(22).collect();
            if !short.is_empty() {
                t.title = short;
            }
        }
        // 如果是全新生成多张图（非改图），不强行锁定某一张，等用户选定
        if !plan.is_edit && batch_ids.len() > 1 {
            t.active_edit_target = None;
        }
        t.routed_bot_id = routed_bot_id;
        t.messages.push(user_msg);
        t.messages.push(assistant_msg);
        t.updated_at = now;
        Ok(store.threads.clone())
    })?;

    Ok(json!({
        "handled": true,
        "threadId": args.thread_id,
        "messageId": assistant_msg_id,
        "jobIds": batch_ids,
        "isEdit": plan.is_edit,
        "sourceLabel": plan.source_label,
        "sourceMessageId": plan.source_message_id,
        "sourceMediaId": plan.source_media_id,
        "threads": updated_threads,
    }))
}

pub fn try_submit_chat_image(app: &AppState, args: ChatImageSubmitArgs) -> Result<Value, String> {
    let root = app.data.root();

    // 先同步一次会话内未落定的图片，确保刚完成不久的图片立刻可被引用
    let _ = sync_dialogue_media(app, Some(&args.thread_id));

    let all_threads = crate::saios_store::dialogue_list(root).threads;
    let thread = all_threads
        .iter()
        .find(|t| t.id == args.thread_id)
        .ok_or_else(|| format!("THREAD_NOT_FOUND::找不到会话：{}", args.thread_id))?
        .clone();

    // 校验显式附带图片的会话隔离与文件存在性
    if !args.attached_images.is_empty() {
        if let Err(err) =
            validate_attached_images_for_thread(root, &all_threads, &thread, &args.attached_images)
        {
            if err.starts_with("FILE_MISSING::") {
                let clean = err.trim_start_matches("FILE_MISSING::").to_owned();
                let candidates = collect_thread_candidates(&thread, "image", true)
                    .into_iter()
                    .filter(|c| !c.file_missing && c.status == "done")
                    .collect::<Vec<_>>();
                return Ok(json!({
                    "handled": true,
                    "needsClarification": true,
                    "fileMissing": true,
                    "message": clean,
                    "candidates": candidates,
                    "threads": all_threads,
                }));
            }
            return Err(err);
        }
    }

    let mut plan = match decide_chat_image_request(
        &args.content,
        &args.attached_images,
        args.attached_label.as_deref(),
        args.attached_message_id.as_deref(),
        args.attached_media_id.as_deref(),
        args.ratio.as_deref(),
        args.count,
        args.long_edge,
        args.force_image,
        &thread,
        true,
    ) {
        ChatImageDecision::NotHandled => return Ok(json!({ "handled": false })),
        ChatImageDecision::Clarify {
            reason,
            candidates,
            file_missing,
        } => {
            return Ok(json!({
                "handled": true,
                "needsClarification": true,
                "fileMissing": file_missing,
                "message": reason,
                "candidates": candidates,
                "threads": all_threads,
            }));
        }
        ChatImageDecision::Execute(p) => p,
    };

    let previous_bot_id = thread.routed_bot_id.clone().or_else(|| {
        thread
            .agent_id
            .as_deref()
            .filter(|id| *id != "auto")
            .map(str::to_owned)
    });
    let selected_bot = crate::saios_store::agent_bot_select_for_workflow(
        root,
        &args.content,
        thread.agent_id.as_deref(),
        "image",
    )?;
    let handoff_from_bot_id = selected_bot.as_ref().and_then(|bot| {
        crate::saios_store::agent_bot_prompt_mentions_bot(&args.content, bot)
            .then(|| previous_bot_id.clone())
            .flatten()
            .filter(|previous| previous != &bot.id)
    });
    let routed_bot_id = selected_bot.as_ref().map(|bot| bot.id.clone());
    if let Some(bot) = selected_bot.as_ref() {
        plan.prompt =
            crate::saios_store::agent_bot_apply_media_guidance(bot, "image", &plan.prompt);
    }

    // 再次确认目标源图文件都存在
    for src in &plan.source_images {
        if !Path::new(src).is_file() {
            return Ok(json!({
                "handled": true,
                "needsClarification": true,
                "fileMissing": true,
                "message": format!("引用的原图文件不存在或已被移除：{src}"),
                "candidates": collect_thread_candidates(&thread, "image", true)
                    .into_iter()
                    .filter(|c| !c.file_missing && c.status == "done")
                    .collect::<Vec<_>>(),
                "threads": all_threads,
            }));
        }
    }

    // 权威写前幂等占位（防并发双发、网络回执丢失、进程重启重复扣费）
    let idem_clean = args
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    if let Some(ref idem) = idem_clean {
        if let Some(early) =
            claim_or_dedupe_image_idempotency(root, &all_threads, &thread, &args.thread_id, idem)?
        {
            return Ok(early);
        }
    }

    let batch = match submit_job_of(
        app,
        SubmitPayload {
            prompt: plan.prompt.clone(),
            ratio: plan.ratio.clone(),
            long_edge: plan.long_edge,
            count: plan.count,
            source_image: plan.source_images.first().cloned(),
            source_images: if plan.source_images.is_empty() {
                None
            } else {
                Some(plan.source_images.clone())
            },
            mask_image: None,
            negative_prompt: None,
            provider_id: args.provider_id.clone(),
        },
    ) {
        Ok(b) => b,
        Err(err) => {
            if let Some(ref idem) = idem_clean {
                finish_media_idempotency_failed(root, &args.thread_id, idem, &err);
            }
            return Err(err);
        }
    };

    if batch.ids.is_empty() {
        let reasons: Vec<String> = batch
            .items
            .iter()
            .filter_map(|it| it.error.clone())
            .collect();
        let err = if reasons.is_empty() {
            batch.message
        } else {
            reasons.join("；")
        };
        if let Some(ref idem) = idem_clean {
            finish_media_idempotency_failed(root, &args.thread_id, idem, &err);
        }
        return Err(err);
    }

    persist_chat_image_submission(
        root,
        &thread,
        &args,
        &plan,
        batch.ids,
        routed_bot_id,
        handoff_from_bot_id,
        idem_clean,
    )
}

fn map_job_status(raw: &str) -> &'static str {
    match raw {
        "排队中" | "等待中" => "pending",
        "运行中" | "生成中" => "running",
        "完成" | "已完成" => "done",
        "已取消" => "cancelled",
        _ => "failed",
    }
}

/// 将内存队列与持久化 `jobs-ledger.json` 的最新生图结果同步回 `dialogues.json`：
/// - 实时更新图片状态与落盘路径；
/// - 核对已完成媒体文件是否仍在磁盘（不在则标记 `fileMissing: true`）；
/// - 仅当 `initiated_target_revision == thread.target_revision` 且单图结果刚完成时，自动推进 `active_edit_target`
///   （防止后台晚到结果覆盖用户已经主动切换的目标）。
pub fn sync_dialogue_media_with_jobs(
    root: &Path,
    thread_id: Option<&str>,
    jobs: &[JobView],
) -> Result<Value, String> {
    let by_id: HashMap<&str, &JobView> = jobs.iter().map(|j| (j.id.as_str(), j)).collect();
    let mut changed = false;
    let mut pending_count: usize = 0;
    let now = now_secs();

    let threads = update_dialogue_store(root, |store| {
        for thread in &mut store.threads {
            if let Some(tid) = thread_id {
                if thread.id != tid {
                    continue;
                }
            }
            let current_rev = thread.target_revision;
            let mut auto_target_candidate: Option<DialogueEditTarget> = None;

            for msg in &mut thread.messages {
                if msg.media.is_empty() {
                    continue;
                }
                let image_count_in_msg = msg.media.iter().filter(|it| it.kind == "image").count();
                let mut msg_has_pending = false;
                let mut msg_has_done = false;
                let mut msg_all_failed = true;
                for item in &mut msg.media {
                    if item.kind == "image" {
                        let prev_status = item.status.clone();
                        if let Some(job) = by_id.get(item.id.as_str()) {
                            let next_status = map_job_status(&job.status);
                            if item.status != next_status {
                                item.status = next_status.to_owned();
                                changed = true;
                            }
                            if next_status == "done" {
                                if let Some(ref rp) = job.result_path {
                                    if item.file_path.as_deref() != Some(rp.as_str()) {
                                        item.file_path = Some(rp.clone());
                                        changed = true;
                                    }
                                }
                                if item.error.is_some() {
                                    item.error = None;
                                    changed = true;
                                }
                                if item.file_missing {
                                    item.file_missing = false;
                                    changed = true;
                                }
                                // 单图改图或单图生成刚完成，且用户未中途切换编辑目标 → 自动推进当前编辑目标
                                if prev_status != "done"
                                    && image_count_in_msg == 1
                                    && item.initiated_target_revision == current_rev
                                    && item.file_path.is_some()
                                {
                                    let label = if item.source_image_path.is_some() {
                                        if item.batch_no > 0 {
                                            format!("改图 v{}", item.batch_no)
                                        } else {
                                            "最新改图".to_owned()
                                        }
                                    } else if item.batch_no > 0 {
                                        format!("第 {} 轮 · 第 {} 张", item.batch_no, item.index)
                                    } else {
                                        format!("第 {} 张", item.index)
                                    };
                                    auto_target_candidate = Some(DialogueEditTarget {
                                        message_id: msg.id.clone(),
                                        media_id: item.id.clone(),
                                        kind: "image".to_owned(),
                                        index: item.index,
                                        label,
                                        file_path: item.file_path.clone(),
                                        revision: current_rev,
                                        updated_at: now,
                                    });
                                }
                            } else if next_status == "failed" || next_status == "cancelled" {
                                let msg_text = job.message.as_deref().unwrap_or("").trim();
                                if !msg_text.is_empty() && item.error.as_deref() != Some(msg_text) {
                                    item.error = Some(msg_text.to_owned());
                                    changed = true;
                                }
                                if next_status == "cancelled"
                                    && item.cancel_state.as_deref() != Some("cancelled")
                                {
                                    item.cancel_state = Some("cancelled".to_owned());
                                    changed = true;
                                }
                            }
                        }
                    }

                    // 对已完成的媒体核对文件是否存在（磁盘被删除时如实标红，前端不展示坏图/坏播放器）
                    if item.status == "done" {
                        if let Some(ref fp) = item.file_path {
                            let exists = Path::new(fp).is_file();
                            // 仅在文件真实存在过或处于受控路径时更新；单元测试里虚拟路径不误删
                            if !exists && fp.starts_with(root.to_string_lossy().as_ref()) {
                                if !item.file_missing {
                                    item.file_missing = true;
                                    changed = true;
                                }
                            } else if exists && item.file_missing {
                                item.file_missing = false;
                                changed = true;
                            }
                        }
                    }

                    if matches!(
                        item.status.as_str(),
                        "pending" | "running" | "reconcile_pending"
                    ) {
                        msg_has_pending = true;
                        pending_count += 1;
                    }
                    if item.status == "done" && item.file_path.is_some() && !item.file_missing {
                        msg_has_done = true;
                        msg_all_failed = false;
                    } else if matches!(
                        item.status.as_str(),
                        "pending" | "running" | "reconcile_pending"
                    ) {
                        msg_all_failed = false;
                    }
                }
                let next_delivery = if msg_has_pending {
                    "running"
                } else if msg_has_done {
                    "artifact_saved"
                } else if msg_all_failed {
                    "failed"
                } else {
                    "completed"
                };
                if msg.delivery_status.as_deref() != Some(next_delivery) {
                    msg.delivery_status = Some(next_delivery.to_owned());
                    changed = true;
                }
            }

            if let Some(next_target) = auto_target_candidate {
                if thread.target_revision == next_target.revision {
                    thread.active_edit_target = Some(next_target);
                    changed = true;
                }
            }
        }
        Ok(store.threads.clone())
    })?;

    Ok(json!({
        "changed": changed,
        "pendingCount": pending_count,
        "threads": threads,
    }))
}

pub fn sync_dialogue_media(app: &AppState, thread_id: Option<&str>) -> Result<Value, String> {
    let jobs = poll_all_jobs_for_sync(app);
    let img_sync = sync_dialogue_media_with_jobs(app.data.root(), thread_id, &jobs)?;
    // 同时推进本会话（或全部会话）挂起的视频任务（Batch 2）
    let vid_sync = crate::dialogue_video::sync_dialogue_videos(app.data.root(), thread_id)?;
    let changed = img_sync["changed"].as_bool().unwrap_or(false)
        || vid_sync["changed"].as_bool().unwrap_or(false);
    let pending_count = img_sync["pendingCount"].as_u64().unwrap_or(0)
        + vid_sync["pendingCount"].as_u64().unwrap_or(0);
    let threads = if vid_sync["threads"].is_array() {
        vid_sync["threads"].clone()
    } else {
        img_sync["threads"].clone()
    };
    Ok(json!({
        "changed": changed,
        "pendingCount": pending_count,
        "threads": threads,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::saios_store::dialogue_list;

    fn sample_thread_with_two_images(p1: &str, p2: &str) -> DialogueThread {
        DialogueThread {
            id: "dlg-test-1".to_owned(),
            title: "雨天书店".to_owned(),
            model: "test".to_owned(),
            skill_id: None,
            agent_id: None,
            routed_bot_id: None,
            handoff_parent_run_id: None,
            handoff_from_bot_id: None,
            handoff_depth: 0,
            project_id: None,
            work_key: None,
            active_edit_target: None,
            active_novel_target: None,
            target_revision: 0,
            updated_at: 100,
            messages: vec![DialogueMessage {
                id: "msg-a-1".to_owned(),
                role: "assistant".to_owned(),
                content: "已生成 2 张图".to_owned(),
                media: vec![
                    DialogueMediaItem {
                        id: "job-1".to_owned(),
                        index: 1,
                        kind: "image".to_owned(),
                        status: "done".to_owned(),
                        file_path: Some(p1.to_owned()),
                        prompt: "雨天书店海报".to_owned(),
                        ratio: "3:4".to_owned(),
                        long_edge: 1024,
                        batch_no: 1,
                        ..Default::default()
                    },
                    DialogueMediaItem {
                        id: "job-2".to_owned(),
                        index: 2,
                        kind: "image".to_owned(),
                        status: "done".to_owned(),
                        file_path: Some(p2.to_owned()),
                        prompt: "雨天书店海报".to_owned(),
                        ratio: "3:4".to_owned(),
                        long_edge: 1024,
                        batch_no: 1,
                        ..Default::default()
                    },
                ],
                ..Default::default()
            }],
        }
    }

    #[test]
    fn parses_draw_two_posters_without_project() {
        let empty = DialogueThread {
            id: "dlg-empty".to_owned(),
            title: "新对话".to_owned(),
            ..Default::default()
        };
        let dec = decide_chat_image_request(
            "画两张雨天书店的海报",
            &[],
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            &empty,
            false,
        );
        let ChatImageDecision::Execute(plan) = dec else {
            panic!("expected Execute, got {dec:?}");
        };
        assert!(!plan.is_edit);
        assert_eq!(plan.count, 2);
        assert_eq!(plan.ratio, "3:4");
        assert!(plan.source_images.is_empty());
    }

    #[test]
    fn resolves_second_image_ordinal_and_keeps_count_one() {
        let thread = sample_thread_with_two_images("/tmp/a.png", "/tmp/b.png");
        let dec = decide_chat_image_request(
            "用第二张，把招牌改成「旧书交换日」，其他地方保留",
            &[],
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            &thread,
            false,
        );
        let ChatImageDecision::Execute(plan) = dec else {
            panic!("expected Execute, got {dec:?}");
        };
        assert!(plan.is_edit);
        assert_eq!(plan.count, 1);
        assert_eq!(plan.ratio, "3:4");
        assert_eq!(plan.source_images, vec!["/tmp/b.png".to_owned()]);
        assert_eq!(plan.source_media_id.as_deref(), Some("job-2"));
    }

    #[test]
    fn short_followup_on_unselected_multi_images_asks_user_to_pick() {
        let thread = sample_thread_with_two_images("/tmp/a.png", "/tmp/b.png");
        let dec = decide_chat_image_request(
            "再暖一点",
            &[],
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            &thread,
            false,
        );
        match dec {
            ChatImageDecision::Clarify { candidates, .. } => {
                assert_eq!(
                    candidates.len(),
                    2,
                    "must present both posters to pick from"
                );
            }
            other => panic!("expected Clarify when multiple posters unselected, got {other:?}"),
        }
    }

    #[test]
    fn short_followup_uses_active_edit_target_and_original_ref_overrides() {
        let mut thread = sample_thread_with_two_images("/tmp/a.png", "/tmp/b.png");
        thread.messages.push(DialogueMessage {
            id: "msg-a-2".to_owned(),
            role: "assistant".to_owned(),
            content: "改图完成".to_owned(),
            media: vec![DialogueMediaItem {
                id: "job-edit-1".to_owned(),
                index: 1,
                kind: "image".to_owned(),
                status: "done".to_owned(),
                file_path: Some("/tmp/edit1.png".to_owned()),
                prompt: "把招牌改成旧书交换日".to_owned(),
                ratio: "3:4".to_owned(),
                long_edge: 1024,
                source_image_path: Some("/tmp/b.png".to_owned()),
                source_media_id: Some("job-2".to_owned()),
                batch_no: 2,
                ..Default::default()
            }],
            ..Default::default()
        });
        thread.active_edit_target = Some(DialogueEditTarget {
            message_id: "msg-a-2".to_owned(),
            media_id: "job-edit-1".to_owned(),
            kind: "image".to_owned(),
            index: 1,
            label: "改图 v2".to_owned(),
            file_path: Some("/tmp/edit1.png".to_owned()),
            revision: 1,
            updated_at: 200,
        });

        for phrase in ["再暖一点", "文字小一点", "背景再暗些"] {
            let dec = decide_chat_image_request(
                phrase,
                &[],
                None,
                None,
                None,
                None,
                None,
                None,
                false,
                &thread,
                false,
            );
            let ChatImageDecision::Execute(plan) = dec else {
                panic!("short followup '{phrase}' should execute, got {dec:?}");
            };
            assert_eq!(plan.source_images, vec!["/tmp/edit1.png".to_owned()]);
            assert_eq!(plan.source_media_id.as_deref(), Some("job-edit-1"));
        }

        // 明确说「用原来的第二张」回到原图 #2
        let back = decide_chat_image_request(
            "用原来的第二张，背景换成秋天",
            &[],
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            &thread,
            false,
        );
        let ChatImageDecision::Execute(back_plan) = back else {
            panic!("expected Execute for original #2, got {back:?}");
        };
        assert_eq!(back_plan.source_images, vec!["/tmp/b.png".to_owned()]);
        assert_eq!(back_plan.source_media_id.as_deref(), Some("job-2"));
    }

    #[test]
    fn does_not_hijack_normal_chat_visual_qa_or_video_even_with_active_target() {
        let mut thread = sample_thread_with_two_images("/tmp/a.png", "/tmp/b.png");
        thread.active_edit_target = Some(DialogueEditTarget {
            message_id: "msg-a-1".to_owned(),
            media_id: "job-2".to_owned(),
            kind: "image".to_owned(),
            index: 2,
            label: "第 2 张".to_owned(),
            file_path: Some("/tmp/b.png".to_owned()),
            revision: 1,
            updated_at: 100,
        });
        for text in [
            "你好，今天帮我梳理一下需求",
            "暖色是什么",
            "这张图里有什么",
            "分析这张图的构图",
            "把这张做成 5 秒视频，镜头慢慢推进",
            "帮我写一章小说，主题是雨夜书店",
        ] {
            let dec = decide_chat_image_request(
                text,
                &[],
                None,
                None,
                None,
                None,
                None,
                None,
                false,
                &thread,
                false,
            );
            assert_eq!(
                dec,
                ChatImageDecision::NotHandled,
                "should not hijack: {text}"
            );
        }
    }

    #[test]
    fn late_background_result_does_not_clobber_user_switched_target() {
        let root =
            std::env::temp_dir().join(format!("yz-dlg-late-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(root.join("assets")).unwrap();
        let p1 = root.join("assets").join("p1.png");
        let p_edit = root.join("assets").join("edit.png");
        std::fs::write(&p1, b"png1").unwrap();
        std::fs::write(&p_edit, b"png2").unwrap();

        update_dialogue_store(&root, |store| {
            store.threads = vec![DialogueThread {
                id: "dlg-late".to_owned(),
                title: "测试".to_owned(),
                target_revision: 2, // 用户在任务跑的过程中已手动切回了第 1 张（revision 推进到 2）
                active_edit_target: Some(DialogueEditTarget {
                    message_id: "msg-1".to_owned(),
                    media_id: "job-1".to_owned(),
                    kind: "image".to_owned(),
                    index: 1,
                    label: "第 1 张".to_owned(),
                    file_path: Some(p1.to_string_lossy().to_string()),
                    revision: 2,
                    updated_at: 200,
                }),
                messages: vec![
                    DialogueMessage {
                        id: "msg-1".to_owned(),
                        role: "assistant".to_owned(),
                        media: vec![DialogueMediaItem {
                            id: "job-1".to_owned(),
                            index: 1,
                            kind: "image".to_owned(),
                            status: "done".to_owned(),
                            file_path: Some(p1.to_string_lossy().to_string()),
                            batch_no: 1,
                            ..Default::default()
                        }],
                        ..Default::default()
                    },
                    DialogueMessage {
                        id: "msg-2".to_owned(),
                        role: "assistant".to_owned(),
                        media: vec![DialogueMediaItem {
                            id: "job-late".to_owned(),
                            index: 1,
                            kind: "image".to_owned(),
                            status: "running".to_owned(),
                            source_image_path: Some(p1.to_string_lossy().to_string()),
                            batch_no: 2,
                            initiated_target_revision: 1, // 发起时是旧 revision 1
                            ..Default::default()
                        }],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            }];
            Ok(())
        })
        .unwrap();

        let jobs = vec![JobView {
            id: "job-late".to_owned(),
            prompt: "暖一点".to_owned(),
            status: "完成".to_owned(),
            message: Some("完成".to_owned()),
            result_path: Some(p_edit.to_string_lossy().to_string()),
            created_at: "2026-11-23 19:00:00".to_owned(),
            ratio: "3:4".to_owned(),
            long_edge: 1024,
            count: 1,
            source_image: None,
        }];
        sync_dialogue_media_with_jobs(&root, Some("dlg-late"), &jobs).unwrap();

        let reloaded = dialogue_list(&root);
        let t = &reloaded.threads[0];
        assert_eq!(t.messages[1].media[0].status, "done");
        assert_eq!(
            t.active_edit_target.as_ref().map(|x| x.media_id.as_str()),
            Some("job-1"),
            "late result must NOT overwrite user-switched target"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn concurrent_idempotency_claim_allows_only_one_winner_and_recovers_crash() {
        let root = std::env::temp_dir().join(format!("yz-idem-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();

        let r1 = claim_media_idempotency(&root, "dlg-1", "req-same", "image").unwrap();
        assert!(matches!(r1, IdempotencyClaim::Claimed));

        // 并发到达的第二个同 key 请求必须被拦截为 InFlight
        let r2 = claim_media_idempotency(&root, "dlg-1", "req-same", "image").unwrap();
        assert!(matches!(r2, IdempotencyClaim::InFlight(_)));

        // 提交完成后，后续重试命中 AlreadySubmitted
        finish_media_idempotency_submitted(
            &root,
            "dlg-1",
            "req-same",
            "msg-a-1",
            &["job-1".to_owned()],
            &[],
        )
        .unwrap();
        let r3 = claim_media_idempotency(&root, "dlg-1", "req-same", "image").unwrap();
        assert!(matches!(r3, IdempotencyClaim::AlreadySubmitted(_)));

        // 模拟另一已死进程（伪造不存在的 PID）留下 claiming 残留 → 必须走 ReconcileNeeded，禁止盲目重下单
        let path = idempotency_ledger_path(&root);
        let mut ledger = load_idempotency_ledger(&path);
        ledger.entries.push(MediaIdempotencyEntry {
            scoped_key: scoped_idem_key("dlg-1", "req-crashed"),
            thread_id: "dlg-1".to_owned(),
            idempotency_key: "req-crashed".to_owned(),
            kind: "image".to_owned(),
            status: "claiming".to_owned(),
            pid: 4_294_967_290,
            created_at: now_secs(),
            updated_at: now_secs(),
            message_id: None,
            job_ids: Vec::new(),
            upstream_job_ids: Vec::new(),
            error: None,
        });
        save_idempotency_ledger(&path, &ledger).unwrap();
        let r4 = claim_media_idempotency(&root, "dlg-1", "req-crashed", "image").unwrap();
        assert!(matches!(r4, IdempotencyClaim::ReconcileNeeded(_)));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn cross_thread_attached_image_is_rejected_server_side() {
        let root = std::env::temp_dir().join(format!("yz-iso-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(root.join("assets")).unwrap();
        let other_img = root.join("assets").join("other-thread.png");
        std::fs::write(&other_img, b"png").unwrap();

        let t1 = DialogueThread {
            id: "dlg-1".to_owned(),
            title: "会话 A".to_owned(),
            ..Default::default()
        };
        let t2 = DialogueThread {
            id: "dlg-2".to_owned(),
            title: "会话 B".to_owned(),
            messages: vec![DialogueMessage {
                id: "msg-b".to_owned(),
                role: "assistant".to_owned(),
                media: vec![DialogueMediaItem {
                    id: "job-b".to_owned(),
                    index: 1,
                    kind: "image".to_owned(),
                    status: "done".to_owned(),
                    file_path: Some(other_img.to_string_lossy().to_string()),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            ..Default::default()
        };

        let err = validate_attached_images_for_thread(
            &root,
            &[t1.clone(), t2],
            &t1,
            &[other_img.to_string_lossy().to_string()],
        )
        .unwrap_err();
        assert!(err.contains("CROSS_THREAD_DENIED"), "{err}");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn running_job_status_from_worker_stays_pending_not_failed() {
        assert_eq!(map_job_status("排队中"), "pending");
        assert_eq!(map_job_status("运行中"), "running");
        assert_eq!(map_job_status("生成中"), "running");
        assert_eq!(map_job_status("完成"), "done");
        assert_eq!(map_job_status("已取消"), "cancelled");
        assert_eq!(map_job_status("失败"), "failed");
    }
}
