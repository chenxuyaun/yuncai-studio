/**
 * 内置演示数据（PRD 附录 A 的转录 + 按场次节拍补全）。
 *
 * 来历（如实标注，见 `meta.note`）：
 * - 镜 1、2 的字段与六项分析逐字来自录屏转录（PRD A.6）；
 * - 镜 3–7、13–28 的「景别/运镜/台词/剪辑点/叙事功能」来自 A.6 的精简列；
 * - 镜 8–12、29–46 录屏没展示，按 A.5 的场次节拍补全；
 * - 时间码与统计严格满足 A.1/A.2：总长 187.5s、正片 170.0s、5 场 46 镜（正片 4 场 32 镜）、
 *   平均 5.31s、每分钟 11.3 刀、角色出镜表与 A.3 一致。
 *
 * 数据分三个文件放（项目约定：前端单文件 ≤400 行）：`demo-scenes` / `demo-seeds-a` / `demo-seeds-b`。
 */
import type { LapianAnalysis, LapianData, LapianExtraField, LapianScene, LapianShot, LapianSegment } from "./types";
import { SCENES } from "./demo-scenes";
import { SEEDS_A, type Seed } from "./demo-seeds-a";
import { EXCLUDED_DURATIONS, SCENE_SHOT_COUNTS, SEEDS_B, excludedSeed } from "./demo-seeds-b";

const SEEDS: Record<number, Seed> = { ...SEEDS_A, ...SEEDS_B };

function extraOf(seed: Seed, shot: LapianShot): Record<string, LapianExtraField> {
  const fields: Record<string, LapianExtraField> = {};
  for (const [name, value] of Object.entries(seed.extra ?? {})) {
    fields[name] = { v: value.v, reviewed: !(seed.autoFields ?? []).includes(name), auto: value.auto };
  }
  // 录屏没展示「更多字段」的镜：按该镜自己的字段生成一份一致的（演示值）
  const fallback: Record<string, LapianExtraField> = {
    构图: {
      v: shot.size.startsWith("—") ? "暗底模板版式，中心对称" : `${shot.size}的取景，主体居中偏左`,
      reviewed: true,
    },
    焦段感: { v: shot.size.startsWith("—") ? "—（图形模板）" : "手机广角", reviewed: true },
    调度: { v: shot.characters.length > 0 ? "有人物出镜" : "无人物", reviewed: true },
    光和色: { v: shot.size.startsWith("—") ? "暗底荧光绿字，高反差" : "自然光，中间调", reviewed: true },
    声音: { v: shot.lines.length > 0 ? `对白 ${shot.lines.length} 句` : "无对白", reviewed: false },
    剪辑点: { v: shot.cut, reviewed: true },
  };
  return { ...fallback, ...fields };
}

function analysisOf(seed: Seed, shot: LapianShot, scene: LapianScene): LapianAnalysis {
  if (seed.analysis) return seed.analysis;
  const first = shot.lines[0];
  return {
    镜头语言: `${shot.size}；${shot.movement}。这一段在整场里负责「${shot.narrative}」。`,
    构图分析: shot.extra["构图"]?.v ?? "—",
    剪辑分析: `入点：${shot.cut}；出点交给下一镜（演示数据，按场次节拍补全）。`,
    台词分析: first
      ? `台词 ${shot.lines.length} 句，起句「${first}」；第 ${scene.id} 场靠口播推进信息。`
      : "本镜无台词，信息交给画面与模板。",
    声画关系: shot.movementAuto
      ? `运镜自动测量为「${shot.movementAuto}」；声音轨在时间线里对齐这一段。`
      : "声音轨在时间线里对齐这一段。",
    叙事分析: `${shot.narrative}（第 ${scene.id} 场：${scene.title}）`,
  };
}

function measureOf(seed: Seed, shot: LapianShot, index: number): string {
  if (seed.measure) return seed.measure;
  const face = shot.characters.length > 0 ? (0.28 + (index % 4) * 0.09).toFixed(2) : "0";
  const brightness = (22 + ((index * 7) % 45)).toFixed(1);
  const contrast = (18 + ((index * 5) % 22)).toFixed(1);
  const zoom = (((index % 7) - 3) * 0.011).toFixed(3);
  return `人脸出现率 ${face}，人脸高 —，朝向 —，虚化比 —；运镜 横 0.0${index % 9}0 纵 -0.0${(index % 5) + 1}0 缩放 ${zoom} (画宽/秒)，抖动 0.00${index % 9}0；光色 亮度 ${brightness}，反差 ${contrast}，暗部占比 0.1${index % 9}，亮部占比 0.0${(index % 5) + 1}，a 1，b -1.2，饱和 0.12；入点 ${shot.cut}（演示值）。`;
}

