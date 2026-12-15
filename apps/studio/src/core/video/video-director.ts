import type { CharacterCard, HistoryRecord, VideoRecord } from "../../saios/saios-api";
import type { VideoProjectRecord } from "../works/work-adapters";

export type ShotMotion = "in" | "out" | "left" | "right" | "none";

export interface VideoShot {
  id: string;
  index: number;
  title: string;
  shotType: string;
  cameraMotion: ShotMotion;
  duration: number;
  dialogue: string;
  visualPrompt: string;
  keyframePath?: string | null;
  /** 外部 I2V 或动态视频段本地路径；渲染时优先于静态关键帧进入 FFmpeg 拼接。 */
  videoPath?: string | null;
  characterId?: string | null;
}

export interface VideoCriticIssue {
  shotIndex: number;
  severity: "error" | "warn";
  message: string;
}

export interface VideoCriticReport {
  score: number;
  passed: boolean;
  issues: VideoCriticIssue[];
}

export type VideoWorkspaceOrigin = "empty" | "example" | "saved" | "handoff";

export interface VideoWorkspaceState {
  origin: VideoWorkspaceOrigin;
  activeVideoProjectId: string;
  projectTitle: string;
  ideaInput: string;
  scriptText: string;
  ratio: string;
  motion: ShotMotion;
  transition: string;
  transitionDuration: number;
  clipDuration: number;
  fps: 24 | 25 | 30;
  fit: "cover" | "contain";
  shots: VideoShot[];
  selectedClips: HistoryRecord[];
  boundCharacterIds: string[];
  musicPath: string | null;
  musicTitle: string | null;
  musicTrackId: string | null;
  musicVolume: number;
  burnSubtitles: boolean;
  /** 本工程已保存的成片引用（与视频库临时预览严格分离）。 */
  savedRenderedVideoPath: string | null;
  /** 当前播放器正在预览的视频对象。 */
  previewVideo: VideoRecord | null;
}

export const EXAMPLE_VIDEO_IDEA = "宇宙飞船穿越发光星云抵达赛博浮空城";
export const EXAMPLE_VIDEO_SCRIPT =
  "镜头1：星门开启，舰队穿越云层\n镜头2：悬浮城穹顶泛起霓虹流光\n镜头3：夜雨霓虹下的观景台凝望";

const VALID_MOTIONS: ShotMotion[] = ["in", "out", "left", "right", "none"];
const VALID_RATIOS = ["16:9", "9:16", "1:1"];
const VALID_TRANSITIONS = ["fade", "slide", "up", "zoom", "none"];
const MUSE_DURATIONS = [5, 6, 8, 10] as const;

function normalizeMotion(raw: unknown): ShotMotion {
  if (typeof raw === "string" && VALID_MOTIONS.includes(raw as ShotMotion)) {
    return raw as ShotMotion;
  }
  return "none";
}

/** 规范化任意外部/旧版镜头列表（前后端与对话写入统一口径）。 */
export function normalizeVideoShots(raw: unknown): VideoShot[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item, i) => {
    const s = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const title = typeof s.title === "string" && s.title.trim() ? s.title.trim() : `镜头 ${i + 1}`;
    const rawDuration = typeof s.duration === "number" ? s.duration : Number(s.duration);
    const duration = Number.isFinite(rawDuration) ? Math.max(1, Math.min(15, rawDuration)) : 3;
    const keyframePath =
      typeof s.keyframePath === "string" && s.keyframePath.trim() ? s.keyframePath.trim() : null;
    const videoPath =
      typeof s.videoPath === "string" && s.videoPath.trim() ? s.videoPath.trim() : null;
    return {
      id: typeof s.id === "string" && s.id.trim() ? s.id.trim() : `shot-${i + 1}`,
      index: i + 1,
      title,
      shotType:
        typeof s.shotType === "string" && s.shotType.trim()
          ? s.shotType.trim()
          : i === 0
            ? "远景建立"
            : "中景推进",
      cameraMotion: normalizeMotion(s.cameraMotion),
      duration,
      dialogue: typeof s.dialogue === "string" ? s.dialogue : "",
      visualPrompt:
        typeof s.visualPrompt === "string" && s.visualPrompt.trim() ? s.visualPrompt.trim() : title,
      keyframePath,
      videoPath,
      characterId:
        typeof s.characterId === "string" && s.characterId.trim() ? s.characterId.trim() : null,
    };
  });
}

