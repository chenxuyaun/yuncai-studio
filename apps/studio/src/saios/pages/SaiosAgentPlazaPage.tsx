import { useCallback, useState } from "react";
import { BookOpen, Play, Plus, RefreshCw, Search, Sparkles, Star } from "lucide-react";
import {
  type DshSkillEntry,
  downloadTextFile,
  navigateWithContext,
  saiosRpc,
  useSaiosInit,
} from "../saios-api";

// P2 在线工作流广场：yuncai-site 的 /site-api/marketplace 通道（文件存储 + 管理员审核）
const MARKETPLACE_BASE = "https://yuncai.site/site-api";

interface OnlineSkillSummary {
  slug: string;
  name: string;
  description: string;
  category: string;
  author: string;
  likes: number;
  publishedAt: number;
}

export function SaiosAgentPlazaPage() {
  const [view, setView] = useState<"local" | "online">("local");
  const [skills, setSkills] = useState<DshSkillEntry[]>([]);
  const [onlineSkills, setOnlineSkills] = useState<OnlineSkillSummary[]>([]);
  const [onlineQuery, setOnlineQuery] = useState("");
  const [onlineSort, setOnlineSort] = useState<"likes" | "newest">("likes");
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [cat, setCat] = useState("全部");
  const [skillQuery, setSkillQuery] = useState("");
  const [selected, setSelected] = useState<DshSkillEntry | null>(null);
  const [fullSkillMd, setFullSkillMd] = useState("");
  const [showFullMd, setShowFullMd] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newBody, setNewBody] = useState("");
  const [testPrompt, setTestPrompt] = useState("");
  const [testReply, setTestReply] = useState("");
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await saiosRpc<{ total: number; enabled: number; items: DshSkillEntry[] }>("dsh_skills_list");
      setError("");
      setSkills(res.items ?? []);
      if (res.items?.length) {
        setSelected((prev) => (prev ? res.items.find((x) => x.id === prev.id) ?? res.items[0] : res.items[0]));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loading = useSaiosInit(load);

  const categories = ["全部", ...Array.from(new Set(skills.map((s) => s.category)))];
  const filtered = skills.filter((s) => {
    const matchCat = cat === "全部" || s.category === cat;
    const q = skillQuery.trim().toLowerCase();
    const matchQ =
      !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  const handleToggle = async (s: DshSkillEntry) => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await saiosRpc<{ items: DshSkillEntry[] }>("dsh_skill_toggle", {
        id: s.id,
        enabled: !s.enabled,
      });
      setSkills(res.items);
      if (selected?.id === s.id) {
        setSelected(res.items.find((x) => x.id === s.id) ?? null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleLoadFullDetail = async () => {
    if (!selected) return;
    if (showFullMd) {
      setShowFullMd(false);
      return;
    }
    try {
      const res = await saiosRpc<{ content: string }>("dsh_skill_detail", { id: selected.id });
      setFullSkillMd(res.content);
      setShowFullMd(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCreateSkill = async () => {
    if (saving) return;
    if (!newSlug.trim()) {
      setError("请填写技能英文 Slug（如 copywriting-helper）");
      return;
    }
    setSaving(true);
    try {
      setError("");
      const res = await saiosRpc<{ items: DshSkillEntry[] }>("dsh_skill_save", {
        slug: newSlug.trim(),
        name: newName.trim() || newSlug.trim(),
        description: newDesc.trim() || "自定义工作区技能",
        body: newBody.trim() || "# 执行规范\n按照用户指令输出结构化专业结果。",
      });
      setSkills(res.items);
      const created = res.items.find((x) => x.id === `saios-custom:${newSlug.trim().toLowerCase()}`);
      if (created) setSelected(created);
      setNewSlug("");
      setNewName("");
      setNewDesc("");
      setNewBody("");
      setShowCreate(false);
      setStatusMsg("自定义 DSH SKILL.md 已创建并即时生效");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleRunWithSkill = async () => {
    if (!selected || !testPrompt.trim() || running) return;
    setRunning(true);
    setError("");
    try {
      const res = await saiosRpc<{ reply: string; engine: string }>("dsh_run_agent_turn", {
        prompt: `[使用技能 ${selected.name} 规范]\n${selected.description}\n\n用户任务：${testPrompt}`,
        preferSdkRuntime: false,
      });
      setTestReply(`[${res.engine}]\n${res.reply}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  // P2 工作流分享广场（本地分享态）：导出技能为可分享文件，导入他人的技能文件
  const handleExportSkill = async () => {
    if (!selected) return;
    try {
      const detail = await saiosRpc<{ content: string }>("dsh_skill_detail", { id: selected.id });
      const slug = selected.id.replace(/^saios-custom:/, "").replace(/^.+[:/]/, "");
      downloadTextFile(
        `${slug || "skill"}.yuncai-skill.json`,
        JSON.stringify(
          {
            schema: "yuncai-skill@1",
            slug,
            name: selected.name,
            description: selected.description,
            body: detail.content,
          },
          null,
          2,
        ),
        "application/json;charset=utf-8",
      );
      setStatusMsg(`已导出技能「${selected.name}」，把文件发给同好即可导入`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // P2 在线广场：拉取已审核上架的技能列表
  const loadOnline = useCallback(async () => {
    setOnlineBusy(true);
    try {
      const url = `${MARKETPLACE_BASE}/marketplace/skills?q=${encodeURIComponent(onlineQuery.trim())}&sort=${onlineSort}`;
      const res = await fetch(url, { method: "GET" });
      if (!res.ok) throw new Error(`广场暂不可达（${res.status}）`);
      const json = (await res.json()) as { items?: OnlineSkillSummary[] };
      setOnlineSkills(json.items ?? []);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setOnlineSkills([]);
    } finally {
      setOnlineBusy(false);
    }
  }, [onlineQuery, onlineSort]);

  // 一键安装：拉正文 → 落本地自定义技能目录，即时生效
  const installOnline = async (s: OnlineSkillSummary) => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch(`${MARKETPLACE_BASE}/marketplace/skills/${encodeURIComponent(s.slug)}`);
      if (!res.ok) throw new Error(`拉取技能正文失败（${res.status}）`);
      const json = (await res.json()) as { body?: string; name?: string; description?: string };
      if (!json.body?.trim()) throw new Error("技能正文为空");
      const saved = await saiosRpc<{ items: DshSkillEntry[] }>("dsh_skill_save", {
        slug: s.slug,
        name: json.name?.trim() || s.name,
        description: json.description?.trim() || s.description,
        body: json.body,
      });
      setSkills(saved.items);
      setView("local");
      const installed = saved.items.find((x) => x.id === `saios-custom:${s.slug.toLowerCase()}`);
      if (installed) setSelected(installed);
      setStatusMsg(`已安装广场技能「${s.name}」并即时生效`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const likeOnline = async (s: OnlineSkillSummary) => {
    try {
      const res = await fetch(`${MARKETPLACE_BASE}/marketplace/skills/${encodeURIComponent(s.slug)}/like`, {
        method: "POST",
      });
      if (!res.ok) throw new Error(`点赞失败（${res.status}）`);
      setOnlineSkills((prev) =>
        prev.map((x) => (x.slug === s.slug ? { ...x, likes: x.likes + 1 } : x)),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // 把当前选中技能发布到广场（进入管理员待审核队列）
  const publishSelected = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const detail = await saiosRpc<{ content: string }>("dsh_skill_detail", { id: selected.id });
      const slug = selected.id.replace(/^saios-custom:/, "").replace(/^.+[:/]/, "");
      const res = await fetch(`${MARKETPLACE_BASE}/marketplace/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug,
          name: selected.name,
          description: selected.description,
          category: selected.category,
          body: detail.content,
        }),
      });
      if (!res.ok) throw new Error(`发布失败（${res.status}）`);
      setStatusMsg(`技能「${selected.name}」已提交到广场，管理员审核后上架`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleImportSkillFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as {
          schema?: string;
          slug?: string;
          name?: string;
          description?: string;
          body?: string;
        };
        if (parsed.schema !== "yuncai-skill@1") {
          setError("不是云章技能文件（缺少 schema: yuncai-skill@1）");
          return;
        }
        if (!parsed.slug?.trim() || !parsed.body?.trim()) {
          setError("技能文件缺少 slug 或正文");
          return;
        }
        setSaving(true);
        const res = await saiosRpc<{ items: DshSkillEntry[] }>("dsh_skill_save", {
          slug: parsed.slug.trim(),
          name: parsed.name?.trim() || parsed.slug.trim(),
          description: parsed.description?.trim() || "导入的分享技能",
          body: parsed.body,
        });
        setSkills(res.items);
        const imported = res.items.find(
          (x) => x.id === `saios-custom:${parsed.slug!.trim().toLowerCase()}`,
        );
        if (imported) setSelected(imported);
        setStatusMsg(`已导入分享技能「${imported?.name ?? parsed.slug}」并即时生效`);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setSaving(false);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">智能体与 DSH 技能广场</h1>
          <p className="saios-page-subtitle">
            真实扫描 <code>~/.dsh/skills</code>、工作区 <code>.agents/skills</code> 与自定义技能目录 · 共 {loading && skills.length === 0 ? "…" : skills.length} 个本地技能
          </p>
        </div>
        <div className="saios-head-actions">
          <button type="button" onClick={() => setShowCreate((v) => !v)} className="saios-btn-primary is-sm">
            <Plus size={12} /> {showCreate ? "收起新建" : "新建自定义 Skill"}
          </button>
          <button
            type="button"
            onClick={() => void handleExportSkill()}
            disabled={!selected}
            className="saios-btn-ghost is-sm"
            title="把选中技能导出为可分享文件（P2 工作流分享广场 · 本地分享态）"
          >
            <Star size={12} /> 导出分享
          </button>
          <button
            type="button"
            onClick={() => void publishSelected()}
            disabled={!selected || saving}
            className="saios-btn-ghost is-sm"
            title="把选中技能提交到在线广场（管理员审核后上架）"
          >
            <Sparkles size={12} /> 发布到广场
          </button>
          <label className="saios-btn-ghost is-sm" style={{ cursor: "pointer" }} title="导入他人分享的技能文件">
            <Plus size={12} /> 导入技能文件
            <input
              type="file"
              accept=".json,application/json"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportSkillFile(file);
                e.target.value = "";
              }}
            />
          </label>
          <button type="button" onClick={() => void load()} className="saios-btn-ghost is-sm">
            <RefreshCw size={12} /> 重新扫描磁盘
          </button>
        </div>
      </div>

      <div style={{ display: "flex", gap: 8 }}>
        <button
          type="button"
          onClick={() => setView("local")}
          className={`saios-pill ${view === "local" ? "is-active" : ""}`}
        >
          本地技能
        </button>
        <button
          type="button"
          onClick={() => {
            setView("online");
            if (onlineSkills.length === 0) void loadOnline();
          }}
          className={`saios-pill ${view === "online" ? "is-active" : ""}`}
        >
          在线广场
        </button>
      </div>

      {statusMsg && <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>✓ {statusMsg}</div>}
      {error && <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>⚠ {error}</div>}

      {showCreate && (
        <section className="saios-panel" style={{ gap: 10 }}>
          <h2 className="saios-panel-title">编写本地 SKILL.md 技能</h2>
          <div className="saios-grid-3" style={{ gap: 8 }}>
            <input value={newSlug} onChange={(e) => setNewSlug(e.target.value)} placeholder="英文标识 slug（如 xhs-copywriter）" className="saios-input" />
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="显示名称" className="saios-input" />
            <input value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="一句话触发描述" className="saios-input" />
          </div>
          <textarea rows={3} value={newBody} onChange={(e) => setNewBody(e.target.value)} placeholder="SKILL.md 正文指令规则…" className="saios-textarea" />
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="button" disabled={saving} onClick={() => void handleCreateSkill()} className="saios-btn-primary is-sm">{saving ? "保存中…" : "保存并挂载技能"}</button>
          </div>
        </section>
      )}

      {view === "local" && (
      <div className="saios-cols-2-rail">
        <div className="saios-stack">
          <section className="saios-hero-banner">
            <div>
              <span className="saios-pill is-active" style={{ marginBottom: 8 }}>🔥 DSH 运行时能力中心</span>
              <h2 className="saios-page-title" style={{ fontSize: 25 }}>
                {selected ? selected.name : "大肥鱼 · DSH 技能生态"}
              </h2>
              <p className="saios-page-subtitle" style={{ maxWidth: 520 }}>
                {selected ? selected.description : "点击任意技能卡查看完整 SKILL.md、开关启用状态并直接运行验证"}
              </p>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12, flexWrap: "wrap" }}>
                {selected && (
                  <>
                    <button type="button" disabled={saving} onClick={() => void handleToggle(selected)} className="saios-btn-primary is-sm">
                      {selected.enabled ? "已启用（点击停用）" : "已停用（点击启用）"}
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateWithContext("dialogue", { skillId: selected.id })}
                      className="saios-btn-ghost is-sm"
                    >
                      挂载到对话中枢 →
                    </button>
                  </>
                )}
              </div>
            </div>
            <img src="/home/whale.webp" alt="智能体中心" className="saios-hero-art" />
          </section>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {categories.map((c) => (
                <button key={c} type="button" onClick={() => setCat(c)} className={`saios-pill ${cat === c ? "is-active" : ""}`}>
                  {c}
                </button>
              ))}
            </div>
            <div style={{ position: "relative" }}>
              <Search size={12} style={{ position: "absolute", left: 9, top: 8, color: "var(--saios-muted)" }} />
              <input
                value={skillQuery}
                onChange={(e) => setSkillQuery(e.target.value)}
                placeholder="筛选本地 Skill…"
                className="saios-input"
                style={{ width: 170, height: 28, paddingLeft: 26, fontSize: 12 }}
              />
            </div>
          </div>

          <div className="saios-grid-4">
            {skills.length > 0 && filtered.length === 0 && (
              <div
                className="saios-subcard"
                style={{ gridColumn: "1 / -1", flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "14px 16px" }}
              >
                <span style={{ fontSize: 12.5, color: "var(--saios-muted)" }}>未找到匹配的 Skill 技能</span>
                <button
                  type="button"
                  onClick={() => {
                    setSkillQuery("");
                    setCat("全部");
                  }}
                  className="saios-btn-ghost is-sm"
                >
                  清空筛选
                </button>
              </div>
            )}
            {filtered.map((a, idx) => (
              <div
                key={a.id}
                onClick={() => {
                  setSelected(a);
                  setShowFullMd(false);
                  setFullSkillMd("");
                  setTestReply("");
                }}
                className={`saios-panel is-clickable ${selected?.id === a.id ? "is-active" : ""}`}
                style={{ padding: 14, justifyContent: "space-between", cursor: "pointer" }}
              >
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <span className="saios-tag is-cyan">{a.source}</span>
                    <span style={{ fontSize: 10.5, color: a.enabled ? "var(--saios-emerald)" : "var(--saios-muted)" }}>
                      {a.enabled ? "● 启用" : "○ 停用"}
                    </span>
                  </div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "#fff" }}>{a.name}</div>
                  <p style={{ margin: "6px 0 0", fontSize: 11.5, lineHeight: 1.5, color: "var(--saios-muted)", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                    {a.description}
                  </p>
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: "1px solid var(--saios-line)", paddingTop: 9, marginTop: 8 }}>
                  <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--saios-amber)" }}>
                    <Star size={11} fill="currentColor" /> #{idx + 1} · {a.category}
                  </span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleToggle(a);
                    }}
                    className={a.enabled ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                  >
                    {a.enabled ? "已启用" : "启用"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        <aside className="saios-panel" style={{ gap: 10 }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title"><Sparkles size={14} /> 技能指令实测台</h2>
            {selected && (
              <button type="button" onClick={() => void handleLoadFullDetail()} className="saios-btn-ghost is-sm">
                <BookOpen size={11} /> {showFullMd ? "看摘要" : "完整 MD"}
              </button>
            )}
          </div>
          {selected && (
            <>
              <div className="saios-subcard" style={{ fontSize: 11, color: "var(--saios-muted)", maxHeight: 180, overflowY: "auto" }}>
                <strong style={{ color: "#fff", marginBottom: 4 }}>{selected.path}</strong>
                <div style={{ whiteSpace: "pre-wrap" }}>{showFullMd ? fullSkillMd : selected.preview}</div>
              </div>
              <textarea
                rows={3}
                value={testPrompt}
                onChange={(e) => setTestPrompt(e.target.value)}
                placeholder={`输入要交给 ${selected.name} 处理的文本或任务…`}
                className="saios-textarea"
              />
              <button type="button" disabled={running || !testPrompt.trim()} onClick={() => void handleRunWithSkill()} className="saios-btn-primary">
                <Play size={13} /> {running ? "DSH 执行中…" : "执行技能测试"}
              </button>
              {testReply && (
                <pre className="saios-code-box" style={{ margin: 0, maxHeight: 210, overflowY: "auto", whiteSpace: "pre-wrap", fontSize: 11.5 }}>
                  {testReply}
                </pre>
              )}
            </>
          )}
        </aside>
      </div>
      )}

      {view === "online" && (
        <section className="saios-panel" style={{ gap: 12 }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title"><Sparkles size={14} /> 在线工作流广场</h2>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <div style={{ position: "relative" }}>
                <Search size={12} style={{ position: "absolute", left: 9, top: 8, color: "var(--saios-muted)" }} />
                <input
                  value={onlineQuery}
                  onChange={(e) => setOnlineQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void loadOnline();
                  }}
                  placeholder="搜索广场技能…"
                  className="saios-input"
                  style={{ width: 170, height: 28, paddingLeft: 26, fontSize: 12 }}
                />
              </div>
              <button
                type="button"
                onClick={() => setOnlineSort((s) => (s === "likes" ? "newest" : "likes"))}
                className="saios-btn-ghost is-sm"
                title="切换排序"
              >
                {onlineSort === "likes" ? "按热度" : "按最新"}
              </button>
              <button
                type="button"
                onClick={() => void loadOnline()}
                disabled={onlineBusy}
                className="saios-btn-ghost is-sm"
              >
                <RefreshCw size={12} /> {onlineBusy ? "加载中…" : "刷新"}
              </button>
            </div>
          </div>

          <p className="saios-page-subtitle">
            从云章社区安装他人分享的 DSH 技能，或把本地技能发布上去（发布后需管理员审核上架）
          </p>

          <div className="saios-grid-4">
            {onlineBusy && onlineSkills.length === 0 && (
              <div className="saios-subcard" style={{ gridColumn: "1 / -1", padding: "14px 16px", fontSize: 12.5, color: "var(--saios-muted)" }}>
                正在连接广场…
              </div>
            )}
            {!onlineBusy && onlineSkills.length === 0 && (
              <div className="saios-subcard" style={{ gridColumn: "1 / -1", padding: "14px 16px", fontSize: 12.5, color: "var(--saios-muted)" }}>
                广场暂无已上架技能——发布第一个试试？也检查下网络是否能访问 yuncai.site。
              </div>
            )}
            {onlineSkills.map((s) => (
              <div key={s.slug} className="saios-panel" style={{ padding: 14, justifyContent: "space-between" }}>
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <span className="saios-tag is-cyan">{s.category || "分享"}</span>
                    <span style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>
                      {new Date(s.publishedAt).toLocaleDateString("zh-CN")}
                    </span>
                  </div>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: "#fff" }}>{s.name}</div>
                  <p style={{ margin: "6px 0 0", fontSize: 11.5, lineHeight: 1.5, color: "var(--saios-muted)", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                    {s.description}
                  </p>
                  <div style={{ marginTop: 6, fontSize: 10.5, color: "var(--saios-muted)" }}>作者：{s.author || "匿名"}</div>
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderTop: "1px solid var(--saios-line)", paddingTop: 9, marginTop: 8 }}>
                  <button
                    type="button"
                    onClick={() => void likeOnline(s)}
                    className="saios-btn-ghost is-sm"
                    title="点赞"
                  >
                    <Star size={11} /> {s.likes}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void installOnline(s)}
                    className="saios-btn-primary is-sm"
                  >
                    一键安装
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
