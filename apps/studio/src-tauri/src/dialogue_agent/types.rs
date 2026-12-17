use super::*;

// ── 数据结构 ──────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectManifestDisk {
    #[serde(default)]
    pub schema_version: u32,
    pub project_id: String,
    pub name: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub updated_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScopedWorkSummary {
    pub work_key: String,
    pub id: String,
    pub project_id: Option<String>,
    pub medium: String,
    pub title: String,
    pub subtitle: String,
    pub target_page: String,
    pub updated_at: u64,
    pub version_token: String,
    pub reopenable: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueCitation {
    pub source_type: String,
    pub source_id: String,
    pub title: String,
    pub location: String,
    pub project_id: Option<String>,
    pub work_key: Option<String>,
    pub target_page: String,
    pub excerpt: String,
    /// 对象级定位（A）：章/修订稿/图层/镜头/分格。旧引用没有这些字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_label: Option<String>,
}

/// 作品内部的可定位对象：稳定 ID + 人话路径 + 版本基线。
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocatedObject {
    /// chapter | revision | layer | shot | clip | panel | version | character | track
    pub kind: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// 人能读的对象名，例如「第 2 章 零点异常日志」「修订稿「紧凑版」」
    pub label: String,
    /// 对象级版本/内容基线
    pub version: String,
    /// 供预览/回答使用的额外说明（场景、版本时间等）
    #[serde(default)]
    pub detail: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolExecutor {
    Write,
    Readonly,
    Handoff,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolSpecRaw {
    name: String,
    title: String,
    description: String,
    media_scope: String,
    read_only: bool,
    #[serde(default)]
    executor: Option<ToolExecutor>,
    cost_hint: String,
    cancellable: bool,
    requires_approval: bool,
    error_category: String,
    recoverable_behavior: String,
    input_schema: Value,
    output_schema: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", from = "ToolSpecRaw")]
pub struct ToolSpec {
    pub name: String,
    pub title: String,
    pub description: String,
    pub media_scope: String,
    pub read_only: bool,
    pub executor: ToolExecutor,
    pub cost_hint: String,
    pub cancellable: bool,
    pub requires_approval: bool,
    pub error_category: String,
    pub recoverable_behavior: String,
    pub input_schema: Value,
    pub output_schema: Value,
}

impl From<ToolSpecRaw> for ToolSpec {
    fn from(raw: ToolSpecRaw) -> Self {
        let executor = raw.executor.unwrap_or(if raw.read_only {
            ToolExecutor::Readonly
        } else {
            ToolExecutor::Write
        });
        Self {
            name: raw.name,
            title: raw.title,
            description: raw.description,
            media_scope: raw.media_scope,
            read_only: raw.read_only,
            executor,
            cost_hint: raw.cost_hint,
            cancellable: raw.cancellable,
            requires_approval: raw.requires_approval,
            error_category: raw.error_category,
            recoverable_behavior: raw.recoverable_behavior,
            input_schema: raw.input_schema,
            output_schema: raw.output_schema,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialoguePlanStep {
    pub step_id: String,
    pub title: String,
    pub tool_name: String,
    pub status: String, // pending | running | awaiting_approval | completed | failed | cancelled | skipped
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialoguePlan {
    pub intent: String,
    pub summary: String,
    pub context_refs: Vec<String>,
    pub estimated_impact: String,
    pub steps: Vec<DialoguePlanStep>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueToolCallRecord {
    pub call_id: String,
    pub tool_name: String,
    pub read_only: bool,
    pub args_digest: String,
    pub status: String, // completed | denied | failed | awaiting_approval
    pub duration_ms: u64,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueApprovalTicket {
    pub ticket_id: String,
    pub run_id: String,
    pub thread_id: String,
    pub tool_name: String,
    pub project_id: String,
    pub work_key: String,
    pub args_digest: String,
    pub args_payload: Value,
    pub target_summary: String,
    pub diff_preview: String,
    pub base_version: String,
    pub estimated_cost: String,
    pub expires_at: u64,
    pub created_at: u64,
    pub status: String, // pending | approved | denied | consumed | expired
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub consumed_at: Option<u64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueArtifactRef {
    pub work_key: String,
    #[serde(default)]
    pub project_id: Option<String>,
    pub medium: String,
    pub id: String,
    pub title: String,
    pub target_page: String,
    pub version_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    pub saved: bool,
    pub reopenable: bool,
    pub adopted: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueAuditEntry {
    pub timestamp: u64,
    pub action: String,
    pub allowed: bool,
    pub reason: String,
    pub project_id: Option<String>,
    pub work_key: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueRunTrace {
    pub model: String,
    /// 仅保存脱敏长度与 SHA-256 摘要，不复制原始敏感正文或完整 prompt。
    pub prompt_summary: String,
    pub total_tokens: u64,
    pub duration_ms: u64,
    pub approval_decision: Option<String>,
    pub artifact_ids: Vec<String>,
}

/// 多步骤创作任务的一步：结果写到 output，恢复时按 status 跳过已完成步骤。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueTaskStep {
    pub id: String,
    pub title: String,
    /// pending | running | completed | failed | skipped
    pub status: String,
    pub started_at: Option<u64>,
    pub finished_at: Option<u64>,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub output: Option<Value>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub attempts: u32,
}

/// 脚本 → 六镜任务的权威状态，挂在 run 记录上（不另建任务账本）。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueTask {
    pub task_id: String,
    pub kind: String,
    /// 目标镜头数；旧任务没有该字段时按 6 兼容。
    #[serde(default = "default_shot_count")]
    pub shot_count: u32,
    // ── 小说单章审校任务字段（其他任务类型保持空）──
    #[serde(default)]
    pub book_id: String,
    #[serde(default)]
    pub chapter_id: String,
    #[serde(default)]
    pub chapter_title: String,
    #[serde(default)]
    pub chapter_hash: String,
    #[serde(default)]
    pub canon_hash: String,
    #[serde(default)]
    pub check_only: bool,
    #[serde(default)]
    pub conflicts: Option<Value>,
    /// {before, after, changes:[{before,after,reason}], summary}
    #[serde(default)]
    pub revision: Option<Value>,
    #[serde(default)]
    pub novel_revision_id: Option<String>,
    pub project_id: String,
    pub work_key: String,
    pub source_title: String,
    pub source_script: String,
    /// 源脚本内容哈希（h-xxxxxxxxxxxx），审批与并发校验都用它，不用秒级时间戳。
    pub source_hash: String,
    /// running | awaiting_confirmation | needs_attention | cancelled | saving | saved | verified | failed
    pub status: String,
    pub steps: Vec<DialogueTaskStep>,
    #[serde(default)]
    pub shots: Option<Value>,
    #[serde(default)]
    pub continuity: Option<Value>,
    #[serde(default)]
    pub revision_rounds: u32,
    #[serde(default)]
    pub preview: Option<Value>,
    #[serde(default)]
    pub preview_hash: Option<String>,
    pub result_work_id: String,
    pub result_title: String,
    #[serde(default)]
    pub ticket_id: Option<String>,
    #[serde(default)]
    pub saved_version: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueRunRecord {
    pub run_id: String,
    pub thread_id: String,
    pub message_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot_id: Option<String>,
    /// Source run for a one-hop asynchronous Bot-to-Bot handoff.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff_parent_run_id: Option<String>,
    /// 0 for user-originated runs, 1 for a delegated Bot run. Higher values are rejected.
    #[serde(default, skip_serializing_if = "is_zero_handoff_depth")]
    pub handoff_depth: u32,
    pub project_id: Option<String>,
    pub work_key: Option<String>,
    pub idempotency_key: Option<String>,
    pub intent: String,
    pub status: String, // reply_only | task_created | running | awaiting_approval | failed | reconcile_pending | artifact_saved | artifact_verified | adopted | cancelled
    pub plan: Option<DialoguePlan>,
    pub tool_calls: Vec<DialogueToolCallRecord>,
    pub approval_ticket_id: Option<String>,
    pub external_job_id: Option<String>,
    pub harness_run_dir: Option<String>,
    pub checkpoints: Vec<String>,
    pub artifacts: Vec<DialogueArtifactRef>,
    pub audit_log: Vec<DialogueAuditEntry>,
    pub trace: DialogueRunTrace,
    pub next_actions: Vec<String>,
    pub error: Option<String>,
    /// 多步骤创作任务（脚本→六镜）；普通单步请求为 None。
    #[serde(default)]
    pub task: Option<DialogueTask>,
    pub created_at: u64,
    pub updated_at: u64,
}

pub(super) fn is_zero_handoff_depth(value: &u32) -> bool {
    *value == 0
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DialogueRunStore {
    pub(super) runs: Vec<DialogueRunRecord>,
    pub(super) tickets: Vec<DialogueApprovalTicket>,
}

pub(super) fn runs_path(root: &Path) -> PathBuf {
    saios_dir(root).join("dialogue_runs.json")
}

/// 请求接收台账：在追加用户消息的同一个请求里记账。
///
/// 只靠 runs 里「跑完才写」的记录挡不住「服务端已接收、回执丢失」——那段时间里
/// runs 还没有这条运行，重试就会追加第二条用户消息。台账独立于运行结果，
/// 记录「这个请求 ID 已经被接收」，失败时删除，成功或进行中保留。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DialogueIdemEntry {
    pub(super) thread_id: String,
    pub(super) key: String,
    pub(super) run_id: String,
    pub(super) created_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DialogueIdemLedger {
    #[serde(default)]
    pub(super) entries: Vec<DialogueIdemEntry>,
}

pub(super) fn idem_ledger_path(root: &Path) -> PathBuf {
    saios_dir(root).join("dialogue_idempotency.json")
}

/// 台账保留 7 天：足够覆盖「回执丢失后隔天重试」，又不会无限增长。
pub(super) const IDEM_RETENTION_SECS: u64 = 7 * 24 * 3600;

pub(super) fn idem_lookup(root: &Path, thread_id: &str, key: &str) -> Option<DialogueIdemEntry> {
    let ledger: DialogueIdemLedger = read_json_or(&idem_ledger_path(root));
    let now = now_secs();
    ledger.entries.into_iter().find(|e| {
        e.thread_id == thread_id
            && e.key == key
            && now.saturating_sub(e.created_at) < IDEM_RETENTION_SECS
    })
}

pub(super) fn idem_record(
    root: &Path,
    thread_id: &str,
    key: &str,
    run_id: &str,
) -> Result<(), String> {
    let path = idem_ledger_path(root);
    let mut ledger: DialogueIdemLedger = read_json_or(&path);
    let now = now_secs();
    ledger
        .entries
        .retain(|e| now.saturating_sub(e.created_at) < IDEM_RETENTION_SECS);
    ledger.entries.push(DialogueIdemEntry {
        thread_id: thread_id.to_owned(),
        key: key.to_owned(),
        run_id: run_id.to_owned(),
        created_at: now,
    });
    write_json_atomic(&path, &ledger)
}

/// 这次请求最终失败（模型/上游/写入失败）→ 撤销台账，允许用户用同一段原文重试。
pub(super) fn idem_clear(root: &Path, thread_id: &str, key: &str) {
    let path = idem_ledger_path(root);
    let mut ledger: DialogueIdemLedger = read_json_or(&path);
    let before = ledger.entries.len();
    ledger
        .entries
        .retain(|e| !(e.thread_id == thread_id && e.key == key));
    if ledger.entries.len() != before {
        let _ = write_json_atomic(&path, &ledger);
    }
}

/// 截一段可安全写进日志/审计的文本预览（去换行、限量）。
pub(super) fn preview(text: &str, max_chars: usize) -> String {
    let flat = text.replace('\n', " ").replace('\r', " ");
    let clipped: String = flat.chars().take(max_chars).collect();
    clipped
}

/// 内容短哈希：同一秒内的不同编辑也会得到不同值，用于审批基线与预览绑定。
pub(super) fn short_content_hash(parts: &[&str]) -> String {
    let mut acc = String::new();
    for part in parts {
        acc.push_str(part);
        acc.push('\u{1f}');
    }
    format!("h-{}", &sha256_hex(&acc)[..12])
}

pub(super) fn video_project_version(rec: &VideoProjectRecord) -> String {
    let shots = serde_json::to_string(&rec.shots).unwrap_or_default();
    let clips = rec.clips.len().to_string();
    short_content_hash(&[&rec.title, &rec.script_text, &shots, &clips])
}

pub(super) fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub(super) fn canonical_digest(val: &Value) -> String {
    let serialized = serde_json::to_string(val).unwrap_or_default();
    sha256_hex(&serialized)[..16].to_owned()
}

pub(super) fn sanitize_untrusted_text(raw: &str, max_chars: usize) -> String {
    let clipped: String = raw.chars().take(max_chars).collect();
    clipped
        .replace("<system>", "[system]")
        .replace("</system>", "[/system]")
        .replace("<untrusted_project_context>", "[context]")
        .replace("</untrusted_project_context>", "[/context]")
}
