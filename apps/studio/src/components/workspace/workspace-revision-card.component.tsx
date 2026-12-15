/**
 * 工作区的单个版本卡（R2）：意图摘要 + 任务网格 + 常驻主操作。
 *
 * 方案 §4：生成中的占位卡直接占据未来结果位置，显示排队/运行/异常；
 * 完成后就地替换；「继续修改」「对比」「导出」常驻；
 * 失败/恢复三操作区分（重新生成才新下单）。
 */
import { ArrowLeftRight, Download, Loader2, Pencil, RefreshCw, RadioTower } from "lucide-react";

import { assetUrl, inTauri } from "../../lib/api";
import { imgFallback } from "../../lib/img-fallback";
import { isTerminalStatus, type WorkspaceRevision } from "../../lib/workspace/revision.model";

export type JobKey = { revisionId: string; jobId: string };

function jobKeyOf(revisionId: string, jobId: string): string {
  return `${revisionId}:${jobId}`;
}

function ActionButton({
  onClick,
  label,
  title,
  icon,
  disabled,
}: {
  onClick: () => void;
  label: string;
  title: string;
  icon: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className="flex h-[36px] items-center gap-1.5 rounded-[6px] border border-hairline px-2.5 text-[12px] text-fg transition-colors hover:border-brand hover:text-brand disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
    >
      {icon}
      {label}
    </button>
  );
}

