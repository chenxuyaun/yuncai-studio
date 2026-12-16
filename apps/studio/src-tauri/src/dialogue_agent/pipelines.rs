use super::*;

pub(super) fn task_step(id: &str, title: &str) -> DialogueTaskStep {
    DialogueTaskStep {
        id: id.to_owned(),
        title: title.to_owned(),
        status: "pending".to_owned(),
        started_at: None,
        finished_at: None,
        detail: None,
        output: None,
        error: None,
        attempts: 0,
    }
}

pub(super) fn new_script_task(
    run_id: &str,
    pid: &str,
    wk: &str,
    title: &str,
    script: &str,
    source_hash: &str,
    shot_count: u32,
) -> DialogueTask {
    let now = now_secs();
    let label = shot_count_label(shot_count);
    DialogueTask {
        task_id: format!("task-{}", &sha256_hex(run_id)[..12]),
        kind: "script_to_shots".to_owned(),
        shot_count,
        book_id: String::new(),
        chapter_id: String::new(),
        chapter_title: String::new(),
        chapter_hash: String::new(),
        canon_hash: String::new(),
        check_only: false,
        conflicts: None,
        revision: None,
        novel_revision_id: None,
        project_id: pid.to_owned(),
        work_key: wk.to_owned(),
        source_title: title.to_owned(),
        source_script: script.to_owned(),
        source_hash: source_hash.to_owned(),
        status: "running".to_owned(),
        steps: vec![
            task_step("read_script", "读取现有脚本"),
            task_step("draft_shots", &format!("拆解{label}个镜头")),
            task_step("validate_shots", "校验镜头结构"),
            task_step("check_continuity", "检查镜头衔接"),
            task_step("revise_shots", "修订不连贯处"),
            task_step("recheck", "复检修订结果"),
            task_step("preview", "生成保存预览"),
            task_step("await_confirmation", "等待确认保存"),
            task_step("save", "保存新版本"),
            task_step("verify", "重开核验"),
        ],
        shots: None,
        continuity: None,
        revision_rounds: 0,
        preview: None,
        preview_hash: None,
        result_work_id: format!("vidp-task-{}", &sha256_hex(run_id)[..10]),
        result_title: format!("{title} · {label}镜修订版"),
        ticket_id: None,
        saved_version: None,
        created_at: now,
        updated_at: now,
    }
}

pub(super) fn step_index(task: &DialogueTask, id: &str) -> Option<usize> {
    task.steps.iter().position(|s| s.id == id)
}

pub(super) fn step_done(task: &DialogueTask, id: &str) -> bool {
    step_index(task, id)
        .and_then(|i| task.steps.get(i))
        .map(|s| s.status == "completed" || s.status == "skipped")
        .unwrap_or(false)
}

pub(super) fn set_step(
    task: &mut DialogueTask,
    id: &str,
    status: &str,
    detail: Option<String>,
    output: Option<Value>,
) {
    if let Some(i) = step_index(task, id) {
        let now = now_secs();
        let step = &mut task.steps[i];
        step.status = status.to_owned();
        if status == "running" && step.started_at.is_none() {
            step.started_at = Some(now);
        }
        if matches!(status, "completed" | "failed" | "skipped") {
            step.finished_at = Some(now);
        }
        step.detail = detail;
        if output.is_some() {
            step.output = output;
        }
        task.updated_at = now;
    }
}

pub(super) fn set_step_error(task: &mut DialogueTask, id: &str, err: String) {
    if let Some(i) = step_index(task, id) {
        let now = now_secs();
        task.steps[i].status = "failed".to_owned();
        task.steps[i].finished_at = Some(now);
        task.steps[i].error = Some(err);
        task.updated_at = now;
    }
}

/// 从模型输出里取出 JSON 对象（容忍代码围栏与前后解释）。
pub(super) fn extract_json_value(text: &str) -> Result<Value, String> {
    let trimmed = text.trim();
    let start = trimmed
        .find('{')
        .ok_or_else(|| "模型输出中没有 JSON 对象".to_owned())?;
    let end = trimmed
        .rfind('}')
        .ok_or_else(|| "模型输出 JSON 不完整".to_owned())?;
    if end <= start {
        return Err("模型输出 JSON 不完整".to_owned());
    }
    serde_json::from_str::<Value>(&trimmed[start..=end]).map_err(|e| {
        format!(
            "模型输出非法 JSON：{e}（开头：{}）",
            preview(&trimmed[start..], 120)
        )
    })
}

pub(super) fn normalize_ws(text: &str) -> String {
    text.chars().filter(|c| !c.is_whitespace()).collect()
}

/// 至少有一段连续 6 个字符能在原脚本里找到，才算「有原脚本依据」。
pub(super) fn evidence_grounded(evidence: &str, source_norm: &str) -> bool {
    let ev: Vec<char> = normalize_ws(evidence).chars().collect();
    if ev.len() < 6 {
        return false;
    }
    let mut found = false;
    for window in ev.windows(6) {
        let needle: String = window.iter().collect();
        if source_norm.contains(&needle) {
            found = true;
            break;
        }
    }
    found
}

/// 代码校验分镜结构：数量、顺序、必填字段、脚本依据。
pub(super) fn validate_shot_structure(value: &Value, source: &str, shot_count: u32) -> Vec<String> {
    let source_norm = normalize_ws(source);
    let Some(shots) = value.get("shots").and_then(|v| v.as_array()) else {
        return vec!["模型没有返回 shots 数组".to_owned()];
    };
    let mut problems = Vec::new();
    if shots.len() != shot_count as usize {
        problems.push(format!("镜头数量应为 {shot_count}，实际 {}", shots.len()));
    }
    for (i, shot) in shots.iter().enumerate() {
        let idx = shot.get("index").and_then(|v| v.as_u64()).unwrap_or(0);
        if idx != (i as u64 + 1) {
            problems.push(format!(
                "第 {} 个镜头的 index 应为 {}，实际 {}",
                i + 1,
                i + 1,
                idx
            ));
        }
        for field in ["scene", "time", "action", "shotSize", "scriptEvidence"] {
            let text = shot
                .get(field)
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if text.is_empty() {
                problems.push(format!("第 {} 镜缺少 {}", i + 1, field));
            }
        }
        if let Some(ev) = shot.get("scriptEvidence").and_then(|v| v.as_str()) {
            if !ev.trim().is_empty() && !evidence_grounded(ev, &source_norm) {
                problems.push(format!("第 {} 镜的脚本依据未能在原脚本中找到", i + 1));
            }
        }
    }
    problems
}

pub(super) fn validate_continuity(value: &Value, shot_count: u32) -> Result<Vec<Value>, String> {
    let issues = value
        .get("issues")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for issue in &issues {
        let shot = issue.get("shotIndex").and_then(|v| v.as_u64()).unwrap_or(0);
        if !(1..=shot_count).contains(&(shot as u32)) {
            return Err(format!(
                "检查结果里的 shotIndex 不合法：{shot}（目标 {shot_count} 镜）"
            ));
        }
        for field in ["evidence", "suggestion"] {
            if issue
                .get(field)
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .is_empty()
            {
                return Err(format!("检查结果缺少 {field}"));
            }
        }
    }
    Ok(issues)
}

/// 六镜同时写成视频工作室可识别的 VideoShot 结构（保留分镜字段，附加播放所需字段）。
pub(super) fn enrich_shots_for_video(shots: &mut Value) {
    let Some(arr) = shots.get_mut("shots").and_then(|v| v.as_array_mut()) else {
        return;
    };
    for (i, shot) in arr.iter_mut().enumerate() {
        let Some(obj) = shot.as_object_mut() else {
            continue;
        };
        let scene = obj
            .get("scene")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let action = obj
            .get("action")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let size = obj
            .get("shotSize")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let camera = obj
            .get("camera")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let motion = if camera.contains("推") || camera.contains("zoom") {
            "in"
        } else if camera.contains("拉") {
            "out"
        } else if camera.contains("左") || camera.contains("横") {
            "left"
        } else if camera.contains("右") {
            "right"
        } else {
            "none"
        };
        obj.insert("id".to_owned(), json!(format!("task-shot-{}", i + 1)));
        obj.insert(
            "title".to_owned(),
            json!(if scene.is_empty() {
                format!("镜头 {}", i + 1)
            } else {
                scene
            }),
        );
        obj.insert("shotType".to_owned(), json!(size));
        obj.insert("cameraMotion".to_owned(), json!(motion));
        obj.insert("duration".to_owned(), json!(3.0));
        obj.entry("dialogue".to_owned())
            .or_insert_with(|| json!(""));
        obj.insert("visualPrompt".to_owned(), json!(action));
    }
}

pub(super) fn render_shot_text(task: &DialogueTask, shots: &Value) -> String {
    let mut out = format!(
        "# {}镜修订稿（源：{}）\n\n> 由对话中枢根据原脚本拆解；保存后可在视频工作室继续编辑。\n\n",
        shot_count_label(task.shot_count),
        task.source_title
    );
    if let Some(arr) = shots.get("shots").and_then(|v| v.as_array()) {
        for shot in arr {
            let num = shot.get("index").and_then(|v| v.as_u64()).unwrap_or(0);
            let time = shot.get("time").and_then(|v| v.as_str()).unwrap_or("");
            let scene = shot.get("scene").and_then(|v| v.as_str()).unwrap_or("");
            let action = shot.get("action").and_then(|v| v.as_str()).unwrap_or("");
            let size = shot.get("shotSize").and_then(|v| v.as_str()).unwrap_or("");
            let camera = shot.get("camera").and_then(|v| v.as_str()).unwrap_or("");
            let evidence = shot
                .get("scriptEvidence")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            out.push_str(&format!(
                "## 镜头 {num} · {time} · {scene}\n\n- 动作：{action}\n- 景别：{size}\n- 运镜：{camera}\n- 原脚本依据：{evidence}\n\n"
            ));
        }
    }
    out
}

pub(super) fn blocking_issues(issues: &[Value]) -> Vec<Value> {
    issues
        .iter()
        .filter(|i| i.get("blocking").and_then(|v| v.as_bool()).unwrap_or(true))
        .cloned()
        .collect()
}

