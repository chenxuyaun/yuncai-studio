import { Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAppearance } from "./appearance-provider";
import { THEME_PRESETS, isTheme, type Mode } from "@/lib/appearance";

const ICON_BUTTON =
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border " +
  "bg-card text-fg-muted transition-colors hover:bg-accent hover:text-foreground " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** 明暗切换按钮：点击在 light / dark 间切换（system 会被显式覆盖）。无必填 props。 */
export function ThemeToggle({ className }: { className?: string }) {
  const { resolved, setMode } = useAppearance();
  const isDark = resolved === "dark";
  const next: Mode = isDark ? "light" : "dark";

  return (
    <button
      type="button"
      className={cn(ICON_BUTTON, className)}
      onClick={() => setMode(next)}
      title={isDark ? "切换到浅色" : "切换到深色"}
      aria-label={isDark ? "切换到浅色" : "切换到深色"}
      aria-pressed={isDark}
    >
      {isDark ? (
        <Sun size={15} strokeWidth={1.8} aria-hidden="true" />
      ) : (
        <Moon size={15} strokeWidth={1.8} aria-hidden="true" />
      )}
    </button>
  );
}

/** 可选：主题预设选择器。原生 <select>，不依赖任何未安装的组件。 */
export function ThemePresetPicker({ className }: { className?: string }) {
  const { theme, setTheme } = useAppearance();

  return (
    <select
      className={cn(
        "h-7 rounded-md border border-border bg-card px-2 text-[12px] text-fg",
        "transition-colors hover:bg-accent focus-visible:outline-none",
        "focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      value={theme}
      onChange={(event) => {
        const value = event.target.value;
        if (isTheme(value)) setTheme(value);
      }}
      aria-label="主题预设"
      title="主题预设"
    >
      {THEME_PRESETS.map((preset) => (
        <option key={preset.id} value={preset.id}>
          {preset.label}
        </option>
      ))}
    </select>
  );
}
