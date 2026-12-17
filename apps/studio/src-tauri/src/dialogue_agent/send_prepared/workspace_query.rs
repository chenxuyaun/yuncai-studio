//! 发送主流程 · 只读查询：定位对象、项目问答、创作方案、结果核对。
//!
//! 由 `send_prepared::dialogue_agent_send_prepared` 在意图分类之后按意图分发进来。
//! 输入只读（`SendCtx`），产出写进 `TurnState`，由主流程统一落盘。
//! 每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn on_locate_object(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        user_text,
        selected_bot,
        bound_pid,
        bound_wk,
        llm_plan_opt,
        intent,
        ..
    } = cx;
    let TurnState {
        tool_calls,
        citations,
        audit_log,
        checkpoints,
        plan,
        delivery_status,
        reply_text,
        next_actions,
        ..
    } = st;
    let pid = bound_pid.as_deref().unwrap_or("");
    if pid.is_empty() {
        *delivery_status = "reply_only".to_owned();
        *reply_text = "请先选择要定位的项目，我才能在项目内解析作品和对象。".to_owned();
        next_actions.push("选择项目上下文".to_owned());
    } else {
        // 「这个/当前/这本」明确指当前绑定作品；其余让工具按标题与媒介解析，
        // 避免把「第 2 章」误绑到用户没说的作品。
        let refers_bound = ["这个", "这本", "这部", "当前", "该作品"]
            .iter()
            .any(|k| user_text.contains(k));
        let mut args = json!({ "projectId": pid, "query": user_text });
        if let Some(lp) = llm_plan_opt.as_ref() {
            if lp.selected_tool.as_deref().map(str::trim) == Some("locate_work_object") {
                let mut merged = lp.tool_args.clone().unwrap_or_else(|| json!({}));
                if let Some(m) = merged.as_object_mut() {
                    m.insert("projectId".to_owned(), json!(pid));
                    m.entry("query").or_insert_with(|| json!(user_text));
                    if refers_bound {
                        if let Some(wk) = bound_wk {
                            m.entry("workKey").or_insert_with(|| json!(wk));
                        }
                    }
                }
                if let Some(spec) = find_tool_spec("locate_work_object") {
                    if validate_tool_args(&spec, &merged).is_ok() {
                        args = merged;
                    }
                }
            }
        } else if refers_bound {
            if let Some(wk) = bound_wk {
                if let Some(m) = args.as_object_mut() {
                    m.insert("workKey".to_owned(), json!(wk));
                }
            }
        }
        let t0 = std::time::Instant::now();
        match execute_readonly_tool_for_bot(
            root,
            selected_bot.as_ref(),
            "locate_work_object",
            &args,
            bound_pid.as_deref(),
        ) {
            Ok((out, cits)) => {
                citations.extend(cits);
                tool_calls.push(DialogueToolCallRecord {
                    call_id: new_id("call"),
                    tool_name: "locate_work_object".to_owned(),
                    read_only: true,
                    args_digest: canonical_digest(&args),
                    status: "completed".to_owned(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    summary: format!("定位到 {} 个候选对象", citations.len()),
                    error: None,
                });
                audit_log.push(DialogueAuditEntry {
                    timestamp: now_secs(),
                    action: "locate_work_object".to_owned(),
                    allowed: true,
                    reason: "project_scoped_readonly".to_owned(),
                    project_id: bound_pid.clone(),
                    work_key: bound_wk.clone(),
                });
                checkpoints.push("locate_completed".to_owned());
                let resolved = out
                    .get("resolved")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                if resolved {
                    let path = out.get("path").and_then(|v| v.as_str()).unwrap_or("");
                    let obj = out.get("object").cloned().unwrap_or(Value::Null);
                    let kind = obj.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    let id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let version = obj.get("version").and_then(|v| v.as_str()).unwrap_or("");
                    *reply_text = format!(
                        "已定位到：{path}\n\n对象类型：{kind} · 稳定 ID：{id} · 版本基线：{version}\n可以从下方「引用来源」直接打开对应编辑位置。"
                    );
                } else {
                    let matches = out
                        .get("matches")
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let lines: Vec<String> = matches
                        .iter()
                        .take(10)
                        .map(|m| {
                            let label = m.get("label").and_then(|v| v.as_str()).unwrap_or("");
                            let kind = m.get("kind").and_then(|v| v.as_str()).unwrap_or("work");
                            let id = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
                            format!("- [{kind}] {label}（ID: {id}）")
                        })
                        .collect();
                    let summary = out
                        .get("summary")
                        .and_then(|v| v.as_str())
                        .unwrap_or("找到多个候选，请选择目标");
                    *reply_text = format!("{summary}\n\n{}", lines.join("\n"));
                }
                *plan = Some(DialoguePlan {
                    intent: intent.clone(),
                    summary: "在绑定项目内按稳定 ID 定位作品内部对象".to_owned(),
                    context_refs: citations.iter().map(|c| c.location.clone()).collect(),
                    estimated_impact: "无写入副作用（仅只读定位）".to_owned(),
                    steps: vec![DialoguePlanStep {
                        step_id: "step-1".to_owned(),
                        title: "定位作品与对象".to_owned(),
                        tool_name: "locate_work_object".to_owned(),
                        status: "completed".to_owned(),
                        detail: format!("返回 {} 个候选对象", citations.len()),
                    }],
                });
            }
            Err(err) => {
                tool_calls.push(DialogueToolCallRecord {
                    call_id: new_id("call"),
                    tool_name: "locate_work_object".to_owned(),
                    read_only: true,
                    args_digest: canonical_digest(&args),
                    status: "failed".to_owned(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    summary: "对象定位失败".to_owned(),
                    error: Some(err.clone()),
                });
                *delivery_status = "reply_only".to_owned();
                *reply_text = format!(
                    "没能定位到目标：{err}\n\n可以换一种说法（例如「打开第 2 章修订稿」），或先确认目标作品仍在该项目里。"
                );
                next_actions.push("补充目标作品或对象".to_owned());
            }
        }
    }
    Ok(())
}

#[inline(never)]
pub(super) fn on_project_query(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        user_text,
        selected_bot,
        bound_pid,
        bound_wk,
        llm_plan_opt,
        intent,
        ..
    } = cx;
    let TurnState {
        tool_calls,
        citations,
        audit_log,
        checkpoints,
        plan,
        delivery_status,
        reply_text,
        run_error,
        next_actions,
        ..
    } = st;
    let pid = bound_pid.as_deref().unwrap_or("");
    let is_summary_query = user_text.contains("几格")
        || user_text.contains("未完成")
        || user_text.contains("多少章")
        || user_text.contains("摘要");
    let mut tool_name = if is_summary_query {
        "inspect_work_summary".to_owned()
    } else {
        "search_project_materials".to_owned()
    };
    let mut args = if is_summary_query {
        json!({ "projectId": pid, "workKey": bound_wk.clone().unwrap_or_default() })
    } else {
        json!({ "projectId": pid, "query": user_text })
    };
    // 若模型结构化规划选定了只读白名单工具且参数合法，采用其工具与参数（强制锁定当前绑定 projectId）
    if let Some(lp) = llm_plan_opt {
        if let Some(ref sel) = lp.selected_tool {
            let sel_clean = sel.trim();
            if let Some(spec) = find_tool_spec(sel_clean) {
                if spec.read_only {
                    let mut candidate_args = lp.tool_args.clone().unwrap_or_else(|| json!({}));
                    if let Some(obj) = candidate_args.as_object_mut() {
                        obj.insert("projectId".to_owned(), json!(pid));
                        if (sel_clean == "inspect_work_summary"
                            || sel_clean == "verify_work_reopenable")
                            && !obj.contains_key("workKey")
                        {
                            if let Some(wk) = bound_wk {
                                obj.insert("workKey".to_owned(), json!(wk));
                            }
                        }
                    }
                    if validate_tool_args(&spec, &candidate_args).is_ok() {
                        tool_name = spec.name;
                        args = candidate_args;
                    } else {
                        audit_log.push(DialogueAuditEntry {
                            timestamp: now_secs(),
                            action: "llm_tool_args_rejected".to_owned(),
                            allowed: false,
                            reason: format!(
                                "模型提供的只读工具 {sel_clean} 参数校验未通过，已回退默认检索"
                            ),
                            project_id: bound_pid.clone(),
                            work_key: bound_wk.clone(),
                        });
                    }
                } else {
                    audit_log.push(DialogueAuditEntry {
                        timestamp: now_secs(),
                        action: "llm_write_tool_blocked_in_query".to_owned(),
                        allowed: false,
                        reason: format!("查询意图禁止调用写工具 {sel_clean}"),
                        project_id: bound_pid.clone(),
                        work_key: bound_wk.clone(),
                    });
                }
            }
        }
    }
    // H：自然语言里的媒介/归档/时间窗口筛选，补到本次检索参数里（不覆盖模型已给的显式参数）。
    if tool_name == "search_project_materials" {
        merge_missing_keys(&mut args, &search_filters_from_text(user_text));
    }
    let t0 = std::time::Instant::now();
    match execute_readonly_tool_for_bot(
        root,
        selected_bot.as_ref(),
        &tool_name,
        &args,
        bound_pid.as_deref(),
    ) {
        Ok((out, cits)) => {
            citations.extend(cits);
            tool_calls.push(DialogueToolCallRecord {
                call_id: new_id("call"),
                tool_name: tool_name.clone(),
                read_only: true,
                args_digest: canonical_digest(&args),
                status: "completed".to_owned(),
                duration_ms: t0.elapsed().as_millis() as u64,
                summary: format!("命中 {} 条项目内资料", citations.len()),
                error: None,
            });
            audit_log.push(DialogueAuditEntry {
                timestamp: now_secs(),
                action: tool_name.clone(),
                allowed: true,
                reason: "project_scoped_readonly".to_owned(),
                project_id: bound_pid.clone(),
                work_key: bound_wk.clone(),
            });
            checkpoints.push("readonly_tool_completed".to_owned());
            let summary = out
                .get("summary")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(s) = summary {
                *reply_text = if citations.is_empty() {
                    s.to_owned()
                } else {
                    format!("已核查当前项目资料：\n{s}")
                };
            } else if citations.is_empty() {
                let project_label = load_projects_from_disk(root)
                    .into_iter()
                    .find(|p| p.project_id == pid)
                    .map(|p| p.name)
                    .unwrap_or_else(|| pid.to_owned());
                *reply_text = format!(
                    "已在当前绑定项目「{project_label}」内检索，但未找到匹配资料。\n\n以下为基于通用创作经验的模型推断（非本项目已有正史）：\n可以在对应工作区补充或关联作品后重试。"
                );
            } else {
                let lines: Vec<String> = citations
                    .iter()
                    .take(6)
                    .map(|c| format!("- 《{}》({}): {}", c.title, c.location, c.excerpt))
                    .collect();
                *reply_text = format!("在当前绑定项目内检索到以下资料：\n{}", lines.join("\n"));
            }
            if let Some(total) = out.get("total").and_then(|v| v.as_u64()) {
                if total > citations.len() as u64 {
                    if let Some(next) = out.get("nextCursor").and_then(|v| v.as_str()) {
                        reply_text.push_str(&format!(
                            "\n\n共 {total} 条，本轮显示 {} 条；下一页 cursor={next}。可继续按媒介或时间筛选。",
                            citations.len()
                        ));
                    }
                }
            }
            *plan = Some(DialoguePlan {
                intent: intent.clone(),
                summary: "在绑定项目范围内执行只读检索并核对引用".to_owned(),
                context_refs: citations.iter().map(|c| c.location.clone()).collect(),
                estimated_impact: "无写入副作用（仅只读查询）".to_owned(),
                steps: vec![DialoguePlanStep {
                    step_id: "step-1".to_owned(),
                    title: find_tool_spec(&tool_name)
                        .map(|s| s.title)
                        .unwrap_or_else(|| tool_name.clone()),
                    tool_name: tool_name.clone(),
                    status: "completed".to_owned(),
                    detail: format!("返回 {} 条引用", citations.len()),
                }],
            });
        }
        Err(err) => {
            tool_calls.push(DialogueToolCallRecord {
                call_id: new_id("call"),
                tool_name: tool_name.clone(),
                read_only: true,
                args_digest: canonical_digest(&args),
                status: "failed".to_owned(),
                duration_ms: t0.elapsed().as_millis() as u64,
                summary: "只读工具执行失败".to_owned(),
                error: Some(err.clone()),
            });
            audit_log.push(DialogueAuditEntry {
                timestamp: now_secs(),
                action: tool_name,
                allowed: false,
                reason: err.clone(),
                project_id: bound_pid.clone(),
                work_key: bound_wk.clone(),
            });
            *delivery_status = "failed".to_owned();
            *run_error = Some(err.clone());
            *reply_text = format!("查询未能完成：{err}");
            next_actions.push("检查项目与作品归属".to_owned());
        }
    }
    Ok(())
}

