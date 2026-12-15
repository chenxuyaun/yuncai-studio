/** 资产卡片：图片显示缩略图，文本显示正文摘要；底部三个动作（多选时换成勾选）。 */
import { Check, FileText, Image as ImageIcon, Pencil, PlusSquare, Trash2 } from "lucide-react";

import { assetUrl } from "../../lib/api";
import { imgFallback } from "../../lib/img-fallback";
import type { Asset } from "../../lib/assets";

export function AssetCard({
  asset,
  selecting = false,
  checked = false,
  onToggle,
  onUse,
  onEdit,
  onDelete,
}: {
  asset: Asset;
  selecting?: boolean;
  checked?: boolean;
  onToggle?: () => void;
  onUse: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const isImage = asset.kind === "image";
  return (
    <div
      data-asset-id={asset.id}
      onClick={selecting ? onToggle : undefined}
      className={`group relative flex flex-col overflow-hidden rounded-[8px] border bg-surface transition-colors ${
        checked
          ? "border-brand ring-1 ring-brand"
          : selecting
            ? "border-hairline hover:border-brand/50"
            : "border-hairline hover:border-brand/40"
      }`}
    >
      {selecting && (
        <span
          className={`absolute left-1.5 top-1.5 z-10 flex size-4 items-center justify-center rounded-[3px] border ${
            checked ? "border-brand bg-brand text-white" : "border-white/80 bg-black/35 text-transparent"
          }`}
          aria-hidden
        >
          <Check size={10} />
        </span>
      )}
      <div className="relative flex h-32 items-center justify-center overflow-hidden bg-canvas">
        {isImage ? (
          <img
            src={assetUrl(asset.content)}
            alt={asset.title}
            onError={imgFallback}
            className="h-full w-full object-cover"
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full items-start gap-2 overflow-hidden p-3 pr-10">
            <FileText size={14} className="mt-0.5 shrink-0 text-fg-muted" />
            <p className="line-clamp-5 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-fg-muted">
              {asset.content}
            </p>
          </div>
        )}
        <span className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-[9px] text-white/90">
          {isImage ? <ImageIcon size={9} /> : <FileText size={9} />}
          {isImage ? "图片" : "文本"}
        </span>
        {isImage && asset.width && asset.height && !selecting && (
          <span className="absolute left-1.5 top-1.5 rounded bg-black/55 px-1.5 py-0.5 text-[9px] text-white/85">
            {asset.width} × {asset.height}
          </span>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-1 px-3 py-2">
        <div className="truncate text-[12px] text-fg" title={asset.title}>
          {asset.title}
        </div>
        {asset.prompt && (
          <p className="line-clamp-1 text-[10px] leading-relaxed text-fg-muted" title={asset.prompt}>
            {asset.prompt}
          </p>
        )}
        {asset.tags.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {asset.tags.slice(0, 4).map((tag) => (
              <span
                key={tag}
                className="rounded bg-canvas px-1.5 py-0.5 text-[9px] text-fg-muted"
              >
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>

      {!selecting && (
        <div className="flex items-center gap-1 border-t border-hairline px-2 py-1.5 text-[10px] text-fg-muted">
          <button
            type="button"
            onClick={onUse}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-brand-soft hover:text-brand"
            title="加入当前画布（会切到画布页）"
          >
            <PlusSquare size={11} /> 加入画布
          </button>
          <button
            type="button"
            onClick={onEdit}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-canvas hover:text-fg"
            title="编辑素材信息"
          >
            <Pencil size={11} /> 编辑
          </button>
          <button
            type="button"
            onClick={onDelete}
            className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-destructive/10 hover:text-destructive"
            title="删除素材"
          >
            <Trash2 size={11} /> 删除
          </button>
        </div>
      )}
    </div>
  );
}
