/**
 * 音频鼓点（Beat Peak）检测与多轨时间线自动卡点引擎：
 * 基于 Rust `nle_extract_audio_peaks` 提取的归一化包络（0.08..1.0），
 * 结合局部滑窗平均能量自适应阈值筛选重音脉冲点，将 V1 镜头时长、转场与 V2 花字起始点吸附到鼓点上。
 */
import type { NleShotSegment } from "./nle-api";
import { computeV1TimelineLayout, makeNleId, resolveMasterClockTarget } from "./nle-engine";
import type {
  NleMissingShotSlot,
  NleProjectState,
  NleTransitionKind,
  NleVideoClip,
} from "./nle-types";

const ROUND2 = (v: number) => Math.round(v * 100) / 100;
const ROUND3 = (v: number) => Math.round(v * 1000) / 1000;

export type BeatEnergyLevel = "calm" | "medium" | "intense";
export type MusicalArcRole = "intro" | "build_up" | "silence_drop" | "drop_climax" | "button_outro";

export interface EnergyBeatWindow {
  start: number;
  end: number;
  durationSec: number;
  energy: BeatEnergyLevel;
  arcRole?: MusicalArcRole;
  transitionAfter: NleTransitionKind;
  transitionDuration: number;
}

/**
 * 从归一化波形振幅包络中识别显著重音鼓点时间戳（单位：秒）。
 */
export function detectBeatTimestampsFromPeaks(
  peaks: readonly number[],
  durationSec: number,
  options?: { minGapSec?: number; sensitivity?: number; maxBeats?: number; allowFlatFallback?: boolean },
): number[] {
  if (!Array.isArray(peaks) || peaks.length < 4 || !Number.isFinite(durationSec) || durationSec <= 0.3) {
    return [];
  }
  const minGapSec = Math.max(0.25, options?.minGapSec ?? 0.55);
  const sensitivity = Math.max(1.05, options?.sensitivity ?? 1.18);
  const defaultMaxBeats = Math.max(96, Math.ceil(durationSec * 2));
  const maxBeats = Math.max(4, options?.maxBeats ?? defaultMaxBeats);
  const len = peaks.length;
  const radius = Math.max(2, Math.floor(len / 32));

  const beats: number[] = [];
  let lastBeat = -minGapSec;

  for (let i = 1; i < len - 1; i++) {
    const cur = peaks[i];
    if (cur < peaks[i - 1] || cur <= peaks[i + 1]) continue;

    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(len - 1, i + radius); j++) {
      sum += peaks[j];
      cnt += 1;
    }
    const localAvg = cnt > 0 ? sum / cnt : cur;
    if (cur < Math.max(0.22, localAvg * sensitivity)) continue;

    const t = ROUND2((i / (len - 1)) * durationSec);
    if (t < 0.25 || t - lastBeat < minGapSec) continue;
    beats.push(t);
    lastBeat = t;
    if (beats.length >= maxBeats) break;
  }

  // 若音频本身平缓（例如舒缓钢琴垫乐），仅在允许平缓回退时按均衡节拍切出稳态标记
  if (beats.length < 2 && options?.allowFlatFallback !== false) {
    const step = Math.max(1.2, Math.min(3.0, durationSec / Math.max(4, Math.round(durationSec / 2.4))));
    const even: number[] = [];
    for (let t = step; t < durationSec - 0.25 && even.length < maxBeats; t += step) {
      even.push(ROUND2(t));
    }
    return even;
  }

  return beats;
}

/**
 * 读取主配乐（优先 A2 BGM，其次在明确需要时读取完整 A1 口播范围）在时间线坐标系下的鼓点位置。
 * 不再只取 `voiceoverTrack[0]` 忽略后续配音，也不再在无波形时伪造鼓点。
 */
export function resolveProjectBeatMarkers(
  state: NleProjectState,
  minGapSec = 0.55,
): number[] {
  const clock = resolveMasterClockTarget(state);
  if (state.bgmTrack.length > 0) {
    const out: number[] = [];
    for (const bgm of state.bgmTrack) {
      if (!bgm.waveformPeaks || bgm.waveformPeaks.length < 4) continue;
      const clipSpan = Math.max(0.5, bgm.sourceEnd - bgm.sourceStart);
      const srcDur = Math.max(clipSpan, bgm.sourceDuration || clipSpan);
      const peaks =
        srcDur > clipSpan + 0.5 && bgm.waveformPeaks.length >= 16
          ? (() => {
              const i0 = Math.max(0, Math.floor((bgm.sourceStart / srcDur) * bgm.waveformPeaks!.length));
              const i1 = Math.min(
                bgm.waveformPeaks!.length,
                Math.max(i0 + 6, Math.ceil((bgm.sourceEnd / srcDur) * bgm.waveformPeaks!.length)),
              );
              return bgm.waveformPeaks!.slice(i0, i1);
            })()
          : bgm.waveformPeaks;
      const localBeats = detectBeatTimestampsFromPeaks(peaks, clipSpan, { minGapSec });
      for (const b of localBeats) {
        out.push(ROUND2(bgm.timelineStart + b));
      }
    }
    return Array.from(new Set(out)).sort((a, b) => a - b);
  }

  if (state.voiceoverTrack.length > 0) {
    const out: number[] = [];
    for (const vo of state.voiceoverTrack) {
      const clipSpan = Math.max(0.5, vo.sourceEnd - vo.sourceStart);
      if (vo.waveformPeaks && vo.waveformPeaks.length >= 4) {
        const localBeats = detectBeatTimestampsFromPeaks(vo.waveformPeaks, clipSpan, { minGapSec });
        for (const b of localBeats) {
          out.push(ROUND2(vo.timelineStart + b));
        }
      }
      const end = ROUND2(vo.timelineStart + clipSpan);
      if (end > 0.2 && end < clock.targetDurationSec - 0.15) {
        out.push(end);
      }
    }
    return Array.from(new Set(out)).sort((a, b) => a - b);
  }

  return [];
}

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0.3;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0.3;
}

/**
 * 结合音频包络能量把孤立鼓点整理为呼吸感节奏窗：
 * - 平缓抒情段合并过密节拍（2.2–4.2s），优先干净硬切/微叠化，告别机械全片白闪；
 * - 强鼓点波峰切分为高能快剪窗，仅在真实能量跃升点触发短 flash / zoom。
 */