#[inline(never)]
pub(super) fn on_creative_plan(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        bound_pid,
        bound_wk,
        llm_plan_opt,
        ..
    } = cx;
    let TurnState {
        checkpoints,
        plan,
        reply_text,
        ..
    } = st;
    let pid = bound_pid.as_deref().unwrap_or("未绑定");
    let works = bound_pid
        .as_deref()
        .map(|p| scoped_works_for_project(root, p))
        .unwrap_or_default();
    let p = build_medium_creative_plan(
        pid,
        bound_wk.as_deref(),
        &works,
        llm_plan_opt
            .as_ref()
            .and_then(|lp| lp.plan_summary.as_deref()),
    );
    let refs = p.context_refs.clone();
    *plan = Some(p);
    *reply_text = format!(
        "已为你制定创作计划（仅规划，未执行任何写入）。\n引用上下文：{}\n如需执行其中写入步骤，请明确指定目标作品并发起执行确认。",
        if refs.is_empty() {
            "暂无关联作品".to_owned()
        } else {
            refs.join("、")
        }
    );
    checkpoints.push("plan_created".to_owned());
    Ok(())
}

#[inline(never)]
pub(super) fn on_result_check(cx: SendCtx<'_>, st: &mut TurnState) -> Result<(), String> {
    let SendCtx {
        root,
        selected_bot,
        bound_pid,
        bound_wk,
        ..
    } = cx;
    let TurnState {
        tool_calls,
        citations,
        audit_log,
        delivery_status,
        reply_text,
        run_error,
        ..
    } = st;
    let t0 = std::time::Instant::now();
    if let (Some(pid), Some(wk)) = (bound_pid.as_deref(), bound_wk.as_deref()) {
        let args = json!({ "projectId": pid, "workKey": wk });
        match execute_readonly_tool_for_bot(
            root,
            selected_bot.as_ref(),
            "verify_work_reopenable",
            &args,
            Some(pid),
        ) {
            Ok((out, cits)) => {
                citations.extend(cits);
                *delivery_status = "artifact_verified".to_owned();
                let vt = out
                    .get("versionToken")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                *reply_text =
                    format!("结果核验通过：作品 {wk} 已持久化且可重新打开（当前版本 {vt}）。");
                tool_calls.push(DialogueToolCallRecord {
                    call_id: new_id("call"),
                    tool_name: "verify_work_reopenable".to_owned(),
                    read_only: true,
                    args_digest: canonical_digest(&args),
                    status: "completed".to_owned(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    summary: "作品可重新打开核验通过".to_owned(),
                    error: None,
                });
                audit_log.push(DialogueAuditEntry {
                    timestamp: now_secs(),
                    action: "verify_work_reopenable".to_owned(),
                    allowed: true,
                    reason: "reopenable_verified".to_owned(),
                    project_id: Some(pid.to_owned()),
                    work_key: Some(wk.to_owned()),
                });
            }
            Err(err) => {
                *delivery_status = "failed".to_owned();
                *run_error = Some(err.clone());
                *reply_text = format!("结果核验未通过：{err}");
                tool_calls.push(DialogueToolCallRecord {
                    call_id: new_id("call"),
                    tool_name: "verify_work_reopenable".to_owned(),
                    read_only: true,
                    args_digest: canonical_digest(&args),
                    status: "failed".to_owned(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    summary: "作品可重新打开核验失败".to_owned(),
                    error: Some(err.clone()),
                });
                audit_log.push(DialogueAuditEntry {
                    timestamp: now_secs(),
                    action: "verify_work_reopenable".to_owned(),
                    allowed: false,
                    reason: err,
                    project_id: Some(pid.to_owned()),
                    work_key: Some(wk.to_owned()),
                });
            }
        }
    } else {
        let args = json!({ "projectId": bound_pid.clone().unwrap_or_default() });
        match execute_readonly_tool_for_bot(
            root,
            selected_bot.as_ref(),
            "check_task_status",
            &args,
            bound_pid.as_deref(),
        ) {
            Ok((out, _)) => {
                let count = out.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
                *reply_text = format!(
                    "当前共检索到 {count} 条任务记录。如需核验特定作品可重新打开状态，请同时选择目标作品。"
                );
                tool_calls.push(DialogueToolCallRecord {
                    call_id: new_id("call"),
                    tool_name: "check_task_status".to_owned(),
                    read_only: true,
                    args_digest: canonical_digest(&args),
                    status: "completed".to_owned(),
                    duration_ms: t0.elapsed().as_millis() as u64,
                    summary: format!("检索到 {count} 条任务记录"),
                    error: None,
                });
            }
            Err(err) => {
                *delivery_status = "failed".to_owned();
                *run_error = Some(err.clone());
                *reply_text = format!("任务状态查询失败：{err}");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod project_query_tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("yuncai-pq-{}-{}", name, new_id("t")));
        std::fs::create_dir_all(dir.join("workspace")).unwrap();
        dir
    }

    fn seed_project(root: &Path, name: &str) -> String {
        let created = projects_create(root, Some(name)).unwrap();
        created["project"]["projectId"].as_str().unwrap().to_owned()
    }

    fn run_query(
        root: &Path,
        project_id: &str,
        user_text: &str,
        llm_plan: Option<LlmPlanOutput>,
    ) -> TurnState {
        let run_id = "run-test".to_owned();
        let msg_id = "msg-test".to_owned();
        let selected_model = "test-model".to_owned();
        let effective_skill = None;
        let selected_bot = None;
        let handoff_parent_run_id = None;
        let bound_pid = Some(project_id.to_owned());
        let bound_wk = None;
        let vision_images = Vec::new();
        let intent = "project_query".to_owned();
        let pipeline_clarify = None;
        let cx = SendCtx {
            root,
            thread_id: "thd-test",
            user_text,
            provider_id: None,
            use_knowledge: false,
            offline_mode: true,
            run_id: &run_id,
            msg_id: &msg_id,
            stream_ctx: None,
            started: std::time::Instant::now(),
            selected_model: &selected_model,
            effective_skill: &effective_skill,
            selected_bot: &selected_bot,
            handoff_parent_run_id: &handoff_parent_run_id,
            handoff_depth: 0,
            bound_pid: &bound_pid,
            bound_wk: &bound_wk,
            vision_images: &vision_images,
            llm_plan_opt: &llm_plan,
            intent: &intent,
            pipeline_clarify: &pipeline_clarify,
        };
        let mut st = TurnState {
            tool_calls: Vec::new(),
            citations: Vec::new(),
            audit_log: Vec::new(),
            checkpoints: Vec::new(),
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
        on_project_query(cx, &mut st).unwrap();
        st
    }

    #[test]
    fn empty_project_memory_uses_tool_summary() {
        let root = temp_root("empty-mem");
        let pid = seed_project(&root, "星海项目");
        let plan = LlmPlanOutput {
            intent: "project_query".to_owned(),
            clarify_question: None,
            plan_summary: None,
            selected_tool: Some("list_project_memory".to_owned()),
            tool_args: Some(json!({ "projectId": pid })),
            handoff_bot_id: None,
            handoff_task: None,
        };
        let st = run_query(&root, &pid, "这个项目之前记了什么设定？", Some(plan));
        assert!(st.citations.is_empty());
        assert_eq!(st.tool_calls[0].tool_name, "list_project_memory");
        assert_eq!(st.reply_text, "当前项目还没有已保存的项目记忆。");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn empty_work_summary_uses_tool_summary() {
        let root = temp_root("empty-works");
        let pid = seed_project(&root, "空白项目");
        let st = run_query(&root, &pid, "这个项目现在有多少章摘要？", None);
        assert!(st.citations.is_empty());
        assert_eq!(st.tool_calls[0].tool_name, "inspect_work_summary");
        assert_eq!(st.reply_text, "当前项目下暂未关联任何作品。");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn empty_material_search_keeps_fallback_reply() {
        let root = temp_root("empty-search");
        let pid = seed_project(&root, "测试项目");
        let st = run_query(&root, &pid, "查询不存在的量子物理设定", None);
        assert!(st.citations.is_empty());
        assert_eq!(st.tool_calls[0].tool_name, "search_project_materials");
        assert!(
            st.reply_text
                .contains("已在当前绑定项目「测试项目」内检索，但未找到匹配资料。"),
            "reply={}",
            st.reply_text
        );
        assert!(
            st.reply_text
                .contains("以下为基于通用创作经验的模型推断（非本项目已有正史）"),
            "reply={}",
            st.reply_text
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
