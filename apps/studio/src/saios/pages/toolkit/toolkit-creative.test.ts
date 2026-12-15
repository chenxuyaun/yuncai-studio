import { describe, expect, it, vi } from "vitest";
import { saiosRpc } from "../../saios-api";
import { buildLayeredCover } from "./toolkit-cover";
import {
  assemblePresentation, buildCoverImagePrompt, planCover, planPresentation, writePresentationContent,
} from "./toolkit-creative";
import { buildNativePresentation } from "./toolkit-pptx";

vi.mock("../../saios-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../saios-api")>()),
  saiosRpc: vi.fn(),
}));

const cover = {
  headline: "旧书交换日",
  subtitle: "社区读书会",
  scene: "阳光下交换书本的两个人",
  styleId: "FB-007",
  layoutId: "SC-001",
  colorId: "C-10",
  ratio: "3:4",
} as const;

const outline = {
  title: "客户春季活动提案",
  pages: [
    { title: "春季活动", focus: "让街区居民参与社区读书会" },
    { title: "执行计划", focus: "准备活动前的物料" },
    { title: "交付标准", focus: "确认宣传稿和会场材料" },
  ],
};
const content = {
  pages: [
    { page: 1, points: ["社区读书会"] },
    { page: 2, points: ["准备活动前的物料", "确认场地"] },
    { page: 3, points: ["逐项确认宣传稿和会场材料"] },
  ],
};

describe("工具集创作任务", () => {
  it("校验模型选项并把文字和插画装进相互独立的设计图层", async () => {
    vi.mocked(saiosRpc).mockResolvedValueOnce({ content: JSON.stringify(cover) });
    const plan = await planCover("做一张旧书交换日手绘封面");
    expect(buildCoverImagePrompt(plan)).toContain("文字将由画布另行排版");
    const doc = buildLayeredCover(plan, {
      sha256: "asset-id", filePath: "cover.png", width: 768, height: 1024,
      mime: "image/png", originalName: "cover.png", bytes: 10, createdAt: 1,
    }, "job-1");
    expect(doc.id).toBe("doc-cover-job-1");
    expect(doc.children.find(({ id }) => id === "cover-art")).toMatchObject({ type: "image", aiSource: { jobId: "job-1" } });
    expect(doc.children.find(({ id }) => id === "cover-title")).toMatchObject({ type: "text", text: cover.headline });
    expect(doc.children.find(({ id }) => id === "cover-subtitle")).toMatchObject({ type: "text", text: cover.subtitle });

    vi.mocked(saiosRpc).mockResolvedValueOnce({ content: JSON.stringify({ ...cover, styleId: "fabricated" }) });
    await expect(planCover("做一张手绘封面")).rejects.toThrow("超出可用范围");
  });

  it("用用户确认后的大纲生成逐页稿，拒绝页数或排序错误", async () => {
    vi.mocked(saiosRpc).mockResolvedValueOnce({ content: JSON.stringify(outline) });
    const planned = await planPresentation("做一份活动方案", 3);
    planned.pages[1].title = "用户确认的执行计划";
    vi.mocked(saiosRpc).mockResolvedValueOnce({ content: JSON.stringify(content) });
    const deck = await writePresentationContent("做一份活动方案", planned);
    expect(deck.slides[1].title).toBe("用户确认的执行计划");
    expect(() => assemblePresentation(outline, { pages: content.pages.toReversed() })).toThrow("顺序");
  });

  it("导出真实 PPTX，包括用户指定的配图", async () => {
    const deck = assemblePresentation(outline, content);
    deck.slides[1].imagePath = "mock-cover.png";
    const loadImage = vi.fn().mockResolvedValue({
      data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nm4cAAAAASUVORK5CYII=",
      width: 1,
      height: 1,
    });
    const blob = await buildNativePresentation(deck, loadImage);
    expect(loadImage).toHaveBeenCalledExactlyOnceWith("mock-cover.png");
    const signature = new Uint8Array(await blob.arrayBuffer()).slice(0, 4);
    expect([...signature]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(blob.size).toBeGreaterThan(1000);
  });
});
