/**
 * 画布右键菜单（借鉴 infinite-canvas `canvas-context-menu.tsx`）。
 *
 * 屏幕坐标定位（不在 transform 容器里）：菜单是 UI 层，不随画布缩放。
 * 点外部 / Esc 关闭；点菜单项后关闭。
 */
import { useEffect, useRef } from "react";

export type MenuItem = {
  id: string;
  label: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onPick: () => void;
};

export function CanvasContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      data-canvas-interactive
      className="absolute z-50 min-w-[168px] overflow-hidden rounded-[6px] border border-hairline bg-surface py-1 shadow-lg"
      style={{ left: x, top: y }}
      onPointerDown={(e) => e.stopPropagation()}
      role="menu"
    >
      {items.map((item) => (
        <button
          key={item.id}
          role="menuitem"
          data-menu-id={item.id}
          disabled={item.disabled}
          className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] transition-colors ${
            item.disabled
              ? "cursor-not-allowed text-fg-muted/50"
              : item.danger
                ? "text-destructive hover:bg-destructive/5"
                : "text-fg hover:bg-canvas"
          }`}
          onClick={() => {
            if (item.disabled) return;
            item.onPick();
            onClose();
          }}
        >
          <span className="flex-1">{item.label}</span>
          {item.hint && <span className="text-[9px] text-fg-muted/70">{item.hint}</span>}
        </button>
      ))}
    </div>
  );
}

