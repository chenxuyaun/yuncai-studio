/**
 * 日志页的数据层：runs 列表 + 选中 run 的事件流。
 *
 * 刻意不造新轮子：
 * - run 列表走任务页同一个 `/api/runs`（engineGet 分发：桌面 invoke `engine_runs`，
 *   预览 fetch CLI），Run 类型直接复用 `lib/harness-run-types`；
 * - 事件流走任务页同一个读取能力：桌面 `engine_events_since`（有界增量 offset，
 *   `truncated=true` 时循环拉下一批）、浏览器预览 SSE `/api/events?dir=`
 *   （服务端补发「末尾 2000 行 + 首帧控制行如实标注省略」后实时跟随）。
 *
 * 诚实约定：读不到就是「读不到」（status=down / eventsError），不编数据；
 * run 还在跑（live）就持续增量拉，结束后停表。控制行不是事件，不抬高计数。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { inTauri } from "../../lib/api";
import { HARNESS_BASE, invoke } from "../../lib/api-base";
import { engineGet, onEngineEvent } from "../../lib/engine-api.service";
import type { Run } from "../../lib/harness-run-types";
import { parseEventLines, parseLogWindow, type LogsEvent } from "./logs-events.model";

/** 界面最多保留多少行事件：超出如实标注「已省略最早的 N 行」，不静默截断。 */
const MAX_EVENT_LINES = 2000;
/** SSE 逐帧到达时按批提交，避免一行一次 setState 造成 UI 卡顿。 */
const SSE_FLUSH_MS = 120;

export type LogsStatus = "loading" | "ok" | "down";

