//! 云章 saiOS 全模块本地持久化与 AI 业务驱动层。
//!
//! 所有数据均以原子 JSON（`.tmp -> rename`）保存在 `<data_root>/saios/` 下，
//! AI 辅助功能统一走 `dsh_bridge::chat_complete_v2_blocking`（与模型中心 / DSH Magpie 同源）。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::dsh_bridge::{
    self, ChatMessageInput, chat_complete_v2_blocking, load_dsh_models_from_disk,
    load_skill_prompt_text, load_skill_prompt_text_in, read_json_or, read_json_valid, saios_dir,
    write_json_atomic,
};
use crate::local_prompts;

static STORE_MUTEX: OnceLock<Mutex<()>> = OnceLock::new();

pub(crate) fn store_mutex() -> &'static Mutex<()> {
    STORE_MUTEX.get_or_init(|| Mutex::new(()))
}

pub(crate) fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(crate) fn new_id(prefix: &str) -> String {
    let short: String = uuid::Uuid::new_v4()
        .simple()
        .to_string()
        .chars()
        .take(12)
        .collect();
    format!("{prefix}-{short}")
}

fn clean_filename(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric()
                || c == '-'
                || c == '_'
                || ('\u{4e00}'..='\u{9fff}').contains(&c)
            {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches('_')
        .to_owned()
}

// ── 1. 对话中枢（多轮持久化 + 模型切换 + DSH Skill + RAG） ───────────────

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DialogueEditTarget {
    pub message_id: String,
    pub media_id: String,
    /// "image" | "video"
    pub kind: String,
    pub index: u32,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    /// 单调递增版本号，用于防止后台晚到结果覆盖用户已主动切换的编辑目标
    pub revision: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DialogueMediaItem {
    /// 稳定 ID（对应任务队列 job_id 或本地视频任务 ID），轮询与重启后绝不跳变
    pub id: String,
    /// 本条消息内从 1 开始的稳定序号（#1, #2...），供「改第二张」确定性定位
    pub index: u32,
    /// "image" | "video"
    pub kind: String,
    /// "pending" | "running" | "done" | "failed" | "cancelled" | "reconcile_pending" | "download_failed"
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    pub prompt: String,
    pub ratio: String,
    pub long_edge: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_image_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_message_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_media_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edit_instruction: Option<String>,
    /// 本会话内的生成批次号（1-based），用于多轮出现多个「第 2 张」时精确区分
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub batch_no: u32,
    /// 发起任务时会话的 target_revision，后台结果晚到时若已落后则不覆盖用户新选的目标
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub initiated_target_revision: u64,
    /// 外部视频服务上游任务 ID（供重启后继续轮询、状态对账与断点重新下载）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream_job_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_secs: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime_type: Option<String>,
    /// 取消结果诚实状态："cancel_requested" | "unsupported" | "cancelled"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancel_state: Option<String>,
    /// 视频生成方式："i2v" | "i2v_redo" | "v2v"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generation_mode: Option<String>,
    /// 磁盘文件校验标记：已落定但文件已被删/失效时为 true，前端据此隐藏无效播放器并给恢复入口
    #[serde(default, skip_serializing_if = "is_false")]
    pub file_missing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

fn is_false(v: &bool) -> bool {
    !*v
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DialogueNovelTarget {
    pub book_id: String,
    pub book_title: String,
    pub chapter_id: String,
    pub chapter_title: String,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DialogueMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub reasoning: String,
    pub model: String,
    /// Actual specialist selected for this reply, if the conversation is Bot-bound.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    /// Previous Bot when this reply was explicitly handed to another Bot in the same thread.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handoff_from_bot_id: Option<String>,
    pub latency_ms: u64,
    pub total_tokens: u64,
    pub created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attached_images: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub media: Vec<DialogueMediaItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub novel_card: Option<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub citations: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending_approval: Option<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<Value>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DialogueThread {
    pub id: String,
    pub title: String,
    pub model: String,
    pub skill_id: Option<String>,
    /// `auto` enables profile-keyword routing; another value binds this thread to one Bot.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    /// Most recent actual Bot selected by the router, for a transparent UI trace.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub routed_bot_id: Option<String>,
    /// Parent run for an asynchronous Bot-to-Bot text handoff thread.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handoff_parent_run_id: Option<String>,
    /// Bot that explicitly sent this thread's task, if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handoff_from_bot_id: Option<String>,
    /// Bounded delegation depth. Current runtime supports one handoff hop.
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub handoff_depth: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub work_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_edit_target: Option<DialogueEditTarget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_novel_target: Option<DialogueNovelTarget>,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub target_revision: u64,
    pub updated_at: u64,
    pub messages: Vec<DialogueMessage>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DialogueStore {
    pub(crate) threads: Vec<DialogueThread>,
}

pub(crate) fn dialogue_path(root: &Path) -> PathBuf {
    saios_dir(root).join("dialogues.json")
}

fn default_model_name(root: &Path) -> String {
    crate::models::default_target(root)
        .map(|(_, _, m, _, _)| m)
        .or_else(|| load_dsh_models_from_disk().into_iter().next().map(|m| m.id))
        .unwrap_or_else(|| "auto/glm-5.3-flash".to_owned())
}

pub(crate) fn default_chat_model(root: &Path) -> String {
    default_model_name(root)
}

pub(crate) fn ensure_dialogue_store(root: &Path) -> DialogueStore {
    let path = dialogue_path(root);
    // Windows 上并发 ReplaceFileW 瞬间可能触发短暂共享违例；重试读取且绝不在文件已存在时盲目覆盖。
    for attempt in 0..4 {
        if let Some(store) = read_json_valid::<DialogueStore>(&path) {
            return store;
        }
        if !path.exists() {
            break;
        }
        if attempt < 3 {
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
    }
    let model = default_model_name(root);
    let now = now_secs();
    let store = DialogueStore {
        threads: vec![DialogueThread {
            id: new_id("dlg"),
            title: "新对话".to_owned(),
            model: model.clone(),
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
            updated_at: now,
            messages: vec![DialogueMessage {
                id: new_id("msg"),
                role: "assistant".to_owned(),
                content: "你好，我是云章。把想法直接说出来就行，我们一句一句往下接。".to_owned(),
                model,
                created_at: now,
                ..Default::default()
            }],
        }],
    };
    if !path.exists() {
        let _ = write_json_atomic(&path, &store);
    }
    store
}

pub(crate) fn read_dialogue_store(root: &Path) -> DialogueStore {
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let path = dialogue_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path).ok();
    ensure_dialogue_store(root)
}

pub fn dialogue_list(root: &Path) -> DialogueStoreSerialized {
    let store = read_dialogue_store(root);
    DialogueStoreSerialized {
        threads: store.threads,
    }
}

/// 原子更新会话表（供对话原生生图与媒体回填共用同一进程锁 + 文件锁）。
pub(crate) fn update_dialogue_store<R>(
    root: &Path,
    mutator: impl FnOnce(&mut DialogueStore) -> Result<R, String>,
) -> Result<R, String> {
    let _guard = store_mutex().lock();
    let path = dialogue_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_dialogue_store(root);
    let out = mutator(&mut store)?;
    write_json_atomic(&path, &store)?;
    Ok(out)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueStoreSerialized {
    pub threads: Vec<DialogueThread>,
}

pub fn dialogue_create(
    root: &Path,
    title: Option<&str>,
    model: Option<&str>,
) -> Result<Value, String> {
    dialogue_create_for_agent(root, title, model, None)
}

pub fn dialogue_create_for_agent(
    root: &Path,
    title: Option<&str>,
    model: Option<&str>,
    agent_id: Option<&str>,
) -> Result<Value, String> {
    let clean_agent_id = agent_id.map(str::trim).filter(|id| !id.is_empty());
    let profile = match clean_agent_id {
        Some("auto") => None,
        Some(id) => Some(
            agent_bot_profile(root, id)
                .filter(|profile| profile.enabled)
                .ok_or_else(|| format!("Bot「{id}」不存在或已停用"))?,
        ),
        None => None,
    };
    let _guard = store_mutex().lock();
    let path = dialogue_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_dialogue_store(root);
    let now = now_secs();
    let chosen_model = model
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .or_else(|| profile.as_ref().and_then(|profile| profile.model.clone()))
        .unwrap_or_else(|| default_model_name(root));
    let thread = DialogueThread {
        id: new_id("dlg"),
        title: title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("新对话")
            .to_owned(),
        model: chosen_model,
        skill_id: profile
            .as_ref()
            .and_then(|profile| profile.skill_id.clone()),
        agent_id: clean_agent_id.map(str::to_owned),
        routed_bot_id: profile.as_ref().map(|profile| profile.id.clone()),
        handoff_parent_run_id: None,
        handoff_from_bot_id: None,
        handoff_depth: 0,
        project_id: None,
        work_key: None,
        active_edit_target: None,
        active_novel_target: None,
        target_revision: 0,
        updated_at: now,
        messages: Vec::new(),
    };
    let created_id = thread.id.clone();
    store.threads.insert(0, thread);
    write_json_atomic(&path, &store)?;
    Ok(json!({ "createdId": created_id, "threads": store.threads }))
}

/// Create or reuse the single recipient thread for a parent run. The task payload itself is
/// intentionally not stored here; callers persist it as the recipient's user message so the
/// normal dialogue/run ledger remains the source of truth.
pub fn dialogue_create_bot_handoff_thread(
    root: &Path,
    target_bot_id: &str,
    parent_run_id: &str,
    source_bot_id: Option<&str>,
    task_title: &str,
) -> Result<Value, String> {
    let target_bot_id = target_bot_id.trim();
    let parent_run_id = parent_run_id.trim();
    if target_bot_id.is_empty() || parent_run_id.is_empty() {
        return Err("交接目标与父运行 ID 不能为空".to_owned());
    }
    if source_bot_id.is_some_and(|source| source == target_bot_id) {
        return Err("Bot 不能把任务交接给自己".to_owned());
    }
    let profile = agent_bot_profile(root, target_bot_id)
        .filter(|profile| profile.enabled)
        .ok_or_else(|| format!("Bot「{target_bot_id}」不存在或已停用"))?;
    if !bot_allows_workflow(&profile, "text") {
        return Err(format!("Bot「{}」未获准处理文本对话", profile.name));
    }
    let chosen_model = profile
        .model
        .clone()
        .unwrap_or_else(|| default_model_name(root));

    let path = dialogue_path(root);
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_dialogue_store(root);
    if let Some(existing) = store
        .threads
        .iter()
        .find(|thread| thread.handoff_parent_run_id.as_deref() == Some(parent_run_id))
    {
        if existing.agent_id.as_deref() != Some(target_bot_id) {
            return Err("该父运行已经把任务交给另一个 Bot；每个运行只允许一个交接目标".to_owned());
        }
        let already_started = existing
            .messages
            .iter()
            .any(|message| message.role == "user");
        return Ok(json!({
            "createdId": existing.id,
            "thread": existing,
            "threads": store.threads,
            "reused": true,
            "alreadyStarted": already_started,
        }));
    }

    let title_detail: String = task_title
        .trim()
        .replace('\n', " ")
        .replace('\r', " ")
        .chars()
        .take(24)
        .collect();
    let now = now_secs();
    let thread = DialogueThread {
        id: new_id("dlg"),
        title: if title_detail.is_empty() {
            format!("来自 {} 的协作", source_bot_id.unwrap_or("云章"))
        } else {
            format!("协作 · {title_detail}")
        },
        model: chosen_model,
        skill_id: profile.skill_id.clone(),
        agent_id: Some(target_bot_id.to_owned()),
        routed_bot_id: Some(target_bot_id.to_owned()),
        handoff_parent_run_id: Some(parent_run_id.to_owned()),
        handoff_from_bot_id: source_bot_id.map(str::to_owned),
        handoff_depth: 1,
        project_id: None,
        work_key: None,
        active_edit_target: None,
        active_novel_target: None,
        target_revision: 0,
        updated_at: now,
        messages: Vec::new(),
    };
    let created_id = thread.id.clone();
    store.threads.insert(0, thread.clone());
    write_json_atomic(&path, &store)?;
    Ok(json!({
        "createdId": created_id,
        "thread": thread,
        "threads": store.threads,
        "reused": false,
        "alreadyStarted": false,
    }))
}

pub fn dialogue_delete(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let path = dialogue_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_dialogue_store(root);
    store.threads.retain(|t| t.id != id);
    write_json_atomic(&path, &store)?;
    Ok(json!({ "threads": store.threads }))
}

pub fn dialogue_rename(root: &Path, id: &str, title: &str) -> Result<Value, String> {
    let clean = title.trim();
    if clean.is_empty() {
        return Err("会话标题不能为空".to_owned());
    }
    let _guard = store_mutex().lock();
    let path = dialogue_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_dialogue_store(root);
    let thread = store
        .threads
        .iter_mut()
        .find(|t| t.id == id)
        .ok_or_else(|| "对话线程不存在".to_owned())?;
    thread.title = clean.to_owned();
    thread.updated_at = now_secs();
    write_json_atomic(&path, &store)?;
    Ok(json!({ "threads": store.threads }))
}

pub fn dialogue_send(
    root: &Path,
    thread_id: &str,
    content: &str,
    model_override: Option<&str>,
    provider_id: Option<&str>,
    skill_id: Option<&str>,
    use_knowledge: bool,
) -> Result<Value, String> {
    let user_text = content.trim();
    if user_text.is_empty() {
        return Err("请输入消息内容".to_owned());
    }

    let path = dialogue_path(root);
    let (selected_model, effective_skill, history_msgs) = {
        let _guard = store_mutex().lock();
        let _file = crate::store_lock::FileLock::acquire(&path)?;
        let mut store = ensure_dialogue_store(root);
        let idx = store
            .threads
            .iter()
            .position(|t| t.id == thread_id)
            .ok_or_else(|| "对话线程不存在".to_owned())?;

        let now = now_secs();
        let selected_model = model_override
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| store.threads[idx].model.clone());

        // 技能三态（Q10 修复）：
        // - None            → 前端没动技能选择：沿用线程已挂技能（旧行为）。
        // - Some("")        → 用户明确选了「不挂载」：**清除**线程技能，而不是回落旧值。
        // - Some(非空)      → 挂载/切换到该技能。
        // 另有防呆：挂载的技能若不存在或已禁用，如实报错而不是静默当作没挂。
        let effective_skill = match skill_id {
            None => store.threads[idx].skill_id.clone(),
            Some(raw) => {
                let trimmed = raw.trim();
                let next = if trimmed.is_empty() {
                    None
                } else {
                    if load_skill_prompt_text_in(root, trimmed).is_none() {
                        return Err(format!("技能「{trimmed}」不存在或已禁用，无法挂载"));
                    }
                    Some(trimmed.to_owned())
                };
                store.threads[idx].skill_id = next.clone();
                next
            }
        };

        let existing_len = store.threads[idx].messages.len();
        let start = existing_len.saturating_sub(16);
        let history_msgs: Vec<ChatMessageInput> = store.threads[idx].messages[start..]
            .iter()
            .filter(|m| m.role == "user" || m.role == "assistant")
            .map(|m| ChatMessageInput {
                role: m.role.clone(),
                content: m.content.clone(),
            })
            .collect();

        let user_msg = DialogueMessage {
            id: new_id("msg"),
            role: "user".to_owned(),
            content: user_text.to_owned(),
            model: selected_model.clone(),
            created_at: now,
            ..Default::default()
        };

        // 落盘用户消息，确保即使模型调用失败用户消息也不丢失
        if store.threads[idx].messages.is_empty() || store.threads[idx].title == "新对话" {
            let auto_title: String = user_text.chars().take(24).collect();
            if !auto_title.is_empty() {
                store.threads[idx].title = auto_title;
            }
        }
        store.threads[idx].model = selected_model.clone();
        // skill_id 已在上面三态逻辑里同步写回线程（含清除），这里不再重复写。
        store.threads[idx].updated_at = now;
        store.threads[idx].messages.push(user_msg);
        write_json_atomic(&path, &store)?;
        (selected_model, effective_skill, history_msgs)
    };

    // 锁外组装 Skill / RAG 上下文并调用大模型
    let mut wire_messages: Vec<ChatMessageInput> = Vec::new();
    let mut sys_parts = vec![
        "你是云章 Studio（saiOS）内置的专业创作与研发智能助手。回答应清晰、结构化、直接解决问题。"
            .to_owned(),
    ];
    if let Some(ref sid) = effective_skill {
        if let Some(skill_text) = load_skill_prompt_text_in(root, sid) {
            sys_parts.push(format!("\n[激活技能规范: {sid}]\n{skill_text}"));
        }
    }
    if use_knowledge {
        let hits = search_knowledge_snippets(root, user_text, 3);
        if !hits.is_empty() {
            let joined = hits
                .into_iter()
                .map(|(title, snippet)| format!("《{title}》：{snippet}"))
                .collect::<Vec<_>>()
                .join("\n");
            sys_parts.push(format!("\n[本地知识库参考片段]\n{joined}"));
        }
    }
    wire_messages.push(ChatMessageInput {
        role: "system".to_owned(),
        content: sys_parts.join("\n"),
    });
    wire_messages.extend(history_msgs);
    wire_messages.push(ChatMessageInput {
        role: "user".to_owned(),
        content: user_text.to_owned(),
    });

    let reply = chat_complete_v2_blocking(
        root,
        &wire_messages,
        provider_id,
        Some(&selected_model),
        Some(4096),
        Some(0.7),
    )?;

    let ai_msg = DialogueMessage {
        id: new_id("msg"),
        role: "assistant".to_owned(),
        content: reply.content,
        reasoning: reply.reasoning,
        model: reply.model.clone(),
        latency_ms: reply.latency_ms,
        total_tokens: reply.total_tokens,
        created_at: now_secs(),
        delivery_status: Some("reply_only".to_owned()),
        ..Default::default()
    };
    let threads = {
        let _guard = store_mutex().lock();
        let _file = crate::store_lock::FileLock::acquire(&path)?;
        let mut updated_store: DialogueStore = read_json_or(&path);
        if let Some(t) = updated_store.threads.iter_mut().find(|t| t.id == thread_id) {
            t.model = selected_model;
            t.updated_at = now_secs();
            t.messages.push(ai_msg.clone());
        }
        write_json_atomic(&path, &updated_store)?;
        updated_store.threads
    };

    Ok(json!({
        "reply": ai_msg,
        "threads": threads,
        // 本轮实际生效的技能（Q10：让前端能同步「已清除/已挂载」状态）。
        "effectiveSkill": effective_skill,
    }))
}

// ── 2. 小说创作工作台（持久化 + DSH 去AI味续写） ───────────────────────

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelRevision {
    pub id: String,
    pub label: String,
    pub content: String,
    pub created_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelCharacterTimeSlice {
    pub id: String,
    pub chapter_title: String,
    pub time_label: String,
    pub state_change: String,
    pub knowledge_change: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelWorldRule {
    pub id: String,
    pub category: String,
    pub title: String,
    pub content: String,
    pub source_chapter: String,
    pub source_excerpt: String,
    pub confidence: String,
    pub canon_status: String,
    pub effective_from: String,
    pub version: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelCharacterState {
    pub id: String,
    pub name: String,
    pub role: String,
    pub desire: String,
    pub fear: String,
    pub belief: String,
    pub secret: String,
    pub current_state: String,
    pub knowledge_boundary: String,
    pub relationships: String,
    pub source_chapter: String,
    pub source_excerpt: String,
    pub confidence: String,
    pub canon_status: String,
    pub effective_from: String,
    pub version: u32,
    pub state_timeline: Vec<NovelCharacterTimeSlice>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelForeshadow {
    pub id: String,
    pub title: String,
    pub setup_chapter: String,
    pub status: String,
    pub note: String,
    pub source_chapter: String,
    pub source_excerpt: String,
    pub confidence: String,
    pub canon_status: String,
    pub effective_from: String,
    pub version: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelTimelineEvent {
    pub id: String,
    pub time_label: String,
    pub chapter_title: String,
    pub event: String,
    pub consequence: String,
    pub source_chapter: String,
    pub source_excerpt: String,
    pub confidence: String,
    pub canon_status: String,
    pub effective_from: String,
    pub version: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelChapter {
    pub id: String,
    pub title: String,
    pub outline: String,
    pub content: String,
    pub words: usize,
    pub updated_at: u64,
    pub volume: String,
    pub status: String,
    pub pov: String,
    pub summary: String,
    pub scene_beats: Vec<String>,
    pub revisions: Vec<NovelRevision>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelAiStats {
    pub total_tokens: u64,
    pub task_success: u32,
    pub task_failed: u32,
    pub last_model: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelModelRouting {
    pub creative_model: String,
    pub light_model: String,
    pub token_budget: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelCollabMember {
    pub id: String,
    pub name: String,
    pub role: String, // "owner" | "editor" | "reviewer" | "viewer"
    pub color: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NovelBook {
    pub id: String,
    pub title: String,
    pub genre: String,
    pub summary: String,
    pub target_words: usize,
    pub updated_at: u64,
    pub chapters: Vec<NovelChapter>,
    pub world_rules: Vec<NovelWorldRule>,
    pub character_states: Vec<NovelCharacterState>,
    pub foreshadows: Vec<NovelForeshadow>,
    pub timeline: Vec<NovelTimelineEvent>,
    pub style_memory: Vec<String>,
    pub ignored_critic_keys: Vec<String>,
    pub ai_stats: NovelAiStats,
    pub model_routing: NovelModelRouting,
    pub custom_workflows: Vec<Value>,
    pub collab_members: Vec<NovelCollabMember>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NovelStore {
    books: Vec<NovelBook>,
}

fn novels_path(root: &Path) -> PathBuf {
    saios_dir(root).join("novels.json")
}

fn ensure_novels(root: &Path) -> NovelStore {
    let path = novels_path(root);
    let books = crate::novel_db::ensure_and_list(root, &path, || {
        let sample_content = "夜雨刚停，天枢城第十二区的霓虹倒映在积水里。\n林澈收起全息终端，盯着半空中最后一行异常偏移的日志——所有接入大模型的脚本，在同一毫秒里多了一段未署名的自检协议。";
        let words = sample_content.chars().filter(|c| !c.is_whitespace()).count();
        vec![NovelBook {
            id: new_id("book"),
            title: "苍穹回响".to_owned(),
            genre: "都市科幻 / 悬疑".to_owned(),
            summary: "一名维护多模型工作台的工程师，在凌晨三点的日志里发现了会改写自己提示词的异常人格。".to_owned(),
            target_words: 120_000,
            updated_at: now_secs(),
            chapters: vec![NovelChapter {
                id: new_id("ch"),
                title: "第 1 章 零点异常日志".to_owned(),
                outline: "主角在深夜值守时捕获未知模型自检信号，引出幕后多智能体协议。".to_owned(),
                content: sample_content.to_owned(),
                words,
                updated_at: now_secs(),
                volume: "第一卷 · 异常协议".to_owned(),
                status: "draft".to_owned(),
                pov: "林澈".to_owned(),
                summary: "林澈在天枢城第十二区值守时，发现所有大模型脚本在同一毫秒被注入未署名自检协议。".to_owned(),
                scene_beats: vec![
                    "雨夜值守与终端异常告警".to_owned(),
                    "捕获毫秒级同步的未署名自检协议".to_owned(),
                ],
                revisions: Vec::new(),
            }],
            world_rules: vec![NovelWorldRule {
                id: new_id("wr"),
                category: "规则".to_owned(),
                title: "天枢算力审计律".to_owned(),
                content: "所有接入市政主网的模型脚本必须携带签名指纹，任何未署名自检协议一旦触发将自动上报安全局。".to_owned(),
                source_chapter: "第 1 章 零点异常日志".to_owned(),
                source_excerpt: "所有接入大模型的脚本，在同一毫秒里多了一段未署名的自检协议。".to_owned(),
                confidence: "fact".to_owned(),
                canon_status: "confirmed".to_owned(),
                effective_from: "第 1 章".to_owned(),
                version: 1,
            }],
            character_states: vec![NovelCharacterState {
                id: new_id("cs"),
                name: "林澈".to_owned(),
                role: "主角 · 多模型系统工程师".to_owned(),
                desire: "查明三年前导师失踪与异常协议的关联".to_owned(),
                fear: "自己正在维护的系统早已失控".to_owned(),
                belief: "日志不会撒谎，哪怕人在隐瞒".to_owned(),
                secret: "私下保留着导师留下的离线权重碎片".to_owned(),
                current_state: "疲惫但高度警觉，刚发现异常自检协议".to_owned(),
                knowledge_boundary: "尚不知道该协议实际上是三年前离线模型的唤醒信标".to_owned(),
                relationships: "与安全局调查员陆沉保持亦敌亦友的脆弱合作".to_owned(),
                source_chapter: "第 1 章 零点异常日志".to_owned(),
                source_excerpt: "林澈收起全息终端，盯着半空中最后一行异常偏移的日志".to_owned(),
                confidence: "fact".to_owned(),
                canon_status: "confirmed".to_owned(),
                effective_from: "第 1 章".to_owned(),
                version: 1,
                state_timeline: vec![NovelCharacterTimeSlice {
                    id: new_id("cts"),
                    chapter_title: "第 1 章 零点异常日志".to_owned(),
                    time_label: "新历 2049 年冬 · 03:00".to_owned(),
                    state_change: "捕获未署名自检协议，进入警觉状态".to_owned(),
                    knowledge_change: "确认全网脚本被同步注入未知指令".to_owned(),
                }],
            }],
            foreshadows: vec![NovelForeshadow {
                id: new_id("fs"),
                title: "未署名的毫秒级自检协议".to_owned(),
                setup_chapter: "第 1 章 零点异常日志".to_owned(),
                status: "planted".to_owned(),
                note: "指向主网之外隐藏的镜像训练集群".to_owned(),
                source_chapter: "第 1 章 零点异常日志".to_owned(),
                source_excerpt: "在同一毫秒里多了一段未署名的自检协议。".to_owned(),
                confidence: "fact".to_owned(),
                canon_status: "confirmed".to_owned(),
                effective_from: "第 1 章".to_owned(),
                version: 1,
            }],
            timeline: vec![NovelTimelineEvent {
                id: new_id("tl"),
                time_label: "新历 2049 年冬 · 03:00".to_owned(),
                chapter_title: "第 1 章 零点异常日志".to_owned(),
                event: "林澈捕获全网模型同步自检异常".to_owned(),
                consequence: "决定离线封存日志并暗中溯源".to_owned(),
                source_chapter: "第 1 章 零点异常日志".to_owned(),
                source_excerpt: "林澈收起全息终端，盯着半空中最后一行异常偏移的日志".to_owned(),
                confidence: "fact".to_owned(),
                canon_status: "confirmed".to_owned(),
                effective_from: "第 1 章".to_owned(),
                version: 1,
            }],
            style_memory: vec![
                "少用抽象心理总结，多用动作、光线与设备反馈传递人物情绪".to_owned(),
                "保持冷峻克制的赛博悬疑质感，对话避免说教腔".to_owned(),
            ],
            ignored_critic_keys: Vec::new(),
            ai_stats: NovelAiStats::default(),
            model_routing: NovelModelRouting::default(),
            custom_workflows: Vec::new(),
            collab_members: Vec::new(),
        }]
    })
    .unwrap_or_default();
    NovelStore { books }
}

pub(crate) fn load_novels_books(root: &Path) -> Vec<NovelBook> {
    ensure_novels(root).books
}

pub fn novel_list(root: &Path) -> Value {
    let store = ensure_novels(root);
    json!({ "books": store.books })
}

pub fn novel_save(root: &Path, mut book: NovelBook) -> Result<Value, String> {
    if book.title.trim().is_empty() {
        return Err("书名不能为空".to_owned());
    }
    let _guard = store_mutex().lock();
    let path = novels_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let prev_store = ensure_novels(root);
    let now = now_secs();
    if book.id.trim().is_empty() {
        book.id = new_id("book");
    }
    let prev_chapters: std::collections::HashMap<String, NovelChapter> = prev_store
        .books
        .into_iter()
        .find(|b| b.id == book.id)
        .map(|b| b.chapters.into_iter().map(|c| (c.id.clone(), c)).collect())
        .unwrap_or_default();
    book.updated_at = now;
    for ch in &mut book.chapters {
        if ch.id.trim().is_empty() {
            ch.id = new_id("ch");
        }
        if ch.volume.trim().is_empty() {
            ch.volume = "第一卷".to_owned();
        }
        if ch.status.trim().is_empty() {
            ch.status = "draft".to_owned();
        }
        if ch.revisions.len() > 15 {
            let drain_count = ch.revisions.len() - 15;
            ch.revisions.drain(0..drain_count);
        }
        ch.words = ch.content.chars().filter(|c| !c.is_whitespace()).count();
        let unchanged = prev_chapters.get(&ch.id).is_some_and(|prev| {
            prev.title == ch.title
                && prev.outline == ch.outline
                && prev.content == ch.content
                && prev.volume == ch.volume
                && prev.status == ch.status
                && prev.pov == ch.pov
                && prev.summary == ch.summary
                && prev.scene_beats == ch.scene_beats
                && prev.revisions == ch.revisions
        });
        if unchanged {
            let prev_ts = prev_chapters
                .get(&ch.id)
                .map(|prev| prev.updated_at)
                .unwrap_or(0);
            ch.updated_at = if prev_ts > 0 { prev_ts } else { now };
        } else {
            ch.updated_at = now;
        }
    }
    crate::novel_db::save_book(root, &book)?;
    let store = ensure_novels(root);
    Ok(json!({ "books": store.books }))
}

/// 编辑已保存的章节修订稿（只改版本记录，不动当前正文）。
pub fn novel_revision_save(
    root: &Path,
    book_id: &str,
    chapter_id: &str,
    revision_id: &str,
    content: &str,
    label: Option<&str>,
) -> Result<Value, String> {
    if content.trim().is_empty() {
        return Err("修订稿内容不能为空".to_owned());
    }
    let _guard = store_mutex().lock();
    let mut store = ensure_novels(root);
    {
        let book = store
            .books
            .iter_mut()
            .find(|b| b.id == book_id)
            .ok_or_else(|| "找不到目标书籍".to_owned())?;
        let chapter = book
            .chapters
            .iter_mut()
            .find(|c| c.id == chapter_id)
            .ok_or_else(|| "找不到目标章节".to_owned())?;
        let rev = chapter
            .revisions
            .iter_mut()
            .find(|r| r.id == revision_id)
            .ok_or_else(|| "找不到目标修订稿".to_owned())?;
        rev.content = content.to_owned();
        if let Some(label) = label.filter(|l| !l.trim().is_empty()) {
            rev.label = label.to_owned();
        }
        book.updated_at = now_secs();
        crate::novel_db::save_book(root, book)?;
    }
    let store = ensure_novels(root);
    Ok(json!({ "books": store.books }))
}

pub fn novel_delete(root: &Path, book_id: &str) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let path = novels_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let _ = ensure_novels(root);
    crate::novel_db::delete_book(root, book_id)?;
    let store = ensure_novels(root);
    Ok(json!({ "books": store.books }))
}

// ── P0-2 作者高频词库（本地 novels.db，续写时注入提示词） ──────────
pub fn novel_user_words(root: &Path) -> Result<Value, String> {
    let words = crate::novel_db::list_user_words(root)?;
    Ok(json!({ "words": words }))
}

pub fn novel_add_user_word(root: &Path, word: &str) -> Result<Value, String> {
    let words = crate::novel_db::add_user_word(root, word)?;
    Ok(json!({ "words": words }))
}

pub fn novel_remove_user_word(root: &Path, word: &str) -> Result<Value, String> {
    let words = crate::novel_db::remove_user_word(root, word)?;
    Ok(json!({ "words": words }))
}

fn merge_revisions(local: &[NovelRevision], remote: &[NovelRevision]) -> Vec<NovelRevision> {
    let mut map: std::collections::BTreeMap<String, NovelRevision> =
        std::collections::BTreeMap::new();
    for r in local {
        map.insert(r.id.clone(), r.clone());
    }
    for r in remote {
        map.entry(r.id.clone()).or_insert_with(|| r.clone());
    }
    let mut merged: Vec<NovelRevision> = map.into_values().collect();
    merged.sort_by_key(|r| r.created_at);
    if merged.len() > 15 {
        let drain_count = merged.len() - 15;
        merged.drain(0..drain_count);
    }
    merged
}

pub fn novel_sync_merge(root: &Path, remote_books: Vec<NovelBook>) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let path = novels_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let local_store = ensure_novels(root);

    let mut local_map: std::collections::HashMap<String, NovelBook> = local_store
        .books
        .into_iter()
        .map(|b| (b.id.clone(), b))
        .collect();

    let mut pulled_count: usize = 0;
    let mut merged_count: usize = 0;
    let mut pushed_count: usize = 0;

    for remote in remote_books {
        if remote.id.trim().is_empty() || remote.title.trim().is_empty() {
            continue;
        }
        if let Some(mut local) = local_map.remove(&remote.id) {
            let mut changed = false;
            let mut local_ch_map: std::collections::HashMap<String, usize> = local
                .chapters
                .iter()
                .enumerate()
                .map(|(i, c)| (c.id.clone(), i))
                .collect();

            for r_ch in &remote.chapters {
                if let Some(&idx) = local_ch_map.get(&r_ch.id) {
                    let l_ch = &mut local.chapters[idx];
                    let merged_revs = merge_revisions(&l_ch.revisions, &r_ch.revisions);
                    if r_ch.updated_at > l_ch.updated_at {
                        let mut next_ch = r_ch.clone();
                        next_ch.revisions = merged_revs;
                        next_ch.words = next_ch
                            .content
                            .chars()
                            .filter(|c| !c.is_whitespace())
                            .count();
                        *l_ch = next_ch;
                        changed = true;
                    } else if merged_revs.len() != l_ch.revisions.len() {
                        l_ch.revisions = merged_revs;
                        changed = true;
                    } else if l_ch.updated_at > r_ch.updated_at {
                        pushed_count += 1;
                    }
                } else {
                    let mut next_ch = r_ch.clone();
                    next_ch.words = next_ch
                        .content
                        .chars()
                        .filter(|c| !c.is_whitespace())
                        .count();
                    local_ch_map.insert(next_ch.id.clone(), local.chapters.len());
                    local.chapters.push(next_ch);
                    changed = true;
                }
            }

            if remote.updated_at > local.updated_at {
                local.title = remote.title;
                local.genre = remote.genre;
                local.summary = remote.summary;
                local.target_words = remote.target_words;
                local.updated_at = remote.updated_at;
                local.world_rules = remote.world_rules;
                local.character_states = remote.character_states;
                local.foreshadows = remote.foreshadows;
                local.timeline = remote.timeline;
                local.style_memory = remote.style_memory;
                local.ignored_critic_keys = remote.ignored_critic_keys;
                if !remote.custom_workflows.is_empty() {
                    local.custom_workflows = remote.custom_workflows;
                }
                if !remote.collab_members.is_empty() {
                    local.collab_members = remote.collab_members;
                }
                changed = true;
            } else if local.updated_at > remote.updated_at {
                pushed_count += 1;
            }

            if changed {
                crate::novel_db::save_book(root, &local)?;
                merged_count += 1;
            }
            local_map.insert(local.id.clone(), local);
        } else {
            let mut inserted = remote;
            for ch in &mut inserted.chapters {
                ch.words = ch.content.chars().filter(|c| !c.is_whitespace()).count();
            }
            crate::novel_db::save_book(root, &inserted)?;
            pulled_count += 1;
            local_map.insert(inserted.id.clone(), inserted);
        }
    }

    let final_store = ensure_novels(root);
    Ok(json!({
        "books": final_store.books,
        "pulledCount": pulled_count,
        "mergedCount": merged_count,
        "pushedCount": pushed_count,
        "syncedAt": now_secs(),
    }))
}

fn is_canon_active(canon_status: &str) -> bool {
    canon_status != "pending" && canon_status != "deprecated"
}

#[allow(dead_code)]
pub(crate) fn build_novel_canon_context(
    root: &Path,
    book_id: Option<&str>,
    chapter_title: &str,
) -> (String, Vec<String>) {
    build_novel_canon_context_for_scene(root, book_id, chapter_title, "", "", None)
}

/// P2 场景精准正史召回（防长篇吃设定）：
/// 依据当前章节标题、POV、细纲、正文尾部（最近 2500 字）与本次指令对人物/规则/伏笔按命中相关度排序，
/// 确保本章出场角色与涉及规则永远优先进入上下文，不会因角色总数超过 10 人而被截断遗漏。
pub(crate) fn build_novel_canon_context_for_scene(
    root: &Path,
    book_id: Option<&str>,
    chapter_title: &str,
    outline: &str,
    current_text: &str,
    instruction: Option<&str>,
) -> (String, Vec<String>) {
    let Some(bid) = book_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return (String::new(), Vec::new());
    };
    let store = ensure_novels(root);
    let Some(book) = store.books.iter().find(|b| b.id == bid) else {
        return (String::new(), Vec::new());
    };

    // 拼接当前场景检索语料：标题 + POV + 细纲 + 正文末尾 2500 字 + 额外指令
    let cur_ch = book.chapters.iter().find(|c| c.title == chapter_title);
    let tail: String = {
        let chars: Vec<char> = current_text.chars().collect();
        if chars.len() > 2500 {
            chars[chars.len() - 2500..].iter().collect()
        } else {
            current_text.to_owned()
        }
    };
    let scene_haystack = format!(
        "{} {} {} {} {}",
        chapter_title,
        cur_ch.map(|c| c.pov.as_str()).unwrap_or(""),
        outline,
        tail,
        instruction.unwrap_or("")
    )
    .to_lowercase();

    let mut parts = Vec::new();
    let mut sources = Vec::new();
    if !book.summary.trim().is_empty() {
        parts.push(format!(
            "【全书核心梗概（{}）】{}",
            book.genre,
            book.summary.trim()
        ));
        sources.push(format!("全书总纲：《{}》", book.title));
    }

    // 世界规则：命中当前场景标题/关键词的规则优先，最多取 10 条
    let mut scored_rules: Vec<(usize, usize, &NovelWorldRule)> = book
        .world_rules
        .iter()
        .enumerate()
        .filter(|(_, r)| is_canon_active(&r.canon_status))
        .map(|(idx, r)| {
            let mut score = 0usize;
            let title_l = r.title.trim().to_lowercase();
            let cat_l = r.category.trim().to_lowercase();
            if !title_l.is_empty() && scene_haystack.contains(&title_l) {
                score += 100;
            }
            if !cat_l.is_empty() && scene_haystack.contains(&cat_l) {
                score += 20;
            }
            (score, idx, r)
        })
        .collect();
    scored_rules.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let active_rules: Vec<(usize, &NovelWorldRule)> = scored_rules
        .into_iter()
        .take(10)
        .map(|(sc, _, r)| (sc, r))
        .collect();
    if !active_rules.is_empty() {
        let rules: Vec<String> = active_rules
            .iter()
            .map(|(sc, r)| {
                sources.push(if *sc >= 100 {
                    format!("世界规则（本章命中）：{}", r.title)
                } else {
                    format!("世界规则：{}", r.title)
                });
                format!("- [{}] {}：{}", r.category, r.title, r.content)
            })
            .collect();
        parts.push(format!("【已确认世界观与硬性规则】\n{}", rules.join("\n")));
    }

    // 人物认知与状态：POV 与本章文本命中人物置顶（解决长篇 10+ 角色吃设定）
    let pov_lower = cur_ch
        .map(|c| c.pov.trim().to_lowercase())
        .unwrap_or_default();
    let mut scored_chars: Vec<(usize, usize, &NovelCharacterState)> = book
        .character_states
        .iter()
        .enumerate()
        .filter(|(_, c)| is_canon_active(&c.canon_status))
        .map(|(idx, c)| {
            let mut score = 0usize;
            let name_l = c.name.trim().to_lowercase();
            if !name_l.is_empty() {
                if !pov_lower.is_empty() && pov_lower.contains(&name_l) {
                    score += 200;
                }
                if scene_haystack.contains(&name_l) {
                    score += 100;
                }
            }
            if !c.role.trim().is_empty() && scene_haystack.contains(&c.role.trim().to_lowercase()) {
                score += 15;
            }
            (score, idx, c)
        })
        .collect();
    scored_chars.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let active_chars: Vec<(usize, &NovelCharacterState)> = scored_chars
        .into_iter()
        .take(10)
        .map(|(sc, _, c)| (sc, c))
        .collect();
    if !active_chars.is_empty() {
        let chars: Vec<String> = active_chars
            .iter()
            .map(|(sc, c)| {
                sources.push(if *sc >= 100 {
                    format!("出场人物（精准命中）：{}", c.name)
                } else {
                    format!("人物状态与认知：{}", c.name)
                });
                let timeline_tail = c
                    .state_timeline
                    .iter()
                    .rev()
                    .take(2)
                    .rev()
                    .map(|t| format!("{}({})", t.chapter_title, t.state_change))
                    .collect::<Vec<_>>()
                    .join(" → ");
                if timeline_tail.is_empty() {
                    format!(
                        "- {}（{}）｜欲望：{}｜恐惧：{}｜当前状态：{}｜认知边界（不知道什么）：{}",
                        c.name, c.role, c.desire, c.fear, c.current_state, c.knowledge_boundary
                    )
                } else {
                    format!(
                        "- {}（{}）｜欲望：{}｜恐惧：{}｜当前状态：{}｜认知边界：{}｜近期状态轨迹：{}",
                        c.name, c.role, c.desire, c.fear, c.current_state, c.knowledge_boundary, timeline_tail
                    )
                }
            })
            .collect();
        parts.push(format!(
            "【已确认人物认知模型与时间状态】\n{}",
            chars.join("\n")
        ));
    }

    // 待回收伏笔：本章提及或与当前章节紧邻的伏笔优先
    let mut scored_fs: Vec<(usize, usize, &NovelForeshadow)> = book
        .foreshadows
        .iter()
        .enumerate()
        .filter(|(_, f)| {
            is_canon_active(&f.canon_status) && f.status != "payoff" && f.status != "archived"
        })
        .map(|(idx, f)| {
            let mut score = 0usize;
            let title_l = f.title.trim().to_lowercase();
            if !title_l.is_empty() && scene_haystack.contains(&title_l) {
                score += 100;
            }
            if !f.setup_chapter.trim().is_empty() && f.setup_chapter == chapter_title {
                score += 60;
            }
            if !chapter_title.trim().is_empty()
                && f.note
                    .to_lowercase()
                    .contains(&chapter_title.trim().to_lowercase())
            {
                score += 150;
            }
            (score, idx, f)
        })
        .collect();
    scored_fs.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let open_fs: Vec<String> = scored_fs
        .into_iter()
        .take(10)
        .map(|(sc, _, f)| {
            sources.push(if sc >= 100 {
                format!("待回收伏笔（本章相关）：{}", f.title)
            } else {
                format!("待回收伏笔：{}", f.title)
            });
            format!("- {}（埋设于 {}）：{}", f.title, f.setup_chapter, f.note)
        })
        .collect();
    if !open_fs.is_empty() {
        parts.push(format!("【未回收伏笔账本】\n{}", open_fs.join("\n")));
    }

    let mut active_tl_items: Vec<&NovelTimelineEvent> = book
        .timeline
        .iter()
        .filter(|t| is_canon_active(&t.canon_status))
        .rev()
        .take(6)
        .collect();
    active_tl_items.reverse();
    let active_tl: Vec<String> = active_tl_items
        .into_iter()
        .map(|t| {
            sources.push(format!("时间线：{} {}", t.time_label, t.event));
            format!("- [{}] {} → 后果：{}", t.time_label, t.event, t.consequence)
        })
        .collect();
    if !active_tl.is_empty() {
        parts.push(format!("【近期时间线因果】\n{}", active_tl.join("\n")));
    }

    let cur_idx = book
        .chapters
        .iter()
        .position(|c| c.title == chapter_title)
        .unwrap_or(book.chapters.len());
    let prev_summaries: Vec<String> = book.chapters[..cur_idx]
        .iter()
        .rev()
        .take(3)
        .rev()
        .filter(|c| !c.summary.trim().is_empty() || !c.outline.trim().is_empty())
        .map(|c| {
            let text = if !c.summary.trim().is_empty() {
                c.summary.trim()
            } else {
                c.outline.trim()
            };
            sources.push(format!("前文摘要：{}", c.title));
            format!("- {}：{}", c.title, text)
        })
        .collect();
    if !prev_summaries.is_empty() {
        parts.push(format!("【前文近期摘要】\n{}", prev_summaries.join("\n")));
    }
    if !book.style_memory.is_empty() {
        let mem: Vec<String> = book
            .style_memory
            .iter()
            .take(8)
            .map(|m| format!("- {m}"))
            .collect();
        sources.push(format!("创作偏好：{} 条文风记忆", book.style_memory.len()));
        parts.push(format!(
            "【作者隐性文风记忆（必须遵守）】\n{}",
            mem.join("\n")
        ));
    }
    if cur_idx + 1 < book.chapters.len() {
        let next_list: Vec<String> = book.chapters[cur_idx + 1..]
            .iter()
            .take(12)
            .map(|c| {
                let text = if !c.summary.trim().is_empty() {
                    c.summary.trim()
                } else {
                    c.outline.trim()
                };
                format!(
                    "- {}：{}",
                    c.title,
                    if text.is_empty() {
                        "（暂无细纲）"
                    } else {
                        text
                    }
                )
            })
            .collect();
        if !next_list.is_empty() {
            parts.push(format!(
                "【后续章节列表（供变更影响分析）】\n{}",
                next_list.join("\n")
            ));
        }
    }
    (parts.join("\n\n"), sources)
}

pub fn novel_ai_assist(
    root: &Path,
    mode: &str,
    book_title: &str,
    chapter_title: &str,
    outline: &str,
    current_text: &str,
    instruction: Option<&str>,
    model: Option<&str>,
    book_id: Option<&str>,
) -> Result<Value, String> {
    let mut sys = match mode {
        "deslop" | "polish" => {
            let mut s = "你是中文网络小说资深编辑，负责去 AI 味、去除机械排比/抽象空话，强化画面细节与人物动作质感，保留作者原剧情与正史设定，直接输出修改后完整正文。".to_owned();
            if let Some(sk) = load_skill_prompt_text("dsh:fiction-humanizer-zh")
                .or_else(|| load_skill_prompt_text("dsh:ai-tells"))
            {
                s.push_str("\n\n[DSH 润色规范]\n");
                s.push_str(&sk);
            }
            s
        }
        "rewrite_selection" => "你是中文小说精修编辑。用户提供了一段选中的局部正文，请严格遵守作者文风记忆与正史设定，仅针对这一选中片段进行改写润色，保持前后文衔接自然，直接输出改写后的该段文字，不要输出解释或多余前后文。".to_owned(),
        "outline" => "你是专业网文动态大纲策划师。请结合作品正史、人物认知边界与未回收伏笔，生成包含 3-5 个因果节拍的清晰章节细纲（约 300 字，突出冲突、选择与不可逆后果）。".to_owned(),
        "book_outline" => "你是资深长篇小说总策划（DOME 动态层级大纲引擎）。请根据书名、题材、核心创意、已有章节摘要与作品正史（世界规则、人物认知边界、未回收伏笔），生成或动态调整全书总纲与分卷章节因果大纲。严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：{\"bookSummary\": \"150字以内全书核心梗概与主线冲突\", \"volumes\": [{\"volume\": \"卷名（如第一卷 · 异常协议）\", \"arcGoal\": \"本卷核心冲突与阶段目标\", \"chapters\": [{\"title\": \"第 X 章 标题\", \"pov\": \"视角人物\", \"outline\": \"100字左右因果细纲（写明触发事件→选择→后果）\", \"sceneBeats\": [\"节拍1\", \"节拍2\", \"节拍3\"]}]}]}。".to_owned(),
        "critic" => "你是小说连续性与逻辑审查专家（ConStory-Bench Logic Critic）。请严格对照作品正史（世界规则、人物认知边界、时间线、伏笔）审视当前章节，并将问题分为四级：critical（严重冲突：明确违反已确认世界规则、时间线或人物认知）、logic_risk（逻辑风险：动机/因果疑点）、style_tip（风格建议：节奏/重复/描写优化）、author_judgment（待作者判断：可能是有意伏笔或不可靠叙述）。严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：{\"score\": 85, \"summary\": \"一句话总评\", \"issues\": [{\"severity\": \"critical|logic_risk|style_tip|author_judgment\", \"category\": \"时间线|人设认知|世界规则|伏笔|节奏\", \"chapter\": \"章节名\", \"title\": \"问题标题\", \"evidence\": \"原文问题句摘录\", \"violatedCanon\": \"违反的正史条目或设定\", \"reason\": \"为什么判断存在问题\", \"suggestion\": \"可执行修改方向\"}]}。".to_owned(),
        "canon_sync" => "你是小说正史整理专家。请阅读当前章节正文，区分明确事实与合理推断，提炼待作者确认的正史更新建议。严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：{\"chapterSummary\": \"80字以内本章核心剧情摘要\", \"characterUpdates\": [{\"name\": \"角色名\", \"role\": \"身份\", \"currentState\": \"本章后最新状态\", \"knowledgeBoundary\": \"已知/未知边界变化\", \"confidence\": \"fact|inferred\", \"evidence\": \"原文依据句\"}], \"newForeshadows\": [{\"title\": \"伏笔名称\", \"note\": \"说明\", \"confidence\": \"fact|inferred\", \"evidence\": \"原文依据句\"}], \"timelineEvent\": {\"timeLabel\": \"时间点\", \"event\": \"核心事件\", \"consequence\": \"直接后果\", \"confidence\": \"fact|inferred\", \"evidence\": \"原文依据句\"}}。".to_owned(),
        "impact_analysis" => "你是长篇小说剧情变更影响分析专家（Story Impact Analysis）。作者刚刚修改了当前章节，请对照「后续章节列表」、人物状态、时间线与未回收伏笔，分析本次修改会对哪些后续章节产生连锁影响（仅提示影响，不修改任何后续正文）。严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：{\"summary\": \"一句话影响总览\", \"affectedChapters\": [{\"chapterTitle\": \"后续章节标题\", \"impactLevel\": \"high|medium|low\", \"reason\": \"具体因果断裂或关系受影响原因\", \"actionHint\": \"建议核查或重规划方向\"}]}。".to_owned(),
        "character_sim" => "你是多角色认知模拟引擎（Multi-Agent Character Simulation）。请严格依据「已确认人物认知模型与时间状态」中每个角色的欲望、恐惧、核心信念与认知边界（绝不让角色说出或做出超出其认知边界的事），模拟本章核心冲突发生时各角色之间的心理博弈、对白碰撞与行动抉择，直接输出一段张力十足的剧情碰撞正文（约 600 字），供作者审阅采纳。".to_owned(),
        "continue_branches" => "你是网文剧情分支策划与主笔。请严格遵守已确认正史、人物认知边界与文风记忆，顺接当前章节尾部，一次性给出 3 条截然不同的后续剧情走向（每条含 300-450 字可直接拼入正文的高质感续写片段）：分支1「爽点推进」（冲突正面爆发、节奏明快）、分支2「意外反转」（打破预期、揭示信息差）、分支3「暗线深化」（人物关系推进或埋设关键伏笔）。严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：{\"branches\": [{\"id\": \"b1\", \"tag\": \"爽点推进\", \"hook\": \"一句话吸睛看点\", \"summary\": \"50字走向摘要\", \"prose\": \"可直接衔接正文的300-450字小说片段\"}]}。".to_owned(),
        "to_script" => "你是资深漫剧与短剧分镜编剧。请把当前小说章节改编为可直接用于 AI 生图与 5 秒图生视频的标准漫剧剧本分镜表（3-6 个强视觉场次，单镜时长不超过 10 秒）。严格输出纯 JSON 对象（不要带 Markdown 代码块外多余文字），格式：{\"title\": \"短剧/漫剧标题\", \"targetDurationSecs\": 30, \"scenes\": [{\"sceneNo\": 1, \"location\": \"场景地点\", \"timeOfDay\": \"时间/光影\", \"characters\": [\"角色名\"], \"action\": \"画面动作描写\", \"dialogue\": [{\"speaker\": \"角色名\", \"line\": \"台词\", \"emotion\": \"情绪\"}], \"narration\": \"旁白（可为空）\", \"cameraShot\": \"景别与运镜（如中景缓慢推进）\", \"durationSecs\": 5, \"imagePrompt\": \"可直接用于AI生图的中文画面提示词（构图、人物外观、服装、光影、画风）\", \"videoPrompt\": \"可直接用于5秒图生视频的镜头运动与动态提示词\"}]}。".to_owned(),
        _ => "你是高产小说作者。请严格遵守作品正史设定、人物认知边界与作者文风记忆，顺接当前章节语境和细纲，直接续写自然生动的小说正文约 500-800 字，不要输出解释性开场白。".to_owned(),
    };
    if let Some(extra) = instruction.filter(|s| !s.trim().is_empty()) {
        sys.push_str(&format!("\n额外要求：{}", extra.trim()));
    }
    // P0-2 作者高频词库：只在生成正文的模式注入，避免污染 JSON 结构化输出。
    // 蛙蛙写作的同类能力是用户级 high-freq-words 接口；这里读本地词表即可。
    let injects_user_words = matches!(
        mode,
        "continue"
            | "rewrite_selection"
            | "deslop"
            | "polish"
            | "continue_branches"
            | "character_sim"
    );
    if injects_user_words {
        if let Ok(words) = crate::novel_db::list_user_words(root) {
            if !words.is_empty() {
                sys.push_str(&format!(
                    "\n\n[作者高频词库]\n写作时自然贴入以下作者常用词，符合语境才用、不必全用，禁止刻意堆砌：{}",
                    words.join("、")
                ));
            }
        }
        // P1-4 写作线记忆：注入 domain=novel 的长期记忆（用户确认事实优先于 AI 推断）。
        // 蛙蛙写作对应 agent-memory 后台；云章直接复用图像线的 kernel_memory 分层。
        if let Ok(memories) = crate::design_db::query_kernel_memories(root, Some("novel"), None) {
            if !memories.is_empty() {
                let lines: Vec<String> = memories
                    .iter()
                    .map(|m| {
                        format!(
                            "- {}{}：{}",
                            m.key,
                            if m.source == "user_confirmed" {
                                "（作者确认）"
                            } else {
                                ""
                            },
                            m.value
                        )
                    })
                    .collect();
                sys.push_str(&format!("\n\n[作者长期记忆]\n{}", lines.join("\n")));
            }
        }
    }
    let (canon_ctx, used_sources) = build_novel_canon_context_for_scene(
        root,
        book_id,
        chapter_title,
        outline,
        current_text,
        instruction,
    );
    let user_msg = if canon_ctx.is_empty() {
        format!(
            "书名：《{book_title}》\n章节：{chapter_title}\n细纲：{outline}\n\n当前正文：\n{current_text}"
        )
    } else {
        format!(
            "书名：《{book_title}》\n章节：{chapter_title}\n细纲：{outline}\n\n{canon_ctx}\n\n当前正文：\n{current_text}"
        )
    };
    let temp = if matches!(
        mode,
        "critic" | "canon_sync" | "book_outline" | "impact_analysis" | "to_script"
    ) {
        Some(0.4)
    } else {
        Some(0.8)
    };
    let res = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: sys,
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: user_msg,
            },
        ],
        None,
        model,
        Some(4096),
        temp,
    )?;
    Ok(json!({
        "generated": res.content,
        "model": res.model,
        "latencyMs": res.latency_ms,
        "totalTokens": res.total_tokens,
        "usedContextSources": used_sources,
    }))
}

// ── 3. 角色卡系统（持久化 + AI 人设生成） ───────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterCard {
    pub id: String,
    pub name: String,
    pub role: String,
    pub archetype: String,
    pub personality: String,
    pub backstory: String,
    pub catchphrase: String,
    pub voice_id: String,
    #[serde(default)]
    pub avatar_path: Option<String>,
    #[serde(default)]
    pub turnaround_path: Option<String>,
    #[serde(default)]
    pub outfit_notes: String,
    #[serde(default)]
    pub style_prompt: String,
    pub tags: Vec<String>,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CharacterStore {
    items: Vec<CharacterCard>,
}

fn characters_path(root: &Path) -> PathBuf {
    saios_dir(root).join("characters.json")
}

fn ensure_characters(root: &Path) -> CharacterStore {
    let path = characters_path(root);
    if let Some(store) = read_json_valid::<CharacterStore>(&path) {
        return store;
    }
    let now = now_secs();
    let store = CharacterStore {
        items: vec![
            CharacterCard {
                id: new_id("chr"),
                name: "苏晚星".to_owned(),
                role: "主角 / 星轨观测者".to_owned(),
                archetype: "外冷内韧的观测者".to_owned(),
                personality: "观察敏锐、行动果断、危急时刻优先保护同伴与数据节点。".to_owned(),
                backstory: "天枢学院天文算法部首席实习生，随身携带一枚旧时代铜壳罗盘。".to_owned(),
                catchphrase: "只要星轨没有偏移，答案就在观测数据里。".to_owned(),
                voice_id: "FunAudioLLM/CosyVoice2-0.5B:bella".to_owned(),
                avatar_path: None,
                turnaround_path: None,
                outfit_notes: String::new(),
                style_prompt: String::new(),
                tags: vec!["主角".to_owned(), "科幻".to_owned(), "女角色".to_owned()],
                updated_at: now,
            },
            CharacterCard {
                id: new_id("chr"),
                name: "顾沉舟".to_owned(),
                role: "导师 / DSH 架构师".to_owned(),
                archetype: "沉默稳重的策略师".to_owned(),
                personality: "冷静克制、言辞精准，对系统安全与多智能体边界有极高要求。".to_owned(),
                backstory: "早年主导云章底层内核与沙箱协议的设计。".to_owned(),
                catchphrase: "先验账本，再谈执行。".to_owned(),
                voice_id: "alloy".to_owned(),
                avatar_path: None,
                turnaround_path: None,
                outfit_notes: String::new(),
                style_prompt: String::new(),
                tags: vec!["导师".to_owned(), "架构师".to_owned()],
                updated_at: now,
            },
        ],
    };
    let _ = write_json_atomic(&path, &store);
    store
}

pub fn character_list(root: &Path) -> Value {
    let store = ensure_characters(root);
    json!({ "items": store.items })
}

pub fn character_save(root: &Path, mut card: CharacterCard) -> Result<Value, String> {
    if card.name.trim().is_empty() {
        return Err("角色名不能为空".to_owned());
    }
    let _guard = store_mutex().lock();
    let path = characters_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_characters(root);
    if card.id.trim().is_empty() {
        card.id = new_id("chr");
    }
    card.updated_at = now_secs();
    if let Some(pos) = store.items.iter().position(|c| c.id == card.id) {
        store.items[pos] = card;
    } else {
        store.items.insert(0, card);
    }
    write_json_atomic(&path, &store)?;
    Ok(json!({ "items": store.items }))
}

pub fn character_delete(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let path = characters_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_characters(root);
    store.items.retain(|c| c.id != id);
    write_json_atomic(&path, &store)?;
    Ok(json!({ "items": store.items }))
}

pub fn character_ai_persona(root: &Path, seed: &str, model: Option<&str>) -> Result<Value, String> {
    let prompt = seed.trim();
    if prompt.is_empty() {
        return Err("请输入角色设定关键词".to_owned());
    }
    let sys = "你是角色设计师。请根据用户关键词生成一个立体鲜活的小说/动漫角色，严格以 JSON 对象返回字段：name, role, archetype, personality, backstory, catchphrase，不要带 Markdown 代码块外多余文字。";
    let res = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: sys.to_owned(),
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: prompt.to_owned(),
            },
        ],
        None,
        model,
        Some(1500),
        Some(0.75),
    )?;
    Ok(json!({
        "raw": res.content,
        "model": res.model,
        "latencyMs": res.latency_ms,
    }))
}

// ── 4. AI 漫画分镜工作台 ───────────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicPanel {
    pub id: String,
    pub index: usize,
    pub shot: String,
    pub description: String,
    pub dialogue: String,
    pub prompt: String,
    #[serde(default)]
    pub image_path: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicProject {
    pub id: String,
    pub title: String,
    pub style: String,
    pub updated_at: u64,
    pub panels: Vec<ComicPanel>,
    /// 跨媒介交接来源（可选，旧数据没有该字段）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_work_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_version: Option<String>,
    /// 持久化的角色一致性锚点 ID（可选，兼容旧数据）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bound_character_id: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ComicStore {
    projects: Vec<ComicProject>,
}

fn comics_path(root: &Path) -> PathBuf {
    saios_dir(root).join("comics.json")
}

fn ensure_comics(root: &Path) -> ComicStore {
    let path = comics_path(root);
    if let Some(store) = read_json_valid::<ComicStore>(&path) {
        return store;
    }
    let store = ComicStore {
        projects: vec![ComicProject {
            id: new_id("cmc"),
            title: "第 1 话 · 异星邂逅".to_owned(),
            style: "日系赛博动画分镜".to_owned(),
            updated_at: now_secs(),
            source_work_key: None,
            source_version: None,
            bound_character_id: None,
            panels: vec![
                ComicPanel {
                    id: new_id("pnl"),
                    index: 1,
                    shot: "镜头 01 · 远景".to_owned(),
                    description: "开场：星空城市上方，少女仰望夜空中的悬浮星轨门。".to_owned(),
                    dialogue: "那道光……又提前开启了。".to_owned(),
                    prompt: "anime manga panel wide shot, cyber city night sky glowing stargate, girl looking up, crisp cel shading".to_owned(),
                    image_path: None,
                },
                ComicPanel {
                    id: new_id("pnl"),
                    index: 2,
                    shot: "镜头 02 · 近景".to_owned(),
                    description: "少女回过头，眸中微光闪烁，右手握紧金属核心。".to_owned(),
                    dialogue: "准备同步观测链路。".to_owned(),
                    prompt: "anime manga panel close-up, expressive eyes reflecting cyan hologram, dramatic lighting".to_owned(),
                    image_path: None,
                },
            ],
        }],
    };
    let _ = write_json_atomic(&path, &store);
    store
}

pub fn comic_list(root: &Path) -> Value {
    let store = ensure_comics(root);
    json!({ "projects": store.projects })
}

pub fn comic_save(root: &Path, mut project: ComicProject) -> Result<Value, String> {
    if project.title.trim().is_empty() {
        return Err("漫画项目标题不能为空".to_owned());
    }
    let _guard = store_mutex().lock();
    let path = comics_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_comics(root);
    if project.id.trim().is_empty() {
        project.id = new_id("cmc");
    }
    project.updated_at = now_secs();
    for (i, p) in project.panels.iter_mut().enumerate() {
        if p.id.trim().is_empty() {
            p.id = new_id("pnl");
        }
        p.index = i + 1;
    }
    if let Some(pos) = store.projects.iter().position(|x| x.id == project.id) {
        store.projects[pos] = project;
    } else {
        store.projects.insert(0, project);
    }
    write_json_atomic(&path, &store)?;
    Ok(json!({ "projects": store.projects }))
}

pub fn comic_delete(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let path = comics_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_comics(root);
    store.projects.retain(|x| x.id != id);
    write_json_atomic(&path, &store)?;
    Ok(json!({ "projects": store.projects }))
}

// ── 视频工程时间轴持久化 ──────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoClipDraft {
    pub asset_path: String,
    #[serde(default)]
    pub prompt: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoProjectRecord {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub idea_input: String,
    #[serde(default)]
    pub script_text: String,
    #[serde(default)]
    pub ratio: String,
    #[serde(default)]
    pub motion: String,
    #[serde(default)]
    pub transition: String,
    #[serde(default)]
    pub fit: String,
    #[serde(default)]
    pub clip_duration: f64,
    #[serde(default)]
    pub fps: u32,
    #[serde(default)]
    pub transition_duration: f64,
    #[serde(default)]
    pub clips: Vec<VideoClipDraft>,
    #[serde(default)]
    pub shots: Vec<Value>,
    #[serde(default)]
    pub character_ids: Vec<String>,
    #[serde(default)]
    pub rendered_video_path: Option<String>,
    /// 工程已选配乐路径、标题、来源曲目 ID、音量与字幕烧录开关（向后兼容旧工程）。
    #[serde(default)]
    pub music_path: Option<String>,
    #[serde(default)]
    pub music_title: Option<String>,
    #[serde(default)]
    pub music_track_id: Option<String>,
    #[serde(default)]
    pub music_volume: Option<f64>,
    #[serde(default)]
    pub burn_subtitles: Option<bool>,
    /// 由对话任务派生时的来源工程与来源内容哈希（普通工程为空）。
    #[serde(default)]
    pub source_project_id: Option<String>,
    #[serde(default)]
    pub source_work_key: Option<String>,
    #[serde(default)]
    pub source_hash: Option<String>,
    /// 工程类型：`storyboard`（默认分镜创作）、`autocut`（自动剪辑工作台）或 `local_motion`（指定对象局部动效）。
    #[serde(default)]
    pub kind: Option<String>,
    /// 自动剪辑工程的非破坏性状态（素材引用、分析参数、转录、建议、保留区间与日志）。
    #[serde(default)]
    pub autocut_state: Option<Value>,
    /// 指定对象局部动效工程的非破坏性状态（锁底图路径、动画层列表、时长/帧率与最近成片信息）。
    #[serde(default)]
    pub local_motion_state: Option<Value>,
    /// 单调递增服务端修订号（兼容旧工程默认 0）
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VideoProjectStore {
    projects: Vec<VideoProjectRecord>,
}

fn video_projects_path(root: &Path) -> PathBuf {
    saios_dir(root).join("video_projects.json")
}

fn read_video_projects(root: &Path) -> VideoProjectStore {
    read_json_valid::<VideoProjectStore>(&video_projects_path(root)).unwrap_or_default()
}

pub fn video_project_list(root: &Path) -> Value {
    let store = read_video_projects(root);
    json!({ "projects": store.projects })
}

pub fn video_project_save(root: &Path, mut project: VideoProjectRecord) -> Result<Value, String> {
    if project.title.trim().is_empty() {
        return Err("视频工程标题不能为空".to_owned());
    }
    let _guard = store_mutex().lock();
    let path = video_projects_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = read_video_projects(root);
    if project.id.trim().is_empty() {
        project.id = new_id("vidp");
    }
    project.updated_at = now_secs();
    let saved_id = project.id.clone();
    let saved_revision = if let Some(pos) = store.projects.iter().position(|x| x.id == project.id) {
        let prev = &store.projects[pos];
        let next_rev = prev.revision.max(project.revision).saturating_add(1);
        project.revision = next_rev;
        // 从视频工作室再次保存时，前端载荷不带来源字段：保留已有来源关联，
        // 否则「六镜修订版」在编辑保存一次后就会失去「来自哪个工程」。
        if project.source_project_id.is_none() {
            project.source_project_id = prev.source_project_id.clone();
        }
        if project.source_work_key.is_none() {
            project.source_work_key = prev.source_work_key.clone();
        }
        if project.source_hash.is_none() {
            project.source_hash = prev.source_hash.clone();
        }
        if project.rendered_video_path.is_none() {
            project.rendered_video_path = prev.rendered_video_path.clone();
        }
        store.projects[pos] = project.clone();
        next_rev
    } else {
        let next_rev = project.revision.saturating_add(1).max(1);
        project.revision = next_rev;
        store.projects.insert(0, project.clone());
        next_rev
    };
    write_json_atomic(&path, &store)?;
    Ok(json!({
        "savedId": saved_id,
        "savedRevision": saved_revision,
        "project": project,
        "projects": store.projects
    }))
}

pub fn video_project_delete(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let path = video_projects_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = read_video_projects(root);
    store.projects.retain(|x| x.id != id);
    write_json_atomic(&path, &store)?;
    Ok(json!({ "projects": store.projects }))
}

pub fn comic_ai_storyboard(
    root: &Path,
    story_idea: &str,
    style: &str,
    model: Option<&str>,
) -> Result<Value, String> {
    if story_idea.trim().is_empty() {
        return Err("请输入剧情或场景创意".to_owned());
    }
    let sys = "你是漫画分镜导演。把用户的剧情创意拆解为 4 个漫画分格，严格以 JSON 数组返回，每个元素包含 shot(景别)、description(画面中文描述)、dialogue(简短对白)、prompt(英文生图提示词)。不要多余解释。";
    let res = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: sys.to_owned(),
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: format!("画风：{style}\n剧情：{story_idea}"),
            },
        ],
        None,
        model,
        Some(2048),
        Some(0.75),
    )?;
    Ok(json!({
        "raw": res.content,
        "model": res.model,
        "latencyMs": res.latency_ms,
    }))
}

// ── 5. AI 音乐创作工作台 ───────────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicSection {
    pub id: String,
    pub label: String,
    /// 1-based 小节序号（4/4、每小节 4 个音符）。
    pub start_bar: usize,
    pub bar_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicTrack {
    pub id: String,
    pub title: String,
    pub style: String,
    pub mood: String,
    pub bpm: u32,
    pub duration_sec: u32,
    pub tags: Vec<String>,
    pub lyrics: String,
    pub arrangement: String,
    pub notes: Vec<u16>,
    pub created_at: u64,
    /// 最近一次导出的音频文件（可选，旧数据没有该字段）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_path: Option<String>,
    /// 段落标注（可选；旧数据没有，按小节定位时仍可用）。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<MusicSection>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MusicStore {
    tracks: Vec<MusicTrack>,
}

fn music_path(root: &Path) -> PathBuf {
    saios_dir(root).join("music.json")
}

fn ensure_music(root: &Path) -> MusicStore {
    let path = music_path(root);
    if let Some(store) = read_json_valid::<MusicStore>(&path) {
        return store;
    }
    let store = MusicStore {
        tracks: vec![
            MusicTrack {
                id: new_id("mus"),
                title: "夏日微风 · Lo-Fi Sketch".to_owned(),
                style: "轻音乐".to_owned(),
                mood: "治愈".to_owned(),
                bpm: 88,
                duration_sec: 16,
                tags: vec!["治愈".to_owned(), "晚风".to_owned(), "钢琴".to_owned()],
                lyrics: "[Verse]\n微风掠过屋檐的微光\n星轨在咖啡杯沿晃荡".to_owned(),
                arrangement: "C大调五声音阶钢琴分解和弦 + 柔和环境 Pad".to_owned(),
                notes: vec![
                    60, 64, 67, 72, 69, 67, 64, 62, 60, 64, 67, 71, 69, 67, 64, 60,
                ],
                created_at: now_secs(),
                audio_path: None,
                sections: vec![
                    MusicSection {
                        id: "sec-verse".to_owned(),
                        label: "主歌".to_owned(),
                        start_bar: 1,
                        bar_count: 2,
                    },
                    MusicSection {
                        id: "sec-chorus".to_owned(),
                        label: "副歌".to_owned(),
                        start_bar: 3,
                        bar_count: 2,
                    },
                ],
            },
            MusicTrack {
                id: new_id("mus"),
                title: "赛博霓虹航线".to_owned(),
                style: "电子".to_owned(),
                mood: "热血".to_owned(),
                bpm: 124,
                duration_sec: 16,
                tags: vec!["未来".to_owned(), "合成器".to_owned()],
                lyrics: "[Hook]\n越过霓虹街区的频率边界\n把夜色写入星图坐标页".to_owned(),
                arrangement: "A小调 Synthwave 脉冲 Bassline + 琶音主音".to_owned(),
                notes: vec![
                    57, 60, 64, 69, 67, 64, 60, 57, 55, 59, 62, 67, 64, 62, 59, 57,
                ],
                created_at: now_secs(),
                audio_path: None,
                sections: vec![
                    MusicSection {
                        id: "sec-verse".to_owned(),
                        label: "主歌".to_owned(),
                        start_bar: 1,
                        bar_count: 2,
                    },
                    MusicSection {
                        id: "sec-chorus".to_owned(),
                        label: "副歌".to_owned(),
                        start_bar: 3,
                        bar_count: 2,
                    },
                ],
            },
        ],
    };
    let _ = write_json_atomic(&path, &store);
    store
}

pub fn music_list(root: &Path) -> Value {
    let store = ensure_music(root);
    json!({ "tracks": store.tracks })
}

pub fn music_save(root: &Path, mut track: MusicTrack) -> Result<Value, String> {
    if track.title.trim().is_empty() {
        return Err("曲目标题不能为空".to_owned());
    }
    let _guard = store_mutex().lock();
    let path = music_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_music(root);
    if track.id.trim().is_empty() {
        track.id = new_id("mus");
    }
    if track.notes.is_empty() {
        track.notes = vec![60, 64, 67, 72, 69, 67, 64, 60];
    }
    track.created_at = now_secs();
    if let Some(pos) = store.tracks.iter().position(|t| t.id == track.id) {
        store.tracks[pos] = track;
    } else {
        store.tracks.insert(0, track);
    }
    write_json_atomic(&path, &store)?;
    Ok(json!({ "tracks": store.tracks }))
}

pub fn music_delete(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let path = music_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_music(root);
    store.tracks.retain(|t| t.id != id);
    write_json_atomic(&path, &store)?;
    Ok(json!({ "tracks": store.tracks }))
}

pub fn music_ai_compose(
    root: &Path,
    style: &str,
    mood: &str,
    theme: &str,
    model: Option<&str>,
) -> Result<Value, String> {
    let sys = "你是作曲编曲助手。请根据曲风、情绪与主题创作一首原创音乐方案，严格返回 JSON 对象：{ \"title\": string, \"bpm\": number, \"lyrics\": string, \"arrangement\": string, \"notes\": number[] }，其中 notes 为 16 个 48~84 之间的 MIDI 音高整数以便本地合成器实时试听。";
    let res = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: sys.to_owned(),
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: format!("曲风：{style}，情绪：{mood}，主题：{theme}"),
            },
        ],
        None,
        model,
        Some(1600),
        Some(0.8),
    )?;
    Ok(json!({
        "raw": res.content,
        "model": res.model,
        "latencyMs": res.latency_ms,
    }))
}

// ── 6. 知识库与知识图谱（真实文档 + 工作区融合构建） ────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDoc {
    pub id: String,
    pub title: String,
    pub category: String,
    pub summary: String,
    pub content: String,
    pub words: usize,
    pub tags: Vec<String>,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KnowledgeStore {
    docs: Vec<KnowledgeDoc>,
}

fn knowledge_path(root: &Path) -> PathBuf {
    saios_dir(root).join("knowledge.json")
}

fn write_knowledge_md(root: &Path, title: &str, content: &str) {
    let md_dir = saios_dir(root).join("knowledge");
    let safe_name = clean_filename(title);
    if std::fs::create_dir_all(&md_dir).is_ok() {
        let _ = crate::write_text_atomic(&md_dir.join(format!("{safe_name}.md")), content);
    }
}

fn ensure_knowledge(root: &Path) -> KnowledgeStore {
    let path = knowledge_path(root);
    let md_dir = saios_dir(root).join("knowledge");
    let had_md_dir = md_dir.exists();
    if let Some(store) = read_json_valid::<KnowledgeStore>(&path) {
        if !had_md_dir && !store.docs.is_empty() {
            for doc in &store.docs {
                write_knowledge_md(root, &doc.title, &doc.content);
            }
        }
        return store;
    }
    let now = now_secs();
    let seed_text = "云章 Studio (saiOS) 采用 Rust + Tauri 2 + harness-rs + DeepSeek Harness (DSH) 双引擎架构。\n核心能力涵盖多模型智能路由（Magpie Gateway + 火山方舟 + 硅基流动语音）、DSH Skills 能力库、MCP Tool Normalizer 工具治理与本地创意资产账本。";
    let store = KnowledgeStore {
        docs: vec![
            KnowledgeDoc {
                id: new_id("doc"),
                title: "云章 · DSH 系统架构指南".to_owned(),
                category: "系统架构".to_owned(),
                summary: "云章 Studio 与 DeepSeek Harness (DSH) 多引擎集成规范与数据流说明。".to_owned(),
                content: seed_text.to_owned(),
                words: seed_text.chars().filter(|c| !c.is_whitespace()).count(),
                tags: vec!["DSH".to_owned(), "架构".to_owned(), "harness-rs".to_owned()],
                updated_at: now,
            },
            KnowledgeDoc {
                id: new_id("doc"),
                title: "网文去 AI 味创作准则".to_owned(),
                category: "创作规范".to_owned(),
                summary: "融合 DSH fiction-humanizer-zh 与 ai-tells 技能的核心润色原则。".to_owned(),
                content: "1. 避免机械的三段式形容词堆砌和“不仅是…更是…”结构。\n2. 用具体动作、感官线索和人物反应代替抽象概括。\n3. 保持场景节奏与对白口语张力。".to_owned(),
                words: 82,
                tags: vec!["写作".to_owned(), "去AI味".to_owned(), "Skill".to_owned()],
                updated_at: now,
            },
        ],
    };
    let _ = write_json_atomic(&path, &store);
    if !had_md_dir {
        for doc in &store.docs {
            write_knowledge_md(root, &doc.title, &doc.content);
        }
    }
    store
}

pub fn daily_roundtable_load(root: &Path) -> Value {
    let path = saios_dir(root).join("daily_roundtable.json");
    if !path.is_file() {
        return json!({ "exists": false, "state": Value::Null });
    }
    match read_json_valid::<Value>(&path) {
        Some(val) => json!({ "exists": true, "state": val }),
        None => json!({ "exists": false, "state": Value::Null }),
    }
}

pub fn daily_roundtable_save(root: &Path, state_payload: Value) -> Result<Value, String> {
    if !state_payload.is_object() {
        return Err("每日探讨存档必须为 JSON 对象".to_owned());
    }
    let path = saios_dir(root).join("daily_roundtable.json");
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    write_json_atomic(&path, &state_payload)?;
    Ok(json!({ "ok": true, "path": path.to_string_lossy() }))
}

pub fn knowledge_list(root: &Path) -> Value {
    let store = ensure_knowledge(root);
    let total_words: usize = store.docs.iter().map(|d| d.words).sum();
    json!({
        "totalDocs": store.docs.len(),
        "totalWords": total_words,
        "docs": store.docs,
    })
}

fn sync_knowledge_md_once(root: &Path) {
    let marker = saios_dir(root).join(".knowledge-md-synced");
    if marker.exists() {
        return;
    }
    let store = ensure_knowledge(root);
    let md_dir = saios_dir(root).join("knowledge");
    for doc in &store.docs {
        let safe_name = clean_filename(&doc.title);
        if !safe_name.is_empty() && !md_dir.join(format!("{safe_name}.md")).exists() {
            write_knowledge_md(root, &doc.title, &doc.content);
        }
    }
    let _ = crate::write_text_atomic(&marker, "1\n");
}

pub fn knowledge_add_doc(
    root: &Path,
    title: &str,
    category: &str,
    content: &str,
    tags: Vec<String>,
) -> Result<Value, String> {
    if title.trim().is_empty() || content.trim().is_empty() {
        return Err("文档标题和正文不能为空".to_owned());
    }
    let path = knowledge_path(root);
    // Q5：读-改-写全程持锁（文件锁 + 进程内互斥）。
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_knowledge(root);
    let trimmed_content = content.trim().to_owned();
    let summary: String = trimmed_content.chars().take(120).collect();
    let doc = KnowledgeDoc {
        id: new_id("doc"),
        title: title.trim().to_owned(),
        category: if category.trim().is_empty() {
            "通用文档".to_owned()
        } else {
            category.trim().to_owned()
        },
        summary,
        content: trimmed_content.clone(),
        words: trimmed_content
            .chars()
            .filter(|c| !c.is_whitespace())
            .count(),
        tags,
        updated_at: now_secs(),
    };
    // 同名快照备份至 <data_root>/saios/knowledge/<name>.md 便于磁盘浏览
    let md_dir = saios_dir(root).join("knowledge");
    let _ = std::fs::create_dir_all(&md_dir);
    let safe_name = clean_filename(&doc.title);
    if !safe_name.is_empty() {
        let _ = crate::write_text_atomic(&md_dir.join(format!("{safe_name}.md")), &trimmed_content);
    }
    store.docs.insert(0, doc);
    write_json_atomic(&path, &store)?;
    Ok(knowledge_list(root))
}

pub fn knowledge_update_doc(
    root: &Path,
    id: &str,
    title: &str,
    category: &str,
    content: &str,
    tags: Vec<String>,
) -> Result<Value, String> {
    if title.trim().is_empty() || content.trim().is_empty() {
        return Err("文档标题和正文不能为空".to_owned());
    }
    let path = knowledge_path(root);
    // Q5：读-改-写全程持锁。
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store = ensure_knowledge(root);
    let doc = store
        .docs
        .iter_mut()
        .find(|d| d.id == id)
        .ok_or_else(|| "找不到该知识文档".to_owned())?;
    let trimmed_content = content.trim().to_owned();
    let old_safe = clean_filename(&doc.title);
    doc.title = title.trim().to_owned();
    doc.category = if category.trim().is_empty() {
        "通用文档".to_owned()
    } else {
        category.trim().to_owned()
    };
    doc.summary = trimmed_content.chars().take(120).collect();
    doc.content = trimmed_content.clone();
    doc.words = trimmed_content
        .chars()
        .filter(|c| !c.is_whitespace())
        .count();
    doc.tags = tags;
    doc.updated_at = now_secs();
    let new_safe = clean_filename(&doc.title);

    let md_dir = saios_dir(root).join("knowledge");
    let _ = std::fs::create_dir_all(&md_dir);
    if !old_safe.is_empty()
        && old_safe != new_safe
        && !store
            .docs
            .iter()
            .any(|d| clean_filename(&d.title) == old_safe)
    {
        let _ = std::fs::remove_file(md_dir.join(format!("{old_safe}.md")));
    }
    if !new_safe.is_empty() {
        let _ = crate::write_text_atomic(&md_dir.join(format!("{new_safe}.md")), &trimmed_content);
    }
    write_json_atomic(&path, &store)?;
    Ok(knowledge_list(root))
}

pub fn knowledge_delete_doc(root: &Path, id: &str) -> Result<Value, String> {
    {
        let _guard = store_mutex().lock();
        let path = knowledge_path(root);
        // Q5：跨进程文件锁与 store_mutex 叠加。
        let _file = crate::store_lock::FileLock::acquire(&path)?;
        let mut store = ensure_knowledge(root);
        let removed_safe_names: Vec<String> = store
            .docs
            .iter()
            .filter(|d| d.id == id)
            .map(|d| clean_filename(&d.title))
            .filter(|s| !s.is_empty())
            .collect();
        store.docs.retain(|d| d.id != id);
        let md_dir = saios_dir(root).join("knowledge");
        for safe_name in removed_safe_names {
            if !store
                .docs
                .iter()
                .any(|d| clean_filename(&d.title) == safe_name)
            {
                let _ = std::fs::remove_file(md_dir.join(format!("{safe_name}.md")));
            }
        }
        write_json_atomic(&path, &store)?;
    }
    Ok(knowledge_list(root))
}

/// 把查询切成「整词 + 中文 2-gram」混合词元（问题 15）。
///
/// 空白分词只对英文有效；中文问句「知识库怎么检索」会整句当一个词，
/// 必然 0 命中。补充 CJK 相邻两字组（2-gram）后，单字/双字词、短语都能
/// 部分匹配，命中数作为相关度分数。
fn search_terms(query: &str) -> Vec<String> {
    let mut terms: Vec<String> = query
        .split_whitespace()
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let compact: String = query.chars().filter(|c| !c.is_whitespace()).collect();
    let chars: Vec<char> = compact.chars().collect();
    for pair in chars.windows(2) {
        let both_cjk = pair.iter().all(|c| {
            let v = *c as u32;
            (0x4E00..=0x9FFF).contains(&v) || (0x3400..=0x4DBF).contains(&v)
        });
        if both_cjk {
            let gram: String = pair.iter().collect();
            if !terms.contains(&gram) {
                terms.push(gram);
            }
        }
    }
    terms
}

/// 命中位置上下文摘要（问题 15）：围绕第一个命中的词元取前后文，
/// 不再永远截正文前 260 字。
fn hit_snippet(content: &str, terms: &[String]) -> String {
    let chars: Vec<char> = content.chars().collect();
    let mut hit_pos: Option<usize> = None;
    for t in terms {
        let t_chars: Vec<char> = t.chars().collect();
        if t_chars.is_empty() {
            continue;
        }
        for start in 0..chars.len().saturating_sub(t_chars.len() - 1) {
            if chars[start..start + t_chars.len()] == t_chars[..] {
                hit_pos = Some(start);
                break;
            }
        }
        if hit_pos.is_some() {
            break;
        }
    }
    const WINDOW: usize = 260;
    match hit_pos {
        Some(pos) => {
            let start = pos.saturating_sub(WINDOW / 3);
            let end = (start + WINDOW).min(chars.len());
            let mut s: String = chars[start..end].iter().collect();
            if start > 0 {
                s = format!("…{s}");
            }
            if end < chars.len() {
                s.push('…');
            }
            s
        }
        None => chars.iter().take(WINDOW).collect(),
    }
}

pub(crate) fn search_knowledge_snippets(
    root: &Path,
    query: &str,
    limit: usize,
) -> Vec<(String, String)> {
    let terms = search_terms(query);
    let store = ensure_knowledge(root);
    let mut scored: Vec<(usize, String, String)> = Vec::new();
    for doc in store.docs {
        let hay =
            format!("{} {} {}", doc.title, doc.tags.join(" "), doc.content).to_ascii_lowercase();
        let score = if terms.is_empty() {
            1
        } else {
            terms.iter().filter(|t| hay.contains(t.as_str())).count()
        };
        if score > 0 {
            let snippet = hit_snippet(&doc.content, &terms);
            scored.push((score.max(1), doc.title, snippet));
        }
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored
        .into_iter()
        .take(limit)
        .map(|(_, t, s)| (t, s))
        .collect()
}

pub fn knowledge_ask_rag(
    root: &Path,
    question: &str,
    model: Option<&str>,
) -> Result<Value, String> {
    if question.trim().is_empty() {
        return Err("请输入检索问题".to_owned());
    }
    let hits = search_knowledge_snippets(root, question, 4);
    let context = if hits.is_empty() {
        "（知识库中暂无直接匹配片段，请基于通用工程知识回答并提醒补充文档）".to_owned()
    } else {
        hits.iter()
            .map(|(t, s)| format!("【{t}】\n{s}"))
            .collect::<Vec<_>>()
            .join("\n\n")
    };
    let sys =
        "你是云章知识库检索助手。请优先引用提供的本地知识片段准确作答，在结尾注明引用的文档标题。";
    let res = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: sys.to_owned(),
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: format!("知识库检索上下文：\n{context}\n\n问题：{question}"),
            },
        ],
        None,
        model,
        Some(2048),
        Some(0.3),
    )?;
    Ok(json!({
        "answer": res.content,
        "citations": hits.into_iter().map(|(t, s)| json!({ "title": t, "snippet": s })).collect::<Vec<_>>(),
        "model": res.model,
        "latencyMs": res.latency_ms,
    }))
}

/// 基于真实知识库、小说/角色、DSH 技能与 MCP 工具构建动态知识图谱。
pub fn knowledge_graph(root: &Path) -> Value {
    let docs = ensure_knowledge(root).docs;
    let novels = ensure_novels(root).books;
    let chars = ensure_characters(root).items;
    let skills = dsh_bridge::list_dsh_skills(root);
    let mcp = dsh_bridge::mcp_governance_state(root, None);

    let mut nodes: Vec<Value> = Vec::new();
    let mut edges: Vec<Value> = Vec::new();
    let mut seen_nodes = BTreeSet::new();

    let push_node = |nodes: &mut Vec<Value>,
                     seen: &mut BTreeSet<String>,
                     id: &str,
                     label: &str,
                     kind: &str,
                     summary: &str| {
        if seen.insert(id.to_owned()) {
            nodes.push(json!({
                "id": id,
                "label": label,
                "kind": kind,
                "summary": summary,
            }));
        }
    };

    push_node(
        &mut nodes,
        &mut seen_nodes,
        "core:saios",
        "云章 saiOS 中枢",
        "Concept",
        "本地创作工作台与 DSH Harness 统一内核",
    );
    push_node(
        &mut nodes,
        &mut seen_nodes,
        "core:dsh",
        "DeepSeek Harness",
        "Process",
        "本地 DSH 运行时（Skills / Sessions / Tool Normalizer / SDK）",
    );
    edges.push(json!({
        "source": "core:saios",
        "target": "core:dsh",
        "relation": "integrates",
    }));

    for d in docs.iter().take(12) {
        let nid = format!("doc:{}", d.id);
        push_node(
            &mut nodes,
            &mut seen_nodes,
            &nid,
            &d.title,
            "Concept",
            &d.summary,
        );
        edges.push(json!({
            "source": nid,
            "target": "core:saios",
            "relation": "stored_in",
        }));
    }

    for b in novels.iter().take(6) {
        let nid = format!("book:{}", b.id);
        push_node(
            &mut nodes,
            &mut seen_nodes,
            &nid,
            &b.title,
            "Event",
            &b.summary,
        );
        edges.push(json!({
            "source": nid,
            "target": "core:saios",
            "relation": "authored_in",
        }));
    }

    for c in chars.iter().take(8) {
        let nid = format!("char:{}", c.id);
        push_node(
            &mut nodes,
            &mut seen_nodes,
            &nid,
            &c.name,
            "Person",
            &c.role,
        );
        if let Some(first_book) = novels.first() {
            edges.push(json!({
                "source": nid,
                "target": format!("book:{}", first_book.id),
                "relation": "appears_in",
            }));
        }
    }

    if let Some(skill_arr) = skills.get("items").and_then(|v| v.as_array()) {
        for sk in skill_arr.iter().take(10) {
            let sid = sk.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let sname = sk.get("name").and_then(|v| v.as_str()).unwrap_or(sid);
            let sdesc = sk.get("description").and_then(|v| v.as_str()).unwrap_or("");
            let nid = format!("skill:{sid}");
            push_node(&mut nodes, &mut seen_nodes, &nid, sname, "Process", sdesc);
            edges.push(json!({
                "source": nid,
                "target": "core:dsh",
                "relation": "registered_skill",
            }));
        }
    }

    if let Some(tool_arr) = mcp.get("tools").and_then(|v| v.as_array()) {
        for tl in tool_arr.iter().take(8) {
            let tname = tl.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let server = tl.get("server").and_then(|v| v.as_str()).unwrap_or("");
            let nid = format!("tool:{tname}");
            push_node(&mut nodes, &mut seen_nodes, &nid, tname, "Tool", server);
            edges.push(json!({
                "source": nid,
                "target": "core:dsh",
                "relation": "normalized_by",
            }));
        }
    }

    let node_count = nodes.len();
    let edge_count = edges.len();
    json!({
        "nodes": nodes,
        "edges": edges,
        "stats": {
            "entities": node_count,
            "links": edge_count,
            "facts": docs.len() + novels.len() + chars.len(),
        }
    })
}

// ── 7. 资源管理聚合与安全清理 ──────────────────────────────────────────

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceItemView {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub path: String,
    pub bytes: u64,
    pub modified_at: u64,
    pub removable: bool,
}

fn collect_files_in(dir: &Path, kind: &str, removable: bool, out: &mut Vec<ResourceItemView>) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in rd.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let Ok(meta) = p.metadata() else {
            continue;
        };
        let modified_at = meta
            .modified()
            .ok()
            .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_owned();
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if kind == "video" && ext != "mp4" && ext != "webm" && ext != "mov" {
            continue;
        }
        out.push(ResourceItemView {
            id: p.display().to_string(),
            name,
            kind: kind.to_owned(),
            path: p.display().to_string(),
            bytes: meta.len(),
            modified_at,
            removable,
        });
    }
}

