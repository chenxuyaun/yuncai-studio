use super::*;

// 按意图拆出的执行体。子模块私有：只被本文件的分发调用。
mod character_card;
mod cross_studio;
mod execute_task;
mod handoff;
mod image_results;
mod novel;
mod project_memory;
mod reply;
mod script;
mod workspace_query;

/// 发送主流程在意图分类后交给各意图处理函数的只读输入（全是引用或 Copy 值，按值传递）。
#[derive(Clone, Copy)]
struct SendCtx<'a> {
    root: &'a Path,
    thread_id: &'a str,
    user_text: &'a str,
    provider_id: Option<&'a str>,
    use_knowledge: bool,
    offline_mode: bool,
    run_id: &'a String,
    msg_id: &'a String,
    stream_ctx: Option<&'a StreamCtx>,
    started: std::time::Instant,
    selected_model: &'a String,
    effective_skill: &'a Option<String>,
    selected_bot: &'a Option<saios_store::AgentBotProfile>,
    handoff_parent_run_id: &'a Option<String>,
    handoff_depth: u32,
    bound_pid: &'a Option<String>,
    bound_wk: &'a Option<String>,
    vision_images: &'a Vec<std::path::PathBuf>,
    llm_plan_opt: &'a Option<LlmPlanOutput>,
    intent: &'a String,
    pipeline_clarify: &'a Option<String>,
}

/// 各意图处理函数写入、主流程最后统一落盘的结果。字段与原先的局部变量一一对应。
struct TurnState {
    tool_calls: Vec<DialogueToolCallRecord>,
    citations: Vec<DialogueCitation>,
    audit_log: Vec<DialogueAuditEntry>,
    checkpoints: Vec<String>,
    task_opt: Option<DialogueTask>,
    plan: Option<DialoguePlan>,
    pending_ticket: Option<DialogueApprovalTicket>,
    used_streaming: bool,
    delivery_status: String,
    reply_text: String,
    reasoning_text: String,
    total_tokens: u64,
    run_error: Option<String>,
    next_actions: Vec<String>,
}

