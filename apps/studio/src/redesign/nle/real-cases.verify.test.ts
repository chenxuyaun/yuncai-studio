import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { VideoProjectRecord } from "../../core/works/work-adapters";
import {
  auditNleTimelineHealth,
  computeV1TimelineLayout,
  hydrateNleProjectFromVideoRecord,
  serializeNleProjectToVideoRecord,
  splitLongSubtitleCuesByClause,
} from "./nle-engine";
import {
  produceFullAutoNleProject,
  repairMissingShotInProject,
} from "./nle-auto-producer";
import {
  composeSmartMashupFromShots,
  detectBeatTimestampsFromPeaks,
} from "./nle-beat-sync";
import type { NleProjectState } from "./nle-types";

const VERIFY_ROOT = path.resolve(
  __dirname,
  "../../../../../.tmp-test/verify-2026-12-14",
);
const ISOLATED_DB = path.join(VERIFY_ROOT, "isolated-data/saios/video_projects.json");
const REQUESTS_DIR = path.join(VERIFY_ROOT, "requests");

function toRenderRequestPayload(state: NleProjectState, allowDraft = false) {
  const voEndMax = state.voiceoverTrack.reduce(
    (mx, v) => Math.max(mx, Math.max(0, v.timelineStart) + Math.max(0, v.sourceEnd - v.sourceStart)),
    0,
  );
  return {
    clips: state.videoTrack.map((c) => ({
      sourcePath: c.sourcePath,
      mediaType: c.mediaType,
      sourceStart: c.sourceStart,
      sourceEnd: c.sourceEnd,
      speed: c.speed,
      volume: c.volume,
      fit: c.fit,
      ...(c.scale !== undefined ? { scale: c.scale } : {}),
      ...(c.offsetX !== undefined ? { offsetX: c.offsetX } : {}),
      ...(c.offsetY !== undefined ? { offsetY: c.offsetY } : {}),
      motionPreset: c.motionPreset ?? "none",
      colorPreset: c.colorPreset ?? "none",
      brightness: c.brightness ?? 0,
      contrast: c.contrast ?? 1,
      saturation: c.saturation ?? 1,
      ...(c.splitMode && c.splitMode !== "none" && c.companionClip?.sourcePath
        ? {
            splitMode: c.splitMode,
            companionSourcePath: c.companionClip.sourcePath,
            companionSourceStart: c.companionClip.sourceStart,
            companionSourceEnd: c.companionClip.sourceEnd,
            ...(c.companionClip.colorPreset
              ? { companionColorPreset: c.companionClip.colorPreset }
              : {}),
            ...(c.splitMode === "triptych_3" && c.thirdClip?.sourcePath
              ? {
                  thirdSourcePath: c.thirdClip.sourcePath,
                  thirdSourceStart: c.thirdClip.sourceStart,
                  thirdSourceEnd: c.thirdClip.sourceEnd,
                  ...(c.thirdClip.colorPreset ? { thirdColorPreset: c.thirdClip.colorPreset } : {}),
                }
              : {}),
          }
        : {}),
      ...(c.impactFx && c.impactFx !== "none" ? { impactFx: c.impactFx } : {}),
      transitionAfter: c.transitionAfter,
      transitionDuration: c.transitionDuration,
    })),
    subtitles: state.subtitleTrack.map((s) => ({
      start: s.start,
      end: s.end,
      text: s.text,
      ...(s.speaker ? { speaker: s.speaker } : {}),
      words: s.words ?? [],
    })),
    subtitleMode: state.subtitleMode,
    subtitlePreset: state.subtitlePreset,
    voiceoverClips: state.voiceoverTrack.map((v) => ({
      sourcePath: v.sourcePath,
      timelineStart: v.timelineStart,
      sourceStart: v.sourceStart,
      sourceEnd: v.sourceEnd,
      volume: v.volume,
      fadeIn: v.fadeIn,
      fadeOut: v.fadeOut,
      duckOnSpeech: v.duckOnSpeech,
    })),
    bgmClips: state.bgmTrack.map((b) => ({
      sourcePath: b.sourcePath,
      timelineStart: b.timelineStart,
      sourceStart: b.sourceStart,
      sourceEnd: b.sourceEnd,
      volume: b.volume,
      fadeIn: b.fadeIn,
      fadeOut: b.fadeOut,
      duckOnSpeech: b.duckOnSpeech,
      role: b.role ?? "music",
    })),
    overlays: (state.overlayTrack ?? []).map((ov) => ({
      sourcePath: ov.sourcePath,
      mediaType: ov.mediaType,
      timelineStart: ov.timelineStart,
      durationSec: ov.durationSec,
      x: ov.x,
      y: ov.y,
      scale: ov.scale,
      opacity: ov.opacity,
      ...(ov.text !== undefined ? { text: ov.text } : {}),
      ...(ov.textStyle ? { textStyle: ov.textStyle } : {}),
      ...(ov.textColor ? { textColor: ov.textColor } : {}),
      ...(ov.bgColor ? { bgColor: ov.bgColor } : {}),
      ...(ov.fontSize !== undefined ? { fontSize: ov.fontSize } : {}),
    })),
    ratio: state.ratio,
    fps: state.fps,
    outputName: state.title,
    ...(state.timelinePolicy?.explicitTargetDurationSec !== undefined &&
    state.timelinePolicy?.explicitTargetDurationSec !== null
      ? { targetDurationSec: state.timelinePolicy.explicitTargetDurationSec }
      : {}),
    ...(voEndMax > 0 ? { protectedVoiceoverEndSec: voEndMax } : {}),
    ...(state.timelinePolicy?.creationMode === "editorial_narration"
      ? {
          exemptStaticRanges: state.videoTrack
            .filter((c) => c.mediaType === "image")
            .map((_, idx, arr) => ({
              startSec: 0,
              endSec: arr.reduce((acc, c) => acc + (c.sourceEnd - c.sourceStart), 0) + 1,
            }))
            .slice(0, 1),
        }
      : {}),
    allowDraft,
    ...(state.timelinePolicy?.silenceDropRanges?.length
      ? {
          silenceDropRanges: state.timelinePolicy.silenceDropRanges.map((r) => ({
            startSec: r.startSec,
            endSec: r.endSec,
          })),
        }
      : {}),
  };
}

