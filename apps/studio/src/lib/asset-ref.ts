/**
 * 共享素材引用（AssetRef）：创作台 / 画布 / 资产库 / Harness 交接复用同一形状。
 *
 * 只存路径与元数据，绝不存图片二进制或 base64。各页面把自己的素材转成 AssetRef
 * 再交接，避免「创作台一套引用、画布一套、Harness 又一套」各自丢字段。
 *
 * 这里只放类型与纯函数；复制输入图 / 回收结果等副作用在 harness-api.service.ts。
 */
import { fileNameOf } from "./api";
import type { Asset } from "./assets";
import type { CanvasNode } from "./canvasTypes";
import type { ImageRef } from "./studioTurns";

/** 引用来源：如实标注这张图是从哪个入口带进来的。 */
export type AssetRefSource = "studio" | "canvas" | "assets" | "harness" | "upload";

/** 统一素材引用。path 是本地绝对路径；name 是文件名；尺寸可空（读不到就 null）。 */
export interface AssetRef {
  path: string;
  name: string;
  source: AssetRefSource;
  width?: number | null;
  height?: number | null;
}

/** 创作台「交给 harness」带过去的完整当前轮状态（不再只有 prompt+ratio）。 */
export interface StudioHandoff {
  prompt: string;
  ratio: string;
  /** 长边像素 */
  longEdge: number;
  count: number;
  /** 本轮实际引用图（改图任务必带；文生图为空数组） */
  refs: AssetRef[];
}

/**
 * 带去任务页的订单草稿。token 是「允许同一段文字再次触发」的 nonce，
 * 与凭据无关（凭据绝不进前端，见 harnessDraft / bridge_generate）。
 */
export interface HarnessOrderDraft {
  body: string;
  token: number;
  handoff: StudioHandoff;
}

/** provenance：一张输入图的「源路径 → 工作区路径」映射。 */
export interface ProvenanceEntry {
  source: string;
  workspace: string;
  name: string;
  width?: number | null;
  height?: number | null;
}

/** 取扩展名（小写，含点）；没有扩展名时回落 .png。 */
export function extOf(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot).toLowerCase() : ".png";
}

/** 输入图复制进工作区 inputs/ 后的文件名：ref-<序号><扩展名>。订单清单与复制共用它。 */
export function workspaceInputName(index: number, ref: AssetRef): string {
  return `ref-${index + 1}${extOf(ref.path)}`;
}

/** 创作台显式引用（ImageRef）→ AssetRef。 */
export function assetRefFromImageRef(ref: ImageRef, source: AssetRefSource = "studio"): AssetRef {
  return { path: ref.path, name: ref.name || fileNameOf(ref.path), source };
}

/** 资产库素材 → AssetRef（仅图片素材有意义）。 */
export function assetRefFromAsset(asset: Asset): AssetRef {
  return {
    path: asset.content,
    name: asset.title || fileNameOf(asset.content),
    source: "assets",
    width: asset.width ?? null,
    height: asset.height ?? null,
  };
}

/** 画布图片节点 → AssetRef；非图片节点返回 null。 */
export function assetRefFromCanvasNode(node: CanvasNode): AssetRef | null {
  if (node.kind !== "image" || !node.content) return null;
  return {
    path: node.content,
    name: node.title || fileNameOf(node.content),
    source: "canvas",
    width: node.width,
    height: node.height,
  };
}