/** 从 muse_video 轮询结果中提取本地成片路径（后端字段为 `path`，兼容旧字段 `localPath`）。 */
export function extractMuseVideoPath(status: {
  path?: string | null;
  localPath?: string | null;
}): string | null {
  const raw = status.path ?? status.localPath ?? "";
  return raw.trim() || null;
}

/** muse2api 支持 5 / 6 / 8 / 10 秒四档，将任意镜头时长归一化到最接近的合法档位。 */
export function normalizeMuseDuration(durationSec: number): 5 | 6 | 8 | 10 {
  const target = Number.isFinite(durationSec) ? durationSec : 5;
  let best: 5 | 6 | 8 | 10 = 5;
  let bestDiff = Math.abs(target - best);
  for (const cand of MUSE_DURATIONS) {
    const diff = Math.abs(target - cand);
    if (diff < bestDiff) {
      best = cand;
      bestDiff = diff;
    }
  }
  return best;
}

export function createEmptyShot(index: number, dialogue = "", keyframePath: string | null = null): VideoShot {
  return {
    id: `shot-${index}-${Date.now().toString(36)}`,
    index,
    title: `镜头 ${index}`,
    shotType: index === 1 ? "远景建立" : "中景",
    cameraMotion: "none",
    duration: 3,
    dialogue,
    visualPrompt: dialogue || `镜头 ${index} 画面描述`,
    keyframePath,
    videoPath: null,
    characterId: null,
  };
}

export function createEmptyVideoWorkspaceState(): VideoWorkspaceState {
  return {
    origin: "empty",
    activeVideoProjectId: "",
    projectTitle: "新视频工程",
    ideaInput: "",
    scriptText: "",
    ratio: "16:9",
    motion: "none",
    transition: "fade",
    transitionDuration: 0.6,
    clipDuration: 3,
    fps: 30,
    fit: "cover",
    shots: [],
    selectedClips: [],
    boundCharacterIds: [],
    musicPath: null,
    musicTitle: null,
    musicTrackId: null,
    musicVolume: 0.7,
    burnSubtitles: true,
    savedRenderedVideoPath: null,
    previewVideo: null,
  };
}

export function createExampleVideoWorkspaceState(): VideoWorkspaceState {
  return {
    ...createEmptyVideoWorkspaceState(),
    origin: "example",
    projectTitle: "星门浮空城示例工程",
    ideaInput: EXAMPLE_VIDEO_IDEA,
    scriptText: EXAMPLE_VIDEO_SCRIPT,
    shots: parseStoryboardToShots(EXAMPLE_VIDEO_SCRIPT),
  };
}

/**
 * 打开保存工程时做原子全量恢复：所有缺失字段归零/用工程默认，严禁携带上一个工程的素材、角色或成片引用。
 */
