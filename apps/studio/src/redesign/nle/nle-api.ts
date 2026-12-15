/**
 * 云章「多轨 NLE 智能剪辑台」前后端接口与 AI 导演编排引擎。
 */
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { chatComplete } from "../../lib/api-chat";
import { isTauriEnv, saiosRpc } from "../../saios/saios-api";
import { probeAutoCutMedia } from "../autocut/autocut-api";
import type { VideoProjectRecord } from "../../core/works/work-adapters";
import {
  hydrateNleProjectFromVideoRecord,
  makeNleId,
  serializeNleProjectToVideoRecord,
} from "./nle-engine";
import type {
  NleAudioGenPreset,
  NleMediaAsset,
  NleProjectState,
  NleRatio,
  NleRenderResult,
  NleSubtitlePreset,
  NleTransitionKind,
  NleVideoClip,
  NleVoiceWord,
} from "./nle-types";

export interface NleClipThumbsResponse {
  sourcePath: string;
  durationSec: number;
  width?: number | null;
  height?: number | null;
  hasAudio: boolean;
  thumbs: string[];
}

export interface NleNarrateCueItem {
  start: number;
  end: number;
  text: string;
  words?: NleVoiceWord[];
}

export interface NleNarrateResponse {
  audioPath: string;
  durationSec: number;
  cues: NleNarrateCueItem[];
  estimatedTiming: boolean;
  engine: string;
}

export interface NleHighlightCandidate {
  sourcePath: string;
  inSec: number;
  outSec: number;
  label: string;
  score: number;
  summary: string;
}

export interface NleVisionScanResponse {
  source: "vision" | "fallback" | string;
  model?: string | null;
  highlights: NleHighlightCandidate[];
  note?: string | null;
}

export type NleShotScale = "WS" | "MS" | "CU" | "ECU";
export type NleMotionDirection = "left" | "right" | "push" | "pull" | "static";

export interface NleFocalPoint {
  x: number;
  y: number;
}

export interface NleShotSegment {
  sourcePath: string;
  inSec: number;
  outSec: number;
  durationSec: number;
  score: number;
  energy: "calm" | "medium" | "intense" | string;
  /** 可选叙事/季节阶段标签，防止“盛夏”高分镜抢占“初雪”开篇槽位 */
  phase?: "opening" | "rising" | "climax" | "ending";
  /** 视觉识镜属性（电影语法 V2：景别 / 焦点坐标 / 运动方向 / 平均亮度） */
  shotScale?: NleShotScale | string | null;
  focalPoint?: NleFocalPoint | null;
  motionDirection?: NleMotionDirection | string | null;
  avgLuma?: number | null;
  label: string;
  summary: string;
  thumbPath?: string | null;
}

export interface NleSmartCutScanResponse {
  source: "vision+jev" | "vision" | "jev+scene_detect" | "scene_detect" | string;
  model?: string | null;
  jevUsed: boolean;
  shots: NleShotSegment[];
  note?: string | null;
}

export async function allowNleMediaFiles(paths: string[]): Promise<number> {
  const unique = Array.from(new Set(paths.map((p) => p.trim()).filter(Boolean)));
  if (unique.length === 0 || !isTauriEnv()) return 0;
  return saiosRpc<number>("nle_allow_media_paths", { paths: unique }).catch(() => 0);
}

export interface NleBgmPresetResult {
  sourcePath: string;
  durationSec: number;
  label: string;
  waveformPeaks: number[];
}

export async function extractNleAudioPeaks(
  sourcePath: string,
  samples = 96,
): Promise<number[]> {
  if (!isTauriEnv()) return [];
  return saiosRpc<number[]>("nle_extract_audio_peaks", {
    sourcePath,
    samples,
  }).catch(() => []);
}

export async function generateNleBgmPreset(
  preset: NleAudioGenPreset,
  durationSec = 24,
): Promise<NleBgmPresetResult> {
  return saiosRpc<NleBgmPresetResult>("nle_generate_bgm_preset", {
    preset,
    durationSec,
  });
}

export interface NleMusicLibraryTrack {
  id: string;
  title: string;
  creator: string;
  durationSec?: number | null;
  license: string;
  source: string;
  streamUrl: string;
  detailUrl: string;
  filetype: string;
  tags: string[];
}

export interface NleMusicSearchResponse {
  tracks: NleMusicLibraryTrack[];
  effectiveQuery: string;
  warnings: string[];
}

export interface NleDownloadedMusicResult {
  sourcePath: string;
  label: string;
  durationSec: number;
  waveformPeaks: number[];
}

