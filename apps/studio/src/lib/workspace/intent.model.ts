/**
 * GenerationIntent —— 一次生成请求的**单一权威快照**（R2）。
 *
 * 对齐 REFACTOR-IMAGE-WORKFLOW-2026-11-17.md §6「单一草稿与提交意图」：
 * 显示参考图、主按钮文字、费用摘要和提交 payload 必须都从同一份 intent 派生，
 * 不允许界面一套算法、payload 另一套（U01 的教训在类型层面堵死）。
 *
 * 这里只有纯函数与纯类型：可注入、可断言、无副作用。
 * provider 快照在提交时定死 —— 排队后服务配置变化也不静默换模型。
 */
import type { ImageRef } from "../studioTurns";
import type { SubmitPayload } from "../api";
import type { CreativeBrief } from "./planner.service";

/** 本轮创作模式：文生图，或带参考图修改。由引用列表推导，不由 UI 各自判断。 */
export type WorkspaceMode = "generate" | "edit";

/** 生成参数（与创作台 StudioParams 同形状，参数 chips 组件直接复用）。 */
export type GenParams = { ratio: string; longEdge: number; count: number };

/** 提交时的服务快照：从此这单按这个模型/连接状态算账，不随后续配置漂移。 */
export type ProviderSnapshot = { provider: string; connected: boolean } | null;

/** 一次生成请求的完整意图（提交后不可变，随 Revision 一起落盘）。 */
export type GenerationIntent = {
  /** 幂等键：同 requestId 不重复下单（服务层用它做防重复的第一道闸）。 */
  requestId: string;
  projectId: string;
  mode: WorkspaceMode;
  prompt: string;
  /** 显式引用列表（唯一权威来源；空 = 文生图）。后端上限 4 张。 */
  refs: ImageRef[];
  /** 局部重绘遮罩图路径（白色区域重绘，黑色保留）。 */
  maskImage?: string | null;
  /** 反向约束（来自项目记忆或 Planner）。 */
  negativePrompt?: string;
  /** 语义路由选中的模型服务 ID。 */
  routedProviderId?: string | null;
  /** 是否开启出图后 VLM 视觉自检。 */
  autoCritique?: boolean;
  /** 自检不合格时的自动修正重试上限（最多 2 次）。 */
  maxAutoRetries?: number;
  /** 生图前 Creative Planner 产出的结构化方案快照。 */
  brief?: CreativeBrief | null;
  params: GenParams;
  provider: ProviderSnapshot;
  createdAt: number;
};

/** 后端 submit_job 的参考图上限（lib.rs 里 MAX_REFS=4，前端只做第一道）。 */
export const MAX_WORKSPACE_REFS = 4;

/** 单次下单张数上限（与后端 repeats clamp 一致；参数 chips 的可选值也是它）。 */
export const MAX_WORKSPACE_COUNT = 4;

let nextRequestSeq = 0;

function newRequestId(): string {
  nextRequestSeq += 1;
  return `req-${Date.now().toString(36)}-${nextRequestSeq}`;
}

export type IntentInput = {
  projectId: string;
  prompt: string;
  refs: ImageRef[];
  maskImage?: string | null;
  negativePrompt?: string;
  routedProviderId?: string | null;
  autoCritique?: boolean;
  maxAutoRetries?: number;
  brief?: CreativeBrief | null;
  params: GenParams;
  provider: ProviderSnapshot;
};

/**
 * 从草稿输入构建意图：模式由引用推导（唯一实现）、提示词裁剪、引用封顶。
 * 绝不在这里读 UI 状态 —— 调用方把草稿原样递进来。
 */
