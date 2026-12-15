export type YuncaiThemeMode = "dark" | "light";

export type YuncaiAccentId = "mono" | "indigo" | "rose" | "emerald" | "amber";

export interface YuncaiAccentPreset {
  id: YuncaiAccentId;
  name: string;
  /** 浅色模式主色（克制实色，无廉价渐变） */
  solidLight: string;
  solidLightHover: string;
  /** 深色模式主色 */
  solidDark: string;
  solidDarkHover: string;
  /** 主按钮文字色 */
  fgOnLight: string;
  fgOnDark: string;
  /** 链接/高亮文字色 */
  textLight: string;
  textDark: string;
  /** 主题色圆点预览 */
  swatch: string;
}

export const YUNCAI_ACCENT_PRESETS: YuncaiAccentPreset[] = [
  {
    id: "mono",
    name: "极简墨黑",
    solidLight: "#111318",
    solidLightHover: "#262A33",
    solidDark: "#F4F5F7",
    solidDarkHover: "#FFFFFF",
    fgOnLight: "#FFFFFF",
    fgOnDark: "#0F1115",
    textLight: "#111318",
    textDark: "#F4F5F7",
    swatch: "#18181B",
  },
  {
    id: "indigo",
    name: "沉稳靛蓝",
    solidLight: "#4338CA",
    solidLightHover: "#3730A3",
    solidDark: "#6366F1",
    solidDarkHover: "#818CF8",
    fgOnLight: "#FFFFFF",
    fgOnDark: "#FFFFFF",
    textLight: "#4338CA",
    textDark: "#818CF8",
    swatch: "#4F46E5",
  },
  {
    id: "rose",
    name: "小红书绯红",
    solidLight: "#E11D48",
    solidLightHover: "#BE123C",
    solidDark: "#F43F5E",
    solidDarkHover: "#FB7185",
    fgOnLight: "#FFFFFF",
    fgOnDark: "#FFFFFF",
    textLight: "#E11D48",
    textDark: "#FB7185",
    swatch: "#F43F5E",
  },
  {
    id: "emerald",
    name: "青松绿",
    solidLight: "#0F766E",
    solidLightHover: "#115E59",
    solidDark: "#14B8A6",
    solidDarkHover: "#2DD4BF",
    fgOnLight: "#FFFFFF",
    fgOnDark: "#042F2E",
    textLight: "#0F766E",
    textDark: "#2DD4BF",
    swatch: "#0D9488",
  },
  {
    id: "amber",
    name: "琥珀金",
    solidLight: "#B45309",
    solidLightHover: "#92400E",
    solidDark: "#F59E0B",
    solidDarkHover: "#FBBF24",
    fgOnLight: "#FFFFFF",
    fgOnDark: "#1C1917",
    textLight: "#B45309",
    textDark: "#FBBF24",
    swatch: "#D97706",
  },
];

const MODE_KEY = "yuncai:theme-mode:v2";
const ACCENT_KEY = "yuncai:theme-accent:v2";

export function loadSavedThemeMode(): YuncaiThemeMode {
  try {
    const raw = localStorage.getItem(MODE_KEY);
    return raw === "light" || raw === "dark" ? raw : "light";
  } catch {
    return "light";
  }
}

export function loadSavedAccentId(): YuncaiAccentId {
  try {
    const raw = localStorage.getItem(ACCENT_KEY);
    if (YUNCAI_ACCENT_PRESETS.some((item) => item.id === raw)) {
      return raw as YuncaiAccentId;
    }
    return "mono";
  } catch {
    return "mono";
  }
}

export function persistYuncaiTheme(mode: YuncaiThemeMode, accent: YuncaiAccentId) {
  try {
    localStorage.setItem(MODE_KEY, mode);
    localStorage.setItem(ACCENT_KEY, accent);
    document.documentElement.dataset.yuncaiMode = mode;
    document.documentElement.dataset.yuncaiAccent = accent;
  } catch {
    // ignore storage failures
  }
}

export function getAccentPreset(id: YuncaiAccentId): YuncaiAccentPreset {
  return YUNCAI_ACCENT_PRESETS.find((item) => item.id === id) ?? YUNCAI_ACCENT_PRESETS[0];
}
