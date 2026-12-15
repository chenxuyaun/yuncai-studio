import type {
  AutoCutMediaProbe,
  AutoCutSilenceInterval,
} from "../../core/video/autocut-engine";

export type NleRatio = "source" | "16:9" | "9:16" | "1:1";
export type NleFitMode = "cover" | "contain" | "blur_fill";
export type NleSubtitleMode = "none" | "sidecar" | "burn";
export type NleSubtitlePreset = "douyin" | "xhs" | "cinema" | "classic" | "editorial";
export type NleMotionPreset = "none" | "zoom_in" | "zoom_out" | "pan_left" | "pan_right";
export type NleColorPreset = "none" | "warm_film" | "cool_tech" | "vivid" | "bw";
export type NleTextOverlayStyle = "headline" | "badge" | "quote_bar" | "lower_third";

/** 显式创作模式：禁止因素材箱多一段视频就隐式改变模式 */
export type NleCreationMode =
  | "narration_explainer"
  | "music_mashup"
  | "ai_narrative"
  | "editorial_narration";

/** 显式主时钟：明确由谁决定工程目标时长与必保区间 */
export type NleMasterClock = "voiceover" | "music" | "storyboard" | "reading";

/** 每镜实际视觉实现形态（严格区分真实动态视频、2D运镜、静图、复用、模拟、缺镜与失败） */
export type NleVisualRealization =
  | "ai_dynamic_video"
  | "real_video_clip"
  | "still_image"
  | "image_2d_motion"
  | "reused_asset"
  | "mock_video"
  | "missing_pending"
  | "failed"
  | "cancelled";

/** 工程交付生命周期状态（跨向导、导演、资产、对话、总览、导出统一） */
export type NleDeliveryStage =
  | "script_draft"
  | "needs_assets"
  | "previewable"
  | "rendered_unchecked"
  | "pending_approval"
  | "approved";

export type NleAudioRole =
  | "original"
  | "dialogue"
  | "voiceover"
  | "music"
  | "ambience"
  | "sfx";

export interface NleTimeRange {
  startSec: number;
  endSec: number;
  label?: string;
  reason?:
    | "voiceover"
    | "music_outro"
    | "intentional_pause"
    | "intentional_still"
    | "locked_segment"
    | "title_card";
}

export interface NleTimelinePolicy {
  creationMode: NleCreationMode;
  masterClock: NleMasterClock;
  /** 音乐/剧情模式显式目标片长（秒） */
  explicitTargetDurationSec?: number | null;
  introPadSec?: number;
  outroPadSec?: number;
  /** 仅用户显式启用时才主动加闪白/快切 */
  allowFastCutFlash?: boolean;
  /** 拒绝无提示拉慢或重复素材掩盖缺口 */
  allowAutoSlowdown?: boolean;
  allowRepeatFiller?: boolean;
  lockedRanges?: NleTimeRange[];
  /** 刻意留白、静态图卡、音乐尾奏等豁免冻帧/黑场误报区间 */
  exemptStaticRanges?: NleTimeRange[];
  /** 音乐混剪模式用户选定的配乐区间 */
  musicSelectionRange?: { startSec: number; endSec: number } | null;
  /** 剪辑语法：film_v2（电影叙事：80%硬切+视线顺接+五段呼吸留白） | flash_showoff（炫技分屏与斜切） */
  editingGrammar?: "film_v2" | "flash_showoff";
  /** 高潮前的突发静音抽空区（BGM 自动压低 -28dB 制造紧张呼吸留白） */
  silenceDropRanges?: NleTimeRange[];
}

export interface NleMotionFrameBox {
  startX: number;
  startY: number;
  startScale: number;
  endX: number;
  endY: number;
  endScale: number;
}

export interface NleShotDirectorSpec {
  narrativePurpose?: string;
  subject?: string;
  actionStart?: string;
  actionProcess?: string;
  actionEnd?: string;
  shotSize?: string;
  cameraAngle?: string;
  cameraMotion?: string;
  setting?: string;
  lighting?: string;
  facingDirection?: string;
  plannedDurationSec?: number;
  dialogueOrAudio?: string;
  continuityFromPrev?: string;
  continuityToNext?: string;
  acceptanceCriteria?: string;
  forbiddenChanges?: string[];
  continuityMode?: "inherit" | "reset";
  approved?: boolean;
}

