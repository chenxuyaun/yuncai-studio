import { AlertCircle, CheckCircle2, Clock3, Loader2, RadioTower, RefreshCw, X } from "lucide-react";
import { isTerminalStatus, type WorkspaceRevision } from "../../lib/workspace/revision.model";

type Props = {
  revisions: WorkspaceRevision[];
  submitting: boolean;
  cancelRunning: boolean;
  onRetry: (revisionId: string) => void;
  onResumeTracking: (revisionId: string) => void;
  onCancel: (revisionId: string, jobId: string) => void;
};

function statusLabel(revision: WorkspaceRevision): string {
  if (revision.error) return "提交失败";
  if (revision.trackingStopped) return "跟踪已暂停";
  const active = revision.jobs.find((job) => !isTerminalStatus(job.status));
  if (active?.status === "排队中") return "排队中";
  if (active) return "正在生成";
  return "有任务失败";
}

export function WorkspaceTaskQueue({
  revisions,
  submitting,
  cancelRunning,
  onRetry,
  onResumeTracking,
  onCancel,
}: Props) {
  if (!submitting && revisions.length === 0) return null;
  const activeCount = revisions.filter((revision) => !revision.settled).length + (submitting ? 1 : 0);

  return (
    <section className="creative-task-queue" aria-labelledby="workspace-task-title" data-workspace-task-queue>
      <header className="creative-task-queue-heading">
        <div>
          <h2 id="workspace-task-title">创作进度</h2>
          <p>任务会留在当前项目，完成后出现在作品区。</p>
        </div>
        <span>{activeCount ? `${activeCount} 项处理中` : `${revisions.length} 项需处理`}</span>
      </header>
      <ol className="creative-task-list">
        {submitting && (
          <li className="creative-task-item is-submitting" role="status">
            <Loader2 size={17} aria-hidden="true" />
            <span>正在提交到图片服务…</span>
          </li>
        )}
        {[...revisions].reverse().map((revision) => {
          const failed = !!revision.error || revision.jobs.some((job) => job.status === "失败");
          const completeCount = revision.jobs.filter((job) => job.status === "完成" && job.path).length;
          const jobCount = revision.jobs.length || revision.intent.params.count;
          return (
            <li className={`creative-task-item ${failed ? "is-error" : revision.trackingStopped ? "is-paused" : "is-active"}`} key={revision.id}>
              <div className="creative-task-icon" aria-hidden="true">
                {failed ? <AlertCircle size={17} /> : revision.settled ? <CheckCircle2 size={17} /> : revision.trackingStopped ? <Clock3 size={17} /> : <Loader2 size={17} />}
              </div>
              <div className="creative-task-copy">
                <div className="creative-task-title-row">
                  <strong>{statusLabel(revision)}</strong>
                  <span>{completeCount}/{jobCount} 张完成</span>
                </div>
                <p title={revision.intent.prompt}>{revision.intent.prompt || "未附画面描述"}</p>
                {revision.error && <p className="creative-task-error" role="alert">{revision.error}</p>}
                {revision.jobs.some((job) => job.status === "失败" && job.message) && (
                  <details className="creative-task-details">
                    <summary>查看失败原因</summary>
                    <ul>
                      {revision.jobs.filter((job) => job.status === "失败" && job.message).map((job) => (
                        <li key={job.jobId}>{job.message}</li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className="creative-task-job-statuses" aria-label="任务状态">
                  {revision.jobs.map((job) => (
                    <span key={job.jobId} data-status={job.status}>
                      {job.status}
                      {(job.status === "排队中" || (job.status === "运行中" && cancelRunning)) && (
                        <button type="button" onClick={() => onCancel(revision.id, job.jobId)} aria-label={`取消${job.status}任务`}>
                          <X size={12} aria-hidden="true" />取消
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>
              <div className="creative-task-actions">
                {revision.trackingStopped && (
                  <button type="button" onClick={() => onResumeTracking(revision.id)}>
                    <RadioTower size={14} aria-hidden="true" />继续跟踪
                  </button>
                )}
                {revision.settled && failed && (
                  <button type="button" onClick={() => onRetry(revision.id)}>
                    <RefreshCw size={14} aria-hidden="true" />重新生成
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
