/** 视频合成的镜头列表：每张图的时长（可直接输入 / 拖拽）、运镜、顺序与删除。 */
import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, Minus, Plus, Trash2 } from "lucide-react";

import { assetUrl } from "../../lib/api";
import { imgFallback } from "../../lib/img-fallback";
import type { VideoClipInput, VideoMotion } from "../../lib/api-video";
import { CLIP_MAX_SECONDS, CLIP_MIN_SECONDS, clampClipSeconds, formatSeconds } from "./video-duration";

const MOTIONS: { value: VideoMotion; label: string }[] = [
  { value: "none", label: "静止" },
  { value: "in", label: "缓慢推近" },
  { value: "out", label: "缓慢拉远" },
  { value: "left", label: "向左平移" },
  { value: "right", label: "向右平移" },
];

/**
 * 时长输入框：可以直接敲数字（1–15 秒，支持小数）。
 *
 * 用本地草稿串而不是受控 number：清空输入框时不至于被 `Number("") = 0` 拽回 1，
 * 敲到一半的 "1." 也不会被格式化掉。敲完（Enter / 失焦）才归一化。
 */
function DurationInput({
  index,
  duration,
  onChange,
}: {
  index: number;
  duration: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (raw: string) => {
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed)) onChange(clampClipSeconds(parsed));
    setDraft(null);
  };
  return (
    <input
      type="text"
      inputMode="decimal"
      value={draft ?? formatSeconds(duration)}
      aria-label={`第 ${index + 1} 张时长（秒）`}
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        const parsed = Number.parseFloat(raw);
        // 敲得出合法值就实时生效，敲到一半（""、"1."）先留着
        if (Number.isFinite(parsed) && parsed >= CLIP_MIN_SECONDS && parsed <= CLIP_MAX_SECONDS) {
          onChange(clampClipSeconds(parsed));
        }
      }}
      onBlur={(event) => commit(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          commit(event.currentTarget.value);
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          setDraft(null);
          event.currentTarget.blur();
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          const step = (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 1 : 0.5);
          setDraft(null);
          onChange(clampClipSeconds(duration + step));
        }
      }}
      className="h-6 w-9 rounded-[4px] border border-hairline bg-canvas px-0.5 text-center text-[10px] tabular-nums text-fg outline-none focus:border-brand"
    />
  );
}

/**
 * 时长拖拽条：左右拖即改时长（1–15 秒），也支持方向键（Shift 加速）。
 *
 * 用指针事件 + setPointerCapture，鼠标拖出条外也不会断。
 */
function DurationTrack({
  index,
  duration,
  onChange,
}: {
  index: number;
  duration: number;
  onChange: (value: number) => void;
}) {
  const track = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const percent = ((clampClipSeconds(duration) - CLIP_MIN_SECONDS) / (CLIP_MAX_SECONDS - CLIP_MIN_SECONDS)) * 100;

  const applyPointer = (clientX: number) => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    onChange(clampClipSeconds(CLIP_MIN_SECONDS + ratio * (CLIP_MAX_SECONDS - CLIP_MIN_SECONDS)));
  };

  return (
    <div
      ref={track}
      role="slider"
      tabIndex={0}
      aria-label={`第 ${index + 1} 张时长拖拽`}
      aria-valuemin={CLIP_MIN_SECONDS}
      aria-valuemax={CLIP_MAX_SECONDS}
      aria-valuenow={duration}
      title="按住左右拖动改时长；也可以用方向键"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        setDragging(true);
        applyPointer(event.clientX);
      }}
      onPointerMove={(event) => {
        if (dragging) applyPointer(event.clientX);
      }}
      onPointerUp={(event) => {
        setDragging(false);
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }}
      onPointerCancel={() => setDragging(false)}
      onKeyDown={(event) => {
        const step = (event.shiftKey ? 1 : 0.1) * (event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : -1);
        if (event.key === "ArrowRight" || event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          onChange(clampClipSeconds(duration + step));
        }
      }}
      className="relative h-2 w-full cursor-ew-resize touch-none rounded-full border border-hairline bg-canvas outline-none focus:border-brand"
    >
      <div className="absolute inset-y-0 left-0 rounded-full bg-brand/35" style={{ width: `${percent}%` }} />
      <div
        className={`absolute top-1/2 h-3 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand ${
          dragging ? "opacity-100" : "opacity-80"
        }`}
        style={{ left: `${percent}%` }}
      />
    </div>
  );
}