export interface NleShotProductionRecord {
  shotId: string;
  shotIndex?: number;
  requestedMedia: "ai_dynamic_video" | "ai_image" | "real_video" | "editorial_card" | "reuse_asset";
  actualRealization: NleVisualRealization;
  sourceWork?: string;
  sourceOrigin?: string;
  licenseStatus?: "verified" | "internal_review_only" | "unknown" | "self_owned";
  sourceInSec?: number;
  sourceOutSec?: number;
  failureReason?: string;
  fallbackReason?: string;
  userApprovedFallback?: boolean;
  jobId?: string;
  upstreamJobId?: string;
  versionId?: string;
  firstFramePath?: string;
  lastFramePath?: string;
  continuityRefPaths?: string[];
  isMock?: boolean;
}

export interface NleMissingShotSlot {
  shotId: string;
  shotIndex: number;
  label: string;
  timelineStart: number;
  targetDurationSec: number;
  requestedMedia: "ai_dynamic_video" | "ai_image" | "real_video" | "editorial_card";
  status: "missing_pending" | "failed" | "cancelled";
  reason: string;
  narrationText?: string;
  prompt?: string;
  directorSpec?: NleShotDirectorSpec;
  jobId?: string;
}

export interface NleContinuityVault {
  characterRefs: Array<{ id: string; name: string; imagePath: string; costumeNote?: string; locked?: boolean }>;
  sceneRefs: Array<{ id: string; name: string; imagePath: string; lightingNote?: string; locked?: boolean }>;
  propRefs: Array<{ id: string; name: string; imagePath: string; handNote?: string; locked?: boolean }>;
  lastApprovedStillFramePath?: string | null;
}

export interface NleCreativeBrief {
  genre?: string;
  visualStyle?: string;
  mood?: string;
  targetDurationSec?: number;
  ratio?: NleRatio;
  audience?: string;
  musicBrief?: string;
  forbiddenElements?: string[];
  requiredSources?: string[];
  lockedRequirements?: string[];
}
export type NleAudioGenPreset =
  | "warm_piano"
  | "rain_ambient"
  | "lofi_pulse"
  | "flash_groove"
  | "tense_pad"
  | "sfx_whoosh"
  | "sfx_pop"
  | "sfx_ding"
  | "sfx_boom";
export type NleTransitionKind =
  | "none"
  | "fade"
  | "slide"
  | "up"
  | "zoom"
  | "wipe"
  | "dissolve"
  | "flash"
  | "diag_tl"
  | "diag_tr"
  | "diag_bl"
  | "diag_br"
  | "split_v"
  | "split_h"
  | "slice"
  | "squeeze"
  | "smooth";

export type NleSplitMode =
  | "none"
  | "split_tb"
  | "split_tb_merge"
  | "split_lr"
  | "diag_slash"
  | "triptych_3";

export type NleImpactFx = "none" | "zoom_punch" | "rgb_punch" | "cinema_open";

export interface NleCompanionClip {
  sourcePath: string;
  sourceStart: number;
  sourceEnd: number;
  label?: string;
  colorPreset?: NleColorPreset;
}

export interface NleVoiceWord {
  start: number;
  end: number;
  word: string;
}

export interface NleMediaAsset {
  id: string;
  name: string;
  sourcePath: string;
  mediaType: "video" | "image" | "audio";
  durationSec: number;
  width?: number | null;
  height?: number | null;
  hasAudio: boolean;
  thumbs: string[];
  waveformPeaks?: number[];
  probe?: AutoCutMediaProbe | null;
  silences?: AutoCutSilenceInterval[];
  addedAt: number;
}

