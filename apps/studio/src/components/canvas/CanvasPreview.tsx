/**
 * 全屏预览（借鉴 infinite-canvas 的放大预览阅读器）。
 * 双击节点或右键「查看大图」打开；Esc / 点背景关闭；图片可滚轮缩放。
 */
import { useEffect, useState } from "react";
import { X, ZoomIn, ZoomOut, Maximize2 } from "lucide-react";
import { assetUrl } from "../../lib/api";
import type { CanvasNode } from "../../lib/canvasTypes";
import { imgFallback } from "../../lib/img-fallback";

export function CanvasPreview({
  node,
  onClose,
}: {
  node: CanvasNode;
  onClose: () => void;
}) {
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isImage = node.kind === "image" && !!node.content;

  return (
    <div
      data-canvas-preview
      className="overlay-in fixed inset-0 z-[100] flex flex-col bg-fg/80 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-white/10 px-4 text-white/90">
        <span className="truncate text-[12px]">{node.title || node.kind}</span>
        <span className="text-[10px] text-white/50">
          {node.kind}
          {node.width ? ` · ${Math.round(node.width)}×${Math.round(node.height)}` : ""}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {isImage && (
            <>
              <button
                className="rounded px-1.5 py-1 hover:bg-white/10"
                onClick={() => setZoom((z) => Math.min(4, z * 1.25))}
                title="放大"
                aria-label="放大"
              >
                <ZoomIn size={15} />
              </button>
              <button
                className="rounded px-1.5 py-1 hover:bg-white/10"
                onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}
                title="缩小"
                aria-label="缩小"
              >
                <ZoomOut size={15} />
              </button>
              <button
                className="rounded px-1.5 py-1 hover:bg-white/10"
                onClick={() => setZoom(1)}
                title="适应窗口"
                aria-label="适应窗口"
              >
                <Maximize2 size={15} />
              </button>
              <span className="w-10 text-center text-[10px] text-white/60">
                {Math.round(zoom * 100)}%
              </span>
            </>
          )}
          <button
            className="ml-1 rounded px-1.5 py-1 hover:bg-white/10"
            onClick={onClose}
            title="关闭"
            aria-label="关闭预览"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-4">
        {isImage ? (
          <div className="flex h-full items-center justify-center">
            <img
              src={assetUrl(node.content!)}
              onError={imgFallback}
              alt={node.title}
              className="max-h-full max-w-full object-contain"
              style={{ transform: `scale(${zoom})`, transformOrigin: "center" }}
              draggable={false}
            />
          </div>
        ) : (
          <div className="mx-auto max-w-3xl whitespace-pre-wrap rounded-[6px] bg-surface p-5 text-[13px] leading-relaxed text-fg">
            {node.content || "（空节点）"}
            {node.prompt && (
              <div className="mt-3 border-t border-hairline pt-3 text-[11px] text-fg-muted">
                提示词：{node.prompt}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
