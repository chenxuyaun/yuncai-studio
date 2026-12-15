import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Flame, FolderOpen, Globe, Image as ImageIcon, LoaderCircle, RefreshCw, Sparkles, TrendingUp, Wand2 } from "lucide-react";
import {
  creatorAssetsStatus,
  listCreatorHotspots,
  refreshCreatorHotspots,
  searchCreatorImages,
  searchCreatorLowfans,
  searchCreatorTopics,
  setCreatorAssetsDir,
  webSearchCreator,
  type CreatorAssetsStatus,
  type CreatorCategoryCount,
  type CreatorImageItem,
  type CreatorLowfanItem,
  type CreatorTopicItem,
  type HotspotItem,
  type HotspotPlatform,
  type WebSearchItem,
  type WechatCoCreateSeed,
} from "../lib/api-creator";

export type CreatorAssetTab = "topics" | "lowfans" | "images" | "hotspots";

const PAGE_SIZE = 36;

interface Props {
  tab: CreatorAssetTab;
  query: string;
  onStatusChange?: (status: CreatorAssetsStatus) => void;
  onUsePrompt: (prompt: string) => void;
  onOpenWechatCoCreate?: (seed: WechatCoCreateSeed) => void;
}

function ImageWaterfallCard({
  item,
  onUsePrompt,
}: {
  item: CreatorImageItem;
  onUsePrompt: (prompt: string) => void;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const imgSrc = item.pic_url || item.cover_url;
  const showPhoto = Boolean(imgSrc) && !imgFailed;

  return (
    <article className="mb-4 break-inside-avoid overflow-hidden rounded-2xl border border-line bg-paper/85 shadow-[0_4px_14px_rgba(74,53,26,0.03)] transition hover:border-ink-3/50">
      {showPhoto ? (
        <div className="relative overflow-hidden bg-paper-3/60">
          <img
            src={imgSrc}
            alt={item.title}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="block max-h-[420px] w-full object-cover"
          />
          <span className="absolute left-2.5 top-2.5 rounded-full bg-paper/90 px-2 py-0.5 text-[10px] text-ink-2 shadow-sm">
            {item.category || "配图"}
          </span>
        </div>
      ) : (
        <div className="flex items-center justify-between bg-paper-3/55 px-3.5 py-2.5 text-[11px] text-ink-3">
          <span className="inline-flex items-center gap-1.5">
            <ImageIcon className="h-3.5 w-3.5" />
            {item.category || "图文卡片"}
          </span>
          <span>外链图暂不可达</span>
        </div>
      )}
      <div className="space-y-2 p-3.5">
        <h3 className="text-[14px] font-semibold leading-snug text-ink">{item.title || "（无标题）"}</h3>
        {item.excerpt && <p className="line-clamp-3 text-[12px] leading-relaxed text-ink-2">{item.excerpt}</p>}
        <div className="flex items-center gap-2 border-t border-line/70 pt-2.5">
          <button
            type="button"
            onClick={() =>
              onUsePrompt(`参考爆图主题《${item.title}》（${item.excerpt || item.category}），帮我生成一套可配套的图文提示词与文章切入角度。`)
            }
            className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-3 py-1 text-[11px] text-white hover:bg-indigo-ink/90"
          >
            <Sparkles className="h-3 w-3" />
            带入对话
          </button>
          <span className="ml-auto text-[10px] text-ink-3">阅 {item.read_num.toLocaleString("zh-CN")}</span>
        </div>
      </div>
    </article>
  );
}

export function CreatorAssetsSection({
  tab,
  query,
  onStatusChange,
  onUsePrompt,
  onOpenWechatCoCreate,
}: Props) {
  const [status, setStatus] = useState<CreatorAssetsStatus | null>(null);
  const [showDirEdit, setShowDirEdit] = useState(false);
  const [dirInput, setDirInput] = useState("");
  const [savingDir, setSavingDir] = useState(false);

  const [category, setCategory] = useState<string | null>(null);
  const [categories, setCategories] = useState<CreatorCategoryCount[]>([]);
  const [platforms, setPlatforms] = useState<HotspotPlatform[]>([]);
  const [total, setTotal] = useState(0);
  const [topics, setTopics] = useState<CreatorTopicItem[]>([]);
  const [lowfans, setLowfans] = useState<CreatorLowfanItem[]>([]);
  const [images, setImages] = useState<CreatorImageItem[]>([]);
  const [hotspots, setHotspots] = useState<HotspotItem[]>([]);
  const [updatedAt, setUpdatedAt] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshingHotspots, setRefreshingHotspots] = useState(false);
  const [hotspotNote, setHotspotNote] = useState("");
  const [searchingWeb, setSearchingWeb] = useState(false);
  const [webSearchQuery, setWebSearchQuery] = useState("");
  const [webSearchAt, setWebSearchAt] = useState("");
  const [webSearchNote, setWebSearchNote] = useState("");
  const [webResults, setWebResults] = useState<WebSearchItem[]>([]);
  const [error, setError] = useState("");
  const requestSeq = useRef(0);
  const autoLiveAttempted = useRef(false);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await creatorAssetsStatus();
      setStatus(next);
      onStatusChange?.(next);
      if (next.sourceDir) setDirInput(next.sourceDir);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [onStatusChange]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    setCategory(null);
  }, [tab]);

  const loadPage = useCallback(
    async (offset: number, append: boolean, seq: number, q: string, cat: string | null) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError("");
      try {
        if (tab === "topics") {
          const res = await searchCreatorTopics({ text: q, category: cat, offset, limit: PAGE_SIZE });
          if (requestSeq.current !== seq) return;
          setTotal(res.total);
          setCategories(res.categories);
          setTopics((prev) => (append ? [...prev, ...res.items] : res.items));
        } else if (tab === "lowfans") {
          const res = await searchCreatorLowfans({ text: q, category: cat, offset, limit: PAGE_SIZE });
          if (requestSeq.current !== seq) return;
          setTotal(res.total);
          setCategories(res.categories);
          setLowfans((prev) => (append ? [...prev, ...res.items] : res.items));
        } else if (tab === "images") {
          const res = await searchCreatorImages({ text: q, category: cat, offset, limit: PAGE_SIZE });
          if (requestSeq.current !== seq) return;
          setTotal(res.total);
          setCategories(res.categories);
          setImages((prev) => (append ? [...prev, ...res.items] : res.items));
        } else {
          const res = await listCreatorHotspots({ platform: cat, text: q, offset, limit: PAGE_SIZE });
          if (requestSeq.current !== seq) return;
          setTotal(res.total);
          setPlatforms(res.platforms);
          setUpdatedAt(res.updatedAt || "");
          setHotspots((prev) => (append ? [...prev, ...res.items] : res.items));
        }
      } catch (err) {
        if (requestSeq.current === seq) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (requestSeq.current === seq) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [tab],
  );

  useEffect(() => {
    const seq = ++requestSeq.current;
    const timer = window.setTimeout(() => void loadPage(0, false, seq, query.trim(), category), query ? 240 : 0);
    return () => window.clearTimeout(timer);
  }, [tab, query, category, loadPage]);

  const handleSaveDir = async () => {
    if (!dirInput.trim() || savingDir) return;
    setSavingDir(true);
    setError("");
    try {
      const next = await setCreatorAssetsDir(dirInput.trim());
      setStatus(next);
      onStatusChange?.(next);
      setShowDirEdit(false);
      const seq = ++requestSeq.current;
      void loadPage(0, false, seq, query.trim(), category);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingDir(false);
    }
  };

  const handleRefreshHotspots = useCallback(async () => {
    if (refreshingHotspots) return;
    setRefreshingHotspots(true);
    setError("");
    try {
      const res = await refreshCreatorHotspots();
      setHotspotNote(res.message);
      if (res.liveOk) {
        if (res.updatedAt) setUpdatedAt(res.updatedAt);
        void refreshStatus();
        const seq = ++requestSeq.current;
        void loadPage(0, false, seq, query.trim(), category);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshingHotspots(false);
    }
  }, [category, loadPage, query, refreshingHotspots]);

  const handleWebSearch = useCallback(async () => {
    const q = query.trim();
    if (!q || searchingWeb) return;
    setSearchingWeb(true);
    setWebSearchNote("");
    try {
      const res = await webSearchCreator(q);
      setWebSearchQuery(res.query);
      setWebSearchAt(res.fetchedAt);
      setWebSearchNote(res.message);
      setWebResults(res.items || []);
    } catch (err) {
      setWebSearchNote(err instanceof Error ? err.message : String(err));
    } finally {
      setSearchingWeb(false);
    }
  }, [query, searchingWeb]);

  useEffect(() => {
    if (tab !== "hotspots") return;
    if (autoLiveAttempted.current) return;
    if (updatedAt.startsWith("实时")) return;
    autoLiveAttempted.current = true;
    void handleRefreshHotspots();
  }, [tab, updatedAt, handleRefreshHotspots]);

  const currentCount =
    tab === "topics"
      ? topics.length
      : tab === "lowfans"
        ? lowfans.length
        : tab === "images"
          ? images.length
          : hotspots.length;
  const hasMore = currentCount > 0 && currentCount < total;

  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || !hasMore || loading || loadingMore) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void loadPage(currentCount, true, requestSeq.current, query.trim(), category);
        }
      },
      { rootMargin: "320px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, currentCount, loadPage, query, category]);

  const isLiveHotspots = updatedAt.startsWith("实时");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-paper/70 px-3.5 py-2.5 text-[12px] text-ink-2">
        <div className="flex min-w-0 items-center gap-2">
          <FolderOpen className="h-4 w-4 shrink-0 text-cinnabar" />
          {tab === "hotspots" ? (
            <span className="truncate" title={status?.sourceDir || ""}>
              {isLiveHotspots ? (
                <span className="font-medium text-jade">{updatedAt}</span>
              ) : (
                <span>离线快照 {updatedAt || "（历史文件）"} · 正尝试或可点击右侧联网刷新</span>
              )}
            </span>
          ) : status?.configured ? (
            <span className="truncate" title={status.sourceDir}>
              本地离线标杆库（2026-11-22 归档 · 支持实时搜最新）：{status.sourceDir}
            </span>
          ) : (
            <span className="text-cinnabar">尚未定位到自媒体创作资产目录，请指定含 topic_library.json 的文件夹。</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="mono text-[11px] text-ink-3">{loading ? "检索中…" : `命中 ${total} 条`}</span>
          {query.trim() && (tab === "topics" || tab === "hotspots") && (
            <button
              type="button"
              disabled={searchingWeb}
              onClick={() => void handleWebSearch()}
              className="inline-flex items-center gap-1 rounded-full bg-indigo-ink px-3 py-1 text-[11px] text-white hover:bg-indigo-ink/90 disabled:opacity-50"
            >
              {searchingWeb ? <LoaderCircle className="h-3 w-3 animate-spin" /> : <Globe className="h-3 w-3" />}
              {searchingWeb ? "联网检索中…" : `联网搜「${query.trim().slice(0, 10)}」`}
            </button>
          )}
          {tab === "hotspots" && (
            <button
              type="button"
              disabled={refreshingHotspots}
              onClick={() => void handleRefreshHotspots()}
              className="inline-flex items-center gap-1 rounded-full border border-line px-3 py-1 text-[11px] text-ink-2 hover:bg-paper-3/60 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${refreshingHotspots ? "animate-spin" : ""}`} />
              {refreshingHotspots ? "联网抓取热榜中…" : "联网刷新热榜"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowDirEdit((v) => !v)}
            className="rounded-full border border-line px-3 py-1 text-[11px] text-ink-2 hover:bg-paper-3/60"
          >
            {showDirEdit ? "收起路径" : "设置资产目录"}
          </button>
        </div>
      </div>

      {tab === "hotspots" && hotspotNote && (
        <div className="rounded-xl border border-line bg-paper-2/70 px-3.5 py-2 text-[12px] text-ink-2">
          {hotspotNote}
        </div>
      )}

      {(webResults.length > 0 || webSearchNote) && (tab === "topics" || tab === "hotspots") && (
        <div className="space-y-3 rounded-2xl border border-indigo-ink/25 bg-indigo-ink/[0.04] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-indigo-ink">
              <Globe className="h-3.5 w-3.5" />
              全网实时检索结果{webSearchQuery ? `：「${webSearchQuery}」` : ""}
              {webSearchAt ? ` · ${webSearchAt}` : ""}
            </span>
            <div className="flex items-center gap-2 text-[11px] text-ink-3">
              {webSearchNote && <span>{webSearchNote}</span>}
              <button
                type="button"
                onClick={() => {
                  setWebResults([]);
                  setWebSearchNote("");
                }}
                className="rounded-full border border-line px-2.5 py-0.5 text-ink-2 hover:bg-paper"
              >
                收起
              </button>
            </div>
          </div>
          {webResults.length > 0 && (
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {webResults.map((item) => (
                <article key={item.id} className="rounded-xl border border-line bg-paper/90 p-3">
                  <div className="flex items-center justify-between gap-2 text-[10px] text-ink-3">
                    <span className="truncate">{item.source}</span>
                    <a href={item.url} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-0.5 hover:text-ink">
                      原文 <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  </div>
                  <h4 className="mt-1 text-[13px] font-medium leading-snug text-ink">{item.title}</h4>
                  {item.snippet && <p className="mt-1 line-clamp-2 text-[11px] text-ink-2">{item.snippet}</p>}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {onOpenWechatCoCreate && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenWechatCoCreate({
                            title: item.title,
                            track: item.source,
                            sourceKind: "hotspot",
                            sourceRef: item.url,
                            sourceTitle: item.title,
                            notes: `${item.snippet}\n参考链接：${item.url}`,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-full bg-indigo-ink px-2.5 py-1 text-[11px] text-white"
                      >
                        <Wand2 className="h-3 w-3" />
                        用此资讯共创
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        onUsePrompt(`结合实时网页资讯《${item.title}》（来源 ${item.source}，摘要：${item.snippet}），帮我提炼一个公众号深耕切入点和大纲。`)
                      }
                      className="rounded-full border border-line px-2.5 py-1 text-[11px] text-ink-2 hover:bg-paper-3/60"
                    >
                      带入对话
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {(showDirEdit || (status && !status.configured)) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper/80 p-3">
          <input
            value={dirInput}
            onChange={(e) => setDirInput(e.target.value)}
            placeholder="例如：D:\\software\\data\\kuake\\自媒体工作台_AI交接完整包_20261123\\data"
            className="min-w-[260px] flex-1 rounded-lg border border-line bg-paper px-3 py-2 text-[12px] outline-none focus:border-cinnabar/50"
          />
          <button
            type="button"
            disabled={savingDir || !dirInput.trim()}
            onClick={() => void handleSaveDir()}
            className="rounded-full bg-indigo-ink px-4 py-2 text-[12px] text-white disabled:opacity-50"
          >
            {savingDir ? "校验并加载…" : "保存并加载索引"}
          </button>
        </div>
      )}

      {tab !== "hotspots" && categories.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="按分类筛选">
          <button
            type="button"
            onClick={() => setCategory(null)}
            className={`rounded-full border px-3 py-1 text-[11px] transition ${category === null ? "border-ink bg-ink text-paper" : "border-line text-ink-2 hover:border-ink-3"}`}
          >
            全部 · {total}
          </button>
          {categories.map((c) => (
            <button
              key={c.name}
              type="button"
              onClick={() => setCategory(c.name)}
              className={`rounded-full border px-3 py-1 text-[11px] transition ${category === c.name ? "border-ink bg-ink text-paper" : "border-line text-ink-2 hover:border-ink-3"}`}
            >
              {c.name} · {c.count}
            </button>
          ))}
        </div>
      )}

      {tab === "hotspots" && platforms.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="按热点平台筛选">
          <button
            type="button"
            onClick={() => setCategory(null)}
            className={`rounded-full border px-3 py-1 text-[11px] transition ${category === null ? "border-ink bg-ink text-paper" : "border-line text-ink-2 hover:border-ink-3"}`}
          >
            全平台
          </button>
          {platforms.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setCategory(p.id)}
              className={`rounded-full border px-3 py-1 text-[11px] transition ${category === p.id ? "border-ink bg-ink text-paper" : "border-line text-ink-2 hover:border-ink-3"}`}
            >
              {p.name || p.id} · {p.count}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-cinnabar/25 bg-cinnabar/5 px-4 py-3 text-[12px] text-cinnabar">
          {error}
        </div>
      )}

      {loading && currentCount === 0 && (
        <div className="flex items-center justify-center gap-2 py-14 text-[13px] text-ink-3">
          <LoaderCircle className="h-4 w-4 animate-spin" />
          正在索引本地自媒体资产…
        </div>
      )}

      {!loading && status?.configured && currentCount === 0 && !error && (
        <div className="rounded-2xl border border-dashed border-line bg-paper/40 px-5 py-10 text-center text-[13px] text-ink-2">
          没有匹配的内容，换个关键词或分类试试。
        </div>
      )}

      {tab === "topics" && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {topics.map((item) => (
            <article key={`${item.id}-${item.title}`} className="flex flex-col rounded-2xl border border-line bg-paper/80 p-4">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="rounded-full bg-paper-3/80 px-2.5 py-0.5 text-ink-2">{item.category || "未分类"}</span>
                {item.track && <span className="rounded-full border border-line px-2 py-0.5 text-ink-3">{item.track}</span>}
                {item.tag && <span className="rounded-full bg-cinnabar/10 px-2 py-0.5 text-cinnabar">{item.tag}</span>}
              </div>
              <h3 className="mt-2.5 text-[15px] font-semibold leading-snug text-ink">{item.title}</h3>
              {item.reason && <p className="mt-2 text-[12px] leading-relaxed text-ink-2">爆点逻辑：{item.reason}</p>}
              <div className="mt-auto flex flex-wrap gap-2 border-t border-line/70 pt-3 mt-3">
                {onOpenWechatCoCreate && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenWechatCoCreate({
                        title: item.title,
                        category: item.category,
                        track: item.track,
                        sourceKind: "topic",
                        sourceRef: item.id,
                        sourceTitle: item.title,
                        notes: item.reason,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-3 py-1.5 text-[12px] text-white hover:bg-indigo-ink/90"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    进入公众号共创
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    onUsePrompt(
                      `围绕选题《${item.title}》（分类：${item.category} / 赛道：${item.track}，爆点理由：${item.reason}）写一篇公众号文章并配齐大纲。`,
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3/60"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  填入对话
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {tab === "lowfans" && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {lowfans.map((item) => (
            <article key={`${item.id}-${item.title}`} className="flex flex-col rounded-2xl border border-line bg-paper/80 p-4">
              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-3">
                <span className="rounded-full bg-paper-3/80 px-2.5 py-0.5 text-ink-2">{item.category || "综合"}</span>
                <span className="mono text-cinnabar">倍率 {item.boost_ratio ? item.boost_ratio.toFixed(1) : "-"}x</span>
              </div>
              <h3 className="mt-2.5 text-[15px] font-semibold leading-snug text-ink">{item.title}</h3>
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink-2">
                <span>账号：{item.account_name || "未知"}</span>
                <span>阅读：{item.read_num.toLocaleString("zh-CN")}</span>
                <span>点赞：{item.like_num.toLocaleString("zh-CN")}</span>
              </div>
              <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line/70 pt-3 mt-3">
                {onOpenWechatCoCreate && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenWechatCoCreate({
                        title: item.title,
                        category: item.category,
                        track: item.account_name,
                        sourceKind: "lowfan",
                        sourceRef: item.id,
                        sourceTitle: item.title,
                        notes: `对标低粉爆文（账号：${item.account_name}，阅读 ${item.read_num}，倍率 ${item.boost_ratio.toFixed(1)}x）`,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-3 py-1.5 text-[12px] text-white hover:bg-indigo-ink/90"
                  >
                    <TrendingUp className="h-3.5 w-3.5" />
                    对标共创
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    onUsePrompt(
                      `拆解低粉爆文《${item.title}》（账号：${item.account_name}，阅读 ${item.read_num}），提炼爆款结构并帮我写一篇同主题原创公众号文章。`,
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3/60"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  填入对话
                </button>
                {item.url && (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-auto inline-flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink"
                  >
                    原文 <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      {tab === "images" && (
        <div className="columns-1 gap-4 sm:columns-2 lg:columns-3 xl:columns-4">
          {images.map((item) => (
            <ImageWaterfallCard
              key={`${item.id}-${item.title}`}
              item={item}
              onUsePrompt={onUsePrompt}
            />
          ))}
        </div>
      )}

      {tab === "hotspots" && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {hotspots.map((item) => (
            <article key={`${item.platform}-${item.id}`} className="flex items-start gap-3 rounded-2xl border border-line bg-paper/80 p-3.5">
              <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-cinnabar/10 text-[11px] font-semibold text-cinnabar">
                {item.rank || "#"}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-3">
                  <span className="rounded bg-paper-3 px-1.5 py-0.5 text-ink-2">{item.platform_zh || item.platform}</span>
                  {item.hot && <span className="inline-flex items-center gap-1 text-cinnabar"><Flame className="h-3 w-3" />{item.hot}</span>}
                </div>
                <h3 className="mt-1 text-[14px] font-medium text-ink">{item.title}</h3>
                {item.excerpt && <p className="mt-1 line-clamp-2 text-[11px] text-ink-2">{item.excerpt}</p>}
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {onOpenWechatCoCreate && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenWechatCoCreate({
                          title: item.title,
                          track: item.platform_zh || item.platform,
                          sourceKind: "hotspot",
                          sourceRef: item.id,
                          sourceTitle: item.title,
                          notes: item.excerpt || item.hot,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-full bg-indigo-ink px-3 py-1 text-[11px] text-white"
                    >
                      <Wand2 className="h-3 w-3" />
                      热点起题共创
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      onUsePrompt(`结合热点「${item.title}」（${item.platform_zh || item.platform} · ${item.hot}）给一个差异化公众号选题和三段大纲。`)
                    }
                    className="rounded-full border border-line px-3 py-1 text-[11px] text-ink-2 hover:bg-paper-3/60"
                  >
                    带入对话
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {hasMore && (
        <div ref={loadMoreSentinelRef} className="flex justify-center py-3">
          <button
            type="button"
            disabled={loadingMore || loading}
            onClick={() => void loadPage(currentCount, true, requestSeq.current, query.trim(), category)}
            className="inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-[12px] text-ink-2 hover:bg-paper-3/60 disabled:opacity-50"
          >
            {loadingMore && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
            {loadingMore
              ? "正在瀑布流加载更多…"
              : `继续加载更多（已显示 ${currentCount} / ${total}，向下滚动自动加载）`}
          </button>
        </div>
      )}
    </div>
  );
}
