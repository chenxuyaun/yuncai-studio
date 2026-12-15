/**
 * 云章「AI 视频导演」确定性工具运行时（Tool-Calling + ReAct 循环 + 规则兜底）。
 *
 * 原则：大模型只决策并调用结构化时间线工具，绝不手拼 FFmpeg 命令；
 * 所有改动均通过 `nle-engine.ts` 纯函数落地并生成可审计的 `NleDirectorToolImpact` 与 Undo 快照。
 */
import { isTauriEnv } from "../../saios/saios-api";
import { chatComplete } from "../../lib/api-chat";
import { alignVideoTrackToVoiceoverPacing } from "./nle-auto-producer";
import { generateNleBgmPreset, scanNleSmartCutShots } from "./nle-api";
import {
  composeSmartMashupFromShots,
  resolveProjectBeatMarkers,
  snapV1AndOverlaysToBeats,
} from "./nle-beat-sync";
import {
  auditNleTimelineHealth,
  computeV1TimelineLayout,
  createTextOverlayClip,
  extendOrTrimV1ClipWithRipple,
  formatNleTimecode,
  makeNleId,
  reorderVideoClips,
  resolveMasterClockTarget,
  resyncSubtitleCueWords,
  rippleDeleteV1Clip,
  takeNleSnapshot,
} from "./nle-engine";
import type {
  NleAudioClip,
  NleAudioGenPreset,
  NleColorPreset,
  NleDirectorChatMessage,
  NleDirectorContextAnchor,
  NleDirectorToolImpact,
  NleEditableSnapshot,
  NleFitMode,
  NleMotionPreset,
  NleProjectState,
  NleSubtitleMode,
  NleSubtitlePreset,
  NleTextOverlayStyle,
  NleTransitionKind,
  NleVideoClip,
} from "./nle-types";

export interface DirectorToolCall {
  name: string;
  args?: Record<string, unknown>;
}

export interface NleDirectorRunDeps {
  customLlm?: (prompt: string, system: string) => Promise<string | null>;
  generateAudioPreset?: (
    preset: NleAudioGenPreset,
    durationSec: number,
  ) => Promise<{
    sourcePath: string;
    durationSec: number;
    label: string;
    waveformPeaks?: number[];
  }>;
}

export interface AiDirectorTurnResult {
  nextState: NleProjectState;
  reply: string;
  impacts: NleDirectorToolImpact[];
  undoSnapshot?: NleEditableSnapshot;
  usedFallback: boolean;
}

const VALID_TRANSITIONS = new Set<NleTransitionKind>([
  "none",
  "fade",
  "slide",
  "up",
  "zoom",
  "wipe",
  "dissolve",
  "flash",
]);
const VALID_COLORS = new Set<NleColorPreset>(["none", "warm_film", "cool_tech", "vivid", "bw"]);
const VALID_MOTIONS = new Set<NleMotionPreset>([
  "none",
  "zoom_in",
  "zoom_out",
  "pan_left",
  "pan_right",
]);
const VALID_FITS = new Set<NleFitMode>(["cover", "contain", "blur_fill"]);
const VALID_SFX: Record<string, { preset: NleAudioGenPreset; dur: number }> = {
  sfx_boom: { preset: "sfx_boom", dur: 1.5 },
  sfx_whoosh: { preset: "sfx_whoosh", dur: 1.2 },
  sfx_pop: { preset: "sfx_pop", dur: 0.6 },
  sfx_ding: { preset: "sfx_ding", dur: 1.2 },
  warm_piano: { preset: "warm_piano", dur: 24 },
  rain_ambient: { preset: "rain_ambient", dur: 24 },
  lofi_pulse: { preset: "lofi_pulse", dur: 24 },
  tense_pad: { preset: "tense_pad", dur: 24 },
};

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function resolveTargetV1Clip(
  state: NleProjectState,
  args: Record<string, unknown>,
  anchors: readonly NleDirectorContextAnchor[],
): NleVideoClip | null {
  const clipId = typeof args.clipId === "string" ? args.clipId.trim() : "";
  if (clipId) {
    const exact = state.videoTrack.find((c) => c.id === clipId);
    if (exact) return exact;
  }
  const shotIndex = Number(args.shotIndex);
  if (Number.isInteger(shotIndex) && shotIndex >= 1 && shotIndex <= state.videoTrack.length) {
    return state.videoTrack[shotIndex - 1];
  }
  const anchorVideo = anchors.find((a) => a.kind === "video" && a.targetId);
  if (anchorVideo?.targetId) {
    const byAnchor = state.videoTrack.find((c) => c.id === anchorVideo.targetId);
    if (byAnchor) return byAnchor;
  }
  const anchorTime = anchors.find((a) => typeof a.startSec === "number")?.startSec;
  if (typeof anchorTime === "number") {
    const { slots } = computeV1TimelineLayout(state.videoTrack);
    const hit = slots.find(
      (s) => anchorTime >= s.timelineStart - 0.05 && anchorTime <= s.timelineEnd + 0.05,
    );
    if (hit) return hit.clip;
  }
  return state.videoTrack[0] ?? null;
}

