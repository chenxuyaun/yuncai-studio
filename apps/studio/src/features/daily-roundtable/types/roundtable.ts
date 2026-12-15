export type DailySourceKind = "video" | "article" | "thought";

export type ComradeAccent = "coral" | "indigo" | "emerald" | "amber" | "slate";

/** 组织研讨模式：决定发言顺序、交锋深度与系统指令 */
export type DiscussionMode = "roundtable" | "red_blue" | "five_whys" | "creator_dissect";

/** 单条发言的结构化议程角色 */
export type SpeechMoveKind =
  | "proposition"
  | "rebuttal"
  | "evidence"
  | "translation"
  | "question";

export interface ComradePersona {
  id: string;
  name: string;
  title: string;
  stance: string;
  systemDirective: string;
  accent: ComradeAccent;
  active: boolean;
}

export interface RoundtableMessage {
  id: string;
  roleType: "user" | "comrade";
  authorId: string;
  authorName: string;
  authorTitle: string;
  accent?: ComradeAccent;
  round: number;
  moveKind?: SpeechMoveKind;
  replyTo?: string;
  coreClaim?: string;
  content: string;
  model?: string;
  starred?: boolean;
  adopted?: boolean;
  createdAt: number;
}

export interface TensionClashItem {
  id: string;
  topic: string;
  sideA: string;
  sideB: string;
}

export interface VideoSceneDraftItem {
  id: string;
  title: string;
  visual: string;
  narration: string;
  durationSec: number;
}

export interface RoundtableSynthesis {
  consensus: string[];
  selectedConsensusIndices?: number[];
  clashes: TensionClashItem[];
  tensions: string[];
  unresolvedQuestions: string[];
  titleCandidates: string[];
  hook: string;
  editorialOutline: string[];
  videoAngle: string;
  videoSceneDrafts: VideoSceneDraftItem[];
  videoVisualNotes: string[];
  synthesizedAt: number;
  model?: string;
}

export interface VideoBriefAttachment {
  path: string;
  fileName: string;
  frames: string[];
  vlmSummary?: string;
  vlmModel?: string;
  analyzedAt: number;
}

export interface LinkedKnowledgeRef {
  id: string;
  title: string;
  excerpt: string;
  source: "knowledge_base" | "past_thread";
}

export interface DailyThinkingThread {
  id: string;
  dateKey: string;
  title: string;
  sourceKind: DailySourceKind;
  discussionMode: DiscussionMode;
  sourceUrl?: string;
  /** 三层结构化每日思考输入 */
  observedFacts: string;
  commentHighlights: string;
  personalTrigger: string;
  /** 兼容展示与摘要检索的合成描述 */
  triggerNote: string;
  /** 可选：本地视频实看抽帧简报 */
  videoBrief?: VideoBriefAttachment | null;
  /** 挂载参与讨论的历史思考/知识库记忆 */
  linkedMemories: LinkedKnowledgeRef[];
  /** 已沉淀进云章知识库的记录 */
  archivedKnowledgeTitle?: string;
  archivedAt?: number;
  comradeIds: string[];
  status: "draft" | "discussing" | "synthesized" | "error";
  errorMsg?: string | null;
  messages: RoundtableMessage[];
  synthesis: RoundtableSynthesis | null;
  createdAt: number;
  updatedAt: number;
}

export interface DailyRoundtableState {
  comrades: ComradePersona[];
  threads: DailyThinkingThread[];
  activeThreadId: string;
}
