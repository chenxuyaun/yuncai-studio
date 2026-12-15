/**
 * 项目文档页（`/resources/docs/*.md` 与 AKOS 一期起的 `/resources/wiki/*.md`）。
 *
 * 为什么从图库里拆出来：图库是**看图挑图**的地方，文档是拿来读的；
 * 把 .md 塞进瀑布流只能显示成占位块（真机反馈「项目文档不应该在图库里」）。
 * 这里按 Markdown 渲染，左侧列表 + 右侧正文。
 *
 * AKOS 一期（2026-11-20）：顶部加知识库搜索框——检索走 Tauri Rust 通道
 * （`knowledge_search` 命令，CSP 的 connect-src 不含外域，前端不能直接 fetch），
 * 结果点击后打开对应文档并滚动到命中行（渲染时盖 `data-l` 行号锚点）。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { FileText, Loader2, Search } from "lucide-react";

import {
  knowledgeHitResourcePath,
  knowledgeSearch,
  resourceFetchText,
  resourceIndex,
  type KnowledgeHit,
  type ResourceEntry,
} from "../lib/api-resources";
import { renderMarkdown } from "../lib/markdown";

export function DocLibraryPage() {
  const [docs, setDocs] = useState<ResourceEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  /** 正文按「属于哪篇」存：换文档时不必在 effect 里同步清空（避免 set-state-in-effect）。 */
  const [docState, setDocState] = useState<{
    forId: string;
    text: string | null;
    error: string | null;
  } | null>(null);

  // ── 知识库搜索（AKOS 一期）──────────────────────────────────────────
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<KnowledgeHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  /** 待跳转：{文档 id, 命中行}。正文渲染完成后由跳转 effect 消费并清空。 */
  const [pendingJump, setPendingJump] = useState<{ forId: string; line: number } | null>(null);
  const bodyRef = useRef<HTMLElement | null>(null);

  const loadDocs = (onDone?: (list: ResourceEntry[]) => void) => {
    resourceIndex()
      .then((list) => {
        const onlyDocs = list.filter((entry) => entry.kind === "doc");
        setDocs(onlyDocs);
        setActiveId((current) => current ?? onlyDocs[0]?.id ?? null);
        setError(null);
        onDone?.(onlyDocs);
      })
      .catch((cause: unknown) => {
        setError(String(cause));
      })
      .finally(() => {
        setLoading(false);
      });
  };

  useEffect(() => {
    let alive = true;
    loadDocs(() => {
      /* 首次加载没有后续动作 */
    });
    return () => {
      alive = false;
    };
  }, []);

  const active = useMemo(() => docs.find((doc) => doc.id === activeId) ?? null, [docs, activeId]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const id = active.id;
    resourceFetchText(active.thumb)
      .then((body) => {
        if (alive) setDocState({ forId: id, text: body, error: null });
      })
      .catch((cause: unknown) => {
        if (alive) setDocState({ forId: id, text: null, error: String(cause).slice(0, 160) });
      });
    return () => {
      alive = false;
    };
  }, [active]);

  // 只显示「当前这篇」的结果；换文档时旧结果自然不匹配，无需手动清空。
  const current = docState && active && docState.forId === active.id ? docState : null;
  const text = current?.text ?? null;
  const textError = current?.error ?? null;

  const html = useMemo(
    () => (text === null ? "" : renderMarkdown(text, { lineAnchors: true })),
    [text],
  );

  /** 搜索提交：结果非空时展示列表；每条都可点。 */
  const runSearch = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearching(true);
    setSearchError(null);
    knowledgeSearch(trimmed, 10)
      .then((results) => {
        setHits(results);
      })
      .catch((cause: unknown) => {
        setHits(null);
        setSearchError(String(cause).slice(0, 160));
      })
      .finally(() => {
        setSearching(false);
      });
  };

  /** 命中跳转：切文档（必要时先补拉清单），正文渲染后滚到命中行。
   *  注意：检索服务 docId（raw-DEMO）与桌面清单 id（DOC-DEMO）不同体系，按 thumb 路径匹配。 */
  const openHit = (hit: KnowledgeHit) => {
    const path = knowledgeHitResourcePath(hit);
    if (!path) {
      setSearchError("这条结果没有可打开的文档");
      return;
    }
    const jump = (entry: ResourceEntry) => {
      setActiveId(entry.id);
      setPendingJump({ forId: entry.id, line: hit.line });
    };
    const entry = docs.find((doc) => doc.thumb === path);
    if (entry) {
      jump(entry);
      return;
    }
    // 清单里没有（wiki 新页 / 索引过期）→ 重拉一次再试。
    loadDocs((list) => {
      const retry = list.find((doc) => doc.thumb === path);
      if (retry) {
        jump(retry);
      } else {
        setSearchError(`本地清单里找不到 ${hit.docId}（部署同步前 wiki 页可能还没进索引）`);
      }
    });
  };

  /** pendingJump 到位（正文已渲染且是目标文档）→ 滚动 + 高亮，然后清空。 */
  useEffect(() => {
    if (!pendingJump || !current || !current.text || current.forId !== pendingJump.forId) return;
    const container = bodyRef.current;
    const target =
      container?.querySelector(`[data-l="${pendingJump.line}"]`) ??
      container?.querySelector("[data-l]");
    if (target) {
      target.scrollIntoView({ block: "center" });
      const mark = target as HTMLElement;
      mark.style.backgroundColor = "rgba(250, 204, 21, 0.35)";
      window.setTimeout(() => {
        mark.style.backgroundColor = "";
      }, 2200);
    }
    setPendingJump(null);
  }, [pendingJump, current]);

  return (
    <div className="flex h-full min-h-0">
      <aside className="w-[224px] shrink-0 overflow-y-auto border-r border-hairline px-2 py-2" data-doc-list>
        {loading && (
          <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-fg-muted">
            <Loader2 size={12} className="animate-spin" />
            正在拉文档清单…
          </div>
        )}
        {error && !loading && (
          <div className="px-2 py-1 text-[11px] text-rose-500">清单没拉到：{error}</div>
        )}
        {!loading &&
          !error &&
          docs.map((doc) => (
            <button
              key={doc.id}
              onClick={() => setActiveId(doc.id)}
              data-doc-item={doc.id}
              className={`mb-1 flex w-full items-start gap-1.5 rounded-[6px] px-2 py-1.5 text-left text-[12px] ${
                doc.id === activeId ? "bg-brand-soft text-brand" : "text-fg-muted hover:bg-canvas"
              }`}
            >
              <FileText size={13} strokeWidth={1.5} className="mt-[2px] shrink-0" />
              <span className="min-w-0 flex-1 truncate" title={doc.title}>
                {doc.title || doc.id}
              </span>
            </button>
          ))}
        {!loading && !error && docs.length === 0 && (
          <div className="px-2 py-1 text-[11px] text-fg-muted">没有文档</div>
        )}
      </aside>

      <section className="flex min-w-0 flex-1 flex-col overflow-hidden px-5 py-4" data-doc-body>
        {/* 搜索框（AKOS 一期）：检索服务 https://yuncai.site/knowledge/search 的桌面端入口 */}
        <div className="mb-2 flex shrink-0 items-center gap-1.5" data-doc-search>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-[6px] border border-hairline bg-canvas px-2 py-1">
            <Search size={13} strokeWidth={1.5} className="shrink-0 text-fg-muted" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") runSearch();
              }}
              placeholder="搜索知识库（文档 + wiki）"
              data-doc-search-input
              className="min-w-0 flex-1 bg-transparent text-[12px] text-fg outline-none placeholder:text-fg-muted"
            />
          </div>
          <button
            type="button"
            onClick={runSearch}
            disabled={searching || !query.trim()}
            data-doc-search-submit
            className="shrink-0 rounded-[6px] border border-hairline px-2 py-1 text-[12px] text-fg-muted hover:text-fg disabled:opacity-50"
          >
            {searching ? "搜索中…" : "搜索"}
          </button>
          {hits !== null && (
            <button
              type="button"
              onClick={() => {
                setHits(null);
                setSearchError(null);
              }}
              data-doc-search-clear
              className="shrink-0 text-[11px] text-fg-muted hover:text-fg"
            >
              收起
            </button>
          )}
        </div>

        {searchError && (
          <p className="mb-2 shrink-0 text-[11px] text-rose-500" data-doc-search-error>
            {searchError}
          </p>
        )}
        {hits !== null && hits.length === 0 && !searching && (
          <p className="mb-2 shrink-0 text-[11px] text-fg-muted" data-doc-search-empty>
            没有命中（换个说法，或等部署同步后重试）
          </p>
        )}
        {hits !== null && hits.length > 0 && (
          <ul className="mb-3 max-h-[38%] shrink-0 space-y-1 overflow-y-auto" data-doc-search-results>
            {hits.map((hit) => {
              const hitPath = knowledgeHitResourcePath(hit);
              const label =
                docs.find((doc) => hitPath !== null && doc.thumb === hitPath)?.title ?? hit.file;
              return (
                <li key={hit.id}>
                  <button
                    type="button"
                    onClick={() => openHit(hit)}
                    data-doc-search-hit={hit.id}
                    className="w-full rounded-[6px] border border-hairline px-2 py-1.5 text-left hover:bg-canvas"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[12px] text-brand">{hit.heading || label}</span>
                      <span className="shrink-0 text-[10px] text-fg-muted">
                        {hit.docId}#L{hit.line}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-fg-muted">
                      {hit.snippet}
                    </p>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto" ref={bodyRef} data-doc-scroll>
          {!active && !loading && <p className="text-[12px] text-fg-muted">左侧选一篇文档。</p>}
          {active && textError && <p className="text-[12px] text-rose-500">文档读取失败：{textError}</p>}
          {active && !textError && text === null && (
            <p className="flex items-center gap-1.5 text-[12px] text-fg-muted">
              <Loader2 size={12} className="animate-spin" />
              正在读取…
            </p>
          )}
          {active && text !== null && (
            <>
              <div className="mb-2 text-[11px] text-fg-muted" data-doc-source>
                {active.thumb}
              </div>
              <div
                className="md-body text-[13px] leading-relaxed text-fg"
                data-doc-rendered
                /* renderMarkdown 先转义再拼标签，输出只含我们自己的元素 */
                dangerouslySetInnerHTML={{ __html: html }}
              />
            </>
          )}
        </div>
      </section>
    </div>
  );
}
