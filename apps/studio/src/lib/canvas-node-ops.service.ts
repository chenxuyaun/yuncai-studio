/**
 * 画布图变换（纯函数）。
 *
 * 这里只做「board 进 → board 出」，不碰 React state、不碰磁盘：
 * 对齐、等距分布、自动布局、复制/粘贴、删除、成组/解组、层级、挂随提示词卡片。
 *
 * 为什么单独抽：这些规则有边界条件（间隙下限、挂随关系、group 子节点位移），
 * 混在页面里既难读也没法单测。页面只负责把它们接到按钮和快捷键上。
 */
import { createNode, type CanvasBoard, type CanvasEdge, type CanvasNode } from "./canvasTypes";
import type { AlignKind } from "../components/canvas/CanvasSelectionToolbar";

/** 对齐方式（与选择工具条共用同一套字面量）。 */
export type AlignKindValue = AlignKind;

/** 统一刷新 `updatedAt`，避免每个调用点各写一遍。 */
export function touch(board: CanvasBoard): CanvasBoard {
  return { ...board, updatedAt: new Date().toISOString() };
}

/** 按 id 集合取节点（保持画布里的顺序）。 */
export function pickNodes(board: CanvasBoard, ids: Set<string>): CanvasNode[] {
  return board.nodes.filter((node) => ids.has(node.id));
}

/**
 * 对齐：以选中节点的整体包围盒为基准。
 *
 * @param board {CanvasBoard} 画布
 * @param ids {Set<string>} 参与对齐的节点
 * @param kind {AlignKindValue} 左/右/水平居中/上/下/垂直居中
 * @returns {CanvasBoard} 新画布（至少 2 个节点才会变）
 */
export function alignNodes(board: CanvasBoard, ids: Set<string>, kind: AlignKindValue): CanvasBoard {
  const nodes = pickNodes(board, ids);
  if (nodes.length < 2) return board;
  const minX = Math.min(...nodes.map((node) => node.x));
  const minY = Math.min(...nodes.map((node) => node.y));
  const maxX = Math.max(...nodes.map((node) => node.x + node.width));
  const maxY = Math.max(...nodes.map((node) => node.y + node.height));
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  const positions = new Map<string, { x: number; y: number }>();
  for (const node of nodes) {
    let x = node.x;
    let y = node.y;
    if (kind === "left") x = minX;
    if (kind === "right") x = maxX - node.width;
    if (kind === "hcenter") x = centerX - node.width / 2;
    if (kind === "top") y = minY;
    if (kind === "bottom") y = maxY - node.height;
    if (kind === "vcenter") y = centerY - node.height / 2;
    positions.set(node.id, { x: Math.round(x), y: Math.round(y) });
  }
  return touch({
    ...board,
    nodes: board.nodes.map((node) => (positions.has(node.id) ? { ...node, ...positions.get(node.id)! } : node)),
  });
}

export type DistributeResult = { board: CanvasBoard; notice?: string };

/**
 * 等距分布：首尾不动，中间按「盒子间隙相等」排。
 *
 * 间隙有 16px 下限：节点总尺寸超过首尾跨度时（会算出负间隙），
 * 把末尾顺延，避免叠在一起。
 *
 * @param board {CanvasBoard} 画布
 * @param ids {Set<string>} 参与分布的节点（至少 3 个）
 * @param axis {"h" | "v"} 水平 / 垂直
 */
