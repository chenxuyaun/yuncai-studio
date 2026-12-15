import type { CreatorFlowDraftRecord } from "../creator-flow/creator-flow-store";
import type { CreatorPlatformId } from "../creator-flow/platform-presets";
import type { CreatorContentPlan, TopicResearchItem } from "../creator-flow/script-planner";

/**
 * 云章 Creation ADE 核心生命周期状态机。
 * 对应 docs/ADE_FOUNDATION_SPEC.md §1。
 */
export type CreationStage =
  | "backlog"
  | "planning"
  | "review_script"
  | "producing"
  | "review_media"
  | "ready_to_publish"
  | "published";

/**
 * 正交运行活动态（借鉴 OrchestratorInc/agent-orchestrator Lifecycle × Activity 双轴设计）。
 * 严格安全红线：自动化引擎严禁向 `blocked` 或 `waiting_input` 注入跳过动作。
 */
export type ActivityState = "active" | "ready" | "waiting_input" | "blocked" | "idle";

export const ACTIVITY_STATE_META: Record<
  ActivityState,
  { label: string; tone: "blue" | "slate" | "amber" | "rose" | "emerald" }
> = {
  active: { label: "自动运行中", tone: "blue" },
  ready: { label: "就绪可跑", tone: "emerald" },
  waiting_input: { label: "待你拍板", tone: "amber" },
  blocked: { label: "熔断需介入", tone: "rose" },
  idle: { label: "空闲", tone: "slate" },
};

export function canAutomationActOnActivity(activity: ActivityState): boolean {
  return activity !== "blocked" && activity !== "waiting_input";
}

export type KanbanColumnId = "backlog" | "review_script" | "producing" | "ready";

export interface StageMeta {
  stage: CreationStage;
  label: string;
  shortLabel: string;
  kanbanColumn: KanbanColumnId;
  requiresHumanGate: boolean;
}

export const CREATION_STAGE_META: Record<CreationStage, StageMeta> = {
  backlog: {
    stage: "backlog",
    label: "待采编",
    shortLabel: "待采编",
    kanbanColumn: "backlog",
    requiresHumanGate: false,
  },
  planning: {
    stage: "planning",
    label: "采编查证中",
    shortLabel: "采编中",
    kanbanColumn: "backlog",
    requiresHumanGate: false,
  },
  review_script: {
    stage: "review_script",
    label: "待审文稿（Plan 闸门）",
    shortLabel: "待审稿",
    kanbanColumn: "review_script",
    requiresHumanGate: true,
  },
  producing: {
    stage: "producing",
    label: "画面与配音制作中",
    shortLabel: "制作中",
    kanbanColumn: "producing",
    requiresHumanGate: false,
  },
  review_media: {
    stage: "review_media",
    label: "待审画面与成品",
    shortLabel: "待审片",
    kanbanColumn: "producing",
    requiresHumanGate: true,
  },
  ready_to_publish: {
    stage: "ready_to_publish",
    label: "待发版",
    shortLabel: "待发布",
    kanbanColumn: "ready",
    requiresHumanGate: true,
  },
  published: {
    stage: "published",
    label: "已发布复盘",
    shortLabel: "已发布",
    kanbanColumn: "ready",
    requiresHumanGate: false,
  },
};

export interface ScriptReviewArtifact {
  /** 联网查证事实条目 */
  researchFacts: TopicResearchItem[];
  /** 大模型初稿（去 AI 味之前） */
  rawArticle: string;
  /** 去 AI 味精修后定稿（用户可手动编辑） */
  desloppedArticle: string;
  /** 执行去 AI 味的引擎标识 */
  deslopEngine: string;
  /** 用户明确点击「批准定稿」的时间戳（为空表示尚未过 Plan 闸门） */
  approvedAt: number | null;
}

export interface CreationTask {
  id: string;
  topic: string;
  summary?: string;
  primaryPlatform: CreatorPlatformId;
  stage: CreationStage;
  /** 正交运行活动态（由真实事实动态推导，不手写死） */
  activity?: ActivityState;
  /** 当触发 Reactions 熔断或异常时的人类可读原因 */
  blockedReason?: string | null;
  updatedAt: number;
  scriptReview?: ScriptReviewArtifact;
  shotCount: number;
  readyImageCount: number;
  readyVideoCount: number;
  hasFinalVideo: boolean;
  finalVideoPath?: string | null;
  finalVideoDuration?: number | null;
  coverPath?: string | null;
  viralScore?: number | null;
  /** 保留原始草稿引用，确保向后兼容与零数据丢失 */
  sourceDraft?: CreatorFlowDraftRecord;
}

export type ProviderSlotId = "search" | "writer" | "deslop" | "media" | "voiceAlign";

export interface ProviderExecutionResult<T> {
  ok: boolean;
  data?: T;
  providerId: string;
  degraded: boolean;
  fallbackReason?: string;
  elapsedMs: number;
}

export interface PlanGateBundle {
  researchFacts: TopicResearchItem[];
  rawArticle: string;
  desloppedArticle: string;
  deslopEngine: string;
  planPreview?: CreatorContentPlan;
}
