/**
 * 任务页（编排层）。
 *
 * 把四层 hook 组装起来：服务生命周期 / 列表数据 / 单条运行控制 / 评估 / 批量导出，
 * 然后渲染左栏列表、右栏详情、评估弹窗和下单弹窗。
 *
 * 具体逻辑都在 hooks 与 lib 里，这个文件只负责连线。
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Play } from "lucide-react";

import { HarnessBenchmarkDialog } from "../components/harness/harness-benchmark.component";
import { HarnessPipelines } from "../components/harness/harness-pipelines.component";
import { usePipelineLink } from "../hooks/use-pipeline-link.hook";
import { HarnessRunDetail } from "../components/harness/harness-run-detail.component";
import { HarnessRunList } from "../components/harness/harness-run-list.component";
import { OrderDialog } from "../components/OrderDialog";
import { useHarnessBenchmark } from "../hooks/use-harness-benchmark.hook";
import { useHarnessExport } from "../hooks/use-harness-export.hook";
import { useHarnessRunControl } from "../hooks/use-harness-run-control.hook";
import { useHarnessRuns } from "../hooks/use-harness-runs.hook";
import { useHarnessService } from "../hooks/use-harness-service.hook";
import { HARNESS_BASE, inTauri, openPath } from "../lib/api";
import {
  collectRunImageToAssets,
  collectRunImageToCanvas,
  copyHandoffInputs,
  resolveRunWorkspace,
} from "../lib/harness-api.service";
import type { HarnessOrderDraft } from "../lib/asset-ref";

/**
 * 任务页：把长程 harness 的状态直接放进云章。
 *
 * 数据全部来自 harness 自己的本地服务，前端不猜、不推断：
 * 连不上就明说「连不上」，没有任务就说「还没有任务」。
 */
