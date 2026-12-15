/**
 * 设置里的「外观」区：主题预设、明暗、对话动效开关。
 * 开关语义对齐 Codeg 的 chat-motion 契约：这里关 = <html data-chat-animations="off">，
 * 系统 reduced-motion 也会停用（那个不由这里控制，如实说明）。
 */
import { Palette } from "lucide-react";

import { useAppearance } from "./appearance-provider";
import { ThemePresetPicker, ThemeToggle } from "./theme-toggle";
import { useReducedMotion } from "../../lib/motion";

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <div className="text-[11px] text-fg">{label}</div>
        {hint && <div className="text-[10px] leading-relaxed text-fg-muted">{hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

export function AppearanceSection() {
  const { chatAnimations, setChatAnimations } = useAppearance();
  const reducedMotion = useReducedMotion();

  return (
    <section className="rounded-lg border border-hairline bg-surface px-4 py-3">
      <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
        <span className="text-brand">
          <Palette size={13} strokeWidth={1.5} />
        </span>
        外观
      </div>
      <div className="mt-1.5 divide-y divide-hairline">
        <Row label="主题预设">
          <ThemePresetPicker />
        </Row>
        <Row label="明暗">
          <ThemeToggle />
        </Row>
        <Row
          label="对话动效"
          hint={
            reducedMotion
              ? "系统已开启「减少动态效果」，动效自动停用中"
              : "时间线入场、出图骨架屏与图片渐显"
          }
        >
          <button
            type="button"
            role="switch"
            aria-checked={chatAnimations}
            aria-label="对话动效"
            onClick={() => setChatAnimations(!chatAnimations)}
            className={`yz-settings-motion-switch ${chatAnimations ? "is-on" : "is-off"}`}
            title={chatAnimations ? "关闭对话动效" : "开启对话动效"}
          >
            <span className="yz-settings-motion-track" aria-hidden="true">
              <span className="yz-settings-motion-thumb" />
            </span>
          </button>
        </Row>
      </div>
    </section>
  );
}
