//! 三层混合 JEV 引擎（L1 Rust 确定性硬规则 + L2 TypeSafe SystemOne 问题包 + 靶向修复路由器）。

use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

use crate::models::{
    FindingSeverity, JevDomain, JevFinding, JevReport, JevStage, JevVerdict, MediaObservation,
    ReferencePackRecord, RepairAction, RepairPlan, ShotRecord, StoryRecord, TakeRecord,
    new_prefixed_id, now_ms,
};
use crate::providers::capability_for_protocol;

pub const DEFAULT_MAX_AUTO_RETRIES: u32 = 2;
pub const MIN_VIDEO_MOTION_L1_DELTA: f64 = 0.025;

/// L2 TypeSafe SystemOne JEV 紧凑问题包（与 `engine/harness/src/jev.rs` 协议对齐，state <= 2000 字符）。
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct L2JevQuestionPack {
    pub stage: JevStage,
    pub state_summary: String,
    pub questions: Vec<Value>,
}

/// 为指定决策阶段构造送给 TypeSafe SystemOne JEV 的紧凑问答载荷（严格截断 <= 2000 字符）。
pub fn build_l2_question_pack(
    stage: JevStage,
    shot: &ShotRecord,
    observation: Option<&MediaObservation>,
) -> L2JevQuestionPack {
    let mut state = format!(
        "shot={} order={} time={} purpose={}; starts={}; ends={}",
        shot.shot_id,
        shot.episode_shot_order,
        shot.story_clock.display_time,
        shot.shot_purpose,
        shot.film_dsl.start_state_assertions.len(),
        shot.film_dsl.end_state_deltas.len()
    );
    if let Some(obs) = observation {
        state.push_str(&format!(
            "; media={} {}x{} dur={:?} motion_l1={:?}",
            obs.media_kind, obs.width, obs.height, obs.duration_sec, obs.mean_frame_l1_delta
        ));
    }
    if state.chars().count() > 1950 {
        state = state.chars().take(1950).collect();
    }

    let questions = match stage {
        JevStage::ShotAssetRouting => vec![
            json!({"id": "q_state_match", "type": "noul", "prompt": "当前选中的角色与道具时间态是否匹配镜头起始状态约束？"}),
            json!({"id": "q_missing_ref", "type": "choice", "choices": ["none", "character", "prop", "location"], "prompt": "是否遗漏关键视觉参考槽位？"}),
        ],
        JevStage::PromptCompileAudit => vec![
            json!({"id": "q_still_pure", "type": "noul", "prompt": "visualPrompt 是否只描述静态首帧而未混入跨时刻动作结果？"}),
            json!({"id": "q_motion_clear", "type": "noul", "prompt": "motionPrompt 是否清晰描述单一连续主体与摄影机运动？"}),
        ],
        JevStage::VideoTakeReview => vec![
            json!({"id": "q_escalate_vlm", "type": "choice", "choices": ["no", "yes"], "prompt": "是否存在高连续性风险需要触发 L3 视觉模型深审？"}),
            json!({"id": "q_repair_layer", "type": "choice", "choices": ["none", "reference_pack", "visual_prompt", "motion_prompt", "switch_provider", "human"], "prompt": "若存在问题，最可能的最小修复层是什么？"}),
        ],
        _ => vec![
            json!({"id": "q_risk_level", "type": "choice", "choices": ["low", "medium", "high"], "prompt": "本节点继续推进到下一步的叙事或视觉漂移风险等级？"}),
        ],
    };

    L2JevQuestionPack {
        stage,
        state_summary: state,
        questions,
    }
}

/// P3：外部 L2（TypeSafe SystemOne JEV）与 L3（多模态 VLM 视觉抽帧核验）合并信号。
/// 铁律：L2/L3 永远只能向 L1 结果追加观测、风险提示与靶向 findings，绝不可覆盖或跳过 L1 Blocker。
#[derive(Clone, Debug, Default)]
pub struct ExternalTierSignals {
    pub l2_trace: Option<Value>,
    pub l3_trace: Option<Value>,
    pub extra_findings: Vec<JevFinding>,
}