pub(super) fn dialogue_agent_send_prepared(
    root: &Path,
    thread_id: &str,
    user_text: &str,
    provider_id: Option<&str>,
    use_knowledge: bool,
    offline_mode: bool,
    prep: PreparedSend,
    run_id: String,
    msg_id: String,
    stream_ctx: Option<&StreamCtx>,
) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let dlg_path = saios_store::dialogue_path(root);
    let PreparedSend {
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
        threads_after_user: _,
    } = prep;
    let tool_calls: Vec<DialogueToolCallRecord> = Vec::new();
    let citations: Vec<DialogueCitation> = Vec::new();
    let mut audit_log: Vec<DialogueAuditEntry> = Vec::new();
    let mut checkpoints: Vec<String> = vec!["intent_classified".to_owned()];

    let Classified {
        llm_plan_opt,
        intent,
        pipeline_clarify,
    } = classify_turn(
        root,
        user_text,
        provider_id,
        offline_mode,
        &selected_model,
        &selected_bot,
        handoff_depth,
        &bound_pid,
        &bound_wk,
        &history_msgs,
        &vision_images,
        &mut checkpoints,
        &mut audit_log,
    );

    let mut turn = TurnState {
        tool_calls,
        citations,
        audit_log,
        checkpoints,
        task_opt: None,
        plan: None,
        pending_ticket: None,
        used_streaming: false,
        delivery_status: "reply_only".to_owned(),
        reply_text: String::new(),
        reasoning_text: String::new(),
        total_tokens: 0,
        run_error: None,
        next_actions: Vec::new(),
    };

    // 按意图分发。各分支的执行体在 send_prepared/ 子模块里；这里只负责路由。
    {
        let cx = SendCtx {
            root,
            thread_id,
            user_text,
            provider_id,
            use_knowledge,
            offline_mode,
            run_id: &run_id,
            msg_id: &msg_id,
            stream_ctx,
            started,
            selected_model: &selected_model,
            effective_skill: &effective_skill,
            selected_bot: &selected_bot,
            handoff_parent_run_id: &handoff_parent_run_id,
            handoff_depth,
            bound_pid: &bound_pid,
            bound_wk: &bound_wk,
            vision_images: &vision_images,
            llm_plan_opt: &llm_plan_opt,
            intent: &intent,
            pipeline_clarify: &pipeline_clarify,
        };
        let st = &mut turn;
        match intent.as_str() {
            "bot_handoff" => handoff::on_bot_handoff(cx, st)?,
            "character_to_comic" => cross_studio::on_character_to_comic(cx, st)?,
            "novel_to_comic" => cross_studio::on_novel_to_comic(cx, st)?,
            "image_jobs_status" => image_results::on_image_jobs_status(cx, st)?,
            "image_results_apply_all" => image_results::on_image_results_apply_all(cx, st)?,
            "image_result_apply" => image_results::on_image_result_apply(cx, st)?,
            "image_mask_edit" => image_results::on_image_mask_edit(cx, st)?,
            "novel_continue" | "novel_rewrite" | "novel_outline" => novel::on_novel_write(cx, st)?,
            "memory_manage" => project_memory::on_memory_manage(cx, st)?,
            "character_create" => character_card::on_character_create(cx, st)?,
            "novel_review" => novel::on_novel_review(cx, st)?,
            "script_pipeline" => script::on_script_pipeline(cx, st)?,
            "clarify_needed" => reply::on_clarify_needed(cx, st)?,
            "locate_object" => workspace_query::on_locate_object(cx, st)?,
            "project_query" => workspace_query::on_project_query(cx, st)?,
            "creative_plan" => workspace_query::on_creative_plan(cx, st)?,
            "execute_task" => execute_task::on_execute_task(cx, st)?,
            "result_check" => workspace_query::on_result_check(cx, st)?,
            _ => reply::on_direct_reply(cx, st, history_msgs)?,
        }
    }

    // 组装回复与运行记录并落盘（runs + 审批票据、对话线程）。
    persist_turn(
        TurnMeta {
            root,
            thread_id,
            user_text,
            run_id,
            msg_id,
            started,
            dlg_path,
            selected_model,
            effective_skill,
            selected_bot,
            handoff_from_bot_id,
            handoff_parent_run_id,
            handoff_depth,
            transient_bot_handoff,
            bound_pid,
            bound_wk,
            clean_idem,
            intent,
        },
        turn,
    )
}

/// 意图分类的结果：后续分发只用到这三项。
struct Classified {
    llm_plan_opt: Option<LlmPlanOutput>,
    intent: String,
    pipeline_clarify: Option<String>,
}

