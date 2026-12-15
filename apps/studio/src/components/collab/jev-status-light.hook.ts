/**
 * 从真实 `jev/decision` 事件流里汇总 Jev 决策层状态（协作页状态灯）。
 *
 * 数据源：engine_events_since（Tauri）/ GET /api/events（浏览器预览 CLI）。
 * 事件形状（state.rs::event）：{ seq, time, type: "jev/decision", data: {...} }；
 * data 带 phase / source("jev"|"fallback") / reason / elapsed_ms / decisions。
 *
 * 只统计真实读到的事件：没有事件就是「尚无决策记录」，不编造「Jev 已启用」。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { inTauri } from "../../lib/api-base";
import { engineGet } from "../../lib/engine-api.service";

export type JevDecisionSummary = {
  total: number;
  real: number;
  fallback: number;
  lastSource: "jev" | "fallback" | null;
  lastReason: string | null;
  lastElapsedMs: number | null;
  lastPhase: string | null;
  /** 最近几条（新→旧），给灯下面展开看明细 */
  recent: { seq: number; source: string; reason: string; phase: string; elapsedMs: number | null }[];
  error: string | null;
};

const EMPTY: JevDecisionSummary = {
  total: 0,
  real: 0,
  fallback: 0,
  lastSource: null,
  lastReason: null,
  lastElapsedMs: null,
  lastPhase: null,
  recent: [],
  error: null,
};

type RawEvent = { seq?: number; type?: string; data?: Record<string, unknown> };

/** 扫若干 run 目录的事件，汇成一条状态灯数据。dirs 为空 → 空态。 */
export function useJevStatusLight(dirs: string[], refreshMs = 5000) {
  const [summary, setSummary] = useState<JevDecisionSummary>(EMPTY);
  const offsets = useRef<Record<string, number>>({});

  const load = useCallback(async () => {
    if (dirs.length === 0) {
      setSummary(EMPTY);
      return;
    }
    // 浏览器预览没有 Tauri 命令；CLI 的 GET /api/events 是 SSE 长连接
    // （见 engine/harness/src/server.rs::stream_events），直接 res.json() 会一直挂住。
    // 这里如实说明「预览读不到事件」，不编造状态；桌面版走 engine_events_since 增量读。
    if (!inTauri) {
      setSummary({
        ...EMPTY,
        error: "浏览器预览不支持读取引擎事件流（CLI 的 /api/events 是 SSE）；请在桌面版查看 Jev 决策记录。",
      });
      return;
    }
    const all: RawEvent[] = [];
    let error: string | null = null;
    for (const dir of dirs.slice(0, 12)) {
      try {
        const res = await engineGet(`/api/events?dir=${encodeURIComponent(dir)}&offset=0`);
        const data = res.json() as { lines?: unknown[]; offset?: number };
        const lines = Array.isArray(data.lines) ? data.lines : [];
        offsets.current[dir] = typeof data.offset === "number" ? data.offset : lines.length;
        for (const line of lines) {
          if (typeof line !== "string") continue;
          try {
            const parsed = JSON.parse(line) as RawEvent;
            if (parsed && parsed.type === "jev/decision") all.push(parsed);
          } catch {
            /* 同上 */
          }
        }
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      }
    }
    if (all.length === 0 && error) {
      setSummary({ ...EMPTY, error });
      return;
    }
    all.sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
    const pick = (d: RawEvent | undefined, key: string): string | null => {
      const v = d?.data?.[key];
      return typeof v === "string" ? v : null;
    };
    const num = (d: RawEvent | undefined, key: string): number | null => {
      const v = d?.data?.[key];
      return typeof v === "number" ? v : null;
    };
    const sources = all.map((e) => pick(e, "source"));
    setSummary({
      total: all.length,
      real: sources.filter((s) => s === "jev").length,
      fallback: sources.filter((s) => s === "fallback").length,
      lastSource: (pick(all[0], "source") as "jev" | "fallback" | null) ?? null,
      lastReason: pick(all[0], "reason"),
      lastElapsedMs: num(all[0], "elapsed_ms"),
      lastPhase: pick(all[0], "phase"),
      recent: all.slice(0, 5).map((e) => ({
        seq: e.seq ?? 0,
        source: pick(e, "source") ?? "unknown",
        reason: pick(e, "reason") ?? "",
        phase: pick(e, "phase") ?? "",
        elapsedMs: num(e, "elapsed_ms"),
      })),
      error,
    });
  }, [dirs]);

  useEffect(() => {
    const ctrl = new AbortController();
    Promise.resolve().then(() => {
      if (!ctrl.signal.aborted) void load();
    });
    const timer = window.setInterval(() => void load(), refreshMs);
    return () => {
      ctrl.abort();
      window.clearInterval(timer);
    };
  }, [load, refreshMs]);

  return { summary, reload: load };
}
