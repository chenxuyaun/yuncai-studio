/**
 * 云章「自动剪辑工作台」纯逻辑核心（无 React/DOM 依赖，便于单元测试与跨模块复用）。
 *
 * 覆盖 PRD P0 核心规则：
 * - FR-01：非破坏性工程模型、快照与持久化往返（兼容 `video_projects.json`）；
 * - FR-03/FR-04：SRT/VTT 字幕解析、静音/停顿建议聚合、非破坏性保留区间推导；
 * - FR-05：文本字幕映射到成片时间线、Undo/Redo 历史栈、播放头切分；
 * - FR-06：受控声明式 JSON 剪辑脚本校验与执行（严格白名单，禁止任意脚本）；
 * - FR-07：导出前质量检查（语音截断风险、极短片段、无音轨、字幕越界、缺素材）。
 */
import type { VideoProjectRecord } from "../works/work-adapters";

export interface AutoCutMediaWarning {
  code: string;
  severity: "error" | "warn" | "info" | string;
  message: string;
  remediation: string;
}

export interface AutoCutMediaProbe {
  path: string;
  fileName: string;
  fileSize: number;
  fingerprint: string;
  durationSec: number;
  formatName: string;
  hasVideo: boolean;
  hasAudio: boolean;
  videoCodec?: string | null;
  audioCodec?: string | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  avgFps?: number | null;
  isVfr: boolean;
  rotationDeg: number;
  audioSampleRate?: number | null;
  audioChannels?: number | null;
  warnings: AutoCutMediaWarning[];
}

export interface AutoCutAnalyzeParams {
  noiseDb: number;
  minSilenceSec: number;
  targetGapSec: number;
  padSec: number;
  detectScenes: boolean;
  sceneThreshold: number;
}

export interface AutoCutSilenceInterval {
  start: number;
  end: number;
  duration: number;
}

export interface AutoCutSuggestion {
  id: string;
  kind: "remove_silence" | "shorten_pause" | "scene_cut" | string;
  start: number;
  end: number;
  cutStart?: number | null;
  cutEnd?: number | null;
  source: string;
  confidence: number;
  reason: string;
  needsReview: boolean;
  defaultAccepted: boolean;
}

export interface AutoCutRetainedSegment {
  id: string;
  start: number;
  end: number;
  label: string;
}

export interface AutoCutTranscriptCue {
  id: string;
  start: number;
  end: number;
  text: string;
  speaker?: string;
}

export interface AutoCutBatchRenderItem {
  ratio: string;
  ok: boolean;
  result?: AutoCutRenderResult | null;
  error?: string | null;
}

export interface AutoCutBatchRenderResult {
  items: AutoCutBatchRenderItem[];
  succeeded: number;
  failed: number;
}

export interface AutoCutTimelineExportResult {
  path: string;
  format: "otio" | "premiere_xml" | string;
  clipCount: number;
  markerCount: number;
  durationSec: number;
  fps: number;
  limitations: string[];
}

export interface AutoCutExecutionLog {
  step: string;
  status: string;
  durationMs: number;
  detail: string;
}

export interface AutoCutAnalyzeResponse {
  cacheKey: string;
  fromCache: boolean;
  probe: AutoCutMediaProbe;
  params: AutoCutAnalyzeParams;
  silences: AutoCutSilenceInterval[];
  sceneCuts: number[];
  suggestions: AutoCutSuggestion[];
  initialSegments: AutoCutRetainedSegment[];
  removedDurationSec: number;
  logs: AutoCutExecutionLog[];
}

export interface AutoCutCapabilities {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  speechConfigured: boolean;
  speechModel?: string | null;
  jevConfigured: boolean;
  jevEnabled: boolean;
  jevModel: string;
  jevVersionPinned: boolean;
  jevAcceptsRawMedia: boolean;
  jevImageExperimental: boolean;
}

