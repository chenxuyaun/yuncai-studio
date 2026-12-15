/** 视频合成选图：从历史记录或资产库多选图片（都指向本地路径，不重新下载/复制）。 */
import { useEffect, useState } from "react";
import { Check, FileImage, Loader2, X } from "lucide-react";

import { assetUrl, fileNameOf, listHistory, type HistoryView } from "../../lib/api";
import { loadAssets, type Asset } from "../../lib/assets";
import { assetRefFromAsset, type AssetRef } from "../../lib/asset-ref";
import { imgFallback } from "../../lib/img-fallback";

type Tab = "history" | "assets";

export function VideoImagePicker({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (refs: AssetRef[]) => void;
}) {
  const [tab, setTab] = useState<Tab>("history");
  const [history, setHistory] = useState<HistoryView[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      setSelected(new Set());
      setLoading(true);
      void Promise.all([listHistory(60, 0), loadAssets()])
        .then(([records, library]) => {
          if (ctrl.signal.aborted) return;
          setHistory(records ?? []);
          setAssets(library.filter((asset) => asset.kind === "image"));
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
    }, 0);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [open]);

  if (!open) return null;

  // 统一转成共享 AssetRef（t9）：资产用 assetRefFromAsset，历史按路径建 ref；
  // 加入时间线只传路径引用、不复制文件。title 仅用于显示（历史保留提示词）。
  const items: { ref: AssetRef; title: string }[] =
    tab === "history"
      ? history.map((record) => ({
          ref: { path: record.assetPath, name: fileNameOf(record.assetPath), source: "studio" },
          title: record.prompt || "历史图片",
        }))
      : assets.map((asset) => ({ ref: assetRefFromAsset(asset), title: asset.title }));

  const toggle = (path: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  return (
    <div
      className="overlay-in fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-6"
      onPointerDown={onClose}
    >
      <div
        className="pop-in flex max-h-[88vh] w-[min(860px,94vw)] flex-col overflow-hidden rounded-[10px] border border-hairline bg-surface shadow-xl"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-hairline px-4 py-2.5">
          <FileImage size={14} />
          <span className="text-[13px] font-medium text-fg">选择图片</span>
          <div className="ml-2 flex items-center gap-1">
            {(
              [
                ["history", `历史 ${history.length}`],
                ["assets", `资产 ${assets.length}`],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setTab(value)}
                className={`rounded-full px-2.5 py-1 text-[11px] ${
                  tab === value ? "bg-brand-soft text-brand" : "text-fg-muted hover:text-fg"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-label="关闭"
            className="ml-auto rounded p-1 text-fg-muted hover:bg-canvas hover:text-fg"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-auto p-4">
          {loading ? (
            <div className="flex items-center gap-2 text-[12px] text-fg-muted">
              <Loader2 size={13} className="animate-spin" /> 正在读取图片…
            </div>
          ) : items.length === 0 ? (
            <div className="py-10 text-center text-[12px] text-fg-muted">
              {tab === "history" ? "历史里还没有图片，先生成几张。" : "资产库里还没有图片，先导入几张。"}
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2">
              {items.map((item) => {
                const checked = selected.has(item.ref.path);
                return (
                  <button
                    key={item.ref.path}
                    type="button"
                    onClick={() => toggle(item.ref.path)}
                    className={`relative overflow-hidden rounded-[6px] border text-left ${
                      checked ? "border-brand ring-1 ring-brand" : "border-hairline hover:border-brand/40"
                    }`}
                  >
                    <img
                      src={assetUrl(item.ref.path)}
                      alt={item.title}
                      onError={imgFallback}
                      className="h-24 w-full object-cover"
                      draggable={false}
                    />
                    <span className="line-clamp-1 px-1.5 py-1 text-[10px] text-fg-muted">{item.title}</span>
                    {checked && (
                      <span className="absolute right-1 top-1 rounded-full bg-brand p-0.5 text-white">
                        <Check size={10} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-between border-t border-hairline px-4 py-2.5">
          <span className="text-[10px] text-fg-muted">已选 {selected.size} 张</span>
          <div className="flex gap-2">
            <button
              type="button"
              className="rounded-[6px] border border-hairline bg-canvas px-3 py-1 text-[11px] text-fg-muted hover:text-fg"
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="button"
              disabled={selected.size === 0}
              className="rounded-[6px] bg-brand px-3 py-1 text-[11px] text-white hover:bg-brand-hover disabled:opacity-50"
              onClick={() => {
                onAdd(items.filter((item) => selected.has(item.ref.path)).map((item) => item.ref));
                onClose();
              }}
            >
              添加 {selected.size} 张
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