export function buildEnergyAwareBeatWindows(
  peaks: readonly number[],
  durationSec: number,
  beats: readonly number[],
  options?: { fastCutFlash?: boolean },
): EnergyBeatWindow[] {
  const validBeats = Array.from(new Set(beats.filter((b) => Number.isFinite(b) && b > 0.25 && b < durationSec - 0.2)))
    .sort((a, b) => a - b);
  const rawBounds = [0, ...validBeats, ROUND2(Math.max(1.2, durationSec))];
  const median = Math.max(0.12, computeMedian(peaks));
  const fastCutFlash = options?.fastCutFlash ?? true;

  const sampleWindowEnergy = (t0: number, t1: number): { avg: number; peakAtStart: number } => {
    if (!peaks.length || durationSec <= 0) return { avg: 0.35, peakAtStart: 0.35 };
    const span = Math.max(0.5, durationSec);
    const wrapT0 = ((t0 % span) + span) % span;
    const wrapT1 = t1 <= span ? t1 : ((t1 % span) + span) % span;
    const i0 = Math.max(0, Math.min(peaks.length - 1, Math.floor((wrapT0 / span) * (peaks.length - 1))));
    const i1 = Math.max(i0, Math.min(peaks.length - 1, Math.ceil(((wrapT1 >= wrapT0 ? wrapT1 : span) / span) * (peaks.length - 1))));
    let sum = 0;
    for (let i = i0; i <= i1; i++) sum += peaks[i] ?? 0;
    const avg = sum / Math.max(1, i1 - i0 + 1);
    const boundaryIdx = Math.max(0, Math.min(peaks.length - 1, Math.round((wrapT1 / span) * (peaks.length - 1))));
    const peakAtStart = Math.max(
      peaks[Math.max(0, boundaryIdx - 1)] ?? 0,
      peaks[boundaryIdx] ?? 0,
      peaks[Math.min(peaks.length - 1, boundaryIdx + 1)] ?? 0,
    );
    return { avg, peakAtStart };
  };

  // 控制单镜最小时长，消除 <0.85s 过碎切镜带来的抖动与跳切感，同时保留足够节奏推进
  const minBeatSpan = fastCutFlash ? 0.85 : 0.7;
  const mergedBounds: number[] = [0];
  for (let i = 1; i < rawBounds.length; i++) {
    const prevT = mergedBounds[mergedBounds.length - 1] ?? 0;
    const candT = rawBounds[i]!;
    const span = candT - prevT;
    const isLast = i === rawBounds.length - 1;
    if (span < minBeatSpan && !isLast) continue;
    const { avg, peakAtStart } = sampleWindowEnergy(prevT, candT);
    const isIntense = peakAtStart >= median * 1.32 || avg >= median * 1.15;
    const isDynamicFlash = fastCutFlash && isIntense && span >= 0.9;
    if (!isLast && !isDynamicFlash && span < 2.1 && (rawBounds[i + 1] ?? candT) - prevT <= 4.2) {
      continue;
    }
    if (isLast && span < 0.8 && mergedBounds.length > 1) {
      mergedBounds[mergedBounds.length - 1] = candT;
    } else {
      mergedBounds.push(candT);
    }
  }

  const windows: EnergyBeatWindow[] = [];
  const showoffTransitions: NleTransitionKind[] = [
    "diag_tl",
    "split_v",
    "diag_tr",
    "split_h",
    "zoom",
    "slice",
  ];
  for (let i = 0; i < mergedBounds.length - 1; i++) {
    const start = ROUND2(mergedBounds[i]!);
    const end = ROUND2(mergedBounds[i + 1]!);
    const dur = ROUND2(Math.max(minBeatSpan, end - start));
    const { avg, peakAtStart } = sampleWindowEnergy(start, end);
    const energy: BeatEnergyLevel =
      peakAtStart >= median * 1.32 || avg >= median * 1.15
        ? "intense"
        : avg >= median * 0.92
          ? "medium"
          : "calm";

    const isLast = i === mergedBounds.length - 2;
    let transitionAfter: NleTransitionKind = "none";
    let transitionDuration = 0;
    if (!isLast && fastCutFlash) {
      if (energy === "intense") {
        // 用斜切劈屏、上下合拢、左右开合与推进替代短促硬闪白，转场给足 0.30–0.38s 丝滑完成
        transitionAfter = showoffTransitions[i % showoffTransitions.length]!;
        transitionDuration = dur <= 1.05 ? 0.28 : 0.36;
      } else if (energy === "medium") {
        transitionAfter = i % 2 === 0 ? "diag_tr" : "smooth";
        transitionDuration = 0.34;
      } else if (energy === "calm" && dur >= 2.0) {
        // 用丝滑 alpha 叠化/斜切代替噪点颗粒感 dissolve，彻底消除雪景脸部噪点
        transitionAfter = i % 2 === 0 ? "diag_tl" : "fade";
        transitionDuration = 0.42;
      }
    }
    windows.push({
      start,
      end,
      durationSec: dur,
      energy,
      transitionAfter,
      transitionDuration,
    });
  }
  return windows;
}

function remapTracksToNewV1Slots(
  state: NleProjectState,
  oldSlots: ReturnType<typeof computeV1TimelineLayout>["slots"],
  nextVideoTrack: NleVideoClip[],
  preserveVoiceoverAndSubtitles: boolean,
): { nextVideoTrack: NleVideoClip[]; nextOverlays: NleProjectState["overlayTrack"]; nextSubtitles: NleProjectState["subtitleTrack"]; totalDurationSec: number } {
  const newLayout = computeV1TimelineLayout(nextVideoTrack);
  const newSlots = newLayout.slots;
  const totalDurationSec = newLayout.totalDurationSec;

  if (preserveVoiceoverAndSubtitles) {
    // 旁白/口播主时钟模式下：配音与绑定字幕绝对锚定语音时间码，画面重排不得挤叠或搬移字幕与口播！
    return {
      nextVideoTrack,
      nextOverlays: (state.overlayTrack ?? []).map((ov) => ({
        ...ov,
        timelineStart: ROUND2(Math.min(Math.max(0, totalDurationSec - 0.5), ov.timelineStart)),
      })),
      nextSubtitles: state.subtitleTrack.map((s) => ({ ...s })),
      totalDurationSec,
    };
  }

  const oldSpanTotal = oldSlots.length > 0 ? oldSlots[oldSlots.length - 1]!.timelineEnd : 0;
  const nonVoSubMax = (state.subtitleTrack ?? [])
    .filter((s) => !s.lockedToVoiceover && !s.voiceoverClipId)
    .reduce((mx, s) => Math.max(mx, s.end), 0);
  const subsAlreadyFitTarget =
    nonVoSubMax > oldSpanTotal + 1.0 && nonVoSubMax <= totalDurationSec + 0.5;

  const remapIntervalToSlots = (origStart: number, origEnd: number): { start: number; end: number } => {
    const origDur = Math.max(0.4, origEnd - origStart);
    if (oldSlots.length === 0 || newSlots.length === 0 || oldSpanTotal <= 0.2) {
      const clampedStart = ROUND2(Math.max(0, Math.min(Math.max(0, totalDurationSec - 0.45), origStart)));
      return {
        start: clampedStart,
        end: ROUND2(Math.min(totalDurationSec, clampedStart + origDur)),
      };
    }
    // 按旧时间轴总长的比例映射到新时间轴，防止超出旧短片尾的字幕全部坍缩挤压到最后一镜
    const ratioStart = Math.max(0, Math.min(0.98, origStart / oldSpanTotal));
    const ratioEnd = Math.max(ratioStart, Math.min(1, origEnd / oldSpanTotal));
    const rawStart = ROUND2(ratioStart * totalDurationSec);
    // 贴近新镜头起点 ±0.2s 时温和吸附，其余保持乐句自然落点
    const nearestSlot = newSlots.find((s) => Math.abs(s.timelineStart - rawStart) <= 0.22);
    const maxAllowedStart = Math.max(0, totalDurationSec - 0.45);
    const mappedStart = ROUND2(
      Math.max(0, Math.min(maxAllowedStart, nearestSlot ? nearestSlot.timelineStart : rawStart)),
    );
    const scaledDur = ROUND2(Math.max(0.45, (ratioEnd - ratioStart) * totalDurationSec));
    const mappedEnd = ROUND2(Math.min(totalDurationSec, Math.max(mappedStart + 0.45, mappedStart + scaledDur)));
    return { start: mappedStart, end: mappedEnd };
  };

  const ovMaxEnd = (state.overlayTrack ?? []).reduce(
    (mx, o) => Math.max(mx, o.timelineStart + o.durationSec),
    0,
  );
  const overlaysAlreadyFitTarget =
    ovMaxEnd > oldSpanTotal + 1.0 && ovMaxEnd <= totalDurationSec + 0.5;

  const nextOverlays = (state.overlayTrack ?? []).map((ov) => {
    if (overlaysAlreadyFitTarget) {
      const nearest = newSlots.find((s) => Math.abs(s.timelineStart - ov.timelineStart) <= 0.18);
      const st = ROUND2(
        Math.max(0, Math.min(Math.max(0, totalDurationSec - 0.4), nearest ? nearest.timelineStart : ov.timelineStart)),
      );
      const dur = ROUND2(Math.max(0.35, Math.min(totalDurationSec - st, ov.durationSec)));
      return { ...ov, timelineStart: st, durationSec: dur };
    }
    const mapped = remapIntervalToSlots(ov.timelineStart, ov.timelineStart + ov.durationSec);
    return {
      ...ov,
      timelineStart: mapped.start,
      durationSec: ROUND2(Math.max(0.45, mapped.end - mapped.start)),
    };
  });

  // 即使在音乐模式下，也要保证字幕在 0..totalDurationSec 内分布舒展、不重叠且永不倒挂
  const rawSubs = (state.subtitleTrack ?? []).map((sub) => {
    if (sub.lockedToVoiceover || sub.voiceoverClipId) {
      return { ...sub };
    }
    if (subsAlreadyFitTarget) {
      const nearest = newSlots.find((s) => Math.abs(s.timelineStart - sub.start) <= 0.2);
      const start = ROUND2(
        Math.max(0, Math.min(Math.max(0, totalDurationSec - 0.45), nearest ? nearest.timelineStart : sub.start)),
      );
      const end = ROUND2(Math.min(totalDurationSec, Math.max(start + 0.45, sub.end)));
      return { ...sub, start, end };
    }
    const mapped = remapIntervalToSlots(sub.start, sub.end);
    return {
      ...sub,
      start: mapped.start,
      end: ROUND2(Math.min(totalDurationSec, Math.max(mapped.start + 0.45, mapped.end))),
    };
  });
  const nextSubtitles = [...rawSubs].sort((a, b) => a.start - b.start);
  for (let i = 1; i < nextSubtitles.length; i++) {
    const prev = nextSubtitles[i - 1]!;
    const cur = nextSubtitles[i]!;
    if (cur.start < prev.end) {
      if (cur.start - prev.start >= 0.4) {
        prev.end = ROUND2(cur.start);
      } else {
        const span = Math.max(0.45, cur.end - cur.start);
        const maxStart = Math.max(0, totalDurationSec - 0.45);
        cur.start = ROUND2(Math.min(maxStart, prev.end));
        if (cur.start < prev.end && prev.end - prev.start > 0.45) {
          prev.end = ROUND2(Math.max(prev.start + 0.4, cur.start));
        }
        cur.end = ROUND2(Math.min(totalDurationSec, Math.max(cur.start + 0.4, cur.start + span)));
      }
    }
  }

  return { nextVideoTrack, nextOverlays, nextSubtitles, totalDurationSec };
}

