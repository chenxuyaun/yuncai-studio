/**
 * 画布动作层：把「按钮 / 菜单 / 快捷键」要做的事收成一组函数。
 *
 * 真正的图变换在 `canvas-node-ops.service.ts`（纯函数），这里只负责：
 * 取当前选中 → 调纯函数 → commit → 更新选中/提示。
 */
import { useRef } from "react";

import type { AlignKind } from "../components/canvas/CanvasSelectionToolbar";
import {
  alignNodes,
  attachPromptCard,
  autoLayoutBoard,
  deleteEdge,
  deleteNodes,
  distributeNodes,
  duplicateNodes,
  groupNodes,
  nudgeNodes,
  pasteNodes,
  pickNodes,
  reorderNode,
  ungroupNodes,
} from "../lib/canvas-node-ops.service";
import { createNode, type CanvasBoard, type CanvasNode } from "../lib/canvasTypes";

type Options = {
  board: CanvasBoard;
  boardRef: React.MutableRefObject<CanvasBoard>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  commit: (next: CanvasBoard, immediate?: boolean) => void;
  selected: Set<string>;
  selectedEdge: string | null;
  setNotice: (message: string | null) => void;
  setSelected: (ids: Set<string>) => void;
  setSelectedEdge: (id: string | null) => void;
  toWorld: (clientX: number, clientY: number) => { x: number; y: number };
};

export type CanvasActions = ReturnType<typeof useCanvasActions>;

