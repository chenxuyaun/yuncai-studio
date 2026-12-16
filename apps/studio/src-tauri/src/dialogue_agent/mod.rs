//! 云章对话中枢智能体运行时（项目上下文驱动、工具契约、单次审批、可恢复执行与可治理记忆）。
//!
//! 设计原则：
//! 1. 所有项目/作品读取严格按显式绑定的 `project_id` / `work_key` 隔离，绝不跨项目混用记忆或资料。
//! 2. 工具采用显式白名单 + JSON Schema 校验；写操作必须经用户单次作用域审批票据确认后执行。
//! 3. 所有运行状态（计划、步骤检查点、工具调用、审批票据、产物引用、脱敏 trace）原子持久化到 `dialogue_runs.json`。
//! 4. 写入后必须经过 `verify_work_reopenable` 核验可重新打开，才允许标记为 `artifact_verified`。

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use image::GenericImageView as _;

use crate::design_db;
use crate::dsh_bridge::{
    ChatMessageInput, chat_complete_v2_blocking, chat_complete_v2_blocking_with_images,
    chat_complete_v2_stream_with_images, load_skill_prompt_text_in, read_json_or, saios_dir,
    write_json_atomic,
};
use crate::job_store::JobStore;
use crate::saios_store::{
    self, CharacterCard, ComicPanel, ComicProject, DialogueMessage, DialogueStore, MusicSection,
    MusicTrack, NovelBook, NovelChapter, NovelCharacterState, NovelRevision, VideoClipDraft,
    VideoProjectRecord, character_list, character_save, comic_list, comic_save,
    ensure_dialogue_store, knowledge_list, music_list, music_save, new_id, novel_list, novel_save,
    now_secs, store_mutex, video_project_list, video_project_save,
};

mod types;
pub use types::*;
mod registry;
pub use registry::*;
mod context;
pub use context::*;
mod readonly_tools;
use readonly_tools::*;
mod write_tools;
use write_tools::*;
mod memory;
pub use memory::*;
mod pipelines;
use pipelines::*;
mod send_prepared;
use send_prepared::*;
mod run_lifecycle;
pub use run_lifecycle::*;

fn dialogue_run_bot_id(root: &Path, run_id: &str) -> Option<String> {
    let store: DialogueRunStore = read_json_or(&runs_path(root));
    store
        .runs
        .into_iter()
        .find(|run| run.run_id == run_id)
        .and_then(|run| run.bot_id)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueStreamEvent {
    pub seq: u64,
    pub stream_id: String,
    pub run_id: String,
    pub thread_id: String,
    pub message_id: String,
    pub event_type: String, // "started" | "stage" | "delta" | "completed" | "stopped" | "error"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_delta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used_streaming: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
}

struct StreamSession {
    cancel: Arc<AtomicBool>,
    events: Vec<DialogueStreamEvent>,
    next_seq: u64,
    done: bool,
    sink: Option<Arc<dyn Fn(&DialogueStreamEvent) + Send + Sync>>,
    /// 归属信息：页面重进时按会话查回仍在跑的流（`dialogue_agent_streams_active`）。
    thread_id: String,
    run_id: String,
    message_id: String,
    created_at: u64,
}

fn stream_registry() -> &'static Mutex<HashMap<String, StreamSession>> {
    static REG: OnceLock<Mutex<HashMap<String, StreamSession>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 已结束的流只在注册表里留一段时间供补拉，避免长会话把内存堆满。
const STREAM_RETENTION_SECS: u64 = 600;

fn prune_finished_streams(map: &mut HashMap<String, StreamSession>) {
    let now = now_secs();
    map.retain(|_, sess| !sess.done || now.saturating_sub(sess.created_at) < STREAM_RETENTION_SECS);
}

fn push_stream_event(stream_id: &str, mut ev: DialogueStreamEvent) {
    let sink_opt = {
        let Ok(mut map) = stream_registry().lock() else {
            return;
        };
        let Some(sess) = map.get_mut(stream_id) else {
            return;
        };
        sess.next_seq += 1;
        ev.seq = sess.next_seq;
        if matches!(ev.event_type.as_str(), "completed" | "stopped" | "error") {
            sess.done = true;
        }
        sess.events.push(ev.clone());
        sess.sink.clone()
    };
    if let Some(sink) = sink_opt {
        sink(&ev);
    }
}

pub fn dialogue_agent_send_stream_poll(stream_id: &str, since_seq: u64) -> Value {
    let Ok(map) = stream_registry().lock() else {
        return json!({ "events": [], "done": true });
    };
    let Some(sess) = map.get(stream_id) else {
        return json!({ "events": [], "done": true, "missing": true });
    };
    let events: Vec<&DialogueStreamEvent> =
        sess.events.iter().filter(|e| e.seq > since_seq).collect();
    json!({
        "events": events,
        "done": sess.done,
    })
}

pub fn dialogue_agent_send_stream_stop(stream_id: &str) -> Result<Value, String> {
    let Ok(map) = stream_registry().lock() else {
        return Err("流式会话注册表被占用".to_owned());
    };
    let Some(sess) = map.get(stream_id) else {
        return Err("流式会话不存在或已结束".to_owned());
    };
    sess.cancel.store(true, Ordering::SeqCst);
    Ok(json!({ "stopping": true, "streamId": stream_id }))
}

/// 仍在生成中的流（可按会话过滤）：页面重进/切回会话时续接，不必重新发一轮。
///
/// 只报告本进程内真实存在且未结束的流；进程重启后注册表为空，调用方应据此
/// 回退到「已保存状态 + 状态未知」，而不是假装还在生成。
pub fn dialogue_agent_streams_active(thread_id: Option<&str>) -> Value {
    let Ok(mut map) = stream_registry().lock() else {
        return json!({ "streams": [] });
    };
    prune_finished_streams(&mut map);
    let wanted = thread_id.map(str::trim).filter(|s| !s.is_empty());
    let streams: Vec<Value> = map
        .iter()
        .filter(|(_, sess)| !sess.done && wanted.is_none_or(|tid| sess.thread_id == tid))
        .map(|(stream_id, sess)| {
            json!({
                "streamId": stream_id,
                "threadId": sess.thread_id,
                "runId": sess.run_id,
                "messageId": sess.message_id,
                "lastSeq": sess.next_seq,
                "createdAt": sess.created_at,
            })
        })
        .collect();
    json!({ "streams": streams })
}

// ── 主协调器入口：发送、审批、取消、对账、采纳、记忆 ──────────────────────

struct StreamCtx {
    stream_id: String,
    msg_id: String,
    cancel: Arc<AtomicBool>,
}

struct PreparedSend {
    selected_model: String,
    effective_skill: Option<String>,
    selected_bot: Option<saios_store::AgentBotProfile>,
    handoff_from_bot_id: Option<String>,
    handoff_parent_run_id: Option<String>,
    handoff_depth: u32,
    transient_bot_handoff: bool,
    bound_pid: Option<String>,
    bound_wk: Option<String>,
    history_msgs: Vec<ChatMessageInput>,
    vision_images: Vec<std::path::PathBuf>,
    clean_idem: Option<String>,
    threads_after_user: Vec<crate::saios_store::DialogueThread>,
}

#[allow(clippy::too_many_arguments)]
fn prepare_dialogue_send(
    root: &Path,
    run_id: &str,
    thread_id: &str,
    user_text: &str,
    model_override: Option<&str>,
    skill_id: Option<&str>,
    project_id_override: Option<&str>,
    work_key_override: Option<&str>,
    attached_images: &[String],
    idempotency_key: Option<&str>,
    append_user: bool,
) -> Result<Result<PreparedSend, Value>, String> {
    if user_text.is_empty() && attached_images.is_empty() {
        return Err("INVALID_INPUT::请输入消息内容".to_owned());
    }
    let clean_idem = idempotency_key
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    // 幂等检查一：接收台账（请求已被收下、可能还在生成，runs 里还没有记录）
    if let Some(ref ikey) = clean_idem {
        if let Some(hit) = idem_lookup(root, thread_id, ikey) {
            let dstore = ensure_dialogue_store(root);
            return Ok(Err(json!({
                "idempotentHit": true,
                "runId": hit.run_id,
                "note": "同一请求 ID 已经被接收，未重复提交",
                "threads": dstore.threads,
            })));
        }
    }

    // 幂等检查二：已完成/进行中的运行记录（相同 idempotencyKey 且非 failed）直接回既有结果
    if let Some(ref ikey) = clean_idem {
        let rstore: DialogueRunStore = read_json_or(&runs_path(root));
        if let Some(existing) = rstore.runs.iter().find(|r| {
            r.thread_id == thread_id
                && r.idempotency_key.as_deref() == Some(ikey.as_str())
                && r.status != "failed"
        }) {
            let dstore = ensure_dialogue_store(root);
            return Ok(Err(json!({
                "idempotentHit": true,
                "run": existing,
                "threads": dstore.threads,
            })));
        }
    }

    // 校验：如果同时传了 project_id_override 与 work_key_override，必须验证归属
    if let (Some(pid), Some(wk)) = (
        project_id_override.map(str::trim).filter(|s| !s.is_empty()),
        work_key_override.map(str::trim).filter(|s| !s.is_empty()),
    ) {
        let all = list_all_works_internal(root);
        if let Some(work) = all.iter().find(|w| w.work_key == wk) {
            if work.project_id.as_deref() != Some(pid) {
                return Err(format!(
                    "CROSS_PROJECT_DENIED::作品 {wk} 不属于当前项目 {pid}，已拒绝跨项目上下文传入"
                ));
            }
        }
    }

    let dlg_path = saios_store::dialogue_path(root);
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&dlg_path)?;
    let mut store = ensure_dialogue_store(root);
    let idx = store
        .threads
        .iter()
        .position(|t| t.id == thread_id)
        .ok_or_else(|| "THREAD_NOT_FOUND::对话线程不存在，请刷新或新建会话".to_owned())?;

    let agent_id = store.threads[idx].agent_id.clone();
    let previous_bot_id = store.threads[idx].routed_bot_id.clone().or_else(|| {
        agent_id
            .as_deref()
            .filter(|id| *id != "auto")
            .map(str::to_owned)
    });
    let handoff_parent_run_id = store.threads[idx].handoff_parent_run_id.clone();
    let handoff_depth = store.threads[idx].handoff_depth;
    let is_handoff_request = handoff_parent_run_id.as_ref().is_some_and(|parent| {
        clean_idem.as_deref() == Some(bot_handoff_request_id(parent).as_str())
    });
    let inherited_handoff_from_bot_id = store.threads[idx].handoff_from_bot_id.clone();
    let selected_bot = saios_store::agent_bot_select_for_workflow_while_locked(
        root,
        if is_handoff_request { "" } else { user_text },
        agent_id.as_deref(),
        "text",
    )?;
    let explicitly_mentioned_bot = !is_handoff_request
        && selected_bot
            .as_ref()
            .is_some_and(|bot| saios_store::agent_bot_prompt_mentions_bot(user_text, bot));
    let handoff_from_bot_id = selected_bot
        .as_ref()
        .and_then(|bot| {
            explicitly_mentioned_bot
                .then(|| previous_bot_id.clone())
                .flatten()
                .filter(|previous| previous != &bot.id)
        })
        .or(inherited_handoff_from_bot_id);
    let routed_bot_id = selected_bot.as_ref().map(|profile| profile.id.clone());

    let (vision_images, persisted_images) = if !attached_images.is_empty() {
        let paths = crate::dsh_bridge::validate_chat_image_paths(root, attached_images)?;
        let saved = if append_user {
            paths
                .iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect()
        } else {
            Vec::new()
        };
        (paths, saved)
    } else {
        let inherited = store.threads[idx]
            .messages
            .iter()
            .rev()
            .find(|message| message.role == "user" && !message.attached_images.is_empty())
            .map(|message| message.attached_images.clone())
            .unwrap_or_default();
        // 历史图像已被清理时，不阻止普通文字追问；当前轮新传图片则必须通过上面的严格校验。
        let paths =
            crate::dsh_bridge::validate_chat_image_paths(root, &inherited).unwrap_or_default();
        (paths, Vec::new())
    };

    if let Some(pid) = project_id_override.map(str::trim) {
        store.threads[idx].project_id = if pid.is_empty() {
            None
        } else {
            Some(pid.to_owned())
        };
    }
    if let Some(wk) = work_key_override.map(str::trim) {
        store.threads[idx].work_key = if wk.is_empty() {
            None
        } else {
            Some(wk.to_owned())
        };
    }

    let bot_changed_since_previous_turn = selected_bot.as_ref().is_some_and(|bot| {
        previous_bot_id
            .as_deref()
            .is_some_and(|previous| previous != bot.id)
    });
    let bot_turn_overrode_thread = selected_bot.as_ref().is_some_and(|bot| {
        agent_id.as_deref() != Some(bot.id.as_str()) || bot_changed_since_previous_turn
    });
    let transient_bot_handoff = explicitly_mentioned_bot && bot_turn_overrode_thread;
    let requested_model = model_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let selected_model = if transient_bot_handoff {
        selected_bot
            .as_ref()
            .and_then(|bot| bot.model.clone())
            .unwrap_or_else(|| saios_store::default_chat_model(root))
    } else if bot_changed_since_previous_turn && agent_id.as_deref() != Some("auto") {
        // Restore the thread's own model after a one-turn @Bot handoff. A UI may
        // send a stale model from its last render, so prefer the persisted thread value.
        store.threads[idx].model.clone()
    } else if bot_changed_since_previous_turn {
        selected_bot
            .as_ref()
            .and_then(|bot| bot.model.clone())
            .unwrap_or_else(|| saios_store::default_chat_model(root))
    } else {
        requested_model.unwrap_or_else(|| {
            if agent_id.as_deref() == Some("auto") || bot_turn_overrode_thread {
                selected_bot
                    .as_ref()
                    .and_then(|bot| bot.model.clone())
                    .unwrap_or_else(|| saios_store::default_chat_model(root))
            } else {
                store.threads[idx].model.clone()
            }
        })
    };

    let profile_skill = selected_bot
        .as_ref()
        .and_then(|profile| profile.skill_id.as_deref());
    let effective_skill = if explicitly_mentioned_bot && bot_turn_overrode_thread {
        // The previous Bot's UI-selected skill is stale during a direct handoff; use the
        // target Bot's configured default for this turn without changing the thread default.
        profile_skill.map(str::to_owned)
    } else {
        match skill_id {
            None => store.threads[idx]
                .skill_id
                .clone()
                .or_else(|| profile_skill.map(str::to_owned)),
            Some(raw) => {
                let trimmed = raw.trim();
                let next = if trimmed.is_empty() {
                    None
                } else {
                    if load_skill_prompt_text_in(root, trimmed).is_none() {
                        return Err(format!(
                            "SKILL_UNAVAILABLE::技能「{trimmed}」不存在或已禁用，无法挂载"
                        ));
                    }
                    Some(trimmed.to_owned())
                };
                store.threads[idx].skill_id = next.clone();
                next
            }
        }
    };

    let existing_len = store.threads[idx].messages.len();
    let start = existing_len.saturating_sub(12);
    let history_msgs: Vec<ChatMessageInput> = store.threads[idx].messages[start..]
        .iter()
        .filter(|m| m.role == "user" || m.role == "assistant")
        .map(|m| ChatMessageInput {
            role: m.role.clone(),
            content: m.content.chars().take(1200).collect(),
        })
        .collect();

    let now = now_secs();
    if append_user {
        if store.threads[idx].messages.is_empty() || store.threads[idx].title == "新对话" {
            let auto_title: String = user_text.chars().take(24).collect();
            if !auto_title.is_empty() {
                store.threads[idx].title = auto_title;
            }
        }
        store.threads[idx].messages.push(DialogueMessage {
            id: new_id("msg"),
            role: "user".to_owned(),
            content: user_text.to_owned(),
            model: selected_model.clone(),
            created_at: now,
            attached_images: persisted_images,
            run_id: is_handoff_request.then(|| run_id.to_owned()),
            idempotency_key: clean_idem.clone().filter(|_| is_handoff_request),
            ..Default::default()
        });
    }
    if !transient_bot_handoff {
        store.threads[idx].model = selected_model.clone();
    }
    store.threads[idx].routed_bot_id = routed_bot_id;
    store.threads[idx].updated_at = now;
    let bound_pid = store.threads[idx].project_id.clone();
    let bound_wk = store.threads[idx].work_key.clone();
    write_json_atomic(&dlg_path, &store)?;
    // 用户消息落盘后立刻记账：响应可能在返回途中丢失，账必须已经在了。
    if let Some(ref ikey) = clean_idem {
        idem_record(root, thread_id, ikey, run_id)?;
    }

    Ok(Ok(PreparedSend {
        selected_model,
        effective_skill,
        selected_bot,
        handoff_from_bot_id,
        handoff_parent_run_id,
        handoff_depth,
        transient_bot_handoff,
        bound_pid,
        bound_wk,
        history_msgs,
        vision_images,
        clean_idem,
        threads_after_user: store.threads,
    }))
}

#[allow(clippy::too_many_arguments)]
pub fn dialogue_agent_send(
    root: &Path,
    thread_id: &str,
    content: &str,
    model_override: Option<&str>,
    provider_id: Option<&str>,
    skill_id: Option<&str>,
    use_knowledge: bool,
    project_id_override: Option<&str>,
    work_key_override: Option<&str>,
    idempotency_key: Option<&str>,
    offline_mode: bool,
) -> Result<Value, String> {
    let user_text = content.trim();
    let run_id = new_id("run");
    let msg_id = new_id("msg");
    let prep = match prepare_dialogue_send(
        root,
        &run_id,
        thread_id,
        user_text,
        model_override,
        skill_id,
        project_id_override,
        work_key_override,
        &[],
        idempotency_key,
        true,
    )? {
        Ok(p) => p,
        Err(hit) => return Ok(hit),
    };
    let cleanup_key = prep.clean_idem.clone();
    let result = dialogue_agent_send_prepared(
        root,
        thread_id,
        user_text,
        provider_id,
        use_knowledge,
        offline_mode,
        prep,
        run_id,
        msg_id,
        None,
    );
    if result.is_err() {
        if let Some(ref key) = cleanup_key {
            idem_clear(root, thread_id, key);
        }
    }
    result
}

