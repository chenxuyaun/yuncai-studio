import { describe, expect, it } from "vitest";
import { createEmptyAutoCutState } from "../../core/video/autocut-engine";
import { buildFallbackAiDirectorPlan, planAiDirectorAssembly } from "./nle-api";
import {
  appendAssetToState,
  applyNleSnapshot,
  computeAudioEnvelopeGain,
  computeTotalProjectDuration,
  computeV1TimelineLayout,
  computeVideoOsWorldStatus,
  createEmptyNleProject,
  createTextOverlayClip,
  duplicateSelectionInProject,
  ensureVideoOsMeta,
  extendOrTrimV1ClipWithRipple,
  extractAudioFromVideoClip,
  auditNleTimelineHealth,
  hydrateNleProjectFromVideoRecord,
  pushNleHistory,
  recommendedFitForAsset,
  relinkAssetMediaInProject,
  resolveCompositeFrameAt,
  resyncSubtitleCueWords,
  rippleDeleteTimelineRange,
  rippleDeleteV1Clip,
  serializeNleProjectToVideoRecord,
  snapTimeToTargets,
  splitAudioClipAtTimelineTime,
  splitLongSubtitleCuesByClause,
  splitOverlayClipAtTimelineTime,
  splitSubtitleCueAtTimelineTime,
  splitV1ClipAtTimelineTime,
  withVideoOsVersion,
} from "./nle-engine";
import type { NleMediaAsset, NleVideoClip } from "./nle-types";

function makeClip(partial: Partial<NleVideoClip> & { id: string }): NleVideoClip {
  return {
    assetId: "a1",
    sourcePath: "D:/clips/a.mp4",
    mediaType: "video",
    label: "镜头",
    sourceStart: 0,
    sourceEnd: 4,
    sourceDuration: 10,
    speed: 1,
    volume: 1,
    fit: "cover",
    transitionAfter: "none",
    transitionDuration: 0.5,
    hasAudio: true,
    thumbs: [],
    ...partial,
  };
}

