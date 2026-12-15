/**
 * 助理审计（M1）：「读旧 → 追加 → 整体写回」到 `<dataDir>/assistant/audit.jsonl`。
 *
 * 文件小（保留最近 500 行）且调用方防抖；写失败如实抛出，由 UI 提示「审计没写进去」。
 * 纯序列化/解析在 audit-format.ts（node 侧可断言，不拉 Tauri 依赖）。
 */
import { getAppInfo, readText, writeText } from "../api";

import { AUDIT_LIMIT, mergeAudit, parseAudit, serializeAudit } from "./audit-format";
import type { AuditEntry } from "./session";

export { parseAudit, serializeAudit, mergeAudit, AUDIT_LIMIT };

export async function auditPath(): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\assistant\\audit.jsonl`;
}

/** 追加审计；返回落盘后的总行数。失败抛错，调用方必须如实上报。 */
export async function appendAudit(entries: AuditEntry[]): Promise<number> {
  if (entries.length === 0) return 0;
  const path = await auditPath();
  const existing = parseAudit(await readText(path));
  const merged = mergeAudit(existing, entries);
  await writeText(path, serializeAudit(merged));
  return merged.length;
}
