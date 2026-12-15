import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  createEmptyAutoCutState,
  type AutoCutProjectState,
} from "../../core/video/autocut-engine";
import { Sidebar } from "../components/Sidebar";
import {
  buildFallbackAutoCutPlan,
  parseAutoCutAiPlan,
  planAutoCutControlledEdit,
} from "./autocut-api";

function makeSampleAutoCutState(): AutoCutProjectState {
  const base = createEmptyAutoCutState();
  return {
    ...base,
    title: "测试访谈剪辑",
    sourcePath: "D:/videos/sample.mp4",
    probe: {
      path: "D:/videos/sample.mp4",
      fileName: "sample.mp4",
      fileSize: 1024000,
      fingerprint: "abc",
      durationSec: 30,
      formatName: "mp4",
      hasVideo: true,
      hasAudio: true,
      isVfr: false,
      rotationDeg: 0,
      warnings: [],
    },
    suggestions: [
      {
        id: "sug-1",
        kind: "remove_silence",
        start: 5,
        end: 9,
        cutStart: 5,
        cutEnd: 9,
        source: "ffmpeg",
        confidence: 0.94,
        reason: "静音 4.0s",
        needsReview: false,
        defaultAccepted: true,
      },
    ],
    acceptedSuggestionIds: [],
    segments: [{ id: "seg-1", start: 0, end: 30, label: "原片全段" }],
  };
}

describe("autocut-api & AI controlled edit planner", () => {
  it("parses deterministic fallback edit commands for silence, range cut, ratio and subtitles", () => {
    const state = makeSampleAutoCutState();
    const res = buildFallbackAutoCutPlan(
      "帮我去静音，删掉 12.5 到 15.0 秒，改 9:16 竖屏并开启烧录字幕",
      state,
    );
    expect(res.actions).toEqual([
      { action: "accept_all_silences" },
      { action: "cut_range", start: 12.5, end: 15 },
      { action: "set_ratio", ratio: "9:16" },
      { action: "set_subtitle_mode", subtitleMode: "burn" },
    ]);
  });

  it("extracts valid JSON from fenced markdown LLM replies and rejects empty payloads", () => {
    const valid = parseAutoCutAiPlan(
      '```json\n{"summary":"去静音切竖屏","actions":[{"action":"accept_all_silences"},{"action":"set_ratio","ratio":"9:16"}]}\n```',
    );
    expect(valid?.summary).toBe("去静音切竖屏");
    expect(valid?.actions).toHaveLength(2);
    expect(parseAutoCutAiPlan("not json")).toBeNull();
    expect(parseAutoCutAiPlan('{"summary":"empty","actions":[]}')).toBeNull();
  });

  it("dry-runs LLM controlled edit plan with accurate before/after duration preview and safe fallback", async () => {
    const state = makeSampleAutoCutState();

    const llmPreview = await planAutoCutControlledEdit(
      "把静音删掉并导出竖屏",
      state,
      async () =>
        JSON.stringify({
          summary: "裁剪 5s-9s 静音并切换 9:16",
          actions: [
            { action: "accept_all_silences" },
            { action: "set_ratio", ratio: "9:16" },
          ],
        }),
    );

    expect(llmPreview.usedFallback).toBe(false);
    expect(llmPreview.beforeDurationSec).toBe(30);
    expect(llmPreview.afterDurationSec).toBe(26);
    expect(llmPreview.afterSegmentCount).toBe(2);
    expect(llmPreview.afterRatio).toBe("9:16");
    expect(llmPreview.errors).toEqual([]);

    const fallbackPreview = await planAutoCutControlledEdit(
      "删掉 00:10 至 00:15",
      state,
      async () => null,
    );
    expect(fallbackPreview.usedFallback).toBe(true);
    expect(fallbackPreview.afterDurationSec).toBe(25);
    expect(fallbackPreview.afterSegmentCount).toBe(2);
  });

  it("mounts the 视频剪辑 navigation item in Sidebar when enabled", () => {
    const html = renderToStaticMarkup(
      createElement(Sidebar, {
        view: "autocut",
        setView: () => {},
        projects: [],
        currentId: "",
        onOpen: () => {},
        onNew: () => {},
        busy: false,
        availableViews: ["inspire", "creator-flow", "autocut", "works", "browser"],
      }),
    );
    expect(html).toContain("视频剪辑");
  });
});
