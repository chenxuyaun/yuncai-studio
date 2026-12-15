/**
 * 跨平台防重复原创度守卫（4-gram Jaccard + 序列相似度 + AI 差异化改写）。
 * 借鉴自 lukaizj/gzh-article-pipeline (`check_rewrite_similarity.py`) 的核心数学机制，
 * 在分发到小红书与微信公众号时，避免直接复制同一套文本引发平台去重/限流。
 */

import { chatComplete } from "../../lib/api-chat";

export const DEFAULT_SIMILARITY_THRESHOLD = 0.6;

export interface RewriteSimilarityReport {
  /** 序列连续相似度（0..1，近似 difflib SequenceMatcher） */
  sequenceSimilarity: number;
  /** 4-gram 字符切片 Jaccard 相似度（0..1） */
  fourGramJaccard: number;
  /** 4-gram 包含度（target 中有多少 4-gram 直接来自 source） */
  fourGramContainment: number;
  /** 综合最大相似度 = max(sequenceSimilarity, fourGramJaccard, fourGramContainment) */
  maxSimilarity: number;
  /** 是否超出阈值（true 表示需要差异化改写） */
  needsRewrite: boolean;
  /** 本次比较使用的阈值 */
  threshold: number;
  /** 供界面提示的一句话诊断 */
  summary: string;
}

