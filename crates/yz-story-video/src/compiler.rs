//! Reference Pack 组装器与 StoryFilm DSL 三提示词编译器（严格对齐 ASSET_SCHEMA & STORY_SCHEMA）。

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};

use crate::models::{
    AssetCanonicalSpec, AssetVisualSlot, AudioPromptSpec, CompiledShotPrompts,
    DegradedReferenceSlot, PromptPair, ReferencePackItem, ReferencePackRecord, ShotRecord,
    StoryClock, StoryFilmDsl, new_prefixed_id, now_ms,
};
use crate::providers::capability_for_protocol;

fn sha256_hex(input: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(input);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

struct ResolvedAssetSlot {
    asset_id: String,
    name: String,
    canonical_spec: AssetCanonicalSpec,
    version_id: String,
    state_id: Option<String>,
    state_summary: Option<String>,
    cas_sha256: Option<String>,
}

/// 查询某资产当前激活版本，以及在 `clock` 时刻已提交的权威 `AssetStoryState`。
fn resolve_asset_at_clock(
    conn: &Connection,
    asset_id: &str,
    clock: &StoryClock,
) -> Result<Option<ResolvedAssetSlot>, String> {
    let row: Option<(String, String, Option<String>)> = conn
        .query_row(
            "SELECT name, canonical_spec_json, active_version_id FROM assets WHERE asset_id = ?1",
            params![asset_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("查询资产 {asset_id} 失败：{e}"))?;

    let Some((name, canonical_json, active_version_id)) = row else {
        return Ok(None);
    };
    let canonical_spec: AssetCanonicalSpec =
        serde_json::from_str(&canonical_json).unwrap_or_default();

    let Some(version_id) = active_version_id else {
        return Ok(None);
    };

    let version_row: Option<String> = conn
        .query_row(
            "SELECT visual_slots_json FROM asset_versions WHERE version_id = ?1",
            params![&version_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("查询资产版本 {version_id} 失败：{e}"))?;

    let Some(slots_json) = version_row else {
        return Ok(None);
    };
    let visual_slots: Vec<AssetVisualSlot> = serde_json::from_str(&slots_json).unwrap_or_default();
    let default_cas = visual_slots
        .first()
        .map(|s| s.cas_sha256.clone())
        .filter(|s| !s.trim().is_empty());

    // 查询 AS OF story_clock 的最新 committed 故事时刻状态
    let state_row: Option<(String, String, Option<String>)> = conn
        .query_row(
            "SELECT state_id, state_payload_json, state_visual_override_cas_sha256
             FROM asset_story_states
             WHERE asset_id = ?1
               AND commit_status = 'committed'
               AND (valid_from_day < ?2 OR (valid_from_day = ?2 AND valid_from_order <= ?3))
               AND (valid_to_day IS NULL OR valid_to_day > ?2 OR (valid_to_day = ?2 AND valid_to_order > ?3))
             ORDER BY valid_from_day DESC, valid_from_order DESC, created_at DESC
             LIMIT 1",
            params![asset_id, clock.day_index, clock.order_index],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| format!("查询资产时间态 {asset_id} 失败：{e}"))?;

    let (state_id, state_summary, override_cas) = match state_row {
        Some((sid, payload_json, ov_cas)) => (Some(sid), Some(payload_json), ov_cas),
        None => (None, None, None),
    };

    let chosen_cas = override_cas
        .filter(|s| !s.trim().is_empty())
        .or(default_cas);

    Ok(Some(ResolvedAssetSlot {
        asset_id: asset_id.to_owned(),
        name,
        canonical_spec,
        version_id,
        state_id,
        state_summary,
        cas_sha256: chosen_cas,
    }))
}

struct CandidateSlot {
    priority: u8,
    role: String,
    asset_id: String,
    asset_version_id: String,
    state_id: Option<String>,
    cas_sha256: String,
    weight: f64,
    label: String,
}

/// P2：导演可显式干预 ReferencePack 槽位编排的覆盖项。
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReferencePackOverrides {
    /// 强制提升至 P1 高优的资产 ID 列表
    pub pinned_asset_ids: Vec<String>,
    /// 显式排除出图像参考槽位的资产 ID（仍保留在文本提示词约束中，并记录 degraded_slots）
    pub excluded_asset_ids: Vec<String>,
    /// 可选自定义槽位预算（上限 8，用于测试或对齐多图参考模型）
    pub slot_budget_override: Option<usize>,
    /// 显式开关是否继承上一镜尾帧接戏
    pub inherit_prev_tail_frame: Option<bool>,
    /// 上一镜 ID（用于建立 `inherits_prev_tail_frame` 依赖边）
    pub prev_shot_id: Option<String>,
}

/// 按 P0–P5 优先级与目标模型槽位预算组装不可变 `ReferencePack`，记录所有降级槽位并写入依赖边。
pub fn assemble_reference_pack(
    conn: &Connection,
    shot: &ShotRecord,
    stage: &str,
    target_provider_id: &str,
    target_protocol: &str,
    target_model_id: &str,
    first_frame_cas_sha256: Option<&str>,
    prev_shot_tail_frame_cas: Option<&str>,
) -> Result<ReferencePackRecord, String> {
    assemble_reference_pack_with_overrides(
        conn,
        shot,
        stage,
        target_provider_id,
        target_protocol,
        target_model_id,
        first_frame_cas_sha256,
        prev_shot_tail_frame_cas,
        &ReferencePackOverrides::default(),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn assemble_reference_pack_with_overrides(
    conn: &Connection,
    shot: &ShotRecord,
    stage: &str,
    target_provider_id: &str,
    target_protocol: &str,
    target_model_id: &str,
    first_frame_cas_sha256: Option<&str>,
    prev_shot_tail_frame_cas: Option<&str>,
    overrides: &ReferencePackOverrides,
) -> Result<ReferencePackRecord, String> {
    let caps = capability_for_protocol(target_protocol);
    let default_budget = if stage == "video" {
        let base = caps.max_reference_images;
        if caps.supports_first_frame && base == 0 {
            1
        } else {
            base.max(usize::from(caps.supports_first_frame))
        }
    } else {
        caps.max_reference_images.max(1)
    };
    let max_slots_budget = overrides
        .slot_budget_override
        .map(|b| b.clamp(1, 8))
        .unwrap_or(default_budget);
    let pinned_set: HashSet<&str> = overrides
        .pinned_asset_ids
        .iter()
        .map(String::as_str)
        .collect();
    let excluded_set: HashSet<&str> = overrides
        .excluded_asset_ids
        .iter()
        .map(String::as_str)
        .collect();
    let use_prev_tail = overrides
        .inherit_prev_tail_frame
        .unwrap_or(shot.film_dsl.transition_out.inherits_prev_tail_frame);

    let mut candidates: Vec<CandidateSlot> = Vec::new();
    let mut degraded: Vec<DegradedReferenceSlot> = Vec::new();
    let mut seen_assets: HashSet<String> = HashSet::new();

    // P0: 视频阶段已审核通过的首帧
    if stage == "video" {
        if let Some(ff_cas) = first_frame_cas_sha256.filter(|s| !s.trim().is_empty()) {
            candidates.push(CandidateSlot {
                priority: 0,
                role: "first_frame".to_owned(),
                asset_id: format!("shot_keyframe:{}", shot.shot_id),
                asset_version_id: format!("shot_v{}", shot.version),
                state_id: None,
                cas_sha256: ff_cas.to_owned(),
                weight: 1.0,
                label: "首帧锚点".to_owned(),
            });
        }
    }

    // P1: 主表演角色身份/当前时间态
    for (idx, cast) in shot.film_dsl.cast.iter().enumerate() {
        if !seen_assets.insert(cast.asset_id.clone()) {
            continue;
        }
        let role = if idx == 0 {
            "hero_character_identity"
        } else {
            "hero_prop_or_secondary_char"
        };
        let priority = if idx == 0 { 1 } else { 2 };
        if let Some(resolved) = resolve_asset_at_clock(conn, &cast.asset_id, &shot.story_clock)? {
            if let Some(cas) = resolved.cas_sha256 {
                candidates.push(CandidateSlot {
                    priority,
                    role: role.to_owned(),
                    asset_id: resolved.asset_id,
                    asset_version_id: resolved.version_id,
                    state_id: resolved.state_id,
                    cas_sha256: cas,
                    weight: if idx == 0 { 1.0 } else { 0.88 },
                    label: resolved.name,
                });
            } else {
                degraded.push(DegradedReferenceSlot {
                    role: role.to_owned(),
                    asset_id: Some(cast.asset_id.clone()),
                    reason: "asset_missing_visual_cas".to_owned(),
                    fallback: "injected_into_visual_prompt".to_owned(),
                });
            }
        }
    }

    // P2: 关键道具
    for prop in &shot.film_dsl.props {
        if !seen_assets.insert(prop.asset_id.clone()) {
            continue;
        }
        if let Some(resolved) = resolve_asset_at_clock(conn, &prop.asset_id, &shot.story_clock)? {
            if let Some(cas) = resolved.cas_sha256 {
                candidates.push(CandidateSlot {
                    priority: 2,
                    role: "hero_prop_or_secondary_char".to_owned(),
                    asset_id: resolved.asset_id,
                    asset_version_id: resolved.version_id,
                    state_id: resolved.state_id,
                    cas_sha256: cas,
                    weight: 0.9,
                    label: resolved.name,
                });
            } else {
                degraded.push(DegradedReferenceSlot {
                    role: "hero_prop_or_secondary_char".to_owned(),
                    asset_id: Some(prop.asset_id.clone()),
                    reason: "asset_missing_visual_cas".to_owned(),
                    fallback: "injected_into_visual_prompt".to_owned(),
                });
            }
        }
    }

    // P3: 场景灯光/空间锚点
    if !shot.film_dsl.location.asset_id.trim().is_empty()
        && seen_assets.insert(shot.film_dsl.location.asset_id.clone())
    {
        if let Some(resolved) =
            resolve_asset_at_clock(conn, &shot.film_dsl.location.asset_id, &shot.story_clock)?
        {
            if let Some(cas) = resolved.cas_sha256 {
                candidates.push(CandidateSlot {
                    priority: 3,
                    role: "location_anchor".to_owned(),
                    asset_id: resolved.asset_id,
                    asset_version_id: resolved.version_id,
                    state_id: resolved.state_id,
                    cas_sha256: cas,
                    weight: 0.8,
                    label: resolved.name,
                });
            }
        }
    }

    // P4: 上一镜尾帧接戏（仅显式声明或导演覆盖启用时生效）
    let mut bound_prev_tail = false;
    if use_prev_tail {
        if let Some(tail_cas) = prev_shot_tail_frame_cas.filter(|s| !s.trim().is_empty()) {
            bound_prev_tail = true;
            candidates.push(CandidateSlot {
                priority: 4,
                role: "prev_shot_tail_frame".to_owned(),
                asset_id: format!("prev_tail:{}", shot.shot_id),
                asset_version_id: "tail_v1".to_owned(),
                state_id: None,
                cas_sha256: tail_cas.to_owned(),
                weight: 0.75,
                label: "上一镜尾帧接戏".to_owned(),
            });
        }
    }

    // 导演显式置顶的其它剧集资产（允许临时引入本镜 DSL 未列出的道具/角色/风格参考）
    for pin_aid in &overrides.pinned_asset_ids {
        if excluded_set.contains(pin_aid.as_str()) || !seen_assets.insert(pin_aid.clone()) {
            continue;
        }
        if let Some(resolved) = resolve_asset_at_clock(conn, pin_aid, &shot.story_clock)? {
            if let Some(cas) = resolved.cas_sha256 {
                candidates.push(CandidateSlot {
                    priority: 1,
                    role: "director_pinned_asset".to_owned(),
                    asset_id: resolved.asset_id,
                    asset_version_id: resolved.version_id,
                    state_id: resolved.state_id,
                    cas_sha256: cas,
                    weight: 0.95,
                    label: resolved.name,
                });
            }
        }
    }

    // P5: 剧集全局风格锚点
    let style_asset_id: Option<String> = conn
        .query_row(
            "SELECT asset_id FROM assets WHERE story_id = ?1 AND asset_family = 'style' ORDER BY updated_at DESC LIMIT 1",
            params![&shot.story_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("查询风格资产失败：{e}"))?;
    if let Some(sid) = style_asset_id {
        if seen_assets.insert(sid.clone()) {
            if let Some(resolved) = resolve_asset_at_clock(conn, &sid, &shot.story_clock)? {
                if let Some(cas) = resolved.cas_sha256 {
                    candidates.push(CandidateSlot {
                        priority: 5,
                        role: "style_anchor".to_owned(),
                        asset_id: resolved.asset_id,
                        asset_version_id: resolved.version_id,
                        state_id: resolved.state_id,
                        cas_sha256: cas,
                        weight: 0.65,
                        label: resolved.name,
                    });
                }
            }
        }
    }

    // 应用导演置顶优先级与显式排除规则
    let mut filtered_candidates = Vec::new();
    for mut cand in candidates {
        if excluded_set.contains(cand.asset_id.as_str()) {
            degraded.push(DegradedReferenceSlot {
                role: cand.role,
                asset_id: Some(cand.asset_id),
                reason: "excluded_by_director".to_owned(),
                fallback: "text_constraint_only".to_owned(),
            });
            continue;
        }
        if pinned_set.contains(cand.asset_id.as_str()) && cand.priority > 1 {
            cand.priority = 1;
        }
        filtered_candidates.push(cand);
    }
    filtered_candidates.sort_by_key(|c| c.priority);

    let mut items: Vec<ReferencePackItem> = Vec::new();
    for cand in filtered_candidates {
        if items.len() < max_slots_budget {
            let slot_index = items.len() + 1;
            items.push(ReferencePackItem {
                slot_index,
                role: cand.role,
                asset_id: cand.asset_id,
                asset_version_id: cand.asset_version_id,
                state_id: cand.state_id,
                cas_sha256: cand.cas_sha256,
                weight: cand.weight,
                prompt_alias: format!("图{slot_index}（{}）", cand.label),
            });
        } else {
            degraded.push(DegradedReferenceSlot {
                role: cand.role,
                asset_id: Some(cand.asset_id),
                reason: format!("exceeded_provider_slot_budget:{max_slots_budget}"),
                fallback: "injected_into_visual_prompt".to_owned(),
            });
        }
    }

    let hash_seed = serde_json::json!({
        "shotId": shot.shot_id,
        "stage": stage,
        "targetModelId": target_model_id,
        "items": &items,
        "degradedSlots": &degraded,
    });
    let pack_hash = format!(
        "sha256:{}",
        sha256_hex(
            serde_json::to_string(&hash_seed)
                .unwrap_or_default()
                .as_bytes()
        )
    );
    let pack = ReferencePackRecord {
        pack_id: new_prefixed_id("rfp"),
        shot_id: shot.shot_id.clone(),
        stage: stage.to_owned(),
        target_provider_id: target_provider_id.to_owned(),
        target_model_id: target_model_id.to_owned(),
        max_slots_budget,
        pack_hash,
        items,
        degraded_slots: degraded,
        created_at: now_ms(),
    };

    // 落盘冻结 ReferencePack 与资产依赖边（供 STALE 增量传播）
    conn.execute(
        "INSERT INTO reference_packs
         (pack_id, shot_id, stage, target_provider_id, target_model_id, max_slots_budget, pack_hash, items_json, degraded_slots_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            pack.pack_id,
            pack.shot_id,
            pack.stage,
            pack.target_provider_id,
            pack.target_model_id,
            pack.max_slots_budget as i64,
            pack.pack_hash,
            serde_json::to_string(&pack.items).map_err(|e| e.to_string())?,
            serde_json::to_string(&pack.degraded_slots).map_err(|e| e.to_string())?,
            pack.created_at,
        ],
    )
    .map_err(|e| format!("保存 ReferencePack 失败：{e}"))?;

    for item in &pack.items {
        if item.asset_id.starts_with("ast_") {
            conn.execute(
                "INSERT OR IGNORE INTO asset_dependencies
                 (dependency_id, story_id, upstream_kind, upstream_id, downstream_kind, downstream_id, dependency_type, created_at)
                 VALUES (?1, ?2, 'asset', ?3, 'shot', ?4, 'uses_asset_version', ?5)",
                params![
                    new_prefixed_id("dep"),
                    shot.story_id,
                    item.asset_id,
                    shot.shot_id,
                    pack.created_at,
                ],
            )
            .map_err(|e| format!("写入资产依赖边失败：{e}"))?;
        }
        if let Some(state_id) = item.state_id.as_deref() {
            conn.execute(
                "INSERT OR IGNORE INTO asset_dependencies
                 (dependency_id, story_id, upstream_kind, upstream_id, downstream_kind, downstream_id, dependency_type, created_at)
                 VALUES (?1, ?2, 'asset_state', ?3, 'shot', ?4, 'uses_asset_state', ?5)",
                params![
                    new_prefixed_id("dep"),
                    shot.story_id,
                    state_id,
                    shot.shot_id,
                    pack.created_at,
                ],
            )
            .map_err(|e| format!("写入状态依赖边失败：{e}"))?;
        }
    }

    // 即使某资产因槽位预算被降级为文本锚定，也仍属于本镜依赖资产（修改外观仍需触发 STALE）
    for deg in &pack.degraded_slots {
        if let Some(aid) = deg.asset_id.as_deref().filter(|s| s.starts_with("ast_")) {
            conn.execute(
                "INSERT OR IGNORE INTO asset_dependencies
                 (dependency_id, story_id, upstream_kind, upstream_id, downstream_kind, downstream_id, dependency_type, created_at)
                 VALUES (?1, ?2, 'asset', ?3, 'shot', ?4, 'uses_asset_version', ?5)",
                params![
                    new_prefixed_id("dep"),
                    shot.story_id,
                    aid,
                    shot.shot_id,
                    pack.created_at,
                ],
            )
            .map_err(|e| format!("写入降级资产依赖边失败：{e}"))?;
        }
    }

    if bound_prev_tail {
        if let Some(prev_sid) = overrides
            .prev_shot_id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
        {
            conn.execute(
                "INSERT OR IGNORE INTO asset_dependencies
                 (dependency_id, story_id, upstream_kind, upstream_id, downstream_kind, downstream_id, dependency_type, created_at)
                 VALUES (?1, ?2, 'shot', ?3, 'shot', ?4, 'inherits_prev_tail_frame', ?5)",
                params![
                    new_prefixed_id("dep"),
                    shot.story_id,
                    prev_sid,
                    shot.shot_id,
                    pack.created_at,
                ],
            )
            .map_err(|e| format!("写入尾帧接戏依赖边失败：{e}"))?;
        }
    }

    conn.execute(
        "UPDATE shots SET reference_pack_id = ?1, updated_at = ?2 WHERE shot_id = ?3",
        params![pack.pack_id, pack.created_at, shot.shot_id],
    )
    .map_err(|e| format!("绑定 Shot.reference_pack_id 失败：{e}"))?;

    Ok(pack)
}

fn format_state_summary(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if let Some(obj) = val.as_object() {
            let parts: Vec<String> = obj
                .iter()
                .filter(|(k, v)| !(k.as_str() == "status" && v.as_str() == Some("initial")))
                .filter_map(|(k, v)| {
                    let txt = match v {
                        serde_json::Value::Null => return None,
                        serde_json::Value::String(s) => s.trim().to_owned(),
                        serde_json::Value::Bool(b) => {
                            if *b {
                                "是".to_owned()
                            } else {
                                "否".to_owned()
                            }
                        }
                        other => other.to_string(),
                    };
                    if txt.is_empty() {
                        None
                    } else {
                        Some(format!("{k}={txt}"))
                    }
                })
                .collect();
            if parts.is_empty() {
                return None;
            }
            return Some(parts.join("；"));
        }
    }
    Some(trimmed.to_owned())
}

fn human_framing_zh(framing: &str) -> &str {
    match framing.trim() {
        "extreme_wide" => "大远景（极广阔环境压迫感）",
        "wide_establishing" => "建立全景（交代空间环境与站位关系）",
        "medium_shot" => "中景（展现人物上半身与动作交互）",
        "medium_closeup" => "中近景（胸以上构图，突出表情与对峙张力）",
        "close_up" => "特写（聚焦单人面部微表情或关键局部动作）",
        "extreme_closeup" => "极特写/大特写（微距聚焦眼部、手部或道具文字细节）",
        other => other,
    }
}

fn human_angle_zh(angle: &str) -> &str {
    match angle.trim() {
        "high_angle" => "高位俯拍视角（自上而下压迫俯视）",
        "low_angle" => "低位仰拍视角（自下而上抬头仰视）",
        "over_shoulder_left" => "过左肩正打镜头（前景虚化左肩，焦点锁定对面人物正面/半侧面）",
        "over_shoulder_right" => "过右肩反打镜头（前景虚化右肩，焦点锁定对面人物正面/半侧面）",
        "dutch_angle" => "倾斜荷兰角构图（强烈悬疑失衡张力）",
        "top_down_insert" => "垂直俯拍微距插入镜（聚焦地面或手中道具细节，不拍人物全身）",
        "eye_level" => "平视电影机位",
        other => other,
    }
}

/// 将 `StoryFilmDsl` + `ReferencePack` 编译为严格分离的视觉/运动/音频三提示词。
pub fn compile_shot_prompts(
    conn: &Connection,
    shot: &ShotRecord,
    pack: &ReferencePackRecord,
) -> Result<CompiledShotPrompts, String> {
    let dsl: &StoryFilmDsl = &shot.film_dsl;
    let mut visual_parts: Vec<String> = Vec::new();
    let mut negative_visual: Vec<String> = vec![
        "文字水印".to_owned(),
        "畸形手部".to_owned(),
        "多人重影".to_owned(),
        "双人对称摆拍证件照".to_owned(),
    ];

    // 1. 静态首帧构图、景别、焦段、机位角度、光影与核心叙事画面
    let lens_clause = dsl
        .camera
        .lens_mm
        .map(|mm| format!("，{mm}mm电影镜头"))
        .unwrap_or_default();
    visual_parts.push(format!(
        "电影静帧，景别：{}，机位角度：{}{}，构图：{}",
        human_framing_zh(&dsl.camera.framing),
        human_angle_zh(&dsl.camera.angle),
        lens_clause,
        dsl.camera.composition
    ));
    if !shot.shot_purpose.trim().is_empty() {
        visual_parts.push(format!("首帧叙事画面：{}", shot.shot_purpose.trim()));
    }
    if !dsl.lighting.key_light.trim().is_empty() {
        visual_parts.push(format!(
            "主光：{}；轮廓与氛围：{}，{}",
            dsl.lighting.key_light, dsl.lighting.fill_and_rim, dsl.lighting.atmosphere
        ));
    }

    // 2. 注入出镜角色身份锁定、起始姿势动作与当前故事时刻状态
    let is_single_or_closeup = dsl.cast.len() == 1
        || matches!(
            dsl.camera.framing.as_str(),
            "close_up" | "extreme_closeup" | "medium_closeup"
        );
    for cast in &dsl.cast {
        if let Some(resolved) = resolve_asset_at_clock(conn, &cast.asset_id, &shot.story_clock)? {
            let alias = pack
                .items
                .iter()
                .find(|i| i.asset_id == cast.asset_id)
                .map(|i| i.prompt_alias.as_str())
                .unwrap_or(resolved.name.as_str());
            let mut seg = if is_single_or_closeup && dsl.cast.len() == 1 {
                format!(
                    "{}（{}，单人主体聚焦，视线：{}，起始情绪：{}）",
                    alias, resolved.canonical_spec.identity_lock_prompt, cast.eyeline, cast.emotion
                )
            } else {
                format!(
                    "{}（{}，画内位置：{}，视线：{}，起始情绪：{}）",
                    alias,
                    resolved.canonical_spec.identity_lock_prompt,
                    cast.screen_position,
                    cast.eyeline,
                    cast.emotion
                )
            };
            if !cast.action.trim().is_empty() {
                seg.push_str(&format!("，首帧起始动作与姿态：{}", cast.action.trim()));
            }
            if let Some(st) = resolved
                .state_summary
                .as_deref()
                .and_then(format_state_summary)
            {
                seg.push_str(&format!("，当前时间态：{st}"));
            }
            visual_parts.push(seg);
            for drift in resolved.canonical_spec.forbidden_drift {
                if !negative_visual.contains(&drift) {
                    negative_visual.push(drift);
                }
            }
        }
    }
    if dsl.cast.is_empty() && !dsl.props.is_empty() {
        visual_parts.push(
            "本镜为纯道具/局部细节特写插入镜，聚焦核心道具质感与局部动作，不出现无关人物全身像。"
                .to_owned(),
        );
    }

    // 3. 场景与关键道具起始态（同步注入生效时间态文本，确保纯文生图与多参考图引擎均可见）
    if let Some(loc) = resolve_asset_at_clock(conn, &dsl.location.asset_id, &shot.story_clock)? {
        let mut loc_seg = format!(
            "场景：{}（视角：{}，{}）",
            loc.name, dsl.location.view_angle, loc.canonical_spec.identity_lock_prompt
        );
        if let Some(st) = loc.state_summary.as_deref().and_then(format_state_summary) {
            loc_seg.push_str(&format!("，场景当前时间态：{st}"));
        }
        visual_parts.push(loc_seg);
    }
    for prop in &dsl.props {
        if let Some(p) = resolve_asset_at_clock(conn, &prop.asset_id, &shot.story_clock)? {
            let mut prop_seg = format!(
                "道具：{}（显著度：{}，{}）",
                p.name, prop.prominence, p.canonical_spec.identity_lock_prompt
            );
            if let Some(st) = p.state_summary.as_deref().and_then(format_state_summary) {
                prop_seg.push_str(&format!("，道具当前时间态：{st}"));
            }
            visual_parts.push(prop_seg);
        }
    }
    if !dsl.start_state_assertions.is_empty() {
        let starts: Vec<String> = dsl
            .start_state_assertions
            .iter()
            .map(|a| format!("{} {}={}", a.entity_id, a.predicate, a.value))
            .collect();
        visual_parts.push(format!("首帧起始态严格约束：{}", starts.join("；")));
    }

    // 4. 运动提示词（严格描述从首帧开始的连续动作与运镜）
    let mut motion_parts: Vec<String> = Vec::new();
    motion_parts.push(format!(
        "摄影机运动：{}（速度：{}，保持轴线：{}）",
        dsl.camera.motion, dsl.camera.motion_speed, dsl.camera.continuity_axis
    ));
    for cast in &dsl.cast {
        if !cast.action.trim().is_empty() {
            motion_parts.push(format!(
                "主体动作：{}；表演细节：{}",
                cast.action, cast.performance
            ));
        }
    }
    if !dsl.end_state_deltas.is_empty() {
        let ends: Vec<String> = dsl
            .end_state_deltas
            .iter()
            .map(|d| format!("{} {}→{}", d.entity_id, d.predicate, d.to_value))
            .collect();
        motion_parts.push(format!("尾帧目标达成状态：{}", ends.join("；")));
    }
    motion_parts.push("其余未指定动作的背景建筑、陈设与人物面容保持稳定一致。".to_owned());

    // 4.5 P3：注入经作者确认（confirmed）的生产经验记忆提示词避坑规则
    let confirmed_hints = crate::experience::query_confirmed_prompt_hints(
        conn,
        &shot.story_id,
        &pack.target_model_id,
    )
    .unwrap_or_default();
    if !confirmed_hints.visual_hints.is_empty() {
        visual_parts.push(format!(
            "已确认生产经验约束：{}",
            confirmed_hints.visual_hints.join("；")
        ));
    }
    if !confirmed_hints.motion_hints.is_empty() {
        motion_parts.push(format!(
            "已确认运镜/动作经验约束：{}",
            confirmed_hints.motion_hints.join("；")
        ));
    }
    for nh in &confirmed_hints.negative_hints {
        if !negative_visual.contains(nh) {
            negative_visual.push(nh.clone());
        }
    }

    // 5. 音频提示词
    let dialogue_text = dsl
        .audio
        .dialogue
        .iter()
        .map(|d| {
            format!(
                "{}（{}，@{:.1}s）：{}",
                d.speaker_asset_id, d.emotion, d.start_offset_sec, d.text
            )
        })
        .collect::<Vec<_>>()
        .join(" | ");
    let sfx_text = dsl.audio.sfx.join("；");

    let input_hash_seed = serde_json::json!({
        "shotVersion": shot.version,
        "packHash": pack.pack_hash,
        "dsl": dsl,
        "confirmedExperienceIds": confirmed_hints.experience_ids,
    });
    let mut motion_negatives = vec![
        "人物脸部漂移".to_owned(),
        "道具变形消失".to_owned(),
        "整幅画面抖动缩放".to_owned(),
        "静止死图".to_owned(),
    ];
    for nh in &confirmed_hints.negative_hints {
        if !motion_negatives.contains(nh) {
            motion_negatives.push(nh.clone());
        }
    }
    let compiled = CompiledShotPrompts {
        compiler_version: "prompt-compiler-v2".to_owned(),
        input_hash: format!(
            "sha256:{}",
            sha256_hex(
                serde_json::to_string(&input_hash_seed)
                    .unwrap_or_default()
                    .as_bytes()
            )
        ),
        visual_prompt: PromptPair {
            positive: visual_parts.join("。"),
            negative: negative_visual.join("、"),
        },
        motion_prompt: PromptPair {
            positive: motion_parts.join("。"),
            negative: motion_negatives.join("、"),
        },
        audio_prompt: AudioPromptSpec {
            voiceover_or_dialogue: dialogue_text,
            sfx_directive: if sfx_text.is_empty() {
                dsl.audio.ambience.clone()
            } else {
                format!("{sfx_text}；环境音：{}", dsl.audio.ambience)
            },
            music_directive: dsl.audio.music_cue.clone(),
        },
    };

    conn.execute(
        "UPDATE shots SET compiled_prompts_json = ?1, lifecycle_state = CASE WHEN lifecycle_state = 'draft' THEN 'planned' ELSE lifecycle_state END, updated_at = ?2 WHERE shot_id = ?3",
        params![
            serde_json::to_string(&compiled).map_err(|e| e.to_string())?,
            now_ms(),
            shot.shot_id,
        ],
    )
    .map_err(|e| format!("写入编译提示词失败：{e}"))?;

    Ok(compiled)
}
