/**
 * 评估弹窗的数据层：套件列表、跑整套、导入 ARC、导出报告、评分历史快照。
 *
 * 桌面版走进程内引擎 commands（engine-api 分发），浏览器预览回落 CLI 的 HTTP。
 * 失败都如实显示后端原话，不做「假装成功」的兜底。
 */
import { useEffect, useState } from "react";

import { inTauri, pickCsvPath, pickDirectory, pickJsonFile, pickJsonPath, pickTextPath, writeText } from "../lib/api";
import { engineGet, engineRequest } from "../lib/engine-api.service";
import { formatSeconds, formatTokens } from "../lib/harness-format.service";
import type { HistoryEntry, Suite } from "../lib/harness-run-types";

type Options = {
  load: () => Promise<void>;
  runLabel: string | null;
  setRunLabel: (label: string | null) => void;
};

export type HarnessBenchmark = ReturnType<typeof useHarnessBenchmark>;

export function useHarnessBenchmark({ load, runLabel, setRunLabel }: Options) {
  const [benchmarkOpen, setBenchmarkOpen] = useState(false);
  const [suites, setSuites] = useState<Suite[]>([]);
  const [benchmarkBusy, setBenchmarkBusy] = useState(false);
  const [benchmarkNotice, setBenchmarkNotice] = useState<string | null>(null);
  const [benchmarkError, setBenchmarkError] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [dirImportBusy, setDirImportBusy] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  /** 可选的模型覆盖：填了就按该模型跑套件，并只统计该模型。 */
  const [evalModel, setEvalModel] = useState("");

  const labelQuery = runLabel ? `&label=${encodeURIComponent(runLabel)}` : "";

  const reloadSuites = async () => {
    const data = await engineGet("/api/benchmarks")
      .then((response) => (response.ok ? (response.json() as { suites?: Suite[] }) : null))
      .catch(() => null);
    setSuites(Array.isArray(data?.suites) ? data.suites : []);
  };

  const reloadHistory = async () => {
    const data = await engineGet(`/api/scorecard/history?limit=10${labelQuery}`)
      .then((response) => (response.ok ? (response.json() as { items?: HistoryEntry[] }) : null))
      .catch(() => null);
    setHistory(Array.isArray(data?.items) ? data.items : []);
  };

  // 打开弹窗时读套件列表（拿不到时显示空并说明）
  useEffect(() => {
    if (!benchmarkOpen) return;
    setBenchmarkError(null);
    setBenchmarkNotice(null);
    engineGet("/api/benchmarks")
      .then((response) => {
        const data = response.ok ? (response.json() as { suites?: Suite[] }) : null;
        setSuites(Array.isArray(data?.suites) ? data.suites : []);
      })
      .catch(() => setBenchmarkError("连不上 harness 引擎"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [benchmarkOpen]);

  // 评分历史：打开弹窗或切换评估标签时刷新
  useEffect(() => {
    if (!benchmarkOpen) return;
    void reloadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [benchmarkOpen, runLabel]);

  /** 导入 ARC 目录：每个 JSON 一个套件（后端会隔离坏文件）。 */
  const importArcDir = async () => {
    const dir = await pickDirectory();
    if (!dir) return;
    setDirImportBusy(true);
    setBenchmarkError(null);
    setBenchmarkNotice(null);
    try {
      const response = await engineRequest("POST", "/api/benchmarks/import-arc-dir", {
        dir,
        force: true,
      });
      const body = response.json() as Record<string, unknown>;
      if (!response.ok) {
        setBenchmarkError(
          typeof body.error === "string" ? body.error : `目录导入失败（HTTP ${response.status}）`,
        );
        return;
      }
      const errorCount = Array.isArray(body.errors) ? body.errors.length : 0;
      setBenchmarkNotice(
        `已导入 ${body.count} 个套件${errorCount > 0 ? `（${errorCount} 个文件失败）` : ""}`,
      );
      await reloadSuites();
    } catch {
      setBenchmarkError("连不上 harness 引擎");
    } finally {
      setDirImportBusy(false);
    }
  };

  /** 导入单个 ARC JSON。 */
  const importArcFile = async () => {
    const path = await pickJsonFile();
    if (!path) return;
    setImportBusy(true);
    setBenchmarkError(null);
    setBenchmarkNotice(null);
    try {
      const response = await engineRequest("POST", "/api/benchmarks/import-arc", {
        path,
        force: true,
      });
      const body = response.json() as Record<string, unknown>;
      if (!response.ok) {
        setBenchmarkError(
          typeof body.error === "string" ? body.error : `导入失败（HTTP ${response.status}）`,
        );
        return;
      }
      setBenchmarkNotice(`已导入 ${body.suite}（${body.tasks} 道题）`);
      await reloadSuites();
    } catch {
      setBenchmarkError("连不上 harness 引擎");
    } finally {
      setImportBusy(false);
    }
  };

  /** 导出评估报告：Markdown（人读）/ JSON（机器读）/ CSV（每单明细）。 */
  const exportReport = async (format: "md" | "json" | "csv" = "md") => {
    setReportBusy(true);
    setBenchmarkError(null);
    setBenchmarkNotice(null);
    try {
      const params = new URLSearchParams();
      if (runLabel) params.set("label", runLabel);
      if (format !== "md") params.set("format", format);
      const query = params.toString();
      const response = await engineGet(`/api/report${query ? `?${query}` : ""}`);
      if (!response.ok) {
        setBenchmarkError(`生成报告失败（HTTP ${response.status}）`);
        return;
      }
      // 引擎对 markdown/csv 包一层 {text}；JSON 报告直接是对象
      const value = response.json() as { text?: string };
      const text =
        typeof value.text === "string"
          ? value.text
          : format === "json"
            ? JSON.stringify(value, null, 2)
            : "";
      if (!text) {
        setBenchmarkError("报告内容为空");
        return;
      }
      if (!inTauri) {
        setBenchmarkError("浏览器预览不能保存文件：请在云章桌面版里用。");
        return;
      }
      const path =
        format === "json"
          ? await pickJsonPath("评估报告.json")
          : format === "csv"
            ? await pickCsvPath("评估报告.csv")
            : await pickTextPath("评估报告.md");
      if (!path) return;
      await writeText(path, text);
      setBenchmarkNotice(`报告已保存：${path}`);
    } catch {
      setBenchmarkError("导出报告失败（引擎或文件对话框）");
    } finally {
      setReportBusy(false);
    }
  };

  /** 记录一次评分快照（趋势用）。 */
  const recordSnapshot = async () => {
    setHistoryBusy(true);
    setBenchmarkError(null);
    try {
      const response = await engineRequest("POST", "/api/scorecard/snapshot", {
        label: runLabel ?? undefined,
        note: runLabel ? "评估记录" : "全局记录",
      });
      const body = response.json() as Record<string, unknown>;
      if (!response.ok) {
        setBenchmarkError(
          typeof body.error === "string" ? body.error : `记录失败（HTTP ${response.status}）`,
        );
        return;
      }
      setBenchmarkNotice(
        `已记录：完成率 ${Math.round(((body.passRate as number) ?? 0) * 100)}% · 平均 ${formatSeconds(
          (body.avgSeconds as number) ?? 0,
        )} · token ${formatTokens((body.tokensTotal as number) ?? 0)}`,
      );
      await reloadHistory();
    } catch {
      setBenchmarkError("连不上 harness 引擎");
    } finally {
      setHistoryBusy(false);
    }
  };

  /** 跑一整套评测：引擎串行入队；跑完后按 bench:<suite> 标签筛列表。 */
  const runSuite = async (id: string) => {
    setBenchmarkBusy(true);
    setBenchmarkError(null);
    setBenchmarkNotice(null);
    try {
      const response = await engineRequest("POST", "/api/benchmark", {
        suite: id,
        model: evalModel.trim() || undefined,
      });
      const body = response.json() as Record<string, unknown>;
      if (!response.ok) {
        setBenchmarkError(
          typeof body.error === "string" ? body.error : `运行失败（HTTP ${response.status}）`,
        );
        return;
      }
      setBenchmarkNotice(`已入队 ${body.count} 单（标签 bench:${id}）`);
      setRunLabel(`bench:${id}`);
      await load();
    } catch {
      setBenchmarkError("连不上 harness 引擎");
    } finally {
      setBenchmarkBusy(false);
    }
  };

  return {
    benchmarkBusy,
    benchmarkError,
    benchmarkNotice,
    benchmarkOpen,
    dirImportBusy,
    evalModel,
    exportReport,
    history,
    historyBusy,
    importArcDir,
    importArcFile,
    importBusy,
    recordSnapshot,
    reportBusy,
    runSuite,
    setBenchmarkOpen,
    setEvalModel,
    suites,
  };
}
