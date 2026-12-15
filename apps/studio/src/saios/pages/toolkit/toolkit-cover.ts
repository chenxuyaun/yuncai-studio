import { createDesignDocument } from "../../../core/document/schema/document.schema";
import type { DesignNode, TextNode } from "../../../core/document/schema/node.schema";
import { creativeRuntime, type DesignAssetMeta } from "../../../runtime/contracts/creative-runtime";
import { composeHanddrawPrompts, HANDRAW_RESOURCE_VERSION } from "./handraw/handraw-resources";
import type { CoverPlan } from "./toolkit-creative";

export interface LayeredCoverOptions {
  projectId?: string | null;
  /** 英文主题（可选）：保存工程时把英文提示词一起记进 aiSource。 */
  themeEn?: string;
}

export function buildLayeredCover(plan: CoverPlan, asset: DesignAssetMeta, jobId: string, projectId?: string | null, themeEn?: string) {
  const { width, height } = asset;
  const headerHeight = Math.round(height * 0.31);
  const inset = Math.round(width * 0.07);
  const textWidth = width - 2 * inset;
  const base = { visible: true, locked: false, opacity: 1, blendMode: "normal" } as const;
  const headlineSize = Math.max(6, Math.floor(Math.min(
    width * 0.07, headerHeight * 0.31, textWidth / Math.max(1, Math.ceil(plan.headline.length / 2)),
  )));
  const subtitleSize = Math.max(6, Math.floor(Math.min(width * 0.035, headerHeight * 0.14, textWidth / 28)));
  function textLayer(id: string, name: string, value: string, y: number, h: number, fontSize: number, isHeadline: boolean): TextNode {
    return {
      ...base, id, name, type: "text", text: value,
      transform: { x: inset, y, width: textWidth, height: h, rotation: 0 },
      style: {
        fontFamily: "Microsoft YaHei, PingFang SC, sans-serif",
        fontSize, fontWeight: isHeadline ? 700 : 500, color: isHeadline ? "#182032" : "#374151",
        lineHeight: 1.15, letterSpacing: 0, textAlign: "left",
      },
    };
  }
  const { promptZh, promptEn } = composeHanddrawPrompts({
    themeZh: plan.scene,
    themeEn,
    styleId: plan.styleId,
    layoutId: plan.layoutId,
    colorId: plan.colorId,
    usage: plan.usage,
  });
  const children: DesignNode[] = [
    {
      ...base, id: "cover-art", name: "手绘插画", type: "image", assetId: asset.sha256, src: asset.filePath,
      aiSource: {
        jobId,
        prompt: promptZh,
        promptEn,
        resourceVersion: HANDRAW_RESOURCE_VERSION,
        styleId: plan.styleId,
        layoutId: plan.layoutId,
        colorId: plan.colorId,
        usage: plan.usage,
      },
      transform: { x: 0, y: 0, width, height, rotation: 0 },
    },
    {
      ...base, id: "cover-title-panel", name: "标题底色", type: "shape", shapeKind: "rect",
      fill: "#FAF5E9", strokeWidth: 0, cornerRadius: 0,
      transform: { x: 0, y: 0, width, height: headerHeight, rotation: 0 },
    },
    textLayer("cover-title", "主标题", plan.headline, Math.round(headerHeight * 0.12), Math.round(headerHeight * 0.65), headlineSize, true),
  ];
  if (plan.subtitle) {
    children.push(textLayer("cover-subtitle", "副标题", plan.subtitle, Math.round(headerHeight * 0.75), Math.round(headerHeight * 0.23), subtitleSize, false));
  }
  return createDesignDocument({
    id: `doc-cover-${jobId}`,
    // 项目归属在执行层写进文档本身；未选择项目时保持 "default"（视为未归档）。
    projectId: projectId && projectId.trim() ? projectId : undefined,
    title: plan.headline,
    width,
    height,
    children,
  });
}

export async function saveLayeredCover(
  plan: CoverPlan,
  resultPath: string,
  jobId: string,
  options: LayeredCoverOptions = {},
): Promise<string> {
  const id = `doc-cover-${jobId}`;
  if (await creativeRuntime.documents.load(id)) return id;
  const asset = await creativeRuntime.assets.importFile(resultPath);
  const document = buildLayeredCover(plan, asset, jobId, options.projectId, options.themeEn);
  await creativeRuntime.documents.save(document);
  const saved = await creativeRuntime.documents.load(id);
  const title = saved?.document.children.find((node) => node.id === "cover-title");
  const image = saved?.document.children.find((node) => node.id === "cover-art");
  if (title?.type !== "text" || title.text !== plan.headline || image?.type !== "image" || image.assetId !== asset.sha256) {
    throw new Error("工程未通过重开核验。图片仍在生图历史中，可重试保存。");
  }
  return id;
}
