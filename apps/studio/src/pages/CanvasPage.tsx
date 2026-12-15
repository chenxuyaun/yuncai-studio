/**
 * 画布页面（全屏空间工作区）。
 *
 * 组合层在 `use-canvas-workspace.hook`（与创作台共用同一套画布文档与交互）；
 * 这里只摆放工具栏、浮层与舞台。
 */
import { useEffect, useRef, useState } from "react";

import { CanvasAssetPicker } from "../components/canvas/canvas-asset-picker.component";
import { CanvasMaskEditor } from "../components/canvas/canvas-mask-editor.component";
import { computeAssetOrigin, insertAssetsIntoBoard } from "../components/canvas/canvas-asset-insert";
import type { MenuItem } from "../components/canvas/CanvasContextMenu";
import { applyCanvasOps, registerCanvasOpsHandler } from "../lib/assistant/canvas-bridge";
import { CanvasOverlays } from "../components/canvas/canvas-overlays.component";
import { CanvasPreview } from "../components/canvas/CanvasPreview";
import { CanvasStage } from "../components/canvas/canvas-stage.component";
import { CanvasToolbar } from "../components/canvas/canvas-toolbar.component";
import { useCanvasWorkspace } from "../hooks/use-canvas-workspace.hook";
import type { Asset } from "../lib/assets";
import { assetRefFromCanvasNode, type AssetRef } from "../lib/asset-ref";

