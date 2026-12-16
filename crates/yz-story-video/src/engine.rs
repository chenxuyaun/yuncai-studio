//! 四态产物状态机、Story Commit Barrier、同事务 SQLite Transactional Outbox 与 5 个幂等内置 Hooks。

use std::collections::{HashSet, VecDeque};

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde_json::{Value, json};

use crate::models::{
    JevReport, MediaObservation, OutboxDispatchSummary, ReferencePackRecord, ShotLifecycleState,
    ShotRecord, StoryClock, StoryFilmDsl, TakeLifecycleState, TakeRecord, new_prefixed_id, now_ms,
};
use crate::schema::StoryVideoDb;

const MAX_OUTBOX_ATTEMPTS: i64 = 5;

#[derive(Clone, Debug)]
pub struct CommitBarrierError {
    pub code: String,
    pub message: String,
    pub waiting_on_shot_id: Option<String>,
}

impl std::fmt::Display for CommitBarrierError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

/// 读取完整 `ShotRecord`。
pub fn load_shot(conn: &Connection, shot_id: &str) -> Result<ShotRecord, String> {
    let row = conn
        .query_row(
            "SELECT shot_id, story_id, episode_id, scene_id, beat_id, episode_shot_order,
                    day_index, clock_order, display_time, shot_purpose, duration_sec,
                    film_dsl_json, reference_pack_id, compiled_prompts_json, lifecycle_state,
                    active_take_id, stale_reason, version, created_at, updated_at
             FROM shots WHERE shot_id = ?1",
            params![shot_id],
            |r| {
                let dsl_raw: String = r.get(11)?;
                let prompts_raw: Option<String> = r.get(13)?;
                let lc_raw: String = r.get(14)?;
                let day_index: i32 = r.get(6)?;
                let clock_order: i32 = r.get(7)?;
                let display_time: String = r.get(8)?;
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i32>(5)?,
                    StoryClock {
                        day_index,
                        order_index: clock_order,
                        phase: String::new(),
                        display_time,
                    },
                    r.get::<_, String>(9)?,
                    r.get::<_, f64>(10)?,
                    dsl_raw,
                    r.get::<_, Option<String>>(12)?,
                    prompts_raw,
                    lc_raw,
                    r.get::<_, Option<String>>(15)?,
                    r.get::<_, Option<String>>(16)?,
                    r.get::<_, i64>(17)?,
                    r.get::<_, i64>(18)?,
                    r.get::<_, i64>(19)?,
                ))
            },
        )
        .map_err(|e| format!("读取镜头 {shot_id} 失败：{e}"))?;

    let film_dsl: StoryFilmDsl =
        serde_json::from_str(&row.9).map_err(|e| format!("解析 film_dsl 失败：{e}"))?;
    let compiled_prompts = row
        .11
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|e| format!("解析 compiled_prompts 失败：{e}"))?;
    let lifecycle_state =
        ShotLifecycleState::parse(&row.12).ok_or_else(|| format!("非法 Shot 状态：{}", row.12))?;

    Ok(ShotRecord {
        shot_id: row.0,
        story_id: row.1,
        episode_id: row.2,
        scene_id: row.3,
        beat_id: row.4,
        episode_shot_order: row.5,
        story_clock: row.6,
        shot_purpose: row.7,
        duration_sec: row.8,
        film_dsl,
        reference_pack_id: row.10,
        compiled_prompts,
        lifecycle_state,
        active_take_id: row.13,
        stale_reason: row.14,
        version: row.15,
        created_at: row.16,
        updated_at: row.17,
    })
}

pub fn load_take(conn: &Connection, take_id: &str) -> Result<TakeRecord, String> {
    let row = conn
        .query_row(
            "SELECT take_id, shot_id, take_no, stage, provider_id, protocol, model_id,
                    provider_params_json, upstream_job_id, idempotency_key,
                    keyframe_cas_sha256, video_cas_sha256, end_frame_cas_sha256, audio_cas_sha256,
                    lifecycle_state, observation_json, jev_report_id, error_message, created_at, updated_at
             FROM takes WHERE take_id = ?1",
            params![take_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i32>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, Option<String>>(10)?,
                    r.get::<_, Option<String>>(11)?,
                    r.get::<_, Option<String>>(12)?,
                    r.get::<_, Option<String>>(13)?,
                    r.get::<_, String>(14)?,
                    r.get::<_, Option<String>>(15)?,
                    r.get::<_, Option<String>>(16)?,
                    r.get::<_, Option<String>>(17)?,
                    r.get::<_, i64>(18)?,
                    r.get::<_, i64>(19)?,
                ))
            },
        )
        .map_err(|e| format!("读取 Take {take_id} 失败：{e}"))?;

    let provider_params: Value = serde_json::from_str(&row.7).unwrap_or(Value::Null);
    let observation: Option<MediaObservation> = row
        .15
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|e| format!("解析 observation_json 失败：{e}"))?;
    let lifecycle_state =
        TakeLifecycleState::parse(&row.14).ok_or_else(|| format!("非法 Take 状态：{}", row.14))?;

    Ok(TakeRecord {
        take_id: row.0,
        shot_id: row.1,
        take_no: row.2,
        stage: row.3,
        provider_id: row.4,
        protocol: row.5,
        model_id: row.6,
        provider_params,
        upstream_job_id: row.8,
        idempotency_key: row.9,
        keyframe_cas_sha256: row.10,
        video_cas_sha256: row.11,
        end_frame_cas_sha256: row.12,
        audio_cas_sha256: row.13,
        lifecycle_state,
        observation,
        jev_report_id: row.16,
        error_message: row.17,
        created_at: row.18,
        updated_at: row.19,
    })
}

/// 在调用方的同一个 SQLite 事务内原子写入 `domain_events` 与 `event_outbox`。
fn emit_event_in_tx(
    tx: &Transaction<'_>,
    story_id: &str,
    event_type: &str,
    aggregate_kind: &str,
    aggregate_id: &str,
    causation_id: Option<&str>,
    correlation_id: Option<&str>,
    idempotency_key: &str,
    payload: &Value,
) -> Result<String, String> {
    if let Some(existing_id) = tx
        .query_row(
            "SELECT event_id FROM domain_events WHERE idempotency_key = ?1",
            params![idempotency_key],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| format!("查询幂等事件失败：{e}"))?
    {
        return Ok(existing_id);
    }

    let event_id = new_prefixed_id("evt");
    let now = now_ms();
    tx.execute(
        "INSERT INTO domain_events
         (event_id, story_id, event_type, aggregate_kind, aggregate_id, causation_id, correlation_id, idempotency_key, payload_json, occurred_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            event_id,
            story_id,
            event_type,
            aggregate_kind,
            aggregate_id,
            causation_id,
            correlation_id,
            idempotency_key,
            serde_json::to_string(payload).map_err(|e| e.to_string())?,
            now,
        ],
    )
    .map_err(|e| format!("写入 domain_events 失败：{e}"))?;

    let seq_no = tx.last_insert_rowid();
    tx.execute(
        "INSERT INTO event_outbox
         (outbox_id, seq_no, event_id, story_id, status, attempts, available_at, locked_until, last_error, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'pending', 0, ?5, NULL, NULL, ?5)",
        params![new_prefixed_id("obx"), seq_no, event_id, story_id, now],
    )
    .map_err(|e| format!("写入 event_outbox 失败：{e}"))?;

    Ok(event_id)
}

