/** 视频输出参数：比例 / 分辨率 / 画面适配 / 转场（含转场时长）/ 配乐。 */
import { Music, X } from "lucide-react";

import {
  pickMusic,
  resolutionFor,
  type VideoQuality,
  type VideoRatio,
  type VideoTransition,
} from "../../lib/api-video";
import {
  DEFAULT_TRANSITION_SECONDS,
  TRANSITION_MAX_SECONDS,
  TRANSITION_MIN_SECONDS,
  clampTransitionSeconds,
  formatSeconds,
  usesXfadeTransition,
} from "./video-duration";

const RATIOS: VideoRatio[] = ["16:9", "9:16", "1:1", "4:3"];
const QUALITIES: VideoQuality[] = ["720p", "1080p"];
const TRANSITIONS: [VideoTransition, string][] = [
  ["none", "硬切"],
  ["fade", "淡入淡出"],
  ["slide", "滑动"],
  ["up", "上滑"],
  ["zoom", "推近"],
];
const FITS: ["cover" | "contain", string][] = [
  ["cover", "铺满（裁切）"],
  ["contain", "完整（留黑边）"],
];

export function VideoSettingsPanel({
  ratio,
  onRatio,
  quality,
  onQuality,
  fit,
  onFit,
  transition,
  onTransition,
  transitionDuration,
  onTransitionDuration,
  music,
  onMusic,
  musicVolume,
  onMusicVolume,
}: {
  ratio: VideoRatio;
  onRatio: (value: VideoRatio) => void;
  quality: VideoQuality;
  onQuality: (value: VideoQuality) => void;
  fit: "cover" | "contain";
  onFit: (value: "cover" | "contain") => void;
  transition: VideoTransition;
  onTransition: (value: VideoTransition) => void;
  /** xfade 转场的重叠时长（0.1–3.0 秒）；与后端 render 同一个值 */
  transitionDuration: number;
  onTransitionDuration: (value: number) => void;
  music: string | null;
  onMusic: (value: string | null) => void;
  musicVolume: number;
  onMusicVolume: (value: number) => void;
}) {
  const resolution = resolutionFor(ratio, quality);
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-fg-muted">比例</div>
          <div className="flex flex-wrap gap-1">
            {RATIOS.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => onRatio(value)}
                className={`rounded-full px-2.5 py-1 text-[11px] ${
                  ratio === value
                    ? "bg-brand-soft text-brand"
                    : "border border-hairline text-fg-muted hover:text-fg"
                }`}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="mb-1 text-[10px] uppercase tracking-wide text-fg-muted">分辨率</div>
          <div className="flex gap-1">
            {QUALITIES.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => onQuality(value)}
                className={`rounded-full px-2.5 py-1 text-[11px] ${
                  quality === value
                    ? "bg-brand-soft text-brand"
                    : "border border-hairline text-fg-muted hover:text-fg"
                }`}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-fg-muted">
        <span className="uppercase tracking-wide">画面</span>
        {FITS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => onFit(value)}
            className={`rounded-full px-2 py-0.5 ${
              fit === value ? "bg-brand-soft text-brand" : "border border-hairline hover:text-fg"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[10px] text-fg-muted">
        <span>
          输出 {resolution.width} × {resolution.height} · 30fps
        </span>
        <span className="flex items-center gap-1">
          转场
          {TRANSITIONS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => onTransition(value)}
              className={`rounded-full px-2 py-0.5 ${
                transition === value
                  ? "bg-brand-soft text-brand"
                  : "border border-hairline hover:text-fg"
              }`}
            >
              {label}
            </button>
          ))}
        </span>
      </div>

      {usesXfadeTransition(transition) && (
        // 转场时长只对 xfade（滑动/上滑/推近）有意义：它同时决定重叠区、总时长与字幕时间轴
        <div className="flex items-center gap-2 text-[10px] text-fg-muted">
          <span className="shrink-0">转场时长</span>
          <input
            type="range"
            min={TRANSITION_MIN_SECONDS}
            max={TRANSITION_MAX_SECONDS}
            step={0.1}
            value={transitionDuration}
            onChange={(event) => onTransitionDuration(Number(event.target.value))}
            aria-label="转场时长"
            className="h-1 w-24 accent-brand"
          />
          <input
            type="text"
            inputMode="decimal"
            value={formatSeconds(transitionDuration)}
            aria-label="转场时长（秒）"
            onChange={(event) => {
              const parsed = Number.parseFloat(event.target.value);
              // 敲得出合法值就实时生效；非法输入留在框里，失焦 / 下次合法输入再归一
              if (Number.isFinite(parsed)) onTransitionDuration(clampTransitionSeconds(parsed));
            }}
            onBlur={(event) => {
              const parsed = Number.parseFloat(event.target.value);
              onTransitionDuration(
                Number.isFinite(parsed) ? clampTransitionSeconds(parsed) : DEFAULT_TRANSITION_SECONDS,
              );
            }}
            className="h-6 w-10 rounded-[4px] border border-hairline bg-canvas px-0.5 text-center text-[10px] tabular-nums text-fg outline-none focus:border-brand"
          />
          <span>s</span>
          <span className="text-[9px] text-fg-muted/80">
            滑动/上滑/推近的重叠时长，会按比例缩短总时长
          </span>
        </div>
      )}

      <div className="rounded-[6px] border border-hairline px-2.5 py-1.5 text-[10px] text-fg-muted">
        <div className="flex items-center gap-2">
          <Music size={12} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate" title={music ?? ""}>
            {music ? music.split(/[\\/]/).pop() : "配乐（可选，本地音频）"}
          </span>
          <button
            type="button"
            onClick={async () => onMusic(await pickMusic())}
            className="shrink-0 underline hover:text-fg"
          >
            选择
          </button>
          {music && (
            <button
              type="button"
              onClick={() => onMusic(null)}
              aria-label="移除配乐"
              className="shrink-0"
            >
              <X size={11} />
            </button>
          )}
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <span className="shrink-0">音量</span>
          <input
            type="range"
            min={0}
            max={150}
            step={5}
            value={Math.round(musicVolume * 100)}
            onChange={(event) => onMusicVolume(Number(event.target.value) / 100)}
            disabled={!music}
            aria-label="配乐音量"
            className="h-1 flex-1 accent-brand disabled:opacity-40"
          />
          <span className="w-8 shrink-0 text-right tabular-nums">
            {Math.round(musicVolume * 100)}%
          </span>
        </div>
        <p className="mt-1 text-[9px] text-fg-muted/80">配乐在成片结尾自动淡出 1.2 秒。</p>
      </div>
    </>
  );
}
