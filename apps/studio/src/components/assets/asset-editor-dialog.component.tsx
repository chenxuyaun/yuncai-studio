/**
 * 资产编辑弹窗：新建文本素材 / 编辑任意素材的标题、提示词、标签与正文。
 * 图片素材的路径只读（文件已经在 assets/ 里，不在 UI 里搬来搬去）。
 */
import { useEffect, useState } from "react";
import { FileText, Image as ImageIcon, X } from "lucide-react";

import { assetUrl } from "../../lib/api";
import { imgFallback } from "../../lib/img-fallback";
import type { Asset } from "../../lib/assets";

const parseTags = (value: string): string[] =>
  value
    .split(/[,，\s]+/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 12);

export function AssetEditorDialog({
  asset,
  open,
  onClose,
  onSave,
}: {
  /** null = 新建文本素材 */
  asset: Asset | null;
  open: boolean;
  onClose: () => void;
  onSave: (patch: { title: string; content: string; prompt?: string; tags: string[] }) => void;
}) {
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [prompt, setPrompt] = useState("");
  const [tags, setTags] = useState("");

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      setTitle(asset?.title ?? "");
      setContent(asset?.kind === "text" ? asset.content : "");
      setPrompt(asset?.prompt ?? "");
      setTags((asset?.tags ?? []).join(", "));
    }, 0);
    return () => window.clearTimeout(t);
  }, [asset, open]);

  if (!open) return null;
  const isImage = asset?.kind === "image";
  const canSave = title.trim().length > 0 && (isImage || content.trim().length > 0);

  return (
    <div
      className="overlay-in fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-6"
      onPointerDown={onClose}
    >
      <div
        className="pop-in flex max-h-[90vh] w-[min(620px,94vw)] flex-col overflow-hidden rounded-[10px] border border-hairline bg-surface shadow-xl"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-hairline px-4 py-2.5">
          {isImage ? <ImageIcon size={13} /> : <FileText size={13} />}
          <span className="text-[13px] font-medium text-fg">
            {asset ? "编辑素材" : "新建文本素材"}
          </span>
          <button
            type="button"
            aria-label="关闭"
            className="ml-auto rounded p-1 text-fg-muted hover:bg-canvas hover:text-fg"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
          {isImage && asset && (
            <img
              src={assetUrl(asset.content)}
              alt={asset.title}
              onError={imgFallback}
              className="max-h-44 w-full rounded-[6px] object-contain"
            />
          )}

          <label className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wide text-fg-muted">标题</span>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="给这条素材起个名字"
              className="h-8 rounded-[6px] border border-hairline bg-canvas px-2 text-[12px] text-fg outline-none focus:border-brand"
            />
          </label>

          {isImage ? (
            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wide text-fg-muted">文件</span>
              <div className="truncate rounded-[6px] border border-hairline bg-canvas px-2 py-1.5 text-[10px] text-fg-muted">
                {asset?.content}
              </div>
            </div>
          ) : (
            <label className="flex min-h-0 flex-1 flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wide text-fg-muted">正文</span>
              <textarea
                value={content}
                onChange={(event) => setContent(event.target.value)}
                placeholder="粘贴提示词、风格片段或任何要复用的文字…"
                rows={7}
                className="min-h-[130px] resize-y rounded-[6px] border border-hairline bg-canvas px-2 py-1.5 text-[12px] leading-relaxed text-fg outline-none focus:border-brand"
              />
            </label>
          )}

          <label className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wide text-fg-muted">提示词（可选）</span>
            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="这条素材关联的出图提示词"
              rows={2}
              className="resize-y rounded-[6px] border border-hairline bg-canvas px-2 py-1.5 text-[11px] leading-relaxed text-fg outline-none focus:border-brand"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] uppercase tracking-wide text-fg-muted">标签（逗号或空格分隔）</span>
            <input
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              placeholder="庭院, 暖光, 低饱和"
              className="h-8 rounded-[6px] border border-hairline bg-canvas px-2 text-[11px] text-fg outline-none focus:border-brand"
            />
          </label>
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-hairline px-4 py-2.5">
          <button
            type="button"
            className="rounded-[6px] border border-hairline bg-canvas px-3 py-1 text-[11px] text-fg-muted hover:text-fg"
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSave}
            className="rounded-[6px] bg-brand px-3 py-1 text-[11px] text-white hover:bg-brand-hover disabled:opacity-50"
            onClick={() =>
              onSave({ title: title.trim(), content: content.trim(), prompt: prompt.trim() || undefined, tags: parseTags(tags) })
            }
          >
            保存
          </button>
        </footer>
      </div>
    </div>
  );
}
