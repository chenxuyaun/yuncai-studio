/**
 * Creation ADE 结构化执行轨迹（借鉴 Zed ACP / T3 Code / Paseo Event Stream）。
 * 记录每次查证、撰稿、去 AI 味、拆镜、配音与合成的真实槽位、耗时与降级原因。
 */
import type { ProviderSlotId } from "./contracts";

export type TraceStatus = "ok" | "fallback" | "error";

export interface CreationTraceEvent {
  id: string;
  timestamp: number;
  phase: string;
  slot: ProviderSlotId | "system";
  providerId: string;
  status: TraceStatus;
  durationMs: number;
  summary: string;
  detail?: string;
}

export interface TraceSummary {
  totalEvents: number;
  okCount: number;
  fallbackCount: number;
  errorCount: number;
  totalDurationMs: number;
}

export function createTraceEvent(input: {
  phase: string;
  slot: ProviderSlotId | "system";
  providerId: string;
  status: TraceStatus;
  durationMs: number;
  summary: string;
  detail?: string;
  now?: number;
}): CreationTraceEvent {
  const now = input.now ?? Date.now();
  return {
    id: `tr-${now}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    phase: input.phase,
    slot: input.slot,
    providerId: input.providerId,
    status: input.status,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    summary: input.summary,
    detail: input.detail,
  };
}

export function appendTraceEvent(
  existing: CreationTraceEvent[] | undefined,
  event: CreationTraceEvent,
  maxEvents = 40,
): CreationTraceEvent[] {
  const list = Array.isArray(existing) ? existing : [];
  return [event, ...list].slice(0, Math.max(1, maxEvents));
}

export function summarizeTraceEvents(events: CreationTraceEvent[] | undefined): TraceSummary {
  const list = Array.isArray(events) ? events : [];
  let okCount = 0;
  let fallbackCount = 0;
  let errorCount = 0;
  let totalDurationMs = 0;
  for (const ev of list) {
    totalDurationMs += Math.max(0, ev.durationMs || 0);
    if (ev.status === "ok") okCount += 1;
    else if (ev.status === "fallback") fallbackCount += 1;
    else errorCount += 1;
  }
  return {
    totalEvents: list.length,
    okCount,
    fallbackCount,
    errorCount,
    totalDurationMs,
  };
}
