//! 云章 Story-to-Video OS 领域核心数据结构（严格对齐 P0 四份冻结规格）。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 故事内逻辑时钟：所有时间约束查询按 `(day_index, order_index)` 排序比较，
/// 严禁按 `display_time` 字符串字典序比较。
#[derive(Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryClock {
    pub day_index: i32,
    pub order_index: i32,
    #[serde(default)]
    pub phase: String,
    #[serde(default)]
    pub display_time: String,
}

impl StoryClock {
    pub fn new(day_index: i32, phase: impl Into<String>, order_index: i32) -> Self {
        let phase = phase.into();
        let display_time = format!("DAY_{:03}_{}", day_index.max(0), phase.to_ascii_uppercase());
        Self {
            day_index,
            order_index,
            phase,
            display_time,
        }
    }

    pub fn key(&self) -> (i32, i32) {
        (self.day_index, self.order_index)
    }

    pub fn is_within(&self, from: (i32, i32), to: Option<(i32, i32)>) -> bool {
        let k = self.key();
        if k < from {
            return false;
        }
        match to {
            Some(end) => k < end,
            None => true,
        }
    }
}

// ── 生命周期、评审结论与修复动作枚举 ───────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShotLifecycleState {
    Draft,
    Planned,
    Generated,
    Observed,
    Reviewed,
    Committed,
    Stale,
}

impl ShotLifecycleState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Planned => "planned",
            Self::Generated => "generated",
            Self::Observed => "observed",
            Self::Reviewed => "reviewed",
            Self::Committed => "committed",
            Self::Stale => "stale",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "draft" => Some(Self::Draft),
            "planned" => Some(Self::Planned),
            "generated" => Some(Self::Generated),
            "observed" => Some(Self::Observed),
            "reviewed" => Some(Self::Reviewed),
            "committed" => Some(Self::Committed),
            "stale" => Some(Self::Stale),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TakeLifecycleState {
    Generated,
    Observed,
    Reviewed,
    Committed,
    Rejected,
    Superseded,
    Failed,
    ReconcilePending,
}

