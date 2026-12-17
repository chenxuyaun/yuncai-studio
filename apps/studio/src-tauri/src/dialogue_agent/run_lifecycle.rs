use super::*;

pub(super) fn load_run_task(
    root: &Path,
    run_id: &str,
) -> Result<(DialogueRunRecord, Option<DialogueTask>), String> {
    let rstore: DialogueRunStore = read_json_or(&runs_path(root));
    let run = rstore
        .runs
        .iter()
        .find(|r| r.run_id == run_id)
        .cloned()
        .ok_or_else(|| "运行记录不存在".to_owned())?;
    let task = run.task.clone();
    Ok((run, task))
}

pub(super) fn resume_script_pipeline(
    root: &Path,
    run_id: &str,
    reserved: bool,
) -> Result<(), String> {
    let (run, mut task) = load_run_task(root, run_id)?;
    let Some(mut task) = task.take() else {
        return Err("该运行不是多步骤任务".to_owned());
    };
    if reconcile_task_saved(root, run_id)?.is_some() {
        return Ok(());
    }
    if matches!(
        task.status.as_str(),
        "verified" | "saved" | "awaiting_confirmation"
    ) {
        return Ok(());
    }
    let _owned_executor = if reserved {
        None
    } else {
        match TaskExecutorGuard::begin(run_id) {
            Some(guard) => Some(guard),
            // 已有执行者：续跑请求是重复的，直接忽略（不改步骤时间）
            None => return Ok(()),
        }
    };
    set_task_cancel(run_id, false);
    task.status = "running".to_owned();
    let started = std::time::Instant::now();
    let pid_for_ctx = task.project_id.clone();
    let wk_for_ctx = task.work_key.clone();
    let ctx = TaskCtx {
        root,
        thread_id: &run.thread_id,
        run_id,
        msg_id: &run.message_id,
        project_id: &pid_for_ctx,
        work_key: &wk_for_ctx,
        model: &run.trace.model,
        bot_id: run.bot_id.as_deref(),
        handoff_parent_run_id: run.handoff_parent_run_id.clone(),
        handoff_depth: run.handoff_depth,
        provider_id: None,
        stream: None,
        started,
    };
    let outcome = if task.kind == "novel_chapter_review" {
        execute_novel_pipeline(&ctx, task)
    } else {
        execute_script_pipeline(&ctx, task)
    };
    ctx.persist(
        &outcome.task,
        &outcome.reply,
        &outcome.status,
        &outcome.next,
        outcome.error.clone(),
        outcome.ticket.as_ref(),
        &outcome.checkpoints,
    )?;
    Ok(())
}

pub(super) fn ensure_task_archived(root: &Path, project_id: &str, work_key: &str) -> bool {
    crate::design_db::set_work_link(root, work_key, Some(project_id), "video-project").is_ok()
}

/// 写入已经发生但运行状态没来得及保存时：以真实存储为准补齐账本。
/// 返回 true 表示已补齐（或本来就已完成），调用方不应再推进步骤。
/// 历史数据里同一票据 id 可能因并发写入留下“pending + consumed”两条；
/// 对账/恢复要优先使用已经消费的那一条，避免把已写入当成未确认。
pub(super) fn task_ticket<'a>(
    rstore: &'a DialogueRunStore,
    ticket_id: &str,
) -> Option<&'a DialogueApprovalTicket> {
    rstore
        .tickets
        .iter()
        .filter(|t| t.ticket_id == ticket_id)
        .max_by_key(|t| t.status == "consumed")
}

