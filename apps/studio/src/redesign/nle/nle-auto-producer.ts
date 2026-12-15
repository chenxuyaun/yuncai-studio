/**
 * 云章「AI 全自动多轨制片与跨工作台转工程引擎」
 *
 * 1. Voice-Master 声画对齐全自动出片（主题/文案 -> 分镜脚本 -> 逐镜 TTS 配音定轴 -> AI 生图/素材混剪 -> 四轨工程）
 * 2. 图文工坊 EditorialDeck -> 四轨可编辑工程（卡面 PNG + 逐页旁白与字幕）
 * 3. 剧集工作台 StoryDetailResponse -> 四轨可编辑工程（视频/关键帧 + 对白音频/自动补配）
 * 4. 音画节奏一键对齐（按 A1 口播段边界重算 V1 镜头时长并补偿 xfade 转场重叠）
 */
import { inTauri } from "../../lib/api-base";
import { chatComplete } from "../../lib/api-chat";
import { queryJob, submitJob } from "../../lib/api-jobs";
import type { EditorialCardPage, EditorialDeck } from "../editorial-studio/editorial-types";
import type { StoryDetailResponse, StoryShotView } from "../story-video-api";
import {
  generateNleI2vClip,
  importNleMediaFile,
  narrateNleTts,
  probeNleVideoService,
  type NleNarrateCueItem,
  type NleNarrateResponse,
} from "./nle-api";
import {
  computeV1TimelineLayout,
  createEmptyNleProject,
  makeNleId,
} from "./nle-engine";
import type {
  NleAudioClip,
  NleCreationMode,
  NleCreativeBrief,
  NleFitMode,
  NleMasterClock,
  NleMediaAsset,
  NleMissingShotSlot,
  NleMotionFrameBox,
  NleMotionPreset,
  NleProjectState,
  NleRatio,
  NleShotDirectorSpec,
  NleSubtitleCue,
  NleSubtitlePreset,
  NleTransitionKind,
  NleVideoClip,
  NleVisualRealization,
} from "./nle-types";

export type AutoProduceVisualMode = "ai_images" | "ai_videos" | "reuse_assets";
export type AutoProduceStage = "planning" | "narrating" | "imaging" | "assembling" | "done";

export interface AutoProduceShotSpec {
  id: string;
  label: string;
  narrationText: string;
  imagePrompt: string;
  transitionAfter: NleTransitionKind;
  directorSpec?: NleShotDirectorSpec;
}

export interface AutoProducePlan {
  title: string;
  ratio: NleRatio;
  subtitlePreset: NleSubtitlePreset;
  visualStylePrompt: string;
  brief?: NleCreativeBrief;
  shots: AutoProduceShotSpec[];
  usedFallback: boolean;
}

export interface AutoProduceProgress {
  stage: AutoProduceStage;
  current: number;
  total: number;
  message: string;
}

export interface AutoProduceVisualOutcome {
  shotId: string;
  shotIndex: number;
  requestedMedia: "ai_dynamic_video" | "ai_image" | "reuse_asset";
  actualRealization: NleVisualRealization;
  status:
    | "generated"
    | "fallback_motion"
    | "fallback_image"
    | "reused"
    | "mock"
    | "missing"
    | "failed"
    | "cancelled";
  sourcePath: string | null;
  firstFramePath?: string | null;
  failureReason?: string;
  fallbackReason?: string;
  userApprovedFallback?: boolean;
  isMock?: boolean;
  note?: string;
}

export interface AutoProduceResult {
  project: NleProjectState;
  plan: AutoProducePlan;
  visualOutcomes: AutoProduceVisualOutcome[];
  warnings: string[];
}

export interface AutoProduceDeps {
  llmComplete?: (prompt: string, system: string) => Promise<string | null>;
  narrateTts?: (text: string, voice?: string) => Promise<NleNarrateResponse>;
  generateImage?: (
    prompt: string,
    ratio: NleRatio,
    signal?: AbortSignal,
    sourceImages?: string[],
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  generateVideoClip?: (
    request: {
      prompt: string;
      firstFramePath?: string;
      lastFramePath?: string;
      ratio: NleRatio;
      durationSec?: number;
      motionDescription?: string;
      cameraMotion?: string;
      forbiddenChanges?: string[];
    },
    signal?: AbortSignal,
  ) => Promise<{
    ok: boolean;
    path?: string;
    error?: string;
    isMock?: boolean;
    protocol?: string;
    upstreamJobId?: string;
  }>;
  importMedia?: (path: string) => Promise<NleMediaAsset>;
}

const ROUND3 = (n: number) => Math.round(n * 1000) / 1000;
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

function normalizeTransition(raw?: string | null, fallback: NleTransitionKind = "dissolve"): NleTransitionKind {
  const clean = (raw ?? "").trim().toLowerCase() as NleTransitionKind;
  if (VALID_TRANSITIONS.has(clean)) return clean;
  if (clean.includes("fade")) return "fade";
  if (clean.includes("wipe")) return "wipe";
  if (clean.includes("slide")) return "slide";
  if (clean.includes("zoom")) return "zoom";
  return fallback;
}

/**
 * 计算与 Rust `nle::build_nle_filter_graph` / TS `computeV1TimelineLayout` 严格消除漂移的镜头时长：
 * 当第 i 段镜头后接转场 `td` 且 `td <= min(effDur*0.45, nextEff*0.45)` 时，
 * 将第 i 段的 `clipSpanSec` 设为 `targetAdvanceSec + td`，使第 i+1 段精确落在 `cursor_i + targetAdvanceSec` 上。
 */
export function computeOverlapCompensatedSpan(
  targetAdvanceSec: number,
  nextTargetAdvanceSec: number,
  requestedTransition: NleTransitionKind,
  requestedTransitionDuration = 0.4,
): {
  clipSpanSec: number;
  transitionAfter: NleTransitionKind;
  transitionDuration: number;
} {
  const safeTarget = Math.max(0.4, ROUND3(targetAdvanceSec));
  if (
    requestedTransition === "none" ||
    safeTarget < 0.75 ||
    nextTargetAdvanceSec < 0.75
  ) {
    return {
      clipSpanSec: safeTarget,
      transitionAfter: "none",
      transitionDuration: 0.4,
    };
  }

  // 要保证 computeV1TimelineLayout 中 overlapAfter === td（不被 0.45 倍率截断），需：
  // 1) td <= (safeTarget + td) * 0.45  => td <= safeTarget * 0.818
  // 2) td <= nextTargetAdvanceSec * 0.44（留 1% 浮点安全余量）
  const maxBySelf = safeTarget * 0.65;
  const maxByNext = nextTargetAdvanceSec * 0.44;
  const safeTd = ROUND3(Math.min(requestedTransitionDuration, 2, maxBySelf, maxByNext));
  if (safeTd < 0.15) {
    return {
      clipSpanSec: safeTarget,
      transitionAfter: "none",
      transitionDuration: 0.4,
    };
  }

  return {
    clipSpanSec: ROUND3(safeTarget + safeTd),
    transitionAfter: requestedTransition,
    transitionDuration: safeTd,
  };
}

function splitScriptIntoShotTexts(rawText: string, targetShots: number): string[] {
  const clean = rawText
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!clean) {
    return [
      "今天用一套高效的方法，把复杂问题一次讲透。",
      "很多人一开始就忽略了真正决定上限的关键细节。",
      "把核心步骤拆成可执行动作，哪怕新手也能立刻上手。",
      "收藏这条内容，下次需要时直接对照实操。",
    ];
  }

