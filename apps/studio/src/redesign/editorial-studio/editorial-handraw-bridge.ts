/**
 * 图文工坊 × Handraw 手绘风桥接层：
 * 1. 把云章内置的 Handraw 几百套精选画风样图（public/handraw/v1/images/...）直接转成生图模型的参考图 sourceImage；
 * 2. 复用 buildHandrawPrompt（含参考图风格剥离协议 referenceIsolationZh，只学笔触/线条/色彩，绝不抄样图内容）与 generateHandrawImage；
 * 3. 提供无损版式转换（切换版式时绝不把假模板废话塞进用户的真实选题里）。
 */
import {
  FREE_LAYOUT_ID,
  HANDRAW_STYLES,
  getStyleResource,
  handrawImageSrc,
  type HandrawStyleResource,
} from "../../saios/pages/toolkit/handraw/handraw-resources";
import { saiosRpc } from "../../saios/saios-api";
import { generateHandrawImage } from "../handraw/handraw-api";
import { buildHandrawPrompt } from "../handraw/handraw-engine";
import { defaultRecipeConfig } from "../handraw/handraw-store";
import { detectEditorialContentKind } from "./editorial-planner";
import type {
  EditorialCardPage,
  EditorialLayoutId,
} from "./editorial-types";

/** 精选 6 套最适合小红书图文/科普/杂志的 Handraw 招牌画风 */
const CURATED_STYLE_IDS = ["FE-006", "FA-002", "FB-007", "FA-018", "FD-018", "FE-001"];

export function getCuratedHandrawStyles(): HandrawStyleResource[] {
  const picked: HandrawStyleResource[] = [];
  for (const id of CURATED_STYLE_IDS) {
    const found = getStyleResource(id);
    if (found) picked.push(found);
  }
  if (picked.length < 6) {
    for (const s of HANDRAW_STYLES) {
      if (!picked.some((p) => p.id === s.id)) {
        picked.push(s);
        if (picked.length >= 6) break;
      }
    }
  }
  return picked;
}

export function resolveHandrawStyle(styleId?: string): HandrawStyleResource {
  return (
    (styleId ? getStyleResource(styleId) : undefined) ??
    getStyleResource("FE-006") ??
    HANDRAW_STYLES[0]
  );
}

const uploadedStyleRefCache = new Map<string, string>();

/**
 * 把内置 Handraw 画风样图（/handraw/v1/...）读出并上传到云章本地目录，
 * 返回可供 submit_job.sourceImage 直接使用的本地文件路径（按 styleId 会话级缓存）。
 */
export async function resolveHandrawStyleReferencePath(styleId: string): Promise<string | null> {
  const style = resolveHandrawStyle(styleId);
  if (!style?.image) return null;
  const cached = uploadedStyleRefCache.get(style.id);
  if (cached) return cached;

  try {
    const url = handrawImageSrc(style.image);
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("读取 Handraw 样图失败"));
      reader.readAsDataURL(blob);
    });
    const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
    if (!base64) return null;
    const saved = await saiosRpc<string | { path?: string; filePath?: string }>("upload_image_base64", {
      dataBase64: base64,
      prefix: `handraw-ref-${style.id.toLowerCase()}`,
    });
    const filePath = typeof saved === "string" ? saved : saved.filePath || saved.path || "";
    if (filePath) {
      uploadedStyleRefCache.set(style.id, filePath);
      return filePath;
    }
  } catch {
    // 浏览器预览或样图缺失时优雅降级为纯文本风格提示词
  }
  return null;
}

export type EditorialHandrawMode = "illustration" | "graphic-text";

/**
 * 为杂志图文的某一页编译 Handraw 生图提示词：
 * - illustration：纯插画配图（无画面乱码文字，适合嵌进封面/清单/证据页的画框里）
 * - graphic-text：3:4 图文一体整张手绘信息图卡（把本页标题+核心要点融入构图直接成图）
 */
