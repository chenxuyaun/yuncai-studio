/**
 * 云章「智能视频剪辑台」前后端接口封装与 AI 受控改剪规划器。
 *
 * - 双端兼容：所有 `autocut_*` 命令统一走 `saiosRpc`（桌面端 Tauri IPC / 开发桥 HTTP 均可）；
 * - 工程持久化：复用 `saios_video_project_list` / `saios_video_project_save`（`kind: "autocut"`）；
 * - AI 受控改剪：把自然语言指令转为白名单 `ControlledEditAction[]`，先展示可核对 Diff 预览，
 *   用户点击「确认应用」后才经 `applyControlledEditScript` 修改时间线（可随时撤销）。
 */
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { chatComplete } from "../../lib/api-chat";
import {
  cancelRender,
  listVideos,
  renderProgress,
  revealVideo,
  type VideoEntry,
} from "../../lib/api-video";
import { isTauriEnv, saiosRpc } from "../../saios/saios-api";
import {
  applyControlledEditScript,
  formatTimecode,
  hydrateAutoCutProjectFromVideoRecord,
  serializeAutoCutProjectToVideoRecord,
  type AutoCutAnalyzeParams,
  type AutoCutAnalyzeResponse,
  type AutoCutBatchRenderResult,
  type AutoCutCapabilities,
  type AutoCutExportRatio,
  type AutoCutMediaProbe,
  type AutoCutProjectState,
  type AutoCutRenderResult,
  type AutoCutRetainedSegment,
  type AutoCutTranscriptCue,
  type AutoCutSubtitleMode,
  type AutoCutTimelineExportResult,
  type ControlledEditAction,
} from "../../core/video/autocut-engine";
import type { VideoProjectRecord } from "../../core/works/work-adapters";

export interface AutoCutTranscribeResponse {
  cues: AutoCutTranscriptCue[];
  estimatedTiming: boolean;
  model: string;
  latencyMs: number;
  audioBytes: number;
}

export interface AutoCutJevReviewItemInput {
  id: string;
  kind: string;
  start: number;
  end: number;
  reason: string;
  nearbyText: string;
}

export interface AutoCutJevReviewResponse {
  source: "jev" | "fallback" | string;
  requestedModel: string;
  returnedModel: string;
  latencyMs: number;
  decisions: Array<{
    id: string;
    decision: "safe_cut" | "needs_review" | "keep" | string;
    confidence: number;
  }>;
  note?: string | null;
}

export async function fetchAutoCutCapabilities(): Promise<AutoCutCapabilities> {
  return saiosRpc<AutoCutCapabilities>("autocut_capabilities", {});
}

export async function probeAutoCutMedia(path: string): Promise<AutoCutMediaProbe> {
  return saiosRpc<AutoCutMediaProbe>("autocut_probe_media", { path });
}

export async function analyzeAutoCutMedia(params: {
  sourcePath: string;
  analyzeParams?: Partial<AutoCutAnalyzeParams>;
  forceRefresh?: boolean;
}): Promise<AutoCutAnalyzeResponse> {
  return saiosRpc<AutoCutAnalyzeResponse>("autocut_analyze", {
    request: {
      sourcePath: params.sourcePath,
      noiseDb: params.analyzeParams?.noiseDb,
      minSilenceSec: params.analyzeParams?.minSilenceSec,
      targetGapSec: params.analyzeParams?.targetGapSec,
      padSec: params.analyzeParams?.padSec,
      detectScenes: params.analyzeParams?.detectScenes,
      sceneThreshold: params.analyzeParams?.sceneThreshold,
      forceRefresh: params.forceRefresh,
    },
  });
}

export async function transcribeAutoCutMedia(
  sourcePath: string,
): Promise<AutoCutTranscribeResponse> {
  return saiosRpc<AutoCutTranscribeResponse>("autocut_transcribe", {
    sourcePath,
  });
}

