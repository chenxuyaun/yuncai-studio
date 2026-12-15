/**
 * 双平台（微信公众号个人订阅号 + 小红书）确定性运营复盘分析与创作规划反哺引擎。
 * 所有均分、比率、画风排名与漏斗瓶颈均由真实落盘记录确定性计算，零编造、零幻觉。
 */
import {
  formatCompactCount,
  OPS_CONTENT_KIND_LABELS,
  OPS_PLATFORM_LABELS,
  type OpsAnalyticsRecord,
  type OpsContentKind,
  type OpsDiagnosticSummary,
  type OpsKindComparisonItem,
  type OpsPlatform,
  type OpsPlatformFunnelSummary,
  type OpsStyleRankItem,
  type OpsTitleLengthBucket,
} from "./ops-analytics-types";

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function avgDefined(values: Array<number | undefined>): number | null {
  const valid = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (valid.length === 0) return null;
  return valid.reduce((sum, n) => sum + n, 0) / valid.length;
}

/**
 * 计算单篇内容的相对综合分（仅用于同账号横向排序，绝不冒充平台官方评分）。
 */
export function computeRecordCompositeScore(record: OpsAnalyticsRecord): number {
  const views = record.views ?? 0;
  const likes = record.likes ?? 0;
  const favs = record.favorites ?? 0;
  const comments = record.comments ?? 0;
  const shares = record.shares ?? 0;
  const followers = record.newFollowers ?? 0;

  if (record.platform === "wechat") {
    const shareRate = views > 0 ? (shares / views) * 100 : 0;
    const favRate = views > 0 ? (favs / views) * 100 : 0;
    const followRate = views > 0 ? (followers / views) * 100 : 0;
    const completeBonus = (record.readCompleteRatePct ?? 0) * 0.45;
    const scaleScore = Math.log10(Math.max(1, views) + 1) * 18;
    return round1(scaleScore + completeBonus + shareRate * 4.5 + favRate * 2.5 + followRate * 6);
  }

  const ctrBonus = (record.coverCtrPct ?? 0) * 2.4;
  const engageRate = views > 0 ? ((likes + favs * 1.6 + comments * 2) / views) * 100 : 0;
  const followRate = views > 0 ? (followers / views) * 100 : 0;
  const scaleScore = Math.log10(Math.max(1, views) + 1) * 16;
  return round1(scaleScore + ctrBonus + engageRate * 2.8 + followRate * 5);
}

function pickPlatformTopTitles(records: OpsAnalyticsRecord[]): string[] {
  const seen = new Set<string>();
  return [...records]
    .sort((a, b) => computeRecordCompositeScore(b) - computeRecordCompositeScore(a))
    .map((r) => r.title.trim())
    .filter((t) => {
      if (!t || seen.has(t)) return false;
      seen.add(t);
      return true;
    })
    .slice(0, 3);
}