#[derive(Clone, Debug)]
pub struct NewTakeInput {
    pub shot_id: String,
    pub stage: String,
    pub provider_id: String,
    pub protocol: String,
    pub model_id: String,
    pub provider_params: Value,
    pub upstream_job_id: Option<String>,
    pub idempotency_key: String,
    pub keyframe_cas_sha256: Option<String>,
    pub video_cas_sha256: Option<String>,
    pub end_frame_cas_sha256: Option<String>,
    pub audio_cas_sha256: Option<String>,
}

/// 阶段 1：`generated` —— 落盘新 Take 并在同事务发出 `take.generated.v1`。
pub fn record_take_generated(
    db: &mut StoryVideoDb,
    input: NewTakeInput,
) -> Result<TakeRecord, String> {
    let shot = load_shot(db.conn(), &input.shot_id)?;
    let tx = db
        .conn_mut()
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("开启事务失败：{e}"))?;

    let next_take_no: i32 = tx
        .query_row(
            "SELECT COALESCE(MAX(take_no), 0) + 1 FROM takes WHERE shot_id = ?1 AND stage = ?2",
            params![input.shot_id, input.stage],
            |r| r.get(0),
        )
        .map_err(|e| format!("计算 take_no 失败：{e}"))?;

    let take_id = new_prefixed_id("tk");
    let now = now_ms();
    tx.execute(
        "INSERT INTO takes
         (take_id, shot_id, take_no, stage, provider_id, protocol, model_id, provider_params_json,
          upstream_job_id, idempotency_key, keyframe_cas_sha256, video_cas_sha256,
          end_frame_cas_sha256, audio_cas_sha256, lifecycle_state, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 'generated', ?15, ?15)",
        params![
            take_id,
            input.shot_id,
            next_take_no,
            input.stage,
            input.provider_id,
            input.protocol,
            input.model_id,
            serde_json::to_string(&input.provider_params).map_err(|e| e.to_string())?,
            input.upstream_job_id,
            input.idempotency_key,
            input.keyframe_cas_sha256,
            input.video_cas_sha256,
            input.end_frame_cas_sha256,
            input.audio_cas_sha256,
            now,
        ],
    )
    .map_err(|e| format!("写入 takes 失败：{e}"))?;

    tx.execute(
        "UPDATE shots SET lifecycle_state = CASE WHEN lifecycle_state IN ('draft','planned','stale') THEN 'generated' ELSE lifecycle_state END, updated_at = ?1 WHERE shot_id = ?2",
        params![now, input.shot_id],
    )
    .map_err(|e| format!("更新 Shot 状态失败：{e}"))?;

    emit_event_in_tx(
        &tx,
        &shot.story_id,
        "take.generated.v1",
        "take",
        &take_id,
        None,
        None,
        &format!("take.generated:{take_id}"),
        &json!({
            "takeId": take_id,
            "shotId": input.shot_id,
            "stage": input.stage,
            "keyframeCasSha256": input.keyframe_cas_sha256,
            "videoCasSha256": input.video_cas_sha256,
            "endFrameCasSha256": input.end_frame_cas_sha256,
            "audioCasSha256": input.audio_cas_sha256,
        }),
    )?;

    tx.commit().map_err(|e| format!("提交事务失败：{e}"))?;
    load_take(db.conn(), &take_id)
}

/// 阶段 2：`generated → observed` —— 记录媒体实测观测数据，严禁越级。
pub fn record_take_observed(
    db: &mut StoryVideoDb,
    take_id: &str,
    observation: MediaObservation,
) -> Result<TakeRecord, String> {
    let take = load_take(db.conn(), take_id)?;
    if !take
        .lifecycle_state
        .can_transition_to(TakeLifecycleState::Observed)
    {
        return Err(format!(
            "非法状态跳转：Take {} 当前为 {}，无法进入 observed",
            take.take_id,
            take.lifecycle_state.as_str()
        ));
    }
    let shot = load_shot(db.conn(), &take.shot_id)?;
    let tx = db
        .conn_mut()
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("开启事务失败：{e}"))?;

    let now = now_ms();
    let end_frame = observation
        .last_frame_cas_sha256
        .clone()
        .or_else(|| take.end_frame_cas_sha256.clone());

    tx.execute(
        "UPDATE takes SET lifecycle_state = 'observed', observation_json = ?1, end_frame_cas_sha256 = ?2, updated_at = ?3 WHERE take_id = ?4",
        params![
            serde_json::to_string(&observation).map_err(|e| e.to_string())?,
            end_frame,
            now,
            take_id,
        ],
    )
    .map_err(|e| format!("更新 Take observed 失败：{e}"))?;

    tx.execute(
        "UPDATE shots SET lifecycle_state = CASE WHEN lifecycle_state = 'generated' THEN 'observed' ELSE lifecycle_state END, updated_at = ?1 WHERE shot_id = ?2",
        params![now, take.shot_id],
    )
    .map_err(|e| format!("更新 Shot observed 失败：{e}"))?;

    emit_event_in_tx(
        &tx,
        &shot.story_id,
        "take.observed.v1",
        "take",
        take_id,
        None,
        None,
        &format!("take.observed:{take_id}"),
        &json!({
            "takeId": take_id,
            "shotId": take.shot_id,
            "observation": observation,
        }),
    )?;

    tx.commit().map_err(|e| format!("提交事务失败：{e}"))?;
    load_take(db.conn(), take_id)
}

