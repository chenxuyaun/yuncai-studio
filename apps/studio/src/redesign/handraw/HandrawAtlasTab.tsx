import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Dices,
  LoaderCircle,
  Lock,
  Plus,
  Scale,
  Search,
  Sparkles,
  Star,
  Trash2,
  Unlock,
  Wand2,
  X,
} from "lucide-react";
import {
  FREE_LAYOUT_ID,
  HANDRAW_COLORS,
  HANDRAW_LAYOUTS,
  HANDRAW_STYLES,
  HANDRAW_TONES,
  NATURAL_COLOR_ID,
  getColorResource,
  getLayoutResource,
  getStyleResource,
  getToneResource,
  handrawColorCategories,
  handrawImageSrc,
  handrawLayoutCategories,
  handrawToneCategories,
  type HandrawFavorites,
  type HandrawKind,
} from "../../saios/pages/toolkit/handraw/handraw-resources";
import { generateHandrawImage } from "./handraw-api";
import {
  TONE_SWATCH_STYLES,
  buildHandrawPrompt,
  checkStyleTraitPurity,
  findSimilarStyles,
  rollStyleDice,
  type StyleDiceLocks,
} from "./handraw-engine";
import type {
  HandrawCustomResources,
  HandrawRecipeConfig,
  HandrawWork,
} from "./handraw-types";

type AtlasSection = "styles" | "layouts" | "colors" | "tones" | "custom";

interface CompareResult {
  status: "idle" | "running" | "done" | "failed";
  imageUrl?: string;
  imagePath?: string;
  jobId?: string;
  error?: string;
}

interface Props {
  config: HandrawRecipeConfig;
  theme: string;
  favorites: HandrawFavorites;
  customResources: HandrawCustomResources;
  onToggleFavorite: (kind: HandrawKind, id: string) => void;
  onPatchConfig: (patch: Partial<HandrawRecipeConfig>) => void;
  onGoStudio: (patch?: Partial<HandrawRecipeConfig>) => void;
  onUpsertCustomStyle: (input: {
    id?: string;
    name: string;
    category: string;
    reference: string;
    traitsZh: string;
    traitsEn: string;
  }) => void;
  onDeleteCustomStyle: (id: string) => void;
  onUpsertCustomLayout: (input: {
    id?: string;
    name: string;
    category: string;
    promptZh: string;
    promptEn: string;
  }) => void;
  onDeleteCustomLayout: (id: string) => void;
  onRecordWork: (input: {
    title: string;
    theme: string;
    sourceTab: HandrawWork["sourceTab"];
    recipe: HandrawRecipeConfig;
    tags: string;
    jobId: string;
    imagePath: string;
    prompt: string;
  }) => HandrawWork;
  onOpenAnnotate: (workId: string) => void;
}

const STYLE_GROUP_TABS = [
  { code: "ALL", label: "全部" },
  { code: "FA", label: "FA 社论幽默" },
  { code: "FB", label: "FB 绘本水彩" },
  { code: "FC", label: "FC 几何拼贴" },
  { code: "FD", label: "FD 日系清新" },
  { code: "FE", label: "FE 国潮叙事" },
  { code: "FF", label: "FF 立体偶人" },
  { code: "FG", label: "FG 复古动画" },
  { code: "FH", label: "FH 自由线稿" },
  { code: "FI", label: "FI 生活摄影" },
];

