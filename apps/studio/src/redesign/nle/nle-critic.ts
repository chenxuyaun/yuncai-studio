/**
 * 云章「AI 导演审片器 + WorldState 连贯性检查 + 多比例/交换格式批产交付」（P2）。
 */
import { chatComplete } from "../../lib/api-chat";
import { creativeRuntime } from "../../runtime/contracts/creative-runtime";
import {
  exportAutoCutNleTimeline,
  reviewAutoCutWithJev,
} from "../autocut/autocut-api";
import { renderNleProject, reviewNleRenderedVideo, type NleReviewVideoResponse } from "./nle-api";
import {
  auditNleTimelineHealth,
  computeV1TimelineLayout,
  recommendedFitForAsset,
} from "./nle-engine";
import { summarizeProjectForDirector } from "./nle-director-tools";
import type {
  NleHealthFinding,
  NleProjectState,
  NleRatio,
  NleRenderResult,
} from "./nle-types";

export interface NleCriticLayerStatus {
  timelineHealth: {
    status: "pass" | "warn" | "blocker";
    blockers: number;
    warns: number;
  };
  fileVerification: {
    status: "verified" | "failed" | "not_rendered";
    detail: string;
  };
  contentReview: {
    status: "evaluated" | "unknown";
    detail: string;
  };
  humanApproval: {
    approved: boolean;
    stale: boolean;
    detail: string;
  };
}

export interface NleCriticReport {
  score: number;
  verdict: "PASS" | "WARN" | "NEEDS_FIX";
  findings: NleHealthFinding[];
  worldStateRefs: string[];
  jevUsed: boolean;
  llmUsed: boolean;
  visualReviewed: boolean;
  visualModel?: string;
  visualSummary?: string;
  inspectedFrames?: string[];
  layers: NleCriticLayerStatus;
  checkedAt: number;
}

export interface NleBatchRatioItem {
  ratio: NleRatio;
  result: NleRenderResult;
}

