import { useCallback, useRef, useState, type ChangeEvent } from "react";
import { Download, Folder, Pencil, Plus, Save, Search, Sparkles, Trash2, Upload } from "lucide-react";
import { bindWorkToPendingProject } from "../../core/works/project-work.model";
import { knowledgeSearch, type KnowledgeHit } from "../../lib/api-resources";
import {
  consumePageContext,
  downloadTextFile,
  formatUnixTime,
  navigateSaios,
  navigateWithContext,
  saiosRpc,
  useSaiosInit,
  type KnowledgeDoc,
} from "../saios-api";

export function SaiosKnowledgePage() {
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [folder, setFolder] = useState("全部文档");
  const [filterQuery, setFilterQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newCat, setNewCat] = useState("创作规范");
  const [newContent, setNewContent] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editCat, setEditCat] = useState("");
  const [editContent, setEditContent] = useState("");
  const [question, setQuestion] = useState("");
  const [ragAnswer, setRagAnswer] = useState("");
  const [asking, setAsking] = useState(false);
  // 在线知识库（AKOS）检索与本地筛选是两条独立链路：
  // 在线失败不清空本地文档，也不覆盖已输入的关键词。
  const [onlineQuery, setOnlineQuery] = useState("");
  const [onlineHits, setOnlineHits] = useState<KnowledgeHit[] | null>(null);
  const [onlineState, setOnlineState] = useState<"idle" | "loading" | "ok" | "empty" | "error">("idle");
  const [onlineError, setOnlineError] = useState("");
  const onlineSeqRef = useRef(0);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");
  const pendingProjectIdRef = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await saiosRpc<{ docs: KnowledgeDoc[] }>("saios_knowledge_list");
      setError("");
      setDocs(res.docs ?? []);
      const ctx = consumePageContext<{ docId?: string; workId?: string; projectId?: string }>("knowledge");
      if (ctx?.projectId) pendingProjectIdRef.current = ctx.projectId;
      const targetDocId = ctx?.docId || ctx?.workId;
      if (res.docs?.length) {
        setSelectedId((prev) => {
          if (targetDocId && res.docs.some((d) => d.id === targetDocId)) {
            return targetDocId;
          }
          return res.docs.some((d) => d.id === prev) ? prev : res.docs[0].id;
        });
      }
      if (targetDocId) {
        setStatusMsg("已定位到所选知识文档");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useSaiosInit(load);

  const categories = ["全部文档", ...Array.from(new Set(docs.map((d) => d.category)))];
  const shown = docs.filter((d) => {
    const matchFolder = folder === "全部文档" || d.category === folder;
    const q = filterQuery.trim().toLowerCase();
    const matchQ =
      !q ||
      d.title.toLowerCase().includes(q) ||
      d.content.toLowerCase().includes(q) ||
      d.tags.some((t) => t.toLowerCase().includes(q));
    return matchFolder && matchQ;
  });
  const active = shown.find((d) => d.id === selectedId) ?? shown[0];

  const handleAdd = async () => {
    if (saving) return;
    if (!newTitle.trim() || !newContent.trim()) {
      setError("请填写文档标题与正文");
      return;
    }
    setSaving(true);
    try {
      setError("");
      const res = await saiosRpc<{ docs: KnowledgeDoc[] }>("saios_knowledge_add_doc", {
        title: newTitle.trim(),
        category: newCat.trim() || "通用文档",
        content: newContent.trim(),
        tags: [newCat.trim() || "笔记"],
      });
      setDocs(res.docs);
      if (res.docs.length) {
        setSelectedId(res.docs[0].id);
        if (pendingProjectIdRef.current) {
          await bindWorkToPendingProject("knowledge", res.docs[0].id, pendingProjectIdRef.current);
        }
      }
      setNewTitle("");
      setNewContent("");
      setShowAdd(false);
      setStatusMsg("知识文档已写入本地存储并同步导出 .md");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!active || saving) return;
    if (!editTitle.trim() || !editContent.trim()) {
      setError("文档标题和正文不能为空");
      return;
    }
    setSaving(true);
    try {
      setError("");
      const res = await saiosRpc<{ docs: KnowledgeDoc[] }>("saios_knowledge_update_doc", {
        id: active.id,
        title: editTitle.trim(),
        category: editCat.trim() || active.category,
        content: editContent.trim(),
        tags: active.tags,
      });
      setDocs(res.docs);
      setEditing(false);
      setStatusMsg(`文档《${editTitle.trim()}》修改已保存`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleUploadFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file || saving) return;
    setSaving(true);
    try {
      setError("");
      const text = await file.text();
      const res = await saiosRpc<{ docs: KnowledgeDoc[] }>("saios_knowledge_add_doc", {
        title: file.name,
        category: "导入文档",
        content: text.slice(0, 120_000),
        tags: ["导入"],
      });
      setDocs(res.docs);
      if (res.docs.length) {
        setSelectedId(res.docs[0].id);
        if (pendingProjectIdRef.current) {
          await bindWorkToPendingProject("knowledge", res.docs[0].id, pendingProjectIdRef.current);
        }
      }
      setStatusMsg(`已导入本地文档 ${file.name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (saving) return;
    setSaving(true);
    try {
      setError("");
      const res = await saiosRpc<{ docs: KnowledgeDoc[] }>("saios_knowledge_delete_doc", { id });
      setDocs(res.docs);
      if (selectedId === id && res.docs.length) setSelectedId(res.docs[0].id);
      setStatusMsg("知识文档已删除");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleOnlineSearch = async () => {
    const query = onlineQuery.trim();
    if (!query) {
      setOnlineState("idle");
      setOnlineHits(null);
      setOnlineError("");
      return;
    }
    const seq = onlineSeqRef.current + 1;
    onlineSeqRef.current = seq;
    setOnlineState("loading");
    setOnlineError("");
    try {
      const hits = await knowledgeSearch(query, 10);
      // 只接受最后一次请求的结果：慢的旧响应不能覆盖新关键词。
      if (seq !== onlineSeqRef.current) return;
      setOnlineHits(hits);
      setOnlineState(hits.length > 0 ? "ok" : "empty");
    } catch (e) {
      if (seq !== onlineSeqRef.current) return;
      setOnlineHits(null);
      setOnlineState("error");
      setOnlineError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleAskRag = async () => {    if (!question.trim() || asking) return;
    setAsking(true);
    setError("");
    try {
      const res = await saiosRpc<{ answer: string; citations: { title: string }[] }>("saios_knowledge_ask_rag", { question });
      const cites = res.citations?.map((c) => c.title).join("、");
      setRagAnswer(`${res.answer}${cites ? `\n\n[参考文档] ${cites}` : ""}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAsking(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">知识库 · RAG 检索中心</h1>
          <p className="saios-page-subtitle">本地持久知识文档库 · 支持在线编辑、导入 Markdown / TXT 与检索增强问答</p>
        </div>
        <div className="saios-head-actions">
          <label className="saios-btn-ghost" style={{ cursor: "pointer" }}>
            <Upload size={14} /> 导入本地文件
            <input type="file" accept=".md,.txt,.json,.yaml" hidden onChange={(e) => void handleUploadFile(e)} />
          </label>
          <button type="button" onClick={() => setShowAdd((v) => !v)} className="saios-btn-primary">
            <Plus size={14} /> {showAdd ? "收起新建" : "新建文档"}
          </button>
        </div>
      </div>

      {statusMsg && <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>✓ {statusMsg}</div>}
      {error && (
        <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>
          ⚠ {error}
        </div>
      )}

      <section className="saios-panel" style={{ gap: 10 }} aria-labelledby="online-knowledge-title">
        <div className="saios-panel-head">
          <h2 id="online-knowledge-title" className="saios-panel-title">
            <Search size={14} style={{ display: "inline" }} /> 在线知识库检索（AKOS）
          </h2>
          <span className="saios-page-subtitle">桌面端与 Web 共用同一条 Rust 检索通道 · 来源：yuncai.site</span>
        </div>
        <form
          style={{ display: "flex", gap: 8 }}
          onSubmit={(event) => {
            event.preventDefault();
            void handleOnlineSearch();
          }}
        >
          <input
            value={onlineQuery}
            onChange={(event) => setOnlineQuery(event.target.value)}
            placeholder="检索谋篇、交互设计、功能边界、资源页等知识条目…"
            className="saios-input"
            maxLength={200}
            aria-label="在线知识库检索关键词"
          />
          <button type="submit" className="saios-btn-primary is-sm" disabled={onlineState === "loading" || !onlineQuery.trim()}>
            {onlineState === "loading" ? "检索中…" : "检索"}
          </button>
        </form>
        {onlineState === "loading" && (
          <div role="status" className="saios-page-subtitle">正在请求知识库检索服务…</div>
        )}
        {onlineState === "error" && (
          <div role="alert" className="saios-subcard" style={{ borderColor: "rgb(255 176 91 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd9a8" }}>
            在线检索暂不可用：{onlineError}。本地知识文档仍可在下方筛选、编辑和导出。
            <button
              type="button"
              className="saios-btn-ghost is-sm"
              style={{ marginLeft: 8 }}
              onClick={() => void handleOnlineSearch()}
            >
              重试
            </button>
          </div>
        )}
        {onlineState === "empty" && (
          <div className="saios-subcard" style={{ padding: "8px 12px", fontSize: 12, color: "var(--saios-muted)" }}>
            没有匹配「{onlineQuery.trim()}」的在线知识条目；可以换个关键词，或直接在本地文档里查找。
          </div>
        )}
        {onlineHits && onlineHits.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {onlineHits.map((hit) => (
              <div key={`${hit.docId}-${hit.line}`} className="saios-subcard" style={{ padding: "8px 10px", gap: 4 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <strong style={{ fontSize: 12.5, color: "#fff" }}>{hit.heading || hit.docId}</strong>
                  <span className="saios-tag is-cyan">{hit.docId}</span>
                  <span className="saios-tag">L{hit.line}</span>
                  <span style={{ marginLeft: "auto", fontSize: 10.5, color: "var(--saios-muted)" }}>
                    匹配度 {hit.score.toFixed(2)}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--saios-muted)", whiteSpace: "pre-wrap" }}>{hit.snippet}</div>
                {hit.url && (
                  <a href={hit.url} target="_blank" rel="noreferrer" className="text-link" style={{ fontSize: 11 }}>
                    打开来源原文 →
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {showAdd && (
        <section className="saios-panel" style={{ gap: 10 }}>
          <div className="saios-grid-2" style={{ gap: 8 }}>
            <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="文档标题" className="saios-input" />
            <input value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="分类标签" className="saios-input" />
          </div>
          <textarea rows={4} value={newContent} onChange={(e) => setNewContent(e.target.value)} placeholder="输入知识正文内容（将同步存盘并在对话 RAG 与知识图谱中生效）…" className="saios-textarea" />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" disabled={saving} onClick={() => void handleAdd()} className="saios-btn-primary is-sm">{saving ? "保存中…" : "保存文档"}</button>
          </div>
        </section>
      )}

      <div className="saios-cols-3-narrow">
        <section className="saios-panel">
          <h2 className="saios-panel-title">📁 分类目录</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {categories.map((catName) => {
              const cnt = catName === "全部文档" ? docs.length : docs.filter((d) => d.category === catName).length;
              return (
                <button
                  key={catName}
                  type="button"
                  onClick={() => setFolder(catName)}
                  className={`saios-subcard is-clickable ${folder === catName ? "is-active" : ""}`}
                  style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: "8px 11px", fontSize: 12.5 }}
                >
                  <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Folder size={14} style={{ color: "#7ea8ff" }} /> {catName}
                  </span>
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--saios-muted)" }}>{cnt}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="saios-panel" style={{ justifyContent: "space-between" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">文档列表 ({loading && docs.length === 0 ? "…" : shown.length})</h2>
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                {active && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        navigateWithContext("novel", { prompt: `参考设定《${active.title}》：\n${active.content.slice(0, 400)}` });
                        navigateSaios("novel");
                      }}
                      className="saios-btn-ghost is-sm"
                    >
                      送入小说设定 →
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        navigateWithContext("dialogue", { prompt: `请基于设定《${active.title}》延展剧情：\n${active.content.slice(0, 300)}` });
                        navigateSaios("dialogue");
                      }}
                      className="saios-btn-ghost is-sm"
                    >
                      送入对话 →
                    </button>
                  </>
                )}
                <input
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="筛选标题或正文关键词…"
                  className="saios-input"
                  style={{ width: 180, height: 28, fontSize: 11.5 }}
                />
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 310, overflowY: "auto" }}>
              {docs.length > 0 && shown.length === 0 && (
                <div className="saios-subcard" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "12px 14px" }}>
                  <span style={{ fontSize: 12, color: "var(--saios-muted)" }}>未找到匹配的知识文档</span>
                  <button
                    type="button"
                    onClick={() => {
                      setFolder("全部文档");
                      setFilterQuery("");
                    }}
                    className="saios-btn-ghost is-sm"
                  >
                    清空筛选
                  </button>
                </div>
              )}
              {shown.map((d) => (
                <div
                  key={d.id}
                  onClick={() => {
                    setSelectedId(d.id);
                    setEditing(false);
                  }}
                  className={`saios-subcard is-clickable ${active?.id === d.id ? "is-active" : ""}`}
                  style={{ flexDirection: "row", alignItems: "center", gap: 12, cursor: "pointer" }}
                >
                  <span style={{ width: 38, height: 38, borderRadius: 10, display: "grid", placeItems: "center", background: "#3b82f6", color: "#fff", fontFamily: "var(--font-mono)", fontSize: 10.5, fontWeight: 700, flexShrink: 0 }}>
                    MD
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: "#fff" }}>{d.title}</div>
                    <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                      <span className="saios-tag">{d.category}</span>
                      <span className="saios-tag is-cyan">{d.words} 字</span>
                    </div>
                  </div>
                  <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>{formatUnixTime(d.updatedAt)}</span>
                  <button
                    type="button"
                    aria-label="删除文档"
                    disabled={saving}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDelete(d.id);
                    }}
                    className="saios-btn-ghost is-icon is-danger"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700 }}><Search size={13} style={{ display: "inline" }} /> 本地知识库 AI 问答</div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void handleAskRag()}
                placeholder="输入问题，AI 将自动检索上述知识库文档并引用回答…"
                className="saios-input"
              />
              <button type="button" disabled={asking} onClick={() => void handleAskRag()} className="saios-btn-primary is-sm" style={{ whiteSpace: "nowrap" }}>
                <Sparkles size={12} /> {asking ? "检索中…" : "RAG 问答"}
              </button>
            </div>
            {ragAnswer && (
              <pre className="saios-code-box" style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 11.5 }}>{ragAnswer}</pre>
            )}
          </div>
        </section>

        <aside className="saios-panel" style={{ justifyContent: "space-between" }}>
          {active ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1 }}>
              <div className="saios-panel-head">
                <h2 className="saios-panel-title">👁 文档详情</h2>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => downloadTextFile(`${active.title}.md`, active.content, "text/markdown;charset=utf-8")}
                    className="saios-btn-ghost is-icon"
                    aria-label="导出文档"
                  >
                    <Download size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!editing) {
                        setEditTitle(active.title);
                        setEditCat(active.category);
                        setEditContent(active.content);
                      }
                      setEditing((v) => !v);
                    }}
                    className="saios-btn-ghost is-sm"
                  >
                    <Pencil size={11} /> {editing ? "取消" : "编辑"}
                  </button>
                </div>
              </div>
              {editing ? (
                <>
                  <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="saios-input" />
                  <input value={editCat} onChange={(e) => setEditCat(e.target.value)} className="saios-input" />
                  <textarea rows={12} value={editContent} onChange={(e) => setEditContent(e.target.value)} className="saios-textarea" style={{ flex: 1 }} />
                  <button type="button" disabled={saving} onClick={() => void handleSaveEdit()} className="saios-btn-primary is-sm">
                    <Save size={12} /> {saving ? "保存中…" : "保存修改"}
                  </button>
                </>
              ) : (
                <>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "var(--saios-cyan)" }}>{active.title}</div>
                  <pre className="saios-code-box" style={{ margin: 0, whiteSpace: "pre-wrap", maxHeight: 380, overflowY: "auto", fontSize: 12 }}>
                    {active.content}
                  </pre>
                </>
              )}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: "var(--saios-muted)" }}>请选择左侧文档查看正文</div>
          )}
        </aside>
      </div>
    </div>
  );
}
