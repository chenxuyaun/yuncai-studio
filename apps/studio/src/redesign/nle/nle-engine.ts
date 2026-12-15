/**
 * 云章多轨 NLE 时间线纯领域核心（零 React/DOM 依赖，完全与 Rust `nle.rs` 共享同一套时长与转场数学）。
 */
import type { AutoCutProjectState } from "../../core/video/autocut-engine";
import type { VideoProjectRecord } from "../../core/works/work-adapters";
import {
  NLE_TEXT_OVERLAY_TEMPLATES,
  type NleAudioClip,
  type NleCreationMode,
  type NleDeliveryStage,
  type NleDirectorToolImpact,
  type NleEditableSnapshot,
  type NleFitMode,
  type NleHealthFinding,
  type NleHistoryStack,
  type NleMasterClock,
  type NleMediaAsset,
  type NleOverlayClip,
  type NleProjectState,
  type NleRatio,
  type NleSelection,
  type NleSubtitleCue,
  type NleTextOverlayStyle,
  type NleTimelineLayoutSlot,
  type NleTimeRange,
  type NleTransitionKind,
  type NleVideoClip,
  type NleVoiceWord,
  type VideoOsApprovalRecord,
  type VideoOsProjectMeta,
  type VideoOsScene,
  type VideoOsSnapshotEntry,
  type VideoOsSnapshotKind,
} from "./nle-types";

const MIN_CLIP_SEC = 0.2;
const ROUND3 = (n: number) => Math.round(n * 1000) / 1000;

export function makeNleId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function recommendedFitForAsset(
  ratio: NleRatio,
  width?: number | null,
  height?: number | null,
): NleFitMode {
  if (!width || !height || width <= 0 || height <= 0) {
    return ratio === "9:16" || ratio === "1:1" ? "blur_fill" : "cover";
  }
  const srcRatio = width / height;
  const targetRatio =
    ratio === "9:16" ? 9 / 16 : ratio === "1:1" ? 1 : 16 / 9;
  if (ratio === "source") return "cover";
  return Math.abs(srcRatio - targetRatio) > 0.25 ? "blur_fill" : "cover";
}

export function createEmptyNleProject(title = "新多轨剪辑工程"): NleProjectState {
  return {
    projectId: null,
    savedRevision: 0,
    title,
    ratio: "16:9",
    fps: 30,
    subtitleMode: "burn",
    subtitlePreset: "douyin",
    assets: [],
    videoTrack: [],
    overlayTrack: [],
    voiceoverTrack: [],
    bgmTrack: [],
    subtitleTrack: [],
    missingShots: [],
    continuityVault: {
      characterRefs: [],
      sceneRefs: [],
      propRefs: [],
      lastApprovedStillFramePath: null,
    },
    lastRender: null,
  };
}

/**
 * 计算工程创作内容确定性哈希（涵盖轨道、画幅、帧率、字幕、策略与缺口；
 * 仅修改标题或审片批注不改变内容哈希，改动任意画面/音频/字幕则立即变更以使旧核准失效）。
 */
