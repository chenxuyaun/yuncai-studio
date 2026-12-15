import { useState } from "react";
import { Icon } from "./Icon";
import type { Project, Version } from "../types";

export interface WorkItem {
  v: Version;
  project: Project;
}

interface Props {
  items: WorkItem[];
  onOpen: (projectId: string, versionId: string) => void;
  onToggleSave: (projectId: string, versionId: string) => void;
  onOpenDrawer: () => void;
}

export function Works({ items, onOpen, onToggleSave, onOpenDrawer }: Props) {
  const [filter, setFilter] = useState<"all" | "saved">("all");
  const [zoom, setZoom] = useState<WorkItem | null>(null);
  const list = filter === "saved" ? items.filter((i) => i.v.saved) : items;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header className="flex items-end gap-3 px-6 pt-5 md:px-10">
        <button onClick={onOpenDrawer} className="mb-2 grid h-9 w-9 place-items-center rounded-full text-ink-2 hover:bg-paper-3 md:hidden">
          <Icon name="menu" />
        </button>
        <div className="flex flex-1 items-end gap-4 border-b border-line pb-3">
          <h1 className="text-[28px] font-semibold leading-none tracking-wide md:text-[34px]">作品</h1>
          <span className="mono mb-0.5 text-[11px] text-ink-3">{items.length} 个版本 · {items.filter((i) => i.v.saved).length} 个已保留</span>
          <div className="mb-0.5 ml-auto flex rounded-full border border-line bg-paper/60 p-0.5 text-[13px]">
            {(
              [
                ["all", "全部"],
                ["saved", "已保留"],
              ] as const
            ).map(([k, l]) => (
              <button key={k} onClick={() => setFilter(k)} className={`rounded-full px-4 py-1 transition ${filter === k ? "bg-ink text-paper" : "text-ink-2"}`}>
                {l}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-7 md:px-10">
        {list.length === 0 ? (
          <div className="rise grid h-64 place-items-center text-center text-ink-3">
            <div>
              <Icon name="image" className="mx-auto h-10 w-10" stroke={1.2} />
              <p className="mt-3 text-[15px]">还没有保留的作品,在对话中点击「保留此版」即可收藏。</p>
            </div>
          </div>
        ) : (
          <div className="mx-auto grid max-w-[1280px] gap-6 sm:grid-cols-2 xl:grid-cols-3">
            {list.map(({ v, project }, i) => (
              <article key={v.id} className="rise group overflow-hidden rounded-2xl border border-line bg-paper/70 transition hover:-translate-y-1 hover:shadow-xl" style={{ animationDelay: `${i * 50}ms` }}>
                <div className="relative aspect-[16/10] cursor-zoom-in overflow-hidden bg-paper-3" onClick={() => setZoom({ v, project })}>
                  <img src={v.src} alt={v.title} className="h-full w-full object-cover transition duration-700 group-hover:scale-105" style={{ filter: v.filter }} />
                  <span className="mono absolute top-3 left-3 rounded bg-ink/50 px-2 py-0.5 text-[10px] text-paper backdrop-blur">V{String(v.no).padStart(2, "0")}</span>
                </div>
                <div className="flex items-center gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[16px]">{v.title}</div>
                    <div className="mono mt-0.5 truncate text-[10px] text-ink-3">
                      {project.title} · {v.ts}
                    </div>
                  </div>
                  <button onClick={() => onToggleSave(project.id, v.id)} title="保留" className={`grid h-9 w-9 place-items-center rounded-full transition ${v.saved ? "bg-cinnabar/10 text-cinnabar" : "text-ink-3 hover:bg-paper-3"}`}>
                    <Icon name={v.saved ? "check" : "star"} />
                  </button>
                  <button onClick={() => onOpen(project.id, v.id)} title="继续修改" className="grid h-9 w-9 place-items-center rounded-full text-indigo-ink transition hover:bg-indigo-ink/10">
                    <Icon name="edit" />
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {zoom && (
        <div className="fixed inset-0 z-50 grid cursor-zoom-out place-items-center bg-ink/70 p-6 backdrop-blur-sm" onClick={() => setZoom(null)}>
          <div className="rise max-h-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
            <img src={zoom.v.src} alt="" className="max-h-[80vh] rounded-xl shadow-2xl" style={{ filter: zoom.v.filter }} />
            <div className="mt-3 flex items-center justify-between text-paper">
              <span className="text-[15px]">
                {zoom.project.title} · 版本 {String(zoom.v.no).padStart(2, "0")} · {zoom.v.title}
              </span>
              <button onClick={() => setZoom(null)} className="grid h-8 w-8 place-items-center rounded-full bg-paper/15 hover:bg-paper/25">
                <Icon name="x" className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