export function summarizeProjectForDirector(
  state: NleProjectState,
  anchors: readonly NleDirectorContextAnchor[] = [],
): string {
  const { slots, totalDurationSec } = computeV1TimelineLayout(state.videoTrack);
  const v1Lines = slots.map(
    (s) =>
      `  - #${s.index + 1} [id=${s.clip.id}] "${s.clip.label}" [${formatNleTimecode(s.timelineStart)}-${formatNleTimecode(s.timelineEnd)}] (${s.effectiveDuration.toFixed(2)}s/${s.clip.sourceDuration.toFixed(1)}s源长, fit=${s.clip.fit}, color=${s.clip.colorPreset || "none"}, motion=${s.clip.motionPreset || "none"}, transitionAfter=${s.clip.transitionAfter})`,
  );
  const ovLines = (state.overlayTrack ?? []).map(
    (o) =>
      `  - [id=${o.id}] (${o.mediaType}) "${o.text || o.label}" @ ${formatNleTimecode(o.timelineStart)} dur=${o.durationSec.toFixed(1)}s pos=(${o.x.toFixed(2)},${o.y.toFixed(2)}) scale=${o.scale.toFixed(2)}`,
  );
  const voLines = state.voiceoverTrack.map(
    (c) =>
      `  - [id=${c.id}] "${c.label}" @ ${formatNleTimecode(c.timelineStart)} len=${(c.sourceEnd - c.sourceStart).toFixed(2)}s vol=${c.volume}`,
  );
  const bgmLines = state.bgmTrack.map(
    (c) =>
      `  - [id=${c.id}] "${c.label}" @ ${formatNleTimecode(c.timelineStart)} len=${(c.sourceEnd - c.sourceStart).toFixed(2)}s vol=${c.volume}`,
  );
  const subLines = state.subtitleTrack.slice(0, 24).map(
    (c, i) => `  - #${i + 1} [id=${c.id}] [${c.start.toFixed(2)}-${c.end.toFixed(2)}s] "${c.text}"`,
  );
  const health = auditNleTimelineHealth(state);
  const anchorLines = anchors.map(
    (a) =>
      `  - [${a.kind}] ${a.label} @ ${formatNleTimecode(a.startSec)}${a.targetId ? ` (targetId=${a.targetId})` : ""}`,
  );

  return [
    `工程: "${state.title}" | 画幅=${state.ratio} | 总时长=${totalDurationSec.toFixed(2)}s | 字幕预设=${state.subtitlePreset} (${state.subtitleMode})`,
    anchors.length > 0 ? `导演引用锚点:\n${anchorLines.join("\n")}` : "导演引用锚点: 无",
    `V1 主画面(${slots.length}):\n${v1Lines.join("\n") || "  (空)"}`,
    `V2 叠加/花字(${ovLines.length}):\n${ovLines.join("\n") || "  (无)"}`,
    `A1 口播(${voLines.length}):\n${voLines.join("\n") || "  (无)"}`,
    `A2 配乐与音效(${bgmLines.length}):\n${bgmLines.join("\n") || "  (无)"}`,
    `T1 字幕(共${state.subtitleTrack.length}条，展示前24条):\n${subLines.join("\n") || "  (无)"}`,
    `自动体检告警(${health.length}): ${health.map((h) => `[${h.severity}] ${h.title}`).join("；") || "无明显异常"}`,
  ].join("\n\n");
}

