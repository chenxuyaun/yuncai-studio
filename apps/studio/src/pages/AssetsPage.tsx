/**
 * 资产库页（参考 infinite-canvas 的 assets 页）。
 *
 * 与「历史」的区别：历史是生成流水（每条对应一次 run），资产是**可复用素材**
 * （图片/文本，手工导入或从提示词沉淀），画布可以直接引用。
 * 数据落 `<dataDir>/assets/library.json`；图片仍单独放 `assets/`，不复制第二份。
 */
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckSquare,
  Download,
  FilePlus2,
  ImageUp,
  Library,
  Search,
  Trash2,
  X,
} from "lucide-react";

import { AssetCard } from "../components/assets/asset-card.component";
import { AssetEditorDialog } from "../components/assets/asset-editor-dialog.component";
import { useAssets } from "../hooks/use-assets.hook";
import { createTextAsset, filterAssets, importImageAsset, type Asset, type AssetKind } from "../lib/assets";
import { inTauri, pickDirectory, pickImage, saveAs, writeText } from "../lib/api";

const TABS: { id: AssetKind | "all"; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "image", label: "图片" },
  { id: "text", label: "文本" },
];

/** Windows 文件名清洗（标题可能带引号/斜杠）。 */
function safeName(value: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 60);
  return cleaned || "asset";
}

