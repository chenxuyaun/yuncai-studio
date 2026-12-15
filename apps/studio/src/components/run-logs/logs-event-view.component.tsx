/**
 * 日志页右栏：选中 run 的事件流 + 三组过滤（级别 / 关键字 / 时间）。
 *
 * 过滤逻辑全在 logs-events.model.ts（纯函数，回归在 node 里直接锁）；
 * 这里只画：过滤条、「过滤后 X / 共 Y 条」计数、可展开的事件行。
 * 没有匹配就如实说「没有匹配的事件」，不把空渲染成正常。
 */
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";

import {
  LOGS_LEVELS,
  LOGS_TIME_RANGES,
  eventSummary,
  filterEvents,
  type LogsEvent,
  type LogsLevelFilter,
  type LogsTimeRange,
} from "./logs-events.model";

const LEVEL_BADGE: Record<string, string> = {
  error: "bg-red-50 text-red-700 dark:bg-red-950/45 dark:text-red-300",
  warn: "bg-amber-50 text-amber-700 dark:bg-amber-950/45 dark:text-amber-300",
  info: "bg-canvas text-fg-muted",
};

const LEVEL_TEXT: Record<string, string> = { error: "错误", warn: "警告", info: "信息" };

function clockOf(time: string): string {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return time || "—";
  return date.toLocaleTimeString("zh-CN", { hour12: false });
}

function EventRow({ event }: { event: LogsEvent }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-hairline">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11px] hover:bg-canvas/60"
      >
        {open ? <ChevronDown size={11} className="shrink-0" /> : <ChevronRight size={11} className="shrink-0" />}
        <span className="w-[64px] shrink-0 tabular-nums text-fg-muted">{clockOf(event.time)}</span>
        <span className={`shrink-0 rounded px-1 py-0.5 text-[9px] ${LEVEL_BADGE[event.level]}`}>
          {LEVEL_TEXT[event.level]}
        </span>
        <span className="shrink-0 font-mono text-[10px] text-fg-muted">{event.type}</span>
        <span className="min-w-0 flex-1 truncate text-fg" title={event.raw}>
          {eventSummary(event)}
        </span>
        <span className="shrink-0 text-[10px] text-fg-muted">#{event.seq}</span>
      </button>
      {open && (
        <pre className="mx-3 mb-2 overflow-auto rounded-[6px] border border-hairline bg-canvas px-2 py-1.5 text-[10px] leading-relaxed text-fg-muted">
          {JSON.stringify(event.data, null, 2) ?? "（无 data）"}
        </pre>
      )}
    </li>
  );
}

export function LogsEventView({
  events,
  omitted,
  live,
  runName,
  eventsError,
  onReload,
}: {
  events: LogsEvent[];
  omitted: number;
  live: boolean;
  runName: string;
  eventsError: string | null;
  onReload: () => void;
}) {
  const [level, setLevel] = useState<LogsLevelFilter>("all");
  const [keyword, setKeyword] = useState("");
  const [range, setRange] = useState<LogsTimeRange>("all");
  const [now, setNow] = useState(() => new Date());

  const shown = useMemo(
    () => filterEvents(events, { level, keyword, range, now }),
    [events, level, keyword, range, now],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-logs-event-view>
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-surface px-3 py-2 text-[11px]">
        <span className="font-medium text-fg">{runName}</span>
        {live && (
          <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:bg-emerald-950/45 dark:text-emerald-300">
            ● 正在跑 · 每 2 秒增量拉取
          </span>
        )}
        <span className="text-[10px] text-fg-muted" data-logs-counter>
          过滤后 {shown.length} / 共 {events.length} 条事件
        </span>
        {omitted > 0 && (
          <span className="text-[10px] text-fg-muted">（已省略最早的 {omitted} 行，只留最近 2000 行）</span>
        )}
        <button
          type="button"
          onClick={() => {
            setNow(new Date());
            onReload();
          }}
          className="ml-auto flex items-center gap-1 rounded-[6px] border border-hairline px-2 py-1 text-[10px] text-fg-muted hover:border-brand hover:text-brand"
        >
          <RefreshCw size={10} /> 刷新
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-canvas/40 px-3 py-1.5 text-[11px]">
        <select
          value={level}
          onChange={(event) => setLevel(event.target.value as LogsLevelFilter)}
          className="rounded-[6px] border border-hairline bg-surface px-1.5 py-1 text-[10px]"
          aria-label="按级别过滤"
        >
          {LOGS_LEVELS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <input
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="按关键字过滤事件…"
          className="w-[200px] rounded-[6px] border border-hairline bg-surface px-2 py-1 text-[10px] outline-none focus:border-brand"
          aria-label="按关键字过滤事件"
        />
        <select
          value={range}
          onChange={(event) => setRange(event.target.value as LogsTimeRange)}
          className="rounded-[6px] border border-hairline bg-surface px-1.5 py-1 text-[10px]"
          aria-label="按时间过滤"
        >
          {LOGS_TIME_RANGES.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <span className="text-[10px] text-fg-muted">
          级别由事件类型/判定推导：fail、turn_failed 等为错误，blocked、cancelled 为警告，其余为信息（每行都显示原始 type）。
        </span>
      </div>

      {eventsError && (
        <div className="border-b border-hairline bg-amber-50 px-3 py-1.5 text-[11px] text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
          {eventsError}
        </div>
      )}

      {events.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6 text-center text-[11px] text-fg-muted">
          <p>这条 run 还没有可读的事件：events.jsonl 里没有内容，或引擎还没写第一条事件。</p>
          {eventsError && <p className="text-amber-700 dark:text-amber-300">{eventsError}</p>}
        </div>
      ) : shown.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6 text-center text-[11px] text-fg-muted" data-logs-no-match>
          <p>没有匹配的事件：当前过滤条件下 0 条（不过滤时 {events.length} 条）。</p>
          <p>放宽级别/关键字/时间试试。</p>
        </div>
      ) : (
        <ul className="min-h-0 flex-1 overflow-auto">
          {shown.map((event, index) => (
            <EventRow key={`${event.seq}-${index}`} event={event} />
          ))}
        </ul>
      )}
    </div>
  );
}
