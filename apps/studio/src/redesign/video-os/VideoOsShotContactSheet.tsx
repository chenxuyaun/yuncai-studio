/**
 * AI Video OS 资产悬停搓盘缩略图（Hover-Scrub）+ 自然镜胶片接触表（Contact Sheet）：
 * - 遵守云章触感微交互红线：#F4F3F0 暖纸底、1px rgba(17,19,24,0.06) 发丝边框、
 *   TACTILE_SPRING、AnimatePresence 显隐连续态，禁用生硬突变。
 */
import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Ban, Film, Music2, Pin, Sparkles, X } from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import type { NleShotSegment } from "../nle/nle-api";
import { TACTILE_SPRING } from "../utils/tactile-motion";

function makeShotKey(shot: Pick<NleShotSegment, "sourcePath" | "inSec">): string {
  return `${shot.sourcePath}#${shot.inSec.toFixed(2)}`;
}

interface HoverScrubProps {
  thumbs: string[];
  fallbackSrc?: string;
  mediaType: "video" | "image" | "audio";
  alt: string;
}

/**
 * 鼠标横向扫过缩略图时按关键帧序列搓盘预览，并在底缘渲染 2px #FF7545 指示条。
 */
export function HoverScrubThumb({ thumbs, fallbackSrc, mediaType, alt }: HoverScrubProps) {
  const frames = useMemo(() => {
    const clean = thumbs.filter(Boolean);
    if (clean.length > 0) return clean;
    return fallbackSrc ? [fallbackSrc] : [];
  }, [thumbs, fallbackSrc]);

  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const activeIdx = hoverIdx !== null && frames.length > 0 ? Math.min(frames.length - 1, hoverIdx) : 0;
  const activeSrc = frames[activeIdx];
  const progressPct =
    hoverIdx !== null && frames.length > 1 ? ((activeIdx + 1) / frames.length) * 100 : 0;

  return (
    <div
      onMouseMove={(e) => {
        if (frames.length <= 1) {
          if (hoverIdx !== 0) setHoverIdx(0);
          return;
        }
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;
        const clamped = Math.max(0, Math.min(0.999, ratio));
        setHoverIdx(Math.floor(clamped * frames.length));
      }}
      onMouseLeave={() => setHoverIdx(null)}
      className="relative aspect-video overflow-hidden bg-[#17191D]"
    >
      {activeSrc ? (
        <img src={saiosAssetUrl(activeSrc)} alt={alt} className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full items-center justify-center text-white/50">
          {mediaType === "audio" ? <Music2 className="h-6 w-6" /> : <Film className="h-6 w-6" />}
        </div>
      )}

      {hoverIdx !== null && frames.length > 1 && (
        <span className="tabular-nums-strict absolute right-2 top-2 rounded-full bg-black/75 px-1.5 py-0.5 text-[9.5px] font-medium text-white backdrop-blur-xs">
          帧 {activeIdx + 1}/{frames.length}
        </span>
      )}

      {frames.length > 1 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-black/30">
          <div
            className="h-full bg-[#FF7545] transition-[width] duration-75"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}
    </div>
  );
}

const ENERGY_BADGE: Record<
  NleShotSegment["energy"],
  { label: string; cls: string }
> = {
  intense: {
    label: "高燃",
    cls: "bg-[#FF7545]/14 text-[#C84A20] ring-1 ring-[#FF7545]/30",
  },
  medium: {
    label: "中速",
    cls: "bg-amber-500/14 text-amber-800 ring-1 ring-amber-500/25",
  },
  calm: {
    label: "抒情",
    cls: "bg-sky-500/14 text-sky-800 ring-1 ring-sky-500/25",
  },
};

interface ContactSheetProps {
  open: boolean;
  title: string;
  shots: NleShotSegment[];
  pinnedKeys: ReadonlySet<string>;
  excludedKeys: ReadonlySet<string>;
  loading?: boolean;
  onTogglePin: (key: string) => void;
  onToggleExclude: (key: string) => void;
  onResetMarks: () => void;
  onClose: () => void;
  onCommitMashup: () => void;
}

/**
 * 胶片接触表（Filmstrip Contact Sheet）：展示 FFmpeg 自然镜切点缩略图、情绪热力与评分，
 * 支持人机共驾 Pin 必留 / 剔除后一键排入 V1。
 */