/// 阶段 3：`observed → reviewed | rejected` —— 绑定 JEV 报告并推进评审态。
pub fn record_take_reviewed(
    db: &mut StoryVideoDb,
    take_id: &str,
    report: &JevReport,
    human_override_pass: bool,
) -> Result<TakeRecord, String> {
    let take = load_take(db.conn(), take_id)?;
    let target_state = if report.verdict.allows_review_pass() || human_override_pass {
        TakeLifecycleState::Reviewed
    } else {
        TakeLifecycleState::Rejected
    };
    if !take.lifecycle_state.can_transition_to(target_state) {
        return Err(format!(
            "非法状态跳转：Take {} 当前为 {}，无法进入 {}",
            take.take_id,
            take.lifecycle_state.as_str(),
            target_state.as_str()
        ));
    }
    let shot = load_shot(db.conn(), &take.shot_id)?;
    let tx = db
        .conn_mut()
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("开启事务失败：{e}"))?;

    let now = now_ms();
    tx.execute(
        "UPDATE takes SET lifecycle_state = ?1, jev_report_id = ?2, updated_at = ?3 WHERE take_id = ?4",
        params![target_state.as_str(), report.report_id, now, take_id],
    )
    .map_err(|e| format!("更新 Take reviewed 失败：{e}"))?;

    if target_state == TakeLifecycleState::Reviewed {
        tx.execute(
            "UPDATE shots SET lifecycle_state = CASE WHEN lifecycle_state IN ('generated','observed') THEN 'reviewed' ELSE lifecycle_state END, updated_at = ?1 WHERE shot_id = ?2",
            params![now, take.shot_id],
        )
        .map_err(|e| format!("更新 Shot reviewed 失败：{e}"))?;
    }

    emit_event_in_tx(
        &tx,
        &shot.story_id,
        "jev.reviewed.v1",
        "take",
        take_id,
        None,
        None,
        &format!("jev.reviewed:{take_id}:{}", report.report_id),
        &json!({
            "takeId": take_id,
            "shotId": take.shot_id,
            "reportId": report.report_id,
            "verdict": report.verdict.as_str(),
            "humanOverridePass": human_override_pass,
        }),
    )?;

    tx.commit().map_err(|e| format!("提交事务失败：{e}"))?;
    load_take(db.conn(), take_id)
}

/// 阶段 4：`reviewed → committed` —— 在单个 SQLite `BEGIN IMMEDIATE` 事务内执行 **4 条 Story Commit Barrier** 校验并原子发射 `shot.committed.v1`。
pub fn commit_shot_take(
    db: &mut StoryVideoDb,
    shot_id: &str,
    take_id: &str,
    human_override_reason: Option<&str>,
) -> Result<String, CommitBarrierError> {
    let tx = db
        .conn_mut()
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| CommitBarrierError {
            code: "PRD_TX_ERROR".to_owned(),
            message: format!("开启提交事务失败：{e}"),
            waiting_on_shot_id: None,
        })?;

    let shot = load_shot(&tx, shot_id).map_err(|m| CommitBarrierError {
        code: "PRD_SHOT_NOT_FOUND".to_owned(),
        message: m,
        waiting_on_shot_id: None,
    })?;
    let take = load_take(&tx, take_id).map_err(|m| CommitBarrierError {
        code: "PRD_TAKE_NOT_FOUND".to_owned(),
        message: m,
        waiting_on_shot_id: None,
    })?;

    if take.shot_id != shot.shot_id {
        return Err(CommitBarrierError {
            code: "PRD_COMMIT_BARRIER_BLOCKED".to_owned(),
            message: format!("Take {} 不属于镜头 {}", take.take_id, shot.shot_id),
            waiting_on_shot_id: None,
        });
    }

    // 状态机门禁：必须先走完 generated -> observed -> reviewed
    if !take
        .lifecycle_state
        .can_transition_to(TakeLifecycleState::Committed)
    {
        return Err(CommitBarrierError {
            code: "PRD_COMMIT_BARRIER_BLOCKED".to_owned(),
            message: format!(
                "越级提交被拦截：Take {} 当前状态为 {}，必须为 reviewed 才允许进入 committed",
                take.take_id,
                take.lifecycle_state.as_str()
            ),
            waiting_on_shot_id: None,
        });
    }

    // 屏障 1：序位屏障（Order Barrier）—— 前序镜头必须已 committed
    let strict_serial: bool = tx
        .query_row(
            "SELECT adaptation_policy_json FROM stories WHERE story_id = ?1",
            params![shot.story_id],
            |r| r.get::<_, String>(0),
        )
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.get("strictSerialCommit").and_then(|b| b.as_bool()))
        .unwrap_or(true);

    if strict_serial {
        let blocker_shot: Option<(String, i32, String)> = tx
            .query_row(
                "SELECT shot_id, episode_shot_order, lifecycle_state FROM shots
                 WHERE episode_id = ?1 AND episode_shot_order < ?2 AND lifecycle_state != 'committed'
                 ORDER BY episode_shot_order ASC LIMIT 1",
                params![shot.episode_id, shot.episode_shot_order],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| CommitBarrierError {
                code: "PRD_TX_ERROR".to_owned(),
                message: format!("检查序位屏障失败：{e}"),
                waiting_on_shot_id: None,
            })?;

        if let Some((prev_id, prev_ord, prev_state)) = blocker_shot {
            return Err(CommitBarrierError {
                code: "PRD_COMMIT_BARRIER_BLOCKED".to_owned(),
                message: format!(
                    "序位屏障阻塞：前序镜头 #{}（{}）当前为 {}，尚未 committed，禁止镜头 #{} 提前提交",
                    prev_ord, prev_id, prev_state, shot.episode_shot_order
                ),
                waiting_on_shot_id: Some(prev_id),
            });
        }
    }

    // 屏障 2：版本新鲜度屏障（Freshness Barrier）
    if shot.lifecycle_state == ShotLifecycleState::Stale {
        return Err(CommitBarrierError {
            code: "PRD_COMMIT_BARRIER_BLOCKED".to_owned(),
            message: format!(
                "版本屏障阻塞：镜头 {} 已被标脏（{}），需重新编译与生成后再提交",
                shot.shot_id,
                shot.stale_reason.as_deref().unwrap_or("上游已变更")
            ),
            waiting_on_shot_id: None,
        });
    }
    if let Some(rfp_id) = shot.reference_pack_id.as_deref() {
        let items_raw: Option<String> = tx
            .query_row(
                "SELECT items_json FROM reference_packs WHERE pack_id = ?1",
                params![rfp_id],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None);
        if let Some(raw) = items_raw {
            if let Ok(items) = serde_json::from_str::<Vec<crate::models::ReferencePackItem>>(&raw) {
                for item in items {
                    if !item.asset_id.starts_with("ast_") {
                        continue;
                    }
                    let current_active: Option<String> = tx
                        .query_row(
                            "SELECT active_version_id FROM assets WHERE asset_id = ?1",
                            params![item.asset_id],
                            |r| r.get(0),
                        )
                        .optional()
                        .unwrap_or(None)
                        .flatten();
                    if current_active.as_deref() != Some(item.asset_version_id.as_str()) {
                        return Err(CommitBarrierError {
                            code: "PRD_COMMIT_BARRIER_BLOCKED".to_owned(),
                            message: format!(
                                "版本屏障阻塞：资产 {} 当前激活版本为 {:?}，但本镜 ReferencePack 绑定的是旧版本 {}",
                                item.asset_id, current_active, item.asset_version_id
                            ),
                            waiting_on_shot_id: None,
                        });
                    }
                }
            }
        }
    }

    // 屏障 3：证据屏障（Evidence Barrier）
    if take.observation.is_none()
        || (take.jev_report_id.is_none() && human_override_reason.is_none())
    {
        return Err(CommitBarrierError {
            code: "PRD_COMMIT_BARRIER_BLOCKED".to_owned(),
            message: format!(
                "证据屏障阻塞：Take {} 缺少媒体观测或 JEV 评审报告（且无人工覆盖签名）",
                take.take_id
            ),
            waiting_on_shot_id: None,
        });
    }

    // 屏障 4：状态无冲突屏障（Delta Consistency Barrier）
    for delta in &shot.film_dsl.end_state_deltas {
        let (Some(asset_id), Some(expected_from)) =
            (delta.asset_id.as_deref(), delta.from_value.as_deref())
        else {
            continue;
        };
        let latest_payload: Option<String> = tx
            .query_row(
                "SELECT state_payload_json FROM asset_story_states
                 WHERE asset_id = ?1 AND commit_status = 'committed'
                   AND (valid_from_day < ?2 OR (valid_from_day = ?2 AND valid_from_order <= ?3))
                   AND (valid_to_day IS NULL OR valid_to_day > ?2 OR (valid_to_day = ?2 AND valid_to_order > ?3))
                 ORDER BY valid_from_day DESC, valid_from_order DESC LIMIT 1",
                params![asset_id, shot.story_clock.day_index, shot.story_clock.order_index],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None);
        if let Some(payload_str) = latest_payload {
            if let Ok(val) = serde_json::from_str::<Value>(&payload_str) {
                if let Some(actual) = val.get(&delta.predicate).and_then(|v| v.as_str()) {
                    if actual != expected_from {
                        return Err(CommitBarrierError {
                            code: "PRD_COMMIT_BARRIER_BLOCKED".to_owned(),
                            message: format!(
                                "状态冲突屏障阻塞：资产 {} 的字段 {} 当前权威值为「{}」，与本镜前置预期「{}」冲突",
                                asset_id, delta.predicate, actual, expected_from
                            ),
                            waiting_on_shot_id: None,
                        });
                    }
                }
            }
        }
    }

    // 全部 4 条屏障通过 → 同事务原子提交 + 写 Outbox
    let now = now_ms();
    if let Some(prev_active) = shot.active_take_id.as_deref().filter(|id| *id != take_id) {
        tx.execute(
            "UPDATE takes SET lifecycle_state = 'superseded', updated_at = ?1 WHERE take_id = ?2",
            params![now, prev_active],
        )
        .map_err(|e| CommitBarrierError {
            code: "PRD_TX_ERROR".to_owned(),
            message: format!("标记旧 Take superseded 失败：{e}"),
            waiting_on_shot_id: None,
        })?;
    }

    tx.execute(
        "UPDATE takes SET lifecycle_state = 'committed', updated_at = ?1 WHERE take_id = ?2",
        params![now, take_id],
    )
    .map_err(|e| CommitBarrierError {
        code: "PRD_TX_ERROR".to_owned(),
        message: format!("更新 Take committed 失败：{e}"),
        waiting_on_shot_id: None,
    })?;

    tx.execute(
        "UPDATE shots SET lifecycle_state = 'committed', active_take_id = ?1, stale_reason = NULL, updated_at = ?2 WHERE shot_id = ?3",
        params![take_id, now, shot_id],
    )
    .map_err(|e| CommitBarrierError {
        code: "PRD_TX_ERROR".to_owned(),
        message: format!("更新 Shot committed 失败：{e}"),
        waiting_on_shot_id: None,
    })?;

    let event_id = emit_event_in_tx(
        &tx,
        &shot.story_id,
        "shot.committed.v1",
        "shot",
        shot_id,
        None,
        None,
        &format!("shot.committed:{shot_id}:{take_id}"),
        &json!({
            "shotId": shot_id,
            "episodeId": shot.episode_id,
            "episodeShotOrder": shot.episode_shot_order,
            "takeId": take_id,
            "dayIndex": shot.story_clock.day_index,
            "clockOrder": shot.story_clock.order_index,
            "endFrameCasSha256": take.end_frame_cas_sha256,
            "humanOverrideReason": human_override_reason,
            "endStateDeltas": shot.film_dsl.end_state_deltas,
        }),
    )
    .map_err(|m| CommitBarrierError {
        code: "PRD_TX_ERROR".to_owned(),
        message: m,
        waiting_on_shot_id: None,
    })?;

    tx.commit().map_err(|e| CommitBarrierError {
        code: "PRD_TX_ERROR".to_owned(),
        message: format!("提交 Shot 事务失败：{e}"),
        waiting_on_shot_id: None,
    })?;

    Ok(event_id)
}