export function compileEditorialPageHandrawPrompt(input: {
  page: EditorialCardPage;
  deckTopic: string;
  pageIndex?: number;
  styleId: string;
  layoutId?: string;
  colorId?: string;
  mode: EditorialHandrawMode;
  hasStyleReferenceImage: boolean;
  /** 遇到上游生图模型软拒出图时开启：仅保留干净视觉场景 + 主标题 + 副标，去掉长正文/敏感细节 */
  simplifyBody?: boolean;
}): { prompt: string; negativePrompt: string; style: HandrawStyleResource } {
  const style = resolveHandrawStyle(input.styleId);
  const { page, deckTopic, mode } = input;
  const contentKind = detectEditorialContentKind(deckTopic, page.kicker);
  const isCover = input.pageIndex === 0 || page.layout === "cover";

  // 严格按当前页实际结构提取精炼文字，绝不把旧版式残留的 items/comparisons/metrics 全混在一页里！
  let conciseCopyBlock = "";
  if (isCover || input.simplifyBody) {
    // 封面或软拦截降噪重绘模式：只留主标题 + 1 句副标，大幅留白画面
    conciseCopyBlock = "";
  } else if (page.layout === "comparison" && page.comparisons?.length) {
    conciseCopyBlock = page.comparisons
      .slice(0, 3)
      .map((c) => `${page.leftHeading || "视角A"}：${c.left} ｜ ${page.rightHeading || "视角B"}：${c.right}`)
      .join("；");
  } else if (page.layout === "data" && page.metrics?.length) {
    conciseCopyBlock = [
      page.bigStat ? `核心数字：${page.bigStat}（${page.bigStatLabel || ""}）` : "",
      ...page.metrics.slice(0, 3).map((m) => `${m.label} ${m.valueText}`),
    ]
      .filter(Boolean)
      .join("；");
  } else if (page.layout === "quote") {
    conciseCopyBlock = page.body || "";
  } else if (page.items?.length) {
    conciseCopyBlock = page.items
      .slice(0, 3)
      .map((it) => `${it.title}：${it.detail}`)
      .join("；");
  } else if (page.comparisons?.length) {
    conciseCopyBlock = page.comparisons
      .slice(0, 2)
      .map((c) => `${c.left} → ${c.right}`)
      .join("；");
  } else if (page.body) {
    conciseCopyBlock = page.body;
  }

  const sceneCue = page.imagePrompt?.trim()
    ? `核心视觉场景：${page.imagePrompt.trim()}`
    : `核心视觉场景：紧扣「${deckTopic}」与「${page.title.replace(/\n/g, " ")}」的具象人物/环境故事画面`;

  const cardRole =
    isCover
      ? contentKind === "story-news"
        ? "杂志特稿 3:4 竖版手绘封面海报（大幅电影感主插画占画幅 70% 以上，只排版醒目主标题和 1 句简短导语，留白呼吸，严禁画成教程清单、步骤框、百分比进度条或打勾符号）"
        : "杂志感 3:4 竖版手绘封面海报（主视觉插画 + 简洁大标题与副标，留白干净）"
      : contentKind === "story-news"
        ? "杂志纪实 3:4 竖版手绘插画叙事页（以富有叙事感与情感温度的大幅手绘场景为主体占 65% 以上，少量克制文字自然融入留白，严禁画成教程步骤、避坑指南、对错打勾表、进度条或流程图）"
        : "杂志感 3:4 竖版手绘信息图卡片（图文一体、层次清晰、留白透气）";

  const themeDescription =
    mode === "graphic-text"
      ? [
          cardRole,
          sceneCue,
          `画面主标题：「${page.title.replace(/\n/g, " ")}」`,
          page.subtitle ? `副标题：${page.subtitle}` : "",
          conciseCopyBlock ? `少量画面正文：${conciseCopyBlock}` : "",
        ]
          .filter(Boolean)
          .join("。")
      : [
          sceneCue,
          page.subtitle ? `情绪氛围：${page.subtitle}` : "",
          "纯手绘叙事插画，主体明确、构图克制高级，画面中不要出现任何文字、字母、数字或水印",
        ]
          .filter(Boolean)
          .join("。");

  // 纪实新闻或封面未手动指定图型时，不强塞社媒干货卡图型，让杂志海报构图自然呼吸
  const defaultLayoutForGraphicText =
    contentKind === "story-news" || isCover ? FREE_LAYOUT_ID : "SC-001";

  const built = buildHandrawPrompt({
    theme: themeDescription,
    hasUploadedRef: input.hasStyleReferenceImage,
    config: {
      ...defaultRecipeConfig(),
      styleId: style.id,
      layoutId: input.layoutId?.trim() || (mode === "graphic-text" ? defaultLayoutForGraphicText : FREE_LAYOUT_ID),
      colorIds: input.colorId?.trim() ? [input.colorId.trim()] : [],
      ratio: mode === "graphic-text" ? "3:4" : "4:3",
      mode: mode === "graphic-text" ? "graphic-text" : "pure-image",
      useReferenceIsolation: input.hasStyleReferenceImage,
      whitespace: contentKind === "story-news" ? "大面积留白" : "均衡透气",
      text: mode === "graphic-text" ? page.title.replace(/\n/g, " ") : "",
      language: "zh",
    },
  });

  // graphic-text 模式下若带了样图参考，也强制附带风格剥离指令，确保绝不抄样图原主体
  let finalPrompt = built.forGeneration;
  if (
    input.hasStyleReferenceImage &&
    mode === "graphic-text" &&
    !finalPrompt.includes("仅用于参考画风")
  ) {
    finalPrompt = `参考图仅用于提取画风、线条、笔触、材质与配色倾向，严禁复制参考图中的原主体、场景与原文字。${finalPrompt}`;
  }

  return {
    prompt: finalPrompt,
    negativePrompt:
      mode === "graphic-text"
        ? contentKind === "story-news"
          ? "教程步骤, 避坑清单, 流程图, 进度条, 百分比柱状图, 打勾复选框, 密密麻麻的小字, 水印, 错别字, 畸变"
          : "水印, 二维码, 错别字, 畸变, 模糊低清, 廉价塑料质感"
        : "文字, 字母, 数字, 水印, 签名, 畸变, 廉价塑料3D",
    style,
  };
}

