/**
 * 微信公众号（个人订阅号）+ 小红书运营数据解析器：
 * 1. 优先走确定性 CSV / TSV（含网页表格 innerText 保留的制表符）解析，0 延迟、0 幻觉；
 * 2. 针对小红书卡片流或公众号单篇详情页等非表格页面文本，自动走严格「只抽取原文数字、禁止编造」的 LLM 兜底解析；
 * 3. 提供只读的候选作品相似度提示（suggestedDeck），绝不自动篡改或静默绑定作品归属（deckId 恒为 null，等用户确认）。
 */
import { chatComplete } from "../../lib/api-chat";
import { detectEditorialContentKind } from "../editorial-studio/editorial-planner";
import type { EditorialDeck } from "../editorial-studio/editorial-types";
import type {
  OpsAnalyticsRecord,
  OpsCandidateDeckMatch,
  OpsContentKind,
  OpsEntrySource,
  OpsParsePreviewItem,
  OpsPlatform,
} from "./ops-analytics-types";

type NumericFieldKey =
  | "views"
  | "likes"
  | "favorites"
  | "comments"
  | "shares"
  | "newFollowers"
  | "deliveries"
  | "readCompleteRatePct"
  | "wowReads"
  | "highlights"
  | "impressions"
  | "coverCtrPct"
  | "avgWatchSec";

type ColumnKey = "title" | "publishedDate" | "platform" | "handrawStyleId" | "readerFeedbackNote" | NumericFieldKey;

const HEADER_ALIASES: Array<{ key: ColumnKey; patterns: RegExp[] }> = [
  { key: "title", patterns: [/^(图文|文章|内容|笔记|作品)?(标题|名称|基础信息|基本信息)$/i, /^title$/i, /^篇名$/] },
  { key: "publishedDate", patterns: [/^(首次|初次|最近)?(发布|发表|群发|统计|创建)?(日期|时间)$/i, /^date$/i, /^published/i] },
  { key: "platform", patterns: [/^(发布)?平台$/i, /^platform$/i, /^渠道$/] },
  { key: "handrawStyleId", patterns: [/^(画风|风格|handraw).*?(id|编号)?$/i, /^style_?id$/i] },
  { key: "readerFeedbackNote", patterns: [/^(复盘|备注|读者反馈|笔记备注)$/i, /^note$/i] },
  { key: "deliveries", patterns: [/^送达(人数|次数|量)?$/i, /^deliver/i] },
  { key: "impressions", patterns: [/^曝光(量|次数|数)?$/i, /^impressions?$/i] },
  { key: "coverCtrPct", patterns: [/^(封面)?点击率$/i, /^ctr$/i, /^cover_?ctr/i] },
  { key: "readCompleteRatePct", patterns: [/^(阅读)?完[成读]率$/i, /^阅读完成比例$/, /^read_?complete/i, /^完播率$/] },
  { key: "views", patterns: [/^(总)?(阅读|观看|浏览|播放)(人数|次数|量|数)?$/i, /^小眼睛$/, /^views?$/i, /^reads?$/i] },
  { key: "likes", patterns: [/^点赞(人数|次数|量|数)?$/i, /^赞$/, /^likes?$/i] },
  { key: "wowReads", patterns: [/^(在看|推荐|好看)(人数|次数|量|数)?$/i, /^wow/i] },
  { key: "favorites", patterns: [/^收藏(人数|次数|量|数)?$/i, /^favorites?$/i, /^saves?$/i] },
  { key: "shares", patterns: [/^(分享|转发)(人数|次数|量|数)?$/i, /^shares?$/i] },
  { key: "comments", patterns: [/^(评论|留言)(人数|次数|量|数)?$/i, /^comments?$/i] },
  { key: "highlights", patterns: [/^划线(人数|次数|量|数)?$/i, /^highlights?$/i] },
  { key: "newFollowers", patterns: [/^(阅读后|净增|新增|笔记)?(关注|涨粉)(人数|数|量)?$/i, /^new_?followers?$/i, /^followers?$/i] },
  { key: "avgWatchSec", patterns: [/^(平均|人均)(观看|停留|阅读)时长/i, /^观看时长$/i, /^avg_?watch/i] },
];