export async function executeDirectorToolCall(
  state: NleProjectState,
  call: DirectorToolCall,
  anchors: readonly NleDirectorContextAnchor[],
  deps?: NleDirectorRunDeps,
): Promise<{ nextState: NleProjectState; impact: NleDirectorToolImpact; observation: string }> {
  const args = call.args ?? {};
  switch (call.name) {
    case "inspect_timeline_and_assets": {
      const obs = summarizeProjectForDirector(state, anchors);
      return {
        nextState: state,
        impact: { tool: call.name, summary: "已检查当前多轨时间线状态与健康告警" },
        observation: obs,
      };
    }

    case "extend_or_trim_shot_ripple": {
      const target = resolveTargetV1Clip(state, args, anchors);
      if (!target) {
        return {
          nextState: state,
          impact: { tool: call.name, summary: "未找到可调整的 V1 主镜头" },
          observation: "Error: V1 轨道为空或目标镜头不存在。",
        };
      }
      if (target.locked) {
        return {
          nextState: state,
          impact: { tool: call.name, summary: `镜头「${target.label}」已锁定，未修改` },
          observation: `Error: 镜头「${target.label}」处于锁定状态，请先解锁后再调整时长。`,
        };
      }
      const deltaSec = clampNum(args.deltaSec, -20, 20, 0);
      if (Math.abs(deltaSec) < 0.05) {
        return {
          nextState: state,
          impact: { tool: call.name, summary: "改动时长过小，未修改" },
          observation: "deltaSec 绝对值小于 0.05s，无需修改。",
        };
      }
      const res = extendOrTrimV1ClipWithRipple(state, target.id, deltaSec);
      if (!res) {
        return {
          nextState: state,
          impact: { tool: call.name, summary: `未能找到镜头 ${target.id}` },
          observation: "Error: ripple 改片失败。",
        };
      }
      return {
        nextState: res.nextState,
        impact: res.impact,
        observation: `${res.impact.summary}${res.clampedReason ? `（注：${res.clampedReason}）` : ""}`,
      };
    }

    case "reorder_or_remove_shots": {
      const action = String(args.action || "reorder");
      if (action === "remove") {
        const target = resolveTargetV1Clip(state, args, anchors);
        if (!target) {
          return {
            nextState: state,
            impact: { tool: call.name, summary: "未找到待删除镜头" },
            observation: "Error: 目标镜头不存在。",
          };
        }
        if (target.locked) {
          return {
            nextState: state,
            impact: { tool: call.name, summary: `镜头「${target.label}」已锁定，禁止删除` },
            observation: `Error: 镜头「${target.label}」已锁定。`,
          };
        }
        const next = rippleDeleteV1Clip(state, target.id);
        return {
          nextState: next,
          impact: { tool: call.name, summary: `已波纹删除镜头「${target.label}」并合拢后续时间轴` },
          observation: `已删除镜头「${target.label}」，剩余 ${next.videoTrack.length} 镜。`,
        };
      }
      const fromIdx = Math.max(0, Math.min(state.videoTrack.length - 1, Number(args.fromIndex ?? 1) - 1));
      const toIdx = Math.max(0, Math.min(state.videoTrack.length - 1, Number(args.toIndex ?? 1) - 1));
      if (state.videoTrack.length < 2 || fromIdx === toIdx) {
        return {
          nextState: state,
          impact: { tool: call.name, summary: "镜头序号无变化" },
          observation: "镜头顺序无需变更。",
        };
      }
      const nextTrack = reorderVideoClips(state.videoTrack, fromIdx, toIdx);
      return {
        nextState: { ...state, videoTrack: nextTrack },
        impact: { tool: call.name, summary: `已将第 ${fromIdx + 1} 镜调整至第 ${toIdx + 1} 位` },
        observation: `V1 重排完成，共 ${nextTrack.length} 镜。`,
      };
    }

    case "update_shot_style_and_transition": {
      const applyAll = Boolean(args.allClips);
      const target = applyAll ? null : resolveTargetV1Clip(state, args, anchors);
      if (!applyAll && !target) {
        return {
          nextState: state,
          impact: { tool: call.name, summary: "没有可更新样式的镜头" },
          observation: "Error: V1 无镜头。",
        };
      }
      const nextFit = VALID_FITS.has(args.fit as NleFitMode) ? (args.fit as NleFitMode) : undefined;
      const nextColor = VALID_COLORS.has(args.colorPreset as NleColorPreset)
        ? (args.colorPreset as NleColorPreset)
        : undefined;
      const nextMotion = VALID_MOTIONS.has(args.motionPreset as NleMotionPreset)
        ? (args.motionPreset as NleMotionPreset)
        : undefined;
      const nextTransition = VALID_TRANSITIONS.has(args.transitionAfter as NleTransitionKind)
        ? (args.transitionAfter as NleTransitionKind)
        : undefined;

      let touched = 0;
      const nextVideo = state.videoTrack.map((c) => {
        if (!applyAll && c.id !== target?.id) return c;
        touched += 1;
        return {
          ...c,
          ...(nextFit ? { fit: nextFit } : {}),
          ...(nextColor ? { colorPreset: nextColor } : {}),
          ...(nextMotion ? { motionPreset: nextMotion } : {}),
          ...(nextTransition ? { transitionAfter: nextTransition } : {}),
          ...(args.transitionDuration !== undefined
            ? { transitionDuration: clampNum(args.transitionDuration, 0.15, 2.0, c.transitionDuration) }
            : {}),
          ...(args.speed !== undefined
            ? { speed: clampNum(args.speed, 0.5, 2.0, c.speed) }
            : {}),
          ...(args.volume !== undefined
            ? { volume: clampNum(args.volume, 0, 2.0, c.volume) }
            : {}),
          ...(args.scale !== undefined
            ? { scale: clampNum(args.scale, 0.5, 2.5, c.scale ?? 1) }
            : {}),
          ...(args.offsetX !== undefined
            ? { offsetX: clampNum(args.offsetX, -0.5, 0.5, c.offsetX ?? 0) }
            : {}),
          ...(args.offsetY !== undefined
            ? { offsetY: clampNum(args.offsetY, -0.5, 0.5, c.offsetY ?? 0) }
            : {}),
        };
      });
      const ratioPatch: Partial<Pick<NleProjectState, "ratio">> =
        args.ratio === "16:9" || args.ratio === "9:16" || args.ratio === "1:1" || args.ratio === "source"
          ? { ratio: args.ratio }
          : {};
      return {
        nextState: { ...state, ...ratioPatch, videoTrack: nextVideo },
        impact: {
          tool: call.name,
          summary: applyAll
            ? `已批量更新全部 ${touched} 个镜头的画面与转场属性`
            : `已更新镜头「${target?.label}」样式/转场`,
        },
        observation: `更新了 ${touched} 个 V1 镜头属性。`,
      };
    }

    case "add_or_edit_text_overlay": {
      const action = String(args.action || "add");
      const current = [...(state.overlayTrack ?? [])];
      if (action === "remove") {
        const id = typeof args.id === "string" ? args.id : anchors.find((a) => a.kind === "overlay")?.targetId;
        if (!id) {
          return {
            nextState: state,
            impact: { tool: call.name, summary: "未指定要删除的贴片/花字 ID" },
            observation: "Error: 缺少贴片 ID。",
          };
        }
        return {
          nextState: { ...state, overlayTrack: current.filter((o) => o.id !== id) },
          impact: { tool: call.name, summary: "已移除指定画布花字/贴片" },
          observation: `已移除贴片 ${id}。`,
        };
      }
      if (action === "edit") {
        const id =
          (typeof args.id === "string" ? args.id : undefined) ??
          anchors.find((a) => a.kind === "overlay")?.targetId ??
          current[0]?.id;
        if (!id) {
          return {
            nextState: state,
            impact: { tool: call.name, summary: "当前没有可编辑的画布叠加层" },
            observation: "Error: overlayTrack 为空。",
          };
        }
        const updated = current.map((o) =>
          o.id !== id
            ? o
            : {
                ...o,
                ...(typeof args.text === "string" ? { text: args.text, label: args.text.slice(0, 14) } : {}),
                ...(args.timelineStart !== undefined
                  ? { timelineStart: clampNum(args.timelineStart, 0, 600, o.timelineStart) }
                  : {}),
                ...(args.durationSec !== undefined
                  ? { durationSec: clampNum(args.durationSec, 0.5, 60, o.durationSec) }
                  : {}),
                ...(args.x !== undefined ? { x: clampNum(args.x, 0.05, 0.95, o.x) } : {}),
                ...(args.y !== undefined ? { y: clampNum(args.y, 0.05, 0.95, o.y) } : {}),
                ...(args.scale !== undefined ? { scale: clampNum(args.scale, 0.15, 1.0, o.scale) } : {}),
              },
        );
        return {
          nextState: { ...state, overlayTrack: updated },
          impact: { tool: call.name, summary: "已更新 V2 花字内容或画布排版位置" },
          observation: `已更新贴片 ${id}。`,
        };
      }

      const style = (["headline", "badge", "quote_bar", "lower_third"].includes(String(args.style))
        ? String(args.style)
        : "headline") as NleTextOverlayStyle;
      const startSec = clampNum(
        args.timelineStart ?? anchors[0]?.startSec,
        0,
        600,
        0,
      );
      const dur = clampNum(args.durationSec, 0.6, 30, 3.2);
      const created = createTextOverlayClip(style, startSec, dur);
      const finalOv = {
        ...created,
        ...(typeof args.text === "string" && args.text.trim()
          ? { text: args.text.trim(), label: args.text.trim().slice(0, 14) }
          : {}),
        ...(args.x !== undefined ? { x: clampNum(args.x, 0.05, 0.95, created.x) } : {}),
        ...(args.y !== undefined ? { y: clampNum(args.y, 0.05, 0.95, created.y) } : {}),
        ...(args.scale !== undefined ? { scale: clampNum(args.scale, 0.15, 1.0, created.scale) } : {}),
      };
      return {
        nextState: { ...state, overlayTrack: [...current, finalOv] },
        impact: {
          tool: call.name,
          summary: `已在 ${formatNleTimecode(startSec)} 添加花字「${finalOv.text}」`,
        },
        observation: `新增 V2 花字 [id=${finalOv.id}] "${finalOv.text}" @ ${startSec.toFixed(2)}s。`,
      };
    }

    case "sync_voiceover_and_sfx": {
      const action = String(args.action || "align_v1_to_vo");
      if (action === "align_v1_to_vo") {
        const aligned = alignVideoTrackToVoiceoverPacing(state);
        return {
          nextState: aligned,
          impact: { tool: call.name, summary: "已按 A1 口播/字幕边界自动对齐 V1 镜头时长" },
          observation: `已完成 V1 对齐，共 ${aligned.videoTrack.length} 镜。`,
        };
      }
      if (action === "add_sfx") {
        const rawPreset = String(args.preset || "sfx_boom");
        const spec = VALID_SFX[rawPreset] ?? VALID_SFX.sfx_boom;
        const startSec = clampNum(args.timelineStart ?? anchors[0]?.startSec, 0, 600, 0);
        const genFn = deps?.generateAudioPreset ?? generateNleBgmPreset;
        const res = await genFn(spec.preset, spec.dur);
        const clip: NleAudioClip = {
          id: makeNleId("sfx"),
          sourcePath: res.sourcePath,
          label: res.label,
          timelineStart: startSec,
          sourceStart: 0,
          sourceEnd: res.durationSec,
          sourceDuration: res.durationSec,
          volume: spec.preset.startsWith("sfx_") ? 0.85 : 0.58,
          fadeIn: spec.preset.startsWith("sfx_") ? 0.02 : 0.4,
          fadeOut: spec.preset.startsWith("sfx_") ? 0.12 : 0.8,
          duckOnSpeech: !spec.preset.startsWith("sfx_"),
          waveformPeaks: res.waveformPeaks,
        };
        return {
          nextState: { ...state, bgmTrack: [...state.bgmTrack, clip] },
          impact: {
            tool: call.name,
            summary: `已在 ${formatNleTimecode(startSec)} 插入「${clip.label}」至 A2 轨`,
          },
          observation: `已插入音频 [id=${clip.id}] "${clip.label}" @ ${startSec.toFixed(2)}s。`,
        };
      }
      if (action === "adjust_volume") {
        const vol = clampNum(args.volume, 0, 1.5, 0.5);
        const target = String(args.target || "bgm");
        if (target === "voiceover") {
          return {
            nextState: {
              ...state,
              voiceoverTrack: state.voiceoverTrack.map((c) => ({ ...c, volume: vol })),
            },
            impact: { tool: call.name, summary: `已调整 A1 口播轨音量为 ${Math.round(vol * 100)}%` },
            observation: "A1 音量已更新。",
          };
        }
        return {
          nextState: {
            ...state,
            bgmTrack: state.bgmTrack.map((c) => ({ ...c, volume: vol })),
          },
          impact: { tool: call.name, summary: `已调整 A2 配乐轨音量为 ${Math.round(vol * 100)}%` },
          observation: "A2 音量已更新。",
        };
      }
      return {
        nextState: state,
        impact: { tool: call.name, summary: "未知音频操作，已跳过" },
        observation: `未知 action=${action}`,
      };
    }

    case "update_subtitle_cue": {
      const cueId = typeof args.cueId === "string" ? args.cueId : undefined;
      const cueIdx = Number.isInteger(Number(args.index)) ? Number(args.index) - 1 : -1;
      const targetCue =
        (cueId ? state.subtitleTrack.find((c) => c.id === cueId) : undefined) ??
        (cueIdx >= 0 ? state.subtitleTrack[cueIdx] : undefined) ??
        (anchors.find((a) => a.kind === "subtitle")?.targetId
          ? state.subtitleTrack.find((c) => c.id === anchors.find((a) => a.kind === "subtitle")?.targetId)
          : undefined);

      let nextSubs = state.subtitleTrack;
      if (targetCue) {
        nextSubs = state.subtitleTrack.map((c) => {
          if (c.id !== targetCue.id) return c;
          const nextStart = args.start !== undefined ? clampNum(args.start, 0, 600, c.start) : c.start;
          const nextEnd = args.end !== undefined ? clampNum(args.end, nextStart + 0.1, 605, c.end) : c.end;
          const base = { ...c, start: nextStart, end: nextEnd };
          return typeof args.text === "string" ? resyncSubtitleCueWords(base, args.text) : base;
        });
      }
      const nextPreset =
        args.preset === "douyin" || args.preset === "xhs" || args.preset === "cinema" || args.preset === "classic"
          ? (args.preset as NleSubtitlePreset)
          : state.subtitlePreset;
      const nextMode =
        args.mode === "none" || args.mode === "sidecar" || args.mode === "burn"
          ? (args.mode as NleSubtitleMode)
          : state.subtitleMode;
      return {
        nextState: {
          ...state,
          subtitleTrack: nextSubs,
          subtitlePreset: nextPreset,
          subtitleMode: nextMode,
        },
        impact: {
          tool: call.name,
          summary: targetCue ? `已更新字幕「${targetCue.text.slice(0, 12)}」` : `已更新字幕样式预设为 ${nextPreset}`,
        },
        observation: "字幕轨道/样式已更新。",
      };
    }

    case "beat_sync_mashup": {
      const candidatePaths = Array.from(
        new Set(
          [
            ...state.videoTrack.map((c) => c.sourcePath),
            ...state.assets
              .filter((a) => a.mediaType === "video" || a.mediaType === "image")
              .map((a) => a.sourcePath),
          ].filter(Boolean),
        ),
      );
      if (candidatePaths.length === 0) {
        return {
          nextState: state,
          impact: { tool: call.name, summary: "未找到可用视频或图片素材，跳过智能混剪" },
          observation: "当前工程没有可用视觉素材。",
        };
      }
      const leadAudio = state.bgmTrack[0] ?? state.voiceoverTrack[0];
      const peaks = leadAudio?.waveformPeaks ?? [];
      const clock = resolveMasterClockTarget(state);
      const beats =
        leadAudio && peaks.length >= 8
          ? resolveProjectBeatMarkers(state, 0.55)
          : [];
      if (clock.masterClock === "music" && beats.length === 0) {
        return {
          nextState: state,
          impact: { tool: call.name, summary: "缺少可检测鼓点的 BGM 音轨，未执行伪节拍卡点" },
          observation: "当前工程没有带波形峰值鼓点的 BGM 音轨（禁止生成伪节拍数组）。",
        };
      }
      const allowFlash = Boolean(state.timelinePolicy?.allowFastCutFlash && clock.masterClock === "music");

      const scanGoal =
        [
          state.videoOsMeta?.creationIntent,
          state.title,
          state.videoOsMeta?.brief?.genre,
          state.videoOsMeta?.brief?.mood,
        ]
          .filter(Boolean)
          .join(" · ") || "视频叙事与画面连贯";
      const scanRes = isTauriEnv()
        ? await scanNleSmartCutShots(candidatePaths, scanGoal, true).catch(() => null)
        : null;
      const synced =
        scanRes && scanRes.shots.length > 0
          ? composeSmartMashupFromShots(state, scanRes.shots, beats, peaks, {
              fastCutFlash: allowFlash,
              editingGrammar: state.timelinePolicy?.editingGrammar ?? "film_v2",
            })
          : snapV1AndOverlaysToBeats(state, beats, { fastCutFlash: allowFlash });
      const summary =
        scanRes && scanRes.shots.length > 0
          ? `已完成自然镜切分（${scanRes.shots.length} 镜 · ${scanRes.source}），避开内切点重排 ${synced.snappedClips} 镜`
          : `已按音频能量起伏完成 ${synced.snappedClips} 镜平滑卡点`;
      return {
        nextState: synced.nextState,
        impact: { tool: call.name, summary },
        observation: `${summary}，新总时长 ${computeV1TimelineLayout(synced.nextState.videoTrack).totalDurationSec.toFixed(2)}s。`,
      };
    }

    default:
      return {
        nextState: state,
        impact: { tool: call.name, summary: `未识别工具 ${call.name}` },
        observation: `Error: 未知工具 ${call.name}`,
      };
  }
}

