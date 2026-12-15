/**
 * 任务列表数据层：读引擎的 run 列表、搜索防抖、状态筛选、评分概览、选中详情。
 *
 * 关键约定：
 * - 搜索交给引擎（q 参数），输入防抖 300ms；
 * - scorecard 单独请求，失败不挡列表；
 * - 刷新后如果当前选中的 run 还在列表里就保持选中，否则退回第一条；
 * - 桌面版靠引擎事件（run/started、run/settled、queue/updated）驱动刷新，
 *   不再固定每 4 秒全量扫描；浏览器预览没有事件通道，保留轮询。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { inTauri } from "../lib/api";
import { engineGet, onEngineEvent } from "../lib/engine-api.service";
import { deleteQueued } from "../lib/harness-api.service";
import type { Detail } from "../lib/harness-format.service";
import { isProblemRun, type QueueItem, type Run, type Scorecard } from "../lib/harness-run-types";

export type RunsFilter = "all" | "live" | "done" | "problem";

export type HarnessRuns = ReturnType<typeof useHarnessRuns>;

export function useHarnessRuns() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [status, setStatus] = useState<"loading" | "ok" | "down">("loading");
  const [selected, setSelected] = useState<string>("");
  const [fetchedDetail, setFetchedDetail] = useState<{ dir: string; data: Detail } | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [runFilter, setRunFilter] = useState<RunsFilter>("all");
  const [runQuery, setRunQuery] = useState("");
  const [runLabel, setRunLabel] = useState<string | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [totalRuns, setTotalRuns] = useState<number | null>(null);
  const [scorecard, setScorecard] = useState<Scorecard | null>(null);
  // 下单后要优先选中的 run（harness 刚把它排上，列表里可能还没出现）
  const preferRef = useRef<string | null>(null);

  // 搜索防抖：输入停下之后才把 q 交给 /api/runs
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(runQuery.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [runQuery]);

  const load = useCallback(async () => {
    const query = debouncedQuery.trim();
    try {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      if (runLabel) params.set("label", runLabel);
      const search = params.toString();
      const data = (await engineGet(`/api/runs${search ? `?${search}` : ""}`)).json() as {
        runs?: Run[];
        queue?: unknown[];
        total?: number;
      };
      const nextRuns: Run[] = data.runs ?? [];
      setRuns(nextRuns);
      setQueue(Array.isArray(data.queue) ? (data.queue as QueueItem[]) : []);
      // 引擎不认 q、也不返回 total 时 total 为 null，页面会如实说明
      setTotalRuns(typeof data.total === "number" ? data.total : null);
      setStatus("ok");

      const scoreParams = new URLSearchParams();
      if (runLabel) scoreParams.set("label", runLabel);
      const scoreQuery = scoreParams.toString();
      engineGet(`/api/scorecard${scoreQuery ? `?${scoreQuery}` : ""}`)
        .then((res) => (res.ok ? (res.json() as Scorecard) : null))
        .then((value) => {
          if (value && typeof value.total === "number") setScorecard(value as Scorecard);
        })
        .catch(() => {});

      setSelected((current) => {
        const prefer = preferRef.current;
        if (prefer && nextRuns.some((run) => run.dir === prefer)) {
          preferRef.current = null;
          return prefer;
        }
        if (nextRuns.some((run) => run.dir === current)) return current;
        return nextRuns[0]?.dir ?? "";
      });
    } catch {
      setStatus("down");
    }
  }, [debouncedQuery, runLabel]);

  useEffect(() => {
    const initTimer = window.setTimeout(() => void load(), 0);
    // 桌面版：靠引擎事件刷新（run/started、run/settled、queue/updated、engine/stopped）。
    // 浏览器预览：没有事件通道，保留 4 秒轮询。
    if (inTauri) {
      const ctrl = new AbortController();
      let unlisten: (() => void) | undefined;
      void onEngineEvent((event) => {
        if (ctrl.signal.aborted) return;
        if (
          event.kind === "run/started" ||
          event.kind === "run/settled" ||
          event.kind === "queue/updated" ||
          event.kind === "engine/stopped"
        ) {
          void load();
        }
      }).then((fn) => {
        if (!ctrl.signal.aborted) unlisten = fn;
        else fn();
      });
      return () => {
        window.clearTimeout(initTimer);
        ctrl.abort();
        unlisten?.();
      };
    }
    const timer = setInterval(() => void load(), 4000);
    return () => {
      window.clearTimeout(initTimer);
      clearInterval(timer);
    };
  }, [load]);

  /** 选中 run 的详情：换选中或列表刷新后重取。 */
  useEffect(() => {
    if (!selected) return;
    const ctrl = new AbortController();
    engineGet(`/api/run?dir=${encodeURIComponent(selected)}`)
      .then((res) => res.json() as Detail)
      .then((data) => {
        if (!ctrl.signal.aborted) setFetchedDetail({ dir: selected, data });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFetchedDetail({ dir: selected, data: { error: "读取失败" } });
      });
    return () => {
      ctrl.abort();
    };
  }, [selected, runs]);

  const detail = selected && fetchedDetail?.dir === selected ? fetchedDetail.data : null;
  const preferRun = useCallback((dir: string) => {
    preferRef.current = dir;
  }, []);

  /** 从排队里移除一单（不打断正在跑的那一单）。 */
  const removeQueued = async (index: number) => {
    const result = await deleteQueued(index);
    if (!result.ok) {
      setQueueError(result.error);
      return;
    }
    setQueueError(null);
    await load();
  };

  const selectedRun = runs.find((run) => run.dir === selected) ?? null;
  const selectedLive = Boolean(selectedRun?.live);
  const runsLive = runs.filter((run) => run.live).length;
  const runsDone = runs.filter((run) => run.outcome === "complete").length;
  const runsProblem = runs.filter(isProblemRun).length;
  const shownRuns = runs.filter((run) => {
    if (runFilter === "live") return Boolean(run.live);
    if (runFilter === "done") return run.outcome === "complete";
    if (runFilter === "problem") return isProblemRun(run);
    return true;
  });

  return {
    debouncedQuery,
    detail,
    load,
    preferRun,
    queue,
    queueError,
    removeQueued,
    runFilter,
    runLabel,
    runQuery,
    runs,
    runsDone,
    runsLive,
    runsProblem,
    scorecard,
    selected,
    selectedLive,
    selectedRun,
    setRunFilter,
    setRunLabel,
    setRunQuery,
    setSelected,
    shownRuns,
    status,
    totalRuns,
  };
}
