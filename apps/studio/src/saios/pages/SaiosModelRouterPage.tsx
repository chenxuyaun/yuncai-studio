import { useCallback, useState } from "react";
import { Activity, Check, Copy, Globe, Plus, RefreshCw, Search, Trash2, Zap } from "lucide-react";
import { type ModelRouterOverview, formatCompactCount, navigateSaios, saiosRpc, useSaiosInit } from "../saios-api";

export function SaiosModelRouterPage() {
  const [data, setData] = useState<ModelRouterOverview | null>(null);
  const [sdkTab, setSdkTab] = useState("curl");
  const [strategy, setStrategy] = useState("balanced");
  const [primaryModel, setPrimaryModel] = useState("");
  const [fallbackChain, setFallbackChain] = useState<string[]>([]);
  const [modelQuery, setModelQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | "chat" | "image">("all");
  const [probingId, setProbingId] = useState("");
  const [probeMsg, setProbeMsg] = useState("");
  const [copied, setCopied] = useState(false);
  const [showAllDsh, setShowAllDsh] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await saiosRpc<ModelRouterOverview>("model_router_overview");
      setError("");
      setData(res);
      setStrategy(res.router.strategy);
      setPrimaryModel(res.router.primaryModel);
      setFallbackChain(res.router.fallbackChain ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loading = useSaiosInit(load);

  const handleProbe = async (modelId: string, providerId: string, chatPing: boolean) => {
    setProbingId(modelId);
    setProbeMsg("");
    setError("");
    try {
      const pid = providerId.startsWith("dsh:") ? null : providerId;
      const res = await saiosRpc<{ message: string; latencyMs: number }>("model_router_probe", {
        providerId: pid,
        model: modelId,
        runChatPing: chatPing,
      });
      setProbeMsg(`${modelId}: ${res.message}`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setProbingId("");
    }
  };

  const handleSaveRouter = async (nextPrimary?: string) => {
    try {
      setError("");
      const targetPrimary = nextPrimary ?? primaryModel;
      const updated = await saiosRpc<ModelRouterOverview>("model_router_save", {
        primaryModel: targetPrimary,
        fallbackChain,
        strategy,
      });
      setData(updated);
      setPrimaryModel(updated.router.primaryModel);
      setProbeMsg(nextPrimary ? `已切换主路由模型为 ${nextPrimary}` : "路由主模型与容灾回退链已保存");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const models = data?.models ?? [];
  const filteredModels = models.filter((m) => {
    const matchKind = kindFilter === "all" || m.kind === kindFilter;
    const q = modelQuery.trim().toLowerCase();
    const matchQ =
      !q || m.id.toLowerCase().includes(q) || m.providerName.toLowerCase().includes(q);
    return matchKind && matchQ;
  });
  const visibleModels = showAllDsh || modelQuery.trim() ? filteredModels : filteredModels.slice(0, 10);
  const activeUrl = data?.magpieUrl || "http://127.0.0.1:3425/v1";
  const activeId = primaryModel || models[0]?.id || "auto/glm-5.3-flash";

  const snippets: Record<string, string> = {
    curl: `curl ${activeUrl}/chat/completions \\\n  -H "Authorization: Bearer $MAGPIE_GATEWAY_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${activeId}","messages":[{"role":"user","content":"Hello!"}]}'`,
    Python: `from openai import OpenAI\nimport os\n\nclient = OpenAI(base_url="${activeUrl}", api_key=os.environ["MAGPIE_GATEWAY_KEY"])\nresp = client.chat.completions.create(model="${activeId}", messages=[{"role": "user", "content": "Hello"}])`,
    JS: `const res = await fetch("${activeUrl}/chat/completions", {\n  method: "POST",\n  headers: { "Content-Type": "application/json", Authorization: \`Bearer \${process.env.MAGPIE_GATEWAY_KEY}\` },\n  body: JSON.stringify({ model: "${activeId}", messages: [{ role: "user", content: "Hello" }] }),\n});`,
    Go: `// Endpoint: ${activeUrl}/chat/completions\n// Model: ${activeId}`,
  };

  const trafficModels = models
    .filter((m) => m.calls > 0)
    .sort((a, b) => b.calls - a.calls)
    .slice(0, 4);
  const totalCalls = data?.totals.calls ?? 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">模型路由 · Model Routing</h1>
          <p className="saios-page-subtitle">
            融合 YunZhang 模型中心与 DSH Magpie ({loading && models.length === 0 ? "…" : models.length} 个模型) · 实测延迟探活与容灾回退链
          </p>
        </div>
        <div className="saios-head-actions">
          <span className={`saios-tag ${data?.magpieOnline ? "is-green" : "is-amber"}`}>
            ● {data?.magpieOnline ? "Magpie 3425 在线" : "Magpie 离线"}
          </span>
          <button type="button" onClick={() => void load()} className="saios-btn-ghost is-sm">
            <RefreshCw size={12} /> 刷新状态
          </button>
          <button type="button" onClick={() => navigateSaios("settings")} className="saios-btn-ghost is-sm">
            模型密钥配置
          </button>
        </div>
      </div>

      {probeMsg && (
        <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>
          ✓ {probeMsg}
        </div>
      )}
      {error && (
        <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>
          ⚠ {error}
        </div>
      )}

      <div className="saios-cols-2-rail" style={{ gridTemplateColumns: "minmax(0, 1.45fr) 340px" }}>
        <div className="saios-stack">
          <section className="saios-panel">
            <div className="saios-panel-head" style={{ flexWrap: "wrap", gap: 8 }}>
              <h2 className="saios-panel-title">Model Comparison ({loading && models.length === 0 ? "…" : `${visibleModels.length}/${filteredModels.length}`})</h2>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <div style={{ position: "relative" }}>
                  <Search size={12} style={{ position: "absolute", left: 9, top: 8, color: "var(--saios-muted)" }} />
                  <input
                    value={modelQuery}
                    onChange={(e) => setModelQuery(e.target.value)}
                    placeholder="搜索模型或厂商…"
                    className="saios-input"
                    style={{ width: 150, height: 27, paddingLeft: 26, fontSize: 11.5 }}
                  />
                </div>
                {(["all", "chat", "image"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setKindFilter(k)}
                    className={`saios-pill ${kindFilter === k ? "is-active" : ""}`}
                    style={{ height: 25, padding: "0 9px", fontSize: 11 }}
                  >
                    {k === "all" ? "全部" : k === "chat" ? "对话" : "图像"}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setShowAllDsh((v) => !v)}
                  className="saios-pill is-active"
                  style={{ height: 25, fontSize: 11 }}
                >
                  {showAllDsh ? "收起 DSH 模型" : `展开全部 ${filteredModels.length} 个`}
                </button>
              </div>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="saios-table">
                <thead>
                  <tr>
                    <th>模型 / 来源</th>
                    <th>实测延迟</th>
                    <th>参考成本</th>
                    <th>状态与调用</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {models.length > 0 && visibleModels.length === 0 && (
                    <tr>
                      <td colSpan={5} style={{ textAlign: "center", padding: "18px 12px" }}>
                        <span style={{ color: "var(--saios-muted)", marginRight: 12 }}>未找到匹配的模型</span>
                        <button
                          type="button"
                          onClick={() => {
                            setModelQuery("");
                            setKindFilter("all");
                          }}
                          className="saios-btn-ghost is-sm"
                        >
                          清空筛选
                        </button>
                      </td>
                    </tr>
                  )}
                  {visibleModels.map((r) => (
                    <tr key={`${r.providerId}-${r.id}`}>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                          <span
                            style={{
                              width: 28,
                              height: 28,
                              borderRadius: 7,
                              display: "grid",
                              placeItems: "center",
                              background: r.source === "model-center" ? "#3b82f6" : "#8b5cf6",
                              color: "#fff",
                              fontWeight: 700,
                              fontSize: 11,
                              flexShrink: 0,
                            }}
                          >
                            {r.id.slice(0, 1).toUpperCase()}
                          </span>
                          <div>
                            <div style={{ fontWeight: 700 }}>{r.id}</div>
                            <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>
                              {r.providerName} · {r.kind} · ctx {(r.contextWindow / 1024).toFixed(0)}K
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div>{r.lastLatencyMs > 0 ? `${r.lastLatencyMs} ms` : "未测"}</div>
                        <div style={{ fontSize: 10.5, color: r.online ? "var(--saios-emerald)" : "var(--saios-muted)" }}>
                          {r.avgLatencyMs > 0 ? `均值 ${r.avgLatencyMs}ms` : r.online ? "端点在线" : "待测"}
                        </div>
                      </td>
                      <td>
                        <div>{r.costHint}</div>
                        <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>{r.source}</div>
                      </td>
                      <td>
                        <div style={{ color: r.hasKey && r.online ? "var(--saios-emerald)" : "var(--saios-amber)" }}>
                          ● {r.online && r.hasKey ? "就绪" : r.hasKey ? "已配密钥" : "缺少密钥"}
                        </div>
                        <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>
                          {r.calls} 次调用 · {r.totalTokens} tok
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 5 }}>
                          <button
                            type="button"
                            disabled={probingId === r.id}
                            onClick={() => void handleProbe(r.id, r.providerId, false)}
                            className="saios-btn-ghost is-sm"
                          >
                            <Activity size={11} /> 探活
                          </button>
                          {r.kind === "chat" && (
                            <>
                              <button
                                type="button"
                                disabled={probingId === r.id}
                                onClick={() => void handleProbe(r.id, r.providerId, true)}
                                className="saios-btn-primary is-sm"
                              >
                                <Zap size={11} /> 实测
                              </button>
                              <button
                                type="button"
                                disabled={r.id === primaryModel}
                                onClick={() => void handleSaveRouter(r.id)}
                                className="saios-btn-ghost is-sm"
                              >
                                {r.id === primaryModel ? "主模型" : "设为主"}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="saios-cols-2-equal">
            <section className="saios-panel" style={{ justifyContent: "center" }}>
              <h2 className="saios-panel-title">Unified DSH / Magpie Endpoint</h2>
              <div className="saios-subcard" style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                <div
                  style={{
                    width: 42,
                    height: 42,
                    borderRadius: 11,
                    display: "grid",
                    placeItems: "center",
                    background: "rgb(34 211 238 / 15%)",
                    color: "var(--saios-cyan)",
                    flexShrink: 0,
                  }}
                >
                  <Globe size={20} />
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: 13, fontWeight: 700, color: "#fff" }}>
                    {activeUrl}
                  </div>
                  <div style={{ display: "flex", gap: 6, marginTop: 5 }}>
                    <span className="saios-tag is-green">OpenAI-Compatible</span>
                    <span className="saios-tag">{data?.magpieOnline ? "3425 Listening" : "Offline"}</span>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="复制端点"
                  onClick={() => {
                    void navigator.clipboard.writeText(activeUrl);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                  }}
                  className="saios-btn-ghost is-icon"
                >
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                </button>
              </div>
              <div style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
                密钥保存在操作系统凭据库或 `~/.dsh/.env`，前端永远不接触明文。
              </div>
            </section>

            <section className="saios-panel">
              <div className="saios-panel-head">
                <span style={{ fontSize: 12, fontWeight: 600 }}>SDK 调用示例（自动读取环境变量）</span>
                <div style={{ display: "flex", gap: 4 }}>
                  {["curl", "Python", "JS", "Go"].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setSdkTab(t)}
                      className={`saios-pill ${sdkTab === t ? "is-active" : ""}`}
                      style={{ height: 23, fontSize: 10.5, padding: "0 8px" }}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
              <pre className="saios-code-box" style={{ margin: 0, fontSize: 10.5 }}>
                {snippets[sdkTab]}
              </pre>
            </section>
          </div>

          <section className="saios-panel">
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">真实请求分配统计</h2>
              <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                累计调用: {totalCalls} · 成功率: {(data?.totals.successRate ?? 100).toFixed(1)}% · Token: {formatCompactCount(data?.totals.tokens ?? 0)}
              </span>
            </div>
            {trafficModels.length === 0 ? (
              <div className="saios-subcard" style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                暂无本会话调用记录。点击表格中的「探活 / 实测」或在「对话中枢」发起一次对话即可开始采集真实路由遥测。
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {trafficModels.map((m) => {
                  const pct = totalCalls > 0 ? Math.round((m.calls / totalCalls) * 100) : 0;
                  return (
                    <div
                      key={m.id}
                      style={{ display: "grid", gridTemplateColumns: "180px minmax(0, 1fr) 120px", alignItems: "center", gap: 10, fontSize: 12 }}
                    >
                      <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{m.id}</strong>
                      <div className="saios-progress-track">
                        <div style={{ width: `${pct}%`, height: "100%", borderRadius: 9999, background: "#10b981" }} />
                      </div>
                      <span style={{ fontSize: 11, color: "var(--saios-muted)", textAlign: "right" }}>
                        {pct}% · {m.calls} 次 ({m.avgLatencyMs}ms)
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* 右栏：Fallback Chain + Routing Health */}
        <aside className="saios-stack">
          <section className="saios-panel">
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">Fallback 链路 ({fallbackChain.length})</h2>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => {
                    const firstChat = models.find((m) => m.kind === "chat")?.id;
                    if (firstChat && fallbackChain.length < 5) {
                      setFallbackChain((prev) => [...prev, firstChat]);
                    }
                  }}
                  className="saios-btn-ghost is-sm"
                >
                  <Plus size={11} /> 加节点
                </button>
                <button type="button" onClick={() => void handleSaveRouter()} className="saios-btn-primary is-sm">
                  保存策略
                </button>
              </div>
            </div>
            <div>
              <div className="saios-field-label"><span>路由策略</span></div>
              <select value={strategy} onChange={(e) => setStrategy(e.target.value)} className="saios-select">
                <option value="balanced">均衡质量与速度 (balanced)</option>
                <option value="lowest-latency">最低延迟优先 (lowest-latency)</option>
                <option value="cost-first">经济成本优先 (cost-first)</option>
              </select>
            </div>
            <div>
              <div className="saios-field-label"><span>1 · 主力模型 (Primary)</span></div>
              <select value={primaryModel} onChange={(e) => setPrimaryModel(e.target.value)} className="saios-select">
                {models
                  .filter((m) => m.kind === "chat")
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))}
              </select>
            </div>
            {fallbackChain.map((mId, i) => (
              <div key={i}>
                <div className="saios-field-label">
                  <span>{i + 2} · 备选模型 #{i + 1}</span>
                  {fallbackChain.length > 1 && (
                    <button
                      type="button"
                      aria-label="移除备选"
                      onClick={() => setFallbackChain((prev) => prev.filter((_, idx) => idx !== i))}
                      className="saios-btn-ghost is-icon is-danger"
                      style={{ width: 20, height: 20, border: 0 }}
                    >
                      <Trash2 size={10} />
                    </button>
                  )}
                </div>
                <select
                  value={mId}
                  onChange={(e) => {
                    const next = [...fallbackChain];
                    next[i] = e.target.value;
                    setFallbackChain(next);
                  }}
                  className="saios-select"
                >
                  {models
                    .filter((m) => m.kind === "chat")
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.id}
                      </option>
                    ))}
                </select>
              </div>
            ))}
          </section>

          <section className="saios-panel">
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">Routing Health</h2>
            </div>
            {[
              ["总请求次数", String(data?.totals.calls ?? 0), "#fff"],
              ["失败次数", String(data?.totals.failures ?? 0), (data?.totals.failures ?? 0) > 0 ? "var(--saios-rose)" : "var(--saios-emerald)"],
              ["总体成功率", `${(data?.totals.successRate ?? 100).toFixed(1)}%`, "var(--saios-emerald)"],
              ["累计 Token", String(data?.totals.tokens ?? 0), "#90b7ff"],
            ].map(([k, v, col]) => (
              <div key={k} style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                <span style={{ color: "var(--saios-muted)" }}>{k}</span>
                <strong style={{ color: col }}>{v}</strong>
              </div>
            ))}
          </section>
        </aside>
      </div>
    </div>
  );
}