pub(super) fn reconcile_task_saved(
    root: &Path,
    run_id: &str,
) -> Result<Option<DialogueRunRecord>, String> {
    let (run, task) = load_run_task(root, run_id)?;
    let Some(task) = task else {
        return Ok(None);
    };
    if task.kind == "novel_chapter_review" {
        // 章节修订稿直接写在版本记录里；核验看目标章节是否已有同一 revision id 且内容一致。
        if matches!(task.status.as_str(), "verified" | "saved") {
            return Ok(Some(run));
        }
        let rstore: DialogueRunStore = read_json_or(&runs_path(root));
        let ticket = task
            .ticket_id
            .as_deref()
            .and_then(|tid| task_ticket(&rstore, tid));
        let Some(ticket) = ticket else {
            return Ok(None);
        };
        if ticket.status != "consumed" {
            return Ok(None);
        }
        let expected = task
            .preview
            .as_ref()
            .and_then(|p| p.get("after"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let label = task
            .preview
            .as_ref()
            .and_then(|p| p.get("changes").and_then(|c| c.as_array()))
            .map(|c| format!("对话审校修订稿（{} 处）", c.len()))
            .unwrap_or_else(|| "对话审校修订稿".to_owned());
        let books = novel_list(root);
        let found = books
            .get("books")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|v| serde_json::from_value::<NovelBook>(v.clone()).ok())
                    .find(|b| b.id == task.book_id)
                    .and_then(|b| {
                        b.chapters
                            .iter()
                            .find(|c| c.id == task.chapter_id)
                            .and_then(|c| {
                                c.revisions
                                    .iter()
                                    .find(|r| r.id == task.result_work_id)
                                    .map(|r| (b.clone(), c.clone(), r.clone()))
                            })
                    })
            });
        let Some((book, chapter, rev)) = found else {
            return Ok(None);
        };
        if rev.content != expected {
            return Ok(None);
        }
        let version = short_content_hash(&[&rev.content]);
        let now = now_secs();
        let artifact = DialogueArtifactRef {
            id: rev.id.clone(),
            work_key: format!("novel:{}", book.id),
            medium: "novel".to_owned(),
            title: format!("《{}》{} · {}", book.title, chapter.title, label),
            project_id: Some(task.project_id.clone()),
            target_page: "novel".to_owned(),
            version_token: version.clone(),
            file_path: None,
            saved: true,
            reopenable: true,
            adopted: false,
        };
        {
            let _guard = store_mutex().lock();
            let rpath = runs_path(root);
            let _file = crate::store_lock::FileLock::acquire(&rpath)?;
            let mut store: DialogueRunStore = read_json_or(&rpath);
            if let Some(pos) = store.runs.iter().position(|r| r.run_id == run_id) {
                store.runs[pos].status = "artifact_verified".to_owned();
                store.runs[pos].updated_at = now;
                store.runs[pos].artifacts.push(artifact);
                store.runs[pos].next_actions = vec!["打开作品".to_owned()];
                if let Some(ref mut t) = store.runs[pos].task {
                    t.status = "verified".to_owned();
                    t.saved_version = Some(version);
                    t.updated_at = now;
                    for id in ["await_confirmation", "save", "verify"] {
                        if let Some(i) = t.steps.iter().position(|s| s.id == id) {
                            t.steps[i].status = "completed".to_owned();
                            t.steps[i].finished_at = Some(now);
                        }
                    }
                }
            }
            write_json_atomic(&rpath, &store)?;
        }
        let msg = format!(
            "✅ 已从存储核对到章节修订稿《{}》（上次写入后未及时记账，已补齐状态）。",
            chapter.title
        );
        let _ = update_task_message(
            root,
            &run.thread_id,
            &run.message_id,
            run_id,
            &msg,
            "artifact_verified",
            None,
        );
        return load_run_task(root, run_id).map(|(r, _)| Some(r));
    }
    if matches!(task.status.as_str(), "verified" | "saved") {
        // 归档可能在上次保存后失败：只补 link，不重写作品。
        let _ = ensure_task_archived(
            root,
            &task.project_id,
            &format!("video-project:{}", task.result_work_id),
        );
        return Ok(Some(run));
    }
    let rstore: DialogueRunStore = read_json_or(&runs_path(root));
    let ticket = task
        .ticket_id
        .as_deref()
        .and_then(|tid| task_ticket(&rstore, tid));
    let Some(ticket) = ticket else {
        return Ok(None);
    };
    if ticket.status != "consumed" {
        return Ok(None);
    }
    let expected_title = task.result_title.clone();
    let preview = task.preview.clone().unwrap_or(Value::Null);
    let expected_script = preview
        .get("scriptText")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let expected_shots = preview
        .get("shots")
        .and_then(|v| v.get("shots"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let result = video_project_list(root)
        .get("projects")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|v| serde_json::from_value::<VideoProjectRecord>(v.clone()).ok())
                .find(|v| v.id == task.result_work_id)
        });
    let Some(result) = result else {
        return Ok(None);
    };
    if result.title != expected_title
        || result.script_text != expected_script
        || result.shots != expected_shots
    {
        return Ok(None);
    }
    let archived = ensure_task_archived(
        root,
        &task.project_id,
        &format!("video-project:{}", task.result_work_id),
    );
    let version = video_project_version(&result);
    let now = now_secs();
    let artifact = DialogueArtifactRef {
        id: result.id.clone(),
        work_key: format!("video-project:{}", result.id),
        medium: "video-project".to_owned(),
        title: result.title.clone(),
        project_id: Some(task.project_id.clone()),
        target_page: "video".to_owned(),
        version_token: version.clone(),
        file_path: None,
        saved: true,
        reopenable: true,
        adopted: false,
    };
    {
        let _guard = store_mutex().lock();
        let rpath = runs_path(root);
        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
        let mut store: DialogueRunStore = read_json_or(&rpath);
        if let Some(pos) = store.runs.iter().position(|r| r.run_id == run_id) {
            store.runs[pos].status = "artifact_verified".to_owned();
            store.runs[pos].updated_at = now;
            store.runs[pos].artifacts.push(artifact.clone());
            store.runs[pos].next_actions = vec!["打开作品".to_owned()];
            if let Some(ref mut t) = store.runs[pos].task {
                t.status = "verified".to_owned();
                t.saved_version = Some(version.clone());
                t.updated_at = now;
                for id in ["await_confirmation", "save", "verify"] {
                    if let Some(i) = t.steps.iter().position(|s| s.id == id) {
                        t.steps[i].status = "completed".to_owned();
                        t.steps[i].finished_at = Some(now);
                    }
                }
            }
        }
        write_json_atomic(&rpath, &store)?;
    }
    let msg = if archived {
        format!(
            "✅ 已从存储核对到新工程《{}》（上次写入后未及时记账，已补齐状态）。",
            result.title
        )
    } else {
        format!(
            "✅ 新工程《{}》已写入并核验，但归档到项目失败；再次点「继续任务」会补上关联。",
            result.title
        )
    };
    let _ = update_task_message(
        root,
        &run.thread_id,
        &run.message_id,
        run_id,
        &msg,
        "artifact_verified",
        None,
    );
    load_run_task(root, run_id).map(|(r, _)| Some(r))
}

/// 从任务卡继续：已完成步骤不重跑；待确认时只返回同一份预览，不重新生成。
pub fn dialogue_task_resume(root: &Path, run_id: &str) -> Result<Value, String> {
    if task_executor_alive(run_id) {
        let (run, _task) = load_run_task(root, run_id)?;
        return Ok(json!({
            "resumed": false,
            "alreadyRunning": true,
            "task": task_view_record(run.clone()).task,
            "run": run,
        }));
    }
    if let Some(healed) = reconcile_task_saved(root, run_id)? {
        return Ok(json!({
            "resumed": false,
            "reconciled": true,
            "task": healed.task,
            "run": healed,
        }));
    }
    let (run, task) = load_run_task(root, run_id)?;
    let Some(task) = task else {
        return Err("该运行不是多步骤任务".to_owned());
    };
    if task.status == "awaiting_confirmation" {
        let ticket = task.ticket_id.as_deref().and_then(|tid| {
            let rstore: DialogueRunStore = read_json_or(&runs_path(root));
            rstore.tickets.into_iter().find(|t| t.ticket_id == tid)
        });
        return Ok(json!({
            "resumed": false,
            "preview": task.preview,
            "ticket": ticket,
            "task": task,
            "run": run,
        }));
    }
    if matches!(task.status.as_str(), "verified" | "saved") {
        return Ok(json!({ "resumed": false, "task": task, "run": run }));
    }
    let Some(reserved) = TaskExecutorGuard::begin(run_id) else {
        return Ok(json!({
            "resumed": false,
            "alreadyRunning": true,
            "task": task_view_record(run.clone()).task,
            "run": run,
        }));
    };
    let root_buf = root.to_path_buf();
    let rid = run_id.to_owned();
    std::thread::spawn(move || {
        let _reserved = reserved;
        let _ = resume_script_pipeline(&root_buf, &rid, true);
    });
    Ok(json!({ "resumed": true, "task": task, "run": run }))
}

