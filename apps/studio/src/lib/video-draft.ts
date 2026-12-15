/**
 * 视频工作台草稿的项目级持久化（复用 studioTurns / lapian store 的 loadDoc/saveDoc 模式）。
 *
 * 一份活动草稿 = `<dataDir>/video/draft.json`：镜头顺序/时长/运镜/字幕（clips 只存**路径引用**，
 * 不复制素材）、比例/质量/转场/转场时长/画面适配/配乐及音量/片头片尾卡/模式，以及最近成片路径
 * （lastRenderPath，与 listVideos 最近列表关联，让「素材—草稿—成片」回到同一项目）。
 *
 * 损坏处理：解析失败把坏文件备份成 `.bak`，从默认草稿重建并把消息报给 UI（不静默）。
 * 写失败抛出 —— 调用方必须显示给用户，不能只写控制台。
 * 写入串行化（chain）：切页卸载时的 flush 与重新挂载时的 load 不会竞态读到旧内容。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getAppInfo, readText, writeText } from "./api";
import type { VideoClipInput, VideoMotion, VideoQuality, VideoRatio, VideoTransition } from "./api-video";
import {
  DEFAULT_TRANSITION_SECONDS,
  clampClipSeconds,
  clampTransitionSeconds,
} from "../components/video/video-duration";
import {
  DEFAULT_TITLE_ACCENT,
  TITLE_CARD_TEMPLATES,
  type TitleCardTemplate,
} from "../components/video/video-title-card";

/** 片头 / 片尾卡草稿（文本/时长/模板/强调色）。 */
export interface CardDraft {
  enabled: boolean;
  text: string;
  subtitle: string;
  duration: number;
  template: TitleCardTemplate;
  accent: string;
}

/** 全部可持久化的页面配置。clips 只存路径引用与元数据，绝不复制素材文件。 */
export interface VideoDraftState {
  clips: VideoClipInput[];
  ratio: VideoRatio;
  quality: VideoQuality;
  transition: VideoTransition;
  transitionDuration: number;
  fit: "cover" | "contain";
  music: string | null;
  musicVolume: number;
  title: CardDraft;
  end: CardDraft;
  mode: "local" | "bridge";
  /** 最近一次成片路径（本地合成或 AI 生成），与 listVideos 最近列表关联 */
  lastRenderPath: string | null;
}

export interface VideoDraftDoc {
  version: 1;
  savedAt: number;
  state: VideoDraftState;
}

const DEFAULT_CARD: CardDraft = {
  enabled: false,
  text: "",
  subtitle: "",
  duration: 2,
  template: "graphite",
  accent: DEFAULT_TITLE_ACCENT,
};

export const DEFAULT_DRAFT_STATE: VideoDraftState = {
  clips: [],
  ratio: "16:9",
  quality: "720p",
  transition: "fade",
  transitionDuration: DEFAULT_TRANSITION_SECONDS,
  fit: "cover",
  music: null,
  musicVolume: 1,
  title: { ...DEFAULT_CARD },
  end: { ...DEFAULT_CARD },
  mode: "local",
  lastRenderPath: null,
};

const RATIOS: VideoRatio[] = ["16:9", "9:16", "1:1", "4:3"];
const QUALITIES: VideoQuality[] = ["720p", "1080p"];
const TRANSITIONS: VideoTransition[] = ["fade", "none", "slide", "up", "zoom"];
const MOTIONS: VideoMotion[] = ["none", "in", "out", "left", "right"];
const TEMPLATES: TitleCardTemplate[] = TITLE_CARD_TEMPLATES.map((item) => item.value);