export function HandrawAtlasTab({
  config,
  theme,
  favorites,
  customResources,
  onToggleFavorite,
  onPatchConfig,
  onGoStudio,
  onUpsertCustomStyle,
  onDeleteCustomStyle,
  onUpsertCustomLayout,
  onDeleteCustomLayout,
  onRecordWork,
  onOpenAnnotate,
}: Props) {
  const [section, setSection] = useState<AtlasSection>("styles");
  const [query, setQuery] = useState("");
  const [groupCode, setGroupCode] = useState("ALL");
  const [subCategory, setSubCategory] = useState("ALL");
  const [favOnly, setFavOnly] = useState(false);

  // 画风骰子（默认紧凑折叠，减少首屏顶部密度）
  const [diceExpanded, setDiceExpanded] = useState(false);
  const [diceLocks, setDiceLocks] = useState<StyleDiceLocks>({
    style: false,
    layout: false,
    color: false,
    tone: false,
  });

  // 找相似抽屉
  const [similarTargetId, setSimilarTargetId] = useState<string | null>(null);

  // 多画风并排对比台（最多 4 套）
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareTheme, setCompareTheme] = useState(theme || "雨后窗台上一杯冒热气的手冲咖啡与摊开的速写本");
  const [compareRunning, setCompareRunning] = useState(false);
  const [compareResults, setCompareResults] = useState<Record<string, CompareResult>>({});
  const [compareWorkIds, setCompareWorkIds] = useState<Record<string, string>>({});

  // 我的自定义资源表单
  const [customStyleName, setCustomStyleName] = useState("");
  const [customStyleRef, setCustomStyleRef] = useState("");
  const [customStyleTraits, setCustomStyleTraits] = useState("");
  const [customLayoutName, setCustomLayoutName] = useState("");
  const [customLayoutPrompt, setCustomLayoutPrompt] = useState("");

  const purityViolations = useMemo(
    () => checkStyleTraitPurity(customStyleTraits),
    [customStyleTraits],
  );

  const filteredStyles = useMemo(() => {
    const q = query.trim().toLowerCase();
    const favSet = new Set(favorites.style);
    return HANDRAW_STYLES.filter((s) => {
      if (favOnly && !favSet.has(s.id)) return false;
      if (groupCode !== "ALL" && s.groupCode !== groupCode) return false;
      if (!q) return true;
      return `${s.id} ${s.enName} ${s.reference} ${s.category} ${s.featuresZh}`
        .toLowerCase()
        .includes(q);
    });
  }, [query, groupCode, favOnly, favorites.style]);

  const filteredLayouts = useMemo(() => {
    const q = query.trim().toLowerCase();
    const favSet = new Set(favorites.layout);
    return HANDRAW_LAYOUTS.filter((l) => {
      if (favOnly && !favSet.has(l.id)) return false;
      if (subCategory !== "ALL" && l.category !== subCategory) return false;
      if (!q) return true;
      return `${l.id} ${l.zhName} ${l.enName} ${l.category} ${l.keywords.join(" ")} ${l.promptZh}`
        .toLowerCase()
        .includes(q);
    });
  }, [query, subCategory, favOnly, favorites.layout]);

  const filteredColors = useMemo(() => {
    const q = query.trim().toLowerCase();
    const favSet = new Set(favorites.color);
    return HANDRAW_COLORS.filter((c) => {
      if (favOnly && !favSet.has(c.id)) return false;
      if (subCategory !== "ALL" && c.category !== subCategory) return false;
      if (!q) return true;
      return `${c.id} ${c.zhName} ${c.enName} ${c.tagline} ${c.category}`
        .toLowerCase()
        .includes(q);
    });
  }, [query, subCategory, favOnly, favorites.color]);

  const filteredTones = useMemo(() => {
    const q = query.trim().toLowerCase();
    return HANDRAW_TONES.filter((t) => {
      if (subCategory !== "ALL" && t.category !== subCategory) return false;
      if (!q) return true;
      return `${t.id} ${t.zhName} ${t.enName} ${t.descZh} ${t.category}`
        .toLowerCase()
        .includes(q);
    });
  }, [query, subCategory]);

  const similarMatches = useMemo(
    () => (similarTargetId ? findSimilarStyles(similarTargetId, 12) : []),
    [similarTargetId],
  );
  const similarTarget = similarTargetId ? getStyleResource(similarTargetId) : undefined;

  const activeStyle = getStyleResource(config.styleId);
  const activeLayout =
    config.layoutId && config.layoutId !== FREE_LAYOUT_ID ? getLayoutResource(config.layoutId) : undefined;
  const activeColor = config.colorIds[0] ? getColorResource(config.colorIds[0]) : undefined;
  const activeTone = config.toneId ? getToneResource(config.toneId) : undefined;

  const handleRollDice = () => {
    const rolled = rollStyleDice(
      {
        styleId: config.styleId,
        layoutId: config.layoutId || FREE_LAYOUT_ID,
        colorId: config.colorIds[0] || NATURAL_COLOR_ID,
        toneId: config.toneId || "",
      },
      diceLocks,
    );
    onPatchConfig({
      styleId: rolled.styleId,
      layoutId: rolled.layoutId,
      colorIds: rolled.colorId === NATURAL_COLOR_ID ? [] : [rolled.colorId],
      toneId: rolled.toneId,
    });
  };

  const toggleCompare = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 4) return [...prev.slice(1), id];
      return [...prev, id];
    });
  };

  const runCompareBatch = async () => {
    const promptTheme = compareTheme.trim();
    if (!promptTheme || compareIds.length === 0 || compareRunning) return;
    setCompareRunning(true);
    for (const sid of compareIds) {
      setCompareResults((prev) => ({ ...prev, [sid]: { status: "running" } }));
      try {
        const subCfg: HandrawRecipeConfig = {
          ...config,
          styleId: sid,
          style2Id: "",
        };
        const built = buildHandrawPrompt({ theme: promptTheme, config: subCfg }, customResources);
        const asset = await generateHandrawImage({
          prompt: built.forGeneration,
          ratio: subCfg.ratio,
        });
        const saved = onRecordWork({
          title: `对比 · ${sid}`,
          theme: promptTheme,
          sourceTab: "compare",
          recipe: subCfg,
          tags: built.tags,
          jobId: asset.jobId,
          imagePath: asset.imagePath,
          prompt: built.forGeneration,
        });
        setCompareWorkIds((prev) => ({ ...prev, [sid]: saved.id }));
        setCompareResults((prev) => ({
          ...prev,
          [sid]: {
            status: "done",
            imageUrl: asset.assetUrl,
            imagePath: asset.imagePath,
            jobId: asset.jobId,
          },
        }));
      } catch (err) {
        setCompareResults((prev) => ({
          ...prev,
          [sid]: {
            status: "failed",
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    }
    setCompareRunning(false);
  };

  const toggleColorInRecipe = (cid: string) => {
    const exists = config.colorIds.includes(cid);
    const next = exists
      ? config.colorIds.filter((c) => c !== cid)
      : [...config.colorIds.slice(-2), cid];
    onPatchConfig({ colorIds: next });
  };

  return (
    <div className="space-y-4">
      {/* 🎲 画风骰子灵感条 */}
      <section className="rounded-2xl border border-line bg-paper-2/85 px-3.5 py-2.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-cinnabar/12 text-cinnabar">
              <Dices className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <div className="truncate text-[13px] font-medium text-ink">
                画风骰子
                <span className="ml-2 font-normal text-ink-3">
                  当前：{activeStyle ? activeStyle.id : config.styleId || "未选"} · {activeLayout ? activeLayout.id : "自由版式"} · {activeColor ? activeColor.id : "自然色"}
                </span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRollDice}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-3 py-1.5 text-[12px] font-medium text-paper transition hover:bg-ink/90"
            >
              <Dices className="h-3.5 w-3.5" />
              摇一组手绘配方
            </button>
            <button
              type="button"
              onClick={() => onGoStudio()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-cinnabar/35 bg-cinnabar/10 px-3 py-1.5 text-[12px] font-medium text-cinnabar transition hover:bg-cinnabar/15"
            >
              <Wand2 className="h-3.5 w-3.5" />
              去创作台生图
            </button>
            <button
              type="button"
              onClick={() => setDiceExpanded((v) => !v)}
              className="inline-flex items-center gap-1 rounded-xl border border-line bg-paper/80 px-2.5 py-1.5 text-[11.5px] text-ink-2 transition hover:text-ink"
              title={diceExpanded ? "收起维度锁定面板" : "展开锁定指定维度"}
            >
              {diceExpanded ? "收起锁定" : "锁定维度"}
              {diceExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {diceExpanded && (
        <div className="mt-2.5 grid grid-cols-2 gap-2 lg:grid-cols-4">
          {(
            [
              {
                key: "style" as const,
                label: "主画风",
                value: activeStyle ? `${activeStyle.id} ${activeStyle.enName}` : config.styleId || "未选",
              },
              {
                key: "layout" as const,
                label: "图型版式",
                value: activeLayout ? `${activeLayout.id} ${activeLayout.zhName}` : "自由单幅插画",
              },
              {
                key: "color" as const,
                label: "主题色",
                value: activeColor
                  ? `${activeColor.id} ${activeColor.zhName}${config.colorIds.length > 1 ? ` +${config.colorIds.length - 1}` : ""}`
                  : "由主题自然决定",
              },
              {
                key: "tone" as const,
                label: "影调",
                value: activeTone ? `${activeTone.id} ${activeTone.zhName}` : "自然影调",
              },
            ] as const
          ).map((slot) => {
            const locked = diceLocks[slot.key];
            return (
              <div
                key={slot.key}
                className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[12px] transition ${
                  locked
                    ? "border-cinnabar/40 bg-cinnabar/6"
                    : "border-line bg-paper/80"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[10.5px] text-ink-3">{slot.label}</div>
                  <div className="truncate font-medium text-ink" title={slot.value}>
                    {slot.value}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDiceLocks((prev) => ({ ...prev, [slot.key]: !prev[slot.key] }))}
                  title={locked ? "解锁该维度" : "锁定该维度"}
                  className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg border transition ${
                    locked
                      ? "border-cinnabar/40 bg-cinnabar text-paper"
                      : "border-line bg-paper-2 text-ink-3 hover:text-ink"
                  }`}
                >
                  {locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                </button>
              </div>
            );
          })}
        </div>
        )}
      </section>

      {/* 子目录切换 + 搜索 + 对比台入口 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: "styles" as const, label: `画风 ${HANDRAW_STYLES.length}` },
              { key: "layouts" as const, label: `图型 ${HANDRAW_LAYOUTS.length}` },
              { key: "colors" as const, label: `主题色 ${HANDRAW_COLORS.length}` },
              { key: "tones" as const, label: `影调 ${HANDRAW_TONES.length}` },
              {
                key: "custom" as const,
                label: `我的自定义 ${customResources.styles.length + customResources.layouts.length}`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setSection(tab.key);
                setSubCategory("ALL");
              }}
              className={`rounded-xl px-3 py-1.5 text-[12.5px] font-medium transition ${
                section === tab.key
                  ? "bg-ink text-paper shadow-xs"
                  : "border border-line bg-paper-2/70 text-ink-2 hover:bg-paper-3"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {section !== "custom" && (
            <label className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-ink-3" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜编号 FA-002 / 参考作者 / 笔触关键词…"
                className="w-[240px] rounded-xl border border-line bg-paper py-1.5 pr-3 pl-8 text-[12.5px] text-ink outline-none focus:border-cinnabar/50"
              />
            </label>
          )}
          {(section === "styles" || section === "layouts" || section === "colors") && (
            <button
              type="button"
              onClick={() => setFavOnly((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[12px] transition ${
                favOnly
                  ? "border-cinnabar/45 bg-cinnabar/10 text-cinnabar"
                  : "border-line bg-paper text-ink-2 hover:bg-paper-2"
              }`}
            >
              <Star className={`h-3.5 w-3.5 ${favOnly ? "fill-current" : ""}`} />
              仅看收藏
            </button>
          )}
          {compareIds.length > 0 && (
            <button
              type="button"
              onClick={() => setCompareOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-ink/35 bg-indigo-ink/10 px-3 py-1.5 text-[12px] font-medium text-indigo-ink transition hover:bg-indigo-ink/15"
            >
              <Scale className="h-3.5 w-3.5" />
              对比台 ({compareIds.length}/4)
            </button>
          )}
        </div>
      </div>

      {/* ⚖️ 多画风并排对比台 */}
      {compareOpen && compareIds.length > 0 && (
        <section className="rounded-2xl border border-indigo-ink/30 bg-paper-2/95 p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Scale className="h-4 w-4 text-indigo-ink" />
              <h3 className="text-[14px] font-semibold text-ink">
                多画风并排对比台（已选 {compareIds.length}/4 套）
              </h3>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setCompareIds([]);
                  setCompareResults({});
                  setCompareOpen(false);
                }}
                className="text-[12px] text-ink-3 hover:text-ink"
              >
                清空对比
              </button>
              <button
                type="button"
                onClick={() => setCompareOpen(false)}
                className="rounded-lg border border-line px-2 py-1 text-[11.5px] text-ink-2 hover:bg-paper-3"
              >
                收起
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            <input
              value={compareTheme}
              onChange={(e) => setCompareTheme(e.target.value)}
              placeholder="输入同一画面主题，一键横向实测这几套画风的实际出图效果…"
              className="min-w-[260px] flex-1 rounded-xl border border-line bg-paper px-3 py-2 text-[13px] text-ink outline-none focus:border-indigo-ink/50"
            />
            <button
              type="button"
              disabled={compareRunning || !compareTheme.trim()}
              onClick={runCompareBatch}
              className="inline-flex items-center gap-1.5 rounded-xl bg-cinnabar px-4 py-2 text-[12.5px] font-medium text-paper transition hover:bg-cinnabar/90 disabled:opacity-50"
            >
              {compareRunning ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {compareRunning ? "正在批量实测出图…" : "同主题一键批量出图"}
            </button>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {compareIds.map((sid) => {
              const s = getStyleResource(sid);
              const res = compareResults[sid];
              const workId = compareWorkIds[sid];
              if (!s) return null;
              return (
                <div key={sid} className="flex flex-col rounded-xl border border-line bg-paper p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="mono rounded bg-paper-3 px-1.5 py-0.5 text-[11px] font-semibold text-ink">
                      {s.id}
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleCompare(sid)}
                      className="text-ink-3 hover:text-cinnabar"
                      title="移出对比"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="mt-1 truncate text-[12.5px] font-medium text-ink" title={s.enName}>
                    {s.enName}
                  </div>
                  <div className="mt-2 aspect-[4/3] overflow-hidden rounded-lg border border-line bg-paper-2">
                    {res?.status === "done" && res.imageUrl ? (
                      <img src={res.imageUrl} alt={s.id} className="h-full w-full object-cover" />
                    ) : (
                      <img
                        src={handrawImageSrc(s.image)}
                        alt={s.id}
                        loading="lazy"
                        className="h-full w-full object-cover opacity-90"
                      />
                    )}
                  </div>
                  <p className="mt-2 line-clamp-2 text-[11.5px] leading-relaxed text-ink-3">
                    {s.featuresZh}
                  </p>
                  <div className="mt-auto pt-2 flex items-center justify-between gap-1.5">
                    {res?.status === "running" && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-indigo-ink">
                        <LoaderCircle className="h-3 w-3 animate-spin" />
                        绘制中…
                      </span>
                    )}
                    {res?.status === "failed" && (
                      <span className="truncate text-[11px] text-cinnabar" title={res.error}>
                        {res.error}
                      </span>
                    )}
                    {(!res || res.status === "idle") && (
                      <span className="text-[11px] text-ink-3">样图预览</span>
                    )}
                    {res?.status === "done" && workId && (
                      <button
                        type="button"
                        onClick={() => onOpenAnnotate(workId)}
                        className="rounded-lg bg-jade/12 px-2 py-1 text-[11px] font-medium text-jade hover:bg-jade/20"
                      >
                        去批注改图
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onGoStudio({ styleId: sid })}
                      className="ml-auto rounded-lg border border-line px-2 py-1 text-[11px] text-ink-2 hover:bg-paper-2"
                    >
                      选用此风
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* === 1. 画风目录（221 套） === */}
      {section === "styles" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            {STYLE_GROUP_TABS.map((grp) => (
              <button
                key={grp.code}
                type="button"
                onClick={() => setGroupCode(grp.code)}
                className={`rounded-full px-2.5 py-1 text-[11.5px] transition ${
                  groupCode === grp.code
                    ? "bg-cinnabar text-paper font-medium"
                    : "border border-line bg-paper text-ink-2 hover:bg-paper-2"
                }`}
              >
                {grp.label}
              </button>
            ))}
            <span className="ml-auto self-center text-[11.5px] text-ink-3">
              显示 {filteredStyles.length} / {HANDRAW_STYLES.length} 套画风
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filteredStyles.map((style) => {
              const isPrimary = config.styleId === style.id;
              const isFusion = config.style2Id === style.id;
              const isFav = favorites.style.includes(style.id);
              const inCompare = compareIds.includes(style.id);
              return (
                <article
                  key={style.id}
                  className={`group flex flex-col overflow-hidden rounded-2xl border bg-paper transition ${
                    isPrimary
                      ? "border-cinnabar ring-1 ring-cinnabar/35 shadow-sm"
                      : isFusion
                        ? "border-indigo-ink ring-1 ring-indigo-ink/30"
                        : "border-line hover:border-ink/30 hover:shadow-xs"
                  }`}
                >
                  <div className="relative aspect-[4/3] overflow-hidden bg-paper-2">
                    <img
                      src={handrawImageSrc(style.image)}
                      alt={`${style.id} ${style.enName}`}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                    />
                    <div className="absolute top-2 left-2 flex items-center gap-1">
                      <span className="mono rounded-md bg-ink/82 px-1.5 py-0.5 text-[10.5px] font-semibold text-paper backdrop-blur-xs">
                        {style.id}
                      </span>
                      {isPrimary && (
                        <span className="rounded-md bg-cinnabar px-1.5 py-0.5 text-[10px] font-medium text-paper">
                          主画风
                        </span>
                      )}
                      {isFusion && (
                        <span className="rounded-md bg-indigo-ink px-1.5 py-0.5 text-[10px] font-medium text-paper">
                          融合风
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onToggleFavorite("style", style.id)}
                      title={isFav ? "取消收藏" : "收藏画风"}
                      className={`absolute top-2 right-2 grid h-7 w-7 place-items-center rounded-full backdrop-blur-xs transition ${
                        isFav
                          ? "bg-cinnabar text-paper"
                          : "bg-paper/85 text-ink-2 hover:bg-paper hover:text-cinnabar"
                      }`}
                    >
                      <Star className={`h-3.5 w-3.5 ${isFav ? "fill-current" : ""}`} />
                    </button>
                  </div>

                  <div className="flex flex-1 flex-col p-3">
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="line-clamp-1 text-[13px] font-semibold text-ink" title={style.enName}>
                        {style.enName}
                      </h4>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-ink-3" title={style.reference}>
                      参考：{style.reference || style.category}
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed text-ink-2">
                      {style.featuresZh}
                    </p>

                    <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-2.5">
                      <button
                        type="button"
                        onClick={() => onGoStudio({ styleId: style.id })}
                        className="rounded-lg bg-ink px-2.5 py-1 text-[11.5px] font-medium text-paper transition hover:bg-ink/88"
                      >
                        选为主画风
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onPatchConfig({
                            style2Id: isFusion ? "" : style.id,
                          })
                        }
                        className={`rounded-lg border px-2 py-1 text-[11px] transition ${
                          isFusion
                            ? "border-indigo-ink/40 bg-indigo-ink/10 text-indigo-ink"
                            : "border-line text-ink-2 hover:bg-paper-2"
                        }`}
                      >
                        {isFusion ? "取消融合" : "+融合"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSimilarTargetId(style.id)}
                        className="rounded-lg border border-line px-2 py-1 text-[11px] text-ink-2 hover:bg-paper-2"
                      >
                        找相似
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          toggleCompare(style.id);
                          setCompareOpen(true);
                        }}
                        className={`ml-auto rounded-lg border px-2 py-1 text-[11px] transition ${
                          inCompare
                            ? "border-indigo-ink/40 bg-indigo-ink/12 text-indigo-ink"
                            : "border-line text-ink-3 hover:text-ink"
                        }`}
                      >
                        {inCompare ? "已对比" : "对比"}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* === 2. 图型目录（170 套） === */}
      {section === "layouts" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {["ALL", ...handrawLayoutCategories()].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSubCategory(cat)}
                className={`rounded-full px-2.5 py-1 text-[11.5px] transition ${
                  subCategory === cat
                    ? "bg-cinnabar text-paper font-medium"
                    : "border border-line bg-paper text-ink-2 hover:bg-paper-2"
                }`}
              >
                {cat === "ALL" ? "全部分类" : cat}
              </button>
            ))}
            <button
              type="button"
              onClick={() => onPatchConfig({ layoutId: FREE_LAYOUT_ID })}
              className={`ml-auto rounded-full border px-3 py-1 text-[11.5px] ${
                config.layoutId === FREE_LAYOUT_ID || !config.layoutId
                  ? "border-cinnabar/45 bg-cinnabar/10 text-cinnabar font-medium"
                  : "border-line bg-paper text-ink-2"
              }`}
            >
              切回自由单幅插画
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {filteredLayouts.map((layout) => {
              const selected = config.layoutId === layout.id;
              const isFav = favorites.layout.includes(layout.id);
              return (
                <article
                  key={layout.id}
                  className={`flex flex-col overflow-hidden rounded-2xl border bg-paper transition ${
                    selected ? "border-cinnabar ring-1 ring-cinnabar/35" : "border-line hover:border-ink/30"
                  }`}
                >
                  <div className="relative aspect-[4/3] overflow-hidden bg-paper-2">
                    <img
                      src={handrawImageSrc(layout.image)}
                      alt={`${layout.id} ${layout.zhName}`}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                    <span className="mono absolute top-2 left-2 rounded-md bg-ink/80 px-1.5 py-0.5 text-[10.5px] font-semibold text-paper">
                      {layout.id}
                    </span>
                    <button
                      type="button"
                      onClick={() => onToggleFavorite("layout", layout.id)}
                      className={`absolute top-2 right-2 grid h-7 w-7 place-items-center rounded-full ${
                        isFav ? "bg-cinnabar text-paper" : "bg-paper/85 text-ink-2"
                      }`}
                    >
                      <Star className={`h-3.5 w-3.5 ${isFav ? "fill-current" : ""}`} />
                    </button>
                  </div>
                  <div className="flex flex-1 flex-col p-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="truncate text-[13px] font-semibold text-ink">{layout.zhName}</h4>
                      <span className="shrink-0 rounded bg-paper-3 px-1.5 py-0.5 text-[10px] text-ink-3">
                        {layout.category}
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-3 text-[11.5px] leading-relaxed text-ink-2">
                      {layout.promptZh}
                    </p>
                    <button
                      type="button"
                      onClick={() => onGoStudio({ layoutId: layout.id })}
                      className="mt-auto w-full rounded-lg bg-ink px-3 py-1.5 text-[11.5px] font-medium text-paper transition hover:bg-ink/90 mt-2.5"
                    >
                      {selected ? "当前已选 · 去创作台" : "套用此图型版式"}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* === 3. 主题色目录（36 套，支持最多 3 色混搭） === */}
      {section === "colors" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {["ALL", ...handrawColorCategories()].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSubCategory(cat)}
                className={`rounded-full px-2.5 py-1 text-[11.5px] transition ${
                  subCategory === cat
                    ? "bg-cinnabar text-paper font-medium"
                    : "border border-line bg-paper text-ink-2 hover:bg-paper-2"
                }`}
              >
                {cat === "ALL" ? "全部色系" : cat}
              </button>
            ))}
            <span className="ml-auto text-[11.5px] text-ink-3">
              支持多选混搭（最多 3 色）：已选 {config.colorIds.length ? config.colorIds.join(" + ") : "自然配色"}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {filteredColors.map((color) => {
              const selected = config.colorIds.includes(color.id);
              const isFav = favorites.color.includes(color.id);
              return (
                <article
                  key={color.id}
                  onClick={() => toggleColorInRecipe(color.id)}
                  className={`cursor-pointer overflow-hidden rounded-2xl border bg-paper transition ${
                    selected ? "border-cinnabar ring-2 ring-cinnabar/35" : "border-line hover:border-ink/30"
                  }`}
                >
                  <div className="relative aspect-[4/3] bg-paper-2">
                    <img
                      src={handrawImageSrc(color.image)}
                      alt={color.zhName}
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                    <span className="mono absolute top-1.5 left-1.5 rounded bg-ink/80 px-1.5 py-0.5 text-[10px] text-paper">
                      {color.id}
                    </span>
                    {selected && (
                      <span className="absolute right-1.5 bottom-1.5 grid h-5 w-5 place-items-center rounded-full bg-cinnabar text-paper">
                        <Check className="h-3 w-3" />
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleFavorite("color", color.id);
                      }}
                      className={`absolute top-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-full ${
                        isFav ? "bg-cinnabar text-paper" : "bg-paper/85 text-ink-2"
                      }`}
                    >
                      <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                    </button>
                  </div>
                  <div className="p-2.5">
                    <div className="text-[12.5px] font-semibold text-ink">{color.zhName}</div>
                    <div className="truncate text-[10.5px] text-ink-3">{color.enName}</div>
                    {color.tagline && (
                      <p className="mt-1 line-clamp-2 text-[11px] text-ink-2">{color.tagline}</p>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* === 4. 影调目录（16 套 T-01..T-16） === */}
      {section === "tones" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {["ALL", ...handrawToneCategories()].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSubCategory(cat)}
                className={`rounded-full px-2.5 py-1 text-[11.5px] transition ${
                  subCategory === cat
                    ? "bg-cinnabar text-paper font-medium"
                    : "border border-line bg-paper text-ink-2 hover:bg-paper-2"
                }`}
              >
                {cat === "ALL" ? "全部影调" : cat}
              </button>
            ))}
            {config.toneId && (
              <button
                type="button"
                onClick={() => onPatchConfig({ toneId: "" })}
                className="ml-auto rounded-full border border-line px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-paper-2"
              >
                清除影调限制
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {filteredTones.map((tone) => {
              const swatch = TONE_SWATCH_STYLES[tone.id] ?? {
                gradient: "linear-gradient(135deg,#ece8df,#6e6961)",
                badgeBg: "#2e2a25",
                badgeFg: "#f5f2eb",
              };
              const selected = config.toneId === tone.id;
              return (
                <article
                  key={tone.id}
                  onClick={() => onPatchConfig({ toneId: selected ? "" : tone.id })}
                  className={`cursor-pointer overflow-hidden rounded-2xl border bg-paper transition ${
                    selected ? "border-cinnabar ring-2 ring-cinnabar/35" : "border-line hover:border-ink/30"
                  }`}
                >
                  <div
                    className="relative flex h-24 items-end justify-between p-3"
                    style={{ background: swatch.gradient }}
                  >
                    <span
                      className="mono rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold"
                      style={{ background: swatch.badgeBg, color: swatch.badgeFg }}
                    >
                      {tone.id}
                    </span>
                    {selected && (
                      <span className="rounded-md bg-cinnabar px-2 py-0.5 text-[10.5px] font-medium text-paper">
                        当前启用
                      </span>
                    )}
                  </div>
                  <div className="p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-semibold text-ink">{tone.zhName}</span>
                      <span className="text-[11px] text-ink-3">{tone.enName}</span>
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-ink-2">{tone.descZh}</p>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* === 5. 我的自定义画风 (MY-S-*) 与图型 (MY-L-*) + 实时纯净度守卫 === */}
      {section === "custom" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-line bg-paper p-4">
            <h3 className="text-[14px] font-semibold text-ink">新建自定义画风（MY-S-*）</h3>
            <p className="mt-1 text-[12px] text-ink-3">
              只描述线条、笔触、纸张材质与色彩语言，内置「纯净度守卫」实时拦截混入的人物、穿搭或场景词。
            </p>
            <div className="mt-3 space-y-2.5">
              <input
                value={customStyleName}
                onChange={(e) => setCustomStyleName(e.target.value)}
                placeholder="画风名称（如：炭笔旧报单色插画）"
                className="w-full rounded-xl border border-line bg-paper-2/50 px-3 py-2 text-[13px] outline-none focus:border-cinnabar/50"
              />
              <input
                value={customStyleRef}
                onChange={(e) => setCustomStyleRef(e.target.value)}
                placeholder="参考来源或笔记（可选）"
                className="w-full rounded-xl border border-line bg-paper-2/50 px-3 py-2 text-[13px] outline-none focus:border-cinnabar/50"
              />
              <textarea
                rows={4}
                value={customStyleTraits}
                onChange={(e) => setCustomStyleTraits(e.target.value)}
                placeholder="核心视觉语言（如：粗颗粒炭笔排线、微黄旧新闻纸底纹、边缘轻微飞白、低饱和暖灰搭配少量朱红点缀）"
                className="w-full rounded-xl border border-line bg-paper-2/50 px-3 py-2 text-[13px] outline-none focus:border-cinnabar/50"
              />
              {/* 实时纯净度守卫提示 */}
              {customStyleTraits.trim() && (
                <div
                  className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[12px] ${
                    purityViolations.length === 0
                      ? "border-jade/35 bg-jade/8 text-jade"
                      : "border-amber-600/35 bg-amber-500/10 text-amber-900"
                  }`}
                >
                  {purityViolations.length === 0 ? (
                    <>
                      <Check className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>画风纯净度通过：未检测到具体主体/穿搭/场景泄漏，可跨任意主题安全复用。</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        检测到具体内容词：<strong>{purityViolations.join("、")}</strong>。建议改写为纯线条/材质/笔触描述，避免出图时串台。
                      </span>
                    </>
                  )}
                </div>
              )}
              <button
                type="button"
                disabled={!customStyleName.trim() || !customStyleTraits.trim()}
                onClick={() => {
                  onUpsertCustomStyle({
                    name: customStyleName,
                    category: "我的自定义",
                    reference: customStyleRef || "个人画风库",
                    traitsZh: customStyleTraits,
                    traitsEn: "",
                  });
                  setCustomStyleName("");
                  setCustomStyleRef("");
                  setCustomStyleTraits("");
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-2 text-[12.5px] font-medium text-paper disabled:opacity-45"
              >
                <Plus className="h-3.5 w-3.5" />
                保存到我的画风库
              </button>
            </div>

            {customResources.styles.length > 0 && (
              <div className="mt-4 space-y-2 border-t border-line pt-3">
                {customResources.styles.map((cs) => (
                  <div
                    key={cs.id}
                    className="flex items-start justify-between gap-2 rounded-xl border border-line bg-paper-2/50 p-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="mono rounded bg-cinnabar/12 px-1.5 py-0.5 text-[10.5px] font-semibold text-cinnabar">
                          {cs.id}
                        </span>
                        <span className="text-[13px] font-medium text-ink">{cs.name}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11.5px] text-ink-2">{cs.traitsZh}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onGoStudio({ styleId: cs.id })}
                        className="rounded-lg bg-ink px-2.5 py-1 text-[11px] text-paper"
                      >
                        使用
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteCustomStyle(cs.id)}
                        className="rounded-lg border border-line p-1 text-ink-3 hover:text-cinnabar"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-line bg-paper p-4">
            <h3 className="text-[14px] font-semibold text-ink">新建自定义图型（MY-L-*）</h3>
            <p className="mt-1 text-[12px] text-ink-3">
              沉淀自己的专属版式模板（例如播客封面、书签卡片、小说人物卡），随时在配方和系列图中调用。
            </p>
            <div className="mt-3 space-y-2.5">
              <input
                value={customLayoutName}
                onChange={(e) => setCustomLayoutName(e.target.value)}
                placeholder="图型名称（如：左图右竖排金句书签）"
                className="w-full rounded-xl border border-line bg-paper-2/50 px-3 py-2 text-[13px] outline-none focus:border-cinnabar/50"
              />
              <textarea
                rows={5}
                value={customLayoutPrompt}
                onChange={(e) => setCustomLayoutPrompt(e.target.value)}
                placeholder="详细排版规约（如：画面左侧三分之二为单幅手绘主插画，右侧三分之一留出浅米色纸面竖排短金句，右下角留印章位）"
                className="w-full rounded-xl border border-line bg-paper-2/50 px-3 py-2 text-[13px] outline-none focus:border-cinnabar/50"
              />
              <button
                type="button"
                disabled={!customLayoutName.trim() || !customLayoutPrompt.trim()}
                onClick={() => {
                  onUpsertCustomLayout({
                    name: customLayoutName,
                    category: "我的图型",
                    promptZh: customLayoutPrompt,
                    promptEn: "",
                  });
                  setCustomLayoutName("");
                  setCustomLayoutPrompt("");
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-2 text-[12.5px] font-medium text-paper disabled:opacity-45"
              >
                <Plus className="h-3.5 w-3.5" />
                保存到我的图型库
              </button>
            </div>

            {customResources.layouts.length > 0 && (
              <div className="mt-4 space-y-2 border-t border-line pt-3">
                {customResources.layouts.map((cl) => (
                  <div
                    key={cl.id}
                    className="flex items-start justify-between gap-2 rounded-xl border border-line bg-paper-2/50 p-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="mono rounded bg-indigo-ink/12 px-1.5 py-0.5 text-[10.5px] font-semibold text-indigo-ink">
                          {cl.id}
                        </span>
                        <span className="text-[13px] font-medium text-ink">{cl.name}</span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11.5px] text-ink-2">{cl.promptZh}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onGoStudio({ layoutId: cl.id })}
                        className="rounded-lg bg-ink px-2.5 py-1 text-[11px] text-paper"
                      >
                        使用
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteCustomLayout(cl.id)}
                        className="rounded-lg border border-line p-1 text-ink-3 hover:text-cinnabar"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 找相似画风抽屉弹窗 */}
      {similarTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-end bg-ink/30 backdrop-blur-xs"
          onClick={() => setSimilarTargetId(null)}
        >
          <div
            className="flex h-full w-[480px] max-w-[94vw] flex-col border-l border-line bg-paper shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-line px-5 py-4">
              <div>
                <div className="text-[15px] font-semibold text-ink">
                  与 {similarTarget.id} 相似的画风
                </div>
                <div className="text-[12px] text-ink-3">{similarTarget.enName}</div>
              </div>
              <button
                type="button"
                onClick={() => setSimilarTargetId(null)}
                className="rounded-lg p-1.5 text-ink-3 hover:bg-paper-2 hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
              {similarMatches.map(({ style, score, reason }) => (
                <div
                  key={style.id}
                  className="flex items-center gap-3 rounded-xl border border-line bg-paper-2/55 p-2.5"
                >
                  <img
                    src={handrawImageSrc(style.image)}
                    alt={style.id}
                    loading="lazy"
                    className="h-16 w-20 shrink-0 rounded-lg border border-line object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="mono text-[11px] font-semibold text-ink">{style.id}</span>
                      <span className="rounded bg-jade/12 px-1.5 py-0.5 text-[10px] text-jade">
                        {Math.round(score * 100)}% 接近
                      </span>
                    </div>
                    <div className="truncate text-[12.5px] font-medium text-ink">{style.enName}</div>
                    <div className="text-[11px] text-ink-3">{reason}</div>
                  </div>
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setSimilarTargetId(null);
                        onGoStudio({ styleId: style.id });
                      }}
                      className="rounded-lg bg-ink px-2.5 py-1 text-[11px] text-paper"
                    >
                      替换主风
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onPatchConfig({ style2Id: style.id });
                        setSimilarTargetId(null);
                      }}
                      className="rounded-lg border border-line px-2.5 py-1 text-[11px] text-ink-2 hover:bg-paper-3"
                    >
                      设为融合
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
