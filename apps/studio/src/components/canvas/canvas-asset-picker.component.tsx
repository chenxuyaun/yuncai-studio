/**
 * 「从资产库加图」选择器（对齐 infinite-canvas 的 `asset-picker-modal.tsx`）。
 *
 * 与「资产」页读**同一份**素材库：`<dataDir>/assets/library.json`（浏览器预览落到
 * localStorage 的 `canvas:<path>`），不另存一份索引 —— 资产页刚导入的图片，这里重新打开就有。
 * 选择器自己不碰画布：选完把素材数组交给 CanvasPage，落点与连线由画布决定
 * （见 `canvas-asset-insert.ts`），所以「从资产库加图」和「从历史加图」走的是同一条路。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, FileText, Image as ImageIcon, Library, Search, X } from "lucide-react";

import { useAssets } from "../../hooks/use-assets.hook";
import { assetUrl } from "../../lib/api";
import { filterAssets, type Asset, type AssetKind } from "../../lib/assets";
import { imgFallback } from "../../lib/img-fallback";

const TABS: { id: AssetKind | "all"; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "image", label: "图片" },
  { id: "text", label: "文本" },
];

export function CanvasAssetPicker({
  onClose,
  onInsert,
}: {
  onClose: () => void;
  /** 点「加入画布」：由调用方落成节点（位置/连线是画布的事） */
  onInsert: (assets: Asset[]) => void;
}) {
  const library = useAssets();
  const [kind, setKind] = useState<AssetKind | "all">("all");
  const [query, setQuery] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const ref = useRef<HTMLDivElement>(null);

  const visible = useMemo(
    () => filterAssets(library.assets, kind, query),
    [library.assets, kind, query],
  );
  /**
   * 落图顺序按**素材库顺序**取，不按点击顺序：多选时先点谁后点谁不影响结果，
   * 落出来的节点排列可预期（测试也按这个断言）。
   */
  const chosen = useMemo(
    () => library.assets.filter((asset) => checked.has(asset.id)),
    [library.assets, checked],
  );

  // Esc 关掉选择器（画布自己的 Esc 还会顺手清选择，互不冲突）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggle = (id: string) => {
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const counts = useMemo(
    () => ({
      all: library.assets.length,
      image: library.assets.filter((asset) => asset.kind === "image").length,
      text: library.assets.filter((asset) => asset.kind === "text").length,
    }),
    [library.assets],
  );
  const allVisibleChecked = visible.length > 0 && visible.every((asset) => checked.has(asset.id));

  return (
    <div
      className="overlay-in fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-6"
      onPointerDown={onClose}
      data-canvas-asset-picker-overlay
    >
      <div
        ref={ref}
        data-canvas-interactive
        data-canvas-asset-picker
        className="pop-in flex h-[min(560px,88vh)] w-[min(760px,94vw)] flex-col overflow-hidden rounded-[10px] border border-hairline bg-surface shadow-xl"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-hairline px-3">
          <Library size={14} className="text-brand" strokeWidth={1.6} />
          <span className="text-[12px] font-medium text-fg">从资产库加图</span>
          <span className="text-[10px] text-fg-muted">
            与「资产」页同一份素材 · 共 {counts.all} 条
          </span>
          <button
            className="ml-auto text-fg-muted hover:text-fg"
            onClick={onClose}
            aria-label="关闭资产选择器"
            data-action="close-asset-picker"
          >
            <X size={15} />
          </button>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
          <div className="flex items-center gap-1">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-asset-tab={tab.id}
                onClick={() => setKind(tab.id)}
                className={`rounded-full px-2.5 py-1 text-[11px] ${
                  kind === tab.id
                    ? "bg-brand-soft text-brand"
                    : "text-fg-muted hover:bg-canvas hover:text-fg"
                }`}
              >
                {tab.label}
                <span className="ml-1 text-[9px] opacity-70">{counts[tab.id]}</span>
              </button>
            ))}
          </div>
          <div className="relative ml-auto w-[240px]">
            <Search
              size={13}
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-fg-muted"
            />
            <input
              data-field="asset-search"
              aria-label="搜索资产"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标题、正文、提示词、标签…"
              className="h-7 w-full rounded-[6px] border border-hairline bg-canvas pl-7 pr-2 text-[11px] text-fg placeholder:text-fg-muted outline-none focus:border-brand focus-visible:ring-2 focus-visible:ring-ring/50"
            />
          </div>
        </div>

        {(library.error || library.loading) && (
          <div
            className={`shrink-0 border-b border-hairline px-3 py-2 text-[11px] ${
              library.error ? "bg-destructive/5 text-destructive" : "text-fg-muted"
            }`}
          >
            {library.error ?? "正在读取资产库…"}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {!library.loading && visible.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-[11px] text-fg-muted">
              <Library size={24} className="text-fg-muted/50" strokeWidth={1.2} />
              <p className="text-[12px] text-fg">
                {library.assets.length === 0 ? "资产库还是空的" : "没有匹配的素材"}
              </p>
              <p>
                {library.assets.length === 0
                  ? "去「资产」页导入图片或新建文本素材，再回这里加进画布。"
                  : "换个关键词，或切到「全部」看看。"}
              </p>
            </div>
          )}

          <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
            {visible.map((asset) => {
              const isImage = asset.kind === "image";
              const active = checked.has(asset.id);
              return (
                <button
                  key={asset.id}
                  type="button"
                  data-asset-id={asset.id}
                  aria-pressed={active}
                  aria-label={`素材 ${asset.title}`}
                  title={asset.prompt || asset.title}
                  onClick={() => toggle(asset.id)}
                  className={`overflow-hidden rounded-[8px] border text-left transition-colors ${
                    active ? "border-brand ring-1 ring-brand" : "border-hairline hover:border-brand/50"
                  }`}
                >
                  <div className="relative flex h-24 items-center justify-center overflow-hidden bg-canvas">
                    {isImage ? (
                      <img
                        src={assetUrl(asset.content)}
                        alt={asset.title}
                        onError={imgFallback}
                        className="h-full w-full object-cover"
                        draggable={false}
                      />
                    ) : (
                      <p className="line-clamp-4 whitespace-pre-wrap break-words p-2 text-[10px] leading-relaxed text-fg-muted">
                        {asset.content}
                      </p>
                    )}
                    <span
                      className={`absolute left-1.5 top-1.5 flex size-4 items-center justify-center rounded-[3px] border ${
                        active
                          ? "border-brand bg-brand text-white"
                          : "border-white/80 bg-black/35 text-transparent"
                      }`}
                      aria-hidden
                    >
                      <Check size={10} />
                    </span>
                    <span className="absolute right-1 top-1 flex items-center gap-1 rounded bg-black/55 px-1 py-0.5 text-[9px] text-white/90">
                      {isImage ? <ImageIcon size={9} /> : <FileText size={9} />}
                      {isImage ? "图片" : "文本"}
                    </span>
                  </div>
                  <div className="truncate px-2 py-1 text-[11px] text-fg" title={asset.title}>
                    {asset.title}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex h-11 shrink-0 items-center gap-2 border-t border-hairline px-3">
          <span className="text-[10px] text-fg-muted" data-asset-picker-count>
            已选 {checked.size}
          </span>
          <button
            type="button"
            data-action="select-all-visible"
            disabled={visible.length === 0}
            onClick={() =>
              setChecked(allVisibleChecked ? new Set() : new Set(visible.map((asset) => asset.id)))
            }
            className="rounded px-1.5 py-0.5 text-[11px] text-fg-muted hover:bg-canvas hover:text-fg disabled:opacity-40"
          >
            {allVisibleChecked ? "取消全选" : "全选当前"}
          </button>
          <span className="ml-auto text-[10px] text-fg-muted">
            选中后落成图片/文本节点，自动排到空位并连线
          </span>
          <button
            type="button"
            data-action="insert-assets"
            disabled={checked.size === 0}
            onClick={() => onInsert(chosen)}
            className="h-7 rounded-[6px] bg-brand px-3 text-[11px] text-white hover:bg-brand-hover disabled:opacity-40"
          >
            加入画布（{checked.size}）
          </button>
        </div>
      </div>
    </div>
  );
}
