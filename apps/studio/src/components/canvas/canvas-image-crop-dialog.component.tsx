/**
 * 裁剪弹窗（对齐 infinite-canvas 的 crop dialog，去掉缩放/平移底盘，保留核心）。
 *
 * 交互：拖动选框移动，拖四角改大小；比例预设会把选框收成目标比例。
 * 确认时换算成**源图像素坐标**交给 Rust —— 前端只算比例，不做像素操作。
 */
import { useEffect, useRef, useState } from "react";
import { Check, RotateCcw, Scissors } from "lucide-react";

import { ImageDialogFrame } from "./canvas-image-dialog-frame.component";

type Crop = { x: number; y: number; w: number; h: number };
type Corner = "nw" | "ne" | "se" | "sw";

const DEFAULT_CROP: Crop = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
const MIN_SIZE = 0.05;
const PRESETS: { id: string; label: string; ratio: number | "free" | "original" }[] = [
  { id: "free", label: "自由", ratio: "free" },
  { id: "original", label: "原图", ratio: "original" },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "3:4", label: "3:4", ratio: 3 / 4 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "9:16", label: "9:16", ratio: 9 / 16 },
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function CanvasImageCropDialog({
  src,
  busy,
  onClose,
  onConfirm,
}: {
  src: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (rect: { x: number; y: number; width: number; height: number }) => void;
}) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [crop, setCrop] = useState<Crop>(DEFAULT_CROP);
  const [preset, setPreset] = useState("free");
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setCrop(DEFAULT_CROP);
      setPreset("free");
    }, 0);
    return () => window.clearTimeout(t);
  }, [src]);

  const ratioOf = (id: string, image: { width: number; height: number } | null): number | null => {
    const found = PRESETS.find((item) => item.id === id);
    if (!found || found.ratio === "free") return null;
    if (found.ratio === "original") return image ? image.width / image.height : null;
    return found.ratio;
  };

  /** 让选框收成目标像素比例（在归一化坐标里换算）。 */
  const fitCropToRatio = (current: Crop, ratio: number, image: { width: number; height: number }) => {
    const centerX = current.x + current.w / 2;
    const centerY = current.y + current.h / 2;
    let width = current.w;
    let height = current.h;
    // 归一化比例 = (w * W) / (h * H)
    const heightFromWidth = (width * image.width) / (ratio * image.height);
    if (heightFromWidth <= 1) {
      height = Math.max(MIN_SIZE, heightFromWidth);
    } else {
      width = 1;
      height = Math.max(MIN_SIZE, (image.width / (ratio * image.height)) || 1);
    }
    width = clamp(width, MIN_SIZE, 1);
    height = clamp(height, MIN_SIZE, 1);
    if (width * image.width < 4 || height * image.height < 4) return current;
    return {
      x: clamp(centerX - width / 2, 0, 1 - width),
      y: clamp(centerY - height / 2, 0, 1 - height),
      w: width,
      h: height,
    };
  };

  const applyPreset = (id: string) => {
    setPreset(id);
    const ratio = ratioOf(id, natural);
    if (ratio && natural) setCrop((current) => fitCropToRatio(current, ratio, natural));
  };

  const startDrag = (mode: "move" | Corner, event: React.PointerEvent) => {
    if (busy) return;
    const box = boxRef.current?.getBoundingClientRect();
    if (!box) return;
    event.preventDefault();
    event.stopPropagation();
    const start = { x: event.clientX, y: event.clientY, crop };
    const ratio = ratioOf(preset, natural);
    const move = (moveEvent: PointerEvent) => {
      const dx = (moveEvent.clientX - start.x) / box.width;
      const dy = (moveEvent.clientY - start.y) / box.height;
      if (mode === "move") {
        setCrop({
          ...start.crop,
          x: clamp(start.crop.x + dx, 0, 1 - start.crop.w),
          y: clamp(start.crop.y + dy, 0, 1 - start.crop.h),
        });
        return;
      }
      const right = start.crop.x + start.crop.w;
      const bottom = start.crop.y + start.crop.h;
      let x = start.crop.x;
      let y = start.crop.y;
      let w = start.crop.w;
      let h = start.crop.h;
      if (mode === "nw" || mode === "sw") {
        x = clamp(start.crop.x + dx, 0, right - MIN_SIZE);
        w = right - x;
      } else {
        w = clamp(start.crop.w + dx, MIN_SIZE, 1 - start.crop.x);
      }
      if (mode === "nw" || mode === "ne") {
        y = clamp(start.crop.y + dy, 0, bottom - MIN_SIZE);
        h = bottom - y;
      } else {
        h = clamp(start.crop.h + dy, MIN_SIZE, 1 - start.crop.y);
      }
      // 锁定比例时以宽为准，高跟着换算；贴边时允许反向收
      if (ratio && natural) {
        h = clamp((w * natural.width) / (ratio * natural.height), MIN_SIZE, 1);
        if (mode === "nw" || mode === "ne") y = clamp(bottom - h, 0, 1 - h);
        if (y + h > 1) {
          h = 1 - y;
          w = clamp((h * ratio * natural.height) / natural.width, MIN_SIZE, 1);
        }
      }
      setCrop({ x, y, w, h });
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const pixels = natural
    ? {
        width: Math.max(2, Math.round(crop.w * natural.width)),
        height: Math.max(2, Math.round(crop.h * natural.height)),
        x: Math.round(crop.x * natural.width),
        y: Math.round(crop.y * natural.height),
      }
    : null;

  return (
    <ImageDialogFrame
      title="裁剪图片"
      hint={natural ? `原图 ${natural.width} × ${natural.height}` : "读取尺寸…"}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="flex items-center gap-1 rounded-[6px] border border-hairline bg-canvas px-2.5 py-1 text-[11px] text-fg-muted hover:text-fg"
            onClick={() => setCrop(DEFAULT_CROP)}
          >
            <RotateCcw size={12} /> 重置
          </button>
          <button
            type="button"
            className="rounded-[6px] border border-hairline bg-canvas px-3 py-1 text-[11px] text-fg-muted hover:text-fg"
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            disabled={!pixels || busy}
            className="flex items-center gap-1 rounded-[6px] bg-brand px-3 py-1 text-[11px] text-white hover:bg-brand-hover disabled:opacity-50"
            onClick={() => pixels && onConfirm({ x: pixels.x, y: pixels.y, width: pixels.width, height: pixels.height })}
          >
            <Check size={12} /> {busy ? "处理中…" : "裁剪"}
          </button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-3">
        <div
          ref={boxRef}
          className="relative inline-block max-w-full select-none overflow-hidden rounded-[6px] bg-black/20"
          data-crop-stage
        >
          <img
            src={src}
            alt="待裁剪图片"
            draggable={false}
            className="block max-h-[58vh] max-w-full"
            onLoad={(event) =>
              setNatural({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
            }
          />
          <div
            className="absolute cursor-move border border-white/95 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]"
            style={{
              left: `${crop.x * 100}%`,
              top: `${crop.y * 100}%`,
              width: `${crop.w * 100}%`,
              height: `${crop.h * 100}%`,
            }}
            onPointerDown={(event) => startDrag("move", event)}
          >
            <div className="pointer-events-none absolute inset-x-0 top-1/3 border-t border-white/40" />
            <div className="pointer-events-none absolute inset-x-0 top-2/3 border-t border-white/40" />
            <div className="pointer-events-none absolute inset-y-0 left-1/3 border-l border-white/40" />
            <div className="pointer-events-none absolute inset-y-0 left-2/3 border-l border-white/40" />
            {(["nw", "ne", "se", "sw"] as Corner[]).map((corner) => (
              <button
                key={corner}
                type="button"
                aria-label={`调整裁剪框 ${corner}`}
                className="absolute size-2.5 rounded-full border border-black/60 bg-white"
                style={{
                  left: corner === "nw" || corner === "sw" ? 0 : "100%",
                  top: corner === "nw" || corner === "ne" ? 0 : "100%",
                  transform: "translate(-50%, -50%)",
                  cursor: `${corner}-resize`,
                }}
                onPointerDown={(event) => startDrag(corner, event)}
              />
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-1">
          {PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => applyPreset(item.id)}
              className={`rounded-full px-2 py-0.5 text-[10px] ${
                preset === item.id
                  ? "bg-brand-soft text-brand"
                  : "border border-hairline text-fg-muted hover:text-fg"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-[10px] text-fg-muted">
          <span className="flex items-center gap-1">
            <Scissors size={11} />
            {pixels ? `${pixels.width} × ${pixels.height}px` : "—"}
          </span>
          <span>拖动选框移动 · 拖四角改大小</span>
        </div>
      </div>
    </ImageDialogFrame>
  );
}