export interface NleVideoServiceStatus {
  configured: boolean;
  providerLabel: string;
  protocol: string;
  model: string;
  mockMode: boolean;
  reason?: string;
}

export interface NleGenerateI2vRequest {
  prompt: string;
  firstFramePath?: string;
  lastFramePath?: string;
  ratio?: NleRatio;
  durationSec?: number;
  projectId?: string;
  shotId?: string;
  timeoutSec?: number;
}

export interface NleGenerateI2vResult {
  videoPath: string;
  providerLabel: string;
  model: string;
  protocol: string;
  durationSec: number;
  width?: number | null;
  height?: number | null;
  jobId?: string;
  reusedCheckpoint?: boolean;
}

export interface NleVideoJobRecord {
  jobId: string;
  paramsHash: string;
  projectId?: string | null;
  shotId?: string | null;
  providerLabel: string;
  protocol: string;
  model: string;
  upstreamJobId: string;
  status: string;
  videoPath?: string | null;
  error?: string | null;
  retries: number;
  createdAt: number;
  updatedAt: number;
}

export async function probeNleVideoService(): Promise<NleVideoServiceStatus> {
  return saiosRpc<NleVideoServiceStatus>("nle_probe_video_service");
}

export async function generateNleI2vClip(
  request: NleGenerateI2vRequest,
): Promise<NleGenerateI2vResult> {
  return saiosRpc<NleGenerateI2vResult>("nle_generate_i2v_clip", { request });
}

export async function listNleVideoJobs(): Promise<NleVideoJobRecord[]> {
  return saiosRpc<NleVideoJobRecord[]>("nle_list_video_jobs");
}

export interface NleAnimeClipItem {
  id: string;
  title: string;
  videoUrl: string;
  previewUrl: string;
  width: number;
  height: number;
  fileSize: number;
  fileExt: string;
  tags: string[];
  detailUrl: string;
  qualityTier: string;
}

export interface NleAnimeClipSearchResponse {
  clips: NleAnimeClipItem[];
  effectiveTags: string;
  filteredLowResCount: number;
}

export async function searchNleAnimeClips(
  query: string,
  minHeight = 720,
  page = 1,
): Promise<NleAnimeClipSearchResponse> {
  return saiosRpc<NleAnimeClipSearchResponse>("nle_search_anime_clips", {
    query,
    minHeight,
    page,
  });
}

export async function searchNleMusicLibrary(
  query: string,
  source: "all" | "openverse" | "archive" = "all",
  page = 1,
): Promise<NleMusicSearchResponse> {
  return saiosRpc<NleMusicSearchResponse>("nle_search_music_library", {
    query,
    source,
    page,
  });
}

export async function downloadNleMusicTrack(
  url: string,
  title?: string,
): Promise<NleDownloadedMusicResult> {
  return saiosRpc<NleDownloadedMusicResult>("nle_download_music_track", {
    url,
    title: title ?? null,
  });
}

export async function extractNleClipThumbs(
  sourcePath: string,
  count = 6,
): Promise<NleClipThumbsResponse> {
  return saiosRpc<NleClipThumbsResponse>("nle_extract_clip_thumbs", {
    sourcePath,
    count,
  });
}

export async function narrateNleTts(
  text: string,
  voice?: string,
): Promise<NleNarrateResponse> {
  return saiosRpc<NleNarrateResponse>("nle_narrate_tts", {
    text,
    voice: voice ?? null,
  });
}

export async function scanNleVisionHighlights(
  sourcePaths: string[],
  goal: string,
): Promise<NleVisionScanResponse> {
  return saiosRpc<NleVisionScanResponse>("nle_vision_highlight_scan", {
    request: { sourcePaths, goal },
  });
}

export async function scanNleSmartCutShots(
  sourcePaths: string[],
  goal = "",
  useVlm = true,
): Promise<NleSmartCutScanResponse> {
  return saiosRpc<NleSmartCutScanResponse>("nle_smart_cut_scan", {
    request: { sourcePaths, goal, useVlm },
  });
}

export interface NleReviewFinding {
  severity: "blocker" | "warn" | "info";
  title: string;
  detail: string;
  timeSec?: number;
  fixPrompt?: string;
}

export interface NleReviewVideoResponse {
  source: "vision" | "unavailable";
  model?: string | null;
  inspectedFrames: string[];
  timestampsSec: number[];
  findings: NleReviewFinding[];
  summary?: string | null;
  note?: string | null;
}

