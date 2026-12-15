/**
 * 多轨时间线（PRD FR-T3）。
 *
 * 六轨：场次 / 镜头 / 台词 / 人声 / 配乐 / 音效（◆候选）；
 * 红色播放头贯穿刻度与全部轨道；点任意轨道项 → 跳到那里并选中对应镜。
 * 颜色用 PRD §7 给定的值（原样照抄，不换成主题色）。
 *
 * 滚轮缩放（P3）：容器上挂非 passive 原生 wheel（React 根节点的 onWheel 是 passive 的，
 * `preventDefault` 会失效），一格 100px ≈ ×1.5，clamp 4..240，与 +/- 按钮同口径。
 * 「向光标缩放」的 scrollLeft 还原算式在 `lapian-timeline.anchor.ts`（.ts 便于 node 回归
 * import 同一份实现；T2-ANCHOR-01：横向滚过之后必须扣掉缩放前的 scrollLeft）。
 */
import { Minus, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";

import { assetUrl } from "../../lib/api";
import type { LapianData } from "../../lib/lapian/types";
import { clock } from "../../lib/lapian/derive";
import { anchorScrollLeft, type ZoomAnchor } from "./lapian-timeline.anchor";

/** 缩放范围：与 +/- 按钮同口径（hook 默认 24 px/秒）。 */
const MIN_ZOOM = 4;
const MAX_ZOOM = 240;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

const COLOR = {
  scene: ["#e8eef8", "#f5ece0"],
  excluded: "#f3d7d7",
  shot: "#fbfaf7",
  lines: "#a46ad6",
  voice: "#7aa7e0",
  music: "#e0a35c",
  sfx: "#d6455d",
  playhead: "#c2410c",
};

/** 刻度间隔（秒）：缩放越小，格子越大。 */
function tickStep(zoom: number): number {
  if (zoom >= 60) return 5;
  if (zoom >= 30) return 10;
  if (zoom >= 15) return 20;
  return 30;
}

export function LapianTimeline({
  data,
  currentShotId,
  currentTime,
  zoom,
  onZoom,
  onSeek,
  onPickShot,
}: {
  data: LapianData;
  currentShotId: number;
  currentTime: number;
  zoom: number;
  onZoom: (value: number) => void;
  onSeek: (seconds: number) => void;
  onPickShot: (id: number) => void;
}) {
  const duration = data.meta.totalDuration;
  const width = Math.max(640, duration * zoom);
  const px = (seconds: number) => seconds * zoom;
  const step = tickStep(zoom);
  const ticks: number[] = [];
  for (let t = 0; t <= duration; t += step) ticks.push(t);

  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  /** 缩放前光标下的时间点、光标在内容坐标系里的像素位置、以及当时的 scrollLeft（还原滚动位置用）。 */
  const anchorRef = useRef<ZoomAnchor | null>(null);

  // 滚轮缩放：React 的 onWheel 在根节点上是 passive 的（preventDefault 无效），
  // 所以这里自己挂非 passive 的原生 wheel 监听；只作用在时间线滚动容器内。
  useEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const handler = (event: WheelEvent) => {
      // Shift+滚轮留给浏览器做时间线横向滚动
      if (event.shiftKey) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1;
      const pixels = event.deltaY * unit;
      if (!pixels) return;
      event.preventDefault();
      // 一格滚轮（≈100px）与 +/- 按钮同口径：×1.5 / ÷1.5；触控板小步长按比例微调
      const steps = Math.max(-3, Math.min(3, pixels / 100));
      const next = clampZoom(zoom * Math.pow(1.5, -steps));
      if (next === zoom) return;
      // 向光标位置缩放：记下光标下的时间点、光标位置与当时的 scrollLeft，渲染后再把滚动位置挪回去
      const offset = event.clientX - content.getBoundingClientRect().left;
      anchorRef.current = { time: offset / zoom, offset, scrollLeft: el.scrollLeft };
      onZoom(next);
    };
    el.addEventListener("wheel", handler, { passive: false });
    return () => el.removeEventListener("wheel", handler);
  }, [onZoom, zoom]);

  // 宽度变了再改 scrollLeft（早于提交会被旧宽度夹住）；锚点只用一次。
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const anchor = anchorRef.current;
    if (!el || !anchor) return;
    anchorRef.current = null;
    el.scrollLeft = anchorScrollLeft(anchor, zoom);
  }, [zoom]);

  return (
    <section className="rounded-[10px] border border-hairline bg-surface">
      <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
        <h2 className="text-[13px] font-medium text-fg">时间线</h2>
        <span className="ml-auto flex items-center gap-1 text-[10px] text-fg-muted">
          缩放
          <button
            type="button"
            onClick={() => onZoom(clampZoom(zoom / 1.5))}
            className="flex h-5 w-5 items-center justify-center rounded-[4px] border border-hairline hover:border-brand hover:text-brand"
            title="缩小"
          >
            <Minus size={10} />
          </button>
          <button
            type="button"
            onClick={() => onZoom(clampZoom(zoom * 1.5))}
            className="flex h-5 w-5 items-center justify-center rounded-[4px] border border-hairline hover:border-brand hover:text-brand"
            title="放大"
          >
            <Plus size={10} />
          </button>
        </span>
      </div>

      <div ref={scrollRef} className="overflow-x-auto px-3 py-2">
        <div ref={contentRef} className="relative" style={{ width }}>
          {/* 刻度尺 */}
          <div className="relative h-5 border-b border-hairline">
            {ticks.map((t) => (
              <span
                key={t}
                className="absolute top-0 text-[9px] tabular-nums text-fg-muted"
                style={{ left: px(t) }}
              >
                {clock(t).replace(".0", "")}
              </span>
            ))}
          </div>

          {/* 场次轨 */}
          <div className="relative mt-1 h-[22px]">
            {data.scenes.map((scene, index) => (
              <button
                key={scene.id}
                type="button"
                onClick={() => onSeek(scene.start)}
                title={`第 ${scene.id} 场：${scene.title}`}
                className="absolute top-0 flex h-[22px] items-center overflow-hidden rounded-[3px] px-1.5 text-[10px] text-fg"
                style={{
                  left: px(scene.start),
                  width: Math.max(12, px(scene.end - scene.start)),
                  background: scene.notInFilm ? COLOR.excluded : COLOR.scene[index % 2],
                }}
              >
                <span className="truncate">{scene.title}</span>
              </button>
            ))}
          </div>

          {/* 镜头轨：每镜一格，当前选中镜红描边 */}
          <div className="relative mt-1 h-[42px]">
            {data.shots.map((shot) => {
              const active = shot.id === currentShotId;
              return (
                <button
                  key={shot.id}
                  type="button"
                  onClick={() => onPickShot(shot.id)}
                  title={`#${shot.id} ${clock(shot.in)}–${clock(shot.out)}`}
                  className="absolute top-0 flex h-[42px] items-start justify-start overflow-hidden rounded-[3px] border p-0.5 text-[9px]"
                  style={{
                    left: px(shot.in),
                    width: Math.max(6, px(shot.out - shot.in) - 1),
                    background: COLOR.shot,
                    backgroundImage: shot.thumbs[0] ? `url("${assetUrl(shot.thumbs[0])}")` : undefined,
                    backgroundSize: "cover",
                    backgroundPosition: "center",
                    borderColor: active ? COLOR.playhead : "#e3e1da",
                    borderWidth: active ? 2 : 1,
                  }}
                >
                  <span className="rounded-[2px] bg-black/55 px-0.5 text-white">{shot.id}</span>
                </button>
              );
            })}
          </div>

          {/* 台词轨 */}
          <div className="relative mt-1 h-[18px]">
            {data.shots
              .filter((shot) => shot.lines.length > 0)
              .map((shot) => (
                <button
                  key={shot.id}
                  type="button"
                  onClick={() => onPickShot(shot.id)}
                  title={shot.lines.join(" / ")}
                  className="absolute top-0 h-[18px] overflow-hidden rounded-[3px] px-1 text-left text-[9px] text-white"
                  style={{
                    left: px(shot.in),
                    width: Math.max(8, px(shot.out - shot.in) - 1),
                    background: COLOR.lines,
                  }}
                >
                  <span className="truncate">{shot.lines[0]}</span>
                </button>
              ))}
          </div>

          {/* 人声轨 */}
          <div className="relative mt-1 h-[12px]">
            {data.tracks.voice.map((segment, index) => (
              <div
                key={index}
                className="absolute top-0 h-[12px] rounded-[3px]"
                style={{ left: px(segment.start), width: Math.max(3, px(segment.end - segment.start)), background: COLOR.voice }}
              />
            ))}
          </div>

          {/* 配乐轨 */}
          <div className="relative mt-1 h-[12px]">
            {data.tracks.music.map((segment, index) => (
              <div
                key={index}
                className="absolute top-0 h-[12px] overflow-hidden rounded-[3px] px-1 text-[8px] text-white"
                style={{ left: px(segment.start), width: Math.max(10, px(segment.end - segment.start)), background: COLOR.music }}
              >
                {segment.label}
              </div>
            ))}
          </div>

          {/* 音效轨：◆ 候选点 */}
          <div className="relative mt-1 h-[14px]">
            {data.tracks.sfx.map((point, index) => (
              <button
                key={index}
                type="button"
                onClick={() => onSeek(point)}
                title={`音效候选 ${clock(point)}`}
                className="absolute top-[2px] h-[9px] w-[9px] rotate-45"
                style={{ left: px(point), background: COLOR.sfx }}
              />
            ))}
          </div>

          {/* 播放头 */}
          <div
            className="pointer-events-none absolute top-0 bottom-0 w-px"
            style={{ left: px(currentTime), background: COLOR.playhead }}
          >
            <div
              className="absolute -left-[4px] top-0 h-[8px] w-[9px]"
              style={{ background: COLOR.playhead, clipPath: "polygon(0 0, 100% 0, 50% 100%)" }}
            />
          </div>
        </div>
      </div>

      <div className="border-t border-hairline px-3 py-1.5 text-[10px] text-fg-muted">
        轨道：场次·镜头·台词·人声·配乐·音效（◆候选）；点任意一项跳到那里；滚轮缩放（Shift+滚轮横向滚动）
      </div>
    </section>
  );
}
