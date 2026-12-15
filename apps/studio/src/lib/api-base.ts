/**
 * Tauri 命令桥的公共部分：运行时判定、共用类型、harness 基址。
 *
 * 浏览器里跑（`pnpm dev` 直接开网页）时没有 Tauri 运行时，
 * 各域模块统一用 `inTauri` 判断后回落到 mock —— 设计稿仍能在浏览器里看。
 */
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";

import type { ModelKind } from "./model-kinds";

export type { ModelKind };
export { invoke, convertFileSrc, openDialog, saveDialog };

/** 是否跑在 Tauri 桌面壳里。 */
export const inTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as unknown as Record<string, unknown>);

export interface HistoryView {
  id: string;
  operation: string;
  prompt: string;
  assetPath: string;
  width: number | null;
  height: number | null;
  createdAt: string;
}

export interface JobView {
  id: string;
  prompt: string;
  status: string;
  message: string | null;
  resultPath: string | null;
  /** 创建时间（本地时间，秒精度）。桌面端必有；可选是为兼容浏览器 mock。 */
  createdAt?: string;
  /** 画面比例："1:1" / "2:3" / "3:2"。 */
  ratio?: string;
  /** 长边像素。 */
  longEdge?: number;
  /** 本次下单请求的张数（整批）；批内每个任务记录同一个值。 */
  count?: number;
  /** 源图引用（图生图的参考图路径；文生图为 null）。 */
  sourceImage?: string | null;
}

export interface AppInfo {
  version: string;
  dataDir: string;
  provider: string;
  providerConnected: boolean;
  /** 历史库降级说明（后端降级为内存库时非空）；正常为 null。 */
  historyWarning?: string | null;
}

/**
 * harness 地址 —— **只给浏览器预览用**（`harness-rs serve` CLI 兼容模式）。
 * 桌面版引擎已进程内化：所有调用走 Tauri commands，不再有本地 HTTP 服务。
 */
export let HARNESS_BASE = "http://127.0.0.1:8795";

/** 预览模式改端口时用（如 HARNESS_PORT 起了别的端口）。 */
export function setHarnessBase(url: string) {
  const trimmed = (url || "").trim().replace(/\/+$/, "");
  if (/^https?:\/\//.test(trimmed)) HARNESS_BASE = trimmed;
}
