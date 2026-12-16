//! 发送主流程 · 出图任务：查询进度、回填结果、局部重绘。
//!
//! 由 `send_prepared::dialogue_agent_send_prepared` 在意图分类之后按意图分发进来。
//! 输入只读（`SendCtx`），产出写进 `TurnState`，由主流程统一落盘。
//! 每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn on_image_jobs_status(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        bound_pid,
        bound_wk,
        ..
    } = cx;
    let TurnState {
        delivery_status,
        reply_text,
        next_actions,
        ..
    } = st;
    'jobs_status_arm: {
        let pid = bound_pid.clone().unwrap_or_default();
        let mut pending = pending_image_jobs(root, &pid);
        if let Some(wk) = bound_wk {
            let filtered: Vec<(String, Value)> = pending
                .iter()
                .filter(|(_, v)| v.get("workKey").and_then(|x| x.as_str()) == Some(wk.as_str()))
                .cloned()
                .collect();
            if !filtered.is_empty() {
                pending = filtered;
            }
        }
        if pending.is_empty() {
            *delivery_status = "reply_only".to_owned();
            *reply_text = "这个项目里没有等待回填的生图任务。".to_owned();
            break 'jobs_status_arm;
        }
        let mut lines: Vec<String> = Vec::new();
        let mut done = 0usize;
        let mut failed = 0usize;
        for (id, binding) in pending.iter().take(12) {
            let status = ledger_job(root, id)
                .and_then(|j| j.get("status").and_then(|v| v.as_str()).map(str::to_owned))
                .unwrap_or_else(|| "未知（账本暂无记录）".to_owned());
            if status == "完成" {
                done += 1;
            } else if status == "失败" || status == "已取消" {
                failed += 1;
            }
            let kind = match binding.get("kind").and_then(|v| v.as_str()).unwrap_or("") {
                "design-layer" => "设计图层",
                "comic-panel" => "漫画分格",
                "character-image" => "角色图像",
                other => other,
            };
            let target = binding
                .get("targetId")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            lines.push(format!("- {status} · {kind} · {target} · 任务 {id}"));
        }
        *delivery_status = "reply_only".to_owned();
        *reply_text = format!(
            "这个项目有 {} 个待回填生图任务：\n{}\n\n已完成 {done} 个，失败/取消 {failed} 个。{}",
            pending.len(),
            lines.join("\n"),
            if done > 0 {
                "可以说「把生成结果回填」把已完成的结果写回作品。"
            } else if failed > 0 {
                "失败的任务不会自动回填，需要重新提交。"
            } else {
                "任务还在排队或执行中，稍后再问一次即可。"
            }
        );
        next_actions.push(if done > 0 {
            "把生成结果回填".to_owned()
        } else {
            "稍后再查任务状态".to_owned()
        });
    }
    Ok(())
}

#[inline(never)]
pub(super) fn on_image_results_apply_all(
    cx: SendCtx<'_>,
    st: &mut TurnState,
) -> Result<(), String> {
    let SendCtx {
        root,
        thread_id,
        run_id,
        bound_pid,
        bound_wk,
        intent,
        ..
    } = cx;
    let TurnState {
        checkpoints,
        plan,
        pending_ticket,
        delivery_status,
        reply_text,
        next_actions,
        ..
    } = st;
    'batch_arm: {
        let pid = bound_pid.clone().unwrap_or_default();
        let mut pending = pending_image_jobs(root, &pid);
        if let Some(wk) = bound_wk {
            let filtered: Vec<(String, Value)> = pending
                .iter()
                .filter(|(_, v)| v.get("workKey").and_then(|x| x.as_str()) == Some(wk.as_str()))
                .cloned()
                .collect();
            if !filtered.is_empty() {
                pending = filtered;
            }
        }
        let completed: Vec<(String, Value)> = pending
            .into_iter()
            .filter(|(id, _)| {
                ledger_job(root, id)
                    .and_then(|j| j.get("status").and_then(|v| v.as_str()).map(str::to_owned))
                    .as_deref()
                    == Some("完成")
            })
            .collect();
        if completed.is_empty() {
            *delivery_status = "reply_only".to_owned();
            *reply_text =
                "没有「已完成且待回填」的生图任务；可先说「生图任务好了吗」看哪些还在跑或已失败。"
                    .to_owned();
            next_actions.push("查询任务状态".to_owned());
            break 'batch_arm;
        }
        let lines: Vec<String> = completed
            .iter()
            .take(10)
            .map(|(id, b)| {
                format!(
                    "- {} → {}",
                    id,
                    b.get("targetId").and_then(|v| v.as_str()).unwrap_or("")
                )
            })
            .collect();
        let mut args = json!({ "projectId": pid });
        if let Some(wk) = bound_wk {
            args["workKey"] = json!(wk);
        }
        let work_version = bound_wk
            .as_deref()
            .and_then(|wk| {
                scoped_works_for_project(root, &pid)
                    .into_iter()
                    .find(|w| w.work_key == wk)
            })
            .map(|w| w.version_token)
            .unwrap_or_default();
        let ticket = new_dialogue_ticket(
            &run_id,
            thread_id,
            &pid,
            bound_wk.as_deref().unwrap_or(""),
            "apply_completed_image_results",
            args,
            format!("批量回填 {} 个已完成任务", completed.len()),
            format!(
                "将回填以下已完成任务，逐个核对目标与基线；失败的任务保留绑定并报告：\n{}",
                lines.join("\n")
            ),
            &work_version,
            "免费 / 本地资产入库",
        );
        *pending_ticket = Some(ticket);
        *delivery_status = "awaiting_approval".to_owned();
        *plan = Some(DialoguePlan {
            intent: intent.clone(),
            summary: format!("等待确认批量回填 {} 个已完成任务", completed.len()),
            context_refs: completed.iter().map(|(id, _)| id.clone()).collect(),
            estimated_impact: "只写已完成的任务；失败的保留绑定".to_owned(),
            steps: vec![DialoguePlanStep {
                step_id: "step-1".to_owned(),
                title: "人工确认批量回填范围".to_owned(),
                tool_name: "apply_completed_image_results".to_owned(),
                status: "awaiting_approval".to_owned(),
                detail: format!("{} 个任务", completed.len()),
            }],
        });
        *reply_text = format!(
            "有 {} 个已完成任务可以回填：\n{}\n\n确认后会逐个写回作品；失败的任务会保留并说明原因。",
            completed.len(),
            lines.join("\n")
        );
        *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
        checkpoints.push("awaiting_approval".to_owned());
    }
    Ok(())
}

