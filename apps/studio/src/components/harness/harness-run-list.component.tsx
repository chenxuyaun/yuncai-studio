/**
 * 任务页左栏：下单/评估/刷新、搜索、筛选、评分概览、排队、run 列表、多选导出。
 *
 * 纯展示 + 回调：所有状态和请求都留在页面里，这里只决定「怎么画」。
 */
import { Download, ListChecks, Play, Plus, RefreshCw, Search, Square } from "lucide-react";

import { formatSeconds, formatTokens } from "../../lib/harness-format.service";
import { HaltedTag, OutcomeBadge } from "./harness-status.component";

type Run = {
  dir: string;
  run: string;
  goal: string;
  workspace: string;
  outcome: string;
  rounds: number;
  halted?: boolean;
  live?: boolean;
};

type Scorecard = {
  total: number;
  passRate: number;
  avgRounds: number;
  avgSeconds: number;
  firstPass: number;
  recovered: number;
  tokensTotal: number;
  halted: number;
  cancelled: number;
  categories: { category: string; complete: number; finished: number; passRate: number; tokensTotal: number }[];
};

type Props = {
  allShownPicked: boolean;
  busy: boolean;
  debouncedQuery: string;
  exportBusy: boolean;
  exportError: string | null;
  exportResult: string | null;
  multiSelect: boolean;
  onClearLabel: () => void;
  onClearQuery: () => void;
  onExportSelected: () => void;
  onFilterChange: (filter: "all" | "live" | "done" | "problem") => void;
  onOpenBenchmark: () => void;
  onOpenOrder: () => void;
  onQueryChange: (value: string) => void;
  onReload: () => void;
  onRemoveQueued: (index: number) => void;
  onSelectRun: (dir: string) => void;
  onStopService: () => void;
  /** 重新启动已停止的内置引擎。 */
  onStartEngine: () => void;
  onToggleAllShown: () => void;
  onToggleMultiSelect: () => void;
  onTogglePicked: (dir: string) => void;
  pickedDirs: string[];
  queue: { dir?: string; run?: string }[];
  queueError: string | null;
  runFilter: "all" | "live" | "done" | "problem";
  runLabel: string | null;
  runQuery: string;
  runsDone: number;
  runsLive: number;
  runsProblem: number;
  runsTotal: number;
  scorecard: Scorecard | null;
  selected: string;
  liveOutcome?: string | null;
  shownRuns: Run[];
  showStop: boolean;
  /** 内置引擎已停止（用户点过「停止」）：不再接收新任务。 */
  stopped?: boolean;
  /** 模型网关代理没起来时的说明（下单会以 TRANSPORT 失败）。 */
  gatewayNote?: string | null;
  status: "loading" | "ok" | "down";
  totalRuns: number | null;
};

