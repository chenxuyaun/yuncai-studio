/**
 * 工作区的作品/素材选择器（R3）：最近生成（历史库）+ 导入素材（资产库）。
 *
 * 方案 §7 R3「统一作品/素材选择器」+ 退出条件「所有来源图片动作一致」：
 * 不管图来自历史、资产还是刚生成，动作都只有一套 —— 设为参考/查看。
 * 不离开工作区就能挑图，不用切到素材库搬运数据（U06 的解药）。
 */
import { useEffect, useMemo, useState } from "react";

import { ImageIcon, Loader2, Plus, Search } from "lucide-react";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { assetUrl, inTauri, listHistory, type HistoryView } from "../../lib/api";
import { loadAssets, type Asset } from "../../lib/assets";
import { imgFallback } from "../../lib/img-fallback";
import { fileNameOf } from "../../lib/api";

type WorksTab = "history" | "assets";

function WorkRow({
  thumbPath,
  title,
  subtitle,
  onUse,
}: {
  thumbPath: string | null;
  title: string;
  subtitle: string;
  onUse: () => void;
}) {
  return (
    <li className="flex items-center gap-2.5 rounded-[8px] border border-hairline px-2.5 py-2">
      {thumbPath && inTauri ? (
        <img
          src={assetUrl(thumbPath)}
          onError={imgFallback}
          alt={title}
          className="h-11 w-11 shrink-0 rounded-[6px] border border-hairline bg-canvas object-cover"
        />
      ) : (
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[6px] border border-dashed border-hairline text-fg-muted">
          <ImageIcon size={14} strokeWidth={1.8} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] text-fg" title={title}>
          {title}
        </span>
        <span className="block truncate text-[11px] text-fg-muted" title={subtitle}>
          {subtitle}
        </span>
      </span>
      <button
        type="button"
        onClick={onUse}
        className="flex h-[36px] shrink-0 items-center gap-1 rounded-[6px] border border-hairline px-2.5 text-[12px] text-fg hover:border-brand hover:text-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
        title="把这张设为本轮参考图"
        aria-label={`把 ${title} 设为参考图`}
      >
        <Plus size={13} strokeWidth={2} />
        设为参考
      </button>
    </li>
  );
}

export function WorkspaceWorksDrawer({
  open,
  onOpenChange,
  onUseAsReference,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUseAsReference: (path: string, source: "history" | "assets") => void;
}) {
  const [tab, setTab] = useState<WorksTab>("history");
  const [query, setQuery] = useState("");
  const [history, setHistory] = useState<HistoryView[] | null>(null);
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 打开时按需加载一次（懒加载；浏览器预览如实说明）。
  // loading 由「还没拿到数据」派生，避免在 effect 体内同步 setState。
  const loading = inTauri && open && history === null && assets === null && error === null;
  useEffect(() => {
    if (!open || !inTauri) return;
    let alive = true;
    Promise.all([listHistory(60, 0), loadAssets()])
      .then(([records, library]) => {
        if (!alive) return;
        setHistory(records ?? []);
        setAssets((library ?? []).filter((asset) => asset.kind === "image"));
      })
      .catch((cause) => {
        if (!alive) return;
        setHistory([]);
        setAssets([]);
        setError(String(cause));
      });
    return () => {
      alive = false;
    };
  }, [open]);

  const keyword = query.trim().toLowerCase();
  const historyRows = useMemo(() => {
    if (!history) return [];
    const rows = history.filter((record) => record.assetPath);
    if (!keyword) return rows;
    return rows.filter(
      (record) =>
        record.prompt.toLowerCase().includes(keyword) ||
        fileNameOf(record.assetPath).toLowerCase().includes(keyword),
    );
  }, [history, keyword]);

  const assetRows = useMemo(() => {
    if (!assets) return [];
    if (!keyword) return assets;
    return assets.filter(
      (asset) =>
        (asset.prompt ?? "").toLowerCase().includes(keyword) ||
        asset.title.toLowerCase().includes(keyword),
    );
  }, [assets, keyword]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="creative-workspace-dialog flex h-[70vh] max-w-[600px] flex-col gap-0 p-0" data-works-drawer="r3">
        <DialogHeader className="border-b border-hairline px-4 py-3">
          <DialogTitle className="text-[14px] text-fg">挑一张作品或素材</DialogTitle>
        </DialogHeader>

        <div className="flex shrink-0 items-center gap-2 border-b border-hairline px-4 py-2">
          {(
            [
              ["history", "最近生成"],
              ["assets", "导入素材"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setTab(value)}
              aria-pressed={tab === value}
              className={`h-[32px] rounded-[6px] px-2.5 text-[12px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand ${
                tab === value ? "bg-brand-soft text-brand" : "text-fg-muted hover:text-fg"
              }`}
            >
              {label}
            </button>
          ))}
          <span className="ml-auto flex h-[32px] items-center gap-1.5 rounded-[6px] border border-hairline bg-canvas px-2">
            <Search size={13} strokeWidth={2} className="text-fg-muted" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="按描述或文件名搜…"
              aria-label="搜索作品或素材"
              className="w-[170px] bg-transparent text-[12px] text-fg placeholder:text-fg-muted focus:outline-none"
            />
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {!inTauri && (
            <p className="text-[12px] leading-relaxed text-fg-muted">
              浏览器预览没有本地数据，用桌面版打开工作区即可看到最近生成与导入素材。
            </p>
          )}
          {inTauri && loading && (
            <p className="flex items-center gap-2 text-[12px] text-fg-muted">
              <Loader2 size={14} className="animate-spin" strokeWidth={2} />
              正在读取…
            </p>
          )}
          {inTauri && error && (
            <p className="text-[12px] leading-relaxed text-fg-muted">读取失败：{error}</p>
          )}
          {inTauri && !loading && !error && tab === "history" && (
            <>
              {historyRows.length === 0 && (
                <p className="text-[12px] text-fg-muted">没有匹配的生成记录。</p>
              )}
              <ul className="flex flex-col gap-1.5">
                {historyRows.slice(0, 60).map((record) => (
                  <WorkRow
                    key={record.id}
                    thumbPath={record.assetPath}
                    title={record.prompt.slice(0, 60) || fileNameOf(record.assetPath)}
                    subtitle={`${record.createdAt} · ${record.operation}`}
                    onUse={() => onUseAsReference(record.assetPath, "history")}
                  />
                ))}
              </ul>
            </>
          )}
          {inTauri && !loading && !error && tab === "assets" && (
            <>
              {assetRows.length === 0 && (
                <p className="text-[12px] text-fg-muted">没有匹配的导入素材。</p>
              )}
              <ul className="flex flex-col gap-1.5">
                {assetRows.slice(0, 60).map((asset) => (
                  <WorkRow
                    key={asset.id}
                    thumbPath={asset.content}
                    title={asset.title}
                    subtitle={asset.updatedAt.slice(0, 10)}
                    onUse={() => onUseAsReference(asset.content, "assets")}
                  />
                ))}
              </ul>
            </>
          )}
        </div>

        <p className="shrink-0 border-t border-hairline px-4 py-2 text-[11px] leading-relaxed text-fg-muted">
          「设为参考」只把图挂到输入区，不会覆盖你已经写下的描述；移除全部参考即回到生成模式。
        </p>
      </DialogContent>
    </Dialog>
  );
}