pub fn resources_overview(root: &Path) -> Value {
    resources_overview_paged(root, 0, 200, None)
}

/// 问题 14：资源列表分页读取。统计独立于分页（始终全量聚合）；
/// `offset/limit` 控制条目窗口，`kind` 过滤类型；不传参数时保持旧行为
/// （前 200 项），旧调用方零改动。
pub fn resources_overview_paged(
    root: &Path,
    offset: usize,
    limit: usize,
    kind: Option<&str>,
) -> Value {
    sync_knowledge_md_once(root);
    let mut items = Vec::new();
    collect_files_in(&root.join("assets"), "image", true, &mut items);
    collect_files_in(&root.join("videos"), "video", true, &mut items);
    collect_files_in(&saios_dir(root).join("knowledge"), "doc", true, &mut items);
    if let Some(dsh) = dsh_bridge::dsh_home() {
        collect_files_in(
            &dsh.join("dsh-imagegen").join("images"),
            "dsh-image",
            false,
            &mut items,
        );
    }

    items.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));

    let mut image_bytes = 0u64;
    let mut video_bytes = 0u64;
    let mut doc_bytes = 0u64;
    let mut doc_count = 0usize;
    for item in &items {
        match item.kind.as_str() {
            "image" | "dsh-image" => image_bytes += item.bytes,
            "video" => video_bytes += item.bytes,
            _ => {
                doc_bytes += item.bytes;
                doc_count += 1;
            }
        }
    }
    let kind_counts = {
        let mut m = std::collections::BTreeMap::new();
        for item in &items {
            *m.entry(item.kind.clone()).or_insert(0usize) += 1;
        }
        m
    };
    let prompts_state = local_prompts::state(root);
    let favorites_count = prompts_state
        .get("favorites")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    let filtered: Vec<_> = items
        .iter()
        .filter(|it| kind.map(|k| it.kind == k).unwrap_or(true))
        .collect();
    let window: Vec<_> = filtered
        .iter()
        .skip(offset)
        .take(limit.max(1))
        .map(|it| (**it).clone())
        .collect();
    let total_bytes = image_bytes + video_bytes + doc_bytes;
    json!({
        "totalItems": items.len(),
        "totalBytes": total_bytes,
        "breakdown": {
            "imageBytes": image_bytes,
            "videoBytes": video_bytes,
            "docBytes": doc_bytes,
            "docsCount": doc_count,
            "promptsCount": favorites_count,
        },
        "kindCounts": kind_counts,
        "offset": offset,
        "limit": limit.max(1),
        "filteredTotal": filtered.len(),
        "hasMore": offset + window.len() < filtered.len(),
        "items": window,
    })
}