export function AssetsPage({
  onUseAsset,
  onUsePrompt,
}: {
  /** 「加入画布」：App 负责切页并让画布新建节点 */
  onUseAsset?: (asset: Asset) => void;
  onUsePrompt?: (prompt: string) => void;
}) {
  const library = useAssets();
  const [kind, setKind] = useState<AssetKind | "all">("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Asset | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());

  const visible = useMemo(
    () => filterAssets(library.assets, kind, query),
    [library.assets, kind, query],
  );
  const counts = useMemo(
    () => ({
      all: library.assets.length,
      image: library.assets.filter((asset) => asset.kind === "image").length,
      text: library.assets.filter((asset) => asset.kind === "text").length,
    }),
    [library.assets],
  );

  const startNewText = () => {
    setEditing(null);
    setEditorOpen(true);
  };

  const startEdit = (asset: Asset) => {
    setEditing(asset);
    setEditorOpen(true);
  };

  const save = (patch: { title: string; content: string; prompt?: string; tags: string[] }) => {
    if (editing) {
      library.update(editing.id, {
        title: patch.title,
        prompt: patch.prompt,
        tags: patch.tags,
        ...(editing.kind === "text" ? { content: patch.content } : {}),
      });
      setNotice("已更新素材");
    } else {
      library.add(createTextAsset(patch));
      setNotice("已新建文本素材");
    }
    setEditorOpen(false);
    setEditing(null);
  };

  const importImage = async () => {
    if (!inTauri) {
      setNotice("导入图片需要桌面版（浏览器预览没有本地文件写权限）");
      return;
    }
    setImporting(true);
    try {
      const source = await pickImage();
      if (!source) return;
      const asset = await importImageAsset(source);
      library.add(asset);
      setNotice(`已导入「${asset.title}」`);
    } catch (cause) {
      setNotice(String(cause));
    } finally {
      setImporting(false);
    }
  };

  const allVisibleChecked =
    visible.length > 0 && visible.every((asset) => checked.has(asset.id));

  const toggle = (id: string) => {
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    if (allVisibleChecked) {
      setChecked(new Set());
      return;
    }
    setChecked(new Set(visible.map((asset) => asset.id)));
  };

  /** 批量导出到用户选的目录：图片复制原件，文本写 .txt。 */
  const exportChecked = async () => {
    const targets = library.assets.filter((asset) => checked.has(asset.id));
    if (targets.length === 0) return;
    if (!inTauri) {
      setNotice("批量导出需要桌面版（浏览器预览没有目录对话框）");
      return;
    }
    const dir = await pickDirectory();
    if (!dir) return;
    let ok = 0;
    let failed = 0;
    for (const asset of targets) {
      const suffix = `${safeName(asset.title)}-${asset.id.slice(-5)}`;
      try {
        if (asset.kind === "image") {
          const ext = asset.content.split(".").pop()?.toLowerCase() || "png";
          await saveAs(asset.content, `${dir}\\${suffix}.${ext}`);
        } else {
          await writeText(`${dir}\\${suffix}.txt`, asset.content);
        }
        ok += 1;
      } catch {
        failed += 1;
      }
    }
    setNotice(`已导出 ${ok} 条${failed > 0 ? `，失败 ${failed} 条` : ""}`);
  };

  const pendingDeleteAssets = pendingDelete
    ? library.assets.filter((asset) => pendingDelete.includes(asset.id))
    : [];

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-asset-page>
      <header className="flex flex-wrap items-center gap-3 border-b border-hairline bg-surface px-5 py-3">
        <div className="flex items-center gap-2">
          <Library size={16} className="text-brand" strokeWidth={1.5} />
          <h1 className="text-[15px] font-medium text-fg">资产库</h1>
          <span className="text-[10px] text-fg-muted">共 {counts.all} 条</span>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSelecting((value) => !value);
              setChecked(new Set());
            }}
            className={`flex items-center gap-1.5 rounded-[6px] border px-2.5 py-1.5 text-[11px] ${
              selecting
                ? "border-brand bg-brand-soft text-brand"
                : "border-hairline bg-canvas text-fg-muted hover:text-fg"
            }`}
            title="多选：批量删除 / 导出"
          >
            <CheckSquare size={13} /> {selecting ? "退出多选" : "多选"}
          </button>
          <button
            type="button"
            onClick={() => void importImage()}
            disabled={importing}
            className="flex items-center gap-1.5 rounded-[6px] border border-hairline bg-canvas px-2.5 py-1.5 text-[11px] text-fg-muted hover:text-fg disabled:opacity-50"
            title="从本地导入图片到资产库"
          >
            <ImageUp size={13} /> {importing ? "导入中…" : "导入图片"}
          </button>
          <button
            type="button"
            onClick={startNewText}
            className="flex items-center gap-1.5 rounded-[6px] bg-brand px-2.5 py-1.5 text-[11px] text-white hover:bg-brand-hover"
          >
            <FilePlus2 size={13} /> 新建文本
          </button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-3 border-b border-hairline bg-surface px-5 py-2">
        <div className="flex items-center gap-1">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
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
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索标题、正文、提示词、标签…"
            aria-label="搜索资产"
            className="h-7 w-full rounded-[6px] border border-hairline bg-canvas pl-7 pr-2 text-[11px] text-fg placeholder:text-fg-muted outline-none focus:border-brand"
          />
        </div>
      </div>

      {selecting && (
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-brand-soft/40 px-5 py-2 text-[11px] text-fg-muted">
          <CheckSquare size={12} className="text-brand" />
          <span>已选 {checked.size} 条</span>
          <button
            type="button"
            onClick={selectAllVisible}
            className="rounded px-1.5 py-0.5 hover:bg-canvas hover:text-fg"
          >
            {allVisibleChecked ? "取消全选" : "全选当前"}
          </button>
          <button
            type="button"
            disabled={checked.size === 0}
            onClick={() => setPendingDelete([...checked])}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-destructive hover:bg-destructive/10 disabled:opacity-40"
          >
            <Trash2 size={11} /> 删除所选
          </button>
          <button
            type="button"
            disabled={checked.size === 0}
            onClick={() => void exportChecked()}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-canvas hover:text-fg disabled:opacity-40"
          >
            <Download size={11} /> 导出所选
          </button>
          <button
            type="button"
            onClick={() => {
              setSelecting(false);
              setChecked(new Set());
            }}
            className="ml-auto rounded px-1.5 py-0.5 hover:bg-canvas hover:text-fg"
          >
            完成
          </button>
        </div>
      )}

      {(library.error || notice) && (
        <div
          className={`flex items-start gap-2 border-b border-hairline px-5 py-2 text-[11px] ${
            library.error
              ? "bg-destructive/5 text-destructive"
              : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/45 dark:text-emerald-300"
          }`}
        >
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span className="leading-relaxed">{library.error ?? notice}</span>
          <button
            className="ml-auto shrink-0"
            onClick={() => {
              setNotice(null);
              if (library.error) void library.refresh();
            }}
            aria-label="关闭提示"
          >
            <X size={11} />
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto p-5">
        {library.loading ? (
          <div className="text-[12px] text-fg-muted">正在读取资产库…</div>
        ) : visible.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[12px] text-fg-muted">
            <Library size={26} className="text-fg-muted/50" strokeWidth={1.2} />
            <p className="text-[13px] text-fg">
              {library.assets.length === 0 ? "资产库还是空的" : "没有匹配的素材"}
            </p>
            <p>
              {library.assets.length === 0
                ? "从本地导入图片，或新建一条文本素材；建好后可以一键「加入画布」。"
                : "换个关键词，或切到「全部」看看。"}
            </p>
            {library.assets.length === 0 && (
              <div className="mt-1 flex gap-2">
                <button
                  type="button"
                  onClick={() => void importImage()}
                  className="rounded-[6px] border border-hairline bg-canvas px-2.5 py-1 text-[11px] text-fg-muted hover:text-fg"
                >
                  导入图片
                </button>
                <button
                  type="button"
                  onClick={startNewText}
                  className="rounded-[6px] bg-brand px-2.5 py-1 text-[11px] text-white hover:bg-brand-hover"
                >
                  新建文本
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            {visible.map((asset) => (
              <AssetCard
                key={asset.id}
                asset={asset}
                selecting={selecting}
                checked={checked.has(asset.id)}
                onToggle={() => toggle(asset.id)}
                onUse={() => {
                  if (onUseAsset) onUseAsset(asset);
                  else if (asset.prompt && onUsePrompt) onUsePrompt(asset.prompt);
                }}
                onEdit={() => startEdit(asset)}
                onDelete={() => setPendingDelete([asset.id])}
              />
            ))}
          </div>
        )}
      </div>

      <AssetEditorDialog
        asset={editing}
        open={editorOpen}
        onClose={() => {
          setEditorOpen(false);
          setEditing(null);
        }}
        onSave={save}
      />

      {pendingDeleteAssets.length > 0 && (
        <div
          className="overlay-in fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-6"
          onPointerDown={() => setPendingDelete(null)}
        >
          <div
            className="pop-in w-[min(400px,92vw)] rounded-[10px] border border-hairline bg-surface p-4 shadow-xl"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <p className="text-[13px] text-fg">
              {pendingDeleteAssets.length > 1
                ? `删除所选的 ${pendingDeleteAssets.length} 条素材？`
                : `删除「${pendingDeleteAssets[0].title}」？`}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-fg-muted">
              只从资产库移除，不会删除磁盘上的图片文件（历史/画布可能还在引用它）。
            </p>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                className="rounded-[6px] border border-hairline bg-canvas px-3 py-1 text-[11px] text-fg-muted hover:text-fg"
                onClick={() => setPendingDelete(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="rounded-[6px] bg-destructive px-3 py-1 text-[11px] text-white"
                onClick={() => {
                  const ids = pendingDeleteAssets.map((asset) => asset.id);
                  library.removeMany(ids);
                  setPendingDelete(null);
                  setChecked((current) => {
                    const next = new Set(current);
                    ids.forEach((id) => next.delete(id));
                    return next;
                  });
                  setNotice(`已从资产库移除 ${ids.length} 条`);
                }}
              >
                删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