export function HarnessRunList(props: Props) {
  const {
    allShownPicked,
    busy,
    debouncedQuery,
    exportBusy,
    exportError,
    exportResult,
    multiSelect,
    onClearLabel,
    onClearQuery,
    onExportSelected,
    onFilterChange,
    onOpenBenchmark,
    onOpenOrder,
    onQueryChange,
    onReload,
    onRemoveQueued,
    onSelectRun,
    onStopService,
    onStartEngine,
    onToggleAllShown,
    onToggleMultiSelect,
    onTogglePicked,
    pickedDirs,
    queue,
    queueError,
    runFilter,
    runLabel,
    runQuery,
    runsDone,
    runsLive,
    runsProblem,
    runsTotal,
    scorecard,
    selected,
    liveOutcome,
    shownRuns,
    showStop,
    stopped,
    gatewayNote,
    status,
    totalRuns,
  } = props;

  return (
    <div className="w-[46%] min-w-[260px] overflow-auto border-r border-hairline">
      {stopped && (
        <div className="flex items-center justify-between gap-2 border-b border-amber-400/40 bg-amber-500/10 px-3 py-1.5 text-[11px] leading-relaxed text-amber-600">
          <span>引擎已停止：不再接收新任务，正在跑的 run 已终止。</span>
          <button
            disabled={busy}
            onClick={onStartEngine}
            className="flex shrink-0 items-center gap-1 rounded-md border border-amber-400/50 px-2 py-0.5 font-medium hover:bg-amber-500/15 disabled:opacity-50"
          >
            <Play size={11} strokeWidth={2} /> {busy ? "恢复中…" : "重新启动"}
          </button>
        </div>
      )}
      {!stopped && gatewayNote && (
        <div className="border-b border-hairline bg-surface px-3 py-1.5 text-[11px] leading-relaxed text-fg-muted">
          {gatewayNote}
        </div>
      )}
      <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-2">
        <div className="flex items-center gap-2">
          <button
            onClick={onOpenOrder}
            className="flex items-center gap-1 rounded-lg bg-brand px-2.5 py-1 text-[11px] font-medium text-white hover:bg-brand-hover"
          >
            <Plus size={12} strokeWidth={2.5} /> 下单
          </button>
          <span className="flex items-center gap-1 text-[11px] text-fg-muted">
            <ListChecks size={13} strokeWidth={1.5} />
            {status === "loading" ? "连接中…" : `${shownRuns.length} 个任务`}
          </span>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-fg-muted">
          <button className="flex items-center gap-1 hover:text-fg" title="跑一整套评测任务（benchmarks/*.json）" onClick={onOpenBenchmark}>
            <ListChecks size={13} strokeWidth={1.5} /> 评估
          </button>
          <button className="flex items-center gap-1 hover:text-fg" onClick={onReload}>
            <RefreshCw size={13} strokeWidth={1.5} /> 刷新
          </button>
          {showStop && (
            <button
              disabled={busy}
  title="停止内置引擎：拒收新任务并终止正在跑的 run"
              className="flex items-center gap-1 hover:text-fg disabled:opacity-50"
              onClick={onStopService}
            >
              <Square size={12} strokeWidth={1.5} /> 停止
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-hairline px-3 py-1.5">
        <Search size={12} strokeWidth={1.8} className="shrink-0 text-fg-muted" />
        <input
          value={runQuery}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="搜索任务 / 工作区"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[11px] text-fg outline-none placeholder:text-fg-muted"
        />
        {runQuery && (
          <button className="shrink-0 text-[10px] text-fg-muted hover:text-fg" onClick={onClearQuery}>
            清除
          </button>
        )}
      </div>
      {debouncedQuery && (
        <div className="border-b border-hairline px-4 py-1 text-[10px] text-fg-muted">
          共 {totalRuns ?? shownRuns.length} 条匹配
          {totalRuns === null ? "（当前 harness 未返回 total；搜索需要新版 harness）" : ""}
        </div>
      )}
      {runLabel && (
        <div className="border-b border-hairline px-4 py-1 text-[10px]">
          <button
            className="rounded-full bg-brand-soft px-2 py-0.5 text-brand"
            title="清除评估标签过滤"
            onClick={onClearLabel}
          >
            评估：{runLabel} ×
          </button>
        </div>
      )}

      <div className="flex items-center gap-1 border-b border-hairline px-4 py-1.5">
        {(
          [
            ["all", "全部", runsTotal],
            ["live", "在跑", runsLive],
            ["done", "完成", runsDone],
            ["problem", "有问题", runsProblem],
          ] as const
        ).map(([key, label, count]) => (
          <button
            key={key}
            onClick={() => onFilterChange(key)}
            className={`rounded-full px-2 py-0.5 text-[10px] ${
              runFilter === key ? "bg-brand-soft text-brand" : "text-fg-muted hover:bg-surface hover:text-fg"
            }`}
          >
            {label} {count}
          </button>
        ))}
        <button
          onClick={onToggleMultiSelect}
          title="勾选多单，把它们跑出来的报告/改动/状态导出到一个目录"
          className={`ml-auto flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ${
            multiSelect ? "bg-brand-soft text-brand" : "text-fg-muted hover:bg-surface hover:text-fg"
          }`}
        >
          <ListChecks size={11} strokeWidth={1.8} /> {multiSelect ? "退出多选" : "多选"}
        </button>
      </div>

      {scorecard && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 border-b border-hairline px-4 py-1.5 text-[10px] text-fg-muted">
          <span>共 {scorecard.total}</span>
          <span>完成率 {Math.round(scorecard.passRate * 100)}%</span>
          <span>平均 {scorecard.avgRounds.toFixed(1)} 轮</span>
          <span>平均 {formatSeconds(scorecard.avgSeconds)}</span>
          <span>首轮通过 {scorecard.firstPass}</span>
          <span>修复后通过 {scorecard.recovered}</span>
          <span>token {formatTokens(scorecard.tokensTotal)}</span>
          {scorecard.halted > 0 && <span className="text-amber-700 dark:text-amber-300">解武装 {scorecard.halted}</span>}
          {scorecard.cancelled > 0 && <span>已取消 {scorecard.cancelled}</span>}
        </div>
      )}

      {scorecard && scorecard.categories.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 border-b border-hairline px-4 py-1 text-[10px] text-fg-muted">
          <span className="text-fg-muted">按类别</span>
          {scorecard.categories.map((cat) => (
            <span key={cat.category}>
              {cat.category} {cat.complete}/{cat.finished} · {Math.round(cat.passRate * 100)}% ·{" "}
              {formatTokens(cat.tokensTotal)}tk
            </span>
          ))}
        </div>
      )}

      {multiSelect && (
        <div className="border-b border-hairline bg-surface/50 px-4 py-1.5">
          <div className="flex flex-wrap items-center gap-2 text-[10px] text-fg-muted">
            <button className="rounded-full border border-hairline px-2 py-0.5 hover:text-fg" onClick={onToggleAllShown}>
              {allShownPicked ? "取消全选" : "全选"}
            </button>
            <span>已选 {pickedDirs.length}</span>
            <button
              className="flex items-center gap-1 rounded-full bg-brand px-2 py-0.5 text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
              disabled={exportBusy || pickedDirs.length === 0}
              onClick={onExportSelected}
            >
              <Download size={11} strokeWidth={2} /> {exportBusy ? "导出中…" : "导出所选"}
            </button>
          </div>
          {exportResult && <div className="mt-1 text-[10px] text-fg-muted">{exportResult}</div>}
          {exportError && <div className="mt-1 text-[10px] text-red-600">{exportError}</div>}
        </div>
      )}

      {queue.length > 0 && (
        <div className="border-b border-hairline bg-surface/70 px-4 py-2">
          <div className="text-[11px] font-medium text-fg">排队中 {queue.length}</div>
          <div className="mt-1 flex flex-col gap-0.5">
            {queue.map((item, index) => (
              <div
                key={item.dir ?? item.run ?? index}
                title={item.dir}
                className="flex items-center justify-between gap-2 text-[11px] text-fg-muted"
              >
                <span className="truncate font-mono">{item.run ?? `第 ${index + 1} 单`}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-[10px]">等待中</span>
                  <button
                    className="text-[10px] underline-offset-2 hover:text-red-600 hover:underline"
                    title="从排队里移除这一单（不打断正在跑的那一单）"
                    onClick={() => onRemoveQueued(index)}
                  >
                    移除
                  </button>
                </span>
              </div>
            ))}
          </div>
          {queueError && <div className="mt-1 text-[10px] text-red-600">{queueError}</div>}
        </div>
      )}

      {shownRuns.map((run) => (
        <div
          key={run.dir}
          className={`flex items-stretch border-l-2 ${
            selected === run.dir ? "border-l-brand bg-surface" : "border-l-transparent hover:bg-surface/60"
          }`}
        >
          {multiSelect && (
            <label className="flex shrink-0 cursor-pointer items-start pl-3 pt-3.5">
              <input
                type="checkbox"
                checked={pickedDirs.includes(run.dir)}
                onChange={() => onTogglePicked(run.dir)}
                style={{ accentColor: "var(--color-brand)" }}
                className="size-3"
                aria-label={`选择 ${run.run}`}
              />
            </label>
          )}
          <button onClick={() => onSelectRun(run.dir)} className="block w-full min-w-0 flex-1 px-4 py-2.5 text-left">
            <div className="flex items-center gap-2">
              <OutcomeBadge outcome={run.outcome} />
              {run.halted && <HaltedTag />}
              {run.live && !(run.dir === selected && liveOutcome) && (
                <span className="text-[10px] text-brand">● 正在跑</span>
              )}
            </div>
            <div className="mt-1 truncate text-xs text-fg">{run.goal || "(无任务文本)"}</div>
            <div className="mt-0.5 text-[11px] text-fg-muted">
              {run.workspace} · {run.rounds} 轮
            </div>
          </button>
        </div>
      ))}
      {status === "ok" && shownRuns.length === 0 && (
        <div className="p-4 text-xs text-fg-muted">
          {runsTotal === 0 ? "服务在跑，但还没有任务。" : "这个筛选下没有任务。"}
        </div>
      )}
    </div>
  );
}