pub(super) fn issue_summary(issues: &[Value]) -> String {
    issues
        .iter()
        .map(|i| {
            let shot = i.get("shotIndex").and_then(|v| v.as_u64()).unwrap_or(0);
            let kind = i
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("continuity");
            let suggestion = i.get("suggestion").and_then(|v| v.as_str()).unwrap_or("");
            format!("镜头 {shot}（{kind}）：{suggestion}")
        })
        .collect::<Vec<_>>()
        .join("；")
}

pub(super) fn task_cancel_registry() -> &'static Mutex<std::collections::HashSet<String>> {
    static REG: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

pub(super) fn set_task_cancel(run_id: &str, cancelled: bool) {
    if let Ok(mut set) = task_cancel_registry().lock() {
        if cancelled {
            set.insert(run_id.to_owned());
        } else {
            set.remove(run_id);
        }
    }
}

pub(super) fn task_cancel_requested(run_id: &str) -> bool {
    task_cancel_registry()
        .lock()
        .map(|set| set.contains(run_id))
        .unwrap_or(false)
}

/// 当前进程里正在执行的任务 run。任务只有在这里登记着才算「有执行者」；
/// 进程重启后集合为空，磁盘上仍是 running 的任务就是「已中断」。
pub(super) fn task_executors() -> &'static Mutex<std::collections::HashSet<String>> {
    static REG: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

pub(super) fn task_executor_alive(run_id: &str) -> bool {
    task_executors()
        .lock()
        .map(|set| set.contains(run_id))
        .unwrap_or(false)
}

pub(super) struct TaskExecutorGuard {
    pub(super) run_id: String,
}

impl TaskExecutorGuard {
    pub(super) fn begin(run_id: &str) -> Option<Self> {
        let mut set = task_executors().lock().ok()?;
        if set.insert(run_id.to_owned()) {
            Some(Self {
                run_id: run_id.to_owned(),
            })
        } else {
            None
        }
    }
}

impl Drop for TaskExecutorGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = task_executors().lock() {
            set.remove(&self.run_id);
        }
    }
}

/// 任务状态的对外视图：running 但没有执行者 → interrupted（不改磁盘状态）。
pub(super) fn effective_task_status(status: &str, executor_alive: bool) -> &str {
    if status == "running" && !executor_alive {
        "interrupted"
    } else {
        status
    }
}

pub(super) fn task_view_record(mut run: DialogueRunRecord) -> DialogueRunRecord {
    if let Some(ref mut task) = run.task {
        let view = effective_task_status(&task.status, task_executor_alive(&run.run_id));
        if view != task.status {
            task.status = view.to_owned();
        }
    }
    run
}

pub(super) struct TaskCtx<'a> {
    pub(super) root: &'a Path,
    pub(super) thread_id: &'a str,
    pub(super) run_id: &'a str,
    pub(super) msg_id: &'a str,
    pub(super) project_id: &'a str,
    pub(super) work_key: &'a str,
    pub(super) model: &'a str,
    pub(super) bot_id: Option<&'a str>,
    pub(super) handoff_parent_run_id: Option<String>,
    pub(super) handoff_depth: u32,
    pub(super) provider_id: Option<&'a str>,
    pub(super) stream: Option<&'a StreamCtx>,
    pub(super) started: std::time::Instant,
}

impl<'a> TaskCtx<'a> {
    pub(super) fn cancelled(&self) -> bool {
        task_cancel_requested(self.run_id)
            || self
                .stream
                .map(|s| s.cancel.load(std::sync::atomic::Ordering::SeqCst))
                .unwrap_or(false)
    }

    pub(super) fn stage(&self, text: &str, task: &DialogueTask) -> Result<(), String> {
        if let Some(sc) = self.stream {
            push_stream_event(
                &sc.stream_id,
                DialogueStreamEvent {
                    seq: 0,
                    stream_id: sc.stream_id.clone(),
                    run_id: self.run_id.to_owned(),
                    thread_id: self.thread_id.to_owned(),
                    message_id: sc.msg_id.clone(),
                    event_type: "stage".to_owned(),
                    delta: None,
                    reasoning_delta: None,
                    stage: Some(text.to_owned()),
                    used_streaming: None,
                    error: None,
                    payload: Some(json!({ "taskId": task.task_id, "taskStatus": task.status })),
                },
            );
        }
        self.persist(
            task,
            &format!("任务进行中：{text}"),
            "running",
            &[],
            None,
            None,
            &[],
        )
    }

    /// 把任务状态写进 run 记录（唯一权威），并同步对话消息。
    #[allow(clippy::too_many_arguments)]
    pub(super) fn persist(
        &self,
        task: &DialogueTask,
        reply: &str,
        status: &str,
        next: &[String],
        error: Option<String>,
        ticket: Option<&DialogueApprovalTicket>,
        checkpoints: &[String],
    ) -> Result<(), String> {
        if let (Some(bot_id), Some(ticket)) = (self.bot_id, ticket) {
            let bot = saios_store::agent_bot_profile(self.root, bot_id)
                .filter(|profile| profile.enabled)
                .ok_or_else(|| {
                    format!("BOT_TOOL_DENIED::审批创建时 Bot「{bot_id}」不存在或已停用")
                })?;
            ensure_bot_dialogue_tool_allowed(Some(&bot), &ticket.tool_name)?;
        }
        let now = now_secs();
        let ticket_id = ticket
            .map(|t| t.ticket_id.clone())
            .or_else(|| task.ticket_id.clone());
        let record = DialogueRunRecord {
            run_id: self.run_id.to_owned(),
            thread_id: self.thread_id.to_owned(),
            message_id: self.msg_id.to_owned(),
            bot_id: self.bot_id.map(str::to_owned),
            handoff_parent_run_id: self.handoff_parent_run_id.clone(),
            handoff_depth: self.handoff_depth,
            project_id: Some(self.project_id.to_owned()),
            work_key: Some(self.work_key.to_owned()),
            idempotency_key: None,
            intent: "script_pipeline".to_owned(),
            status: status.to_owned(),
            plan: None,
            tool_calls: Vec::new(),
            approval_ticket_id: ticket_id.clone(),
            external_job_id: None,
            harness_run_dir: None,
            checkpoints: checkpoints.to_vec(),
            artifacts: Vec::new(),
            audit_log: Vec::new(),
            trace: DialogueRunTrace {
                model: self.model.to_owned(),
                prompt_summary: format!(
                    "task={} chars={}",
                    task.task_id,
                    task.source_script.chars().count()
                ),
                total_tokens: 0,
                duration_ms: self.started.elapsed().as_millis() as u64,
                approval_decision: None,
                artifact_ids: Vec::new(),
            },
            next_actions: next.to_vec(),
            error,
            task: Some(task.clone()),
            created_at: now,
            updated_at: now,
        };
        upsert_run_record(self.root, record)?;
        if let Some(t) = ticket {
            upsert_dialogue_ticket(self.root, t.clone())?;
        }
        update_task_message(
            self.root,
            self.thread_id,
            self.msg_id,
            self.run_id,
            reply,
            status,
            ticket,
        )?;
        Ok(())
    }
}

pub(super) fn upsert_run_record(root: &Path, mut record: DialogueRunRecord) -> Result<(), String> {
    let _guard = store_mutex().lock();
    let rpath = runs_path(root);
    let _file = crate::store_lock::FileLock::acquire(&rpath)?;
    let mut rstore: DialogueRunStore = read_json_or(&rpath);
    if let Some(pos) = rstore.runs.iter().position(|r| r.run_id == record.run_id) {
        record.created_at = rstore.runs[pos].created_at;
        rstore.runs[pos] = record;
    } else {
        rstore.runs.insert(0, record);
    }
    rstore.runs.truncate(120);
    write_json_atomic(&rpath, &rstore)?;
    Ok(())
}

pub(super) fn upsert_dialogue_ticket(
    root: &Path,
    ticket: DialogueApprovalTicket,
) -> Result<(), String> {
    let _guard = store_mutex().lock();
    let rpath = runs_path(root);
    let _file = crate::store_lock::FileLock::acquire(&rpath)?;
    let mut rstore: DialogueRunStore = read_json_or(&rpath);
    if let Some(pos) = rstore
        .tickets
        .iter()
        .position(|t| t.ticket_id == ticket.ticket_id)
    {
        rstore.tickets[pos] = ticket;
    } else {
        rstore.tickets.insert(0, ticket);
    }
    rstore.tickets.truncate(120);
    write_json_atomic(&rpath, &rstore)?;
    Ok(())
}

pub(super) fn update_task_message(
    root: &Path,
    thread_id: &str,
    msg_id: &str,
    run_id: &str,
    reply: &str,
    status: &str,
    ticket: Option<&DialogueApprovalTicket>,
) -> Result<(), String> {
    let dlg_path = saios_store::dialogue_path(root);
    let _guard = store_mutex().lock();
    let _file = crate::store_lock::FileLock::acquire(&dlg_path)?;
    let mut dstore: DialogueStore = read_json_or(&dlg_path);
    let Some(thread) = dstore.threads.iter_mut().find(|t| t.id == thread_id) else {
        return Ok(());
    };
    let bot_id = thread.routed_bot_id.clone();
    let ticket_val = ticket.and_then(|t| serde_json::to_value(t).ok());
    if let Some(msg) = thread.messages.iter_mut().find(|m| m.id == msg_id) {
        msg.content = reply.to_owned();
        msg.delivery_status = Some(status.to_owned());
        msg.intent = Some("script_pipeline".to_owned());
        msg.run_id = Some(run_id.to_owned());
        msg.bot_id = bot_id.clone();
        if ticket_val.is_some() {
            msg.pending_approval = ticket_val.clone();
        }
    } else {
        thread.messages.push(DialogueMessage {
            id: msg_id.to_owned(),
            role: "assistant".to_owned(),
            content: reply.to_owned(),
            reasoning: String::new(),
            model: String::new(),
            bot_id,
            handoff_from_bot_id: None,
            latency_ms: 0,
            total_tokens: 0,
            created_at: now_secs(),
            run_id: Some(run_id.to_owned()),
            intent: Some("script_pipeline".to_owned()),
            delivery_status: Some(status.to_owned()),
            citations: Vec::new(),
            plan: None,
            tool_calls: Vec::new(),
            pending_approval: ticket_val.clone(),
            artifacts: Vec::new(),
            idempotency_key: None,
            attached_images: Vec::new(),
            media: Vec::new(),
            novel_card: None,
        });
    }
    thread.updated_at = now_secs();
    write_json_atomic(&dlg_path, &dstore)?;
    Ok(())
}

