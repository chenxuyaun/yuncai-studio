import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { readSheet } from "read-excel-file/browser";
import {
  AlertCircle,
  BarChart3,
  Check,
  FileSpreadsheet,
  Link2,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { getStyleResource, handrawImageSrc } from "../../saios/pages/toolkit/handraw/handraw-resources";
import { browserApi } from "../browser/browser-api";
import { listEditorialDecks } from "../editorial-studio/editorial-store";
import type { EditorialDeck } from "../editorial-studio/editorial-types";
import { computeOpsDiagnostics } from "./ops-analytics-analyzer";
import {
  extractAnalyticsFromPageOrPaste,
  extractAnalyticsFromSheetRows,
  parseDurationSeconds,
  parseFlexibleNumber,
  parsePercentNumber,
  suggestCandidateDeckForRecord,
} from "./ops-analytics-parser";
import {
  bindOpsRecordToDeck,
  clearAllOpsRecords,
  deleteOpsRecord,
  listOpsRecords,
  OPS_ANALYTICS_UPDATED_EVENT,
  upsertOpsRecords,
  type OpsUpsertInput,
} from "./ops-analytics-store";
import {
  formatCompactCount,
  formatRecordInlineBadge,
  OPS_CONTENT_KIND_LABELS,
  OPS_PLATFORM_LABELS,
  type OpsAnalyticsRecord,
  type OpsContentKind,
  type OpsParsePreviewItem,
  type OpsPlatform,
} from "./ops-analytics-types";
import {
  BACKDROP_TRANSITION,
  DRAWER_SPRING,
  TACTILE_SPRING,
} from "../utils/tactile-motion";

export interface OpsAnalyticsDrawerProps {
  open: boolean;
  onClose: () => void;
  initialTab?: "overview" | "import" | "manual";
  /** 从某套具体图文作品点「记数据」时传入，显式绑定该作品 */
  preselectedDeck?: EditorialDeck | null;
  /** 从「04 平台发布」点击「读取当前页数据」后传入的待确认预览列表 */
  incomingPreview?: {
    items: OpsParsePreviewItem[];
    sourceUrl?: string;
    method: "deterministic" | "llm" | "none";
    rawText?: string;
  } | null;
  onRecordsChanged?: (records: OpsAnalyticsRecord[]) => void;
  onAutoSyncPlatform?: (platform: "xhs" | "wechat") => void;
}

interface PreviewRowState {
  selected: boolean;
  item: OpsParsePreviewItem;
  /** 严格由用户显式勾选/选择，默认 null 绝不静默按标题绑定 */
  boundDeckId: string | null;
  handrawStyleId: string;
}

export function OpsAnalyticsDrawer({
  open,
  onClose,
  initialTab = "overview",
  preselectedDeck = null,
  incomingPreview = null,
  onRecordsChanged,
  onAutoSyncPlatform,
}: OpsAnalyticsDrawerProps) {
  const [tab, setTab] = useState<"overview" | "import" | "manual">(initialTab);
  const [records, setRecords] = useState<OpsAnalyticsRecord[]>([]);
  const [decks, setDecks] = useState<EditorialDeck[]>([]);
  const [platformFilter, setPlatformFilter] = useState<"all" | OpsPlatform>("all");
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [notice, setNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  // 导入 / 粘贴状态
  const [importPlatform, setImportPlatform] = useState<"auto" | OpsPlatform>("auto");
  const [pasteText, setPasteText] = useState("");
  const [parsing, setParsing] = useState(false);
  const [parseMethodLabel, setParseMethodLabel] = useState("");
  const [previewRows, setPreviewRows] = useState<PreviewRowState[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 单篇快录状态
  const [manualPlatform, setManualPlatform] = useState<OpsPlatform>("wechat");
  const [manualDeckId, setManualDeckId] = useState<string>("");
  const [manualTitle, setManualTitle] = useState("");
  const [manualDate, setManualDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [manualStyleId, setManualStyleId] = useState("");
  const [manualKind, setManualKind] = useState<OpsContentKind>("story-news");
  const [manualViews, setManualViews] = useState("");
  const [manualImpressions, setManualImpressions] = useState("");
  const [manualCtr, setManualCtr] = useState("");
  const [manualDeliveries, setManualDeliveries] = useState("");
  const [manualComplete, setManualComplete] = useState("");
  const [manualLikes, setManualLikes] = useState("");
  const [manualFavorites, setManualFavorites] = useState("");
  const [manualComments, setManualComments] = useState("");
  const [manualShares, setManualShares] = useState("");
  const [manualWowReads, setManualWowReads] = useState("");
  const [manualHighlights, setManualHighlights] = useState("");
  const [manualFollowers, setManualFollowers] = useState("");
  const [manualWatchSec, setManualWatchSec] = useState("");
  const [manualNote, setManualNote] = useState("");

  const loadAll = async () => {
    const [r, d] = await Promise.all([listOpsRecords(), listEditorialDecks()]);
    setRecords(r);
    setDecks(d);
    onRecordsChanged?.(r);
  };

  useEffect(() => {
    if (!open) return;
    setNotice("");
    setErrorMsg("");
    void loadAll();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = () => {
      void loadAll();
    };
    window.addEventListener(OPS_ANALYTICS_UPDATED_EVENT, handler);
    return () => window.removeEventListener(OPS_ANALYTICS_UPDATED_EVENT, handler);
  }, [open]);

  // 响应外部打开参数（切换页签 / 预选作品 / 浏览器读取预览）
  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    if (preselectedDeck) {
      setManualDeckId(preselectedDeck.id);
      setManualTitle(preselectedDeck.postTitle || preselectedDeck.topic);
      setManualStyleId(preselectedDeck.handrawStyleId || "");
      setManualDate(new Date().toISOString().slice(0, 10));
    }
    if (incomingPreview) {
      setPreviewRows(
        incomingPreview.items.map((item) => ({
          selected: true,
          item,
          boundDeckId: null,
          handrawStyleId: item.draft.handrawStyleId || "",
        })),
      );
      setParseMethodLabel(
        incomingPreview.method === "deterministic"
          ? "表格精准识别"
          : incomingPreview.method === "llm"
            ? "页面文本 AI 提取（请核对数字）"
            : "当前页未识别到单篇数据行",
      );
      if (incomingPreview.items.length === 0 && incomingPreview.rawText) {
        setPasteText(incomingPreview.rawText.slice(0, 4000));
        setErrorMsg("当前页面未直接识别出单篇指标行，请确认已打开公众号「内容分析」或小红书「笔记分析」页面，或直接粘贴表格文本。");
      } else {
        setErrorMsg("");
      }
    }
  }, [open, initialTab, preselectedDeck, incomingPreview]);

  const diagnostics = useMemo(() => computeOpsDiagnostics(records), [records]);

  const filteredRecords = useMemo(() => {
    if (platformFilter === "all") return records;
    return records.filter((r) => r.platform === platformFilter);
  }, [records, platformFilter]);

  const deckMap = useMemo(() => {
    const m = new Map<string, EditorialDeck>();
    for (const d of decks) m.set(d.id, d);
    return m;
  }, [decks]);

  const handleRunParse = async (raw: string, source: "csv-import" | "paste-import") => {
    const text = raw.trim();
    if (!text) {
      setErrorMsg("请先导入 CSV/TSV 文件，或粘贴公众号/小红书后台的表格文本。");
      return;
    }
    setParsing(true);
    setErrorMsg("");
    setNotice("");
    try {
      const res = await extractAnalyticsFromPageOrPaste({
        rawText: text,
        platformHint: importPlatform,
        source,
        decks,
        allowLlmFallback: true,
      });
      setPreviewRows(
        res.items.map((item) => ({
          selected: true,
          item,
          boundDeckId: null,
          handrawStyleId: item.draft.handrawStyleId || "",
        })),
      );
      setParseMethodLabel(
        res.method === "deterministic"
          ? `确定性表格解析完成（共 ${res.items.length} 条）`
          : res.method === "llm"
            ? `AI 提取完成（共 ${res.items.length} 条，请核对数字后入库）`
            : "未解析出有效数据行",
      );
      if (res.items.length === 0) {
        setErrorMsg("未识别到有效的单篇运营数据。请确保包含「标题」以及阅读/观看/点赞/完读率/点击率等指标列。");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setParsing(false);
    }
  };

  const handleCsvFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setParsing(true);
    setErrorMsg("");
    setNotice("");
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
        let rows: unknown[][];
        if (lower.endsWith(".xls") || browserApi.isDesktopSupported()) {
          if (browserApi.isDesktopSupported()) {
            const buf = new Uint8Array(await file.arrayBuffer());
            let bin = "";
            for (const b of buf) bin += String.fromCharCode(b);
            rows = await browserApi.parseExcelBase64(btoa(bin));
          } else {
            throw new Error("网页预览暂不支持旧版 .xls 二进制格式，请在云章桌面端或另存为 .xlsx 导入");
          }
        } else {
          rows = await readSheet(file);
        }
        const res = extractAnalyticsFromSheetRows({
          rows,
          platformHint: importPlatform,
          decks,
        });
        setPreviewRows(
          res.items.map((item) => ({
            selected: true,
            item,
            boundDeckId: null,
            handrawStyleId: item.draft.handrawStyleId || "",
          })),
        );
        setParseMethodLabel(
          res.items.length > 0
            ? `Excel 秒级解析完成（共 ${res.items.length} 条，0 大模型延迟）`
            : "Excel 中未识别到有效运营数据列",
        );
        if (res.items.length === 0) {
          setErrorMsg("未在 Excel 第一张工作表中找到「标题」与阅读/观看/点赞等指标列，请确认表头。");
        }
        return;
      }
      const text = await file.text();
      setPasteText(text.slice(0, 20000));
      await handleRunParse(text, "csv-import");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "读取文件失败");
    } finally {
      setParsing(false);
    }
  };

  const handleCommitPreview = async () => {
    const chosen = previewRows.filter((row) => row.selected);
    if (chosen.length === 0) {
      setErrorMsg("请至少勾选 1 条数据再入库。");
      return;
    }
    const inputs: OpsUpsertInput[] = chosen.map((row) => {
      const boundDeck = row.boundDeckId ? deckMap.get(row.boundDeckId) : null;
      return {
        ...row.item.draft,
        deckId: row.boundDeckId ?? null,
        handrawStyleId:
          row.handrawStyleId.trim().toUpperCase() ||
          boundDeck?.handrawStyleId ||
          row.item.draft.handrawStyleId ||
          undefined,
      };
    });
    const res = await upsertOpsRecords(inputs);
    setRecords(res.records);
    onRecordsChanged?.(res.records);
    setPreviewRows([]);
    setPasteText("");
    setNotice(`已入库：新增 ${res.addedCount} 条，刷新 ${res.updatedCount} 条真实运营数据`);
    setErrorMsg("");
    setTab("overview");
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) {
      setErrorMsg("请填写文章或笔记标题。");
      return;
    }
    const boundDeck = manualDeckId ? deckMap.get(manualDeckId) : null;
    const views = parseFlexibleNumber(manualViews);
    const impressions = parseFlexibleNumber(manualImpressions);
    let coverCtrPct = parsePercentNumber(manualCtr);
    if (
      manualPlatform === "xhs" &&
      coverCtrPct === undefined &&
      impressions !== undefined &&
      impressions > 0 &&
      views !== undefined
    ) {
      coverCtrPct = Math.min(100, Math.round((views / impressions) * 1000) / 10);
    }

    const input: OpsUpsertInput = {
      platform: manualPlatform,
      title: manualTitle.trim(),
      publishedDate: manualDate || undefined,
      source: "manual",
      deckId: manualDeckId || null,
      handrawStyleId:
        manualStyleId.trim().toUpperCase() || boundDeck?.handrawStyleId || undefined,
      contentKind: manualKind,
      views,
      likes: parseFlexibleNumber(manualLikes),
      favorites: parseFlexibleNumber(manualFavorites),
      comments: parseFlexibleNumber(manualComments),
      shares: parseFlexibleNumber(manualShares),
      newFollowers: parseFlexibleNumber(manualFollowers),
      deliveries: manualPlatform === "wechat" ? parseFlexibleNumber(manualDeliveries) : undefined,
      readCompleteRatePct:
        manualPlatform === "wechat" ? parsePercentNumber(manualComplete) : undefined,
      wowReads: manualPlatform === "wechat" ? parseFlexibleNumber(manualWowReads) : undefined,
      highlights: manualPlatform === "wechat" ? parseFlexibleNumber(manualHighlights) : undefined,
      impressions: manualPlatform === "xhs" ? impressions : undefined,
      coverCtrPct: manualPlatform === "xhs" ? coverCtrPct : undefined,
      avgWatchSec: manualPlatform === "xhs" ? parseDurationSeconds(manualWatchSec) : undefined,
      readerFeedbackNote: manualNote.trim() || undefined,
    };

    const res = await upsertOpsRecords([input]);
    setRecords(res.records);
    onRecordsChanged?.(res.records);
    setNotice(`已保存「${input.title.slice(0, 18)}」的${OPS_PLATFORM_LABELS[manualPlatform]}复盘数据`);
    setErrorMsg("");
    setManualViews("");
    setManualImpressions("");
    setManualCtr("");
    setManualDeliveries("");
    setManualComplete("");
    setManualLikes("");
    setManualFavorites("");
    setManualComments("");
    setManualShares("");
    setManualWowReads("");
    setManualHighlights("");
    setManualFollowers("");
    setManualWatchSec("");
    setManualNote("");
    setTab("overview");
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={BACKDROP_TRANSITION}
          className="fixed inset-0 z-50 flex justify-end bg-[#17191D]/26 backdrop-blur-[2px]"
          onClick={onClose}
        >
          <motion.div
            initial={{ x: 56, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 56, opacity: 0 }}
            transition={DRAWER_SPRING}
            className="tactile-drawer flex h-full w-full max-w-[780px] flex-col bg-[#F7F5F1] text-[#17191D]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* 顶栏（暖纸空气层级 + 小圆角图标徽章） */}
            <header className="flex items-center justify-between border-b border-black/[0.06] bg-white px-6 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[12px] bg-[#F5F4F1] text-[#17191D]">
                  <BarChart3 className="h-4.5 w-4.5 text-[#FF7545]" />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-[16px] font-bold tracking-[-0.015em]">
                      运营复盘闭环 · 微信公众号 &amp; 小红书
                    </h2>
                    <span className="tabular-nums-strict rounded-full bg-[#F5F4F1] px-2.5 py-0.5 text-[11px] font-medium text-[#6B707B]">
                      共 {records.length} 篇实测
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-[#777B83]">
                    0 爬虫 0 封号风险 · 数据只落本地并自动反哺下一篇选题、标题与画风推荐
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="tactile-press grid h-8 w-8 place-items-center rounded-xl text-[#6B707B] hover:bg-[#F5F4F1] hover:text-[#17191D]"
                aria-label="关闭运营复盘抽屉"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </header>

            {/* 页签栏（共享 layoutId 滑动胶囊） */}
            <div className="flex items-center gap-1.5 border-b border-black/[0.06] bg-white/90 px-6 py-2.5">
              {(
                [
                  { id: "overview", label: "实战诊断与记录", icon: Sparkles },
                  { id: "import", label: "CSV / 粘贴表格导入", icon: FileSpreadsheet },
                  { id: "manual", label: "单篇快录", icon: Plus },
                ] as const
              ).map((item) => {
                const TabIcon = item.icon;
                const activeTab = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={`tactile-press relative inline-flex items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-[12.5px] font-medium ${
                      activeTab
                        ? "text-white"
                        : "text-[#525866] hover:bg-black/[0.04] hover:text-[#17191D]"
                    }`}
                  >
                    {activeTab && (
                      <motion.span
                        layoutId="ops-drawer-tab"
                        transition={TACTILE_SPRING}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 rounded-[10px] bg-[#17191D] shadow-xs"
                      />
                    )}
                    <TabIcon className="relative z-10 h-3.5 w-3.5" />
                    <span className="relative z-10">{item.label}</span>
                    {item.id === "import" && previewRows.length > 0 && (
                      <span className="tabular-nums-strict relative z-10 rounded-full bg-[#FF7545] px-1.5 text-[10px] font-bold text-white">
                        {previewRows.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

        {/* 提示条 */}
        {(notice || errorMsg) && (
          <div className="px-5 pt-3">
            {notice && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800">
                <Check className="h-4 w-4 shrink-0" />
                <span>{notice}</span>
              </div>
            )}
            {errorMsg && (
              <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
          </div>
        )}

        {/* 主内容区 */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {tab === "overview" && (
            <div className="space-y-4">
              {/* 双平台漏斗诊断双卡 */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {[diagnostics.wechat, diagnostics.xhs].map((pf) => (
                  <div
                    key={pf.platform}
                    className="tactile-card rounded-[20px] p-4"
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          pf.platform === "wechat"
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-rose-50 text-rose-700"
                        }`}
                      >
                        {pf.label}
                      </span>
                      <span className="tabular-nums-strict text-[11.5px] text-[#777B83]">{pf.count} 篇实测</span>
                    </div>

                    <div className="tabular-nums-strict mt-3 grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-xl bg-[#FAF8F4] px-2 py-2">
                        <div className="text-[15px] font-bold text-[#17191D]">
                          {pf.count > 0 ? formatCompactCount(pf.avgViews) : "—"}
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-[#777B83]">
                          {pf.platform === "wechat" ? "篇均阅读" : "篇均观看"}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#FAF8F4] px-2 py-2">
                        <div className="text-[15px] font-bold text-[#17191D]">
                          {pf.primaryRatePct !== null ? `${pf.primaryRatePct}%` : "—"}
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-[#777B83]">
                          {pf.primaryRateLabel}
                        </div>
                      </div>
                      <div className="rounded-xl bg-[#FAF8F4] px-2 py-2">
                        <div className="text-[15px] font-bold text-[#17191D]">
                          {pf.secondaryRatePct !== null ? `${pf.secondaryRatePct}%` : "—"}
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-[#777B83]">
                          {pf.secondaryRateLabel}
                        </div>
                      </div>
                    </div>

                    <div className="mt-3 rounded-xl bg-[#FAF8F4] px-3 py-2 text-[11.5px] leading-relaxed">
                      <div className="font-semibold text-[#17191D]">{pf.bottleneckTitle}</div>
                      <p className="mt-0.5 text-[#616672]">{pf.bottleneckAdvice}</p>
                    </div>
                  </div>
                ))}
              </div>

              {/* 高表现 Handraw 画风归因 */}
              {diagnostics.topStyles.length > 0 && (
                <div className="rounded-2xl border border-[#E7E3DA] bg-white p-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[13px] font-semibold text-[#17191D]">
                      实测高表现 Handraw 画风（按已绑定作品自动归因）
                    </h3>
                    <span className="text-[11px] text-[#777B83]">
                      下轮规划会自动参考
                    </span>
                  </div>
                  <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {diagnostics.topStyles.slice(0, 3).map((st, idx) => {
                      const res = getStyleResource(st.handrawStyleId);
                      return (
                        <div
                          key={st.handrawStyleId}
                          className="flex items-center gap-2.5 rounded-xl border border-[#EFECE5] bg-[#FAF8F4] p-2"
                        >
                          {res?.image ? (
                            <img
                              src={handrawImageSrc(res.image)}
                              alt={res.enName}
                              className="h-11 w-11 shrink-0 rounded-lg object-cover"
                            />
                          ) : (
                            <div className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-[#EAE5DC] text-[11px] font-bold">
                              #{idx + 1}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-semibold text-[#17191D]">
                              {res ? `${res.enName} (${st.handrawStyleId})` : st.handrawStyleId}
                            </div>
                            <div className="text-[11px] text-[#777B83]">
                              {st.count} 篇 · 均阅/看 {formatCompactCount(st.avgViews)}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 关键规律摘要（将自动喂给图文工坊规划器） */}
              {diagnostics.keyTakeaways.length > 0 && (
                <div className="rounded-2xl border border-[#E7E3DA] bg-[#FFFDF9] p-3.5">
                  <div className="text-[12px] font-semibold text-[#17191D]">
                    自动注入下轮图文规划的真实规律
                  </div>
                  <ul className="mt-1.5 space-y-1 text-[11.5px] text-[#525866]">
                    {diagnostics.keyTakeaways.map((tip) => (
                      <li key={tip}>• {tip}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 记录列表 */}
              <div className="rounded-2xl border border-[#E7E3DA] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-[#17191D]">
                    已入库运营记录（{filteredRecords.length}）
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    {onAutoSyncPlatform && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onAutoSyncPlatform("xhs");
                          }}
                          className="tactile-press inline-flex items-center gap-1 rounded-lg border border-[#FF7545]/35 bg-[#FF7545]/10 px-2.5 py-1 text-[11px] font-medium text-[#C84A20] hover:bg-[#FF7545]/15"
                        >
                          <Sparkles className="h-3 w-3" />
                          AI 自动拉小红书
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onAutoSyncPlatform("wechat");
                          }}
                          className="tactile-press inline-flex items-center gap-1 rounded-lg border border-emerald-600/30 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100/70"
                        >
                          <Sparkles className="h-3 w-3" />
                          AI 自动拉公众号
                        </button>
                      </>
                    )}
                    {records.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (!confirmClearAll) {
                            setConfirmClearAll(true);
                            window.setTimeout(() => setConfirmClearAll(false), 3200);
                            return;
                          }
                          setConfirmClearAll(false);
                          void clearAllOpsRecords().then((next) => {
                            setRecords(next);
                            onRecordsChanged?.(next);
                            setNotice("已清空历史记录，可以重新导入完整全字段表格。");
                          });
                        }}
                        className={`tactile-press rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                          confirmClearAll
                            ? "bg-rose-600 text-white"
                            : "border border-black/[0.08] bg-[#FAF9F7] text-[#616672] hover:text-rose-600"
                        }`}
                      >
                        {confirmClearAll ? "再次点击确认清空" : "清空重导"}
                      </button>
                    )}
                    <div className="inline-flex items-center rounded-lg border border-[#E7E3DA] bg-[#FAF8F4] p-0.5 text-[11.5px]">
                    {(
                      [
                        { id: "all", label: "全部" },
                        { id: "wechat", label: "公众号" },
                        { id: "xhs", label: "小红书" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPlatformFilter(opt.id)}
                        className={`rounded-md px-2.5 py-0.5 font-medium ${
                          platformFilter === opt.id
                            ? "bg-white text-[#17191D] shadow-xs"
                            : "text-[#777B83]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                    </div>
                  </div>
                </div>

                {filteredRecords.length === 0 ? (
                  <div className="mt-4 rounded-xl border border-dashed border-[#DED9CE] bg-[#FAF8F4] px-4 py-8 text-center">
                    <p className="text-[13px] font-medium text-[#17191D]">
                      还没有运营复盘记录
                    </p>
                    <p className="mt-1 text-[11.5px] text-[#777B83]">
                      无需安装插件或手工导出，直接点击下方让内置浏览器 AI 自动进后台抓取入库，或手工导入表格。
                    </p>
                    <div className="mt-3 flex flex-wrap justify-center gap-2">
                      {onAutoSyncPlatform && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onAutoSyncPlatform("xhs");
                            }}
                            className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-[#FF7545] px-3.5 py-1.5 text-[12px] font-medium text-white shadow-xs"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            AI 自动去小红书拉取
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onAutoSyncPlatform("wechat");
                            }}
                            className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-[12px] font-medium text-white shadow-xs"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            AI 自动去公众号拉取
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => setTab("import")}
                        className="rounded-xl bg-[#17191D] px-3.5 py-1.5 text-[12px] font-medium text-white"
                      >
                        导入 CSV / 粘贴表格
                      </button>
                      <button
                        type="button"
                        onClick={() => setTab("manual")}
                        className="rounded-xl border border-[#DFDBD2] bg-white px-3.5 py-1.5 text-[12px] font-medium text-[#17191D]"
                      >
                        单篇快录
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 divide-y divide-[#F0ECE4]">
                    {filteredRecords.map((rec) => {
                      const boundDeck = rec.deckId ? deckMap.get(rec.deckId) : null;
                      const suggested = !boundDeck
                        ? suggestCandidateDeckForRecord(rec.title, decks)
                        : null;
                      return (
                        <div key={rec.id} className="flex flex-col gap-1.5 py-3">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                    rec.platform === "wechat"
                                      ? "bg-emerald-50 text-emerald-700"
                                      : "bg-rose-50 text-rose-700"
                                  }`}
                                >
                                  {OPS_PLATFORM_LABELS[rec.platform]}
                                </span>
                                <span className="truncate text-[13px] font-semibold text-[#17191D]">
                                  {rec.title}
                                </span>
                                {rec.publishedDate && (
                                  <span className="text-[11px] text-[#8C93A4]">
                                    {rec.publishedDate}
                                  </span>
                                )}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11.5px] text-[#525866]">
                                <span className="font-medium text-[#17191D]">
                                  {formatRecordInlineBadge(rec)}
                                </span>
                                {rec.handrawStyleId && (
                                  <span className="rounded bg-[#F3EFE8] px-1.5 py-0.5 text-[10.5px] text-[#525866]">
                                    画风 {rec.handrawStyleId}
                                  </span>
                                )}
                              </div>
                              {rec.readerFeedbackNote && (
                                <p className="mt-1 text-[11px] text-[#777B83]">
                                  复盘：{rec.readerFeedbackNote}
                                </p>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                void deleteOpsRecord(rec.id).then((next) => {
                                  setRecords(next);
                                  onRecordsChanged?.(next);
                                });
                              }}
                              className="rounded p-1 text-[#9AA0AC] hover:bg-rose-50 hover:text-rose-600"
                              title="删除这条记录"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          {/* 显式关联云章作品（绝不自动猜测强绑） */}
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#777B83]">
                            <Link2 className="h-3 w-3 shrink-0" />
                            <span>关联图文作品：</span>
                            <select
                              value={rec.deckId || ""}
                              onChange={(e) => {
                                const target = decks.find((d) => d.id === e.target.value) ?? null;
                                void bindOpsRecordToDeck(rec.id, target).then((next) => {
                                  setRecords(next);
                                  onRecordsChanged?.(next);
                                });
                              }}
                              className="max-w-[280px] rounded-lg border border-[#E7E3DA] bg-[#FAF8F4] px-2 py-0.5 text-[11px] text-[#17191D] outline-none focus:border-[#FF7545]"
                            >
                              <option value="">不绑定（独立历史记录）</option>
                              {decks.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {(d.postTitle || d.topic).slice(0, 28)}
                                  {d.handrawStyleId ? ` [${d.handrawStyleId}]` : ""}
                                </option>
                              ))}
                            </select>
                            {boundDeck && (
                              <span className="text-emerald-700">已绑定</span>
                            )}
                            {!boundDeck && suggested && (
                              <button
                                type="button"
                                onClick={() => {
                                  const target = deckMap.get(suggested.deckId) ?? null;
                                  if (!target) return;
                                  void bindOpsRecordToDeck(rec.id, target).then((next) => {
                                    setRecords(next);
                                    onRecordsChanged?.(next);
                                    setNotice(`已绑定到作品「${suggested.deckTitle.slice(0, 18)}」`);
                                  });
                                }}
                                className="tactile-press inline-flex items-center gap-1 rounded-md border border-[#FF7545]/35 bg-[#FFF6F2] px-2 py-0.5 text-[10.5px] font-medium text-[#C84A20] hover:bg-[#FFEBE2]"
                                title={`标题相似度推荐：${suggested.deckTitle}（点击确认绑定并继承画风）`}
                              >
                                <Check className="h-3 w-3" />
                                推荐绑定「{suggested.deckTitle.slice(0, 14)}…」
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "import" && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-[#E7E3DA] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[13px] font-semibold text-[#17191D]">
                      导入 Excel (.xlsx) / CSV，或直接粘贴网页数据
                    </h3>
                    <p className="mt-0.5 text-[11.5px] text-[#777B83]">
                      公众号去「内容分析→已发表内容」导出 .xlsx/.csv；小红书去「数据看板→笔记分析」一键读取，或用插件导出 .xlsx 拖入
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {onAutoSyncPlatform && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onAutoSyncPlatform("xhs");
                          }}
                          className="tactile-press inline-flex h-8 items-center gap-1 rounded-lg border border-[#FF7545]/35 bg-[#FF7545]/10 px-2.5 text-[11.5px] font-medium text-[#C84A20] hover:bg-[#FF7545]/15"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          AI 拉小红书
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onAutoSyncPlatform("wechat");
                          }}
                          className="tactile-press inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-600/30 bg-emerald-50 px-2.5 text-[11.5px] font-medium text-emerald-700 hover:bg-emerald-100/70"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          AI 拉公众号
                        </button>
                      </>
                    )}
                    <select
                      value={importPlatform}
                      onChange={(e) => setImportPlatform(e.target.value as "auto" | OpsPlatform)}
                      className="tactile-input h-8 rounded-lg border border-[#E7E3DA] bg-[#FAF8F4] px-2 text-[11.5px] text-[#17191D]"
                    >
                      <option value="auto">自动识别平台</option>
                      <option value="wechat">微信公众号</option>
                      <option value="xhs">小红书</option>
                    </select>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".xlsx,.xls,.csv,.tsv,.txt"
                      className="hidden"
                      onChange={(e) => void handleCsvFileChange(e)}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#DFDBD2] bg-white px-3 text-[12px] font-medium text-[#17191D] hover:bg-[#FAF8F4]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      选择 Excel / CSV
                    </button>
                  </div>
                </div>

                <textarea
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  rows={5}
                  placeholder={
                    "可直接粘贴表格文本，例如：\n标题\t阅读数\t完读率\t分享\t收藏\t阅读后关注\n黑龙江漠河零下40度实拍\t1860\t46.2%\t54\t89\t23"
                  }
                  className="mt-3 w-full rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] p-3 font-mono text-[11.5px] text-[#17191D] outline-none focus:border-[#FF7545]"
                />

                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#777B83]">{parseMethodLabel}</span>
                  <button
                    type="button"
                    disabled={parsing || !pasteText.trim()}
                    onClick={() => void handleRunParse(pasteText, "paste-import")}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#17191D] px-3.5 text-[12px] font-medium text-white disabled:opacity-45"
                  >
                    {parsing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    解析并预览
                  </button>
                </div>
              </div>

              {/* 解析预览确认表 */}
              {previewRows.length > 0 && (
                <div className="rounded-2xl border border-[#E7E3DA] bg-white p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[13px] font-semibold text-[#17191D]">
                        核对解析结果（勾选 {previewRows.filter((r) => r.selected).length} / {previewRows.length} 条）
                      </h3>
                      <p className="text-[11px] text-[#777B83]">
                        系统不会按标题自动合并归属；如需关联已有图文作品请人工点选确认
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCommitPreview()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#FF7545] px-4 text-[12px] font-semibold text-white hover:opacity-95"
                    >
                      <Check className="h-3.5 w-3.5" />
                      确认入库
                    </button>
                  </div>

                  <div className="mt-3 divide-y divide-[#F0ECE4]">
                    {previewRows.map((row, idx) => (
                      <div key={`${row.item.draft.title}-${idx}`} className="flex flex-col gap-1.5 py-2.5">
                        <div className="flex items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={row.selected}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setPreviewRows((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, selected: checked } : r)),
                              );
                            }}
                            className="mt-1 h-3.5 w-3.5 accent-[#17191D]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                  row.item.draft.platform === "wechat"
                                    ? "bg-emerald-50 text-emerald-700"
                                    : "bg-rose-50 text-rose-700"
                                }`}
                              >
                                {OPS_PLATFORM_LABELS[row.item.draft.platform]}
                              </span>
                              <span className="text-[12.5px] font-semibold text-[#17191D]">
                                {row.item.draft.title}
                              </span>
                              {row.item.draft.publishedDate && (
                                <span className="text-[11px] text-[#8C93A4]">
                                  {row.item.draft.publishedDate}
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-[#525866]">
                              {formatRecordInlineBadge({
                                ...row.item.draft,
                                id: "preview",
                                recordedAt: 0,
                                updatedAt: 0,
                              })}
                            </div>

                            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                              <select
                                value={row.boundDeckId || ""}
                                onChange={(e) => {
                                  const val = e.target.value || null;
                                  const pickedDeck = val ? deckMap.get(val) : null;
                                  setPreviewRows((prev) =>
                                    prev.map((r, i) =>
                                      i === idx
                                        ? {
                                            ...r,
                                            boundDeckId: val,
                                            handrawStyleId:
                                              r.handrawStyleId || pickedDeck?.handrawStyleId || "",
                                          }
                                        : r,
                                    ),
                                  );
                                }}
                                className="max-w-[230px] rounded-lg border border-[#E7E3DA] bg-[#FAF8F4] px-2 py-0.5 text-[11px]"
                              >
                                <option value="">不绑定作品（独立历史记录）</option>
                                {decks.map((d) => (
                                  <option key={d.id} value={d.id}>
                                    {(d.postTitle || d.topic).slice(0, 26)}
                                  </option>
                                ))}
                              </select>

                              {row.item.suggestedDeck && !row.boundDeckId && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const sd = row.item.suggestedDeck!;
                                    setPreviewRows((prev) =>
                                      prev.map((r, i) =>
                                        i === idx
                                          ? {
                                              ...r,
                                              boundDeckId: sd.deckId,
                                              handrawStyleId:
                                                r.handrawStyleId || sd.handrawStyleId || "",
                                            }
                                          : r,
                                      ),
                                    );
                                  }}
                                  className="rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 hover:bg-amber-100"
                                >
                                  疑似对应《{row.item.suggestedDeck.deckTitle.slice(0, 12)}》· 点此确认绑定
                                </button>
                              )}

                              <input
                                value={row.handrawStyleId}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setPreviewRows((prev) =>
                                    prev.map((r, i) =>
                                      i === idx ? { ...r, handrawStyleId: v } : r,
                                    ),
                                  );
                                }}
                                placeholder="画风编号(如 FE-006)"
                                className="w-[125px] rounded-lg border border-[#E7E3DA] bg-[#FAF8F4] px-2 py-0.5 text-[11px]"
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "manual" && (
            <form
              onSubmit={(e) => void handleSaveManual(e)}
              className="space-y-4 rounded-2xl border border-[#E7E3DA] bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] p-0.5 text-[12px]">
                  {(["wechat", "xhs"] as const).map((pf) => (
                    <button
                      key={pf}
                      type="button"
                      onClick={() => setManualPlatform(pf)}
                      className={`rounded-lg px-3.5 py-1 font-medium transition ${
                        manualPlatform === pf
                          ? "bg-[#17191D] text-white"
                          : "text-[#616672] hover:text-[#17191D]"
                      }`}
                    >
                      {OPS_PLATFORM_LABELS[pf]}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-[#777B83]">
                  只填后台真实看到的数字，没有的留空即可
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 sm:col-span-2">
                  <span className="text-[11.5px] font-medium text-[#525866]">
                    关联已有云章图文作品（可选，显式绑定）
                  </span>
                  <select
                    value={manualDeckId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setManualDeckId(id);
                      const d = decks.find((x) => x.id === id);
                      if (d) {
                        if (!manualTitle.trim()) setManualTitle(d.postTitle || d.topic);
                        if (!manualStyleId.trim() && d.handrawStyleId) {
                          setManualStyleId(d.handrawStyleId);
                        }
                      }
                    }}
                    className="h-9 w-full rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] px-3 text-[12.5px] text-[#17191D]"
                  >
                    <option value="">不绑定（记录历史或外部创作内容）</option>
                    {decks.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.postTitle || d.topic}
                        {d.handrawStyleId ? ` [${d.handrawStyleId}]` : ""}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="text-[11.5px] font-medium text-[#525866]">
                    文章 / 笔记标题 *
                  </span>
                  <input
                    value={manualTitle}
                    onChange={(e) => setManualTitle(e.target.value)}
                    placeholder="填写实际发布使用的标题"
                    className="h-9 w-full rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] px-3 text-[12.5px] text-[#17191D] outline-none focus:border-[#FF7545]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[11.5px] font-medium text-[#525866]">发布日期</span>
                  <input
                    type="date"
                    value={manualDate}
                    onChange={(e) => setManualDate(e.target.value)}
                    className="h-9 w-full rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] px-3 text-[12.5px]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[11.5px] font-medium text-[#525866]">题材类型</span>
                  <select
                    value={manualKind}
                    onChange={(e) => setManualKind(e.target.value as OpsContentKind)}
                    className="h-9 w-full rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] px-3 text-[12.5px]"
                  >
                    {(Object.keys(OPS_CONTENT_KIND_LABELS) as OpsContentKind[]).map((k) => (
                      <option key={k} value={k}>
                        {OPS_CONTENT_KIND_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="text-[11.5px] font-medium text-[#525866]">
                    使用的 Handraw 画风编号（可选，例如 FE-006 / FA-002）
                  </span>
                  <input
                    value={manualStyleId}
                    onChange={(e) => setManualStyleId(e.target.value)}
                    placeholder="留空或填编号，用于统计哪套画风表现最好"
                    className="h-9 w-full rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] px-3 text-[12.5px]"
                  />
                </label>
              </div>

              {/* 动态平台指标格 */}
              <div className="grid grid-cols-2 gap-2.5 border-t border-[#F0ECE4] pt-3 sm:grid-cols-3">
                {manualPlatform === "wechat" ? (
                  <>
                    <MetricInput label="阅读数" value={manualViews} onChange={setManualViews} placeholder="如 1850" />
                    <MetricInput label="完读率 (%)" value={manualComplete} onChange={setManualComplete} placeholder="如 46.5" />
                    <MetricInput label="分享 / 转发" value={manualShares} onChange={setManualShares} placeholder="如 52" />
                    <MetricInput label="收藏" value={manualFavorites} onChange={setManualFavorites} placeholder="如 78" />
                    <MetricInput label="点赞" value={manualLikes} onChange={setManualLikes} placeholder="如 41" />
                    <MetricInput label="在看" value={manualWowReads} onChange={setManualWowReads} placeholder="如 18" />
                    <MetricInput label="划线" value={manualHighlights} onChange={setManualHighlights} placeholder="如 12" />
                    <MetricInput label="阅读后关注" value={manualFollowers} onChange={setManualFollowers} placeholder="如 24" />
                    <MetricInput label="送达人数" value={manualDeliveries} onChange={setManualDeliveries} placeholder="可选" />
                  </>
                ) : (
                  <>
                    <MetricInput label="曝光量" value={manualImpressions} onChange={setManualImpressions} placeholder="如 12000" />
                    <MetricInput label="观看量(小眼睛)" value={manualViews} onChange={setManualViews} placeholder="如 1420" />
                    <MetricInput label="封面点击率 (%)" value={manualCtr} onChange={setManualCtr} placeholder="留空自动算" />
                    <MetricInput label="点赞" value={manualLikes} onChange={setManualLikes} placeholder="如 86" />
                    <MetricInput label="收藏" value={manualFavorites} onChange={setManualFavorites} placeholder="如 112" />
                    <MetricInput label="评论" value={manualComments} onChange={setManualComments} placeholder="如 19" />
                    <MetricInput label="涨粉" value={manualFollowers} onChange={setManualFollowers} placeholder="如 15" />
                    <MetricInput label="分享" value={manualShares} onChange={setManualShares} placeholder="可选" />
                    <MetricInput label="平均观看时长(秒)" value={manualWatchSec} onChange={setManualWatchSec} placeholder="如 48" />
                  </>
                )}
              </div>

              <label className="block space-y-1">
                <span className="text-[11.5px] font-medium text-[#525866]">
                  1 句复盘 / 评论区真实反馈（可选，会自动喂回下一篇构思）
                </span>
                <textarea
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  rows={2}
                  placeholder="例如：评论区都在问第 3 页的时间线来源，下一篇可以深挖同类人物细节"
                  className="w-full rounded-xl border border-[#E7E3DA] bg-[#FAF8F4] p-2.5 text-[12px] outline-none focus:border-[#FF7545]"
                />
              </label>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="tactile-press inline-flex h-9 items-center gap-1.5 rounded-[12px] bg-[#17191D] px-5 text-[12.5px] font-medium text-white shadow-[0_2px_10px_rgba(23,25,29,0.16)] hover:bg-[#24272D]"
                >
                  <Check className="h-4 w-4" />
                  保存复盘记录
                </button>
              </div>
            </form>
          )}
        </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function MetricInput({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
}) {
  return (
    <label className="space-y-1">
      <span className="text-[11px] text-[#616672]">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="tactile-input tabular-nums-strict h-9 w-full rounded-[11px] border border-black/[0.08] bg-[#FAF9F7] px-3 text-[12.5px] text-[#17191D]"
      />
    </label>
  );
}
