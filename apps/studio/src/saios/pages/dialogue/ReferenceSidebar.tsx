import { Settings, Trash2 } from "lucide-react";
import type { DialogueThread } from "../../saios-api";
import { ReferenceIcon } from "./ReferenceIcon";

interface Props {
  threads: DialogueThread[];
  activeThreadId?: string;
  loading: boolean;
  selectedModel: string;
  online: boolean;
  busy: boolean;
  isThreadBusy: (threadId: string) => boolean;
  getPreviewPath: (thread: DialogueThread) => string | null;
  formatTime: (value: number) => string;
  assetUrl: (path: string) => string;
  onSelectThread: (id: string) => void;
  onNewThread: () => void;
  onDeleteThread: (id: string) => void;
  onOpenWorks?: () => void;
  onOpenInspiration: () => void;
  onOpenSettings: () => void;
  onOpenDialogue?: () => void;
  settingsActive?: boolean;
}

/**
 * Sidebar presentation copied from the supplied future-agi-platform-redesign
 * source and connected to Cloud Zhang's real conversations and runtime state.
 */
export function ReferenceSidebar({
  threads,
  activeThreadId,
  loading,
  selectedModel,
  online,
  busy,
  isThreadBusy,
  getPreviewPath,
  formatTime,
  assetUrl,
  onSelectThread,
  onNewThread,
  onDeleteThread,
  onOpenWorks,
  onOpenInspiration,
  onOpenSettings,
  onOpenDialogue,
  settingsActive = false,
}: Props) {
  return (
    <aside className="dialogue-reference-sidebar side-bg relative flex h-full w-[272px] shrink-0 flex-col overflow-hidden border-r border-line">
      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 h-72 opacity-40 mix-blend-multiply"
        aria-hidden="true"
        style={{
          backgroundImage: "url('/home/ink-peaks.jpg')",
          backgroundSize: "cover",
          backgroundPosition: "center bottom",
          WebkitMaskImage: "linear-gradient(180deg, transparent, #000 70%)",
          maskImage: "linear-gradient(180deg, transparent, #000 70%)",
          filter: "grayscale(0.6) sepia(0.4)",
        }}
      />

      <div className="relative z-[1] flex items-center gap-1 px-8 pt-7 pb-5">
        <span className="font-logo text-[44px] leading-none tracking-wide text-ink">云章</span>
        <span className="mb-5 grid h-[15px] w-[15px] place-items-center rounded-[3px] bg-cinnabar text-[9px] leading-none text-paper">印</span>
      </div>

      <nav className="relative z-[1] space-y-1 px-4" aria-label="主导航">
        <button type="button" className={`reference-nav-item ${settingsActive ? "text-ink-2 hover:text-ink" : "brush-active text-ink"}`} aria-current={settingsActive ? undefined : "page"} onClick={settingsActive ? onOpenDialogue : undefined}>
          {!settingsActive && <span className="absolute -left-3 top-1.5 bottom-1.5 w-[3px] rounded-full bg-cinnabar" aria-hidden="true" />}
          <ReferenceIcon name="chat" className="h-[22px] w-[22px]" stroke={1.4} />
          <span className="tracking-wider">对话</span>
        </button>
        <button type="button" className="reference-nav-item text-ink-2 hover:text-ink" onClick={onOpenWorks} disabled={!onOpenWorks}>
          <ReferenceIcon name="image" className="h-[22px] w-[22px]" stroke={1.4} />
          <span className="tracking-wider">作品</span>
        </button>
        <button type="button" className="reference-nav-item text-ink-2 hover:text-ink" onClick={onOpenInspiration}>
          <ReferenceIcon name="leaf" className="h-[22px] w-[22px]" stroke={1.4} />
          <span className="tracking-wider">灵感</span>
        </button>
      </nav>

      <div className="relative z-[1] mx-7 my-5 h-px bg-line" />

      <div className="relative z-[1] flex items-center justify-between px-8 pb-2">
        <span className="text-[13px] text-ink-3">最近的对话</span>
        <button type="button" onClick={onNewThread} title="新建对话" aria-label="新建对话" className="reference-add-thread">
          <ReferenceIcon name="plus" className="h-4 w-4" />
        </button>
      </div>

      <div className="relative z-[1] min-h-0 flex-1 space-y-1 overflow-y-auto px-4 pb-4">
        {loading && threads.length === 0 && <p className="px-3 py-2 text-[13px] text-ink-3">正在加载会话…</p>}
        {!loading && threads.length === 0 && <p className="px-3 py-2 text-[13px] text-ink-3">还没有对话</p>}
        {threads.map((thread) => {
          const active = thread.id === activeThreadId;
          const preview = getPreviewPath(thread);
          const running = isThreadBusy(thread.id);
          return (
            <div key={thread.id} className={`reference-thread-row ${active ? "is-active" : ""}`}>
              <button type="button" onClick={() => onSelectThread(thread.id)} className="reference-thread-open" aria-current={active ? "page" : undefined}>
                <span className="relative h-[42px] w-[58px] shrink-0 overflow-hidden rounded-md border border-line">
                  {preview && <img src={assetUrl(preview)} alt="" className="h-full w-full object-cover" onError={(event) => event.currentTarget.remove()} />}
                  {!preview && <span className="absolute inset-0 grid place-items-center text-ink-3"><ReferenceIcon name="image" className="h-4 w-4" /></span>}
                  {running && <span className="absolute inset-0 animate-pulse bg-paper/20" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] text-ink">{thread.title}</span>
                  <span className="mono block truncate text-[10px] text-ink-3">{running ? "生成中…" : formatTime(thread.updatedAt)}</span>
                </span>
              </button>
              {threads.length > 1 && (
                <button type="button" onClick={() => onDeleteThread(thread.id)} className="reference-delete-thread" title="删除对话" aria-label={`删除 ${thread.title}`}>
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="relative z-[1] m-4 mt-0 rounded-xl border border-line bg-paper/70 p-3 backdrop-blur">
        <div className="flex items-center gap-2">
          <span className={`h-2 w-2 rounded-full ${busy ? "bg-cinnabar" : online ? "bg-jade" : "bg-ink-3/50"}`} />
          <span className="mono min-w-0 flex-1 truncate text-[10px] uppercase text-ink-2">{selectedModel.split("/").pop() || "自动选择模型"} · {busy ? "处理中" : online ? "在线" : "未连接"}</span>
          <ReferenceIcon name="cpu" className="ml-auto h-4 w-4 text-ink-3" />
        </div>
        <div className="mt-2.5 flex h-6 items-end gap-[3px]" aria-hidden="true">
          {Array.from({ length: 24 }, (_, index) => (
            <span key={index} className={`w-full rounded-sm ${busy ? "bg-cinnabar/60" : "bg-indigo-ink/35"}`} style={{ height: `${25 + ((index * 37) % 70)}%`, transition: "height .4s" }} />
          ))}
        </div>
      </div>

      <button type="button" onClick={onOpenSettings} className={`reference-settings relative z-[1] mx-4 mb-4 flex items-center gap-3 border-t border-line px-4 pt-4 text-[15px] text-ink-2 transition hover:text-ink ${settingsActive ? "is-active" : ""}`} aria-current={settingsActive ? "page" : undefined}>
        <Settings size={17} strokeWidth={1.65} />
        <span>设置</span>
      </button>
    </aside>
  );
}
