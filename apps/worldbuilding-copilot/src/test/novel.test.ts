import { describe, expect, it } from "vitest";
import { analyzeNovel, candidatesFromReference, splitChapters } from "../novel";

const TEXT = `
第一章 潮声
潮汐历法是海港城最古老的制度。潮汐历法规定，每次大潮为一月。
“你又在看潮汐历法？”守钟人问道。阿岑点头，她每天都在看潮汐历法。
海港城的议会与船户共同维护潮汐历法，任何争议都要查东堤标尺。

第二章 盐路
盐洲贝壳路在退潮时露出。阿岑沿贝壳路去外洲收筐，回望海港城的灯。
“贝壳路今天会淹。”阿岑说道。守钟人摇头，指了指标尺。
盐洲贝壳路的路权归议会，船户轮值签发渡牌。阿岑只能等渡牌。
`.repeat(6);

describe("参考小说本地学样", () => {
  it("按章标题切分", () => {
    const chapters = splitChapters(TEXT);
    expect(chapters.length).toBeGreaterThan(1);
    expect(chapters[0].title).toContain("第一章");
  });

  it("生成语感、命名、方法与节选", () => {
    const profile = analyzeNovel(TEXT, "测试参考");
    expect(profile.stats.chars).toBeGreaterThan(500);
    expect(profile.tone.length).toBeGreaterThan(0);
    expect(profile.methods.length).toBeGreaterThan(3);
    expect(profile.naming.length).toBeGreaterThan(4);
    expect(profile.template).toContain("测试参考");
    expect(profile.template).toContain("使用边界");
    expect(profile.excerpts.length).toBeGreaterThan(0);
    expect(profile.terms.some((term) => term.name.includes("潮汐历法"))).toBe(true);
  });

  it("从参考派生 3 条候选，且不复制专名", () => {
    const profile = analyzeNovel(TEXT, "测试参考");
    const project = { name: "新世界", pitch: "一座靠潮汐计时的城" };
    const candidates = candidatesFromReference(project, profile);
    expect(candidates).toHaveLength(3);
    for (const candidate of candidates) {
      expect(candidate.body).not.toContain("潮汐历法");
      expect(candidate.body).not.toContain("海港城");
      expect(candidate.body).not.toContain("阿岑");
    }
  });
});