export function detectPlatformFromHints(url?: string, text?: string): OpsPlatform | null {
  const u = (url || "").toLowerCase();
  if (u.includes("mp.weixin.qq.com") || u.includes("weixin.qq.com")) return "wechat";
  if (u.includes("xiaohongshu.com") || u.includes("xhslink.com")) return "xhs";

  const t = text || "";
  const wechatScore =
    (/完读率|阅读完成率/.test(t) ? 2 : 0) +
    (/送达人数|送达次数/.test(t) ? 2 : 0) +
    (/在看|推荐|划线|公众号|群发|留言/.test(t) ? 2 : 0) +
    (/阅读后关注/.test(t) ? 2 : 0);
  const xhsScore =
    (/封面点击率/.test(t) ? 3 : 0) +
    (/曝光量|曝光/.test(t) ? 2 : 0) +
    (/小红书|笔记分析|小眼睛|笔记涨粉|平均观看时长/.test(t) ? 2 : 0);

  if (wechatScore > xhsScore && wechatScore >= 2) return "wechat";
  if (xhsScore > wechatScore && xhsScore >= 2) return "xhs";
  return null;
}

export function parseFlexibleNumber(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : undefined;
  }
  const s = String(raw ?? "").trim();
  if (!s || /^[-—–/]+$/.test(s) || /^(暂无|无|n\/a|null|undefined)$/i.test(s)) {
    return undefined;
  }
  const cleaned = s.replace(/,/g, "").replace(/\s+/g, "");
  const wanMatch = cleaned.match(/^(\d+(?:\.\d+)?)(?:万|w)$/i);
  if (wanMatch) {
    return Math.round(Number(wanMatch[1]) * 10000);
  }
  const qianMatch = cleaned.match(/^(\d+(?:\.\d+)?)(?:千|k)$/i);
  if (qianMatch) {
    return Math.round(Number(qianMatch[1]) * 1000);
  }
  const numMatch = cleaned.match(/^(\d+(?:\.\d+)?)/);
  if (!numMatch) return undefined;
  const val = Number(numMatch[1]);
  return Number.isFinite(val) && val >= 0 ? val : undefined;
}

export function parsePercentNumber(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return undefined;
    return raw <= 1 && raw > 0 ? Math.round(raw * 10000) / 100 : Math.min(100, Math.round(raw * 100) / 100);
  }
  const s = String(raw ?? "").trim();
  if (!s || /^[-—–/]+$/.test(s)) return undefined;
  const hasPct = s.includes("%") || s.includes("％");
  const m = s.replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
  if (!m) return undefined;
  let val = Number(m[1]);
  if (!Number.isFinite(val) || val < 0) return undefined;
  if (!hasPct && /^0\.\d+$/.test(m[1]) && val > 0 && val <= 1) {
    val = val * 100;
  }
  return Math.min(100, Math.round(val * 100) / 100);
}

export function parseDurationSeconds(raw: unknown): number | undefined {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : undefined;
  }
  const s = String(raw ?? "").trim();
  if (!s || /^[-—–/]+$/.test(s)) return undefined;
  const mmss = s.match(/^(\d{1,2}):(\d{1,2})$/);
  if (mmss) return Number(mmss[1]) * 60 + Number(mmss[2]);
  const zhMinSec = s.match(/(\d+(?:\.\d+)?)\s*分(?:钟)?\s*(?:(\d+(?:\.\d+)?)\s*秒?)?/);
  if (zhMinSec) {
    return Math.round(Number(zhMinSec[1]) * 60 + Number(zhMinSec[2] || 0));
  }
  const sec = s.match(/(\d+(?:\.\d+)?)\s*(?:秒|s|sec)?$/i);
  if (sec) return Math.round(Number(sec[1]));
  return undefined;
}

export function normalizeDateString(raw: unknown): string | undefined {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const m = String(raw.getMonth() + 1).padStart(2, "0");
    const d = String(raw.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  const iso = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  }
  const monthDay = s.match(/^(\d{1,2})[-/.月](\d{1,2})日?(?:\s+\d{1,2}:\d{2})?$/);
  if (monthDay) {
    const year = new Date().getFullYear();
    return `${year}-${monthDay[1].padStart(2, "0")}-${monthDay[2].padStart(2, "0")}`;
  }
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) {
    return `${compact[1]}-${compact[2]}-${compact[3]}`;
  }
  return undefined;
}