  const chunks = clean
    .split(/[\n。！？!?；;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  if (chunks.length >= 3) {
    // 若句子过多，邻近合并到目标镜头数附近（最多 8 镜）
    const cap = Math.max(3, Math.min(8, targetShots));
    if (chunks.length <= cap) return chunks;
    const perGroup = Math.ceil(chunks.length / cap);
    const merged: string[] = [];
    for (let i = 0; i < chunks.length; i += perGroup) {
      merged.push(chunks.slice(i, i + perGroup).join("，"));
    }
    return merged.slice(0, 8);
  }

  // 短文本按逗号或长度拆分为 4 段口播脚本
  const subParts = clean
    .split(/[，,、]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  if (subParts.length >= 4) {
    return subParts.slice(0, Math.min(7, subParts.length));
  }

  const topicHead = clean.slice(0, 38);
  return [
    `很多人都在聊${topicHead}，但真正用对方法的人不到一成。`,
    `先说最核心的结论：围绕${topicHead}，一定要先抓关键主线。`,
    "把繁琐步骤精简成标准动作后，效率和稳定性都会明显提升。",
    `现在就可以对照这套思路试试看，欢迎在评论区聊聊你的实践结果。`,
  ];
}

export function computeDefaultMotionBox(preset: NleMotionPreset): NleMotionFrameBox | undefined {
  switch (preset) {
    case "zoom_in":
      return { startX: 0.5, startY: 0.5, startScale: 1.0, endX: 0.5, endY: 0.5, endScale: 1.16 };
    case "zoom_out":
      return { startX: 0.5, startY: 0.5, startScale: 1.16, endX: 0.5, endY: 0.5, endScale: 1.0 };
    case "pan_left":
      return { startX: 0.56, startY: 0.5, startScale: 1.12, endX: 0.44, endY: 0.5, endScale: 1.12 };
    case "pan_right":
      return { startX: 0.44, startY: 0.5, startScale: 1.12, endX: 0.56, endY: 0.5, endScale: 1.12 };
    default:
      return undefined;
  }
}

function buildVisualStyleFromBrief(brief?: NleCreativeBrief): string {
  if (!brief) {
    return "editorial cinematic photography, natural lighting, crisp composition, rich texture, no text, no watermark";
  }
  const styleMap: Record<string, string> = {
    "电影质感": "cinematic film still, 35mm anamorphic lens, natural film grain",
    "日系纯爱光影": "Makoto Shinkai / Kyoto Animation style anime lighting, expressive sky, delicate emotional framing",
    "科幻未来": "futuristic sci-fi cinematography, volumetric lighting, crisp architectural detail",
    "暖调纪实": "warm documentary photography, authentic natural light, candid framing",
    "唯美国风": "poetic Chinese ink and atmospheric cinema, soft mist, warm amber highlights",
    "赛博光影": "cyberpunk neon rim light, wet reflections, high contrast",
    "极简商业": "minimalist editorial studio photography, clean negative space, soft diffused light",
  };
  const moodMap: Record<string, string> = {
    "史诗": "epic scale, dramatic atmosphere",
    "温暖": "warm nostalgic glow, gentle intimacy",
    "温柔催泪": "bittersweet tender emotion, soft light bloom",
    "悬疑": "tense chiaroscuro shadows, suspenseful framing",
    "励志": "uplifting golden hour energy, forward momentum",
    "冷峻": "cool desaturated tone, restrained stillness",
  };
  const parts = [
    (brief.visualStyle && styleMap[brief.visualStyle]) || brief.visualStyle || "editorial cinematic photography",
    (brief.mood && moodMap[brief.mood]) || brief.mood || "",
    brief.genre ? `genre: ${brief.genre}` : "",
    brief.forbiddenElements?.length ? `avoid: ${brief.forbiddenElements.join(", ")}` : "",
    "no text, no watermark",
  ]
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.join(", ");
}

export function buildFallbackAutoProducePlan(
  topicOrScript: string,
  opts?: {
    ratio?: NleRatio;
    subtitlePreset?: NleSubtitlePreset;
    targetShots?: number;
    brief?: NleCreativeBrief;
  },
): AutoProducePlan {
  const clean = topicOrScript.trim();
  const segments = splitScriptIntoShotTexts(clean, opts?.targetShots ?? 5);
  const firstLine = clean.split(/[\n。！？!?]/)[0]?.trim() || "AI 全自动短片";
  const title = firstLine.length > 24 ? `${firstLine.slice(0, 23)}…` : firstLine;

  const visualStylePrompt = buildVisualStyleFromBrief(opts?.brief);

  const shots: AutoProduceShotSpec[] = segments.map((line, idx) => ({
    id: makeNleId("shot"),
    label: idx === 0 ? "开篇钩子" : idx === segments.length - 1 ? "总结收尾" : `分镜 ${idx + 1}`,
    narrationText: line,
    imagePrompt: `Visual scene illustrating: ${line}. ${title}. ${visualStylePrompt}`,
    transitionAfter: idx < segments.length - 1 ? "dissolve" : "none",
    directorSpec: {
      narrativePurpose: idx === 0 ? "建立开篇情绪与问题" : idx === segments.length - 1 ? "收束落点" : "推进核心事件",
      subject: title,
      actionStart: "画面稳定切入主体状态",
      actionProcess: `围绕「${line.slice(0, 24)}」产生明确动作与视线变化`,
      actionEnd: "动作完成并自然留白衔接下一镜",
      shotSize: idx === 0 ? "全景" : idx === segments.length - 1 ? "近景" : "中景",
      cameraAngle: "平视",
      cameraMotion: idx % 2 === 0 ? "缓慢推进" : "轻微跟拍",
      setting: opts?.brief?.visualStyle || "主场景",
      lighting: opts?.brief?.mood || "自然光影",
      continuityMode: idx === 0 ? "reset" : "inherit",
      forbiddenChanges: opts?.brief?.forbiddenElements ?? ["禁止面部畸变", "禁止画面内嵌文字水印"],
      acceptanceCriteria: "主体清晰、动作真实、符合本镜情绪与风格",
    },
  }));

  return {
    title,
    ratio: opts?.ratio ?? opts?.brief?.ratio ?? "9:16",
    subtitlePreset: opts?.subtitlePreset ?? "douyin",
    visualStylePrompt,
    brief: opts?.brief,
    shots,
    usedFallback: true,
  };
}

/**
 * 第一阶段：调用 LLM 将主题或文稿策划为分镜配音脚本（显式注入题材/风格/情绪/禁忌/来源，失败明确标记 usedFallback）。
 */
export async function planFullAutoVideoScript(
  topicOrScript: string,
  opts?: {
    ratio?: NleRatio;
    subtitlePreset?: NleSubtitlePreset;
    targetShots?: number;
    brief?: NleCreativeBrief;
    deps?: Pick<AutoProduceDeps, "llmComplete">;
  },
): Promise<AutoProducePlan> {
  const fallback = buildFallbackAutoProducePlan(topicOrScript, opts);
  const targetCount = Math.max(3, Math.min(8, opts?.targetShots ?? 5));
  const brief = opts?.brief;

  const systemPrompt = [
    "你是云章短视频编导兼摄影指导。",
    "把用户输入的主题、文稿和创作约束拆成适合逐句配音和可控生图/生视频的分镜脚本，严格只输出 JSON（不要代码块）：",
    '{"title":"短片标题(<=20字)","visualStylePrompt":"统一英文视觉风格描述(不含文字水印)","shots":[{"label":"镜头短名","narrationText":"自然口语化的单镜旁白(12-45字)","imagePrompt":"对应画面英文生图提示词(具体景别/主体/动作/光线/氛围, no text)","transitionAfter":"dissolve|fade|slide|zoom|none","directorSpec":{"narrativePurpose":"叙事目的","subject":"主体","actionStart":"起态","actionProcess":"过程动作","actionEnd":"终态","shotSize":"远景|全景|中景|近景|特写","cameraAngle":"平视|仰拍|俯拍","cameraMotion":"推近|拉远|摇镜|固定","setting":"场景","lighting":"光线","facingDirection":"朝向","continuityMode":"inherit|reset","forbiddenChanges":["禁止变化项"],"acceptanceCriteria":"通过标准"}}]}',
    `要求：共 ${targetCount} 个镜头；最后一镜 transitionAfter 必须为 "none"；必须严格落实风格、情绪、禁用元素和必需来源。`,
  ].join("\n");

  const briefLines = brief
    ? [
        brief.genre ? `题材类型：${brief.genre}` : "",
        brief.visualStyle ? `视觉风格：${brief.visualStyle}` : "",
        brief.mood ? `情绪基调：${brief.mood}` : "",
        brief.audience ? `目标受众：${brief.audience}` : "",
        brief.musicBrief ? `音乐/节奏要求：${brief.musicBrief}` : "",
        brief.forbiddenElements?.length ? `禁用元素：${brief.forbiddenElements.join("、")}` : "",
        brief.requiredSources?.length ? `必需来源：${brief.requiredSources.join("、")}` : "",
        brief.lockedRequirements?.length ? `锁定约束：${brief.lockedRequirements.join("；")}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  const userPrompt = [
    `目标画幅：${opts?.ratio ?? brief?.ratio ?? "9:16"}`,
    `字幕风格：${opts?.subtitlePreset ?? "douyin"}`,
    briefLines,
    `用户主题或完整文案：\n${topicOrScript.trim() || "日常高效创作指南"}`,
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const raw = opts?.deps?.llmComplete
      ? await opts.deps.llmComplete(userPrompt, systemPrompt)
      : (await chatComplete(userPrompt, systemPrompt, { tier: "balanced", temperature: 0.35 }))?.text ?? null;
    if (!raw) return fallback;
    const sIdx = raw.indexOf("{");
    const eIdx = raw.lastIndexOf("}");
    if (sIdx < 0 || eIdx <= sIdx) return fallback;
    const parsed = JSON.parse(raw.slice(sIdx, eIdx + 1)) as {
      title?: string;
      visualStylePrompt?: string;
      shots?: Array<{
        label?: string;
        narrationText?: string;
        imagePrompt?: string;
        transitionAfter?: string;
        directorSpec?: NleShotDirectorSpec;
      }>;
    };
    if (!Array.isArray(parsed.shots) || parsed.shots.length === 0) return fallback;

    const validShots: AutoProduceShotSpec[] = [];
    for (let idx = 0; idx < parsed.shots.length && validShots.length < 8; idx++) {
      const s = parsed.shots[idx];
      const text = (s?.narrationText ?? "").trim();
      if (!s || !text) continue;
      validShots.push({
        id: makeNleId("shot"),
        label: (s.label ?? "").trim() || `镜头 ${idx + 1}`,
        narrationText: text,
        imagePrompt:
          (s.imagePrompt ?? "").trim() ||
          `Cinematic scene representing: ${text}, ${fallback.visualStylePrompt}`,
        transitionAfter: normalizeTransition(s.transitionAfter, "dissolve"),
        directorSpec: s.directorSpec,
      });
    }

    if (validShots.length === 0) return fallback;
    validShots[validShots.length - 1].transitionAfter = "none";

    return {
      title: (parsed.title ?? "").trim() || fallback.title,
      ratio: opts?.ratio ?? fallback.ratio,
      subtitlePreset: opts?.subtitlePreset ?? fallback.subtitlePreset,
      visualStylePrompt: (parsed.visualStylePrompt ?? "").trim() || fallback.visualStylePrompt,
      brief,
      shots: validShots,
      usedFallback: false,
    };
  } catch {
    return fallback;
  }
}

function mapRatioForImageJob(ratio: NleRatio): string {
  if (ratio === "16:9") return "16:9";
  if (ratio === "1:1") return "1:1";
  return "9:16";
}

export async function generateShotImageViaJobs(
  prompt: string,
  ratio: NleRatio,
  signal?: AbortSignal,
  sourceImages?: string[],
): Promise<{ ok: boolean; path?: string; error?: string }> {
  if (!inTauri) {
    return { ok: false, error: "AI 生图需要在桌面端运行" };
  }
  try {
    const cleanRefs = (sourceImages ?? []).map((s) => s.trim()).filter(Boolean);
    const ids = await submitJob({
      prompt,
      ratio: mapRatioForImageJob(ratio),
      longEdge: 1280,
      count: 1,
      ...(cleanRefs[0] ? { sourceImage: cleanRefs[0] } : {}),
      ...(cleanRefs.length > 0 ? { sourceImages: cleanRefs } : {}),
    });
    const jobId = ids?.[0];
    if (!jobId) {
      return { ok: false, error: "图片模型服务未就绪，请在「设置 → 模型中心」检查出图服务" };
    }
    const started = Date.now();
    const timeoutMs = 180_000;
    while (Date.now() - started < timeoutMs) {
      if (signal?.aborted) {
        return { ok: false, error: "已取消生成" };
      }
      const res = await queryJob(jobId);
      const job = res?.job;
      if (!job) {
        return { ok: false, error: res?.note ?? "未找到出图任务记录" };
      }
      const st = (job.status ?? "").trim().toLowerCase();
      if (st === "完成" || st === "succeeded" || st === "done") {
        return job.resultPath
          ? { ok: true, path: job.resultPath }
          : { ok: false, error: "任务已完成但未产出文件" };
      }
      if (st === "失败" || st === "已取消" || st === "failed" || st === "cancelled" || st === "canceled") {
        return { ok: false, error: job.message || "AI 出图任务失败或已取消" };
      }
      await new Promise((r) => setTimeout(r, 800));
    }
    return { ok: false, error: "AI 出图等待超时" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function shiftCuesToOffset(
  cues: NleNarrateCueItem[],
  offsetSec: number,
  speaker?: string,
  extra?: { voiceoverClipId?: string; estimatedTiming?: boolean },
): NleSubtitleCue[] {
  return cues.map((cue) => ({
    id: makeNleId("sub"),
    start: ROUND3(offsetSec + cue.start),
    end: ROUND3(Math.max(offsetSec + cue.start + 0.15, offsetSec + cue.end)),
    text: cue.text,
    ...(speaker ? { speaker } : {}),
    ...(extra?.voiceoverClipId ? { voiceoverClipId: extra.voiceoverClipId, lockedToVoiceover: true } : {}),
    ...(extra?.estimatedTiming !== undefined
      ? { estimatedTiming: extra.estimatedTiming, timingConfidence: extra.estimatedTiming ? 0.55 : 0.95 }
      : {}),
    ...(Array.isArray(cue.words) && cue.words.length > 0
      ? {
          words: cue.words.map((w) => ({
            start: ROUND3(offsetSec + w.start),
            end: ROUND3(offsetSec + w.end),
            word: w.word,
          })),
        }
      : {}),
  }));
}

function createV1ClipFromAsset(
  asset: NleMediaAsset,
  spanSec: number,
  label: string,
  transitionAfter: NleTransitionKind,
  transitionDuration: number,
  fit: NleFitMode = "cover",
  opts?: {
    sceneIndex?: number;
    motionPreset?: NleMotionPreset;
    realization?: NleVisualRealization;
    production?: NleVideoClip["production"];
    directorSpec?: NleShotDirectorSpec;
  },
): NleVideoClip {
  if (asset.mediaType === "image") {
    const motionPreset: NleMotionPreset = opts?.motionPreset ?? "none";
    const motionBox = computeDefaultMotionBox(motionPreset);
    const realization: NleVisualRealization =
      opts?.realization ?? (motionPreset !== "none" ? "image_2d_motion" : "still_image");
    return {
      id: makeNleId("vclip"),
      assetId: asset.id,
      sourcePath: asset.sourcePath,
      mediaType: "image",
      label,
      sceneIndex: opts?.sceneIndex,
      sourceStart: 0,
      sourceEnd: ROUND3(Math.max(0.4, spanSec)),
      sourceDuration: ROUND3(Math.max(5, spanSec)),
      speed: 1,
      volume: 1,
      fit,
      motionPreset,
      ...(motionBox ? { motionBox } : {}),
      realization,
      ...(opts?.production ? { production: opts.production } : {}),
      ...(opts?.directorSpec ? { directorSpec: opts.directorSpec } : {}),
      transitionAfter,
      transitionDuration,
      hasAudio: false,
      thumbs: asset.thumbs,
    };
  }

  // 视频素材若短于目标 spanSec，通过适当放慢速率（最低 0.5x）尽量贴合声画时长
  const rawMax = Math.max(0.4, asset.durationSec || 4);
  let speed = 1;
  let sourceEnd = Math.min(rawMax, spanSec);
  if (rawMax < spanSec) {
    speed = ROUND3(Math.max(0.5, rawMax / spanSec));
    sourceEnd = rawMax;
  }
  return {
    id: makeNleId("vclip"),
    assetId: asset.id,
    sourcePath: asset.sourcePath,
    mediaType: "video",
    label,
    sceneIndex: opts?.sceneIndex,
    sourceStart: 0,
    sourceEnd: ROUND3(sourceEnd),
    sourceDuration: rawMax,
    speed,
    volume: 0.2,
    fit,
    realization: opts?.realization ?? "real_video_clip",
    ...(opts?.production ? { production: opts.production } : {}),
    ...(opts?.directorSpec ? { directorSpec: opts.directorSpec } : {}),
    transitionAfter,
    transitionDuration,
    hasAudio: asset.hasAudio,
    thumbs: asset.thumbs,
  };
}

export interface ProduceFullAutoInput {
  topicOrScript: string;
  editedPlan?: AutoProducePlan;
  ratio?: NleRatio;
  subtitlePreset?: NleSubtitlePreset;
  voice?: string;
  visualMode?: AutoProduceVisualMode;
  creationMode?: NleCreationMode;
  masterClock?: NleMasterClock;
  brief?: NleCreativeBrief;
  /** 视频服务缺失或生成失败时默认保留缺镜（strict_missing），仅用户批准才降级 2D 运镜 */
  fallbackPolicy?: "strict_missing" | "allow_2d_motion";
  userApprovedFallback?: boolean;
  existingAssets?: NleMediaAsset[];
  bgmAsset?: NleMediaAsset | null;
  characterRefPaths?: string[];
  sceneRefPaths?: string[];
  propRefPaths?: string[];
}

/**
 * Voice-Master 声画同步全自动出片核心执行器：
 * Step 1 规划脚本（注入题材/风格/情绪/禁忌，或使用用户微调后的脚本）
 * Step 2 逐镜合成旁白确定真实物理时长，并按累计偏移写入 A1 + T1（绑定语音 ID）
 * Step 3 为每镜准备视觉素材（独立维护 ContinuityVault 连续参考图；禁止失败退图伪标 generated，禁止缺镜轮播）
 * Step 4 按 xfade 重叠补偿构建锁定声画边界的 V1 + 显式 missingShots + A2 BGM
 */
export async function produceFullAutoNleProject(
  input: ProduceFullAutoInput,
  onProgress?: (p: AutoProduceProgress) => void,
  signal?: AbortSignal,
  deps?: AutoProduceDeps,
): Promise<AutoProduceResult> {
  const narrate = deps?.narrateTts ?? narrateNleTts;
  const importMedia = deps?.importMedia ?? importNleMediaFile;
  const genImage = deps?.generateImage ?? generateShotImageViaJobs;
  const genVideo =
    deps?.generateVideoClip ??
    (async (req, sig) => {
      if (!inTauri) return { ok: false, error: "AI 视频生成需要在桌面端运行" };
      if (sig?.aborted) return { ok: false, error: "已取消生成" };
      try {
        const res = await generateNleI2vClip({
          prompt: req.prompt,
          firstFramePath: req.firstFramePath,
          lastFramePath: req.lastFramePath,
          ratio: req.ratio,
          durationSec: req.durationSec,
        });
        return {
          ok: true,
          path: res.videoPath,
          isMock: res.protocol === "mock",
          protocol: res.protocol,
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
  const visualMode: AutoProduceVisualMode = input.visualMode ?? "ai_images";
  const fallbackPolicy = input.fallbackPolicy ?? "strict_missing";
  const warnings: string[] = [];
  let videoEngineReady = false;
  let videoServiceIsMock = false;
  if (visualMode === "ai_videos") {
    if (deps?.generateVideoClip) {
      videoEngineReady = true;
    } else if (inTauri) {
      const status = await probeNleVideoService().catch(() => null);
      videoEngineReady = Boolean(status?.configured);
      videoServiceIsMock = Boolean(status?.mockMode);
    }
    if (!videoEngineReady) {
      warnings.push(
        fallbackPolicy === "allow_2d_motion"
          ? "未配置外部视频模型，按已批准策略使用高清关键帧 + 2D 运镜替代"
          : "未配置外部动态视频模型，已保留动态视频缺口等待补齐或改选图文模式",
      );
    } else if (videoServiceIsMock) {
      warnings.push("当前视频服务处于本地演练模拟模式（Mock），产出仅可用于流程验证，不可作为正式成片交付");
    }
  }

  if (signal?.aborted) throw new Error("已取消全自动出片");

  onProgress?.({
    stage: "planning",
    current: 0,
    total: 1,
    message: input.editedPlan ? "载入分镜脚本…" : "正在策划分镜脚本与画面提示词…",
  });

  const plan =
    input.editedPlan ??
    (await planFullAutoVideoScript(input.topicOrScript, {
      ratio: input.ratio,
      subtitlePreset: input.subtitlePreset,
      brief: input.brief,
      deps,
    }));
  if (!input.editedPlan && plan.usedFallback) {
    warnings.push("分镜规划模型未返回有效结构化 JSON，已采用确定性规则拆镜（可在分镜板修订）");
  }

  const targetRatio = input.ratio ?? plan.ratio ?? "9:16";
  const targetPreset = input.subtitlePreset ?? plan.subtitlePreset ?? "douyin";
  const totalShots = plan.shots.length;
  if (totalShots === 0) {
    throw new Error("未生成有效分镜，请补充主题或文稿内容后重试");
  }

  // Step 2: 逐镜合成配音（Voice-Master 真相源）
  const shotAudios: Array<{
    shot: AutoProduceShotSpec;
    tts: NleNarrateResponse;
    asset: NleMediaAsset;
    timelineStart: number;
    voClipId: string;
  }> = [];
  let cursor = 0;

  for (let i = 0; i < totalShots; i++) {
    if (signal?.aborted) throw new Error("已取消全自动出片");
    const shot = plan.shots[i];
    onProgress?.({
      stage: "narrating",
      current: i + 1,
      total: totalShots,
      message: `正在合成第 ${i + 1}/${totalShots} 镜配音：${shot.label}`,
    });

    const tts = await narrate(shot.narrationText, input.voice);
    let audioAsset: NleMediaAsset;
    try {
      audioAsset = await importMedia(tts.audioPath);
    } catch {
      audioAsset = {
        id: makeNleId("asset"),
        name: `${shot.label}-配音`,
        sourcePath: tts.audioPath,
        mediaType: "audio",
        durationSec: Math.max(0.5, tts.durationSec),
        hasAudio: true,
        thumbs: [],
        addedAt: Date.now(),
      };
    }

    shotAudios.push({
      shot,
      tts,
      asset: audioAsset,
      timelineStart: ROUND3(cursor),
      voClipId: makeNleId("vo"),
    });
    cursor = ROUND3(cursor + Math.max(0.5, tts.durationSec));
  }

  // Step 3: 逐镜匹配/生成视觉画面（独立 ContinuityVault 保存参考图，不因前镜变成 MP4 而断链）
  const reusableVisuals = (input.existingAssets ?? []).filter((a) => a.mediaType !== "audio");
  const initialVaultRefs = [
    ...(input.characterRefPaths ?? []),
    ...(input.sceneRefPaths ?? []),
    ...(input.propRefPaths ?? []),
    ...reusableVisuals.filter((a) => a.mediaType === "image").map((a) => a.sourcePath),
  ].filter(Boolean);
  let lastApprovedStillFramePath: string | null = null;

  interface PreparedVisualSlot {
    asset: NleMediaAsset | null;
    firstFramePath?: string | null;
    requestedMedia: "ai_dynamic_video" | "ai_image" | "reuse_asset";
    actualRealization: NleVisualRealization;
    motionPreset: NleMotionPreset;
    fallbackReason?: string;
    failureReason?: string;
    isMock?: boolean;
  }

  const shotSlots: PreparedVisualSlot[] = [];
  const visualOutcomes: AutoProduceVisualOutcome[] = [];
  let reuseCursor = 0;

  for (let i = 0; i < totalShots; i++) {
    if (signal?.aborted) throw new Error("已取消全自动出片");
    const shot = plan.shots[i];
    const shotDur = Math.max(0.5, shotAudios[i]!.tts.durationSec);
    if (shot.directorSpec?.continuityMode === "reset") {
      lastApprovedStillFramePath = null;
    }

    if (visualMode === "ai_images" || visualMode === "ai_videos") {
      const requestedMedia = visualMode === "ai_videos" ? "ai_dynamic_video" : "ai_image";
      if (visualMode === "ai_videos" && !videoEngineReady && fallbackPolicy === "strict_missing") {
        const msg = "未配置外部动态视频模型，保留动态视频缺口";
        shotSlots.push({
          asset: null,
          requestedMedia,
          actualRealization: "missing_pending",
          motionPreset: "none",
          failureReason: msg,
        });
        visualOutcomes.push({
          shotId: shot.id,
          shotIndex: i,
          requestedMedia,
          actualRealization: "missing_pending",
          status: "missing",
          sourcePath: null,
          failureReason: msg,
          note: msg,
        });
        continue;
      }

      onProgress?.({
        stage: "imaging",
        current: i + 1,
        total: totalShots,
        message:
          visualMode === "ai_videos" && videoEngineReady
            ? `正在生成第 ${i + 1}/${totalShots} 镜 AI 动态视频：${shot.label}`
            : `正在为第 ${i + 1}/${totalShots} 镜生成配图：${shot.label}`,
      });

      const dir = shot.directorSpec;
      const structuredParts = dir
        ? [
            dir.subject ? `subject: ${dir.subject}` : "",
            dir.shotSize ? `framing: ${dir.shotSize}` : "",
            dir.setting ? `setting: ${dir.setting}` : "",
            dir.lighting ? `lighting: ${dir.lighting}` : "",
            dir.actionStart ? `start state: ${dir.actionStart}` : "",
          ].filter(Boolean)
        : [];
      const fullPrompt = [plan.visualStylePrompt, shot.imagePrompt, ...structuredParts]
        .filter(Boolean)
        .join(". ")
        .trim();

      const refsForShot = lastApprovedStillFramePath
        ? [lastApprovedStillFramePath, ...initialVaultRefs.slice(0, 2)]
        : initialVaultRefs.slice(0, 2);

      const imgRes = await genImage(fullPrompt, targetRatio, signal, refsForShot);
      if (imgRes.ok && imgRes.path) {
        // 独立保存本镜首帧到 ContinuityVault，确保后续镜头在当前镜头转成 MP4 后依然拿到关键帧参考
        lastApprovedStillFramePath = imgRes.path;

        if (visualMode === "ai_videos") {
          const modelDurSec = Math.min(10, Math.max(4, Math.round(shotDur)));
          if (shotDur > 10.5) {
            warnings.push(
              `第 ${i + 1} 镜「${shot.label}」旁白 ${shotDur.toFixed(1)}s 超过单段 I2V 10s 上限，建议拆分为 2 个子镜`,
            );
          }
          if (videoEngineReady) {
            const vidRes = await genVideo(
              {
                prompt: `${shot.label}, ${fullPrompt}`,
                firstFramePath: imgRes.path,
                ratio: targetRatio,
                durationSec: modelDurSec,
                motionDescription: dir?.actionProcess || shot.narrationText,
                cameraMotion: dir?.cameraMotion,
                forbiddenChanges: dir?.forbiddenChanges,
              },
              signal,
            );
            if (vidRes.ok && vidRes.path) {
              try {
                const imported = await importMedia(vidRes.path);
                const isMock = Boolean(vidRes.isMock || vidRes.protocol === "mock" || videoServiceIsMock);
                const actualRealization: NleVisualRealization = isMock ? "mock_video" : "ai_dynamic_video";
                shotSlots.push({
                  asset: imported,
                  firstFramePath: imgRes.path,
                  requestedMedia,
                  actualRealization,
                  motionPreset: "none",
                  isMock,
                });
                visualOutcomes.push({
                  shotId: shot.id,
                  shotIndex: i,
                  requestedMedia,
                  actualRealization,
                  status: isMock ? "mock" : "generated",
                  sourcePath: imported.sourcePath,
                  firstFramePath: imgRes.path,
                  isMock,
                });
                continue;
              } catch (err) {
                const msg = `生成视频入库失败：${err instanceof Error ? err.message : String(err)}`;
                warnings.push(`镜头「${shot.label}」${msg}`);
                shotSlots.push({
                  asset: null,
                  firstFramePath: imgRes.path,
                  requestedMedia,
                  actualRealization: "failed",
                  motionPreset: "none",
                  failureReason: msg,
                });
                visualOutcomes.push({
                  shotId: shot.id,
                  shotIndex: i,
                  requestedMedia,
                  actualRealization: "failed",
                  status: "failed",
                  sourcePath: null,
                  firstFramePath: imgRes.path,
                  failureReason: msg,
                });
                continue;
              }
            } else {
              const errMsg = vidRes.error || "I2V 视频生成失败";
              if (fallbackPolicy === "allow_2d_motion") {
                try {
                  const importedImg = await importMedia(imgRes.path);
                  const motionPreset: NleMotionPreset = i % 2 === 0 ? "zoom_in" : "zoom_out";
                  const fbReason = `I2V 失败，按已配置降级策略采用首帧 2D 运镜：${errMsg}`;
                  warnings.push(`镜头「${shot.label}」${fbReason}`);
                  shotSlots.push({
                    asset: importedImg,
                    firstFramePath: imgRes.path,
                    requestedMedia,
                    actualRealization: "image_2d_motion",
                    motionPreset,
                    fallbackReason: fbReason,
                  });
                  visualOutcomes.push({
                    shotId: shot.id,
                    shotIndex: i,
                    requestedMedia,
                    actualRealization: "image_2d_motion",
                    status: "fallback_motion",
                    sourcePath: importedImg.sourcePath,
                    firstFramePath: imgRes.path,
                    fallbackReason: fbReason,
                    userApprovedFallback: Boolean(input.userApprovedFallback),
                  });
                  continue;
                } catch (impErr) {
                  warnings.push(`镜头「${shot.label}」首帧入库失败：${impErr instanceof Error ? impErr.message : String(impErr)}`);
                }
              } else {
                warnings.push(`镜头「${shot.label}」动态视频生成失败（已保留首帧与缺镜位置，未冒充完成）：${errMsg}`);
                shotSlots.push({
                  asset: null,
                  firstFramePath: imgRes.path,
                  requestedMedia,
                  actualRealization: "failed",
                  motionPreset: "none",
                  failureReason: errMsg,
                });
                visualOutcomes.push({
                  shotId: shot.id,
                  shotIndex: i,
                  requestedMedia,
                  actualRealization: "failed",
                  status: "failed",
                  sourcePath: null,
                  firstFramePath: imgRes.path,
                  failureReason: errMsg,
                });
                continue;
              }
            }
          } else {
            // !videoEngineReady && fallbackPolicy === "allow_2d_motion"
            try {
              const importedImg = await importMedia(imgRes.path);
              const motionPreset: NleMotionPreset = i % 2 === 0 ? "zoom_in" : "zoom_out";
              const fbReason = "未配置视频生成模型，降级为 2D 关键帧运镜";
              shotSlots.push({
                asset: importedImg,
                firstFramePath: imgRes.path,
                requestedMedia,
                actualRealization: "image_2d_motion",
                motionPreset,
                fallbackReason: fbReason,
              });
              visualOutcomes.push({
                shotId: shot.id,
                shotIndex: i,
                requestedMedia,
                actualRealization: "image_2d_motion",
                status: "fallback_motion",
                sourcePath: importedImg.sourcePath,
                firstFramePath: imgRes.path,
                fallbackReason: fbReason,
                userApprovedFallback: Boolean(input.userApprovedFallback),
              });
              continue;
            } catch (impErr) {
              warnings.push(`镜头「${shot.label}」关键帧入库失败：${impErr instanceof Error ? impErr.message : String(impErr)}`);
            }
          }
        } else {
          // visualMode === "ai_images"
          try {
            const imported = await importMedia(imgRes.path);
            const motionPreset: NleMotionPreset = i % 2 === 0 ? "zoom_in" : "zoom_out";
            shotSlots.push({
              asset: imported,
              firstFramePath: imgRes.path,
              requestedMedia: "ai_image",
              actualRealization: "image_2d_motion",
              motionPreset,
            });
            visualOutcomes.push({
              shotId: shot.id,
              shotIndex: i,
              requestedMedia: "ai_image",
              actualRealization: "image_2d_motion",
              status: "generated",
              sourcePath: imported.sourcePath,
              firstFramePath: imgRes.path,
            });
            continue;
          } catch (err) {
            warnings.push(
              `镜头「${shot.label}」生成文件入库失败：${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      } else {
        const errMsg = imgRes.error || "AI 出图失败";
        const isUnconfigured = /未配置|unconfigured|not configured|不可用/i.test(errMsg);
        warnings.push(`镜头「${shot.label}」AI 出图${isUnconfigured ? "未就绪" : "失败"}：${errMsg}`);
        shotSlots.push({
          asset: null,
          requestedMedia,
          actualRealization: isUnconfigured ? "missing_pending" : "failed",
          motionPreset: "none",
          failureReason: errMsg,
        });
        visualOutcomes.push({
          shotId: shot.id,
          shotIndex: i,
          requestedMedia,
          actualRealization: isUnconfigured ? "missing_pending" : "failed",
          status: isUnconfigured ? "missing" : "failed",
          sourcePath: null,
          failureReason: errMsg,
        });
        continue;
      }
    }

    if (visualMode === "reuse_assets" && reusableVisuals.length > 0) {
      const reused = reusableVisuals[reuseCursor % reusableVisuals.length];
      const isLooped = reuseCursor >= reusableVisuals.length;
      reuseCursor += 1;
      const isImg = reused.mediaType === "image";
      const motionPreset: NleMotionPreset = isImg ? (i % 2 === 0 ? "zoom_in" : "zoom_out") : "none";
      const actualRealization: NleVisualRealization = isImg
        ? "image_2d_motion"
        : isLooped
          ? "reused_asset"
          : "real_video_clip";
      if (isLooped) {
        warnings.push(`镜头「${shot.label}」素材箱不足，重复复用了「${reused.name}」`);
      }
      shotSlots.push({
        asset: reused,
        requestedMedia: "reuse_asset",
        actualRealization,
        motionPreset,
        ...(isLooped ? { fallbackReason: "素材箱数量不足，重复复用已有片段" } : {}),
      });
      visualOutcomes.push({
        shotId: shot.id,
        shotIndex: i,
        requestedMedia: "reuse_asset",
        actualRealization,
        status: "reused",
        sourcePath: reused.sourcePath,
        ...(isLooped ? { fallbackReason: "素材箱数量不足，重复复用已有片段" } : {}),
      });
    } else {
      const reason =
        visualMode === "reuse_assets"
          ? "素材箱暂无可用视觉素材"
          : "视觉生成未完成，保留缺镜待补";
      shotSlots.push({
        asset: null,
        requestedMedia: visualMode === "ai_videos" ? "ai_dynamic_video" : visualMode === "ai_images" ? "ai_image" : "reuse_asset",
        actualRealization: "missing_pending",
        motionPreset: "none",
        failureReason: reason,
      });
      visualOutcomes.push({
        shotId: shot.id,
        shotIndex: i,
        requestedMedia: visualMode === "ai_videos" ? "ai_dynamic_video" : visualMode === "ai_images" ? "ai_image" : "reuse_asset",
        actualRealization: "missing_pending",
        status: "missing",
        sourcePath: null,
        note: reason,
      });
    }
  }

  // Step 4: 按 A1 配音时长锁死 V1（绝不把成功镜头循环填到失败镜位！缺失镜位显式记入 missingShots）
  onProgress?.({
    stage: "assembling",
    current: 1,
    total: 1,
    message: "正在组装声画对齐的 V1 / A1 / A2 / T1 多轨工程…",
  });

  const project = createEmptyNleProject(plan.title);
  project.ratio = targetRatio;
  project.subtitleMode = "burn";
  project.subtitlePreset = targetPreset;
  project.timelinePolicy = {
    creationMode: input.creationMode ?? (visualMode === "ai_videos" ? "ai_narrative" : "narration_explainer"),
    masterClock: input.masterClock ?? "voiceover",
    allowFastCutFlash: false,
    allowAutoSlowdown: false,
    allowRepeatFiller: false,
  };
  project.continuityVault = {
    characterRefs: (input.characterRefPaths ?? []).map((p, idx) => ({
      id: `char-${idx + 1}`,
      name: `角色参考 ${idx + 1}`,
      imagePath: p,
      locked: true,
    })),
    sceneRefs: (input.sceneRefPaths ?? []).map((p, idx) => ({
      id: `scene-${idx + 1}`,
      name: `场景参考 ${idx + 1}`,
      imagePath: p,
      locked: true,
    })),
    propRefs: (input.propRefPaths ?? []).map((p, idx) => ({
      id: `prop-${idx + 1}`,
      name: `道具参考 ${idx + 1}`,
      imagePath: p,
      locked: true,
    })),
    lastApprovedStillFramePath,
  };

  const assetDedupe = new Map<string, NleMediaAsset>();
  for (const a of input.existingAssets ?? []) {
    assetDedupe.set(a.sourcePath, a);
  }
  for (const sa of shotAudios) {
    assetDedupe.set(sa.asset.sourcePath, sa.asset);
  }
  for (const slot of shotSlots) {
    if (slot.asset) assetDedupe.set(slot.asset.sourcePath, slot.asset);
  }
  if (input.bgmAsset) {
    assetDedupe.set(input.bgmAsset.sourcePath, input.bgmAsset);
  }
  project.assets = Array.from(assetDedupe.values());

  // 组装 A1 与 T1
  const voiceoverTrack: NleAudioClip[] = [];
  const subtitleTrack: NleSubtitleCue[] = [];
  for (const sa of shotAudios) {
    const dur = ROUND3(Math.max(0.5, sa.tts.durationSec));
    voiceoverTrack.push({
      id: sa.voClipId,
      assetId: sa.asset.id,
      sourcePath: sa.asset.sourcePath,
      label: sa.shot.label,
      role: "voiceover",
      timelineStart: sa.timelineStart,
      sourceStart: 0,
      sourceEnd: dur,
      sourceDuration: dur,
      volume: 1,
      fadeIn: 0.04,
      fadeOut: 0.05,
      duckOnSpeech: false,
      locked: true,
      ...(sa.asset.waveformPeaks ? { waveformPeaks: sa.asset.waveformPeaks } : {}),
    });
    const cues =
      sa.tts.cues.length > 0
        ? sa.tts.cues
        : [{ start: 0, end: dur, text: sa.shot.narrationText }];
    subtitleTrack.push(
      ...shiftCuesToOffset(cues, sa.timelineStart, undefined, {
        voiceoverClipId: sa.voClipId,
        estimatedTiming: sa.tts.estimatedTiming,
      }),
    );
  }
  project.voiceoverTrack = voiceoverTrack;
  project.subtitleTrack = subtitleTrack;

  const videoTrack: NleVideoClip[] = [];
  const missingShots: NleMissingShotSlot[] = [];

  for (let i = 0; i < totalShots; i++) {
    const slot = shotSlots[i]!;
    const sa = shotAudios[i]!;
    const curDur = Math.max(0.5, sa.tts.durationSec);
    if (!slot.asset) {
      missingShots.push({
        shotId: sa.shot.id,
        shotIndex: i,
        label: sa.shot.label,
        timelineStart: sa.timelineStart,
        targetDurationSec: ROUND3(curDur),
        requestedMedia: slot.requestedMedia === "reuse_asset" ? "real_video" : slot.requestedMedia,
        status: slot.actualRealization === "failed" ? "failed" : "missing_pending",
        reason: slot.failureReason || "缺少可用画面素材",
        narrationText: sa.shot.narrationText,
        prompt: `${plan.visualStylePrompt}. ${sa.shot.imagePrompt}`,
        directorSpec: sa.shot.directorSpec,
      });
      continue;
    }

    const hasNextAsset = i < totalShots - 1 && Boolean(shotSlots[i + 1]?.asset);
    const nextDur = hasNextAsset ? Math.max(0.5, shotAudios[i + 1]!.tts.durationSec) : 0;
    const comp = hasNextAsset
      ? computeOverlapCompensatedSpan(curDur, nextDur, plan.shots[i].transitionAfter, 0.4)
      : { clipSpanSec: ROUND3(curDur), transitionAfter: "none" as const, transitionDuration: 0.4 };

    videoTrack.push(
      createV1ClipFromAsset(
        slot.asset,
        comp.clipSpanSec,
        plan.shots[i].label,
        comp.transitionAfter,
        comp.transitionDuration,
        "cover",
        {
          sceneIndex: i,
          motionPreset: slot.motionPreset,
          realization: slot.actualRealization,
          directorSpec: sa.shot.directorSpec,
          production: {
            shotId: sa.shot.id,
            shotIndex: i,
            requestedMedia: slot.requestedMedia,
            actualRealization: slot.actualRealization,
            firstFramePath: slot.firstFramePath ?? undefined,
            fallbackReason: slot.fallbackReason,
            failureReason: slot.failureReason,
            userApprovedFallback: slot.fallbackReason ? Boolean(input.userApprovedFallback) : undefined,
            isMock: slot.isMock,
          },
        },
      ),
    );
  }

  if (videoTrack.length === 0) {
    warnings.push("配音与字幕已就绪，请从「素材箱」导入画面或补齐缺失镜头后再合成 V1 轨道。");
  } else if (missingShots.length > 0) {
    warnings.push(
      `共有 ${missingShots.length} 个镜头缺少画面（第 ${missingShots.map((m) => m.shotIndex + 1).join("、")} 镜），已保留缺位记录供单独补齐，未使用其他镜头重复填充。`,
    );
  }

  project.videoTrack = videoTrack;
  project.missingShots = missingShots;

  if (input.bgmAsset && input.bgmAsset.durationSec > 0.3) {
    const totalTimelineSec = Math.max(cursor, 1);
    const bgmUseEnd = ROUND3(Math.min(input.bgmAsset.durationSec, totalTimelineSec));
    project.bgmTrack = [
      {
        id: makeNleId("bgm"),
        assetId: input.bgmAsset.id,
        sourcePath: input.bgmAsset.sourcePath,
        label: input.bgmAsset.name.replace(/\.[^.]+$/, ""),
        role: "music",
        timelineStart: 0,
        sourceStart: 0,
        sourceEnd: bgmUseEnd,
        sourceDuration: input.bgmAsset.durationSec,
        volume: 0.32,
        fadeIn: 0.8,
        fadeOut: Math.min(1.5, bgmUseEnd * 0.25),
        duckOnSpeech: true,
        ...(input.bgmAsset.waveformPeaks ? { waveformPeaks: input.bgmAsset.waveformPeaks } : {}),
      },
    ];
  }

  onProgress?.({
    stage: "done",
    current: totalShots,
    total: totalShots,
    message:
      missingShots.length > 0
        ? `工程已就绪：${project.videoTrack.length} 镜已对齐 · ${missingShots.length} 镜待补 · ${project.voiceoverTrack.length} 段配音`
        : `全自动工程就绪：${project.videoTrack.length} 镜画面 · ${project.voiceoverTrack.length} 段配音 · ${project.subtitleTrack.length} 条字幕`,
  });

  return {
    project,
    plan,
    visualOutcomes,
    warnings,
  };
}

/**
 * 局部单镜补齐/重做：三镜缺中镜时只生成并插入缺失的那一镜，绝不重新生成已锁/已成功的其他镜头。
 */
export async function repairMissingShotInProject(
  project: NleProjectState,
  missingShotId: string,
  deps?: Pick<AutoProduceDeps, "generateImage" | "generateVideoClip" | "importMedia">,
  signal?: AbortSignal,
): Promise<{ nextProject: NleProjectState; repairedClip: NleVideoClip }> {
  const missList = project.missingShots ?? [];
  const miss = missList.find((m) => m.shotId === missingShotId);
  if (!miss) {
    throw new Error(`未找到待补镜头 ${missingShotId}`);
  }
  const genImage = deps?.generateImage ?? generateShotImageViaJobs;
  const importMedia = deps?.importMedia ?? importNleMediaFile;
  const genVideo =
    deps?.generateVideoClip ??
    (async (req, sig) => {
      if (!inTauri) return { ok: false, error: "AI 视频生成需要在桌面端运行" };
      if (sig?.aborted) return { ok: false, error: "已取消" };
      try {
        const res = await generateNleI2vClip({
          prompt: req.prompt,
          firstFramePath: req.firstFramePath,
          ratio: req.ratio,
          durationSec: req.durationSec,
        });
        return { ok: true, path: res.videoPath, isMock: res.protocol === "mock" };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });

  const refs: string[] = [];
  if (project.continuityVault?.lastApprovedStillFramePath) {
    refs.push(project.continuityVault.lastApprovedStillFramePath);
  }
  for (const cr of project.continuityVault?.characterRefs ?? []) {
    refs.push(cr.imagePath);
  }

  const prompt = miss.prompt || miss.label;
  const imgRes = await genImage(prompt, project.ratio, signal, refs.slice(0, 3));
  if (!imgRes.ok || !imgRes.path) {
    throw new Error(imgRes.error || `补齐第 ${miss.shotIndex + 1} 镜首帧失败`);
  }

  let finalPath = imgRes.path;
  let realization: NleVisualRealization = "image_2d_motion";
  let motionPreset: NleMotionPreset = miss.shotIndex % 2 === 0 ? "zoom_in" : "zoom_out";
  let isMock = false;

  if (miss.requestedMedia === "ai_dynamic_video") {
    const vidRes = await genVideo(
      {
        prompt,
        firstFramePath: imgRes.path,
        ratio: project.ratio,
        durationSec: Math.min(10, Math.max(4, Math.round(miss.targetDurationSec))),
        motionDescription: miss.directorSpec?.actionProcess || miss.narrationText,
        cameraMotion: miss.directorSpec?.cameraMotion,
        forbiddenChanges: miss.directorSpec?.forbiddenChanges,
      },
      signal,
    );
    if (!vidRes.ok || !vidRes.path) {
      throw new Error(vidRes.error || `补齐第 ${miss.shotIndex + 1} 镜动态视频失败`);
    }
    finalPath = vidRes.path;
    isMock = Boolean(vidRes.isMock);
    realization = isMock ? "mock_video" : "ai_dynamic_video";
    motionPreset = "none";
  }

  const asset = await importMedia(finalPath);
  const repairedClip = createV1ClipFromAsset(
    asset,
    miss.targetDurationSec,
    miss.label,
    "none",
    0,
    "cover",
    {
      sceneIndex: miss.shotIndex,
      motionPreset,
      realization,
      directorSpec: miss.directorSpec,
      production: {
        shotId: miss.shotId,
        shotIndex: miss.shotIndex,
        requestedMedia: miss.requestedMedia === "ai_dynamic_video" ? "ai_dynamic_video" : "ai_image",
        actualRealization: realization,
        firstFramePath: imgRes.path,
        isMock,
      },
    },
  );

  // 按 sceneIndex 插入回原镜位顺序，保持已存在的其余镜头完全不变
  const nextVideoTrack = [...project.videoTrack];
  const insertAt = nextVideoTrack.findIndex((c) => (c.sceneIndex ?? 9999) > miss.shotIndex);
  if (insertAt < 0) {
    nextVideoTrack.push(repairedClip);
  } else {
    nextVideoTrack.splice(insertAt, 0, repairedClip);
  }

  const nextAssets = project.assets.some((a) => a.sourcePath === asset.sourcePath)
    ? project.assets
    : [...project.assets, asset];

  return {
    repairedClip,
    nextProject: {
      ...project,
      assets: nextAssets,
      videoTrack: nextVideoTrack,
      missingShots: missList.filter((m) => m.shotId !== missingShotId),
      continuityVault: {
        characterRefs: project.continuityVault?.characterRefs ?? [],
        sceneRefs: project.continuityVault?.sceneRefs ?? [],
        propRefs: project.continuityVault?.propRefs ?? [],
        lastApprovedStillFramePath: imgRes.path,
      },
    },
  };
}

function summarizeEditorialPageForSpeech(page: EditorialCardPage, index: number): string {
  const parts: string[] = [];
  const title = (page.title ?? "").replace(/\s+/g, " ").trim();
  const subtitle = (page.subtitle ?? "").replace(/\s+/g, " ").trim();
  const body = (page.body ?? "").replace(/\s+/g, " ").trim();
  if (title) parts.push(title);
  if (subtitle && subtitle !== title) parts.push(subtitle);
  if (body) parts.push(body);
  if (Array.isArray(page.items) && page.items.length > 0 && parts.join("").length < 48) {
    const topItems = page.items
      .slice(0, 2)
      .map((it) => `${it.title}${it.detail ? `：${it.detail}` : ""}`)
      .join("；");
    if (topItems) parts.push(topItems);
  }
  if (Array.isArray(page.comparisons) && page.comparisons.length > 0 && parts.join("").length < 48) {
    const firstCmp = page.comparisons[0];
    parts.push(`${firstCmp.left}，对比${firstCmp.right}`);
  }
  if (page.goldenRule && parts.join("").length < 60) {
    parts.push(page.goldenRule.trim());
  }
  const merged = parts.join("。").replace(/。+/g, "。").trim();
  if (merged.length > 0) return merged.slice(0, 120);
  return `第 ${index + 1} 页要点展示。`;
}

/**
 * 将图文工坊的 EditorialDeck + 已导出高清 PNG 序列一键转化为四轨可剪辑 NLE 工程。
 * - 默认使用 9:16 + contain 适配，确保 3:4 杂志卡边缘文字不被裁切；
 * - 若开启配音（默认 true），每张卡片的停留时长严格锁定为其口播语音时长（配音失败优雅降级为预估阅读时长）。
 */
export async function buildNleProjectFromEditorialDeck(
  deck: EditorialDeck,
  imagePaths: string[],
  opts?: {
    voice?: string;
    ratio?: NleRatio;
    subtitlePreset?: NleSubtitlePreset;
    withVoiceover?: boolean;
  },
  onProgress?: (p: AutoProduceProgress) => void,
  deps?: Pick<AutoProduceDeps, "narrateTts" | "importMedia">,
): Promise<{ project: NleProjectState; warnings: string[] }> {
  const narrate = deps?.narrateTts ?? narrateNleTts;
  const importMedia = deps?.importMedia ?? importNleMediaFile;
  const withVoiceover = opts?.withVoiceover !== false;
  const warnings: string[] = [];

  const total = Math.min(deck.pages.length, imagePaths.length);
  if (total === 0) {
    throw new Error("当前图文作品没有可用的导出图片，请先渲染卡片图片");
  }

  const project = createEmptyNleProject(deck.postTitle?.trim() || deck.angleTitle || deck.topic || "图文转视频");
  project.ratio = opts?.ratio ?? "9:16";
  project.subtitleMode = "burn";
  project.subtitlePreset = opts?.subtitlePreset ?? "editorial";
  project.timelinePolicy = {
    creationMode: "editorial_narration",
    masterClock: withVoiceover ? "voiceover" : "reading",
    allowFastCutFlash: false,
    allowAutoSlowdown: false,
    allowRepeatFiller: false,
  };

  const cardAssets: NleMediaAsset[] = [];
  const audioItems: Array<{
    durationSec: number;
    cues: NleNarrateCueItem[];
    voAsset: NleMediaAsset | null;
    estimatedTiming: boolean;
    label: string;
    speechText: string;
  }> = [];

  let cursor = 0;
  for (let i = 0; i < total; i++) {
    const page = deck.pages[i];
    const imgPath = imagePaths[i];
    const label = (page.title || `第 ${i + 1} 页`).replace(/\s+/g, " ").slice(0, 16);
    const speechText = summarizeEditorialPageForSpeech(page, i);

    onProgress?.({
      stage: "narrating",
      current: i + 1,
      total,
      message: withVoiceover
        ? `正在合成第 ${i + 1}/${total} 页卡片旁白…`
        : `正在载入第 ${i + 1}/${total} 页卡片…`,
    });

    const cardAsset = await importMedia(imgPath);
    cardAssets.push(cardAsset);

    let dur = ROUND3(Math.min(7.5, Math.max(3.2, speechText.length * 0.22)));
    let cues: NleNarrateCueItem[] = [{ start: 0, end: dur, text: speechText }];
    let voAsset: NleMediaAsset | null = null;
    let estimatedTiming = true;

    if (withVoiceover) {
      try {
        const tts = await narrate(speechText, opts?.voice);
        dur = ROUND3(Math.max(0.8, tts.durationSec));
        cues = tts.cues.length > 0 ? tts.cues : [{ start: 0, end: dur, text: speechText }];
        estimatedTiming = Boolean(tts.estimatedTiming);
        try {
          voAsset = await importMedia(tts.audioPath);
        } catch {
          voAsset = {
            id: makeNleId("asset"),
            name: `${label}-旁白`,
            sourcePath: tts.audioPath,
            mediaType: "audio",
            durationSec: dur,
            hasAudio: true,
            thumbs: [],
            addedAt: Date.now(),
          };
        }
      } catch (err) {
        warnings.push(
          `第 ${i + 1} 页自动配音不可用，已改为静态阅读节奏：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    audioItems.push({ durationSec: dur, cues, voAsset, estimatedTiming, label, speechText });
  }

  onProgress?.({
    stage: "assembling",
    current: total,
    total,
    message: "正在封装多轨视频工程…",
  });

  const assetsMap = new Map<string, NleMediaAsset>();
  const videoTrack: NleVideoClip[] = [];
  const voiceoverTrack: NleAudioClip[] = [];
  const subtitleTrack: NleSubtitleCue[] = [];

  for (let i = 0; i < total; i++) {
    const asset = cardAssets[i];
    const item = audioItems[i];
    assetsMap.set(asset.sourcePath, asset);

    const nextDur = i < total - 1 ? audioItems[i + 1].durationSec : 0;
    const comp =
      i < total - 1
        ? computeOverlapCompensatedSpan(item.durationSec, nextDur, "slide", 0.35)
        : { clipSpanSec: item.durationSec, transitionAfter: "none" as const, transitionDuration: 0.35 };

    videoTrack.push(
      createV1ClipFromAsset(
        asset,
        comp.clipSpanSec,
        item.label,
        comp.transitionAfter,
        comp.transitionDuration,
        "blur_fill",
        {
          sceneIndex: i,
          motionPreset: "none",
          realization: "still_image",
          production: {
            shotId: `editorial-${i + 1}`,
            shotIndex: i,
            requestedMedia: "editorial_card",
            actualRealization: "still_image",
          },
        },
      ),
    );

    let voClipId: string | undefined;
    if (item.voAsset) {
      assetsMap.set(item.voAsset.sourcePath, item.voAsset);
      voClipId = makeNleId("vo");
      voiceoverTrack.push({
        id: voClipId,
        assetId: item.voAsset.id,
        sourcePath: item.voAsset.sourcePath,
        label: item.label,
        role: "voiceover",
        timelineStart: ROUND3(cursor),
        sourceStart: 0,
        sourceEnd: item.durationSec,
        sourceDuration: item.durationSec,
        volume: 1,
        fadeIn: 0.04,
        fadeOut: 0.05,
        duckOnSpeech: false,
        locked: true,
        ...(item.voAsset.waveformPeaks ? { waveformPeaks: item.voAsset.waveformPeaks } : {}),
      });
    }

    subtitleTrack.push(
      ...shiftCuesToOffset(item.cues, cursor, undefined, {
        voiceoverClipId: voClipId,
        estimatedTiming: item.estimatedTiming,
      }),
    );
    cursor = ROUND3(cursor + item.durationSec);
  }

  project.assets = Array.from(assetsMap.values());
  project.videoTrack = videoTrack;
  project.voiceoverTrack = voiceoverTrack;
  project.subtitleTrack = subtitleTrack;

  onProgress?.({
    stage: "done",
    current: total,
    total,
    message: "图文卡片已转为多轨可编辑视频工程",
  });

  return { project, warnings };
}

function getShotSpeechText(shot: StoryShotView): string {
  const voicePrompt = shot.compiledPrompts?.audioPrompt?.voiceoverOrDialogue?.trim() ?? "";
  if (voicePrompt) return voicePrompt;
  const dialogueList = shot.filmDsl?.audio?.dialogue;
  if (Array.isArray(dialogueList)) {
    const merged = dialogueList
      .map((d) => (d?.text ?? "").trim())
      .filter((t) => t.length > 0 && !/^(无|none)$/i.test(t))
      .join(" ");
    if (merged) return merged;
  }
  return "";
}

/**
 * 将剧集分镜工作室 StoryDetailResponse（视频/关键帧 + 已配音频或待合成对白）一键导入多轨剪辑台。
 */
export async function buildNleProjectFromStoryDetail(
  detail: StoryDetailResponse,
  opts?: {
    ratio?: NleRatio;
    subtitlePreset?: NleSubtitlePreset;
    synthMissingVoiceover?: boolean;
    voice?: string;
  },
  onProgress?: (p: AutoProduceProgress) => void,
  deps?: Pick<AutoProduceDeps, "narrateTts" | "importMedia">,
): Promise<{ project: NleProjectState; warnings: string[] }> {
  const narrate = deps?.narrateTts ?? narrateNleTts;
  const importMedia = deps?.importMedia ?? importNleMediaFile;
  const synthMissing = opts?.synthMissingVoiceover !== false;
  const warnings: string[] = [];

  const ratioRaw = detail.story.adaptationPolicy?.aspectRatio ?? "";
  const inferredRatio: NleRatio =
    opts?.ratio ??
    (/9\s*[:：]\s*16|竖/.test(ratioRaw) ? "9:16" : /1\s*[:：]\s*1/.test(ratioRaw) ? "1:1" : "16:9");

  const project = createEmptyNleProject(`${detail.story.title || "剧集分镜"} · 多轨精剪`);
  project.ratio = inferredRatio;
  project.subtitleMode = "burn";
  project.subtitlePreset = opts?.subtitlePreset ?? "cinema";
  project.timelinePolicy = {
    creationMode: "ai_narrative",
    masterClock: "voiceover",
    allowFastCutFlash: false,
    allowAutoSlowdown: false,
    allowRepeatFiller: false,
  };

  const shots = detail.shots ?? [];
  if (shots.length === 0) {
    throw new Error("当前剧集暂无分镜数据，请先在剧集工作室生成分镜");
  }

  const total = shots.length;
  const prepared: Array<{
    shot: StoryShotView;
    visualAsset: NleMediaAsset | null;
    voAsset: NleMediaAsset | null;
    durationSec: number;
    cues: NleNarrateCueItem[];
    estimatedTiming: boolean;
    speechText: string;
  }> = [];

  for (let i = 0; i < total; i++) {
    const shot = shots[i];
    onProgress?.({
      stage: "assembling",
      current: i + 1,
      total,
      message: `正在导入第 ${i + 1}/${total} 镜：${shot.shotPurpose || shot.shotId}`,
    });

    const visualPath = shot.previewVideoPath || shot.previewKeyframePath || null;
    let visualAsset: NleMediaAsset | null = null;
    if (visualPath) {
      try {
        visualAsset = await importMedia(visualPath);
      } catch (err) {
        warnings.push(
          `分镜 ${i + 1} 画面导入失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      warnings.push(`分镜 ${i + 1}（${shot.shotPurpose || shot.shotId}）尚未生成视频或关键帧`);
    }

    const speechText = getShotSpeechText(shot);
    let voAsset: NleMediaAsset | null = null;
    let durationSec = ROUND3(Math.max(1.2, shot.durationSec || 3.5));
    let cues: NleNarrateCueItem[] = speechText
      ? [{ start: 0, end: durationSec, text: speechText }]
      : [];
    let estimatedTiming = true;

    if (shot.previewAudioPath) {
      try {
        voAsset = await importMedia(shot.previewAudioPath);
        if (voAsset.durationSec > 0.3) {
          durationSec = ROUND3(voAsset.durationSec);
          cues = speechText ? [{ start: 0, end: durationSec, text: speechText }] : [];
          estimatedTiming = false;
        }
      } catch (err) {
        warnings.push(
          `分镜 ${i + 1} 对白音频导入失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else if (synthMissing && speechText) {
      try {
        const tts = await narrate(speechText, opts?.voice);
        durationSec = ROUND3(Math.max(0.8, tts.durationSec));
        cues = tts.cues.length > 0 ? tts.cues : [{ start: 0, end: durationSec, text: speechText }];
        estimatedTiming = Boolean(tts.estimatedTiming);
        try {
          voAsset = await importMedia(tts.audioPath);
        } catch {
          voAsset = {
            id: makeNleId("asset"),
            name: `${shot.shotPurpose || `分镜${i + 1}`}-对白`,
            sourcePath: tts.audioPath,
            mediaType: "audio",
            durationSec,
            hasAudio: true,
            thumbs: [],
            addedAt: Date.now(),
          };
        }
      } catch (err) {
        warnings.push(
          `分镜 ${i + 1} 自动配音失败，保持原分镜时长：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (visualAsset && visualAsset.mediaType === "video" && visualAsset.durationSec > 0.5) {
      // 视频分镜优先保留画面原长与音频较长者
      durationSec = ROUND3(Math.max(durationSec, visualAsset.durationSec));
    }

    prepared.push({
      shot,
      visualAsset,
      voAsset,
      durationSec,
      cues,
      estimatedTiming,
      speechText,
    });
  }

  const assetsMap = new Map<string, NleMediaAsset>();
  const videoTrack: NleVideoClip[] = [];
  const voiceoverTrack: NleAudioClip[] = [];
  const subtitleTrack: NleSubtitleCue[] = [];
  const missingShots: NleMissingShotSlot[] = [];
  let lastKeyframePath: string | null = null;
  let cursor = 0;

  for (let i = 0; i < total; i++) {
    const item = prepared[i];
    const nextItem = i < total - 1 ? prepared[i + 1] : null;
    const hasNextVisual = Boolean(nextItem?.visualAsset);
    const nextDur = hasNextVisual ? nextItem!.durationSec : 0;
    const rawTrans = item.shot.filmDsl?.transitionOut?.type;
    const trans =
      hasNextVisual
        ? normalizeTransition(rawTrans, "dissolve")
        : ("none" as const);
    const comp =
      hasNextVisual
        ? computeOverlapCompensatedSpan(item.durationSec, nextDur, trans, 0.35)
        : { clipSpanSec: item.durationSec, transitionAfter: "none" as const, transitionDuration: 0.35 };

    if (item.visualAsset) {
      assetsMap.set(item.visualAsset.sourcePath, item.visualAsset);
      if (item.shot.previewKeyframePath) {
        lastKeyframePath = item.shot.previewKeyframePath;
      } else if (item.visualAsset.mediaType === "image") {
        lastKeyframePath = item.visualAsset.sourcePath;
      }
      const isVideo = item.visualAsset.mediaType === "video";
      const realization: NleVisualRealization = isVideo ? "real_video_clip" : "image_2d_motion";
      videoTrack.push(
        createV1ClipFromAsset(
          item.visualAsset,
          comp.clipSpanSec,
          item.shot.shotPurpose || `分镜 ${i + 1}`,
          comp.transitionAfter,
          comp.transitionDuration,
          "cover",
          {
            sceneIndex: i,
            motionPreset: isVideo ? "none" : i % 2 === 0 ? "zoom_in" : "zoom_out",
            realization,
            production: {
              shotId: item.shot.shotId || `story-shot-${i + 1}`,
              shotIndex: i,
              requestedMedia: isVideo ? "ai_dynamic_video" : "ai_image",
              actualRealization: realization,
            },
          },
        ),
      );
    } else {
      missingShots.push({
        shotId: item.shot.shotId || `shot-${i + 1}`,
        shotIndex: i,
        label: item.shot.shotPurpose || `分镜 ${i + 1}`,
        timelineStart: ROUND3(cursor),
        targetDurationSec: item.durationSec,
        requestedMedia: "ai_dynamic_video",
        status: "missing_pending",
        reason: "剧集分镜尚未生成视频或关键帧",
        narrationText: item.speechText,
        prompt: item.shot.compiledPrompts?.visualPrompt?.positive || item.shot.shotPurpose || "",
      });
    }

    let voClipId: string | undefined;
    if (item.voAsset) {
      assetsMap.set(item.voAsset.sourcePath, item.voAsset);
      voClipId = makeNleId("vo");
      const voDur = ROUND3(Math.max(0.5, item.voAsset.durationSec || item.durationSec));
      voiceoverTrack.push({
        id: voClipId,
        assetId: item.voAsset.id,
        sourcePath: item.voAsset.sourcePath,
        label: item.shot.shotPurpose || `对白 ${i + 1}`,
        role: "dialogue",
        timelineStart: ROUND3(cursor),
        sourceStart: 0,
        sourceEnd: voDur,
        sourceDuration: voDur,
        volume: 1,
        fadeIn: 0.04,
        fadeOut: 0.05,
        duckOnSpeech: false,
        locked: true,
        ...(item.voAsset.waveformPeaks ? { waveformPeaks: item.voAsset.waveformPeaks } : {}),
      });
    }

    if (item.cues.length > 0) {
      subtitleTrack.push(
        ...shiftCuesToOffset(item.cues, cursor, undefined, {
          voiceoverClipId: voClipId,
          estimatedTiming: item.estimatedTiming,
        }),
      );
    }

    cursor = ROUND3(cursor + item.durationSec);
  }

  project.assets = Array.from(assetsMap.values());
  project.videoTrack = videoTrack;
  project.voiceoverTrack = voiceoverTrack;
  project.subtitleTrack = subtitleTrack;
  if (missingShots.length > 0) {
    project.missingShots = missingShots;
  }
  project.continuityVault = {
    characterRefs: [],
    sceneRefs: [],
    propRefs: [],
    lastApprovedStillFramePath: lastKeyframePath,
  };

  onProgress?.({
    stage: "done",
    current: total,
    total,
    message: `剧集导入完成：${videoTrack.length} 镜画面 · ${voiceoverTrack.length} 段对白`,
  });

  return { project, warnings };
}

/**
 * 音画节拍一键对齐：按 A1（或无 A1 时按 T1 字幕段）边界重排 V1 各段镜头时长，
 * 图片可自由伸缩，视频尽量放慢/裁切贴合，并补偿 xfade 重叠，让画随声动。
 */
export function alignVideoTrackToVoiceoverPacing(state: NleProjectState): NleProjectState {
  if (state.videoTrack.length === 0) return state;

  const sortedVo = [...state.voiceoverTrack].sort((a, b) => a.timelineStart - b.timelineStart);
  let targetSpans: number[] = [];

  if (sortedVo.length > 0) {
    // 若只有一段总配音但有多段镜头，则按视频段均分总配音时长；否则一对一匹配 A1 片段时长
    if (sortedVo.length === 1 && state.videoTrack.length > 1) {
      const totalVoDur = Math.max(0.8, sortedVo[0].sourceEnd - sortedVo[0].sourceStart);
      const perShot = ROUND3(totalVoDur / state.videoTrack.length);
      targetSpans = state.videoTrack.map(() => perShot);
    } else {
      targetSpans = state.videoTrack.map((clip, idx) => {
        const vo = sortedVo[idx];
        if (vo) {
          return ROUND3(Math.max(0.5, vo.sourceEnd - vo.sourceStart));
        }
        return ROUND3(Math.max(0.5, (clip.sourceEnd - clip.sourceStart) / (clip.speed || 1)));
      });
    }
  } else if (state.subtitleTrack.length > 0) {
    const sortedSub = [...state.subtitleTrack].sort((a, b) => a.start - b.start);
    if (sortedSub.length >= state.videoTrack.length) {
      targetSpans = state.videoTrack.map((_, idx) => {
        const cur = sortedSub[idx];
        const next = sortedSub[idx + 1];
        const span = next ? Math.max(0.6, next.start - cur.start) : Math.max(0.6, cur.end - cur.start);
        return ROUND3(span);
      });
    } else {
      const totalSubDur = Math.max(1, sortedSub[sortedSub.length - 1].end);
      const perShot = ROUND3(totalSubDur / state.videoTrack.length);
      targetSpans = state.videoTrack.map(() => perShot);
    }
  } else {
    return state;
  }

  const nextVideoTrack = state.videoTrack.map((clip, idx) => {
    const curTarget = targetSpans[idx];
    const nextTarget = idx < targetSpans.length - 1 ? targetSpans[idx + 1] : 0;
    const comp =
      idx < state.videoTrack.length - 1
        ? computeOverlapCompensatedSpan(curTarget, nextTarget, clip.transitionAfter, clip.transitionDuration)
        : { clipSpanSec: curTarget, transitionAfter: "none" as const, transitionDuration: clip.transitionDuration };

    if (clip.mediaType === "image") {
      return {
        ...clip,
        sourceStart: 0,
        sourceEnd: comp.clipSpanSec,
        sourceDuration: Math.max(clip.sourceDuration, comp.clipSpanSec),
        transitionAfter: comp.transitionAfter,
        transitionDuration: comp.transitionDuration,
      };
    }

    const avail = Math.max(0.4, clip.sourceDuration - clip.sourceStart);
    if (avail >= comp.clipSpanSec) {
      return {
        ...clip,
        speed: 1,
        sourceEnd: ROUND3(clip.sourceStart + comp.clipSpanSec),
        transitionAfter: comp.transitionAfter,
        transitionDuration: comp.transitionDuration,
      };
    }
    const clampedSpeed = ROUND3(Math.max(0.5, avail / comp.clipSpanSec));
    return {
      ...clip,
      speed: clampedSpeed,
      sourceEnd: ROUND3(clip.sourceStart + avail),
      transitionAfter: comp.transitionAfter,
      transitionDuration: comp.transitionDuration,
    };
  });

  // 校验新时间轴确保不产生非法负时长
  computeV1TimelineLayout(nextVideoTrack);

  return {
    ...state,
    videoTrack: nextVideoTrack,
    lastRender: null,
  };
}
