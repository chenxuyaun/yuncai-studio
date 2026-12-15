import { useMemo, useRef, useState } from "react";
import {
  BookmarkPlus,
  Check,
  Clapperboard,
  Copy,
  Download,
  ImagePlus,
  LoaderCircle,
  MessageSquarePlus,
  PenTool,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import {
  FREE_LAYOUT_ID,
  HANDRAW_COLORS,
  HANDRAW_LAYOUTS,
  HANDRAW_STYLES,
  HANDRAW_TONES,
  getColorResource,
  getToneResource,
  handrawImageSrc,
} from "../../saios/pages/toolkit/handraw/handraw-resources";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  createPublishQueueItem,
  enqueuePublishItems,
  generateSmartSchedule,
  readQueueSettings,
  sliceUnicodeSafe,
} from "../browser/publish-queue";
import { expandThemeWithAi, generateHandrawImage, uploadLocalImageForHandraw } from "./handraw-api";
import {
  HANDRAW_MODES,
  HANDRAW_MOODS,
  HANDRAW_RATIOS,
  HANDRAW_WHITESPACE_OPTIONS,
  TONE_SWATCH_STYLES,
  buildHandrawPrompt,
  buildStoryStyleSummary,
  resolveAnyLayout,
  resolveAnyStyle,
} from "./handraw-engine";
import { exportRecipesJson } from "./handraw-store";
import type {
  HandrawCustomResources,
  HandrawRecipe,
  HandrawRecipeConfig,
  HandrawWork,
} from "./handraw-types";

interface Props {
  theme: string;
  onChangeTheme: (v: string) => void;
  config: HandrawRecipeConfig;
  onPatchConfig: (patch: Partial<HandrawRecipeConfig>) => void;
  onApplyRecipe: (recipe: HandrawRecipe) => void;
  recipes: HandrawRecipe[];
  onSaveRecipe: (name: string, description?: string) => void;
  onDeleteRecipe: (id: string) => void;
  onImportRecipes: (jsonText: string) => { added: number };
  customResources: HandrawCustomResources;
  works: HandrawWork[];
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
  onOpenAtlas: () => void;
  onOpenAnnotate: (workId: string) => void;
  onUsePromptInChat?: (prompt: string) => void;
  onApplyStoryStyle?: (styleText: string, label: string) => void;
  onSendToBrowser?: (payload: {
    title?: string;
    body?: string;
    files?: string[];
    targetUrl?: string;
    goal?: string;
    sourceLabel?: string;
    openTab?: "agent" | "queue" | "elements";
  }) => void;
  onQueueUpdated?: (openBrowserQueue?: boolean) => void;
}

