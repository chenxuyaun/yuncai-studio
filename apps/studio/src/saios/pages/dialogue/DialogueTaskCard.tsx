import { AlertTriangle, BookOpen, Check, CircleDashed, Clock3, Film, Loader2, Play, Square, X } from "lucide-react";
import type { DialogueApprovalTicket, DialogueTask } from "../../saios-api";

const STATUS_TEXT: Record<string, { label: string; color: string; bg: string }> = {
  running: { label: "正在执行", color: "#7dd3fc", bg: "rgb(14 165 233 / 18%)" },
  interrupted: { label: "任务已中断", color: "#fbbf24", bg: "rgb(251 191 36 / 16%)" },
  awaiting_confirmation: { label: "待你确认保存", color: "#fbbf24", bg: "rgb(251 191 36 / 14%)" },
  needs_attention: { label: "需要补充", color: "#fb923c", bg: "rgb(251 146 60 / 14%)" },
  cancelled: { label: "已停止", color: "#94a3b8", bg: "rgb(148 163 184 / 14%)" },
  failed: { label: "失败", color: "#f87171", bg: "rgb(248 113 113 / 14%)" },
  saved: { label: "草稿已保存", color: "#34d399", bg: "rgb(52 211 153 / 14%)" },
  completed: { label: "已完成", color: "#34d399", bg: "rgb(52 211 153 / 14%)" },
  verified: { label: "已保存，可继续编辑", color: "#34d399", bg: "rgb(52 211 153 / 14%)" },
};

function StepIcon({ status }: { status: string }) {
  if (status === "completed" || status === "skipped") return <Check size={12} color="#34d399" />;
  if (status === "running" || status === "waiting") return <Loader2 size={12} color="#7dd3fc" className="spin" />;
  if (status === "failed") return <X size={12} color="#f87171" />;
  return <CircleDashed size={12} color="#64748b" />;
}

