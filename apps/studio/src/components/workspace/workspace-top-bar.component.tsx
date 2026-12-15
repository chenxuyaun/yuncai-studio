import { useRef, useState } from "react";
import { Activity, ChevronDown, CircleCheck, Download, Pencil, Plus, RotateCw, Upload } from "lucide-react";

export function WorkspaceTopBar({ projectName, saved, activeCount, exportTargetName,
  onRename, onExport, onOpenProjects, onNewProject, onImportStoryPack, onOpenActivity, onRetrySave }: {
  projectName: string; saved: string | null; activeCount: number;
  exportTargetName: string | null; onRename: (name: string) => void; onExport: () => void;
  onOpenProjects: () => void; onNewProject?: () => void; onImportStoryPack?: () => void; onOpenActivity?: () => void;
  onRetrySave?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(projectName);
  const skipBlurCommit = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const commit = () => { const trimmed = value.trim(); if (trimmed && trimmed !== projectName) onRename(trimmed); setEditing(false); };
  const cancel = () => { skipBlurCommit.current = true; setValue(projectName); setEditing(false); };
  return <header className="creative-topbar" data-field="workspace-topbar">
    <div className="creative-project-name">
      <span className="creative-breadcrumb">创作空间<span>/</span></span>
      {editing ? <input ref={inputRef} value={value} aria-label="项目名称" maxLength={80} onChange={(event) => setValue(event.target.value)}
        onBlur={() => { if (skipBlurCommit.current) { skipBlurCommit.current = false; return; } commit(); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); skipBlurCommit.current = true; commit(); } if (event.key === "Escape") { event.preventDefault(); cancel(); } }} /> : <>
        <button type="button" className="creative-project-picker" onClick={onOpenProjects} title="切换项目">{projectName}<ChevronDown size={14} /></button>
        <button type="button" className="creative-icon-button creative-rename" aria-label="重命名项目" onClick={() => {
          skipBlurCommit.current = false; setValue(projectName); setEditing(true); requestAnimationFrame(() => inputRef.current?.select());
        }}><Pencil size={13} /></button>
      </>}
      <span className={`creative-saved ${saved ? "is-error" : ""}`} title={saved ?? "创作记录会自动保存；本地文件导出独立进行"}>
        <CircleCheck size={13} />{saved ? "保存需处理" : "自动保存"}</span>
      {saved && onRetrySave && <button type="button" className="creative-retry-save" onClick={onRetrySave} aria-label="重试保存或加载工作区" title={saved}>
        <RotateCw size={13} />重试
      </button>}
    </div>
    <div className="creative-topbar-actions">
      <button type="button" className="creative-activity-button" onClick={onOpenActivity} data-field="workspace-activity" title="查看项目版本与任务状态">
        <Activity size={16} /><span>{activeCount ? `${activeCount} 项处理中` : "任务与版本"}</span>{activeCount > 0 && <i />}</button>
      {onNewProject && <button type="button" className="creative-new-project" onClick={onNewProject}><Plus size={16} /><span>新建</span></button>}
      {onImportStoryPack && <button type="button" className="creative-activity-button" onClick={onImportStoryPack} data-field="workspace-import-story-pack" title="导入歧路档案导出的 yuncai-story-pack/v1 JSON 设定包">
        <Upload size={15} /><span>导入设定包</span></button>}
      <button type="button" className="creative-export-button" onClick={onExport} disabled={!exportTargetName}
        title={exportTargetName ? `导出 ${exportTargetName}` : "生成或选择一张作品后导出"}><Download size={15} /><span>导出作品</span></button>
    </div>
  </header>;
}