export function hydrateVideoWorkspaceFromProject(
  vp: VideoProjectRecord,
  hList: HistoryRecord[],
  vList: VideoRecord[],
): VideoWorkspaceState {
  const restoredClips: HistoryRecord[] = (vp.clips ?? []).map((c, idx) => {
    const matched = hList.find((h) => h.assetPath === c.assetPath);
    return (
      matched ?? {
        id: `vp-clip-${vp.id}-${idx}`,
        operation: "generate",
        prompt: c.prompt || `素材 ${idx + 1}`,
        assetPath: c.assetPath,
        createdAt: "",
        width: 1024,
        height: 1024,
      }
    );
  });

  let normalizedShots = normalizeVideoShots(vp.shots);
  if (normalizedShots.length === 0 && vp.scriptText?.trim()) {
    normalizedShots = parseStoryboardToShots(vp.scriptText);
  }
  // 兼容旧工程：若只有 clips 而没有任何 shots，把 clips 映射成镜头，避免编辑区空白。
  if (normalizedShots.length === 0 && restoredClips.length > 0) {
    normalizedShots = restoredClips.map((c, idx) => ({
      id: `clip-shot-${idx + 1}`,
      index: idx + 1,
      title: `镜头 ${idx + 1}`,
      shotType: idx === 0 ? "远景建立" : "中景推进",
      cameraMotion: normalizeMotion(vp.motion),
      duration: Math.max(1, Math.min(15, vp.clipDuration || 3)),
      dialogue: "",
      visualPrompt: c.prompt || `镜头 ${idx + 1}`,
      keyframePath: c.assetPath,
      videoPath: null,
      characterId: null,
    }));
  }

  const savedRenderedVideoPath =
    typeof vp.renderedVideoPath === "string" && vp.renderedVideoPath.trim()
      ? vp.renderedVideoPath.trim()
      : null;
  const matchedVideo = savedRenderedVideoPath
    ? vList.find((v) => v.path === savedRenderedVideoPath) ?? null
    : null;

  const savedMusicPath =
    typeof vp.musicPath === "string" && vp.musicPath.trim() ? vp.musicPath.trim() : null;
  const savedMusicTitle =
    typeof vp.musicTitle === "string" && vp.musicTitle.trim() ? vp.musicTitle.trim() : null;
  const savedMusicTrackId =
    typeof vp.musicTrackId === "string" && vp.musicTrackId.trim() ? vp.musicTrackId.trim() : null;
  const savedMusicVolume =
    typeof vp.musicVolume === "number" && Number.isFinite(vp.musicVolume)
      ? Math.max(0, Math.min(1, vp.musicVolume))
      : 0.7;
  const savedBurnSubtitles = typeof vp.burnSubtitles === "boolean" ? vp.burnSubtitles : true;

  return {
    origin: "saved",
    activeVideoProjectId: vp.id,
    projectTitle: vp.title || "未命名视频工程",
    ideaInput: vp.ideaInput ?? "",
    scriptText: vp.scriptText ?? "",
    ratio: vp.ratio && VALID_RATIOS.includes(vp.ratio) ? vp.ratio : "16:9",
    motion: normalizeMotion(vp.motion),
    transition: vp.transition && VALID_TRANSITIONS.includes(vp.transition) ? vp.transition : "fade",
    transitionDuration:
      typeof vp.transitionDuration === "number" && Number.isFinite(vp.transitionDuration)
        ? Math.max(0.1, Math.min(3, vp.transitionDuration))
        : 0.6,
    clipDuration:
      typeof vp.clipDuration === "number" && Number.isFinite(vp.clipDuration)
        ? Math.max(1, Math.min(15, vp.clipDuration))
        : 3,
    fps: vp.fps === 24 || vp.fps === 25 || vp.fps === 30 ? vp.fps : 30,
    fit: vp.fit === "contain" ? "contain" : "cover",
    shots: normalizedShots,
    selectedClips: restoredClips,
    boundCharacterIds: Array.isArray(vp.characterIds) ? [...vp.characterIds] : [],
    musicPath: savedMusicPath,
    musicTitle: savedMusicTitle,
    musicTrackId: savedMusicTrackId,
    musicVolume: savedMusicVolume,
    burnSubtitles: savedBurnSubtitles,
    savedRenderedVideoPath,
    previewVideo: matchedVideo,
  };
}

/**
 * P2 章节一键视频化：小说分镜场次（NovelScriptScene 的结构化镜像，
 * 避免核心层反向依赖小说类型）转成视频时间轴镜头。
 * 串场规则：场次→镜头，生图词→visualPrompt，运镜描述按关键词归一到 ShotMotion，
 * durationSecs 截断到 [1,15]，台词拼接为单镜对白。
 */
export interface StoryboardSceneHandoff {
  sceneNo?: number;
  location?: string;
  timeOfDay?: string;
  characters?: string[];
  action?: string;
  dialogue?: { speaker?: string; line?: string; emotion?: string }[];
  narration?: string;
  cameraShot?: string;
  durationSecs?: number;
  imagePrompt?: string;
  videoPrompt?: string;
}

