/**
 * 「我的作品」统一数据适配器（R5b，方案 §3「历史/资产 → 我的作品」）。
 *
 * 两套底层存储保持原样（历史库、资产库），这里只做**展示层合并**：
 * - 历史记录 → 「最近生成」；
 * - 资产（图片）→ 「导入素材」；
 * - 同一张图两边都有时（历史图被归档过），去重显示——保留一条，来源标记合并。
 *
 * 不复制文件、不写库：所有操作（打开/另存/归档/删除/复用提示词）仍走各自原有 API，
 * 由 WorksPage 按条目的 source 分派。收藏暂挂空（历史/资产都还没有收藏标记，
 * 方案 §3 的收藏筛选等底层支持后接上）。
 */
import { listHistory, searchHistory } from "./api";
import { loadAssets, type Asset } from "./assets";
import { toRecord } from "./history-format.service";
import type { HistoryRecord } from "./mock";

export type WorkSource = "generated" | "imported";

/** 统一展示条目：操作按 source 分派回各自存储。 */
export type WorkItem = {
  /** `${source}:${底层 id}`，用作 React key 与选中态 */
  key: string;
  source: WorkSource;
  /** 底层存储的 id（分派操作用） */
  id: string;
  title: string;
  prompt: string;
  /** 图片磁盘路径（历史 assetPath / 资产 content）；null = 无图（文本素材等） */
  path: string | null;
  ratio: string;
  createdAt: string;
  /** 原始记录（需要完整字段时取用，如删除/归档） */
  raw: HistoryRecord | Asset;
};

function ratioOfWidthHeight(width?: number | null, height?: number | null): string {
  if (!width || !height) return "—";
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(width, height);
  return `${Math.round(width / d)}:${Math.round(height / d)}`;
}

/** 历史 → 最近生成（复用 history-format 的 toRecord，口径与历史页一致）。 */
async function generatedWorks(query: string, pageSize: number): Promise<WorkItem[]> {
  const keyword = query.trim();
  const rows = keyword
    ? ((await searchHistory(keyword, pageSize, 0)) ?? [])
    : ((await listHistory(pageSize, 0)) ?? []);
  return (rows ?? [])
    .map((row, index) => toRecord(row, index))
    .filter((record) => !!record.assetPath)
    .map((record) => ({
      key: `generated:${record.id}`,
      source: "generated" as const,
      id: record.id,
      title: record.title,
      prompt: record.prompt,
      path: record.assetPath ?? null,
      ratio: record.ratio,
      createdAt: record.createdAt,
      raw: record,
    }));
}

/** 资产（仅图片）→ 导入素材。 */
async function importedWorks(query: string): Promise<WorkItem[]> {
  const assets = await loadAssets();
  const keyword = query.trim().toLowerCase();
  return assets
    .filter((asset) => asset.kind === "image")
    .filter((asset) => {
      if (!keyword) return true;
      return (
        asset.title.toLowerCase().includes(keyword) ||
        (asset.prompt ?? "").toLowerCase().includes(keyword) ||
        asset.content.toLowerCase().includes(keyword)
      );
    })
    .map((asset) => ({
      key: `imported:${asset.id}`,
      source: "imported" as const,
      id: asset.id,
      title: asset.title,
      prompt: asset.prompt ?? "",
      path: asset.content,
      ratio: ratioOfWidthHeight(asset.width, asset.height),
      createdAt: asset.createdAt,
      raw: asset,
    }));
}

/**
 * 合并两路数据；同路径去重（历史图归档后两边都有）：保留历史条目
 * （它的删除/另存语义更完整），并在标题上注明「已归档」。
 */
export async function loadWorks(
  query: string,
  pageSize = 60,
): Promise<WorkItem[]> {
  const [generated, imported] = await Promise.all([
    generatedWorks(query, pageSize).catch(() => []),
    importedWorks(query).catch(() => []),
  ]);
  const byPath = new Map<string, WorkItem>();
  for (const item of [...generated, ...imported]) {
    if (!item.path) continue;
    const existing = byPath.get(item.path);
    if (!existing) {
      byPath.set(item.path, item);
      continue;
    }
    // 同图双源：历史条目为主，来源信息并入标题说明
    if (existing.source === "imported" && item.source === "generated") {
      byPath.set(item.path, { ...item, title: `${item.title}（已归档）` });
    }
  }
  // 按创建时间倒序（createdAt 是字符串日期，字符串比较对 yyyy-MM-dd 足够）
  return [...byPath.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