impl TakeLifecycleState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Generated => "generated",
            Self::Observed => "observed",
            Self::Reviewed => "reviewed",
            Self::Committed => "committed",
            Self::Rejected => "rejected",
            Self::Superseded => "superseded",
            Self::Failed => "failed",
            Self::ReconcilePending => "reconcile_pending",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "generated" => Some(Self::Generated),
            "observed" => Some(Self::Observed),
            "reviewed" => Some(Self::Reviewed),
            "committed" => Some(Self::Committed),
            "rejected" => Some(Self::Rejected),
            "superseded" => Some(Self::Superseded),
            "failed" => Some(Self::Failed),
            "reconcile_pending" => Some(Self::ReconcilePending),
            _ => None,
        }
    }

    /// 严格校验四态推进，禁止越级（例如 generated 直接跳 committed）。
    pub fn can_transition_to(self, next: Self) -> bool {
        use TakeLifecycleState::*;
        matches!(
            (self, next),
            (ReconcilePending, Generated | Failed)
                | (Generated, Observed | Failed | Superseded)
                | (Observed, Reviewed | Rejected | Failed | Superseded)
                | (Reviewed, Committed | Rejected | Superseded)
                | (Committed, Superseded)
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum JevStage {
    StoryBibleAudit,
    ScriptBeatAudit,
    ShotAssetRouting,
    PromptCompileAudit,
    KeyframeReview,
    VideoTakeReview,
    CommitGate,
}

impl JevStage {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::StoryBibleAudit => "STORY_BIBLE_AUDIT",
            Self::ScriptBeatAudit => "SCRIPT_BEAT_AUDIT",
            Self::ShotAssetRouting => "SHOT_ASSET_ROUTING",
            Self::PromptCompileAudit => "PROMPT_COMPILE_AUDIT",
            Self::KeyframeReview => "KEYFRAME_REVIEW",
            Self::VideoTakeReview => "VIDEO_TAKE_REVIEW",
            Self::CommitGate => "COMMIT_GATE",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum JevVerdict {
    Pass,
    PassWithWarnings,
    RepairRequired,
    HumanReviewRequired,
    Blocked,
}

impl JevVerdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pass => "PASS",
            Self::PassWithWarnings => "PASS_WITH_WARNINGS",
            Self::RepairRequired => "REPAIR_REQUIRED",
            Self::HumanReviewRequired => "HUMAN_REVIEW_REQUIRED",
            Self::Blocked => "BLOCKED",
        }
    }

    pub fn allows_review_pass(self) -> bool {
        matches!(self, Self::Pass | Self::PassWithWarnings)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JevDomain {
    Narrative,
    Visual,
    Cinematic,
    Production,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FindingSeverity {
    Blocker,
    Warn,
    Info,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RepairAction {
    PatchStoryOrBeat,
    RebindReferencePack,
    RecompileVisualPrompt,
    RegenKeyframe,
    RecompileMotionPrompt,
    RegenVideoTake,
    SwitchProviderOrSeed,
    HumanEscalation,
}

// ── Story & StoryBible (STORY_SCHEMA.md) ────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AdaptationPolicy {
    pub genre: String,
    pub visual_style_summary: String,
    pub aspect_ratio: String,
    pub target_episode_count: u32,
    pub target_episode_duration_sec: u32,
    pub adaptation_freedom: String,
    pub language: String,
    /// 默认严格串行提交（Shot N 提交前要求 N-1 已 committed）
    pub strict_serial_commit: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoryBible {
    pub story_overview: Value,
    pub main_plot: Value,
    pub subplots: Vec<Value>,
    pub character_bible: Vec<Value>,
    pub faction_bible: Vec<Value>,
    pub world_rules: Vec<Value>,
    pub timeline_anchors: Vec<Value>,
    pub relationships: Vec<Value>,
    pub clue_registry: Vec<ClueSpec>,
    pub twist_registry: Vec<TwistSpec>,
    pub ending_spec: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ClueSpec {
    pub clue_id: String,
    pub entity_id: Option<String>,
    pub description: String,
    pub planted_in: Option<String>,
    pub payoff_in: Option<String>,
    pub status: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TwistSpec {
    pub twist_id: String,
    pub summary: String,
    pub required_clue_ids: Vec<String>,
    pub forbidden_early_reveal_before: Option<StoryClock>,
    pub reveal_shot_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryRecord {
    pub story_id: String,
    pub project_id: String,
    pub title: String,
    pub source_novel_work_key: Option<String>,
    pub adaptation_policy: AdaptationPolicy,
    pub bible_version: i64,
    pub bible: StoryBible,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
}

// ── StoryFilm DSL & Compiled Prompts ────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StateAssertion {
    pub entity_id: String,
    pub predicate: String,
    pub value: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StateDelta {
    pub entity_id: String,
    pub predicate: String,
    pub from_value: Option<String>,
    pub to_value: String,
    /// 可选关联的线索 ID（用于自动驱动 clues 表状态与角色认知）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clue_id: Option<String>,
    /// 若本变更涉及资产故事时刻状态，显式标出对应 asset_id
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DslCastItem {
    pub asset_id: String,
    pub entity_id: Option<String>,
    pub state_version_id: Option<String>,
    pub screen_position: String,
    pub action: String,
    pub performance: String,
    pub emotion: String,
    pub eyeline: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DslLocationRef {
    pub asset_id: String,
    pub state_version_id: Option<String>,
    pub view_angle: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DslPropRef {
    pub asset_id: String,
    pub entity_id: Option<String>,
    pub state_version_id: Option<String>,
    pub prominence: String,
    pub interaction: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DslCameraSpec {
    pub framing: String,
    pub angle: String,
    pub lens_mm: Option<u32>,
    pub composition: String,
    pub motion: String,
    pub motion_speed: String,
    pub continuity_axis: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DslLightingSpec {
    pub key_light: String,
    pub fill_and_rim: String,
    pub atmosphere: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DslDialogueLine {
    pub speaker_asset_id: String,
    pub speaker_entity_id: Option<String>,
    pub text: String,
    pub emotion: String,
    pub start_offset_sec: f64,
    /// 本句台词提及或揭示的线索 ID（供 L1 JEV 做角色认知防剧透检查）
    #[serde(default)]
    pub referenced_clue_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DslAudioSpec {
    pub dialogue: Vec<DslDialogueLine>,
    pub sfx: Vec<String>,
    pub ambience: String,
    pub music_cue: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DslTransitionSpec {
    pub r#type: String,
    pub next_shot_continuity_hint: String,
    /// 声明本镜强依赖上一镜尾帧接戏（影响 ReferencePack 槽位与 STALE 扩散）
    #[serde(default)]
    pub inherits_prev_tail_frame: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoryFilmDsl {
    pub dsl_version: u32,
    pub cast: Vec<DslCastItem>,
    pub location: DslLocationRef,
    pub props: Vec<DslPropRef>,
    pub camera: DslCameraSpec,
    pub lighting: DslLightingSpec,
    pub audio: DslAudioSpec,
    pub start_state_assertions: Vec<StateAssertion>,
    pub end_state_deltas: Vec<StateDelta>,
    pub transition_out: DslTransitionSpec,
    /// 供用户手动钉住已满意镜头，资产变更时不自动覆写而记为 stale_pinned 提示
    #[serde(default)]
    pub pin_locked: bool,
    /// 关键转折镜标记（自动升级 L3 视觉核验）
    #[serde(default)]
    pub is_key_turning_shot: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PromptPair {
    pub positive: String,
    pub negative: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioPromptSpec {
    pub voiceover_or_dialogue: String,
    pub sfx_directive: String,
    pub music_directive: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CompiledShotPrompts {
    pub compiler_version: String,
    pub input_hash: String,
    pub visual_prompt: PromptPair,
    pub motion_prompt: PromptPair,
    pub audio_prompt: AudioPromptSpec,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotRecord {
    pub shot_id: String,
    pub story_id: String,
    pub episode_id: String,
    pub scene_id: String,
    pub beat_id: String,
    pub episode_shot_order: i32,
    pub story_clock: StoryClock,
    pub shot_purpose: String,
    pub duration_sec: f64,
    pub film_dsl: StoryFilmDsl,
    pub reference_pack_id: Option<String>,
    pub compiled_prompts: Option<CompiledShotPrompts>,
    pub lifecycle_state: ShotLifecycleState,
    pub active_take_id: Option<String>,
    pub stale_reason: Option<String>,
    pub version: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MediaObservation {
    pub magic_valid: bool,
    pub media_kind: String, // "image" | "video"
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub duration_sec: Option<f64>,
    pub fps: Option<f64>,
    pub has_audio: bool,
    /// 视频首/中/尾帧实测帧差均值（< 0.025 视为静止/极弱动作风险）
    pub mean_frame_l1_delta: Option<f64>,
    pub first_frame_cas_sha256: Option<String>,
    pub middle_frame_cas_sha256: Option<String>,
    pub last_frame_cas_sha256: Option<String>,
    pub visual_summary: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TakeRecord {
    pub take_id: String,
    pub shot_id: String,
    pub take_no: i32,
    pub stage: String, // "keyframe" | "video" | "audio_mux"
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
    pub lifecycle_state: TakeLifecycleState,
    pub observation: Option<MediaObservation>,
    pub jev_report_id: Option<String>,
    pub error_message: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

// ── Asset, ReferencePack & Provider Capabilities (ASSET_SCHEMA.md) ──────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssetCanonicalSpec {
    pub identity_lock_prompt: String,
    pub immutable_traits: Vec<String>,
    pub forbidden_drift: Vec<String>,
    /// 角色性别标记（male | female | unknown，可选，用于音色与视觉一致性约束）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gender: Option<String>,
    /// 角色默认配音音色 ID（如硅基流动 CosyVoice2 预设：alex/benjamin/charles/david/anna/bella/claire/diana）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRecord {
    pub asset_id: String,
    pub story_id: Option<String>,
    pub project_id: String,
    pub entity_id: Option<String>,
    pub asset_family: String, // character | location | prop | faction | style | audio
    pub scope: String,        // story | project | library
    pub name: String,
    pub aliases: Vec<String>,
    pub canonical_spec: AssetCanonicalSpec,
    pub active_version_id: Option<String>,
    pub lock_status: String, // draft | locked
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssetVisualSlot {
    pub slot: String,
    pub cas_sha256: String,
    pub width: u32,
    pub height: u32,
    pub generator_model: String,
    pub prompt_snapshot: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetVersionRecord {
    pub version_id: String,
    pub asset_id: String,
    pub version_no: i32,
    pub parent_version_id: Option<String>,
    pub approval_status: String, // candidate | approved | archived
    pub visual_slots: Vec<AssetVisualSlot>,
    pub spec_delta_note: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetStoryStateRecord {
    pub state_id: String,
    pub asset_id: String,
    pub story_id: String,
    pub base_version_id: String,
    pub valid_from_clock: StoryClock,
    pub valid_to_clock: Option<StoryClock>,
    pub caused_by_shot_id: Option<String>,
    pub caused_by_event_id: Option<String>,
    pub state_payload: Value,
    pub state_visual_override_cas_sha256: Option<String>,
    pub commit_status: String, // planned | committed | rolled_back
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferencePackItem {
    pub slot_index: usize,
    pub role: String,
    pub asset_id: String,
    pub asset_version_id: String,
    pub state_id: Option<String>,
    pub cas_sha256: String,
    pub weight: f64,
    pub prompt_alias: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DegradedReferenceSlot {
    pub role: String,
    pub asset_id: Option<String>,
    pub reason: String,
    pub fallback: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferencePackRecord {
    pub pack_id: String,
    pub shot_id: String,
    pub stage: String, // "keyframe" | "video"
    pub target_provider_id: String,
    pub target_model_id: String,
    pub max_slots_budget: usize,
    pub pack_hash: String,
    pub items: Vec<ReferencePackItem>,
    pub degraded_slots: Vec<DegradedReferenceSlot>,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoProviderCapabilities {
    pub protocol: String,
    pub display_name: String,
    pub medium: String, // "image" | "video"
    pub supports_t2v: bool,
    pub supports_first_frame: bool,
    pub supports_last_frame: bool,
    pub max_reference_images: usize,
    pub supports_native_audio: bool,
    pub supported_durations_sec: Vec<u32>,
    pub supported_ratios: Vec<String>,
    pub supports_cancel: bool,
    pub download_url_ttl_hint_sec: Option<u64>,
}

// ── JEV Report & Targeted Repair (JEV_PROTOCOL.md) ──────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JevFinding {
    pub finding_id: String,
    pub domain: JevDomain,
    pub severity: FindingSeverity,
    pub code: String,
    pub summary: String,
    pub evidence: Vec<Value>,
    pub root_cause_layer: String,
    pub suggested_repair_action: Option<RepairAction>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairPlan {
    pub action: RepairAction,
    pub target_entity_id: String,
    pub preserve_keyframe: bool,
    pub patch_hints: Vec<String>,
    pub max_auto_retries: u32,
    pub requires_human_approval: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JevReport {
    pub report_id: String,
    pub story_id: String,
    pub episode_id: Option<String>,
    pub shot_id: Option<String>,
    pub take_id: Option<String>,
    pub stage: JevStage,
    pub verdict: JevVerdict,
    pub overall_score: f64,
    pub domain_scores: BTreeMap<String, f64>,
    pub tier_trace: Value,
    pub findings: Vec<JevFinding>,
    pub repair_plan: Option<RepairPlan>,
    pub created_at: i64,
}

// ── Domain Events & Outbox (HOOK_EVENT_SPEC.md) ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainEventRecord {
    pub seq_no: i64,
    pub event_id: String,
    pub story_id: String,
    pub event_type: String,
    pub aggregate_kind: String,
    pub aggregate_id: String,
    pub causation_id: Option<String>,
    pub correlation_id: Option<String>,
    pub idempotency_key: String,
    pub payload: Value,
    pub occurred_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxDispatchSummary {
    pub events_processed: usize,
    pub hooks_executed: usize,
    pub hooks_skipped_idempotent: usize,
    pub dead_lettered: usize,
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

pub fn new_prefixed_id(prefix: &str) -> String {
    format!("{prefix}_{}", uuid::Uuid::new_v4().simple())
}
