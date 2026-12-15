/**
 * 云章双平台（微信公众号个人订阅号 + 小红书）运营数据闭环领域模型。
 * 设计铁律：
 * 1. 所有数值字段严格来自用户导入/当前可见页快照/手工录入，缺失字段保持 undefined，绝不编造虚假数据；
 * 2. 作品归属（deckId）只允许用户显式确认绑定，绝不按标题静默猜测强行合并；
 * 3. 核心价值是把真实运营数据转化为可验证的漏斗诊断与下轮创作规划上下文。
 */

export type OpsPlatform = "wechat" | "xhs";

export type OpsContentKind = "story-news" | "practical-guide" | "other";

export type OpsEntrySource = "browser-page" | "csv-import" | "paste-import" | "manual";

export interface OpsAnalyticsRecord {
  id: string;
  platform: OpsPlatform;
  title: string;
  /** YYYY-MM-DD（可选） */
  publishedDate?: string;
  source: OpsEntrySource;
  sourceUrl?: string;

  /** 仅当用户显式绑定后才写入，绝不静默按标题猜测 */
  deckId?: string | null;
  /** 关联的 Handraw 画风编号（如 FE-006），绑定图文作品后可自动继承或手动标注 */
  handrawStyleId?: string;
  /** 题材分类，用于区分纪实故事与干货清单的真实表现差异 */
  contentKind?: OpsContentKind;

  // —— 通用核心指标 ——
  /** 公众号=阅读数(次/人) / 小红书=观看量(小眼睛) */
  views?: number;
  /** 点赞数 */
  likes?: number;
  /** 收藏数 */
  favorites?: number;
  /** 评论 / 留言数 */
  comments?: number;
  /** 分享 / 转发数 */
  shares?: number;
  /** 涨粉 / 阅读后关注数 */
  newFollowers?: number;

  // —— 微信公众号个人订阅号专有指标 ——
  /** 送达人数 */
  deliveries?: number;
  /** 完读率 / 阅读完成率（0–100 百分数） */
  readCompleteRatePct?: number;
  /** 在看数 */
  wowReads?: number;
  /** 划线数 */
  highlights?: number;

  // —— 小红书专有指标 ——
  /** 曝光量 */
  impressions?: number;
  /** 封面点击率（0–100 百分数） */
  coverCtrPct?: number;
  /** 平均观看时长（秒） */
  avgWatchSec?: number;

  /** 人工复盘备注或高赞评论原话摘录（可直接喂回下一篇规划） */
  readerFeedbackNote?: string;
  recordedAt: number;
  updatedAt: number;
}

export interface OpsCandidateDeckMatch {
  deckId: string;
  deckTitle: string;
  handrawStyleId?: string;
  score: number;
}

export interface OpsParsePreviewItem {
  draft: Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt">;
  /** 仅供界面展示「建议关联」提示，默认绝不自动选中绑定 */
  suggestedDeck?: OpsCandidateDeckMatch | null;
}

export interface OpsPlatformFunnelSummary {
  platform: OpsPlatform;
  label: string;
  count: number;
  totalViews: number;
  avgViews: number;
  totalLikes: number;
  totalFavorites: number;
  totalShares: number;
  totalComments: number;
  totalNewFollowers: number;
  /** 公众号：平均完读率；小红书：平均封面点击率 */
  primaryRateLabel: string;
  primaryRatePct: number | null;
  /** 公众号：分享转发率；小红书：互动率（赞+藏+评 / 观看） */
  secondaryRateLabel: string;
  secondaryRatePct: number | null;
  /** 公众号：收藏率；小红书：藏赞比（收藏 / 点赞） */
  tertiaryRateLabel: string;
  tertiaryRateValue: number | null;
  /** 净关注转化率（涨粉 / 阅读或观看 * 100） */
  followerConvertPct: number | null;
  /** 确定性漏斗瓶颈诊断（通俗人话） */
  bottleneckTitle: string;
  bottleneckAdvice: string;
  /** 该平台历史高综合分样本标题（按综合分降序去重，最多 3 条） */
  topTitles: string[];
}

export interface OpsStyleRankItem {
  handrawStyleId: string;
  count: number;
  avgViews: number;
  avgCompositeScore: number;
  platforms: OpsPlatform[];
}

export interface OpsKindComparisonItem {
  kind: OpsContentKind;
  label: string;
  count: number;
  avgViews: number;
  avgScore: number;
}

export interface OpsTitleLengthBucket {
  bucket: "short" | "medium" | "long";
  label: string;
  count: number;
  avgViews: number;
}

export interface OpsDiagnosticSummary {
  totalRecords: number;
  wechat: OpsPlatformFunnelSummary;
  xhs: OpsPlatformFunnelSummary;
  topStyles: OpsStyleRankItem[];
  kindComparison: OpsKindComparisonItem[];
  titleLengthBuckets: OpsTitleLengthBucket[];
  topPerformers: Array<{
    record: OpsAnalyticsRecord;
    score: number;
    highlightMetric: string;
  }>;
  weakPerformers: Array<{
    record: OpsAnalyticsRecord;
    score: number;
    issueHint: string;
  }>;
  /** 可直接展示在界面的 2–4 条关键结论 */
  keyTakeaways: string[];
  /** 可直接注入图文工坊规划器的实战纪律文本 */
  promptDirective: string;
}

export const OPS_PLATFORM_LABELS: Record<OpsPlatform, string> = {
  wechat: "微信公众号",
  xhs: "小红书",
};

export const OPS_CONTENT_KIND_LABELS: Record<OpsContentKind, string> = {
  "story-news": "纪实新闻 / 人物观察",
  "practical-guide": "干货方法 / 清单对比",
  other: "其他题材",
};

export function formatCompactCount(value: number | undefined | null): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return "—";
  if (value >= 10000) return `${(value / 10000).toFixed(1).replace(/\.0$/, "")}w`;
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(value));
}

export function formatRecordInlineBadge(record: OpsAnalyticsRecord): string {
  if (record.platform === "wechat") {
    const parts: string[] = ["公众号"];
    if (record.views !== undefined) parts.push(`阅 ${formatCompactCount(record.views)}`);
    if (record.readCompleteRatePct !== undefined) parts.push(`完读 ${record.readCompleteRatePct.toFixed(1).replace(/\.0$/, "")}%`);
    if (record.shares !== undefined && record.shares > 0) parts.push(`转 ${formatCompactCount(record.shares)}`);
    if (record.newFollowers !== undefined && record.newFollowers > 0) parts.push(`+${record.newFollowers}粉`);
    return parts.join(" · ");
  }
  const parts: string[] = ["小红书"];
  if (record.views !== undefined) parts.push(`看 ${formatCompactCount(record.views)}`);
  if (record.coverCtrPct !== undefined) parts.push(`点 ${record.coverCtrPct.toFixed(1).replace(/\.0$/, "")}%`);
  const interact = (record.likes ?? 0) + (record.favorites ?? 0);
  if (interact > 0) parts.push(`赞藏 ${formatCompactCount(interact)}`);
  if (record.newFollowers !== undefined && record.newFollowers > 0) parts.push(`+${record.newFollowers}粉`);
  return parts.join(" · ");
}
