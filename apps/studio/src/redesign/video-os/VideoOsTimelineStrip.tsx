/**
 * AI Video OS 多轨时间线公共组件：
 * - `mode="compact"`：供「AI 导演工作台」底部嵌入（V1 + A1 + A2 + T1）；
 * - `mode="full"`：供「时间线编辑 / 声音制作」渲染 8 轨全视图（节拍 / V1 / B-roll V2 / 特效 V3 / 字幕 T1 / 配乐 A1 / 音效 A2 / 旁白 A3）；
 * - 支持 V1 镜头 HTML5 拖拽排序、锁轨、隐藏、播放头切分、删除、缩放与撤销。
 */
import { useState } from "react";
import {
  Captions,
  Copy,
  Eye,
  EyeOff,
  Film,
  Layers,
  Lock,
  Mic,
  Music2,
  Plus,
  Redo2,
  Scissors,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
} from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import { resolveProjectBeatMarkers } from "../nle/nle-beat-sync";
import {
  computeTotalProjectDuration,
  computeV1TimelineLayout,
  ensureVideoOsMeta,
  formatNleTimecode,
} from "../nle/nle-engine";
import type { NleProjectState } from "../nle/nle-types";

export function VideoOsWaveform({
  seed,
  color,
  peaks,
}: {
  seed: number;
  color: string;
  peaks?: readonly number[];
}) {
  const count = 90;
  const hasRealPeaks = Array.isArray(peaks) && peaks.length >= 4;
  return (
    <svg
      viewBox={`0 0 ${count * 4} 22`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className="pointer-events-none h-full w-full opacity-80"
    >
      <path d={`M0 11 H${count * 4}`} stroke={color} strokeOpacity="0.35" />
      {Array.from({ length: count }, (_, i) => {
        let amp: number;
        if (hasRealPeaks) {
          const idx = Math.min(peaks.length - 1, Math.floor((i / count) * peaks.length));
          amp = Math.min(1, Math.max(0.08, peaks[idx] ?? 0.15));
        } else {
          const env = 0.28 + 0.38 * Math.abs(Math.sin(i * 0.14 + seed));
          const jit = 0.35 + 0.65 * Math.abs(Math.sin(i * 1.93 + seed * 2));
          amp = env * jit;
        }
        const h = Math.max(2, Math.min(18, amp * 18));
        return (
          <rect
            key={i}
            x={i * 4 + 1}
            y={11 - h / 2}
            width={2}
            height={h}
            rx={1}
            fill={color}
          />
        );
      })}
    </svg>
  );
}

interface Props {
  state: NleProjectState;
  mode: "compact" | "full";
  shotIndex: number;
  currentTime: number;
  canUndo: boolean;
  canRedo?: boolean;
  onSelectShot: (idx: number) => void;
  onSeekTo: (sec: number) => void;
  onUndo: () => void;
  onRedo?: () => void;
  onSplitAtPlayhead: () => void;
  onDuplicateSelectedShot?: () => void;
  onDeleteSelectedShot: () => void;
  onReorderV1: (fromIdx: number, toIdx: number) => void;
  onToggleTrackPref: (kind: "locked" | "hidden", trackKey: string) => void;
  onAddBlankShot?: () => void;
  onExpandFull?: () => void;
}

export function VideoOsTimelineStrip({
  state,
  mode,
  shotIndex,
  currentTime,
  canUndo,
  canRedo = false,
  onSelectShot,
  onSeekTo,
  onUndo,
  onRedo,
  onSplitAtPlayhead,
  onDuplicateSelectedShot,
  onDeleteSelectedShot,
  onReorderV1,
  onToggleTrackPref,
  onAddBlankShot,
  onExpandFull,
}: Props) {
  const [zoomPct, setZoomPct] = useState(100);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dropIdx, setDropIdx] = useState<number | null>(null);

  const meta = ensureVideoOsMeta(state);
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const totalDur = Math.max(0.1, computeTotalProjectDuration(state));
  const beatMarkers = resolveProjectBeatMarkers(state);
  const playheadLeftPct = Math.min(100, Math.max(0, (currentTime / totalDur) * 100));
  const v1Locked = Boolean(meta.lockedTracks["v1"]);

  const fullTracks = [
    { key: "beats", label: "叙事节拍", icon: Sparkles },
    { key: "v1", label: "镜头 V1", icon: Film },
    { key: "v2", label: "B-roll V2", icon: Layers },
    { key: "fx", label: "特效 V3", icon: Sparkles },
    { key: "t1", label: "字幕 T1", icon: Captions },
    { key: "a1", label: "对白 A1", icon: Mic },
    { key: "a2", label: "配乐 A2", icon: Music2 },
    { key: "a3", label: "音效 A3", icon: Music2 },
  ] as const;

  const compactTracks = [
    { key: "v1", label: "视频 V1", icon: Film },
    { key: "t1", label: "字幕 T1", icon: Captions },
    { key: "a1", label: "口播 A1", icon: Mic },
    { key: "a2", label: "配乐 A2", icon: Music2 },
  ] as const;

  const tracks = mode === "full" ? fullTracks : compactTracks;

  return (
    <section className="tactile-card flex flex-col overflow-hidden rounded-[20px] bg-white p-3">
      {/* 工具栏 */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-black/6 pb-2">
        <div className="flex items-center gap-1.5">
          <span className="mr-1 text-[12px] font-semibold text-ink tabular-nums-strict">
            多轨时间线 · {formatNleTimecode(totalDur)}
          </span>
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            title="撤销 (Ctrl+Z)"
            className="tactile-press rounded-lg bg-paper-2 p-1.5 text-ink-2 hover:text-ink disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" aria-hidden />
          </button>
          {onRedo && (
            <button
              type="button"
              disabled={!canRedo}
              onClick={onRedo}
              title="重做 (Ctrl+Shift+Z)"
              className="tactile-press rounded-lg bg-paper-2 p-1.5 text-ink-2 hover:text-ink disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
          <button
            type="button"
            disabled={v1Locked || state.videoTrack.length === 0}
            onClick={onSplitAtPlayhead}
            title="在当前播放头切分 (B)"
            className="tactile-press inline-flex items-center gap-1 rounded-lg bg-paper-2 px-2 py-1 text-[11px] font-medium text-ink-2 hover:text-ink disabled:opacity-35"
          >
            <Scissors className="h-3.5 w-3.5" aria-hidden />
            切分
          </button>
          {onDuplicateSelectedShot && (
            <button
              type="button"
              disabled={v1Locked || state.videoTrack.length === 0}
              onClick={onDuplicateSelectedShot}
              title="复制当前选中镜头"
              className="tactile-press inline-flex items-center gap-1 rounded-lg bg-paper-2 px-2 py-1 text-[11px] font-medium text-ink-2 hover:text-ink disabled:opacity-35"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden />
              复制
            </button>
          )}
          <button
            type="button"
            disabled={v1Locked || state.videoTrack.length === 0}
            onClick={onDeleteSelectedShot}
            title="波纹删除当前选中镜头"
            className="tactile-press rounded-lg bg-paper-2 p-1.5 text-cinnabar hover:bg-cinnabar/10 disabled:opacity-35"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
          </button>
          {onAddBlankShot && (
            <button
              type="button"
              onClick={onAddBlankShot}
              className="tactile-press inline-flex items-center gap-1 rounded-lg bg-[#FFF4EE] px-2 py-1 text-[11px] font-medium text-[#D95525]"
            >
              <Plus className="h-3 w-3" aria-hidden />
              新增镜头
            </button>
          )}
        </div>

        <div className="flex items-center gap-2.5 text-[11px] text-ink-3">
          <span>
            可拖拽 V1 镜头调顺序 · {state.videoTrack.length} 镜
            {beatMarkers.length > 0 ? ` · ${beatMarkers.length} 鼓点` : ""}
          </span>
          {mode === "full" && (
            <div className="flex items-center gap-1.5">
              <span>缩放</span>
              <input
                type="range"
                min={100}
                max={240}
                value={zoomPct}
                onChange={(e) => setZoomPct(Number(e.target.value))}
                aria-label="时间线缩放"
                className="w-20 accent-[#17191D]"
              />
            </div>
          )}
          {onExpandFull && (
            <button
              type="button"
              onClick={onExpandFull}
              className="tactile-press rounded-lg bg-paper-2 px-2 py-1 text-[11px] font-medium text-ink hover:bg-paper-3"
            >
              完整时间线 →
            </button>
          )}
        </div>
      </div>

      {/* 轨道主体 */}
      <div className="flex min-h-0 overflow-hidden rounded-xl border border-black/6 bg-[#F7F5F1]">
        {/* 左轨道头 */}
        <div className="flex w-[124px] shrink-0 flex-col border-r border-black/6 bg-paper-2/90 text-[11px] font-medium text-ink-2">
          <div className="flex h-6 items-center px-2.5 text-[10px] text-ink-3">时间码</div>
          {tracks.map((tr) => {
            const Icon = tr.icon;
            const locked = Boolean(meta.lockedTracks[tr.key]);
            const hidden = Boolean(meta.hiddenTracks[tr.key]);
            return (
              <div
                key={tr.key}
                className={`flex items-center justify-between border-t border-black/5 px-2 ${
                  tr.key === "v1" ? "h-12" : "h-8"
                }`}
              >
                <span className="flex items-center gap-1 truncate">
                  <Icon className="h-3 w-3 shrink-0 text-[#7959F5]" aria-hidden />
                  <span className="truncate">{tr.label}</span>
                </span>
                <span className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => onToggleTrackPref("hidden", tr.key)}
                    title={hidden ? "显示轨道" : "隐藏/静音轨道"}
                    className={`rounded p-0.5 ${hidden ? "text-[#FF7545]" : "text-ink-3 hover:text-ink"}`}
                  >
                    {hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleTrackPref("locked", tr.key)}
                    title={locked ? "解锁轨道" : "锁定轨道"}
                    className={`rounded p-0.5 ${locked ? "text-[#FF7545]" : "text-ink-3 hover:text-ink"}`}
                  >
                    {locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                  </button>
                </span>
              </div>
            );
          })}
        </div>

        {/* 右轨道滚动区 */}
        <div className="relative flex-1 overflow-x-auto">
          <div style={{ width: `${zoomPct}%`, minWidth: "100%" }} className="relative">
            {/* 时间尺 */}
            <div
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
                onSeekTo(ratio * totalDur);
              }}
              className="relative flex h-6 cursor-ew-resize items-center justify-between border-b border-black/6 bg-white/80 px-2 font-mono text-[10px] text-ink-3 tabular-nums-strict"
            >
              {Array.from({ length: 7 }, (_, i) => (
                <span key={i}>{formatNleTimecode((totalDur * i) / 6)}</span>
              ))}
              {beatMarkers.map((b, i) => (
                <span
                  key={i}
                  style={{ left: `${Math.min(99, (b / totalDur) * 100)}%` }}
                  title={`鼓点 ${formatNleTimecode(b)}`}
                  className="pointer-events-none absolute bottom-0 h-2 w-[2px] rounded-t bg-[#7959F5]"
                />
              ))}
            </div>

            {tracks.map((tr) => {
              const hidden = Boolean(meta.hiddenTracks[tr.key]);
              const locked = Boolean(meta.lockedTracks[tr.key]);
              const rowClass = `relative flex items-center gap-1 border-t border-black/5 px-1 transition-opacity ${
                tr.key === "v1" ? "h-12" : "h-8"
              } ${hidden ? "opacity-35" : ""} ${locked ? "bg-amber-500/5" : ""}`;

              if (tr.key === "v1") {
                return (
                  <div key={tr.key} className={rowClass}>
                    {slots.length === 0 ? (
                      <span className="px-2 text-[11px] text-ink-3">V1 暂无镜头</span>
                    ) : (
                      slots.map((slot) => {
                        const isSel = slot.index === shotIndex;
                        const isDrop = dropIdx === slot.index;
                        const thumb =
                          slot.clip.mediaType === "image"
                            ? saiosAssetUrl(slot.clip.sourcePath)
                            : slot.clip.thumbs[0]
                              ? saiosAssetUrl(slot.clip.thumbs[0])
                              : "";
                        return (
                          <button
                            key={slot.clip.id}
                            type="button"
                            draggable={!locked}
                            onDragStart={() => setDragIdx(slot.index)}
                            onDragOver={(e) => {
                              if (dragIdx === null || locked) return;
                              e.preventDefault();
                              setDropIdx(slot.index);
                            }}
                            onDragLeave={() => setDropIdx((cur) => (cur === slot.index ? null : cur))}
                            onDrop={(e) => {
                              e.preventDefault();
                              if (dragIdx !== null && dragIdx !== slot.index && !locked) {
                                onReorderV1(dragIdx, slot.index);
                              }
                              setDragIdx(null);
                              setDropIdx(null);
                            }}
                            onDragEnd={() => {
                              setDragIdx(null);
                              setDropIdx(null);
                            }}
                            onClick={() => {
                              onSelectShot(slot.index);
                              onSeekTo(slot.timelineStart);
                            }}
                            style={{ flex: Math.max(0.4, slot.effectiveDuration) }}
                            className={`relative flex h-10 min-w-[42px] items-center justify-between overflow-hidden rounded-xl px-2 text-left text-[10.5px] font-medium text-white shadow-xs transition ${
                              isSel ? "ring-2 ring-[#FF7545]" : "ring-1 ring-black/15"
                            } ${isDrop ? "ring-2 ring-[#7959F5]" : ""}`}
                          >
                            {thumb && (
                              <img
                                src={thumb}
                                alt=""
                                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-55"
                              />
                            )}
                            <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#17191D]/80 to-[#17191D]/45" />
                            <span className="relative truncate">{slot.clip.label}</span>
                            <span className="relative ml-1 shrink-0 font-mono text-[9.5px] opacity-85 tabular-nums-strict">
                              {slot.effectiveDuration.toFixed(1)}s
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                );
              }

              if (tr.key === "t1") {
                return (
                  <div key={tr.key} className={rowClass}>
                    {state.subtitleTrack.length === 0 ? (
                      <span className="px-2 text-[10px] text-ink-3">暂无字幕条目</span>
                    ) : (
                      state.subtitleTrack.slice(0, 12).map((cue) => (
                        <button
                          key={cue.id}
                          type="button"
                          onClick={() => onSeekTo(cue.start)}
                          style={{ flex: Math.max(0.3, cue.end - cue.start) }}
                          className="h-6 min-w-[28px] truncate rounded-lg bg-[#E6E8FA] px-1.5 text-left text-[10px] font-medium text-[#2E3675] hover:bg-[#D7DCF7]"
                        >
                          {cue.text}
                        </button>
                      ))
                    )}
                  </div>
                );
              }

              if (tr.key === "beats") {
                return (
                  <div key={tr.key} className={rowClass}>
                    {slots.map((s) => (
                      <div
                        key={s.clip.id}
                        style={{ flex: Math.max(0.4, s.effectiveDuration) }}
                        className="h-5 truncate rounded-md bg-[#F0EBFF] px-1.5 text-[10px] leading-5 font-medium text-[#5A3CD2]"
                      >
                        S{(s.clip.sceneIndex ?? 0) + 1} · {s.clip.label}
                      </div>
                    ))}
                  </div>
                );
              }

              if (tr.key === "v2") {
                return (
                  <div key={tr.key} className={rowClass}>
                    {(state.overlayTrack ?? []).length === 0 ? (
                      <span className="px-2 text-[10px] text-ink-3">V2 叠画 / 花字空轨</span>
                    ) : (
                      (state.overlayTrack ?? []).map((ov) => (
                        <button
                          key={ov.id}
                          type="button"
                          onClick={() => onSeekTo(ov.timelineStart)}
                          className="h-6 truncate rounded-lg bg-[#FFEFE7] px-2 text-[10px] font-medium text-[#B84319]"
                        >
                          {ov.text || ov.label}
                        </button>
                      ))
                    )}
                  </div>
                );
              }

              if (tr.key === "fx") {
                return (
                  <div key={tr.key} className={rowClass}>
                    {slots.map((s) => (
                      <div
                        key={s.clip.id}
                        style={{ flex: Math.max(0.4, s.effectiveDuration) }}
                        className="h-5 truncate rounded-md bg-white/70 px-1.5 text-[10px] leading-5 text-ink-3"
                      >
                        {s.clip.transitionAfter !== "none"
                          ? `fx ${s.clip.transitionAfter}`
                          : s.clip.motionPreset && s.clip.motionPreset !== "none"
                            ? s.clip.motionPreset
                            : ""}
                      </div>
                    ))}
                  </div>
                );
              }

              const seed = tr.key === "a1" ? 1 : tr.key === "a2" ? 2 : 3;
              const waveColor = tr.key === "a1" ? "#3B9A74" : tr.key === "a2" ? "#7959F5" : "#4E87D9";
              const rowClips =
                tr.key === "a1"
                  ? state.voiceoverTrack
                  : tr.key === "a2"
                    ? state.bgmTrack.filter((b) => !b.label.includes("音效") && !b.label.includes("重击"))
                    : state.bgmTrack.filter((b) => b.label.includes("音效") || b.label.includes("重击"));

              return (
                <div key={tr.key} className={rowClass}>
                  {rowClips.length === 0 ? (
                    <span className="px-2 text-[10.5px] text-ink-3">
                      {tr.key === "a1"
                        ? "A1 暂无口播（可去「声音制作」生成旁白）"
                        : tr.key === "a2"
                          ? "A2 暂无配乐（可去「声音制作」搜歌或导入 MP3）"
                          : "A3 暂无音效"}
                    </span>
                  ) : (
                    <div className="relative h-6 w-full overflow-hidden rounded-lg bg-white/85 pr-20 pl-1">
                      <VideoOsWaveform seed={seed} color={waveColor} peaks={rowClips[0]?.waveformPeaks} />
                    {beatMarkers.map((b, bi) => (
                      <span
                        key={bi}
                        style={{ left: `${Math.min(99, (b / totalDur) * 100)}%` }}
                        className="pointer-events-none absolute top-0 bottom-0 w-px bg-[#FF7545]/25"
                      />
                    ))}
                    {rowClips.map((ac) => {
                      const leftPct = Math.min(98, Math.max(0, (ac.timelineStart / totalDur) * 100));
                      const widthPct = Math.max(
                        3,
                        Math.min(100 - leftPct, ((ac.sourceEnd - ac.sourceStart) / totalDur) * 100),
                      );
                      return (
                        <button
                          key={ac.id}
                          type="button"
                          onClick={() => onSeekTo(ac.timelineStart)}
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          title={`${ac.label} · ${formatNleTimecode(ac.timelineStart)}`}
                          className="absolute top-0.5 bottom-0.5 truncate rounded-md border border-black/10 bg-white/80 px-1.5 text-left text-[9.5px] font-medium text-ink shadow-2xs backdrop-blur-[2px] hover:bg-white"
                        >
                          {ac.label}
                        </button>
                      );
                    })}
                    <span className="pointer-events-none absolute top-1/2 right-1.5 z-10 -translate-y-1/2 rounded-md bg-white/95 px-1.5 py-0.5 text-[9.5px] font-medium text-ink-2 shadow-2xs ring-1 ring-black/6 tabular-nums-strict">
                      {rowClips.length} 段音轨
                    </span>
                  </div>
                  )}
                </div>
              );
            })}

            {/* 播放头指示线 */}
            <div
              style={{ left: `${playheadLeftPct}%` }}
              className="pointer-events-none absolute top-0 bottom-0 z-20 w-[2px] bg-[#FF7545]"
            >
              <span className="absolute top-0 -translate-x-1/2 rounded-b bg-[#FF7545] px-1 font-mono text-[9px] text-white tabular-nums-strict">
                {formatNleTimecode(currentTime)}
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
