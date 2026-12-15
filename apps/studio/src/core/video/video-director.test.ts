import { describe, expect, it } from "vitest";
import type { CharacterCard, VideoRecord } from "../../saios/saios-api";
import type { VideoProjectRecord } from "../works/work-adapters";
import {
  buildRenderPlanFromShots,
  buildShotImagePrompt,
  buildShotVideoPrompt,
  createEmptyShot,
  createEmptyVideoWorkspaceState,
  createExampleVideoWorkspaceState,
  critiqueVideoStoryboard,
  extractMuseVideoPath,
  hydrateVideoWorkspaceFromHandoff,
  hydrateVideoWorkspaceFromProject,
  inspectVideoExportReadiness,
  normalizeMuseDuration,
  parseStoryboardToShots,
  resolveI2vCompletion,
  routeShotGenerationEngine,
  storyboardScenesToVideoShots,
} from "./video-director";

const mockCharacter: CharacterCard = {
  id: "char-1",
  name: "林岚",
  role: "主角",
  archetype: "星际领航员",
  personality: "冷静",
  backstory: "",
  catchphrase: "",
  voiceId: "alloy",
  avatarPath: "D:/char/linlan.png",
  turnaroundPath: "D:/char/linlan-turnaround.png",
  outfitNotes: "银白机能风衣、左肩星徽",
  stylePrompt: "赛博电影厚涂",
  tags: [],
  updatedAt: 1_700_000_000,
};

