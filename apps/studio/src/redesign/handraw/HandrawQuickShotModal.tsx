import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Clapperboard,
  Copy,
  LoaderCircle,
  MessageSquarePlus,
  PenTool,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { getStyleResource, handrawImageSrc } from "../../saios/pages/toolkit/handraw/handraw-resources";
import { generateHandrawImage } from "./handraw-api";
import { buildHandrawPrompt, buildStoryStyleSummary } from "./handraw-engine";
import {
  createHandrawWork,
  listAllRecipes,
  readCustomResources,
} from "./handraw-store";
import type { HandrawWork } from "./handraw-types";

interface Props {
  open: boolean;
  initialTheme?: string;
  onClose: () => void;
  onWorkCreated?: (work: HandrawWork) => void;
  onOpenInAnnotate?: (workId: string) => void;
  onUsePromptInChat?: (prompt: string) => void;
  onApplyStoryStyle?: (styleText: string, label: string) => void;
}

export function HandrawQuickShotModal({
  open,
  initialTheme = "",
  onClose,
  onWorkCreated,
  onOpenInAnnotate,
  onUsePromptInChat,
  onApplyStoryStyle,
}: Props) {
  const recipes = useMemo(() => (open ? listAllRecipes() : []), [open]);
  const customResources = useMemo(() => (open ? readCustomResources() : { styles: [], layouts: [] }), [open]);

  const [recipeIdx, setRecipeIdx] = useState(0);
  const [theme, setTheme] = useState(initialTheme);
  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [result, setResult] = useState<{ workId: string; assetUrl: string; prompt: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      if (initialTheme) setTheme(initialTheme);
      setErrorMsg("");
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  }, [open, initialTheme]);

  if (!open) return null;

  const activeRecipe = recipes[recipeIdx % Math.max(1, recipes.length)];
  const styleMeta = activeRecipe ? getStyleResource(activeRecipe.config.styleId) : undefined;

  const handleGenerate = async () => {
    if (!activeRecipe || !theme.trim() || running) return;
    setRunning(true);
    setErrorMsg("");
    setStatusText("⚡ 快门已触发，正在生成手绘图…");
    try {
      const built = buildHandrawPrompt(
        { theme: theme.trim(), config: activeRecipe.config },
        customResources,
      );
      const asset = await generateHandrawImage({
        prompt: built.forGeneration,
        ratio: activeRecipe.config.ratio,
        onStatus: setStatusText,
      });
      const { work } = createHandrawWork({
        title: `快门 · ${theme.trim().slice(0, 18)}`,
        theme: theme.trim(),
        sourceTab: "quickshot",
        recipe: activeRecipe.config,
        tags: built.tags,
        jobId: asset.jobId,
        imagePath: asset.imagePath,
        prompt: built.forGeneration,
      });
      onWorkCreated?.(work);
      setResult({ workId: work.id, assetUrl: asset.assetUrl, prompt: built.forGeneration });
      setStatusText("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setStatusText("");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-ink/35 pt-[11vh] backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="rise w-[640px] max-w-[94vw] overflow-hidden rounded-2xl border border-line bg-paper shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between border-b border-line bg-paper-2/85 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-cinnabar text-paper">
              <Zap className="h-4 w-4" />
            </span>
            <div>
              <div className="text-[14px] font-semibold text-ink">手绘快门 · Quick Shot</div>
              <div className="text-[11px] text-ink-3">
                输入主题 → <kbd className="mono rounded border border-line bg-paper px-1">Tab</kbd> 切换配方 →{" "}
                <kbd className="mono rounded border border-line bg-paper px-1">Enter</kbd> 立即出图
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-ink-3 hover:bg-paper-3 hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 输入 + 配方胶囊 */}
        <div className="space-y-3 p-4">
          <div className="flex items-center gap-2 rounded-xl border border-line bg-paper-2/55 px-3 py-2.5 focus-within:border-cinnabar/60">
            <input
              ref={inputRef}
              value={theme}
              onChange={(e) => setTheme(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Tab") {
                  e.preventDefault();
                  setRecipeIdx((i) => (i + 1) % Math.max(1, recipes.length));
                } else if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleGenerate();
                } else if (e.key === "Escape") {
                  onClose();
                }
              }}
              placeholder="一句灵感直接出图，例如：深秋银杏树下喝热茶的猫…"
              className="flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-3"
            />
            <button
              type="button"
              disabled={running || !theme.trim()}
              onClick={() => void handleGenerate()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-cinnabar px-3.5 py-2 text-[12.5px] font-semibold text-paper transition hover:bg-cinnabar/90 disabled:opacity-50"
            >
              {running ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
              {running ? "生成中…" : "出图"}
            </button>
          </div>

          {activeRecipe && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-paper-2/40 p-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                {styleMeta && (
                  <img
                    src={handrawImageSrc(styleMeta.image)}
                    alt={styleMeta.id}
                    className="h-11 w-14 shrink-0 rounded-lg border border-line object-cover"
                  />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
                    <span>{activeRecipe.name}</span>
                    <span className="mono rounded bg-paper-3 px-1.5 py-0.5 text-[10px] text-ink-2">
                      {activeRecipe.config.styleId} · {activeRecipe.config.ratio}
                    </span>
                  </div>
                  <div className="truncate text-[11px] text-ink-3">{activeRecipe.description}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRecipeIdx((i) => (i + 1) % Math.max(1, recipes.length))}
                className="shrink-0 rounded-lg border border-line bg-paper px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-paper-3"
              >
                换配方 ({(recipeIdx % Math.max(1, recipes.length)) + 1}/{recipes.length})
              </button>
            </div>
          )}

          {statusText && (
            <div className="flex items-center gap-2 text-[12px] text-indigo-ink">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              {statusText}
            </div>
          )}
          {errorMsg && (
            <div className="rounded-lg border border-cinnabar/40 bg-cinnabar/10 px-3 py-1.5 text-[12px] text-cinnabar">
              {errorMsg}
            </div>
          )}

          {result && (
            <div className="overflow-hidden rounded-xl border border-line bg-paper-2">
              <img
                src={result.assetUrl}
                alt={theme}
                className="max-h-[300px] w-full object-contain bg-paper-2"
              />
              <div className="flex flex-wrap items-center gap-2 border-t border-line bg-paper p-2.5">
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(result.prompt);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-paper-2"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-jade" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? "已复制" : "复制提示词"}
                </button>
                {onOpenInAnnotate && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenInAnnotate(result.workId);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-ink px-2.5 py-1 text-[11.5px] text-paper"
                  >
                    <PenTool className="h-3.5 w-3.5" />
                    批注改图
                  </button>
                )}
                {onUsePromptInChat && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onUsePromptInChat(result.prompt);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1 text-[11.5px] text-ink-2 hover:bg-paper-2"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                    填入对话
                  </button>
                )}
                {onApplyStoryStyle && activeRecipe && (
                  <button
                    type="button"
                    onClick={() => {
                      const s = buildStoryStyleSummary(activeRecipe.config, customResources);
                      onClose();
                      onApplyStoryStyle(s.styleText, s.label);
                    }}
                    className="ml-auto inline-flex items-center gap-1 rounded-lg border border-indigo-ink/35 bg-indigo-ink/8 px-2.5 py-1 text-[11.5px] text-indigo-ink"
                  >
                    <Clapperboard className="h-3.5 w-3.5" />
                    设为剧集画风
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