#[allow(clippy::too_many_arguments)]
#[allow(clippy::too_many_arguments)]
fn start_stream_internal(
    root: &Path,
    thread_id: &str,
    content: &str,
    model_override: Option<&str>,
    provider_id: Option<&str>,
    skill_id: Option<&str>,
    use_knowledge: bool,
    project_id_override: Option<&str>,
    work_key_override: Option<&str>,
    attached_images: &[String],
    idempotency_key: Option<&str>,
    offline_mode: bool,
    append_user: bool,
    sink: Option<Arc<dyn Fn(&DialogueStreamEvent) + Send + Sync>>,
) -> Result<Value, String> {
    let user_text = content.trim().to_owned();
    let stream_id = new_id("strm");
    let run_id = new_id("run");
    let msg_id = new_id("msg");
    let prep = match prepare_dialogue_send(
        root,
        &run_id,
        thread_id,
        &user_text,
        model_override,
        skill_id,
        project_id_override,
        work_key_override,
        attached_images,
        idempotency_key,
        append_user,
    )? {
        Ok(p) => p,
        Err(hit) => return Ok(hit),
    };
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut reg = stream_registry()
            .lock()
            .map_err(|_| "流式会话注册表被占用".to_owned())?;
        prune_finished_streams(&mut reg);
        reg.insert(
            stream_id.clone(),
            StreamSession {
                cancel: Arc::clone(&cancel),
                events: Vec::new(),
                next_seq: 0,
                done: false,
                sink,
                thread_id: thread_id.to_owned(),
                run_id: run_id.clone(),
                message_id: msg_id.clone(),
                created_at: now_secs(),
            },
        );
    }

    let threads_snapshot = prep.threads_after_user.clone();
    let idem_key = prep.clean_idem.clone();
    let is_handoff_request = prep
        .handoff_parent_run_id
        .as_ref()
        .is_some_and(|parent| idem_key.as_deref() == Some(bot_handoff_request_id(parent).as_str()));
    let root_buf = root.to_path_buf();
    let tid = thread_id.to_owned();
    let pid_opt = provider_id.map(str::to_owned);
    let sid_clone = stream_id.clone();
    let rid_clone = run_id.clone();
    let mid_clone = msg_id.clone();

    std::thread::spawn(move || {
        let sc = StreamCtx {
            stream_id: sid_clone.clone(),
            msg_id: mid_clone.clone(),
            cancel,
        };
        push_stream_event(
            &sid_clone,
            DialogueStreamEvent {
                seq: 0,
                stream_id: sid_clone.clone(),
                run_id: rid_clone.clone(),
                thread_id: tid.clone(),
                message_id: mid_clone.clone(),
                event_type: "started".to_owned(),
                delta: None,
                reasoning_delta: None,
                stage: Some("正在理解意图与上下文".to_owned()),
                used_streaming: None,
                error: None,
                payload: None,
            },
        );
        match dialogue_agent_send_prepared(
            &root_buf,
            &tid,
            &user_text,
            pid_opt.as_deref(),
            use_knowledge,
            offline_mode,
            prep,
            rid_clone.clone(),
            mid_clone.clone(),
            Some(&sc),
        ) {
            Ok(val) => {
                let status = val
                    .get("run")
                    .and_then(|r| r.get("status"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let ev_type = if status == "stopped" {
                    "stopped"
                } else {
                    "completed"
                };
                let used_st = val.get("usedStreaming").and_then(|v| v.as_bool());
                push_stream_event(
                    &sid_clone,
                    DialogueStreamEvent {
                        seq: 0,
                        stream_id: sid_clone.clone(),
                        run_id: rid_clone,
                        thread_id: tid,
                        message_id: mid_clone,
                        event_type: ev_type.to_owned(),
                        delta: None,
                        reasoning_delta: None,
                        stage: None,
                        used_streaming: used_st,
                        error: None,
                        payload: Some(val),
                    },
                );
            }
            Err(err) => {
                // 失败：撤销接收台账，允许用户用同一段原文重试
                if let Some(ref key) = idem_key {
                    idem_clear(&root_buf, &tid, key);
                }
                if is_handoff_request {
                    let _ = saios_store::update_dialogue_store(&root_buf, |store| {
                        let user_message = store
                            .threads
                            .iter_mut()
                            .find(|thread| thread.id == tid)
                            .and_then(|thread| {
                                thread.messages.iter_mut().find(|message| {
                                    message.role == "user"
                                        && message.run_id.as_deref() == Some(rid_clone.as_str())
                                })
                            });
                        if let Some(message) = user_message {
                            message.delivery_status = Some("failed".to_owned());
                        }
                        Ok(())
                    });
                }
                push_stream_event(
                    &sid_clone,
                    DialogueStreamEvent {
                        seq: 0,
                        stream_id: sid_clone.clone(),
                        run_id: rid_clone,
                        thread_id: tid,
                        message_id: mid_clone,
                        event_type: "error".to_owned(),
                        delta: None,
                        reasoning_delta: None,
                        stage: None,
                        used_streaming: None,
                        error: Some(err),
                        payload: None,
                    },
                );
            }
        }
    });

    Ok(json!({
        "streamId": stream_id,
        "runId": run_id,
        "messageId": msg_id,
        "threads": threads_snapshot,
    }))
}

/// 普通发送：追加一条用户消息，然后开始生成（流式）。
#[allow(clippy::too_many_arguments)]
pub fn dialogue_agent_send_stream_start(
    root: &Path,
    thread_id: &str,
    content: &str,
    model_override: Option<&str>,
    provider_id: Option<&str>,
    skill_id: Option<&str>,
    use_knowledge: bool,
    project_id_override: Option<&str>,
    work_key_override: Option<&str>,
    idempotency_key: Option<&str>,
    offline_mode: bool,
    sink: Option<Arc<dyn Fn(&DialogueStreamEvent) + Send + Sync>>,
) -> Result<Value, String> {
    dialogue_agent_send_stream_start_with_images(
        root,
        thread_id,
        content,
        model_override,
        provider_id,
        skill_id,
        use_knowledge,
        project_id_override,
        work_key_override,
        &[],
        idempotency_key,
        offline_mode,
        sink,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn dialogue_agent_send_stream_start_with_images(
    root: &Path,
    thread_id: &str,
    content: &str,
    model_override: Option<&str>,
    provider_id: Option<&str>,
    skill_id: Option<&str>,
    use_knowledge: bool,
    project_id_override: Option<&str>,
    work_key_override: Option<&str>,
    attached_images: &[String],
    idempotency_key: Option<&str>,
    offline_mode: bool,
    sink: Option<Arc<dyn Fn(&DialogueStreamEvent) + Send + Sync>>,
) -> Result<Value, String> {
    start_stream_internal(
        root,
        thread_id,
        content,
        model_override,
        provider_id,
        skill_id,
        use_knowledge,
        project_id_override,
        work_key_override,
        attached_images,
        idempotency_key,
        offline_mode,
        true,
        sink,
    )
}

/// Send one bounded asynchronous text task from a completed run to another Bot.
/// The target receives only `task`; no source history, attachments, project context or tool
/// outputs are copied. The parent run ID is the idempotency boundary and delegation is one hop.
pub fn dialogue_agent_bot_handoff(
    root: &Path,
    parent_run_id: &str,
    target_bot_id: &str,
    task: &str,
) -> Result<Value, String> {
    let parent_run_id = parent_run_id.trim();
    let target_bot_id = target_bot_id.trim();
    let task = task.trim();
    if parent_run_id.is_empty() || target_bot_id.is_empty() || task.is_empty() {
        return Err("父运行、目标 Bot 和交接任务都不能为空".to_owned());
    }
    if task.chars().count() > 2_000 {
        return Err("交接任务最多 2000 个字符；请只写需要对方处理的内容".to_owned());
    }

    let rstore: DialogueRunStore = read_json_or(&runs_path(root));
    let parent = rstore
        .runs
        .into_iter()
        .find(|run| run.run_id == parent_run_id)
        .ok_or_else(|| "父运行不存在或尚未完成落账，暂时不能交接".to_owned())?;
    let source_bot_id = parent
        .bot_id
        .as_deref()
        .ok_or_else(|| "只有由专职 Bot 完成的运行才能发起 Bot 间交接".to_owned())?;
    if parent.handoff_depth != 0 {
        return Err("Bot 交接目前最多一跳，目标 Bot 不能继续转交".to_owned());
    }
    if source_bot_id == target_bot_id {
        return Err("Bot 不能把任务交接给自己".to_owned());
    }

    start_bot_handoff_for_run(
        root,
        parent_run_id,
        &parent.thread_id,
        source_bot_id,
        target_bot_id,
        task,
        parent.handoff_depth,
    )
}

fn start_bot_handoff_for_run(
    root: &Path,
    parent_run_id: &str,
    parent_thread_id: &str,
    source_bot_id: &str,
    target_bot_id: &str,
    task: &str,
    parent_handoff_depth: u32,
) -> Result<Value, String> {
    let parent_run_id = parent_run_id.trim();
    let target_bot_id = target_bot_id.trim();
    let task = task.trim();
    if parent_handoff_depth != 0 {
        return Err("Bot 交接目前最多一跳，目标 Bot 不能继续转交".to_owned());
    }
    let source_bot = saios_store::agent_bot_profile(root, source_bot_id)
        .ok_or_else(|| "发起交接的 Bot 已不存在".to_owned())?;
    ensure_bot_dialogue_tool_allowed(Some(&source_bot), "handoff_to_bot")?;
    if source_bot_id == target_bot_id {
        return Err("Bot 不能把任务交接给自己".to_owned());
    }
    if target_bot_id.is_empty() || task.is_empty() {
        return Err("目标 Bot 和交接任务都不能为空".to_owned());
    }
    if task.chars().count() > 2_000 {
        return Err("交接任务最多 2000 个字符；请只写需要对方处理的内容".to_owned());
    }
    let title: String = task.chars().take(24).collect();
    let thread_result = saios_store::dialogue_create_bot_handoff_thread(
        root,
        target_bot_id,
        parent_run_id,
        Some(source_bot_id),
        &title,
    )?;
    let target_thread_id = thread_result
        .get("createdId")
        .and_then(Value::as_str)
        .ok_or_else(|| "创建目标 Bot 对话失败".to_owned())?;

    if thread_result
        .get("alreadyStarted")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        let child_run = read_json_or::<DialogueRunStore>(&runs_path(root))
            .runs
            .into_iter()
            .find(|run| {
                run.thread_id == target_thread_id
                    && run.handoff_parent_run_id.as_deref() == Some(parent_run_id)
            });
        let stream = dialogue_agent_streams_active(Some(target_thread_id))
            .get("streams")
            .and_then(Value::as_array)
            .and_then(|streams| streams.first())
            .cloned();
        return Ok(json!({
            "alreadyDispatched": true,
            "parentRunId": parent_run_id,
            "parentThreadId": parent_thread_id,
            "targetBotId": target_bot_id,
            "targetThreadId": target_thread_id,
            "childRunId": child_run.as_ref().map(|run| run.run_id.clone())
                .or_else(|| stream.as_ref().and_then(|item| item.get("runId").and_then(Value::as_str).map(str::to_owned))),
            "streamId": stream.as_ref().and_then(|item| item.get("streamId").and_then(Value::as_str)),
        }));
    }

    let idempotency_key = bot_handoff_request_id(parent_run_id);
    let started = dialogue_agent_send_stream_start(
        root,
        target_thread_id,
        task,
        None,
        None,
        None,
        false,
        None,
        None,
        Some(&idempotency_key),
        false,
        None,
    )?;
    Ok(json!({
        "alreadyDispatched": false,
        "parentRunId": parent_run_id,
        "parentThreadId": parent_thread_id,
        "targetBotId": target_bot_id,
        "targetThreadId": target_thread_id,
        "childRunId": started.get("runId"),
        "streamId": started.get("streamId"),
        "messageId": started.get("messageId"),
    }))
}

fn bot_handoff_request_id(parent_run_id: &str) -> String {
    format!("bot-handoff-{}", &sha256_hex(parent_run_id)[..24])
}

pub fn dialogue_agent_bot_handoff_status(
    root: &Path,
    parent_run_id: &str,
) -> Result<Value, String> {
    let store = saios_store::read_dialogue_store(root);
    let Some(thread) = store
        .threads
        .iter()
        .find(|thread| thread.handoff_parent_run_id.as_deref() == Some(parent_run_id))
    else {
        return Ok(json!({ "status": "missing" }));
    };
    let request_id = bot_handoff_request_id(parent_run_id);
    let user = thread
        .messages
        .iter()
        .find(|message| {
            message.role == "user"
                && message.idempotency_key.as_deref() == Some(request_id.as_str())
        })
        .or_else(|| {
            thread
                .messages
                .iter()
                .find(|message| message.role == "user")
        });
    let accepted = idem_lookup(root, &thread.id, &request_id);
    let active = dialogue_agent_streams_active(Some(&thread.id));
    let child = read_json_or::<DialogueRunStore>(&runs_path(root))
        .runs
        .into_iter()
        .find(|run| {
            run.thread_id == thread.id
                && run.handoff_parent_run_id.as_deref() == Some(parent_run_id)
                && run.idempotency_key.as_deref() == Some(request_id.as_str())
        });
    let child_id = child.as_ref().map(|run| run.run_id.as_str());
    let is_active = active["streams"].as_array().is_some_and(|streams| {
        streams.iter().any(|stream| {
            let run_id = stream["runId"].as_str();
            run_id.is_some()
                && (run_id == child_id
                    || run_id == user.and_then(|message| message.run_id.as_deref())
                    || run_id == accepted.as_ref().map(|entry| entry.run_id.as_str()))
        })
    });
    let status = match child.as_ref().map(|run| run.status.as_str()) {
        Some("failed") => "failed",
        Some("cancelled" | "stopped") => "cancelled",
        Some("reply_only" | "completed" | "artifact_saved" | "artifact_verified" | "adopted") => {
            "completed"
        }
        Some("awaiting_approval" | "awaiting_confirmation") => "awaiting_approval",
        Some("task_created" | "reconcile_pending" | "cancel_requested") => "pending",
        _ if is_active => "running",
        _ if user.and_then(|message| message.delivery_status.as_deref()) == Some("failed") => {
            "failed"
        }
        _ if user.is_some() || child.is_some() => "interrupted",
        _ => "not_started",
    };
    Ok(json!({
        "status": status,
        "targetThreadId": thread.id,
        "targetBotId": thread.agent_id,
        "childRunId": child_id,
    }))
}

/// 重新生成：删掉最后一条「没有副作用」的助手回复，用同一段用户原文重跑，不追加用户消息。
///
/// 已经有写入、审批票据或任务的回复不允许重新生成（会误导为撤销了写入）。
#[allow(clippy::too_many_arguments)]
pub fn dialogue_agent_regenerate(
    root: &Path,
    thread_id: &str,
    model_override: Option<&str>,
    provider_id: Option<&str>,
    skill_id: Option<&str>,
    use_knowledge: bool,
    project_id_override: Option<&str>,
    work_key_override: Option<&str>,
    idempotency_key: Option<&str>,
    offline_mode: bool,
    sink: Option<Arc<dyn Fn(&DialogueStreamEvent) + Send + Sync>>,
) -> Result<Value, String> {
    let user_text = {
        let dlg_path = saios_store::dialogue_path(root);
        let _guard = store_mutex().lock();
        let _file = crate::store_lock::FileLock::acquire(&dlg_path)?;
        let mut store = ensure_dialogue_store(root);
        let idx = store
            .threads
            .iter()
            .position(|t| t.id == thread_id)
            .ok_or_else(|| "THREAD_NOT_FOUND::对话线程不存在，请刷新或新建会话".to_owned())?;
        let Some(pos) = store.threads[idx]
            .messages
            .iter()
            .rposition(|m| m.role == "assistant")
        else {
            return Err("NOTHING_TO_REGENERATE::这个会话还没有可重新生成的回复".to_owned());
        };
        let status = store.threads[idx].messages[pos]
            .delivery_status
            .clone()
            .unwrap_or_default();
        let safe = matches!(
            status.as_str(),
            "" | "reply_only" | "stopped" | "failed" | "cancelled" | "rejected"
        );
        let has_side_effects = store.threads[idx].messages[pos].pending_approval.is_some()
            || !store.threads[idx].messages[pos].artifacts.is_empty();
        if !safe || has_side_effects {
            return Err(
                "REGENERATE_REFUSED::这条回复已经产生写入或审批，不适合直接重新生成；请新发一条消息。"
                    .to_owned(),
            );
        }
        let user_text = store.threads[idx].messages[..pos]
            .iter()
            .rev()
            .find(|m| m.role == "user")
            .map(|m| m.content.clone())
            .ok_or_else(|| "NOTHING_TO_REGENERATE::找不到对应的用户提问".to_owned())?;
        // 只删这一条没有副作用的回复，用户消息与更早的历史保持原样
        store.threads[idx].messages.remove(pos);
        write_json_atomic(&dlg_path, &store)?;
        user_text
    };

    start_stream_internal(
        root,
        thread_id,
        &user_text,
        model_override,
        provider_id,
        skill_id,
        use_knowledge,
        project_id_override,
        work_key_override,
        &[],
        idempotency_key,
        offline_mode,
        false,
        sink,
    )
}

#[allow(clippy::too_many_arguments)]
// ── 多步骤创作任务：脚本 → 六镜 → 连续性检查 → 修订 → 预览 → 确认写入 ──

const DEFAULT_SHOT_COUNT: u32 = 6;
/// 支持下限：一镜不构成拆镜；上限：与视频工作室分镜轨道和单次任务的调用预算相符（12 镜 ≈ 4 次模型调用）。
const MIN_SHOT_COUNT: u32 = 2;
const MAX_SHOT_COUNT: u32 = 12;

fn default_shot_count() -> u32 {
    DEFAULT_SHOT_COUNT
}

fn shot_count_label(n: u32) -> String {
    match n {
        2 => "二".to_owned(),
        3 => "三".to_owned(),
        4 => "四".to_owned(),
        5 => "五".to_owned(),
        6 => "六".to_owned(),
        7 => "七".to_owned(),
        8 => "八".to_owned(),
        9 => "九".to_owned(),
        10 => "十".to_owned(),
        11 => "十一".to_owned(),
        12 => "十二".to_owned(),
        _ => n.to_string(),
    }
}

#[derive(Clone, Debug, PartialEq)]
enum ShotCountSpec {
    /// 没提数量 → 默认 6
    Missing,
    Explicit(u32),
    /// 用户一句话里出现多个不同数量
    Ambiguous(Vec<u32>),
    /// 提到数量但超出支持范围
    OutOfRange(u32),
}

fn push_unique(list: &mut Vec<u32>, n: u32) {
    if !list.contains(&n) {
        list.push(n);
    }
}

/// 解析 i 处的中文数字（含 二十/十二/二十一），返回数字和结束位置。
fn parse_cn_numeral_at(
    chars: &[char],
    i: usize,
    value: &dyn Fn(char) -> Option<u32>,
) -> Option<(u32, usize)> {
    let digit = |c: char| -> Option<u32> {
        match c {
            '一' => Some(1),
            '二' | '两' => Some(2),
            '三' => Some(3),
            '四' => Some(4),
            '五' => Some(5),
            '六' => Some(6),
            '七' => Some(7),
            '八' => Some(8),
            '九' => Some(9),
            _ => None,
        }
    };
    if i >= chars.len() {
        return None;
    }
    if chars[i] == '十' {
        let mut n = 10;
        let mut j = i + 1;
        if j < chars.len() {
            if let Some(u) = digit(chars[j]) {
                n += u;
                j += 1;
            }
        }
        return Some((n, j));
    }
    let d = digit(chars[i]).or_else(|| value(chars[i]))?;
    if i + 1 < chars.len() && chars[i + 1] == '十' {
        let mut n = d * 10;
        let mut j = i + 2;
        if j < chars.len() {
            if let Some(u) = digit(chars[j]) {
                n += u;
                j += 1;
            }
        }
        return Some((n, j));
    }
    Some((d, i + 1))
}

/// 从中文/阿拉伯数字里读出「N 镜 / N 个镜头」。只认紧挨着镜头单位的数字，
/// 避免把「一场戏」「三步」当成数量。
fn parse_shot_count_spec(text: &str) -> ShotCountSpec {
    let chars: Vec<char> = text.chars().collect();
    let mut found: Vec<u32> = Vec::new();
    let cn_value = |c: char| -> Option<u32> {
        match c {
            '二' | '两' => Some(2),
            '三' => Some(3),
            '四' => Some(4),
            '五' => Some(5),
            '六' => Some(6),
            '七' => Some(7),
            '八' => Some(8),
            '九' => Some(9),
            '十' => Some(10),
            _ => None,
        }
    };
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let raw: String = chars[start..i].iter().collect();
            if let Ok(n) = raw.parse::<u32>() {
                let mut j = i;
                while j < chars.len() && chars[j].is_whitespace() {
                    j += 1;
                }
                // 8镜 / 8 个镜头 / 8 个分镜
                let direct = j < chars.len() && chars[j] == '镜';
                let with_ge = chars[j..].iter().take(2).collect::<String>() == "个镜";
                let with_fen = chars[j..].iter().take(3).collect::<String>() == "个分镜";
                if direct || with_ge || with_fen {
                    push_unique(&mut found, n);
                    i = j;
                }
            }
            continue;
        }
        if let Some((n0, j0)) = parse_cn_numeral_at(&chars, i, &cn_value) {
            let mut n = n0;
            let mut j = j0;
            let mut k = j;
            while k < chars.len() && chars[k].is_whitespace() {
                k += 1;
            }
            let direct = k < chars.len() && chars[k] == '镜';
            let with_ge = chars[k..].iter().take(2).collect::<String>() == "个镜";
            let with_fen = chars[k..].iter().take(3).collect::<String>() == "个分镜";
            if direct || with_ge || with_fen {
                push_unique(&mut found, n);
                i = k;
                continue;
            }
        }
        i += 1;
    }
    match found.len() {
        0 => ShotCountSpec::Missing,
        1 => {
            let n = found[0];
            if (MIN_SHOT_COUNT..=MAX_SHOT_COUNT).contains(&n) {
                ShotCountSpec::Explicit(n)
            } else {
                ShotCountSpec::OutOfRange(n)
            }
        }
        _ => ShotCountSpec::Ambiguous(found),
    }
}

