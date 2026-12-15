import { describe, expect, it } from "vitest";
import type { EditorialDeck } from "../editorial-studio/editorial-types";
import type { StoryDetailResponse } from "../story-video-api";
import { computeV1TimelineLayout, createEmptyNleProject } from "./nle-engine";
import {
  alignVideoTrackToVoiceoverPacing,
  buildNleProjectFromEditorialDeck,
  buildNleProjectFromStoryDetail,
  computeOverlapCompensatedSpan,
  planFullAutoVideoScript,
  produceFullAutoNleProject,
  type AutoProduceDeps,
} from "./nle-auto-producer";
import type { NleMediaAsset } from "./nle-types";

function makeMockAsset(
  overrides: Partial<NleMediaAsset> & { sourcePath: string; mediaType: NleMediaAsset["mediaType"] },
): NleMediaAsset {
  return {
    id: `asset-${overrides.sourcePath}`,
    name: overrides.sourcePath.split(/[\\/]/).pop() ?? "file",
    durationSec: overrides.mediaType === "image" ? 5 : 4,
    hasAudio: overrides.mediaType !== "image",
    thumbs: [],
    addedAt: 1000,
    ...overrides,
  };
}

describe("nle-auto-producer", () => {
  it("compensates xfade overlap so V1 slot boundaries match voiceover cursors with zero cumulative drift", async () => {
    const durations = [2.4, 3.1, 1.9, 2.7];
    let ttsIdx = 0;
    let imgIdx = 0;
    const deps: AutoProduceDeps = {
      llmComplete: async () =>
        JSON.stringify({
          title: "零漂移测试成片",
          visualStylePrompt: "editorial photo",
          shots: durations.map((_, i) => ({
            label: `镜头 ${i + 1}`,
            narrationText: `第 ${i + 1} 句口播`,
            imagePrompt: `scene ${i + 1}`,
            transitionAfter: i < durations.length - 1 ? "dissolve" : "none",
          })),
        }),
      narrateTts: async (text) => {
        const d = durations[ttsIdx++];
        return {
          audioPath: `C:/tmp/vo_${ttsIdx}.mp3`,
          durationSec: d,
          cues: [
            {
              start: 0.1,
              end: d - 0.1,
              text,
              words: [
                { start: 0.1, end: d * 0.5, word: "第" },
                { start: d * 0.5, end: d - 0.1, word: "句" },
              ],
            },
          ],
          estimatedTiming: false,
          engine: "edge-tts",
        };
      },
      generateImage: async () => {
        imgIdx += 1;
        return { ok: true, path: `C:/tmp/img_${imgIdx}.png` };
      },
      importMedia: async (p) =>
        makeMockAsset({
          sourcePath: p,
          mediaType: p.endsWith(".mp3") ? "audio" : "image",
          durationSec: p.endsWith(".mp3") ? 3 : 5,
        }),
    };

    const bgmAsset = makeMockAsset({
      sourcePath: "C:/tmp/bgm.mp3",
      mediaType: "audio",
      durationSec: 45,
    });

    const result = await produceFullAutoNleProject(
      {
        topicOrScript: "零漂移对齐测试",
        ratio: "9:16",
        subtitlePreset: "douyin",
        visualMode: "ai_images",
        bgmAsset,
      },
      undefined,
      undefined,
      deps,
    );

    expect(result.warnings).toEqual([]);
    expect(result.project.videoTrack).toHaveLength(4);
    expect(result.project.voiceoverTrack).toHaveLength(4);
    expect(result.project.subtitleTrack).toHaveLength(4);
    expect(result.project.bgmTrack).toHaveLength(1);
    expect(result.project.bgmTrack[0].duckOnSpeech).toBe(true);

    const { slots } = computeV1TimelineLayout(result.project.videoTrack);
    for (let i = 0; i < durations.length; i++) {
      expect(
        Math.abs(slots[i].timelineStart - result.project.voiceoverTrack[i].timelineStart),
      ).toBeLessThan(0.01);
    }
    // 验证第 2 句字幕及词级高亮已正确叠加第 1 句配音时长偏移
    expect(result.project.subtitleTrack[1].start).toBeCloseTo(durations[0] + 0.1, 2);
    expect(result.project.subtitleTrack[1].words?.[0].start).toBeCloseTo(durations[0] + 0.1, 2);
  });

  it("handles LLM parse failure with deterministic shot splitting fallback", async () => {
    const plan = await planFullAutoVideoScript("第一点：先定声音。第二点：再配画面。第三点：导出微调。", {
      ratio: "16:9",
      subtitlePreset: "cinema",
      deps: { llmComplete: async () => "not-json-response" },
    });
    expect(plan.usedFallback).toBe(true);
    expect(plan.ratio).toBe("16:9");
    expect(plan.shots.length).toBeGreaterThanOrEqual(3);
    expect(plan.shots[plan.shots.length - 1].transitionAfter).toBe("none");
  });

  it("reports honest missing visual outcomes when AI image service fails without fake paths", async () => {
    const deps: AutoProduceDeps = {
      llmComplete: async () => null,
      narrateTts: async (text) => ({
        audioPath: "C:/tmp/vo_only.mp3",
        durationSec: 2.0,
        cues: [{ start: 0, end: 2.0, text }],
        estimatedTiming: false,
        engine: "edge-tts",
      }),
      generateImage: async () => ({ ok: false, error: "未配置图片模型" }),
      importMedia: async (p) => makeMockAsset({ sourcePath: p, mediaType: "audio", durationSec: 2.0 }),
    };

    const res = await produceFullAutoNleProject(
      { topicOrScript: "一段无视觉素材的口播。第二句测试。", visualMode: "ai_images" },
      undefined,
      undefined,
      deps,
    );

    expect(res.project.voiceoverTrack.length).toBeGreaterThanOrEqual(2);
    expect(res.project.videoTrack).toHaveLength(0);
    expect(res.visualOutcomes.every((v) => v.status === "missing" && v.sourcePath === null)).toBe(true);
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  it("drives I2V video clips with previous-shot continuity references in ai_videos mode", async () => {
    const receivedRefs: Array<string[] | undefined> = [];
    const deps: AutoProduceDeps = {
      llmComplete: async () => null,
      narrateTts: async (text) => ({
        audioPath: "C:/tmp/vo_vid.mp3",
        durationSec: 2.5,
        cues: [{ start: 0, end: 2.5, text }],
        estimatedTiming: false,
        engine: "edge-tts",
      }),
      generateImage: async (prompt, _ratio, _sig, sourceImages) => {
        receivedRefs.push(sourceImages);
        const idx = receivedRefs.length;
        return { ok: true, path: `C:/tmp/kf_${idx}.png` };
      },
      generateVideoClip: async (req) => ({
        ok: true,
        path: `${req.firstFramePath?.replace(".png", "")}.mp4`,
      }),
      importMedia: async (p) =>
        p.endsWith(".mp4")
          ? makeMockAsset({ sourcePath: p, mediaType: "video", durationSec: 4.0 })
          : makeMockAsset({ sourcePath: p, mediaType: "audio", durationSec: 2.5 }),
    };

    const res = await produceFullAutoNleProject(
      { topicOrScript: "雪夜重逢第一镜。樱花坡道第二镜。夏末约定第三镜。", visualMode: "ai_videos" },
      undefined,
      undefined,
      deps,
    );

    expect(res.project.videoTrack.length).toBeGreaterThanOrEqual(3);
    expect(res.project.videoTrack.every((v) => v.mediaType === "video")).toBe(true);
    expect(receivedRefs).toHaveLength(3);
  });

  it("converts EditorialDeck PNGs into a 9:16 contain multitrack project locked to voiceover", async () => {
    const deck = {
      id: "deck-1",
      topic: "工作效率",
      angleTitle: "三步法",
      themeId: "warm-paper",
      issueLabel: "VOL.01",
      authorMark: "云章",
      pages: [
        { id: "p1", layout: "cover", kicker: "01", title: "第一页封面", subtitle: "精简流程" },
        { id: "p2", layout: "checklist", kicker: "02", title: "第二页清单", subtitle: "立刻上手" },
      ],
      postTitle: "三步效率卡",
      postBody: "正文",
      postTags: ["效率"],
      updatedAt: 1,
    } as unknown as EditorialDeck;

    const { project, warnings } = await buildNleProjectFromEditorialDeck(
      deck,
      ["C:/cards/01.png", "C:/cards/02.png"],
      { withVoiceover: true },
      undefined,
      {
        narrateTts: async (txt) => ({
          audioPath: `C:/tmp/${txt.slice(0, 4)}.mp3`,
          durationSec: 3.0,
          cues: [{ start: 0, end: 3.0, text: txt }],
          estimatedTiming: false,
          engine: "edge-tts",
        }),
        importMedia: async (p) =>
          makeMockAsset({
            sourcePath: p,
            mediaType: p.endsWith(".png") ? "image" : "audio",
            durationSec: p.endsWith(".png") ? 5 : 3.0,
          }),
      },
    );

    expect(warnings).toEqual([]);
    expect(project.ratio).toBe("9:16");
    expect(project.subtitlePreset).toBe("editorial");
    expect(project.videoTrack).toHaveLength(2);
    expect(project.videoTrack[0].fit).toBe("blur_fill");
    expect(project.voiceoverTrack).toHaveLength(2);
    const { slots } = computeV1TimelineLayout(project.videoTrack);
    expect(slots[1].timelineStart).toBeCloseTo(3.0, 2);
  });

  it("converts StoryDetailResponse shots with preview media and dialogue into an NLE project", async () => {
    const detail = {
      story: {
        storyId: "st-1",
        title: "雨夜疑云",
        adaptationPolicy: { aspectRatio: "16:9", visualStyleSummary: "" },
      },
      assets: [],
      shots: [
        {
          shotId: "s1",
          shotPurpose: "雨街开场",
          durationSec: 4,
          filmDsl: {
            audio: {
              dialogue: [{ speakerAssetId: "char-1", text: "今夜雨下得太大了", emotion: "tense" }],
            },
            transitionOut: { type: "fade" },
          },
          compiledPrompts: { audioPrompt: { voiceoverOrDialogue: "今夜雨下得太大了" } },
          previewVideoPath: "C:/story/s1.mp4",
          previewKeyframePath: "C:/story/s1.png",
          previewAudioPath: "C:/story/s1.mp3",
        },
        {
          shotId: "s2",
          shotPurpose: "推门入室",
          durationSec: 3.2,
          filmDsl: { audio: { dialogue: [] }, transitionOut: { type: "none" } },
          compiledPrompts: { audioPrompt: { voiceoverOrDialogue: "" } },
          previewVideoPath: null,
          previewKeyframePath: "C:/story/s2.png",
          previewAudioPath: null,
        },
      ],
    } as unknown as StoryDetailResponse;

    const { project } = await buildNleProjectFromStoryDetail(detail, undefined, undefined, {
      narrateTts: async (t) => ({
        audioPath: "C:/tmp/s_gen.mp3",
        durationSec: 2.5,
        cues: [{ start: 0, end: 2.5, text: t }],
        estimatedTiming: false,
        engine: "edge-tts",
      }),
      importMedia: async (p) =>
        makeMockAsset({
          sourcePath: p,
          mediaType: p.endsWith(".mp4") ? "video" : p.endsWith(".png") ? "image" : "audio",
          durationSec: p.endsWith(".mp4") ? 4 : p.endsWith(".mp3") ? 3.8 : 5,
        }),
    });

    expect(project.ratio).toBe("16:9");
    expect(project.videoTrack).toHaveLength(2);
    expect(project.videoTrack[0].mediaType).toBe("video");
    expect(project.videoTrack[1].mediaType).toBe("image");
    expect(project.voiceoverTrack).toHaveLength(1);
    expect(project.subtitleTrack).toHaveLength(1);
  });

  it("aligns existing V1 clips cleanly to A1 voiceover boundaries", () => {
    const base = createEmptyNleProject("节奏对齐");
    base.videoTrack = [
      {
        id: "v1",
        assetId: "a1",
        sourcePath: "C:/1.png",
        mediaType: "image",
        label: "图1",
        sourceStart: 0,
        sourceEnd: 5,
        sourceDuration: 5,
        speed: 1,
        volume: 1,
        fit: "cover",
        transitionAfter: "dissolve",
        transitionDuration: 0.4,
        hasAudio: false,
        thumbs: [],
      },
      {
        id: "v2",
        assetId: "a2",
        sourcePath: "C:/2.png",
        mediaType: "image",
        label: "图2",
        sourceStart: 0,
        sourceEnd: 5,
        sourceDuration: 5,
        speed: 1,
        volume: 1,
        fit: "cover",
        transitionAfter: "none",
        transitionDuration: 0.4,
        hasAudio: false,
        thumbs: [],
      },
    ];
    base.voiceoverTrack = [
      {
        id: "vo1",
        sourcePath: "C:/vo1.mp3",
        label: "口播1",
        timelineStart: 0,
        sourceStart: 0,
        sourceEnd: 2.2,
        sourceDuration: 2.2,
        volume: 1,
        fadeIn: 0,
        fadeOut: 0,
        duckOnSpeech: false,
      },
      {
        id: "vo2",
        sourcePath: "C:/vo2.mp3",
        label: "口播2",
        timelineStart: 2.2,
        sourceStart: 0,
        sourceEnd: 3.6,
        sourceDuration: 3.6,
        volume: 1,
        fadeIn: 0,
        fadeOut: 0,
        duckOnSpeech: false,
      },
    ];

    const aligned = alignVideoTrackToVoiceoverPacing(base);
    const { slots, totalDurationSec } = computeV1TimelineLayout(aligned.videoTrack);
    expect(slots[1].timelineStart).toBeCloseTo(2.2, 2);
    expect(totalDurationSec).toBeCloseTo(5.8, 2);

    const spanCheck = computeOverlapCompensatedSpan(0.5, 2.0, "fade", 0.4);
    expect(spanCheck.transitionAfter).toBe("none");
  });
});