function computeWechatFunnel(records: OpsAnalyticsRecord[]): OpsPlatformFunnelSummary {
  const count = records.length;
  const totalViews = records.reduce((s, r) => s + (r.views ?? 0), 0);
  const totalLikes = records.reduce((s, r) => s + (r.likes ?? 0), 0);
  const totalFavorites = records.reduce((s, r) => s + (r.favorites ?? 0), 0);
  const totalShares = records.reduce((s, r) => s + (r.shares ?? 0), 0);
  const totalComments = records.reduce((s, r) => s + (r.comments ?? 0), 0);
  const totalNewFollowers = records.reduce((s, r) => s + (r.newFollowers ?? 0), 0);
  const avgViews = count > 0 ? Math.round(totalViews / count) : 0;

  const avgComplete = avgDefined(records.map((r) => r.readCompleteRatePct));
  const primaryRatePct = avgComplete !== null ? round1(avgComplete) : null;
  const shareRatePct = totalViews > 0 ? round1((totalShares / totalViews) * 100) : null;
  const saveRatePct = totalViews > 0 ? round1((totalFavorites / totalViews) * 100) : null;
  const followerConvertPct = totalViews > 0 ? round1((totalNewFollowers / totalViews) * 100) : null;

  let bottleneckTitle = "暂无公众号数据";
  let bottleneckAdvice = "打开微信公众平台「内容分析」页点一键读取，或导入导出表格后自动诊断。";

  if (count > 0) {
    if (primaryRatePct !== null && primaryRatePct < 35) {
      bottleneckTitle = `完读率偏低（均值 ${primaryRatePct}%）`;
      bottleneckAdvice = "开头 3 段直接给核心事实或悬念，缩短大段文字并增强卡片/小标题节奏，避免中段掉粉。";
    } else if (shareRatePct !== null && shareRatePct < 2.2) {
      bottleneckTitle = `转发裂变偏弱（分享率 ${shareRatePct}%）`;
      bottleneckAdvice = "文章中后段增加 1 句高共鸣判断或清晰对照结论，给读者「转给朋友/发朋友圈」的理由。";
    } else if (followerConvertPct !== null && followerConvertPct < 1.0 && totalViews >= 200) {
      bottleneckTitle = `阅读后关注转化偏低（${followerConvertPct}%）`;
      bottleneckAdvice = "保持固定的视觉画风与系列专题感，让路人一眼记住你的频道定位。";
    } else {
      bottleneckTitle = "公众号完读与传播结构健康";
      bottleneckAdvice = "继续放大高转发题材，21:9 封面短标题保持 10 字以内强钩子。";
    }
  }

  return {
    platform: "wechat",
    label: OPS_PLATFORM_LABELS.wechat,
    count,
    totalViews,
    avgViews,
    totalLikes,
    totalFavorites,
    totalShares,
    totalComments,
    totalNewFollowers,
    primaryRateLabel: "平均完读率",
    primaryRatePct,
    secondaryRateLabel: "转发分享率",
    secondaryRatePct: shareRatePct,
    tertiaryRateLabel: "收藏率(%)",
    tertiaryRateValue: saveRatePct,
    followerConvertPct,
    bottleneckTitle,
    bottleneckAdvice,
    topTitles: pickPlatformTopTitles(records),
  };
}

function computeXhsFunnel(records: OpsAnalyticsRecord[]): OpsPlatformFunnelSummary {
  const count = records.length;
  const totalViews = records.reduce((s, r) => s + (r.views ?? 0), 0);
  const totalLikes = records.reduce((s, r) => s + (r.likes ?? 0), 0);
  const totalFavorites = records.reduce((s, r) => s + (r.favorites ?? 0), 0);
  const totalShares = records.reduce((s, r) => s + (r.shares ?? 0), 0);
  const totalComments = records.reduce((s, r) => s + (r.comments ?? 0), 0);
  const totalNewFollowers = records.reduce((s, r) => s + (r.newFollowers ?? 0), 0);
  const avgViews = count > 0 ? Math.round(totalViews / count) : 0;

  const avgCtr = avgDefined(records.map((r) => r.coverCtrPct));
  const primaryRatePct = avgCtr !== null ? round1(avgCtr) : null;
  const engagementRatePct =
    totalViews > 0 ? round1(((totalLikes + totalFavorites + totalComments) / totalViews) * 100) : null;
  const saveLikeRatio = totalLikes > 0 ? Math.round((totalFavorites / totalLikes) * 100) / 100 : null;
  const followerConvertPct = totalViews > 0 ? round1((totalNewFollowers / totalViews) * 100) : null;

  let bottleneckTitle = "暂无小红书数据";
  let bottleneckAdvice = "打开小红书创作者平台「笔记分析」页点一键读取，或复制数据表格粘贴导入。";

  if (count > 0) {
    if (primaryRatePct !== null && primaryRatePct < 8) {
      bottleneckTitle = `封面点击率偏低（均值 ${primaryRatePct}%）`;
      bottleneckAdvice = "第一优先级优化首图构图与大字标题（10–14 字以内直击痛点/反差），优先换用历史高点击画风。";
    } else if (engagementRatePct !== null && engagementRatePct < 5) {
      bottleneckTitle = `点击进来了但互动留存偏弱（互动率 ${engagementRatePct}%）`;
      bottleneckAdvice = "第 2–3 页立刻交付真实细节、对照表或可照抄清单，尾页留 1 个自然提问拉评论。";
    } else if (saveLikeRatio !== null && saveLikeRatio < 0.4 && totalLikes >= 15) {
      bottleneckTitle = `藏赞比偏低（${saveLikeRatio}，干货留存可提升）`;
      bottleneckAdvice = "在套图中增加结构化信息页（时间线/标准清单/数据对照），把「顺手点赞」变成「值得收藏」。";
    } else {
      bottleneckTitle = "小红书封面点击与互动漏斗健康";
      bottleneckAdvice = "可围绕高赞藏题材做系列化延续，稳住当前高表现画风与首图节奏。";
    }
  }

  return {
    platform: "xhs",
    label: OPS_PLATFORM_LABELS.xhs,
    count,
    totalViews,
    avgViews,
    totalLikes,
    totalFavorites,
    totalShares,
    totalComments,
    totalNewFollowers,
    primaryRateLabel: "平均封面点击率",
    primaryRatePct,
    secondaryRateLabel: "综合互动率",
    secondaryRatePct: engagementRatePct,
    tertiaryRateLabel: "藏赞比",
    tertiaryRateValue: saveLikeRatio,
    followerConvertPct,
    bottleneckTitle,
    bottleneckAdvice,
    topTitles: pickPlatformTopTitles(records),
  };
}