export async function reviewAutoCutWithJev(
  items: AutoCutJevReviewItemInput[],
): Promise<AutoCutJevReviewResponse> {
  return saiosRpc<AutoCutJevReviewResponse>("autocut_jev_review", {
    request: { items },
  });
}

export async function renderAutoCutVideo(params: {
  sourcePath: string;
  segments: AutoCutRetainedSegment[];
  subtitles: AutoCutTranscriptCue[];
  subtitleMode: AutoCutSubtitleMode;
  ratio: AutoCutExportRatio;
  fps?: number | null;
  outputName?: string;
  renderId?: string;
}): Promise<AutoCutRenderResult> {
  return saiosRpc<AutoCutRenderResult>("autocut_render", {
    request: {
      sourcePath: params.sourcePath,
      segments: params.segments,
      subtitles: params.subtitles.map((c) => ({
        start: c.start,
        end: c.end,
        text: c.text,
        ...(c.speaker ? { speaker: c.speaker } : {}),
      })),
      subtitleMode: params.subtitleMode,
      ratio: params.ratio,
      fps: params.fps ?? undefined,
      outputName: params.outputName,
    },
    renderId: params.renderId ?? null,
  });
}

export async function batchRenderAutoCutVideos(params: {
  sourcePath: string;
  segments: AutoCutRetainedSegment[];
  subtitles: AutoCutTranscriptCue[];
  subtitleMode: AutoCutSubtitleMode;
  ratios: AutoCutExportRatio[];
  fps?: number | null;
  outputName?: string;
}): Promise<AutoCutBatchRenderResult> {
  return saiosRpc<AutoCutBatchRenderResult>("autocut_batch_render", {
    request: {
      sourcePath: params.sourcePath,
      segments: params.segments,
      subtitles: params.subtitles.map((c) => ({
        start: c.start,
        end: c.end,
        text: c.text,
        ...(c.speaker ? { speaker: c.speaker } : {}),
      })),
      subtitleMode: params.subtitleMode,
      ratios: params.ratios,
      fps: params.fps ?? undefined,
      outputName: params.outputName,
    },
  });
}

export async function exportAutoCutNleTimeline(params: {
  sourcePath: string;
  title: string;
  format: "otio" | "premiere_xml";
  segments: AutoCutRetainedSegment[];
  sceneCuts: number[];
  subtitles: AutoCutTranscriptCue[];
  fps?: number | null;
}): Promise<AutoCutTimelineExportResult> {
  return saiosRpc<AutoCutTimelineExportResult>("autocut_export_timeline", {
    request: {
      sourcePath: params.sourcePath,
      title: params.title,
      format: params.format,
      segments: params.segments,
      sceneCuts: params.sceneCuts,
      subtitles: params.subtitles.map((c) => ({
        start: c.start,
        end: c.end,
        text: c.text,
        ...(c.speaker ? { speaker: c.speaker } : {}),
      })),
      fps: params.fps ?? undefined,
    },
  });
}

export async function listAutoCutProjects(): Promise<AutoCutProjectState[]> {
  const res = await saiosRpc<{ projects?: VideoProjectRecord[] }>("saios_video_project_list", {});
  const list = Array.isArray(res?.projects) ? res.projects : [];
  return list
    .filter((p) => p.kind === "autocut")
    .map((p) => hydrateAutoCutProjectFromVideoRecord(p));
}

export async function loadAutoCutProjectById(
  projectId: string,
): Promise<AutoCutProjectState | null> {
  const res = await saiosRpc<{ projects?: VideoProjectRecord[] }>("saios_video_project_list", {});
  const list = Array.isArray(res?.projects) ? res.projects : [];
  const matched = list.find((p) => p.id === projectId && p.kind === "autocut");
  return matched ? hydrateAutoCutProjectFromVideoRecord(matched) : null;
}

