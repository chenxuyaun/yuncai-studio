import { useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** 真网页地址：http(s)/data/blob/asset 协议，或本应用自己的 /api 代理路径。 */
function looksLikeWebUrl(s: string): boolean {
  return /^(https?:\/\/|data:|blob:|asset:)/i.test(s) || s.startsWith("/api/");
}

/** 应用内置静态素材：public/home 下的单段文件名（"/home/castle.webp" 这类）。 */
function looksLikeAppStaticAsset(s: string): boolean {
  return /^\/home\/[^/\\]+\.[a-zA-Z0-9]+$/.test(s);
}

export function saiosAssetUrl(filePath?: string | null): string {
  if (!filePath) return "";
  const trimmed = filePath.trim();
  if (!trimmed) return "";
  // 问题 20：先分清三种字符串，不再把所有 "/" 开头的都当网页路径。
  // - 网页 URL / 应用静态素材（/home/单段文件名）→ 原样返回；
  // - 本地磁盘资产（Windows 盘符/UNC，或 /Users/…、/home/<多段>/… 这类
  //   POSIX 绝对路径 —— 之前会被误当成网页路径请求到不存在的路由）→
  //   走 Tauri asset 协议或 /api/saios/asset 代理。
  if (looksLikeWebUrl(trimmed) || looksLikeAppStaticAsset(trimmed)) {
    return trimmed;
  }
  // 其余一律按本地资产处理：Windows 盘符/UNC、POSIX 绝对路径（/Users/…、
  // /home/user/…）与数据根相对路径都走资产协议或代理，由后端做安全校验。
  if (isTauriEnv()) {
    try {
      return convertFileSrc(trimmed);
    } catch {
      return `/api/saios/asset?path=${encodeURIComponent(trimmed)}`;
    }
  }
  return `/api/saios/asset?path=${encodeURIComponent(trimmed)}`;
}

export class SaiosRpcError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code = "RPC_ERROR", status = 400) {
    super(message);
    this.name = "SaiosRpcError";
    this.code = code;
    this.status = status;
  }
}

export function parseRpcErrorString(raw: string): { code: string; message: string } {
  const idx = raw.indexOf("::");
  if (idx > 0) {
    return {
      code: raw.slice(0, idx).trim() || "RPC_ERROR",
      message: raw.slice(idx + 2).trim() || raw,
    };
  }
  return { code: "RPC_ERROR", message: raw };
}

export function rpcResponseParseError(status: number): SaiosRpcError {
  if (status === 502 || status === 503) {
    return new SaiosRpcError(
      "云章本地后端暂不可用，请检查后端服务是否已启动，然后重试。",
      "BACKEND_UNAVAILABLE",
      status,
    );
  }
  if (status === 504) {
    return new SaiosRpcError(
      "云章本地后端响应超时，请稍后重试。",
      "BACKEND_TIMEOUT",
      status,
    );
  }
  return new SaiosRpcError(`后端响应解析失败 (HTTP ${status})`, "RESPONSE_PARSE_ERROR", status);
}

/** DEV-only 首屏 RPC 记录：真实窗口验收时读取 window.__YC_RPC.calls。生产为空数组，零开销。 */
export interface SaiosRpcCall {
  method: string;
  /** 自页面导航起的毫秒。 */
  at: number;
  ms?: number;
  ok: boolean;
}
const rpcLogEnabled = (() => {
  try {
    return Boolean((import.meta as { env?: { DEV?: boolean } | undefined })?.env?.DEV);
  } catch {
    return false;
  }
})();
export const saiosRpcLog: { calls: SaiosRpcCall[] } = { calls: [] };