export function useRunLogs() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [status, setStatus] = useState<LogsStatus>("loading");
  const [selected, setSelected] = useState<string>("");
  const [eventsBucket, setEventsBucket] = useState<{
    owner: string;
    events: LogsEvent[];
    raw: number;
    error: string | null;
    serverOmitted: number;
  }>({ owner: "", events: [], raw: 0, error: null, serverOmitted: 0 });

  const offsetRef = useRef(0);
  const offsetForRef = useRef("");
  const sseTimerRef = useRef<number | undefined>(undefined);

  const activeBucket =
    eventsBucket.owner === selected
      ? eventsBucket
      : { owner: selected, events: [], raw: 0, error: null, serverOmitted: 0 };
  const { events, raw: eventsRaw, error: eventsError, serverOmitted } = activeBucket;

  const load = useCallback(async () => {
    try {
      const data = (await engineGet("/api/runs?limit=60")).json() as { runs?: Run[] };
      const next = Array.isArray(data.runs) ? data.runs : [];
      setRuns(next);
      setStatus("ok");
      setSelected((current) =>
        next.some((run) => run.dir === current) ? current : (next[0]?.dir ?? ""),
      );
    } catch (cause) {
      setStatus("down");
      setRuns([]);
      // 预览里没起引擎是常态：把原因带到界面上，别只给一句「出错」
      const msg = String(cause).slice(0, 160);
      setEventsBucket((prev) => ({ ...prev, error: msg }));
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => load());
    if (inTauri) {
      let unlisten: (() => void) | undefined;
      let alive = true;
      void onEngineEvent((event) => {
        if (!alive) return;
        if (
          event.kind === "run/started" ||
          event.kind === "run/settled" ||
          event.kind === "queue/updated" ||
          event.kind === "engine/stopped"
        ) {
          void load();
        }
      }).then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      });
      return () => {
        alive = false;
        unlisten?.();
      };
    }
    // 浏览器预览没有引擎事件通道：4 秒轮询（与任务页同一策略）
    const timer = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(timer);
  }, [load]);

  const selectedRun = useMemo(() => runs.find((run) => run.dir === selected), [runs, selected]);

  // 事件流读取：桌面 engine_events_since 增量 / 预览 SSE 全量重放 + 实时跟随
  useEffect(() => {
    if (!selected) return;
    if (offsetForRef.current !== selected) {
      offsetRef.current = 0;
      offsetForRef.current = "";
    }

    if (!inTauri) {
      // 浏览器预览：CLI 的 SSE 补发「末尾 2000 行 + 控制行」后实时跟随。
      // 逐帧到达按 120ms 累积成一批再提交，避免一行一次 setState 卡顿。
      const ctrl = new AbortController();
      const pending: string[] = [];
      const source = new EventSource(`${HARNESS_BASE}/api/events?dir=${encodeURIComponent(selected)}`);
      const flush = () => {
        sseTimerRef.current = undefined;
        if (ctrl.signal.aborted || pending.length === 0) return;
        const batch = pending.splice(0, pending.length);
        const parsed = parseEventLines(batch);
        if (parsed.length === 0) return;
        setEventsBucket((prev) => {
          const base =
            prev.owner === selected
              ? prev
              : { owner: selected, events: [], raw: 0, error: null, serverOmitted: 0 };
          const combined = [...base.events, ...parsed];
          return {
            owner: selected,
            raw: base.raw + parsed.length,
            events:
              combined.length > MAX_EVENT_LINES
                ? combined.slice(combined.length - MAX_EVENT_LINES)
                : combined,
            error: null,
            serverOmitted: base.serverOmitted,
          };
        });
      };
      const append = (raw: string) => {
        if (ctrl.signal.aborted) return;
        const line = raw.trim();
        if (!line) return;
        // 控制行只记服务端省略数：不算事件、不抬高 eventsRaw、不进事件列表。
        const omitted = parseLogWindow(line);
        if (omitted !== null) {
          setEventsBucket((prev) => {
            const base =
              prev.owner === selected
                ? prev
                : { owner: selected, events: [], raw: 0, error: null, serverOmitted: 0 };
            return { ...base, serverOmitted: omitted };
          });
          return;
        }
        pending.push(line);
        if (sseTimerRef.current === undefined) {
          sseTimerRef.current = window.setTimeout(flush, SSE_FLUSH_MS);
        }
      };
      source.onmessage = (message) => append(typeof message.data === "string" ? message.data : "");
      source.onerror = () => {
        if (!ctrl.signal.aborted) {
          setEventsBucket((prev) => {
            const base =
              prev.owner === selected
                ? prev
                : { owner: selected, events: [], raw: 0, error: null, serverOmitted: 0 };
            return { ...base, error: "实时事件流断开（引擎可能没起，或这一单刚结束）" };
          });
        }
      };
      return () => {
        ctrl.abort();
        if (sseTimerRef.current !== undefined) window.clearTimeout(sseTimerRef.current);
        flush(); // 收尾前把最后一批提交，不丢行
        source.close();
      };
    }

    // 桌面版：engine_events_since 有界增量读（truncated 时循环拉到 EOF 再一次性提交）
    const ctrl = new AbortController();
    const pull = async () => {
      if (ctrl.signal.aborted || offsetForRef.current !== selected) return;
      try {
        // 一次 pull 内最多 20 批，防止异常 truncated 恒 true 造成死循环。
        let batches = 0;
        let collected: LogsEvent[] = [];
        let rawAdded = 0;
        while (!ctrl.signal.aborted && batches < 20) {
          const data = await invoke<{
            lines: string[];
            offset: number;
            truncated?: boolean;
            total_bytes?: number;
          }>("engine_events_since", {
            dir: selected,
            offset: offsetRef.current,
          });
          if (ctrl.signal.aborted) return;
          offsetRef.current = data.offset;
          offsetForRef.current = selected;
          batches += 1;
          const parsed = parseEventLines(data.lines);
          collected = collected.concat(parsed);
          rawAdded += parsed.length;
          if (!data.truncated) break;
        }
        if (collected.length > 0) {
          setEventsBucket((prev) => {
            const base =
              prev.owner === selected
                ? prev
                : { owner: selected, events: [], raw: 0, error: null, serverOmitted: 0 };
            const combined = [...base.events, ...collected];
            return {
              owner: selected,
              raw: base.raw + rawAdded,
              events:
                combined.length > MAX_EVENT_LINES
                  ? combined.slice(combined.length - MAX_EVENT_LINES)
                  : combined,
              error: null,
              serverOmitted: base.serverOmitted,
            };
          });
        }
      } catch (cause) {
        if (!ctrl.signal.aborted) {
          setEventsBucket((prev) => {
            const base =
              prev.owner === selected
                ? prev
                : { owner: selected, events: [], raw: 0, error: null, serverOmitted: 0 };
            return { ...base, error: `事件读取失败：${String(cause).slice(0, 120)}` };
          });
        }
      }
    };
    // 首次拉取要越过「offset 与选中 run 不一致就跳过」的守卫：offsetForRef 已在上一步对齐
    offsetForRef.current = selected;
    void pull();
    let unlisten: (() => void) | undefined;
    void onEngineEvent((event) => {
      const dir = event.payload?.dir;
      if (typeof dir === "string" && dir !== selected) return;
      void pull();
    }).then((fn) => {
      if (!ctrl.signal.aborted) unlisten = fn;
      else fn();
    });
    // 还在跑的单按 2 秒增量拉（与任务页同一节奏）；跑完就只剩引擎事件触发
    const timer = selectedRun?.live ? window.setInterval(() => void pull(), 2000) : undefined;
    return () => {
      ctrl.abort();
      unlisten?.();
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [selected, selectedRun?.live]);

  /** UI 上限截掉的最早期数（0 = 没截），不含服务端窗口省略数。 */
  const uiOmitted = Math.max(0, eventsRaw - events.length);
  /** 合计省略：服务端窗口省略 + UI 截断，两个来源分别暴露，不互相伪装。 */
  const omitted = serverOmitted + uiOmitted;

  return {
    runs,
    status,
    selected,
    setSelected,
    selectedRun,
    events,
    eventsRaw,
    /** 被上限截掉的最早期数（0 = 没截） */
    uiOmitted,
    /** 服务端 SSE 窗口如实标注的「已省略最早 N 行」（0 = 没省略） */
    serverOmitted,
    /** 合计省略数（serverOmitted + uiOmitted） */
    omitted,
    eventsError,
    reload: load,
  };
}

export type RunLogs = ReturnType<typeof useRunLogs>;