export interface AutoCutRenderResult {
  outputPath: string;
  subtitlePath?: string | null;
  fileSize: number;
  expectedDurationSec: number;
  actualDurationSec: number;
  width: number;
  height: number;
  segmentCount: number;
  verified: boolean;
  warnings: string[];
}

export type AutoCutSubtitleMode = "none" | "sidecar" | "burn";
export type AutoCutExportRatio = "source" | "16:9" | "9:16" | "1:1";

export interface AutoCutSnapshot {
  id: string;
  label: string;
  createdAt: number;
  acceptedSuggestionIds: string[];
  segments: AutoCutRetainedSegment[];
  subtitleMode: AutoCutSubtitleMode;
  ratio: AutoCutExportRatio;
}

export interface AutoCutProjectState {
  projectId: string | null;
  title: string;
  sourcePath: string;
  sourceMissing: boolean;
  probe: AutoCutMediaProbe | null;
  cacheKey: string | null;
  fromCache: boolean;
  params: AutoCutAnalyzeParams;
  silences: AutoCutSilenceInterval[];
  sceneCuts: number[];
  suggestions: AutoCutSuggestion[];
  acceptedSuggestionIds: string[];
  /** 用户手动微调或切分后的保留片段（非破坏性，不改动原素材）。 */
  segments: AutoCutRetainedSegment[];
  /** 是否已手工微调过时间线（提示“重置为建议结果”）。 */
  segmentsCustomized: boolean;
  transcript: AutoCutTranscriptCue[];
  subtitleSourceName: string | null;
  subtitleMode: AutoCutSubtitleMode;
  ratio: AutoCutExportRatio;
  fps: number | null;
  logs: AutoCutExecutionLog[];
  lastRender: AutoCutRenderResult | null;
  snapshots: AutoCutSnapshot[];
}

export interface AutoCutQualityIssue {
  code: string;
  severity: "error" | "warn";
  message: string;
  timeSec?: number;
}

export interface AutoCutHistoryStack {
  past: Pick<AutoCutProjectState, "acceptedSuggestionIds" | "segments" | "segmentsCustomized" | "subtitleMode" | "ratio">[];
  future: Pick<AutoCutProjectState, "acceptedSuggestionIds" | "segments" | "segmentsCustomized" | "subtitleMode" | "ratio">[];
}

export const DEFAULT_AUTOCUT_PARAMS: AutoCutAnalyzeParams = {
  noiseDb: -32,
  minSilenceSec: 0.6,
  targetGapSec: 0.18,
  padSec: 0.08,
  detectScenes: true,
  sceneThreshold: 0.3,
};

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function createEmptyAutoCutState(): AutoCutProjectState {
  return {
    projectId: null,
    title: "新自动剪辑工程",
    sourcePath: "",
    sourceMissing: false,
    probe: null,
    cacheKey: null,
    fromCache: false,
    params: { ...DEFAULT_AUTOCUT_PARAMS },
    silences: [],
    sceneCuts: [],
    suggestions: [],
    acceptedSuggestionIds: [],
    segments: [],
    segmentsCustomized: false,
    transcript: [],
    subtitleSourceName: null,
    subtitleMode: "none",
    ratio: "source",
    fps: null,
    logs: [],
    lastRender: null,
    snapshots: [],
  };
}

export function formatTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}

