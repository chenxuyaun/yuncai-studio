/**
 * 画布工作区组合层：把「文档 / 视口 / 交互 / 动作 / 出图 / 导出」六层 hook 与快捷键、
 * 右键菜单项组装成一个对象，供 CanvasPage（全屏）与 StudioPage（并列面板）共用。
 *
 * 两个入口操作的是**同一套**画布文档（同一个 boards/<name>.json）：
 * 所以绝不能同时挂载两个 workspace —— 由调用方（App 的路由）保证互斥，
 * 卸载时 use-canvas-document 会 flushSave 落盘。
 *
 * 额外能力（创作台要用）：
 * - onImageSelect：单选图片节点时回调（对话区据此出「引用」chip）
 * - locateNode：按节点 id 居中并选中（点对话结果卡片跳画布）
 * - addGeneratedImage：把出图结果落成图片节点，返回节点 id
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { MenuItem } from "../components/canvas/CanvasContextMenu";
import { useCanvasActions } from "./use-canvas-actions.hook";
import { useCanvasDocument } from "./use-canvas-document.hook";
import { useCanvasExport } from "./use-canvas-export.hook";
import { useCanvasGeneration } from "./use-canvas-generation.hook";
import { useCanvasImageTools } from "./use-canvas-image-tools.hook";
import { useCanvasInteraction } from "./use-canvas-interaction.hook";
import { useCanvasViewport } from "./use-canvas-viewport.hook";
import { createNode, type CanvasBoard, type CanvasNode } from "../lib/canvasTypes";

export type CanvasWorkspaceOptions = {
  /** 单选到图片节点时回调（含取消选择：null） */
  onImageSelect?: (node: CanvasNode | null) => void;
};