/// 停止任务：不再推进步骤；待确认票据一并作废，保证不写入任何作品。
pub fn dialogue_task_cancel(root: &Path, run_id: &str) -> Result<Value, String> {
    let _guard = store_mutex().lock();
    let rpath = runs_path(root);
    let _file = crate::store_lock::FileLock::acquire(&rpath)?;
    let mut rstore: DialogueRunStore = read_json_or(&rpath);
    let idx = rstore
        .runs
        .iter()
        .position(|r| r.run_id == run_id)
        .ok_or_else(|| "运行记录不存在".to_owned())?;
    if matches!(
        rstore.runs[idx].status.as_str(),
        "artifact_verified" | "adopted"
    ) {
        return Err("任务已保存并核验，不能把已落盘的作品标记为已撤回".to_owned());
    }
    set_task_cancel(run_id, true);
    let now = now_secs();
    let ticket_id = rstore.runs[idx]
        .task
        .as_ref()
        .and_then(|t| t.ticket_id.clone())
        .or_else(|| rstore.runs[idx].approval_ticket_id.clone());
    if let Some(tid) = ticket_id {
        if let Some(ticket) = rstore.tickets.iter_mut().find(|t| t.ticket_id == tid) {
            if ticket.status == "pending" {
                ticket.status = "denied".to_owned();
                ticket.resolved_at = Some(now);
            }
        }
    }
    if let Some(ref mut task) = rstore.runs[idx].task {
        task.status = "cancelled".to_owned();
        task.updated_at = now;
        for step in task.steps.iter_mut() {
            if step.status == "running" || step.status == "waiting" {
                step.status = "skipped".to_owned();
                step.finished_at = Some(now);
            }
        }
    }
    rstore.runs[idx].status = "cancelled".to_owned();
    rstore.runs[idx].updated_at = now;
    rstore.runs[idx].next_actions = vec!["重新规划".to_owned()];
    let snap = rstore.runs[idx].clone();
    write_json_atomic(&rpath, &rstore)?;
    drop(_file);
    drop(_guard);
    if let Some(tid) = snap.thread_id.clone().into() {
        let _ = update_task_message(
            root,
            &tid,
            &snap.message_id,
            &snap.run_id,
            "已停止任务：未写入任何作品，已完成的步骤保留。",
            "cancelled",
            None,
        );
    }
    Ok(json!({ "cancelled": true, "run": snap }))
}

/// 单次审批写入成功、但运行状态没来得及记账时，按工具和参数从领域存储找回同一结果。
/// 只在票据已消费时调用；找不到就返回 None，保持原来的“不可重复消费”错误。
pub(super) fn recover_consumed_single_approval(
    root: &Path,
    ticket: &DialogueApprovalTicket,
) -> Option<(String, DialogueArtifactRef, String)> {
    let s = |key: &str| {
        ticket
            .args_payload
            .get(key)
            .and_then(|v| v.as_str())
            .unwrap_or("")
    };
    match ticket.tool_name.as_str() {
        "create_character_card" => {
            let id = s("characterId");
            let name = s("name");
            let card = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == id)
                })?;
            if card.name != name {
                return None;
            }
            let work_key = format!("character:{id}");
            let _ = crate::design_db::set_work_link(
                root,
                &work_key,
                Some(&ticket.project_id),
                "character",
            );
            let artifact = DialogueArtifactRef {
                id: card.id.clone(),
                work_key,
                medium: "character".to_owned(),
                title: format!("角色卡《{}》", card.name),
                project_id: Some(ticket.project_id.clone()),
                target_page: "character".to_owned(),
                version_token: short_content_hash(&[&card.name, &card.role, &card.personality]),
                file_path: None,
                saved: true,
                reopenable: true,
                adopted: false,
            };
            Some((
                "artifact_verified".to_owned(),
                artifact,
                format!(
                    "已从角色存储核对到《{}》（上次写入后未及时记账，已补齐）。",
                    card.name
                ),
            ))
        }
        "create_comic_from_novel" | "create_comic_from_character" => {
            let comic_id = s("comicId");
            let comic = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|v| serde_json::from_value::<ComicProject>(v.clone()).ok())
                        .find(|c| c.id == comic_id)
                })?;
            let work_key = format!("comic:{comic_id}");
            let _ =
                crate::design_db::set_work_link(root, &work_key, Some(&ticket.project_id), "comic");
            let artifact = DialogueArtifactRef {
                id: comic.id.clone(),
                work_key,
                medium: "comic".to_owned(),
                title: comic.title.clone(),
                project_id: Some(ticket.project_id.clone()),
                target_page: "comic".to_owned(),
                version_token: format!("v-{}", comic.updated_at),
                file_path: None,
                saved: true,
                reopenable: true,
                adopted: false,
            };
            Some((
                "artifact_verified".to_owned(),
                artifact,
                format!(
                    "已从漫画存储核对到《{}》（上次写入后未及时记账，已补齐）。",
                    comic.title
                ),
            ))
        }
        "confirm_project_memory" => {
            let content = s("content");
            let mem = dialogue_memory_list(root, Some(&ticket.project_id))
                .ok()?
                .get("memories")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .find(|m| m.get("content").and_then(|v| v.as_str()) == Some(content))
                        .cloned()
                })?;
            let memory_id = mem
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            if memory_id.is_empty() {
                return None;
            }
            let artifact = DialogueArtifactRef {
                id: memory_id.clone(),
                work_key: format!("memory:{memory_id}"),
                medium: "memory".to_owned(),
                title: format!("项目记忆：{}", content.chars().take(40).collect::<String>()),
                project_id: Some(ticket.project_id.clone()),
                target_page: "dialogue".to_owned(),
                version_token: short_content_hash(&[content]),
                file_path: None,
                saved: true,
                reopenable: false,
                adopted: false,
            };
            Some((
                "artifact_saved".to_owned(),
                artifact,
                "已从项目记忆核对到这条内容（上次写入后未及时记账，已补齐）。".to_owned(),
            ))
        }
        "forget_project_memory" => {
            let memory_id = s("memoryId");
            let still = dialogue_memory_list(root, Some(&ticket.project_id))
                .ok()?
                .get("memories")
                .and_then(|v| v.as_array())
                .map(|a| {
                    a.iter()
                        .any(|m| m.get("id").and_then(|v| v.as_str()) == Some(memory_id))
                })
                .unwrap_or(false);
            if still {
                return None;
            }
            let artifact = DialogueArtifactRef {
                id: memory_id.to_owned(),
                work_key: format!("memory:{memory_id}"),
                medium: "memory".to_owned(),
                title: format!("已删除项目记忆 {memory_id}"),
                project_id: Some(ticket.project_id.clone()),
                target_page: "dialogue".to_owned(),
                version_token: short_content_hash(&[memory_id]),
                file_path: None,
                saved: true,
                reopenable: false,
                adopted: false,
            };
            Some((
                "artifact_saved".to_owned(),
                artifact,
                format!("已核对项目记忆 {memory_id} 不存在，删除已生效（已补齐状态）。"),
            ))
        }
        _ => None,
    }
}

