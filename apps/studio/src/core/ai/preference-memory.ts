/**
 * Phase 2 · 多维行为偏好记录（可解释、可随时覆盖/清空）。
 * 严格区分「用户显式设定的品牌规范」与「从采纳/驳回推测的行为偏好」。
 */

export type BehavioralPreference = {
  schemaVersion: 1;
  acceptedColors: string[];
  acceptedStyles: string[];
  rejectedCount: number;
  updatedAt: number;
};

const PREF_KEY = "yuncai:studio:behavioral-pref:v1";

export function loadBehavioralPreference(): BehavioralPreference {
  try {
    const raw = window.localStorage.getItem(PREF_KEY);
    if (!raw) {
      return { schemaVersion: 1, acceptedColors: [], acceptedStyles: [], rejectedCount: 0, updatedAt: Date.now() };
    }
    const parsed = JSON.parse(raw) as Partial<BehavioralPreference>;
    return {
      schemaVersion: 1,
      acceptedColors: Array.isArray(parsed.acceptedColors) ? parsed.acceptedColors.slice(0, 8) : [],
      acceptedStyles: Array.isArray(parsed.acceptedStyles) ? parsed.acceptedStyles.slice(0, 8) : [],
      rejectedCount: typeof parsed.rejectedCount === "number" ? parsed.rejectedCount : 0,
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return { schemaVersion: 1, acceptedColors: [], acceptedStyles: [], rejectedCount: 0, updatedAt: Date.now() };
  }
}

export function recordPreferenceSignal(signal: {
  acceptedColor?: string;
  acceptedStyle?: string;
  rejected?: boolean;
}): BehavioralPreference {
  const cur = loadBehavioralPreference();
  const next: BehavioralPreference = {
    schemaVersion: 1,
    acceptedColors: signal.acceptedColor
      ? [signal.acceptedColor, ...cur.acceptedColors.filter((c) => c !== signal.acceptedColor)].slice(0, 8)
      : cur.acceptedColors,
    acceptedStyles: signal.acceptedStyle
      ? [signal.acceptedStyle, ...cur.acceptedStyles.filter((s) => s !== signal.acceptedStyle)].slice(0, 8)
      : cur.acceptedStyles,
    rejectedCount: signal.rejected ? cur.rejectedCount + 1 : cur.rejectedCount,
    updatedAt: Date.now(),
  };
  try {
    window.localStorage.setItem(PREF_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage quota */
  }
  return next;
}

export function resetBehavioralPreference(): BehavioralPreference {
  const empty: BehavioralPreference = {
    schemaVersion: 1,
    acceptedColors: [],
    acceptedStyles: [],
    rejectedCount: 0,
    updatedAt: Date.now(),
  };
  try {
    window.localStorage.removeItem(PREF_KEY);
  } catch {
    /* ignore */
  }
  return empty;
}