function motionFromVideoPrompt(raw?: string): ShotMotion {
  const s = (raw ?? "").toLowerCase();
  if (/推近|推进|靠近|zoom.?in|push.?in/.test(s)) return "in";
  if (/拉|退|远|zoom.?out|out/.test(s)) return "out";
  if (/左|left|pan.?left/.test(s)) return "left";
  if (/右|right|pan.?right/.test(s)) return "right";
  if (/静止|固定|none|still/.test(s)) return "none";
  return "none";
}

export function storyboardScenesToVideoShots(scenes: StoryboardSceneHandoff[]): VideoShot[] {
  return scenes.slice(0, 12).map((sc, idx) => {
    const lines = (sc.dialogue ?? [])
      .map((d) => `${d.speaker ?? ""}（${d.emotion ?? "平静"}）：${d.line ?? ""}`.trim())
      .filter(Boolean);
    const parts: string[] = [];
    if (sc.location) parts.push(sc.location);
    if (sc.timeOfDay) parts.push(sc.timeOfDay);
    const title = `场次 ${sc.sceneNo ?? idx + 1}${parts.length ? " · " + parts.join(" ") : ""}`;
    return {
      id: `storyboard-shot-${idx + 1}`,
      index: idx + 1,
      title,
      shotType: sc.cameraShot?.trim() || "中景",
      cameraMotion: motionFromVideoPrompt(sc.videoPrompt),
      duration: Math.max(1, Math.min(15, Math.round(sc.durationSecs ?? 3))),
      dialogue: lines.join("\n"),
      visualPrompt:
        [
          sc.imagePrompt?.trim(),
          sc.action?.trim() ? `动作：${sc.action.trim()}` : "",
          !sc.imagePrompt?.trim() && sc.characters?.length ? `角色：${sc.characters.join("、")}` : "",
          !sc.imagePrompt?.trim() && sc.narration?.trim() ? `旁白：${sc.narration.trim()}` : "",
        ].filter(Boolean).join("；") || title,
      keyframePath: null,
      videoPath: null,
      characterId: null,
    };
  });
}

/** 从其他工作台（设计工作室 / 音乐 / 角色卡）带素材进入时构造独立交接工程。 */
export function hydrateVideoWorkspaceFromHandoff(ctx: {
  title?: string;
  imagePaths?: string[];
  audioPath?: string | null;
  musicTitle?: string | null;
  musicTrackId?: string | null;
  characterId?: string;
  /** P2 章节一键视频化：小说分镜场次直接转成视频时间轴镜头 */
  scenes?: StoryboardSceneHandoff[];
  /** 小说剧本 Markdown，便于视频页内继续解析编辑 */
  scriptText?: string;
}): VideoWorkspaceState {
  const base = createEmptyVideoWorkspaceState();
  const scenes = ctx.scenes ?? [];
  const images = (ctx.imagePaths ?? []).map((p) => p.trim()).filter(Boolean);
  let shots: VideoShot[];
  if (scenes.length > 0) {
    // 一键视频化：结构化分镜场次优先，不再走 markdown 往返解析
    shots = storyboardScenesToVideoShots(scenes);
    if (ctx.scriptText) base.scriptText = ctx.scriptText;
  } else {
    shots =
      images.length > 0
        ? images.map((p, idx) => ({
            id: `handoff-shot-${idx + 1}-${Date.now().toString(36)}`,
            index: idx + 1,
            title: ctx.title ? `${ctx.title} #${idx + 1}` : `交接镜头 ${idx + 1}`,
            shotType: idx === 0 ? "远景建立" : "中景固定",
            cameraMotion: "none",
            duration: 3,
            dialogue: "",
            visualPrompt: ctx.title || `交接素材 ${idx + 1}`,
            keyframePath: p,
            videoPath: null,
            characterId: ctx.characterId ?? null,
          }))
        : [
            {
              ...createEmptyShot(1),
              characterId: ctx.characterId ?? null,
            },
          ];
  }

  return {
    ...base,
    origin: "handoff",
    projectTitle: ctx.title?.trim() || "跨工作台交接视频工程",
    shots,
    boundCharacterIds: ctx.characterId ? [ctx.characterId] : [],
    musicPath: ctx.audioPath?.trim() || null,
    musicTitle: ctx.musicTitle?.trim() || null,
    musicTrackId: ctx.musicTrackId?.trim() || null,
  };
}

