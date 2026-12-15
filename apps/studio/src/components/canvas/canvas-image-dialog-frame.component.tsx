/**
 * 画布图片工具的统一弹窗外壳。
 *
 * 用固定定位 + 自绘面板（与画布全屏预览一致），不用 shadcn Dialog：
 * 那个组件的 `sm:max-w-sm` 会在宽屏下把画布编辑弹窗压窄（之前踩过）。
 */
import { X } from "lucide-react";
import type { ReactNode } from "react";

export function ImageDialogFrame({
  title,
  hint,
  children,
  footer,
  onClose,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
  footer: ReactNode;
  onClose: () => void;
}) {
  return (
    <div
      className="overlay-in fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-6"
      onPointerDown={onClose}
    >
      <div
        className="pop-in flex max-h-[92vh] w-[min(900px,94vw)] flex-col overflow-hidden rounded-[10px] border border-hairline bg-surface shadow-xl"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-hairline px-4 py-2.5">
          <span className="text-[13px] font-medium text-fg">{title}</span>
          {hint && <span className="text-[10px] text-fg-muted">{hint}</span>}
          <button
            type="button"
            aria-label="关闭"
            className="ml-auto rounded p-1 text-fg-muted hover:bg-canvas hover:text-fg"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-4">{children}</div>
        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-hairline px-4 py-2.5">
          {footer}
        </footer>
      </div>
    </div>
  );
}
