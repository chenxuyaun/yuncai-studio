//! 三层叙事知识图谱引擎（P2 · 实体时态关系 + 事件因果链 + 角色认知防剧透矩阵）。

use std::collections::{HashMap, HashSet, VecDeque};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::models::{StoryClock, new_prefixed_id, now_ms};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NkgEntityView {
    pub entity_id: String,
    pub entity_type: String,
    pub name: String,
    pub asset_id: Option<String>,
    pub canonical: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NkgRelationView {
    pub relation_id: String,
    pub source_entity_id: String,
    pub source_name: String,
    pub target_entity_id: String,
    pub target_name: String,
    pub relation_type: String,
    pub valid_from_day: i32,
    pub valid_from_order: i32,
    pub valid_to_day: Option<i32>,
    pub valid_to_order: Option<i32>,
    pub active_at_clock: bool,
    pub note: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NkgEventView {
    pub event_id: String,
    pub episode_id: String,
    pub shot_id: Option<String>,
    pub day_index: i32,
    pub clock_order: i32,
    pub event_type: String,
    pub summary: String,
    pub commit_status: String,
    pub happened_by_clock: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NkgEventEdgeView {
    pub from_event_id: String,
    pub to_event_id: String,
    pub edge_type: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NkgKnowledgeView {
    pub knowledge_id: String,
    pub character_entity_id: String,
    pub character_name: String,
    pub fact_or_clue_id: String,
    pub epistemic_state: String,
    pub believed_value: Option<String>,
    pub valid_from_day: i32,
    pub valid_from_order: i32,
    pub learned_in_shot_id: Option<String>,
    pub active_at_clock: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpistemicCell {
    pub character_entity_id: String,
    pub character_name: String,
    pub clue_id: String,
    pub clue_description: String,
    pub epistemic_state: String,
    pub learned_in_shot_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NkgSnapshot {
    pub story_id: String,
    pub as_of_clock: Option<StoryClock>,
    pub entities: Vec<NkgEntityView>,
    pub relations: Vec<NkgRelationView>,
    pub events: Vec<NkgEventView>,
    pub event_edges: Vec<NkgEventEdgeView>,
    pub character_knowledge: Vec<NkgKnowledgeView>,
    pub epistemic_matrix: Vec<EpistemicCell>,
}

/// 按可选逻辑时钟 `AS OF story_clock` 查询完整三层叙事知识图谱快照与角色防剧透真值矩阵。
pub fn query_nkg_snapshot(
    conn: &Connection,
    story_id: &str,
    as_of_clock: Option<StoryClock>,
) -> Result<NkgSnapshot, String> {
    let clock_key = as_of_clock.as_ref().map(StoryClock::key);

    // 1. 实体节点
    let mut entities = Vec::new();
    let mut name_map: HashMap<String, String> = HashMap::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT entity_id, entity_type, name, asset_id, canonical_json
                 FROM nkg_entities WHERE story_id = ?1 ORDER BY entity_type, name",
            )
            .map_err(|e| format!("查询图谱实体失败：{e}"))?;
        let rows = stmt
            .query_map(params![story_id], |r| {
                let raw: String = r.get(4)?;
                Ok(NkgEntityView {
                    entity_id: r.get(0)?,
                    entity_type: r.get(1)?,
                    name: r.get(2)?,
                    asset_id: r.get(3)?,
                    canonical: serde_json::from_str(&raw).unwrap_or(json!({})),
                })
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            let ent = r.map_err(|e| e.to_string())?;
            name_map.insert(ent.entity_id.clone(), ent.name.clone());
            entities.push(ent);
        }
    }

    // 2. 时态关系边
    let mut relations = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT relation_id, source_entity_id, target_entity_id, relation_type,
                        valid_from_day, valid_from_order, valid_to_day, valid_to_order, payload_json
                 FROM nkg_relations WHERE story_id = ?1
                 ORDER BY valid_from_day ASC, valid_from_order ASC, relation_id ASC",
            )
            .map_err(|e| format!("查询时态关系失败：{e}"))?;
        let rows = stmt
            .query_map(params![story_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i32>(4)?,
                    r.get::<_, i32>(5)?,
                    r.get::<_, Option<i32>>(6)?,
                    r.get::<_, Option<i32>>(7)?,
                    r.get::<_, String>(8)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            let (rid, src, tgt, rtype, fd, fo, td, to, payload_raw) =
                r.map_err(|e| e.to_string())?;
            let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(json!({}));
            let note = payload
                .get("note")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_owned();
            let to_key = td.zip(to);
            let active_at_clock = match clock_key {
                Some(ck) => ck >= (fd, fo) && to_key.map(|end| ck < end).unwrap_or(true),
                None => to_key.is_none(),
            };
            relations.push(NkgRelationView {
                relation_id: rid,
                source_name: name_map.get(&src).cloned().unwrap_or_else(|| src.clone()),
                target_name: name_map.get(&tgt).cloned().unwrap_or_else(|| tgt.clone()),
                source_entity_id: src,
                target_entity_id: tgt,
                relation_type: rtype,
                valid_from_day: fd,
                valid_from_order: fo,
                valid_to_day: td,
                valid_to_order: to,
                active_at_clock,
                note,
            });
        }
    }

    // 3. 事件与因果边
    let mut events = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT event_id, episode_id, shot_id, day_index, clock_order, event_type, summary, commit_status
                 FROM nkg_events WHERE story_id = ?1
                 ORDER BY day_index ASC, clock_order ASC, event_id ASC",
            )
            .map_err(|e| format!("查询图谱事件失败：{e}"))?;
        let rows = stmt
            .query_map(params![story_id], |r| {
                let d: i32 = r.get(3)?;
                let o: i32 = r.get(4)?;
                let happened = match clock_key {
                    Some(ck) => (d, o) <= ck,
                    None => true,
                };
                Ok(NkgEventView {
                    event_id: r.get(0)?,
                    episode_id: r.get(1)?,
                    shot_id: r.get(2)?,
                    day_index: d,
                    clock_order: o,
                    event_type: r.get(5)?,
                    summary: r.get(6)?,
                    commit_status: r.get(7)?,
                    happened_by_clock: happened,
                })
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            events.push(r.map_err(|e| e.to_string())?);
        }
    }

    let mut event_edges = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT e.from_event_id, e.to_event_id, e.edge_type
                 FROM nkg_event_edges e
                 JOIN nkg_events ev ON ev.event_id = e.from_event_id
                 WHERE ev.story_id = ?1
                 ORDER BY e.from_event_id, e.to_event_id",
            )
            .map_err(|e| format!("查询事件因果边失败：{e}"))?;
        let rows = stmt
            .query_map(params![story_id], |r| {
                Ok(NkgEventEdgeView {
                    from_event_id: r.get(0)?,
                    to_event_id: r.get(1)?,
                    edge_type: r.get(2)?,
                })
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            event_edges.push(r.map_err(|e| e.to_string())?);
        }
    }

    // 4. 角色认知记录
    let mut knowledge = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT knowledge_id, character_entity_id, fact_or_clue_id, epistemic_state,
                        believed_value, valid_from_day, valid_from_order, valid_to_day, valid_to_order, learned_in_shot_id
                 FROM nkg_character_knowledge WHERE story_id = ?1
                 ORDER BY valid_from_day ASC, valid_from_order ASC, rowid ASC",
            )
            .map_err(|e| format!("查询角色认知失败：{e}"))?;
        let rows = stmt
            .query_map(params![story_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, i32>(5)?,
                    r.get::<_, i32>(6)?,
                    r.get::<_, Option<i32>>(7)?,
                    r.get::<_, Option<i32>>(8)?,
                    r.get::<_, Option<String>>(9)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for r in rows {
            let (kid, ceid, clue, state, believed, fd, fo, td, to, shot) =
                r.map_err(|e| e.to_string())?;
            let to_key = td.zip(to);
            let active = match clock_key {
                Some(ck) => ck >= (fd, fo) && to_key.map(|end| ck < end).unwrap_or(true),
                None => to_key.is_none(),
            };
            knowledge.push(NkgKnowledgeView {
                knowledge_id: kid,
                character_name: name_map.get(&ceid).cloned().unwrap_or_else(|| ceid.clone()),
                character_entity_id: ceid,
                fact_or_clue_id: clue,
                epistemic_state: state,
                believed_value: believed,
                valid_from_day: fd,
                valid_from_order: fo,
                learned_in_shot_id: shot,
                active_at_clock: active,
            });
        }
    }

    // 5. 角色 × 线索防剧透真值矩阵（AS OF clock_key）
    let mut clues: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = conn
            .prepare("SELECT clue_id, description FROM clues WHERE story_id = ?1 ORDER BY clue_id")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![story_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?;
        for r in rows {
            clues.push(r.map_err(|e| e.to_string())?);
        }
    }

    let mut epistemic_matrix = Vec::new();
    for ch in entities.iter().filter(|e| e.entity_type == "character") {
        for (clue_id, clue_desc) in &clues {
            let latest = knowledge.iter().rev().find(|k| {
                k.character_entity_id == ch.entity_id
                    && k.fact_or_clue_id == *clue_id
                    && k.active_at_clock
            });
            epistemic_matrix.push(EpistemicCell {
                character_entity_id: ch.entity_id.clone(),
                character_name: ch.name.clone(),
                clue_id: clue_id.clone(),
                clue_description: clue_desc.clone(),
                epistemic_state: latest
                    .map(|k| k.epistemic_state.clone())
                    .unwrap_or_else(|| "unaware".to_owned()),
                learned_in_shot_id: latest.and_then(|k| k.learned_in_shot_id.clone()),
            });
        }
    }

    Ok(NkgSnapshot {
        story_id: story_id.to_owned(),
        as_of_clock,
        entities,
        relations,
        events,
        event_edges,
        character_knowledge: knowledge,
        epistemic_matrix,
    })
}

/// 新增或更新实体间时态关系（自动关闭同对实体同类型旧开放区间）。
#[allow(clippy::too_many_arguments)]
pub fn upsert_nkg_relation(
    conn: &Connection,
    story_id: &str,
    source_entity_id: &str,
    target_entity_id: &str,
    relation_type: &str,
    valid_from: &StoryClock,
    valid_to: Option<&StoryClock>,
    note: &str,
) -> Result<String, String> {
    if source_entity_id == target_entity_id {
        return Err("关系起止实体不能相同".to_owned());
    }
    let clean_type = relation_type.trim();
    if clean_type.is_empty() {
        return Err("关系类型不能为空".to_owned());
    }
    // 关闭同对实体先前开放的同类型关系区间
    conn.execute(
        "UPDATE nkg_relations SET valid_to_day = ?1, valid_to_order = ?2
         WHERE story_id = ?3 AND source_entity_id = ?4 AND target_entity_id = ?5
           AND relation_type = ?6 AND valid_to_day IS NULL
           AND (valid_from_day < ?1 OR (valid_from_day = ?1 AND valid_from_order < ?2))",
        params![
            valid_from.day_index,
            valid_from.order_index,
            story_id,
            source_entity_id,
            target_entity_id,
            clean_type,
        ],
    )
    .map_err(|e| format!("关闭旧时态关系失败：{e}"))?;

    let rid = new_prefixed_id("rel");
    let (td, to) = match valid_to {
        Some(c) => (Some(c.day_index), Some(c.order_index)),
        None => (None, None),
    };
    conn.execute(
        "INSERT INTO nkg_relations
         (relation_id, story_id, source_entity_id, target_entity_id, relation_type,
          valid_from_day, valid_from_order, valid_to_day, valid_to_order, caused_by_event_id, payload_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10)",
        params![
            rid,
            story_id,
            source_entity_id,
            target_entity_id,
            clean_type,
            valid_from.day_index,
            valid_from.order_index,
            td,
            to,
            json!({ "note": note.trim(), "updatedAt": now_ms() }).to_string(),
        ],
    )
    .map_err(|e| format!("写入时态关系失败：{e}"))?;
    Ok(rid)
}

/// 写入或修订某角色在特定时刻对某线索/事实的认知状态（`unaware | suspects | knows | believes_false`）。
pub fn upsert_character_knowledge(
    conn: &Connection,
    story_id: &str,
    character_entity_id: &str,
    fact_or_clue_id: &str,
    epistemic_state: &str,
    valid_from: &StoryClock,
    learned_in_shot_id: Option<&str>,
    believed_value: Option<&str>,
) -> Result<String, String> {
    let st = epistemic_state.trim();
    if !matches!(st, "unaware" | "suspects" | "knows" | "believes_false") {
        return Err(format!(
            "非法认知状态：{st}（仅支持 unaware / suspects / knows / believes_false）"
        ));
    }
    // 关闭该角色对该线索在当前时刻之前开放的认知记录
    conn.execute(
        "UPDATE nkg_character_knowledge SET valid_to_day = ?1, valid_to_order = ?2
         WHERE story_id = ?3 AND character_entity_id = ?4 AND fact_or_clue_id = ?5
           AND valid_to_day IS NULL
           AND (valid_from_day < ?1 OR (valid_from_day = ?1 AND valid_from_order <= ?2))",
        params![
            valid_from.day_index,
            valid_from.order_index,
            story_id,
            character_entity_id,
            fact_or_clue_id,
        ],
    )
    .map_err(|e| format!("更新旧认知区间失败：{e}"))?;

    let kid = new_prefixed_id("knw");
    conn.execute(
        "INSERT INTO nkg_character_knowledge
         (knowledge_id, story_id, character_entity_id, fact_or_clue_id, epistemic_state,
          believed_value, valid_from_day, valid_from_order, valid_to_day, valid_to_order, learned_in_shot_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, NULL, ?9)",
        params![
            kid,
            story_id,
            character_entity_id,
            fact_or_clue_id,
            st,
            believed_value,
            valid_from.day_index,
            valid_from.order_index,
            learned_in_shot_id,
        ],
    )
    .map_err(|e| format!("写入角色认知失败：{e}"))?;
    Ok(kid)
}

/// 添加事件因果边并执行环路检测（防止 A causes B causes A 破坏时间线因果图）。
pub fn add_event_causal_edge(
    conn: &Connection,
    from_event_id: &str,
    to_event_id: &str,
    edge_type: &str,
) -> Result<(), String> {
    if from_event_id == to_event_id {
        return Err("事件不能指向自身形成自环".to_owned());
    }
    let et = edge_type.trim();
    if !matches!(
        et,
        "causes" | "enables" | "blocks" | "reveals" | "contradicts"
    ) {
        return Err(format!("非法因果边类型：{et}"));
    }

    // BFS 环路检测：检查从 to_event_id 出发能否到达 from_event_id
    let mut queue = VecDeque::new();
    let mut visited = HashSet::new();
    queue.push_back(to_event_id.to_owned());
    visited.insert(to_event_id.to_owned());
    while let Some(curr) = queue.pop_front() {
        let mut stmt = conn
            .prepare("SELECT to_event_id FROM nkg_event_edges WHERE from_event_id = ?1")
            .map_err(|e| e.to_string())?;
        let nexts: Vec<String> = stmt
            .query_map(params![curr], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        for n in nexts {
            if n == from_event_id {
                return Err(format!(
                    "因果环路拦截：{from_event_id} → {to_event_id} 会导致事件图谱出现闭环"
                ));
            }
            if visited.insert(n.clone()) {
                queue.push_back(n);
            }
        }
    }

    // 确认两端事件均存在
    for eid in [from_event_id, to_event_id] {
        let ok: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM nkg_events WHERE event_id = ?1",
                params![eid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if ok.is_none() {
            return Err(format!("事件 {eid} 不存在"));
        }
    }

    conn.execute(
        "INSERT OR REPLACE INTO nkg_event_edges (from_event_id, to_event_id, edge_type) VALUES (?1, ?2, ?3)",
        params![from_event_id, to_event_id, et],
    )
    .map_err(|e| format!("写入事件因果边失败：{e}"))?;
    Ok(())
}
