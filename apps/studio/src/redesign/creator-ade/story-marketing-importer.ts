/**
 * Creation ADE「小说/长文剧本导入」与「商品带货营销快启」构建器（借鉴 zaylora/video-canvas）。
 * 1. 小说/长文导入：直接把原文切成口播审校稿 + 自动提取角色/场景/道具三表资产卡。
 * 2. 商品带货快启：填商品名称+卖点+实拍图，自动生成商品道具卡 + 合规带货脚本 + 关键特写镜自动绑定商品参考图。
 */
import type { CreatorPlatformId } from "../creator-flow/platform-presets";
import {
  buildFallbackCreatorPlan,
  type CreatorContentPlan,
} from "../creator-flow/script-planner";
import type { CreatorStylePack } from "../creator-flow/style-packs";
import {
  createStoryAssetCard,
  type ShotReferenceBinding,
  type StoryAssetCard,
} from "./asset-bible";

export interface ImportedCreationBundle {
  topic: string;
  plan: CreatorContentPlan;
  assetBible: StoryAssetCard[];
  shotBindings: Record<string, ShotReferenceBinding>;
}

/**
 * 从小说/剧本/长文片段导入，提取三表资产卡并构建可直接审校的分镜方案。
 */
export function buildPlanFromStoryText(input: {
  title: string;
  storyText: string;
  primaryPlatform: CreatorPlatformId;
  stylePack: CreatorStylePack;
  shotCount?: number;
  now?: number;
}): ImportedCreationBundle {
  const now = input.now ?? Date.now();
  const cleanTitle = input.title.trim() || "故事短片改编";
  const cleanText = input.storyText.replace(/\s+/g, " ").trim();
  const shotCount = Math.max(4, Math.min(10, input.shotCount ?? 6));

  const sentences = cleanText
    .split(/(?<=[。！？!?])/)
    .map((s) => s.trim())
    .filter(Boolean);

  const plan = buildFallbackCreatorPlan({
    topic: cleanTitle,
    shotCount,
  });

  // 用真实导入段落填充口播正文与分镜字幕
  plan.articleDraft = cleanText.slice(0, 360);
  plan.rawArticleDraft = cleanText.slice(0, 360);
  plan.deslopEngine = "story-import";
  if (sentences.length > 0) {
    const perShot = Math.max(1, Math.ceil(sentences.length / plan.shots.length));
    plan.shots = plan.shots.map((shot, idx) => {
      const chunk = sentences.slice(idx * perShot, (idx + 1) * perShot).join("");
      const caption = chunk || shot.caption;
      return {
        ...shot,
        caption,
        visualPrompt: `${cleanTitle}，电影级写实画面：${caption.slice(0, 60)}`,
      };
    });
  }

  // 自动提取初始 角色 / 场景 / 道具 三表资产卡
  const sceneCard = createStoryAssetCard({
    kind: "scene",
    name: `${cleanTitle.slice(0, 8)}核心场景`,
    visualPrompt: sentences[0]?.slice(0, 70) || cleanTitle,
    now,
  });
  const charCard = createStoryAssetCard({
    kind: "character",
    name: "故事主角",
    visualPrompt: `故事《${cleanTitle}》核心人物，服装与神态前后保持连贯`,
    now: now + 1,
  });
  const propCard = createStoryAssetCard({
    kind: "prop",
    name: "关键线索道具",
    visualPrompt: sentences[Math.min(1, sentences.length - 1)]?.slice(0, 60) || "核心特写道具",
    now: now + 2,
  });

  const assetBible = [charCard, sceneCard, propCard];
  const shotBindings: Record<string, ShotReferenceBinding> = {};
  plan.shots.forEach((shot, idx) => {
    shotBindings[shot.id] = {
      refShotId: idx > 0 ? plan.shots[idx - 1].id : null,
      assetIds: idx === 0 ? [sceneCard.id] : [charCard.id, sceneCard.id],
    };
  });

  return { topic: cleanTitle, plan, assetBible, shotBindings };
}

/**
 * 营销工作室轻量版：上传商品实拍图 + 卖点，自动生成带货脚本、商品道具卡并绑定特写分镜。
 */
export function buildProductMarketingBundle(input: {
  productName: string;
  sellingPoints: string;
  targetPainPoint?: string;
  productImagePath?: string | null;
  primaryPlatform: CreatorPlatformId;
  stylePack: CreatorStylePack;
  now?: number;
}): ImportedCreationBundle {
  const now = input.now ?? Date.now();
  const name = input.productName.trim() || "精选好物";
  const points = input.sellingPoints
    .split(/[，,、；;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const p1 = points[0] || "细节做工扎实，上手就能感受到质感";
  const p2 = points[1] || "日常使用省心省力，高频场景很顺手";
  const p3 = points[2] || "性价比实在，自用送人都合适";
  const pain = (input.targetPainPoint || "").trim() || `挑同类${name}踩过不少坑，用两天就吃灰`;

  const topic = `${name}实测：值不值得买？3 个真实细节说清楚`;
  const captions = [
    `之前${pain}，直到连续实测了 14 天这款${name}，才发现差距全在细节里。`,
    `先看最直观的第一点：${p1}，近距离看质感完全不输大几百的同款。`,
    `再看每天都会用到的场景：${p2}，省下来的时间自己用着最舒服。`,
    `很多人担心的做工和耐用度，我也重点测了：${p3}。`,
    `总结一句：如果你也在找一款顺手耐用的${name}，看清这 3 个细节再决定，少走弯路。`,
  ];

  const plan = buildFallbackCreatorPlan({
    topic,
    shotCount: captions.length,
  });

  const fullArticle = captions.join("");
  plan.articleDraft = fullArticle;
  plan.rawArticleDraft = fullArticle;
  plan.deslopEngine = "marketing-studio";
  plan.shots = plan.shots.map((shot, idx) => ({
    ...shot,
    caption: captions[idx],
    durationSec: idx === 0 ? 4.5 : 4.8,
    shotScale: idx === 1 || idx === 3 ? "symbolic-detail" : idx === 0 ? "env-medium" : "character-close",
    visualPrompt:
      idx === 1 || idx === 3
        ? `商业杂志级微距特写：${name}，重点展现「${idx === 1 ? p1 : p3}」，自然柔光，干净桌面构图`
        : `真实生活场景实拍：日常桌面与人物手部自然使用${name}，展现「${captions[idx].slice(0, 32)}」`,
  }));

  const productCard = createStoryAssetCard({
    kind: "prop",
    name: `${name}实拍图`,
    visualPrompt: `${name}外观与细节严格还原参考图，${p1}`,
    refImagePath: input.productImagePath ?? null,
    now,
  });
  const sceneCard = createStoryAssetCard({
    kind: "scene",
    name: "居家自然光实测桌面",
    visualPrompt: "简洁原木桌面，窗边自然柔光，生活感杂志构图，无杂乱水印",
    now: now + 1,
  });

  const shotBindings: Record<string, ShotReferenceBinding> = {};
  plan.shots.forEach((shot, idx) => {
    shotBindings[shot.id] = {
      refShotId: null,
      // 所有展示商品的镜头自动绑定商品道具卡（含实拍参考图）
      assetIds: idx === 0 ? [sceneCard.id, productCard.id] : [productCard.id],
    };
  });

  return {
    topic,
    plan,
    assetBible: [productCard, sceneCard],
    shotBindings,
  };
}