/**
 * 确定性规则兜底路由：在无可用 LLM 或离线测试时也能精准处理高频导演指令。
 */
export async function runDeterministicDirectorFallback(
  userPrompt: string,
  state: NleProjectState,
  anchors: readonly NleDirectorContextAnchor[],
  deps?: NleDirectorRunDeps,
): Promise<{ nextState: NleProjectState; impacts: NleDirectorToolImpact[]; reply: string } | null> {
  const prompt = userPrompt.trim();
  if (!prompt) return null;

  const calls: DirectorToolCall[] = [];

  // 1) 延长/缩短镜头："延长2秒" / "拉长 1.5s" / "缩短1秒"
  const durMatch = prompt.match(/(延长|加长|拉长|多给|缩短|减短|裁剪)\s*([0-9]+(?:\.[0-9]+)?)\s*(?:秒|s|S)?/);
  if (durMatch && state.videoTrack.length > 0) {
    const isTrim = /缩短|减短|裁剪/.test(durMatch[1]);
    const val = parseFloat(durMatch[2]);
    const shotMatch = prompt.match(/第\s*(\d+)\s*(?:个)?(?:镜|段|幕)/);
    calls.push({
      name: "extend_or_trim_shot_ripple",
      args: {
        ...(shotMatch ? { shotIndex: Number(shotMatch[1]) } : {}),
        deltaSec: isTrim ? -val : val,
      },
    });
  }

  // 2) 模糊填充/消除黑边
  if (/blur_fill|模糊填充|模糊背景|去黑边|去掉黑边/.test(prompt)) {
    calls.push({
      name: "update_shot_style_and_transition",
      args: { allClips: anchors.length === 0, fit: "blur_fill" },
    });
  }

  // 3) 转场
  if (/闪白/.test(prompt)) {
    calls.push({
      name: "update_shot_style_and_transition",
      args: { transitionAfter: "flash", transitionDuration: 0.45 },
    });
  } else if (/叠化/.test(prompt)) {
    calls.push({
      name: "update_shot_style_and_transition",
      args: { transitionAfter: "dissolve", transitionDuration: 0.5 },
    });
  }

  // 4) 音效
  if (/重音|重击|boom|咚/.test(prompt)) {
    calls.push({
      name: "sync_voiceover_and_sfx",
      args: { action: "add_sfx", preset: "sfx_boom" },
    });
  } else if (/转场音|嗖|whoosh/.test(prompt)) {
    calls.push({
      name: "sync_voiceover_and_sfx",
      args: { action: "add_sfx", preset: "sfx_whoosh" },
    });
  }

  // 5) 智能自然镜混剪 / 去生硬卡点
  if (/混剪|自然镜|不生硬|去生硬|平滑卡点|音乐鼓点|卡点排镜/.test(prompt)) {
    calls.push({ name: "beat_sync_mashup", args: {} });
  } else if (/对齐口播|对齐配音|按口播对齐/.test(prompt)) {
    calls.push({ name: "sync_voiceover_and_sfx", args: { action: "align_v1_to_vo" } });
  }

  // 6) 加花字标题
  const titleMatch = prompt.match(/(?:加|添|写)(?:个|一条)?(?:标题|花字)[：:\s"「]*([^"」\n]{2,28})/);
  if (titleMatch) {
    calls.push({
      name: "add_or_edit_text_overlay",
      args: { action: "add", style: "headline", text: titleMatch[1].trim() },
    });
  }

  if (calls.length === 0) return null;

  let working = state;
  const impacts: NleDirectorToolImpact[] = [];
  for (const call of calls) {
    const res = await executeDirectorToolCall(working, call, anchors, deps);
    working = res.nextState;
    impacts.push(res.impact);
  }
  return {
    nextState: working,
    impacts,
    reply: impacts.map((i) => `· ${i.summary}`).join("\n"),
  };
}

