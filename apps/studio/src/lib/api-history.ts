/** 历史记录（SQLite）：分页、搜索、总数、删除。 */
import { invoke, inTauri, type HistoryView } from "./api-base";

/** 按时间倒序取一页历史：`limit` 条，跳过前 `offset` 条（分页 / 「加载更多」）。 */
export async function listHistory(limit = 60, offset = 0): Promise<HistoryView[] | null> {
  if (!inTauri) return null;
  return invoke<HistoryView[]>("list_history", { limit, offset });
}

/** 在 SQLite 里按提示词搜索（分页）：不受前端已加载条数限制。 */
export async function searchHistory(
  query: string,
  limit = 60,
  offset = 0,
): Promise<HistoryView[] | null> {
  if (!inTauri) return null;
  return invoke<HistoryView[]>("search_history", { query, limit, offset });
}

export async function historyCount(): Promise<number | null> {
  if (!inTauri) return null;
  return invoke<number>("history_count");
}

export async function deleteHistory(id: string): Promise<void> {
  if (!inTauri) return;
  await invoke("delete_history", { id });
}