export async function runNleDirectorCritic(
  state: NleProjectState,
  options?: {
    skipRemote?: boolean;
    customLlm?: (prompt: string, system: string) => Promise<string | null>;
    customVisualReview?: (req: {
      outputPath: string;
      goal?: string;
      clipSummaries?: string[];
      maxFrames?: number;
    }) => Promise<NleReviewVideoResponse>;
  },
): Promise<NleCriticReport> {
  const timelineFindings = auditNleTimelineHealth(state);
  const findings: NleHealthFinding[] = [...timelineFindings];
  const worldStateRefs: string[] = [];
  let jevUsed = false;
  let llmUsed = false;
  let visualReviewed = false;
  let visualModel: string | undefined;
  let visualSummary: string | undefined;
  let inspectedFrames: string[] | undefined;
  let llmFailedReason: string | null = null;

  // 1) 加载同工程 / 全局角色卡、风格集与视频记忆作为 WorldState 连续性参考
  try {
    const [collections, memories] = await Promise.all([
      creativeRuntime.collections.list().catch(() => []),
      creativeRuntime.memory.query("video").catch(() => []),
    ]);
    for (const c of collections.slice(0, 6)) {
      worldStateRefs.push(`[${c.kind}] ${c.name}`);
    }
    for (const m of memories.slice(0, 6)) {
      worldStateRefs.push(`[记忆] ${m.key}: ${m.value.slice(0, 40)}`);
    }
  } catch {
    // 浏览器或无库环境安全忽略
  }

  if (!options?.skipRemote && state.videoTrack.length > 0) {
    // 2) 调用既有 JEV 审片接口复核较短镜头或紧密转场切口
    const { slots } = computeV1TimelineLayout(state.videoTrack);
    const candidates = slots
      .filter((s) => s.effectiveDuration < 1.8)
      .slice(0, 8)
      .map((s) => ({
        id: s.clip.id,
        kind: "short_shot",
        start: s.timelineStart,
        end: s.timelineEnd,
        reason: `镜头「${s.clip.label}」有效时长仅 ${s.effectiveDuration.toFixed(2)}s`,
        nearbyText: state.subtitleTrack
          .filter((c) => c.end >= s.timelineStart && c.start <= s.timelineEnd)
          .map((c) => c.text)
          .join(" / "),
      }));

    if (candidates.length > 0) {
      try {
        const jev = await reviewAutoCutWithJev(candidates);
        jevUsed = jev.source === "jev";
        for (const d of jev.decisions) {
          if (d.decision === "needs_review") {
            const slot = slots.find((s) => s.clip.id === d.id);
            if (slot) {
              findings.push({
                id: `jev-${d.id}`,
                severity: "warn",
                code: "transition_clamped",
                title: `JEV 复核提示：镜头「${slot.clip.label}」偏短（${slot.effectiveDuration.toFixed(1)}s）`,
                detail: "节奏过促可能削弱叙事张力，建议适度延长或检查台词覆盖。",
                timeSec: slot.timelineStart,
                targetKind: "video",
                targetId: slot.clip.id,
                fixPrompt: `把镜头「${slot.clip.label}」延长 1.2 秒让叙事更完整`,
              });
            }
          }
        }
      } catch {
        // JEV 未开启时保持静态检查结果
      }
    }

    // 2.5) 若存在已渲染成片，优先抽 4 帧实拍帧交由 VLM 视觉审片（不拿文字摘要冒充看片）
    if (state.lastRender?.outputPath) {
      try {
        const reviewFn = options?.customVisualReview ?? reviewNleRenderedVideo;
        const vRes = await reviewFn({
          outputPath: state.lastRender.outputPath,
          goal:
            [
              state.title,
              state.videoOsMeta?.brief?.genre,
              state.videoOsMeta?.brief?.mood,
              state.videoOsMeta?.brief?.visualStyle,
            ]
              .filter(Boolean)
              .join(" · ") || state.title,
          clipSummaries: state.videoTrack.slice(0, 12).map((c) => `${c.label}(${c.sourceStart.toFixed(1)}-${c.sourceEnd.toFixed(1)}s)`),
          maxFrames: 4,
        });
        if (vRes.inspectedFrames.length > 0) {
          inspectedFrames = vRes.inspectedFrames;
        }
        if (vRes.source === "vision") {
          visualReviewed = true;
          visualModel = vRes.model ?? undefined;
          visualSummary = vRes.summary ?? undefined;
          vRes.findings.forEach((f, idx) => {
            findings.push({
              id: `critic-vlm-${idx}`,
              severity: f.severity === "blocker" ? "blocker" : f.severity === "info" ? "info" : "warn",
              code: "av_duration_mismatch",
              title: `[VLM 实看成片] ${f.title}`,
              detail: f.detail,
              timeSec: f.timeSec,
              fixPrompt: f.fixPrompt,
            });
          });
        } else if (vRes.note) {
          llmFailedReason = vRes.note;
        }
      } catch (err) {
        llmFailedReason = err instanceof Error ? err.message : "成片视觉审片调用失败";
      }
    }

    // 3) 若配置了导演大模型，结合 WorldState 进行叙事/连续性终审
    try {
      const sys = [
        "你是云章 AI 视频导演审片官（WorldState Critic）。",
        "根据时间线摘要和世界观设定参考，指出最多 3 条影响观众理解、连续性或视听节奏的问题。",
        '严格返回 JSON：{"findings":[{"severity":"warn|info","title":"短标题","detail":"原因","timeSec":0,"fixPrompt":"交给AI导演修复的指令"}]}',
      ].join("\n");
      const user = [
        summarizeProjectForDirector(state),
        worldStateRefs.length > 0
          ? `世界观与创作记忆约束:\n${worldStateRefs.join("\n")}`
          : "世界观与创作记忆约束: 无",
      ].join("\n\n");

      const raw = options?.customLlm
        ? await options.customLlm(user, sys)
        : await new Promise<string | null>((resolve) => {
            const timer = setTimeout(() => {
              llmFailedReason = "视觉/叙事审片模型响应超时（状态未知）";
              resolve(null);
            }, 8000);
            void chatComplete(user, sys, { tier: "balanced", temperature: 0.2 })
              .then((res) => {
                clearTimeout(timer);
                resolve(res?.text ?? null);
              })
              .catch(() => {
                clearTimeout(timer);
                resolve(null);
              });
          });
      if (raw) {
        const sIdx = raw.indexOf("{");
        const eIdx = raw.lastIndexOf("}");
        if (sIdx >= 0 && eIdx > sIdx) {
          const parsed = JSON.parse(raw.slice(sIdx, eIdx + 1)) as {
            findings?: Array<{
              severity?: "warn" | "info" | "blocker";
              title?: string;
              detail?: string;
              timeSec?: number;
              fixPrompt?: string;
            }>;
          };
          if (Array.isArray(parsed.findings)) {
            llmUsed = true;
            parsed.findings.slice(0, 3).forEach((f, idx) => {
              if (!f.title) return;
              findings.push({
                id: `critic-llm-${idx}`,
                severity: f.severity === "blocker" ? "blocker" : f.severity === "info" ? "info" : "warn",
                code: "av_duration_mismatch",
                title: f.title,
                detail: f.detail || "",
                timeSec: typeof f.timeSec === "number" ? f.timeSec : undefined,
                fixPrompt: f.fixPrompt,
              });
            });
          }
        }
      }
    } catch (err) {
      llmFailedReason = err instanceof Error ? err.message : "叙事与视觉审片模型不可用";
    }
  }

  const timelineBlockers = timelineFindings.filter((f) => f.severity === "blocker").length;
  const timelineWarns = timelineFindings.filter((f) => f.severity === "warn").length;
  const lr = state.lastRender;
  const renderBlockers = lr?.blockingDefects?.length ?? 0;
  const fileVerification: NleCriticLayerStatus["fileVerification"] = !lr
    ? { status: "not_rendered", detail: "尚未导出成片，缺少 FFprobe 与解码实物证据" }
    : lr.verified && renderBlockers === 0
      ? {
          status: "verified",
          detail: `已实测通过 (${lr.width}×${lr.height}, ${lr.actualDurationSec.toFixed(2)}s)`,
        }
      : {
          status: "failed",
          detail: lr.blockingDefects?.[0] || lr.warnings?.[0] || "最近一次成片未通过核验",
        };
  if (fileVerification.status === "failed") {
    findings.push({
      id: "critic-file-verify-failed",
      severity: "blocker",
      code: "av_duration_mismatch",
      title: "成片技术核验未通过",
      detail: fileVerification.detail,
    });
  }

  // 诚实规则：仅文字 LLM 审读不能宣称「看过成片」；只有视觉模型真正看过成片关键帧或文字+JEV明确区隔展示
  const contentReview: NleCriticLayerStatus["contentReview"] = visualReviewed
    ? {
        status: "evaluated",
        detail: `VLM 实看成片 ${inspectedFrames?.length ?? 4} 帧${visualModel ? ` (${visualModel})` : ""}${visualSummary ? `：${visualSummary}` : ""}`,
      }
    : llmUsed || jevUsed
      ? {
          status: state.lastRender?.outputPath ? "unknown" : "evaluated",
          detail: state.lastRender?.outputPath
            ? `仅时间线文字/节拍核查（未实看成片画面：${llmFailedReason || "视觉模型未参与"}）`
            : [llmUsed ? "LLM 仅审时间线文本" : "", jevUsed ? "JEV 节拍复核" : ""].filter(Boolean).join(" + "),
        }
      : {
          status: "unknown",
          detail: options?.skipRemote
            ? "已跳过远程审片模型（未知内容连贯性，不能视为通过）"
            : llmFailedReason || "视觉/叙事审片模型未配置或未返回结果（状态未知）",
        };

  const approvedMeta = state.videoOsMeta?.approved ?? false;
  const activeHash = state.videoOsMeta?.activeApproval?.contentHash;
  const humanApproval: NleCriticLayerStatus["humanApproval"] = approvedMeta
    ? {
        approved: true,
        stale: !activeHash,
        detail: activeHash ? "已完成内容绑定核准" : "仅人工标记（缺内容哈希绑定）",
      }
    : { approved: false, stale: false, detail: "待人工签署核准" };

  const blockers = findings.filter((f) => f.severity === "blocker").length;
  const warns = findings.filter((f) => f.severity === "warn").length;
  const score = Math.max(15, 100 - blockers * 30 - warns * 10);
  const verdict: NleCriticReport["verdict"] =
    blockers > 0 || fileVerification.status === "failed"
      ? "NEEDS_FIX"
      : warns > 0
        ? "WARN"
        : "PASS";

  return {
    score,
    verdict,
    findings,
    worldStateRefs,
    jevUsed,
    llmUsed,
    visualReviewed,
    visualModel,
    visualSummary,
    inspectedFrames,
    layers: {
      timelineHealth: {
        status: timelineBlockers > 0 ? "blocker" : timelineWarns > 0 ? "warn" : "pass",
        blockers: timelineBlockers,
        warns: timelineWarns,
      },
      fileVerification,
      contentReview,
      humanApproval,
    },
    checkedAt: Date.now(),
  };
}

