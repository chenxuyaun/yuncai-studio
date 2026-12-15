/**
 * 拉片数据模型（对齐 PRD §3 的逻辑 Schema）。
 *
 * 与开源产物 `拉片.json` 不是同一份格式：源码用「值／来源／自动值」对象保存镜头字段，
 * 顶层键名也不同（见 PRD §3.1）。要导入源码产物得先过一层适配，不能当同构数据直接换。
 */

/** 字段来源：自动＝算法测量未复核（灰字）；看图＝人工/AI 看图复核（黑字）。 */
export type FieldSource = "auto" | "reviewed";

export interface LapianMeta {
  /** 视频文件名，Header 标题用 */
  title: string;
  fps: number;
  /** 含排除素材的总时长（秒） */
  totalDuration: number;
  /** 正片时长（排除「不属于本片」后的秒数） */
  featureDuration: number;
  subtitleSource: string;
  reviewedCount: number;
  /** 演示数据的来历说明（如实标注哪些字段是转录、哪些是按节拍补全的） */
  note?: string;
}

export interface LapianBeat {
  /** 这条节拍覆盖的镜号（可能是一个范围，如 [9, 10, 11]） */
  shots: number[];
  text: string;
}

export interface LapianScene {
  id: number;
  title: string;
  /** 秒 */
  start: number;
  end: number;
  /** 「不属于本片」的排除素材场 */
  notInFilm: boolean;
  tags: string;
  summary: string;
  valueChange: string;
  turningPoint: string;
  goal: string;
  obstacle: string;
  beats: LapianBeat[];
  strategy: string;
  role: string;
}

/** 「更多字段」里的一个字段：值 + 来源 + 可选的自动测量值（灰字）。 */
export interface LapianExtraField {
  v: string;
  reviewed?: boolean;
  auto?: string;
}

export interface LapianAnalysis {
  镜头语言: string;
  构图分析: string;
  剪辑分析: string;
  台词分析: string;
  声画关系: string;
  叙事分析: string;
}

/** 可在浏览器编辑的基础文本字段（台词 lines 是 string[]，单独一个 action）。 */
export type LapianTextField = "size" | "angle" | "movement" | "narrative" | "cut";

/** 逐字段来源的键：基础字段 + 台词 + 分析六维。
 *  extra 字段自带 reviewed 标记（LapianExtraField），不进这张 map。 */
export type LapianEditableField = LapianTextField | "lines" | keyof LapianAnalysis;

/** 上面键的运行时白名单（项目文件宽松解析用，非法键/值直接丢弃）。 */
export const LAPIAN_EDITABLE_FIELDS: readonly LapianEditableField[] = [
  "size",
  "angle",
  "movement",
  "narrative",
  "cut",
  "lines",
  "镜头语言",
  "构图分析",
  "剪辑分析",
  "台词分析",
  "声画关系",
  "叙事分析",
];

/** 逐字段来源（可选）：浏览器编辑过的字段记 reviewed（黑字/看图徽标）。
 *  旧项目文件 / 演示数据没有这张 map，未记录的字段保持原有展示口径。 */
export type LapianFieldSources = Partial<Record<LapianEditableField, FieldSource>>;

/** 旧数据/演示数据（没有 sources）时各字段的既有口径：这四个字段原本就标「看图」
 *  （人工看图复核产物）；其余字段（台词/剪辑点/分析六维）是自动测量或自动语义分析，
 *  记「自动」＝待复核 —— 不把推断当实测。 */
const LEGACY_REVIEWED_FIELDS: readonly LapianEditableField[] = ["size", "angle", "movement", "narrative"];

/** 自动分析留空的哨兵值（Rust 侧 analyze_lapian_video 写的）：值本身就是它，
 *  不管有没有 sources 都算「自动/待复核」，不冒充看图复核。 */
const PENDING_TEXT = "待看图复核";

/** 取某个可编辑字段的当前文本值（extra 字段不在其中，自带 reviewed）。 */
export function lapianFieldValue(shot: LapianShot, field: LapianEditableField): string {
  if (field === "lines") return shot.lines.join(" / ");
  if (field === "size" || field === "angle" || field === "movement" || field === "narrative" || field === "cut") {
    return shot[field];
  }
  return shot.analysis[field];
}

/** 一个字段的来源：`shot.sources` 显式记录优先；自动分析留空（待看图复核）算 auto；
 *  否则回落到旧口径。extra 字段自带 `reviewed`，不走这里。 */
export function fieldSourceOf(shot: LapianShot, field: LapianEditableField): FieldSource {
  const recorded = shot.sources?.[field];
  if (recorded) return recorded;
  if (lapianFieldValue(shot, field) === PENDING_TEXT) return "auto";
  return LEGACY_REVIEWED_FIELDS.includes(field) ? "reviewed" : "auto";
}

export interface LapianShot {
  id: number;
  sceneId: number;
  /** 入点/出点（秒） */
  in: number;
  out: number;
  /** 时长是自动测量的（显示灰「[自动]」徽标） */
  durationAuto: boolean;
  size: string;
  angle: string;
  movement: string;
  /** 灰字「自动：…」 */
  movementAuto: string;
  lines: string[];
  narrative: string;
  /** 剪辑点（拉片表的列） */
  cut: string;
  analysis: LapianAnalysis;
  extra: Record<string, LapianExtraField>;
  /** 测量依据整段（人脸/运镜/光色/入点） */
  measure: string;
  /** 关键帧缩略图（本地资源路径；演示数据里为空。持久化时只存路径，不存 base64） */
  thumbs: string[];
  /** 人物（角色出镜表用） */
  characters: string[];
  /** 用户看图复核标记（可选；旧数据/演示/自动分析产物没有此字段）。
   *  复核计数 meta.reviewedCount 随标记 ±1，切页持久化后不丢。 */
  reviewed?: boolean;
  /** 逐字段来源（可选；旧数据/演示没有此字段）：浏览器编辑过的字段记 reviewed，
   *  随项目持久化，重载后仍是黑字/看图徽标。字段编辑不动 shot.reviewed 与 meta.reviewedCount。 */
  sources?: LapianFieldSources;
}

export interface LapianSegment {
  start: number;
  end: number;
  label?: string;
}

export interface LapianTracks {
  /** 人声段 */
  voice: LapianSegment[];
  /** 配乐段 */
  music: LapianSegment[];
  /** 音效候选点（◆） */
  sfx: number[];
}

export interface LapianCharacter {
  name: string;
  shots: number;
  /** 出镜时长（秒） */
  screen: number;
  /** 占比（整数百分比） */
  pct: number;
  scenes: number;
  /** 首次出镜（秒） */
  first: number;
}

export interface LapianData {
  meta: LapianMeta;
  scenes: LapianScene[];
  shots: LapianShot[];
  tracks: LapianTracks;
  fullAnalysis: Record<string, string>;
  characters: LapianCharacter[];
}

/** 拉片表的三档字段模式（PRD FR-B1）。 */
export type LapianFieldMode = "精简字段" | "完整字段" | "分析字段";

/** 四个视图（PRD §2.1）。 */
export type LapianView = "时间轴" | "拉片表" | "场次与全片分析" | "节奏与角色";

export const LAPIAN_VIEWS: LapianView[] = ["时间轴", "拉片表", "场次与全片分析", "节奏与角色"];

export const FIELD_MODES: LapianFieldMode[] = ["精简字段", "完整字段", "分析字段"];
