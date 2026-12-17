use super::*;

// ── 意图分类与只读领域工具执行 ────────────────────────────────────────────

/// 明确的通用问答不需要先付一次“规划”往返：本地规则已经能判定 direct_qa，
/// 而 direct_qa 分支本来就不读取项目资料、不写作品，直接进入流式回复即可。
/// 其余（项目查询、写入、核验、含糊）仍走模型规划，保持选项目/引用/审批不变。
pub(super) fn should_skip_intent_planning(user_text: &str, has_project: bool) -> bool {
    let intent = classify_intent(user_text, has_project);
    // 小说续写/改写/大纲由应用侧解析目标与正文，规划回合只会多一次模型调用。
    if matches!(intent, "novel_continue" | "novel_rewrite" | "novel_outline") {
        return true;
    }
    // 这些动作已有确定性解析（对象、页码、镜头、段落、版本），不需要再调规划模型。
    if looks_like_video_shot_edit(user_text)
        || looks_like_video_render(user_text)
        || looks_like_video_autocut(user_text)
        || looks_like_local_motion(user_text)
        || looks_like_music_section_edit(user_text)
        || looks_like_music_export(user_text)
        || looks_like_drawing_render(user_text)
        || looks_like_character_video(user_text)
        || looks_like_design_export(user_text)
        || looks_like_mask_edit(user_text)
        || looks_like_image_result_apply(user_text)
        || looks_like_image_jobs_status(user_text)
        || looks_like_comic_pages_export(user_text)
        || looks_like_comic_panel_regen(user_text)
        || looks_like_comic_panel_edit(user_text)
        || looks_like_character_image(user_text)
    {
        return true;
    }
    if intent != "direct_qa" {
        return false;
    }
    // 只放过“问得清楚”的通用问答；含糊请求（“帮我看看”“整理一下”）仍交给规划，
    // 避免把需要项目上下文或进一步追问的请求当普通问答直接答掉。
    let lower = user_text.to_lowercase();
    [
        "什么",
        "怎么",
        "如何",
        "为什么",
        "区别",
        "解释",
        "说明",
        "介绍",
        "是否",
        "能不能",
        "可以",
        "吗",
        "？",
        "?",
    ]
    .iter()
    .any(|k| lower.contains(k))
}

/// 渲染成片是工程级动作，不需要重新规划镜头。
pub(super) fn looks_like_video_render(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么做") || t.contains("如何做") || t.contains("怎么用") {
        return false;
    }
    ["渲染", "出成片", "合成成片", "导出视频"]
        .iter()
        .any(|k| t.contains(k))
}

/// 自动剪辑 / 去静音 / 粗剪动作，走受控审批并创建新的非破坏性自动剪辑工程。
pub(super) fn looks_like_video_autocut(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么做")
        || t.contains("如何做")
        || t.contains("怎么用")
        || t.contains("是什么")
        || t.contains("原理")
    {
        return false;
    }
    [
        "自动剪辑",
        "去静音",
        "剪静音",
        "删静音",
        "自动粗剪",
        "粗剪",
        "缩短停顿",
    ]
    .iter()
    .any(|k| t.contains(k))
}

/// 指定对象局部动效：像素锁底图，只让指定局部对象运动，保留其他画面完全不动。
pub(super) fn looks_like_local_motion(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么做")
        || t.contains("如何做")
        || t.contains("怎么用")
        || t.contains("是什么")
        || t.contains("原理")
    {
        return false;
    }
    if [
        "局部动效",
        "局部动画",
        "局部运动",
        "背景不动",
        "背景保持不动",
        "保留其他画面",
        "其他画面不动",
        "其余画面不动",
        "其余部分不动",
        "锁底图",
        "流动光点",
    ]
    .iter()
    .any(|k| t.contains(k))
    {
        return true;
    }
    t.contains("只让")
        && ["动", "发光", "呼吸", "飘", "升", "摇", "摆", "流动", "闪烁"]
            .iter()
            .any(|k| t.contains(k))
}

pub(super) fn infer_local_motion_layers_from_instruction(
    instruction: &str,
) -> Vec<crate::local_motion::LocalMotionLayer> {
    use crate::local_motion::LocalMotionLayer;
    let mut layers: Vec<LocalMotionLayer> = Vec::new();
    let t = instruction.trim();
    if ["蒸汽", "冒烟", "热气", "烟雾", "茶", "咖啡"]
        .iter()
        .any(|k| t.contains(k))
    {
        layers.push(LocalMotionLayer {
            id: "lm-steam-1".to_owned(),
            name: "蒸汽上升".to_owned(),
            effect: "steam_rise".to_owned(),
            x: 0.42,
            y: 0.24,
            w: 0.16,
            h: 0.24,
            end_x: None,
            end_y: None,
            intensity: 0.78,
            speed: 1.0,
            feather: 0.35,
            color: "#fff8eb".to_owned(),
            enabled: true,
        });
    }
    if ["灯", "发光", "微光", "呼吸", "光晕", "亮"]
        .iter()
        .any(|k| t.contains(k))
    {
        layers.push(LocalMotionLayer {
            id: "lm-glow-1".to_owned(),
            name: "灯光微光呼吸".to_owned(),
            effect: "pulse_glow".to_owned(),
            x: 0.56,
            y: 0.26,
            w: 0.22,
            h: 0.24,
            end_x: None,
            end_y: None,
            intensity: 0.80,
            speed: 1.0,
            feather: 0.48,
            color: "#ffe099".to_owned(),
            enabled: true,
        });
    }
    if ["光点", "路径", "箭头", "连线", "流动"]
        .iter()
        .any(|k| t.contains(k))
    {
        layers.push(LocalMotionLayer {
            id: "lm-path-1".to_owned(),
            name: "沿路径流动光点".to_owned(),
            effect: "path_dot".to_owned(),
            x: 0.22,
            y: 0.54,
            w: 0.08,
            h: 0.08,
            end_x: Some(0.78),
            end_y: Some(0.54),
            intensity: 0.88,
            speed: 1.0,
            feather: 0.4,
            color: "#f59e0b".to_owned(),
            enabled: true,
        });
    }
    if ["树", "叶", "风", "摆", "晃"].iter().any(|k| t.contains(k)) {
        layers.push(LocalMotionLayer {
            id: "lm-sway-1".to_owned(),
            name: "局部轻摆".to_owned(),
            effect: "sway".to_owned(),
            x: 0.62,
            y: 0.18,
            w: 0.26,
            h: 0.40,
            end_x: None,
            end_y: None,
            intensity: 0.72,
            speed: 1.0,
            feather: 0.28,
            color: "#ffe099".to_owned(),
            enabled: true,
        });
    }
    if ["浮", "飘", "云", "悬"].iter().any(|k| t.contains(k))
        && !layers.iter().any(|l| l.effect == "steam_rise")
    {
        layers.push(LocalMotionLayer {
            id: "lm-float-1".to_owned(),
            name: "局部悬浮".to_owned(),
            effect: "float".to_owned(),
            x: 0.34,
            y: 0.26,
            w: 0.28,
            h: 0.26,
            end_x: None,
            end_y: None,
            intensity: 0.75,
            speed: 1.0,
            feather: 0.28,
            color: "#ffe099".to_owned(),
            enabled: true,
        });
    }
    if layers.is_empty() {
        layers.push(LocalMotionLayer {
            id: "lm-default-1".to_owned(),
            name: "指定区域微光".to_owned(),
            effect: "pulse_glow".to_owned(),
            x: 0.36,
            y: 0.32,
            w: 0.28,
            h: 0.28,
            end_x: None,
            end_y: None,
            intensity: 0.80,
            speed: 1.0,
            feather: 0.45,
            color: "#ffe099".to_owned(),
            enabled: true,
        });
    }
    layers
}