/// 已确认正史：空状态按历史数据视为 confirmed；pending/deprecated 不作为确凿依据。
fn novel_canon_confirmed(status: &str) -> bool {
    matches!(status.trim(), "" | "confirmed")
}

/// 把一本书里已确认的人物/时间线/世界规则整理成可引用的正史条目。
/// id 用于模型引用和写前校验，content 用于内容哈希。
fn build_novel_canon(book: &NovelBook) -> (String, Vec<Value>) {
    let mut entries: Vec<Value> = Vec::new();
    for c in book
        .character_states
        .iter()
        .filter(|c| novel_canon_confirmed(&c.canon_status))
    {
        entries.push(json!({
            "id": c.id,
            "kind": "character",
            "name": c.name,
            "role": c.role,
            "currentState": c.current_state,
            "knowledgeBoundary": c.knowledge_boundary,
            "relationships": c.relationships,
            "sourceChapter": c.source_chapter,
            "sourceExcerpt": c.source_excerpt,
            "stateTimeline": c.state_timeline,
        }));
    }
    for e in book
        .timeline
        .iter()
        .filter(|e| novel_canon_confirmed(&e.canon_status))
    {
        entries.push(json!({
            "id": e.id,
            "kind": "timeline",
            "timeLabel": e.time_label,
            "event": e.event,
            "consequence": e.consequence,
            "sourceChapter": e.source_chapter,
            "sourceExcerpt": e.source_excerpt,
        }));
    }
    for r in book
        .world_rules
        .iter()
        .filter(|r| novel_canon_confirmed(&r.canon_status))
    {
        entries.push(json!({
            "id": r.id,
            "kind": "world_rule",
            "title": r.title,
            "content": r.content,
            "sourceChapter": r.source_chapter,
            "sourceExcerpt": r.source_excerpt,
        }));
    }
    let text = serde_json::to_string_pretty(&entries).unwrap_or_else(|_| "[]".to_owned());
    (text, entries)
}

fn canon_version(book: &NovelBook) -> String {
    let (_, entries) = build_novel_canon(book);
    let joined = entries
        .iter()
        .map(|e| e.to_string())
        .collect::<Vec<_>>()
        .join("\u{1f}");
    short_content_hash(&[&joined])
}

fn parse_chapter_number(text: &str) -> Option<u32> {
    let chars: Vec<char> = text.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        if *c == '第' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            let mut n: Option<u32> = None;
            if j < chars.len() && chars[j].is_ascii_digit() {
                let start = j;
                while j < chars.len() && chars[j].is_ascii_digit() {
                    j += 1;
                }
                n = chars[start..j]
                    .iter()
                    .collect::<String>()
                    .parse::<u32>()
                    .ok();
            } else {
                let digit = |c: char| match c {
                    '一' => Some(1),
                    '二' | '两' => Some(2),
                    '三' => Some(3),
                    '四' => Some(4),
                    '五' => Some(5),
                    '六' => Some(6),
                    '七' => Some(7),
                    '八' => Some(8),
                    '九' => Some(9),
                    '十' => Some(10),
                    _ => None,
                };
                if j < chars.len() {
                    if let Some(d) = digit(chars[j]) {
                        if d == 10 {
                            let mut v = 10;
                            if j + 1 < chars.len() {
                                if let Some(u) = digit(chars[j + 1]) {
                                    if chars[j + 1] != '十' {
                                        v += u;
                                        j += 1;
                                    }
                                }
                            }
                            n = Some(v);
                            j += 1;
                        } else {
                            let mut v = d;
                            if j + 1 < chars.len() && chars[j + 1] == '十' {
                                v = d * 10;
                                j += 2;
                                if j < chars.len() {
                                    if let Some(u) = digit(chars[j]) {
                                        v += u;
                                        j += 1;
                                    }
                                }
                            } else {
                                j += 1;
                            }
                            n = Some(v);
                        }
                    }
                }
            }
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if let Some(v) = n {
                if j < chars.len() && chars[j] == '章' {
                    return Some(v);
                }
            }
        }
    }
    None
}

// ── 对象级定位（A）：先定位作品，再按稳定 ID 定位内部对象 ──────────────────

/// 解析「第 N 章 / 第 N 镜 / 第 N 格 / 第 N 层 / 第 N 小节」里的序号。
/// 只认紧挨着目标单位的数字，避免把「三步」「一场戏」当成序号。
fn parse_locate_number(chars: &[char], i: usize) -> Option<(u32, usize)> {
    if i >= chars.len() {
        return None;
    }
    if chars[i].is_ascii_digit() {
        let mut j = i;
        let mut n: u32 = 0;
        while j < chars.len() && chars[j].is_ascii_digit() {
            n = n
                .saturating_mul(10)
                .saturating_add(chars[j].to_digit(10).unwrap_or(0));
            j += 1;
        }
        return Some((n, j));
    }
    parse_cn_numeral_at(chars, i, &|_| None)
}

fn ordinal_after_di(text: &str, units: &[char]) -> Option<u32> {
    let chars: Vec<char> = text.chars().collect();
    for i in 0..chars.len() {
        if chars[i] != '第' {
            continue;
        }
        let mut j = i + 1;
        while j < chars.len() && chars[j].is_whitespace() {
            j += 1;
        }
        let Some((n, mut k)) = parse_locate_number(&chars, j) else {
            continue;
        };
        while k < chars.len() && chars[k].is_whitespace() {
            k += 1;
        }
        if k < chars.len() && units.contains(&chars[k]) {
            return Some(n);
        }
    }
    None
}

fn medium_hint_from_text(text: &str) -> Option<&'static str> {
    let t = text.to_lowercase();
    let table: &[(&str, &str)] = &[
        ("小说", "novel"),
        ("这本书", "novel"),
        ("书里", "novel"),
        ("章节", "novel"),
        ("修订稿", "novel"),
        ("正文", "novel"),
        ("视频", "video-project"),
        ("镜头", "video-project"),
        ("分镜", "video-project"),
        ("成片", "video-project"),
        ("漫画", "comic"),
        ("分格", "comic"),
        ("画格", "comic"),
        ("海报", "image-studio"),
        ("设计工程", "image-studio"),
        ("图层", "image-studio"),
        ("画布", "image-studio"),
        ("图像工程", "image-studio"),
        ("音乐", "music"),
        ("曲目", "music"),
        ("小节", "music"),
        ("副歌", "music"),
        ("角色卡", "character"),
        ("角色", "character"),
        ("绘制动画", "drawing"),
    ];
    table.iter().find(|(k, _)| t.contains(k)).map(|(_, m)| *m)
}

/// 解析「三周前 / 3 天前 / 两个月前」这类相对时间，返回天数的近似值。
fn parse_relative_days(text: &str) -> Option<u64> {
    let chars: Vec<char> = text.chars().collect();
    let unit_mult = |c: char| -> Option<u64> {
        match c {
            '天' | '日' => Some(1),
            '周' => Some(7),
            '月' => Some(30),
            '年' => Some(365),
            _ => None,
        }
    };
    for i in 0..chars.len() {
        let Some(mult) = unit_mult(chars[i]) else {
            continue;
        };
        // 单位后必须是「前 / 以前 / 之前」或句尾，避免把「三天后」当成历史。
        let tail: String = chars[i + 1..(i + 4).min(chars.len())].iter().collect();
        let is_past = tail.contains('前') || tail.contains("以前") || tail.contains("之前");
        if !is_past {
            continue;
        }
        // 向前找数字：阿拉伯数字或中文数字（最多两位，够表达 99）。
        let mut start = i;
        while start > 0 {
            let c = chars[start - 1];
            if c.is_ascii_digit()
                || matches!(
                    c,
                    '一' | '两' | '二' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '十'
                )
                || c == ' '
            {
                start -= 1;
            } else {
                break;
            }
        }
        let token: String = chars[start..i].iter().collect();
        let token = token.trim();
        if token.is_empty() {
            continue;
        }
        let num = if let Ok(n) = token.parse::<u64>() {
            n
        } else {
            let digits: Vec<char> = token.chars().collect();
            parse_locate_number(&digits, 0).map(|(n, _)| n as u64)?
        };
        return Some(num.saturating_mul(mult));
    }
    None
}

/// 把自然语言里的素材筛选项转成只读检索参数。
fn number_after_keyword(text: &str, keyword: &str) -> Option<u64> {
    let start = text.find(keyword)? + keyword.len();
    let rest = text[start..].trim_start();
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<u64>().ok()
}

fn search_filters_from_text(text: &str) -> Value {
    let t = text.to_lowercase();
    let mut mediums: Vec<String> = Vec::new();
    let mut push = |m: &str| {
        if !mediums.iter().any(|x| x == m) {
            mediums.push(m.to_owned());
        }
    };
    if t.contains("参考图") || t.contains("图片") || t.contains("手绘") || t.contains("生图")
    {
        push("image");
        push("image-studio");
        push("drawing");
    }
    if t.contains("视频") {
        push("video-project");
    }
    if t.contains("漫画") || t.contains("分格") {
        push("comic");
    }
    if t.contains("文档") || t.contains("知识") || t.contains("资料") {
        push("knowledge");
        push("novel");
    }
    if t.contains("小说") {
        push("novel");
    }
    if t.contains("角色") {
        push("character");
    }
    if t.contains("音乐") || t.contains("曲目") {
        push("music");
    }
    if t.contains("绘制") {
        push("drawing");
    }
    let mut obj = serde_json::Map::new();
    if !mediums.is_empty() {
        obj.insert("mediums".to_owned(), json!(mediums));
    }
    let page_size = number_after_keyword(text, "每页").map(|n| n.clamp(1, 50));
    if let Some(page) = ordinal_after_di(text, &['页']) {
        let size = page_size.unwrap_or(10);
        obj.insert("limit".to_owned(), json!(size));
        obj.insert(
            "cursor".to_owned(),
            json!(((page.saturating_sub(1) as u64) * size).to_string()),
        );
    } else if let Some(size) = page_size {
        obj.insert("limit".to_owned(), json!(size));
    }
    if t.contains("已归档") || t.contains("归档") {
        obj.insert("archivedOnly".to_owned(), json!(true));
    }
    if let Some(days) = parse_relative_days(text) {
        obj.insert("sinceDays".to_owned(), json!(days.saturating_add(7)));
        obj.insert("untilDays".to_owned(), json!(days.saturating_sub(7)));
    } else if t.contains("最近") {
        obj.insert("sinceDays".to_owned(), json!(30));
    }
    if t.contains("只看") || t.contains("只要") {
        obj.insert("archivedOnly".to_owned(), json!(t.contains("归档")));
    }
    Value::Object(obj)
}

fn merge_missing_keys(target: &mut Value, extra: &Value) {
    if let (Some(t), Some(e)) = (target.as_object_mut(), extra.as_object()) {
        for (k, v) in e {
            if !t.contains_key(k) {
                t.insert(k.clone(), v.clone());
            }
        }
    }
}

fn parse_seconds_from_text(text: &str) -> Option<f64> {
    let chars: Vec<char> = text.chars().collect();
    for i in 0..chars.len() {
        if chars[i] != '秒' {
            continue;
        }
        let mut j = i;
        while j > 0 && chars[j - 1].is_whitespace() {
            j -= 1;
        }
        let mut buf = String::new();
        while j > 0 {
            let c = chars[j - 1];
            if c.is_ascii_digit() || c == '.' {
                buf.insert(0, c);
                j -= 1;
            } else {
                break;
            }
        }
        if let Ok(v) = buf.parse::<f64>() {
            if v > 0.0 {
                return Some(v);
            }
        }
        if j > 0 {
            let c = chars[j - 1];
            let d = match c {
                '一' => Some(1.0),
                '二' | '两' => Some(2.0),
                '三' => Some(3.0),
                '四' => Some(4.0),
                '五' => Some(5.0),
                '六' => Some(6.0),
                '七' => Some(7.0),
                '八' => Some(8.0),
                '九' => Some(9.0),
                '十' => Some(10.0),
                _ => None,
            };
            if let Some(v) = d {
                return Some(v);
            }
        }
    }
    None
}

fn video_shot_label(shot: &Value, fallback_index: usize) -> String {
    shot.get("title")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .map(|s| s.to_owned())
        .unwrap_or_else(|| format!("第 {} 镜", fallback_index + 1))
}

