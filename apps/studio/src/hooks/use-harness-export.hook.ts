/**
 * 多选 + 批量导出（任务页左栏底部那条）。
 *
 * 只负责选中集合与导出结果；真正的复制规则在 `harness-run-export.service.ts`。
 */
import { useState } from "react";

import { inTauri, pickDirectory } from "../lib/api";
import { errorMessage } from "../lib/harness-format.service";
import { copyRun } from "../lib/harness-run-export.service";
import type { Run } from "../lib/harness-run-types";

type Options = {
  runs: Run[];
  shownRuns: Run[];
};

export type HarnessExport = ReturnType<typeof useHarnessExport>;

export function useHarnessExport({ runs, shownRuns }: Options) {
  const [multiSelect, setMultiSelect] = useState(false);
  const [pickedDirs, setPickedDirs] = useState<string[]>([]);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportResult, setExportResult] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const validPickedDirs = pickedDirs.filter((dir) => runs.some((run) => run.dir === dir));

  const togglePicked = (dir: string) => {
    setPickedDirs((previous) =>
      previous.includes(dir) ? previous.filter((item) => item !== dir) : [...previous, dir],
    );
  };

  const allShownPicked =
    shownRuns.length > 0 && shownRuns.every((run) => validPickedDirs.includes(run.dir));

  /** 全选/取消全选：只作用于当前筛选（含搜索结果）里看得见的任务。 */
  const toggleAllShown = () => {
    const shown = shownRuns.map((run) => run.dir);
    setPickedDirs((previous) => {
      const active = previous.filter((dir) => runs.some((run) => run.dir === dir));
      return allShownPicked
        ? active.filter((dir) => !shown.includes(dir))
        : [...new Set([...active, ...shown])];
    });
  };

  const toggleMultiSelect = () => {
    const next = !multiSelect;
    setMultiSelect(next);
    if (!next) setPickedDirs([]);
    setExportResult(null);
    setExportError(null);
  };

  const exportSelected = async () => {
    if (exportBusy) return;
    if (!inTauri) {
      setExportResult(null);
      setExportError("浏览器预览不能导出：请在云章桌面版里用。");
      return;
    }
    const targets = runs.filter((run) => validPickedDirs.includes(run.dir));
    if (targets.length === 0) {
      setExportError("还没有选中任务。");
      return;
    }
    setExportBusy(true);
    setExportResult(null);
    setExportError(null);
    try {
      const root = await pickDirectory();
      if (!root) {
        setExportResult("已取消导出（没有选择目录）。");
        return;
      }
      let okRuns = 0;
      let failRuns = 0;
      let copied = 0;
      let skipped = 0;
      let firstError: string | null = null;
      let flat = false;
      for (const run of targets) {
        let result = await copyRun(root, run, flat);
        if (result.noDir && !flat) {
          flat = true;
          result = await copyRun(root, run, true);
        }
        copied += result.copied;
        skipped += result.skipped;
        if (result.errors.length > 0) {
          failRuns += 1;
          firstError ??= `${run.run} ${result.errors[0]}`;
        } else {
          okRuns += 1;
        }
      }
      const summary = [
        `成功 ${okRuns} 单 / 失败 ${failRuns} 单（复制 ${copied} 个文件${
          skipped > 0 ? `，跳过 ${skipped} 个不存在的文件` : ""
        }）`,
      ];
      if (flat) summary.push("云章当前版本不能建子目录，已按「<run-id>--文件名」扁平导出");
      setExportResult(summary.join("；"));
      setExportError(firstError);
    } catch (error) {
      setExportError(`导出失败：${errorMessage(error)}`);
    } finally {
      setExportBusy(false);
    }
  };

  return {
    allShownPicked,
    exportBusy,
    exportError,
    exportResult,
    exportSelected,
    multiSelect,
    pickedDirs: validPickedDirs,
    toggleAllShown,
    toggleMultiSelect,
    togglePicked,
  };
}
