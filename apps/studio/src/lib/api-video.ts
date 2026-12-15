/** 本地视频合成：调用 Rust `render_video`（ffmpeg 本地跑，不联网、不调用付费服务）。 */
import { inTauri, invoke, openDialog, saveDialog } from "./api-base";

export type VideoMotion = "none" | "in" | "out" | "left" | "right" | "punch" | "kenburns";
export type VideoTransition = "fade" | "none" | "slide" | "up" | "zoom" | "flash" | "wipe" | "dissolve";
export type VideoSubtitlePreset = "classic" | "douyin" | "xhs" | "cinema";

export interface VideoClipInput {
  path: string;
  duration: number;
  motion: VideoMotion;
  /** 烧进画面的字幕（可空；支持用【关键词】触发高亮） */
  caption?: string;
}

export interface VideoPlan {
  clips: VideoClipInput[];
  width: number;
  height: number;
  fps: number;
  transition: VideoTransition;
  /** xfade 转场（slide/up/zoom/flash/wipe/dissolve）的重叠时长（0.1–3.0 秒）；缺省 0.6，后端与总时长/字幕同源 */
  transitionDuration?: number | null;
  music?: string | null;
  /** 配乐音量（0–1.5，1 = 原声）；合成时结尾自动淡出 1.2 秒 */
  musicVolume?: number | null;
  /** cover = 铺满裁切；contain = 完整显示留黑边 */
  fit?: "cover" | "contain";
  /** 字幕网感预设：classic（默认 SRT）| douyin | xhs | cinema */
  subtitlePreset?: VideoSubtitlePreset | null;
  /** 前 3 秒钩子标题条（非空时自动启用 ASS 顶栏动效） */
  hookText?: string | null;
  /** 口播配音文件路径（可空）；与配乐同时存在时自动压低 BGM */
  voiceover?: string | null;
}

export interface VideoResult {
  path: string;
  width: number;
  height: number;
  duration: number;
}

export interface VideoEntry {
  path: string;
  name: string;
  size: number;
  modifiedMs: number;
}

/** 本地媒体桥的视频任务（异步）：提交后拿到 id，再轮询状态。 */
export interface BridgeVideoJob {
  id: string;
  status: string;
}

export interface BridgeVideoStatus {
  id: string;
  /** queued / in_progress / completed / failed */
  status: string;
  error?: string | null;
  /** 完成时后端已把成品下载到 videos/，这里是本地路径 */
  path?: string | null;
}

/**
 * 提交一个文生视频任务给**本地媒体桥**（pc-bridge）：
 * 提示词交给你自己那台机器上的 worker，不是按条计费的云端模型。
 * 桥只收 `prompt`（+ `clips`），所以这一版没有首帧图（不做图生视频）。
 */
export async function submitBridgeVideo(prompt: string, clips: number): Promise<BridgeVideoJob> {
  if (!inTauri) throw new Error("AI 生成需要桌面版（浏览器预览连不上本机媒体桥）");
  return invoke<BridgeVideoJob>("submit_bridge_video", { prompt, clips });
}

/** 查视频任务状态；返回 completed 时后端已经把成品下载到 `<dataDir>/videos/`。 */
export async function pollBridgeVideo(id: string): Promise<BridgeVideoStatus> {
  if (!inTauri) throw new Error("AI 生成需要桌面版");
  return invoke<BridgeVideoStatus>("poll_bridge_video", { id });
}

/** muse2api 的视频任务（异步）：queued / running / succeeded / failed。 */
export interface MuseVideoJob {
  id: string;
  status: string;
}

export interface MuseVideoStatus {
  id: string;
  status: string;
  error?: string | null;
  /** 完成时后端已把成片下载到 videos/，这里是本地路径 */
  path?: string | null;
  /** 上游进度 0–100；可能缺省（没有就显示阶段名，不编造百分比） */
  progress?: number | null;
}

/**
 * 提交一个视频任务给 muse2api（muse.ai 免费通道）：
 * 模型中心里 kind=video 的服务；带首帧图即图生视频。
 */
