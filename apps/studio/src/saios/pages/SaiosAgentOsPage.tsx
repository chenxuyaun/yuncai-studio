import { useCallback, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, Bot, CheckCircle2, Pencil, Plus, Power, RefreshCw, Save, Send, Sparkles, X } from "lucide-react";
import {
  type AgentBotProfile,
  type AgentOsOverview,
  type DshSkillEntry,
  type DshToolEntry,
  type ModelRouterOverview,
  type ResourcesOverviewData,
  type SystemMetrics,
  formatCompactCount,
  navigateSaios,
  saiosAssetUrl,
  saiosRpc,
  useSaiosInit,
} from "../saios-api";

interface BotDraft {
  id?: string;
  name: string;
  description: string;
  instructions: string;
  routingKeywords: string;
  model: string;
  skillId: string;
  allowedDshTools: string[];
}

export function SaiosAgentOsPage() {
  const navigate = useNavigate();
  const [overview, setOverview] = useState<AgentOsOverview | null>(null);
  const [bots, setBots] = useState<AgentBotProfile[]>([]);
  const [models, setModels] = useState<ModelRouterOverview["models"]>([]);
  const [skills, setSkills] = useState<DshSkillEntry[]>([]);
  const [dshTools, setDshTools] = useState<DshToolEntry[]>([]);
  const [dshToolsLoaded, setDshToolsLoaded] = useState(false);
  const [dshToolsLoading, setDshToolsLoading] = useState(false);
  const [dshToolsError, setDshToolsError] = useState("");
  const [botDraft, setBotDraft] = useState<BotDraft | null>(null);
  const [botSaving, setBotSaving] = useState(false);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [resData, setResData] = useState<ResourcesOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [prompt, setPrompt] = useState("");
  const [useSdk, setUseSdk] = useState(false);
  const [selectedRunBotId, setSelectedRunBotId] = useState("");
  const [running, setRunning] = useState(false);
  const [runLog, setRunLog] = useState<{ engine: string; sessionId: string; reply: string; eventsCount: number } | null>(null);
  const [error, setError] = useState("");

  const loadAll = useCallback(async () => {
    setError("");
    await Promise.allSettled([
      saiosRpc<SystemMetrics>("system_metrics")
        .then(setMetrics)
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
      saiosRpc<ResourcesOverviewData>("saios_resources_overview")
        .then(setResData)
        .catch(() => {}),
      saiosRpc<AgentOsOverview>("saios_agent_os_overview")
        .then(setOverview)
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
      saiosRpc<{ items: AgentBotProfile[] }>("saios_agent_bots_list")
        .then((res) => setBots(res.items ?? []))
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
      saiosRpc<ModelRouterOverview>("model_router_overview")
        .then((res) => setModels((res.models ?? []).filter((model) => model.kind === "chat" || !model.kind)))
        .catch(() => {}),
      saiosRpc<{ items: DshSkillEntry[] }>("dsh_skills_list")
        .then((res) => setSkills((res.items ?? []).filter((skill) => skill.enabled)))
        .catch(() => {}),
    ]);
    setLoading(false);
  }, []);

  useSaiosInit(loadAll);

  const loadDshTools = useCallback(async () => {
    if (dshToolsLoaded || dshToolsLoading) return;
    setDshToolsLoading(true);
    setDshToolsError("");
    try {
      const result = await saiosRpc<{ tools: DshToolEntry[] }>("saios_agent_dsh_tool_registry");
      setDshTools(result.tools ?? []);
      setDshToolsLoaded(true);
    } catch (e) {
      setDshToolsError(e instanceof Error ? e.message : String(e));
    } finally {
      setDshToolsLoading(false);
    }
  }, [dshToolsLoaded, dshToolsLoading]);

  const openBotDraft = (draft: BotDraft) => {
    setBotDraft(draft);
    void loadDshTools();
  };

  const handleExecuteTurn = async () => {
    if (!prompt.trim() || running) return;
    setRunning(true);
    setError("");
    try {
      const res = await saiosRpc<typeof runLog>("dsh_run_agent_turn", {
        prompt: prompt.trim(),
        preferSdkRuntime: useSdk,
        botId: selectedRunBotId || null,
      });
      setRunLog(res);
      setPrompt("");
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const imgAssets = (resData?.items ?? []).filter((i) => i.kind === "image" || i.kind === "dsh-image").slice(0, 6);

  const handleSaveBot = async () => {
    if (!botDraft || botSaving) return;
    setBotSaving(true);
    setError("");
    let persistedBotId = botDraft.id;
    try {
      const result = await saiosRpc<{ items: AgentBotProfile[] }>("saios_agent_bot_save", {
        botId: botDraft.id ?? null,
        name: botDraft.name,
        description: botDraft.description,
        instructions: botDraft.instructions,
        routingKeywords: botDraft.routingKeywords.split(/[，,\n]/).map((word) => word.trim()).filter(Boolean),
        model: botDraft.model || null,
        skillId: botDraft.skillId || null,
      });
      const savedProfiles = result.items ?? [];
      const savedBot = botDraft.id
        ? savedProfiles.find((bot) => bot.id === botDraft.id)
        : savedProfiles[0];
      if (!savedBot) throw new Error("Bot 已保存，但未能读取保存后的配置");
      persistedBotId = savedBot.id;
      setBotDraft({ ...botDraft, id: savedBot.id });
      setBots(savedProfiles);
      const permissions = await saiosRpc<{ items: AgentBotProfile[] }>("saios_agent_bot_set_dsh_tools", {
        botId: savedBot.id,
        allowedDshTools: botDraft.allowedDshTools,
      });
      setBots(permissions.items ?? savedProfiles);
      setBotDraft(null);
    } catch (e) {
      if (persistedBotId && !botDraft.id) setBotDraft({ ...botDraft, id: persistedBotId });
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBotSaving(false);
    }
  };

  const handleBotEnabled = async (bot: AgentBotProfile) => {
    try {
      const result = await saiosRpc<{ items: AgentBotProfile[] }>("saios_agent_bot_set_enabled", {
        botId: bot.id,
        enabled: !bot.enabled,
      });
      setBots(result.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-cols-2-rail" style={{ gridTemplateColumns: "minmax(0, 1fr) 330px" }}>
        <section className="saios-hero-banner" style={{ minHeight: 126, padding: "18px 24px" }}>
          <div>
            <h1 className="saios-page-title" style={{ fontSize: 27 }}>saiOS · DSH Agent OS</h1>
            <p className="saios-page-subtitle">
              直接驱动 DeepSeek Harness 运行时与多智能体策略调度，每一步执行可追踪
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button type="button" onClick={() => navigateSaios("orchestrator")} className="saios-btn-primary is-sm">
                进入 DAG 编排画布 →
              </button>
              <button type="button" onClick={() => void loadAll()} className="saios-btn-ghost is-sm">
                <RefreshCw size={12} /> 刷新
              </button>
            </div>
          </div>
          <img src="/home/starlight.webp" alt="AGI Agent OS" className="saios-hero-art" style={{ width: 136, height: 96 }} />
        </section>

        <section className="saios-panel" style={{ justifyContent: "space-between" }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">今日系统总览</h2>
          </div>
          <div className="saios-grid-4" style={{ textAlign: "center", gap: 6 }}>
            {[
              [loading && !overview ? "…" : String(overview?.harnessRuns ?? 0), "Harness 单"],
              [loading && !metrics ? "…" : String(metrics?.dsh.skillsCount ?? 0), "DSH 技能"],
              [loading && !metrics ? "…" : String(metrics?.inferenceCalls ?? 0), "推理调用"],
              [loading && !metrics ? "…" : formatCompactCount(metrics?.inferenceTokens ?? 0), "Token 量"],
            ].map(([val, lbl]) => (
              <div key={lbl}>
                <div style={{ fontSize: 17, fontWeight: 750, color: "#fff" }}>{val}</div>
                <div style={{ fontSize: 10, color: "var(--saios-muted)" }}>{lbl}</div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {error && <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>⚠ {error}</div>}

      <section className="saios-panel">
        <div className="saios-panel-head">
          <div>
            <h2 className="saios-panel-title"><Bot size={14} /> 我的 Bot 团队</h2>
            <div style={{ marginTop: 4, fontSize: 11, color: "var(--saios-muted)" }}>
              Bot 配置保存在本机；自动匹配只按你填写的专长词选择一个 Bot。
            </div>
          </div>
          <div style={{ display: "flex", gap: 7, flexWrap: "wrap", justifyContent: "flex-end" }}>
            <button type="button" onClick={() => void navigate({ to: "/bots/$botId", params: { botId: "auto" } })} className="saios-btn-ghost is-sm">
              自动匹配对话 <ArrowUpRight size={12} />
            </button>
            <button type="button" onClick={() => openBotDraft({ name: "", description: "", instructions: "", routingKeywords: "", model: "", skillId: "", allowedDshTools: [] })} className="saios-btn-primary is-sm">
              <Plus size={12} /> 新建 Bot
            </button>
          </div>
        </div>

        {bots.length ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 9 }}>
            {bots.map((bot) => (
              <article key={bot.id} className="saios-subcard" style={{ minWidth: 0, gap: 8, opacity: bot.enabled ? 1 : 0.65 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                  <div style={{ display: "grid", placeItems: "center", width: 32, height: 32, flex: "0 0 auto", borderRadius: 10, background: "rgb(96 165 250 / 12%)", color: "var(--saios-cyan)" }}><Bot size={16} /></div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 13, color: "#fff" }}>{bot.name}</strong>
                    <span style={{ fontSize: 10.5, color: bot.enabled ? "var(--saios-emerald)" : "var(--saios-muted)" }}>{bot.enabled ? "可接单" : "已停用"}</span>
                  </div>
                  <button type="button" className="saios-btn-ghost is-sm" title="编辑 Bot" onClick={() => openBotDraft({
                    id: bot.id,
                    name: bot.name,
                    description: bot.description,
                    instructions: bot.instructions,
                    routingKeywords: bot.routingKeywords.join("，"),
                    model: bot.model ?? "",
                    skillId: bot.skillId ?? "",
                    allowedDshTools: bot.allowedDshTools ?? [],
                  })}><Pencil size={12} /></button>
                </div>
                <div style={{ minHeight: 32, fontSize: 11, color: "var(--saios-muted)", lineHeight: 1.5 }}>{bot.description || "未填写职责简介"}</div>
                <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                  {bot.routingKeywords.length ? bot.routingKeywords.slice(0, 6).map((keyword) => <span key={keyword} className="saios-tag">{keyword}</span>) : <span className="saios-tag">自动路由未配置专长词</span>}
                </div>
                <div style={{ display: "flex", gap: 7, marginTop: 2 }}>
                  <button type="button" onClick={() => void navigate({ to: "/bots/$botId", params: { botId: bot.id } })} className="saios-btn-primary is-sm" disabled={!bot.enabled} style={{ flex: 1 }}>
                    开始对话 <ArrowUpRight size={12} />
                  </button>
                  <button type="button" onClick={() => void handleBotEnabled(bot)} className="saios-btn-ghost is-sm" title={bot.enabled ? "停用 Bot" : "启用 Bot"}>
                    <Power size={12} /> {bot.enabled ? "停用" : "启用"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="saios-subcard" style={{ alignItems: "center", padding: "16px 12px", textAlign: "center", color: "var(--saios-muted)", fontSize: 12 }}>
            还没有专职 Bot。先创建角色、写清工作指令和专长词，再从这里打开独立持久会话。
          </div>
        )}

        {botDraft && (
          <div className="saios-subcard" style={{ marginTop: 10, gap: 10, borderColor: "rgb(96 165 250 / 40%)" }}>
            <div className="saios-panel-head">
              <h3 className="saios-panel-title">{botDraft.id ? "编辑 Bot" : "新建 Bot"}</h3>
              <button type="button" onClick={() => setBotDraft(null)} className="saios-btn-ghost is-sm" aria-label="关闭 Bot 编辑"><X size={13} /></button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 9 }}>
              <label style={{ display: "grid", gap: 5, fontSize: 10.5, color: "var(--saios-muted)" }}>
                Bot 名称
                <input className="saios-input" value={botDraft.name} onChange={(e) => setBotDraft({ ...botDraft, name: e.target.value })} placeholder="例如：分镜策划师" />
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 10.5, color: "var(--saios-muted)" }}>
                职责简介
                <input className="saios-input" value={botDraft.description} onChange={(e) => setBotDraft({ ...botDraft, description: e.target.value })} placeholder="负责把故事改成可拍分镜" />
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 10.5, color: "var(--saios-muted)" }}>
                默认模型
                <select className="saios-select" value={botDraft.model} onChange={(e) => setBotDraft({ ...botDraft, model: e.target.value })}>
                  <option value="">跟随当前对话模型</option>
                  {models.map((item) => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
                </select>
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 10.5, color: "var(--saios-muted)" }}>
                默认 Skill
                <select className="saios-select" value={botDraft.skillId} onChange={(e) => setBotDraft({ ...botDraft, skillId: e.target.value })}>
                  <option value="">不指定 Skill</option>
                  {skills.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 5, fontSize: 10.5, color: "var(--saios-muted)" }}>
              专长词（逗号分隔；自动匹配会据此选择）
              <input className="saios-input" value={botDraft.routingKeywords} onChange={(e) => setBotDraft({ ...botDraft, routingKeywords: e.target.value })} placeholder="分镜，镜头，脚本" />
            </label>
            <label style={{ display: "grid", gap: 5, fontSize: 10.5, color: "var(--saios-muted)" }}>
              工作指令
              <textarea rows={5} className="saios-textarea" value={botDraft.instructions} onChange={(e) => setBotDraft({ ...botDraft, instructions: e.target.value })} placeholder="描述这个 Bot 的职责、输出格式、质量标准和边界。" />
            </label>
            <div className="saios-subcard" style={{ gap: 8, padding: 10 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#fff" }}>DSH SDK 工具权限</div>
              <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>
                默认不开放。当前仅列出运行时已注册且限制在云章工作区内的文件工具；命令、MCP 和其他工具不可授权。
              </div>
              {dshToolsLoading && <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>正在读取 DSH 工具目录…</div>}
              {dshToolsError && <div style={{ fontSize: 10.5, color: "#ffd1dc" }}>工具目录不可用：{dshToolsError}</div>}
              {!dshToolsLoading && !dshToolsError && dshTools.length === 0 && (
                <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>运行时未注册可授权的工作区文件工具，Bot 将保持无工具权限。</div>
              )}
              {dshTools.map((tool) => (
                <label key={tool.name} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "var(--saios-muted)" }}>
                  <input
                    type="checkbox"
                    checked={botDraft.allowedDshTools.includes(tool.name)}
                    onChange={(e) => setBotDraft({
                      ...botDraft,
                      allowedDshTools: e.target.checked
                        ? [...botDraft.allowedDshTools, tool.name]
                        : botDraft.allowedDshTools.filter((name) => name !== tool.name),
                    })}
                  />
                  {tool.title} <span style={{ opacity: 0.7 }}>({tool.name})</span>
                </label>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" onClick={() => setBotDraft(null)} className="saios-btn-ghost is-sm">取消</button>
              <button type="button" disabled={botSaving} onClick={() => void handleSaveBot()} className="saios-btn-primary is-sm"><Save size={12} /> {botSaving ? "保存中…" : "保存 Bot"}</button>
            </div>
          </div>
        )}
      </section>

      <div className="saios-cols-2-rail" style={{ gridTemplateColumns: "minmax(0, 1fr) 310px" }}>
        <div className="saios-stack">
          <section className="saios-panel">
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">DSH 运行时管线拓扑</h2>
              <span className={`saios-tag ${metrics?.dsh.magpieOnline ? "is-green" : "is-amber"}`}>
                <CheckCircle2 size={11} /> {metrics?.dsh.magpieOnline ? "Magpie + DSH 已挂载" : "离线"}
              </span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr auto 1fr auto 1fr", alignItems: "center", gap: 8, overflowX: "auto", padding: "6px 0" }}>
              <div className="saios-dag-node is-done">
                <div style={{ fontSize: 12, fontWeight: 700 }}>指令注入</div>
                <div style={{ fontSize: 10.5, color: "var(--saios-emerald)" }}>DSH / Magpie</div>
              </div>
              <span style={{ color: "#60a5fa" }}>→</span>
              <div className={`saios-dag-node ${running ? "is-active" : "is-done"}`}>
                <div style={{ fontSize: 12, fontWeight: 700 }}>策略路由</div>
                <div style={{ fontSize: 10.5, color: "var(--saios-cyan)" }}>{useSdk ? "SDK Stdio" : "Magpie Gateway"}</div>
              </div>
              <span style={{ color: "#60a5fa" }}>→</span>
              <div className="saios-dag-node is-done">
                <div style={{ fontSize: 12, fontWeight: 700 }}>Tool Normalizer</div>
                <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>MCP 工具规范治理</div>
              </div>
              <span style={{ color: "#60a5fa" }}>→</span>
              <div className="saios-dag-node is-done">
                <div style={{ fontSize: 12, fontWeight: 700 }}>账本落盘</div>
                <div style={{ fontSize: 10.5, color: "#9cf7d1" }}>本地可追溯</div>
              </div>
            </div>
          </section>

          <div className="saios-cols-3-even">
            <section className="saios-panel" style={{ justifyContent: "space-between", gridColumn: "span 2" }}>
              <div className="saios-panel-head">
                <h2 className="saios-panel-title" style={{ fontSize: 13 }}>DSH 自主指令执行台</h2>
                <button
                  type="button"
                  onClick={() => {
                    if (useSdk) setSelectedRunBotId("");
                    setUseSdk((v) => !v);
                  }}
                  className={`saios-pill ${useSdk ? "is-active" : ""}`}
                  style={{ height: 24, fontSize: 10.5 }}
                >
                  {useSdk ? "优先 SDK Stdio Runtime" : "Magpie DSH 通道"}
                </button>
              </div>
              <label style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", alignItems: "center", gap: 8, fontSize: 10.5, color: "var(--saios-muted)" }}>
                受限 Bot
                <select
                  className="saios-select"
                  value={selectedRunBotId}
                  disabled={!useSdk}
                  onChange={(e) => setSelectedRunBotId(e.target.value)}
                  aria-label="选择 DSH 运行 Bot"
                >
                  <option value="">无 Bot（不授予 DSH 工具）</option>
                  {bots.filter((bot) => bot.enabled).map((bot) => (
                    <option key={bot.id} value={bot.id}>{bot.name} · {bot.allowedDshTools?.length ?? 0} 项工具</option>
                  ))}
                </select>
              </label>
              {!useSdk && <div style={{ fontSize: 10, color: "var(--saios-muted)" }}>Bot 与逐项工具权限仅在受限 SDK Stdio Runtime 中生效。</div>}
              {runLog ? (
                <div className="saios-subcard" style={{ gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--saios-cyan)" }}>
                    <span>引擎：{runLog.engine}</span>
                    <span>事件：{runLog.eventsCount} 条</span>
                  </div>
                  <div style={{ fontSize: 12, whiteSpace: "pre-wrap", lineHeight: 1.6, maxHeight: 200, overflowY: "auto" }}>
                    {runLog.reply}
                  </div>
                </div>
              ) : (
                <div className="saios-subcard" style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                  输入任意创作分析、脚本拆分或工作台诊断指令，直接调度 DSH 运行时返回结构化结果。
                </div>
              )}
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void handleExecuteTurn()}
                  placeholder="下发指令给 DSH Agent…"
                  className="saios-input"
                />
                <button type="button" disabled={running || !prompt.trim()} onClick={() => void handleExecuteTurn()} className="saios-btn-primary is-sm">
                  <Send size={12} /> {running ? "执行中" : "执行"}
                </button>
              </div>
            </section>

            <section className="saios-panel">
              <div className="saios-panel-head">
                <h2 className="saios-panel-title" style={{ fontSize: 13 }}>本地生图资产</h2>
                <button type="button" onClick={() => navigateSaios("resources")} className="saios-btn-ghost is-sm" style={{ height: 22, fontSize: 10 }}>
                  全部 ›
                </button>
              </div>
              <div className="saios-grid-3" style={{ gap: 6 }}>
                {(imgAssets.length ? imgAssets.map((a) => saiosAssetUrl(a.path)) : ["/home/starlight.webp", "/home/castle.webp", "/home/video-city.webp"]).map((src, i) => (
                  <div key={i} className="saios-thumb" style={{ height: 54 }}><img src={src} alt="" /></div>
                ))}
              </div>
            </section>
          </div>
        </div>

        <aside className="saios-panel">
          <div className="saios-panel-head">
            <h2 className="saios-panel-title"><Sparkles size={14} /> 运行中 Agent 状态</h2>
          </div>
          {loading && !overview && (
            <div className="saios-subcard" style={{ fontSize: 12, color: "var(--saios-muted)", alignItems: "center", padding: "18px 12px" }}>
              正在同步 DSH Agent 队列状态…
            </div>
          )}
          {(overview?.agents ?? []).map((a, idx) => (
            <div key={a.id} className="saios-subcard" style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <img src={idx % 2 === 0 ? "/home/starlight.webp" : "/home/novel.webp"} alt={a.name} className="saios-chat-avatar" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
                  <strong style={{ color: "#fff" }}>{a.name}</strong>
                  <span className="saios-tag">{a.supervision}</span>
                </div>
                <div style={{ fontSize: 10.5, color: "var(--saios-muted)", margin: "4px 0" }}>
                  已执行 {a.executed} 次 · 健康度 {a.health}%
                </div>
                <div className="saios-progress-track">
                  <div className="saios-progress-fill" style={{ width: `${a.health}%` }} />
                </div>
              </div>
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}
