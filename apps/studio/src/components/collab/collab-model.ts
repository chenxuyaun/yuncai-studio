/**
 * 协作工作台共用的状态模型与小工具。
 *
 * 状态取自 harness 的真实流水线节点（PipelineNodeView.status），
 * 再映射成协作页用的语义状态。映射不到的原始值由调用方如实展示。
 */
import type { PipelineNodeView } from "../../lib/harness-pipeline.service";

export type CollabStatus =
  | "waiting"
  | "running"
  | "awaiting"
  | "passed"
  | "failed"
  | "blocked"
  | "repairing"
  | "skipped";

/** 徽章上的中文状态词。 */
export const STATUS_LABEL: Record<CollabStatus, string> = {
  waiting: "等待",
  running: "运行中",
  awaiting: "待批准",
  passed: "通过",
  failed: "失败",
  blocked: "阻塞",
  repairing: "修复中",
  skipped: "跳过",
};

/** 委派行尾部「done · 1m34s」里的那个状态词（对齐 Codeg 的 DelegationStatusWord）。 */
export const STATUS_WORD: Record<CollabStatus, string> = {
  waiting: "queued",
  running: "running",
  awaiting: "awaiting approval",
  passed: "done",
  failed: "failed",
  blocked: "blocked",
  repairing: "repairing",
  skipped: "skipped",
};

/** PipelineNodeView.status（string）→ CollabStatus；未知状态按「等待」兜底。 */
export function nodeStatusToCollab(status: string): CollabStatus {
  switch (status) {
    case "pending":
      return "waiting";
    case "running":
      return "running";
    case "passed":
      return "passed";
    case "failed":
      return "failed";
    case "blocked":
      return "blocked";
    case "repairing":
      return "repairing";
    case "skipped":
      return "skipped";
    case "awaiting":
      return "awaiting";
    default:
      return "waiting";
  }
}

/** 秒 → 「12s / 3m05s / 1h02m」 */
export function formatElapsed(seconds?: number | null): string | null {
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

/** 取一段文本的首行做胶囊标题。 */
export function firstLine(text?: string | null): string {
  const line = (text ?? "")
    .split("\n")
    .map((part) => part.trim())
    .find(Boolean);
  return line ?? "";
}

/** id 角标：取前 n 位（去掉非字母数字）。 */
export function shortId(id: string, n = 8): string {
  const clean = id.replace(/[^a-zA-Z0-9-]/g, "");
  return (clean || id).slice(0, n);
}

/** 一条流水线整体是什么状态（给「主导智能体」胶囊用）。 */
export function pipelineStatus(nodes: PipelineNodeView[]): CollabStatus {
  if (nodes.length === 0) return "waiting";
  if (nodes.some((n) => n.status === "failed")) return "failed";
  if (nodes.some((n) => n.status === "running" || n.status === "repairing")) return "running";
  if (nodes.some((n) => n.status === "blocked")) return "blocked";
  if (nodes.some((n) => n.status === "awaiting")) return "awaiting";
  if (nodes.every((n) => n.status === "passed")) return "passed";
  return "waiting";
}

/** 聚合耗时：各节点已跑秒数之和。 */
export function totalElapsed(nodes: PipelineNodeView[]): number | null {
  const values = nodes
    .map((n) => n.elapsedSeconds)
    .filter((value): value is number => typeof value === "number");
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}
