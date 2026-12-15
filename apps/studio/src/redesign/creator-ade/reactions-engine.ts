/**
 * Creation ADE Reactions 自愈引擎（借鉴 OrchestratorInc/agent-orchestrator Reactions Engine）。
 * 核心机制：质检不达标或命中风险词时，自动把具体诊断反馈给改稿槽位循环精修；
 * 严格遵守 maxRetries 熔断上限，修不好升级为 blocked 交由人工介入，绝不绕过人工闸门。
 */
import type { TopicResearchItem } from "../creator-flow/script-planner";
import { canAutomationActOnActivity, type ActivityState } from "./contracts";
import { evaluateScriptQuality, type ScriptCriticReport } from "./script-critic";

export interface ReactionPolicy {
  /** 采编完成后，若质检不达标或命中禁词，是否自动触发回炉精修 */
  autoHealScript: boolean;
  /** 过关最低质检分（默认 75 分） */
  minPassingScore: number;
  /** 自动回炉最大重试次数（默认 2 次，超过熔断升级人工） */
  maxRetries: number;
  /** 安全红线：发版前强制人工核对闸门（永远为 true，不可关闭） */
  lockHumanPublishGate: true;
}

export const REACTION_POLICY_STORAGE_KEY = "yuncai:ade-reaction-policy:v1";

export function getDefaultReactionPolicy(): ReactionPolicy {
  return {
    autoHealScript: true,
    minPassingScore: 75,
    maxRetries: 2,
    lockHumanPublishGate: true,
  };
}

export function loadReactionPolicy(): ReactionPolicy {
  try {
    const raw = localStorage.getItem(REACTION_POLICY_STORAGE_KEY);
    if (!raw) return getDefaultReactionPolicy();
    const parsed = JSON.parse(raw) as Partial<ReactionPolicy>;
    return {
      autoHealScript: parsed.autoHealScript !== false,
      minPassingScore: Math.max(50, Math.min(95, Number(parsed.minPassingScore) || 75)),
      maxRetries: Math.max(1, Math.min(3, Math.round(Number(parsed.maxRetries) || 2))),
      lockHumanPublishGate: true,
    };
  } catch {
    return getDefaultReactionPolicy();
  }
}

export function saveReactionPolicy(patch: Partial<Omit<ReactionPolicy, "lockHumanPublishGate">>): ReactionPolicy {
  const current = loadReactionPolicy();
  const next: ReactionPolicy = {
    autoHealScript: patch.autoHealScript ?? current.autoHealScript,
    minPassingScore: Math.max(50, Math.min(95, Number(patch.minPassingScore ?? current.minPassingScore) || 75)),
    maxRetries: Math.max(1, Math.min(3, Math.round(Number(patch.maxRetries ?? current.maxRetries) || 2))),
    lockHumanPublishGate: true,
  };
  try {
    localStorage.setItem(REACTION_POLICY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors in headless tests
  }
  return next;
}

export type ScriptHealOutcome = "passed" | "healed" | "escalated_blocked" | "skipped_blocked";

export interface ScriptHealAttemptLog {
  attempt: number;
  beforeScore: number;
  afterScore: number;
  providerId: string;
  durationMs: number;
}

export interface ScriptHealReactionResult {
  outcome: ScriptHealOutcome;
  article: string;
  initialReport: ScriptCriticReport;
  finalReport: ScriptCriticReport;
  attempts: ScriptHealAttemptLog[];
  blockedReason: string | null;
}

export function isReportPassing(report: ScriptCriticReport, minScore: number): boolean {
  return report.overallScore >= minScore && report.flaggedWords.length === 0;
}

export async function runScriptHealReaction(input: {
  article: string;
  activity: ActivityState;
  researchFacts?: TopicResearchItem[];
  extraForbiddenWords?: string[];
  policy?: ReactionPolicy;
  healAttempt: (ctx: {
    article: string;
    report: ScriptCriticReport;
    attempt: number;
  }) => Promise<{ text: string; providerId: string }>;
}): Promise<ScriptHealReactionResult> {
  const policy = input.policy ?? getDefaultReactionPolicy();
  const initialReport = evaluateScriptQuality({
    article: input.article,
    researchFacts: input.researchFacts,
    extraForbiddenWords: input.extraForbiddenWords,
  });

  // 安全铁律：绝不向 blocked 或 waiting_input 状态自动注入动作
  if (!canAutomationActOnActivity(input.activity)) {
    return {
      outcome: "skipped_blocked",
      article: input.article,
      initialReport,
      finalReport: initialReport,
      attempts: [],
      blockedReason: input.activity === "blocked" ? "任务处于人工熔断态，禁止自动化覆写" : null,
    };
  }

  if (isReportPassing(initialReport, policy.minPassingScore)) {
    return {
      outcome: "passed",
      article: input.article,
      initialReport,
      finalReport: initialReport,
      attempts: [],
      blockedReason: null,
    };
  }

  let currentArticle = input.article;
  let currentReport = initialReport;
  const attempts: ScriptHealAttemptLog[] = [];

  for (let i = 1; i <= policy.maxRetries; i += 1) {
    const t0 = Date.now();
    const beforeScore = currentReport.overallScore;
    try {
      const healed = await input.healAttempt({
        article: currentArticle,
        report: currentReport,
        attempt: i,
      });
      const candidate = (healed.text || "").trim();
      if (candidate.length >= 20) {
        currentArticle = candidate;
      }
      currentReport = evaluateScriptQuality({
        article: currentArticle,
        researchFacts: input.researchFacts,
        extraForbiddenWords: input.extraForbiddenWords,
      });
      attempts.push({
        attempt: i,
        beforeScore,
        afterScore: currentReport.overallScore,
        providerId: healed.providerId,
        durationMs: Date.now() - t0,
      });
      if (isReportPassing(currentReport, policy.minPassingScore)) {
        return {
          outcome: "healed",
          article: currentArticle,
          initialReport,
          finalReport: currentReport,
          attempts,
          blockedReason: null,
        };
      }
    } catch (err) {
      attempts.push({
        attempt: i,
        beforeScore,
        afterScore: beforeScore,
        providerId: "error",
        durationMs: Date.now() - t0,
      });
      const msg = err instanceof Error ? err.message : String(err);
      return {
        outcome: "escalated_blocked",
        article: currentArticle,
        initialReport,
        finalReport: currentReport,
        attempts,
        blockedReason: `自动自愈第 ${i} 次失败（${msg}），已升级人工审校`,
      };
    }
  }

  const reasonParts: string[] = [];
  if (currentReport.overallScore < policy.minPassingScore) {
    reasonParts.push(`质检 ${currentReport.overallScore} 分（低于 ${policy.minPassingScore}）`);
  }
  if (currentReport.flaggedWords.length > 0) {
    reasonParts.push(`仍含风险/禁词：${currentReport.flaggedWords.slice(0, 3).join("、")}`);
  }
  return {
    outcome: "escalated_blocked",
    article: currentArticle,
    initialReport,
    finalReport: currentReport,
    attempts,
    blockedReason: `已自动精修 ${policy.maxRetries} 次仍未达标（${reasonParts.join("；")}），已熔断交由你把关`,
  };
}
