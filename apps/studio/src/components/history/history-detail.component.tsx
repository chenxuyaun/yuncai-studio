/**
 * 历史页详情：宽屏是右侧 aside，窄屏（<xl）用 Dialog 抽屉。
 *
 * R0/U05：以前只有 `hidden … xl:flex`，窄窗口点卡片只变个选中边框，
 * 导出/复用/删除这些核心操作完全够不着。现在同一份内容两处呈现：
 * - xl 及以上：右侧常驻侧栏（与旧版一致）；
 * - xl 以下：点开记录时弹可关闭的 Dialog，操作一样可达。
 *
 * 内容只写一遍（HistoryDetailContent），避免两处 UI 行为慢慢分叉。
 */
import type { HistoryRecord } from "../../lib/mock";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Action } from "./history-kit.component";

type DetailProps = {
  onOpen: () => void;
  onSave: () => void;
  /** 把这张图归档到资产库（只加索引，不复制文件） */
  onArchive?: () => void;
  onReusePrompt?: (prompt: string) => void;
  onCopy: (prompt: string) => void;
  onDelete: () => void;
};

/** 详情正文与操作列表：宽屏侧栏与窄屏 Dialog 共用。 */
function HistoryDetailContent({ selected, ...actions }: DetailProps & { selected?: HistoryRecord }) {
  const { onOpen, onSave, onArchive, onReusePrompt, onCopy, onDelete } = actions;
  if (!selected) {
    return <div className="text-[12px] text-fg-muted">选中一条记录查看详情</div>;
  }
  return (
    <>
      <div>
        <div className="text-[11px] text-brand">记录详情</div>
        <h3 className="mt-2 line-clamp-2 text-[15px] font-medium leading-[1.5] text-fg">
          {selected.title}
        </h3>
        <p className="mt-2 text-[11px] leading-[1.7] text-fg-muted">{selected.prompt}</p>
      </div>
      <dl className="grid grid-cols-2 gap-y-2 border-t border-hairline pt-3 text-[11px]">
        <dt className="text-fg-muted">类型</dt>
        <dd className="text-right text-fg">{selected.status}</dd>
        <dt className="text-fg-muted">比例</dt>
        <dd className="text-right text-fg">{selected.ratio}</dd>
        <dt className="text-fg-muted">尺寸</dt>
        <dd className="text-right text-fg">{selected.size}</dd>
        <dt className="text-fg-muted">时间</dt>
        <dd className="text-right text-fg">{selected.createdAt}</dd>
      </dl>
      <div className="flex flex-col gap-2">
        <Action label="打开图片" primary onClick={onOpen} />
        <Action label="另存为…" onClick={onSave} />
        <Action label="加入资产库" onClick={onArchive} />
        <Action label="复用提示词" onClick={() => onReusePrompt?.(selected.prompt)} />
        <Action label="复制提示词" onClick={() => onCopy(selected.prompt)} />
        <Action label="删除记录" danger onClick={onDelete} />
      </div>
    </>
  );
}

/** 宽屏（≥xl）常驻侧栏；窄屏不渲染（由 HistoryDetailDialog 接管）。 */
export function HistoryDetail(props: DetailProps & { selected?: HistoryRecord }) {
  return (
    <aside
      className="hidden w-[300px] shrink-0 flex-col gap-4 overflow-y-auto border-l border-hairline bg-surface p-5 xl:flex"
      data-history-detail="wide"
    >
      <HistoryDetailContent {...props} />
    </aside>
  );
}

/**
 * 窄屏（<xl）抽屉：open 由 HistoryPage 按窗口宽度与选中态控制。
 * xl 以上这个 Dialog 不挂载内容也没关系，但 HistoryPage 只在窄屏传 open=true。
 */
export function HistoryDetailDialog(
  props: DetailProps & {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    selected?: HistoryRecord;
  },
) {
  const { open, onOpenChange, ...detail } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85vh] max-w-[420px] gap-4 overflow-y-auto"
        data-history-detail="narrow"
      >
        <DialogHeader>
          <DialogTitle className="text-[14px]">记录详情</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <HistoryDetailContent {...detail} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
