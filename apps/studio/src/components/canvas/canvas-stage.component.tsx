/**
 * 画布舞台：无限画布 + 节点/连线 + 各种浮层（搜索、连线标签、选择工具条、检查器、小地图、右键菜单）。
 *
 * 这一块原先长在 CanvasPage 里。状态对象按「钩子」成组传入，不再一个个拆散，
 * 闭包和调用顺序与拆分前完全一致（画布对顺序敏感，拆散容易出 stale closure）。
 */
import { useMemo, useState } from "react";

import { CanvasContextMenu, type MenuItem } from "./CanvasContextMenu";
import { CanvasEdges } from "./CanvasEdges";
import { CanvasImageDialogs } from "./canvas-image-dialogs.component";
import { CanvasMiniMap } from "./CanvasMiniMap";
import { CanvasNodeSettings } from "./canvas-node-settings.component";
import { CanvasViewportDock } from "./CanvasViewportDock";
import { CanvasNodeView } from "./CanvasNodeView";
import { CanvasSearch } from "./CanvasSearch";
import { CanvasSelectionToolbar } from "./CanvasSelectionToolbar";
import { InfiniteCanvas } from "./InfiniteCanvas";
import { NodeInspector } from "./NodeInspector";
import type { CanvasBoard } from "../../lib/canvasTypes";
import { assetRefFromCanvasNode, type AssetRef } from "../../lib/asset-ref";
import { setEdgeLabel } from "../../lib/canvas-node-ops.service";
import type { useCanvasActions } from "../../hooks/use-canvas-actions.hook";
import type { useCanvasDocument } from "../../hooks/use-canvas-document.hook";
import type { useCanvasGeneration } from "../../hooks/use-canvas-generation.hook";
import type { useCanvasImageTools } from "../../hooks/use-canvas-image-tools.hook";
import type { useCanvasInteraction } from "../../hooks/use-canvas-interaction.hook";
import type { useCanvasViewport } from "../../hooks/use-canvas-viewport.hook";

