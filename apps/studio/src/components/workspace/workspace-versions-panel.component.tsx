/**
 * 版本侧栏（R2）：全部版本按新到旧排列，标出每个修改版本实际指向的父版本。
 * 点一条把它的第一张完成结果放进单图视图 —— 「原图始终可访问」的直接入口。
 */
import type { WorkspaceRevision } from "../../lib/workspace/revision.model";

export function WorkspaceVersionsPanel({
  revisions,
  selectedKey,
  onSelect,
}: {
  revisions: WorkspaceRevision[];
  /** 当前单图视图选中的 revision:job key */
  selectedKey: string | null;
  onSelect: (revisionId: string, jobId: string) => void;
}) {
  if (revisions.length === 0) {
    return (
      <p className="px-1 text-[12px] leading-relaxed text-fg-muted">
        还没有版本。生成第一张后，这里会按修改链记录每一版。
      </p>
    );
  }
  const ordinalById = new Map<string, number>(
    revisions.map((revision, index): [string, number] => [revision.id, index + 1]),
  );
  return (
    <ul className="flex flex-col gap-1.5" data-field="workspace-versions">
      {[...revisions].reverse().map((revision) => {
        const firstDone = revision.jobs.find((job) => job.status === "完成" && job.path);
        const key = firstDone ? `${revision.id}:${firstDone.jobId}` : null;
        const parentOrdinal = revision.parentRevisionId
          ? ordinalById.get(revision.parentRevisionId)
          : undefined;
        const time = new Date(revision.ts);
        const pad = (value: number) => String(value).padStart(2, "0");
        return (
          <li key={revision.id}>
            <button
              type="button"
              disabled={!firstDone}
              onClick={() => firstDone && onSelect(revision.id, firstDone.jobId)}
              className={`flex w-full flex-col items-start gap-0.5 rounded-[6px] border px-2.5 py-2 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand ${
                key && key === selectedKey
                  ? "border-brand bg-brand-soft"
                  : "border-hairline hover:border-brand/50"
              } ${firstDone ? "" : "opacity-60"}`}
              title={firstDone ? "在结果区查看这一版" : "这一版还没有可用结果"}
            >
              <span className="flex w-full items-center gap-1.5">
                <span
                  className={`creative-record-mode rounded-full px-1.5 py-0.5 text-[10px] ${
                    revision.intent.mode === "edit" ? "is-edit" : "is-generate"
                  }`}
                >
                  {revision.intent.mode === "edit" ? "修改" : "生成"}
                </span>
                {revision.parentRevisionId && (
                  <span className="text-[10px] text-fg-muted" title={`父版本：${revision.parentRevisionId}`}>
                    ↳ {parentOrdinal ? `改自第 ${parentOrdinal} 版` : "父版本不可用"}
                  </span>
                )}
                <span className="ml-auto text-[10px] text-fg-muted">
                  {pad(time.getHours())}:{pad(time.getMinutes())}
                </span>
              </span>
              <span className="w-full truncate text-[11px] text-fg" title={revision.intent.prompt}>
                第 {ordinalById.get(revision.id)} 版 · {revision.intent.prompt}
              </span>
              <span className="text-[10px] text-fg-muted">
                {revision.jobs.filter((job) => job.status === "完成").length}/
                {revision.jobs.length || revision.intent.params.count} 张
                {revision.settled ? "" : " · 进行中"}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
