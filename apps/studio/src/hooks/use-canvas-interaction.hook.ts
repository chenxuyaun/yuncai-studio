/**
 * 交互层：选中、拖拽、缩放、框选、连线、右键菜单。
 *
 * 指针事件统一挂在画布容器（背景）上，节点只在按下时把事件转进来——
 * 这样「拖出画布」「拖到另一个节点上」都不会丢事件。
 *
 * 关键约定（吃过亏的地方）：
 * - 吸附只对拖动的**锚点节点**算一次，再把同一个 delta 应用到所有被拖节点，
 *   否则多选拖动时每个节点各自取整会散架；
 * - 挂随的提示词卡片跟着宿主走，位置 = 宿主原点 + delta + 自己的偏移。
 */
import { useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

import type { CanvasBoard, CanvasNode, Viewport } from "../lib/canvasTypes";
import { scheduleSave } from "../lib/canvasStore";

export const GRID_SNAP = 20;

/** 网格吸附：开 = 对齐 20px 网格，关 = 只取整。 */
export const snapValue = (value: number, on: boolean) =>
  on ? Math.round(value / GRID_SNAP) * GRID_SNAP : Math.round(value);

type DragState = {
  ids: string[];
  startX: number;
  startY: number;
  origins: Record<string, { x: number; y: number }>;
};

type ResizeState = {
  id: string;
  startX: number;
  startY: number;
  w0: number;
  h0: number;
};

type BoxState = { sx: number; sy: number; wx: number; wy: number; additive: boolean };

export type CanvasMenuState = {
  x: number;
  y: number;
  world: { x: number; y: number };
  nodeId: string | null;
};

type Options = {
  board: CanvasBoard;
  boardRef: React.MutableRefObject<CanvasBoard>;
  boardName: string;
  commit: (next: CanvasBoard, immediate?: boolean) => void;
  containerRef: React.RefObject<HTMLDivElement | null>;
  nameRef: React.MutableRefObject<string>;
  pushHistory: (source: CanvasBoard) => void;
  setBoard: (next: CanvasBoard) => void;
  setViewport: (viewport: Viewport) => void;
  snap: boolean;
  toWorld: (clientX: number, clientY: number) => { x: number; y: number };
};

export type CanvasInteraction = ReturnType<typeof useCanvasInteraction>;

export function useCanvasInteraction(options: Options) {
  const { board, boardRef, commit, containerRef, nameRef, pushHistory, setBoard, setViewport, snap, toWorld } =
    options;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [menu, setMenu] = useState<CanvasMenuState | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);
  const boxRef = useRef<BoxState | null>(null);

  /** 单选 / 追加（Ctrl 点击）。 */
  const selectNode = (id: string, additive: boolean) => {
    setSelectedEdge(null);
    setSelected((previous) => {
      if (!additive) return new Set([id]);
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const clearSelection = () => {
    setSelected(new Set());
    setSelectedEdge(null);
    setConnectFrom(null);
  };

  /** 背景按下：shift 起框选，否则清空选择。 */
  const onBackgroundDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-canvas-interactive]")) return;
    if (event.shiftKey) {
      const world = toWorld(event.clientX, event.clientY);
      boxRef.current = {
        sx: event.clientX,
        sy: event.clientY,
        wx: world.x,
        wy: world.y,
        additive: true,
      };
      setBox({ x: world.x, y: world.y, w: 0, h: 0 });
      return;
    }
    clearSelection();
  };

  /** 背景移动：缩放 > 拖拽 > 框选，同一入口按当前手势分流。 */
  const onBackgroundMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const resizing = resizeRef.current;
    if (resizing) {
      const viewport = boardRef.current.viewport;
      const width = snapValue(resizing.w0 + (event.clientX - resizing.startX) / viewport.k, snap);
      const height = snapValue(resizing.h0 + (event.clientY - resizing.startY) / viewport.k, snap);
      const next = { ...boardRef.current };
      next.nodes = next.nodes.map((node) =>
        node.id === resizing.id
          ? {
              ...node,
              width: Math.max(120, Math.min(1200, width)),
              height: Math.max(80, Math.min(900, height)),
            }
          : node,
      );
      setBoard(next);
      return;
    }

    const drag = dragRef.current;
    if (drag) {
      const viewport = boardRef.current.viewport;
      let dx = (event.clientX - drag.startX) / viewport.k;
      let dy = (event.clientY - drag.startY) / viewport.k;
      const anchor = drag.origins[drag.ids[0]];
      if (snap && anchor) {
        dx = snapValue(anchor.x + dx, true) - anchor.x;
        dy = snapValue(anchor.y + dy, true) - anchor.y;
      }
      const next = { ...boardRef.current };
      next.nodes = next.nodes.map((node) => {
        if (!drag.ids.includes(node.id)) {
          const hostOrigin = node.attachedTo ? drag.origins[node.attachedTo] : undefined;
          if (node.attachedTo && drag.ids.includes(node.attachedTo) && hostOrigin) {
            return {
              ...node,
              x: hostOrigin.x + dx + (node.offsetX ?? 0),
              y: hostOrigin.y + dy + (node.offsetY ?? 0),
            };
          }
          return node;
        }
        const origin = drag.origins[node.id];
        return { ...node, x: origin.x + dx, y: origin.y + dy };
      });
      setBoard(next);
      return;
    }

    const boxState = boxRef.current;
    if (boxState) {
      const world = toWorld(event.clientX, event.clientY);
      setBox({
        x: Math.min(boxState.wx, world.x),
        y: Math.min(boxState.wy, world.y),
        w: Math.abs(world.x - boxState.wx),
        h: Math.abs(world.y - boxState.wy),
      });
    }
  };

  /** 背景抬起：结束缩放/拖拽（立刻存盘），或结算框选。 */
  const onBackgroundUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (resizeRef.current) {
      resizeRef.current = null;
      scheduleSave(nameRef.current, boardRef.current, true);
      return;
    }
    if (dragRef.current) {
      dragRef.current = null;
      scheduleSave(nameRef.current, boardRef.current, true);
      return;
    }
    const boxState = boxRef.current;
    if (!boxState) return;
    boxRef.current = null;
    const world = toWorld(event.clientX, event.clientY);
    const x1 = Math.min(boxState.wx, world.x);
    const x2 = Math.max(boxState.wx, world.x);
    const y1 = Math.min(boxState.wy, world.y);
    const y2 = Math.max(boxState.wy, world.y);
    const hits = boardRef.current.nodes
      .filter((node) => x1 < node.x + node.width && x2 > node.x && y1 < node.y + node.height && y2 > node.y)
      .map((node) => node.id);
    setSelected((previous) => (boxState.additive ? new Set([...previous, ...hits]) : new Set(hits)));
    setBox(null);
    setSelectedEdge(null);
  };

  /**
   * 开始拖动节点。
   *
   * 拖 group 时把子节点一起带上（只算一层）；挂随卡片不在 ids 里，
   * 但要把被挂节点的原点也记下来，移动时才能算相对位置。
   */
  const startDrag = (id: string, event: ReactPointerEvent) => {
    event.stopPropagation();
    const base = selected.has(id) ? Array.from(selected) : [id];
    const ids = [...base];
    for (const groupId of base) {
      const node = board.nodes.find((item) => item.id === groupId);
      if (node?.kind === "group") {
        board.nodes.forEach((child) => {
          if (child.parentId === groupId && !ids.includes(child.id)) ids.push(child.id);
        });
      }
    }
    if (!selected.has(id)) setSelected(new Set([id]));
    setSelectedEdge(null);
    const origins: Record<string, { x: number; y: number }> = {};
    board.nodes.forEach((node) => {
      if (ids.includes(node.id) || ids.some((selectedId) => node.attachedTo === selectedId)) {
        origins[node.id] = { x: node.x, y: node.y };
      }
    });
    board.nodes.forEach((node) => {
      if (node.attachedTo && origins[node.attachedTo] && !origins[node.id]) {
        origins[node.id] = { x: node.x, y: node.y };
      }
    });
    pushHistory(JSON.parse(JSON.stringify(boardRef.current)) as CanvasBoard);
    dragRef.current = { ids, startX: event.clientX, startY: event.clientY, origins };
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  };

  /** 开始缩放节点（右下角手柄）。 */
  const startResize = (node: CanvasNode, event: ReactPointerEvent) => {
    event.stopPropagation();
    pushHistory(JSON.parse(JSON.stringify(boardRef.current)) as CanvasBoard);
    resizeRef.current = {
      id: node.id,
      startX: event.clientX,
      startY: event.clientY,
      w0: node.width,
      h0: node.height,
    };
    setSelected(new Set([node.id]));
  };

  /** 连线落到目标节点上。 */
  const finishConnect = (toId: string) => {
    const from = connectFrom;
    setConnectFrom(null);
    if (!from || from === toId) return;
    if (board.edges.some((edge) => edge.from === from && edge.to === toId)) return;
    const edge = {
      id: `edge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      from,
      to: toId,
    };
    commit({ ...board, edges: [...board.edges, edge] });
  };

  /** 打开右键菜单：nodeId 为 null 表示空白处。 */
  const openMenu = (event: ReactPointerEvent | React.MouseEvent, nodeId: string | null) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const world = toWorld(event.clientX, event.clientY);
    setMenu({
      x: Math.min(event.clientX - rect.left, rect.width - 190),
      y: Math.min(event.clientY - rect.top, rect.height - 40),
      world,
      nodeId,
    });
    if (nodeId) setSelected(new Set([nodeId]));
  };

  /** Shift+F10 键盘菜单：开在容器中心。 */
  const openMenuAtCenter = () => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const world = toWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
    setMenu({ x: rect.width / 2, y: rect.height / 2, world, nodeId: null });
  };

  /** 点小地图跳转（把世界坐标放到容器中心）。 */
  const jumpTo = (world: { x: number; y: number }) => {
    const viewport = boardRef.current.viewport;
    const rect = containerRef.current?.getBoundingClientRect();
    setViewport({
      ...viewport,
      x: (rect?.width ?? 800) / 2 - world.x * viewport.k,
      y: (rect?.height ?? 600) / 2 - world.y * viewport.k,
    });
  };

  return {
    box,
    clearSelection,
    connectFrom,
    finishConnect,
    jumpTo,
    menu,
    onBackgroundDown,
    onBackgroundMove,
    onBackgroundUp,
    openMenu,
    openMenuAtCenter,
    selectNode,
    selected,
    selectedEdge,
    setConnectFrom,
    setMenu,
    setSelected,
    setSelectedEdge,
    startDrag,
    startResize,
  };
}