describe("video-director", () => {
  it("defaults image-to-video shots to a locked camera", () => {
    const emptyWorkspace = createEmptyVideoWorkspaceState();
    const emptyShot = createEmptyShot(1);
    const [parsedShot] = parseStoryboardToShots(JSON.stringify([
      { title: "林岚走出车站", visualPrompt: "林岚穿过雨幕，抬手拢紧外套" },
    ]));

    expect(emptyWorkspace.motion).toBe("none");
    expect(emptyShot.cameraMotion).toBe("none");
    expect(parsedShot.cameraMotion).toBe("none");
  });

  it("parses AI JSON storyboard and preserves existing keyframes", () => {
    const existing = [
      {
        id: "s1",
        index: 1,
        title: "旧镜头1",
        shotType: "远景",
        cameraMotion: "in" as const,
        duration: 3,
        dialogue: "旧台词",
        visualPrompt: "旧画面",
        keyframePath: "D:/frames/f1.png",
        videoPath: "D:/videos/s1-i2v.mp4",
        characterId: "char-1",
      },
    ];
    const raw = JSON.stringify([
      {
        title: "星门开启",
        shotType: "大远景",
        cameraMotion: "out",
        duration: 4,
        dialogue: "星门在云层之上缓缓打开",
        visualPrompt: "巨大悬浮星门在夜云中发光",
      },
      {
        title: "主角特写",
        shotType: "特写",
        cameraMotion: "in",
        duration: 3,
        dialogue: "林岚抬头望向星轨",
        visualPrompt: "少女仰望星空的特写",
      },
    ]);

    const shots = parseStoryboardToShots(raw, existing);
    expect(shots).toHaveLength(2);
    expect(shots[0].keyframePath).toBe("D:/frames/f1.png");
    expect(shots[0].videoPath).toBe("D:/videos/s1-i2v.mp4");
    expect(shots[0].characterId).toBe("char-1");
    expect(shots[0].cameraMotion).toBe("out");
    expect(shots[1].title).toBe("主角特写");
  });

  it("injects character outfit and style anchors into shot prompt", () => {
    const [shot] = parseStoryboardToShots("星门开启，舰队穿越云层");
    const prompt = buildShotImagePrompt(shot, mockCharacter);
    expect(prompt).toContain("林岚");
    expect(prompt).toContain("银白机能风衣");
    expect(prompt).toContain("赛博电影厚涂");
  });

  it("builds Wan2.2 video prompts with explicit scene motion and reference continuity", () => {
    const [shot] = parseStoryboardToShots("星门开启，舰队穿越云层");
    shot.visualPrompt = "巨大悬浮星门在夜云中发光，舰队缓慢穿过";
    shot.cameraMotion = "none";
    const prompt = buildShotVideoPrompt(shot, mockCharacter);
    expect(prompt).toContain("舰队缓慢穿过");
    expect(prompt).toContain("机位完全固定");
    expect(prompt).toContain("禁止缩放、平移、摇镜和裁切");
    expect(prompt).not.toContain("相机缓慢向主体推进");
    expect(prompt).toContain("主体身份、数量、外形");
    expect(prompt).toContain("林岚");
    expect(prompt).toContain("银白机能风衣、左肩星徽");
  });

  it("critiques missing keyframes and unanchored characters accurately", () => {
    const unanchoredChar: CharacterCard = {
      ...mockCharacter,
      id: "char-no-img",
      avatarPath: null,
      turnaroundPath: null,
    };
    const [s1] = parseStoryboardToShots("镜头一");
    s1.characterId = "char-no-img";

    const failReport = critiqueVideoStoryboard([s1], [unanchoredChar]);
    expect(failReport.passed).toBe(false);
    expect(failReport.issues.some((i) => i.severity === "error" && i.message.includes("缺少关键帧"))).toBe(true);
    expect(failReport.issues.some((i) => i.severity === "warn" && i.message.includes("尚无立绘或三视图"))).toBe(true);

    s1.keyframePath = "D:/frames/s1.png";
    s1.characterId = "char-1";
    const passReport = critiqueVideoStoryboard([s1], [mockCharacter]);
    expect(passReport.passed).toBe(true);
    expect(passReport.score).toBe(100);
  });

  it("builds FFmpeg render plan prioritizing dynamic videoPath over keyframePath and honoring subtitles/music", () => {
    const [s1, s2] = parseStoryboardToShots("第一镜台词\n第二镜台词");
    s1.keyframePath = "D:/frames/s1.png";
    s1.videoPath = "D:/videos/s1-i2v.mp4";
    s1.duration = 5;
    s1.cameraMotion = "left";
    s2.keyframePath = "D:/frames/s2.png";
    s2.duration = 3;

    const plan = buildRenderPlanFromShots([s1, s2], {
      width: 1280,
      height: 720,
      fps: 30,
      transition: "fade",
      transitionDuration: 0.6,
      fit: "cover",
      music: "D:/music/theme.wav",
      musicVolume: 0.55,
      burnSubtitles: false,
    });
    expect(plan.clips).toEqual([
      {
        path: "D:/videos/s1-i2v.mp4",
        duration: 5,
        motion: "left",
        caption: null,
      },
      {
        path: "D:/frames/s2.png",
        duration: 3,
        motion: "none",
        caption: null,
      },
    ]);
    expect(plan.music).toBe("D:/music/theme.wav");
    expect(plan.musicVolume).toBe(0.55);
  });

  it("routes shots to s2v, first-last-frame, i2v, or ffmpeg-kenburns based on shot features", () => {
    const [closeUp] = parseStoryboardToShots("林岚开口说：准备跃迁");
    closeUp.shotType = "特写";
    expect(routeShotGenerationEngine(closeUp).recommendedEngine).toBe("s2v-lipsync");

    const [transition] = parseStoryboardToShots("星门缓缓渐变转场");
    transition.shotType = "转场";
    expect(routeShotGenerationEngine(transition).recommendedEngine).toBe("first-last-frame");

    const [action] = parseStoryboardToShots("舰队推进");
    action.cameraMotion = "in";
    expect(routeShotGenerationEngine(action).recommendedEngine).toBe("i2v-motion");

    const staticShot = createEmptyShot(1);
    staticShot.cameraMotion = "none";
    staticShot.dialogue = "";
    expect(routeShotGenerationEngine(staticShot).recommendedEngine).toBe("ffmpeg-kenburns");
  });

  it("hydrates saved project atomically without leaking previous project clips, preview, or render ref", () => {
    const videos: VideoRecord[] = [
      { path: "D:/videos/proj-a.mp4", name: "proj-a.mp4", size: 1024, modifiedMs: 1000 },
    ];
    const projA: VideoProjectRecord = {
      id: "vp-a",
      title: "工程 A",
      ideaInput: "A 创意",
      scriptText: "A 脚本",
      ratio: "9:16",
      motion: "left",
      transition: "slide",
      fit: "contain",
      clipDuration: 5,
      fps: 24,
      transitionDuration: 1.0,
      clips: [{ assetPath: "D:/img/a.png", prompt: "A 图" }],
      shots: [{ id: "sa1", index: 1, title: "A 镜", duration: 5, keyframePath: "D:/img/a.png" }],
      characterIds: ["char-1"],
      renderedVideoPath: "D:/videos/proj-a.mp4",
      musicPath: "D:/music/theme-a.wav",
      musicTitle: "星海主题曲",
      musicTrackId: "trk-a",
      musicVolume: 0.45,
      burnSubtitles: false,
      updatedAt: 100,
    };
    const projB: VideoProjectRecord = {
      id: "vp-b",
      title: "工程 B（空缺省字段）",
      clips: [],
      shots: [],
      updatedAt: 200,
    };

    const stateA = hydrateVideoWorkspaceFromProject(projA, [], videos);
    expect(stateA.savedRenderedVideoPath).toBe("D:/videos/proj-a.mp4");
    expect(stateA.previewVideo?.path).toBe("D:/videos/proj-a.mp4");
    expect(stateA.boundCharacterIds).toEqual(["char-1"]);
    expect(stateA.musicPath).toBe("D:/music/theme-a.wav");
    expect(stateA.musicTitle).toBe("星海主题曲");
    expect(stateA.musicTrackId).toBe("trk-a");
    expect(stateA.musicVolume).toBe(0.45);
    expect(stateA.burnSubtitles).toBe(false);

    const stateB = hydrateVideoWorkspaceFromProject(projB, [], videos);
    expect(stateB.activeVideoProjectId).toBe("vp-b");
    expect(stateB.ideaInput).toBe("");
    expect(stateB.scriptText).toBe("");
    expect(stateB.selectedClips).toEqual([]);
    expect(stateB.shots).toEqual([]);
    expect(stateB.boundCharacterIds).toEqual([]);
    expect(stateB.musicPath).toBeNull();
    expect(stateB.musicTitle).toBeNull();
    expect(stateB.musicTrackId).toBeNull();
    expect(stateB.musicVolume).toBe(0.7);
    expect(stateB.burnSubtitles).toBe(true);
    expect(stateB.savedRenderedVideoPath).toBeNull();
    expect(stateB.previewVideo).toBeNull();
    expect(stateB.ratio).toBe("16:9");
  });

  it("distinguishes empty, example, and handoff origins cleanly and extracts muse video path", () => {
    const empty = createEmptyVideoWorkspaceState();
    expect(empty.origin).toBe("empty");
    expect(empty.ideaInput).toBe("");
    expect(empty.shots).toEqual([]);

    const example = createExampleVideoWorkspaceState();
    expect(example.origin).toBe("example");
    expect(example.shots.length).toBeGreaterThanOrEqual(3);

    const handoff = hydrateVideoWorkspaceFromHandoff({
      title: "音乐送入短片",
      imagePaths: ["D:/img/1.png", "D:/img/2.png"],
      audioPath: "D:/music/track.wav",
      musicTitle: "夏夜配乐",
      musicTrackId: "trk-1",
      characterId: "char-1",
    });
    expect(handoff.origin).toBe("handoff");
    expect(handoff.shots).toHaveLength(2);
    expect(handoff.shots[0].keyframePath).toBe("D:/img/1.png");
    expect(handoff.musicPath).toBe("D:/music/track.wav");
    expect(handoff.musicTitle).toBe("夏夜配乐");
    expect(handoff.musicTrackId).toBe("trk-1");
    expect(handoff.boundCharacterIds).toEqual(["char-1"]);

    // muse_video.rs 返回 `path` 而非 `localPath`
    expect(extractMuseVideoPath({ path: "D:/videos/muse-1.mp4" })).toBe("D:/videos/muse-1.mp4");
    expect(extractMuseVideoPath({ localPath: "D:/videos/legacy.mp4" })).toBe("D:/videos/legacy.mp4");
    expect(extractMuseVideoPath({})).toBeNull();
    expect(normalizeMuseDuration(3)).toBe(5);
    expect(normalizeMuseDuration(6)).toBe(6);
    expect(normalizeMuseDuration(9)).toBe(8);
    expect(normalizeMuseDuration(12)).toBe(10);
  });

  it("validates I2V version conflicts and pre-export readiness accurately", () => {
    const shots = [
      { ...createEmptyShot(1), id: "s1", keyframePath: "D:/f1.png", videoPath: "D:/v1.mp4", duration: 5 },
      { ...createEmptyShot(2), id: "s2", keyframePath: "D:/f2.png", duration: 3 },
      { ...createEmptyShot(3), id: "s3", keyframePath: null, videoPath: null, duration: 4 },
    ];
    const binding = {
      jobId: "m-1",
      projectId: "vp-a",
      projectTitle: "工程 A",
      shotId: "s2",
      shotIndex: 2,
      sourceKeyframePath: "D:/f2.png",
      createdAt: 1000,
    };

    expect(resolveI2vCompletion(binding, "D:/i2v-2.mp4", "vp-a", shots)).toEqual({
      kind: "bind",
      shotId: "s2",
      videoPath: "D:/i2v-2.mp4",
    });

    const otherProj = resolveI2vCompletion(binding, "D:/i2v-2.mp4", "vp-b", shots);
    expect(otherProj.kind).toBe("conflict");
    if (otherProj.kind === "conflict") expect(otherProj.reason).toBe("other-project");

    const changedSrc = resolveI2vCompletion(
      binding,
      "D:/i2v-2.mp4",
      "vp-a",
      shots.map((s) => (s.id === "s2" ? { ...s, keyframePath: "D:/f2-new.png" } : s)),
    );
    expect(changedSrc.kind).toBe("conflict");
    if (changedSrc.kind === "conflict") expect(changedSrc.reason).toBe("source-changed");

    const deleted = resolveI2vCompletion(
      binding,
      "D:/i2v-2.mp4",
      "vp-a",
      shots.filter((s) => s.id !== "s2"),
    );
    expect(deleted.kind).toBe("conflict");
    if (deleted.kind === "conflict") expect(deleted.reason).toBe("shot-deleted");

    const partial = inspectVideoExportReadiness(shots, "D:/bgm.wav");
    expect(partial.canFullExport).toBe(false);
    expect(partial.canPartialExport).toBe(true);
    expect(partial.missingShots.map((s) => s.id)).toEqual(["s3"]);
    expect(partial.dynamicCount).toBe(1);
    expect(partial.keyframeCount).toBe(1);
    expect(partial.totalDurationSec).toBe(8);
    expect(partial.hasMusic).toBe(true);

    const full = inspectVideoExportReadiness(shots.slice(0, 2), null);
    expect(full.canFullExport).toBe(true);
    expect(full.canPartialExport).toBe(false);
  });

describe("storyboardScenesToVideoShots（P2 章节一键视频化）", () => {
  it("把分镜场次映射成时间轴镜头：生图词→视觉提示、运镜→motion、台词拼接", () => {
    const shots = storyboardScenesToVideoShots([
      {
        sceneNo: 1,
        location: "天台",
        timeOfDay: "黄昏",
        characters: ["林岚"],
        action: "林岚攥着失物招领单，风向她冲锋衣里灌",
        dialogue: [
          { speaker: "林岚", line: "你到底是谁？", emotion: "质问" },
        ],
        narration: "",
        cameraShot: "中景缓慢推进",
        durationSecs: 5,
        imagePrompt: "黄昏天台，短发女孩攥着纸张，逆光剪影",
        videoPrompt: "镜头缓慢推进",
      },
      {
        sceneNo: 2,
        location: "巷口",
        durationSecs: 30,
        cameraShot: "远景固定",
        videoPrompt: "镜头静止",
      },
    ]);
    expect(shots).toHaveLength(2);
    expect(shots[0].title).toContain("场次 1");
    expect(shots[0].title).toContain("天台");
    expect(shots[0].visualPrompt).toBe("黄昏天台，短发女孩攥着纸张，逆光剪影；动作：林岚攥着失物招领单，风向她冲锋衣里灌");
    expect(shots[0].cameraMotion).toBe("in");
    expect(shots[0].duration).toBe(5);
    expect(shots[0].dialogue).toContain("林岚（质问）：你到底是谁？");
    // 第二镜：超长时长截断到 15，「静止」映射 none，缺生图词时回落到动作+角色
    expect(shots[1].duration).toBe(15);
    expect(shots[1].cameraMotion).toBe("none");
    expect(shots[1].visualPrompt).toContain("巷口");
  });

  it("hydrateVideoWorkspaceFromHandoff 用结构化分镜直接生成镜头并保留剧本文本", () => {
    const ws = hydrateVideoWorkspaceFromHandoff({
      title: "迷失天台",
      scenes: [
        { sceneNo: 1, durationSecs: 4, imagePrompt: "测试画面", videoPrompt: "推进" },
      ],
      scriptText: "# 剧本 markdown",
    });
    expect(ws.shots).toHaveLength(1);
    expect(ws.shots[0].visualPrompt).toBe("测试画面");
    expect(ws.scriptText).toBe("# 剧本 markdown");
    expect(ws.projectTitle).toBe("迷失天台");
  });
});
});
