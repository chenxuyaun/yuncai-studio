import { useCallback, useState } from "react";
import { AlertTriangle, CheckCircle2, Database, FileEdit, RefreshCw, Search } from "lucide-react";
import { type McpGovernanceData, formatCompactCount, formatUnixTime, saiosRpc, useSaiosInit } from "../saios-api";

export function SaiosMcpToolsPage() {
  const [data, setData] = useState<McpGovernanceData | null>(null);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [riskFilter, setRiskFilter] = useState("all");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await saiosRpc<McpGovernanceData>("dsh_mcp_governance");
      setError("");
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loading = useSaiosInit(load);

  const handleToggle = async (toolName: string, currentEnabled: boolean) => {
    try {
      const updated = await saiosRpc<McpGovernanceData>("dsh_mcp_toggle", {
        toolName,
        enabled: !currentEnabled,
      });
      setData(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const rows = data?.tools ?? [];
  const filtered = rows.filter((r) => {
    const matchQ =
      !query.trim() ||
      r.name.toLowerCase().includes(query.toLowerCase()) ||
      r.server.toLowerCase().includes(query.toLowerCase());
    const matchT = typeFilter === "all" || r.type === typeFilter;
    const matchR = riskFilter === "all" || r.riskLevel === riskFilter;
    return matchQ && matchT && matchR;
  });

  const s = data?.summary;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-page-head">
        <div>
          <div style={{ fontSize: 11.5, color: "#7ea8ff", marginBottom: 4 }}>DSH Tool Normalizer › MCP Governance</div>
          <h1 className="saios-page-title">MCP 工具治理 · MCP Tools</h1>
          <p className="saios-page-subtitle">
            直连 <code>~/.dsh/tool-normalizer-summary.json</code> 审计账本（拦截 {s?.totalIntercepted ?? 0} 次 · 自愈成功 {s?.healedSuccess ?? 0} 次）
          </p>
        </div>
        <div className="saios-head-actions">
          <span className="saios-tag is-cyan">Tokens Saved: {formatCompactCount(s?.estimatedTokensSaved ?? 0)}</span>
          <button type="button" onClick={() => void load()} className="saios-btn-ghost is-sm">
            <RefreshCw size={12} /> 刷新审计
          </button>
        </div>
      </div>

      {error && <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>⚠ {error}</div>}

      <div className="saios-grid-4">
        {[
          { label: "Total Tools", val: String(s?.totalTools ?? 0), icon: Database, tone: "#60a5fa", bg: "rgb(59 130 246 / 14%)" },
          { label: "Enabled Tools", val: String(s?.enabledTools ?? 0), icon: CheckCircle2, tone: "var(--saios-emerald)", bg: "rgb(16 185 129 / 14%)" },
          { label: "High Risk Tools", val: String(s?.highRiskTools ?? 0), icon: AlertTriangle, tone: "var(--saios-rose)", bg: "rgb(244 63 94 / 14%)" },
          { label: "Write / Exec Tools", val: String(s?.writeOrExecTools ?? 0), icon: FileEdit, tone: "var(--saios-amber)", bg: "rgb(245 158 11 / 14%)" },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <div key={kpi.label} className="saios-panel" style={{ flexDirection: "row", alignItems: "center", gap: 14, padding: "14px 16px" }}>
              <div style={{ width: 42, height: 42, borderRadius: 11, display: "grid", placeItems: "center", background: kpi.bg, color: kpi.tone, border: `1px solid ${kpi.tone}44` }}>
                <Icon size={19} />
              </div>
              <div>
                <div style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>{kpi.label}</div>
                <div style={{ fontSize: 22, fontWeight: 750, color: "#fff" }}>{kpi.val}</div>
              </div>
            </div>
          );
        })}
      </div>

      <section className="saios-panel">
        <div className="saios-panel-head" style={{ flexWrap: "wrap" }}>
          <h2 className="saios-panel-title" style={{ fontSize: 16 }}>
            Tools & Normalizer Policies ({loading && filtered.length === 0 ? "…" : filtered.length})
          </h2>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <div style={{ position: "relative", width: 220 }}>
              <Search size={13} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--saios-muted)" }} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tools..." className="saios-input" style={{ paddingLeft: 30, height: 32 }} />
            </div>
            <select aria-label="按类型过滤" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="saios-select" style={{ width: 120, height: 32 }}>
              <option value="all">All Types</option>
              <option value="read">read</option>
              <option value="write">write</option>
              <option value="exec">exec</option>
              <option value="network">network</option>
              <option value="memory">memory</option>
              <option value="agent">agent</option>
            </select>
            <select aria-label="按风险过滤" value={riskFilter} onChange={(e) => setRiskFilter(e.target.value)} className="saios-select" style={{ width: 130, height: 32 }}>
              <option value="all">All Risk Levels</option>
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
            </select>
          </div>
        </div>

        <div style={{ overflowX: "auto", maxHeight: 380, overflowY: "auto" }}>
          <table className="saios-table">
            <thead>
              <tr>
                <th>Tool Name</th>
                <th>Domain / Server</th>
                <th>Status</th>
                <th>Type</th>
                <th>Risk Level</th>
                <th>Calls</th>
                <th>Last Used</th>
              </tr>
            </thead>
            <tbody>
              {!loading && rows.length > 0 && filtered.length === 0 && (
                <tr>
                  <td colSpan={7} style={{ textAlign: "center", padding: "18px 12px" }}>
                    <span style={{ color: "var(--saios-muted)", marginRight: 12 }}>未找到匹配的 MCP 工具策略</span>
                    <button
                      type="button"
                      onClick={() => {
                        setQuery("");
                        setTypeFilter("all");
                        setRiskFilter("all");
                      }}
                      className="saios-btn-ghost is-sm"
                    >
                      清空筛选
                    </button>
                  </td>
                </tr>
              )}
              {filtered.map((row) => (
                <tr key={row.name}>
                  <td style={{ fontWeight: 600, fontFamily: "var(--font-mono)" }}>{row.name}</td>
                  <td style={{ color: "var(--saios-muted)" }}>{row.server}</td>
                  <td>
                    <button
                      type="button"
                      onClick={() => void handleToggle(row.name, row.enabled)}
                      className={`saios-tag ${row.enabled ? "is-green" : ""}`}
                      style={{ cursor: "pointer" }}
                    >
                      {row.status}
                    </button>
                  </td>
                  <td><span className="saios-tag is-cyan">{row.type}</span></td>
                  <td>
                    <span
                      className={`saios-tag ${row.riskLevel === "high" ? "is-rose" : row.riskLevel === "medium" ? "is-amber" : "is-green"}`}
                    >
                      {row.riskLevel}
                    </span>
                  </td>
                  <td>{row.calls}</td>
                  <td style={{ color: "var(--saios-muted)" }}>{formatUnixTime(row.lastUsed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
