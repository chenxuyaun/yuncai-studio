import type { HistoryRecord } from "../lib/mock";
import { statusTone } from "../lib/mock";
import { imgFallback } from "../lib/img-fallback";

/**
 * 一张卡片。参考稿结构：缩略图 + 标题 + 描述 + 状态标签。
 * 卡片填满外层网格单元（bento 布局由父级 `row-span` 决定高度）。
 */
export function RecordCard({
  record,
  selected,
  onSelect,
  selecting = false,
  checked = false,
  onToggle,
}: {
  record: HistoryRecord;
  selected: boolean;
  onSelect: () => void;
  /** 多选模式：点卡片 = 勾选/取消，而不是查看详情 */
  selecting?: boolean;
  checked?: boolean;
  onToggle?: () => void;
}) {
  return (
    <button
      onClick={selecting ? onToggle : onSelect}
      className={`flex h-full w-full flex-col overflow-hidden rounded-[6px] border bg-surface text-left transition-colors ${
        selecting && checked
          ? "border-brand ring-2 ring-brand/40"
          : selected
            ? "border-brand"
            : "border-hairline hover:border-[#bfc7bc]"
      }`}
    >
      <div className="relative min-h-0 flex-1 overflow-hidden bg-canvas">
        <img
          src={record.image}
          onError={imgFallback}
          alt={record.title}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
        />
        <span className="absolute left-2.5 top-2.5 rounded-[4px] border border-hairline bg-surface/85 px-1.5 py-0.5 text-[10px] text-fg-muted backdrop-blur-sm">
          {record.ratio}
        </span>
        {selecting && (
          <span
            className={`absolute right-2.5 top-2.5 grid h-5 w-5 place-items-center rounded-[4px] border text-[11px] ${
              checked
                ? "border-brand bg-brand text-white"
                : "border-white/80 bg-black/25 text-transparent"
            }`}
          >
            ✓
          </span>
        )}

      </div>

      <div className="flex shrink-0 flex-col gap-1.5 p-3">
        <div className="flex items-center gap-1.5">
          <span className="grid h-4 w-4 shrink-0 place-items-center rounded-[3px] bg-brand-soft text-[9px] text-brand">
            章
          </span>
          <span className="truncate text-[13px] font-medium text-fg">{record.title}</span>
        </div>
        <p className="line-clamp-2 text-[11px] leading-[1.6] text-fg-muted">{record.prompt}</p>
        <div className="mt-0.5 flex items-center justify-between">
          <span
            className={`rounded-[4px] border px-2 py-0.5 text-[10px] ${statusTone[record.status]}`}
          >
            {record.status}
          </span>
          <span className="text-[10px] text-fg-muted">{record.createdAt}</span>
        </div>
      </div>
    </button>
  );
}