/**
 * 将 AI 分镜 JSON 或多行脚本文本解析为结构化分镜列表，并尽量保留既有关键帧、动态段与角色绑定。
 */
export function parseStoryboardToShots(raw: string, existingShots: VideoShot[] = []): VideoShot[] {
  const trimmed = raw.trim();
  if (!trimmed) return existingShots;

  const jsonMatch = trimmed.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const arr = JSON.parse(jsonMatch[0]) as unknown[];
      if (Array.isArray(arr) && arr.length > 0) {
        return arr.slice(0, 12).map((item, idx) => {
          const obj = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
          const prev = existingShots[idx];
          const dialogue = typeof obj.dialogue === "string" ? obj.dialogue.trim() : prev?.dialogue ?? "";
          const visualPrompt =
            typeof obj.visualPrompt === "string" && obj.visualPrompt.trim()
              ? obj.visualPrompt.trim()
              : dialogue || prev?.visualPrompt || `镜头 ${idx + 1}`;
          const duration =
            typeof obj.duration === "number" && obj.duration >= 1 && obj.duration <= 15
              ? obj.duration
              : prev?.duration ?? 3;
          return {
            id: prev?.id ?? `shot-${idx + 1}`,
            index: idx + 1,
            title: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : `镜头 ${idx + 1}`,
            shotType: typeof obj.shotType === "string" && obj.shotType.trim() ? obj.shotType.trim() : "中景",
            cameraMotion: normalizeMotion(obj.cameraMotion),
            duration,
            dialogue,
            visualPrompt,
            keyframePath: prev?.keyframePath ?? null,
            videoPath: prev?.videoPath ?? null,
            characterId: prev?.characterId ?? null,
          };
        });
      }
    } catch {
      // fall through to line-based parsing
    }
  }

  const lines = trimmed
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);

  return lines.map((line, idx) => {
    const prev = existingShots[idx];
    const clean = line.replace(/^镜头\s*\d+[：:]\s*/, "");
    return {
      id: prev?.id ?? `shot-${idx + 1}`,
      index: idx + 1,
      title: prev?.title ?? `镜头 ${idx + 1}`,
      shotType: prev?.shotType ?? (idx === 0 ? "远景建立" : "中景"),
      cameraMotion: prev?.cameraMotion ?? "none",
      duration: prev?.duration ?? 3,
      dialogue: clean,
      visualPrompt: prev?.visualPrompt && prev.visualPrompt !== prev.dialogue ? prev.visualPrompt : clean,
      keyframePath: prev?.keyframePath ?? null,
      videoPath: prev?.videoPath ?? null,
      characterId: prev?.characterId ?? null,
    };
  });
}

/**
 * 为单镜关键帧生成注入角色一致性锚点（三视图/头像描述、服装约束、画风锚点）的提示词。
 */
export function buildShotImagePrompt(shot: VideoShot, character?: CharacterCard | null): string {
  const parts: string[] = [
    `电影感动画分镜关键帧`,
    `景别：${shot.shotType}`,
    `画面内容：${shot.visualPrompt || shot.dialogue}`,
  ];
  if (character) {
    parts.push(`出场角色：${character.name}（${character.role}，${character.archetype}）`);
    if (character.outfitNotes?.trim()) {
      parts.push(`服装与外貌固定约束：${character.outfitNotes.trim()}`);
    }
    if (character.stylePrompt?.trim()) {
      parts.push(`画风锚点：${character.stylePrompt.trim()}`);
    }
  }
  return parts.join("，");
}

