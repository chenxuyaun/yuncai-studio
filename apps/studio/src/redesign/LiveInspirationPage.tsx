import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, BookOpen, Copy, ImagePlus, LoaderCircle, Plus, Search, Sparkles, Trash2, X } from "lucide-react";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import {
  deleteLocalPrompt,
  localPrompts,
  saveLocalPrompt,
  searchPrompts,
  togglePromptFavorite,
  type LocalPrompt,
  type LocalPromptState,
  type PromptView,
} from "../lib/api-prompts";
import { applyPromptArguments, extractPromptArguments, type PromptArgument } from "../lib/prompt-arguments";
import { creatorAssetsStatus, type CreatorAssetsStatus, type WechatCoCreateSeed } from "../lib/api-creator";
import { CreatorAssetsSection, type CreatorAssetTab } from "./CreatorAssetsSection";

type Tab = "library" | CreatorAssetTab | "favorites" | "mine";
type PromptItem = PromptView | LocalPrompt;
const PAGE_SIZE = 40;
const CREATOR_TABS: CreatorAssetTab[] = ["topics", "lowfans", "images", "hotspots"];

function hasCover(item: PromptItem): item is PromptView {
  return "coverUrl" in item && Boolean(item.coverUrl?.trim());
}

function matches(item: LocalPrompt, query: string): boolean {
  if (!query) return true;
  const value = query.toLocaleLowerCase();
  return [item.title, item.category, item.prompt, item.source].some((field) => field.toLocaleLowerCase().includes(value));
}

function PromptCard({
  item,
  local,
  favorited,
  copied,
  onUse,
  onCopy,
  onFavorite,
  onDelete,
  onDetails,
}: {
  item: PromptItem;
  local: boolean;
  favorited: boolean;
  copied: boolean;
  onUse: () => void;
  onCopy: () => void;
  onFavorite?: () => void;
  onDelete?: () => void;
  onDetails: () => void;
}) {
  const [coverFailed, setCoverFailed] = useState(false);
  const coverUrl = hasCover(item) ? item.coverUrl : "";
  return (
    <article className="group flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-paper/75 shadow-[0_5px_20px_rgba(74,53,26,0.035)] transition duration-200 hover:-translate-y-0.5 hover:shadow-[0_14px_34px_rgba(74,53,26,0.09)]">
      <div className="relative aspect-[16/10] overflow-hidden bg-paper-3/65">
        {coverUrl && !coverFailed ? (
          <img src={coverUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setCoverFailed(true)} className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.025]" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-cinnabar/70">
            <span className="grid h-12 w-12 place-items-center rounded-2xl border border-line bg-paper/80"><BookOpen className="h-5 w-5" strokeWidth={1.4} /></span>
            <span className="mono text-[10px] tracking-[0.12em] text-ink-3">{item.category || "提示词"}</span>
          </div>
        )}
        <span className="absolute left-3 top-3 rounded-full border border-paper/70 bg-paper/90 px-2.5 py-1 text-[11px] text-ink-2 shadow-sm backdrop-blur">{item.category || "未分类"}</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
        <div className="min-w-0">
          <h2 className="truncate text-[16px] font-semibold text-ink" title={item.title}>{item.title || "（无标题）"}</h2>
          <p className="mt-2 line-clamp-4 whitespace-pre-wrap text-[12px] leading-relaxed text-ink-2">{item.prompt}</p>
        </div>
        {item.source && <span className="truncate text-[10px] text-ink-3">来源：{item.source}</span>}
        <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line/75 pt-3">
          <button type="button" onClick={onUse} className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-3 py-1.5 text-[12px] text-white transition hover:bg-indigo-ink/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cinnabar/60">
            <ImagePlus className="h-3.5 w-3.5" />填入对话
          </button>
          <button type="button" onClick={onCopy} className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 transition hover:bg-paper-3/60"><Copy className="h-3.5 w-3.5" />{copied ? "已复制" : "复制"}</button>
          <button type="button" onClick={onDetails} className="rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 transition hover:bg-paper-3/60">查看全文</button>
          <span className="flex-1" />
          {local ? (
            <button type="button" onClick={onDelete} aria-label="删除本地提示词" title="从本地删除" className="grid h-8 w-8 place-items-center rounded-full text-ink-3 transition hover:bg-cinnabar/10 hover:text-cinnabar"><Trash2 className="h-4 w-4" /></button>
          ) : (
            <button type="button" onClick={onFavorite} aria-pressed={favorited} aria-label={favorited ? "取消收藏" : "收藏提示词"} title={favorited ? "取消收藏" : "收藏到本地"} className={`grid h-8 w-8 place-items-center rounded-full transition ${favorited ? "text-cinnabar" : "text-ink-3 hover:bg-paper-3/60 hover:text-cinnabar"}`}><Bookmark className="h-4 w-4" fill={favorited ? "currentColor" : "none"} /></button>
          )}
        </div>
      </div>
    </article>
  );
}