export async function submitMuseVideo(
  prompt: string,
  duration: number,
  landscape: boolean,
  firstImage?: string | null,
): Promise<MuseVideoJob> {
  if (!inTauri) throw new Error("AI 生成需要桌面版（浏览器预览连不上视频服务）");
  return invoke<MuseVideoJob>("submit_muse_video", {
    prompt,
    duration,
    landscape,
    firstImage: firstImage ?? null,
  });
}

/** 查 muse2api 视频任务；succeeded 时后端已把成片下载到 `<dataDir>/videos/`。 */
export async function pollMuseVideo(id: string): Promise<MuseVideoStatus> {
  if (!inTauri) throw new Error("AI 生成需要桌面版");
  return invoke<MuseVideoStatus>("poll_muse_video", { id });
}

/** 最近合成的视频（新的在前）；浏览器预览没有本地目录，返回空。 */
export async function listVideos(): Promise<VideoEntry[]> {
  if (!inTauri) return [];
  return invoke<VideoEntry[]>("list_videos");
}

export type VideoRatio = "16:9" | "9:16" | "1:1" | "4:3";
export type VideoQuality = "720p" | "1080p";

/** 比例 × 质量 → 偶数宽高（H.264 要求）。 */
export function resolutionFor(ratio: VideoRatio, quality: VideoQuality): { width: number; height: number } {
  const long = quality === "1080p" ? 1920 : 1280;
  const short = quality === "1080p" ? 1080 : 720;
  switch (ratio) {
    case "9:16":
      return { width: short, height: long };
    case "1:1":
      return { width: short, height: short };
    case "4:3":
      return { width: quality === "1080p" ? 1440 : 960, height: short };
    default:
      return { width: long, height: short };
  }
}

export async function renderVideo(plan: VideoPlan, renderId?: string): Promise<VideoResult> {
  if (!inTauri) {
    throw new Error("合成视频需要桌面版（浏览器预览没有 ffmpeg 与本地文件写权限）");
  }
  return invoke<VideoResult>("render_video", { plan, renderId: renderId ?? null });
}

/** 取消一次正在跑的合成（后端只置标志，真正的 kill 与清理在渲染循环里）。 */
export async function cancelRender(renderId: string): Promise<boolean> {
  if (!inTauri) return false;
  return invoke<boolean>("cancel_render", { renderId });
}

/** 读一次合成进度：[已渲染毫秒, 总毫秒]；拿不到返回 null（不要用它编百分比）。 */
export async function renderProgress(renderId: string): Promise<[number, number] | null> {
  if (!inTauri) return null;
  return invoke<[number, number] | null>("render_progress", { renderId });
}

/** 在文件管理器里定位成片（Windows 上打开所在文件夹并选中）。 */
export async function revealVideo(path: string): Promise<void> {
  if (!inTauri) throw new Error("打开所在文件夹需要桌面版");
  return invoke<void>("reveal_video", { path });
}

/** 删除成片（Rust 侧只允许删 videos 目录下的 mp4）。 */
export async function deleteVideo(path: string): Promise<void> {
  if (!inTauri) throw new Error("删除成片需要桌面版");
  return invoke<void>("delete_video", { path });
}

/** 多选本地图片。 */
export async function pickImages(): Promise<string[]> {
  if (!inTauri) return [];
  const picked = await openDialog({
    multiple: true,
    filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }],
  });
  if (!picked) return [];
  return Array.isArray(picked) ? picked : [picked];
}

/** 选一段本地配乐。 */
export async function pickMusic(): Promise<string | null> {
  if (!inTauri) return null;
  const picked = await openDialog({
    multiple: false,
    filters: [{ name: "音频", extensions: ["mp3", "wav", "m4a", "aac", "ogg"] }],
  });
  return typeof picked === "string" ? picked : null;
}

/** 合成结果的另存为路径。 */
export async function pickVideoSavePath(defaultName: string): Promise<string | null> {
  if (!inTauri) return null;
  const picked = await saveDialog({
    defaultPath: defaultName,
    filters: [{ name: "视频", extensions: ["mp4"] }],
  });
  return picked ?? null;
}

