import { z } from "zod";
import {
  gaorenDeaiClean,
  webSearchCreator,
  type GaorenDeaiResult,
  type WebSearchItem,
  type WechatOutlineNode,
} from "../../../lib/api-creator";
import { parseAiJson, queryJobsByIds, saiosRpc } from "../../saios-api";

export const HANDRAW_ARTICLE_HANDOFF_KEY = "yuncai.handraw.article.handoff.v1";

const titleCandidatesSchema = z.object({
  titles: z.array(z.string().trim().min(1).max(80)).min(1).max(6),
  angleSummary: z.string().trim().max(300).optional(),
});

const outlineSchema = z.object({
  sections: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(60),
        points: z.array(z.string().trim().min(1).max(160)).min(1).max(6),
      }),
    )
    .min(2)
    .max(6),
});

async function askWechatModel(system: string, userPrompt: string, maxTokens: number, temperature = 0.6) {
  const response = await saiosRpc<{ content: string }>("chat_complete_v2", {
    messages: [
      { role: "system", content: system },
      { role: "user", content: userPrompt },
    ],
    maxTokens,
    temperature,
  });
  return response.content;
}

export async function generateWechatTitleCandidates(input: {
  topic: string;
  category?: string;
  track?: string;
  notes?: string;
}): Promise<{ titles: string[]; angleSummary: string }> {
  const sys =
    "你是中文公众号百万爆款策划主编。根据主题和参考信息，提出 4 个差异化、具体场景化、拒绝空泛说教的公众号候选标题。" +
    "严禁使用“深度解析”“重磅”“底层逻辑”“赋能”等套话。" +
    '严格返回 JSON：{"titles":["标题1","标题2","标题3","标题4"],"angleSummary":"一句话切入角度建议"}。';
  const user = [
    `核心主题：${input.topic.trim()}`,
    input.category ? `分类：${input.category}` : "",
    input.track ? `赛道/对标：${input.track}` : "",
    input.notes ? `参考线索/爆点：${input.notes}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const raw = await askWechatModel(sys, user, 1200, 0.7);
  const cleanedRaw = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  try {
    const parsed = titleCandidatesSchema.parse(parseAiJson<unknown>(cleanedRaw));
    return {
      titles: parsed.titles.slice(0, 4),
      angleSummary: parsed.angleSummary ?? "",
    };
  } catch {
    const lines = cleanedRaw
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*\d.、]+\s*/, "").trim())
      .filter(
        (l) =>
          l.length >= 6 &&
          l.length <= 60 &&
          !l.startsWith("{") &&
          !l.startsWith("```") &&
          !l.includes("思考过程") &&
          /[\u4e00-\u9fa5]/.test(l),
      )
      .slice(0, 4);
    if (lines.length === 0) {
      throw new Error("模型未返回有效的候选标题，请检查模型配置后重试。");
    }
    return { titles: lines, angleSummary: "" };
  }
}

export function formatGroundedFactsText(items: WebSearchItem[], fetchedAt?: string): string {
  if (items.length === 0) return "";
  const lines = items.slice(0, 6).map((item, idx) => {
    const snip = item.snippet ? ` | 摘要：${item.snippet}` : "";
    return `[${idx + 1}] ${item.title}（来源：${item.source}，链接：${item.url}）${snip}`;
  });
  return `【全网实时检索事实${fetchedAt ? ` · ${fetchedAt}` : ""}】\n${lines.join("\n")}`;
}

export async function fetchGroundedWebFacts(query: string): Promise<{
  query: string;
  contextText: string;
  items: WebSearchItem[];
  fetchedAt: string;
  message: string;
}> {
  const clean = query.trim();
  if (!clean) {
    return { query: "", contextText: "", items: [], fetchedAt: "", message: "" };
  }
  try {
    const res = await webSearchCreator(clean);
    const items = (res.items ?? []).slice(0, 6);
    return {
      query: clean,
      contextText: formatGroundedFactsText(items, res.fetchedAt),
      items,
      fetchedAt: res.fetchedAt || "",
      message: res.message || "",
    };
  } catch (err) {
    return {
      query: clean,
      contextText: "",
      items: [],
      fetchedAt: "",
      message: err instanceof Error ? err.message : "联网检索失败，将仅基于当前输入生成。",
    };
  }
}

const FACTUAL_GROUNDING_RULE =
  "【实事求是铁律】1) 优先依据用户提供的素材与「全网实时检索事实（含正文摘录）」展开，明确区分已证实信息与分析推论；" +
  "2) 严禁编造未在素材或检索结果中出现的具体金额、百分比、财报数字、ROI 数据，也严禁虚构“某创始人跟我聊过/我亲测”等个人经历，也不要写“下面这段是场景推演”；" +
  "3) 缺少某项具体数据时，直接围绕已检索到的真实公司、公开报道细节与行业机制展开分析；" +
  "4) 检索结果中若混入与核心话题无关的同名影视剧剧情、广告或杂音，必须果断剔除，只采信与事件主体直接相关的真实报道。";