export async function saveAutoCutProject(
  state: AutoCutProjectState,
): Promise<{ savedState: AutoCutProjectState; projects: AutoCutProjectState[] }> {
  const record = serializeAutoCutProjectToVideoRecord(state);
  const res = await saiosRpc<{
    savedId?: string;
    project?: VideoProjectRecord;
    projects?: VideoProjectRecord[];
  }>("saios_video_project_save", {
    project: record,
  });
  const list = Array.isArray(res?.projects) ? res.projects : [];
  const resolvedId = res?.savedId?.trim() || res?.project?.id?.trim() || state.projectId?.trim() || "";
  if (!resolvedId) {
    throw new Error("保存失败：后端未返回工程 ID，已保留本地草稿");
  }
  const matched =
    (res?.project && res.project.id === resolvedId ? res.project : undefined) ??
    list.find((p) => p.id === resolvedId);
  if (!matched) {
    throw new Error(`保存回读失败：未找到工程 ${resolvedId}，已保留本地草稿`);
  }
  const savedState = hydrateAutoCutProjectFromVideoRecord(matched);
  const projects = list
    .filter((p) => p.kind === "autocut")
    .map((p) => hydrateAutoCutProjectFromVideoRecord(p));
  return { savedState, projects };
}

export async function listLibraryVideoFiles(): Promise<VideoEntry[]> {
  if (isTauriEnv()) {
    return listVideos();
  }
  try {
    return await saiosRpc<VideoEntry[]>("list_videos", {});
  } catch {
    return [];
  }
}

export async function pollAutoCutProgress(renderId: string): Promise<[number, number] | null> {
  return renderProgress(renderId);
}

export async function cancelAutoCutRender(renderId: string): Promise<boolean> {
  return cancelRender(renderId);
}

export async function revealAutoCutOutput(path: string): Promise<void> {
  return revealVideo(path);
}

export async function pickAutoCutVideoFile(): Promise<string | null> {
  if (!isTauriEnv()) return null;
  const picked = await openDialog({
    multiple: false,
    filters: [
      {
        name: "视频文件",
        extensions: ["mp4", "mov", "mkv", "webm", "avi", "m4v"],
      },
    ],
  });
  return typeof picked === "string" ? picked : null;
}

export async function pickAutoCutSubtitleFile(): Promise<{
  name: string;
  content: string;
} | null> {
  if (!isTauriEnv()) return null;
  const picked = await openDialog({
    multiple: false,
    filters: [{ name: "字幕文件", extensions: ["srt", "vtt"] }],
  });
  if (typeof picked !== "string" || !picked) return null;
  const res = await saiosRpc<{ content?: string }>("read_document", { path: picked });
  const name = picked.split(/[\\/]/).pop() || picked;
  return { name, content: String(res?.content ?? "") };
}

export function computeSegmentsDurationSec(segments: readonly AutoCutRetainedSegment[]): number {
  return segments.reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0);
}

export interface AutoCutPlannedEditPreview {
  instruction: string;
  summary: string;
  actions: ControlledEditAction[];
  usedFallback: boolean;
  beforeDurationSec: number;
  afterDurationSec: number;
  beforeSegmentCount: number;
  afterSegmentCount: number;
  afterRatio: AutoCutExportRatio;
  afterSubtitleMode: AutoCutSubtitleMode;
  errors: string[];
}

