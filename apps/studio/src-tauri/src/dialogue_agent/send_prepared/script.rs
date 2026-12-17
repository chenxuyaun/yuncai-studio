//! 发送主流程 · 剧本拆镜流水线。
//!
//! 由 `send_prepared::dialogue_agent_send_prepared` 在意图分类之后按意图分发进来。
//! 输入只读（`SendCtx`），产出写进 `TurnState`，由主流程统一落盘。
//! 每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn on_script_pipeline(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        thread_id,
        user_text,
        provider_id,
        run_id,
        msg_id,
        stream_ctx,
        started,
        selected_model,
        selected_bot,
        handoff_parent_run_id,
        handoff_depth,
        bound_pid,
        bound_wk,
        ..
    } = cx;
    let TurnState {
        checkpoints,
        task_opt,
        pending_ticket,
        used_streaming,
        delivery_status,
        reply_text,
        run_error,
        next_actions,
        ..
    } = st;
    let pid = bound_pid.clone().unwrap_or_default();
    let wk = bound_wk.clone().unwrap_or_default();
    let shot_count = match parse_shot_count_spec(user_text) {
        ShotCountSpec::Explicit(n) => n,
        _ => DEFAULT_SHOT_COUNT,
    };
    let project_ok = !pid.is_empty()
        && load_projects_from_disk(root)
            .iter()
            .any(|p| p.project_id == pid);
    let task_build: Result<DialogueTask, String> = if !project_ok {
        Err("请先选择一个项目，再发起脚本拆镜任务。".to_owned())
    } else {
        let work = verify_work_reopenable_impl(root, &pid, &wk);
        match work {
            Ok((w, _)) => {
                let source_rec = video_project_list(root)
                    .get("projects")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| {
                        arr.iter()
                            .filter_map(|v| {
                                serde_json::from_value::<VideoProjectRecord>(v.clone()).ok()
                            })
                            .find(|v| format!("video-project:{}", v.id) == wk)
                    });
                match source_rec {
                    Some(rec) if !rec.script_text.trim().is_empty() => {
                        let source_hash = video_project_version(&rec);
                        Ok(new_script_task(
                            &run_id,
                            &pid,
                            &wk,
                            &w.title,
                            &rec.script_text,
                            &source_hash,
                            shot_count,
                        ))
                    }
                    _ => Err(
                        "目标视频工程的脚本为空，请先在视频工作室补写脚本后再发起任务。".to_owned(),
                    ),
                }
            }
            Err(err) => Err(format!("目标作品不可用：{err}。请重新选择项目下的作品。")),
        }
    };
    match task_build {
        Ok(task) => {
            let guard = TaskExecutorGuard::begin(&run_id);
            if guard.is_none() {
                *delivery_status = "failed".to_owned();
                *reply_text = "同一任务正在执行，已拒绝重复启动。".to_owned();
                next_actions.push("继续任务".to_owned());
                *task_opt = Some(task);
                checkpoints.push("task_executor_busy".to_owned());
            } else {
                let _task_executor = guard.unwrap();
                let ctx = TaskCtx {
                    root,
                    thread_id,
                    run_id: &run_id,
                    msg_id: &msg_id,
                    project_id: &pid,
                    work_key: &wk,
                    model: &selected_model,
                    bot_id: selected_bot.as_ref().map(|bot| bot.id.as_str()),
                    handoff_parent_run_id: handoff_parent_run_id.clone(),
                    handoff_depth,
                    provider_id,
                    stream: stream_ctx,
                    started,
                };
                let outcome = if task.kind == "novel_chapter_review" {
                    execute_novel_pipeline(&ctx, task)
                } else {
                    execute_script_pipeline(&ctx, task)
                };
                *task_opt = Some(outcome.task);
                *delivery_status = outcome.status;
                *reply_text = outcome.reply;
                *next_actions = outcome.next;
                *pending_ticket = outcome.ticket;
                *run_error = outcome.error;
                checkpoints.extend(outcome.checkpoints);
                *used_streaming = false;
            }
        }
        Err(err) => {
            *delivery_status = "reply_only".to_owned();
            *reply_text = err;
            next_actions.push("选择项目上下文".to_owned());
            next_actions.push("打开视频工作室".to_owned());
        }
    }
    Ok(())
}
