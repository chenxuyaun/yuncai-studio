import { Search, X } from "lucide-react";
import type { TopicSortBy } from "../types/topic";

const SORT_OPTIONS: { value: TopicSortBy; label: string }[] = [
  { value: "popularity", label: "综合热度" },
  { value: "favoriteRatio", label: "按藏赞比" },
  { value: "likes", label: "按点赞数" },
  { value: "latest", label: "最新发布" },
];

interface Props {
  value: string;
  sortBy: TopicSortBy;
  onChange: (value: string) => void;
  onSortChange: (sortBy: TopicSortBy) => void;
}

export function TopicSearch({ value, sortBy, onChange, onSortChange }: Props) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="relative min-w-[240px] flex-1">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8C93A4]" />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="搜索关键词 / 赛道过滤选题..."
          className="tactile-input h-10 w-full rounded-[12px] border border-black/[0.08] bg-white pl-10 pr-9 text-[13px] text-[#17191D] placeholder:text-[#9AA0AC]"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange("")}
            aria-label="清除搜索"
            className="tactile-press absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-[#8C93A4] hover:bg-[#F3F1EC] hover:text-[#17191D]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <span className="text-[12px] text-[#777B83]">排序：</span>
        <select
          aria-label="排序方式"
          value={sortBy}
          onChange={(e) => onSortChange(e.target.value as TopicSortBy)}
          className="tactile-input h-10 rounded-[12px] border border-black/[0.08] bg-white px-3 py-0 text-[13px] font-medium leading-10 text-[#17191D]"
        >
          {SORT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