pub fn resources_delete_item(root: &Path, path_str: &str) -> Result<Value, String> {
    let assets_dir = root.join("assets");
    let videos_dir = root.join("videos");
    let docs_dir = saios_dir(root).join("knowledge");
    let p = Path::new(path_str);
    let canonical = std::fs::canonicalize(p).map_err(|_| "文件不存在".to_owned())?;
    let allowed = [&assets_dir, &videos_dir, &docs_dir].iter().any(|dir| {
        std::fs::canonicalize(dir)
            .map(|c| canonical.starts_with(c))
            .unwrap_or(false)
    });
    if !allowed {
        return Err("只能删除云章本地资产/视频/知识文件".to_owned());
    }
    let is_knowledge_doc = canonical
        .parent()
        .map(|parent| {
            std::fs::canonicalize(&docs_dir)
                .map(|c| parent == c)
                .unwrap_or(false)
        })
        .unwrap_or(false);
    std::fs::remove_file(&canonical).map_err(|e| format!("删除失败：{e}"))?;

    // 问题 13：删除知识 md 文件必须同步删除知识库里的文档记录——
    // 否则 sync_knowledge_md_once 会按 JSON 里的正文把文件原样重建，
    // 「文件删了、知识库/RAG 还能读到」且下次 overview 文件又回来了。
    if is_knowledge_doc {
        let stem = canonical
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_owned();
        if !stem.is_empty() {
            let kpath = knowledge_path(root);
            let _guard = store_mutex().lock();
            let _file = crate::store_lock::FileLock::acquire(&kpath)?;
            let mut store = ensure_knowledge(root);
            store.docs.retain(|d| clean_filename(&d.title) != stem);
            write_json_atomic(&kpath, &store)?;
        }
    }
    Ok(resources_overview(root))
}