/** 剥离 HTML 标签、Markdown 语法、URL 与空白符，提取可比纯文本 */
export function stripPlainArticleText(raw: string): string {
  return String(raw || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/[^\s)>\]]+/gi, " ")
    .replace(/`{1,3}[^`]*`{1,3}/g, " ")
    .replace(/[#>*_~\-[\]()]/g, " ")
    .replace(/\s+/g, "")
    .trim();
}

function buildCharNgrams(text: string, n = 4): Set<string> {
  const grams = new Set<string>();
  const chars = Array.from(text);
  if (chars.length < n) {
    if (chars.length > 0) grams.add(chars.join(""));
    return grams;
  }
  for (let i = 0; i <= chars.length - n; i += 1) {
    grams.add(chars.slice(i, i + n).join(""));
  }
  return grams;
}

/**
 * 轻量字符双字切片 + LCS 顺序对齐相似度（运行于千字级中文 < 2ms）。
 * 避免 O(N*M) 大矩阵内存分配，用单行滚动 DP 计算受限长度序列相似度。
 */
function computeSequenceSimilarity(a: string, b: string): number {
  const charsA = Array.from(a).slice(0, 1400);
  const charsB = Array.from(b).slice(0, 1400);
  const n = charsA.length;
  const m = charsB.length;
  if (n === 0 || m === 0) return 0;

  let prev = new Uint16Array(m + 1);
  let curr = new Uint16Array(m + 1);
  for (let i = 1; i <= n; i += 1) {
    const chA = charsA[i - 1];
    curr.fill(0);
    for (let j = 1; j <= m; j += 1) {
      if (chA === charsB[j - 1]) {
        curr[j] = prev[j - 1] + 1;
      } else {
        const up = prev[j];
        const left = curr[j - 1];
        curr[j] = up >= left ? up : left;
      }
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }
  const lcs = prev[m];
  return Number(((2 * lcs) / (n + m)).toFixed(4));
}

/**
 * 计算两篇文案的 4-gram Jaccard、包含度与序列相似度。
 * 默认阈值 0.60：任一指标超过 60% 即建议做跨平台结构重构与差异化改写。
 */
export function computeRewriteSimilarity(
  sourceText: string,
  targetText: string,
  threshold = DEFAULT_SIMILARITY_THRESHOLD,
): RewriteSimilarityReport {
  const sClean = stripPlainArticleText(sourceText);
  const tClean = stripPlainArticleText(targetText);
  if (!sClean || !tClean) {
    return {
      sequenceSimilarity: 0,
      fourGramJaccard: 0,
      fourGramContainment: 0,
      maxSimilarity: 0,
      needsRewrite: false,
      threshold,
      summary: "待比对文本为空，暂无法计算跨平台重复度。",
    };
  }

  const s4 = buildCharNgrams(sClean, 4);
  const t4 = buildCharNgrams(tClean, 4);
  let intersect = 0;
  for (const g of t4) {
    if (s4.has(g)) intersect += 1;
  }
  const unionSize = s4.size + t4.size - intersect;
  const fourGramJaccard = unionSize > 0 ? Number((intersect / unionSize).toFixed(4)) : 0;
  const fourGramContainment = t4.size > 0 ? Number((intersect / t4.size).toFixed(4)) : 0;
  const sequenceSimilarity = computeSequenceSimilarity(sClean, tClean);
  const maxSimilarity = Number(
    Math.max(sequenceSimilarity, fourGramJaccard, fourGramContainment).toFixed(4),
  );
  const needsRewrite = maxSimilarity > threshold;
  const pct = Math.round(maxSimilarity * 100);

  const summary = needsRewrite
    ? `双平台重合度偏高（${pct}% > ${Math.round(threshold * 100)}%），建议做「叙事视角与句式重构」后再发小红书`
    : `原创差异度达标（重合度 ${pct}% <= ${Math.round(threshold * 100)}%），可安全分发`;

  return {
    sequenceSimilarity,
    fourGramJaccard,
    fourGramContainment,
    maxSimilarity,
    needsRewrite,
    threshold,
    summary,
  };
}

export interface CrossPlatformRewriteResult {
  title: string;
  body: string;
  beforeReport: RewriteSimilarityReport;
  afterReport: RewriteSimilarityReport;
  engine: "llm" | "local-fallback";
}

function parseJsonObjectLoose(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function localRestructureXhsCopy(
  currentTitle: string,
  currentBody: string,
  topic: string,
): { title: string; body: string } {
  const lines = currentBody
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const bullets = lines.slice(0, 6).map((line, idx) => {
    const clean = line.replace(/^[0-9.\-•、\s]+/, "");
    return `0${idx + 1}｜${clean}`;
  });
  const restructuredBody = [
    `实话讲，做「${topic || "这件事"}」最容易踩的坑，往往不是方法不对，而是顺序搞反了。`,
    "",
    ...bullets,
    "",
    "先收藏这条清单，回头对照着走一遍，评论区聊聊你卡在哪一步。",
  ]
    .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
    .join("\n");
  return {
    title: currentTitle.trim().slice(0, 20) || `${topic.slice(0, 14)}避坑清单`,
    body: restructuredBody,
  };
}

/**
 * 调用对话模型将小红书文案按「反常识切口 + 短句清单 + 评论互动结尾」进行彻底句式重构，
 * 保留全部数字、人名、地名与核心事实，使公众号长文与小红书笔记相似度降至 0.60 以下。
 */
export async function rewriteXhsPostForOriginality(params: {
  wechatReferenceText: string;
  currentXhsTitle: string;
  currentXhsBody: string;
  topic: string;
  threshold?: number;
}): Promise<CrossPlatformRewriteResult> {
  const threshold = params.threshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  const beforeReport = computeRewriteSimilarity(
    params.wechatReferenceText,
    [params.currentXhsTitle, params.currentXhsBody].join("\n"),
    threshold,
  );

  const systemPrompt = [
    "你是资深小红书与公众号双平台内容主理人，负责把公众号长文改写成完全不同叙事结构的独立小红书笔记。",
    "严格规则：",
    "1. 不得沿用公众号的段落顺序、连接词或原句套话；请改为「第一人称实感吐槽 / 踩坑清单 / 短句对照」风格。",
    "2. 保留所有真实数字、人名、地名、产品规格与结论事实，禁止编造新数字或虚构案例。",
    "3. 小红书标题 <= 20 字，前 15 字包含核心钩子；正文每段不超过 3 句，结尾附 1 句自然提问引导评论。",
    "4. 必须返回严格 JSON：{\"title\": \"...\", \"body\": \"...\"}，不要输出多余说明。",
  ].join("\n");

  const userPrompt = [
    `主题：${params.topic || "实用分享"}`,
    `当前重合度：${Math.round(beforeReport.maxSimilarity * 100)}%（目标 <= ${Math.round(threshold * 100)}%）`,
    "",
    "【公众号长文（去重参照，请彻底重组句式与结构，不要照抄原句）】",
    params.wechatReferenceText.slice(0, 2600),
    "",
    "【当前小红书文案】",
    `标题：${params.currentXhsTitle}`,
    params.currentXhsBody.slice(0, 1400),
  ].join("\n");

  try {
    let bestTitle = params.currentXhsTitle;
    let bestBody = "";
    let bestReport = beforeReport;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const attemptPrompt =
        attempt === 0
          ? userPrompt
          : [
              userPrompt,
              "",
              `上一轮改写后重合度仍为 ${Math.round(bestReport.maxSimilarity * 100)}%，请彻底换用不同短句与叙事人称（例如先讲结论再倒叙清单），严格低于 ${Math.round(threshold * 100)}%。`,
            ].join("\n");
      const reply = await chatComplete(attemptPrompt, systemPrompt, {
        tier: "balanced",
        temperature: attempt === 0 ? 0.45 : 0.65,
        maxTokens: 1400,
      });
      const parsed = reply?.text ? parseJsonObjectLoose(reply.text) : null;
      const nextTitle =
        typeof parsed?.title === "string" && parsed.title.trim().length > 0
          ? parsed.title.trim()
          : params.currentXhsTitle;
      const nextBody =
        typeof parsed?.body === "string" && parsed.body.trim().length >= 30
          ? parsed.body.trim()
          : "";
      if (!nextBody) break;

      const report = computeRewriteSimilarity(
        params.wechatReferenceText,
        [nextTitle, nextBody].join("\n"),
        threshold,
      );
      if (!bestBody || report.maxSimilarity < bestReport.maxSimilarity) {
        bestTitle = nextTitle;
        bestBody = nextBody;
        bestReport = report;
      }
      if (!report.needsRewrite) break;
    }

    if (bestBody) {
      return {
        title: bestTitle,
        body: bestBody,
        beforeReport,
        afterReport: bestReport,
        engine: "llm",
      };
    }
  } catch {
    // 模型不可用或未配置密钥时降级到本地句式重构
  }

  const fallback = localRestructureXhsCopy(
    params.currentXhsTitle,
    params.currentXhsBody,
    params.topic,
  );
  const afterReport = computeRewriteSimilarity(
    params.wechatReferenceText,
    [fallback.title, fallback.body].join("\n"),
    threshold,
  );
  return {
    title: fallback.title,
    body: fallback.body,
    beforeReport,
    afterReport,
    engine: "local-fallback",
  };
}