/// 构造 TypeSafe SystemOne JEV 协议所需的 `{ question_id: { type, instructions, criteria } }` 题目映射。
pub fn build_l2_systemone_questions(stage: JevStage) -> Value {
    match stage {
        JevStage::ShotAssetRouting => json!({
            "q_state_match": {
                "type": "noul",
                "instructions": "Does the selected character/prop story-time state match the shot startStateAssertions?",
                "criteria": {
                    "yes": "all referenced asset states align with the shot clock and start assertions",
                    "no": "there is a visible state mismatch (e.g. outfit/prop ownership/condition drift)"
                }
            },
            "q_missing_ref": {
                "type": "choice",
                "instructions": "Is any critical visual reference slot missing for identity consistency?",
                "criteria": {
                    "none": "all critical visual anchors are present",
                    "character": "a speaking or hero character reference is missing",
                    "prop": "a narrative key prop reference is missing",
                    "location": "the primary scene/location anchor is missing"
                }
            }
        }),
        JevStage::PromptCompileAudit => json!({
            "q_still_pure": {
                "type": "noul",
                "instructions": "Does visualPrompt describe a single static first frame without leaking later multi-step motion outcomes?",
                "criteria": {
                    "yes": "describes static opening composition, character pose, and start state cleanly",
                    "no": "mixes multi-step sequential actions or end-state outcomes into the still prompt"
                }
            },
            "q_motion_clear": {
                "type": "noul",
                "instructions": "Does motionPrompt clearly specify a single continuous subject action and camera motion from start state to end state?",
                "criteria": {
                    "yes": "clear, filmable single-shot motion trajectory and camera move",
                    "no": "vague, static, or overloaded with contradictory multi-cut actions"
                }
            }
        }),
        JevStage::VideoTakeReview | JevStage::KeyframeReview => json!({
            "q_escalate_vlm": {
                "type": "choice",
                "instructions": "Given the shot criticality and observed metrics, should this take be escalated to L3 multimodal VLM frame inspection?",
                "criteria": {
                    "no": "routine shot with clean L1 metrics and low continuity risk",
                    "yes": "key turning shot, weak motion, complex prop interaction, or continuity risk"
                }
            },
            "q_repair_layer": {
                "type": "choice",
                "instructions": "If quality risk exists, what is the smallest targeted repair layer?",
                "criteria": {
                    "none": "no repair needed",
                    "reference_pack": "rebind asset version or story-time state",
                    "visual_prompt": "fix still keyframe composition or identity prompt",
                    "motion_prompt": "strengthen motion trajectory while preserving keyframe",
                    "switch_provider": "switch video engine or seed after repeated motion collapse",
                    "human": "escalate to director for manual review"
                }
            }
        }),
        _ => json!({
            "q_risk_level": {
                "type": "choice",
                "instructions": "Estimate the narrative or visual continuity drift risk for advancing this node.",
                "criteria": {
                    "low": "consistent and ready to proceed",
                    "medium": "minor warning worth noting",
                    "high": "high risk of continuity break or spoiler leak"
                }
            }
        }),
    }
}

/// 供宿主侧（L2/L3 评审）构造标准化 `JevFinding`。
pub fn make_jev_finding(
    domain: JevDomain,
    severity: FindingSeverity,
    code: &str,
    summary: impl Into<String>,
    root_cause_layer: &str,
    suggested: Option<RepairAction>,
    evidence: Vec<Value>,
) -> JevFinding {
    finding(
        domain,
        severity,
        code,
        summary,
        root_cause_layer,
        suggested,
        evidence,
    )
}

fn finding(
    domain: JevDomain,
    severity: FindingSeverity,
    code: &str,
    summary: impl Into<String>,
    root_cause_layer: &str,
    suggested: Option<RepairAction>,
    evidence: Vec<Value>,
) -> JevFinding {
    JevFinding {
        finding_id: new_prefixed_id("fnd"),
        domain,
        severity,
        code: code.to_owned(),
        summary: summary.into(),
        evidence,
        root_cause_layer: root_cause_layer.to_owned(),
        suggested_repair_action: suggested,
    }
}

