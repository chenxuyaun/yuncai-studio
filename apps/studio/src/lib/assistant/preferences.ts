/**
 * 助理的长期偏好（第七节：明确、可解释、可删，不做不透明记忆）。
 *
 * 只存用户自己看得懂的创作默认值：成片秒数、变体张数、常用导出目录。
 * 纯格式层不 import Tauri，node 可直接断言；读写盘在 preferences-store.ts。
 */
export const PREFERENCES_VERSION = 1;

export interface AssistantPreferences {
  version: number;
  updatedAt: number;
  /** 成片秒数（1–60）。 */
  seconds?: number;
  /** 变体张数（1–8）。 */
  variants?: number;
  /** 常用导出目录（绝对路径）；只是默认值，不自动写文件。 */
  exportDir?: string;
  /** 形象名字（≤20 字）；面板标题用，不写死在组件里。 */
  name?: string;
  /** TTS 音色（≤MAX_VOICE_LENGTH 字，交给语音服务）；留空用服务默认。
   *  注意：不少服务要求「模型:音色」写法（如 FunAudioLLM/CosyVoice2-0.5B:bella 就已经 33 字），
   *  上限太紧会把合法音色截断成无效值。 */
  voice?: string;
  /** 本地形象样式（两种内置，可替换）。 */
  avatar?: AvatarStyle;
}

export const AVATAR_STYLES = ["cloud", "ink"] as const;
export type AvatarStyle = (typeof AVATAR_STYLES)[number];

/** 给面板看的一句话：这条长期偏好是什么时候保存的（可解释，不是黑盒记忆）。 */
export function formatSavedAt(updatedAt: number): string {
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return "未知时间";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 音色字符串上限：要容纳「模型:音色」这种写法（三处共用，别各写一个数字）。 */
export const MAX_VOICE_LENGTH = 80;
function trimmedLimited(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, maxLength);
  return text || undefined;
}

export function emptyPreferences(): AssistantPreferences {
  return { version: PREFERENCES_VERSION, updatedAt: Date.now() };
}

function clamp(value: unknown, min: number, max: number): number | undefined {
  const number = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : NaN;
  if (Number.isNaN(number)) return undefined;
  return Math.max(min, Math.min(max, number));
}

/** 解析；版本不符/坏 JSON 一律 null（不猜、不迁移未知版本）。 */
export function parsePreferences(text: string | null): AssistantPreferences | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<AssistantPreferences>;
    if (value.version !== PREFERENCES_VERSION) return null;
    const seconds = clamp(value.seconds, 1, 60);
    const variants = clamp(value.variants, 1, 4);
    const exportDir = typeof value.exportDir === "string" && value.exportDir.trim()
      ? value.exportDir.trim()
      : undefined;
    const name = trimmedLimited(value.name, 20);
    const voice = trimmedLimited(value.voice, MAX_VOICE_LENGTH);
    const avatar = AVATAR_STYLES.includes(value.avatar as AvatarStyle)
      ? (value.avatar as AvatarStyle)
      : undefined;
    return {
      version: PREFERENCES_VERSION,
      updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : Date.now(),
      ...(seconds !== undefined ? { seconds } : {}),
      ...(variants !== undefined ? { variants } : {}),
      ...(exportDir ? { exportDir } : {}),
      ...(name ? { name } : {}),
      ...(voice ? { voice } : {}),
      ...(avatar ? { avatar } : {}),
    };
  } catch {
    return null;
  }
}

export function serializePreferences(preferences: AssistantPreferences): string {
  return JSON.stringify({ ...preferences, version: PREFERENCES_VERSION });
}

/** 合并一次修改（undefined 表示不改；显式 null 表示删除该偏好）。 */
export function mergePreferences(
  base: AssistantPreferences,
  patch: {
    seconds?: number | null;
    variants?: number | null;
    exportDir?: string | null;
    name?: string | null;
    voice?: string | null;
    avatar?: AvatarStyle | null;
  },
): AssistantPreferences {
  const next: AssistantPreferences = { ...base, updatedAt: Date.now() };
  if (patch.seconds === null) delete next.seconds;
  else if (patch.seconds !== undefined) {
    const seconds = clamp(patch.seconds, 1, 60);
    if (seconds !== undefined) next.seconds = seconds;
  }
  if (patch.variants === null) delete next.variants;
  else if (patch.variants !== undefined) {
    const variants = clamp(patch.variants, 1, 4);
    if (variants !== undefined) next.variants = variants;
  }
  if (patch.exportDir === null) delete next.exportDir;
  else if (patch.exportDir !== undefined) {
    const dir = patch.exportDir.trim();
    if (dir) next.exportDir = dir;
    else delete next.exportDir;
  }
  if (patch.name === null) delete next.name;
  else if (patch.name !== undefined) {
    const name = trimmedLimited(patch.name, 20);
    if (name) next.name = name;
    else delete next.name;
  }
  if (patch.voice === null) delete next.voice;
  else if (patch.voice !== undefined) {
    const voice = trimmedLimited(patch.voice, MAX_VOICE_LENGTH);
    if (voice) next.voice = voice;
    else delete next.voice;
  }
  if (patch.avatar === null) delete next.avatar;
  else if (patch.avatar !== undefined && AVATAR_STYLES.includes(patch.avatar)) {
    next.avatar = patch.avatar;
  }
  return next;
}

/** 计划输入里没写的字段用偏好补；写了的以用户当次输入为准。 */
export function applyPreferences<
  T extends { seconds?: number; variants?: number; exportPath?: string },
>(input: T, preferences: AssistantPreferences | null): T {
  if (!preferences) return input;
  const next = { ...input };
  if (next.seconds === undefined && preferences.seconds !== undefined) next.seconds = preferences.seconds;
  if (next.variants === undefined && preferences.variants !== undefined) {
    next.variants = preferences.variants;
  }
  return next;
}

