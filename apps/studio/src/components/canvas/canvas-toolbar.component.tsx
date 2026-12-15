/**
 * 画布顶部工具条。
 *
 * 交互约定（改之前先看这里）：
 * - 图标优先、按钮不换行；窗口窄的时候整条横向滚动，
 *   而不是把「重命名」挤成竖排文字（之前就是这么坏的）。
 * - 只有「下单 / 保存」两个动作保留文字，其余靠 title 提示。
 */
import {
  Check,
  Copy,
  Download,
  FileText,
  FolderMinus,
  FolderOpen,
  Group,
  ImageDown,
  ImagePlus,
  LayoutDashboard,
  Library,
  Link2,
  ListChecks,
  Magnet,
  Maximize2,
  Pencil,
  Play,
  Plus,
  Redo2,
  Save,
  Search,
  SlidersHorizontal,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  Ungroup,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import type { BridgeDiagnostics } from "../../lib/api";

type Props = {
  board: { name: string; names: string[]; nodeCount: number; edgeCount: number };
  bridge: BridgeDiagnostics | null;
  creating: boolean;
  history: { canRedo: boolean; canUndo: boolean; onRedo: () => void; onUndo: () => void };
  newName: string;
  onCreateBoard: () => void;
  onCreateNameChange: (value: string) => void;
  onCreateStart: () => void;
  onCreateCancel: () => void;
  onAddPromptNode: () => void;
  onAddTextNode: () => void;
  onAttachPrompt: () => void;
  onAutoLayout: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onExportJson: () => void;
  onExportPng: () => void;
  onExportTask: () => void;
  onFitView: () => void;
  /** 打开「从资产库加图」选择器（与资产页同一份素材库） */
  onOpenAssetPicker: () => void;
  onGroup: () => void;
  onOrder: () => void;
  onRefreshBridge: () => void;
  onRemoveBoard: () => void;
  onRename: (name: string) => void;
  onRenameCancel: () => void;
  onRenameStart: () => void;
  onSave: () => void;
  onSearch: () => void;
  onSwitchBoard: (name: string) => void;
  onToggleHistory: () => void;
  onToggleInspector: () => void;
  onToggleBoardList: () => void;
  onToggleRuns: () => void;
  onToggleSnap: () => void;
  onUngroup: () => void;
  onZoom: (factor: number) => void;
  renaming: boolean;
  renameValue: string;
  onRenameValueChange: (value: string) => void;
  scale: number;
  snap: boolean;
};

export function CanvasToolbar({
  board,
  bridge,
  creating,
  history,
  newName,
  onCreateBoard,
  onCreateCancel,
  onCreateNameChange,
  onCreateStart,
  onAddPromptNode,
  onAddTextNode,
  onAttachPrompt,
  onAutoLayout,
  onDelete,
  onDuplicate,
  onExportJson,
  onExportPng,
  onExportTask,
  onFitView,
  onOpenAssetPicker,
  onGroup,
  onOrder,
  onRefreshBridge,
  onRemoveBoard,
  onRename,
  onRenameCancel,
  onRenameStart,
  onRenameValueChange,
  onSave,
  onSearch,
  onSwitchBoard,
  onToggleBoardList,
  onToggleHistory,
  onToggleInspector,
  onToggleRuns,
  onToggleSnap,
  onUngroup,
  onZoom,
  renaming,
  renameValue,
  scale,
  snap,
}: Props) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-hairline bg-surface px-2">
      <button className="tb-btn" onClick={onToggleBoardList} title="画布列表">
        <FolderOpen size={14} />
      </button>
      <select
        className="h-7 shrink-0 rounded-[6px] border border-hairline bg-canvas px-1.5 text-[12px] text-fg"
        value={board.name}
        onChange={(event) => onSwitchBoard(event.target.value)}
        aria-label="切换画布"
      >
        {board.names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>

      {renaming ? (
        <input
          className="h-7 w-32 shrink-0 rounded-[6px] border border-brand bg-canvas px-2 text-[12px] text-fg outline-none"
          value={renameValue}
          onChange={(event) => onRenameValueChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") onRename(renameValue);
            if (event.key === "Escape") onRenameCancel();
          }}
          autoFocus
        />
      ) : (
        <button className="tb-btn" onClick={onRenameStart} title="重命名画布">
          <Pencil size={13} />
        </button>
      )}

      {creating ? (
        <span className="flex shrink-0 items-center gap-1">
          <input
            className="h-7 w-28 rounded-[6px] border border-brand bg-canvas px-2 text-[12px] text-fg outline-none"
            value={newName}
            onChange={(event) => onCreateNameChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") onCreateBoard();
              if (event.key === "Escape") onCreateCancel();
            }}
            placeholder="新画布名"
            autoFocus
          />
          <button className="tb-btn bg-brand text-white hover:bg-brand-hover" onClick={onCreateBoard} title="创建">
            <Check size={13} />
          </button>
          <button className="tb-btn" onClick={onCreateCancel} title="取消">
            <X size={13} />
          </button>
        </span>
      ) : (
        <button className="tb-btn" onClick={onCreateStart} title="新建画布">
          <Plus size={14} />
        </button>
      )}

      <button className="tb-btn" onClick={onRemoveBoard} title="切换走（不物理删除）">
        <FolderMinus size={13} />
      </button>

      <span className="tb-sep" />
      <button className="tb-btn" onClick={onToggleHistory} title="从历史加图">
        <ImagePlus size={14} />
      </button>
      <button
        className="tb-btn"
        onClick={onOpenAssetPicker}
        title="从资产库加图"
        data-action="open-asset-picker"
      >
        <Library size={14} />
      </button>
      <button className="tb-btn" onClick={onToggleRuns} title="导入 harness 轨迹">
        <ListChecks size={14} />
      </button>
      <button className="tb-btn" onClick={onSearch} title="搜索节点 (Ctrl+F)">
        <Search size={14} />
      </button>
      <button className="tb-btn" onClick={onAddTextNode} title="新建文本节点">
        <Type size={14} />
      </button>
      <button className="tb-btn" onClick={onAddPromptNode} title="新建提示词节点">
        <StickyNote size={14} />
      </button>
      <button className="tb-btn" onClick={onAttachPrompt} title="把提示词卡片挂到选中的图片">
        <Link2 size={14} />
      </button>

      <span className="tb-sep" />
      <button
        className="tb-btn disabled:opacity-35"
        onClick={history.onUndo}
        disabled={!history.canUndo}
        title="撤销 (Ctrl+Z)"
        data-action="undo"
      >
        <Undo2 size={14} />
      </button>
      <button
        className="tb-btn disabled:opacity-35"
        onClick={history.onRedo}
        disabled={!history.canRedo}
        title="重做 (Ctrl+Shift+Z)"
        data-action="redo"
      >
        <Redo2 size={14} />
      </button>
      <button className="tb-btn" onClick={onToggleInspector} title="节点属性（单选时可用）">
        <SlidersHorizontal size={14} />
      </button>
      <button className="tb-btn" onClick={onAutoLayout} title="自动整理布局">
        <LayoutDashboard size={14} />
      </button>
      <button className="tb-btn" onClick={onGroup} title="成组 (Ctrl+G)">
        <Group size={14} />
      </button>
      <button className="tb-btn" onClick={onUngroup} title="解组 (Ctrl+Shift+G)">
        <Ungroup size={14} />
      </button>
      <button className="tb-btn" onClick={onDuplicate} title="复制选中节点 (Ctrl+D)">
        <Copy size={14} />
      </button>
      <button className="tb-btn" onClick={onDelete} title="删除选中 (Del)">
        <Trash2 size={14} />
      </button>

      <span className="tb-sep" />
      <button className="tb-btn" onClick={() => onZoom(1.2)} title="放大">
        <ZoomIn size={14} />
      </button>
      <span className="w-9 shrink-0 text-center text-[10px] text-fg-muted">{Math.round(scale * 100)}%</span>
      <button className="tb-btn" onClick={() => onZoom(1 / 1.2)} title="缩小">
        <ZoomOut size={14} />
      </button>
      <button className="tb-btn" onClick={onFitView} title="适应窗口">
        <Maximize2 size={14} />
      </button>
      <button
        className={`tb-btn ${snap ? "bg-brand-soft text-brand" : ""}`}
        onClick={onToggleSnap}
        title={`网格吸附（20px）${snap ? "：开" : "：关"}`}
        aria-pressed={snap}
      >
        <Magnet size={14} />
      </button>

      <span className="tb-sep" />
      <button
        className="h-7 shrink-0 rounded-[6px] bg-brand-soft px-2 text-[11px] text-brand hover:bg-brand/15"
        onClick={onOrder}
        title="把选中节点下单给 harness（需桌面版 + 已配置模型服务）"
        data-action="order-harness"
      >
        <Play size={13} className="mr-1 inline" />
        下单
      </button>
      <button className="tb-btn" onClick={onExportPng} title="导出 PNG">
        <ImageDown size={14} />
      </button>
      <button className="tb-btn" onClick={onExportTask} title="导出 harness 任务草稿">
        <FileText size={14} />
      </button>
      <button className="tb-btn" onClick={onExportJson} title="导出画布 JSON">
        <Download size={14} />
      </button>

      {/*
       * 主操作贴右边固定：窗口窄时中间的图标可以横向滚动，但「保存」不能被推出视野
       * （1440 宽下曾经只剩半个「保」）。sticky 让它在滚动容器里始终可见。
       */}
      <div className="sticky right-0 ml-1 flex shrink-0 items-center gap-1 bg-surface pl-2 shadow-[-6px_0_10px_-8px_rgba(0,0,0,0.18)]">
        <button
          className="h-7 shrink-0 rounded-[6px] bg-brand-soft px-2.5 text-[11px] text-brand hover:bg-brand/15"
          onClick={onSave}
          title="立即保存"
        >
          <Save size={13} className="mr-1 inline" />
          保存
        </button>

        <span className="tb-sep" />
        <button
          className="flex shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[10px] text-fg-muted hover:bg-canvas"
          onClick={onRefreshBridge}
          title={
            bridge
              ? `媒体桥：${bridge.health ? "在线" : "不可达"} · 排队 ${bridge.jobsPending} · 完成 ${bridge.jobsDone} · 失败 ${bridge.jobsError}｜${bridge.message}`
              : "媒体桥状态未知（浏览器预览没有该信息）"
          }
          data-bridge-chip
        >
          <span
            className={`inline-block h-1.5 w-1.5 rounded-full ${
              !bridge ? "bg-fg-muted/40" : bridge.health ? "bg-green-500" : "bg-destructive"
            }`}
          />
          桥{bridge ? (bridge.health ? "" : "离线") : "?"}
          {bridge && bridge.jobsPending > 0 ? ` · 排队${bridge.jobsPending}` : ""}
        </button>
        <span className="shrink-0 pl-1 text-[10px] text-fg-muted">
          {board.nodeCount} 节点 · {board.edgeCount} 连线
        </span>
      </div>
    </div>
  );
}

