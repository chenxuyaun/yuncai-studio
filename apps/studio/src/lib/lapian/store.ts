/**
 * 拉片项目级持久化（复用 studioTurns.ts 的 loadDoc/saveDoc 模式）。
 *
 * 一个活动项目 = `<dataDir>/lapian/project.json`：源视频引用、镜头数据、SRT 来源、
 * 复核状态、用户修改与视图偏好。帧图本就落盘在 `lapian/<视频名>/frames/`，这里只存
 * **路径引用与元数据** —— thumbs 里的 data: URI（浏览器预览回归用的 base64）在落盘前
 * 剥掉，绝不把图片内容塞进 JSON。
 *
 * 损坏处理：解析失败把坏文件备份成 `.bak`，从演示数据重建并把消息报给 UI（不静默）。
 * 写失败抛出 —— 调用方必须显示给用户，不能只写控制台。
 * 写入串行化（chain）：切页卸载时的 flush 与重新挂载时的 load 不会竞态读到旧内容。
 */
import { getAppInfo, readText, writeText } from "../api";
import type {
  LapianData,
  LapianEditableField,
  LapianExtraField,
  LapianFieldMode,
  LapianFieldSources,
  LapianScene,
  LapianSegment,
  LapianShot,
  LapianView,
} from "./types";
import { FIELD_MODES, LAPIAN_EDITABLE_FIELDS, LAPIAN_VIEWS } from "./types";

/** 视图偏好（切页恢复用；search 是临时查询，不入库）。 */
export interface LapianPrefs {
  view: LapianView;
  /** 时间线缩放：像素/秒 */
  zoom: number;
  sceneFilter: number | "all";
  fieldMode: LapianFieldMode;
  currentShotId: number;
}

export interface LapianProjectDoc {
  version: 1;
  /** 上次落盘时间（毫秒） */
  savedAt: number;
  /** 源视频绝对路径引用（没选过视频为 null） */
  videoPath: string | null;
  data: LapianData;
  prefs: LapianPrefs;
}

export const DEFAULT_PREFS: LapianPrefs = {
  view: "时间轴",
  zoom: 24,
  sceneFilter: "all",
  fieldMode: "精简字段",
  currentShotId: 1,
};

