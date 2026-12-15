/**
 * AI Video OS 预设工程模板工厂：
 * 内置「致敬麻枝准 · 日漫纯爱快闪」8 幕节拍工程结构（仅初始化真实剧本、卡点字幕与花字贴片，
 * 画面与配乐均待用户接入真实番剧视频/音频或由 AI 出图生成，绝不造假路径）。
 */
import {
  createEmptyNleProject,
  createTextOverlayClip,
  makeNleId,
} from "../nle/nle-engine";
import type { NleOverlayClip, NleProjectState, NleSubtitleCue, VideoOsScene } from "../nle/nle-types";

interface TributeBeatSpec {
  work: string;
  era: string;
  quote: string;
  mood: string;
  durationSec: number;
}

export const MAEDA_TRIBUTE_BEATS: TributeBeatSpec[] = [
  {
    work: "Kanon · 雪之少女",
    era: "2002 / 2006",
    quote: "奇迹，就在冬雪化开的那一瞬间",
    mood: "静谧初遇",
    durationSec: 2.5,
  },
  {
    work: "AIR · 鸟之诗",
    era: "2005",
    quote: "在那片青空的尽头，夏风仍在吹拂",
    mood: "澄澈夏风",
    durationSec: 2.5,
  },
  {
    work: "CLANNAD · 坡道樱花",
    era: "2007",
    quote: "从这一天起，枯燥的坡道有了光亮",
    mood: "温柔心动",
    durationSec: 2.5,
  },
  {
    work: "CLANNAD AS · 花田",
    era: "2008",
    quote: "能哭的地方，只有厕所和爸爸的怀里",
    mood: "催泪高峰",
    durationSec: 3.0,
  },
  {
    work: "Little Busters! · 棒球",
    era: "2012",
    quote: "即使只剩下友情与约定，也要跑完全程",
    mood: "青春群像",
    durationSec: 2.2,
  },
  {
    work: "Angel Beats! · 宝物",
    era: "2010",
    quote: "感谢你曾赋予我心跳与名字",
    mood: "高潮闪切",
    durationSec: 2.5,
  },
  {
    work: "Charlotte · 流星",
    era: "2015",
    quote: "跨过所有人的孤独，终会回到你身边",
    mood: "余韵转折",
    durationSec: 2.5,
  },
  {
    work: "Summer Pockets · 致夏天",
    era: "2025",
    quote: "谢谢你写过的所有眼泪、白羽与夏天",
    mood: "留白致敬",
    durationSec: 3.3,
  },
];

export function createMaedaAnimeFlashProject(): NleProjectState {
  const project = createEmptyNleProject("致敬麻枝准 · 日漫纯爱快闪纪念");
  project.ratio = "16:9";
  project.subtitleMode = "burn";
  project.subtitlePreset = "cinema";

  const scenes: VideoOsScene[] = [];
  const overlayTrack: NleOverlayClip[] = [];
  const subtitleTrack: NleSubtitleCue[] = [];

  let cursor = 0;
  MAEDA_TRIBUTE_BEATS.forEach((beat, idx) => {
    const start = Math.round(cursor * 100) / 100;
    const dur = beat.durationSec;
    cursor += dur;

    scenes.push({
      id: makeNleId("scene"),
      title: `${idx + 1}. ${beat.work}`,
      goal: `${beat.era} · ${beat.quote}`,
      location: "名场面剪辑区间",
      timeOfDay: beat.mood,
      mood: beat.mood,
      scriptText: `【第 ${idx + 1} 幕 · ${beat.work} (${beat.era})】\n${beat.quote}\n剪辑建议：填入 1~2 段高光名场面（flash 闪白或 zoom 推进转场）。`,
    });

    // 作品角标（左上角）
    const badge = createTextOverlayClip("badge", start, Math.max(0.8, dur - 0.1));
    badge.text = beat.work;
    badge.label = beat.work;
    badge.x = 0.24;
    badge.y = 0.12;
    overlayTrack.push(badge);

    // 底部仅保留单层台词字幕（避免与底部花字在画面下方叠字撞车）
    subtitleTrack.push({
      id: makeNleId("sub"),
      start,
      end: Math.round((start + dur) * 100) / 100,
      text: beat.quote,
    });
  });

  project.overlayTrack = overlayTrack;
  project.subtitleTrack = subtitleTrack;
  project.videoOsMeta = {
    projectType: "动漫快闪 / AMV",
    visualStyle: "日系纯爱光影",
    mood: "温柔催泪",
    creationIntent: "用麻枝准笔下八部纯爱名作的片段与名台词，剪出一支从初雪走到夏天的节奏快闪致敬短片",
    scenes,
    versions: [
      {
        id: makeNleId("ver"),
        name: "v1.0",
        text: "初始化 8 幕「麻枝准纯爱快闪」卡点花字与台词骨架",
        time: "刚刚",
      },
    ],
    comments: [],
    jobs: [],
    generated: [],
    approved: false,
    resolvedFindingIds: [],
    lockedTracks: {},
    hiddenTracks: {},
  };

  return project;
}