export function VideoOsShotContactSheet({
  open,
  title,
  shots,
  pinnedKeys,
  excludedKeys,
  loading = false,
  onTogglePin,
  onToggleExclude,
  onResetMarks,
  onClose,
  onCommitMashup,
}: ContactSheetProps) {
  const usableCount = useMemo(
    () => shots.filter((s) => !excludedKeys.has(makeShotKey(s))).length,
    [shots, excludedKeys],
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#17191D]/45 p-4 backdrop-blur-xs"
          onClick={onClose}
        >
          <motion.section
            initial={{ opacity: 0, y: 12, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.985 }}
            transition={TACTILE_SPRING}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden rounded-[22px] border border-[rgba(17,19,24,0.08)] bg-[#F4F3F0] shadow-2xl"
          >
            {/* 顶栏 */}
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(17,19,24,0.06)] bg-white/85 px-5 py-3.5 backdrop-blur-sm">
              <div>
                <div className="flex items-center gap-2">
                  <Film className="h-4 w-4 text-[#7959F5]" />
                  <h3 className="text-[14px] font-semibold text-[#17191D]">
                    自然镜胶片接触表 · {title}
                  </h3>
                  <span className="tabular-nums-strict rounded-full bg-[#F4F3F0] px-2.5 py-0.5 text-[11px] font-medium text-[#545966]">
                    共 {shots.length} 镜 · 可用 {usableCount}
                  </span>
                </div>
                <p className="mt-0.5 text-[11.5px] text-[#6B7180]">
                  由 FFmpeg 自然切点与 VLM 评分拆解；标为「Pin 必留」优先占重音节拍，「剔除」将被智能跳过
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="tactile-press grid h-8 w-8 place-items-center rounded-xl bg-[#F4F3F0] text-[#545966] hover:text-[#17191D]"
                title="关闭胶片接触表"
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            {/* 接触表网格 */}
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {loading ? (
                <div className="flex flex-col items-center justify-center gap-2 py-16 text-[12.5px] text-[#545966]">
                  <Sparkles className="h-6 w-6 animate-pulse text-[#7959F5]" />
                  正在抽取自然镜边界关键帧与能量评分…
                </div>
              ) : shots.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[rgba(17,19,24,0.12)] bg-white/75 p-10 text-center text-[12.5px] text-[#6B7180]">
                  当前素材未检测到可拆解的自然镜片段
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
                  {shots.map((sh, idx) => {
                    const key = makeShotKey(sh);
                    const pinned = pinnedKeys.has(key);
                    const excluded = excludedKeys.has(key);
                    const badge = ENERGY_BADGE[sh.energy] ?? ENERGY_BADGE.medium;
                    const scorePct = Math.round(Math.max(0, Math.min(1, sh.score)) * 100);
                    return (
                      <motion.div
                        key={key}
                        layout
                        transition={TACTILE_SPRING}
                        className={`tactile-card flex flex-col overflow-hidden rounded-[16px] border bg-white transition-opacity ${
                          excluded
                            ? "border-rose-200 opacity-50"
                            : pinned
                              ? "border-[#FF7545]/60 ring-2 ring-[#FF7545]/20"
                              : "border-[rgba(17,19,24,0.06)]"
                        }`}
                      >
                        <div className="relative aspect-video overflow-hidden bg-[#17191D]">
                          {sh.thumbPath ? (
                            <img
                              src={saiosAssetUrl(sh.thumbPath)}
                              alt={sh.label}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center text-white/40">
                              <Film className="h-6 w-6" />
                            </div>
                          )}
                          <span className="tabular-nums-strict absolute left-2 top-2 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium text-white">
                            #{idx + 1} · {sh.inSec.toFixed(1)}s–{sh.outSec.toFixed(1)}s
                          </span>
                          <span
                            className={`absolute right-2 top-2 rounded-full bg-white/95 px-2 py-0.5 text-[10px] font-semibold shadow-xs ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </div>

                        <div className="flex flex-1 flex-col gap-2 p-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[12px] font-semibold text-[#17191D]">
                              {sh.label || `自然镜 #${idx + 1}`}
                            </span>
                            <span className="tabular-nums-strict shrink-0 text-[10.5px] font-medium text-[#7959F5]">
                              {scorePct}分
                            </span>
                          </div>

                          <div className="h-1.5 overflow-hidden rounded-full bg-[#F4F3F0]">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-[#7959F5] to-[#FF7545]"
                              style={{ width: `${scorePct}%` }}
                            />
                          </div>

                          <div className="mt-auto flex items-center gap-1.5 pt-1">
                            <button
                              type="button"
                              onClick={() => onTogglePin(key)}
                              className={`tactile-press inline-flex flex-1 items-center justify-center gap-1 rounded-lg py-1 text-[11px] font-medium ${
                                pinned
                                  ? "bg-[#FF7545] text-white"
                                  : "bg-[#F4F3F0] text-[#545966] hover:text-[#17191D]"
                              }`}
                            >
                              <Pin className="h-3 w-3" />
                              {pinned ? "已 Pin 必留" : "Pin 必留"}
                            </button>
                            <button
                              type="button"
                              onClick={() => onToggleExclude(key)}
                              className={`tactile-press inline-flex items-center justify-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                                excluded
                                  ? "bg-rose-600 text-white"
                                  : "bg-[#F4F3F0] text-[#545966] hover:text-rose-600"
                              }`}
                            >
                              <Ban className="h-3 w-3" />
                              {excluded ? "已剔除" : "剔除"}
                            </button>
                          </div>
                        </div>
                      </motion.div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 底部操作条 */}
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(17,19,24,0.06)] bg-white/90 px-5 py-3">
              <div className="tabular-nums-strict flex items-center gap-2 text-[11.5px] text-[#545966]">
                <span>已 Pin {pinnedKeys.size} 镜</span>
                <span>·</span>
                <span>已剔除 {excludedKeys.size} 镜</span>
                {(pinnedKeys.size > 0 || excludedKeys.size > 0) && (
                  <button
                    type="button"
                    onClick={onResetMarks}
                    className="ml-1 text-[#7959F5] hover:underline"
                  >
                    重置标记
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="tactile-press rounded-xl border border-[rgba(17,19,24,0.08)] bg-[#F4F3F0] px-3.5 py-1.5 text-[12px] font-medium text-[#17191D]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={usableCount === 0 || loading}
                  onClick={onCommitMashup}
                  className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#FF7545] to-[#7959F5] px-4 py-1.5 text-[12px] font-semibold text-white shadow-sm disabled:opacity-45"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  将 {usableCount} 保留镜头智能混剪入 V1 →
                </button>
              </div>
            </footer>
          </motion.section>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