pub(super) fn task_model_json(
    root: &Path,
    provider_id: Option<&str>,
    model: &str,
    system: &str,
    user: &str,
    max_tokens: u32,
) -> Result<Value, String> {
    let reply = chat_complete_v2_blocking(
        root,
        &[
            ChatMessageInput {
                role: "system".to_owned(),
                content: system.to_owned(),
            },
            ChatMessageInput {
                role: "user".to_owned(),
                content: user.to_owned(),
            },
        ],
        provider_id,
        Some(model),
        Some(max_tokens),
        Some(0.2),
    )?;
    extract_json_value(&reply.content)
}

pub(super) struct PipelineOutcome {
    pub(super) task: DialogueTask,
    pub(super) reply: String,
    pub(super) status: String,
    pub(super) next: Vec<String>,
    pub(super) error: Option<String>,
    pub(super) ticket: Option<DialogueApprovalTicket>,
    pub(super) checkpoints: Vec<String>,
}

pub(super) fn execute_script_pipeline(ctx: &TaskCtx, mut task: DialogueTask) -> PipelineOutcome {
    let mut checkpoints = vec!["task_started".to_owned()];
    let fail = |mut task: DialogueTask,
                step: &str,
                err: String,
                checkpoints: Vec<String>|
     -> PipelineOutcome {
        set_step_error(&mut task, step, err.clone());
        task.status = "failed".to_owned();
        let reply = format!(
            "任务在「{}」失败：{err}\n\n已完成的步骤保留，可在任务卡点「继续任务」重试这一步。",
            step
        );
        PipelineOutcome {
            task,
            reply,
            status: "failed".to_owned(),
            next: vec!["继续任务".to_owned()],
            error: Some(err),
            ticket: None,
            checkpoints,
        }
    };

    // 1. 读取脚本（快照已在任务创建时固定；这里做归属与可读性核验）
    if !step_done(&task, "read_script") {
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            return PipelineOutcome {
                task,
                reply: "已停止任务，已完成的步骤保留。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        set_step(
            &mut task,
            "read_script",
            "running",
            Some("读取视频工程脚本".to_owned()),
            None,
        );
        let verified = verify_work_reopenable_impl(ctx.root, ctx.project_id, ctx.work_key);
        match verified {
            Ok((work, _)) => {
                if work.title != task.source_title || task.source_script.trim().is_empty() {
                    return fail(
                        task,
                        "read_script",
                        "目标视频工程没有可用脚本（为空或标题已变化），请先在视频工作室补充脚本。"
                            .to_owned(),
                        checkpoints,
                    );
                }
                let script_chars = task.source_script.chars().count();
                set_step(
                    &mut task,
                    "read_script",
                    "completed",
                    Some(format!("已读取《{}》{} 字", work.title, script_chars)),
                    None,
                );
                checkpoints.push("script_read".to_owned());
            }
            Err(err) => return fail(task, "read_script", err, checkpoints),
        }
        if let Err(err) = ctx.stage("正在读脚本", &task) {
            return fail(task, "read_script", err, checkpoints);
        }
    }

    // 2. 生成 N 镜（非法 JSON 允许一次重试）
    let shot_count = task.shot_count.max(MIN_SHOT_COUNT).min(MAX_SHOT_COUNT);
    let count_label = shot_count_label(shot_count);
    if !step_done(&task, "draft_shots") {
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            return PipelineOutcome {
                task,
                reply: "已停止任务，已完成的步骤保留。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        set_step(
            &mut task,
            "draft_shots",
            "running",
            Some(format!("模型拆解{count_label}镜")),
            None,
        );
        let _ = ctx.stage(&format!("正在拆解 {shot_count} 个镜头"), &task);
        let sys = format!(
            "你是影视分镜导演。把给定脚本拆成恰好 {shot_count} 个镜头，只输出一个 JSON 对象，不要解释。字段：shots（数组，恰好 {shot_count} 项），每项：index(1..{shot_count} 整数)、scene(场景名)、time(时间或时间段)、action(主要动作)、shotSize(景别)、camera(运镜)、scriptEvidence(原脚本中的一段原文，6-40 字)、continuityNote(与前后镜头的衔接说明)。目标镜头数：{shot_count}。"
        );
        let user = format!(
            "原脚本：\n{}\n\n目标镜头数：{shot_count}",
            task.source_script
        );
        let mut last_err = String::new();
        let mut drafted: Option<Value> = None;
        for attempt in 1..=2 {
            if let Some(i) = step_index(&task, "draft_shots") {
                task.steps[i].attempts = attempt;
            }
            match task_model_json(
                ctx.root,
                ctx.provider_id,
                ctx.model,
                &sys,
                &user,
                1200 + shot_count * 320,
            ) {
                Ok(value) => {
                    let problems = validate_shot_structure(&value, &task.source_script, shot_count);
                    if problems.is_empty() {
                        drafted = Some(value);
                        break;
                    }
                    last_err = format!("镜头结构校验未通过：{}", problems.join("；"));
                }
                Err(err) => last_err = err,
            }
        }
        match drafted {
            Some(value) => {
                task.shots = Some(value.clone());
                set_step(
                    &mut task,
                    "draft_shots",
                    "completed",
                    Some(format!("已生成 {shot_count} 个镜头")),
                    Some(value),
                );
                checkpoints.push("shots_drafted".to_owned());
            }
            None => return fail(task, "draft_shots", last_err, checkpoints),
        }
    }

    // 3. 代码校验（作为独立步骤记录，便于恢复时跳过）
    if !step_done(&task, "validate_shots") {
        let shots = task.shots.clone().unwrap_or(Value::Null);
        let problems = validate_shot_structure(&shots, &task.source_script, shot_count);
        if !problems.is_empty() {
            return fail(task, "validate_shots", problems.join("；"), checkpoints);
        }
        set_step(
            &mut task,
            "validate_shots",
            "completed",
            Some("数量/顺序/字段/脚本依据均通过".to_owned()),
            Some(json!({ "problems": [] })),
        );
        checkpoints.push("shots_validated".to_owned());
    }

    // 4. 连续性检查（模型判断人物/动作/时间地点/是否偏离原脚本）
    if !step_done(&task, "check_continuity") {
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            return PipelineOutcome {
                task,
                reply: "已停止任务，已完成的步骤保留。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        set_step(
            &mut task,
            "check_continuity",
            "running",
            Some("模型检查镜头衔接".to_owned()),
            None,
        );
        let _ = ctx.stage("正在检查镜头衔接", &task);
        let sys = format!(
            "你是影视剧本连续性检查员。只检查给定的 {shot_count} 个镜头是否与「原脚本」一致：人物、动作、时间、地点是否连贯，是否偏离原脚本。只输出 JSON 对象：{{\"issues\":[{{\"shotIndex\":1..{shot_count},\"kind\":\"character|action|time|place|script|other\",\"evidence\":\"镜头或脚本里的依据\",\"suggestion\":\"怎么修\",\"blocking\":true|false}}],\"summary\":\"一句话总评\"}}。没有问题时 issues 为空数组。目标镜头数：{shot_count}。"
        );
        let user = format!(
            "原脚本：\n{}\n\n待检查的 {} 个镜头：\n{}",
            task.source_script,
            shot_count,
            task.shots
                .as_ref()
                .map(|v| v.to_string())
                .unwrap_or_default()
        );
        let mut issues: Option<Vec<Value>> = None;
        let mut last_err = String::new();
        for attempt in 1..=2 {
            if let Some(i) = step_index(&task, "check_continuity") {
                task.steps[i].attempts = attempt;
            }
            match task_model_json(
                ctx.root,
                ctx.provider_id,
                ctx.model,
                &sys,
                &user,
                1200 + shot_count * 80,
            ) {
                Ok(value) => match validate_continuity(&value, shot_count) {
                    Ok(list) => {
                        issues = Some(list);
                        task.continuity = Some(value);
                        break;
                    }
                    Err(err) => last_err = err,
                },
                Err(err) => last_err = err,
            }
        }
        let Some(list) = issues else {
            return fail(task, "check_continuity", last_err, checkpoints);
        };
        let blocking = blocking_issues(&list);
        set_step(
            &mut task,
            "check_continuity",
            "completed",
            Some(if blocking.is_empty() {
                "未发现阻塞问题".to_owned()
            } else {
                format!("发现 {} 个待修问题", blocking.len())
            }),
            Some(json!({ "issues": list, "summary": issue_summary(&blocking) })),
        );
        checkpoints.push("continuity_checked".to_owned());
    }

    // 5/6. 最多自动修订一轮并复检
    let blocking = task
        .continuity
        .as_ref()
        .map(|v| {
            blocking_issues(
                &v.get("issues")
                    .and_then(|x| x.as_array())
                    .cloned()
                    .unwrap_or_default(),
            )
        })
        .unwrap_or_default();
    if blocking.is_empty() {
        set_step(
            &mut task,
            "revise_shots",
            "skipped",
            Some("没有阻塞问题，无需修订".to_owned()),
            None,
        );
        set_step(
            &mut task,
            "recheck",
            "skipped",
            Some("无需复检".to_owned()),
            None,
        );
    } else if task.revision_rounds < 1 {
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            return PipelineOutcome {
                task,
                reply: "已停止任务，已完成的步骤保留。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        set_step(
            &mut task,
            "revise_shots",
            "running",
            Some(format!("按检查结果修订{count_label}镜")),
            None,
        );
        let _ = ctx.stage("正在修订不连贯的镜头", &task);
        let sys = format!(
            "你是分镜修订编辑。根据「问题列表」修订 {shot_count} 个镜头，保持恰好 {shot_count} 个镜头，修正人物、动作、时间地点与偏离原脚本之处；只输出与修订前同结构的 JSON：{{\"shots\":[...],\"revisionSummary\":\"改了哪些地方\"}}。目标镜头数：{shot_count}。"
        );
        let user = format!(
            "原脚本：\n{}\n\n修订前的 {} 个镜头：\n{}\n\n问题：\n{}",
            task.source_script,
            shot_count,
            task.shots
                .as_ref()
                .map(|v| v.to_string())
                .unwrap_or_default(),
            json!({ "issues": blocking }).to_string()
        );
        let revised = task_model_json(
            ctx.root,
            ctx.provider_id,
            ctx.model,
            &sys,
            &user,
            1200 + shot_count * 320,
        );
        match revised {
            Ok(value) => {
                let problems = validate_shot_structure(&value, &task.source_script, shot_count);
                if !problems.is_empty() {
                    return fail(
                        task,
                        "revise_shots",
                        format!("修订稿未通过结构校验：{}", problems.join("；")),
                        checkpoints,
                    );
                }
                task.shots = Some(value);
                task.revision_rounds += 1;
                set_step(
                    &mut task,
                    "revise_shots",
                    "completed",
                    Some(format!("已修订 1 轮，仍为 {shot_count} 个镜头")),
                    None,
                );
                checkpoints.push("shots_revised".to_owned());

                set_step(
                    &mut task,
                    "recheck",
                    "running",
                    Some("复检修订结果".to_owned()),
                    None,
                );
                let _ = ctx.stage("正在复检修订结果", &task);
                let sys2 = format!(
                    "你是影视剧本连续性检查员。只输出 JSON 对象：{{\"issues\":[{{\"shotIndex\":1..{shot_count},\"kind\":\"character|action|time|place|script|other\",\"evidence\":\"依据\",\"suggestion\":\"怎么修\",\"blocking\":true|false}}],\"summary\":\"一句话总评\"}}。没有问题时 issues 为空数组。目标镜头数：{shot_count}。"
                );
                let user2 = format!(
                    "原脚本：\n{}\n\n修订后的 {} 个镜头：\n{}",
                    task.source_script,
                    shot_count,
                    task.shots
                        .as_ref()
                        .map(|v| v.to_string())
                        .unwrap_or_default()
                );
                let mut issues: Option<Vec<Value>> = None;
                let mut last_err = String::new();
                for attempt in 1..=2 {
                    if let Some(i) = step_index(&task, "recheck") {
                        task.steps[i].attempts = attempt;
                    }
                    match task_model_json(
                        ctx.root,
                        ctx.provider_id,
                        ctx.model,
                        &sys2,
                        &user2,
                        1200 + shot_count * 80,
                    ) {
                        Ok(value) => match validate_continuity(&value, shot_count) {
                            Ok(list) => {
                                issues = Some(list);
                                task.continuity = Some(value);
                                break;
                            }
                            Err(err) => last_err = err,
                        },
                        Err(err) => last_err = err,
                    }
                }
                let Some(list) = issues else {
                    return fail(task, "recheck", last_err, checkpoints);
                };
                let remaining = blocking_issues(&list);
                set_step(
                    &mut task,
                    "recheck",
                    "completed",
                    Some(if remaining.is_empty() {
                        "复检通过".to_owned()
                    } else {
                        format!("仍有 {} 个阻塞问题", remaining.len())
                    }),
                    Some(json!({ "issues": list, "remaining": remaining.len() })),
                );
                checkpoints.push("continuity_rechecked".to_owned());
            }
            Err(err) => return fail(task, "revise_shots", err, checkpoints),
        }
    } else if step_done(&task, "revise_shots") && !step_done(&task, "recheck") {
        // 修订已完成、复检在中断时被留在 running：续跑只补复检，
        // 不再重新修订，也不改已完成的修订步骤时间。
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            return PipelineOutcome {
                task,
                reply: "已停止任务，已完成的步骤保留。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        set_step(
            &mut task,
            "recheck",
            "running",
            Some("复检修订结果".to_owned()),
            None,
        );
        let _ = ctx.stage("正在复检修订结果", &task);
        let sys2 = format!(
            "你是影视剧本连续性检查员。只输出 JSON 对象：{{\"issues\":[{{\"shotIndex\":1..{shot_count},\"kind\":\"character|action|time|place|script|other\",\"evidence\":\"依据\",\"suggestion\":\"怎么修\",\"blocking\":true|false}}],\"summary\":\"一句话总评\"}}。没有问题时 issues 为空数组。目标镜头数：{shot_count}。"
        );
        let user2 = format!(
            "原脚本：\n{}\n\n修订后的 {} 个镜头：\n{}",
            task.source_script,
            shot_count,
            task.shots
                .as_ref()
                .map(|v| v.to_string())
                .unwrap_or_default()
        );
        let mut issues: Option<Vec<Value>> = None;
        let mut last_err = String::new();
        for attempt in 1..=2 {
            if let Some(i) = step_index(&task, "recheck") {
                task.steps[i].attempts = attempt;
            }
            match task_model_json(
                ctx.root,
                ctx.provider_id,
                ctx.model,
                &sys2,
                &user2,
                1200 + shot_count * 80,
            ) {
                Ok(value) => match validate_continuity(&value, shot_count) {
                    Ok(list) => {
                        issues = Some(list);
                        task.continuity = Some(value);
                        break;
                    }
                    Err(err) => last_err = err,
                },
                Err(err) => last_err = err,
            }
        }
        let Some(list) = issues else {
            return fail(task, "recheck", last_err, checkpoints);
        };
        let remaining = blocking_issues(&list);
        set_step(
            &mut task,
            "recheck",
            "completed",
            Some(if remaining.is_empty() {
                "复检通过".to_owned()
            } else {
                format!("仍有 {} 个阻塞问题", remaining.len())
            }),
            Some(json!({ "issues": list, "remaining": remaining.len() })),
        );
        checkpoints.push("continuity_rechecked".to_owned());
    } else {
        set_step(
            &mut task,
            "revise_shots",
            "skipped",
            Some("已达到自动修订上限".to_owned()),
            None,
        );
        set_step(
            &mut task,
            "recheck",
            "skipped",
            Some("修订上限已用尽".to_owned()),
            None,
        );
    }

    // 7. 预览（持久化；阻塞问题仍存在时不发确认票据）
    if ctx.cancelled() {
        task.status = "cancelled".to_owned();
        let _ = ctx.persist(
            &task,
            "已停止任务：未生成预览，也未写入任何作品。",
            "cancelled",
            &["继续任务".to_owned()],
            None,
            None,
            &checkpoints,
        );
        return PipelineOutcome {
            task,
            reply: "已停止任务：未生成预览，也未写入任何作品。".to_owned(),
            status: "cancelled".to_owned(),
            next: vec!["继续任务".to_owned()],
            error: None,
            ticket: None,
            checkpoints,
        };
    }
    if let Some(ref mut shots) = task.shots {
        enrich_shots_for_video(shots);
    }
    let remaining = task
        .continuity
        .as_ref()
        .map(|v| {
            blocking_issues(
                &v.get("issues")
                    .and_then(|x| x.as_array())
                    .cloned()
                    .unwrap_or_default(),
            )
        })
        .unwrap_or_default();
    let preview_ready = remaining.is_empty();
    if preview_ready && !step_done(&task, "preview") {
        set_step(
            &mut task,
            "preview",
            "running",
            Some("生成保存预览".to_owned()),
            None,
        );
        let _ = ctx.stage("正在生成预览", &task);
        let shots = task.shots.clone().unwrap_or(Value::Null);
        let script_text = render_shot_text(&task, &shots);
        let result_hash = video_project_version(&VideoProjectRecord {
            id: task.result_work_id.clone(),
            title: task.result_title.clone(),
            idea_input: String::new(),
            script_text: script_text.clone(),
            ratio: "16:9".to_owned(),
            motion: "推进".to_owned(),
            transition: "淡入淡出".to_owned(),
            fit: "适应".to_owned(),
            clip_duration: 3.0,
            fps: 30,
            transition_duration: 0.6,
            clips: Vec::new(),
            shots: shots
                .get("shots")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default(),
            character_ids: Vec::new(),
            rendered_video_path: None,
            source_project_id: Some(task.project_id.clone()),
            source_work_key: Some(task.work_key.clone()),
            source_hash: Some(task.source_hash.clone()),
            updated_at: now_secs(),
            ..Default::default()
        });
        let preview = json!({
            "shots": shots,
            "shotCount": shot_count,
            "issues": remaining,
            "revisionSummary": if task.revision_rounds > 0 { "已按检查结果修订 1 轮并复检" } else { "检查未发现阻塞问题，未修订" },
            "sourceTitle": task.source_title,
            "sourceHash": task.source_hash,
            "targetProjectId": task.project_id,
            "targetWorkKey": task.work_key,
            "resultWorkId": task.result_work_id,
            "resultTitle": task.result_title,
            "scriptText": script_text,
            "saveMode": "new-project",
            "resultHash": result_hash,
        });
        let preview_hash = short_content_hash(&[&preview.to_string()]);
        task.preview = Some(preview.clone());
        task.preview_hash = Some(preview_hash.clone());
        task.saved_version = None;
        let _ = result_hash;
        set_step(
            &mut task,
            "preview",
            "completed",
            Some("预览已生成".to_owned()),
            Some(preview),
        );
        checkpoints.push("preview_ready".to_owned());
    }

    if !preview_ready {
        task.status = "needs_attention".to_owned();
        let reply = format!(
            "{}镜已生成并检查，但修订一轮后仍有阻塞问题，暂不能保存：\n\n{}\n\n已保留草稿；可以补充原脚本信息后点「继续任务」重试，或放弃本次任务。",
            count_label,
            issue_summary(&remaining)
        );
        let _ = ctx.persist(
            &task,
            &reply,
            "needs_attention",
            &["继续任务".to_owned(), "放弃".to_owned()],
            None,
            None,
            &checkpoints,
        );
        return PipelineOutcome {
            task,
            reply,
            status: "needs_attention".to_owned(),
            next: vec!["继续任务".to_owned(), "放弃".to_owned()],
            error: None,
            ticket: None,
            checkpoints,
        };
    }

    // 8. 等待确认：票据绑定预览哈希、源哈希与结果 id
    if task.ticket_id.is_none() || !step_done(&task, "await_confirmation") {
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            let _ = ctx.persist(
                &task,
                "已停止任务：未生成确认票据，也未写入任何作品。",
                "cancelled",
                &["继续任务".to_owned()],
                None,
                None,
                &checkpoints,
            );
            return PipelineOutcome {
                task,
                reply: "已停止任务：未生成确认票据，也未写入任何作品。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        let preview = task.preview.clone().unwrap_or(Value::Null);
        let preview_hash = task.preview_hash.clone().unwrap_or_default();
        let script_text = preview
            .get("scriptText")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let shots = preview
            .get("shots")
            .and_then(|v| v.get("shots"))
            .cloned()
            .unwrap_or(Value::Array(vec![]));
        let args = json!({
            "projectId": task.project_id,
            "workKey": task.work_key,
            "resultWorkId": task.result_work_id,
            "title": task.result_title,
            "shots": shots,
            "scriptText": script_text,
            "previewHash": preview_hash,
            "sourceHash": task.source_hash,
            "revisionSummary": preview.get("revisionSummary").and_then(|v| v.as_str()).unwrap_or(""),
            "resultHash": preview.get("resultHash").and_then(|v| v.as_str()).unwrap_or(""),
            "shotCount": shot_count,
        });
        let digest = canonical_digest(&args);
        let ticket = DialogueApprovalTicket {
            ticket_id: new_id("apr"),
            run_id: ctx.run_id.to_owned(),
            thread_id: ctx.thread_id.to_owned(),
            tool_name: "save_script_revision".to_owned(),
            project_id: task.project_id.clone(),
            work_key: task.work_key.clone(),
            args_digest: digest,
            args_payload: args,
            target_summary: format!(
                "{} → 保存为新的视频工程《{}》",
                task.source_title, task.result_title
            ),
            diff_preview: format!(
                "保存方式：在同一项目下新建独立视频工程（不覆盖原工程）\n源工程：{}\n新工程：{}\n分镜：{} 个镜头\n预览哈希：{}",
                task.source_title, task.result_title, shot_count, preview_hash
            ),
            base_version: task.source_hash.clone(),
            estimated_cost: "免费 / 本地工程写入".to_owned(),
            expires_at: now_secs() + 3600,
            created_at: now_secs(),
            status: "pending".to_owned(),
            resolved_at: None,
            consumed_at: None,
        };
        task.ticket_id = Some(ticket.ticket_id.clone());
        set_step(
            &mut task,
            "await_confirmation",
            "waiting",
            Some("等待用户确认".to_owned()),
            None,
        );
        let reply = format!(
            "{}镜修订稿已生成并检查完成：\n\n- 目标：{}（原工程 {})  \n- 保存方式：另存为新的视频工程《{}》  \n- 修订：{}  \n\n请查看下方预览，确认后保存为新版本。",
            count_label,
            task.source_title,
            task.work_key,
            task.result_title,
            preview
                .get("revisionSummary")
                .and_then(|v| v.as_str())
                .unwrap_or("")
        );
        task.status = "awaiting_confirmation".to_owned();
        let _ = ctx.persist(
            &task,
            &reply,
            "awaiting_confirmation",
            &["保存为新版本".to_owned(), "放弃".to_owned()],
            None,
            Some(&ticket),
            &checkpoints,
        );
        return PipelineOutcome {
            task,
            reply,
            status: "awaiting_confirmation".to_owned(),
            next: vec!["保存为新版本".to_owned(), "放弃".to_owned()],
            error: None,
            ticket: Some(ticket),
            checkpoints,
        };
    }

    let reply = "预览仍待确认；可在任务卡查看预览后保存为新版本。".to_owned();
    task.status = "awaiting_confirmation".to_owned();
    let _ = ctx.persist(
        &task,
        &reply,
        "awaiting_confirmation",
        &["保存为新版本".to_owned(), "放弃".to_owned()],
        None,
        None,
        &checkpoints,
    );
    PipelineOutcome {
        task,
        reply,
        status: "awaiting_confirmation".to_owned(),
        next: vec!["保存为新版本".to_owned(), "放弃".to_owned()],
        error: None,
        ticket: None,
        checkpoints,
    }
}

// ── 小说单章审校：读取章节+正史 → 审校 → 证据校验 → 局部修订 → 复检 → 预览 → 确认写入 ──

pub(super) fn new_novel_task(
    run_id: &str,
    pid: &str,
    wk: &str,
    book: &NovelBook,
    chapter: &NovelChapter,
    canon_hash: &str,
    check_only: bool,
) -> DialogueTask {
    let now = now_secs();
    let title = format!("{} / {}", book.title, chapter.title);
    let steps = if check_only {
        vec![
            task_step("read_chapter", "读取章节与已确认正史"),
            task_step("review", "审校人物行为与时间线"),
            task_step("validate_evidence", "校验冲突证据"),
            task_step("preview", "生成审校结果"),
            task_step("await_confirmation", "等待作者确认"),
            task_step("save", "保存审校结果"),
            task_step("verify", "重开核验"),
        ]
    } else {
        vec![
            task_step("read_chapter", "读取章节与已确认正史"),
            task_step("review", "审校人物行为与时间线"),
            task_step("validate_evidence", "校验冲突证据"),
            task_step("revise", "生成局部修订稿"),
            task_step("recheck", "复检修订稿"),
            task_step("preview", "生成修订预览"),
            task_step("await_confirmation", "等待确认保存"),
            task_step("save", "保存章节修订稿"),
            task_step("verify", "重开核验"),
        ]
    };
    DialogueTask {
        task_id: format!("task-{}", &sha256_hex(run_id)[..12]),
        kind: "novel_chapter_review".to_owned(),
        shot_count: DEFAULT_SHOT_COUNT,
        book_id: book.id.clone(),
        chapter_id: chapter.id.clone(),
        chapter_title: chapter.title.clone(),
        chapter_hash: short_content_hash(&[&chapter.content]),
        canon_hash: canon_hash.to_owned(),
        check_only,
        conflicts: None,
        revision: None,
        novel_revision_id: None,
        project_id: pid.to_owned(),
        work_key: wk.to_owned(),
        source_title: title.clone(),
        source_script: chapter.content.clone(),
        source_hash: short_content_hash(&[&chapter.content]),
        status: "running".to_owned(),
        steps,
        shots: None,
        continuity: None,
        revision_rounds: 0,
        preview: None,
        preview_hash: None,
        result_work_id: format!("rev-{}", &sha256_hex(run_id)[..10]),
        result_title: format!("{title} · 审校修订稿"),
        ticket_id: None,
        saved_version: None,
        created_at: now,
        updated_at: now,
    }
}

/// 校验审校结果：类别合法、原文引用确实在本章且只出现一次、正史引用有效且属于已确认条目。
pub(super) fn validate_novel_conflicts(
    value: &Value,
    chapter: &str,
    canon: &[Value],
) -> Result<(Vec<Value>, Vec<Value>), String> {
    let Some(arr) = value.get("conflicts").and_then(|v| v.as_array()) else {
        return Err("模型没有返回 conflicts 数组".to_owned());
    };
    let chapter_norm = normalize_ws(chapter);
    let canon_ids: std::collections::HashSet<String> = canon
        .iter()
        .filter_map(|e| e.get("id").and_then(|v| v.as_str()).map(str::to_owned))
        .collect();
    let mut confirmed: Vec<Value> = Vec::new();
    let mut notes: Vec<Value> = Vec::new();
    for (i, c) in arr.iter().enumerate() {
        let category = c
            .get("category")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !matches!(
            category,
            "character_behavior" | "character_knowledge" | "timeline" | "world_rule" | "other"
        ) {
            return Err(format!("第 {} 条冲突的类别不合法：{category}", i + 1));
        }
        let excerpt = c
            .get("excerpt")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if excerpt.chars().count() < 4 {
            return Err(format!("第 {} 条冲突缺少可定位的原文", i + 1));
        }
        let excerpt_norm = normalize_ws(excerpt);
        if !chapter_norm.contains(&excerpt_norm) {
            return Err(format!(
                "第 {} 条冲突的原文没有出现在本章：{}",
                i + 1,
                excerpt
            ));
        }
        let occurrence = chapter_norm.matches(&excerpt_norm).count();
        if occurrence > 1 {
            return Err(format!(
                "第 {} 条冲突的原文在本章出现 {occurrence} 次，定位有歧义",
                i + 1
            ));
        }
        let status = c
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("confirmed")
            .trim();
        if !matches!(status, "confirmed" | "needs_author" | "insufficient") {
            return Err(format!("第 {} 条冲突的判定状态不合法：{status}", i + 1));
        }
        if c.get("reason")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .is_empty()
        {
            return Err(format!("第 {} 条冲突缺少冲突原因", i + 1));
        }
        let ids: Vec<String> = c
            .get("canonIds")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        if status == "confirmed" {
            if ids.is_empty() {
                return Err(format!("第 {} 条确凿冲突必须引用至少一条已确认正史", i + 1));
            }
            for id in &ids {
                if !canon_ids.contains(id) {
                    return Err(format!(
                        "第 {} 条冲突引用了不存在或未经确认的正史条目：{id}",
                        i + 1
                    ));
                }
            }
            confirmed.push(c.clone());
        } else {
            notes.push(c.clone());
        }
    }
    Ok((confirmed, notes))
}

/// 校验局部修订：每条 before 在本章唯一出现、after 非空、范围不重叠；返回改动与修订后全文。
pub(super) fn validate_novel_revisions(
    value: &Value,
    chapter: &str,
) -> Result<(Vec<Value>, String), String> {
    let Some(arr) = value.get("changes").and_then(|v| v.as_array()) else {
        return Err("模型没有返回 changes 数组".to_owned());
    };
    if arr.is_empty() {
        return Err("修订稿没有给出任何局部改动".to_owned());
    }
    let mut ranges: Vec<(usize, usize, Value)> = Vec::new();
    for (i, ch) in arr.iter().enumerate() {
        let before = ch.get("before").and_then(|v| v.as_str()).unwrap_or("");
        let after = ch.get("after").and_then(|v| v.as_str()).unwrap_or("");
        if before.trim().chars().count() < 4 {
            return Err(format!("第 {} 处修订缺少可定位的原文", i + 1));
        }
        if after.trim().is_empty() {
            return Err(format!("第 {} 处修订没有给出修订后的内容", i + 1));
        }
        let occurrences = chapter.matches(before).count();
        if occurrences != 1 {
            return Err(format!(
                "第 {} 处修订的原文在本章出现 {occurrences} 次，无法安全定位",
                i + 1
            ));
        }
        let start = chapter.find(before).unwrap_or(0);
        let end = start + before.len();
        for (s, e, _) in &ranges {
            if start < *e && *s < end {
                return Err("多处修订范围重叠，已拦截自动替换".to_owned());
            }
        }
        ranges.push((start, end, ch.clone()));
    }
    let mut sorted = ranges.clone();
    sorted.sort_by(|a, b| b.0.cmp(&a.0));
    let mut out = chapter.to_owned();
    for (start, end, ch) in &sorted {
        let after = ch.get("after").and_then(|v| v.as_str()).unwrap_or("");
        out.replace_range(*start..*end, after);
    }
    Ok((arr.clone(), out))
}

pub(super) fn novel_preview_value(
    task: &DialogueTask,
    after: &str,
    changes: &[Value],
    conflicts: &[Value],
) -> Value {
    json!({
        "mode": "novel_chapter_review",
        "bookId": task.book_id,
        "chapterId": task.chapter_id,
        "chapterTitle": task.chapter_title,
        "sourceTitle": task.source_title,
        "before": task.source_script,
        "after": after,
        "changes": changes,
        "conflicts": conflicts,
        "chapterHash": task.chapter_hash,
        "canonHash": task.canon_hash,
        "revisionId": task.result_work_id,
        "resultTitle": task.result_title,
    })
}

pub(super) struct DrawingRng(u32);
impl DrawingRng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
}