pub fn dialogue_resolve_approval(
    root: &Path,
    ticket_id: &str,
    approved: bool,
) -> Result<Value, String> {
    dialogue_resolve_approval_with_app(None, root, ticket_id, approved)
}

pub(crate) fn dialogue_resolve_approval_with_app(
    app: Option<&crate::AppState>,
    root: &Path,
    ticket_id: &str,
    approved: bool,
) -> Result<Value, String> {
    {
        let rstore: DialogueRunStore = read_json_or(&runs_path(root));
        if let Some(ticket) = rstore.tickets.iter().find(|t| t.ticket_id == ticket_id) {
            if ticket.status == "consumed" {
                if let Some((status, artifact, message)) =
                    recover_consumed_single_approval(root, ticket)
                {
                    let now = now_secs();
                    let run_id = ticket.run_id.clone();
                    let thread_id = ticket.thread_id.clone();
                    let mut msg_id = String::new();
                    {
                        let _guard = store_mutex().lock();
                        let rpath = runs_path(root);
                        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
                        let mut store: DialogueRunStore = read_json_or(&rpath);
                        if let Some(run) = store.runs.iter_mut().find(|r| r.run_id == run_id) {
                            msg_id = run.message_id.clone();
                            run.status = status.clone();
                            run.updated_at = now;
                            run.artifacts = vec![artifact.clone()];
                            run.next_actions = vec!["打开作品".to_owned()];
                            run.checkpoints
                                .push("single_approval_reconciled".to_owned());
                            run.audit_log.push(DialogueAuditEntry {
                                timestamp: now,
                                action: "single_approval_reconciled".to_owned(),
                                allowed: true,
                                reason: format!("票据已消费，从领域存储找回 {}", artifact.work_key),
                                project_id: Some(ticket.project_id.clone()),
                                work_key: Some(artifact.work_key.clone()),
                            });
                        }
                        write_json_atomic(&rpath, &store)?;
                    }
                    if !msg_id.is_empty() {
                        let _ = update_task_message(
                            root, &thread_id, &msg_id, &run_id, &message, &status, None,
                        );
                    }
                    return Ok(json!({
                        "reconciled": true,
                        "runId": run_id,
                        "status": status,
                        "artifact": artifact,
                    }));
                }
            }
        }
    }

    let ticket_snapshot = {
        let _guard = store_mutex().lock();
        let rpath = runs_path(root);
        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
        let mut rstore: DialogueRunStore = read_json_or(&rpath);
        let idx = rstore
            .tickets
            .iter()
            .position(|t| t.ticket_id == ticket_id)
            .ok_or_else(|| "审批单不存在".to_owned())?;

        let now = now_secs();
        if rstore.tickets[idx].status != "pending" {
            return Err(format!(
                "TICKET_CONSUMED::审批单状态为 {}，不可重复消费",
                rstore.tickets[idx].status
            ));
        }
        if now > rstore.tickets[idx].expires_at {
            rstore.tickets[idx].status = "expired".to_owned();
            write_json_atomic(&rpath, &rstore)?;
            return Err("审批单已过期，请重新发起请求".to_owned());
        }

        if !approved {
            rstore.tickets[idx].status = "denied".to_owned();
            rstore.tickets[idx].resolved_at = Some(now);
            let run_id = rstore.tickets[idx].run_id.clone();
            let thread_id = rstore.tickets[idx].thread_id.clone();
            let msg_id = rstore
                .runs
                .iter()
                .find(|r| r.run_id == run_id)
                .map(|r| r.message_id.clone())
                .unwrap_or_default();
            if let Some(run) = rstore.runs.iter_mut().find(|r| r.run_id == run_id) {
                run.status = "cancelled".to_owned();
                run.trace.approval_decision = Some("denied".to_owned());
                run.updated_at = now;
                run.audit_log.push(DialogueAuditEntry {
                    timestamp: now,
                    action: "approval_denied".to_owned(),
                    allowed: false,
                    reason: "用户拒绝执行写操作".to_owned(),
                    project_id: run.project_id.clone(),
                    work_key: run.work_key.clone(),
                });
            }
            let ticket_val = serde_json::to_value(&rstore.tickets[idx]).ok();
            write_json_atomic(&rpath, &rstore)?;
            drop(_file);
            drop(_guard);

            // 同步更新对话消息状态（零副作用）
            let dlg_path = saios_store::dialogue_path(root);
            let _g2 = store_mutex().lock();
            let _f2 = crate::store_lock::FileLock::acquire(&dlg_path)?;
            let mut dstore: DialogueStore = read_json_or(&dlg_path);
            if let Some(th) = dstore.threads.iter_mut().find(|t| t.id == thread_id) {
                if let Some(m) = th.messages.iter_mut().find(|m| m.id == msg_id) {
                    m.delivery_status = Some("cancelled".to_owned());
                    m.pending_approval = ticket_val;
                    m.content
                        .push_str("\n\n[已拒绝] 未执行任何写入或任务提交。");
                }
            }
            write_json_atomic(&dlg_path, &dstore)?;
            return Ok(json!({ "approved": false, "threads": dstore.threads }));
        }

        // 批准：校验 argsDigest 并原子标记为 consumed（单次消费）
        let recomputed_digest = canonical_digest(&rstore.tickets[idx].args_payload);
        if recomputed_digest != rstore.tickets[idx].args_digest {
            return Err("审批参数摘要校验失败，已拦截执行".to_owned());
        }
        rstore.tickets[idx].status = "consumed".to_owned();
        rstore.tickets[idx].resolved_at = Some(now);
        rstore.tickets[idx].consumed_at = Some(now);
        let snap = rstore.tickets[idx].clone();
        write_json_atomic(&rpath, &rstore)?;
        snap
    };

    // 执行写操作 + 可重开核验
    let exec_res = execute_write_tool(app, root, &ticket_snapshot);
    let now = now_secs();

    // 验收钩子（仅 debug）：模拟「作品已写入、运行状态还没保存」时进程中断。
    #[cfg(debug_assertions)]
    if matches!(exec_res, Ok(ref outcome) if outcome.delivery_status == "artifact_verified")
        && std::env::var("YC_TEST_FAIL_AFTER_WRITE").as_deref() == Ok("1")
    {
        return Err("TEST_ONLY_AFTER_WRITE_CRASH".to_owned());
    }

    let (new_status, summary_msg, artifact_opt, ext_job_opt, err_opt) = match exec_res {
        Ok(outcome) => (
            outcome.delivery_status,
            outcome.message,
            Some(outcome.artifact),
            outcome.external_job_id,
            None,
        ),
        Err(err) => (
            "failed".to_owned(),
            format!("执行失败：{err}"),
            None,
            None,
            Some(err),
        ),
    };

    let (thread_id, msg_id, updated_run) = {
        let _guard = store_mutex().lock();
        let rpath = runs_path(root);
        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
        let mut rstore: DialogueRunStore = read_json_or(&rpath);
        let mut out_tid = ticket_snapshot.thread_id.clone();
        let mut out_mid = String::new();
        let mut out_run = None;
        if let Some(run) = rstore
            .runs
            .iter_mut()
            .find(|r| r.run_id == ticket_snapshot.run_id)
        {
            out_tid = run.thread_id.clone();
            out_mid = run.message_id.clone();
            run.status = new_status.clone();
            run.trace.approval_decision = Some("approved".to_owned());
            run.error = err_opt.clone();
            run.updated_at = now;
            if let Some(ref ext_id) = ext_job_opt {
                run.external_job_id = Some(ext_id.clone());
            }
            if let Some(ref mut p) = run.plan {
                for st in p.steps.iter_mut() {
                    if err_opt.is_some() {
                        if st.status == "awaiting_approval" || st.status == "pending" {
                            st.status = "failed".to_owned();
                        }
                    } else if new_status == "task_created" {
                        if st.tool_name == ticket_snapshot.tool_name
                            || st.status == "awaiting_approval"
                        {
                            st.status = "running".to_owned();
                            st.detail = "已提交异步任务账本".to_owned();
                        }
                    } else {
                        st.status = "completed".to_owned();
                    }
                }
            }
            if let Some(ref art) = artifact_opt {
                run.artifacts.push(art.clone());
                run.trace.artifact_ids.push(art.work_key.clone());
                run.checkpoints.push(new_status.clone());
            }
            if let Some(ref mut task) = run.task {
                if new_status == "artifact_verified" {
                    task.status = "verified".to_owned();
                    task.ticket_id = Some(ticket_snapshot.ticket_id.clone());
                    if let Some(art) = artifact_opt.as_ref() {
                        task.saved_version = Some(art.version_token.clone());
                        task.result_work_id = art.id.clone();
                    }
                    let now2 = now_secs();
                    for id in ["await_confirmation", "save", "verify"] {
                        if let Some(idx) = task.steps.iter().position(|s| s.id == id) {
                            task.steps[idx].status = "completed".to_owned();
                            task.steps[idx].finished_at = Some(now2);
                            if id == "save" {
                                task.steps[idx].detail = Some("已写入并归档".to_owned());
                            }
                            if id == "verify" {
                                task.steps[idx].detail = Some("已从存储重读核验".to_owned());
                            }
                        }
                    }
                    task.updated_at = now2;
                } else if new_status == "failed" {
                    task.status = "failed".to_owned();
                    task.updated_at = now_secs();
                }
            }
            out_run = Some(run.clone());
        }
        write_json_atomic(&rpath, &rstore)?;
        (out_tid, out_mid, out_run)
    };

    let threads = {
        let dlg_path = saios_store::dialogue_path(root);
        let _guard = store_mutex().lock();
        let _file = crate::store_lock::FileLock::acquire(&dlg_path)?;
        let mut dstore: DialogueStore = read_json_or(&dlg_path);
        if let Some(th) = dstore.threads.iter_mut().find(|t| t.id == thread_id) {
            if let Some(m) = th.messages.iter_mut().find(|m| m.id == msg_id) {
                m.delivery_status = Some(new_status.clone());
                m.pending_approval = serde_json::to_value(&ticket_snapshot).ok();
                if let Some(ref art) = artifact_opt {
                    if let Ok(v) = serde_json::to_value(art) {
                        m.artifacts.push(v);
                    }
                }
                // 内部状态 token 不写进给用户看的正文：状态由固定标签展示，
                // 正文这里只补一句人话结果（成功/失败一眼能分）。
                let appended = match new_status.as_str() {
                    "artifact_verified" | "artifact_saved" => format!("✅ {summary_msg}"),
                    "failed" => format!("❌ {summary_msg}"),
                    _ => summary_msg.clone(),
                };
                m.content.push_str(&format!("\n\n{appended}"));
            }
        }
        write_json_atomic(&dlg_path, &dstore)?;
        dstore.threads
    };

    if let Some(err) = err_opt {
        return Err(err);
    }

    Ok(json!({
        "approved": true,
        "run": updated_run,
        "artifact": artifact_opt,
        "threads": threads,
    }))
}

