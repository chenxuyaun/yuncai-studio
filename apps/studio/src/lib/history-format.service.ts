/** 历史记录的纯格式化函数（不碰 React 状态，便于复用）。 */
import type { HistoryView } from "./api";
import { assetUrl } from "./api";
import type { HistoryRecord } from "./mock";

/** 后端 HistoryView → 页面记录。`index` 是它在整个列表里的位置（决定 bento 高度）。 */
export function toRecord(row: HistoryView, index: number): HistoryRecord {
  return {
    id: row.id,
    title: row.prompt.slice(0, 14) || "未命名",
    prompt: row.prompt,
    status: row.operation === "修改" ? "修改" : "生成",
    ratio: ratioOf(row.width, row.height),
    size: row.width && row.height ? `${row.width} × ${row.height}` : "尺寸未知",
    // 老记录是带微秒的 ISO（2026-11-05T10:05:59.914970+08:00），统一裁成「日期 时:分」
    createdAt: row.createdAt.includes("T")
      ? row.createdAt.slice(0, 16).replace("T", " ")
      : row.createdAt,
    image: assetUrl(row.assetPath),
    assetPath: row.assetPath,
    span: index % 5 === 1 || index % 5 === 3 ? "tall" : "short",
  };
}

/** 批量导出时同名文件加序号，别让同一批互相覆盖。 */
export function uniqueName(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let candidate = name;
  let index = 2;
  while (used.has(candidate)) {
    candidate = `${stem} (${index})${ext}`;
    index += 1;
  }
  used.add(candidate);
  return candidate;
}

export function ratioOf(width: number | null, height: number | null): string {
  if (!width || !height) return "—";
  const value = width / height;
  if (Math.abs(value - 1) < 0.05) return "1:1";
  return value > 1 ? "3:2" : "2:3";
}

