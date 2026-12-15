/**
 * 项目切换器（R4）：「A/B 切换不串结果」的用户入口。
 *
 * - 列出所有项目（含 legacy 迁移来的，带标记），点选切换；
 * - 新建项目不弹表单（方案 §4：名称自动生成，之后可改名）；
 * - 切换语义由服务层保证：attach 先落盘 A 再载 B（attachSeq 竞态守卫），
 *   本组件只负责选 manifest，不碰任何服务状态。
 */
import { useEffect, useState } from "react";
import { History, Plus } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ProjectManifest } from "../../lib/workspace/project.model";
import { legacyProjectId } from "../../lib/workspace/legacy-migrate";

function timeLabel(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "—";
  const d = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function WorkspaceProjectSwitcher({
  open,
  onOpenChange,
  projects,
  currentId,
  onRefresh,
  onSwitch,
  onCreate,
  attachError,
  onRetry,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = 还没拉取索引（打开时由 onRefresh 触发） */
  projects: ProjectManifest[] | null;
  currentId: string | null;
  onRefresh: () => Promise<ProjectManifest[]>;
  onSwitch: (projectId: string) => Promise<boolean>;
  onCreate: (name?: string) => Promise<boolean>;
  attachError: string | null;
  onRetry: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Parent buttons control `open`; Radix does not emit onOpenChange for prop updates.
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    Promise.resolve()
      .then(() => {
        if (ctrl.signal.aborted) return;
        setError(null);
        return onRefresh();
      })
      .catch((cause) => {
        if (!ctrl.signal.aborted) setError(String(cause));
      });
    return () => {
      ctrl.abort();
    };
  }, [open, onRefresh]);
  const handleOpenChange = (next: boolean) => {
    onOpenChange(next);
  };

  const sorted = [...(projects ?? [])].sort((a, b) => b.updatedAt - a.updatedAt);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="creative-workspace-dialog max-h-[70vh] max-w-[460px] gap-3 overflow-y-auto" data-field="workspace-project-switcher">
        <DialogHeader>
          <DialogTitle className="text-[14px]">切换项目</DialogTitle>
        </DialogHeader>
        {(error || attachError) && (
          <p role="alert" className="rounded-[6px] border border-destructive/40 bg-destructive/5 px-2.5 py-1.5 text-[12px] text-destructive">
            {attachError ?? error}
          </p>
        )}
        {attachError && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(null);
              void onRetry()
                .then((ok) => {
                  if (ok) onOpenChange(false);
                  else setError("项目仍未准备好，请修复保存或读取问题后重试。");
                })
                .catch((cause) => setError(String(cause)))
                .finally(() => setBusy(false));
            }}
            className="self-start rounded-[6px] border border-hairline px-2.5 py-1.5 text-[12px] hover:border-brand disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
          >
            重试切换项目
          </button>
        )}
        <div className="flex flex-col gap-1.5">
          {projects !== null && sorted.length === 0 && (
            <p className="py-4 text-center text-[12px] text-fg-muted">还没有项目；新建一个即可开始。</p>
          )}
          {sorted.map((manifest) => {
            const isLegacy = manifest.projectId.startsWith(legacyProjectId(""));
            const current = manifest.projectId === currentId;
            return (
              <button
                key={manifest.projectId}
                type="button"
                disabled={busy || current}
                onClick={() => {
                  setBusy(true);
                  setError(null);
                  void onSwitch(manifest.projectId)
                    .then((ok) => {
                      if (ok) onOpenChange(false);
                      else setError("项目切换未完成，请检查保存状态后重试。");
                    })
                    .catch((cause) => setError(String(cause)))
                    .finally(() => setBusy(false));
                }}
                className={`flex items-center gap-3 rounded-[8px] border px-3 py-2.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand ${
                  current
                    ? "border-brand bg-brand-soft"
                    : "border-hairline hover:border-brand disabled:opacity-50"
                }`}
              >
                {isLegacy ? (
                  <History size={15} strokeWidth={2} className="shrink-0 text-fg-muted" />
                ) : (
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] bg-brand-soft text-[12px] text-brand">
                    创
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-fg">{manifest.name}</span>
                  <span className="block text-[11px] text-fg-muted">
                    {isLegacy ? "来自旧创作台 · " : ""}最近活动 {timeLabel(manifest.updatedAt)}
                    {current ? " · 当前" : ""}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError(null);
            void onCreate()
              .then((ok) => {
                if (ok) onOpenChange(false);
                else setError("新项目尚未准备好，请检查工作区提示后重试。");
              })
              .catch((cause) => setError(String(cause)))
              .finally(() => setBusy(false));
          }}
          className="flex h-[40px] items-center justify-center gap-1.5 rounded-[8px] border border-hairline text-[13px] text-fg hover:border-brand disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
        >
          <Plus size={15} strokeWidth={2} />
          新建创作
        </button>
        <p className="text-[11px] leading-relaxed text-fg-muted">
          切换时当前项目会先保存；后台任务继续跟随各自的项目，不因切换中断。
        </p>
      </DialogContent>
    </Dialog>
  );
}
