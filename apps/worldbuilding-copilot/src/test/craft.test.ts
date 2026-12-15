import { describe, expect, it } from "vitest";
import { analyzeCraft, craftForPrompt, craftToMarkdown } from "../craft";
import { analyzeNovel } from "../novel";

const TEXT = Array.from({ length: 60 }, (_, i) => {
  const chapter = i + 1;
  const opening =
    i % 3 === 0
      ? `“你真的要去吗？”`
      : i % 3 === 1
        ? `陈歌冲出门去。`
        : `凌晨三点，城市还在沉睡。`;
  const rule =
    i % 2 === 0
      ? `这个场景的规则是：不能回头，必须在天亮前离开。`
      : `任务奖励是一枚铜币，但代价是失去一段记忆。完成试炼任务就能解锁一星恐怖场景。`;
  const ending =
    i % 2 === 0
      ? `门缝里传来一声惨叫。`
      : `这到底是怎么回事？`;
  return {
    title: `第${String(chapter).padStart(4, "0")}章 测试`,
    content: [opening, rule, `陈歌看着镜子，心里一阵发凉。`, `“鬼屋里什么都可能发生。”`, ending].join("\n"),
  };
});

describe("六维写作技法分析", () => {
  const report = analyzeCraft(TEXT);

  it("开篇钩子分布", () => {
    expect(report.hook.distribution.length).toBeGreaterThan(0);
    const top = report.hook.distribution[0];
    expect(top.percent).toBeGreaterThan(20);
    expect(report.hook.dominant).toContain(top.type);
  });

  it("章末钩有钩率", () => {
    expect(report.ending.hookRate).toBeGreaterThan(50);
    expect(report.ending.examples.length).toBeGreaterThan(0);
  });

  it("节奏曲线", () => {
    expect(report.pacing.intensity.length).toBe(6);
    expect(report.pacing.mean).toBeGreaterThan(0);
    expect(report.pacing.peak).toBeGreaterThanOrEqual(report.pacing.mean);
  });

  it("解锁节拍", () => {
    expect(report.unlock.beats.length).toBeGreaterThan(0);
    expect(report.unlock.summary).toContain("节点");
  });

  it("对白密度", () => {
    expect(report.dialogue.ratio).toBeGreaterThan(5);
  });

  it("悬念手法", () => {
    expect(report.suspense.devices.length).toBeGreaterThan(0);
    expect(report.suspense.devices[0].count).toBeGreaterThan(0);
  });

  it("公式与操作手册", () => {
    expect(report.formula.length).toBe(6);
    expect(report.playbook.length).toBe(6);
    expect(report.playbook[0]).toContain("开篇");
  });

  it("提示词摘要可压缩到限制内", () => {
    const prompt = craftForPrompt(report);
    expect(prompt.length).toBeLessThanOrEqual(1200);
    expect(prompt).toContain("技法画像");
  });

  it("Markdown 导出包含所有维度", () => {
    const md = craftToMarkdown(report, "测试书");
    expect(md).toContain("开篇钩子");
    expect(md).toContain("章末钩");
    expect(md).toContain("节奏曲线");
    expect(md).toContain("解锁节拍");
    expect(md).toContain("对白密度");
    expect(md).toContain("悬念手法");
    expect(md).toContain("使用边界");
  });
});
