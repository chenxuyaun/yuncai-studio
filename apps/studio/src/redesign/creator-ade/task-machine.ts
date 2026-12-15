import type { CreatorFlowDraftRecord } from "../creator-flow/creator-flow-store";
import type { CreatorPlatformId } from "../creator-flow/platform-presets";
import type { ActivityState, CreationStage, CreationTask } from "./contracts";

export const DEFAULT_DEMO_TOPIC = "普通人如何用 AI 提升工作效率？这 5 个技巧让你事半功倍";

const ALLOWED_TRANSITIONS: Record<CreationStage, CreationStage[]> = {
  backlog: ["planning", "review_script"],
  planning: ["review_script", "backlog"],
  review_script: ["planning", "producing", "backlog"],
  producing: ["review_media", "review_script", "ready_to_publish"],
  review_media: ["producing", "review_script", "ready_to_publish"],
  ready_to_publish: ["published", "review_media", "review_script"],
  published: ["ready_to_publish", "review_script"],
};

export function canTransitionStage(from: CreationStage, to: CreationStage): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function transitionTaskStage(
  task: CreationTask,
  nextStage: CreationStage,
  now = Date.now(),
): { ok: true; task: CreationTask } | { ok: false; reason: string } {
  if (!canTransitionStage(task.stage, nextStage)) {
    return {
      ok: false,
      reason: `不允许从阶段「${task.stage}」直接跳转到「${nextStage}」`,
    };
  }
  if (
    nextStage === "producing" &&
    task.stage === "review_script" &&
    task.scriptReview &&
    !task.scriptReview.approvedAt
  ) {
    return {
      ok: false,
      reason: "请先在 Plan 审校闸门批准定稿，再进入 Build 拆镜与出图阶段",
    };
  }
  return {
    ok: true,
    task: {
      ...task,
      stage: nextStage,
      updatedAt: now,
    },
  };
}

export function approveTaskScript(task: CreationTask, finalArticle: string, now = Date.now()): CreationTask {
  const clean = finalArticle.trim();
  const prev = task.scriptReview;
  return {
    ...task,
    updatedAt: now,
    scriptReview: {
      researchFacts: prev?.researchFacts ?? [],
      rawArticle: prev?.rawArticle || clean,
      desloppedArticle: clean,
      deslopEngine: prev?.deslopEngine || "manual",
      approvedAt: now,
    },
  };
}

export function isBlankDemoDraft(draft: Pick<CreatorFlowDraftRecord, "topic" | "shotImages" | "lastVideoPath" | "lastVoiceoverPath">): boolean {
  const imgCount = Object.keys(draft.shotImages ?? {}).length;
  return (
    draft.topic.trim() === DEFAULT_DEMO_TOPIC &&
    imgCount === 0 &&
    !draft.lastVideoPath &&
    !draft.lastVoiceoverPath
  );
}

export function inferStageFromLegacyDraft(draft: CreatorFlowDraftRecord): CreationStage {
  if (draft.adeStage) {
    return draft.adeStage;
  }
  if (draft.lastVideoPath) {
    return "ready_to_publish";
  }
  const imgCount = Object.keys(draft.shotImages ?? {}).length;
  if (imgCount > 0) {
    return "review_media";
  }
  if (draft.plan?.shots?.length) {
    return "review_script";
  }
  return "backlog";
}

/**
 * Observe -> Update -> Derive：根据真实业务阶段与熔断事实动态推导正交活动态。
 */
export function deriveActivityState(input: {
  stage: CreationStage;
  blockedReason?: string | null;
  isRunning?: boolean;
}): ActivityState {
  if (input.isRunning) return "active";
  if (input.blockedReason && input.blockedReason.trim()) return "blocked";
  if (input.stage === "planning" || input.stage === "producing") return "active";
  if (input.stage === "review_script" || input.stage === "review_media" || input.stage === "ready_to_publish") {
    return "waiting_input";
  }
  if (input.stage === "backlog") return "ready";
  return "idle";
}

export function migrateLegacyDraftToTask(draft: CreatorFlowDraftRecord): CreationTask {
  const imgEntries = Object.values(draft.shotImages ?? {}).filter(Boolean);
  const vidEntries = Object.values(draft.shotVideos ?? {}).filter(Boolean);
  const stage = inferStageFromLegacyDraft(draft);
  const blockedReason = draft.blockedReason ?? null;
  const activity = deriveActivityState({ stage, blockedReason });
  const articleFromShots = (draft.plan?.shots ?? [])
    .map((s) => s.caption.replace(/[【】]/g, "").trim())
    .filter(Boolean)
    .join(" ");
  const desloppedArticle = draft.plan?.articleDraft?.trim() || articleFromShots;
  return {
    id: draft.id,
    topic: draft.topic,
    summary: draft.plan?.coverSubtitle || "",
    primaryPlatform: draft.primaryPlatform,
    stage,
    activity,
    blockedReason,
    updatedAt: draft.updatedAt,
    scriptReview: desloppedArticle
      ? {
          researchFacts: draft.plan?.researchFacts ?? [],
          rawArticle: draft.plan?.rawArticleDraft?.trim() || desloppedArticle,
          desloppedArticle,
          deslopEngine: draft.plan?.deslopEngine || "legacy",
          approvedAt: stage === "review_script" || stage === "backlog" ? null : draft.updatedAt,
        }
      : undefined,
    shotCount: draft.plan?.shots?.length ?? 0,
    readyImageCount: imgEntries.length,
    readyVideoCount: vidEntries.length,
    hasFinalVideo: Boolean(draft.lastVideoPath),
    finalVideoPath: draft.lastVideoPath ?? null,
    finalVideoDuration: draft.lastVideoDuration ?? null,
    coverPath: draft.lastCoverPath ?? imgEntries[0] ?? null,
    viralScore: draft.viralScore ?? null,
    sourceDraft: draft,
  };
}

export function createBacklogTaskDraft(input: {
  topic: string;
  summary?: string;
  primaryPlatform?: CreatorPlatformId;
  stylePackId?: string;
  now?: number;
}): CreatorFlowDraftRecord {
  const now = input.now ?? Date.now();
  const cleanTopic = input.topic.trim() || "未命名选题";
  const platform: CreatorPlatformId = input.primaryPlatform ?? "douyin";
  return {
    id: `project-${now}`,
    updatedAt: now,
    topic: cleanTopic,
    primaryPlatform: platform,
    selectedPlatforms: [platform],
    stylePackId: input.stylePackId ?? "film-35mm",
    subjectLock: "",
    anchorFirstImage: true,
    adeStage: "backlog",
    plan: {
      topic: cleanTopic,
      selectedTitleIndex: 0,
      titles: [cleanTopic],
      hookText: "",
      coverTitle: cleanTopic.slice(0, 10),
      coverSubtitle: (input.summary ?? "").trim().slice(0, 24),
      coverBadge: "待采编",
      subjectLock: "",
      pinnedComment: "",
      shots: [],
      platformCopy: {
        xhs: { title: cleanTopic, body: input.summary ?? "", tags: [] },
        douyin: { title: cleanTopic, caption: input.summary ?? "", tags: [] },
        article: { title: cleanTopic, body: input.summary ?? "", tags: [] },
      },
      source: "fallback",
    },
    shotImages: {},
    shotVideos: {},
    lastVideoPath: null,
    lastVideoDuration: null,
    lastCoverPath: null,
    lastVoiceoverPath: null,
    viralScore: null,
  };
}