pub(super) fn rgb_hex(r: f32, g: f32, b: f32) -> String {
    let c = |v: f32| (v.round().clamp(0.0, 255.0)) as u8;
    format!("#{:02x}{:02x}{:02x}", c(r), c(g), c(b))
}

/// 由参考图生成绘制动画工程（brush-v1 的确定性采样：铺色/轮廓/细节三轮）。
pub(super) fn analyze_image_to_drawing(
    path: &Path,
    detail: f64,
    seed: u32,
) -> Result<(u32, u32, Vec<Value>), String> {
    let img = image::open(path).map_err(|e| format!("读取图片失败：{e}"))?;
    let (sw, sh) = (img.width(), img.height());
    let scale = (960.0 / sw.max(sh) as f64).min(1.0);
    let width = ((sw as f64 * scale).round() as u32).max(64);
    let height = ((sh as f64 * scale).round() as u32).max(64);
    let rgba = image::imageops::resize(
        &img.to_rgba8(),
        width,
        height,
        image::imageops::FilterType::Lanczos3,
    );
    let detail = detail.clamp(0.0, 1.0);
    let mut rng = DrawingRng(seed);
    let mut strokes: Vec<Value> = Vec::new();
    let px = |x: i32, y: i32| -> (f32, f32, f32) {
        let x = x.clamp(0, width as i32 - 1) as u32;
        let y = y.clamp(0, height as i32 - 1) as u32;
        let p = rgba.get_pixel(x, y);
        (p[0] as f32, p[1] as f32, p[2] as f32)
    };
    let avg = |cx: f64, cy: f64, size: f64| -> (f32, f32, f32) {
        let half = (size / 2.0).max(1.0) as i32;
        let (mut r, mut g, mut b, mut n) = (0.0f32, 0.0f32, 0.0f32, 0.0f32);
        let mut y = cy as i32 - half;
        while y <= cy as i32 + half {
            let mut x = cx as i32 - half;
            while x <= cx as i32 + half {
                let (pr, pg, pb) = px(x, y);
                r += pr;
                g += pg;
                b += pb;
                n += 1.0;
                x += 2;
            }
            y += 2;
        }
        if n == 0.0 {
            (255.0, 255.0, 255.0)
        } else {
            (r / n, g / n, b / n)
        }
    };
    let push = |strokes: &mut Vec<Value>, x: f64, y: f64, r: f64, color: String, angle: f64| {
        strokes.push(json!({ "x": x, "y": y, "r": r, "color": color, "angle": angle, "t": 0.0 }));
    };
    // 第一轮：铺色
    let cell = ((width.max(height) / 14).max(40)) as f64;
    let cols = (width as f64 / cell).ceil() as i32 + 1;
    let rows = (height as f64 / cell).ceil() as i32 + 1;
    let mut block: Vec<Value> = Vec::new();
    for row in 0..rows {
        for col in 0..cols {
            let cx = (col as f64 * cell + cell / 2.0 + (rng.next() - 0.5) * cell * 0.25)
                .min(width as f64 - 1.0);
            let cy = (row as f64 * cell + cell / 2.0 + (rng.next() - 0.5) * cell * 0.25)
                .min(height as f64 - 1.0);
            let (r, g, b) = avg(cx, cy, cell * 1.6);
            block.push(json!({
                "x": cx, "y": cy, "r": cell * (0.9 + rng.next() * 0.12),
                "color": rgb_hex(r, g, b), "angle": rng.next() * std::f64::consts::PI, "t": 0.0
            }));
        }
    }
    for i in (1..block.len()).rev() {
        let j = (rng.next() * (i + 1) as f64) as usize;
        block.swap(i, j.min(i));
    }
    strokes.extend(block);
    // 灰度边缘
    let step = 4usize;
    let gw = (width as usize / step).max(1);
    let gh = (height as usize / step).max(1);
    let mut gray = vec![0f32; gw * gh];
    for y in 0..gh {
        for x in 0..gw {
            let (r, g, b) = px((x * step) as i32, (y * step) as i32);
            gray[y * gw + x] = 0.299 * r + 0.587 * g + 0.114 * b;
        }
    }
    let mean = gray.iter().sum::<f32>() / gray.len().max(1) as f32;
    let contour_chance = 0.35 + detail * 0.6;
    let sample = 12i32;
    let mut y = sample;
    while y < height as i32 - sample {
        let mut x = sample;
        while x < width as i32 - sample {
            let ex = ((x as usize) / step).min(gw - 1);
            let ey = ((y as usize) / step).min(gh - 1);
            let idx = ey * gw + ex;
            let gx = gray[(idx + 1).min(gw * gh - 1)] - gray[idx.saturating_sub(1)];
            let gy = gray[(idx + gw).min(gw * gh - 1)] - gray[idx.saturating_sub(gw)];
            let mag = (gx * gx + gy * gy).sqrt();
            if mag >= mean * 0.35 + 4.0 && rng.next() <= contour_chance {
                let (r, g, b) = avg(x as f64, y as f64, 10.0);
                push(
                    &mut strokes,
                    x as f64 + (rng.next() - 0.5) * 8.0,
                    y as f64 + (rng.next() - 0.5) * 8.0,
                    8.0 + rng.next() * 5.0,
                    rgb_hex(r, g, b),
                    (gy as f64).atan2(gx as f64) + std::f64::consts::FRAC_PI_2,
                );
            }
            x += sample;
        }
        y += sample;
    }
    // 细节
    let dstep = 8i32;
    let max_detail = 260 + (detail * 1200.0) as usize;
    let mut count = 0usize;
    let mut y = dstep;
    while y < height as i32 - dstep && count < max_detail {
        let mut x = dstep;
        while x < width as i32 - dstep && count < max_detail {
            if rng.next() > detail * 0.8 + 0.15 {
                x += dstep;
                continue;
            }
            let (r, g, b) = avg(x as f64, y as f64, 8.0);
            let (r2, g2, b2) = avg((x + dstep) as f64, (y + dstep) as f64, 8.0);
            let spread =
                (r - r2).abs() + (g - g2).abs() + (b - b2).abs() + (r - g).abs() + (g - b).abs();
            if spread >= 14.0 {
                push(
                    &mut strokes,
                    x as f64 + (rng.next() - 0.5) * 6.0,
                    y as f64 + (rng.next() - 0.5) * 6.0,
                    3.0 + rng.next() * 3.0,
                    rgb_hex(r, g, b),
                    rng.next() * std::f64::consts::PI,
                );
                count += 1;
            }
            x += dstep;
        }
        y += dstep;
    }
    strokes.truncate(4000);
    Ok((width, height, strokes))
}