/** 草稿文件路径：`<dataDir>/video/draft.json`（成片在 videos/，素材不复制）。 */
export async function draftPath(): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\video\\draft.json`;
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** 宽松解析单个镜头：path 必须是非空字符串（只存路径引用）；时长归一到后端同口径。 */
function normalizeClip(raw: unknown): VideoClipInput | null {
  const item = record(raw);
  if (typeof item.path !== "string" || item.path.length === 0) return null;
  return {
    path: item.path,
    duration: clampClipSeconds(num(item.duration, 3)),
    motion: MOTIONS.includes(item.motion as VideoMotion) ? (item.motion as VideoMotion) : "in",
    caption: str(item.caption),
  };
}

function normalizeCard(raw: unknown): CardDraft {
  const item = record(raw);
  return {
    enabled: item.enabled === true,
    text: str(item.text),
    subtitle: str(item.subtitle),
    duration: clampClipSeconds(num(item.duration, 2)),
    template: TEMPLATES.includes(item.template as TitleCardTemplate)
      ? (item.template as TitleCardTemplate)
      : "graphite",
    accent: str(item.accent, DEFAULT_TITLE_ACCENT),
  };
}

/** 宽松解析整份草稿：clips 结构坏返回 null（走 .bak 重建）；配置缺省补默认并归一到后端口径。 */
function normalizeState(raw: unknown): VideoDraftState | null {
  const value = record(raw);
  if (!Array.isArray(value.clips)) return null;
  const clips: VideoClipInput[] = [];
  for (const rawClip of value.clips) {
    const clip = normalizeClip(rawClip);
    if (!clip) return null;
    clips.push(clip);
  }
  return {
    clips,
    ratio: RATIOS.includes(value.ratio as VideoRatio) ? (value.ratio as VideoRatio) : "16:9",
    quality: QUALITIES.includes(value.quality as VideoQuality) ? (value.quality as VideoQuality) : "720p",
    transition: TRANSITIONS.includes(value.transition as VideoTransition)
      ? (value.transition as VideoTransition)
      : "fade",
    transitionDuration: clampTransitionSeconds(num(value.transitionDuration, DEFAULT_TRANSITION_SECONDS)),
    fit: value.fit === "contain" ? "contain" : "cover",
    music: typeof value.music === "string" ? value.music : null,
    musicVolume: Math.min(1.5, Math.max(0, num(value.musicVolume, 1))),
    title: normalizeCard(value.title),
    end: normalizeCard(value.end),
    mode: value.mode === "bridge" ? "bridge" : "local",
    lastRenderPath: typeof value.lastRenderPath === "string" ? value.lastRenderPath : null,
  };
}

/** 宽松解析草稿文件：结构不对返回 null；字段缺省补默认，不让坏数据炸页面。 */
export function parseDraft(text: string | null): VideoDraftDoc | null {
  if (!text) return null;
  try {
    const raw = record(JSON.parse(text));
    if (raw.version !== 1) return null;
    const state = normalizeState(raw.state);
    if (!state) return null;
    return { version: 1, savedAt: num(raw.savedAt), state };
  } catch {
    return null;
  }
}

/** 写入串行链：flush 与 load 都过它，避免切页竞态读到旧内容。 */
let chain: Promise<unknown> = Promise.resolve();
/** 卸载 flush 写失败没法再 setState，记在这里，下次挂载 takeFlushError 报给 UI。 */
let lastFlushError: string | null = null;

export function noteFlushError(message: string): void {
  lastFlushError = message;
}

/** 取走（并清空）上次卸载 flush 的错误。读后即清，避免重复提示。 */
export function takeFlushError(): string | null {
  const error = lastFlushError;
  lastFlushError = null;
  return error;
}

/** 读草稿；损坏时备份坏文件后重建（返回 note 让 UI 说明发生了什么）。无文件返回 doc=null。 */
export async function loadDraft(): Promise<{ doc: VideoDraftDoc | null; note: string | null }> {
  await chain.catch(() => {});
  const path = await draftPath();
  const text = await readText(path);
  if (text === null) return { doc: null, note: null };
  const parsed = parseDraft(text);
  if (parsed) return { doc: parsed, note: null };
  let backedUp = true;
  try {
    await writeText(`${path}.bak`, text);
  } catch {
    backedUp = false;
  }
  return {
    doc: null,
    note: backedUp
      ? "视频草稿文件损坏：已把坏文件备份为 draft.json.bak，本次从默认设置重建。可点「恢复备份」尝试找回上次内容。"
      : "视频草稿文件损坏，且备份写入也失败：坏文件仍在 draft.json 原位，本次从默认设置重建；下次保存会覆盖它。",
  };
}

/**
 * 保存草稿。写失败会抛出 —— 调用方必须把「保存失败」显示给用户。
 * clips 本就是路径引用，这里只序列化、绝不复制素材文件。写入排在串行链上。
 */
export function saveDraft(doc: VideoDraftDoc): Promise<void> {
  const write = chain.then(async () => {
    const path = await draftPath();
    await writeText(path, JSON.stringify({ ...doc, version: 1 }, null, 2));
  });
  chain = write.catch(() => {});
  return write;
}

/** 是否存在损坏备份（恢复入口的可见性用）。 */
export async function hasBackup(): Promise<boolean> {
  const path = await draftPath();
  return (await readText(`${path}.bak`)) !== null;
}

/** 读备份并解析；不存在或也损坏时抛出能照着做的错误。 */
export async function loadBackup(): Promise<VideoDraftDoc> {
  const path = await draftPath();
  const text = await readText(`${path}.bak`);
  if (text === null) throw new Error("没有备份文件（draft.json.bak 不存在）");
  const parsed = parseDraft(text);
  if (!parsed) throw new Error("备份文件也损坏了，无法恢复");
  return parsed;
}

/** 自动保存防抖（毫秒）：连续编辑只落最后一次。 */
const SAVE_DEBOUNCE_MS = 800;

export type VideoDraftStatus = "loading" | "ready";

/**
 * 视频工作台草稿状态 + 项目级持久化。
 *
 * 暴露与原来页面内 useState 同名的值与 setter（页面 handlers/JSX 几乎不动），
 * 另加持久化状态（status/dirty/saving/saveError/lastSavedAt/storageNote/backupAvailable）
 * 与动作（saveNow/restoreBackup/dismissStorageNote/setLastRenderPath）。
 * 挂载读草稿恢复；任何配置变化防抖自动保存；切页卸载 flush 未落盘的修改。
 */
export function useVideoDraft() {
  const [state, setState] = useState<VideoDraftState>(DEFAULT_DRAFT_STATE);
  const [status, setStatus] = useState<VideoDraftStatus>("loading");
  const [storageNote, setStorageNote] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [backupAvailable, setBackupAvailable] = useState(false);

  /** 加载期间用户已动手：load 回来不覆盖用户数据。 */
  const userActedRef = useRef(false);
  /** 刚用磁盘文档 hydrate 完：跳过紧随其后的那一次自动保存。 */
  const hydratedRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  /** 最新状态快照：保存/卸载 flush 读它，永远拿到当前值。 */
  const snapshotRef = useRef({ state, status, dirty });
  useEffect(() => {
    snapshotRef.current = { state, status, dirty };
  }, [state, status, dirty]);

  const update = useCallback((patch: Partial<VideoDraftState>) => {
    userActedRef.current = true;
    setState((prev) => ({ ...prev, ...patch }));
  }, []);

  /** 镜头列表：兼容数组与函数式更新（addPaths 用函数式）。 */
  const setClips = useCallback(
    (next: VideoClipInput[] | ((prev: VideoClipInput[]) => VideoClipInput[])) => {
      userActedRef.current = true;
      setState((prev) => ({
        ...prev,
        clips: typeof next === "function" ? next(prev.clips) : next,
      }));
    },
    [],
  );

  const setTitle = useCallback((patch: Partial<CardDraft>) => {
    userActedRef.current = true;
    setState((prev) => ({ ...prev, title: { ...prev.title, ...patch } }));
  }, []);
  const setEnd = useCallback((patch: Partial<CardDraft>) => {
    userActedRef.current = true;
    setState((prev) => ({ ...prev, end: { ...prev.end, ...patch } }));
  }, []);

  /** 稳定的 setter 集合（与原 useState setter 同名同签名）。 */
  const setters = useMemo(
    () => ({
      setRatio: (value: VideoRatio) => update({ ratio: value }),
      setQuality: (value: VideoQuality) => update({ quality: value }),
      setTransition: (value: VideoTransition) => update({ transition: value }),
      setTransitionDuration: (value: number) => update({ transitionDuration: value }),
      setFit: (value: "cover" | "contain") => update({ fit: value }),
      setMusic: (value: string | null) => update({ music: value }),
      setMusicVolume: (value: number) => update({ musicVolume: value }),
      setMode: (value: "local" | "bridge") => update({ mode: value }),
      setTitleEnabled: (value: boolean) => setTitle({ enabled: value }),
      setTitleText: (value: string) => setTitle({ text: value }),
      setTitleSubtitle: (value: string) => setTitle({ subtitle: value }),
      setTitleDuration: (value: number) => setTitle({ duration: value }),
      setTitleTemplate: (value: TitleCardTemplate) => setTitle({ template: value }),
      setTitleAccent: (value: string) => setTitle({ accent: value }),
      setEndEnabled: (value: boolean) => setEnd({ enabled: value }),
      setEndText: (value: string) => setEnd({ text: value }),
      setEndSubtitle: (value: string) => setEnd({ subtitle: value }),
      setEndDuration: (value: number) => setEnd({ duration: value }),
      setEndTemplate: (value: TitleCardTemplate) => setEnd({ template: value }),
      setEndAccent: (value: string) => setEnd({ accent: value }),
      setLastRenderPath: (value: string | null) => update({ lastRenderPath: value }),
    }),
    [update, setTitle, setEnd],
  );

  const buildDoc = useCallback((): VideoDraftDoc => {
    return { version: 1, savedAt: Date.now(), state: snapshotRef.current.state };
  }, []);

  /** 立即保存当前快照（自动保存与「立即保存」按钮共用）。写失败报 UI。 */
  const doSave = useCallback(async () => {
    if (snapshotRef.current.status !== "ready") return;
    setSaving(true);
    setSaveError(null);
    const doc = buildDoc();
    try {
      await saveDraft(doc);
      setDirty(false);
      setLastSavedAt(doc.savedAt);
    } catch (cause) {
      setSaveError(String(cause));
    } finally {
      setSaving(false);
    }
  }, [buildDoc]);

  /** 用磁盘文档恢复全部状态（挂载 load / 恢复备份共用）。 */
  const applyDoc = useCallback((doc: VideoDraftDoc) => {
    hydratedRef.current = true;
    setState(doc.state);
    setLastSavedAt(doc.savedAt);
    setDirty(false);
    setSaveError(null);
  }, []);

  // 挂载：读草稿恢复。StrictMode 双挂载用 AbortController 守卫；takeFlushError 在确认未取消后才取。
  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      try {
        const { doc, note } = await loadDraft();
        if (ctrl.signal.aborted) return;
        const flushError = takeFlushError();
        const notes = [
          note,
          flushError ? `上次离开页面时自动保存失败：${flushError}（那次修改可能未落盘）。` : null,
        ]
          .filter((item): item is string => item !== null)
          .join(" ");
        if (notes) setStorageNote(notes);
        if (doc && !userActedRef.current) applyDoc(doc);
        setStatus("ready");
        const backup = await hasBackup();
        if (!ctrl.signal.aborted) setBackupAvailable(backup);
      } catch (cause) {
        if (!ctrl.signal.aborted) {
          setStatus("ready");
          setStorageNote(`读取视频草稿失败：${String(cause)}。本次先用默认设置；修改后会尝试重新保存。`);
        }
      }
    })();
    return () => {
      ctrl.abort();
    };
  }, [applyDoc]);

  // 自动保存（防抖）：就绪后任何配置变化都触发。
  useEffect(() => {
    if (status !== "ready") return;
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
  }, [status, state, doSave]);

  // 卸载 flush：切页时把未落盘的修改立即写出去（绕过防抖）。写失败记到模块级，下次挂载报 UI。
  useEffect(() => {
    return () => {
      const snap = snapshotRef.current;
      if (snap.status !== "ready") return;
      if (!snap.dirty && timerRef.current === null) return;
      void saveDraft(buildDoc()).catch((cause) => noteFlushError(String(cause)));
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

  /** 恢复备份：读 .bak → 恢复状态 → 重新保存为当前草稿。失败如实提示。 */
  const restoreBackup = useCallback(async () => {
    let doc: VideoDraftDoc;
    try {
      doc = await loadBackup();
    } catch (cause) {
      setStorageNote(`恢复备份失败：${String(cause)}`);
      return;
    }
    applyDoc(doc);
    setStatus("ready");
    try {
      const savedAt = Date.now();
      await saveDraft({ version: 1, savedAt, state: doc.state });
      setLastSavedAt(savedAt);
      setDirty(false);
      setSaveError(null);
      setStorageNote("已从 draft.json.bak 恢复备份，并重新保存为当前草稿。");
    } catch (cause) {
      setSaveError(String(cause));
      setDirty(true);
      setStorageNote("已恢复备份内容，但重新保存失败：修改只在内存里，请点「重试保存」。");
    }
  }, [applyDoc]);

  const dismissStorageNote = useCallback(() => setStorageNote(null), []);

  return {
    // 值（与原 useState 同名）
    clips: state.clips,
    ratio: state.ratio,
    quality: state.quality,
    transition: state.transition,
    transitionDuration: state.transitionDuration,
    fit: state.fit,
    music: state.music,
    musicVolume: state.musicVolume,
    titleEnabled: state.title.enabled,
    titleText: state.title.text,
    titleSubtitle: state.title.subtitle,
    titleDuration: state.title.duration,
    titleTemplate: state.title.template,
    titleAccent: state.title.accent,
    endEnabled: state.end.enabled,
    endText: state.end.text,
    endSubtitle: state.end.subtitle,
    endDuration: state.end.duration,
    endTemplate: state.end.template,
    endAccent: state.end.accent,
    mode: state.mode,
    lastRenderPath: state.lastRenderPath,
    // setter（与原 useState 同名）
    setClips,
    ...setters,
    // 持久化状态与动作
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
  };
}