/**
 * 手绘风 Handraw 后端桥接层：直连云章真实 submit_job / query_jobs / upload_image_base64 / chat_complete_v2。
 * 不引入第二套任务账本，也不依赖任何第三方付费站。
 */
import type { JobQueryResult, SubmitPayload } from "../../lib/api-jobs";
import { HANDRAW_COLORS, HANDRAW_STYLES, HANDRAW_TONES } from "../../saios/pages/toolkit/handraw/handraw-resources";
import { saiosAssetUrl, saiosRpc } from "../../saios/saios-api";
import { splitArticleParagraphs } from "./handraw-engine";
import type { HandrawArticleRecommendation, HandrawArticleSlot, HandrawRatio } from "./handraw-types";

export interface GeneratedHandrawAsset {
  jobId: string;
  imagePath: string;
  assetUrl: string;
}

function mapRatioForJob(ratio: HandrawRatio): { ratio: string; longEdge: number } {
  switch (ratio) {
    case "2.35:1":
      return { ratio: "16:9", longEdge: 1536 };
    case "16:9":
    case "9:16":
      return { ratio, longEdge: 1344 };
    case "4:3":
    case "3:4":
    case "3:2":
    case "2:3":
      return { ratio, longEdge: 1280 };
    case "1:1":
    default:
      return { ratio: "1:1", longEdge: 1024 };
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("已取消生图"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("已取消生图"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** 提交真实生图或图生图任务并轮询至完成/失败。 */
export async function generateHandrawImage(params: {
  prompt: string;
  ratio: HandrawRatio;
  sourceImage?: string | null;
  negativePrompt?: string | null;
  signal?: AbortSignal;
  onStatus?: (statusText: string) => void;
}): Promise<GeneratedHandrawAsset> {
  const prompt = params.prompt.trim();
  if (!prompt) throw new Error("请先填写画面主题或提示词");
  const mapped = mapRatioForJob(params.ratio);
  const payload: SubmitPayload = {
    prompt,
    ratio: mapped.ratio,
    longEdge: mapped.longEdge,
    count: 1,
    sourceImage: params.sourceImage || null,
    negativePrompt: params.negativePrompt || null,
  };
  params.onStatus?.("正在提交云章生图任务…");
  const submitRes = await saiosRpc<
    { items?: { ok: boolean; id: string; error?: string | null }[]; ids?: string[]; message?: string } | string[]
  >("submit_job", { payload });

  const ids = Array.isArray(submitRes)
    ? submitRes
    : submitRes.ids ?? submitRes.items?.filter((i) => i.ok).map((i) => i.id) ?? [];
  const jobId = ids[0];
  if (!jobId) {
    const errMsg = !Array.isArray(submitRes)
      ? submitRes.items?.find((i) => !i.ok)?.error || submitRes.message
      : null;
    throw new Error(errMsg || "提交生图任务失败，请检查模型服务配置");
  }

  const startedAt = Date.now();
  const timeoutMs = 180_000;
  while (Date.now() - startedAt < timeoutMs) {
    if (params.signal?.aborted) throw new Error("已取消生图");
    const results = await saiosRpc<JobQueryResult[]>("query_jobs", { ids: [jobId] });
    const entry = results?.[0];
    const job = entry?.job;
    if (job) {
      const rawStatus = (job.status || "").trim();
      const st = rawStatus.toLowerCase();
      const isDone =
        rawStatus === "完成" ||
        rawStatus === "已完成" ||
        rawStatus === "成功" ||
        st === "done" ||
        st === "completed" ||
        st === "succeeded";
      const isFailed =
        rawStatus.startsWith("失败") ||
        rawStatus === "已取消" ||
        rawStatus === "取消" ||
        st === "failed" ||
        st === "error" ||
        st === "cancelled" ||
        st === "canceled";
      const isRunning =
        rawStatus === "运行中" ||
        rawStatus === "执行中" ||
        st === "running";
      if (isDone) {
        const resultPath = job.resultPath?.trim() || "";
        if (!resultPath) throw new Error("生图已完成，但后端未返回图片路径");
        return {
          jobId,
          imagePath: resultPath,
          assetUrl: saiosAssetUrl(resultPath),
        };
      }
      if (isFailed) {
        throw new Error(job.message || `生图任务未成功（状态：${job.status}）`);
      }
      const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      params.onStatus?.(
        isRunning
          ? `画师绘制中…（已耗时 ${elapsedSec}s）`
          : `任务排队中…（已等待 ${elapsedSec}s）`,
      );
    }
    await sleep(1400, params.signal);
  }
  throw new Error("生图等待超过 180 秒，请在「作品」页查看任务最终结果");
}

/** 将用户上传的本地图片落盘到云章数据目录，返回可用于 sourceImage 的路径。 */
export async function uploadLocalImageForHandraw(file: File): Promise<{ filePath: string; previewUrl: string }> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取本地图片失败"));
    reader.readAsDataURL(file);
  });
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  const saved = await saiosRpc<string | { path?: string; filePath?: string }>("upload_image_base64", {
    dataBase64: base64,
    prefix: "handraw",
  });
  const filePath = typeof saved === "string" ? saved : saved.filePath || saved.path || "";
  if (!filePath) throw new Error("上传图片到云章本地目录失败");
  return { filePath, previewUrl: saiosAssetUrl(filePath) };
}

function extractJsonBlock(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const firstObj = raw.indexOf("{");
  const firstArr = raw.indexOf("[");
  const start =
    firstObj === -1 ? firstArr : firstArr === -1 ? firstObj : Math.min(firstObj, firstArr);
  if (start === -1) return raw.trim();
  const isArr = raw[start] === "[";
  const end = raw.lastIndexOf(isArr ? "]" : "}");
  return end > start ? raw.slice(start, end + 1).trim() : raw.slice(start).trim();
}

/** AI 扩写主题：把一句话主题扩展为具象、有画面隐喻与空间层次的插画描述（不塞 AI 塑料套话）。 */
export async function expandThemeWithAi(
  theme: string,
  contextHint?: string,
): Promise<string> {
  const clean = theme.trim();
  if (!clean) throw new Error("请先输入简短主题");
  const resp = await saiosRpc<{ content?: string }>("chat_complete_v2", {
    messages: [
      {
        role: "system",
        content:
          "你是手绘插画艺术指导。把用户的简短主题扩写成一段 45~90 字的具象中文画面描述：写明主体动作、环境物件、前景/中景/远景关系与情绪细节；不要写“高清、8K、杰作、赛博光效、电影感”等空洞套词，不要输出标题或解释，只输出一段纯画面描述。",
      },
      {
        role: "user",
        content: `原始主题：${clean}${contextHint ? `\n当前画风/配方参考：${contextHint}` : ""}`,
      },
    ],
    maxTokens: 220,
    temperature: 0.75,
  });
  const out = (resp?.content || "").trim().replace(/^["「『]|["」』]$/g, "");
  if (!out) throw new Error("大模型未返回扩写结果");
  return out;
}

/** AI 拆解系列主题：把一个母题拆分为 N 条统一叙事线的系列子图主题。 */
export async function splitSeriesTopicsWithAi(
  brief: string,
  count: number,
): Promise<{ theme: string; layoutId?: string }[]> {
  const clean = brief.trim();
  if (!clean) throw new Error("请先输入系列总主题");
  const clamped = Math.max(2, Math.min(12, count));
  try {
    const resp = await saiosRpc<{ content?: string }>("chat_complete_v2", {
      messages: [
        {
          role: "system",
          content:
            "你是视觉内容策划。把用户的系列主题拆解为指定张数的具体画面主题。返回严格 JSON 数组，每项形如 {\"theme\":\"具体画面描述（20~55字）\"}，不要多余文字。",
        },
        {
          role: "user",
          content: `系列总主题：${clean}\n请拆解为 ${clamped} 张风格统一、节奏递进的系列画面。`,
        },
      ],
      maxTokens: 700,
      temperature: 0.7,
    });
    const parsed = JSON.parse(extractJsonBlock(resp?.content || "")) as unknown;
    if (Array.isArray(parsed)) {
      const rows = parsed
        .map((it) => {
          if (typeof it === "string") return { theme: it.trim() };
          if (it && typeof it === "object" && typeof (it as { theme?: unknown }).theme === "string") {
            return {
              theme: (it as { theme: string }).theme.trim(),
              layoutId:
                typeof (it as { layoutId?: unknown }).layoutId === "string"
                  ? (it as { layoutId: string }).layoutId.trim()
                  : undefined,
            };
          }
          return null;
        })
        .filter((it): it is { theme: string; layoutId?: string } => Boolean(it && it.theme));
      if (rows.length >= 2) return rows.slice(0, clamped);
    }
  } catch {
    // 若大模型暂不可用，降级为结构化本地拆分，保证系列图流程可立即使用
  }
  const stages = ["开篇引子", "核心场景", "关键转折", "细节隐喻", "对比呈现", "情绪高潮", "留白回味", "收尾点题"];
  return Array.from({ length: clamped }, (_, i) => ({
    theme: `${clean} — 第 ${i + 1} 张（${stages[i % stages.length]}）：以具象生活物件呈现本节要点`,
  }));
}

function fallbackArticlePlan(
  title: string,
  article: string,
  inlineCount: number,
): { recommendations: HandrawArticleRecommendation[]; slots: HandrawArticleSlot[] } {
  const paragraphs = splitArticleParagraphs(article);
  const recommendations: HandrawArticleRecommendation[] = [
    {
      id: "rec-editorial",
      label: "法式社论暖纸（FA-002）",
      reason: "适合观点文章、深度随笔与公众号专栏，线条利落不抢文字阅读感",
      styleId: "FA-002",
      colorIds: ["C-10", "C-30"],
      toneId: "T-04",
    },
    {
      id: "rec-jp-quiet",
      label: "日系低饱和散文（FD-002）",
      reason: "适合人物故事、书评影评与治愈类长文，克制高级、透气耐看",
      styleId: "FD-002",
      colorIds: ["C-30", "C-31"],
      toneId: "T-16",
    },
    {
      id: "rec-grainy-cn",
      label: "蓝橙颗粒编辑风（FE-006）",
      reason: "适合职场、科技与方法论干货，视觉抓住注意力且具现代杂志感",
      styleId: "FE-006",
      colorIds: ["C-01", "C-26"],
      toneId: "T-13",
    },
  ];
  const slots: HandrawArticleSlot[] = [
    {
      id: "slot-cover",
      kind: "cover",
      title: title.trim() || "文章封面主视觉",
      afterParagraph: 0,
      excerpt: paragraphs[0]?.slice(0, 60) || title.trim(),
      theme: `${title.trim() || "文章核心隐喻"}：以一个简洁有力的手绘视觉隐喻概括全文主旨，左右留白`,
      layoutId: "free",
      ratio: "2.35:1",
      status: "idle",
    },
  ];
  const count = Math.max(1, Math.min(8, inlineCount));
  const totalParas = Math.max(1, paragraphs.length);
  for (let i = 0; i < count; i++) {
    const paraIdx = Math.min(totalParas, Math.max(1, Math.round(((i + 1) * totalParas) / (count + 1))));
    const excerpt = (paragraphs[paraIdx - 1] || paragraphs[0] || title).slice(0, 72);
    slots.push({
      id: `slot-inline-${i + 1}`,
      kind: "inline",
      title: `正文插图 ${i + 1}`,
      afterParagraph: paraIdx,
      excerpt,
      theme: `呼应段落「${excerpt}」的具象手绘场景，画面留白克制，无杂乱文字`,
      layoutId: "free",
      ratio: "16:9",
      status: "idle",
    });
  }
  return { recommendations, slots };
}

/** AI 文章配图策划：推荐 3 套 v2.0.0 画风配方 + 自动规划封面与正文插图位（失败时优雅降级本地规划）。 */
export async function planArticleIllustrationsWithAi(
  title: string,
  article: string,
  inlineCount = 3,
): Promise<{
  recommendations: HandrawArticleRecommendation[];
  slots: HandrawArticleSlot[];
  usedAi: boolean;
}> {
  const cleanArticle = article.trim();
  if (!cleanArticle) throw new Error("请先粘贴文章内容或导入 .md/.txt 文档");
  const paragraphs = splitArticleParagraphs(cleanArticle);
  const clamped = Math.max(1, Math.min(8, inlineCount));
  const validStyleIds = new Set(HANDRAW_STYLES.map((s) => s.id));
  const validColorIds = new Set(HANDRAW_COLORS.map((c) => c.id));
  const validToneIds = new Set(HANDRAW_TONES.map((t) => t.id));

  const sampleStyles = [
    "FA-002(法式社论线条)",
    "FA-018(极简幽默漫画)",
    "FB-007(古典水彩绘本)",
    "FD-002(低饱和日系社论)",
    "FE-006(蓝橙颗粒社论)",
    "FE-007(电影感饱和插画)",
    "FG-003(奇幻手绘赛璐珞)",
    "FH-002(松弛水墨线描)",
    "FC-010(现代主义拼贴)",
  ].join("、");

  try {
    const numberedParas = paragraphs
      .slice(0, 18)
      .map((p, idx) => `[段落${idx + 1}] ${p.slice(0, 140)}`)
      .join("\n");
    const resp = await saiosRpc<{ content?: string }>("chat_complete_v2", {
      messages: [
        {
          role: "system",
          content:
            `你是公众号与长文视觉策划。根据文章内容返回严格 JSON，格式如下：
{"recommendations":[{"label":"短名称","reason":"推荐理由","styleId":"FA-002","colorIds":["C-10"],"toneId":"T-04"}],"cover":{"title":"封面小标","theme":"50字内具象画面描述"},"inlines":[{"title":"插图标题","afterParagraph":2,"theme":"50字内具象画面描述"}]}
要求：recommendations 给 3 套不同风格，styleId 必须从 [${sampleStyles}] 中选编号，colorIds 用 C-01~C-36，toneId 用 T-01~T-16；inlines 共 ${clamped} 条，afterParagraph 在 1~${Math.max(1, paragraphs.length)} 之间递增。不要输出多余解释。`,
        },
        {
          role: "user",
          content: `文章标题：${title.trim() || "未命名文章"}\n正文段落：\n${numberedParas}`,
        },
      ],
      maxTokens: 1100,
      temperature: 0.65,
    });
    const parsed = JSON.parse(extractJsonBlock(resp?.content || "")) as {
      recommendations?: { label?: string; reason?: string; styleId?: string; colorIds?: string[]; toneId?: string }[];
      cover?: { title?: string; theme?: string };
      inlines?: { title?: string; afterParagraph?: number; theme?: string }[];
    };
    const fallback = fallbackArticlePlan(title, cleanArticle, clamped);
    const recommendations: HandrawArticleRecommendation[] = (parsed.recommendations ?? [])
      .slice(0, 3)
      .map((rec, idx) => {
        const fb = fallback.recommendations[idx] ?? fallback.recommendations[0];
        const styleId = rec.styleId && validStyleIds.has(rec.styleId) ? rec.styleId : fb.styleId;
        const colorIds = Array.isArray(rec.colorIds)
          ? rec.colorIds.filter((c) => validColorIds.has(c)).slice(0, 2)
          : fb.colorIds;
        const toneId = rec.toneId && validToneIds.has(rec.toneId) ? rec.toneId : fb.toneId;
        return {
          id: `ai-rec-${idx + 1}`,
          label: rec.label?.trim() || fb.label,
          reason: rec.reason?.trim() || fb.reason,
          styleId,
          colorIds: colorIds.length ? colorIds : fb.colorIds,
          toneId,
        };
      });
    const slots: HandrawArticleSlot[] = [
      {
        id: "slot-cover",
        kind: "cover",
        title: parsed.cover?.title?.trim() || title.trim() || "文章封面",
        afterParagraph: 0,
        excerpt: paragraphs[0]?.slice(0, 60) || "",
        theme: parsed.cover?.theme?.trim() || fallback.slots[0].theme,
        layoutId: "free",
        ratio: "2.35:1",
        status: "idle",
      },
      ...(parsed.inlines ?? []).slice(0, clamped).map((inl, idx) => {
        const afterParagraph = Math.max(
          1,
          Math.min(paragraphs.length || 1, Number(inl.afterParagraph) || idx + 1),
        );
        return {
          id: `slot-inline-${idx + 1}`,
          kind: "inline" as const,
          title: inl.title?.trim() || `正文插图 ${idx + 1}`,
          afterParagraph,
          excerpt: (paragraphs[afterParagraph - 1] || "").slice(0, 72),
          theme: inl.theme?.trim() || fallback.slots[idx + 1]?.theme || "具象手绘配图",
          layoutId: "free",
          ratio: "16:9" as HandrawRatio,
          status: "idle" as const,
        };
      }),
    ];
    return {
      recommendations: recommendations.length >= 2 ? recommendations : fallback.recommendations,
      slots: slots.length >= 2 ? slots : fallback.slots,
      usedAi: true,
    };
  } catch {
    const fallback = fallbackArticlePlan(title, cleanArticle, clamped);
    return { ...fallback, usedAi: false };
  }
}
