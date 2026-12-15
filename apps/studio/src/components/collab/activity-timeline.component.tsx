/**
 * 活动执行时间线。
 *
 * 移植自 Codeg 的 activity-timeline：左侧一条 rail 线 + 每行一个状态点。
 * 这里把「渲染什么」交给 rows（ReactNode 数组），时间线只负责画 rail / 点 / 行，
 * 这样协作页可以把 AgentCapsule / DelegationRow 任意塞进来。
 */
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { type CollabStatus } from "./collab-model";

/** 状态点的配色（与时间线徽章语义一致）。 */
const DOT_STYLE: Record<CollabStatus, string> = {
  waiting: "border-border bg-card",
  running: "border-brand bg-brand-soft",
  awaiting: "border-amber-400 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45",
  passed: "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/45",
  failed: "border-red-500 bg-red-50 dark:bg-red-950/45",
  blocked: "border-amber-500 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45",
  repairing: "border-amber-500 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45",
  skipped: "border-border bg-canvas",
};

export interface TimelineStep {
  key: string;
  status: CollabStatus;
  /** 这一行的内容（AgentCapsule / DelegationRow / 任意节点） */
  content: ReactNode;
}

export function ActivityTimeline({
  steps,
  className,
}: {
  steps: TimelineStep[];
  className?: string;
}) {
  if (steps.length === 0) return null;
  return (
    <ol className={cn("relative m-0 list-none space-y-2 pl-5", className)}>
      {/* 竖向 rail：从第一个点连到最后一个点 */}
      <span
        aria-hidden="true"
        className="absolute left-[7px] top-2 bottom-3 w-px bg-border"
      />
      {steps.map((step) => (
        <li key={step.key} className="relative min-w-0">
          <span
            aria-hidden="true"
            className={cn(
              "absolute -left-5 top-3 z-10 flex size-[15px] items-center justify-center rounded-full border-2",
              DOT_STYLE[step.status] ?? DOT_STYLE.waiting,
            )}
          >
            {(step.status === "running" || step.status === "repairing") && (
              <span className="size-1.5 animate-pulse rounded-full bg-brand" />
            )}
          </span>
          <div className="min-w-0">{step.content}</div>
        </li>
      ))}
    </ol>
  );
}

export default ActivityTimeline;