export async function generateWechatOutline(input: {
  title: string;
  topic: string;
  notes?: string;
  groundedFacts?: string;
}): Promise<WechatOutlineNode[]> {
  const sys =
    "你是资深非虚构与商业观察专栏主编。根据确定的标题、核心素材与检索到的真实资讯（含正文摘录），" +
    "按题材自动选择最有阅读张力的 3 段式叙事结构（例如：事件切口与关键细节复盘 → 行业利益账本与深层反差 → 正在发生的分化与判断）。" +
    "严禁套用“痛点切入/机制拆解/行动清单”八股文，也不要编造虚构场景推演；每段要点必须锚定具体事件、机构/人物或已证实事实。" +
    FACTUAL_GROUNDING_RULE +
    '严格输出 JSON：{"sections":[{"title":"小节标题（有画面感或观点锋芒，避免说明书腔）","points":["具体事实论据或细节1","细节2"]}]}。';
  const user = [
    `确定标题：${input.title}`,
    `创作主题：${input.topic}`,
    `参考线索：${input.notes || "无"}`,
    input.groundedFacts ? `\n${input.groundedFacts}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const raw = await askWechatModel(sys, user, 1200, 0.45);
  const parsed = outlineSchema.parse(parseAiJson<unknown>(raw));
  return parsed.sections.map((sec, idx) => ({
    id: `sec-${Date.now().toString(36)}-${idx + 1}`,
    title: sec.title,
    points: sec.points,
  }));
}

export async function generateWechatArticleBody(input: {
  title: string;
  subtitle?: string;
  outline: WechatOutlineNode[];
  notes?: string;
  groundedFacts?: string;
  targetWords?: number;
}): Promise<{ body: string; deai: GaorenDeaiResult }> {
  const words = Math.max(1800, input.targetWords ?? 2000);
  const outlineText = input.outline
    .map((sec, idx) => `${idx + 1}. ${sec.title}\n${sec.points.map((p) => `   - ${p}`).join("\n")}`)
    .join("\n");

  const sys =
    "你是资深非虚构商业与科技专栏主笔，行文兼具《晚点 LatePost》的事实密度与老练的口语质感。" +
    FACTUAL_GROUNDING_RULE +
    "写作铁律：1) 篇幅必须扎实饱满（不少于 1800 字），每个小节用具体事件时间线、真实公司/人物细节、机制拆解和行业数据撑满，绝不写成几百字的提纲式短评；" +
    "2) 开篇前 150 字直接从具体时间、真实公司/人物细节或反常识事实切入，禁止空泛抒情或宏观套话；" +
    "3) 绝对禁用“说白了、说穿了、先说结论、其实、赋能、抓手、闭环、底层逻辑、颗粒度、对齐、全链路、本质上、归根结底、换句话说、核心是、关键在于、这意味着、效果不错、大幅提升”；" +
    "4) 拒绝“不是……而是……”对立翻案腔，少用连续破折号（——）和感叹号，不写“行动清单”“场景推演”等 AI 说明书式标题；" +
    "5) 严格依据大纲逐段展开，用 Markdown `### 小标题` 分段，结尾给出克制、有余韵的判断，不输出前言或寒暄。";
  const user =
    `文章标题：${input.title}\n` +
    (input.subtitle ? `导语摘要：${input.subtitle}\n` : "") +
    `目标字数：约 ${words} 字\n` +
    (input.notes ? `背景参考：${input.notes}\n` : "") +
    (input.groundedFacts ? `\n${input.groundedFacts}\n` : "") +
    `\n请按以下已确认大纲撰写完整正文：\n${outlineText}`;

  const rawBody = await askWechatModel(sys, user, 4096, 0.55);
  let cleanedRaw = rawBody.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!cleanedRaw) {
    throw new Error("模型返回正文为空，请检查模型连接后重试。");
  }
  const nonSpaceLen = cleanedRaw.replace(/\s+/g, "").length;
  if (nonSpaceLen < Math.floor(words * 0.65)) {
    try {
      const expanded = await askWechatModel(
        sys,
        `以下初稿目前只有约 ${nonSpaceLen} 字，明显短于目标 ${words} 字。请在保持原有事实、段落结构与克制口吻的前提下，用更扎实的事件细节、前后对比与行业事实把每段写透（扩充至约 ${words} 字），不要注水说废话，直接输出完整正文：\n\n${cleanedRaw}`,
        4096,
        0.5,
      );
      const cleanExpanded = expanded.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
      if (cleanExpanded.replace(/\s+/g, "").length > nonSpaceLen) {
        cleanedRaw = cleanExpanded;
      }
    } catch {
      // 扩写失败不阻断初稿返回
    }
  }
  const deai = await gaorenDeaiClean({ content: cleanedRaw, useModel: false });
  return {
    body: deai.content || cleanedRaw,
    deai,
  };
}

