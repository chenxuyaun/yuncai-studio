import { useMemo, useState } from "react";
import { ExternalLink, Heart, ImageOff, Search } from "lucide-react";
import {
  handrawColorCategories,
  handrawImageSrc,
  handrawLayoutCategories,
  handrawStyleCategories,
  readHandrawFavorites,
  searchHandrawColors,
  searchHandrawLayouts,
  searchHandrawStyles,
  toggleHandrawFavorite,
  HANDRAW_RESOURCE_VERSION,
  HANDRAW_SOURCE_URL,
  type HandrawKind,
} from "./handraw-resources";

const PAGE_SIZE = 60;

const KIND_LABELS: Record<HandrawKind, string> = { style: "画风", layout: "图型", color: "配色" };

interface BrowserEntry {
  kind: HandrawKind;
  id: string;
  name: string;
  sub: string;
  category: string;
  image: string;
  detail: string;
}

export function HandrawResourceBrowser({ onApply }: { onApply: (kind: HandrawKind, id: string) => void }) {
  const [kind, setKind] = useState<HandrawKind>("style");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favorites, setFavorites] = useState(() => readHandrawFavorites());
  const [detailId, setDetailId] = useState<string | null>(null);
  const [visible, setVisible] = useState(PAGE_SIZE);

  const categories = kind === "style" ? handrawStyleCategories() : kind === "layout" ? handrawLayoutCategories() : handrawColorCategories();
  const favIds = favorites[kind];

  const entries = useMemo<BrowserEntry[]>(() => {
    const options = { query, category, favoritesOnly };
    if (kind === "style") {
      return searchHandrawStyles(options, favIds).map((style) => ({
        kind, id: style.id, name: `${style.id} ${style.enName}`, sub: style.reference ? `参考 ${style.reference}` : "",
        category: style.category, image: style.image, detail: style.featuresZh || `英文风格名 ${style.enName}`,
      }));
    }
    if (kind === "layout") {
      return searchHandrawLayouts(options, favIds).map((layout) => ({
        kind, id: layout.id, name: `${layout.id} ${layout.zhName}`, sub: layout.category,
        category: layout.category, image: layout.image, detail: layout.promptZh,
      }));
    }
    return searchHandrawColors(options, favIds).map((color) => ({
      kind, id: color.id, name: `${color.id} ${color.zhName}`, sub: color.tagline,
      category: color.category, image: color.image, detail: color.promptZh,
    }));
  }, [kind, query, category, favoritesOnly, favIds]);

  const detail = entries.find((entry) => entry.id === detailId) ?? null;
  const shown = entries.slice(0, visible);

  const switchKind = (next: HandrawKind) => {
    setKind(next);
    setCategory("");
    setDetailId(null);
    setVisible(PAGE_SIZE);
  };

  const toggleFavorite = (id: string) => {
    setFavorites(toggleHandrawFavorite(kind, id));
  };

  return (
    <div className="grid min-w-0 gap-2 rounded-lg border border-[var(--saios-line)] p-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1" role="tablist" aria-label="资源库">
          {(["style", "layout", "color"] as HandrawKind[]).map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={kind === item}
              className={kind === item ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
              onClick={() => switchKind(item)}
            >
              {KIND_LABELS[item]}库
            </button>
          ))}
        </div>
        <button
          type="button"
          className={`saios-btn-ghost is-sm ${favoritesOnly ? "" : ""}`}
          aria-pressed={favoritesOnly}
          style={favoritesOnly ? { color: "#f59e0b" } : undefined}
          onClick={() => {
            setFavoritesOnly((value) => !value);
            setDetailId(null);
          }}
        >
          <Heart size={13} fill={favoritesOnly ? "currentColor" : "none"} aria-hidden="true" /> 收藏
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1">
          <Search size={13} aria-hidden="true" style={{ position: "absolute", left: 8, top: 9, color: "var(--saios-muted)" }} />
          <input
            className="saios-input"
            style={{ paddingLeft: 26 }}
            value={query}
            aria-label={`检索${KIND_LABELS[kind]}（编号、名称、参考或分类）`}
            placeholder={`搜编号 / 名称 / 参考 / 分类，如 ${kind === "color" ? "C-10 或 鼠尾草" : kind === "layout" ? "SC-001" : "FB-004"}`}
            onChange={(e) => {
              setQuery(e.target.value);
              setDetailId(null);
              setVisible(PAGE_SIZE);
            }}
          />
        </label>
        <select
          className="saios-select min-w-0"
          style={{ maxWidth: 150 }}
          aria-label="按分类筛选"
          value={category}
          onChange={(e) => {
            setCategory(e.target.value);
            setDetailId(null);
          }}
        >
          <option value="">全部分类</option>
          {categories.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </div>
      <p className="m-0 text-[12px] text-[var(--saios-muted)]">
        匹配 {entries.length} 条{entries.length > visible ? ` · 显示前 ${visible} 条` : ""}
        {entries.length > visible && (
          <button type="button" className="saios-btn-ghost is-sm" style={{ marginLeft: 8 }} onClick={() => setVisible((value) => value + PAGE_SIZE)}>
            加载更多
          </button>
        )}
      </p>
      {shown.length === 0 ? (
        <div className="grid gap-2 py-4 text-center text-[12px] text-[var(--saios-muted)]">
          没有匹配的资源。可清空搜索、切换分类，或按编号（如 FB-004 / SC-001 / C-10）检索。
          <button type="button" className="saios-btn-ghost is-sm justify-self-center" onClick={() => { setQuery(""); setCategory(""); setFavoritesOnly(false); }}>
            清空筛选
          </button>
        </div>
      ) : (
        <div className="grid max-h-72 grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
          {shown.map((entry) => {
            const favorited = favIds.includes(entry.id);
            return (
              <button
                key={entry.id}
                type="button"
                className="grid gap-1 rounded-lg border border-[var(--saios-line)] p-1.5 text-left transition-colors hover:border-[var(--saios-active-border)]"
                onClick={() => setDetailId(entry.id === detailId ? null : entry.id)}
                aria-expanded={entry.id === detailId}
              >
                <span className="relative block h-20 overflow-hidden rounded-md bg-black/20">
                  <span className="absolute inset-0 flex items-center justify-center text-[var(--saios-muted)]">
                    <ImageOff size={18} aria-hidden="true" />
                  </span>
                  <img
                    src={handrawImageSrc(entry.image)}
                    alt="" loading="lazy"
                    className="absolute inset-0 h-full w-full object-cover"
                    onError={(event) => { event.currentTarget.style.display = "none"; }}
                  />
                </span>
                <span className="flex items-center gap-1 text-[11.5px] font-semibold">
                  <span className="truncate">{entry.name}</span>
                  {favorited && <Heart size={11} className="shrink-0 text-amber-400" fill="currentColor" aria-label="已收藏" />}
                </span>
                <span className="truncate text-[10.5px] text-[var(--saios-muted)]">{entry.sub || entry.category}</span>
              </button>
            );
          })}
        </div>
      )}
      {detail && (
        <div className="grid gap-2 rounded-lg border border-[var(--saios-line)] bg-black/10 p-3">
          <div className="flex flex-wrap items-start gap-3">
            <img
              src={handrawImageSrc(detail.image)}
              alt={`${detail.id} 样图`}
              loading="lazy"
              className="max-h-44 max-w-[45%] rounded-md border border-[var(--saios-line)] object-contain"
              onError={(event) => { event.currentTarget.style.display = "none"; }}
            />
            <div className="grid min-w-0 flex-1 gap-1">
              <strong className="text-[13px]">{detail.name}</strong>
              <span className="text-[11.5px] text-[var(--saios-muted)]">分类：{detail.category} · 编号：{detail.id}</span>
              {detail.sub && !detail.sub.startsWith("参考") && <span className="text-[11.5px] text-[var(--saios-muted)]">{detail.sub}</span>}
              {detail.sub.startsWith("参考") && <span className="text-[11.5px] text-[var(--saios-muted)]">{detail.sub}（署名来源）</span>}
              <p className="m-0 text-[12px] leading-relaxed">{detail.detail}</p>
              <div className="mt-1 flex flex-wrap gap-2">
                <button type="button" className="saios-btn-primary is-sm" onClick={() => onApply(detail.kind, detail.id)}>
                  应用到创作区
                </button>
                <button type="button" className="saios-btn-ghost is-sm" onClick={() => toggleFavorite(detail.id)}>
                  <Heart size={13} fill={favIds.includes(detail.id) ? "currentColor" : "none"} aria-hidden="true" />
                  {favIds.includes(detail.id) ? "取消收藏" : "收藏"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <p className="m-0 text-[10.5px] text-[var(--saios-muted)]">
        资源版本 {HANDRAW_RESOURCE_VERSION} ·
        <a href={HANDRAW_SOURCE_URL} target="_blank" rel="noreferrer" style={{ marginLeft: 4 }}>
          来源与署名：yang0 / handraw-style <ExternalLink size={11} aria-hidden="true" />
        </a>
        （MIT + 署名要求；样图按需加载，缺图不影响检索与应用）
      </p>
    </div>
  );
}