fn plan_video_shot_ops(
    root: &Path,
    project_id: &str,
    work: &ScopedWorkSummary,
    text: &str,
    llm_args: Option<&Value>,
) -> Result<(Value, String, String), String> {
    let video_id = work.work_key.strip_prefix("video-project:").unwrap_or("");
    if video_id.is_empty() {
        return Err("目标作品不是视频工程".to_owned());
    }
    let record = video_project_list(root)
        .get("projects")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|p| serde_json::from_value::<VideoProjectRecord>(p.clone()).ok())
                .find(|p| p.id == video_id)
        })
        .ok_or_else(|| format!("找不到视频工程 {video_id}"))?;
    let shots = record.shots.clone();
    if shots.is_empty() {
        return Err(
            "这个视频工程还没有结构化分镜（shots）；先让分镜脚本生成镜头，再按镜调整。".to_owned(),
        );
    }
    let find_shot = |n: u32| -> Option<(u32, Value)> {
        shots
            .get(n.saturating_sub(1) as usize)
            .filter(|_| n >= 1)
            .map(|s| (n, s.clone()))
    };
    let target_ord = ordinal_after_di(text, &['镜']).or_else(|| ordinal_after_di(text, &['个']));
    let mut ops: Vec<Value> = Vec::new();
    let mut bits: Vec<String> = Vec::new();
    let llm_ops = llm_args
        .and_then(|a| a.get("ops"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if !llm_ops.is_empty() {
        for op in &llm_ops {
            let id = op.get("shotId").and_then(|v| v.as_str()).unwrap_or("");
            if !shots
                .iter()
                .any(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
            {
                return Err(format!("规划里的目标镜头 {id} 不存在；请重新定位镜头"));
            }
        }
        ops = llm_ops;
        bits.push(format!("按规划调整 {} 处镜头", ops.len()));
    } else {
        // 移动：把第 N 镜调到第 M 镜前面/后面
        let dest = ["调到", "移到", "放到", "挪到"]
            .iter()
            .find_map(|m| text.find(m).map(|i| (i + m.len(), &text[i + m.len()..])));
        if let (Some((n, shot)), Some((_, rest))) = (target_ord.and_then(find_shot), dest) {
            if let Some(d) = ordinal_after_di(rest, &['镜']) {
                let after = !(text.contains("前面") || text.contains("之前"));
                let to_index = if after {
                    d as usize
                } else {
                    (d as usize).saturating_sub(1)
                };
                if to_index >= shots.len() {
                    return Err(format!("目标位置超出范围：这个工程只有 {} 镜", shots.len()));
                }
                ops.push(json!({
                    "kind": "move",
                    "shotId": shot.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                    "toIndex": to_index,
                }));
                bits.push(format!(
                    "移动：第 {n} 镜 → 第 {d} 镜{}",
                    if after { "之后" } else { "之前" }
                ));
            }
        }
        // 时长：第 N 镜改成 M 秒
        if let Some(sec) = parse_seconds_from_text(text) {
            let dur_target = target_ord
                .and_then(find_shot)
                .or_else(|| if shots.len() == 1 { find_shot(1) } else { None });
            if let Some((n, shot)) = dur_target {
                let old = shot.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
                ops.push(json!({
                    "kind": "setDuration",
                    "shotId": shot.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                    "durationSec": sec,
                }));
                bits.push(format!("时长：第 {n} 镜 {old:.1} → {sec:.1} 秒"));
            } else {
                return Err(
                    "请说明要把哪一镜的时长改成几秒（例如「把第 3 镜设为 4 秒」）".to_owned(),
                );
            }
        }
        // 替换素材：用项目里这张图片替换第 N 镜
        if text.contains("替换")
            || text.contains("换素材")
            || text.contains("换成")
            || text.contains("换掉")
        {
            let rep_ord = ordinal_after_di(text, &['镜'])
                .or_else(|| ordinal_after_di(text, &['格']))
                .or(target_ord);
            let Some((n, shot)) = rep_ord.and_then(find_shot) else {
                return Err("请说明要替换第几镜的素材".to_owned());
            };
            let scoped = scoped_works_for_project(root, project_id);
            let mut materials: Vec<(ScopedWorkSummary, PathBuf, bool)> = Vec::new();
            for w in scoped.iter().filter(|w| w.medium == "image") {
                if let Some(entry) = history_image(root, &w.id) {
                    if entry.asset_path.is_file() {
                        materials.push((w.clone(), entry.asset_path, false));
                    }
                }
            }
            for w in scoped.iter().filter(|w| w.medium == "video-project") {
                let rendered = video_project_list(root)
                    .get("projects")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| {
                        arr.iter()
                            .filter_map(|p| {
                                serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                            })
                            .find(|p| p.id == w.id)
                    })
                    .and_then(|p| p.rendered_video_path)
                    .map(PathBuf::from)
                    .filter(|p| p.is_file());
                if let Some(path) = rendered {
                    materials.push((w.clone(), path, true));
                }
            }
            let wants_video = text.contains("视频");
            let filtered: Vec<&(ScopedWorkSummary, PathBuf, bool)> = materials
                .iter()
                .filter(|(_, _, is_video)| !wants_video || *is_video)
                .collect();
            let source_key = llm_args
                .and_then(|a| a.get("sourceWorkKey"))
                .and_then(|v| v.as_str())
                .map(str::to_owned)
                .or_else(|| {
                    if filtered.len() == 1 {
                        Some(filtered[0].0.work_key.clone())
                    } else {
                        filtered
                            .iter()
                            .find(|(w, _, _)| {
                                !w.title.trim().is_empty() && text.contains(w.title.trim())
                            })
                            .map(|(w, _, _)| w.work_key.clone())
                    }
                });
            let Some(source_key) = source_key else {
                if filtered.is_empty() {
                    return Err(if wants_video {
                        "当前项目里没有已渲染的视频素材；先把视频工程渲染成片，或改用项目内图片。"
                            .to_owned()
                    } else {
                        "当前项目里没有已归档的图片素材；先把图片归入项目，或直接绑定图片作品后再替换。".to_owned()
                    });
                }
                let names = filtered
                    .iter()
                    .take(6)
                    .map(|(w, _, is_video)| {
                        if *is_video {
                            format!("{}（视频）", w.title)
                        } else {
                            w.title.clone()
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("、");
                return Err(format!(
                    "项目里有 {} 个可用素材（{names}），请说明用哪一个替换第 {n} 镜。",
                    filtered.len()
                ));
            };
            let (source, path, is_video) = filtered
                .iter()
                .find(|(w, _, _)| w.work_key == source_key)
                .map(|(w, p, v)| (w, p.clone(), *v))
                .ok_or_else(|| format!("素材 {source_key} 不属于当前项目或不可用"))?;
            ops.push(json!({
                "kind": "replaceKeyframe",
                "shotId": shot.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                "sourceWorkKey": source_key,
                "sourceVersion": source.version_token,
            }));
            bits.push(format!(
                "替换：第 {n} 镜关键帧 ← 《{}》{}",
                source.title,
                if is_video { "（视频片段）" } else { "" }
            ));
            let _ = path;
        }
        if ops.is_empty() {
            return Err("没有识别到要调整的镜头参数。可以说「把第 3 镜调到第 1 镜后面，时长设为 4 秒」或「用项目里这张图片替换第 2 镜」。".to_owned());
        }
    }
    // 预览：按同一套操作模拟一遍顺序与总时长，不写任何数据。
    let mut simulated = shots.clone();
    for op in &ops {
        let kind = op.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let id = op.get("shotId").and_then(|v| v.as_str()).unwrap_or("");
        let Some(pos) = simulated
            .iter()
            .position(|s| s.get("id").and_then(|v| v.as_str()) == Some(id))
        else {
            continue;
        };
        match kind {
            "move" => {
                if let Some(to) = op
                    .get("toIndex")
                    .and_then(|v| v.as_u64())
                    .map(|v| v as usize)
                {
                    let item = simulated.remove(pos);
                    simulated.insert(to.min(simulated.len()), item);
                }
            }
            "setDuration" => {
                if let (Some(sec), Some(obj)) = (
                    op.get("durationSec").and_then(|v| v.as_f64()),
                    simulated[pos].as_object_mut(),
                ) {
                    obj.insert("duration".to_owned(), json!(sec));
                }
            }
            "replaceKeyframe" => {}
            _ => {}
        }
    }
    let total = |list: &[Value]| -> f64 {
        list.iter()
            .map(|s| s.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0))
            .sum()
    };
    let order_before = shots
        .iter()
        .enumerate()
        .map(|(i, s)| video_shot_label(s, i))
        .collect::<Vec<_>>()
        .join(" → ");
    let order_after = simulated
        .iter()
        .enumerate()
        .map(|(i, s)| video_shot_label(s, i))
        .collect::<Vec<_>>()
        .join(" → ");
    let preview = format!(
        "{}；镜头数 {}；总时长 {:.1} → {:.1} 秒；顺序：{} ⇒ {}。其他镜头与工程设置保持不变。",
        bits.join("；"),
        shots.len(),
        total(&shots),
        total(&simulated),
        order_before,
        order_after
    );
    let first_id = ops
        .first()
        .and_then(|op| op.get("shotId"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let label = shots
        .iter()
        .position(|s| s.get("id").and_then(|v| v.as_str()) == Some(first_id.as_str()))
        .map(|i| video_shot_label(&shots[i], i))
        .unwrap_or_else(|| "镜头".to_owned());
    let args = json!({
        "projectId": project_id,
        "workKey": work.work_key,
        "baseVersion": work.version_token,
        "ops": ops,
        "objectKind": "shot",
        "objectId": first_id,
        "objectParentId": video_id,
        "objectLabel": label,
    });
    Ok((
        args,
        format!("视频工程《{}》 · {label}", work.title),
        preview,
    ))
}

fn count_before_xiaojie(text: &str) -> Option<usize> {
    let chars: Vec<char> = text.chars().collect();
    for i in 0..chars.len().saturating_sub(1) {
        if chars[i] != '小' || chars[i + 1] != '节' {
            continue;
        }
        let mut j = i;
        while j > 0 && chars[j - 1].is_whitespace() {
            j -= 1;
        }
        let mut start = j;
        while start > 0 {
            let c = chars[start - 1];
            if c.is_ascii_digit()
                || matches!(
                    c,
                    '一' | '两' | '二' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '十'
                )
            {
                start -= 1;
            } else {
                break;
            }
        }
        if start == j {
            continue;
        }
        let token: String = chars[start..j].iter().collect();
        if let Ok(n) = token.parse::<usize>() {
            if n > 0 {
                return Some(n);
            }
            continue;
        }
        let token_chars: Vec<char> = token.chars().collect();
        if let Some((n, _)) = parse_locate_number(&token_chars, 0) {
            if n > 0 {
                return Some(n as usize);
            }
        }
    }
    None
}

fn music_notes_hash(notes: &[u16], bpm: u32) -> String {
    short_content_hash(&[
        &notes
            .iter()
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(","),
        &bpm.to_string(),
    ])
}

/// 没有模型给的新音符时的确定性兜底：整体升高一个纯五度（必要时降为四度），
/// 听感更亮更快，但不改 BPM，也不会动段落外音符。
fn brighter_notes(notes: &[u16]) -> Vec<u16> {
    let lift = if notes.iter().any(|n| *n as u32 + 7 > 108) {
        5
    } else {
        7
    };
    notes
        .iter()
        .map(|n| ((*n as u32 + lift).min(120)) as u16)
        .collect()
}

fn plan_music_section_edit(
    root: &Path,
    project_id: &str,
    work: &ScopedWorkSummary,
    text: &str,
    llm_args: Option<&Value>,
) -> Result<(Value, String, String), String> {
    let track_id = work.work_key.strip_prefix("music:").unwrap_or("");
    if track_id.is_empty() {
        return Err("目标作品不是音乐曲目".to_owned());
    }
    let track = music_list(root)
        .get("tracks")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                .find(|t| t.id == track_id)
        })
        .ok_or_else(|| format!("找不到音乐曲目 {track_id}"))?;
    const NOTES_PER_BAR: usize = 4;
    let total_bars = (track.notes.len() + NOTES_PER_BAR - 1) / NOTES_PER_BAR;
    if total_bars == 0 {
        return Err("这首曲目还没有音符，无法按小节编辑".to_owned());
    }
    let llm_start = llm_args
        .and_then(|a| a.get("startBar"))
        .and_then(|v| v.as_u64())
        .map(|v| v as usize);
    let llm_count = llm_args
        .and_then(|a| a.get("barCount"))
        .and_then(|v| v.as_u64())
        .map(|v| v as usize);
    let section = track
        .sections
        .iter()
        .find(|s| !s.label.trim().is_empty() && text.contains(s.label.trim()))
        .or_else(|| {
            llm_args
                .and_then(|a| a.get("sectionId").or_else(|| a.get("sectionLabel")))
                .and_then(|v| v.as_str())
                .and_then(|q| track.sections.iter().find(|s| s.id == q || s.label == q))
        });
    let start_bar = llm_start
        .or_else(|| section.map(|s| s.start_bar))
        .or_else(|| ordinal_after_di(text, &['小']).map(|n| n as usize))
        .ok_or_else(|| {
            let labels = track
                .sections
                .iter()
                .map(|s| {
                    format!(
                        "{}（第 {}–{} 小节）",
                        s.label,
                        s.start_bar,
                        s.start_bar + s.bar_count - 1
                    )
                })
                .collect::<Vec<_>>()
                .join("、");
            if labels.is_empty() {
                format!("这首曲目共 {total_bars} 小节，请说明要改第几小节（例如「第 3 小节」）")
            } else {
                format!("请说明要改哪一段：{labels}，或直接说第几小节（共 {total_bars} 小节）")
            }
        })?;
    if start_bar < 1 || start_bar > total_bars {
        return Err(format!(
            "第 {start_bar} 小节不存在；这首曲目共 {total_bars} 小节"
        ));
    }
    let bar_count = llm_count
        .or_else(|| count_before_xiaojie(text))
        .or_else(|| section.map(|s| s.bar_count))
        .unwrap_or(1)
        .max(1);
    if start_bar.saturating_sub(1) + bar_count > total_bars {
        return Err(format!(
            "第 {start_bar} 小节起改 {bar_count} 小节会超出曲目范围（共 {total_bars} 小节）"
        ));
    }
    let start_idx = (start_bar - 1) * NOTES_PER_BAR;
    let end_idx = ((start_bar - 1 + bar_count) * NOTES_PER_BAR).min(track.notes.len());
    let old_notes = track.notes[start_idx..end_idx].to_vec();
    let llm_notes: Vec<u16> = llm_args
        .and_then(|a| a.get("notes"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|n| n.as_u64())
                .map(|n| n.min(127) as u16)
                .collect()
        })
        .unwrap_or_default();
    let new_notes = if llm_notes.is_empty() {
        brighter_notes(&old_notes)
    } else {
        llm_notes
    };
    if new_notes.is_empty() || new_notes.len() > 64 {
        return Err("新段落音符数量需在 1..=64 之间".to_owned());
    }
    let before_total = track.notes.len() as f64 * (30.0 / track.bpm.max(40) as f64).max(0.18);
    let new_total_notes = track.notes.len() - old_notes.len() + new_notes.len();
    let after_total = new_total_notes as f64 * (30.0 / track.bpm.max(40) as f64).max(0.18);
    let section_label = section
        .map(|s| s.label.clone())
        .unwrap_or_else(|| format!("第 {start_bar} 小节"));
    let notes_hash = music_notes_hash(&track.notes, track.bpm);
    let preview = format!(
        "{}（第 {}–{} 小节）：音符 {:?} → {:?}；演奏时长 {:.1} → {:.1} 秒（BPM {} 不变）；段落外音符与其他字段保持不变。",
        section_label,
        start_bar,
        start_bar - 1 + bar_count,
        old_notes,
        new_notes,
        before_total,
        after_total,
        track.bpm
    );
    let label = format!(
        "{}（第 {}–{} 小节）",
        section_label,
        start_bar,
        start_bar - 1 + bar_count
    );
    let args = json!({
        "projectId": project_id,
        "workKey": work.work_key,
        "baseVersion": work.version_token,
        "notesHash": notes_hash,
        "startBar": start_bar,
        "barCount": bar_count,
        "notes": new_notes,
        "objectKind": "bar-range",
        "objectId": format!("bar-{start_bar}-{}", start_bar - 1 + bar_count),
        "objectParentId": track.id,
        "objectLabel": label,
    });
    Ok((
        args,
        format!("音乐曲目《{}》 · {label}", work.title),
        preview,
    ))
}

fn looks_like_batch_backfill(text: &str) -> bool {
    let t = text.trim();
    [
        "都回填",
        "全部回填",
        "批量回填",
        "能回填的都",
        "把所有完成",
        "全部写回",
    ]
    .iter()
    .any(|k| t.contains(k))
}

fn looks_like_image_result_apply(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么") || t.contains("如何") {
        return false;
    }
    ["回填", "应用结果", "结果好了", "生成好了", "任务完成了"]
        .iter()
        .any(|k| t.contains(k))
        && ["图", "结果", "任务", "格", "头像", "插画", "重绘"]
            .iter()
            .any(|k| t.contains(k))
}

fn looks_like_design_export(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么") || t.contains("如何") {
        return false;
    }
    ["导出", "输出"].iter().any(|k| t.contains(k))
        && ["PNG", "png", "图片", "海报", "设计", "画布"]
            .iter()
            .any(|k| t.contains(k))
}

fn looks_like_novel_rewrite(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么改") || t.contains("如何改") {
        return false;
    }
    ["改得", "改成", "改写", "润色", "更紧凑", "更生动", "重写"]
        .iter()
        .any(|k| t.contains(k))
        && ["段", "选", "正文", "这一章"].iter().any(|k| t.contains(k))
}

fn looks_like_novel_continue(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么续写") || t.contains("如何续写") {
        return false;
    }
    ["接着", "续写", "往下写", "继续写"]
        .iter()
        .any(|k| t.contains(k))
        && ["章", "正文", "这段", "这一段"]
            .iter()
            .any(|k| t.contains(k))
}

fn looks_like_novel_outline(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么") || t.contains("如何") {
        return false;
    }
    t.contains("大纲")
        && ["新建", "创建", "生成", "补", "做", "写", "加"]
            .iter()
            .any(|k| t.contains(k))
}

fn novel_chapter_target<'a>(book: &'a NovelBook, text: &str) -> Option<&'a NovelChapter> {
    let ordinal = ordinal_after_di(text, &['章']);
    if let Some(n) = ordinal {
        if let Some(c) = book.chapters.get(n.saturating_sub(1) as usize) {
            return Some(c);
        }
        if let Some(c) = book.chapters.iter().find(|c| {
            c.title.contains(&format!("第{n}章")) || c.title.contains(&format!("第 {n} 章"))
        }) {
            return Some(c);
        }
        return None;
    }
    if book.chapters.len() == 1 {
        return book.chapters.first();
    }
    if text.contains("这一章") || text.contains("当前章") || text.contains("这章") {
        return book.chapters.last();
    }
    book.chapters
        .iter()
        .find(|c| !c.title.trim().is_empty() && text.contains(c.title.trim()))
}

fn novel_chapter_preview(content: &str, max_chars: usize) -> String {
    preview(content, max_chars)
}

fn call_novel_json(
    root: &Path,
    provider_id: Option<&str>,
    model: &str,
    system: &str,
    user: &str,
) -> Result<Value, String> {
    let msgs = [
        ChatMessageInput {
            role: "system".to_owned(),
            content: system.to_owned(),
        },
        ChatMessageInput {
            role: "user".to_owned(),
            content: user.to_owned(),
        },
    ];
    let reply =
        chat_complete_v2_blocking(root, &msgs, provider_id, Some(model), Some(2200), Some(0.7))?;
    extract_json_value(&reply.content)
}

fn tail_chars(text: &str, max_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    let start = chars.len().saturating_sub(max_chars);
    chars[start..].iter().collect()
}

fn new_dialogue_ticket(
    run_id: &str,
    thread_id: &str,
    project_id: &str,
    work_key: &str,
    tool_name: &str,
    args_payload: Value,
    target_summary: String,
    diff_preview: String,
    base_version: &str,
    cost: &str,
) -> DialogueApprovalTicket {
    let now = now_secs();
    DialogueApprovalTicket {
        ticket_id: new_id("apr"),
        run_id: run_id.to_owned(),
        thread_id: thread_id.to_owned(),
        tool_name: tool_name.to_owned(),
        project_id: project_id.to_owned(),
        work_key: work_key.to_owned(),
        args_digest: canonical_digest(&args_payload),
        args_payload,
        target_summary,
        diff_preview,
        base_version: base_version.to_owned(),
        estimated_cost: cost.to_owned(),
        expires_at: now + 1800,
        created_at: now,
        status: "pending".to_owned(),
        resolved_at: None,
        consumed_at: None,
    }
}

fn parse_hex_color(hex: &str) -> Option<[u8; 4]> {
    let h = hex.trim().trim_start_matches('#');
    let p = |s: &str| u8::from_str_radix(s, 16).ok();
    match h.len() {
        3 => Some([p(&h[0..1])? * 17, p(&h[1..2])? * 17, p(&h[2..3])? * 17, 255]),
        6 => Some([p(&h[0..2])?, p(&h[2..4])?, p(&h[4..6])?, 255]),
        8 => Some([p(&h[0..2])?, p(&h[2..4])?, p(&h[4..6])?, p(&h[6..8])?]),
        _ => None,
    }
}

fn blend_channel(d: f32, s: f32, mode: &str) -> f32 {
    match mode {
        "multiply" => d * s,
        "screen" => 1.0 - (1.0 - d) * (1.0 - s),
        "overlay" => {
            if d < 0.5 {
                2.0 * d * s
            } else {
                1.0 - 2.0 * (1.0 - d) * (1.0 - s)
            }
        }
        "darken" => d.min(s),
        "lighten" => d.max(s),
        _ => s,
    }
}