export async function reviewNleRenderedVideo(request: {
  outputPath: string;
  goal?: string;
  clipSummaries?: string[];
  maxFrames?: number;
}): Promise<NleReviewVideoResponse> {
  return saiosRpc<NleReviewVideoResponse>("nle_review_rendered_video", {
    request: {
      outputPath: request.outputPath,
      goal: request.goal ?? "",
      clipSummaries: request.clipSummaries ?? [],
      maxFrames: request.maxFrames ?? 4,
    },
  });
}

export async function renderNleProject(
  state: NleProjectState,
  renderId?: string,
  options?: { allowDraft?: boolean; protectedVoiceoverEndSec?: number },
): Promise<NleRenderResult> {
  const voEndMax = state.voiceoverTrack.reduce(
    (mx, v) => Math.max(mx, Math.max(0, v.timelineStart) + Math.max(0, v.sourceEnd - v.sourceStart)),
    0,
  );
  const protectedVoEnd =
    options?.protectedVoiceoverEndSec ??
    (voEndMax > 0 ? voEndMax : undefined);
  const exemptStaticRanges: Array<{ startSec: number; endSec: number }> = [];
  let cursor = 0;
  for (let i = 0; i < state.videoTrack.length; i++) {
    const clip = state.videoTrack[i]!;
    const speed = clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, clip.speed || 1));
    const span = Math.max(0.1, (clip.sourceEnd - clip.sourceStart) / speed);
    const isIntentionalStillCard =
      clip.mediaType === "image" &&
      (clip.realization === "still_image" ||
        !clip.motionPreset ||
        clip.motionPreset === "none" ||
        state.timelinePolicy?.creationMode === "editorial_narration");
    if (isIntentionalStillCard) {
      exemptStaticRanges.push({ startSec: cursor, endSec: cursor + span });
    }
    const overlap =
      i + 1 < state.videoTrack.length && clip.transitionAfter !== "none"
        ? Math.min(Math.max(0.15, clip.transitionDuration || 0.35), span * 0.45)
        : 0;
    cursor = Math.max(0, cursor + span - overlap);
  }
  return saiosRpc<NleRenderResult>("nle_render", {
    request: {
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
      ...(protectedVoEnd !== undefined ? { protectedVoiceoverEndSec: protectedVoEnd } : {}),
      ...(options?.allowDraft ? { allowDraft: true } : {}),
      ...(exemptStaticRanges.length > 0 ? { exemptStaticRanges } : {}),
      ...(state.timelinePolicy?.silenceDropRanges?.length
        ? {
            silenceDropRanges: state.timelinePolicy.silenceDropRanges.map((r) => ({
              startSec: r.startSec,
              endSec: r.endSec,
            })),
          }
        : {}),
    },
    renderId: renderId ?? null,
  });
}

function classifyMediaKind(path: string): "video" | "image" | "audio" {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "webp", "bmp"].includes(ext)) return "image";
  if (["mp3", "wav", "m4a", "aac", "ogg", "flac"].includes(ext)) return "audio";
  return "video";
}

export async function pickNleMediaFiles(
  kind: "all" | "video" | "image" | "audio" = "all",
): Promise<string[]> {
  if (!isTauriEnv()) return [];
  const filters =
    kind === "video"
      ? [{ name: "视频文件", extensions: ["mp4", "mov", "mkv", "webm", "avi", "m4v"] }]
      : kind === "image"
        ? [{ name: "图片素材", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }]
        : kind === "audio"
          ? [{ name: "音频 / 配乐", extensions: ["mp3", "wav", "m4a", "aac", "ogg"] }]
          : [
              {
                name: "音视频与图片素材",
                extensions: [
                  "mp4",
                  "mov",
                  "mkv",
                  "webm",
                  "m4v",
                  "png",
                  "jpg",
                  "jpeg",
                  "webp",
                  "mp3",
                  "wav",
                  "m4a",
                  "aac",
                ],
              },
            ];
  const picked = await openDialog({ multiple: true, filters });
  if (!picked) return [];
  return Array.isArray(picked) ? picked : [picked];
}