/** 解析 SRT 或 WebVTT 字幕文件，提取带时间码的台词片段（FR-03 / FR-05）。 */
export function parseSubtitleText(raw: string): AutoCutTranscriptCue[] {
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cues: AutoCutTranscriptCue[] = [];

  const parseTs = (token: string): number | null => {
    const clean = token.trim().split(/\s+/)[0] ?? "";
    // HH:MM:SS,mmm 或 HH:MM:SS.mmm
    let m = /^(\d+):(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(clean);
    if (m) {
      return (
        Number(m[1]) * 3600 +
        Number(m[2]) * 60 +
        Number(m[3]) +
        Number(m[4].padEnd(3, "0")) / 1000
      );
    }
    // MM:SS.mmm（WebVTT 常见短格式）
    m = /^(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(clean);
    if (m) {
      return Number(m[1]) * 60 + Number(m[2]) + Number(m[3].padEnd(3, "0")) / 1000;
    }
    return null;
  };

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length || lines[0].startsWith("WEBVTT") || lines[0].startsWith("NOTE")) {
      continue;
    }
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx === -1) continue;
    const [fromRaw, toRaw] = lines[timeIdx].split("-->");
    const start = parseTs(fromRaw ?? "");
    const end = parseTs(toRaw ?? "");
    if (start === null || end === null || end <= start + 0.02) continue;
    const rawBody = lines.slice(timeIdx + 1).join(" ").trim();
    let speaker: string | undefined;
    // 1. WebVTT 说话人标签：<v 主持人>内容</v>
    const vttVoice = /^<v(?:\.[^>\s]+)?\s+([^>]+)>([\s\S]*)$/i.exec(rawBody);
    let cleaned = rawBody;
    if (vttVoice) {
      speaker = vttVoice[1].trim();
      cleaned = vttVoice[2];
    }
    cleaned = cleaned.replace(/<[^>]+>/g, "").trim();
    // 2. SRT/纯文本常见前缀：[主持人]: / 【嘉宾】 / 说话人1： / Speaker A:
    if (!speaker) {
      const bracketed = /^(?:\[([^\]]{1,24})\]|【([^】]{1,24})】)\s*[:：]?\s*(.+)$/.exec(cleaned);
      if (bracketed) {
        speaker = (bracketed[1] || bracketed[2] || "").trim();
        cleaned = bracketed[3].trim();
      } else {
        const prefixed = /^((?:说话人|主持人|嘉宾|旁白|Speaker)\s*[A-Za-z0-9\u4e00-\u9fff]{0,8})\s*[:：]\s*(.+)$/i.exec(
          cleaned,
        );
        if (prefixed) {
          speaker = prefixed[1].trim();
          cleaned = prefixed[2].trim();
        }
      }
    }
    if (!cleaned) continue;
    cues.push({
      id: `cue-${cues.length + 1}`,
      start: round3(start),
      end: round3(end),
      text: cleaned,
      ...(speaker ? { speaker } : {}),
    });
  }
  return cues.sort((a, b) => a.start - b.start);
}

/** 列出字幕中所有已标注的说话人（按首次出现顺序去重）。 */
export function listTranscriptSpeakers(cues: readonly AutoCutTranscriptCue[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of cues) {
    const sp = c.speaker?.trim();
    if (sp && !seen.has(sp)) {
      seen.add(sp);
      out.push(sp);
    }
  }
  return out;
}

/**
 * 离线轮次切分（基于相邻字幕停顿间隔，非声纹识别）：
 * 当上游 STT 未返回说话人字段时，按停顿阈值在「说话人 1 / 说话人 2」间切换轮次，供人工快速复核与改名。
 */
export function assignHeuristicSpeakersByPause(
  cues: readonly AutoCutTranscriptCue[],
  pauseThresholdSec = 1.6,
): AutoCutTranscriptCue[] {
  if (cues.length === 0) return [];
  const threshold = Math.max(0.4, pauseThresholdSec);
  let turn = 0;
  let prevEnd = cues[0].start;
  return cues.map((cue, idx) => {
    if (idx > 0 && cue.start - prevEnd >= threshold) {
      turn = (turn + 1) % 2;
    }
    prevEnd = Math.max(prevEnd, cue.end);
    return {
      ...cue,
      speaker: `说话人 ${turn + 1}`,
    };
  });
}