#[inline(never)]
pub(super) fn on_image_result_apply(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        thread_id,
        user_text,
        run_id,
        bound_pid,
        bound_wk,
        intent,
        ..
    } = cx;
    let TurnState {
        checkpoints,
        plan,
        pending_ticket,
        delivery_status,
        reply_text,
        next_actions,
        ..
    } = st;
    'apply_arm: {
        let pid = bound_pid.clone().unwrap_or_default();
        let mut pending = pending_image_jobs(root, &pid);
        if let Some(wk) = bound_wk {
            let filtered: Vec<(String, Value)> = pending
                .iter()
                .filter(|(_, v)| v.get("workKey").and_then(|x| x.as_str()) == Some(wk.as_str()))
                .cloned()
                .collect();
            if !filtered.is_empty() {
                pending = filtered;
            }
        }
        if pending.is_empty() {
            *delivery_status = "reply_only".to_owned();
            *reply_text = "这个项目里没有等待回填的生图任务。先提交局部重绘、单格出图或角色图像任务，完成后再来说「把结果回填」。".to_owned();
            next_actions.push("先提交生图任务".to_owned());
            break 'apply_arm;
        }
        let status_of = |id: &str| -> String {
            ledger_job(root, id)
                .and_then(|j| j.get("status").and_then(|v| v.as_str()).map(str::to_owned))
                .unwrap_or_default()
        };
        let chosen = if pending.len() == 1 {
            let (id, binding) = pending.first().cloned().unwrap();
            let status = status_of(&id);
            if !status.is_empty() && status != "完成" {
                *delivery_status = "reply_only".to_owned();
                *reply_text = format!(
                    "任务 {id} 当前状态是「{status}」，还没有可回填的结果。{}",
                    if status == "失败" || status == "已取消" {
                        "失败/取消的任务不会自动回填，需要重新提交。"
                    } else {
                        "完成后再来说「把生成结果回填」即可。"
                    }
                );
                next_actions.push("稍后再查任务状态".to_owned());
                break 'apply_arm;
            }
            Some((id, binding))
        } else if let Some(hit) = pending
            .iter()
            .find(|(id, _)| user_text.contains(id.as_str()))
            .cloned()
        {
            Some(hit)
        } else {
            let completed: Vec<(String, Value)> = pending
                .iter()
                .filter(|(id, _)| status_of(id) == "完成")
                .cloned()
                .collect();
            if completed.len() == 1 {
                completed.first().cloned()
            } else {
                None
            }
        };
        let Some((job_id, binding)) = chosen else {
            *delivery_status = "reply_only".to_owned();
            let lines: Vec<String> = pending
                .iter()
                .take(8)
                .map(|(id, v)| {
                    format!(
                        "- {} → {}（{}）",
                        id,
                        v.get("kind").and_then(|x| x.as_str()).unwrap_or("任务"),
                        v.get("targetId").and_then(|x| x.as_str()).unwrap_or("")
                    )
                })
                .collect();
            *reply_text = format!(
                "这个项目里有 {} 个待回填任务，请说明回填哪一个（可直接带任务 ID）：\n{}",
                pending.len(),
                lines.join("\n")
            );
            next_actions.push("说明任务 ID".to_owned());
            break 'apply_arm;
        };
        let kind = binding.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let work_key = binding
            .get("workKey")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let work_version = scoped_works_for_project(root, &pid)
            .into_iter()
            .find(|w| w.work_key == work_key)
            .map(|w| w.version_token)
            .unwrap_or_default();
        let (tool, args, target_summary, preview) = match kind {
            "design-layer" => {
                let layer_id = binding
                    .get("targetId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let layer_hash = binding
                    .get("baseHash")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                (
                    "apply_design_image_result",
                    json!({
                        "projectId": pid,
                        "workKey": work_key,
                        "layerId": layer_id,
                        "layerHash": layer_hash,
                        "jobId": job_id,
                    }),
                    format!("图层 {layer_id} ← 任务 {job_id}"),
                    format!(
                        "把任务结果回填到图层 {layer_id}；执行时核对任务完成状态与图层基线，其他图层不动。"
                    ),
                )
            }
            "comic-panel" => {
                let panel_id = binding
                    .get("targetId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let base_hash = binding
                    .get("baseHash")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                (
                    "apply_comic_panel_result",
                    json!({
                        "projectId": pid,
                        "workKey": work_key,
                        "panelId": panel_id,
                        "baseComicHash": base_hash,
                        "jobId": job_id,
                    }),
                    format!("漫画分格 {panel_id} ← 任务 {job_id}"),
                    format!(
                        "把任务结果回填到分格 {panel_id}；执行时核对任务完成状态与漫画基线，其他分格不动。"
                    ),
                )
            }
            "character-image" => {
                let card_version = binding
                    .get("baseHash")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let output_type = binding
                    .get("outputType")
                    .and_then(|v| v.as_str())
                    .unwrap_or("avatar");
                (
                    "apply_character_image_result",
                    json!({
                        "projectId": pid,
                        "workKey": work_key,
                        "cardVersion": card_version,
                        "jobId": job_id,
                        "outputType": output_type,
                    }),
                    format!("角色图像（{output_type}）← 任务 {job_id}"),
                    format!(
                        "把任务结果回填为角色{output_type}；执行时核对角色设定版本，头像/三视图挂回角色卡，插画生成图像工程。"
                    ),
                )
            }
            other => {
                *delivery_status = "reply_only".to_owned();
                *reply_text = format!("任务 {job_id} 的绑定类型「{other}」暂不支持回填。");
                next_actions.push("检查任务绑定".to_owned());
                break 'apply_arm;
            }
        };
        let ticket = new_dialogue_ticket(
            &run_id,
            thread_id,
            &pid,
            &work_key,
            tool,
            args,
            target_summary.clone(),
            preview,
            &work_version,
            "免费 / 本地资产入库与版本快照",
        );
        *pending_ticket = Some(ticket.clone());
        *delivery_status = "awaiting_approval".to_owned();
        *plan = Some(DialoguePlan {
            intent: intent.clone(),
            summary: format!("等待确认回填任务 {job_id}"),
            context_refs: vec![work_key.clone(), job_id.clone()],
            estimated_impact: "只回填绑定的目标对象；任务未完成或源版本变化时拒绝".to_owned(),
            steps: vec![DialoguePlanStep {
                step_id: "step-1".to_owned(),
                title: "人工确认任务 ID 与回填目标".to_owned(),
                tool_name: tool.to_owned(),
                status: "awaiting_approval".to_owned(),
                detail: job_id.clone(),
            }],
        });
        *reply_text = format!(
            "已生成结果回填预览（尚未写入）：\n- 任务：{job_id}\n- 目标：{target_summary}\n\n确认后会先核对任务是否已完成、源版本是否仍匹配，再回填并核验。",
        );
        *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
        checkpoints.push("awaiting_approval".to_owned());
    }
    Ok(())
}

