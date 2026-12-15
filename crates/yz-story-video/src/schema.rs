//! SQLite WAL 持久化底座与 28 张权威业务表迁移（严格对应 4 份 P0 冻结规格）。

use std::path::{Path, PathBuf};

use rusqlite::Connection;

pub const CURRENT_SCHEMA_VERSION: i64 = 1;

/// 全部 28 张业务表 + 14 个索引（与 `docs/story-video-os/*.md` 保持逐表一致）。
pub const SCHEMA_V1_DDL: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

-- ── 1. STORY & NKG 域（15 张表） ──────────────────────────────────────────

CREATE TABLE IF NOT EXISTS stories (
  story_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_novel_work_key TEXT,
  adaptation_policy_json TEXT NOT NULL,
  bible_version INTEGER NOT NULL DEFAULT 1,
  bible_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS story_bible_revisions (
  revision_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  bible_version INTEGER NOT NULL,
  bible_json TEXT NOT NULL,
  change_summary TEXT NOT NULL,
  author_confirmed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(story_id, bible_version)
);

CREATE TABLE IF NOT EXISTS episodes (
  episode_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_no INTEGER NOT NULL,
  title TEXT NOT NULL,
  synopsis TEXT NOT NULL,
  target_duration_sec INTEGER NOT NULL,
  hook_ending TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(story_id, episode_no)
);

CREATE TABLE IF NOT EXISTS sequences (
  sequence_id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL REFERENCES episodes(episode_id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  title TEXT NOT NULL,
  dramatic_arc TEXT NOT NULL,
  pacing_target TEXT NOT NULL DEFAULT 'medium'
);

CREATE TABLE IF NOT EXISTS scenes (
  scene_id TEXT PRIMARY KEY,
  sequence_id TEXT NOT NULL REFERENCES sequences(sequence_id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES episodes(episode_id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  title TEXT NOT NULL,
  location_asset_id TEXT,
  day_index INTEGER NOT NULL DEFAULT 1,
  clock_order INTEGER NOT NULL DEFAULT 0,
  display_time TEXT NOT NULL,
  scene_meta_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS script_paragraphs (
  paragraph_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(scene_id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS beats (
  beat_id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(scene_id) ON DELETE CASCADE,
  paragraph_id TEXT REFERENCES script_paragraphs(paragraph_id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL,
  beat_type TEXT NOT NULL,
  dramatic_purpose TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shots (
  shot_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES episodes(episode_id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL REFERENCES scenes(scene_id) ON DELETE CASCADE,
  beat_id TEXT NOT NULL REFERENCES beats(beat_id) ON DELETE CASCADE,
  episode_shot_order INTEGER NOT NULL,
  day_index INTEGER NOT NULL DEFAULT 1,
  clock_order INTEGER NOT NULL DEFAULT 0,
  display_time TEXT NOT NULL,
  shot_purpose TEXT NOT NULL,
  duration_sec REAL NOT NULL,
  film_dsl_json TEXT NOT NULL,
  reference_pack_id TEXT,
  compiled_prompts_json TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'draft',
  active_take_id TEXT,
  stale_reason TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(episode_id, episode_shot_order)
);

CREATE TABLE IF NOT EXISTS takes (
  take_id TEXT PRIMARY KEY,
  shot_id TEXT NOT NULL REFERENCES shots(shot_id) ON DELETE CASCADE,
  take_no INTEGER NOT NULL,
  stage TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  protocol TEXT NOT NULL,
  model_id TEXT NOT NULL,
  provider_params_json TEXT NOT NULL,
  upstream_job_id TEXT,
  idempotency_key TEXT NOT NULL,
  keyframe_cas_sha256 TEXT,
  video_cas_sha256 TEXT,
  end_frame_cas_sha256 TEXT,
  audio_cas_sha256 TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'generated',
  observation_json TEXT,
  jev_report_id TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(shot_id, stage, take_no)
);

CREATE TABLE IF NOT EXISTS clues (
  clue_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  entity_id TEXT,
  description TEXT NOT NULL,
  planted_shot_id TEXT,
  payoff_shot_id TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  metadata_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nkg_entities (
  entity_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  name TEXT NOT NULL,
  asset_id TEXT,
  canonical_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nkg_relations (
  relation_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  source_entity_id TEXT NOT NULL REFERENCES nkg_entities(entity_id) ON DELETE CASCADE,
  target_entity_id TEXT NOT NULL REFERENCES nkg_entities(entity_id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  valid_from_day INTEGER NOT NULL,
  valid_from_order INTEGER NOT NULL,
  valid_to_day INTEGER,
  valid_to_order INTEGER,
  caused_by_event_id TEXT,
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nkg_events (
  event_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL,
  scene_id TEXT,
  shot_id TEXT,
  day_index INTEGER NOT NULL,
  clock_order INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  commit_status TEXT NOT NULL DEFAULT 'planned',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nkg_event_edges (
  from_event_id TEXT NOT NULL REFERENCES nkg_events(event_id) ON DELETE CASCADE,
  to_event_id TEXT NOT NULL REFERENCES nkg_events(event_id) ON DELETE CASCADE,
  edge_type TEXT NOT NULL,
  PRIMARY KEY (from_event_id, to_event_id, edge_type)
);

CREATE TABLE IF NOT EXISTS nkg_character_knowledge (
  knowledge_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  character_entity_id TEXT NOT NULL REFERENCES nkg_entities(entity_id) ON DELETE CASCADE,
  fact_or_clue_id TEXT NOT NULL,
  epistemic_state TEXT NOT NULL,
  believed_value TEXT,
  valid_from_day INTEGER NOT NULL,
  valid_from_order INTEGER NOT NULL,
  valid_to_day INTEGER,
  valid_to_order INTEGER,
  learned_in_shot_id TEXT
);

-- ── 2. ASSET / REFERENCE PACK / DEPENDENCY 域（6 张表） ───────────────────

CREATE TABLE IF NOT EXISTS assets (
  asset_id TEXT PRIMARY KEY,
  story_id TEXT REFERENCES stories(story_id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  entity_id TEXT,
  asset_family TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'story',
  name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  canonical_spec_json TEXT NOT NULL,
  active_version_id TEXT,
  lock_status TEXT NOT NULL DEFAULT 'draft',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_versions (
  version_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(asset_id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  parent_version_id TEXT,
  approval_status TEXT NOT NULL DEFAULT 'candidate',
  visual_slots_json TEXT NOT NULL,
  spec_delta_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(asset_id, version_no)
);

CREATE TABLE IF NOT EXISTS asset_story_states (
  state_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL REFERENCES assets(asset_id) ON DELETE CASCADE,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  base_version_id TEXT NOT NULL REFERENCES asset_versions(version_id),
  valid_from_day INTEGER NOT NULL,
  valid_from_order INTEGER NOT NULL,
  valid_to_day INTEGER,
  valid_to_order INTEGER,
  caused_by_shot_id TEXT,
  caused_by_event_id TEXT,
  state_payload_json TEXT NOT NULL,
  state_visual_override_cas_sha256 TEXT,
  commit_status TEXT NOT NULL DEFAULT 'planned',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reference_packs (
  pack_id TEXT PRIMARY KEY,
  shot_id TEXT NOT NULL REFERENCES shots(shot_id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  target_provider_id TEXT NOT NULL,
  target_model_id TEXT NOT NULL,
  max_slots_budget INTEGER NOT NULL,
  pack_hash TEXT NOT NULL,
  items_json TEXT NOT NULL,
  degraded_slots_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_dependencies (
  dependency_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  upstream_kind TEXT NOT NULL,
  upstream_id TEXT NOT NULL,
  downstream_kind TEXT NOT NULL,
  downstream_id TEXT NOT NULL,
  dependency_type TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(upstream_kind, upstream_id, downstream_kind, downstream_id, dependency_type)
);

CREATE TABLE IF NOT EXISTS asset_cas_refs (
  owner_kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  cas_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_kind, owner_id, cas_sha256)
);

-- ── 3. JEV 与生产经验记忆域（2 张表） ──────────────────────────────────────

CREATE TABLE IF NOT EXISTS jev_reports (
  report_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_id TEXT,
  shot_id TEXT,
  take_id TEXT,
  stage TEXT NOT NULL,
  verdict TEXT NOT NULL,
  overall_score REAL NOT NULL,
  domain_scores_json TEXT NOT NULL,
  tier_trace_json TEXT NOT NULL,
  findings_json TEXT NOT NULL,
  repair_plan_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS production_experiences (
  experience_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'story',
  story_id TEXT,
  provider_protocol TEXT NOT NULL,
  model_id TEXT NOT NULL,
  category TEXT NOT NULL,
  pattern_summary TEXT NOT NULL,
  recommended_rule_json TEXT NOT NULL,
  source_report_id TEXT REFERENCES jev_reports(report_id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'candidate',
  author_confirmed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ── 4. DOMAIN EVENTS / OUTBOX / HOOKS / RUNS 域（5 张表） ──────────────────

CREATE TABLE IF NOT EXISTS domain_events (
  seq_no INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  story_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  aggregate_kind TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  causation_id TEXT,
  correlation_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  occurred_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event_outbox (
  outbox_id TEXT PRIMARY KEY,
  seq_no INTEGER NOT NULL UNIQUE REFERENCES domain_events(seq_no) ON DELETE CASCADE,
  event_id TEXT NOT NULL UNIQUE REFERENCES domain_events(event_id) ON DELETE CASCADE,
  story_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL,
  locked_until INTEGER,
  last_error TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hook_executions (
  event_id TEXT NOT NULL REFERENCES domain_events(event_id) ON DELETE CASCADE,
  hook_name TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  result_json TEXT,
  error_message TEXT,
  executed_at INTEGER NOT NULL,
  PRIMARY KEY (event_id, hook_name)
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  run_id TEXT PRIMARY KEY,
  story_id TEXT NOT NULL REFERENCES stories(story_id) ON DELETE CASCADE,
  episode_id TEXT,
  harness_run_id TEXT,
  goal_summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  checkpoint_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS paid_call_idempotency (
  scoped_key TEXT PRIMARY KEY,
  story_id TEXT NOT NULL,
  shot_id TEXT,
  stage TEXT NOT NULL,
  status TEXT NOT NULL,
  pid INTEGER NOT NULL,
  upstream_job_id TEXT,
  take_id TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ── 14 个核心查询索引 ──────────────────────────────────────────────────────

CREATE INDEX IF NOT EXISTS idx_shots_episode_order ON shots(episode_id, episode_shot_order);
CREATE INDEX IF NOT EXISTS idx_takes_shot_stage ON takes(shot_id, stage, take_no);
CREATE INDEX IF NOT EXISTS idx_nkg_rel_time ON nkg_relations(story_id, source_entity_id, valid_from_day, valid_from_order);
CREATE INDEX IF NOT EXISTS idx_nkg_know_time ON nkg_character_knowledge(story_id, character_entity_id, valid_from_day, valid_from_order);
CREATE INDEX IF NOT EXISTS idx_assets_story_family ON assets(story_id, asset_family);
CREATE INDEX IF NOT EXISTS idx_asset_states_time ON asset_story_states(asset_id, valid_from_day, valid_from_order, commit_status);
CREATE INDEX IF NOT EXISTS idx_asset_deps_upstream ON asset_dependencies(upstream_kind, upstream_id);
CREATE INDEX IF NOT EXISTS idx_asset_deps_downstream ON asset_dependencies(downstream_kind, downstream_id);
CREATE INDEX IF NOT EXISTS idx_jev_reports_shot_stage ON jev_reports(shot_id, stage, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jev_reports_take ON jev_reports(take_id);
CREATE INDEX IF NOT EXISTS idx_prod_exp_lookup ON production_experiences(provider_protocol, model_id, status);
CREATE INDEX IF NOT EXISTS idx_outbox_poll ON event_outbox(status, available_at, seq_no);
CREATE INDEX IF NOT EXISTS idx_events_story_seq ON domain_events(story_id, seq_no);
CREATE INDEX IF NOT EXISTS idx_runs_story_status ON workflow_runs(story_id, status);
"#;

pub struct StoryVideoDb {
    conn: Connection,
    db_path: Option<PathBuf>,
}

impl StoryVideoDb {
    /// 打开 `<data_root>/saios/story_video.sqlite` 并确保全部 28 张业务表就绪。
    pub fn open_under_data_root(data_root: &Path) -> Result<Self, String> {
        let dir = data_root.join("saios");
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建 story_video 目录失败：{e}"))?;
        Self::open_file(dir.join("story_video.sqlite"))
    }

    pub fn open_file(path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建数据库目录失败：{e}"))?;
        }
        let conn = Connection::open(&path)
            .map_err(|e| format!("打开 story_video.sqlite 失败：{e}"))?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| format!("设置 SQLite busy_timeout 失败：{e}"))?;
        let mut db = Self {
            conn,
            db_path: Some(path),
        };
        db.migrate()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn =
            Connection::open_in_memory().map_err(|e| format!("创建内存 SQLite 失败：{e}"))?;
        let mut db = Self {
            conn,
            db_path: None,
        };
        db.migrate()?;
        Ok(db)
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn conn_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }

    pub fn path(&self) -> Option<&Path> {
        self.db_path.as_deref()
    }

    fn migrate(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch(SCHEMA_V1_DDL)
            .map_err(|e| format!("初始化 story_video.sqlite 表结构失败：{e}"))?;
        self.conn
            .execute(
                "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                rusqlite::params![CURRENT_SCHEMA_VERSION, crate::models::now_ms()],
            )
            .map_err(|e| format!("记录 schema_migrations 失败：{e}"))?;
        Ok(())
    }

    /// 列出所有业务表名（不含 `sqlite_*` 与 `schema_migrations`），供健康检查与自检使用。
    pub fn list_business_tables(&self) -> Result<Vec<String>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT name FROM sqlite_master
                 WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'
                 ORDER BY name",
            )
            .map_err(|e| format!("查询业务表失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| format!("读取业务表名失败：{e}"))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }
}
