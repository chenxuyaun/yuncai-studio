/**
 * 「我的作品」（R5b，方案 §3）：历史 + 资产的**展示层合并**。
 *
 * 数据来自 works-query.ts（两路底层存储不动），按来源筛选：
 * - 全部 / 最近生成 / 导入素材；
 * - 搜索走历史 searchHistory + 资产字段过滤（服务端只对历史做，资产本地滤）；
 * - 每条的操作按 source 分派回各自存储（打开/另存/复用提示词/删除）。
 * 收藏筛选等底层支持后接上（works-query 已留位）。
 */
import { useEffect, useMemo, useState } from "react";

import { assetUrl, inTauri, openPath, pickSavePath, saveAs, fileNameOf } from "../lib/api";
import { archiveImages } from "../lib/assets";
import { loadWorks, type WorkItem, type WorkSource } from "../lib/works-query";
import { MiniButton } from "../components/history/history-kit.component";

type Filter = "全部" | "最近生成" | "导入素材";

function formatDate(value: string): string {
  return value.includes("T") ? value.slice(0, 16).replace("T", " ") : value;
}

export function WorksPage({
  query = "",
  onReusePrompt,
}: {
  /** 顶栏搜索关键词 */
  query?: string;
  onReusePrompt?: (prompt: string) => void;
} = {}) {
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("全部");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 加载：effect 里 async（不在 effect 体第一拍同步 setState，避免 cascading renders）。
  // query 变化时防抖 250ms（输入搜索词不每次都打两个数据源）。
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const works = await loadWorks(query);
          if (alive) {
            setItems(works);
            setError(null);
          }
        } catch (cause) {
          if (alive) {
            setError(`读取作品失败：${String(cause)}`);
            setItems([]);
          }
        }
      })();
    }, query.trim() ? 250 : 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  const visible = useMemo(() => {
    const list = items ?? [];
    if (filter === "全部") return list;
    const want: WorkSource = filter === "最近生成" ? "generated" : "imported";
    return list.filter((item) => item.source === want);
  }, [items, filter]);

  /** 打开图片：复用历史页语义（无桌面后端时不做任何事）。 */
  const open = (item: WorkItem) => {
    if (!inTauri || !item.path) return;
    void openPath(item.path);
  };

  /** 另存为：pickSavePath + saveAs（与历史页 saveSelected 同流程）。 */
  const save = async (item: WorkItem) => {
    if (!item.path) return;
    const target = await pickSavePath(fileNameOf(item.path));
    if (!target) return;
    try {
      await saveAs(item.path, target);
      setNotice(`已保存到 ${target}`);
    } catch (cause) {
      setNotice(`保存失败：${String(cause)}`);
    }
  };

  /** 加入资产库：仅对「最近生成」有意义（导入素材本来就在库里）。 */
  const archive = async (item: WorkItem) => {
    if (item.source !== "generated" || !item.path) return;
    try {
      const result = await archiveImages([{ path: item.path, prompt: item.prompt }], ["历史"]);
      setNotice(
        result.added > 0 ? "已加入资产库" : "这张图已在资产库里。",
      );
    } catch (cause) {
      setNotice(`归档失败：${String(cause)}`);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col px-4 pb-4 lg:px-6 lg:pb-6" data-works-page="r5">
      <div className="flex flex-wrap items-center gap-2 py-3 lg:gap-3 lg:py-4">
        <h2 className="mr-2 text-[13px] font-medium text-fg">我的作品</h2>
        {(["全部", "最近生成", "导入素材"] as const).map((item) => (
          <button
            key={item}
            onClick={() => setFilter(item)}
            data-works-filter={item}
            className={`rounded-[6px] px-2.5 py-1 text-[12px] transition-colors ${
              filter === item
                ? "bg-brand-soft text-brand"
                : "text-fg-muted hover:bg-surface hover:text-fg"
            }`}
          >
            {item}
          </button>
        ))}
        <span className="ml-2 text-[11px] text-fg-muted">
          {items === null
            ? "读取中…"
            : `${visible.length} 项${query.trim() ? `（搜索「${query.trim()}」）` : ""}`}
        </span>
        <MiniButton
          onClick={() => {
            setItems(null);
            void (async () => {
              try {
                setItems(await loadWorks(query));
                setError(null);
              } catch (cause) {
                setError(`读取作品失败：${String(cause)}`);
                setItems([]);
              }
            })();
          }}
        >
          刷新
        </MiniButton>
      </div>

      {error && (
        <div className="mb-2 rounded-[6px] border border-destructive/40 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-2 flex items-start justify-between gap-3 rounded-[6px] border border-hairline bg-surface px-3 py-2 text-[11px] text-fg-muted">
          <span className="leading-[1.6]">{notice}</span>
          <button className="shrink-0 underline" onClick={() => setNotice(null)}>
            知道了
          </button>
        </div>
      )}

      {items !== null && visible.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-[12px] text-fg-muted">
          {items.length === 0 ? "还没有作品；生成或导入后自动出现在这里" : "没有符合筛选条件的作品"}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
            {visible.map((item) => (
              <figure
                key={item.key}
                className={`group overflow-hidden rounded-xl border bg-surface transition-colors ${
                  item.key === selectedKey ? "border-brand ring-2 ring-brand/30" : "border-hairline hover:border-brand/60"
                }`}
                data-works-item={item.key}
              >
                <button
                  type="button"
                  onClick={() => setSelectedKey(item.key === selectedKey ? null : item.key)}
                  className="block w-full text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
                  aria-pressed={item.key === selectedKey}
                >
                  {item.path ? (
                    <img
                      src={assetUrl(item.path)}
                      alt={item.title}
                      loading="lazy"
                      className="aspect-[4/3] w-full bg-canvas object-cover"
                    />
                  ) : (
                    <span className="flex aspect-[4/3] w-full items-center justify-center bg-canvas text-[12px] text-fg-muted">
                      无预览
                    </span>
                  )}
                </button>
                <figcaption className="space-y-1.5 px-3 py-2">
                  <span className="block truncate text-[13px] text-fg" title={item.title}>
                    {item.title}
                  </span>
                  <span className="flex items-center gap-1.5 text-[11px] text-fg-muted">
                    <span
                      className={`rounded-full px-1.5 py-0.5 ${
                        item.source === "generated" ? "bg-brand-soft text-brand" : "bg-canvas text-fg-muted"
                      }`}
                    >
                      {item.source === "generated" ? "生成" : "导入"}
                    </span>
                    {item.ratio !== "—" && <span>{item.ratio}</span>}
                    <span>{formatDate(item.createdAt)}</span>
                  </span>
                  {item.key === selectedKey && (
                    <span className="flex flex-wrap gap-1 pt-0.5">
                      <MiniButton onClick={() => open(item)}>打开</MiniButton>
                      <MiniButton onClick={() => void save(item)}>另存为…</MiniButton>
                      {item.source === "generated" && (
                        <MiniButton onClick={() => void archive(item)}>加入资产库</MiniButton>
                      )}
                      {item.prompt && onReusePrompt && (
                        <MiniButton onClick={() => onReusePrompt(item.prompt)}>复用提示词</MiniButton>
                      )}
                    </span>
                  )}
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
