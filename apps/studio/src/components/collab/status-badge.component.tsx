/**
 * 协作状态徽章。
 *
 * 移植自 Codeg 的 delegation-status-badge：状态词 + 图标 + 语义色。
 * 云章里状态更多（harness 流水线有 blocked / repairing / skipped），
 * 所以状态集合比 Codeg 的 starting/running/waiting/ok/err 更宽。
 * 颜色用 Tailwind 语义令牌（bg-card / text-foreground / border-border /
 * text-muted-foreground 等），themer 重映射 CSS 变量后会整体跟随。
 */
import {
  Check,
  CircleDashed,
  Clock3,
  Loader2,
  ShieldAlert,
  SkipForward,
  TriangleAlert,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { STATUS_LABEL, type CollabStatus } from "./collab-model";

/** 每个状态的图标 + 配色（语义色用 Tailwind 的 emerald/amber/red 等，主题无关）。 */
const STATUS_META: Record<
  CollabStatus,
  { Icon: LucideIcon; className: string; spin?: boolean }
> = {
  waiting: {
    Icon: CircleDashed,
    className: "border-border bg-canvas text-fg-muted",
  },
  running: {
    Icon: Loader2,
    className: "border-brand/30 bg-brand-soft text-brand",
    spin: true,
  },
  awaiting: {
    Icon: ShieldAlert,
    className: "border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45 text-amber-700 dark:text-amber-300",
  },
  passed: {
    Icon: Check,
    className: "border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300",
  },
  failed: {
    Icon: TriangleAlert,
    className: "border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300",
  },
  blocked: {
    Icon: X,
    className: "border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45 text-amber-700 dark:text-amber-300",
  },
  repairing: {
    Icon: Clock3,
    className: "border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45 text-amber-700 dark:text-amber-300",
    spin: true,
  },
  skipped: {
    Icon: SkipForward,
    className: "border-border bg-canvas text-fg-muted",
  },
};

export function StatusBadge({
  status,
  label,
  className,
  compact = false,
}: {
  /** 语义状态 */
  status: CollabStatus;
  /** 覆盖文案（默认用 STATUS_LABEL）；用来显示 harness 原始状态字符串 */
  label?: string;
  className?: string;
  /** 小尺寸，用在密集的胶囊行里 */
  compact?: boolean;
}) {
  const meta = STATUS_META[status] ?? STATUS_META.waiting;
  const { Icon } = meta;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border font-medium whitespace-nowrap",
        compact ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-0.5 text-[11px]",
        meta.className,
        className,
      )}
      title={label ?? STATUS_LABEL[status]}
    >
      <Icon
        size={compact ? 10 : 12}
        strokeWidth={2}
        className={meta.spin ? "animate-spin" : undefined}
        aria-hidden="true"
      />
      {label ?? STATUS_LABEL[status]}
    </span>
  );
}

export default StatusBadge;
