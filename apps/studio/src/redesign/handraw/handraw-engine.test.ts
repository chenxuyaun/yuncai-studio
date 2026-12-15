import { beforeEach, describe, expect, it } from "vitest";
import {
  buildAnnotationEditPrompt,
  buildArticleMarkdownExport,
  buildArticleWechatHtmlExport,
  buildHandrawPrompt,
  buildStoryStyleSummary,
  checkStyleTraitPurity,
  describePinRegion,
  findSimilarStyles,
  positiveTraits,
  rollStyleDice,
} from "./handraw-engine";
import {
  OFFICIAL_RECIPES,
  appendHandrawWorkVersion,
  createHandrawWork,
  defaultRecipeConfig,
  deleteCustomLayout,
  deleteCustomStyle,
  deleteUserRecipe,
  exportRecipesJson,
  importRecipesJson,
  readCustomResources,
  readHandrawWorks,
  readUserRecipes,
  saveUserRecipe,
  toggleHandrawWorkStar,
  upsertCustomLayout,
  upsertCustomStyle,
} from "./handraw-store";
import {
  FREE_LAYOUT_ID,
  getColorResource,
  getLayoutResource,
  getStyleResource,
  getToneResource,
} from "../../saios/pages/toolkit/handraw/handraw-resources";

const backing = new Map<string, string>();
beforeEach(() => {
  backing.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => void backing.set(key, value),
    removeItem: (key: string) => void backing.delete(key),
  };
});

