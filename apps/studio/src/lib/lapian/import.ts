/**
 * 拉片的导入（PRD §6 FR-D3 / FR-D4）。
 *
 * - SRT：解析后按「字幕中点落在哪一镜」把台词落到镜头上，并更新字幕来源；
 * - JSON：接受 §3 的逻辑 Schema；源码的 `拉片.json` 是另一套格式（字段是「值/来源/自动值」
 *   对象、顶层键名也不同），这里**明确拒绝并说明**，而不是假装能读（PRD §3.1）。
 */
import type { LapianData, LapianShot } from "./types";

export interface SrtCue {
  start: number;
  end: number;
  text: string;
}

/** 解析 SRT 时间码：`HH:MM:SS,mmm`（也容忍 `.` 与不足三位的毫秒）。 */
function parseSrtTime(value: string): number | null {
  const match = /(\d+):(\d{2}):(\d{2})[.,](\d{1,3})/.exec(value);
  if (!match) return null;
  return (
    Number(match[1]) * 3600 +
    Number(match[2]) * 60 +
    Number(match[3]) +
    Number(match[4].padEnd(3, "0")) / 1000
  );
}

/** 解析 SRT 全文（容忍 \r\n、缺序号、行内标签）。 */
export function parseSrt(text: string): SrtCue[] {
  const blocks = text.replace(/\r/g, "").split(/\n{2,}/);
  const cues: SrtCue[] = [];
  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const timeLine = lines.find((line) => line.includes("-->"));
    if (!timeLine) continue;
    const [from, to] = timeLine.split("-->");
    const start = parseSrtTime(from ?? "");
    const end = parseSrtTime(to ?? "");
    if (start === null || end === null) continue;
    const content = lines
      .filter((line) => line !== timeLine && !/^\d+$/.test(line))
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (content) cues.push({ start, end, text: content });
  }
  return cues;
}

/** 把字幕落到镜头上：字幕中点落在哪一镜就归哪一镜；该镜原本没有台词才覆盖。 */
export function applySrt(data: LapianData, cues: SrtCue[], fileName: string): LapianData {
  const shots: LapianShot[] = data.shots.map((shot) => {
    const lines = cues
      .filter((cue) => {
        const middle = (cue.start + cue.end) / 2;
        return middle >= shot.in && middle < shot.out;
      })
      .map((cue) => cue.text);
    return lines.length > 0 ? { ...shot, lines } : shot;
  });
  return {
    ...data,
    shots,
    meta: { ...data.meta, subtitleSource: `外挂字幕 ${fileName}` },
  };
}

/** 源码产物 `拉片.json` 的顶层键名（用来给出「需要适配层」的明确提示）。 */
const SOURCE_KEYS = ["镜头", "场次", "概况", "全片", "台词", "声音"];

/** 解析拉片 JSON（§3 逻辑 Schema）；形状不对时给出能照着改的错误。 */
export function parseLapianJson(text: string): LapianData {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new Error(`JSON 解析失败：${String(cause)}`);
  }
  if (typeof value !== "object" || value === null) {
    throw new Error("JSON 顶层不是一个对象");
  }
  const record = value as Record<string, unknown>;
  if (SOURCE_KEYS.some((key) => key in record)) {
    throw new Error(
      "这看起来是源码的 拉片.json（字段是「值/来源/自动值」对象、顶层键名也不同）。需要先过 PRD §3.1 的适配层，不能当同构数据直接导入。",
    );
  }
  const meta = record.meta as Record<string, unknown> | undefined;
  const scenes = record.scenes;
  const shots = record.shots;
  if (!meta || !Array.isArray(scenes) || !Array.isArray(shots)) {
    throw new Error("缺少 meta / scenes / shots —— 需要 PRD §3 的逻辑 Schema");
  }
  const badShot = (shots as unknown[]).find((shot) => {
    if (typeof shot !== "object" || shot === null) return true;
    const item = shot as Record<string, unknown>;
    return (
      typeof item.id !== "number" ||
      typeof item.sceneId !== "number" ||
      typeof item.in !== "number" ||
      typeof item.out !== "number"
    );
  });
  if (badShot) {
    throw new Error("有镜头的 id / sceneId / in / out 不是数字，无法定位时间轴");
  }
  return value as LapianData;
}
