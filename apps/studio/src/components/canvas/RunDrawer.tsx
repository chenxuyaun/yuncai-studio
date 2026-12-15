/**
 * 「导入 harness 轨迹」抽屉（只读 harness 账本，不调用模型）。
 * 选中一条 run → 导入为节点：任务节点 + 每轮节点 + 链式连线。
 */
import { useEffect, useState } from "react";
import { X, RefreshCw, ListChecks } from "lucide-react";
import {
  goalLine,
  harnessRunDetail,
  harnessRuns,
  runToNodes,
  type HarnessRunItem,
} from "../../lib/harnessCanvas";
import type { CanvasEdge, CanvasNode } from "../../lib/canvasTypes";

export function RunDrawer({
  onImport,
  onClose,
  origin,
}: {
  onImport: (nodes: CanvasNode[], edges: CanvasEdge[]) => void;
  onClose: () => void;
  origin: () => { x: number; y: number };
}) {
  const [runs, setRuns] = useState<HarnessRunItem[]>([]);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (filter = label) => {
    setBusy(true);
    setError(null);
    try {
      setRuns(await harnessRuns(40, filter));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doImport = async (run: HarnessRunItem) => {
    setBusy(true);
    setError(null);
    try {
      const detail = await harnessRunDetail(run.dir);
      const { nodes, edges } = runToNodes(run, detail, origin());
      onImport(nodes, edges);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-canvas-interactive
      className="drawer-in-left absolute left-0 top-0 z-40 flex h-full w-[300px] flex-col border-r border-hairline bg-surface shadow-lg"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-hairline px-3">
        <ListChecks size={14} className="text-fg-muted" />
        <span className="text-[12px] font-medium text-fg">导入 harness 轨迹</span>
        <button className="ml-auto text-fg-muted" onClick={onClose} aria-label="关闭">
          <X size={15} />
        </button>
      </div>
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-hairline px-2">
        <input
          className="h-7 flex-1 rounded-[6px] border border-hairline bg-canvas px-2 text-[11px] text-fg outline-none"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void load()}
          placeholder="按 label 过滤，如 bench:arc-eval-v2-c"
        />
        <button
          className="h-7 rounded-[6px] px-1.5 text-fg-muted hover:bg-canvas"
          onClick={() => void load()}
          title="刷新"
        >
          <RefreshCw size={13} className={busy ? "animate-spin" : ""} />
        </button>
      </div>
      {error && (
        <div className="shrink-0 border-b border-hairline px-2 py-1.5 text-[10px] text-destructive">
          {error}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {runs.length === 0 && !busy && (
          <div className="py-6 text-center text-[11px] text-fg-muted">没有 run</div>
        )}
        {runs.map((run) => (
          <button
            key={run.dir}
            className="block w-full border-b border-hairline px-2.5 py-2 text-left hover:bg-canvas"
            onClick={() => void doImport(run)}
            disabled={busy}
            title={run.dir}
          >
            <div className="flex items-center gap-1.5">
              <span
                className={`shrink-0 rounded px-1 text-[9px] ${
                  run.outcome === "complete"
                    ? "bg-status-done text-fg"
                    : run.outcome === "budget-limited"
                      ? "bg-status-review text-fg"
                      : "bg-status-doing text-fg"
                }`}
              >
                {run.outcome || "?"}
              </span>
              <span className="truncate text-[11px] text-fg">{goalLine(run.goal)}</span>
            </div>
            <div className="mt-0.5 truncate text-[9px] text-fg-muted">
              {run.rounds} 轮 · {run.model || "—"} · {run.run}
            </div>
            {run.labels && run.labels.length > 0 && (
              <div className="truncate text-[9px] text-fg-muted/80">{run.labels.join(" ")}</div>
            )}
          </button>
        ))}
      </div>
      <div className="shrink-0 border-t border-hairline px-2 py-1.5 text-[9px] text-fg-muted">
        只读 harness 账本；导入不消耗模型配额
      </div>
    </div>
  );
}