function parseClockToSeconds(raw: string): number | null {
  const clean = raw.trim().replace(",", ".");
  if (/^\d+(?:\.\d+)?$/.test(clean)) {
    const val = Number(clean);
    return Number.isFinite(val) ? val : null;
  }
  const parts = clean.split(":").map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

/**
 * 确定性离线规则兜底：未配置大模型或模型返回异常时，解析明确的时间区间、去静音、画幅与字幕指令。
 */
export function buildFallbackAutoCutPlan(
  instruction: string,
  state: AutoCutProjectState,
): { summary: string; actions: ControlledEditAction[] } {
  const text = instruction.trim();
  const actions: ControlledEditAction[] = [];
  const reasons: string[] = [];

  if (/(恢复全部|保留全部|取消全部裁剪|撤销所有建议|全部保留)/.test(text)) {
    actions.push({ action: "reject_all" });
    reasons.push("恢复保留原始完整片段");
  } else if (/(静音|气口|停顿|卡壳|口水|去空|粗剪)/.test(text)) {
    if (state.suggestions.some((s) => s.kind === "remove_silence" || s.kind === "shorten_pause")) {
      actions.push({ action: "accept_all_silences" });
      reasons.push("采纳全部静音与过长停顿裁剪建议");
    }
  }

  const rangePattern =
    /(?:删掉|删除|剪掉|去掉|裁掉|移除)\s*(\d+(?::\d+)*(?:[.,]\d+)?)\s*(?:s|秒)?\s*(?:到|至|-|~|—)\s*(\d+(?::\d+)*(?:[.,]\d+)?)\s*(?:s|秒)?/gi;
  let match: RegExpExecArray | null;
  while ((match = rangePattern.exec(text)) !== null) {
    const start = parseClockToSeconds(match[1]);
    const end = parseClockToSeconds(match[2]);
    if (start !== null && end !== null && end > start + 0.05) {
      actions.push({ action: "cut_range", start, end });
      reasons.push(`裁剪 ${formatTimecode(start)}–${formatTimecode(end)}`);
    }
  }

  if (/9\s*[:：]\s*16|竖屏|抖音|小红书|短视频/.test(text)) {
    actions.push({ action: "set_ratio", ratio: "9:16" });
    reasons.push("画幅切换为 9:16");
  } else if (/16\s*[:：]\s*9|横屏|b站|西瓜/i.test(text)) {
    actions.push({ action: "set_ratio", ratio: "16:9" });
    reasons.push("画幅切换为 16:9");
  } else if (/1\s*[:：]\s*1|方屏|正方形/.test(text)) {
    actions.push({ action: "set_ratio", ratio: "1:1" });
    reasons.push("画幅切换为 1:1");
  } else if (/原画幅|原始比例|保持原比例/.test(text)) {
    actions.push({ action: "set_ratio", ratio: "source" });
    reasons.push("画幅恢复原比例");
  }

  if (/(烧录字幕|硬字幕|字幕压进画面|开启字幕)/.test(text)) {
    actions.push({ action: "set_subtitle_mode", subtitleMode: "burn" });
    reasons.push("字幕设为烧录硬字幕");
  } else if (/(外挂字幕|导出\s*srt|srt\s*字幕)/i.test(text)) {
    actions.push({ action: "set_subtitle_mode", subtitleMode: "sidecar" });
    reasons.push("字幕设为外挂 .srt");
  } else if (/(关闭字幕|不要字幕|无字幕|去掉字幕)/.test(text)) {
    actions.push({ action: "set_subtitle_mode", subtitleMode: "none" });
    reasons.push("关闭字幕导出");
  }

  return {
    summary: reasons.length > 0 ? reasons.join("；") : "未识别到明确的受控剪辑指令",
    actions,
  };
}

export function parseAutoCutAiPlan(
  rawText: string,
): { summary: string; actions: ControlledEditAction[] } | null {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const startIdx = cleaned.indexOf("{");
  const endIdx = cleaned.lastIndexOf("}");
  const slice =
    startIdx >= 0 && endIdx > startIdx ? cleaned.slice(startIdx, endIdx + 1) : cleaned;
  if (!slice) return null;
  try {
    const parsed = JSON.parse(slice) as {
      summary?: unknown;
      actions?: unknown;
    };
    if (!parsed || !Array.isArray(parsed.actions)) return null;
    const actions = parsed.actions.filter(
      (item): item is ControlledEditAction =>
        Boolean(item) && typeof item === "object" && typeof (item as ControlledEditAction).action === "string",
    );
    if (actions.length === 0) return null;
    return {
      summary: typeof parsed.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : "AI 规划的受控剪辑方案",
      actions,
    };
  } catch {
    return null;
  }
}

export async function planAutoCutControlledEdit(
  instruction: string,
  state: AutoCutProjectState,
  llmCall?: (prompt: string, system: string) => Promise<string | null>,
): Promise<AutoCutPlannedEditPreview> {
  const cleanInstruction = instruction.trim();
  const beforeDurationSec = computeSegmentsDurationSec(state.segments);
  const beforeSegmentCount = state.segments.length;

  let planned: { summary: string; actions: ControlledEditAction[] } | null = null;
  let usedFallback = false;

  const silenceSummary = state.suggestions
    .slice(0, 12)
    .map(
      (s) =>
        `${s.kind}(${s.start.toFixed(2)}s-${s.end.toFixed(2)}s, ${s.reason})`,
    )
    .join("; ");
  const transcriptSummary = state.transcript
    .slice(0, 18)
    .map((c) => `[${c.start.toFixed(2)}-${c.end.toFixed(2)}] ${c.text}`)
    .join("\n");

  const systemPrompt = [
    "你是云章「智能视频剪辑台」的受控剪辑规划器。",
    "只能输出合法单行 JSON：{\"summary\":\"一句话中文说明\",\"actions\":[...]}，禁止输出多余解释或代码块。",
    "actions 数组仅允许以下 5 种白名单动作：",
    "1) {\"action\":\"accept_all_silences\"}",
    "2) {\"action\":\"reject_all\"}",
    "3) {\"action\":\"cut_range\",\"start\":12.5,\"end\":16.0}",
    "4) {\"action\":\"set_subtitle_mode\",\"subtitleMode\":\"none|sidecar|burn\"}",
    "5) {\"action\":\"set_ratio\",\"ratio\":\"source|16:9|9:16|1:1\"}",
  ].join("\n");

  const userPrompt = [
    `素材总时长：${(state.probe?.durationSec ?? 0).toFixed(2)}s，当前保留 ${beforeSegmentCount} 段（共 ${beforeDurationSec.toFixed(2)}s），当前比例 ${state.ratio}，字幕模式 ${state.subtitleMode}。`,
    silenceSummary ? `已检出静音/停顿建议（部分）：${silenceSummary}` : "当前暂无静音/停顿建议。",
    transcriptSummary ? `台词时间码摘录：\n${transcriptSummary}` : "当前暂无台词字幕。",
    `用户剪辑指令：${cleanInstruction}`,
  ].join("\n\n");

  try {
    const raw = llmCall
      ? await llmCall(userPrompt, systemPrompt)
      : (await chatComplete(userPrompt, systemPrompt, { tier: "fast", temperature: 0.1 }))?.text ?? null;
    if (raw) {
      planned = parseAutoCutAiPlan(raw);
    }
  } catch {
    planned = null;
  }

  if (!planned) {
    planned = buildFallbackAutoCutPlan(cleanInstruction, state);
    usedFallback = true;
  }

  if (planned.actions.length === 0) {
    return {
      instruction: cleanInstruction,
      summary: planned.summary,
      actions: [],
      usedFallback,
      beforeDurationSec,
      afterDurationSec: beforeDurationSec,
      beforeSegmentCount,
      afterSegmentCount: beforeSegmentCount,
      afterRatio: state.ratio,
      afterSubtitleMode: state.subtitleMode,
      errors: ["未能生成可执行动作，请描述更具体（如：去静音、删掉 12.5-15.0 秒、改 9:16 竖屏、开启烧录字幕）"],
    };
  }

  const dryRun = applyControlledEditScript(
    state,
    JSON.stringify({ actions: planned.actions }),
  );
  return {
    instruction: cleanInstruction,
    summary: planned.summary,
    actions: planned.actions,
    usedFallback,
    beforeDurationSec,
    afterDurationSec: computeSegmentsDurationSec(dryRun.nextState.segments),
    beforeSegmentCount,
    afterSegmentCount: dryRun.nextState.segments.length,
    afterRatio: dryRun.nextState.ratio,
    afterSubtitleMode: dryRun.nextState.subtitleMode,
    errors: dryRun.errors,
  };
}
