import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Play, Plus, RefreshCw, RotateCcw, Save, Square } from "lucide-react";
import { consumePageContext, navigateSaios, navigateWithContext, normalizeHarnessOutcomeBucket, saiosRpc, useSaiosInit } from "../saios-api";

interface PipelineNode {
  id: string;
  role?: string;
  kind?: string;
  status?: string;
  task?: string;
  goal?: string;
  cmd?: string;
  deps?: string[];
  needs?: string[];
  run_dir?: string;
  dir?: string | null;
  outcome?: string | null;
  verdict?: string | null;
  elapsedSeconds?: number | null;
}

interface PipelineEntry {
  id: string;
  name?: string;
  status?: string;
  nodes?: PipelineNode[];
  spec?: {
    name?: string;
    goal?: string;
    nodes?: PipelineNode[];
  };
  workspaceRoot?: string;
  created_at?: string;
}

interface TraceEvidence {
  tool?: string;
  command?: string;
  cmd?: string;
  exit?: number;
  status?: number | string;
  ok?: boolean;
  passed?: boolean;
  summary?: string;
}

interface TraceRound {
  n?: number;
  verdict?: string;
  seconds?: number;
  evidence?: TraceEvidence[];
}

interface TraceData {
  schema?: string;
  run_id?: string;
  goal?: string;
  workspace?: string;
  outcome?: string;
  duration_seconds?: number;
  tokens?: { input?: number; output?: number; total?: number };
  rounds?: TraceRound[];
  labels?: Array<string[] | string>;
  run_dir?: string;
}

interface DiffData {
  round?: number;
  bytes?: number;
  diff?: string;
  patch?: string;
  error?: string;
  message?: string;
}

const TABS = ["Summary", "Nodes", "Trace", "Diff", "Memory", "Raw JSON"];