/// 意图分类：模型结构化规划（可跳过或降级）→ 本地规则路由 → Bot 交接覆盖。
/// 过程记录写进 `checkpoints` / `audit_log`；不落盘、不产生副作用。
#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn classify_turn(
    root: &Path,
    user_text: &str,
    provider_id: Option<&str>,
    offline_mode: bool,
    selected_model: &str,
    selected_bot: &Option<saios_store::AgentBotProfile>,
    handoff_depth: u32,
    bound_pid: &Option<String>,
    bound_wk: &Option<String>,
    history_msgs: &[ChatMessageInput],
    vision_images: &[std::path::PathBuf],
    checkpoints: &mut Vec<String>,
    audit_log: &mut Vec<DialogueAuditEntry>,
) -> Classified {
    let skip_planning = !offline_mode
        && (!vision_images.is_empty()
            || should_skip_intent_planning(user_text, bound_pid.is_some())
            || looks_like_script_pipeline(user_text));
    if skip_planning {
        checkpoints.push("llm_plan_skipped".to_owned());
    }
    let llm_plan_opt = if !offline_mode && !skip_planning {
        match plan_intent_with_llm(
            root,
            user_text,
            &history_msgs,
            selected_bot.as_ref(),
            bound_pid.as_deref(),
            bound_wk.as_deref(),
            provider_id,
            &selected_model,
            handoff_depth,
        ) {
            Ok(lp) => {
                checkpoints.push("llm_plan_parsed".to_owned());
                Some(lp)
            }
            Err(err) => {
                audit_log.push(DialogueAuditEntry {
                    timestamp: now_secs(),
                    action: "llm_planner_fallback".to_owned(),
                    allowed: true,
                    reason: format!("模型规划不可用，已降级为本地规则路由（{err}）"),
                    project_id: bound_pid.clone(),
                    work_key: bound_wk.clone(),
                });
                None
            }
        }
    } else {
        None
    };

    let mut intent = if !vision_images.is_empty() {
        "direct_qa".to_owned()
    } else {
        llm_plan_opt
            .as_ref()
            .map(|p| p.intent.clone())
            .unwrap_or_else(|| classify_intent(user_text, bound_pid.is_some()).to_owned())
    };
    // 多步骤脚本任务由应用判定，不交给模型自由选择；数量/绑定有问题时落到明确的澄清入口。
    let shot_spec = parse_shot_count_spec(user_text);
    let mut pipeline_clarify: Option<String> = None;
    let novel_bound = bound_wk
        .as_deref()
        .map(|w| w.starts_with("novel:"))
        .unwrap_or(false)
        && bound_pid.is_some();
    let character_bound = bound_wk
        .as_deref()
        .map(|w| w.starts_with("character:"))
        .unwrap_or(false);
    let video_bound = bound_wk
        .as_deref()
        .map(|w| w.starts_with("video-project:"))
        .unwrap_or(false)
        && bound_pid.is_some();
    let music_bound = bound_wk
        .as_deref()
        .map(|w| w.starts_with("music:"))
        .unwrap_or(false)
        && bound_pid.is_some();
    let drawing_bound = bound_wk
        .as_deref()
        .map(|w| w.starts_with("drawing:"))
        .unwrap_or(false)
        && bound_pid.is_some();
    let image_studio_bound = bound_wk
        .as_deref()
        .map(|w| w.starts_with("image-studio:"))
        .unwrap_or(false)
        && bound_pid.is_some();
    let comic_bound = bound_wk
        .as_deref()
        .map(|w| w.starts_with("comic:"))
        .unwrap_or(false)
        && bound_pid.is_some();
    if !vision_images.is_empty() {
        intent = "direct_qa".to_owned();
    } else if looks_like_locate(user_text) {
        intent = if bound_pid.is_some() {
            "locate_object".to_owned()
        } else {
            "clarify_needed".to_owned()
        };
    } else if looks_like_mask_edit(user_text) && image_studio_bound {
        intent = "image_mask_edit".to_owned();
    } else if looks_like_batch_backfill(user_text) {
        intent = "image_results_apply_all".to_owned();
    } else if looks_like_image_result_apply(user_text) {
        intent = "image_result_apply".to_owned();
    } else if looks_like_image_jobs_status(user_text) {
        intent = "image_jobs_status".to_owned();
    } else if (looks_like_video_shot_edit(user_text) && video_bound)
        || (looks_like_music_section_edit(user_text) && music_bound)
        || looks_like_design_export(user_text)
        || (looks_like_comic_pages_export(user_text) && comic_bound)
        || (looks_like_comic_panel_regen(user_text) && comic_bound)
        || (looks_like_comic_panel_edit(user_text) && comic_bound)
        || (looks_like_character_image(user_text) && character_bound)
        || looks_like_video_render(user_text)
        || looks_like_video_autocut(user_text)
        || looks_like_local_motion(user_text)
        || looks_like_music_export(user_text)
        || looks_like_drawing_render(user_text)
        || (looks_like_drawing_render(user_text) && drawing_bound)
        || (looks_like_character_video(user_text) && character_bound)
    {
        intent = "execute_task".to_owned();
    } else if looks_like_novel_rewrite(user_text) {
        intent = "novel_rewrite".to_owned();
    } else if looks_like_novel_continue(user_text) {
        intent = "novel_continue".to_owned();
    } else if looks_like_novel_outline(user_text) {
        intent = "novel_outline".to_owned();
    } else if looks_like_character_to_comic(user_text) && character_bound {
        intent = "character_to_comic".to_owned();
    } else if looks_like_novel_to_comic(user_text) && novel_bound {
        intent = "novel_to_comic".to_owned();
    } else if memory_action(user_text).is_some() && bound_pid.is_some() {
        intent = "memory_manage".to_owned();
    } else if looks_like_character_create(user_text) && bound_pid.is_some() {
        intent = "character_create".to_owned();
    } else if looks_like_novel_review(user_text) && novel_bound {
        intent = "novel_review".to_owned();
    } else if looks_like_script_pipeline(user_text) {
        match &shot_spec {
            ShotCountSpec::Ambiguous(list) => {
                intent = "clarify_needed".to_owned();
                let nums = list
                    .iter()
                    .map(|n| n.to_string())
                    .collect::<Vec<_>>()
                    .join("、");
                pipeline_clarify = Some(format!(
                    "这次请求里出现了多个不同的镜头数（{nums}）。请只保留一个目标数量（支持 {MIN_SHOT_COUNT}–{MAX_SHOT_COUNT} 镜），我再开始拆。"
                ));
            }
            ShotCountSpec::OutOfRange(n) => {
                intent = "clarify_needed".to_owned();
                pipeline_clarify = Some(format!(
                    "目标镜头数 {n} 超出当前支持范围（{MIN_SHOT_COUNT}–{MAX_SHOT_COUNT} 镜）。请确认一个范围内的数量，或直接说“拆成六个镜头”使用默认六镜。"
                ));
            }
            _ => {
                intent = if bound_pid.is_some() {
                    "script_pipeline".to_owned()
                } else {
                    "clarify_needed".to_owned()
                };
            }
        }
    }
    if vision_images.is_empty()
        && llm_plan_opt
            .as_ref()
            .is_some_and(|planned| planned.intent == "bot_handoff")
    {
        intent = "bot_handoff".to_owned();
        pipeline_clarify = None;
    }
    Classified {
        llm_plan_opt,
        intent,
        pipeline_clarify,
    }
}

