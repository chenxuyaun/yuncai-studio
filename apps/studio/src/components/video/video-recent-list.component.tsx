/** 最近合成的视频（读 `<dataDir>/videos/*.mp4`）：播放 / 定位到文件夹 / 删除单个成片。 */
import { Film, FolderOpen, Play, RefreshCw, Trash2 } from "lucide-react";

import type { VideoEntry } from "../../lib/api-video";

function formatSize(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(size / 1024))} KB`;
}

export function VideoRecentList({
  entries,
  onOpen,
  onReveal,
  onDelete,
  onRefresh,
}: {
  entries: VideoEntry[];
  onOpen: (path: string) => void;
  onReveal: (path: string) => void;
  onDelete: (entry: VideoEntry) => void;
  onRefresh: () => void;
}) {
  return (
    <div className="rounded-[6px] border border-hairline bg-surface p-2.5">
      <div className="flex items-center gap-1.5 text-[10px] text-fg-muted">
        <Film size={11} />
        <span className="text-fg">最近合成</span>
        <button
          type="button"
          onClick={onRefresh}
          className="ml-auto flex items-center gap-1 rounded px-1 py-0.5 hover:bg-canvas hover:text-fg"
          title="刷新列表"
        >
          <RefreshCw size={10} /> 刷新
        </button>
      </div>
      {entries.length === 0 ? (
        <p className="mt-1.5 text-[10px] text-fg-muted">还没有合成记录。</p>
      ) : (
        <ul className="mt-1.5 flex flex-col gap-1">
          {entries.slice(0, 6).map((entry) => (
            <li key={entry.path} className="flex items-center gap-1.5 text-[10px] text-fg-muted">
              <span className="min-w-0 flex-1 truncate" title={entry.path}>
                {entry.name}
              </span>
              <span className="shrink-0 tabular-nums">{formatSize(entry.size)}</span>
              <button
                type="button"
                onClick={() => onOpen(entry.path)}
                className="flex shrink-0 items-center gap-1 rounded px-1 py-0.5 hover:bg-canvas hover:text-fg"
              >
                <Play size={10} /> 播放
              </button>
              <button
                type="button"
                onClick={() => onReveal(entry.path)}
                title="打开所在文件夹"
                aria-label={`打开 ${entry.name} 所在文件夹`}
                className="shrink-0 rounded px-1 py-0.5 hover:bg-canvas hover:text-fg"
              >
                <FolderOpen size={10} />
              </button>
              <button
                type="button"
                onClick={() => onDelete(entry)}
                title="删除这个成片"
                aria-label={`删除 ${entry.name}`}
                className="shrink-0 rounded px-1 py-0.5 hover:bg-canvas hover:text-fg"
              >
                <Trash2 size={10} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
