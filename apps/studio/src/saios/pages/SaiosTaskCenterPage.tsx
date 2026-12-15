import { useCallback, useEffect, useState } from "react";
import { Play, RefreshCw, RotateCcw, Square, X } from "lucide-react";
import {
  type JobRecord,
  type SystemMetrics,
  formatUnixTime,
  normalizeHarnessOutcomeBucket,
  navigateSaios,
  navigateWithContext,
  saiosAssetUrl,
  saiosRpc,
  useSaiosInit,
} from "../saios-api";

interface DialogueRunSummary {
  runId: string;
  threadId: string;
  status: string;
  intent?: string;
  createdAt?: number;
  checkpoints?: string[];
  artifacts?: { title?: string; workKey?: string }[];
  task?: { kind?: string; status?: string } | null;
  projectId?: string | null;
  workKey?: string | null;
  error?: string | null;
}

interface EngineRunsResp {
  runs?: {
    dir: string;
    task?: string;
    goal?: string;
    outcome?: string;
    rounds?: number;
    label?: string;
    labels?: string[];
    workspace_path?: string;
    model?: string;
    mtime?: number;
    created_at?: string;
    purpose?: string;
  }[];
  running?: string | null;
}

function extractProjectGroup(r: NonNullable<EngineRunsResp["runs"]>[number]): string {
  const projLabel = (r.labels ?? []).find((l) => l.startsWith("project:"));
  if (projLabel) return projLabel.slice("project:".length).trim() || "未命名项目";
  if (r.workspace_path) {
    const seg = r.workspace_path.split(/[\\/]/).filter(Boolean).pop();
    if (seg) return seg;
  }
  if (r.label) return r.label;
  return "默认工作区";
}

