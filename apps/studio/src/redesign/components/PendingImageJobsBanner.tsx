import { useState } from "react";
import { ArrowUpRight, CheckCircle2, ChevronDown, ChevronUp, LoaderCircle, RefreshCw, ShieldCheck } from "lucide-react";
import type { DialoguePendingImageJob, DialoguePendingImageJobsResponse } from "../../saios/saios-api";
import { hasActivePendingImageJobs, pendingImageJobKindLabel } from "../pending-image-jobs";

interface Props {
  data: DialoguePendingImageJobsResponse;
  refreshing?: boolean;
  onRefresh: () => void;
  onPrefillApply: () => void;
  onOpenWorkspace: (job: DialoguePendingImageJob) => void;
}

export function PendingImageJobsBanner({
  data,
  refreshing = false,
  onRefresh,
  onPrefillApply,
  onOpenWorkspace,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const active = hasActivePendingImageJobs(data);
  const pendingCount = Math.max(0, data.returned - data.readyCount - data.failedCount);

  return (
    <section
      aria-label="待回填生图任务状态"
      className="rounded-2xl border border-line bg-paper/85 px-4 py-3 text-ink shadow-[0_6px_22px_rgba(74,53,26,0.06)] backdrop-blur"
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
          {active ? (
            <LoaderCircle className="h-3.5 w-3.5 animate-spin text-indigo-ink" aria-hidden="true" />
          ) : data.readyCount > 0 ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-jade" aria-hidden="true" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5 text-ink-2" aria-hidden="true" />
          )}
          待回填生图任务（{data.total}）
        </span>

        <span className="mono text-[11px] text-ink-2">
          可回填 {data.readyCount} · 进行中 {pendingCount} · 失败 {data.failedCount}
          {data.truncated ? ` · 仅展示前 ${data.returned} 条` : ""}
        </span>

        {data.writeRequiresApproval && (
          <span className="rounded-full border border-line bg-paper-2/70 px-2 py-0.5 text-[10.5px] text-ink-2">
            写回作品需先确认审批
          </span>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {data.readyCount > 0 && (
            <button
              type="button"
              onClick={onPrefillApply}
              className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-3 py-1 text-[11.5px] text-paper transition hover:bg-indigo-ink/90"
            >
              填入回填指令（需审批）
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1 rounded-full border border-line bg-paper/75 px-2.5 py-1 text-[11.5px] text-ink-2 transition hover:border-ink-3 hover:text-ink disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            刷新
          </button>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
            className="inline-flex items-center gap-1 rounded-full border border-line bg-paper/75 px-2.5 py-1 text-[11.5px] text-ink-2 transition hover:border-ink-3 hover:text-ink"
          >
            {expanded ? "收起明细" : "查看明细"}
            {expanded ? <ChevronUp className="h-3 w-3" aria-hidden="true" /> : <ChevronDown className="h-3 w-3" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {expanded && (
        <ul className="mt-2.5 max-h-44 space-y-1.5 overflow-y-auto border-t border-line/80 pt-2.5">
          {data.jobs.map((job) => (
            <li
              key={job.jobId}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/75 bg-paper-2/45 px-3 py-2 text-[12px]"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">{pendingImageJobKindLabel(job.kind)}</span>
                  {job.targetId && <span className="mono text-[10.5px] text-ink-3">{job.targetId}</span>}
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10.5px] ${
                      job.readyToApply
                        ? "bg-jade/15 text-jade"
                        : job.status === "失败" || job.status === "已取消"
                          ? "bg-cinnabar/10 text-cinnabar"
                          : "bg-indigo-ink/10 text-indigo-ink"
                    }`}
                  >
                    {job.readyToApply ? "结果就绪 · 可回填" : job.status}
                  </span>
                </div>
                {job.message && <p className="mt-0.5 truncate text-[11px] text-ink-3">{job.message}</p>}
              </div>

              <button
                type="button"
                onClick={() => onOpenWorkspace(job)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] text-indigo-ink transition hover:border-indigo-ink/40 hover:bg-indigo-ink/5"
              >
                去工作室查看
                <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