export function computeNleContentHash(state: NleProjectState): string {
  const canonical = JSON.stringify({
    ratio: state.ratio,
    fps: state.fps,
    subtitleMode: state.subtitleMode,
    subtitlePreset: state.subtitlePreset,
    timelinePolicy: state.timelinePolicy ?? null,
    videoTrack: state.videoTrack.map((v) => ({
      sourcePath: v.sourcePath,
      mediaType: v.mediaType,
      sourceStart: ROUND3(v.sourceStart),
      sourceEnd: ROUND3(v.sourceEnd),
      speed: ROUND3(v.speed || 1),
      volume: ROUND3(v.volume ?? 1),
      fit: v.fit,
      scale: v.scale ?? 1,
      offsetX: v.offsetX ?? 0,
      offsetY: v.offsetY ?? 0,
      motionPreset: v.motionPreset ?? "none",
      motionBox: v.motionBox ?? null,
      colorPreset: v.colorPreset ?? "none",
      brightness: v.brightness ?? 0,
      contrast: v.contrast ?? 1,
      saturation: v.saturation ?? 1,
      transitionAfter: v.transitionAfter,
      transitionDuration: ROUND3(v.transitionDuration || 0),
      realization: v.realization ?? null,
    })),
    overlayTrack: (state.overlayTrack ?? []).map((o) => ({
      sourcePath: o.sourcePath,
      mediaType: o.mediaType,
      timelineStart: ROUND3(o.timelineStart),
      durationSec: ROUND3(o.durationSec),
      x: o.x,
      y: o.y,
      scale: o.scale,
      opacity: o.opacity,
      text: o.text ?? "",
    })),
    voiceoverTrack: state.voiceoverTrack.map((a) => ({
      sourcePath: a.sourcePath,
      timelineStart: ROUND3(a.timelineStart),
      sourceStart: ROUND3(a.sourceStart),
      sourceEnd: ROUND3(a.sourceEnd),
      volume: ROUND3(a.volume),
      role: a.role ?? "voiceover",
    })),
    bgmTrack: state.bgmTrack.map((a) => ({
      sourcePath: a.sourcePath,
      timelineStart: ROUND3(a.timelineStart),
      sourceStart: ROUND3(a.sourceStart),
      sourceEnd: ROUND3(a.sourceEnd),
      volume: ROUND3(a.volume),
      duckOnSpeech: a.duckOnSpeech,
      role: a.role ?? "music",
    })),
    subtitleTrack: state.subtitleTrack.map((s) => ({
      start: ROUND3(s.start),
      end: ROUND3(s.end),
      text: s.text,
      speaker: s.speaker ?? "",
    })),
    missingShots: (state.missingShots ?? []).map((m) => ({
      shotIndex: m.shotIndex,
      status: m.status,
      targetDurationSec: m.targetDurationSec,
    })),
  });
  // FNV-1a 64-bit split into two 32-bit hex halves for zero-dependency browser+node determinism
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `nle_${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export interface ResolvedMasterClock {
  creationMode: NleCreationMode;
  masterClock: NleMasterClock;
  targetDurationSec: number;
  v1DurationSec: number;
  voiceoverEndSec: number;
  bgmEndSec: number;
  subtitleEndSec: number;
  protectedRanges: NleTimeRange[];
  inferredFromLegacy: boolean;
}

/**
 * 统一解析工程主时钟与目标区间：
 * - 有显式 `timelinePolicy` 时严格按用户选定模式与主时钟计时（绝不因素材箱增删视频偷偷切模式）；
 * - 无显式策略的旧工程：优先保留有效口播最大结束点（旁白时钟），其次音乐区间，最后 V1 画面时长。
 */
export function resolveMasterClockTarget(state: NleProjectState): ResolvedMasterClock {
  const v1DurationSec = computeV1TimelineLayout(state.videoTrack).totalDurationSec;
  const voiceoverEndSec = ROUND3(
    state.voiceoverTrack.reduce(
      (mx, c) => Math.max(mx, c.timelineStart + Math.max(0.1, c.sourceEnd - c.sourceStart)),
      0,
    ),
  );
  const bgmEndSec = ROUND3(
    state.bgmTrack.reduce(
      (mx, c) => Math.max(mx, c.timelineStart + Math.max(0.1, c.sourceEnd - c.sourceStart)),
      0,
    ),
  );
  const subtitleEndSec = ROUND3(
    state.subtitleTrack.reduce((mx, s) => Math.max(mx, s.end), 0),
  );

  const policy = state.timelinePolicy;
  const introPad = Math.max(0, policy?.introPadSec ?? 0);
  const outroPad = Math.max(0, policy?.outroPadSec ?? 0);

  let creationMode: NleCreationMode;
  let masterClock: NleMasterClock;
  let inferredFromLegacy = false;

  if (policy?.creationMode && policy?.masterClock) {
    creationMode = policy.creationMode;
    masterClock = policy.masterClock;
  } else {
    inferredFromLegacy = true;
    if (voiceoverEndSec > 0.2) {
      creationMode = "narration_explainer";
      masterClock = "voiceover";
    } else if (bgmEndSec > 0.2) {
      creationMode = "music_mashup";
      masterClock = "music";
    } else {
      creationMode = "ai_narrative";
      masterClock = "storyboard";
    }
  }

  let targetDurationSec = v1DurationSec;
  if (masterClock === "voiceover") {
    targetDurationSec =
      voiceoverEndSec > 0
        ? ROUND3(voiceoverEndSec + introPad + outroPad)
        : Math.max(v1DurationSec, subtitleEndSec);
  } else if (masterClock === "music") {
    const sel = policy?.musicSelectionRange;
    const selDur = sel && sel.endSec > sel.startSec + 0.5 ? sel.endSec - sel.startSec : 0;
    const explicit = policy?.explicitTargetDurationSec ?? 0;
    targetDurationSec = ROUND3(
      explicit > 0.5
        ? explicit
        : selDur > 0.5
          ? selDur
          : bgmEndSec > 0.5
            ? bgmEndSec
            : v1DurationSec,
    );
  } else if (masterClock === "reading") {
    targetDurationSec = ROUND3(
      Math.max(voiceoverEndSec, subtitleEndSec, policy?.explicitTargetDurationSec ?? 0, v1DurationSec),
    );
  } else {
    const explicit = policy?.explicitTargetDurationSec ?? 0;
    targetDurationSec = ROUND3(explicit > 0.5 ? explicit : Math.max(v1DurationSec, voiceoverEndSec));
  }

  const protectedRanges: NleTimeRange[] = [...(policy?.lockedRanges ?? [])];
  for (const vo of state.voiceoverTrack) {
    const end = ROUND3(vo.timelineStart + Math.max(0.1, vo.sourceEnd - vo.sourceStart));
    protectedRanges.push({
      startSec: ROUND3(vo.timelineStart),
      endSec: end,
      label: vo.label,
      reason: "voiceover",
    });
  }

  return {
    creationMode,
    masterClock,
    targetDurationSec,
    v1DurationSec,
    voiceoverEndSec,
    bgmEndSec,
    subtitleEndSec,
    protectedRanges,
    inferredFromLegacy,
  };
}

export function formatNleTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}

/**
 * 与 Rust `nle::build_nle_filter_graph` 严格同源的 V1 时间轴布局计算（含 xfade 重叠裁剪）。
 */
export function computeV1TimelineLayout(clips: readonly NleVideoClip[]): {
  slots: NleTimelineLayoutSlot[];
  totalDurationSec: number;
} {
  if (clips.length === 0) {
    return { slots: [], totalDurationSec: 0 };
  }
  const slots: NleTimelineLayoutSlot[] = [];
  let cursor = 0;

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const speed = Math.min(2, Math.max(0.5, clip.speed || 1));
    const rawSpan = Math.max(MIN_CLIP_SEC, clip.sourceEnd - clip.sourceStart);
    const effDur = ROUND3(clip.mediaType === "image" ? rawSpan : rawSpan / speed);
    const timelineStart = ROUND3(cursor);
    const timelineEnd = ROUND3(timelineStart + effDur);

    let overlapAfter = 0;
    if (i < clips.length - 1 && clip.transitionAfter !== "none") {
      const nextClip = clips[i + 1];
      const nextSpeed = Math.min(2, Math.max(0.5, nextClip.speed || 1));
      const nextEff =
        nextClip.mediaType === "image"
          ? Math.max(MIN_CLIP_SEC, nextClip.sourceEnd - nextClip.sourceStart)
          : Math.max(MIN_CLIP_SEC, nextClip.sourceEnd - nextClip.sourceStart) / nextSpeed;
      const reqTd = Math.min(2, Math.max(0.15, clip.transitionDuration || 0.5));
      const maxSafe = Math.min(effDur * 0.45, nextEff * 0.45);
      if (maxSafe >= 0.15) {
        overlapAfter = ROUND3(Math.min(reqTd, maxSafe));
      }
    }

    slots.push({
      clip,
      index: i,
      timelineStart,
      timelineEnd,
      effectiveDuration: effDur,
      overlapAfter,
    });
    cursor = timelineEnd - overlapAfter;
  }

  return {
    slots,
    totalDurationSec: slots.length > 0 ? slots[slots.length - 1].timelineEnd : 0,
  };
}

export function computeTotalProjectDuration(state: NleProjectState): number {
  const { totalDurationSec: v1Dur } = computeV1TimelineLayout(state.videoTrack);
  const ovMax = (state.overlayTrack ?? []).reduce(
    (mx, o) => Math.max(mx, o.timelineStart + o.durationSec),
    0,
  );
  const voMax = state.voiceoverTrack.reduce(
    (mx, c) => Math.max(mx, c.timelineStart + (c.sourceEnd - c.sourceStart)),
    0,
  );
  const bgmMax = state.bgmTrack.reduce(
    (mx, c) => Math.max(mx, c.timelineStart + (c.sourceEnd - c.sourceStart)),
    0,
  );
  const subMax = state.subtitleTrack.reduce((mx, s) => Math.max(mx, s.end), 0);
  return ROUND3(Math.max(v1Dur, ovMax, voMax, bgmMax, subMax));
}

export interface ResolvedMonitorTransition {
  outgoingSlot: NleTimelineLayoutSlot;
  outgoingMediaTimeSec: number;
  kind: NleTransitionKind;
  progress: number;
}

export interface ResolvedMonitorFrame {
  activeSlot: NleTimelineLayoutSlot | null;
  mediaTimeSec: number;
  activeSubtitle: NleSubtitleCue | null;
  activeWordIndex: number;
  transition: ResolvedMonitorTransition | null;
}

/**
 * 实时计算播放头 `t` 处应在监视器中渲染的视频帧时间点、激活字幕/词级高亮与叠化转场态。
 */
export function resolveCompositeFrameAt(
  state: NleProjectState,
  timelineSec: number,
): ResolvedMonitorFrame {
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  let activeSlot: NleTimelineLayoutSlot | null = null;
  let activeIdx = -1;
  for (let i = slots.length - 1; i >= 0; i--) {
    const s = slots[i];
    if (timelineSec >= s.timelineStart && timelineSec <= s.timelineEnd + 0.001) {
      activeSlot = s;
      activeIdx = i;
      break;
    }
  }
  const mediaTimeSec = activeSlot
    ? ROUND3(
        activeSlot.clip.sourceStart +
          Math.max(0, timelineSec - activeSlot.timelineStart) *
            (activeSlot.clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, activeSlot.clip.speed || 1))),
      )
    : 0;

  let transition: ResolvedMonitorTransition | null = null;
  if (activeSlot && activeIdx > 0) {
    const prevSlot = slots[activeIdx - 1];
    if (
      prevSlot.overlapAfter > 0.01 &&
      prevSlot.clip.transitionAfter !== "none" &&
      timelineSec >= activeSlot.timelineStart &&
      timelineSec <= prevSlot.timelineEnd
    ) {
      const progress = Math.min(
        1,
        Math.max(0, (timelineSec - activeSlot.timelineStart) / prevSlot.overlapAfter),
      );
      const outSpeed =
        prevSlot.clip.mediaType === "image"
          ? 1
          : Math.min(2, Math.max(0.5, prevSlot.clip.speed || 1));
      const outgoingMediaTimeSec = ROUND3(
        prevSlot.clip.sourceStart + Math.max(0, timelineSec - prevSlot.timelineStart) * outSpeed,
      );
      transition = {
        outgoingSlot: prevSlot,
        outgoingMediaTimeSec,
        kind: prevSlot.clip.transitionAfter,
        progress,
      };
    }
  }

  const activeSubtitle =
    state.subtitleTrack.find((c) => timelineSec >= c.start && timelineSec <= c.end) ?? null;
  let activeWordIndex = -1;
  if (activeSubtitle?.words && activeSubtitle.words.length > 0) {
    activeWordIndex = activeSubtitle.words.findIndex(
      (w) => timelineSec >= w.start && timelineSec <= w.end,
    );
  }
  return { activeSlot, mediaTimeSec, activeSubtitle, activeWordIndex, transition };
}

/**
 * 计算音频片段在 `timelineSec` 处的淡入/淡出增益系数（0..1），确保试听与 FFmpeg `afade` 一致。
 */
export function computeAudioEnvelopeGain(
  clip: Pick<NleAudioClip, "timelineStart" | "sourceStart" | "sourceEnd" | "fadeIn" | "fadeOut">,
  timelineSec: number,
): number {
  const span = Math.max(0.1, clip.sourceEnd - clip.sourceStart);
  const rel = timelineSec - clip.timelineStart;
  if (rel < 0 || rel > span) return 0;
  let gain = 1;
  const fin = Math.max(0, Math.min(clip.fadeIn || 0, span * 0.45));
  const fout = Math.max(0, Math.min(clip.fadeOut || 0, span * 0.45));
  if (fin > 0.02 && rel < fin) {
    gain = Math.min(gain, Math.max(0.05, rel / fin));
  }
  if (fout > 0.02 && rel > span - fout) {
    gain = Math.min(gain, Math.max(0.05, (span - rel) / fout));
  }
  return ROUND3(gain);
}

/**
 * 当用户修改字幕文本时，同步重算 `words` 时间戳，避免预览和 ASS 仍按旧词级数组高亮。
 */
export function resyncSubtitleCueWords(
  cue: NleSubtitleCue,
  nextText: string,
): NleSubtitleCue {
  const clean = nextText;
  const chars = Array.from(clean.trim());
  const span = Math.max(0.1, cue.end - cue.start);
  if (chars.length === 0) {
    return { ...cue, text: nextText, words: undefined };
  }
  const tokens: string[] = [];
  let asciiBuf = "";
  for (const ch of chars) {
    if (/[A-Za-z0-9]/.test(ch)) {
      asciiBuf += ch;
    } else {
      if (asciiBuf) {
        tokens.push(asciiBuf);
        asciiBuf = "";
      }
      if (!/\s/.test(ch)) {
        tokens.push(ch);
      } else if (tokens.length > 0) {
        tokens[tokens.length - 1] += " ";
      }
    }
  }
  if (asciiBuf) tokens.push(asciiBuf);
  if (tokens.length === 0) {
    return { ...cue, text: nextText, words: undefined };
  }
  const step = span / tokens.length;
  const words: NleVoiceWord[] = tokens.map((word, idx) => ({
    start: ROUND3(cue.start + idx * step),
    end: ROUND3(cue.start + (idx + 1) * step),
    word,
  }));
  return { ...cue, text: nextText, words };
}

export function createTextOverlayClip(
  style: NleTextOverlayStyle,
  timelineStart: number,
  durationSec = 3.5,
): NleOverlayClip {
  const tpl =
    NLE_TEXT_OVERLAY_TEMPLATES.find((t) => t.style === style) ?? NLE_TEXT_OVERLAY_TEMPLATES[0];
  return {
    id: makeNleId("txt"),
    assetId: `text-${tpl.style}`,
    sourcePath: "",
    mediaType: "text",
    label: tpl.label,
    timelineStart: ROUND3(Math.max(0, timelineStart)),
    durationSec: ROUND3(Math.max(0.5, durationSec)),
    x: tpl.x,
    y: tpl.y,
    scale: tpl.scale,
    opacity: 1,
    text: tpl.defaultText,
    textStyle: tpl.style,
    textColor: tpl.textColor,
    bgColor: tpl.bgColor,
    fontSize: tpl.fontSize,
  };
}

export function appendAssetToState(
  state: NleProjectState,
  asset: NleMediaAsset,
  target?: "video" | "voiceover" | "bgm" | "overlay",
): NleProjectState {
  const hasAsset = state.assets.some((a) => a.sourcePath === asset.sourcePath);
  const assets = hasAsset
    ? state.assets.map((a) => (a.sourcePath === asset.sourcePath ? asset : a))
    : [...state.assets, asset];

  if (target === "overlay" && asset.mediaType !== "audio") {
    const existing = state.overlayTrack ?? [];
    const cursor = existing.reduce(
      (mx, c) => Math.max(mx, c.timelineStart + c.durationSec),
      0,
    );
    const dur = asset.mediaType === "image" ? 4.0 : Math.min(8.0, Math.max(1.0, asset.durationSec || 4.0));
    const ovClip: NleOverlayClip = {
      id: makeNleId("ov"),
      assetId: asset.id,
      sourcePath: asset.sourcePath,
      mediaType: asset.mediaType,
      label: asset.name.replace(/\.[^.]+$/, ""),
      timelineStart: ROUND3(cursor),
      durationSec: ROUND3(dur),
      x: 0.72,
      y: 0.24,
      scale: 0.32,
      opacity: 1,
    };
    return {
      ...state,
      assets,
      overlayTrack: [...existing, ovClip],
    };
  }

  if (asset.mediaType === "audio" || target === "voiceover" || target === "bgm") {
    const isVoiceover = target === "voiceover";
    const track = isVoiceover ? state.voiceoverTrack : state.bgmTrack;
    const cursor = track.reduce(
      (mx, c) => Math.max(mx, c.timelineStart + (c.sourceEnd - c.sourceStart)),
      0,
    );
    const dur = Math.max(0.5, asset.durationSec || 5);
    const clip: NleAudioClip = {
      id: makeNleId(isVoiceover ? "vo" : "bgm"),
      assetId: asset.id,
      sourcePath: asset.sourcePath,
      label: asset.name,
      timelineStart: ROUND3(cursor),
      sourceStart: 0,
      sourceEnd: ROUND3(dur),
      sourceDuration: ROUND3(dur),
      volume: isVoiceover ? 1.0 : 0.58,
      fadeIn: isVoiceover ? 0.05 : 0.4,
      fadeOut: isVoiceover ? 0.05 : 0.8,
      duckOnSpeech: !isVoiceover,
      ...(asset.waveformPeaks ? { waveformPeaks: asset.waveformPeaks } : {}),
    };
    return isVoiceover
      ? { ...state, assets, voiceoverTrack: [...state.voiceoverTrack, clip] }
      : { ...state, assets, bgmTrack: [...state.bgmTrack, clip] };
  }

  const dur = asset.mediaType === "image" ? 4.0 : Math.max(0.5, asset.durationSec || 4.0);
  const vClip: NleVideoClip = {
    id: makeNleId("vclip"),
    assetId: asset.id,
    sourcePath: asset.sourcePath,
    mediaType: asset.mediaType === "image" ? "image" : "video",
    label: asset.name.replace(/\.[^.]+$/, ""),
    sourceStart: 0,
    sourceEnd: ROUND3(dur),
    sourceDuration: ROUND3(dur),
    speed: 1.0,
    volume: 1.0,
    fit: recommendedFitForAsset(state.ratio, asset.width, asset.height),
    transitionAfter: "none",
    transitionDuration: 0.5,
    hasAudio: asset.hasAudio,
    thumbs: asset.thumbs,
  };
  return {
    ...state,
    assets,
    videoTrack: [...state.videoTrack, vClip],
  };
}

export function splitV1ClipAtTimelineTime(
  clips: readonly NleVideoClip[],
  timelineSec: number,
): NleVideoClip[] | null {
  const { slots } = computeV1TimelineLayout(clips);
  const hit = slots.find(
    (s) => timelineSec > s.timelineStart + 0.15 && timelineSec < s.timelineEnd - 0.15,
  );
  if (!hit) return null;

  const speed = hit.clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, hit.clip.speed || 1));
  const splitSourceSec = ROUND3(hit.clip.sourceStart + (timelineSec - hit.timelineStart) * speed);
  if (splitSourceSec <= hit.clip.sourceStart + 0.1 || splitSourceSec >= hit.clip.sourceEnd - 0.1) {
    return null;
  }

  const left: NleVideoClip = {
    ...hit.clip,
    id: makeNleId("vclip"),
    sourceEnd: splitSourceSec,
    label: `${hit.clip.label} (1)`,
    transitionAfter: "none",
  };
  const right: NleVideoClip = {
    ...hit.clip,
    id: makeNleId("vclip"),
    sourceStart: splitSourceSec,
    label: `${hit.clip.label} (2)`,
  };

  return [
    ...clips.slice(0, hit.index),
    left,
    right,
    ...clips.slice(hit.index + 1),
  ];
}

export function splitOverlayClipAtTimelineTime(
  overlays: readonly NleOverlayClip[],
  timelineSec: number,
): NleOverlayClip[] | null {
  const idx = overlays.findIndex(
    (o) => timelineSec > o.timelineStart + 0.2 && timelineSec < o.timelineStart + o.durationSec - 0.2,
  );
  if (idx < 0) return null;
  const hit = overlays[idx];
  const leftDur = ROUND3(timelineSec - hit.timelineStart);
  const rightDur = ROUND3(hit.durationSec - leftDur);
  const left: NleOverlayClip = {
    ...hit,
    id: makeNleId("ov"),
    durationSec: leftDur,
    label: `${hit.label} (1)`,
  };
  const right: NleOverlayClip = {
    ...hit,
    id: makeNleId("ov"),
    timelineStart: ROUND3(timelineSec),
    durationSec: rightDur,
    label: `${hit.label} (2)`,
  };
  return [...overlays.slice(0, idx), left, right, ...overlays.slice(idx + 1)];
}

export function splitAudioClipAtTimelineTime(
  clips: readonly NleAudioClip[],
  timelineSec: number,
): NleAudioClip[] | null {
  const idx = clips.findIndex((c) => {
    const end = c.timelineStart + (c.sourceEnd - c.sourceStart);
    return timelineSec > c.timelineStart + 0.15 && timelineSec < end - 0.15;
  });
  if (idx < 0) return null;
  const hit = clips[idx];
  const delta = ROUND3(timelineSec - hit.timelineStart);
  const splitSrc = ROUND3(hit.sourceStart + delta);
  const left: NleAudioClip = {
    ...hit,
    id: makeNleId("aud"),
    sourceEnd: splitSrc,
    label: `${hit.label} (1)`,
  };
  const right: NleAudioClip = {
    ...hit,
    id: makeNleId("aud"),
    timelineStart: ROUND3(timelineSec),
    sourceStart: splitSrc,
    label: `${hit.label} (2)`,
  };
  return [...clips.slice(0, idx), left, right, ...clips.slice(idx + 1)];
}

export function splitSubtitleCueAtTimelineTime(
  cues: readonly NleSubtitleCue[],
  timelineSec: number,
): NleSubtitleCue[] | null {
  const idx = cues.findIndex(
    (c) => timelineSec > c.start + 0.15 && timelineSec < c.end - 0.15,
  );
  if (idx < 0) return null;
  const hit = cues[idx];
  const ratio = Math.min(0.85, Math.max(0.15, (timelineSec - hit.start) / (hit.end - hit.start)));
  const chars = Array.from(hit.text);
  const cutChar = Math.max(1, Math.min(chars.length - 1, Math.round(chars.length * ratio)));
  const leftText = chars.length > 1 ? chars.slice(0, cutChar).join("") : hit.text;
  const rightText = chars.length > 1 ? chars.slice(cutChar).join("") : hit.text;
  const left = resyncSubtitleCueWords(
    { ...hit, id: makeNleId("sub"), end: ROUND3(timelineSec), text: leftText },
    leftText,
  );
  const right = resyncSubtitleCueWords(
    { ...hit, id: makeNleId("sub"), start: ROUND3(timelineSec), text: rightText },
    rightText,
  );
  return [...cues.slice(0, idx), left, right, ...cues.slice(idx + 1)];
}

/**
 * 按标点子句与最大字数切分过长字幕，保持各段落在原 cue 起止时间与词级时间戳内。
 */
export function splitLongSubtitleCuesByClause(
  cues: readonly NleSubtitleCue[],
  maxChars = 16,
): NleSubtitleCue[] {
  const limit = Math.max(6, Math.round(maxChars));
  const out: NleSubtitleCue[] = [];
  for (const cue of cues) {
    const clean = cue.text.replace(/\s+/g, " ").trim();
    if (!clean || Array.from(clean).length <= limit || cue.end - cue.start < 0.7) {
      out.push(cue);
      continue;
    }
    const rawClauses = clean
      .split(/(?<=[，。；！？、,.!?])/)
      .map((s) => s.trim())
      .filter(Boolean);
    const clauses: string[] = [];
    for (const part of rawClauses.length > 0 ? rawClauses : [clean]) {
      const chars = Array.from(part);
      if (chars.length <= limit) {
        clauses.push(part);
      } else {
        for (let i = 0; i < chars.length; i += limit) {
          clauses.push(chars.slice(i, i + limit).join(""));
        }
      }
    }
    if (clauses.length <= 1) {
      out.push(cue);
      continue;
    }
    const weights = clauses.map((c) => Math.max(1, Array.from(c).length));
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const span = Math.max(0.4, cue.end - cue.start);
    let cursor = cue.start;
    clauses.forEach((text, i) => {
      const isLast = i === clauses.length - 1;
      const segDur = isLast ? cue.end - cursor : (span * weights[i]!) / totalWeight;
      const end = isLast ? cue.end : ROUND3(Math.min(cue.end, cursor + Math.max(0.28, segDur)));
      out.push(
        resyncSubtitleCueWords(
          {
            ...cue,
            id: i === 0 ? cue.id : makeNleId("sub"),
            start: ROUND3(cursor),
            end,
            text,
          },
          text,
        ),
      );
      cursor = end;
    });
  }
  return out;
}

/**
 * 代理/低清素材无损重链至高清母版（保留各轨入出点 `sourceStart`/`sourceEnd` 与转场节奏）。
 */
export function relinkAssetMediaInProject(
  state: NleProjectState,
  targetAssetIdOrPath: string,
  newAsset: NleMediaAsset,
): NleProjectState {
  const matchAsset = (a: { id?: string; assetId?: string; sourcePath: string }) =>
    a.id === targetAssetIdOrPath ||
    a.assetId === targetAssetIdOrPath ||
    a.sourcePath === targetAssetIdOrPath;
  const maxDur = Math.max(0.5, newAsset.durationSec || 60);
  const relinkClip = <T extends NleVideoClip>(clip: T): T => {
    if (!matchAsset(clip)) return clip;
    const isImg = newAsset.mediaType === "image";
    const sStart = isImg ? 0 : Math.min(clip.sourceStart, Math.max(0, maxDur - 0.1));
    const sEnd = isImg
      ? Math.max(0.2, clip.sourceEnd)
      : Math.min(maxDur, Math.max(sStart + 0.1, clip.sourceEnd));
    return {
      ...clip,
      assetId: newAsset.id,
      sourcePath: newAsset.sourcePath,
      mediaType: newAsset.mediaType === "image" ? "image" : "video",
      sourceStart: ROUND3(sStart),
      sourceEnd: ROUND3(sEnd),
      sourceDuration: ROUND3(isImg ? Math.max(clip.sourceDuration, sEnd) : maxDur),
      fit:
        clip.fit === "contain"
          ? "contain"
          : recommendedFitForAsset(state.ratio, newAsset.width, newAsset.height),
      thumbs: newAsset.thumbs.length > 0 ? newAsset.thumbs : clip.thumbs,
    };
  };
  const relinkAudio = (clip: NleAudioClip): NleAudioClip => {
    if (!matchAsset(clip)) return clip;
    const sStart = Math.min(clip.sourceStart, Math.max(0, maxDur - 0.1));
    const sEnd = Math.min(maxDur, Math.max(sStart + 0.1, clip.sourceEnd));
    return {
      ...clip,
      assetId: newAsset.id,
      sourcePath: newAsset.sourcePath,
      sourceStart: ROUND3(sStart),
      sourceEnd: ROUND3(sEnd),
      sourceDuration: ROUND3(maxDur),
      waveformPeaks: newAsset.waveformPeaks ?? clip.waveformPeaks,
    };
  };
  const existingIdx = state.assets.findIndex(
    (a) => a.id === targetAssetIdOrPath || a.sourcePath === targetAssetIdOrPath,
  );
  const nextAssets =
    existingIdx >= 0
      ? state.assets.map((a, idx) => (idx === existingIdx ? { ...newAsset, id: a.id } : a))
      : [...state.assets, newAsset];

  return invalidateApprovalIfContentChanged({
    ...state,
    assets: nextAssets,
    videoTrack: state.videoTrack.map(relinkClip),
    voiceoverTrack: state.voiceoverTrack.map(relinkAudio),
    bgmTrack: state.bgmTrack.map(relinkAudio),
    lastRender: null,
  });
}

/**
 * 将有声 V1 视频片段的原声分离至独立 A1 口播轨，并将原视频轨静音，方便做 J/L Cut 与局部音画错位。
 */
export function extractAudioFromVideoClip(
  state: NleProjectState,
  videoClipId: string,
): NleProjectState | null {
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const slot = slots.find((s) => s.clip.id === videoClipId);
  if (!slot || slot.clip.mediaType !== "video" || !slot.clip.hasAudio) return null;
  const asset = state.assets.find((a) => a.sourcePath === slot.clip.sourcePath);
  const extracted: NleAudioClip = {
    id: makeNleId("vo"),
    assetId: slot.clip.assetId,
    sourcePath: slot.clip.sourcePath,
    label: `${slot.clip.label} · 原声`,
    timelineStart: slot.timelineStart,
    sourceStart: slot.clip.sourceStart,
    sourceEnd: slot.clip.sourceEnd,
    sourceDuration: slot.clip.sourceDuration,
    volume: slot.clip.volume,
    fadeIn: 0.05,
    fadeOut: 0.05,
    duckOnSpeech: false,
    ...(asset?.waveformPeaks ? { waveformPeaks: asset.waveformPeaks } : {}),
  };
  return {
    ...state,
    videoTrack: state.videoTrack.map((c) => (c.id === videoClipId ? { ...c, volume: 0 } : c)),
    voiceoverTrack: [...state.voiceoverTrack, extracted],
  };
}

/**
 * 复制并紧跟原片段向后粘贴选中项（支持 V1 / V2 / A1 / A2 / T1 全轨）。
 */
export function duplicateSelectionInProject(
  state: NleProjectState,
  selection: NleSelection,
): { nextState: NleProjectState; nextSelection: NleSelection } | null {
  if (!selection) return null;
  if (selection.kind === "video") {
    const idx = state.videoTrack.findIndex((c) => c.id === selection.id);
    if (idx < 0) return null;
    const orig = state.videoTrack[idx];
    const clone: NleVideoClip = {
      ...orig,
      id: makeNleId("vclip"),
      label: `${orig.label} 副本`,
    };
    return {
      nextState: {
        ...state,
        videoTrack: [
          ...state.videoTrack.slice(0, idx + 1),
          clone,
          ...state.videoTrack.slice(idx + 1),
        ],
      },
      nextSelection: { kind: "video", id: clone.id },
    };
  }
  if (selection.kind === "overlay") {
    const orig = (state.overlayTrack ?? []).find((o) => o.id === selection.id);
    if (!orig) return null;
    const clone: NleOverlayClip = {
      ...orig,
      id: makeNleId("ov"),
      timelineStart: ROUND3(orig.timelineStart + orig.durationSec + 0.1),
      label: `${orig.label} 副本`,
    };
    return {
      nextState: { ...state, overlayTrack: [...(state.overlayTrack ?? []), clone] },
      nextSelection: { kind: "overlay", id: clone.id },
    };
  }
  if (selection.kind === "voiceover" || selection.kind === "bgm") {
    const isVo = selection.kind === "voiceover";
    const list = isVo ? state.voiceoverTrack : state.bgmTrack;
    const orig = list.find((c) => c.id === selection.id);
    if (!orig) return null;
    const span = orig.sourceEnd - orig.sourceStart;
    const clone: NleAudioClip = {
      ...orig,
      id: makeNleId(isVo ? "vo" : "bgm"),
      timelineStart: ROUND3(orig.timelineStart + span + 0.1),
      label: `${orig.label} 副本`,
    };
    return {
      nextState: isVo
        ? { ...state, voiceoverTrack: [...list, clone] }
        : { ...state, bgmTrack: [...list, clone] },
      nextSelection: { kind: selection.kind, id: clone.id },
    };
  }
  if (selection.kind === "subtitle") {
    const orig = state.subtitleTrack.find((c) => c.id === selection.id);
    if (!orig) return null;
    const span = Math.max(0.4, orig.end - orig.start);
    const nextStart = ROUND3(orig.end + 0.1);
    const clone = resyncSubtitleCueWords(
      { ...orig, id: makeNleId("sub"), start: nextStart, end: ROUND3(nextStart + span) },
      orig.text,
    );
    return {
      nextState: {
        ...state,
        subtitleTrack: [...state.subtitleTrack, clone].sort((a, b) => a.start - b.start),
      },
      nextSelection: { kind: "subtitle", id: clone.id },
    };
  }
  return null;
}

export function reorderVideoClips(
  clips: readonly NleVideoClip[],
  fromIdx: number,
  toIdx: number,
): NleVideoClip[] {
  if (fromIdx < 0 || toIdx < 0 || fromIdx >= clips.length || toIdx >= clips.length || fromIdx === toIdx) {
    return [...clips];
  }
  const next = [...clips];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

/**
 * 波纹删除 V1 指定片段，并同步将之后的字幕与独立音轨提前对应时长，保持音画同步。
 */
export function rippleDeleteV1Clip(
  state: NleProjectState,
  clipId: string,
): NleProjectState {
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const target = slots.find((s) => s.clip.id === clipId);
  if (!target) return state;

  const removedDur = Math.max(0, target.effectiveDuration - target.overlapAfter);
  const cutStart = target.timelineStart;
  const cutEnd = cutStart + removedDur;

  const nextVideo = state.videoTrack.filter((c) => c.id !== clipId);
  const nextSubs = shiftItemsOnRippleDelete(state.subtitleTrack, cutStart, cutEnd);
  return {
    ...state,
    videoTrack: nextVideo,
    subtitleTrack: nextSubs,
  };
}

function shiftItemsOnRippleDelete<T extends { start: number; end: number }>(
  items: readonly T[],
  cutStart: number,
  cutEnd: number,
): T[] {
  const cutDur = Math.max(0, cutEnd - cutStart);
  const out: T[] = [];
  for (const item of items) {
    if (item.end <= cutStart) {
      out.push({ ...item });
      continue;
    }
    if (item.start >= cutEnd) {
      out.push({
        ...item,
        start: ROUND3(Math.max(0, item.start - cutDur)),
        end: ROUND3(Math.max(0, item.end - cutDur)),
      });
      continue;
    }
    // 跨过删除边界的字幕做安全裁切或丢弃过短部分
    if (item.start < cutStart && item.end > cutStart + 0.1) {
      out.push({
        ...item,
        end: ROUND3(cutStart),
      });
    }
  }
  return out;
}

/**
 * Descript 风格「删文字即波纹删对应视频区间」核心动作：
 * 将全局时间轴区间 `[cutStartSec, cutEndSec]` 从 V1 与 T1 中非破坏性切掉并自动合拢后续时间轴。
 */
export function rippleDeleteTimelineRange(
  state: NleProjectState,
  cutStartSec: number,
  cutEndSec: number,
): NleProjectState {
  if (cutEndSec <= cutStartSec + 0.05) return state;
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const nextClips: NleVideoClip[] = [];

  for (const slot of slots) {
    const clip = slot.clip;
    if (slot.timelineEnd <= cutStartSec + 0.02 || slot.timelineStart >= cutEndSec - 0.02) {
      nextClips.push({ ...clip });
      continue;
    }
    const speed = clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, clip.speed || 1));
    // 保留左半边
    if (cutStartSec > slot.timelineStart + MIN_CLIP_SEC) {
      nextClips.push({
        ...clip,
        id: makeNleId("vclip"),
        sourceEnd: ROUND3(clip.sourceStart + (cutStartSec - slot.timelineStart) * speed),
        transitionAfter: cutEndSec < slot.timelineEnd ? "none" : clip.transitionAfter,
      });
    }
    // 保留右半边
    if (slot.timelineEnd > cutEndSec + MIN_CLIP_SEC) {
      nextClips.push({
        ...clip,
        id: makeNleId("vclip"),
        sourceStart: ROUND3(clip.sourceStart + (cutEndSec - slot.timelineStart) * speed),
      });
    }
  }

  return {
    ...state,
    videoTrack: nextClips,
    subtitleTrack: shiftItemsOnRippleDelete(state.subtitleTrack, cutStartSec, cutEndSec),
  };
}

/**
 * 磁吸辅助：若目标秒数接近候选点，返回吸附值及辅助线位置；否则返回原值。
 */
export function snapTimeToTargets(
  rawSec: number,
  targets: readonly number[],
  thresholdSec = 0.18,
): { snappedSec: number; guideSec: number | null } {
  let best = rawSec;
  let bestDiff = thresholdSec;
  let guide: number | null = null;
  for (const t of targets) {
    const diff = Math.abs(rawSec - t);
    if (diff <= bestDiff) {
      bestDiff = diff;
      best = t;
      guide = t;
    }
  }
  return { snappedSec: ROUND3(Math.max(0, best)), guideSec: guide };
}

export function takeNleSnapshot(state: NleProjectState): NleEditableSnapshot {
  return {
    ratio: state.ratio,
    fps: state.fps,
    subtitleMode: state.subtitleMode,
    subtitlePreset: state.subtitlePreset,
    videoTrack: state.videoTrack.map((c) => ({ ...c })),
    overlayTrack: (state.overlayTrack ?? []).map((o) => ({ ...o })),
    voiceoverTrack: state.voiceoverTrack.map((c) => ({ ...c })),
    bgmTrack: state.bgmTrack.map((c) => ({ ...c })),
    subtitleTrack: state.subtitleTrack.map((c) => ({
      ...c,
      words: c.words ? c.words.map((w) => ({ ...w })) : undefined,
    })),
  };
}

export function pushNleHistory(
  history: NleHistoryStack,
  current: NleProjectState,
  maxEntries = 35,
): NleHistoryStack {
  return {
    past: [...history.past, takeNleSnapshot(current)].slice(-maxEntries),
    future: [],
  };
}

export function applyNleSnapshot(
  state: NleProjectState,
  snap: NleEditableSnapshot,
): NleProjectState {
  return {
    ...state,
    ratio: snap.ratio,
    fps: snap.fps,
    subtitleMode: snap.subtitleMode,
    subtitlePreset: snap.subtitlePreset,
    videoTrack: snap.videoTrack.map((c) => ({ ...c })),
    overlayTrack: (snap.overlayTrack ?? []).map((o) => ({ ...o })),
    voiceoverTrack: snap.voiceoverTrack.map((c) => ({ ...c })),
    bgmTrack: snap.bgmTrack.map((c) => ({ ...c })),
    subtitleTrack: snap.subtitleTrack.map((c) => ({
      ...c,
      words: c.words ? c.words.map((w) => ({ ...w })) : undefined,
    })),
  };
}

export function serializeNleProjectToVideoRecord(
  state: NleProjectState,
): VideoProjectRecord {
  const { totalDurationSec } = computeV1TimelineLayout(state.videoTrack);
  return {
    id: state.projectId ?? "",
    title: state.title.trim() || "未命名多轨剪辑工程",
    ideaInput: state.videoTrack[0]?.sourcePath ?? "",
    scriptText: state.subtitleTrack
      .map((c) => `[${formatNleTimecode(c.start)}] ${c.text}`)
      .join("\n"),
    ratio: state.ratio === "source" ? "16:9" : state.ratio,
    motion: "none",
    transition: state.videoTrack[0]?.transitionAfter ?? "none",
    fit: state.videoTrack[0]?.fit ?? "cover",
    clipDuration: ROUND3(totalDurationSec),
    fps: state.fps || 30,
    transitionDuration: 0.5,
    clips: state.assets.map((a) => ({ assetPath: a.sourcePath, prompt: a.name })),
    shots: [],
    characterIds: [],
    renderedVideoPath: state.lastRender?.outputPath ?? null,
    musicPath: state.bgmTrack[0]?.sourcePath ?? null,
    musicTitle: state.bgmTrack[0]?.label ?? null,
    musicTrackId: null,
    musicVolume: state.bgmTrack[0]?.volume ?? null,
    burnSubtitles: state.subtitleMode === "burn",
    ...(state.sourceProjectId ? { sourceProjectId: state.sourceProjectId } : {}),
    ...(state.sourceWorkKey ? { sourceWorkKey: state.sourceWorkKey } : {}),
    ...(state.sourceHash ? { sourceHash: state.sourceHash } : {}),
    kind: "autocut",
    revision: state.savedRevision ?? 0,
    autocutState: {
      version: 2,
      nleState: state,
      segments: state.videoTrack.map((v) => ({
        id: v.id,
        start: v.sourceStart,
        end: v.sourceEnd,
        label: v.label,
      })),
    },
    updatedAt: Math.floor(Date.now() / 1000),
  };
}

/**
 * 兼容从 v2 多轨工程恢复，也能把旧版单视频 `AutoCutProjectState` 平滑升级为 NLE 多轨工程。
 */
export function hydrateNleProjectFromVideoRecord(
  record: VideoProjectRecord,
): NleProjectState {
  const base = createEmptyNleProject(record.title || "未命名多轨剪辑工程");
  const raw = record.autocutState as
    | { version?: number; nleState?: Partial<NleProjectState> }
    | Partial<AutoCutProjectState>
    | undefined;

  if (raw && typeof raw === "object" && "nleState" in raw && raw.nleState) {
    const nle = raw.nleState;
    return {
      ...base,
      ...nle,
      projectId: record.id,
      savedRevision: record.revision ?? nle.savedRevision ?? 0,
      sourceProjectId: record.sourceProjectId ?? nle.sourceProjectId ?? null,
      sourceWorkKey: record.sourceWorkKey ?? nle.sourceWorkKey ?? null,
      sourceHash: record.sourceHash ?? nle.sourceHash ?? null,
      title: record.title || nle.title || base.title,
      assets: Array.isArray(nle.assets) ? nle.assets : [],
      videoTrack: Array.isArray(nle.videoTrack) ? nle.videoTrack : [],
      overlayTrack: Array.isArray(nle.overlayTrack) ? nle.overlayTrack : [],
      voiceoverTrack: Array.isArray(nle.voiceoverTrack) ? nle.voiceoverTrack : [],
      bgmTrack: Array.isArray(nle.bgmTrack) ? nle.bgmTrack : [],
      subtitleTrack: Array.isArray(nle.subtitleTrack) ? nle.subtitleTrack : [],
      missingShots: Array.isArray(nle.missingShots) ? nle.missingShots : [],
      continuityVault: nle.continuityVault ?? base.continuityVault,
    };
  }

  // 自动升级 v1 AutoCut 工程
  const legacy = raw as Partial<AutoCutProjectState> | undefined;
  const ideaLooksLikePath =
    typeof record.ideaInput === "string" &&
    /([\\/]|^[a-zA-Z]:|\.(mp4|mov|mkv|webm|png|jpg|jpeg|webp)$)/i.test(record.ideaInput.trim());
  const srcPath =
    legacy?.sourcePath ||
    record.clips?.[0]?.assetPath ||
    (ideaLooksLikePath ? record.ideaInput : "") ||
    "";
  if (!srcPath) {
    return {
      ...base,
      projectId: record.id,
      savedRevision: record.revision ?? 0,
      sourceProjectId: record.sourceProjectId ?? null,
      sourceWorkKey: record.sourceWorkKey ?? null,
      sourceHash: record.sourceHash ?? null,
    };
  }
  const probe = legacy?.probe ?? null;
  const totalDur = probe?.durationSec ?? 10;
  const assetId = makeNleId("asset");
  const asset: NleMediaAsset = {
    id: assetId,
    name: probe?.fileName || srcPath.split(/[\\/]/).pop() || "素材",
    sourcePath: srcPath,
    mediaType: "video",
    durationSec: totalDur,
    width: probe?.width,
    height: probe?.height,
    hasAudio: probe?.hasAudio ?? true,
    thumbs: [],
    probe,
    silences: legacy?.silences,
    addedAt: Date.now(),
  };
  const segs = Array.isArray(legacy?.segments) && legacy.segments.length > 0
    ? legacy.segments
    : [{ id: "seg-1", start: 0, end: totalDur, label: asset.name }];
  const videoTrack: NleVideoClip[] = segs.map((s) => ({
    id: s.id || makeNleId("vclip"),
    assetId,
    sourcePath: srcPath,
    mediaType: "video",
    label: s.label || asset.name,
    sourceStart: s.start,
    sourceEnd: s.end,
    sourceDuration: totalDur,
    speed: 1,
    volume: 1,
    fit: recommendedFitForAsset(legacy?.ratio ?? "16:9", asset.width, asset.height),
    transitionAfter: "none",
    transitionDuration: 0.5,
    hasAudio: probe?.hasAudio ?? true,
    thumbs: [],
  }));
  const subtitleTrack: NleSubtitleCue[] = Array.isArray(legacy?.transcript)
    ? legacy.transcript.map((c) => ({
        id: c.id || makeNleId("sub"),
        start: c.start,
        end: c.end,
        text: c.text,
        speaker: c.speaker,
      }))
    : [];

  return {
    ...base,
    projectId: record.id,
    ratio: legacy?.ratio ?? "16:9",
    subtitleMode: legacy?.subtitleMode ?? "burn",
    assets: [asset],
    videoTrack,
    subtitleTrack,
    lastRender: legacy?.lastRender ?? null,
  };
}

function shiftSubtitlesFromAnchor(
  cues: readonly NleSubtitleCue[],
  anchorSec: number,
  deltaSec: number,
): { next: NleSubtitleCue[]; count: number } {
  if (Math.abs(deltaSec) < 0.005) return { next: [...cues], count: 0 };
  let count = 0;
  const next = cues.map((c) => {
    if (c.start < anchorSec - 0.05) return c;
    count += 1;
    const ns = ROUND3(Math.max(0, c.start + deltaSec));
    const ne = ROUND3(Math.max(ns + 0.1, c.end + deltaSec));
    return {
      ...c,
      start: ns,
      end: ne,
      words: c.words
        ? c.words.map((w) => {
            const ws = ROUND3(Math.max(0, w.start + deltaSec));
            return {
              ...w,
              start: ws,
              end: ROUND3(Math.max(ws + 0.04, w.end + deltaSec)),
            };
          })
        : undefined,
    };
  });
  return { next, count };
}

function shiftTimedClipsFromAnchor<T extends { timelineStart: number }>(
  clips: readonly T[],
  anchorSec: number,
  deltaSec: number,
  shouldShift?: (clip: T) => boolean,
): { next: T[]; count: number } {
  if (Math.abs(deltaSec) < 0.005) return { next: [...clips], count: 0 };
  let count = 0;
  const next = clips.map((c) => {
    if (c.timelineStart < anchorSec - 0.05 || (shouldShift && !shouldShift(c))) {
      return c;
    }
    count += 1;
    return {
      ...c,
      timelineStart: ROUND3(Math.max(0, c.timelineStart + deltaSec)),
    };
  });
  return { next, count };
}

export interface RippleExtendResult {
  nextState: NleProjectState;
  appliedDeltaSec: number;
  clampedReason?: string;
  impact: NleDirectorToolImpact;
}

/**
 * 确定性涟漪改时长引擎（Zoea / AI 导演核心原语）：
 * 延长或缩短指定 V1 片段后，基于 `computeV1TimelineLayout` 差值自动重排后续字幕、贴片、配音与局部音效。
 */
export function extendOrTrimV1ClipWithRipple(
  state: NleProjectState,
  clipId: string,
  deltaSec: number,
  options?: { shiftFollowSfx?: boolean },
): RippleExtendResult | null {
  const idx = state.videoTrack.findIndex((c) => c.id === clipId);
  if (idx < 0) return null;

  const beforeLayout = computeV1TimelineLayout(state.videoTrack);
  const beforeSlot = beforeLayout.slots[idx];
  const target = state.videoTrack[idx];
  const speed = target.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, target.speed || 1));

  // 请求改变量按播放速度折算为素材源区间增量
  const reqRawDelta = deltaSec * speed;
  const curRawSpan = target.sourceEnd - target.sourceStart;
  const maxEnd =
    target.mediaType === "image"
      ? Math.max(target.sourceDuration, target.sourceEnd + Math.max(0, reqRawDelta) + 10)
      : Math.max(target.sourceDuration, target.sourceEnd);

  let nextSourceStart = target.sourceStart;
  let nextSourceEnd = ROUND3(target.sourceEnd + reqRawDelta);
  let clampedReason: string | undefined;

  if (nextSourceEnd > maxEnd) {
    const missingRaw = nextSourceEnd - maxEnd;
    const pullLeft = Math.min(nextSourceStart, missingRaw);
    nextSourceStart = ROUND3(nextSourceStart - pullLeft);
    nextSourceEnd = ROUND3(maxEnd);
    if (nextSourceEnd - nextSourceStart < curRawSpan + reqRawDelta - 0.02) {
      clampedReason = `原视频素材长度上限为 ${maxEnd.toFixed(1)}s，已尽可能延伸至可用尽头`;
    }
  }
  if (nextSourceEnd < nextSourceStart + MIN_CLIP_SEC) {
    nextSourceEnd = ROUND3(nextSourceStart + MIN_CLIP_SEC);
    clampedReason = `镜头最短保留 ${MIN_CLIP_SEC}s，已自动钳位`;
  }

  const nextVideoTrack = state.videoTrack.map((c, i) =>
    i === idx ? { ...c, sourceStart: nextSourceStart, sourceEnd: nextSourceEnd } : c,
  );
  const afterLayout = computeV1TimelineLayout(nextVideoTrack);
  const anchorSec = beforeSlot.timelineEnd;
  const actualDeltaSec = ROUND3(
    afterLayout.slots[idx].timelineEnd - beforeSlot.timelineEnd,
  );

  const subRes = shiftSubtitlesFromAnchor(state.subtitleTrack, anchorSec, actualDeltaSec);
  const ovRes = shiftTimedClipsFromAnchor(state.overlayTrack ?? [], anchorSec, actualDeltaSec);
  const voRes = shiftTimedClipsFromAnchor(state.voiceoverTrack, anchorSec, actualDeltaSec);
  const bgmRes = options?.shiftFollowSfx === false
    ? { next: [...state.bgmTrack], count: 0 }
    : shiftTimedClipsFromAnchor(
        state.bgmTrack,
        anchorSec,
        actualDeltaSec,
        // 仅顺延非第 0 秒起播的后置音效/转场音乐片段，避免拖拽整片开场垫乐
        (c) => c.timelineStart > 0.2,
      );

  const nextState: NleProjectState = {
    ...state,
    videoTrack: nextVideoTrack,
    subtitleTrack: subRes.next,
    overlayTrack: ovRes.next,
    voiceoverTrack: voRes.next,
    bgmTrack: bgmRes.next,
  };

  const warnings: string[] = [];
  if (clampedReason) warnings.push(clampedReason);
  const findings = auditNleTimelineHealth(nextState);
  for (const f of findings) {
    if (f.severity !== "info") warnings.push(f.title);
  }

  return {
    nextState,
    appliedDeltaSec: actualDeltaSec,
    clampedReason,
    impact: {
      tool: "extend_or_trim_shot_ripple",
      summary: `镜头「${target.label}」${actualDeltaSec >= 0 ? "延长" : "缩短"} ${Math.abs(actualDeltaSec).toFixed(2)}s，自动重排后续 ${subRes.count} 条字幕、${voRes.count} 段口播、${ovRes.count} 个贴片`,
      appliedDeltaSec: actualDeltaSec,
      shiftedSubtitles: subRes.count,
      shiftedVoiceovers: voRes.count,
      shiftedOverlays: ovRes.count,
      shiftedBgms: bgmRes.count,
      warnings: Array.from(new Set(warnings)).slice(0, 4),
    },
  };
}

/**
 * 确定性时间线全局体检（AI 导演审片、前端预检、导出前与交付门共用）：
 * 检查缺镜、口播截断、越界切片、黑边、转场压缩、字幕重叠/越界/阅读速度/图卡撞车、模拟素材与未核准降级。
 */
export function auditNleTimelineHealth(state: NleProjectState): NleHealthFinding[] {
  const findings: NleHealthFinding[] = [];
  const clock = resolveMasterClockTarget(state);

  for (const miss of state.missingShots ?? []) {
    findings.push({
      id: `health-miss-${miss.shotId}`,
      severity: "blocker",
      code: "missing_shot_slot",
      title: `第 ${miss.shotIndex + 1} 镜「${miss.label}」画面缺失（${miss.status === "failed" ? "生成失败" : miss.status === "cancelled" ? "已取消" : "待补镜"}）`,
      detail: miss.reason || "请只补齐或重做这一缺失镜位，禁止用其他镜头重复填充。",
      timeSec: miss.timelineStart,
      endSec: ROUND3(miss.timelineStart + miss.targetDurationSec),
      fixPrompt: `仅补齐第 ${miss.shotIndex + 1} 镜「${miss.label}」画面`,
    });
  }

  if (state.videoTrack.length === 0) {
    findings.push({
      id: "health-empty-v1",
      severity: "blocker",
      code: "empty_video",
      title: "主画面轨道 V1 为空",
      detail: "请先从左侧素材箱添加视频/图片，或先在工作台补齐分镜画面。",
    });
    return findings;
  }

  const assetByPath = new Map(state.assets.map((a) => [a.sourcePath, a]));
  const targetMinDim = state.ratio === "9:16" ? 720 : state.ratio === "1:1" ? 1080 : 720;
  const targetW = state.ratio === "9:16" ? 720 : state.ratio === "1:1" ? 1080 : 1280;
  const targetH = state.ratio === "9:16" ? 1280 : state.ratio === "1:1" ? 1080 : 720;

  const { slots, totalDurationSec } = computeV1TimelineLayout(state.videoTrack);
  slots.forEach((s, idx) => {
    const c = s.clip;
    if (c.sourceStart < -0.001 || c.sourceEnd <= c.sourceStart + 0.05) {
      findings.push({
        id: `health-oob-${c.id}`,
        severity: "blocker",
        code: "clip_out_of_bounds",
        title: `镜头 #${idx + 1}「${c.label}」入出点无效（${c.sourceStart.toFixed(2)}–${c.sourceEnd.toFixed(2)}s）`,
        detail: "片段起止时间越界或有效时长过短，渲染前必须修正。",
        timeSec: s.timelineStart,
        endSec: s.timelineEnd,
        targetKind: "video",
        targetId: c.id,
      });
    } else if (
      c.mediaType === "video" &&
      c.sourceDuration > 0.2 &&
      c.sourceEnd > c.sourceDuration + 0.15
    ) {
      findings.push({
        id: `health-src-oob-${c.id}`,
        severity: "blocker",
        code: "clip_out_of_bounds",
        title: `镜头 #${idx + 1}「${c.label}」出点 ${c.sourceEnd.toFixed(2)}s 超出源文件时长 ${c.sourceDuration.toFixed(2)}s`,
        detail: "导出时会导致结尾截断或冻结，请将出点裁回源文件总长内。",
        timeSec: s.timelineStart,
        endSec: s.timelineEnd,
        targetKind: "video",
        targetId: c.id,
      });
    }

    if (c.realization === "mock_video" || c.production?.isMock) {
      findings.push({
        id: `health-mock-${c.id}`,
        severity: "blocker",
        code: "mock_media_in_timeline",
        title: `镜头 #${idx + 1}「${c.label}」为本地演练模拟素材，不可作为正式交付成片`,
        detail: "请配置真实视频模型或替换为实拍/授权素材后再交付正式版。",
        timeSec: s.timelineStart,
        targetKind: "video",
        targetId: c.id,
      });
    }

    if (c.production?.fallbackReason && !c.production.userApprovedFallback) {
      findings.push({
        id: `health-fallback-${c.id}`,
        severity: "warn",
        code: "unapproved_fallback",
        title: `镜头 #${idx + 1}「${c.label}」发生替代降级（${c.production.fallbackReason}）`,
        detail: "请求媒体未能直接产出，当前已使用替代画面；请在确认替代或重做后再签收。",
        timeSec: s.timelineStart,
        targetKind: "video",
        targetId: c.id,
      });
    }

    const asset = assetByPath.get(c.sourcePath);
    if (asset?.width && asset?.height && asset.width > 0 && asset.height > 0) {
      const scaleX = targetW / asset.width;
      const scaleY = targetH / asset.height;
      const coverScale = Math.max(scaleX, scaleY) * (c.scale ?? 1);
      const minSrc = Math.min(asset.width, asset.height);
      if (minSrc < targetMinDim * 0.72 || coverScale > 1.85) {
        findings.push({
          id: `health-lowres-${c.id}`,
          severity: "warn",
          code: "low_resolution_upscale",
          title: `镜头 #${idx + 1}「${c.label}」分辨率偏低（${asset.width}×${asset.height}，放大约 ${coverScale.toFixed(1)}×）`,
          detail: "建议替换高清母版素材，并保持原入出点时间码不变。",
          timeSec: s.timelineStart,
          targetKind: "video",
          targetId: c.id,
        });
      }
    }

    if (c.fit === "contain" && (state.ratio === "9:16" || state.ratio === "1:1")) {
      findings.push({
        id: `health-contain-${c.id}`,
        severity: "warn",
        code: "contain_black_bars",
        title: `镜头 #${idx + 1}「${c.label}」使用纯黑垫底，竖屏观感偏素`,
        detail: "建议改为 blur_fill（模糊填充背景），可消除上下/左右死黑边。",
        timeSec: s.timelineStart,
        targetKind: "video",
        targetId: c.id,
        fixPrompt: `把镜头「${c.label}」的填充模式改为 blur_fill（模糊填充背景）`,
      });
    }
    if (
      idx < slots.length - 1 &&
      c.transitionAfter !== "none" &&
      s.overlapAfter < Math.min(0.16, c.transitionDuration - 0.1)
    ) {
      findings.push({
        id: `health-tr-${c.id}`,
        severity: "info",
        code: "transition_clamped",
        title: `镜头 #${idx + 1}「${c.label}」过短导致转场被压缩`,
        detail: `设定转场 ${c.transitionDuration.toFixed(2)}s，实际仅可用 ${s.overlapAfter.toFixed(2)}s。`,
        timeSec: s.timelineEnd,
        targetKind: "video",
        targetId: c.id,
        fixPrompt: `把镜头「${c.label}」延长 1 秒让转场更从容`,
      });
    }
  });

  const voEnd = clock.voiceoverEndSec;
  if (voEnd > 0 && totalDurationSec < voEnd - 0.15) {
    const gap = ROUND3(voEnd - totalDurationSec);
    findings.push({
      id: "health-vo-truncated",
      severity: "blocker",
      code: "voiceover_truncated",
      title: `主画面仅 ${totalDurationSec.toFixed(2)}s，将截断口播（口播结束于 ${voEnd.toFixed(2)}s，缺口 ${gap.toFixed(2)}s）`,
      detail: "旁白/解说模式下禁止主画面短于必保口播区间，否则导出会在末句或中段断尾；请补镜或延展画面。",
      timeSec: totalDurationSec,
      endSec: voEnd,
      fixPrompt: `补齐或延长主画面至少 ${gap.toFixed(1)} 秒以完整保留全部口播`,
    });
    if (gap > 1.5) {
      findings.push({
        id: "health-av-mismatch",
        severity: "warn",
        code: "av_duration_mismatch",
        title: `配音比画面多出 ${gap.toFixed(1)}s`,
        detail: "画面时长不足以覆盖全部口播音频，建议补齐画面或延展尾镜。",
        timeSec: totalDurationSec,
        fixPrompt: `把最后一镜延长 ${gap.toFixed(1)} 秒以对齐结尾配音`,
      });
    }
  } else if (voEnd > 0 && Math.abs(voEnd - totalDurationSec) > 1.5) {
    const gap = ROUND3(voEnd - totalDurationSec);
    findings.push({
      id: "health-av-mismatch",
      severity: "warn",
      code: "av_duration_mismatch",
      title: gap > 0 ? `配音比画面多出 ${gap.toFixed(1)}s` : `画面结尾有 ${Math.abs(gap).toFixed(1)}s 无配音`,
      detail: "建议检查尾镜留白或按口播边界对齐 V1 节奏。",
      timeSec: Math.min(voEnd, totalDurationSec),
      fixPrompt: gap > 0
        ? `把最后一镜延长 ${gap.toFixed(1)} 秒以对齐结尾配音`
        : "检查结尾画面与口播衔接，必要时收紧尾镜时长",
    });
  } else if (
    clock.masterClock === "music" &&
    clock.targetDurationSec > 0.5 &&
    Math.abs(clock.targetDurationSec - totalDurationSec) > 1.5
  ) {
    const gap = ROUND3(clock.targetDurationSec - totalDurationSec);
    findings.push({
      id: "health-music-mismatch",
      severity: gap > 0 ? "blocker" : "warn",
      code: "av_duration_mismatch",
      title: gap > 0 ? `主画面不足，比目标配乐区间短 ${gap.toFixed(1)}s` : `主画面超出目标配乐区间 ${Math.abs(gap).toFixed(1)}s`,
      detail: "音乐模式下请补镜或核对音乐裁剪区间。",
      timeSec: Math.min(clock.targetDurationSec, totalDurationSec),
    });
  }

  const maxTimelineEnd = Math.max(totalDurationSec, voEnd);
  const sortedSubs = [...state.subtitleTrack].sort((a, b) => a.start - b.start);
  for (let i = 0; i < sortedSubs.length; i++) {
    const cur = sortedSubs[i]!;
    if (cur.start < -0.01 || cur.end > maxTimelineEnd + 0.25) {
      findings.push({
        id: `health-sub-oob-${cur.id}`,
        severity: "blocker",
        code: "subtitle_out_of_bounds",
        title: `字幕「${cur.text.slice(0, 12)}」时间区间 (${cur.start.toFixed(2)}–${cur.end.toFixed(2)}s) 越界`,
        detail: `超出成片时间轴上限 ${maxTimelineEnd.toFixed(2)}s，导出时会导致字幕丢失或截断。`,
        timeSec: cur.start,
        endSec: cur.end,
        targetKind: "subtitle",
        targetId: cur.id,
      });
    }
    const subDur = Math.max(0.05, cur.end - cur.start);
    const charLen = cur.text.replace(/\s+/g, "").length;
    if (charLen >= 10 && charLen / subDur > 16) {
      findings.push({
        id: `health-sub-speed-${cur.id}`,
        severity: "warn",
        code: "subtitle_reading_speed",
        title: `字幕「${cur.text.slice(0, 12)}…」语速过快（${charLen} 字 / ${subDur.toFixed(2)}s）`,
        detail: "建议拆分为短句分屏或延长对应镜头/字幕停留时间，保证观众能完整阅读。",
        timeSec: cur.start,
        endSec: cur.end,
        targetKind: "subtitle",
        targetId: cur.id,
      });
    }
    if (i > 0 && cur.start < sortedSubs[i - 1]!.end - 0.06) {
      findings.push({
        id: `health-sub-${cur.id}`,
        severity: "warn",
        code: "subtitle_overlap",
        title: `字幕「${cur.text.slice(0, 10)}」与上一句时间重叠`,
        detail: `发生在 ${formatNleTimecode(cur.start)} 附近，导出 ASS 时会出现双行挤压。`,
        timeSec: cur.start,
        targetKind: "subtitle",
        targetId: cur.id,
        fixPrompt: `整理 ${formatNleTimecode(cur.start)} 附近重叠字幕的时间区间`,
      });
    }
  }

  (state.overlayTrack ?? []).forEach((ov) => {
    if (ov.timelineStart >= totalDurationSec - 0.05) {
      findings.push({
        id: `health-ov-${ov.id}`,
        severity: "warn",
        code: "overlay_out_of_bounds",
        title: `叠加层「${ov.label}」起始时间超出主视频总长`,
        detail: `主画面在 ${formatNleTimecode(totalDurationSec)} 结束，该元素开始于 ${formatNleTimecode(ov.timelineStart)}。`,
        timeSec: ov.timelineStart,
        targetKind: "overlay",
        targetId: ov.id,
        fixPrompt: `把叠加元素「${ov.label}」挪回主视频时长范围内`,
      });
    }
    if (ov.mediaType === "text" && ov.y > 0.72 && state.subtitleMode === "burn" && state.subtitleTrack.length > 0) {
      findings.push({
        id: `health-ov-sub-${ov.id}`,
        severity: "warn",
        code: "subtitle_card_collision",
        title: `花字「${ov.text || ov.label}」位置偏下（y=${ov.y.toFixed(2)}），可能与底部烧录字幕重叠`,
        detail: "建议将花字上移至 y≤0.68 或关闭重复花字，避免底部文字叠字遮挡。",
        timeSec: ov.timelineStart,
        targetKind: "overlay",
        targetId: ov.id,
      });
    }
  });

  return findings;
}