export function SaiosOrchestratorPage() {
  const [pipelines, setPipelines] = useState<PipelineEntry[]>([]);
  const [runs, setRuns] = useState<{ dir: string; goal?: string; task?: string; outcome?: string; rounds?: number }[]>([]);
  const [selectedPid, setSelectedPid] = useState("");
  const [selectedNodeId, setSelectedNodeId] = useState("");
  const [pathFilter, setPathFilter] = useState("All");
  const [inspectorTab, setInspectorTab] = useState("Summary");
  const [diffRound, setDiffRound] = useState("1");
  const [detailsNonce, setDetailsNonce] = useState(0);
  const [runDetails, setRunDetails] = useState<{
    dir: string;
    round: string;
    trace: TraceData | null;
    diff: DiffData | string | null;
  }>({ dir: "", round: "1", trace: null, diff: null });
  const [memoryContent, setMemoryContent] = useState("");
  const [memoryPath, setMemoryPath] = useState("");
  const [showLauncher, setShowLauncher] = useState(false);
  const [newGoal, setNewGoal] = useState("");
  const [newWorkspace, setNewWorkspace] = useState("d:/software/code/ideas/yuncai");
  const [newRounds, setNewRounds] = useState(4);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const ctx = consumePageContext<{ goal?: string; task?: string }>("orchestrator");
      const incomingGoal = ctx?.goal || ctx?.task;
      if (incomingGoal) {
        setNewGoal(incomingGoal);
        setShowLauncher(true);
        setStatusMsg("已从创作工作台载入编排目标，确认后可启动任务");
      }
      const [pRes, rRes, memRes] = await Promise.all([
        saiosRpc<{ pipelines?: PipelineEntry[] } | PipelineEntry[]>("engine_pipelines"),
        saiosRpc<{ runs?: { dir: string; goal?: string; task?: string; outcome?: string; rounds?: number }[] }>("engine_runs", { query: "limit=15" }),
        saiosRpc<{ path?: string; content?: string }>("engine_memory").catch(() => ({})),
      ]);
      const plist = Array.isArray(pRes) ? pRes : (pRes?.pipelines ?? []);
      setError("");
      setPipelines(plist);
      if (plist.length) {
        setSelectedPid((prev) => prev || plist[0].id);
      }
      setRuns(rRes.runs ?? []);
      setMemoryContent((memRes as { content?: string })?.content ?? "");
      setMemoryPath((memRes as { path?: string })?.path ?? "");
      setDetailsNonce((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useSaiosInit(load);

  const activePipeline = pipelines.find((p) => p.id === selectedPid) ?? pipelines[0];
  const specById = new Map((activePipeline?.spec?.nodes ?? []).map((sn) => [sn.id, sn]));
  const nodes: PipelineNode[] = activePipeline?.nodes?.length
    ? activePipeline.nodes.map((n) => {
        const sn = specById.get(n.id);
        const mergedDeps = n.deps?.length ? n.deps : sn?.deps?.length ? sn.deps : sn?.needs;
        return {
          ...n,
          role: n.role || sn?.role || sn?.kind || "node",
          task: n.task || n.goal || n.cmd || sn?.task || sn?.goal || sn?.cmd || n.outcome || "DAG Step",
          deps: mergedDeps,
          run_dir: n.run_dir || (typeof n.dir === "string" && n.dir.trim() ? n.dir : undefined),
        };
      })
    : runs.slice(0, 9).map((r, i) => ({
        id: r.dir.split(/[\\/]/).pop() || `run-${i}`,
        role: r.outcome || "run",
        status: normalizeHarnessOutcomeBucket(r.outcome) === "done" ? "completed" : r.outcome || "done",
        task: r.goal || r.task || r.dir,
        run_dir: r.dir,
      }));

  const shownNodes =
    pathFilter === "Failed"
      ? nodes.filter((n) => normalizeHarnessOutcomeBucket(n.status) === "failed")
      : pathFilter === "Passed"
        ? nodes.filter((n) => normalizeHarnessOutcomeBucket(n.status) === "done")
        : nodes;

  const activeNode = shownNodes.find((n) => n.id === selectedNodeId) ?? shownNodes[0];
  const activeRunDir = activeNode?.run_dir ?? "";

  useEffect(() => {
    if (!activeRunDir) return;
    const ctrl = new AbortController();
    Promise.all([
      saiosRpc<TraceData>("engine_run_trace", { dir: activeRunDir }).catch(() => null),
      saiosRpc<DiffData | string>("engine_diff", { dir: activeRunDir, round: diffRound }).catch(() => null),
    ]).then(([tr, df]) => {
      if (!ctrl.signal.aborted) {
        setRunDetails({ dir: activeRunDir, round: diffRound, trace: tr, diff: df });
      }
    });
    return () => ctrl.abort();
  }, [activeRunDir, diffRound, detailsNonce]);

  const traceData = activeRunDir && runDetails.dir === activeRunDir ? runDetails.trace : null;
  const diffData = activeRunDir && runDetails.dir === activeRunDir && runDetails.round === diffRound ? runDetails.diff : null;

  const handleSelectNode = (n: PipelineNode) => {
    setSelectedNodeId(n.id);
    setDiffRound("1");
  };

  const handleStartRun = async () => {
    if (busy) return;
    if (!newGoal.trim() || !newWorkspace.trim()) {
      setError("请填写任务目标与工作区目录");
      return;
    }
    setBusy(true);
    try {
      setError("");
      await saiosRpc("engine_start", {
        body: {
          goal: newGoal.trim(),
          workspace: newWorkspace.trim(),
          max_rounds: newRounds,
        },
      });
      setNewGoal("");
      setShowLauncher(false);
      setStatusMsg("新 Harness Engine 任务已入队执行");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelOrResume = async (kind: "cancel" | "resume") => {
    if (!activeNode?.run_dir || busy) return;
    setBusy(true);
    try {
      setError("");
      await saiosRpc(kind === "cancel" ? "engine_cancel" : "engine_resume", {
        body: { dir: activeNode.run_dir },
      });
      setStatusMsg(kind === "cancel" ? "已发送取消信号" : "已重新入队恢复运行");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMemory = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setError("");
      await saiosRpc("engine_memory_write", { content: memoryContent });
      setStatusMsg("Harness Shared Memory 已写入磁盘");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const countDone = nodes.filter((n) => normalizeHarnessOutcomeBucket(n.status) === "done").length;
  const countFail = nodes.filter((n) => normalizeHarnessOutcomeBucket(n.status) === "failed").length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1 }}>
      <div className="saios-page-head">
        <div>
          <div style={{ fontSize: 11, letterSpacing: "0.1em", color: "var(--saios-muted)" }}>HARNESS ORCHESTRATION CENTER</div>
          <h1 className="saios-page-title">工作流编排 · DAG 调度视图</h1>
        </div>
        <div className="saios-head-actions">
          {pipelines.length > 0 && (
            <select
              aria-label="选择 Pipeline"
              value={activePipeline?.id ?? ""}
              onChange={(e) => {
                setSelectedPid(e.target.value);
                setSelectedNodeId("");
                setDiffRound("1");
              }}
              className="saios-select"
              style={{ width: 200, height: 30, fontSize: 11.5 }}
            >
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>{p.name || p.id}</option>
              ))}
            </select>
          )}
          <button type="button" onClick={() => setShowLauncher((v) => !v)} className="saios-btn-primary is-sm">
            <Plus size={12} /> {showLauncher ? "收起派单" : "新建 Engine Run"}
          </button>
          <span className="saios-tag is-green"><CheckCircle2 size={11} /> {countDone} / {nodes.length} nodes</span>
          <button type="button" onClick={() => navigateSaios("tasks")} className="saios-btn-ghost is-sm">
            任务中心 →
          </button>
          <button type="button" onClick={() => void load()} className="saios-btn-ghost is-sm">
            <RefreshCw size={12} /> Refresh
          </button>
        </div>
      </div>

      {statusMsg && <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>✓ {statusMsg}</div>}
      {error && <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>⚠ {error}</div>}

      {showLauncher && (
        <section className="saios-panel" style={{ gap: 10 }}>
          <h2 className="saios-panel-title">派发 Embedded Harness 执行任务</h2>
          <div className="saios-grid-3" style={{ gap: 8 }}>
            <input value={newGoal} onChange={(e) => setNewGoal(e.target.value)} placeholder="任务目标 goal（如：补充单元测试并验证构建）" className="saios-input" style={{ gridColumn: "span 2" }} />
            <input value={newWorkspace} onChange={(e) => setNewWorkspace(e.target.value)} placeholder="工作区绝对路径" className="saios-input" />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <label style={{ fontSize: 12, color: "var(--saios-muted)" }}>
              最大轮次：
              <input type="number" min={1} max={12} value={newRounds} onChange={(e) => setNewRounds(Number(e.target.value) || 4)} className="saios-input" style={{ width: 70, marginLeft: 6, height: 28, display: "inline-block" }} />
            </label>
            <button type="button" disabled={busy} onClick={() => void handleStartRun()} className="saios-btn-primary is-sm">
              <Play size={12} /> {busy ? "提交中…" : "入队启动 Run"}
            </button>
          </div>
        </section>
      )}

      <section className="saios-panel" style={{ minHeight: 260, padding: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div className="saios-subcard" style={{ padding: "8px 11px", gap: 7, flexDirection: "row", alignItems: "center" }}>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: "var(--saios-muted)" }}>FILTER:</span>
            {["All", "Passed", "Failed"].map((f) => (
              <button key={f} type="button" onClick={() => setPathFilter(f)} className={`saios-pill ${pathFilter === f ? "is-active" : ""}`} style={{ height: 24, fontSize: 11 }}>
                {f}
              </button>
            ))}
          </div>

          <div className="saios-subcard" style={{ flexDirection: "row", gap: 14, padding: "8px 14px" }}>
            {[
              ["PIPELINES", String(pipelines.length), "#60a5fa"],
              ["FAILED", String(countFail), "var(--saios-rose)"],
              ["COMPLETED", String(countDone), "var(--saios-emerald)"],
              ["TOTAL RUNS", String(runs.length), "var(--saios-cyan)"],
            ].map(([lbl, val, col]) => (
              <div key={lbl} style={{ textAlign: "center" }}>
                <div style={{ fontSize: 10, color: "var(--saios-muted)" }}>{lbl}</div>
                <div style={{ fontSize: 16, fontWeight: 750, color: col }}>{val}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="saios-grid-3" style={{ gap: 10, marginTop: 8 }}>
          {shownNodes.slice(0, 9).map((n) => {
            const bucket = normalizeHarnessOutcomeBucket(n.status);
            return (
              <button
                key={n.id}
                type="button"
                onClick={() => handleSelectNode(n)}
                className={`saios-dag-node ${activeNode?.id === n.id ? "is-active" : "is-done"}`}
                style={{ textAlign: "left", cursor: "pointer" }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 700, color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {n.id}
                </div>
                <div style={{ fontSize: 10, fontWeight: 600, color: bucket === "failed" ? "var(--saios-rose)" : bucket === "done" ? "var(--saios-emerald)" : "var(--saios-amber)" }}>
                  {n.role || "node"} · {n.status || "done"}
                </div>
                <div style={{ fontSize: 11, color: "var(--saios-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {n.task || "DAG Step"}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <div className="saios-cols-2-op" style={{ gridTemplateColumns: "280px minmax(0, 1fr)", flex: "none" }}>
        <section className="saios-panel" style={{ gap: 7, maxHeight: 315, overflowY: "auto" }}>
          <div className="saios-panel-head">
            <span style={{ fontSize: 12, fontWeight: 700 }}>TIMELINE ({shownNodes.length})</span>
          </div>
          {shownNodes.map((n) => {
            const bucket = normalizeHarnessOutcomeBucket(n.status);
            const tagClass = bucket === "failed" ? "is-rose" : bucket === "done" ? "is-green" : "is-amber";
            return (
              <button
                key={n.id}
                type="button"
                onClick={() => handleSelectNode(n)}
                className={`saios-subcard is-clickable ${activeNode?.id === n.id ? "is-active" : ""}`}
                style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: "7px 10px", fontSize: 11.5 }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{n.id}</span>
                <span className={`saios-tag ${tagClass}`}>{n.status || "ok"}</span>
              </button>
            );
          })}
        </section>

        <section className="saios-panel" style={{ gap: 10 }}>
          <div className="saios-panel-head" style={{ flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700, fontFamily: "var(--font-mono)" }}>
                {activeNode?.id || "NO_NODE"}
              </span>
              {activeNode?.run_dir && (
                <>
                  <button type="button" disabled={busy} onClick={() => void handleCancelOrResume("resume")} className="saios-btn-ghost is-sm" style={{ height: 24, fontSize: 10.5 }}>
                    <RotateCcw size={10} /> Resume
                  </button>
                  <button type="button" disabled={busy} onClick={() => void handleCancelOrResume("cancel")} className="saios-btn-ghost is-sm is-danger" style={{ height: 24, fontSize: 10.5 }}>
                    <Square size={10} /> Stop
                  </button>
                </>
              )}
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {TABS.map((t) => (
                <button key={t} type="button" onClick={() => setInspectorTab(t)} className={`saios-pill ${inspectorTab === t ? "is-active" : ""}`} style={{ height: 26, fontSize: 11 }}>
                  {t}
                </button>
              ))}
            </div>
          </div>
          {inspectorTab === "Memory" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 11, color: "var(--saios-muted)", fontFamily: "var(--font-mono)" }}>
                Shared Engine Memory: {memoryPath || "~/.harness/memory.md"}
              </div>
              <textarea rows={5} value={memoryContent} onChange={(e) => setMemoryContent(e.target.value)} className="saios-textarea" style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }} />
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button type="button" disabled={busy} onClick={() => void handleSaveMemory()} className="saios-btn-primary is-sm">
                  <Save size={12} /> {busy ? "写入中…" : "写入 Shared Memory"}
                </button>
              </div>
            </div>
          ) : inspectorTab === "Summary" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 245, overflowY: "auto" }}>
              <div className="saios-grid-3" style={{ gap: 8 }}>
                <div className="saios-subcard" style={{ padding: "8px 10px" }}>
                  <div style={{ fontSize: 10, color: "var(--saios-muted)" }}>所属 Pipeline</div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {activePipeline?.name || activePipeline?.id || "最近 Runs 拓扑"}
                  </div>
                </div>
                <div className="saios-subcard" style={{ padding: "8px 10px" }}>
                  <div style={{ fontSize: 10, color: "var(--saios-muted)" }}>角色 / 状态</div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#fff" }}>
                    {activeNode?.role || "node"} · {activeNode?.status || "—"}
                  </div>
                </div>
                <div className="saios-subcard" style={{ padding: "8px 10px" }}>
                  <div style={{ fontSize: 10, color: "var(--saios-muted)" }}>前置依赖 (Deps)</div>
                  <div style={{ fontSize: 12, fontFamily: "var(--font-mono)", color: "#cdd9f0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {activeNode?.deps?.length ? activeNode.deps.join(", ") : "root (无依赖)"}
                  </div>
                </div>
              </div>
              <div className="saios-subcard" style={{ padding: "8px 10px", gap: 4 }}>
                <div style={{ fontSize: 10, color: "var(--saios-muted)" }}>节点任务目标 / 执行命令</div>
                <div style={{ fontSize: 12, color: "#eaf0ff", lineHeight: 1.5, fontFamily: activeNode?.role === "deterministic" ? "var(--font-mono)" : "inherit", wordBreak: "break-word" }}>
                  {activeNode?.task || "暂无任务描述"}
                </div>
                {(activeNode?.verdict || activeNode?.outcome || typeof activeNode?.elapsedSeconds === "number") && (
                  <div style={{ fontSize: 11, color: "var(--saios-muted)", display: "flex", gap: 12, flexWrap: "wrap" }}>
                    {activeNode.outcome && <span>outcome: {activeNode.outcome}</span>}
                    {activeNode.verdict && <span>verdict: {activeNode.verdict}</span>}
                    {typeof activeNode.elapsedSeconds === "number" && <span>elapsed: {activeNode.elapsedSeconds}s</span>}
                  </div>
                )}
                {activeNode?.run_dir && (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "var(--saios-muted)", wordBreak: "break-all" }}>
                      run_dir: {activeNode.run_dir}
                    </div>
                    <button
                      type="button"
                      onClick={() => navigateWithContext("trace-replay", { dir: activeNode.run_dir! })}
                      className="saios-btn-ghost is-sm"
                    >
                      在 Trace Replay 回放 →
                    </button>
                  </div>
                )}
              </div>
              {traceData && (
                <div className="saios-subcard" style={{ flexDirection: "row", justifyContent: "space-between", padding: "7px 10px", fontSize: 11.5 }}>
                  <span>轮次：{traceData.rounds?.length ?? 0}</span>
                  <span>耗时：{typeof traceData.duration_seconds === "number" ? `${traceData.duration_seconds.toFixed(1)}s` : "—"}</span>
                  <span>Tokens：{traceData.tokens?.total ?? 0}</span>
                </div>
              )}
            </div>
          ) : inspectorTab === "Nodes" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 245, overflowY: "auto" }}>
              <div style={{ fontSize: 11, color: "var(--saios-muted)", display: "flex", justifyContent: "space-between" }}>
                <span>Pipeline: {activePipeline?.name || activePipeline?.id || "Runs 回退视图"} ({nodes.length} 个节点)</span>
                {activePipeline?.created_at && <span style={{ fontFamily: "var(--font-mono)" }}>{activePipeline.created_at}</span>}
              </div>
              {nodes.map((n, idx) => {
                const bucket = normalizeHarnessOutcomeBucket(n.status);
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => handleSelectNode(n)}
                    className={`saios-subcard is-clickable ${activeNode?.id === n.id ? "is-active" : ""}`}
                    style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "7px 10px", textAlign: "left" }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        #{idx + 1} {n.id} <span style={{ fontSize: 10.5, fontWeight: 400, color: "var(--saios-muted)" }}>({n.role || "node"})</span>
                      </div>
                      <div style={{ fontSize: 11, color: "var(--saios-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {n.deps?.length ? `deps: [${n.deps.join(", ")}] · ` : ""}{n.task || "DAG Step"}
                      </div>
                    </div>
                    <span className={`saios-tag ${bucket === "failed" ? "is-rose" : bucket === "done" ? "is-green" : "is-amber"}`}>{n.status || "ok"}</span>
                  </button>
                );
              })}
            </div>
          ) : inspectorTab === "Trace" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 7, maxHeight: 245, overflowY: "auto" }}>
              {traceData?.rounds?.length ? (
                traceData.rounds.map((r, idx) => (
                  <div key={r.n ?? idx} className="saios-subcard" style={{ padding: "8px 10px", gap: 4 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, fontWeight: 600 }}>
                      <span>Round {r.n ?? idx + 1} · {r.verdict || "ok"}</span>
                      <span style={{ fontFamily: "var(--font-mono)", color: "var(--saios-muted)" }}>
                        {typeof r.seconds === "number" ? `${r.seconds.toFixed(1)}s` : "—"}
                      </span>
                    </div>
                    {r.evidence?.slice(0, 4).map((ev, eIdx) => (
                      <div key={eIdx} style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "#b7c9e8", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        [{ev.tool || "cmd"}] {ev.command || ev.cmd || ev.summary || "step"}
                        {typeof ev.exit === "number" ? ` (exit=${ev.exit})` : ""}
                      </div>
                    ))}
                  </div>
                ))
              ) : (
                <div className="saios-subcard" style={{ padding: 12, fontSize: 12, color: "var(--saios-muted)" }}>
                  暂无 Trace 记录（{activeNode?.run_dir ? "当前 Run 尚未产出 rounds 数据" : "当前节点尚未关联 run_dir"}）。
                </div>
              )}
            </div>
          ) : inspectorTab === "Diff" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "var(--saios-muted)" }}>
                <span>
                  {typeof diffData === "object" && diffData && "round" in diffData && diffData.round
                    ? `Round ${diffData.round} · ${diffData.bytes ?? 0} bytes`
                    : `Round ${diffRound} Workspace Diff`}
                </span>
                {traceData?.rounds && traceData.rounds.length > 1 && (
                  <select
                    aria-label="选择 Diff 轮次"
                    value={diffRound}
                    onChange={(e) => setDiffRound(e.target.value)}
                    className="saios-select"
                    style={{ width: 105, height: 24, fontSize: 11 }}
                  >
                    {traceData.rounds.map((r, i) => {
                      const rn = String(r.n ?? i + 1);
                      return <option key={rn} value={rn}>Round {rn}</option>;
                    })}
                  </select>
                )}
              </div>
              <pre className="saios-code-box" style={{ margin: 0, maxHeight: 215, overflowY: "auto", fontSize: 11, whiteSpace: "pre-wrap" }}>
                {typeof diffData === "string"
                  ? diffData
                  : diffData?.diff || diffData?.patch || diffData?.error || diffData?.message || `暂无 Round ${diffRound} 工作区 Diff`}
              </pre>
            </div>
          ) : (
            <pre className="saios-code-box" style={{ margin: 0, maxHeight: 245, overflowY: "auto", fontSize: 11 }}>
              {JSON.stringify(
                { pipeline: activePipeline ?? null, node: activeNode ?? null, trace: traceData ?? null, diff: diffData ?? null },
                null,
                2,
              )}
            </pre>
          )}
        </section>
      </div>
    </div>
  );
}
