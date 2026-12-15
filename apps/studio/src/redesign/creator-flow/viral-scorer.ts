import type { ComplianceReport } from "./compliance-checker";
import type { CreatorContentPlan } from "./script-planner";

export interface ViralScoreDimension {
  key: "hook" | "title" | "pacing" | "visual" | "conversion";
  label: string;
  score: number;
  maxScore: number;
  hint: string;
}

export interface ViralScoreReport {
  totalScore: number;
  grade: "S" | "A" | "B" | "C";
  dimensions: ViralScoreDimension[];
  tips: string[];
}

const HOOK_POWER_WORDS = ["别再", "千万", "真相", "为什么", "踩坑", "翻倍", "先别", "90%", "3个", "5个", "终于", "揭秘"];

/**
 * 5 维爆款预检打分器（满分 100，每维 20 分），本地毫秒级实时反馈，不消耗外部模型额度。
 */
export function scoreCreatorPlan(
  plan: CreatorContentPlan,
  compliance: ComplianceReport,
  options?: { anchorFirstImage?: boolean; subjectLock?: string },
): ViralScoreReport {
  const tips: string[] = [];

  // 1. 前 3 秒黄金钩子（20分）
  let hookScore = 6;
  const cleanHook = plan.hookText.trim();
  const hookLen = cleanHook.replace(/[【】]/g, "").length;
  if (hookLen >= 6 && hookLen <= 18) {
    hookScore += 5;
  } else {
    tips.push("前 3 秒钩子建议控制在 6–18 字，保证手机竖屏一眼看完。");
  }
  if (cleanHook.includes("【") && cleanHook.includes("】")) {
    hookScore += 4;
  } else {
    tips.push("在钩子中用【关键词】包住核心词，合成短视频时会自动亮色放大。");
  }
  if (HOOK_POWER_WORDS.some((w) => cleanHook.includes(w)) || /[0-9？！?!]/.test(cleanHook)) {
    hookScore += 3;
  }
  if (plan.shots[0]?.motion === "punch") {
    hookScore += 2;
  } else {
    tips.push("第 1 镜建议设为「开场冲击推近（punch）」，避免前 1 秒像静态 PPT。");
  }

  // 2. 痛点共鸣与标题点击率（20分）
  let titleScore = 6;
  const activeTitle = (plan.titles[plan.selectedTitleIndex] ?? plan.titles[0] ?? "").trim();
  if (activeTitle.length >= 10 && activeTitle.length <= 28) {
    titleScore += 6;
  } else {
    tips.push("主标题建议 10–28 字，太短缺信息量，太长会被信息流折叠。");
  }
  if (/[0-9？！?!：:]/.test(activeTitle) || HOOK_POWER_WORDS.some((w) => activeTitle.includes(w))) {
    titleScore += 4;
  }
  const cleanCover = plan.coverTitle.trim();
  if (cleanCover.length >= 4 && cleanCover.length <= 12) {
    titleScore += 4;
  } else {
    tips.push("封面大字主标控制在 4–12 字，在小红书/头条缩略图里点击率最高。");
  }

  // 3. 镜头节奏与信息密度（20分）
  let pacingScore = 4;
  const shotCount = plan.shots.length;
  if (shotCount >= 4 && shotCount <= 6) {
    pacingScore += 6;
  } else {
    tips.push("推荐 4–6 个分镜/卡片，兼顾小红书信息密度与抖音 10–16 秒黄金完播区间。");
  }
  const goodDurations = plan.shots.filter((s) => s.durationSec >= 1.6 && s.durationSec <= 3.2).length;
  pacingScore += Math.round((goodDurations / Math.max(1, shotCount)) * 6);
  if (goodDurations < shotCount) {
    tips.push("部分镜头时长偏长，建议压在 1.8–3.0 秒/镜以保持快节奏不拖沓。");
  }
  const conciseCaptions = plan.shots.filter((s) => {
    const len = s.caption.replace(/[【】]/g, "").trim().length;
    return len >= 4 && len <= 22;
  }).length;
  pacingScore += Math.round((conciseCaptions / Math.max(1, shotCount)) * 4);

  // 4. 视觉一致性与亮点锚点（20分）
  let visualScore = 6;
  const effectiveSubject = (options?.subjectLock ?? plan.subjectLock ?? "").trim();
  if (effectiveSubject.length >= 3) {
    visualScore += 6;
  } else {
    tips.push("填一句「主角/主体锁定」（如人物穿搭或固定视觉道具），能显著提升全套出图一致性。");
  }
  if (options?.anchorFirstImage !== false) {
    visualScore += 4;
  } else {
    tips.push("建议开启「首图风格锚定」，让第 2–N 张自动继承首图的色调与光影。");
  }
  const highlightedShots = plan.shots.filter((s) => s.caption.includes("【") && s.caption.includes("】")).length;
  if (highlightedShots >= Math.ceil(shotCount / 2)) {
    visualScore += 4;
  } else {
    tips.push("给更多分镜字幕加上【重点词】标记，画面停留感更强。");
  }

  // 5. 互动转化与合规安全（20分）
  let conversionScore = 4;
  if (plan.pinnedComment.trim().length >= 8) {
    conversionScore += 6;
  } else {
    tips.push("补一条「置顶评论互动问题」，发完立刻自己置顶，能有效撬动评论区互动。");
  }
  const tagCount = plan.platformCopy.xhs.tags.length;
  if (tagCount >= 3 && tagCount <= 7) {
    conversionScore += 4;
  }
  if (compliance.clean) {
    conversionScore += 6;
  } else {
    conversionScore += Math.max(0, 4 - compliance.highRiskCount * 2);
    tips.push(`检测到 ${compliance.totalIssues} 处限流/违禁词，点击右侧「一键全替换」即可清理。`);
  }

  const dimensions: ViralScoreDimension[] = [
    { key: "hook", label: "前 3 秒钩子", score: Math.min(20, hookScore), maxScore: 20, hint: "决定前 3 秒划走率" },
    { key: "title", label: "标题与封面 CTR", score: Math.min(20, titleScore), maxScore: 20, hint: "决定信息流点击率" },
    { key: "pacing", label: "节奏与信息密度", score: Math.min(20, pacingScore), maxScore: 20, hint: "决定完播率与收藏率" },
    { key: "visual", label: "画风一致与锚点", score: Math.min(20, visualScore), maxScore: 20, hint: "摆脱廉价 AI 拼凑感" },
    { key: "conversion", label: "互动引导与过审", score: Math.min(20, conversionScore), maxScore: 20, hint: "防限流 + 拉高评论率" },
  ];

  const totalScore = dimensions.reduce((sum, d) => sum + d.score, 0);
  const grade: ViralScoreReport["grade"] =
    totalScore >= 88 ? "S" : totalScore >= 76 ? "A" : totalScore >= 62 ? "B" : "C";

  return {
    totalScore,
    grade,
    dimensions,
    tips: tips.slice(0, 4),
  };
}