/**
 * 为任意 NleProjectState（含图文工坊转换工程或新建空白工程）补全 AI Video OS v2.2 结构化世界观与分场元数据。
 */
export function ensureVideoOsMeta(state: NleProjectState): VideoOsProjectMeta {
  const existing = state.videoOsMeta;
  if (existing && Array.isArray(existing.scenes) && existing.scenes.length > 0) {
    return {
      ...existing,
      versions: Array.isArray(existing.versions) ? existing.versions : [],
      comments: Array.isArray(existing.comments) ? existing.comments : [],
      jobs: Array.isArray(existing.jobs) ? existing.jobs : [],
      generated: Array.isArray(existing.generated) ? existing.generated : [],
      resolvedFindingIds: Array.isArray(existing.resolvedFindingIds) ? existing.resolvedFindingIds : [],
      lockedTracks: existing.lockedTracks ?? {},
      hiddenTracks: existing.hiddenTracks ?? {},
    };
  }

  const scenes: VideoOsScene[] = [];
  if (state.videoTrack.length > 0) {
    const groupSize = Math.max(1, Math.ceil(state.videoTrack.length / 3));
    for (let i = 0; i < state.videoTrack.length; i += groupSize) {
      const idx = scenes.length;
      const slice = state.videoTrack.slice(i, i + groupSize);
      const { slots } = computeV1TimelineLayout(state.videoTrack);
      const sStart = slots[i]?.timelineStart ?? 0;
      const sEnd = slots[Math.min(slots.length - 1, i + slice.length - 1)]?.timelineEnd ?? sStart + 4;
      const matchingSubs = state.subtitleTrack
        .filter((c) => c.end >= sStart && c.start <= sEnd)
        .map((c) => c.text)
        .join("\n");
      scenes.push({
        id: makeNleId("scene"),
        title: slice[0]?.label || `场次 ${idx + 1}`,
        goal: idx === 0 ? "建立开场基调与核心问题" : idx === 1 ? "展开核心过程与视觉证据" : "收束结论与行动落点",
        location: "主视觉场景",
        timeOfDay: "日间 / 室景",
        mood: idx === 0 ? "吸引" : idx === 1 ? "推进" : "共鸣",
        scriptText: matchingSubs || `【第 ${idx + 1} 场】\n围绕「${slice.map((c) => c.label).join(" / ")}」展开画面叙事。`,
      });
    }
  } else {
    scenes.push(
      {
        id: makeNleId("scene"),
        title: "开场 · 建立意图",
        goal: "抛出核心主题与视觉钩子",
        location: "主视觉空间",
        timeOfDay: "开篇",
        mood: "专注",
        scriptText: "【开场】\n明确第一句钩子与主体画面调度。",
      },
      {
        id: makeNleId("scene"),
        title: "中段 · 展开推进",
        goal: "通过镜头序列推高节奏与信息密度",
        location: "核心场域",
        timeOfDay: "中段",
        mood: "推进",
        scriptText: "【中段】\n承接主体动作与旁白阐释。",
      },
      {
        id: makeNleId("scene"),
        title: "收束 · 情感落点",
        goal: "留白并给出记忆点与结尾收束",
        location: "收束场景",
        timeOfDay: "尾声",
        mood: "余韵",
        scriptText: "【结尾】\n点明核心观点，配合配乐收尾。",
      },
    );
  }

  return {
    projectType: existing?.projectType || "视频短片",
    visualStyle: existing?.visualStyle || "现代纪实",
    mood: existing?.mood || "专注",
    creationIntent: existing?.creationIntent || state.title,
    brief: existing?.brief,
    scenes,
    versions: existing?.versions?.length
      ? existing.versions
      : [{ id: makeNleId("ver"), name: "v1.0", text: "初始化多轨制作工程", time: "刚刚", revisionNumber: 0 }],
    versionCounter: existing?.versionCounter ?? Math.max(0, (existing?.versions?.length ?? 1) - 1),
    snapshots: Array.isArray(existing?.snapshots) ? existing.snapshots : [],
    comments: existing?.comments ?? [],
    jobs: existing?.jobs ?? [],
    generated: existing?.generated ?? [],
    approved: existing?.approved ?? false,
    activeApproval: existing?.activeApproval ?? null,
    approvalHistory: Array.isArray(existing?.approvalHistory) ? existing.approvalHistory : [],
    resolvedFindingIds: existing?.resolvedFindingIds ?? [],
    lockedTracks: existing?.lockedTracks ?? {},
    hiddenTracks: existing?.hiddenTracks ?? {},
  };
}

