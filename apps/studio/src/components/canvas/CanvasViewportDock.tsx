/**
 * 创作台的画布控制簇（底部左侧）：缩放 −/%/+/适应 + 撤销/重做。
 *
 * 独立画布页有一条完整工具栏；创作台右栏只有半个屏幕宽，塞不下整条，
 * 但一个入口都不给会让右栏看起来像「预览窗」而不是「工作台」——
 * 这个浮簇补的是「一眼能看出这块可以操作」。
 *
 * 位置：小地图在右下（bottom-3 right-3），选区栏/搜索在顶部居中，左下空闲。
 * 抽屉（历史/Run）从左侧滑入且 z-40，会盖住它 —— 符合预期。
 */
import { Maximize2, Redo2, Undo2, ZoomIn, ZoomOut } from "lucide-react";

export function CanvasViewportDock({
  scale,
  canUndo,
  canRedo,
  onZoom,
  onFit,
  onUndo,
  onRedo,
}: {
  scale: number;
  canUndo: boolean;
  canRedo: boolean;
  onZoom: (factor: number) => void;
  onFit: () => void;
  onUndo: () => void;
  onRedo: () => void;
}) {
  return (
    <div
      data-canvas-interactive
      data-canvas-viewport-dock
      className="absolute bottom-3 left-3 z-30 flex items-center gap-0.5 rounded-[8px] border border-hairline bg-surface/90 px-1 py-0.5 shadow-sm backdrop-blur-sm"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button className="tb-btn" onClick={() => onZoom(1 / 1.2)} title="缩小" aria-label="缩小">
        <ZoomOut size={14} />
      </button>
      <button
        className="tb-btn w-10 text-[10px] tabular-nums"
        onClick={() => onZoom(1 / scale)}
        title="重置到 100%"
        aria-label="重置缩放"
      >
        {Math.round(scale * 100)}%
      </button>
      <button className="tb-btn" onClick={() => onZoom(1.2)} title="放大" aria-label="放大">
        <ZoomIn size={14} />
      </button>
      <button className="tb-btn" onClick={onFit} title="适应窗口" aria-label="适应窗口">
        <Maximize2 size={14} />
      </button>

      <span className="tb-sep" />

      <button
        className="tb-btn disabled:opacity-35"
        disabled={!canUndo}
        onClick={onUndo}
        title="撤销 (Ctrl+Z)"
        aria-label="撤销"
      >
        <Undo2 size={14} />
      </button>
      <button
        className="tb-btn disabled:opacity-35"
        disabled={!canRedo}
        onClick={onRedo}
        title="重做 (Ctrl+Shift+Z)"
        aria-label="重做"
      >
        <Redo2 size={14} />
      </button>
    </div>
  );
}