export function distributeNodes(board: CanvasBoard, ids: Set<string>, axis: "h" | "v"): DistributeResult {
  const nodes = [...pickNodes(board, ids)];
  if (nodes.length < 3) {
    return { board, notice: "等距分布至少需要 3 个节点" };
  }
  nodes.sort((a, b) => (axis === "h" ? a.x - b.x : a.y - b.y));
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  const sizeOf = (node: CanvasNode) => (axis === "h" ? node.width : node.height);
  const start = (axis === "h" ? first.x : first.y) + sizeOf(first);
  const end = axis === "h" ? last.x : last.y;
  const totalMiddle = nodes.slice(1, -1).reduce((sum, node) => sum + sizeOf(node), 0);
  const rawGap = (end - start - totalMiddle) / (nodes.length - 1);
  const gap = Math.max(16, rawGap);
  let cursor = start;
  const positions = new Map<string, number>();
  for (let i = 1; i < nodes.length - 1; i++) {
    cursor += gap;
    positions.set(nodes[i].id, Math.round(cursor));
    cursor += sizeOf(nodes[i]);
  }
  if (rawGap < 16) {
    positions.set(last.id, Math.round(start + totalMiddle + gap * (nodes.length - 1)));
  }
  return {
    board: touch({
      ...board,
      nodes: board.nodes.map((node) => {
        const value = positions.get(node.id);
        if (value === undefined) return node;
        return axis === "h" ? { ...node, x: value } : { ...node, y: value };
      }),
    }),
  };
}

/**
 * 自动布局（借鉴 Toonflow 的 arrangeCanvas）。
 *
 * - 有连线：按拓扑分层从左到右排，同层从上到下堆叠
 * - 无连线：3 列网格
 * 只排顶层节点；group 的子节点跟着 group 的位移走。
 *
 * @param board {CanvasBoard} 画布
 * @returns {CanvasBoard} 排好位置的画布
 */
export function autoLayoutBoard(board: CanvasBoard): CanvasBoard {
  const tops = board.nodes.filter((node) => !node.parentId);
  if (tops.length === 0) return board;
  const topIds = new Set(tops.map((node) => node.id));
  const edges = board.edges.filter((edge) => topIds.has(edge.from) && topIds.has(edge.to));
  const COLUMN_WIDTH = 380;
  const ROW_HEIGHT = 220;
  const positions = new Map<string, { x: number; y: number }>();

  if (edges.length > 0) {
    const layer = new Map<string, number>();
    const incoming = new Map<string, number>();
    tops.forEach((node) => incoming.set(node.id, 0));
    edges.forEach((edge) => incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1));
    const queue: string[] = tops.filter((node) => (incoming.get(node.id) ?? 0) === 0).map((node) => node.id);
    queue.forEach((id) => layer.set(id, 0));
    // guard 防环：坏数据里出现环时也要能退出
    let guard = 0;
    while (queue.length > 0 && guard++ < 10_000) {
      const current = queue.shift()!;
      const level = layer.get(current) ?? 0;
      for (const edge of edges.filter((item) => item.from === current)) {
        layer.set(edge.to, Math.max(layer.get(edge.to) ?? 0, level + 1));
        queue.push(edge.to);
      }
    }
    tops.forEach((node) => {
      if (!layer.has(node.id)) layer.set(node.id, 0);
    });
    const perLayer = new Map<number, number>();
    tops
      .slice()
      .sort((a, b) => (layer.get(a.id) ?? 0) - (layer.get(b.id) ?? 0))
      .forEach((node) => {
        const level = layer.get(node.id) ?? 0;
        const row = perLayer.get(level) ?? 0;
        perLayer.set(level, row + 1);
        positions.set(node.id, { x: 80 + level * COLUMN_WIDTH, y: 80 + row * ROW_HEIGHT });
      });
  } else {
    tops.forEach((node, index) => {
      positions.set(node.id, {
        x: 80 + (index % 3) * COLUMN_WIDTH,
        y: 80 + Math.floor(index / 3) * ROW_HEIGHT,
      });
    });
  }

  const groupDelta = new Map<string, { dx: number; dy: number }>();
  board.nodes.forEach((node) => {
    if (node.kind === "group" && positions.has(node.id)) {
      const target = positions.get(node.id)!;
      groupDelta.set(node.id, { dx: target.x - node.x, dy: target.y - node.y });
    }
  });
  if (groupDelta.size === 0) {
    return touch({
      ...board,
      nodes: board.nodes.map((node) => (positions.has(node.id) ? { ...node, ...positions.get(node.id)! } : node)),
    });
  }
  return touch({
    ...board,
    nodes: board.nodes.map((node) => {
      if (positions.has(node.id)) return { ...node, ...positions.get(node.id)! };
      const delta = node.parentId ? groupDelta.get(node.parentId) : undefined;
      return delta ? { ...node, x: node.x + delta.dx, y: node.y + delta.dy } : node;
    }),
  });
}

