/**
 * Creation ADE 自动审稿质检器（借鉴 Traycer Agent Peer-Review + Vibe Kanban Inline Review）。
 * 零额外 API 成本、毫秒级执行：从 开头钩子力 / 去 AI 味纯净度 / 事实信息密度 / 平台合规安全 四个维度打分并给可操作建议。
 */
import { BUILTIN_COMPLIANCE_RULES } from "../creator-flow/compliance-checker";
import type { TopicResearchItem } from "../creator-flow/script-planner";

export interface CriticDimension {
  id: "hook" | "deslop" | "density" | "compliance";
  label: string;
  score: number; // 0..25
  maxScore: 25;
  status: "good" | "warn" | "bad";
  note: string;
}

export interface ScriptCriticReport {
  overallScore: number; // 0..100
  grade: "S" | "A" | "B" | "C";
  dimensions: CriticDimension[];
  flaggedWords: string[];
  suggestions: string[];
}

const RESIDUAL_AI_CLICHES = [
  "的背后是",
  "情绪出口",
  "真正改变的是",
  "值得注意的是",
  "不得不说",
  "归根结底",
  "总而言之",
  "综上所述",
  "赋能",
  "闭环",
  "底层逻辑",
  "建议收藏",
  "赶紧抄作业",
  "引发广泛关注",
  "令人深思",
];

function statusFromScore(score: number): "good" | "warn" | "bad" {
  if (score >= 20) return "good";
  if (score >= 13) return "warn";
  return "bad";
}

export interface TitleAuditReport {
  score: number;
  head15AnchorScore: number;
  passed: boolean;
  issues: string[];
}

const EMPTY_CLICKBAIT_WORDS = [
  "震惊",
  "揭秘",
  "不看后悔",
  "封神了",
  "逆天了",
  "天塌了",
  "颠覆认知",
  "细思极恐",
  "惊呆了",
  "吓尿了",
];

const RHETORICAL_TEMPLATE_PATTERN = /.{4,18}[？?].{1,14}(?:换|装|用|试试|直接)/;

/**
 * 标题前 15 字独立锚点与反套路门禁（借鉴 gzh-article-pipeline validate_article.py）。
 */
export function evaluateEditorialTitle(rawTitle: string): TitleAuditReport {
  const title = (rawTitle || "").trim();
  if (!title) {
    return { score: 0, head15AnchorScore: 0, passed: false, issues: ["标题为空"] };
  }

  const issues: string[] = [];
  let score = 60;
  const charLen = Array.from(title).length;
  const head15 = Array.from(title).slice(0, 15).join("");

  if (charLen > 26) {
    score -= 18;
    issues.push(`标题偏长（${charLen} 字，建议 ≤26 字以便移动端完整折行）`);
  } else if (charLen < 6) {
    score -= 15;
    issues.push("标题过短，缺乏信息锚点");
  } else {
    score += 15;
  }

  // 前 15 字独立信息锚点检查（包含数字/对比词/具象日常或专业实体，不靠后半句兜底）
  let head15Score = 10;
  if (/\d+/.test(head15)) head15Score += 10;
  if (/[：:—–|｜]|vs|VS|不是|而是|却|别再|实测|对比|拆解|为什么/.test(head15)) {
    head15Score += 10;
  }
  if (/[\u4e00-\u9fff]{3,}/.test(head15)) head15Score += 5;
  score += Math.min(25, head15Score - 10);
  if (head15Score < 20) {
    issues.push("标题前 15 字缺少具体数字或冲突锚点，信息流截断后易平淡");
  }

  const hitBait = EMPTY_CLICKBAIT_WORDS.filter((w) => title.includes(w));
  if (hitBait.length > 0) {
    score -= hitBait.length * 15;
    issues.push(`含空洞标题党词（${hitBait.join("、")}），建议改为具体事实或实测判断`);
  }
  if (RHETORICAL_TEMPLATE_PATTERN.test(title)) {
    score -= 14;
    issues.push("命中高疲劳反问模板（如「…？换/用这款…」），建议改为直接结论或第一人称实测");
  }

  const clamped = Math.max(0, Math.min(100, score));
  return {
    score: clamped,
    head15AnchorScore: head15Score,
    passed: clamped >= 75 && issues.length === 0,
    issues,
  };
}

