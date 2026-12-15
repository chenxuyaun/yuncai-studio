import { describe, expect, it } from "vitest";
import { makeWorkKey, resolveWorkProjectId } from "../../../../core/works/project-work.model";
import {
  assertWorkshopCatalogValid,
  countToolsByCategory,
  formatTimeAgo,
  matchWorkshopIntent,
  readToolUsage,
  readWorkshopDrafts,
  resolveWorkshopRecipe,
  resolveWorkshopTool,
  searchWorkshopCatalog,
  WORKSHOP_CATEGORIES,
  WORKSHOP_CATEGORY_META,
  WORKSHOP_COST_LABELS,
  WORKSHOP_PLANNED_TOOLS,
  WORKSHOP_RECIPES,
  WORKSHOP_SCENE_CHIPS,
  WORKSHOP_TOOLS,
} from "./workshop-catalog";

describe("matchWorkshopIntent", () => {
  it("手绘封面样例直接命中手绘工具并保留原输入", () => {
    const result = matchWorkshopIntent("给旧书交换日做一张手绘宣传封面");
    expect(result.direct?.toolId).toBe("handdraw-cover");
    expect(result.choices).toHaveLength(0);
    expect(result.direct?.prefillValue).toBe("给旧书交换日做一张手绘宣传封面");
    expect(result.direct?.route.kind).toBe("toolkit-view");
  });

  it("产品介绍 PPT 样例直接命中 PPT 工具（大小写不敏感）", () => {
    const result = matchWorkshopIntent("做一份给新客户的产品介绍 PPT");
    expect(result.direct?.toolId).toBe("proposal-ppt");
    expect(result.direct?.prefillValue).toBe("做一份给新客户的产品介绍 PPT");
  });

  it("报价意图直接命中接单报价", () => {
    expect(matchWorkshopIntent("帮我算一下这单的报价和工时").direct?.toolId).toBe("quote");
  });

  it("同时命中两个工具时给出两个可选入口", () => {
    const result = matchWorkshopIntent("做一张手绘风格的 PPT 封面图");
    expect(result.direct).toBeNull();
    expect(result.choices).toHaveLength(2);
    const ids = result.choices.map((choice) => choice.toolId);
    expect(ids).toContain("handdraw-cover");
    expect(ids).toContain("proposal-ppt");
  });

  it("没有命中时给两个常用入口并保留原输入", () => {
    const input = "随便来点完全无法归类的东西zzz";
    const result = matchWorkshopIntent(input);
    expect(result.direct).toBeNull();
    expect(result.choices).toHaveLength(2);
    expect(result.input).toBe(input);
    for (const choice of result.choices) {
      expect(choice.prefillValue).toBe(input);
    }
  });

  it("空输入不产生任何入口", () => {
    const result = matchWorkshopIntent("   ");
    expect(result.direct).toBeNull();
    expect(result.choices).toHaveLength(0);
  });

  it("生图与小说意图路由到对应工作台", () => {
    expect(matchWorkshopIntent("帮我生成一张图片").direct?.toolId).toBe("image-gen");
    expect(matchWorkshopIntent("写一篇都市故事").direct?.toolId).toBe("novel");
  });
});

describe("searchWorkshopCatalog", () => {
  it("报价同时搜到工具与配方", () => {
    const result = searchWorkshopCatalog("报价");
    expect(result.tools.some((tool) => tool.id === "quote")).toBe(true);
    expect(result.recipes.some((recipe) => recipe.id === "recipe-quote")).toBe(true);
  });

  it("没有结果时返回空列表", () => {
    const result = searchWorkshopCatalog("完全不存在的东西xyz");
    expect(result.tools).toHaveLength(0);
    expect(result.recipes).toHaveLength(0);
  });

  it("空查询返回空结果而不是全量目录", () => {
    const result = searchWorkshopCatalog("  ");
    expect(result.tools).toHaveLength(0);
    expect(result.recipes).toHaveLength(0);
  });

  it("大小写不敏感匹配 PPT", () => {
    expect(searchWorkshopCatalog("ppt").tools.some((tool) => tool.id === "proposal-ppt")).toBe(true);
  });
});

describe("目录完整性", () => {
  it("每条配方都指向真实工具，toolkit-view 路由的三工具齐全", () => {
    for (const recipe of WORKSHOP_RECIPES) {
      expect(resolveWorkshopTool(recipe.toolId), `配方 ${recipe.id} 的工具不存在`).toBeDefined();
    }
    const views = WORKSHOP_TOOLS.flatMap((tool) =>
      tool.route.kind === "toolkit-view" ? [tool.route.tool] : [],
    ).sort();
    expect(views).toEqual(["handdraw", "ppt", "quote", "wechat"]);
  });

  it("分类计数与目录一致，准备中的工具用合法分类", () => {
    const total = WORKSHOP_CATEGORIES.reduce((sum, { id }) => sum + countToolsByCategory(id), 0);
    expect(total).toBe(WORKSHOP_TOOLS.length);
    const categoryIds = new Set(WORKSHOP_CATEGORIES.map(({ id }) => id));
    for (const planned of WORKSHOP_PLANNED_TOOLS) {
      expect(categoryIds.has(planned.category)).toBe(true);
    }
  });

  it("任务中心不参与意图匹配（不是创作目标）", () => {
    const result = matchWorkshopIntent("任务");
    expect(result.direct?.toolId).not.toBe("tasks");
    expect(result.choices.map((choice) => choice.toolId)).not.toContain("tasks");
  });

  it("已上线公众号工具可搜到，准备中工具不出现在搜索结果里", () => {
    expect(searchWorkshopCatalog("公众号").tools.some((tool) => tool.id === "wechat-article")).toBe(true);
    expect(searchWorkshopCatalog("小红书笔记").tools).toHaveLength(0);
    expect(resolveWorkshopRecipe("recipe-client-proposal")).toBeDefined();
    expect(resolveWorkshopRecipe("recipe-wechat-cocreate")).toBeDefined();
  });
});

