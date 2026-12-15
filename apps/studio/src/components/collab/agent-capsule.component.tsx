/**
 * Agent 胶囊。
 *
 * 移植自 Codeg 的 collab-agent-card + agent-capsule：
 *   - 标题取任务首行（firstLine(task)），running 时标题 shimmer；
 *   - 胶囊里有 id 角标（短 id）、耗时、状态徽章；
 *   - 右侧后缀 done → ✓ / error → ⚠；
 *   - 可展开看「任务全文」与「结果 / verdict 首行预览」；
 *   - 出错时默认展开（isError 自动 open）。
 *
 * 不依赖 radix Collapsible，用本地 useState + 原生 button 实现，
 * 只吃 lucide-react / cn 这类已有依赖。
 */
import { useState, type ReactNode } from "react";
import {
  Bot,
  Check,
  ChevronRight,
  Clock3,
  TriangleAlert,
} from "lucide-react";

import { cn } from "../../lib/utils";
import {
  firstLine,
  formatElapsed,
  shortId,
  type CollabStatus,
} from "./collab-model";
import { StatusBadge } from "./status-badge.component";

export interface AgentCapsuleProps {
  /** 智能体名（如 planner / Codex / 主导智能体） */
  name: string;
  /** 任务文本；标题取其首行，展开后显示全文 */
  task?: string | null;
  /** 语义状态 */
  status: CollabStatus;
  /** 稳定 id（节点 id / 线程 id），显示成短角标 */
  agentId?: string | null;
  /** 已跑秒数 */
  elapsedSeconds?: number | null;
  /** 状态徽章覆盖文案（展示 harness 原始 status 时） */
  statusLabel?: string;
  /** 结果 / verdict 文本；展开后显示首行预览 */
  result?: string | null;
  /** 头像图标（默认 Bot）；传 ReactNode 可自定义 */
  icon?: ReactNode;
  /** 胶囊右侧的额外动作（如「查看会话」按钮） */
  action?: ReactNode;
  /** 出错时自动展开，默认 true */
  autoOpenOnError?: boolean;
  className?: string;
}

export function AgentCapsule({
  name,
  task,
  status,
  agentId,
  elapsedSeconds,
  statusLabel,
  result,
  icon,
  action,
  autoOpenOnError = true,
  className,
}: AgentCapsuleProps) {
  const isRunning = status === "running" || status === "repairing";
  const isError = status === "failed" || status === "blocked";
  const isDone = status === "passed";
  const title = firstLine(task) || name;
  const elapsed = formatElapsed(elapsedSeconds);
  const resultLine = firstLine(result);
  const hasBody = Boolean(task?.trim() || resultLine);

  const [open, setOpen] = useState(() => autoOpenOnError && isError);
  // 只在「变为错误」时自动展开、「运行中 → 完成」时收起，别的项目状态变化
  // 不打断用户手动展开的胶囊（对齐 Codeg 的 tracked-previous-state 写法）。
  const [prevStatus, setPrevStatus] = useState(status);
  if (prevStatus !== status) {
    const wasRunning = prevStatus === "running" || prevStatus === "repairing";
    setPrevStatus(status);
    if (isError && autoOpenOnError) setOpen(true);
    else if (wasRunning && !isError && !isRunning) setOpen(false);
  }

  return (
    <div className={cn("min-w-0", className)}>
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          onClick={() => hasBody && setOpen((value) => !value)}
          aria-expanded={hasBody ? open : undefined}
          className={cn(
            "group inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
            "border-border bg-primary/10 text-foreground",
            hasBody && "hover:bg-primary/15",
            isError && "border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300",
          )}
        >
          {hasBody ? (
            <ChevronRight
              size={12}
              aria-hidden="true"
              className={cn(
                "shrink-0 opacity-60 transition-transform",
                open && "rotate-90",
              )}
            />
          ) : (
            <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
              {icon ?? <Bot size={13} strokeWidth={1.8} />}
            </span>
          )}
          <span className="min-w-0 truncate">
            {isRunning ? <span className="collab-shimmer">{title}</span> : title}
          </span>
          {agentId ? (
            <span className="shrink-0 font-mono text-[10px] font-normal text-muted-foreground/70">
              #{shortId(agentId)}
            </span>
          ) : null}
          {elapsed ? (
            <span className="flex shrink-0 items-center gap-0.5 text-[10px] font-normal text-muted-foreground/70">
              <Clock3 size={10} aria-hidden="true" />
              {elapsed}
            </span>
          ) : null}
          {isDone ? (
            <Check size={13} className="shrink-0 text-emerald-600" aria-label="完成" />
          ) : isError ? (
            <TriangleAlert size={13} className="shrink-0 text-red-600" aria-label="失败" />
          ) : null}
          <StatusBadge status={status} label={statusLabel} compact />
        </button>
        {action}
      </div>

      {hasBody && open ? (
        <div className="mt-2 overflow-hidden rounded-lg border border-border bg-card">
          <div className="max-h-64 space-y-2.5 overflow-y-auto px-3.5 py-2.5 text-xs text-muted-foreground">
            {task?.trim() ? (
              <section className="space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-foreground/70">
                  任务（自成一体的委派请求）
                </div>
                <p className="whitespace-pre-wrap break-words leading-relaxed text-foreground">
                  {task.trim()}
                </p>
              </section>
            ) : null}
            {resultLine ? (
              <section className="space-y-1 border-t border-border pt-2.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-foreground/70">
                  结果首行预览
                </div>
                <p className="break-words font-mono text-[11px] leading-relaxed text-foreground/80">
                  {resultLine}
                </p>
              </section>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default AgentCapsule;