export function VideoClipList({
  clips,
  onChange,
}: {
  clips: VideoClipInput[];
  onChange: (next: VideoClipInput[]) => void;
}) {
  if (clips.length === 0) {
    return (
      <div className="rounded-[6px] border border-dashed border-hairline px-3 py-6 text-center text-[11px] text-fg-muted">
        还没有图片。先「添加图片」，再合成。
      </div>
    );
  }

  const patch = (index: number, next: Partial<VideoClipInput>) => {
    onChange(clips.map((clip, i) => (i === index ? { ...clip, ...next } : clip)));
  };
  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= clips.length) return;
    const next = [...clips];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  return (
    <ul className="flex flex-col gap-1.5">
      {clips.map((clip, index) => (
        <li
          key={`${clip.path}-${index}`}
          className="flex items-center gap-2 rounded-[6px] border border-hairline bg-surface p-1.5"
        >
          <span className="w-4 shrink-0 text-center text-[10px] tabular-nums text-fg-muted">
            {index + 1}
          </span>
          <img
            src={assetUrl(clip.path)}
            alt={`镜头 ${index + 1}`}
            onError={imgFallback}
            className="h-11 w-16 shrink-0 rounded-[4px] object-cover"
            draggable={false}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-[10px] text-fg-muted" title={clip.path}>
              {clip.path.split(/[\\/]/).pop()}
            </span>
            <div className="flex items-center gap-1.5">
              <div className="flex items-center gap-0.5 rounded-[4px] border border-hairline px-0.5">
                <button
                  type="button"
                  aria-label="缩短时长"
                  className="px-1 text-fg-muted hover:text-fg"
                  onClick={() => patch(index, { duration: clampClipSeconds(clip.duration - 1) })}
                >
                  <Minus size={10} />
                </button>
                <DurationInput
                  index={index}
                  duration={clip.duration}
                  onChange={(value) => patch(index, { duration: value })}
                />
                <span className="text-[10px] text-fg-muted">s</span>
                <button
                  type="button"
                  aria-label="增加时长"
                  className="px-1 text-fg-muted hover:text-fg"
                  onClick={() => patch(index, { duration: clampClipSeconds(clip.duration + 1) })}
                >
                  <Plus size={10} />
                </button>
              </div>
              <select
                value={clip.motion}
                onChange={(event) => patch(index, { motion: event.target.value as VideoMotion })}
                className="h-6 rounded-[4px] border border-hairline bg-canvas px-1 text-[10px] text-fg outline-none"
                aria-label="运镜"
              >
                {MOTIONS.map((motion) => (
                  <option key={motion.value} value={motion.value}>
                    {motion.label}
                  </option>
                ))}
              </select>
            </div>
            <DurationTrack
              index={index}
              duration={clip.duration}
              onChange={(value) => patch(index, { duration: value })}
            />
            <input
              value={clip.caption ?? ""}
              onChange={(event) => patch(index, { caption: event.target.value })}
              placeholder="字幕（可选，烧进画面）"
              maxLength={120}
              className="h-6 w-full rounded-[4px] border border-hairline bg-canvas px-1.5 text-[10px] text-fg outline-none focus:border-brand"
              aria-label={`第 ${index + 1} 张字幕`}
            />
          </div>
          <div className="flex shrink-0 items-center gap-0.5 text-fg-muted">
            <button
              type="button"
              aria-label="上移"
              disabled={index === 0}
              className="rounded p-0.5 hover:bg-canvas hover:text-fg disabled:opacity-30"
              onClick={() => move(index, -1)}
            >
              <ArrowUp size={11} />
            </button>
            <button
              type="button"
              aria-label="下移"
              disabled={index === clips.length - 1}
              className="rounded p-0.5 hover:bg-canvas hover:text-fg disabled:opacity-30"
              onClick={() => move(index, 1)}
            >
              <ArrowDown size={11} />
            </button>
            <button
              type="button"
              aria-label="移除"
              className="ml-1 rounded p-0.5 hover:bg-destructive/10 hover:text-destructive"
              onClick={() => onChange(clips.filter((_, i) => i !== index))}
            >
              <Trash2 size={11} />
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}
