/**
 * 拉片页的状态与派生数据（PRD §2.3 全局状态 + §5 跨视图联动）+ 项目级持久化。
 *
 * 四个视图共享同一份状态：currentShotId / currentTime 是联动的核心 ——
 * 任何地方跳镜都走 `gotoShot`，它同时设选中镜、播放头位置并切回时间轴。
 *
 * 持久化（store.ts）：挂载时读 `<dataDir>/lapian/project.json` 恢复上次真实数据；
 * 真实修改（导入 JSON / 分析 / SRT 落位 / 换视频 / 复核标记 / 字段编辑）与视图偏好变化后
 * 防抖自动保存；切页卸载时把未落盘的修改 flush 出去。只有首次无项目时才用演示数据
 * （status="demo"），且**演示态不自动落盘** —— 避免把演示数据写成「项目」骗过下次的恢复；
 * 演示态一旦编辑（走 markRealChange）就转成项目态，之后的编辑开始落盘。
 *
 * 字段编辑（P3）：`updateShotField` / `updateShotLines` / `updateShotAnalysis` / `updateExtraField`
 * 改值 + 把该字段来源标 reviewed（灰字→黑字）+ markRealChange。字段编辑**不动**
 * `shot.reviewed` 与 `meta.reviewedCount`（那是整镜复核口径，和逐字段来源分开算）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { LAPIAN_DEMO } from "./demo-data";
import { characterStats, featureShots, headerSummary, rhythm, sceneStats, shotAt, shotById } from "./derive";
import {
  hasBackup,
  loadBackup,
  loadProject,
  noteFlushError,
  saveProject,
  takeFlushError,
  type LapianProjectDoc,
} from "./store";
import type {
  LapianAnalysis,
  LapianData,
  LapianEditableField,
  LapianExtraField,
  LapianFieldMode,
  LapianFieldSources,
  LapianShot,
  LapianTextField,
  LapianView,
} from "./types";

/** 项目状态：loading＝正在读盘；demo＝首次无项目（演示数据，不落盘）；project＝真实项目（自动保存）。 */
export type LapianProjectStatus = "loading" | "demo" | "project";

/** 自动保存防抖（毫秒）：连续编辑只落最后一次。 */
const SAVE_DEBOUNCE_MS = 800;

/**
 * ── 字段编辑的纯函数（不改状态、不碰 IO）────────────────────────────────────
 * 编辑 = 改值 + 该字段来源标 reviewed。单独导出是为了 node 侧回归能直接断言
 * 「编辑后来源 reviewed、不动整镜复核计数」，而不是在测试里重写一套规则。
 */

/** 给某个可编辑字段记 reviewed（extra 字段自带 reviewed，走 applyShotExtra）。 */
function withReviewedField(shot: LapianShot, field: LapianEditableField): LapianFieldSources {
  const sources: LapianFieldSources = { ...shot.sources };
  sources[field] = "reviewed";
  return sources;
}

/** 编辑基础文本字段（景别/角度/运镜/叙事功能/剪辑点）。 */
export function applyShotText(shot: LapianShot, field: LapianTextField, value: string): LapianShot {
  const base: LapianShot = { ...shot, sources: withReviewedField(shot, field) };
  switch (field) {
    case "size":
      return { ...base, size: value };
    case "angle":
      return { ...base, angle: value };
    case "movement":
      return { ...base, movement: value };
    case "narrative":
      return { ...base, narrative: value };
    case "cut":
      return { ...base, cut: value };
  }
}

/** 编辑台词（string[]，一行一句）。 */
export function applyShotLines(shot: LapianShot, lines: string[]): LapianShot {
  return { ...shot, lines, sources: withReviewedField(shot, "lines") };
}

/** 编辑分析六维之一。 */
export function applyShotAnalysis(
  shot: LapianShot,
  key: keyof LapianAnalysis,
  value: string,
): LapianShot {
  const analysis: LapianAnalysis = { ...shot.analysis };
  analysis[key] = value;
  return { ...shot, analysis, sources: withReviewedField(shot, key) };
}

/** 编辑「更多字段」里的一个 extra 字段：改值 + 标 reviewed（自动值 auto 保留作对照）。 */
export function applyShotExtra(shot: LapianShot, name: string, value: string): LapianShot {
  const prev: LapianExtraField | undefined = shot.extra[name];
  const field: LapianExtraField = { ...(prev ?? {}), v: value, reviewed: true };
  return { ...shot, extra: { ...shot.extra, [name]: field } };
}

