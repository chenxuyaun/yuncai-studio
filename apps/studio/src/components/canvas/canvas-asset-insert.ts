/**
 * 「从资产库加图」落画布的纯函数。
 *
 * 选择器只管选了哪些素材；落在哪、连不连线是画布的事，收在这里：
 * - 有锚点（当前单选节点）：新节点排到锚点右侧，锚点向每个新节点连一条边
 *   （和 prompt 卡生成图片的连线方向一致：素材进画面，从锚点指过去）。
 * - 没锚点：从传入的 origin（视口中心/内容右侧）起排，每行 3 个、留间距。
 * - 图片素材落 image 节点、文本素材落 text 节点；labels 带 `asset:<id>`，
 *   与 harness 账本同一套命名空间，能反查来源素材。
 */
import type { Asset } from "../../lib/assets";
import {
  createNode,
  NODE_SPECS,
  type CanvasBoard,
  type CanvasEdge,
  type NodeKind,
} from "../../lib/canvasTypes";

const GAP = 28;
const PER_ROW = 3;
/** 锚点右侧的起排距离（跟 RunDrawer 的 nextImportOrigin 用同一档间距）。 */
const ANCHOR_GAP = 80;

export function assetNodeKind(asset: Asset): NodeKind {
  return asset.kind === "image" ? "image" : "text";
}

/** 落点起点：有锚点从锚点右侧开始；否则用调用方给的 origin。 */
export function computeAssetOrigin(
  board: CanvasBoard,
  anchorId: string | null,
  fallback: { x: number; y: number },
): { x: number; y: number } {
  if (anchorId) {
    const anchor = board.nodes.find((node) => node.id === anchorId);
    if (anchor) return { x: anchor.x + anchor.width + ANCHOR_GAP, y: anchor.y };
  }
  return fallback;
}

export type AssetInsertResult = {
  board: CanvasBoard;
  nodeIds: string[];
  edgesAdded: number;
};

/** 把一批素材排成网格落进画布（纯函数：返回新 board，不改入参）。 */
export function insertAssetsIntoBoard(
  board: CanvasBoard,
  assets: Asset[],
  origin: { x: number; y: number },
  anchorId: string | null = null,
): AssetInsertResult {
  if (assets.length === 0) return { board, nodeIds: [], edgesAdded: 0 };
  // 列宽/行高按这一批里最宽的/最高的素材算：图字混排也排得整齐
  const colWidth = Math.max(...assets.map((asset) => NODE_SPECS[assetNodeKind(asset)].width)) + GAP;
  const rowHeight = Math.max(...assets.map((asset) => NODE_SPECS[assetNodeKind(asset)].height)) + GAP;
  const nodes = assets.map((asset, index) =>
    createNode(assetNodeKind(asset), origin.x + (index % PER_ROW) * colWidth, origin.y + Math.floor(index / PER_ROW) * rowHeight, {
      content: asset.content,
      title: asset.title || (assetNodeKind(asset) === "image" ? "图片素材" : "文本素材"),
      prompt: asset.prompt,
      labels: [`asset:${asset.id}`],
    }),
  );
  const anchored = !!anchorId && board.nodes.some((node) => node.id === anchorId);
  const edges: CanvasEdge[] = anchored
    ? nodes.map((node) => ({ id: `edge-${anchorId}-${node.id}`, from: anchorId!, to: node.id }))
    : [];
  return {
    board: {
      ...board,
      nodes: [...board.nodes, ...nodes],
      edges: [...board.edges, ...edges],
    },
    nodeIds: nodes.map((node) => node.id),
    edgesAdded: edges.length,
  };
}
