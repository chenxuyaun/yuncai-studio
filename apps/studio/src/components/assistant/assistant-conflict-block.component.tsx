/**
 * 导出冲突提示块（从 `assistant-panel.component.tsx` 抽出）。
 *
 * 为什么抽：面板文件接近 1900 行，这块是**纯展示 + 两个回调**，
 * 没有任何内部状态，抽出来不会改变行为，却能让主文件少一段 JSX。
 *
 * 行为约定（与抽取前完全一致）：
 * - 「换个位置…」→ 调 `onChangePath()`（由面板负责弹保存框与改计划）
 * - 「覆盖」→ 调 `onOverwrite()`
 * - 不覆盖就等于取消这次导出，已完成的产物保留
 */
export function AssistantConflictBlock({
  path,
  busy,
  onChangePath,
  onOverwrite,
  onReject,
}: {
  /** 已存在的目标路径（后端给的，原样展示）。 */
  path: string;
  /** 上一个动作还没回来时禁用按钮，避免连点。 */
  busy: boolean;
  onChangePath: () => void | Promise<void>;
  onOverwrite: () => void | Promise<void>;
  /** 取消这次导出（已完成的产物保留）。 */
  onReject: () => void | Promise<void>;
}) {
  return (
    <div className="rounded-lg border border-rose-400/50 p-2" data-assistant-conflict>
      <p className="text-[11px] text-rose-500">目标已存在：{path}</p>
      <p className="mt-0.5 text-[10px] text-fg-muted">
        覆盖会替换原文件；不覆盖就取消这次导出（已完成的产物保留）。
      </p>
      <div className="mt-1 flex gap-1">
        <button
          type="button"
          data-assistant-change-path
          disabled={busy}
          onClick={() => void onChangePath()}
          className="rounded-md border border-hairline px-2 py-1 text-[11px] text-fg disabled:opacity-50"
        >
          换个位置…
        </button>
        <button
          type="button"
          data-assistant-overwrite
          disabled={busy}
          onClick={() => void onOverwrite()}
          className="rounded-md bg-rose-500 px-2 py-1 text-[11px] text-white disabled:opacity-50"
        >
          覆盖导出
        </button>
        <button
          type="button"
          data-assistant-reject-overwrite
          disabled={busy}
          onClick={() => void onReject()}
          className="rounded-md border border-hairline px-2 py-1 text-[11px] text-fg disabled:opacity-50"
        >
          取消导出
        </button>
      </div>
    </div>
  );
}
