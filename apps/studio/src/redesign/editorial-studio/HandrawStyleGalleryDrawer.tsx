import { useMemo, useState } from "react";
import { motion } from "motion/react";
import { Search, Sparkles, Star, X } from "lucide-react";
import { TACTILE_SPRING, TOP_DRAWER_TRANSITION } from "../utils/tactile-motion";
import {
  HANDRAW_COLORS,
  HANDRAW_LAYOUTS,
  HANDRAW_STYLES,
  handrawColorCategories,
  handrawImageSrc,
  handrawLayoutCategories,
  handrawStyleCategories,
  readHandrawFavorites,
  searchHandrawColors,
  searchHandrawLayouts,
  searchHandrawStyles,
  toggleHandrawFavorite,
} from "../../saios/pages/toolkit/handraw/handraw-resources";

interface HandrawStyleGalleryDrawerProps {
  activeStyleId: string;
  activeLayoutId?: string;
  activeColorId?: string;
  onSelectStyle: (styleId: string, label: string) => void;
  onSelectLayout: (layoutId: string | undefined, label: string) => void;
  onSelectColor: (colorId: string | undefined, label: string) => void;
  onFavoritesChanged?: (favoriteStyleIds: string[]) => void;
  onBatchFullGraphicText: () => void;
  onClose: () => void;
}

/**
 * 全量 Handraw 样式库浏览器（同步自 yang0/handraw-style 最新版）：
 * 完整开放 372 套画风（9 大分类 FA–FI）+ 170 套图型版式（SC/IG/SB/EC/IP）+ 36 套主题色 + 常用画风收藏夹。
 */
