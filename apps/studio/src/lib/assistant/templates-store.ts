/**
 * 流程模板落盘：`<dataDir>/assistant/templates.json`。
 * 读失败/坏数据一律当「没有模板」（不阻塞使用）；写失败返回 false 由 UI 提示。
 */
import { getAppInfo, readText, writeText } from "../api";

import {
  parseTemplates,
  serializeTemplates,
  type FlowTemplateStore,
} from "./templates";

export async function templatesPath(): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\assistant\\templates.json`;
}

export async function loadTemplates(): Promise<FlowTemplateStore | null> {
  try {
    return parseTemplates(await readText(await templatesPath()));
  } catch {
    return null;
  }
}

export async function saveTemplates(store: FlowTemplateStore): Promise<boolean> {
  try {
    await writeText(await templatesPath(), serializeTemplates(store));
    return true;
  } catch {
    return false;
  }
}