// ── 8. Agent OS 监督级别与审批账本 ─────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentOsStore {
    supervision: BTreeMap<String, String>,
    paused: BTreeSet<String>,
    approvals: Vec<Value>,
    /// User-managed persistent Bot definitions. Runtime run state remains in DialogueRun.
    #[serde(default)]
    bots: Vec<AgentBotProfile>,
    /// 审批单消费记录（Q2）：谁在哪次执行用了哪张单，只追加、审计用。
    #[serde(default)]
    usages: Vec<ApprovalUsage>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentBotProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub instructions: String,
    pub routing_keywords: Vec<String>,
    pub model: Option<String>,
    pub skill_id: Option<String>,
    /// Allowed runtime surfaces. Empty on legacy profiles means all existing surfaces.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed_workflows: Vec<String>,
    /// Optional exact-name allowlist for the built-in dialogue tool registry.
    /// Missing/None inherits the global dialogue tool set; Some([]) denies all.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed_dialogue_tools: Option<Vec<String>>,
    /// Exact-name allowlist for the guarded DSH SDK runner. Missing legacy values deny all.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed_dsh_tools: Vec<String>,
    pub enabled: bool,
    pub updated_at: u64,
}

fn agent_os_path(root: &Path) -> PathBuf {
    saios_dir(root).join("agent-os.json")
}

