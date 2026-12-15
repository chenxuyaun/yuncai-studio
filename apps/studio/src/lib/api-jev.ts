/**
 * Jev 决策层配置（宿主侧）。
 *
 * 只回「是否已配置 / 来源 / 非机密设置」，**永远不回 key 明文**。
 * key 由用户填进设置页 → Tauri `save_jev` 写 Windows 凭据管理器 → 启动引擎时
 * 注入 `JEV_API_KEY` 环境变量，run 子进程继承。浏览器预览没有凭据管理器，返回 null。
 */
import { inTauri, invoke } from "./api-base";

export type JevOrigin = "env" | "credential" | "none";

export interface JevState {
  configured: boolean;
  origin: JevOrigin;
  enabled: boolean;
  baseUrl: string;
  model: string;
}

export async function jevState(): Promise<JevState | null> {
  if (!inTauri) return null;
  return invoke<JevState>("jev_state");
}

/** 保存配置。`key` 为空表示「不改已有 key」；传了就覆盖凭据管理器里的那条。 */
export async function saveJev(params: {
  key?: string;
  enabled: boolean;
  baseUrl: string;
  model: string;
}): Promise<JevState | null> {
  if (!inTauri) return null;
  return invoke<JevState>("save_jev", {
    key: params.key?.trim() ? params.key : null,
    enabled: params.enabled,
    baseUrl: params.baseUrl,
    model: params.model,
  });
}

export async function clearJev(): Promise<JevState | null> {
  if (!inTauri) return null;
  return invoke<JevState>("clear_jev");
}