/// 把曲目音符导出为 16-bit PCM WAV（本地确定性合成，不依赖外部服务）。
pub(super) fn write_music_wav(path: &Path, notes: &[u16], bpm: u32) -> Result<(), String> {
    use std::io::Write;
    if notes.is_empty() {
        return Err("没有可导出的音符".to_owned());
    }
    // 与音乐工作室 WebAudio 试听的默认 triangle 波形/WAV 公式对齐：
    // 22050Hz、每拍 30/bpm 秒、指数包络、振幅 0.45。
    let sample_rate = 22_050u32;
    let beat_sec = (30.0 / bpm.max(40) as f64).max(0.18);
    let samples_per_beat = (sample_rate as f64 * beat_sec).floor() as u64;
    let frames = samples_per_beat * notes.len() as u64;
    let data_bytes = frames * 2;
    let mut file = std::fs::File::create(path).map_err(|e| format!("创建音频文件失败：{e}"))?;
    let riff_size = 36u32 + data_bytes as u32;
    file.write_all(b"RIFF").map_err(|e| e.to_string())?;
    file.write_all(&riff_size.to_le_bytes())
        .map_err(|e| e.to_string())?;
    file.write_all(b"WAVEfmt ").map_err(|e| e.to_string())?;
    file.write_all(&16u32.to_le_bytes())
        .map_err(|e| e.to_string())?;
    file.write_all(&1u16.to_le_bytes())
        .map_err(|e| e.to_string())?;
    file.write_all(&1u16.to_le_bytes())
        .map_err(|e| e.to_string())?;
    file.write_all(&sample_rate.to_le_bytes())
        .map_err(|e| e.to_string())?;
    file.write_all(&(sample_rate * 2).to_le_bytes())
        .map_err(|e| e.to_string())?;
    file.write_all(&2u16.to_le_bytes())
        .map_err(|e| e.to_string())?;
    file.write_all(&16u16.to_le_bytes())
        .map_err(|e| e.to_string())?;
    file.write_all(b"data").map_err(|e| e.to_string())?;
    file.write_all(&(data_bytes as u32).to_le_bytes())
        .map_err(|e| e.to_string())?;
    for note in notes {
        let freq = 440.0 * 2f32.powf(((*note).min(127) as f32 - 69.0) / 12.0);
        for s in 0..samples_per_beat {
            let t = s as f32 / sample_rate as f32;
            let env = (-3.2 * (s as f32 / samples_per_beat as f32)).exp();
            let phase = (t * freq).fract();
            let raw = 2.0 * (2.0 * phase - 1.0).abs() - 1.0;
            let sample = (raw * env * 0.45).clamp(-1.0, 1.0);
            let value = (sample * i16::MAX as f32).round() as i16;
            file.write_all(&value.to_le_bytes())
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub(super) fn execute_novel_pipeline(ctx: &TaskCtx, mut task: DialogueTask) -> PipelineOutcome {
    let mut checkpoints = vec!["task_started".to_owned()];
    let fail = |mut task: DialogueTask,
                step: &str,
                err: String,
                checkpoints: Vec<String>|
     -> PipelineOutcome {
        set_step_error(&mut task, step, err.clone());
        task.status = "failed".to_owned();
        let reply = format!(
            "任务在「{step}」失败：{err}\n\n已完成的步骤保留，可在任务卡点「继续任务」重试这一步。"
        );
        PipelineOutcome {
            task,
            reply,
            status: "failed".to_owned(),
            next: vec!["继续任务".to_owned()],
            error: Some(err),
            ticket: None,
            checkpoints,
        }
    };

    // 1. 读取章节与正史快照
    if !step_done(&task, "read_chapter") {
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            return PipelineOutcome {
                task,
                reply: "已停止任务，已完成的步骤保留。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        set_step(
            &mut task,
            "read_chapter",
            "running",
            Some("读取目标章节与已确认正史".to_owned()),
            None,
        );
        let verified = verify_work_reopenable_impl(ctx.root, ctx.project_id, ctx.work_key);
        if let Err(err) = verified {
            return fail(task, "read_chapter", err, checkpoints);
        }
        let books = novel_list(ctx.root);
        let book = books
            .get("books")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                    .filter_map(|v| serde_json::from_value::<NovelBook>(v.clone()).ok())
                    .find(|b| b.id == task.book_id)
            });
        let Some(book) = book else {
            return fail(
                task,
                "read_chapter",
                "目标书籍已不存在，请重新选择".to_owned(),
                checkpoints,
            );
        };
        let Some(chapter) = book.chapters.iter().find(|c| c.id == task.chapter_id) else {
            return fail(
                task,
                "read_chapter",
                "目标章节已不存在，请重新选择".to_owned(),
                checkpoints,
            );
        };
        if chapter.content.trim().is_empty() {
            return fail(
                task,
                "read_chapter",
                "目标章节正文为空，请先在小说工作室补写".to_owned(),
                checkpoints,
            );
        }
        let chars = chapter.content.chars().count();
        let (_, canon) = build_novel_canon(&book);
        set_step(
            &mut task,
            "read_chapter",
            "completed",
            Some(format!(
                "《{}》{} · {} 字 · 已确认正史 {} 条",
                book.title,
                chapter.title,
                chars,
                canon.len()
            )),
            Some(json!({ "chapterChars": chars, "canonEntries": canon.len() })),
        );
        checkpoints.push("chapter_read".to_owned());
        if let Err(err) = ctx.stage("正在读取章节与已确认正史", &task) {
            return fail(task, "read_chapter", err, checkpoints);
        }
    }

    // 读取当前书和章节快照（续跑时用磁盘最新内容，但以任务里的快照为准做校验）
    let books = novel_list(ctx.root);
    let book = books
        .get("books")
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .filter_map(|v| serde_json::from_value::<NovelBook>(v.clone()).ok())
                .find(|b| b.id == task.book_id)
        });
    let Some(book) = book else {
        return fail(
            task,
            "read_chapter",
            "目标书籍已不存在".to_owned(),
            checkpoints,
        );
    };
    let (canon_text, canon_entries) = build_novel_canon(&book);

    // 2. 审校（模型给结构化冲突，代码校验引用）
    if !step_done(&task, "review") {
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            return PipelineOutcome {
                task,
                reply: "已停止任务，已完成的步骤保留。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        set_step(
            &mut task,
            "review",
            "running",
            Some("模型审校人物行为与时间线".to_owned()),
            None,
        );
        let _ = ctx.stage("正在检查人物行为和时间线", &task);
        let sys = "你是小说审校员。只依据「已确认正史」检查本章的人物行为、人物已知信息和时间线是否违背设定。只输出 JSON：{\"conflicts\":[{\"category\":\"character_behavior|character_knowledge|timeline|other\",\"excerpt\":\"本章原文片段（必须原样出现且只出现一次）\",\"canonIds\":[\"正史条目 id\"],\"reason\":\"为什么冲突\",\"suggestion\":\"怎么改\",\"status\":\"confirmed|needs_author|insufficient\"}]}。只有证据确凿才算 confirmed；资料不足用 insufficient，需要作者拍板用 needs_author。没有问题时 conflicts 为空数组。不要引用未列出的正史。";
        let user = format!(
            "已确认正史（只可使用这些条目）：\\n{canon_text}\\n\\n本章正文：\\n{}",
            task.source_script
        );
        let mut parsed: Option<(Vec<Value>, Vec<Value>)> = None;
        let mut last_err = String::new();
        for attempt in 1..=2 {
            if let Some(i) = step_index(&task, "review") {
                task.steps[i].attempts = attempt;
            }
            match task_model_json(ctx.root, ctx.provider_id, ctx.model, sys, &user, 3200) {
                Ok(value) => {
                    match validate_novel_conflicts(&value, &task.source_script, &canon_entries) {
                        Ok((confirmed, notes)) => {
                            parsed = Some((confirmed, notes));
                            task.conflicts = Some(value);
                            break;
                        }
                        Err(err) => last_err = err,
                    }
                }
                Err(err) => last_err = err,
            }
        }
        let Some((confirmed, notes)) = parsed else {
            return fail(task, "review", last_err, checkpoints);
        };
        set_step(
            &mut task,
            "review",
            "completed",
            Some(format!(
                "确凿冲突 {} 条，待作者/资料不足 {} 条",
                confirmed.len(),
                notes.len()
            )),
            Some(json!({ "confirmed": confirmed, "notes": notes })),
        );
        checkpoints.push("novel_reviewed".to_owned());

        // 没有确凿冲突：只交付审校结果（即使要求修订也不硬改）
        if confirmed.is_empty() {
            for id in [
                "validate_evidence",
                "revise",
                "recheck",
                "preview",
                "await_confirmation",
                "save",
                "verify",
            ] {
                if step_index(&task, id).is_some() && !step_done(&task, id) {
                    set_step(
                        &mut task,
                        id,
                        "skipped",
                        Some("没有可证实的冲突，无需改写".to_owned()),
                        None,
                    );
                }
            }
            task.status = "completed".to_owned();
            let mut reply = format!(
                "已检查《{}》{}：人物行为、人物已知信息和时间线没有发现可证实的冲突。\n\n检查范围：已确认正史 {} 条（人物/时间线/世界规则）。",
                book.title,
                task.chapter_title,
                canon_entries.len()
            );
            if !notes.is_empty() {
                reply.push_str(&format!(
                    "\n\n另有 {} 条需要作者确认或资料不足，未自动改写：",
                    notes.len()
                ));
                for n in notes.iter().take(5) {
                    reply.push_str(&format!(
                        "\n- {}：{}",
                        n.get("excerpt").and_then(|v| v.as_str()).unwrap_or(""),
                        n.get("reason").and_then(|v| v.as_str()).unwrap_or("")
                    ));
                }
            }
            let _ = ctx.persist(
                &task,
                &reply,
                "completed",
                &["打开小说工作室".to_owned()],
                None,
                None,
                &checkpoints,
            );
            return PipelineOutcome {
                task,
                reply,
                status: "completed".to_owned(),
                next: vec!["打开小说工作室".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        if task.check_only {
            for id in [
                "validate_evidence",
                "revise",
                "recheck",
                "preview",
                "await_confirmation",
                "save",
                "verify",
            ] {
                if step_index(&task, id).is_some() && !step_done(&task, id) {
                    set_step(
                        &mut task,
                        id,
                        "skipped",
                        Some("只要求检查，不生成修订稿".to_owned()),
                        None,
                    );
                }
            }
            task.status = "completed".to_owned();
            let mut reply = format!(
                "已检查《{}》{}，发现 {} 条可证实的冲突（按要求只检查，未改稿）：",
                book.title,
                task.chapter_title,
                confirmed.len()
            );
            for (i, c) in confirmed.iter().enumerate() {
                reply.push_str(&format!(
                    "\n\n{}. [{}] 原文「{}」\n依据：{}\n建议：{}",
                    i + 1,
                    c.get("category").and_then(|v| v.as_str()).unwrap_or(""),
                    c.get("excerpt").and_then(|v| v.as_str()).unwrap_or(""),
                    c.get("reason").and_then(|v| v.as_str()).unwrap_or(""),
                    c.get("suggestion").and_then(|v| v.as_str()).unwrap_or(""),
                ));
            }
            let _ = ctx.persist(
                &task,
                &reply,
                "completed",
                &["打开小说工作室".to_owned()],
                None,
                None,
                &checkpoints,
            );
            return PipelineOutcome {
                task,
                reply,
                status: "completed".to_owned(),
                next: vec!["打开小说工作室".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
    }

    let confirmed = task
        .conflicts
        .as_ref()
        .and_then(|v| v.get("conflicts").and_then(|x| x.as_array()).cloned())
        .unwrap_or_default()
        .into_iter()
        .filter(|c| {
            c.get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("confirmed")
                == "confirmed"
        })
        .collect::<Vec<_>>();

    // 3. 证据校验（记录校验通过的结果，便于中断恢复）
    if !step_done(&task, "validate_evidence") {
        set_step(
            &mut task,
            "validate_evidence",
            "completed",
            Some(format!(
                "{} 条冲突的原位引用与正史引用均有效",
                confirmed.len()
            )),
            Some(json!({ "confirmed": confirmed.len() })),
        );
        checkpoints.push("evidence_validated".to_owned());
    }

    // 4. 局部修订（最多一轮）
    if !step_done(&task, "revise") {
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            return PipelineOutcome {
                task,
                reply: "已停止任务，已完成的步骤保留。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        set_step(
            &mut task,
            "revise",
            "running",
            Some("按冲突生成局部修订".to_owned()),
            None,
        );
        let _ = ctx.stage("正在生成局部修订稿", &task);
        let sys = "你是小说局部修订编辑。只改有确凿冲突的局部段落，保持叙事视角、文风和无关内容不变。只输出 JSON：{\"changes\":[{\"before\":\"必须原样出现在原文且只出现一次的片段\",\"after\":\"修订后的内容\",\"reason\":\"对应哪条冲突\"}],\"summary\":\"改了哪些地方\"}。不要重写全章。";
        let user = format!(
            "已确认正史：\\n{canon_text}\\n\\n本章原文：\\n{}\\n\\n需要修复的冲突：\\n{}",
            task.source_script,
            json!({ "conflicts": confirmed }).to_string()
        );
        let mut result: Option<(Vec<Value>, String)> = None;
        let mut last_err = String::new();
        for attempt in 1..=2 {
            if let Some(i) = step_index(&task, "revise") {
                task.steps[i].attempts = attempt;
            }
            match task_model_json(ctx.root, ctx.provider_id, ctx.model, sys, &user, 3200) {
                Ok(value) => match validate_novel_revisions(&value, &task.source_script) {
                    Ok((changes, after)) => {
                        result = Some((changes, after));
                        task.revision = Some(value);
                        break;
                    }
                    Err(err) => last_err = err,
                },
                Err(err) => last_err = err,
            }
        }
        let Some((changes, after)) = result else {
            return fail(task, "revise", last_err, checkpoints);
        };
        task.revision_rounds = 1;
        set_step(
            &mut task,
            "revise",
            "completed",
            Some(format!("已生成 {} 处局部修订", changes.len())),
            Some(json!({ "changes": changes, "afterChars": after.chars().count() })),
        );
        checkpoints.push("novel_revised".to_owned());
    }

    let revised_text = task
        .revision
        .as_ref()
        .and_then(|v| v.get("changes").and_then(|c| c.as_array()).cloned())
        .map(|changes| {
            validate_novel_revisions(&json!({ "changes": changes }), &task.source_script)
                .map(|(_, after)| after)
                .unwrap_or_default()
        })
        .unwrap_or_default();

    // 5. 复检
    if !step_done(&task, "recheck") {
        if ctx.cancelled() {
            task.status = "cancelled".to_owned();
            return PipelineOutcome {
                task,
                reply: "已停止任务，已完成的步骤保留。".to_owned(),
                status: "cancelled".to_owned(),
                next: vec!["继续任务".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
        set_step(
            &mut task,
            "recheck",
            "running",
            Some("复检修订稿".to_owned()),
            None,
        );
        let _ = ctx.stage("正在复检修订稿", &task);
        let sys = "你是小说审校员。只依据「已确认正史」复检修订后的章节是否还有人物行为、已知信息或时间线的确凿冲突。只输出 JSON：{\"conflicts\":[{\"category\":\"character_behavior|character_knowledge|timeline|other\",\"excerpt\":\"修订后章节原文\",\"canonIds\":[\"正史 id\"],\"reason\":\"原因\",\"status\":\"confirmed|needs_author|insufficient\"}]}。没有问题时 conflicts 为空数组。";
        let user = format!("已确认正史：\\n{canon_text}\\n\\n修订后的章节：\\n{revised_text}");
        let mut list: Option<Vec<Value>> = None;
        let mut last_err = String::new();
        for attempt in 1..=2 {
            if let Some(i) = step_index(&task, "recheck") {
                task.steps[i].attempts = attempt;
            }
            match task_model_json(ctx.root, ctx.provider_id, ctx.model, sys, &user, 3000) {
                Ok(value) => {
                    match validate_novel_conflicts(&value, &revised_text, &canon_entries) {
                        Ok((confirmed2, _notes)) => {
                            list = Some(confirmed2);
                            task.conflicts = Some(
                                json!({ "conflicts": value.get("conflicts").cloned().unwrap_or(Value::Array(vec![])), "recheck": true }),
                            );
                            break;
                        }
                        Err(err) => last_err = err,
                    }
                }
                Err(err) => last_err = err,
            }
        }
        let Some(remaining) = list else {
            return fail(task, "recheck", last_err, checkpoints);
        };
        set_step(
            &mut task,
            "recheck",
            "completed",
            Some(if remaining.is_empty() {
                "复检通过".to_owned()
            } else {
                format!("复检仍有 {} 条确凿冲突", remaining.len())
            }),
            Some(json!({ "remaining": remaining })),
        );
        checkpoints.push("novel_rechecked".to_owned());
        if !remaining.is_empty() {
            task.status = "needs_attention".to_owned();
            let reply = format!(
                "修订稿复检后仍有 {} 条可证实的冲突，暂不能保存：\n\n{}",
                remaining.len(),
                issue_summary(&remaining)
            );
            let _ = ctx.persist(
                &task,
                &reply,
                "needs_attention",
                &["继续任务".to_owned(), "放弃".to_owned()],
                None,
                None,
                &checkpoints,
            );
            return PipelineOutcome {
                task,
                reply,
                status: "needs_attention".to_owned(),
                next: vec!["继续任务".to_owned(), "放弃".to_owned()],
                error: None,
                ticket: None,
                checkpoints,
            };
        }
    }

    // 6. 预览
    let changes = task
        .revision
        .as_ref()
        .and_then(|v| v.get("changes").and_then(|c| c.as_array()).cloned())
        .unwrap_or_default();
    if !step_done(&task, "preview") {
        set_step(
            &mut task,
            "preview",
            "running",
            Some("生成修订预览".to_owned()),
            None,
        );
        let _ = ctx.stage("正在生成修订预览", &task);
        let preview = novel_preview_value(&task, &revised_text, &changes, &confirmed);
        task.preview = Some(preview.clone());
        task.preview_hash = Some(short_content_hash(&[&preview.to_string()]));
        set_step(
            &mut task,
            "preview",
            "completed",
            Some("预览已生成".to_owned()),
            Some(preview),
        );
        checkpoints.push("preview_ready".to_owned());
    }

    // 7. 等待确认 + 票据
    if task.ticket_id.is_none() || !step_done(&task, "await_confirmation") {
        let preview = task.preview.clone().unwrap_or(Value::Null);
        let changes = preview
            .get("changes")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let summary = preview
            .get("summary")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_owned();
        let args = json!({
            "projectId": task.project_id,
            "workKey": task.work_key,
            "bookId": task.book_id,
            "chapterId": task.chapter_id,
            "revisionId": task.result_work_id,
            "label": format!("对话审校修订稿（{} 处）", changes.len()),
            "content": revised_text,
            "chapterHash": task.chapter_hash,
            "canonHash": task.canon_hash,
            "previewHash": task.preview_hash,
            "summary": summary,
        });
        let digest = canonical_digest(&args);
        let ticket = DialogueApprovalTicket {
            ticket_id: new_id("apr"),
            run_id: ctx.run_id.to_owned(),
            thread_id: ctx.thread_id.to_owned(),
            tool_name: "save_novel_revision".to_owned(),
            project_id: task.project_id.clone(),
            work_key: task.work_key.clone(),
            args_digest: digest,
            args_payload: args,
            target_summary: format!(
                "《{}》{} → 保存为章节修订稿《{}》",
                book.title, task.chapter_title, task.result_title
            ),
            diff_preview: format!(
                "保存方式：写入同一章节的版本记录（不改当前正文）\\n书籍：{}\\n章节：{}\\n修订：{} 处局部修改\\n预览哈希：{}",
                book.title,
                task.chapter_title,
                changes.len(),
                task.preview_hash.clone().unwrap_or_default()
            ),
            base_version: task.chapter_hash.clone(),
            estimated_cost: "免费 / 本地章节写入".to_owned(),
            expires_at: now_secs() + 3600,
            created_at: now_secs(),
            status: "pending".to_owned(),
            resolved_at: None,
            consumed_at: None,
        };
        task.ticket_id = Some(ticket.ticket_id.clone());
        set_step(
            &mut task,
            "await_confirmation",
            "waiting",
            Some("等待用户确认".to_owned()),
            None,
        );
        task.status = "awaiting_confirmation".to_owned();
        let reply = format!(
            "《{}》{} 审校完成，已生成 {} 处局部修订，请查看下方修改前后对照后确认保存。",
            book.title,
            task.chapter_title,
            changes.len()
        );
        let _ = ctx.persist(
            &task,
            &reply,
            "awaiting_confirmation",
            &["保存修订稿".to_owned(), "放弃".to_owned()],
            None,
            Some(&ticket),
            &checkpoints,
        );
        return PipelineOutcome {
            task,
            reply,
            status: "awaiting_confirmation".to_owned(),
            next: vec!["保存修订稿".to_owned(), "放弃".to_owned()],
            error: None,
            ticket: Some(ticket),
            checkpoints,
        };
    }

    let reply = "审校修订稿仍待确认；可在任务卡查看修改前后后保存。".to_owned();
    task.status = "awaiting_confirmation".to_owned();
    let _ = ctx.persist(
        &task,
        &reply,
        "awaiting_confirmation",
        &["保存修订稿".to_owned(), "放弃".to_owned()],
        None,
        None,
        &checkpoints,
    );
    PipelineOutcome {
        task,
        reply,
        status: "awaiting_confirmation".to_owned(),
        next: vec!["保存修订稿".to_owned(), "放弃".to_owned()],
        error: None,
        ticket: None,
        checkpoints,
    }
}