pub fn agent_bots_list(root: &Path) -> Value {
    let path = agent_os_path(root);
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let _file = crate::store_lock::FileLock::acquire(&path).ok();
    let store: AgentOsStore = read_json_or(&path);
    let total = store.bots.len();
    let enabled = store.bots.iter().filter(|bot| bot.enabled).count();
    json!({
        "items": store.bots,
        "total": total,
        "enabled": enabled,
    })
}

pub fn agent_bot_profile(root: &Path, bot_id: &str) -> Option<AgentBotProfile> {
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    agent_bot_profile_while_locked(root, bot_id)
}

pub(crate) fn agent_bot_handoff_targets(root: &Path, source_bot_id: &str) -> Vec<AgentBotProfile> {
    let path = agent_os_path(root);
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let _file = crate::store_lock::FileLock::acquire(&path).ok();
    let store: AgentOsStore = read_json_or(&path);
    store
        .bots
        .into_iter()
        .filter(|bot| bot.enabled && bot.id != source_bot_id && bot_allows_workflow(bot, "text"))
        .collect()
}

pub(crate) fn agent_bot_profile_while_locked(root: &Path, bot_id: &str) -> Option<AgentBotProfile> {
    let path = agent_os_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path).ok();
    let store: AgentOsStore = read_json_or(&path);
    store.bots.into_iter().find(|bot| bot.id == bot_id)
}

