import { useCallback, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { type McpGovernanceData, navigateSaios, saiosRpc, useSaiosInit } from "../saios-api";

const STUDIO_BUILTIN_TOOLS = [
  { name: "AI 智能生图", desc: "支持火山方舟 / 媒体桥 / 本地演练生成高分辨率图像", page: "image", badge: "创作" },
  { name: "分镜视频合成", desc: "内置 FFmpeg 转场、字幕烧录与配乐混音流水线", page: "video", badge: "视频" },
  { name: "小说去 AI 味改写", desc: "挂载 DSH fiction-humanizer-zh 技能直出润色章节", page: "novel", badge: "写作" },
  { name: "模型连通与延迟探活", desc: "对 39+ DSH Magpie 模型进行毫秒级测速与容灾路由", page: "model-router", badge: "路由" },
];

export function SaiosToolMarketPage() {
  const [cat, setCat] = useState("all");
  const [toolQuery, setToolQuery] = useState("");
  const [mcp, setMcp] = useState<McpGovernanceData | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await saiosRpc<McpGovernanceData>("dsh_mcp_governance");
      setError("");
      setMcp(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useSaiosInit(load);

  const handleToggleTool = async (name: string, enabled: boolean) => {
    try {
      const updated = await saiosRpc<McpGovernanceData>("dsh_mcp_toggle", { toolName: name, enabled: !enabled });
      setMcp(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const tools = mcp?.tools ?? [];
  const filtered = tools.filter((t) => {
    const matchCat = cat === "all" || t.type === cat;
    const q = toolQuery.trim().toLowerCase();
    const matchQ =
      !q || t.name.toLowerCase().includes(q) || t.server.toLowerCase().includes(q) || t.type.toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <section className="saios-hero-banner">
        <div>
          <span className="saios-pill is-active" style={{ marginBottom: 8 }}>🔥 本地工作室与 DSH 工具集市</span>
          <h1 className="saios-page-title" style={{ fontSize: 25 }}>
            已纳管 {tools.length} 个 DSH 工具 · 累计节省 {Math.round((mcp?.summary.estimatedTokensSaved ?? 0) / 10000)} 万 Token
          </h1>
          <p className="saios-page-subtitle">
            融合云章内置多媒体工坊与 DeepSeek Harness Tool Normalizer 真实调用工具列表
          </p>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button type="button" onClick={() => navigateSaios("mcp-tools")} className="saios-btn-primary is-sm">
              进入 MCP Governance 审计 →
            </button>
            <button type="button" onClick={() => void load()} className="saios-btn-ghost is-sm">
              <RefreshCw size={12} /> 刷新统计
            </button>
          </div>
        </div>
        <img src="/home/studio-orb.webp" alt="工具集市" className="saios-hero-art" />
      </section>

      {error && (
        <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>
          ⚠ {error}
        </div>
      )}

      {/* 内置创意工坊直达 */}
      <div className="saios-grid-4">
        {STUDIO_BUILTIN_TOOLS.map((t) => (
          <div key={t.name} className="saios-panel" style={{ padding: 14, justifyContent: "space-between" }}>
            <div>
              <span className="saios-tag is-cyan">{t.badge}</span>
              <div style={{ fontSize: 14, fontWeight: 700, color: "#fff", marginTop: 8 }}>{t.name}</div>
              <p style={{ margin: "6px 0 10px", fontSize: 11.5, color: "var(--saios-muted)", lineHeight: 1.5 }}>{t.desc}</p>
            </div>
            <button type="button" onClick={() => navigateSaios(t.page)} className="saios-btn-primary is-sm" style={{ width: "100%" }}>
              立即打开 →
            </button>
          </div>
        ))}
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {[
            ["all", "全部工具"],
            ["read", "只读检索"],
            ["write", "文件控制"],
            ["exec", "终端执行"],
            ["network", "网络访问"],
            ["memory", "记忆图谱"],
            ["agent", "多Agent协作"],
          ].map(([k, lbl]) => (
            <button key={k} type="button" onClick={() => setCat(k)} className={`saios-pill ${cat === k ? "is-active" : ""}`}>
              {lbl}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ position: "relative" }}>
            <Search size={13} style={{ position: "absolute", left: 10, top: 8, color: "var(--saios-muted)" }} />
            <input
              value={toolQuery}
              onChange={(e) => setToolQuery(e.target.value)}
              placeholder="筛选工具名或服务…"
              className="saios-input"
              style={{ width: 200, height: 29, paddingLeft: 28, fontSize: 12 }}
            />
          </div>
          <span style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>{filtered.length} / {tools.length}</span>
        </div>
      </div>

      <div className="saios-cols-2-rail">
        <div className="saios-grid-4">
          {tools.length > 0 && filtered.length === 0 && (
            <div
              className="saios-subcard"
              style={{ gridColumn: "1 / -1", flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "14px 16px" }}
            >
              <span style={{ fontSize: 12.5, color: "var(--saios-muted)" }}>未找到符合当前条件的工具</span>
              <button
                type="button"
                onClick={() => {
                  setToolQuery("");
                  setCat("all");
                }}
                className="saios-btn-ghost is-sm"
              >
                清空筛选
              </button>
            </div>
          )}
          {filtered.slice(0, 32).map((t) => (
            <div key={t.name} className="saios-panel" style={{ padding: 14, justifyContent: "space-between" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <span className="saios-tag">{t.type}</span>
                  <span className={`saios-tag ${t.riskLevel === "high" ? "is-rose" : t.riskLevel === "medium" ? "is-amber" : "is-green"}`}>{t.riskLevel}</span>
                </div>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: "#fff", fontFamily: "var(--font-mono)" }}>{t.name}</div>
                <p style={{ margin: "6px 0", fontSize: 11.5, color: "var(--saios-muted)" }}>
                  {t.server} · 已调用 {t.calls} 次
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleToggleTool(t.name, t.enabled)}
                className={t.enabled ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                style={{ width: "100%" }}
              >
                {t.enabled ? "已启用（点击禁用）" : "已禁用（点击启用）"}
              </button>
            </div>
          ))}
        </div>

        <aside className="saios-panel">
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">🔥 调用高频工具排行</h2>
            <span style={{ fontSize: 11, color: "var(--saios-emerald)" }}>● 真实统计</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {tools.slice(0, 6).map((t, i) => (
              <div key={t.name} className="saios-subcard" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 22, height: 22, borderRadius: "50%", display: "grid", placeItems: "center", background: "rgb(255 191 82 / 22%)", color: "var(--saios-amber)", fontSize: 11, fontWeight: 700 }}>
                    {i + 1}
                  </span>
                  <span style={{ fontSize: 12.5, fontWeight: 600, fontFamily: "var(--font-mono)" }}>{t.name}</span>
                </span>
                <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>{t.calls} 次</span>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => navigateSaios("mcp-tools")} className="saios-btn-ghost" style={{ width: "100%" }}>
            查看全部 {tools.length} 个工具 →
          </button>
        </aside>
      </div>
    </div>
  );
}
