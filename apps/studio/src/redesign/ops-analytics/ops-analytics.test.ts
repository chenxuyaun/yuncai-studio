import { beforeEach, describe, expect, it } from "vitest";
import { buildFallbackCommentMining } from "../../features/topic-discovery/components/CommentSequelDialog";
import { createStarterEditorialDeck } from "../editorial-studio/editorial-types";
import {
  computeOpsDiagnostics,
  formatOpsPlaybookForPrompt,
} from "./ops-analytics-analyzer";
import {
  detectPlatformFromHints,
  extractAnalyticsFromPageOrPaste,
  extractAnalyticsFromSheetRows,
  parseAnalyticsCsvOrTable,
  parseDurationSeconds,
  parseFlexibleNumber,
  parseLabeledCreatorCards,
  parsePercentNumber,
  suggestCandidateDeckForRecord,
} from "./ops-analytics-parser";
import {
  bindOpsRecordToDeck,
  deleteOpsRecord,
  listOpsRecords,
  upsertOpsRecords,
} from "./ops-analytics-store";
import type { OpsAnalyticsRecord } from "./ops-analytics-types";

describe("ops-analytics parser (WeChat OA + Xiaohongshu)", () => {
  it("parses Chinese number formats, percentages, and durations accurately without inventing missing values", () => {
    expect(parseFlexibleNumber("1.2万")).toBe(12000);
    expect(parseFlexibleNumber("3,450")).toBe(3450);
    expect(parseFlexibleNumber("2.5k")).toBe(2500);
    expect(parseFlexibleNumber("0")).toBe(0);
    expect(parseFlexibleNumber("--")).toBeUndefined();
    expect(parseFlexibleNumber("暂无")).toBeUndefined();

    expect(parsePercentNumber("46.8%")).toBe(46.8);
    expect(parsePercentNumber("0.114")).toBe(11.4);
    expect(parsePercentNumber("-")).toBeUndefined();

    expect(parseDurationSeconds("1分12秒")).toBe(72);
    expect(parseDurationSeconds("01:05")).toBe(65);
    expect(parseDurationSeconds("48秒")).toBe(48);
  });

  it("parses WeChat Official Account exported CSV with BOM and Chinese headers while skipping total row", () => {
    const csv = [
      "\uFEFF图文标题,发表日期,送达人数,阅读次数,完读率,分享次数,收藏次数,在看,划线,阅读后关注",
      "黑龙江漠河零下40度实拍,2026-12-08,2400,1860,46.2%,54,89,22,15,23",
      "“22亿巨贪”杨有林被执行死刑,2026-12-09,2500,1.2万,52.5%,410,320,95,64,148",
      "合计,,4900,13860,49.3%,464,409,117,79,171",
    ].join("\n");

    const rows = parseAnalyticsCsvOrTable(csv, { platformHint: "auto", source: "csv-import" });
    expect(rows).toHaveLength(2);
    expect(rows[0].platform).toBe("wechat");
    expect(rows[0].title).toBe("黑龙江漠河零下40度实拍");
    expect(rows[0].publishedDate).toBe("2026-12-08");
    expect(rows[0].deliveries).toBe(2400);
    expect(rows[0].views).toBe(1860);
    expect(rows[0].readCompleteRatePct).toBe(46.2);
    expect(rows[0].shares).toBe(54);
    expect(rows[0].highlights).toBe(15);
    expect(rows[0].newFollowers).toBe(23);
    // 绝不静默按标题自动绑定作品归属
    expect(rows[0].deckId).toBeNull();

    expect(rows[1].views).toBe(12000);
    expect(rows[1].shares).toBe(410);
  });

  it("parses Xiaohongshu TSV pasted from creator studio and deterministically computes cover CTR when missing", () => {
    const tsv = [
      "最近30天笔记分析",
      "笔记标题\t发布时间\t曝光\t观看\t点赞\t收藏\t评论\t涨粉\t平均观看时长",
      "35岁转行一人公司避坑清单\t2026/12/7\t10000\t1240\t95\t180\t24\t31\t52秒",
      "租房改造省钱攻略\t2026/12/6\t8000\t420\t20\t15\t3\t2\t18秒",
    ].join("\n");

    const rows = parseAnalyticsCsvOrTable(tsv, {
      platformHint: "auto",
      source: "browser-page",
      sourceUrl: "https://creator.xiaohongshu.com/statistics/data-analysis",
    });

    expect(rows).toHaveLength(2);
    expect(rows[0].platform).toBe("xhs");
    expect(rows[0].publishedDate).toBe("2026-12-07");
    expect(rows[0].impressions).toBe(10000);
    expect(rows[0].views).toBe(1240);
    expect(rows[0].coverCtrPct).toBe(12.4);
    expect(rows[0].favorites).toBe(180);
    expect(rows[0].avgWatchSec).toBe(52);
    expect(rows[0].contentKind).toBe("practical-guide");
    expect(rows[0].deckId).toBeNull();
  });

  it("detects platform hints from URLs and header keywords", () => {
    expect(detectPlatformFromHints("https://mp.weixin.qq.com/misc/appmsganalysis", "")).toBe("wechat");
    expect(detectPlatformFromHints("https://creator.xiaohongshu.com/statistics/data-analysis", "")).toBe("xhs");
    expect(detectPlatformFromHints("", "完读率 送达人数 划线 在看")).toBe("wechat");
    expect(detectPlatformFromHints("", "曝光 封面点击率 小眼睛 笔记涨粉")).toBe("xhs");
  });

  it("provides read-only candidate deck suggestions without auto-binding deckId", async () => {
    const deck = {
      ...createStarterEditorialDeck(),
      id: "deck-mohe-1",
      topic: "黑龙江漠河零下40度冻冒烟了",
      postTitle: "黑龙江漠河零下40度实拍记录",
      handrawStyleId: "FE-006",
    };

    const match = suggestCandidateDeckForRecord("黑龙江漠河零下40度实拍", [deck]);
    expect(match?.deckId).toBe("deck-mohe-1");
    expect(match?.handrawStyleId).toBe("FE-006");

    const res = await extractAnalyticsFromPageOrPaste({
      rawText: "图文标题\t阅读数\t完读率\n黑龙江漠河零下40度实拍\t1800\t48%",
      source: "browser-page",
      sourceUrl: "https://mp.weixin.qq.com/misc/appmsganalysis",
      decks: [deck],
      allowLlmFallback: false,
    });
    expect(res.method).toBe("deterministic");
    expect(res.items).toHaveLength(1);
    expect(res.items[0].draft.deckId).toBeNull();
    expect(res.items[0].suggestedDeck?.deckId).toBe("deck-mohe-1");
  });
});