/** 项目文件路径：`<dataDir>/lapian/project.json`（与帧图目录 lapian/<视频名>/ 不冲突）。 */
export async function projectPath(): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\lapian\\project.json`;
}

/** 落盘前剥掉 base64 帧图（data: URI）：只留本机路径引用。内存里的数据不动。 */
export function sanitizeData(data: LapianData): LapianData {
  return {
    ...data,
    shots: data.shots.map((shot) => ({
      ...shot,
      thumbs: shot.thumbs.filter((thumb) => !thumb.startsWith("data:")),
    })),
  };
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function strings(value: unknown): string[] {
  return list(value).filter((item): item is string => typeof item === "string");
}
function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** 宽松解析单个镜头：结构关键项（id/sceneId/in/out）不是数字就判坏；其余缺省补默认。 */
function normalizeShot(raw: unknown): LapianShot | null {
  const item = record(raw);
  if (
    typeof item.id !== "number" ||
    typeof item.sceneId !== "number" ||
    typeof item.in !== "number" ||
    typeof item.out !== "number"
  ) {
    return null;
  }
  const analysis = record(item.analysis);
  const extra: Record<string, LapianExtraField> = {};
  for (const [key, value] of Object.entries(record(item.extra))) {
    const field = record(value);
    extra[key] = {
      v: str(field.v),
      reviewed: field.reviewed === true,
      auto: str(field.auto) || undefined,
    };
  }
  // 逐字段来源（P3 可编辑字段）：只认白名单键 + auto/reviewed 值；旧文件没有此字段 → 空 map 不落键。
  const sources: LapianFieldSources = {};
  for (const [key, value] of Object.entries(record(item.sources))) {
    if (
      (LAPIAN_EDITABLE_FIELDS as readonly string[]).includes(key) &&
      (value === "auto" || value === "reviewed")
    ) {
      sources[key as LapianEditableField] = value;
    }
  }
  return {
    id: item.id,
    sceneId: item.sceneId,
    in: item.in,
    out: item.out,
    durationAuto: item.durationAuto === true,
    size: str(item.size),
    angle: str(item.angle),
    movement: str(item.movement),
    movementAuto: str(item.movementAuto),
    lines: strings(item.lines),
    narrative: str(item.narrative),
    cut: str(item.cut),
    analysis: {
      镜头语言: str(analysis.镜头语言),
      构图分析: str(analysis.构图分析),
      剪辑分析: str(analysis.剪辑分析),
      台词分析: str(analysis.台词分析),
      声画关系: str(analysis.声画关系),
      叙事分析: str(analysis.叙事分析),
    },
    extra,
    measure: str(item.measure),
    thumbs: strings(item.thumbs).filter((thumb) => !thumb.startsWith("data:")),
    characters: strings(item.characters),
    reviewed: item.reviewed === true ? true : undefined,
    ...(Object.keys(sources).length > 0 ? { sources } : {}),
  };
}

function normalizeScene(raw: unknown): LapianScene | null {
  const item = record(raw);
  if (typeof item.id !== "number") return null;
  const beats = list(item.beats).flatMap((beat) => {
    const b = record(beat);
    return [
      {
        shots: list(b.shots).filter((n): n is number => typeof n === "number"),
        text: str(b.text),
      },
    ];
  });
  return {
    id: item.id,
    title: str(item.title),
    start: num(item.start),
    end: num(item.end),
    notInFilm: item.notInFilm === true,
    tags: str(item.tags),
    summary: str(item.summary),
    valueChange: str(item.valueChange),
    turningPoint: str(item.turningPoint),
    goal: str(item.goal),
    obstacle: str(item.obstacle),
    beats,
    strategy: str(item.strategy),
    role: str(item.role),
  };
}

function segments(value: unknown): LapianSegment[] {
  return list(value).flatMap((seg) => {
    const s = record(seg);
    if (typeof s.start !== "number" || typeof s.end !== "number") return [];
    return [{ start: s.start, end: s.end, label: str(s.label) || undefined }];
  });
}

/** 宽松解析整份数据：meta/scenes/shots 结构坏返回 null（走 .bak 重建）；字段缺省补默认。 */
function normalizeData(raw: unknown): LapianData | null {
  const value = record(raw);
  const meta = record(value.meta);
  if (Object.keys(meta).length === 0) return null;
  if (!Array.isArray(value.scenes) || !Array.isArray(value.shots)) return null;
  const shots: LapianShot[] = [];
  for (const rawShot of value.shots) {
    const shot = normalizeShot(rawShot);
    if (!shot) return null;
    shots.push(shot);
  }
  const scenes: LapianScene[] = [];
  for (const rawScene of value.scenes) {
    const scene = normalizeScene(rawScene);
    if (!scene) return null;
    scenes.push(scene);
  }
  const tracks = record(value.tracks);
  const fullAnalysis: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record(value.fullAnalysis))) {
    if (typeof entry === "string") fullAnalysis[key] = entry;
  }
  const characters = list(value.characters).flatMap((rawChar) => {
    const c = record(rawChar);
    if (typeof c.name !== "string") return [];
    return [
      {
        name: c.name,
        shots: num(c.shots),
        screen: num(c.screen),
        pct: num(c.pct),
        scenes: num(c.scenes),
        first: num(c.first),
      },
    ];
  });
  return {
    meta: {
      title: str(meta.title, "未命名"),
      fps: num(meta.fps, 30),
      totalDuration: num(meta.totalDuration),
      featureDuration: num(meta.featureDuration),
      subtitleSource: str(meta.subtitleSource),
      reviewedCount: num(meta.reviewedCount),
      note: str(meta.note) || undefined,
    },
    scenes,
    shots,
    tracks: {
      voice: segments(tracks.voice),
      music: segments(tracks.music),
      sfx: list(tracks.sfx).filter((n): n is number => typeof n === "number"),
    },
    fullAnalysis,
    characters,
  };
}

function normalizePrefs(raw: unknown): LapianPrefs {
  const item = record(raw);
  const view = LAPIAN_VIEWS.includes(item.view as LapianView)
    ? (item.view as LapianView)
    : DEFAULT_PREFS.view;
  const fieldMode = FIELD_MODES.includes(item.fieldMode as LapianFieldMode)
    ? (item.fieldMode as LapianFieldMode)
    : DEFAULT_PREFS.fieldMode;
  const zoom = num(item.zoom, DEFAULT_PREFS.zoom);
  return {
    view,
    zoom: zoom > 0 ? zoom : DEFAULT_PREFS.zoom,
    sceneFilter:
      typeof item.sceneFilter === "number" && Number.isFinite(item.sceneFilter)
        ? item.sceneFilter
        : "all",
    fieldMode,
    currentShotId: num(item.currentShotId, DEFAULT_PREFS.currentShotId),
  };
}

/** 宽松解析项目文件：结构不对返回 null；字段缺省补默认，不让坏数据炸页面。 */
export function parseProject(text: string | null): LapianProjectDoc | null {
  if (!text) return null;
  try {
    const raw = record(JSON.parse(text));
    if (raw.version !== 1) return null;
    const data = normalizeData(raw.data);
    if (!data) return null;
    return {
      version: 1,
      savedAt: num(raw.savedAt),
      videoPath: typeof raw.videoPath === "string" ? raw.videoPath : null,
      data,
      prefs: normalizePrefs(raw.prefs),
    };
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

/** 读项目；损坏时备份坏文件后重建（返回 note 让 UI 说明发生了什么）。无文件返回 doc=null。 */
export async function loadProject(): Promise<{ doc: LapianProjectDoc | null; note: string | null }> {
  await chain.catch(() => {});
  const path = await projectPath();
  const text = await readText(path);
  if (text === null) return { doc: null, note: null };
  const parsed = parseProject(text);
  if (parsed) return { doc: parsed, note: null };
  // 坏文件：留证据再重建，不静默覆盖
  let backedUp = true;
  try {
    await writeText(`${path}.bak`, text);
  } catch {
    backedUp = false;
  }
  return {
    doc: null,
    note: backedUp
      ? "拉片项目文件损坏：已把坏文件备份为 project.json.bak，本次从演示数据重建。可点「恢复备份」尝试找回上次内容。"
      : "拉片项目文件损坏，且备份写入也失败：坏文件仍在 project.json 原位，本次从演示数据重建；下次保存会覆盖它。",
  };
}

/**
 * 保存项目。写失败会抛出 —— 调用方必须把「保存失败」显示给用户。
 * 落盘前剥掉 base64 帧图；写入排在串行链上，不会与并发保存交错。
 */
export function saveProject(doc: LapianProjectDoc): Promise<void> {
  const write = chain.then(async () => {
    const path = await projectPath();
    const clean: LapianProjectDoc = { ...doc, version: 1, data: sanitizeData(doc.data) };
    await writeText(path, JSON.stringify(clean, null, 2));
  });
  chain = write.catch(() => {});
  return write;
}

/** 是否存在损坏备份（恢复入口的可见性用）。 */
export async function hasBackup(): Promise<boolean> {
  const path = await projectPath();
  return (await readText(`${path}.bak`)) !== null;
}

/** 读备份并解析；不存在或也损坏时抛出能照着做的错误。 */
export async function loadBackup(): Promise<LapianProjectDoc> {
  const path = await projectPath();
  const text = await readText(`${path}.bak`);
  if (text === null) throw new Error("没有备份文件（project.json.bak 不存在）");
  const parsed = parseProject(text);
  if (!parsed) throw new Error("备份文件也损坏了，无法恢复");
  return parsed;
}