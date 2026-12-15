import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { App } from "../main";
import { save } from "../db";
import { project } from "../model";
import { analyzeNovel } from "../novel";
import { charCount } from "../text";

const TEXT = `
第一章 潮声
潮汐历法是海港城最古老的制度。潮汐历法规定，每次大潮为一月。
“你又在看潮汐历法？”守钟人问道。阿岑点头，她每天都在看潮汐历法。

第二章 盐路
盐洲贝壳路在退潮时露出。阿岑沿贝壳路去外洲收筐，回望海港城的灯。
“贝壳路今天会淹。”阿岑说道。守钟人摇头，指了指标尺。
`.repeat(8);

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

describe("参考小说学习 UI", () => {
  it("加载已学样项目，查看参考模版并生成候选", async () => {
    const p = project("参考测试", "一座靠潮汐计时的港城", "奇幻");
    p.reference = TEXT;
    p.filename = "参考.txt";
    p.referenceFormat = "txt";
    p.referenceChars = charCount(TEXT);
    p.referenceProfile = analyzeNovel(TEXT, "参考");
    await save(p);

    render(<App />);
    await waitFor(() => expect(screen.getByText("先写下一条设定。")).toBeTruthy(), { timeout: 8000 });

    const view = await screen.findByRole("button", { name: "查看模版" }, { timeout: 5000 });
    fireEvent.click(view);

    expect(await screen.findByText("可借鉴的设定方法")).toBeTruthy();
    expect(screen.getByText("摘要")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "参考模版" }));
    expect(screen.getAllByText(/使用边界/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "生成 3 条候选" }));
    await waitFor(() => expect(screen.getByText(/已生成 3 条参考候选/)).toBeTruthy(), { timeout: 5000 });
  });
});