/** 为 Wan2.2 编写动作型提示词，明确动画主体、镜头运动与首帧连续性。 */
export function buildShotVideoPrompt(shot: VideoShot, character?: CharacterCard | null): string {
  const motion: Record<ShotMotion, string> = {
    in: "相机缓慢向主体推进，使用真实的空间视差，不要把整张图片放大",
    out: "相机缓慢后退，呈现真实的空间视差，不要把整张图片缩小",
    left: "相机平稳向左横移，主体保持在合理构图位置",
    right: "相机平稳向右横移，主体保持在合理构图位置",
    none: "机位完全固定；画幅、构图和主体尺度全程不变，禁止缩放、平移、摇镜和裁切；运动只发生在主体或场景内部",
  };
  const visual = shot.visualPrompt.trim() || shot.dialogue.trim() || shot.title.trim();
  const parts = [
    `从参考首帧自然延续动画，画面内容：${visual}`,
    `只按画面描述中的具体动作生成清晰、连贯、符合物理规律的运动；保持主体身份、数量、外形、服装、物体和空间关系与首帧一致，不用整幅画面缩放来代替主体动作。`,
    `镜头运动：${motion[shot.cameraMotion]}。保持原有画风、色彩与构图，不添加文字、角色或新物体。`,
  ];
  if (character) {
    parts.push(`角色一致性：${character.name} 的脸、发型、服装和身形在所有帧中保持一致。`);
    if (character.outfitNotes?.trim()) parts.push(`外貌服装约束：${character.outfitNotes.trim()}`);
    if (character.stylePrompt?.trim()) parts.push(`画风锚点：${character.stylePrompt.trim()}`);
  }
  return parts.join(" ");
}

export const WAN22_VIDEO_NEGATIVE_PROMPT =
  "static image, still frame, Ken Burns effect, zooming the whole image, camera shake, flicker, jitter, frame warping, morphing, melting outlines, duplicate subjects, extra limbs, extra objects, new text, subtitles, logo, scene cut, abrupt transition, photorealistic if the reference is illustrated";

/**
 * 导演渲染前质检 Critic：检查缺失素材（动态段或关键帧均缺）、角色参考图缺失、空台词与时长越界。
 */
export function critiqueVideoStoryboard(
  shots: VideoShot[],
  characters: CharacterCard[] = [],
): VideoCriticReport {
  const issues: VideoCriticIssue[] = [];
  if (shots.length === 0) {
    return {
      score: 0,
      passed: false,
      issues: [{ shotIndex: 0, severity: "error", message: "分镜列表为空，请先添加或拆解分镜" }],
    };
  }

  const charMap = new Map(characters.map((c) => [c.id, c]));
  let score = 100;

  for (const shot of shots) {
    if (!shot.videoPath && !shot.keyframePath) {
      score -= 22;
      issues.push({
        shotIndex: shot.index,
        severity: "error",
        message: `第 ${shot.index} 镜缺少关键帧图像或动态视频，无法直接渲染`,
      });
    }
    if (!shot.dialogue.trim()) {
      score -= 5;
      issues.push({
        shotIndex: shot.index,
        severity: "warn",
        message: `第 ${shot.index} 镜未填写旁白/字幕，若开启字幕烧录将留空或用标题`,
      });
    }
    if (shot.duration < 1 || shot.duration > 15) {
      score -= 8;
      issues.push({
        shotIndex: shot.index,
        severity: "warn",
        message: `第 ${shot.index} 镜时长（${shot.duration}s）超出建议范围 1–15s`,
      });
    }
    if (shot.characterId) {
      const ch = charMap.get(shot.characterId);
      if (ch && !ch.turnaroundPath && !ch.avatarPath) {
        score -= 8;
        issues.push({
          shotIndex: shot.index,
          severity: "warn",
          message: `第 ${shot.index} 镜绑定的角色「${ch.name}」尚无立绘或三视图参考图，跨镜一致性可能漂移`,
        });
      }
    }
  }

  const boundedScore = Math.max(0, Math.min(100, score));
  const hasErrors = issues.some((i) => i.severity === "error");
  return {
    score: boundedScore,
    passed: !hasErrors && boundedScore >= 70,
    issues,
  };
}

