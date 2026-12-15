/**
 * 拉片的派生数据（PRD §3 末尾：运行时计算，不入库）。
 *
 * 口径来自 PRD §2.2：
 * - 场数/镜数/平均/每分钟刀数 = **正片口径**（排除「不属于本片」的场）；
 * - 已复核镜数 = 全量口径；
 * - 角色出镜表不含排除素材场的镜头。
 */
import type { LapianAnalysis, LapianCharacter, LapianData, LapianScene, LapianShot } from "./types";

/** 帧码时间码 `HH:MM:SS:FF`（PRD §3：FF/30 换算秒）。 */
export function timecode(seconds: number, fps: number): string {
  const total = Math.max(0, Math.round(seconds * fps));
  const frames = total % fps;
  const totalSeconds = Math.floor(total / fps);
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    pad(Math.floor(totalSeconds / 3600)),
    pad(Math.floor(totalSeconds / 60) % 60),
    pad(totalSeconds % 60),
    pad(frames),
  ].join(":");
}

/** 播放器时间码 `MM:SS.d`。 */
export function clock(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  return `${String(minutes).padStart(2, "0")}:${rest.toFixed(1).padStart(4, "0")}`;
}

/** 正片镜头：排除「不属于本片」的场。 */
export function featureShots(data: LapianData): LapianShot[] {
  const excluded = new Set(data.scenes.filter((scene) => scene.notInFilm).map((scene) => scene.id));
  return data.shots.filter((shot) => !excluded.has(shot.sceneId));
}

export function sceneOf(data: LapianData, shot: LapianShot): LapianScene | undefined {
  return data.scenes.find((scene) => scene.id === shot.sceneId);
}

export function shotById(data: LapianData, id: number): LapianShot | undefined {
  return data.shots.find((shot) => shot.id === id);
}

/** 给定时间落在哪一镜（播放联动用；越过镜边界自动更新选中镜）。 */
export function shotAt(data: LapianData, seconds: number): LapianShot | undefined {
  return (
    data.shots.find((shot) => seconds >= shot.in && seconds < shot.out) ??
    data.shots[data.shots.length - 1]
  );
}

export interface SceneStat {
  scene: LapianScene;
  shots: number;
  avg: number;
  min: number;
  max: number;
}

/** 场次统计（FR-R2 / A.2）：5 行，含「不属于本片」那场。 */
export function sceneStats(data: LapianData): SceneStat[] {
  return data.scenes.map((scene) => {
    const shots = data.shots.filter((shot) => shot.sceneId === scene.id);
    const durations = shots.map((shot) => shot.out - shot.in);
    const total = durations.reduce((sum, value) => sum + value, 0);
    return {
      scene,
      shots: shots.length,
      avg: shots.length > 0 ? total / shots.length : 0,
      min: durations.length > 0 ? Math.min(...durations) : 0,
      max: durations.length > 0 ? Math.max(...durations) : 0,
    };
  });
}

/** 角色出镜表（FR-R3 / A.3）：不含排除素材场；占比＝出镜时长 ÷ 正片时长。 */
export function characterStats(data: LapianData): LapianCharacter[] {
  const feature = featureShots(data);
  const featureDuration = data.meta.featureDuration || 1;
  const table = new Map<string, { shots: number; screen: number; scenes: Set<number>; first: number }>();
  for (const shot of feature) {
    for (const name of shot.characters) {
      const entry = table.get(name) ?? { shots: 0, screen: 0, scenes: new Set<number>(), first: shot.in };
      entry.shots += 1;
      entry.screen += shot.out - shot.in;
      entry.scenes.add(shot.sceneId);
      entry.first = Math.min(entry.first, shot.in);
      table.set(name, entry);
    }
  }
  return [...table.entries()]
    .map(([name, entry]) => ({
      name,
      shots: entry.shots,
      screen: entry.screen,
      pct: Math.round((entry.screen / featureDuration) * 100),
      scenes: entry.scenes.size,
      first: entry.first,
    }))
    .sort((a, b) => b.screen - a.screen);
}

/** Header 统计串（§2.1 / §2.2）。 */
export function headerSummary(data: LapianData): string {
  const feature = featureShots(data);
  const scenes = data.scenes.filter((scene) => !scene.notInFilm).length;
  const duration = data.meta.featureDuration;
  const avg = feature.length > 0 ? duration / feature.length : 0;
  const cuts = duration > 0 ? feature.length / (duration / 60) : 0;
  return [
    `正片 ${clock(duration)}`,
    `${scenes} 场`,
    `${feature.length} 镜`,
    `平均 ${avg.toFixed(2)}s`,
    `每分钟 ${cuts.toFixed(1)} 刀`,
    `台词：${data.meta.subtitleSource}`,
    `已复核 ${data.meta.reviewedCount} 镜`,
  ].join(" · ");
}

export interface RhythmPoint {
  /** 秒 */
  t: number;
  /** 该时刻的「每分钟切镜数」（30 秒滑窗） */
  v: number;
}

export interface RhythmData {
  /** 柱：正片每镜的时长与入点 */
  bars: { id: number; t: number; duration: number }[];
  /** 线：30 秒滑窗的切镜频率 */
  line: RhythmPoint[];
  /** 左轴满格（柱最大值，向上取整） */
  maxShot: number;
  /** 右轴满格（线最大值，向上取整） */
  maxCut: number;
  duration: number;
}