export function CanvasPage({
  initialAsset,
  onAssetConsumed,
  onAddToVideo,
}: {
  /** 资产库「加入画布」带过来的素材：挂载后落成一个节点 */
  initialAsset?: Asset | null;
  onAssetConsumed?: () => void;
  /** 「加入视频」：把选中图片节点经共享 AssetRef 送去视频工作台（App 级 pending） */
  onAddToVideo?: (refs: AssetRef[]) => void;
} = {}) {
  const ws = useCanvasWorkspace();
  const { document, viewport, interaction, actions, generation, exporter } = ws;
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [maskNodeId, setMaskNodeId] = useState<string | null>(null);
  const maskNode = maskNodeId
    ? document.board.nodes.find((n) => n.id === maskNodeId && n.kind === "image" && n.content) ?? null
    : null;

  // 拟人助理的「整理画布」技能：把真实 action 注册成句柄（画布页没开时助手会如实拒绝）。
  const canvasOpsRef = useRef({
    actions,
    boardName: document.boardName,
    historySizes: document.historySizes,
    undo: document.undo,
    nodeCount: document.boardRef.current?.nodes.length ?? 0,
  });
  canvasOpsRef.current = {
    actions,
    boardName: document.boardName,
    historySizes: document.historySizes,
    undo: document.undo,
    nodeCount: document.boardRef.current?.nodes.length ?? 0,
  };
  useEffect(
    () =>
      registerCanvasOpsHandler(async (boardName, ops) => {
        const live = canvasOpsRef.current;
        if (boardName && boardName !== live.boardName) {
          throw new Error(`先切到画布「${boardName}」（当前是「${live.boardName}」）`);
        }
        // 真实执行摘要：动了什么如实回给助理（进 step-done 细节与审计），不说空话。
        let added = 0;
        let laidOut = false;
        for (const raw of ops) {
          const op = (raw ?? {}) as { type?: string; text?: string };
          if (op.type === "layout") {
            live.actions.autoLayout();
            laidOut = true;
            continue;
          }
          if (op.type === "addText" || op.type === "addPrompt") {
            live.actions.addNodeAtCenter(
              op.type === "addText" ? "text" : "prompt",
              op.text ? { content: op.text } : {},
            );
            added += 1;
            continue;
          }
          throw new Error(`不支持的操作：${String(op.type)}`);
        }
        const parts: string[] = [];
        if (added > 0) parts.push(`新增 ${added} 个文本/提示词节点`);
        if (laidOut) parts.push("自动布局 1 次");
        return parts.length > 0 ? parts.join("；") : "没有可执行的操作";
      }),
    [],
  );

  // 回归缝（仅 ?assistant-e2e=1）：验证「助理整理的 ops 真的进了 undo 历史」（M2-5 证据）。
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("assistant-e2e")) return;
    (window as unknown as Record<string, unknown>).__assistantCanvas = {
      organize: (ops: unknown[]) => applyCanvasOps(canvasOpsRef.current.boardName, ops),
      undoCount: () => canvasOpsRef.current.historySizes.undo,
      nodeCount: () => canvasOpsRef.current.nodeCount,
      undo: () => canvasOpsRef.current.undo(),
    };
  }, []);

  /**
   * 选择器点「加入画布」：素材落成节点。
   * 单选节点时以它为锚点（排到右侧 + 逐个连线），否则排到视口空位；
   * 提交后选中并居中到新节点 —— 与资产页「加入画布」走同一份素材、同一条 commit 链路。
   */
  const insertPickedAssets = (assets: Asset[]) => {
    setAssetPickerOpen(false);
    if (assets.length === 0) return;
    const current = document.boardRef.current;
    const anchorId = ws.singleSelectedId;
    const origin = computeAssetOrigin(current, anchorId, ws.nextImportOrigin());
    const result = insertAssetsIntoBoard(current, assets, origin, anchorId);
    // 居中到第一个新节点：viewport 数学与 useCanvas-viewport.centerOn 一致，
    // 但**并进同一次 commit** —— 事后单独调 centerOn 会拿渲染前的旧 boardRef
    // 再 commit 一次，把刚插入的节点整个盖掉。
    const first = result.board.nodes.find((node) => node.id === result.nodeIds[0]);
    const k = current.viewport.k;
    const nextBoard = first
      ? {
          ...result.board,
          viewport: {
            k,
            x: viewport.canvasSize.w / 2 - (first.x + first.width / 2) * k,
            y: viewport.canvasSize.h / 2 - (first.y + first.height / 2) * k,
          },
        }
      : result.board;
    document.commit(nextBoard, true);
    interaction.setSelected(new Set(result.nodeIds));
    document.setNotice(
      `已从资产库加入 ${result.nodeIds.length} 个节点${result.edgesAdded > 0 ? `（连自所选节点）` : ""}`,
    );
  };

  useEffect(() => {
    if (!initialAsset || !document.ready) return;
    actions.addNodeAtCenter(initialAsset.kind === "image" ? "image" : "text", {
      content: initialAsset.content,
      title: initialAsset.title,
      prompt: initialAsset.prompt,
    });
    onAssetConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialAsset, document.ready]);

  if (!document.ready) {
    return (
      <div className="flex h-full items-center justify-center text-[12px] text-fg-muted">
        正在打开画布…
      </div>
    );
  }

  /**
   * 页面级补充右键菜单：空白处菜单里插一条「从资产库加图」（挨着「从历史加图」）。
   * 菜单项本体长在 workspace hook（别条线的文件），这里只做拼接，不改它。
   */
  const menuItems: MenuItem[] = (() => {
    const base = ws.menuItems;
    // 选中图片节点 → 「加入视频」（复用 ws 选择状态，经共享 AssetRef builder；右键会选中该节点）
    const videoRefs = onAddToVideo
      ? document.board.nodes
          .filter((node) => interaction.selected.has(node.id))
          .map(assetRefFromCanvasNode)
          .filter((ref): ref is AssetRef => ref !== null)
      : [];
    const videoItem: MenuItem | null =
      onAddToVideo && videoRefs.length > 0
        ? { id: "add-to-video", label: "加入视频", onPick: () => onAddToVideo(videoRefs) }
        : null;
    const selectedNodes = document.board.nodes.filter((node) => interaction.selected.has(node.id));
    const singleImage =
      selectedNodes.length === 1 && selectedNodes[0].kind === "image" && selectedNodes[0].content
        ? selectedNodes[0]
        : null;
    const singleGroup =
      selectedNodes.length === 1 && selectedNodes[0].kind === "group" ? selectedNodes[0] : null;
    const extraNodeItems: MenuItem[] = [];
    if (singleImage) {
      extraNodeItems.push({
        id: "inpaint-mask",
        label: "局部重绘（遮罩）",
        onPick: () => setMaskNodeId(singleImage.id),
      });
    }
    if (singleGroup) {
      extraNodeItems.push({
        id: "export-artboard",
        label: "导出画板 PNG",
        onPick: () => void exporter.exportGroupPng(singleGroup.id),
      });
    }
    // 空白处菜单：插「从资产库加图」（挨着「从历史加图」）
    if (!interaction.menu || interaction.menu.nodeId) {
      const items = videoItem ? [...base, videoItem] : base;
      return [...items, ...extraNodeItems];
    }
    const extra: MenuItem = { id: "assets", label: "从资产库加图", onPick: () => setAssetPickerOpen(true) };
    const index = base.findIndex((entry) => entry.id === "history");
    const withAssets =
      index === -1 ? [...base, extra] : [...base.slice(0, index + 1), extra, ...base.slice(index + 1)];
    const items = videoItem ? [...withAssets, videoItem] : withAssets;
    return [...items, ...extraNodeItems];
  })();

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {ws.previewNode && (
        <CanvasPreview node={ws.previewNode} onClose={() => ws.setPreviewId(null)} />
      )}
      {maskNode && maskNode.content && (
        <CanvasMaskEditor
          open
          imagePath={maskNode.content}
          initialPrompt={maskNode.prompt ?? ""}
          onClose={() => setMaskNodeId(null)}
          onSubmit={(prompt, maskPath) => generation.inpaintNode(maskNode.id, prompt, maskPath)}
        />
      )}

      <CanvasToolbar
        board={{
          name: document.boardName,
          names: document.boardNames,
          nodeCount: document.board.nodes.length,
          edgeCount: document.board.edges.length,
        }}
        bridge={generation.bridge}
        creating={ws.creating}
        history={{
          canRedo: document.historySizes.redo > 0,
          canUndo: document.historySizes.undo > 0,
          onRedo: document.redo,
          onUndo: document.undo,
        }}
        newName={ws.newName}
        onCreateBoard={() => {
          void document.createBoardNamed(ws.newName || `画布${document.boardNames.length + 1}`);
          ws.setCreating(false);
          ws.setNewName("");
        }}
        onCreateCancel={() => ws.setCreating(false)}
        onCreateNameChange={ws.setNewName}
        onCreateStart={() => ws.setCreating(true)}
        onAddPromptNode={() => actions.addNodeAtCenter("prompt")}
        onAddTextNode={() => actions.addNodeAtCenter("text")}
        onAttachPrompt={actions.attachPromptToSelection}
        onAutoLayout={actions.autoLayout}
        onDelete={actions.deleteSelection}
        onDuplicate={actions.duplicateSelection}
        onExportJson={() => void exporter.exportBoardJson()}
        onExportPng={() => void exporter.exportPng()}
        onExportTask={() => void exporter.exportHarnessTask()}
        onFitView={viewport.fitView}
        onGroup={actions.groupSelection}
        onOpenAssetPicker={() => setAssetPickerOpen(true)}
        onOrder={() => void exporter.orderHarnessTask()}
        onRefreshBridge={() => void generation.refreshBridge()}
        onRemoveBoard={() => void document.removeBoard()}
        onRename={(value) => {
          ws.setRenaming(false);
          void document.renameBoard(value);
        }}
        onRenameCancel={() => ws.setRenaming(false)}
        onRenameStart={() => {
          ws.setRenameValue(document.boardName);
          ws.setRenaming(true);
        }}
        onRenameValueChange={ws.setRenameValue}
        onSave={() => void document.saveNow()}
        onSearch={() => ws.setSearchOpen(true)}
        onSwitchBoard={(name) => void document.switchBoard(name)}
        onToggleBoardList={() => ws.setBoardListOpen((open) => !open)}
        onToggleHistory={() => {
          ws.setHistoryOpen((open) => !open);
          ws.setRunsOpen(false);
        }}
        onToggleInspector={() => ws.setInspectorOpen((open) => !open)}
        onToggleRuns={() => {
          ws.setRunsOpen((open) => !open);
          ws.setHistoryOpen(false);
        }}
        onToggleSnap={() => ws.setSnap((value) => !value)}
        onUngroup={actions.ungroupSelection}
        onZoom={viewport.zoomBy}
        renaming={ws.renaming}
        renameValue={ws.renameValue}
        scale={document.board.viewport.k}
        snap={ws.snap}
      />

      <CanvasOverlays
        setNotice={document.setNotice}
        boardListOpen={ws.boardListOpen}
        setBoardListOpen={ws.setBoardListOpen}
        historyOpen={ws.historyOpen}
        setHistoryOpen={ws.setHistoryOpen}
        runsOpen={ws.runsOpen}
        setRunsOpen={ws.setRunsOpen}
        nextImportOrigin={ws.nextImportOrigin}
        document={document}
        interaction={interaction}
        actions={actions}
      />

      {/* 画布舞台 */}
      <CanvasStage
        board={document.board}
        viewport={viewport}
        interaction={interaction}
        actions={actions}
        generation={generation}
        imageTools={ws.imageTools}
        document={document}
        applyBoard={ws.applyBoard}
        menuItems={menuItems}
        searchOpen={ws.searchOpen}
        setSearchOpen={ws.setSearchOpen}
        inspectorOpen={ws.inspectorOpen}
        setInspectorOpen={ws.setInspectorOpen}
        setPreviewId={ws.setPreviewId}
        singleSelectedId={ws.singleSelectedId}
        onAddToVideo={onAddToVideo}
      />

      {/* 「从资产库加图」选择器：与资产页同一份素材库（useAssets → library.json） */}
      {assetPickerOpen && (
        <CanvasAssetPicker onClose={() => setAssetPickerOpen(false)} onInsert={insertPickedAssets} />
      )}
    </div>
  );
}
