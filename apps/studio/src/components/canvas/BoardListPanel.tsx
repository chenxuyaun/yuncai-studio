/**
 * 多画布面板（借鉴 infinite-canvas 的多文档切换）。
 *
 * 列出所有画布：名字、节点数、更新时间；当前画布高亮。
 * 新建 → 立即落盘并切换。不做物理删除（避免误删素材；账本式保留）。
 */
import { useEffect, useState } from "react";
import { Plus, X, FolderOpen } from "lucide-react";
import { boardPath, listBoards, readText } from "../../lib/api";
import { parseBoard } from "../../lib/canvasTypes";

type MiniNode = { x: number; y: number; w: number; h: number; kind: string };
type Row = { name: string; nodes: number; updated: string; mini: MiniNode[] };

function BoardMini({ nodes }: { nodes: MiniNode[] }) {
  const W = 56;
  const H = 38;
  if (nodes.length === 0) {
    return (
      <span
        className="flex h-[38px] w-[56px] shrink-0 items-center justify-center rounded-[4px] border border-dashed border-hairline text-[8px] text-fg-muted/60"
        data-board-thumb
      >
        空
      </span>
    );
  }
  const minX = Math.min(...nodes.map((n) => n.x));
  const minY = Math.min(...nodes.map((n) => n.y));
  const maxX = Math.max(...nodes.map((n) => n.x + n.w));
  const maxY = Math.max(...nodes.map((n) => n.y + n.h));
  const k = Math.min((W - 6) / Math.max(1, maxX - minX), (H - 6) / Math.max(1, maxY - minY));
  const tx = (x: number) => (x - minX) * k + 3;
  const ty = (y: number) => (y - minY) * k + 3;
  return (
    <span
      className="shrink-0 overflow-hidden rounded-[4px] border border-hairline bg-canvas"
      data-board-thumb
      title={`${nodes.length} 个节点`}
    >
      <svg width={W} height={H}>
        {nodes.map((n, i) => (
          <rect
            key={i}
            x={tx(n.x)}
            y={ty(n.y)}
            width={Math.max(1.5, n.w * k)}
            height={Math.max(1.5, n.h * k)}
            rx={0.5}
            fill={n.kind === "image" ? "#e87a8a" : n.kind === "group" ? "none" : "#b9b3bd"}
            stroke={n.kind === "group" ? "#e87a8a" : "none"}
            strokeDasharray={n.kind === "group" ? "2 1" : undefined}
            strokeWidth={0.6}
          />
        ))}
      </svg>
    </span>
  );
}

export function BoardListPanel({
  current,
  onSwitch,
  onCreate,
  onClose,
}: {
  current: string;
  onSwitch: (name: string) => void;
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const names = await listBoards();
      const out: Row[] = [];
      for (const n of names) {
        const text = await readText(await boardPath(n));
        const b = parseBoard(text);
        out.push({
          name: n,
          nodes: b?.nodes.length ?? 0,
          updated: b?.updatedAt ?? "",
          mini: (b?.nodes ?? []).map((x) => ({
            x: x.x,
            y: x.y,
            w: x.width,
            h: x.height,
            kind: x.kind,
          })),
        });
      }
      if (alive) setRows(out);
    })();
    return () => {
      alive = false;
    };
  }, [current]);

  const create = () => {
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    onCreate(n);
    setName("");
    setBusy(false);
  };

  return (
    <div
      data-canvas-interactive
      data-board-list
      className="absolute left-0 top-0 z-40 flex h-full w-[260px] flex-col border-r border-hairline bg-surface shadow-lg"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-hairline px-3">
        <FolderOpen size={14} className="text-fg-muted" />
        <span className="text-[12px] font-medium text-fg">画布</span>
        <button className="ml-auto text-fg-muted" onClick={onClose} aria-label="关闭画布面板">
          <X size={15} />
        </button>
      </div>

      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-hairline px-2">
        <input
          data-field="new-board"
          className="h-7 flex-1 rounded-[6px] border border-hairline bg-canvas px-2 text-[11px] text-fg outline-none focus:border-brand"
          placeholder="新画布名"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
        />
        <button
          className="h-7 rounded-[6px] bg-brand px-2 text-[11px] text-white disabled:opacity-40"
          disabled={busy || name.trim().length === 0}
          onClick={create}
          data-action="create-board"
        >
          <Plus size={13} className="inline" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {rows.length === 0 && (
          <div className="px-3 py-5 text-center text-[11px] text-fg-muted">还没有画布</div>
        )}
        {rows.map((r) => (
          <button
            key={r.name}
            data-board-row={r.name}
            className={`flex w-full items-center gap-2 border-b border-hairline px-2.5 py-2 text-left ${
              r.name === current ? "bg-brand-soft" : "hover:bg-canvas"
            }`}
            onClick={() => onSwitch(r.name)}
          >
            <BoardMini nodes={r.mini} />
            <span
              className={`truncate text-[11px] ${
                r.name === current ? "font-medium text-brand" : "text-fg"
              }`}
            >
              {r.name}
            </span>
            <span className="ml-auto shrink-0 text-[9px] text-fg-muted">
              {r.nodes} 节点
            </span>
            <span className="shrink-0 text-[9px] text-fg-muted/70">
              {r.updated ? r.updated.slice(5, 16).replace("T", " ") : "—"}
            </span>
          </button>
        ))}
      </div>

      <div className="shrink-0 border-t border-hairline px-2 py-1.5 text-[9px] text-fg-muted">
        画布文件在数据目录 boards/ 下；不提供物理删除，避免误删素材
      </div>
    </div>
  );
}