/** 批量重命名说话人标签（留空则清除该说话人标记）。 */
export function renameTranscriptSpeaker(
  cues: readonly AutoCutTranscriptCue[],
  fromSpeaker: string,
  toSpeaker: string,
): AutoCutTranscriptCue[] {
  const src = fromSpeaker.trim();
  const dst = toSpeaker.trim();
  if (!src) return [...cues];
  return cues.map((c) => {
    if (c.speaker?.trim() !== src) return c;
    if (!dst) {
      const { speaker: _removed, ...rest } = c;
      return rest;
    }
    return { ...c, speaker: dst };
  });
}

/** 修改单条台词的说话人归属。 */
export function setCueSpeaker(
  cues: readonly AutoCutTranscriptCue[],
  cueId: string,
  speaker: string,
): AutoCutTranscriptCue[] {
  const clean = speaker.trim();
  return cues.map((c) => {
    if (c.id !== cueId) return c;
    if (!clean) {
      const { speaker: _removed, ...rest } = c;
      return rest;
    }
    return { ...c, speaker: clean };
  });
}

/** 根据已接受的剪辑建议（或手动裁切区间）推导非破坏性保留区间。 */
export function computeRetainedSegments(
  totalDuration: number,
  suggestions: AutoCutSuggestion[],
  acceptedIds: readonly string[],
  extraCuts: ReadonlyArray<[number, number]> = [],
): AutoCutRetainedSegment[] {
  if (!Number.isFinite(totalDuration) || totalDuration <= 0.05) return [];
  const accepted = new Set(acceptedIds);
  const rawCuts: [number, number][] = [];

  for (const s of suggestions) {
    if (!accepted.has(s.id)) continue;
    if (typeof s.cutStart === "number" && typeof s.cutEnd === "number" && s.cutEnd > s.cutStart + 0.01) {
      rawCuts.push([
        Math.max(0, Math.min(totalDuration, s.cutStart)),
        Math.max(0, Math.min(totalDuration, s.cutEnd)),
      ]);
    }
  }
  for (const [cs, ce] of extraCuts) {
    const a = Math.max(0, Math.min(totalDuration, cs));
    const b = Math.max(0, Math.min(totalDuration, ce));
    if (b > a + 0.01) rawCuts.push([a, b]);
  }

  rawCuts.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [s, e] of rawCuts) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1] + 0.02) {
      last[1] = Math.max(last[1], e);
    } else {
      merged.push([s, e]);
    }
  }

  const out: AutoCutRetainedSegment[] = [];
  let cursor = 0;
  for (const [cs, ce] of merged) {
    if (cs - cursor >= 0.05) {
      out.push({
        id: `seg-${out.length + 1}`,
        start: round3(cursor),
        end: round3(cs),
        label: `片段 ${out.length + 1}`,
      });
    }
    cursor = Math.max(cursor, ce);
  }
  if (totalDuration - cursor >= 0.05) {
    out.push({
      id: `seg-${out.length + 1}`,
      start: round3(cursor),
      end: round3(totalDuration),
      label: `片段 ${out.length + 1}`,
    });
  }
  return out;
}

/** 在给定源时间点把命中片段一分为二，支持手工精修删除局部段落。 */
export function splitSegmentsAtTime(
  segments: readonly AutoCutRetainedSegment[],
  splitSec: number,
): AutoCutRetainedSegment[] {
  const next: AutoCutRetainedSegment[] = [];
  for (const seg of segments) {
    if (splitSec > seg.start + 0.15 && splitSec < seg.end - 0.15) {
      next.push({
        id: `${seg.id}-a`,
        start: round3(seg.start),
        end: round3(splitSec),
        label: `${seg.label}A`,
      });
      next.push({
        id: `${seg.id}-b`,
        start: round3(splitSec),
        end: round3(seg.end),
        label: `${seg.label}B`,
      });
    } else {
      next.push(seg);
    }
  }
  return next.map((s, idx) => ({ ...s, id: `seg-${idx + 1}` }));
}

