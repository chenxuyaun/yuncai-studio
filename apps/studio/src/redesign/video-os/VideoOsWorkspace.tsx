/**
 * 云章「AI Video OS v2.2」真后端驱动视频生产操作系统总入口（替换旧版 `LiveAutoCutPage`）。
 *
 * 完整承载 12 大功能视图（含暖纸浅色工作台、WorldState 状态引擎、AI 导演、剧本/分镜、
 * 资产/镜头生成、8 轨时间线、TTS+BGM 声音中心、FFmpeg 本地渲染与审片交付、五步新建向导）；
 * 严格剔除原原型中的 `#team` 与 `#settings` 假页面，底部设置图标直接桥接云章系统设置。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  BookOpen,
  Bot,
  CheckCircle2,
  Clapperboard,
  Film,
  FolderKanban,
  GitBranch,
  LayoutDashboard,
  LoaderCircle,
  Mic,
  Plus,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import { useCloseProtection } from "../../saios/close-protection";
import type { BrowserHandoffPayload } from "../browser/browser-types";
import {
  allowNleMediaFiles,
  extractNleAudioPeaks,
  importNleMediaFile,
  listNleProjects,
  loadNleProjectById,
  saveNleProject,
  scanNleSmartCutShots,
} from "../nle/nle-api";
import {
  composeSmartMashupFromShots,
  detectBeatTimestampsFromPeaks,
} from "../nle/nle-beat-sync";
import {
  applyNleSnapshot,
  appendAssetToState,
  computeTotalProjectDuration,
  computeV1TimelineLayout,
  createEmptyNleProject,
  createNamedNleSnapshot,
  duplicateSelectionInProject,
  ensureVideoOsMeta,
  invalidateApprovalIfContentChanged,
  pushNleHistory,
  reorderVideoClips,
  restoreNamedNleSnapshot,
  rippleDeleteV1Clip,
  splitV1ClipAtTimelineTime,
  takeNleSnapshot,
  withVideoOsVersion,
} from "../nle/nle-engine";
import type {
  NleEditableSnapshot,
  NleHistoryStack,
  NleProjectState,
} from "../nle/nle-types";
import { TACTILE_SPRING, TOP_DRAWER_TRANSITION } from "../utils/tactile-motion";
import { VideoOsAssetsGenerateView } from "./VideoOsAssetsGenerateView";
import { VideoOsDashboardView } from "./VideoOsDashboardView";
import { VideoOsDirectorView } from "./VideoOsDirectorView";
import { VideoOsNewProjectWizard } from "./VideoOsNewProjectWizard";
import { VideoOsRenderReviewView } from "./VideoOsRenderReviewView";
import { VideoOsScriptStoryboardView } from "./VideoOsScriptStoryboardView";
import { VideoOsTimelineAudioView } from "./VideoOsTimelineAudioView";
import { VideoOsWorldEngineView } from "./VideoOsWorldEngineView";
import {
  VIDEO_OS_NAV_ITEMS,
  type VideoOsRoute,
  type VideoOsViewContext,
} from "./video-os-types";

interface Props {
  active?: boolean;
  incomingProjectId?: { id: string; nonce: string } | null;
  incomingVideoPath?: { path: string; title?: string; nonce: string } | null;
  incomingMediaBatch?: {
    items: Array<{ path: string; name: string }>;
    autoMashup: boolean;
    nonce: string;
  } | null;
  incomingNleProject?: { project: NleProjectState; nonce: string } | null;
  onProjectsChanged?: () => void;
  onOpenSettings?: () => void;
  onSendToBrowser?: (handoff: Omit<BrowserHandoffPayload, "nonce">) => void;
}

const ROUTE_ICONS = {
  dashboard: LayoutDashboard,
  director: Bot,
  script: BookOpen,
  storyboard: Clapperboard,
  assets: FolderKanban,
  generate: Wand2,
  timeline: Film,
  world: GitBranch,
  audio: Mic,
  render: Sparkles,
  review: ShieldCheck,
} as const;

export function VideoOsWorkspace({
  active = true,
  incomingProjectId,
  incomingVideoPath,
  incomingMediaBatch,
  incomingNleProject,
  onProjectsChanged,
  onOpenSettings,
  onSendToBrowser,
}: Props) {
  const [route, setRoute] = useState<VideoOsRoute>("dashboard");
  const [projects, setProjects] = useState<NleProjectState[]>([]);
  const [state, setState] = useState<NleProjectState>(() =>
    createEmptyNleProject("云章 AI 视频工程"),
  );
  const [history, setHistory] = useState<NleHistoryStack>({ past: [], future: [] });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const [shotIndex, setShotIndex] = useState(0);
  const [sceneIndex, setSceneIndex] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);

  const [globalQuery, setGlobalQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const lastIncomingProjectRef = useRef<string>("");
  const lastIncomingVideoRef = useRef<string>("");
  const lastIncomingBatchRef = useRef<string>("");
  const lastIncomingNleRef = useRef<string>("");
  const stateRef = useRef<NleProjectState>(state);
  const editEpochRef = useRef<number>(0);
  const projectSessionRef = useRef<number>(1);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const lastTickRef = useRef<number>(0);
  const rafRef = useRef<number>(0);

  // 初始化加载已存工程列表
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await listNleProjects();
        if (cancelled) return;
        setProjects(list);
        if (list[0] && editEpochRef.current === 0) {
          projectSessionRef.current += 1;
          setState(list[0]);
          const paths = [
            ...list[0].assets.flatMap((a) => [a.sourcePath, ...a.thumbs]),
            ...list[0].videoTrack.flatMap((v) => [
              v.sourcePath,
              ...(v.companionClip?.sourcePath ? [v.companionClip.sourcePath] : []),
              ...(v.thirdClip?.sourcePath ? [v.thirdClip.sourcePath] : []),
              ...v.thumbs,
            ]),
            ...list[0].voiceoverTrack.map((v) => v.sourcePath),
            ...list[0].bgmTrack.map((b) => b.sourcePath),
            ...(list[0].lastRender?.outputPath ? [list[0].lastRender.outputPath] : []),
          ];
          await allowNleMediaFiles(paths);
        }
      } catch {
        // 离线或无本地数据库时沿用空白工程
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 播放计时循环
  useEffect(() => {
    if (!playing || !active) return;
    const total = Math.max(0.1, computeTotalProjectDuration(state));
    lastTickRef.current = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.1, (now - lastTickRef.current) / 1000);
      lastTickRef.current = now;
      setCurrentTime((prev) => {
        const next = prev + dt;
        if (next >= total) {
          setPlaying(false);
          return 0;
        }
        return next;
      });
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafRef.current);
  }, [active, playing, state]);

  const commitState = useCallback(
    (updater: (prev: NleProjectState) => NleProjectState, versionNote?: string) => {
      editEpochRef.current += 1;
      setState((prev) => {
        const nextRaw = updater(prev);
        const next = versionNote
          ? withVideoOsVersion(nextRaw, versionNote)
          : invalidateApprovalIfContentChanged(nextRaw);
        setHistory((h) => pushNleHistory(h, prev));
        return next;
      });
      setDirty(true);
    },
    [],
  );

  const handleSaveProject = useCallback(async (): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    setErrorMsg("");
    const stateToSave = stateRef.current;
    const epochAtStart = editEpochRef.current;
    const sessionAtStart = projectSessionRef.current;
    try {
      const { savedId, savedRevision, savedState, projects: list } = await saveNleProject(stateToSave);
      setProjects(list);
      onProjectsChanged?.();

      if (projectSessionRef.current !== sessionAtStart) {
        // 异步保存返回期间用户已切换工程：只更新列表，绝不覆盖当前活跃工程
        setNotice(`早先工程「${savedState.title}」已保存，当前工作区保持不变`);
        return true;
      }

      if (editEpochRef.current !== epochAtStart) {
        // 保存期间用户继续做了编辑：仅回写权威 ID 与修订号，绝不覆写新编辑也不清 dirty
        setState((cur) => ({
          ...cur,
          projectId: cur.projectId || savedId,
          savedRevision: Math.max(cur.savedRevision ?? 0, savedRevision),
        }));
        setNotice(`已保存早先修订 (#${savedRevision})，并保留保存期间的新编辑（请再点保存）`);
        return true;
      }

      setState(savedState);
      setDirty(false);
      setNotice(`已保存工程「${savedState.title}」(修订 #${savedRevision})`);
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
  }, [onProjectsChanged, saving]);

  // 桌面端关窗未保存提醒保护 + 安全防抖自动保存（受 editEpochRef 与 projectSessionRef 保护不回写过期状态）
  useEffect(() => {
    const store = useCloseProtection.getState();
    store.setDirty(dirty);
    const unregister = store.registerSaveHandler(handleSaveProject);
    return () => {
      store.setDirty(false);
      unregister();
    };
  }, [dirty, handleSaveProject]);

  useEffect(() => {
    if (!dirty || saving) return;
    if (!state.projectId && state.videoTrack.length === 0 && state.voiceoverTrack.length === 0) return;
    const timer = window.setTimeout(() => {
      void handleSaveProject();
    }, 800);
    return () => window.clearTimeout(timer);
  }, [dirty, saving, state.projectId, state.videoTrack.length, state.voiceoverTrack.length, handleSaveProject]);

  // 外部工程恢复（来自作品资产页）
  useEffect(() => {
    if (!incomingProjectId?.id) return;
    const key = `${incomingProjectId.id}:${incomingProjectId.nonce}`;
    if (lastIncomingProjectRef.current === key) return;
    lastIncomingProjectRef.current = key;
    const controller = new AbortController();
    void (async () => {
      try {
        const loaded = await loadNleProjectById(incomingProjectId.id);
        if (controller.signal.aborted || !loaded) return;
        projectSessionRef.current += 1;
        editEpochRef.current += 1;
        setState(loaded);
        setHistory({ past: [], future: [] });
        setDirty(false);
        setShotIndex(0);
        setCurrentTime(0);
        setRoute("director");
        setNotice(`已恢复工程「${loaded.title}」`);
      } catch (err) {
        if (!controller.signal.aborted) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => controller.abort();
  }, [incomingProjectId]);

  // 外部直接送入单视频/音频文件（含内置浏览器下载一键入轨）
  useEffect(() => {
    if (!incomingVideoPath?.path) return;
    const key = `${incomingVideoPath.path}:${incomingVideoPath.nonce}`;
    if (lastIncomingVideoRef.current === key) return;
    lastIncomingVideoRef.current = key;
    void (async () => {
      try {
        let asset = await importNleMediaFile(incomingVideoPath.path);
        if (asset.mediaType === "audio" && (!asset.waveformPeaks || asset.waveformPeaks.length < 8)) {
          const peaks = await extractNleAudioPeaks(asset.sourcePath, 96).catch(() => []);
          if (peaks.length >= 8) asset = { ...asset, waveformPeaks: peaks };
        }
        commitState((prev) => {
          const exists = prev.assets.some((x) => x.sourcePath === asset.sourcePath);
          const withAsset = exists ? prev : { ...prev, assets: [...prev.assets, asset] };
          return appendAssetToState(withAsset, asset);
        }, `导入外部媒体「${asset.name}」`);
        setRoute(asset.mediaType === "audio" ? "audio" : "assets");
        setNotice(
          asset.mediaType === "audio"
            ? `已导入配乐「${incomingVideoPath.title || asset.name}」到 A2 轨道`
            : `已导入视频「${incomingVideoPath.title || asset.name}」到资产库与 V1`,
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [commitState, incomingVideoPath]);

  // 外部批量媒体送入（来自内置浏览器「视觉媒体拾取台」）
  useEffect(() => {
    if (!incomingMediaBatch?.items?.length) return;
    const key = `${incomingMediaBatch.nonce}:${incomingMediaBatch.items.length}`;
    if (lastIncomingBatchRef.current === key) return;
    lastIncomingBatchRef.current = key;
    void (async () => {
      try {
        setNotice(`正在导入浏览器拾取的 ${incomingMediaBatch.items.length} 份媒体…`);
        const imported: Awaited<ReturnType<typeof importNleMediaFile>>[] = [];
        for (const item of incomingMediaBatch.items) {
          let asset = await importNleMediaFile(item.path);
          if (asset.mediaType === "audio" && (!asset.waveformPeaks || asset.waveformPeaks.length < 8)) {
            const peaks = await extractNleAudioPeaks(asset.sourcePath, 96).catch(() => []);
            if (peaks.length >= 8) asset = { ...asset, waveformPeaks: peaks };
          }
          imported.push(asset);
        }
        if (imported.length === 0) return;

        const audioAssets = imported.filter((a) => a.mediaType === "audio");
        const visualAssets = imported.filter((a) => a.mediaType === "video" || a.mediaType === "image");

        commitState((prev) => {
          let next = prev;
          for (const asset of imported) {
            if (!next.assets.some((x) => x.sourcePath === asset.sourcePath)) {
              next = { ...next, assets: [...next.assets, asset] };
            }
            if (asset.mediaType === "audio" || !incomingMediaBatch.autoMashup) {
              next = appendAssetToState(next, asset);
            }
          }
          return next;
        }, `批量导入浏览器媒体 (${imported.length} 份)`);

        if (incomingMediaBatch.autoMashup && visualAssets.length > 0) {
          const cur = stateRef.current;
          const scan = await scanNleSmartCutShots(
            visualAssets.map((a) => a.sourcePath),
            cur.videoOsMeta?.creationIntent || cur.title || "视频高光混剪",
            true,
          );
          const leadAudio = audioAssets[0] ?? cur.bgmTrack[0] ?? cur.voiceoverTrack[0];
          const peaks = leadAudio?.waveformPeaks ?? [];
          const leadClip =
            leadAudio && "sourceEnd" in leadAudio && "sourceStart" in leadAudio
              ? (leadAudio as { sourceEnd: number; sourceStart: number })
              : null;
          const audioSpan = leadClip
            ? Math.max(4, leadClip.sourceEnd - leadClip.sourceStart)
            : Math.max(6, (leadAudio as { durationSec?: number } | undefined)?.durationSec ?? 16);
          const beats =
            peaks.length >= 8
              ? detectBeatTimestampsFromPeaks(peaks, audioSpan, { minGapSec: 0.55 })
              : [];
          const allowFlash =
            cur.timelinePolicy?.creationMode === "music_mashup" ||
            cur.timelinePolicy?.allowFastCutFlash === true;

          let snappedCount = 0;
          commitState((prev) => {
            const res = composeSmartMashupFromShots(prev, scan.shots, beats, peaks, {
              fastCutFlash: allowFlash,
              editingGrammar: prev.timelinePolicy?.editingGrammar ?? "film_v2",
            });
            snappedCount = res.snappedClips;
            return res.nextState;
          }, `浏览器一键智能混剪 (${scan.shots.length} 自然镜)`);
          setRoute("director");
          setNotice(
            `已导入 ${imported.length} 份媒体并识别 ${scan.shots.length} 个自然镜，编排 ${snappedCount} 镜入 V1`,
          );
        } else {
          setRoute(visualAssets.length > 0 ? "assets" : "audio");
          setNotice(`已将浏览器拾取的 ${imported.length} 份媒体收进当前工程`);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [commitState, incomingMediaBatch]);

  // 图文工坊 / 剧集工坊直接送入多轨工程
  useEffect(() => {
    if (!incomingNleProject?.project) return;
    const key = `${incomingNleProject.project.title}:${incomingNleProject.nonce}`;
    if (lastIncomingNleRef.current === key) return;
    lastIncomingNleRef.current = key;
    const nextProj = incomingNleProject.project;
    projectSessionRef.current += 1;
    editEpochRef.current += 1;
    const epochAtLoad = editEpochRef.current;
    const sessionAtLoad = projectSessionRef.current;
    setPlaying(false);
    setCurrentTime(0);
    setShotIndex(0);
    setState(nextProj);
    setHistory({ past: [], future: [] });
    setDirty(true);
    setErrorMsg("");
    setRoute("director");
    setNotice(
      `已载入「${nextProj.title}」（${nextProj.videoTrack.length} 镜画面 · ${nextProj.voiceoverTrack.length} 段口播 · ${nextProj.subtitleTrack.length} 条字幕）`,
    );

    const controller = new AbortController();
    void (async () => {
      const paths = [
        ...nextProj.assets.flatMap((a) => [a.sourcePath, ...a.thumbs]),
        ...nextProj.videoTrack.flatMap((v) => [v.sourcePath, ...v.thumbs]),
        ...nextProj.voiceoverTrack.map((v) => v.sourcePath),
        ...nextProj.bgmTrack.map((b) => b.sourcePath),
      ];
      await allowNleMediaFiles(paths);
      if (controller.signal.aborted) return;
      try {
        const { savedId, savedRevision, savedState, projects: list } = await saveNleProject(nextProj);
        if (controller.signal.aborted) return;
        setProjects(list);
        onProjectsChanged?.();
        if (projectSessionRef.current !== sessionAtLoad) return;
        if (editEpochRef.current !== epochAtLoad) {
          setState((cur) => ({
            ...cur,
            projectId: cur.projectId || savedId,
            savedRevision: Math.max(cur.savedRevision ?? 0, savedRevision),
          }));
          return;
        }
        setState(savedState);
        setDirty(false);
      } catch {
        // 保持 dirty=true
      }
    })();
    return () => controller.abort();
  }, [incomingNleProject, onProjectsChanged]);

  const handleUndo = useCallback(() => {
    if (history.past.length === 0) return;
    editEpochRef.current += 1;
    const last = history.past[history.past.length - 1];
    const curSnap = takeNleSnapshot(state);
    setState((cur) => applyNleSnapshot(cur, last));
    setHistory((h) => ({
      past: h.past.slice(0, -1),
      future: [curSnap, ...h.future].slice(0, 30),
    }));
    setDirty(true);
  }, [history.past, state]);

  const handleRedo = useCallback(() => {
    if (history.future.length === 0) return;
    editEpochRef.current += 1;
    const [nextSnap, ...rest] = history.future;
    const curSnap = takeNleSnapshot(state);
    setState((cur) => applyNleSnapshot(cur, nextSnap));
    setHistory((h) => ({
      past: [...h.past, curSnap].slice(-35),
      future: rest,
    }));
    setDirty(true);
  }, [history.future, state]);

  const handleRestoreSnapshot = useCallback(
    (snap: NleEditableSnapshot) => {
      commitState((prev) => applyNleSnapshot(prev, snap), "撤回 AI 导演变更");
    },
    [commitState],
  );

  // 键盘快捷键（Space / Ctrl+Z / Ctrl+Shift+Z / Ctrl+S）
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.code === "Space") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSaveProject();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && e.shiftKey) {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, handleRedo, handleSaveProject, handleUndo]);

  const handleSplitAtPlayhead = () => {
    commitState((prev) => {
      const nextTrack = splitV1ClipAtTimelineTime(prev.videoTrack, currentTime);
      return nextTrack ? { ...prev, videoTrack: nextTrack } : prev;
    }, `在 ${currentTime.toFixed(1)}s 切分镜头`);
  };

  const handleDeleteSelectedShot = () => {
    const clip = state.videoTrack[shotIndex];
    if (!clip) return;
    commitState(
      (prev) => rippleDeleteV1Clip(prev, clip.id),
      `删除镜头「${clip.label}」`,
    );
    setShotIndex((i) => Math.max(0, i - 1));
  };

  const handleDuplicateSelectedShot = () => {
    const clip = state.videoTrack[shotIndex];
    if (!clip) return;
    commitState((prev) => {
      const dup = duplicateSelectionInProject(prev, { kind: "video", id: clip.id });
      return dup ? dup.nextState : prev;
    }, `复制镜头「${clip.label}」`);
    setShotIndex((i) => i + 1);
    setNotice(`已复制镜头「${clip.label}」`);
  };

  const handleReorderV1 = (fromIdx: number, toIdx: number) => {
    commitState(
      (prev) => ({
        ...prev,
        videoTrack: reorderVideoClips(prev.videoTrack, fromIdx, toIdx),
      }),
      `重排镜头 #${fromIdx + 1} → #${toIdx + 1}`,
    );
    setShotIndex(toIdx);
  };

  const handleToggleTrackPref = (kind: "locked" | "hidden", trackKey: string) => {
    commitState((prev) => {
      const m = ensureVideoOsMeta(prev);
      const mapKey = kind === "locked" ? "lockedTracks" : "hiddenTracks";
      return {
        ...prev,
        videoOsMeta: {
          ...m,
          [mapKey]: {
            ...m[mapKey],
            [trackKey]: !m[mapKey][trackKey],
          },
        },
      };
    });
  };

  const handleOpenProject = async (proj: NleProjectState) => {
    projectSessionRef.current += 1;
    editEpochRef.current += 1;
    setPlaying(false);
    setCurrentTime(0);
    setShotIndex(0);
    setState(proj);
    setHistory({ past: [], future: [] });
    setDirty(false);
    const paths = [
      ...proj.assets.flatMap((a) => [a.sourcePath, ...a.thumbs]),
      ...proj.videoTrack.flatMap((v) => [
        v.sourcePath,
        ...(v.companionClip?.sourcePath ? [v.companionClip.sourcePath] : []),
        ...(v.thirdClip?.sourcePath ? [v.thirdClip.sourcePath] : []),
        ...v.thumbs,
      ]),
      ...proj.voiceoverTrack.map((v) => v.sourcePath),
      ...proj.bgmTrack.map((b) => b.sourcePath),
      ...(proj.lastRender?.outputPath ? [proj.lastRender.outputPath] : []),
    ];
    await allowNleMediaFiles(paths);
    setRoute("director");
    setNotice(`已切换工程「${proj.title}」`);
  };

  const handleCreateNewProject = async (proj: NleProjectState) => {
    const withRoughSnap = createNamedNleSnapshot(proj, "rough_cut", "初始化工程快照");
    const { savedState, projects: list } = await saveNleProject(withRoughSnap);
    projectSessionRef.current += 1;
    editEpochRef.current += 1;
    setState(savedState);
    setProjects(list);
    setHistory({ past: [], future: [] });
    setDirty(false);
    setShotIndex(0);
    setSceneIndex(0);
    setCurrentTime(0);
    onProjectsChanged?.();
    setRoute("director");
    setNotice(`已创建工程「${savedState.title}」并生成初始分场剧本`);
  };

  const handleCreateSnapshot = useCallback(
    (kind: "pre_generate" | "rough_cut" | "picture_lock" | "delivery", note?: string) => {
      commitState((prev) => createNamedNleSnapshot(prev, kind, note));
      setNotice(`已保存可恢复快照（${note || kind}）`);
    },
    [commitState],
  );

  const handleRestoreNamedSnapshot = useCallback(
    (snapshotId: string) => {
      commitState((prev) => restoreNamedNleSnapshot(prev, snapshotId) ?? prev);
      setNotice("已恢复至指定命名快照");
    },
    [commitState],
  );

  const ctx: VideoOsViewContext = {
    state,
    projects,
    shotIndex,
    sceneIndex,
    currentTime,
    playing,
    onSelectShot: (idx) => {
      setShotIndex(idx);
      const slots = computeV1TimelineLayout(state.videoTrack).slots;
      if (slots[idx]) setCurrentTime(slots[idx].timelineStart);
    },
    onSelectScene: setSceneIndex,
    onSeekTo: (sec) => setCurrentTime(Math.max(0, sec)),
    onTogglePlay: () => setPlaying((p) => !p),
    onNavigate: setRoute,
    onCommitState: commitState,
    onCreateSnapshot: handleCreateSnapshot,
    onRestoreNamedSnapshot: handleRestoreNamedSnapshot,
    onOpenProject: (p) => void handleOpenProject(p),
    onOpenBrowserUrl: onSendToBrowser
      ? (url, goal) =>
          onSendToBrowser({
            targetUrl: url || "https://mixkit.co/free-stock-music/instrument/piano/",
            goal: goal || "浏览或下载免费配乐/无字幕动画切片后一键导入云章剪辑",
            openTab: "collector",
            sourceLabel: "AI 视频剪辑台",
          })
      : undefined,
    onNotify: (msg) => {
      setErrorMsg("");
      setNotice(msg);
    },
    onError: (err) => setErrorMsg(err),
  };

  const currentNavLabel =
    route === "new"
      ? "新建 AI 视频向导"
      : VIDEO_OS_NAV_ITEMS.find((n) => n.id === route)?.label || "项目总览";

  return (
    <div className="flex h-full min-h-0 w-full flex-1 bg-paper-2/60">
      {/* 二级侧边栏：AI Video OS 生产导航（剔除 #team / #settings 假页面，底部设置调用云章真实设置） */}
      <aside className="flex w-52 shrink-0 flex-col border-r border-black/6 bg-[#FBF9F5] p-3">
        <div className="mb-3 flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-[#FF7545] text-white shadow-sm">
              <Clapperboard className="h-3.5 w-3.5" />
            </div>
            <div>
              <div className="text-[12px] font-semibold leading-tight text-ink">AI Video OS</div>
              <div className="text-[10px] text-ink-3">视频生产操作系统</div>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setRoute("new")}
          className="tactile-press mb-3 flex items-center justify-center gap-1.5 rounded-xl bg-[#FF7545] py-2 text-[12px] font-semibold text-white shadow-sm"
        >
          <Plus className="h-3.5 w-3.5" />
          新建 AI 视频
        </button>

        <nav className="flex-1 space-y-3 overflow-y-auto pr-0.5">
          {(
            [
              { key: "workspace", title: "导演中枢" },
              { key: "production", title: "创作与资产" },
              { key: "delivery", title: "引擎与交付" },
            ] as const
          ).map((grp) => (
            <div key={grp.key}>
              <div className="mb-1 px-2 text-[10px] font-semibold tracking-wider text-ink-3">
                {grp.title}
              </div>
              <div className="space-y-0.5">
                {VIDEO_OS_NAV_ITEMS.filter((i) => i.group === grp.key).map((item) => {
                  const Icon = ROUTE_ICONS[item.id];
                  const isActive = route === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setRoute(item.id)}
                      className={`relative flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[12px] font-medium transition-colors ${
                        isActive ? "text-ink font-semibold" : "text-ink-2 hover:text-ink"
                      }`}
                    >
                      {isActive && (
                        <motion.span
                          layoutId="videoOsNavPill"
                          transition={TACTILE_SPRING}
                          className="absolute inset-0 rounded-xl bg-white shadow-sm ring-1 ring-black/6"
                        />
                      )}
                      <Icon
                        className={`relative z-10 h-3.5 w-3.5 ${
                          isActive ? "text-[#FF7545]" : "text-ink-3"
                        }`}
                      />
                      <span className="relative z-10 truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="tactile-press mt-2 flex items-center gap-2 rounded-xl border border-black/6 bg-white px-2.5 py-2 text-[12px] font-medium text-ink-2 hover:text-ink"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>模型与渲染设置</span>
          </button>
        )}
      </aside>

      {/* 右侧主画布 */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 顶栏 */}
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-black/6 bg-white/85 px-4 py-2.5 backdrop-blur-sm">
          <div className="flex items-center gap-2 text-[12px]">
            <span className="text-ink-3">视频生产 OS</span>
            <span className="text-ink-3">/</span>
            <span className="font-semibold text-ink">{currentNavLabel}</span>
            <span className="rounded-full bg-paper-2 px-2 py-0.5 text-[11px] text-ink-2">
              {state.title}
              {dirty ? " · 未保存" : ""}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {route === "dashboard" && (
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" />
                <input
                  type="search"
                  value={globalQuery}
                  onChange={(e) => setGlobalQuery(e.target.value)}
                  placeholder="搜索工程..."
                  className="tactile-input w-44 rounded-xl bg-paper-2 py-1 pl-7 pr-2.5 text-[12px]"
                />
              </div>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveProject()}
              className="tactile-press flex items-center gap-1 rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink hover:bg-paper-2/80"
            >
              {saving ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              保存工程
            </button>
            <button
              type="button"
              onClick={() => setRoute("render")}
              className="tactile-press flex items-center gap-1 rounded-xl bg-[#17191D] px-3 py-1.5 text-[12px] font-semibold text-white"
            >
              <Film className="h-3.5 w-3.5 text-[#FF7545]" />
              渲染中心
            </button>
          </div>
        </header>

        {/* 通知 / 错误滑出横幅 */}
        <AnimatePresence>
          {(notice || errorMsg) && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={TOP_DRAWER_TRANSITION}
              className={`mx-4 mt-3 flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2 text-[12px] ${
                errorMsg
                  ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
                  : "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
              }`}
            >
              <span className="flex items-center gap-1.5">
                {errorMsg ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                )}
                {errorMsg || notice}
              </span>
              <button
                type="button"
                onClick={() => {
                  setErrorMsg("");
                  setNotice("");
                }}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 内容滚动区 */}
        <main className="min-h-0 flex-1 overflow-y-auto p-4">
          {route === "dashboard" && (
            <VideoOsDashboardView
              activeProject={state}
              projects={projects}
              globalQuery={globalQuery}
              onOpenProject={(p) => void handleOpenProject(p)}
              onCreateProject={(p) => void handleCreateNewProject(p)}
              onNavigate={setRoute}
            />
          )}
          {route === "director" && (
            <VideoOsDirectorView
              ctx={ctx}
              canUndo={history.past.length > 0}
              canRedo={history.future.length > 0}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onRestoreSnapshot={handleRestoreSnapshot}
              onSplitAtPlayhead={handleSplitAtPlayhead}
              onDuplicateSelectedShot={handleDuplicateSelectedShot}
              onDeleteSelectedShot={handleDeleteSelectedShot}
              onReorderV1={handleReorderV1}
              onToggleTrackPref={handleToggleTrackPref}
              onOpenExport={() => setRoute("render")}
            />
          )}
          {(route === "script" || route === "storyboard") && (
            <VideoOsScriptStoryboardView ctx={ctx} viewMode={route} />
          )}
          {(route === "assets" || route === "generate") && (
            <VideoOsAssetsGenerateView ctx={ctx} viewMode={route} />
          )}
          {(route === "timeline" || route === "audio") && (
            <VideoOsTimelineAudioView
              ctx={ctx}
              viewMode={route}
              canUndo={history.past.length > 0}
              canRedo={history.future.length > 0}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onSplitAtPlayhead={handleSplitAtPlayhead}
              onDuplicateSelectedShot={handleDuplicateSelectedShot}
              onDeleteSelectedShot={handleDeleteSelectedShot}
              onReorderV1={handleReorderV1}
              onToggleTrackPref={handleToggleTrackPref}
              onRestoreSnapshot={handleRestoreSnapshot}
            />
          )}
          {route === "world" && <VideoOsWorldEngineView ctx={ctx} />}
          {(route === "render" || route === "review") && (
            <VideoOsRenderReviewView ctx={ctx} viewMode={route} />
          )}
          {route === "new" && (
            <VideoOsNewProjectWizard
              onCancel={() => setRoute("dashboard")}
              onCreateProject={handleCreateNewProject}
              onError={setErrorMsg}
            />
          )}
        </main>
      </div>
    </div>
  );
}
