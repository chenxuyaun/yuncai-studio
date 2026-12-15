/**
 * 历史页：左侧筛选/网格，右侧详情。
 *
 * 数据与操作都在 `use-history.hook` 里；这里只负责摆放。
 */
import { useEffect, useState } from "react";

import { getAppInfo, inTauri, openPath } from "../lib/api";
import { archiveImages } from "../lib/assets";
import type { HistoryRecord } from "../lib/mock";
import { RecordCard } from "../components/RecordCard";
import {
  HistoryDetail,
  HistoryDetailDialog,
} from "../components/history/history-detail.component";
import { MiniButton } from "../components/history/history-kit.component";
import { useHistory } from "../hooks/use-history.hook";

/** xl 断点与 Tailwind 的 xl:flex 保持一致（96rem 基准下 1280px）。 */
const XL_QUERY = "(min-width: 1280px)";

function useIsWide(): boolean {
  // 初值按"宽屏"处理，避免浏览器预览/无 window 时窄屏 Dialog 抢先弹出。
  const [wide, setWide] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(XL_QUERY).matches
      : true,
  );
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(XL_QUERY);
    const onChange = (event: MediaQueryListEvent) => setWide(event.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return wide;
}

export function HistoryPage({
  onReusePrompt,
  query = "",
}: {
  /** 把提示词交给创作台（复用提示词） */
  onReusePrompt?: (prompt: string) => void;
  /** 顶栏搜索框的关键词：按提示词过滤 */
  query?: string;
} = {}) {
  const history = useHistory(query);
  const isWide = useIsWide();
  /** 窄屏点记录时打开详情抽屉。
   *  切回宽屏不需要 effect 去关：Dialog 的 open 已由 `!isWide` 派生，
   *  宽屏时它自动为 false，侧栏接管（避免 set-state-in-effect）。 */
  const [detailOpen, setDetailOpen] = useState(false);

  /** 归档到资产库：只加索引、不复制文件；重复归档按路径去重。 */
  const archive = async (records: HistoryRecord[]) => {
    const items = records
      .filter((record) => record.assetPath)
      .map((record) => ({ path: record.assetPath!, prompt: record.prompt }));
    if (items.length === 0) {
      history.setNotice({ tone: "warn", text: "选中的记录没有可归档的图片文件。" });
      return;
    }
    try {
      const result = await archiveImages(items, ["历史"]);
      history.setNotice({
        tone: "ok",
        text:
          result.added > 0
            ? `已归档 ${result.added} 张到资产库${result.skipped > 0 ? `（${result.skipped} 张已存在）` : ""}`
            : "选中的图片都已在资产库里。",
      });
    } catch (cause) {
      history.setNotice({ tone: "warn", text: `归档失败：${cause}` });
    }
  };

  /**
   * 历史库降级说明（P2-6）：后端打不开磁盘库时会退到内存库，
   * 这时"任务成功但历史没落盘"必须让人看见，不能等到下次打开才发现丢了。
   */
  const [historyWarning, setHistoryWarning] = useState<string | null>(null);
  useEffect(() => {
    if (!inTauri) return;
    let alive = true;
    void getAppInfo()
      .then((info) => {
        if (alive) setHistoryWarning(info?.historyWarning ?? null);
      })
      .catch(() => {
        /* 读不到就按正常处理：真有问题会在 history.error 里体现 */
      });
    return () => {
      alive = false;
    };
  }, []);
  // 宽屏侧栏与窄屏抽屉共用同一组操作，避免两处行为分叉。
  const detailProps = {
    selected: history.selected,
    onOpen: () => {
      if (!inTauri) return;
      if (history.selected?.assetPath) void openPath(history.selected.assetPath);
    },
    onSave: () => void history.saveSelected(history.selected),
    onArchive: () => {
      if (history.selected) void archive([history.selected]);
    },
    onReusePrompt,
    onCopy: (prompt: string) => void navigator.clipboard.writeText(prompt),
    onDelete: () => void history.removeSelected(history.selected),
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col px-4 pb-4 lg:px-6 lg:pb-6">
        <div className="flex flex-wrap items-center gap-2 py-3 lg:gap-3 lg:py-4">
          <h2 className="mr-2 text-[13px] font-medium text-fg">历史记录</h2>
          {(["全部", "生成", "修改"] as const).map((item) => (
            <button
              key={item}
              onClick={() => history.setFilter(item)}
              className={`rounded-[6px] px-2.5 py-1 text-[12px] transition-colors ${
                history.filter === item
                  ? "bg-brand-soft text-brand"
                  : "text-fg-muted hover:bg-surface hover:text-fg"
              }`}
            >
              {item}
            </button>
          ))}
          <span className="ml-2 text-[11px] text-fg-muted">
            {history.live
              ? query.trim()
                ? `搜索「${query.trim()}」：已加载 ${history.records.length} 条${
                    history.hasMore ? "（还有更多）" : ""
                  }`
                : `共 ${history.total ?? history.records.length} 条${
                    (history.total ?? history.records.length) > history.records.length
                      ? `（已加载 ${history.records.length} 条）`
                      : ""
                  }`
              : "示例数据（浏览器预览）"}
          </span>

          <div className="ml-auto flex items-center gap-1.5">
            {history.selecting ? (
              <>
                <span className="text-[11px] text-fg-muted">已选 {history.checked.size}</span>
                <MiniButton
                  disabled={history.visible.length === 0}
                  onClick={() => history.toggleAllVisible(history.visible.map((item) => item.id))}
                >
                  {history.allVisibleChecked ? "取消全选" : "全选"}
                </MiniButton>
                <MiniButton danger disabled={history.checked.size === 0} onClick={history.deleteChecked}>
                  删除所选
                </MiniButton>
                <MiniButton disabled={history.checked.size === 0} onClick={history.exportChecked}>
                  导出所选
                </MiniButton>
                <MiniButton
                  disabled={history.checked.size === 0}
                  onClick={() => void archive(history.records.filter((record) => history.checked.has(record.id)))}
                >
                  归档所选
                </MiniButton>
                <MiniButton
                  onClick={() => {
                    history.setSelecting(false);
                    history.setChecked(new Set());
                  }}
                >
                  退出多选
                </MiniButton>
              </>
            ) : (
              <MiniButton
                disabled={history.records.length === 0}
                onClick={() => {
                  history.setSelecting(true);
                  history.setChecked(new Set());
                }}
              >
                多选
              </MiniButton>
            )}
            <MiniButton onClick={() => void history.reload()}>刷新</MiniButton>
          </div>
        </div>

        {historyWarning && (
          <div
            className="mb-2 rounded-[6px] border border-amber-400/50 bg-amber-50 px-3 py-2 text-[11px] text-amber-700"
            data-history-degraded
          >
            {historyWarning}
          </div>
        )}

        {history.error && (
          <div className="mb-2 rounded-[6px] border border-destructive/40 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">
            读取历史失败：{history.error}
          </div>
        )}

        {history.notice && (
          <div
            className={`mb-2 flex items-start justify-between gap-3 rounded-[6px] border px-3 py-2 text-[11px] ${
              history.notice.tone === "ok"
                ? "border-hairline bg-surface text-fg-muted"
                : "border-[#e8d3d3] bg-[#fbf0f0] text-[#b06060]"
            }`}
          >
            <span className="leading-[1.6]">{history.notice.text}</span>
            <button className="shrink-0 underline" onClick={() => history.setNotice(null)}>
              知道了
            </button>
          </div>
        )}

        {history.visible.length === 0 ? (
          <div className="flex flex-1 items-center justify-center text-[12px] text-fg-muted">
            {history.records.length === 0
              ? "还没有记录，去「创作台」做第一张"
              : "没有符合筛选条件的记录"}
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0 md:grid-cols-3 lg:[grid-auto-rows:168px] xl:grid-cols-4">
              {history.visible.map((record) => (
                <div
                  key={record.id}
                  className={`group ${record.span === "tall" ? "lg:row-span-2" : ""}`}
                >
                  <RecordCard
                    record={record}
                    selected={record.id === history.selectedId}
                    onSelect={() => {
                      history.setSelectedId(record.id);
                      // 窄屏没有右侧详情栏，点开即弹出抽屉（R0/U05）。
                      // 多选模式下只勾选，不弹详情，避免打断批量操作。
                      if (!isWide && !history.selecting) setDetailOpen(true);
                    }}
                    selecting={history.selecting}
                    checked={history.checked.has(record.id)}
                    onToggle={() =>
                      history.setChecked((prev) => {
                        const next = new Set(prev);
                        if (next.has(record.id)) next.delete(record.id);
                        else next.add(record.id);
                        return next;
                      })
                    }
                  />
                </div>
              ))}
            </div>
            {history.live && (
              <div className="mt-3 flex items-center justify-center pb-1">
                <MiniButton
                  disabled={!history.hasMore || history.loadingMore}
                  onClick={() => void history.loadMore()}
                >
                  {history.loadingMore
                    ? "加载中…"
                    : history.hasMore
                      ? "加载更多"
                      : "没有更多了"}
                </MiniButton>
              </div>
            )}
          </div>
        )}
      </div>

      <HistoryDetail {...detailProps} />
      {/* 窄屏（<xl）没有侧栏，用同内容的 Dialog 保证导出/复用/删除始终可达 */}
      <HistoryDetailDialog
        {...detailProps}
        open={detailOpen && !isWide && !!history.selected}
        onOpenChange={setDetailOpen}
      />
    </div>
  );
}