describe("画风引擎：提示词编译、纯净度守卫与扩展能力", () => {
  it("12 套官方开箱配方全部命中真实 v2.0.0 目录编号", () => {
    expect(OFFICIAL_RECIPES).toHaveLength(12);
    for (const r of OFFICIAL_RECIPES) {
      expect(getStyleResource(r.config.styleId), `配方 ${r.id} styleId=${r.config.styleId}`).toBeDefined();
      if (r.config.style2Id) {
        expect(getStyleResource(r.config.style2Id), `配方 ${r.id} style2Id=${r.config.style2Id}`).toBeDefined();
      }
      if (r.config.layoutId && r.config.layoutId !== FREE_LAYOUT_ID) {
        expect(getLayoutResource(r.config.layoutId), `配方 ${r.id} layoutId=${r.config.layoutId}`).toBeDefined();
      }
      for (const cid of r.config.colorIds) {
        expect(getColorResource(cid), `配方 ${r.id} colorId=${cid}`).toBeDefined();
      }
      if (r.config.toneId) {
        expect(getToneResource(r.config.toneId), `配方 ${r.id} toneId=${r.config.toneId}`).toBeDefined();
      }
    }
  });

  it("双画风融合 + 多色混搭 + 影调 + 情绪 + 留白完整编译", () => {
    const res = buildHandrawPrompt({
      theme: "雨夜石桥边撑油纸伞的少年回头看灯笼",
      config: {
        ...defaultRecipeConfig(),
        styleId: "FG-001",
        style2Id: "FE-007",
        colorIds: ["C-31", "C-15"],
        toneId: "T-11",
        mood: "冷峻悬疑",
        whitespace: "大面积留白",
        ratio: "16:9",
      },
    });
    expect(res.warnings).toEqual([]);
    expect(res.zh).toContain("融合第二画风：");
    expect(res.zh).toContain("主色为佩恩灰");
    expect(res.zh).toContain("点缀色为朱砂红");
    expect(res.zh).toContain("影调：戏剧调");
    expect(res.zh).toContain("情绪：冷峻悬疑");
    expect(res.zh).toContain("留白节奏：大面积留白");
    expect(res.tags).toContain("【画风：FG-001】");
    expect(res.tags).toContain("【融合：FE-007】");
    expect(res.tags).toContain("【影调：T-11】");
    expect(res.en).toContain("Fuse with a second style:");
    expect(res.en).toContain("Tone: Dramatic Tone");
  });

  it("图型模式自动加载 .md 完整排版指令并附加图文一体后缀（电商图型除外）", () => {
    const card = buildHandrawPrompt({
      theme: "三个降低写作阻力的小技巧",
      config: {
        ...defaultRecipeConfig(),
        styleId: "FE-006",
        layoutId: "SC-001",
        colorIds: ["C-01"],
      },
    });
    expect(card.graphicText).toBe(true);
    expect(card.zh).toContain("图型：上文下图社媒卡");
    expect(card.zh).toContain("文字参与构图，图文一体");

    const ecom = buildHandrawPrompt({
      theme: "手工粗陶手冲咖啡壶",
      config: {
        ...defaultRecipeConfig(),
        styleId: "FI-002",
        layoutId: "EC-001",
      },
    });
    expect(ecom.graphicText).toBe(false);
    expect(ecom.zh).not.toContain("文字参与构图，图文一体");
  });

  it("正向特征过滤器移除负面句，同时保留白名单画风原句", () => {
    const raw = "松弛蘸水笔墨线；避免过度写实阴影；温和纸纹颗粒；无写实纹理；不要厚重油画感";
    expect(positiveTraits(raw, "FA-002")).toBe("松弛蘸水笔墨线；温和纸纹颗粒");
    expect(positiveTraits(raw, "FE-048")).toBe(raw);
  });

  it("画风纯净度守卫检出中英文具体主体/穿搭/场景泄漏", () => {
    expect(checkStyleTraitPurity("柔和淡彩、细密蘸水笔线条、棉浆水彩纸纹理、暖灰阴影")).toEqual([]);
    const hits = checkStyleTraitPurity("穿长裙的女孩在咖啡馆端着 coffee cup，旁边有小猫");
    expect(hits).toEqual(expect.arrayContaining(["长裙", "女孩", "咖啡馆", "小猫", "coffee cup"]));
  });

  it("找相似画风返回按分排序的 12 套候选且不包含自身", () => {
    const matches = findSimilarStyles("FA-002", 12);
    expect(matches).toHaveLength(12);
    expect(matches.some((m) => m.style.id === "FA-002")).toBe(false);
    expect(matches[0].score).toBeGreaterThanOrEqual(matches[matches.length - 1].score);
  });

  it("画风骰子尊重锁定槽并刷新未锁定槽", () => {
    const initial = { styleId: "FA-002", layoutId: "SC-001", colorId: "C-10", toneId: "T-01" };
    const rolled = rollStyleDice(
      initial,
      { style: true, layout: false, color: true, tone: false },
      () => 0.42,
    );
    expect(rolled.styleId).toBe("FA-002");
    expect(rolled.colorId).toBe("C-10");
    expect(rolled.layoutId).not.toBe("SC-001");
    expect(rolled.toneId).not.toBe("T-01");
  });

  it("批注改图坐标方位编译与剧集视觉风格预设输出", () => {
    expect(describePinRegion(15, 20)).toBe("画面左上角");
    expect(describePinRegion(50, 50)).toBe("画面中央");
    const editPrompt = buildAnnotationEditPrompt("FG-001 复古暗调赛璐珞", [
      { id: "p1", index: 1, xPct: 22, yPct: 18, note: "把油灯火光改暖一点" },
      { id: "p2", index: 2, xPct: 78, yPct: 80, note: "石阶增加潮湿反光" },
    ]);
    expect(editPrompt).toContain("#1（画面左上角，坐标 X=22% / Y=18%）：把油灯火光改暖一点");
    expect(editPrompt).toContain("#2（画面右下角，坐标 X=78% / Y=80%）：石阶增加潮湿反光");

    const storyStyle = buildStoryStyleSummary({
      ...defaultRecipeConfig(),
      styleId: "FG-003",
      colorIds: ["C-01", "C-15"],
      toneId: "T-14",
    });
    expect(storyStyle.styleText).toContain("FG-003");
    expect(storyStyle.styleText).toContain("胶片调");
    expect(storyStyle.styleText).toContain("拒绝塑料平滑");
  });

  it("文章配图导出 Markdown 与微信公众号内联样式 HTML", () => {
    const article = "第一段讲为什么手绘封面更有温度。\n\n第二段讲如何保持全系列画风一致。";
    const slots = [
      {
        id: "c",
        kind: "cover" as const,
        title: "封面主视觉",
        afterParagraph: 0,
        excerpt: "",
        theme: "暖灯桌上的速写本",
        layoutId: "free",
        ratio: "2.35:1" as const,
        status: "done" as const,
        imagePath: "/tmp/cover.png",
      },
      {
        id: "i1",
        kind: "inline" as const,
        title: "统一风格秘诀",
        afterParagraph: 1,
        excerpt: "",
        theme: "三支同色系画笔排开",
        layoutId: "free",
        ratio: "16:9" as const,
        status: "done" as const,
        imagePath: "/tmp/inline1.png",
      },
    ];
    const md = buildArticleMarkdownExport("手绘配图实战", article, slots);
    expect(md).toContain("# 手绘配图实战");
    expect(md).toContain("![封面主视觉](/tmp/cover.png)");
    expect(md).toContain("![统一风格秘诀](/tmp/inline1.png)");

    const html = buildArticleWechatHtmlExport("手绘配图实战", article, slots);
    expect(html).toContain("<section style=");
    expect(html).toContain('src="/tmp/cover.png"');
    expect(html).toContain("<figcaption");
  });
});

