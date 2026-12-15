export function charCount(text: string): number {
  return (text || "").replace(/\s/g, "").length;
}

export function normalizeSpace(text: string): string {
  return (text || "").replace(/\s+/g, " ").trim();
}

export function truncate(text: string, max: number): string {
  const t = text || "";
  return t.length > max ? t.slice(0, max) + "…" : t;
}

export function splitSentences(text: string): string[] {
  return (text || "")
    .replace(/\r/g, "")
    .split(/(?<=[。！？!?；;…])|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function splitParagraphs(text: string): string[] {
  return (text || "")
    .replace(/\r/g, "")
    .split(/\n\s*\n|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function titleFromBody(body: string, fallback = "未命名设定"): string {
  const first = splitSentences(body)[0] ?? body;
  const t = normalizeSpace(first).replace(/^[“”"'《》【】\s]+|[“”"'《》【】\s]+$/g, "");
  return truncate(t || fallback, 22);
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000, 亿: 100000000 };

export function parseChineseNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  let total = 0;
  let section = 0;
  let number = 0;
  for (const ch of s) {
    if (ch in CN_DIGITS) {
      number = CN_DIGITS[ch];
      continue;
    }
    const unit = CN_UNITS[ch];
    if (!unit) return null;
    if (unit >= 10000) {
      section = (section + number) * unit;
      total += section;
      section = 0;
      number = 0;
    } else {
      if (number === 0 && unit === 10) number = 1;
      section += number * unit;
      number = 0;
    }
  }
  return total + section + number;
}

export interface NumberMention {
  value: number;
  raw: string;
  unit: string;
}

const UNIT_RE = "年|个月|月|日|天|小时|时辰|刻|人|座|层|级|次|条|种|里|米|岁|位|艘|匹|枚";

export function extractNumbers(text: string): NumberMention[] {
  const re = new RegExp(`(\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百千万亿]+)\\s*(${UNIT_RE})`, "g");
  const out: NumberMention[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const value = parseChineseNumber(m[1]);
    if (value === null) continue;
    out.push({ value, raw: m[0], unit: m[2] });
  }
  return out;
}

export function bigrams(text: string): Set<string> {
  const clean = (text || "").replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, "");
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
  return set;
}

export function overlapCount(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n;
}

const STOP_BIGRAMS = new Set(
  ("的一是在了和与有无这那他她它我你你们就都也又很到去说道要会能可被把给让从向对为以于而且或但却只还再最更太些个位名条只座片种层年月日时刻分秒次回章节卷" +
    "因为所以如果但是然后并且不是没有可以需要可能应该已经正在发生出现进行通过关于对于由于以及其中一种这个那个自己他们她们我们你们什么怎么这样那样")
    .split("")
    .map((c, i, arr) => (i < arr.length - 1 ? c + arr[i + 1] : ""))
    .filter((x) => x.length === 2),
);

export function meaningfulOverlap(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  let n = 0;
  for (const x of A) {
    if (!B.has(x)) continue;
    if (STOP_BIGRAMS.has(x)) continue;
    if (/^[\dA-Za-z]{2}$/.test(x)) continue;
    n++;
  }
  return n;
}

export function clip(text: string, max: number): string {
  const t = (text || "").trim();
  return t.length > max ? t.slice(0, max).trimEnd() + "…" : t;
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function downloadText(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeFileName(name: string): string {
  return (name || "worldbuilding").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "worldbuilding";
}
