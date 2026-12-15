/**
 * 提示词卡片：封面 + 标题 + 摘要 + 快捷操作，整卡可点开详情。
 *
 * 瀑布流里每条高度不同（封面比例固定、摘要行数不定），所以用 `break-inside-avoid`
 * 让它整块留在同一列里。
 */
import { Copy, ImagePlus, Star, StarOff, Trash2 } from "lucide-react";

import type { LocalPrompt, PromptView } from "../../lib/api";
import { imgFallback } from "../../lib/img-fallback";

export function PromptCard({
  item,
  localItem,
  favorited,
  copied,
  onOpen,
  onCopy,
  onUse,
  onFavorite,
  onDelete,
}: {
  item: PromptView | LocalPrompt;
  /** 收藏/我的 里的条目：没有「收藏」按钮，改成「删除」 */
  localItem: boolean;
  favorited: boolean;
  copied: boolean;
  onOpen: () => void;
  onCopy: () => void;
  onUse?: () => void;
  onFavorite: () => void;
  onDelete: () => void;
}) {
  const cover = "coverUrl" in item ? (item.coverUrl ?? "") : "";
  return (
    <article
      onClick={onOpen}
      onKeyDown={(event) => {
        // 键盘可达：整卡是"打开详情"的入口，必须能用 Enter / 空格触发。
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`${item.title || "（无标题）"}：打开查看完整提示词`}
      className="group mb-3 block cursor-pointer break-inside-avoid overflow-hidden rounded-xl border border-hairline bg-surface transition-all hover:-translate-y-0.5 hover:border-[#bfc7bc] hover:shadow-[0_4px_16px_rgba(0,0,0,0.06)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
      title="点开看完整原文"
    >
      <div className="relative">
        {cover ? (
          <img
            src={cover}
            onError={imgFallback}
            alt={item.title}
            loading="lazy"
            decoding="async"
            className="w-full bg-canvas object-cover transition-transform duration-500 ease-out group-hover:scale-[1.06]"
            style={{ aspectRatio: "4 / 3" }}
          />
        ) : (
          <div
            className="flex w-full items-center justify-center bg-canvas text-[10px] text-fg-muted"
            style={{ aspectRatio: "4 / 3" }}
          >
            没有封面图
          </div>
        )}
        {/* 常驻底部渐变 + 标题压图上：对齐参考站（aiart.pics）的图卡样式 */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 px-2.5 pb-2">
          <span
            className="block truncate text-[11px] font-medium text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]"
            title={item.title}
          >
            {item.title || "（无标题）"}
          </span>
        </div>
        {/* 悬停时才浮出的操作条：不悬停不挡画面 */}
        <div
          className="absolute inset-x-0 bottom-0 flex items-center justify-end gap-3 bg-gradient-to-t from-black/80 to-transparent px-2.5 py-2 pb-7 opacity-0 transition-opacity group-hover:opacity-100"
          onClick={(event) => event.stopPropagation()}
        >
          <button
            className="flex items-center gap-1 text-[10px] text-white/90 hover:text-white"
            onClick={onCopy}
          >
            <Copy size={11} strokeWidth={2} />
            {copied ? "已复制" : "复制"}
          </button>
          {onUse && (
            <button
              className="flex items-center gap-1 text-[10px] text-white/90 hover:text-white"
              onClick={onUse}
              title="把提示词带到创作台"
            >
              <ImagePlus size={11} strokeWidth={2} />
              用它生成
            </button>
          )}
          {localItem ? (
            <button
              className="flex items-center gap-1 text-[10px] text-red-200 hover:text-red-100"
              onClick={onDelete}
              title="从本地删除"
            >
              <Trash2 size={11} strokeWidth={2} />
              删除
            </button>
          ) : (
            <button
              className="flex items-center gap-1 text-[10px] text-amber-200 hover:text-amber-100"
              onClick={onFavorite}
              title={favorited ? "取消收藏" : "收藏到本地"}
            >
              {favorited ? <StarOff size={11} strokeWidth={2} /> : <Star size={11} strokeWidth={2} />}
              {favorited ? "已收藏" : "收藏"}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-1 px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-[11px] text-fg-muted" title={item.title}>
            {item.category || "未分类"}
          </span>
          <span className="shrink-0 text-[10px] text-fg-muted">{item.id}</span>
        </div>
        <p className="line-clamp-3 whitespace-pre-wrap text-[11px] leading-relaxed text-fg-muted">
          {item.prompt}
        </p>
        {item.source && (
          <span className="text-[10px] text-fg-muted/70">{item.source}</span>
        )}
      </div>
    </article>
  );
}