export async function importNleMediaFile(path: string): Promise<NleMediaAsset> {
  const cleanPath = path.trim();
  const kind = classifyMediaKind(cleanPath);
  const name = cleanPath.split(/[\\/]/).pop() || cleanPath;

  if (kind === "image") {
    await allowNleMediaFiles([cleanPath]);
    return {
      id: makeNleId("asset"),
      name,
      sourcePath: cleanPath,
      mediaType: "image",
      durationSec: 4.0,
      hasAudio: false,
      thumbs: [cleanPath],
      addedAt: Date.now(),
    };
  }

  if (kind === "audio") {
    const [, probe, waveformPeaks] = await Promise.all([
      allowNleMediaFiles([cleanPath]),
      probeAutoCutMedia(cleanPath).catch(() => null),
      extractNleAudioPeaks(cleanPath, 96),
    ]);
    return {
      id: makeNleId("asset"),
      name,
      sourcePath: cleanPath,
      mediaType: "audio",
      durationSec: probe?.durationSec ?? 15.0,
      hasAudio: true,
      thumbs: [],
      waveformPeaks: waveformPeaks.length > 0 ? waveformPeaks : undefined,
      probe,
      addedAt: Date.now(),
    };
  }

  const [thumbRes, probeRes] = await Promise.all([
    extractNleClipThumbs(cleanPath, 6).catch(() => null),
    probeAutoCutMedia(cleanPath).catch(() => null),
  ]);

  return {
    id: makeNleId("asset"),
    name,
    sourcePath: thumbRes?.sourcePath || probeRes?.path || cleanPath,
    mediaType: "video",
    durationSec: thumbRes?.durationSec || probeRes?.durationSec || 5.0,
    width: thumbRes?.width ?? probeRes?.width,
    height: thumbRes?.height ?? probeRes?.height,
    hasAudio: thumbRes?.hasAudio ?? probeRes?.hasAudio ?? true,
    thumbs: thumbRes?.thumbs ?? [],
    probe: probeRes,
    addedAt: Date.now(),
  };
}

function collectProjectMediaPaths(p: NleProjectState): string[] {
  const paths: string[] = [];
  p.assets.forEach((a) => {
    paths.push(a.sourcePath, ...a.thumbs);
  });
  p.videoTrack.forEach((v) => {
    paths.push(v.sourcePath, ...v.thumbs);
  });
  p.voiceoverTrack.forEach((a) => paths.push(a.sourcePath));
  p.bgmTrack.forEach((a) => paths.push(a.sourcePath));
  (p.overlayTrack ?? []).forEach((o) => paths.push(o.sourcePath));
  return paths;
}

export async function listNleProjects(): Promise<NleProjectState[]> {
  const res = await saiosRpc<{ projects?: VideoProjectRecord[] }>("saios_video_project_list", {});
  const list = Array.isArray(res?.projects) ? res.projects : [];
  const projects = list
    .filter((p) => p.kind === "autocut")
    .map((p) => hydrateNleProjectFromVideoRecord(p));
  if (projects.length > 0) {
    void allowNleMediaFiles(projects.flatMap(collectProjectMediaPaths));
  }
  return projects;
}

export async function loadNleProjectById(projectId: string): Promise<NleProjectState | null> {
  const res = await saiosRpc<{ projects?: VideoProjectRecord[] }>("saios_video_project_list", {});
  const list = Array.isArray(res?.projects) ? res.projects : [];
  const hit = list.find((p) => p.id === projectId && p.kind === "autocut");
  if (!hit) return null;
  const project = hydrateNleProjectFromVideoRecord(hit);
  await allowNleMediaFiles(collectProjectMediaPaths(project));
  return project;
}

export interface SaveVideoProjectResponse {
  savedId?: string;
  savedRevision?: number;
  project?: VideoProjectRecord;
  projects?: VideoProjectRecord[];
}

export async function saveNleProject(
  state: NleProjectState,
): Promise<{
  savedId: string;
  savedRevision: number;
  savedState: NleProjectState;
  projects: NleProjectState[];
}> {
  const record = serializeNleProjectToVideoRecord(state);
  const res = await saiosRpc<SaveVideoProjectResponse>("saios_video_project_save", {
    project: record,
  });
  const list = Array.isArray(res?.projects) ? res.projects : [];
  const resolvedId = res?.savedId?.trim() || res?.project?.id?.trim() || state.projectId?.trim() || "";
  if (!resolvedId) {
    throw new Error("保存失败：后端未返回工程 ID，已保留本地草稿以防串写");
  }
  const matched =
    (res?.project && res.project.id === resolvedId ? res.project : undefined) ??
    list.find((p) => p.id === resolvedId);
  if (!matched) {
    throw new Error(`保存回读失败：未在工程列表中找到 ID=${resolvedId}，已保留本地草稿`);
  }
  const hydrated = hydrateNleProjectFromVideoRecord(matched);
  const savedRevision = res?.savedRevision ?? matched.revision ?? hydrated.savedRevision ?? 1;
  const savedState: NleProjectState = {
    ...hydrated,
    projectId: resolvedId,
    savedRevision,
  };
  const projects = list
    .filter((p) => p.kind === "autocut")
    .map((p) => hydrateNleProjectFromVideoRecord(p));
  return { savedId: resolvedId, savedRevision, savedState, projects };
}

