/**
 * 画布内搜索（借鉴 infinite-canvas 的节点定位）。
 * Ctrl+F 打开；匹配标题与内容；点结果选中并居中该节点。
 */
import { useEffect, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import type { CanvasNode } from "../../lib/canvasTypes";

export function CanvasSearch({
  nodes,
  onPick,
  onClose,
}: {
  nodes: CanvasNode[];
  onPick: (node: CanvasNode) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const hits = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return nodes.slice(0, 12);
    return nodes
      .filter(
        (n) =>
          n.title.toLowerCase().includes(needle) ||
          (n.content ?? "").toLowerCase().includes(needle) ||
          (n.prompt ?? "").toLowerCase().includes(needle) ||
          (n.labels ?? []).some((l) => l.toLowerCase().includes(needle)),
      )
      .slice(0, 20);
  }, [nodes, q]);

  return (
    <div
      data-canvas-interactive
      data-canvas-search
      className="absolute left-1/2 top-14 z-50 w-[380px] -translate-x-1/2 overflow-hidden rounded-[6px] border border-hairline bg-surface shadow-lg"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex h-9 items-center gap-1.5 border-b border-hairline px-2">
        <Search size={13} className="text-fg-muted" />
        <input
          className="h-7 flex-1 bg-transparent text-[12px] text-fg outline-none"
          placeholder="搜标题 / 内容 / 提示词 / 标签…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
        />
        <button className="text-fg-muted" onClick={onClose} aria-label="关闭搜索">
          <X size={14} />
        </button>
      </div>
      <div className="max-h-[260px] overflow-y-auto py-1">
        {hits.length === 0 && (
          <div className="px-3 py-4 text-center text-[11px] text-fg-muted">没有匹配的节点</div>
        )}
        {hits.map((n) => (
          <button
            key={n.id}
            className="flex w-full items-baseline gap-2 px-2.5 py-1.5 text-left hover:bg-canvas"
            onClick={() => onPick(n)}
          >
            <span className="shrink-0 rounded bg-canvas px-1 text-[9px] text-fg-muted">
              {n.kind}
            </span>
            <span className="truncate text-[11px] text-fg">{n.title}</span>
            <span className="ml-auto shrink-0 text-[9px] text-fg-muted">
              {Math.round(n.x)},{Math.round(n.y)}
            </span>
          </button>
        ))}
      </div>
      <div className="border-t border-hairline px-2 py-1 text-[9px] text-fg-muted">
        共 {nodes.length} 个节点 · 回车前请点选结果
      </div>
    </div>
  );
}