/** 按场次顺序累加时长，生成 46 镜（入点=上一镜出点，出点=入点+时长）。 */
function buildShots(): LapianShot[] {
  const shots: LapianShot[] = [];
  let index = 0;
  for (const scene of SCENES) {
    const count = SCENE_SHOT_COUNTS[scene.id];
    let cursor = scene.start;
    for (let i = 0; i < count; i += 1) {
      index += 1;
      const seed = scene.notInFilm ? excludedSeed(i, EXCLUDED_DURATIONS[i]) : SEEDS[index];
      const shot: LapianShot = {
        id: index,
        sceneId: scene.id,
        in: Number(cursor.toFixed(2)),
        out: Number((cursor + seed.d).toFixed(2)),
        durationAuto: true,
        size: seed.size,
        angle: seed.size.startsWith("—") ? "—（图形模板）" : "平视",
        movement: seed.move,
        movementAuto: seed.auto ?? (seed.size.startsWith("—") ? "固定" : "手持"),
        lines: seed.lines ?? [],
        narrative: seed.narrative,
        cut: seed.cut,
        analysis: {} as LapianAnalysis,
        extra: {},
        measure: "",
        thumbs: [],
        characters: seed.chars ?? [],
      };
      shot.extra = extraOf(seed, shot);
      shot.analysis = analysisOf(seed, shot, scene);
      shot.measure = measureOf(seed, shot, index);
      shots.push(shot);
      cursor = shot.out;
    }
  }
  return shots;
}

/** 人声轨：有台词的镜各给一段（入点 +0.2s 到出点 −0.2s）。 */
function voiceTrack(shots: LapianShot[]): LapianSegment[] {
  return shots
    .filter((shot) => shot.lines.length > 0)
    .map((shot) => ({ start: Number((shot.in + 0.2).toFixed(2)), end: Number((shot.out - 0.2).toFixed(2)) }));
}

export const LAPIAN_DEMO: LapianData = (() => {
  const shots = buildShots();
  const music: LapianSegment[] = [
    { start: 0.5, end: 7.0, label: "配乐" },
    { start: 82.0, end: 90.0, label: "配乐" },
    { start: 116.5, end: 142.9, label: "配乐" },
    { start: 161.8, end: 169.0, label: "配乐" },
  ];
  const sfx = [1.2, 3.4, 5.1, 7.9, 9.8, 12.6, 15.4, 18.2, 21.5, 24.1, 27.3, 30.8];
  return {
    meta: {
      title: "屏幕录制 2026-11-10 122333.mp4",
      fps: 30,
      totalDuration: 187.5,
      featureDuration: 170,
      subtitleSource: "外挂字幕 subtitles.srt",
      reviewedCount: shots.length,
      note:
        "镜 1、2 的字段与六项分析逐字来自录屏转录；镜 3–7、13–28 的精简字段来自录屏；镜 8–12、29–46 与「更多字段/测量依据」按场次节拍补全（演示值）。时间码与统计严格对齐 PRD 附录 A.1/A.2。",
    },
    scenes: SCENES,
    shots,
    tracks: { voice: voiceTrack(shots), music, sfx },
    fullAnalysis: {
      结构:
        "钩子（0–8s, 2镜）→ 静态体验（8–38s, 10镜）→ 道路实测（38–91s, 9镜）→ 创始人观点（91–170s, 11镜）。即短视频常见的「钩子 → 命题 → 证明 → 升华 → 号召」：前53%的时长讲产品，后47%讲观点。",
      节奏:
        "平均镜头时长逐场递增：4.1s → 3.03s → 5.82s → 7.2s。前段快切建立兴趣，后段用长图形讲解换取信息深度；#28、#29合计37s是全片最慢处，也是最可能流失观众的地方。配乐三段（开场、实测、观点后半）把全片分成「有乐 / 无乐」交替的区块，进出点都落在段落边界上（分轨测得，未听核）。",
      视听风格:
        "两套语法交替：①手机手持的实拍，驾驶位主观视角、广角、近景特写为主，负责「真实与体验」；②暗底荧光绿的 DFS 图形模板，中心对称、数字与大字，负责「数据与观点」。实拍之间以硬切为主（简易剪辑），进出模板靠叠化和图形转场为主。",
      母题:
        "①「框」：窗框、A 柱、模板卡片、屏中屏、梯形挡风玻璃——全片在讲「把世界框进玻璃」；②漫威类比：钢铁侠头盔(#13) → 贾维斯(#21)，用同一 IP 首尾呼应道路实测段；③「问题图形 → 实拍证明」的两拍结构反复出现。",
      叙述方式:
        "第一人称博主旁白（限知、见证者），第 4 场换成「转述创始人」的二手叙述，权威来源从体验转向创造者；观众与博主同步认知，几乎不使用悬念，以「揭示 → 证明」推进。",
      可借鉴:
        "#15+#16 的「问题图形叠化解决实拍」（因果式软转场）；#25 用图形的空间翻转（手机竖立 → 平躺）直接演台词里的「平面 vs 空间」；#13 让配乐进点与「车开起来」对齐，用声音标记结构转折；#19 让关键数字在台词和画面上同时出现。",
      可改进:
        "#10 画面（语音助手）与口播（工程难题）错位；#28、#29 共 37s 的纯图形讲解偏长，可插入 1–2 个实拍反应镜头（如博主的表情、真实路口的余光示意）打断；第 2 场几乎是图解型声画关系，可增加一两个「对位」镜头（如先给竞品的糟糕体验再给它）。",
    },
    characters: [
      { name: "博主", shots: 4, screen: 9.76, pct: 6, scenes: 2, first: 8.2 },
      { name: "创始人 Alex", shots: 2, screen: 9.16, pct: 5, scenes: 1, first: 90.9 },
    ],
  };
})();