export function evaluateScriptQuality(input: {
  article: string;
  researchFacts?: TopicResearchItem[];
  extraForbiddenWords?: string[];
}): ScriptCriticReport {
  const text = (input.article || "").trim();
  const flaggedWords = new Set<string>();
  const suggestions: string[] = [];

  if (!text) {
    return {
      overallScore: 0,
      grade: "C",
      dimensions: [
        { id: "hook", label: "3秒钩子", score: 0, maxScore: 25, status: "bad", note: "正文为空" },
        { id: "deslop", label: "去AI味", score: 0, maxScore: 25, status: "bad", note: "正文为空" },
        { id: "density", label: "事实密度", score: 0, maxScore: 25, status: "bad", note: "正文为空" },
        { id: "compliance", label: "合规安全", score: 25, maxScore: 25, status: "good", note: "未检出风险词" },
      ],
      flaggedWords: [],
      suggestions: ["请先运行 4 步采编生成口播初稿，或手工输入正文。"],
    };
  }

  // 1. 开头 3 秒钩子力（前 45 字）
  const opening = text.slice(0, 45);
  let hookScore = 12;
  const hasConcreteNum = /\d+/.test(opening);
  const hasContrastOrConflict = /[？?！!]|却|但|没想到|其实|别再|不是|反而|突然/.test(opening);
  const hasBoringOpen = /^(大家好|今天我们来|随着|近年来|众所周知)/.test(opening);
  if (hasConcreteNum) hookScore += 6;
  if (hasContrastOrConflict) hookScore += 6;
  if (opening.length >= 18) hookScore += 2;
  if (hasBoringOpen) {
    hookScore -= 8;
    suggestions.push("开头避免「大家好/随着/近年来」式套话，建议直接用具体数字或反常识画面切入。");
  } else if (!hasConcreteNum && !hasContrastOrConflict) {
    suggestions.push("前 3 秒钩子偏平，可加入一个具体数字、地点或反差细节拉住完播率。");
  }
  hookScore = Math.max(0, Math.min(25, hookScore));

  // 2. 去 AI 味纯净度
  const hitCliches = RESIDUAL_AI_CLICHES.filter((w) => text.includes(w));
  hitCliches.forEach((w) => flaggedWords.add(w));
  const sentences = text.split(/[。！？!?\n]+/).map((s) => s.trim()).filter(Boolean);
  const repetitiveTransitions = (text.match(/不仅如此|与此同时|换句话说|更重要的是/g) ?? []).length;

  // 移动端短段与前 250 字防技术黑话堆砌/早泄检查
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const longParas = paragraphs.filter((p) => p.length > 105);
  const opening250 = text.slice(0, 250);
  const coldJargonMatches = opening250.match(/\b(?:API|SDK|Docker|JSON|CLI|Kubernetes|YAML|Webhook)\b/gi) ?? [];
  const spoilerDumpPenalty = coldJargonMatches.length >= 4 ? 3 : 0;

  let deslopScore =
    25 - hitCliches.length * 5 - repetitiveTransitions * 3 - (longParas.length > 0 ? 1 : 0) - spoilerDumpPenalty;
  deslopScore = Math.max(0, Math.min(25, deslopScore));
  if (hitCliches.length > 0) {
    suggestions.push(`检测到残余 AI 套话（${hitCliches.slice(0, 3).join("、")}），建议点「160 去 AI 味精修」或手工删改。`);
  }
  if (longParas.length > 0) {
    suggestions.push(`存在 ${longParas.length} 段超过 105 字的长段落，建议拆为 2–3 行手机短段保完读率。`);
  }
  if (spoilerDumpPenalty > 0) {
    suggestions.push("前 250 字出现密集纯技术名词，建议先交代读者切身痛点再展开技术实现。");
  }

  // 3. 信息密度与事实锚点
  const numMatches = text.match(/\d+(?:\.\d+)?(?:[%万亿元天年小时分钟秒米公里℃度个次家条]?)/g) ?? [];
  const hasResearch = (input.researchFacts?.length ?? 0) > 0;
  let densityScore = 10;
  if (text.length >= 120 && text.length <= 420) densityScore += 5;
  else if (text.length < 90) {
    densityScore -= 4;
    suggestions.push("正文偏短（不足 90 字），建议补充 1–2 个具体现实案例以支撑 30–50 秒节奏。");
  }
  if (numMatches.length >= 2) densityScore += 5;
  else if (numMatches.length === 1) densityScore += 2;
  else suggestions.push("缺少具体数字或时间锚点，容易显得空泛。");
  if (hasResearch) densityScore += 5;
  else if (sentences.length >= 5) densityScore += 2;
  densityScore = Math.max(0, Math.min(25, densityScore));

  // 4. 平台合规安全（复用 BUILTIN_COMPLIANCE_RULES + 频道自定义禁词）
  const complianceHits: string[] = [];
  for (const rule of BUILTIN_COMPLIANCE_RULES) {
    if (text.includes(rule.word)) {
      complianceHits.push(rule.word);
      flaggedWords.add(rule.word);
    }
  }
  const extraHits: string[] = [];
  for (const word of input.extraForbiddenWords ?? []) {
    const clean = word.trim();
    if (clean && text.includes(clean)) {
      extraHits.push(clean);
      flaggedWords.add(clean);
    }
  }
  let complianceScore = 25 - complianceHits.length * 7 - extraHits.length * 4;
  complianceScore = Math.max(0, Math.min(25, complianceScore));
  if (complianceHits.length > 0) {
    suggestions.push(`命中平台高危限流词（${complianceHits.slice(0, 3).join("、")}），发版前请替换。`);
  }
  if (extraHits.length > 0) {
    suggestions.push(`命中频道自定义禁用词（${extraHits.slice(0, 3).join("、")}），请按频道宪法调整。`);
  }

  const overallScore = hookScore + deslopScore + densityScore + complianceScore;
  const grade: ScriptCriticReport["grade"] =
    overallScore >= 88 ? "S" : overallScore >= 75 ? "A" : overallScore >= 60 ? "B" : "C";

  return {
    overallScore,
    grade,
    dimensions: [
      {
        id: "hook",
        label: "3秒钩子",
        score: hookScore,
        maxScore: 25,
        status: statusFromScore(hookScore),
        note: hasBoringOpen ? "套话开场" : hasConcreteNum || hasContrastOrConflict ? "开场有抓手" : "开场偏平",
      },
      {
        id: "deslop",
        label: "去AI味",
        score: deslopScore,
        maxScore: 25,
        status: statusFromScore(deslopScore),
        note: hitCliches.length === 0 ? "人话自然" : `残余 ${hitCliches.length} 处套话`,
      },
      {
        id: "density",
        label: "事实密度",
        score: densityScore,
        maxScore: 25,
        status: statusFromScore(densityScore),
        note: hasResearch ? `有查证 · ${numMatches.length} 处数据` : `${numMatches.length} 处具体细节`,
      },
      {
        id: "compliance",
        label: "合规安全",
        score: complianceScore,
        maxScore: 25,
        status: statusFromScore(complianceScore),
        note: complianceHits.length + extraHits.length === 0 ? "无风险词" : `命中 ${complianceHits.length + extraHits.length} 词`,
      },
    ],
    flaggedWords: Array.from(flaggedWords),
    suggestions,
  };
}