/// 激活新资产版本，并在同一事务写入 `asset.version_activated.v1` 触发下游依赖图精准标脏。
pub fn activate_asset_version(
    db: &mut StoryVideoDb,
    asset_id: &str,
    new_version_id: &str,
) -> Result<String, String> {
    let tx = db
        .conn_mut()
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("开启事务失败：{e}"))?;

    let (story_id, asset_name): (Option<String>, String) = tx
        .query_row(
            "SELECT story_id, name FROM assets WHERE asset_id = ?1",
            params![asset_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| format!("资产 {asset_id} 不存在：{e}"))?;

    let ver_no: i32 = tx
        .query_row(
            "SELECT version_no FROM asset_versions WHERE version_id = ?1 AND asset_id = ?2",
            params![new_version_id, asset_id],
            |r| r.get(0),
        )
        .map_err(|e| format!("资产版本 {new_version_id} 不属于 {asset_id}：{e}"))?;

    let now = now_ms();
    tx.execute(
        "UPDATE asset_versions SET approval_status = 'approved' WHERE version_id = ?1",
        params![new_version_id],
    )
    .map_err(|e| format!("批准版本失败：{e}"))?;
    tx.execute(
        "UPDATE assets SET active_version_id = ?1, lock_status = 'locked', updated_at = ?2 WHERE asset_id = ?3",
        params![new_version_id, now, asset_id],
    )
    .map_err(|e| format!("更新激活资产版本失败：{e}"))?;

    let event_id = emit_event_in_tx(
        &tx,
        story_id.as_deref().unwrap_or("global"),
        "asset.version_activated.v1",
        "asset",
        asset_id,
        None,
        None,
        &format!("asset.version_activated:{asset_id}:{new_version_id}:{now}"),
        &json!({
            "assetId": asset_id,
            "assetName": asset_name,
            "versionId": new_version_id,
            "versionNo": ver_no,
        }),
    )?;

    tx.commit()
        .map_err(|e| format!("提交资产版本切换事务失败：{e}"))?;
    Ok(event_id)
}

