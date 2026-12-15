import type { CreatorContentPlan } from "./script-planner";

export type ComplianceCategory = "extreme" | "exaggeration" | "diversion" | "engagement-bait";

export interface ComplianceRule {
  word: string;
  category: ComplianceCategory;
  severity: "high" | "medium";
  suggestion: string;
  reason: string;
}

export interface ComplianceIssue {
  id: string;
  field:
    | "title"
    | "hookText"
    | "coverTitle"
    | "coverSubtitle"
    | "pinnedComment"
    | "shotCaption"
    | "xhsBody"
    | "douyinCaption"
    | "articleBody";
  fieldLabel: string;
  shotId?: string;
  titleIndex?: number;
  word: string;
  category: ComplianceCategory;
  categoryLabel: string;
  severity: "high" | "medium";
  suggestion: string;
  reason: string;
}

export interface ComplianceReport {
  clean: boolean;
  totalIssues: number;
  highRiskCount: number;
  issues: ComplianceIssue[];
}

export const CATEGORY_LABELS: Record<ComplianceCategory, string> = {
  extreme: "极限绝对词",
  exaggeration: "夸大/收益承诺",
  diversion: "站外引流风险",
  "engagement-bait": "诱导互动限流",
};

export const BUILTIN_COMPLIANCE_RULES: ComplianceRule[] = [
  // 1. 极限绝对词（广告法 & 平台机审高频扣分）
  { word: "全网第一", category: "extreme", severity: "high", suggestion: "口碑出众", reason: "涉嫌广告法绝对化用语，易触发限流" },
  { word: "史上最强", category: "extreme", severity: "high", suggestion: "非常实用", reason: "绝对化最高级描述，平台容易判违规" },
  { word: "世界第一", category: "extreme", severity: "high", suggestion: "行业领先", reason: "绝对化排名词，易被机器审核拦截" },
  { word: "国家级", category: "extreme", severity: "high", suggestion: "专业级", reason: "禁止随意使用国家级等背书词" },
  { word: "天花板", category: "extreme", severity: "medium", suggestion: "高水准代表", reason: "小红书/抖音近期对部分类目「天花板」降权" },
  { word: "吊打", category: "extreme", severity: "medium", suggestion: "明显优于", reason: "拉踩竞品表述易被判不当对比" },
  { word: "秒杀一切", category: "extreme", severity: "high", suggestion: "表现亮眼", reason: "夸张拉踩表述，易触发审校拦截" },
  { word: "100%", category: "extreme", severity: "high", suggestion: "大概率", reason: "绝对百分比承诺易被判虚假宣传" },
  { word: "绝对有效", category: "extreme", severity: "high", suggestion: "实测好用", reason: "绝对化效果承诺，高概率限流" },
  { word: "顶级", category: "extreme", severity: "medium", suggestion: "高阶", reason: "部分类目广告审核限制最高级词汇" },

  // 2. 夸大/收益/医疗承诺
  { word: "包赚", category: "exaggeration", severity: "high", suggestion: "有机会变现", reason: "收益保证词在抖音/小红书/头条均属高危" },
  { word: "稳赚不赔", category: "exaggeration", severity: "high", suggestion: "低风险尝试", reason: "金融/副业收益承诺极易封禁或限流" },
  { word: "躺赚", category: "exaggeration", severity: "high", suggestion: "提升副业效率", reason: "「躺赚」为各平台重点打击的夸大引流词" },
  { word: "月入过万", category: "exaggeration", severity: "high", suggestion: "实现稳定增收", reason: "具体收入承诺在未举证时极易被限流" },
  { word: "日入过千", category: "exaggeration", severity: "high", suggestion: "提高单日产出", reason: "夸大收入词，容易触发违规提醒" },
  { word: "根治", category: "exaggeration", severity: "high", suggestion: "明显改善", reason: "医疗功效绝对化词汇，非医疗号必拦截" },
  { word: "立竿见影", category: "exaggeration", severity: "medium", suggestion: "较快看到变化", reason: "夸大即时效果，易被判过度宣传" },

  // 3. 站外引流风险
  { word: "加微信", category: "diversion", severity: "high", suggestion: "评论区交流", reason: "明确站外导流词，小红书/抖音必限流甚至禁言" },
  { word: "加我V", category: "diversion", severity: "high", suggestion: "看置顶说明", reason: "谐音导流词同样会被机审识别" },
  { word: "私信领", category: "diversion", severity: "medium", suggestion: "参考下方清单", reason: "高频私信导流易触发营销号降权" },
  { word: "扫码领取", category: "diversion", severity: "high", suggestion: "按步骤自取", reason: "诱导扫码离开平台属于站外引流" },
  { word: "VX", category: "diversion", severity: "high", suggestion: "交流群", reason: "微信缩写为平台重点监测引流词" },

  // 4. 诱导互动限流词
  { word: "不转不是", category: "engagement-bait", severity: "high", suggestion: "值得分享给朋友", reason: "强迫转发话术会被直接判定诱导分享" },
  { word: "必须点赞", category: "engagement-bait", severity: "medium", suggestion: "觉得有用可以点个赞", reason: "强硬诱导互动词易被算法降权" },
  { word: "扣1领取", category: "engagement-bait", severity: "medium", suggestion: "评论区聊聊你的看法", reason: "典型诱导刷评词，抖音/小红书会压低推荐" },
  { word: "双击屏幕", category: "engagement-bait", severity: "medium", suggestion: "先收藏备用", reason: "机械诱导点赞话术，建议改为自然引导" },
];