/** 复制后重建挂随关系：宿主也被复制时，卡片跟着新的宿主走。 */
function relinkAttachments(clones: CanvasNode[], sources: CanvasNode[], idMap: Map<string, string>) {
  clones.forEach((clone, index) => {
    const source = sources[index];
    if (source.attachedTo && idMap.has(source.attachedTo)) {
      clone.attachedTo = idMap.get(source.attachedTo);
      clone.offsetX = source.offsetX;
      clone.offsetY = source.offsetY;
      return;
    }
    clone.attachedTo = undefined;
    clone.offsetX = undefined;
    clone.offsetY = undefined;
  });
}

/** 复制节点：偏移 24px，保留组内挂随关系。 */
export function duplicateNodes(board: CanvasBoard, ids: Set<string>): { board: CanvasBoard; ids: string[] } | null {
  const sources = pickNodes(board, ids);
  if (sources.length === 0) return null;
  const idMap = new Map<string, string>();
  const clones = sources.map((node) => {
    const { id: _sourceId, x, y, ...rest } = node;
    const clone = createNode(node.kind, x + 24, y + 24, rest);
    idMap.set(node.id, clone.id);
    return clone;
  });
  relinkAttachments(clones, sources, idMap);
  return {
    board: touch({ ...board, nodes: [...board.nodes, ...clones] }),
    ids: clones.map((clone) => clone.id),
  };
}

/** 粘贴：偏移 32px，同样保留挂随关系。 */
export function pasteNodes(board: CanvasBoard, clip: CanvasNode[]): { board: CanvasBoard; ids: string[] } | null {
  if (clip.length === 0) return null;
  const idMap = new Map<string, string>();
  const clones = clip.map((node) => {
    const { id: _sourceId, x, y, ...rest } = node;
    const clone = createNode(node.kind, x + 32, y + 32, rest);
    idMap.set(node.id, clone.id);
    return clone;
  });
  relinkAttachments(clones, clip, idMap);
  return {
    board: touch({ ...board, nodes: [...board.nodes, ...clones] }),
    ids: clones.map((clone) => clone.id),
  };
}

/**
 * 删除节点：挂随的提示词卡片一起删，两端失效的连线一起删。
 *
 * @param board {CanvasBoard} 画布
 * @param ids {Set<string>} 要删除的节点
 */
export function deleteNodes(board: CanvasBoard, ids: Set<string>): CanvasBoard {
  const removeIds = new Set(ids);
  board.nodes.forEach((node) => {
    if (node.attachedTo && removeIds.has(node.attachedTo)) removeIds.add(node.id);
  });
  return touch({
    ...board,
    nodes: board.nodes.filter((node) => !removeIds.has(node.id)),
    edges: board.edges.filter((edge) => !removeIds.has(edge.from) && !removeIds.has(edge.to)),
  });
}

/** 删除一条连线。 */
export function deleteEdge(board: CanvasBoard, edgeId: string): CanvasBoard {
  return touch({ ...board, edges: board.edges.filter((edge) => edge.id !== edgeId) });
}

/** 改连线标签。 */
export function setEdgeLabel(board: CanvasBoard, edgeId: string, label: string): CanvasBoard {
  return touch({
    ...board,
    edges: board.edges.map((edge) => (edge.id === edgeId ? { ...edge, label } : edge)),
  });
}

export type GroupResult = { board: CanvasBoard; groupId: string } | { notice: string };

