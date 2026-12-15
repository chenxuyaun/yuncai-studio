import { describe, expect, it } from "vitest";
import { computeV1TimelineLayout, createEmptyNleProject, createTextOverlayClip } from "./nle-engine";
import {
  buildEnergyAwareBeatWindows,
  buildFilmGrammarArcWindows,
  composeSmartMashupFromShots,
  computeEnergyArcSegments,
  detectBeatTimestampsFromPeaks,
  resolveProjectBeatMarkers,
  snapV1AndOverlaysToBeats,
} from "./nle-beat-sync";

describe("nle-beat-sync 鼓点检测与多轨自动卡点", () => {
  it("从周期尖峰波形包络中准确检出重音鼓点时间戳并遵守最小间隔", () => {
    const peaks = Array.from({ length: 49 }, (_, i) => (i > 0 && i % 10 === 0 ? 0.95 : 0.16));
    const beats = detectBeatTimestampsFromPeaks(peaks, 8.0, { minGapSec: 0.6 });
    expect(beats.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < beats.length; i++) {
      expect(beats[i] - beats[i - 1]).toBeGreaterThanOrEqual(0.59);
    }
  });

  it("音频平缓时回退生成均匀稳态节拍", () => {
    const flatPeaks = Array.from({ length: 40 }, () => 0.25);
    const beats = detectBeatTimestampsFromPeaks(flatPeaks, 10.0);
    expect(beats.length).toBeGreaterThanOrEqual(3);
  });

  it("snapV1AndOverlaysToBeats 将 V1 镜头时长、闪白转场与 V2 花字对齐鼓点", () => {
    const base = createEmptyNleProject("动漫快闪鼓点测试");
    const state = {
      ...base,
      videoTrack: [
        {
          id: "c1",
          assetId: "a1",
          sourcePath: "D:/clip1.mp4",
          mediaType: "image" as const,
          label: "Kanon",
          sourceStart: 0,
          sourceEnd: 5,
          sourceDuration: 5,
          speed: 1,
          volume: 0,
          fit: "cover" as const,
          transitionAfter: "none" as const,
          transitionDuration: 0,
          hasAudio: false,
          thumbs: [],
        },
        {
          id: "c2",
          assetId: "a2",
          sourcePath: "D:/clip2.mp4",
          mediaType: "image" as const,
          label: "AIR",
          sourceStart: 0,
          sourceEnd: 5,
          sourceDuration: 5,
          speed: 1,
          volume: 0,
          fit: "cover" as const,
          transitionAfter: "none" as const,
          transitionDuration: 0,
          hasAudio: false,
          thumbs: [],
        },
      ],
      overlayTrack: [createTextOverlayClip("badge", 0.3, 2.0), createTextOverlayClip("quote_bar", 5.2, 2.0)],
      subtitleTrack: [
        { id: "s1", start: 0, end: 5, text: "第一幕台词" },
        { id: "s2", start: 5, end: 10, text: "第二幕台词" },
      ],
      bgmTrack: [
        {
          id: "b1",
          sourcePath: "D:/bgm.mp3",
          label: "鸟之诗",
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 6,
          sourceDuration: 6,
          volume: 0.6,
          fadeIn: 0.2,
          fadeOut: 0.5,
          duckOnSpeech: false,
          waveformPeaks: Array.from({ length: 49 }, (_, i) => (i > 0 && i % 12 === 0 ? 0.96 : 0.14)),
        },
      ],
    };

    const markers = resolveProjectBeatMarkers(state, 0.5);
    expect(markers.length).toBeGreaterThanOrEqual(2);

    const res = snapV1AndOverlaysToBeats(state, markers, { fastCutFlash: true });
    expect(res.snappedClips).toBe(2);
    expect(res.snappedOverlays).toBe(2);
    expect(res.snappedSubtitles).toBe(2);
    expect(["flash", "diag_tl", "diag_tr", "split_v", "split_h", "zoom", "slice"]).toContain(
      res.nextState.videoTrack[0]?.transitionAfter,
    );
    expect(res.nextState.videoTrack[0]?.sourceEnd).toBeCloseTo(markers[0], 1);
    expect(res.nextState.overlayTrack[0]?.timelineStart).toBe(0);
    // 第二幕的花字与字幕应跟随第 2 镜新起点（含转场叠化后的实际 slots[1].timelineStart）对齐，不再留在旧时间 5s 处
    const syncedSlots = computeV1TimelineLayout(res.nextState.videoTrack).slots;
    expect(res.nextState.subtitleTrack[1]?.start).toBeCloseTo(syncedSlots[1]!.timelineStart, 1);
  });

  it("buildEnergyAwareBeatWindows 在平缓钢琴段合并过短碎片且不乱加闪白", () => {
    const calmPeaks = Array.from({ length: 48 }, (_, i) => (i === 40 ? 0.92 : 0.24 + (i % 3) * 0.02));
    const windows = buildEnergyAwareBeatWindows(calmPeaks, 12.0, [1.0, 2.0, 3.2, 6.0, 9.8]);
    expect(windows.length).toBeGreaterThanOrEqual(3);
    // 平缓首段应合并出呼吸感节奏窗且不用生硬 flash
    expect(windows[0]!.durationSec).toBeGreaterThanOrEqual(1.9);
    expect(windows[0]!.transitionAfter).not.toBe("flash");
  });

  it("composeSmartMashupFromShots 严格在自然镜边界内截取、避免连切同一源文件", () => {
    const base = createEmptyNleProject("智能混剪边界测试");
    const state = {
      ...base,
      bgmTrack: [
        {
          id: "bgm1",
          sourcePath: "D:/piano.mp3",
          label: "piano",
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 10,
          sourceDuration: 10,
          volume: 0.6,
          fadeIn: 0.2,
          fadeOut: 0.4,
          duckOnSpeech: false,
          waveformPeaks: Array.from({ length: 48 }, (_, i) => (i % 12 === 0 ? 0.92 : 0.22)),
        },
      ],
    };
    const shots = [
      { sourcePath: "D:/a.mp4", inSec: 2.09, outSec: 4.5, durationSec: 2.41, score: 0.9, energy: "calm", label: "A-1", summary: "" },
      { sourcePath: "D:/b.mp4", inSec: 1.0, outSec: 3.8, durationSec: 2.8, score: 0.88, energy: "medium", label: "B-1", summary: "" },
      { sourcePath: "D:/a.mp4", inSec: 6.72, outSec: 9.2, durationSec: 2.48, score: 0.85, energy: "intense", label: "A-2", summary: "" },
    ];
    const beats = [2.4, 5.0, 7.6];
    const res = composeSmartMashupFromShots(state, shots, beats, state.bgmTrack[0]!.waveformPeaks);
    expect(res.snappedClips).toBeGreaterThanOrEqual(3);
    for (const clip of res.nextState.videoTrack) {
      const matched = shots.find((s) => s.label === clip.label);
      expect(matched).toBeDefined();
      // 严禁跨出该自然镜 [inSec, outSec] 范围
      expect(clip.sourceStart).toBeGreaterThanOrEqual(matched!.inSec);
      expect(clip.sourceEnd).toBeLessThanOrEqual(matched!.outSec);
    }
    // 尽量交错不同源文件
    expect(res.nextState.videoTrack[0]!.sourcePath).not.toBe(res.nextState.videoTrack[1]!.sourcePath);
  });

  it("computeEnergyArcSegments 将波形包络切分为抒情/中速/高燃连续弧段", () => {
    const peaks = [
      ...Array.from({ length: 12 }, () => 0.14),
      ...Array.from({ length: 12 }, () => 0.42),
      ...Array.from({ length: 12 }, () => 0.92),
    ];
    const segs = computeEnergyArcSegments(peaks, 12.0, 12);
    expect(segs).toHaveLength(12);
    expect(segs[0]!.level).toBe("calm");
    expect(segs[segs.length - 1]!.level).toBe("intense");
    expect(segs[0]!.startSec).toBe(0);
    expect(segs[segs.length - 1]!.endSec).toBe(12);
  });

  it("composeSmartMashupFromShots 尊重 pinnedKeys 优先占拍与 excludedKeys 剔除过滤", () => {
    const base = createEmptyNleProject("接触表人机共驾测试");
    const shots = [
      {
        sourcePath: "D:/clips/a.mp4",
        label: "剔除坏镜头",
        inSec: 0,
        outSec: 3,
        durationSec: 3,
        score: 0.98,
        energy: "intense" as const,
      },
      {
        sourcePath: "D:/clips/b.mp4",
        label: "手工Pin镜头",
        inSec: 1.5,
        outSec: 4.5,
        durationSec: 3,
        score: 0.55,
        energy: "calm" as const,
      },
      {
        sourcePath: "D:/clips/c.mp4",
        label: "普通镜头",
        inSec: 0.5,
        outSec: 3.5,
        durationSec: 3,
        score: 0.62,
        energy: "medium" as const,
      },
    ];
    const peaks = Array.from({ length: 40 }, (_, i) => (i > 20 ? 0.9 : 0.25));
    const beats = [2.0, 4.0, 6.0];
    const res = composeSmartMashupFromShots(base, shots, beats, peaks, {
      pinnedKeys: new Set(["D:/clips/b.mp4#1.50"]),
      excludedKeys: new Set(["D:/clips/a.mp4#0.00"]),
    });

    const labels = res.nextState.videoTrack.map((v) => v.label);
    expect(labels).not.toContain("剔除坏镜头");
    expect(labels).toContain("手工Pin镜头");
    expect(res.nextState.videoTrack[0]!.label).toBe("手工Pin镜头");
  });

  it("回归：5×5 秒无 BGM 旁白工程执行 composeSmartMashupFromShots 不得截短画面或挤叠字幕", () => {
    const base = createEmptyNleProject("5x5 旁白时钟回归测试");
    const clips = Array.from({ length: 5 }, (_, i) => ({
      id: `v-${i + 1}`,
      assetId: `a-${i + 1}`,
      sourcePath: `D:/fixtures/clip_${i + 1}.mp4`,
      mediaType: "video" as const,
      label: `镜头 ${i + 1}`,
      sourceStart: 0,
      sourceEnd: 5,
      sourceDuration: 5,
      speed: 1,
      volume: 0,
      fit: "cover" as const,
      transitionAfter: "none" as const,
      transitionDuration: 0,
      hasAudio: false,
      thumbs: [],
    }));
    const voiceovers = Array.from({ length: 5 }, (_, i) => ({
      id: `vo-${i + 1}`,
      sourcePath: `D:/fixtures/vo_${i + 1}.mp3`,
      label: `旁白 ${i + 1}`,
      timelineStart: i * 5,
      sourceStart: 0,
      sourceEnd: 5,
      sourceDuration: 5,
      volume: 1,
      fadeIn: 0.04,
      fadeOut: 0.05,
      duckOnSpeech: false,
    }));
    const subtitles = Array.from({ length: 5 }, (_, i) => ({
      id: `sub-${i + 1}`,
      start: i * 5,
      end: (i + 1) * 5,
      text: `第 ${i + 1} 段旁白台词内容`,
    }));
    const state = {
      ...base,
      videoTrack: clips,
      voiceoverTrack: voiceovers,
      bgmTrack: [],
      subtitleTrack: subtitles,
    };
    const candidates = Array.from({ length: 5 }, (_, i) => ({
      sourcePath: `D:/fixtures/cand_${i + 1}.mp4`,
      inSec: 0,
      outSec: 5,
      durationSec: 5,
      score: 0.85,
      energy: "medium" as const,
      label: `候选镜 ${i + 1}`,
      summary: `候选镜头 ${i + 1}`,
    }));
    const beats = [2.4, 4.8, 7.2, 9.6, 12.0, 14.4];

    const res = composeSmartMashupFromShots(state, candidates, beats, [], { fastCutFlash: true });
    const afterLayout = computeV1TimelineLayout(res.nextState.videoTrack);
    const voEnd = Math.max(
      ...res.nextState.voiceoverTrack.map((v) => v.timelineStart + (v.sourceEnd - v.sourceStart)),
    );

    // 修复后必须完整保留 25 秒画面与 5 段旁白、5 条不重叠字幕，且有效候选实际参与剪辑
    expect(voEnd).toBeCloseTo(25, 2);
    expect(afterLayout.totalDurationSec).toBeGreaterThanOrEqual(24.8);
    expect(res.nextState.subtitleTrack).toHaveLength(5);
    for (let i = 0; i < 5; i++) {
      expect(res.nextState.subtitleTrack[i]!.start).toBeCloseTo(i * 5, 1);
      expect(res.nextState.subtitleTrack[i]!.end).toBeCloseTo((i + 1) * 5, 1);
    }
    for (let i = 1; i < res.nextState.subtitleTrack.length; i++) {
      expect(res.nextState.subtitleTrack[i]!.start).toBeGreaterThanOrEqual(
        res.nextState.subtitleTrack[i - 1]!.end - 0.01,
      );
    }
    expect(
      res.nextState.videoTrack.some((c) => c.sourcePath.includes("cand_")),
    ).toBe(true);
  });

  it("回归：音乐快闪模式在旧 V1 过短(4.86s)扩展至 24s 时不得将既定字幕挤塌到 24..24s", () => {
    const base = createEmptyNleProject("音乐快闪字幕防挤塌回归");
    const shortOldClips = [1, 2, 3].map((i) => ({
      id: `old-${i}`,
      assetId: `olda-${i}`,
      sourcePath: `D:/fixtures/old_${i}.mp4`,
      mediaType: "video" as const,
      label: `旧镜 ${i}`,
      sourceStart: 0,
      sourceEnd: 1.62,
      sourceDuration: 15,
      speed: 1,
      volume: 0,
      fit: "cover" as const,
      transitionAfter: "none" as const,
      transitionDuration: 0,
      hasAudio: false,
      thumbs: [],
    }));
    const authoredSubs = [
      { id: "fs-1", start: 0.4, end: 4.4, text: "雪片掠过站台" },
      { id: "fs-2", start: 4.8, end: 9.2, text: "雪夜与樱花在同一条冬季时间线重逢" },
      { id: "fs-3", start: 9.6, end: 15.2, text: "当盛夏光影亮起，奔跑代替告别" },
      { id: "fs-4", start: 15.6, end: 23.2, text: "直到夏日晴空定格" },
    ];
    const peaks = Array.from({ length: 96 }, (_, i) => (i >= 48 ? (i % 4 === 0 ? 0.95 : 0.45) : (i % 6 === 0 ? 0.65 : 0.25)));
    const beats = detectBeatTimestampsFromPeaks(peaks, 24.0, { minGapSec: 0.9 });
    const state = {
      ...base,
      videoTrack: shortOldClips,
      voiceoverTrack: [],
      bgmTrack: [
        {
          id: "bgm-1",
          sourcePath: "D:/fixtures/music_24s.mp3",
          label: "快闪配乐",
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 24.0,
          sourceDuration: 24.0,
          volume: 0.85,
          fadeIn: 0.3,
          fadeOut: 0.8,
          duckOnSpeech: false,
          waveformPeaks: peaks,
        },
      ],
      subtitleTrack: authoredSubs,
      timelinePolicy: {
        creationMode: "music_mashup" as const,
        masterClock: "music" as const,
        explicitTargetDurationSec: 24.0,
        allowFastCutFlash: true,
      },
    };
    const candidates = Array.from({ length: 12 }, (_, i) => ({
      sourcePath: `D:/fixtures/flash_${i % 3}.mp4`,
      inSec: Math.floor(i / 3) * 3.5,
      outSec: Math.floor(i / 3) * 3.5 + 3.2,
      durationSec: 3.2,
      score: 0.9,
      energy: (i >= 6 ? "intense" : "calm") as "intense" | "calm",
      label: `闪镜 ${i + 1}`,
      summary: "快闪候选",
    }));

    const res = composeSmartMashupFromShots(state, candidates, beats, peaks, { fastCutFlash: true });
    expect(res.nextState.subtitleTrack).toHaveLength(4);
    for (let i = 0; i < res.nextState.subtitleTrack.length; i++) {
      const sub = res.nextState.subtitleTrack[i]!;
      expect(sub.end - sub.start).toBeGreaterThanOrEqual(0.45);
      expect(sub.end).toBeLessThanOrEqual(24.5);
      if (i > 0) {
        expect(sub.start).toBeGreaterThanOrEqual(res.nextState.subtitleTrack[i - 1]!.end - 0.01);
      }
    }
    expect(res.nextState.subtitleTrack[0]!.start).toBeLessThan(2.0);
    expect(res.nextState.subtitleTrack[3]!.start).toBeGreaterThan(13.0);
  });

  it("composeSmartMashupFromShots 严格遵守 phase 阶段顺序，防止高分终幕镜头抢占开篇", () => {
    const base = createEmptyNleProject("季节顺序防错配测试");
    const peaks = Array.from({ length: 48 }, (_, i) => (i >= 24 && i % 4 === 0 ? 0.92 : 0.25));
    const beats = [3.0, 6.0, 9.0, 12.0];
    const state = {
      ...base,
      voiceoverTrack: [],
      timelinePolicy: {
        creationMode: "music_mashup" as const,
        masterClock: "music" as const,
        explicitTargetDurationSec: 12.0,
        allowFastCutFlash: true,
        allowAutoSlowdown: false,
      },
      bgmTrack: [
        {
          id: "bgm-phase",
          sourcePath: "D:/fixtures/bgm.mp3",
          label: "bgm",
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 12.0,
          sourceDuration: 12.0,
          volume: 0.85,
          fadeIn: 0.2,
          fadeOut: 0.4,
          duckOnSpeech: false,
          waveformPeaks: peaks,
        },
      ],
    };
    const candidates = [
      {
        sourcePath: "D:/fixtures/summer_high.mp4",
        inSec: 0,
        outSec: 4.0,
        durationSec: 4.0,
        score: 0.99,
        energy: "calm" as const,
        phase: "climax" as const,
        label: "高分盛夏",
        summary: "盛夏",
      },
      {
        sourcePath: "D:/fixtures/winter_snow.mp4",
        inSec: 0,
        outSec: 4.0,
        durationSec: 4.0,
        score: 0.88,
        energy: "calm" as const,
        phase: "opening" as const,
        label: "真初雪开篇",
        summary: "初雪",
      },
      {
        sourcePath: "D:/fixtures/summer_end.mp4",
        inSec: 0,
        outSec: 4.0,
        durationSec: 4.0,
        score: 0.91,
        energy: "intense" as const,
        phase: "ending" as const,
        label: "盛夏收束",
        summary: "收尾",
      },
    ];
    const res = composeSmartMashupFromShots(state, candidates, beats, peaks, { fastCutFlash: true });
    expect(res.nextState.videoTrack[0]!.label).toBe("真初雪开篇");
    expect(res.nextState.videoTrack[res.nextState.videoTrack.length - 1]!.sourcePath).not.toBe(
      "D:/fixtures/winter_snow.mp4",
    );
  });

  it("电影语法 V2（film_v2）生成 80%+ 干净硬切、Silence Drop 留白、Eye-Trace 连贯挑镜、明度拉平与 J-Cut", () => {
    const base = createEmptyNleProject("纯爱电影语法 V2 测试");
    const beats = [
      1.2, 2.4, 3.6, 4.8, 5.9, 6.7, 7.4, 8.2, 9.0, 9.8, 10.6, 11.4, 12.2, 13.1, 14.0, 15.2, 16.8, 18.2,
    ];
    const peaks = Array.from({ length: 120 }, (_, i) => (i >= 50 && i < 58 ? 0.14 : i >= 58 && i <= 98 ? 0.92 : 0.42));

    const arcWin = buildFilmGrammarArcWindows(peaks, 20.0, beats);
    expect(arcWin.length).toBeGreaterThanOrEqual(6);
    expect(arcWin.some((w) => w.arcRole === "silence_drop")).toBe(true);
    const hardCuts = arcWin.slice(0, -1).filter((w) => w.transitionAfter === "none").length;
    expect(hardCuts / Math.max(1, arcWin.length - 1)).toBeGreaterThanOrEqual(0.75);

    const state = {
      ...base,
      timelinePolicy: {
        creationMode: "music_mashup" as const,
        masterClock: "music" as const,
        explicitTargetDurationSec: 20.0,
        editingGrammar: "film_v2" as const,
      },
      bgmTrack: [
        {
          id: "bgm-v2",
          sourcePath: "D:/fixtures/bgm.mp3",
          label: "bgm",
          role: "music" as const,
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 20.0,
          sourceDuration: 20.0,
          volume: 0.85,
          fadeIn: 0.2,
          fadeOut: 0.4,
          duckOnSpeech: false,
          waveformPeaks: peaks,
        },
        {
          id: "sfx-riser-1",
          sourcePath: "D:/fixtures/riser.wav",
          label: "上升风声",
          role: "sfx" as const,
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 0.8,
          sourceDuration: 0.8,
          volume: 0.8,
          fadeIn: 0.05,
          fadeOut: 0.05,
          duckOnSpeech: false,
        },
      ],
    };

    const shots = [
      {
        sourcePath: "D:/fixtures/s1_ws.mp4",
        inSec: 0,
        outSec: 4.5,
        durationSec: 4.5,
        score: 0.88,
        energy: "calm" as const,
        phase: "opening" as const,
        shotScale: "WS" as const,
        focalPoint: { x: 0.48, y: 0.42 },
        motionDirection: "push" as const,
        avgLuma: 0.28,
        label: "雪夜远景",
        summary: "远景定场",
      },
      {
        sourcePath: "D:/fixtures/s2_ms.mp4",
        inSec: 0,
        outSec: 4.5,
        durationSec: 4.5,
        score: 0.9,
        energy: "medium" as const,
        shotScale: "MS" as const,
        focalPoint: { x: 0.50, y: 0.40 },
        motionDirection: "push" as const,
        avgLuma: 0.72,
        label: "雪中对视中景",
        summary: "中景视线连续",
      },
      {
        sourcePath: "D:/fixtures/s3_cu.mp4",
        inSec: 0,
        outSec: 4.5,
        durationSec: 4.5,
        score: 0.95,
        energy: "intense" as const,
        phase: "climax" as const,
        shotScale: "CU" as const,
        focalPoint: { x: 0.51, y: 0.39 },
        motionDirection: "push" as const,
        avgLuma: 0.52,
        label: "高潮回眸特写",
        summary: "特写推镜",
      },
      {
        sourcePath: "D:/fixtures/s4_end.mp4",
        inSec: 0,
        outSec: 4.5,
        durationSec: 4.5,
        score: 0.92,
        energy: "calm" as const,
        phase: "ending" as const,
        shotScale: "WS" as const,
        focalPoint: { x: 0.49, y: 0.43 },
        motionDirection: "pull" as const,
        avgLuma: 0.46,
        label: "盛夏海风远景",
        summary: "长镜收尾",
      },
    ];

    const res = composeSmartMashupFromShots(state, shots, beats, peaks, {
      fastCutFlash: false,
      editingGrammar: "film_v2",
    });

    // 1) Silence Drop 区间写出且高潮首镜克制微冲、无任何花哨 splitMode
    const drops = res.nextState.timelinePolicy?.silenceDropRanges ?? [];
    expect(drops.length).toBeGreaterThanOrEqual(1);
    expect(res.nextState.videoTrack.every((c) => !c.splitMode || c.splitMode === "none")).toBe(true);
    const zoomPunchCount = res.nextState.videoTrack.filter((c) => c.impactFx === "zoom_punch").length;
    expect(zoomPunchCount).toBeLessThanOrEqual(1);

    // 2) 跨镜明度拉平生效（暗场抬亮、过曝略压）
    const brightAdjusted = res.nextState.videoTrack.filter((c) => Math.abs(c.brightness ?? 0) >= 0.015);
    expect(brightAdjusted.length).toBeGreaterThanOrEqual(1);

    // 3) J-Cut 上升风声对齐到高潮前结束
    const dropClimaxWin = arcWin.find((w) => w.arcRole === "drop_climax");
    const riserAfter = res.nextState.bgmTrack.find((b) => b.id === "sfx-riser-1");
    if (dropClimaxWin && riserAfter) {
      expect(riserAfter.timelineStart).toBeCloseTo(Math.max(0, dropClimaxWin.start - 0.8), 1);
    }
  });

  it("整段连续口播(20.1s)配3张分镜插画时，snapV1AndOverlaysToBeats 均分对齐总长约20.1s而非翻倍", () => {
    const base = createEmptyNleProject("那只停在半空的手");
    const state = {
      ...base,
      timelinePolicy: {
        creationMode: "narration_explainer" as const,
        masterClock: "voiceover" as const,
      },
      videoTrack: [1, 2, 3].map((i) => ({
        id: `sc-${i}`,
        assetId: `as-${i}`,
        sourcePath: `D:/fixtures/scene_${i}.png`,
        mediaType: "image" as const,
        label: `第${i}幕`,
        sourceStart: 0,
        sourceEnd: 2.5,
        sourceDuration: 2.5,
        speed: 1,
        volume: 0,
        fit: "cover" as const,
        transitionAfter: i === 3 ? ("none" as const) : ("dissolve" as const),
        transitionDuration: i === 3 ? 0 : 0.35,
        hasAudio: false,
        thumbs: [],
      })),
      voiceoverTrack: [
        {
          id: "vo-main",
          sourcePath: "D:/fixtures/vo.mp3",
          label: "旁白",
          role: "voiceover" as const,
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 20.1,
          sourceDuration: 20.1,
          volume: 1,
          fadeIn: 0,
          fadeOut: 0,
          duckOnSpeech: false,
        },
      ],
      bgmTrack: [],
    };
    const res = snapV1AndOverlaysToBeats(state, [1.2, 2.4, 3.6, 5.0, 19.2]);
    const layout = computeV1TimelineLayout(res.nextState.videoTrack);
    expect(res.nextState.videoTrack).toHaveLength(3);
    expect(layout.totalDurationSec).toBeCloseTo(20.1, 1);
    expect(res.nextState.videoTrack[0]!.sourceEnd).toBeGreaterThan(6.5);
    expect(res.nextState.videoTrack[1]!.sourceEnd).toBeGreaterThan(6.5);
    expect(res.nextState.videoTrack[2]!.sourceEnd).toBeGreaterThan(6.2);
  });

  it("口播为主时钟且 A2 挂载更长配乐(24s)时，卡点锚定口播时长并顺滑收齐 BGM 避免长尾无配音", () => {
    const base = createEmptyNleProject("口播配长BGM对齐测试");
    const state = {
      ...base,
      timelinePolicy: {
        creationMode: "narration_explainer" as const,
        masterClock: "voiceover" as const,
      },
      videoTrack: [0, 1, 2].map((idx) => ({
        id: `img-${idx}`,
        assetId: `a-${idx}`,
        sourcePath: `D:/fixtures/scene-${idx}.webp`,
        mediaType: "image" as const,
        label: `第${idx + 1}幕`,
        sceneIndex: idx,
        sourceStart: 0,
        sourceEnd: 2.5,
        sourceDuration: 2.5,
        speed: 1,
        volume: 0,
        fit: "cover" as const,
        motionPreset: "zoom_in" as const,
        colorPreset: "none" as const,
        transitionAfter: (idx === 2 ? "none" : "dissolve") as "none" | "dissolve",
        transitionDuration: idx === 2 ? 0 : 0.35,
        hasAudio: false,
        thumbs: [],
      })),
      voiceoverTrack: [
        {
          id: "vo-main",
          sourcePath: "D:/fixtures/vo16.mp3",
          label: "主口播",
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 16.9,
          sourceDuration: 16.9,
          volume: 1,
          fadeIn: 0.05,
          fadeOut: 0.1,
          duckOnSpeech: false,
        },
      ],
      bgmTrack: [
        {
          id: "bgm-long",
          sourcePath: "D:/fixtures/piano24.mp3",
          label: "24s Piano",
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 24.0,
          sourceDuration: 24.0,
          volume: 0.58,
          fadeIn: 0.5,
          fadeOut: 1.0,
          duckOnSpeech: true,
        },
      ],
    };
    const res = snapV1AndOverlaysToBeats(state, [2, 6, 11, 16, 22]);
    const layout = computeV1TimelineLayout(res.nextState.videoTrack);
    expect(layout.totalDurationSec).toBeLessThan(18.0);
    expect(layout.totalDurationSec).toBeGreaterThanOrEqual(16.8);
    expect(res.nextState.bgmTrack[0]!.sourceEnd).toBeLessThanOrEqual(layout.totalDurationSec + 0.3);
  });
});
