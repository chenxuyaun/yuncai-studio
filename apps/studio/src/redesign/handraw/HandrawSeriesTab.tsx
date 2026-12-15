import { useRef, useState } from "react";
import {
  CheckCircle2,
  LoaderCircle,
  PenTool,
  Play,
  Plus,
  RotateCw,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import { FREE_LAYOUT_ID, HANDRAW_LAYOUTS } from "../../saios/pages/toolkit/handraw/handraw-resources";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  createPublishQueueItem,
  enqueuePublishItems,
  generateSmartSchedule,
  readQueueSettings,
  sliceUnicodeSafe,
} from "../browser/publish-queue";
import { generateHandrawImage, splitSeriesTopicsWithAi } from "./handraw-api";
import { buildHandrawPrompt } from "./handraw-engine";
import type {
  HandrawCustomResources,
  HandrawRecipe,
  HandrawRecipeConfig,
  HandrawWork,
} from "./handraw-types";

interface SeriesRow {
  id: string;
  theme: string;
  layoutId: string; // "" 表示继承当前配方
  status: "idle" | "running" | "done" | "failed";
  imagePath?: string;
  jobId?: string;
  workId?: string;
  error?: string;
}

interface Props {
  config: HandrawRecipeConfig;
  recipes: HandrawRecipe[];
  customResources: HandrawCustomResources;
  onApplyRecipe: (recipe: HandrawRecipe) => void;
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
  onQueueUpdated?: (openBrowserQueue?: boolean) => void;
}

