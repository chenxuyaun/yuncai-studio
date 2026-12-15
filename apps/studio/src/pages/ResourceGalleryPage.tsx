/**
 * 图库页（衣服 / 姿势 / 人物 / 深度…）：数据来自服务器资源索引，图片走 `/api/resources/file`。
 *
 * 为什么要在桌面端做这一页：这些图库原本只在服务端（夸克网盘）上，只能通过接口一个一个取；
 * 现在把索引拉下来做成本地可浏览的网格，看到合适的直接「带入创作台」当参考图。
 *
 * 注意两条硬约束：
 * - 缩略图直接用 `https://yuncai.site` 外链（CSP 的 img-src 已限定到该域名）；
 * - 「带入创作台」必须先下载到本地资产目录（Rust `resource_fetch_image`），
 *   因为创作台把参考图当本地文件用，远端 URL 进不去。
 */
import { useEffect, useMemo, useState } from "react";
import { FileText, ImageOff, Loader2, Search, Sparkles } from "lucide-react";

import {
  filterResources,
  resourceCategories,
  resourceFetchImage,
  resourceFetchText,
  resourceIndex,
  absoluteResourceUrl,
  type ResourceEntry,
} from "../lib/api-resources";
import { loadGalleryPrefs, saveGalleryPrefs } from "../lib/gallery-prefs";
import { MAX_OFFERED_SOURCES, offerSources } from "../lib/assistant-bridge";



/** 一次渲染多少张（6000+ 条全渲染会卡）。 */
const PAGE = 120;