pub fn dialogue_cancel_run(root: &Path, run_id: &str) -> Result<Value, String> {
    dialogue_cancel_run_with_app(None, root, run_id)
}

pub(crate) fn dialogue_cancel_run_with_app(
    app: Option<&crate::AppState>,
    root: &Path,
    run_id: &str,
) -> Result<Value, String> {
    let ext_job_to_cancel: Option<String>;
    let updated = {
        let _guard = store_mutex().lock();
        let rpath = runs_path(root);
        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
        let mut rstore: DialogueRunStore = read_json_or(&rpath);
        let run = rstore
            .runs
            .iter_mut()
            .find(|r| r.run_id == run_id)
            .ok_or_else(|| "运行记录不存在".to_owned())?;

        let now = now_secs();
        if matches!(
            run.status.as_str(),
            "adopted" | "artifact_verified" | "cancelled" | "rejected" | "failed"
        ) {
            return Err(format!("当前状态为 {}，已落定不可再取消", run.status));
        }
        ext_job_to_cancel = run.external_job_id.clone();
        if run.external_job_id.is_some() || run.harness_run_dir.is_some() {
            run.status = "cancel_requested".to_owned();
            run.next_actions = vec!["对账外部任务状态".to_owned()];
            run.error =
                Some("已请求取消，等待队列/外部任务状态对账，禁止自动重复提交。".to_owned());
        } else {
            run.status = "cancelled".to_owned();
            run.next_actions = vec!["重新规划".to_owned()];
        }
        run.updated_at = now;
        let snap = run.clone();
        write_json_atomic(&rpath, &rstore)?;
        snap
    };

    if let (Some(app_state), Some(job_id)) = (app, ext_job_to_cancel) {
        if let Err(reason) = crate::cancel_job_of(app_state, &job_id) {
            let _guard = store_mutex().lock();
            let rpath = runs_path(root);
            let _file = crate::store_lock::FileLock::acquire(&rpath)?;
            let mut rstore: DialogueRunStore = read_json_or(&rpath);
            if let Some(r) = rstore.runs.iter_mut().find(|r| r.run_id == updated.run_id) {
                r.status = "cancel_requested".to_owned();
                r.error = Some(format!(
                    "已请求取消，但任务当前无法立即中止（{reason}），请等待对账确认。"
                ));
                r.updated_at = now_secs();
                let snap = r.clone();
                write_json_atomic(&rpath, &rstore)?;
                return Ok(json!({ "run": snap }));
            }
        }
        return dialogue_reconcile_runs_with_app(Some(app_state), root, Some(&updated.thread_id))
            .map(|mut val| {
                if let Some(runs) = val.get("runs").and_then(|v| v.as_array()) {
                    if let Some(found) = runs.iter().find(|r| r["runId"] == updated.run_id) {
                        return json!({ "run": found });
                    }
                }
                val.as_object_mut()
                    .map(|m| m.insert("run".to_owned(), json!(updated)));
                val
            });
    }
    Ok(json!({ "run": updated }))
}

