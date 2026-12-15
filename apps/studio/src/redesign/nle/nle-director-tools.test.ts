import { describe, expect, it } from "vitest";
import { applyNleSnapshot, createEmptyNleProject } from "./nle-engine";
import { runAiDirectorTurn } from "./nle-director-tools";
import type { NleDirectorContextAnchor, NleVideoClip } from "./nle-types";

function makeClip(partial: Partial<NleVideoClip> & { id: string }): NleVideoClip {
  return {
    assetId: "a1",
    sourcePath: "D:/clips/a.mp4",
    mediaType: "video",
    label: "主镜",
    sourceStart: 0,
    sourceEnd: 3,
    sourceDuration: 10,
    speed: 1,
    volume: 1,
    fit: "contain",
    transitionAfter: "none",
    transitionDuration: 0.5,
    hasAudio: true,
    thumbs: [],
    ...partial,
  };
}

describe("nle-director-tools ReAct & deterministic ripple editing", () => {
  it("executes multi-tool director turn with anchor context and supports undo snapshot restore", async () => {
    const st = createEmptyNleProject("AI 导演测试");
    st.ratio = "9:16";
    st.videoTrack = [
      makeClip({ id: "v1", label: "开场奔跑", sourceStart: 0, sourceEnd: 3 }),
      makeClip({ id: "v2", label: "主角拔剑", sourceStart: 0, sourceEnd: 3 }),
      makeClip({ id: "v3", label: "敌军压境", sourceStart: 0, sourceEnd: 3 }),
    ];
    st.subtitleTrack = [
      { id: "s1", start: 0.2, end: 2.5, text: "夜色已深" },
      { id: "s2", start: 6.2, end: 8.5, text: "决战一触即发" },
    ];

    const anchors: NleDirectorContextAnchor[] = [
      {
        id: "anc-1",
        kind: "video",
        targetId: "v2",
        label: "#2 主角拔剑",
        startSec: 3,
        endSec: 6,
      },
    ];

    let callCount = 0;
    const result = await runAiDirectorTurn({
      userPrompt: "把主角拔剑延长2秒让压迫感更强，加上模糊填充和重击音效",
      state: st,
      anchors,
      deps: {
        customLlm: async () => {
          callCount += 1;
          if (callCount === 1) {
            return JSON.stringify({
              thought: "先按锚点延长v2 2秒并顺延后续字幕，同时开启blur_fill和重击音效",
              toolCalls: [
                { name: "extend_or_trim_shot_ripple", args: { clipId: "v2", deltaSec: 2 } },
                {
                  name: "update_shot_style_and_transition",
                  args: { clipId: "v2", transitionAfter: "flash", fit: "blur_fill" },
                },
                {
                  name: "sync_voiceover_and_sfx",
                  args: { action: "add_sfx", preset: "sfx_boom", timelineStart: 3.0 },
                },
              ],
              reply: "已将「主角拔剑」延长 2 秒并重排后续字幕，启用模糊填充背景、闪白转场与重击音效。",
              done: true,
            });
          }
          return null;
        },
        generateAudioPreset: async (preset, dur) => ({
          sourcePath: `C:/audio/${preset}.mp3`,
          durationSec: dur,
          label: "电影重击",
          waveformPeaks: [0.9, 0.4, 0.1],
        }),
      },
    });

    expect(result.usedFallback).toBe(false);
    expect(result.impacts).toHaveLength(3);
    expect(result.nextState.videoTrack[1].sourceEnd).toBeCloseTo(5, 2);
    expect(result.nextState.videoTrack[1].fit).toBe("blur_fill");
    expect(result.nextState.videoTrack[1].transitionAfter).toBe("flash");
    expect(result.nextState.subtitleTrack[1].start).toBeCloseTo(8.2, 2);
    expect(result.nextState.bgmTrack).toHaveLength(1);
    expect(result.undoSnapshot).toBeDefined();

    // 撤销快照可完整回退
    const restored = applyNleSnapshot(result.nextState, result.undoSnapshot!);
    expect(restored.videoTrack[1].sourceEnd).toBe(3);
    expect(restored.subtitleTrack[1].start).toBe(6.2);
    expect(restored.bgmTrack).toHaveLength(0);
  });

  it("handles offline deterministic fallback for extend + blur_fill + flash + boom + title", async () => {
    const st = createEmptyNleProject("离线导演规则兜底");
    st.ratio = "9:16";
    st.videoTrack = [
      makeClip({ id: "v1", label: "第1镜", sourceStart: 0, sourceEnd: 3 }),
      makeClip({ id: "v2", label: "第2镜", sourceStart: 0, sourceEnd: 3 }),
    ];
    st.subtitleTrack = [{ id: "s2", start: 3.5, end: 5.5, text: "高潮来了" }];

    const res = await runAiDirectorTurn({
      userPrompt: "把第2镜延长1.5秒，全部模糊填充去黑边，加个闪白和重击音效，加标题：巅峰对决",
      state: st,
      deps: {
        customLlm: async () => null,
        generateAudioPreset: async (preset, dur) => ({
          sourcePath: `C:/audio/${preset}.mp3`,
          durationSec: dur,
          label: "重击音效",
        }),
      },
    });

    expect(res.usedFallback).toBe(true);
    expect(res.nextState.videoTrack[1].sourceEnd).toBeCloseTo(4.5, 2);
    expect(res.nextState.videoTrack.every((c) => c.fit === "blur_fill")).toBe(true);
    expect(res.nextState.videoTrack[0].transitionAfter).toBe("flash");
    expect(res.nextState.bgmTrack).toHaveLength(1);
    expect(res.nextState.overlayTrack).toHaveLength(1);
    expect(res.nextState.overlayTrack[0].text).toBe("巅峰对决");
  });

  it("routes smart mashup and beat-sync prompts cleanly through beat_sync_mashup fallback", async () => {
    const st = createEmptyNleProject("智能混剪导演路由测试");
    st.videoTrack = [makeClip({ id: "v1", label: "主片段", sourceStart: 0, sourceEnd: 8, sourceDuration: 8 })];
    st.bgmTrack = [
      {
        id: "b1",
        sourcePath: "D:/piano.mp3",
        label: "piano",
        timelineStart: 0,
        sourceStart: 0,
        sourceEnd: 8,
        sourceDuration: 8,
        volume: 0.6,
        fadeIn: 0.2,
        fadeOut: 0.4,
        duckOnSpeech: false,
        waveformPeaks: Array.from({ length: 48 }, (_, i) => (i > 0 && i % 10 === 0 ? 0.94 : 0.18)),
      },
    ];
    const res = await runAiDirectorTurn({
      userPrompt: "按自然镜边界与音乐起伏智能混剪全片",
      state: st,
      deps: { customLlm: async () => null },
    });
    expect(res.usedFallback).toBe(true);
    expect(res.impacts.some((i) => i.tool === "beat_sync_mashup")).toBe(true);
    expect(res.nextState.videoTrack.length).toBeGreaterThanOrEqual(2);
  });
});
