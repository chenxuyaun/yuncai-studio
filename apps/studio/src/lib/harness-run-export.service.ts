/**
 * 批量导出：把选中 run 的报告/状态/任务/每轮 diff 复制到一个目录。
 *
 * 云章的 `save_as` 只 copy、不建父目录，所以碰到「找不到路径」(os error 3) 时
 * 会退到 `<run-id>--文件名` 的扁平布局重试，并在结果里说明。
 */
import { saveAs } from "../lib/api";
import { copyErrorKind, errorMessage } from "../lib/harness-format.service";
import type { Run } from "../lib/harness-run-types";

/** 一行任务要导出的文件（相对 run 目录）。轮数用列表里 harness 写的 rounds。 */
export function filesOfRun(run: Run): string[] {
  return [
    "report.html",
    "state.json",
    "task.md",
    ...Array.from(
      { length: Math.max(0, Math.round(run.rounds)) },
      (_, index) => `rounds/round_${index + 1}/workspace.diff`,
    ),
  ];
}

export type CopyResult = {
  copied: number;
  skipped: number;
  noDir: boolean;
  errors: string[];
};

/** 复制一单到 root；flat=true 时用 `<run-id>--<文件名>` 免建目录。 */
export async function copyRun(root: string, run: Run, flat: boolean): Promise<CopyResult> {
  const result: CopyResult = { copied: 0, skipped: 0, noDir: false, errors: [] };
  const runId = run.run || run.workspace || "run";
  for (const relative of filesOfRun(run)) {
    const from = `${run.dir}\\${relative.replace(/\//g, "\\")}`;
    const to = flat
      ? `${root}\\${runId}--${relative.replace(/[\\/]/g, "-")}`
      : `${root}\\${runId}\\${relative.replace(/\//g, "\\")}`;
    try {
      await saveAs(from, to);
      result.copied += 1;
    } catch (error) {
      const message = errorMessage(error);
      const kind = copyErrorKind(message);
      if (kind === "missing-source") {
        // report.html / workspace.diff 没生成是正常的：跳过，不记失败
        result.skipped += 1;
      } else if (kind === "no-dir" && !flat) {
        result.noDir = true;
        break;
      } else {
        result.errors.push(`${relative}：${message}`);
      }
    }
  }
  return result;
}