export function buildRenderPlanFromShots(
  shots: VideoShot[],
  opts: {
    width: number;
    height: number;
    fps: number;
    transition: string;
    transitionDuration: number;
    fit: "cover" | "contain";
    music?: string | null;
    musicVolume?: number;
    burnSubtitles?: boolean;
  },
) {
  const ready = shots.filter((s) => Boolean(s.videoPath || s.keyframePath));
  const includeCaption = opts.burnSubtitles ?? true;
  return {
    clips: ready.map((s) => ({
      path: (s.videoPath || s.keyframePath)!,
      duration: Math.max(1, Math.min(15, s.duration || 3)),
      motion: s.cameraMotion || "in",
      caption: includeCaption ? (s.dialogue || s.title || `镜头 ${s.index}`).slice(0, 110) : null,
    })),
    width: opts.width,
    height: opts.height,
    fps: opts.fps,
    transition: opts.transition,
    transitionDuration: opts.transitionDuration,
    music: opts.music ?? null,
    musicVolume: typeof opts.musicVolume === "number" ? opts.musicVolume : 0.8,
    fit: opts.fit,
  };
}

export type ShotEngineRoute = {
  recommendedEngine: "s2v-lipsync" | "i2v-motion" | "first-last-frame" | "ffmpeg-kenburns";
  label: string;
  reason: string;
  executableLocally: boolean;
};

/**
 * 基于分镜景别、运镜与语音/台词特征推荐最优视频生成路由，并诚实区分本地可执行的 FFmpeg 合成与外部 I2V/S2V 模型路由。
 */
export function routeShotGenerationEngine(shot: VideoShot, hasAudioTrack = false): ShotEngineRoute {
  const isCloseUp = /特写|近景|对白|close/i.test(shot.shotType);
  const hasDialogue = Boolean(shot.dialogue.trim());
  if ((isCloseUp && hasDialogue) || (hasAudioTrack && hasDialogue && shot.characterId)) {
    return {
      recommendedEngine: "s2v-lipsync",
      label: "仅规划标注：口型同步（本地用 FFmpeg 合成兜底）",
      reason: "特写/对白镜头含角色台词；当前环境暂未接入 S2V 口型模型，渲染走 FFmpeg",
      executableLocally: false,
    };
  }
  if (/转场|过渡|渐变|transition|morph/i.test(shot.shotType + shot.visualPrompt)) {
    return {
      recommendedEngine: "first-last-frame",
      label: "仅规划标注：首尾帧插值（本地用 FFmpeg 转场兜底）",
      reason: "过渡/转场镜头适合首尾帧插值；当前环境渲染走 FFmpeg 转场",
      executableLocally: false,
    };
  }
  if (shot.cameraMotion !== "none") {
    return {
      recommendedEngine: "i2v-motion",
      label: "可执行：外部 I2V / FFmpeg 运镜",
      reason: "含推拉摇移运镜指令，可生成外部 I2V 动态段或本地 FFmpeg 运镜",
      executableLocally: true,
    };
  }
  return {
    recommendedEngine: "ffmpeg-kenburns",
    label: "可执行：本地 FFmpeg 合成",
    reason: "静止镜头，直接使用本地 FFmpeg 稳定渲染",
    executableLocally: true,
  };
}

/** 外部 I2V 任务挂起记录：记录工程 ID、镜头 ID、任务 ID 与提交时源关键帧版本。 */
export interface PendingI2vBinding {
  jobId: string;
  /** Existing records without this field are Muse jobs. */
  provider?: "muse" | "scnet" | "wan22" | "cosmos3";
  projectId: string;
  projectTitle: string;
  shotId: string;
  shotIndex: number;
  sourceKeyframePath: string;
  createdAt: number;
}

const PENDING_I2V_KEY = "yuncai:video:pending-i2v";

