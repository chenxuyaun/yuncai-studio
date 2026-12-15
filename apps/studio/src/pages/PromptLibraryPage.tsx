/**
 * 提示词库（独立页面）。
 *
 * 三个来源：
 * - 库：云章账号的远程提示词库（`search_prompts`，令牌由凭据管理器解析）
 * - 收藏：本地快照，远程那条被删了也能用
 * - 我的：本地自建条目
 *
 * 列表是多列瀑布流 + 滚动加载（到底自动取下一页），不分页；
 * 点卡片开详情看完整原文。
 */
import { Loader2, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  deleteLocalPrompt,
  localPrompts,
  saveLocalPrompt,
  searchPrompts,
  togglePromptFavorite,
  type LocalPrompt,
  type LocalPromptState,
  type PromptView,
} from "../lib/api";
import { PromptCard } from "../components/prompts/prompt-card.component";
import { PromptMineForm } from "../components/prompts/prompt-mine-form.component";
import { PromptDetailDialog } from "../components/prompts/prompt-detail-dialog.component";
import { applyPromptArguments, extractPromptArguments, type PromptArgument } from "../lib/prompt-arguments";

/** 每次取多少条（滚动加载的一页）。 */
const PAGE_SIZE = 40;

type Tab = "library" | "favorites" | "mine";

type Props = {
  /** 点「用它生成」：把提示词带到创作台 */
  onUsePrompt?: (prompt: string) => void;
};