export function ResourceGalleryPage({
  onUseAsReference,
  onOpenAssistant,
}: {
  /** 带入创作台：传本地文件路径（已下载）。 */
  onUseAsReference?: (path: string) => void;
  /** 批量交接后跳到创作台（助手会接手出多参考图计划）。 */
  onOpenAssistant?: () => void;
}) {
  const [entries, setEntries] = useState<ResourceEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // 分类与搜索词记在 localStorage：下次进来接着上次的位置。
  const [prefs] = useState(() => loadGalleryPrefs(typeof window === "undefined" ? null : window.localStorage));
  const [cat, setCat] = useState<string | null>(prefs.cat);
  const [text, setText] = useState(prefs.text);
  /** 大图预览：点卡片打开。 */
  const [detail, setDetail] = useState<ResourceEntry | null>(null);
  /** 文档详情：拉到的原文 / 加载中 / 失败原因。 */
  const [docText, setDocText] = useState<string | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  /** 多选：选中后一次性交给助手做多参考图（最多 4 张）。 */
  const [selected, setSelected] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [broken, setBroken] = useState<Record<string, true>>({});
  // 缩略图实际加载成功/失败计数：CSP 或网络挡住了，这里会立刻显示出来（不是静默）。
  const [loadedCount, setLoadedCount] = useState(0);

  useEffect(() => {
    let alive = true;
    // 初始就是 true（首屏必在加载），effect 里不再同步 setState —— 避免 set-state-in-effect。
    resourceIndex()
      .then((list) => {
        if (!alive) return;
        setEntries(list.filter((entry) => entry.kind !== "doc"));
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setLoadError(String(error));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const categories = useMemo(() => resourceCategories(entries), [entries]);
  const filtered = useMemo(
    () => filterResources(entries, { cat, text }),
    [entries, cat, text],
  );
  const visible = filtered.slice(0, shown);

  /** 勾选/取消一张（上限 4 张，和助手的多参考图上限一致）。 */
  const toggleSelect = (entry: ResourceEntry) => {
    setSelected((current) => {
      if (current.includes(entry.id)) return current.filter((id) => id !== entry.id);
      if (current.length >= MAX_OFFERED_SOURCES) {
        setNote(`最多选 ${MAX_OFFERED_SOURCES} 张（助手一次最多用这么多参考图）`);
        return current;
      }
      return [...current, entry.id];
    });
  };

  /** 把选中的图全部下载到本地，再交给助手（它会按多参考图出计划）。 */
  const bringSelected = async () => {
    if (selected.length === 0) return;
    setBatchBusy(true);
    setNote(null);
    try {
      const picked = entries.filter((entry) => selected.includes(entry.id));
      const paths: string[] = [];
      for (const entry of picked) {
        paths.push(await resourceFetchImage(entry.full || entry.thumb));
      }
      const result = offerSources(paths);
      setSelected([]);
      if (result.accepted > 0) onOpenAssistant?.();
      setNote(
        result.accepted > 0
          ? `已交给你助手 ${result.accepted} 张参考图${result.dropped ? `（${result.dropped} 张超出上限）` : ""}`
          : "没有可带入的图",
      );
    } catch (error) {
      setNote(`批量带入失败：${String(error).slice(0, 80)}`);
    } finally {
      setBatchBusy(false);
    }
  };
  /** 复制原图直链（方便贴给别人，或拿去别处用）。 */
  const copyLink = async (entry: ResourceEntry) => {
    const url = absoluteResourceUrl(entry.full || entry.thumb);
    try {
      await navigator.clipboard.writeText(url);
      setNote(`已复制：${entry.id} 的原图链接`);
    } catch {
      setNote("复制失败：浏览器不允许写剪贴板");
    }
  };
  /** 改分类/搜索时顺手记下来（写失败也不影响浏览）。 */
  const remember = (next: { cat?: string | null; text?: string }) => {
    const merged = {
      cat: next.cat !== undefined ? next.cat : cat,
      text: next.text !== undefined ? next.text : text,
    };
    saveGalleryPrefs(typeof window === "undefined" ? null : window.localStorage, merged);
  };

  const use = async (entry: ResourceEntry) => {
    if (!onUseAsReference) return;
    setBusyId(entry.id);
    setNote(null);
    try {
      const path = await resourceFetchImage(entry.full || entry.thumb);
      onUseAsReference(path);
      setNote(`已带入创作台：${entry.title || entry.id}`);
    } catch (error) {
      setNote(`带入失败：${String(error).slice(0, 80)}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-4 py-2">
        <div className="flex items-center gap-1.5 rounded-[6px] border border-hairline bg-surface px-2 py-1">
          <Search size={12} strokeWidth={2} className="text-fg-muted" />
          <input
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              remember({ text: event.target.value });
              setShown(PAGE);
            }}
            placeholder="搜标题或编号（如 AUT-0001）"
            className="w-[190px] bg-transparent text-[12px] text-fg outline-none"
            data-gallery-search
          />
        </div>
        <button
          onClick={() => {
            setCat(null);
            setShown(PAGE);
          }}
          className={`h-7 rounded-[6px] px-2.5 text-[12px] ${
            cat === null ? "bg-brand-soft text-brand" : "text-fg-muted hover:bg-canvas"
          }`}
          data-gallery-cat=""
        >
          全部 {entries.length}
        </button>
        {categories.map((item) => (
          <button
            key={item.cat}
            onClick={() => {
              setCat(item.cat);
              remember({ cat: item.cat });
              setShown(PAGE);
            }}
            className={`h-7 rounded-[6px] px-2.5 text-[12px] ${
              cat === item.cat ? "bg-brand-soft text-brand" : "text-fg-muted hover:bg-canvas"
            }`}
            data-gallery-cat={item.cat}
          >
            {item.cat} {item.count}
          </button>
        ))}
        {selected.length > 0 && (
          <button
            onClick={() => void bringSelected()}
            disabled={batchBusy}
            data-gallery-use-selected
            className="h-7 rounded-[6px] bg-brand px-2.5 text-[12px] text-white disabled:opacity-50"
          >
            {batchBusy ? "正在带入…" : `带入创作（${selected.length} 张）`}
          </button>
        )}
        <span className="ml-auto text-[11px] text-fg-muted" data-gallery-stats>
          已显示 {visible.length} 张 · 图已加载 {loadedCount} 张
          {Object.keys(broken).length > 0 ? ` · 失败 ${Object.keys(broken).length}` : ""}
        </span>
        {note && (
          <span className="ml-2 text-[11px] text-brand" data-gallery-note>
            {note}
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {loading && (
          <div className="flex items-center gap-2 text-[12px] text-fg-muted">
            <Loader2 size={13} className="animate-spin" />
            正在拉图库索引…
          </div>
        )}
        {loadError && !loading && (
          <div className="rounded-lg border border-dashed border-hairline px-4 py-6 text-[12px] text-fg-muted">
            图库索引没拉到：{loadError}
            <div className="mt-1 text-[11px]">
              服务器需要能访问 `https://yuncai.site/muse/assets/resources/index.json`。
            </div>
          </div>
        )}
        {!loading && !loadError && filtered.length === 0 && (
          <div className="rounded-lg border border-dashed border-hairline px-4 py-6 text-center text-[12px] text-fg-muted">
            这个条件下没有图。
          </div>
        )}

        <div className="columns-2 gap-3 sm:columns-3 lg:columns-4 xl:columns-5">
          {visible.map((entry) => (
            <article
              key={`${entry.cat}-${entry.id}`}
              className="group mb-3 break-inside-avoid cursor-pointer overflow-hidden rounded-xl border border-hairline bg-surface hover:border-[#bfc7bc]"
              onClick={() => {
                setDetail(entry);
                setDocText(null);
                setDocError(null);
                if (entry.kind === "doc") {
                  void resourceFetchText(entry.thumb)
                    .then((text) => setDocText(text))
                    .catch((error) => setDocError(String(error).slice(0, 120)));
                }
              }}
              data-gallery-card={entry.id}
            >
              <div className="relative">
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleSelect(entry);
                  }}
                  data-gallery-select={entry.id}
                  className={`absolute left-1 top-1 z-10 flex h-5 w-5 items-center justify-center rounded border text-[10px] ${
                    selected.includes(entry.id)
                      ? "border-brand bg-brand text-white"
                      : "border-white/70 bg-black/30 text-transparent hover:text-white/70"
                  }`}
                  title={selected.includes(entry.id) ? "取消选择" : "选中（可多选，最多 4 张）"}
                >
                  ✓
                </button>
                {entry.kind === "doc" ? (
                  <div
                    className="flex w-full flex-col items-center justify-center gap-1 bg-canvas text-[10px] text-fg-muted"
                    style={{ aspectRatio: "3 / 4" }}
                    title={entry.title}
                  >
                    <FileText size={16} strokeWidth={1.5} />
                    文档
                  </div>
                ) : broken[entry.id] ? (
                  <div
                    className="flex w-full items-center justify-center bg-canvas text-[10px] text-fg-muted"
                    style={{ aspectRatio: "3 / 4" }}
                  >
                    <ImageOff size={14} strokeWidth={1.5} />
                  </div>
                ) : (
                  <img
                    src={absoluteResourceUrl(entry.thumb)}
                    alt={entry.title}
                    loading="lazy"
                    decoding="async"
                    onLoad={() => setLoadedCount((value) => value + 1)}
                    onError={() => setBroken((current) => ({ ...current, [entry.id]: true }))}
                    className="w-full bg-canvas object-cover"
                    style={{ aspectRatio: "3 / 4" }}
                  />
                )}
              </div>
              <div className="px-2 py-1.5">
                <div className="truncate text-[11px] text-fg" title={entry.title}>
                  {entry.title || entry.id}
                </div>
                <div className="mt-0.5 flex items-center justify-between">
                  <span className="text-[10px] text-fg-muted">{entry.cat}</span>
                  {entry.kind === "doc" ? (
                    <span className="text-[10px] text-fg-muted">文档</span>
                  ) : (
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      void use(entry);
                    }}
                    disabled={busyId !== null}
                    className="flex items-center gap-1 text-[10px] text-brand disabled:opacity-40"
                    data-gallery-use={entry.id}
                  >
                    {busyId === entry.id ? (
                      <Loader2 size={10} className="animate-spin" />
                    ) : (
                      <Sparkles size={10} strokeWidth={2} />
                    )}
                    带入创作
                  </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>

        {shown < filtered.length && (
          <div className="flex justify-center py-3">
            <button
              onClick={() => setShown((value) => value + PAGE)}
              className="h-8 rounded-[6px] border border-hairline px-3 text-[12px] text-fg-muted hover:bg-canvas"
              data-gallery-more
            >
              继续加载（还有 {filtered.length - shown} 张）
            </button>
          </div>
        )}
      {detail && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={() => setDetail(null)}
          data-gallery-detail
        >
          <div
            className="flex max-h-full max-w-[860px] flex-col overflow-hidden rounded-lg bg-surface"
            onClick={(event) => event.stopPropagation()}
          >
            {detail.kind === "doc" ? (
              <div className="max-h-[70vh] w-full overflow-y-auto bg-canvas px-4 py-3" data-gallery-doc>
                {docError ? (
                  <p className="text-[12px] text-rose-500">文档读取失败：{docError}</p>
                ) : docText === null ? (
                  <p className="text-[12px] text-fg-muted">正在读取文档…</p>
                ) : (
                  <pre className="whitespace-pre-wrap break-words text-[12px] leading-relaxed text-fg">
                    {docText}
                  </pre>
                )}
              </div>
            ) : (
              <img
                src={absoluteResourceUrl(detail.full || detail.thumb)}
                alt={detail.title}
                className="max-h-[70vh] w-full object-contain bg-canvas"
                data-gallery-detail-image
              />
            )}
            <div className="flex items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] text-fg" title={detail.title}>
                  {detail.title || detail.id}
                </div>
                <div className="text-[10px] text-fg-muted">
                  {detail.cat} · {detail.id}
                </div>
              </div>
              <button
                onClick={() => void copyLink(detail)}
                className="h-8 rounded-[6px] border border-hairline px-3 text-[12px] text-fg-muted hover:bg-canvas"
                data-gallery-copy
              >
                复制原图链接
              </button>
              {detail.kind !== "doc" && (
                <button
                  onClick={() => void use(detail)}
                  disabled={busyId !== null}
                  className="h-8 rounded-[6px] bg-brand px-3 text-[12px] text-white disabled:opacity-40"
                  data-gallery-detail-use
                >
                  带入创作
                </button>
              )}
              <button
                onClick={() => setDetail(null)}
                className="h-8 rounded-[6px] border border-hairline px-3 text-[12px] text-fg-muted hover:bg-canvas"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}      </div>
    </div>
  );
}