function scanText(
  text: string,
  meta: Omit<ComplianceIssue, "id" | "word" | "category" | "categoryLabel" | "severity" | "suggestion" | "reason">,
  rules: ComplianceRule[],
  out: ComplianceIssue[],
) {
  if (!text) return;
  const lower = text.toLowerCase();
  for (const rule of rules) {
    if (lower.includes(rule.word.toLowerCase())) {
      out.push({
        id: `${meta.field}-${meta.shotId ?? meta.titleIndex ?? "0"}-${rule.word}`,
        ...meta,
        word: rule.word,
        category: rule.category,
        categoryLabel: CATEGORY_LABELS[rule.category],
        severity: rule.severity,
        suggestion: rule.suggestion,
        reason: rule.reason,
      });
    }
  }
}

export function scanCreatorPlanCompliance(
  plan: CreatorContentPlan,
  extraRules: ComplianceRule[] = [],
): ComplianceReport {
  const rules = [...BUILTIN_COMPLIANCE_RULES, ...extraRules];
  const issues: ComplianceIssue[] = [];

  plan.titles.forEach((title, idx) => {
    scanText(title, { field: "title", fieldLabel: `候选标题 ${idx + 1}`, titleIndex: idx }, rules, issues);
  });
  scanText(plan.hookText, { field: "hookText", fieldLabel: "前 3 秒钩子" }, rules, issues);
  scanText(plan.coverTitle, { field: "coverTitle", fieldLabel: "封面主标题" }, rules, issues);
  scanText(plan.coverSubtitle, { field: "coverSubtitle", fieldLabel: "封面副标题" }, rules, issues);
  scanText(plan.pinnedComment, { field: "pinnedComment", fieldLabel: "置顶评论钩子" }, rules, issues);

  plan.shots.forEach((shot, idx) => {
    scanText(
      shot.caption,
      { field: "shotCaption", fieldLabel: `第 ${idx + 1} 镜字幕`, shotId: shot.id },
      rules,
      issues,
    );
  });

  scanText(plan.platformCopy.xhs.body, { field: "xhsBody", fieldLabel: "小红书正文" }, rules, issues);
  scanText(plan.platformCopy.douyin.caption, { field: "douyinCaption", fieldLabel: "抖音文案" }, rules, issues);
  scanText(plan.platformCopy.article.body, { field: "articleBody", fieldLabel: "公众号/头条正文" }, rules, issues);

  return {
    clean: issues.length === 0,
    totalIssues: issues.length,
    highRiskCount: issues.filter((item) => item.severity === "high").length,
    issues,
  };
}

function replaceCaseInsensitive(text: string, word: string, replacement: string): string {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(escaped, "gi"), replacement);
}

export function replaceComplianceIssue(
  plan: CreatorContentPlan,
  issue: ComplianceIssue,
): CreatorContentPlan {
  const replace = (src: string) => replaceCaseInsensitive(src, issue.word, issue.suggestion);

  switch (issue.field) {
    case "title": {
      const idx = issue.titleIndex ?? 0;
      const titles = plan.titles.map((t, i) => (i === idx ? replace(t) : t));
      return { ...plan, titles };
    }
    case "hookText":
      return { ...plan, hookText: replace(plan.hookText) };
    case "coverTitle":
      return { ...plan, coverTitle: replace(plan.coverTitle) };
    case "coverSubtitle":
      return { ...plan, coverSubtitle: replace(plan.coverSubtitle) };
    case "pinnedComment":
      return { ...plan, pinnedComment: replace(plan.pinnedComment) };
    case "shotCaption":
      return {
        ...plan,
        shots: plan.shots.map((shot) =>
          shot.id === issue.shotId ? { ...shot, caption: replace(shot.caption) } : shot,
        ),
      };
    case "xhsBody":
      return {
        ...plan,
        platformCopy: {
          ...plan.platformCopy,
          xhs: { ...plan.platformCopy.xhs, body: replace(plan.platformCopy.xhs.body) },
        },
      };
    case "douyinCaption":
      return {
        ...plan,
        platformCopy: {
          ...plan.platformCopy,
          douyin: { ...plan.platformCopy.douyin, caption: replace(plan.platformCopy.douyin.caption) },
        },
      };
    case "articleBody":
      return {
        ...plan,
        platformCopy: {
          ...plan.platformCopy,
          article: { ...plan.platformCopy.article, body: replace(plan.platformCopy.article.body) },
        },
      };
  }
}

export function replaceAllComplianceIssues(
  plan: CreatorContentPlan,
  issues: ComplianceIssue[],
): CreatorContentPlan {
  return issues.reduce((acc, issue) => replaceComplianceIssue(acc, issue), plan);
}