export interface NleVideoClip {
  id: string;
  assetId: string;
  sourcePath: string;
  mediaType: "video" | "image";
  label: string;
  sourceStart: number;
  sourceEnd: number;
  sourceDuration: number;
  speed: number;
  volume: number;
  fit: NleFitMode;
  /** 画布缩放倍率 0.5..2.5（默认 1.0） */
  scale?: number;
  /** 归一化画布偏移 -0.5..+0.5（默认 0） */
  offsetX?: number;
  offsetY?: number;
  /** AI Video OS v2.2 场次与摄影元数据 */
  sceneIndex?: number;
  framing?: string;
  lens?: string;
  depth?: string;
  styleNote?: string;
  locked?: boolean;
  motionPreset?: NleMotionPreset;
  /** 二维运镜起止构图框（与真实主体动态视频区分） */
  motionBox?: NleMotionFrameBox;
  /** 本镜真实实现形态（用于阻止静图/2D运镜/模拟片冒充真实 AI 动态视频） */
  realization?: NleVisualRealization;
  /** 本镜生产溯源与降级/替代记录 */
  production?: NleShotProductionRecord;
  /** 导演分镜卡（起态、动作、终态、机位、禁止变化与通过标准） */
  directorSpec?: NleShotDirectorSpec;
  /** 作品/来源标注（如八部纯爱来源表对应条目） */
  sourceWork?: string;
  /** 代理与高清母版替换标记 */
  isProxy?: boolean;
  masterSourcePath?: string;
  colorPreset?: NleColorPreset;
  /** 亮度微调 -0.3 .. +0.3（默认 0） */
  brightness?: number;
  /** 对比度 0.7 .. 1.4（默认 1） */
  contrast?: number;
  /** 饱和度 0 .. 1.8（默认 1） */
  saturation?: number;
  /** 同屏分屏/斜切合成模式与副画面片段 */
  splitMode?: NleSplitMode;
  companionClip?: NleCompanionClip | null;
  thirdClip?: NleCompanionClip | null;
  /** 节拍瞬间冲击动效（重拍回弹 / RGB 色差 / 电影遮幅拉开） */
  impactFx?: NleImpactFx;
  transitionAfter: NleTransitionKind;
  transitionDuration: number;
  hasAudio: boolean;
  thumbs: string[];
}

export interface NleOverlayClip {
  id: string;
  assetId: string;
  sourcePath: string;
  mediaType: "video" | "image" | "text";
  label: string;
  timelineStart: number;
  durationSec: number;
  /** 归一化中心坐标 0..1 */
  x: number;
  y: number;
  /** 相对画布宽度的缩放比例 0.1..1.0 */
  scale: number;
  opacity: number;
  /** 文字花字专用字段（mediaType === "text"） */
  text?: string;
  textStyle?: NleTextOverlayStyle;
  textColor?: string;
  bgColor?: string;
  fontSize?: number;
}

export interface NleAudioClip {
  id: string;
  assetId?: string;
  sourcePath: string;
  label: string;
  /** 音频分层角色：原声/对白/旁白/音乐/环境/音效 */
  role?: NleAudioRole;
  timelineStart: number;
  sourceStart: number;
  sourceEnd: number;
  sourceDuration: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  duckOnSpeech: boolean;
  locked?: boolean;
  waveformPeaks?: number[];
}

export interface NleSubtitleCue {
  id: string;
  start: number;
  end: number;
  text: string;
  speaker?: string;
  words?: NleVoiceWord[];
  /** 绑定的 A1 语音片段 ID，旁白模式下画面重排不得破坏口播字幕对齐 */
  voiceoverClipId?: string;
  lockedToVoiceover?: boolean;
  /** 标记是否为整句估算时间码及置信度（0..1） */
  estimatedTiming?: boolean;
  timingConfidence?: number;
  /** 台词出处（如某部作品原音时间码，避免将概述文案标为名台词） */
  quoteAttribution?: string;
}

