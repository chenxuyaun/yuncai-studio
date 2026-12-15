/**
 * Step 4：画板半结构化组合器（Artboard Composer）。
 *
 * 将 AI 生成的留白底图与可编辑文字层（标题、副标题、行动号召）组织为一个
 * `group(artboard: true)`，用户可在画布中直接拖拽/改字/换色，并通过 `groupToPng` 合成导出。
 */
import { createNode, type CanvasNode } from "../canvasTypes";

export type ArtboardSpec = {
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  backgroundPath: string;
  prompt?: string;
  headline?: string;
  subheadline?: string;
  accentColor?: string;
};

export function composeArtboardNodes(spec: ArtboardSpec): CanvasNode[] {
  const group = createNode("group", spec.x, spec.y, {
    title: spec.title || "可编辑画板",
    width: spec.width,
    height: spec.height,
    artboard: true,
    zIndex: 0,
  });

  const bg = createNode("image", spec.x, spec.y, {
    title: "AI 视觉底图",
    width: spec.width,
    height: spec.height,
    content: spec.backgroundPath,
    prompt: spec.prompt,
    parentId: group.id,
    zIndex: 1,
  });

  const nodes: CanvasNode[] = [group, bg];

  if (spec.headline?.trim()) {
    nodes.push(
      createNode("text", spec.x + Math.round(spec.width * 0.08), spec.y + Math.round(spec.height * 0.12), {
        title: "主标题层",
        width: Math.round(spec.width * 0.84),
        height: Math.round(spec.height * 0.18),
        content: spec.headline.trim(),
        parentId: group.id,
        zIndex: 10,
        textStyle: {
          fontSize: Math.max(20, Math.round(spec.width * 0.05)),
          fontWeight: "bold",
          color: spec.accentColor || "#171B1F",
          align: "left",
        },
      }),
    );
  }

  if (spec.subheadline?.trim()) {
    nodes.push(
      createNode("text", spec.x + Math.round(spec.width * 0.08), spec.y + Math.round(spec.height * 0.32), {
        title: "副标题层",
        width: Math.round(spec.width * 0.72),
        height: Math.round(spec.height * 0.14),
        content: spec.subheadline.trim(),
        parentId: group.id,
        zIndex: 11,
        textStyle: {
          fontSize: Math.max(14, Math.round(spec.width * 0.026)),
          fontWeight: "normal",
          color: "#4B5563",
          align: "left",
        },
      }),
    );
  }

  return nodes;
}