/** 成组：包围盒外扩 16px（顶部 40px 留给标题条）建 group，子节点记 parentId。 */
export function groupNodes(board: CanvasBoard, ids: Set<string>): GroupResult {
  const nodes = pickNodes(board, ids).filter((node) => node.kind !== "group");
  if (nodes.length < 2) return { notice: "成组至少需要 2 个节点" };
  const minX = Math.min(...nodes.map((node) => node.x)) - 16;
  const minY = Math.min(...nodes.map((node) => node.y)) - 40;
  const maxX = Math.max(...nodes.map((node) => node.x + node.width)) + 16;
  const maxY = Math.max(...nodes.map((node) => node.y + node.height)) + 16;
  const group = createNode("group", minX, minY, {
    title: "分组",
    width: Math.max(200, maxX - minX),
    height: Math.max(140, maxY - minY),
  });
  const childIds = new Set(nodes.map((node) => node.id));
  const next = board.nodes.map((node) => (childIds.has(node.id) ? { ...node, parentId: group.id } : node));
  // group 插在第一个子节点之前，保证容器画在子节点下面
  const firstIndex = board.nodes.findIndex((node) => childIds.has(node.id));
  next.splice(firstIndex < 0 ? next.length : firstIndex, 0, group);
  return { board: touch({ ...board, nodes: next }), groupId: group.id };
}

export type UngroupResult = { board: CanvasBoard; count: number } | { notice: string };

/** 解组：删掉 group 节点，子节点保留（清 parentId），连到 group 的线一起删。 */
export function ungroupNodes(board: CanvasBoard, ids: Set<string>): UngroupResult {
  const groups = pickNodes(board, ids).filter((node) => node.kind === "group");
  if (groups.length === 0) return { notice: "先选中一个分组" };
  const groupIds = new Set(groups.map((group) => group.id));
  return {
    board: touch({
      ...board,
      nodes: board.nodes
        .filter((node) => !groupIds.has(node.id))
        .map((node) => (node.parentId && groupIds.has(node.parentId) ? { ...node, parentId: undefined } : node)),
      edges: board.edges.filter((edge) => !groupIds.has(edge.from) && !groupIds.has(edge.to)),
    }),
    count: groups.length,
  };
}

/** 键盘微移：被选中的节点 + 挂在它们身上的卡片一起走。 */
export function nudgeNodes(board: CanvasBoard, ids: Set<string>, dx: number, dy: number): CanvasBoard {
  if (ids.size === 0) return board;
  return touch({
    ...board,
    nodes: board.nodes.map((node) =>
      ids.has(node.id) || (node.attachedTo && ids.has(node.attachedTo))
        ? { ...node, x: node.x + dx, y: node.y + dy }
        : node,
    ),
  });
}

/** 层级：置顶 / 置底。 */
export function reorderNode(board: CanvasBoard, id: string, toEnd: boolean): CanvasBoard {
  const node = board.nodes.find((item) => item.id === id);
  if (!node) return board;
  const rest = board.nodes.filter((item) => item.id !== id);
  return touch({ ...board, nodes: toEnd ? [...rest, node] : [node, ...rest] });
}

/** 给图片节点挂一张提示词卡片（放右侧 16px、下移 20px）。 */
export function attachPromptCard(
  board: CanvasBoard,
  hostId: string,
): { board: CanvasBoard; cardId: string } | null {
  const host = board.nodes.find((node) => node.id === hostId && node.kind === "image");
  if (!host) return null;
  const card = createNode("prompt", host.x + host.width + 16, host.y + 20, {
    title: "提示词",
    content: host.prompt ?? "",
    attachedTo: host.id,
    offsetX: host.width + 16,
    offsetY: 20,
  });
  return { board: touch({ ...board, nodes: [...board.nodes, card] }), cardId: card.id };
}

/** 加一条连线（同一对节点已连过就跳过）。 */
export function connectNodes(board: CanvasBoard, from: string, to: string): CanvasBoard | null {
  if (!from || !to || from === to) return null;
  if (board.edges.some((edge) => edge.from === from && edge.to === to)) return null;
  const edge: CanvasEdge = {
    id: `edge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    from,
    to,
  };
  return touch({ ...board, edges: [...board.edges, edge] });
}