/// L1 确定性硬规则：Story Bible 完整性与伏笔/反转引用审计。
pub fn audit_story_bible(story: &StoryRecord) -> JevReport {
    let mut findings = Vec::new();
    if story.bible.character_bible.is_empty() {
        findings.push(finding(
            JevDomain::Narrative,
            FindingSeverity::Blocker,
            "NAR_BIBLE_NO_CHARACTERS",
            "Story Bible 缺少 character_bible 人物档案",
            "story_bible",
            Some(RepairAction::PatchStoryOrBeat),
            vec![json!({"storyId": story.story_id})],
        ));
    }
    let clue_ids: std::collections::HashSet<&str> = story
        .bible
        .clue_registry
        .iter()
        .map(|c| c.clue_id.as_str())
        .collect();
    for twist in &story.bible.twist_registry {
        for req in &twist.required_clue_ids {
            if !clue_ids.contains(req.as_str()) {
                findings.push(finding(
                    JevDomain::Narrative,
                    FindingSeverity::Blocker,
                    "NAR_CLUE_UNPLANTED",
                    format!(
                        "反转 {} 依赖线索 {}，但 clue_registry 中未登记",
                        twist.twist_id, req
                    ),
                    "story_bible",
                    Some(RepairAction::PatchStoryOrBeat),
                    vec![json!({"twistId": twist.twist_id, "missingClueId": req})],
                ));
            }
        }
    }
    finalize_report(
        &story.story_id,
        None,
        None,
        None,
        JevStage::StoryBibleAudit,
        findings,
        0,
        story.story_id.clone(),
        json!({"l1": {"status": "evaluated", "rulesEvaluated": 3}, "l2": {"status": "not_invoked"}}),
    )
}

/// L1 确定性硬规则：镜头叙事认知防剧透 + 资产版本审批 + Provider 能力 + 提示词分离检查。
pub fn audit_shot_before_generation(
    conn: &Connection,
    shot: &ShotRecord,
    pack: Option<&ReferencePackRecord>,
    target_protocol: &str,
    stage: JevStage,
) -> Result<JevReport, String> {
    audit_shot_before_generation_with_tiers(
        conn,
        shot,
        pack,
        target_protocol,
        stage,
        &ExternalTierSignals::default(),
    )
}