describe("ops-analytics diagnostics, prompt feedback & explicit deck store", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    };
    (globalThis as unknown as Record<string, unknown>).window = {
      localStorage: fakeStorage,
      dispatchEvent: () => true,
    };
    (globalThis as unknown as Record<string, unknown>).localStorage = fakeStorage;
  });

  it("diagnoses funnel bottlenecks, ranks Handraw styles, and formats grounded prompt directives", () => {
    const records: OpsAnalyticsRecord[] = [
      {
        id: "r1",
        platform: "wechat",
        title: "杨有林案终局现场",
        publishedDate: "2026-12-09",
        source: "csv-import",
        deckId: "d1",
        handrawStyleId: "FE-006",
        contentKind: "story-news",
        views: 8200,
        readCompleteRatePct: 54,
        shares: 340,
        favorites: 260,
        newFollowers: 112,
        readerFeedbackNote: "评论区都在夸时间线克制清晰",
        recordedAt: 1,
        updatedAt: 1,
      },
      {
        id: "r2",
        platform: "wechat",
        title: "为什么很多职场人越忙越没产出其实是因为缺少复盘结构",
        publishedDate: "2026-12-06",
        source: "csv-import",
        deckId: "d2",
        handrawStyleId: "FA-002",
        contentKind: "practical-guide",
        views: 920,
        readCompleteRatePct: 26,
        shares: 8,
        favorites: 14,
        newFollowers: 3,
        recordedAt: 1,
        updatedAt: 1,
      },
      {
        id: "r3",
        platform: "xhs",
        title: "漠河零下40℃实拍",
        publishedDate: "2026-12-08",
        source: "browser-page",
        deckId: "d3",
        handrawStyleId: "FE-006",
        contentKind: "story-news",
        impressions: 20000,
        views: 1100,
        coverCtrPct: 5.5,
        likes: 110,
        favorites: 95,
        comments: 18,
        newFollowers: 22,
        recordedAt: 1,
        updatedAt: 1,
      },
    ];

    const summary = computeOpsDiagnostics(records);
    expect(summary.totalRecords).toBe(3);
    expect(summary.wechat.count).toBe(2);
    expect(summary.xhs.count).toBe(1);
    expect(summary.xhs.bottleneckTitle).toContain("封面点击率偏低");
    expect(summary.topStyles[0].handrawStyleId).toBe("FE-006");
    expect(summary.topStyles[0].count).toBe(2);
    expect(summary.kindComparison[0].kind).toBe("story-news");

    const prompt = formatOpsPlaybookForPrompt(summary);
    expect(prompt).toContain("3 篇已发布实测数据");
    expect(prompt).toContain("封面点击率偏低");
    expect(prompt).toContain("杨有林案终局现场");
    expect(prompt).toContain("公众号高阅读标题样本");
    expect(prompt).toContain("小红书高转化标题样本");
    expect(prompt).toContain("漠河零下40℃实拍");
    expect(prompt).toContain("评论区都在夸时间线克制清晰");
  });

  it("persists records, refreshes metrics on re-import, and preserves explicit deckId binding", async () => {
    const deck = {
      ...createStarterEditorialDeck(),
      id: "deck-explicit-1",
      topic: "漠河实拍",
      postTitle: "漠河实拍",
      handrawStyleId: "FE-006",
    };

    const first = await upsertOpsRecords([
      {
        platform: "wechat",
        title: "漠河实拍",
        publishedDate: "2026-12-08",
        source: "browser-page",
        deckId: null,
        views: 500,
        shares: 12,
      },
    ]);
    expect(first.addedCount).toBe(1);
    expect(first.records[0].deckId).toBeNull();

    // 用户显式绑定作品，自动继承 Handraw 画风
    const bound = await bindOpsRecordToDeck(first.records[0].id, deck);
    expect(bound[0].deckId).toBe("deck-explicit-1");
    expect(bound[0].handrawStyleId).toBe("FE-006");

    // 隔天再次导入刷新阅读数，不得丢失已显式绑定的 deckId 和画风
    const refreshed = await upsertOpsRecords([
      {
        platform: "wechat",
        title: "漠河实拍",
        publishedDate: "2026-12-08",
        source: "csv-import",
        views: 1920,
        shares: 65,
      },
    ]);
    expect(refreshed.updatedCount).toBe(1);
    expect(refreshed.records).toHaveLength(1);
    expect(refreshed.records[0].views).toBe(1920);
    expect(refreshed.records[0].deckId).toBe("deck-explicit-1");
    expect(refreshed.records[0].handrawStyleId).toBe("FE-006");

    await deleteOpsRecord(refreshed.records[0].id);
    expect(await listOpsRecords()).toHaveLength(0);
  });

  it("extracts grounded reader questions and sequel proposals from pasted comment lines", () => {
    const mined = buildFallbackCommentMining(
      "黑龙江漠河零下40度实拍",
      [
        "1. 请问手机在零下40度怎么防止自动关机？",
        "2. 普通人过去玩三天预算大概多少？",
        "3. 看着好冷啊",
      ].join("\n"),
    );
    expect(mined.painPoints[0]).toContain("自动关机");
    expect(mined.painPoints[1]).toContain("预算");
    expect(mined.sequels.length).toBeGreaterThanOrEqual(2);
    expect(mined.sequels[0].title).toContain("自动关机");
  });

  it("parses Excel SheetData matrices and labeled multi-line WeChat cards deterministically without avgWatchSec bleed", () => {
    const excelRows = [
      ["微信公众平台内容分析报表"],
      ["群发时间", "图文标题", "送达人数", "阅读人数", "阅读次数", "完读率", "分享次数", "推荐", "收藏", "阅读后关注"],
      [new Date(2026, 11, 9), "22亿之后，极刑落下的那一次", 2400, 1620, 1890, "51.4%", 88, 32, 115, 42],
    ];
    const sheetRes = extractAnalyticsFromSheetRows({ rows: excelRows, platformHint: "auto" });
    expect(sheetRes.method).toBe("deterministic");
    expect(sheetRes.detectedPlatform).toBe("wechat");
    expect(sheetRes.items).toHaveLength(1);
    const d = sheetRes.items[0].draft;
    expect(d.publishedDate).toBe("2026-12-09");
    expect(d.views).toBe(1890);
    expect(d.readCompleteRatePct).toBe(51.4);
    expect(d.shares).toBe(88);
    expect(d.wowReads).toBe(32);
    expect(d.favorites).toBe(115);
    expect(d.newFollowers).toBe(42);
    expect(d.avgWatchSec).toBeUndefined();

    const pastedCards = [
      "假死脱身：他交出了王位，保住了命",
      "2026年12月05日",
      "阅读 49  点赞 2  推荐 1  分享 3  留言 0",
      "双飞天·云供养",
      "2026年12月03日",
      "阅读 120  点赞 8  收藏 10  分享 6",
    ].join("\n");
    const parsedCards = parseLabeledCreatorCards(pastedCards, { platformHint: "wechat" });
    expect(parsedCards).toHaveLength(2);
    expect(parsedCards[0].publishedDate).toBe("2026-12-05");
    expect(parsedCards[0].views).toBe(49);
    expect(parsedCards[0].likes).toBe(2);
    expect(parsedCards[0].wowReads).toBe(1);
    expect(parsedCards[0].shares).toBe(3);
    expect(parsedCards[0].avgWatchSec).toBeUndefined();
    expect(parsedCards[1].favorites).toBe(10);
  });

  it("parses real XHS 笔记数据 table header (笔记基础信息 + embedded 发布于YYYY-MM-DD HH:mm) and XHS export headers (首次发布时间 + 人均观看时长)", async () => {
    const xhsTsv = [
      "笔记基础信息\t曝光\t观看\t封面点击率\t点赞\t操作",
      "22亿之后，极刑落下的那一次 发布于2026-12-09 17:49\t419\t164\t21.20%\t3\t分析详情",
      "众议院全体起立，为一位中国厨师 发布于2026-12-09 16:41\t436\t41\t9.20%\t2\t分析详情",
    ].join("\n");
    const parsed = await extractAnalyticsFromPageOrPaste({
      rawText: xhsTsv,
      platformHint: "auto",
      source: "browser-page",
      sourceUrl: "https://creator.xiaohongshu.com/statistics/data-analysis",
      allowLlmFallback: false,
    });
    expect(parsed.method).toBe("deterministic");
    expect(parsed.detectedPlatform).toBe("xhs");
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0].draft.title).toBe("22亿之后，极刑落下的那一次");
    expect(parsed.items[0].draft.publishedDate).toBe("2026-12-09");
    expect(parsed.items[0].draft.impressions).toBe(419);
    expect(parsed.items[0].draft.views).toBe(164);
    expect(parsed.items[0].draft.coverCtrPct).toBe(21.2);
    expect(parsed.items[0].draft.likes).toBe(3);

    const exportSheet = extractAnalyticsFromSheetRows({
      rows: [
        ["笔记标题", "首次发布时间", "曝光", "观看量", "封面点击率", "点赞", "人均观看时长"],
        ["22亿之后，极刑落下的那一次", "2026年12月09日17时49分07秒", 419, 186, 0.212, 4, 11],
      ],
      platformHint: "auto",
    });
    expect(exportSheet.detectedPlatform).toBe("xhs");
    expect(exportSheet.items[0].draft.publishedDate).toBe("2026-12-09");
    expect(exportSheet.items[0].draft.avgWatchSec).toBe(11);
  });
});