export function useCanvasWorkspace(options: CanvasWorkspaceOptions = {}) {
  const document = useCanvasDocument();
  const [snap, setSnap] = useState(true);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [boardListOpen, setBoardListOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const viewport = useCanvasViewport(document.board, document.commit);
  const interaction = useCanvasInteraction({
    board: document.board,
    boardRef: document.boardRef,
    boardName: document.boardName,
    commit: document.commit,
    containerRef: viewport.containerRef,
    nameRef: document.nameRef,
    pushHistory: document.pushHistory,
    setBoard: document.setBoard,
    setViewport: viewport.setViewport,
    snap,
    toWorld: viewport.toWorld,
  });
  const actions = useCanvasActions({
    board: document.board,
    boardRef: document.boardRef,
    commit: document.commit,
    containerRef: viewport.containerRef,
    selected: interaction.selected,
    selectedEdge: interaction.selectedEdge,
    setNotice: document.setNotice,
    setSelected: interaction.setSelected,
    setSelectedEdge: interaction.setSelectedEdge,
    toWorld: viewport.toWorld,
  });
  const generation = useCanvasGeneration({
    boardRef: document.boardRef,
    commit: document.commit,
    setNotice: document.setNotice,
    setSelected: interaction.setSelected,
  });
  const exporter = useCanvasExport({
    boardName: document.boardName,
    boardRef: document.boardRef,
    selected: interaction.selected,
    setNotice: document.setNotice,
  });
  // 图片工具（裁剪/旋转/拆分/放大）：状态在 workspace，弹窗由 CanvasStage 渲染
  const imageTools = useCanvasImageTools({
    boardRef: document.boardRef,
    commit: document.commit,
    setNotice: document.setNotice,
    setSelected: interaction.setSelected,
  });

  // 快捷键只注册一次：用 ref 拿最新的 actions / interaction / document。
  // 之前踩过：删除键拿到的是「还选中着连线」那一刻的快照，于是删了连线没删节点。
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const interactionRef = useRef(interaction);
  interactionRef.current = interaction;
  const documentRef = useRef(document);
  documentRef.current = document;
  const previewRef = useRef(previewId);
  previewRef.current = previewId;

  const { board, setNotice } = document;
  const previewNode = previewId ? board.nodes.find((node) => node.id === previewId) : null;

  // ── 快捷键 ────────────────────────────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;
      const mod = event.ctrlKey || event.metaKey;
      const act = actionsRef.current;
      const act2 = interactionRef.current;
      const doc = documentRef.current;

      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        act.deleteSelection();
        return;
      }
      if (event.key === "Escape") {
        // 全屏预览优先关，其次清选择与菜单
        if (previewRef.current) {
          event.preventDefault();
          setPreviewId(null);
          return;
        }
        act2.clearSelection();
        act2.setMenu(null);
        return;
      }
      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) doc.redo();
        else doc.undo();
        return;
      }
      if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        doc.redo();
        return;
      }
      if (mod && event.key.toLowerCase() === "g") {
        event.preventDefault();
        if (event.shiftKey) act.ungroupSelection();
        else act.groupSelection();
        return;
      }
      if (mod && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setSearchOpen(true);
        return;
      }
      if (mod && event.key.toLowerCase() === "c") {
        event.preventDefault();
        act.copySelection();
        return;
      }
      if (mod && event.key.toLowerCase() === "v") {
        event.preventDefault();
        act.pasteClipboard();
        return;
      }
      if (mod && event.key.toLowerCase() === "d") {
        event.preventDefault();
        act.duplicateSelection();
        return;
      }
      if (mod && event.key.toLowerCase() === "a") {
        event.preventDefault();
        act2.setSelectedEdge(null);
        act2.setSelected(new Set(doc.board.nodes.map((node) => node.id)));
        return;
      }
      if (event.shiftKey && event.key === "F10") {
        event.preventDefault();
        act2.openMenuAtCenter();
        return;
      }
      const step = event.shiftKey ? 10 : 1;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        act.nudgeSelection(-step, 0);
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        act.nudgeSelection(step, 0);
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        act.nudgeSelection(0, -step);
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        act.nudgeSelection(0, step);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // ── 右键菜单项 ────────────────────────────────────────────────────────
  const menuItems: MenuItem[] = (() => {
    if (!interaction.menu) return [];
    const node = interaction.menu.nodeId
      ? board.nodes.find((item) => item.id === interaction.menu?.nodeId)
      : null;
    if (node) {
      return [
        { id: "dup", label: "复制节点", hint: "Ctrl+D", onPick: () => actions.duplicateOne(node.id) },
        { id: "front", label: "置顶", onPick: () => actions.changeLayer(node.id, true) },
        { id: "back", label: "置底", onPick: () => actions.changeLayer(node.id, false) },
        {
          id: "gen",
          label: "生成图片",
          disabled: node.kind !== "image" && node.kind !== "prompt",
          onPick: () => void generation.generateForNode(node.id),
        },
        { id: "view", label: "查看大图", onPick: () => setPreviewId(node.id) },
        {
          id: "save",
          label: "另存为图片",
          disabled: node.kind !== "image" || !node.content,
          onPick: () => void generation.saveImageNode(node.id),
        },
        {
          id: "crop",
          label: "裁剪…",
          disabled: node.kind !== "image" || !node.content,
          onPick: () => imageTools.begin(node.id, "crop"),
        },
        {
          id: "rotate",
          label: "旋转 90°",
          disabled: node.kind !== "image" || !node.content,
          onPick: () => imageTools.rotate(node.id, 90),
        },
        {
          id: "split",
          label: "拆分…",
          disabled: node.kind !== "image" || !node.content,
          onPick: () => imageTools.begin(node.id, "split"),
        },
        {
          id: "upscale",
          label: "放大…",
          disabled: node.kind !== "image" || !node.content,
          onPick: () => imageTools.begin(node.id, "upscale"),
        },
        { id: "del", label: "删除", hint: "Del", danger: true, onPick: actions.deleteSelection },
      ];
    }
    const world = interaction.menu.world;
    return [
      { id: "text", label: "新建文本节点", onPick: () => actions.addNodeAt("text", world) },
      { id: "prompt", label: "新建提示词节点", onPick: () => actions.addNodeAt("prompt", world) },
      {
        id: "history",
        label: "从历史加图",
        onPick: () => {
          setHistoryOpen(true);
          setRunsOpen(false);
        },
      },
      {
        id: "runs",
        label: "导入 harness 轨迹",
        onPick: () => {
          setRunsOpen(true);
          setHistoryOpen(false);
        },
      },
      {
        id: "all",
        label: "全选",
        hint: "Ctrl+A",
        onPick: () => interaction.setSelected(new Set(board.nodes.map((item) => item.id))),
      },
      { id: "layout", label: "自动整理布局", onPick: actions.autoLayout },
      { id: "fit", label: "适应窗口", onPick: viewport.fitView },
    ];
  })();

  /** 轨迹导入的落点：空画布放视口中心，已有内容就放到最右侧。 */
  const nextImportOrigin = () => {
    const rect = viewport.containerRef.current?.getBoundingClientRect();
    const current = document.boardRef.current;
    const world = current.viewport;
    const width = rect?.width ?? 800;
    const height = rect?.height ?? 600;
    if (current.nodes.length === 0) {
      return { x: (width / 2 - world.x) / world.k - 160, y: (height / 2 - world.y) / world.k - 80 };
    }
    const maxX = Math.max(...current.nodes.map((node) => node.x + node.width));
    const minY = Math.min(...current.nodes.map((node) => node.y));
    return { x: maxX + 80, y: minY };
  };

  const singleSelectedId =
    interaction.selected.size === 1 ? Array.from(interaction.selected)[0] : null;

  /** 单选到图片节点 → 通知外部（对话区引用 chip）；多选/非图片 → null。 */
  useEffect(() => {
    if (!options.onImageSelect) return;
    const node = singleSelectedId
      ? (document.boardRef.current.nodes.find((item) => item.id === singleSelectedId) ?? null)
      : null;
    options.onImageSelect(node && node.kind === "image" && node.content ? node : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [singleSelectedId, document.board]);

  /** 把出图结果落成图片节点（创作台每轮结果调用），返回节点 id。 */
  const addGeneratedImage = useCallback(
    (input: {
      path: string;
      prompt: string;
      jobId: string;
      turnId: string;
      sourcePath?: string | null;
      ratio?: string;
      longEdge?: number;
    }): string | null => {
      const current = document.boardRef.current;
      const origin = nextImportOrigin();
      const image = createNode("image", origin.x, origin.y, {
        content: input.path,
        prompt: input.prompt,
        title: input.prompt.slice(0, 20) || "生成结果",
        // labels 沿用 harness 命名空间：能反查是哪一轮/哪个 job
        labels: [`job:${input.jobId}`, `turn:${input.turnId}`],
      });
      const nodes = [...current.nodes, image];
      const edges = [...current.edges];
      // 有来源图（图生图）：连一条「改自」边，关系可查
      if (input.sourcePath) {
        const host = current.nodes.find(
          (node) => node.kind === "image" && node.content === input.sourcePath,
        );
        if (host) {
          edges.push({
            id: `edge-${host.id}-${image.id}`,
            from: host.id,
            to: image.id,
            label: "改自",
          });
        }
      }
      document.commit({ ...current, nodes, edges }, true);
      interaction.setSelected(new Set([image.id]));
      return image.id;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [document.boardName],
  );

  /** 定位并选中某节点（点对话结果卡片）。 */
  const locateNode = useCallback(
    (nodeId: string) => {
      const node = document.boardRef.current.nodes.find((item) => item.id === nodeId);
      if (!node) {
        setNotice("这个结果还没落到画布上");
        return;
      }
      viewport.centerOn(node);
      interaction.setSelected(new Set([nodeId]));
      interaction.setSelectedEdge(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [document.boardName],
  );

  const applyBoard = (next: CanvasBoard) => document.commit(next);

  return {
    actions,
    addGeneratedImage,
    applying: false,
    board: document.board,
    creating,
    document,
    exporter,
    generation,
    historyOpen,
    imageTools,
    inspectorOpen,
    interaction,
    locateNode,
    menuItems,
    newName,
    nextImportOrigin,
    previewId,
    previewNode,
    renaming,
    renameValue,
    runsOpen,
    setBoardListOpen,
    setCreating,
    setHistoryOpen,
    setInspectorOpen,
    setNewName,
    setPreviewId,
    setRenaming,
    setRenameValue,
    setRunsOpen,
    setSearchOpen,
    setSnap,
    singleSelectedId,
    snap,
    searchOpen,
    boardListOpen,
    applyBoard,
    viewport,
  };
}

export type CanvasWorkspace = ReturnType<typeof useCanvasWorkspace>;