export interface NleRenderResult {
  outputPath: string;
  subtitlePath?: string | null;
  fileSize: number;
  expectedDurationSec: number;
  actualDurationSec: number;
  width: number;
  height: number;
  verified: boolean;
  warnings: string[];
  /** 增强核验字段（向后兼容旧记录） */
  deliveryStatus?: "formal_verified" | "draft_with_warnings" | "draft_with_defects" | "unverified";
  outputHash?: string;
  projectContentHash?: string;
  videoDurationSec?: number | null;
  audioDurationSec?: number | null;
  measuredLufs?: number | null;
  measuredTruePeakDbtp?: number | null;
  decodeOk?: boolean;
  blockingDefects?: string[];
  checksRun?: string[];
  renderedAt?: number;
}

export interface NleTimelineLayoutSlot {
  clip: NleVideoClip;
  index: number;
  timelineStart: number;
  timelineEnd: number;
  effectiveDuration: number;
  overlapAfter: number;
}

export interface NleProjectState {
  projectId: string | null;
  /** 服务端单调递增持久化修订号，防异步保存旧响应覆盖新编辑 */
  savedRevision?: number;
  title: string;
  ratio: NleRatio;
  fps: number;
  subtitleMode: NleSubtitleMode;
  subtitlePreset: NleSubtitlePreset;
  /** 显式时间轴模式、主时钟、锁定区间与豁免区间 */
  timelinePolicy?: NleTimelinePolicy;
  /** 跨媒介血缘来源（保存时不得丢失） */
  sourceProjectId?: string | null;
  sourceWorkKey?: string | null;
  sourceHash?: string | null;
  assets: NleMediaAsset[];
  videoTrack: NleVideoClip[];
  overlayTrack: NleOverlayClip[];
  voiceoverTrack: NleAudioClip[];
  bgmTrack: NleAudioClip[];
  subtitleTrack: NleSubtitleCue[];
  /** 生成失败或待补镜的显式占位清单（绝不用重复素材掩盖） */
  missingShots?: NleMissingShotSlot[];
  /** 角色/场景/道具/前镜批准帧独立连续性参考库 */
  continuityVault?: NleContinuityVault;
  lastRender: NleRenderResult | null;
  videoOsMeta?: VideoOsProjectMeta;
}

export interface VideoOsScene {
  id: string;
  title: string;
  goal: string;
  location: string;
  timeOfDay: string;
  mood: string;
  scriptText: string;
}

export interface VideoOsComment {
  id: string;
  author: string;
  text: string;
  time: string;
}

export interface VideoOsVersionEntry {
  id: string;
  name: string;
  text: string;
  time: string;
  revisionNumber?: number;
  contentHash?: string;
}

export type VideoOsSnapshotKind = "pre_generate" | "rough_cut" | "picture_lock" | "delivery";

export interface VideoOsSnapshotEntry {
  id: string;
  kind: VideoOsSnapshotKind;
  name: string;
  note: string;
  createdAt: number;
  contentHash: string;
  snapshot: NleEditableSnapshot;
  renderOutputPath?: string | null;
  renderOutputHash?: string | null;
}

export interface VideoOsApprovalRecord {
  id: string;
  approvedAt: string;
  approvedBy: string;
  contentHash: string;
  outputHash: string;
  outputPath: string;
  ratio: NleRatio;
  reportCheckedAt?: number;
  note?: string;
}

export interface VideoOsRenderJob {
  id: string;
  name: string;
  ratio: NleRatio;
  status: "排队中" | "渲染中" | "已完成" | "待检查" | "草稿含缺陷" | "失败" | "已取消";
  outputPath?: string;
  outputHash?: string;
  verified?: boolean;
  warnings?: string[];
  blockingDefects?: string[];
  createdAt: string;
}

export interface VideoOsGenVariant {
  id: string;
  name: string;
  sourcePath: string;
  kind: "图像" | "视频";
  mode: string;
  prompt: string;
  duration: number;
  realization?: NleVisualRealization;
  isMock?: boolean;
  jobId?: string;
}

