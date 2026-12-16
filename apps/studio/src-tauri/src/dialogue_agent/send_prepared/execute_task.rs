//! 发送主流程 · 执行任务：选定作品 → 按媒介映射写工具 → 生成审批票据。
//!
//! 由 `send_prepared::dialogue_agent_send_prepared` 在意图分类之后按意图分发进来。
//! 输入只读（`SendCtx`），产出写进 `TurnState`，由主流程统一落盘。
//! 每个函数 `#[inline(never)]`，防止 LLVM 把它们内联回一个巨型函数。

use super::*;

#[inline(never)]
pub(super) fn on_execute_task(
    cx: SendCtx<'_>,
    st: &mut TurnState,
) -> Result<(), String> {
    let SendCtx { root, thread_id, user_text, run_id, selected_bot, bound_pid, bound_wk, llm_plan_opt, intent, .. } = cx;
    let TurnState { audit_log, checkpoints, plan, pending_ticket, delivery_status, reply_text, next_actions, .. } = st;
    let pid = bound_pid.as_deref().unwrap_or("");
    let works = scoped_works_for_project(root, pid);

    if user_text.contains("删除")
        || user_text.contains("清空")
        || user_text.contains("覆盖")
    {
        *delivery_status = "reply_only".to_owned();
        *reply_text = "对话助手默认禁止执行删除、清空或直接覆盖已有作品的高风险操作；请前往对应创作模块手动操作，或改用「新增草稿/版本快照」指令。".to_owned();
        audit_log.push(DialogueAuditEntry {
            timestamp: now_secs(),
            action: "destructive_op_blocked".to_owned(),
            allowed: false,
            reason: "对话通道不允许直接删除或覆盖已有作品".to_owned(),
            project_id: bound_pid.clone(),
            work_key: bound_wk.clone(),
        });
    } else if bound_wk.is_none() && works.len() > 1 {
        *delivery_status = "reply_only".to_owned();
        let choices: Vec<String> = works
            .iter()
            .take(6)
            .map(|w| format!("[{}] {}", w.medium, w.title))
            .collect();
        *reply_text = format!(
            "当前项目下有 {} 个关联作品（{}），为避免误写入错误作品，请先在上方「目标作品」下拉框中明确选择要操作的作品。",
            works.len(),
            choices.join("、")
        );
        next_actions.push("选择目标作品".to_owned());
    } else {
        let target_work = bound_wk
            .as_deref()
            .and_then(|wk| works.iter().find(|w| w.work_key == wk))
            .or_else(|| {
                if works.len() == 1 {
                    works.first()
                } else {
                    None
                }
            });

        if let Some(w) = target_work {
            let is_image_gen = user_text.contains("生图")
                || user_text.contains("生成图")
                || user_text.contains("出图")
                || user_text.contains("绘制");

            // 若模型结构化规划指定了 selectedTool，校验其属于写工具且与当前作品媒介兼容
            let mut llm_tool_mismatch: Option<String> = None;
            if let Some(lp) = llm_plan_opt {
                if let Some(ref sel) = lp.selected_tool {
                    let sel_clean = sel.trim();
                    if !sel_clean.is_empty() {
                        match find_tool_spec(sel_clean) {
                            Some(spec)
                                if !spec.read_only
                                    && (spec.media_scope == "all"
                                        || spec
                                            .media_scope
                                            .split('|')
                                            .any(|m| m.trim() == w.medium)) => {}
                            Some(spec) => {
                                llm_tool_mismatch = Some(format!(
                                    "规划选择的工具「{}」({}) 与当前绑定作品媒介（{}）不匹配，请确认目标作品或重新描述需求。",
                                    spec.title, spec.media_scope, w.medium
                                ));
                                audit_log.push(DialogueAuditEntry {
                                    timestamp: now_secs(),
                                    action: "llm_execute_tool_mismatch".to_owned(),
                                    allowed: false,
                                    reason: format!(
                                        "工具 {sel_clean} 与媒介 {} 不兼容",
                                        w.medium
                                    ),
                                    project_id: bound_pid.clone(),
                                    work_key: Some(w.work_key.clone()),
                                });
                            }
                            None => {
                                llm_tool_mismatch = Some(format!(
                                    "规划选择了未注册工具「{sel_clean}」，已拦截。"
                                ));
                            }
                        }
                    }
                }
            }

            let mut param_clarify_err: Option<String> = llm_tool_mismatch;
            let mapped = if param_clarify_err.is_some() {
                None
            } else {
                match w.medium.as_str() {
                "drawing" => Some((
                    "render_drawing_animation",
                    json!({
                        "projectId": pid,
                        "workKey": w.work_key,
                    }),
                    format!("绘制动画《{}》({})", w.title, w.work_key),
                    "+ 按现有笔触与参数渲染 mp4，并把成片记回工程版本".to_owned(),
                    "免费 / 本地 ffmpeg 渲染",
                )),
                "image" =>
                    map_image(user_text, pid, w)?,
                "comic" =>
                    map_comic(root, user_text, llm_plan_opt, pid, w, &mut param_clarify_err)?,
                "image-studio"
                        if ["形状", "矩形", "圆形", "椭圆", "线条"]
                            .iter()
                            .any(|k| user_text.contains(k))
                        && !is_image_gen =>
                    map_image_studio_shape(root, user_text, llm_plan_opt, pid, w)?,
                "image-studio"
                        if ["文字", "标题", "文案"]
                            .iter()
                            .any(|k| user_text.contains(k))
                        && !is_image_gen =>
                    map_image_studio_text(root, user_text, llm_plan_opt, pid, w)?,
                    "image-studio" if is_image_gen =>
                        map_image_studio_generate(user_text, pid, w, &mut param_clarify_err)?,
                "image-studio"
                    if ["导出", "PNG", "png", "图片", "海报"]
                        .iter()
                        .any(|k| user_text.contains(k))
                        && user_text.contains("导出") =>
                    map_image_studio_export(root, pid, w, &mut param_clarify_err)?,
                "image-studio" => Some((
                    "create_design_snapshot",
                    json!({
                        "projectId": pid,
                        "workKey": w.work_key,
                        "label": format!("对话快照: {}", user_text.chars().take(24).collect::<String>()),
                    }),
                    format!("设计工程《{}》({})", w.title, w.work_key),
                    format!("+ 创建版本快照（基线 {}）", w.version_token),
                    "免费 / 本地持久化写入",
                )),
                "character" =>
                    map_character(root, user_text, pid, w, &mut param_clarify_err)?,
                "video-project" =>
                    map_video_project(root, user_text, llm_plan_opt, pid, w, &mut param_clarify_err)?,
                "music" =>
                    map_music(root, user_text, llm_plan_opt, pid, w, &mut param_clarify_err)?,
                "novel" =>
                    map_novel(user_text, llm_plan_opt, pid, w)?,
                _ => None,
                }
            };

            if let Some((
                tool_name,
                args_payload,
                target_summary,
                diff_preview,
                cost_hint,
            )) = mapped
            {
                ensure_bot_dialogue_tool_allowed(
                    selected_bot.as_ref(),
                    tool_name,
                )?;
                let now = now_secs();
                let ticket = DialogueApprovalTicket {
                    ticket_id: new_id("apr"),
                    run_id: run_id.clone(),
                    thread_id: thread_id.to_owned(),
                    tool_name: tool_name.to_owned(),
                    project_id: pid.to_owned(),
                    work_key: w.work_key.clone(),
                    args_digest: canonical_digest(&args_payload),
                    args_payload,
                    target_summary: target_summary.clone(),
                    diff_preview: diff_preview.clone(),
                    base_version: w.version_token.clone(),
                    estimated_cost: cost_hint.to_owned(),
                    expires_at: now + 1800,
                    created_at: now,
                    status: "pending".to_owned(),
                    resolved_at: None,
                    consumed_at: None,
                };
                *pending_ticket = Some(ticket.clone());
                *delivery_status = "awaiting_approval".to_owned();
                *plan = Some(DialoguePlan {
                    intent: intent.clone(),
                    summary: format!("等待确认对 {target_summary} 执行 {tool_name}"),
                    context_refs: vec![w.work_key.clone()],
                    estimated_impact: diff_preview.clone(),
                    steps: vec![
                        DialoguePlanStep {
                            step_id: "step-1".to_owned(),
                            title: "人工确认写入目标与版本基线".to_owned(),
                            tool_name: tool_name.to_owned(),
                            status: "awaiting_approval".to_owned(),
                            detail: format!("基线版本 {}", w.version_token),
                        },
                        DialoguePlanStep {
                            step_id: "step-2".to_owned(),
                            title: "执行写入并核验可重新打开".to_owned(),
                            tool_name: "verify_work_reopenable".to_owned(),
                            status: "pending".to_owned(),
                            detail: "确认后执行".to_owned(),
                        },
                    ],
                });
                *reply_text = format!(
                    "已生成待确认操作方案（尚未修改任何数据）：\n- 目标：{target_summary}\n- 基线版本：{}\n- 变更预览：{diff_preview}\n请在下方审批卡点击「确认执行」或「拒绝」。",
                    w.version_token
                );
                *next_actions = vec!["确认执行".to_owned(), "拒绝".to_owned()];
                checkpoints.push("awaiting_approval".to_owned());
            } else if let Some(clarify) = param_clarify_err {
                *delivery_status = "reply_only".to_owned();
                *reply_text = clarify;
                next_actions.push("补充生图比例与张数".to_owned());
            } else {
                *delivery_status = "reply_only".to_owned();
                *reply_text = format!(
                    "作品《{}》({}) 当前仅支持只读查询与核验，暂未开放对话写入工具；请前往对应模块编辑器中进行修改。",
                    w.title, w.medium
                );
            }
        } else {
            *delivery_status = "reply_only".to_owned();
            *reply_text = format!(
                "当前项目 {pid} 下没有可写入的目标作品。请先在对应创作模块创建一个作品并关联到本项目。"
            );
        }
    }
    Ok(())
}