/**
 * 同步检查并使已过期的核准失效（改动画面/音频/字幕/画幅立即失效并保留历史签收；仅改标题不失效）。
 */
export function invalidateApprovalIfContentChanged(state: NleProjectState): NleProjectState {
  const meta = ensureVideoOsMeta(state);
  const currentHash = computeNleContentHash(state);
  const active = meta.activeApproval;
  if (!meta.approved && !active) return state;

  if (active && active.contentHash === currentHash && active.ratio === state.ratio) {
    return state;
  }

  const archived = active
    ? [active, ...(meta.approvalHistory ?? [])].slice(0, 20)
    : (meta.approvalHistory ?? []);
  return {
    ...state,
    videoOsMeta: {
      ...meta,
      approved: false,
      activeApproval: null,
      approvalHistory: archived,
    },
  };
}

export function withVideoOsVersion(state: NleProjectState, actionNote: string): NleProjectState {
  const cleaned = invalidateApprovalIfContentChanged(state);
  const meta = ensureVideoOsMeta(cleaned);
  const nextCounter = Math.max(meta.versionCounter ?? 0, Math.max(0, meta.versions.length - 1)) + 1;
  const contentHash = computeNleContentHash(cleaned);
  const entry = {
    id: makeNleId("ver"),
    name: `v1.${nextCounter}`,
    text: actionNote,
    time: new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
    revisionNumber: nextCounter,
    contentHash,
  };
  return {
    ...cleaned,
    videoOsMeta: {
      ...meta,
      versionCounter: nextCounter,
      versions: [entry, ...meta.versions].slice(0, 40),
    },
  };
}

