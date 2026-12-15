/**
 * 运行日志的数据模型：事件行的解析、级别推导、过滤 —— 全部纯函数，无 React / 无引擎依赖。
 *
 * 独立成纯模块是因为回归要在 node 里直接锁这套规则（node 24 可直接 import TS），
 * 页面只负责渲染；级别规则改了，回归立刻红。
 *
 * 数据来源只有一个：harness run 目录里的真实 `events.jsonl`
 * （每行 `{"seq":N,"time":"ISO","type":"...","data":{...}}`，桌面版经
 * `engine_events_since`、浏览器预览经 CLI 的 SSE `/api/events?dir=`，都是原样字节）。
 * 这里不发明任何事件。
 */

/** 级别由事件类型 / 判定字段**推导**，每行都会显示原始 type，规则可核对。 */
export type LogsEventLevel = "error" | "warn" | "info";

/** 单条事件（原始行保底，展示与过滤都基于解析结果）。 */
export interface LogsEvent {
  seq: number;
  /** ISO 字符串（harness 原样；有的带 Z 有的不带，解析时按 JS 语义处理） */
  time: string;
  type: string;
  data: Record<string, unknown> | null;
  /** 原始行（关键字过滤与展开详情都用它，不丢真） */
  raw: string;
  level: LogsEventLevel;
}

/** 一看就出错的类型：回合失败、子任务失败、工具违规、预算打满、被 halt、崩溃对账。 */
const ERROR_TYPES = new Set([
  "round/turn_failed",
  "run/child_failed",
  "tool/policy_violation",
  "budget/tokens_exceeded",
  "run/halted",
  "run/crash_tail_reconciled",
]);

/** 值得留意但不算错：这一单被主动取消。 */
const WARN_TYPES = new Set(["run/cancelled"]);

function asText(data: Record<string, unknown> | null, key: string): string {
  const value = data?.[key];
  return typeof value === "string" ? value : "";
}

/** 级别推导：类型表 → data.verdict（fail/error=错误，blocked=警告）→ data.outcome。 */
export function eventLevel(type: string, data: Record<string, unknown> | null): LogsEventLevel {
  if (ERROR_TYPES.has(type)) return "error";
  if (WARN_TYPES.has(type)) return "warn";
  const verdict = asText(data, "verdict");
  if (verdict === "fail" || verdict === "error") return "error";
  if (verdict === "blocked") return "warn";
  const outcome = asText(data, "outcome");
  if (outcome === "failed" || outcome === "error" || outcome === "crash") return "error";
  if (outcome === "cancelled" || outcome === "halted") return "warn";
  return "info";
}

/** F5：SSE 初次重放时服务端发的「日志窗口」控制行（不是一条真实事件）。 */
export const LOG_WINDOW_TYPE = "harness/log-window";

/**
 * 解析 SSE 控制行，返回服务端如实标注的「已省略最早 N 行」；不是控制行返回 null。
 *
 * 后端形状固定为
 * `{"seq":0,"time":"","type":"harness/log-window","data":{"omitted":N}}`。
 * 用 `type` 而不是 `kind`：parseEventLine 要求 record.type 非空，控制行必须能被
 * 识别、但不能混进事件列表，也不能抬高 eventsRaw（否则「共 N 条事件」会虚高）。
 */
export function parseLogWindow(raw: string): number | null {
  const line = raw.trim();
  if (!line) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (record.type !== LOG_WINDOW_TYPE) return null;
  const data = record.data;
  if (typeof data !== "object" || data === null) return null;
  const omitted = (data as Record<string, unknown>).omitted;
  return typeof omitted === "number" && Number.isFinite(omitted) && omitted >= 0
    ? Math.floor(omitted)
    : null;
}

/** 解析一行 events.jsonl；解析不了（空行/截断行/控制行）返回 null，调用方如实丢弃。 */
export function parseEventLine(raw: string): LogsEvent | null {
  const line = raw.trim();
  if (!line) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type : "";
  if (!type || type === LOG_WINDOW_TYPE) return null;
  const data =
    typeof record.data === "object" && record.data !== null
      ? (record.data as Record<string, unknown>)
      : null;
  return {
    seq: typeof record.seq === "number" ? record.seq : -1,
    time: typeof record.time === "string" ? record.time : "",
    type,
    data,
    raw: line,
    level: eventLevel(type, data),
  };
}

/** 解析一批原始行（SSE / engine_events_since 的 lines 都是原始字符串）。 */
export function parseEventLines(lines: string[]): LogsEvent[] {
  return lines
    .map(parseEventLine)
    .filter((event): event is LogsEvent => event !== null);
}

/** 时间过滤档位。 */
export type LogsTimeRange = "all" | "10m" | "1h" | "today";

export const LOGS_TIME_RANGES: { id: LogsTimeRange; label: string }[] = [
  { id: "all", label: "全部时间" },
  { id: "10m", label: "最近 10 分钟" },
  { id: "1h", label: "最近 1 小时" },
  { id: "today", label: "今天" },
];

export type LogsLevelFilter = LogsEventLevel | "all";

export const LOGS_LEVELS: { id: LogsLevelFilter; label: string }[] = [
  { id: "all", label: "全部级别" },
  { id: "error", label: "错误" },
  { id: "warn", label: "警告" },
  { id: "info", label: "信息" },
];

/** 事件时间 → Date；解析不了返回 null（时间过滤会如实排除它，全部时间档仍显示）。 */
export function eventDate(event: LogsEvent): Date | null {
  if (!event.time) return null;
  const parsed = new Date(event.time);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function inRange(event: LogsEvent, range: LogsTimeRange, now: Date): boolean {
  const date = eventDate(event);
  if (!date) return false;
  switch (range) {
    case "10m":
      return now.getTime() - date.getTime() <= 10 * 60 * 1000;
    case "1h":
      return now.getTime() - date.getTime() <= 60 * 60 * 1000;
    case "today": {
      const a = now;
      const b = date;
      return (
        a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() &&
        a.getDate() === b.getDate()
      );
    }
    default:
      return true;
  }
}

/**
 * 过滤（纯函数）：级别 + 关键字（对原始行做不区分大小写的包含匹配）+ 时间档。
 * `now` 由调用方传入，回归里可以冻结时钟。
 */
export function filterEvents(
  events: LogsEvent[],
  options: { level: LogsLevelFilter; keyword: string; range: LogsTimeRange; now?: Date },
): LogsEvent[] {
  const now = options.now ?? new Date();
  const keyword = options.keyword.trim().toLowerCase();
  return events.filter((event) => {
    if (options.level !== "all" && event.level !== options.level) return false;
    if (keyword && !event.raw.toLowerCase().includes(keyword)) return false;
    if (options.range !== "all" && !inRange(event, options.range, now)) return false;
    return true;
  });
}

/** 事件行右侧的一句话摘要：优先 verdict / outcome / round，否则截断的 data JSON。 */
export function eventSummary(event: LogsEvent, max = 120): string {
  const data = event.data;
  if (data) {
    const named = ["outcome", "verdict", "round", "seconds", "summary", "at"].filter((key) => key in data);
    if (named.length > 0) {
      const text = named.map((key) => `${key}=${String(data[key])}`).join(" ");
      return text.length > max ? `${text.slice(0, max)}…` : text;
    }
  }
  const json = JSON.stringify(data) ?? "";
  return json.length > max ? `${json.slice(0, max)}…` : json || "—";
}