/// 媒介映射的结果：(工具名, 参数, 目标摘要, 改动预览, 费用说明)。
type MappedTool<'a> = (&'a str, Value, String, String, &'a str);

#[inline(never)]
fn map_image<'a>(
    user_text: &'a str,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
            if looks_like_local_motion(user_text) {
            Some((
                "create_local_motion_project",
                json!({
                    "projectId": pid,
                    "workKey": w.work_key,
                    "instruction": user_text,
                }),
                format!("生图《{}》({})", w.title, w.work_key),
                "+ 锁定原图像素作为静态底图，仅在指定局部对象叠加运动，生成可重开编辑的局部动效工程与 MP4".to_owned(),
                "免费 / 本地 FFmpeg 锁底图渲染",
            ))
            } else if ["绘制动画", "笔触", "动画"]
                .iter()
                .any(|k| user_text.contains(k))
            {
            Some((
                "create_drawing_from_image",
                json!({
                    "projectId": pid,
                    "sourceWorkKey": w.work_key,
                    "drawingId": format!("draw-{}", &sha256_hex(&format!("{}|{}", pid, w.work_key))[..12]),
                    "title": format!("{} · 绘制动画", w.title),
                    "sourceHash": w.version_token.clone(),
                }),
                format!("生图《{}》({})", w.title, w.work_key),
                "+ 按参考图生成笔触，新建可编辑绘制动画工程".to_owned(),
                "免费 / 本地工程写入",
            ))
            } else if ["设计", "画布", "图层", "海报"]
                .iter()
                .any(|k| user_text.contains(k))
            {
            let source_hash = w.version_token.clone();
            Some((
                "create_design_from_image",
                json!({
                    "projectId": pid,
                    "sourceWorkKey": w.work_key,
                    "docId": format!("doc-{}", &sha256_hex(&format!("{}|{}", pid, w.work_key))[..12]),
                    "title": format!("{} · 设计草稿", w.title),
                    "sourceHash": source_hash,
                }),
                format!("生图《{}》({})", w.title, w.work_key),
                    "+ 新建设计工程，把这张生图作为图片图层并记录来源"
                        .to_owned(),
                "免费 / 本地工程写入",
            ))
            } else if ["视频", "短片", "成片"]
                .iter()
                .any(|k| user_text.contains(k))
            {
            let source_hash = w.version_token.clone();
            Some((
                "create_video_from_image",
                json!({
                    "projectId": pid,
                    "sourceWorkKey": w.work_key,
                    "videoId": format!("vidp-{}", &sha256_hex(&format!("{}|{}", pid, w.work_key))[..12]),
                    "title": format!("{} · 视频草稿", w.title),
                    "sourceHash": source_hash,
                }),
                format!("生图《{}》({})", w.title, w.work_key),
                    "+ 新建视频工程，把这张生图作为首个片段并记录来源"
                        .to_owned(),
                "免费 / 本地工程写入",
            ))
        } else {
            None
        }
    })
}

