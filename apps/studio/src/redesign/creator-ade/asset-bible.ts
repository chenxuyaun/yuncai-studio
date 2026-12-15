/**
 * Creation ADE「连镜」资产圣经与镜间参考传递引擎（借鉴 zaylora/video-canvas）。
 * 1. 角色 / 场景 / 道具(商品) 三表管理，每张资产卡支持视觉设定 + 本地参考图。
 * 2. 每个分镜按需绑定资产卡与上游参考镜头（refShotId），自动计算最终 Prompt 与 sourceImage 参考图。
 */
import type { CreatorContentPlan, CreatorShotPlan } from "../creator-flow/script-planner";

export type StoryAssetKind = "character" | "scene" | "prop";

export interface StoryAssetCard {
  id: string;
  kind: StoryAssetKind;
  name: string;
  visualPrompt: string;
  refImagePath?: string | null;
}

export interface ShotReferenceBinding {
  /** 上游参考镜头 ID（连镜传递：直接用该镜已生成的图作为本镜参考图） */
  refShotId?: string | null;
  /** 本镜引用的资产卡 ID 列表（角色 / 场景 / 道具） */
  assetIds: string[];
}

export const ASSET_KIND_META: Record<StoryAssetKind, { label: string; short: string; colorClass: string }> = {
  character: { label: "角色卡", short: "角色", colorClass: "bg-sky-50 text-sky-700 ring-sky-200" },
  scene: { label: "场景卡", short: "场景", colorClass: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  prop: { label: "道具/商品卡", short: "道具", colorClass: "bg-amber-50 text-amber-800 ring-amber-200" },
};

export function createStoryAssetCard(input: {
  kind: StoryAssetKind;
  name: string;
  visualPrompt?: string;
  refImagePath?: string | null;
  now?: number;
}): StoryAssetCard {
  const now = input.now ?? Date.now();
  return {
    id: `asset-${input.kind}-${now}-${Math.random().toString(36).slice(2, 6)}`,
    kind: input.kind,
    name: input.name.trim() || ASSET_KIND_META[input.kind].label,
    visualPrompt: (input.visualPrompt ?? "").trim(),
    refImagePath: input.refImagePath ?? null,
  };
}

/**
 * 从当前选题与分镜方案快速提取初始三表资产卡（零额外 API 调用，可随时手动增删改）。
 */
export function extractInitialAssetBible(input: {
  plan: CreatorContentPlan;
  subjectLock?: string;
  now?: number;
}): StoryAssetCard[] {
  const now = input.now ?? Date.now();
  const cards: StoryAssetCard[] = [];
  const cleanSubject = (input.subjectLock || input.plan.subjectLock || "").trim();
  if (cleanSubject) {
    cards.push({
      id: `asset-character-${now}-1`,
      kind: "character",
      name: "主角形象",
      visualPrompt: cleanSubject,
      refImagePath: null,
    });
  }

  const firstWide =
    input.plan.shots.find((s) => s.shotScale === "aerial-wide" || s.shotScale === "city-wide") ??
    input.plan.shots[0];
  cards.push({
    id: `asset-scene-${now}-2`,
    kind: "scene",
    name: `${input.plan.topic.slice(0, 10)}主场景`,
    visualPrompt: (firstWide?.visualPrompt || input.plan.topic).slice(0, 90),
    refImagePath: null,
  });

  const detailShot = input.plan.shots.find((s) => s.shotScale === "symbolic-detail");
  if (detailShot) {
    cards.push({
      id: `asset-prop-${now}-3`,
      kind: "prop",
      name: "核心意象/道具",
      visualPrompt: detailShot.visualPrompt.slice(0, 90),
      refImagePath: null,
    });
  }
  return cards;
}

export interface ResolvedShotVisualInput {
  composedScenePrompt: string;
  sourceImage: string | null;
  referenceSource: "upstream_shot" | "asset_card" | "first_anchor" | "none";
  referenceLabel: string;
  boundAssets: StoryAssetCard[];
}

/**
 * 解析单镜最终视觉提示词与参考图路径（严格优先级）：
 * 1. 显式绑定的上游分镜已出图（连镜传递 refShotId）
 * 2. 已绑定资产卡中携带的本地参考图（如商品实拍图 / 角色设定图）
 * 3. 原有首图锚定（anchorFirstImage && shouldBindSubject）
 * 4. 独立生图
 */
export function resolveShotVisualInput(input: {
  shot: CreatorShotPlan;
  shotIndex: number;
  allShots: CreatorShotPlan[];
  shotImageMap: Record<string, string | undefined>;
  assetBible: StoryAssetCard[];
  binding?: ShotReferenceBinding | null;
  fallbackAnchorPath?: string | null;
  allowFallbackAnchor: boolean;
}): ResolvedShotVisualInput {
  const assetIds = input.binding?.assetIds ?? [];
  const boundAssets = assetIds
    .map((id) => input.assetBible.find((a) => a.id === id))
    .filter((a): a is StoryAssetCard => Boolean(a));

  const assetPromptParts = boundAssets
    .map((a) => {
      const desc = a.visualPrompt.trim() || a.name.trim();
      return desc ? `[${ASSET_KIND_META[a.kind].short}:${a.name}] ${desc}` : "";
    })
    .filter(Boolean);

  const composedScenePrompt =
    assetPromptParts.length > 0
      ? `${input.shot.visualPrompt.trim()}；画面一致性设定：${assetPromptParts.join("；")}`
      : input.shot.visualPrompt.trim();

  // 1. 显式上游连镜参考
  const refShotId = input.binding?.refShotId;
  if (refShotId && refShotId !== input.shot.id) {
    const upstreamPath = input.shotImageMap[refShotId];
    if (upstreamPath) {
      const upstreamIdx = input.allShots.findIndex((s) => s.id === refShotId);
      return {
        composedScenePrompt,
        sourceImage: upstreamPath,
        referenceSource: "upstream_shot",
        referenceLabel: upstreamIdx >= 0 ? `连镜 ← 镜 ${upstreamIdx + 1}` : "连镜 ← 上游镜",
        boundAssets,
      };
    }
  }

  // 2. 绑定资产卡的本地参考图（如商品图/角色图）
  const assetWithImg = boundAssets.find((a) => Boolean(a.refImagePath && a.refImagePath.trim()));
  if (assetWithImg?.refImagePath) {
    return {
      composedScenePrompt,
      sourceImage: assetWithImg.refImagePath,
      referenceSource: "asset_card",
      referenceLabel: `资产图 ← ${assetWithImg.name}`,
      boundAssets,
    };
  }

  // 3. 回落到首图锚定
  if (input.allowFallbackAnchor && input.fallbackAnchorPath && input.shotIndex > 0) {
    return {
      composedScenePrompt,
      sourceImage: input.fallbackAnchorPath,
      referenceSource: "first_anchor",
      referenceLabel: "首图锚定",
      boundAssets,
    };
  }

  return {
    composedScenePrompt,
    sourceImage: null,
    referenceSource: "none",
    referenceLabel: "独立生图",
    boundAssets,
  };
}