export function buildIntent(input: IntentInput): GenerationIntent {
  const refs = input.refs.slice(0, MAX_WORKSPACE_REFS);
  const retries =
    typeof input.maxAutoRetries === "number" && Number.isFinite(input.maxAutoRetries)
      ? Math.max(0, Math.min(2, Math.floor(input.maxAutoRetries)))
      : 1;
  return {
    requestId: newRequestId(),
    projectId: input.projectId,
    mode: refs.length > 0 ? "edit" : "generate",
    prompt: input.prompt.trim(),
    refs,
    maskImage: input.maskImage ?? null,
    negativePrompt: input.negativePrompt?.trim() || undefined,
    routedProviderId: input.routedProviderId ?? null,
    autoCritique: Boolean(input.autoCritique),
    maxAutoRetries: retries,
    brief: input.brief ?? null,
    params: {
      ratio: input.params.ratio,
      longEdge: input.params.longEdge,
      count: input.params.count,
    },
    provider: input.provider,
    createdAt: Date.now(),
  };
}

/** 主按钮短文案：有引用就是在改图，如实说「修改」，不笼统写「生成」。 */
export function primaryLabel(mode: WorkspaceMode): string {
  return mode === "edit" ? "修改" : "生成";
}

/** 输入区上方的当前操作说明（「正在修改哪张图」的直接答案）。 */
export function describeRefState(refs: ImageRef[]): { mode: WorkspaceMode; label: string } {
  if (refs.length === 0) return { mode: "generate", label: "当前操作：生成新图" };
  const mode: WorkspaceMode = "edit";
  const names = refs.map((ref) => ref.name).join("、");
  return { mode, label: `当前操作：修改这张图（${names}）` };
}

/**
 * 下单前的费用/服务摘要：模型、张数、上限如实说；
 * 无法估价就不报假价格（P1-5 口径）。
 */
export function costSummary(
  intent: GenerationIntent,
  providerLabel: string,
  maxCount: number,
): string {
  const head = providerLabel || "服务未知";
  const count = Math.min(Math.max(1, Math.floor(intent.params.count)), maxCount);
  const refsNote = intent.mode === "edit" ? ` · 带 ${intent.refs.length} 张参考` : "";
  const maskNote = intent.maskImage ? " · 局部遮罩重绘" : "";
  const critiqueNote = intent.autoCritique ? " · 含视觉自检" : "";
  return `${head}${refsNote}${maskNote}${critiqueNote} · 本次 ${count} 张（单次上限 ${maxCount} 张）· 费用按所选模型实际计费，无法在此估算金额`;
}

/**
 * intent → 现有后端 submit_job 的 payload（唯一实现）：
 * refs[0] 走 sourceImage（后端用它判断 Edit），整列表走 sourceImages（M2-4 多参考）。
 */
export function toSubmitPayload(intent: GenerationIntent): SubmitPayload {
  return {
    prompt: intent.prompt,
    ratio: intent.params.ratio,
    longEdge: intent.params.longEdge,
    count: intent.params.count,
    sourceImage: intent.refs[0]?.path ?? null,
    sourceImages: intent.refs.length > 0 ? intent.refs.map((ref) => ref.path) : null,
    maskImage: intent.maskImage ?? null,
    negativePrompt: intent.negativePrompt ?? null,
    providerId: intent.routedProviderId ?? null,
  };
}

/** 提交前校验：通过返回 null，不通过返回给用户的一句话。 */
export function validateIntent(intent: GenerationIntent, maxCount: number): string | null {
  if (!intent.prompt) return "先写一句画面描述";
  if (intent.refs.length > MAX_WORKSPACE_REFS) {
    return `参考图最多 ${MAX_WORKSPACE_REFS} 张，删掉几张再试`;
  }
  if (intent.params.count < 1 || intent.params.count > maxCount) {
    return `张数只能在 1–${maxCount} 之间`;
  }
  return null;
}

/** 重试用：同一意图换一个新幂等键（新的一单，参数/引用/服务快照不变）。 */
export function renewRequestId(intent: GenerationIntent): GenerationIntent {
  return { ...intent, requestId: newRequestId() };
}