export function HandrawStudioTab({
  theme,
  onChangeTheme,
  config,
  onPatchConfig,
  onApplyRecipe,
  recipes,
  onSaveRecipe,
  onDeleteRecipe,
  onImportRecipes,
  customResources,
  works,
  onRecordWork,
  onOpenAtlas,
  onOpenAnnotate,
  onUsePromptInChat,
  onApplyStoryStyle,
  onSendToBrowser,
  onQueueUpdated,
}: Props) {
  const [promptLangTab, setPromptLangTab] = useState<"zh" | "en">("zh");
  const [customPromptOverride, setCustomPromptOverride] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [expanding, setExpanding] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [genStatus, setGenStatus] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [refImagePath, setRefImagePath] = useState<string | null>(null);
  const [refPreviewUrl, setRefPreviewUrl] = useState<string | null>(null);
  const [uploadingRef, setUploadingRef] = useState(false);

  const [latestWork, setLatestWork] = useState<HandrawWork | null>(null);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [newRecipeName, setNewRecipeName] = useState("");
  const [newRecipeDesc, setNewRecipeDesc] = useState("");
  const [importFeedback, setImportFeedback] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

  const refInputRef = useRef<HTMLInputElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  const built = useMemo(
    () =>
      buildHandrawPrompt(
        { theme, config, hasUploadedRef: Boolean(refImagePath) },
        customResources,
      ),
    [theme, config, refImagePath, customResources],
  );

  const displayedPrompt =
    customPromptOverride !== null
      ? customPromptOverride
      : promptLangTab === "zh"
        ? built.zh
        : built.en;

  const activeStyle = resolveAnyStyle(config.styleId, customResources);
  const activeStyle2 = config.style2Id ? resolveAnyStyle(config.style2Id, customResources) : undefined;
  const activeLayout =
    config.layoutId && config.layoutId !== FREE_LAYOUT_ID
      ? resolveAnyLayout(config.layoutId, customResources)
      : undefined;
  const activeColors = config.colorIds
    .map((id) => getColorResource(id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));
  const activeTone = config.toneId ? getToneResource(config.toneId) : undefined;

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(displayedPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setErrorMsg("复制失败，请手动选中文本框内容复制");
    }
  };

  const handleExpandTheme = async () => {
    if (!theme.trim() || expanding) return;
    setExpanding(true);
    setErrorMsg("");
    try {
      const expanded = await expandThemeWithAi(theme, built.labels.join(" · "));
      onChangeTheme(expanded);
      setCustomPromptOverride(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setExpanding(false);
    }
  };

  const handleUploadRef = async (file: File | undefined) => {
    if (!file) return;
    setUploadingRef(true);
    setErrorMsg("");
    try {
      const uploaded = await uploadLocalImageForHandraw(file);
      setRefImagePath(uploaded.filePath);
      setRefPreviewUrl(uploaded.previewUrl);
      onPatchConfig({ useReferenceIsolation: true });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setUploadingRef(false);
    }
  };

  const handleGenerate = async () => {
    if (generating) return;
    if (!theme.trim() && !customPromptOverride?.trim()) {
      setErrorMsg("请先填写画面主题");
      return;
    }
    setGenerating(true);
    setErrorMsg("");
    setGenStatus("正在提交云章生图任务…");
    try {
      const finalPrompt = (customPromptOverride ?? built.forGeneration).trim();
      const asset = await generateHandrawImage({
        prompt: finalPrompt,
        ratio: config.ratio,
        sourceImage: refImagePath,
        onStatus: setGenStatus,
      });
      const created = onRecordWork({
        title: theme.trim().slice(0, 24) || activeStyle?.enName || "手绘作品",
        theme: theme.trim() || "自定义提示词",
        sourceTab: "studio",
        recipe: config,
        tags: built.tags,
        jobId: asset.jobId,
        imagePath: asset.imagePath,
        prompt: finalPrompt,
      });
      setLatestWork(created);
      setGenStatus("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setGenStatus("");
    } finally {
      setGenerating(false);
    }
  };

  const handleExportRecipes = () => {
    const userOnly = recipes.filter((r) => !r.official);
    const json = exportRecipesJson(userOnly.length ? userOnly : recipes.slice(0, 5));
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `yuncai-handraw-recipes-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportRecipesFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const res = onImportRecipes(text);
      setImportFeedback(`已导入 ${res.added} 套配方`);
      setTimeout(() => setImportFeedback(""), 2600);
    } catch {
      setErrorMsg("导入配方 JSON 格式无效");
    }
  };

  const handleApplyToStory = () => {
    const summary = buildStoryStyleSummary(config, customResources);
    onApplyStoryStyle?.(summary.styleText, summary.label);
  };

  const activeShowcaseWork = latestWork ?? works[0] ?? null;
  const latestVersion = activeShowcaseWork?.versions[activeShowcaseWork.versions.length - 1];

  return (
    <div className="space-y-4">
      {/* 配方快捷条（12 官方开箱 + 用户保存配方） */}
      <section className="rounded-2xl border border-line bg-paper-2/75 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold text-ink">配方库</span>
            <span className="text-[11.5px] text-ink-3">
              一键套用成熟组合，支持保存、导入/导出 JSON
            </span>
            {importFeedback && (
              <span className="rounded-full bg-jade/12 px-2 py-0.5 text-[11px] font-medium text-jade">
                {importFeedback}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setNewRecipeName(activeStyle ? `${activeStyle.id} 常用配方` : "我的配方");
                setSaveDialogOpen((v) => !v);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-cinnabar/35 bg-cinnabar/8 px-2.5 py-1 text-[11.5px] font-medium text-cinnabar hover:bg-cinnabar/15"
            >
              <BookmarkPlus className="h-3.5 w-3.5" />
              保存当前配方
            </button>
            <button
              type="button"
              onClick={handleExportRecipes}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-paper-3"
            >
              <Download className="h-3.5 w-3.5" />
              导出
            </button>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-paper-3"
            >
              <Upload className="h-3.5 w-3.5" />
              导入
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                void handleImportRecipesFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>
        </div>

        {saveDialogOpen && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper p-2.5">
            <input
              value={newRecipeName}
              onChange={(e) => setNewRecipeName(e.target.value)}
              placeholder="配方名称（如：公众号深秋专栏封面）"
              className="min-w-[180px] flex-1 rounded-lg border border-line bg-paper-2/50 px-2.5 py-1.5 text-[12.5px] outline-none"
            />
            <input
              value={newRecipeDesc}
              onChange={(e) => setNewRecipeDesc(e.target.value)}
              placeholder="一句话备注用途（可选）"
              className="min-w-[180px] flex-1 rounded-lg border border-line bg-paper-2/50 px-2.5 py-1.5 text-[12.5px] outline-none"
            />
            <button
              type="button"
              disabled={!newRecipeName.trim()}
              onClick={() => {
                onSaveRecipe(newRecipeName, newRecipeDesc);
                setNewRecipeName("");
                setNewRecipeDesc("");
                setSaveDialogOpen(false);
              }}
              className="rounded-lg bg-ink px-3 py-1.5 text-[12px] font-medium text-paper disabled:opacity-45"
            >
              确认保存
            </button>
          </div>
        )}

        <div className="mt-2.5 flex gap-2 overflow-x-auto pb-1">
          {recipes.map((recipe) => {
            const isCurrent =
              recipe.config.styleId === config.styleId &&
              recipe.config.layoutId === config.layoutId &&
              recipe.config.toneId === config.toneId;
            return (
              <div
                key={recipe.id}
                className={`group flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-1.5 transition ${
                  isCurrent
                    ? "border-cinnabar/55 bg-cinnabar/10 text-ink"
                    : "border-line bg-paper hover:border-ink/30"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    onApplyRecipe(recipe);
                    setCustomPromptOverride(null);
                  }}
                  title={recipe.description}
                  className="text-left"
                >
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                    <span>{recipe.name}</span>
                    {!recipe.official && (
                      <span className="rounded bg-indigo-ink/12 px-1 py-0.5 text-[9.5px] text-indigo-ink">
                        自存
                      </span>
                    )}
                  </div>
                  <div className="mono text-[10px] text-ink-3">
                    {recipe.config.styleId}
                    {recipe.config.style2Id ? `+${recipe.config.style2Id}` : ""} · {recipe.config.ratio}
                  </div>
                </button>
                {!recipe.official && (
                  <button
                    type="button"
                    onClick={() => onDeleteRecipe(recipe.id)}
                    className="ml-1 text-ink-3 opacity-0 transition hover:text-cinnabar group-hover:opacity-100"
                    title="删除自存配方"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 主工作区：左控制 / 右预览与出图 */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* 左栏：主题 + 维度组合 */}
        <div className="space-y-4 rounded-2xl border border-line bg-paper p-4 xl:col-span-6">
          {/* 画面主题 + AI 扩写 */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="text-[13px] font-semibold text-ink">画面主题</label>
              <button
                type="button"
                disabled={expanding || !theme.trim()}
                onClick={handleExpandTheme}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-ink/30 bg-indigo-ink/8 px-2.5 py-1 text-[11.5px] font-medium text-indigo-ink transition hover:bg-indigo-ink/15 disabled:opacity-45"
              >
                {expanding ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {expanding ? "AI 扩写中…" : "AI 扩写具象画面"}
              </button>
            </div>
            <textarea
              rows={3}
              value={theme}
              onChange={(e) => {
                onChangeTheme(e.target.value);
                setCustomPromptOverride(null);
              }}
              placeholder="例如：下雨的深夜书店窗边，一只橘猫趴在摊开的旧笔记本上，桌上放着半杯温茶…"
              className="mt-1.5 w-full rounded-xl border border-line bg-paper-2/45 px-3 py-2.5 text-[13.5px] leading-relaxed text-ink outline-none focus:border-cinnabar/55"
            />
          </div>

          {/* 画风 + 双画风融合 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="flex items-center justify-between">
                <label className="text-[12px] font-medium text-ink-2">主画风（221 内置 + 自定义）</label>
                <button
                  type="button"
                  onClick={onOpenAtlas}
                  className="text-[11px] text-cinnabar hover:underline"
                >
                  画册挑图 →
                </button>
              </div>
              <select
                value={config.styleId}
                onChange={(e) => {
                  onPatchConfig({ styleId: e.target.value });
                  setCustomPromptOverride(null);
                }}
                className="mt-1 w-full rounded-xl border border-line bg-paper-2/50 px-2.5 py-2 text-[12.5px] text-ink outline-none focus:border-cinnabar/50"
              >
                <option value="">不限定画风</option>
                {customResources.styles.length > 0 && (
                  <optgroup label="我的自定义画风">
                    {customResources.styles.map((cs) => (
                      <option key={cs.id} value={cs.id}>
                        {cs.id} · {cs.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="v2.0.0 精选画风（221）">
                  {HANDRAW_STYLES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.id} · {s.enName}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>

            <div>
              <label className="text-[12px] font-medium text-ink-2">第二画风融合（可选）</label>
              <select
                value={config.style2Id}
                onChange={(e) => {
                  onPatchConfig({ style2Id: e.target.value });
                  setCustomPromptOverride(null);
                }}
                className="mt-1 w-full rounded-xl border border-line bg-paper-2/50 px-2.5 py-2 text-[12.5px] text-ink outline-none focus:border-indigo-ink/50"
              >
                <option value="">不融合（纯单画风）</option>
                {customResources.styles.map((cs) => (
                  <option key={cs.id} value={cs.id}>
                    {cs.id} · {cs.name}
                  </option>
                ))}
                {HANDRAW_STYLES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id} · {s.enName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 图型 + 影调 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="text-[12px] font-medium text-ink-2">图型版式（170 套完整 .md 规约）</label>
              <select
                value={config.layoutId || FREE_LAYOUT_ID}
                onChange={(e) => {
                  onPatchConfig({ layoutId: e.target.value });
                  setCustomPromptOverride(null);
                }}
                className="mt-1 w-full rounded-xl border border-line bg-paper-2/50 px-2.5 py-2 text-[12.5px] text-ink outline-none"
              >
                <option value={FREE_LAYOUT_ID}>自由单幅插画（不套固定框格）</option>
                {customResources.layouts.length > 0 && (
                  <optgroup label="我的自定义图型">
                    {customResources.layouts.map((cl) => (
                      <option key={cl.id} value={cl.id}>
                        {cl.id} · {cl.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="内置图型目录（170）">
                  {HANDRAW_LAYOUTS.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.id} · {l.zhName}（{l.category}）
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>

            <div>
              <label className="text-[12px] font-medium text-ink-2">影调控制（16 套明暗与氛围）</label>
              <select
                value={config.toneId}
                onChange={(e) => {
                  onPatchConfig({ toneId: e.target.value });
                  setCustomPromptOverride(null);
                }}
                className="mt-1 w-full rounded-xl border border-line bg-paper-2/50 px-2.5 py-2 text-[12.5px] text-ink outline-none"
              >
                <option value="">自然影调（不额外干预）</option>
                {HANDRAW_TONES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} · {t.zhName}（{t.category}）
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 主题色多选（最多 3 色） */}
          <div>
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-medium text-ink-2">
                主题色混搭（点击多选，最多 3 色）
              </label>
              {config.colorIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => onPatchConfig({ colorIds: [] })}
                  className="text-[11px] text-ink-3 hover:text-cinnabar"
                >
                  恢复由主题决定
                </button>
              )}
            </div>
            <div className="mt-1.5 flex max-h-[84px] flex-wrap gap-1.5 overflow-y-auto pr-1">
              {HANDRAW_COLORS.map((c) => {
                const active = config.colorIds.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      const next = active
                        ? config.colorIds.filter((x) => x !== c.id)
                        : [...config.colorIds.slice(-2), c.id];
                      onPatchConfig({ colorIds: next });
                      setCustomPromptOverride(null);
                    }}
                    className={`rounded-full border px-2.5 py-0.5 text-[11.5px] transition ${
                      active
                        ? "border-cinnabar bg-cinnabar text-paper font-medium"
                        : "border-line bg-paper-2/60 text-ink-2 hover:bg-paper-3"
                    }`}
                  >
                    {c.id} {c.zhName}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 画幅 + 模式 + 情绪 + 留白 */}
          <div className="space-y-3 border-t border-line pt-3">
            <div>
              <label className="text-[12px] font-medium text-ink-2">画面比例</label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {HANDRAW_RATIOS.map((r) => (
                  <button
                    key={r.value}
                    type="button"
                    title={r.hint}
                    onClick={() => {
                      onPatchConfig({ ratio: r.value });
                      setCustomPromptOverride(null);
                    }}
                    className={`mono rounded-lg border px-2.5 py-1 text-[11.5px] transition ${
                      config.ratio === r.value
                        ? "border-ink bg-ink text-paper font-semibold"
                        : "border-line bg-paper-2/50 text-ink-2 hover:bg-paper-3"
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="text-[12px] font-medium text-ink-2">输出模式</label>
                <select
                  value={config.mode}
                  onChange={(e) => {
                    onPatchConfig({ mode: e.target.value as HandrawRecipeConfig["mode"] });
                    setCustomPromptOverride(null);
                  }}
                  className="mt-1 w-full rounded-xl border border-line bg-paper-2/50 px-2.5 py-1.5 text-[12px]"
                >
                  {HANDRAW_MODES.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[12px] font-medium text-ink-2">画面情绪</label>
                <select
                  value={config.mood}
                  onChange={(e) => {
                    onPatchConfig({ mood: e.target.value });
                    setCustomPromptOverride(null);
                  }}
                  className="mt-1 w-full rounded-xl border border-line bg-paper-2/50 px-2.5 py-1.5 text-[12px]"
                >
                  <option value="">自然情绪</option>
                  {HANDRAW_MOODS.filter(Boolean).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[12px] font-medium text-ink-2">留白节奏</label>
                <select
                  value={config.whitespace}
                  onChange={(e) => {
                    onPatchConfig({ whitespace: e.target.value as HandrawRecipeConfig["whitespace"] });
                    setCustomPromptOverride(null);
                  }}
                  className="mt-1 w-full rounded-xl border border-line bg-paper-2/50 px-2.5 py-1.5 text-[12px]"
                >
                  {HANDRAW_WHITESPACE_OPTIONS.map((w) => (
                    <option key={w.value || "default"} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* 垫图 / 照片重绘 / 进阶参数 */}
            <div className="flex flex-wrap items-center gap-3 pt-1 text-[12px]">
              <button
                type="button"
                disabled={uploadingRef}
                onClick={() => refInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-paper-2/65 px-3 py-1.5 text-ink-2 hover:bg-paper-3"
              >
                {uploadingRef ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />}
                {refImagePath ? "更换参考/垫图" : "垫入参考图 / 照片"}
              </button>
              <input
                ref={refInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  void handleUploadRef(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
                <input
                  type="checkbox"
                  checked={config.redraw}
                  onChange={(e) => onPatchConfig({ redraw: e.target.checked })}
                />
                照片重绘模式
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
                <input
                  type="checkbox"
                  checked={config.useReferenceIsolation}
                  onChange={(e) => onPatchConfig({ useReferenceIsolation: e.target.checked })}
                />
                参考图防串台隔离句
              </label>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="ml-auto text-[11.5px] text-ink-3 hover:text-ink"
              >
                {showAdvanced ? "收起进阶约束" : "进阶约束 ▾"}
              </button>
            </div>

            {refPreviewUrl && (
              <div className="flex items-center gap-2.5 rounded-xl border border-line bg-paper-2/50 p-2">
                <img src={refPreviewUrl} alt="参考图" className="h-12 w-12 rounded-lg object-cover" />
                <div className="min-w-0 flex-1 text-[11.5px] text-ink-2">
                  已挂载本地参考图（生图时自动以图生图方式附带）
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setRefImagePath(null);
                    setRefPreviewUrl(null);
                  }}
                  className="rounded-lg p-1 text-ink-3 hover:text-cinnabar"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {showAdvanced && (
              <div className="grid grid-cols-1 gap-2 rounded-xl border border-line bg-paper-2/40 p-3">
                <input
                  value={config.subject}
                  onChange={(e) => onPatchConfig({ subject: e.target.value })}
                  placeholder="主体限制（可选，例如：仅限一名背影角色，不出现现代电子设备）"
                  className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12px] outline-none"
                />
                <input
                  value={config.text}
                  onChange={(e) => onPatchConfig({ text: e.target.value })}
                  placeholder="文案文字要求（可选，例如：标题仅写「秋日来信」四字）"
                  className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12px] outline-none"
                />
                <input
                  value={config.extra}
                  onChange={(e) => onPatchConfig({ extra: e.target.value })}
                  placeholder="额外自由补充指令（可选）"
                  className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12px] outline-none"
                />
              </div>
            )}
          </div>
        </div>

        {/* 右栏：零成本组合预览 + 双语提示词 + 真实生图与跨模块联动 */}
        <div className="flex flex-col gap-4 xl:col-span-6">
          {/* 零成本组合预览卡 */}
          <section className="rounded-2xl border border-line bg-paper p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-ink">零成本配方预览</h3>
              <span className="mono text-[11px] text-ink-3">{built.tags || "未选组合"}</span>
            </div>
            <div className="mt-2.5 grid grid-cols-4 gap-2">
              <div className="overflow-hidden rounded-xl border border-line bg-paper-2">
                <div className="aspect-square">
                  {activeStyle?.image ? (
                    <img src={handrawImageSrc(activeStyle.image)} alt={activeStyle.id} className="h-full w-full object-cover" />
                  ) : (
                    <div className="grid h-full w-full place-items-center text-[11px] text-ink-3">无画风</div>
                  )}
                </div>
                <div className="truncate px-2 py-1 text-[10.5px] font-medium text-ink">
                  {activeStyle ? activeStyle.id : "未选画风"}
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-line bg-paper-2">
                <div className="aspect-square">
                  {activeStyle2?.image ? (
                    <img src={handrawImageSrc(activeStyle2.image)} alt={activeStyle2.id} className="h-full w-full object-cover" />
                  ) : activeLayout?.image ? (
                    <img src={handrawImageSrc(activeLayout.image)} alt={activeLayout.id} className="h-full w-full object-cover" />
                  ) : (
                    <div className="grid h-full w-full place-items-center px-1 text-center text-[10.5px] text-ink-3">
                      {activeLayout ? activeLayout.zhName : "自由单幅"}
                    </div>
                  )}
                </div>
                <div className="truncate px-2 py-1 text-[10.5px] font-medium text-ink">
                  {activeStyle2 ? `融合 ${activeStyle2.id}` : activeLayout ? activeLayout.id : "自由构图"}
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-line bg-paper-2">
                <div className="aspect-square">
                  {activeColors[0]?.image ? (
                    <img
                      src={handrawImageSrc(activeColors[0].image)}
                      alt={activeColors[0].zhName}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="grid h-full w-full place-items-center text-[10.5px] text-ink-3">自然配色</div>
                  )}
                </div>
                <div className="truncate px-2 py-1 text-[10.5px] font-medium text-ink">
                  {activeColors.length ? activeColors.map((c) => c.zhName).join("+") : "由主题决定"}
                </div>
              </div>

              <div className="overflow-hidden rounded-xl border border-line bg-paper-2">
                <div
                  className="aspect-square"
                  style={{
                    background: activeTone
                      ? TONE_SWATCH_STYLES[activeTone.id]?.gradient
                      : "linear-gradient(135deg,#f4f0e7,#dcd4c5)",
                  }}
                />
                <div className="truncate px-2 py-1 text-[10.5px] font-medium text-ink">
                  {activeTone ? `${activeTone.id} ${activeTone.zhName}` : "自然影调"}
                </div>
              </div>
            </div>
          </section>

          {/* 双语提示词编译器 */}
          <section className="rounded-2xl border border-line bg-paper p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setPromptLangTab("zh");
                    setCustomPromptOverride(null);
                  }}
                  className={`rounded-lg px-2.5 py-1 text-[12px] font-medium ${
                    promptLangTab === "zh" ? "bg-ink text-paper" : "bg-paper-2 text-ink-2"
                  }`}
                >
                  中文提示词
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPromptLangTab("en");
                    setCustomPromptOverride(null);
                  }}
                  className={`rounded-lg px-2.5 py-1 text-[12px] font-medium ${
                    promptLangTab === "en" ? "bg-ink text-paper" : "bg-paper-2 text-ink-2"
                  }`}
                >
                  English Prompt
                </button>
                {customPromptOverride !== null && (
                  <button
                    type="button"
                    onClick={() => setCustomPromptOverride(null)}
                    className="inline-flex items-center gap-1 rounded-lg border border-line px-2 py-1 text-[11px] text-ink-3 hover:text-ink"
                  >
                    <RotateCcw className="h-3 w-3" />
                    恢复自动编译
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={handleCopyPrompt}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper-2 px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-paper-3"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-jade" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "已复制" : "复制提示词"}
              </button>
            </div>

            <textarea
              rows={5}
              value={displayedPrompt}
              onChange={(e) => setCustomPromptOverride(e.target.value)}
              className="mt-2 w-full rounded-xl border border-line bg-paper-2/40 p-2.5 font-mono text-[12px] leading-relaxed text-ink outline-none focus:border-cinnabar/50"
            />

            {built.warnings.length > 0 && (
              <div className="mt-2 rounded-lg border border-amber-600/35 bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] text-amber-900">
                {built.warnings.join(" ")}
              </div>
            )}
            {errorMsg && (
              <div className="mt-2 rounded-lg border border-cinnabar/40 bg-cinnabar/10 px-2.5 py-1.5 text-[12px] text-cinnabar">
                {errorMsg}
              </div>
            )}

            {/* 主行动按钮组 */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={generating}
                onClick={handleGenerate}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cinnabar px-4 py-2.5 text-[13px] font-semibold text-paper shadow-xs transition hover:bg-cinnabar/90 disabled:opacity-55"
              >
                {generating ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
                {generating ? genStatus || "正在出图…" : "一键生成手绘图"}
              </button>

              {onUsePromptInChat && (
                <button
                  type="button"
                  onClick={() => onUsePromptInChat(displayedPrompt)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-paper-2 px-3 py-2 text-[12.5px] font-medium text-ink transition hover:bg-paper-3"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  填入「对话」
                </button>
              )}

              {onApplyStoryStyle && (
                <button
                  type="button"
                  onClick={handleApplyToStory}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-ink/35 bg-indigo-ink/8 px-3 py-2 text-[12.5px] font-medium text-indigo-ink transition hover:bg-indigo-ink/15"
                >
                  <Clapperboard className="h-3.5 w-3.5" />
                  设为「剧集」视觉风格
                </button>
              )}
            </div>
          </section>

          {/* 实测成图展示与最近作品条 */}
          {(latestVersion || works.length > 0) && (
            <section className="rounded-2xl border border-line bg-paper p-4">
              {activeShowcaseWork && latestVersion && (
                <div className="mb-3 overflow-hidden rounded-xl border border-line bg-paper-2">
                  <img
                    src={saiosAssetUrl(latestVersion.imagePath)}
                    alt={activeShowcaseWork.title}
                    className="max-h-[320px] w-full object-contain bg-paper-2"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-paper px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-medium text-ink">{activeShowcaseWork.title}</div>
                      <div className="mono text-[10.5px] text-ink-3">{activeShowcaseWork.tags}</div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {onSendToBrowser && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const qSettings = readQueueSettings();
                              const [slot] = generateSmartSchedule(1, {
                                dailyCap: qSettings.dailyCap,
                                staggerOffHour: qSettings.staggerOffHour,
                              });
                              enqueuePublishItems([
                                createPublishQueueItem({
                                  title: sliceUnicodeSafe(activeShowcaseWork.title, 20),
                                  body: activeShowcaseWork.theme,
                                  files: [latestVersion.imagePath],
                                  platform: "xiaohongshu",
                                  mode: qSettings.defaultMode,
                                  scheduledAt: slot,
                                  sourceLabel: "手绘画册",
                                }),
                              ]);
                              onQueueUpdated?.(true);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-ink/35 bg-indigo-ink/8 px-3 py-1.5 text-[11.5px] font-medium text-indigo-ink hover:bg-indigo-ink/15"
                            title="加入内置浏览器发版排期队列（默认存草稿箱 / 错峰定时）"
                          >
                            加入排期队列
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onSendToBrowser({
                                title: activeShowcaseWork.title,
                                body: activeShowcaseWork.theme,
                                files: [latestVersion.imagePath],
                                targetUrl: "https://creator.xiaohongshu.com/publish/publish",
                                goal: `若当前在上传视频先点击上传图文，再上传手绘作品「${activeShowcaseWork.title}」并填入标题与正文，最后点击发布按钮（发布前会弹出人工确认卡）`,
                                sourceLabel: "手绘画册",
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-jade/40 bg-jade/10 px-3 py-1.5 text-[11.5px] font-medium text-jade hover:bg-jade/15"
                          >
                            发往内置浏览器
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenAnnotate(activeShowcaseWork.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-1.5 text-[11.5px] font-medium text-paper hover:bg-ink/90"
                      >
                        <PenTool className="h-3.5 w-3.5" />
                        批注局部改图
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {works.length > 0 && (
                <div>
                  <div className="mb-2 flex items-center justify-between text-[12px] text-ink-3">
                    <span>最近画册成图（点击直接进入批注与版本时间线）</span>
                    <span>{works.length} 件</span>
                  </div>
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {works.slice(0, 10).map((w) => {
                      const ver = w.versions[w.versions.length - 1];
                      return (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => onOpenAnnotate(w.id)}
                          className="group relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-line bg-paper-2 transition hover:border-cinnabar"
                          title={`${w.title} (v${ver.version})`}
                        >
                          <img
                            src={saiosAssetUrl(ver.imagePath)}
                            alt={w.title}
                            className="h-full w-full object-cover"
                          />
                          <span className="mono absolute right-1 bottom-1 rounded bg-ink/80 px-1 text-[9px] text-paper">
                            v{ver.version}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