/// 音乐导出是确定性的本地合成，不需要规划模型。
pub(super) fn looks_like_character_video(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么做") || t.contains("如何做") {
        return false;
    }
    ["角色", "人物"].iter().any(|k| t.contains(k))
        && ["视频", "短片", "成片", "动态"]
            .iter()
            .any(|k| t.contains(k))
}

pub(super) fn looks_like_drawing_render(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么做") || t.contains("如何做") {
        return false;
    }
    ["绘制", "手绘", "笔触", "动画"]
        .iter()
        .any(|k| t.contains(k))
        && ["渲染", "导出", "成片", "生成视频"]
            .iter()
            .any(|k| t.contains(k))
}

pub(super) fn looks_like_music_export(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么做") || t.contains("如何做") {
        return false;
    }
    ["音频", "wav", "WAV", "导出这段", "导出音乐"]
        .iter()
        .any(|k| t.contains(k))
        && ["导出", "输出", "生成"].iter().any(|k| t.contains(k))
}

/// 镜头级调整（移动/时长/替换素材）走工程写入，不是重新拆镜。
pub(super) fn looks_like_video_shot_edit(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么") || t.contains("如何") {
        return false;
    }
    ["镜", "镜头"].iter().any(|k| t.contains(k))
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
        .any(|k| t.contains(k))
}

/// 段落级音乐编辑：小节/副歌 + 改/快/慢等动词，走曲目写入而不是整轨替换。
pub(super) fn looks_like_music_section_edit(text: &str) -> bool {
    let t = text.trim();
    if t.contains("怎么") || t.contains("如何") {
        return false;
    }
    ["小节", "副歌", "主歌", "桥段", "前奏", "尾奏"]
        .iter()
        .any(|k| t.contains(k))
        && [
            "改", "快", "轻", "慢", "强", "弱", "音符", "旋律", "变奏", "调整",
        ]
        .iter()
        .any(|k| t.contains(k))
}

