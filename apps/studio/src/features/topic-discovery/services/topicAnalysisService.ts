import { chatComplete } from "../../../lib/api-chat";
import { inTauri } from "../../../lib/api-base";
import type { Topic, TopicAnalysis } from "../types/topic";

function extractJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  if (start < 0) return null;
  const end = candidate.lastIndexOf("}");
  if (end > start) {
    try {
      const obj = JSON.parse(candidate.slice(start, end + 1));
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        return obj as Record<string, unknown>;
      }
    } catch {
      // Fall through to truncated-JSON repair below.
    }
  }

  // 当模型输出因 token 上限在末尾截断时，尝试按最后一个完整键值/数组项闭合 JSON。
  const slice = candidate.slice(start);
  const attempts: string[] = [];
  for (let i = slice.length; i > 20; i -= 1) {
    const ch = slice[i - 1];
    if (ch === "]" || ch === '"' || ch === "}") {
      const prefix = slice.slice(0, i).replace(/,\s*$/, "");
      attempts.push(`${prefix}}`, `${prefix}]}`);
      if (attempts.length >= 24) break;
    }
  }
  for (const attempt of attempts) {
    try {
      const obj = JSON.parse(attempt);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        return obj as Record<string, unknown>;
      }
    } catch {
      // continue trying
    }
  }
  return null;
}

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item ?? "").trim())
    .filter(Boolean)
    .slice(0, 6);
}

/**
 * 真实调用云章对话模型拆解选题。
 * 严格约束：未配置对话模型或在浏览器预览无法调用时如实抛错，绝不伪装成 AI 实时分析。
 */
export async function analyzeTopicWithAI(topic: Topic): Promise<TopicAnalysis> {
  if (!inTauri) {
    throw new Error("AI 实时选题拆解需要在云章桌面端运行（并先在「系统设置 → 模型中心」配置对话模型）");
  }

  const systemPrompt = [
    "你是资深抖音/小红书短视频爆款分析师。只输出一个紧凑合法 JSON（不要 Markdown 代码块和多余解释，总字数控制在 260 字以内，每条简明扼要）：",
    '{"titleAnalysis":"一句话分析标题点击欲","hookAnalysis":"一句话分析前3秒钩子并给替代钩子","audiencePainPoints":["痛点1","痛点2","痛点3"],"contentStructure":["0-3s 钩子","3-10s 痛点","10-20s 干货","20-25s 互动"],"engagementReasons":["高藏赞原因1","原因2"],"creativeAngles":["可复用角度1","角度2"],"originalitySuggestions":["二创去重建议1","建议2"]}',
  ].join("\n");

  const userPrompt = [
    `选题标题：${topic.title}`,
    `内容切入摘要：${topic.summary}`,
    `开头钩子：${topic.hook}`,
    `所属领域：${topic.category}`,
    `来源平台：${topic.platform === "douyin" ? "抖音" : "小红书"}`,
    topic.originalUrl ? `参考链接：${topic.originalUrl}` : "",
    topic.notes ? `创作者备注：${topic.notes}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const reply = await chatComplete(userPrompt, systemPrompt, { tier: "strong", temperature: 0.3 });
  if (!reply || !reply.text.trim()) {
    throw new Error("未检测到可用的对话模型服务，请前往「系统设置 → 模型中心」配置默认对话模型后重试");
  }

  const obj = extractJson(reply.text);
  if (!obj) {
    throw new Error("模型返回格式未能解析为结构化拆解结果，请点击「重试分析」");
  }

  const titleAnalysis = String(obj.titleAnalysis ?? "").trim();
  const hookAnalysis = String(obj.hookAnalysis ?? "").trim();
  const audiencePainPoints = toStringList(obj.audiencePainPoints);
  const contentStructure = toStringList(obj.contentStructure);
  const engagementReasons = toStringList(obj.engagementReasons);
  const creativeAngles = toStringList(obj.creativeAngles);
  const originalitySuggestions = toStringList(obj.originalitySuggestions);

  if (!titleAnalysis && !hookAnalysis && audiencePainPoints.length === 0) {
    throw new Error("AI 拆解返回内容不完整，请点击「重试分析」");
  }

  return {
    titleAnalysis: titleAnalysis || "标题切中受众痛点，建议保留核心反差与具体数字。",
    hookAnalysis: hookAnalysis || "建议前 3 秒直接抛出反常识结果或最痛场景。",
    audiencePainPoints,
    contentStructure,
    engagementReasons,
    creativeAngles,
    originalitySuggestions,
    source: "real-ai",
    model: reply.model,
    analyzedAt: Date.now(),
  };
}

export function formatAnalysisAsMarkdown(topic: Topic, analysis: TopicAnalysis): string {
  return [
    `# 选题拆解：${topic.title}`,
    `- 平台：${topic.platform === "douyin" ? "抖音" : "小红书"} · 领域：${topic.category}`,
    analysis.model ? `- 分析模型：${analysis.model}` : "",
    "",
    `## 1. 标题吸引力分析`,
    analysis.titleAnalysis,
    "",
    `## 2. 前 3 秒钩子分析`,
    analysis.hookAnalysis,
    "",
    `## 3. 用户核心痛点`,
    ...analysis.audiencePainPoints.map((item, i) => `${i + 1}. ${item}`),
    "",
    `## 4. 内容结构拆解`,
    ...analysis.contentStructure.map((item, i) => `${i + 1}. ${item}`),
    "",
    `## 5. 互动与传播原因`,
    ...analysis.engagementReasons.map((item, i) => `${i + 1}. ${item}`),
    "",
    `## 6. 可复用创作角度`,
    ...analysis.creativeAngles.map((item, i) => `${i + 1}. ${item}`),
    "",
    `## 7. 原创改编建议`,
    ...analysis.originalitySuggestions.map((item, i) => `${i + 1}. ${item}`),
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}
