/**
 * 评估弹窗：套件列表、跑一套、导入 ARC、导出报告、评分历史。
 *
 * 纯展示 + 回调：数据在 `use-harness-benchmark.hook.ts` 里。
 */
import { formatFirstPass, formatSeconds, formatTokens } from "../../lib/harness-format.service";
import type { HistoryEntry, Suite } from "../../lib/harness-run-types";

type Props = {
  benchmarkBusy: boolean;
  benchmarkError: string | null;
  benchmarkNotice: string | null;
  dirImportBusy: boolean;
  evalModel: string;
  history: HistoryEntry[];
  historyBusy: boolean;
  importBusy: boolean;
  onClose: () => void;
  onEvalModelChange: (value: string) => void;
  onExportReport: (format?: "md" | "json" | "csv") => void;
  onImportArcDir: () => void;
  onImportArcFile: () => void;
  onRecordSnapshot: () => void;
  onRunSuite: (id: string) => void;
  reportBusy: boolean;
  runLabel: string | null;
  suites: Suite[];
};

export function HarnessBenchmarkDialog(props: Props) {
  const {
    benchmarkBusy,
    benchmarkError,
    benchmarkNotice,
    dirImportBusy,
    evalModel,
    history,
    historyBusy,
    importBusy,
    onClose,
    onEvalModelChange,
    onExportReport,
    onImportArcDir,
    onImportArcFile,
    onRecordSnapshot,
    onRunSuite,
    reportBusy,
    runLabel,
    suites,
  } = props;

  return (
    <div
      className="overlay-in fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
      onClick={onClose}
    >
      <div
        className="pop-in w-full max-w-[460px] rounded-lg border border-hairline bg-canvas p-4 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="text-[13px] font-semibold">评估套件</div>
          <div className="flex items-center gap-2">
            <button
              disabled={reportBusy}
              className="rounded border border-hairline px-2 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-50"
              title="生成 Markdown 评估报告并保存"
              onClick={() => onExportReport()}
            >
              {reportBusy ? "生成中…" : "导出评估报告"}
            </button>
            <button
              disabled={reportBusy}
              className="rounded border border-hairline px-2 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-50"
              title="机器可读的 JSON 报告（scorecard/runs/failures/snapshots）"
              onClick={() => onExportReport("json")}
            >
              导出 JSON
            </button>
            <button
              disabled={reportBusy}
              className="rounded border border-hairline px-2 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-50"
              title="每单明细 CSV（run/task/outcome/rounds/seconds/tokens/model）"
              onClick={() => onExportReport("csv")}
            >
              导出 CSV
            </button>
            <button
              disabled={importBusy}
              className="rounded border border-hairline px-2 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-50"
              title="把 ARC 格式 JSON（train/test 网格）转成套件"
              onClick={onImportArcFile}
            >
              {importBusy ? "导入中…" : "导入 ARC JSON"}
            </button>
            <button
              disabled={dirImportBusy}
              className="rounded border border-hairline px-2 py-0.5 text-[10px] text-fg-muted hover:text-fg disabled:opacity-50"
              title="把一个目录下的 ARC JSON 全部转成套件"
              onClick={onImportArcDir}
            >
              {dirImportBusy ? "导入中…" : "导入 ARC 目录"}
            </button>
            <button className="text-fg-muted hover:text-fg" onClick={onClose}>
              ×
            </button>
          </div>
        </div>
        <div className="mt-1 text-[11px] text-fg-muted">
          选一套，harness 会把任务串行入队；跑完用 bench:&lt;id&gt; 标签筛列表。
        </div>
        <div className="mt-2 flex items-center gap-2">
          <span className="shrink-0 text-[10px] text-fg-muted">模型覆盖</span>
          <input
            value={evalModel}
            onChange={(event) => onEvalModelChange(event.target.value)}
            placeholder="留空=默认；如 workbuddy/hy4free"
            className="w-full rounded border border-hairline bg-canvas px-2 py-0.5 text-[10px] text-fg outline-none focus:border-fg-muted"
          />
        </div>
        <div className="mt-1 text-[10px] text-fg-muted">
          填了模型：运行该套件时传给 harness，并按该模型过滤评分（旧 run 没有模型记录，不会被算进来）。
        </div>
        {benchmarkNotice && <div className="mt-2 text-[11px] text-emerald-700 dark:text-emerald-300">{benchmarkNotice}</div>}
        {benchmarkError && <div className="mt-2 text-[11px] text-red-600">{benchmarkError}</div>}
        <div className="mt-3 flex max-h-[50vh] flex-col gap-2 overflow-auto">
          {suites.map((suite) => (
            <div key={suite.id} className="rounded-md border border-hairline p-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[12px] font-medium">
                  {suite.name}
                  <span className="ml-1 text-[10px] text-fg-muted">({suite.id})</span>
                </div>
                <button
                  disabled={benchmarkBusy}
                  className="rounded bg-brand px-2 py-0.5 text-[10px] text-white hover:bg-brand-hover disabled:opacity-50"
                  onClick={() => onRunSuite(suite.id)}
                >
                  {benchmarkBusy ? "入队中…" : "运行"}
                </button>
              </div>
              <div className="mt-0.5 text-[10px] text-fg-muted">
                {suite.tasks} 个任务 · {suite.description}
              </div>
              <div className="mt-0.5 text-[10px] text-fg-muted">
                {suite.stats && suite.stats.total > 0
                  ? `上次 ${suite.stats.complete}/${suite.stats.finished} · ${formatFirstPass(suite.stats)} · 中位 ${formatSeconds(suite.stats.medianSeconds)} · ${formatTokens(suite.stats.tokensTotal)}tk`
                  : "还没有跑过"}
              </div>
            </div>
          ))}
          {suites.length === 0 && !benchmarkError && (
            <div className="text-[11px] text-fg-muted">
              没有可用套件（harness 的 benchmarks/ 没找到，或版本太旧）。
            </div>
          )}
        </div>

        <div className="mt-3 border-t border-hairline pt-2">
          <div className="flex items-center justify-between">
            <div className="text-[11px] text-fg-muted">
              评分历史{runLabel ? ` · ${runLabel}` : "（全局）"}
            </div>
            <button
              disabled={historyBusy}
              className="rounded border border-hairline px-2 py-0.5 text-[10px] hover:text-fg disabled:opacity-50"
              onClick={onRecordSnapshot}
            >
              {historyBusy ? "记录中…" : "记录当前评分"}
            </button>
          </div>
          {history.length === 0 ? (
            <div className="mt-1 text-[10px] text-fg-muted">还没有记录；点上面的按钮存一个基线。</div>
          ) : (
            <div className="mt-1 flex flex-col gap-0.5">
              {history.map((entry, index) => {
                // 只和同标签的上一条比：全局和某套评测混着比没有意义
                const previous = history
                  .slice(0, index)
                  .reverse()
                  .find((item) => item.label === entry.label);
                const delta = previous ? entry.avgSeconds - previous.avgSeconds : 0;
                return (
                  <div
                    key={`${entry.ts}-${index}`}
                    className="flex items-center justify-between gap-2 text-[10px] text-fg-muted"
                  >
                    <span className="truncate">
                      {entry.label ? `${entry.label} · ` : "全局 · "}
                      {new Date(entry.ts).toLocaleString()} · 完成率 {Math.round(entry.passRate * 100)}% ·{" "}
                      {formatSeconds(entry.avgSeconds)} · {formatTokens(entry.tokensTotal)}tk
                    </span>
                    <span className={delta > 0 ? "text-amber-700 dark:text-amber-300" : delta < 0 ? "text-emerald-600" : ""}>
                      {previous ? `${delta > 0 ? "+" : ""}${Math.round(delta)}s` : "基线"}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
