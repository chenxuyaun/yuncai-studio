/**
 * 历史页的数据与操作（分页、搜索、多选批量删除/导出）。
 *
 * 页面只负责摆放，状态都收在这里：桌面壳里读真实 SQLite 历史，
 * 浏览器里退回 mock 只用于看设计。
 */
import { useEffect, useMemo, useState } from "react";

import { historyRecords, type HistoryRecord } from "../lib/mock";
import {
  deleteHistory,
  fileNameOf,
  historyCount,
  inTauri,
  listHistory,
  pickDirectory,
  pickSavePath,
  saveAs,
  searchHistory,
  type HistoryView,
} from "../lib/api";
import { toRecord, uniqueName } from "../lib/history-format.service";

/** 一页多少条（首屏 + 每次「加载更多」）。 */
export const PAGE_SIZE = 60;

export type HistoryFilter = "全部" | "生成" | "修改";
export type HistoryNotice = { tone: "ok" | "warn"; text: string } | null;

export function useHistory(query: string) {
  const [records, setRecords] = useState<HistoryRecord[]>(historyRecords);
  const [live, setLive] = useState(false);
  const [selectedId, setSelectedId] = useState(historyRecords[0].id);
  const [filter, setFilter] = useState<HistoryFilter>("全部");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<HistoryNotice>(null);
  // 分页：total 是库里的总条数，hasMore 只表示「这一页是否取满」。
  const [total, setTotal] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // 多选批量删除 / 导出
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());

  // 关键词变化（含首次挂载）就重新取第 0 页：
  // 有关键词 → 让 SQLite 去搜（不受「前端已加载多少条」限制）；没有 → 普通列表。
  // 250ms 防抖，避免每敲一个字都查一次库。
  useEffect(() => {
    if (!inTauri) return;
    const keyword = query.trim();
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const rows = keyword
          ? await searchHistory(keyword, PAGE_SIZE, 0)
          : await listHistory(PAGE_SIZE, 0);
        if (cancelled || !rows) return;
        const mapped = rows.map(toRecord);
        setRecords(mapped);
        setLive(true);
        setError(null);
        setHasMore(rows.length === PAGE_SIZE);
        setSelectedId((prev) =>
          mapped.some((item) => item.id === prev) ? prev : (mapped[0]?.id ?? ""),
        );
        if (!keyword) {
          const count = await historyCount().catch(() => null);
          if (!cancelled) setTotal(count ?? mapped.length);
        }
      } catch (cause) {
        if (!cancelled) setError(String(cause));
      }
    }, keyword ? 250 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  /** 重新从第 0 页读（刷新、删除后）；关键词仍然生效。 */
  async function reload() {
    if (!inTauri) return;
    const keyword = query.trim();
    try {
      const rows = keyword
        ? await searchHistory(keyword, PAGE_SIZE, 0)
        : await listHistory(PAGE_SIZE, 0);
      if (!rows) return;
      const mapped = rows.map(toRecord);
      setRecords(mapped);
      setHasMore(rows.length === PAGE_SIZE);
      setError(null);
      if (!keyword) {
        const count = await historyCount().catch(() => null);
        setTotal(count ?? mapped.length);
      }
    } catch (cause) {
      setError(String(cause));
    }
  }

  /** 追加下一页：offset = 当前已加载条数；搜索时继续在库里搜下一页。 */
  async function loadMore() {
    if (!inTauri || loadingMore || !hasMore) return;
    const keyword = query.trim();
    setLoadingMore(true);
    try {
      const rows = keyword
        ? await searchHistory(keyword, PAGE_SIZE, records.length)
        : await listHistory(PAGE_SIZE, records.length);
      if (!rows) return;
      setRecords((prev) => {
        // 翻页期间若有新记录写入，offset 会错位：按 id 去重，避免同一张出现两次。
        const seen = new Set(prev.map((item) => item.id));
        const appended = rows
          .filter((row) => !seen.has(row.id))
          .map((row, index) => toRecord(row, prev.length + index));
        return [...prev, ...appended];
      });
      setHasMore(rows.length === PAGE_SIZE);
      setError(null);
      if (!keyword) {
        const count = await historyCount().catch(() => null);
        setTotal(count ?? null);
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      setLoadingMore(false);
    }
  }

  /** 全选 / 取消全选：只作用于当前筛选后可见的记录。 */
  function toggleAllVisible(visibleIds: string[]) {
    setChecked((prev) => {
      const allChecked = visibleIds.length > 0 && visibleIds.every((id) => prev.has(id));
      return allChecked ? new Set() : new Set(visibleIds);
    });
  }

  /** 批量删除：二次确认，逐条删，成功/失败如实计数。 */
  async function deleteChecked() {
    if (checked.size === 0) return;
    if (!inTauri) {
      setNotice({ tone: "warn", text: "浏览器预览不能删除记录：请在云章桌面版里操作。" });
      return;
    }
    const ids = [...checked];
    if (!window.confirm(`确定删除选中的 ${ids.length} 条记录？删除后无法恢复。`)) return;

    let deleted = 0;
    const failures: string[] = [];
    for (const id of ids) {
      try {
        await deleteHistory(id);
        deleted += 1;
      } catch (cause) {
        failures.push(String(cause));
      }
    }
    setChecked(new Set());
    setSelecting(false);
    if (deleted > 0) await reload();
    setNotice(
      failures.length === 0
        ? { tone: "ok", text: `已删除 ${deleted} 条记录` }
        : {
            tone: "warn",
            text: `批量删除：成功 ${deleted} 条，失败 ${failures.length} 条（${failures[0]}）`,
          },
    );
  }

  /** 批量导出：选一个文件夹，逐条 saveAs 复制过去（原资产不动）。 */
  async function exportChecked() {
    if (checked.size === 0) return;
    if (!inTauri) {
      setNotice({ tone: "warn", text: "浏览器预览不能导出：批量导出只在云章桌面版里可用。" });
      return;
    }
    const items: { id: string; assetPath: string }[] = [];
    for (const item of records) {
      if (checked.has(item.id) && item.assetPath) {
        items.push({ id: item.id, assetPath: item.assetPath });
      }
    }
    if (items.length === 0) {
      setNotice({ tone: "warn", text: "选中的记录没有可导出的图片文件。" });
      return;
    }
    const dir = await pickDirectory();
    if (!dir) return;

    const separator = dir.includes("\\") ? "\\" : "/";
    const base = dir.replace(/[\\/]+$/, "");
    const used = new Set<string>();
    let saved = 0;
    const failures: string[] = [];
    for (const item of items) {
      const name = uniqueName(fileNameOf(item.assetPath), used);
      try {
        await saveAs(item.assetPath, `${base}${separator}${name}`);
        saved += 1;
      } catch (cause) {
        failures.push(String(cause));
      }
    }
    setNotice(
      failures.length === 0
        ? { tone: "ok", text: `已导出 ${saved} 张到 ${dir}` }
        : {
            tone: "warn",
            text: `批量导出：成功 ${saved} 张，失败 ${failures.length} 张（${failures[0]}）`,
          },
    );
  }

  async function removeSelected(selected?: HistoryRecord) {
    if (!selected?.assetPath) return;
    await deleteHistory(selected.id);
    await reload();
  }

  async function saveSelected(selected?: HistoryRecord) {
    if (!selected?.assetPath) return;
    const target = await pickSavePath(fileNameOf(selected.assetPath));
    if (!target) return;
    try {
      await saveAs(selected.assetPath, target);
    } catch (cause) {
      setError(String(cause));
    }
  }

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return records.filter((item) => {
      if (filter !== "全部" && item.status !== filter) return false;
      if (!keyword) return true;
      return (
        item.prompt.toLowerCase().includes(keyword) ||
        item.title.toLowerCase().includes(keyword)
      );
    });
  }, [records, filter, query]);

  /** 当前筛选下是否已全选（用于「全选/取消全选」的文案与切换）。 */
  const allVisibleChecked =
    visible.length > 0 && visible.every((item) => checked.has(item.id));
  const selected: HistoryRecord | undefined =
    records.find((item) => item.id === selectedId) ?? records[0];

  return {
    records,
    live,
    selected,
    selectedId,
    setSelectedId,
    filter,
    setFilter,
    error,
    notice,
    setNotice,
    total,
    hasMore,
    loadingMore,
    selecting,
    setSelecting,
    checked,
    setChecked,
    visible,
    allVisibleChecked,
    reload,
    loadMore,
    toggleAllVisible,
    deleteChecked,
    exportChecked,
    removeSelected,
    saveSelected,
  };
}

/** 供外部（生成页/画布）复用的类型。 */
export type { HistoryView };