describe("isolated real cases A, B, C end-to-end verification", () => {
  it("Case B: produces 3-shot ~12s continuous room story, catches missing-shot gap honestly, repairs single shot only", async () => {
    const caseBDir = path.join(VERIFY_ROOT, "case-b-inputs");
    const hasDiskFixtures = fs.existsSync(caseBDir);
    const frameRef = hasDiskFixtures ? path.join(caseBDir, "char-ref.png") : "char-ref.png";
    const roomRef = hasDiskFixtures ? path.join(caseBDir, "room-ref.png") : "room-ref.png";
    const propRef = hasDiskFixtures ? path.join(caseBDir, "prop-envelope.png") : "prop-envelope.png";
    const bgmPath = hasDiskFixtures ? path.join(caseBDir, "case-b-bgm.mp3") : "case-b-bgm.mp3";

    const voSpecs = [
      { path: path.join(caseBDir, "shot1-vo.wav"), dur: 4.0, text: "门缝里滑进一封白色信封，悄悄落在客厅地板上。" },
      { path: path.join(caseBDir, "shot2-vo.wav"), dur: 4.0, text: "她沿着窗边光线走近，弯腰从地板上捡起信封。" },
      { path: path.join(caseBDir, "shot3-vo.wav"), dur: 4.2, text: "翻过信封看到那个熟悉署名，她的动作停住了。" },
    ];
    const vidSpecs = [
      {
        path: path.join(caseBDir, "shot1-envelope-drop.mp4"),
        kf: path.join(caseBDir, "shot1-envelope-drop-kf.png"),
        dur: 4.0,
      },
      {
        path: path.join(caseBDir, "shot2-bend-pickup.mp4"),
        kf: path.join(caseBDir, "shot2-bend-pickup-kf.png"),
        dur: 4.0,
      },
      {
        path: path.join(caseBDir, "shot3-turn-name.mp4"),
        kf: path.join(caseBDir, "shot3-turn-name-kf.png"),
        dur: 4.2,
      },
    ];

    const fakePlan = JSON.stringify({
      title: "信封里的名字 · 三镜故事",
      visualStylePrompt: "日系清冷室内自然光，同一女孩米白毛衣，同客厅浅灰地板",
      shots: [
        {
          label: "门缝落信",
          narrationText: voSpecs[0].text,
          imagePrompt: "白色信封从门缝滑落地板，浅灰木地板，窗光斜照",
          transitionAfter: "dissolve",
          directorSpec: {
            subject: "白色信封与米白毛衣女孩背影",
            shotSize: "中景",
            setting: "浅灰客厅靠窗木地板",
            lighting: "清冷自然窗光",
            actionStart: "信封滑入门缝",
            actionProcess: "贴地滑行停在地板中央",
            actionEnd: "静止落在光斑旁",
            cameraMotion: "缓慢推近",
            continuityMode: "inherit_prev",
            forbiddenChanges: ["不得更换客厅背景或角色服装"],
          },
        },
        {
          label: "弯腰拾信",
          narrationText: voSpecs[1].text,
          imagePrompt: "同一米白毛衣女孩同一客厅弯腰拾起白色信封",
          transitionAfter: "dissolve",
          directorSpec: {
            subject: "米白毛衣女孩",
            shotSize: "中近景",
            setting: "同一浅灰客厅窗边地板",
            lighting: "延续上一镜自然窗光",
            actionStart: "站立低头看见地板信封",
            actionProcess: "蹲下伸手捡起信封",
            actionEnd: "右手握住信封边缘",
            cameraMotion: "温和下摇跟拍",
            continuityMode: "inherit_prev",
            forbiddenChanges: ["不得更换人物发型衣着与房间陈设"],
          },
        },
        {
          label: "翻看署名",
          narrationText: voSpecs[2].text,
          imagePrompt: "女孩翻过白色信封看见手写署名，神情怔住",
          transitionAfter: "none",
          directorSpec: {
            subject: "米白毛衣女孩双手与白色信封",
            shotSize: "特写",
            setting: "同一客厅逆光窗前",
            lighting: "窗光勾勒发丝轮廓",
            actionStart: "握着信封背面",
            actionProcess: "指尖翻开正面露出署名",
            actionEnd: "目光凝固在署名处",
            cameraMotion: "微距静止锁定",
            continuityMode: "inherit_prev",
            forbiddenChanges: ["信封材质与手写字迹需前后一致"],
          },
        },
      ],
    });

    let imgCall = 0;
    let vidCall = 0;
    const seenFirstFrames: Array<string | undefined> = [];
    let voCall = 0;
    const partialRes = await produceFullAutoNleProject(
      {
        topicOrScript: "同一个角色在同一个房间弯腰拾起掉落在地上的信封，翻过来看到一个名字",
        ratio: "16:9",
        visualMode: "ai_videos",
        creationMode: "ai_narrative",
        masterClock: "voiceover",
        characterRefPaths: [frameRef],
        sceneRefPaths: [roomRef],
        propRefPaths: [propRef],
        bgmAsset: {
          id: "b-bgm",
          name: "case-b-bgm.mp3",
          sourcePath: bgmPath,
          mediaType: "audio",
          durationSec: 14,
          hasAudio: true,
          thumbs: [],
          addedAt: 1,
        },
        fallbackPolicy: "strict_missing",
      },
      undefined,
      undefined,
      {
        probeVideoService: async () => ({
          configured: true,
          providerLabel: "Deterministic Test Video",
          protocol: "mock",
          model: "det-i2v-v1",
          mockMode: true,
        }),
        llmComplete: async () => fakePlan,
        narrateTts: async () => {
          const cur = voSpecs[voCall++]!;
          return {
            audioPath: cur.path,
            durationSec: cur.dur,
            cues: [{ start: 0, end: cur.dur, text: cur.text }],
            source: "edge-tts",
          };
        },
        generateImage: async () => {
          const spec = vidSpecs[imgCall++]!;
          return { ok: true, path: spec.kf };
        },
        generateVideoClip: async (req) => {
          const idx = vidCall++;
          seenFirstFrames.push(req.firstFramePath);
          if (idx === 1) {
            return { ok: false, error: "模拟第2镜上游超时，保留缺镜等待单镜重补" };
          }
          const spec = vidSpecs[idx]!;
          return {
            ok: true,
            path: spec.path,
            isMock: false,
            protocol: "deterministic",
          };
        },
        importMedia: async (p) => {
          const isAudio = p.endsWith(".wav") || p.endsWith(".mp3");
          const isImg = p.endsWith(".png");
          return {
            id: `asset-${path.basename(p)}`,
            name: path.basename(p),
            sourcePath: p,
            mediaType: isAudio ? "audio" : isImg ? "image" : "video",
            durationSec: isAudio ? 4.0 : isImg ? 4 : 4.1,
            width: isImg || !isAudio ? 1280 : undefined,
            height: isImg || !isAudio ? 720 : undefined,
            hasAudio: isAudio,
            thumbs: [],
            addedAt: 1,
          };
        },
      },
    );

    // 验证：第 2 镜失败时绝不循环填充第 1/3 镜，且 ContinuityVault 记录了最后一张有效关键帧
    expect(partialRes.project.videoTrack).toHaveLength(2);
    expect(partialRes.project.missingShots).toHaveLength(1);
    expect(partialRes.project.missingShots?.[0]?.shotIndex).toBe(1);
    expect(seenFirstFrames[2]).toBe(vidSpecs[2].kf);
    expect(partialRes.project.continuityVault?.lastApprovedStillFramePath).toBe(vidSpecs[2].kf);

    // 单镜定向重补第 2 镜（保留第 1、3 镜不动）
    const shot1Before = partialRes.project.videoTrack[0]!;
    const shot3Before = partialRes.project.videoTrack[1]!;
    const repaired = await repairMissingShotInProject(
      partialRes.project,
      partialRes.project.missingShots![0]!.shotId,
      {
        generateImage: async () => ({ ok: true, path: vidSpecs[1].kf }),
        generateVideoClip: async () => ({
          ok: true,
          path: vidSpecs[1].path,
          isMock: false,
          protocol: "deterministic",
        }),
        importMedia: async (p) => ({
          id: `asset-${path.basename(p)}`,
          name: path.basename(p),
          sourcePath: p,
          mediaType: "video",
          durationSec: 4.0,
          width: 1280,
          height: 720,
          hasAudio: false,
          thumbs: [],
          addedAt: 2,
        }),
      },
    );

    expect(repaired.nextProject.missingShots ?? []).toHaveLength(0);
    expect(repaired.nextProject.videoTrack).toHaveLength(3);
    expect(repaired.nextProject.videoTrack[0]!.sourcePath).toBe(shot1Before.sourcePath);
    expect(repaired.nextProject.videoTrack[1]!.sourcePath).toBe(vidSpecs[1].path);
    expect(repaired.nextProject.videoTrack[2]!.sourcePath).toBe(shot3Before.sourcePath);
    const totalDur = computeV1TimelineLayout(repaired.nextProject.videoTrack).totalDurationSec;
    expect(totalDur).toBeGreaterThanOrEqual(11.4);
    expect(auditNleTimelineHealth(repaired.nextProject).filter((f) => f.severity === "blocker")).toHaveLength(0);

    if (hasDiskFixtures) {
      fs.mkdirSync(REQUESTS_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(REQUESTS_DIR, "render-req-B-story12s.json"),
        JSON.stringify(toRenderRequestPayload(repaired.nextProject), null, 2),
        "utf8",
      );
      fs.writeFileSync(
        path.join(REQUESTS_DIR, "project-B-story12s.json"),
        JSON.stringify(serializeNleProjectToVideoRecord(repaired.nextProject), null, 2),
        "utf8",
      );
    }
  });

  it("Cases A & C (isolated real DB): verifies broken baselines and emits fixed Voiceover, 24s Flash, and Qionghai render specs", () => {
    if (!fs.existsSync(ISOLATED_DB)) {
      return;
    }
    const db = JSON.parse(fs.readFileSync(ISOLATED_DB, "utf8")) as {
      projects: VideoProjectRecord[];
    };
    const recA = db.projects.find((p) => p.id === "vidp-490595200248");
    const recC = db.projects.find((p) => p.id === "vidp-4bb691e43d63");
    expect(recA).toBeTruthy();
    expect(recC).toBeTruthy();

    // === Case A Baseline Diagnosis ===
    const brokenA = hydrateNleProjectFromVideoRecord(recA!);
    const brokenHealthA = auditNleTimelineHealth(brokenA);
    expect(brokenHealthA.some((f) => f.code === "voiceover_truncated")).toBe(true);
    expect(brokenHealthA.some((f) => f.code === "subtitle_overlap")).toBe(true);
    expect(computeV1TimelineLayout(brokenA.videoTrack).totalDurationSec).toBeLessThan(5.0);

    // 真实抓取资产（3 个 854x480 anime mp4 + 从同隔离库取用现成 90s BGM，严禁修改真实数据目录）
    const qBgmAsset = hydrateNleProjectFromVideoRecord(recC!).bgmTrack[0]!;
    const mediaDir = path.join(VERIFY_ROOT, "isolated-data/media");
    const grab719 = path.join(mediaDir, "grab-71911ed7ce-Rating__Safe_Score__11_Tags__animate.mp4");
    const grabA0b = path.join(mediaDir, "grab-a0be1af978-Rating__Safe_Score__149_Tags__animat.mp4");
    const grab84f = path.join(mediaDir, "grab-84ffc3ef13-Rating__Safe_Score__56_Tags__animate.mp4");

    const shotCandidates = [
      { sourcePath: grabA0b, inSec: 0.2, outSec: 6.8, durationSec: 6.6, score: 0.96, energy: "calm" as const, phase: "opening" as const, label: "冬日飘雪围巾少年", summary: "白雪林荫道与围巾侧颜" },
      { sourcePath: grabA0b, inSec: 10.5, outSec: 17.5, durationSec: 7.0, score: 0.93, energy: "medium" as const, phase: "opening" as const, label: "雪落林间双人对望", summary: "雪花纷飞的冬季相遇" },
      { sourcePath: grab719, inSec: 1.6, outSec: 4.2, durationSec: 2.6, score: 0.86, energy: "medium" as const, phase: "rising" as const, label: "走廊奔跑转场", summary: "快速追逐推进（避开室内搞笑段）" },
      { sourcePath: grab84f, inSec: 0.4, outSec: 8.0, durationSec: 7.6, score: 0.92, energy: "medium" as const, phase: "rising" as const, label: "初夏树影制服少女", summary: "绿荫微风夏装制服" },
      { sourcePath: grab84f, inSec: 31.2, outSec: 38.6, durationSec: 7.4, score: 0.94, energy: "intense" as const, phase: "climax" as const, label: "盛夏街道与阳光栅栏", summary: "晴空夏日青春街景" },
      { sourcePath: grab84f, inSec: 47.0, outSec: 54.0, durationSec: 7.0, score: 0.93, energy: "intense" as const, phase: "ending" as const, label: "盛夏树荫深情告别", summary: "绿树日光下的校园余韵" },
    ];

    // 修复 1A：口播完整保留版（27.576s 5 段 TTS 全保留 + 字幕与每段 A1 对齐 + 轻柔闪避钢琴 BGM）
    const baseA1: NleProjectState = {
      ...brokenA,
      projectId: "vidp-490595200248-voiceover-fixed",
      sourceProjectId: "vidp-490595200248",
      title: "初雪到盛夏的纯爱快闪-口播修复版",
      timelinePolicy: {
        creationMode: "narration_explainer",
        masterClock: "voiceover",
        allowFastCutFlash: false,
        allowAutoSlowdown: false,
        allowRepeatFiller: false,
      },
      bgmTrack: [
        {
          ...qBgmAsset,
          id: "bgm-a1-piano",
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 28.2,
          volume: 0.35,
          duckOnSpeech: true,
        },
      ],
      // 先将破损压缩到 4.88s 的字幕还原回各自对应的 5 段 A1 口播时间区间
      subtitleTrack: brokenA.voiceoverTrack.map((vo, idx) => ({
        id: `sub-vo-${idx + 1}`,
        start: Number((vo.timelineStart + 0.05).toFixed(3)),
        end: Number((vo.timelineStart + (vo.sourceEnd - vo.sourceStart) - 0.05).toFixed(3)),
        text: brokenA.subtitleTrack[idx]?.text ?? vo.label,
        voiceoverClipId: vo.id,
      })),
    };
    baseA1.subtitleTrack = splitLongSubtitleCuesByClause(baseA1.subtitleTrack, 16);

    const fixedA1 = composeSmartMashupFromShots(baseA1, shotCandidates, [], [], {
      fastCutFlash: false,
    }).nextState;
    const layoutA1 = computeV1TimelineLayout(fixedA1.videoTrack);
    expect(layoutA1.totalDurationSec).toBeGreaterThanOrEqual(27.576 - 0.15);
    const blockersA1 = auditNleTimelineHealth(fixedA1).filter((f) => f.severity === "blocker");
    expect(blockersA1, JSON.stringify(blockersA1)).toHaveLength(0);

    // 修复 1B：24 秒真音乐「初雪到盛夏」高能纯爱快闪版（真雪景 grab-a0b 起势 -> 真夏日绿荫校园 grab-84f 爆发，彻底剔除不搭调的宿舍地板搞笑片段 grab-719）
    // 严格避开 grab-a0b 7.72–10.18s 与 grab-84f 7 段静止作画，仅保留 21 个高动态、画面与“初雪→盛夏”一致的真实自然镜
    const flashCandidates = [
      { sourcePath: grabA0b, inSec: 0.2, outSec: 2.8, durationSec: 2.6, score: 0.96, energy: "calm" as const, phase: "opening" as const, label: "初雪林荫道侧颜", summary: "雪落树林与围巾少年" },
      { sourcePath: grabA0b, inSec: 3.7, outSec: 6.6, durationSec: 2.9, score: 0.95, energy: "calm" as const, phase: "opening" as const, label: "白雪街道两人对望", summary: "冬雪远景凝望" },
      { sourcePath: grabA0b, inSec: 10.3, outSec: 13.0, durationSec: 2.7, score: 0.94, energy: "medium" as const, phase: "opening" as const, label: "飘雪回头抬眼", summary: "雪花轻落眉梢" },
      { sourcePath: grabA0b, inSec: 13.1, outSec: 15.3, durationSec: 2.2, score: 0.94, energy: "intense" as const, phase: "opening" as const, label: "雪中眼神交汇", summary: "冬季心动瞬间" },
      { sourcePath: grabA0b, inSec: 15.5, outSec: 18.4, durationSec: 2.9, score: 0.95, energy: "intense" as const, phase: "rising" as const, label: "雪林迈步向前", summary: "起势过渡" },
      { sourcePath: grabA0b, inSec: 18.5, outSec: 21.8, durationSec: 3.3, score: 0.93, energy: "calm" as const, phase: "rising" as const, label: "雪夜余韵转身", summary: "冬季收束准备转夏" },
      { sourcePath: grabA0b, inSec: 2.1, outSec: 3.6, durationSec: 1.5, score: 0.92, energy: "intense" as const, phase: "rising" as const, label: "落雪回眸闪切", summary: "冬夏交替前奏" },
      { sourcePath: grab84f, inSec: 0.4, outSec: 4.0, durationSec: 3.6, score: 0.94, energy: "intense" as const, phase: "rising" as const, label: "初夏绿树制服女孩", summary: "冬转夏第一缕绿意" },
      { sourcePath: grab84f, inSec: 4.3, outSec: 11.3, durationSec: 7.0, score: 0.93, energy: "calm" as const, phase: "climax" as const, label: "树影斑驳抬头回望", summary: "夏风轻拂发梢" },
      { sourcePath: grab84f, inSec: 11.5, outSec: 14.3, durationSec: 2.8, score: 0.92, energy: "intense" as const, phase: "climax" as const, label: "绿荫栅栏长椅并坐", summary: "副歌闪切 1" },
      { sourcePath: grab84f, inSec: 17.7, outSec: 22.0, durationSec: 4.3, score: 0.93, energy: "intense" as const, phase: "climax" as const, label: "夏日围栏旁低语", summary: "副歌闪切 2" },
      { sourcePath: grab84f, inSec: 31.2, outSec: 33.8, durationSec: 2.6, score: 0.95, energy: "intense" as const, phase: "climax" as const, label: "晴空街道人来人往", summary: "副歌闪切 3" },
      { sourcePath: grab84f, inSec: 33.9, outSec: 36.3, durationSec: 2.4, score: 0.94, energy: "intense" as const, phase: "climax" as const, label: "阳光围栏远景定格", summary: "副歌闪切 4" },
      { sourcePath: grab84f, inSec: 36.5, outSec: 38.6, durationSec: 2.1, score: 0.95, energy: "intense" as const, phase: "climax" as const, label: "夏装制服女生侧颜", summary: "副歌闪切 5" },
      { sourcePath: grab84f, inSec: 38.8, outSec: 41.2, durationSec: 2.4, score: 0.94, energy: "intense" as const, phase: "climax" as const, label: "阳光下衬衫少年", summary: "副歌闪切 6" },
      { sourcePath: grab84f, inSec: 41.3, outSec: 44.5, durationSec: 3.2, score: 0.94, energy: "intense" as const, phase: "climax" as const, label: "树影微光深情注视", summary: "副歌闪切 7" },
      { sourcePath: grab84f, inSec: 47.0, outSec: 50.0, durationSec: 3.0, score: 0.95, energy: "intense" as const, phase: "climax" as const, label: "夏风叶影闪动", summary: "副歌闪切 8" },
      { sourcePath: grab84f, inSec: 50.1, outSec: 52.5, durationSec: 2.4, score: 0.95, energy: "intense" as const, phase: "climax" as const, label: "夏日重逢回眸", summary: "副歌闪切 9" },
      { sourcePath: grab84f, inSec: 52.6, outSec: 56.2, durationSec: 3.6, score: 0.94, energy: "intense" as const, phase: "ending" as const, label: "晴空微风裙摆", summary: "终章收束准备" },
      { sourcePath: grab84f, inSec: 56.4, outSec: 60.3, durationSec: 3.9, score: 0.96, energy: "calm" as const, phase: "ending" as const, label: "盛夏绿荫温柔告别", summary: "尾奏长情收尾" },
      { sourcePath: grab84f, inSec: 70.3, outSec: 74.8, durationSec: 4.5, score: 0.94, energy: "calm" as const, phase: "ending" as const, label: "盛夏光影留白", summary: "余韵留白" },
    ];
    const realSongPath = path.join(VERIFY_ROOT, "isolated-data/media/cc-inspiring-cinematic-piano.mp3");
    const hasRealSong = fs.existsSync(realSongPath);
    const groovePath = path.join(VERIFY_ROOT, "isolated-data/media/nle-bgm-flash_groove-v2-24s.mp3");
    const hasGrooveBgm = fs.existsSync(groovePath);
    const whooshPath = path.join(VERIFY_ROOT, "isolated-data/media/nle-sfx-whoosh-v2.mp3");
    const boomPath = path.join(VERIFY_ROOT, "isolated-data/media/nle-sfx-boom-v2.mp3");
    // 真实曲目《Inspiring Cinematic Piano (makesound)》[26.0s..50.0s] 实测 96 点能量包络（0-10s 钢琴前奏 -> 10-12s 弦乐爬升 -> 12-20.5s 副歌爆发 -> 20.5-24s 余韵）
    const realSongPeaks96 = [
      0.233, 0.229, 0.252, 0.176, 0.209, 0.316, 0.229, 0.209, 0.214, 0.16, 0.186, 0.145,
      0.166, 0.15, 0.207, 0.174, 0.228, 0.171, 0.157, 0.172, 0.193, 0.159, 0.14, 0.197,
      0.236, 0.264, 0.271, 0.236, 0.278, 0.209, 0.252, 0.247, 0.202, 0.245, 0.257, 0.243,
      0.234, 0.226, 0.236, 0.255, 0.364, 0.267, 0.312, 0.421, 0.383, 0.555, 0.566, 0.552,
      0.859, 0.878, 0.779, 0.755, 0.662, 0.724, 0.719, 0.793, 0.766, 0.733, 0.638, 0.874,
      0.869, 0.76, 0.883, 0.821, 0.91, 0.979, 0.867, 0.864, 0.86, 0.802, 0.738, 0.79,
      0.767, 0.659, 0.719, 0.784, 0.547, 0.491, 0.638, 0.591, 0.691, 0.681, 0.541, 0.909,
      1.0, 0.684, 0.769, 0.928, 0.812, 0.743, 0.714, 0.75, 0.724, 0.681, 0.957, 0.845,
    ];
    const peaksA2 = hasRealSong
      ? realSongPeaks96
      : Array.from({ length: 96 }, (_, idx) => {
          const t = (idx / 95) * 24.0;
          const onBeat = idx % 4 === 0;
          if (t < 5.8) return onBeat ? 0.56 : 0.24;
          if (t < 11.6) return onBeat ? 0.78 : 0.36;
          if (t < 20.6) return onBeat ? 0.96 : 0.44;
          return onBeat ? 0.54 : 0.22;
        });
    const detectedBeats = detectBeatTimestampsFromPeaks(peaksA2, 24.0, {
      minGapSec: 0.65,
      sensitivity: 1.08,
    }).filter((b) => b > 0.6 && b < 23.0);
    // 丝滑节拍分布（~1.0–2.4s 呼吸递进，高潮 1.0–1.2s 连切配合斜切/分屏合拢，拒绝 <0.85s 碎跳）
    const flashBeats = Array.from(
      new Set([
        2.4, 4.8, 7.2, 9.6, 10.8, 12.0, 13.2, 14.4, 15.6, 16.8, 18.0, 19.2, 20.4, 21.8,
        ...detectedBeats.filter((b) => b > 12.1 && b < 20.3).slice(0, 3),
      ]),
    ).sort((a, b) => a - b);

    const extraSfx: NleProjectState["bgmTrack"] = [];
    if (fs.existsSync(whooshPath)) {
      extraSfx.push({
        id: "sfx-riser-11",
        sourcePath: whooshPath,
        label: "转场风声起势",
        role: "sfx",
        timelineStart: 11.2,
        sourceStart: 0,
        sourceEnd: 0.8,
        sourceDuration: 0.8,
        volume: 0.55,
        fadeIn: 0.05,
        fadeOut: 0.1,
        duckOnSpeech: false,
      });
    }
    if (fs.existsSync(boomPath)) {
      extraSfx.push({
        id: "sfx-drop-12",
        sourcePath: boomPath,
        label: "副歌炸点重击",
        role: "sfx",
        timelineStart: 12.0,
        sourceStart: 0,
        sourceEnd: 1.2,
        sourceDuration: 1.2,
        volume: 0.62,
        fadeIn: 0.02,
        fadeOut: 0.3,
        duckOnSpeech: false,
      });
    }

    const baseA2: NleProjectState = {
      ...brokenA,
      projectId: "vidp-490595200248-flash-24s",
      sourceProjectId: "vidp-490595200248",
      title: "初雪到盛夏的纯爱快闪-24s音乐快闪试剪版",
      subtitleMode: "none",
      timelinePolicy: {
        creationMode: "music_mashup",
        masterClock: "music",
        explicitTargetDurationSec: 24.0,
        allowFastCutFlash: true,
        allowAutoSlowdown: false,
        allowRepeatFiller: false,
      },
      voiceoverTrack: [],
      bgmTrack: [
        {
          ...qBgmAsset,
          id: "bgm-a2-flash",
          sourcePath: hasRealSong ? realSongPath : hasGrooveBgm ? groovePath : qBgmAsset.sourcePath,
          label: hasRealSong
            ? "Inspiring Cinematic Piano · makesound (Jamendo CC BY-NC-ND)"
            : hasGrooveBgm
              ? "日漫快闪 124BPM 节拍骨架（合成预览，可换真实歌曲）"
              : qBgmAsset.label,
          timelineStart: 0,
          sourceStart: hasRealSong ? 26.0 : 0,
          sourceEnd: hasRealSong ? 50.0 : 24.0,
          sourceDuration: hasRealSong ? 96.0 : 24.0,
          volume: 0.92,
          fadeIn: 0.45,
          fadeOut: 1.1,
          duckOnSpeech: false,
          waveformPeaks: peaksA2,
        },
        ...extraSfx,
      ],
      // 按用户要求：彻底取消上下文字与字幕，纯靠斜切劈屏、上下双屏合拢、左右开合与音画卡点炫技推进
      overlayTrack: [],
      subtitleTrack: [],
    };
    const composedA2 = composeSmartMashupFromShots(baseA2, flashCandidates, flashBeats, peaksA2, {
      fastCutFlash: true,
      enableSplitScreens: true,
    }).nextState;
    // 季节色彩情绪弧：前 9.6s 冬夜冷调(cool_tech) -> 起势暖影(warm_film) -> 副歌高潮炽热(vivid) -> 尾声柔和(warm_film)
    const seasonalSlots = computeV1TimelineLayout(composedA2.videoTrack).slots;
    const fixedA2: NleProjectState = {
      ...composedA2,
      videoTrack: composedA2.videoTrack.map((c, idx) => {
        const st = seasonalSlots[idx]?.timelineStart ?? 0;
        const colorPreset =
          st < 9.5 ? "cool_tech" : st >= 12.0 && st < 20.3 ? "vivid" : "warm_film";
        return { ...c, colorPreset };
      }),
    };
    const layoutA2 = computeV1TimelineLayout(fixedA2.videoTrack);
    expect(layoutA2.totalDurationSec).toBeGreaterThanOrEqual(22.5);
    expect(layoutA2.totalDurationSec).toBeLessThanOrEqual(25.0);
    // 验证高级炫技分镜结构：电影遮幅拉开(cinema_open) + 上下双屏物理合并(split_tb_merge) + 三联漫切瀑布(triptych_3) + 辉光斜劈(diag_slash) + RGB色差回弹冲击，零上下文字
    expect(fixedA2.videoTrack.length).toBeGreaterThanOrEqual(10);
    expect(fixedA2.videoTrack.every((c) => c.speed >= 0.99)).toBe(true);
    expect(fixedA2.videoTrack[0]?.impactFx).toBe("cinema_open");
    expect(fixedA2.videoTrack.some((c) => c.transitionAfter === "diag_tl" || c.transitionAfter === "diag_tr")).toBe(true);
    expect(fixedA2.videoTrack.some((c) => c.splitMode === "split_tb_merge" && Boolean(c.companionClip?.sourcePath))).toBe(true);
    expect(fixedA2.videoTrack.some((c) => c.splitMode === "triptych_3" && Boolean(c.companionClip?.sourcePath))).toBe(true);
    expect(fixedA2.videoTrack.some((c) => c.splitMode === "diag_slash" && Boolean(c.companionClip?.sourcePath))).toBe(true);
    expect(fixedA2.videoTrack.some((c) => c.impactFx === "rgb_punch")).toBe(true);
    expect(fixedA2.videoTrack.some((c) => c.impactFx === "zoom_punch")).toBe(true);
    expect(fixedA2.overlayTrack).toHaveLength(0);
    expect(fixedA2.subtitleTrack).toHaveLength(0);
    expect(fixedA2.videoTrack[0]!.sourcePath).toBe(grabA0b);
    expect(fixedA2.videoTrack[fixedA2.videoTrack.length - 1]!.sourcePath).toBe(grab84f);
    expect(fixedA2.videoTrack.some((c) => c.sourcePath === grab719)).toBe(false);
    // 验证每个镜头有效时长均 >= 0.80s 避免跳切，且长短有起承转合节奏差
    const clipDurs = fixedA2.videoTrack.map((c) => Number((c.sourceEnd - c.sourceStart).toFixed(2)));
    expect(Math.min(...clipDurs)).toBeGreaterThanOrEqual(0.8);
    expect(Math.max(...clipDurs) - Math.min(...clipDurs)).toBeGreaterThanOrEqual(0.7);
    expect(auditNleTimelineHealth(fixedA2).filter((f) => f.severity === "blocker")).toHaveLength(0);

    // === Case C Baseline & Long Timeline + Short Cut ===
    const fullC = hydrateNleProjectFromVideoRecord(recC!);
    const layoutFullC = computeV1TimelineLayout(fullC.videoTrack);
    expect(layoutFullC.totalDurationSec).toBeCloseTo(118.176, 1);
    expect(auditNleTimelineHealth(fullC).filter((f) => f.severity === "blocker")).toHaveLength(0);

    // 负向验证：若图转视频误把画面裁短为 25.9s 而保留 118.176s 配音，体检必须立刻拦住！
    const truncatedC: NleProjectState = {
      ...fullC,
      videoTrack: fullC.videoTrack.slice(0, 2).map((c, idx) => ({
        ...c,
        sourceEnd: idx === 0 ? 13.62 : 12.63,
        transitionAfter: idx === 0 ? "slide" : "none",
      })),
    };
    expect(computeV1TimelineLayout(truncatedC.videoTrack).totalDurationSec).toBeCloseTo(25.9, 1);
    const truncHealth = auditNleTimelineHealth(truncatedC);
    expect(truncHealth.some((f) => f.code === "voiceover_truncated" && f.severity === "blocker")).toBe(true);

    // 完整长版（~118.18s：图文解说长线版本，blur_fill + editorial 底部安全字幕区避让图卡内嵌底字）
    const fullCleanC: NleProjectState = {
      ...fullC,
      projectId: "vidp-4bb691e43d63-full-118s",
      sourceProjectId: "vidp-4bb691e43d63",
      title: "琼海现场-118s完整解说版",
      subtitleMode: "burn",
      subtitlePreset: "editorial",
      videoTrack: fullC.videoTrack.map((c) => ({ ...c, fit: "blur_fill" })),
      timelinePolicy: {
        creationMode: "editorial_narration",
        masterClock: "voiceover",
        explicitTargetDurationSec: layoutFullC.totalDurationSec,
        allowFastCutFlash: false,
        allowAutoSlowdown: false,
        allowRepeatFiller: false,
      },
    };
    expect(auditNleTimelineHealth(fullCleanC).filter((f) => f.severity === "blocker")).toHaveLength(0);

    // 短切拆条版本（~24.5s：前 2 张核心图文 + 对应 2 段 A1 + 对应字幕）
    const shortC: NleProjectState = {
      ...fullC,
      projectId: "vidp-4bb691e43d63-shortcut-25s",
      sourceProjectId: "vidp-4bb691e43d63",
      title: "琼海现场-短切25s拆条版",
      subtitleMode: "burn",
      subtitlePreset: "editorial",
      videoTrack: fullC.videoTrack.slice(0, 2).map((c, i) => ({
        ...c,
        fit: "blur_fill",
        transitionAfter: i === 0 ? "slide" : "none",
      })),
      voiceoverTrack: fullC.voiceoverTrack.slice(0, 2),
      bgmTrack: fullC.bgmTrack.map((b) => ({ ...b, sourceEnd: 25.0 })),
      subtitleTrack: fullC.subtitleTrack.filter((s) => s.end <= 24.8),
      timelinePolicy: {
        creationMode: "editorial_narration",
        masterClock: "voiceover",
        explicitTargetDurationSec: 24.6,
        allowFastCutFlash: false,
        allowAutoSlowdown: false,
        allowRepeatFiller: false,
      },
    };
    expect(auditNleTimelineHealth(shortC).filter((f) => f.severity === "blocker")).toHaveLength(0);

    fs.mkdirSync(REQUESTS_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(REQUESTS_DIR, "render-req-A1-voiceover.json"),
      JSON.stringify(toRenderRequestPayload(fixedA1), null, 2),
      "utf8",
    );
    fs.writeFileSync(
      path.join(REQUESTS_DIR, "render-req-A2-flash24s.json"),
      JSON.stringify(toRenderRequestPayload(fixedA2), null, 2),
      "utf8",
    );

    // 若已完成实景 VLM 识镜（shots-vlm-live.json），基于真实 VLM 景别/动势/焦点输出《初雪到盛夏》电影语法 V2 版
    const liveVlmJsonPath = path.join(VERIFY_ROOT, "shots-vlm-live.json");
    if (fs.existsSync(liveVlmJsonPath)) {
      const parsedScan = JSON.parse(fs.readFileSync(liveVlmJsonPath, "utf8")) as {
        shots?: Array<{
          sourcePath: string;
          inSec: number;
          outSec: number;
          durationSec: number;
          score: number;
          energy: "calm" | "medium" | "intense";
          label: string;
          summary: string;
          thumbPath?: string;
          shotScale?: "WS" | "MS" | "CU" | "ECU";
          focalPoint?: { x: number; y: number };
          motionDirection?: "left" | "right" | "push" | "pull" | "static";
          avgLuma?: number;
        }>;
      };
      const vlmShots = (parsedScan.shots ?? [])
        .map((s) => {
          const resolvedSrc = path.resolve(
            path.join(VERIFY_ROOT, "isolated-data/media", path.basename(s.sourcePath)),
          );
          const textBlob = `${s.label} ${s.summary}`;
          const phase: "opening" | "rising" | "climax" | "ending" | undefined =
            /雪|冬|低头|凝望/.test(textBlob)
              ? "opening"
              : /高潮|爆发|泪光|重逢/.test(textBlob)
                ? "climax"
                : /校园|晴空|阳光|余韵|夏日/.test(textBlob)
                  ? "ending"
                  : undefined;
          return {
            ...s,
            sourcePath: resolvedSrc,
            ...(phase ? { phase } : {}),
            // 对明确不属于冬雪-盛夏纯爱语境的搞笑倒地片段略降权重，避免混入叙事弧
            score: resolvedSrc === grab719 && /躺地|抛起/.test(textBlob) ? Math.min(s.score, 0.32) : s.score,
          };
        })
        .filter((s) => fs.existsSync(s.sourcePath));

      if (vlmShots.length >= 6) {
        const baseV2: NleProjectState = {
          ...baseA2,
          projectId: "vidp-490595200248-film-v2",
          title: "初雪到盛夏的纯爱快闪-电影语法V2版",
          timelinePolicy: {
            creationMode: "music_mashup",
            masterClock: "music",
            explicitTargetDurationSec: 24.0,
            editingGrammar: "film_v2",
            allowFastCutFlash: false,
            allowAutoSlowdown: false,
            allowRepeatFiller: false,
          },
        };
        const composedV2 = composeSmartMashupFromShots(baseV2, vlmShots, flashBeats, peaksA2, {
          fastCutFlash: false,
          editingGrammar: "film_v2",
        }).nextState;
        const v2Slots = computeV1TimelineLayout(composedV2.videoTrack).slots;
        const fixedA2FilmV2: NleProjectState = {
          ...composedV2,
          videoTrack: composedV2.videoTrack.map((c, idx) => {
            const st = v2Slots[idx]?.timelineStart ?? 0;
            const colorPreset =
              st < 9.5 ? "cool_tech" : st >= 12.0 && st < 20.3 ? "vivid" : "warm_film";
            return { ...c, colorPreset };
          }),
        };

        const hardCutRatioV2 =
          fixedA2FilmV2.videoTrack.slice(0, -1).filter((c) => c.transitionAfter === "none").length /
          Math.max(1, fixedA2FilmV2.videoTrack.length - 1);
        expect(hardCutRatioV2).toBeGreaterThanOrEqual(0.75);
        expect(fixedA2FilmV2.timelinePolicy?.silenceDropRanges?.length ?? 0).toBeGreaterThanOrEqual(1);
        expect(fixedA2FilmV2.videoTrack.every((c) => !c.splitMode || c.splitMode === "none")).toBe(true);
        expect(auditNleTimelineHealth(fixedA2FilmV2).filter((f) => f.severity === "blocker")).toHaveLength(0);

        fs.writeFileSync(
          path.join(REQUESTS_DIR, "render-req-A2-film-v2.json"),
          JSON.stringify(toRenderRequestPayload(fixedA2FilmV2), null, 2),
          "utf8",
        );
      }
    }
    fs.writeFileSync(
      path.join(REQUESTS_DIR, "render-req-C-shortcut25s.json"),
      JSON.stringify(toRenderRequestPayload(shortC), null, 2),
      "utf8",
    );
    fs.writeFileSync(
      path.join(REQUESTS_DIR, "render-req-C-full118s.json"),
      JSON.stringify(toRenderRequestPayload(fullCleanC), null, 2),
      "utf8",
    );
    fs.writeFileSync(
      path.join(REQUESTS_DIR, "render-req-C-truncated-negative.json"),
      JSON.stringify(toRenderRequestPayload(truncatedC, false), null, 2),
      "utf8",
    );

    // 写入隔离数据目录的更新后可编辑工程（不污染真实 %LOCALAPPDATA%\云章）
    const nextDb = {
      projects: [
        ...db.projects,
        serializeNleProjectToVideoRecord(fixedA1),
        serializeNleProjectToVideoRecord(fixedA2),
        serializeNleProjectToVideoRecord(fullCleanC),
        serializeNleProjectToVideoRecord(shortC),
      ],
    };
    fs.writeFileSync(
      path.join(VERIFY_ROOT, "isolated-data/saios/video_projects.after.json"),
      JSON.stringify(nextDb, null, 2),
      "utf8",
    );
  });
});