/// 收尾阶段需要的、由主流程移交所有权的上下文。字段与原局部变量一一对应。
struct TurnMeta<'a> {
    root: &'a Path,
    thread_id: &'a str,
    user_text: &'a str,
    run_id: String,
    msg_id: String,
    started: std::time::Instant,
    dlg_path: PathBuf,
    selected_model: String,
    effective_skill: Option<String>,
    selected_bot: Option<saios_store::AgentBotProfile>,
    handoff_from_bot_id: Option<String>,
    handoff_parent_run_id: Option<String>,
    handoff_depth: u32,
    transient_bot_handoff: bool,
    bound_pid: Option<String>,
    bound_wk: Option<String>,
    clean_idem: Option<String>,
    intent: String,
}

/// 收尾：Bot 工具授权复核 → 组装 `DialogueMessage` / `DialogueRunRecord` → 落盘 runs 与线程 → 返回给前端的 JSON。
#[inline(never)]
fn persist_turn(meta: TurnMeta<'_>, turn: TurnState) -> Result<Value, String> {
    let TurnMeta {
        root,
        thread_id,
        user_text,
        run_id,
        msg_id,
        started,
        dlg_path,
        selected_model,
        effective_skill,
        selected_bot,
        handoff_from_bot_id,
        handoff_parent_run_id,
        handoff_depth,
        transient_bot_handoff,
        bound_pid,
        bound_wk,
        clean_idem,
        intent,
    } = meta;
    let TurnState {
        tool_calls,
        citations,
        audit_log,
        checkpoints,
        task_opt,
        plan,
        pending_ticket,
        used_streaming,
        delivery_status,
        reply_text,
        reasoning_text,
        total_tokens,
        run_error,
        next_actions,
    } = turn;

    if let Some(ticket) = pending_ticket.as_ref() {
        ensure_bot_dialogue_tool_allowed(selected_bot.as_ref(), &ticket.tool_name)?;
    }

    let elapsed_ms = started.elapsed().as_millis() as u64;
    let ai_msg = DialogueMessage {
        id: msg_id.clone(),
        role: "assistant".to_owned(),
        content: reply_text,
        reasoning: reasoning_text,
        model: selected_model.clone(),
        bot_id: selected_bot.as_ref().map(|bot| bot.id.clone()),
        handoff_from_bot_id,
        latency_ms: elapsed_ms,
        total_tokens,
        created_at: now_secs(),
        run_id: Some(run_id.clone()),
        intent: Some(intent.clone()),
        delivery_status: Some(delivery_status.clone()),
        citations: citations
            .iter()
            .filter_map(|c| serde_json::to_value(c).ok())
            .collect(),
        plan: plan.as_ref().and_then(|p| serde_json::to_value(p).ok()),
        tool_calls: tool_calls
            .iter()
            .filter_map(|t| serde_json::to_value(t).ok())
            .collect(),
        pending_approval: pending_ticket
            .as_ref()
            .and_then(|t| serde_json::to_value(t).ok()),
        artifacts: Vec::new(),
        idempotency_key: None,
        attached_images: Vec::new(),
        media: Vec::new(),
        novel_card: None,
    };

    let run_record = DialogueRunRecord {
        run_id: run_id.clone(),
        thread_id: thread_id.to_owned(),
        message_id: msg_id,
        bot_id: selected_bot.as_ref().map(|bot| bot.id.clone()),
        handoff_parent_run_id,
        handoff_depth,
        project_id: bound_pid,
        work_key: bound_wk,
        idempotency_key: clean_idem,
        intent,
        status: delivery_status,
        plan,
        tool_calls,
        approval_ticket_id: pending_ticket.as_ref().map(|t| t.ticket_id.clone()),
        external_job_id: None,
        harness_run_dir: None,
        checkpoints,
        artifacts: Vec::new(),
        audit_log,
        trace: DialogueRunTrace {
            model: selected_model.clone(),
            prompt_summary: format!(
                "chars={} sha256={}",
                user_text.chars().count(),
                &sha256_hex(user_text)[..12]
            ),
            total_tokens,
            duration_ms: elapsed_ms,
            approval_decision: None,
            artifact_ids: Vec::new(),
        },
        next_actions,
        error: run_error,
        task: task_opt,
        created_at: now_secs(),
        updated_at: now_secs(),
    };

    // 落盘 run 与审批票据
    {
        let _guard = store_mutex().lock();
        let rpath = runs_path(root);
        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
        let mut rstore: DialogueRunStore = read_json_or(&rpath);
        if let Some(pos) = rstore
            .runs
            .iter()
            .position(|r| r.run_id == run_record.run_id)
        {
            rstore.runs[pos] = run_record.clone();
        } else {
            rstore.runs.insert(0, run_record.clone());
        }
        rstore.runs.truncate(120);
        if let Some(t) = pending_ticket {
            rstore.tickets.insert(0, t);
            rstore.tickets.truncate(120);
        }
        write_json_atomic(&rpath, &rstore)?;
    }

    let threads = {
        let _guard = store_mutex().lock();
        let _file = crate::store_lock::FileLock::acquire(&dlg_path)?;
        let mut updated_store: DialogueStore = read_json_or(&dlg_path);
        if let Some(t) = updated_store.threads.iter_mut().find(|t| t.id == thread_id) {
            if !transient_bot_handoff {
                t.model = selected_model;
            }
            t.updated_at = now_secs();
            if let Some(pos) = t.messages.iter().position(|m| m.id == ai_msg.id) {
                t.messages[pos] = ai_msg.clone();
            } else {
                t.messages.push(ai_msg.clone());
            }
        }
        write_json_atomic(&dlg_path, &updated_store)?;
        updated_store.threads
    };

    Ok(json!({
        "reply": ai_msg,
        "run": run_record,
        "threads": threads,
        "effectiveSkill": effective_skill,
        "usedStreaming": used_streaming,
    }))
}