#[inline(never)]
fn map_comic<'a>(
    root: &'a Path,
    user_text: &'a str,
    llm_plan_opt: &'a Option<LlmPlanOutput>,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
    param_clarify_err: &mut Option<String>,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
        let comic_now = comic_list(root)
            .get("projects")
            .and_then(|v| v.as_array())
            .and_then(|arr| {
                arr.iter()
                        .filter_map(|c| {
                            serde_json::from_value::<ComicProject>(c.clone())
                                .ok()
                        })
                    .find(|c| c.id == w.id)
            });
        let comic_hash = comic_now.as_ref().map(comic_panels_hash);
        if looks_like_comic_pages_export(user_text) {
            let pages = pages_from_text(user_text);
            if pages.is_empty() {
                *param_clarify_err = Some(
                    "请说明要导出哪几页（例如「把前两页导出为图片」或「导出第 2 页」）".to_owned(),
                );
                None
            } else {
                Some((
                    "export_comic_pages",
                    json!({
                        "projectId": pid,
                        "workKey": w.work_key,
                        "comicHash": comic_hash.clone().unwrap_or_default(),
                        "pages": pages,
                        "panelsPerPage": 4,
                    }),
                    format!("漫画《{}》({})", w.title, w.work_key),
                        format!(
                            "+ 按分页与格序渲染 PNG：第 {} 页（每页 4 格，含对白）",
                            pages
                                .iter()
                                .map(|p| p.to_string())
                                .collect::<Vec<_>>()
                                .join("、")
                        ),
                    "免费 / 本地图片合成",
                ))
            }
        } else if looks_like_comic_panel_regen(user_text) {
            let page = ordinal_after_di(user_text, &['页']);
            let panel_no = ordinal_after_di(user_text, &['格']);
            let target_index = match (page, panel_no) {
                    (Some(p), Some(n)) => {
                        Some((p.saturating_sub(1) as usize) * 4 + n as usize)
                    }
                (None, Some(n)) => Some(n as usize),
                _ => None,
            };
            match comic_now.as_ref().and_then(|comic| {
                    let panel = target_index.and_then(|i| {
                        comic.panels.iter().find(|p| p.index == i)
                    })?;
                let (ratio, long_edge) = panel
                    .image_path
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .and_then(|p| image::open(p).ok())
                    .map(|img| {
                        let (iw, ih) = img.dimensions();
                            (
                                ratio_label_for_dims(iw, ih),
                                iw.max(ih).clamp(256, 2048),
                            )
                    })
                    .unwrap_or(("1:1", 1024));
                Some((panel, ratio, long_edge))
            }) {
                Some((panel, ratio, long_edge)) => Some((
                    "generate_comic_panel_image",
                    json!({
                        "projectId": pid,
                        "workKey": w.work_key,
                        "comicHash": comic_hash.clone().unwrap_or_default(),
                        "panelId": panel.id,
                        "prompt": user_text,
                        "ratio": ratio,
                        "longEdge": long_edge,
                    }),
                    format!("漫画《{}》第 {} 格", w.title, panel.index),
                        format!(
                            "+ 按该格描述与工程画风提交生图任务（其他格不动）：{}",
                            user_text.chars().take(80).collect::<String>()
                        ),
                    "按生图模型配额计费 / 异步 Worker 任务",
                )),
                None => {
                    *param_clarify_err = Some(
                            "请说明要重画哪一格（例如「重画第 2 页第 3 格」）"
                                .to_owned(),
                    );
                    None
                }
            }
        } else if ["导出", "分镜稿", "markdown", "Markdown"]
            .iter()
            .any(|k| user_text.contains(k))
        {
            Some((
                "export_comic_storyboard",
                json!({ "projectId": pid, "workKey": w.work_key }),
                format!("漫画《{}》({})", w.title, w.work_key),
                    "+ 导出 Markdown 分镜（标题 + 每格镜头/描述/对白）"
                        .to_owned(),
                "免费 / 本地文本导出",
            ))
        } else {
        let edit_panel = ["对白", "台词", "描述", "镜头", "第"]
            .iter()
            .any(|k| user_text.contains(k))
            && user_text.contains("格");
        if edit_panel {
                    let comic_id =
                        w.work_key.strip_prefix("comic:").unwrap_or("");
            let page_ord = ordinal_after_di(user_text, &['页']);
            let panel_ord = ordinal_after_di(user_text, &['格']);
            let index = llm_plan_opt
                .as_ref()
                .and_then(|p| p.tool_args.as_ref())
                .and_then(|a| a.get("panelIndex"))
                .and_then(|v| v.as_u64())
                .map(|v| v as usize)
                .or_else(|| match (page_ord, panel_ord) {
                            (Some(page), Some(panel)) => Some(
                                (page.saturating_sub(1) as usize) * 4
                                    + panel as usize,
                            ),
                    (_, Some(panel)) => Some(panel as usize),
                    _ => first_number(user_text),
                });
            comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                                .filter_map(|c| {
                                    serde_json::from_value::<ComicProject>(
                                        c.clone(),
                                    )
                                    .ok()
                                })
                        .find(|c| c.id == comic_id)
                })
                .and_then(|comic| {
                            let panel = index.and_then(|i| {
                                comic.panels.iter().find(|p| p.index == i)
                            })?;
                    let dialogue = llm_plan_opt
                        .as_ref()
                        .and_then(|p| p.tool_args.as_ref())
                        .and_then(|a| a.get("dialogue"))
                        .and_then(|v| v.as_str())
                        .map(str::to_owned)
                                .unwrap_or_else(|| {
                                    quoted_segment(user_text)
                                        .unwrap_or_else(|| user_text.to_owned())
                                });
                            let dialogue_preview =
                                dialogue.chars().take(80).collect::<String>();
                    Some((
                        "update_comic_panel",
                        json!({
                            "projectId": pid,
                            "workKey": w.work_key,
                            "panelId": panel.id,
                            "comicHash": comic_panels_hash(&comic),
                            "dialogue": dialogue,
                        }),
                                format!(
                                    "漫画《{}》第 {} 格",
                                    w.title, panel.index
                                ),
                        format!("+ 修改对白：{dialogue_preview}"),
                        "免费 / 本地持久化写入",
                    ))
                })
        } else {
            Some((
                "create_comic_storyboard_draft",
                json!({
                    "projectId": pid,
                    "workKey": w.work_key,
                    "shot": "对话新增分格草稿",
                    "description": user_text,
                }),
                format!("漫画《{}》({})", w.title, w.work_key),
                        format!(
                            "+ 新增分格草稿：{}",
                            user_text.chars().take(100).collect::<String>()
                        ),
                "免费 / 本地持久化写入",
            ))
        }
        }
    })
}

