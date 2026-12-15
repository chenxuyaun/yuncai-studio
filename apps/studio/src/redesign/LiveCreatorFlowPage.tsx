import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Clock,
  Copy,
  Edit3,
  FolderOpen,
  GripVertical,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  Mic,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Film,
  Trash2,
  Trophy,
  X,
} from "lucide-react";
import type { TopicHandoffContext } from "../features/topic-discovery/types/topic";
import { inTauri } from "../lib/api-base";
import { cancelJob, queryJob, submitJob } from "../lib/api-jobs";
import {
  cancelRender,
  pickMusic,
  pollMuseVideo,
  renderProgress,
  renderVideo,
  revealVideo,
  submitMuseVideo,
  type VideoMotion,
  type VideoResult,
  type VideoSubtitlePreset,
  type VideoTransition,
} from "../lib/api-video";
import { saiosAssetUrl } from "../saios/saios-api";
import type { BrowserHandoffPayload } from "./browser/browser-types";
import {
  replaceAllComplianceIssues,
  replaceComplianceIssue,
  scanCreatorPlanCompliance,
} from "./creator-flow/compliance-checker";
import {
  deleteCreatorFlowDraft,
  listCreatorFlowDrafts,
  saveCreatorFlowDraft,
  type CreatorFlowDraftRecord,
} from "./creator-flow/creator-flow-store";
import { getPlatformPreset } from "./creator-flow/platform-presets";
import {
  buildFallbackCreatorPlan,
  deslopArticleText,
  generateCreatorContentPlan,
  getVideoDurationTier,
  repairArticleWithCriticFeedback,
  splitArticleIntoCreatorPlan,
  VIDEO_DURATION_TIERS,
  type CreatorContentPlan,
  type CreatorShotPlan,
  type VideoDurationTierId,
} from "./creator-flow/script-planner";
import {
  buildStyleLockedPrompt,
  CREATOR_STYLE_PACKS,
  getStylePackById,
  SHOT_SCALE_META,
} from "./creator-flow/style-packs";
import { AI_DIRECTORS, getAiDirectorById } from "./creator-flow/ai-directors";
import { AssetBibleBar } from "./creator-ade/AssetBibleBar";
import {
  extractInitialAssetBible,
  resolveShotVisualInput,
  type ShotReferenceBinding,
  type StoryAssetCard,
} from "./creator-ade/asset-bible";
import { applyCanvasAgentCommand } from "./creator-ade/canvas-agent";
import { ShotCanvasGraphView } from "./creator-ade/ShotCanvasGraphView";
import { StudioCompactBar } from "./creator-ade/StudioCompactBar";
import { loadChannelRules, type ChannelRulesProfile } from "./creator-ade/channel-rules";
import {
  appendCheckpoint,
  createCheckpoint,
  restoreCheckpointToPlan,
  type CreationCheckpoint,
} from "./creator-ade/checkpoint-store";
import type { CreationStage } from "./creator-ade/contracts";
import {
  loadReactionPolicy,
  runScriptHealReaction,
  type ReactionPolicy,
} from "./creator-ade/reactions-engine";
import { ScriptDiffReviewPanel } from "./creator-ade/ScriptDiffReviewPanel";
import { inferStageFromLegacyDraft } from "./creator-ade/task-machine";
import { appendTraceEvent, createTraceEvent, type CreationTraceEvent } from "./creator-ade/trace-log";
import { synthesizeCreatorVoiceover } from "./creator-flow/tts-voiceover";
import { scoreCreatorPlan } from "./creator-flow/viral-scorer";

interface ShotMediaState {
  status: "idle" | "queued" | "running" | "succeeded" | "failed";
  jobId?: string;
  imagePath?: string;
  /** 可选：该镜已通过图生视频（I2V）生成真动态 MP4，合成时自动优先混剪替代静态图 */
  videoPath?: string;
  videoStatus?: "idle" | "running" | "succeeded" | "failed";
  videoError?: string;
  /** 保留历史重绘版本，支持回退不覆盖原图 */
  versions?: string[];
  error?: string;
}

const MOTION_OPTIONS: { value: VideoMotion; label: string }[] = [
  { value: "punch", label: "冲击推近" },
  { value: "kenburns", label: "电影运镜" },
  { value: "in", label: "缓慢推近" },
  { value: "out", label: "缓慢拉远" },
  { value: "left", label: "左移扫镜" },
  { value: "right", label: "右移扫镜" },
  { value: "none", label: "静止画面" },
];

const TRANSITION_OPTIONS: { value: VideoTransition; label: string }[] = [
  { value: "dissolve", label: "胶片叠化（杂志感）" },
  { value: "fade", label: "淡入淡出" },
  { value: "zoom", label: "推拉转场" },
  { value: "slide", label: "滑动切换" },
  { value: "flash", label: "闪白快切" },
  { value: "none", label: "无转场" },
];

const SUBTITLE_PRESET_OPTIONS: { value: VideoSubtitlePreset; label: string }[] = [
  { value: "douyin", label: "高能口播型（抖音安全区）" },
  { value: "xhs", label: "小红书杂志型" },
  { value: "cinema", label: "电影字幕型" },
  { value: "classic", label: "简洁知识型" },
];

const VOICE_PRESET_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "Fish Audio 2.1 免费版（模型中心已配音色）" },
  { value: "edge:zh-CN-XiaoxiaoNeural", label: "免费 · 晓晓（小红书/生活女声）" },
  { value: "edge:zh-CN-YunxiNeural", label: "免费 · 云希（抖音干货男声）" },
  { value: "edge:zh-CN-YunjianNeural", label: "免费 · 云健（激情解说男声）" },
  { value: "edge:zh-CN-XiaoyiNeural", label: "免费 · 晓伊（活泼种草女声）" },
];

const PLATFORM_PUBLISH_URLS: Record<"douyin" | "xhs", { label: string; url: string }> = {
  douyin: { label: "抖音创作者中心", url: "https://creator.douyin.com/creator-micro/content/upload" },
  xhs: { label: "小红书创作服务平台", url: "https://creator.xiaohongshu.com/publish/publish" },
};