export interface AiDirectorPlanPreview {
  goal: string;
  summary: string;
  targetRatio: NleRatio;
  targetPreset: NleSubtitlePreset;
  clips: NleVideoClip[];
  narrationScript: string;
  visionSource: string;
  visionNote?: string | null;
  usedFallback: boolean;
}

export function buildFallbackAiDirectorPlan(
  goal: string,
  state: NleProjectState,
  visionRes: NleVisionScanResponse,
): AiDirectorPlanPreview {
  const cleanGoal = goal.trim();
  const targetRatio: NleRatio = /9\s*[:：]\s*16|竖屏|抖音|小红书/.test(cleanGoal)
    ? "9:16"
    : /1\s*[:：]\s*1|方屏/.test(cleanGoal)
      ? "1:1"
      : /16\s*[:：]\s*9|横屏/.test(cleanGoal)
        ? "16:9"
        : state.ratio;
  const targetPreset: NleSubtitlePreset = /小红书/.test(cleanGoal)
    ? "xhs"
    : /电影|胶片/.test(cleanGoal)
      ? "cinema"
      : /经典/.test(cleanGoal)
        ? "classic"
        : "douyin";

  const visualAssets = state.assets.filter((a) => a.mediaType !== "audio");
  const assetMap = new Map(visualAssets.map((a) => [a.sourcePath, a]));
  const clips: NleVideoClip[] = [];

  if (visionRes.highlights.length > 0) {
    visionRes.highlights.forEach((h, idx) => {
      const asset = assetMap.get(h.sourcePath);
      const maxDur = asset?.durationSec ?? Math.max(h.outSec, 4);
      const start = Math.max(0, Math.min(h.inSec, maxDur - 0.5));
      const end = Math.min(maxDur, Math.max(start + 0.8, h.outSec));
      clips.push({
        id: makeNleId("vclip"),
        assetId: asset?.id ?? makeNleId("asset"),
        sourcePath: h.sourcePath,
        mediaType: asset?.mediaType === "image" ? "image" : "video",
        label: h.label || asset?.name || `镜头 ${idx + 1}`,
        sourceStart: Math.round(start * 100) / 100,
        sourceEnd: Math.round(end * 100) / 100,
        sourceDuration: maxDur,
        speed: 1,
        volume: 1,
        fit: "cover",
        transitionAfter: idx < visionRes.highlights.length - 1 ? "dissolve" : "none",
        transitionDuration: 0.45,
        hasAudio: asset?.hasAudio ?? true,
        thumbs: asset?.thumbs ?? [],
      });
    });
  } else {
    visualAssets.forEach((a, idx) => {
      const span = a.mediaType === "image" ? 3.2 : Math.min(a.durationSec, 4.0);
      clips.push({
        id: makeNleId("vclip"),
        assetId: a.id,
        sourcePath: a.sourcePath,
        mediaType: a.mediaType === "image" ? "image" : "video",
        label: a.name.replace(/\.[^.]+$/, ""),
        sourceStart: 0,
        sourceEnd: Math.round(span * 100) / 100,
        sourceDuration: a.durationSec,
        speed: 1,
        volume: 1,
        fit: "cover",
        transitionAfter: idx < visualAssets.length - 1 ? "fade" : "none",
        transitionDuration: 0.4,
        hasAudio: a.hasAudio,
        thumbs: a.thumbs,
      });
    });
  }

  return {
    goal: cleanGoal,
    summary: `按素材高光挑出 ${clips.length} 段镜头并衔接转场，输出 ${targetRatio}`,
    targetRatio,
    targetPreset,
    clips,
    narrationScript: "",
    visionSource: visionRes.source,
    visionNote: visionRes.note,
    usedFallback: true,
  };
}