/** 将源视频时间轴上的字幕精准重映射到剪辑后成片时间轴（FR-05 / FR-08）。 */
export function mapCuesToOutputTimeline(
  cues: readonly AutoCutTranscriptCue[],
  segments: readonly AutoCutRetainedSegment[],
): AutoCutTranscriptCue[] {
  const mapped: AutoCutTranscriptCue[] = [];
  let outputOffset = 0;

  for (const seg of segments) {
    const segLen = Math.max(0, seg.end - seg.start);
    if (segLen < 0.05) continue;
    for (const cue of cues) {
      const overlapStart = Math.max(cue.start, seg.start);
      const overlapEnd = Math.min(cue.end, seg.end);
      if (overlapEnd - overlapStart < 0.08) continue;
      mapped.push({
        id: `out-${mapped.length + 1}`,
        start: round3(outputOffset + (overlapStart - seg.start)),
        end: round3(outputOffset + (overlapEnd - seg.start)),
        text: cue.text,
        ...(cue.speaker ? { speaker: cue.speaker } : {}),
      });
    }
    outputOffset += segLen;
  }
  return mapped;
}

/** 导出前质量检查（FR-07）：检查缺素材、空时间线、语音截断风险、过短片段与字幕过长。 */
export function inspectAutoCutQuality(state: AutoCutProjectState): AutoCutQualityIssue[] {
  const issues: AutoCutQualityIssue[] = [];
  if (!state.sourcePath.trim() || state.sourceMissing) {
    issues.push({
      code: "MISSING_SOURCE",
      severity: "error",
      message: "源视频素材缺失或尚未导入，请先导入或重新链接素材。",
    });
    return issues;
  }
  if (state.probe && !state.probe.hasVideo) {
    issues.push({
      code: "NO_VIDEO",
      severity: "error",
      message: "当前素材不包含视频流，无法导出视频成片。",
    });
  }
  if (state.segments.length === 0) {
    issues.push({
      code: "EMPTY_TIMELINE",
      severity: "error",
      message: "当前保留片段为空，请至少保留一段内容再导出。",
    });
    return issues;
  }
  if (state.probe && !state.probe.hasAudio) {
    issues.push({
      code: "NO_AUDIO",
      severity: "warn",
      message: "素材没有音轨，导出视频为无声画面。",
    });
  }

  // 检查极短片段（容易造成生硬跳切）
  for (const seg of state.segments) {
    const dur = seg.end - seg.start;
    if (dur < 0.25) {
      issues.push({
        code: "TINY_SEGMENT",
        severity: "warn",
        message: `${seg.label} 时长仅 ${dur.toFixed(2)}s，可能出现闪帧或跳切。`,
        timeSec: seg.start,
      });
    }
  }

  // 检查被接受的静音裁切是否与已有台词重叠（语音截断风险）
  if (state.transcript.length > 0) {
    const accepted = new Set(state.acceptedSuggestionIds);
    for (const sug of state.suggestions) {
      if (!accepted.has(sug.id) || sug.cutStart == null || sug.cutEnd == null) continue;
      const overlapped = state.transcript.find(
        (cue) => Math.min(cue.end, sug.cutEnd!) - Math.max(cue.start, sug.cutStart!) > 0.12,
      );
      if (overlapped) {
        issues.push({
          code: "SPEECH_CLIP_RISK",
          severity: "warn",
          message: `裁切区间 ${formatTimecode(sug.cutStart)}–${formatTimecode(sug.cutEnd)} 与台词「${overlapped.text.slice(0, 14)}」重叠，可能截断语音。`,
          timeSec: sug.cutStart,
        });
      }
    }
  }

  // 字幕长度检查
  if (state.subtitleMode !== "none") {
    const outCues = mapCuesToOutputTimeline(state.transcript, state.segments);
    if (outCues.length === 0) {
      issues.push({
        code: "NO_SUBTITLES",
        severity: "warn",
        message: "已选择字幕输出，但当前没有已导入的字幕内容。",
      });
    } else {
      const longCue = outCues.find((c) => c.text.length > 42);
      if (longCue) {
        issues.push({
          code: "LONG_SUBTITLE",
          severity: "warn",
          message: `存在超过 42 字的字幕条（${formatTimecode(longCue.start)}），烧录画面可能换行拥挤。`,
          timeSec: longCue.start,
        });
      }
    }
  }

  return issues;
}

