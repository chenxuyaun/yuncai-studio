import { describe, expect, it } from "vitest";
import {
  buildFallbackCards,
  inferTemplateHeuristic,
  NEWSPIC_RATIOS,
  NEWSPIC_TEMPLATES,
} from "./wechat-newspic-cards";

describe("wechat-newspic-cards", () => {
  it("provides 6 visual templates (including handraw-sketch) and 4 aspect ratios", () => {
    expect(NEWSPIC_TEMPLATES.length).toBe(6);
    expect(NEWSPIC_TEMPLATES.some((t) => t.id === "handraw-sketch" && t.handDrawn)).toBe(true);
    expect(NEWSPIC_RATIOS.map((r) => r.id)).toEqual(["3:4", "1:1", "4:3", "16:9"]);
  });

  it("matches templates heuristically based on article topic and tone", () => {
    expect(inferTemplateHeuristic("普通人高效学习的5个步骤清单", "第一，先列目标；第二，每天复盘").templateId).toBe("checklist-clean");
    expect(inferTemplateHeuristic("大模型算力架构评测与token对比", "从芯片和算法基准看开源模型").templateId).toBe("midnight-tech");
    expect(inferTemplateHeuristic("张朝阳热榜刷屏：搜狐不碰大模型", "评论区争议很大，揭秘背后的现金流").templateId).toBe("cinnabar-impact");
  });

  it("extracts cover + point cards cleanly as deterministic fallback", () => {
    const cards = buildFallbackCards(
      "测试标题",
      "测试摘要",
      "### 一、场景切入\n第一段核心论据。\n\n### 二、方法清单\n第二段方法。",
      4,
    );
    expect(cards).toHaveLength(4);
    expect(cards[0]?.kind).toBe("cover");
    expect(cards[1]?.kind).toBe("point");
    expect(cards[1]?.title).toContain("场景切入");
  });
});