pub fn dialogue_reconcile_runs(root: &Path, thread_id: Option<&str>) -> Result<Value, String> {
    dialogue_reconcile_runs_with_app(None, root, thread_id)
}

pub(crate) fn dialogue_reconcile_runs_with_app(
    app: Option<&crate::AppState>,
    root: &Path,
    thread_id: Option<&str>,
) -> Result<Value, String> {
    // 若 AppState 在线，先通过 query_jobs_of 消费 Worker 事件，获取最新落定态
    let mut live_job_map: std::collections::HashMap<String, crate::JobView> =
        std::collections::HashMap::new();
    if let Some(app_state) = app {
        let pre_store: DialogueRunStore = read_json_or(&runs_path(root));
        let ids: Vec<String> = pre_store
            .runs
            .iter()
            .filter(|r| thread_id.map(|tid| r.thread_id == tid).unwrap_or(true))
            .filter_map(|r| r.external_job_id.clone())
            .collect();
        if !ids.is_empty() {
            if let Ok(results) = crate::query_jobs_of(app_state, ids) {
                for item in results {
                    if item.found {
                        if let Some(job) = item.job {
                            live_job_map.insert(item.id, job);
                        }
                    }
                }
            }
        }
    }

    let kernel_runs = design_db::list_kernel_runs(root).unwrap_or_default();
    let disk_job_store = JobStore::open(root.join("jobs-ledger.json"));
    let now = now_secs();
    let mut msg_updates: Vec<(String, String, String, Option<DialogueArtifactRef>, String)> =
        Vec::new();

    let filtered: Vec<DialogueRunRecord> = {
        let _guard = store_mutex().lock();
        let rpath = runs_path(root);
        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
        let mut rstore: DialogueRunStore = read_json_or(&rpath);

        for run in rstore.runs.iter_mut() {
            if let Some(tid) = thread_id {
                if run.thread_id != tid {
                    continue;
                }
            }
            if run.status == "running"
                || run.status == "reconcile_pending"
                || run.status == "task_created"
                || run.status == "cancel_requested"
            {
                if let Some(ref ext_id) = run.external_job_id {
                    let matched_job = live_job_map
                        .get(ext_id)
                        .or_else(|| disk_job_store.get(ext_id));
                    if let Some(job) = matched_job {
                        match job.status.as_str() {
                            "完成" => {
                                let valid_file = job
                                    .result_path
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|p| !p.is_empty())
                                    .filter(|p| Path::new(p).is_file());
                                if let Some(fpath) = valid_file {
                                    run.status = "artifact_saved".to_owned();
                                    run.error = None;
                                    run.checkpoints.push("artifact_saved".to_owned());
                                    if let Some(art) = run.artifacts.first_mut() {
                                        art.saved = true;
                                        art.reopenable = true;
                                        art.file_path = Some(fpath.to_owned());
                                        art.title = format!(
                                            "{} (已生成 {})",
                                            art.title,
                                            Path::new(fpath)
                                                .file_name()
                                                .and_then(|n| n.to_str())
                                                .unwrap_or("成品")
                                        );
                                    }
                                    if let Some(ref mut p) = run.plan {
                                        for st in p.steps.iter_mut() {
                                            st.status = "completed".to_owned();
                                        }
                                    }
                                    msg_updates.push((
                                        run.thread_id.clone(),
                                        run.message_id.clone(),
                                        "artifact_saved".to_owned(),
                                        run.artifacts.first().cloned(),
                                        format!("生图任务 {ext_id} 已完成并核实结果文件存在：{fpath}（已保存至本地资产；尚未自动导入设计工程图层）。"),
                                    ));
                                } else {
                                    run.status = "failed".to_owned();
                                    run.error = Some(
                                        "任务报告完成，但结果文件不存在或已被移除，无法交付。"
                                            .to_owned(),
                                    );
                                    msg_updates.push((
                                        run.thread_id.clone(),
                                        run.message_id.clone(),
                                        "failed".to_owned(),
                                        None,
                                        "任务报告完成，但结果文件不存在或已被移除，无法交付。"
                                            .to_owned(),
                                    ));
                                }
                            }
                            "失败" => {
                                run.status = "failed".to_owned();
                                run.error = job
                                    .message
                                    .clone()
                                    .or_else(|| Some("生图 Worker 执行失败".to_owned()));
                                msg_updates.push((
                                    run.thread_id.clone(),
                                    run.message_id.clone(),
                                    "failed".to_owned(),
                                    None,
                                    format!(
                                        "任务执行失败：{}",
                                        run.error.as_deref().unwrap_or("未知错误")
                                    ),
                                ));
                            }
                            "已取消" => {
                                run.status = "cancelled".to_owned();
                                run.error = None;
                                msg_updates.push((
                                    run.thread_id.clone(),
                                    run.message_id.clone(),
                                    "cancelled".to_owned(),
                                    None,
                                    "任务已取消。".to_owned(),
                                ));
                            }
                            _ => {
                                run.status = "reconcile_pending".to_owned();
                            }
                        }
                    } else if let Some(kr) = kernel_runs.iter().find(|k| &k.id == ext_id) {
                        run.status = match kr.status.as_str() {
                            "done" | "completed" => "artifact_saved".to_owned(),
                            "failed" => "failed".to_owned(),
                            _ => "reconcile_pending".to_owned(),
                        };
                    } else {
                        run.status = "reconcile_pending".to_owned();
                        run.error = Some(
                            "主任务账本中查无此任务，状态未知，请人工核实后再决定是否重新提交。"
                                .to_owned(),
                        );
                    }
                } else if let Some(ref hdir) = run.harness_run_dir {
                    let status_file = PathBuf::from(hdir).join("status.json");
                    if status_file.is_file() {
                        let st_val: Value = read_json_or(&status_file);
                        let st_str = st_val.get("status").and_then(|v| v.as_str()).unwrap_or("");
                        run.status = match st_str {
                            "completed" | "done" | "passed" => "artifact_saved".to_owned(),
                            "failed" | "error" => "failed".to_owned(),
                            "cancelled" => "cancelled".to_owned(),
                            _ => "reconcile_pending".to_owned(),
                        };
                    } else {
                        run.status = "reconcile_pending".to_owned();
                        run.error =
                            Some("未找到 Harness 运行状态文件，请对账后再续跑。".to_owned());
                    }
                } else {
                    run.status = "reconcile_pending".to_owned();
                    run.error = Some("任务在执行中断开，可从最近检查点对账或恢复。".to_owned());
                }
                run.updated_at = now;
            }
        }
        write_json_atomic(&rpath, &rstore)?;
        rstore
            .runs
            .into_iter()
            .filter(|r| thread_id.map(|tid| r.thread_id == tid).unwrap_or(true))
            .collect()
    };

    if !msg_updates.is_empty() {
        let dlg_path = saios_store::dialogue_path(root);
        let _guard = store_mutex().lock();
        let _file = crate::store_lock::FileLock::acquire(&dlg_path)?;
        let mut dstore: DialogueStore = read_json_or(&dlg_path);
        for (tid, mid, status, art_opt, note) in msg_updates {
            if let Some(th) = dstore.threads.iter_mut().find(|t| t.id == tid) {
                if let Some(m) = th.messages.iter_mut().find(|m| m.id == mid) {
                    m.delivery_status = Some(status.clone());
                    if let Some(art) = art_opt {
                        if let Ok(v) = serde_json::to_value(&art) {
                            if m.artifacts.is_empty() {
                                m.artifacts.push(v);
                            } else {
                                m.artifacts[0] = v;
                            }
                        }
                    }
                    if !m.content.contains(&note) {
                        m.content.push_str(&format!("\n\n[{status}] {note}"));
                    }
                }
            }
        }
        write_json_atomic(&dlg_path, &dstore)?;
    }

    Ok(json!({ "runs": filtered }))
}