#[inline(never)]
fn map_image_studio_shape<'a>(
    root: &'a Path,
    user_text: &'a str,
    llm_plan_opt: &'a Option<LlmPlanOutput>,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
        let doc_id = w.work_key.strip_prefix("image-studio:").unwrap_or("");
            design_db::load_document(root, doc_id)
                .ok()
                .flatten()
                .map(|doc| {
            let mut args = json!({
                "projectId": pid,
                "workKey": w.work_key,
                "docHash": short_content_hash(&[&doc.doc_json]),
            });
                    for key in [
                        "shapeKind",
                        "fill",
                        "x",
                        "y",
                        "width",
                        "height",
                        "cornerRadius",
                        "stroke",
                        "strokeWidth",
                    ] {
                if let Some(v) = llm_plan_opt
                    .as_ref()
                    .and_then(|p| p.tool_args.as_ref())
                    .and_then(|a| a.get(key))
                    .cloned()
                {
                    args[key] = v;
                }
            }
            (
                "add_design_shape_node",
                args,
                format!("设计工程《{}》({})", w.title, w.work_key),
                        format!(
                            "+ 追加形状图层：{}",
                            user_text.chars().take(80).collect::<String>()
                        ),
                "免费 / 本地图层写入",
            )
        })
    })
}

#[inline(never)]
fn map_image_studio_text<'a>(
    root: &'a Path,
    user_text: &'a str,
    llm_plan_opt: &'a Option<LlmPlanOutput>,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
        let doc_id = w.work_key.strip_prefix("image-studio:").unwrap_or("");
            design_db::load_document(root, doc_id)
                .ok()
                .flatten()
                .map(|doc| {
            let text = llm_plan_opt
                .as_ref()
                .and_then(|p| p.tool_args.as_ref())
                .and_then(|a| a.get("text"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| user_text.to_owned());
            let doc_hash = short_content_hash(&[&doc.doc_json]);
            (
                "add_design_text_node",
                json!({
                    "projectId": pid,
                    "workKey": w.work_key,
                    "text": text,
                    "docHash": doc_hash,
                }),
                format!("设计工程《{}》({})", w.title, w.work_key),
                        format!(
                            "+ 追加文字图层：{}",
                            text.chars().take(80).collect::<String>()
                        ),
                "免费 / 本地图层写入",
            )
        })
    })
}

