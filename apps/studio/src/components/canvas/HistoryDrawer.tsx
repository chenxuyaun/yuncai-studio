/**
 * 「从历史加图」抽屉（借鉴 infinite-canvas `canvas-side-panel.tsx` 的 assets Tab）。
 * 不新建资产库：直接读云章已有 SQLite 历史（list_history / search_history）。
 */
import { useEffect, useState } from "react";
import { X, Search } from "lucide-react";
import { assetUrl, listHistory, searchHistory, type HistoryView } from "../../lib/api";
import { imgFallback } from "../../lib/img-fallback";

export function HistoryDrawer({
  onAdd,
  onClose,
}: {
  onAdd: (items: HistoryView[]) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<HistoryView[]>([]);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    (async () => {
      const rows = query.trim()
        ? await searchHistory(query.trim(), 60, 0)
        : await listHistory(60, 0);
      if (alive) setItems(rows ?? []);
    })();
    return () => {
      alive = false;
    };
  }, [query]);

  const toggle = (id: string) => {
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div
      data-canvas-interactive
      className="drawer-in-left absolute left-0 top-0 z-40 flex h-full w-[260px] flex-col border-r border-hairline bg-surface shadow-lg"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex h-10 shrink-0 items-center border-b border-hairline px-3">
        <span className="text-[12px] font-medium text-fg">从历史加图</span>
        <button className="ml-auto text-fg-muted" onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-hairline px-2">
        <Search size={13} className="text-fg-muted" />
        <input
          className="h-7 flex-1 bg-transparent text-[11px] text-fg outline-none"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜提示词…"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {items.length === 0 && (
          <div className="py-6 text-center text-[11px] text-fg-muted">没有历史图片</div>
        )}
        <div className="grid grid-cols-2 gap-2">
          {items.map((item) => (
            <button
              key={item.id}
              className={`overflow-hidden rounded-[6px] border text-left ${
                chosen.has(item.id) ? "border-brand ring-1 ring-brand" : "border-hairline"
              }`}
              onClick={() => toggle(item.id)}
              title={item.prompt}
            >
              <img
                src={assetUrl(item.assetPath)}
                onError={imgFallback}
                alt=""
                className="h-20 w-full bg-canvas object-cover"
                draggable={false}
              />
              <div className="truncate px-1.5 py-1 text-[9px] text-fg-muted">
                {item.prompt || item.operation}
              </div>
            </button>
          ))}
        </div>
      </div>
      <div className="flex h-11 shrink-0 items-center gap-2 border-t border-hairline px-2">
        <span className="text-[10px] text-fg-muted">已选 {chosen.size}</span>
        <button
          className="ml-auto h-7 rounded-[6px] bg-brand px-3 text-[11px] text-white disabled:opacity-40"
          disabled={chosen.size === 0}
          onClick={() => onAdd(items.filter((i) => chosen.has(i.id)))}
        >
          加入画布
        </button>
      </div>
    </div>
  );
}