describe("nle-engine multi-track & transcript-coupled editing", () => {
  it("computes sequential V1 timeline offsets matching Rust xfade overlap math", () => {
    const clips: NleVideoClip[] = [
      makeClip({ id: "v1", sourceStart: 0, sourceEnd: 4, transitionAfter: "fade", transitionDuration: 0.5 }),
      makeClip({ id: "v2", mediaType: "image", sourceStart: 0, sourceEnd: 3, transitionAfter: "none" }),
    ];
    const layout = computeV1TimelineLayout(clips);
    expect(layout.slots).toHaveLength(2);
    expect(layout.slots[0].timelineStart).toBe(0);
    expect(layout.slots[0].overlapAfter).toBe(0.5);
    expect(layout.slots[1].timelineStart).toBe(3.5);
    expect(layout.totalDurationSec).toBe(6.5);
  });

  it("resolves speed-scaled media time and active word index at playhead", () => {
    const state = createEmptyNleProject("多轨测试");
    state.videoTrack = [
      makeClip({ id: "v1", sourceStart: 2, sourceEnd: 6, speed: 1.5 }),
    ];
    state.subtitleTrack = [
      {
        id: "s1",
        start: 0.2,
        end: 2.0,
        text: "你好世界",
        words: [
          { start: 0.2, end: 0.8, word: "你好" },
          { start: 0.8, end: 2.0, word: "世界" },
        ],
      },
    ];

    const frame = resolveCompositeFrameAt(state, 1.0);
    expect(frame.activeSlot?.clip.id).toBe("v1");
    expect(frame.mediaTimeSec).toBe(3.5);
    expect(frame.activeSubtitle?.id).toBe("s1");
    expect(frame.activeWordIndex).toBe(1);
  });

  it("splits V1 clip cleanly at playhead and supports Descript-style ripple delete", () => {
    const state = createEmptyNleProject();
    state.videoTrack = [makeClip({ id: "v1", sourceStart: 0, sourceEnd: 10 })];
    state.subtitleTrack = [
      { id: "sub-1", start: 2, end: 4, text: "删掉这句" },
      { id: "sub-2", start: 6, end: 8, text: "保留后半句" },
    ];

    const split = splitV1ClipAtTimelineTime(state.videoTrack, 4.5);
    expect(split).toHaveLength(2);
    expect(split?.[0].sourceEnd).toBe(4.5);
    expect(split?.[1].sourceStart).toBe(4.5);

    const rippled = rippleDeleteTimelineRange(state, 2, 4);
    expect(rippled.videoTrack).toHaveLength(2);
    expect(rippled.videoTrack[0].sourceEnd).toBe(2);
    expect(rippled.videoTrack[1].sourceStart).toBe(4);
    expect(rippled.subtitleTrack).toHaveLength(1);
    expect(rippled.subtitleTrack[0]).toMatchObject({ id: "sub-2", start: 4, end: 6 });

    const afterClipRemove = rippleDeleteV1Clip(rippled, rippled.videoTrack[0].id);
    expect(afterClipRemove.videoTrack).toHaveLength(1);
    expect(afterClipRemove.subtitleTrack[0].start).toBe(2);
  });

  it("snaps time within threshold and appends mixed assets to V1 / A2 cleanly", () => {
    expect(snapTimeToTargets(3.91, [0, 4, 8], 0.15)).toEqual({ snappedSec: 4, guideSec: 4 });
    expect(snapTimeToTargets(3.2, [0, 4, 8], 0.15)).toEqual({ snappedSec: 3.2, guideSec: null });

    let st = createEmptyNleProject();
    const bgm: NleMediaAsset = {
      id: "bgm-a",
      name: "bgm.mp3",
      sourcePath: "D:/audio/bgm.mp3",
      mediaType: "audio",
      durationSec: 20,
      hasAudio: true,
      thumbs: [],
      addedAt: 1,
    };
    st = appendAssetToState(st, bgm, "bgm");
    expect(st.bgmTrack).toHaveLength(1);
    expect(st.bgmTrack[0].duckOnSpeech).toBe(true);
  });

  it("roundtrips v2 NLE records and transparently upgrades legacy v1 autocut projects", async () => {
    const nle = createEmptyNleProject("混剪成品");
    nle.projectId = "vidp-1";
    nle.ratio = "9:16";
    nle.videoTrack = [makeClip({ id: "c1", sourceStart: 1, sourceEnd: 5 })];
    const rec = serializeNleProjectToVideoRecord(nle);
    expect(rec.kind).toBe("autocut");
    const hydrated = hydrateNleProjectFromVideoRecord(rec);
    expect(hydrated.ratio).toBe("9:16");
    expect(hydrated.videoTrack[0].sourceStart).toBe(1);

    // 兼容升级 v1 单视频工程
    const legacy = createEmptyAutoCutState();
    legacy.sourcePath = "D:/videos/old.mp4";
    legacy.segments = [{ id: "seg1", start: 0, end: 6, label: "旧片段" }];
    const upgraded = hydrateNleProjectFromVideoRecord({
      ...rec,
      autocutState: legacy,
    });
    expect(upgraded.videoTrack).toHaveLength(1);
    expect(upgraded.videoTrack[0].sourcePath).toBe("D:/videos/old.mp4");

    // AI 导演编排预览校验（含离线兜底与 LLM 路径）
    let st = createEmptyNleProject();
    st = appendAssetToState(st, {
      id: "a1",
      name: "clip1.mp4",
      sourcePath: "D:/clips/clip1.mp4",
      mediaType: "video",
      durationSec: 8,
      hasAudio: true,
      thumbs: [],
      addedAt: 1,
    });
    const fb = buildFallbackAiDirectorPlan("改 9:16 竖屏小红书风格", st, {
      source: "fallback",
      highlights: [
        {
          sourcePath: "D:/clips/clip1.mp4",
          inSec: 1,
          outSec: 4,
          label: "开场高光",
          score: 0.9,
          summary: "主体清晰",
        },
      ],
    });
    expect(fb.targetRatio).toBe("9:16");
    expect(fb.targetPreset).toBe("xhs");
    expect(fb.clips).toHaveLength(1);

    const llmPlan = await planAiDirectorAssembly("竖屏快节奏", st, async () =>
      JSON.stringify({
        summary: "精选高光 3.5 秒",
        ratio: "9:16",
        subtitlePreset: "douyin",
        clips: [{ sourcePath: "D:/clips/clip1.mp4", inSec: 2, outSec: 5.5, transitionAfter: "dissolve" }],
      }),
    );
    expect(llmPlan.usedFallback).toBe(false);
    expect(llmPlan.clips[0].sourceStart).toBe(2);
    expect(llmPlan.clips[0].sourceEnd).toBe(5.5);
  });

  it("supports V2 overlay track append, duration calculation, and undo snapshot restoration", () => {
    let st = createEmptyNleProject("画中画工程");
    let history = { past: [], future: [] } as ReturnType<typeof pushNleHistory>;
    history = pushNleHistory(history, st);
    st = appendAssetToState(
      st,
      {
        id: "sticker-1",
        name: "badge.png",
        sourcePath: "C:/cards/badge.png",
        mediaType: "image",
        durationSec: 4,
        hasAudio: false,
        thumbs: ["C:/cards/badge.png"],
        addedAt: 1,
      },
      "overlay",
    );
    expect(st.overlayTrack).toHaveLength(1);
    expect(st.overlayTrack[0].x).toBeCloseTo(0.72, 2);
    expect(computeTotalProjectDuration(st)).toBe(4);

    const restored = applyNleSnapshot(st, history.past[0]);
    expect(restored.overlayTrack).toHaveLength(0);
  });

  it("computes real-time transition overlap, audio fade gain, multi-track splits, J/L cut extraction, text overlays & cue word resync", () => {
    let st = createEmptyNleProject("高阶编辑测试");
    st.videoTrack = [
      makeClip({ id: "v1", sourceStart: 0, sourceEnd: 4, transitionAfter: "slide", transitionDuration: 1.0 }),
      makeClip({ id: "v2", sourceStart: 0, sourceEnd: 4, colorPreset: "warm_film" }),
    ];

    // Overlap spans [3.0, 4.0]; midpoint 3.5 should resolve activeSlot=v2 with progress=0.5 & outgoing=v1
    const frameAtOverlap = resolveCompositeFrameAt(st, 3.5);
    expect(frameAtOverlap.activeSlot?.clip.id).toBe("v2");
    expect(frameAtOverlap.transition?.kind).toBe("slide");
    expect(frameAtOverlap.transition?.outgoingSlot.clip.id).toBe("v1");
    expect(frameAtOverlap.transition?.progress).toBeCloseTo(0.5, 2);

    // Extract video original audio -> A1 + mute V1
    const extracted = extractAudioFromVideoClip(st, "v1");
    expect(extracted).not.toBeNull();
    st = extracted!;
    expect(st.videoTrack[0].volume).toBe(0);
    expect(st.voiceoverTrack).toHaveLength(1);
    expect(computeAudioEnvelopeGain({ ...st.voiceoverTrack[0], fadeIn: 1.0, fadeOut: 1.0 }, 0.5)).toBeCloseTo(0.5, 2);

    // Split A1 voiceover & duplicate
    const splitVo = splitAudioClipAtTimelineTime(st.voiceoverTrack, 2.0);
    expect(splitVo).toHaveLength(2);
    st.voiceoverTrack = splitVo!;
    const dupRes = duplicateSelectionInProject(st, { kind: "voiceover", id: splitVo![0].id });
    expect(dupRes).not.toBeNull();
    expect(dupRes!.nextState.voiceoverTrack).toHaveLength(3);

    // Add V2 text overlay & split it
    const txtOv = createTextOverlayClip("headline", 0.5, 3.0);
    st.overlayTrack = [txtOv];
    const splitOv = splitOverlayClipAtTimelineTime(st.overlayTrack, 2.0);
    expect(splitOv).toHaveLength(2);
    expect(splitOv![0].mediaType).toBe("text");

    // Edit T1 subtitle text -> resync word tokens & split cue
    const syncedCue = resyncSubtitleCueWords(
      { id: "sub1", start: 0, end: 4, text: "旧文案" },
      "新版标题AI高亮",
    );
    expect(syncedCue.words?.length).toBeGreaterThanOrEqual(5);
    expect(syncedCue.words?.map((w) => w.word).join("")).toBe("新版标题AI高亮");
    const splitSubs = splitSubtitleCueAtTimelineTime([syncedCue], 2.0);
    expect(splitSubs).toHaveLength(2);
    expect(splitSubs![0].text.length + splitSubs![1].text.length).toBe(syncedCue.text.length);
  });

  it("extends a middle V1 shot with ripple shifting subsequent subtitles, overlays, voiceovers, and SFX cleanly", () => {
    const st = createEmptyNleProject("涟漪改片测试");
    st.ratio = "9:16";
    st.videoTrack = [
      makeClip({ id: "v1", label: "开场", sourceStart: 0, sourceEnd: 3, sourceDuration: 10 }),
      makeClip({ id: "v2", label: "主角拔剑", sourceStart: 0, sourceEnd: 3, sourceDuration: 8 }),
      makeClip({ id: "v3", label: "落幕特写", sourceStart: 0, sourceEnd: 4, sourceDuration: 10 }),
    ];
    st.subtitleTrack = [
      {
        id: "sub1",
        start: 0.5,
        end: 2.5,
        text: "风起",
        words: [{ start: 0.5, end: 2.5, word: "风起" }],
      },
      {
        id: "sub2",
        start: 6.2,
        end: 8.4,
        text: "一剑破晓",
        words: [
          { start: 6.2, end: 7.2, word: "一剑" },
          { start: 7.2, end: 8.4, word: "破晓" },
        ],
      },
    ];
    st.overlayTrack = [
      {
        id: "ov-end",
        assetId: "text-headline",
        sourcePath: "",
        mediaType: "text",
        label: "标题",
        timelineStart: 6.5,
        durationSec: 2,
        x: 0.5,
        y: 0.2,
        scale: 0.8,
        opacity: 1,
        text: "决战时刻",
      },
    ];
    st.voiceoverTrack = [
      {
        id: "vo-after",
        sourcePath: "D:/vo.mp3",
        label: "结尾旁白",
        timelineStart: 6.4,
        sourceStart: 0,
        sourceEnd: 2.0,
        sourceDuration: 2.0,
        volume: 1,
        fadeIn: 0.05,
        fadeOut: 0.05,
        duckOnSpeech: false,
      },
    ];
    st.bgmTrack = [
      {
        id: "bgm-main",
        sourcePath: "D:/bgm.mp3",
        label: "整片垫乐",
        timelineStart: 0,
        sourceStart: 0,
        sourceEnd: 12,
        sourceDuration: 12,
        volume: 0.5,
        fadeIn: 0.3,
        fadeOut: 0.5,
        duckOnSpeech: true,
      },
      {
        id: "sfx-late",
        sourcePath: "D:/boom.mp3",
        label: "重击音效",
        timelineStart: 6.0,
        sourceStart: 0,
        sourceEnd: 1.2,
        sourceDuration: 1.2,
        volume: 0.8,
        fadeIn: 0,
        fadeOut: 0.1,
        duckOnSpeech: false,
      },
    ];

    const res = extendOrTrimV1ClipWithRipple(st, "v2", 2.0);
    expect(res).not.toBeNull();
    expect(res!.appliedDeltaSec).toBeCloseTo(2.0, 2);
    expect(res!.nextState.videoTrack[1].sourceEnd).toBeCloseTo(5.0, 2);
    // sub1 在锚点 6.0 之前不动，sub2 及词级时间戳顺延 +2s
    expect(res!.nextState.subtitleTrack[0].start).toBe(0.5);
    expect(res!.nextState.subtitleTrack[1].start).toBeCloseTo(8.2, 2);
    expect(res!.nextState.subtitleTrack[1].words?.[1].end).toBeCloseTo(10.4, 2);
    // 叠加、口播、后置音效均顺延 +2s；第0秒垫乐不漂移
    expect(res!.nextState.overlayTrack[0].timelineStart).toBeCloseTo(8.5, 2);
    expect(res!.nextState.voiceoverTrack[0].timelineStart).toBeCloseTo(8.4, 2);
    expect(res!.nextState.bgmTrack[0].timelineStart).toBe(0);
    expect(res!.nextState.bgmTrack[1].timelineStart).toBeCloseTo(8.0, 2);
  });

  it("recommends blur_fill for mismatched aspect ratios and audits timeline health", () => {
    expect(recommendedFitForAsset("9:16", 1920, 1080)).toBe("blur_fill");
    expect(recommendedFitForAsset("9:16", 1080, 1920)).toBe("cover");

    const st = createEmptyNleProject("体检测试");
    st.ratio = "9:16";
    st.videoTrack = [makeClip({ id: "v1", fit: "contain", sourceStart: 0, sourceEnd: 3 })];
    st.voiceoverTrack = [
      {
        id: "vo1",
        sourcePath: "D:/vo.mp3",
        label: "长口播",
        timelineStart: 0,
        sourceStart: 0,
        sourceEnd: 6,
        sourceDuration: 6,
        volume: 1,
        fadeIn: 0,
        fadeOut: 0,
        duckOnSpeech: false,
      },
    ];
    const findings = auditNleTimelineHealth(st);
    expect(findings.some((f) => f.code === "contain_black_bars")).toBe(true);
    expect(findings.some((f) => f.code === "av_duration_mismatch")).toBe(true);
  });

  it("synthesizes AI Video OS scenes, versions, and real WorldState status metrics", () => {
    let st = createEmptyNleProject("星河短片");
    st.ratio = "16:9";
    st.videoTrack = [
      makeClip({ id: "v1", label: "废墟推进", sourceStart: 0, sourceEnd: 4 }),
      makeClip({ id: "v2", label: "异星登场", sourceStart: 0, sourceEnd: 5 }),
    ];
    st.subtitleTrack = [
      { id: "s1", start: 0.2, end: 3.5, text: "昔日城市已被时间吞没。" },
      { id: "s2", start: 4.2, end: 8.5, text: "我们必须向更远的地方出发。" },
    ];
    st = withVideoOsVersion(st, "完成初版拆镜");
    const status = computeVideoOsWorldStatus(st);
    expect(status.meta.scenes.length).toBeGreaterThanOrEqual(2);
    expect(status.meta.versions[0].name).toBe("v1.1");
    expect(status.storyScore).toBe(100);
    expect(status.continuityScore).toBeGreaterThanOrEqual(90);
    expect(ensureVideoOsMeta(st).scenes[0].scriptText).toContain("昔日城市");
  });

  it("splits long clause subtitles without overflow and relinks proxy assets preserving source ranges", () => {
    const split = splitLongSubtitleCuesByClause(
      [
        {
          id: "sub-long",
          start: 1.0,
          end: 7.0,
          text: "第一句在雪地里拾起信封，第二句看见署名后突然停住脚步。",
        },
      ],
      14,
    );
    expect(split.length).toBeGreaterThanOrEqual(2);
    expect(split[0].start).toBeCloseTo(1.0, 2);
    expect(split[split.length - 1].end).toBeCloseTo(7.0, 2);
    for (let i = 1; i < split.length; i++) {
      expect(split[i].start).toBeGreaterThanOrEqual(split[i - 1].end - 0.001);
    }

    let proj = createEmptyNleProject("母版重链");
    proj.assets = [
      {
        id: "proxy-1",
        name: "proxy.mp4",
        sourcePath: "D:/proxy/shot1_low.mp4",
        mediaType: "video",
        durationSec: 10,
        width: 480,
        height: 270,
        hasAudio: true,
        thumbs: [],
        addedAt: 1,
      },
    ];
    proj.videoTrack = [makeClip({ id: "v1", assetId: "proxy-1", sourcePath: "D:/proxy/shot1_low.mp4", sourceStart: 2.5, sourceEnd: 6.5 })];
    proj = relinkAssetMediaInProject(proj, "proxy-1", {
      id: "hd-1",
      name: "hd.mp4",
      sourcePath: "D:/master/shot1_4k.mp4",
      mediaType: "video",
      durationSec: 12,
      width: 1920,
      height: 1080,
      hasAudio: true,
      thumbs: ["D:/master/thumb.jpg"],
      addedAt: 2,
    });
    expect(proj.videoTrack[0].sourcePath).toBe("D:/master/shot1_4k.mp4");
    expect(proj.videoTrack[0].sourceStart).toBe(2.5);
    expect(proj.videoTrack[0].sourceEnd).toBe(6.5);
    expect(proj.assets[0].width).toBe(1920);
  });
});