fn blend_pixel(
    img: &mut image::RgbaImage,
    x: i64,
    y: i64,
    color: [u8; 4],
    opacity: f32,
    mode: &str,
) {
    let (w, h) = img.dimensions();
    if x < 0 || y < 0 || x >= w as i64 || y >= h as i64 {
        return;
    }
    let a = (color[3] as f32 / 255.0 * opacity.clamp(0.0, 1.0)).clamp(0.0, 1.0);
    if a <= 0.0 {
        return;
    }
    let dst = img.get_pixel_mut(x as u32, y as u32);
    let da = dst[3] as f32 / 255.0;
    let out_a = a + da * (1.0 - a);
    if out_a <= 0.0 {
        return;
    }
    for i in 0..3 {
        let src = color[i] as f32 / 255.0;
        let d = dst[i] as f32 / 255.0;
        let blended = blend_channel(d, src, mode);
        let out = (d * da * (1.0 - a) + blended * a) / out_a;
        dst[i] = (out * 255.0).round().clamp(0.0, 255.0) as u8;
    }
    dst[3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
}

fn draw_shape(
    img: &mut image::RgbaImage,
    kind: &str,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    color: [u8; 4],
    opacity: f32,
    stroke_width: f64,
    blend_mode: &str,
) {
    let left = x.round() as i64;
    let top = y.round() as i64;
    let width = w.round().max(1.0) as i64;
    let height = h.round().max(1.0) as i64;
    match kind {
        "ellipse" => {
            let cx = left as f64 + width as f64 / 2.0;
            let cy = top as f64 + height as f64 / 2.0;
            let rx = (width as f64 / 2.0).max(0.5);
            let ry = (height as f64 / 2.0).max(0.5);
            for yy in top..(top + height) {
                for xx in left..(left + width) {
                    let dx = (xx as f64 + 0.5 - cx) / rx;
                    let dy = (yy as f64 + 0.5 - cy) / ry;
                    if dx * dx + dy * dy <= 1.0 {
                        blend_pixel(img, xx, yy, color, opacity, blend_mode);
                    }
                }
            }
        }
        "line" => {
            let steps = width.max(height).max(1) as usize;
            let thickness = stroke_width.round().max(1.0) as i64;
            for s in 0..=steps {
                let t = s as f64 / steps as f64;
                let px = (left as f64 + (width as f64 - 1.0) * t).round() as i64;
                let py = (top as f64 + (height as f64 - 1.0) * t).round() as i64;
                for oy in -thickness..=thickness {
                    for ox in -thickness..=thickness {
                        blend_pixel(img, px + ox, py + oy, color, opacity, blend_mode);
                    }
                }
            }
        }
        _ => {
            for yy in top..(top + height) {
                for xx in left..(left + width) {
                    blend_pixel(img, xx, yy, color, opacity, blend_mode);
                }
            }
        }
    }
}

fn design_asset_path(root: &Path, node: &Value) -> Option<PathBuf> {
    if let Some(id) = node.get("assetId").and_then(|v| v.as_str()) {
        if let Ok(Some(meta)) = design_db::get_asset(root, id) {
            let path = PathBuf::from(meta.file_path);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    if let Some(src) = node.get("src").and_then(|v| v.as_str()) {
        let path = PathBuf::from(src);
        if path.is_file() {
            let canon = path.canonicalize().ok()?;
            let root_canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
            if canon.starts_with(&root_canon) {
                return Some(canon);
            }
        }
    }
    None
}

fn rotate_image_bilinear(src: &image::RgbaImage, degrees: f64) -> image::RgbaImage {
    let (w, h) = src.dimensions();
    if w == 0 || h == 0 {
        return src.clone();
    }
    let rad = degrees.to_radians();
    let (sin, cos) = rad.sin_cos();
    let nw = ((w as f64 * cos.abs() + h as f64 * sin.abs()).ceil() as u32).max(1);
    let nh = ((w as f64 * sin.abs() + h as f64 * cos.abs()).ceil() as u32).max(1);
    let cx0 = w as f64 / 2.0;
    let cy0 = h as f64 / 2.0;
    let cx1 = nw as f64 / 2.0;
    let cy1 = nh as f64 / 2.0;
    let mut out = image::RgbaImage::new(nw, nh);
    let sample = |x: i64, y: i64| -> [f32; 4] {
        if x < 0 || y < 0 || x >= w as i64 || y >= h as i64 {
            [0.0, 0.0, 0.0, 0.0]
        } else {
            let p = src.get_pixel(x as u32, y as u32).0;
            [p[0] as f32, p[1] as f32, p[2] as f32, p[3] as f32]
        }
    };
    for y in 0..nh {
        for x in 0..nw {
            let dx = x as f64 + 0.5 - cx1;
            let dy = y as f64 + 0.5 - cy1;
            let sx = cos * dx + sin * dy + cx0 - 0.5;
            let sy = -sin * dx + cos * dy + cy0 - 0.5;
            let x0 = sx.floor();
            let y0 = sy.floor();
            let fx = (sx - x0) as f32;
            let fy = (sy - y0) as f32;
            let (x0, y0) = (x0 as i64, y0 as i64);
            let p00 = sample(x0, y0);
            let p10 = sample(x0 + 1, y0);
            let p01 = sample(x0, y0 + 1);
            let p11 = sample(x0 + 1, y0 + 1);
            let mut rgba = [0u8; 4];
            for c in 0..4 {
                let top = p00[c] * (1.0 - fx) + p10[c] * fx;
                let bottom = p01[c] * (1.0 - fx) + p11[c] * fx;
                let v = top * (1.0 - fy) + bottom * fy;
                rgba[c] = v.round().clamp(0.0, 255.0) as u8;
            }
            out.put_pixel(x, y, image::Rgba(rgba));
        }
    }
    out
}

fn draw_image_node(
    canvas: &mut image::RgbaImage,
    asset_path: &Path,
    rect: (f64, f64, f64, f64),
    opacity: f32,
    rotation: f64,
    crop: Option<(f64, f64, f64, f64)>,
    blend_mode: &str,
) -> Result<(), String> {
    let mut src = image::open(asset_path).map_err(|e| format!("读取图层素材失败：{e}"))?;
    if let Some((cx, cy, cw0, ch0)) = crop {
        let (full_w, full_h) = src.dimensions();
        let cx = cx.round().clamp(0.0, full_w.saturating_sub(1) as f64) as u32;
        let cy = cy.round().clamp(0.0, full_h.saturating_sub(1) as f64) as u32;
        let cw0 = cw0.round().max(1.0).min((full_w - cx).max(1) as f64) as u32;
        let ch0 = ch0.round().max(1.0).min((full_h - cy).max(1) as f64) as u32;
        src = src.crop_imm(cx, cy, cw0, ch0);
    }
    let rot = ((rotation % 360.0) + 360.0) % 360.0;
    src = if (rot - 90.0).abs() < 0.5 {
        src.rotate90()
    } else if (rot - 180.0).abs() < 0.5 {
        src.rotate180()
    } else if (rot - 270.0).abs() < 0.5 {
        src.rotate270()
    } else if rot > 0.5 {
        image::DynamicImage::ImageRgba8(rotate_image_bilinear(&src.to_rgba8(), rot))
    } else {
        src
    };
    let (cw, ch) = canvas.dimensions();
    let (x, y, w, h) = rect;
    let bx = x.round().max(0.0) as u32;
    let by = y.round().max(0.0) as u32;
    let bw = w.round().max(1.0) as u32;
    let bh = h.round().max(1.0) as u32;
    if bx >= cw || by >= ch {
        return Ok(());
    }
    let bw = bw.min(cw - bx);
    let bh = bh.min(ch - by);
    let (sw, sh) = src.dimensions();
    if sw == 0 || sh == 0 {
        return Ok(());
    }
    // cover：等比放大到填满目标框，再居中裁切。
    let scale = (bw as f64 / sw as f64).max(bh as f64 / sh as f64);
    let rw = (sw as f64 * scale).round().max(1.0) as u32;
    let rh = (sh as f64 * scale).round().max(1.0) as u32;
    let resized = src
        .resize_exact(rw, rh, image::imageops::FilterType::Lanczos3)
        .to_rgba8();
    let crop_x = (rw.saturating_sub(bw)) / 2;
    let crop_y = (rh.saturating_sub(bh)) / 2;
    let cropped =
        image::imageops::crop_imm(&resized, crop_x, crop_y, bw.min(rw), bh.min(rh)).to_image();
    let overlay = cropped;
    for (ox, oy, pixel) in overlay.enumerate_pixels() {
        blend_pixel(
            canvas,
            bx as i64 + ox as i64,
            by as i64 + oy as i64,
            [pixel[0], pixel[1], pixel[2], pixel[3]],
            opacity,
            blend_mode,
        );
    }
    Ok(())
}

#[derive(Clone)]
struct TextOverlay {
    lines: Vec<String>,
    x: f64,
    y: f64,
    font_size: f64,
    color: [u8; 4],
    opacity: f32,
    font_file: String,
    line_height: f64,
    align: String,
    blend_mode: String,
}

fn wrap_text(text: &str, font_size: f64, max_width: f64) -> Vec<String> {
    let mut out = Vec::new();
    for raw_line in text.split('\n') {
        if raw_line.is_empty() {
            out.push(String::new());
            continue;
        }
        let mut line = String::new();
        let mut width = 0.0f64;
        for ch in raw_line.chars() {
            let cw = if ch.is_ascii() {
                font_size * 0.55
            } else {
                font_size
            };
            if width + cw > max_width && !line.is_empty() {
                out.push(line.clone());
                line.clear();
                width = 0.0;
            }
            line.push(ch);
            width += cw;
        }
        if !line.is_empty() {
            out.push(line);
        }
    }
    if out.is_empty() {
        out.push(String::new());
    }
    out
}

fn collect_export_nodes(
    root: &Path,
    canvas: &mut image::RgbaImage,
    nodes: &[Value],
    offset: (f64, f64),
    overlays: &mut Vec<TextOverlay>,
    warnings: &mut Vec<String>,
) -> Result<(), String> {
    for node in nodes {
        if !node
            .get("visible")
            .and_then(|v| v.as_bool())
            .unwrap_or(true)
        {
            continue;
        }
        let ty = node.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let transform = node.get("transform").cloned().unwrap_or_else(|| json!({}));
        let tx = transform.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0) + offset.0;
        let tyy = transform.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0) + offset.1;
        let tw = transform
            .get("width")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let th = transform
            .get("height")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let opacity = node.get("opacity").and_then(|v| v.as_f64()).unwrap_or(1.0) as f32;
        let rotation = transform
            .get("rotation")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let blend = node
            .get("blendMode")
            .and_then(|v| v.as_str())
            .unwrap_or("normal");
        let name = node.get("name").and_then(|v| v.as_str()).unwrap_or(ty);
        const SUPPORTED_BLEND: [&str; 6] = [
            "normal", "multiply", "screen", "overlay", "darken", "lighten",
        ];
        if matches!(ty, "image" | "shape") && !SUPPORTED_BLEND.contains(&blend) {
            warnings.push(format!(
                "图层「{name}」的混合模式 {blend} 不支持，按 normal 渲染"
            ));
        }
        let rot_norm = ((rotation % 360.0) + 360.0) % 360.0;
        if ty == "text" && rot_norm.abs() > 0.5 {
            warnings.push(format!("文字图层「{name}」的旋转未参与导出，按 0° 渲染"));
        }
        match ty {
            "image" => {
                let Some(path) = design_asset_path(root, node) else {
                    let name = node
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("图片图层");
                    return Err(format!("图层「{name}」引用的素材缺失，无法导出"));
                };
                let crop = node.get("crop").and_then(|c| {
                    Some((
                        c.get("x")?.as_f64()?,
                        c.get("y")?.as_f64()?,
                        c.get("width")?.as_f64()?,
                        c.get("height")?.as_f64()?,
                    ))
                });
                draw_image_node(
                    canvas,
                    &path,
                    (tx, tyy, tw, th),
                    opacity,
                    rotation,
                    crop,
                    blend,
                )?;
            }
            "shape" => {
                let kind = node
                    .get("shapeKind")
                    .and_then(|v| v.as_str())
                    .unwrap_or("rect");
                let fill = node
                    .get("fill")
                    .and_then(|v| v.as_str())
                    .unwrap_or("#F05A36");
                let color = parse_hex_color(fill).unwrap_or([240, 90, 54, 255]);
                let stroke = node
                    .get("strokeWidth")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                draw_shape(canvas, kind, tx, tyy, tw, th, color, opacity, stroke, blend);
            }
            "text" => {
                let text = node.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if text.trim().is_empty() {
                    continue;
                }
                let style = node.get("style").cloned().unwrap_or_else(|| json!({}));
                let font_size = style
                    .get("fontSize")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(36.0);
                let font_family = style
                    .get("fontFamily")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let color = style
                    .get("color")
                    .and_then(|v| v.as_str())
                    .and_then(parse_hex_color)
                    .unwrap_or([23, 27, 31, 255]);
                let line_height = style
                    .get("lineHeight")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(1.35);
                let align = style
                    .get("textAlign")
                    .and_then(|v| v.as_str())
                    .unwrap_or("left")
                    .to_owned();
                let font_file = if font_family.contains("SimHei") || font_family.contains("黑体")
                {
                    "C:/Windows/Fonts/simhei.ttf".to_owned()
                } else if font_family.contains("SimSun") || font_family.contains("宋体") {
                    "C:/Windows/Fonts/simsun.ttc".to_owned()
                } else {
                    "C:/Windows/Fonts/msyh.ttc".to_owned()
                };
                let lines = wrap_text(text, font_size, tw.max(16.0));
                let max_line = lines
                    .iter()
                    .map(|l| {
                        l.chars()
                            .map(|c| {
                                if c.is_ascii() {
                                    font_size * 0.55
                                } else {
                                    font_size
                                }
                            })
                            .sum::<f64>()
                    })
                    .fold(0.0f64, f64::max);
                let x = match align.as_str() {
                    "center" => tx + (tw - max_line) / 2.0,
                    "right" => tx + tw - max_line,
                    _ => tx,
                };
                overlays.push(TextOverlay {
                    lines,
                    x,
                    y: tyy,
                    font_size,
                    color,
                    opacity,
                    font_file,
                    line_height,
                    align,
                    blend_mode: blend.to_owned(),
                });
            }
            "group" => {
                let children = node
                    .get("children")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                collect_export_nodes(root, canvas, &children, (tx, tyy), overlays, warnings)?;
            }
            _ => {}
        }
    }
    Ok(())
}

fn escape_ffmpeg_path(path: &str) -> String {
    path.replace('\\', "/").replace(':', "\\:")
}

fn render_text_overlay_png(
    ffmpeg: &Path,
    width: u32,
    height: u32,
    ov: &TextOverlay,
    out_path: &Path,
) -> Result<(), String> {
    let line_step = (ov.font_size * ov.line_height).max(ov.font_size);
    let font = escape_ffmpeg_path(&ov.font_file);
    let rgb = format!(
        "0x{:02X}{:02X}{:02X}",
        ov.color[0], ov.color[1], ov.color[2]
    );
    let alpha = (ov.opacity * (ov.color[3] as f32 / 255.0)).clamp(0.0, 1.0);
    let mut filters = vec!["format=rgba".to_owned(), "geq=r=0:g=0:b=0:a=0".to_owned()];
    for (j, line) in ov.lines.iter().enumerate() {
        let text_path = out_path.with_extension(format!("txt-{j}"));
        std::fs::write(&text_path, line).map_err(|e| format!("写入文字缓存失败：{e}"))?;
        let textfile = escape_ffmpeg_path(&text_path.to_string_lossy());
        filters.push(format!(
            "drawtext=fontfile='{font}':textfile='{textfile}':fontsize={:.1}:fontcolor={rgb}@{alpha:.3}:x={:.1}:y={:.1}",
            ov.font_size,
            ov.x,
            ov.y + j as f64 * line_step
        ));
    }
    let output = std::process::Command::new(ffmpeg)
        .arg("-y")
        .arg("-f")
        .arg("lavfi")
        .arg("-i")
        .arg(format!("color=c=black:s={width}x{height}:d=1"))
        .arg("-vf")
        .arg(filters.join(","))
        .arg("-frames:v")
        .arg("1")
        .arg("-update")
        .arg("1")
        .arg(out_path)
        .output()
        .map_err(|e| format!("启动 ffmpeg 渲染文字叠加层失败：{e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "ffmpeg 渲染文字叠加层失败（退出码 {:?}）：{}",
            output.status.code(),
            err.chars().take(300).collect::<String>()
        ));
    }
    Ok(())
}

fn apply_text_overlays(
    base_path: &Path,
    overlays: &[TextOverlay],
    out_path: &Path,
    text_dir: &Path,
) -> Result<(), String> {
    if overlays.is_empty() {
        std::fs::copy(base_path, out_path).map_err(|e| format!("写入导出文件失败：{e}"))?;
        return Ok(());
    }
    if overlays.iter().any(|ov| ov.blend_mode != "normal") {
        return apply_text_overlays_blended(base_path, overlays, out_path, text_dir);
    }
    let ffmpeg = crate::video_tools::ffmpeg_path()
        .map_err(|e| format!("当前环境没有可用的 ffmpeg，无法渲染文字图层：{e}"))?;
    std::fs::create_dir_all(text_dir).map_err(|e| format!("创建文字缓存目录失败：{e}"))?;
    let mut filters: Vec<String> = Vec::new();
    for (i, ov) in overlays.iter().enumerate() {
        let line_step = (ov.font_size * ov.line_height).max(ov.font_size);
        let font = escape_ffmpeg_path(&ov.font_file);
        let rgb = format!(
            "0x{:02X}{:02X}{:02X}",
            ov.color[0], ov.color[1], ov.color[2]
        );
        let alpha = (ov.opacity * (ov.color[3] as f32 / 255.0)).clamp(0.0, 1.0);
        for (j, line) in ov.lines.iter().enumerate() {
            let text_path = text_dir.join(format!("text-{i}-{j}.txt"));
            std::fs::write(&text_path, line).map_err(|e| format!("写入文字缓存失败：{e}"))?;
            let textfile = escape_ffmpeg_path(&text_path.to_string_lossy());
            filters.push(format!(
                "drawtext=fontfile='{font}':textfile='{textfile}':fontsize={:.1}:fontcolor={rgb}@{alpha:.3}:x={:.1}:y={:.1}",
                ov.font_size,
                ov.x,
                ov.y + j as f64 * line_step
            ));
        }
    }
    let output = std::process::Command::new(&ffmpeg)
        .arg("-y")
        .arg("-i")
        .arg(base_path)
        .arg("-vf")
        .arg(filters.join(","))
        .arg("-frames:v")
        .arg("1")
        .arg("-update")
        .arg("1")
        .arg(out_path)
        .output()
        .map_err(|e| format!("启动 ffmpeg 渲染文字失败：{e}"))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "ffmpeg 渲染文字失败（退出码 {:?}）：{}",
            output.status.code(),
            err.chars().take(300).collect::<String>()
        ));
    }
    Ok(())
}

fn apply_text_overlays_blended(
    base_path: &Path,
    overlays: &[TextOverlay],
    out_path: &Path,
    text_dir: &Path,
) -> Result<(), String> {
    let ffmpeg = crate::video_tools::ffmpeg_path()
        .map_err(|e| format!("当前环境没有可用的 ffmpeg，无法渲染文字图层：{e}"))?;
    std::fs::create_dir_all(text_dir).map_err(|e| format!("创建文字缓存目录失败：{e}"))?;
    let mut canvas = image::open(base_path)
        .map_err(|e| format!("读取文字底图失败：{e}"))?
        .to_rgba8();
    let (width, height) = canvas.dimensions();
    for (i, ov) in overlays.iter().enumerate() {
        let overlay_path = text_dir.join(format!("overlay-{i}.png"));
        render_text_overlay_png(&ffmpeg, width, height, ov, &overlay_path)?;
        let overlay = image::open(&overlay_path)
            .map_err(|e| format!("读取文字叠加层失败：{e}"))?
            .to_rgba8();
        for (x, y, p) in overlay.enumerate_pixels() {
            if p[3] == 0 {
                continue;
            }
            blend_pixel(
                &mut canvas,
                x as i64,
                y as i64,
                [p[0], p[1], p[2], p[3]],
                1.0,
                &ov.blend_mode,
            );
        }
    }
    canvas
        .save_with_format(out_path, image::ImageFormat::Png)
        .map_err(|e| format!("写入带混合文字 PNG 失败：{e}"))?;
    Ok(())
}

fn render_design_png(
    root: &Path,
    doc: &design_db::DesignDocRecord,
    out_path: &Path,
) -> Result<(u32, u32, Vec<String>), String> {
    let value: Value = serde_json::from_str(&doc.doc_json)
        .map_err(|e| format!("设计工程 docJson 无法解析：{e}"))?;
    let canvas = value.get("canvas").cloned().unwrap_or_else(|| json!({}));
    let width = canvas
        .get("width")
        .and_then(|v| v.as_u64())
        .unwrap_or(1024)
        .clamp(64, 8192) as u32;
    let height = canvas
        .get("height")
        .and_then(|v| v.as_u64())
        .unwrap_or(1024)
        .clamp(64, 8192) as u32;
    let bg = canvas
        .get("background")
        .and_then(|v| v.as_str())
        .and_then(parse_hex_color)
        .unwrap_or([255, 255, 255, 255]);
    let mut img = image::RgbaImage::from_pixel(width, height, image::Rgba(bg));
    let children = value
        .get("children")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut overlays: Vec<TextOverlay> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    collect_export_nodes(
        root,
        &mut img,
        &children,
        (0.0, 0.0),
        &mut overlays,
        &mut warnings,
    )?;
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败：{e}"))?;
    }
    let base_path = out_path.with_extension("base.png");
    img.save_with_format(&base_path, image::ImageFormat::Png)
        .map_err(|e| format!("写入导出底图失败：{e}"))?;
    let text_dir = out_path.with_extension("text");
    apply_text_overlays(&base_path, &overlays, out_path, &text_dir)?;
    let _ = std::fs::remove_file(&base_path);
    let _ = std::fs::remove_dir_all(&text_dir);
    let verify = image::open(out_path).map_err(|e| format!("导出后无法读取 PNG：{e}"))?;
    if verify.dimensions() != (width, height) {
        return Err("导出 PNG 尺寸与画布不一致，已停止".to_owned());
    }
    Ok((width, height, warnings))
}

fn canvas_selection_path(root: &Path) -> PathBuf {
    saios_dir(root).join("dialogue_selections.json")
}

fn canvas_selection_for(root: &Path, thread_id: &str) -> Option<Value> {
    let value: Value = read_json_or(&canvas_selection_path(root));
    value.get("selections")?.get(thread_id).cloned()
}

/// 编辑器「交给对话」绑定的章节：用户只说「选中的这一段」时用它补章节。
fn bound_novel_chapter<'a>(
    root: &Path,
    thread_id: &str,
    book: &'a NovelBook,
) -> Option<&'a NovelChapter> {
    let chapter_id = canvas_selection_for(root, thread_id)
        .filter(|s| s.get("kind").and_then(|v| v.as_str()) == Some("novel"))
        .and_then(|s| {
            s.get("chapterId")
                .and_then(|v| v.as_str())
                .map(str::to_owned)
        })?;
    book.chapters.iter().find(|c| c.id == chapter_id)
}

fn clear_canvas_selection(root: &Path, thread_id: &str) -> Result<(), String> {
    let path = canvas_selection_path(root);
    let mut value: Value = read_json_or(&path);
    if let Some(obj) = value.get_mut("selections").and_then(|v| v.as_object_mut()) {
        obj.remove(thread_id);
    }
    write_json_atomic(&path, &value)
}

