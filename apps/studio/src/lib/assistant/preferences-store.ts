/**
 * 偏好落盘：`<dataDir>/assistant/preferences.json`。
 * 读失败/坏数据一律当「没有偏好」（不阻塞使用）；写失败返回 false 由 UI 提示。
 */
import { getAppInfo, readText, writeText } from "../api";

import {
  parsePreferences,
  serializePreferences,
  type AssistantPreferences,
} from "./preferences";

export async function preferencesPath(): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\assistant\\preferences.json`;
}

export async function loadPreferences(): Promise<AssistantPreferences | null> {
  try {
    return parsePreferences(await readText(await preferencesPath()));
  } catch {
    return null;
  }
}

export async function savePreferences(preferences: AssistantPreferences): Promise<boolean> {
  try {
    await writeText(await preferencesPath(), serializePreferences(preferences));
    return true;
  } catch {
    return false;
  }
}
