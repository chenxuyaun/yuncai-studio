/** 输入框上方的参数 chip：比例 / 长边 / 张数，随手可改（不藏弹窗）。 */
import { useState } from "react";

import type { StudioParams } from "../../hooks/use-studio-turns.hook";

const RATIOS = ["1:1", "3:2", "2:3"] as const;
const SIZES: { label: string; value: number }[] = [
  { label: "1024", value: 1024 },
  { label: "1536", value: 1536 },
  { label: "2048", value: 2048 },
];
const COUNTS = [1, 2, 4] as const;

function Chip({
  active,
  children,
  onClick,
  title,
}: {
  active: boolean;
  children: React.ReactNode;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`rounded-full border px-2 py-0.5 text-[10px] transition-colors ${
        active
          ? "border-brand bg-brand-soft text-brand"
          : "border-hairline text-fg-muted hover:border-brand/50 hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}

export function StudioParamChips({
  params,
  onChange,
  busy,
}: {
  params: StudioParams;
  onChange: (next: StudioParams) => void;
  busy: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-1">
      {RATIOS.map((ratio) => (
        <Chip
          key={ratio}
          active={params.ratio === ratio}
          title="图片比例"
          onClick={() => !busy && onChange({ ...params, ratio })}
        >
          {ratio}
        </Chip>
      ))}
      <span className="mx-0.5 h-3 w-px bg-hairline" />
      {expanded &&
        SIZES.map((size) => (
          <Chip
            key={size.value}
            active={params.longEdge === size.value}
            title="长边像素"
            onClick={() => !busy && onChange({ ...params, longEdge: size.value })}
          >
            {size.label}
          </Chip>
        ))}
      <Chip
        active={!expanded}
        title={expanded ? "收起尺寸" : `长边 ${params.longEdge}，点开换`}
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? "收起" : `长边 ${params.longEdge}`}
      </Chip>
      <span className="mx-0.5 h-3 w-px bg-hairline" />
      {COUNTS.map((count) => (
        <Chip
          key={count}
          active={params.count === count}
          title="一次出几张（同一批归为一轮）"
          onClick={() => !busy && onChange({ ...params, count })}
        >
          {count} 张
        </Chip>
      ))}
    </div>
  );
}
