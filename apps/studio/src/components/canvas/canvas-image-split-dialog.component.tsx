/**
 * 拆分弹窗：把一张图按 R×C 等分（最后一行/列吃余数），每块落成独立图片节点。
 * 预览里直接画网格线，确认前能看清块数与每块尺寸。
 */
import { useState } from "react";
import { Check, Grid2x2, Minus, Plus } from "lucide-react";

import { ImageDialogFrame } from "./canvas-image-dialog-frame.component";

const MAX = 12;
const clampCount = (value: number) => Math.min(MAX, Math.max(1, Math.round(value)));

function Stepper({ label, value, onChange }: { label: string; value: number; onChange: (next: number) => void }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-6 text-[10px] text-fg-muted">{label}</span>
      <div className="flex items-center gap-1 rounded-[6px] border border-hairline bg-canvas px-1 py-0.5">
        <button
          type="button"
          aria-label={`减少${label}`}
          className="rounded p-0.5 text-fg-muted hover:bg-surface hover:text-fg"
          onClick={() => onChange(clampCount(value - 1))}
        >
          <Minus size={11} />
        </button>
        <span className="w-6 text-center text-[11px] tabular-nums text-fg">{value}</span>
        <button
          type="button"
          aria-label={`增加${label}`}
          className="rounded p-0.5 text-fg-muted hover:bg-surface hover:text-fg"
          onClick={() => onChange(clampCount(value + 1))}
        >
          <Plus size={11} />
        </button>
      </div>
    </div>
  );
}

export function CanvasImageSplitDialog({
  src,
  busy,
  onClose,
  onConfirm,
}: {
  src: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (rows: number, columns: number) => void;
}) {
  const [rows, setRows] = useState(2);
  const [columns, setColumns] = useState(2);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const total = rows * columns;
  const cell = natural
    ? {
        width: Math.floor(natural.width / columns),
        height: Math.floor(natural.height / rows),
      }
    : null;
  const tooSmall = Boolean(cell && (cell.width < 8 || cell.height < 8));

  return (
    <ImageDialogFrame
      title="拆分图片"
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
            disabled={busy || tooSmall}
            className="flex items-center gap-1 rounded-[6px] bg-brand px-3 py-1 text-[11px] text-white hover:bg-brand-hover disabled:opacity-50"
            onClick={() => onConfirm(rows, columns)}
          >
            <Check size={12} /> {busy ? "处理中…" : `拆成 ${total} 块`}
          </button>
        </>
      }
    >
      <div className="flex flex-col items-center gap-3">
        <div className="relative inline-block max-w-full select-none overflow-hidden rounded-[6px] bg-black/20">
          <img
            src={src}
            alt="待拆分图片"
            draggable={false}
            className="block max-h-[56vh] max-w-full"
            onLoad={(event) =>
              setNatural({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
            }
          />
          {Array.from({ length: columns - 1 }, (_, index) => (
            <span
              key={`c${index}`}
              className="pointer-events-none absolute inset-y-0 border-l border-white/70"
              style={{ left: `${((index + 1) / columns) * 100}%` }}
            />
          ))}
          {Array.from({ length: rows - 1 }, (_, index) => (
            <span
              key={`r${index}`}
              className="pointer-events-none absolute inset-x-0 border-t border-white/70"
              style={{ top: `${((index + 1) / rows) * 100}%` }}
            />
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-center gap-4">
          <Stepper label="行" value={rows} onChange={setRows} />
          <Stepper label="列" value={columns} onChange={setColumns} />
          <span className="flex items-center gap-1 text-[10px] text-fg-muted">
            <Grid2x2 size={11} />
            {cell ? `每块约 ${cell.width} × ${cell.height}px` : "—"}
          </span>
        </div>
        {tooSmall && <p className="text-[10px] text-destructive">块太小了：每块至少 8px，减少行列数。</p>}
      </div>
    </ImageDialogFrame>
  );
}
