/**
 * 拉片页（云章第 10 个入口）。
 *
 * 一比一复刻 PRD《拉片》查看器：四个视图（时间轴 / 拉片表 / 场次与全片分析 / 节奏与角色）
 * 共享同一份数据与同一套跳转（`gotoShot`）。
 *
 * 数据策略（用户已确认）：内置演示数据 + 支持导入；视频用「选择本地视频」加载，
 * 演示数据的时间码是固定的，视频对不上时以视频为准（界面如实说明）。
 */
import { Check, FileVideo, RotateCcw, Save, Upload, X } from "lucide-react";
import { useEffect, useState } from "react";

import { LapianAnalysisView } from "../components/lapian/lapian-analysis-view.component";
import { LapianPlayer } from "../components/lapian/lapian-player.component";
import { LapianRhythmView } from "../components/lapian/lapian-rhythm-view.component";
import { LapianShotCard } from "../components/lapian/lapian-shot-card.component";
import { LapianTableView } from "../components/lapian/lapian-table-view.component";
import { LapianTimeline } from "../components/lapian/lapian-timeline.component";
import { openDialog } from "../lib/api-base";
import { readDocument, requestOpenGrant, writeText } from "../lib/api-files";
import { applySrt, parseLapianJson, parseSrt } from "../lib/lapian/import";
import { analyzeVideo } from "../lib/lapian/analyze";
import { useLapian } from "../lib/lapian/use-lapian.hook";
import { LAPIAN_VIEWS } from "../lib/lapian/types";