#[inline(never)]
fn map_image_studio_generate<'a>(
    user_text: &'a str,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
    param_clarify_err: &mut Option<String>,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
            match parse_image_gen_params(user_text) {
        Ok(img_params) => Some((
            "submit_image_generation_task",
            json!({
                "projectId": pid,
                "workKey": w.work_key,
                "prompt": user_text,
                "ratio": img_params.ratio,
                "count": img_params.count,
                "longEdge": img_params.long_edge,
            }),
            format!("设计工程《{}》({})", w.title, w.work_key),
            format!(
                "+ 提交异步生图任务：比例 {} · {} 张 · 长边 {}px · {}",
                img_params.ratio,
                img_params.count,
                img_params.long_edge,
                user_text.chars().take(80).collect::<String>()
            ),
            "按生图模型配额计费 / 异步 Worker 任务",
        )),
        Err(msg) => {
            *param_clarify_err = Some(msg);
            None
        }
            }
    })
}

#[inline(never)]
fn map_image_studio_export<'a>(
    root: &'a Path,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
    param_clarify_err: &mut Option<String>,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
        match design_db::load_document(root, &w.id)? {
            Some(doc) => {
                let doc_hash = short_content_hash(&[&doc.doc_json]);
                    let value: Value = serde_json::from_str(&doc.doc_json)
                        .unwrap_or(Value::Null);
                    let canvas = value
                        .get("canvas")
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    let cw = canvas
                        .get("width")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(1024);
                    let ch = canvas
                        .get("height")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(1024);
                Some((
                    "export_design_png",
                    json!({
                        "projectId": pid,
                        "workKey": w.work_key,
                        "docHash": doc_hash,
                    }),
                    format!("设计工程《{}》({})", w.title, w.work_key),
                        format!(
                            "+ 按确认版本渲染 PNG（{cw}×{ch}），核验文件可读并回传产物"
                        ),
                    "免费 / 本地渲染导出",
                ))
            }
            None => {
                    *param_clarify_err = Some(format!(
                        "找不到设计工程《{}》，可能已被删除",
                        w.title
                    ));
                None
            }
        }
    })
}