export function DialogueTaskCard({
  task,
  ticket,
  busy,
  onResume,
  onCancel,
  onSave,
  onOpenWork,
}: {
  task: DialogueTask;
  ticket?: DialogueApprovalTicket | null;
  busy?: boolean;
  onResume: () => void;
  onCancel: () => void;
  onSave: () => void;
  onOpenWork: () => void;
}) {
  const meta = STATUS_TEXT[task.status] ?? { label: task.status, color: "#94a3b8", bg: "rgb(148 163 184 / 14%)" };
  const isNovel = task.kind === "novel_chapter_review";
  const novelChanges = (task.preview?.changes as Array<Record<string, string>> | undefined) ?? [];
  const novelConflicts = (task.preview?.conflicts as Array<Record<string, string>> | undefined) ?? [];
  const shots = (task.preview?.shots as { shots?: unknown[] } | undefined)?.shots ?? (task.shots?.shots as unknown[] | undefined) ?? [];
  const shotCount = task.shotCount ?? task.preview?.shotCount ?? (shots.length || 6);
  const doneCount = task.steps.filter((s) => s.status === "completed" || s.status === "skipped").length;
  const canRun = ["running", "awaiting_confirmation", "needs_attention"].includes(task.status);
  const canResume = ["interrupted", "failed", "needs_attention", "cancelled"].includes(task.status);
  const canSave = task.status === "awaiting_confirmation" && Boolean(ticket);
  const canOpen = task.status === "verified" || task.status === "saved";

  return (
    <div
      className="yuncai-task-card"
      aria-label={`多步骤任务：${meta.label}`}
      style={{
        marginTop: 10,
        border: "1px solid rgb(99 139 217 / 28%)",
        borderRadius: 10,
        background: "rgb(9 22 52 / 62%)",
        padding: "10px 12px",
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {isNovel ? <BookOpen size={14} color="#fbbf24" /> : <Film size={14} color="#93c5fd" />}
        <strong style={{ fontSize: 12, color: "#e8f1ff" }}>{task.sourceTitle}</strong>
        <span
          style={{
            fontSize: 10.5,
            fontWeight: 600,
            padding: "2px 8px",
            borderRadius: 999,
            color: meta.color,
            background: meta.bg,
            border: `1px solid ${meta.color}44`,
          }}
        >
          {meta.label}
        </span>
        <span style={{ fontSize: 10.5, color: "#94a3b8" }}>
          已完成 {doneCount}/{task.steps.length} 步
          {task.revisionRounds > 0 ? ` · 已自动修订 ${task.revisionRounds} 轮` : ""}
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
        {task.steps.map((step) => {
          const running = step.status === "running" || step.status === "waiting";
          return (
            <div key={step.id} style={{ display: "flex", alignItems: "flex-start", gap: 6, fontSize: 11.2 }}>
              <span style={{ width: 14, display: "inline-flex", justifyContent: "center", marginTop: 1 }}>
                <StepIcon status={step.status} />
              </span>
              <span style={{ color: running ? "#dbeafe" : step.status === "pending" ? "#7f8ea8" : "#cbd5e1", fontWeight: running ? 600 : 400 }}>
                {step.title}
              </span>
              {step.detail && (
                <span style={{ color: "#7f8ea8", fontSize: 10.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {step.detail}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {task.status === "interrupted" && (
        <div style={{ fontSize: 11, color: "#fcd34d", display: "flex", gap: 6, alignItems: "center" }}>
          <AlertTriangle size={12} /> 上次执行已中断（应用/后端重启）。已完成的步骤保留，可点「继续任务」从断点接着做。
        </div>
      )}
      {task.status === "needs_attention" && (
        <div style={{ fontSize: 11, color: "#fdba74", display: "flex", gap: 6, alignItems: "center" }}>
          <AlertTriangle size={12} /> 还有阻塞问题未解决，已保留草稿；按提示补充后可继续。
        </div>
      )}

      {isNovel && novelChanges.length > 0 && (
        <details style={{ fontSize: 11, color: "#dbeafe" }} open>
          <summary style={{ cursor: "pointer" }}>
            修改前后 · {novelChanges.length} 处局部修订{task.previewHash ? ` · 预览 ${task.previewHash}` : ""}
          </summary>
          <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 8 }}>
            {novelChanges.map((ch, index) => (
              <div key={index} style={{ borderLeft: "2px solid rgb(251 191 36 / 45%)", paddingLeft: 8 }}>
                <div style={{ color: "#fda4af" }}>原：{ch.before}</div>
                <div style={{ color: "#86efac", marginTop: 2 }}>改：{ch.after}</div>
                {ch.reason && <div style={{ color: "#94a3b8", marginTop: 2 }}>理由：{ch.reason}</div>}
              </div>
            ))}
          </div>
        </details>
      )}
      {isNovel && novelConflicts.length > 0 && (
        <details style={{ fontSize: 11, color: "#cbd5e1" }} open>
          <summary style={{ cursor: "pointer" }}>冲突依据 · {novelConflicts.length} 条</summary>
          <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 6 }}>
            {novelConflicts.map((c, index) => (
              <div key={index}>
                <span style={{ color: "#fbbf24" }}>[{c.category}]</span> 「{c.excerpt}」
                <div style={{ color: "#94a3b8" }}>依据：{c.reason}</div>
                {c.suggestion && <div style={{ color: "#94a3b8" }}>建议：{c.suggestion}</div>}
              </div>
            ))}
          </div>
        </details>
      )}
      {shots.length > 0 && (
        <details style={{ fontSize: 11, color: "#9eb3d8" }}>
          <summary style={{ cursor: "pointer" }}>
            {shotCount} 镜预览 · {shots.length} 个镜头{task.previewHash ? ` · 预览 ${task.previewHash}` : ""}
          </summary>
          <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 3 }}>
            {(shots as Array<Record<string, string>>).map((shot, index) => (
              <div key={index} style={{ color: "#cbd5e1" }}>
                镜头 {shot.index ?? index + 1} · {shot.time} · {shot.scene}：{shot.action}（{shot.shotSize} / {shot.camera}）
              </div>
            ))}
          </div>
        </details>
      )}

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {canResume && (
          <button type="button" className="saios-btn-ghost is-sm" disabled={busy} onClick={onResume}>
            <Play size={12} /> 继续任务
          </button>
        )}
        {canRun && (
          <button type="button" className="saios-btn-ghost is-sm" disabled={busy} onClick={onCancel}>
            <Square size={12} /> 停止任务
          </button>
        )}
        {canSave && (
          <button type="button" className="saios-btn-primary is-sm" disabled={busy} onClick={onSave}>
            <Check size={12} /> {isNovel ? "保存修订稿" : "保存为新版本"}
          </button>
        )}
        {canOpen && (
          <button type="button" className="saios-btn-ghost is-sm" onClick={onOpenWork}>
            <Clock3 size={12} /> 打开作品
          </button>
        )}
        {task.status === "awaiting_confirmation" && !ticket && (
          <span style={{ fontSize: 10.5, color: "#94a3b8" }}>预览票据已失效，请点「继续任务」重新签发。</span>
        )}
      </div>
    </div>
  );
}