export async function generateWechatHanddrawnIllustrations(input: {
  title: string;
  draft: string;
  maxImages?: number;
}): Promise<{ heading: string; imagePath: string }[]> {
  const headings = input.draft
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith("###"))
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .filter(Boolean);
  const targets = (headings.length > 0 ? headings : [input.title]).slice(0, input.maxImages ?? 2);
  const tasks = targets.map(async (heading) => {
    const prompt =
      `极简法式手绘水墨线描插画，暖米白手账纸背景与大面积纯净留白，点缀克制的朱砂红与靛蓝水彩笔触，` +
      `用隐喻性的手绘场景表达商业/科技专栏小节「${heading}」（文章主题：${input.title}）。` +
      `构图干净高级，禁止画面中出现任何文字、水印、英文乱码或边框。`;
    const submitted = await saiosRpc<{ ids?: string[]; items?: { error?: string | null }[]; message?: string }>(
      "submit_job",
      {
        payload: {
          prompt,
          ratio: "4:3",
          longEdge: 1024,
          count: 1,
        },
      },
    );
    const jobId = submitted.ids?.[0];
    if (!jobId) return null;

    const deadline = Date.now() + 65_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1800));
      const job = (await queryJobsByIds([jobId])).get(jobId);
      if (!job) break;
      if (job.status === "完成" && job.resultPath) {
        return { heading, imagePath: job.resultPath };
      }
      if (job.status === "失败" || job.status === "已取消") break;
    }
    return null;
  });

  const settled = await Promise.all(tasks);
  return settled.filter((item): item is { heading: string; imagePath: string } => Boolean(item));
}

export function insertIllustrationsIntoMarkdown(
  draft: string,
  illustrations: { heading: string; imagePath: string }[],
): string {
  if (illustrations.length === 0) return draft;
  const lines = draft.split(/\r?\n/);
  const used = new Set<number>();
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    out.push(line);
    if (!line.trim().startsWith("###")) continue;
    const hText = line.replace(/^#+\s*/, "").trim();
    const matchIdx = illustrations.findIndex(
      (item, idx) => !used.has(idx) && (item.heading === hText || hText.includes(item.heading)),
    );
    if (matchIdx >= 0) {
      used.add(matchIdx);
      const item = illustrations[matchIdx]!;
      // 跳过紧随小标题后的空行，避免重复图片
      const nextLine = lines[i + 1] ?? "";
      if (!nextLine.trim().startsWith("![")) {
        out.push("", `![手绘插图：${item.heading}](${item.imagePath})`);
      }
    }
  }

  // 若未命中任何小标题（例如无 ### 结构），插入文首
  const remaining = illustrations.filter((_, idx) => !used.has(idx));
  if (remaining.length > 0) {
    const prefix = remaining.map((item) => `![手绘插图：${item.heading}](${item.imagePath})`).join("\n\n");
    return `${prefix}\n\n${out.join("\n")}`;
  }
  return out.join("\n");
}

export function buildXiaohongshuHandoffPayload(input: {
  title: string;
  draft: string;
  topic?: string;
}): { title: string; body: string } {
  const cleanTitle = input.title.replace(/[？?！!：:]+$/, "").trim();
  const xhsTitle = cleanTitle.length <= 20 ? cleanTitle : cleanTitle.slice(0, 20);
  const paragraphs = input.draft
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.replace(/^#+\s*/gm, "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim())
    .filter((p) => p.length >= 20)
    .slice(0, 4);
  const tagBase = (input.topic || input.title).replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, "").slice(0, 8);
  const tags = ["#内容创作", "#职场观察", "#人工智能", tagBase ? `#${tagBase}` : "#深度思考"].join(" ");
  const body = `${paragraphs.join("\n\n").slice(0, 750)}\n\n${tags}`.trim();
  return { title: xhsTitle || "今日观察笔记", body };
}

export function handoffArticleToHandraw(payload: { title: string; article: string }): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      HANDRAW_ARTICLE_HANDOFF_KEY,
      JSON.stringify({
        title: payload.title,
        article: payload.article,
        createdAt: Date.now(),
      }),
    );
  } catch {
    // 忽略存储满异常，用户仍可通过复制粘贴迁移。
  }
}

export function consumeHandrawArticleHandoff(): { title: string; article: string } | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(HANDRAW_ARTICLE_HANDOFF_KEY);
    if (!raw) return null;
    localStorage.removeItem(HANDRAW_ARTICLE_HANDOFF_KEY);
    const parsed = JSON.parse(raw) as { title?: string; article?: string };
    if (!parsed || typeof parsed.article !== "string") return null;
    return {
      title: typeof parsed.title === "string" ? parsed.title : "",
      article: parsed.article,
    };
  } catch {
    return null;
  }
}