#[inline(never)]
fn map_character<'a>(
    root: &'a Path,
    user_text: &'a str,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
    param_clarify_err: &mut Option<String>,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
            let wants_image =
                ["头像", "三视图", "正侧背", "立绘", "插画", "角色图"]
            .iter()
            .any(|k| user_text.contains(k));
        if wants_image {
                let output_type = if user_text.contains("三视图")
                    || user_text.contains("正侧背")
                {
                "turnaround"
                } else if user_text.contains("插画")
                    || user_text.contains("立绘")
                    || user_text.contains("全身")
                {
                "illustration"
            } else {
                "avatar"
            };
            let card = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                            .filter_map(|c| {
                                serde_json::from_value::<CharacterCard>(
                                    c.clone(),
                                )
                                .ok()
                            })
                        .find(|c| c.id == w.id)
                });
            match card {
                Some(card) => {
                    let ratio = match output_type {
                        "turnaround" => "16:9",
                        "illustration" => "3:4",
                        _ => "1:1",
                    };
                        let long_edge = if output_type == "turnaround" {
                            1280
                        } else {
                            1024
                        };
                        let prompt = character_image_prompt(
                            &card,
                            output_type,
                            user_text,
                        );
                    let label = match output_type {
                        "turnaround" => "正侧背三视图",
                        "illustration" => "全身插画",
                        _ => "头像",
                    };
                    Some((
                        "generate_character_image",
                        json!({
                            "projectId": pid,
                            "workKey": w.work_key,
                            "cardVersion": character_version(&card),
                            "outputType": output_type,
                            "prompt": prompt,
                            "ratio": ratio,
                            "longEdge": long_edge,
                        }),
                        format!("角色卡《{}》({})", w.title, w.work_key),
                            format!(
                                "+ 绑定角色设定版本，生成{label}（{ratio}，参考图按需带上头像）"
                            ),
                        "按生图模型配额计费 / 异步 Worker 任务",
                    ))
                }
                None => {
                        *param_clarify_err =
                            Some(format!("找不到角色卡《{}》", w.title));
                    None
                }
            }
            } else if ["视频", "短片", "成片"]
                .iter()
                .any(|k| user_text.contains(k))
            {
                let video_id = format!(
                    "vidp-{}",
                    &sha256_hex(&format!("{}|{}", pid, w.work_key))[..12]
                );
            let source_version = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                            .filter_map(|c| {
                                serde_json::from_value::<CharacterCard>(
                                    c.clone(),
                                )
                                .ok()
                            })
                        .find(|c| c.id == w.id)
                })
                .map(|c| character_version(&c))
                .unwrap_or_else(|| w.version_token.clone());
            Some((
                "create_video_from_character",
                json!({
                    "projectId": pid,
                    "characterId": w.id,
                    "videoId": video_id,
                    "title": format!("{} · 角色短片", w.title),
                    "sourceVersion": source_version,
                }),
                format!("角色卡《{}》({})", w.title, w.work_key),
                    "+ 用角色头像/三视图创建视频工程，并记录角色来源"
                        .to_owned(),
                "免费 / 本地工程写入",
            ))
        } else {
        Some((
        "update_character_card_draft",
        json!({
            "projectId": pid,
            "workKey": w.work_key,
            "note": user_text,
        }),
        format!("角色卡《{}》({})", w.title, w.work_key),
                    format!(
                        "+ 追加设定草稿备注：{}",
                        user_text.chars().take(100).collect::<String>()
                    ),
        "免费 / 本地持久化写入",
    ))
        }
    })
}

