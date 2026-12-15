import { describe, expect, it } from "vitest";
import { calculateToolkitQuote, composeHanddrawPrompt } from "./toolkit-model";

describe("工具集操作", () => {
  it("按工时、支出和费率计算保本报价并向上取分", () => {
    expect(calculateToolkitQuote(5, 60, 30, 10)).toEqual({
      labor: 300, cost: 330, feeRate: 0.1, minimumQuote: 366.67,
    });
    expect(calculateToolkitQuote(0.1, 88, 0, 0)?.minimumQuote).toBe(8.8);
  });

  it("拒绝负成本、无穷金额和导致无法保本的费率", () => {
    expect(calculateToolkitQuote(1, 40, -2, 3)).toBeNull();
    expect(calculateToolkitQuote(1, 40, Infinity, 3)).toBeNull();
    expect(calculateToolkitQuote(1, 40, 2, 100)).toBeNull();
  });

  it("把主题、画风、版式和配色组合成可提交的完整提示词", () => {
    const prompt = composeHanddrawPrompt(" 旧书交换日 ", "FB-004", "SC-001", "C-10");
    expect(prompt).toContain("画面主题：旧书交换日");
    expect(prompt).toContain("旧书纸纹");
    expect(prompt).toContain("下方放一幅完整主图");
    expect(prompt).toContain("鼠尾草绿");
    expect(composeHanddrawPrompt(" ", "FB-004", "SC-001", "C-10")).toBe("");
    expect(composeHanddrawPrompt("旧书交换日", "unknown", "SC-001", "C-10")).toBe("");
  });
});