export function LiveInspirationPage({
  onReturnToChat,
  onUsePrompt,
  onOpenWechatCoCreate,
}: {
  onReturnToChat: () => void;
  onUsePrompt: (prompt: string) => void;
  onOpenWechatCoCreate?: (seed: WechatCoCreateSeed) => void;
}) {
  const [tab, setTab] = useState<Tab>("library");
  const [assetStatus, setAssetStatus] = useState<CreatorAssetsStatus | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [items, setItems] = useState<PromptView[]>([]);
  const [categories, setCategories] = useState<{ name: string; count: number }[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [local, setLocal] = useState<LocalPromptState>({ favorites: [], custom: [] });
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [detail, setDetail] = useState<PromptItem | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftCategory, setDraftCategory] = useState("我的");
  const [draftPrompt, setDraftPrompt] = useState("");
  const [saving, setSaving] = useState(false);
  const [argForm, setArgForm] = useState<{ raw: string; fields: PromptArgument[]; values: Record<string, string> } | null>(null);
  const generation = useRef(0);

  const loadLocal = useCallback(async () => {
    try {
      setLocal(await localPrompts());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  const loadPage = useCallback(async (offset: number, append: boolean, requestId: number, searchText: string, selectedCategory: string | null) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    try {
      const result = await searchPrompts({ text: searchText, category: selectedCategory, offset, limit: PAGE_SIZE });
      if (generation.current !== requestId) return;
      const pageItems = result.items ?? [];
      setTotal(result.total);
      setCategories(result.categories ?? []);
      setItems((current) => {
        if (!append) return pageItems;
        const seen = new Set(current.map((item) => item.id));
        return [...current, ...pageItems.filter((item) => !seen.has(item.id))];
      });
      setHasMore(pageItems.length > 0 && offset + pageItems.length < result.total);
    } catch (cause) {
      if (generation.current === requestId) {
        setError(cause instanceof Error ? cause.message : String(cause));
        if (!append) { setItems([]); setTotal(0); setHasMore(false); }
      }
    } finally {
      if (generation.current === requestId) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, []);

  // Load the persisted favorites/custom prompts when this route first mounts.
  // oxlint-disable-next-line react(set-state-in-effect)
  useEffect(() => {
    void loadLocal();
    void creatorAssetsStatus().then(setAssetStatus).catch(() => {});
  }, [loadLocal]);
  useEffect(() => {
    if (tab !== "library") return;
    const requestId = ++generation.current;
    const timer = window.setTimeout(() => void loadPage(0, false, requestId, query.trim(), category), query ? 280 : 0);
    return () => window.clearTimeout(timer);
  }, [tab, query, category, loadPage]);

  const visibleLocal = useMemo(() => {
    const source = tab === "favorites" ? local.favorites : local.custom;
    return source.filter((item) => matches(item, query.trim()));
  }, [local, query, tab]);
  const favoriteIds = useMemo(() => new Set(local.favorites.map((item) => item.id)), [local.favorites]);

  const handleUsePrompt = (prompt: string) => {
    const fields = extractPromptArguments(prompt);
    if (fields.length === 0) {
      onUsePrompt(prompt);
      return;
    }
    setArgForm({ raw: prompt, fields, values: Object.fromEntries(fields.map((field) => [field.name, field.defaultValue])) });
  };

  const copyPrompt = async (item: PromptItem) => {
    try {
      await navigator.clipboard.writeText(item.prompt);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((current) => current === item.id ? "" : current), 1400);
    } catch {
      setError("复制失败：当前环境不允许写入剪贴板。");
    }
  };

  const favorite = async (item: PromptView) => {
    try {
      setLocal(await togglePromptFavorite({ id: item.id, title: item.title, category: item.category, prompt: item.prompt, source: item.source, savedAt: 0 }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const createPrompt = async () => {
    if (!draftPrompt.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      setLocal(await saveLocalPrompt({ id: "", title: draftTitle, category: draftCategory, prompt: draftPrompt, source: "本地", savedAt: 0 }));
      setDraftTitle(""); setDraftCategory("我的"); setDraftPrompt(""); setShowCreate(false);
      setTab("mine");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const removePrompt = async (id: string) => {
    try { setLocal(await deleteLocalPrompt(id)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  const isCreatorTab = CREATOR_TABS.includes(tab as CreatorAssetTab);
  const tabs: { id: Tab; label: string; count: number | string }[] = [
    { id: "library", label: "账号提示词库", count: total },
    { id: "topics", label: "选题库", count: assetStatus?.topicsCount ?? "10.4w" },
    { id: "lowfans", label: "低粉爆文", count: assetStatus?.lowfansCount ?? "5200" },
    { id: "images", label: "爆图灵感", count: assetStatus?.imagesCount ?? "3800" },
    { id: "hotspots", label: "全网热点", count: assetStatus?.hotspotsCount ?? "热点" },
    { id: "favorites", label: "我的收藏", count: local.favorites.length },
    { id: "mine", label: "我的提示词", count: local.custom.length },
  ];

  return (
    <section className="flex min-w-0 flex-1 flex-col overflow-hidden" aria-label="灵感提示词库">
      <header className="flex flex-wrap items-end gap-4 border-b border-line px-6 pb-4 pt-6 md:px-10">
        <div className="min-w-0 flex-1">
          <div className="mono text-[10px] uppercase tracking-[0.18em] text-cinnabar">Prompt Library · 灵感</div>
          <h1 className="mt-1 font-serif text-[28px] leading-tight text-ink md:text-[34px]">把好想法，带进下一轮创作。</h1>
          <p className="mt-1 text-[13px] text-ink-2">选择后会填入对话草稿，由你检查和修改后再发送。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onOpenWechatCoCreate && (
            <button
              type="button"
              onClick={() => onOpenWechatCoCreate({ title: "", sourceKind: "manual" })}
              className="rounded-full bg-indigo-ink px-4 py-2 text-[12px] text-white transition hover:bg-indigo-ink/90"
            >
              打开公众号共创
            </button>
          )}
          <button type="button" onClick={onReturnToChat} className="rounded-full border border-line px-4 py-2 text-[12px] text-ink-2 transition hover:bg-paper-3/60">返回对话</button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6 md:px-10">
        <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5">
          <div role="tablist" aria-label="提示词来源" className="flex flex-wrap items-center gap-2 border-b border-line">
            {tabs.map((item) => (
              <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)} className={`-mb-px border-b-2 px-3 py-3 text-[13px] transition ${tab === item.id ? "border-cinnabar text-ink" : "border-transparent text-ink-3 hover:text-ink-2"}`}>
                {item.label}<span className="mono ml-2 text-[10px] text-ink-3">{item.count}</span>
              </button>
            ))}
            <span className="flex-1" />
            {tab === "mine" && <button type="button" onClick={() => setShowCreate((open) => !open)} className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 transition hover:bg-paper-3/60"><Plus className="h-3.5 w-3.5" />新建提示词</button>}
          </div>

          {showCreate && tab === "mine" && (
            <section className="rounded-2xl border border-line bg-paper/80 p-4" aria-label="新建本地提示词">
              <div className="grid gap-3 md:grid-cols-[1fr_180px]">
                <input value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} maxLength={120} placeholder="标题（可留空）" className="rounded-lg border border-line bg-paper/70 px-3 py-2 text-[13px] outline-none focus:border-cinnabar/50" />
                <input value={draftCategory} onChange={(event) => setDraftCategory(event.target.value)} maxLength={60} placeholder="分类" className="rounded-lg border border-line bg-paper/70 px-3 py-2 text-[13px] outline-none focus:border-cinnabar/50" />
              </div>
              <textarea value={draftPrompt} onChange={(event) => setDraftPrompt(event.target.value)} maxLength={12000} rows={4} placeholder="写下你想保存、之后重复使用的提示词…" className="mt-3 w-full resize-y rounded-lg border border-line bg-paper/70 px-3 py-2 text-[13px] leading-relaxed outline-none focus:border-cinnabar/50" />
              <div className="mt-3 flex justify-end gap-2">
                <button type="button" onClick={() => setShowCreate(false)} className="rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2">取消</button>
                <button type="button" disabled={saving || !draftPrompt.trim()} onClick={() => void createPrompt()} className="rounded-full bg-indigo-ink px-4 py-1.5 text-[12px] text-white disabled:cursor-not-allowed disabled:opacity-50">{saving ? "保存中…" : "保存到我的提示词"}</button>
              </div>
            </section>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <label className="flex min-w-[240px] flex-1 items-center gap-2 rounded-xl border border-line bg-paper/75 px-3.5 py-2.5 focus-within:border-cinnabar/45">
              <Search className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.6} />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tab === "library" ? "搜索提示词、主题、画风…" : "搜索标题、正文或分类…"} className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-3" />
              {query && <button type="button" onClick={() => setQuery("")} aria-label="清除搜索" className="text-ink-3 hover:text-ink"><X className="h-4 w-4" /></button>}
            </label>
            {tab === "library" && <span className="mono text-[11px] text-ink-3">{loading ? "正在搜索…" : `共 ${total} 条`}</span>}
          </div>

          {isCreatorTab ? (
            <CreatorAssetsSection
              tab={tab as CreatorAssetTab}
              query={query}
              onStatusChange={setAssetStatus}
              onUsePrompt={handleUsePrompt}
              onOpenWechatCoCreate={onOpenWechatCoCreate}
            />
          ) : (
            <>
              {tab === "library" && categories.length > 0 && (
                <div className="flex flex-wrap gap-2" aria-label="按分类筛选">
                  <button type="button" onClick={() => setCategory(null)} aria-pressed={category === null} className={`rounded-full border px-3 py-1.5 text-[11px] transition ${category === null ? "border-ink bg-ink text-paper" : "border-line text-ink-2 hover:border-ink-3"}`}>全部 · {total}</button>
                  {categories.map((item) => <button key={item.name} type="button" onClick={() => setCategory(item.name)} aria-pressed={category === item.name} className={`rounded-full border px-3 py-1.5 text-[11px] transition ${category === item.name ? "border-ink bg-ink text-paper" : "border-line text-ink-2 hover:border-ink-3"}`}>{item.name} · {item.count}</button>)}
                </div>
              )}

              {error && <div role="alert" className="rounded-xl border border-cinnabar/25 bg-cinnabar/5 px-4 py-3 text-[12px] leading-relaxed text-cinnabar">{error}<p className="mt-1 text-ink-2">本地收藏和自建提示词仍可在相应标签中使用。</p></div>}

              {tab === "mine" && local.custom.length === 0 && !showCreate && <div className="rounded-2xl border border-dashed border-line bg-paper/40 px-5 py-8 text-center"><p className="text-[14px] text-ink-2">还没有自己的提示词。</p><button type="button" onClick={() => setShowCreate(true)} className="mt-3 text-[12px] text-indigo-ink hover:underline">新建一条常用提示词</button></div>}
              {tab === "favorites" && local.favorites.length === 0 && <div className="rounded-2xl border border-dashed border-line bg-paper/40 px-5 py-8 text-center text-[13px] text-ink-2">收藏的账号提示词会保存在本机，离线也能继续使用。</div>}

              {tab === "library" && loading && items.length === 0 && <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-ink-3"><LoaderCircle className="h-4 w-4 animate-spin" />正在读取账号提示词库…</div>}
              {tab === "library" && !loading && !error && items.length === 0 && <div className="rounded-2xl border border-dashed border-line bg-paper/40 px-5 py-10 text-center text-[13px] text-ink-2">{query || category ? "没有找到符合条件的提示词。" : "账号提示词库暂时没有内容。"}</div>}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {tab === "library" && items.map((item) => <PromptCard key={item.id} item={item} local={false} favorited={favoriteIds.has(item.id)} copied={copiedId === item.id} onUse={() => handleUsePrompt(item.prompt)} onCopy={() => void copyPrompt(item)} onFavorite={() => void favorite(item)} onDetails={() => setDetail(item)} />)}
                {tab === "favorites" && visibleLocal.map((item) => <PromptCard key={item.id} item={item} local favorited copied={copiedId === item.id} onUse={() => handleUsePrompt(item.prompt)} onCopy={() => void copyPrompt(item)} onDelete={() => void removePrompt(item.id)} onDetails={() => setDetail(item)} />)}
                {tab === "mine" && visibleLocal.map((item) => <PromptCard key={item.id} item={item} local favorited={false} copied={copiedId === item.id} onUse={() => handleUsePrompt(item.prompt)} onCopy={() => void copyPrompt(item)} onDelete={() => void removePrompt(item.id)} onDetails={() => setDetail(item)} />)}
              </div>

              {tab === "library" && hasMore && <div className="flex justify-center py-3"><button type="button" disabled={loadingMore || loading} onClick={() => void loadPage(items.length, true, generation.current, query.trim(), category)} className="inline-flex items-center gap-2 rounded-full border border-line px-4 py-2 text-[12px] text-ink-2 hover:bg-paper-3/60 disabled:opacity-50">{loadingMore && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}加载更多提示词</button></div>}
              {tab === "favorites" && local.favorites.length > 0 && visibleLocal.length === 0 && <p className="py-8 text-center text-[13px] text-ink-3">没有匹配的收藏。</p>}
              {tab === "mine" && local.custom.length > 0 && visibleLocal.length === 0 && <p className="py-8 text-center text-[13px] text-ink-3">没有匹配的自建提示词。</p>}
            </>
          )}
        </div>
      </div>

      <Dialog open={detail !== null} onOpenChange={(open) => { if (!open) setDetail(null); }}>
        <DialogContent showCloseButton={false} className="max-h-[85vh] max-w-2xl overflow-y-auto border border-line bg-paper p-5 text-ink shadow-2xl md:p-7">
          {detail && <>
            <DialogHeader className="pr-10 text-left">
              <div className="mono text-[10px] uppercase tracking-[0.15em] text-cinnabar">{detail.category || "未分类"}</div>
              <DialogTitle className="font-serif text-[20px] font-semibold text-ink">{detail.title || "（无标题）"}</DialogTitle>
              <DialogDescription className="text-[12px] leading-relaxed text-ink-2">查看完整提示词；填入对话后仍可编辑，不会自动发送。</DialogDescription>
            </DialogHeader>
            <DialogClose aria-label="关闭提示词详情" className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-full text-ink-2 hover:bg-paper-3"><X className="h-4 w-4" /></DialogClose>
            <pre className="max-h-[55vh] overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-paper-2/60 p-4 font-sans text-[13px] leading-relaxed text-ink">{detail.prompt}</pre>
            <div className="flex justify-end">
              <button type="button" onClick={() => { const prompt = detail.prompt; setDetail(null); handleUsePrompt(prompt); }} className="inline-flex items-center gap-2 rounded-full bg-indigo-ink px-4 py-2 text-[12px] text-white"><Sparkles className="h-3.5 w-3.5" />填入对话草稿</button>
            </div>
          </>}
        </DialogContent>
      </Dialog>

      <Dialog open={argForm !== null} onOpenChange={(open) => { if (!open) setArgForm(null); }}>
        <DialogContent showCloseButton={false} className="max-h-[85vh] max-w-xl overflow-y-auto border border-line bg-paper p-5 text-ink shadow-2xl">
          {argForm && <>
            <DialogHeader className="pr-10 text-left">
              <DialogTitle className="font-serif text-[18px] text-ink">先补充提示词参数</DialogTitle>
              <DialogDescription className="text-[12px] leading-relaxed text-ink-2">默认值已填好。填入对话后仍可以继续修改，不会自动发送。</DialogDescription>
            </DialogHeader>
            <DialogClose aria-label="关闭参数填写" className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-full text-ink-2 hover:bg-paper-3"><X className="h-4 w-4" /></DialogClose>
            <div className="max-h-[50vh] space-y-3 overflow-y-auto">{argForm.fields.map((field) => <label key={field.name} className="block"><span className="text-[12px] text-ink-2">{field.name}</span><textarea value={argForm.values[field.name] ?? ""} onChange={(event) => setArgForm((current) => current ? { ...current, values: { ...current.values, [field.name]: event.target.value } } : current)} rows={2} className="mt-1 w-full resize-y rounded-lg border border-line bg-paper/75 px-3 py-2 text-[13px] outline-none focus:border-cinnabar/50" /></label>)}</div>
            <div className="flex justify-end gap-2"><button type="button" onClick={() => setArgForm(null)} className="rounded-full border border-line px-4 py-2 text-[12px] text-ink-2">取消</button><button type="button" onClick={() => { const text = applyPromptArguments(argForm.raw, argForm.values); setArgForm(null); onUsePrompt(text); }} className="rounded-full bg-indigo-ink px-4 py-2 text-[12px] text-white">带入对话</button></div>
          </>}
        </DialogContent>
      </Dialog>
    </section>
  );
}
