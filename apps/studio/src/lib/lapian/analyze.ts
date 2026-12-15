/**
 * 真实数据接入：把一条本地视频交给 Rust 侧的 ffmpeg 自动切镜 + 取帧。
 *
 * 产出与演示数据同构（`LapianData`），所以四个视图、统计、导出全部照常工作；
 * 区别是需要看图复核的字段是空的（显示「待看图复核」），而不是编出来的文案。
 */
import { inTauri, invoke } from "../api-base";
import type { LapianData } from "./types";

/** 场景变化检测阈值：不传就自适应（0.30 → 0.18 → 0.10，直到切出 ≥2 镜）。 */
export async function analyzeVideo(video: string, threshold?: number): Promise<LapianData> {
  if (!inTauri) {
    throw new Error("分析视频需要桌面版：要跑本机 ffmpeg 并把帧图写进数据目录");
  }
  return invoke<LapianData>("analyze_lapian_video", { video, threshold: threshold ?? null });
}