export function CanvasStage({
  board,
  viewport,
  interaction,
  actions,
  generation,
  imageTools,
  document,
  applyBoard,
  menuItems,
  searchOpen,
  setSearchOpen,
  inspectorOpen,
  setInspectorOpen,
  setPreviewId,
  singleSelectedId,
  basePath,
  viewportDock,
  onAddToVideo,
}: {
  board: CanvasBoard;
  viewport: ReturnType<typeof useCanvasViewport>;
  interaction: ReturnType<typeof useCanvasInteraction>;
  actions: ReturnType<typeof useCanvasActions>;
  generation: ReturnType<typeof useCanvasGeneration>;
  imageTools: ReturnType<typeof useCanvasImageTools>;
  document: ReturnType<typeof useCanvasDocument>;
  applyBoard: (next: CanvasBoard) => void;
  menuItems: MenuItem[];
  searchOpen: boolean;
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
  inspectorOpen: boolean;
  setInspectorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setPreviewId: React.Dispatch<React.SetStateAction<string | null>>;
  singleSelectedId: string | null;
  /** 创作台固定基准的图片路径（画布节点挂「基准」角标与之呼应）；画布页可不传 */
  basePath?: string | null;
  /** 右下角常驻控制簇（缩放/适配/撤销/重做）：创作台用，独立画布页有整条工具栏 */
  viewportDock?: boolean;
  /** 「加入视频」：把选中图片节点经共享 AssetRef 送去视频工作台（可选；不传则不显示入口） */
  onAddToVideo?: (refs: AssetRef[]) => void;
}) {
  const { canvasSize, containerRef, setViewport } = viewport;
  // 图片节点标题栏的「图片工具」按钮 → 屏幕坐标弹菜单（菜单不在 transform 里，缩放不影响可读性）
  const [imageMenu, setImageMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null);
  // 节点「设置」popover：与图片工具菜单同一套坐标约定（舞台屏幕坐标，弹层自身 264 宽）
  const [nodeSettings, setNodeSettings] = useState<{ x: number; y: number; nodeId: string } | null>(null);
  const settingsNode = nodeSettings
    ? (board.nodes.find((node) => node.id === nodeSettings.nodeId) ?? null)
    : null;

  // 选中图片节点 → 共享 AssetRef（非图片节点过滤掉）；「加入视频」工具条按钮只在有图片时出现
  const selectedImageRefs = onAddToVideo
    ? board.nodes
        .filter((node) => interaction.selected.has(node.id))
        .map(assetRefFromCanvasNode)
        .filter((ref): ref is AssetRef => ref !== null)
    : [];

  /**
   * 视口裁剪（P2-11）：只渲染落在可视区（外加一圈预取）里的节点。
   *
   * 以前 `board.nodes.map(...)` 无条件渲染全部节点，拖动/缩放时每帧重建所有 DOM，
   * 200 个节点就明显掉帧。
   *
   * 安全边界：**选中节点与正在连线的节点永远渲染** —— 否则把节点拖出视口时视图被卸载，
   * 拖拽中的指针捕获会丢，画布会"手滑"。
   */
  const visibleNodes = useMemo(() => {
    const { k, x, y } = board.viewport;
    const { w, h } = canvasSize;
    const pad = 240; // 预取一圈，滚动/缩放时不出现"空一屏再补"
    const x1 = -x / k - pad;
    const y1 = -y / k - pad;
    const x2 = (w - x) / k + pad;
    const y2 = (h - y) / k + pad;
    return board.nodes.filter((node) => {
      if (interaction.selected.has(node.id) || interaction.connectFrom === node.id) return true;
      const right = node.x + node.width;
      const bottom = node.y + node.height;
      return right >= x1 && node.x <= x2 && bottom >= y1 && node.y <= y2;
    });
  }, [board.nodes, board.viewport, canvasSize, interaction.selected, interaction.connectFrom]);

  return (    <div
      className="relative min-h-0 flex-1"
      ref={containerRef}
      onContextMenu={(event) => {
        if ((event.target as HTMLElement).closest("[data-canvas-interactive]")) return;
        interaction.openMenu(event, null);
      }}
    >
      <InfiniteCanvas
        viewport={board.viewport}
        onViewport={setViewport}
        onBackgroundPointerDown={interaction.onBackgroundDown}
        onBackgroundPointerMove={interaction.onBackgroundMove}
        onBackgroundPointerUp={interaction.onBackgroundUp}
      >
        <CanvasEdges
          edges={board.edges}
          nodes={board.nodes}
          scale={board.viewport.k}
          selectedEdge={interaction.selectedEdge}
          generatingNodes={generation.generating}
          onSelect={(id) => {
            interaction.setSelectedEdge(id);
            interaction.setSelected(new Set());
          }}
        />
        {visibleNodes.map((node) => (
          <CanvasNodeView
            key={node.id}
            node={node}
            scale={board.viewport.k}
            selected={interaction.selected.has(node.id)}
            connecting={interaction.connectFrom === node.id}
            connectFrom={interaction.connectFrom}
            onSelect={(additive) => interaction.selectNode(node.id, additive)}
            onDragStart={(event) => interaction.startDrag(node.id, event)}
            onStartConnect={() => interaction.setConnectFrom(node.id)}
            onFinishConnect={() => interaction.finishConnect(node.id)}
            onDuplicate={() => actions.duplicateOne(node.id)}
            onFront={() => actions.changeLayer(node.id, true)}
            onBack={() => actions.changeLayer(node.id, false)}
            onDelete={() => actions.removeNode(node.id)}
            onMenu={(event) => interaction.openMenu(event, node.id)}
            onImageTools={(event) => {
              // 菜单是 absolute 定位在 stage 里（和右键菜单同一坐标系），传 client 坐标会整体偏出容器
              const rect = viewport.containerRef.current?.getBoundingClientRect();
              setImageMenu({
                x: Math.max(4, Math.min(event.clientX - (rect?.left ?? 0), (rect?.width ?? 800) - 200)),
                y: Math.max(4, Math.min(event.clientY - (rect?.top ?? 0), (rect?.height ?? 600) - 40)),
                nodeId: node.id,
              });
            }}
            onOpenSettings={(event) => {
              // 同图片工具菜单：舞台屏幕坐标 + 边界钳制，弹层 264 宽、最高约 380
              const rect = viewport.containerRef.current?.getBoundingClientRect();
              setNodeSettings({
                x: Math.max(4, Math.min(event.clientX - (rect?.left ?? 0) - 40, (rect?.width ?? 800) - 272)),
                y: Math.max(4, Math.min(event.clientY - (rect?.top ?? 0) + 14, (rect?.height ?? 600) - 320)),
                nodeId: node.id,
              });
            }}
            onPreview={() => setPreviewId(node.id)}
            onGenerate={() => void generation.generateForNode(node.id)}
            generating={generation.generating.has(node.id)}
            isBase={
              !!basePath &&
              !!node.content &&
              node.content.replace(/\\/g, "/") === basePath.replace(/\\/g, "/")
            }
            onResizeStart={(event) => interaction.startResize(node, event)}
            onContentChange={(content) => {
              applyBoard({
                ...document.boardRef.current,
                nodes: document.boardRef.current.nodes.map((item) =>
                  item.id === node.id ? { ...item, content } : item,
                ),
              });
            }}
          />
        ))}
        {interaction.box && (
          <div
            className="pointer-events-none absolute border border-brand bg-brand/10"
            style={{
              left: interaction.box.x,
              top: interaction.box.y,
              width: interaction.box.w,
              height: interaction.box.h,
              borderWidth: 1 / board.viewport.k,
            }}
          />
        )}
      </InfiniteCanvas>

      {searchOpen && (
        <CanvasSearch
          nodes={board.nodes}
          onClose={() => setSearchOpen(false)}
          onPick={(node) => {
            interaction.setSelected(new Set([node.id]));
            viewport.centerOn(node);
            setSearchOpen(false);
          }}
        />
      )}

      {interaction.selectedEdge && (
        <div
          data-canvas-interactive
          data-edge-inspector
          className="absolute left-1/2 top-2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-[6px] border border-hairline bg-surface px-2 py-1 shadow"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span className="text-[10px] text-fg-muted">连线标签</span>
          <input
            data-field="edge-label"
            className="h-6 w-40 rounded-[4px] border border-hairline bg-canvas px-1.5 text-[10px] text-fg outline-none focus:border-brand"
            value={board.edges.find((edge) => edge.id === interaction.selectedEdge)?.label ?? ""}
            onChange={(event) =>
              applyBoard(setEdgeLabel(board, interaction.selectedEdge!, event.target.value))
            }
          />
          <button
            className="rounded px-1 text-destructive hover:bg-destructive/10"
            onClick={() => {
              applyBoard({
                ...board,
                edges: board.edges.filter((edge) => edge.id !== interaction.selectedEdge),
              });
              interaction.setSelectedEdge(null);
            }}
            title="删除连线"
          >
            ✕
          </button>
        </div>
      )}

      <CanvasSelectionToolbar
        count={interaction.selected.size}
        onAlign={actions.alignSelection}
        onDistribute={actions.distributeSelection}
        onDuplicate={actions.duplicateSelection}
        onDelete={actions.deleteSelection}
        onClear={() => interaction.setSelected(new Set())}
        onAddToVideo={
          onAddToVideo && selectedImageRefs.length > 0
            ? () => onAddToVideo(selectedImageRefs)
            : undefined
        }
      />

      {inspectorOpen && singleSelectedId && (
        <NodeInspector
          node={board.nodes.find((node) => node.id === singleSelectedId)!}
          onClose={() => setInspectorOpen(false)}
          onChange={(patch) => {
            applyBoard({
              ...board,
              nodes: board.nodes.map((node) => (node.id === singleSelectedId ? { ...node, ...patch } : node)),
            });
          }}
        />
      )}

      {/*
       * 节点设置 popover：与 NodeInspector 走同一条 applyBoard 写回链路、读同一份
       * board.nodes —— 两处同时开着也是一份状态，改哪边另一边立刻跟着显示。
       */}
      {nodeSettings && settingsNode && (
        <CanvasNodeSettings
          node={settingsNode}
          x={nodeSettings.x}
          y={nodeSettings.y}
          onClose={() => setNodeSettings(null)}
          onChange={(patch) => {
            applyBoard({
              ...board,
              nodes: board.nodes.map((node) => (node.id === settingsNode.id ? { ...node, ...patch } : node)),
            });
          }}
        />
      )}

      <CanvasMiniMap
        nodes={board.nodes}
        viewport={board.viewport}
        size={viewport.canvasSize}
        generatingNodes={generation.generating}
        onJump={interaction.jumpTo}
      />

      {/* 创作台右栏没有整条工具栏，给一个常驻控制簇（缩放/适配/撤销/重做） */}
      {viewportDock && (
        <CanvasViewportDock
          scale={board.viewport.k}
          canUndo={document.historySizes.undo > 0}
          canRedo={document.historySizes.redo > 0}
          onZoom={viewport.zoomBy}
          onFit={viewport.fitView}
          onUndo={document.undo}
          onRedo={document.redo}
        />
      )}

      {imageMenu && (
        <CanvasContextMenu
          x={imageMenu.x}
          y={imageMenu.y}
          items={[
            {
              id: "crop",
              label: "裁剪…",
              onPick: () => {
                imageTools.begin(imageMenu.nodeId, "crop");
                setImageMenu(null);
              },
            },
            {
              id: "rotate",
              label: "旋转 90°",
              onPick: () => {
                imageTools.rotate(imageMenu.nodeId, 90);
                setImageMenu(null);
              },
            },
            {
              id: "split",
              label: "拆分…",
              onPick: () => {
                imageTools.begin(imageMenu.nodeId, "split");
                setImageMenu(null);
              },
            },
            {
              id: "upscale",
              label: "放大…",
              onPick: () => {
                imageTools.begin(imageMenu.nodeId, "upscale");
                setImageMenu(null);
              },
            },
            {
              id: "view",
              label: "查看大图",
              onPick: () => {
                setPreviewId(imageMenu.nodeId);
                setImageMenu(null);
              },
            },
            ...(onAddToVideo
              ? [
                  {
                    id: "add-to-video",
                    label: "加入视频",
                    onPick: () => {
                      const node = board.nodes.find((item) => item.id === imageMenu.nodeId);
                      const ref = node ? assetRefFromCanvasNode(node) : null;
                      if (ref) onAddToVideo([ref]);
                      setImageMenu(null);
                    },
                  },
                ]
              : []),
          ]}
          onClose={() => setImageMenu(null)}
        />
      )}

      {interaction.menu && (
        <CanvasContextMenu
          x={interaction.menu.x}
          y={interaction.menu.y}
          items={menuItems}
          onClose={() => interaction.setMenu(null)}
        />
      )}

      {/* 图片工具弹窗（裁剪/拆分/放大）：由 workspace 的 imageTools 状态驱动 */}
      <CanvasImageDialogs tools={imageTools} />

      {board.nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="text-center text-[12px] text-fg-muted">
            <div className="mb-1 text-[14px] text-fg">画布是空的</div>
            {viewportDock
              ? "点上方「历史」加一张图，或在空白处右键新建节点"
              : "点「历史」加一张图，或「文本 / 提示词」新建节点"}
          </div>
        </div>
      )}
    </div>
  );
}

