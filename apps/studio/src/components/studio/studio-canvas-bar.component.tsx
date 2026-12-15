/**
 * 创作台右栏的画布抬头条：画布名 + 「进得来、建得出」的最小入口。
 *
 * 独立画布页有整条工具栏；创作台右栏原来一个入口都没有，空态却写着
 * 「点历史 / 文本 / 提示词」—— 那几句话是假的。这里只放最小集合：
 * 画布列表、从历史加图、导入 harness 轨迹、文本节点、提示词节点；
 * 缩放 / 适应窗口 / 撤销重做在左下角控制簇，导出与下单等重动作留给完整画布页。
 */
import { FolderOpen, ImagePlus, ListChecks, StickyNote, Type } from "lucide-react";

export function StudioCanvasBar({
  boardName,
  nodeCount,
  edgeCount,
  onBoardList,
  onHistory,
  onRuns,
  onAddText,
  onAddPrompt,
}: {
  boardName: string;
  nodeCount: number;
  edgeCount: number;
  onBoardList: () => void;
  onHistory: () => void;
  onRuns: () => void;
  onAddText: () => void;
  onAddPrompt: () => void;
}) {
  return (
    <div
      data-canvas-pane-bar
      className="flex h-8 shrink-0 items-center gap-1 border-b border-hairline bg-surface px-2 text-[10px] text-fg-muted"
    >
      <button className="tb-btn" onClick={onBoardList} title="画布列表" aria-label="画布列表">
        <FolderOpen size={13} strokeWidth={1.5} />
      </button>
      <span className="max-w-[160px] truncate text-[11px] text-fg" title={`当前画布：${boardName}`}>
        {boardName}
      </span>

      <span className="tb-sep" />
      <button className="tb-btn" onClick={onHistory} title="从历史加图" aria-label="从历史加图">
        <ImagePlus size={13} strokeWidth={1.5} />
      </button>
      <button
        className="tb-btn"
        onClick={onRuns}
        title="导入 harness 轨迹"
        aria-label="导入 harness 轨迹"
      >
        <ListChecks size={13} strokeWidth={1.5} />
      </button>

      <span className="tb-sep" />
      <button className="tb-btn" onClick={onAddText} title="新建文本节点" aria-label="新建文本节点">
        <Type size={13} strokeWidth={1.5} />
      </button>
      <button
        className="tb-btn"
        onClick={onAddPrompt}
        title="新建提示词节点"
        aria-label="新建提示词节点"
      >
        <StickyNote size={13} strokeWidth={1.5} />
      </button>

      <span className="ml-auto tabular-nums">
        {nodeCount} 节点 · {edgeCount} 连线
      </span>
    </div>
  );
}