export function createNamedNleSnapshot(
  state: NleProjectState,
  kind: VideoOsSnapshotKind,
  note?: string,
): NleProjectState {
  const meta = ensureVideoOsMeta(state);
  const kindLabel: Record<VideoOsSnapshotKind, string> = {
    pre_generate: "生成前快照",
    rough_cut: "粗剪快照",
    picture_lock: "锁画快照",
    delivery: "交付快照",
  };
  const contentHash = computeNleContentHash(state);
  const entry: VideoOsSnapshotEntry = {
    id: makeNleId("snap"),
    kind,
    name: `${kindLabel[kind]} #${(meta.snapshots?.length ?? 0) + 1}`,
    note: note?.trim() || kindLabel[kind],
    createdAt: Date.now(),
    contentHash,
    snapshot: takeNleSnapshot(state),
    renderOutputPath: state.lastRender?.outputPath ?? null,
    renderOutputHash: state.lastRender?.outputHash ?? null,
  };
  return {
    ...state,
    videoOsMeta: {
      ...meta,
      snapshots: [entry, ...(meta.snapshots ?? [])].slice(0, 32),
    },
  };
}

export function restoreNamedNleSnapshot(
  state: NleProjectState,
  snapshotId: string,
): NleProjectState | null {
  const meta = ensureVideoOsMeta(state);
  const hit = (meta.snapshots ?? []).find((s) => s.id === snapshotId);
  if (!hit) return null;
  const restored = applyNleSnapshot(state, hit.snapshot);
  return withVideoOsVersion(restored, `恢复「${hit.name}」`);
}