export interface VideoOsProjectMeta {
  projectType?: string;
  visualStyle?: string;
  mood?: string;
  creationIntent?: string;
  brief?: NleCreativeBrief;
  scenes: VideoOsScene[];
  /** 操作日志（与可恢复快照分离） */
  versions: VideoOsVersionEntry[];
  /** 单调递增版本计数器（超过 24 次编辑仍严格区分） */
  versionCounter?: number;
  /** 可恢复命名快照（生成前、粗剪、锁画、交付） */
  snapshots?: VideoOsSnapshotEntry[];
  comments: VideoOsComment[];
  jobs: VideoOsRenderJob[];
  generated: VideoOsGenVariant[];
  approved: boolean;
  /** 绑定工程内容哈希、成品哈希与画幅的当前人工核准记录 */
  activeApproval?: VideoOsApprovalRecord | null;
  /** 历史人工签收留痕（内容改动使当前核准失效时仍保留历史） */
  approvalHistory?: VideoOsApprovalRecord[];
  resolvedFindingIds: string[];
  lockedTracks: Record<string, boolean>;
  hiddenTracks: Record<string, boolean>;
}

export type NleSelection =
  | { kind: "video"; id: string }
  | { kind: "overlay"; id: string }
  | { kind: "voiceover"; id: string }
  | { kind: "bgm"; id: string }
  | { kind: "subtitle"; id: string }
  | null;

export interface NleEditableSnapshot {
  ratio: NleRatio;
  fps: number;
  subtitleMode: NleSubtitleMode;
  subtitlePreset: NleSubtitlePreset;
  videoTrack: NleVideoClip[];
  overlayTrack: NleOverlayClip[];
  voiceoverTrack: NleAudioClip[];
  bgmTrack: NleAudioClip[];
  subtitleTrack: NleSubtitleCue[];
}

export interface NleHistoryStack {
  past: NleEditableSnapshot[];
  future: NleEditableSnapshot[];
}

export interface NleDirectorContextAnchor {
  id: string;
  kind: "time" | "video" | "overlay" | "voiceover" | "bgm" | "subtitle";
  targetId?: string;
  label: string;
  startSec: number;
  endSec?: number;
  summary?: string;
}

export interface NleDirectorToolImpact {
  tool: string;
  summary: string;
  shiftedSubtitles?: number;
  shiftedVoiceovers?: number;
  shiftedOverlays?: number;
  shiftedBgms?: number;
  appliedDeltaSec?: number;
  warnings?: string[];
}

export interface NleDirectorChatMessage {
  id: string;
  role: "user" | "director";
  text: string;
  anchors?: NleDirectorContextAnchor[];
  impacts?: NleDirectorToolImpact[];
  undoSnapshot?: NleEditableSnapshot;
  undone?: boolean;
  usedFallback?: boolean;
  createdAt: number;
}

export type NleHealthSeverity = "blocker" | "warn" | "info";

export interface NleHealthFinding {
  id: string;
  severity: NleHealthSeverity;
  code:
    | "empty_video"
    | "contain_black_bars"
    | "transition_clamped"
    | "av_duration_mismatch"
    | "voiceover_truncated"
    | "subtitle_overlap"
    | "subtitle_out_of_bounds"
    | "subtitle_reading_speed"
    | "subtitle_card_collision"
    | "clip_out_of_bounds"
    | "missing_shot_slot"
    | "unapproved_fallback"
    | "mock_media_in_timeline"
    | "low_resolution_upscale"
    | "overlay_out_of_bounds"
    | "missing_audio"
    | "render_unverified"
    | "content_review_unknown";
  title: string;
  detail: string;
  timeSec?: number;
  endSec?: number;
  targetKind?: "video" | "overlay" | "voiceover" | "bgm" | "subtitle";
  targetId?: string;
  fixPrompt?: string;
  evidence?: string;
}