export function SaiosTaskCenterPage() {
  const [tab, setTab] = useState<"running" | "done" | "failed">("done");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [engineRuns, setEngineRuns] = useState<EngineRunsResp["runs"]>([]);
  const [dialogueRuns, setDialogueRuns] = useState<DialogueRunSummary[]>([]);
  const [engineStopped, setEngineStopped] = useState(false);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");
  // 问题 11：受控轮询——有活跃任务时 3s，空闲 10s；页面隐藏时暂停；显示最后更新时间。
  const [lastUpdated, setLastUpdated] = useState(0);

  const loadAll = useCallback(async () => {
    try {
      const [jList, runsData, sys, eng, dlg] = await Promise.all([
        saiosRpc<JobRecord[]>("poll_jobs"),
        saiosRpc<EngineRunsResp>("engine_runs", { query: "limit=30" }),
        saiosRpc<SystemMetrics>("system_metrics"),
        saiosRpc<{ stopped?: boolean }>("engine_status").catch(() => ({ stopped: false })),
        saiosRpc<{ runs?: DialogueRunSummary[] }>("saios_dialogue_runs_list", {}).catch(() => ({ runs: [] })),
      ]);
      setError("");
      setJobs(jList ?? []);
      setEngineRuns(runsData?.runs ?? []);
      setDialogueRuns((dlg?.runs ?? []).slice(-40).reverse());
      setMetrics(sys);
      setEngineStopped(Boolean(eng?.stopped));
      setLastUpdated(Date.now());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loading = useSaiosInit(loadAll);

  const hasActive = jobs.some((j) => j.status === "排队中" || j.status === "运行中");

  // 问题 11：定时自刷新。有活跃任务 3s 一拍，空闲 10s 一拍；
  // 标签页隐藏（document.hidden）时暂停，回前台立即刷一次。
  useEffect(() => {
    if (document.hidden) return;
    const interval = window.setInterval(() => void loadAll(), hasActive ? 3000 : 10_000);
    const onVisible = () => {
      if (!document.hidden) void loadAll();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadAll, hasActive]);

  const unified = [
    ...dialogueRuns
      .filter((r) => Boolean(r.task) || (r.artifacts?.length ?? 0) > 0 || r.status === "failed" || r.status === "running")
      .map((r) => {
        const done = ["artifact_verified", "artifact_saved", "completed", "adopted", "reply_only"].includes(r.status);
        const failed = ["failed", "cancelled", "reconcile_pending"].includes(r.status);
        const bucket = done ? ("done" as const) : failed ? ("failed" as const) : ("running" as const);
        const kind = r.task?.kind || r.intent || "对话任务";
        const artifactLabel = r.artifacts?.[0]?.title;
        return {
          id: r.runId,
          source: "对话中枢",
          projectGroup: "对话中枢",
          title: artifactLabel || kind,
          rawStatus: r.status,
          bucket,
          detail: `对话中枢 · ${r.status}${artifactLabel ? ` · ${artifactLabel}` : ""}${r.checkpoints?.length ? ` · ${r.checkpoints.length} 检查点` : ""}${r.error ? ` · ${r.error.slice(0, 60)}` : ""}`,
          img: "/home/studio-orb.webp",
          dir: "",
          threadId: r.threadId,
        };
      }),
    ...jobs.map((j) => ({
      id: j.id,
      source: "生图队列",
      projectGroup: "视觉生图队列",
      title: j.prompt,
      rawStatus: j.status,
      bucket:
        j.status === "排队中" || j.status === "运行中"
          ? ("running" as const)
          : j.status === "完成"
            ? ("done" as const)
            : ("failed" as const),
      detail: `${j.ratio} · ${j.createdAt}${j.message ? ` · ${j.message}` : ""}`,
      img: j.resultPath ? saiosAssetUrl(j.resultPath) : "/home/castle.webp",
      dir: "",
      threadId: "",
    })),
    ...(engineRuns ?? []).map((r) => {
      const oc = r.outcome || "running";
      const bucket = normalizeHarnessOutcomeBucket(oc);
      const projectGroup = extractProjectGroup(r);
      const extraLabels = (r.labels ?? []).filter((l) => l && !l.startsWith("category:") && !l.startsWith("project:"));
      const ctxTag =
        (extraLabels.length > 0 ? extraLabels.slice(0, 2).join(" / ") : "") ||
        r.label ||
        r.workspace_path?.split(/[\\/]/).filter(Boolean).pop() ||
        r.dir.split(/[\\/]/).pop()?.slice(-8) ||
        "harness";
      const modelTag = r.model ? ` · ${r.model}` : "";
      const timeTag =
        typeof r.mtime === "number" && r.mtime > 0
          ? ` · ${formatUnixTime(r.mtime)}`
          : r.created_at
            ? ` · ${r.created_at}`
            : "";
      return {
        id: r.dir,
        source: "Harness 引擎",
        projectGroup,
        title: r.goal || r.task || r.dir.split(/[\\/]/).pop() || "Harness Run",
        rawStatus: oc,
        bucket,
        detail: `${ctxTag}${modelTag} · ${r.rounds ?? 0} rounds · ${oc}${timeTag}`,
        img: "/home/studio-orb.webp",
        dir: r.dir,
        threadId: "",
      };
    }),
  ];

  const projectGroups = Array.from(
    unified.reduce((map, item) => {
      map.set(item.projectGroup, (map.get(item.projectGroup) ?? 0) + 1);
      return map;
    }, new Map<string, number>()),
  );
  const projectScoped = projectFilter === "all" ? unified : unified.filter((t) => t.projectGroup === projectFilter);
  const runningCnt = projectScoped.filter((t) => t.bucket === "running").length;
  const doneCnt = projectScoped.filter((t) => t.bucket === "done").length;
  const failedCnt = projectScoped.filter((t) => t.bucket === "failed").length;
  const shown = projectScoped.filter((t) => t.bucket === tab);
  const totalCnt = projectScoped.length;
  const successRate = totalCnt > 0 ? Math.round((doneCnt / totalCnt) * 100) : 100;

  const handleCancel = async (item: (typeof unified)[0]) => {
    try {
      if (item.source === "生图队列") {
        await saiosRpc("cancel_job", { id: item.id });
      } else {
        await saiosRpc("engine_cancel", { body: { dir: item.dir } });
      }
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleResumeRun = async (dir: string) => {
    try {
      setError("");
      await saiosRpc("engine_resume", { body: { dir } });
      setStatusMsg("Harness 任务已重新入队恢复运行");
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleToggleEngine = async () => {
    try {
      setError("");
      await saiosRpc(engineStopped ? "engine_start_engine" : "engine_shutdown");
      setStatusMsg(engineStopped ? "Embedded Engine 已恢复接单" : "Embedded Engine 已暂停接单");
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1 }}>
      <div className="saios-page-head">
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <h1 className="saios-page-title">任务中心</h1>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" onClick={() => setTab("running")} className={`saios-pill ${tab === "running" ? "is-active" : ""}`}>
                进行中 {runningCnt}
              </button>
              <button type="button" onClick={() => setTab("done")} className={`saios-pill ${tab === "done" ? "is-active" : ""}`}>
                已完成 {doneCnt}
              </button>
              <button type="button" onClick={() => setTab("failed")} className={`saios-pill ${tab === "failed" ? "is-active" : ""}`}>
                失败/取消 {failedCnt}
              </button>
            </div>
          </div>
          <p className="saios-page-subtitle">实时聚合本地生图队列、Harness-rs 引擎与对话中枢任务账本</p>
        </div>
        <button type="button" onClick={() => void loadAll()} className="saios-btn-ghost is-sm">
          <RefreshCw size={12} /> 刷新账本
        </button>
      </div>

      {statusMsg && (
        <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>
          ✓ {statusMsg}
        </div>
      )}
      {error && (
        <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>
          ⚠ {error}
        </div>
      )}

      <div className="saios-cols-2-even">
        <section className="saios-panel" style={{ justifyContent: "space-between" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">⚡ 任务列表 ({loading && shown.length === 0 ? "…" : shown.length})</h2>
              <span style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
                共 {totalCnt} 条{lastUpdated ? ` · 更新于 ${formatUnixTime(Math.floor(lastUpdated / 1000))}` : ""}
              </span>
            </div>
            {projectGroups.length > 1 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() => setProjectFilter("all")}
                  className={`saios-pill ${projectFilter === "all" ? "is-active" : ""}`}
                >
                  全部项目 ({unified.length})
                </button>
                {projectGroups.map(([groupName, count]) => (
                  <button
                    key={groupName}
                    type="button"
                    onClick={() => setProjectFilter(groupName)}
                    className={`saios-pill ${projectFilter === groupName ? "is-active" : ""}`}
                  >
                    {groupName} ({count})
                  </button>
                ))}
              </div>
            )}
            {shown.length === 0 ? (
              <div className="saios-subcard" style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                当前分类暂无任务记录。
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 460, overflowY: "auto" }}>
                {shown.slice(0, 20).map((t) => (
                  <div key={t.id} className="saios-subcard" style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                    <div className="saios-thumb" style={{ width: 58, height: 48, flexShrink: 0 }}>
                      <img src={t.img} alt={t.title} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                          {t.title}
                        </span>
                        <span className="saios-tag">{t.source}</span>
                      </div>
                      <div style={{ fontSize: 11, color: "var(--saios-muted)", marginTop: 3 }}>{t.detail}</div>
                    </div>
                    {t.bucket === "running" && (
                      <button
                        type="button"
                        aria-label="取消任务"
                        onClick={() => void handleCancel(t)}
                        className="saios-btn-ghost is-icon is-danger"
                      >
                        <X size={13} />
                      </button>
                    )}
                    {t.bucket === "failed" && t.source === "Harness 引擎" && t.dir && (
                      <button
                        type="button"
                        aria-label="恢复运行"
                        onClick={() => void handleResumeRun(t.dir)}
                        className="saios-btn-ghost is-sm"
                      >
                        <RotateCcw size={12} /> 恢复
                      </button>
                    )}
                    {t.source === "对话中枢" && t.threadId && (
                      <button
                        type="button"
                        onClick={() => {
                          navigateWithContext("dialogue", { sessionId: t.threadId });
                          navigateSaios("dialogue");
                        }}
                        className="saios-btn-ghost is-sm"
                      >
                        进入对话 →
                      </button>
                    )}
                    {t.source === "Harness 引擎" && t.dir && (
                      <button
                        type="button"
                        onClick={() => navigateWithContext("trace-replay", { dir: t.dir! })}
                        className="saios-btn-ghost is-sm"
                        title="在 Trace Replay 查看轮次与验收轨迹"
                      >
                        轨迹 →
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <aside className="saios-panel" style={{ justifyContent: "space-between" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">📊 真实运行统计</h2>
              <span className="saios-pill">实时采样</span>
            </div>
            <div className="saios-grid-2" style={{ gap: 10 }}>
              {[
                { label: "进行中", val: String(runningCnt), sub: "当前活跃队列", color: "var(--saios-cyan)" },
                {
                  label: "已完成",
                  val: String(doneCnt),
                  sub: `共 ${projectScoped.filter((t) => t.source === "Harness 引擎").length} 条 Harness 单`,
                  color: "var(--saios-emerald)",
                },
                { label: "通过/完成率", val: `${successRate}%`, sub: `失败/取消 ${failedCnt} 条`, color: "var(--saios-emerald)" },
                { label: "模型网关", val: metrics?.dsh.magpieOnline ? "在线" : "离线", sub: `端口 3425`, color: "#90b7ff" },
              ].map((kpi) => (
                <div key={kpi.label} className="saios-subcard">
                  <div style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>{kpi.label}</div>
                  <div style={{ fontSize: 22, fontWeight: 750, color: "#fff" }}>{kpi.val}</div>
                  <div style={{ fontSize: 11, color: kpi.color }}>{kpi.sub}</div>
                </div>
              ))}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700 }}>宿主机算力占用</div>
              <div>
                <div className="saios-field-label"><span>CPU</span><strong>{metrics ? `${Math.round(metrics.cpuPercent)}%` : "—"}</strong></div>
                <div className="saios-progress-track"><div className="saios-progress-fill" style={{ width: `${Math.min(100, metrics?.cpuPercent ?? 0)}%` }} /></div>
              </div>
              <div>
                <div className="saios-field-label"><span>内存</span><strong>{metrics ? `${metrics.memoryPercent}%` : "—"}</strong></div>
                <div className="saios-progress-track"><div className="saios-progress-fill" style={{ width: `${Math.min(100, metrics?.memoryPercent ?? 0)}%` }} /></div>
              </div>
              <div>
                <div className="saios-field-label"><span>磁盘</span><strong>{metrics ? `${metrics.diskPercent}%` : "—"}</strong></div>
                <div className="saios-progress-track"><div className="saios-progress-fill" style={{ width: `${Math.min(100, metrics?.diskPercent ?? 0)}%` }} /></div>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleToggleEngine()}
            className={`saios-btn-ghost is-sm ${engineStopped ? "" : "is-danger"}`}
          >
            {engineStopped ? <Play size={12} /> : <Square size={12} />}
            {engineStopped ? "恢复 Embedded Engine 接单" : "暂停 Embedded Engine 接单"}
          </button>
        </aside>
      </div>
    </div>
  );
}