/**
 * 基于当前多轨工程一次生成多画幅成品（例如同时交付 9:16 竖屏 + 16:9 横屏 + 1:1 方形），
 * 并自动把比例不匹配的镜头切换为 `blur_fill` 消除黑边。
 */
export async function batchRenderNleRatios(
  state: NleProjectState,
  ratios: NleRatio[],
  deps?: {
    renderFn?: (st: NleProjectState) => Promise<NleRenderResult>;
    onProgress?: (ratio: NleRatio, index: number, total: number) => void;
  },
): Promise<NleBatchRatioItem[]> {
  const uniqueRatios = Array.from(new Set(ratios));
  const assetById = new Map(state.assets.map((a) => [a.id, a]));
  const renderFn = deps?.renderFn ?? ((st) => renderNleProject(st));
  const outputs: NleBatchRatioItem[] = [];

  for (let i = 0; i < uniqueRatios.length; i++) {
    const ratio = uniqueRatios[i];
    deps?.onProgress?.(ratio, i + 1, uniqueRatios.length);
    const adaptedState: NleProjectState = {
      ...state,
      ratio,
      title: `${state.title || "成片"}-${ratio.replace(":", "x")}`,
      videoTrack: state.videoTrack.map((clip) => {
        const asset = assetById.get(clip.assetId);
        return {
          ...clip,
          fit:
            clip.fit === "contain"
              ? "contain"
              : recommendedFitForAsset(ratio, asset?.width, asset?.height),
        };
      }),
    };
    const result = await renderFn(adaptedState);
    outputs.push({ ratio, result });
  }
  return outputs;
}

/**
 * 导出标准跨软件工程时间线文件（OTIO / Premiere XML），对接既有 `autocut_export_timeline`。
 */
export async function exportNleTimelinePackage(
  state: NleProjectState,
  format: "otio" | "premiere_xml",
) {
  const primary = state.videoTrack[0]?.sourcePath || "";
  if (!primary) {
    throw new Error("请先在主轨 V1 添加至少一段画面再导出时间线工程");
  }
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const segments = slots.map((s) => ({
    id: s.clip.id,
    start: s.clip.sourceStart,
    end: s.clip.sourceEnd,
    label: s.clip.label,
  }));
  const sceneCuts = slots.slice(1).map((s) => s.timelineStart);
  const subtitles = state.subtitleTrack.map((c) => ({
    id: c.id,
    start: c.start,
    end: c.end,
    text: c.text,
    speaker: c.speaker,
  }));
  return exportAutoCutNleTimeline({
    sourcePath: primary,
    title: state.title || "云章多轨工程",
    format,
    segments,
    sceneCuts,
    subtitles,
    fps: state.fps,
  });
}
