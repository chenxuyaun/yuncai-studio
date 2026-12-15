/**
 * 对比视图（R2）：2–4 张候选并排（窄屏竖排），比例不同用适配显示。
 * 方案 §4：选中只改查看对象，不改提交引用；裁切需要显式操作（这里只适配不裁）。
 */
import { Download, Pencil, X } from "lucide-react";

import { assetUrl, inTauri } from "../../lib/api";
import { imgFallback } from "../../lib/img-fallback";

export type CompareItem = {
  key: string;
  path: string;
  /** 该图的提示词（对比时的锚点说明） */
  prompt: string;
};

export function WorkspaceCompareView({
  items,
  onRemove,
  onContinueEdit,
  onExport,
}: {
  items: CompareItem[];
  onRemove: (key: string) => void;
  onContinueEdit: (path: string) => void;
  onExport: (path: string) => void;
}) {
  if (items.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-4 text-center text-[12px] leading-relaxed text-fg-muted">
        <p>
          在结果图右上角点 <span className="text-fg">⇄</span> 加入 2–4 张候选，
          <br />
          这里会并排对比。
        </p>
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-3 lg:flex-row" data-field="workspace-compare">
      {items.map((item) => (
        <div
          key={item.key}
          className="flex min-h-0 min-w-0 flex-1 flex-col rounded-[8px] border border-hairline bg-surface p-2"
        >
          <div className="mb-1.5 flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-[11px] text-fg-muted" title={item.prompt}>
              {item.prompt}
            </p>
            <button
              type="button"
              onClick={() => onRemove(item.key)}
              className="rounded p-1 text-fg-muted hover:text-fg"
              title="移出对比"
              aria-label="移出对比"
            >
              <X size={12} strokeWidth={2} />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center rounded-[6px] bg-canvas p-2">
            {inTauri ? (
              <img
                src={assetUrl(item.path)}
                onError={imgFallback}
                alt={item.prompt.slice(0, 30)}
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <span className="text-[11px] text-fg-muted">桌面版可见大图</span>
            )}
          </div>
          <div className="mt-2 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onContinueEdit(item.path)}
              className="flex h-[36px] flex-1 items-center justify-center gap-1.5 rounded-[6px] border border-hairline px-2 text-[12px] text-fg hover:border-brand hover:text-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
              title="把这张设为参考继续修改（不改当前已设置的引用）"
            >
              <Pencil size={13} strokeWidth={2} />
              选中继续修改
            </button>
            <button
              type="button"
              onClick={() => onExport(item.path)}
              className="flex h-[36px] items-center justify-center gap-1.5 rounded-[6px] border border-hairline px-2 text-[12px] text-fg hover:border-brand hover:text-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
              title="另存这张到系统位置"
            >
              <Download size={13} strokeWidth={2} />
              导出
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
