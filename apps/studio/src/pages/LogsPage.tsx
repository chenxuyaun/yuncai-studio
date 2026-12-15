/**
 * 运行日志页（Codeg「Logs」里真正对得上的那页）。
 *
 * 数据只有一路：harness runs 账本（`%LOCALAPPDATA%\harness\runs\*`）——
 * run 列表与事件流都复用任务页的引擎读取能力，页面不造数据。
 * 三种状态如实画：读不到引擎（down）／没有 run（空态）／run 正在跑（持续增量拉）。
 */
import { Logs as LogsIcon } from "lucide-react";

import { LogsEventView } from "../components/run-logs/logs-event-view.component";
import { LogsRunList } from "../components/run-logs/logs-run-list.component";
import { useRunLogs } from "../components/run-logs/use-run-logs.hook";

export function LogsPage() {
  const logs = useRunLogs();
  const liveCount = logs.runs.filter((run) => run.live).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-logs-page>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-hairline bg-surface px-4 py-2.5">
        <h1 className="flex items-center gap-1.5 text-[15px] font-medium text-fg">
          <LogsIcon size={15} /> 运行日志
        </h1>
        <span className="text-[11px] text-fg-muted" data-logs-summary>
          {logs.status === "down"
            ? "读不到引擎账本"
            : `${logs.runs.length} 条 run${liveCount > 0 ? ` · ${liveCount} 条正在跑` : ""}`}
        </span>
        <span className="ml-auto text-[10px] text-fg-muted">
          数据来自 harness 的 runs 账本（events.jsonl 原样展示，不做修饰）
        </span>
      </header>

      {logs.status === "down" ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 p-8 text-center">
          <LogsIcon size={22} className="text-fg-muted opacity-60" />
          <p className="text-[12px] text-fg">读不到引擎账本：内置引擎不可达。</p>
          <p className="max-w-[420px] text-[11px] leading-relaxed text-fg-muted">
            桌面版：引擎随应用启动，稍候点「刷新」；浏览器预览：需要先起
            harness-rs serve（verify 流程会起）。原因：{logs.eventsError ?? "未知"}
          </p>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(280px,340px)_1fr]">
          <div className="flex min-h-0 flex-col border-b border-hairline lg:border-b-0 lg:border-r">
            <LogsRunList runs={logs.runs} selected={logs.selected} onSelect={logs.setSelected} />
          </div>
          {logs.selected ? (
            <LogsEventView
              events={logs.events}
              omitted={logs.omitted}
              live={Boolean(logs.selectedRun?.live)}
              runName={logs.selected.split(/[\\/]/).pop() ?? logs.selected}
              eventsError={logs.eventsError}
              onReload={() => void logs.reload()}
            />
          ) : (
            <div className="flex items-center justify-center p-6 text-[11px] text-fg-muted">
              左边选一条 run 看它的事件流。
            </div>
          )}
        </div>
      )}
    </div>
  );
}