export async function runAiDirectorTurn(params: {
  userPrompt: string;
  state: NleProjectState;
  anchors?: NleDirectorContextAnchor[];
  history?: NleDirectorChatMessage[];
  deps?: NleDirectorRunDeps;
}): Promise<AiDirectorTurnResult> {
  const { userPrompt, state, anchors = [], history = [], deps } = params;
  const beforeSnap = takeNleSnapshot(state);

  const systemPrompt = [
    "你是云章桌面端的「AI 视频导演」。你的职责是理解导演的创作意图，调用确定性工具修改多轨时间线（NLE JSON 状态），绝不输出 FFmpeg 命令。",
    "可用工具列表（仅在 toolCalls 中按需调用，每次最多 3 个）：",
    '1. inspect_timeline_and_assets {}',
    '2. extend_or_trim_shot_ripple {"clipId?":"...", "shotIndex?":1, "deltaSec":2.0} —— 延长/缩短主镜头并自动顺延后续字幕、花字、口播与局部音效',
    '3. reorder_or_remove_shots {"action":"reorder|remove", "fromIndex?":2, "toIndex?":1, "clipId?":"..."}',
    '4. update_shot_style_and_transition {"clipId?":"...", "shotIndex?":1, "allClips?":false, "fit?":"blur_fill|cover|contain", "colorPreset?":"none|warm_film|cool_tech|vivid|bw", "motionPreset?":"none|zoom_in|zoom_out|pan_left|pan_right", "transitionAfter?":"none|fade|dissolve|slide|up|zoom|wipe|flash", "transitionDuration?":0.45, "speed?":1.0, "volume?":1.0, "ratio?":"9:16|16:9|1:1"}',
    '5. add_or_edit_text_overlay {"action":"add|edit|remove", "id?":"...", "style?":"headline|badge|quote_bar|lower_third", "text?":"...", "timelineStart?":0, "durationSec?":3.2, "x?":0.5, "y?":0.16, "scale?":0.8}',
    '6. sync_voiceover_and_sfx {"action":"add_sfx|align_v1_to_vo|adjust_volume", "preset?":"sfx_boom|sfx_whoosh|sfx_pop|sfx_ding|warm_piano|lofi_pulse|tense_pad", "timelineStart?":0, "target?":"bgm|voiceover", "volume?":0.6}',
    '7. update_subtitle_cue {"cueId?":"...", "index?":1, "text?":"...", "preset?":"douyin|xhs|cinema|classic", "mode?":"burn|sidecar|none"}',
    '8. beat_sync_mashup {} —— 先对视频做 FFmpeg 自然镜边界切分与视觉挑镜，再按音乐能量起伏完成不跨切点平滑卡点混剪',
    "",
    "必须严格输出单个 JSON 对象（不要 Markdown 代码块）：",
    '{"thought":"简短思考","toolCalls":[{"name":"...","args":{...}}],"reply":"向导演汇报已做了什么调整、对后续音画产生什么影响、建议下一步","done":true}',
    "如果问题只需分析无需改动时间线，toolCalls 传 [] 并将 done 设为 true。",
  ].join("\n");

  const recentConv = history
    .slice(-6)
    .map((m) => `${m.role === "user" ? "导演" : "AI导演"}: ${m.text}`)
    .join("\n");

  let workingState = state;
  const collectedImpacts: NleDirectorToolImpact[] = [];
  const observations: string[] = [];

  try {
    for (let round = 0; round < 3; round++) {
      const turnPrompt = [
        "【当前工程实时状态】",
        summarizeProjectForDirector(workingState, anchors),
        recentConv ? `【近期对话】\n${recentConv}` : "",
        `【导演本轮指令】\n${userPrompt}`,
        observations.length > 0 ? `【已执行工具回执】\n${observations.join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const raw = deps?.customLlm
        ? await deps.customLlm(turnPrompt, systemPrompt)
        : (
            await Promise.race([
              chatComplete(turnPrompt, systemPrompt, { tier: "balanced", temperature: 0.15 }),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 6000)),
            ])
          )?.text ?? null;

      if (!raw) break;
      const sIdx = raw.indexOf("{");
      const eIdx = raw.lastIndexOf("}");
      if (sIdx < 0 || eIdx <= sIdx) break;

      const parsed = JSON.parse(raw.slice(sIdx, eIdx + 1)) as {
        toolCalls?: DirectorToolCall[];
        reply?: string;
        done?: boolean;
      };

      const calls = Array.isArray(parsed.toolCalls) ? parsed.toolCalls.slice(0, 4) : [];
      for (const call of calls) {
        if (!call?.name) continue;
        const execRes = await executeDirectorToolCall(workingState, call, anchors, deps);
        workingState = execRes.nextState;
        if (call.name !== "inspect_timeline_and_assets") {
          collectedImpacts.push(execRes.impact);
        }
        observations.push(`[${call.name}] -> ${execRes.observation}`);
      }

      if (parsed.done !== false || calls.length === 0) {
        const reply =
          parsed.reply?.trim() ||
          (collectedImpacts.length > 0
            ? collectedImpacts.map((i) => `· ${i.summary}`).join("\n")
            : "已核对当前时间线状态，暂未修改轨道。");
        return {
          nextState: workingState,
          reply,
          impacts: collectedImpacts,
          undoSnapshot: workingState !== state ? beforeSnap : undefined,
          usedFallback: false,
        };
      }
    }
  } catch {
    // 模型调用异常时走下方规则兜底
  }

  // LLM 未返回可用动作时的确定性规则兜底
  const fallback = await runDeterministicDirectorFallback(
    userPrompt,
    workingState,
    anchors,
    deps,
  );
  if (fallback) {
    const mergedImpacts = [...collectedImpacts, ...fallback.impacts];
    return {
      nextState: fallback.nextState,
      reply: fallback.reply,
      impacts: mergedImpacts,
      undoSnapshot: beforeSnap,
      usedFallback: true,
    };
  }

  return {
    nextState: workingState,
    reply:
      "我已读取当前时间线（详见下方体检告警）。你可以点选时间线片段「引用到导演」，再告诉我具体想法，例如：「把这个镜头延长 2 秒」「全部改为模糊填充去黑边」或「在这里加个重击音效」。",
    impacts: collectedImpacts,
    undoSnapshot: workingState !== state ? beforeSnap : undefined,
    usedFallback: true,
  };
}