export interface ControlledEditAction {
  action:
    | "accept_all_silences"
    | "reject_all"
    | "cut_range"
    | "set_subtitle_mode"
    | "set_ratio";
  start?: number;
  end?: number;
  subtitleMode?: AutoCutSubtitleMode;
  ratio?: AutoCutExportRatio;
}

/** 受控声明式剪辑脚本执行器（FR-06）：只允许白名单 JSON 动作，禁止任意代码或系统命令。 */
export function applyControlledEditScript(
  state: AutoCutProjectState,
  scriptJson: string,
): { nextState: AutoCutProjectState; applied: number; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(scriptJson);
  } catch (cause) {
    return {
      nextState: state,
      applied: 0,
      errors: [`JSON 语法错误：${cause instanceof Error ? cause.message : String(cause)}`],
    };
  }
  const actions: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { actions?: unknown[] }).actions)
      ? (parsed as { actions: unknown[] }).actions
      : [];
  if (actions.length === 0) {
    return { nextState: state, applied: 0, errors: ["脚本中未包含任何 actions 数组指令"] };
  }

  const totalDur = state.probe?.durationSec ?? 0;
  let next: AutoCutProjectState = {
    ...state,
    acceptedSuggestionIds: [...state.acceptedSuggestionIds],
    segments: state.segments.map((s) => ({ ...s })),
  };
  const extraCuts: [number, number][] = [];
  const errors: string[] = [];
  let applied = 0;

  for (let i = 0; i < actions.length; i++) {
    const item = actions[i] as Partial<ControlledEditAction> | null;
    if (!item || typeof item !== "object" || typeof item.action !== "string") {
      errors.push(`第 ${i + 1} 条指令格式无效`);
      continue;
    }
    switch (item.action) {
      case "accept_all_silences": {
        next.acceptedSuggestionIds = next.suggestions
          .filter((s) => s.kind === "remove_silence" || s.kind === "shorten_pause")
          .map((s) => s.id);
        next.segments = computeRetainedSegments(totalDur, next.suggestions, next.acceptedSuggestionIds, extraCuts);
        next.segmentsCustomized = false;
        applied++;
        break;
      }
      case "reject_all": {
        next.acceptedSuggestionIds = [];
        next.segments = computeRetainedSegments(totalDur, next.suggestions, [], extraCuts);
        next.segmentsCustomized = false;
        applied++;
        break;
      }
      case "cut_range": {
        const s = Number(item.start);
        const e = Number(item.end);
        if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s + 0.05) {
          errors.push(`第 ${i + 1} 条 cut_range 起止时间无效`);
          continue;
        }
        if (totalDur > 0 && (s < 0 || e > totalDur + 0.05)) {
          errors.push(`第 ${i + 1} 条 cut_range 超出素材总时长（${totalDur.toFixed(2)}s）`);
          continue;
        }
        extraCuts.push([s, e]);
        const recomputed = computeRetainedSegments(totalDur, next.suggestions, next.acceptedSuggestionIds, extraCuts);
        if (recomputed.length === 0) {
          errors.push(`第 ${i + 1} 条 cut_range 会清空整条时间线，已拒绝`);
          extraCuts.pop();
          continue;
        }
        next.segments = recomputed;
        next.segmentsCustomized = true;
        applied++;
        break;
      }
      case "set_subtitle_mode": {
        if (item.subtitleMode === "none" || item.subtitleMode === "sidecar" || item.subtitleMode === "burn") {
          next.subtitleMode = item.subtitleMode;
          applied++;
        } else {
          errors.push(`第 ${i + 1} 条 subtitleMode 仅支持 none / sidecar / burn`);
        }
        break;
      }
      case "set_ratio": {
        if (item.ratio === "source" || item.ratio === "16:9" || item.ratio === "9:16" || item.ratio === "1:1") {
          next.ratio = item.ratio;
          applied++;
        } else {
          errors.push(`第 ${i + 1} 条 ratio 仅支持 source / 16:9 / 9:16 / 1:1`);
        }
        break;
      }
      default:
        errors.push(`第 ${i + 1} 条动作「${String(item.action)}」不在受控白名单中，已拦截`);
    }
  }

  return { nextState: next, applied, errors };
}