pub fn dialogue_resume_run(root: &Path, run_id: &str) -> Result<Value, String> {
    let (updated, new_ticket_opt, thread_id, msg_id) = {
        let _guard = store_mutex().lock();
        let rpath = runs_path(root);
        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
        let mut rstore: DialogueRunStore = read_json_or(&rpath);
        let run_idx = rstore
            .runs
            .iter()
            .position(|r| r.run_id == run_id)
            .ok_or_else(|| "运行记录不存在".to_owned())?;

        if rstore.runs[run_idx].status != "reconcile_pending"
            && rstore.runs[run_idx].status != "failed"
            && rstore.runs[run_idx].status != "cancelled"
        {
            return Err(format!(
                "当前状态为 {}，无需恢复",
                rstore.runs[run_idx].status
            ));
        }
        if rstore.runs[run_idx].external_job_id.is_some()
            && rstore.runs[run_idx].status == "reconcile_pending"
        {
            return Err(
                "存在未对账的外部异步任务，请先执行状态对账确认上游结果，禁止重复提交付费任务。"
                    .to_owned(),
            );
        }

        let now = now_secs();
        let old_ticket = rstore.runs[run_idx]
            .approval_ticket_id
            .as_deref()
            .and_then(|tid| rstore.tickets.iter().find(|t| t.ticket_id == tid))
            .cloned();

        // 若存在原写操作票据且已失效/拒绝/过期，基于最新 version_token 重新签发有效审批票据
        let mut reissued_ticket: Option<DialogueApprovalTicket> = None;
        if let Some(ref prev) = old_ticket {
            if prev.status != "pending" || now > prev.expires_at {
                let latest_ver = current_work_version(root, &prev.project_id, &prev.work_key)
                    .unwrap_or_else(|_| prev.base_version.clone());
                let fresh = DialogueApprovalTicket {
                    ticket_id: new_id("apr"),
                    run_id: rstore.runs[run_idx].run_id.clone(),
                    thread_id: rstore.runs[run_idx].thread_id.clone(),
                    tool_name: prev.tool_name.clone(),
                    project_id: prev.project_id.clone(),
                    work_key: prev.work_key.clone(),
                    args_digest: prev.args_digest.clone(),
                    args_payload: prev.args_payload.clone(),
                    target_summary: prev.target_summary.clone(),
                    diff_preview: prev.diff_preview.clone(),
                    base_version: latest_ver,
                    estimated_cost: prev.estimated_cost.clone(),
                    expires_at: now + 1800,
                    created_at: now,
                    status: "pending".to_owned(),
                    resolved_at: None,
                    consumed_at: None,
                };
                reissued_ticket = Some(fresh);
            } else {
                reissued_ticket = Some(prev.clone());
            }
        } else if rstore.runs[run_idx].plan.is_none() {
            return Err(
                "当前运行记录没有可继续的检查点或待执行步骤，请重新发起请求或重新规划。".to_owned(),
            );
        }

        let run = &mut rstore.runs[run_idx];
        let mut last_completed = "无".to_owned();
        let mut next_step = "待执行写入或规划确认".to_owned();
        if let Some(ref mut p) = run.plan {
            for st in p.steps.iter_mut() {
                if st.status == "completed" {
                    last_completed = st.title.clone();
                } else if st.status == "failed" || st.status == "cancelled" {
                    st.status = if reissued_ticket.is_some() {
                        "awaiting_approval".to_owned()
                    } else {
                        "pending".to_owned()
                    };
                    next_step = st.title.clone();
                    break;
                } else if st.status == "pending" || st.status == "awaiting_approval" {
                    next_step = st.title.clone();
                    break;
                }
            }
        }

        if let Some(ref fresh) = reissued_ticket {
            run.approval_ticket_id = Some(fresh.ticket_id.clone());
            run.status = "awaiting_approval".to_owned();
            run.next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
        } else {
            run.status = if run.plan.is_some() {
                "awaiting_approval".to_owned()
            } else {
                "reply_only".to_owned()
            };
            run.next_actions = vec!["查看计划并继续".to_owned()];
        }

        run.checkpoints.push(format!(
            "resumed_from_checkpoint({last_completed}->{next_step})"
        ));
        run.error = None;
        run.audit_log.push(DialogueAuditEntry {
            timestamp: now,
            action: "run_resumed".to_owned(),
            allowed: true,
            reason: format!("从最近检查点恢复（已完成：{last_completed}，下一步：{next_step}）"),
            project_id: run.project_id.clone(),
            work_key: run.work_key.clone(),
        });
        run.updated_at = now;
        let updated_run = run.clone();
        let tid = run.thread_id.clone();
        let mid = run.message_id.clone();

        if let Some(ref fresh) = reissued_ticket {
            if !rstore
                .tickets
                .iter()
                .any(|t| t.ticket_id == fresh.ticket_id)
            {
                rstore.tickets.insert(0, fresh.clone());
                rstore.tickets.truncate(120);
            }
        }
        write_json_atomic(&rpath, &rstore)?;
        (updated_run, reissued_ticket, tid, mid)
    };

    // 同步更新对话消息的审批卡与状态，让前端立即可见可点
    let dlg_path = saios_store::dialogue_path(root);
    let _g2 = store_mutex().lock();
    let _f2 = crate::store_lock::FileLock::acquire(&dlg_path)?;
    let mut dstore: DialogueStore = read_json_or(&dlg_path);
    if let Some(th) = dstore.threads.iter_mut().find(|t| t.id == thread_id) {
        if let Some(m) = th.messages.iter_mut().find(|m| m.id == msg_id) {
            m.delivery_status = Some(updated.status.clone());
            if let Some(ref fresh) = new_ticket_opt {
                m.pending_approval = serde_json::to_value(fresh).ok();
                m.content.push_str("\n\n[已从检查点恢复] 已基于最新作品版本重新生成待确认审批单，请点击「确认执行」或「拒绝」。");
            } else {
                m.content
                    .push_str("\n\n[已从检查点恢复] 可继续审阅计划或补充目标。");
            }
        }
    }
    write_json_atomic(&dlg_path, &dstore)?;
    Ok(json!({ "run": updated, "threads": dstore.threads }))
}

