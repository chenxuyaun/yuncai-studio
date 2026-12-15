import { charCount, clip, normalizeSpace, splitParagraphs, splitSentences } from "./text";

export const REFERENCE_CATEGORIES = [
  "世界规则",
  "势力",
  "地点",
  "系统",
  "人物",
  "剧情线",
  "术语",
] as const;
export type ReferenceCategory = (typeof REFERENCE_CATEGORIES)[number];
export type ReferenceFormat = "txt" | "md" | "epub" | "docx" | "json";

export interface ReferenceTerm {
  name: string;
  count: number;
  category: ReferenceCategory;
  basis: string;
}

export interface ReferenceStats {
  chars: number;
  chapters: number;
  dialogueRatio: number;
  avgSentenceLength: number;
  avgParagraphLength: number;
  firstPerson: boolean;
}

export interface ReferenceExcerpt {
  label: string;
  chapter: string;
  text: string;
}

export interface ReferenceProfile {
  analyzedAt: string;
  stats: ReferenceStats;
  tone: string[];
  pacing: string;
  naming: string;
  pov: string;
  terms: ReferenceTerm[];
  rules: string[];
  methods: string[];
  excerpts: ReferenceExcerpt[];
  template: string;
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TEXT_CHARS = 4_000_000;
const SAMPLE_CHARS = 600_000;
const MAX_ZIP_ENTRY_BYTES = 12 * 1024 * 1024;
const MAX_ZIP_TEXT_BUDGET = 32 * 1024 * 1024;

export interface ParsedNovel {
  name: string;
  fileName: string;
  format: ReferenceFormat;
  text: string;
  truncated: boolean;
  /** 按章节切分后的正文；供技法分析按章计算 */
  chapters: { index: number; title: string; content: string }[];
}

export interface Chapter {
  title: string;
  start: number;
  end: number;
}

/* --------------------------------- 文件解析 --------------------------------- */

function formatOf(fileName: string): ReferenceFormat {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (ext === "epub") return "epub";
  if (ext === "docx") return "docx";
  if (ext === "md" || ext === "markdown") return "md";
  if (ext === "json") return "json";
  return "txt";
}

function decodeText(bytes: Uint8Array): string {
  const tryDecode = (label: string) => {
    try {
      return new TextDecoder(label, { fatal: false }).decode(bytes);
    } catch {
      return "";
    }
  };
  const utf8 = tryDecode("utf-8");
  if (!utf8) return "";
  const bad = (utf8.match(/\uFFFD/g) ?? []).length;
  if (bad > Math.max(4, utf8.length * 0.002)) {
    const gb = tryDecode("gb18030");
    if (gb) {
      const gbBad = (gb.match(/\uFFFD/g) ?? []).length;
      if (gbBad < bad) return gb;
    }
  }
  return utf8;
}

function stripMarkdown(text: string): string {
  return text
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```[a-z]*\n?|```/g, ""))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/[*_`~]/g, "");
}

function byLocalName(doc: Document, name: string): Element[] {
  const ns = doc.getElementsByTagNameNS("*", name);
  if (ns.length) return Array.from(ns);
  return Array.from(doc.getElementsByTagName(name));
}

function resolveZipPath(base: string, relative: string): string {
  const decoded = (() => {
    try {
      return decodeURIComponent(relative);
    } catch {
      return relative;
    }
  })();
  const stack = base.split("/");
  stack.pop();
  for (const part of decoded.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return stack.join("/");
}

function htmlToText(html: string): { title: string; text: string } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const heading = doc.querySelector("h1, h2, h3, title")?.textContent?.trim() ?? "";
  doc.querySelectorAll("script, style, nav, svg").forEach((el) => el.remove());
  const blocks = Array.from(doc.body?.querySelectorAll("p, h1, h2, h3, h4, li, blockquote") ?? []);
  let text = "";
  if (blocks.length) {
    text = blocks
      .map((el) => normalizeSpace(el.textContent ?? ""))
      .filter(Boolean)
      .join("\n");
  } else {
    text = normalizeSpace(doc.body?.textContent ?? "");
  }
  return { title: heading, text };
}

function parseEpub(
  files: Record<string, Uint8Array>,
  fallbackName: string,
  readText: (data: Uint8Array) => string,
): { name: string; text: string } {
  const containerRaw = files["META-INF/container.xml"];
  let opfPath = "";
  if (containerRaw) {
    const doc = new DOMParser().parseFromString(readText(containerRaw), "application/xml");
    const rootfile = byLocalName(doc, "rootfile")[0];
    opfPath = rootfile?.getAttribute("full-path") ?? "";
  }
  if (!opfPath || !files[opfPath]) {
    opfPath = Object.keys(files).find((k) => k.toLowerCase().endsWith(".opf")) ?? "";
  }
  if (!opfPath || !files[opfPath]) throw new Error("EPUB 缺少 OPF 文件，可能已损坏。");

  const opf = new DOMParser().parseFromString(readText(files[opfPath]), "application/xml");
  const title =
    byLocalName(opf, "title")[0]?.textContent?.trim() ||
    fallbackName.replace(/\.epub$/i, "");
  const manifest = new Map<string, string>();
  for (const item of byLocalName(opf, "item")) {
    const id = item.getAttribute("id");
    const href = item.getAttribute("href");
    if (id && href) manifest.set(id, href);
  }
  const spineIds = byLocalName(opf, "itemref")
    .map((x) => x.getAttribute("idref"))
    .filter((x): x is string => Boolean(x));
  let hrefs = spineIds.map((id) => manifest.get(id)).filter((x): x is string => Boolean(x));
  if (!hrefs.length) {
    hrefs = Object.keys(files).filter((k) => /\.(x?html?|xml)$/i.test(k) && !k.includes("META-INF"));
  }

  const chapters: string[] = [];
  let total = 0;
  for (const href of hrefs) {
    const path = resolveZipPath(opfPath, href);
    const raw = files[path];
    if (!raw) continue;
    const { title: heading, text } = htmlToText(readText(raw));
    if (!text.trim()) continue;
    chapters.push((heading ? heading + "\n" : "") + text);
    total += text.length;
    if (total > MAX_TEXT_CHARS) break;
  }
  if (!chapters.length) throw new Error("EPUB 中没有找到可读正文。");
  return { name: title, text: chapters.join("\n\n") };
}

function parseDocx(
  files: Record<string, Uint8Array>,
  fallbackName: string,
  readText: (data: Uint8Array) => string,
): { name: string; text: string } {
  const raw = files["word/document.xml"];
  if (!raw) throw new Error("DOCX 缺少 word/document.xml，可能已损坏。");
  const doc = new DOMParser().parseFromString(readText(raw), "application/xml");
  const paragraphs = byLocalName(doc, "p").map((p) => {
    const pieces: string[] = [];
    for (const node of Array.from(p.getElementsByTagNameNS("*", "t"))) pieces.push(node.textContent ?? "");
    for (const br of Array.from(p.getElementsByTagNameNS("*", "br"))) pieces.push(br.getAttribute("w:type") === "page" ? "\n\n" : "\n");
    return normalizeSpace(pieces.join(""));
  });
  let name = fallbackName.replace(/\.docx$/i, "");
  const core = files["docProps/core.xml"];
  if (core) {
    const coreDoc = new DOMParser().parseFromString(readText(core), "application/xml");
    name = byLocalName(coreDoc, "title")[0]?.textContent?.trim() || name;
  }
  const text = paragraphs.filter(Boolean).join("\n");
  if (!text.trim()) throw new Error("DOCX 中没有找到可读正文。");
  return { name, text };
}

export async function parseNovelFile(file: File): Promise<ParsedNovel> {
  if (file.size > MAX_FILE_BYTES) throw new Error("文件超过 20MB。建议先拆成单本或压缩正文后再导入。");
  const format = formatOf(file.name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let name = file.name.replace(/\.[^.]+$/, "");
  let text = "";

  if (format === "epub" || format === "docx") {
    // 仅在导入 EPUB/DOCX 时加载解压库，避免拖慢首屏。
    const { unzipSync, strFromU8 } = await import("fflate");
    let budget = MAX_ZIP_TEXT_BUDGET;
    const files = unzipSync(bytes, {
      filter: (file) => {
        if (file.originalSize > MAX_ZIP_ENTRY_BYTES || file.originalSize > budget) return false;
        const name = file.name.toLowerCase();
        const wanted =
          format === "epub"
            ? /\.(xml|opf|xhtml|html|htm)$/.test(name)
            : name === "word/document.xml" || name === "docprops/core.xml";
        if (!wanted) return false;
        budget -= file.originalSize;
        return true;
      },
    });
    if (format === "epub") {
      const parsed = parseEpub(files, file.name, strFromU8);
      name = parsed.name;
      text = parsed.text;
    } else {
      const parsed = parseDocx(files, file.name, strFromU8);
      name = parsed.name;
      text = parsed.text;
    }
  } else if (format === "json") {
    const raw = decodeText(bytes);
    let data: any;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error("JSON 解析失败：文件不是有效的参考小说 JSON。");
    }
    const chapters = Array.isArray(data)
      ? data
      : Array.isArray(data?.chapters)
        ? data.chapters
        : null;
    if (!chapters) throw new Error("JSON 不是参考小说格式：缺少 chapters 数组。");
    const parts: string[] = [];
    const parsedChapters: { index: number; title: string; content: string }[] = [];
    if (typeof data?.frontMatter === "string" && data.frontMatter.trim()) {
      parts.push(data.frontMatter.trim());
    }
    chapters.forEach((chapter: any, index: number) => {
      if (!chapter || typeof chapter !== "object") return;
      const title =
        typeof chapter.title === "string" && chapter.title.trim()
          ? chapter.title.trim()
          : `第 ${index + 1} 章`;
      const content =
        typeof chapter.content === "string"
          ? chapter.content
          : typeof chapter.text === "string"
            ? chapter.text
            : "";
      if (content.trim()) {
        parts.push(title + "\n" + content.trim());
        parsedChapters.push({
          index: parsedChapters.length + 1,
          title,
          content: content.trim(),
        });
      }
    });
    text = parts.join("\n\n");
    if (typeof data?.name === "string" && data.name.trim()) name = data.name.trim();
  } else {
    text = decodeText(bytes);
    if (format === "md") text = stripMarkdown(text);
  }

  text = text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
  if (charCount(text) < 200) throw new Error("正文太短（少于 200 字），无法作为参考模版。");
  const truncated = text.length > MAX_TEXT_CHARS;
  if (truncated) text = text.slice(0, MAX_TEXT_CHARS);
  const split = splitChapters(text);
  const chapters =
    split.length >= 2
      ? split.map((chapter, index) => ({
          index: index + 1,
          title: chapter.title,
          content: text.slice(chapter.start, chapter.end).trim(),
        }))
      : [{ index: 1, title: name || file.name, content: text }];
  return { name: name.trim() || file.name, fileName: file.name, format, text, truncated, chapters };
}

/* --------------------------------- 章节与统计 -------------------------------- */

export function splitChapters(text: string): Chapter[] {
  const re =
    /^[ \t]*(第[0-9零〇一二两三四五六七八九十百千万亿]+[章回节卷幕篇][^\n]{0,40}|(?:Chapter|CHAPTER)\s+\d+[^\n]{0,40})[ \t]*$/gm;
  const matches: { start: number; title: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) matches.push({ start: m.index, title: m[1].trim() });
  if (matches.length >= 2) {
    return matches.map((x, i) => ({
      title: x.title,
      start: x.start,
      end: i + 1 < matches.length ? matches[i + 1].start : text.length,
    }));
  }
  const chunks: Chapter[] = [];
  let pos = 0;
  let i = 0;
  while (pos < text.length) {
    let end = Math.min(text.length, pos + 24000);
    if (end < text.length) {
      const cut = text.lastIndexOf("\n\n", end);
      if (cut > pos + 8000) end = cut;
    }
    chunks.push({ title: `片段 ${++i}`, start: pos, end });
    pos = end;
  }
  return chunks;
}

function chapterAt(chapters: Chapter[], offset: number): string {
  if (!chapters.length) return "全文";
  if (offset < chapters[0].start) return "卷首";
  let current = chapters[0];
  for (const c of chapters) {
    if (c.start <= offset) current = c;
    else break;
  }
  return current.title;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let i = 0;
  while ((i = haystack.indexOf(needle, i)) >= 0) {
    n++;
    i += needle.length;
  }
  return n;
}

function sampleOf(text: string): string {
  if (text.length <= SAMPLE_CHARS) return text;
  const half = Math.floor(SAMPLE_CHARS / 2);
  return text.slice(0, half) + "\n" + text.slice(-half);
}

function locateInFull(full: string, snippet: string): number {
  const key = snippet.slice(20, 60) || snippet.slice(0, 40);
  const idx = key ? full.indexOf(key) : -1;
  return idx >= 0 ? idx : -1;
}

const TONE_MARKERS: { name: string; words: string[] }[] = [
  { name: "冷峻", words: ["雨", "血", "铁", "灰", "寒", "沉默", "死", "锈", "雾", "冷"] },
  { name: "史诗", words: ["王", "神", "千年", "大陆", "战争", "城邦", "纪元", "帝国"] },
  { name: "悬疑", words: ["秘密", "真相", "失踪", "奇怪", "似乎", "档案", "证据", "隐瞒"] },
  { name: "热血", words: ["怒", "吼", "战意", "杀", "冲", "刀", "拳", "燃"] },
  { name: "诡谲", words: ["梦", "影", "低语", "诡异", "腐", "祭", "咒", "雾"] },
  { name: "明快", words: ["笑", "阳光", "春", "暖", "花", "亮", "歌"] },
  { name: "温情", words: ["母亲", "家", "灯", "饭", "泪", "拥抱", "等"] },
];

const SUFFIXES = [
  // 地点 / 地理
  "城", "港", "国", "州", "洲", "岛", "山", "海", "洋", "湖", "江", "川", "河", "谷", "原", "林", "塔", "殿", "宫", "阁",
  "门", "墙", "桥", "井", "渠", "路", "道", "湾", "滩", "礁", "峰", "岭", "漠", "窟", "洞", "渊", "坛", "台", "楼", "坊",
  "市", "镇", "村", "寨", "堡", "关", "隘", "渡", "驿", "仓", "库", "厂",
  // 势力 / 组织
  "宗", "派", "会", "盟", "族", "军", "团", "局", "司", "院", "府", "教", "帮", "堂", "观", "寺", "庙", "社", "联", "协",
  "署", "厅", "处", "队", "营", "卫", "骑", "氏",
  // 系统 / 规则
  "历", "法", "术", "阵", "诀", "经", "典", "阶", "级", "制", "功", "技", "式", "招", "篇", "律", "规", "仪", "祭", "咒",
  "局", "盘", "图", "谱", "录", "志", "鉴", "册", "契", "约", "誓", "税", "令", "则",
  // 器物 / 术语
  "币", "票", "引", "晶", "矿", "船", "钟", "灯", "鸟", "兽", "鱼", "花", "草", "药", "丹", "酒", "茶", "香", "墨", "纸",
  "笔", "棋", "琴", "鼓", "笛", "铃", "镜", "锁", "钥", "剑", "刀", "枪", "弓", "甲", "盔", "袍", "冠", "佩", "珠", "玉",
  "石", "盐", "铁", "铜", "银", "金", "符", "印", "器", "潮", "雾", "炮", "舟", "车",
];

const SUFFIX_CATEGORY: Record<string, ReferenceCategory> = {};
for (const s of ["城", "港", "国", "州", "洲", "岛", "山", "海", "洋", "湖", "江", "川", "河", "谷", "原", "林", "塔", "殿", "宫", "阁", "门", "墙", "桥", "井", "渠", "路", "道", "湾", "滩", "礁", "峰", "岭", "漠", "窟", "洞", "渊", "坛", "台", "楼", "坊", "市", "镇", "村", "寨", "堡", "关", "隘", "渡", "驿", "仓", "库", "厂"])
  SUFFIX_CATEGORY[s] = "地点";
for (const s of ["宗", "派", "会", "盟", "族", "军", "团", "局", "司", "院", "府", "教", "帮", "堂", "观", "寺", "庙", "社", "联", "协", "署", "厅", "处", "队", "营", "卫", "骑", "氏"])
  SUFFIX_CATEGORY[s] = "势力";
for (const s of ["历", "法", "术", "阵", "诀", "经", "典", "阶", "级", "制", "功", "技", "式", "招", "篇", "律", "规", "仪", "祭", "咒", "盘", "图", "谱", "录", "志", "鉴", "册", "契", "约", "誓", "税", "令", "则"])
  SUFFIX_CATEGORY[s] = "系统";
for (const s of ["币", "票", "引", "晶", "矿", "船", "钟", "灯", "鸟", "兽", "鱼", "花", "草", "药", "丹", "酒", "茶", "香", "墨", "纸", "笔", "棋", "琴", "鼓", "笛", "铃", "镜", "锁", "钥", "剑", "刀", "枪", "弓", "甲", "盔", "袍", "冠", "佩", "珠", "玉", "石", "盐", "铁", "铜", "银", "金", "符", "印", "器", "潮", "雾", "炮", "舟", "车", "局"])
  SUFFIX_CATEGORY[s] = SUFFIX_CATEGORY[s] ?? "术语";

const BAD_START = new Set("的了是在和与有无这那他她它我你你们就都也又很到去说道要会能可被把给让从向对为以于而且或但却只还再最更太些个位名条只座片种层一二三四五六七八九十不没".split(""));
const BAD_BASE = new Set([
  "世界", "时间", "地方", "东西", "事情", "问题", "时候", "自己", "他们", "我们", "你们", "什么", "这个", "那个", "一个",
  "所有", "可以", "没有", "不是", "就是", "这样", "那样", "起来", "出来", "下来", "上来", "过去", "现在", "以后", "以前",
  "同时", "然后", "已经", "还是", "只是", "但是", "因为", "所以", "如果", "虽然", "于是", "并且", "以及", "其中", "一种",
  "这些", "那些", "一切", "任何", "大家", "众人", "人们", "有人", "怎么", "为什么", "哪里", "这里", "那里", "今日", "明日",
  "昨日", "今年", "去年", "明年", "天下", "地方", "心中", "眼中", "手中", "身上", "面前", "身后", "一边", "十分", "非常",
]);

function termCategory(base: string, suffix: string, full: string): ReferenceCategory {
  if (suffix === "门" && /宗|派|教/.test(base)) return "势力";
  if (suffix === "局" && /棋|阵|布/.test(base)) return "术语";
  if (suffix === "会" && /机|社/.test(base)) return "术语";
  if (/之/.test(full)) return "术语";
  return SUFFIX_CATEGORY[suffix] ?? "术语";
}

function validBase(base: string): boolean {
  if (base.length < 2 || base.length > 4) return false;
  if (BAD_BASE.has(base)) return false;
  if (BAD_START.has(base[0])) return false;
  if (/[的了着过吗呢吧啊呀]/.test(base)) return false;
  if (/^[0-9]+$/.test(base)) return false;
  return true;
}

export function extractTerms(sample: string): ReferenceTerm[] {
  const stats = new Map<string, { count: number; suffix: string; basis: string; category: ReferenceCategory }>();
  const termRe = new RegExp(`([\\u4e00-\\u9fa5]{2,4})(${SUFFIXES.join("|")})`, "g");
  let m: RegExpExecArray | null;
  while ((m = termRe.exec(sample))) {
    const full = m[0];
    const base = m[1];
    const suffix = m[2];
    if (!validBase(base)) continue;
    const prev = stats.get(full);
    if (prev) prev.count += 1;
    else
      stats.set(full, {
        count: 1,
        suffix,
        basis: `后缀「${suffix}」`,
        category: termCategory(base, suffix, full),
      });
  }

  const personRe = /([\u4e00-\u9fa5]{2,3})(?=说道|说|道|问道|问|答道|答|笑道|冷笑|点头|摇头|皱眉|看向|伸手|转身|沉声|低声|开口)/g;
  while ((m = personRe.exec(sample))) {
    const name = m[1];
    if (!validBase(name)) continue;
    if (/[说道问答看转伸点摇皱笑冷沉低开]/.test(name)) continue;
    const prev = stats.get(name);
    if (prev) {
      if (prev.category !== "人物") prev.count += 1;
    } else {
      stats.set(name, { count: 1, suffix: "", basis: "对白提示词", category: "人物" });
    }
  }

  const candidates = [...stats.entries()]
    .filter(([, v]) => v.count >= 3)
    .sort((a, b) => b[1].count - a[1].count || b[0].length - a[0].length);

  const kept: [string, { count: number; suffix: string; basis: string; category: ReferenceCategory }][] = [];
  for (const item of candidates) {
    const [name] = item;
    const longer = kept.find(([k]) => k.length > name.length && k.includes(name));
    if (longer && item[1].count <= longer[1].count * 1.25) continue;
    kept.push(item);
    if (kept.length >= 20) break;
  }

  return kept
    .map(([name, v]) => ({ name, count: v.count, category: v.category, basis: v.basis }))
    .sort((a, b) => b.count - a.count);
}

function detectTone(sample: string, chars: number): string[] {
  const scores = TONE_MARKERS.map((marker) => {
    const score = marker.words.reduce((n, w) => n + countOccurrences(sample, w), 0);
    return { name: marker.name, per10k: (score / Math.max(chars, 1)) * 10000 };
  })
    .filter((x) => x.per10k >= 1.4)
    .sort((a, b) => b.per10k - a.per10k);
  return scores.slice(0, 2).map((x) => x.name).concat(scores.length ? [] : ["克制"]);
}

function buildNaming(terms: ReferenceTerm[]): string {
  if (!terms.length) return "未提取到稳定的专名线索，叙述可能以普通名词为主。";
  const lengths = terms.map((t) => t.name.length);
  const avg = lengths.reduce((a, b) => a + b, 0) / lengths.length;
  const suffixCounts = new Map<string, number>();
  for (const t of terms) {
    const suffix = t.basis.startsWith("后缀「") ? t.name.slice(-1) : "";
    if (suffix) suffixCounts.set(suffix, (suffixCounts.get(suffix) ?? 0) + 1);
  }
  const top = [...suffixCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  return `专名以 ${avg.toFixed(1)} 字为主${top.length ? `；高频构词后缀：${top.map(([s, n]) => `「${s}」×${n}`).join("、")}` : ""}。迁移时只保留构词规则，不复制原名。`;
}

export function analyzeNovel(text: string, bookName: string): ReferenceProfile {
  const chapters = splitChapters(text);
  const sample = sampleOf(text);
  const chars = charCount(sample);
  const sentences = splitSentences(sample).filter((s) => s.length <= 300);
  const paragraphList = splitParagraphs(sample);
  const avgSentenceLength = sentences.length
    ? chars / sentences.length
    : 0;
  const avgParagraphLength = paragraphList.length
    ? chars / paragraphList.length
    : 0;
  const quoteMatches = [...sample.matchAll(/[“「『][^”」』]{1,500}[”」』]/g)];
  const dialogueChars = quoteMatches.reduce((n, m) => n + charCount(m[0]), 0);
  const dialogueRatio = chars ? dialogueChars / chars : 0;
  const firstCount = countOccurrences(sample, "我");
  const thirdCount = countOccurrences(sample, "他") + countOccurrences(sample, "她");
  const firstPerson = firstCount >= 20 && firstCount > thirdCount * 1.15;
  const tone = detectTone(sample, chars);
  const terms = extractTerms(sample);

  const chapterAverage = chapters.length ? charCount(text) / chapters.length : charCount(text);
  const pacing =
    dialogueRatio >= 0.28 && avgSentenceLength < 26
      ? "对话驱动，推进较快"
      : avgSentenceLength >= 42
        ? "叙述密度高，节奏偏慢"
        : chapterAverage <= 2600
          ? "短章快切，信息密度高"
          : "叙述与对话均衡";

  const ruleSentences = sentences
    .filter((s) => /必须|禁止|只能|不得|规则|法律|契约|代价|否则|一旦|失效|允许|换算|税|轮值|违者|按|凡/.test(s))
    .filter((s) => s.length >= 12 && s.length <= 120)
    .filter((s, i, arr) => arr.indexOf(s) === i)
    .slice(0, 6)
    .map((s) => clip(s, 110));

  const firstChapterText = chapters.length ? text.slice(chapters[0].start, Math.min(chapters[0].end, chapters[0].start + 1200)) : text.slice(0, 1200);
  const excerpts: ReferenceExcerpt[] = [];
  if (firstChapterText.trim())
    excerpts.push({ label: "开篇语感", chapter: chapters[0]?.title ?? "全文", text: clip(firstChapterText, 520) });
  const longestQuote = quoteMatches.reduce<{ text: string; index: number } | null>((best, match) => {
    if (!best || match[0].length > best.text.length) return { text: match[0], index: match.index ?? 0 };
    return best;
  }, null);
  if (longestQuote) {
    const snippet = clip(sample.slice(Math.max(0, longestQuote.index - 170), longestQuote.index + longestQuote.text.length + 170), 500);
    const at = locateInFull(text, snippet);
    excerpts.push({ label: "对白密度", chapter: at >= 0 ? chapterAt(chapters, at) : "节选", text: snippet });
  }
  if (ruleSentences[0]) {
    const index = sample.indexOf(ruleSentences[0]);
    const snippet = clip(sample.slice(Math.max(0, index - 160), index + ruleSentences[0].length + 160), 460);
    const at = locateInFull(text, snippet);
    excerpts.push({ label: "规则呈现", chapter: at >= 0 ? chapterAt(chapters, at) : "节选", text: snippet });
  }

  const naming = buildNaming(terms);
  const pov = firstPerson ? "第一人称叙述，信息受叙述者视野限制" : "第三人称叙述，可在外视角之间切换";
  const methods = [
    `专名与命名：${naming}`,
    `设定呈现：规则句多落在制度、器物与工序上（提取到 ${ruleSentences.length} 条规则句线索）。迁移时把新设定也落到一个可执行动作上，而不是只写背景说明。`,
    `叙事节奏：${pacing}；对白占比约 ${Math.round(dialogueRatio * 100)}%。对话承担信息释放时，设定更容易被读进去。`,
    `视角约束：${pov}。如果当前项目改用别的视角，需要重新检查“谁知道什么”。`,
    `语感密度：${tone.join("、")}；平均句长约 ${Math.round(avgSentenceLength)} 字。改写时保持相近的句子密度，避免突然变成设定说明书。`,
    `结构：共 ${chapters.length} 章，平均约 ${Math.round(chapterAverage)} 字/章。参考其章节切分方式，而不是照搬剧情。`,
    "使用边界：参考文本是风格与结构样本，不是设定库。专名、地名、组织名和具体情节不得直接进入底稿；任何候选都先进入待确认项。",
  ];

  const template = [
    `# 参考模版 · ${bookName}`,
    "> 由浏览器本地分析生成，只描述方法与语感，不复制原文设定。",
    "",
    "## 一句话判断",
    `${tone.join("、")} / ${pacing} / ${firstPerson ? "第一人称" : "第三人称"}；对白占比约 ${Math.round(dialogueRatio * 100)}%，平均句长约 ${Math.round(avgSentenceLength)} 字。`,
    "",
    "## 命名法",
    naming,
    terms.length ? `高频专名线索：${terms.slice(0, 12).map((t) => t.name).join("、")}（仅用于观察构词，不要照搬）。` : "",
    "",
    "## 结构节奏",
    `共 ${chapters.length} 章，平均约 ${Math.round(chapterAverage)} 字/章。${pacing}。`,
    firstChapterText ? `开篇片段：${clip(normalizeSpace(firstChapterText), 120)}` : "",
    "",
    "## 可借鉴的设定方法",
    ...methods.map((m, i) => `${i + 1}. ${m}`),
    "",
    "## 规则句线索",
    ...(ruleSentences.length ? ruleSentences.map((r) => `- ${r}`) : ["- 未匹配到明显的规则句，可参考其叙述密度与对白比例。"]),
    "",
    "## 使用边界",
    "- 只学习结构、语感与设定呈现方式。",
    "- 不把专名、地名、组织名、情节直接写入底稿。",
    "- 任何候选设定都要经过作者确认并锁入底稿。",
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    analyzedAt: new Date().toISOString(),
    stats: {
      chars: charCount(text),
      chapters: chapters.length,
      dialogueRatio,
      avgSentenceLength,
      avgParagraphLength,
      firstPerson,
    },
    tone,
    pacing,
    naming,
    pov,
    terms,
    rules: ruleSentences,
    methods,
    excerpts,
    template,
  };
}