describe("本地库：配方导入导出、自定义 MY-S/MY-L 与作品版本时间线", () => {
  it("配方保存、JSON 导出再导入与删除", () => {
    const saved = saveUserRecipe({
      name: "我的雨夜水彩",
      config: { ...defaultRecipeConfig(), styleId: "FB-007", toneId: "T-10" },
    });
    expect(saved).toHaveLength(1);
    const json = exportRecipesJson(saved);
    deleteUserRecipe(saved[0].id);
    expect(readUserRecipes()).toHaveLength(0);
    const imported = importRecipesJson(json);
    expect(imported.added).toBe(1);
    expect(imported.recipes[0].name).toBe("我的雨夜水彩");
  });

  it("自定义画风 MY-S-001 与自定义图型 MY-L-001 自动编号并参与编译", () => {
    const { saved: style } = upsertCustomStyle({
      name: "碳笔旧报插画",
      category: "我的自定义",
      reference: "个人速写本",
      traitsZh: "粗颗粒碳笔排线、微黄旧报纸底纹、单色朱红点缀",
      traitsEn: "grainy charcoal hatching on newsprint",
    });
    const { saved: layout } = upsertCustomLayout({
      name: "左图右金句书签",
      category: "我的图型",
      promptZh: "左侧三分之二为主插画，右侧三分之一竖排留白放短金句",
      promptEn: "left two-thirds illustration, right third vertical quote column",
    });
    expect(style.id).toBe("MY-S-001");
    expect(layout.id).toBe("MY-L-001");

    const custom = readCustomResources();
    const res = buildHandrawPrompt(
      {
        theme: "深夜书店打烊前的最后一盏台灯",
        config: { ...defaultRecipeConfig(), styleId: style.id, layoutId: layout.id },
      },
      custom,
    );
    expect(res.warnings).toEqual([]);
    expect(res.zh).toContain("碳笔旧报插画");
    expect(res.zh).toContain("左图右金句书签");

    expect(deleteCustomStyle(style.id).styles).toHaveLength(0);
    expect(deleteCustomLayout(layout.id).layouts).toHaveLength(0);
  });

  it("作品创建、批注改图追加版本 v2 与星标切换", () => {
    const { work } = createHandrawWork({
      title: "旧书交换日",
      theme: "窗边交换旧书的两人",
      sourceTab: "studio",
      recipe: defaultRecipeConfig(),
      tags: "【画风：FA-002】",
      jobId: "job-1",
      imagePath: "D:/tmp/v1.png",
      prompt: "prompt v1",
    });
    const { work: v2Work } = appendHandrawWorkVersion(work.id, {
      jobId: "job-2",
      imagePath: "D:/tmp/v2.png",
      prompt: "prompt v2",
      note: "加暖窗光",
      annotations: [{ id: "p1", index: 1, xPct: 30, yPct: 25, note: "窗光加暖" }],
    });
    expect(v2Work?.versions).toHaveLength(2);
    expect(v2Work?.versions[1].version).toBe(2);
    toggleHandrawWorkStar(work.id);
    expect(readHandrawWorks()[0].starred).toBe(true);
  });
});
