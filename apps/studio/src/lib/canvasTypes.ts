/**
 * 云章无限画布的数据模型（v1）。
 *
 * 借鉴 infinite-canvas `types/canvas.ts` 的扁平模型 + Toonflow `canvasFiles.ts` 的标记字段。
 * 坐标全部是**世界坐标**：画布只有一层 `translate(x,y) scale(k)` transform，
 * 浮层用 `viewport.x + worldX * k` 反算屏幕坐标。不引入 react-flow / vue-flow。
 */

export type Viewport = { x: number; y: number; k: number };

export type NodeKind = "image" | "text" | "prompt" | "board" | "group";

export type CanvasNode = {
  id: string;
  kind: NodeKind;
  title: string;
  /** 世界坐标（节点左上角）。 */
  x: number;
  y: number;
  width: number;
  height: number;
  /** image: 资产绝对路径；text/prompt/board: 正文。 */
  content?: string;
  /** 图片节点记录的提示词（与提示词卡片互补）。 */
  prompt?: string;
  /** 成组：所属 group 节点 id；拖 group 时子节点一起走。 */
  parentId?: string;
  /** prompt 卡片挂到哪个节点；被挂节点移动时一起走。 */
  attachedTo?: string;
  /** 相对被挂节点的偏移（世界坐标）。 */
  offsetX?: number;
  offsetY?: number;
  /** 与 harness 账本同一套命名空间：bench: / task: / category: 等。 */
  labels?: string[];
  /** 节点颜色标签（边框/标题条着色）。 */
  color?: string;
  /** 节点记录的模型（沿用 harness run_config 语义）。 */
  model?: string;
  /** 图层顺序（Step 4 半结构化画板用，数值越大越靠前）。 */
  zIndex?: number;
  /** 可编辑文字层排版样式（Step 4）。 */
  textStyle?: {
    fontSize: number;
    fontWeight?: "normal" | "bold" | "600";
    color: string;
    align?: "left" | "center" | "right";
    fontFamily?: string;
    background?: string;
  };
  /** 标记 group 节点为「可导出画板（Artboard）」（Step 4）。 */
  artboard?: boolean;
};

export type CanvasEdge = {
  id: string;
  from: string;
  to: string;
  /** 连线上显示的文字（可空）。 */
  label?: string;
};

export type CanvasBoard = {
  /** 标记字段：借鉴 Toonflow 的 `toonflowCanvas`，用于文件嗅探与结构校验。 */
  yuncaiCanvas: true;
  version: 1;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  viewport: Viewport;
};

/** 各节点的默认尺寸（借鉴 infinite-canvas `constant/canvas.ts` 的 NODE_SPECS）。 */
export const NODE_SPECS: Record<NodeKind, { width: number; height: number; title: string }> = {
  image: { width: 280, height: 210, title: "图片" },
  text: { width: 240, height: 140, title: "文本" },
  prompt: { width: 220, height: 96, title: "提示词" },
  board: { width: 320, height: 200, title: "看板" },
  group: { width: 420, height: 300, title: "分组" },
};

export function newId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function createEmptyBoard(title = "未命名画布"): CanvasBoard {
  const now = new Date().toISOString();
  return {
    yuncaiCanvas: true,
    version: 1,
    id: newId("board"),
    title,
    createdAt: now,
    updatedAt: now,
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, k: 1 },
  };
}

export function createNode(
  kind: NodeKind,
  x: number,
  y: number,
  patch: Partial<CanvasNode> = {},
): CanvasNode {
  const spec = NODE_SPECS[kind];
  return {
    id: newId(kind),
    kind,
    title: spec.title,
    x,
    y,
    width: spec.width,
    height: spec.height,
    ...patch,
  };
}

/**
 * 解析 + 校验画布文档（借鉴 Toonflow `canvasFiles.ts` 的结构校验）。
 * 返回 null 表示不是合法画布；坏数据不会让页面崩。
 */
export function parseBoard(text: string | null): CanvasBoard | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<CanvasBoard>;
    if (v.yuncaiCanvas !== true || !Array.isArray(v.nodes) || !Array.isArray(v.edges)) {
      return null;
    }
    const vp = v.viewport;
    if (
      !vp ||
      !Number.isFinite(vp.x) ||
      !Number.isFinite(vp.y) ||
      !Number.isFinite(vp.k) ||
      vp.k <= 0
    ) {
      return null;
    }
    const ids = new Set(v.nodes.map((n) => n.id));
    // 边两端必须指向存在的节点（Toonflow 的防御性校验）。
    const edges = (v.edges as CanvasEdge[]).filter(
      (e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to,
    );
    return {
      yuncaiCanvas: true,
      version: 1,
      id: typeof v.id === "string" ? v.id : newId("board"),
      title: typeof v.title === "string" ? v.title : "未命名画布",
      createdAt: typeof v.createdAt === "string" ? v.createdAt : new Date().toISOString(),
      updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : new Date().toISOString(),
      nodes: (v.nodes as CanvasNode[]).filter(
        (n) =>
          n &&
          typeof n.id === "string" &&
          NODE_SPECS[n.kind as NodeKind] &&
          Number.isFinite(n.x) &&
          Number.isFinite(n.y),
      ),
      edges,
      viewport: vp,
    };
  } catch {
    return null;
  }
}



