/**
 * Step 3：多模型任务语义路由（纯函数，无副作用，便于单测）。
 *
 * 根据任务特征（是否有局部 Mask 遮罩、是否含中文排版文案、多参考图数量）
 * 从模型中心已配置的 image 服务列表里挑选最匹配的服务并给出可读理由。
 */
import type { ModelProvider } from "../api-models";

export type RoutingFeatures = {
  prompt: string;
  hasMask: boolean;
  refCount: number;
};

export type RouteDecision = {
  /** 选中的模型服务 ID；null 表示沿用全局默认（或走本地媒体桥） */
  providerId: string | null;
  /** 给人看的路由说明 */
  reason: string;
  /** 检测到的任务类型标签 */
  taskTag: "inpaint" | "chinese-typography" | "multi-ref" | "general";
};

const CHINESE_TEXT_HINT =
  /[「」『』“”"'].*[\u4e00-\u9fa5].*[「」『』“”"']|海报|封面|标题|登录页|标语|字体|排版/;

export function detectTaskFeatures(features: RoutingFeatures): RouteDecision["taskTag"] {
  if (features.hasMask) return "inpaint";
  if (features.refCount > 1) return "multi-ref";
  if (CHINESE_TEXT_HINT.test(features.prompt)) return "chinese-typography";
  return "general";
}

function scoreProvider(provider: ModelProvider, tag: RouteDecision["taskTag"]): number {
  const hay = `${provider.name} ${provider.model} ${provider.provider}`.toLowerCase();
  let score = 0;
  if (provider.hasKey) score += 10;

  if (tag === "chinese-typography") {
    if (/seedream|qwen|ernie|kolors|jimeng|即梦/.test(hay)) score += 30;
  } else if (tag === "multi-ref") {
    if (/seedream|ark|volc|flux|kontext/.test(hay)) score += 25;
  } else if (tag === "inpaint") {
    if (/bridge|本地|sd|flux|inpaint/.test(hay)) score += 30;
  }
  return score;
}

export function routeImageProvider(
  features: RoutingFeatures,
  providers: ModelProvider[],
  defaultImageId: string,
): RouteDecision {
  const tag = detectTaskFeatures(features);
  const imageProviders = providers.filter((p) => p.kind === "image" && p.hasKey);

  if (tag === "inpaint") {
    return {
      providerId: null,
      taskTag: tag,
      reason: "检测到局部遮罩（Mask）重绘，优先路由至支持遮罩的本地媒体桥通道",
    };
  }

  if (imageProviders.length === 0) {
    return {
      providerId: defaultImageId || null,
      taskTag: tag,
      reason: "沿用默认出图通道",
    };
  }

  let best = imageProviders[0];
  let bestScore = scoreProvider(best, tag);
  for (const candidate of imageProviders.slice(1)) {
    const s = scoreProvider(candidate, tag);
    if (s > bestScore) {
      best = candidate;
      bestScore = s;
    }
  }

  const tagLabel: Record<RouteDecision["taskTag"], string> = {
    inpaint: "局部重绘",
    "chinese-typography": "中文排版/海报",
    "multi-ref": "多参考图融合",
    general: "通用出图",
  };

  return {
    providerId: best.id,
    taskTag: tag,
    reason: `按「${tagLabel[tag]}」特征路由至 ${best.name}（${best.model}）`,
  };
}