#[inline(never)]
pub(super) fn on_image_mask_edit(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        thread_id,
        user_text,
        run_id,
        bound_pid,
        bound_wk,
        intent,
        ..
    } = cx;
    let TurnState {
        checkpoints,
        plan,
        pending_ticket,
        delivery_status,
        reply_text,
        next_actions,
        ..
    } = st;
    'mask_arm: {
        let pid = bound_pid.clone().unwrap_or_default();
        let works = scoped_works_for_project(root, &pid);
        let target = bound_wk
            .as_deref()
            .and_then(|wk| {
                works
                    .iter()
                    .find(|w| w.work_key == wk && w.medium == "image-studio")
                    .cloned()
            })
            .or_else(|| {
                let docs: Vec<ScopedWorkSummary> = works
                    .iter()
                    .filter(|w| w.medium == "image-studio")
                    .cloned()
                    .collect();
                if docs.len() == 1 {
                    docs.first().cloned()
                } else {
                    None
                }
            });
        let Some(w) = target else {
            *delivery_status = "reply_only".to_owned();
            *reply_text = "请先在「目标作品」里选择要局部重绘的图像工程。".to_owned();
            next_actions.push("选择目标作品".to_owned());
            break 'mask_arm;
        };
        let Some(sel) = canvas_selection_for(root, thread_id) else {
            *delivery_status = "reply_only".to_owned();
            *reply_text = "还没有收到画布选区。请先打开这张图片的设计工作室，用蒙版框出要改的区域并导出蒙版，再回来说「只修改蒙版里这一块」；也可以在设计工作室里直接点「局部重绘」。".to_owned();
            next_actions.push("打开设计工作室框选区域".to_owned());
            break 'mask_arm;
        };
        if sel.get("projectId").and_then(|v| v.as_str()) != Some(pid.as_str())
            || sel.get("workKey").and_then(|v| v.as_str()) != Some(w.work_key.as_str())
        {
            *delivery_status = "reply_only".to_owned();
            *reply_text = format!(
                "当前选区来自另一个项目或作品，不能用在《{}》上。请重新在设计工作室框选后再试。",
                w.title
            );
            next_actions.push("重新框选区域".to_owned());
            break 'mask_arm;
        }
        let mask_width = sel.get("maskWidth").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let mask_height = sel.get("maskHeight").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let prompt = sel
            .get("prompt")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| user_text.to_owned());
        let layer_name = sel
            .get("layerName")
            .and_then(|v| v.as_str())
            .unwrap_or("图片图层");
        let repaint_ratio = sel
            .get("repaintRatio")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let layer_id = sel
            .get("layerId")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let layer_hash = sel
            .get("layerHash")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let mask_path = sel
            .get("maskPath")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let ratio = ratio_label_for_dims(mask_width, mask_height);
        let long_edge = mask_width.max(mask_height).clamp(256, 4096);
        let args = json!({
            "projectId": pid,
            "workKey": w.work_key,
            "layerId": layer_id,
            "layerHash": layer_hash,
            "maskPath": mask_path,
            "prompt": prompt,
            "ratio": ratio,
            "longEdge": long_edge,
        });
        let ticket = new_dialogue_ticket(
            &run_id,
            thread_id,
            &pid,
            &w.work_key,
            "edit_design_image_region",
            args,
            format!("《{}》图层「{layer_name}」局部重绘", w.title),
            format!(
                "作用范围：只改图层「{layer_name}」的蒙版白色区域，其他图层与黑色保留区不动。\n源图 {mask_width}×{mask_height} · 蒙版尺寸一致 · 白色重绘区域 {:.1}%\n提示词：{}",
                repaint_ratio * 100.0,
                prompt.chars().take(200).collect::<String>()
            ),
            &w.version_token,
            "按生图模型配额计费 / 异步 Worker 任务",
        );
        *pending_ticket = Some(ticket.clone());
        *delivery_status = "awaiting_approval".to_owned();
        *plan = Some(DialoguePlan {
            intent: intent.clone(),
            summary: format!("等待确认对图层「{layer_name}」做局部重绘"),
            context_refs: vec![w.work_key.clone(), layer_id],
            estimated_impact: format!(
                "只重绘蒙版白色区域（{:.1}%），其他内容保留",
                repaint_ratio * 100.0
            ),
            steps: vec![DialoguePlanStep {
                step_id: "step-1".to_owned(),
                title: "人工确认图层、蒙版与提示词".to_owned(),
                tool_name: "edit_design_image_region".to_owned(),
                status: "awaiting_approval".to_owned(),
                detail: format!("{mask_width}×{mask_height} · 白色=重绘"),
            }],
        });
        *reply_text = format!(
            "已按画布选区生成局部重绘预览（尚未提交）：\n- 工程：{}\n- 图层：{}\n- 源图与蒙版：{mask_width}×{mask_height}（白色=重绘，黑色=保留）\n- 重绘区域占比：{:.1}%\n- 提示词：{}\n\n确认后会提交给生图 Worker，其他图层不动。",
            w.title,
            layer_name,
            repaint_ratio * 100.0,
            prompt.chars().take(200).collect::<String>()
        );
        *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
        checkpoints.push("awaiting_approval".to_owned());
    }
    Ok(())
}