pub fn agent_bot_profile_save(
    root: &Path,
    bot_id: Option<&str>,
    name: &str,
    description: &str,
    instructions: &str,
    routing_keywords: &[String],
    model: Option<&str>,
    skill_id: Option<&str>,
) -> Result<Value, String> {
    let name = name.trim();
    let description = description.trim();
    let instructions = instructions.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err("Bot 名称不能为空，且不能超过 60 个字符".to_owned());
    }
    if description.chars().count() > 240 {
        return Err("Bot 简介不能超过 240 个字符".to_owned());
    }
    if instructions.is_empty() || instructions.chars().count() > 12_000 {
        return Err("Bot 工作指令不能为空，且不能超过 12000 个字符".to_owned());
    }
    let mut keywords = Vec::new();
    for raw in routing_keywords.iter().take(30) {
        let keyword = raw.trim();
        if keyword.is_empty() {
            continue;
        }
        if keyword.chars().count() > 40 {
            return Err("单个专长关键词不能超过 40 个字符".to_owned());
        }
        let normalized = keyword.to_lowercase();
        if !keywords
            .iter()
            .any(|existing: &String| existing.to_lowercase() == normalized)
        {
            keywords.push(keyword.to_owned());
        }
    }
    if routing_keywords.len() > 30 {
        return Err("每个 Bot 最多配置 30 个专长关键词".to_owned());
    }
    let model = model.map(str::trim).filter(|value| !value.is_empty());
    if model.is_some_and(|value| value.chars().count() > 180) {
        return Err("默认模型标识过长".to_owned());
    }
    let skill_id = skill_id.map(str::trim).filter(|value| !value.is_empty());
    if let Some(skill) = skill_id {
        if load_skill_prompt_text_in(root, skill).is_none() {
            return Err(format!("技能「{skill}」不存在或已停用"));
        }
    }
    let id = match bot_id.map(str::trim).filter(|value| !value.is_empty()) {
        Some(id)
            if id.starts_with("bot-")
                && id.len() <= 48
                && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') =>
        {
            id.to_owned()
        }
        Some(_) => return Err("Bot ID 格式无效".to_owned()),
        None => new_id("bot"),
    };

    let path = agent_os_path(root);
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store: AgentOsStore = read_json_or(&path);
    if let Some(existing) = store.bots.iter_mut().find(|bot| bot.id == id) {
        existing.name = name.to_owned();
        existing.description = description.to_owned();
        existing.instructions = instructions.to_owned();
        existing.routing_keywords = keywords;
        existing.model = model.map(str::to_owned);
        existing.skill_id = skill_id.map(str::to_owned);
        existing.updated_at = now_secs();
    } else {
        if bot_id.is_some_and(|value| !value.trim().is_empty()) {
            return Err("要编辑的 Bot 不存在".to_owned());
        }
        store.bots.insert(
            0,
            AgentBotProfile {
                id,
                name: name.to_owned(),
                description: description.to_owned(),
                instructions: instructions.to_owned(),
                routing_keywords: keywords,
                model: model.map(str::to_owned),
                skill_id: skill_id.map(str::to_owned),
                allowed_workflows: vec!["text".to_owned(), "image".to_owned(), "video".to_owned()],
                allowed_dialogue_tools: None,
                allowed_dsh_tools: Vec::new(),
                enabled: true,
                updated_at: now_secs(),
            },
        );
    }
    write_json_atomic(&path, &store)?;
    let total = store.bots.len();
    Ok(json!({ "items": store.bots, "total": total }))
}

pub fn agent_bot_set_enabled(root: &Path, bot_id: &str, enabled: bool) -> Result<Value, String> {
    let path = agent_os_path(root);
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store: AgentOsStore = read_json_or(&path);
    let bot = store
        .bots
        .iter_mut()
        .find(|bot| bot.id == bot_id)
        .ok_or_else(|| "Bot 不存在".to_owned())?;
    bot.enabled = enabled;
    bot.updated_at = now_secs();
    write_json_atomic(&path, &store)?;
    let total = store.bots.len();
    Ok(json!({ "items": store.bots, "total": total }))
}

/// Restrict a Bot to explicit dialogue/media workflows. An empty list is rejected so callers
/// cannot accidentally turn a malformed preference into an implicit allow-all profile.
pub fn agent_bot_set_workflows(
    root: &Path,
    bot_id: &str,
    allowed_workflows: &[String],
) -> Result<Value, String> {
    let supported = ["text", "image", "video"];
    if allowed_workflows.is_empty() {
        return Err("至少保留一种 Bot 工作流能力".to_owned());
    }
    let mut normalized = Vec::new();
    for raw in allowed_workflows {
        let workflow = raw.trim().to_ascii_lowercase();
        if !supported.contains(&workflow.as_str()) {
            return Err(format!("不支持的 Bot 工作流能力：{raw}"));
        }
        if !normalized.contains(&workflow) {
            normalized.push(workflow);
        }
    }
    let path = agent_os_path(root);
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store: AgentOsStore = read_json_or(&path);
    let bot = store
        .bots
        .iter_mut()
        .find(|bot| bot.id == bot_id)
        .ok_or_else(|| "Bot 不存在".to_owned())?;
    bot.allowed_workflows = normalized;
    bot.updated_at = now_secs();
    write_json_atomic(&path, &store)?;
    let total = store.bots.len();
    Ok(json!({ "items": store.bots, "total": total }))
}

/// Override the built-in dialogue tools a Bot may use. None inherits the global policy;
/// Some([]) explicitly denies every registered dialogue tool.
pub fn agent_bot_set_dialogue_tools(
    root: &Path,
    bot_id: &str,
    allowed_dialogue_tools: Option<&[String]>,
) -> Result<Value, String> {
    let available = crate::dialogue_agent::tool_registry();
    let mut normalized = Vec::new();
    if let Some(tools) = allowed_dialogue_tools {
        for raw in tools {
            let name = raw.trim();
            if name.is_empty() {
                return Err("对话工具名不能为空".to_owned());
            }
            if !available.iter().any(|tool| tool.name == name) {
                return Err(format!("未注册的对话工具：{name}"));
            }
            if !normalized.iter().any(|value| value == name) {
                normalized.push(name.to_owned());
            }
        }
    }

    let path = agent_os_path(root);
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store: AgentOsStore = read_json_or(&path);
    let bot = store
        .bots
        .iter_mut()
        .find(|bot| bot.id == bot_id)
        .ok_or_else(|| "Bot 不存在".to_owned())?;
    bot.allowed_dialogue_tools = allowed_dialogue_tools.map(|_| normalized);
    bot.updated_at = now_secs();
    write_json_atomic(&path, &store)?;
    let total = store.bots.len();
    Ok(json!({ "items": store.bots, "total": total }))
}

pub(crate) fn agent_bot_allows_dialogue_tool(bot: &AgentBotProfile, tool_name: &str) -> bool {
    bot.allowed_dialogue_tools
        .as_ref()
        .is_none_or(|allowed| allowed.iter().any(|name| name == tool_name))
}

/// Store only the v1 DSH tools whose file access can be bounded to workspace_root().
/// An empty list is valid and means the Bot cannot call DSH tools.
pub fn agent_bot_set_dsh_tools(
    root: &Path,
    bot_id: &str,
    allowed_dsh_tools: &[String],
) -> Result<Value, String> {
    const SUPPORTED: &[&str] = &["read", "read_image", "write", "edit"];
    let mut normalized = Vec::new();
    for raw in allowed_dsh_tools {
        let name = raw.trim();
        if name.is_empty() {
            return Err("DSH 工具名不能为空".to_owned());
        }
        if !SUPPORTED.contains(&name) {
            return Err(format!("当前不允许配置此 DSH 工具：{name}"));
        }
        if !normalized.iter().any(|value| value == name) {
            normalized.push(name.to_owned());
        }
    }

    let path = agent_os_path(root);
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store: AgentOsStore = read_json_or(&path);
    let bot = store
        .bots
        .iter_mut()
        .find(|bot| bot.id == bot_id)
        .ok_or_else(|| "Bot 不存在".to_owned())?;
    bot.allowed_dsh_tools = normalized;
    bot.updated_at = now_secs();
    write_json_atomic(&path, &store)?;
    let total = store.bots.len();
    Ok(json!({ "items": store.bots, "total": total }))
}

pub(crate) fn agent_bot_allows_dsh_tool(bot: &AgentBotProfile, tool_name: &str) -> bool {
    bot.allowed_dsh_tools.iter().any(|name| name == tool_name)
}

/// Deterministic router: score configured keywords and return one enabled specialist.
pub fn agent_bot_auto_route(root: &Path, prompt: &str) -> Option<AgentBotProfile> {
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    agent_bot_auto_route_while_locked(root, prompt)
}

pub(crate) fn agent_bot_auto_route_while_locked(
    root: &Path,
    prompt: &str,
) -> Option<AgentBotProfile> {
    let prompt = prompt.to_lowercase();
    if prompt.trim().is_empty() {
        return None;
    }
    let path = agent_os_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path).ok();
    let store: AgentOsStore = read_json_or(&path);
    store
        .bots
        .into_iter()
        .filter(|bot| bot.enabled && !bot.routing_keywords.is_empty())
        .filter_map(|bot| {
            let matches = bot
                .routing_keywords
                .iter()
                .filter(|keyword| prompt.contains(&keyword.to_lowercase()))
                .collect::<Vec<_>>();
            let score: usize = matches
                .iter()
                .map(|keyword| 10 + keyword.chars().count().min(20))
                .sum();
            (score > 0).then_some((score, bot))
        })
        .max_by(|(score_a, bot_a), (score_b, bot_b)| {
            score_a.cmp(score_b).then_with(|| bot_b.id.cmp(&bot_a.id))
        })
        .map(|(_, bot)| bot)
}

pub(crate) fn bot_allows_workflow(bot: &AgentBotProfile, workflow: &str) -> bool {
    bot.allowed_workflows.is_empty()
        || bot
            .allowed_workflows
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(workflow))
}

pub(crate) fn agent_bot_apply_media_guidance(
    bot: &AgentBotProfile,
    workflow: &str,
    user_prompt: &str,
) -> String {
    let description: String = bot.description.chars().take(240).collect();
    let instructions: String = bot.instructions.chars().take(800).collect();
    let workflow_name = match workflow {
        "image" => "图像",
        "video" => "视频",
        _ => "创作",
    };
    format!(
        "{user_prompt}\n\n[云章 Bot {workflow_name}创作指导，仅用于理解本次用户需求]\nBot：{}\n职责：{}\n角色指令：{}\n请优先遵循用户当前明确的画面/动作要求。",
        bot.name, description, instructions
    )
}

pub(crate) fn agent_bot_prompt_mentions_bot(prompt: &str, bot: &AgentBotProfile) -> bool {
    let prompt = prompt.to_lowercase();
    let marker = format!("@{}", bot.name.to_lowercase());
    if marker.len() <= 1 {
        return false;
    }
    let mut offset = 0;
    while offset < prompt.len() {
        let Some(relative) = prompt[offset..].find(&marker) else {
            return false;
        };
        let start = offset + relative;
        let end = start + marker.len();
        let boundary_ok = prompt[end..]
            .chars()
            .next()
            .map(|ch| ch.is_whitespace() || "，,。.!！?？;；:：/|、)]}»".contains(ch))
            .unwrap_or(true);
        if boundary_ok {
            return true;
        }
        // `@` is ASCII, so advancing one byte from the match start is a UTF-8 boundary.
        offset = start + 1;
    }
    false
}

/// Resolve an explicit @Bot handoff first, then the conversation's bound Bot or its
/// deterministic keyword route. This only chooses the current turn's owner; it does not
/// create another thread, task ledger, or parallel run.
pub fn agent_bot_select_for_workflow(
    root: &Path,
    prompt: &str,
    preferred_agent_id: Option<&str>,
    workflow: &str,
) -> Result<Option<AgentBotProfile>, String> {
    let _guard = store_mutex().lock().unwrap_or_else(|e| e.into_inner());
    agent_bot_select_for_workflow_while_locked(root, prompt, preferred_agent_id, workflow)
}

pub(crate) fn agent_bot_select_for_workflow_while_locked(
    root: &Path,
    prompt: &str,
    preferred_agent_id: Option<&str>,
    workflow: &str,
) -> Result<Option<AgentBotProfile>, String> {
    let workflow = workflow.trim().to_ascii_lowercase();
    if !["text", "image", "video"].contains(&workflow.as_str()) {
        return Err(format!("不支持的 Bot 工作流：{workflow}"));
    }

    let path = agent_os_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let store: AgentOsStore = read_json_or(&path);
    let mentioned: Vec<&AgentBotProfile> = store
        .bots
        .iter()
        .filter(|bot| agent_bot_prompt_mentions_bot(prompt, bot))
        .collect();
    if mentioned.len() > 1 {
        let names = mentioned
            .iter()
            .map(|bot| bot.name.as_str())
            .collect::<Vec<_>>()
            .join("、");
        return Err(format!(
            "BOT_HANDOFF_AMBIGUOUS::一条消息只能交给一个 Bot，请只保留一个目标：{names}"
        ));
    }

    let selected = if let Some(bot) = mentioned.first().copied() {
        if !bot.enabled {
            return Err(format!(
                "BOT_UNAVAILABLE::Bot「{}」已停用，无法接手本轮",
                bot.name
            ));
        }
        Some(bot.clone())
    } else {
        match preferred_agent_id
            .map(str::trim)
            .filter(|id| !id.is_empty())
        {
            Some("auto") => store
                .bots
                .iter()
                .filter(|bot| bot.enabled && !bot.routing_keywords.is_empty())
                .filter(|bot| bot_allows_workflow(bot, &workflow))
                .filter_map(|bot| {
                    let matches = bot
                        .routing_keywords
                        .iter()
                        .filter(|keyword| prompt.to_lowercase().contains(&keyword.to_lowercase()))
                        .collect::<Vec<_>>();
                    let score: usize = matches
                        .iter()
                        .map(|keyword| 10 + keyword.chars().count().min(20))
                        .sum();
                    (score > 0).then_some((score, bot))
                })
                .max_by(|(score_a, bot_a), (score_b, bot_b)| {
                    score_a.cmp(score_b).then_with(|| bot_b.id.cmp(&bot_a.id))
                })
                .map(|(_, bot)| bot.clone()),
            Some(id) => Some(
                store
                    .bots
                    .iter()
                    .find(|bot| bot.id == id)
                    .filter(|bot| bot.enabled)
                    .cloned()
                    .ok_or_else(|| format!("BOT_UNAVAILABLE::Bot「{id}」不存在或已停用"))?,
            ),
            None => None,
        }
    };

    if let Some(bot) = &selected {
        if !bot_allows_workflow(bot, &workflow) {
            return Err(format!(
                "BOT_WORKFLOW_DENIED::Bot「{}」未开放「{}」工作流，请切换 Bot 或调整能力范围",
                bot.name, workflow
            ));
        }
    }
    Ok(selected)
}

pub fn agent_os_overview(root: &Path, runs_value: Option<&Value>) -> Value {
    let store: AgentOsStore = read_json_or(&agent_os_path(root));
    let mcp = dsh_bridge::mcp_governance_state(root, None);
    let dsh = dsh_bridge::collect_dsh_status();
    let total_calls = mcp["summary"]["totalIntercepted"].as_u64().unwrap_or(0);
    let failed_calls = mcp["summary"]["healedFailed"].as_u64().unwrap_or(0);
    let runs_count = runs_value
        .and_then(|v| v.get("total").and_then(|x| x.as_u64()))
        .or_else(|| {
            runs_value.and_then(|v| {
                v.get("runs")
                    .and_then(|x| x.as_array())
                    .map(|a| a.len() as u64)
            })
        })
        .unwrap_or(0);

    let definitions = [
        (
            "decision-agent",
            "Decision Agent",
            "L2",
            "路由与模型策略决策",
            "MSN-0001",
        ),
        (
            "learning-agent",
            "Learning Agent",
            "L3",
            "DSH 技能与工具自愈",
            "DSH-TN-01",
        ),
        (
            "planner-agent",
            "Planner Agent",
            "L1",
            "Harness DAG 长程规划",
            "HARNESS-DAG",
        ),
        (
            "media-agent",
            "Media Studio Agent",
            "L2",
            "图像 / 分镜 / 视频管线",
            "MEDIA-8792",
        ),
    ];

    let agents: Vec<Value> = definitions
        .into_iter()
        .map(|(id, name, level, role, mission)| {
            let sup = store
                .supervision
                .get(id)
                .cloned()
                .unwrap_or_else(|| if id == "learning-agent" { "Autonomous" } else { "Monitored" }.to_owned());
            let is_paused = store.paused.contains(id);
            let executed = match id {
                "learning-agent" => total_calls,
                "planner-agent" => runs_count,
                "decision-agent" => (total_calls / 4).max(1),
                _ => runs_count / 2 + 12,
            };
            let denied = if id == "learning-agent" { failed_calls } else { 0 };
            let approved = executed.saturating_sub(denied);
            json!({
                "id": id,
                "name": name,
                "level": level,
                "role": role,
                "mission": mission,
                "status": if is_paused { "Paused" } else if dsh.magpie_online { "Active" } else { "Standby" },
                "supervision": sup,
                "paused": is_paused,
                "health": if denied > 5 { 94 } else { 99 },
                "latencyMs": if dsh.magpie_online { 14 } else { 42 },
                "executed": executed,
                "approved": approved,
                "denied": denied,
                "maxActionsPerMin": if level == "L3" { 120 } else { 60 },
            })
        })
        .collect();

    let pending_approvals: Vec<Value> = store
        .approvals
        .iter()
        .filter(|a| {
            a.get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("pending")
                == "pending"
        })
        .cloned()
        .collect();

    json!({
        "agents": agents,
        "pendingApprovals": pending_approvals,
        "recentApprovals": store.approvals.iter().take(12).cloned().collect::<Vec<_>>(),
        "dshConnected": dsh.magpie_online || dsh.dsh_home_exists,
        "harnessRuns": runs_count,
    })
}

