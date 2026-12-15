import { useCallback, useState } from "react";
import { Activity, Bot, Check, Pause, Play, Plus, RefreshCw, ShieldCheck, X, Zap } from "lucide-react";
import { type AgentOsOverview, type SystemMetrics, formatUnixTime, saiosRpc, useSaiosInit } from "../saios-api";

const SUPERVISION_LEVELS = ["Autonomous", "Monitored", "Supervised", "Manual"];

export function SaiosOperatorPage() {
  const [data, setData] = useState<AgentOsOverview | null>(null);
  const [sys, setSys] = useState<SystemMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState("learning-agent");
  const [aprAction, setAprAction] = useState("");
  const [aprRisk, setAprRisk] = useState("medium");
  const [showNewApr, setShowNewApr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    await Promise.allSettled([
      saiosRpc<AgentOsOverview>("saios_agent_os_overview")
        .then((ov) => {
          setData(ov);
          if (ov.agents.length) {
            setSelectedId((prev) => (ov.agents.some((a) => a.id === prev) ? prev : ov.agents[0].id));
          }
        })
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
      saiosRpc<SystemMetrics>("system_metrics")
        .then(setSys)
        .catch(() => {}),
    ]);
    setLoading(false);
  }, []);

  useSaiosInit(load);

  const agents = data?.agents ?? [];
  const active = agents.find((a) => a.id === selectedId) ?? agents[0];

  const handleSetSupervision = async (lvl: string) => {
    if (!active || busy) return;
    setBusy(true);
    try {
      setError("");
      const res = await saiosRpc<AgentOsOverview>("saios_agent_os_set_supervision", {
        agentId: active.id,
        supervision: lvl,
      });
      setData(res);
      setStatusMsg(`${active.name} 监督策略已更新为 ${lvl}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePause = async () => {
    if (!active || busy) return;
    setBusy(true);
    try {
      setError("");
      const res = await saiosRpc<AgentOsOverview>("saios_agent_os_set_supervision", {
        agentId: active.id,
        paused: !active.paused,
      });
      setData(res);
      setStatusMsg(active.paused ? `${active.name} 已恢复运行` : `${active.name} 已暂停接单`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitApproval = async () => {
    if (!active || busy) return;
    if (!aprAction.trim()) {
      setError("请输入待审批动作描述");
      return;
    }
    setBusy(true);
    try {
      setError("");
      const res = await saiosRpc<AgentOsOverview>("saios_agent_os_submit_approval", {
        agentId: active.id,
        action: aprAction.trim(),
        risk: aprRisk,
      });
      setData(res);
      setAprAction("");
      setShowNewApr(false);
      setStatusMsg("已创建策略边界审批工单");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleResolveApproval = async (approvalId: string, approved: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      setError("");
      const res = await saiosRpc<AgentOsOverview>("saios_agent_os_resolve_approval", {
        approvalId,
        approved,
      });
      setData(res);
      setStatusMsg(approved ? "已批准执行该动作" : "已拦截拒绝该动作");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1 }}>
      <div className="saios-panel" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "9px 14px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 16, fontSize: 12, flexWrap: "wrap" }}>
          <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
            Engine: <span className="saios-tag is-amber">{data?.dshConnected ? "DSH Connected" : "Local"}</span>
          </span>
          <span style={{ color: "var(--saios-muted)" }}>Harness Ledger: <strong style={{ color: "#dce7fc" }}>{data?.harnessRuns ?? 0} runs</strong></span>
          <span style={{ color: "var(--saios-muted)" }}>Loopback Boundary: <strong style={{ color: "var(--saios-emerald)" }}>Strict</strong></span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className={`saios-tag ${sys?.dsh.magpieOnline ? "is-green" : "is-amber"}`}>
            ● Magpie {sys?.dsh.magpieOnline ? "ON" : "OFF"} · Bridge {sys?.dsh.bridgeOnline ? "ON" : "OFF"}
          </span>
          <button type="button" onClick={() => void load()} className="saios-btn-ghost is-sm">
            <RefreshCw size={12} /> <ShieldCheck size={12} /> Operator ({agents.length})
          </button>
        </div>
      </div>

      {statusMsg && <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>✓ {statusMsg}</div>}
      {error && <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>⚠ {error}</div>}

      <div className="saios-cols-2-op">
        <div className="saios-stack">
          {loading && agents.length === 0 && (
            <div className="saios-panel" style={{ fontSize: 12.5, color: "var(--saios-muted)", alignItems: "center", padding: "26px 16px" }}>
              正在同步 Agent 监督台状态…
            </div>
          )}
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              onClick={() => setSelectedId(agent.id)}
              className={`saios-panel is-clickable ${active?.id === agent.id ? "is-active" : ""}`}
              style={{
                cursor: "pointer",
                textAlign: "left",
                borderColor: active?.id === agent.id ? "#60a5fa" : undefined,
                background: active?.id === agent.id ? "linear-gradient(155deg, rgb(24 52 110 / 92%), rgb(11 24 56 / 95%))" : undefined,
              }}
            >
              <div className="saios-panel-head">
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ width: 34, height: 34, borderRadius: 9, display: "grid", placeItems: "center", background: "rgb(46 229 157 / 14%)", border: "1px solid rgb(46 229 157 / 35%)", color: "var(--saios-emerald)" }}>
                    <Bot size={17} />
                  </div>
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: "#fff" }}>{agent.name}</div>
                    <div style={{ display: "flex", gap: 5, marginTop: 3 }}>
                      <span className={`saios-tag ${agent.status === "Active" ? "is-green" : "is-amber"}`}>{agent.status}</span>
                      <span className="saios-tag">{agent.supervision}</span>
                    </div>
                  </div>
                </div>
                <span className="saios-tag">{agent.level}</span>
              </div>

              <div>
                <div className="saios-field-label"><span>Health</span><strong>{agent.health}%</strong></div>
                <div className="saios-progress-track">
                  <div style={{ width: `${agent.health}%`, height: "100%", borderRadius: 9999, background: "linear-gradient(90deg,#10b981,#34d399)" }} />
                </div>
              </div>

              <div className="saios-grid-3" style={{ textAlign: "center", paddingTop: 2 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: "#fff" }}>{agent.executed}</div>
                  <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>Executed</div>
                </div>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: "var(--saios-emerald)" }}>{agent.approved}</div>
                  <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>Approved</div>
                </div>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: "var(--saios-rose)" }}>{agent.denied}</div>
                  <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>Denied</div>
                </div>
              </div>

              <div style={{ fontSize: 11, color: "var(--saios-muted)", borderTop: "1px solid rgb(92 135 209 / 16%)", paddingTop: 7 }}>
                {agent.role}
              </div>
            </button>
          ))}
        </div>

        <div className="saios-stack">
          <section className="saios-panel" style={{ padding: "12px 16px", gap: 10 }}>
            <div className="saios-panel-head">
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "var(--saios-amber)" }}>
                ⓘ Pending Approvals ({data?.pendingApprovals.length ?? 0})
              </span>
              <button type="button" onClick={() => setShowNewApr((v) => !v)} className="saios-btn-ghost is-sm">
                <Plus size={12} /> 发起边界审批单
              </button>
            </div>
            {showNewApr && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input
                  value={aprAction}
                  onChange={(e) => setAprAction(e.target.value)}
                  placeholder="高风险动作描述（如：批量覆写工作区代码）"
                  className="saios-input"
                  style={{ flex: 1, minWidth: 200 }}
                />
                <select value={aprRisk} onChange={(e) => setAprRisk(e.target.value)} className="saios-select" style={{ width: 110 }}>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                </select>
                <button type="button" disabled={busy} onClick={() => void handleSubmitApproval()} className="saios-btn-primary is-sm">{busy ? "提交中…" : "提交审批"}</button>
              </div>
            )}
            {(data?.pendingApprovals ?? []).length === 0 ? (
              <div style={{ textAlign: "center", padding: "8px 0", fontSize: 12, color: "var(--saios-muted)" }}>
                当前策略边界清晰，无阻塞人工审批项
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 7, maxHeight: 170, overflowY: "auto" }}>
                {(data?.pendingApprovals ?? []).map((apr) => (
                  <div key={apr.id} className="saios-subcard" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: "#fff" }}>{apr.action}</div>
                      <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                        {apr.agentId} · 风险 {apr.risk} · {formatUnixTime(apr.createdAt)}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button type="button" disabled={busy} onClick={() => void handleResolveApproval(apr.id, true)} className="saios-btn-primary is-sm">
                        <Check size={11} /> 批准
                      </button>
                      <button type="button" disabled={busy} onClick={() => void handleResolveApproval(apr.id, false)} className="saios-btn-ghost is-sm is-danger">
                        <X size={11} /> 拒绝
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {active && (
            <section className="saios-panel" style={{ flex: 1, gap: 14 }}>
              <div className="saios-panel-head">
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <div style={{ width: 42, height: 42, borderRadius: 11, display: "grid", placeItems: "center", background: "rgb(46 229 157 / 16%)", border: "1px solid rgb(46 229 157 / 40%)", color: "var(--saios-emerald)" }}>
                    <Bot size={20} />
                  </div>
                  <div>
                    <div style={{ fontSize: 17, fontWeight: 750, color: "#fff" }}>{active.name}</div>
                    <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                      <span className="saios-tag is-green">{active.status}</span>
                      <span className="saios-tag">{active.supervision}</span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleTogglePause()}
                  className="saios-btn-ghost is-sm"
                  style={{ borderColor: "rgb(255 191 82 / 40%)", color: "#ffd98a" }}
                >
                  {active.paused ? <Play size={12} /> : <Pause size={12} />} {active.paused ? "Resume" : "Pause"}
                </button>
              </div>

              <div className="saios-subcard" style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: "8px 12px", fontSize: 12 }}>
                <span style={{ color: "var(--saios-muted)" }}>Assigned Mission:</span>
                <strong style={{ color: "#60a5fa", fontFamily: "var(--font-mono)" }}>{active.mission}</strong>
              </div>

              <div className="saios-grid-2" style={{ gap: 10 }}>
                <div className="saios-subcard">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--saios-emerald)" }}>
                    <Activity size={13} /> Health
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 750 }}>{active.health}%</div>
                  <div className="saios-progress-track">
                    <div style={{ width: `${active.health}%`, height: "100%", borderRadius: 9999, background: "linear-gradient(90deg,#10b981,#34d399)" }} />
                  </div>
                </div>
                <div className="saios-subcard">
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, color: "var(--saios-amber)" }}>
                    <Zap size={13} /> Gateway Latency
                  </div>
                  <div style={{ fontSize: 22, fontWeight: 750 }}>{active.latencyMs}ms</div>
                  <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>Measured loopback</div>
                </div>
              </div>

              <div>
                <div className="saios-field-label"><span>👁 Supervision Level（持久保存策略）</span></div>
                <div className="saios-grid-4" style={{ gap: 8 }}>
                  {SUPERVISION_LEVELS.map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSetSupervision(lvl)}
                      className={`saios-subcard is-clickable ${active.supervision === lvl ? "is-active" : ""}`}
                      style={{
                        alignItems: "center",
                        padding: "9px 8px",
                        fontSize: 12,
                        fontWeight: 600,
                        borderColor: active.supervision === lvl ? "var(--saios-emerald)" : undefined,
                        background: active.supervision === lvl ? "rgb(16 140 96 / 24%)" : undefined,
                        color: active.supervision === lvl ? "#7ff5c5" : undefined,
                      }}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="saios-subcard" style={{ gap: 8, marginTop: "auto" }}>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: "#fff" }}>🛡 Constraints</div>
                {[
                  ["Autonomy Level", active.level],
                  ["Max Actions/Min", String(active.maxActionsPerMin)],
                  ["Requires Approval", active.supervision === "Supervised" || active.supervision === "Manual" ? "Yes" : "No"],
                ].map(([k, v]) => (
                  <div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, borderTop: "1px solid rgb(92 135 209 / 14%)", paddingTop: 6 }}>
                    <span style={{ color: "var(--saios-muted)" }}>{k}</span>
                    <strong>{v}</strong>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
