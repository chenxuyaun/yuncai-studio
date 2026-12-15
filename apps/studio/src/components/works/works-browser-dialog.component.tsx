import { useRef } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import {
  ALL_WORK_MEDIA,
  WORK_MEDIUM_LABELS,
  type ProjectItem,
  type WorkItem,
  type WorkMedium,
} from "../../core/works/project-work.model";

export interface WorksBrowserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 已按项目/名称/类型筛选后的作品。 */
  works: WorkItem[];
  /** 当前项目范围内的作品总数（用于「匹配 x / y」）。 */
  total: number;
  projects: ProjectItem[];
  scopeLabel: string;
  query: string;
  medium: string;
  onQueryChange: (value: string) => void;
  onMediumChange: (value: string) => void;
  onAssign: (work: WorkItem, projectId: string | null) => Promise<boolean>;
  onResume: (work: WorkItem) => void;
  onPlayOutput: (work: WorkItem) => void;
  onMakeDrawing: (work: WorkItem) => void;
  onClearFilters: () => void;
}

/**
 * 「全部作品」弹层：独立成懒加载块，避免把 Radix Dialog 打进首屏入口。
 * 交互契约由 Radix 提供：打开后焦点进入搜索框、Tab 约束在弹层内、Esc 关闭、
 * 关闭后焦点回到触发按钮。
 */
export default function WorksBrowserDialog({
  open,
  onOpenChange,
  works,
  total,
  projects,
  scopeLabel,
  query,
  medium,
  onQueryChange,
  onMediumChange,
  onAssign,
  onResume,
  onPlayOutput,
  onMakeDrawing,
  onClearFilters,
}: WorksBrowserDialogProps) {
  const searchRef = useRef<HTMLInputElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="glass-panel !max-w-none"
        style={{ width: "min(920px, 94vw)", maxHeight: "86vh", display: "flex", flexDirection: "column", padding: 16, gap: 10 }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <DialogDescription className="sr-only">
          按名称和媒介筛选作品，并可重新打开继续编辑。
        </DialogDescription>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div>
            <DialogTitle style={{ fontSize: 15, margin: 0 }}>全部作品</DialogTitle>
            <div style={{ fontSize: 11, color: "#9eb3d8", marginTop: 2 }}>
              范围：{scopeLabel} · 匹配 {works.length} / {total} 条
            </div>
          </div>
          <button type="button" className="saios-btn-ghost is-sm" onClick={() => onOpenChange(false)}>关闭</button>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            ref={searchRef}
            aria-label="搜索作品名称"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="按名称、媒介搜索…"
            className="saios-input"
            style={{ flex: 1, minWidth: 240, height: 30, fontSize: 12 }}
          />
          <select
            aria-label="按作品类型筛选"
            value={medium}
            onChange={(event) => onMediumChange(event.target.value)}
            className="saios-input"
            style={{ height: 30, fontSize: 12, minWidth: 150 }}
          >
            <option value="all">全部类型 ({total})</option>
            {ALL_WORK_MEDIA.filter((entry) => works.some((work) => work.medium === entry)).map((entry: WorkMedium) => (
              <option key={entry} value={entry}>
                {WORK_MEDIUM_LABELS[entry]} ({works.filter((work) => work.medium === entry).length})
              </option>
            ))}
          </select>
        </div>

        <div style={{ overflowY: "auto", minHeight: 0, display: "flex", flexDirection: "column", gap: 6, paddingRight: 4 }}>
          {works.map((work) => {
            const projectName = projects.find((project) => project.id === work.projectId)?.name;
            return (
              <div
                key={work.workKey}
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "7px 9px", borderRadius: 8, border: "1px solid rgb(98 140 218 / 22%)", background: "rgb(14 31 70 / 55%)" }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span className="task-kind">{WORK_MEDIUM_LABELS[work.medium]}</span>
                    <strong style={{ fontSize: 12, color: "#f1f6ff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {work.title}
                    </strong>
                  </div>
                  <div style={{ fontSize: 10, color: "#9eb3d8", marginTop: 2 }}>
                    {work.canResume ? work.statusLabel : `不可恢复：${work.unavailableReason}`}
                    {work.subtitle ? ` · ${work.subtitle}` : ""}
                    {projectName ? ` · 项目 ${projectName}` : " · 未归档"}
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                  <select
                    aria-label={`归档 ${work.title}`}
                    value={work.projectId ?? "__unarchived__"}
                    onChange={async (event) => {
                      const select = event.currentTarget;
                      const targetId = select.value === "__unarchived__" ? null : select.value;
                      const saved = await onAssign(work, targetId);
                      if (!saved) select.value = work.projectId ?? "__unarchived__";
                    }}
                    style={{ height: 22, maxWidth: 82, borderRadius: 5, border: "1px solid rgb(110 150 220 / 25%)", background: "rgb(9 22 52 / 85%)", color: "#cbd5e1", fontSize: 10 }}
                  >
                    <option value="__unarchived__">未归档</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>{project.name}</option>
                    ))}
                  </select>
                  {work.canResume ? (
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => {
                        onOpenChange(false);
                        onResume(work);
                      }}
                    >
                      继续编辑 →
                    </button>
                  ) : (
                    <span style={{ fontSize: 10, color: "#fbbf24" }}>不可恢复</span>
                  )}
                  {work.medium === "drawing" && work.previewPath && (
                    <button type="button" className="text-link" onClick={() => onPlayOutput(work)}>
                      播放成片
                    </button>
                  )}
                  {work.medium === "image" && work.previewPath && (
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => {
                        onOpenChange(false);
                        onMakeDrawing(work);
                      }}
                    >
                      制作绘制动画
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {works.length === 0 && (
            <div style={{ fontSize: 12, color: "#9eb3d8", padding: "12px 4px", display: "flex", alignItems: "center", gap: 10 }}>
              <span>没有匹配的作品。可清空搜索或切换作品类型。</span>
              <button
                type="button"
                className="saios-btn-ghost is-sm"
                onClick={() => {
                  onClearFilters();
                  searchRef.current?.focus();
                }}
              >
                清空筛选
              </button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
