import { useCallback, useEffect, useState } from "react";
import { Clock3, Cpu, Layers, Play, RefreshCw } from "lucide-react";
import {
  type DshSessionEntry,
  type SystemMetrics,
  formatBytes,
  formatUnixTime,
  navigateWithContext,
  normalizeHarnessOutcomeBucket,
  saiosRpc,
  useSaiosInit,
} from "../saios-api";

export function SaiosRuntimePage() {
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessions, setSessions] = useState<DshSessionEntry[]>([]);
  const [scorecard, setScorecard] = useState<Record<string, unknown> | null>(null);
  const [runs, setRuns] = useState<{ dir: string; goal?: string; task?: string; outcome?: string; rounds?: number }[]>([]);
  const [engineStatus, setEngineStatus] = useState<{ stopped?: boolean; running?: string | null; queued?: number } | null>(null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  const loadAll = useCallback(async () => {
    setError("");
    const tasks = [
      saiosRpc<SystemMetrics>("system_metrics")
        .then((sys) => {
          setMetrics(sys);
          setLoading(false);
        })
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
      saiosRpc<{ total: number; items: DshSessionEntry[] }>("dsh_sessions_list", { limit: 30 })
        .then((sessData) => setSessions(sessData.items ?? []))
        .catch(() => {}),
      saiosRpc<typeof engineStatus>("engine_status")
        .then(setEngineStatus)
        .catch(() => {}),
      saiosRpc<{ runs: typeof runs }>("engine_runs", { query: "limit=15" })
        .then((runsRes) => setRuns(runsRes.runs ?? []))
        .catch(() => {}),
      saiosRpc<Record<string, unknown>>("engine_scorecard")
        .then(setScorecard)
        .catch(() => {}),
    ];
    await Promise.allSettled(tasks);
    setLoading(false);
  }, []);

  useSaiosInit(loadAll);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void saiosRpc<SystemMetrics>("system_metrics").then(setMetrics).catch(() => {});
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  const handleToggleEngine = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setError("");
      const cmd = engineStatus?.stopped ? "engine_start_engine" : "engine_shutdown";
      await saiosRpc(cmd);
      setStatusMsg(engineStatus?.stopped ? "Embedded Engine 已恢复运行" : "Embedded Engine 已暂停接单");
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleBootDshWeb = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setError("");
      const res = await saiosRpc<{ message: string }>("dsh_web_ensure");
      setStatusMsg(res.message);
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const passRate = Number(scorecard?.pass_rate ?? scorecard?.passRate ?? 0);
  const avgRounds = Number(scorecard?.avg_rounds ?? scorecard?.avgRounds ?? 0);
  const filteredSessions = sessions.filter(
    (s) =>
      !filter.trim() ||
      s.workspaceName.toLowerCase().includes(filter.toLowerCase()) ||
      s.id.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-cols-2-rail" style={{ gridTemplateColumns: "minmax(0, 1.15fr) minmax(0, 1fr)" }}>
        <section className="saios-hero-banner" style={{ minHeight: 120, padding: "18px 22px" }}>
          <div>
            <h1 className="saios-page-title" style={{ fontSize: 25 }}>saiOS · DSH & Harness Runtime</h1>
            <p className="saios-page-subtitle">
              真实监控 DeepSeek Harness 会话、Magpie 3425 网关与嵌入式 Harness 引擎
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button type="button" disabled={busy} onClick={() => void handleBootDshWeb()} className="saios-btn-primary is-sm">
                <Play size={12} /> {metrics?.dsh.dshWebOnline ? "DSH Web 运行中 (3080)" : "启动 DSH Web (3080)"}
              </button>
              <button type="button" disabled={busy} onClick={() => void handleToggleEngine()} className="saios-btn-ghost is-sm">
                {engineStatus?.stopped ? "启动 Embedded Engine" : "暂停 Engine"}
              </button>
              <button type="button" onClick={() => void loadAll()} className="saios-btn-ghost is-sm">
                <RefreshCw size={12} /> 刷新
              </button>
            </div>
          </div>
          <img src="/home/studio-orb.webp" alt="AGI Runtime" className="saios-hero-art" style={{ width: 118, height: 90 }} />
        </section>

        <div className="saios-grid-4" style={{ gap: 10 }}>
          {[
            { label: "CPU 负载", val: metrics ? `${metrics.cpuPercent.toFixed(1)}%` : loading ? "同步中" : "—", sub: metrics?.arch || "x64", color: "var(--saios-cyan)" },
            { label: "DSH 会话", val: metrics ? String(metrics.dsh.sessionsCount) : loading ? "…" : "0", sub: `${metrics?.dsh.skillsCount ?? 0} 个技能`, color: "var(--saios-emerald)" },
            {
              label: "Harness 通过",
              val: passRate > 0 ? `${(passRate * 100).toFixed(1)}%` : !scorecard && loading ? "统计中" : `${runs.length} 单`,
              sub: avgRounds > 0 ? `均值 ${avgRounds.toFixed(1)} 轮` : "真实账本",
              color: "#60a5fa",
            },
            { label: "内存使用", val: metrics ? `${metrics.memoryPercent}%` : loading ? "同步中" : "—", sub: metrics ? formatBytes(metrics.memoryUsedBytes) : "", color: "#a78bfa" },
          ].map((k) => (
            <div key={k.label} className="saios-panel" style={{ padding: "14px 12px", justifyContent: "space-between" }}>
              <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>{k.label}</div>
              <div style={{ fontSize: 21, fontWeight: 750, color: "#fff" }}>{k.val}</div>
              <div style={{ fontSize: 11, color: k.color }}>{k.sub}</div>
            </div>
          ))}
        </div>
      </div>

      {statusMsg && <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>✓ {statusMsg}</div>}
      {error && <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>⚠ {error}</div>}

      <div className="saios-cols-2-rail" style={{ gridTemplateColumns: "minmax(0, 1fr) 340px" }}>
        <div className="saios-stack">
          <section className="saios-panel">
            <div className="saios-panel-head">
              <h2 className="saios-panel-title"><Layers size={14} /> 本地 DSH 历史工作区会话 ({loading && sessions.length === 0 ? "…" : filteredSessions.length})</h2>
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="筛选工作区或 Session ID…"
                className="saios-input"
                style={{ width: 220, height: 28, fontSize: 11.5 }}
              />
            </div>
            <div style={{ overflowX: "auto", maxHeight: 300, overflowY: "auto" }}>
              <table className="saios-table">
                <thead>
                  <tr>
                    <th>工作区路径</th>
                    <th>Session ID</th>
                    <th>格式</th>
                    <th>大小</th>
                    <th>最近活跃</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.length > 0 && filteredSessions.length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ textAlign: "center", padding: "16px 12px" }}>
                        <span style={{ color: "var(--saios-muted)", marginRight: 10 }}>未找到匹配的 DSH 会话</span>
                        <button type="button" onClick={() => setFilter("")} className="saios-btn-ghost is-sm">
                          清空筛选
                        </button>
                      </td>
                    </tr>
                  )}
                  {filteredSessions.slice(0, 18).map((s) => (
                    <tr key={`${s.workspaceSlug}-${s.id}`}>
                      <td style={{ fontWeight: 600 }}>{s.workspaceName}</td>
                      <td style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>{s.id.slice(0, 14)}…</td>
                      <td><span className="saios-tag is-cyan">{s.format}</span></td>
                      <td>{formatBytes(s.bytes)}</td>
                      <td style={{ color: "var(--saios-muted)" }}>{formatUnixTime(s.modifiedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="saios-panel">
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">Harness Engine 最近运行记录 ({loading && runs.length === 0 ? "…" : runs.length})</h2>
              <span className={`saios-tag ${engineStatus?.stopped ? "is-amber" : "is-green"}`}>
                {engineStatus?.stopped ? "Stopped" : "Active"} · 排队 {engineStatus?.queued ?? 0}
              </span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" }}>
              {runs.map((r) => {
                const bucket = normalizeHarnessOutcomeBucket(r.outcome);
                return (
                  <button
                    key={r.dir}
                    type="button"
                    onClick={() => navigateWithContext("trace-replay", { dir: r.dir })}
                    className="saios-subcard is-clickable"
                    style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {r.goal || r.task || r.dir.split(/[\\/]/).pop()}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--saios-muted)", fontFamily: "var(--font-mono)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {r.dir}
                      </div>
                    </div>
                    <span className={`saios-tag ${bucket === "failed" ? "is-rose" : bucket === "done" ? "is-green" : "is-amber"}`}>
                      {r.outcome || "running"} · {r.rounds ?? 0}r →
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        <aside className="saios-stack">
          <section className="saios-panel">
            <div className="saios-panel-head">
              <h2 className="saios-panel-title"><Cpu size={14} /> 宿主机与服务探活</h2>
            </div>
            {[
              { name: "Magpie LLM Gateway (3425)", online: Boolean(metrics?.dsh.magpieOnline), desc: metrics?.dsh.magpieUrl || "" },
              { name: "YunZhang Media Bridge (8792)", online: Boolean(metrics?.dsh.bridgeOnline), desc: metrics?.dsh.bridgeUrl || "" },
              { name: "DSH Web UI (3080)", online: Boolean(metrics?.dsh.dshWebOnline), desc: metrics?.dsh.dshWebUrl || "" },
              { name: "DSH SDK Binary", online: Boolean(metrics?.dsh.runtimeExe), desc: metrics?.dsh.runtimeExe ? "已部署" : "未找到" },
            ].map((svc) => (
              <div key={svc.name} className="saios-subcard" style={{ gap: 4 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
                  <strong>{svc.name}</strong>
                  <span style={{ color: svc.online ? "var(--saios-emerald)" : "var(--saios-muted)" }}>
                    {svc.online ? "● 在线" : "○ 未启动"}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: "var(--saios-muted)", fontFamily: "var(--font-mono)" }}>{svc.desc}</div>
              </div>
            ))}
          </section>

          <section className="saios-panel">
            <h2 className="saios-panel-title"><Clock3 size={14} /> 资源实时水位</h2>
            <div>
              <div className="saios-field-label"><span>CPU</span><strong>{metrics ? `${metrics.cpuPercent.toFixed(1)}%` : "—"}</strong></div>
              <div className="saios-progress-track"><div className="saios-progress-fill" style={{ width: `${metrics?.cpuPercent ?? 0}%` }} /></div>
            </div>
            <div>
              <div className="saios-field-label"><span>内存</span><strong>{metrics ? `${metrics.memoryPercent}%` : "—"}</strong></div>
              <div className="saios-progress-track"><div className="saios-progress-fill" style={{ width: `${metrics?.memoryPercent ?? 0}%` }} /></div>
            </div>
            <div>
              <div className="saios-field-label"><span>工作区磁盘</span><strong>{metrics ? `${metrics.diskPercent}%` : "—"}</strong></div>
              <div className="saios-progress-track"><div className="saios-progress-fill" style={{ width: `${metrics?.diskPercent ?? 0}%` }} /></div>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