export function approveNleProject(
  state: NleProjectState,
  approvedBy = "主创审核",
  note?: string,
  reportCheckedAt?: number,
): { ok: true; state: NleProjectState; record: VideoOsApprovalRecord } | { ok: false; error: string } {
  const contentHash = computeNleContentHash(state);
  const render = state.lastRender;
  if (!render || !render.outputPath) {
    return { ok: false, error: "尚未生成可验证的成片 MP4，不能核准交付" };
  }
  if (!render.verified) {
    return { ok: false, error: "最近一次渲染未通过 FFprobe/解码核验，不能正式核准" };
  }
  if (render.projectContentHash && render.projectContentHash !== contentHash) {
    return { ok: false, error: "工程内容自上次渲染后已修改，请重新渲染并核验后再签收" };
  }
  if ((render.blockingDefects?.length ?? 0) > 0) {
    return { ok: false, error: `成品仍存在阻断缺陷：${render.blockingDefects![0]}` };
  }
  const findings = auditNleTimelineHealth(state);
  const blocker = findings.find((f) => f.severity === "blocker");
  if (blocker) {
    return { ok: false, error: `工程存在阻断问题：${blocker.title}` };
  }

  const meta = ensureVideoOsMeta(state);
  const record: VideoOsApprovalRecord = {
    id: makeNleId("apr"),
    approvedAt: new Date().toISOString(),
    approvedBy,
    contentHash,
    outputHash: render.outputHash || `render_${render.fileSize}_${Math.round(render.actualDurationSec * 1000)}`,
    outputPath: render.outputPath,
    ratio: state.ratio,
    reportCheckedAt: reportCheckedAt ?? Date.now(),
    note,
  };
  const nextState = createNamedNleSnapshot(
    {
      ...state,
      videoOsMeta: {
        ...meta,
        approved: true,
        activeApproval: record,
        approvalHistory: [record, ...(meta.approvalHistory ?? [])].slice(0, 20),
      },
    },
    "delivery",
    `正式核准签收 (${state.ratio})`,
  );
  return { ok: true, state: nextState, record };
}