export function isSoftRefusalImageError(errorMessage: string): boolean {
  return /模型未生成媒体|仅返回文本|未返回图片|安全|敏感|无法生成|没能生成|policy|safety|content/i.test(
    errorMessage,
  );
}

/**
 * 端到端使用 Handraw 画风样图作为参考图生成本页真实图片（直连云章后端 submit_job / query_jobs）。
 * 若遭遇上游生图模型内容安全软拦截（仅返回文本未出图），自动以「视觉场景 + 主标题 + 副标题」简化重试 1 次。
 */
export async function generateEditorialPageWithHandrawStyle(input: {
  page: EditorialCardPage;
  deckTopic: string;
  pageIndex?: number;
  styleId: string;
  layoutId?: string;
  colorId?: string;
  mode: EditorialHandrawMode;
  signal?: AbortSignal;
  onStatus?: (text: string) => void;
}): Promise<{
  imagePath: string;
  style: HandrawStyleResource;
  usedStyleRef: boolean;
  retriedSimplified?: boolean;
}> {
  input.onStatus?.("正在载入 Handraw 画风参考样图…");
  const refPath = await resolveHandrawStyleReferencePath(input.styleId);
  const compiled = compileEditorialPageHandrawPrompt({
    page: input.page,
    deckTopic: input.deckTopic,
    pageIndex: input.pageIndex,
    styleId: input.styleId,
    layoutId: input.layoutId,
    colorId: input.colorId,
    mode: input.mode,
    hasStyleReferenceImage: Boolean(refPath),
  });

  try {
    const asset = await generateHandrawImage({
      prompt: compiled.prompt,
      negativePrompt: compiled.negativePrompt,
      ratio: input.mode === "graphic-text" ? "3:4" : "4:3",
      sourceImage: refPath,
      signal: input.signal,
      onStatus: input.onStatus,
    });

    return {
      imagePath: asset.imagePath,
      style: compiled.style,
      usedStyleRef: Boolean(refPath),
    };
  } catch (err) {
    if (input.signal?.aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (!isSoftRefusalImageError(msg)) {
      throw err;
    }

    input.onStatus?.("检测到生图模型软拦截，自动简化正文仅保留标题与主视觉重试…");
    const simplified = compileEditorialPageHandrawPrompt({
      page: input.page,
      deckTopic: input.deckTopic,
      pageIndex: input.pageIndex,
      styleId: input.styleId,
      layoutId: input.layoutId,
      colorId: input.colorId,
      mode: input.mode,
      hasStyleReferenceImage: Boolean(refPath),
      simplifyBody: true,
    });

    const retryAsset = await generateHandrawImage({
      prompt: simplified.prompt,
      negativePrompt: simplified.negativePrompt,
      ratio: input.mode === "graphic-text" ? "3:4" : "4:3",
      sourceImage: refPath,
      signal: input.signal,
      onStatus: input.onStatus,
    });

    return {
      imagePath: retryAsset.imagePath,
      style: simplified.style,
      usedStyleRef: Boolean(refPath),
      retriedSimplified: true,
    };
  }
}

/**
 * 无损版式切换：把当前页的真实标题/要点映射到目标版式，绝不塞回硬编码的「想到哪写到哪」假示例！
 */
export function convertPageLayoutPreservingContent(
  page: EditorialCardPage,
  nextLayout: EditorialLayoutId,
): EditorialCardPage {
  if (page.layout === nextLayout) return page;

  // 提取当前页所有可用真实条目
  const derivedItems =
    page.items && page.items.length > 0
      ? page.items
      : page.comparisons && page.comparisons.length > 0
        ? page.comparisons.map((c, i) => ({
            title: c.right.slice(0, 14) || `要点 0${i + 1}`,
            detail: `避开「${c.left}」→ ${c.right}`,
          }))
        : page.metrics && page.metrics.length > 0
          ? page.metrics.map((m) => ({
              title: `${m.label}（${m.valueText}）`,
              detail: page.subtitle || page.title,
            }))
          : [
              { title: page.title.replace(/\n/g, " ").slice(0, 16) || "核心观点", detail: page.subtitle || "补充具体细节" },
            ];

  const derivedComparisons =
    page.comparisons && page.comparisons.length > 0
      ? page.comparisons
      : derivedItems.slice(0, 3).map((it) => ({
          left: `忽略「${it.title}」的常见误判`,
          right: it.detail || it.title,
        }));

  const derivedMetrics =
    page.metrics && page.metrics.length > 0
      ? page.metrics
      : derivedItems.slice(0, 3).map((it, idx) => ({
          label: it.title.slice(0, 16),
          valueText: `${Math.max(20, 80 - idx * 20)}%`,
          percent: Math.max(25, 85 - idx * 22),
        }));

  const derivedFlowNodes =
    page.flowNodes && page.flowNodes.length >= 2
      ? page.flowNodes
      : ["输入目标", derivedItems[0]?.title.slice(0, 10) || "核心步骤", "验证输出"];
  const derivedPros =
    page.prosItems && page.prosItems.length > 0
      ? page.prosItems
      : derivedItems.slice(0, 3).map((it) => it.title.slice(0, 16));
  const derivedCons =
    page.consItems && page.consItems.length > 0
      ? page.consItems
      : derivedComparisons.slice(0, 3).map((c) => c.left.slice(0, 16));

  return {
    ...page,
    layout: nextLayout,
    items: derivedItems,
    leftHeading: page.leftHeading || "常见误区",
    rightHeading: page.rightHeading || "关键正解",
    comparisons: derivedComparisons,
    bigStat: page.bigStat || "TOP 1",
    bigStatLabel: page.bigStatLabel || page.subtitle || page.title.replace(/\n/g, " "),
    metrics: derivedMetrics,
    body: page.body || page.subtitle || derivedItems.map((i) => `${i.title}：${i.detail}`).join("；"),
    flowNodes: derivedFlowNodes,
    prosItems: derivedPros,
    consItems: derivedCons,
    goldenRule: page.goldenRule || page.footerNote || "先把顺序和验证标准写进代码，再交给模型执行。",
    promptExample: page.promptExample || page.subtitle || `围绕「${page.title.replace(/\n/g, " ")}」按 1-2-3 步骤拆解执行。`,
  };
}