export interface EnergyArcSegment {
  startSec: number;
  endSec: number;
  level: BeatEnergyLevel;
  normalized: number;
}

/**
 * 将音频波形包络聚合为时间线顶部「能量热力弧（Energy Arc）」分段，区分抒情(calm)/中速(medium)/高燃(intense)段落。
 */
export function computeEnergyArcSegments(
  peaks: readonly number[],
  durationSec: number,
  segmentCount = 24,
): EnergyArcSegment[] {
  if (!Array.isArray(peaks) || peaks.length < 4 || !Number.isFinite(durationSec) || durationSec <= 0.3) {
    return [];
  }
  const bins = Math.max(4, Math.min(48, Math.round(segmentCount), peaks.length));
  const med = computeMedian(peaks);
  const calmThresh = Math.max(0.22, med * 0.88);
  const intenseThresh = Math.max(0.45, med * 1.24);
  const segDur = durationSec / bins;
  const segments: EnergyArcSegment[] = [];

  for (let b = 0; b < bins; b++) {
    const startIdx = Math.floor((b / bins) * peaks.length);
    const endIdx = Math.max(startIdx + 1, Math.floor(((b + 1) / bins) * peaks.length));
    let sum = 0;
    let peak = 0;
    for (let i = startIdx; i < endIdx; i++) {
      const v = peaks[i] ?? 0;
      sum += v;
      if (v > peak) peak = v;
    }
    const avg = sum / Math.max(1, endIdx - startIdx);
    const score = avg * 0.65 + peak * 0.35;
    const level: BeatEnergyLevel =
      score >= intenseThresh ? "intense" : score <= calmThresh ? "calm" : "medium";
    segments.push({
      startSec: ROUND2(b * segDur),
      endSec: ROUND2((b + 1) * segDur),
      level,
      normalized: ROUND2(Math.min(1, Math.max(0.08, score))),
    });
  }
  return segments;
}

/**
 * 为旁白主时钟构造与口播/间隙严密对齐的节奏窗口：
 * - 不得丢弃或缩短任何一段有效口播；
 * - 仅在单段语音内部且开启快切时按足够宽的节拍点细分，确保每段语音完整覆盖。
 */
function buildVoiceoverAnchoredWindows(
  state: NleProjectState,
  targetDurationSec: number,
  peaks: readonly number[],
  beats: readonly number[],
  options?: { fastCutFlash?: boolean },
): EnergyBeatWindow[] {
  const sortedVo = [...state.voiceoverTrack].sort((a, b) => a.timelineStart - b.timelineStart);
  if (sortedVo.length === 0) {
    return buildChunkedBeatWindows(peaks, targetDurationSec, beats, options);
  }

  const bounds: number[] = [0];
  for (const vo of sortedVo) {
    const vs = ROUND3(Math.max(0, vo.timelineStart));
    const ve = ROUND3(Math.max(vs + 0.5, vo.timelineStart + (vo.sourceEnd - vo.sourceStart)));
    const prev = bounds[bounds.length - 1] ?? 0;
    if (vs - prev >= 0.8) {
      bounds.push(vs);
    }
    if (options?.fastCutFlash && beats.length > 0 && ve - vs >= 3.2) {
      for (const b of beats) {
        const last = bounds[bounds.length - 1] ?? 0;
        if (b >= last + 1.2 && b <= ve - 1.2) {
          bounds.push(ROUND3(b));
        }
      }
    }
    const curLast = bounds[bounds.length - 1] ?? 0;
    if (ve - curLast >= 0.65) {
      bounds.push(ve);
    } else if (bounds.length > 1) {
      bounds[bounds.length - 1] = ve;
    } else {
      bounds.push(ve);
    }
  }
  const finalEnd = ROUND3(Math.max(targetDurationSec, bounds[bounds.length - 1] ?? 0));
  const lastB = bounds[bounds.length - 1] ?? 0;
  if (finalEnd - lastB >= 0.5) {
    bounds.push(finalEnd);
  } else if (bounds.length > 1) {
    bounds[bounds.length - 1] = finalEnd;
  }

  const allowFlash = Boolean(options?.fastCutFlash ?? state.timelinePolicy?.allowFastCutFlash ?? false);
  const windows: EnergyBeatWindow[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = ROUND3(bounds[i]!);
    const end = ROUND3(bounds[i + 1]!);
    const dur = ROUND3(Math.max(0.5, end - start));
    const isLast = i === bounds.length - 2;
    windows.push({
      start,
      end,
      durationSec: dur,
      energy: "medium",
      transitionAfter: !isLast && allowFlash && dur >= 2.2 && i % 2 === 1 ? "dissolve" : "none",
      transitionDuration: !isLast && allowFlash && dur >= 2.2 && i % 2 === 1 ? 0.24 : 0,
    });
  }
  return windows;
}

/**
 * 电影语法 V2 五段曲式节奏窗构建（严格遵循「80% 重拍干净硬切 + 高潮前静音留白（Silence Drop-Out）+ 1~2 处克制转折」）：
 * - intro (0..24%): 舒展起势建立空间，硬切/微淡入
 * - build_up (24..48%): 渐密蓄力，纯干净硬切
 * - silence_drop (48..56%): 抽空配乐留出 0.55–0.95s 角色屏息定格窗，紧接高潮引爆
 * - drop_climax (56..86%): 重拍 80%+ 干净硬切连击，仅在中段转折点给 1 处克制顺滑转场
 * - button_outro (86..100%): 温柔余韵长镜收口
 */