function splitDelimitedLine(line: string, delimiter: "\t" | ","): string[] {
  if (delimiter === "\t") {
    return line.split("\t").map((cell) => cell.trim());
  }
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function mapHeaderCell(rawHeader: string): ColumnKey | null {
  const cleaned = rawHeader
    .replace(/^\uFEFF/, "")
    .replace(/[（(][^）)]*[）)]/g, "")
    .replace(/\s+/g, "")
    .trim();
  if (!cleaned) return null;
  for (const entry of HEADER_ALIASES) {
    if (entry.patterns.some((re) => re.test(cleaned))) {
      return entry.key;
    }
  }
  return null;
}

function parsePlatformValue(raw: string, fallback: OpsPlatform): OpsPlatform {
  const low = raw.toLowerCase();
  if (/微信|公众号|wechat|wx/.test(low)) return "wechat";
  if (/小红书|xhs|rednote/.test(low)) return "xhs";
  return fallback;
}

function hasAnyMetric(draft: Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt">): boolean {
  return (
    draft.views !== undefined ||
    draft.impressions !== undefined ||
    draft.deliveries !== undefined ||
    draft.likes !== undefined ||
    draft.favorites !== undefined ||
    draft.shares !== undefined ||
    draft.comments !== undefined ||
    draft.newFollowers !== undefined ||
    draft.readCompleteRatePct !== undefined ||
    draft.coverCtrPct !== undefined
  );
}

function finalizeDraft(
  draft: Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt">,
): Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt"> {
  const next = { ...draft, deckId: null as null };
  // 微信公众号不使用 avgWatchSec，防止粘贴文本/AI 误填时长字段
  if (next.platform === "wechat") {
    next.avgWatchSec = undefined;
  }
  // 确定性推导小红书封面点击率（仅当曝光与观看均真实存在且未填点击率时）
  if (
    next.platform === "xhs" &&
    next.coverCtrPct === undefined &&
    next.impressions !== undefined &&
    next.impressions > 0 &&
    next.views !== undefined
  ) {
    next.coverCtrPct = Math.min(100, Math.round((next.views / next.impressions) * 1000) / 10);
  }
  if (!next.contentKind) {
    next.contentKind = detectEditorialContentKind(next.title) as OpsContentKind;
  }
  return next;
}

/**
 * 通用二维表格矩阵解析器（同时服务 Excel `.xlsx` 的 `readSheet()` 行数据与 CSV/TSV 文本拆分行）。
 */