function describeHighlight(r: OpsAnalyticsRecord): string {
  if (r.platform === "wechat") {
    const bits: string[] = [];
    if (r.views !== undefined) bits.push(`阅读 ${formatCompactCount(r.views)}`);
    if (r.readCompleteRatePct !== undefined) bits.push(`完读 ${r.readCompleteRatePct}%`);
    if (r.shares !== undefined && r.shares > 0) bits.push(`转发 ${formatCompactCount(r.shares)}`);
    if (r.newFollowers !== undefined && r.newFollowers > 0) bits.push(`+${r.newFollowers}关注`);
    return bits.join(" · ") || "表现突出";
  }
  const bits: string[] = [];
  if (r.views !== undefined) bits.push(`观看 ${formatCompactCount(r.views)}`);
  if (r.coverCtrPct !== undefined) bits.push(`点击率 ${r.coverCtrPct}%`);
  if ((r.favorites ?? 0) > 0) bits.push(`收藏 ${formatCompactCount(r.favorites)}`);
  if ((r.likes ?? 0) > 0) bits.push(`点赞 ${formatCompactCount(r.likes)}`);
  return bits.join(" · ") || "表现突出";
}

function describeWeakness(r: OpsAnalyticsRecord): string {
  if (r.platform === "xhs") {
    if (r.coverCtrPct !== undefined && r.coverCtrPct < 7) return `封面点击率偏低（${r.coverCtrPct}%）`;
    if ((r.views ?? 0) > 0 && ((r.likes ?? 0) + (r.favorites ?? 0)) / (r.views ?? 1) < 0.03) {
      return "赞藏互动偏低，内容抓手不足";
    }
    return `观看量偏低（${formatCompactCount(r.views)}）`;
  }
  if (r.readCompleteRatePct !== undefined && r.readCompleteRatePct < 30) {
    return `完读率偏低（${r.readCompleteRatePct}%）`;
  }
  if ((r.views ?? 0) > 0 && (r.shares ?? 0) / (r.views ?? 1) < 0.015) {
    return "转发率偏低，缺少分享钩子";
  }
  return `阅读量偏低（${formatCompactCount(r.views)}）`;
}

