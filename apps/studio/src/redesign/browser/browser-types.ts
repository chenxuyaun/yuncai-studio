/**
 * 云章内置浏览器与 AI 网页执行器共享类型定义。
 */

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserTabInfo {
  id: string;
  label: string;
  title: string;
  url: string;
  loading: boolean;
  detached: boolean;
}

export interface BrowserDownloadInfo {
  path: string;
  fileName: string;
  url: string;
  finishedAt: number;
  success: boolean;
}

export interface BrowserDownloadEntry {
  path: string;
  fileName: string;
  kind: "video" | "audio" | "image" | "other" | string;
  sizeBytes: number;
  modifiedMs: number;
}

export interface BrowserSniffedMediaItem {
  id: string;
  url: string;
  kind: "video" | "audio" | "image";
  title: string;
  thumbUrl?: string;
  durationLabel?: string;
  resolutionLabel?: string;
  qualityTier?: "4K" | "1080P" | "720P" | "480P" | "SD";
  lowQualityWarning?: boolean;
  formatLabel: string;
  sourceHost: string;
  localPath?: string;
  sizeBytes?: number;
}

export interface BrowserStateSnapshot {
  available: boolean;
  visible: boolean;
  detached: boolean;
  activeTabId: string | null;
  profileDir: string;
  tabs: BrowserTabInfo[];
  bounds: BrowserBounds;
  lastDownload?: BrowserDownloadInfo | null;
}

export interface BrowserElementRef {
  refId: string;
  tag: string;
  role: string;
  inputType: string;
  label: string;
  placeholder: string;
  value: string;
  href: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isFileInput: boolean;
  disabled: boolean;
}

export interface BrowserCrossOriginFrame {
  src: string;
  xNorm: number;
  yNorm: number;
  widthNorm: number;
  heightNorm: number;
}

export interface BrowserPageSnapshot {
  tabId: string;
  url: string;
  title: string;
  textSummary: string;
  hasCaptchaOrVerify: boolean;
  hasLoginPrompt: boolean;
  elements: BrowserElementRef[];
  axCount?: number;
  crossOriginFrames?: BrowserCrossOriginFrame[];
}

export interface BrowserActionRisk {
  requiresApproval: boolean;
  riskLevel: "low" | "high";
  reason: string;
}

export interface BrowserBookmark {
  id: string;
  name: string;
  url: string;
  category: string;
  builtin?: boolean;
}

export interface BrowserHandoffPayload {
  title?: string;
  body?: string;
  files?: string[];
  targetUrl?: string;
  goal?: string;
  autoRun?: boolean;
  sourceLabel?: string;
  openTab?: "agent" | "collector" | "queue" | "elements";
  nonce: string;
}

export type BrowserAgentActionType =
  | "navigate"
  | "go_back"
  | "click"
  | "hover"
  | "type"
  | "type_at"
  | "press_key"
  | "drag"
  | "upload_files"
  | "import_downloaded_sheet"
  | "extract_ops_analytics"
  | "scroll"
  | "scroll_at"
  | "wait"
  | "done"
  | "ask_human";

export interface BrowserSafetyDecision {
  decision: "regular" | "allowed" | "require_confirmation" | "blocked";
  explanation?: string;
}

export interface GeminiSafetyAckPayload {
  callName: string;
  callArgs: Record<string, unknown>;
  url: string;
  acknowledged: boolean;
}

export interface BrowserAgentAction {
  action: BrowserAgentActionType;
  refId?: string;
  /** 视觉模式坐标点击兜底：默认 0-1000 归一化坐标（coordSpace="viewport" 时为视口像素） */
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  coordSpace?: "norm1000" | "viewport";
  url?: string;
  path?: string;
  text?: string;
  clear?: boolean;
  pressEnter?: boolean;
  keys?: string[];
  files?: string[];
  deltaX?: number;
  deltaY?: number;
  steps?: number;
  safetyDecision?: BrowserSafetyDecision;
  geminiFunctionCall?: {
    name: string;
    args: Record<string, unknown>;
  };
  actions?: BrowserAgentAction[];
  thought: string;
  summary: string;
}

export type BrowserPauseReason = "approval" | "captcha_or_verify" | "login";

export interface BrowserAgentStepRecord {
  id: string;
  stepNo: number;
  action: BrowserAgentActionType;
  summary: string;
  thought: string;
  status: "done" | "paused" | "failed" | "skipped";
  detail: string;
  url: string;
  screenshotUrl?: string;
  createdAt: number;
}