export function buildFilmGrammarArcWindows(
  peaks: readonly number[],
  durationSec: number,
  beats: readonly number[],
): EnergyBeatWindow[] {
  const safeTotal = Math.max(1.2, ROUND2(durationSec));
  const validBeats = Array.from(
    new Set(beats.filter((b) => Number.isFinite(b) && b > 0.35 && b < safeTotal - 0.35)),
  ).sort((a, b) => a - b);
  const rawBounds = [0, ...validBeats, safeTotal];
  const merged: number[] = [0];

  for (let i = 1; i < rawBounds.length; i++) {
    const prevT = merged[merged.length - 1] ?? 0;
    const candT = rawBounds[i]!;
    const span = candT - prevT;
    const isLast = i === rawBounds.length - 1;
    const midRatio = (prevT + span * 0.5) / safeTotal;

    const minSpanForZone =
      midRatio < 0.24
        ? 2.2
        : midRatio < 0.48
          ? 1.25
          : midRatio < 0.56
            ? 0.58
            : midRatio < 0.86
              ? 1.05
              : 2.0;

    if (!isLast && span < minSpanForZone) continue;
    if (isLast && span < 0.85 && merged.length > 1) {
      merged[merged.length - 1] = candT;
    } else {
      merged.push(candT);
    }
  }

  if (merged.length < 2) {
    merged.push(safeTotal);
  }

  const median = Math.max(0.12, computeMedian(peaks));
  let assignedSilenceDrop = false;
  const rawWindows: EnergyBeatWindow[] = [];

  for (let i = 0; i < merged.length - 1; i++) {
    const start = ROUND2(merged[i]!);
    const end = ROUND2(merged[i + 1]!);
    const dur = ROUND2(Math.max(0.55, end - start));
    const midRatio = (start + dur * 0.5) / safeTotal;

    let arcRole: MusicalArcRole;
    if (midRatio < 0.24) {
      arcRole = "intro";
    } else if (midRatio < 0.48) {
      arcRole = "build_up";
    } else if (!assignedSilenceDrop && midRatio >= 0.48 && midRatio <= 0.62 && dur <= 1.35) {
      arcRole = "silence_drop";
      assignedSilenceDrop = true;
    } else if (midRatio < 0.86) {
      arcRole = "drop_climax";
    } else {
      arcRole = "button_outro";
    }

    const i0 = peaks.length ? Math.floor((start / safeTotal) * (peaks.length - 1)) : 0;
    const i1 = peaks.length ? Math.ceil((end / safeTotal) * (peaks.length - 1)) : 0;
    let avg = 0.35;
    if (peaks.length > 0) {
      let s = 0;
      for (let k = Math.max(0, i0); k <= Math.min(peaks.length - 1, i1); k++) {
        s += peaks[k] ?? 0;
      }
      avg = s / Math.max(1, i1 - i0 + 1);
    }
    const energy: BeatEnergyLevel =
      arcRole === "drop_climax" || avg >= median * 1.15
        ? "intense"
        : arcRole === "intro" || arcRole === "button_outro"
          ? "calm"
          : "medium";

    rawWindows.push({
      start,
      end,
      durationSec: dur,
      energy,
      arcRole,
      transitionAfter: "none",
      transitionDuration: 0,
    });
  }

  // 若曲式切分后尚未指定 silence_drop 静音留白（例如整段节拍偏宽），从高潮前最后一个起势窗尾部裂出一个 0.7s 定格呼吸镜
  if (!assignedSilenceDrop && rawWindows.length >= 4) {
    const targetIdx = Math.max(
      1,
      Math.min(rawWindows.length - 2, Math.floor(rawWindows.length * 0.48)),
    );
    const w = rawWindows[targetIdx]!;
    if (w.durationSec >= 1.55) {
      const splitAt = ROUND2(w.end - 0.72);
      const first: EnergyBeatWindow = {
        ...w,
        end: splitAt,
        durationSec: ROUND2(splitAt - w.start),
      };
      const dropBreath: EnergyBeatWindow = {
        start: splitAt,
        end: w.end,
        durationSec: ROUND2(w.end - splitAt),
        energy: "calm",
        arcRole: "silence_drop",
        transitionAfter: "none",
        transitionDuration: 0,
      };
      rawWindows.splice(targetIdx, 1, first, dropBreath);
    } else {
      rawWindows[targetIdx] = { ...w, arcRole: "silence_drop" };
    }
  }

  // 克制原则：80%+ 纯干净硬切，仅在 intro 结束与 drop_climax 中腰最多各给 1 处温和转场
  const climaxIndices = rawWindows
    .map((w, idx) => (w.arcRole === "drop_climax" ? idx : -1))
    .filter((idx) => idx >= 0);
  if (climaxIndices.length >= 4) {
    const pivotIdx = climaxIndices[Math.floor(climaxIndices.length * 0.5)]!;
    if (pivotIdx < rawWindows.length - 1 && rawWindows[pivotIdx]!.durationSec >= 1.0) {
      rawWindows[pivotIdx]!.transitionAfter = "smooth";
      rawWindows[pivotIdx]!.transitionDuration = 0.28;
    }
  }
  const introLast = rawWindows.findIndex((w, i) => w.arcRole === "intro" && rawWindows[i + 1]?.arcRole !== "intro");
  if (introLast >= 0 && introLast < rawWindows.length - 1 && rawWindows[introLast]!.durationSec >= 1.8) {
    rawWindows[introLast]!.transitionAfter = "fade";
    rawWindows[introLast]!.transitionDuration = 0.36;
  }

  return rawWindows;
}

/**
 * 支持长片（>48s）的分段节奏窗构建：解除 48s 硬上限，长片按 36s 分段计算并无缝拼接，不截尾。
 */
export function buildChunkedBeatWindows(
  peaks: readonly number[],
  totalDurationSec: number,
  beats: readonly number[],
  options?: { fastCutFlash?: boolean },
): EnergyBeatWindow[] {
  const safeTotal = Math.max(1.2, totalDurationSec);
  if (safeTotal <= 44) {
    return buildEnergyAwareBeatWindows(peaks, safeTotal, beats, options);
  }
  const CHUNK_SEC = 36;
  const allWindows: EnergyBeatWindow[] = [];
  let cursor = 0;
  while (cursor < safeTotal - 0.2) {
    const chunkEnd = Math.min(safeTotal, cursor + CHUNK_SEC);
    const chunkSpan = chunkEnd - cursor;
    const i0 = peaks.length > 0 ? Math.floor((cursor / safeTotal) * peaks.length) : 0;
    const i1 = peaks.length > 0 ? Math.ceil((chunkEnd / safeTotal) * peaks.length) : 0;
    const subPeaks = peaks.length >= 4 ? peaks.slice(i0, Math.max(i0 + 4, i1)) : [];
    const subBeats = beats
      .filter((b) => b > cursor + 0.25 && b < chunkEnd - 0.2)
      .map((b) => ROUND3(b - cursor));
    const subWin = buildEnergyAwareBeatWindows(subPeaks, chunkSpan, subBeats, options);
    for (let wi = 0; wi < subWin.length; wi++) {
      const w = subWin[wi]!;
      const isGlobalLast = chunkEnd >= safeTotal - 0.2 && wi === subWin.length - 1;
      allWindows.push({
        ...w,
        start: ROUND3(cursor + w.start),
        end: ROUND3(cursor + w.end),
        transitionAfter: isGlobalLast ? "none" : w.transitionAfter,
        transitionDuration: isGlobalLast ? 0 : w.transitionDuration,
      });
    }
    cursor = chunkEnd;
  }
  return allWindows;
}

/**
 * 基于 FFmpeg 自然镜边界与评分结果，为每个主时钟窗口挑选不跨原片内切点的连续片段，彻底消除生硬重切、短时钟截断与字幕挤叠。
 */