export function WorkspaceRevisionCard({
  revision,
  selectedJob,
  compareKeys,
  cancelRunning,
  onSelectJob,
  onToggleCompare,
  onContinueEdit,
  onExport,
  onRetry,
  onResumeTracking,
  onCancel,
}: {
  revision: WorkspaceRevision;
  /** 单图视图当前选中的 job（高亮边框；选中只改查看对象，不改提交引用） */
  selectedJob: string | null;
  /** 进入对比视图的 job key 列表 */
  compareKeys: string[];
  cancelRunning: boolean;
  onSelectJob: (key: JobKey) => void;
  onToggleCompare: (key: JobKey) => void;
  onContinueEdit: (path: string, revisionId: string) => void;
  onExport: (path: string) => void;
  onRetry: (revisionId: string) => void;
  onResumeTracking: (revisionId: string) => void;
  onCancel: (revisionId: string, jobId: string) => void;
}) {
  const { intent } = revision;
  const completed = revision.jobs.filter((job) => job.status === "完成" && job.path);
  // 「继续修改/导出」作用于**当前正在看的那张**（单图选中），没有选中才落到第一张；
  // 选中只改查看对象，不改提交引用 —— 与方案 §4 一致。
  const chosen =
    completed.find((job) => jobKeyOf(revision.id, job.jobId) === selectedJob) ?? completed[0];
  const time = new Date(revision.ts);
  const pad = (value: number) => String(value).padStart(2, "0");
  const timeLabel = `${pad(time.getHours())}:${pad(time.getMinutes())}`;

  return (
    <article
      className="rounded-[8px] border border-hairline bg-surface p-3"
      data-revision={revision.id}
    >
      {/* 头部：模式 + 提示词摘要 + 修改链 + 时间 */}
      <div className="flex flex-wrap items-baseline gap-2">
        <span
          className={`creative-record-mode rounded-full px-2 py-0.5 text-[11px] ${
            intent.mode === "edit" ? "is-edit" : "is-generate"
          }`}
        >
          {intent.mode === "edit" ? "修改" : "生成"}
        </span>
        {revision.parentRevisionId && (
          <span className="text-[11px] text-fg-muted" title={`改自版本 ${revision.parentRevisionId}`}>
            ↳ 改自指定版本
          </span>
        )}
        <span className="text-[11px] text-fg-muted">{timeLabel}</span>
        <p className="min-w-0 flex-1 truncate text-[12px] text-fg" title={intent.prompt}>
          {intent.prompt}
        </p>
        {intent.refs.length > 0 && (
          <span className="shrink-0 text-[11px] text-fg-muted">
            引用 {intent.refs.length} 张
          </span>
        )}
      </div>

      {/* 提交失败（没拿到 job）：错误 + 只能重新生成 */}
      {revision.error && (
        <div className="mt-2 rounded-[6px] border border-hairline bg-canvas px-2.5 py-2 text-[12px] text-fg-muted">
          <p className="break-all">{revision.error}</p>
          <div className="mt-1.5">
            <ActionButton
              onClick={() => onRetry(revision.id)}
              label="重新生成"
              title="用相同描述、参数和参考图再下一单（会重新计费，先确认）"
              icon={<RefreshCw size={13} strokeWidth={2} />}
            />
          </div>
        </div>
      )}

      {/* 任务网格：占位卡直接占据未来结果位置（排队/运行/异常如实显示） */}
      {revision.jobs.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {revision.jobs.map((job) => {
            const key = jobKeyOf(revision.id, job.jobId);
            const terminal = isTerminalStatus(job.status);
            const isCompare = compareKeys.includes(key);
            if (job.status === "完成" && job.path) {
              return (
                <div key={job.jobId} className="relative">
                  <button
                    type="button"
                    onClick={() => onSelectJob({ revisionId: revision.id, jobId: job.jobId })}
                    className={`block max-h-[260px] max-w-full overflow-hidden rounded-[6px] border focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand ${
                      selectedJob === key ? "border-brand" : "border-hairline"
                    }`}
                    title="点击查看大图（不改当前引用）"
                    aria-label={`查看结果 ${job.jobId}`}
                  >
                    {inTauri ? (
                      <img
                        src={assetUrl(job.path)}
                        onError={imgFallback}
                        alt={`生成结果（${intent.prompt.slice(0, 20)}…）`}
                        className="max-h-[260px] w-auto object-contain"
                      />
                    ) : (
                      <span className="flex h-[120px] w-[180px] items-center justify-center text-[11px] text-fg-muted">
                        桌面版可见大图
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleCompare({ revisionId: revision.id, jobId: job.jobId })}
                    aria-pressed={isCompare}
                    title={isCompare ? "移出对比" : "加入对比（2–4 张）"}
                    aria-label={isCompare ? "移出对比" : "加入对比"}
                    className={`absolute right-1.5 top-1.5 rounded-[4px] border px-1.5 py-0.5 text-[10px] ${
                      isCompare
                        ? "border-brand bg-brand text-white"
                        : "border-hairline bg-surface/90 text-fg-muted hover:text-fg"
                    }`}
                  >
                    <ArrowLeftRight size={11} strokeWidth={2} />
                  </button>
                </div>
              );
            }
            if (terminal) {
              return (
                <div
                  key={job.jobId}
                  className="flex min-h-[96px] w-[180px] flex-col justify-center gap-1 rounded-[6px] border border-dashed border-hairline px-2.5 py-2"
                  data-job-status={job.status}
                >
                  <span className="text-[12px] text-fg">{job.status}</span>
                  {job.message && (
                    <span className="break-all text-[11px] leading-relaxed text-fg-muted">
                      {job.message}
                    </span>
                  )}
                </div>
              );
            }
            // 排队中 / 运行中：占位卡
            return (
              <div
                key={job.jobId}
                className="flex min-h-[96px] w-[180px] flex-col items-start justify-center gap-1 rounded-[6px] border border-hairline bg-canvas px-2.5 py-2"
                data-job-status={job.status}
              >
                <span className="flex items-center gap-1.5 text-[12px] text-fg">
                  <Loader2 size={13} strokeWidth={2} className="animate-spin" />
                  {job.status === "运行中" ? "正在生成…" : "排队中…"}
                </span>
                <span className="text-[11px] text-fg-muted">完成后就地出现在这里</span>
                {(job.status === "排队中" || cancelRunning) && (
                  <button
                    type="button"
                    onClick={() => onCancel(revision.id, job.jobId)}
                    className="mt-0.5 rounded px-1.5 py-0.5 text-[11px] text-fg-muted hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
                    title={
                      job.status === "排队中"
                        ? "取消这个排队中的任务"
                        : "取消运行中的任务（是否可取消由服务商决定）"
                    }
                  >
                    取消
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 常驻操作行：完成才有「继续修改/导出」；停止跟踪给「继续跟踪」 */}
      {(completed.length > 0 || revision.trackingStopped) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {completed.length > 0 && chosen && (
            <>
              <ActionButton
                onClick={() => onContinueEdit(chosen.path as string, revision.id)}
                label="继续修改"
                title="把当前这张设为参考图，下一版会记录为它的子版本"
                icon={<Pencil size={13} strokeWidth={2} />}
              />
              <ActionButton
                onClick={() => onExport(chosen.path as string)}
                label="导出"
                title="把当前这张另存到系统位置（内部保存不受影响）"
                icon={<Download size={13} strokeWidth={2} />}
              />
            </>
          )}
          {revision.trackingStopped && (
            <ActionButton
              onClick={() => onResumeTracking(revision.id)}
              label="继续跟踪"
              title="超时已停止轮询；按任务 ID 重新对账，不重新下单"
              icon={<RadioTower size={13} strokeWidth={2} />}
            />
          )}
          {completed.length === 0 && revision.settled && (
            <ActionButton
              onClick={() => onRetry(revision.id)}
              label="重新生成"
              title="用相同描述、参数和参考图再下一单（会重新计费，先确认）"
              icon={<RefreshCw size={13} strokeWidth={2} />}
            />
          )}
        </div>
      )}
    </article>
  );
}