export function revokeNleApproval(state: NleProjectState): NleProjectState {
  const meta = ensureVideoOsMeta(state);
  return {
    ...state,
    videoOsMeta: {
      ...meta,
      approved: false,
      activeApproval: null,
    },
  };
}

export interface NleDeliverySummary {
  stage: NleDeliveryStage;
  label: string;
  contentHash: string;
  missingShotCount: number;
  fallbackCount: number;
  failedCount: number;
  mockCount: number;
  actualClipCount: number;
  hasValidRender: boolean;
  hasValidApproval: boolean;
  nextAction: string;
  findings: NleHealthFinding[];
}

export function computeNleDeliverySummary(state: NleProjectState): NleDeliverySummary {
  const meta = ensureVideoOsMeta(state);
  const contentHash = computeNleContentHash(state);
  const findings = auditNleTimelineHealth(state);
  const missingShotCount = (state.missingShots ?? []).length;
  const fallbackCount = state.videoTrack.filter((v) => Boolean(v.production?.fallbackReason)).length;
  const failedCount = (state.missingShots ?? []).filter((m) => m.status === "failed").length;
  const mockCount = state.videoTrack.filter(
    (v) => v.realization === "mock_video" || v.production?.isMock,
  ).length;
  const actualClipCount = state.videoTrack.length;

  const render = state.lastRender;
  const renderMatchesContent =
    Boolean(render?.outputPath) &&
    (!render?.projectContentHash || render.projectContentHash === contentHash);
  const hasValidRender = Boolean(render?.verified) && renderMatchesContent;

  const approval = meta.activeApproval;
  const hasValidApproval =
    Boolean(meta.approved) &&
    Boolean(approval) &&
    approval!.contentHash === contentHash &&
    approval!.ratio === state.ratio &&
    hasValidRender;

  const blockers = findings.filter((f) => f.severity === "blocker");

  let stage: NleDeliveryStage;
  let label: string;
  let nextAction: string;

  if (actualClipCount === 0 && missingShotCount === 0) {
    stage = "script_draft";
    label = "脚本草稿";
    nextAction = "导入素材或前往分镜生成画面";
  } else if (actualClipCount === 0 || missingShotCount > 0 || mockCount > 0) {
    stage = "needs_assets";
    label = "待补素材";
    nextAction =
      missingShotCount > 0
        ? `补齐 ${missingShotCount} 个缺失镜头`
        : mockCount > 0
          ? "替换演练模拟素材为真实素材"
          : "为分镜导入或生成画面";
  } else if (hasValidApproval && blockers.length === 0) {
    stage = "approved";
    label = "已核准";
    nextAction = "可交付发布或归档复用";
  } else if (hasValidRender && blockers.length === 0) {
    stage = "pending_approval";
    label = "待人工确认";
    nextAction = "审看成片并在审查页签收核准";
  } else if (render?.outputPath && (!render.verified || !renderMatchesContent)) {
    stage = "rendered_unchecked";
    label = renderMatchesContent ? "已渲染待检查" : "工程已修改待重渲";
    nextAction = renderMatchesContent ? "检查渲染告警并重新核验" : "重新渲染最新时间线";
  } else {
    stage = "previewable";
    label = "可预览";
    nextAction = blockers.length > 0 ? `修复：${blockers[0]!.title}` : "预览确认后导出 MP4";
  }

  return {
    stage,
    label,
    contentHash,
    missingShotCount,
    fallbackCount,
    failedCount,
    mockCount,
    actualClipCount,
    hasValidRender,
    hasValidApproval,
    nextAction,
    findings,
  };
}

