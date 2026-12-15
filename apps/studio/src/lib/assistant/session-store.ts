/**
 * 会话快照落盘：`<dataDir>/assistant/session.json`。
 *
 * 失败不抛给用户界面（任务状态不该因为写不了文件就崩），但会返回 false 让调用方
 * 可以显示「无法保存任务状态」；读失败同样返回 null。
 */
import { getAppInfo, readText, writeText } from "../api";

import { parseSession, serializeSession, type SessionSnapshot } from "./session-format";

export async function sessionPath(): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\assistant\\session.json`;
}

export async function saveSessionSnapshot(snapshot: SessionSnapshot): Promise<boolean> {
  try {
    const path = await sessionPath();
    await writeText(path, serializeSession(snapshot));
    return true;
  } catch {
    return false;
  }
}

export async function loadSessionSnapshot(): Promise<SessionSnapshot | null> {
  try {
    const path = await sessionPath();
    return parseSession(await readText(path));
  } catch {
    return null;
  }
}
