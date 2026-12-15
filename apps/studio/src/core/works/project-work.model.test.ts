import { describe, expect, it } from "vitest";
import { filterWorksForBrowser, makeWorkKey, type WorkItem, type WorkMedium } from "./project-work.model";

function work(id: string, medium: WorkMedium, title: string, overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    workKey: makeWorkKey(medium, id),
    id,
    projectId: null,
    medium,
    title,
    statusLabel: "可继续编辑",
    canResume: true,
    targetPage: "image",
    resumeContext: {},
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

// 13 张生图结果（超过首页最近 12 条）+ 1 个绘制动画工程。
const IMAGE_WORKS = Array.from({ length: 13 }, (_, index) =>
  work(`img-${index + 1}`, "image", `旧图 ${index + 1}`, {
    updatedAt: 1_700_000_000_000 - index * 1000,
    subtitle: `${1024 + index}×1024 · generate`,
  }),
);
const DRAWING_WORK = work("draw-1", "drawing", "A项目·图片绘制动画", {
  projectId: "proj-a",
  targetPage: "drawing",
  subtitle: "8.0s · 1275 笔 · 成片 2",
});
const ALL = [...IMAGE_WORKS, DRAWING_WORK];

describe("filterWorksForBrowser（查看全部作品）", () => {
  it("默认返回全部作品，且包含首页最近 12 条之外的旧图", () => {
    const result = filterWorksForBrowser(ALL);
    expect(result).toHaveLength(14);
    expect(result.map((item) => item.id)).toContain("img-13");
  });

  it("按作品类型筛选：生图结果 13 张（含第 13 张旧图）", () => {
    const images = filterWorksForBrowser(ALL, { medium: "image" });
    expect(images).toHaveLength(13);
    expect(images.every((item) => item.medium === "image")).toBe(true);
    expect(images.map((item) => item.id)).toContain("img-13");
  });

  it("按名称搜索（标题/媒介/副标题），大小写与空格不敏感", () => {
    expect(filterWorksForBrowser(ALL, { query: "旧图 13" })).toHaveLength(1);
    expect(filterWorksForBrowser(ALL, { query: "  旧图 1 " })).toHaveLength(5); // 1,10,11,12,13
    expect(filterWorksForBrowser(ALL, { query: "绘制动画" }).map((item) => item.id)).toEqual(["draw-1"]);
    expect(filterWorksForBrowser(ALL, { query: "不存在" })).toHaveLength(0);
  });

  it("按项目范围筛选：A 项目只显示绘制工程，未归档只显示旧图", () => {
    expect(filterWorksForBrowser(ALL, { projectFilter: "proj-a" }).map((item) => item.id)).toEqual(["draw-1"]);
    expect(filterWorksForBrowser(ALL, { projectFilter: "unarchived" })).toHaveLength(13);
  });

  it("类型 + 项目 + 搜索组合", () => {
    const result = filterWorksForBrowser(ALL, { projectFilter: "unarchived", medium: "image", query: "旧图 1" });
    expect(result.map((item) => item.id)).toEqual(["img-1", "img-10", "img-11", "img-12", "img-13"]);
  });
});