/// 画布选定区域回传：把「工程 / 图层 / 蒙版文件 / 提示词」绑定到当前会话，
/// 供用户在对话里说「只修改蒙版里这一块」时直接使用；只接受工作区内的蒙版文件。
pub fn dialogue_bind_selection(
    root: &Path,
    thread_id: &str,
    project_id: &str,
    work_key: &str,
    layer_id: &str,
    mask_path: &str,
    prompt: Option<&str>,
) -> Result<Value, String> {
    if thread_id.trim().is_empty() || project_id.trim().is_empty() || work_key.trim().is_empty() {
        return Err("绑定选区缺少会话或项目上下文".to_owned());
    }
    let doc_id = work_key
        .strip_prefix("image-studio:")
        .ok_or_else(|| "当前作品不是图像工程".to_owned())?;
    let scoped = scoped_works_for_project(root, project_id);
    if !scoped.iter().any(|w| w.work_key == work_key) {
        return Err("目标图像工程不属于当前项目，已拒绝".to_owned());
    }
    let doc = design_db::load_document(root, doc_id)?
        .ok_or_else(|| format!("找不到设计工程 {doc_id}"))?;
    let value: Value = serde_json::from_str(&doc.doc_json)
        .map_err(|e| format!("设计工程 docJson 无法解析：{e}"))?;
    let children = value
        .get("children")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let layer = children
        .iter()
        .find(|n| n.get("id").and_then(|v| v.as_str()) == Some(layer_id))
        .ok_or_else(|| format!("找不到图层 {layer_id}"))?;
    if layer.get("type").and_then(|v| v.as_str()) != Some("image") {
        return Err("只有图片图层可以局部重绘".to_owned());
    }
    let source_path = design_asset_path(root, layer)
        .ok_or_else(|| "图层引用的源图缺失，无法建立局部重绘选区".to_owned())?;
    let root_canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mask = PathBuf::from(mask_path);
    let mask_canon = mask
        .canonicalize()
        .map_err(|_| format!("蒙版文件不存在：{mask_path}"))?;
    if !mask_canon.starts_with(&root_canon) {
        return Err("蒙版文件必须位于本机云章数据目录内".to_owned());
    }
    let mask_img = image::open(&mask_canon).map_err(|e| format!("读不了蒙版图片：{e}"))?;
    let src_img = image::open(&source_path).map_err(|e| format!("读不了源图片：{e}"))?;
    if mask_img.dimensions() != src_img.dimensions() {
        return Err(format!(
            "蒙版尺寸 {}×{} 与源图 {}×{} 不一致，请重新导出蒙版",
            mask_img.dimensions().0,
            mask_img.dimensions().1,
            src_img.dimensions().0,
            src_img.dimensions().1
        ));
    }
    let mask_rgba = mask_img.to_rgba8();
    let total = (mask_rgba.width() as u64 * mask_rgba.height() as u64).max(1);
    let white = mask_rgba
        .pixels()
        .filter(|p| p[0] > 127 && p[1] > 127 && p[2] > 127)
        .count() as u64;
    let ratio = white as f64 / total as f64;
    if ratio <= 0.0001 || ratio >= 0.9999 {
        return Err(format!(
            "蒙版可重绘区域占比 {:.2}%%，接近全黑或全白；请明确框选要修改的区域（白色=重绘，黑色=保留）",
            ratio * 100.0
        ));
    }
    let layer_name = layer
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("图片图层")
        .to_owned();
    let summary = json!({
        "projectId": project_id,
        "workKey": work_key,
        "docId": doc_id,
        "docHash": short_content_hash(&[&doc.doc_json]),
        "layerId": layer_id,
        "layerHash": json_object_hash(layer),
        "layerName": layer_name,
        "maskPath": mask_canon.to_string_lossy(),
        "maskWidth": src_img.dimensions().0,
        "maskHeight": src_img.dimensions().1,
        "repaintRatio": ratio,
        "prompt": prompt.unwrap_or("").trim(),
        "createdAt": now_secs(),
    });
    let path = canvas_selection_path(root);
    let mut store: Value = read_json_or(&path);
    if !store.is_object() {
        store = json!({ "selections": {} });
    }
    let obj = store
        .as_object_mut()
        .ok_or_else(|| "选区存储损坏".to_owned())?;
    let selections = obj
        .entry("selections")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| "选区存储损坏".to_owned())?;
    selections.insert(thread_id.to_owned(), summary.clone());
    write_json_atomic(&path, &store)?;
    Ok(summary)
}

fn looks_like_mask_edit(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么") || t.contains("如何") {
        return false;
    }
    ["蒙版", "局部重绘", "局部修改", "这一块"]
        .iter()
        .any(|k| t.contains(k))
        && ["改", "重绘", "修改", "生成", "替换"]
            .iter()
            .any(|k| t.contains(k))
}

fn ratio_label_for_dims(width: u32, height: u32) -> &'static str {
    if width == 0 || height == 0 {
        return "1:1";
    }
    let ratio = width as f64 / height as f64;
    let candidates = [
        ("1:1", 1.0),
        ("16:9", 16.0 / 9.0),
        ("3:2", 1.5),
        ("2:3", 2.0 / 3.0),
        ("3:4", 0.75),
    ];
    candidates
        .iter()
        .min_by(|a, b| {
            (a.1 - ratio)
                .abs()
                .partial_cmp(&(b.1 - ratio).abs())
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(k, _)| *k)
        .unwrap_or("1:1")
}

fn comic_grid(panels_per_page: usize) -> (usize, usize) {
    match panels_per_page {
        1 => (1, 1),
        2 => (2, 1),
        3 | 4 => (2, 2),
        5 | 6 => (3, 2),
        _ => (3, 3),
    }
}

fn render_comic_page(
    root: &Path,
    comic: &ComicProject,
    page: usize,
    panels_per_page: usize,
    out_path: &Path,
) -> Result<(u32, u32), String> {
    const W: u32 = 1200;
    const H: u32 = 1600;
    const MARGIN: f64 = 40.0;
    const GAP: f64 = 20.0;
    let (cols, rows) = comic_grid(panels_per_page);
    let cell_w = (W as f64 - MARGIN * 2.0 - GAP * (cols as f64 - 1.0)) / cols as f64;
    let cell_h = (H as f64 - MARGIN * 2.0 - GAP * (rows as f64 - 1.0)) / rows as f64;
    let mut img = image::RgbaImage::from_pixel(W, H, image::Rgba([255, 255, 255, 255]));
    let mut overlays: Vec<TextOverlay> = Vec::new();
    let start_index = (page - 1) * panels_per_page;
    let root_canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    for slot in 0..panels_per_page {
        let idx = start_index + slot + 1;
        let Some(panel) = comic.panels.iter().find(|p| p.index == idx) else {
            continue;
        };
        let col = slot % cols;
        let row = slot / cols;
        if row >= rows {
            break;
        }
        let x = MARGIN + col as f64 * (cell_w + GAP);
        let y = MARGIN + row as f64 * (cell_h + GAP);
        let mut drew_image = false;
        if let Some(path) = panel
            .image_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let pb = PathBuf::from(path);
            if let Ok(canon) = pb.canonicalize() {
                if canon.starts_with(&root_canon) && canon.is_file() {
                    draw_image_node(
                        &mut img,
                        &canon,
                        (x, y, cell_w, cell_h),
                        1.0,
                        0.0,
                        None,
                        "normal",
                    )?;
                    drew_image = true;
                }
            }
        }
        if !drew_image {
            draw_shape(
                &mut img,
                "rect",
                x,
                y,
                cell_w,
                cell_h,
                [238, 238, 238, 255],
                1.0,
                0.0,
                "normal",
            );
            draw_shape(
                &mut img,
                "rect",
                x,
                y,
                cell_w,
                2.0,
                [180, 180, 180, 255],
                1.0,
                0.0,
                "normal",
            );
            draw_shape(
                &mut img,
                "rect",
                x,
                y + cell_h - 2.0,
                cell_w,
                2.0,
                [180, 180, 180, 255],
                1.0,
                0.0,
                "normal",
            );
            draw_shape(
                &mut img,
                "rect",
                x,
                y,
                2.0,
                cell_h,
                [180, 180, 180, 255],
                1.0,
                0.0,
                "normal",
            );
            draw_shape(
                &mut img,
                "rect",
                x + cell_w - 2.0,
                y,
                2.0,
                cell_h,
                [180, 180, 180, 255],
                1.0,
                0.0,
                "normal",
            );
            overlays.push(TextOverlay {
                lines: vec![
                    format!("第 {page} 页 · 第 {} 格", slot + 1),
                    "（此格尚未出图）".to_owned(),
                ],
                x: x + 16.0,
                y: y + 16.0,
                font_size: 26.0,
                color: [120, 120, 120, 255],
                opacity: 1.0,
                font_file: "C:/Windows/Fonts/msyh.ttc".to_owned(),
                line_height: 1.4,
                align: "left".to_owned(),
                blend_mode: "normal".to_owned(),
            });
        }
        if !panel.dialogue.trim().is_empty() {
            let box_h = 120.0f64.min(cell_h * 0.3);
            draw_shape(
                &mut img,
                "rect",
                x + 10.0,
                y + cell_h - box_h - 10.0,
                cell_w - 20.0,
                box_h,
                [255, 255, 255, 235],
                0.95,
                0.0,
                "normal",
            );
            let lines = wrap_text(&panel.dialogue, 26.0, cell_w - 44.0);
            overlays.push(TextOverlay {
                lines,
                x: x + 20.0,
                y: y + cell_h - box_h,
                font_size: 26.0,
                color: [17, 24, 39, 255],
                opacity: 1.0,
                font_file: "C:/Windows/Fonts/msyh.ttc".to_owned(),
                line_height: 1.35,
                align: "left".to_owned(),
                blend_mode: "normal".to_owned(),
            });
        }
    }
    overlays.push(TextOverlay {
        lines: vec![format!("{page}")],
        x: (W as f64 - 40.0),
        y: (H as f64 - 52.0),
        font_size: 24.0,
        color: [120, 120, 120, 255],
        opacity: 1.0,
        font_file: "C:/Windows/Fonts/msyh.ttc".to_owned(),
        line_height: 1.2,
        align: "right".to_owned(),
        blend_mode: "normal".to_owned(),
    });
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建漫画导出目录失败：{e}"))?;
    }
    let base_path = out_path.with_extension("base.png");
    img.save_with_format(&base_path, image::ImageFormat::Png)
        .map_err(|e| format!("写入漫画页底图失败：{e}"))?;
    let text_dir = out_path.with_extension("text");
    apply_text_overlays(&base_path, &overlays, out_path, &text_dir)?;
    let _ = std::fs::remove_file(&base_path);
    let _ = std::fs::remove_dir_all(&text_dir);
    let verify = image::open(out_path).map_err(|e| format!("导出后无法读取漫画页 PNG：{e}"))?;
    if verify.dimensions() != (W, H) {
        return Err("漫画页导出尺寸不正确，已停止".to_owned());
    }
    Ok((W, H))
}

fn looks_like_character_image(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么") || t.contains("如何") {
        return false;
    }
    ["头像", "三视图", "正侧背", "立绘", "插画", "角色图"]
        .iter()
        .any(|k| t.contains(k))
        && ["生成", "做", "画", "来一张", "出一张", "换"]
            .iter()
            .any(|k| t.contains(k))
}

fn looks_like_comic_panel_edit(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么做") || t.contains("如何做") {
        return false;
    }
    ["对白", "台词", "描述", "镜头"]
        .iter()
        .any(|k| t.contains(k))
        && t.contains("格")
        && ["改", "换", "调整", "设为", "写成"]
            .iter()
            .any(|k| t.contains(k))
}

fn looks_like_comic_pages_export(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么") || t.contains("如何") {
        return false;
    }
    ["导出", "输出"].iter().any(|k| t.contains(k))
        && ["页", "图片", "PNG", "png"].iter().any(|k| t.contains(k))
        && (t.contains("漫画") || t.contains("格") || t.contains("页"))
}

fn looks_like_comic_panel_regen(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么") || t.contains("如何") {
        return false;
    }
    ["重画", "重新生成", "重绘", "出图", "生成这一格"]
        .iter()
        .any(|k| t.contains(k))
        && ["格", "页"].iter().any(|k| t.contains(k))
}

fn pages_from_text(text: &str) -> Vec<usize> {
    let chars: Vec<char> = text.chars().collect();
    if let Some(qian) = chars.iter().position(|c| *c == '前') {
        if let Some(ye) = chars.iter().rposition(|c| *c == '页') {
            if ye > qian {
                let mut start = ye;
                while start > qian + 1 {
                    let c = chars[start - 1];
                    if c.is_ascii_digit()
                        || matches!(
                            c,
                            '一' | '两'
                                | '二'
                                | '三'
                                | '四'
                                | '五'
                                | '六'
                                | '七'
                                | '八'
                                | '九'
                                | '十'
                        )
                    {
                        start -= 1;
                    } else {
                        break;
                    }
                }
                if start < ye {
                    let token: Vec<char> = chars[start..ye].to_vec();
                    if let Some((n, _)) = parse_locate_number(&token, 0) {
                        let n = n as usize;
                        if (1..=20).contains(&n) {
                            return (1..=n).collect();
                        }
                    }
                }
            }
        }
    }
    ordinal_after_di(text, &['页'])
        .map(|n| vec![n as usize])
        .unwrap_or_default()
}

fn character_image_prompt(card: &CharacterCard, output_type: &str, extra: &str) -> String {
    let profile = format!(
        "{}｜{}｜{}｜{}｜{}｜风格：{}｜服装与配饰：{}",
        card.name,
        card.role,
        card.archetype,
        card.personality,
        card.backstory,
        card.style_prompt,
        card.outfit_notes
    );
    match output_type {
        "turnaround" => format!(
            "16:9 character turnaround sheet on a plain white background: front view, three-quarter view, side view and back view, full body, consistent face, hair, proportions and outfit across all views; no text labels. Character profile: {profile}。用户补充要求：{extra}"
        ),
        "illustration" => format!(
            "全身角色插画，保持角色身份、发型、服装与配色一致；构图与场景按用户要求。Character profile: {profile}。用户要求：{extra}"
        ),
        _ => format!(
            "角色头像，正面半身，干净背景，清晰面部与发型，保持角色设定一致。Character profile: {profile}。用户要求：{extra}"
        ),
    }
}

fn pending_image_jobs_path(root: &Path) -> PathBuf {
    saios_dir(root).join("pending_image_jobs.json")
}

fn update_pending_image_jobs<R>(
    root: &Path,
    update: impl FnOnce(&mut serde_json::Map<String, Value>) -> Result<R, String>,
) -> Result<R, String> {
    let _guard = store_mutex().lock();
    let path = pending_image_jobs_path(root);
    let _file = crate::store_lock::FileLock::acquire(&path)?;
    let mut store: Value = match std::fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw)
            .map_err(|error| format!("解析待回填任务账本失败，原文件已保留：{error}"))?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => json!({ "jobs": {} }),
        Err(error) => return Err(format!("读取待回填任务账本失败：{error}")),
    };
    let object = store
        .as_object_mut()
        .ok_or_else(|| "待回填任务账本结构无效，原文件已保留".to_owned())?;
    if let Some(existing_jobs) = object.get("jobs") {
        if !existing_jobs.is_object() {
            return Err("待回填任务账本的 jobs 字段格式无效，原文件已保留".to_owned());
        }
    } else {
        object.insert("jobs".to_owned(), json!({}));
    }
    let jobs = object
        .get_mut("jobs")
        .and_then(Value::as_object_mut)
        .ok_or_else(|| "待回填任务账本格式无效，原文件已保留".to_owned())?;
    let result = update(jobs)?;
    write_json_atomic(&path, &store)?;
    Ok(result)
}

fn record_pending_image_job(root: &Path, job_id: &str, binding: Value) -> Result<(), String> {
    update_pending_image_jobs(root, |jobs| {
        jobs.insert(job_id.to_owned(), binding);
        Ok(())
    })
}

fn pending_image_jobs(root: &Path, project_id: &str) -> Vec<(String, Value)> {
    let store: Value = read_json_or(&pending_image_jobs_path(root));
    let mut out: Vec<(String, Value)> = store
        .get("jobs")
        .and_then(|v| v.as_object())
        .map(|map| {
            map.iter()
                .filter(|(_, v)| v.get("projectId").and_then(|p| p.as_str()) == Some(project_id))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| {
        let au = a.1.get("createdAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let bu = b.1.get("createdAt").and_then(|v| v.as_u64()).unwrap_or(0);
        bu.cmp(&au)
    });
    out
}

/// 会话级待回填任务快照。只读任务账本并同步 worker 终态，不改作品；写回仍需审批票据。
pub fn dialogue_pending_image_jobs(
    root: &Path,
    app: &crate::AppState,
    thread_id: &str,
    project_id: &str,
    work_key: Option<&str>,
) -> Result<Value, String> {
    let thread_id = thread_id.trim();
    let project_id = project_id.trim();
    if thread_id.is_empty() || project_id.is_empty() {
        return Err("查询待回填任务需要 threadId 与 projectId".to_owned());
    }
    let thread = saios_store::dialogue_list(root)
        .threads
        .into_iter()
        .find(|thread| thread.id == thread_id)
        .ok_or_else(|| "对话线程不存在".to_owned())?;
    if thread.project_id.as_deref() != Some(project_id) {
        return Err("当前对话未绑定该项目，已拒绝跨项目读取待回填任务".to_owned());
    }
    let work_key = work_key.map(str::trim).filter(|key| !key.is_empty());
    if let Some(expected_work) = work_key {
        if thread.work_key.as_deref() != Some(expected_work) {
            return Err("当前对话未绑定该目标作品，已拒绝跨作品读取待回填任务".to_owned());
        }
    }

    const MAX_ITEMS: usize = 256;
    let mut pending = pending_image_jobs(root, project_id);
    pending
        .retain(|(_, binding)| binding.get("threadId").and_then(Value::as_str) == Some(thread_id));
    if let Some(expected_work) = work_key {
        pending.retain(|(_, binding)| {
            binding.get("workKey").and_then(Value::as_str) == Some(expected_work)
        });
    }
    let total = pending.len();
    pending.truncate(MAX_ITEMS);

    let mut jobs = Vec::with_capacity(pending.len());
    let mut ready_count = 0usize;
    let mut failed_count = 0usize;
    for (job_id, binding) in pending {
        // job_by_id_of 会先消费本进程 Worker 事件，再回落到持久账本。
        let job = crate::job_by_id_of(app, &job_id);
        let status = job
            .as_ref()
            .map(|job| job.status.clone())
            .unwrap_or_else(|| "未知（账本暂无记录）".to_owned());
        let ready_to_apply = job.as_ref().is_some_and(|job| {
            job.status == "完成"
                && job
                    .result_path
                    .as_deref()
                    .is_some_and(|path| Path::new(path).is_file())
        });
        if ready_to_apply {
            ready_count += 1;
        }
        if status == "失败" || status == "已取消" {
            failed_count += 1;
        }
        jobs.push(json!({
            "jobId": job_id,
            "threadId": thread_id,
            "runId": binding.get("runId").and_then(Value::as_str),
            "projectId": project_id,
            "workKey": binding.get("workKey").and_then(Value::as_str),
            "kind": binding.get("kind").and_then(Value::as_str),
            "targetId": binding.get("targetId").and_then(Value::as_str),
            "outputType": binding.get("outputType").and_then(Value::as_str),
            "createdAt": binding.get("createdAt").and_then(Value::as_u64),
            "status": status,
            "readyToApply": ready_to_apply,
            "message": job.and_then(|job| job.message),
        }));
    }
    Ok(json!({
        "threadId": thread_id,
        "projectId": project_id,
        "workKey": work_key,
        "total": total,
        "returned": jobs.len(),
        "truncated": total > jobs.len(),
        "readyCount": ready_count,
        "failedCount": failed_count,
        "jobs": jobs,
        "writeRequiresApproval": true,
    }))
}

fn clear_pending_image_job(root: &Path, job_id: &str) -> Result<(), String> {
    update_pending_image_jobs(root, |jobs| {
        jobs.remove(job_id);
        Ok(())
    })
}

fn image_job_result(app: &crate::AppState, job_id: &str) -> Result<(String, PathBuf), String> {
    let job = crate::job_by_id_of(app, job_id)
        .ok_or_else(|| format!("找不到生图任务 {job_id}；请确认任务 ID 或稍后重试"))?;
    match job.status.as_str() {
        "完成" => {
            let path = job
                .result_path
                .as_deref()
                .map(PathBuf::from)
                .ok_or_else(|| "任务已完成但没有结果文件".to_owned())?;
            if !path.is_file() {
                return Err(format!("任务结果文件不存在：{}", path.display()));
            }
            Ok((job.status.clone(), path))
        }
        "失败" | "已取消" => Err(format!(
            "任务 {job_id} 当前状态为「{}」，不能回填{}",
            job.status,
            job.message
                .as_deref()
                .map(|m| format!("（{m}）"))
                .unwrap_or_default()
        )),
        other => Err(format!(
            "任务 {job_id} 还在「{other}」，完成后再回填；已保留任务绑定，不会重复下单"
        )),
    }
}

fn collect_asset_ids_from_value(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Object(map) => {
            for key in ["assetId", "maskAssetId"] {
                if let Some(id) = map.get(key).and_then(|x| x.as_str()) {
                    if !id.trim().is_empty() && !out.iter().any(|x| x == id) {
                        out.push(id.to_owned());
                    }
                }
            }
            for child in map.values() {
                collect_asset_ids_from_value(child, out);
            }
        }
        Value::Array(arr) => {
            for child in arr {
                collect_asset_ids_from_value(child, out);
            }
        }
        _ => {}
    }
}

fn ledger_job(root: &Path, job_id: &str) -> Option<Value> {
    let ledger: Value = read_json_or(&root.join("jobs-ledger.json"));
    ledger
        .get("jobs")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|j| j.get("id").and_then(|v| v.as_str()) == Some(job_id))
        })
        .cloned()
}

