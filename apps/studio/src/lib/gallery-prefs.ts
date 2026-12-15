/**
 * 图库页的「上次看到哪」记忆：分类与搜索词存 localStorage，下次进来接着看。
 *
 * 为什么单独抽出来：浏览器里直接读 localStorage 会在 SSR/测试环境炸，
 * 而且「记住什么、忘了什么」需要在断言里可验证（纯函数 + 可注入 storage）。
 */

export type GalleryPrefs = {
  cat: string | null;
  text: string;
};

export const EMPTY_GALLERY_PREFS: GalleryPrefs = { cat: null, text: "" };

const KEY = "yuncai.gallery.prefs.v1";

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

/** 读取失败一律回退到默认值（坏数据不能卡住页面）。 */
export function loadGalleryPrefs(storage: StorageLike | null | undefined): GalleryPrefs {
  if (!storage) return EMPTY_GALLERY_PREFS;
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return EMPTY_GALLERY_PREFS;
    const parsed = JSON.parse(raw) as unknown;
    return normalizeGalleryPrefs(parsed);
  } catch {
    return EMPTY_GALLERY_PREFS;
  }
}

/** 写入失败静默（例如隐私模式配额满）：记忆是锦上添花，不该打断浏览。 */
export function saveGalleryPrefs(
  storage: StorageLike | null | undefined,
  prefs: GalleryPrefs,
): void {
  if (!storage) return;
  try {
    const clean = normalizeGalleryPrefs(prefs);
    if (!clean.cat && !clean.text) {
      storage.setItem(KEY, JSON.stringify(EMPTY_GALLERY_PREFS));
      return;
    }
    storage.setItem(KEY, JSON.stringify(clean));
  } catch {
    /* 忽略 */
  }
}

/** 只接受合法形状：cat 必须是非空字符串或 null，text 必须是最多 60 字的字符串。 */
export function normalizeGalleryPrefs(value: unknown): GalleryPrefs {
  const record = (value ?? {}) as Record<string, unknown>;
  const rawCat = record.cat;
  const cat = typeof rawCat === "string" && rawCat.trim() ? rawCat.trim() : null;
  const rawText = record.text;
  const text = typeof rawText === "string" ? rawText.trim().slice(0, 60) : "";
  return { cat, text };
}