export function useLapian(initial: LapianData = LAPIAN_DEMO) {
  const [data, setData] = useState<LapianData>(initial);
  const [view, setView] = useState<LapianView>("时间轴");
  const [currentShotId, setCurrentShotId] = useState(initial.shots[0]?.id ?? 1);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  /** 时间线缩放：像素/秒 */
  const [zoom, setZoom] = useState(24);
  const [sceneFilter, setSceneFilter] = useState<number | "all">("all");
  const [fieldMode, setFieldMode] = useState<LapianFieldMode>("精简字段");
  const [search, setSearch] = useState("");
  const [videoPath, setVideoPathState] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // ---- 项目持久化状态 ----
  const [status, setStatus] = useState<LapianProjectStatus>("loading");
  /** 损坏/恢复/读盘失败的说明（横幅展示，可关闭）。 */
  const [storageNote, setStorageNote] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 写失败如实报 UI（不能只进控制台）。 */
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [backupAvailable, setBackupAvailable] = useState(false);
  /** 真实修改计数：导入/分析/SRT/换视频/复核 +1，驱动自动保存。 */
  const [rev, setRev] = useState(0);

  /** 加载期间用户已动手（导入/换视频/复核）：load 回来不覆盖用户数据。 */
  const userActedRef = useRef(false);
  /** 刚用磁盘文档 hydrate 完：跳过紧随其后的那一次自动保存（避免把读到的又写回去）。 */
  const hydratedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  /** 最新状态快照：保存/卸载 flush 读它，永远拿到当前值（不依赖闭包）。 */
  const snapshotRef = useRef({ data, videoPath, view, zoom, sceneFilter, fieldMode, currentShotId, status, dirty });
  useEffect(() => {
    snapshotRef.current = { data, videoPath, view, zoom, sceneFilter, fieldMode, currentShotId, status, dirty };
  }, [data, videoPath, view, zoom, sceneFilter, fieldMode, currentShotId, status, dirty]);

  const currentShot = useMemo(
    () => shotById(data, currentShotId) ?? data.shots[0],
    [data, currentShotId],
  );
  const stats = useMemo(
    () => ({
      header: headerSummary(data),
      scenes: sceneStats(data),
      characters: characterStats(data),
      rhythm: rhythm(data),
      feature: featureShots(data),
    }),
    [data],
  );

  /** 统一跳转（PRD §5）：选中镜 + 时间 + 切到时间轴 + 播放头定位。 */
  const gotoShot = useCallback(
    (id: number) => {
      const shot = shotById(data, id);
      if (!shot) return;
      setCurrentShotId(id);
      setCurrentTime(shot.in);
      setView("时间轴");
      const video = videoRef.current;
      if (video) video.currentTime = shot.in;
    },
    [data],
  );

  /** 上一镜 / 下一镜（PRD FR-T1）：跳到入点并选中。 */
  const stepShot = useCallback(
    (delta: number) => {
      const index = data.shots.findIndex((shot) => shot.id === currentShotId);
      const next = data.shots[Math.min(data.shots.length - 1, Math.max(0, index + delta))];
      if (next) gotoShot(next.id);
    },
    [data, currentShotId, gotoShot],
  );

  /** 播放中越过镜边界时自动更新选中镜与描边（PRD §5）。 */
  const onTimeUpdate = useCallback(
    (time: number) => {
      setCurrentTime(time);
      const shot = shotAt(data, time);
      if (shot && shot.id !== currentShotId) setCurrentShotId(shot.id);
    },
    [data, currentShotId],
  );

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play();
    else video.pause();
  }, []);

  const seekTo = useCallback(
    (seconds: number) => {
      onTimeUpdate(seconds);
      const video = videoRef.current;
      if (video) video.currentTime = seconds;
    },
    [onTimeUpdate],
  );

  /** 标记真实修改：演示态由此转为项目态（开始自动保存）。加载期间动手则 load 不覆盖。 */
  const markRealChange = useCallback(() => {
    userActedRef.current = true;
    setRev((value) => value + 1);
    setStatus((prev) => (prev === "loading" ? prev : "project"));
  }, []);

  /** 换数据（导入 JSON / 换视频 / SRT 落位 / 分析）时把选中镜与时间归零，并持久化。 */
  const replaceData = useCallback(
    (next: LapianData) => {
      setData(next);
      setCurrentShotId(next.shots[0]?.id ?? 1);
      setCurrentTime(0);
      setPlaying(false);
      markRealChange();
    },
    [markRealChange],
  );

  /** 换视频：源视频引用要持久化（切页回来仍指着这条片子）。 */
  const setVideoPath = useCallback(
    (path: string | null) => {
      setVideoPathState(path);
      markRealChange();
    },
    [markRealChange],
  );

  /** 复核标记：翻转当前镜的 reviewed，复核计数 ±1（全量口径），并持久化。 */
  const toggleShotReviewed = useCallback(
    (id: number) => {
      setData((prev) => {
        const target = prev.shots.find((shot) => shot.id === id);
        if (!target) return prev;
        const reviewed = !target.reviewed;
        return {
          ...prev,
          shots: prev.shots.map((shot) => (shot.id === id ? { ...shot, reviewed } : shot)),
          meta: {
            ...prev.meta,
            reviewedCount: Math.max(0, prev.meta.reviewedCount + (reviewed ? 1 : -1)),
          },
        };
      });
      markRealChange();
    },
    [markRealChange],
  );

  /** 一次字段编辑：改值 + 来源标 reviewed + 触发自动保存（不动 reviewed / reviewedCount）。 */
  const editShot = useCallback(
    (id: number, change: (shot: LapianShot) => LapianShot) => {
      setData((prev) => {
        if (!prev.shots.some((shot) => shot.id === id)) return prev;
        return { ...prev, shots: prev.shots.map((shot) => (shot.id === id ? change(shot) : shot)) };
      });
      markRealChange();
    },
    [markRealChange],
  );

  /** 编辑基础文本字段（景别/角度/运镜/台词…… 台词走 updateShotLines）。 */
  const updateShotField = useCallback(
    (id: number, field: LapianTextField, value: string) =>
      editShot(id, (shot) => applyShotText(shot, field, value)),
    [editShot],
  );

  /** 编辑台词：一行一句。 */
  const updateShotLines = useCallback(
    (id: number, lines: string[]) => editShot(id, (shot) => applyShotLines(shot, lines)),
    [editShot],
  );

  /** 编辑分析六维之一（自动语义分析编辑后即为人工复核值）。 */
  const updateShotAnalysis = useCallback(
    (id: number, key: keyof LapianAnalysis, value: string) =>
      editShot(id, (shot) => applyShotAnalysis(shot, key, value)),
    [editShot],
  );

  /** 编辑「更多字段」里的一个 extra 字段。 */
  const updateExtraField = useCallback(
    (id: number, name: string, value: string) =>
      editShot(id, (shot) => applyShotExtra(shot, name, value)),
    [editShot],
  );

  /** 用磁盘文档恢复全部状态（挂载 load / 恢复备份共用）。 */
  const applyDoc = useCallback((doc: LapianProjectDoc) => {
    hydratedRef.current = true;
    setData(doc.data);
    setVideoPathState(doc.videoPath);
    setView(doc.prefs.view);
    setZoom(doc.prefs.zoom);
    setSceneFilter(doc.prefs.sceneFilter);
    setFieldMode(doc.prefs.fieldMode);
    setCurrentShotId(doc.prefs.currentShotId);
    const shot = shotById(doc.data, doc.prefs.currentShotId) ?? doc.data.shots[0];
    setCurrentTime(shot?.in ?? 0);
    setPlaying(false);
    setLastSavedAt(doc.savedAt);
    setDirty(false);
    setSaveError(null);
  }, []);

  const buildDoc = useCallback((): LapianProjectDoc => {
    const snap = snapshotRef.current;
    return {
      version: 1,
      savedAt: Date.now(),
      videoPath: snap.videoPath,
      data: snap.data,
      prefs: {
        view: snap.view,
        zoom: snap.zoom,
        sceneFilter: snap.sceneFilter,
        fieldMode: snap.fieldMode,
        currentShotId: snap.currentShotId,
      },
    };
  }, []);

  /** 立即保存当前快照（自动保存与「立即保存」按钮共用）。写失败报 UI。 */
  const doSave = useCallback(async () => {
    if (snapshotRef.current.status !== "project") return;
    setSaving(true);
    setSaveError(null);
    const doc = buildDoc();
    try {
      await saveProject(doc);
      setDirty(false);
      setLastSavedAt(doc.savedAt);
    } catch (cause) {
      setSaveError(String(cause));
    } finally {
      setSaving(false);
    }
  }, [buildDoc]);

  // 挂载：读项目恢复。StrictMode 双挂载用 AbortController 守卫；takeFlushError 在确认未取消后才取，
  // 避免第一次（被取消的）加载把上次卸载 flush 的错误消费掉。
  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      try {
        const { doc, note } = await loadProject();
        if (ctrl.signal.aborted) return;
        const flushError = takeFlushError();
        const notes = [note, flushError ? `上次离开页面时自动保存失败：${flushError}（那次修改可能未落盘）。` : null]
          .filter((item): item is string => item !== null)
          .join(" ");
        if (notes) setStorageNote(notes);
        if (doc && !userActedRef.current) {
          applyDoc(doc);
          setStatus("project");
        } else {
          setStatus(userActedRef.current ? "project" : "demo");
        }
        const backup = await hasBackup();
        if (!ctrl.signal.aborted) setBackupAvailable(backup);
      } catch (cause) {
        if (!ctrl.signal.aborted) {
          setStatus(userActedRef.current ? "project" : "demo");
          setStorageNote(`读取拉片项目失败：${String(cause)}。本次先用演示数据；导入/分析后会尝试重新保存。`);
        }
      }
    })();
    return () => {
      ctrl.abort();
    };
  }, [applyDoc]);

  // 自动保存（防抖）：项目态下，真实修改或视图偏好变化都触发。演示态不落盘。
  useEffect(() => {
    if (status !== "project") return;
    if (hydratedRef.current) {
      hydratedRef.current = false;
      return;
    }
    setDirty(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void doSave();
    }, SAVE_DEBOUNCE_MS);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [status, rev, data, videoPath, view, zoom, sceneFilter, fieldMode, doSave]);

  // 卸载 flush：切页时把未落盘的修改立即写出去（绕过防抖）。写失败记到模块级，
  // 下次挂载 takeFlushError 报给 UI —— 卸载后没法再 setState。
  useEffect(() => {
    return () => {
      const snap = snapshotRef.current;
      if (snap.status !== "project") return;
      if (!snap.dirty && timerRef.current === null) return;
      void saveProject(buildDoc()).catch((cause) => noteFlushError(String(cause)));
    };
  }, [buildDoc]);

  /** 手动立即保存（清掉防抖定时器）。 */
  const saveNow = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    await doSave();
  }, [doSave]);

  /** 恢复备份：读 .bak → 恢复状态 → 重新保存为当前项目文件。失败如实提示。 */
  const restoreBackup = useCallback(async () => {
    let doc: LapianProjectDoc;
    try {
      doc = await loadBackup();
    } catch (cause) {
      setStorageNote(`恢复备份失败：${String(cause)}`);
      return;
    }
    applyDoc(doc);
    setStatus("project");
    try {
      const savedAt = Date.now();
      await saveProject({ ...doc, version: 1, savedAt });
      setLastSavedAt(savedAt);
      setDirty(false);
      setSaveError(null);
      setStorageNote("已从 project.json.bak 恢复备份，并重新保存为当前项目文件。");
    } catch (cause) {
      setSaveError(String(cause));
      setDirty(true);
      setStorageNote("已恢复备份内容，但重新保存失败：修改只在内存里，请点「重试保存」。");
    }
  }, [applyDoc]);

  const dismissStorageNote = useCallback(() => setStorageNote(null), []);

  return {
    data,
    replaceData,
    view,
    setView,
    currentShot,
    currentShotId,
    currentTime,
    playing,
    setPlaying,
    zoom,
    setZoom,
    sceneFilter,
    setSceneFilter,
    fieldMode,
    setFieldMode,
    search,
    setSearch,
    videoPath,
    setVideoPath,
    videoRef,
    gotoShot,
    stepShot,
    onTimeUpdate,
    togglePlay,
    seekTo,
    stats,
    // ---- 项目持久化 ----
    status,
    storageNote,
    dismissStorageNote,
    dirty,
    saving,
    saveError,
    lastSavedAt,
    backupAvailable,
    saveNow,
    restoreBackup,
    toggleShotReviewed,
    // ---- 字段编辑（P3：编辑即复核，随项目持久化）----
    updateShotField,
    updateShotLines,
    updateShotAnalysis,
    updateExtraField,
  };
}

export type LapianStore = ReturnType<typeof useLapian>;