/**
 * AI Video OS v2.2 工作台路由、向导草稿与共享视图契约。
 */
import type { NleProjectState, NleRatio, VideoOsSnapshotKind } from "../nle/nle-types";

export type VideoOsRoute =
  | "dashboard"
  | "director"
  | "script"
  | "storyboard"
  | "assets"
  | "generate"
  | "timeline"
  | "world"
  | "audio"
  | "render"
  | "review"
  | "new";

export interface VideoOsCreationDraft {
  name: string;
  projectType: string;
  visualStyle: string;
  mood: string;
  ratio: NleRatio;
  duration: string;
  audience: string;
  intent: string;
  plan: [boolean, boolean, boolean, boolean];
  quality: "1080P" | "4K" | "8K";
}

export const DEFAULT_VIDEO_OS_DRAFT: VideoOsCreationDraft = {
  name: "",
  projectType: "剧情短片",
  visualStyle: "电影质感",
  mood: "史诗",
  ratio: "16:9",
  duration: "03:00",
  audience: "大众观众",
  intent: "",
  plan: [true, true, true, false],
  quality: "4K",
};

export interface VideoOsNavItem {
  id: Exclude<VideoOsRoute, "new">;
  label: string;
  group: "workspace" | "production" | "delivery";
}

export const VIDEO_OS_NAV_ITEMS: VideoOsNavItem[] = [
  { id: "dashboard", label: "项目总览", group: "workspace" },
  { id: "director", label: "AI 导演工作台", group: "workspace" },
  { id: "script", label: "创意与剧本", group: "production" },
  { id: "storyboard", label: "分镜与故事板", group: "production" },
  { id: "assets", label: "资产库", group: "production" },
  { id: "generate", label: "镜头生成", group: "production" },
  { id: "timeline", label: "时间线编辑", group: "production" },
  { id: "world", label: "作品状态引擎", group: "delivery" },
  { id: "audio", label: "声音制作", group: "delivery" },
  { id: "render", label: "制作与渲染", group: "delivery" },
  { id: "review", label: "质量审查与交付", group: "delivery" },
];

export interface VideoOsViewContext {
  state: NleProjectState;
  projects: NleProjectState[];
  shotIndex: number;
  sceneIndex: number;
  currentTime: number;
  playing: boolean;
  onSelectShot: (index: number) => void;
  onSelectScene: (index: number) => void;
  onSeekTo: (sec: number) => void;
  onTogglePlay: () => void;
  onNavigate: (route: VideoOsRoute) => void;
  onCommitState: (updater: (prev: NleProjectState) => NleProjectState, versionNote?: string) => void;
  onCreateSnapshot?: (kind: VideoOsSnapshotKind, note?: string) => void;
  onRestoreNamedSnapshot?: (snapshotId: string) => void;
  onOpenProject: (project: NleProjectState) => void;
  onOpenBrowserUrl?: (url?: string, goal?: string) => void;
  onNotify: (msg: string) => void;
  onError: (err: string) => void;
}