export function HarnessPage({
  draft,
  onDraftConsumed,
  focusRun,
}: {
  /** 从创作台「交给 harness」带过来的订单草稿（token 变化即视为新草稿，含完整 handoff） */
  draft?: HarnessOrderDraft | null;
  onDraftConsumed?: () => void;
  /** 从协作页点节点过来：优先选中这一单（token 变化即视为新的跳转） */
  focusRun?: { dir: string; token: number } | null;
} = {}) {
  const runs = useHarnessRuns();
  const [orderOpen, setOrderOpen] = useState(false);
  /** 左栏看什么：运行列表 / 流水线 */
  const [view, setView] = useState<"runs" | "pipelines">("runs");
  /** 从 run 详情回链时，高亮哪条流水线 */
  const [pipelineFocus, setPipelineFocus] = useState<string | null>(null);
  /** 当前选中的 run 属于哪条流水线（详情里显示回链） */
  const pipelineLink = usePipelineLink(runs.selected);

  const service = useHarnessService(() => void runs.load());
  const gatewayNote = service.gateway
    ? service.gateway.running
      ? null
      : service.gateway.message
    : null;
  const control = useHarnessRunControl({
    detailOutcome: runs.detail?.outcome,
    load: runs.load,
    selected: runs.selected,
    selectedLive: runs.selectedLive,
    selectedRun: runs.selectedRun,
  });
  const benchmark = useHarnessBenchmark({
    load: runs.load,
    runLabel: runs.runLabel,
    setRunLabel: runs.setRunLabel,
  });
  const exporter = useHarnessExport({ runs: runs.runs, shownRuns: runs.shownRuns });

  // 出图结果回收（t9）：完成后一键收进资产库 / 画布，按源路径 / run 标签去重。
  const [collectBusy, setCollectBusy] = useState<"assets" | "canvas" | null>(null);
  const [collectNotice, setCollectNotice] = useState<string | null>(null);
  const [collectError, setCollectError] = useState<string | null>(null);
  // 下单后复制引用图的 provenance 反馈（成功绿 / 失败红）。
  const [inputNote, setInputNote] = useState<{ text: string; ok: boolean } | null>(null);
  const canCollect = Boolean(runs.selectedRun?.workspace_path && runs.detail?.outcome === "complete");

  const collectToAssets = useCallback(async () => {
    const workspace = runs.selectedRun?.workspace_path;
    if (!workspace) return;
    setCollectBusy("assets");
    setCollectError(null);
    setCollectNotice(null);
    try {
      const result = await collectRunImageToAssets(workspace, runs.selectedRun?.goal ?? "");
      setCollectNotice(
        result.added > 0
          ? "已回收到资产库（复制进 assets/ 并入索引）"
          : "这张图已在资产库，未重复回收",
      );
    } catch (cause) {
      setCollectError(`回收到资产库失败：${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setCollectBusy(null);
    }
  }, [runs]);

  const collectToCanvas = useCallback(async () => {
    const workspace = runs.selectedRun?.workspace_path;
    if (!workspace) return;
    setCollectBusy("canvas");
    setCollectError(null);
    setCollectNotice(null);
    try {
      const runId = runs.detail?.run_id ?? runs.selected;
      const result = await collectRunImageToCanvas(
        workspace,
        runId,
        runs.selectedRun?.goal ?? "",
        "Harness 回收",
      );
      setCollectNotice(
        result.created
          ? "已回收到画布「Harness 回收」（新建图片节点）"
          : "画布「Harness 回收」已有这一单的节点，未重复落节点",
      );
    } catch (cause) {
      setCollectError(`回收到画布失败：${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setCollectBusy(null);
    }
  }, [runs]);

  // 从创作台「交给 harness」过来：直接把下单弹窗打开（正文由弹窗预填）
  useEffect(() => {
    if (!draft) return;
    const t = window.setTimeout(() => setOrderOpen(true), 0);
    return () => window.clearTimeout(t);
  }, [draft]);

  // 从协作页点节点过来：切回运行列表并优先选中那一单
  useEffect(() => {
    if (!focusRun?.dir) return;
    const t = window.setTimeout(() => {
      setView("runs");
      runs.preferRun(focusRun.dir);
      void runs.load();
    }, 0);
    return () => window.clearTimeout(t);
  }, [focusRun, runs]);

  const handlePlaced = useCallback(
    async (dir: string | null) => {
      if (dir) runs.preferRun(dir);
      await runs.load();
      // 下单后把引用图复制进任务工作区 inputs/ 并记 provenance（源→工作区映射）。
      const handoff = draft?.handoff;
      if (!dir || !handoff || handoff.refs.length === 0) return;
      const workspace = await resolveRunWorkspace(dir);
      if (!workspace) {
        setInputNote({ text: "引用图未复制：找不到这一单的工作区路径", ok: false });
        return;
      }
      const { entries, errors } = await copyHandoffInputs(handoff.refs, workspace);
      setInputNote(
        errors.length > 0
          ? { text: `引用图复制 ${entries.length}/${handoff.refs.length} 成功：${errors.join("；")}`, ok: false }
          : { text: `已把 ${entries.length} 张引用图复制进工作区 inputs/，并记录 provenance.json`, ok: true },
      );
    },
    [runs, draft],
  );

  if (runs.status === "down") {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <AlertTriangle className="text-amber-500" size={28} strokeWidth={1.5} />
        <div className="text-sm font-medium text-fg">没有连接到 harness 引擎</div>
        <div className="max-w-md text-xs leading-relaxed text-fg-muted">
          {inTauri ? (
            <>
              云章内置的 harness 引擎没有响应，所以这里没有任务可显示——这不是「没有任务」，是「连不上」。
              {service.service?.runs_root && (
                <div className="mt-1 opacity-70">账本目录：{service.service.runs_root}</div>
              )}
            </>
          ) : (
            <>
              浏览器预览读的是 CLI 的本地服务{" "}
              <code className="rounded bg-surface px-1">{HARNESS_BASE}</code>。
              它没在运行，所以这里没有任务可显示——这不是「没有任务」，是「连不上」。
            </>
          )}
        </div>
        {inTauri ? (
          <div className="flex flex-col items-center gap-2">
            <button
              disabled={service.busy}
              onClick={() => void service.toggleService(true)}
              className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              <Play size={13} strokeWidth={2} />
              {service.busy ? "恢复中…" : "重新启动引擎"}
            </button>
            {service.service?.last_error && (
              <div className="max-w-md text-[11px] leading-relaxed text-fg-muted">
                上次的错误：{service.service.last_error}
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-lg border border-hairline bg-surface px-3 py-2 text-left text-[11px] leading-relaxed text-fg-muted">
            在 harness 目录里启动：<br />
            <code>.\run.ps1 web</code>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b border-hairline px-3 py-1.5">
        {(
          [
            ["runs", "运行"],
            ["pipelines", "流水线"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            onClick={() => setView(value)}
            className={`rounded-full px-3 py-1 text-[11px] ${
              view === value ? "bg-brand-soft text-brand" : "text-fg-muted hover:bg-surface hover:text-fg"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {view === "pipelines" && (
        <HarnessPipelines
          focusId={pipelineFocus}
          onOpenRun={(dir) => {
            runs.preferRun(dir);
            runs.setSelected(dir);
            setView("runs");
          }}
        />
      )}

      {view === "runs" && (
      <div className="flex min-h-0 flex-1">
        <HarnessRunList
          allShownPicked={exporter.allShownPicked}
          busy={service.busy}
          debouncedQuery={runs.debouncedQuery}
          exportBusy={exporter.exportBusy}
          exportError={exporter.exportError}
          exportResult={exporter.exportResult}
          liveOutcome={control.live?.outcome ?? null}
          multiSelect={exporter.multiSelect}
          onClearLabel={() => runs.setRunLabel(null)}
          onClearQuery={() => runs.setRunQuery("")}
          onExportSelected={() => void exporter.exportSelected()}
          onFilterChange={runs.setRunFilter}
          onOpenBenchmark={() => benchmark.setBenchmarkOpen(true)}
          onOpenOrder={() => setOrderOpen(true)}
          onQueryChange={runs.setRunQuery}
          onReload={() => void runs.load()}
          onRemoveQueued={(index) => void runs.removeQueued(index)}
          onSelectRun={runs.setSelected}
          onStopService={() => void service.toggleService(false)}
          onStartEngine={() => void service.toggleService(true)}
          onToggleAllShown={exporter.toggleAllShown}
          onToggleMultiSelect={exporter.toggleMultiSelect}
          onTogglePicked={exporter.togglePicked}
          pickedDirs={exporter.pickedDirs}
          queue={runs.queue}
          queueError={runs.queueError}
          runFilter={runs.runFilter}
          runLabel={runs.runLabel}
          runQuery={runs.runQuery}
          runsDone={runs.runsDone}
          runsLive={runs.runsLive}
          runsProblem={runs.runsProblem}
          runsTotal={runs.runs.length}
          scorecard={runs.scorecard}
          selected={runs.selected}
          shownRuns={runs.shownRuns}
          stopped={Boolean(service.service?.stopped)}
          gatewayNote={gatewayNote}
          showStop={inTauri && !service.service?.stopped}
          status={runs.status}
          totalRuns={runs.totalRuns}
        />

        <HarnessRunDetail
          canCancel={control.canCancel}
          canCollect={canCollect}
          collectBusy={collectBusy}
          collectNotice={collectNotice}
          collectError={collectError}
          inputNote={inputNote}
          onCollectToAssets={() => void collectToAssets()}
          onCollectToCanvas={() => void collectToCanvas()}
          canResume={control.canResume}
          capRounds={control.capRounds}
          controlBusy={control.controlBusy}
          controlError={control.controlError}
          controlNotice={control.controlNotice}
          detail={runs.detail}
          diffError={control.diffError}
          diffRound={control.diffRound}
          diffText={control.diffText}
          eventLines={control.eventLines}
          eventsBoxRef={control.eventsBoxRef}
          onEventsScroll={control.onEventsScroll}
          eventsError={control.eventsError}
          eventsOpen={control.eventsOpen}
          halted={Boolean(runs.selectedRun?.halted)}
          live={control.live}
          onCancel={() => void control.cancelRun()}
          onFilterWorkspace={runs.setRunQuery}
          onResume={() => void control.resumeRun()}
          onToggleDiff={(dir, round) => void control.toggleDiff(dir, round)}
          onToggleEvents={() => control.setEventsOpen((open) => !open)}
          openReport={(runDir) =>
            void openPath(`${runDir}\\report.html`).catch(() =>
              control.setControlError("打开报告失败：report.html 可能还没生成"),
            )
          }
          selected={runs.selected}
          selectedLive={runs.selectedLive}
          workspacePath={runs.selectedRun?.workspace_path}
          pipelineLink={pipelineLink}
          onOpenPipeline={(id) => {
            setPipelineFocus(id);
            setView("pipelines");
          }}
        />
      </div>
      )}

      {benchmark.benchmarkOpen && (
        <HarnessBenchmarkDialog
          benchmarkBusy={benchmark.benchmarkBusy}
          benchmarkError={benchmark.benchmarkError}
          benchmarkNotice={benchmark.benchmarkNotice}
          dirImportBusy={benchmark.dirImportBusy}
          evalModel={benchmark.evalModel}
          history={benchmark.history}
          historyBusy={benchmark.historyBusy}
          importBusy={benchmark.importBusy}
          onClose={() => benchmark.setBenchmarkOpen(false)}
          onEvalModelChange={benchmark.setEvalModel}
          onExportReport={(format) => void benchmark.exportReport(format)}
          onImportArcDir={() => void benchmark.importArcDir()}
          onImportArcFile={() => void benchmark.importArcFile()}
          onRecordSnapshot={() => void benchmark.recordSnapshot()}
          onRunSuite={(id) => void benchmark.runSuite(id)}
          reportBusy={benchmark.reportBusy}
          runLabel={runs.runLabel}
          suites={benchmark.suites}
        />
      )}

      <OrderDialog
        open={orderOpen}
        onOpenChange={(open) => {
          setOrderOpen(open);
          if (!open) onDraftConsumed?.();
        }}
        initialBody={draft?.body}
        onPlaced={(dir) => void handlePlaced(dir)}
      />
    </>
  );
}


