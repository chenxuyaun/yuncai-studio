/**
 * 提示词详情弹窗：完整原文 + 封面图 + 复制 / 用它生成 / 收藏。
 *
 * 照 `PromptDrawer` 的路子用 shadcn Dialog，不另造一套。
 */
import { useState } from "react";
import { Check, Copy, ImagePlus, Star, StarOff } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { LocalPrompt, PromptView } from "../../lib/api";
import { imgFallback } from "../../lib/img-fallback";

export function PromptDetailDialog({
  item,
  open,
  favorited,
  onClose,
  onCopy,
  onUse,
  onToggleFavorite,
}: {
  item: PromptView | LocalPrompt | null;
  open: boolean;
  favorited: boolean;
  onClose: () => void;
  onCopy: (text: string) => void;
  onUse?: (prompt: string) => void;
  onToggleFavorite?: () => void;
}) {
  // 复制成功要有反馈：只弹一次 toast 用户容易错过，按钮就地变「已复制」更稳。
  const [copied, setCopied] = useState(false);

  if (!item) return null;
  const cover = "coverUrl" in item ? item.coverUrl : "";

  const copyNow = () => {
    onCopy(item.prompt);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[720px] gap-0 p-0">
        <DialogHeader className="border-b border-hairline px-5 py-4">
          <DialogTitle className="flex items-center gap-2 text-[15px] font-semibold">
            <span className="min-w-0 truncate">{item.title || "（无标题）"}</span>
            <span className="shrink-0 text-[11px] font-normal text-fg-muted">
              {item.category}
              {item.source ? ` · ${item.source}` : ""}
            </span>
          </DialogTitle>
        </DialogHeader>

        <div className="flex max-h-[70vh] flex-col gap-3 overflow-auto px-5 py-4">
          {cover ? (
            <img
              src={cover}
              onError={imgFallback}
              alt={item.title}
              className="max-h-[280px] w-full rounded-[6px] border border-hairline bg-canvas object-contain"
            />
          ) : (
            <div className="flex h-[120px] items-center justify-center rounded-[6px] border border-dashed border-hairline text-[11px] text-fg-muted">
              这条没有封面图
            </div>
          )}
          <p className="whitespace-pre-wrap break-words text-[12px] leading-[1.8] text-fg">
            {item.prompt}
          </p>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-hairline px-5 py-3">
          {onToggleFavorite && (
            <button
              type="button"
              onClick={onToggleFavorite}
              className="flex h-[30px] items-center gap-1.5 rounded-[6px] border border-hairline px-2.5 text-[12px] text-fg-muted hover:text-fg"
            >
              {favorited ? <StarOff size={12} strokeWidth={1.8} /> : <Star size={12} strokeWidth={1.8} />}
              {favorited ? "取消收藏" : "收藏"}
            </button>
          )}
          <button
            type="button"
            onClick={copyNow}
            aria-label={copied ? "已复制到剪贴板" : "复制完整提示词"}
            data-prompt-copied={copied ? "true" : "false"}
            className={`flex h-[30px] items-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] ${
              copied
                ? "border-brand/40 bg-brand-soft text-brand"
                : "border-hairline text-fg-muted hover:text-fg"
            }`}
          >
            {copied ? <Check size={12} strokeWidth={2} /> : <Copy size={12} strokeWidth={1.8} />}
            {copied ? "已复制" : "复制原文"}
          </button>
          {onUse && (
            <button
              type="button"
              onClick={() => onUse(item.prompt)}
              className="flex h-[30px] items-center gap-1.5 rounded-[6px] bg-brand px-2.5 text-[12px] text-white hover:bg-brand-hover"
            >
              <ImagePlus size={12} strokeWidth={1.8} />
              用它生成
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
