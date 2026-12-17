//! 12 镜头《雨夜旧书房的银戒》黄金验收夹具加载器。

use rusqlite::{TransactionBehavior, params};
use serde_json::{Value, json};

use crate::models::{
    AssetCanonicalSpec, AssetVisualSlot, DslAudioSpec, DslCameraSpec, DslCastItem, DslDialogueLine,
    DslLightingSpec, DslLocationRef, DslPropRef, DslTransitionSpec, StateAssertion, StateDelta,
    StoryFilmDsl, now_ms,
};
use crate::schema::StoryVideoDb;

pub const GOLDEN_12_SHOTS_RAW: &str = include_str!("../fixtures/golden_12_shots.json");

/// 将 12 镜头黄金悬疑短剧夹具完整写入 `StoryVideoDb`（覆盖 Story / Bible / Episode / 12 Shots / 5 Assets / NKG / Clues）。
pub fn seed_golden_12_shot_story(db: &mut StoryVideoDb) -> Result<String, String> {
    let doc: Value = serde_json::from_str(GOLDEN_12_SHOTS_RAW)
        .map_err(|e| format!("解析 golden_12_shots.json 失败：{e}"))?;
    let now = now_ms();

    let tx = db
        .conn_mut()
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("开启夹具事务失败：{e}"))?;

    let story = &doc["story"];
    let story_id = story["storyId"]
        .as_str()
        .unwrap_or("sty_golden_ring_01")
        .to_owned();
    let project_id = story["projectId"].as_str().unwrap_or("prj_golden_01");

    tx.execute(
        "INSERT OR REPLACE INTO stories
         (story_id, project_id, title, source_novel_work_key, adaptation_policy_json, bible_version, bible_json, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, 'active', ?7, ?7)",
        params![
            story_id,
            project_id,
            story["title"].as_str().unwrap_or("雨夜旧书房的银戒"),
            story["sourceNovelWorkKey"].as_str(),
            serde_json::to_string(&story["adaptationPolicy"]).map_err(|e| e.to_string())?,
            serde_json::to_string(&story["bible"]).map_err(|e| e.to_string())?,
            now,
        ],
    )
    .map_err(|e| format!("写入 stories 失败：{e}"))?;

    // 写入线索注册表
    if let Some(clues) = story["bible"]["clueRegistry"].as_array() {
        for c in clues {
            tx.execute(
                "INSERT OR REPLACE INTO clues
                 (clue_id, story_id, entity_id, description, planted_shot_id, payoff_shot_id, status, metadata_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4, NULL, NULL, 'planned', ?5, ?6)",
                params![
                    c["clueId"].as_str().unwrap_or_default(),
                    story_id,
                    c["entityId"].as_str(),
                    c["description"].as_str().unwrap_or_default(),
                    serde_json::to_string(c).unwrap_or_else(|_| "{}".to_owned()),
                    now,
                ],
            )
            .map_err(|e| format!("写入 clues 失败：{e}"))?;
        }
    }

    // 写入 Episode / Sequence / Scene / Beat 骨架
    let ep = &doc["episode"];
    let episode_id = ep["episodeId"].as_str().unwrap_or("ep_001");
    tx.execute(
        "INSERT OR REPLACE INTO episodes
         (episode_id, story_id, episode_no, title, synopsis, target_duration_sec, hook_ending, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'storyboarded', ?8, ?8)",
        params![
            episode_id,
            story_id,
            ep["episodeNo"].as_i64().unwrap_or(1),
            ep["title"].as_str().unwrap_or_default(),
            ep["synopsis"].as_str().unwrap_or_default(),
            ep["targetDurationSec"].as_i64().unwrap_or(60),
            ep["hookEnding"].as_str().unwrap_or_default(),
            now,
        ],
    )
    .map_err(|e| format!("写入 episodes 失败：{e}"))?;

    tx.execute(
        "INSERT OR REPLACE INTO sequences (sequence_id, episode_id, sort_order, title, dramatic_arc, pacing_target)
         VALUES ('seq_001', ?1, 1, '雨夜书房对峙与反转', 'full_short_arc', 'medium')",
        params![episode_id],
    )
    .map_err(|e| e.to_string())?;

    tx.execute(
        "INSERT OR REPLACE INTO scenes (scene_id, sequence_id, episode_id, sort_order, title, location_asset_id, day_index, clock_order, display_time, scene_meta_json)
         VALUES ('sc_001', 'seq_001', ?1, 1, '老宅旧书房', 'ast_loc_study', 1, 10, 'DAY_001_NIGHT', '{}')",
        params![episode_id],
    )
    .map_err(|e| e.to_string())?;

    tx.execute(
        "INSERT OR REPLACE INTO beats (beat_id, scene_id, paragraph_id, sort_order, beat_type, dramatic_purpose, payload_json)
         VALUES ('bt_001', 'sc_001', NULL, 1, 'discovery', '12镜头核心悬疑节奏', '{}')",
        [],
    )
    .map_err(|e| e.to_string())?;

    // 写入 5 个全局资产 + v1 批准版本 + 初始 committed 故事时刻状态 + NKG 实体
    if let Some(assets) = doc["assets"].as_array() {
        for a in assets {
            let asset_id = a["assetId"].as_str().unwrap_or_default();
            let entity_id = a["entityId"].as_str();
            let family = a["assetFamily"].as_str().unwrap_or("prop");
            let name = a["name"].as_str().unwrap_or_default();
            let version_id = a["versionId"].as_str().unwrap_or_default();
            let cas = a["casSha256"].as_str().unwrap_or_default();

            let canonical = AssetCanonicalSpec {
                identity_lock_prompt: a["identityLockPrompt"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned(),
                immutable_traits: vec![name.to_owned()],
                forbidden_drift: a["forbiddenDrift"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_owned))
                            .collect()
                    })
                    .unwrap_or_default(),
                gender: a["gender"].as_str().map(str::to_owned),
                voice_id: a["voiceId"].as_str().map(str::to_owned),
            };

            if let Some(eid) = entity_id {
                tx.execute(
                    "INSERT OR REPLACE INTO nkg_entities (entity_id, story_id, entity_type, name, asset_id, canonical_json, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                    params![
                        eid,
                        story_id,
                        family,
                        name,
                        asset_id,
                        serde_json::to_string(&canonical).unwrap_or_default(),
                        now,
                    ],
                )
                .map_err(|e| format!("写入 nkg_entities 失败：{e}"))?;
            }

            tx.execute(
                "INSERT OR REPLACE INTO assets
                 (asset_id, story_id, project_id, entity_id, asset_family, scope, name, aliases_json, canonical_spec_json, active_version_id, lock_status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'story', ?6, '[]', ?7, ?8, 'locked', ?9, ?9)",
                params![
                    asset_id,
                    story_id,
                    project_id,
                    entity_id,
                    family,
                    name,
                    serde_json::to_string(&canonical).unwrap_or_default(),
                    version_id,
                    now,
                ],
            )
            .map_err(|e| format!("写入 assets 失败：{e}"))?;

            let slots = vec![AssetVisualSlot {
                slot: "front_sheet".to_owned(),
                cas_sha256: cas.to_owned(),
                width: 1024,
                height: 1024,
                generator_model: "doubao-seedream-4-5-251128".to_owned(),
                prompt_snapshot: canonical.identity_lock_prompt.clone(),
            }];
            tx.execute(
                "INSERT OR REPLACE INTO asset_versions
                 (version_id, asset_id, version_no, parent_version_id, approval_status, visual_slots_json, spec_delta_note, created_at)
                 VALUES (?1, ?2, 1, NULL, 'approved', ?3, '初始定妆定稿', ?4)",
                params![
                    version_id,
                    asset_id,
                    serde_json::to_string(&slots).unwrap_or_default(),
                    now,
                ],
            )
            .map_err(|e| format!("写入 asset_versions 失败：{e}"))?;

            tx.execute(
                "INSERT OR REPLACE INTO asset_story_states
                 (state_id, asset_id, story_id, base_version_id, valid_from_day, valid_from_order,
                  valid_to_day, valid_to_order, caused_by_shot_id, caused_by_event_id,
                  state_payload_json, state_visual_override_cas_sha256, commit_status, created_at)
                 VALUES (?1, ?2, ?3, ?4, 1, 0, NULL, NULL, NULL, NULL, ?5, NULL, 'committed', ?6)",
                params![
                    format!("ass_init_{asset_id}"),
                    asset_id,
                    story_id,
                    version_id,
                    serde_json::to_string(&a["initialState"]).unwrap_or_else(|_| "{}".to_owned()),
                    now,
                ],
            )
            .map_err(|e| format!("写入初始 asset_story_states 失败：{e}"))?;
        }
    }

    // 写入 12 个标准镜头（含完整 StoryFilmDsl）
    if let Some(shots) = doc["shots"].as_array() {
        for s in shots {
            let shot_id = s["shotId"].as_str().unwrap_or_default();
            let order = s["order"].as_i64().unwrap_or(1) as i32;
            let clock_order = s["clockOrder"].as_i64().unwrap_or(order as i64 * 10) as i32;

            let cast: Vec<DslCastItem> = s["cast"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .map(|c| DslCastItem {
                            asset_id: c["assetId"].as_str().unwrap_or_default().to_owned(),
                            entity_id: c["entityId"].as_str().map(str::to_owned),
                            state_version_id: None,
                            screen_position: c["pos"].as_str().unwrap_or("center").to_owned(),
                            action: c["action"].as_str().unwrap_or_default().to_owned(),
                            performance: "克制电影感表演".to_owned(),
                            emotion: "悬疑紧张".to_owned(),
                            eyeline: "towards_focus".to_owned(),
                        })
                        .collect()
                })
                .unwrap_or_default();

            let props: Vec<DslPropRef> = s["props"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .map(|p| DslPropRef {
                            asset_id: p["assetId"].as_str().unwrap_or_default().to_owned(),
                            entity_id: p["entityId"].as_str().map(str::to_owned),
                            state_version_id: None,
                            prominence: p["prominence"].as_str().unwrap_or("hero_focus").to_owned(),
                            interaction: "narrative_key_prop".to_owned(),
                        })
                        .collect()
                })
                .unwrap_or_default();

            let start_assertions: Vec<StateAssertion> =
                serde_json::from_value(s["startAssertions"].clone()).unwrap_or_default();
            let end_deltas: Vec<StateDelta> =
                serde_json::from_value(s["endDeltas"].clone()).unwrap_or_default();

            let dialogue: Vec<DslDialogueLine> = s["dialogue"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .map(|d| DslDialogueLine {
                            speaker_asset_id: d["speakerAssetId"]
                                .as_str()
                                .unwrap_or_default()
                                .to_owned(),
                            speaker_entity_id: d["speakerEntityId"].as_str().map(str::to_owned),
                            text: d["text"].as_str().unwrap_or_default().to_owned(),
                            emotion: d["emotion"].as_str().unwrap_or_default().to_owned(),
                            start_offset_sec: d["offset"].as_f64().unwrap_or(0.5),
                            referenced_clue_ids: d["clues"]
                                .as_array()
                                .map(|ca| {
                                    ca.iter()
                                        .filter_map(|v| v.as_str().map(str::to_owned))
                                        .collect()
                                })
                                .unwrap_or_default(),
                        })
                        .collect()
                })
                .unwrap_or_default();

            let dsl = StoryFilmDsl {
                dsl_version: 1,
                cast,
                location: DslLocationRef {
                    asset_id: "ast_loc_study".to_owned(),
                    state_version_id: None,
                    view_angle: "interior_medium".to_owned(),
                },
                props,
                camera: DslCameraSpec {
                    framing: if order == 1 {
                        "wide_establishing".to_owned()
                    } else if matches!(order, 3 | 11 | 12) {
                        "close_up".to_owned()
                    } else {
                        "medium_shot".to_owned()
                    },
                    angle: "eye_level".to_owned(),
                    lens_mm: Some(50),
                    composition: "三分法电影构图，主视觉明确".to_owned(),
                    motion: s["cameraMotion"]
                        .as_str()
                        .unwrap_or("slow_push_in")
                        .to_owned(),
                    motion_speed: "slow".to_owned(),
                    continuity_axis: "keep_180_rule".to_owned(),
                },
                lighting: DslLightingSpec {
                    key_light: if order >= 9 {
                        "冷蓝闪电与窗外月光".to_owned()
                    } else {
                        "左侧黄铜台灯暖钨丝光".to_owned()
                    },
                    fill_and_rim: "窗外雨夜冷蓝轮廓光".to_owned(),
                    atmosphere: "微尘雨夜悬疑氛围".to_owned(),
                },
                audio: DslAudioSpec {
                    dialogue,
                    sfx: vec!["窗外雨滴敲打玻璃".to_owned()],
                    ambience: "深夜老宅低沉底噪".to_owned(),
                    music_cue: "低频大提琴悬疑铺垫".to_owned(),
                },
                start_state_assertions: start_assertions,
                end_state_deltas: end_deltas,
                transition_out: DslTransitionSpec {
                    r#type: "cut_on_action".to_owned(),
                    next_shot_continuity_hint: String::new(),
                    inherits_prev_tail_frame: s["inheritsPrevTail"].as_bool().unwrap_or(false),
                },
                pin_locked: false,
                is_key_turning_shot: s["keyTurning"].as_bool().unwrap_or(false),
            };

            tx.execute(
                "INSERT OR REPLACE INTO shots
                 (shot_id, story_id, episode_id, scene_id, beat_id, episode_shot_order, day_index, clock_order,
                  display_time, shot_purpose, duration_sec, film_dsl_json, reference_pack_id, compiled_prompts_json,
                  lifecycle_state, active_take_id, stale_reason, version, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 'sc_001', 'bt_001', ?4, 1, ?5, 'DAY_001_NIGHT', ?6, ?7, ?8, NULL, NULL, 'draft', NULL, NULL, 1, ?9, ?9)",
                params![
                    shot_id,
                    story_id,
                    episode_id,
                    order,
                    clock_order,
                    s["purpose"].as_str().unwrap_or_default(),
                    s["durationSec"].as_f64().unwrap_or(5.0),
                    serde_json::to_string(&dsl).map_err(|e| e.to_string())?,
                    now,
                ],
            )
            .map_err(|e| format!("写入 shot {shot_id} 失败：{e}"))?;

            // 为每个镜头预埋一条 planned 叙事事件
            tx.execute(
                "INSERT OR REPLACE INTO nkg_events
                 (event_id, story_id, episode_id, scene_id, shot_id, day_index, clock_order, event_type, summary, payload_json, commit_status, created_at)
                 VALUES (?1, ?2, ?3, 'sc_001', ?4, 1, ?5, 'shot_event', ?6, ?7, 'planned', ?8)",
                params![
                    format!("nev_{shot_id}"),
                    story_id,
                    episode_id,
                    shot_id,
                    clock_order,
                    s["purpose"].as_str().unwrap_or_default(),
                    json!({"shotId": shot_id}).to_string(),
                    now,
                ],
            )
            .map_err(|e| format!("写入 nkg_events 失败：{e}"))?;
        }
    }

    // P2：补齐初始三层叙事知识图谱（实体时态关系、事件因果链、初始角色认知基线）
    tx.execute(
        "INSERT OR REPLACE INTO nkg_relations
         (relation_id, story_id, source_entity_id, target_entity_id, relation_type, valid_from_day, valid_from_order, valid_to_day, valid_to_order, caused_by_event_id, payload_json)
         VALUES
         ('rel_lin_suspects_su', ?1, 'ent_char_lin', 'ent_char_su', 'suspects', 1, 0, NULL, NULL, NULL, '{\"note\":\"旧案未明，林砚暗中提防苏离\"}'),
         ('rel_ring_in_study', ?1, 'ent_prop_ring', 'ent_loc_study', 'located_at', 1, 0, NULL, NULL, NULL, '{\"note\":\"开场银戒静置旧书房胡桃木桌心\"}')",
        params![story_id],
    )
    .map_err(|e| format!("写入初始 nkg_relations 失败：{e}"))?;

    tx.execute(
        "INSERT OR REPLACE INTO nkg_event_edges (from_event_id, to_event_id, edge_type)
         VALUES
         ('nev_sh_003', 'nev_sh_004', 'enables'),
         ('nev_sh_004', 'nev_sh_011', 'enables'),
         ('nev_sh_009', 'nev_sh_010', 'causes'),
         ('nev_sh_011', 'nev_sh_012', 'causes')",
        [],
    )
    .map_err(|e| format!("写入初始 nkg_event_edges 失败：{e}"))?;

    tx.execute(
        "INSERT OR REPLACE INTO nkg_character_knowledge
         (knowledge_id, story_id, character_entity_id, fact_or_clue_id, epistemic_state, believed_value, valid_from_day, valid_from_order, valid_to_day, valid_to_order, learned_in_shot_id)
         VALUES
         ('knw_init_lin_ring', ?1, 'ent_char_lin', 'clu_ring_01', 'unaware', NULL, 1, 0, NULL, NULL, NULL),
         ('knw_init_su_ring', ?1, 'ent_char_su', 'clu_ring_01', 'unaware', NULL, 1, 0, NULL, NULL, NULL)",
        params![story_id],
    )
    .map_err(|e| format!("写入初始 nkg_character_knowledge 失败：{e}"))?;

    tx.commit()
        .map_err(|e| format!("提交 12 镜头黄金夹具失败：{e}"))?;
    Ok(story_id)
}