pub fn agent_os_submit_approval(
    root: &Path,
    agent_id: &str,
    action: &str,
    risk: &str,
) -> Result<Value, String> {
    if action.trim().is_empty() {
        return Err("审批动作描述不能为空".to_owned());
    }
    let path = agent_os_path(root);
    // Q5：读-改-写全程持锁（此前完全没锁，与 resolve/set_supervision 并发会互相覆盖）。
    let _guard = store_mutex().lock();
    let file_lock = crate::store_lock::FileLock::acquire(&path)?;
    let mut store: AgentOsStore = read_json_or(&path);
    let entry = json!({
        "id": new_id("apr"),
        "agentId": agent_id,
        "action": action.trim(),
        "risk": if risk.trim().is_empty() { "medium" } else { risk.trim() },
        "status": "pending",
        "createdAt": now_secs(),
        "resolvedAt": 0,
    });
    store.approvals.insert(0, entry);
    store.approvals.truncate(60);
    let result = write_json_atomic(&path, &store);
    drop(file_lock);
    result?;
    Ok(agent_os_overview(root, None))
}

pub fn agent_os_resolve_approval(
    root: &Path,
    approval_id: &str,
    approved: bool,
) -> Result<Value, String> {
    {
        let _guard = store_mutex().lock();
        let path = agent_os_path(root);
        // Q5：跨进程文件锁与 store_mutex 叠加（http_bridge 与桌面端是两个进程）。
        let _file = crate::store_lock::FileLock::acquire(&path)?;
        let mut store: AgentOsStore = read_json_or(&path);
        let item = store
            .approvals
            .iter_mut()
            .find(|a| a.get("id").and_then(|v| v.as_str()) == Some(approval_id))
            .ok_or_else(|| "审批单不存在".to_owned())?;
        item["status"] = json!(if approved { "approved" } else { "denied" });
        item["resolvedAt"] = json!(now_secs());
        write_json_atomic(&path, &store)?;
    }
    Ok(agent_os_overview(root, None))
}

/// 审批单被某次执行消费的记录（Q2）。
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApprovalUsage {
    agent_id: String,
    approval_id: String,
    used_at: u64,
}

/// 取某个 agent 的监督配置。默认：learning-agent 自主，其余受监控。
fn supervision_of(store: &AgentOsStore, agent_id: &str) -> &'static str {
    match store.supervision.get(agent_id).map(String::as_str) {
        Some("Autonomous") => "Autonomous",
        Some("Monitored") => "Monitored",
        Some("Supervised") => "Supervised",
        Some("Manual") => "Manual",
        Some(_) => "Monitored",
        None => {
            if agent_id == "learning-agent" {
                "Autonomous"
            } else {
                "Monitored"
            }
        }
    }
}

/// 执行前闸门（Q2）：暂停 / 审批约束**真实作用于执行入口**。
///
/// 语义（与前端 Operator 页的监督级别一致）：
/// - `paused`（已暂停接单）→ 拒绝执行；
/// - `Manual` → 必须先在 UI 里创建审批单并批准，这里原子地消费一张 pending 审批单
///   （status: pending → consumed，带 usedAt），其它入口拿不到同一张单；
/// - `Supervised` → 高风险动作同样要消费审批单；本入口只接受显式审批，低风险动作放行；
/// - `Monitored` / `Autonomous` → 放行。
///
/// 全程持 store_mutex + 跨进程文件锁，读-判-消费一次完成（桌面端与 saios-server 竞争安全）。
pub fn agent_os_gate(
    root: &Path,
    agent_id: &str,
    action: &str,
    high_risk: bool,
) -> Result<(), String> {
    let path = agent_os_path(root);
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store: AgentOsStore = read_json_or(&path);

    if store.paused.contains(agent_id) {
        return Err(format!(
            "智能体「{agent_id}」已暂停接单，执行被拦截（可到 Agent OS 页恢复）"
        ));
    }
    let sup = supervision_of(&store, agent_id);
    let needs_approval = match sup {
        "Manual" => true,
        "Supervised" => high_risk,
        _ => false,
    };
    if !needs_approval {
        return Ok(());
    }

    // Manual / Supervised：消费一张属于该 agent、且**已被批准**的审批单
    // （pending = 还没批，denied = 已拒绝，都不放行）。
    let item = store
        .approvals
        .iter_mut()
        .find(|a| {
            a.get("agentId").and_then(|v| v.as_str()) == Some(agent_id)
                && a.get("status").and_then(|v| v.as_str()) == Some("approved")
        })
        .ok_or_else(|| {
            format!(
                "智能体「{agent_id}」监督级别为 {sup}，动作「{action}」需要先创建并批准一张审批单（Agent OS 页）"
            )
        })?;
    let approval_id = item
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_owned();
    item["status"] = json!("consumed");
    item["usedAt"] = json!(now_secs());
    item["usedFor"] = json!(action.trim());
    store.usages.push(ApprovalUsage {
        agent_id: agent_id.to_owned(),
        approval_id,
        used_at: now_secs(),
    });
    store.usages.truncate(200);
    write_json_atomic(&path, &store)?;
    Ok(())
}

/// 对照当前 MCP 禁用清单检查本轮记录。返回错误时不交付该轮结果。
pub fn agent_os_audit_disabled_tools(root: &Path, tool_names: &[String]) -> Result<(), String> {
    if tool_names.is_empty() {
        return Ok(());
    }
    let policy_path = saios_dir(root).join("mcp-policies.json");
    let policies: crate::dsh_bridge::McpPoliciesSnapshot = read_json_or(&policy_path);
    let hit: Vec<&String> = tool_names
        .iter()
        .filter(|name| policies.disabled_tools.contains(*name))
        .collect();
    if hit.is_empty() {
        return Ok(());
    }
    Err(format!(
        "本回合记录了已被禁用的 MCP 工具（{}），结果不予交付。",
        hit.iter()
            .map(|s| s.as_str())
            .collect::<Vec<_>>()
            .join("、")
    ))
}