function formatTimeSec(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function renderHighlightedCaption(raw: string, accentClass = "text-[#FF7545] font-semibold") {
  const parts = raw.split(/(【[^】]+】)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("【") && part.endsWith("】")) {
      return (
        <span key={idx} className={accentClass}>
          {part}
        </span>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

async function waitForImageJob(
  jobId: string,
  timeoutMs = 240_000,
  shouldCancel?: () => boolean,
): Promise<{ ok: boolean; path?: string; error?: string; cancelled?: boolean }> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (shouldCancel?.()) {
      return { ok: false, cancelled: true, error: "已取消出图" };
    }
    const res = await queryJob(jobId);
    if (shouldCancel?.()) {
      return { ok: false, cancelled: true, error: "已取消出图" };
    }
    const job = res?.job;
    if (!job) return { ok: false, error: res?.note ?? "任务记录不存在" };
    const st = (job.status ?? "").trim().toLowerCase();
    if (st === "完成" || st === "succeeded" || st === "done") {
      return job.resultPath
        ? { ok: true, path: job.resultPath }
        : { ok: false, error: "任务已完成但未返回图片路径" };
    }
    if (st === "失败" || st === "已取消" || st === "failed" || st === "cancelled" || st === "canceled") {
      return { ok: false, error: job.message || "出图失败或已取消" };
    }
    for (let step = 0; step < 5; step += 1) {
      if (shouldCancel?.()) {
        return { ok: false, cancelled: true, error: "已取消出图" };
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  return { ok: false, error: "等待出图超时，请稍后重试" };
}

export function LiveCreatorFlowPage({
  active,
  onOpenSettings,
  onSendToBrowser,
  incomingTopic,
  incomingDraftId,
  onDraftsChanged,
}: {
  active: boolean;
  onOpenSettings?: () => void;
  onSendToBrowser?: (payload: BrowserHandoffPayload) => void;
  incomingTopic?: TopicHandoffContext | null;
  incomingDraftId?: { id: string; nonce: string } | null;
  onDraftsChanged?: () => void;
}) {
  // 项目与草稿
  const [draftId, setDraftId] = useState<string>(() => `project-${Date.now()}`);
  const [adeStage, setAdeStage] = useState<CreationStage>("backlog");
  const [checkpoints, setCheckpoints] = useState<CreationCheckpoint[]>([]);
  const [traceEvents, setTraceEvents] = useState<CreationTraceEvent[]>([]);
  const [channelRules, setChannelRules] = useState<ChannelRulesProfile>(() => loadChannelRules());
  const [reactionPolicy, setReactionPolicy] = useState<ReactionPolicy>(() => loadReactionPolicy());
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [healingArticle, setHealingArticle] = useState(false);
  const [assetBible, setAssetBible] = useState<StoryAssetCard[]>([]);
  const [shotBindings, setShotBindings] = useState<Record<string, ShotReferenceBinding>>({});
  const [storyboardViewMode, setStoryboardViewMode] = useState<"list" | "canvas">("list");
  const [studioStepTab, setStudioStepTab] = useState<"script" | "shots">("shots");
  const [drafts, setDrafts] = useState<CreatorFlowDraftRecord[]>([]);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [autoSaveLabel, setAutoSaveLabel] = useState<string>("");

  // ① 选题与视觉风格锁定
  const [topic, setTopic] = useState("普通人如何用 AI 提升工作效率？这 5 个技巧让你事半功倍");
  const [topicSummary, setTopicSummary] = useState("3 个实用工作流，轻松搞定日常重复工作！");
  const [editingTopic, setEditingTopic] = useState(false);
  const [primaryPlatform, setPrimaryPlatform] = useState<"douyin" | "xhs">("douyin");
  const [durationTier, setDurationTier] = useState<VideoDurationTierId>("standard40");
  const activeDurationTier = useMemo(() => getVideoDurationTier(durationTier), [durationTier]);
  const [stylePackId, setStylePackId] = useState<string>(CREATOR_STYLE_PACKS[0].id);
  const [directorId, setDirectorId] = useState<string>(AI_DIRECTORS[0].id);
  const activeDirector = useMemo(() => getAiDirectorById(directorId), [directorId]);
  const [showAllStyles, setShowAllStyles] = useState(false);
  const [subjectLock, setSubjectLock] = useState("");
  const [anchorFirstImage, setAnchorFirstImage] = useState(true);

  // ② AI 策划与分镜（默认 30-45s 爆款标准 8 镜起手分镜，点「AI 拆解爆款分镜」可随时按当前时长挡位重拆）
  const [planning, setPlanning] = useState(false);
  const [planningStage, setPlanningStage] = useState<string>("");
  const [desloppingArticle, setDesloppingArticle] = useState(false);
  const [resplittingArticle, setResplittingArticle] = useState(false);
  const [plan, setPlan] = useState<CreatorContentPlan | null>(() =>
    buildFallbackCreatorPlan({
      topic: "普通人如何用 AI 提升工作效率？这 5 个技巧让你事半功倍",
      shotCount: 8,
    }),
  );
  const [expandedShotId, setExpandedShotId] = useState<string | null>(null);
  const [draggedShotId, setDraggedShotId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string>("");

  // 批量出图与首图锚定 + 批量图生视频（I2V）
  const [shotMedia, setShotMedia] = useState<Record<string, ShotMediaState>>({});
  const [anchorImagePath, setAnchorImagePath] = useState<string | null>(null);
  const [generatingBatch, setGeneratingBatch] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const cancelBatchRef = useRef(false);
  const activeJobIdRef = useRef<string | null>(null);
  const [animatingBatch, setAnimatingBatch] = useState(false);
  const [i2vProgress, setI2vProgress] = useState<{ done: number; total: number } | null>(null);
  const cancelI2vRef = useRef(false);

  // 右栏：实时预览联动 + 质量/合规展开 + TTS + 渲染进度
  const [activeShotIndex, setActiveShotIndex] = useState(0);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [previewElapsed, setPreviewElapsed] = useState(0);
  const [qualityPanelOpen, setQualityPanelOpen] = useState(false);
  const [compliancePanelOpen, setCompliancePanelOpen] = useState(false);
  const [undoCompliancePlan, setUndoCompliancePlan] = useState<CreatorContentPlan | null>(null);
  const [audioConfigOpen, setAudioConfigOpen] = useState(false);

  const [subtitlePreset, setSubtitlePreset] = useState<VideoSubtitlePreset>("xhs");
  const [transition, setTransition] = useState<VideoTransition>("dissolve");
  const [musicPath, setMusicPath] = useState<string | null>(null);
  const [voiceoverPath, setVoiceoverPath] = useState<string | null>(null);
  const [voiceoverPreviewUrl, setVoiceoverPreviewUrl] = useState<string | null>(null);
  const [synthesizingVoice, setSynthesizingVoice] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceSuccessNote, setVoiceSuccessNote] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<"storyboard" | "rendered">("rendered");
  const [selectedVoice, setSelectedVoice] = useState<string>(() => {
    try {
      return localStorage.getItem("yuncai:creator-voice:v1") ?? "edge:zh-CN-XiaoxiaoNeural";
    } catch {
      return "edge:zh-CN-XiaoxiaoNeural";
    }
  });

  const [renderingVideo, setRenderingVideo] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [renderId, setRenderId] = useState<string | null>(null);
  const [renderPercent, setRenderPercent] = useState<number | null>(null);
  const [videoResult, setVideoResult] = useState<VideoResult | null>(null);
  const [copiedCopy, setCopiedCopy] = useState(false);

  const handledTopicNonceRef = useRef<string>("");
  const handledDraftNonceRef = useRef<string>("");
  const onDraftsChangedRef = useRef(onDraftsChanged);
  onDraftsChangedRef.current = onDraftsChanged;

  useEffect(() => {
    void listCreatorFlowDrafts().then(setDrafts);
  }, []);

  const stylePack = useMemo(() => getStylePackById(stylePackId), [stylePackId]);
  const primaryPreset = useMemo(() => getPlatformPreset(primaryPlatform), [primaryPlatform]);

  const complianceReport = useMemo(
    () => (plan ? scanCreatorPlanCompliance(plan) : null),
    [plan],
  );
  const viralReport = useMemo(
    () =>
      plan && complianceReport
        ? scoreCreatorPlan(plan, complianceReport, { anchorFirstImage, subjectLock })
        : null,
    [plan, complianceReport, anchorFirstImage, subjectLock],
  );

  // 计算时间轴累计秒数（双向联动基础）
  const sceneTimeline = useMemo(() => {
    const shots = plan?.shots ?? [];
    let cursor = 0;
    return shots.map((shot) => {
      const start = cursor;
      const end = cursor + shot.durationSec;
      cursor = end;
      return { shot, start, end };
    });
  }, [plan?.shots]);

  const totalPreviewDuration = useMemo(
    () => sceneTimeline.reduce((sum, item) => sum + item.shot.durationSec, 0),
    [sceneTimeline],
  );

  // 接收 01 选题发现完整上下文
  useEffect(() => {
    if (!incomingTopic || !incomingTopic.title.trim()) return;
    if (handledTopicNonceRef.current === incomingTopic.nonce) return;
    handledTopicNonceRef.current = incomingTopic.nonce;

    const cleanTitle = incomingTopic.title.trim();
    const summaryParts = [
      incomingTopic.summary,
      incomingTopic.hook ? `钩子：${incomingTopic.hook}` : "",
      incomingTopic.painPoints?.length ? `痛点：${incomingTopic.painPoints.slice(0, 2).join("；")}` : "",
    ].filter(Boolean);

    setDraftId(`project-${Date.now()}`);
    setAdeStage("backlog");
    setCheckpoints([]);
    setTraceEvents([]);
    setBlockedReason(null);
    setAssetBible([]);
    setShotBindings({});
    setTopic(cleanTitle);
    setTopicSummary(summaryParts.join(" · "));
    const mapped: "douyin" | "xhs" = incomingTopic.platform === "xiaohongshu" ? "xhs" : "douyin";
    setPrimaryPlatform(mapped);
    setSubtitlePreset(mapped === "xhs" ? "xhs" : "douyin");
    setPlan(null);
    setShotMedia({});
    setAnchorImagePath(null);
    setVideoResult(null);
    setActiveShotIndex(0);
    setPreviewElapsed(0);
    setIsPlayingPreview(false);
    setStatusNote(
      `已从「${incomingTopic.sourceLabel}」导入选题（${incomingTopic.category}），点击「AI 拆解爆款分镜 →」立即开始生产。`,
    );
  }, [incomingTopic]);

  // 接收 03 作品资产恢复草稿
  useEffect(() => {
    if (!incomingDraftId) return;
    if (handledDraftNonceRef.current === incomingDraftId.nonce) return;
    handledDraftNonceRef.current = incomingDraftId.nonce;
    void listCreatorFlowDrafts().then((items) => {
      setDrafts(items);
      const found = items.find((d) => d.id === incomingDraftId.id);
      if (!found) return;
      restoreDraftRecord(found);
    });
  }, [incomingDraftId]);

  const restoreDraftRecord = useCallback((found: CreatorFlowDraftRecord) => {
    setDraftId(found.id);
    setAdeStage(inferStageFromLegacyDraft(found));
    setCheckpoints(Array.isArray(found.checkpoints) ? found.checkpoints : []);
    setTraceEvents(Array.isArray(found.traceEvents) ? found.traceEvents : []);
    setBlockedReason(found.blockedReason ?? null);
    setAssetBible(Array.isArray(found.assetBible) ? found.assetBible : []);
    setShotBindings(found.shotBindings && typeof found.shotBindings === "object" ? found.shotBindings : {});
    setTopic(found.topic);
    setTopicSummary(found.plan.coverSubtitle || "");
    setPrimaryPlatform(found.primaryPlatform === "xhs" ? "xhs" : "douyin");
    setStylePackId(found.stylePackId);
    setSubjectLock(found.subjectLock);
    setAnchorFirstImage(found.anchorFirstImage);
    setPlan(found.plan);
    const restoredMedia: Record<string, ShotMediaState> = {};
    let firstImg: string | null = null;
    for (const [id, path] of Object.entries(found.shotImages ?? {})) {
      const savedVid = found.shotVideos?.[id];
      restoredMedia[id] = {
        status: "succeeded",
        imagePath: path,
        versions: [path],
        ...(savedVid ? { videoPath: savedVid, videoStatus: "succeeded" as const } : {}),
      };
      if (!firstImg) firstImg = path;
    }
    setShotMedia(restoredMedia);
    setAnchorImagePath(firstImg);
    setVoiceoverPath(found.lastVoiceoverPath ?? null);
    setVoiceoverPreviewUrl(found.lastVoiceoverPath ? saiosAssetUrl(found.lastVoiceoverPath) : null);
    setVideoResult(
      found.lastVideoPath
        ? { path: found.lastVideoPath, width: 1080, height: 1920, duration: found.lastVideoDuration ?? 0 }
        : null,
    );
    setPreviewMode(found.lastVideoPath ? "rendered" : "storyboard");
    setActiveShotIndex(0);
    setPreviewElapsed(0);
    setIsPlayingPreview(false);
    setDraftsOpen(false);
    setStatusNote(`已恢复创作项目：${found.topic.slice(0, 26)}`);
  }, []);

  // 防抖自动保存（1.8s，不阻塞打字；跳过未改动的默认演示空白草稿，且用 ref 避免父组件重渲染死循环）
  useEffect(() => {
    if (!plan) return;
    const isUntouchedDefaultDemo =
      (topic || plan.topic) === "普通人如何用 AI 提升工作效率？这 5 个技巧让你事半功倍" &&
      Object.keys(shotMedia).length === 0 &&
      !videoResult?.path &&
      !voiceoverPath;
    if (isUntouchedDefaultDemo) return;
    const timer = window.setTimeout(() => {
      const shotImages: Record<string, string> = {};
      const shotVideos: Record<string, string> = {};
      for (const [id, st] of Object.entries(shotMedia)) {
        if (st.imagePath) shotImages[id] = st.imagePath;
        if (st.videoPath) shotVideos[id] = st.videoPath;
      }
      void saveCreatorFlowDraft({
        id: draftId,
        updatedAt: Date.now(),
        topic: topic || plan.topic,
        primaryPlatform,
        selectedPlatforms: [primaryPlatform],
        stylePackId,
        subjectLock,
        anchorFirstImage,
        adeStage,
        checkpoints,
        traceEvents,
        blockedReason,
        assetBible,
        shotBindings,
        plan,
        shotImages,
        shotVideos,
        lastVideoPath: videoResult?.path ?? null,
        lastVideoDuration: videoResult?.duration ?? null,
        lastCoverPath: anchorImagePath ?? null,
        lastVoiceoverPath: voiceoverPath,
        viralScore: viralReport?.totalScore ?? null,
      }).then((next) => {
        setDrafts(next);
        setAutoSaveLabel("已自动保存");
        onDraftsChangedRef.current?.();
      });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [
    adeStage,
    anchorFirstImage,
    anchorImagePath,
    assetBible,
    blockedReason,
    checkpoints,
    draftId,
    plan,
    primaryPlatform,
    shotBindings,
    shotMedia,
    stylePackId,
    subjectLock,
    topic,
    traceEvents,
    videoResult?.duration,
    videoResult?.path,
    viralReport?.totalScore,
    voiceoverPath,
  ]);

  // 实时互动预览播放驱动（与左侧分镜及口播音频双向同步）
  useEffect(() => {
    const audio = audioRef.current;
    if (!isPlayingPreview || totalPreviewDuration <= 0) {
      if (audio && !audio.paused) audio.pause();
      return;
    }
    if (audio && (voiceoverPreviewUrl || voiceoverPath)) {
      if (Math.abs((audio.currentTime || 0) - previewElapsed) > 0.6) {
        try {
          audio.currentTime = Math.min(previewElapsed, Number.isFinite(audio.duration) ? audio.duration : previewElapsed);
        } catch {
          // ignore seek error before metadata loads
        }
      }
      void audio.play().catch(() => {});
    }
    const stepMs = 100;
    const id = window.setInterval(() => {
      setPreviewElapsed((prev) => {
        const next = prev + stepMs / 1000;
        if (next >= totalPreviewDuration) {
          setIsPlayingPreview(false);
          setActiveShotIndex(0);
          if (audio) {
            audio.pause();
            audio.currentTime = 0;
          }
          return 0;
        }
        const idx = sceneTimeline.findIndex((item) => next >= item.start && next < item.end);
        if (idx >= 0) setActiveShotIndex(idx);
        return next;
      });
    }, stepMs);
    return () => window.clearInterval(id);
  }, [isPlayingPreview, sceneTimeline, totalPreviewDuration, voiceoverPath, voiceoverPreviewUrl]);

  // 轮询真实 FFmpeg 渲染进度
  useEffect(() => {
    if (!renderingVideo || !renderId) return;
    const id = window.setInterval(() => {
      void renderProgress(renderId).then((res) => {
        if (res && res[1] > 0) {
          setRenderPercent(Math.min(99, Math.round((res[0] / res[1]) * 100)));
        }
      });
    }, 600);
    return () => window.clearInterval(id);
  }, [renderId, renderingVideo]);

  const handleSelectStylePack = useCallback((id: string) => {
    setStylePackId(id);
    const pack = getStylePackById(id);
    setTransition(pack.defaultTransition);
  }, []);

  const handleSelectDirector = useCallback((id: string) => {
    setDirectorId(id);
    const dir = getAiDirectorById(id);
    setStylePackId(dir.defaultStylePackId);
    setSubtitlePreset(dir.defaultSubtitlePreset);
    setTransition(dir.defaultTransition);
    setStatusNote(
      `已切换「${dir.name}」执导（沉淀自 ${dir.distilledFrom.join(" / ")}）：自动锁定风格、字幕预设、转场与去 AI 味规则${dir.preferFirstShotI2V ? "，建议首镜开启「转真视频」" : ""}。`,
    );
  }, []);

  const handleGeneratePlan = useCallback(async () => {
    const cleanTopic = topic.trim();
    if (!cleanTopic) {
      setStatusNote("请先填写一个选题标题，或从「01 选题发现」挑选选题进入。");
      return;
    }
    setPlanning(true);
    setPlanningStage("① 联网查资料…");
    setStatusNote("① 正在联网查证选题事实，随后撰写口播原稿、160 去 AI 味精修并按定稿拆镜…");
    const planStart = Date.now();
    try {
      const promptInput = topicSummary.trim() ? `${cleanTopic}\n补充切入点：${topicSummary.trim()}` : cleanTopic;
      const next = await generateCreatorContentPlan({
        topic: promptInput,
        primaryPlatform,
        platforms: [primaryPlatform],
        stylePack,
        shotCount: activeDurationTier.shotCount,
        durationTier,
        subjectLock,
        director: activeDirector,
        onStageProgress: (stage) => {
          setPlanningStage(stage.slice(0, 18));
          setStatusNote(stage);
        },
      });
      let finalPlan = next;
      let nextBlockedReason: string | null = null;
      if (reactionPolicy.autoHealScript && next.articleDraft?.trim()) {
        setPlanningStage("⑤ 质检自愈检查…");
        const healRes = await runScriptHealReaction({
          article: next.articleDraft,
          activity: "active",
          researchFacts: next.researchFacts,
          extraForbiddenWords: channelRules.forbiddenWords,
          policy: reactionPolicy,
          healAttempt: ({ article, report }) =>
            repairArticleWithCriticFeedback({
              article,
              suggestions: report.suggestions,
              flaggedWords: report.flaggedWords,
              director: activeDirector,
            }),
        });
        if (healRes.outcome === "healed") {
          finalPlan = { ...next, articleDraft: healRes.article };
          setTraceEvents((prev) =>
            appendTraceEvent(
              prev,
              createTraceEvent({
                phase: "Reactions 质检自愈",
                slot: "deslop",
                providerId: healRes.attempts[healRes.attempts.length - 1]?.providerId ?? "heal",
                status: "ok",
                durationMs: healRes.attempts.reduce((a, b) => a + b.durationMs, 0),
                summary: `自动回炉 ${healRes.attempts.length} 次过关（${healRes.initialReport.overallScore} → ${healRes.finalReport.overallScore} 分）`,
              }),
            ),
          );
        } else if (healRes.outcome === "escalated_blocked") {
          finalPlan = { ...next, articleDraft: healRes.article };
          nextBlockedReason = healRes.blockedReason;
          setTraceEvents((prev) =>
            appendTraceEvent(
              prev,
              createTraceEvent({
                phase: "Reactions 质检熔断",
                slot: "deslop",
                providerId: "circuit-breaker",
                status: "fallback",
                durationMs: healRes.attempts.reduce((a, b) => a + b.durationMs, 0),
                summary: healRes.blockedReason ?? "质检未过，已升级人工审校",
              }),
            ),
          );
        }
      }
      setPlan(finalPlan);
      setBlockedReason(nextBlockedReason);
      setAdeStage("review_script");
      setStudioStepTab("script");
      setCheckpoints((prev) =>
        appendCheckpoint(prev, createCheckpoint({ plan: finalPlan, stage: "review_script", trigger: "plan_generated" })),
      );
      setTraceEvents((prev) =>
        appendTraceEvent(
          prev,
          createTraceEvent({
            phase: "4 步采编 Plan",
            slot: "writer",
            providerId: finalPlan.source === "llm" ? (finalPlan.deslopEngine ?? "llm") : "local-fallback",
            status: finalPlan.source === "llm" ? "ok" : "fallback",
            durationMs: Date.now() - planStart,
            summary: `查证 ${finalPlan.researchFacts?.length ?? 0} 条 · 拆出 ${finalPlan.shots.length} 镜 · 去AI味(${finalPlan.deslopEngine ?? "rules"})`,
          }),
        ),
      );
      setUndoCompliancePlan(null);
      setShotMedia({});
      setAnchorImagePath(null);
      setVideoResult(null);
      setActiveShotIndex(0);
      setPreviewElapsed(0);
      setIsPlayingPreview(false);
      if (next.subjectLock && !subjectLock.trim()) {
        setSubjectLock(next.subjectLock);
      }
      const factNote = next.researchFacts?.length ? `已核实 ${next.researchFacts.length} 条实时资料` : "未检出网页条目（按常识写实）";
      const deslopNote =
        next.deslopEngine === "ronghua-160"
          ? "已过 160 去 AI 味精修"
          : next.deslopEngine === "llm-deslop"
            ? "已过去 AI 味润色"
            : "已做反套话清理";
      setStatusNote(
        next.source === "llm"
          ? `4 步采编完成（${factNote} · ${deslopNote}）！你可以先在下方修改完整文稿再重拆，或直接「一键批量锁风格出图」。`
          : "未检测到已配置的对话模型，已按内置结构生成可编辑分镜（可在「系统设置」接入对话模型）。",
      );
    } finally {
      setPlanning(false);
      setPlanningStage("");
    }
  }, [activeDirector, activeDurationTier.shotCount, channelRules.forbiddenWords, durationTier, primaryPlatform, reactionPolicy, stylePack, subjectLock, topic, topicSummary]);

  const handleRunCriticHeal = useCallback(async () => {
    if (!plan || healingArticle) return;
    const baseText = (plan.articleDraft || plan.shots.map((s) => s.caption.replace(/[【】]/g, "")).join("")).trim();
    if (!baseText) return;
    setHealingArticle(true);
    setStatusNote("正在按 4 维质检诊断定向精修口播稿…");
    try {
      const healRes = await runScriptHealReaction({
        article: baseText,
        activity: "active",
        researchFacts: plan.researchFacts,
        extraForbiddenWords: channelRules.forbiddenWords,
        policy: reactionPolicy,
        healAttempt: ({ article, report }) =>
          repairArticleWithCriticFeedback({
            article,
            suggestions: report.suggestions,
            flaggedWords: report.flaggedWords,
            director: activeDirector,
          }),
      });
      setPlan((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, articleDraft: healRes.article };
        setCheckpoints((cps) =>
          appendCheckpoint(cps, createCheckpoint({ plan: updated, stage: adeStage, trigger: "deslop_applied", label: "质检自愈精修快照" })),
        );
        return updated;
      });
      setBlockedReason(healRes.blockedReason);
      setTraceEvents((prev) =>
        appendTraceEvent(
          prev,
          createTraceEvent({
            phase: "手动触发质检自愈",
            slot: "deslop",
            providerId: healRes.attempts[healRes.attempts.length - 1]?.providerId ?? "passed",
            status: healRes.outcome === "escalated_blocked" ? "fallback" : "ok",
            durationMs: healRes.attempts.reduce((a, b) => a + b.durationMs, 0),
            summary:
              healRes.outcome === "passed"
                ? `当前文稿已达标（${healRes.finalReport.overallScore} 分）`
                : `精修 ${healRes.attempts.length} 次（${healRes.initialReport.overallScore} → ${healRes.finalReport.overallScore} 分）`,
          }),
        ),
      );
      setStatusNote(
        healRes.outcome === "escalated_blocked"
          ? healRes.blockedReason ?? "精修后仍未完全达标，请手工微调。"
          : `质检自愈完成（${healRes.initialReport.overallScore} → ${healRes.finalReport.overallScore} 分），满意后可点「批准定稿并拆镜」。`,
      );
    } finally {
      setHealingArticle(false);
    }
  }, [activeDirector, adeStage, channelRules.forbiddenWords, healingArticle, plan, reactionPolicy]);

  const handleDeslopArticle = useCallback(async () => {
    if (!plan || desloppingArticle) return;
    const baseText = (plan.articleDraft || plan.shots.map((s) => s.caption.replace(/[【】]/g, "")).join("")).trim();
    if (!baseText) return;
    setDesloppingArticle(true);
    setStatusNote("正在调用 160 服务器去 AI 味模型深度改写完整口播稿…");
    const deslopStart = Date.now();
    try {
      const res = await deslopArticleText(baseText, activeDirector);
      setPlan((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, articleDraft: res.text, deslopEngine: res.engine };
        setCheckpoints((cps) =>
          appendCheckpoint(cps, createCheckpoint({ plan: updated, stage: adeStage, trigger: "deslop_applied" })),
        );
        return updated;
      });
      setTraceEvents((prev) =>
        appendTraceEvent(
          prev,
          createTraceEvent({
            phase: "去 AI 味精修",
            slot: "deslop",
            providerId: res.engine,
            status: res.engine === "ronghua-160" ? "ok" : "fallback",
            durationMs: Date.now() - deslopStart,
            summary: res.engine === "ronghua-160" ? "160 服务器改写完成" : `自动降级至 ${res.engine}`,
          }),
        ),
      );
      setStatusNote(
        res.engine === "ronghua-160"
          ? "160 服务器去 AI 味精修完成！核对正文满意后，点「按定稿重新拆镜」即可同步到分镜列表。"
          : "去 AI 味精修完成（当前使用本地/对话模型降级），核对正文后可点「按定稿重新拆镜」。",
      );
    } finally {
      setDesloppingArticle(false);
    }
  }, [activeDirector, adeStage, desloppingArticle, plan]);

  const handleResplitFromArticle = useCallback(async () => {
    if (!plan || resplittingArticle) return;
    const article = (plan.articleDraft || "").trim();
    if (!article) {
      setStatusNote("请先在文稿框里填写或生成完整口播正文。");
      return;
    }
    setResplittingArticle(true);
    setStatusNote(`正在严格按你定稿的口播正文拆解 ${activeDurationTier.shotCount} 镜分镜…`);
    const splitStart = Date.now();
    try {
      const next = await splitArticleIntoCreatorPlan({
        topic: topic.trim() || plan.topic,
        article,
        rawArticle: plan.rawArticleDraft || article,
        research: {
          query: topic.trim() || plan.topic,
          source: "cached",
          items: plan.researchFacts ?? [],
          summaryText: "",
        },
        primaryPlatform,
        platforms: [primaryPlatform],
        stylePack,
        shotCount: activeDurationTier.shotCount,
        durationTier,
        subjectLock,
        director: activeDirector,
        deslopEngine: plan.deslopEngine,
      });
      setPlan(next);
      setAdeStage("producing");
      setStudioStepTab("shots");
      setCheckpoints((prev) =>
        appendCheckpoint(prev, createCheckpoint({ plan: next, stage: "producing", trigger: "script_approved" })),
      );
      setTraceEvents((prev) =>
        appendTraceEvent(
          prev,
          createTraceEvent({
            phase: "批准定稿拆镜 Build",
            slot: "writer",
            providerId: next.source === "llm" ? "llm-split" : "local-split",
            status: next.source === "llm" ? "ok" : "fallback",
            durationMs: Date.now() - splitStart,
            summary: `按定稿正文拆解 ${next.shots.length} 个宏观景别分镜`,
          }),
        ),
      );
      setShotMedia({});
      setAnchorImagePath(null);
      setVideoResult(null);
      setStatusNote("已按你的定稿正文重新拆镜完成，可直接点「一键批量锁风格出图」！");
    } finally {
      setResplittingArticle(false);
    }
  }, [activeDirector, activeDurationTier.shotCount, durationTier, plan, primaryPlatform, resplittingArticle, stylePack, subjectLock, topic]);

  const updateShot = useCallback((shotId: string, patch: Partial<CreatorShotPlan>) => {
    setPlan((prev) =>
      prev
        ? { ...prev, shots: prev.shots.map((s) => (s.id === shotId ? { ...s, ...patch } : s)) }
        : prev,
    );
  }, []);

  const addShot = useCallback(() => {
    setPlan((prev) => {
      if (!prev || prev.shots.length >= 12) return prev;
      const idx = prev.shots.length;
      return {
        ...prev,
        shots: [
          ...prev.shots,
          {
            id: `shot-${Date.now()}`,
            visualPrompt: `${prev.topic} — visual scene ${idx + 1}, crisp storytelling framing`,
            caption: "【行动】照着这一步直接落到日常实操里，你会立刻看到完全不一样的变化！",
            cardHeading: `步骤 ${String(idx + 1).padStart(2, "0")}`,
            durationSec: 4.5,
            motion: "in",
          },
        ],
      };
    });
  }, []);

  const removeShot = useCallback((shotId: string) => {
    setPlan((prev) => {
      if (!prev || prev.shots.length <= 2) return prev;
      return { ...prev, shots: prev.shots.filter((s) => s.id !== shotId) };
    });
  }, []);

  const reorderShots = useCallback((fromId: string, toId: string) => {
    if (fromId === toId) return;
    setPlan((prev) => {
      if (!prev) return prev;
      const fromIdx = prev.shots.findIndex((s) => s.id === fromId);
      const toIdx = prev.shots.findIndex((s) => s.id === toId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      const next = [...prev.shots];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return { ...prev, shots: next };
    });
  }, []);

  const generateSingleShot = useCallback(
    async (
      shot: CreatorShotPlan,
      shotIndex: number,
      totalShots: number,
      overrideAnchor?: string | null,
    ): Promise<string | null> => {
      if (!inTauri) {
        setShotMedia((prev) => ({
          ...prev,
          [shot.id]: {
            ...prev[shot.id],
            status: "failed",
            error: "真实出图需在云章桌面端运行（浏览器预览无法访问本地图片服务）",
          },
        }));
        return null;
      }

      const activeAnchor = anchorFirstImage ? (overrideAnchor ?? anchorImagePath) : null;
      const scaleMeta = shot.shotScale ? SHOT_SCALE_META[shot.shotScale] : null;
      const shouldBindSubject = shot.includeSubject ?? (scaleMeta ? scaleMeta.defaultIncludeSubject : true);
      const shotImgMap: Record<string, string | undefined> = {};
      for (const [sid, st] of Object.entries(shotMedia)) {
        if (st?.imagePath) shotImgMap[sid] = st.imagePath;
      }
      const resolvedVisual = resolveShotVisualInput({
        shot,
        shotIndex,
        allShots: plan?.shots ?? [shot],
        shotImageMap: shotImgMap,
        assetBible,
        binding: shotBindings[shot.id],
        fallbackAnchorPath: activeAnchor,
        allowFallbackAnchor: Boolean(activeAnchor && shouldBindSubject),
      });
      const useAnchorForShot = Boolean(resolvedVisual.sourceImage);
      const locked = buildStyleLockedPrompt({
        scenePrompt: resolvedVisual.composedScenePrompt,
        stylePack,
        subjectLock: subjectLock || plan?.subjectLock,
        shotIndex,
        totalShots,
        hasAnchorImage: useAnchorForShot,
        shotScale: shot.shotScale,
        includeSubject: shouldBindSubject,
      });

      setShotMedia((prev) => ({ ...prev, [shot.id]: { ...prev[shot.id], status: "running", error: undefined } }));

      try {
        const ids = await submitJob({
          prompt: locked.prompt,
          negativePrompt: locked.negativePrompt,
          ratio: primaryPreset.imageRatio,
          longEdge: primaryPreset.imageLongEdge,
          count: 1,
          sourceImage: resolvedVisual.sourceImage,
        });
        const jobId = ids?.[0];
        if (!jobId) {
          setShotMedia((prev) => ({
            ...prev,
            [shot.id]: { ...prev[shot.id], status: "failed", error: "图片服务未就绪，请检查「系统设置 → 模型中心」" },
          }));
          return null;
        }
        activeJobIdRef.current = jobId;
        setShotMedia((prev) => ({ ...prev, [shot.id]: { ...prev[shot.id], status: "running", jobId } }));
        const done = await waitForImageJob(jobId, 240_000, () => cancelBatchRef.current);
        activeJobIdRef.current = null;
        if (done.cancelled) {
          setShotMedia((prev) => ({
            ...prev,
            [shot.id]: { ...prev[shot.id], status: prev[shot.id]?.imagePath ? "succeeded" : "idle", error: undefined },
          }));
          return null;
        }
        if (done.ok && done.path) {
          setShotMedia((prev) => {
            const oldVersions = prev[shot.id]?.versions ?? [];
            const versions = oldVersions.includes(done.path!) ? oldVersions : [...oldVersions, done.path!];
            return {
              ...prev,
              [shot.id]: { status: "succeeded", jobId, imagePath: done.path, versions },
            };
          });
          return done.path;
        }
        setShotMedia((prev) => ({
          ...prev,
          [shot.id]: { ...prev[shot.id], status: "failed", jobId, error: done.error ?? "出图失败" },
        }));
        return null;
      } catch (err) {
        setShotMedia((prev) => ({
          ...prev,
          [shot.id]: { ...prev[shot.id], status: "failed", error: err instanceof Error ? err.message : String(err) },
        }));
        return null;
      }
    },
    [anchorFirstImage, anchorImagePath, assetBible, plan?.shots, plan?.subjectLock, primaryPreset.imageLongEdge, primaryPreset.imageRatio, shotBindings, shotMedia, stylePack, subjectLock],
  );

  const handleBatchGenerateImages = useCallback(async () => {
    if (!plan || generatingBatch) return;
    if (!inTauri) {
      setStatusNote("批量锁风格出图需要在云章桌面版运行（并配置图片模型或本地媒体桥）。");
      return;
    }

    const existingPaths: Record<string, string> = {};
    for (const shot of plan.shots) {
      const p = shotMedia[shot.id]?.imagePath;
      if (p) existingPaths[shot.id] = p;
    }
    const alreadyDoneCount = Object.keys(existingPaths).length;
    if (alreadyDoneCount >= plan.shots.length) {
      setStatusNote(
        `全部分镜图均已就绪（${alreadyDoneCount}/${plan.shots.length} 张）。如需替换某一镜，请点击该镜右侧的「重绘」图标。`,
      );
      return;
    }

    cancelBatchRef.current = false;
    setGeneratingBatch(true);
    setBatchProgress({ done: alreadyDoneCount, total: plan.shots.length });
    setStatusNote(
      alreadyDoneCount > 0
        ? `已保留前 ${alreadyDoneCount} 张成图，正在接着补全剩余 ${plan.shots.length - alreadyDoneCount} 张分镜图…`
        : anchorFirstImage
          ? "正在执行「首图风格锚定」批量出图：先生成第 1 镜作为锚点，再依次锁定风格生成后续分镜…"
          : "正在按锁定视觉风格包依次生成全部分镜图…",
    );

    let currentAnchor = anchorImagePath || (plan.shots[0] ? existingPaths[plan.shots[0].id] ?? null : null);
    if (currentAnchor && !anchorImagePath) {
      setAnchorImagePath(currentAnchor);
    }
    let okCount = alreadyDoneCount;
    let processedCount = alreadyDoneCount;

    for (let i = 0; i < plan.shots.length; i += 1) {
      if (cancelBatchRef.current) break;
      const shot = plan.shots[i];
      if (existingPaths[shot.id]) {
        if (i === 0 && anchorFirstImage && !currentAnchor) {
          currentAnchor = existingPaths[shot.id];
          setAnchorImagePath(currentAnchor);
        }
        continue;
      }
      const path = await generateSingleShot(shot, i, plan.shots.length, currentAnchor);
      if (path) {
        okCount += 1;
        if (i === 0 && anchorFirstImage && !currentAnchor) {
          currentAnchor = path;
          setAnchorImagePath(path);
        }
      }
      processedCount += 1;
      setBatchProgress({ done: processedCount, total: plan.shots.length });
    }

    setGeneratingBatch(false);
    setBatchProgress(null);
    if (okCount > 0) {
      setAdeStage("review_media");
    }
    setStatusNote(
      cancelBatchRef.current
        ? `已取消剩余出图任务（已完成 ${okCount}/${plan.shots.length} 张）。`
        : okCount > 0
          ? `批量锁风格出图完成（成功 ${okCount}/${plan.shots.length} 张），可继续生成口播并合成 MP4！`
          : "未能生成分镜图，请前往「系统设置 → 模型中心」检查图片服务。",
    );
  }, [anchorFirstImage, anchorImagePath, generateSingleShot, generatingBatch, plan, shotMedia]);

  const readyImagePaths = useMemo(() => {
    if (!plan) return [];
    return plan.shots
      .map((shot) => ({
        shot,
        path: shotMedia[shot.id]?.videoPath || shotMedia[shot.id]?.imagePath,
      }))
      .filter((item): item is { shot: CreatorShotPlan; path: string } => Boolean(item.path));
  }, [plan, shotMedia]);

  const readyVideoCount = useMemo(() => {
    if (!plan) return 0;
    return plan.shots.filter((shot) => Boolean(shotMedia[shot.id]?.videoPath)).length;
  }, [plan, shotMedia]);

  /** 关键镜一键图生视频（I2V）：调用已配置的视频服务将静态分镜图转为真动态 MP4，超时自动冷却 10 秒重试 1 次 */
  const handleAnimateShotVideo = useCallback(
    async (shot: CreatorShotPlan, idx: number): Promise<boolean> => {
      const current = shotMedia[shot.id];
      if (!current?.imagePath) {
        setStatusNote(`第 ${idx + 1} 镜还没有出图，请先出图再转真视频。`);
        return false;
      }
      if (!inTauri) {
        setStatusNote("图生视频（I2V）需要在云章桌面端运行。");
        return false;
      }
      if (current.videoStatus === "running") return false;

      setShotMedia((prev) => ({
        ...prev,
        [shot.id]: { ...prev[shot.id], videoStatus: "running", videoError: undefined },
      }));

      const duration = Math.min(10, Math.max(4, Math.round(shot.durationSec)));
      const landscape = primaryPreset.width > primaryPreset.height;
      const prompt = `${shot.visualPrompt}。自然电影级动态，主体细节流畅微动，光影层次清晰，高画质无闪烁`;

      const runOnce = async (attempt: number): Promise<string> => {
        const tag = attempt > 1 ? `（第 ${attempt} 次重试）` : "";
        setStatusNote(`正在为第 ${idx + 1} 镜提交图生视频（I2V）${tag}…`);
        const job = await submitMuseVideo(prompt, duration, landscape, current.imagePath);
        setStatusNote(`第 ${idx + 1} 镜 I2V 已提交${tag}（任务 ${job.id}），等待视频渲染完成…`);

        const deadline = Date.now() + 480_000;
        while (Date.now() < deadline) {
          await new Promise((r) => window.setTimeout(r, 4000));
          const st = await pollMuseVideo(job.id);
          if ((st.status === "succeeded" || st.status === "completed") && st.path) {
            return st.path;
          }
          if (st.status === "failed" || st.status === "error" || st.status === "cancelled") {
            throw new Error(st.error || "视频生成任务失败");
          }
          const pct = typeof st.progress === "number" ? `（${st.progress}%）` : "";
          setStatusNote(`第 ${idx + 1} 镜 I2V 渲染中${tag}${pct}…`);
        }
        throw new Error("图生视频等待超时（8分钟），请稍后重试。");
      };

      const maxAttempts = 2;
      let lastMsg = "视频生成失败";
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          const finalPath = await runOnce(attempt);
          setShotMedia((prev) => ({
            ...prev,
            [shot.id]: {
              ...prev[shot.id],
              videoPath: finalPath,
              videoStatus: "succeeded",
              videoError: undefined,
            },
          }));
          setStatusNote(`第 ${idx + 1} 镜已升级为真动态视频（I2V），已自动保存进草稿！`);
          return true;
        } catch (err) {
          lastMsg = err instanceof Error ? err.message : String(err);
          const isRetryable = /超时|timeout|504|502|连不上|temporar/i.test(lastMsg);
          if (attempt < maxAttempts && isRetryable && !cancelI2vRef.current) {
            setStatusNote(`第 ${idx + 1} 镜遇到「${lastMsg}」，冷却 10 秒后自动重试一次…`);
            await new Promise((r) => window.setTimeout(r, 10_000));
            continue;
          }
          break;
        }
      }

      setShotMedia((prev) => ({
        ...prev,
        [shot.id]: { ...prev[shot.id], videoStatus: "failed", videoError: lastMsg },
      }));
      setStatusNote(`第 ${idx + 1} 镜图生视频失败：${lastMsg}`);
      return false;
    },
    [primaryPreset.height, primaryPreset.width, shotMedia],
  );

  /** 一键清除所有已绑定的低质免费 I2V 片段，切回 0 成本高清动态图文（保留全部已生成的 1080p 分镜图） */
  const handleClearAllShotVideos = useCallback(() => {
    setShotMedia((prev) => {
      const next: Record<string, ShotMediaState> = {};
      for (const [id, st] of Object.entries(prev)) {
        next[id] = {
          ...st,
          videoPath: undefined,
          videoStatus: "idle",
          videoError: undefined,
        };
      }
      return next;
    });
    setStatusNote("已清除免费 I2V 片段，切换为纯高清杂志动态图文模式，现在点「重新合成 MP4」画面将全程清晰锐利！");
  }, []);

  /** 一键批量将已出图的分镜转为真动态视频（I2V）：key 模式只转首/中/尾 3 个关键镜防超时，all 模式转全镜 */
  const handleBatchAnimateVideos = useCallback(
    async (mode: "key" | "all" = "key") => {
      if (!plan || animatingBatch) return;
      if (!inTauri) {
        setStatusNote("批量图生视频（I2V）需要在云章桌面端运行。");
        return;
      }
      const total = plan.shots.length;
      const keyIndices = new Set<number>([0, Math.floor(total / 2), Math.max(0, total - 2)]);
      const candidates = plan.shots
        .map((shot, idx) => ({ shot, idx, media: shotMedia[shot.id] }))
        .filter((item) => {
          if (!item.media?.imagePath || item.media?.videoPath) return false;
          return mode === "all" || keyIndices.has(item.idx);
        });
      if (candidates.length === 0) {
        const hasAnyImage = plan.shots.some((s) => Boolean(shotMedia[s.id]?.imagePath));
        setStatusNote(
          hasAnyImage
            ? mode === "key"
              ? `关键镜均已转为真动态视频（当前共 ${readyVideoCount}/${total} 镜真视频），可直接合成 MP4！`
              : `全部分镜均已转为真动态视频（${readyVideoCount}/${total} 镜），可直接合成 MP4！`
            : "请先点击「一键批量锁风格出图」，出图后再转真视频。",
        );
        return;
      }

      cancelI2vRef.current = false;
      setAnimatingBatch(true);
      setI2vProgress({ done: 0, total: candidates.length });
      const modeLabel = mode === "key" ? "关键镜混剪（首/中/尾 3 镜防超时）" : "全镜";
      setStatusNote(`开始${modeLabel}图生视频（I2V）：共 ${candidates.length} 镜，遇超时将自动冷却重试 1 次…`);

      let ok = 0;
      let processed = 0;
      for (const { shot, idx } of candidates) {
        if (cancelI2vRef.current) break;
        const success = await handleAnimateShotVideo(shot, idx);
        if (success) ok += 1;
        processed += 1;
        setI2vProgress({ done: processed, total: candidates.length });
      }

      setAnimatingBatch(false);
      setI2vProgress(null);
      setStatusNote(
        cancelI2vRef.current
          ? `已停止批量转真视频（本轮完成 ${ok}/${candidates.length} 镜，已成功镜头已自动保留）。`
          : ok > 0
            ? `${modeLabel}图生视频完成（成功 ${ok}/${candidates.length} 镜），现在点击「合成 MP4」将自动混剪进成片！`
            : "本轮图生视频全部超时/失败，可能是免费通道晚高峰拥堵，建议去「系统设置 → 模型中心」切换高速视频模型，或稍后重试。",
      );
    },
    [animatingBatch, handleAnimateShotVideo, plan, readyVideoCount, shotMedia],
  );

  const handleSynthesizeVoiceover = useCallback(async () => {
    if (!plan || synthesizingVoice) return;
    setSynthesizingVoice(true);
    setVoiceError(null);
    setVoiceSuccessNote(null);
    setStatusNote("正在执行分镜级逐句口播合成与毫秒级音画对齐…");
    try {
      const overlapSec =
        transition === "none" || transition === "fade" ? 0 : transition === "flash" ? 0.25 : 0.4;
      const res = await synthesizeCreatorVoiceover(plan.shots, selectedVoice || undefined, {
        transitionOverlapSec: overlapSec,
        onProgress: (done, total) => {
          setStatusNote(`正在逐镜合成口播并精准对时（${done}/${total} 镜）…`);
        },
      });
      setVoiceoverPath(res.savedPath);
      setVoiceoverPreviewUrl(res.previewUrl);
      setPlan((prev) =>
        prev
          ? {
              ...prev,
              shots: prev.shots.map((s, idx) => ({
                ...s,
                durationSec: res.pacedDurations[idx] ?? s.durationSec,
              })),
            }
          : prev,
      );
      const okMsg = res.exactAligned
        ? `口播已就绪（${res.durationSec.toFixed(1)}s · 分镜级 0ms 精准对齐 ${plan.shots.length} 镜）`
        : `口播已就绪（${res.durationSec.toFixed(1)}s），已校准 ${plan.shots.length} 镜时长`;
      setVoiceSuccessNote(okMsg);
      setStatusNote(`${okMsg}，可直接点上方预览试听或合成 MP4！`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setVoiceError(msg);
      setStatusNote(`口播生成失败：${msg}`);
    } finally {
      setSynthesizingVoice(false);
    }
  }, [plan, selectedVoice, synthesizingVoice, transition]);

  const handleRenderShortVideo = useCallback(async () => {
    if (!plan || renderingVideo) return;
    if (!inTauri) {
      setStatusNote("真实 MP4 视频合成（FFmpeg）需要在云章桌面端运行。");
      return;
    }
    if (readyImagePaths.length === 0) {
      setStatusNote("请先完成至少 1 张分镜出图，再合成短视频。");
      return;
    }
    const nextRenderId = `creator-${Date.now()}`;
    setRenderId(nextRenderId);
    setRenderPercent(0);
    setRenderError(null);
    setRenderingVideo(true);
    setStatusNote("正在使用 FFmpeg + ASS 网感动态字幕合成真实 MP4 成片…");
    try {
      const res = await renderVideo(
        {
          clips: readyImagePaths.map(({ shot, path }) => ({
            path,
            duration: shot.durationSec,
            motion: shot.motion,
            caption: shot.caption,
          })),
          width: primaryPreset.width,
          height: primaryPreset.height,
          fps: 30,
          transition,
          transitionDuration: transition === "flash" ? 0.25 : 0.4,
          music: musicPath,
          musicVolume: voiceoverPath ? 0.22 : 0.75,
          voiceover: voiceoverPath,
          fit: "cover",
          subtitlePreset,
          hookText: plan.hookText,
        },
        nextRenderId,
      );
      setVideoResult(res);
      setAdeStage("ready_to_publish");
      setPreviewMode("rendered");
      setRenderPercent(100);
      setStatusNote(`成片已合成并自动归档至「03 作品资产」（${res.duration.toFixed(1)}s · ${res.width}×${res.height}）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRenderError(msg);
      setStatusNote(`合成失败：${msg}`);
    } finally {
      setRenderingVideo(false);
      setRenderId(null);
    }
  }, [musicPath, plan, primaryPreset.height, primaryPreset.width, readyImagePaths, renderingVideo, subtitlePreset, transition, voiceoverPath]);

  const handleManualSaveDraft = useCallback(async () => {
    if (!plan) {
      setStatusNote("请先点击「AI 拆解爆款分镜」生成方案后再保存草稿。");
      return;
    }
    const shotImages: Record<string, string> = {};
    const shotVideos: Record<string, string> = {};
    for (const [id, st] of Object.entries(shotMedia)) {
      if (st.imagePath) shotImages[id] = st.imagePath;
      if (st.videoPath) shotVideos[id] = st.videoPath;
    }
    const next = await saveCreatorFlowDraft({
      id: draftId,
      updatedAt: Date.now(),
      topic: topic || plan.topic,
      primaryPlatform,
      selectedPlatforms: [primaryPlatform],
      stylePackId,
      subjectLock,
      anchorFirstImage,
      adeStage,
      checkpoints,
      traceEvents,
      blockedReason,
      assetBible,
      shotBindings,
      plan,
      shotImages,
      shotVideos,
      lastVideoPath: videoResult?.path ?? null,
      lastVideoDuration: videoResult?.duration ?? null,
      lastCoverPath: anchorImagePath ?? null,
      lastVoiceoverPath: voiceoverPath,
      viralScore: viralReport?.totalScore ?? null,
    });
    setDrafts(next);
    setAutoSaveLabel("已手动保存");
    onDraftsChanged?.();
    setStatusNote("项目草稿已保存到本地。");
  }, [anchorFirstImage, anchorImagePath, draftId, onDraftsChanged, plan, primaryPlatform, shotMedia, stylePackId, subjectLock, topic, videoResult?.duration, videoResult?.path, viralReport?.totalScore, voiceoverPath]);

  const handleSendToPublish = useCallback(() => {
    if (!plan || !onSendToBrowser) return;
    const target = PLATFORM_PUBLISH_URLS[primaryPlatform];
    const isDouyin = primaryPlatform === "douyin";
    const title = isDouyin ? plan.platformCopy.douyin.title : plan.platformCopy.xhs.title;
    const body = isDouyin
      ? `${plan.platformCopy.douyin.caption}\n\n${plan.platformCopy.douyin.tags.map((t) => `#${t}`).join(" ")}`
      : `${plan.platformCopy.xhs.body}\n\n${plan.platformCopy.xhs.tags.map((t) => `#${t}`).join(" ")}`;
    const files = [
      ...(videoResult?.path ? [videoResult.path] : []),
      ...(anchorImagePath ? [anchorImagePath] : []),
    ];
    onSendToBrowser({
      title,
      body,
      files,
      targetUrl: target.url,
      goal: `将创作工坊短视频成片填入${target.label}草稿箱（请人工核对后再发布）`,
      autoRun: false,
      sourceLabel: `02 创作工坊 · ${target.label}`,
      openTab: "agent",
      nonce: crypto.randomUUID(),
    });
  }, [anchorImagePath, onSendToBrowser, plan, primaryPlatform, videoResult?.path]);

  if (!active) return null;

  const activeShot = plan?.shots[activeShotIndex] ?? plan?.shots[0] ?? null;
  const activeShotImage = activeShot ? shotMedia[activeShot.id]?.imagePath : null;
  const visibleStylePacks = showAllStyles ? CREATOR_STYLE_PACKS : CREATOR_STYLE_PACKS.slice(0, 5);
  const showHookOverlay = Boolean(plan?.hookText) && previewElapsed <= 2.8;

  return (
    <div
      className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[#F7F5F1] text-[#17191D]"
      style={{ fontFamily: '"Inter", "Noto Sans SC", "PingFang SC", "Segoe UI", sans-serif' }}
    >
      {/* 顶部右侧柔和暖橙编辑式微光（与 01 选题发现统一） */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute right-0 top-0 h-44 w-[420px] opacity-45"
        style={{
          background:
            "radial-gradient(ellipse at 92% 12%, rgba(255, 138, 84, 0.32) 0%, rgba(255, 185, 145, 0.14) 48%, transparent 74%)",
        }}
      />

      {/* 主内容滚动容器 */}
      <div className="relative min-h-0 flex-1 overflow-y-auto px-6 py-5 md:px-9 md:py-6">
        <div className="mx-auto w-full max-w-[1560px] space-y-5 pb-10">
          {/* 顶部页头（1:1 对齐设计图） */}
          <header className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2.5">
                <span aria-hidden="true" className="inline-block h-6 w-[4px] -skew-x-12 rounded-full bg-[#FF7545]" />
                <h1 className="text-[26px] font-bold leading-tight tracking-tight text-[#17191D]">创作工坊</h1>
                {autoSaveLabel && (
                  <span className="rounded-full bg-[#EDEAE4] px-2.5 py-0.5 text-[11px] text-[#777B83]">
                    {autoSaveLabel}
                  </span>
                )}
              </div>
              <p className="mt-1 pl-[14px] text-[13px] text-[#777B83]">
                锁风格出图、一键口播对时、直出高完播网感短视频
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setDraftsOpen((prev) => {
                    const next = !prev;
                    if (next) void listCreatorFlowDrafts().then(setDrafts);
                    return next;
                  });
                }}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-[#E5E2DB] bg-white px-3.5 text-[13px] font-medium text-[#17191D] hover:bg-[#FAF9F7]"
              >
                <FolderOpen className="h-4 w-4 text-[#525866]" />
                <span>我的草稿</span>
                {drafts.length > 0 && (
                  <span className="rounded-full bg-[#F3F1EC] px-1.5 py-0.5 text-[10px] text-[#525866]">{drafts.length}</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => { void handleManualSaveDraft(); }}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-[#E5E2DB] bg-white px-3.5 text-[13px] font-medium text-[#17191D] hover:bg-[#FAF9F7]"
              >
                <Save className="h-4 w-4 text-[#525866]" />
                <span>保存草稿</span>
              </button>
              <button
                type="button"
                disabled={renderingVideo || !plan || readyImagePaths.length === 0}
                onClick={() => { void handleRenderShortVideo(); }}
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-[#17191D] px-4 text-[13px] font-medium text-white shadow-[0_2px_8px_rgba(23,25,29,0.14)] hover:opacity-90 disabled:opacity-45"
              >
                {renderingVideo ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                <span>{renderingVideo ? `合成中 ${renderPercent ?? 0}%` : "一键合成成片"}</span>
              </button>
            </div>
          </header>

          <StudioCompactBar
            onOpenSettings={onOpenSettings}
            channelRules={channelRules}
            onChangeChannelRules={setChannelRules}
            reactionPolicy={reactionPolicy}
            onChangeReactionPolicy={setReactionPolicy}
            traceEvents={traceEvents}
            onClearTrace={() => setTraceEvents([])}
            primaryPlatform={primaryPlatform}
            stylePack={stylePack}
            shotCount={activeDurationTier.shotCount}
            onApplyBundle={(bundle, modeLabel) => {
              setDraftId(`project-${Date.now()}`);
              setTopic(bundle.topic);
              setPlan(bundle.plan);
              setAssetBible(bundle.assetBible);
              setShotBindings(bundle.shotBindings);
              setAdeStage("review_script");
              setBlockedReason(null);
              setShotMedia({});
              setAnchorImagePath(null);
              setVideoResult(null);
              setStudioStepTab("shots");
              setStoryboardViewMode("canvas");
              setCheckpoints([
                createCheckpoint({
                  plan: bundle.plan,
                  stage: "review_script",
                  trigger: "plan_generated",
                  label: `${modeLabel}初始快照`,
                }),
              ]);
              setTraceEvents((prev) =>
                appendTraceEvent(
                  prev,
                  createTraceEvent({
                    phase: modeLabel,
                    slot: "system",
                    providerId: "story-marketing-importer",
                    status: "ok",
                    durationMs: 12,
                    summary: `已生成 ${bundle.plan.shots.length} 镜 + ${bundle.assetBible.length} 张连镜资产卡`,
                  }),
                ),
              );
              setStatusNote(
                `${modeLabel}完成！已自动提取 ${bundle.assetBible.length} 张资产卡并切换至「连镜视图」，可先核对正文再一键批量出图。`,
              );
            }}
          />

          {/* 草稿抽屉条 */}
          {draftsOpen && (
            <div className="rounded-2xl border border-[#E9E6E0] bg-white p-4 shadow-sm">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#17191D]">我的创作草稿（点击恢复继续制作）</span>
                <button type="button" onClick={() => setDraftsOpen(false)} className="text-[#777B83] hover:text-[#17191D]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              {drafts.length === 0 ? (
                <p className="text-[12px] text-[#777B83]">暂无草稿，生成分镜后会自动保存。</p>
              ) : (
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {drafts.map((item) => {
                    const imgEntries = Object.values(item.shotImages ?? {}).filter(Boolean);
                    const thumbPath = item.lastCoverPath || imgEntries[0] || "";
                    const packName = getStylePackById(item.stylePackId).shortName;
                    const isCurrent = item.id === draftId;
                    const timeStr = new Date(item.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                    return (
                      <div
                        key={item.id}
                        className={`flex items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 transition-colors ${
                          isCurrent
                            ? "border-[#FF7545] bg-[#FFF8F4]"
                            : "border-[#E9E6E0] bg-[#FAF8F4] hover:border-[#D6D0C5]"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => restoreDraftRecord(item)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-[#E5E2DB] bg-white">
                            {thumbPath ? (
                              <img
                                src={saiosAssetUrl(thumbPath)}
                                alt=""
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="grid h-full w-full place-items-center text-[10px] text-[#9AA0AC]">
                                无图
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12px] font-semibold text-[#17191D]">{item.topic}</div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-[#777B83]">
                              <span className="rounded bg-white px-1.5 py-0.5 font-medium text-[#525866] ring-1 ring-[#E9E6E0]">
                                {packName}
                              </span>
                              <span className={imgEntries.length > 0 ? "font-medium text-emerald-700" : ""}>
                                已出图 {imgEntries.length}/{item.plan.shots.length}
                              </span>
                              {item.lastVideoPath && (
                                <span className="font-medium text-[#FF7545]">已出成片</span>
                              )}
                              <span>{timeStr}</span>
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => { void deleteCreatorFlowDraft(item.id).then(setDrafts); }}
                          className="p-1 text-[#9AA0AC] hover:text-rose-600"
                          title="删除草稿"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 状态提示条 */}
          {statusNote && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#EAE6DF] bg-white/90 px-4 py-2 text-[12px] text-[#525866]">
              <span>{statusNote}</span>
              <button type="button" onClick={() => setStatusNote("")} className="text-[#9AA0AC] hover:text-[#17191D]">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* 主工作区：左 62% 创作流 + 右 38% 实时预览与交付（1:1 对齐设计图） */}
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_350px] xl:grid-cols-[minmax(0,1fr)_385px]">
            {/* 左侧创作流 */}
            <div className="min-w-0 space-y-5">
              {/* 卡片 ①：选题与视觉风格锁定 */}
              <section className="rounded-[20px] border border-[#E9E6E0] bg-white p-5 shadow-[0_2px_12px_rgba(23,25,29,0.025)]">
                <div className="mb-3.5 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="grid h-5 w-5 place-items-center rounded-full bg-[#FF7545] text-[11px] font-bold text-white">
                      1
                    </span>
                    <h2 className="text-[15px] font-bold text-[#17191D]">选题与视觉风格锁定</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingTopic((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[12px] font-medium text-[#777B83] hover:text-[#17191D]"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>{editingTopic ? "收起编辑" : "编辑选题"}</span>
                  </button>
                </div>

                {/* AI 导演选择器（从 100+ Skill 沉淀的 5 位专精导演） */}
                <div className="mb-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-[#17191D]">
                      选择 AI 导演（沉淀自 100+ Skill）
                    </span>
                    <span className="text-[11px] text-[#8C93A4]">
                      当前：{activeDirector.name} · 融合 {activeDirector.distilledFrom.slice(0, 3).join(" / ")}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {AI_DIRECTORS.map((dir) => {
                      const selected = dir.id === directorId;
                      return (
                        <button
                          key={dir.id}
                          type="button"
                          onClick={() => handleSelectDirector(dir.id)}
                          className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition-all ${
                            selected
                              ? "border-[#FF7545] bg-[#FFF5F0] shadow-[0_2px_10px_rgba(255,117,69,0.12)]"
                              : "border-[#EAE6DF] bg-[#FAF9F6] hover:border-[#D7D1C7] hover:bg-white"
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-1">
                            <span className="truncate text-[12px] font-bold text-[#17191D]">{dir.name}</span>
                            {dir.preferFirstShotI2V && (
                              <span className="shrink-0 rounded bg-emerald-600/10 px-1 py-0.5 text-[9px] font-semibold text-emerald-700">
                                I2V
                              </span>
                            )}
                          </div>
                          <span className="mt-0.5 text-[10px] font-medium text-[#FF7545]">{dir.badge}</span>
                          <span className="mt-1 line-clamp-2 text-[10px] leading-snug text-[#777B83]">
                            {dir.tagline}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 柔和暖橙选题卡片 */}
                <div className="rounded-2xl bg-[#FFF4EE] px-4 py-3.5">
                  {editingTopic ? (
                    <div className="space-y-2.5">
                      <input
                        value={topic}
                        onChange={(e) => setTopic(e.target.value)}
                        placeholder="输入短视频选题标题…"
                        className="h-9 w-full rounded-xl border border-[#FFD8C7] bg-white px-3 text-[13px] font-medium text-[#17191D] outline-none focus:border-[#FF7545]"
                      />
                      <textarea
                        rows={2}
                        value={topicSummary}
                        onChange={(e) => setTopicSummary(e.target.value)}
                        placeholder="补充切入角度、痛点或前 3 秒钩子…"
                        className="w-full rounded-xl border border-[#FFD8C7] bg-white px-3 py-2 text-[12px] text-[#525866] outline-none focus:border-[#FF7545]"
                      />
                    </div>
                  ) : (
                    <div className="flex items-start gap-2.5">
                      <span
                        className={`mt-0.5 inline-flex h-5 shrink-0 items-center rounded-md px-1.5 text-[10px] font-bold text-white ${
                          primaryPlatform === "douyin" ? "bg-[#17191D]" : "bg-[#FF2442]"
                        }`}
                      >
                        {primaryPlatform === "douyin" ? "抖音" : "小红书"}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-[14px] font-semibold leading-snug text-[#17191D]">
                          {topic || "点击右上角「编辑选题」输入你的短视频主题"}
                        </div>
                        {topicSummary && (
                          <div className="mt-1 line-clamp-2 text-[12px] text-[#777B83]">{topicSummary}</div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* 平台选择 + 首图风格锚定开关 */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span className="text-[12px] font-medium text-[#777B83]">平台选择</span>
                    {(
                      [
                        ["douyin", "抖音", "9:16"],
                        ["xhs", "小红书", "3:4"],
                      ] as const
                    ).map(([pid, label, ratio]) => {
                      const activePlat = primaryPlatform === pid;
                      return (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => {
                            setPrimaryPlatform(pid);
                            setSubtitlePreset(pid === "xhs" ? "xhs" : "douyin");
                          }}
                          className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-[12.5px] font-medium transition-colors ${
                            activePlat
                              ? "border-[#FF7545] bg-[#FFF8F4] text-[#17191D]"
                              : "border-[#E9E6E0] bg-white text-[#525866] hover:border-[#D5D0C7]"
                          }`}
                        >
                          <span
                            className={`inline-block h-2 w-2 rounded-full ${
                              pid === "douyin" ? "bg-[#17191D]" : "bg-[#FF2442]"
                            }`}
                          />
                          <span>{label}</span>
                          <span className="font-mono text-[11px] text-[#8C93A4]">{ratio}</span>
                        </button>
                      );
                    })}
                  </div>

                  <label className="flex cursor-pointer items-center gap-2.5 text-[12.5px] font-medium text-[#17191D]">
                    <span>首图风格锚定</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={anchorFirstImage}
                      onClick={() => setAnchorFirstImage((prev) => !prev)}
                      className={`relative h-6 w-11 rounded-full transition-colors ${
                        anchorFirstImage ? "bg-[#FF7545]" : "bg-[#DCD8D0]"
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${
                          anchorFirstImage ? "left-[22px]" : "left-0.5"
                        }`}
                      />
                    </button>
                  </label>
                </div>

                {/* 目标时长挡位（默认 30-45s 爆款标准，支持 15-20s / 30-45s / 45-60s） */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-[12px] font-medium text-[#777B83]">目标时长</span>
                  {VIDEO_DURATION_TIERS.map((tier) => {
                    const activeTier = tier.id === durationTier;
                    return (
                      <button
                        key={tier.id}
                        type="button"
                        onClick={() => {
                          setDurationTier(tier.id);
                          setStatusNote(
                            `已切换目标时长「${tier.rangeLabel} ${tier.label}」（自动拆解 ${tier.shotCount} 镜），点击「AI 拆解爆款分镜」立即按新时长重拆。`,
                          );
                        }}
                        className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-3 text-[12px] font-medium transition-colors ${
                          activeTier
                            ? "border-[#FF7545] bg-[#FFF8F4] text-[#17191D]"
                            : "border-[#E9E6E0] bg-white text-[#525866] hover:border-[#D5D0C7]"
                        }`}
                      >
                        <Clock className={`h-3.5 w-3.5 ${activeTier ? "text-[#FF7545]" : "text-[#8C93A4]"}`} />
                        <span>{tier.rangeLabel}</span>
                        <span className="text-[11px] text-[#8C93A4]">{tier.label} · {tier.shotCount}镜</span>
                      </button>
                    );
                  })}
                </div>

                {/* 视觉风格包横向缩略图条 */}
                <div className="mt-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[#17191D]">视觉风格包</span>
                    <span className="text-[11px] text-[#8C93A4]">已锁定：{stylePack.profile.colorPalette}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6">
                    {visibleStylePacks.map((pack) => {
                      const activePack = pack.id === stylePackId;
                      return (
                        <button
                          key={pack.id}
                          type="button"
                          onClick={() => handleSelectStylePack(pack.id)}
                          className="group flex flex-col items-center text-center"
                        >
                          <div
                            className={`relative aspect-square w-full overflow-hidden rounded-[14px] border-2 transition-all ${
                              activePack
                                ? "border-[#FF7545] shadow-[0_4px_14px_rgba(255,117,69,0.22)]"
                                : "border-transparent ring-1 ring-[#E9E6E0] group-hover:ring-[#C9C4BA]"
                            }`}
                          >
                            <img src={pack.coverUrl} alt={pack.shortName} className="h-full w-full object-cover" />
                            {activePack && (
                              <span className="absolute bottom-1.5 right-1.5 grid h-5 w-5 place-items-center rounded-full bg-[#FF7545] text-white shadow">
                                <Check className="h-3 w-3" strokeWidth={3} />
                              </span>
                            )}
                          </div>
                          <span
                            className={`mt-1.5 text-[11.5px] ${
                              activePack ? "font-semibold text-[#FF7545]" : "text-[#525866]"
                            }`}
                          >
                            {pack.shortName}
                          </span>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      onClick={() => setShowAllStyles((prev) => !prev)}
                      className="flex flex-col items-center text-center"
                    >
                      <div className="grid aspect-square w-full place-items-center rounded-[14px] border border-dashed border-[#D8D3C9] bg-[#FAF8F4] text-[#777B83] transition-colors hover:border-[#17191D]/40 hover:text-[#17191D]">
                        <LayoutGrid className="h-5 w-5" />
                      </div>
                      <span className="mt-1.5 text-[11.5px] text-[#777B83]">
                        {showAllStyles ? "收起风格" : "更多风格"}
                      </span>
                    </button>
                  </div>
                </div>

                {/* 主角锁定 + AI 拆解爆款分镜 */}
                <div className="mt-4 flex flex-wrap items-end gap-3">
                  <div className="min-w-[220px] flex-1">
                    <label className="mb-1 block text-[12px] font-semibold text-[#17191D]">主角锁定</label>
                    <input
                      value={subjectLock}
                      onChange={(e) => setSubjectLock(e.target.value)}
                      placeholder="如：28岁短发职场女生穿米色针织衫、干净桌面…"
                      className="h-10 w-full rounded-xl border border-[#E9E6E0] bg-[#FAF8F4] px-3.5 text-[12.5px] text-[#17191D] placeholder:text-[#9AA0AC] outline-none focus:border-[#17191D] focus:bg-white"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={planning}
                    onClick={() => { void handleGeneratePlan(); }}
                    className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-[#FFF0E8] px-4 text-[13px] font-semibold text-[#17191D] ring-1 ring-[#FFD9C7] transition-colors hover:bg-[#FFE4D6] disabled:opacity-55"
                  >
                    {planning ? <Loader2 className="h-4 w-4 animate-spin text-[#FF7545]" /> : <Sparkles className="h-4 w-4 text-[#FF7545]" />}
                    <span>{planning ? (planningStage || "采编中…") : "AI 采编并拆镜"}</span>
                    {!planning && <ArrowRight className="h-3.5 w-3.5 text-[#FF7545]" />}
                  </button>
                </div>
              </section>

              {/* 卡片 ②：分镜台本与批量出图 */}
              <section className="rounded-[20px] border border-[#E9E6E0] bg-white p-5 shadow-[0_2px_12px_rgba(23,25,29,0.025)]">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2">
                    <span className="grid h-5 w-5 place-items-center rounded-full bg-[#FF7545] text-[11px] font-bold text-white">
                      2
                    </span>
                    <h2 className="text-[15px] font-bold text-[#17191D]">分镜台本与批量出图</h2>
                  </div>

                  {plan && (
                    <div className="flex flex-wrap items-center gap-2">
                      {/* 3 选 1 爆款标题下拉 */}
                      <select
                        aria-label="选择爆款标题"
                        value={plan.selectedTitleIndex}
                        onChange={(e) => setPlan({ ...plan, selectedTitleIndex: Number(e.target.value) })}
                        className="h-9 max-w-[260px] truncate rounded-xl border border-[#E9E6E0] bg-[#FAF8F4] px-2.5 text-[12px] font-medium text-[#17191D] outline-none"
                      >
                        {plan.titles.map((t, idx) => (
                          <option key={idx} value={idx}>
                            爆款标题 {idx + 1}：{t}
                          </option>
                        ))}
                      </select>

                      {generatingBatch ? (
                        <button
                          type="button"
                          onClick={() => {
                            cancelBatchRef.current = true;
                            const jid = activeJobIdRef.current;
                            if (jid) void cancelJob(jid);
                            setGeneratingBatch(false);
                            setBatchProgress(null);
                            setStatusNote("已取消出图任务。");
                          }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 text-[12px] font-medium text-white hover:bg-rose-700"
                        >
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          取消出图 ({batchProgress?.done ?? 0}/{batchProgress?.total ?? plan.shots.length})
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => { void handleBatchGenerateImages(); }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#17191D] px-3.5 text-[12px] font-medium text-white hover:opacity-90"
                        >
                          <ImageIcon className="h-3.5 w-3.5" />
                          <span>
                            {readyImagePaths.length >= plan.shots.length
                              ? `全部出图已完成 (${readyImagePaths.length}/${plan.shots.length})`
                              : readyImagePaths.length > 0
                                ? `继续补全剩余出图 (${readyImagePaths.length}/${plan.shots.length})`
                                : "一键批量锁风格出图"}
                          </span>
                        </button>
                      )}

                      {animatingBatch ? (
                        <button
                          type="button"
                          onClick={() => {
                            cancelI2vRef.current = true;
                            setStatusNote("正在停止后续镜头的图生视频任务（当前渲染中的镜头完成后停止）…");
                          }}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 text-[12px] font-medium text-white hover:bg-rose-700"
                        >
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          停止转真视频 ({i2vProgress?.done ?? 0}/{i2vProgress?.total ?? plan.shots.length})
                        </button>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          {readyVideoCount > 0 ? (
                            <button
                              type="button"
                              onClick={handleClearAllShotVideos}
                              title="清除低清免费 I2V 片段，改用 1080p 高清杂志动态图文合成（0成本、无糊帧）"
                              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 text-[12px] font-medium text-amber-800 hover:bg-amber-100"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              <span>切回高清动态图文（清 {readyVideoCount} 镜 I2V）</span>
                            </button>
                          ) : (
                            <span
                              title="0 成本高清杂志动态图文模式：3.5–4.5s 快切 + 电影暗角 + 剪映逐句短字幕，无需付费视频 API"
                              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 text-[11.5px] font-medium text-emerald-700"
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              <span>0成本高清杂志动态图文</span>
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={readyImagePaths.length === 0 || generatingBatch}
                            onClick={() => { void handleBatchAnimateVideos("key"); }}
                            title="可选：如果你在模型中心配置了高质量视频模型，可点此为首/中/尾 3 个关键镜生成真动态 I2V"
                            className="inline-flex h-9 items-center gap-1 rounded-xl border border-[#E9E6E0] bg-[#FAF8F4] px-2.5 text-[11.5px] font-medium text-[#525866] hover:border-[#17191D] hover:text-[#17191D] disabled:opacity-45"
                          >
                            <Film className="h-3.5 w-3.5" />
                            <span>可选 I2V</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {!plan ? (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#E5E2DB] bg-[#FAF8F4] px-6 py-12 text-center">
                    <Sparkles className="h-7 w-7 text-[#FF7545]" />
                    <div className="mt-2 text-[14px] font-semibold text-[#17191D]">准备就绪，等待生成分镜台本</div>
                    <p className="mt-1 text-[12px] text-[#777B83]">
                      点击上方「AI 拆解爆款分镜 →」，将自动生成 3 个候选标题、前 3 秒钩子与可编辑分镜列表。
                    </p>
                  </div>
                ) : (
                  <>
                    {/* 清爽 2 步切换：先专注审稿定稿，再专注分镜与连镜出图 */}
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#EFECE6] pb-2.5">
                      <div className="inline-flex rounded-xl bg-[#F5F2EC] p-1 text-[12px]">
                        <button
                          type="button"
                          onClick={() => setStudioStepTab("script")}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition-colors ${
                            studioStepTab === "script"
                              ? "bg-white text-[#17191D] shadow-xs"
                              : "text-[#525866] hover:text-[#17191D]"
                          }`}
                        >
                          <span>① 审校定稿</span>
                          {blockedReason && (
                            <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => setStudioStepTab("shots")}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1 font-medium transition-colors ${
                            studioStepTab === "shots"
                              ? "bg-white text-[#17191D] shadow-xs"
                              : "text-[#525866] hover:text-[#17191D]"
                          }`}
                        >
                          <span>② 分镜与出图 ({plan.shots.length} 镜)</span>
                        </button>
                      </div>

                      {studioStepTab === "shots" && (
                        <div className="inline-flex rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setStoryboardViewMode("list")}
                            className={`rounded-md px-2.5 py-0.5 font-medium transition-colors ${
                              storyboardViewMode === "list"
                                ? "bg-[#17191D] text-white"
                                : "text-[#525866] hover:text-[#17191D]"
                            }`}
                          >
                            列表视图
                          </button>
                          <button
                            type="button"
                            onClick={() => setStoryboardViewMode("canvas")}
                            className={`rounded-md px-2.5 py-0.5 font-medium transition-colors ${
                              storyboardViewMode === "canvas"
                                ? "bg-[#17191D] text-white"
                                : "text-[#525866] hover:text-[#17191D]"
                            }`}
                          >
                            连镜视图
                          </button>
                        </div>
                      )}
                    </div>

                    {studioStepTab === "script" ? (
                    <ScriptDiffReviewPanel
                      researchFacts={plan.researchFacts ?? []}
                      rawArticle={plan.rawArticleDraft ?? plan.articleDraft ?? ""}
                      articleDraft={
                        plan.articleDraft ?? plan.shots.map((s) => s.caption.replace(/[【】]/g, "")).join(" ")
                      }
                      deslopEngine={plan.deslopEngine}
                      deslopping={desloppingArticle}
                      healing={healingArticle}
                      resplitting={resplittingArticle}
                      planning={planning}
                      blockedReason={blockedReason}
                      extraForbiddenWords={channelRules.forbiddenWords}
                      checkpoints={checkpoints}
                      onSaveCheckpoint={() => {
                        setCheckpoints((prev) =>
                          appendCheckpoint(
                            prev,
                            createCheckpoint({ plan, stage: adeStage, trigger: "manual_save" }),
                          ),
                        );
                        setStatusNote("已保存当前文稿与分镜快照，可随时一键回滚。");
                      }}
                      onRestoreCheckpoint={(cp) => {
                        setCheckpoints((prev) =>
                          appendCheckpoint(
                            prev,
                            createCheckpoint({ plan, stage: adeStage, trigger: "before_restore" }),
                          ),
                        );
                        setPlan(restoreCheckpointToPlan(plan, cp));
                        setAdeStage(cp.stage);
                        setBlockedReason(null);
                        setStatusNote(`已回滚到快照「${cp.label}」（回滚前版本已自动备份）。`);
                      }}
                      onChangeArticle={(val) => {
                        setPlan({ ...plan, articleDraft: val });
                        if (blockedReason) setBlockedReason(null);
                      }}
                      onRunDeslop={() => { void handleDeslopArticle(); }}
                      onRunCriticHeal={() => { void handleRunCriticHeal(); }}
                      onApproveAndSplit={() => { void handleResplitFromArticle(); }}
                    />
                    ) : (
                    <>
                    <AssetBibleBar
                      assets={assetBible}
                      onChangeAssets={setAssetBible}
                      onAutoExtract={() => {
                        const extracted = extractInitialAssetBible({ plan, subjectLock });
                        setAssetBible(extracted);
                        setStatusNote(`已自动提取 ${extracted.length} 张连镜资产卡（角色/场景/道具），可上传商品图或切换「连镜视图」按镜绑定。`);
                      }}
                    />

                    {storyboardViewMode === "canvas" ? (
                      <ShotCanvasGraphView
                        shots={plan.shots}
                        shotImageMap={Object.fromEntries(
                          Object.entries(shotMedia).map(([sid, st]) => [sid, st?.imagePath]),
                        )}
                        shotRunningMap={Object.fromEntries(
                          Object.entries(shotMedia).map(([sid, st]) => [sid, st?.status === "running"]),
                        )}
                        assetBible={assetBible}
                        shotBindings={shotBindings}
                        fallbackAnchorPath={anchorImagePath}
                        anchorFirstImage={anchorFirstImage}
                        activeShotIndex={activeShotIndex}
                        onSelectShot={setActiveShotIndex}
                        onUpdateBinding={(shotId, next) =>
                          setShotBindings((prev) => ({ ...prev, [shotId]: next }))
                        }
                        onGenerateShot={(shot, idx) => {
                          void generateSingleShot(shot, idx, plan.shots.length);
                        }}
                        onRunCanvasCommand={(cmd) => {
                          const res = applyCanvasAgentCommand(cmd, {
                            shots: plan.shots,
                            assetBible,
                            shotBindings,
                          });
                          if (res.matched) {
                            setCheckpoints((prev) =>
                              appendCheckpoint(
                                prev,
                                createCheckpoint({
                                  plan,
                                  stage: adeStage,
                                  trigger: "manual_save",
                                  label: `指令前快照（${cmd.slice(0, 12)}）`,
                                }),
                              ),
                            );
                            setPlan({ ...plan, shots: res.shots });
                            setShotBindings(res.shotBindings);
                            setTraceEvents((prev) =>
                              appendTraceEvent(
                                prev,
                                createTraceEvent({
                                  phase: "画布指令执行",
                                  slot: "system",
                                  providerId: "canvas-agent",
                                  status: "ok",
                                  durationMs: 2,
                                  summary: res.summary,
                                }),
                              ),
                            );
                          }
                          setStatusNote(res.summary);
                        }}
                      />
                    ) : (
                    <div className="space-y-2.5">
                    {plan.shots.map((shot, idx) => {
                      const media = shotMedia[shot.id];
                      const isActive = idx === activeShotIndex;
                      const isExpanded = expandedShotId === shot.id;
                      const isAnchor = Boolean(media?.imagePath && anchorImagePath === media.imagePath);

                      return (
                        <div
                          key={shot.id}
                          draggable
                          onDragStart={() => setDraggedShotId(shot.id)}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={() => {
                            if (draggedShotId) reorderShots(draggedShotId, shot.id);
                            setDraggedShotId(null);
                          }}
                          onClick={() => {
                            setActiveShotIndex(idx);
                            const slot = sceneTimeline[idx];
                            if (slot) {
                              setPreviewElapsed(slot.start);
                              if (audioRef.current && Number.isFinite(audioRef.current.duration)) {
                                try {
                                  audioRef.current.currentTime = Math.min(slot.start, audioRef.current.duration);
                                } catch {
                                  // ignore seek before metadata
                                }
                              }
                            }
                          }}
                          className={`rounded-2xl border p-3 transition-all ${
                            isActive
                              ? "border-[#FF7545]/60 bg-[#FFFBF8] shadow-[0_2px_10px_rgba(255,117,69,0.08)]"
                              : "border-[#EFECE6] bg-white hover:border-[#DDD8CE]"
                          }`}
                        >
                          {/* 紧凑单行主视图（1:1 对齐设计图） */}
                          <div className="flex items-center gap-3">
                            <div className="flex shrink-0 items-center gap-1 text-[#9AA0AC]" title="拖拽调整分镜顺序">
                              <GripVertical className="h-3.5 w-3.5 cursor-grab" />
                              <span
                                className={`grid h-5 w-5 place-items-center rounded-full text-[11px] font-semibold ${
                                  isActive ? "bg-[#FF7545] text-white" : "bg-[#F3F1EC] text-[#525866]"
                                }`}
                              >
                                {idx + 1}
                              </span>
                            </div>

                            {/* 左侧缩略图 */}
                            <div className="relative h-[48px] w-[68px] shrink-0 overflow-hidden rounded-[9px] bg-[#F3F1EC] ring-1 ring-black/[0.05]">
                              {media?.imagePath ? (
                                <img
                                  src={saiosAssetUrl(media.imagePath)}
                                  alt={`分镜 ${idx + 1}`}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <img
                                  src={stylePack.coverUrl}
                                  alt=""
                                  className="h-full w-full object-cover opacity-35 grayscale-[30%]"
                                />
                              )}
                              {media?.status === "running" && (
                                <div className="absolute inset-0 grid place-items-center bg-black/45">
                                  <Loader2 className="h-4 w-4 animate-spin text-white" />
                                </div>
                              )}
                              {shot.shotScale && SHOT_SCALE_META[shot.shotScale] && (
                                <span
                                  className={`absolute left-0.5 top-0.5 rounded px-1 text-[8px] font-semibold text-white ${
                                    shot.shotScale === "character-close" ? "bg-[#FF7545]/90" : "bg-[#17191D]/75"
                                  }`}
                                >
                                  {SHOT_SCALE_META[shot.shotScale].label}
                                </span>
                              )}
                              {isAnchor && (
                                <span className="absolute bottom-0.5 left-0.5 rounded bg-[#FF7545] px-1 text-[8px] font-bold text-white">
                                  锚点
                                </span>
                              )}
                              {media?.videoPath && (
                                <span className="absolute right-0.5 top-0.5 rounded bg-emerald-600 px-1 text-[8px] font-bold text-white">
                                  动态
                                </span>
                              )}
                            </div>

                            {/* 中间口播字幕（关键词橙色高亮） */}
                            <div className="min-w-0 flex-1">
                              <div className="line-clamp-2 text-[13px] leading-snug text-[#17191D]">
                                {renderHighlightedCaption(shot.caption)}
                              </div>
                              {(media?.error || media?.videoError) && (
                                <div className="mt-0.5 truncate text-[10px] text-rose-600">{media.videoError || media.error}</div>
                              )}
                            </div>

                            {/* 右侧紧凑控件：时长 + 运镜 + 重绘 + 编辑 */}
                            <div
                              className="flex shrink-0 items-center gap-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <label className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#F7F5F1] px-2 text-[11.5px] text-[#525866]">
                                <Clock className="h-3 w-3 text-[#8C93A4]" />
                                <input
                                  type="number"
                                  step="0.2"
                                  min="0.8"
                                  max="12"
                                  value={shot.durationSec}
                                  onChange={(e) => updateShot(shot.id, { durationSec: Number(e.target.value) || 2.2 })}
                                  className="w-9 bg-transparent text-center font-mono text-[#17191D] outline-none"
                                />
                                <span>s</span>
                              </label>

                              <select
                                aria-label="运镜方式"
                                value={shot.motion}
                                onChange={(e) => updateShot(shot.id, { motion: e.target.value as VideoMotion })}
                                className="h-8 rounded-lg border border-[#E9E6E0] bg-white px-2 text-[11.5px] text-[#17191D] outline-none"
                              >
                                {MOTION_OPTIONS.map((opt) => (
                                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                                ))}
                              </select>

                              <button
                                type="button"
                                disabled={!media?.imagePath || media?.videoStatus === "running"}
                                onClick={() => { void handleAnimateShotVideo(shot, idx); }}
                                title={media?.videoPath ? "重新生成本镜真动态视频（I2V）" : "将该静图转为真动态视频（I2V，去 PPT 感）"}
                                className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors disabled:opacity-40 ${
                                  media?.videoPath
                                    ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                                    : "border-[#E9E6E0] bg-white text-[#17191D] hover:border-[#FF7545]/50 hover:text-[#FF7545]"
                                }`}
                              >
                                <Film className={`h-3 w-3 ${media?.videoStatus === "running" ? "animate-pulse" : ""}`} />
                                {media?.videoStatus === "running" ? "渲染中" : media?.videoPath ? "已动态" : "转真视频"}
                              </button>

                              <button
                                type="button"
                                disabled={media?.status === "running"}
                                onClick={() => { void generateSingleShot(shot, idx, plan.shots.length); }}
                                title="单镜重绘（保留历史版本）"
                                className="grid h-8 w-8 place-items-center rounded-lg text-[#777B83] hover:bg-[#F3F1EC] hover:text-[#17191D] disabled:opacity-45"
                              >
                                <RefreshCw className={`h-3.5 w-3.5 ${media?.status === "running" ? "animate-spin" : ""}`} />
                              </button>

                              <button
                                type="button"
                                onClick={() => setExpandedShotId(isExpanded ? null : shot.id)}
                                title="展开编辑字幕与画面描述"
                                className={`grid h-8 w-8 place-items-center rounded-lg transition-colors ${
                                  isExpanded
                                    ? "bg-[#17191D] text-white"
                                    : "text-[#777B83] hover:bg-[#F3F1EC] hover:text-[#17191D]"
                                }`}
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* 展开的内联编辑区（不占平时版面） */}
                          {isExpanded && (
                            <div
                              className="mt-3 space-y-2.5 border-t border-[#EFECE6] pt-3"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div>
                                <label className="mb-1 block text-[11px] text-[#777B83]">
                                  口播字幕（用【关键词】包住重点词自动高亮）
                                </label>
                                <input
                                  value={shot.caption}
                                  onChange={(e) => updateShot(shot.id, { caption: e.target.value })}
                                  className="h-9 w-full rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-3 text-[12.5px] outline-none focus:border-[#17191D] focus:bg-white"
                                />
                              </div>
                              <div>
                                <label className="mb-1 block text-[11px] text-[#777B83]">
                                  画面描述 / 生图提示词（系统自动叠加已锁定的「{stylePack.shortName}」风格）
                                </label>
                                <textarea
                                  rows={2}
                                  value={shot.visualPrompt}
                                  onChange={(e) => updateShot(shot.id, { visualPrompt: e.target.value })}
                                  className="w-full rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-3 py-1.5 text-[12px] outline-none focus:border-[#17191D] focus:bg-white"
                                />
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                {media?.versions && media.versions.length > 1 ? (
                                  <div className="flex items-center gap-1.5 text-[11px] text-[#777B83]">
                                    <span>历史版本：</span>
                                    {media.versions.map((ver, vi) => (
                                      <button
                                        key={ver}
                                        type="button"
                                        onClick={() =>
                                          setShotMedia((prev) => ({
                                            ...prev,
                                            [shot.id]: { ...prev[shot.id], imagePath: ver },
                                          }))
                                        }
                                        className={`rounded px-1.5 py-0.5 font-mono ${
                                          media.imagePath === ver
                                            ? "bg-[#17191D] text-white"
                                            : "bg-[#F3F1EC] text-[#525866]"
                                        }`}
                                      >
                                        v{vi + 1}
                                      </button>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-[#9AA0AC]">拖拽左侧圆点可调整分镜顺序</span>
                                )}
                                <div className="flex items-center gap-2">
                                  {media?.imagePath && !isAnchor && (
                                    <button
                                      type="button"
                                      onClick={() => setAnchorImagePath(media.imagePath ?? null)}
                                      className="rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11px] text-[#525866] hover:text-[#17191D]"
                                    >
                                      设为风格锚点
                                    </button>
                                  )}
                                  {plan.shots.length > 2 && (
                                    <button
                                      type="button"
                                      onClick={() => removeShot(shot.id)}
                                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-rose-600 hover:bg-rose-50"
                                    >
                                      <Trash2 className="h-3 w-3" /> 删除此镜
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    </div>
                    )}

                    <div className="flex items-center justify-between pt-1">
                      <button
                        type="button"
                        disabled={plan.shots.length >= 12}
                        onClick={addShot}
                        className="inline-flex items-center gap-1 rounded-xl border border-dashed border-[#D8D3C9] px-3 py-1.5 text-[12px] text-[#525866] hover:border-[#17191D] hover:text-[#17191D] disabled:opacity-45"
                      >
                        <Plus className="h-3.5 w-3.5" /> 新增一个分镜
                      </button>
                      <span className="text-[11.5px] text-[#8C93A4]">
                        预计总时长 {totalPreviewDuration.toFixed(1)}s · 已出图 {readyImagePaths.length}/{plan.shots.length} · 真视频 {readyVideoCount}/{plan.shots.length}
                      </span>
                    </div>
                    </>
                    )}
                  </>
                )}
              </section>
            </div>

            {/* 右侧固定面板：实时竖屏预览 + 爆款预检 + 违禁词 + 配音 + 成片交付 */}
            <aside className="rounded-[20px] border border-[#E9E6E0] bg-white p-4 shadow-[0_2px_12px_rgba(23,25,29,0.025)] xl:sticky xl:top-5">
              {/* 竖屏 / 3:4 实时视频预览框 */}
              {videoResult?.path && (
                <div className="mb-2.5 flex items-center justify-center gap-1 rounded-xl bg-[#F5F2EC] p-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setPreviewMode("rendered")}
                    className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                      previewMode === "rendered" ? "bg-white text-[#17191D] shadow-xs" : "text-[#777B83] hover:text-[#17191D]"
                    }`}
                  >
                    成片回放
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode("storyboard")}
                    className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                      previewMode === "storyboard" ? "bg-white text-[#17191D] shadow-xs" : "text-[#777B83] hover:text-[#17191D]"
                    }`}
                  >
                    分镜预览
                  </button>
                </div>
              )}
              <div className="flex justify-center">
                <div
                  className={`relative w-full max-w-[224px] overflow-hidden rounded-[20px] bg-[#14161C] shadow-[0_12px_32px_rgba(23,25,29,0.16)] ${
                    primaryPlatform === "xhs" ? "aspect-[3/4]" : "aspect-[9/16]"
                  }`}
                >
                  {videoResult?.path && previewMode === "rendered" ? (
                    <video
                      src={saiosAssetUrl(videoResult.path)}
                      controls
                      playsInline
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <>
                      <img
                        src={activeShotImage ? saiosAssetUrl(activeShotImage) : stylePack.coverUrl}
                        alt="预览画面"
                        className="h-full w-full object-cover transition-all duration-300"
                      />
                      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/40 via-transparent to-black/70" />

                      {/* 前 3 秒钩子顶栏预览 */}
                      {showHookOverlay && plan?.hookText && (
                        <div className="absolute inset-x-3 top-6 rounded-xl bg-[#17191D]/82 px-3 py-2 text-center text-[13px] font-bold leading-snug text-white shadow-lg backdrop-blur-sm">
                          {renderHighlightedCaption(plan.hookText, "text-[#FFE100]")}
                        </div>
                      )}

                      {/* 底部安全区高亮字幕预览 */}
                      <div
                        className={`absolute inset-x-3 text-center ${
                          primaryPlatform === "douyin" ? "bottom-14" : "bottom-12"
                        }`}
                      >
                        <div
                          className={`inline-block rounded-lg px-2.5 py-1 text-[14px] font-bold leading-snug text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)] ${
                            subtitlePreset === "xhs" ? "bg-black/65" : ""
                          }`}
                        >
                          {activeShot
                            ? renderHighlightedCaption(activeShot.caption, "text-[#FFE100]")
                            : "点击「AI 拆解爆款分镜」预览字幕效果"}
                        </div>
                      </div>

                      {/* 底部播放控制条 */}
                      <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 to-transparent px-3 py-2.5 text-[11px] text-white">
                        <button
                          type="button"
                          disabled={!plan}
                          onClick={() => setIsPlayingPreview((prev) => !prev)}
                          className="inline-flex items-center gap-1.5 font-mono disabled:opacity-50"
                        >
                          {isPlayingPreview ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                          <span>
                            {formatTimeSec(previewElapsed)} / {formatTimeSec(totalPreviewDuration)}
                          </span>
                        </button>
                        <span className="rounded bg-white/15 px-1.5 py-0.5 text-[10px]">
                          {primaryPlatform === "douyin" ? "9:16 预览" : "3:4 预览"}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* 紧凑双栏：爆款预检（真实计算） + AI 内容风险检查 */}
              <div className="mt-4 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!viralReport}
                  onClick={() => setQualityPanelOpen((prev) => !prev)}
                  className="rounded-xl border border-[#EFECE6] bg-[#FAF8F4] p-2.5 text-left transition-colors hover:border-[#DDD7CC] disabled:opacity-60"
                >
                  <div className="flex items-center gap-1 text-[12px] font-semibold text-[#17191D]">
                    <Trophy className="h-3.5 w-3.5 text-[#FF7545]" />
                    <span>
                      {viralReport ? `爆款预检 ${viralReport.totalScore} 分 · ${viralReport.grade}级` : "爆款预检待生成"}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#E9E6E0]">
                    <div
                      className="h-full rounded-full bg-[#FF7545] transition-all"
                      style={{ width: `${viralReport?.totalScore ?? 0}%` }}
                    />
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!complianceReport}
                  onClick={() => setCompliancePanelOpen((prev) => !prev)}
                  className={`rounded-xl border p-2.5 text-left transition-colors disabled:opacity-60 ${
                    complianceReport && !complianceReport.clean
                      ? "border-rose-200 bg-rose-50/60"
                      : "border-[#EFECE6] bg-[#FAF8F4] hover:border-[#DDD7CC]"
                  }`}
                >
                  <div className="flex items-center gap-1 text-[12px] font-semibold text-[#17191D]">
                    {complianceReport && !complianceReport.clean ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-rose-600" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    )}
                    <span>
                      {!complianceReport
                        ? "内容风险待检"
                        : complianceReport.clean
                          ? "未发现明显风险"
                          : `发现 ${complianceReport.totalIssues} 处风险词`}
                    </span>
                  </div>
                  <div className="mt-1 text-[10.5px] text-[#777B83]">
                    {!complianceReport
                      ? "生成分镜后自动检测"
                      : complianceReport.clean
                        ? "AI 内容风险检查通过"
                        : "点击查看并一键替换"}
                  </div>
                </button>
              </div>

              {/* 可展开：5 维爆款预检明细 */}
              {qualityPanelOpen && viralReport && (
                <div className="mt-2.5 rounded-xl border border-[#EFECE6] bg-[#FAF8F4] p-3 text-[11px]">
                  <div className="space-y-1.5">
                    {viralReport.dimensions.map((d) => (
                      <div key={d.key} className="flex items-center gap-2">
                        <span className="w-24 shrink-0 text-[#525866]">{d.label}</span>
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#E9E6E0]">
                          <div
                            className="h-full rounded-full bg-[#FF7545]"
                            style={{ width: `${Math.round((d.score / d.maxScore) * 100)}%` }}
                          />
                        </div>
                        <span className="w-8 text-right font-mono text-[#17191D]">{d.score}/{d.maxScore}</span>
                      </div>
                    ))}
                  </div>
                  {viralReport.tips.length > 0 && (
                    <ul className="mt-2 space-y-0.5 border-t border-[#E9E6E0] pt-2 text-[#777B83]">
                      {viralReport.tips.map((t, i) => <li key={i}>• {t}</li>)}
                    </ul>
                  )}
                </div>
              )}

              {/* 可展开：违禁词详情 + 一键全替换 + 撤销 */}
              {compliancePanelOpen && complianceReport && plan && (
                <div className="mt-2.5 rounded-xl border border-[#EFECE6] bg-[#FAF8F4] p-3 text-[11px]">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-semibold text-[#17191D]">内容风险检查明细</span>
                    <div className="flex items-center gap-1.5">
                      {undoCompliancePlan && (
                        <button
                          type="button"
                          onClick={() => {
                            setPlan(undoCompliancePlan);
                            setUndoCompliancePlan(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-[#E5E2DB] bg-white px-2 py-0.5 text-[10px] text-[#525866]"
                        >
                          <RotateCcw className="h-3 w-3" /> 撤销替换
                        </button>
                      )}
                      {!complianceReport.clean && (
                        <button
                          type="button"
                          onClick={() => {
                            setUndoCompliancePlan(plan);
                            setPlan(replaceAllComplianceIssues(plan, complianceReport.issues));
                          }}
                          className="rounded-md bg-[#FF7545] px-2 py-0.5 text-[10px] font-medium text-white"
                        >
                          一键全替换
                        </button>
                      )}
                    </div>
                  </div>
                  {complianceReport.clean ? (
                    <p className="text-[#777B83]">AI 内容风险检查：未发现明显风险（注：仍需以平台实际审核为准）。</p>
                  ) : (
                    <div className="max-h-32 space-y-1 overflow-y-auto">
                      {complianceReport.issues.map((issue) => (
                        <div key={issue.id} className="flex items-center justify-between gap-2 rounded-lg bg-white px-2 py-1">
                          <span className="truncate">
                            <b className="text-rose-600 line-through">{issue.word}</b> → {issue.suggestion}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setUndoCompliancePlan(plan);
                              setPlan(replaceComplianceIssue(plan, issue));
                            }}
                            className="shrink-0 text-[#FF7545] hover:underline"
                          >
                            替换
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 一键生成口播配音（自动对时） */}
              <div className="mt-3 space-y-2">
                <div className="flex items-center gap-2">
                  <select
                    value={selectedVoice}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSelectedVoice(next);
                      try {
                        localStorage.setItem("yuncai:creator-voice:v1", next);
                      } catch {
                        // ignore storage quota errors
                      }
                    }}
                    aria-label="选择口播音色"
                    className="h-9 min-w-0 flex-1 rounded-xl border border-[#EAE6DF] bg-white px-2.5 text-[12px] text-[#17191D] focus:border-[#FF7545] focus:outline-none"
                  >
                    {VOICE_PRESET_OPTIONS.map((opt) => (
                      <option key={opt.value || "custom"} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={!plan || synthesizingVoice}
                  onClick={() => { void handleSynthesizeVoiceover(); }}
                  className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#EAE6DF] bg-[#FAF8F4] text-[13px] font-medium text-[#17191D] transition-colors hover:bg-[#F2EDE4] disabled:opacity-50"
                >
                  {synthesizingVoice ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#FF7545]" />
                  ) : (
                    <Mic className="h-4 w-4 text-[#FF7545]" />
                  )}
                  <span>{synthesizingVoice ? "正在合成口播并自动对时…" : "一键生成口播配音（自动对时）"}</span>
                </button>

                {voiceError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-rose-700">
                    {voiceError}
                  </div>
                )}
                {voiceSuccessNote && !voiceError && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700">
                    ✓ {voiceSuccessNote}
                  </div>
                )}

                {/* 真实音频试听 + 字幕/转场/BGM 设置按钮 */}
                <div className="flex items-center gap-2">
                  {voiceoverPreviewUrl || voiceoverPath ? (
                    <audio
                      ref={audioRef}
                      src={voiceoverPreviewUrl || saiosAssetUrl(voiceoverPath)}
                      controls
                      className="h-8 min-w-0 flex-1"
                    />
                  ) : (
                    <div className="flex h-8 flex-1 items-center justify-between rounded-lg bg-[#FAF8F4] px-3 text-[11px] text-[#8C93A4]">
                      <span>未生成口播（可先点上方生成）</span>
                      {onOpenSettings && (
                        <button type="button" onClick={onOpenSettings} className="text-[#FF7545] hover:underline">
                          配语音
                        </button>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setAudioConfigOpen((prev) => !prev)}
                    title="字幕样式、转场、背景音乐与发布文案设置"
                    className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border transition-colors ${
                      audioConfigOpen
                        ? "border-[#17191D] bg-[#17191D] text-white"
                        : "border-[#E9E6E0] bg-white text-[#525866] hover:text-[#17191D]"
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* 可展开：字幕预设 / 转场 / 背景音乐 / 文案复制 */}
                {audioConfigOpen && (
                  <div className="space-y-2.5 rounded-xl border border-[#EFECE6] bg-[#FAF8F4] p-3 text-[11.5px]">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="mb-1 block text-[10.5px] text-[#777B83]">字幕样式</label>
                        <select
                          value={subtitlePreset}
                          onChange={(e) => setSubtitlePreset(e.target.value as VideoSubtitlePreset)}
                          className="h-8 w-full rounded-lg border border-[#E5E2DB] bg-white px-2 text-[11px]"
                        >
                          {SUBTITLE_PRESET_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[10.5px] text-[#777B83]">默认转场</label>
                        <select
                          value={transition}
                          onChange={(e) => setTransition(e.target.value as VideoTransition)}
                          className="h-8 w-full rounded-lg border border-[#E5E2DB] bg-white px-2 text-[11px]"
                        >
                          {TRANSITION_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => { void pickMusic().then((p) => { if (p) setMusicPath(p); }); }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E5E2DB] bg-white px-2.5 py-1 text-[11px] text-[#525866]"
                      >
                        <Music className="h-3 w-3" /> {musicPath ? "已选背景音乐" : "导入本地背景音乐"}
                      </button>
                      {plan && (
                        <button
                          type="button"
                          onClick={async () => {
                            const c = primaryPlatform === "douyin" ? plan.platformCopy.douyin : plan.platformCopy.xhs;
                            const body = "caption" in c ? c.caption : c.body;
                            const text = `${c.title}\n\n${body}\n\n${c.tags.map((t) => `#${t}`).join(" ")}\n\n置顶评论：${plan.pinnedComment}`;
                            await navigator.clipboard.writeText(text).catch(() => {});
                            setCopiedCopy(true);
                            window.setTimeout(() => setCopiedCopy(false), 1800);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#E5E2DB] bg-white px-2.5 py-1 text-[11px] text-[#525866]"
                        >
                          {copiedCopy ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                          {copiedCopy ? "已复制文案" : "复制发布文案与置顶评论"}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 渲染失败就地提示 */}
              {renderError && !renderingVideo && (
                <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] leading-relaxed text-rose-700">
                  合成失败：{renderError}
                </div>
              )}

              {/* 渲染进度与取消 */}
              {renderingVideo && (
                <div className="mt-3 rounded-xl border border-[#FFD9C7] bg-[#FFF4EE] p-2.5 text-[11.5px]">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#17191D]">正在 FFmpeg 合成 MP4… {renderPercent ?? 0}%</span>
                    {renderId && (
                      <button
                        type="button"
                        onClick={() => { void cancelRender(renderId); }}
                        className="text-rose-600 hover:underline"
                      >
                        取消
                      </button>
                    )}
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white">
                    <div
                      className="h-full rounded-full bg-[#FF7545] transition-all"
                      style={{ width: `${renderPercent ?? 10}%` }}
                    />
                  </div>
                </div>
              )}

              {/* 底部交付双按钮（1:1 对齐设计图） */}
              <div className="mt-3.5 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={renderingVideo || !plan || readyImagePaths.length === 0}
                  onClick={() => { void handleRenderShortVideo(); }}
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#17191D] px-3 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-45"
                >
                  {renderingVideo ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  <span>{videoResult ? "重新合成 MP4" : "合成网感短视频"}</span>
                </button>

                {videoResult?.path && !onSendToBrowser ? (
                  <button
                    type="button"
                    onClick={() => { void revealVideo(videoResult.path); }}
                    className="inline-flex h-10 items-center justify-center gap-1 rounded-xl border border-[#EAE6DF] bg-[#FAF8F4] px-3 text-[13px] font-medium text-[#17191D] hover:bg-[#F2EDE4]"
                  >
                    打开文件位置
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!plan || !onSendToBrowser}
                    onClick={handleSendToPublish}
                    className="inline-flex h-10 items-center justify-center gap-1 rounded-xl border border-[#EAE6DF] bg-[#FAF8F4] px-3 text-[13px] font-medium text-[#17191D] transition-colors hover:bg-[#F2EDE4] disabled:opacity-45"
                  >
                    <span>去平台发布</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </aside>
          </div>
        </div>
      </div>
    </div>
  );
}