export function computeOpsDiagnostics(records: OpsAnalyticsRecord[]): OpsDiagnosticSummary {
  const wechatRecords = records.filter((r) => r.platform === "wechat");
  const xhsRecords = records.filter((r) => r.platform === "xhs");
  const wechat = computeWechatFunnel(wechatRecords);
  const xhs = computeXhsFunnel(xhsRecords);

  const scored = records.map((record) => ({
    record,
    score: computeRecordCompositeScore(record),
  }));
  const sortedDesc = [...scored].sort((a, b) => b.score - a.score);

  // Handraw 画风归因排名
  const styleMap = new Map<
    string,
    { viewsSum: number; scoreSum: number; count: number; platforms: Set<OpsPlatform> }
  >();
  for (const item of scored) {
    const sid = item.record.handrawStyleId?.trim().toUpperCase();
    if (!sid) continue;
    const prev = styleMap.get(sid) ?? { viewsSum: 0, scoreSum: 0, count: 0, platforms: new Set() };
    prev.viewsSum += item.record.views ?? 0;
    prev.scoreSum += item.score;
    prev.count += 1;
    prev.platforms.add(item.record.platform);
    styleMap.set(sid, prev);
  }
  const topStyles: OpsStyleRankItem[] = [...styleMap.entries()]
    .map(([handrawStyleId, stat]) => ({
      handrawStyleId,
      count: stat.count,
      avgViews: Math.round(stat.viewsSum / stat.count),
      avgCompositeScore: round1(stat.scoreSum / stat.count),
      platforms: [...stat.platforms],
    }))
    .sort((a, b) => b.avgCompositeScore - a.avgCompositeScore)
    .slice(0, 5);

  // 题材分类对比
  const kindMap = new Map<OpsContentKind, { viewsSum: number; scoreSum: number; count: number }>();
  for (const item of scored) {
    const k: OpsContentKind = item.record.contentKind ?? "other";
    const prev = kindMap.get(k) ?? { viewsSum: 0, scoreSum: 0, count: 0 };
    prev.viewsSum += item.record.views ?? 0;
    prev.scoreSum += item.score;
    prev.count += 1;
    kindMap.set(k, prev);
  }
  const kindComparison: OpsKindComparisonItem[] = [...kindMap.entries()]
    .map(([kind, stat]) => ({
      kind,
      label: OPS_CONTENT_KIND_LABELS[kind],
      count: stat.count,
      avgViews: Math.round(stat.viewsSum / stat.count),
      avgScore: round1(stat.scoreSum / stat.count),
    }))
    .sort((a, b) => b.avgScore - a.avgScore);

  // 标题长度分桶分析
  const bucketAcc: Record<"short" | "medium" | "long", { viewsSum: number; count: number; label: string }> = {
    short: { viewsSum: 0, count: 0, label: "短标题（≤12字）" },
    medium: { viewsSum: 0, count: 0, label: "中标题（13–20字）" },
    long: { viewsSum: 0, count: 0, label: "长标题（>20字）" },
  };
  for (const r of records) {
    const len = r.title.replace(/\s+/g, "").length;
    const key = len <= 12 ? "short" : len <= 20 ? "medium" : "long";
    bucketAcc[key].viewsSum += r.views ?? 0;
    bucketAcc[key].count += 1;
  }
  const titleLengthBuckets: OpsTitleLengthBucket[] = (["short", "medium", "long"] as const)
    .filter((k) => bucketAcc[k].count > 0)
    .map((k) => ({
      bucket: k,
      label: bucketAcc[k].label,
      count: bucketAcc[k].count,
      avgViews: Math.round(bucketAcc[k].viewsSum / bucketAcc[k].count),
    }));

  const topPerformers = sortedDesc.slice(0, 3).map((item) => ({
    record: item.record,
    score: item.score,
    highlightMetric: describeHighlight(item.record),
  }));

  const weakPerformers =
    sortedDesc.length >= 4
      ? sortedDesc
          .slice(-2)
          .reverse()
          .map((item) => ({
            record: item.record,
            score: item.score,
            issueHint: describeWeakness(item.record),
          }))
      : [];

  const keyTakeaways: string[] = [];
  if (wechat.count > 0) {
    keyTakeaways.push(`公众号（${wechat.count} 篇，均阅 ${formatCompactCount(wechat.avgViews)}）：${wechat.bottleneckTitle}`);
  }
  if (xhs.count > 0) {
    keyTakeaways.push(`小红书（${xhs.count} 篇，均看 ${formatCompactCount(xhs.avgViews)}）：${xhs.bottleneckTitle}`);
  }
  if (topStyles.length > 0) {
    const best = topStyles[0];
    keyTakeaways.push(
      `当前高表现画风：${best.handrawStyleId}（实测 ${best.count} 篇，均阅/看 ${formatCompactCount(best.avgViews)}）`,
    );
  }
  if (titleLengthBuckets.length >= 2) {
    const bestBucket = [...titleLengthBuckets].sort((a, b) => b.avgViews - a.avgViews)[0];
    keyTakeaways.push(`标题长度偏好：${bestBucket.label}表现最好（均值 ${formatCompactCount(bestBucket.avgViews)}）`);
  }

  const summary: OpsDiagnosticSummary = {
    totalRecords: records.length,
    wechat,
    xhs,
    topStyles,
    kindComparison,
    titleLengthBuckets,
    topPerformers,
    weakPerformers,
    keyTakeaways,
    promptDirective: "",
  };
  summary.promptDirective = formatOpsPlaybookForPrompt(summary);
  return summary;
}