/** 节奏曲线（FR-R1）：柱＝每镜时长；线＝30 秒滑窗的每分钟切镜数；不含排除素材场。 */
export function rhythm(data: LapianData, windowSeconds = 30): RhythmData {
  const feature = featureShots(data);
  const duration = data.meta.featureDuration;
  const bars = feature.map((shot) => ({ id: shot.id, t: shot.in, duration: shot.out - shot.in }));
  const line: RhythmPoint[] = [];
  const step = Math.max(1, Math.round(duration / 170));
  for (let t = 0; t <= duration; t += step) {
    const from = t - windowSeconds;
    const count = feature.filter((shot) => shot.in > from && shot.in <= t).length;
    line.push({ t, v: (count / windowSeconds) * 60 });
  }
  const maxShot = Math.max(1, Math.ceil(Math.max(...bars.map((bar) => bar.duration))));
  const maxCut = Math.max(1, Math.ceil(Math.max(...line.map((point) => point.v))));
  return { bars, line, maxShot, maxCut, duration };
}

// ── 拉片表：搜索 / 场次筛选 / 表头排序（P3 t3）──────────────────────────────
// 纯函数，视图只负责渲染：node 侧回归直接断言「场分组保留 + 场内排序 + 搜索口径」，
// 不在测试里重写一套规则。

/** 表头排序方向。 */
export type LapianSortDirection = "asc" | "desc";

/** 表头排序状态：列名（表头文字）+ 方向；null = 不排序（回到原镜序）。 */
export interface LapianSort {
  column: string;
  direction: LapianSortDirection;
}

/** 点表头三态：无 → 升序 → 降序 → 无；换一列从升序重新开始。 */
export function nextSort(current: LapianSort | null, column: string): LapianSort | null {
  if (!current || current.column !== column) return { column, direction: "asc" };
  return current.direction === "asc" ? { column, direction: "desc" } : null;
}

/** 文本列的「空值」：这些值永远排最后，不随方向翻到最前（没复核的字段不抢头条）。 */
const EMPTY_SORT_TEXT = new Set(["", "—", "–", "待看图复核"]);

function isEmptySortKey(key: number | string): boolean {
  return typeof key === "string" && EMPTY_SORT_TEXT.has(key.trim());
}

/**
 * 表头列的排序取值：镜号/时间码/时长/帧按数字（时间码＝入点秒），
 * 其余列按文本（景别/角度/运镜/台词/剪辑点/叙事功能，以及字段模式里的 extra / 六项分析）。
 */
export function sortKeyOf(shot: LapianShot, column: string): number | string {
  switch (column) {
    case "镜号":
      return shot.id;
    case "时间码":
      return shot.in;
    case "时长":
      return shot.out - shot.in;
    case "帧":
      return shot.thumbs.length;
    case "景别":
      return shot.size;
    case "角度":
      return shot.angle;
    case "运镜":
      return shot.movement;
    case "台词":
      return shot.lines.join(" / ");
    case "剪辑点":
      return shot.cut;
    case "叙事功能":
      return shot.narrative;
    default: {
      const extra = shot.extra[column];
      if (extra) return extra.v;
      return shot.analysis[column as keyof LapianAnalysis] ?? "";
    }
  }
}

/**
 * 场内排序：不改入参、不跨场（调用方按场分组，逐组排）；相等项保持原镜序（Array#sort 稳定）。
 * 文本列用中文排序（localeCompare zh-Hans-CN，数字感知）；空值恒排末尾。
 */
export function sortShots(shots: LapianShot[], sort: LapianSort | null): LapianShot[] {
  if (!sort) return shots;
  const sign = sort.direction === "asc" ? 1 : -1;
  return shots
    .map((shot) => ({ shot, key: sortKeyOf(shot, sort.column) }))
    .sort((a, b) => {
      const aEmpty = isEmptySortKey(a.key);
      const bEmpty = isEmptySortKey(b.key);
      if (aEmpty || bEmpty) return aEmpty === bEmpty ? 0 : aEmpty ? 1 : -1;
      const compared =
        typeof a.key === "number" && typeof b.key === "number"
          ? a.key - b.key
          : String(a.key).localeCompare(String(b.key), "zh-Hans-CN", { numeric: true });
      return compared * sign;
    })
    .map((item) => item.shot);
}

/** 搜索口径（与排序无关）：镜头字段 + 人物 + 六项分析，子串匹配，不搜场次摘要。 */
export function shotSearchText(shot: LapianShot): string {
  return [
    shot.size,
    shot.angle,
    shot.movement,
    shot.narrative,
    shot.cut,
    shot.lines.join(" "),
    shot.characters.join(" "),
    ...Object.values(shot.analysis),
  ]
    .join(" ")
    .toLowerCase();
}

/** 拉片表的一行分组：场 → 命中搜索的镜头（场次筛选 + 搜索 + 场内排序，空场丢弃）。 */
export interface LapianTableGroup {
  scene: LapianScene;
  shots: LapianShot[];
}

export function lapianTableGroups(
  data: LapianData,
  options: { sceneFilter?: number | "all"; search?: string; sort?: LapianSort | null } = {},
): LapianTableGroup[] {
  const sceneFilter = options.sceneFilter ?? "all";
  const keyword = (options.search ?? "").trim().toLowerCase();
  const sort = options.sort ?? null;
  return data.scenes
    .filter((scene) => sceneFilter === "all" || scene.id === sceneFilter)
    .map((scene) => {
      const shots = data.shots.filter((shot) => shot.sceneId === scene.id);
      const matched = keyword.length === 0 ? shots : shots.filter((shot) => shotSearchText(shot).includes(keyword));
      return { scene, shots: sortShots(matched, sort) };
    })
    .filter((group) => group.shots.length > 0);
}
