//! 生产经验记忆引擎（P3 · 对齐 JEV_PROTOCOL.md §7）。
//!
//! 严格遵循「单次成功/失败推断不直接当长期真理」原则：
//! - 自动沉淀或手动创建的经验一律进入 `candidate`（`author_confirmed = 0`）；
//! - 仅经作者明确确认升级为 `confirmed`（`author_confirmed = 1`）的经验才会注入 Prompt Compiler；
//! - 支持查看来源 JEV 报告、停用（`disabled`）或一键遗忘删除。

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::models::{new_prefixed_id, now_ms};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExperienceRule {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visual_hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub motion_hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub negative_hint: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionExperienceView {
    pub experience_id: String,
    pub scope: String,
    pub story_id: Option<String>,
    pub provider_protocol: String,
    pub model_id: String,
    pub category: String,
    pub pattern_summary: String,
    pub recommended_rule: ExperienceRule,
    pub source_report_id: Option<String>,
    pub status: String,
    pub author_confirmed: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Default)]
pub struct ConfirmedPromptHints {
    pub experience_ids: Vec<String>,
    pub visual_hints: Vec<String>,
    pub motion_hints: Vec<String>,
    pub negative_hints: Vec<String>,
}

/// 列出当前剧集及全局范围的所有生产经验记录（最新在前）。
pub fn list_experiences(
    conn: &Connection,
    story_id: &str,
) -> Result<Vec<ProductionExperienceView>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT experience_id, scope, story_id, provider_protocol, model_id, category,
                    pattern_summary, recommended_rule_json, source_report_id, status,
                    author_confirmed, created_at, updated_at
             FROM production_experiences
             WHERE story_id = ?1 OR scope = 'global'
             ORDER BY CASE status WHEN 'confirmed' THEN 0 WHEN 'candidate' THEN 1 ELSE 2 END,
                      updated_at DESC",
        )
        .map_err(|e| format!("查询生产经验失败：{e}"))?;
    let rows = stmt
        .query_map(params![story_id], |r| {
            let rule_raw: String = r.get(7)?;
            let confirmed_int: i64 = r.get(10)?;
            Ok(ProductionExperienceView {
                experience_id: r.get(0)?,
                scope: r.get(1)?,
                story_id: r.get(2)?,
                provider_protocol: r.get(3)?,
                model_id: r.get(4)?,
                category: r.get(5)?,
                pattern_summary: r.get(6)?,
                recommended_rule: serde_json::from_str(&rule_raw).unwrap_or_default(),
                source_report_id: r.get(8)?,
                status: r.get(9)?,
                author_confirmed: confirmed_int != 0,
                created_at: r.get(11)?,
                updated_at: r.get(12)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

/// 写入一条新的候选生产经验（默认 `status = 'candidate', author_confirmed = 0`）。
#[allow(clippy::too_many_arguments)]
pub fn create_candidate_experience(
    conn: &Connection,
    story_id: Option<&str>,
    scope: &str,
    provider_protocol: &str,
    model_id: &str,
    category: &str,
    pattern_summary: &str,
    rule: &ExperienceRule,
    source_report_id: Option<&str>,
) -> Result<String, String> {
    let clean_summary = pattern_summary.trim();
    if clean_summary.is_empty() {
        return Err("经验规则摘要不能为空".to_owned());
    }
    let clean_scope = if scope == "global" { "global" } else { "story" };
    let clean_proto = if provider_protocol.trim().is_empty() {
        "any"
    } else {
        provider_protocol.trim()
    };
    let clean_model = if model_id.trim().is_empty() {
        "any"
    } else {
        model_id.trim()
    };
    let clean_cat = if category.trim().is_empty() {
        "prompt_guardrail"
    } else {
        category.trim()
    };
    let eid = new_prefixed_id("exp");
    let now = now_ms();
    conn.execute(
        "INSERT INTO production_experiences
         (experience_id, scope, story_id, provider_protocol, model_id, category,
          pattern_summary, recommended_rule_json, source_report_id, status,
          author_confirmed, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'candidate', 0, ?10, ?10)",
        params![
            eid,
            clean_scope,
            story_id,
            clean_proto,
            clean_model,
            clean_cat,
            clean_summary,
            serde_json::to_string(rule).map_err(|e| e.to_string())?,
            source_report_id,
            now,
        ],
    )
    .map_err(|e| format!("写入生产经验失败：{e}"))?;
    Ok(eid)
}

/// 更新经验状态：`candidate` / `confirmed`（需作者显式确认）/ `disabled`。
pub fn update_experience_status(
    conn: &Connection,
    experience_id: &str,
    status: &str,
) -> Result<(), String> {
    let clean = status.trim();
    if !matches!(clean, "candidate" | "confirmed" | "disabled") {
        return Err(format!(
            "非法经验状态：{clean}（仅支持 candidate / confirmed / disabled）"
        ));
    }
    let confirmed: i64 = if clean == "confirmed" { 1 } else { 0 };
    let changed = conn
        .execute(
            "UPDATE production_experiences
             SET status = ?1, author_confirmed = ?2, updated_at = ?3
             WHERE experience_id = ?4",
            params![clean, confirmed, now_ms(), experience_id],
        )
        .map_err(|e| format!("更新经验状态失败：{e}"))?;
    if changed == 0 {
        return Err(format!("找不到经验记录 {experience_id}"));
    }
    Ok(())
}

/// 一键遗忘并删除指定生产经验。
pub fn delete_experience(conn: &Connection, experience_id: &str) -> Result<(), String> {
    let changed = conn
        .execute(
            "DELETE FROM production_experiences WHERE experience_id = ?1",
            params![experience_id],
        )
        .map_err(|e| format!("删除生产经验失败：{e}"))?;
    if changed == 0 {
        return Err(format!("找不到经验记录 {experience_id}"));
    }
    Ok(())
}

/// 查询当前剧集及全局已确认（`status = 'confirmed' AND author_confirmed = 1`）的提示词避坑建议。
pub fn query_confirmed_prompt_hints(
    conn: &Connection,
    story_id: &str,
    provider_protocol: &str,
) -> Result<ConfirmedPromptHints, String> {
    let mut stmt = conn
        .prepare(
            "SELECT experience_id, recommended_rule_json
             FROM production_experiences
             WHERE status = 'confirmed' AND author_confirmed = 1
               AND (story_id = ?1 OR scope = 'global')
               AND (provider_protocol = 'any' OR provider_protocol = '' OR provider_protocol = ?2)
             ORDER BY updated_at ASC",
        )
        .map_err(|e| format!("检索已确认经验失败：{e}"))?;
    let rows = stmt
        .query_map(params![story_id, provider_protocol], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut out = ConfirmedPromptHints::default();
    for r in rows {
        let (eid, raw) = r.map_err(|e| e.to_string())?;
        let rule: ExperienceRule = serde_json::from_str(&raw).unwrap_or_default();
        out.experience_ids.push(eid);
        if let Some(vh) = rule
            .visual_hint
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            if !out.visual_hints.contains(&vh) {
                out.visual_hints.push(vh);
            }
        }
        if let Some(mh) = rule
            .motion_hint
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            if !out.motion_hints.contains(&mh) {
                out.motion_hints.push(mh);
            }
        }
        if let Some(nh) = rule
            .negative_hint
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
        {
            if !out.negative_hints.contains(&nh) {
                out.negative_hints.push(nh);
            }
        }
    }
    Ok(out)
}