export function composeSmartMashupFromShots(
  state: NleProjectState,
  shots: readonly NleShotSegment[],
  beats: readonly number[],
  peaks: readonly number[] = [],
  options?: {
    fastCutFlash?: boolean;
    pinnedKeys?: ReadonlySet<string>;
    excludedKeys?: ReadonlySet<string>;
    allowAutoSlowdown?: boolean;
    allowRepeatFiller?: boolean;
    enableSplitScreens?: boolean;
    editingGrammar?: "film_v2" | "flash_showoff";
  },
): {
  nextState: NleProjectState;
  snappedClips: number;
  snappedOverlays: number;
  snappedSubtitles: number;
  warnings: string[];
  missingShots: NleMissingShotSlot[];
} {
  const clock = resolveMasterClockTarget(state);
  const preserveVoiceover =
    clock.masterClock === "voiceover" ||
    clock.masterClock === "reading" ||
    state.voiceoverTrack.length > 0;
  const fullSpan = Math.max(1.2, clock.targetDurationSec);
  const effectivePeaks =
    peaks.length >= 4
      ? peaks
      : state.bgmTrack[0]?.waveformPeaks ?? state.voiceoverTrack[0]?.waveformPeaks ?? [];

  const allowFlash =
    options?.fastCutFlash ??
    state.timelinePolicy?.allowFastCutFlash ??
    false;
  const editingGrammar =
    options?.editingGrammar ??
    state.timelinePolicy?.editingGrammar ??
    "flash_showoff";

  const windows = preserveVoiceover && state.voiceoverTrack.length > 0
    ? buildVoiceoverAnchoredWindows(state, fullSpan, effectivePeaks, beats, { fastCutFlash: allowFlash })
    : editingGrammar === "film_v2"
      ? buildFilmGrammarArcWindows(effectivePeaks, fullSpan, beats)
      : buildChunkedBeatWindows(effectivePeaks, fullSpan, beats, { fastCutFlash: allowFlash });

  if (windows.length === 0 || shots.length === 0) {
    return snapV1AndOverlaysToBeats(state, beats, options);
  }

  const oldLayout = computeV1TimelineLayout(state.videoTrack);
  const templateByPath = new Map<string, NleVideoClip>();
  for (const clip of state.videoTrack) {
    if (!templateByPath.has(clip.sourcePath)) templateByPath.set(clip.sourcePath, clip);
  }
  const assetByPath = new Map(state.assets.map((a) => [a.sourcePath, a]));

  const keyOf = (s: Pick<NleShotSegment, "sourcePath" | "inSec">) =>
    `${s.sourcePath}#${s.inSec.toFixed(2)}`;
  const activeShots = options?.excludedKeys?.size
    ? shots.filter((s) => !options.excludedKeys!.has(keyOf(s)))
    : shots;
  const candidateShots = activeShots.length > 0 ? activeShots : shots;
  const healthyShots = candidateShots.filter((s) => s.score >= 0.4 && s.outSec > s.inSec + 0.55);
  const pool = healthyShots.length > 0 ? healthyShots : candidateShots;
  const usedCounts = new Map<number, number>();
  let lastSourcePath = "";
  let prevPickedShot: NleShotSegment | null = null;
  const pickedShotsByClip: Array<NleShotSegment | null> = [];
  const nextVideoTrack: NleVideoClip[] = [];
  const warnings: string[] = [];
  const missingShots: NleMissingShotSlot[] = [];
  const allowRepeatFiller =
    options?.allowRepeatFiller ?? state.timelinePolicy?.allowRepeatFiller ?? true;
  const allowAutoSlowdown =
    options?.allowAutoSlowdown ?? state.timelinePolicy?.allowAutoSlowdown ?? true;

  const targetPhaseForProgress = (ratio: number): "opening" | "rising" | "climax" | "ending" => {
    if (ratio < 0.36) return "opening";
    if (ratio < 0.52) return "rising";
    if (ratio < 0.86) return "climax";
    return "ending";
  };
  const phaseOrder: Record<"opening" | "rising" | "climax" | "ending", number> = {
    opening: 0,
    rising: 1,
    climax: 2,
    ending: 3,
  };

  for (let wi = 0; wi < windows.length; wi++) {
    const win = windows[wi]!;
    const winMidProgress = Math.min(1, Math.max(0, (win.start + win.durationSec * 0.5) / fullSpan));
    const winPhase = targetPhaseForProgress(winMidProgress);
    const isLast = wi === windows.length - 1;
    const transAfter = isLast ? "none" : win.transitionAfter;
    const transDur = isLast ? 0 : win.transitionDuration;
    const needTimelineDur = ROUND3(win.durationSec + (transAfter !== "none" ? transDur : 0));

    let bestIdx = -1;
    let bestScore = -Infinity;
    for (let si = 0; si < pool.length; si++) {
      const sh = pool[si]!;
      const used = usedCounts.get(si) ?? 0;
      if (!allowRepeatFiller && used > 0) continue;
      let pinBoost = options?.pinnedKeys?.has(keyOf(sh)) ? 2.0 : 0;
      const energyBonus = sh.energy === win.energy ? 0.55 : 0;
      let phaseBonus = 0;
      if (sh.phase) {
        const dist = Math.abs(phaseOrder[sh.phase] - phaseOrder[winPhase]);
        phaseBonus = dist === 0 ? 3.2 : dist === 1 ? 0.2 : -5.5;
      }
      const vlmTaggedBoost = sh.phase ? 0.6 : 0;

      // 电影语法视觉连续性评分（Eye-Trace 视线重合 + 景别递进 + 同向动势顺接 + 明度连续性）
      let continuityBonus = 0;
      if (prevPickedShot?.focalPoint && sh.focalPoint) {
        const dist = Math.hypot(
          prevPickedShot.focalPoint.x - sh.focalPoint.x,
          prevPickedShot.focalPoint.y - sh.focalPoint.y,
        );
        continuityBonus += dist <= 0.18 ? 1.25 : dist >= 0.45 ? -1.45 : 0;
      }
      if (sh.shotScale) {
        if (win.arcRole === "intro" && (sh.shotScale === "WS" || sh.shotScale === "MS")) {
          continuityBonus += 0.85;
        } else if (win.arcRole === "silence_drop" && (sh.shotScale === "CU" || sh.shotScale === "ECU")) {
          continuityBonus += 1.6;
        }
        if (prevPickedShot?.shotScale) {
          continuityBonus += prevPickedShot.shotScale === sh.shotScale ? -0.85 : 0.7;
        }
      }
      if (
        prevPickedShot?.motionDirection &&
        sh.motionDirection &&
        prevPickedShot.motionDirection !== "static" &&
        sh.motionDirection !== "static"
      ) {
        const pDir = prevPickedShot.motionDirection;
        const cDir = sh.motionDirection;
        if (pDir === cDir) {
          continuityBonus += 1.0;
        } else if (
          (pDir === "left" && cDir === "right") ||
          (pDir === "right" && cDir === "left") ||
          (pDir === "push" && cDir === "pull") ||
          (pDir === "pull" && cDir === "push")
        ) {
          continuityBonus -= 1.7;
        }
      }
      if (
        typeof prevPickedShot?.avgLuma === "number" &&
        typeof sh.avgLuma === "number" &&
        Math.abs(prevPickedShot.avgLuma - sh.avgLuma) > 0.28
      ) {
        continuityBonus -= 0.8;
      }

      const spanBonus =
        sh.durationSec >= needTimelineDur * 0.92
          ? 1.5
          : !allowAutoSlowdown
            ? -8.5
            : -0.4;
      const repeatPenalty = used * 1.45;
      const sameFilePenalty = pool.length > 1 && sh.sourcePath === lastSourcePath ? 0.65 : 0;
      const s =
        sh.score * 2.0 +
        pinBoost +
        energyBonus +
        phaseBonus +
        vlmTaggedBoost +
        continuityBonus +
        spanBonus -
        repeatPenalty -
        sameFilePenalty;
      if (s > bestScore) {
        bestScore = s;
        bestIdx = si;
      }
    }

    if (bestIdx < 0) {
      missingShots.push({
        shotId: makeNleId("miss"),
        shotIndex: wi,
        label: `第 ${wi + 1} 镜缺口`,
        timelineStart: win.start,
        targetDurationSec: win.durationSec,
        requestedMedia: "real_video",
        status: "missing_pending",
        reason: `候选镜头已用尽且不允许重复填充（区间 ${win.start.toFixed(2)}–${win.end.toFixed(2)}s）`,
      });
      warnings.push(`区间 ${win.start.toFixed(2)}–${win.end.toFixed(2)}s 缺少独立候选素材`);
      continue;
    }

    const picked = pool[bestIdx]!;
    const prevUse = usedCounts.get(bestIdx) ?? 0;
    usedCounts.set(bestIdx, prevUse + 1);
    lastSourcePath = picked.sourcePath;
    prevPickedShot = picked;
    pickedShotsByClip.push(picked);

    const tmpl = templateByPath.get(picked.sourcePath);
    const asset = assetByPath.get(picked.sourcePath);
    const isImage = tmpl?.mediaType === "image" || /\.(png|jpe?g|webp)$/i.test(picked.sourcePath);

    // 严格在单个自然镜 [inSec, outSec] 内部截取（避开首尾 2 帧原片切点毛刺），绝不跨内切点！
    const pad = picked.durationSec > 1.0 ? 0.08 : 0.02;
    const safeIn = ROUND2(picked.inSec + pad);
    const safeOut = ROUND2(Math.max(safeIn + 0.55, picked.outSec - pad));
    const safeSpan = ROUND2(safeOut - safeIn);

    let clipIn = safeIn;
    let clipOut = safeOut;
    let speed = 1.0;

    if (isImage) {
      clipIn = 0;
      clipOut = needTimelineDur;
    } else if (safeSpan >= needTimelineDur) {
      const center = safeIn + safeSpan * 0.5;
      clipIn = ROUND2(Math.max(safeIn, center - needTimelineDur * 0.5));
      clipOut = ROUND2(Math.min(safeOut, clipIn + needTimelineDur));
    } else if (allowAutoSlowdown && safeSpan / needTimelineDur >= 0.5) {
      speed = ROUND2(Math.max(0.5, Math.min(1.0, safeSpan / needTimelineDur)));
      clipIn = safeIn;
      clipOut = safeOut;
    } else {
      // 严禁在 allowAutoSlowdown === false 时暗自 0.5x 慢放拖慢画面节奏
      speed = 1.0;
      clipIn = safeIn;
      clipOut = safeOut;
      if (safeSpan < needTimelineDur - 0.1) {
        warnings.push(
          `镜头「${picked.label}」有效时长 ${safeSpan.toFixed(2)}s 短于窗口 ${needTimelineDur.toFixed(2)}s（已按策略禁用自动慢放）`,
        );
      }
    }

    const motionPreset = isImage ? (wi % 2 === 0 ? "zoom_in" : "zoom_out") : tmpl?.motionPreset;
    nextVideoTrack.push({
      id: makeNleId("v1"),
      assetId: tmpl?.assetId ?? asset?.id ?? makeNleId("asset"),
      sourcePath: picked.sourcePath,
      mediaType: isImage ? "image" : "video",
      label: picked.label,
      sourceStart: clipIn,
      sourceEnd: clipOut,
      sourceDuration: asset?.durationSec ?? Math.max(clipOut, picked.outSec, tmpl?.sourceDuration ?? 0),
      speed,
      volume: tmpl?.volume ?? 0,
      fit: tmpl?.fit ?? "cover",
      motionPreset,
      realization: isImage
        ? motionPreset && motionPreset !== "none"
          ? "image_2d_motion"
          : "still_image"
        : prevUse > 0
          ? "reused_asset"
          : "real_video_clip",
      production: {
        shotId: picked.label,
        shotIndex: wi,
        requestedMedia: isImage ? "ai_image" : "real_video",
        actualRealization: isImage
          ? motionPreset && motionPreset !== "none"
            ? "image_2d_motion"
            : "still_image"
          : prevUse > 0
            ? "reused_asset"
            : "real_video_clip",
        sourceInSec: clipIn,
        sourceOutSec: clipOut,
        ...(prevUse > 0 ? { fallbackReason: "候选镜头不足，复用已有素材片段", userApprovedFallback: false } : {}),
      },
      colorPreset: tmpl?.colorPreset ?? "warm_film",
      brightness: tmpl?.brightness ?? 0,
      contrast: tmpl?.contrast ?? 1,
      saturation: tmpl?.saturation ?? 1.06,
      transitionAfter: transAfter,
      transitionDuration: transDur,
      hasAudio: tmpl?.hasAudio ?? asset?.hasAudio ?? false,
      thumbs: picked.thumbPath ? [picked.thumbPath] : tmpl?.thumbs ?? asset?.thumbs ?? [],
    });
  }

  // 音乐主时钟模式下：若严格禁用慢放且个别自然镜偏短导致总长仍略低于目标时长，
  // 优先在同轨其它「拥有自然镜富余时长」的镜头安全边界 [inSec+pad, outSec-pad] 内顺延补足，绝不跨原片内切点！
  if (!preserveVoiceover && clock.masterClock === "music" && nextVideoTrack.length > 0) {
    let deficit = ROUND2(fullSpan - computeV1TimelineLayout(nextVideoTrack).totalDurationSec);
    if (deficit > 0.35) {
      for (let i = 0; i < nextVideoTrack.length && deficit > 0.12; i++) {
        const cur = nextVideoTrack[i]!;
        const sh = pickedShotsByClip[i];
        if (!sh || cur.mediaType !== "video") continue;
        const pad = sh.durationSec > 1.0 ? 0.08 : 0.02;
        const safeIn = ROUND2(sh.inSec + pad);
        const safeOut = ROUND2(Math.max(safeIn + 0.55, sh.outSec - pad));
        const headRoom = ROUND2(Math.max(0, cur.sourceStart - safeIn));
        const tailRoom = ROUND2(Math.max(0, safeOut - cur.sourceEnd));
        const available = ROUND2((headRoom + tailRoom) / Math.max(0.5, cur.speed || 1));
        if (available < 0.15) continue;
        const takeTimeline = ROUND2(Math.min(deficit, available, 2.2));
        const takeSrc = ROUND2(takeTimeline * Math.max(0.5, cur.speed || 1));
        const addTail = ROUND2(Math.min(tailRoom, takeSrc));
        const addHead = ROUND2(Math.min(headRoom, Math.max(0, takeSrc - addTail)));
        nextVideoTrack[i] = {
          ...cur,
          sourceStart: ROUND2(cur.sourceStart - addHead),
          sourceEnd: ROUND2(cur.sourceEnd + addTail),
        };
        deficit = ROUND2(deficit - ROUND2((addHead + addTail) / Math.max(0.5, cur.speed || 1)));
      }
    }
  }

  // 电影语法 V2：跨镜明度自动拉平 + Silence Drop 静音抽空 + J-Cut 音效/前导对齐 + 仅高潮首镜 1 处克制微冲
  let nextSilenceDrops = state.timelinePolicy?.silenceDropRanges;
  let nextBgmTrack = state.bgmTrack;
  if (editingGrammar === "film_v2" && !preserveVoiceover) {
    const lumaValues = pickedShotsByClip
      .map((s) => s?.avgLuma)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    const targetLuma = lumaValues.length > 0 ? computeMedian(lumaValues) : 0.48;
    for (let i = 0; i < nextVideoTrack.length; i++) {
      const sh = pickedShotsByClip[i];
      if (sh && typeof sh.avgLuma === "number" && Number.isFinite(sh.avgLuma)) {
        const delta = Math.max(-0.1, Math.min(0.1, (targetLuma - sh.avgLuma) * 0.45));
        if (Math.abs(delta) >= 0.015) {
          nextVideoTrack[i] = {
            ...nextVideoTrack[i]!,
            brightness: ROUND2(delta),
          };
        }
      }
    }
    const updatedSlots = computeV1TimelineLayout(nextVideoTrack).slots;
    const dropIndices = windows
      .map((w, idx) => (w.arcRole === "silence_drop" ? idx : -1))
      .filter((idx) => idx >= 0 && idx < updatedSlots.length);
    if (dropIndices.length > 0) {
      nextSilenceDrops = dropIndices.map((idx) => ({
        startSec: ROUND2(updatedSlots[idx]!.timelineStart),
        endSec: ROUND2(updatedSlots[idx]!.timelineEnd),
        label: "高潮前屏息留白 (Silence Drop)",
        reason: "intentional_pause" as const,
      }));
    }
    const dropClimaxIdx = windows.findIndex((w) => w.arcRole === "drop_climax");
    if (dropClimaxIdx >= 0 && nextVideoTrack[dropClimaxIdx]?.mediaType === "video") {
      nextVideoTrack[dropClimaxIdx] = {
        ...nextVideoTrack[dropClimaxIdx]!,
        impactFx: "zoom_punch",
      };
      const climaxStart = ROUND2(updatedSlots[dropClimaxIdx]?.timelineStart ?? windows[dropClimaxIdx]!.start);
      nextBgmTrack = state.bgmTrack.map((track) => {
        if (track.role !== "sfx") return track;
        const span = Math.max(0.1, track.sourceEnd - track.sourceStart);
        if (track.id.includes("riser") || track.label.includes("风") || track.label.includes("上升")) {
          // J-Cut：上升音效提前在静音窗末段收尾，严密撞入高潮第一帧
          return {
            ...track,
            timelineStart: ROUND2(Math.max(0, climaxStart - span)),
          };
        }
        if (track.id.includes("drop") || track.label.includes("重击") || track.label.includes("boom")) {
          return {
            ...track,
            timelineStart: ROUND2(Math.max(0, climaxStart - 0.02)),
          };
        }
        return track;
      });
    }
  } else if (
    allowFlash &&
    !preserveVoiceover &&
    options?.enableSplitScreens !== false &&
    nextVideoTrack.length >= 6
  ) {
    if (nextVideoTrack[0] && nextVideoTrack[0].mediaType === "video") {
      nextVideoTrack[0] = { ...nextVideoTrack[0], impactFx: "cinema_open" };
    }
    const distinctVideoSources = new Set(
      pool
        .filter((s) => !/\.(png|jpe?g|webp)$/i.test(s.sourcePath))
        .map((s) => s.sourcePath),
    );
    const rankedVideoPool = pool
      .filter((s) => !/\.(png|jpe?g|webp)$/i.test(s.sourcePath))
      .slice()
      .sort((a, b) => b.score - a.score);

    const pickShotWindow = (cand: NleShotSegment, dur: number) => {
      const cPad = cand.durationSec > 1.0 ? 0.08 : 0.02;
      const cIn = ROUND2(cand.inSec + cPad);
      const cOut = ROUND2(Math.min(cand.outSec - cPad, cIn + Math.max(dur, 0.8)));
      return {
        sourcePath: cand.sourcePath,
        sourceStart: cIn,
        sourceEnd: Math.max(cIn + 0.5, cOut),
        label: cand.label,
      };
    };

    if (distinctVideoSources.size >= 2) {
      const attachSplitAt = (
        clipIdx: number,
        mode: "split_tb" | "split_tb_merge" | "diag_slash" | "triptych_3",
        transAfter: NleTransitionKind,
        transDur: number,
        impactFx?: "none" | "zoom_punch" | "rgb_punch",
      ) => {
        const cur = nextVideoTrack[clipIdx];
        if (!cur || cur.mediaType !== "video") return;
        const needDur = Math.max(0.9, (cur.sourceEnd - cur.sourceStart) / Math.max(0.5, cur.speed || 1));
        const companionCand =
          rankedVideoPool.find((s) => s.sourcePath !== cur.sourcePath && s.durationSec >= needDur * 0.85) ??
          rankedVideoPool.find((s) => s.sourcePath !== cur.sourcePath);
        if (!companionCand) return;

        const thirdCand =
          mode === "triptych_3"
            ? rankedVideoPool.find(
                (s) =>
                  s.sourcePath !== cur.sourcePath &&
                  Math.abs(s.inSec - companionCand.inSec) > 4.0 &&
                  s.durationSec >= needDur * 0.8,
              ) ??
              rankedVideoPool.find((s) => Math.abs(s.inSec - companionCand.inSec) > 3.0)
            : undefined;

        const compColor = cur.sourcePath.includes("a0b") ? "vivid" : "cool_tech";
        nextVideoTrack[clipIdx] = {
          ...cur,
          splitMode: mode,
          ...(impactFx ? { impactFx } : {}),
          companionClip: {
            ...pickShotWindow(companionCand, needDur),
            colorPreset: compColor,
          },
          ...(thirdCand
            ? {
                thirdClip: {
                  ...pickShotWindow(thirdCand, needDur),
                  colorPreset: "warm_film",
                },
              }
            : {}),
          ...(clipIdx < nextVideoTrack.length - 1
            ? { transitionAfter: transAfter, transitionDuration: transDur }
            : {}),
        };
      };

      const tbIdx = Math.max(1, Math.min(nextVideoTrack.length - 4, Math.floor(nextVideoTrack.length * 0.34)));
      const tripIdx = Math.max(tbIdx + 2, Math.min(nextVideoTrack.length - 3, Math.floor(nextVideoTrack.length * 0.54)));
      const diagIdx = Math.max(tripIdx + 2, Math.min(nextVideoTrack.length - 2, Math.floor(nextVideoTrack.length * 0.74)));
      attachSplitAt(tbIdx, "split_tb_merge", "smooth", 0.34);
      if (tripIdx > tbIdx && tripIdx < nextVideoTrack.length - 1) {
        attachSplitAt(tripIdx, "triptych_3", "diag_tr", 0.36, "rgb_punch");
      }
      if (diagIdx > tripIdx && diagIdx < nextVideoTrack.length - 1) {
        attachSplitAt(diagIdx, "diag_slash", "diag_tl", 0.38, "zoom_punch");
      }
      for (let wi = Math.max(1, tbIdx); wi < nextVideoTrack.length; wi++) {
        const cur = nextVideoTrack[wi];
        if (!cur || cur.mediaType !== "video" || cur.impactFx) continue;
        const win = windows[wi];
        if (win?.energy === "intense") {
          nextVideoTrack[wi] = {
            ...cur,
            impactFx: wi % 2 === 0 ? "rgb_punch" : "zoom_punch",
          };
        }
      }
    }
  }

  const mapped = remapTracksToNewV1Slots(state, oldLayout.slots, nextVideoTrack, preserveVoiceover);
  const nextPolicy =
    editingGrammar === "film_v2"
      ? {
          ...(state.timelinePolicy ?? {
            creationMode: "music_mashup" as const,
            masterClock: "music" as const,
          }),
          editingGrammar: "film_v2" as const,
          ...(nextSilenceDrops ? { silenceDropRanges: nextSilenceDrops } : {}),
        }
      : state.timelinePolicy;

  return {
    nextState: {
      ...state,
      ...(nextPolicy ? { timelinePolicy: nextPolicy } : {}),
      videoTrack: mapped.nextVideoTrack,
      bgmTrack: nextBgmTrack,
      overlayTrack: mapped.nextOverlays,
      subtitleTrack: mapped.nextSubtitles,
      missingShots: [...(state.missingShots ?? []), ...missingShots],
    },
    snappedClips: mapped.nextVideoTrack.length,
    snappedOverlays: mapped.nextOverlays.length,
    snappedSubtitles: mapped.nextSubtitles.length,
    warnings,
    missingShots,
  };
}