#[inline(never)]
fn map_video_project<'a>(
    root: &'a Path,
    user_text: &'a str,
    llm_plan_opt: &'a Option<LlmPlanOutput>,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
    param_clarify_err: &mut Option<String>,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
            let local_motion_intent = looks_like_local_motion(user_text);
            let autocut_intent = [
                "自动剪辑",
                "去静音",
                "剪静音",
                "删静音",
                "自动粗剪",
                "粗剪",
                "缩短停顿",
            ]
            .iter()
            .any(|k| user_text.contains(k));
            let shot_edit =
                ["镜", "镜头"].iter().any(|k| user_text.contains(k))
                    && [
                        "调到",
                        "移到",
                        "放到",
                        "挪到",
                        "时长",
                        "秒",
                        "替换",
                        "换素材",
                        "换成",
                        "换掉",
                    ]
                .iter()
                .any(|k| user_text.contains(k));
        if local_motion_intent {
            Some((
                "create_local_motion_project",
                json!({
                    "projectId": pid,
                    "workKey": w.work_key,
                    "instruction": user_text,
                }),
                format!("视频工程《{}》({})", w.title, w.work_key),
                "+ 锁定首帧源图像素不动，仅让指定局部对象运动，渲染 MP4 并创建可重开编辑的局部动效工程".to_owned(),
                "免费 / 本地 FFmpeg 锁底图渲染",
            ))
        } else if autocut_intent {
            Some((
                "create_autocut_project",
                json!({ "projectId": pid, "workKey": w.work_key }),
                format!("视频工程《{}》({})", w.title, w.work_key),
                "+ 使用本机 FFmpeg 执行预检、静音检测与切点识别，创建新的非破坏性自动剪辑工程（不覆盖原素材）".to_owned(),
                "免费 / 本地 ffmpeg 自动剪辑分析",
            ))
        } else if shot_edit {
            match plan_video_shot_ops(
                root,
                pid,
                w,
                user_text,
                llm_plan_opt.as_ref().and_then(|p| p.tool_args.as_ref()),
            ) {
                Ok((args, summary, diff)) => Some((
                    "update_video_shots",
                    args,
                    summary,
                    diff,
                    "免费 / 本地工程写入",
                )),
                Err(err) => {
                    *param_clarify_err = Some(err);
                    None
                }
            }
        } else if ["渲染", "导出", "合成", "成片"]
            .iter()
            .any(|k| user_text.contains(k))
        {
            Some((
                "render_video_project",
                json!({ "projectId": pid, "workKey": w.work_key }),
                format!("视频工程《{}》({})", w.title, w.work_key),
                "+ 用工程现有图片片段渲染 mp4，并把成片记回工程".to_owned(),
                "免费 / 本地 ffmpeg 渲染",
            ))
        } else {
                let tune = [
                    "画幅",
                    "比例",
                    "帧率",
                    "镜头时长",
                    "转场",
                    "运镜",
                    "填充",
                ]
            .iter()
            .any(|k| user_text.contains(k));
        if tune {
            let mut args = json!({
                "projectId": pid,
                "workKey": w.work_key,
            });
            if user_text.contains("9:16") {
                args["ratio"] = json!("9:16");
            } else if user_text.contains("1:1") {
                args["ratio"] = json!("1:1");
            } else if user_text.contains("16:9") {
                args["ratio"] = json!("16:9");
            }
            if user_text.contains("24") {
                args["fps"] = json!(24);
            } else if user_text.contains("25") {
                args["fps"] = json!(25);
            } else if user_text.contains("30") {
                args["fps"] = json!(30);
            }
            if let Some(td) = llm_plan_opt
                .as_ref()
                .and_then(|p| p.tool_args.as_ref())
                .and_then(|a| a.get("clipDuration"))
                .and_then(|v| v.as_f64())
            {
                args["clipDuration"] = json!(td);
            }
            Some((
                "update_video_project_settings",
                args,
                format!("视频工程《{}》({})", w.title, w.work_key),
                        format!(
                            "+ 调整视频参数：{}",
                            user_text.chars().take(100).collect::<String>()
                        ),
                "免费 / 本地持久化写入",
            ))
        } else {
            Some((
                "create_video_project_draft",
                json!({
                    "projectId": pid,
                    "workKey": w.work_key,
                    "scriptNote": user_text,
                }),
                format!("视频工程《{}》({})", w.title, w.work_key),
                        format!(
                            "+ 追加分镜脚本草稿：{}",
                            user_text.chars().take(100).collect::<String>()
                        ),
                "免费 / 本地持久化写入",
            ))
        }
        }
    })
}