export const NLE_TRANSITIONS: { value: NleTransitionKind; label: string }[] = [
  { value: "none", label: "硬切" },
  { value: "fade", label: "淡入淡出" },
  { value: "dissolve", label: "叠化" },
  { value: "slide", label: "左滑" },
  { value: "smooth", label: "丝滑横切" },
  { value: "up", label: "上滑" },
  { value: "zoom", label: "平滑推进" },
  { value: "wipe", label: "擦除" },
  { value: "flash", label: "闪白" },
  { value: "diag_tl", label: "斜切劈开（左上）" },
  { value: "diag_tr", label: "斜切劈开（右上）" },
  { value: "diag_bl", label: "斜切劈开（左下）" },
  { value: "diag_br", label: "斜切劈开（右下）" },
  { value: "split_v", label: "上下分屏合拢" },
  { value: "split_h", label: "左右对开切屏" },
  { value: "slice", label: "炫技条纹切片" },
  { value: "squeeze", label: "挤压弹切" },
];

export const NLE_SPLIT_MODES: { value: NleSplitMode; label: string }[] = [
  { value: "none", label: "单画面全屏" },
  { value: "triptych_3", label: "三联漫切瀑布" },
  { value: "split_tb_merge", label: "上下双屏物理合并" },
  { value: "diag_slash", label: "辉光斜劈双屏" },
  { value: "split_tb", label: "上下分屏（各半画面）" },
  { value: "split_lr", label: "左右分屏（各半画面）" },
];

export const NLE_IMPACT_FX: { value: NleImpactFx; label: string }[] = [
  { value: "none", label: "无冲击动效" },
  { value: "zoom_punch", label: "重拍变焦回弹" },
  { value: "rgb_punch", label: "RGB 色差+回弹" },
  { value: "cinema_open", label: "电影黑边拉开" },
];

export const NLE_MOTION_PRESETS: { value: NleMotionPreset; label: string }[] = [
  { value: "none", label: "静止无运镜" },
  { value: "zoom_in", label: "缓慢推进" },
  { value: "zoom_out", label: "缓慢拉远" },
  { value: "pan_left", label: "镜头左摇" },
  { value: "pan_right", label: "镜头右摇" },
];

export const NLE_COLOR_PRESETS: { value: NleColorPreset; label: string }[] = [
  { value: "none", label: "原片直出" },
  { value: "warm_film", label: "暖调胶片" },
  { value: "cool_tech", label: "冷调锐晰" },
  { value: "vivid", label: "鲜艳通透" },
  { value: "bw", label: "黑白纪实" },
];

export const NLE_TEXT_OVERLAY_TEMPLATES: {
  style: NleTextOverlayStyle;
  label: string;
  defaultText: string;
  x: number;
  y: number;
  scale: number;
  textColor: string;
  bgColor: string;
  fontSize: number;
}[] = [
  {
    style: "headline",
    label: "顶部大标题",
    defaultText: "核心重点 · 必看拆解",
    x: 0.5,
    y: 0.14,
    scale: 0.82,
    textColor: "#FFFFFF",
    bgColor: "#17191D",
    fontSize: 34,
  },
  {
    style: "badge",
    label: "橙色角标",
    defaultText: "实测有效",
    x: 0.22,
    y: 0.12,
    scale: 0.36,
    textColor: "#FFFFFF",
    bgColor: "#FF7545",
    fontSize: 22,
  },
  {
    style: "quote_bar",
    label: "金句条",
    defaultText: "把复杂流程留给代码，结果留给读者",
    x: 0.5,
    y: 0.48,
    scale: 0.84,
    textColor: "#17191D",
    bgColor: "#FBF9F5",
    fontSize: 26,
  },
  {
    style: "lower_third",
    label: "人名/章节条",
    defaultText: "PART 01 · 关键结论",
    x: 0.34,
    y: 0.72,
    scale: 0.56,
    textColor: "#FFFFFF",
    bgColor: "#262930",
    fontSize: 22,
  },
];

export const NLE_SUBTITLE_PRESETS: { value: NleSubtitlePreset; label: string; desc: string }[] = [
  { value: "douyin", label: "抖音爆款", desc: "加粗白字+高亮金+弹出" },
  { value: "xhs", label: "小红书暖白", desc: "细描边+琥珀金词亮" },
  { value: "cinema", label: "电影质感", desc: "清冷柔影+淡入淡出" },
  { value: "classic", label: "经典通用", desc: "高对比清晰白字" },
];