function makeRow(theme: string, layoutId = ""): SeriesRow {
  return {
    id: `sr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    theme,
    layoutId,
    status: "idle",
  };
}

export function HandrawSeriesTab({
  config,
  recipes,
  customResources,
  onApplyRecipe,
  onRecordWork,
  onOpenAnnotate,
  onQueueUpdated,
}: Props) {
  const [seriesBrief, setSeriesBrief] = useState("");
  const [splitCount, setSplitCount] = useState(4);
  const [splitting, setSplitting] = useState(false);
  const [bulkPaste, setBulkPaste] = useState("");
  const [rows, setRows] = useState<SeriesRow[]>([
    makeRow("清晨刚开灯的旧书店，桌角一杯热美式冒着白气"),
    makeRow("午后斜阳洒在书架过道，一叠扎着麻绳的二手画册"),
    makeRow("傍晚雨滴打在玻璃窗上，温暖台灯照亮手写借书卡"),
  ]);
  const [runningAll, setRunningAll] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const handleAiSplit = async () => {
    if (!seriesBrief.trim() || splitting) return;
    setSplitting(true);
    setErrorMsg("");
    try {
      const items = await splitSeriesTopicsWithAi(seriesBrief, splitCount);
      setRows(items.map((it) => makeRow(it.theme, it.layoutId || "")));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSplitting(false);
    }
  };

  const handleImportLines = () => {
    const lines = bulkPaste
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    const parsed = lines.map((line) => {
      const parts = line.split(/[|,，\t]/);
      const maybeLayout = parts.length > 1 && /^[A-Z]{2}-\d{3}$/i.test(parts[0].trim()) ? parts[0].trim().toUpperCase() : "";
      const themeText = maybeLayout ? parts.slice(1).join("，").trim() : line;
      return makeRow(themeText, maybeLayout);
    });
    setRows((prev) => [...prev, ...parsed]);
    setBulkPaste("");
  };

  const runSingleRow = async (row: SeriesRow, signal?: AbortSignal) => {
    setRows((prev) =>
      prev.map((r) => (r.id === row.id ? { ...r, status: "running", error: undefined } : r)),
    );
    try {
      const itemConfig: HandrawRecipeConfig = {
        ...config,
        layoutId: row.layoutId || config.layoutId || FREE_LAYOUT_ID,
      };
      const built = buildHandrawPrompt({ theme: row.theme, config: itemConfig }, customResources);
      const asset = await generateHandrawImage({
        prompt: built.forGeneration,
        ratio: itemConfig.ratio,
        signal,
      });
      const saved = onRecordWork({
        title: `系列 · ${row.theme.slice(0, 18)}`,
        theme: row.theme,
        sourceTab: "series",
        recipe: itemConfig,
        tags: built.tags,
        jobId: asset.jobId,
        imagePath: asset.imagePath,
        prompt: built.forGeneration,
      });
      setRows((prev) =>
        prev.map((r) =>
          r.id === row.id
            ? {
                ...r,
                status: "done",
                imagePath: asset.imagePath,
                jobId: asset.jobId,
                workId: saved.id,
              }
            : r,
        ),
      );
    } catch (err) {
      setRows((prev) =>
        prev.map((r) =>
          r.id === row.id
            ? { ...r, status: "failed", error: err instanceof Error ? err.message : String(err) }
            : r,
        ),
      );
    }
  };

  const handleRunQueue = async () => {
    if (runningAll) return;
    const pending = rows.filter((r) => r.theme.trim() && r.status !== "done");
    if (pending.length === 0) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setRunningAll(true);
    setErrorMsg("");
    for (const row of pending) {
      if (ac.signal.aborted) break;
      await runSingleRow(row, ac.signal);
    }
    setRunningAll(false);
    abortRef.current = null;
  };

  const doneCount = rows.filter((r) => r.status === "done").length;

  return (
    <div className="space-y-4">
      {/* 锁定配方条 */}
      <section className="rounded-2xl border border-line bg-paper-2/80 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[14px] font-semibold text-ink">
              系列图批量工厂 · 锁定同一画风配方，保持整套视觉高度统一
            </div>
            <div className="mono mt-0.5 text-[11.5px] text-ink-3">
              当前锁定：画风 {config.styleId || "未选"}
              {config.style2Id ? ` + ${config.style2Id}` : ""} · 比例 {config.ratio}
              {config.colorIds.length ? ` · 配色 ${config.colorIds.join("+")}` : ""}
              {config.toneId ? ` · 影调 ${config.toneId}` : ""}
            </div>
          </div>
          <select
            value=""
            onChange={(e) => {
              const hit = recipes.find((r) => r.id === e.target.value);
              if (hit) onApplyRecipe(hit);
            }}
            className="rounded-xl border border-line bg-paper px-3 py-1.5 text-[12px] text-ink"
          >
            <option value="">快速切换一套配方…</option>
            {recipes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}（{r.config.styleId} · {r.config.ratio}）
              </option>
            ))}
          </select>
        </div>

        {/* AI 拆解系列母题 */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            value={seriesBrief}
            onChange={(e) => setSeriesBrief(e.target.value)}
            placeholder="输入一个系列总主题（如：独居青年的 4 个治愈瞬间 / 24 节气秋日食谱），让 AI 拆成多张画面…"
            className="min-w-[260px] flex-1 rounded-xl border border-line bg-paper px-3 py-2 text-[13px] outline-none focus:border-indigo-ink/50"
          />
          <select
            value={splitCount}
            onChange={(e) => setSplitCount(Number(e.target.value))}
            className="rounded-xl border border-line bg-paper px-2.5 py-2 text-[12.5px]"
          >
            {[3, 4, 5, 6, 8].map((n) => (
              <option key={n} value={n}>
                拆成 {n} 张
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={splitting || !seriesBrief.trim()}
            onClick={handleAiSplit}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-ink px-3.5 py-2 text-[12.5px] font-medium text-paper transition hover:bg-indigo-ink/90 disabled:opacity-45"
          >
            {splitting ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            AI 拆解系列主题
          </button>
        </div>
      </section>

      {/* 批量粘贴导入 + 队列运行控制 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-2.5 rounded-2xl border border-line bg-paper p-4 lg:col-span-4">
          <div className="text-[13px] font-semibold text-ink">多行 / CSV 快速导入</div>
          <p className="text-[11.5px] text-ink-3">
            每行一条画面主题；可选在行首写「图型编号, 主题」（例如 <span className="mono">SC-001, 秋日独处指南</span>）覆盖单张版式。
          </p>
          <textarea
            rows={6}
            value={bulkPaste}
            onChange={(e) => setBulkPaste(e.target.value)}
            placeholder={"第一张主题描述\nSC-001, 第二张主题描述\n第三张主题描述"}
            className="w-full rounded-xl border border-line bg-paper-2/45 p-2.5 text-[12.5px] outline-none focus:border-cinnabar/50"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!bulkPaste.trim()}
              onClick={handleImportLines}
              className="inline-flex items-center gap-1 rounded-xl border border-line bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink hover:bg-paper-3 disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" />
              追加到队列
            </button>
            <button
              type="button"
              onClick={() => setRows((prev) => [...prev, makeRow("")])}
              className="rounded-xl border border-line px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-2"
            >
              + 手动加一行
            </button>
          </div>
          {errorMsg && (
            <div className="rounded-lg border border-cinnabar/40 bg-cinnabar/10 px-2.5 py-1.5 text-[12px] text-cinnabar">
              {errorMsg}
            </div>
          )}
        </div>

        {/* 队列清单 */}
        <div className="space-y-3 rounded-2xl border border-line bg-paper p-4 lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[13.5px] font-semibold text-ink">
              待生图清单（已完成 {doneCount} / {rows.length} 张）
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {doneCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const ready = rows.filter((r) => r.status === "done" && r.imagePath);
                    if (ready.length === 0) return;
                    const qSettings = readQueueSettings();
                    const slots = generateSmartSchedule(ready.length, {
                      dailyCap: qSettings.dailyCap,
                      staggerOffHour: qSettings.staggerOffHour,
                    });
                    enqueuePublishItems(
                      ready.map((r, i) =>
                        createPublishQueueItem({
                          title: sliceUnicodeSafe(r.theme, 20) || `系列手绘图 ${i + 1}`,
                          body: r.theme.trim(),
                          files: [r.imagePath!],
                          platform: "xiaohongshu",
                          mode: qSettings.defaultMode,
                          scheduledAt: slots[i],
                          sourceLabel: "系列图批量",
                        }),
                      ),
                    );
                    onQueueUpdated?.(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-jade/45 bg-jade/12 px-3.5 py-2 text-[12px] font-medium text-jade hover:bg-jade/18"
                >
                  全部已成图加入排期队列（{doneCount}）
                </button>
              )}
              {runningAll ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-cinnabar px-3.5 py-2 text-[12.5px] font-medium text-paper"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  停止后续任务
                </button>
              ) : (
                <button
                  type="button"
                  disabled={rows.every((r) => !r.theme.trim() || r.status === "done")}
                  onClick={handleRunQueue}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-cinnabar px-4 py-2 text-[12.5px] font-semibold text-paper transition hover:bg-cinnabar/90 disabled:opacity-45"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  顺序批量生成未完成项
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2.5">
            {rows.map((row, idx) => (
              <div
                key={row.id}
                className="flex flex-col gap-2.5 rounded-xl border border-line bg-paper-2/45 p-3 sm:flex-row sm:items-center"
              >
                <span className="mono grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-paper-3 text-[11.5px] font-semibold text-ink-2">
                  {idx + 1}
                </span>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <input
                    value={row.theme}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r) => (r.id === row.id ? { ...r, theme: e.target.value } : r)),
                      )
                    }
                    placeholder="填写该张系列图主题…"
                    className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12.5px] outline-none"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={row.layoutId}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, layoutId: e.target.value } : r)),
                        )
                      }
                      className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px] text-ink-2"
                    >
                      <option value="">图型：继承锁定配方</option>
                      <option value={FREE_LAYOUT_ID}>自由单幅插画</option>
                      {HANDRAW_LAYOUTS.slice(0, 60).map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.id} {l.zhName}
                        </option>
                      ))}
                    </select>
                    {row.status === "running" && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-indigo-ink">
                        <LoaderCircle className="h-3 w-3 animate-spin" />
                        生图中…
                      </span>
                    )}
                    {row.status === "done" && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-jade">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        已完成
                      </span>
                    )}
                    {row.status === "failed" && (
                      <span className="truncate text-[11px] text-cinnabar" title={row.error}>
                        失败：{row.error}
                      </span>
                    )}
                  </div>
                </div>

                {row.imagePath && (
                  <div className="flex shrink-0 items-center gap-2">
                    <img
                      src={saiosAssetUrl(row.imagePath)}
                      alt={row.theme}
                      className="h-16 w-20 rounded-lg border border-line object-cover"
                    />
                    {row.workId && (
                      <button
                        type="button"
                        onClick={() => onOpenAnnotate(row.workId!)}
                        className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                        title="去批注改图"
                      >
                        <PenTool className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                )}

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={runningAll || row.status === "running" || !row.theme.trim()}
                    onClick={() => void runSingleRow(row)}
                    title="单张生成或重试"
                    className="rounded-lg border border-line bg-paper p-1.5 text-ink-2 hover:bg-paper-3 disabled:opacity-45"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={runningAll}
                    onClick={() => setRows((prev) => prev.filter((r) => r.id !== row.id))}
                    className="rounded-lg border border-line bg-paper p-1.5 text-ink-3 hover:text-cinnabar disabled:opacity-45"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