export async function saiosRpc<T>(
  method: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const rpcStart = rpcLogEnabled ? performance.now() : 0;
  if (isTauriEnv()) {
    try {
      const data = await invoke<T>(method, args ?? {});
      if (rpcLogEnabled) {
        saiosRpcLog.calls.push({ method, at: Math.round(performance.now()), ms: Math.round(performance.now() - rpcStart), ok: true });
      }
      return data;
    } catch (e) {
      if (rpcLogEnabled) {
        saiosRpcLog.calls.push({ method, at: Math.round(performance.now()), ms: Math.round(performance.now() - rpcStart), ok: false });
      }
      const raw = e instanceof Error ? e.message : String(e);
      const parsed = parseRpcErrorString(raw);
      throw new SaiosRpcError(parsed.message, parsed.code, 400);
    }
  }
  const resp = await fetch(`/api/saios/rpc/${encodeURIComponent(method)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args ?? {}),
  });
  let json: { ok?: boolean; data?: T; error?: string; code?: string } = {};
  try {
    json = (await resp.json()) as { ok?: boolean; data?: T; error?: string; code?: string };
  } catch {
    throw rpcResponseParseError(resp.status);
  }
  if (!resp.ok || !json.ok) {
    const parsed = parseRpcErrorString(json.error || `请求失败 (HTTP ${resp.status})`);
    throw new SaiosRpcError(parsed.message, json.code || parsed.code, resp.status);
  }
  return json.data as T;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

export function formatCompactCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(Math.round(count));
}

export function formatUnixTime(ts: number): string {
  if (!ts) return "—";
  const ms = ts > 1_000_000_000_000 ? ts : ts * 1000;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 创作趋势的一天：day 是本地日期字符串（YYYY-MM-DD），count 是当天真实成图条数。 */
export interface HistoryTrendDay {
  day: string;
  count: number;
}

/** 后端 history_trend 的返回：按天升序的真实计数；缺天 = 当天 0 张。 */
export interface HistoryTrend {
  days: number;
  total: number;
  daily: HistoryTrendDay[];
}

/** 最近 `days` 天每天的真实成图条数（SQLite 按历史记录的 created_at 聚合）。 */
export async function fetchHistoryTrend(days: number): Promise<HistoryTrend> {
  return saiosRpc<HistoryTrend>("history_trend", { days });
}

// ── 系统 & DSH 运行时 ───────────────────────────────────────────────────

export interface DshRuntimeStatus {
  dshHome: string;
  dshHomeExists: boolean;
  runtimeExe: string | null;
  pythonExe: string | null;
  magpieOnline: boolean;
  magpieUrl: string;
  magpieHasKey: boolean;
  bridgeOnline: boolean;
  bridgeUrl: string;
  dshWebOnline: boolean;
  dshWebUrl: string;
  gatewayProxyOnline: boolean;
  skillsCount: number;
  sessionsCount: number;
  dshModelsCount: number;
}

export interface SystemMetrics {
  cpuPercent: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  memoryPercent: number;
  diskUsedBytes: number;
  diskTotalBytes: number;
  diskPercent: number;
  os: string;
  arch: string;
  dsh: DshRuntimeStatus;
  inferenceCalls: number;
  inferenceTokens: number;
  timestamp: number;
}

export interface DshSkillEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  source: string;
  path: string;
  enabled: boolean;
  chars: number;
  preview: string;
}

export interface DshSessionEntry {
  id: string;
  workspaceSlug: string;
  workspaceName: string;
  modifiedAt: number;
  bytes: number;
  format: string;
}

export interface RouterModelRow {
  id: string;
  name: string;
  providerId: string;
  providerName: string;
  baseUrl: string;
  kind: string;
  contextWindow: number;
  supportsReasoning: boolean;
  hasKey: boolean;
  online: boolean;
  calls: number;
  failures: number;
  avgLatencyMs: number;
  lastLatencyMs: number;
  totalTokens: number;
  costHint: string;
  source: string;
}

export interface ModelRouterOverview {
  models: RouterModelRow[];
  router: {
    strategy: string;
    primaryModel: string;
    fallbackChain: string[];
  };
  magpieOnline: boolean;
  magpieUrl: string;
  totals: {
    calls: number;
    failures: number;
    tokens: number;
    successRate: number;
  };
}

export interface McpGovernanceData {
  summary: {
    totalTools: number;
    enabledTools: number;
    highRiskTools: number;
    writeOrExecTools: number;
    totalIntercepted: number;
    healedSuccess: number;
    healedFailed: number;
    estimatedTokensSaved: number;
    updatedAt: number;
  };
  tools: {
    name: string;
    server: string;
    status: "enabled" | "disabled";
    enabled: boolean;
    type: string;
    riskLevel: "low" | "medium" | "high";
    calls: number;
    lastUsed: number;
  }[];
  recentEvents: {
    id: string;
    time: number;
    toolName: string;
    category: string;
    wasHealed: boolean;
    status: string;
  }[];
}

// ── 创作工作台类型 ─────────────────────────────────────────────────────

export interface DialogueEditTarget {
  messageId: string;
  mediaId: string;
  kind: "image" | "video" | string;
  index: number;
  label: string;
  filePath?: string | null;
  revision: number;
  updatedAt: number;
}

export interface DialogueNovelTarget {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  updatedAt: number;
}

export interface NovelContinueBranch {
  id: string;
  tag: string;
  hook: string;
  summary: string;
  prose: string;
}

export interface DeconstructSegment {
  stage: string;
  title: string;
  function: string;
  beatSummary: string;
}

export interface NovelDeconstructTemplate {
  id: string;
  name: string;
  sourceKind: "novel" | "script" | string;
  genre: string;
  coreHook: string;
  pacingCurve: string;
  characterArchetypes: string[];
  worldRulesPattern: string[];
  chapterBeatTemplate: string[];
  styleFingerprint: string[];
  chapterBreakdown: DeconstructSegment[];
  sourceCharCount: number;
  createdAt: number;
}

export interface NovelScriptDialogueLine {
  speaker: string;
  line: string;
  emotion: string;
}

export interface NovelScriptScene {
  sceneNo: number;
  location: string;
  timeOfDay: string;
  characters: string[];
  action: string;
  dialogue: NovelScriptDialogueLine[];
  narration: string;
  cameraShot: string;
  durationSecs: number;
  imagePrompt: string;
  videoPrompt: string;
}

export interface NovelScriptStoryboard {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  title: string;
  targetDurationSecs: number;
  scenes: NovelScriptScene[];
  usedContextSources: string[];
  createdAt: number;
}

export interface NovelBookProposalPayload {
  title?: string;
  genre?: string;
  summary?: string;
  worldRules?: Array<{ category?: string; title?: string; content?: string }>;
  characters?: Array<{
    name?: string;
    role?: string;
    desire?: string;
    fear?: string;
    belief?: string;
    secret?: string;
    currentState?: string;
    knowledgeBoundary?: string;
  }>;
  styleRules?: string[];
  chapters?: Array<{
    title?: string;
    pov?: string;
    outline?: string;
    sceneBeats?: string[];
  }>;
}

export type DialogueNovelCard =
  | {
      kind: "book_proposal";
      status?: string;
      committed?: boolean;
      bookId?: string;
      chapterId?: string;
      proposal: NovelBookProposalPayload;
    }
  | {
      kind: "chapter_draft";
      mode: string;
      applyMode?: "replace" | "append" | string;
      bookId: string;
      bookTitle: string;
      chapterId: string;
      chapterTitle: string;
      instruction?: string;
      previousContent?: string;
      proposedContent: string;
      usedContextSources?: string[];
      adopted?: boolean;
      adoptedApplyMode?: string;
    }
  | {
      kind: "continue_branches";
      bookId: string;
      bookTitle: string;
      chapterId: string;
      chapterTitle: string;
      branches: NovelContinueBranch[];
      adoptedBranchId?: string | null;
      usedContextSources?: string[];
    }
  | {
      kind: "deconstruct_report";
      template: NovelDeconstructTemplate;
    }
  | {
      kind: "script_storyboard";
      storyboard: NovelScriptStoryboard;
    };

export interface DialogueMediaCandidate {
  messageId: string;
  mediaId: string;
  kind: "image" | "video" | string;
  index: number;
  batchNo: number;
  label: string;
  filePath?: string | null;
  status: string;
  fileMissing: boolean;
}

export interface DialogueMediaItem {
  id: string;
  index: number;
  kind: "image" | "video" | string;
  status: "pending" | "running" | "done" | "failed" | "cancelled" | "reconcile_pending" | "download_failed" | string;
  filePath?: string | null;
  prompt: string;
  ratio: string;
  longEdge: number;
  sourceImagePath?: string | null;
  sourceLabel?: string | null;
  sourceMessageId?: string | null;
  sourceMediaId?: string | null;
  editInstruction?: string | null;
  batchNo?: number;
  initiatedTargetRevision?: number;
  upstreamJobId?: string | null;
  providerLabel?: string | null;
  durationSecs?: number | null;
  progress?: number | null;
  mimeType?: string | null;
  cancelState?: "cancel_requested" | "unsupported" | "cancelled" | string | null;
  generationMode?: "i2v" | "i2v_redo" | "v2v" | string | null;
  fileMissing?: boolean;
  error?: string | null;
}

export interface DialogueMessage {
  id: string;
  role: "user" | "assistant" | string;
  content: string;
  reasoning?: string;
  model: string;
  botId?: string | null;
  latencyMs: number;
  totalTokens: number;
  createdAt: number;
  runId?: string;
  intent?: string;
  deliveryStatus?: string;
  idempotencyKey?: string;
  attachedImages?: string[];
  media?: DialogueMediaItem[];
  novelCard?: DialogueNovelCard | null;
  citations?: DialogueCitation[];
  plan?: DialoguePlan;
  toolCalls?: DialogueToolCallRecord[];
  pendingApproval?: DialogueApprovalTicket;
  artifacts?: DialogueArtifactRef[];
}

export interface DialogueCitation {
  sourceType: string;
  sourceId: string;
  title: string;
  location: string;
  projectId?: string | null;
  workKey?: string | null;
  externalJobId?: string | null;
  targetPage: string;
  excerpt: string;
  /** 对象级定位（A）：章/修订稿/图层/镜头/分格。 */
  objectKind?: string | null;
  objectId?: string | null;
  objectParentId?: string | null;
  objectLabel?: string | null;
}

export interface DialoguePlanStep {
  stepId: string;
  title: string;
  toolName: string;
  status: string;
  detail: string;
}

export interface DialoguePlan {
  intent: string;
  summary: string;
  contextRefs: string[];
  estimatedImpact: string;
  steps: DialoguePlanStep[];
}

export interface DialogueToolCallRecord {
  callId: string;
  toolName: string;
  readOnly: boolean;
  argsDigest: string;
  status: string;
  durationMs: number;
  summary: string;
  error?: string;
}

export interface DialogueApprovalTicket {
  ticketId: string;
  runId: string;
  threadId: string;
  toolName: string;
  projectId: string;
  workKey: string;
  argsDigest: string;
  targetSummary: string;
  diffPreview: string;
  baseVersion: string;
  estimatedCost: string;
  expiresAt: number;
  createdAt: number;
  status: "pending" | "approved" | "denied" | "consumed" | "expired" | string;
}

export interface DialogueArtifactRef {
  workKey: string;
  projectId?: string | null;
  medium: string;
  id: string;
  title: string;
  targetPage: string;
  versionToken: string;
  filePath?: string | null;
  saved: boolean;
  reopenable: boolean;
  adopted: boolean;
}

export interface DialogueScopedWork {
  workKey: string;
  id: string;
  projectId?: string | null;
  medium: string;
  title: string;
  subtitle: string;
  targetPage: string;
  updatedAt: number;
  versionToken: string;
  reopenable: boolean;
}

export interface DialogueContextOverview {
  projects: { projectId: string; name: string; createdAt: number; updatedAt: number }[];
  scopedWorks: DialogueScopedWork[];
  tools: {
    name: string;
    title: string;
    description: string;
    mediaScope: string;
    readOnly: boolean;
    executor?: "write" | "readonly" | "handoff";
    costHint: string;
    cancellable: boolean;
    requiresApproval: boolean;
  }[];
}

export interface DialogueTaskStep {
  id: string;
  title: string;
  status: string;
  startedAt?: number | null;
  finishedAt?: number | null;
  detail?: string | null;
  output?: unknown;
  error?: string | null;
  attempts: number;
}

export interface DialogueTaskPreview {
  shots?: { shots?: Array<Record<string, string | number>> };
  shotCount?: number;
  mode?: string;
  bookId?: string;
  chapterId?: string;
  chapterTitle?: string;
  before?: string;
  after?: string;
  changes?: Array<Record<string, unknown>>;
  conflicts?: Array<Record<string, unknown>>;
  revisionId?: string;
  resultTitle?: string;
  scriptText?: string;
  revisionSummary?: string;
  resultHash?: string;
  [key: string]: unknown;
}

export interface DialogueTask {
  taskId: string;
  kind: string;
  projectId: string;
  workKey: string;
  sourceTitle: string;
  sourceScript?: string;
  sourceHash: string;
  status: string;
  steps: DialogueTaskStep[];
  shots?: { shots?: Array<Record<string, string | number>> } | null;
  shotCount?: number;
  bookId?: string;
  chapterId?: string;
  chapterTitle?: string;
  checkOnly?: boolean;
  conflicts?: unknown;
  revision?: unknown;
  novelRevisionId?: string | null;
  continuity?: unknown;
  revisionRounds: number;
  preview?: DialogueTaskPreview | null;
  previewHash?: string | null;
  resultWorkId: string;
  resultTitle: string;
  ticketId?: string | null;
  savedVersion?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface DialogueRunRecord {
  runId: string;
  threadId: string;
  messageId: string;
  projectId?: string | null;
  workKey?: string | null;
  externalJobId?: string | null;
  botId?: string | null;
  handoffParentRunId?: string | null;
  handoffDepth?: number;
  intent: string;
  status: string;
  checkpoints: string[];
  nextActions: string[];
  error?: string | null;
  task?: DialogueTask | null;
  trace: {
    model: string;
    promptSummary: string;
    totalTokens: number;
    durationMs: number;
    approvalDecision?: string | null;
    artifactIds: string[];
  };
  createdAt: number;
  updatedAt: number;
}

export interface DialogueMemoryItem {
  id: string;
  projectId: string;
  scope: string;
  category: string;
  content: string;
  confidence: number;
  confirmed: boolean;
  updatedAt: number;
}

export interface DialogueThread {
  id: string;
  title: string;
  model: string;
  skillId?: string | null;
  agentId?: string | null;
  routedBotId?: string | null;
  handoffParentRunId?: string | null;
  handoffFromBotId?: string | null;
  handoffDepth?: number;
  projectId?: string | null;
  workKey?: string | null;
  externalJobId?: string | null;
  activeEditTarget?: DialogueEditTarget | null;
  activeNovelTarget?: DialogueNovelTarget | null;
  targetRevision?: number;
  updatedAt: number;
  messages: DialogueMessage[];
}

export interface AgentBotProfile {
  id: string;
  name: string;
  description: string;
  instructions: string;
  routingKeywords: string[];
  model?: string | null;
  skillId?: string | null;
  allowedWorkflows?: string[];
  allowedDialogueTools?: string[] | null;
  allowedDshTools?: string[];
  enabled: boolean;
  updatedAt: number;
}

export interface DshToolEntry {
  name: string;
  title: string;
  workspaceOnly: true;
}

export interface AgentBotHandoffResponse {
  alreadyDispatched: boolean;
  parentRunId: string;
  parentThreadId: string;
  targetBotId: string;
  targetThreadId: string;
  childRunId?: string | null;
  streamId?: string | null;
}

export interface AgentBotHandoffStatus {
  status: "missing" | "not_started" | "running" | "completed" | "failed" | "cancelled" | "awaiting_approval" | "pending" | "interrupted";
  targetThreadId?: string;
  targetBotId?: string | null;
  childRunId?: string | null;
}

export interface DialoguePendingImageJob {
  jobId: string;
  threadId: string;
  runId?: string | null;
  projectId: string;
  workKey?: string | null;
  kind?: string | null;
  targetId?: string | null;
  outputType?: string | null;
  createdAt?: number | null;
  status: string;
  readyToApply: boolean;
  message?: string | null;
}

export interface DialoguePendingImageJobsResponse {
  threadId: string;
  projectId: string;
  workKey?: string | null;
  total: number;
  returned: number;
  truncated: boolean;
  readyCount: number;
  failedCount: number;
  jobs: DialoguePendingImageJob[];
  writeRequiresApproval: boolean;
}

export interface NovelRevision {
  id: string;
  label: string;
  content: string;
  createdAt: number;
}

export interface NovelCharacterTimeSlice {
  id: string;
  chapterTitle: string;
  timeLabel: string;
  stateChange: string;
  knowledgeChange: string;
}

export interface NovelWorldRule {
  id: string;
  category: string;
  title: string;
  content: string;
  sourceChapter?: string;
  sourceExcerpt?: string;
  confidence?: string;
  canonStatus?: string;
  effectiveFrom?: string;
  version?: number;
}

export interface NovelCharacterState {
  id: string;
  name: string;
  role: string;
  desire: string;
  fear: string;
  belief: string;
  secret: string;
  currentState: string;
  knowledgeBoundary: string;
  relationships: string;
  sourceChapter?: string;
  sourceExcerpt?: string;
  confidence?: string;
  canonStatus?: string;
  effectiveFrom?: string;
  version?: number;
  stateTimeline?: NovelCharacterTimeSlice[];
}

export interface NovelForeshadow {
  id: string;
  title: string;
  setupChapter: string;
  status: string;
  note: string;
  sourceChapter?: string;
  sourceExcerpt?: string;
  confidence?: string;
  canonStatus?: string;
  effectiveFrom?: string;
  version?: number;
}

export interface NovelTimelineEvent {
  id: string;
  timeLabel: string;
  chapterTitle: string;
  event: string;
  consequence: string;
  sourceChapter?: string;
  sourceExcerpt?: string;
  confidence?: string;
  canonStatus?: string;
  effectiveFrom?: string;
  version?: number;
}

export interface NovelChapter {
  id: string;
  title: string;
  outline: string;
  content: string;
  words: number;
  updatedAt: number;
  volume?: string;
  status?: string;
  pov?: string;
  summary?: string;
  sceneBeats?: string[];
  revisions?: NovelRevision[];
}

export type NovelCollabRole = "owner" | "editor" | "reviewer" | "viewer";

export interface NovelCollabMember {
  id: string;
  name: string;
  role: NovelCollabRole;
  color: string;
}

export interface NovelWorkflowNodeSpec {
  id: string;
  type?: string;
  position: { x: number; y: number };
  data: {
    label: string;
    mode: string;
    instruction: string;
    enabled: boolean;
  };
}

export interface NovelWorkflowEdgeSpec {
  id: string;
  source: string;
  target: string;
}

export interface NovelWorkflowGraph {
  id: string;
  name: string;
  nodes: NovelWorkflowNodeSpec[];
  edges: NovelWorkflowEdgeSpec[];
}

export interface NovelSyncMergeResult {
  books: NovelBook[];
  pulledCount: number;
  mergedCount: number;
  pushedCount: number;
  syncedAt: number;
}

/** P1-3 一键开篇：灵感卡生成结果（新书 + 第一章 id + 最新书架） */
export interface NovelQuickOpeningResult {
  book: NovelBook;
  chapterId: string;
  books: NovelBook[];
  model?: string;
  latencyMs?: number;
}

export interface NovelBook {
  id: string;
  title: string;
  genre: string;
  summary: string;
  targetWords: number;
  updatedAt: number;
  chapters: NovelChapter[];
  worldRules?: NovelWorldRule[];
  characterStates?: NovelCharacterState[];
  foreshadows?: NovelForeshadow[];
  timeline?: NovelTimelineEvent[];
  styleMemory?: string[];
  ignoredCriticKeys?: string[];
  aiStats?: {
    totalTokens: number;
    taskSuccess: number;
    taskFailed: number;
    lastModel: string;
  };
  modelRouting?: {
    creativeModel: string;
    lightModel: string;
    tokenBudget: number;
  };
  customWorkflows?: NovelWorkflowGraph[];
  collabMembers?: NovelCollabMember[];
}

export interface NovelAiAssistRequest {
  mode: string;
  bookId?: string | null;
  bookTitle: string;
  chapterTitle: string;
  outline: string;
  currentText: string;
  instruction?: string | null;
  model?: string | null;
}

export interface NovelAiAssistResponse {
  generated: string;
  model: string;
  latencyMs: number;
  totalTokens?: number;
  usedContextSources?: string[];
}

/** 统一小说运行时适配层（自动路由至 Tauri IPC 或本地 HTTP Bridge）。 */
export const novelRuntime = {
  listBooks(): Promise<{ books: NovelBook[] }> {
    return saiosRpc<{ books: NovelBook[] }>("saios_novel_list");
  },
  saveBook(book: NovelBook): Promise<{ books: NovelBook[] }> {
    return saiosRpc<{ books: NovelBook[] }>("saios_novel_save", { book });
  },
  deleteBook(id: string): Promise<{ books: NovelBook[] }> {
    return saiosRpc<{ books: NovelBook[] }>("saios_novel_delete", { id });
  },
  aiAssist(req: NovelAiAssistRequest): Promise<NovelAiAssistResponse> {
    return saiosRpc<NovelAiAssistResponse>(
      "saios_novel_ai_assist",
      req as unknown as Record<string, unknown>,
    );
  },
  syncMerge(remoteBooks: NovelBook[]): Promise<NovelSyncMergeResult> {
    return saiosRpc<NovelSyncMergeResult>("saios_novel_sync_merge", {
      remoteBooks,
    });
  },
  /** P0-2 作者高频词库：读取本地词表（按更新时间倒序） */
  userWords(): Promise<{ words: string[] }> {
    return saiosRpc<{ words: string[] }>("saios_novel_user_words");
  },
  /** P0-2 作者高频词库：新增一个词，返回最新词表 */
  addUserWord(word: string): Promise<{ words: string[] }> {
    return saiosRpc<{ words: string[] }>("saios_novel_add_user_word", { word });
  },
  /** P0-2 作者高频词库：删除一个词，返回最新词表 */
  removeUserWord(word: string): Promise<{ words: string[] }> {
    return saiosRpc<{ words: string[] }>("saios_novel_remove_user_word", { word });
  },
  /** P1-3 一键开篇：灵感卡 → 全书方案 + 第一章开篇正文，直接建书 */
  quickOpening(req: {
    inspiration?: string;
    title?: string;
    model?: string;
  }): Promise<NovelQuickOpeningResult> {
    return saiosRpc<NovelQuickOpeningResult>(
      "saios_novel_quick_opening",
      req as Record<string, unknown>,
    );
  },
};

export interface CharacterCard {
  id: string;
  name: string;
  role: string;
  archetype: string;
  personality: string;
  backstory: string;
  catchphrase: string;
  voiceId: string;
  avatarPath?: string | null;
  turnaroundPath?: string | null;
  outfitNotes?: string;
  stylePrompt?: string;
  tags: string[];
  updatedAt: number;
}

export interface ComicPanel {
  id: string;
  index: number;
  shot: string;
  description: string;
  dialogue: string;
  prompt: string;
  imagePath?: string | null;
}

export interface ComicProject {
  id: string;
  title: string;
  style: string;
  updatedAt: number;
  panels: ComicPanel[];
  sourceWorkKey?: string | null;
  sourceVersion?: string | null;
  boundCharacterId?: string | null;
}

export interface MusicSection {
  id: string;
  label: string;
  startBar: number;
  barCount: number;
}

export interface MusicTrack {
  id: string;
  title: string;
  style: string;
  mood: string;
  bpm: number;
  durationSec: number;
  tags: string[];
  lyrics: string;
  arrangement: string;
  notes: number[];
  createdAt: number;
  audioPath?: string | null;
  sections?: MusicSection[];
}

export interface KnowledgeDoc {
  id: string;
  title: string;
  category: string;
  summary: string;
  content: string;
  words: number;
  tags: string[];
  updatedAt: number;
}

export interface KnowledgeGraphData {
  nodes: {
    id: string;
    label: string;
    kind: string;
    summary: string;
  }[];
  edges: {
    source: string;
    target: string;
    relation: string;
  }[];
  stats: {
    entities: number;
    links: number;
    facts: number;
  };
}

export interface ResourcesOverviewData {
  totalItems: number;
  totalBytes: number;
  /** 本页窗口参数（问题 14 分页）。 */
  offset?: number;
  limit?: number;
  /** 过滤后的总条数（kind 过滤生效时 ≠ items.length）。 */
  filteredTotal?: number;
  /** 是否还有更多页（问题 14）。 */
  hasMore?: boolean;
  /** 各类型条目计数（问题 14：目录侧栏计数不再依赖本页 items）。 */
  kindCounts?: Record<string, number>;
  breakdown: {
    imageBytes: number;
    videoBytes: number;
    docBytes: number;
    docsCount?: number;
    promptsCount: number;
  };
  items: {
    id: string;
    name: string;
    kind: string;
    path: string;
    bytes: number;
    modifiedAt: number;
    removable: boolean;
  }[];
}

export interface AgentApprovalItem {
  id: string;
  agentId: string;
  action: string;
  risk: string;
  status: string;
  createdAt: number;
  resolvedAt?: number;
}

export interface AgentOsOverview {
  agents: {
    id: string;
    name: string;
    level: string;
    role: string;
    mission: string;
    status: string;
    supervision: string;
    paused: boolean;
    health: number;
    latencyMs: number;
    executed: number;
    approved: number;
    denied: number;
    maxActionsPerMin: number;
  }[];
  pendingApprovals: AgentApprovalItem[];
  recentApprovals?: AgentApprovalItem[];
  dshConnected: boolean;
  harnessRuns: number;
}

export interface LocalPromptItem {
  id: string;
  title: string;
  category: string;
  prompt: string;
  notes: string;
  tags: string[];
  custom?: boolean;
}

export interface LocalPromptsPayload {
  favorites: LocalPromptItem[];
  custom: LocalPromptItem[];
}

export interface JobRecord {
  id: string;
  prompt: string;
  status: string;
  message: string | null;
  resultPath: string | null;
  createdAt: string;
  ratio: string;
  longEdge: number;
  count: number;
  sourceImage: string | null;
}

export interface HistoryRecord {
  id: string;
  operation: string;
  prompt: string;
  assetPath: string;
  width: number;
  height: number;
  createdAt: string;
}

export interface VideoRecord {
  name: string;
  path: string;
  size: number;
  modifiedMs: number;
}

export function navigateSaios(page: string) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("saios:navigate", { detail: page }));
  }
}

export function storePageContext(page: string, context: Record<string, unknown>) {
  if (typeof sessionStorage !== "undefined") {
    try {
      sessionStorage.setItem(`saios:ctx:${page}`, JSON.stringify(context));
    } catch {
      /* ignore quota */
    }
  }
}

export function navigateWithContext(page: string, context: Record<string, unknown>) {
  storePageContext(page, context);
  navigateSaios(page);
}

export function consumePageContext<T extends Record<string, unknown>>(page: string): T | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const key = `saios:ctx:${page}`;
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    sessionStorage.removeItem(key);
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function downloadTextFile(filename: string, content: string, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * 导出成品文件。
 * 桌面端：写进数据根 `exports/`，返回绝对路径；WebView 下载行为不可靠，不依赖它。
 * Web 端：浏览器下载，返回 null。
 * 桌面端写入失败时回退浏览器下载并抛出原错误（调用方决定如何提示）。
 */
export async function downloadBlob(filename: string, blob: Blob): Promise<string | null> {
  if (isTauriEnv()) {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      const bytesBase64 = btoa(binary);
      return await invoke<string>("save_export_file", { filename, bytesBase64 });
    } catch (e) {
      // 桥接失败时退回浏览器下载，保证导出动作本身不因后端问题而丢内容。
      console.warn("save_export_file 失败，回退浏览器下载", e);
      browserDownloadBlob(filename, blob);
      throw e;
    }
  }
  browserDownloadBlob(filename, blob);
  return null;
}

function browserDownloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function parseAiJson<T>(raw: string): T {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  return JSON.parse(cleaned) as T;
}

/** 单个生图任务的查询结果（query_jobs RPC）。 */
export interface JobQueryItem {
  id: string;
  found: boolean;
  job?: JobRecord | null;
  note?: string | null;
}

/**
 * 按任务 ID 对账（问题 12）：query_jobs 走内存表 + 持久账本，
 * 应用重启后仍能查到上一会话的任务终态；对账结果按 ID 索引返回。
 */
export async function queryJobsByIds(ids: string[]): Promise<Map<string, JobRecord>> {
  const map = new Map<string, JobRecord>();
  if (!ids.length) return map;
  const res = await saiosRpc<JobQueryItem[]>("query_jobs", { ids });
  for (const item of res ?? []) {
    if (item?.found && item.job) map.set(item.id, item.job);
  }
  return map;
}

/** 未落定任务的挂起记录（问题 12）：页面恢复时按它续查任务终态。 */
export interface PendingJobBinding {
  jobId: string;
  /** 业务对象类型：character-avatar / character-turnaround / comic-panel。 */
  kind: "character-avatar" | "character-turnaround" | "comic-panel";
  /** 业务对象 ID（角色卡 id / 漫画项目 id）。 */
  targetId: string;
  /** 分格定位（comic-panel 用）：panels 数组里的 id。 */
  panelId?: string;
  createdAt: number;
}

const PENDING_BINDINGS_KEY = "yuncai:pending-job-bindings";

export function readPendingJobBindings(): PendingJobBinding[] {
  try {
    const raw = window.localStorage.getItem(PENDING_BINDINGS_KEY);
    const parsed = raw ? (JSON.parse(raw) as PendingJobBinding[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function savePendingJobBinding(binding: PendingJobBinding): void {
  try {
    const list = readPendingJobBindings().filter(
      (b) => !(b.jobId === binding.jobId && b.kind === binding.kind && b.targetId === binding.targetId && b.panelId === binding.panelId),
    );
    list.push(binding);
    // 只保留最近 50 条：生图频率高，避免 localStorage 无限膨胀。
    window.localStorage.setItem(
      PENDING_BINDINGS_KEY,
      JSON.stringify(list.slice(-50)),
    );
  } catch {
    /* ignore quota */
  }
}

export function removePendingJobBinding(jobId: string): void {
  try {
    const list = readPendingJobBindings().filter((b) => b.jobId !== jobId);
    window.localStorage.setItem(PENDING_BINDINGS_KEY, JSON.stringify(list));
  } catch {
    /* ignore quota */
  }
}

/**
 * 查询一个任务直到落定或超时（问题 12 改造）。
 *
 * 超时不再直接抛错丢结果：返回 `{ settled: false, jobId }`，调用方把绑定
 * 存进挂起账本（savePendingJobBinding），后续页面加载时用
 * `resumePendingJobBindings` 续查回填；轮询用 query_jobs（跨重启可查）。
 */
export async function waitForImageJob(
  jobId: string,
  timeoutMs = 90_000,
): Promise<{ settled: boolean; resultPath: string | null; jobId: string }> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const byId = await queryJobsByIds([jobId]).catch(() => new Map<string, JobRecord>());
    const hit = byId.get(jobId);
    if (hit) {
      if (hit.status === "完成" && hit.resultPath) {
        return { settled: true, resultPath: hit.resultPath, jobId };
      }
      if (hit.status === "失败" || hit.status === "已取消") {
        throw new Error(hit.message || `生图任务 ${hit.status}`);
      }
    }
    await new Promise((r) => setTimeout(r, 900));
  }
  return { settled: false, resultPath: null, jobId };
}

/**
 * 页面恢复时续查挂起的任务绑定（问题 12）：命中终态就回传给调用方回填，
 * 失败/查无的绑定清掉，仍未落定的保留等下次。
 */
export async function resumePendingJobBindings(
  apply: (binding: PendingJobBinding, resultPath: string) => Promise<void>,
  kinds?: PendingJobBinding["kind"][],
): Promise<string[]> {
  const bindings = readPendingJobBindings();
  if (!bindings.length) return [];
  const targetBindings = kinds?.length ? bindings.filter((b) => kinds.includes(b.kind)) : bindings;
  if (!targetBindings.length) return [];
  const notes: string[] = [];
  let byId = new Map<string, JobRecord>();
  try {
    byId = await queryJobsByIds(targetBindings.map((b) => b.jobId));
  } catch {
    return [];
  }
  const keep: PendingJobBinding[] = [];
  for (const b of bindings) {
    if (kinds?.length && !kinds.includes(b.kind)) {
      keep.push(b); // 保留其他工作台的挂起绑定
      continue;
    }
    const job = byId.get(b.jobId);
    if (job?.status === "完成" && job.resultPath) {
      try {
        await apply(b, job.resultPath);
        const label =
          b.kind === "comic-panel"
            ? "漫画分格"
            : b.kind === "character-turnaround"
              ? "角色三视图"
              : "角色头像";
        notes.push(`${label}已按任务账本回填`);
      } catch {
        keep.push(b); // 回填失败保留，下次再试
      }
      continue; // 已落定，从挂起账本移除
    }
    if (job && (job.status === "失败" || job.status === "已取消")) {
      continue; // 终态失败：清掉
    }
    if (!job) continue; // 后端已无此 job：清掉
    keep.push(b); // 仍未落定，继续挂起
  }
  try {
    window.localStorage.setItem(PENDING_BINDINGS_KEY, JSON.stringify(keep));
  } catch {
    /* ignore quota */
  }
  return notes;
}

/** 批量核验本地路径是否在磁盘真实存在，避免渲染已删除的历史残影路径触发 404。 */
export async function filterExistingPaths(paths: string[]): Promise<Set<string>> {
  const unique = Array.from(new Set(paths.map((p) => p.trim()).filter(Boolean)));
  if (unique.length === 0) return new Set();
  const flags = await saiosRpc<boolean[]>("path_exists", { paths: unique }).catch(() =>
    unique.map(() => false),
  );
  return new Set(unique.filter((_, idx) => Boolean(flags[idx])));
}

/** 获取经过磁盘存在性校验的历史成图（不足时自动补充本地资产库中的真实图像）。 */
export async function fetchVerifiedImageHistory(limit = 50): Promise<HistoryRecord[]> {
  const [hList, resources] = await Promise.all([
    saiosRpc<HistoryRecord[]>("list_history", { limit, offset: 0 }).catch(() => [] as HistoryRecord[]),
    saiosRpc<ResourcesOverviewData>("saios_resources_overview").catch(() => null),
  ]);
  const existing = await filterExistingPaths(hList.map((h) => h.assetPath || ""));
  const validHistory = hList.filter((h) => h.assetPath && existing.has(h.assetPath));
  const seen = new Set(validHistory.map((h) => h.assetPath));
  const diskImages: HistoryRecord[] = (resources?.items ?? [])
    .filter((it) => (it.kind === "image" || it.kind === "dsh-image") && !seen.has(it.path))
    .slice(0, 16)
    .map((it) => ({
      id: `disk-${it.id}`,
      operation: it.kind === "dsh-image" ? "DSH 成图" : "本地资产",
      prompt: it.name,
      assetPath: it.path,
      width: 1024,
      height: 1024,
      createdAt: `2026-${formatUnixTime(it.modifiedAt)}`,
    }));
  return [...validHistory, ...diskImages];
}

export function normalizeHarnessOutcomeBucket(
  outcome?: string | null,
): "running" | "done" | "failed" {
  const oc = (outcome ?? "").trim().toLowerCase();
  if (!oc || oc === "running" || oc === "queued" || oc === "pending" || oc === "in_progress") {
    return "running";
  }
  if (
    oc === "complete" ||
    oc === "completed" ||
    oc === "passed" ||
    oc === "pass" ||
    oc === "done" ||
    oc === "succeeded" ||
    oc === "success" ||
    oc === "ok"
  ) {
    return "done";
  }
  return "failed";
}

/** 延迟到首帧微任务后执行初始化加载，避免在 effect 中同步触发 setState 级联渲染；返回首轮加载状态。 */
export function useSaiosInit(loadFn: () => unknown): boolean {
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const ctrl = new AbortController();
    const id = window.setTimeout(() => {
      void Promise.resolve(loadFn()).finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    }, 0);
    return () => {
      ctrl.abort();
      window.clearTimeout(id);
    };
  }, [loadFn]);
  return loading;
}

export function applySaiosTheme(mode?: string, accent?: string) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (mode) root.dataset.saiosMode = mode;
  if (accent) {
    root.dataset.saiosAccent = accent;
    const accentColor =
      accent === "星空蓝" ? "#3b82f6" : accent === "樱花粉" ? "#ec4899" : "#6c5cff";
    root.style.setProperty("--saios-accent-custom", accentColor);
  }
}

// DEV-only：把 RPC 记录暴露给真实窗口验收（window.__YC_RPC）。
if (rpcLogEnabled && typeof window !== "undefined") {
  (window as unknown as { __YC_RPC?: typeof saiosRpcLog }).__YC_RPC = saiosRpcLog;
}

