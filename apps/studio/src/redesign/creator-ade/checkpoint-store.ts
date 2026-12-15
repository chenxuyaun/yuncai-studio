/**
 * Creation ADE 版本快照与一键回滚（借鉴 T3 Code / Warp / Paradev Checkpoints）。
 * 在关键闸门（采编完成、去AI味精修、定稿拆镜、手动保存）自动留档，支持零风险一键回退。
 */
import type { CreatorContentPlan, CreatorShotPlan } from "../creator-flow/script-planner";
import type { CreationStage } from "./contracts";

export type CheckpointTrigger =
  | "plan_generated"
  | "deslop_applied"
  | "script_approved"
  | "manual_save"
  | "before_restore";

export interface CreationCheckpoint {
  id: string;
  createdAt: number;
  trigger: CheckpointTrigger;
  label: string;
  stage: CreationStage;
  articleDraft: string;
  rawArticleDraft?: string;
  deslopEngine?: string;
  shotCount: number;
  shots: CreatorShotPlan[];
}

export const CHECKPOINT_TRIGGER_LABELS: Record<CheckpointTrigger, string> = {
  plan_generated: "4 步采编快照",
  deslop_applied: "去 AI 味精修快照",
  script_approved: "定稿拆镜快照",
  manual_save: "手动保存快照",
  before_restore: "回滚前自动保护",
};

export function createCheckpoint(input: {
  plan: CreatorContentPlan;
  stage: CreationStage;
  trigger: CheckpointTrigger;
  label?: string;
  now?: number;
}): CreationCheckpoint {
  const now = input.now ?? Date.now();
  const article = (
    input.plan.articleDraft ||
    input.plan.shots.map((s) => s.caption.replace(/[【】]/g, "")).join("")
  ).trim();
  const clonedShots = input.plan.shots.map((s) => ({ ...s }));
  return {
    id: `cp-${now}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: now,
    trigger: input.trigger,
    label: input.label?.trim() || CHECKPOINT_TRIGGER_LABELS[input.trigger],
    stage: input.stage,
    articleDraft: article,
    rawArticleDraft: input.plan.rawArticleDraft,
    deslopEngine: input.plan.deslopEngine,
    shotCount: clonedShots.length,
    shots: clonedShots,
  };
}

export function appendCheckpoint(
  existing: CreationCheckpoint[] | undefined,
  next: CreationCheckpoint,
  maxCount = 12,
): CreationCheckpoint[] {
  const list = Array.isArray(existing) ? existing : [];
  // 如果与最新一条内容完全一致则跳过重复留档
  const latest = list[0];
  if (
    latest &&
    latest.articleDraft === next.articleDraft &&
    latest.shotCount === next.shotCount &&
    latest.trigger === next.trigger
  ) {
    return list;
  }
  return [next, ...list].slice(0, Math.max(1, maxCount));
}

export function restoreCheckpointToPlan(
  current: CreatorContentPlan,
  checkpoint: CreationCheckpoint,
): CreatorContentPlan {
  return {
    ...current,
    articleDraft: checkpoint.articleDraft,
    rawArticleDraft: checkpoint.rawArticleDraft ?? current.rawArticleDraft,
    deslopEngine: checkpoint.deslopEngine ?? current.deslopEngine,
    shots: checkpoint.shots.map((s) => ({ ...s })),
  };
}