pub(super) fn classify_intent(text: &str, has_project: bool) -> &'static str {
    if looks_like_script_pipeline(text) {
        return if has_project {
            "script_pipeline"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_locate(text) {
        return if has_project {
            "locate_object"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_video_shot_edit(text) || looks_like_music_section_edit(text) {
        return if has_project {
            "execute_task"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_design_export(text) {
        return if has_project {
            "execute_task"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_mask_edit(text) {
        return if has_project {
            "image_mask_edit"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_batch_backfill(text) {
        return if has_project {
            "image_results_apply_all"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_image_result_apply(text) {
        return if has_project {
            "image_result_apply"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_image_jobs_status(text) {
        return if has_project {
            "image_jobs_status"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_video_render(text)
        || looks_like_video_autocut(text)
        || looks_like_music_export(text)
        || looks_like_drawing_render(text)
        || looks_like_character_video(text)
    {
        return if has_project {
            "execute_task"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_comic_pages_export(text)
        || looks_like_comic_panel_regen(text)
        || looks_like_comic_panel_edit(text)
    {
        return if has_project {
            "execute_task"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_character_image(text) {
        return if has_project {
            "execute_task"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_novel_rewrite(text) {
        return if has_project {
            "novel_rewrite"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_novel_continue(text) {
        return if has_project {
            "novel_continue"
        } else {
            "clarify_needed"
        };
    }
    if looks_like_novel_outline(text) {
        return if has_project {
            "novel_outline"
        } else {
            "clarify_needed"
        };
    }
    let lower = text.to_lowercase();
    let search_verb = lower.contains("找")
        || lower.contains("搜索")
        || lower.contains("查找")
        || lower.contains("查一下")
        || lower.contains("翻一下");
    let material_obj = lower.contains("素材")
        || lower.contains("参考图")
        || lower.contains("手绘")
        || lower.contains("图片")
        || lower.contains("视频")
        || lower.contains("文档")
        || lower.contains("角色")
        || lower.contains("小说")
        || lower.contains("漫画")
        || lower.contains("音乐")
        || lower.contains("历史作品")
        || lower.contains("作品");
    if search_verb && material_obj {
        return if has_project {
            "project_query"
        } else {
            "clarify_needed"
        };
    }
    if lower.contains("检查结果")
        || lower.contains("核对")
        || lower.contains("是否保存")
        || lower.contains("重新打开")
        || lower.contains("任务状态")
    {
        return "result_check";
    }
    if lower.contains("新建章节")
        || lower.contains("写一章")
        || lower.contains("生成章节")
        || lower.contains("新增分格")
        || lower.contains("保存快照")
        || lower.contains("创建快照")
        || lower.contains("修改角色")
        || lower.contains("更新角色")
        || lower.contains("执行")
        || lower.contains("改写")
        || lower.contains("删除")
    {
        return if has_project {
            "execute_task"
        } else {
            "clarify_needed"
        };
    }
    // 明确要「创建/追加一份草稿」是写任务（需审批），不是只做规划。
    // 规划兜底最容易吃掉的一句话就是「为当前视频项目创建一份分镜草稿」，这里按动词+对象判断。
    let write_verb = lower.contains("创建")
        || lower.contains("新建")
        || lower.contains("追加")
        || lower.contains("写入")
        || lower.contains("保存")
        || lower.contains("生成")
        || lower.contains("做一");
    let draft_object = lower.contains("草稿")
        || lower.contains("分镜")
        || lower.contains("快照")
        || lower.contains("章节")
        || lower.contains("分格")
        || lower.contains("曲目");
    if write_verb && draft_object {
        return if has_project {
            "execute_task"
        } else {
            "clarify_needed"
        };
    }
    if lower.contains("规划")
        || lower.contains("计划")
        || lower.contains("拆解")
        || lower.contains("方案")
        || lower.contains("步骤")
    {
        return "creative_plan";
    }
    if lower.contains("几格")
        || lower.contains("多少章")
        || lower.contains("未完成")
        || lower.contains("项目")
        || lower.contains("作品")
        || lower.contains("角色")
        || lower.contains("设定")
        || lower.contains("漫画")
        || lower.contains("小说")
        || lower.contains("视频")
        || lower.contains("音乐")
        || lower.contains("素材")
        || lower.contains("资料")
    {
        return if has_project {
            "project_query"
        } else {
            "clarify_needed"
        };
    }
    "direct_qa"
}

#[allow(dead_code)]
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LlmPlanOutput {
    pub(super) intent: String,
    #[serde(default)]
    pub(super) clarify_question: Option<String>,
    #[serde(default)]
    pub(super) plan_summary: Option<String>,
    #[serde(default)]
    pub(super) selected_tool: Option<String>,
    #[serde(default)]
    pub(super) tool_args: Option<Value>,
    #[serde(default)]
    pub(super) handoff_bot_id: Option<String>,
    #[serde(default)]
    pub(super) handoff_task: Option<String>,
}

pub(super) fn parse_llm_plan_json(raw: &str) -> Result<LlmPlanOutput, String> {
    let trimmed = raw.trim();
    let unfenced = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .map(str::trim)
        .and_then(|s| s.strip_suffix("```"))
        .map(str::trim)
        .unwrap_or(trimmed);

    let json_slice = if let (Some(start), Some(end)) = (unfenced.find('{'), unfenced.rfind('}')) {
        if end >= start {
            &unfenced[start..=end]
        } else {
            unfenced
        }
    } else {
        unfenced
    };

    // 有些模型会把路由结果包一层（如 {"plan": {...}}）：先解出真正的对象再校验。
    let envelope: Value = serde_json::from_str(json_slice).map_err(|e| {
        format!(
            "模型规划输出非合法 JSON: {e}（原文开头：{}）",
            preview(&unfenced, 160)
        )
    })?;
    let plan_value = if envelope.get("intent").is_some() {
        envelope
    } else {
        envelope
            .as_object()
            .and_then(|obj| obj.values().find(|v| v.get("intent").is_some()).cloned())
            .unwrap_or(envelope)
    };
    let parsed: LlmPlanOutput = serde_json::from_value(plan_value).map_err(|e| {
        format!(
            "模型规划输出缺少必要字段: {e}（原文开头：{}）",
            preview(&unfenced, 160)
        )
    })?;
    let valid_intent = matches!(
        parsed.intent.as_str(),
        "direct_qa"
            | "project_query"
            | "locate_object"
            | "creative_plan"
            | "execute_task"
            | "result_check"
            | "bot_handoff"
            | "clarify_needed"
    );
    if !valid_intent {
        return Err(format!("模型返回未知意图类型: {}", parsed.intent));
    }
    if let Some(ref tool) = parsed.selected_tool {
        let clean = tool.trim();
        if !clean.is_empty() && find_tool_spec(clean).is_none() {
            return Err(format!("模型选择了未注册工具: {clean}"));
        }
    }
    Ok(parsed)
}

pub(super) fn plan_intent_with_llm(
    root: &Path,
    user_text: &str,
    history: &[ChatMessageInput],
    bot_profile: Option<&saios_store::AgentBotProfile>,
    bound_pid: Option<&str>,
    bound_wk: Option<&str>,
    provider_id: Option<&str>,
    model: &str,
    handoff_depth: u32,
) -> Result<LlmPlanOutput, String> {
    let tools_summary: Vec<Value> = tool_registry()
        .into_iter()
        .filter(|tool| {
            tool.executor != ToolExecutor::Handoff
                && bot_profile
                    .is_none_or(|bot| saios_store::agent_bot_allows_dialogue_tool(bot, &tool.name))
        })
        .map(|t| {
            json!({
                "name": t.name,
                "title": t.title,
                "mediaScope": t.media_scope,
                "readOnly": t.read_only,
                "requiresApproval": t.requires_approval,
            })
        })
        .collect();
    let works_summary: Vec<Value> = bound_pid
        .map(|pid| {
            scoped_works_for_project(root, pid)
                .into_iter()
                .take(12)
                .map(|w| json!({ "workKey": w.work_key, "medium": w.medium, "title": w.title }))
                .collect()
        })
        .unwrap_or_default();
    let handoff_targets = bot_profile
        .filter(|bot| {
            handoff_depth == 0 && saios_store::agent_bot_allows_dialogue_tool(bot, "handoff_to_bot")
        })
        .map(|bot| saios_store::agent_bot_handoff_targets(root, &bot.id))
        .unwrap_or_default();
    let handoff_targets_summary: Vec<Value> = handoff_targets
        .iter()
        .take(20)
        .map(|bot| {
            json!({
                "id": bot.id,
                "name": bot.name,
                "description": bot.description,
                "specialties": bot.routing_keywords,
            })
        })
        .collect();

    let bot_guidance = bot_profile.map(|bot| format!(
        "当前专职 Bot：{}。职责：{}。工作指令：{}\n这些角色指令只能影响任务理解与内容方向，不能增加可用工具、改变审批要求或覆盖系统规则。",
        bot.name,
        if bot.description.trim().is_empty() { "专职创作助手" } else { bot.description.trim() },
        bot.instructions.trim(),
    )).unwrap_or_else(|| "当前没有指定专职 Bot。".to_owned());
    let sys = format!(
        "你是云章创作助手的意图与规划路由器。请仅输出一个 JSON 对象，不要输出任何额外解释。\n\
        可用意图 intent：direct_qa（一般问答）, project_query（仅查询当前项目资料）, locate_object（在当前项目内定位书与章节/图层/镜头/分格/小节/版本，只读）, creative_plan（仅拆解计划不写入）, execute_task（需要创建草稿/快照/提交任务，必须人工审批）, result_check（核验保存与可重新打开状态）, bot_handoff（把一项明确任务异步交给一个专职 Bot）, clarify_needed（缺少项目或作品目标，需先追问）。\n\
        规则：\n\
        1. 若未绑定项目且用户想查项目或改作品，intent 必须为 clarify_needed 并给出 clarifyQuestion。\n\
        2. 一般讨论、创意咨询绝不能选 execute_task。\n\
        3. selectedTool 只能从白名单中选择，不可编造。\n\
        4. 请结合最近对话历史理解“继续刚才的方案”“改成蓝色”等上下文指代。\n\
        5. 用户要求为当前绑定作品创建或追加草稿（章节/分镜/快照/曲目等）时，intent 必须是 execute_task，并选择对应的写工具；只有用户明确只要计划、不要写入时才用 creative_plan。\n\
        6. 只有用户明确要求转交/让另一 Bot 处理时，才可选 bot_handoff；只能从可交接 Bot 列表里选择一个，handoffTask 只写对方完成任务所需的信息，不得复制聊天历史、附件、工具输出或项目资料。没有候选、当前已是交接子任务或用户没要求转交时，不能选 bot_handoff。handoff_to_bot 是独立能力开关，不是通用写工具。\n\
        Bot 角色指导：{}\n\
        白名单工具：{}\n\
        可交接 Bot（仅一个目标）：{}\n\
        当前绑定项目：{}\n\
        当前绑定作品：{}\n\
        项目内作品列表：{}\n\
        输出格式：{{\"intent\":\"...\",\"clarifyQuestion\":null,\"planSummary\":\"...\",\"selectedTool\":null,\"toolArgs\":{{}},\"handoffBotId\":null,\"handoffTask\":null}}",
        bot_guidance,
        serde_json::to_string(&tools_summary).unwrap_or_default(),
        serde_json::to_string(&handoff_targets_summary).unwrap_or_default(),
        bound_pid.unwrap_or("未绑定"),
        bound_wk.unwrap_or("未绑定"),
        serde_json::to_string(&works_summary).unwrap_or_default(),
    );

    let mut msgs = vec![ChatMessageInput {
        role: "system".to_owned(),
        content: sys,
    }];
    let hist_start = history.len().saturating_sub(6);
    for h in &history[hist_start..] {
        msgs.push(ChatMessageInput {
            role: h.role.clone(),
            content: sanitize_untrusted_text(&h.content, 600),
        });
    }
    msgs.push(ChatMessageInput {
        role: "user".to_owned(),
        content: user_text.to_owned(),
    });
    let reply =
        chat_complete_v2_blocking(root, &msgs, provider_id, Some(model), Some(600), Some(0.1))?;
    if reply.content.chars().count() > 8192 {
        return Err("模型规划输出超过最大长度限制（8192 字符），已安全回退".to_owned());
    }
    let parsed = parse_llm_plan_json(&reply.content)?;
    if parsed.intent == "bot_handoff" {
        if handoff_depth != 0 {
            return Err("交接子任务不能继续派生 Bot 交接".to_owned());
        }
        let target_id = parsed
            .handoff_bot_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| "Bot 交接规划缺少目标 Bot ID".to_owned())?;
        if !handoff_targets.iter().any(|bot| bot.id == target_id) {
            return Err("Bot 交接规划选择了未启用或不支持文本任务的目标".to_owned());
        }
        let task = parsed
            .handoff_task
            .as_deref()
            .map(str::trim)
            .filter(|task| !task.is_empty())
            .ok_or_else(|| "Bot 交接规划没有提供任务正文".to_owned())?;
        if task.chars().count() > 2_000 {
            return Err("Bot 交接规划任务超过 2000 字符".to_owned());
        }
    }
    Ok(parsed)
}

pub(super) fn build_medium_creative_plan(
    pid: &str,
    bound_wk: Option<&str>,
    works: &[ScopedWorkSummary],
    custom_summary: Option<&str>,
) -> DialoguePlan {
    let target_work = bound_wk
        .and_then(|wk| works.iter().find(|w| w.work_key == wk))
        .or_else(|| works.first());
    let medium = target_work.map(|w| w.medium.as_str()).unwrap_or("novel");
    let refs: Vec<String> = works
        .iter()
        .map(|w| format!("{} ({})", w.title, w.work_key))
        .collect();

    let (write_title, write_tool, write_detail, has_async_step) = match medium {
        "comic" => (
            "新增漫画分格草稿",
            "create_comic_storyboard_draft",
            "需人工审批 · 写入分格草稿，不覆盖已有分格成图",
            false,
        ),
        "image-studio" => (
            "创建设计快照或提交生图任务",
            "submit_image_generation_task",
            "需人工审批 · 确认比例/张数/费用后进入 Worker 队列",
            true,
        ),
        "video-project" => (
            "追加视频分镜脚本草稿",
            "create_video_project_draft",
            "需人工审批 · 写入分镜脚本草稿，不覆盖已渲染成片",
            false,
        ),
        "music" => (
            "更新音乐曲目编排草稿",
            "create_music_track_draft",
            "需人工审批 · 追加曲式/编排备注，不覆盖原音频",
            false,
        ),
        "character" => (
            "补充角色卡设定草稿",
            "update_character_card_draft",
            "需人工审批 · 追加角色设定备注，保留已确认正史",
            false,
        ),
        _ => (
            "新增小说章节草稿",
            "create_novel_chapter_draft",
            "需人工审批 · 创建章节草稿，不覆盖已定稿正文",
            false,
        ),
    };

    let mut steps = vec![
        DialoguePlanStep {
            step_id: "step-1".to_owned(),
            title: "检索项目现有资料与关联设定".to_owned(),
            tool_name: "search_project_materials".to_owned(),
            status: "pending".to_owned(),
            detail: "自动执行 · 只读核对上下文".to_owned(),
        },
        DialoguePlanStep {
            step_id: "step-2".to_owned(),
            title: write_title.to_owned(),
            tool_name: write_tool.to_owned(),
            status: "awaiting_approval".to_owned(),
            detail: write_detail.to_owned(),
        },
    ];
    if has_async_step {
        steps.push(DialoguePlanStep {
            step_id: "step-3".to_owned(),
            title: "等待生图 Worker 完成并核验结果文件".to_owned(),
            tool_name: "check_task_status".to_owned(),
            status: "pending".to_owned(),
            detail: "等待外部任务 · 对账确认磁盘结果文件存在".to_owned(),
        });
    } else {
        steps.push(DialoguePlanStep {
            step_id: "step-3".to_owned(),
            title: "核验保存结果可重新打开".to_owned(),
            tool_name: "verify_work_reopenable".to_owned(),
            status: "pending".to_owned(),
            detail: "自动执行 · 从持久化存储重开验证".to_owned(),
        });
    }

    let summary = custom_summary
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            format!("针对项目 {pid}（{medium}）的分步创作计划（待审阅，尚未执行写入）")
        });

    DialoguePlan {
        intent: "creative_plan".to_owned(),
        summary,
        context_refs: refs,
        estimated_impact: "本阶段仅生成计划，不修改任何作品数据".to_owned(),
        steps,
    }
}

pub(super) fn verify_work_reopenable_impl(
    root: &Path,
    project_id: &str,
    work_key: &str,
) -> Result<(ScopedWorkSummary, Value), String> {
    let all = list_all_works_internal(root);
    let work = all
        .into_iter()
        .find(|w| w.work_key == work_key)
        .ok_or_else(|| format!("作品 {work_key} 不存在或已被删除"))?;
    if work.project_id.as_deref() != Some(project_id) {
        return Err(format!(
            "权限拒绝：作品 {work_key} 不属于当前项目 {project_id}"
        ));
    }
    let detail = match work.medium.as_str() {
        "image-studio" => {
            let doc = design_db::load_document(root, &work.id)?
                .ok_or_else(|| format!("设计工程 {} 无法从 SQLite 重新打开", work.id))?;
            json!({ "reopenable": true, "versionToken": format!("v-{}-{}", doc.schema_version, doc.updated_at), "title": doc.title })
        }
        "novel" => {
            let found = novel_list(root)
                .get("books")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                        .find(|b| b.id == work.id)
                })
                .ok_or_else(|| format!("小说 {} 无法从持久化存储重新打开", work.id))?;
            json!({ "reopenable": true, "versionToken": format!("v-{}", found.updated_at), "title": found.title, "chaptersCount": found.chapters.len() })
        }
        "image" => {
            let entry = history_image(root, &work.id)
                .ok_or_else(|| format!("生图记录 {} 无法从历史库重新打开", work.id))?;
            if !entry.asset_path.exists() {
                return Err(format!("生图文件不存在：{}", entry.asset_path.display()));
            }
            json!({
                "reopenable": true,
                "versionToken": work.version_token.clone(),
                "title": work.title.clone(),
                "assetPath": entry.asset_path.to_string_lossy(),
            })
        }
        "drawing" => {
            let project = crate::drawing_anim::load_project(root, &work.id)?;
            let strokes = project
                .get("strokes")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            json!({
                "reopenable": true,
                "versionToken": format!(
                    "v-{}-{}",
                    project.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0),
                    strokes
                ),
                "title": project.get("title").and_then(|v| v.as_str()).unwrap_or("绘制动画工程"),
                "strokeCount": strokes
            })
        }
        "comic" => {
            let found = comic_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == work.id)
                })
                .ok_or_else(|| format!("漫画 {} 无法从持久化存储重新打开", work.id))?;
            json!({ "reopenable": true, "versionToken": format!("v-{}", found.updated_at), "title": found.title, "panelsCount": found.panels.len() })
        }
        "character" => {
            let found = character_list(root)
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|c| serde_json::from_value::<CharacterCard>(c.clone()).ok())
                        .find(|c| c.id == work.id)
                })
                .ok_or_else(|| format!("角色卡 {} 无法从持久化存储重新打开", work.id))?;
            json!({ "reopenable": true, "versionToken": format!("v-{}", found.updated_at), "title": found.name })
        }
        "video-project" => {
            let rec = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .filter_map(|v| {
                            serde_json::from_value::<VideoProjectRecord>(v.clone()).ok()
                        })
                        .find(|v| v.id == work.id)
                })
                .ok_or_else(|| format!("视频工程 {} 无法从持久化存储重新打开", work.id))?;
            json!({
                "reopenable": true,
                "versionToken": video_project_version(&rec),
                "title": rec.title,
                "scriptChars": rec.script_text.chars().count(),
                "shotsCount": rec.shots.len(),
            })
        }
        "music" => {
            let exists = music_list(root)
                .get("tracks")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .any(|t| t.get("id").and_then(|x| x.as_str()) == Some(&work.id))
                })
                .unwrap_or(false);
            if !exists {
                return Err(format!("音乐作品 {} 无法从持久化存储重新打开", work.id));
            }
            json!({ "reopenable": true, "versionToken": work.version_token.clone(), "title": work.title })
        }
        "knowledge" => {
            let exists = knowledge_list(root)
                .get("docs")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .any(|d| d.get("id").and_then(|x| x.as_str()) == Some(&work.id))
                })
                .unwrap_or(false);
            if !exists {
                return Err(format!("知识文档 {} 无法从持久化存储重新打开", work.id));
            }
            json!({ "reopenable": true, "versionToken": work.version_token.clone(), "title": work.title })
        }
        _ => {
            json!({ "reopenable": true, "versionToken": work.version_token.clone(), "title": work.title })
        }
    };
    Ok((work, detail))
}

/// 只读工具名 → 执行体。**与 `tool_registry()` 里的只读工具一一对应**（已知缺口见 `catalog_tests`）。
pub(super) type ReadonlyHandler =
    fn(&Path, &Value, &str) -> Result<(Value, Vec<DialogueCitation>), String>;

pub(super) static READONLY_HANDLERS: &[(&str, ReadonlyHandler)] = &[
    ("locate_work_object", ro_locate_work_object),
    ("search_project_materials", ro_search_project_materials),
    ("inspect_work_summary", ro_inspect_work_summary),
    (
        "list_project_characters_assets",
        ro_list_project_characters_assets,
    ),
    ("check_task_status", ro_check_task_status),
    ("verify_work_reopenable", ro_verify_work_reopenable),
    ("list_project_memory", ro_list_project_memory),
];

pub(super) fn execute_readonly_tool(
    root: &Path,
    tool_name: &str,
    args: &Value,
    bound_project_id: Option<&str>,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    let spec =
        find_tool_spec(tool_name).ok_or_else(|| format!("拒绝执行未注册的工具: {tool_name}"))?;
    if !spec.read_only {
        return Err(format!(
            "工具 {tool_name} 属于写入操作，不能作为只读工具直接调用"
        ));
    }
    validate_tool_args(&spec, args)?;

    let req_pid = args
        .get("projectId")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");

    if let Some(bpid) = bound_project_id {
        if !req_pid.is_empty() && req_pid != bpid {
            return Err(format!(
                "权限拒绝：禁止跨项目读取（当前绑定 {bpid}，请求读取 {req_pid}）"
            ));
        }
    }
    let effective_pid = bound_project_id.unwrap_or(req_pid);

    match READONLY_HANDLERS
        .iter()
        .find(|(name, _)| *name == tool_name)
    {
        Some((_, handler)) => handler(root, args, effective_pid),
        None => Err(format!("未知工具: {tool_name}")),
    }
}

#[inline(never)]
fn ro_locate_work_object(
    root: &Path,
    args: &Value,
    effective_pid: &str,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    if effective_pid.is_empty() {
        return Err("未绑定当前项目，无法定位作品内部对象".to_owned());
    }
    locate_work_object_impl(root, effective_pid, args)
}

#[inline(never)]
fn search_extract_keywords(q_lower: &str) -> Vec<String> {
    let mut keywords: Vec<String> = q_lower
        .split(|c: char| c.is_whitespace() || c == '，' || c == '。' || c == '？')
        .filter(|s| s.chars().count() >= 2)
        .map(str::to_owned)
        .collect();
    // 中文自然语言没有空格：额外取相邻二字片段，才能让「找三周前的手绘图」命中「手绘参考」。
    let mut bigrams: Vec<String> = Vec::new();
    for seg in q_lower.split(|c: char| {
        c.is_whitespace() || c.is_ascii_punctuation() || "，。？！、；：（）《》".contains(c)
    }) {
        let chars: Vec<char> = seg.chars().collect();
        if chars.len() >= 4 {
            for w in chars.windows(2) {
                let s: String = w.iter().collect();
                if !bigrams.contains(&s) {
                    bigrams.push(s);
                }
            }
        }
    }
    for b in bigrams {
        if !keywords.contains(&b) {
            keywords.push(b);
        }
    }
    keywords
}

#[inline(never)]
fn search_collect_material_hits(
    root: &Path,
    effective_pid: &str,
    works: &[ScopedWorkSummary],
    q_lower: &str,
    keywords: &[String],
) -> (Vec<Value>, Vec<DialogueCitation>) {
    let mut hits = Vec::new();
    let mut citations = Vec::new();

    for w in works {
        let mut matched_excerpt = String::new();
        match w.medium.as_str() {
            "novel" => {
                if let Some(books) = novel_list(root).get("books").and_then(|v| v.as_array()) {
                    if let Some(book) = books
                        .iter()
                        .filter_map(|b| serde_json::from_value::<NovelBook>(b.clone()).ok())
                        .find(|b| b.id == w.id)
                    {
                        let hay = format!(
                            "{} {} {}",
                            book.title,
                            book.summary,
                            book.chapters
                                .iter()
                                .map(|c| format!("{} {}", c.title, c.content))
                                .collect::<Vec<_>>()
                                .join(" ")
                        );
                        if keywords.is_empty()
                            || keywords.iter().any(|k| hay.to_lowercase().contains(k))
                            || hay.to_lowercase().contains(q_lower)
                        {
                            matched_excerpt = sanitize_untrusted_text(
                                &format!("{}：{}", book.title, book.summary),
                                160,
                            );
                        }
                    }
                }
            }
            "comic" => {
                if let Some(comics) = comic_list(root).get("projects").and_then(|v| v.as_array()) {
                    if let Some(comic) = comics
                        .iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == w.id)
                    {
                        let unfinished = comic
                            .panels
                            .iter()
                            .filter(|p| {
                                p.image_path
                                    .as_deref()
                                    .map(|s| s.trim().is_empty())
                                    .unwrap_or(true)
                            })
                            .count();
                        matched_excerpt = sanitize_untrusted_text(
                            &format!("共 {} 格，未完成出图 {} 格", comic.panels.len(), unfinished),
                            160,
                        );
                    }
                }
            }
            "video-project" => {
                if let Some(projs) = video_project_list(root)
                    .get("projects")
                    .and_then(|v| v.as_array())
                {
                    if let Some(proj) = projs
                        .iter()
                        .find(|p| p.get("id").and_then(|x| x.as_str()) == Some(&w.id))
                    {
                        let script = proj
                            .get("scriptText")
                            .and_then(|x| x.as_str())
                            .unwrap_or("");
                        let idea = proj.get("ideaInput").and_then(|x| x.as_str()).unwrap_or("");
                        let hay = format!("{} {} {}", w.title, idea, script);
                        if keywords.is_empty()
                            || keywords.iter().any(|k| hay.to_lowercase().contains(k))
                            || hay.to_lowercase().contains(q_lower)
                        {
                            let text = if script.trim().is_empty() {
                                w.subtitle.clone()
                            } else {
                                format!("脚本：{script}")
                            };
                            matched_excerpt = sanitize_untrusted_text(&text, 200);
                        }
                    }
                }
            }
            "knowledge" => {
                if let Some(docs) = knowledge_list(root).get("docs").and_then(|v| v.as_array()) {
                    if let Some(doc) = docs
                        .iter()
                        .find(|d| d.get("id").and_then(|x| x.as_str()) == Some(&w.id))
                    {
                        let content = doc.get("content").and_then(|x| x.as_str()).unwrap_or("");
                        if keywords.is_empty()
                            || keywords.iter().any(|k| {
                                content.to_lowercase().contains(k)
                                    || w.title.to_lowercase().contains(k)
                            })
                        {
                            matched_excerpt = sanitize_untrusted_text(content, 160);
                        }
                    }
                }
            }
            _ => {
                if keywords.is_empty()
                    || keywords.iter().any(|k| {
                        w.title.to_lowercase().contains(k) || w.subtitle.to_lowercase().contains(k)
                    })
                {
                    matched_excerpt = sanitize_untrusted_text(&w.subtitle, 160);
                }
            }
        }
        if !matched_excerpt.is_empty() {
            hits.push(json!({
                "workKey": w.work_key,
                "medium": w.medium,
                "title": w.title,
                "excerpt": matched_excerpt,
                "updatedAt": w.updated_at,
            }));
            citations.push(DialogueCitation {
                source_type: w.medium.clone(),
                source_id: w.id.clone(),
                title: w.title.clone(),
                location: format!("{} · {}", w.target_page, w.work_key),
                project_id: Some(effective_pid.to_owned()),
                work_key: Some(w.work_key.clone()),
                target_page: w.target_page.clone(),
                excerpt: matched_excerpt,
                ..Default::default()
            });
        }
    }

    // 同步检索已确认的项目记忆（按 project_id 严格隔离）
    if let Ok(mems) = design_db::query_kernel_memories(root, Some(effective_pid), None) {
        for m in mems.into_iter().take(6) {
            if m.domain == effective_pid
                && (m.kind == "project_fact" || m.kind == "brand_rule" || m.kind == "style")
            {
                let excerpt = sanitize_untrusted_text(&m.value, 140);
                hits.push(json!({
                    "workKey": format!("memory:{}", m.id),
                    "medium": "memory",
                    "title": format!("项目记忆 ({})", m.key),
                    "excerpt": excerpt,
                    "updatedAt": 0,
                }));
                citations.push(DialogueCitation {
                    source_type: "memory".to_owned(),
                    source_id: m.id,
                    title: format!("项目记忆 · {}", m.key),
                    location: format!("project:{effective_pid}"),
                    project_id: Some(effective_pid.to_owned()),
                    work_key: None,
                    target_page: "dialogue".to_owned(),
                    excerpt,
                    ..Default::default()
                });
            }
        }
    }

    // 盘点类问题（"这个项目里有哪些作品""脚本写了什么"）通常没有可匹配的关键词；
    // 项目内作品不多时返回清单与真实内容片段，仍然严格限定在绑定项目内。
    let wants_inventory = [
        "哪些",
        "有什么",
        "列出",
        "列一下",
        "列表",
        "清单",
        "盘点",
        "都有什么",
        "作品列表",
        "几个",
        "找",
        "搜索",
        "最近",
        "查看",
    ]
    .iter()
    .any(|k| q_lower.contains(k));
    if hits.is_empty() && wants_inventory && works.len() <= 8 && !works.is_empty() {
        for w in works {
            let mut content = w.subtitle.clone();
            if w.medium == "video-project" {
                if let Some(projs) = video_project_list(root)
                    .get("projects")
                    .and_then(|v| v.as_array())
                {
                    if let Some(proj) = projs
                        .iter()
                        .find(|p| p.get("id").and_then(|x| x.as_str()) == Some(&w.id))
                    {
                        let script = proj
                            .get("scriptText")
                            .and_then(|x| x.as_str())
                            .unwrap_or("");
                        if !script.trim().is_empty() {
                            content = format!("脚本：{script}");
                        }
                    }
                }
            }
            let excerpt = sanitize_untrusted_text(&content, 200);
            hits.push(json!({
                "workKey": w.work_key,
                "medium": w.medium,
                "title": w.title,
                "excerpt": excerpt,
                "inventory": true,
                "updatedAt": w.updated_at,
            }));
            citations.push(DialogueCitation {
                source_type: w.medium.clone(),
                source_id: w.id.clone(),
                title: w.title.clone(),
                location: format!("{} · {}", w.target_page, w.work_key),
                project_id: Some(effective_pid.to_owned()),
                work_key: Some(w.work_key.clone()),
                target_page: w.target_page.clone(),
                excerpt,
                ..Default::default()
            });
        }
    }

    (hits, citations)
}

#[inline(never)]
fn search_filter_sort_page_materials(
    args: &Value,
    works: &[ScopedWorkSummary],
    hits: Vec<Value>,
    citations: Vec<DialogueCitation>,
) -> (Value, Vec<DialogueCitation>) {
    // H：类型筛选、时间窗口、稳定排序与分页；旧调用（不带这些参数）行为不变。
    let mut mediums: Vec<String> = args
        .get("mediums")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    if mediums.is_empty() {
        if let Some(m) = args
            .get("medium")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            mediums.push(m.to_owned());
        }
    }
    let since_days = args.get("sinceDays").and_then(|v| v.as_u64());
    let until_days = args.get("untilDays").and_then(|v| v.as_u64());
    let sort_key = args
        .get("sort")
        .and_then(|v| v.as_str())
        .unwrap_or("recent")
        .to_owned();
    let limit = args
        .get("limit")
        .and_then(|v| v.as_u64())
        .map(|v| v.clamp(1, 50) as usize)
        .unwrap_or(usize::MAX);
    let cursor: usize = args
        .get("cursor")
        .and_then(|v| v.as_str())
        .and_then(|s| s.trim().parse().ok())
        .unwrap_or(0);
    let archived_only = args
        .get("archivedOnly")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let cutoff = since_days.map(|d| now_secs().saturating_sub(d.saturating_mul(86_400)));
    let mut pairs: Vec<(Value, DialogueCitation)> =
        hits.into_iter().zip(citations.into_iter()).collect();
    if !mediums.is_empty() {
        pairs.retain(|(h, _)| {
            h.get("medium")
                .and_then(|v| v.as_str())
                .map(|m| mediums.iter().any(|x| x == m))
                .unwrap_or(false)
        });
    }
    if let Some(cut) = cutoff {
        pairs.retain(|(h, _)| {
            h.get("updatedAt")
                .and_then(|v| v.as_u64())
                .map(|u| u > 0 && u >= cut)
                .unwrap_or(false)
        });
    }
    if let Some(days) = until_days {
        let upper = now_secs().saturating_sub(days.saturating_mul(86_400));
        pairs.retain(|(h, _)| {
            h.get("updatedAt")
                .and_then(|v| v.as_u64())
                .map(|u| u > 0 && u <= upper)
                .unwrap_or(false)
        });
    }
    if archived_only {
        // 项目内检索默认只看已归档到本项目的作品；记忆没有归档概念，按未归档处理。
        pairs.retain(|(h, _)| h.get("medium").and_then(|v| v.as_str()) != Some("memory"));
    }
    if sort_key == "title" {
        pairs.sort_by(|a, b| {
            let at = a.0.get("title").and_then(|v| v.as_str()).unwrap_or("");
            let bt = b.0.get("title").and_then(|v| v.as_str()).unwrap_or("");
            at.cmp(bt)
        });
    } else {
        pairs.sort_by(|a, b| {
            let au = a.0.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
            let bu = b.0.get("updatedAt").and_then(|v| v.as_u64()).unwrap_or(0);
            bu.cmp(&au).then_with(|| {
                let ak = a.0.get("workKey").and_then(|v| v.as_str()).unwrap_or("");
                let bk = b.0.get("workKey").and_then(|v| v.as_str()).unwrap_or("");
                ak.cmp(bk)
            })
        });
    }
    let total = pairs.len();
    let page: Vec<(Value, DialogueCitation)> = pairs.into_iter().skip(cursor).take(limit).collect();
    let next_cursor = if cursor.saturating_add(page.len()) < total {
        Some(cursor.saturating_add(page.len()).to_string())
    } else {
        None
    };
    let (hits, citations): (Vec<Value>, Vec<DialogueCitation>) = page.into_iter().unzip();
    let mut facet_counts: BTreeMap<String, usize> = BTreeMap::new();
    for w in works {
        *facet_counts.entry(w.medium.clone()).or_insert(0) += 1;
    }
    let facets: Vec<Value> = facet_counts
        .into_iter()
        .map(|(medium, count)| json!({ "medium": medium, "count": count }))
        .collect();
    (
        json!({
            "hits": hits,
            "count": hits.len(),
            "total": total,
            "nextCursor": next_cursor,
            "facets": facets,
            "sort": sort_key,
            "filters": {
                "mediums": mediums,
                "sinceDays": since_days,
                "untilDays": until_days,
                "archivedOnly": archived_only,
            },
            "nextFilters": ["novel", "comic", "video-project", "image-studio", "music", "character", "drawing", "image", "knowledge"],
        }),
        citations,
    )
}

#[inline(never)]
fn ro_search_project_materials(
    root: &Path,
    args: &Value,
    effective_pid: &str,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    if effective_pid.is_empty() {
        return Err("未绑定当前项目，无法检索项目资料".to_owned());
    }
    let query = args
        .get("query")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let works = scoped_works_for_project(root, effective_pid);
    let q_lower = query.to_lowercase();
    let keywords = search_extract_keywords(&q_lower);
    let (hits, citations) =
        search_collect_material_hits(root, effective_pid, &works, &q_lower, &keywords);
    Ok(search_filter_sort_page_materials(
        args, &works, hits, citations,
    ))
}

#[inline(never)]
fn ro_inspect_work_summary(
    root: &Path,
    args: &Value,
    effective_pid: &str,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    if effective_pid.is_empty() {
        return Err("未绑定当前项目，无法读取作品摘要".to_owned());
    }
    let works = scoped_works_for_project(root, effective_pid);
    let target_wk = args
        .get("workKey")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(wk) = target_wk {
        let Some(w) = works.iter().find(|w| w.work_key == wk) else {
            return Err(format!(
                "权限拒绝或未找到：作品 {wk} 不属于当前项目 {effective_pid}"
            ));
        };
        let mut detail_text = format!("作品《{}》({})：{}", w.title, w.medium, w.subtitle);
        let mut metrics = json!({ "workKey": w.work_key, "versionToken": w.version_token });
        if w.medium == "comic" {
            if let Some(comics) = comic_list(root).get("projects").and_then(|v| v.as_array()) {
                if let Some(comic) = comics
                    .iter()
                    .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                    .find(|c| c.id == w.id)
                {
                    let total = comic.panels.len();
                    let unfinished = comic
                        .panels
                        .iter()
                        .filter(|p| {
                            p.image_path
                                .as_deref()
                                .map(|s| s.trim().is_empty())
                                .unwrap_or(true)
                        })
                        .count();
                    detail_text = format!(
                        "漫画《{}》共 {} 格，已完成 {} 格，尚有 {} 格未完成出图。",
                        comic.title,
                        total,
                        total.saturating_sub(unfinished),
                        unfinished
                    );
                    metrics = json!({ "totalPanels": total, "unfinishedPanels": unfinished, "versionToken": w.version_token });
                }
            }
        }
        if w.medium == "video-project" {
            if let Some(projs) = video_project_list(root)
                .get("projects")
                .and_then(|v| v.as_array())
            {
                if let Some(proj) = projs
                    .iter()
                    .find(|p| p.get("id").and_then(|x| x.as_str()) == Some(&w.id))
                {
                    let script = proj
                        .get("scriptText")
                        .and_then(|x| x.as_str())
                        .unwrap_or("");
                    let shots = proj
                        .get("clips")
                        .and_then(|v| v.as_array())
                        .map(|a| a.len())
                        .unwrap_or(0);
                    detail_text = sanitize_untrusted_text(
                        &format!(
                            "视频工程《{}》共 {} 个镜头片段。脚本：{}",
                            w.title, shots, script
                        ),
                        320,
                    );
                    metrics = json!({ "shots": shots, "scriptChars": script.chars().count(), "versionToken": w.version_token });
                }
            }
        }
        let cit = DialogueCitation {
            source_type: w.medium.clone(),
            source_id: w.id.clone(),
            title: w.title.clone(),
            location: format!("{} · {}", w.target_page, w.work_key),
            project_id: Some(effective_pid.to_owned()),
            work_key: Some(w.work_key.clone()),
            target_page: w.target_page.clone(),
            excerpt: detail_text.clone(),
            ..Default::default()
        };
        Ok((
            json!({ "summary": detail_text, "metrics": metrics }),
            vec![cit],
        ))
    } else {
        let mut lines = Vec::new();
        let mut citations = Vec::new();
        for w in &works {
            let mut line = format!("- 《{}》[{}]：{}", w.title, w.medium, w.subtitle);
            if w.medium == "comic" {
                if let Some(comics) = comic_list(root).get("projects").and_then(|v| v.as_array()) {
                    if let Some(comic) = comics
                        .iter()
                        .filter_map(|c| serde_json::from_value::<ComicProject>(c.clone()).ok())
                        .find(|c| c.id == w.id)
                    {
                        let unfinished = comic
                            .panels
                            .iter()
                            .filter(|p| {
                                p.image_path
                                    .as_deref()
                                    .map(|s| s.trim().is_empty())
                                    .unwrap_or(true)
                            })
                            .count();
                        line = format!(
                            "- 漫画《{}》：共 {} 格，{} 格未完成出图",
                            comic.title,
                            comic.panels.len(),
                            unfinished
                        );
                    }
                }
            }
            if w.medium == "video-project" {
                if let Some(projs) = video_project_list(root)
                    .get("projects")
                    .and_then(|v| v.as_array())
                {
                    if let Some(proj) = projs
                        .iter()
                        .find(|p| p.get("id").and_then(|x| x.as_str()) == Some(&w.id))
                    {
                        let script = proj
                            .get("scriptText")
                            .and_then(|x| x.as_str())
                            .unwrap_or("");
                        if !script.trim().is_empty() {
                            line = format!(
                                "- 视频工程《{}》：脚本 {}",
                                w.title,
                                sanitize_untrusted_text(script, 160)
                            );
                        }
                    }
                }
            }
            lines.push(line.clone());
            citations.push(DialogueCitation {
                source_type: w.medium.clone(),
                source_id: w.id.clone(),
                title: w.title.clone(),
                location: format!("{} · {}", w.target_page, w.work_key),
                project_id: Some(effective_pid.to_owned()),
                work_key: Some(w.work_key.clone()),
                target_page: w.target_page.clone(),
                excerpt: line,
                ..Default::default()
            });
        }
        let summary = if lines.is_empty() {
            "当前项目下暂未关联任何作品。".to_owned()
        } else {
            lines.join("\n")
        };
        Ok((
            json!({ "summary": summary, "count": works.len() }),
            citations,
        ))
    }
}

#[inline(never)]
fn ro_list_project_characters_assets(
    root: &Path,
    _args: &Value,
    effective_pid: &str,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    if effective_pid.is_empty() {
        return Err("未绑定当前项目，无法查看角色与素材".to_owned());
    }
    let works = scoped_works_for_project(root, effective_pid);
    let chars: Vec<Value> = works
        .iter()
        .filter(|w| w.medium == "character")
        .map(|w| json!({ "id": w.id, "name": w.title, "subtitle": w.subtitle, "workKey": w.work_key }))
        .collect();
    let links = work_link_map(root);
    let assets: Vec<Value> = design_db::list_assets(root, None)
        .unwrap_or_default()
        .into_iter()
        .filter(|a| {
            let wk = format!("asset:{}", a.sha256);
            links.get(&wk).map(String::as_str) == Some(effective_pid)
        })
        .map(|a| json!({ "sha256": a.sha256, "name": a.original_name, "mime": a.mime, "bytes": a.bytes }))
        .collect();
    let citations: Vec<DialogueCitation> = works
        .iter()
        .filter(|w| w.medium == "character")
        .map(|w| DialogueCitation {
            source_type: "character".to_owned(),
            source_id: w.id.clone(),
            title: w.title.clone(),
            location: format!("character · {}", w.work_key),
            project_id: Some(effective_pid.to_owned()),
            work_key: Some(w.work_key.clone()),
            target_page: "character".to_owned(),
            excerpt: w.subtitle.clone(),
            ..Default::default()
        })
        .collect();
    Ok((
        json!({ "characters": chars, "assets": assets, "assetsCount": assets.len() }),
        citations,
    ))
}

#[inline(never)]
fn ro_check_task_status(
    root: &Path,
    _args: &Value,
    effective_pid: &str,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    let rstore: DialogueRunStore = read_json_or(&runs_path(root));
    let dlg_tasks: Vec<Value> = rstore
        .runs
        .into_iter()
        .filter(|r| {
            if effective_pid.is_empty() {
                true
            } else {
                r.project_id.as_deref() == Some(effective_pid)
            }
        })
        .take(10)
        .map(|r| {
            json!({
                "id": r.run_id,
                "domain": "dialogue",
                "intent": r.intent,
                "status": r.status,
                "projectId": r.project_id,
                "updatedAt": r.updated_at,
            })
        })
        .collect();
    let runs = design_db::list_kernel_runs(root).unwrap_or_default();
    let kernel_tasks: Vec<Value> = runs
        .into_iter()
        .filter(|r| {
            if effective_pid.is_empty() {
                true
            } else {
                r.state_json.contains(effective_pid)
            }
        })
        .take(10)
        .map(|r| json!({ "id": r.id, "domain": r.domain, "status": r.status, "updatedAt": r.updated_at }))
        .collect();
    let mut items = dlg_tasks;
    items.extend(kernel_tasks);
    Ok((json!({ "tasks": items, "count": items.len() }), Vec::new()))
}

#[inline(never)]
fn ro_verify_work_reopenable(
    root: &Path,
    args: &Value,
    effective_pid: &str,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    let wk = args.get("workKey").and_then(|v| v.as_str()).unwrap_or("");
    let (work, detail) = verify_work_reopenable_impl(root, effective_pid, wk)?;
    let cit = DialogueCitation {
        source_type: work.medium.clone(),
        source_id: work.id.clone(),
        title: work.title,
        location: format!("{} · {}", work.target_page, work.work_key),
        project_id: Some(effective_pid.to_owned()),
        work_key: Some(work.work_key),
        target_page: work.target_page,
        excerpt: "已从持久化存储重新打开核验通过".to_owned(),
        ..Default::default()
    };
    Ok((detail, vec![cit]))
}

/// 只读列出当前项目的记忆（`list_project_memory`）。
///
/// 必须已有项目：`dialogue_memory_list(root, None)` 会返回**所有项目**的记忆，
/// 所以这里先拦住空 `effective_pid`，绝不退化成跨项目列表。
/// 引用的格式与 `search_project_materials` 里的记忆命中一致；摘录经过 `sanitize_untrusted_text`。
#[inline(never)]
fn ro_list_project_memory(
    root: &Path,
    _args: &Value,
    effective_pid: &str,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    if effective_pid.is_empty() {
        return Err("未绑定当前项目，无法查看项目记忆".to_owned());
    }
    let listed = dialogue_memory_list(root, Some(effective_pid))?;
    let items = listed
        .get("memories")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let field = |m: &Value, key: &str| m.get(key).and_then(|v| v.as_str()).unwrap_or("").to_owned();
    let citations: Vec<DialogueCitation> = items
        .iter()
        .map(|m| {
            let category = field(m, "category");
            DialogueCitation {
                source_type: "memory".to_owned(),
                source_id: field(m, "id"),
                title: format!("项目记忆 · {category}"),
                location: format!("project:{effective_pid}"),
                project_id: Some(effective_pid.to_owned()),
                work_key: None,
                target_page: "dialogue".to_owned(),
                excerpt: sanitize_untrusted_text(&field(m, "content"), 140),
                ..Default::default()
            }
        })
        .collect();
    let summary = if items.is_empty() {
        "当前项目还没有已保存的项目记忆。".to_owned()
    } else {
        let mut s = format!("当前项目有 {} 条项目记忆：", items.len());
        for m in items.iter().take(12) {
            let confirmed = m
                .get("confirmed")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            s.push_str(&format!(
                "\n- [{}] {}（{}，{}）",
                field(m, "id"),
                sanitize_untrusted_text(&field(m, "content"), 140),
                field(m, "scope"),
                if confirmed {
                    "已确认"
                } else {
                    "推断，待确认"
                },
            ));
        }
        s
    };
    Ok((
        json!({ "memories": items, "count": items.len(), "summary": summary }),
        citations,
    ))
}

pub(super) fn execute_readonly_tool_for_bot(
    root: &Path,
    bot: Option<&saios_store::AgentBotProfile>,
    tool_name: &str,
    args: &Value,
    bound_project_id: Option<&str>,
) -> Result<(Value, Vec<DialogueCitation>), String> {
    ensure_bot_dialogue_tool_allowed(bot, tool_name)?;
    execute_readonly_tool(root, tool_name, args, bound_project_id)
}

pub(super) fn ensure_bot_dialogue_tool_allowed(
    bot: Option<&saios_store::AgentBotProfile>,
    tool_name: &str,
) -> Result<(), String> {
    if let Some(profile) = bot {
        if !saios_store::agent_bot_allows_dialogue_tool(profile, tool_name) {
            return Err(format!(
                "BOT_TOOL_DENIED::Bot「{}」未获准使用对话工具 {tool_name}",
                profile.name
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod list_project_memory_tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("yuncai-ro-mem-{}-{}", name, new_id("t")));
        std::fs::create_dir_all(dir.join("workspace")).unwrap();
        dir
    }

    #[test]
    fn lists_only_the_bound_project_with_citations() {
        let root = temp_root("scope");
        dialogue_memory_confirm(&root, "proj-a", "project_fact", "canon", "主角瞳色为琥珀金")
            .unwrap();
        dialogue_memory_confirm(&root, "proj-b", "project_fact", "canon", "另一项目的设定")
            .unwrap();

        let (out, cits) = execute_readonly_tool(
            &root,
            "list_project_memory",
            &json!({ "projectId": "proj-a" }),
            Some("proj-a"),
        )
        .unwrap();
        let mems = out["memories"].as_array().unwrap();
        assert_eq!(mems.len(), 1);
        assert_eq!(mems[0]["content"], "主角瞳色为琥珀金");
        assert_eq!(out["count"], 1);
        assert_eq!(cits.len(), 1);
        assert_eq!(cits[0].source_type, "memory");
        assert_eq!(cits[0].project_id.as_deref(), Some("proj-a"));
        assert!(out["summary"].as_str().unwrap().contains("已确认"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_cross_project_read() {
        let root = temp_root("cross");
        dialogue_memory_confirm(&root, "proj-b", "project_fact", "canon", "另一项目的设定")
            .unwrap();
        let err = execute_readonly_tool(
            &root,
            "list_project_memory",
            &json!({ "projectId": "proj-b" }),
            Some("proj-a"),
        )
        .unwrap_err();
        assert!(err.contains("禁止跨项目"), "{err}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn empty_project_reports_no_memories() {
        let root = temp_root("empty");
        let (out, cits) = execute_readonly_tool(
            &root,
            "list_project_memory",
            &json!({ "projectId": "proj-empty" }),
            Some("proj-empty"),
        )
        .unwrap();
        assert_eq!(out["count"], 0);
        assert!(cits.is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }
}
