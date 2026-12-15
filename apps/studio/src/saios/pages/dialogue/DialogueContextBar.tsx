import { useState } from "react";
import { FolderOpen, Plus, RefreshCw } from "lucide-react";
import type { DialogueContextOverview } from "../../saios-api";

export type ContextLoadStatus = "loading" | "ready" | "error";

export function DialogueContextBar({
  status,
  error,
  switching,
  ctxOverview,
  selectedProjectId,
  selectedWorkKey,
  useKnowledge,
  disabled,
  onRetry,
  onBindContext,
  onCreateProject,
}: {
  status: ContextLoadStatus;
  error: string;
  switching: boolean;
  ctxOverview: DialogueContextOverview | null;
  selectedProjectId: string;
  selectedWorkKey: string;
  useKnowledge: boolean;
  disabled?: boolean;
  onRetry: () => void;
  onBindContext: (projectId: string, workKey: string) => Promise<void>;
  onCreateProject: (name: string) => Promise<void>;
}) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [busyCreate, setBusyCreate] = useState(false);

  const projects = ctxOverview?.projects ?? [];
  const scopedWorks = ctxOverview?.scopedWorks ?? [];
  const activeProject = projects.find((p) => p.projectId === selectedProjectId);
  const activeWork = scopedWorks.find((w) => w.workKey === selectedWorkKey);

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || busyCreate) return;
    setBusyCreate(true);
    try {
      await onCreateProject(trimmed);
      setNewName("");
      setCreating(false);
    } finally {
      setBusyCreate(false);
    }
  };

  // 明确告诉用户这一轮是「通用对话」还是「使用某个项目的资料」；
  // 目标作品与「模型自动选择」是两件事，各自有独立文案。
  const projectLabel = activeProject?.name ?? selectedProjectId;
  const statusSummary = !selectedProjectId
    ? "通用对话：不读取任何项目资料"
    : `使用「${projectLabel}」的资料 · 目标作品：${activeWork ? activeWork.title : "未指定（仅查询/规划）"} · 知识库：${useKnowledge ? "开启" : "关闭"}`;

  return (
    <div
      role="region"
      aria-label="本会话的创作项目上下文"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 6,
        padding: "8px 10px",
        borderRadius: 9,
        background: "rgb(8 19 42 / 78%)",
        border: "1px solid var(--saios-line)",
        fontSize: 11.5,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span
          style={{ color: "#cfe4ff", fontWeight: 600, whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", gap: 5 }}
          title="项目绑定仅跟随当前对话会话，不会改动全局默认项目"
        >
          <FolderOpen size={13} /> 本会话的创作项目:
        </span>

        {status === "loading" && (
          <span style={{ color: "var(--saios-muted)" }} aria-live="polite">
            正在加载项目…
          </span>
        )}

        {status === "error" && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }} role="alert">
            <span style={{ color: "#fda4af" }}>项目加载失败：{error}</span>
            <button
              type="button"
              onClick={onRetry}
              className="saios-btn-ghost is-sm"
              style={{ height: 24, fontSize: 11 }}
            >
              <RefreshCw size={11} /> 重试
            </button>
          </div>
        )}

        {status === "ready" && (
          <>
            <select
              aria-label="选择本会话的创作项目"
              disabled={disabled || switching}
              value={selectedProjectId}
              onChange={(e) => void onBindContext(e.target.value, "")}
              className="saios-select"
              style={{ minWidth: 165, maxWidth: 230, height: 27, fontSize: 11.5 }}
            >
              <option value="">通用对话（不绑定项目）</option>
              {projects.map((p) => (
                <option key={p.projectId} value={p.projectId}>
                  {p.name}
                </option>
              ))}
            </select>

            {projects.length === 0 && !creating && (
              <span style={{ color: "#fcd34d", fontSize: 11 }}>
                尚无项目（可先新建或直接通用问答）
              </span>
            )}

            <button
              type="button"
              aria-label="新建创作项目"
              disabled={disabled || switching}
              onClick={() => setCreating((v) => !v)}
              className="saios-btn-ghost is-sm"
              style={{ height: 26, fontSize: 11 }}
            >
              <Plus size={11} /> 新建项目
            </button>

            {selectedProjectId && (
              <>
                <span style={{ color: "var(--saios-muted)", whiteSpace: "nowrap" }}>目标作品:</span>
                <select
                  aria-label="选择目标作品"
                  disabled={disabled || switching}
                  value={selectedWorkKey}
                  onChange={(e) => void onBindContext(selectedProjectId, e.target.value)}
                  className="saios-select"
                  style={{ minWidth: 165, maxWidth: 230, height: 27, fontSize: 11.5 }}
                >
                  <option value="">不指定作品（仅查询/规划）</option>
                  {scopedWorks.map((w) => (
                    <option key={w.workKey} value={w.workKey}>
                      [{w.medium}] {w.title}
                    </option>
                  ))}
                </select>
              </>
            )}
          </>
        )}

        <span
          className="saios-tag"
          style={{
            marginLeft: "auto",
            fontSize: 10.5,
            color: switching ? "#7dd3fc" : selectedProjectId ? "#86efac" : "var(--saios-muted)",
          }}
        >
          {switching ? "正在切换上下文…" : statusSummary}
        </span>
      </div>

      {creating && (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", paddingTop: 4 }}>
          <input
            aria-label="新项目名称"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCreate();
              } else if (e.key === "Escape") {
                setCreating(false);
              }
            }}
            placeholder="输入新项目名称，如：赛博古风短片"
            className="saios-input"
            style={{ width: 220, height: 26, fontSize: 11.5 }}
          />
          <button
            type="button"
            disabled={busyCreate || !newName.trim()}
            onClick={() => void handleCreate()}
            className="saios-btn-primary is-sm"
            style={{ height: 26, fontSize: 11 }}
          >
            {busyCreate ? "创建中…" : "创建并绑定"}
          </button>
          <button
            type="button"
            onClick={() => setCreating(false)}
            className="saios-btn-ghost is-sm"
            style={{ height: 26, fontSize: 11 }}
          >
            取消
          </button>
        </div>
      )}

      <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>
        {selectedProjectId
          ? "已隔离至当前项目：跨作品检索与规划可不指定作品；创建草稿、生图等写入必须先选定具体「目标作品」。"
          : "绑定只跟随当前会话；通用对话不读取项目资料。要查资料或改作品，请先选定项目。"}
      </div>
    </div>
  );
}