#[inline(never)]
fn map_music<'a>(
    root: &'a Path,
    user_text: &'a str,
    llm_plan_opt: &'a Option<LlmPlanOutput>,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
    param_clarify_err: &mut Option<String>,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
        let section_edit = ["小节", "副歌", "主歌", "桥段", "前奏", "尾奏"]
            .iter()
            .any(|k| user_text.contains(k))
                && [
                    "改", "快", "轻", "慢", "强", "弱", "音符", "旋律", "变奏",
                    "调整",
                ]
                .iter()
                .any(|k| user_text.contains(k));
        if section_edit {
            match plan_music_section_edit(
                root,
                pid,
                w,
                user_text,
                llm_plan_opt.as_ref().and_then(|p| p.tool_args.as_ref()),
            ) {
                Ok((args, summary, diff)) => Some((
                    "update_music_section",
                    args,
                    summary,
                    diff,
                    "免费 / 本地曲目写入",
                )),
                Err(err) => {
                    *param_clarify_err = Some(err);
                    None
                }
            }
        } else if ["导出", "音频", "wav", "WAV"]
            .iter()
            .any(|k| user_text.contains(k))
        {
            Some((
                "export_music_wav",
                json!({ "projectId": pid, "workKey": w.work_key }),
                format!("音乐曲目《{}》({})", w.title, w.work_key),
                "+ 按当前音符和时长导出 WAV，并记回曲目".to_owned(),
                "免费 / 本地音频合成",
            ))
        } else {
        let edit_notes = ["音符", "旋律", "BPM", "bpm", "节拍", "速度"]
            .iter()
            .any(|k| user_text.contains(k));
        if edit_notes {
            let notes = llm_plan_opt
                .as_ref()
                .and_then(|p| p.tool_args.as_ref())
                .and_then(|a| a.get("notes"))
                .and_then(|v| v.as_array())
                .cloned()
                        .unwrap_or_else(|| {
                            vec![json!(60), json!(62), json!(64), json!(65)]
                        });
            let bpm = llm_plan_opt
                .as_ref()
                .and_then(|p| p.tool_args.as_ref())
                .and_then(|a| a.get("bpm"))
                .and_then(|v| v.as_u64())
                .unwrap_or(100);
            Some((
                "update_music_notes",
                json!({
                    "projectId": pid,
                    "workKey": w.work_key,
                    "notes": notes,
                    "bpm": bpm,
                }),
                format!("音乐曲目《{}》({})", w.title, w.work_key),
                        format!(
                            "+ 替换音符序列，BPM 改为 {bpm}（保留曲目其他字段）"
                        ),
                "免费 / 本地持久化写入",
            ))
        } else {
            Some((
                "create_music_track_draft",
                json!({
                    "projectId": pid,
                    "workKey": w.work_key,
                    "arrangementNote": user_text,
                }),
                format!("音乐曲目《{}》({})", w.title, w.work_key),
                        format!(
                            "+ 追加编排草稿备注：{}",
                            user_text.chars().take(100).collect::<String>()
                        ),
                "免费 / 本地持久化写入",
            ))
        }
        }
    })
}

#[inline(never)]
fn map_novel<'a>(
    user_text: &'a str,
    llm_plan_opt: &'a Option<LlmPlanOutput>,
    pid: &'a str,
    w: &'a ScopedWorkSummary,
) -> Result<Option<MappedTool<'a>>, String> {
    Ok({
        let llm_title = llm_plan_opt
            .as_ref()
            .and_then(|lp| lp.tool_args.as_ref())
            .and_then(|a| a.get("chapterTitle"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
                .unwrap_or_else(|| {
                    format!("新章节草稿 ({})", now_secs() % 10000)
                });
        let llm_content = llm_plan_opt
            .as_ref()
            .and_then(|lp| lp.tool_args.as_ref())
            .and_then(|a| a.get("content"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(user_text);
        Some((
            "create_novel_chapter_draft",
            json!({
                "projectId": pid,
                "workKey": w.work_key,
                "chapterTitle": llm_title,
                "content": llm_content,
            }),
            format!("小说《{}》({})", w.title, w.work_key),
                format!(
                    "+ 新增章节草稿「{}」（{} 字，不覆盖已有正史章节）",
                    llm_title,
                    llm_content.chars().count()
                ),
            "免费 / 本地持久化写入",
        ))
    })
}