export function HandrawStyleGalleryDrawer({
  activeStyleId,
  activeLayoutId,
  activeColorId,
  onSelectStyle,
  onSelectLayout,
  onSelectColor,
  onFavoritesChanged,
  onBatchFullGraphicText,
  onClose,
}: HandrawStyleGalleryDrawerProps) {
  const [tab, setTab] = useState<"style" | "layout" | "color">("style");
  const [query, setQuery] = useState("");
  const [styleCat, setStyleCat] = useState<string>("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favStyleIds, setFavStyleIds] = useState<string[]>(() => readHandrawFavorites().style);
  const [layoutCat, setLayoutCat] = useState<string>("");
  const [colorCat, setColorCat] = useState<string>("");

  const styleCategories = useMemo(() => handrawStyleCategories(), []);
  const layoutCategories = useMemo(() => handrawLayoutCategories(), []);
  const colorCategories = useMemo(() => handrawColorCategories(), []);

  const filteredStyles = useMemo(
    () =>
      searchHandrawStyles(
        { query, category: styleCat || undefined, favoritesOnly },
        favStyleIds,
      ),
    [favStyleIds, favoritesOnly, query, styleCat],
  );
  const filteredLayouts = useMemo(
    () => searchHandrawLayouts({ query, category: layoutCat || undefined }),
    [query, layoutCat],
  );
  const filteredColors = useMemo(
    () => searchHandrawColors({ query, category: colorCat || undefined }),
    [query, colorCat],
  );

  return (
    <motion.section
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={TOP_DRAWER_TRANSITION}
      className="shrink-0 border-b border-black/[0.07] bg-white px-6 py-4 shadow-[0_8px_24px_-12px_rgba(17,19,24,0.08)]"
    >
      <div className="mx-auto max-w-6xl">
        {/* 顶行：3 类大库切换 + 搜索 + 整套直出 + 关闭 */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-[12px] bg-[#F4F2EC] p-1 text-[12px]">
              {(
                [
                  { id: "style", label: `画风 (${HANDRAW_STYLES.length})` },
                  {
                    id: "layout",
                    label: `图型版式 (${HANDRAW_LAYOUTS.length})${activeLayoutId ? ` · ${activeLayoutId}` : ""}`,
                  },
                  {
                    id: "color",
                    label: `经典配色 (${HANDRAW_COLORS.length})${activeColorId ? ` · ${activeColorId}` : ""}`,
                  },
                ] as const
              ).map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTab(item.id);
                      setQuery("");
                    }}
                    className={`tactile-press relative rounded-[9px] px-3 py-1 font-semibold ${
                      active ? "text-white" : "text-[#525866] hover:text-[#17191D]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="handraw-gallery-tab"
                        transition={TACTILE_SPRING}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 rounded-[9px] bg-[#17191D] shadow-xs"
                      />
                    )}
                    <span className="tabular-nums-strict relative z-10">{item.label}</span>
                  </button>
                );
              })}
            </div>
            <span className="tabular-nums-strict text-[11px] text-[#8C93A4]">
              当前匹配{" "}
              {tab === "style"
                ? filteredStyles.length
                : tab === "layout"
                  ? filteredLayouts.length
                  : filteredColors.length}{" "}
              项
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#8C93A4]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  tab === "style"
                    ? "搜编号/画风（如 FA-002 / 水彩 / 黏土 / 摄影 / 动漫）"
                    : tab === "layout"
                      ? "搜图型（如 SC- / 信息图 / 四格 / 电商 / 对比）"
                      : "搜配色（如 克莱因蓝 / 鼠尾草 / 佩恩灰）"
                }
                className="tactile-input h-8 w-64 rounded-[10px] border border-black/[0.08] bg-[#FAF9F7] pl-8 pr-2.5 text-[11.5px]"
              />
            </label>
            <button
              type="button"
              onClick={onBatchFullGraphicText}
              className="tactile-press inline-flex h-8 items-center gap-1 rounded-[10px] bg-[#17191D] px-3 text-[11.5px] font-semibold text-white hover:bg-[#24272D]"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#FF7545]" />
              <span>按此配方全套手绘整图直出</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="tactile-press rounded-lg p-1 text-[#8C93A4] hover:bg-[#F3F1EC] hover:text-[#17191D]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 分类筛选胶囊栏 */}
        {tab === "style" && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                setFavoritesOnly((prev) => !prev);
                setStyleCat("");
              }}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
                favoritesOnly
                  ? "border-amber-400 bg-amber-50 text-amber-900"
                  : "border-[#E5E2DB] bg-white text-[#525866] hover:border-amber-400"
              }`}
            >
              <Star className={`h-3 w-3 ${favoritesOnly ? "fill-amber-500 text-amber-500" : "text-amber-500"}`} />
              <span>我的收藏 ({favStyleIds.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setFavoritesOnly(false);
                setStyleCat("");
              }}
              className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                !styleCat && !favoritesOnly ? "bg-[#17191D] text-white" : "bg-[#FAF8F4] text-[#525866] hover:bg-[#EFECE6]"
              }`}
            >
              全部 ({HANDRAW_STYLES.length})
            </button>
            {styleCategories.map((cat) => {
              const count = HANDRAW_STYLES.filter((s) => s.category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setFavoritesOnly(false);
                    setStyleCat(cat);
                  }}
                  className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                    styleCat === cat && !favoritesOnly
                      ? "bg-[#17191D] text-white"
                      : "bg-[#FAF8F4] text-[#525866] hover:bg-[#EFECE6]"
                  }`}
                >
                  {cat} ({count})
                </button>
              );
            })}
          </div>
        )}

        {tab === "layout" && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => onSelectLayout(undefined, "自动默认图型")}
              className={`rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
                !activeLayoutId
                  ? "border-[#FF7545] bg-[#FFF8F4] text-[#D95525]"
                  : "border-[#E5E2DB] bg-white text-[#525866]"
              }`}
            >
              自动默认图型
            </button>
            <button
              type="button"
              onClick={() => setLayoutCat("")}
              className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                !layoutCat ? "bg-[#17191D] text-white" : "bg-[#FAF8F4] text-[#525866] hover:bg-[#EFECE6]"
              }`}
            >
              全部分类 ({HANDRAW_LAYOUTS.length})
            </button>
            {layoutCategories.map((cat) => {
              const count = HANDRAW_LAYOUTS.filter((l) => l.category === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setLayoutCat(cat)}
                  className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                    layoutCat === cat
                      ? "bg-[#17191D] text-white"
                      : "bg-[#FAF8F4] text-[#525866] hover:bg-[#EFECE6]"
                  }`}
                >
                  {cat} ({count})
                </button>
              );
            })}
          </div>
        )}

        {tab === "color" && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[11px]">
            <button
              type="button"
              onClick={() => onSelectColor(undefined, "主题自然配色")}
              className={`rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
                !activeColorId
                  ? "border-[#FF7545] bg-[#FFF8F4] text-[#D95525]"
                  : "border-[#E5E2DB] bg-white text-[#525866]"
              }`}
            >
              不锁定配色（自然）
            </button>
            <button
              type="button"
              onClick={() => setColorCat("")}
              className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                !colorCat ? "bg-[#17191D] text-white" : "bg-[#FAF8F4] text-[#525866] hover:bg-[#EFECE6]"
              }`}
            >
              全部色系 ({HANDRAW_COLORS.length})
            </button>
            {colorCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setColorCat(cat)}
                className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                  colorCat === cat
                    ? "bg-[#17191D] text-white"
                    : "bg-[#FAF8F4] text-[#525866] hover:bg-[#EFECE6]"
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        )}

        {/* 完整滚动网格（支持流畅滚动浏览全部 372 画风 / 170 图型 / 36 配色） */}
        <div className="grid max-h-[340px] grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-4 md:grid-cols-6">
          {tab === "style" &&
            filteredStyles.map((style) => {
              const selected = activeStyleId === style.id;
              const isFav = favStyleIds.includes(style.id);
              return (
                <div
                  key={style.id}
                  onClick={() => onSelectStyle(style.id, `${style.id} ${style.enName}`)}
                  className={`group relative flex cursor-pointer flex-col overflow-hidden rounded-xl border text-left transition-all ${
                    selected
                      ? "border-[#17191D] ring-2 ring-[#17191D]"
                      : "border-[#E5E2DB] hover:border-[#17191D]"
                  }`}
                >
                  <div className="relative h-24 w-full overflow-hidden bg-[#FAF8F4]">
                    <img
                      src={handrawImageSrc(style.image)}
                      alt={style.id}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform group-hover:scale-105"
                    />
                    <button
                      type="button"
                      title={isFav ? "取消收藏画风" : "收藏为我的招牌画风（置顶到右侧快捷栏）"}
                      onClick={(e) => {
                        e.stopPropagation();
                        const next = toggleHandrawFavorite("style", style.id);
                        setFavStyleIds(next.style);
                        onFavoritesChanged?.(next.style);
                      }}
                      className={`absolute right-1.5 top-1.5 rounded-full p-1 transition-all ${
                        isFav
                          ? "bg-white/95 text-amber-500 shadow-xs"
                          : "bg-black/45 text-white/85 opacity-0 hover:bg-black/70 group-hover:opacity-100"
                      }`}
                    >
                      <Star className={`h-3 w-3 ${isFav ? "fill-amber-500" : ""}`} />
                    </button>
                  </div>
                  <div className="p-2">
                    <div className="flex items-center justify-between gap-1 text-[10.5px]">
                      <span className="font-mono font-bold text-[#17191D]">{style.id}</span>
                      <span className="truncate text-[#8C93A4]">{style.category}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] font-medium text-[#383E4A]">
                      {style.enName}
                    </div>
                  </div>
                </div>
              );
            })}

          {tab === "layout" &&
            filteredLayouts.map((layout) => {
              const selected = activeLayoutId === layout.id;
              return (
                <button
                  key={layout.id}
                  type="button"
                  onClick={() => onSelectLayout(layout.id, `${layout.id} ${layout.zhName}`)}
                  className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-all ${
                    selected
                      ? "border-[#17191D] ring-2 ring-[#17191D]"
                      : "border-[#E5E2DB] hover:border-[#17191D]"
                  }`}
                >
                  <div className="h-24 w-full overflow-hidden bg-[#FAF8F4]">
                    <img
                      src={handrawImageSrc(layout.image)}
                      alt={layout.id}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform group-hover:scale-105"
                    />
                  </div>
                  <div className="p-2">
                    <div className="flex items-center justify-between gap-1 text-[10.5px]">
                      <span className="font-mono font-bold text-[#17191D]">{layout.id}</span>
                      <span className="truncate text-[#8C93A4]">{layout.category}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] font-medium text-[#383E4A]">
                      {layout.zhName}
                    </div>
                  </div>
                </button>
              );
            })}

          {tab === "color" &&
            filteredColors.map((color) => {
              const selected = activeColorId === color.id;
              return (
                <button
                  key={color.id}
                  type="button"
                  onClick={() => onSelectColor(color.id, `${color.id} ${color.zhName}`)}
                  className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-all ${
                    selected
                      ? "border-[#17191D] ring-2 ring-[#17191D]"
                      : "border-[#E5E2DB] hover:border-[#17191D]"
                  }`}
                >
                  <div className="h-24 w-full overflow-hidden bg-[#FAF8F4]">
                    <img
                      src={handrawImageSrc(color.image)}
                      alt={color.id}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform group-hover:scale-105"
                    />
                  </div>
                  <div className="p-2">
                    <div className="flex items-center justify-between gap-1 text-[10.5px]">
                      <span className="font-mono font-bold text-[#17191D]">{color.id}</span>
                      <span className="truncate text-[#8C93A4]">{color.category}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] font-medium text-[#383E4A]">
                      {color.zhName}
                    </div>
                  </div>
                </button>
              );
            })}
        </div>
      </div>
    </motion.section>
  );
}
