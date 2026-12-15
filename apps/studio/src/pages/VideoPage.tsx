/**
 * 视频工作台（本地合成版）。
 *
 * 不调用 AI 视频模型、不联网：把选中的图片按「时长 + 推拉 + 淡入淡出 + 配乐」
 * 交给本机 ffmpeg 渲染成 mp4，0 元。AI 文生视频仍未接入（按条计费，不接）。
 *
 * 图片可以来自三处：本地多选、历史记录、资产库 —— 都只传路径，不复制文件。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Clapperboard,
  FileImage,
  ImagePlus,
  Loader2,
  Play,
  Sparkles,
  X,
} from "lucide-react";

import { VideoBridgePanel } from "../components/video/video-bridge-panel.component";
import { VideoCardFields } from "../components/video/video-card-fields.component";
import { VideoClipList } from "../components/video/video-clip-list.component";
import { estimatedTotalSeconds } from "../components/video/video-duration";
import { VideoImagePicker } from "../components/video/video-image-picker.component";
import { VideoPreviewPanel } from "../components/video/video-preview-panel.component";
import { VideoRecentList } from "../components/video/video-recent-list.component";
import { VideoSettingsPanel } from "../components/video/video-settings-panel.component";
import { renderTitleCard } from "../components/video/video-title-card";
import { fileNameOf, inTauri, openPath, saveAs } from "../lib/api";
import {
  deleteVideo,
  listVideos,
  pickImages,
  pickVideoSavePath,
  cancelRender,
  renderProgress,
  renderVideo,
  resolutionFor,
  revealVideo,
  type VideoEntry,
  type VideoPlan,
  type VideoResult,
} from "../lib/api-video";
import { useVideoDraft } from "../lib/video-draft";
import type { AssetRef } from "../lib/asset-ref";

const DEFAULT_CLIP_SECONDS = 3;

export function VideoPage({
  initialRefs,
  onConsumeRefs,
}: {
  /** 画布「加入视频」带过来的选中节点引用（App 级 pending）；加入后 onConsumeRefs 清空 */
  initialRefs?: AssetRef[] | null;
  onConsumeRefs?: () => void;
} = {}) {
  // 草稿项目级持久化（lib/video-draft.ts）：镜头/配置/片头片尾/模式/最近成片路径切页不丢。
  // 值与 setter 与原页面内 useState 同名，handlers/JSX 几乎不动。
  const {
    clips, setClips,
    ratio, setRatio,
    quality, setQuality,
    transition, setTransition,
    transitionDuration, setTransitionDuration,
    fit, setFit,
    music, setMusic,
    musicVolume, setMusicVolume,
    titleEnabled, setTitleEnabled,
    titleText, setTitleText,
    titleSubtitle, setTitleSubtitle,
    titleDuration, setTitleDuration,
    titleTemplate, setTitleTemplate,
    titleAccent, setTitleAccent,
    endEnabled, setEndEnabled,
    endText, setEndText,
    endSubtitle, setEndSubtitle,
    endDuration, setEndDuration,
    endTemplate, setEndTemplate,
    endAccent, setEndAccent,
    mode, setMode,
    lastRenderPath, setLastRenderPath,
    status, storageNote, dismissStorageNote,
    dirty, saving, saveError, lastSavedAt, backupAvailable,
    saveNow, restoreBackup,
  } = useVideoDraft();
  const [recent, setRecent] = useState<VideoEntry[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VideoResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [bridgePath, setBridgePath] = useState<string | null>(null);

  /** 草稿保存状态 chip 文案：读取中/脏/保存中/已保存/失败，如实反映持久化状态。 */
  const draftStatusText =
    status === "loading"
      ? "读取草稿…"
      : saveError
        ? `保存失败：${saveError}`
        : saving
          ? "保存中…"
          : dirty
            ? "有未保存修改…"
            : lastSavedAt
              ? `已自动保存 ${new Date(lastSavedAt).toLocaleTimeString()}`
              : "草稿已就绪";

  const resolution = useMemo(() => resolutionFor(ratio, quality), [ratio, quality]);
  /** 片头/片尾卡也按普通镜头参与时长数学，估算才和后端 render 的口径一致 */
  const plannedClips = useMemo(
    () => [
      ...(titleEnabled ? [{ duration: titleDuration }] : []),
      ...clips,
      ...(endEnabled ? [{ duration: endDuration }] : []),
    ],
    [clips, titleEnabled, titleDuration, endEnabled, endDuration],
  );
  /** 与后端 `video_tools::output_duration` 同一公式：xfade 重叠会缩短总时长 */
  const total = useMemo(
    () => estimatedTotalSeconds(plannedClips, transition, transitionDuration),
    [plannedClips, transition, transitionDuration],
  );
  /** 右侧预览的成片：本地合成看 result，AI 生成看桥回传的本地路径；
   *  切页回来没有新鲜结果时，回落到草稿记录的最近成片——且它仍在 listVideos 最近列表里才显示，
   *  不画已被删除的片（草稿↔最近列表关联，「素材—草稿—成片」回到同一项目）。 */
  const restoredRenderPath =
    lastRenderPath && recent.some((entry) => entry.path === lastRenderPath) ? lastRenderPath : null;
  const activePath =
    mode === "bridge" ? (bridgePath ?? restoredRenderPath) : (result?.path ?? restoredRenderPath);

  const refreshRecent = async (ensurePath?: string) => {
    try {
      let entries = await listVideos();
      // 渲染刚结束就查目录时，个别机器上会晚一拍才看到新文件；等 400ms 再查一次
      if (ensurePath && !entries.some((entry) => entry.path === ensurePath)) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        entries = await listVideos();
      }
      setRecent(entries);
    } catch {
      setRecent([]);
    }
  };
  useEffect(() => {
    const ctrl = new AbortController();
    listVideos()
      .then((entries) => {
        if (!ctrl.signal.aborted) setRecent(entries);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setRecent([]);
      });
    return () => ctrl.abort();
  }, []);

  /** 以路径引用加入镜头（不复制文件）：资产库/画布/本地多选都走这里，兼容 t3 草稿持久化。 */
  const addRefs = useCallback(
    (refs: AssetRef[]) => {
      if (refs.length === 0) return;
      setClips((current) => [
        ...current,
        ...refs.map((ref) => ({
          path: ref.path,
          duration: DEFAULT_CLIP_SECONDS,
          motion: "in" as const,
          caption: "",
        })),
      ]);
    },
    [setClips],
  );

  /** 本地多选图片：路径 → AssetRef（upload）→ 加入镜头。 */
  const addPaths = (paths: string[]) => {
    addRefs(paths.map((path) => ({ path, name: fileNameOf(path), source: "upload" as const })));
  };

  // 画布「加入视频」带过来的选中节点：等草稿加载就绪（status==="ready"）再追加，
  // 避免覆盖 t3 恢复的草稿；函数式 setClips 把新素材追加到已恢复的 clips 上。
  useEffect(() => {
    if (status !== "ready") return;
    if (!initialRefs || initialRefs.length === 0) return;
    addRefs(initialRefs);
    onConsumeRefs?.();
  }, [status, initialRefs, onConsumeRefs, addRefs]);

  const importLocal = async () => {
    const paths = await pickImages();
    addPaths(paths);
  };

  /** 当前渲染的 id（取消/读进度都要它）；null = 没在渲染。 */
  const [renderId, setRenderId] = useState<string | null>(null);
  /** 真实进度百分比；拿不到就保持 null，界面显示"进行中"而不是编一个数。 */
  const [renderPercent, setRenderPercent] = useState<number | null>(null);

  const cancelCurrentRender = async () => {
    if (!renderId) return;
    const ok = await cancelRender(renderId);
    setNotice(ok ? "已请求取消：ffmpeg 会在下一个检查点退出并清理半成品" : "这次渲染已经结束，无需取消");
  };

  const startRender = async () => {
    if (clips.length === 0 || busy) return;
    if (!inTauri) {
      setNotice("合成视频需要桌面版（浏览器预览没有 ffmpeg 与本地文件写权限）");
      return;
    }
    if (titleEnabled && !titleText.trim()) {
      setNotice("片头卡开了，但标题还是空的");
      return;
    }
    if (endEnabled && !endText.trim()) {
      setNotice("片尾卡开了，但标题还是空的");
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      let renderClips = clips;
      if (titleEnabled) {
        const card = await renderTitleCard({
          width: resolution.width,
          height: resolution.height,
          title: titleText,
          subtitle: titleSubtitle,
          template: titleTemplate,
          accent: titleAccent,
          fileName: "title-card.png",
        });
        renderClips = [{ path: card, duration: titleDuration, motion: "none" as const }, ...clips];
      }
      if (endEnabled) {
        const card = await renderTitleCard({
          width: resolution.width,
          height: resolution.height,
          title: endText,
          subtitle: endSubtitle,
          template: endTemplate,
          accent: endAccent,
          fileName: "end-card.png",
        });
        renderClips = [...renderClips, { path: card, duration: endDuration, motion: "none" as const }];
      }
      // 显式标注 VideoPlan：transitionDuration 是契约字段（lib/api-video.ts），
      // 字段丢了会被类型检查拦住；serde 端 `transition_duration` 已就位
      const plan: VideoPlan = {
        clips: renderClips,
        width: resolution.width,
        height: resolution.height,
        fps: 30,
        transition,
        transitionDuration,
        music,
        musicVolume: music ? musicVolume : null,
        fit,
      };
      const id = `r-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setRenderId(id);
      setRenderPercent(null);
      // 每 600ms 读一次真实进度；读不到就不显示数字（不编百分比）。
      const timer = window.setInterval(() => {
        void renderProgress(id)
          .then((pair) => {
            if (!pair || pair[1] <= 0) return;
            setRenderPercent(Math.min(99, Math.round((pair[0] / pair[1]) * 100)));
          })
          .catch(() => {
            /* 进度读不到不影响渲染本身 */
          });
      }, 600);
      let rendered: Awaited<ReturnType<typeof renderVideo>>;
      try {
        rendered = await renderVideo(plan, id);
      } finally {
        window.clearInterval(timer);
        setRenderId(null);
        setRenderPercent(null);
      }
      setResult(rendered);
      setLastRenderPath(rendered.path);
      setNotice(`已合成：${rendered.width}×${rendered.height} · ${rendered.duration.toFixed(1)} 秒（本地 ffmpeg，0 元）`);
      void refreshRecent(rendered.path);
    } catch (cause) {
      setNotice(String(cause));
    } finally {
      setBusy(false);
    }
  };

  const saveResult = async () => {
    if (!activePath) return;
    const target = await pickVideoSavePath(`云章合成-${Date.now()}.mp4`);
    if (!target) return;
    try {
      await saveAs(activePath, target);
      setNotice("已另存为视频");
    } catch (cause) {
      setNotice(String(cause));
    }
  };

  /** AI 生成完成：右侧预览切到成片，并刷新「最近合成」（那张列表两种模式下都看得到）。 */
  const handleBridgeResult = (path: string) => {
    setBridgePath(path);
    setLastRenderPath(path);
    void refreshRecent(path);
  };

  /** 在文件管理器里定位成片。 */
  const revealResult = async (path: string) => {    try {
      await revealVideo(path);
    } catch (cause) {
      setNotice(String(cause));
    }
  };

  /** 删除单个成片（素材与历史不动）。 */
  const removeResult = async (entry: VideoEntry) => {
    if (!window.confirm(`删除成片 ${entry.name}？只删这个文件，素材和历史不受影响。`)) return;
    try {
      await deleteVideo(entry.path);
      if (result?.path === entry.path) setResult(null);
      if (bridgePath === entry.path) setBridgePath(null);
      if (lastRenderPath === entry.path) setLastRenderPath(null);
      setNotice(`已删除 ${entry.name}`);
      void refreshRecent();
    } catch (cause) {
      setNotice(String(cause));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row" data-video-page>
      {/* 左：镜头与参数 */}
      <div className="flex min-h-0 w-full flex-col border-hairline lg:w-[460px] lg:shrink-0 lg:border-r">
        <header className="flex flex-wrap items-center gap-2 border-b border-hairline bg-surface px-4 py-2.5">
          <Clapperboard size={15} className="text-brand" strokeWidth={1.5} />
          <h1 className="text-[14px] font-medium text-fg">视频工作台</h1>
          <span
            data-video-draft-status
            className={`rounded-[4px] px-1.5 py-0.5 text-[10px] ${
              saveError
                ? "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300"
                : dirty
                  ? "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                  : "text-fg-muted"
            }`}
          >
            {draftStatusText}
          </span>
          {saveError && (
            <button
              type="button"
              onClick={() => void saveNow()}
              className="rounded-[6px] border border-red-300 px-2 py-0.5 text-[10px] text-red-700 hover:border-red-500 dark:border-red-700 dark:text-red-300"
            >
              重试保存
            </button>
          )}
          {backupAvailable && (
            <button
              type="button"
              onClick={() => void restoreBackup()}
              className="rounded-[6px] border border-hairline px-2 py-0.5 text-[10px] text-fg-muted hover:text-fg"
            >
              恢复备份
            </button>
          )}
          <div className="ml-auto flex items-center gap-1 text-[10px]">
            {(
              [
                ["local", "本地合成"],
                ["bridge", "AI 生成"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setMode(value)}
                className={`rounded-full px-2 py-0.5 ${
                  mode === value
                    ? "bg-brand-soft text-brand"
                    : "border border-hairline text-fg-muted hover:text-fg"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-3 overflow-auto px-4 py-3">
          {storageNote && (
            <div
              data-video-draft-note
              className="flex items-start gap-2 rounded-[6px] border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <span className="leading-relaxed">{storageNote}</span>
              {backupAvailable && (
                <button
                  type="button"
                  onClick={() => void restoreBackup()}
                  className="shrink-0 rounded-[4px] border border-amber-400 px-1.5 py-0.5 hover:bg-amber-100 dark:border-amber-600 dark:hover:bg-amber-900/40"
                >
                  恢复备份
                </button>
              )}
              <button className="ml-auto shrink-0" onClick={dismissStorageNote} aria-label="关闭存储提示">
                <X size={11} />
              </button>
            </div>
          )}
          {mode === "bridge" ? (
            <VideoBridgePanel onResult={handleBridgeResult} />
          ) : (
            <>
          <div className="flex items-start gap-2 rounded-[6px] border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[10px] leading-relaxed text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/45 dark:text-emerald-300">
            <Sparkles size={12} className="mt-0.5 shrink-0" />
            <span>
              本地合成：用本机 ffmpeg 把图片合成视频，转场、字幕、配乐都在本地完成，0 元不联网。
              AI 生成：走「本地媒体桥」，提示词交给你自己那台机器上的 worker，需要桥在跑 + Tailscale 已连；
              这一版桥只收提示词，不做图生视频，也不按条计费。
            </span>
          </div>

          {notice && (
            <div className="flex items-start gap-2 rounded-[6px] border border-hairline bg-surface px-2.5 py-1.5 text-[11px] text-fg-muted">
              <span className="leading-relaxed">{notice}</span>
              <button className="ml-auto shrink-0" onClick={() => setNotice(null)} aria-label="关闭提示">
                <X size={11} />
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void importLocal()}
              className="flex items-center gap-1.5 rounded-[6px] border border-hairline bg-canvas px-2.5 py-1.5 text-[11px] text-fg-muted hover:text-fg"
            >
              <ImagePlus size={13} /> 本地图片
            </button>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="flex items-center gap-1.5 rounded-[6px] border border-hairline bg-canvas px-2.5 py-1.5 text-[11px] text-fg-muted hover:text-fg"
            >
              <FileImage size={13} /> 历史 / 资产
            </button>
            <span className="ml-auto text-[10px] text-fg-muted">
              {clips.length} 张 · 约 {total.toFixed(1)} 秒
            </span>
          </div>

          <VideoClipList clips={clips} onChange={setClips} />
          <p className="text-[10px] leading-relaxed text-fg-muted">
            每张镜头可写字幕，合成时用 ffmpeg 烧进画面；片头 / 片尾卡不带字幕。
          </p>

          {/* 片头/片尾卡（前端 Canvas 画图，后端当普通图片合成） */}
          <VideoCardFields
            label="片头卡"
            enabled={titleEnabled}
            onEnabled={setTitleEnabled}
            title={titleText}
            onTitle={setTitleText}
            subtitle={titleSubtitle}
            onSubtitle={setTitleSubtitle}
            duration={titleDuration}
            onDuration={setTitleDuration}
            template={titleTemplate}
            onTemplate={setTitleTemplate}
            accent={titleAccent}
            onAccent={setTitleAccent}
          />
          <VideoCardFields
            label="片尾卡"
            enabled={endEnabled}
            onEnabled={setEndEnabled}
            title={endText}
            onTitle={setEndText}
            subtitle={endSubtitle}
            onSubtitle={setEndSubtitle}
            duration={endDuration}
            onDuration={setEndDuration}
            template={endTemplate}
            onTemplate={setEndTemplate}
            accent={endAccent}
            onAccent={setEndAccent}
          />

          <VideoSettingsPanel
            ratio={ratio}
            onRatio={setRatio}
            quality={quality}
            onQuality={setQuality}
            fit={fit}
            onFit={setFit}
            transition={transition}
            onTransition={setTransition}
            transitionDuration={transitionDuration}
            onTransitionDuration={setTransitionDuration}
            music={music}
            onMusic={setMusic}
            musicVolume={musicVolume}
            onMusicVolume={setMusicVolume}
          />

            </>
          )}

          {/* 最近合成放在两种模式之外：AI 生成出的片也在这张列表里 */}
          <VideoRecentList
            entries={recent}
            onOpen={(path) => void openPath(path)}
            onReveal={(path) => void revealResult(path)}
            onDelete={(entry) => void removeResult(entry)}
            onRefresh={() => void refreshRecent()}
          />
        </div>

        <div className="shrink-0 border-t border-hairline bg-surface px-4 py-2.5">
          {mode === "local" ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={clips.length === 0 || busy}
                onClick={() => void startRender()}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-[6px] bg-brand px-3 py-2 text-[12px] text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
                {busy
                  ? renderPercent === null
                    ? "本地合成中…"
                    : `本地合成中… ${renderPercent}%`
                  : `合成视频（${clips.length} 张）`}
              </button>
              {busy && renderId && (
                <button
                  type="button"
                  onClick={() => void cancelCurrentRender()}
                  data-video-cancel-render
                  className="shrink-0 rounded-[6px] border border-rose-400/50 px-2.5 py-2 text-[12px] text-rose-500"
                  title="请求取消：ffmpeg 会在下一个检查点退出，并删除半成品"
                >
                  取消
                </button>
              )}
            </div>
          ) : (
            <p className="text-[10px] leading-relaxed text-fg-muted">
              AI 生成在上面提交；成品会自动进「最近合成」，可播放、定位、删除。
            </p>
          )}
        </div>
      </div>

      {/* 右：成片预览 */}
      <VideoPreviewPanel
        mode={mode}
        activePath={activePath}
        summary={
          mode === "bridge"
            ? "AI 生成（本地媒体桥）"
            : `${ratio} · ${quality} · ${clips.length} 张 · ${total.toFixed(1)}s`
        }
        onSave={() => void saveResult()}
        onOpen={(path) => void openPath(path)}
      />

      <VideoImagePicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onAdd={addRefs}
      />
    </div>
  );
}
