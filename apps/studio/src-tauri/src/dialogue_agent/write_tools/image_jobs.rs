//! 写工具 · 跨工作室的出图任务与结果回填：2 个工具的执行体。
//!
//! 由 `write_tools::execute_write_tool` 在通过 Bot 授权、参数 schema 与版本基线校验后分发进来；
//! 这里只做各工具自己的业务写入。每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn apply_completed_image_results(
    app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let app_state =
        app.ok_or_else(|| "生图任务队列（AppState）未就绪，无法回填结果".to_owned())?;
    let project_id = ticket
        .args_payload
        .get("projectId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| "批量回填缺少 projectId".to_owned())?
        .to_owned();
    let only_work = ticket
        .args_payload
        .get("workKey")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    let mut pending = pending_image_jobs(root, &project_id);
    if let Some(ref wk) = only_work {
        pending.retain(|(_, b)| {
            b.get("workKey").and_then(|v| v.as_str()) == Some(wk.as_str())
        });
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
        return Err(
            "没有「已完成且待回填」的生图任务；可先说「生图任务好了吗」查状态".to_owned(),
        );
    }
    let mut applied = 0usize;
    let mut failures: Vec<String> = Vec::new();
    let mut last_artifact: Option<DialogueArtifactRef> = None;
    for (job_id, binding) in completed {
        let kind = binding.get("kind").and_then(|v| v.as_str()).unwrap_or("");
        let work_key = binding
            .get("workKey")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let work_version = scoped_works_for_project(root, &project_id)
            .into_iter()
            .find(|w| w.work_key == work_key)
            .map(|w| w.version_token)
            .unwrap_or_default();
        let (tool, args) = match kind {
            "design-layer" => (
                "apply_design_image_result",
                json!({
                    "projectId": project_id,
                    "workKey": work_key,
                    "layerId": binding.get("targetId").and_then(|v| v.as_str()).unwrap_or(""),
                    "layerHash": binding.get("baseHash").and_then(|v| v.as_str()).unwrap_or(""),
                    "jobId": job_id,
                }),
            ),
            "comic-panel" => (
                "apply_comic_panel_result",
                json!({
                    "projectId": project_id,
                    "workKey": work_key,
                    "panelId": binding.get("targetId").and_then(|v| v.as_str()).unwrap_or(""),
                    "baseComicHash": binding.get("baseHash").and_then(|v| v.as_str()).unwrap_or(""),
                    "jobId": job_id,
                }),
            ),
            "character-image" => (
                "apply_character_image_result",
                json!({
                    "projectId": project_id,
                    "workKey": work_key,
                    "cardVersion": binding.get("baseHash").and_then(|v| v.as_str()).unwrap_or(""),
                    "jobId": job_id,
                    "outputType": binding.get("outputType").and_then(|v| v.as_str()).unwrap_or("avatar"),
                }),
            ),
            other => {
                failures.push(format!("{job_id}: 未知绑定类型 {other}"));
                continue;
            }
        };
        let child = new_dialogue_ticket(
            &format!("{}-{}", ticket.run_id, job_id),
            &ticket.thread_id,
            &project_id,
            &work_key,
            tool,
            args,
            format!("回填任务 {job_id}"),
            "批量回填已完成任务".to_owned(),
            &work_version,
            "免费",
        );
        match execute_write_tool(Some(app_state), root, &child) {
            Ok(out) => {
                applied += 1;
                last_artifact = Some(out.artifact);
            }
            Err(err) => failures.push(format!("{job_id}: {err}")),
        }
    }
    let Some(artifact) = last_artifact else {
        return Err(format!("所有任务都未能回填：{}", failures.join("；")));
    };
    Ok(WriteToolOutcome {
        artifact,
        message: format!(
            "批量回填完成：成功 {applied} 个，失败 {} 个。{}",
            failures.len(),
            if failures.is_empty() {
                "所有已完成任务都已写回作品。".to_owned()
            } else {
                format!("未回填的绑定已保留：{}", failures.join("；"))
            }
        ),
        external_job_id: None,
        delivery_status: if failures.is_empty() {
            "artifact_verified".to_owned()
        } else {
            "artifact_saved".to_owned()
        },
    })
}

#[inline(never)]
pub(super) fn submit_image_generation_task(
    app: Option<&crate::AppState>,
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Result<WriteToolOutcome, String> {
    let app_state = app.ok_or_else(|| {
        "生图任务队列（AppState）未就绪，无法提交给后台 Worker".to_owned()
    })?;
    // 幂等双保险：若当前 run_id 已绑定 external_job_id，严禁重复向付费队列下单
    {
        let rstore: DialogueRunStore = read_json_or(&runs_path(root));
        if let Some(existing_run) = rstore.runs.iter().find(|r| r.run_id == ticket.run_id) {
            if let Some(ref existing_job_id) = existing_run.external_job_id {
                return Err(format!(
                    "幂等拦截：运行记录 {} 已存在外部任务 {}，禁止重复提交。",
                    ticket.run_id, existing_job_id
                ));
            }
        }
    }
    let doc_id = ticket
        .work_key
        .strip_prefix("image-studio:")
        .unwrap_or(&ticket.work_key);
    let doc = design_db::load_document(root, doc_id)?
        .ok_or_else(|| format!("找不到设计工程 {doc_id}"))?;
    let prompt = ticket
        .args_payload
        .get("prompt")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_owned();
    let ratio = ticket
        .args_payload
        .get("ratio")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少生图比例参数 ratio".to_owned())?
        .trim()
        .to_owned();
    let count = ticket
        .args_payload
        .get("count")
        .and_then(|v| v.as_u64())
        .ok_or_else(|| "缺少生图张数参数 count".to_owned())? as u8;
    let long_edge = ticket
        .args_payload
        .get("longEdge")
        .and_then(|v| v.as_u64())
        .unwrap_or(1024) as u32;
    let negative_prompt = ticket
        .args_payload
        .get("negativePrompt")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let source_image = ticket
        .args_payload
        .get("sourceImage")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let batch = crate::submit_job_of(
        app_state,
        crate::SubmitPayload {
            prompt,
            ratio: ratio.clone(),
            long_edge,
            count,
            source_image,
            source_images: None,
            mask_image: None,
            negative_prompt,
            provider_id: None,
        },
    )?;
    let primary_job_id = batch
        .ids
        .first()
        .cloned()
        .ok_or_else(|| format!("生图任务入队失败：{}", batch.message))?;

    Ok(WriteToolOutcome {
        artifact: DialogueArtifactRef {
            work_key: ticket.work_key.clone(),
            project_id: Some(ticket.project_id.clone()),
            medium: "image-studio".to_owned(),
            id: doc.id,
            title: format!("{} · 生图任务 {}", doc.title, primary_job_id),
            target_page: "image".to_owned(),
            version_token: format!("v-{}-{}", doc.schema_version, doc.updated_at),
            saved: false,
            reopenable: false,
            file_path: None,
            adopted: false,
        },
        message: format!(
            "已提交至应用生图 Worker 队列（{}；比例 {ratio}，{count} 张，主任务 ID：{primary_job_id}）。当前仅代表任务已创建，尚未生成成品。",
            batch.message
        ),
        external_job_id: Some(primary_job_id),
        delivery_status: "task_created".to_owned(),
    })
}
