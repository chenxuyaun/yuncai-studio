import { useCallback, useMemo, useState } from "react";
import { RefreshCw, Search, Share2 } from "lucide-react";
import { type KnowledgeGraphData, consumePageContext, downloadTextFile, navigateSaios, navigateWithContext, saiosRpc, useSaiosInit } from "../saios-api";

const KIND_COLORS: Record<string, string> = {
  Concept: "#22d3ee",
  Person: "#818cf8",
  Process: "#f59e0b",
  Tool: "#ec4899",
  Event: "#f43f5e",
  Other: "#60a5fa",
};

export function SaiosKnowledgeGraphPage() {
  const [graph, setGraph] = useState<KnowledgeGraphData | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("All");

  const load = useCallback(async () => {
    const ctx = consumePageContext<{ query?: string }>("knowledge-graph");
    if (ctx?.query) {
      setQuery(ctx.query);
    }
    const data = await saiosRpc<KnowledgeGraphData>("saios_knowledge_graph");
    setGraph(data);
    if (data.nodes.length) {
      setSelectedId((prev) => (data.nodes.some((n) => n.id === prev) ? prev : data.nodes[0].id));
    }
  }, []);

  const loading = useSaiosInit(load);

  const positioned = useMemo(() => {
    const nodes = graph?.nodes ?? [];
    const filteredNodes = nodes.filter((n) => {
      const matchQ = !query.trim() || n.label.toLowerCase().includes(query.trim().toLowerCase());
      const matchK = kindFilter === "All" || n.kind === kindFilter;
      return matchQ && matchK;
    });
    const hubs = filteredNodes.filter((n) => n.id.startsWith("core:"));
    const others = filteredNodes.filter((n) => !n.id.startsWith("core:"));

    const map = new Map<string, { x: number; y: number; r: number; color: string }>();
    hubs.forEach((h, idx) => {
      const cx = hubs.length === 1 ? 390 : idx === 0 ? 270 : 510;
      map.set(h.id, { x: cx, y: 235, r: 34, color: KIND_COLORS[h.kind] ?? "#22d3ee" });
    });

    const innerLimit = Math.min(10, others.length);
    others.forEach((n, idx) => {
      const isInner = idx < innerLimit;
      const rx = isInner ? 255 : 348;
      const ry = isInner ? 142 : 196;
      const countInRing = isInner ? innerLimit : Math.max(1, others.length - innerLimit);
      const localIdx = isInner ? idx : idx - innerLimit;
      const offset = isInner ? -Math.PI / 2 : -Math.PI / 2 + Math.PI / countInRing;
      const angle = (localIdx / countInRing) * Math.PI * 2 + offset;
      const x = Math.round(390 + Math.cos(angle) * rx);
      const y = Math.round(235 + Math.sin(angle) * ry);
      map.set(n.id, { x, y, r: 22, color: KIND_COLORS[n.kind] ?? "#60a5fa" });
    });
    return { filteredNodes, map };
  }, [graph, query, kindFilter]);

  const active = graph?.nodes.find((n) => n.id === selectedId) ?? positioned.filteredNodes[0] ?? graph?.nodes[0];
  const connected = (graph?.edges ?? []).filter(
    (e) => e.source === active?.id || e.target === active?.id,
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1 }}>
      <div className="saios-page-head">
        <div>
          <div style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>Yuncai Knowledge & DSH Entity Graph</div>
          <h1 className="saios-page-title">动态知识图谱 · Entities & Relationships</h1>
        </div>
        <div className="saios-head-actions">
          <button type="button" onClick={() => void load()} className="saios-btn-ghost is-sm">
            <RefreshCw size={12} /> 重新提取图谱
          </button>
          <button
            type="button"
            onClick={() => graph && downloadTextFile("yuncai-knowledge-graph.json", JSON.stringify(graph, null, 2), "application/json")}
            className="saios-btn-ghost is-sm"
          >
            <Share2 size={12} /> 导出图谱 JSON
          </button>
        </div>
      </div>

      {/* 问题 18：列宽交给 .saios-cols-2-rail（292px 侧栏 + ≤1100px 单列回退），
          不再用内联 gridTemplateColumns 固定 316px —— 内联样式会压过响应式媒体查询。 */}
      <div className="saios-cols-2-rail saios-graph-layout">
        <section className="saios-panel" style={{ position: "relative", minHeight: 500, justifyContent: "space-between", background: "#050915" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", zIndex: 2 }}>
            <div style={{ display: "flex", gap: 8, fontSize: 11.5, flexWrap: "wrap" }}>
              <span className="saios-tag is-cyan">● {loading && !graph ? "…" : graph?.stats.entities ?? 0} Entities</span>
              <span className="saios-tag">● {loading && !graph ? "…" : graph?.stats.links ?? 0} Links</span>
              <span className="saios-tag is-amber">● {loading && !graph ? "…" : graph?.stats.facts ?? 0} Studio Records</span>
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <select aria-label="过滤实体类型" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} className="saios-select" style={{ width: 110, height: 30, fontSize: 11.5 }}>
                <option value="All">全部类型</option>
                {Object.keys(KIND_COLORS).map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
              <div style={{ position: "relative", width: 200 }}>
                <Search size={13} style={{ position: "absolute", left: 9, top: "50%", transform: "translateY(-50%)", color: "var(--saios-muted)" }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="筛选实体节点…"
                  className="saios-input"
                  style={{ paddingLeft: 28, height: 30, fontSize: 12 }}
                />
              </div>
            </div>
          </div>

          <svg viewBox="0 0 780 470" style={{ width: "100%", height: 420 }}>
            {(graph?.edges ?? []).map((edge, idx) => {
              const a = positioned.map.get(edge.source);
              const b = positioned.map.get(edge.target);
              if (!a || !b) return null;
              const isHighlighted = active && (edge.source === active.id || edge.target === active.id);
              const mx = (a.x + b.x) / 2;
              const my = (a.y + b.y) / 2;
              return (
                <g key={`${edge.source}-${edge.target}-${idx}`}>
                  <line
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={isHighlighted ? "rgba(34,211,238,0.82)" : "rgba(56,189,248,0.18)"}
                    strokeWidth={isHighlighted ? "2" : "1"}
                  />
                  {isHighlighted && (
                    <g>
                      <rect
                        x={mx - 34}
                        y={my - 9}
                        width={68}
                        height={15}
                        rx={5}
                        fill="rgba(5, 11, 28, 0.9)"
                        stroke="rgba(56, 189, 248, 0.45)"
                        strokeWidth={0.7}
                      />
                      <text x={mx} y={my + 1.5} fill="#9eeeff" fontSize="8.5" fontWeight="600" textAnchor="middle">
                        {edge.relation}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
            {positioned.filteredNodes.map((node) => {
              const pos = positioned.map.get(node.id);
              if (!pos) return null;
              const isSel = node.id === active?.id;
              return (
                <g key={node.id} onClick={() => setSelectedId(node.id)} style={{ cursor: "pointer" }}>
                  <title>{`${node.label} (${node.kind})`}</title>
                  <circle
                    cx={pos.x}
                    cy={pos.y}
                    r={pos.r + (isSel ? 4 : 0)}
                    fill="rgba(7,16,38,0.94)"
                    stroke={pos.color}
                    strokeWidth={isSel ? 3 : 1.7}
                  />
                  <text x={pos.x} y={pos.y + 3} fill="#f1f6ff" fontSize="8.5" fontWeight="600" textAnchor="middle">
                    {node.label.length > 12 ? `${node.label.slice(0, 11)}…` : node.label}
                  </text>
                </g>
              );
            })}
          </svg>
          {(graph?.nodes.length ?? 0) > 0 && positioned.filteredNodes.length === 0 && (
            <div
              className="saios-subcard"
              style={{
                position: "absolute",
                left: "50%",
                top: "52%",
                transform: "translate(-50%, -50%)",
                flexDirection: "row",
                alignItems: "center",
                gap: 12,
                padding: "10px 16px",
              }}
            >
              <span style={{ fontSize: 12.5, color: "var(--saios-muted)" }}>当前筛选条件无匹配实体</span>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setKindFilter("All");
                }}
                className="saios-btn-ghost is-sm"
              >
                清空筛选
              </button>
            </div>
          )}

          <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 11, color: "var(--saios-muted)", borderTop: "1px solid rgb(92 135 209 / 14%)", paddingTop: 10 }}>
            {Object.entries(KIND_COLORS).map(([k, col]) => {
              const count = (graph?.nodes ?? []).filter((n) => n.kind === k).length;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKindFilter((prev) => (prev === k ? "All" : k))}
                  style={{
                    background: "none",
                    border: 0,
                    padding: 0,
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 5,
                    color: kindFilter === k ? "#fff" : "var(--saios-muted)",
                    fontWeight: kindFilter === k ? 700 : 400,
                  }}
                >
                  <span style={{ color: col }}>●</span> {k} ({count})
                </button>
              );
            })}
          </div>
        </section>

        <aside className="saios-panel" style={{ gap: 12 }}>
          <div className="saios-panel-head">
            <span className="saios-tag is-cyan">{active?.kind || "Entity"}</span>
            <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>节点检视</span>
          </div>
          <div>
            <div style={{ fontSize: 17, fontWeight: 750, color: "#fff" }}>{active?.label || "—"}</div>
            <p style={{ margin: "6px 0 0", fontSize: 12, lineHeight: 1.6, color: "var(--saios-muted)" }}>
              {active?.summary}
            </p>
            {active && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
                <button
                  type="button"
                  onClick={() => {
                    navigateWithContext("dialogue", {
                      prompt: `基于知识图谱实体「${active.label}」（${active.kind}）展开设定推演：${active.summary}`,
                    });
                    navigateSaios("dialogue");
                  }}
                  className="saios-btn-ghost is-sm"
                >
                  以该实体对话 →
                </button>
                <button
                  type="button"
                  onClick={() => {
                    navigateWithContext("novel", {
                      prompt: `参考实体「${active.label}」：${active.summary}`,
                    });
                    navigateSaios("novel");
                  }}
                  className="saios-btn-ghost is-sm"
                >
                  送入小说设定 →
                </button>
              </div>
            )}
          </div>
          <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 10 }}>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: "var(--saios-muted)", marginBottom: 8 }}>
              CONNECTED TO ({connected.length}) · 点击跳转到实体
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 330, overflowY: "auto" }}>
              {connected.map((edge, idx) => {
                const peerId = edge.source === active?.id ? edge.target : edge.source;
                const peer = graph?.nodes.find((n) => n.id === peerId);
                return (
                  <button
                    key={`${peerId}-${idx}`}
                    type="button"
                    onClick={() => setSelectedId(peerId)}
                    className="saios-subcard is-clickable"
                    style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: "7px 10px", fontSize: 11.5 }}
                  >
                    <span style={{ color: "#e5efff", fontWeight: 600 }}>{peer?.label ?? peerId}</span>
                    <span className="saios-tag">{edge.relation}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