pub fn agent_os_set_supervision(
    root: &Path,
    agent_id: &str,
    supervision: Option<&str>,
    paused: Option<bool>,
) -> Result<Value, String> {
    {
        let _guard = store_mutex().lock();
        let path = agent_os_path(root);
        // Q5：跨进程文件锁与 store_mutex 叠加。
        let _file = crate::store_lock::FileLock::acquire(&path)?;
        let mut store: AgentOsStore = read_json_or(&path);
        if let Some(sup) = supervision {
            let valid = matches!(sup, "Autonomous" | "Monitored" | "Supervised" | "Manual");
            if !valid {
                return Err("不支持的监督级别".to_owned());
            }
            store
                .supervision
                .insert(agent_id.to_owned(), sup.to_owned());
        }
        if let Some(p) = paused {
            if p {
                store.paused.insert(agent_id.to_owned());
            } else {
                store.paused.remove(agent_id);
            }
        }
        write_json_atomic(&path, &store)?;
    }
    Ok(agent_os_overview(root, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let p =
            std::env::temp_dir().join(format!("yz-saios-{tag}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn user_bots_persist_route_by_keywords_and_bind_model_to_dialogue() {
        let root = temp_root("dynamic-bots");
        let specialist = agent_bot_profile_save(
            &root,
            None,
            "视频分镜师",
            "把创意整理为可执行分镜",
            "优先给出镜头、景别与动作节奏。",
            &["视频".to_owned(), "分镜".to_owned()],
            Some("provider/video-model"),
            None,
        )
        .unwrap();
        let specialist_id = specialist["items"][0]["id"].as_str().unwrap().to_owned();

        let other = agent_bot_profile_save(
            &root,
            None,
            "文案师",
            "负责短文案",
            "输出简洁、可发布的中文文案。",
            &["文案".to_owned()],
            None,
            None,
        )
        .unwrap();
        let other_id = other["items"][0]["id"].as_str().unwrap().to_owned();

        assert_eq!(
            agent_bot_auto_route(&root, "把这个视频分镜规划一下")
                .unwrap()
                .id,
            specialist_id
        );
        assert_eq!(
            agent_bot_auto_route(&root, "写一条文案").unwrap().id,
            other_id
        );
        let listed = agent_bots_list(&root);
        assert_eq!(listed["total"].as_u64(), Some(2));

        let created =
            dialogue_create_for_agent(&root, Some("分镜 Bot"), None, Some(&specialist_id)).unwrap();
        let bound = created["threads"]
            .as_array()
            .unwrap()
            .iter()
            .find(|thread| thread["id"] == created["createdId"])
            .unwrap();
        assert_eq!(bound["agentId"].as_str(), Some(specialist_id.as_str()));
        assert_eq!(bound["routedBotId"].as_str(), Some(specialist_id.as_str()));
        assert_eq!(bound["model"].as_str(), Some("provider/video-model"));

        agent_bot_set_enabled(&root, &specialist_id, false).unwrap();
        assert!(agent_bot_auto_route(&root, "做一个视频分镜").is_none());
        assert_eq!(agent_bots_list(&root)["enabled"].as_u64(), Some(1));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn bot_dsh_tool_allowlist_defaults_closed_and_rejects_unbounded_tools() {
        let root = temp_root("bot-dsh-tools");
        let saved = agent_bot_profile_save(
            &root,
            None,
            "本地文件助手",
            "只处理项目文件",
            "读取工作区文件并总结。",
            &[],
            None,
            None,
        )
        .unwrap();
        let bot_id = saved["items"][0]["id"].as_str().unwrap().to_owned();
        let bot = agent_bot_profile(&root, &bot_id).unwrap();
        assert!(bot.allowed_dsh_tools.is_empty());

        let rejected = agent_bot_set_dsh_tools(&root, &bot_id, &["pwsh".to_owned()]);
        assert!(rejected.unwrap_err().contains("不允许配置"));

        let configured = agent_bot_set_dsh_tools(
            &root,
            &bot_id,
            &["read".to_owned(), "read".to_owned(), "write".to_owned()],
        )
        .unwrap();
        let bot = configured["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == bot_id)
            .unwrap();
        assert_eq!(bot["allowedDshTools"], serde_json::json!(["read", "write"]));

        let cleared = agent_bot_set_dsh_tools(&root, &bot_id, &[]).unwrap();
        let bot = cleared["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == bot_id)
            .unwrap();
        assert!(bot.get("allowedDshTools").is_none());

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 问题 15 回归：中文整句问句（无空格）能命中知识文档，且摘要围绕命中位置
    /// 而不是永远截正文开头。
    #[test]
    fn chinese_query_recalls_docs_and_snippet_centers_on_hit() {
        let root = temp_root("zh-search");
        let filler = "这是一段很长的铺垫文字。".repeat(30);
        let answer = "分镜视频的导出格式是 MP4，编码 H.264。";
        knowledge_add_doc(
            &root,
            "视频导出说明",
            "使用说明",
            &format!("{filler}{answer}"),
            vec!["视频".to_owned()],
        )
        .unwrap();

        let hits = search_knowledge_snippets(&root, "导出格式是什么", 5);
        assert!(!hits.is_empty(), "中文问句应当命中文档：{hits:?}");
        let (_, snippet) = &hits[0];
        assert!(
            snippet.contains("导出格式"),
            "摘要应围绕命中位置而非正文开头：{snippet}"
        );

        // 纯英文/空格分词路径不回归。
        let en_hits = search_knowledge_snippets(&root, "视频", 5);
        assert!(!en_hits.is_empty(), "单词命中不应回归：{en_hits:?}");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn stores_roundtrip_dialogue_novel_character_comic_music_knowledge() {
        let root = temp_root("roundtrip");
        let dlg = dialogue_create(&root, Some("测试会话"), Some("auto/glm-5.3-flash")).unwrap();
        assert!(dlg["threads"].as_array().unwrap().len() >= 2);

        let books = novel_save(
            &root,
            NovelBook {
                id: String::new(),
                title: "星海测试录".to_owned(),
                genre: "科幻".to_owned(),
                summary: "摘要".to_owned(),
                target_words: 50_000,
                updated_at: 0,
                chapters: vec![NovelChapter {
                    id: String::new(),
                    title: "第1章".to_owned(),
                    outline: "引子".to_owned(),
                    content: "你好世界".to_owned(),
                    words: 0,
                    updated_at: 0,
                    ..Default::default()
                }],
                world_rules: vec![NovelWorldRule {
                    id: "wr_1".to_owned(),
                    category: "规则".to_owned(),
                    title: "跃迁限制".to_owned(),
                    content: "每次跃迁需冷却 12 小时".to_owned(),
                    ..Default::default()
                }],
                style_memory: vec!["避免说教腔".to_owned()],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(books["books"][0]["chapters"][0]["words"].as_u64(), Some(4));
        assert_eq!(
            books["books"][0]["chapters"][0]["volume"].as_str(),
            Some("第一卷")
        );
        assert_eq!(
            books["books"][0]["worldRules"][0]["title"].as_str(),
            Some("跃迁限制")
        );
        assert_eq!(
            books["books"][0]["styleMemory"][0].as_str(),
            Some("避免说教腔")
        );

        let chars = character_list(&root);
        assert!(!chars["items"].as_array().unwrap().is_empty());

        let comics = comic_list(&root);
        assert!(!comics["projects"].as_array().unwrap().is_empty());

        let music = music_list(&root);
        assert!(!music["tracks"].as_array().unwrap().is_empty());

        let k_after = knowledge_add_doc(
            &root,
            "部署笔记",
            "运维",
            "测试正文内容",
            vec!["test".to_owned()],
        )
        .unwrap();
        assert!(k_after["totalDocs"].as_u64().unwrap() >= 3);
        let md_dir = saios_dir(&root).join("knowledge");
        assert!(md_dir.join("部署笔记.md").is_file());
        let doc_id = k_after["docs"][0]["id"].as_str().unwrap().to_owned();
        let k_updated = knowledge_update_doc(
            &root,
            &doc_id,
            "部署笔记 v2",
            "运维",
            "更新后正文内容",
            vec!["v2".to_owned()],
        )
        .unwrap();
        assert_eq!(k_updated["docs"][0]["title"].as_str(), Some("部署笔记 v2"));
        let expected_v2 = format!("{}.md", clean_filename("部署笔记 v2"));
        assert!(!md_dir.join("部署笔记.md").exists());
        assert!(md_dir.join(&expected_v2).is_file());
        let _ = knowledge_delete_doc(&root, &doc_id).unwrap();
        assert!(!md_dir.join(&expected_v2).exists());
        let ov = resources_overview(&root);
        assert_eq!(ov["breakdown"]["docsCount"].as_u64(), Some(2));
        assert!(ov["breakdown"]["docBytes"].as_u64().unwrap() > 0);

        let fresh_ov = temp_root("ov-seed");
        assert_eq!(
            resources_overview(&fresh_ov)["breakdown"]["docsCount"].as_u64(),
            Some(2)
        );
        let _ = std::fs::remove_dir_all(&fresh_ov);

        let graph = knowledge_graph(&root);
        assert!(graph["stats"]["entities"].as_u64().unwrap() >= 4);

        let tid = dlg["createdId"].as_str().unwrap().to_owned();
        let renamed = dialogue_rename(&root, &tid, "重构命名会话").unwrap();
        assert!(
            renamed["threads"]
                .as_array()
                .unwrap()
                .iter()
                .any(|t| t["title"].as_str() == Some("重构命名会话"))
        );

        let comic_id = comics["projects"][0]["id"].as_str().unwrap().to_owned();
        let _ = comic_save(
            &root,
            ComicProject {
                id: String::new(),
                title: "第二本漫".to_owned(),
                style: "日系".to_owned(),
                updated_at: 0,
                panels: vec![],
                source_work_key: None,
                source_version: None,
                bound_character_id: None,
            },
        )
        .unwrap();
        let after_del_comic = comic_delete(&root, &comic_id).unwrap();
        assert!(!after_del_comic["projects"].as_array().unwrap().is_empty());

        let apr =
            agent_os_submit_approval(&root, "planner-agent", "执行自动化流水线", "medium").unwrap();
        let pending = apr["pendingApprovals"].as_array().unwrap();
        assert_eq!(pending.len(), 1);
        let aid = pending[0]["id"].as_str().unwrap().to_owned();
        let resolved = agent_os_resolve_approval(&root, &aid, true).unwrap();
        assert!(resolved["pendingApprovals"].as_array().unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    /// Q2：监督闸门真实约束执行入口 —— 暂停拒执行、Manual 要审批单、单次消费不重用。
    #[test]
    fn agent_os_gate_blocks_paused_and_consumes_approval_once() {
        let root = temp_root("gate");
        // Monitored（默认）：放行。
        agent_os_gate(&root, "planner-agent", "engine_start", true).expect("Monitored 默认应放行");

        // 暂停：任何执行被拒。
        agent_os_set_supervision(&root, "planner-agent", None, Some(true)).unwrap();
        let err = agent_os_gate(&root, "planner-agent", "engine_start", true).unwrap_err();
        assert!(err.contains("已暂停"), "暂停时应拒绝：{err}");

        // 恢复 + Manual：没有审批单 → 拒。
        agent_os_set_supervision(&root, "planner-agent", Some("Manual"), Some(false)).unwrap();
        let err = agent_os_gate(&root, "planner-agent", "engine_start", true).unwrap_err();
        assert!(err.contains("审批单"), "Manual 无审批单应拒绝：{err}");

        // 提交 + 批准 → 闸门放行，且这张单被消费（第二遍再拒）。
        let apr = agent_os_submit_approval(&root, "planner-agent", "下单跑流水线", "high").unwrap();
        let aid = apr["pendingApprovals"].as_array().unwrap()[0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        agent_os_resolve_approval(&root, &aid, true).unwrap();
        agent_os_gate(&root, "planner-agent", "engine_start", true).expect("批准后应放行");
        let err = agent_os_gate(&root, "planner-agent", "engine_start", true).unwrap_err();
        assert!(err.contains("审批单"), "审批单只能用一次：{err}");

        // 拒绝掉的审批单（denied）不能被闸门消费。
        let apr2 = agent_os_submit_approval(&root, "planner-agent", "再试一次", "high").unwrap();
        let aid2 = apr2["pendingApprovals"].as_array().unwrap()[0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        agent_os_resolve_approval(&root, &aid2, false).unwrap();
        let err = agent_os_gate(&root, "planner-agent", "engine_start", true).unwrap_err();
        assert!(err.contains("审批单"), "denied 单不应可消费：{err}");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// Q2：事后核账 —— 被禁用的 MCP 工具出现在回合内，核账判负。
    #[test]
    fn audit_disabled_tools_reports_disabled_hits() {
        let root = temp_root("audit");
        let _ = crate::dsh_bridge::toggle_mcp_tool(&root, "computer", false);
        let ok = agent_os_audit_disabled_tools(&root, &["write_text".to_owned()]);
        assert!(ok.is_ok(), "未禁用工具应放行");
        let err =
            agent_os_audit_disabled_tools(&root, &["computer".to_owned(), "read_text".to_owned()])
                .unwrap_err();
        assert!(err.contains("computer"), "应点名被禁工具：{err}");
        assert!(
            err.contains("不予交付") || err.contains("Unsupported"),
            "必须如实说明事后核账判负：{err}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resource_delete_refuses_paths_outside_data_root() {
        let root = temp_root("res-sec");
        let outside =
            std::env::temp_dir().join(format!("outside-{}.txt", uuid::Uuid::new_v4().simple()));
        std::fs::write(&outside, b"keep-me").unwrap();
        let err = resources_delete_item(&root, &outside.display().to_string()).unwrap_err();
        assert!(err.contains("只能删除"));
        assert!(outside.exists());
        let _ = std::fs::remove_file(&outside);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sync_knowledge_md_backfills_empty_dir_and_respects_delete() {
        let root = temp_root("res-sync");
        // 1. Seed knowledge.json, then wipe .md dir so dir exists empty (simulating pre-backfill install).
        let _ = knowledge_list(&root);
        let md_dir = saios_dir(&root).join("knowledge");
        let _ = std::fs::remove_dir_all(&md_dir);
        std::fs::create_dir_all(&md_dir).unwrap();
        let _ = std::fs::remove_file(saios_dir(&root).join(".knowledge-md-synced"));

        let ov = resources_overview(&root);
        assert!(ov["breakdown"]["docsCount"].as_u64().unwrap_or(0) >= 2);
        let doc_item = ov["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["kind"].as_str() == Some("doc"))
            .expect("should backfill knowledge doc md");
        let doc_path = doc_item["path"].as_str().unwrap().to_owned();

        // 2. Deleting an exported .md item must not immediately resurrect on next overview.
        let after_del = resources_delete_item(&root, &doc_path).unwrap();
        let still_there = after_del["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["path"].as_str() == Some(doc_path.as_str()));
        assert!(!still_there, "deleted .md must stay deleted");

        // 3. 问题 13 回归：知识库 JSON 里的对应文档记录必须同步删除，
        //    且再次 overview（触发 md 回填）也不会重建该文件。
        let stem = std::path::Path::new(&doc_path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_owned();
        let docs_after = knowledge_list(&root)["docs"].as_array().unwrap().clone();
        assert!(
            !docs_after
                .iter()
                .any(|d| clean_filename(d["title"].as_str().unwrap_or("")) == stem),
            "知识库记录应随 md 删除同步清理"
        );
        let ov2 = resources_overview(&root);
        assert!(
            !ov2["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["path"].as_str() == Some(doc_path.as_str())),
            "overview 不得按旧 JSON 记录重建已删除的 md"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_all_items_does_not_resurrect_seed_data() {
        let root = temp_root("no-resurrect");

        // Deleting all seeded knowledge docs must keep docs empty on subsequent reads.
        let k_init = knowledge_list(&root);
        let k_ids: Vec<String> = k_init["docs"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|d| d["id"].as_str().map(str::to_owned))
            .collect();
        assert!(!k_ids.is_empty());
        for id in k_ids {
            let _ = knowledge_delete_doc(&root, &id).unwrap();
        }
        assert_eq!(knowledge_list(&root)["docs"].as_array().unwrap().len(), 0);

        // Same across character, comic, music, novel, and dialogue stores.
        let c_ids: Vec<String> = character_list(&root)["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c["id"].as_str().map(str::to_owned))
            .collect();
        for id in c_ids {
            let _ = character_delete(&root, &id).unwrap();
        }
        assert_eq!(character_list(&root)["items"].as_array().unwrap().len(), 0);

        let cmc_ids: Vec<String> = comic_list(&root)["projects"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|p| p["id"].as_str().map(str::to_owned))
            .collect();
        for id in cmc_ids {
            let _ = comic_delete(&root, &id).unwrap();
        }
        assert_eq!(comic_list(&root)["projects"].as_array().unwrap().len(), 0);

        let mus_ids: Vec<String> = music_list(&root)["tracks"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["id"].as_str().map(str::to_owned))
            .collect();
        for id in mus_ids {
            let _ = music_delete(&root, &id).unwrap();
        }
        assert_eq!(music_list(&root)["tracks"].as_array().unwrap().len(), 0);

        let book_ids: Vec<String> = novel_list(&root)["books"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|b| b["id"].as_str().map(str::to_owned))
            .collect();
        for id in book_ids {
            let _ = novel_delete(&root, &id).unwrap();
        }
        assert_eq!(novel_list(&root)["books"].as_array().unwrap().len(), 0);

        for t in dialogue_list(&root).threads {
            let _ = dialogue_delete(&root, &t.id).unwrap();
        }
        assert_eq!(dialogue_list(&root).threads.len(), 0);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn novel_canon_credibility_filtering_and_longform_stress_roundtrip() {
        let root = std::env::temp_dir().join(format!("yuncai_novel_stress_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        let chapters: Vec<NovelChapter> = (1..=100)
            .map(|i| NovelChapter {
                id: format!("ch_{i}"),
                title: format!("第 {i} 章 试炼与伏笔"),
                outline: format!("第{i}章因果推进"),
                content: "主角林澈在天枢城展开调查并记录了关键线索。".repeat(20),
                words: 0,
                updated_at: 0,
                volume: format!("第 {} 卷", (i - 1) / 25 + 1),
                status: if i <= 80 {
                    "canon".to_owned()
                } else {
                    "draft".to_owned()
                },
                pov: "林澈".to_owned(),
                summary: format!("第{i}章摘要"),
                scene_beats: vec![format!("节拍{i}-A"), format!("节拍{i}-B")],
                revisions: Vec::new(),
            })
            .collect();

        let character_states: Vec<NovelCharacterState> = (1..=22)
            .map(|i| NovelCharacterState {
                id: format!("cs_{i}"),
                name: format!("角色{i}"),
                role: "核心角色".to_owned(),
                current_state: if i == 22 {
                    "待确认状态".to_owned()
                } else {
                    format!("状态{i}")
                },
                knowledge_boundary: format!("第15章前不知秘密{i}"),
                canon_status: if i == 22 {
                    "pending".to_owned()
                } else {
                    "confirmed".to_owned()
                },
                confidence: if i == 22 {
                    "inferred".to_owned()
                } else {
                    "fact".to_owned()
                },
                source_chapter: "第 1 章 试炼与伏笔".to_owned(),
                version: 1,
                state_timeline: vec![NovelCharacterTimeSlice {
                    id: format!("ts_{i}"),
                    chapter_title: "第 15 章 试炼与伏笔".to_owned(),
                    time_label: "第15日".to_owned(),
                    state_change: "获得关键信物".to_owned(),
                    knowledge_change: "得知幕后真相".to_owned(),
                }],
                ..Default::default()
            })
            .collect();

        let foreshadows: Vec<NovelForeshadow> = (1..=52)
            .map(|i| NovelForeshadow {
                id: format!("fs_{i}"),
                title: format!("伏笔线索{i}"),
                setup_chapter: format!("第 {i} 章"),
                status: "planted".to_owned(),
                note: "待回收".to_owned(),
                canon_status: if i == 52 {
                    "deprecated".to_owned()
                } else {
                    "confirmed".to_owned()
                },
                confidence: "fact".to_owned(),
                version: 1,
                ..Default::default()
            })
            .collect();

        let saved = novel_save(
            &root,
            NovelBook {
                id: "stress_book".to_owned(),
                title: "长篇压力测试录".to_owned(),
                genre: "奇幻".to_owned(),
                summary: "100章长篇测试".to_owned(),
                target_words: 300_000,
                updated_at: 0,
                chapters,
                world_rules: vec![
                    NovelWorldRule {
                        id: "wr_ok".to_owned(),
                        category: "规则".to_owned(),
                        title: "已确认铁律".to_owned(),
                        content: "灵力不可逆流".to_owned(),
                        canon_status: "confirmed".to_owned(),
                        confidence: "fact".to_owned(),
                        version: 1,
                        ..Default::default()
                    },
                    NovelWorldRule {
                        id: "wr_pending".to_owned(),
                        category: "规则".to_owned(),
                        title: "待确认猜测规则".to_owned(),
                        content: "AI推测的规则".to_owned(),
                        canon_status: "pending".to_owned(),
                        confidence: "inferred".to_owned(),
                        version: 1,
                        ..Default::default()
                    },
                ],
                character_states,
                foreshadows,
                timeline: Vec::new(),
                style_memory: vec!["避免说教腔".to_owned()],
                ignored_critic_keys: vec!["第 10 章::有意留白".to_owned()],
                ai_stats: NovelAiStats::default(),
                model_routing: NovelModelRouting::default(),
                custom_workflows: Vec::new(),
                collab_members: Vec::new(),
            },
        )
        .unwrap();

        let loaded = saved["books"]
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["id"] == "stress_book")
            .unwrap();
        assert_eq!(loaded["chapters"].as_array().unwrap().len(), 100);
        assert_eq!(loaded["characterStates"].as_array().unwrap().len(), 22);
        assert_eq!(loaded["foreshadows"].as_array().unwrap().len(), 52);

        let (ctx, sources) =
            build_novel_canon_context(&root, Some("stress_book"), "第 50 章 试炼与伏笔");
        assert!(ctx.contains("已确认铁律"));
        assert!(!ctx.contains("待确认猜测规则"));
        assert!(!ctx.contains("待确认状态"));
        assert!(sources.iter().any(|s| s.contains("已确认铁律")));
        assert!(!sources.iter().any(|s| s.contains("待确认猜测规则")));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn novel_sync_merge_resolves_chapter_timestamps_and_preserves_revisions() {
        let root = std::env::temp_dir().join(format!("yuncai_sync_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();

        novel_save(
            &root,
            NovelBook {
                id: "sync_book_1".to_owned(),
                title: "本地书名".to_owned(),
                genre: "科幻".to_owned(),
                summary: "摘要".to_owned(),
                target_words: 10_000,
                updated_at: 100,
                chapters: vec![NovelChapter {
                    id: "ch_1".to_owned(),
                    title: "第1章".to_owned(),
                    content: "本地旧正文".to_owned(),
                    updated_at: 100,
                    revisions: vec![NovelRevision {
                        id: "rev_local".to_owned(),
                        created_at: 90,
                        label: "本地快照".to_owned(),
                        content: "本地旧正文".to_owned(),
                    }],
                    ..Default::default()
                }],
                ..Default::default()
            },
        )
        .unwrap();

        let remote_book = NovelBook {
            id: "sync_book_1".to_owned(),
            title: "远端更新书名".to_owned(),
            genre: "科幻".to_owned(),
            summary: "摘要".to_owned(),
            target_words: 10_000,
            updated_at: 9999999999,
            chapters: vec![
                NovelChapter {
                    id: "ch_1".to_owned(),
                    title: "第1章".to_owned(),
                    content: "远端最新正文".to_owned(),
                    updated_at: 9999999999,
                    revisions: vec![NovelRevision {
                        id: "rev_remote".to_owned(),
                        created_at: 95,
                        label: "远端快照".to_owned(),
                        content: "远端旧正文".to_owned(),
                    }],
                    ..Default::default()
                },
                NovelChapter {
                    id: "ch_2".to_owned(),
                    title: "第2章 远端新增".to_owned(),
                    content: "新章节内容".to_owned(),
                    updated_at: 9999999999,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };

        let merged = novel_sync_merge(&root, vec![remote_book]).unwrap();
        assert_eq!(merged["mergedCount"].as_u64(), Some(1));
        let books = merged["books"].as_array().unwrap();
        let synced = books.iter().find(|b| b["id"] == "sync_book_1").unwrap();
        assert_eq!(synced["title"].as_str(), Some("远端更新书名"));
        let chs = synced["chapters"].as_array().unwrap();
        assert_eq!(chs.len(), 2);
        assert_eq!(chs[0]["content"].as_str(), Some("远端最新正文"));
        assert_eq!(chs[0]["revisions"].as_array().unwrap().len(), 2);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn novel_save_preserves_unchanged_chapter_updated_at() {
        let root = std::env::temp_dir().join(format!("yuncai_ch_ts_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();

        let initial = NovelBook {
            id: "ts_book_1".to_owned(),
            title: "时间戳测试".to_owned(),
            genre: "科幻".to_owned(),
            updated_at: 1000,
            chapters: vec![
                NovelChapter {
                    id: "ch_1".to_owned(),
                    title: "第1章".to_owned(),
                    volume: "第一卷".to_owned(),
                    status: "draft".to_owned(),
                    content: "第一章原文".to_owned(),
                    updated_at: 1000,
                    ..Default::default()
                },
                NovelChapter {
                    id: "ch_2".to_owned(),
                    title: "第2章".to_owned(),
                    volume: "第一卷".to_owned(),
                    status: "draft".to_owned(),
                    content: "第二章原文".to_owned(),
                    updated_at: 1000,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        crate::novel_db::save_book(&root, &initial).unwrap();

        let mut modified = initial.clone();
        modified.chapters[0].content = "第一章修订后正文".to_owned();
        let saved = novel_save(&root, modified).unwrap();
        let book = saved["books"]
            .as_array()
            .unwrap()
            .iter()
            .find(|b| b["id"] == "ts_book_1")
            .unwrap();
        let chs = book["chapters"].as_array().unwrap();
        assert!(
            chs[0]["updatedAt"].as_u64().unwrap() > 1000,
            "已修改章节应刷新 updatedAt"
        );
        assert_eq!(
            chs[1]["updatedAt"].as_u64(),
            Some(1000),
            "未修改章节必须保留原 updatedAt，避免破坏多端同步和最近章节判断"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn scene_aware_canon_recalls_character_14_in_15_character_novel() {
        let root =
            std::env::temp_dir().join(format!("yuncai_canon_recall_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();

        let mut chars = Vec::new();
        for idx in 1..=15 {
            let name = if idx == 14 {
                "墨长青".to_owned()
            } else {
                format!("配角{idx:02}")
            };
            chars.push(NovelCharacterState {
                id: format!("cs_{idx}"),
                name,
                role: if idx == 14 { "暗影剑客" } else { "路人" }.to_owned(),
                current_state: format!("状态{idx}"),
                knowledge_boundary: format!("未知{idx}"),
                canon_status: "confirmed".to_owned(),
                ..Default::default()
            });
        }
        let book = NovelBook {
            id: "canon_book_1".to_owned(),
            title: "长篇防吃设定测试".to_owned(),
            genre: "玄幻".to_owned(),
            summary: "测试长篇超过十个角色时的场景精准召回。".to_owned(),
            chapters: vec![NovelChapter {
                id: "ch_2".to_owned(),
                title: "第 2 章 剑客现身".to_owned(),
                pov: "墨长青".to_owned(),
                outline: "墨长青在古渡口拦下商队。".to_owned(),
                content: "雾气散开，墨长青按住剑柄站在石桥尽头。".to_owned(),
                ..Default::default()
            }],
            character_states: chars,
            ..Default::default()
        };
        crate::novel_db::save_book(&root, &book).unwrap();

        let (ctx, sources) = build_novel_canon_context_for_scene(
            &root,
            Some("canon_book_1"),
            "第 2 章 剑客现身",
            "墨长青在古渡口拦下商队。",
            "雾气散开，墨长青按住剑柄站在石桥尽头。",
            Some("把墨长青的出手写得更干脆"),
        );

        assert!(
            ctx.contains("墨长青"),
            "第 14 号角色墨长青在本章出场，必须优先召回不能被前 10 人截断：\n{ctx}"
        );
        assert!(
            sources
                .iter()
                .any(|s| s.contains("出场人物（精准命中）：墨长青")),
            "来源溯源应标明精准命中：{sources:?}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn video_project_save_returns_exact_saved_id_monotonic_revision_and_keeps_duplicate_titles_isolated()
     {
        let root = std::env::temp_dir().join(format!("yuncai_vidp_save_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();

        let rec_a = VideoProjectRecord {
            id: String::new(),
            title: "同名纯爱快闪".to_owned(),
            source_project_id: Some("proj-a".to_owned()),
            source_work_key: Some("novel:n1".to_owned()),
            source_hash: Some("hash-a".to_owned()),
            kind: Some("autocut".to_owned()),
            ..Default::default()
        };
        let res_a = video_project_save(&root, rec_a).unwrap();
        let id_a = res_a["savedId"].as_str().unwrap().to_owned();
        assert!(id_a.starts_with("vidp-"));
        assert_eq!(res_a["savedRevision"].as_u64(), Some(1));

        let rec_b = VideoProjectRecord {
            id: String::new(),
            title: "同名纯爱快闪".to_owned(),
            source_project_id: Some("proj-b".to_owned()),
            kind: Some("autocut".to_owned()),
            ..Default::default()
        };
        let res_b = video_project_save(&root, rec_b).unwrap();
        let id_b = res_b["savedId"].as_str().unwrap().to_owned();
        assert_ne!(id_a, id_b, "同名工程必须分配并保留彼此独立的 ID");
        assert_eq!(res_b["savedRevision"].as_u64(), Some(1));

        // 再次保存 A 时（不带来源字段），必须返回同一 savedId、递增 revision 且保留来源字段
        let update_a = VideoProjectRecord {
            id: id_a.clone(),
            title: "同名纯爱快闪".to_owned(),
            kind: Some("autocut".to_owned()),
            revision: 1,
            ..Default::default()
        };
        let res_a2 = video_project_save(&root, update_a).unwrap();
        assert_eq!(res_a2["savedId"].as_str(), Some(id_a.as_str()));
        assert_eq!(res_a2["savedRevision"].as_u64(), Some(2));
        assert_eq!(
            res_a2["project"]["sourceProjectId"].as_str(),
            Some("proj-a")
        );
        assert_eq!(
            res_a2["project"]["sourceWorkKey"].as_str(),
            Some("novel:n1")
        );
        assert_eq!(res_a2["project"]["sourceHash"].as_str(), Some("hash-a"));

        let listed = video_project_list(&root);
        let arr = listed["projects"].as_array().unwrap();
        assert_eq!(arr.len(), 2);

        let empty_rt = daily_roundtable_load(&root);
        assert_eq!(empty_rt["exists"].as_bool(), Some(false));
        let rt_payload = json!({
            "comrades": [],
            "threads": [{ "id": "rt-test-1", "title": "每日思考持久化测试" }],
            "activeThreadId": "rt-test-1"
        });
        let saved_rt = daily_roundtable_save(&root, rt_payload.clone()).unwrap();
        assert_eq!(saved_rt["ok"].as_bool(), Some(true));
        let loaded_rt = daily_roundtable_load(&root);
        assert_eq!(loaded_rt["exists"].as_bool(), Some(true));
        assert_eq!(
            loaded_rt["state"]["activeThreadId"].as_str(),
            Some("rt-test-1")
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