export function parseAnalyticsMatrix(
  rows: unknown[][],
  options?: {
    platformHint?: OpsPlatform | "auto";
    source?: OpsEntrySource;
    sourceUrl?: string;
    contextText?: string;
  },
): Array<Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt">> {
  const normalizedRows = rows
    .map((r) => r.map((cell) => (cell instanceof Date ? cell : String(cell ?? "").trim())))
    .filter((r) => r.some((cell) => cell instanceof Date || String(cell).length > 0));
  if (normalizedRows.length < 2) return [];

  let headerRowIdx = -1;
  let columnMap: Array<ColumnKey | null> = [];
  for (let i = 0; i < Math.min(normalizedRows.length - 1, 25); i += 1) {
    const cells = normalizedRows[i].map((c) => (c instanceof Date ? "" : String(c)));
    if (cells.length < 2) continue;
    const mapped = cells.map(mapHeaderCell);
    const recognizedCount = mapped.filter(Boolean).length;
    const hasTitle = mapped.includes("title");
    if ((hasTitle && recognizedCount >= 2) || recognizedCount >= 3) {
      headerRowIdx = i;
      columnMap = mapped;
      break;
    }
  }
  if (headerRowIdx < 0) return [];

  const headerLineText = normalizedRows[headerRowIdx].map((c) => String(c)).join(" ");
  const resolvedPlatform: OpsPlatform =
    options?.platformHint && options.platformHint !== "auto"
      ? options.platformHint
      : detectPlatformFromHints(options?.sourceUrl, `${headerLineText}\n${options?.contextText ?? ""}`) ?? "wechat";

  const results: Array<Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt">> = [];

  for (let i = headerRowIdx + 1; i < normalizedRows.length; i += 1) {
    const cells = normalizedRows[i];
    if (cells.length < 2) continue;

    const draft: Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt"> = {
      platform: resolvedPlatform,
      title: "",
      source: options?.source ?? "csv-import",
      sourceUrl: options?.sourceUrl,
      deckId: null,
    };

    for (let c = 0; c < columnMap.length && c < cells.length; c += 1) {
      const key = columnMap[c];
      const cell = cells[c];
      const cellStr = cell instanceof Date ? "" : String(cell ?? "").trim();
      if (!key || (!(cell instanceof Date) && !cellStr)) continue;

      switch (key) {
        case "title":
          if (!draft.title) {
            let cleanTitle = cellStr.replace(/^["'《]+|["'》]+$/g, "").trim();
            const pubMatch = cleanTitle.match(
              /\s*发布于\s*(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}(?:\s+\d{1,2}:\d{2})?)\s*$/,
            );
            if (pubMatch) {
              draft.publishedDate = normalizeDateString(pubMatch[1]) ?? draft.publishedDate;
              cleanTitle = cleanTitle.slice(0, pubMatch.index).trim();
            }
            draft.title = cleanTitle;
          }
          break;
        case "publishedDate":
          draft.publishedDate = normalizeDateString(cell) ?? draft.publishedDate;
          break;
        case "platform":
          draft.platform = parsePlatformValue(cellStr, resolvedPlatform);
          break;
        case "handrawStyleId":
          draft.handrawStyleId = cellStr.toUpperCase().trim();
          break;
        case "readerFeedbackNote":
          draft.readerFeedbackNote = cellStr;
          break;
        case "readCompleteRatePct":
          draft.readCompleteRatePct = parsePercentNumber(cellStr) ?? draft.readCompleteRatePct;
          break;
        case "coverCtrPct":
          draft.coverCtrPct = parsePercentNumber(cellStr) ?? draft.coverCtrPct;
          break;
        case "avgWatchSec":
          draft.avgWatchSec = parseDurationSeconds(cellStr) ?? draft.avgWatchSec;
          break;
        default: {
          const num = parseFlexibleNumber(cellStr);
          if (num !== undefined) {
            // 若同时存在「阅读人数」和「阅读次数」等同名映射列，优先保留更大/更完整的值
            const prev = draft[key];
            draft[key] = prev !== undefined ? Math.max(prev, num) : num;
          }
        }
      }
    }

    if (!draft.title || /^(合计|总计|汇总|平均值|均值|total|summary)$/i.test(draft.title)) {
      continue;
    }
    if (!hasAnyMetric(draft)) continue;

    results.push(finalizeDraft(draft));
  }

  return results;
}

/**
 * 确定性解析 CSV / TSV 表格（兼容微信公众号后台导出、壹伴导出、小红书复制表格、以及 DOM <table> TSV）。
 */
export function parseAnalyticsCsvOrTable(
  rawText: string,
  options?: {
    platformHint?: OpsPlatform | "auto";
    source?: OpsEntrySource;
    sourceUrl?: string;
  },
): Array<Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt">> {
  const cleanText = (rawText || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  if (!cleanText) return [];

  const lines = cleanText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const tabLines = lines.filter((l) => l.includes("\t")).length;
  const commaLines = lines.filter((l) => l.includes(",")).length;
  const delimiter: "\t" | "," | null =
    tabLines >= 2 ? "\t" : commaLines >= 2 ? "," : null;
  if (!delimiter) return [];

  const matrix = lines.map((line) => splitDelimitedLine(line, delimiter));
  return parseAnalyticsMatrix(matrix, {
    ...options,
    contextText: cleanText.slice(0, 800),
  });
}

const LABELED_TOKEN_RE =
  /(总阅读人数|总阅读次数|阅读人数|阅读次数|阅读|观看量|观看|小眼睛|点赞|赞|收藏|分享|转发|在看|推荐|好看|评论|留言|完读率|阅读完成率|曝光量|曝光|封面点击率|点击率|阅读后关注|净增关注|新增关注|笔记涨粉|涨粉|送达人数|送达)\s*[:：]?\s*(\d+(?:,\d{3})*(?:\.\d+)?(?:万|w|千|k|%|％)?|-+|—+)/gi;

const CHROME_LINE_RE =
  /^(发表记录|已发表|群发记录|内容分析|笔记分析|笔记管理|全部|图文|视频|原文|详情|编辑|删除|查看详情|更多|群发|已群发|定时|草稿箱|数据统计|上一页|下一页|首页|跳转|确定|取消|原创|未声明原创|合集)$/i;