/// P3：三层融合的生成前预检（L1 硬规则 + 可选 L2 TypeSafe JEV 信号）。
pub fn audit_shot_before_generation_with_tiers(
    conn: &Connection,
    shot: &ShotRecord,
    pack: Option<&ReferencePackRecord>,
    target_protocol: &str,
    stage: JevStage,
    signals: &ExternalTierSignals,
) -> Result<JevReport, String> {
    let mut findings = Vec::new();
    let mut rules_evaluated = 0usize;

    // 规则 1：角色认知防剧透检查（NAR_EPISTEMIC_LEAK）
    rules_evaluated += 1;
    for line in &shot.film_dsl.audio.dialogue {
        let Some(speaker_entity) = line.speaker_entity_id.as_deref() else {
            continue;
        };
        for clue_id in &line.referenced_clue_ids {
            let state: Option<String> = conn
                .query_row(
                    "SELECT epistemic_state FROM nkg_character_knowledge
                     WHERE story_id = ?1
                       AND character_entity_id = ?2
                       AND fact_or_clue_id = ?3
                       AND (valid_from_day < ?4 OR (valid_from_day = ?4 AND valid_from_order <= ?5))
                       AND (valid_to_day IS NULL OR valid_to_day > ?4 OR (valid_to_day = ?4 AND valid_to_order > ?5))
                     ORDER BY valid_from_day DESC, valid_from_order DESC
                     LIMIT 1",
                    params![
                        shot.story_id,
                        speaker_entity,
                        clue_id,
                        shot.story_clock.day_index,
                        shot.story_clock.order_index
                    ],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("查询角色认知状态失败：{e}"))?;

            let knows = matches!(state.as_deref(), Some("knows" | "suspects"));
            // 如果本镜头自身正准备揭示该线索给该角色（endStateDelta 中包含 knows=clue_id），则允许在镜头后半段说出
            let learned_this_shot = shot.film_dsl.end_state_deltas.iter().any(|d| {
                d.entity_id == speaker_entity
                    && d.predicate == "knows"
                    && (d.to_value == *clue_id || d.clue_id.as_deref() == Some(clue_id.as_str()))
            });
            if !knows && !learned_this_shot {
                findings.push(finding(
                    JevDomain::Narrative,
                    FindingSeverity::Blocker,
                    "NAR_EPISTEMIC_LEAK",
                    format!(
                        "角色 {} 在时刻 {} 对线索 {} 处于 {} 状态，但台词提前提及了该线索",
                        speaker_entity,
                        shot.story_clock.display_time,
                        clue_id,
                        state.as_deref().unwrap_or("unaware")
                    ),
                    "script_or_beat",
                    Some(RepairAction::PatchStoryOrBeat),
                    vec![json!({
                        "speakerEntityId": speaker_entity,
                        "clueId": clue_id,
                        "epistemicState": state.unwrap_or_else(|| "unaware".to_owned()),
                        "dialogue": line.text,
                    })],
                ));
            }
        }
    }

    // 规则 2：检查 ReferencePack 中资产版本均已 approved（PRD_ASSET_VERSION_UNAPPROVED）
    rules_evaluated += 1;
    if let Some(rfp) = pack {
        for item in &rfp.items {
            if !item.asset_id.starts_with("ast_") {
                continue;
            }
            let status: Option<String> = conn
                .query_row(
                    "SELECT approval_status FROM asset_versions WHERE version_id = ?1",
                    params![&item.asset_version_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("校验资产版本审批态失败：{e}"))?;
            if status.as_deref() != Some("approved") {
                findings.push(finding(
                    JevDomain::Production,
                    FindingSeverity::Blocker,
                    "PRD_ASSET_VERSION_UNAPPROVED",
                    format!(
                        "资产 {} 的版本 {} 状态为 {}，尚未批准定稿",
                        item.asset_id,
                        item.asset_version_id,
                        status.as_deref().unwrap_or("missing")
                    ),
                    "reference_pack",
                    Some(RepairAction::RebindReferencePack),
                    vec![json!({"assetId": item.asset_id, "versionId": item.asset_version_id})],
                ));
            }
        }
        if !rfp.degraded_slots.is_empty() {
            findings.push(finding(
                JevDomain::Production,
                FindingSeverity::Warn,
                "PRD_REFERENCE_SLOTS_DEGRADED",
                format!(
                    "目标模型槽位预算 {}，有 {} 个参考槽位已显式降级为文本约束",
                    rfp.max_slots_budget,
                    rfp.degraded_slots.len()
                ),
                "reference_pack",
                None,
                vec![json!({"degradedSlots": rfp.degraded_slots})],
            ));
        }
    }

    // 规则 3：Provider 能力边界检查（PRD_PROVIDER_CAPABILITY_EXCEEDED）
    rules_evaluated += 1;
    let caps = capability_for_protocol(target_protocol);
    if caps.medium == "video" {
        let req_sec = shot.duration_sec.round() as u32;
        if !caps.supported_durations_sec.is_empty()
            && !caps.supported_durations_sec.contains(&req_sec)
        {
            findings.push(finding(
                JevDomain::Production,
                FindingSeverity::Warn,
                "PRD_PROVIDER_CAPABILITY_EXCEEDED",
                format!(
                    "镜头时长 {}s 不在 {} 支持档位 {:?} 内，提交前需裁剪对齐",
                    req_sec, caps.display_name, caps.supported_durations_sec
                ),
                "provider_config",
                Some(RepairAction::SwitchProviderOrSeed),
                vec![json!({"requestedSec": req_sec, "supported": caps.supported_durations_sec})],
            ));
        }
    }

    // 规则 4：首帧静态提示词纯净度检查（CIN_PROMPT_MIXED_MOTION_IN_STILL）
    rules_evaluated += 1;
    if let Some(prompts) = shot.compiled_prompts.as_ref() {
        let still = &prompts.visual_prompt.positive;
        let bad_motion_phrases = ["随后转身离开", "接着跑向", "然后突然爆炸", "先拿起再放下"];
        if let Some(hit) = bad_motion_phrases.iter().find(|p| still.contains(**p)) {
            findings.push(finding(
                JevDomain::Cinematic,
                FindingSeverity::Blocker,
                "CIN_PROMPT_MIXED_MOTION_IN_STILL",
                format!(
                    "visualPrompt 静态首帧描述混入了多步过程动作词「{hit}」，应移入 motionPrompt"
                ),
                "visual_prompt",
                Some(RepairAction::RecompileVisualPrompt),
                vec![json!({"matchedPhrase": hit})],
            ));
        }
    }

    findings.extend(signals.extra_findings.iter().cloned());

    let l2_trace = signals.l2_trace.clone().unwrap_or_else(
        || json!({"status": "fallback", "source": "fallback", "reason": "l2_not_invoked"}),
    );
    let l3_trace = signals
        .l3_trace
        .clone()
        .unwrap_or_else(|| json!({"status": "not_applicable"}));

    let report = finalize_report(
        &shot.story_id,
        Some(shot.episode_id.clone()),
        Some(shot.shot_id.clone()),
        None,
        stage,
        findings,
        0,
        shot.shot_id.clone(),
        json!({
            "l1": {"status": "evaluated", "rulesEvaluated": rules_evaluated},
            "l2": l2_trace,
            "l3": l3_trace
        }),
    );
    save_jev_report(conn, &report)?;
    Ok(report)
}

/// L1 确定性硬规则 + 靶向修复路由：视频 / 首帧 Take 观测结果审核。
pub fn review_observed_take(
    conn: &Connection,
    shot: &ShotRecord,
    take: &TakeRecord,
    prior_attempts_for_stage: u32,
) -> Result<JevReport, String> {
    review_observed_take_with_tiers(
        conn,
        shot,
        take,
        prior_attempts_for_stage,
        &ExternalTierSignals::default(),
    )
}

/// P3：三层融合的 Take 质量评审（L1 不可绕过 + L2 TypeSafe JEV + L3 多模态 VLM 视觉核验）。
pub fn review_observed_take_with_tiers(
    conn: &Connection,
    shot: &ShotRecord,
    take: &TakeRecord,
    prior_attempts_for_stage: u32,
    signals: &ExternalTierSignals,
) -> Result<JevReport, String> {
    let mut findings = Vec::new();
    let stage = if take.stage == "video" {
        JevStage::VideoTakeReview
    } else {
        JevStage::KeyframeReview
    };

    let Some(obs) = take.observation.as_ref() else {
        findings.push(finding(
            JevDomain::Production,
            FindingSeverity::Blocker,
            "PRD_MEDIA_UNOBSERVED",
            "Take 尚未经过 Observed 媒体观测阶段，禁止进入评审",
            "observer",
            None,
            vec![json!({"takeId": take.take_id})],
        ));
        let report = finalize_report(
            &shot.story_id,
            Some(shot.episode_id.clone()),
            Some(shot.shot_id.clone()),
            Some(take.take_id.clone()),
            stage,
            findings,
            prior_attempts_for_stage,
            shot.shot_id.clone(),
            json!({"l1": {"status": "failed_precondition"}}),
        );
        save_jev_report(conn, &report)?;
        return Ok(report);
    };

    if !obs.magic_valid || obs.width == 0 || obs.height == 0 {
        findings.push(finding(
            JevDomain::Production,
            FindingSeverity::Blocker,
            "PRD_MEDIA_FILE_CORRUPT",
            format!(
                "媒体文件校验失败（magicValid={}, {}x{}）",
                obs.magic_valid, obs.width, obs.height
            ),
            "provider_output",
            Some(if take.stage == "video" {
                RepairAction::RegenVideoTake
            } else {
                RepairAction::RegenKeyframe
            }),
            vec![json!({"takeId": take.take_id, "mime": obs.mime})],
        ));
    }

    if take.stage == "video" {
        if let Some(delta) = obs.mean_frame_l1_delta {
            if delta < MIN_VIDEO_MOTION_L1_DELTA {
                findings.push(finding(
                    JevDomain::Cinematic,
                    FindingSeverity::Blocker,
                    "CIN_STATIC_OR_WEAK_MOTION",
                    format!(
                        "视频首/中/尾帧实测运动幅度过弱（mean_frame_l1_delta={delta:.4} < {MIN_VIDEO_MOTION_L1_DELTA}），疑似死图或未完成动作"
                    ),
                    "motion_prompt_or_provider",
                    Some(if prior_attempts_for_stage >= 1 {
                        RepairAction::SwitchProviderOrSeed
                    } else {
                        RepairAction::RecompileMotionPrompt
                    }),
                    vec![json!({
                        "meanFrameL1Delta": delta,
                        "threshold": MIN_VIDEO_MOTION_L1_DELTA,
                        "lastFrameCas": obs.last_frame_cas_sha256,
                    })],
                ));
            }
        }
        if obs.duration_sec.unwrap_or(0.0) <= 0.2 {
            findings.push(finding(
                JevDomain::Production,
                FindingSeverity::Blocker,
                "PRD_MEDIA_FILE_CORRUPT",
                "视频实测时长异常（<= 0.2s）",
                "provider_output",
                Some(RepairAction::RegenVideoTake),
                vec![json!({"durationSec": obs.duration_sec})],
            ));
        }
    }

    findings.extend(signals.extra_findings.iter().cloned());

    let l2_trace = signals.l2_trace.clone().unwrap_or_else(
        || json!({"status": "fallback", "source": "fallback", "reason": "l2_not_invoked"}),
    );
    let l3_trace = signals.l3_trace.clone().unwrap_or_else(|| {
        if shot.film_dsl.is_key_turning_shot {
            json!({"status": "recommended", "l3SkippedReason": "awaiting_explicit_deep_review"})
        } else {
            json!({"status": "skipped", "l3SkippedReason": "not_triggered"})
        }
    });
    let report = finalize_report(
        &shot.story_id,
        Some(shot.episode_id.clone()),
        Some(shot.shot_id.clone()),
        Some(take.take_id.clone()),
        stage,
        findings,
        prior_attempts_for_stage,
        shot.shot_id.clone(),
        json!({
            "l1": {"status": "evaluated", "rulesEvaluated": 4},
            "l2": l2_trace,
            "l3": l3_trace
        }),
    );
    save_jev_report(conn, &report)?;
    Ok(report)
}

/// 靶向修复路由器：按最高优先级 Blocker 计算最小修复动作并执行防无限烧钱上限。
pub fn compute_repair_plan(
    findings: &[JevFinding],
    target_entity_id: &str,
    prior_attempts_for_stage: u32,
) -> Option<RepairPlan> {
    let blocker = findings
        .iter()
        .find(|f| f.severity == FindingSeverity::Blocker)?;

    if prior_attempts_for_stage >= DEFAULT_MAX_AUTO_RETRIES {
        return Some(RepairPlan {
            action: RepairAction::HumanEscalation,
            target_entity_id: target_entity_id.to_owned(),
            preserve_keyframe: true,
            patch_hints: vec![format!(
                "已达到单镜自动重试上限（{DEFAULT_MAX_AUTO_RETRIES} 次），暂停自动扣费并交由作者对比历史 Take 决策"
            )],
            max_auto_retries: DEFAULT_MAX_AUTO_RETRIES,
            requires_human_approval: true,
        });
    }

    let action = blocker
        .suggested_repair_action
        .unwrap_or(RepairAction::HumanEscalation);
    let preserve_keyframe = matches!(
        action,
        RepairAction::RecompileMotionPrompt
            | RepairAction::RegenVideoTake
            | RepairAction::SwitchProviderOrSeed
            | RepairAction::HumanEscalation
    );

    let hint = match action {
        RepairAction::RecompileMotionPrompt => {
            "保留已通过首帧，强化 motionPrompt 的主体起止轨迹与摄像头运动描述后仅重跑视频 Take"
        }
        RepairAction::SwitchProviderOrSeed => {
            "保留已通过首帧与 DSL，建议在 Seedance / Wan2.2-14B 之间切换视频引擎或更换随机种子"
        }
        RepairAction::RebindReferencePack => {
            "请先批准或切换到正确的资产版本/故事时刻状态，重新组装 ReferencePack"
        }
        RepairAction::PatchStoryOrBeat => "请先修正剧本/节拍层叙事或角色认知冲突，再推进下游镜头",
        RepairAction::RecompileVisualPrompt | RepairAction::RegenKeyframe => {
            "修正 visualPrompt 静态首帧描述后重新生成该镜首帧"
        }
        RepairAction::RegenVideoTake => "保留首帧，重新提交该镜视频 Take",
        RepairAction::HumanEscalation => "交由作者人工审阅并决定是否覆盖或修改设定",
    };

    Some(RepairPlan {
        action,
        target_entity_id: target_entity_id.to_owned(),
        preserve_keyframe,
        patch_hints: vec![hint.to_owned(), blocker.summary.clone()],
        max_auto_retries: DEFAULT_MAX_AUTO_RETRIES,
        requires_human_approval: matches!(
            action,
            RepairAction::HumanEscalation | RepairAction::PatchStoryOrBeat
        ),
    })
}

#[allow(clippy::too_many_arguments)]
fn finalize_report(
    story_id: &str,
    episode_id: Option<String>,
    shot_id: Option<String>,
    take_id: Option<String>,
    stage: JevStage,
    findings: Vec<JevFinding>,
    prior_attempts: u32,
    target_entity_id: String,
    tier_trace: Value,
) -> JevReport {
    let has_blocker = findings
        .iter()
        .any(|f| f.severity == FindingSeverity::Blocker);
    let has_warn = findings.iter().any(|f| f.severity == FindingSeverity::Warn);
    let repair_plan = compute_repair_plan(&findings, &target_entity_id, prior_attempts);

    let verdict = if has_blocker {
        if findings
            .iter()
            .any(|f| f.code == "PRD_COMMIT_BARRIER_BLOCKED" || f.code == "PRD_MEDIA_UNOBSERVED")
        {
            JevVerdict::Blocked
        } else if repair_plan
            .as_ref()
            .is_some_and(|p| p.action == RepairAction::HumanEscalation)
        {
            JevVerdict::HumanReviewRequired
        } else {
            JevVerdict::RepairRequired
        }
    } else if has_warn {
        JevVerdict::PassWithWarnings
    } else {
        JevVerdict::Pass
    };

    let mut domain_scores = BTreeMap::new();
    for (name, dom) in [
        ("narrative", JevDomain::Narrative),
        ("visual", JevDomain::Visual),
        ("cinematic", JevDomain::Cinematic),
        ("production", JevDomain::Production),
    ] {
        let mut score: f64 = 1.0;
        for f in findings.iter().filter(|f| f.domain == dom) {
            match f.severity {
                FindingSeverity::Blocker => score -= 0.55,
                FindingSeverity::Warn => score -= 0.15,
                FindingSeverity::Info => {}
            }
        }
        domain_scores.insert(name.to_owned(), score.clamp(0.0, 1.0));
    }
    let overall_score = domain_scores.values().sum::<f64>() / domain_scores.len() as f64;

    JevReport {
        report_id: new_prefixed_id("jev"),
        story_id: story_id.to_owned(),
        episode_id,
        shot_id,
        take_id,
        stage,
        verdict,
        overall_score,
        domain_scores,
        tier_trace,
        findings,
        repair_plan,
        created_at: now_ms(),
    }
}

pub fn save_jev_report(conn: &Connection, report: &JevReport) -> Result<(), String> {
    conn.execute(
        "INSERT INTO jev_reports
         (report_id, story_id, episode_id, shot_id, take_id, stage, verdict, overall_score, domain_scores_json, tier_trace_json, findings_json, repair_plan_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            report.report_id,
            report.story_id,
            report.episode_id,
            report.shot_id,
            report.take_id,
            report.stage.as_str(),
            report.verdict.as_str(),
            report.overall_score,
            serde_json::to_string(&report.domain_scores).map_err(|e| e.to_string())?,
            serde_json::to_string(&report.tier_trace).map_err(|e| e.to_string())?,
            serde_json::to_string(&report.findings).map_err(|e| e.to_string())?,
            report
                .repair_plan
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(|e| e.to_string())?,
            report.created_at,
        ],
    )
    .map_err(|e| format!("保存 JEV 报告失败：{e}"))?;
    Ok(())
}