export function readPendingI2vBindings(): PendingI2vBinding[] {
  try {
    const raw = window.localStorage.getItem(PENDING_I2V_KEY);
    const parsed = raw ? (JSON.parse(raw) as PendingI2vBinding[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function savePendingI2vBinding(binding: PendingI2vBinding): void {
  try {
    const list = readPendingI2vBindings().filter((b) => b.jobId !== binding.jobId);
    list.push(binding);
    window.localStorage.setItem(PENDING_I2V_KEY, JSON.stringify(list.slice(-30)));
  } catch {
    /* ignore quota */
  }
}

export function removePendingI2vBinding(jobId: string): void {
  try {
    const list = readPendingI2vBindings().filter((b) => b.jobId !== jobId);
    window.localStorage.setItem(PENDING_I2V_KEY, JSON.stringify(list));
  } catch {
    /* ignore quota */
  }
}

export type I2vResolution =
  | { kind: "bind"; shotId: string; videoPath: string }
  | {
      kind: "conflict";
      reason: "other-project" | "shot-deleted" | "source-changed";
      message: string;
      videoPath: string;
      binding: PendingI2vBinding;
    };

/**
 * 核对外部 I2V 完成产物与当前工程/镜头/源素材版本的一致性：
 * 仅当工程 ID、镜头 ID 与提交时源关键帧完全匹配时自动绑定；
 * 否则保留产物并返回冲突原因，由用户核对或手动指定落位。
 */
export function resolveI2vCompletion(
  binding: PendingI2vBinding,
  videoPath: string,
  activeProjectId: string,
  shots: VideoShot[],
): I2vResolution {
  if (binding.projectId && binding.projectId !== activeProjectId) {
    return {
      kind: "conflict",
      reason: "other-project",
      message: `工程「${binding.projectTitle || binding.projectId}」第 ${binding.shotIndex} 镜的 I2V 动态片段已生成，已保留成品；切回原工程或手动应用到当前镜头`,
      videoPath,
      binding,
    };
  }
  const target = shots.find((s) => s.id === binding.shotId);
  if (!target) {
    return {
      kind: "conflict",
      reason: "shot-deleted",
      message: `原第 ${binding.shotIndex} 镜已被删除，生成的 I2V 动态片段已保留，可选择绑定到其他镜头或在片库查看`,
      videoPath,
      binding,
    };
  }
  if ((target.keyframePath ?? "").trim() !== binding.sourceKeyframePath.trim()) {
    return {
      kind: "conflict",
      reason: "source-changed",
      message: `第 ${target.index} 镜的原关键帧在生成期间已被替换，新生成的 I2V 动态片段已保留，请核对后再决定是否应用`,
      videoPath,
      binding,
    };
  }
  return { kind: "bind", shotId: target.id, videoPath };
}

export interface VideoExportReadiness {
  totalShots: number;
  readyShots: VideoShot[];
  missingShots: VideoShot[];
  dynamicCount: number;
  keyframeCount: number;
  totalDurationSec: number;
  hasMusic: boolean;
  canFullExport: boolean;
  canPartialExport: boolean;
}

/** 导出前检查分镜顺序、素材类型、缺失项、总时长与配乐状态。 */
export function inspectVideoExportReadiness(
  shots: VideoShot[],
  musicPath: string | null,
): VideoExportReadiness {
  const readyShots = shots.filter((s) => Boolean(s.videoPath || s.keyframePath));
  const missingShots = shots.filter((s) => !s.videoPath && !s.keyframePath);
  const dynamicCount = readyShots.filter((s) => Boolean(s.videoPath)).length;
  const keyframeCount = readyShots.length - dynamicCount;
  const totalDurationSec = readyShots.reduce(
    (sum, s) => sum + Math.max(1, Math.min(15, Number(s.duration) || 3)),
    0,
  );
  return {
    totalShots: shots.length,
    readyShots,
    missingShots,
    dynamicCount,
    keyframeCount,
    totalDurationSec,
    hasMusic: Boolean(musicPath && musicPath.trim()),
    canFullExport: shots.length > 0 && missingShots.length === 0,
    canPartialExport: readyShots.length > 0 && missingShots.length > 0,
  };
}
