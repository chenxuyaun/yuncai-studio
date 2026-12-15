import { describe, expect, it } from "vitest";
import { buildNativePresentation, type PresentationImage } from "./toolkit-pptx";

const deck = {
  title: "春季活动提案",
  slides: [
    { title: "封面", points: ["给品牌客户的春季活动提案"] },
    { title: "目标", points: ["提升到店率", "覆盖三个城市"] },
    { title: "上线安排", points: ["4 月预热", "5 月正式上线"] },
  ],
};

describe("buildNativePresentation", () => {
  it("生成非空、可被 Office 识别的 PPTX（ZIP 头）", async () => {
    const blob = await buildNativePresentation(deck, async () => {
      throw new Error("本用例不带配图，不应读取图片");
    });
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.size).toBeGreaterThan(2_000);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    // OOXML 是 ZIP：50 4B 03 04
    expect([bytes[0], bytes[1], bytes[2], bytes[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it("配图尺寸无效时明确失败，不悄悄生成缺图文件", async () => {
    const withImage = {
      ...deck,
      slides: deck.slides.map((slide, index) => (index === 0 ? { ...slide, imagePath: "/tmp/cover.png" } : slide)),
    };
    const invalid: PresentationImage = { data: "data:image/png;base64,AA==", width: 0, height: 0 };
    await expect(buildNativePresentation(withImage, async () => invalid)).rejects.toThrow("尺寸无效");
  });
});
