import type { CreatorFlowDraftRecord } from "../creator-flow/creator-flow-store";
import { AI_DIRECTORS } from "../creator-flow/ai-directors";
import {
  generateCreatorContentPlan,
  type CreatorContentPlan,
} from "../creator-flow/script-planner";
import { getStylePackById } from "../creator-flow/style-packs";
import { inferStageFromLegacyDraft } from "./task-machine";

export interface BatchPlanProgress {
  done: number;
  total: number;
  currentTopic: string;
  succeeded: number;
  failed: number;
}

export interface BatchPlanDeps {
  generatePlan?: typeof generateCreatorContentPlan;
  saveDraft: (draft: CreatorFlowDraftRecord) => Promise<CreatorFlowDraftRecord[]>;
  shouldCancel?: () => boolean;
  onProgress?: (progress: BatchPlanProgress) => void;
}

/**
 * 借鉴 Vibe Kanban / Orca 异步批处理：
 * 对看板「待采编（backlog）」列中的所有选题依次执行 4 步采编（联网查证 → 原稿 → 160 去 AI 味 → 宏观景别分镜），
 * 完成后自动推进至「待审文稿（review_script）」人工闸门，单条失败不中断整批任务。
 */
export async function runBacklogBatchPlan(
  drafts: CreatorFlowDraftRecord[],
  deps: BatchPlanDeps,
): Promise<{ succeeded: number; failed: number; latestDrafts: CreatorFlowDraftRecord[] }> {
  const backlog = drafts.filter((d) => inferStageFromLegacyDraft(d) === "backlog");
  let latestDrafts = drafts;
  if (backlog.length === 0) {
    return { succeeded: 0, failed: 0, latestDrafts };
  }

  const planner = deps.generatePlan ?? generateCreatorContentPlan;
  let succeeded = 0;
  let failed = 0;

  for (let i = 0; i < backlog.length; i += 1) {
    if (deps.shouldCancel?.()) break;
    const item = backlog[i];
    deps.onProgress?.({
      done: i,
      total: backlog.length,
      currentTopic: item.topic,
      succeeded,
      failed,
    });
    try {
      const stylePack = getStylePackById(item.stylePackId || "film-35mm");
      const plan: CreatorContentPlan = await planner({
        topic: item.topic,
        primaryPlatform: item.primaryPlatform,
        platforms: [item.primaryPlatform],
        stylePack,
        shotCount: 10,
        durationTier: "standard40",
        subjectLock: item.subjectLock,
        director: AI_DIRECTORS[0],
      });
      latestDrafts = await deps.saveDraft({
        ...item,
        adeStage: "review_script",
        plan,
        updatedAt: Date.now(),
      });
      succeeded += 1;
    } catch {
      failed += 1;
    }
    deps.onProgress?.({
      done: i + 1,
      total: backlog.length,
      currentTopic: item.topic,
      succeeded,
      failed,
    });
  }

  return { succeeded, failed, latestDrafts };
}