export function computeVideoOsWorldStatus(state: NleProjectState) {
  const meta = ensureVideoOsMeta(state);
  const { totalDurationSec } = computeV1TimelineLayout(state.videoTrack);
  const allFindings = auditNleTimelineHealth(state);
  const resolvedSet = new Set(meta.resolvedFindingIds);
  const unresolvedFindings = allFindings.filter((f) => !resolvedSet.has(f.id));
  const blockers = unresolvedFindings.filter((f) => f.severity === "blocker").length;
  const warns = unresolvedFindings.filter((f) => f.severity === "warn").length;
  const delivery = computeNleDeliverySummary(state);

  const filledScenes = meta.scenes.filter((s) => s.scriptText.trim().length > 0).length;
  const storyScore = Math.round((filledScenes / Math.max(1, meta.scenes.length)) * 100);
  const visualScore =
    state.videoTrack.length > 0
      ? Math.max(40, 100 - state.videoTrack.filter((c) => c.fit === "contain").length * 8 - (state.missingShots?.length ?? 0) * 15)
      : 45;
  const audioScore =
    state.voiceoverTrack.length > 0 || state.bgmTrack.length > 0
      ? Math.max(
          35,
          98 -
            (unresolvedFindings.some((f) => f.code === "av_duration_mismatch") ? 14 : 0) -
            (unresolvedFindings.some((f) => f.code === "voiceover_truncated") ? 35 : 0),
        )
      : 60;
  const continuityScore = Math.max(20, 100 - blockers * 28 - warns * 9);

  return {
    meta,
    totalDurationSec,
    storyScore,
    visualScore,
    audioScore,
    continuityScore,
    allFindings,
    unresolvedFindings,
    delivery,
  };
}