export function useCanvasActions(options: Options) {
  const {
    board,
    boardRef,
    containerRef,
    commit,
    selected,
    selectedEdge,
    setNotice,
    setSelected,
    setSelectedEdge,
    toWorld,
  } = options;
  const clipboardRef = useRef<CanvasNode[]>([]);

  const selectedNodes = () => pickNodes(board, selected);

  /**
   * 在视口中心新建节点。
   * 落点先占中心，被占就按 32px 阶梯往外让 —— 早先只按「同类节点数」错位，
   * 于是「新建文本」再「新建提示词」会精确叠在同一个位置（只看得见最上面那张）。
   */
  const addNodeAtCenter = (kind: "image" | "text" | "prompt", patch: Partial<CanvasNode> = {}) => {
    const rect = containerRef.current?.getBoundingClientRect();
    const center = toWorld(
      (rect?.left ?? 0) + (rect?.width ?? 800) / 2,
      (rect?.top ?? 0) + (rect?.height ?? 600) / 2,
    );
    let step = 0;
    let x = center.x - 110;
    let y = center.y - 80;
    while (
      step < 12 &&
      boardRef.current.nodes.some((node) => Math.abs(node.x - x) < 24 && Math.abs(node.y - y) < 24)
    ) {
      step += 1;
      x = center.x - 110 + step * 32;
      y = center.y - 80 + step * 32;
    }
    const node = createNode(kind, x, y, { ...patch, x, y });
    commit({ ...boardRef.current, nodes: [...boardRef.current.nodes, node] });
    setSelected(new Set([node.id]));
    setSelectedEdge(null);
    return node;
  };

  /** 从历史加图：按 40px 错位落点。 */
  const addHistoryImages = (items: { assetPath: string; prompt: string }[]) => {
    if (items.length === 0) return;
    const rect = containerRef.current?.getBoundingClientRect();
    const center = toWorld(
      (rect?.left ?? 0) + (rect?.width ?? 800) / 2,
      (rect?.top ?? 0) + (rect?.height ?? 600) / 2,
    );
    const nodes = items.map((item, index) =>
      createNode("image", center.x + index * 40 - 110, center.y + index * 40 - 80, {
        content: item.assetPath,
        title: item.prompt.slice(0, 24) || "图片",
        prompt: item.prompt,
      }),
    );
    commit({ ...boardRef.current, nodes: [...boardRef.current.nodes, ...nodes] });
    setSelected(new Set(nodes.map((node) => node.id)));
    setNotice(`已加入 ${nodes.length} 张历史图片`);
  };

  /** 删除选中（连线优先）。 */
  /**
   * 删除：节点优先，其次连线。
   *
   * 「同时选中节点和连线」时先删节点——Ctrl+A 之后按 Delete 的意图就是删节点，
   * 之前先判连线会让用户觉得「按了没反应」。
   */
  const deleteSelection = () => {
    if (selected.size > 0) {
      commit(deleteNodes(boardRef.current, selected));
      setSelected(new Set());
      return;
    }
    if (selectedEdge) {
      commit(deleteEdge(boardRef.current, selectedEdge));
      setSelectedEdge(null);
    }
  };

  const duplicateSelection = () => {
    const result = duplicateNodes(boardRef.current, selected);
    (window as unknown as { __dup?: unknown }).__dup = {
      selected: selected.size,
      nodes: boardRef.current.nodes.length,
      result: result ? result.ids.length : null,
    };
    if (!result) return;
    commit(result.board);
    setSelected(new Set(result.ids));
  };

  const duplicateOne = (id: string) => {
    const result = duplicateNodes(boardRef.current, new Set([id]));
    if (!result) return;
    commit(result.board);
    setSelected(new Set(result.ids));
  };

  const alignSelection = (kind: AlignKind) => {
    commit(alignNodes(boardRef.current, selected, kind));
  };

  const distributeSelection = (axis: "h" | "v") => {
    const result = distributeNodes(boardRef.current, selected, axis);
    if (result.notice) {
      setNotice(result.notice);
      return;
    }
    commit(result.board);
  };

  const copySelection = () => {
    const nodes = selectedNodes();
    if (nodes.length === 0) return;
    clipboardRef.current = nodes.map((node) => ({ ...node }));
    setNotice(`已复制 ${nodes.length} 个节点（画布内剪贴板）`);
  };

  const pasteClipboard = () => {
    const result = pasteNodes(boardRef.current, clipboardRef.current);
    if (!result) return;
    commit(result.board);
    setSelected(new Set(result.ids));
  };

  const autoLayout = () => {
    commit(autoLayoutBoard(boardRef.current), true);
    setNotice("已整理布局");
  };

  const groupSelection = () => {
    const result = groupNodes(boardRef.current, selected);
    if ("notice" in result) {
      setNotice(result.notice);
      return;
    }
    commit(result.board);
    setSelected(new Set([result.groupId]));
    setNotice("已把选中的节点成组");
  };

  const ungroupSelection = () => {
    const result = ungroupNodes(boardRef.current, selected);
    if ("notice" in result) {
      setNotice(result.notice);
      return;
    }
    commit(result.board);
    setSelected(new Set());
    setNotice(`已解散 ${result.count} 个分组`);
  };

  const removeNode = (id: string) => {
    commit(deleteNodes(boardRef.current, new Set([id])));
    setSelected(new Set([...selected].filter((item) => item !== id)));
  };

  const changeLayer = (id: string, toEnd: boolean) => {
    commit(reorderNode(boardRef.current, id, toEnd));
  };

  const nudgeSelection = (dx: number, dy: number) => {
    commit(nudgeNodes(boardRef.current, selected, dx, dy));
  };

  /** 给选中的第一张图片挂提示词卡片。 */
  const attachPromptToSelection = () => {
    const host = pickNodes(boardRef.current, selected).find((node) => node.kind === "image");
    if (!host) {
      setNotice("先选中一个图片节点，再挂提示词卡片");
      return;
    }
    const result = attachPromptCard(boardRef.current, host.id);
    if (!result) return;
    commit(result.board);
    setSelected(new Set([result.cardId]));
  };

  /** 新建节点放到右键菜单点中的世界坐标。 */
  const addNodeAt = (kind: "text" | "prompt", world: { x: number; y: number }) => {
    const node = createNode(kind, world.x - 110, world.y - 60);
    commit({ ...boardRef.current, nodes: [...boardRef.current.nodes, node] });
    setSelected(new Set([node.id]));
    return node;
  };

  return {
    addHistoryImages,
    addNodeAt,
    addNodeAtCenter,
    alignSelection,
    attachPromptToSelection,
    autoLayout,
    changeLayer,
    copySelection,
    deleteSelection,
    distributeSelection,
    duplicateOne,
    duplicateSelection,
    groupSelection,
    nudgeSelection,
    pasteClipboard,
    removeNode,
    ungroupSelection,
  };
}