/// P2：手动新增或修订某资产在特定故事逻辑时间点（`StoryClock`）的剧情时间态，
/// 并同事务发出 `asset.state_committed.v1` 触发该时刻及之后消费该资产镜头的精准 `STALE`。
pub fn upsert_asset_story_state(
    db: &mut StoryVideoDb,
    story_id: &str,
    asset_id: &str,
    clock: &StoryClock,
    state_payload: Value,
    visual_override_cas: Option<&str>,
    caused_by_shot_id: Option<&str>,
) -> Result<(String, String), String> {
    if !state_payload.is_object() {
        return Err("资产故事时刻状态必须是 JSON 对象".to_owned());
    }
    let tx = db
        .conn_mut()
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("开启资产时间态事务失败：{e}"))?;

    let (asset_name, active_ver): (String, Option<String>) = tx
        .query_row(
            "SELECT name, active_version_id FROM assets WHERE asset_id = ?1 AND story_id = ?2",
            params![asset_id, story_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| format!("找不到剧集资产 {asset_id}：{e}"))?;
    let base_version_id = active_ver.ok_or_else(|| format!("资产 {asset_id} 尚无激活版本"))?;

    // 关闭早于当前时刻且仍开放的状态区间
    tx.execute(
        "UPDATE asset_story_states SET valid_to_day = ?1, valid_to_order = ?2
         WHERE asset_id = ?3 AND story_id = ?4 AND commit_status = 'committed'
           AND valid_to_day IS NULL
           AND (valid_from_day < ?1 OR (valid_from_day = ?1 AND valid_from_order < ?2))",
        params![clock.day_index, clock.order_index, asset_id, story_id],
    )
    .map_err(|e| format!("关闭旧资产时间态区间失败：{e}"))?;

    let state_id = new_prefixed_id("ass");
    let now = now_ms();
    let event_id = emit_event_in_tx(
        &tx,
        story_id,
        "asset.state_committed.v1",
        "asset_state",
        &state_id,
        None,
        None,
        &format!("asset.state_committed:{asset_id}:{state_id}"),
        &json!({
            "assetId": asset_id,
            "assetName": asset_name,
            "stateId": state_id,
            "dayIndex": clock.day_index,
            "clockOrder": clock.order_index,
            "displayTime": clock.display_time,
            "statePayload": state_payload,
        }),
    )?;

    tx.execute(
        "INSERT INTO asset_story_states
         (state_id, asset_id, story_id, base_version_id, valid_from_day, valid_from_order,
          valid_to_day, valid_to_order, caused_by_shot_id, caused_by_event_id,
          state_payload_json, state_visual_override_cas_sha256, commit_status, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL, ?7, ?8, ?9, ?10, 'committed', ?11)",
        params![
            state_id,
            asset_id,
            story_id,
            base_version_id,
            clock.day_index,
            clock.order_index,
            caused_by_shot_id,
            event_id,
            state_payload.to_string(),
            visual_override_cas.filter(|s| !s.trim().is_empty()),
            now,
        ],
    )
    .map_err(|e| format!("写入资产时间态失败：{e}"))?;

    tx.commit()
        .map_err(|e| format!("提交资产时间态事务失败：{e}"))?;
    Ok((state_id, event_id))
}