export function profileForPrompt(name: string, profile: ReferenceProfile, maxChars = 3000): string {
  const text = [
    `参考模版：${name}`,
    `语感：${profile.tone.join("、")}；${profile.pacing}；${profile.pov}；对白占比 ${Math.round(profile.stats.dialogueRatio * 100)}%。`,
    `命名法：${profile.naming}`,
    `可借鉴方法：${profile.methods.slice(0, 4).join(" ")}`,
    profile.excerpts.length
      ? `节选（只学语感，不抄内容）：\n${profile.excerpts.map((e) => `【${e.label}·${e.chapter}】${e.text}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  return clip(text, maxChars);
}

export interface LocalCandidate {
  title: string;
  body: string;
  options: string[];
}

/** 本地模式：从参考模版派生 3 条待补全候选，只给方向，不替作者写死。 */
export function candidatesFromReference(project: { name: string; pitch: string }, profile: ReferenceProfile): LocalCandidate[] {
  const pitch = clip(project.pitch, 36) || project.name;
  const categoryCount = new Map<ReferenceCategory, number>();
  for (const t of profile.terms) categoryCount.set(t.category, (categoryCount.get(t.category) ?? 0) + 1);
  const topCategory = [...categoryCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "地点";
  const style = `参考模版：${profile.tone.join("、")}；${profile.pacing}；命名法：${clip(profile.naming, 60)}`;
  const options = [style, "只借结构与语感，专名与情节全部替换"];

  return [
    {
      title: `候选：把「${clip(pitch, 16)}」落成一条可执行规则`,
      body: [
        `参考模版显示，设定更容易被读进去的方式是“制度/器物承载规则”，而不是旁白解释。`,
        `请补全这条设定：`,
        `因为：……（外部前提）`,
        `所以：……（谁的行为被改变）`,
        `适用范围：……`,
        `失效条件：……`,
        `反例：……`,
      ].join("\n"),
      options,
    },
    {
      title: `候选：给核心势力补一条资源约束`,
      body: [
        `参考模版中「${topCategory}」类专名最密集，但这里只借结构。`,
        `你的核心势力最缺什么资源？谁控制它？`,
        `建议写成：该势力必须通过……换取……，一旦……就会失去……。`,
        `请同时写明：谁能否决它的决定、违规由谁执行惩罚。`,
      ].join("\n"),
      options,
    },
    {
      title: "候选：为核心地点补一条地理限制",
      body: [
        `参考模版的节奏是「${profile.pacing}」。把地点限制写成可感知的日常动作，而不是地图说明。`,
        `建议补全：这里的人因为……，每天必须……；一旦……，哪条路/哪种生计会先失效？`,
        `再写一个“看起来适用、其实不适用”的反例。`,
      ].join("\n"),
      options,
    },
  ];
}

export function referenceSummary(profile: ReferenceProfile): string {
  return `${profile.stats.chapters} 章 · ${Math.round(profile.stats.chars / 1000)}k 字 · ${profile.tone.join("、")} · 对白 ${Math.round(profile.stats.dialogueRatio * 100)}%`;
}

export function exportProfileMarkdown(profile: ReferenceProfile, name: string): string {
  return profile.template || `# 参考模版 · ${name}\n\n尚未完成分析。`;
}
