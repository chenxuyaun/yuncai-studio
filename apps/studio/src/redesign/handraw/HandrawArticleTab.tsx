import { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  Download,
  FileText,
  LoaderCircle,
  PenTool,
  Plus,
  RotateCw,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import { consumeHandrawArticleHandoff } from "../../saios/pages/toolkit/wechat-co-create";
import { generateHandrawImage, planArticleIllustrationsWithAi } from "./handraw-api";
import {
  HANDRAW_RATIOS,
  buildArticleMarkdownExport,
  buildArticleWechatHtmlExport,
  buildHandrawPrompt,
  splitArticleParagraphs,
} from "./handraw-engine";
import type {
  HandrawArticleRecommendation,
  HandrawArticleSlot,
  HandrawCustomResources,
  HandrawRatio,
  HandrawRecipeConfig,
  HandrawWork,
} from "./handraw-types";

interface Props {
  handoffNonce?: string;
  config: HandrawRecipeConfig;
  customResources: HandrawCustomResources;
  onPatchConfig: (patch: Partial<HandrawRecipeConfig>) => void;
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

export function HandrawArticleTab({
  handoffNonce,
  config,
  customResources,
  onPatchConfig,
  onRecordWork,
  onOpenAnnotate,
}: Props) {
  const [title, setTitle] = useState("");
  const [article, setArticle] = useState("");
  const [inlineCount, setInlineCount] = useState(3);
  const [planning, setPlanning] = useState(false);
  const [planNote, setPlanNote] = useState("");
  const [recommendations, setRecommendations] = useState<HandrawArticleRecommendation[]>([]);
  const [slots, setSlots] = useState<HandrawArticleSlot[]>([]);
  const [slotWorkIds, setSlotWorkIds] = useState<Record<string, string>>({});
  const [batchRunning, setBatchRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [copiedMode, setCopiedMode] = useState<"" | "md" | "wechat">("");

  useEffect(() => {
    const incoming = consumeHandrawArticleHandoff();
    if (!incoming) return;
    if (incoming.title) setTitle(incoming.title);
    if (incoming.article) setArticle(incoming.article);
    setPlanNote("已从公众号共创带入标题与正文，可直接点「AI 规划封面与插图位」继续配图排版。");
  }, [handoffNonce]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const paragraphCount = Math.max(1, splitArticleParagraphs(article).length);

  const handleLoadFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/);
    const heading = lines.find((l) => /^#\s+/.test(l.trim()));
    if (heading && !title.trim()) {
      setTitle(heading.replace(/^#\s+/, "").trim());
    }
    setArticle(text);
  };

  const handlePlan = async () => {
    if (!article.trim() || planning) return;
    setPlanning(true);
    setErrorMsg("");
    setPlanNote("");
    try {
      const res = await planArticleIllustrationsWithAi(title, article, inlineCount);
      setRecommendations(res.recommendations);
      setSlots(res.slots);
      setPlanNote(
        res.usedAi
          ? "AI 已根据文章语境推荐 3 套风格并规划封面与正文插图位，建议先点「生成封面定调」满意后再批量生成正文图。"
          : "已按段落自动规划封面与插图位（当前使用本地启发式规划），可直接调整文案并生图。",
      );
      if (res.recommendations[0]) {
        onPatchConfig({
          styleId: res.recommendations[0].styleId,
          colorIds: res.recommendations[0].colorIds,
          toneId: res.recommendations[0].toneId,
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPlanning(false);
    }
  };

  const generateSlot = async (slot: HandrawArticleSlot) => {
    setSlots((prev) =>
      prev.map((s) => (s.id === slot.id ? { ...s, status: "running", error: undefined } : s)),
    );
    try {
      const slotCfg: HandrawRecipeConfig = {
        ...config,
        layoutId: slot.layoutId || "free",
        ratio: slot.ratio,
      };
      const built = buildHandrawPrompt({ theme: slot.theme, config: slotCfg }, customResources);
      const asset = await generateHandrawImage({
        prompt: built.forGeneration,
        ratio: slot.ratio,
      });
      const saved = onRecordWork({
        title: `${title.trim() ? `${title.trim().slice(0, 10)} · ` : ""}${slot.title}`,
        theme: slot.theme,
        sourceTab: "article",
        recipe: slotCfg,
        tags: built.tags,
        jobId: asset.jobId,
        imagePath: asset.imagePath,
        prompt: built.forGeneration,
      });
      setSlotWorkIds((prev) => ({ ...prev, [slot.id]: saved.id }));
      setSlots((prev) =>
        prev.map((s) =>
          s.id === slot.id
            ? { ...s, status: "done", imagePath: asset.imagePath, jobId: asset.jobId }
            : s,
        ),
      );
    } catch (err) {
      setSlots((prev) =>
        prev.map((s) =>
          s.id === slot.id
            ? { ...s, status: "failed", error: err instanceof Error ? err.message : String(err) }
            : s,
        ),
      );
    }
  };

  const handleGenerateCoverFirst = async () => {
    const cover = slots.find((s) => s.kind === "cover");
    if (!cover || batchRunning) return;
    setBatchRunning(true);
    await generateSlot(cover);
    setBatchRunning(false);
  };

  const handleGenerateRemaining = async () => {
    if (batchRunning) return;
    const targets = slots.filter((s) => s.status !== "done" && s.theme.trim());
    if (targets.length === 0) return;
    setBatchRunning(true);
    for (const slot of targets) {
      await generateSlot(slot);
    }
    setBatchRunning(false);
  };

  const moveSlot = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= slots.length) return;
    if (slots[index].kind === "cover" || slots[target].kind === "cover") return;
    setSlots((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const handleCopyMarkdown = async () => {
    const md = buildArticleMarkdownExport(title, article, slots);
    await navigator.clipboard.writeText(md);
    setCopiedMode("md");
    setTimeout(() => setCopiedMode(""), 1800);
  };

  const handleDownloadMarkdown = () => {
    const md = buildArticleMarkdownExport(title, article, slots);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(title.trim() || "手绘配图文章").replace(/[\\/:*?"<>|]/g, "_")}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyWechatHtml = async () => {
    const html = buildArticleWechatHtmlExport(title, article, slots, (s) =>
      s.imagePath ? saiosAssetUrl(s.imagePath) : "",
    );
    await navigator.clipboard.writeText(html);
    setCopiedMode("wechat");
    setTimeout(() => setCopiedMode(""), 1800);
  };

  return (
    <div className="space-y-4">
      {/* 1. 输入文章 / 小说章节 */}
      <section className="rounded-2xl border border-line bg-paper p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-semibold text-ink">文章配图流水线 · 公众号 / 小红书 / 专栏长文</h3>
            <p className="text-[11.5px] text-ink-3">
              粘贴文章或导入本地 .md/.txt → AI 推荐 3 套画风并切分封面+插图位 → 先出封面定调 → 批量生图并导出图文稿
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-paper-2 px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3"
            >
              <FileText className="h-3.5 w-3.5" />
              导入 .md / .txt
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.txt,text/plain,text/markdown"
              className="hidden"
              onChange={(e) => {
                void handleLoadFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-4">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="文章标题（如：写给创作者的慢工作法）"
            className="rounded-xl border border-line bg-paper-2/45 px-3 py-2 text-[13px] outline-none sm:col-span-3 focus:border-cinnabar/50"
          />
          <select
            value={inlineCount}
            onChange={(e) => setInlineCount(Number(e.target.value))}
            className="rounded-xl border border-line bg-paper-2/45 px-3 py-2 text-[12.5px]"
          >
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                规划 1 封面 + {n} 正文图
              </option>
            ))}
          </select>
        </div>

        <textarea
          rows={6}
          value={article}
          onChange={(e) => setArticle(e.target.value)}
          placeholder="把公众号文章、随笔、或小说章节粘贴到这里（按空行分段）…"
          className="mt-2.5 w-full rounded-xl border border-line bg-paper-2/45 p-3 text-[13px] leading-relaxed outline-none focus:border-cinnabar/50"
        />

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] text-ink-3">
            当前检测到 {article.trim() ? paragraphCount : 0} 个段落 · 当前锁定画风 {config.styleId || "未选"}
          </span>
          <button
            type="button"
            disabled={planning || !article.trim()}
            onClick={handlePlan}
            className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-2 text-[12.5px] font-medium text-paper transition hover:bg-ink/90 disabled:opacity-45"
          >
            {planning ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {planning ? "正在解析文章与规划配图位…" : "AI 推荐画风并规划配图位"}
          </button>
        </div>
        {errorMsg && (
          <div className="mt-2 rounded-lg border border-cinnabar/40 bg-cinnabar/10 px-3 py-1.5 text-[12px] text-cinnabar">
            {errorMsg}
          </div>
        )}
        {planNote && (
          <div className="mt-2 rounded-lg border border-jade/35 bg-jade/8 px-3 py-1.5 text-[12px] text-jade">
            {planNote}
          </div>
        )}
      </section>

      {/* 2. AI 推荐的 3 套文章视觉风格 */}
      {recommendations.length > 0 && (
        <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {recommendations.map((rec) => {
            const active = config.styleId === rec.styleId && config.toneId === rec.toneId;
            return (
              <button
                key={rec.id}
                type="button"
                onClick={() =>
                  onPatchConfig({
                    styleId: rec.styleId,
                    colorIds: rec.colorIds,
                    toneId: rec.toneId,
                  })
                }
                className={`rounded-2xl border p-3.5 text-left transition ${
                  active
                    ? "border-cinnabar bg-cinnabar/8 ring-1 ring-cinnabar/30"
                    : "border-line bg-paper hover:border-ink/30"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold text-ink">{rec.label}</span>
                  {active && (
                    <span className="rounded bg-cinnabar px-1.5 py-0.5 text-[10px] text-paper">已选</span>
                  )}
                </div>
                <div className="mono mt-1 text-[10.5px] text-ink-3">
                  {rec.styleId} · {rec.colorIds.join("+") || "自然色"} · {rec.toneId}
                </div>
                <p className="mt-1.5 text-[12px] leading-relaxed text-ink-2">{rec.reason}</p>
              </button>
            );
          })}
        </section>
      )}

      {/* 3. 配图位工作板（先封面定调 -> 批量正文图 -> 导出） */}
      {slots.length > 0 && (
        <section className="space-y-3 rounded-2xl border border-line bg-paper p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[14px] font-semibold text-ink">
              配图位清单（{slots.filter((s) => s.status === "done").length}/{slots.length} 已生成）
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={batchRunning}
                onClick={handleGenerateCoverFirst}
                className="inline-flex items-center gap-1.5 rounded-xl border border-cinnabar/45 bg-cinnabar/10 px-3 py-1.5 text-[12px] font-medium text-cinnabar hover:bg-cinnabar/15 disabled:opacity-45"
              >
                <Wand2 className="h-3.5 w-3.5" />
                先生成封面定调
              </button>
              <button
                type="button"
                disabled={batchRunning}
                onClick={handleGenerateRemaining}
                className="inline-flex items-center gap-1.5 rounded-xl bg-cinnabar px-3.5 py-1.5 text-[12px] font-semibold text-paper hover:bg-cinnabar/90 disabled:opacity-45"
              >
                {batchRunning ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                批量生成其余配图
              </button>
              <button
                type="button"
                onClick={() =>
                  setSlots((prev) => [
                    ...prev,
                    {
                      id: `slot-custom-${Date.now().toString(36)}`,
                      kind: "inline",
                      title: `补充插图 ${prev.length}`,
                      afterParagraph: paragraphCount,
                      excerpt: "",
                      theme: "",
                      layoutId: "free",
                      ratio: "16:9",
                      status: "idle",
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-xl border border-line px-2.5 py-1.5 text-[12px] text-ink-2 hover:bg-paper-2"
              >
                <Plus className="h-3.5 w-3.5" />
                加插图位
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            {slots.map((slot, idx) => (
              <div
                key={slot.id}
                className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-paper-2/45 p-3 lg:grid-cols-12"
              >
                <div className="space-y-2 lg:col-span-8">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                        slot.kind === "cover"
                          ? "bg-cinnabar text-paper"
                          : "bg-indigo-ink/12 text-indigo-ink"
                      }`}
                    >
                      {slot.kind === "cover" ? "封面主视觉" : `插图 · 第 ${slot.afterParagraph} 段后`}
                    </span>
                    <input
                      value={slot.title}
                      onChange={(e) =>
                        setSlots((prev) =>
                          prev.map((s) => (s.id === slot.id ? { ...s, title: e.target.value } : s)),
                        )
                      }
                      className="min-w-[140px] flex-1 rounded-lg border border-line bg-paper px-2 py-1 text-[12.5px] font-medium outline-none"
                    />
                    {slot.kind === "inline" && (
                      <label className="flex items-center gap-1 text-[11px] text-ink-3">
                        插在第
                        <input
                          type="number"
                          min={1}
                          max={paragraphCount}
                          value={slot.afterParagraph}
                          onChange={(e) =>
                            setSlots((prev) =>
                              prev.map((s) =>
                                s.id === slot.id
                                  ? { ...s, afterParagraph: Math.max(1, Number(e.target.value) || 1) }
                                  : s,
                              ),
                            )
                          }
                          className="w-12 rounded border border-line bg-paper px-1.5 py-0.5 text-center text-[11.5px] text-ink"
                        />
                        段后
                      </label>
                    )}
                    <select
                      value={slot.ratio}
                      onChange={(e) =>
                        setSlots((prev) =>
                          prev.map((s) =>
                            s.id === slot.id ? { ...s, ratio: e.target.value as HandrawRatio } : s,
                          ),
                        )
                      }
                      className="mono rounded-lg border border-line bg-paper px-2 py-1 text-[11px]"
                    >
                      {HANDRAW_RATIOS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <textarea
                    rows={2}
                    value={slot.theme}
                    onChange={(e) =>
                      setSlots((prev) =>
                        prev.map((s) => (s.id === slot.id ? { ...s, theme: e.target.value } : s)),
                      )
                    }
                    placeholder="填写该配图位的具体画面描述…"
                    className="w-full rounded-lg border border-line bg-paper p-2 text-[12.5px] outline-none"
                  />

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={batchRunning || slot.status === "running" || !slot.theme.trim()}
                      onClick={() => void generateSlot(slot)}
                      className="inline-flex items-center gap-1 rounded-lg bg-ink px-2.5 py-1 text-[11.5px] text-paper disabled:opacity-45"
                    >
                      {slot.status === "running" ? (
                        <LoaderCircle className="h-3 w-3 animate-spin" />
                      ) : (
                        <RotateCw className="h-3 w-3" />
                      )}
                      {slot.status === "done" ? "重新生成" : "生成此图"}
                    </button>
                    {slotWorkIds[slot.id] && (
                      <button
                        type="button"
                        onClick={() => onOpenAnnotate(slotWorkIds[slot.id])}
                        className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2.5 py-1 text-[11.5px] text-ink-2 hover:text-ink"
                      >
                        <PenTool className="h-3 w-3" />
                        批注微调
                      </button>
                    )}
                    {slot.kind === "inline" && (
                      <div className="ml-auto flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => moveSlot(idx, -1)}
                          className="rounded border border-line bg-paper p-1 text-ink-3 hover:text-ink"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveSlot(idx, 1)}
                          className="rounded border border-line bg-paper p-1 text-ink-3 hover:text-ink"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setSlots((prev) => prev.filter((s) => s.id !== slot.id))}
                          className="rounded border border-line bg-paper p-1 text-ink-3 hover:text-cinnabar"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                    {slot.error && <span className="text-[11px] text-cinnabar">{slot.error}</span>}
                  </div>
                </div>

                <div className="flex items-center justify-center overflow-hidden rounded-xl border border-line bg-paper lg:col-span-4">
                  {slot.imagePath ? (
                    <img
                      src={saiosAssetUrl(slot.imagePath)}
                      alt={slot.title}
                      className="max-h-[168px] w-full object-cover"
                    />
                  ) : (
                    <span className="p-4 text-[11.5px] text-ink-3">
                      {slot.status === "running" ? "画师绘制中…" : "尚未生成配图"}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* 4. 图文导出工具条 */}
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={handleCopyMarkdown}
              className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-paper-2 px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3"
            >
              {copiedMode === "md" ? <Check className="h-3.5 w-3.5 text-jade" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedMode === "md" ? "已复制 Markdown" : "复制带图 Markdown"}
            </button>
            <button
              type="button"
              onClick={handleDownloadMarkdown}
              className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-paper-2 px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3"
            >
              <Download className="h-3.5 w-3.5" />
              导出 .md 文件
            </button>
            <button
              type="button"
              onClick={handleCopyWechatHtml}
              className="inline-flex items-center gap-1.5 rounded-xl bg-jade px-3.5 py-1.5 text-[12px] font-medium text-paper hover:bg-jade/90"
            >
              {copiedMode === "wechat" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedMode === "wechat" ? "已复制公众号 HTML" : "复制公众号排版 HTML"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
