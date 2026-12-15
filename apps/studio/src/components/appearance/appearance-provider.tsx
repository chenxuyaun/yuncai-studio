import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  applyAppearance,
  persistAppearance,
  readStoredAppearance,
  resolveMode,
  type Mode,
  type ResolvedMode,
  type Theme,
} from "@/lib/appearance";
import {
  applyChatAnimations,
  persistChatAnimations,
  readChatAnimationsEnabled,
  useReducedMotion,
} from "@/lib/motion";

export interface AppearanceContextValue {
  theme: Theme;
  mode: Mode;
  /** 实际生效的明暗（system 已解析）。 */
  resolved: ResolvedMode;
  /** 对话动效开关（用户偏好；系统 reduced-motion 另计）。 */
  chatAnimations: boolean;
  setTheme: (theme: Theme) => void;
  setMode: (mode: Mode) => void;
  setChatAnimations: (enabled: boolean) => void;
}

const AppearanceContext = createContext<AppearanceContextValue | null>(null);

/** 首屏：在 React 挂载前就把 <html> 的 class/data-theme 写好，避免闪白/闪暗。 */
function readInitial() {
  const stored = readStoredAppearance();
  return { stored, resolved: resolveMode(stored.mode) };
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const initial = useMemo(() => readInitial(), []);
  const [theme, setThemeState] = useState<Theme>(initial.stored.theme);
  const [mode, setModeState] = useState<Mode>(initial.stored.mode);
  const [chatAnimations, setChatAnimationsState] = useState<boolean>(
    () => readChatAnimationsEnabled(),
  );
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : initial.resolved === "dark",
  );
  const reducedMotion = useReducedMotion();

  // mode=system 时监听系统明暗变化；非 system 时也保持订阅，切回 system 立即生效。
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const resolved: ResolvedMode = mode === "system" ? (systemDark ? "dark" : "light") : mode;

  // 每次状态变化：写 DOM + 持久化。首屏也会执行一次，与 :root 兜底对齐。
  useEffect(() => {
    applyAppearance(theme, resolved);
  }, [theme, resolved]);

  useEffect(() => {
    persistAppearance({ theme, mode });
  }, [theme, mode]);

  // 对话动效：用户开关 + 系统 reduced-motion 双重判定后落 DOM（CSS 侧停用 scope 内动画）。
  useEffect(() => {
    applyChatAnimations(chatAnimations && !reducedMotion);
  }, [chatAnimations, reducedMotion]);

  useEffect(() => {
    persistChatAnimations(chatAnimations);
  }, [chatAnimations]);

  const setTheme = useCallback((next: Theme) => setThemeState(next), []);
  const setMode = useCallback((next: Mode) => setModeState(next), []);
  const setChatAnimations = useCallback(
    (next: boolean) => setChatAnimationsState(next),
    [],
  );

  const value = useMemo<AppearanceContextValue>(
    () => ({
      theme,
      mode,
      resolved,
      chatAnimations,
      setTheme,
      setMode,
      setChatAnimations,
    }),
    [theme, mode, resolved, chatAnimations, setTheme, setMode, setChatAnimations],
  );

  return (
    <AppearanceContext.Provider value={value}>
      {children}
    </AppearanceContext.Provider>
  );
}

/** 在 Provider 之外调用会明确报错，避免拿到 undefined 悄悄用错主题。 */
export function useAppearance(): AppearanceContextValue {
  const context = useContext(AppearanceContext);
  if (!context) {
    throw new Error("useAppearance 必须在 <AppearanceProvider> 内使用");
  }
  return context;
}
