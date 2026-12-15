/**
 * 云章内置浏览器「视觉媒体拾取台（Media Collector Shelf）」：
 * - 遵守云章触感微交互红线：shared layoutId 分段过滤滑块、AnimatePresence 底部浮动收集浮岛、
 *   16:9 视频画板卡 + 迷你波形试听卡（禁用简陋复选框表单）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  Download,
  Film,
  LoaderCircle,
  Music2,
  Pause,
  Play,
  Radar,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import { searchNleAnimeClips } from "../nle/nle-api";
import { TACTILE_SPRING } from "../utils/tactile-motion";
import { browserApi } from "./browser-api";
import {
  BUILD_MEDIA_SNIFFER_JS,
  animeClipsToCollectorItems,
  downloadsToCollectorItems,
  formatBytesCompact,
  parseSniffedMediaPayload,
} from "./browser-media-sniffer";
import type { BrowserDownloadEntry, BrowserSniffedMediaItem } from "./browser-types";

type CollectorFilter = "all" | "video" | "audio" | "downloaded";

const FILTER_TABS: { id: CollectorFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "video", label: "画面切片" },
  { id: "audio", label: "配乐音效" },
  { id: "downloaded", label: "已下载" },
];

const MINI_WAVE_BARS = [0.35, 0.62, 0.48, 0.88, 0.72, 0.42, 0.94, 0.66, 0.52, 0.82, 0.46, 0.74, 0.58, 0.90, 0.44, 0.60];

interface Props {
  isDesktop: boolean;
  currentPageUrl: string;
  lastDownload?: { path: string; finishedAt: number; success: boolean } | null;
  onBatchImportToVideoOs: (items: Array<{ path: string; name: string }>, autoMashup: boolean) => void;
}

export function BrowserMediaCollectorPanel({
  isDesktop,
  currentPageUrl,
  lastDownload,
  onBatchImportToVideoOs,
}: Props) {
  const [filter, setFilter] = useState<CollectorFilter>("all");
  const [sniffed, setSniffed] = useState<BrowserSniffedMediaItem[]>([]);
  const [downloads, setDownloads] = useState<BrowserDownloadEntry[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [statusNote, setStatusNote] = useState("");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [hdOnly, setHdOnly] = useState(false);
  const [animeQuery, setAnimeQuery] = useState("");
  const [animeSearching, setAnimeSearching] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const refreshDownloads = useCallback(async () => {
    if (!isDesktop) return;
    try {
      const list = await browserApi.listDownloads();
      setDownloads(list);
    } catch {
      // ignore
    }
  }, [isDesktop]);

  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    void browserApi
      .listDownloads()
      .then((list) => {
        if (!cancelled) setDownloads(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isDesktop, lastDownload?.path, lastDownload?.finishedAt]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
        audioRef.current = null;
      }
    };
  }, []);

  const handleSniffCurrentPage = async () => {
    if (!isDesktop || scanning) return;
    setScanning(true);
    setStatusNote("");
    try {
      const raw = await browserApi.evalJs<unknown>(BUILD_MEDIA_SNIFFER_JS);
      const parsed = parseSniffedMediaPayload(raw, currentPageUrl);
      setSniffed(parsed);
      await refreshDownloads();
      setStatusNote(
        parsed.length > 0
          ? `已识别本页 ${parsed.length} 条可拾取音视频资源`
          : "当前页未检测到直链音视频；如为网盘/动态页，可点击页面下载按钮，文件会自动汇总到「已下载」区",
      );
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : "嗅探当前页失败，请确认网页已加载完成");
    } finally {
      setScanning(false);
    }
  };

  const downloadItems = useMemo(() => downloadsToCollectorItems(downloads), [downloads]);

  const pool = useMemo(() => {
    const combined: BrowserSniffedMediaItem[] = [];
    const seen = new Set<string>();
    for (const item of [...downloadItems, ...sniffed]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      combined.push(item);
    }
    return combined;
  }, [downloadItems, sniffed]);

  const handleSearchAnimeClips = async (overrideQ?: string) => {
    const q = (overrideQ ?? animeQuery).trim();
    if (!q || !isDesktop || animeSearching) return;
    setAnimeSearching(true);
    setStatusNote("");
    try {
      const res = await searchNleAnimeClips(q, hdOnly ? 720 : 480, 1);
      const converted = animeClipsToCollectorItems(res.clips);
      setSniffed((prev) => {
        const seen = new Set(converted.map((c) => c.url));
        return [...converted, ...prev.filter((p) => !seen.has(p.url))];
      });
      setFilter("video");
      setStatusNote(
        converted.length > 0
          ? `直搜「${res.effectiveTags}」命中 ${converted.length} 条干净无字幕原画动画切片（已拦截 ${res.filteredLowResCount} 条过低清）`
          : `未找到「${q}」原画切片，可换用其他关键词或英文标签检索`,
      );
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    } finally {
      setAnimeSearching(false);
    }
  };

  const visibleItems = useMemo(() => {
    let base = pool;
    if (filter === "downloaded") base = downloadItems;
    else if (filter === "video") base = pool.filter((x) => x.kind === "video" || x.kind === "image");
    else if (filter === "audio") base = pool.filter((x) => x.kind === "audio");
    if (hdOnly) {
      base = base.filter((x) => x.kind === "audio" || !x.lowQualityWarning);
    }
    return base;
  }, [downloadItems, filter, hdOnly, pool]);

  const selectedItems = useMemo(
    () => pool.filter((x) => selectedIds.has(x.id)),
    [pool, selectedIds],
  );
  const selectedVideoCount = selectedItems.filter((x) => x.kind !== "audio").length;
  const selectedAudioCount = selectedItems.filter((x) => x.kind === "audio").length;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAudioPreview = (item: BrowserSniffedMediaItem) => {
    if (previewId === item.id) {
      audioRef.current?.pause();
      setPreviewId(null);
      return;
    }
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.addEventListener("ended", () => setPreviewId(null));
      audioRef.current.addEventListener("error", () => {
        setPreviewId(null);
        setStatusNote("该音频受防盗链限制无法直播，勾选后点导入由桌面端直接拉取即可");
      });
    }
    const playUrl = item.localPath ? saiosAssetUrl(item.localPath) : item.url;
    audioRef.current.pause();
    audioRef.current.src = playUrl;
    setPreviewId(item.id);
    void audioRef.current.play().catch(() => {
      setPreviewId(null);
    });
  };

  const handleBatchImport = async (autoMashup: boolean) => {
    if (selectedItems.length === 0 || importing) return;
    setImporting(true);
    setStatusNote("");
    try {
      const resolved: Array<{ path: string; name: string }> = [];
      let failed = 0;
      for (const item of selectedItems) {
        if (item.localPath) {
          resolved.push({ path: item.localPath, name: item.title });
          continue;
        }
        try {
          const dl = await browserApi.fetchMediaToDownloads({
            url: item.url,
            title: item.title,
            referer: currentPageUrl,
          });
          resolved.push({ path: dl.path, name: dl.fileName });
        } catch {
          failed += 1;
        }
      }
      await refreshDownloads();
      if (resolved.length === 0) {
        setStatusNote("所选外链均受防盗链限制，请在左侧网页直接点下载按钮后从「已下载」区勾选导入");
        return;
      }
      setSelectedIds(new Set());
      if (failed > 0) {
        setStatusNote(`已成功拉取 ${resolved.length} 项（${failed} 项受站点限制需手动点击下载）`);
      }
      onBatchImportToVideoOs(resolved, autoMashup);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-[#F4F3F0]/65">
      {/* 顶部控制条：嗅探 + 刷新下载 */}
      <div className="border-b border-black/6 bg-white/85 px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!isDesktop || scanning}
            onClick={() => void handleSniffCurrentPage()}
            className="tactile-press flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#17191D] py-1.5 text-[11.5px] font-semibold text-white disabled:opacity-45"
          >
            {scanning ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Radar className="h-3.5 w-3.5 text-[#FF7545]" />}
            {scanning ? "嗅探本页媒体..." : "嗅探当前网页音视频"}
          </button>
          <button
            type="button"
            disabled={!isDesktop}
            onClick={() => void refreshDownloads()}
            className="tactile-press inline-flex h-8 w-8 items-center justify-center rounded-xl bg-paper-2 text-ink-2 hover:text-ink"
            title="刷新内置浏览器已下载素材"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Sakugabooru 高清无字幕原画直搜（≥720P） */}
        <div className="mt-2 flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-3" />
            <input
              type="text"
              value={animeQuery}
              onChange={(e) => setAnimeQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSearchAnimeClips();
                }
              }}
              placeholder="搜原画切片关键词（如 特写 / 雨夜 / 校园 / 奔跑）"
              className="tactile-input w-full rounded-lg bg-[#F4F3F0] py-1 pl-6 pr-2 text-[11px] text-ink"
            />
          </div>
          <button
            type="button"
            disabled={!isDesktop || animeSearching}
            onClick={() => void handleSearchAnimeClips()}
            className="tactile-press shrink-0 rounded-lg bg-[#7959F5] px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-45"
          >
            {animeSearching ? "检索中…" : "直搜原画"}
          </button>
          <button
            type="button"
            onClick={() => setHdOnly((v) => !v)}
            className={`tactile-press shrink-0 rounded-lg px-2 py-1 text-[10.5px] font-medium ring-1 ${
              hdOnly
                ? "bg-emerald-50 text-emerald-700 ring-emerald-500/35"
                : "bg-white text-ink-3 ring-black/8"
            }`}
            title="过滤 480P 以下低清预览碎片"
          >
            {hdOnly ? "✓ 过滤低清" : "全部画质"}
          </button>
        </div>

        {/* 共享滑块分类胶囊（遵守 layoutId 红线） */}
        <div className="mt-2 grid grid-cols-4 gap-1 rounded-xl bg-[#EFECE6] p-1">
          {FILTER_TABS.map((tab) => {
            const activeTab = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`relative rounded-lg py-1 text-[11px] font-medium transition-colors ${
                  activeTab ? "text-ink" : "text-ink-3 hover:text-ink"
                }`}
              >
                {activeTab && (
                  <motion.span
                    layoutId="collector-filter-pill"
                    transition={TACTILE_SPRING}
                    className="absolute inset-0 rounded-lg bg-white shadow-sm"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {statusNote && (
          <div className="mt-2 rounded-xl bg-white px-2.5 py-1.5 text-[11px] text-ink-2 ring-1 ring-black/6">
            {statusNote}
          </div>
        )}
      </div>

      {/* 视觉媒体画板卡片网格 */}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 pb-24">
        {visibleItems.length === 0 ? (
          <div className="tactile-card flex flex-col items-center justify-center rounded-[20px] bg-white px-4 py-8 text-center">
            <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-[#FFF4EE] text-[#FF7545]">
              <Film className="h-5 w-5" />
            </div>
            <div className="text-[12.5px] font-semibold text-ink">素材画板待拾取</div>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-3">
              左侧打开 Mixkit、Sakugabooru 或任意站点后，点「嗅探当前网页音视频」，或直接点网页原下载按钮，文件会以视觉卡片呈现在此供点选成片。
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5">
            {visibleItems.map((item) => {
              const selected = selectedIds.has(item.id);
              const isPlaying = previewId === item.id;
              return (
                <motion.div
                  key={item.id}
                  layout
                  transition={TACTILE_SPRING}
                  onClick={() => toggleSelect(item.id)}
                  className={`tactile-press group relative cursor-pointer overflow-hidden rounded-[18px] bg-white p-2.5 transition-shadow ${
                    selected
                      ? "ring-2 ring-[#FF7545] shadow-[0_8px_24px_-8px_rgba(255,117,69,0.28)]"
                      : "ring-1 ring-black/6 hover:ring-black/15"
                  }`}
                >
                  {item.kind === "audio" ? (
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleAudioPreview(item);
                        }}
                        className={`tactile-press flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
                          isPlaying ? "bg-[#FF7545] text-white" : "bg-[#FFF4EE] text-[#FF7545]"
                        }`}
                        title={isPlaying ? "停止试听" : "试听"}
                      >
                        {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-[1px]" />}
                      </button>
                      <div className="min-w-0 flex-1">
                        <div className="truncate pr-7 text-[12px] font-semibold text-ink">{item.title}</div>
                        <div className="mt-1 flex items-end gap-[3px] h-4">
                          {MINI_WAVE_BARS.map((h, bi) => (
                            <span
                              key={bi}
                              className={`w-[3px] rounded-full transition-colors ${
                                isPlaying ? "bg-[#FF7545]" : selected ? "bg-[#FF9F7A]" : "bg-[#D9D5CD]"
                              }`}
                              style={{ height: `${Math.round(h * 100)}%` }}
                            />
                          ))}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[10px] text-ink-3 tabular-nums-strict">
                          <span className="rounded bg-[#F4F3F0] px-1.5 py-0.5 font-medium text-ink-2">
                            {item.formatLabel}
                          </span>
                          <span>{item.sourceHost}</span>
                          {item.durationLabel && <span>{item.durationLabel}</span>}
                          {item.sizeBytes && <span>{formatBytesCompact(item.sizeBytes)}</span>}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-[#161922]">
                        {item.thumbUrl ? (
                          <img src={item.thumbUrl} alt={item.title} className="h-full w-full object-cover" loading="lazy" />
                        ) : item.localPath && item.kind === "image" ? (
                          <img src={saiosAssetUrl(item.localPath)} alt={item.title} className="h-full w-full object-cover" />
                        ) : item.localPath && item.kind === "video" ? (
                          <video
                            src={saiosAssetUrl(item.localPath)}
                            muted
                            preload="metadata"
                            className="h-full w-full object-cover"
                            onMouseEnter={(e) => {
                              void e.currentTarget.play().catch(() => undefined);
                            }}
                            onMouseLeave={(e) => {
                              e.currentTarget.pause();
                              e.currentTarget.currentTime = 0;
                            }}
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-white/45">
                            <Film className="h-6 w-6" />
                          </div>
                        )}
                        <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
                          <span>{item.formatLabel}</span>
                          {item.qualityTier && (
                            <span
                              className={`rounded px-1 text-[9px] font-semibold ${
                                item.lowQualityWarning
                                  ? "bg-amber-400/90 text-black"
                                  : item.qualityTier === "1080P" || item.qualityTier === "4K"
                                    ? "bg-emerald-400/90 text-black"
                                    : "bg-sky-400/90 text-black"
                              }`}
                            >
                              {item.lowQualityWarning ? "⚠ 低清" : item.qualityTier}
                            </span>
                          )}
                          {item.resolutionLabel && !item.qualityTier ? ` · ${item.resolutionLabel}` : ""}
                        </span>
                        {(item.durationLabel || item.sizeBytes) && (
                          <span className="absolute bottom-2 right-2 rounded-full bg-black/65 px-2 py-0.5 text-[10px] text-white backdrop-blur-sm tabular-nums-strict">
                            {item.durationLabel || formatBytesCompact(item.sizeBytes)}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <div className="truncate text-[11.5px] font-medium text-ink">{item.title}</div>
                        <span className="shrink-0 text-[10px] text-ink-3">{item.sourceHost}</span>
                      </div>
                    </div>
                  )}

                  {/* 右上角圆形选章 */}
                  <span
                    aria-hidden
                    className={`absolute right-3 top-3 flex h-5 w-5 items-center justify-center rounded-full border transition-all ${
                      selected
                        ? "scale-100 border-[#FF7545] bg-[#FF7545] text-white shadow-sm"
                        : "scale-95 border-black/15 bg-white/90 text-transparent group-hover:border-[#FF7545]/55"
                    }`}
                  >
                    <Check className="h-3 w-3 stroke-[2.5]" />
                  </span>
                </motion.div>
              );
            })}
          </div>
        )}
      </div>

      {/* 底部浮动收集浮岛（AnimatePresence 连续态） */}
      <AnimatePresence>
        {selectedItems.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 14, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.96 }}
            transition={TACTILE_SPRING}
            className="tactile-popover absolute inset-x-3 bottom-3 z-20 rounded-2xl bg-white/95 p-3 ring-1 ring-black/8 backdrop-blur-md"
          >
            <div className="flex items-center justify-between gap-2 text-[11.5px]">
              <div className="flex items-center gap-1.5 font-semibold text-ink tabular-nums-strict">
                <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#FFF4EE] text-[#FF7545]">
                  {selectedItems[0]?.kind === "audio" ? <Music2 className="h-3 w-3" /> : <Film className="h-3 w-3" />}
                </span>
                已选 {selectedVideoCount} 画面 · {selectedAudioCount} 配乐
              </div>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="inline-flex items-center gap-1 text-[11px] text-ink-3 hover:text-ink"
              >
                <Trash2 className="h-3 w-3" />
                清空
              </button>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleBatchImport(false)}
                className="tactile-press flex items-center justify-center gap-1 rounded-xl bg-paper-2 py-2 text-[11.5px] font-semibold text-ink hover:bg-paper-3 disabled:opacity-50"
              >
                {importing ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                收进资产库
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleBatchImport(true)}
                className="tactile-press flex items-center justify-center gap-1 rounded-xl bg-[#FF7545] py-2 text-[11.5px] font-semibold text-white shadow-sm disabled:opacity-50"
              >
                {importing ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                一键智能混剪 →
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
