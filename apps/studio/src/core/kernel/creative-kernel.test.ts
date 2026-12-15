import { describe, expect, it } from "vitest";
import { runCreativeKernel, type KernelTools } from "./creative-kernel";

describe("CreativeKernel autonomous loop", () => {
  it("runs plan -> generate -> critique(fail) -> repair -> compose -> save", async () => {
    let calls = 0;
    let savedTitle = "";
    const tools: KernelTools = {
      async planBrief(goal) {
        return {
          refinedPrompt: `精炼：${goal}`,
          negativePrompt: "水印",
          suggestedRatio: "1:1",
          layoutNotes: "顶部留白",
          variants: [],
          model: "test-llm",
        };
      },
      async generateImage({ sourceImage }) {
        calls += 1;
        return {
          assetId: `sha-${calls}`,
          filePath: sourceImage ? "C:\\fixed.png" : "C:\\first.png",
          width: 1024,
          height: 1024,
        };
      },
      async critiqueImage() {
        return {
          passed: false,
          score: 58,
          issues: ["文字模糊"],
          fixPrompt: "保持构图，清晰化主体边缘",
          model: "test-vlm",
        };
      },
      async saveDocument(doc) {
        savedTitle = doc.title;
      },
    };

    const res = await runCreativeKernel(
      { goal: "高端香水新品海报", budget: { maxImageCalls: 2 } },
      tools,
    );

    expect(res.ok).toBe(true);
    expect(res.imageCallsUsed).toBe(2);
    expect(res.document?.children).toHaveLength(2);
    expect(savedTitle).toBe("高端香水新品海报");
    expect(res.traces.some((t) => t.id === "repair" && t.status === "done")).toBe(true);
  });

  it("enforces maxImageCalls budget guardrail", async () => {
    let calls = 0;
    const tools: KernelTools = {
      async planBrief() {
        return null;
      },
      async generateImage() {
        calls += 1;
        return { assetId: "sha-1", filePath: "C:\\first.png", width: 1024, height: 1024 };
      },
      async critiqueImage() {
        return { passed: false, score: 40, issues: ["构图偏左"], fixPrompt: "居中", model: "vlm" };
      },
      async saveDocument() {},
    };

    const res = await runCreativeKernel(
      { goal: "测试预算上限", budget: { maxImageCalls: 1 } },
      tools,
    );

    expect(res.ok).toBe(true);
    expect(res.imageCallsUsed).toBe(1);
    expect(calls).toBe(1);
    expect(res.traces.some((t) => t.id === "repair")).toBe(false);
  });

  it("stops cleanly when aborted via AbortSignal", async () => {
    const ac = new AbortController();
    const tools: KernelTools = {
      async planBrief() {
        ac.abort();
        return null;
      },
      async generateImage() {
        throw new Error("should not generate after abort");
      },
      async critiqueImage() {
        return null;
      },
      async saveDocument() {},
    };

    const res = await runCreativeKernel({ goal: "中止测试", signal: ac.signal }, tools);
    expect(res.ok).toBe(false);
    expect(res.aborted).toBe(true);
    expect(res.imageCallsUsed).toBe(0);
  });
});