export async function planAiDirectorAssembly(
  goal: string,
  state: NleProjectState,
  customLlm?: (prompt: string, system: string) => Promise<string | null>,
): Promise<AiDirectorPlanPreview> {
  const visualAssets = state.assets.filter((a) => a.mediaType !== "audio");
  const sourcePaths = visualAssets.map((a) => a.sourcePath);
  const visionRes: NleVisionScanResponse =
    sourcePaths.length > 0
      ? await scanNleVisionHighlights(sourcePaths, goal).catch(() => ({
          source: "fallback",
          highlights: [],
          note: "视觉分析不可用，使用本地片段采样",
        }))
      : { source: "fallback", highlights: [] };

  const fallback = buildFallbackAiDirectorPlan(goal, state, visionRes);

  const systemPrompt = [
    "你是云章多轨视频剪辑 AI 导演。",
    "根据素材清单与视觉挑镜候选，输出一段紧凑的成片编排 JSON（不要 Markdown 代码块）：",
    '{"summary":"一句话说明","ratio":"9:16|16:9|1:1|source","subtitlePreset":"douyin|xhs|cinema|classic","narrationScript":"可选口播短文案（若用户没要求配音可为空串）","clips":[{"sourcePath":"原路径","inSec":0,"outSec":3.2,"label":"镜头名","transitionAfter":"none|fade|dissolve|slide|zoom","speed":1}]}',
  ].join("\n");

  const assetLines = visualAssets
    .map((a) => `- ${a.sourcePath} (${a.mediaType}, ${a.durationSec.toFixed(1)}s)`)
    .join("\n");
  const highlightLines = visionRes.highlights
    .map((h) => `- ${h.sourcePath} [${h.inSec}-${h.outSec}s] (${h.label}, score=${h.score}): ${h.summary}`)
    .join("\n");
  const userPrompt = `剪辑目标：${goal}\n当前素材：\n${assetLines}\n视觉挑镜参考：\n${highlightLines || "无"}`;

  try {
    const raw = customLlm
      ? await customLlm(userPrompt, systemPrompt)
      : (await chatComplete(userPrompt, systemPrompt, { tier: "balanced", temperature: 0.2 }))?.text ?? null;
    if (!raw) return fallback;
    const sIdx = raw.indexOf("{");
    const eIdx = raw.lastIndexOf("}");
    if (sIdx < 0 || eIdx <= sIdx) return fallback;
    const parsed = JSON.parse(raw.slice(sIdx, eIdx + 1)) as {
      summary?: string;
      ratio?: NleRatio;
      subtitlePreset?: NleSubtitlePreset;
      narrationScript?: string;
      clips?: Array<{
        sourcePath?: string;
        inSec?: number;
        outSec?: number;
        label?: string;
        transitionAfter?: NleTransitionKind;
        speed?: number;
      }>;
    };
    if (!Array.isArray(parsed.clips) || parsed.clips.length === 0) return fallback;

    const assetMap = new Map(visualAssets.map((a) => [a.sourcePath, a]));
    const builtClips: NleVideoClip[] = [];
    for (const c of parsed.clips) {
      const matched = c.sourcePath ? assetMap.get(c.sourcePath) : undefined;
      if (!matched) continue;
      const maxDur = matched.durationSec || 5;
      const inSec = Math.max(0, Math.min(Number(c.inSec ?? 0), maxDur - 0.3));
      const outSec = Math.min(maxDur, Math.max(inSec + 0.4, Number(c.outSec ?? maxDur)));
      builtClips.push({
        id: makeNleId("vclip"),
        assetId: matched.id,
        sourcePath: matched.sourcePath,
        mediaType: matched.mediaType === "image" ? "image" : "video",
        label: c.label?.trim() || matched.name,
        sourceStart: Math.round(inSec * 100) / 100,
        sourceEnd: Math.round(outSec * 100) / 100,
        sourceDuration: maxDur,
        speed: Math.min(2, Math.max(0.5, Number(c.speed ?? 1))),
        volume: 1,
        fit: "cover",
        transitionAfter: c.transitionAfter || "dissolve",
        transitionDuration: 0.45,
        hasAudio: matched.hasAudio,
        thumbs: matched.thumbs,
      });
    }
    if (builtClips.length === 0) return fallback;
    builtClips[builtClips.length - 1].transitionAfter = "none";

    return {
      goal,
      summary: parsed.summary?.trim() || fallback.summary,
      targetRatio: parsed.ratio || fallback.targetRatio,
      targetPreset: parsed.subtitlePreset || fallback.targetPreset,
      clips: builtClips,
      narrationScript: typeof parsed.narrationScript === "string" ? parsed.narrationScript.trim() : "",
      visionSource: visionRes.source,
      visionNote: visionRes.note,
      usedFallback: false,
    };
  } catch {
    return fallback;
  }
}
