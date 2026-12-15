/** 历史页的两个小按钮（工具栏 / 详情面板共用）。 */
import type { ReactNode } from "react";

export function MiniButton({
  children,
  onClick,
  disabled,
  danger,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`h-[26px] rounded-[6px] border px-2.5 text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        danger
          ? "border-[#e8d3d3] text-[#b06060] hover:bg-[#fbf0f0]"
          : "border-hairline bg-surface text-fg-muted hover:text-fg"
      }`}
    >
      {children}
    </button>
  );
}

export function Action({
  label,
  primary,
  danger,
  onClick,
}: {
  label: string;
  primary?: boolean;
  danger?: boolean;
  onClick?: () => void;
}) {
  const base = "h-[34px] rounded-[6px] border text-[12px] transition-colors";
  if (primary) {
    return (
      <button
        onClick={onClick}
        className={`${base} border-brand bg-brand text-white hover:bg-brand-hover`}
      >
        {label}
      </button>
    );
  }
  return (
    <button
      onClick={onClick}
      className={`${base} ${
        danger
          ? "border-[#e8d3d3] text-[#b06060] hover:bg-[#fbf0f0]"
          : "border-hairline bg-canvas text-fg hover:border-[#bfc7bc]"
      }`}
    >
      {label}
    </button>
  );
}
