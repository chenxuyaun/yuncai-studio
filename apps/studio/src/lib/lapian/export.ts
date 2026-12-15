/**
 * 拉片的导出（PRD FR-B4）。
 *
 * 口径（按源码语义）：
 * - 精简/完整 CSV 只跟随**当前场次筛选**，搜索词不影响导出行；
 * - Markdown 跟随当前场次筛选与当前字段模式，并带上场次摘要与场次分析；
 * - CSV 加 UTF-8 BOM，Excel 打开中文不乱码。
 */
import type { LapianData, LapianFieldMode, LapianShot } from "./types";
import { clock, sceneOf, timecode } from "./derive";

const ANALYSIS_KEYS = ["镜头语言", "构图分析", "剪辑分析", "台词分析", "声画关系", "叙事分析"] as const;

/** 需要导出的镜头（按场次筛选；不含搜索词）。 */
function shotsFor(data: LapianData, sceneId: number | "all"): LapianShot[] {
  return sceneId === "all" ? data.shots : data.shots.filter((shot) => shot.sceneId === sceneId);
}

function csvCell(value: string | number): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(cells: (string | number)[]): string {
  return cells.map(csvCell).join(",");
}

/** 精简 CSV：固定列 + 景别、运镜、台词、剪辑点、叙事功能。 */
export function lapianCsvSimple(data: LapianData, sceneId: number | "all"): string {
  const rows = [csvRow(["镜号", "帧", "时间码", "时长", "景别", "运镜", "台词", "剪辑点", "叙事功能"])];
  for (const shot of shotsFor(data, sceneId)) {
    rows.push(
      csvRow([
        shot.id,
        shot.thumbs.length > 0 ? shot.thumbs.length : "—",
        `${timecode(shot.in, data.meta.fps)} – ${timecode(shot.out, data.meta.fps)}`,
        `${(shot.out - shot.in).toFixed(2)}s`,
        shot.size,
        shot.movement,
        shot.lines.join(" / "),
        shot.cut,
        shot.narrative,
      ]),
    );
  }
  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

/** 完整 CSV：描述字段 + 六项分析 + 人物 + 字段来源 + 不属于本片标记（PRD FR-B4）。 */
export function lapianCsvFull(data: LapianData, sceneId: number | "all"): string {
  const header = [
    "镜号",
    "场次",
    "时间码",
    "时长",
    "景别",
    "角度",
    "运镜",
    "构图",
    "焦段感",
    "调度",
    "光和色",
    "声音",
    "台词",
    "剪辑点",
    "叙事功能",
    ...ANALYSIS_KEYS,
    "人物",
    "字段来源",
    "不属于本片",
  ];
  const rows = [csvRow(header)];
  for (const shot of shotsFor(data, sceneId)) {
    const scene = sceneOf(data, shot);
    const extra = (name: string) => shot.extra[name]?.v ?? "";
    const reviewed = Object.values(shot.extra).filter((field) => field.reviewed).length;
    rows.push(
      csvRow([
        shot.id,
        `第 ${shot.sceneId} 场`,
        `${timecode(shot.in, data.meta.fps)} – ${timecode(shot.out, data.meta.fps)}`,
        `${(shot.out - shot.in).toFixed(2)}s`,
        shot.size,
        shot.angle,
        shot.movement,
        extra("构图"),
        extra("焦段感"),
        extra("调度"),
        extra("光和色"),
        extra("声音"),
        shot.lines.join(" / "),
        shot.cut,
        shot.narrative,
        ...ANALYSIS_KEYS.map((key) => shot.analysis[key]),
        shot.characters.join(" / "),
        `看图 ${reviewed} / 自动 ${Object.keys(shot.extra).length - reviewed}`,
        scene?.notInFilm ? "是" : "否",
      ]),
    );
  }
  return `\uFEFF${rows.join("\r\n")}\r\n`;
}

/** Markdown：跟随当前场次与字段模式，带场次摘要与场次分析。 */
export function lapianMarkdown(
  data: LapianData,
  sceneId: number | "all",
  fieldMode: LapianFieldMode,
): string {
  const lines: string[] = [`# 拉片 · ${data.meta.title}`, "", `> ${data.meta.subtitleSource} · 字段模式：${fieldMode}`, ""];
  const scenes = data.scenes.filter((scene) => sceneId === "all" || scene.id === sceneId);
  for (const scene of scenes) {
    const shots = data.shots.filter((shot) => shot.sceneId === scene.id);
    lines.push(`## 第 ${scene.id} 场：${scene.title}`, "");
    lines.push(`- 时间：${clock(scene.start)}–${clock(scene.end)} · ${shots.length} 镜`);
    lines.push(`- 摘要：${scene.summary}`);
    if (scene.goal !== "—") lines.push(`- 目标：${scene.goal}`, `- 阻力：${scene.obstacle}`);
    if (scene.turningPoint !== "—") lines.push(`- 转折点：${scene.turningPoint}`, `- 价值变化：${scene.valueChange}`);
    if (scene.strategy !== "—") lines.push(`- 视听策略：${scene.strategy}`, `- 作用：${scene.role}`);
    lines.push("");
    for (const shot of shots) {
      lines.push(`### #${shot.id} ${clock(shot.in)}–${clock(shot.out)}（${(shot.out - shot.in).toFixed(2)}s）`, "");
      lines.push(`- 景别：${shot.size} · 角度：${shot.angle} · 运镜：${shot.movement}`);
      lines.push(`- 台词：${shot.lines.length > 0 ? shot.lines.join(" / ") : "—"}`);
      lines.push(`- 剪辑点：${shot.cut} · 叙事功能：${shot.narrative}`);
      if (fieldMode === "完整字段") {
        for (const name of Object.keys(shot.extra)) {
          const field = shot.extra[name];
          lines.push(`- ${name}：${field.v}${field.auto ? `（自动：${field.auto}）` : ""}`);
        }
      }
      if (fieldMode === "分析字段") {
        for (const key of ANALYSIS_KEYS) lines.push(`- ${key}：${shot.analysis[key]}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

/** 文件名带上视频名（PRD FR-B4）。 */
export function lapianFileName(data: LapianData, kind: "csv-精简" | "csv-完整" | "md"): string {
  const base = data.meta.title.replace(/\.[^.]+$/, "");
  const ext = kind === "md" ? "md" : "csv";
  return `拉片-${base}-${kind}.${ext}`;
}
