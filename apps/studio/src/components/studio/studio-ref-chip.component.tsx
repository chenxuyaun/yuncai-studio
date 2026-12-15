/** 输入区上方的引用 chip：本轮要带哪张图（显式，可移除）。 */
import { ImageOff, Pin, X } from "lucide-react";

import { assetUrl, inTauri } from "../../lib/api";
import type { ImageRef } from "../../lib/studioTurns";
import { imgFallback } from "../../lib/img-fallback";

export function StudioRefChip({
  image,
  fromBase,
  onRemove,
}: {
  image: ImageRef;
  /** 这个引用来自「固定基准」还是本轮临时引用 */
  fromBase: boolean;
  onRemove: () => void;
}) {
  return (
    <div
      className="chat-enter flex items-center gap-2 rounded-[6px] border border-hairline bg-canvas px-2 py-1.5"
      data-field="studio-ref"
    >
      {inTauri || image.path.startsWith("http") ? (
        <img
          src={assetUrl(image.path)}
          onError={imgFallback}
          alt={image.name}
          className="h-8 w-8 shrink-0 rounded-[4px] border border-hairline bg-surface object-cover"
        />
      ) : (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-dashed border-hairline text-fg-muted">
          <ImageOff size={12} strokeWidth={1.8} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] text-fg">{image.name}</span>
        <span className="flex items-center gap-1 text-[10px] text-fg-muted">
          {fromBase ? (
            <>
              <Pin size={9} strokeWidth={2} /> 固定基准
            </>
          ) : (
            "本轮引用"
          )}
        </span>
      </span>
      <button
        type="button"
        onClick={onRemove}
        className="shrink-0 rounded p-1 text-fg-muted hover:text-fg"
        title={fromBase ? "解除固定基准" : "本轮不带这张图"}
      >
        <X size={12} strokeWidth={2} />
      </button>
    </div>
  );
}