/// P2：撤回已提交镜头（Rollback）：撤销该镜投影出的资产时间态、事件与角色认知，
/// 重开前序时间态区间，并发出 `shot.rolled_back.v1` 精准标脏受影响的下游镜头。
pub fn rollback_shot_commit(db: &mut StoryVideoDb, shot_id: &str) -> Result<String, String> {
    let tx = db
        .conn_mut()
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| format!("开启镜头回滚事务失败：{e}"))?;

    let shot = load_shot(&tx, shot_id)?;
    if shot.lifecycle_state != ShotLifecycleState::Committed {
        return Err(format!(
            "镜头 #{}（{}）当前为 {}，只有 committed 状态的镜头才需要回滚",
            shot.episode_shot_order,
            shot.shot_id,
            shot.lifecycle_state.as_str()
        ));
    }
    let now = now_ms();

    // 1. 回退 Shot 与 Active Take 至 reviewed
    tx.execute(
        "UPDATE shots SET lifecycle_state = 'reviewed', stale_reason = NULL, updated_at = ?1 WHERE shot_id = ?2",
        params![now, shot_id],
    )
    .map_err(|e| e.to_string())?;
    if let Some(tid) = shot.active_take_id.as_deref() {
        tx.execute(
            "UPDATE takes SET lifecycle_state = 'reviewed', updated_at = ?1 WHERE take_id = ?2",
            params![now, tid],
        )
        .map_err(|e| e.to_string())?;
    }

    // 2. 标记由本镜写入的资产时间态为 rolled_back，并重开被本镜关闭的前序状态区间
    let mut rolled_state_ids: Vec<String> = Vec::new();
    {
        let mut stmt = tx
            .prepare("SELECT state_id FROM asset_story_states WHERE caused_by_shot_id = ?1 AND commit_status = 'committed'")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![shot_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        for r in rows {
            rolled_state_ids.push(r.map_err(|e| e.to_string())?);
        }
    }
    tx.execute(
        "UPDATE asset_story_states SET commit_status = 'rolled_back' WHERE caused_by_shot_id = ?1 AND commit_status = 'committed'",
        params![shot_id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE asset_story_states SET valid_to_day = NULL, valid_to_order = NULL
         WHERE story_id = ?1 AND commit_status = 'committed'
           AND valid_to_day = ?2 AND valid_to_order = ?3",
        params![
            shot.story_id,
            shot.story_clock.day_index,
            shot.story_clock.order_index
        ],
    )
    .map_err(|e| e.to_string())?;

    // 3. 回退本镜事件、线索与角色认知
    tx.execute(
        "UPDATE nkg_events SET commit_status = 'rolled_back' WHERE shot_id = ?1 AND commit_status = 'committed'",
        params![shot_id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM nkg_character_knowledge WHERE story_id = ?1 AND learned_in_shot_id = ?2",
        params![shot.story_id, shot_id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE clues SET status = 'planned', planted_shot_id = NULL, updated_at = ?1 WHERE story_id = ?2 AND planted_shot_id = ?3",
        params![now, shot.story_id, shot_id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE clues SET status = 'planted', payoff_shot_id = NULL, updated_at = ?1 WHERE story_id = ?2 AND payoff_shot_id = ?3",
        params![now, shot.story_id, shot_id],
    )
    .map_err(|e| e.to_string())?;

    let event_id = emit_event_in_tx(
        &tx,
        &shot.story_id,
        "shot.rolled_back.v1",
        "shot",
        shot_id,
        None,
        None,
        &format!("shot.rolled_back:{shot_id}:{now}"),
        &json!({
            "shotId": shot_id,
            "episodeId": shot.episode_id,
            "episodeShotOrder": shot.episode_shot_order,
            "rolledStateIds": rolled_state_ids,
        }),
    )?;

    tx.commit()
        .map_err(|e| format!("提交镜头回滚事务失败：{e}"))?;
    Ok(event_id)
}

/// 消费 Outbox 队列（按 `seq_no ASC` 有序执行 5 个内置幂等 Hooks，支持崩溃重放与 dead_letter 隔离）。
pub fn dispatch_outbox(db: &mut StoryVideoDb) -> Result<OutboxDispatchSummary, String> {
    let mut summary = OutboxDispatchSummary {
        events_processed: 0,
        hooks_executed: 0,
        hooks_skipped_idempotent: 0,
        dead_lettered: 0,
    };

    let now = now_ms();
    let pending: Vec<(String, String, String, String, String, i64)> = {
        let mut stmt = db
            .conn()
            .prepare(
                "SELECT o.outbox_id, o.event_id, d.story_id, d.event_type, d.payload_json, o.attempts
                 FROM event_outbox o
                 JOIN domain_events d ON d.event_id = o.event_id
                 WHERE o.status = 'pending' AND o.available_at <= ?1
                 ORDER BY o.seq_no ASC",
            )
            .map_err(|e| format!("查询 Outbox 失败：{e}"))?;
        let rows = stmt
            .query_map(params![now], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            })
            .map_err(|e| format!("读取 Outbox 行失败：{e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        out
    };

    for (outbox_id, event_id, story_id, event_type, payload_raw, attempts) in pending {
        let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
        let hooks = hooks_for_event(&event_type);
        let mut failed_err: Option<String> = None;

        for hook_name in hooks {
            let tx = db
                .conn_mut()
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| format!("开启 Hook 事务失败：{e}"))?;

            let already_done: Option<String> = tx
                .query_row(
                    "SELECT status FROM hook_executions WHERE event_id = ?1 AND hook_name = ?2",
                    params![event_id, hook_name],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("检查 Hook 幂等表失败：{e}"))?;

            if already_done.as_deref() == Some("succeeded") {
                summary.hooks_skipped_idempotent += 1;
                tx.commit().map_err(|e| e.to_string())?;
                continue;
            }

            let exec_res = run_builtin_hook(&tx, &story_id, &event_id, hook_name, &payload);
            let ts = now_ms();
            match exec_res {
                Ok(result_val) => {
                    tx.execute(
                        "INSERT OR REPLACE INTO hook_executions
                         (event_id, hook_name, status, attempts, result_json, error_message, executed_at)
                         VALUES (?1, ?2, 'succeeded', COALESCE((SELECT attempts + 1 FROM hook_executions WHERE event_id = ?1 AND hook_name = ?2), 1), ?3, NULL, ?4)",
                        params![
                            event_id,
                            hook_name,
                            serde_json::to_string(&result_val).unwrap_or_default(),
                            ts
                        ],
                    )
                    .map_err(|e| format!("写入 hook_executions 成功记录失败：{e}"))?;
                    tx.commit()
                        .map_err(|e| format!("提交 Hook 事务失败：{e}"))?;
                    summary.hooks_executed += 1;
                }
                Err(err_msg) => {
                    let _ = tx.rollback();
                    failed_err = Some(format!("{hook_name}: {err_msg}"));
                    break;
                }
            }
        }

        let ts = now_ms();
        match failed_err {
            None => {
                db.conn()
                    .execute(
                        "UPDATE event_outbox SET status = 'dispatched', updated_at = ?1, last_error = NULL WHERE outbox_id = ?2",
                        params![ts, outbox_id],
                    )
                    .map_err(|e| format!("标记 Outbox dispatched 失败：{e}"))?;
                summary.events_processed += 1;
            }
            Some(err_msg) => {
                let next_attempts = attempts + 1;
                let (next_status, next_available) = if next_attempts >= MAX_OUTBOX_ATTEMPTS {
                    summary.dead_lettered += 1;
                    ("dead_letter", ts)
                } else {
                    ("pending", ts + (1000 * (1_i64 << next_attempts.min(5))))
                };
                db.conn()
                    .execute(
                        "UPDATE event_outbox SET status = ?1, attempts = ?2, available_at = ?3, last_error = ?4, updated_at = ?5 WHERE outbox_id = ?6",
                        params![next_status, next_attempts, next_available, err_msg, ts, outbox_id],
                    )
                    .map_err(|e| format!("更新 Outbox 重试状态失败：{e}"))?;
            }
        }
    }

    Ok(summary)
}

fn hooks_for_event(event_type: &str) -> &'static [&'static str] {
    match event_type {
        "take.generated.v1" => &["CasRefIntegrityHook"],
        "shot.committed.v1" => &[
            "StateProjectionHook",
            "ClueAndEpistemicHook",
            "BarrierWakeupHook",
        ],
        "asset.version_activated.v1"
        | "asset.state_committed.v1"
        | "shot.rolled_back.v1"
        | "story.bible_committed.v1" => &["DependencyStaleHook"],
        _ => &[],
    }
}

fn run_builtin_hook(
    tx: &Transaction<'_>,
    story_id: &str,
    event_id: &str,
    hook_name: &str,
    payload: &Value,
) -> Result<Value, String> {
    match hook_name {
        "CasRefIntegrityHook" => {
            let take_id = payload
                .get("takeId")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let ts = now_ms();
            let mut count = 0usize;
            for field in [
                "keyframeCasSha256",
                "videoCasSha256",
                "endFrameCasSha256",
                "audioCasSha256",
            ] {
                if let Some(sha) = payload
                    .get(field)
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.trim().is_empty())
                {
                    tx.execute(
                        "INSERT OR IGNORE INTO asset_cas_refs (owner_kind, owner_id, cas_sha256, created_at) VALUES ('take', ?1, ?2, ?3)",
                        params![take_id, sha, ts],
                    )
                    .map_err(|e| e.to_string())?;
                    count += 1;
                }
            }
            Ok(json!({"casRefsRecorded": count}))
        }
        "StateProjectionHook" => {
            let shot_id = payload
                .get("shotId")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let day_index = payload
                .get("dayIndex")
                .and_then(|v| v.as_i64())
                .unwrap_or(1) as i32;
            let clock_order = payload
                .get("clockOrder")
                .and_then(|v| v.as_i64())
                .unwrap_or(0) as i32;
            let end_frame_cas = payload
                .get("endFrameCasSha256")
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            let deltas = payload
                .get("endStateDeltas")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let ts = now_ms();
            let mut projected_states = 0usize;

            for delta in deltas {
                let Some(asset_id) = delta.get("assetId").and_then(|v| v.as_str()) else {
                    continue;
                };
                let predicate = delta
                    .get("predicate")
                    .and_then(|v| v.as_str())
                    .unwrap_or("state");
                let to_value = delta.get("toValue").and_then(|v| v.as_str()).unwrap_or("");

                // 拉取当前资产活跃版本及上一个状态 JSON 做字段级合并
                let active_ver: Option<String> = tx
                    .query_row(
                        "SELECT active_version_id FROM assets WHERE asset_id = ?1",
                        params![asset_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .flatten();
                let Some(base_version_id) = active_ver else {
                    continue;
                };

                let prev_row: Option<(String, String)> = tx
                    .query_row(
                        "SELECT state_id, state_payload_json FROM asset_story_states
                         WHERE asset_id = ?1 AND commit_status = 'committed' AND valid_to_day IS NULL
                         ORDER BY valid_from_day DESC, valid_from_order DESC LIMIT 1",
                        params![asset_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;

                let mut merged = serde_json::Map::new();
                if let Some((prev_state_id, prev_json)) = prev_row {
                    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&prev_json) {
                        merged = map;
                    }
                    tx.execute(
                        "UPDATE asset_story_states SET valid_to_day = ?1, valid_to_order = ?2 WHERE state_id = ?3",
                        params![day_index, clock_order, prev_state_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
                merged.insert(predicate.to_owned(), Value::String(to_value.to_owned()));

                let new_state_id = new_prefixed_id("ass");
                tx.execute(
                    "INSERT INTO asset_story_states
                     (state_id, asset_id, story_id, base_version_id, valid_from_day, valid_from_order,
                      valid_to_day, valid_to_order, caused_by_shot_id, caused_by_event_id,
                      state_payload_json, state_visual_override_cas_sha256, commit_status, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL, ?7, ?8, ?9, ?10, 'committed', ?11)",
                    params![
                        new_state_id,
                        asset_id,
                        story_id,
                        base_version_id,
                        day_index,
                        clock_order,
                        shot_id,
                        event_id,
                        Value::Object(merged).to_string(),
                        end_frame_cas,
                        ts,
                    ],
                )
                .map_err(|e| e.to_string())?;
                projected_states += 1;
            }

            // 将该镜计划的叙事事件转为 committed
            tx.execute(
                "UPDATE nkg_events SET commit_status = 'committed' WHERE shot_id = ?1 AND commit_status = 'planned'",
                params![shot_id],
            )
            .map_err(|e| e.to_string())?;

            Ok(json!({"projectedStates": projected_states}))
        }
        "ClueAndEpistemicHook" => {
            let shot_id = payload
                .get("shotId")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let day_index = payload
                .get("dayIndex")
                .and_then(|v| v.as_i64())
                .unwrap_or(1) as i32;
            let clock_order = payload
                .get("clockOrder")
                .and_then(|v| v.as_i64())
                .unwrap_or(0) as i32;
            let deltas = payload
                .get("endStateDeltas")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let ts = now_ms();
            let mut updated_clues = 0usize;
            let mut updated_knowledge = 0usize;

            for delta in deltas {
                let entity_id = delta
                    .get("entityId")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let predicate = delta
                    .get("predicate")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let to_value = delta
                    .get("toValue")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();

                if predicate == "clue_status" {
                    let clue_id = delta
                        .get("clueId")
                        .and_then(|v| v.as_str())
                        .unwrap_or(entity_id);
                    let changed = tx
                        .execute(
                            "UPDATE clues SET status = ?1,
                                planted_shot_id = CASE WHEN ?1 = 'planted' AND planted_shot_id IS NULL THEN ?2 ELSE planted_shot_id END,
                                payoff_shot_id = CASE WHEN ?1 = 'revealed' THEN ?2 ELSE payoff_shot_id END,
                                updated_at = ?3
                             WHERE clue_id = ?4 AND story_id = ?5",
                            params![to_value, shot_id, ts, clue_id, story_id],
                        )
                        .map_err(|e| e.to_string())?;
                    updated_clues += changed;
                } else if matches!(predicate, "knows" | "suspects" | "believes_false") {
                    let fact_id = delta
                        .get("clueId")
                        .and_then(|v| v.as_str())
                        .unwrap_or(to_value);
                    // 仅当目标实体在 nkg_entities 中存在时写入认知边
                    let exists: bool = tx
                        .query_row(
                            "SELECT 1 FROM nkg_entities WHERE entity_id = ?1",
                            params![entity_id],
                            |_| Ok(true),
                        )
                        .optional()
                        .unwrap_or(None)
                        .unwrap_or(false);
                    if exists {
                        tx.execute(
                            "INSERT INTO nkg_character_knowledge
                             (knowledge_id, story_id, character_entity_id, fact_or_clue_id, epistemic_state,
                              believed_value, valid_from_day, valid_from_order, valid_to_day, valid_to_order, learned_in_shot_id)
                             VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7, NULL, NULL, ?8)",
                            params![
                                new_prefixed_id("knw"),
                                story_id,
                                entity_id,
                                fact_id,
                                predicate,
                                day_index,
                                clock_order,
                                shot_id,
                            ],
                        )
                        .map_err(|e| e.to_string())?;
                        updated_knowledge += 1;
                    }
                }
            }
            Ok(json!({"updatedClues": updated_clues, "updatedKnowledge": updated_knowledge}))
        }
        "DependencyStaleHook" => {
            let mut queue: VecDeque<(String, String)> = VecDeque::new();
            let mut visited: HashSet<(String, String)> = HashSet::new();
            let mut affected_shots: Vec<String> = Vec::new();
            let mut min_clock_filter: Option<(i32, i32)> = None;

            let reason = if let Some(rolled_shot_id) = payload
                .get("shotId")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                let ord = payload
                    .get("episodeShotOrder")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                queue.push_back(("shot".to_owned(), rolled_shot_id.to_owned()));
                visited.insert(("shot".to_owned(), rolled_shot_id.to_owned()));
                if let Some(arr) = payload.get("rolledStateIds").and_then(|v| v.as_array()) {
                    for s in arr.iter().filter_map(|v| v.as_str()) {
                        if visited.insert(("asset_state".to_owned(), s.to_owned())) {
                            queue.push_back(("asset_state".to_owned(), s.to_owned()));
                        }
                    }
                }
                format!("前序镜头 #{ord}（{rolled_shot_id}）已撤回提交")
            } else if let Some(state_id) = payload
                .get("stateId")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                let asset_id = payload
                    .get("assetId")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let asset_name = payload
                    .get("assetName")
                    .and_then(|v| v.as_str())
                    .unwrap_or(asset_id);
                let day = payload
                    .get("dayIndex")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(1) as i32;
                let order = payload
                    .get("clockOrder")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0) as i32;
                min_clock_filter = Some((day, order));
                queue.push_back(("asset".to_owned(), asset_id.to_owned()));
                visited.insert(("asset".to_owned(), asset_id.to_owned()));
                queue.push_back(("asset_state".to_owned(), state_id.to_owned()));
                visited.insert(("asset_state".to_owned(), state_id.to_owned()));
                format!("资产「{asset_name}」在 D{day}·#{order} 的剧情时间态已变更")
            } else {
                let asset_id = payload
                    .get("assetId")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default();
                let asset_name = payload
                    .get("assetName")
                    .and_then(|v| v.as_str())
                    .unwrap_or(asset_id);
                let version_no = payload
                    .get("versionNo")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0);
                queue.push_back(("asset".to_owned(), asset_id.to_owned()));
                visited.insert(("asset".to_owned(), asset_id.to_owned()));
                format!("资产「{asset_name}」已更新至 v{version_no}")
            };

            while let Some((uk, uid)) = queue.pop_front() {
                let mut stmt = tx
                    .prepare(
                        "SELECT downstream_kind, downstream_id FROM asset_dependencies
                         WHERE upstream_kind = ?1 AND upstream_id = ?2",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![uk, uid], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                    })
                    .map_err(|e| e.to_string())?;
                for pair in rows {
                    let (dk, did) = pair.map_err(|e| e.to_string())?;
                    if visited.insert((dk.clone(), did.clone())) {
                        if dk == "shot" {
                            affected_shots.push(did.clone());
                        }
                        queue.push_back((dk, did));
                    }
                }
            }

            // 若是镜头回滚，同时检查后续已 committed 镜头（严格串行模式下其前置屏障被破坏）
            if let Some(ep_id) = payload.get("episodeId").and_then(|v| v.as_str()) {
                let rolled_ord = payload
                    .get("episodeShotOrder")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(0) as i32;
                let mut stmt = tx
                    .prepare(
                        "SELECT shot_id FROM shots
                         WHERE episode_id = ?1 AND episode_shot_order > ?2 AND lifecycle_state = 'committed'",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![ep_id, rolled_ord], |r| r.get::<_, String>(0))
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    let sid = r.map_err(|e| e.to_string())?;
                    if !affected_shots.contains(&sid) {
                        affected_shots.push(sid);
                    }
                }
            }

            let ts = now_ms();
            let mut marked_stale = Vec::new();
            let mut pinned_skipped = Vec::new();
            for sid in affected_shots {
                let row: Option<(String, i32, i32)> = tx
                    .query_row(
                        "SELECT film_dsl_json, day_index, clock_order FROM shots WHERE shot_id = ?1",
                        params![sid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some((dsl_raw, s_day, s_ord)) = row else {
                    continue;
                };
                if let Some((min_d, min_o)) = min_clock_filter {
                    if (s_day, s_ord) < (min_d, min_o) {
                        continue;
                    }
                }
                let is_pinned = serde_json::from_str::<StoryFilmDsl>(&dsl_raw)
                    .ok()
                    .is_some_and(|d| d.pin_locked);

                if is_pinned {
                    tx.execute(
                        "UPDATE shots SET stale_reason = ?1, updated_at = ?2 WHERE shot_id = ?3",
                        params![format!("stale_pinned:{reason}"), ts, sid],
                    )
                    .map_err(|e| e.to_string())?;
                    pinned_skipped.push(sid);
                } else {
                    tx.execute(
                        "UPDATE shots SET lifecycle_state = 'stale', stale_reason = ?1, updated_at = ?2 WHERE shot_id = ?3",
                        params![reason, ts, sid],
                    )
                    .map_err(|e| e.to_string())?;
                    marked_stale.push(sid);
                }
            }

            Ok(json!({
                "markedStaleShots": marked_stale,
                "pinnedSkippedShots": pinned_skipped,
                "reason": reason,
            }))
        }
        "BarrierWakeupHook" => {
            let episode_id = payload
                .get("episodeId")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            let current_order = payload
                .get("episodeShotOrder")
                .and_then(|v| v.as_i64())
                .unwrap_or(0) as i32;
            let next_ready: Option<String> = tx
                .query_row(
                    "SELECT shot_id FROM shots
                     WHERE episode_id = ?1 AND episode_shot_order = ?2 AND lifecycle_state = 'reviewed'",
                    params![episode_id, current_order + 1],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            Ok(json!({"nextReadyShotId": next_ready}))
        }
        other => Err(format!("未知内置 Hook：{other}")),
    }
}

/// 跨重启恢复：把崩溃前残留的 `processing` Outbox 重置回 `pending`，并列出待向原上游对账的 `reconcile_pending` Take。
pub fn reconcile_on_startup(db: &mut StoryVideoDb) -> Result<(usize, Vec<String>), String> {
    let now = now_ms();
    let reset_outbox = db
        .conn()
        .execute(
            "UPDATE event_outbox SET status = 'pending', locked_until = NULL, available_at = ?1, updated_at = ?1 WHERE status = 'processing'",
            params![now],
        )
        .map_err(|e| format!("恢复 processing Outbox 失败：{e}"))?;

    let mut stmt = db
        .conn()
        .prepare("SELECT take_id FROM takes WHERE lifecycle_state = 'reconcile_pending' ORDER BY created_at ASC")
        .map_err(|e| format!("查询 reconcile_pending Take 失败：{e}"))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut pending_takes = Vec::new();
    for r in rows {
        pending_takes.push(r.map_err(|e| e.to_string())?);
    }

    Ok((reset_outbox, pending_takes))
}

/// 读取最新已冻结的 `ReferencePackRecord`。
pub fn load_reference_pack(
    conn: &Connection,
    pack_id: &str,
) -> Result<ReferencePackRecord, String> {
    let row = conn
        .query_row(
            "SELECT pack_id, shot_id, stage, target_provider_id, target_model_id,
                    max_slots_budget, pack_hash, items_json, degraded_slots_json, created_at
             FROM reference_packs WHERE pack_id = ?1",
            params![pack_id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, i64>(9)?,
                ))
            },
        )
        .map_err(|e| format!("读取 ReferencePack {pack_id} 失败：{e}"))?;

    Ok(ReferencePackRecord {
        pack_id: row.0,
        shot_id: row.1,
        stage: row.2,
        target_provider_id: row.3,
        target_model_id: row.4,
        max_slots_budget: row.5.max(0) as usize,
        pack_hash: row.6,
        items: serde_json::from_str(&row.7).map_err(|e| e.to_string())?,
        degraded_slots: serde_json::from_str(&row.8).map_err(|e| e.to_string())?,
        created_at: row.9,
    })
}
