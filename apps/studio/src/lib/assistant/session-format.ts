/**
 * 会话快照的纯格式层（不碰 Tauri）：用于「应用重启后恢复任务上下文」。
 *
 * 只持久化**可安全恢复**的东西：计划、已完成的步骤结果、候选选择、当前步骤。
 * 恢复时不会自动重跑任何生成任务——执行中的任务一律降级为 recoverable，
 * 由用户去任务页对账（防止重复计费）。
 */
import type { Plan } from "./types";
import type { SelectionState, StepResult } from "./session";

export const SESSION_SNAPSHOT_VERSION = 1;

export interface SessionSnapshot {
  version: number;
  savedAt: number;
  sessionId: string;
  phase: string;
  plan: Plan | null;
  currentStep: number;
  results: StepResult[];
  artifacts?: Array<{ stepId: string; paths: string[]; detail?: string }>;
  selection: SelectionState | null;
  conflict?: { stepId: string; path: string } | null;
  reply: string;
  error: string | null;
  /**
   * 已提交的出图 job（按步骤 id）。重启后按它对账，而不是一律让用户去任务页盲查。
   * 可选字段（旧快照没有）：读到什么算什么，不做版本迁移。
   */
  submittedJobs?: Record<string, string[]>;
}

/** 可以从磁盘恢复的阶段：这些不会触发任何自动执行。 */
export const RESUMABLE_PHASES = new Set([
  "awaiting-confirm",
  "executing",
  "paused",
  "selecting",
  "verifying",
  "recoverable",
  "done",
  "error",
  // 取消/空闲也落盘：否则取消或「新任务」之后，重启会读回取消前的旧快照。
  "cancelled",
  "idle",
  // 澄清态也要落盘：重启后应继续把「我在问什么」显示出来，而不是回到更早的旧状态。
  // 澄清不会自动执行，恢复它不违反「恢复不触发执行」的原则。
  "clarification",
]);

export function serializeSession(snapshot: SessionSnapshot): string {
  return JSON.stringify(snapshot);
}

/** 解析；版本不符 / 坏 JSON / 形状不对一律返回 null（不猜、不迁移未知版本）。 */
export function parseSession(text: string | null): SessionSnapshot | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<SessionSnapshot>;
    if (value.version !== SESSION_SNAPSHOT_VERSION) return null;
    if (typeof value.sessionId !== "string" || typeof value.savedAt !== "number") return null;
    if (typeof value.phase !== "string" || !RESUMABLE_PHASES.has(value.phase)) return null;
    const plan = value.plan ?? null;
    if (plan && (!Array.isArray(plan.items) || typeof plan.planId !== "string")) return null;
    return {
      version: value.version,
      savedAt: value.savedAt,
      sessionId: value.sessionId,
      phase: value.phase,
      plan,
      currentStep: typeof value.currentStep === "number" ? value.currentStep : 0,
      results: parseResults(value.results),
      artifacts: parseArtifacts(value.artifacts),
      selection: parseSelection(value.selection),
      conflict: parseConflict(value.conflict),
      reply: typeof value.reply === "string" ? value.reply : "",
      error: typeof value.error === "string" ? value.error : null,
      submittedJobs: parseSubmittedJobs(value.submittedJobs),
    };
  } catch {
    return null;
  }
}

/** 结果列表：只留形状完整的条目（坏快照不该让面板崩）。 */
function parseResults(value: unknown): StepResult[] {
  if (!Array.isArray(value)) return [];
  const out: StepResult[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Partial<StepResult>;
    if (
      typeof record.stepId !== "string" ||
      typeof record.ok !== "boolean" ||
      typeof record.detail !== "string"
    ) {
      continue;
    }
    out.push({ stepId: record.stepId, ok: record.ok, detail: record.detail });
  }
  return out;
}

/** 产物列表：只留 stepId/paths 合法且 paths 非空的条目，最多 20 条（与 reducer 同口径）。 */
function parseArtifacts(value: unknown): Array<{ stepId: string; paths: string[]; detail?: string }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ stepId: string; paths: string[]; detail?: string }> = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as { stepId?: unknown; paths?: unknown; detail?: unknown };
    if (typeof record.stepId !== "string" || !Array.isArray(record.paths)) continue;
    const paths = record.paths.filter((path): path is string => typeof path === "string");
    if (paths.length === 0) continue;
    out.push({
      stepId: record.stepId,
      paths,
      detail: typeof record.detail === "string" ? record.detail : undefined,
    });
  }
  return out.slice(-20);
}

/** 候选选择：形状不对就当没有（重新让用户挑，不静默用坏数据）。 */
function parseSelection(value: unknown): SelectionState | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { stepId?: unknown; candidates?: unknown; limit?: unknown };
  if (
    typeof record.stepId !== "string" ||
    !Array.isArray(record.candidates) ||
    typeof record.limit !== "number"
  ) {
    return null;
  }
  const candidates = record.candidates.filter((path): path is string => typeof path === "string");
  if (candidates.length === 0) return null;
  const chosen = Array.isArray((record as { chosen?: unknown }).chosen)
    ? ((record as { chosen: unknown[] }).chosen.filter((path): path is string => typeof path === "string"))
    : [];
  return { stepId: record.stepId, candidates, limit: record.limit, chosen };
}

/** 覆盖冲突：形状不对就当没有（宁可重新弹确认，也不能误覆盖）。 */
function parseConflict(value: unknown): { stepId: string; path: string } | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { stepId?: unknown; path?: unknown };
  if (typeof record.stepId !== "string" || typeof record.path !== "string") return null;
  return { stepId: record.stepId, path: record.path };
}

/** 已提交 job 表的宽松校验：形状不对的条目直接丢（不猜）。 */function parseSubmittedJobs(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string[]> = {};
  for (const [key, ids] of Object.entries(value as Record<string, unknown>)) {
    if (Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string")) {
      out[key] = ids;
    }
  }
  return out;
}

/**
 * 恢复策略：执行类阶段一律变 recoverable（不自动重跑），其余原样恢复。
 * 挑选态特殊：候选图是上一单已经付过钱的结果，只要还记着候选就回到 selecting 直接挑，
 * 不再逼用户重跑出图；候选没记下来才降级为 recoverable。
 * 返回 null 表示这份快照不该恢复。
 */
export function restorePhase(snapshot: SessionSnapshot): {
  phase: string;
  note: string | null;
} | null {
  if (!RESUMABLE_PHASES.has(snapshot.phase)) return null;
  // 空闲快照只用来覆盖旧快照（「新任务」/取消后），本身没有可恢复的内容。
  if (snapshot.phase === "idle") return null;
  if (snapshot.phase === "selecting") {
    if ((snapshot.selection?.candidates?.length ?? 0) > 0) {
      return {
        phase: "selecting",
        note: "已恢复上次的候选：直接挑就行（不会重新出图）；候选文件若已被删，合成时会如实报错。",
      };
    }
    return {
      phase: "recoverable",
      note: "上次停在挑选，但候选没记下来：去任务页对账后再决定（不会自动重跑）。",
    };
  }
  if (["executing", "paused", "verifying"].includes(snapshot.phase)) {
    return {
      phase: "recoverable",
      note: "上次任务执行到一半被中断：已完成的产物保留，去任务页对账后再决定是否重试（不会自动重跑）。",
    };
  }
  // 澄清态：note 返回 null，让快照里原来的问题（reply）原样显示——不能用泛化提示把它盖掉。
  if (snapshot.phase === "clarification") {
    return { phase: "clarification", note: null };
  }
  return { phase: snapshot.phase, note: null };
}
