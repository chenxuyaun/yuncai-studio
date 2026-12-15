/**
 * 任务页「流水线」视图：列出流水线、看节点进度、新建一条。
 *
 * 节点状态来自 harness 的运行时：
 * pending（等依赖）/ running / passed / failed / blocked（依赖失败）。
 * 这里只读和启动，不负责推进——推进由 harness 在每单结束时自动做。
 */
import { Loader2, Play, Plus, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  listPipelines,
  rerunPipeline,
  startPipeline,
  type PipelineNodeView,
  type PipelineView,
} from "../../lib/harness-pipeline.service";

const TEMPLATE = `{
  "id": "demo",
  "goal": "把这件事做完",
  "max_rounds": 2,
  "nodes": [
    { "id": "plan", "role": "planner", "goal": "写 3 行计划到 pipeline/plan.md" },
    { "id": "impl", "role": "executor", "depends_on": ["plan"], "goal": "按计划实现，写进 pipeline/impl.md" },
    { "id": "review", "role": "reviewer", "depends_on": ["impl"], "goal": "只读复核，写结论到 pipeline/review.md" }
  ]
}`;

const STATUS_STYLE: Record<string, string> = {
  pending: "text-fg-muted bg-canvas",
  running: "text-brand bg-brand-soft",
  passed: "text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/45",
  failed: "text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/45",
  repairing: "text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/45",
  blocked: "text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/45",
};

const STATUS_TEXT: Record<string, string> = {
  pending: "等待",
  running: "运行中",
  passed: "通过",
  failed: "失败",
  repairing: "修复中",
  blocked: "阻塞",
};

