import { useState } from "react";
import { Play, RefreshCw, ShieldCheck, Trash2, XCircle } from "lucide-react";
import type { DialogueMemoryItem, DialogueRunRecord } from "../../saios-api";

const RUN_INTENT_LABELS: Record<string, string> = {
  direct_qa: "直接问答",
  project_query: "项目查询",
  creative_plan: "创作规划",
  execute_task: "执行任务",
  result_check: "结果核验",
  clarify_needed: "待补充信息",
};

export const RUN_STATUS_LABELS: Record<string, string> = {
  reply_only: "对话回复完成",
  task_created: "任务已创建",
  running: "正在执行",
  awaiting_approval: "等待确认",
  cancel_requested: "取消请求中",
  failed: "执行失败",
  reconcile_pending: "等待对账",
  artifact_saved: "产物已保存",
  artifact_verified: "已验证可重开",
  adopted: "已采纳",
  rejected: "已驳回",
  stopped: "已停止",
  cancelled: "已取消",
};

export function canResumeRun(run: Pick<DialogueRunRecord, "status" | "externalJobId">): boolean {
  if (run.status === "failed" || run.status === "cancelled") return true;
  if (run.status === "reconcile_pending" && !run.externalJobId) return true;
  return false;
}

export function DialogueRunTraceTab({
  runs,
  busyRunId,
  onReconcile,
  onCancelRun,
  onResumeRun,
}: {
  runs: DialogueRunRecord[];
  busyRunId: string;
  onReconcile: () => void;
  onCancelRun: (runId: string) => void;
  onResumeRun: (runId: string) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--saios-muted)" }}>
          本会话执行追踪 ({runs.length})
        </span>
        <button type="button" onClick={onReconcile} className="saios-btn-ghost is-sm" style={{ height: 24, fontSize: 11 }}>
          <RefreshCw size={11} /> 状态对账
        </button>
      </div>
      {runs.length === 0 && (
        <div className="saios-subcard" style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
          暂无执行记录。发送项目查询、创作计划或写入请求后会在这里记录检查点与脱敏摘要。
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 7, maxHeight: 360, overflowY: "auto" }}>
        {runs.map((r) => (
          <div key={r.runId} className="saios-subcard" style={{ padding: "8px 10px", fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <strong style={{ color: "#e6f0ff" }}>{RUN_INTENT_LABELS[r.intent] ?? r.intent}</strong>
              <span className="saios-tag" style={{ fontSize: 10 }}>
                {RUN_STATUS_LABELS[r.status] ?? r.status}
              </span>
            </div>
            <details style={{ color: "var(--saios-muted)", marginTop: 4 }}>
              <summary style={{ cursor: "pointer", fontSize: 10.5 }}>执行详情</summary>
              <div style={{ marginTop: 3 }}>
                {r.trace.promptSummary} · {r.trace.durationMs}ms · {r.trace.totalTokens} tokens
              </div>
              {r.checkpoints.length > 0 && (
                <div style={{ color: "#9fd2ff", marginTop: 3 }}>
                  检查点: {r.checkpoints.join(" → ")}
                </div>
              )}
            </details>
            {r.error && (
              <div style={{ color: "#fda4af", marginTop: 3 }}>{r.error}</div>
            )}
            {(r.status === "running" || r.status === "awaiting_approval" || r.status === "task_created") && (
              <div style={{ marginTop: 6 }}>
                <button
                  type="button"
                  disabled={busyRunId === r.runId}
                  onClick={() => onCancelRun(r.runId)}
                  className="saios-btn-ghost is-sm"
                  style={{ height: 22, fontSize: 10.5 }}
                >
                  <XCircle size={11} /> 取消任务
                </button>
              </div>
            )}
            {canResumeRun(r) && (
              <div style={{ marginTop: 6 }}>
                <button
                  type="button"
                  disabled={busyRunId === r.runId}
                  onClick={() => onResumeRun(r.runId)}
                  className="saios-btn-ghost is-sm"
                  style={{ height: 22, fontSize: 10.5 }}
                >
                  <Play size={11} /> 从检查点恢复
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function DialogueMemoryTab({
  projectId,
  memories,
  onConfirmMemory,
  onForgetMemory,
}: {
  projectId: string;
  memories: DialogueMemoryItem[];
  onConfirmMemory: (scope: string, category: string, content: string) => Promise<void>;
  onForgetMemory: (memoryId: string) => Promise<void>;
}) {
  const [content, setContent] = useState("");
  const [scope, setScope] = useState("project_fact");
  const [saving, setSaving] = useState(false);

  if (!projectId) {
    return (
      <div className="saios-subcard" style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
        请先绑定当前项目，再查看或管理该项目的专属记忆（不同项目记忆严格隔离）。
      </div>
    );
  }

  const submit = async () => {
    const trimmed = content.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    try {
      await onConfirmMemory(scope, "canon", trimmed);
      setContent("");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--saios-muted)" }}>
        项目专属记忆 ({memories.length})
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <select
          aria-label="记忆作用域"
          value={scope}
          onChange={(e) => setScope(e.target.value)}
          className="saios-select"
          style={{ height: 28, fontSize: 11 }}
        >
          <option value="project_fact">项目正史事实（需用户确认）</option>
          <option value="brand_rule">风格与规范约束</option>
          <option value="user_preference">偏好信号（低置信度，不改正史）</option>
        </select>
        <div style={{ display: "flex", gap: 6 }}>
          <input
            aria-label="添加项目记忆"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="输入需记住的项目事实或规范…"
            className="saios-input"
            style={{ flex: 1, height: 28, fontSize: 11.5 }}
          />
          <button
            type="button"
            disabled={saving || !content.trim()}
            onClick={() => void submit()}
            className="saios-btn-primary is-sm"
            style={{ height: 28 }}
          >
            <ShieldCheck size={12} /> 确认写入
          </button>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 300, overflowY: "auto" }}>
        {memories.map((m) => (
          <div key={m.id} className="saios-subcard" style={{ padding: "7px 9px", fontSize: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
              <span className="saios-tag" style={{ fontSize: 10 }}>
                {m.confirmed ? "已确认" : "低置信偏好"} · {m.scope}
              </span>
              <button
                type="button"
                aria-label="遗忘该条记忆"
                onClick={() => void onForgetMemory(m.id)}
                className="saios-btn-ghost is-icon"
                style={{ width: 20, height: 20, border: 0 }}
              >
                <Trash2 size={11} />
              </button>
            </div>
            <div style={{ marginTop: 4, color: "#e6f0ff", lineHeight: 1.45 }}>{m.content}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