fn looks_like_image_jobs_status(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么做") || t.contains("如何做") || t.contains("怎么用") {
        return false;
    }
    [
        "好了吗",
        "完成了吗",
        "任务状态",
        "任务进度",
        "跑到哪",
        "生成了吗",
    ]
    .iter()
    .any(|k| t.contains(k))
        || (t.contains("生图任务") && ["状态", "进度", "查询"].iter().any(|k| t.contains(k)))
}

/// 小说编辑器选区回传：把「书 / 章 / 段落 / 选中文字」绑定到当前会话，
/// 供用户说「把选中的这段改得更紧凑」时使用；文字必须在章节里唯一命中一个段落。
pub fn dialogue_bind_novel_selection(
    root: &Path,
    thread_id: &str,
    project_id: &str,
    work_key: &str,
    book_id: &str,
    chapter_id: &str,
    selected_text: &str,
) -> Result<Value, String> {
    if thread_id.trim().is_empty() || project_id.trim().is_empty() || work_key.trim().is_empty() {
        return Err("绑定选区缺少会话或项目上下文".to_owned());
    }
    let selected = selected_text.trim();
    if selected.is_empty() {
        return Err("没有收到选中的文字".to_owned());
    }
    if work_key != format!("novel:{book_id}") {
        return Err("选区的作品与书籍不一致，已拒绝".to_owned());
    }
    let scoped = scoped_works_for_project(root, project_id);
    if !scoped.iter().any(|w| w.work_key == work_key) {
        return Err("目标小说不属于当前项目，已拒绝".to_owned());
    }
    let book = novel_list(root)
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                .find(|b| b.id == book_id)
        })
        .ok_or_else(|| format!("找不到小说作品 {book_id}"))?;
    let chapter = book
        .chapters
        .iter()
        .find(|c| c.id == chapter_id)
        .ok_or_else(|| "目标章节已不存在".to_owned())?;
    let paragraphs: Vec<String> = chapter.content.split("\n\n").map(str::to_owned).collect();
    let hits: Vec<usize> = paragraphs
        .iter()
        .enumerate()
        .filter(|(_, p)| p.contains(selected))
        .map(|(i, _)| i)
        .collect();
    if hits.is_empty() {
        return Err("选中的文字不在当前章节里；请重新选中后再试".to_owned());
    }
    if hits.len() > 1 {
        return Err(format!(
            "选中的文字在 {} 个段落里都出现，无法确定改哪一段；请选中更长的片段或说明第几段",
            hits.len()
        ));
    }
    let idx = hits[0];
    let excerpt = paragraphs[idx].clone();
    let summary = json!({
        "kind": "novel",
        "projectId": project_id,
        "workKey": work_key,
        "bookId": book_id,
        "chapterId": chapter_id,
        "paragraphIndex": idx,
        "excerpt": excerpt,
        "selectedText": selected,
        "chapterHash": short_content_hash(&[&chapter.content]),
        "createdAt": now_secs(),
    });
    let path = canvas_selection_path(root);
    let mut store: Value = read_json_or(&path);
    if !store.is_object() {
        store = json!({ "selections": {} });
    }
    let obj = store
        .as_object_mut()
        .ok_or_else(|| "选区存储损坏".to_owned())?;
    let selections = obj
        .entry("selections")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| "选区存储损坏".to_owned())?;
    selections.insert(thread_id.to_owned(), summary.clone());
    write_json_atomic(&path, &store)?;
    Ok(summary)
}

fn quoted_segment(text: &str) -> Option<String> {
    for (open, close) in [('「', '」'), ('“', '”'), ('"', '"'), ('\'', '\'')] {
        if let Some(start) = text.find(open) {
            let rest = &text[start + open.len_utf8()..];
            if let Some(end) = rest.find(close) {
                let inner = rest[..end].trim();
                if !inner.is_empty() {
                    return Some(inner.to_owned());
                }
            }
        }
    }
    None
}

fn project_display_name(root: &Path, project_id: &str) -> String {
    load_projects_from_disk(root)
        .into_iter()
        .find(|p| p.project_id == project_id)
        .map(|p| p.name)
        .unwrap_or_else(|| project_id.to_owned())
}

fn json_object_hash(value: &Value) -> String {
    short_content_hash(&[&serde_json::to_string(value).unwrap_or_default()])
}

fn locate_object(
    root: &Path,
    _project_id: &str,
    work: &ScopedWorkSummary,
    query: &str,
    forced_kind: Option<&str>,
) -> Result<(Vec<LocatedObject>, String), String> {
    let want = |k: &str| forced_kind == Some(k);
    match work.medium.as_str() {
        "novel" => {
            let book = novel_list(root)
                .get("books")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                        .find(|b| b.id == work.id)
                })
                .ok_or_else(|| format!("找不到小说《{}》（可能已被删除）", work.title))?;
            let chapter_ord = ordinal_after_di(query, &['章', '节', '回']);
            let chapter = book.chapters.iter().find(|c| {
                chapter_ord
                    .map(|n| {
                        c.title.contains(&format!("第{n}章"))
                            || c.title.contains(&format!("第 {n} 章"))
                    })
                    .unwrap_or(false)
                    || (!c.title.trim().is_empty() && query.contains(c.title.trim()))
                    || (book.chapters.len() == 1 && chapter_ord.is_none())
            });
            if let Some(n) = chapter_ord {
                if chapter.is_none() {
                    let titles = book
                        .chapters
                        .iter()
                        .map(|c| c.title.clone())
                        .collect::<Vec<_>>()
                        .join("、");
                    return Err(format!(
                        "第 {n} 章不存在；这本书共 {} 章（{titles}）。",
                        book.chapters.len()
                    ));
                }
            }
            let wants_revision = query.contains("修订")
                || query.contains("版本")
                || query.contains("稿")
                || ordinal_after_di(query, &['版']).is_some()
                || want("revision")
                || want("version");
            if wants_revision {
                let mut revisions: Vec<(String, String, &NovelRevision)> = Vec::new();
                for c in &book.chapters {
                    if let Some(ref target) = chapter {
                        if target.id != c.id {
                            continue;
                        }
                    }
                    for r in &c.revisions {
                        revisions.push((c.id.clone(), c.title.clone(), r));
                    }
                }
                if revisions.is_empty() {
                    return Ok((
                        vec![LocatedObject {
                            kind: "chapter".to_owned(),
                            id: chapter
                                .map(|c| c.id.clone())
                                .unwrap_or_else(|| book.id.clone()),
                            parent_id: None,
                            label: chapter
                                .map(|c| c.title.clone())
                                .unwrap_or_else(|| book.title.clone()),
                            version: chapter
                                .map(|c| short_content_hash(&[&c.content]))
                                .unwrap_or_else(|| work.version_token.clone()),
                            detail: "这本书还没有修订稿版本；可先在小说工作室保存一版修订稿。"
                                .to_owned(),
                        }],
                        "目标章节目前没有修订稿".to_owned(),
                    ));
                }
                let rev_ord = ordinal_after_di(query, &['版']);
                let label_matches: Vec<(String, String, &NovelRevision)> = revisions
                    .iter()
                    .filter(|(_, _, r)| {
                        !r.label.trim().is_empty() && query.contains(r.label.trim())
                    })
                    .cloned()
                    .collect();
                // 只有「版本序号 / 唯一标签 / 唯一的修订稿」才直接落库；
                // 多章都有一版「修订稿」时必须返回选项，不能按时间猜。
                let chosen = if let Some(n) = rev_ord {
                    revisions.get(n.saturating_sub(1) as usize).cloned()
                } else if label_matches.len() == 1 {
                    Some(label_matches[0].clone())
                } else if revisions.len() == 1 {
                    Some(revisions[0].clone())
                } else {
                    None
                };
                if let Some((chapter_id, chapter_title, rev)) = chosen {
                    return Ok((
                        vec![LocatedObject {
                            kind: "revision".to_owned(),
                            id: rev.id.clone(),
                            parent_id: Some(chapter_id.clone()),
                            label: format!("{chapter_title} · 修订稿「{}」", rev.label),
                            version: short_content_hash(&[&rev.content]),
                            detail: format!(
                                "{} 字 · 保存时间 {}",
                                rev.content.chars().count(),
                                rev.created_at
                            ),
                        }],
                        String::new(),
                    ));
                }
                let options = revisions
                    .iter()
                    .map(|(chapter_id, chapter_title, rev)| LocatedObject {
                        kind: "revision".to_owned(),
                        id: rev.id.clone(),
                        parent_id: Some(chapter_id.clone()),
                        label: format!("{chapter_title} · 修订稿「{}」", rev.label),
                        version: short_content_hash(&[&rev.content]),
                        detail: format!(
                            "{} 字 · 保存时间 {}",
                            rev.content.chars().count(),
                            rev.created_at
                        ),
                    })
                    .collect::<Vec<_>>();
                return Ok((
                    options,
                    "这本书有多个修订稿版本，请说明是哪一章或哪一版".to_owned(),
                ));
            }
            if let Some(c) = chapter {
                return Ok((
                    vec![LocatedObject {
                        kind: "chapter".to_owned(),
                        id: c.id.clone(),
                        parent_id: Some(book.id.clone()),
                        label: c.title.clone(),
                        version: short_content_hash(&[&c.content]),
                        detail: format!(
                            "{} 字 · {} 个版本",
                            c.content.chars().count(),
                            c.revisions.len()
                        ),
                    }],
                    String::new(),
                ));
            }
            let options = book
                .chapters
                .iter()
                .map(|c| LocatedObject {
                    kind: "chapter".to_owned(),
                    id: c.id.clone(),
                    parent_id: Some(book.id.clone()),
                    label: c.title.clone(),
                    version: short_content_hash(&[&c.content]),
                    detail: format!("{} 字", c.content.chars().count()),
                })
                .collect::<Vec<_>>();
            Ok((options, "这本书有多章，请说明是哪一章".to_owned()))
        }
        "video-project" => {
            let record = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            serde_json::from_value::<VideoProjectRecord>(p.clone()).ok()
                        })
                        .find(|p| p.id == work.id)
                })
                .ok_or_else(|| format!("找不到视频工程《{}》（可能已被删除）", work.title))?;
            let shot_ord =
                ordinal_after_di(query, &['镜', '段']).or_else(|| ordinal_after_di(query, &['个']));
            let clip_ord = ordinal_after_di(query, &['段', '片']);
            let use_clip =
                query.contains("片段") || query.contains("素材") || query.contains("时间线");
            if use_clip && !record.clips.is_empty() {
                let idx = clip_ord.unwrap_or(1).saturating_sub(1) as usize;
                if let Some(clip) = record.clips.get(idx) {
                    let name = std::path::Path::new(&clip.asset_path)
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| clip.asset_path.clone());
                    return Ok((
                        vec![LocatedObject {
                            kind: "clip".to_owned(),
                            id: format!("clip-{}", idx + 1),
                            parent_id: Some(record.id.clone()),
                            label: format!("第 {} 个片段 · {}", idx + 1, name),
                            version: short_content_hash(&[&clip.asset_path, &clip.prompt]),
                            detail: clip.asset_path.clone(),
                        }],
                        String::new(),
                    ));
                }
                return Err(format!(
                    "第 {} 个片段不存在；这个工程共 {} 个片段。",
                    idx + 1,
                    record.clips.len()
                ));
            }
            if record.shots.is_empty() {
                return Err(
                    "这个视频工程还没有结构化分镜（shots）；先在视频工作室用分镜脚本生成镜头。"
                        .to_owned(),
                );
            }
            if let Some(n) = shot_ord {
                let idx = n.saturating_sub(1) as usize;
                if let Some(shot) = record.shots.get(idx) {
                    let title = shot.get("title").and_then(|v| v.as_str()).unwrap_or("");
                    let duration = shot.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let id = shot
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("shot-{}", idx + 1));
                    let has_keyframe = shot
                        .get("keyframePath")
                        .and_then(|v| v.as_str())
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    return Ok((
                        vec![LocatedObject {
                            kind: "shot".to_owned(),
                            id,
                            parent_id: Some(record.id.clone()),
                            label: if title.trim().is_empty() {
                                format!("第 {} 镜", n)
                            } else {
                                format!("第 {} 镜 · {title}", n)
                            },
                            version: json_object_hash(shot),
                            detail: format!(
                                "{duration:.1} 秒 · {}",
                                if has_keyframe {
                                    "已有关键帧"
                                } else {
                                    "暂无关键帧"
                                }
                            ),
                        }],
                        String::new(),
                    ));
                }
                return Err(format!(
                    "第 {n} 镜不存在；这个工程共 {} 镜。",
                    record.shots.len()
                ));
            }
            let options = record
                .shots
                .iter()
                .enumerate()
                .map(|(i, shot)| LocatedObject {
                    kind: "shot".to_owned(),
                    id: shot
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("shot-{}", i + 1)),
                    parent_id: Some(record.id.clone()),
                    label: shot
                        .get("title")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| format!("第 {} 镜 · {s}", i + 1))
                        .unwrap_or_else(|| format!("第 {} 镜", i + 1)),
                    version: json_object_hash(shot),
                    detail: shot
                        .get("duration")
                        .and_then(|v| v.as_f64())
                        .map(|d| format!("{d:.1} 秒"))
                        .unwrap_or_default(),
                })
                .collect::<Vec<_>>();
            Ok((options, "这个工程有多镜，请说明是哪一镜".to_owned()))
        }
        "comic" => {
            let comic = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == work.id)
                })
                .ok_or_else(|| format!("找不到漫画《{}》（可能已被删除）", work.title))?;
            // 本地漫画目前没有页模型：按每页 4 格做确定性分页，页/格都换算回真实 panel.index。
            const PANELS_PER_PAGE: usize = 4;
            let page = ordinal_after_di(query, &['页']);
            let panel_no =
                ordinal_after_di(query, &['格']).or_else(|| ordinal_after_di(query, &['个']));
            let target_index = match (page, panel_no) {
                (Some(p), Some(n)) => (p.saturating_sub(1) as usize) * PANELS_PER_PAGE + n as usize,
                (Some(p), None) => (p.saturating_sub(1) as usize) * PANELS_PER_PAGE + 1,
                (None, Some(n)) => n as usize,
                (None, None) => 0,
            };
            if target_index > 0 {
                if let Some(panel) = comic.panels.iter().find(|p| p.index == target_index) {
                    let page_no = (target_index - 1) / PANELS_PER_PAGE + 1;
                    let within = (target_index - 1) % PANELS_PER_PAGE + 1;
                    return Ok((
                        vec![LocatedObject {
                            kind: "panel".to_owned(),
                            id: panel.id.clone(),
                            parent_id: Some(comic.id.clone()),
                            label: format!("第 {page_no} 页第 {within} 格（{}）", panel.shot),
                            version: short_content_hash(&[
                                &serde_json::to_string(panel).unwrap_or_default()
                            ]),
                            detail: format!("{} · {}", panel.description, panel.dialogue),
                        }],
                        String::new(),
                    ));
                }
                return Err(format!(
                    "第 {} 格不存在；这份漫画共 {} 格（按每页 {PANELS_PER_PAGE} 格分页）。",
                    target_index,
                    comic.panels.len()
                ));
            }
            let options = comic
                .panels
                .iter()
                .map(|p| LocatedObject {
                    kind: "panel".to_owned(),
                    id: p.id.clone(),
                    parent_id: Some(comic.id.clone()),
                    label: format!(
                        "第 {} 页第 {} 格（{}）",
                        (p.index - 1) / PANELS_PER_PAGE + 1,
                        (p.index - 1) % PANELS_PER_PAGE + 1,
                        p.shot
                    ),
                    version: short_content_hash(&[&serde_json::to_string(p).unwrap_or_default()]),
                    detail: format!("{} · {}", p.description, p.dialogue),
                })
                .collect::<Vec<_>>();
            Ok((options, "这份漫画有多格，请说明是哪一页哪一格".to_owned()))
        }
        "image-studio" => {
            let doc = design_db::load_document(root, &work.id)?
                .ok_or_else(|| format!("找不到设计工程《{}》（可能已被删除）", work.title))?;
            let value: Value = serde_json::from_str(&doc.doc_json).unwrap_or(Value::Null);
            let layer_ord = ordinal_after_di(query, &['层']);
            let children = value
                .get("children")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            if let Some(n) = layer_ord {
                if let Some(child) = children.get(n.saturating_sub(1) as usize) {
                    let name = child
                        .get("name")
                        .or_else(|| child.get("text"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("图层");
                    let id = child
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_owned();
                    return Ok((
                        vec![LocatedObject {
                            kind: "layer".to_owned(),
                            id,
                            parent_id: Some(doc.id.clone()),
                            label: format!("第 {n} 层 · {name}"),
                            version: json_object_hash(child),
                            detail: child
                                .get("type")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_owned(),
                        }],
                        String::new(),
                    ));
                }
                return Err(format!(
                    "第 {n} 层不存在；这个工程共 {} 个图层。",
                    children.len()
                ));
            }
            let matched: Vec<&Value> = children
                .iter()
                .filter(|child| {
                    let name = child
                        .get("name")
                        .or_else(|| child.get("text"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    !name.trim().is_empty()
                        && (query.contains(name.trim()) || name.contains(query.trim()))
                })
                .collect();
            if matched.len() == 1 {
                let child = matched[0];
                let name = child
                    .get("name")
                    .or_else(|| child.get("text"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("图层");
                return Ok((
                    vec![LocatedObject {
                        kind: "layer".to_owned(),
                        id: child
                            .get("id")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_owned(),
                        parent_id: Some(doc.id.clone()),
                        label: name.to_owned(),
                        version: json_object_hash(child),
                        detail: child
                            .get("type")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_owned(),
                    }],
                    String::new(),
                ));
            }
            if query.contains("版本") || query.contains("快照") {
                let snapshots = design_db::list_snapshots(root, &doc.id)?;
                if let Some(snap) = snapshots.first() {
                    return Ok((
                        vec![LocatedObject {
                            kind: "version".to_owned(),
                            id: snap.id.clone(),
                            parent_id: Some(doc.id.clone()),
                            label: format!("版本快照「{}」", snap.label),
                            version: short_content_hash(&[&snap.doc_json]),
                            detail: format!("保存时间 {}", snap.created_at),
                        }],
                        String::new(),
                    ));
                }
            }
            let options = children
                .iter()
                .map(|child| LocatedObject {
                    kind: "layer".to_owned(),
                    id: child
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_owned(),
                    parent_id: Some(doc.id.clone()),
                    label: child
                        .get("name")
                        .or_else(|| child.get("text"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("图层")
                        .to_owned(),
                    version: json_object_hash(child),
                    detail: child
                        .get("type")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_owned(),
                })
                .collect::<Vec<_>>();
            Ok((
                options,
                "这个设计工程有多个图层，请说明要定位哪一层".to_owned(),
            ))
        }
        "music" => {
            let track = music_list(root)
                .get("tracks")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                        .find(|t| t.id == work.id)
                })
                .ok_or_else(|| format!("找不到音乐曲目《{}》（可能已被删除）", work.title))?;
            // 本地曲目没有独立段落模型：按 4/4、每小节 4 个音符做确定性小节划分。
            const NOTES_PER_BAR: usize = 4;
            let bar = ordinal_after_di(query, &['小', '节']);
            if let Some(n) = bar {
                let start = (n.saturating_sub(1) as usize) * NOTES_PER_BAR;
                if start >= track.notes.len() {
                    return Err(format!(
                        "第 {n} 小节不存在；这首曲目共 {} 小节。",
                        (track.notes.len() + NOTES_PER_BAR - 1) / NOTES_PER_BAR
                    ));
                }
                let end = (start + NOTES_PER_BAR).min(track.notes.len());
                let notes = &track.notes[start..end];
                return Ok((
                    vec![LocatedObject {
                        kind: "bar-range".to_owned(),
                        id: format!("bar-{n}"),
                        parent_id: Some(track.id.clone()),
                        label: format!("第 {n} 小节（音符 {}–{}）", start + 1, end),
                        version: short_content_hash(&[&format!("{start}:{end}:{:?}", notes)]),
                        detail: format!("音符 {:?} · {} BPM", notes, track.bpm),
                    }],
                    String::new(),
                ));
            }
            let options = (0..track.notes.len())
                .step_by(NOTES_PER_BAR)
                .enumerate()
                .map(|(i, start)| {
                    let end = (start + NOTES_PER_BAR).min(track.notes.len());
                    let notes = &track.notes[start..end];
                    LocatedObject {
                        kind: "bar-range".to_owned(),
                        id: format!("bar-{}", i + 1),
                        parent_id: Some(track.id.clone()),
                        label: format!("第 {} 小节", i + 1),
                        version: short_content_hash(&[&format!("{start}:{end}:{:?}", notes)]),
                        detail: format!("音符 {:?}", notes),
                    }
                })
                .collect::<Vec<_>>();
            Ok((
                options,
                "这首曲目没有段落标注；请按小节指定（例如「第 3 小节」）".to_owned(),
            ))
        }
        "character" => {
            let card = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == work.id)
                })
                .ok_or_else(|| format!("找不到角色《{}》（可能已被删除）", work.title))?;
            let version = serde_json::to_value(&card)
                .map(|v| json_object_hash(&v))
                .unwrap_or_else(|_| work.version_token.clone());
            Ok((
                vec![LocatedObject {
                    kind: "character".to_owned(),
                    id: card.id.clone(),
                    parent_id: None,
                    label: format!("{} · {} / {}", card.name, card.role, card.archetype),
                    version,
                    detail: format!(
                        "头像{} · 三视图{}",
                        if card
                            .avatar_path
                            .as_deref()
                            .map(|s| !s.trim().is_empty())
                            .unwrap_or(false)
                        {
                            "已有"
                        } else {
                            "未生成"
                        },
                        if card
                            .turnaround_path
                            .as_deref()
                            .map(|s| !s.trim().is_empty())
                            .unwrap_or(false)
                        {
                            "已有"
                        } else {
                            "未生成"
                        }
                    ),
                }],
                String::new(),
            ))
        }
        _ => Ok((
            vec![LocatedObject {
                kind: "work".to_owned(),
                id: work.id.clone(),
                parent_id: None,
                label: work.title.clone(),
                version: work.version_token.clone(),
                detail: work.subtitle.clone(),
            }],
            String::new(),
        )),
    }
}

fn locate_work_object_impl(
    root: &Path,
    project_id: &str,
    args: &Value,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    if project_id.trim().is_empty() {
        return Err("未绑定当前项目，无法定位作品内部对象".to_owned());
    }
    let query = args
        .get("query")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();
    if query.is_empty() {
        return Err("请说明要定位的对象，例如「打开这本书第 2 章的修订稿」".to_owned());
    }
    let works = scoped_works_for_project(root, project_id);
    if works.is_empty() {
        return Err("当前项目还没有关联作品；请先把作品归入这个项目再定位".to_owned());
    }
    let explicit_wk = args
        .get("workKey")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let forced_medium = args
        .get("medium")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let hint = forced_medium
        .clone()
        .or_else(|| medium_hint_from_text(&query).map(str::to_owned));

    let mut candidates: Vec<ScopedWorkSummary> = if let Some(ref wk) = explicit_wk {
        works
            .iter()
            .filter(|w| &w.work_key == wk)
            .cloned()
            .collect()
    } else {
        let pool: Vec<ScopedWorkSummary> = if let Some(ref m) = hint {
            let filtered: Vec<_> = works.iter().filter(|w| &w.medium == m).cloned().collect();
            if filtered.is_empty() {
                works.clone()
            } else {
                filtered
            }
        } else {
            works.clone()
        };
        let by_title: Vec<_> = pool
            .iter()
            .filter(|w| !w.title.trim().is_empty() && query.contains(w.title.trim()))
            .cloned()
            .collect();
        if by_title.is_empty() { pool } else { by_title }
    };
    candidates.dedup_by(|a, b| a.work_key == b.work_key);

    let mut citations: Vec<DialogueCitation> = Vec::new();
    let project_name = project_display_name(root, project_id);
    let options_value = |list: &[ScopedWorkSummary]| -> Vec<Value> {
        list.iter()
            .map(|w| {
                json!({
                    "kind": "work",
                    "id": w.id,
                    "workKey": w.work_key,
                    "medium": w.medium,
                    "label": w.title,
                    "detail": w.subtitle,
                    "version": w.version_token,
                })
            })
            .collect()
    };
    if candidates.len() > 1 {
        for w in &candidates {
            citations.push(DialogueCitation {
                source_type: w.medium.clone(),
                source_id: w.id.clone(),
                title: w.title.clone(),
                location: format!("{} / {}", project_name, w.title),
                project_id: Some(project_id.to_owned()),
                work_key: Some(w.work_key.clone()),
                target_page: w.target_page.clone(),
                excerpt: w.subtitle.clone(),
                ..Default::default()
            });
        }
        return Ok((
            json!({
                "resolved": false,
                "needsChoice": true,
                "summary": format!("项目「{project_name}」里有多个候选作品，请点选目标后再定位内部对象。"),
                "matches": options_value(&candidates),
            }),
            citations,
        ));
    }
    if candidates.is_empty() {
        let available = works
            .iter()
            .take(8)
            .map(|w| w.title.clone())
            .collect::<Vec<_>>()
            .join("、");
        return Err(format!(
            "项目「{project_name}」里没有匹配的作品。现有作品：{available}"
        ));
    }

    let work = candidates.remove(0);
    let forced_kind = args
        .get("objectKind")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (objects, note) = locate_object(root, project_id, &work, &query, forced_kind)?;
    if objects.is_empty() {
        return Err(format!("在《{}》里没有定位到目标对象。", work.title));
    }
    if objects.len() > 1 {
        for obj in &objects {
            citations.push(DialogueCitation {
                source_type: work.medium.clone(),
                source_id: work.id.clone(),
                title: work.title.clone(),
                location: format!("{} / {} / {}", project_name, work.title, obj.label),
                project_id: Some(project_id.to_owned()),
                work_key: Some(work.work_key.clone()),
                target_page: work.target_page.clone(),
                excerpt: obj.detail.clone(),
                object_kind: Some(obj.kind.clone()),
                object_id: Some(obj.id.clone()),
                object_parent_id: obj.parent_id.clone(),
                object_label: Some(obj.label.clone()),
                ..Default::default()
            });
        }
        return Ok((
            json!({
                "resolved": false,
                "needsChoice": true,
                "summary": format!("{}：{}", if note.is_empty() { "找到多个候选对象" } else { note.as_str() }, format!("在《{}》里有 {} 个可选对象。", work.title, objects.len())),
                "matches": objects,
            }),
            citations,
        ));
    }

    let obj = objects.into_iter().next().unwrap();
    let path = format!("{} / {} / {}", project_name, work.title, obj.label);
    citations.push(DialogueCitation {
        source_type: work.medium.clone(),
        source_id: work.id.clone(),
        title: work.title.clone(),
        location: path.clone(),
        project_id: Some(project_id.to_owned()),
        work_key: Some(work.work_key.clone()),
        target_page: work.target_page.clone(),
        excerpt: obj.detail.clone(),
        object_kind: Some(obj.kind.clone()),
        object_id: Some(obj.id.clone()),
        object_parent_id: obj.parent_id.clone(),
        object_label: Some(obj.label.clone()),
        ..Default::default()
    });
    Ok((
        json!({
            "resolved": true,
            "summary": format!("已定位：{path}"),
            "projectId": project_id,
            "path": path,
            "work": {
                "workKey": work.work_key,
                "id": work.id,
                "medium": work.medium,
                "title": work.title,
                "versionToken": work.version_token,
            },
            "object": obj,
            "matches": [],
        }),
        citations,
    ))
}

/// 新建角色卡：明确要创建才触发；问「怎么创建角色」不触发。
fn looks_like_character_create(text: &str) -> bool {
    let t = text.trim();
    if t.ends_with('？') || t.ends_with('?') || t.contains("怎么创建") || t.contains("如何创建")
    {
        return false;
    }
    let create = ["新建", "创建", "新增", "添加", "做一张", "生成一个"]
        .iter()
        .any(|k| t.contains(k));
    create && t.contains("角色")
}

fn extract_character_name(text: &str) -> Option<String> {
    // 支持「名字」、“名字”、叫名字、名为名字
    for (open, close) in [('「', '」'), ('“', '”'), ('"', '"')] {
        if let Some(start) = text.find(open) {
            if let Some(rel) = text[start + open.len_utf8()..].find(close) {
                let name = text[start + open.len_utf8()..start + open.len_utf8() + rel].trim();
                if !name.is_empty() && name.chars().count() <= 40 {
                    return Some(name.to_owned());
                }
            }
        }
    }
    // 支持「新建角色卡：沈墨，剑客」这类冒号后直接写名字的自然说法。
    for key in ["角色卡", "角色"] {
        if let Some(pos) = text.find(key) {
            let rest = &text[pos + key.len()..];
            let trimmed = rest.trim_start_matches(['：', ':', ' ']);
            if trimmed.len() != rest.len() {
                let name: String = trimmed
                    .chars()
                    .take_while(|c| !matches!(c, '，' | ',' | '。' | '；' | ';' | '\n' | ' '))
                    .collect();
                if !name.is_empty() && name.chars().count() <= 40 {
                    return Some(name);
                }
            }
        }
    }
    for marker in ["叫做", "叫", "名为", "名字是"] {
        if let Some(pos) = text.find(marker) {
            let rest = text[pos + marker.len()..].trim_start_matches(['：', ':', ' ']);
            let name: String = rest
                .chars()
                .take_while(|c| !matches!(c, '，' | ',' | '。' | '；' | ';' | '\n' | ' '))
                .collect();
            if !name.is_empty() && name.chars().count() <= 40 {
                return Some(name);
            }
        }
    }
    None
}

/// 角色 → 漫画：用当前角色卡生成漫画草稿。
fn looks_like_character_to_comic(text: &str) -> bool {
    let t = text.trim();
    let action = ["做成", "生成", "改编", "画成", "转成", "送去"]
        .iter()
        .any(|k| t.contains(k));
    action && t.contains("漫画")
}

fn character_version(card: &CharacterCard) -> String {
    short_content_hash(&[
        &card.name,
        &card.role,
        &card.personality,
        &card.outfit_notes,
        &card.style_prompt,
    ])
}

fn first_number(text: &str) -> Option<usize> {
    let mut digits = String::new();
    for c in text.chars() {
        if c.is_ascii_digit() {
            digits.push(c);
        } else if !digits.is_empty() {
            break;
        }
    }
    digits.parse::<usize>().ok()
}

fn comic_panels_hash(comic: &ComicProject) -> String {
    short_content_hash(&[&serde_json::to_string(&comic.panels).unwrap_or_default()])
}

/// 小说 → 漫画：明确要求把章节改编/做成漫画才触发。
fn looks_like_novel_to_comic(text: &str) -> bool {
    let t = text.trim();
    let action = ["改编", "改成", "转成", "做成", "生成", "送去", "拆成"]
        .iter()
        .any(|k| t.contains(k));
    action && (t.contains("漫画") || t.contains("分格"))
}

fn pick_novel_chapter<'a>(book: &'a NovelBook, text: &str) -> Option<&'a NovelChapter> {
    if let Some(n) = parse_chapter_number(text) {
        if let Some(c) = book
            .chapters
            .iter()
            .find(|c| parse_chapter_number(&c.title) == Some(n))
        {
            return Some(c);
        }
    }
    if let Some(c) = book
        .chapters
        .iter()
        .filter(|c| !c.title.trim().is_empty() && text.contains(c.title.trim()))
        .max_by_key(|c| c.title.chars().count())
    {
        return Some(c);
    }
    if book.chapters.len() == 1 {
        book.chapters.first()
    } else {
        None
    }
}