/** 秒 → 「12s / 3m05s / 1h02m」*/
function formatElapsed(seconds?: number | null): string | null {
  if (seconds == null || seconds < 0) return null;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60);
    const rest = Math.round(seconds % 60);
    return `${minutes}m${String(rest).padStart(2, "0")}s`;
  }
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours}h${String(minutes).padStart(2, "0")}m`;
}

function NodeChip({ node, onOpen }: { node: PipelineNodeView; onOpen?: (dir: string) => void }) {
  const style = STATUS_STYLE[node.status] ?? "text-fg-muted bg-canvas";
  const dir = node.dir ?? null;
  const elapsed = formatElapsed(node.elapsedSeconds);
  const running = node.status === "running" || node.status === "repairing";
  // 跑太久通常意味着模型这一轮卡住了，界面上要能看出来
  const stale = running && (node.elapsedSeconds ?? 0) > 300;
  const tip = [
    node.deps?.length ? `依赖：${node.deps.join(", ")}` : "",
    node.outcome ?? "",
    elapsed ? `已跑 ${elapsed}` : "",
    stale ? "超过 5 分钟没结束，可能卡住了" : "",
    dir ? "点击查看这一单的详情" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const inner = (
    <>
      {node.id}
      <span className="opacity-70">{STATUS_TEXT[node.status] ?? node.status}</span>
      {elapsed && <span className={stale ? "font-medium" : "opacity-50"}>{elapsed}</span>}
    </>
  );
  if (dir && onOpen) {
    return (
      <button
        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] hover:ring-1 hover:ring-hairline ${style} ${
          stale ? "ring-1 ring-amber-400" : ""
        }`}
        title={tip}
        onClick={() => onOpen(dir)}
      >
        {inner}
      </button>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ${style} ${
        stale ? "ring-1 ring-amber-400" : ""
      }`}
      title={tip}
    >
      {inner}
    </span>
  );
}

export function HarnessPipelines({
  onOpenRun,
  focusId,
}: {
  onOpenRun?: (dir: string) => void;
  /** 从 run 详情回链过来时高亮这条 */
  focusId?: string | null;
} = {}) {
  const [pipelines, setPipelines] = useState<PipelineView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [specText, setSpecText] = useState(TEMPLATE);
  const [model, setModel] = useState("");
  const [gateway, setGateway] = useState("");
  const [busy, setBusy] = useState(false);
  const [rerunning, setRerunning] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  /** 用原 spec 再跑一遍：成功就把新 id 说出来，刷新列表。 */
  const rerun = async (id: string) => {
    setRerunning(id);
    setError(null);
    setNotice(null);
    try {
      const result = await rerunPipeline(id);
      const failed = result.started.filter((item) => item.error);
      setNotice(
        failed.length === 0
          ? `已从 ${id} 重跑：新流水线 ${result.id}`
          : `已建 ${result.id}，但入队有失败：${failed[0].node}：${failed[0].error}`,
      );
      await load();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setRerunning(null);
    }
  };

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setPipelines(await listPipelines());
    } catch (cause) {
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // 每 5 秒刷新一次：节点状态是 harness 推进的，界面只跟着看
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, []);

  const run = async () => {
    setError(null);
    let spec: unknown;
    try {
      spec = JSON.parse(specText);
    } catch {
      setError("spec 不是合法 JSON");
      return;
    }
    setBusy(true);
    try {
      const result = await startPipeline(spec, {
        model: model.trim() || undefined,
        gateway: gateway.trim() || undefined,
      });
      const failed = result.started.filter((item) => item.error);
      if (failed.length > 0) {
        setError(failed.map((item) => `${item.node}：${item.error}`).join("；"));
      }
      setCreating(false);
      await load();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
        <button
          onClick={() => setCreating((value) => !value)}
          className="flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[11px] font-medium text-white hover:bg-brand-hover"
        >
          <Plus size={12} strokeWidth={2.5} /> 新建流水线
        </button>
        <span className="text-[11px] text-fg-muted">共 {pipelines.length} 条</span>
        <button className="ml-auto flex items-center gap-1 text-[11px] text-fg-muted hover:text-fg" onClick={() => void load()}>
          {loading ? <Loader2 size={12} strokeWidth={2} className="animate-spin" /> : <RefreshCw size={13} strokeWidth={1.5} />}
          刷新
        </button>
      </div>

      {error && <div className="mx-3 mt-2 rounded-[6px] border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 px-3 py-2 text-[11px] text-red-700 dark:text-red-300">{error}</div>}

      {notice && (
        <div className="mx-3 mt-2 flex items-start justify-between gap-2 rounded-[6px] border border-hairline bg-surface px-3 py-2 text-[11px] text-fg-muted">
          <span>{notice}</span>
          <button className="shrink-0 underline" onClick={() => setNotice(null)}>
            知道了
          </button>
        </div>
      )}

      {creating && (
        <div className="mx-3 mt-2 flex flex-col gap-2 rounded-lg border border-hairline bg-surface px-3 py-2.5">
          <div className="text-[12px] font-medium text-fg">流水线 spec</div>
          <div className="text-[10px] leading-relaxed text-fg-muted">
            节点用 <code>role</code>（planner / executor / reviewer）或 <code>kind=gate</code>；
            依赖写 <code>depends_on</code>。每个节点会独立跑一条 run，依赖通过后自动启动。
          </div>
          <textarea
            value={specText}
            onChange={(event) => setSpecText(event.target.value)}
            rows={10}
            spellCheck={false}
            className="w-full resize-y rounded-[6px] border border-hairline bg-canvas px-2 py-1.5 font-mono text-[11px] leading-relaxed text-fg outline-none focus:border-brand"
          />
          <div className="flex flex-wrap gap-2">
            <Input value={model} onChange={(event) => setModel(event.target.value)} placeholder="模型覆盖（可空，如 workbuddy/hy4free）" className="min-w-0 flex-1 font-mono text-[11px]" />
            <Input value={gateway} onChange={(event) => setGateway(event.target.value)} placeholder="网关（可空，如 http://127.0.0.1:8402/v1）" className="min-w-0 flex-1 font-mono text-[11px]" />
          </div>
          <div className="flex gap-2">
            <Button size="sm" className="h-8 gap-1.5 bg-brand text-[12px] text-white hover:bg-brand-hover" disabled={busy} onClick={() => void run()}>
              {busy ? <Loader2 size={13} strokeWidth={2} className="animate-spin" /> : <Play size={13} strokeWidth={2} />}
              启动
            </Button>
            <Button variant="outline" size="sm" className="h-8 text-[12px]" onClick={() => setCreating(false)}>
              取消
            </Button>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {pipelines.length === 0 && !loading && (
          <div className="rounded-lg border border-dashed border-hairline px-4 py-10 text-center text-[12px] text-fg-muted">
            还没有流水线。点「新建流水线」用 JSON spec 建一条（模板已填好）。
          </div>
        )}
        <div className="flex flex-col gap-2">
          {pipelines.map((pipeline) => {
            const nodes = pipeline.nodes ?? [];
            const done = nodes.filter((node) => node.status === "passed").length;
            const bad = nodes.filter((node) => node.status === "failed" || node.status === "blocked").length;
            return (
              <article
                key={pipeline.id}
                className={`rounded-lg border bg-surface px-3 py-2.5 ${
                  focusId === pipeline.id ? "border-brand ring-1 ring-brand/30" : "border-hairline"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[12px] font-medium text-fg">{pipeline.id}</span>
                  <span className="text-[10px] text-fg-muted">
                    {done}/{nodes.length} 通过{bad > 0 ? ` · ${bad} 个失败/阻塞` : ""}
                  </span>
                  {pipeline.workspaceRoot && (
                    <span className="truncate font-mono text-[10px] text-fg-muted/70" title={pipeline.workspaceRoot}>
                      {pipeline.workspaceRoot}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={rerunning === pipeline.id}
                    onClick={() => void rerun(pipeline.id)}
                    title="用同一个 spec 再跑一遍（新 id 带 -rN 后缀，工作区独立）"
                    className="ml-auto flex items-center gap-1 rounded-[6px] border border-hairline px-2 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-40"
                  >
                    <Play size={10} strokeWidth={2} />
                    {rerunning === pipeline.id ? "启动中…" : "再跑一遍"}
                  </button>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {nodes.map((node) => (
                    <NodeChip key={node.id} node={node} onOpen={onOpenRun} />
                  ))}
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}