/**
 * 按检测到的一组鼓点时间戳自动卡点重排 V1 镜头时长，
 * 旁白主时钟下严禁缩短覆盖语音区间或重映射绑定的口播字幕！
 */
export function snapV1AndOverlaysToBeats(
  state: NleProjectState,
  beats: readonly number[],
  options?: { fastCutFlash?: boolean },
): {
  nextState: NleProjectState;
  snappedClips: number;
  snappedOverlays: number;
  snappedSubtitles: number;
  warnings: string[];
  missingShots: NleMissingShotSlot[];
} {
  const validBeats = Array.from(new Set(beats.filter((b) => Number.isFinite(b) && b > 0.2))).sort(
    (a, b) => a - b,
  );
  const clock = resolveMasterClockTarget(state);
  const preserveVoiceover =
    clock.masterClock === "voiceover" ||
    clock.masterClock === "reading" ||
    state.voiceoverTrack.length > 0;

  if (validBeats.length === 0 || state.videoTrack.length === 0) {
    return {
      nextState: state,
      snappedClips: 0,
      snappedOverlays: 0,
      snappedSubtitles: 0,
      warnings: [],
      missingShots: state.missingShots ?? [],
    };
  }

  const oldLayout = computeV1TimelineLayout(state.videoTrack);
  const leadAudio = state.bgmTrack[0] ?? state.voiceoverTrack[0];
  const peaks = leadAudio?.waveformPeaks ?? [];
  const bgmSpan = state.bgmTrack.reduce(
    (mx, c) => Math.max(mx, c.timelineStart + (c.sourceEnd - c.sourceStart)),
    0,
  );
  const targetSpan = preserveVoiceover
    ? state.voiceoverTrack.length > 0
      ? ROUND3(Math.max(clock.targetDurationSec, 1.5))
      : Math.max(
          clock.targetDurationSec,
          oldLayout.totalDurationSec,
          (validBeats[validBeats.length - 1] ?? 0) + 1.8,
        )
    : bgmSpan > 0.5
      ? bgmSpan
      : Math.max(oldLayout.totalDurationSec, (validBeats[validBeats.length - 1] ?? 0) + 1.8);
  const allowFlash =
    options?.fastCutFlash ??
    state.timelinePolicy?.allowFastCutFlash ??
    false;

  const windows = preserveVoiceover && state.voiceoverTrack.length > 0
    ? buildVoiceoverAnchoredWindows(state, targetSpan, peaks, validBeats, { fastCutFlash: allowFlash })
    : buildChunkedBeatWindows(peaks, targetSpan, validBeats, { fastCutFlash: allowFlash });

  let sourceTrack = state.videoTrack;
  if (
    state.videoTrack.length === 1 &&
    state.videoTrack[0].mediaType === "video" &&
    oldLayout.totalDurationSec > 2.8 &&
    windows.length >= 2
  ) {
    const only = state.videoTrack[0];
    const speed = Math.min(2, Math.max(0.5, only.speed || 1));
    const slices: NleVideoClip[] = [];
    let cursorSrc = only.sourceStart;
    for (let wi = 0; wi < windows.length; wi++) {
      const segDur = windows[wi]!.durationSec;
      const rawNeed = ROUND2(segDur * speed);
      if (cursorSrc + 0.5 > only.sourceEnd) break;
      const segEnd = ROUND2(Math.min(only.sourceEnd, cursorSrc + rawNeed));
      slices.push({
        ...only,
        id: wi === 0 ? only.id : `${only.id}-beat-${wi}`,
        label: `${only.label} #${wi + 1}`,
        sourceStart: ROUND2(cursorSrc),
        sourceEnd: segEnd,
      });
      cursorSrc = segEnd;
    }
    if (slices.length >= 2) {
      sourceTrack = slices;
    }
  }

  const allStillImages =
    sourceTrack.length > 0 && sourceTrack.every((c) => c.mediaType === "image");
  const isOrderedStoryboard =
    allStillImages ||
    (sourceTrack.length >= 2 && sourceTrack.every((c) => typeof c.sceneIndex === "number"));

  let snappedClips = 0;
  const warnings: string[] = [];
  const nextVideoTrack = sourceTrack.map((clip, idx) => {
    let segDur = windows[idx % Math.max(1, windows.length)]?.durationSec ?? 1.8;
    let transAfter = windows[idx % Math.max(1, windows.length)]?.transitionAfter ?? ("none" as const);
    let transDur = windows[idx % Math.max(1, windows.length)]?.transitionDuration ?? 0;

    if (preserveVoiceover && isOrderedStoryboard && windows.length > sourceTrack.length) {
      const startW = Math.floor((idx * windows.length) / sourceTrack.length);
      const endW = Math.floor(((idx + 1) * windows.length) / sourceTrack.length);
      const sliceWins = windows.slice(startW, Math.max(startW + 1, endW));
      const lastW = sliceWins[sliceWins.length - 1];
      segDur = ROUND3(sliceWins.reduce((sum, w) => sum + w.durationSec, 0));
      transAfter = lastW?.transitionAfter ?? "dissolve";
      transDur = lastW?.transitionDuration ?? 0.35;
    } else if (preserveVoiceover && isOrderedStoryboard && windows.length < sourceTrack.length) {
      // 整段连续旁白（1 窗口）搭配多张分镜插画（3+ 幕）：按总时长均分给每幕，确保转场净跨度严格等于 targetSpan
      const n = sourceTrack.length;
      const transEach = 0.35;
      const totalNet = ROUND3(Math.max(n * 1.0, targetSpan));
      const baseNet = ROUND3(totalNet / n);
      segDur =
        idx === n - 1
          ? ROUND3(Math.max(0.8, totalNet - baseNet * (n - 1)))
          : baseNet;
      transAfter = idx === n - 1 ? "none" : "dissolve";
      transDur = idx === n - 1 ? 0 : transEach;
    }

    const isLast = idx === sourceTrack.length - 1;
    const transitionAfter = isLast ? ("none" as const) : transAfter;
    const transitionDuration = isLast ? 0 : transDur;
    const targetEffectiveDur = preserveVoiceover
      ? ROUND3(segDur + (transitionAfter !== "none" ? transitionDuration : 0))
      : segDur;

    const speed = clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, clip.speed || 1));
    const maxSpan =
      clip.mediaType === "image"
        ? Math.max(targetEffectiveDur, clip.sourceDuration)
        : Math.max(0.55, (clip.sourceDuration || clip.sourceEnd) - clip.sourceStart);
    let nextSpeed = speed;
    let clampedRawSpan = ROUND2(Math.min(maxSpan, targetEffectiveDur * speed));
    if (clip.mediaType === "video" && maxSpan < targetEffectiveDur * speed) {
      nextSpeed = ROUND2(Math.max(0.5, maxSpan / targetEffectiveDur));
      clampedRawSpan = ROUND2(maxSpan);
    }
    const nextEnd = ROUND2(clip.sourceStart + Math.max(0.5, clampedRawSpan));

    snappedClips += 1;

    return {
      ...clip,
      speed: nextSpeed,
      sourceEnd: nextEnd,
      sourceDuration:
        clip.mediaType === "image" ? Math.max(nextEnd, clip.sourceDuration) : clip.sourceDuration,
      transitionAfter,
      transitionDuration,
    };
  });

  const mapped = remapTracksToNewV1Slots(state, oldLayout.slots, nextVideoTrack, preserveVoiceover);
  const clampedBgmTrack =
    preserveVoiceover && state.voiceoverTrack.length > 0 && state.bgmTrack.length > 0
      ? state.bgmTrack.map((bgm) => {
          const v1Span = computeV1TimelineLayout(mapped.nextVideoTrack).totalDurationSec;
          const capEndTimeline = Math.max(v1Span, targetSpan);
          if (bgm.timelineStart >= capEndTimeline) return bgm;
          const maxClipSpan = ROUND3(Math.max(0.8, capEndTimeline - bgm.timelineStart));
          const curSpan = bgm.sourceEnd - bgm.sourceStart;
          if (curSpan <= maxClipSpan + 0.25) return bgm;
          return {
            ...bgm,
            sourceEnd: ROUND2(bgm.sourceStart + maxClipSpan),
            fadeOut: Math.max(0.6, Math.min(1.5, bgm.fadeOut || 0.8)),
          };
        })
      : state.bgmTrack;
  return {
    nextState: {
      ...state,
      videoTrack: mapped.nextVideoTrack,
      bgmTrack: clampedBgmTrack,
      overlayTrack: mapped.nextOverlays,
      subtitleTrack: mapped.nextSubtitles,
    },
    snappedClips,
    snappedOverlays: mapped.nextOverlays.length,
    snappedSubtitles: mapped.nextSubtitles.length,
    warnings,
    missingShots: state.missingShots ?? [],
  };
}
