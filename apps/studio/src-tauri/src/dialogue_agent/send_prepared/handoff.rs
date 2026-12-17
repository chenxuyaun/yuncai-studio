//! 发送主流程 · Bot 交接。
//!
//! 由 `send_prepared::dialogue_agent_send_prepared` 在意图分类之后按意图分发进来。
//! 输入只读（`SendCtx`），产出写进 `TurnState`，由主流程统一落盘。
//! 每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn on_bot_handoff(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        thread_id,
        run_id,
        started,
        selected_bot,
        handoff_depth,
        bound_pid,
        bound_wk,
        llm_plan_opt,
        ..
    } = cx;
    let TurnState {
        tool_calls,
        audit_log,
        checkpoints,
        plan,
        delivery_status,
        reply_text,
        run_error,
        next_actions,
        ..
    } = st;
    let source_bot_id = selected_bot.as_ref().map(|bot| bot.id.as_str());
    let target_bot_id = llm_plan_opt
        .as_ref()
        .and_then(|plan| plan.handoff_bot_id.as_deref())
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let handoff_task = llm_plan_opt
        .as_ref()
        .and_then(|plan| plan.handoff_task.as_deref())
        .map(str::trim)
        .filter(|task| !task.is_empty());

    match (source_bot_id, target_bot_id, handoff_task) {
        (Some(source_id), Some(target_id), Some(task)) => {
            let args = json!({ "targetBotId": target_id, "task": task });
            match start_bot_handoff_for_run(
                root,
                &run_id,
                thread_id,
                source_id,
                target_id,
                task,
                handoff_depth,
            ) {
                Ok(result) => {
                    let child_thread_id = result
                        .get("targetThreadId")
                        .and_then(Value::as_str)
                        .unwrap_or("未知");
                    let child_run_id = result
                        .get("childRunId")
                        .and_then(Value::as_str)
                        .unwrap_or("生成中");
                    let target_name = saios_store::agent_bot_profile(root, target_id)
                        .map(|bot| bot.name)
                        .unwrap_or_else(|| target_id.to_owned());
                    *reply_text = format!(
                        "已将这项任务异步交给 Bot「{target_name}」。它会在自己的对话里处理；目标对话 ID：{child_thread_id}，运行 ID：{child_run_id}。本轮没有转发源聊天记录、附件或项目资料。"
                    );
                    tool_calls.push(DialogueToolCallRecord {
                        call_id: new_id("call"),
                        tool_name: "saios_agent_bot_handoff".to_owned(),
                        read_only: false,
                        args_digest: canonical_digest(&args),
                        status: "dispatched".to_owned(),
                        duration_ms: started.elapsed().as_millis() as u64,
                        summary: format!("异步任务已交给 Bot「{target_name}」"),
                        error: None,
                    });
                    audit_log.push(DialogueAuditEntry {
                        timestamp: now_secs(),
                        action: "bot_handoff_dispatched".to_owned(),
                        allowed: true,
                        reason: "one_hop_async_text_handoff_without_history".to_owned(),
                        project_id: bound_pid.clone(),
                        work_key: bound_wk.clone(),
                    });
                    *plan = Some(DialoguePlan {
                        intent: "bot_handoff".to_owned(),
                        summary: format!("异步交接给 Bot「{target_name}」处理"),
                        context_refs: Vec::new(),
                        estimated_impact:
                            "启动一个独立 Bot 文本运行；不写入源作品，也不共享源对话上下文"
                                .to_owned(),
                        steps: vec![DialoguePlanStep {
                            step_id: "handoff-1".to_owned(),
                            title: format!("交接给 Bot「{target_name}」"),
                            tool_name: "saios_agent_bot_handoff".to_owned(),
                            status: "dispatched".to_owned(),
                            detail: format!("目标对话 {child_thread_id} / 运行 {child_run_id}"),
                        }],
                    });
                    next_actions.push("查看目标 Bot 对话".to_owned());
                    checkpoints.push("bot_handoff_dispatched".to_owned());
                }
                Err(err) => {
                    *delivery_status = "failed".to_owned();
                    *run_error = Some(err.clone());
                    *reply_text = format!("Bot 交接未能启动：{err}");
                    audit_log.push(DialogueAuditEntry {
                        timestamp: now_secs(),
                        action: "bot_handoff_rejected".to_owned(),
                        allowed: false,
                        reason: err,
                        project_id: bound_pid.clone(),
                        work_key: bound_wk.clone(),
                    });
                }
            }
        }
        _ => {
            *delivery_status = "failed".to_owned();
            let err = "Bot 交接规划缺少有效的来源 Bot、目标 Bot 或任务正文".to_owned();
            *run_error = Some(err.clone());
            *reply_text = err.clone();
            audit_log.push(DialogueAuditEntry {
                timestamp: now_secs(),
                action: "bot_handoff_rejected".to_owned(),
                allowed: false,
                reason: err,
                project_id: bound_pid.clone(),
                work_key: bound_wk.clone(),
            });
        }
    }
    Ok(())
}
