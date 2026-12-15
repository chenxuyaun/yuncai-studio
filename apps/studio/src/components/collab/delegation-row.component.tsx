/**
 * 委派行。
 *
 * 移植自 Codeg 的 delegation-rows：`Codex  #14be49e7  <任务>  done · 1m34s`
 * —— 标题行放目标智能体名、短 id、任务、状态词、耗时；下面放结果首行预览；
 * 右侧一个「查看会话 ↗」按钮（有 dir 时才出现，通过 props 回调出去）。
 */
import { ArrowUpRight, MessageSquareText } from "lucide-react";

import { cn } from "../../lib/utils";
import {
  firstLine,
  formatElapsed,
  shortId,
  STATUS_WORD,
  type CollabStatus,
} from "./collab-model";
import { StatusBadge } from "./status-badge.component";

export interface DelegationRowProps {
  /** 目标子智能体名 */
  agentName: string;
  /** 稳定 id（显示成短角标） */
  agentId?: string | null;
  /** 委派出去的任务文本（标题行取首行） */
  task?: string | null;
  status: CollabStatus;
  /** 覆盖状态词（展示 harness 原始 status 时用） */
  statusLabel?: string;
  elapsedSeconds?: number | null;
  /** 结果文本（取首行做预览） */
  result?: string | null;
  /** 有会话可打开时传入；渲染「查看会话」按钮 */
  onOpenSession?: () => void;
  /** 按钮文案覆盖 */
  sessionLabel?: string;
  className?: string;
}

export function DelegationRow({
  agentName,
  agentId,
  task,
  status,
  statusLabel,
  elapsedSeconds,
  result,
  onOpenSession,
  sessionLabel = "查看会话",
  className,
}: DelegationRowProps) {
  const taskLine = firstLine(task) || "（无任务文本）";
  const resultLine = firstLine(result);
  const elapsed = formatElapsed(elapsedSeconds);
  const word = statusLabel ?? STATUS_WORD[status];

  return (
    <div className={cn("min-w-0 rounded-lg border border-border bg-card px-3 py-2", className)}>
      {/* 标题行：谁 + id + 任务 + 状态词 + 耗时 */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-foreground">
          <MessageSquareText size={12} className="text-muted-foreground" aria-hidden="true" />
          {agentName}
        </span>
        {agentId ? (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground" title={agentId}>
            #{shortId(agentId)}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground" title={taskLine}>
          {taskLine}
        </span>
        <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
          {word}
          {elapsed ? <span className="text-muted-foreground/70"> · {elapsed}</span> : null}
        </span>
        <StatusBadge status={status} label={statusLabel} compact />
      </div>

      {/* 结果首行预览 + 查看会话 */}
      {(resultLine || onOpenSession) && (
        <div className="mt-1.5 flex items-start gap-2 border-t border-border/60 pt-1.5">
          {resultLine ? (
            <p className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground/75" title={resultLine}>
              {resultLine}
            </p>
          ) : (
            <span className="min-w-0 flex-1 text-[11px] italic text-muted-foreground/70">
              尚无结果
            </span>
          )}
          {onOpenSession ? (
            <button
              type="button"
              onClick={onOpenSession}
              className="flex shrink-0 items-center gap-0.5 rounded-[6px] border border-border px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-brand hover:text-brand"
            >
              {sessionLabel}
              <ArrowUpRight size={11} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default DelegationRow;