/**
 * 将真实运营复盘诊断压缩为可直接注入图文工坊规划器（editorial-planner）的紧凑纪律块。
 * 无真实数据时返回空字符串，绝不注入任何虚假经验。
 */
export function formatOpsPlaybookForPrompt(
  summary: OpsDiagnosticSummary,
  targetPlatform: OpsPlatform | "both" = "both",
): string {
  if (!summary || summary.totalRecords === 0) return "";

  const lines: string[] = [
    `【本账号真实运营复盘规律（基于 ${summary.totalRecords} 篇已发布实测数据，务必在切入角、标题与节奏上遵循）】：`,
  ];

  if ((targetPlatform === "both" || targetPlatform === "wechat") && summary.wechat.count > 0) {
    lines.push(
      `- 微信公众号（${summary.wechat.count}篇，均阅 ${formatCompactCount(summary.wechat.avgViews)}）：当前重点改进「${summary.wechat.bottleneckTitle}」→ ${summary.wechat.bottleneckAdvice}`,
    );
  }
  if ((targetPlatform === "both" || targetPlatform === "xhs") && summary.xhs.count > 0) {
    lines.push(
      `- 小红书（${summary.xhs.count}篇，均看 ${formatCompactCount(summary.xhs.avgViews)}）：当前重点改进「${summary.xhs.bottleneckTitle}」→ ${summary.xhs.bottleneckAdvice}`,
    );
  }
  if (summary.kindComparison.length >= 2) {
    const best = summary.kindComparison[0];
    lines.push(`- 受众题材偏好：「${best.label}」实测均分更高（均阅/看 ${formatCompactCount(best.avgViews)}）。`);
  }
  if (summary.titleLengthBuckets.length >= 2) {
    const bestBucket = [...summary.titleLengthBuckets].sort((a, b) => b.avgViews - a.avgViews)[0];
    lines.push(`- 标题长度纪律：优先参考「${bestBucket.label}」，该区间历史阅读/观看表现最优。`);
  }
  if (summary.topPerformers.length > 0) {
    lines.push(
      `- 历史高表现样板标题：${summary.topPerformers
        .slice(0, 3)
        .map((p) => `《${p.record.title}》（${p.highlightMetric}）`)
        .join("；")}`,
    );
  }
  if ((targetPlatform === "both" || targetPlatform === "xhs") && summary.xhs.count > 0 && summary.xhs.topTitles.length > 0) {
    lines.push(`- 小红书高转化标题样本：${summary.xhs.topTitles.slice(0, 2).map((t) => `《${t}》`).join("、")}`);
  }
  if ((targetPlatform === "both" || targetPlatform === "wechat") && summary.wechat.count > 0 && summary.wechat.topTitles.length > 0) {
    lines.push(`- 公众号高阅读标题样本：${summary.wechat.topTitles.slice(0, 2).map((t) => `《${t}》`).join("、")}`);
  }
  const notes = summary.topPerformers
    .map((p) => p.record.readerFeedbackNote?.trim())
    .filter((n): n is string => Boolean(n));
  if (notes.length > 0) {
    lines.push(`- 读者真实反馈/复盘笔记：${notes.slice(0, 2).join("；")}`);
  }

  return lines.join("\n");
}