export function LapianPage() {
  const store = useLapian();
  const [notice, setNotice] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);

  /** 保存状态 chip 文案：演示态/脏/保存中/已保存/失败，如实反映持久化状态。 */
  const saveStatusText =
    store.status === "loading"
      ? "读取项目…"
      : store.status === "demo"
        ? "首次演示 · 导入/分析后自动保存"
        : store.saveError
          ? `保存失败：${store.saveError}`
          : store.saving
            ? "保存中…"
            : store.dirty
              ? "有未保存修改…"
              : store.lastSavedAt
                ? `已自动保存 ${new Date(store.lastSavedAt).toLocaleTimeString()}`
                : "项目已就绪";

  /** 字段编辑回调：读盘期间不挂（不然编辑的是演示数据，读回来的项目会被覆盖）。
   *  传给两张镜头卡（时间轴当前镜 + 拉片表展开行），卡片内部共享同一个 hook action。 */
  const editProps =
    store.status === "loading"
      ? {}
      : {
          onUpdateField: store.updateShotField,
          onUpdateLines: store.updateShotLines,
          onUpdateAnalysis: store.updateShotAnalysis,
          onUpdateExtra: store.updateExtraField,
        };

  /** 真实数据：把选中的视频交给本机 ffmpeg 自动切镜 + 每镜取帧。 */
  const analyzeCurrent = async () => {
    if (!store.videoPath) {
      setNotice("先「选择本地视频」，再分析");
      return;
    }
    setAnalyzing(true);
    setNotice("正在自动切镜并取帧（本机 ffmpeg；长片会慢一些）…");
    try {
      const data = await analyzeVideo(store.videoPath);
      store.replaceData(data);
      const frames = data.shots.reduce((sum, shot) => sum + shot.thumbs.length, 0);
      setNotice(
        `已从视频生成真实数据：${data.shots.length} 镜、${frames} 张帧图（${data.meta.totalDuration.toFixed(1)}s）。景别/运镜/分析六项留空，等看图复核。`,
      );
    } catch (cause) {
      setNotice(String(cause));
    } finally {
      setAnalyzing(false);
    }
  };

  const pickVideo = async () => {
    const picked = await openDialog({
      multiple: false,
      filters: [{ name: "视频", extensions: ["mp4", "mov", "m4v", "webm", "mkv"] }],
    });
    if (typeof picked === "string" && picked) {
      store.setVideoPath(picked);
      store.videoRef.current?.load();
    }
  };

  const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

  /** FR-D3：加载外挂 SRT，更新台词字段与字幕来源。 */
  const importSrt = async () => {
    const grant = await requestOpenGrant(["srt", "txt"]);
    if (grant === null) return;
    try {
      const cues = parseSrt(await readDocument("", grant));
      if (cues.length === 0) {
        setNotice("这个文件里没解析出字幕：SRT 需要「序号 / 时间码 --> 时间码 / 文本」的块结构");
        return;
      }
      store.replaceData(applySrt(store.data, cues, "imported.srt"));
      setNotice(`已加载 ${cues.length} 条字幕：台词字段与字幕来源已更新（按字幕中点落在哪一镜归属）`);
    } catch (cause) {
      setNotice(String(cause));
    }
  };

  /** FR-D4：导入分析 JSON，整体替换数据并重算视图与统计。 */
  const importJson = async () => {
    const grant = await requestOpenGrant(["json"]);
    if (grant === null) return;
    try {
      const next = parseLapianJson(await readDocument("", grant));
      store.replaceData(next);
      setNotice(`已导入拉片数据：${next.shots.length} 镜 / ${next.scenes.length} 场，统计与四个视图已重算`);
    } catch (cause) {
      setNotice(String(cause));
    }
  };

  // 回归缝（仅 scripts/regression.mjs 用）：URL 带 `lapian-e2e=1` 时把真实 action 挂到
  // window.__lapianE2E，让回归脚本能驱动「真实帧图 + 落位台词同卡」的断言，以及
  // 「字段编辑 → 来源 reviewed → 防抖/立即保存 → 重新读盘不丢」的往返断言 ——
  // 浏览器预览没有系统对话框，没法点「导入 SRT」。缝只转发 useLapian 的真实
  // action（replaceData / gotoShot / 四个字段编辑 / saveNow）与真实导入逻辑
  // （parseSrt + applySrt），不引入第二套实现；URL 不带这个参数时缝不存在。
  useEffect(() => {
    const host = window as unknown as Record<string, unknown>;
    if (!new URLSearchParams(window.location.search).has("lapian-e2e")) {
      delete host.__lapianE2E;
      return;
    }
    host.__lapianE2E = {
      replaceData: store.replaceData,
      importSrtText: (srt: string, fileName: string) => {
        const cues = parseSrt(srt);
        if (cues.length === 0) throw new Error("没解析出字幕");
        store.replaceData(applySrt(store.data, cues, fileName));
        return cues.length;
      },
      gotoShot: store.gotoShot,
      data: () => store.data,
      // 字段编辑（P3）：与卡片 UI 走同一个 hook action，回归断言不另写一套规则。
      updateShotField: store.updateShotField,
      updateShotLines: store.updateShotLines,
      updateShotAnalysis: store.updateShotAnalysis,
      updateExtraField: store.updateExtraField,
      saveNow: store.saveNow,
      status: () => store.status,
      // 时间线缩放（P3）：缝只转发真实 setZoom / 读回当前 zoom，
      // 回归脚本用它在滚轮缩放后断言 clamp 4..240（浏览器预览没有别的观察入口）。
      setZoom: store.setZoom,
      zoom: () => store.zoom,
    };
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-lapian-page>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline bg-surface px-4 py-2.5">
        <h1 className="text-[15px] font-medium text-fg">拉片 · {store.data.meta.title}</h1>
        <span className="text-[11px] text-fg-muted" data-lapian-summary>
          {store.stats.header}
        </span>
        <div className="ml-auto flex items-center gap-1 text-[11px]">
          {LAPIAN_VIEWS.map((view) => (
            <button
              key={view}
              type="button"
              onClick={() => store.setView(view)}
              className={`rounded-full px-2.5 py-1 ${
                store.view === view
                  ? "bg-fg text-surface"
                  : "border border-hairline text-fg-muted hover:text-fg"
              }`}
            >
              {view}
            </button>
          ))}
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2 border-b border-hairline bg-canvas px-4 py-1.5 text-[10px] text-fg-muted">
        <FileVideo size={12} />
        <span data-lapian-provenance>
          {store.status === "demo"
            ? `演示数据：${store.data.meta.note ?? ""}`
            : (store.data.meta.note ?? "")}
        </span>
        <span
          data-lapian-save-status
          className={`rounded-[4px] px-1.5 py-0.5 ${
            store.saveError
              ? "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300"
              : store.dirty
                ? "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                : "text-fg-muted"
          }`}
        >
          {saveStatusText}
        </span>
        {store.saveError && (
          <button
            type="button"
            onClick={() => void store.saveNow()}
            className="flex items-center gap-1 rounded-[6px] border border-red-300 bg-surface px-2 py-1 text-[10px] text-red-700 hover:border-red-500 dark:border-red-700 dark:text-red-300"
          >
            重试保存
          </button>
        )}
        {store.status === "project" && !store.saving && (
          <button
            type="button"
            onClick={() => void store.saveNow()}
            className="flex items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 py-1 text-[10px] hover:border-brand hover:text-brand"
          >
            <Save size={10} /> 立即保存
          </button>
        )}
        {store.backupAvailable && (
          <button
            type="button"
            onClick={() => void store.restoreBackup()}
            className="flex items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 py-1 text-[10px] hover:border-brand hover:text-brand"
          >
            <RotateCcw size={10} /> 恢复备份
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            if (store.currentShot) store.toggleShotReviewed(store.currentShot.id);
          }}
          disabled={store.status === "loading" || !store.currentShot}
          className="flex items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 py-1 text-[10px] hover:border-brand hover:text-brand disabled:opacity-50"
        >
          <Check size={10} /> {store.currentShot?.reviewed ? "取消复核标记" : "标记当前镜已复核"}
        </button>
        <button
          type="button"
          onClick={() => void pickVideo()}
          className="ml-auto flex items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 py-1 text-[10px] hover:border-brand hover:text-brand"
        >
          <Upload size={10} /> {store.videoPath ? "换一条视频" : "选择本地视频"}
        </button>
        <button
          type="button"
          onClick={() => void analyzeCurrent()}
          disabled={analyzing}
          className="flex items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 py-1 text-[10px] hover:border-brand hover:text-brand disabled:opacity-50"
        >
          {analyzing ? "分析中…" : "分析这条视频（自动切镜 + 取帧）"}
        </button>
        <button
          type="button"
          onClick={() => void importSrt()}
          className="flex items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 py-1 text-[10px] hover:border-brand hover:text-brand"
        >
          导入 SRT
        </button>
        <button
          type="button"
          onClick={() => void importJson()}
          className="flex items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 py-1 text-[10px] hover:border-brand hover:text-brand"
        >
          导入 JSON
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
        {store.storageNote && (
          <div
            data-lapian-storage-note
            className="flex items-start gap-2 rounded-[6px] border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <span className="leading-relaxed">{store.storageNote}</span>
            {store.backupAvailable && (
              <button
                type="button"
                onClick={() => void store.restoreBackup()}
                className="shrink-0 rounded-[4px] border border-amber-400 px-1.5 py-0.5 hover:bg-amber-100 dark:border-amber-600 dark:hover:bg-amber-900/40"
              >
                恢复备份
              </button>
            )}
            <button className="ml-auto shrink-0" onClick={store.dismissStorageNote} aria-label="关闭存储提示">
              <X size={11} />
            </button>
          </div>
        )}
        {notice && (
          <div className="flex items-start gap-2 rounded-[6px] border border-hairline bg-surface px-3 py-1.5 text-[11px] text-fg-muted">
            <span className="leading-relaxed">{notice}</span>
            <button className="ml-auto shrink-0" onClick={() => setNotice(null)} aria-label="关闭提示">
              <X size={11} />
            </button>
          </div>
        )}

        {store.view === "时间轴" && (
          <>
            <div className="grid gap-3 xl:grid-cols-[minmax(300px,360px)_1fr]">
              <LapianPlayer
                videoPath={store.videoPath}
                videoRef={store.videoRef}
                playing={store.playing}
                currentTime={store.currentTime}
                totalDuration={store.data.meta.totalDuration}
                onTogglePlay={store.togglePlay}
                onStep={store.stepShot}
                onTimeUpdate={store.onTimeUpdate}
                onPickVideo={() => void pickVideo()}
              />
              <LapianShotCard data={store.data} shot={store.currentShot} {...editProps} />
            </div>
            <LapianTimeline
              data={store.data}
              currentShotId={store.currentShotId}
              currentTime={store.currentTime}
              zoom={store.zoom}
              onZoom={store.setZoom}
              onSeek={store.seekTo}
              onPickShot={store.gotoShot}
            />
          </>
        )}

        {store.view === "拉片表" && (
          <LapianTableView
            data={store.data}
            currentShotId={store.currentShotId}
            sceneFilter={store.sceneFilter}
            onSceneFilter={store.setSceneFilter}
            fieldMode={store.fieldMode}
            onFieldMode={store.setFieldMode}
            search={store.search}
            onSearch={store.setSearch}
            onPickShot={store.gotoShot}
            onNotice={setNotice}
            {...editProps}
          />
        )}

        {store.view === "场次与全片分析" && (
          <LapianAnalysisView data={store.data} onPickShot={store.gotoShot} />
        )}

        {store.view === "节奏与角色" && (
          <LapianRhythmView data={store.data} onPickShot={store.gotoShot} />
        )}
      </div>
    </div>
  );
}