/// 项目记忆操作：查看 / 记住 / 忘记。普通闲聊里「记得吗」不触发。
fn memory_action(text: &str) -> Option<&'static str> {
    let t = text.trim();
    if t.contains("记忆")
        && ["查看", "列出", "有哪些", "记得什么", "列表", "看看"]
            .iter()
            .any(|k| t.contains(k))
    {
        return Some("list");
    }
    if t.contains("记忆")
        && ["忘记", "删除", "删掉", "清掉", "清空"]
            .iter()
            .any(|k| t.contains(k))
    {
        return Some("forget");
    }
    if ["记住", "记一下", "记下", "确认记忆", "写入记忆"]
        .iter()
        .any(|k| t.contains(k))
    {
        return Some("confirm");
    }
    None
}

fn memory_content(text: &str) -> String {
    let mut content = text.trim().to_owned();
    for prefix in [
        "请记住",
        "帮我记住",
        "记住",
        "记一下",
        "记下",
        "确认记忆",
        "写入记忆",
    ] {
        if let Some(rest) = content.strip_prefix(prefix) {
            content = rest
                .trim_start_matches(['：', ':', '，', ',', ' '])
                .to_owned();
            break;
        }
    }
    content = content
        .trim_start_matches("项目记忆")
        .trim_start_matches(['：', ':', ' '])
        .to_owned();
    content.chars().take(1000).collect()
}

fn extract_memory_id(text: &str) -> Option<String> {
    text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'))
        .find(|token| token.starts_with("mem-") && token.len() > 6)
        .map(str::to_owned)
}

/// 小说单章审校：只有明确要求检查/审校人物、时间线、设定一致性时才成立。
/// 「打开/定位 + 章/镜头/格/图层/版本」是对象级定位，不是泛泛查询。
fn looks_like_locate(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么定位") || t.contains("如何定位") || t.contains("为什么要定位")
    {
        return false;
    }
    let verb = ["打开", "定位", "跳到", "找到", "帮我找"]
        .iter()
        .any(|k| t.contains(k));
    let unit = ["章", "修订稿", "图层", "镜", "格", "小节", "版本", "快照"]
        .iter()
        .any(|k| t.contains(k));
    verb && unit
}

fn looks_like_novel_review(text: &str) -> bool {
    let t = text.trim();
    let question = t.ends_with('？') || t.ends_with('?');
    if question && (t.contains("怎么") || t.contains("如何") || t.contains("为什么")) {
        return false;
    }
    let action = ["检查", "审校", "核对", "看看", "查一下"]
        .iter()
        .any(|k| t.contains(k));
    let scope = [
        "人物",
        "时间线",
        "设定",
        "正史",
        "一致性",
        "冲突",
        "违背",
        "矛盾",
    ]
    .iter()
    .any(|k| t.contains(k));
    action && scope
}

fn novel_check_only(text: &str) -> bool {
    let revise = ["修", "改稿", "保存修订稿", "有冲突就修", "改一下", "改成"]
        .iter()
        .any(|k| text.contains(k));
    !revise
}

/// 用户明确要求「拆这场戏 / 检查衔接 / 看预览 / 另存」这类多个依赖步骤时才走任务路径。
fn looks_like_script_pipeline(text: &str) -> bool {
    let t = text.trim();
    let question = t.ends_with('？') || t.ends_with('?') || t.ends_with("吗");
    if t.contains("几个镜头")
        || t.contains("多少个镜头")
        || t.contains("多少镜")
        || t.contains("几镜")
    {
        return false;
    }
    if question && (t.contains("怎么") || t.contains("如何") || t.contains("为什么")) {
        return false;
    }
    let has_shot = t.contains("镜") || t.contains("分镜");
    let has_target = t.contains("脚本")
        || t.contains("这场戏")
        || t.contains("这段")
        || t.contains("这场")
        || t.contains("这个视频")
        || t.contains("当前视频")
        || t.contains("这个工程")
        || t.contains("当前工程")
        || t.contains("视频工程");
    let split = t.contains("分成")
        || t.contains("拆成")
        || t.contains("拆开")
        || t.contains("拆分")
        || t.contains("拆解")
        || t.contains("做一份分镜")
        || t.contains("做个分镜");
    let checks = [
        "检查",
        "衔接",
        "连贯",
        "修订",
        "复检",
        "预览",
        "给我看",
        "先看",
        "看看",
    ]
    .iter()
    .filter(|k| t.contains(*k))
    .count();
    has_shot && has_target && split && checks >= 1
}

/// 旧函数名保留给既有调用点（固定六镜的历史路径），新代码用带数量的版本。
fn looks_like_six_shot_pipeline(text: &str) -> bool {
    looks_like_script_pipeline(text)
}

/// 漫画工作室复用后端现成的分页 PNG 渲染器，直接导出整话分页成图。
pub fn export_comic_pages_direct(
    root: &Path,
    comic_id: &str,
    panels_per_page: usize,
) -> Result<Value, String> {
    let cid = comic_id.trim();
    if cid.is_empty() {
        return Err("缺少漫画项目 ID".to_owned());
    }
    let comic = comic_list(root)
        .get("projects")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|p| serde_json::from_value::<ComicProject>(p.clone()).ok())
                .find(|p| p.id == cid)
        })
        .ok_or_else(|| format!("找不到漫画项目 {cid}"))?;
    if comic.panels.is_empty() {
        return Err("当前漫画没有任何分格，无法导出页面 PNG".to_owned());
    }
    let per_page = panels_per_page.clamp(1, 9);
    let page_count = comic.panels.len().div_ceil(per_page);
    let out_dir = root.join("comic-exports");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("创建漫画导出目录失败：{e}"))?;
    let hash = comic_panels_hash(&comic);
    let mut pages = Vec::new();
    for page in 1..=page_count {
        let out_path = out_dir.join(format!("{cid}-p{page}-{}.png", &hash[..8]));
        let (w, h) = render_comic_page(root, &comic, page, per_page, &out_path)?;
        let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
        pages.push(json!({
            "page": page,
            "path": out_path.to_string_lossy(),
            "width": w,
            "height": h,
            "size": size,
        }));
    }
    Ok(json!({
        "comicId": cid,
        "title": comic.title,
        "pageCount": pages.len(),
        "pages": pages,
    }))
}

/// 音乐工作室复用后端本地合成 WAV 导出，并将 `audioPath` 持久化写回曲目，供试听与视频配乐使用。
pub fn export_music_wav_direct(root: &Path, track_id: &str) -> Result<Value, String> {
    let tid = track_id.trim();
    if tid.is_empty() {
        return Err("缺少音乐曲目 ID".to_owned());
    }
    let mut track = music_list(root)
        .get("tracks")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|t| serde_json::from_value::<MusicTrack>(t.clone()).ok())
                .find(|t| t.id == tid)
        })
        .ok_or_else(|| format!("找不到音乐曲目 {tid}"))?;
    if track.notes.is_empty() {
        return Err("曲目还没有音符，无法导出 WAV 音频".to_owned());
    }
    let dir = root.join("music-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建音频目录失败：{e}"))?;
    let notes_csv = track
        .notes
        .iter()
        .map(|n| n.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let hash = short_content_hash(&[&notes_csv, &track.bpm.to_string()]);
    let out_path = dir.join(format!("music-{tid}-{}.wav", &hash[..8]));
    write_music_wav(&out_path, &track.notes, track.bpm)?;
    let size = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    if size <= 44 {
        return Err("导出的 WAV 没有有效音频数据".to_owned());
    }
    let beat_sec = (30.0 / (track.bpm.max(40) as f64)).max(0.18);
    let actual_duration = ((track.notes.len() as f64) * beat_sec).round().max(1.0) as u32;
    let audio_path = out_path.to_string_lossy().to_string();
    track.audio_path = Some(audio_path.clone());
    track.duration_sec = actual_duration;
    let saved = music_save(root, track)?;
    Ok(json!({
        "trackId": tid,
        "audioPath": audio_path,
        "size": size,
        "durationSec": actual_duration,
        "tracks": saved.get("tracks").cloned().unwrap_or_else(|| json!([])),
    }))
}

// ── 单元测试（全阶段闭环 + 安全隔离回归） ──────────────────────────────────

#[cfg(test)]
mod tests;