describe("场景短句（设计稿热荐 chips）", () => {
  const expected: Record<string, string> = {
    "制作客户 PPT": "proposal-ppt",
    "生成海报设计": "image-gen",
    "写一篇活动方案": "proposal-ppt",
    "设计一张产品图": "image-gen",
    "创作短视频脚本": "video",
  };

  it("每条短句都明确路由到真实工具并保留原句作为预填", () => {
    for (const chip of WORKSHOP_SCENE_CHIPS) {
      const result = matchWorkshopIntent(chip);
      expect(result.direct?.toolId, `短句「${chip}」应直接命中`).toBe(expected[chip]);
      expect(result.direct?.prefillValue).toBe(chip);
    }
  });
});

describe("配方卡与分类卡数据", () => {
  it("每条配方都有标签和来源", () => {
    for (const recipe of WORKSHOP_RECIPES) {
      expect(recipe.tags.length).toBeGreaterThan(0);
      expect(recipe.source.url).toMatch(/^https:/);
    }
  });

  it("六个分类都有描述与配色 tone", () => {
    for (const { id } of WORKSHOP_CATEGORIES) {
      expect(WORKSHOP_CATEGORY_META[id].description.length).toBeGreaterThan(0);
      expect(WORKSHOP_CATEGORY_META[id].tone).toBe(id);
    }
  });
});

describe("formatTimeAgo", () => {
  const now = Date.parse("2026-11-22T12:00:00Z");
  it("按分钟/小时/天/周/月推进文案", () => {
    expect(formatTimeAgo(now - 30_000, now)).toBe("刚刚");
    expect(formatTimeAgo(now - 5 * 60_000, now)).toBe("5分钟前");
    expect(formatTimeAgo(now - 3 * 3_600_000, now)).toBe("3小时前");
    expect(formatTimeAgo(now - 2 * 86_400_000, now)).toBe("2天前");
    expect(formatTimeAgo(now - 14 * 86_400_000, now)).toBe("2周前");
    expect(formatTimeAgo(now - 60 * 86_400_000, now)).toBe("2个月前");
  });

  it("非法时间戳与未来时间按刚刚处理", () => {
    expect(formatTimeAgo(0, now)).toBe("刚刚");
    expect(formatTimeAgo(now + 60_000, now)).toBe("刚刚");
    expect(formatTimeAgo(Number.NaN, now)).toBe("刚刚");
  });
});

describe("使用计数与草稿（node 兜底）", () => {
  it("node 环境没有 localStorage：读取返回空且不抛错", () => {
    expect(readToolUsage()).toEqual([]);
    expect(readWorkshopDrafts()).toEqual([]);
  });
});

describe("Phase 2 · 注册表 schema 校验", () => {
  it("全部工具/准备中条目/配方都通过 zod 校验（含输入产物类型与可用条件）", () => {
    expect(() => assertWorkshopCatalogValid()).not.toThrow();
  });

  it("每个可用工具都声明了输入与产物类型", () => {
    for (const tool of WORKSHOP_TOOLS) {
      expect(tool.inputType.length).toBeGreaterThan(0);
      expect(tool.artifactType.length).toBeGreaterThan(0);
      expect(tool.availability.kind).toBe("ready");
    }
  });

  it("每个工具都如实声明成本来源（Phase 6 前置盘点）", () => {
    for (const tool of WORKSHOP_TOOLS) {
      expect(WORKSHOP_COST_LABELS[tool.cost.kind].length).toBeGreaterThan(0);
      expect(tool.cost.note.length).toBeGreaterThan(0);
    }
    expect(WORKSHOP_COST_LABELS[WORKSHOP_TOOLS.find((tool) => tool.id === "quote")!.cost.kind]).toBe("本地计算");
    expect(WORKSHOP_COST_LABELS[WORKSHOP_TOOLS.find((tool) => tool.id === "handdraw-cover")!.cost.kind]).toBe("生图调用");
  });
});

describe("Phase 2 · 同名作品按 ID 归属", () => {
  const knownProjectIds = new Set(["wsp-1", "wsp-2"]);
  const archiveMap = {
    [makeWorkKey("image-studio", "doc-cover-job-a")]: "wsp-1",
    [makeWorkKey("image-studio", "doc-cover-job-b")]: "wsp-2",
  };

  it("两个项目下的同名作品按 workKey（ID）各自归属，不按标题合并", () => {
    const keyA = makeWorkKey("image-studio", "doc-cover-job-a");
    const keyB = makeWorkKey("image-studio", "doc-cover-job-b");
    expect(resolveWorkProjectId(keyA, null, knownProjectIds, archiveMap)).toBe("wsp-1");
    expect(resolveWorkProjectId(keyB, null, knownProjectIds, archiveMap)).toBe("wsp-2");
  });

  it("指向不存在项目的链接不生效（防止跨库脏数据）", () => {
    const ghost = { [makeWorkKey("image-studio", "doc-cover-job-a")]: "wsp-404" };
    expect(resolveWorkProjectId(makeWorkKey("image-studio", "doc-cover-job-a"), null, knownProjectIds, ghost)).toBeNull();
  });

  it("文档原生 projectId 为 default 时视为未归档", () => {
    expect(resolveWorkProjectId(
      makeWorkKey("image-studio", "doc-x"), "default", knownProjectIds, {},
    )).toBeNull();
  });
});