pub fn dialogue_runs_list(root: &Path, thread_id: Option<&str>) -> Value {
    let rstore: DialogueRunStore = read_json_or(&runs_path(root));
    let runs: Vec<DialogueRunRecord> = rstore
        .runs
        .into_iter()
        .filter(|r| thread_id.map(|tid| r.thread_id == tid).unwrap_or(true))
        .collect();
    let viewed: Vec<DialogueRunRecord> = runs.into_iter().map(task_view_record).collect();
    json!({ "runs": viewed })
}

pub fn dialogue_adopt_artifact(
    root: &Path,
    thread_id: &str,
    message_id: &str,
    adopted: bool,
) -> Result<Value, String> {
    let next_status = if adopted { "adopted" } else { "rejected" };
    let (threads, run_id_opt) = {
        let dlg_path = saios_store::dialogue_path(root);
        let _guard = store_mutex().lock();
        let _file = crate::store_lock::FileLock::acquire(&dlg_path)?;
        let mut dstore: DialogueStore = read_json_or(&dlg_path);
        let th = dstore
            .threads
            .iter_mut()
            .find(|t| t.id == thread_id)
            .ok_or_else(|| "对话线程不存在".to_owned())?;
        let msg = th
            .messages
            .iter_mut()
            .find(|m| m.id == message_id)
            .ok_or_else(|| "消息不存在".to_owned())?;
        msg.delivery_status = Some(next_status.to_owned());
        for art in msg.artifacts.iter_mut() {
            art["adopted"] = json!(adopted);
        }
        let rid = msg.run_id.clone();
        write_json_atomic(&dlg_path, &dstore)?;
        (dstore.threads, rid)
    };

    if let Some(rid) = run_id_opt {
        let rpath = runs_path(root);
        let _guard = store_mutex().lock();
        let _file = crate::store_lock::FileLock::acquire(&rpath)?;
        let mut rstore: DialogueRunStore = read_json_or(&rpath);
        if let Some(run) = rstore.runs.iter_mut().find(|r| r.run_id == rid) {
            run.status = next_status.to_owned();
            for art in run.artifacts.iter_mut() {
                art.adopted = adopted;
            }
            run.updated_at = now_secs();
            write_json_atomic(&rpath, &rstore)?;
        }
    }
    Ok(json!({ "threads": threads }))
}