/**
 * 确定性解析多行卡片文本（如微信公众号「发表记录」直接 Ctrl+C 粘贴的换行列表）：
 * 在无表头的情况下，从每篇卡片中精确提取带标签的数字与日期，0 延迟且绝不丢字段。
 */
export function parseLabeledCreatorCards(
  rawText: string,
  options?: {
    platformHint?: OpsPlatform | "auto";
    source?: OpsEntrySource;
    sourceUrl?: string;
  },
): Array<Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt">> {
  const clean = (rawText || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const lines = clean.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return [];

  const platform: OpsPlatform =
    options?.platformHint && options.platformHint !== "auto"
      ? options.platformHint
      : detectPlatformFromHints(options?.sourceUrl, clean) ?? "wechat";

  type CardDraft = Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt">;
  const results: CardDraft[] = [];
  let current: CardDraft | null = null;
  let pendingDate: string | undefined;

  const flush = () => {
    if (current && current.title && hasAnyMetric(current)) {
      results.push(finalizeDraft(current));
    }
    current = null;
  };

  for (const line of lines) {
    if (CHROME_LINE_RE.test(line)) continue;

    // 匹配日期行
    const maybeDate =
      !/^(阅读|观看|点赞|收藏|分享|转发|在看|推荐|评论|留言|曝光)/.test(line) &&
      line.length <= 28
        ? normalizeDateString(line)
        : undefined;
    if (maybeDate) {
      if (current && !hasAnyMetric(current)) {
        current.publishedDate = maybeDate;
      } else {
        pendingDate = maybeDate;
      }
      continue;
    }

    // 匹配带标签的指标行（如 "阅读 49  点赞 2  推荐 1  分享 3  留言 0"）
    const matches = [...line.matchAll(LABELED_TOKEN_RE)];
    const strippedResidual = line
      .replace(LABELED_TOKEN_RE, "")
      .replace(/[\s·|/,，、\-—]+/g, "")
      .trim();

    if (matches.length > 0 && strippedResidual.length <= 4) {
      if (!current) continue;
      for (const m of matches) {
        const keyLabel = m[1];
        const rawVal = m[2];
        if (/完读率|阅读完成率/.test(keyLabel)) {
          current.readCompleteRatePct = parsePercentNumber(rawVal) ?? current.readCompleteRatePct;
        } else if (/点击率/.test(keyLabel)) {
          current.coverCtrPct = parsePercentNumber(rawVal) ?? current.coverCtrPct;
        } else if (/曝光/.test(keyLabel)) {
          current.impressions = parseFlexibleNumber(rawVal) ?? current.impressions;
        } else if (/送达/.test(keyLabel)) {
          current.deliveries = parseFlexibleNumber(rawVal) ?? current.deliveries;
        } else if (/在看|推荐|好看/.test(keyLabel)) {
          current.wowReads = parseFlexibleNumber(rawVal) ?? current.wowReads;
        } else if (/点赞|^赞$/.test(keyLabel)) {
          current.likes = parseFlexibleNumber(rawVal) ?? current.likes;
        } else if (/收藏/.test(keyLabel)) {
          current.favorites = parseFlexibleNumber(rawVal) ?? current.favorites;
        } else if (/分享|转发/.test(keyLabel)) {
          current.shares = parseFlexibleNumber(rawVal) ?? current.shares;
        } else if (/评论|留言/.test(keyLabel)) {
          current.comments = parseFlexibleNumber(rawVal) ?? current.comments;
        } else if (/关注|涨粉/.test(keyLabel)) {
          current.newFollowers = parseFlexibleNumber(rawVal) ?? current.newFollowers;
        } else if (/阅读|观看|浏览|小眼睛/.test(keyLabel)) {
          const val = parseFlexibleNumber(rawVal);
          if (val !== undefined) {
            current.views = current.views !== undefined ? Math.max(current.views, val) : val;
          }
        }
      }
      continue;
    }

    // 普通标题行：如果上一条已有指标则先收口，再开新卡片
    if (line.length >= 2 && line.length <= 90 && !/^\d+$/.test(line)) {
      if (current && hasAnyMetric(current)) {
        flush();
      }
      if (!current) {
        current = {
          platform,
          title: line.replace(/^["'《]+|["'》]+$/g, "").trim(),
          publishedDate: pendingDate,
          source: options?.source ?? "paste-import",
          sourceUrl: options?.sourceUrl,
          deckId: null,
        };
        pendingDate = undefined;
      }
    }
  }
  flush();

  return results;
}

function extractJsonArray(raw: string): string | null {
  const cleaned = raw.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  return cleaned.slice(start, end + 1);
}

/**
 * 直接从解析出的 Excel 二维表行生成预览条目（零大模型等待）。
 */
export function extractAnalyticsFromSheetRows(params: {
  rows: unknown[][];
  platformHint?: OpsPlatform | "auto";
  decks?: EditorialDeck[];
}): {
  items: OpsParsePreviewItem[];
  method: "deterministic" | "none";
  detectedPlatform: OpsPlatform;
} {
  const drafts = parseAnalyticsMatrix(params.rows, {
    platformHint: params.platformHint ?? "auto",
    source: "csv-import",
  });
  const decks = params.decks ?? [];
  return {
    items: drafts.map((draft) => ({
      draft,
      suggestedDeck: suggestCandidateDeckForRecord(draft.title, decks),
    })),
    method: drafts.length > 0 ? "deterministic" : "none",
    detectedPlatform: drafts[0]?.platform ?? (params.platformHint !== "auto" && params.platformHint ? params.platformHint : "wechat"),
  };
}

/**
 * 综合解析入口：先尝试确定性表格解析；再尝试多行带标签卡片解析；
 * 仅当为不规则后台文本（如无标签纯数字流）时，才走严格防幻觉 LLM 抽取。
 */
export async function extractAnalyticsFromPageOrPaste(params: {
  rawText: string;
  platformHint?: OpsPlatform | "auto";
  source: OpsEntrySource;
  sourceUrl?: string;
  decks?: EditorialDeck[];
  allowLlmFallback?: boolean;
}): Promise<{
  items: OpsParsePreviewItem[];
  method: "deterministic" | "llm" | "none";
  detectedPlatform: OpsPlatform;
}> {
  const { rawText, platformHint = "auto", source, sourceUrl, decks = [], allowLlmFallback = true } = params;
  const detectedPlatform: OpsPlatform =
    platformHint !== "auto"
      ? platformHint
      : detectPlatformFromHints(sourceUrl, rawText) ?? "wechat";

  const deterministicRows = parseAnalyticsCsvOrTable(rawText, {
    platformHint,
    source,
    sourceUrl,
  });

  if (deterministicRows.length > 0) {
    return {
      items: deterministicRows.map((draft) => ({
        draft,
        suggestedDeck: suggestCandidateDeckForRecord(draft.title, decks),
      })),
      method: "deterministic",
      detectedPlatform: deterministicRows[0].platform,
    };
  }

  const cardRows = parseLabeledCreatorCards(rawText, {
    platformHint,
    source,
    sourceUrl,
  });

  if (cardRows.length > 0) {
    return {
      items: cardRows.map((draft) => ({
        draft,
        suggestedDeck: suggestCandidateDeckForRecord(draft.title, decks),
      })),
      method: "deterministic",
      detectedPlatform: cardRows[0].platform,
    };
  }

  if (!allowLlmFallback || !rawText.trim()) {
    return { items: [], method: "none", detectedPlatform };
  }

  const sys = [
    "你是严格的社媒后台运营数据提取器，专门从微信公众号后台或小红书创作者中心的页面文本中提取单篇图文/笔记数据。",
    "【铁律】：",
    "1. 只提取原文中明确出现的文章/笔记标题与数字指标，绝不猜测、推算或编造任何未出现的字段；缺失的字段不要输出或设为 null。",
    "2. 忽略导航菜单、侧边栏、账号总览汇总卡片，只提取具体单篇内容的数据行。",
    "3. 只输出严格 JSON 数组，不要解释文字。",
    "每个对象格式：",
    '{"platform":"wechat|xhs","title":"文章或笔记标题","publishedDate":"YYYY-MM-DD或null","views":数字或null,"impressions":数字或null,"coverCtrPct":0到100数字或null,"deliveries":数字或null,"readCompleteRatePct":0到100数字或null,"likes":数字或null,"favorites":数字或null,"comments":数字或null,"shares":数字或null,"wowReads":数字或null,"highlights":数字或null,"newFollowers":数字或null,"avgWatchSec":秒数或null}',
  ].join("\n");

  const user = [
    `目标平台线索：${detectedPlatform === "wechat" ? "微信公众号" : "小红书"}`,
    sourceUrl ? `来源网址：${sourceUrl}` : "",
    "以下是用户当前可见页面或粘贴的原始文本，请严格提取单篇运营数据 JSON 数组（如果文本中没有任何单篇运营数据，返回 []）：",
    rawText.slice(0, 18000),
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const reply = await chatComplete(user, sys, { tier: "fast", temperature: 0 });
    const jsonArr = reply?.text ? extractJsonArray(reply.text) : null;
    if (!jsonArr) {
      return { items: [], method: "none", detectedPlatform };
    }
    const parsed = JSON.parse(jsonArr);
    if (!Array.isArray(parsed)) {
      return { items: [], method: "none", detectedPlatform };
    }

    const drafts: Array<Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt">> = [];
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const title = String(r.title ?? "").trim();
      if (!title) continue;

      const draft: Omit<OpsAnalyticsRecord, "id" | "recordedAt" | "updatedAt"> = {
        platform:
          r.platform === "xhs" || r.platform === "wechat"
            ? r.platform
            : detectedPlatform,
        title,
        publishedDate: normalizeDateString(r.publishedDate),
        source,
        sourceUrl,
        deckId: null,
        views: parseFlexibleNumber(r.views),
        impressions: parseFlexibleNumber(r.impressions),
        coverCtrPct: parsePercentNumber(r.coverCtrPct),
        deliveries: parseFlexibleNumber(r.deliveries),
        readCompleteRatePct: parsePercentNumber(r.readCompleteRatePct),
        likes: parseFlexibleNumber(r.likes),
        favorites: parseFlexibleNumber(r.favorites),
        comments: parseFlexibleNumber(r.comments),
        shares: parseFlexibleNumber(r.shares),
        wowReads: parseFlexibleNumber(r.wowReads),
        highlights: parseFlexibleNumber(r.highlights),
        newFollowers: parseFlexibleNumber(r.newFollowers),
        avgWatchSec: parseDurationSeconds(r.avgWatchSec),
      };

      if (!hasAnyMetric(draft)) continue;
      drafts.push(finalizeDraft(draft));
    }

    return {
      items: drafts.map((draft) => ({
        draft,
        suggestedDeck: suggestCandidateDeckForRecord(draft.title, decks),
      })),
      method: drafts.length > 0 ? "llm" : "none",
      detectedPlatform: drafts[0]?.platform ?? detectedPlatform,
    };
  } catch {
    return { items: [], method: "none", detectedPlatform };
  }
}

function toCharBigrams(input: string): Set<string> {
  const clean = input.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
  const out = new Set<string>();
  if (clean.length <= 2) {
    if (clean) out.add(clean);
    return out;
  }
  for (let i = 0; i < clean.length - 1; i += 1) {
    out.add(clean.slice(i, i + 2));
  }
  return out;
}

/**
 * 计算候选图文作品相似度（只用于 UI 展示「建议关联，请人工确认」提示，严禁静默自动绑定归属）。
 */
export function suggestCandidateDeckForRecord(
  title: string,
  decks: EditorialDeck[],
): OpsCandidateDeckMatch | null {
  if (!title.trim() || decks.length === 0) return null;
  const targetSet = toCharBigrams(title);
  if (targetSet.size === 0) return null;

  let best: OpsCandidateDeckMatch | null = null;
  for (const deck of decks) {
    const deckTitle = (deck.postTitle || deck.topic || "").trim();
    if (!deckTitle) continue;
    const candSet = toCharBigrams(`${deck.postTitle || ""} ${deck.topic || ""}`);
    if (candSet.size === 0) continue;

    let inter = 0;
    for (const bg of targetSet) {
      if (candSet.has(bg)) inter += 1;
    }
    const union = targetSet.size + candSet.size - inter;
    const score = union > 0 ? inter / union : 0;
    if (score >= 0.32 && (!best || score > best.score)) {
      best = {
        deckId: deck.id,
        deckTitle,
        handrawStyleId: deck.handrawStyleId,
        score: Math.round(score * 100) / 100,
      };
    }
  }
  return best;
}
