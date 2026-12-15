/**
 * 审计的纯格式层（不 import Tauri）：node 侧可直接断言序列化/解析往返。
 * 真正的读盘/写盘在 audit.ts（那里才碰 getAppInfo/readText/writeText）。
 */
import type { AuditEntry } from "./session";

/**
 * 审计落盘前遮挡个人目录：`C:\Users\<名字>\...` → `%USERPROFILE%\...`。
 * 保留「在哪个盘/哪个子目录」这种可核对信息，但默认不把用户名写进账本。
 */
export function maskUserPaths(text: string): string {
  return text.replace(/[A-Za-z]:\\Users\\[^\\/:*?"<>|\r\n]+\\/gi, "%USERPROFILE%\\");
}

/** 账本上限：超过就丢最旧的（追加式，不回头改历史行）。 */
export const AUDIT_LIMIT = 500;

/** 把新条目并进旧账本，只保留最近 `limit` 条（纯函数，便于断言）。 */
export function mergeAudit(
  existing: readonly AuditEntry[],
  fresh: readonly AuditEntry[],
  limit: number = AUDIT_LIMIT,
): AuditEntry[] {
  return [...existing, ...fresh].slice(-Math.max(1, limit));
}

/** 一行一个 JSON 对象；末尾带换行（追加友好）。 */
export function serializeAudit(entries: AuditEntry[]): string {
  return (
    entries
      .map((entry) => JSON.stringify({ ...entry, text: maskUserPaths(entry.text) }))
      .join("\n") + (entries.length > 0 ? "\n" : "")
  );
}

/** 坏行跳过（审计被手工改坏时不让整个面板崩掉）；只接受形状完整的条目。 */
export function parseAudit(text: string | null): AuditEntry[] {
  if (!text) return [];
  const out: AuditEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const value = JSON.parse(trimmed) as Partial<AuditEntry>;
      if (
        typeof value.ts === "number" &&
        typeof value.kind === "string" &&
        typeof value.text === "string"
      ) {
        out.push({
          ts: value.ts,
          kind: value.kind as AuditEntry["kind"],
          text: value.text,
          // 关联身份必须原样保留：否则「读旧→追加→整体写回」会把旧条目的 session/task 抹掉。
          sessionId: typeof value.sessionId === "string" ? value.sessionId : undefined,
          taskId: typeof value.taskId === "string" ? value.taskId : undefined,
          stepId: typeof value.stepId === "string" ? value.stepId : undefined,
          risk: value.risk,
        });
      }
    } catch {
      // 坏行跳过。
    }
  }
  return out;
}

/** 审计检索最小视图：空串=全量；否则按 taskId/sessionId/kind/text 子串匹配（大小写不敏感）。 */
export function auditMatches(
  entry: Pick<AuditEntry, "kind" | "text"> & Partial<Pick<AuditEntry, "taskId" | "sessionId">>,
  filter: string,
): boolean {
  const key = filter.trim().toLowerCase();
  if (!key) return true;
  return (
    (entry.taskId ?? "").toLowerCase().includes(key) ||
    (entry.sessionId ?? "").toLowerCase().includes(key) ||
    entry.kind.toLowerCase().includes(key) ||
    entry.text.toLowerCase().includes(key)
  );
}
