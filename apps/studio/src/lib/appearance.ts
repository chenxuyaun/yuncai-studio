/**
 * 外观层：主题预设、明暗模式、持久化与 DOM 应用。
 * 移植自 explame/codeg 的 AppearanceProvider 外观契约，仅取外观、不含路由/i18n。
 * 纯 TS，无 React 依赖，方便在首屏脚本或测试里单独调用。
 */

export const STORAGE_KEY = "yuncai-appearance";

/** 主题预设：neutral / zinc 取自 Codeg 的 oklch 预设；yuncai 保留云章旧配色。 */
export const THEMES = ["neutral", "zinc", "yuncai"] as const;
export type Theme = (typeof THEMES)[number];

/** 明暗模式：system 跟随 prefers-color-scheme。 */
export const MODES = ["light", "dark", "system"] as const;
export type Mode = (typeof MODES)[number];

/** 实际生效的明暗（system 解析后）。 */
export type ResolvedMode = "light" | "dark";

export interface AppearanceState {
  theme: Theme;
  mode: Mode;
}

export interface ThemePreset {
  id: Theme;
  label: string;
  description: string;
}

/** 给 ThemePresetPicker / 设置页用的可展示元数据。 */
export const THEME_PRESETS: readonly ThemePreset[] = [
  { id: "neutral", label: "中性", description: "夜空蓝与明亮蓝紫强调色" },
  { id: "zinc", label: "锌灰", description: "微冷调的锌灰" },
  { id: "yuncai", label: "云章", description: "玉色 · 桃红，致敬旧版" },
];

/** 默认外观：夜空蓝深色基底与 app-shell 的首要视觉方向一致。 */
export const DEFAULT_APPEARANCE: AppearanceState = {
  theme: "neutral",
  mode: "dark",
};

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

export function isMode(value: unknown): value is Mode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

/** 读取 localStorage；解析失败 / 字段非法时回退到默认，且不抛异常（隐私模式可用）。 */
export function readStoredAppearance(): AppearanceState {
  if (typeof window === "undefined") return { ...DEFAULT_APPEARANCE };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APPEARANCE };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return { ...DEFAULT_APPEARANCE };
    }
    const record = parsed as Record<string, unknown>;
    return {
      theme: isTheme(record.theme) ? record.theme : DEFAULT_APPEARANCE.theme,
      mode: isMode(record.mode) ? record.mode : DEFAULT_APPEARANCE.mode,
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function persistAppearance(state: AppearanceState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 存储被禁用时静默降级为「仅本次会话生效」。 */
  }
}

/** system 解析为实际明暗；SSR / 无 matchMedia 时回退 dark（与 Tauri WebView 无关）。 */
export function resolveMode(mode: Mode): ResolvedMode {
  if (mode !== "system") return mode;
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "dark";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/**
 * 把外观状态写到 <html>：class="dark" + data-theme="…"。
 * 用 classList.toggle 而非覆盖 className，避免抹掉 lead / 其它来源挂的全局类。
 */
export function applyAppearance(theme: Theme, resolved: ResolvedMode): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.setAttribute("data-theme", theme);
  root.style.colorScheme = resolved;
}