export function takeEditableSnapshot(
  s: AutoCutProjectState,
): AutoCutHistoryStack["past"][number] {
  return {
    acceptedSuggestionIds: [...s.acceptedSuggestionIds],
    segments: s.segments.map((seg) => ({ ...seg })),
    segmentsCustomized: s.segmentsCustomized,
    subtitleMode: s.subtitleMode,
    ratio: s.ratio,
  };
}

export function pushHistory(
  history: AutoCutHistoryStack,
  current: AutoCutProjectState,
  maxEntries = 30,
): AutoCutHistoryStack {
  const past = [...history.past, takeEditableSnapshot(current)].slice(-maxEntries);
  return { past, future: [] };
}

export function serializeAutoCutProjectToVideoRecord(
  state: AutoCutProjectState,
): VideoProjectRecord {
  return {
    id: state.projectId ?? "",
    title: state.title.trim() || "未命名自动剪辑工程",
    ideaInput: state.sourcePath,
    scriptText: state.transcript
      .map((c) => `[${formatTimecode(c.start)}] ${c.speaker ? `${c.speaker}: ` : ""}${c.text}`)
      .join("\n"),
    ratio: state.ratio === "source" ? "16:9" : state.ratio,
    motion: "none",
    transition: "none",
    fit: "contain",
    clipDuration: 0,
    fps: state.fps ?? Math.round(state.probe?.fps ?? 30),
    transitionDuration: 0,
    clips: state.sourcePath ? [{ assetPath: state.sourcePath, prompt: state.title }] : [],
    shots: [],
    characterIds: [],
    renderedVideoPath: state.lastRender?.outputPath ?? null,
    musicPath: null,
    musicTitle: null,
    musicTrackId: null,
    musicVolume: null,
    burnSubtitles: state.subtitleMode === "burn",
    kind: "autocut",
    autocutState: state,
    updatedAt: Math.floor(Date.now() / 1000),
  };
}

export function hydrateAutoCutProjectFromVideoRecord(
  record: VideoProjectRecord,
): AutoCutProjectState {
  const raw = record.autocutState as Partial<AutoCutProjectState> | undefined;
  const base = createEmptyAutoCutState();
  if (!raw || typeof raw !== "object") {
    return {
      ...base,
      projectId: record.id,
      title: record.title || base.title,
      sourcePath: record.ideaInput || record.clips?.[0]?.assetPath || "",
    };
  }
  return {
    ...base,
    ...raw,
    projectId: record.id,
    title: record.title || raw.title || base.title,
    params: { ...DEFAULT_AUTOCUT_PARAMS, ...(raw.params ?? {}) },
    silences: Array.isArray(raw.silences) ? raw.silences : [],
    sceneCuts: Array.isArray(raw.sceneCuts) ? raw.sceneCuts : [],
    suggestions: Array.isArray(raw.suggestions) ? raw.suggestions : [],
    acceptedSuggestionIds: Array.isArray(raw.acceptedSuggestionIds) ? raw.acceptedSuggestionIds : [],
    segments: Array.isArray(raw.segments) ? raw.segments : [],
    transcript: Array.isArray(raw.transcript) ? raw.transcript : [],
    logs: Array.isArray(raw.logs) ? raw.logs : [],
    snapshots: Array.isArray(raw.snapshots) ? raw.snapshots : [],
  };
}