export function PromptLibraryPage({ onUsePrompt }: Props) {
  const [tab, setTab] = useState<Tab>("library");
  // 「用它生成」时若提示词带参数，先开表单填（有默认值就预填），填完再带去创作台。
  const [argForm, setArgForm] = useState<{
    raw: string;
    fields: PromptArgument[];
    values: Record<string, string>;
  } | null>(null);
  /** 点「用它生成」：没有参数就直接带走；有参数先开表单。 */
  const requestUse = (raw: string) => {
    if (!onUsePrompt) return;
    const fields = extractPromptArguments(raw);
    if (fields.length === 0) {
      onUsePrompt(raw);
      return;
    }
    setArgForm({
      raw,
      fields,
      values: Object.fromEntries(fields.map((field) => [field.name, field.defaultValue])),
    });
  };
  const [text, setText] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [items, setItems] = useState<PromptView[]>([]);
  const [categories, setCategories] = useState<{ name: string; count: number }[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [local, setLocal] = useState<LocalPromptState>({ favorites: [], custom: [] });
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // 自建表单
  const [draftTitle, setDraftTitle] = useState("");
  const [draftCategory, setDraftCategory] = useState("我的");
  const [draftPrompt, setDraftPrompt] = useState("");
  const [saving, setSaving] = useState(false);
  // 详情弹窗
  const [detail, setDetail] = useState<{ item: PromptView | LocalPrompt; kind: Tab } | null>(null);
  const debounce = useRef<number | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  // 请求代次：搜索/切分类时作废在途的旧请求，避免回来把列表盖掉
  const generation = useRef(0);

  /**
   * 取一页：`append=false` 是替换（首屏/搜索/切分类），`true` 是追加（滚动到底）。
   * 追加时按 id 去重——翻页期间若有新记录写入，offset 会错位。
   */
  const loadPage = useCallback(
    async (
      offset: number,
      append: boolean,
      nextText: string,
      nextCategory: string | null,
    ) => {
      const token = generation.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const result = await searchPrompts({
          text: nextText,
          category: nextCategory,
          offset,
          limit: PAGE_SIZE,
        });
        if (token !== generation.current) return; // 已有更新的请求，丢弃这一页
        setTotal(result.total);
        setCategories(result.categories);
        setItems((prev) => {
          if (!append) return result.items;
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...result.items.filter((item) => !seen.has(item.id))];
        });
        setHasMore(result.items.length === PAGE_SIZE);
      } catch (cause) {
        if (token === generation.current) setError(String(cause));
      } finally {
        if (token === generation.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [],
  );

  const loadLocal = async () => {
    try {
      const next = await localPrompts();
      setLocal(next);
    } catch (cause) {
      setError(String(cause));
    }
  };

  useEffect(() => {
    void loadPage(0, false, "", null);
    void loadLocal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 搜索 / 分类 / 回到「库」页签：作废在途请求，重新从第 0 条取（300ms 防抖）
  useEffect(() => {
    if (tab !== "library") return;
    generation.current += 1;
    if (debounce.current) window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(
      () => void loadPage(0, false, text.trim(), category),
      300,
    );
    return () => {
      if (debounce.current) window.clearTimeout(debounce.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, category, tab]);

  // 滚动到底自动加载下一页：哨兵进入视口就取
  useEffect(() => {
    if (tab !== "library" || !hasMore || loading || loadingMore) return;
    const node = sentinelRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadPage(items.length, true, text.trim(), category);
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, hasMore, loading, loadingMore, items.length, text, category]);

  const copy = async (id: string, prompt: string) => {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1200);
    } catch {
      setError("复制失败：浏览器不允许写剪贴板");
    }
  };

  const isFavorite = (id: string) => local.favorites.some((item) => item.id === id);

  const favorite = async (item: PromptView | LocalPrompt) => {
    try {
      const next = await togglePromptFavorite({
        id: item.id,
        title: item.title,
        category: item.category,
        prompt: item.prompt,
        source: "source" in item ? item.source : "",
        savedAt: 0,
      });
      setLocal(next);
    } catch (cause) {
      setError(String(cause));
    }
  };

  const addMine = async () => {
    setSaving(true);
    try {
      const next = await saveLocalPrompt({
        id: "",
        title: draftTitle,
        category: draftCategory,
        prompt: draftPrompt,
        source: "本地",
        savedAt: 0,
      });
      setLocal(next);
      setDraftTitle("");
      setDraftPrompt("");
      setTab("mine");
    } catch (cause) {
      setError(String(cause));
    } finally {
      setSaving(false);
    }
  };

  const removeMine = async (id: string) => {
    try {
      setLocal(await deleteLocalPrompt(id));
    } catch (cause) {
      setError(String(cause));
    }
  };

  // 收藏/我的：本地搜索（不请求远程）
  const query = text.trim().toLowerCase();
  const matches = (item: LocalPrompt) =>
    !query ||
    item.title.toLowerCase().includes(query) ||
    item.prompt.toLowerCase().includes(query) ||
    item.category.toLowerCase().includes(query);
  const shownFavorites = local.favorites.filter(matches);
  const shownMine = local.custom.filter(matches);

  const card = (item: PromptView | LocalPrompt, kind: Tab, index: number) => (
    <PromptCard
      key={`${kind}-${item.id}-${index}`}
      item={item}
      localItem={kind !== "library"}
      favorited={isFavorite(item.id)}
      copied={copiedId === item.id}
      onOpen={() => setDetail({ item, kind })}
      onCopy={() => void copy(item.id, item.prompt)}
      onUse={onUsePrompt ? () => requestUse(item.prompt) : undefined}
      onFavorite={() => void favorite(item)}
      onDelete={() => void removeMine(item.id)}
    />
  );

  return (
    <div className="flex-1 overflow-auto px-5 py-5">
      <div className="mx-auto flex w-full max-w-[1560px] flex-col gap-4">
        <header>
          <h1 className="text-[16px] font-semibold text-fg">提示词</h1>
          <p className="mt-1 text-[12px] leading-relaxed text-fg-muted">
            账号里的库（{total} 条，已加载 {items.length} 条）+ 本地收藏（{local.favorites.length}）+ 自建（{local.custom.length}）。
            收藏是本地快照，远程删了也还在。
          </p>
        </header>

        {/* 来源切换 */}
        <div className="flex items-center gap-1">
          {(
            [
              ["library", `库 ${total}`],
              ["favorites", `收藏 ${local.favorites.length}`],
              ["mine", `我的 ${local.custom.length}`],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              onClick={() => setTab(value)}
              className={`rounded-full px-3 py-1 text-[11px] ${
                tab === value ? "bg-brand-soft text-brand" : "text-fg-muted hover:bg-surface hover:text-fg"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 rounded-lg border border-hairline bg-surface px-3 py-2">
          <Search size={14} strokeWidth={1.8} className="shrink-0 text-fg-muted" />
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={tab === "library" ? "搜索账号库：主体、光线、风格…" : "在本地搜索…"}
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[12px] text-fg outline-none placeholder:text-fg-muted"
          />
          {loading && tab === "library" && (
            <Loader2 size={13} strokeWidth={2} className="animate-spin text-fg-muted" />
          )}
        </div>

        {tab === "library" && categories.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setCategory(null)}
              className={`rounded-full px-2.5 py-1 text-[11px] ${category === null ? "bg-brand-soft text-brand" : "text-fg-muted hover:bg-surface hover:text-fg"}`}
            >
              全部 {total}
            </button>
            {categories.map((item) => (
              <button
                key={item.name}
                onClick={() => setCategory(item.name)}
                className={`rounded-full px-2.5 py-1 text-[11px] ${
                  category === item.name ? "bg-brand-soft text-brand" : "text-fg-muted hover:bg-surface hover:text-fg"
                }`}
              >
                {item.name} {item.count}
              </button>
            ))}
          </div>
        )}

        {error && (
          <div className="rounded-[6px] border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 px-3 py-2 text-[11px] text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {tab === "mine" && (
          <PromptMineForm
            title={draftTitle}
            category={draftCategory}
            prompt={draftPrompt}
            saving={saving}
            onTitle={setDraftTitle}
            onCategory={setDraftCategory}
            onPrompt={setDraftPrompt}
            onSave={() => void addMine()}
          />
        )}

        {/* 瀑布流：列宽随容器变，卡片高度不齐也能各归各位 */}
        <div className="columns-1 gap-3 sm:columns-2 lg:columns-3 xl:columns-4">
          {tab === "library" && items.map((item, index) => card(item, "library", index))}
          {tab === "favorites" && shownFavorites.map((item, index) => card(item, "favorites", index))}
          {tab === "mine" && shownMine.map((item, index) => card(item, "mine", index))}
        </div>

        {/* 滚动加载：哨兵进入视口就取下一页 */}
        {tab === "library" && (
          <div ref={sentinelRef} className="flex items-center justify-center py-4 text-[11px] text-fg-muted">
            {loadingMore ? (
              <span className="flex items-center gap-1.5">
                <Loader2 size={12} strokeWidth={2} className="animate-spin" />
                正在加载更多…
              </span>
            ) : hasMore ? (
              "继续向下滚动加载更多"
            ) : items.length > 0 ? (
              `已经到底了 · 共 ${items.length} 条`
            ) : null}
          </div>
        )}

        {tab === "library" && items.length === 0 && !loading && (
          <div className="rounded-lg border border-dashed border-hairline px-4 py-8 text-center text-[12px] text-fg-muted">
            {text || category ? "这个条件下没有提示词。" : "账号库里没有提示词。"}
          </div>
        )}
        {tab === "favorites" && shownFavorites.length === 0 && (
          <div className="rounded-lg border border-dashed border-hairline px-4 py-8 text-center text-[12px] text-fg-muted">
            {local.favorites.length === 0 ? "还没有收藏。在「库」里点卡片上的星标就能收藏。" : "没有匹配的收藏。"}
          </div>
        )}
        {tab === "mine" && shownMine.length === 0 && (
          <div className="rounded-lg border border-dashed border-hairline px-4 py-8 text-center text-[12px] text-fg-muted">
            {local.custom.length === 0 ? "还没有自建提示词。用上面的表单加一条。" : "没有匹配的自建条目。"}
          </div>
        )}
      </div>

      {argForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4">
          <div
            className="w-full max-w-[440px] rounded-lg border border-hairline bg-surface p-4 shadow-xl"
            data-prompt-arg-form
          >
            <div className="text-[13px] font-medium text-fg">这条提示词需要先填参数</div>
            <div className="mt-1 text-[11px] text-fg-muted">
              已按默认值预填，可直接改；留空就用默认值。
            </div>
            <div className="mt-3 max-h-[45vh] space-y-2 overflow-y-auto">
              {argForm.fields.map((field) => (
                <label key={field.name} className="block">
                  <span className="text-[11px] text-fg-muted">{field.name}</span>
                  <textarea
                    value={argForm.values[field.name] ?? ""}
                    onChange={(event) =>
                      setArgForm((current) =>
                        current
                          ? {
                              ...current,
                              values: { ...current.values, [field.name]: event.target.value },
                            }
                          : current,
                      )
                    }
                    rows={2}
                    data-prompt-arg={field.name}
                    className="mt-1 w-full resize-y rounded border border-hairline bg-canvas px-2 py-1 text-[12px] text-fg"
                  />
                </label>
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setArgForm(null)}
                className="h-8 rounded-[6px] border border-hairline px-3 text-[12px] text-fg-muted hover:bg-canvas"
              >
                取消
              </button>
              <button
                type="button"
                data-prompt-arg-apply
                onClick={() => {
                  const filled = applyPromptArguments(argForm.raw, argForm.values);
                  setArgForm(null);
                  onUsePrompt?.(filled);
                }}
                className="h-8 rounded-[6px] bg-brand px-3 text-[12px] text-white"
              >
                用这条提示词
              </button>
            </div>
          </div>
        </div>
      )}
      <PromptDetailDialog
        key={detail?.item.id ?? "none"}
        item={detail?.item ?? null}
        open={detail !== null}
        favorited={detail ? isFavorite(detail.item.id) : false}
        onClose={() => setDetail(null)}
        onCopy={(value) => {
          if (detail) void copy(detail.item.id, value);
        }}
        onUse={onUsePrompt ? (text: string) => requestUse(text) : undefined}
        onToggleFavorite={
          detail && detail.kind === "library" ? () => void favorite(detail.item) : undefined
        }
      />
    </div>
  );
}

