/**
 * 放大弹窗：本地插值（Lanczos）2/3/4 倍。
 *
 * 诚实标注：这不是 AI 超分，不补细节。真正的超分要图像模型支持，
 * 当前通道没有这个能力，所以这里只承诺「像素变多、边缘更顺」。
 */
import { useState } from "react";
import { Check, ZoomIn } from "lucide-react";

import { ImageDialogFrame } from "./canvas-image-dialog-frame.component";

const FACTORS = [2, 3, 4];
const MAX_EDGE = 8192;

export function CanvasImageUpscaleDialog({
  src,
  busy,
  onClose,
  onConfirm,
}: {
  src: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (factor: number) => void;
}) {
  const [factor, setFactor] = useState(2);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const target = natural
    ? { width: natural.width * factor, height: natural.height * factor }
    : null;
  const tooLarge = Boolean(target && (target.width > MAX_EDGE || target.height > MAX_EDGE));

  return (
    <ImageDialogFrame
      title="放大图片"
      hint={natural ? `原图 ${natural.width} × ${natural.height}` : "读取尺寸…"}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="rounded-[6px] border border-hairline bg-canvas px-3 py-1 text-[11px] text-fg-muted hover:text-fg"
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy || tooLarge}
            className="flex items-center gap-1 rounded-[6px] bg-brand px-3 py-1 text-[11px] text-white hover:bg-brand-hover disabled:opacity-50"
            onClick={() => onConfirm(factor)}
          >
            <Check size={12} /> {busy ? "处理中…" : `放大 ${factor} 倍`}
          </button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-4">
        <img
          src={src}
          alt="待放大图片"
          draggable={false}
          className="max-h-[46vh] max-w-full rounded-[6px] object-contain"
          onLoad={(event) =>
            setNatural({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
        />
        <div className="flex flex-wrap items-center justify-center gap-2">
          {FACTORS.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setFactor(value)}
              className={`flex items-center gap-1 rounded-[6px] border px-3 py-1.5 text-[11px] ${
                factor === value
                  ? "border-brand bg-brand-soft text-brand"
                  : "border-hairline text-fg-muted hover:text-fg"
              }`}
            >
              <ZoomIn size={12} /> {value}×
            </button>
          ))}
        </div>
        <p className="text-[10px] text-fg-muted">
          {target ? `输出 ${target.width} × ${target.height}px` : "—"} ·
          本地 Lanczos 插值放大，不补画面细节（AI 超分需要图像模型支持）
        </p>
        {tooLarge && (
          <p className="text-[10px] text-destructive">输出超过 {MAX_EDGE}px，先裁剪再用更小倍数。</p>
        )}
      </div>
    </ImageDialogFrame>
  );
}
