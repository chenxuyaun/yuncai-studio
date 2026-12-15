import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clapperboard,
  Film,
  History,
  Image as ImageIcon,
  Layers,
  LoaderCircle,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanEye,
  ShieldCheck,
  Sparkles,
  Unlock,
  Video,
  Volume2,
  Wand2,
  Wrench,
} from "lucide-react";
import { saiosAssetUrl } from "../saios/saios-api";
import { buildNleProjectFromStoryDetail } from "./nle/nle-auto-producer";
import type { NleProjectState } from "./nle/nle-types";
import { StoryExperiencePanel } from "./components/StoryExperiencePanel";
import { StoryNkgPanel } from "./components/StoryNkgPanel";
import { StoryReferencePackEditor } from "./components/StoryReferencePackEditor";
import { VideoCheckupPanel } from "./VideoCheckupPanel";
import {
  storyVideoApi,
  type ReferencePackOverrides,
  type StoryDetailResponse,
  type StoryShotView,
  type StorySummaryItem,
  type StoryVideoProvidersRuntime,
} from "./story-video-api";

type StudioTab = "shots" | "assets" | "bible" | "checkup";

const STATE_BADGES: Record<string, { label: string; cls: string }> = {
  draft: { label: "草稿", cls: "border-line bg-paper-3/60 text-ink-3" },
  planned: { label: "已编译", cls: "border-indigo-ink/25 bg-indigo-ink/8 text-indigo-ink" },
  generated: { label: "已生成", cls: "border-amber-700/25 bg-amber-500/10 text-amber-800" },
  observed: { label: "已观测", cls: "border-amber-700/30 bg-amber-500/12 text-amber-900" },
  reviewed: { label: "待提交", cls: "border-jade/35 bg-jade/10 text-jade" },
  committed: { label: "已提交", cls: "border-jade/50 bg-jade/18 text-jade font-medium" },
  stale: { label: "已过期", cls: "border-cinnabar/45 bg-cinnabar/12 text-cinnabar font-medium" },
};

const FAMILY_LABELS: Record<string, string> = {
  character: "角色",
  location: "场景",
  prop: "道具",
  faction: "势力",
  style: "影调风格",
  audio: "音频",
};

export interface StoryStylePresetHandoff {
  style: string;
  label?: string;
  nonce: string;
}

interface Props {
  active?: boolean;
  onOpenSettings?: () => void;
  incomingStylePreset?: StoryStylePresetHandoff | null;
  openCheckupNonce?: number;
  onSendToBrowser?: (payload: {
    title?: string;
    body?: string;
    files?: string[];
    targetUrl?: string;
    goal?: string;
    sourceLabel?: string;
  }) => void;
  onSendToNleProject?: (project: NleProjectState) => void;
}

export function LiveStoryVideoPage({
  active = true,
  onOpenSettings,
  incomingStylePreset,
  openCheckupNonce,
  onSendToBrowser,
  onSendToNleProject,
}: Props) {
  const [stories, setStories] = useState<StorySummaryItem[]>([]);
  const [providers, setProviders] = useState<StoryVideoProvidersRuntime | null>(null);
  const [selectedStoryId, setSelectedStoryId] = useState<string>("");
  const [detail, setDetail] = useState<StoryDetailResponse | null>(null);
  const [selectedShotId, setSelectedShotId] = useState<string>("");
  const [tab, setTab] = useState<StudioTab>("shots");
  const [videoEngine, setVideoEngine] = useState<string>("auto");
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string>("");
  const [notice, setNotice] = useState<string>("");
  const [error, setError] = useState<string>("");

  // 对话命令面板「给剧集做体检」→ 切到本页并直接打开体检 tab。
  useEffect(() => {
    if (openCheckupNonce && openCheckupNonce > 0) {
      setTab("checkup");
    }
  }, [openCheckupNonce]);

  // 新建剧集抽屉状态
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newNovel, setNewNovel] = useState("");
  const [newGenre, setNewGenre] = useState("悬疑剧情");
  const [newStyle, setNewStyle] = useState("写实电影质感，暖钨丝光与雨夜冷蓝对比");
  const [newRatio, setNewRatio] = useState("16:9");
  const [newTargetShots, setNewTargetShots] = useState(8);
  const [newUseAi, setNewUseAi] = useState(true);
  const [draftScreenplay, setDraftScreenplay] = useState("");
  const [draftScreenplayChars, setDraftScreenplayChars] = useState<
    Array<{ name: string; gender?: string; voiceId?: string }>
  >([]);

  // 导出选项
  const [allowKeyframeFallback, setAllowKeyframeFallback] = useState(false);
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [includeVoiceAudio, setIncludeVoiceAudio] = useState(true);
  const [bgmMood, setBgmMood] = useState("none");
  const [voicePreset, setVoicePreset] = useState("");

  // 当前镜头编辑草稿
  const [draftPurpose, setDraftPurpose] = useState("");
  const [draftDuration, setDraftDuration] = useState(4);
  const [draftMotion, setDraftMotion] = useState("slow_push_in");
  const [draftFraming, setDraftFraming] = useState("medium_shot");
  const [draftAngle, setDraftAngle] = useState("eye_level");
  const [draftAction, setDraftAction] = useState("");
  const [draftDialogue, setDraftDialogue] = useState("");
  const [draftSpeakerId, setDraftSpeakerId] = useState("");
  const [draftVisualPrompt, setDraftVisualPrompt] = useState("");
  const [draftMotionPrompt, setDraftMotionPrompt] = useState("");

  // 正在轮询中的异步视频 Take
  const [pollingTake, setPollingTake] = useState<{ storyId: string; takeId: string } | null>(null);
  const pollTimerRef = useRef<number | undefined>(undefined);

  // P2：NKG 刷新序号 & 资产时间态登记表单
  const [nkgRefreshNonce, setNkgRefreshNonce] = useState(0);
  const [stateFormAssetId, setStateFormAssetId] = useState("");
  const [stateDay, setStateDay] = useState(1);
  const [stateOrder, setStateOrder] = useState(1);
  const [stateInput, setStateInput] = useState("");
  const [assetPromptDrafts, setAssetPromptDrafts] = useState<Record<string, string>>({});
  const [assetVoiceDrafts, setAssetVoiceDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!incomingStylePreset) return;
    setNewStyle(incomingStylePreset.style);
    setShowCreate(true);
    setNotice(
      `已从「手绘画册」应用视觉风格${incomingStylePreset.label ? `（${incomingStylePreset.label}）` : ""}，新建剧集时将自动沿用该手绘质感。`,
    );
  }, [incomingStylePreset]);

  const loadList = useCallback(async (preferStoryId?: string) => {
    try {
      const res = await storyVideoApi.list();
      setStories(res.stories ?? []);
      setProviders(res.providers ?? null);
      const nextId = preferStoryId || selectedStoryId || res.stories?.[0]?.storyId || "";
      if (nextId) {
        setSelectedStoryId(nextId);
        const det = await storyVideoApi.detail(nextId);
        setDetail(det);
        setProviders(det.providers ?? res.providers ?? null);
        setSelectedShotId((prev) =>
          det.shots.some((s) => s.shotId === prev) ? prev : (det.shots[0]?.shotId ?? ""),
        );
      } else {
        setDetail(null);
        setSelectedShotId("");
      }
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [selectedStoryId]);

  useEffect(() => {
    if (active) {
      void loadList();
    }
  }, [active, loadList]);

  const applyDetail = useCallback((next: StoryDetailResponse, toast?: string) => {
    setDetail(next);
    setProviders(next.providers ?? null);
    setSelectedStoryId(next.story.storyId);
    setSelectedShotId((prev) =>
      next.shots.some((s) => s.shotId === prev) ? prev : (next.shots[0]?.shotId ?? ""),
    );
    setNkgRefreshNonce((n) => n + 1);
    setError("");
    if (toast) setNotice(toast);
    // 异步刷新左侧计数
    void storyVideoApi.list().then((r) => setStories(r.stories ?? [])).catch(() => {});
  }, []);

  const currentShot: StoryShotView | null = useMemo(() => {
    if (!detail) return null;
    return detail.shots.find((s) => s.shotId === selectedShotId) ?? detail.shots[0] ?? null;
  }, [detail, selectedShotId]);

  // 同步当前镜头草稿字段
  useEffect(() => {
    if (!currentShot) return;
    setDraftPurpose(currentShot.shotPurpose ?? "");
    setDraftDuration(currentShot.durationSec ?? 4);
    setDraftMotion(currentShot.filmDsl?.camera?.motion ?? "slow_push_in");
    setDraftFraming(currentShot.filmDsl?.camera?.framing ?? "medium_shot");
    setDraftAngle(currentShot.filmDsl?.camera?.angle ?? "eye_level");
    setDraftAction(currentShot.filmDsl?.cast?.[0]?.action ?? "");
    setDraftDialogue(currentShot.filmDsl?.audio?.dialogue?.[0]?.text ?? "");
    setDraftSpeakerId(currentShot.filmDsl?.audio?.dialogue?.[0]?.speakerAssetId ?? "");
    setDraftVisualPrompt(currentShot.compiledPrompts?.visualPrompt?.positive ?? "");
    setDraftMotionPrompt(currentShot.compiledPrompts?.motionPrompt?.positive ?? "");
  }, [currentShot]);

  // 轮询异步商业视频 Take（Seedance / Wan2.2 / Muse）
  useEffect(() => {
    if (!pollingTake) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await storyVideoApi.syncVideoTake(pollingTake.storyId, pollingTake.takeId);
        if (cancelled) return;
        applyDetail(res);
        if (res.syncStatus === "done" || res.syncStatus === "failed" || res.syncStatus === "cancelled") {
          setPollingTake(null);
          setNotice(
            res.syncStatus === "done"
              ? "视频成片已下载并通过 FFmpeg 观测与 JEV 评审"
              : `视频任务已结束（${res.syncStatus}）`,
          );
          return;
        }
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : String(cause));
          setPollingTake(null);
          return;
        }
      }
      if (!cancelled) {
        pollTimerRef.current = window.setTimeout(() => void tick(), 4000);
      }
    };
    pollTimerRef.current = window.setTimeout(() => void tick(), 3000);
    return () => {
      cancelled = true;
      window.clearTimeout(pollTimerRef.current);
    };
  }, [pollingTake, applyDetail]);

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusyAction(label);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyAction("");
    }
  };

  const handleSeedGolden = () =>
    runAction("载入 12 镜黄金样例…", async () => {
      const det = await storyVideoApi.seedGolden();
      applyDetail(det, "已载入 12 镜头《雨夜旧书房的银戒》黄金验收剧集");
      setShowCreate(false);
    });

  const handleDraftScreenplay = () =>
    runAction("编剧台正在改编结构化影视剧本…", async () => {
      const res = await storyVideoApi.draftScreenplay({
        title: newTitle.trim() || "未命名短剧",
        novelText: newNovel,
        genre: newGenre,
        visualStyle: newStyle,
        targetShots: newTargetShots,
        useAi: newUseAi,
      });
      setDraftScreenplay(res.screenplayText || "");
      setDraftScreenplayChars(res.characters ?? []);
      setNotice(
        res.generationSource === "llm"
          ? "已生成影视分场剧本与角色声线建议，审核修改后点击「按剧本生成视听分镜」"
          : `已生成结构化剧本草稿（${res.fallbackReason ?? "确定性模式"}）`,
      );
    });

  const handleCreateFromNovel = () =>
    runAction("导演引擎正在拆解视听分镜与角色资产…", async () => {
      const det = await storyVideoApi.createFromNovel({
        title: newTitle.trim() || "未命名短剧",
        novelText: newNovel,
        genre: newGenre,
        visualStyle: newStyle,
        aspectRatio: newRatio,
        targetShots: newTargetShots,
        useAi: newUseAi,
        screenplayText: draftScreenplay.trim() || undefined,
      });
      const sourceNote =
        det.generationSource === "llm"
          ? draftScreenplay.trim()
            ? "已按审核剧本完成导演视听分镜与角色声线建档"
            : "已由导演模型完成视听分镜与资产拆解"
          : `已按确定性视听规则建剧（${det.fallbackReason ?? "未调用大模型"}）`;
      applyDetail(det, sourceNote);
      setShowCreate(false);
      setNewTitle("");
      setNewNovel("");
      setDraftScreenplay("");
      setDraftScreenplayChars([]);
    });

  const handleSelectStory = (sid: string) =>
    runAction("切换剧集…", async () => {
      const det = await storyVideoApi.detail(sid);
      applyDetail(det);
    });

  const handleSaveShot = () => {
    if (!detail || !currentShot) return;
    return runAction("保存镜头修改…", async () => {
      const det = await storyVideoApi.updateShot({
        storyId: detail.story.storyId,
        shotId: currentShot.shotId,
        shotPurpose: draftPurpose,
        durationSec: draftDuration,
        cameraMotion: draftMotion,
        framing: draftFraming,
        cameraAngle: draftAngle,
        action: draftAction,
        dialogueText: draftDialogue,
        speakerAssetId: draftSpeakerId || undefined,
        visualPromptPositive: currentShot.compiledPrompts ? draftVisualPrompt : undefined,
        motionPromptPositive: currentShot.compiledPrompts ? draftMotionPrompt : undefined,
      });
      applyDetail(det, "镜头修改（含机位/说话人）已保存到 SQLite");
    });
  };

  const handleTogglePin = () => {
    if (!detail || !currentShot) return;
    const nextPin = !currentShot.filmDsl?.pinLocked;
    return runAction(nextPin ? "钉住镜头…" : "取消钉住…", async () => {
      const det = await storyVideoApi.updateShot({
        storyId: detail.story.storyId,
        shotId: currentShot.shotId,
        pinLocked: nextPin,
      });
      applyDetail(det, nextPin ? "已钉住此镜（资产更新时仅提示不覆写）" : "已取消钉住保护");
    });
  };

  const handleCompileShot = (overrides?: ReferencePackOverrides) => {
    if (!detail || !currentShot) return;
    return runAction("编译 ReferencePack 与三提示词…", async () => {
      const det = await storyVideoApi.compileShot(
        detail.story.storyId,
        currentShot.shotId,
        videoEngine === "auto" ? undefined : videoEngine,
        overrides,
      );
      applyDetail(
        det,
        overrides
          ? `已按导演槽位编排重编译并完成 L1 JEV 预检（${det.jevReport?.verdict ?? "OK"}）`
          : `已完成编译与 L1 JEV 预检（${det.jevReport?.verdict ?? "OK"}）`,
      );
    });
  };

  const handleGenerateKeyframe = () => {
    if (!detail || !currentShot) return;
    return runAction("正在生成首帧图片…", async () => {
      const det = await storyVideoApi.generateKeyframe(detail.story.storyId, currentShot.shotId);
      applyDetail(det, `首帧已落盘 CAS 并通过观测评审（${det.jevReport?.verdict ?? "OK"}）`);
    });
  };

  const handleGenerateVideo = () => {
    if (!detail || !currentShot) return;
    return runAction("正在提交 AI 视频生成…", async () => {
      const det = await storyVideoApi.generateVideo({
        storyId: detail.story.storyId,
        shotId: currentShot.shotId,
        videoEngine: videoEngine === "auto" ? undefined : videoEngine,
        durationSec: Math.round(currentShot.durationSec || 5),
        ratio: detail.story.adaptationPolicy?.aspectRatio || "16:9",
      });
      applyDetail(det);
      if (det.status === "running" && det.takeId) {
        setPollingTake({ storyId: detail.story.storyId, takeId: det.takeId });
        setNotice(`已提交上游视频任务（${det.upstreamJobId ?? det.takeId}），正在自动同步出片进度…`);
      } else {
        setNotice(`视频已生成并完成三帧观测与 JEV 评审（${det.jevReport?.verdict ?? "OK"}）`);
      }
    });
  };

  const handleCommitShot = (takeId: string, overrideReason?: string) => {
    if (!detail || !currentShot) return;
    return runAction("正在通过 Commit Barrier 提交…", async () => {
      const det = await storyVideoApi.commitShot(
        detail.story.storyId,
        currentShot.shotId,
        takeId,
        overrideReason,
      );
      applyDetail(det, `镜头 #${currentShot.episodeShotOrder} 已正式提交并投影全局资产/线索状态`);
    });
  };

  const handleRollbackShot = () => {
    if (!detail || !currentShot) return;
    return runAction("正在撤回提交并通知下游镜头…", async () => {
      const det = await storyVideoApi.rollbackShot(detail.story.storyId, currentShot.shotId);
      const staleMarked = det.outboxDispatch?.staleShotsMarked ?? 0;
      applyDetail(
        det,
        `已撤回镜头 #${currentShot.episodeShotOrder} 提交（回到待提交态，${staleMarked} 个受影响下游镜头已精确标脏）`,
      );
    });
  };

  const handleSaveAssetSpec = (assetId: string) => {
    if (!detail) return;
    const asset = detail.assets.find((a) => a.assetId === assetId);
    const promptVal = (assetPromptDrafts[assetId] ?? asset?.canonicalSpec?.identityLockPrompt ?? "").trim();
    const voiceVal = assetVoiceDrafts[assetId] ?? asset?.canonicalSpec?.voiceId ?? "";
    const inferredGender =
      voiceVal && ["anna", "bella", "claire", "diana"].includes(voiceVal)
        ? "female"
        : voiceVal && ["alex", "benjamin", "charles", "david"].includes(voiceVal)
          ? "male"
          : asset?.canonicalSpec?.gender;
    return runAction("正在保存资产设定与角色音色…", async () => {
      const det = await storyVideoApi.updateAssetSpec({
        storyId: detail.story.storyId,
        assetId,
        identityLockPrompt: promptVal || undefined,
        gender: inferredGender,
        voiceId: asset?.assetFamily === "character" ? voiceVal : undefined,
      });
      applyDetail(det, "资产锁定设定与角色音色已保存（无需重出图）");
    });
  };

  const handleGenerateAssetVisual = (assetId: string) => {
    if (!detail) return;
    const customPrompt = assetPromptDrafts[assetId]?.trim() || undefined;
    return runAction("正在生成资产定妆图并同步规格依赖…", async () => {
      const det = await storyVideoApi.generateAssetVisual(detail.story.storyId, assetId, customPrompt);
      const staleMarked = det.outboxDispatch?.staleShotsMarked ?? 0;
      applyDetail(
        det,
        `资产定妆图与锁定规格已升级，${staleMarked} 个依赖镜头已精确标脏（STALE）`,
      );
    });
  };

  const handleActivateAssetVersion = (assetId: string, versionId: string, versionNo: number) => {
    if (!detail) return;
    return runAction(`正在切回资产版本 v${versionNo}…`, async () => {
      const det = await storyVideoApi.assetActivateVersion(detail.story.storyId, assetId, versionId);
      const staleMarked = det.outboxDispatch?.staleShotsMarked ?? 0;
      applyDetail(
        det,
        `已切换至定妆版本 v${versionNo}（${staleMarked} 个受影响镜头已标脏，钉住镜头不受覆写）`,
      );
    });
  };

  const handleUpsertAssetState = (assetId: string) => {
    if (!detail || !stateInput.trim()) return;
    return runAction("正在写入资产剧情时间态…", async () => {
      const raw = stateInput.trim();
      let payload: Record<string, unknown>;
      if (raw.startsWith("{")) {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("JSON 必须是键值对象，例如 {\"位置\":\"林砚手中\"}");
        }
        payload = parsed as Record<string, unknown>;
      } else {
        payload = {};
        const parts = raw.split(/[,，;；\n]+/).map((s) => s.trim()).filter(Boolean);
        for (const p of parts) {
          const idx = p.search(/[=:：]/);
          if (idx > 0) {
            const k = p.slice(0, idx).trim();
            const v = p.slice(idx + 1).trim();
            if (k) payload[k] = v;
          } else {
            payload.state = p;
          }
        }
      }
      const det = await storyVideoApi.assetUpsertState({
        storyId: detail.story.storyId,
        assetId,
        dayIndex: stateDay,
        clockOrder: stateOrder,
        statePayload: payload,
      });
      const staleMarked = det.outboxDispatch?.staleShotsMarked ?? 0;
      setStateInput("");
      setStateFormAssetId("");
      applyDetail(
        det,
        `已在 D${stateDay}·#${stateOrder} 登记资产时间态（${staleMarked} 个后续依赖镜头已标脏）`,
      );
    });
  };

  const handleExportEpisode = () => {
    if (!detail) return;
    return runAction("正在用 FFmpeg 合成整集 MP4…", async () => {
      const det = await storyVideoApi.exportEpisode(
        detail.story.storyId,
        allowKeyframeFallback,
        burnSubtitles,
        includeVoiceAudio,
        bgmMood,
      );
      const audioTag = det.exportResult?.hasAudio
        ? ` · 含音轨（配音 ${det.exportResult.voiceTrackCount ?? 0} 段 / BGM ${det.exportResult.bgmMood ?? "none"}）`
        : "";
      applyDetail(
        det,
        `整集导出成功（${det.exportResult?.shotCount ?? 0} 镜 · ${(det.exportResult?.durationSec ?? 0).toFixed(1)}s${audioTag}）`,
      );
      setTab("bible");
    });
  };

  const handleSendToNleProject = () => {
    if (!detail || !onSendToNleProject) return;
    return runAction("正在将分镜画面、对白与字幕转入多轨剪辑台…", async () => {
      const { project, warnings } = await buildNleProjectFromStoryDetail(detail, {
        synthMissingVoiceover: true,
        subtitlePreset: "cinema",
      });
      project.sourceWorkKey = `story:${detail.story.storyId}`;
      project.sourceProjectId = detail.story.storyId;
      setNotice(
        warnings.length > 0
          ? `已送入多轨剪辑台（提示：${warnings[0]}）`
          : `已将 ${project.videoTrack.length} 镜分镜送入多轨剪辑台`,
      );
      onSendToNleProject(project);
    });
  };

  const handleDeepReviewShot = () => {
    if (!detail || !currentShot) return;
    return runAction("正在执行三层 JEV 深度质检（L1+L2+L3）…", async () => {
      const det = await storyVideoApi.deepReviewShot(
        detail.story.storyId,
        currentShot.shotId,
        undefined,
        true,
      );
      const l3St = det.jevReport?.tierTrace?.l3?.status ?? "skipped";
      applyDetail(
        det,
        `三层深度质检完成：${det.jevReport?.verdict ?? "OK"}（L3 视觉核验：${l3St}）`,
      );
    });
  };

  const handleApplyRepair = () => {
    if (!detail || !currentShot) return;
    return runAction("正在执行 JEV 靶向修复路由…", async () => {
      const det = await storyVideoApi.applyRepair(
        detail.story.storyId,
        currentShot.shotId,
        currentShot.latestJevReport?.reportId,
        videoEngine === "auto" ? undefined : videoEngine,
      );
      applyDetail(
        det,
        `靶向修复已执行（${det.appliedRepairAction ?? "REPAIR"}${det.preservedKeyframe ? " · 已保留原首帧" : ""}）`,
      );
      if (det.status === "running" && det.takeId) {
        setPollingTake({ storyId: detail.story.storyId, takeId: det.takeId });
      }
    });
  };

  const handleGenerateShotAudio = () => {
    if (!detail || !currentShot) return;
    return runAction("正在合成单镜对白配音…", async () => {
      const det = await storyVideoApi.generateShotAudio(
        detail.story.storyId,
        currentShot.shotId,
        voicePreset.trim() || undefined,
        draftDialogue.trim() || undefined,
      );
      applyDetail(det, `镜头 #${currentShot.episodeShotOrder} 对白配音已落盘 CAS，可直接试听并混入整集导出`);
    });
  };

  const handleExperienceCreate = (args: {
    category: string;
    patternSummary: string;
    visualHint?: string;
    motionHint?: string;
    negativeHint?: string;
  }) => {
    if (!detail) return;
    return runAction("正在沉淀候选生产经验…", async () => {
      const det = await storyVideoApi.experienceCreate({
        storyId: detail.story.storyId,
        ...args,
      });
      applyDetail(det, "已写入候选经验规则（点击「确认生效」后才会注入提示词编译器）");
    });
  };

  const handleExperienceUpdateStatus = (
    experienceId: string,
    status: "candidate" | "confirmed" | "disabled",
  ) => {
    if (!detail) return;
    return runAction("正在更新生产经验状态…", async () => {
      const det = await storyVideoApi.experienceUpdateStatus(
        detail.story.storyId,
        experienceId,
        status,
      );
      applyDetail(
        det,
        status === "confirmed"
          ? "经验规则已确认生效，将在下次编译分镜提示词时自动注入"
          : "经验规则已停用",
      );
    });
  };

  const handleExperienceDelete = (experienceId: string) => {
    if (!detail) return;
    return runAction("正在遗忘生产经验…", async () => {
      const det = await storyVideoApi.experienceDelete(detail.story.storyId, experienceId);
      applyDetail(det, "已遗忘该条生产经验");
    });
  };

  const latestVideoTake = useMemo(
    () => currentShot?.takes.find((t) => t.stage === "video") ?? null,
    [currentShot],
  );
  const latestKeyframeTake = useMemo(
    () => currentShot?.takes.find((t) => t.stage === "keyframe") ?? null,
    [currentShot],
  );
  const committableTake = useMemo(
    () =>
      currentShot?.takes.find((t) => t.stage === "video" && t.lifecycleState === "reviewed") ??
      currentShot?.takes.find((t) => t.lifecycleState === "reviewed") ??
      null,
    [currentShot],
  );

  const committedCount = useMemo(
    () => detail?.shots.filter((s) => s.lifecycleState === "committed").length ?? 0,
    [detail],
  );
  const staleCount = useMemo(
    () => detail?.shots.filter((s) => s.lifecycleState === "stale").length ?? 0,
    [detail],
  );

  return (
    <section
      aria-label="小说转视频剧集工作台"
      className="paper-bg flex h-full min-h-0 min-w-0 flex-1 overflow-hidden text-ink"
    >
      {/* 左侧轻量剧集列表 */}
      <aside className="flex w-[240px] shrink-0 flex-col border-r border-line bg-paper/70">
        <div className="flex items-center justify-between border-b border-line px-4 py-3.5">
          <div className="flex items-center gap-2">
            <Clapperboard className="h-4 w-4 text-cinnabar" aria-hidden="true" />
            <h1 className="text-[14px] font-semibold tracking-wide">剧集生产</h1>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex items-center gap-1 rounded-full bg-cinnabar px-2.5 py-1 text-[11px] font-medium !text-[#FAF6EE] transition hover:opacity-90"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            新建
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
          {loading ? (
            <div className="flex items-center gap-2 px-2 py-4 text-[12px] text-ink-3">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              正在加载剧集…
            </div>
          ) : stories.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line bg-paper-2/50 p-3 text-[12px] text-ink-3">
              还没有剧集工程。可以从短篇小说新建，或一键加载 12 镜《雨夜银戒》体验完整闭环。
            </div>
          ) : (
            stories.map((st) => {
              const activeItem = st.storyId === selectedStoryId;
              return (
                <button
                  key={st.storyId}
                  type="button"
                  onClick={() => void handleSelectStory(st.storyId)}
                  className={`flex w-full flex-col gap-1 rounded-xl border px-3 py-2.5 text-left transition ${
                    activeItem
                      ? "border-cinnabar/40 bg-paper shadow-sm"
                      : "border-transparent hover:border-line hover:bg-paper/60"
                  }`}
                >
                  <span className="truncate text-[13px] font-medium text-ink">{st.title}</span>
                  <div className="flex items-center gap-2 text-[11px] text-ink-3">
                    <span>
                      已提交 {st.committedShots}/{st.totalShots} 镜
                    </span>
                    {st.staleShots > 0 && (
                      <span className="text-cinnabar">· {st.staleShots} 镜过期</span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="border-t border-line p-3 space-y-2">
          <button
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void handleSeedGolden()}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-paper px-3 py-2 text-[12px] text-ink-2 transition hover:border-cinnabar/40 hover:text-ink disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5 text-cinnabar" aria-hidden="true" />
            载入 12 镜演示剧
          </button>
          {providers && (
            <div className="rounded-lg bg-paper-3/50 px-2.5 py-2 text-[11px] text-ink-3">
              <div className="flex items-center justify-between">
                <span>模式</span>
                <span className={providers.mockMode ? "text-amber-800 font-medium" : "text-jade font-medium"}>
                  {providers.mockMode ? "本地演练 (0费)" : "真实模型"}
                </span>
              </div>
              <div className="mt-1 truncate" title={providers.imageProviderLabel ?? "未配置"}>
                生图：{providers.imageProviderLabel ?? "未配置"}
              </div>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="mt-1 text-indigo-ink hover:underline"
                >
                  去模型中心管理密钥 →
                </button>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* 右侧主生产区 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* 新建剧集展开表单 */}
        {showCreate && (
          <div className="border-b border-line bg-paper/95 px-6 py-4">
            <div className="mx-auto max-w-4xl space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-[15px] font-semibold">从短篇小说创建剧集</h2>
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="text-[12px] text-ink-3 hover:text-ink"
                >
                  收起
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="剧集标题（如：雨夜旧书房）"
                  className="rounded-lg border border-line bg-paper px-3 py-2 text-[13px] outline-none focus:border-cinnabar"
                />
                <input
                  value={newGenre}
                  onChange={(e) => setNewGenre(e.target.value)}
                  placeholder="题材（悬疑/奇幻/都市）"
                  className="rounded-lg border border-line bg-paper px-3 py-2 text-[13px] outline-none focus:border-cinnabar"
                />
                <select
                  value={newRatio}
                  onChange={(e) => setNewRatio(e.target.value)}
                  aria-label="画幅比例"
                  className="rounded-lg border border-line bg-paper px-3 py-2 text-[13px] outline-none focus:border-cinnabar"
                >
                  <option value="16:9">16:9 横屏电影</option>
                  <option value="9:16">9:16 竖屏短剧</option>
                  <option value="1:1">1:1 方形</option>
                </select>
                <div className="flex items-center gap-2 rounded-lg border border-line bg-paper px-3 py-1.5 text-[12px]">
                  <span className="text-ink-3">镜头数</span>
                  <input
                    type="number"
                    min={3}
                    max={20}
                    value={newTargetShots}
                    onChange={(e) => setNewTargetShots(Number(e.target.value) || 8)}
                    className="w-14 bg-transparent text-right outline-none"
                  />
                </div>
              </div>
              <input
                value={newStyle}
                onChange={(e) => setNewStyle(e.target.value)}
                placeholder="全局视觉与光影风格"
                className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-[13px] outline-none focus:border-cinnabar"
              />
              <textarea
                rows={4}
                value={newNovel}
                onChange={(e) => setNewNovel(e.target.value)}
                placeholder="粘贴你的小说章节或故事正文（推荐先点「① 生成影视剧本」在编剧台审改节拍与角色声线，再点「② 按剧本生成视听分镜」）…"
                className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-[13px] outline-none focus:border-cinnabar"
              />

              {draftScreenplay && (
                <div className="space-y-2 rounded-xl border border-cinnabar/35 bg-paper-2/70 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-cinnabar">
                      编剧台 · 影视分场剧本（可直接修改场次、动作与台词后再拆镜）
                    </span>
                    {draftScreenplayChars.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-2">
                        {draftScreenplayChars.map((c, idx) => (
                          <span
                            key={`${c.name}-${idx}`}
                            className="rounded-full border border-line bg-paper px-2 py-0.5"
                          >
                            {c.name} · {c.gender === "female" ? "女声" : "男声"}({c.voiceId ?? "auto"})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <textarea
                    aria-label="编辑影视分场剧本"
                    rows={7}
                    value={draftScreenplay}
                    onChange={(e) => setDraftScreenplay(e.target.value)}
                    className="w-full rounded-lg border border-line bg-paper px-3 py-2 font-mono text-[12px] leading-relaxed outline-none focus:border-cinnabar"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-[12px] text-ink-2">
                  <input
                    type="checkbox"
                    checked={newUseAi}
                    onChange={(e) => setNewUseAi(e.target.checked)}
                  />
                  调用对话模型智能编剧与导演拆镜（含正反打/俯仰拍/特写与男女音色自动匹配）
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyAction) || !newNovel.trim()}
                    onClick={() => void handleDraftScreenplay()}
                    className="inline-flex items-center gap-1.5 rounded-full border border-cinnabar/45 bg-paper px-4 py-2 text-[13px] font-medium text-cinnabar transition hover:bg-cinnabar/10 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {draftScreenplay ? "重新生成影视剧本" : "① 生成影视剧本（推荐）"}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyAction) || !newNovel.trim()}
                    onClick={() => void handleCreateFromNovel()}
                    className="inline-flex items-center gap-1.5 rounded-full bg-cinnabar px-4 py-2 text-[13px] font-medium !text-[#FAF6EE] transition hover:opacity-90 disabled:opacity-50"
                  >
                    <Wand2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {draftScreenplay ? "② 按剧本生成视听分镜" : "一步直出视听分镜"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 顶部工具栏与进度状态 */}
        {detail ? (
          <>
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-paper/85 px-6 py-3 backdrop-blur">
              <div className="min-w-0">
                <div className="flex items-center gap-2.5">
                  <h2 className="truncate text-[16px] font-semibold">{detail.story.title}</h2>
                  <span className="rounded-full border border-line bg-paper-3/60 px-2 py-0.5 text-[11px] text-ink-2">
                    {detail.story.adaptationPolicy?.aspectRatio || "16:9"}
                  </span>
                  <span className="text-[12px] text-jade">
                    已提交 {committedCount}/{detail.shots.length} 镜
                  </span>
                  {staleCount > 0 && (
                    <span className="inline-flex items-center gap-1 text-[12px] text-cinnabar">
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                      {staleCount} 镜需重算
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <select
                  aria-label="选择视频生成引擎"
                  value={videoEngine}
                  onChange={(e) => setVideoEngine(e.target.value)}
                  className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12px] text-ink outline-none focus:border-cinnabar"
                >
                  <option value="auto">视频引擎：自动优选</option>
                  {(providers?.videoEngines ?? []).map((eng) => (
                    <option key={eng.id} value={eng.id}>
                      {eng.label}（{eng.configured ? "已就绪" : "未配密钥"}）
                    </option>
                  ))}
                </select>

                <label className="flex items-center gap-1.5 text-[11px] text-ink-3" title="勾选后允许暂未生成视频的镜头先用首帧图补位导出预览版">
                  <input
                    type="checkbox"
                    checked={allowKeyframeFallback}
                    onChange={(e) => setAllowKeyframeFallback(e.target.checked)}
                  />
                  首帧补位
                </label>
                <label className="flex items-center gap-1.5 text-[11px] text-ink-3">
                  <input
                    type="checkbox"
                    checked={burnSubtitles}
                    onChange={(e) => setBurnSubtitles(e.target.checked)}
                  />
                  烧录字幕
                </label>
                <label className="flex items-center gap-1.5 text-[11px] text-ink-3">
                  <input
                    type="checkbox"
                    checked={includeVoiceAudio}
                    onChange={(e) => setIncludeVoiceAudio(e.target.checked)}
                  />
                  混入配音
                </label>
                <select
                  aria-label="选择整集氛围配乐"
                  value={bgmMood}
                  onChange={(e) => setBgmMood(e.target.value)}
                  className="rounded-lg border border-line bg-paper px-2 py-1.5 text-[11px] text-ink outline-none focus:border-cinnabar"
                >
                  <option value="none">BGM：无配乐</option>
                  <option value="suspense_rain">BGM：雨夜悬疑底噪</option>
                  <option value="tense_cello">BGM：低沉大提琴</option>
                  <option value="warm_piano">BGM：温暖钢琴铺垫</option>
                </select>

                {onSendToNleProject && (
                  <button
                    type="button"
                    disabled={Boolean(busyAction) || detail.shots.length === 0}
                    onClick={() => void handleSendToNleProject()}
                    className="tactile-press inline-flex items-center gap-1.5 rounded-full bg-cinnabar px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:opacity-90 disabled:opacity-50"
                  >
                    <Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />
                    送入多轨剪辑
                  </button>
                )}

                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleExportEpisode()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-ink px-3.5 py-1.5 text-[12px] font-medium !text-[#FAF6EE] transition hover:opacity-90 disabled:opacity-50"
                >
                  <Film className="h-3.5 w-3.5" aria-hidden="true" />
                  导出整集 MP4
                </button>
              </div>
            </header>

            {/* 3 个清晰工作标签 */}
            <div className="flex items-center justify-between border-b border-line bg-paper/60 px-6">
              <div className="flex items-center gap-1">
                {([
                  { id: "shots", label: `分镜生产 (${detail.shots.length})`, icon: Video },
                  { id: "assets", label: `全局资产与时间态 (${detail.assets.length})`, icon: Layers },
                  { id: "bible", label: `叙事图谱与成片 (${detail.exports.length})`, icon: BookOpen },
                  { id: "checkup", label: "体检", icon: ShieldCheck },
                ] as const).map((item) => {
                  const TabIcon = item.icon;
                  const isAct = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTab(item.id)}
                      className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-[13px] transition ${
                        isAct
                          ? "border-cinnabar font-medium text-ink"
                          : "border-transparent text-ink-3 hover:text-ink"
                      }`}
                    >
                      <TabIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {(busyAction || pollingTake) && (
                <span className="inline-flex items-center gap-1.5 text-[12px] text-cinnabar">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  {busyAction || "正在同步上游视频出片…"}
                </span>
              )}
            </div>

            {/* 状态提示与错误横幅 */}
            {(error || notice) && (
              <div className="px-6 pt-3">
                {error && (
                  <div className="rounded-xl border border-cinnabar/40 bg-cinnabar/8 px-4 py-2.5 text-[12px] text-cinnabar">
                    {error}
                  </div>
                )}
                {notice && !error && (
                  <div className="rounded-xl border border-jade/35 bg-jade/8 px-4 py-2 text-[12px] text-jade">
                    {notice}
                  </div>
                )}
              </div>
            )}

            {/* 主内容区域 */}
            {tab === "shots" && (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                {/* 镜头条 */}
                <div className="w-[248px] shrink-0 overflow-y-auto border-r border-line p-3 space-y-2">
                  {detail.shots.map((sh) => {
                    const badge = STATE_BADGES[sh.lifecycleState] ?? STATE_BADGES.draft;
                    const activeShot = sh.shotId === currentShot?.shotId;
                    return (
                      <button
                        key={sh.shotId}
                        type="button"
                        onClick={() => setSelectedShotId(sh.shotId)}
                        className={`flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left transition ${
                          activeShot
                            ? "border-cinnabar/50 bg-paper shadow-sm"
                            : "border-line/60 bg-paper/55 hover:border-line"
                        }`}
                      >
                        <div className="relative h-12 w-16 shrink-0 overflow-hidden rounded-lg border border-line bg-paper-3/60">
                          {sh.previewKeyframePath ? (
                            <img
                              src={saiosAssetUrl(sh.previewKeyframePath)}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="grid h-full w-full place-items-center text-[11px] font-medium text-ink-3">
                              #{sh.episodeShotOrder}
                            </div>
                          )}
                          {sh.previewVideoPath && (
                            <span className="absolute right-1 bottom-1 grid h-4 w-4 place-items-center rounded-full bg-ink/80 text-paper">
                              <Play className="h-2.5 w-2.5 fill-current" />
                            </span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="mono text-[11px] text-ink-3">镜头 #{sh.episodeShotOrder}</span>
                            <span className={`rounded-full border px-1.5 py-0.5 text-[10px] ${badge.cls}`}>
                              {badge.label}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-[12px] text-ink">{sh.shotPurpose}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* 当前镜头生产卡片 */}
                {currentShot && (
                  <div className="min-h-0 flex-1 overflow-y-auto p-6">
                    <div className="mx-auto max-w-4xl space-y-5">
                      {/* 顶部单镜四步工作流操作栏 */}
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-paper/90 p-4">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-[15px] font-semibold">
                              镜头 #{currentShot.episodeShotOrder}
                            </span>
                            <span className="mono text-[11px] text-ink-3">
                              {currentShot.storyClock.displayTime} · {currentShot.durationSec}s
                            </span>
                            {currentShot.filmDsl?.pinLocked && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-indigo-ink/30 bg-indigo-ink/10 px-2 py-0.5 text-[10px] text-indigo-ink">
                                <Lock className="h-2.5 w-2.5" /> 已钉住
                              </span>
                            )}
                          </div>
                          {currentShot.staleReason && (
                            <p className="mt-1 text-[12px] text-cinnabar">
                              失效原因：{currentShot.staleReason}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleTogglePin()}
                            className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-2 hover:text-ink disabled:opacity-50"
                          >
                            {currentShot.filmDsl?.pinLocked ? (
                              <Unlock className="h-3.5 w-3.5" />
                            ) : (
                              <Lock className="h-3.5 w-3.5" />
                            )}
                            {currentShot.filmDsl?.pinLocked ? "取消钉住" : "钉住保护"}
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleCompileShot()}
                            className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-3 py-1.5 text-[12px] text-ink hover:border-cinnabar/50 disabled:opacity-50"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            ① 编译预检
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleGenerateKeyframe()}
                            className="inline-flex items-center gap-1 rounded-full border border-cinnabar/40 bg-cinnabar/10 px-3 py-1.5 text-[12px] font-medium text-cinnabar hover:bg-cinnabar/15 disabled:opacity-50"
                          >
                            <ImageIcon className="h-3.5 w-3.5" />
                            ② 生成首帧
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleGenerateVideo()}
                            className="inline-flex items-center gap-1 rounded-full bg-cinnabar px-3.5 py-1.5 text-[12px] font-medium !text-[#FAF6EE] hover:opacity-90 disabled:opacity-50"
                          >
                            <Video className="h-3.5 w-3.5" />
                            ③ 生成视频
                          </button>
                          {committableTake && (
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handleCommitShot(committableTake.takeId)}
                              className="inline-flex items-center gap-1 rounded-full bg-jade px-3.5 py-1.5 text-[12px] font-medium !text-[#FAF6EE] hover:opacity-90 disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              ④ 提交本镜
                            </button>
                          )}
                          {currentShot.lifecycleState === "committed" && (
                            <button
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() => void handleRollbackShot()}
                              className="inline-flex items-center gap-1 rounded-full border border-cinnabar/45 bg-cinnabar/10 px-3 py-1.5 text-[12px] font-medium text-cinnabar hover:bg-cinnabar/15 disabled:opacity-50"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              撤回提交
                            </button>
                          )}
                        </div>
                      </div>

                      {/* 画面预览区（首帧 + 真实成片 + Observed 三帧运动检测） */}
                      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                        <div className="rounded-2xl border border-line bg-paper/80 p-4">
                          <div className="mb-2 flex items-center justify-between text-[12px] text-ink-3">
                            <span>首帧画面（Keyframe）</span>
                            {latestKeyframeTake?.observation && (
                              <span>
                                {latestKeyframeTake.observation.width}×{latestKeyframeTake.observation.height}
                              </span>
                            )}
                          </div>
                          <div className="aspect-video overflow-hidden rounded-xl border border-line bg-paper-3/60">
                            {currentShot.previewKeyframePath ? (
                              <img
                                src={saiosAssetUrl(currentShot.previewKeyframePath)}
                                alt={`镜头 ${currentShot.episodeShotOrder} 首帧`}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="grid h-full w-full place-items-center px-5 text-center text-[12px] leading-relaxed text-ink-3">
                                点击「② 生成首帧」生成绑定全局资产的镜头首帧
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="rounded-2xl border border-line bg-paper/80 p-4">
                          <div className="mb-2 flex items-center justify-between text-[12px] text-ink-3">
                            <span>视频成片（Take）</span>
                            {latestVideoTake?.observation && (
                              <span>
                                {latestVideoTake.observation.visualSummary}
                              </span>
                            )}
                          </div>
                          <div className="aspect-video overflow-hidden rounded-xl border border-line bg-paper-3/60">
                            {currentShot.previewVideoPath ? (
                              <video
                                key={currentShot.previewVideoPath}
                                src={saiosAssetUrl(currentShot.previewVideoPath)}
                                controls
                                className="h-full w-full object-contain bg-black"
                              />
                            ) : (
                              <div className="grid h-full w-full place-items-center px-5 text-center text-[12px] leading-relaxed text-ink-3">
                                {latestVideoTake?.lifecycleState === "reconcile_pending"
                                  ? "上游视频模型渲染中，完成后将自动下载并抽帧观测…"
                                  : "点击「③ 生成视频」调用 Seedance / Wan2.2 / Muse 生成动态镜头"}
                              </div>
                            )}
                          </div>

                          {/* Observed 首/中/尾三帧对比条 */}
                          {latestVideoTake?.observedFramePaths?.first && (
                            <div className="mt-3 grid grid-cols-3 gap-2">
                              {(["first", "middle", "last"] as const).map((k, i) => {
                                const p = latestVideoTake.observedFramePaths?.[k];
                                return (
                                  <div key={k} className="overflow-hidden rounded-lg border border-line bg-paper-3/50">
                                    {p ? (
                                      <img src={saiosAssetUrl(p)} alt="" className="aspect-video w-full object-cover" />
                                    ) : null}
                                    <div className="px-1.5 py-0.5 text-center text-[10px] text-ink-3">
                                      {i === 0 ? "实测首帧" : i === 1 ? "实测中帧" : "实测尾帧"}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* P3：单镜对白配音与声音轨试听条 */}
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-paper/80 px-4 py-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 text-[12px]">
                            <Volume2 className="h-3.5 w-3.5 text-cinnabar" aria-hidden="true" />
                            <span className="font-medium text-ink">对白配音轨（TTS / 声音合成）</span>
                            <span className="text-[11px] text-ink-3">
                              {providers?.speechProviderLabel ?? "需在模型中心配置语音服务"}
                            </span>
                          </div>
                          {currentShot.previewAudioPath ? (
                            <audio
                              key={currentShot.previewAudioPath}
                              src={saiosAssetUrl(currentShot.previewAudioPath)}
                              controls
                              className="h-8 w-full max-w-md"
                            />
                          ) : (
                            <p className="truncate text-[11px] text-ink-3">
                              {draftDialogue.trim()
                                ? `待配音对白：「${draftDialogue.trim()}」`
                                : "下方表单填写对白后即可一键生成单镜人声，导出整集时自动按时间轴混音。"}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            value={voicePreset}
                            onChange={(e) => setVoicePreset(e.target.value)}
                            placeholder="音色（可选）"
                            className="w-28 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[11px] outline-none focus:border-cinnabar"
                          />
                          <button
                            type="button"
                            disabled={Boolean(busyAction) || !draftDialogue.trim()}
                            onClick={() => void handleGenerateShotAudio()}
                            className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-3 py-1.5 text-[12px] text-ink hover:border-cinnabar/50 disabled:opacity-50"
                          >
                            <Volume2 className="h-3.5 w-3.5 text-cinnabar" aria-hidden="true" />
                            生成对白配音
                          </button>
                        </div>
                      </div>

                      {/* JEV 三层评审报告与一键靶向修复闭环（P3） */}
                      {(currentShot.latestJevReport || latestVideoTake || latestKeyframeTake) && (
                        <div className="rounded-2xl border border-line bg-paper/85 p-4 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <ShieldCheck className="h-4 w-4 text-jade" aria-hidden="true" />
                              <span className="text-[13px] font-medium">
                                三层 JEV 评审
                                {currentShot.latestJevReport ? ` · ${currentShot.latestJevReport.stage}` : ""}
                              </span>
                              {currentShot.latestJevReport && (
                                <span className="rounded-full border border-line bg-paper-3/60 px-2 py-0.5 text-[11px]">
                                  {currentShot.latestJevReport.verdict} ·{" "}
                                  {(currentShot.latestJevReport.overallScore * 100).toFixed(0)}分
                                </span>
                              )}
                              {currentShot.latestJevReport?.tierTrace && (
                                <div className="flex flex-wrap items-center gap-1 text-[10px]">
                                  <span className="rounded bg-jade/12 px-1.5 py-0.5 text-jade">
                                    L1: {currentShot.latestJevReport.tierTrace.l1?.status ?? "ok"}
                                  </span>
                                  <span className="rounded bg-paper-3/70 px-1.5 py-0.5 text-ink-2">
                                    L2: {currentShot.latestJevReport.tierTrace.l2?.source ?? currentShot.latestJevReport.tierTrace.l2?.status ?? "fallback"}
                                  </span>
                                  <span className="rounded bg-indigo-ink/10 px-1.5 py-0.5 text-indigo-ink">
                                    L3: {currentShot.latestJevReport.tierTrace.l3?.status ?? "skipped"}
                                  </span>
                                </div>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {(latestVideoTake || latestKeyframeTake) && (
                                <button
                                  type="button"
                                  disabled={Boolean(busyAction)}
                                  onClick={() => void handleDeepReviewShot()}
                                  className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] text-ink hover:border-indigo-ink/50 disabled:opacity-50"
                                >
                                  <ScanEye className="h-3.5 w-3.5 text-indigo-ink" aria-hidden="true" />
                                  深度质检 (L1+L2+L3)
                                </button>
                              )}
                              {currentShot.latestJevReport?.repairPlan && (
                                <button
                                  type="button"
                                  disabled={Boolean(busyAction)}
                                  onClick={() => void handleApplyRepair()}
                                  className="inline-flex items-center gap-1 rounded-full bg-cinnabar px-3 py-1 text-[11px] font-medium !text-[#FAF6EE] hover:opacity-90 disabled:opacity-50"
                                >
                                  <Wrench className="h-3 w-3" aria-hidden="true" />
                                  执行靶向修复 ({currentShot.latestJevReport.repairPlan.action})
                                </button>
                              )}
                            </div>
                          </div>

                          {currentShot.latestJevReport?.tierTrace?.l3?.scores && (
                            <div className="flex flex-wrap gap-3 text-[11px] text-ink-2">
                              <span>
                                人物一致：{currentShot.latestJevReport.tierTrace.l3.scores.characterConsistency ?? "-"}
                              </span>
                              <span>
                                道具连贯：{currentShot.latestJevReport.tierTrace.l3.scores.propContinuity ?? "-"}
                              </span>
                              <span>
                                动作完成度：{currentShot.latestJevReport.tierTrace.l3.scores.motionCompletion ?? "-"}
                              </span>
                            </div>
                          )}

                          {currentShot.latestJevReport?.tierTrace?.l3?.l3SkippedReason &&
                            currentShot.latestJevReport.tierTrace.l3.status === "skipped" && (
                              <p className="text-[11px] text-ink-3">
                                L3 视觉模型说明：{currentShot.latestJevReport.tierTrace.l3.l3SkippedReason}（可点击「深度质检」触发多模态视觉核验或人工确认）
                              </p>
                            )}

                          {currentShot.latestJevReport?.repairPlan && (
                            <p className="text-[11px] text-cinnabar">
                              修复建议：{currentShot.latestJevReport.repairPlan.patchHints.join("；")}
                              {currentShot.latestJevReport.repairPlan.preserveKeyframe
                                ? "（将保留已通过首帧）"
                                : ""}
                            </p>
                          )}

                          {currentShot.latestJevReport ? (
                            currentShot.latestJevReport.findings.length > 0 ? (
                              <ul className="space-y-1 text-[12px] text-ink-2">
                                {currentShot.latestJevReport.findings.map((f) => (
                                  <li key={f.findingId} className="flex items-start gap-2">
                                    <span
                                      className={`mt-0.5 rounded px-1.5 py-0.5 text-[10px] ${
                                        f.severity === "blocker"
                                          ? "bg-cinnabar/12 text-cinnabar"
                                          : "bg-amber-500/12 text-amber-800"
                                      }`}
                                    >
                                      {f.code}
                                    </span>
                                    <span>{f.summary}</span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="text-[12px] text-jade">
                                确定性硬规则与已启用评审层级全部通过，无连续性或合规阻断项。
                              </p>
                            )
                          ) : null}
                        </div>
                      )}

                      {/* ReferencePack 多图参考精细编排器（P2） */}
                      <StoryReferencePackEditor
                        shot={currentShot}
                        assets={detail.assets}
                        busy={Boolean(busyAction)}
                        onRecompile={(ov) => handleCompileShot(ov)}
                      />

                      {/* 可编辑 StoryFilm DSL 与三提示词表单 */}
                      <div className="rounded-2xl border border-line bg-paper/85 p-4 space-y-3">
                        <div className="flex items-center justify-between">
                          <h3 className="text-[13px] font-semibold">镜头导演设定与分离提示词（可编辑）</h3>
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleSaveShot()}
                            className="rounded-full border border-line bg-paper px-3 py-1 text-[12px] text-ink hover:border-cinnabar/50 disabled:opacity-50"
                          >
                            保存修改
                          </button>
                        </div>
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                          <label className="md:col-span-2 block space-y-1 text-[12px]">
                            <span className="text-ink-3">镜头叙事目的</span>
                            <input
                              value={draftPurpose}
                              onChange={(e) => setDraftPurpose(e.target.value)}
                              className="w-full rounded-lg border border-line bg-paper px-3 py-1.5 text-[13px] outline-none focus:border-cinnabar"
                            />
                          </label>
                          <div className="grid grid-cols-2 gap-2">
                            <label className="block space-y-1 text-[12px]">
                              <span className="text-ink-3">时长(秒)</span>
                              <input
                                type="number"
                                min={1}
                                max={15}
                                value={draftDuration}
                                onChange={(e) => setDraftDuration(Number(e.target.value) || 5)}
                                className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[13px] outline-none focus:border-cinnabar"
                              />
                            </label>
                            <label className="block space-y-1 text-[12px]">
                              <span className="text-ink-3">运镜</span>
                              <input
                                value={draftMotion}
                                onChange={(e) => setDraftMotion(e.target.value)}
                                className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[13px] outline-none focus:border-cinnabar"
                              />
                            </label>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                          <label className="block space-y-1 text-[12px]">
                            <span className="text-ink-3">景别（Framing）</span>
                            <select
                              aria-label="镜头景别"
                              value={draftFraming}
                              onChange={(e) => setDraftFraming(e.target.value)}
                              className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12px] outline-none focus:border-cinnabar"
                            >
                              <option value="extreme_wide">大远景 (extreme_wide)</option>
                              <option value="wide_establishing">建立全景 (wide_establishing)</option>
                              <option value="medium_shot">中景 (medium_shot)</option>
                              <option value="medium_closeup">中近景 (medium_closeup)</option>
                              <option value="close_up">单人特写 (close_up)</option>
                              <option value="extreme_closeup">道具大特写 (extreme_closeup)</option>
                            </select>
                          </label>
                          <label className="block space-y-1 text-[12px]">
                            <span className="text-ink-3">机位角度（Angle）</span>
                            <select
                              aria-label="镜头机位角度"
                              value={draftAngle}
                              onChange={(e) => setDraftAngle(e.target.value)}
                              className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12px] outline-none focus:border-cinnabar"
                            >
                              <option value="eye_level">平视机位 (eye_level)</option>
                              <option value="high_angle">高位俯拍 (high_angle)</option>
                              <option value="low_angle">低位仰拍 (low_angle)</option>
                              <option value="over_shoulder_left">过左肩正打 (OTS-L)</option>
                              <option value="over_shoulder_right">过右肩反打 (OTS-R)</option>
                              <option value="dutch_angle">悬疑倾斜角 (dutch_angle)</option>
                              <option value="top_down_insert">垂直道具特写 (top_down_insert)</option>
                            </select>
                          </label>
                          <label className="block space-y-1 text-[12px]">
                            <span className="text-ink-3">对白说话人（自动绑定角色音色）</span>
                            <select
                              aria-label="对白说话角色"
                              value={draftSpeakerId}
                              onChange={(e) => setDraftSpeakerId(e.target.value)}
                              className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12px] outline-none focus:border-cinnabar"
                            >
                              <option value="">自动匹配</option>
                              {detail.assets
                                .filter((a) => a.assetFamily === "character")
                                .map((ch) => (
                                  <option key={ch.assetId} value={ch.assetId}>
                                    {ch.name}（{ch.canonicalSpec?.voiceId ?? "auto"}）
                                  </option>
                                ))}
                            </select>
                          </label>
                        </div>
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          <label className="block space-y-1 text-[12px]">
                            <span className="text-ink-3">主体表演与动作</span>
                            <input
                              value={draftAction}
                              onChange={(e) => setDraftAction(e.target.value)}
                              className="w-full rounded-lg border border-line bg-paper px-3 py-1.5 text-[13px] outline-none focus:border-cinnabar"
                            />
                          </label>
                          <label className="block space-y-1 text-[12px]">
                            <span className="text-ink-3">对白 / 字幕</span>
                            <input
                              value={draftDialogue}
                              onChange={(e) => setDraftDialogue(e.target.value)}
                              placeholder="无对白可留空"
                              className="w-full rounded-lg border border-line bg-paper px-3 py-1.5 text-[13px] outline-none focus:border-cinnabar"
                            />
                          </label>
                        </div>
                        {currentShot.compiledPrompts && (
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                            <label className="block space-y-1 text-[12px]">
                              <span className="text-ink-3">视觉首帧提示词（静态起始态）</span>
                              <textarea
                                rows={3}
                                value={draftVisualPrompt}
                                onChange={(e) => setDraftVisualPrompt(e.target.value)}
                                className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-[12px] outline-none focus:border-cinnabar"
                              />
                            </label>
                            <label className="block space-y-1 text-[12px]">
                              <span className="text-ink-3">视频运动提示词（首帧后运镜与动作）</span>
                              <textarea
                                rows={3}
                                value={draftMotionPrompt}
                                onChange={(e) => setDraftMotionPrompt(e.target.value)}
                                className="w-full rounded-lg border border-line bg-paper px-3 py-2 text-[12px] outline-none focus:border-cinnabar"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: 全局资产与时间态 */}
            {tab === "assets" && (
              <div className="min-h-0 flex-1 overflow-y-auto p-6">
                <div className="mx-auto grid max-w-5xl grid-cols-1 gap-4 md:grid-cols-2">
                  {detail.assets.map((asset) => (
                    <article
                      key={asset.assetId}
                      className="flex flex-col gap-3 rounded-2xl border border-line bg-paper/85 p-4"
                    >
                      <div className="flex items-start gap-3">
                        <div className="h-24 w-24 shrink-0 overflow-hidden rounded-xl border border-line bg-paper-3/60">
                          {asset.previewPath ? (
                            <img
                              src={saiosAssetUrl(asset.previewPath)}
                              alt={asset.name}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="grid h-full w-full place-items-center text-[11px] text-ink-3">
                              待生成定妆
                            </div>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[15px] font-semibold">{asset.name}</span>
                            <span className="rounded-full border border-line bg-paper-3/60 px-2 py-0.5 text-[11px] text-ink-2">
                              {FAMILY_LABELS[asset.assetFamily] ?? asset.assetFamily} · v{asset.activeVersionNo}
                            </span>
                          </div>
                          <textarea
                            aria-label={`编辑${asset.name}视觉锁定提示词`}
                            rows={2}
                            value={assetPromptDrafts[asset.assetId] ?? asset.canonicalSpec?.identityLockPrompt ?? ""}
                            onChange={(e) =>
                              setAssetPromptDrafts((prev) => ({
                                ...prev,
                                [asset.assetId]: e.target.value,
                              }))
                            }
                            placeholder="填写性别、年龄、发型、服装与随身器物锚点；点击保存或生成定妆图同步锁定规格"
                            className="mt-1.5 w-full resize-none rounded-lg border border-line/80 bg-paper px-2 py-1 text-[11px] leading-relaxed text-ink-2 outline-none focus:border-cinnabar"
                          />
                          {asset.assetFamily === "character" && (
                            <div className="mt-1.5 flex items-center gap-2 text-[11px]">
                              <span className="shrink-0 text-ink-3">专属音色</span>
                              <select
                                aria-label={`选择${asset.name}专属配音音色`}
                                value={assetVoiceDrafts[asset.assetId] ?? asset.canonicalSpec?.voiceId ?? ""}
                                onChange={(e) =>
                                  setAssetVoiceDrafts((prev) => ({
                                    ...prev,
                                    [asset.assetId]: e.target.value,
                                  }))
                                }
                                className="min-w-0 flex-1 rounded-lg border border-line/80 bg-paper px-2 py-1 text-[11px] text-ink outline-none focus:border-cinnabar"
                              >
                                <option value="">按角色自动匹配</option>
                                <option value="anna">anna · 女声（沉稳冷冽）</option>
                                <option value="claire">claire · 女声（温柔细腻）</option>
                                <option value="bella">bella · 女声（热烈明快）</option>
                                <option value="diana">diana · 女声（清脆活泼）</option>
                                <option value="alex">alex · 男声（沉稳青年）</option>
                                <option value="benjamin">benjamin · 男声（低沉厚重）</option>
                                <option value="charles">charles · 男声（磁性成熟）</option>
                                <option value="david">david · 男声（爽朗少年）</option>
                              </select>
                              <button
                                type="button"
                                disabled={Boolean(busyAction)}
                                onClick={() => void handleSaveAssetSpec(asset.assetId)}
                                className="shrink-0 rounded-full border border-line bg-paper px-2.5 py-0.5 text-[11px] text-ink-2 hover:border-cinnabar/50 hover:text-ink disabled:opacity-50"
                              >
                                保存设定
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
                        <span className="text-[11px] text-ink-3">
                          {(asset.versions ?? []).length} 个版本 · {asset.storyStates.length} 个故事时刻状态
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => {
                              setStateFormAssetId((prev) => (prev === asset.assetId ? "" : asset.assetId));
                              setStateDay(1);
                              setStateOrder(Math.max(1, detail.shots.length > 0 ? 1 : 0));
                            }}
                            className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] text-ink-2 hover:border-ink/40 hover:text-ink disabled:opacity-50"
                          >
                            <Plus className="h-3 w-3" />
                            登记时间态
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleGenerateAssetVisual(asset.assetId)}
                            className="inline-flex items-center gap-1 rounded-full border border-cinnabar/40 bg-cinnabar/10 px-3 py-1 text-[12px] text-cinnabar hover:bg-cinnabar/15 disabled:opacity-50"
                          >
                            <Sparkles className="h-3 w-3" />
                            生成 / 升级定妆图
                          </button>
                        </div>
                      </div>

                      {/* P2：历史定妆版本切换条 */}
                      {(asset.versions ?? []).length > 0 && (
                        <div className="space-y-1.5 rounded-xl border border-line/60 bg-paper/70 p-2.5">
                          <div className="flex items-center gap-1 text-[11px] font-medium text-ink-2">
                            <History className="h-3 w-3 text-ink-3" aria-hidden="true" />
                            版本历史（切换自动精确标脏下游镜头）
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {(asset.versions ?? []).map((ver) => (
                              <div
                                key={ver.versionId}
                                className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${
                                  ver.isActive
                                    ? "border-jade/50 bg-jade/10 text-jade font-medium"
                                    : "border-line bg-paper text-ink-2"
                                }`}
                              >
                                {ver.previewPath && (
                                  <img
                                    src={saiosAssetUrl(ver.previewPath)}
                                    alt={`v${ver.versionNo}`}
                                    className="h-5 w-5 rounded object-cover"
                                  />
                                )}
                                <span className="mono">v{ver.versionNo}</span>
                                {ver.isActive ? (
                                  <span className="text-[10px]">当前</span>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={Boolean(busyAction)}
                                    onClick={() =>
                                      void handleActivateAssetVersion(
                                        asset.assetId,
                                        ver.versionId,
                                        ver.versionNo,
                                      )
                                    }
                                    className="rounded bg-ink px-1.5 py-0.5 text-[10px] font-medium !text-[#FAF6EE] hover:opacity-90 disabled:opacity-50"
                                  >
                                    切回
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* P2：内联登记故事时刻状态表单 */}
                      {stateFormAssetId === asset.assetId && (
                        <div className="space-y-2 rounded-xl border border-cinnabar/35 bg-paper p-3 text-[12px]">
                          <div className="flex items-center gap-2">
                            <label className="flex items-center gap-1 text-[11px] text-ink-2">
                              第
                              <input
                                type="number"
                                min={1}
                                value={stateDay}
                                onChange={(e) => setStateDay(Number(e.target.value) || 1)}
                                className="w-12 rounded border border-line bg-paper px-1.5 py-0.5 text-center text-[11px] outline-none"
                              />
                              天
                            </label>
                            <label className="flex items-center gap-1 text-[11px] text-ink-2">
                              时刻序 #
                              <input
                                type="number"
                                min={0}
                                value={stateOrder}
                                onChange={(e) => setStateOrder(Math.max(0, Number(e.target.value) || 0))}
                                className="w-14 rounded border border-line bg-paper px-1.5 py-0.5 text-center text-[11px] outline-none"
                              />
                            </label>
                          </div>
                          <input
                            value={stateInput}
                            onChange={(e) => setStateInput(e.target.value)}
                            placeholder="如：持有人=林砚, 磨损=轻度划痕（或 JSON）"
                            className="w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[11px] outline-none focus:border-cinnabar"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setStateFormAssetId("")}
                              className="rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] text-ink-3 hover:text-ink"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busyAction) || !stateInput.trim()}
                              onClick={() => void handleUpsertAssetState(asset.assetId)}
                              className="rounded-full bg-ink px-3 py-1 text-[11px] font-medium !text-[#FAF6EE] hover:opacity-90 disabled:opacity-50"
                            >
                              保存并同步下游
                            </button>
                          </div>
                        </div>
                      )}

                      {asset.storyStates.length > 0 && (
                        <div className="space-y-1 rounded-xl bg-paper-3/40 p-2.5 text-[11px] text-ink-2">
                          {asset.storyStates.map((st) => (
                            <div
                              key={st.stateId}
                              className={`flex items-start justify-between gap-2 ${
                                st.commitStatus === "rolled_back" ? "opacity-55 line-through" : ""
                              }`}
                            >
                              <span className="mono shrink-0 text-ink-3">
                                D{st.validFromDay}·#{st.validFromOrder}
                                {st.causedByShotId ? ` (${st.causedByShotId})` : " (初始/手动)"}
                              </span>
                              <span className="truncate" title={JSON.stringify(st.statePayload)}>
                                {JSON.stringify(st.statePayload)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              </div>
            )}

            {/* Tab 4: 技术体检与免费局部修复 */}
            {tab === "checkup" && (
              <div className="min-h-0 flex-1 overflow-y-auto">
                <VideoCheckupPanel
                  storyId={detail.story.storyId}
                  currentShot={currentShot}
                  shots={detail.shots}
                  onBusy={(label) => setBusyAction(label ?? "")}
                  onOpenShots={() => setTab("shots")}
                  onNotice={(message) => {
                    setError("");
                    setNotice(message);
                  }}
                />
              </div>
            )}

            {/* Tab 3: 三层叙事知识图谱、故事圣经与成片导出 */}
            {tab === "bible" && (
              <div className="min-h-0 flex-1 overflow-y-auto p-6">
                <div className="mx-auto max-w-5xl space-y-5">
                  <StoryNkgPanel
                    storyId={detail.story.storyId}
                    shots={detail.shots}
                    clues={detail.clues}
                    refreshNonce={nkgRefreshNonce}
                    onNotice={(msg) => {
                      setError("");
                      setNotice(msg);
                    }}
                    onError={(msg) => setError(msg)}
                  />

                  <StoryExperiencePanel
                    experiences={detail.experiences ?? []}
                    busy={Boolean(busyAction)}
                    onCreate={(args) => handleExperienceCreate(args)}
                    onUpdateStatus={(id, st) => handleExperienceUpdateStatus(id, st)}
                    onDelete={(id) => handleExperienceDelete(id)}
                  />

                  <div className="rounded-2xl border border-line bg-paper/85 p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[15px] font-semibold">
                        Story Bible · v{detail.story.bibleVersion}
                      </h3>
                      <span className="text-[12px] text-ink-3">
                        知识图谱实体 {detail.nkgSummary.entities} · 角色认知记录 {detail.nkgSummary.knowledgeRecords}
                      </span>
                    </div>
                    <p className="text-[13px] leading-relaxed text-ink-2">
                      {String(
                        (detail.story.bible?.storyOverview as { logline?: string } | undefined)?.logline ??
                          detail.story.adaptationPolicy?.visualStyleSummary ??
                          "暂无故事梗概",
                      )}
                    </p>
                    {typeof (detail.story.bible?.storyOverview as { screenplayText?: string } | undefined)
                      ?.screenplayText === "string" &&
                      String(
                        (detail.story.bible?.storyOverview as { screenplayText?: string } | undefined)
                          ?.screenplayText,
                      ).trim().length > 0 && (
                        <details className="rounded-xl border border-line/70 bg-paper p-3 text-[12px]">
                          <summary className="cursor-pointer font-medium text-ink">
                            查看本集影视分场剧本（Screenplay）
                          </summary>
                          <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-ink-2">
                            {String(
                              (detail.story.bible?.storyOverview as { screenplayText?: string } | undefined)
                                ?.screenplayText,
                            )}
                          </pre>
                        </details>
                      )}
                  </div>

                  <div className="rounded-2xl border border-line bg-paper/85 p-5 space-y-3">
                    <h3 className="text-[14px] font-semibold">伏笔与线索追踪（Clue Registry）</h3>
                    {detail.clues.length === 0 ? (
                      <p className="text-[12px] text-ink-3">暂无登记伏笔</p>
                    ) : (
                      <div className="space-y-2">
                        {detail.clues.map((c) => (
                          <div
                            key={c.clueId}
                            className="flex items-center justify-between gap-3 rounded-xl border border-line/70 bg-paper px-3.5 py-2.5 text-[12px]"
                          >
                            <div>
                              <span className="mono mr-2 text-ink-3">{c.clueId}</span>
                              <span>{c.description}</span>
                            </div>
                            <span className="shrink-0 rounded-full border border-line bg-paper-3/60 px-2.5 py-0.5 text-[11px]">
                              {c.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-2xl border border-line bg-paper/85 p-5 space-y-3">
                    <h3 className="text-[14px] font-semibold">已导出整集 MP4 成片</h3>
                    {detail.exports.length === 0 ? (
                      <p className="text-[12px] text-ink-3">
                        还没有导出记录。完成镜头生成后，点击右上角「导出整集 MP4」即可用 FFmpeg 合成可播放成片。
                      </p>
                    ) : (
                      <div className="space-y-4">
                        {detail.exports.map((ex) => (
                          <div key={ex.eventId} className="space-y-2 rounded-xl border border-line bg-paper p-3">
                            <div className="flex items-center justify-between text-[12px] text-ink-2">
                              <span className="truncate">{ex.path}</span>
                              <span className="shrink-0 flex items-center gap-2">
                                <span>
                                  {ex.shotCount ?? 0} 镜 · {(ex.durationSec ?? 0).toFixed(1)}s
                                  {ex.hasAudio ? ` · 含音轨${ex.bgmMood && ex.bgmMood !== "none" ? `(${ex.bgmMood})` : ""}` : ""}
                                </span>
                                {onSendToBrowser && ex.path && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const mp4Path = ex.path ?? "";
                                      if (!mp4Path) return;
                                      onSendToBrowser({
                                        title: detail.story.title,
                                        body:
                                          detail.story.adaptationPolicy?.visualStyleSummary ||
                                          detail.story.adaptationPolicy?.genre ||
                                          "",
                                        files: [mp4Path],
                                        targetUrl: "https://creator.douyin.com/creator-micro/content/upload",
                                        goal: `将剧集成片「${detail.story.title}」上传到发布页并填写标题与简介，到发布按钮前停下确认`,
                                        sourceLabel: "剧集成片",
                                      });
                                    }}
                                    className="rounded-lg border border-jade/40 bg-jade/10 px-2.5 py-0.5 text-[11px] font-medium text-jade hover:bg-jade/15"
                                  >
                                    送入内置浏览器发版
                                  </button>
                                )}
                              </span>
                            </div>
                            {ex.path && (
                              <video
                                src={saiosAssetUrl(ex.path)}
                                controls
                                className="max-h-[360px] w-full rounded-lg bg-black"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="grid flex-1 place-items-center p-8 text-center">
            <div className="max-w-md space-y-4">
              <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-line bg-paper text-cinnabar">
                <Clapperboard className="h-7 w-7" />
              </div>
              <h2 className="text-[18px] font-semibold">小说转视频 · 智能影视生产台</h2>
              <p className="text-[13px] leading-relaxed text-ink-2">
                把短篇小说拆解为结构化 Story Bible、全局锁定资产、分离式首帧/运镜提示词，通过火山方舟 Seedance / 硅基流动 Wan2.2-14B 生成真实视频，并经三帧观测、JEV 审核与 Commit Barrier 提交后导出整集 MP4。
              </p>
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(true)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-cinnabar px-5 py-2.5 text-[13px] font-medium !text-[#FAF6EE] hover:opacity-90"
                >
                  <Plus className="h-4 w-4" />
                  从小说新建剧集
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleSeedGolden()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-paper px-4 py-2.5 text-[13px] text-ink hover:border-cinnabar/40"
                >
                  <Sparkles className="h-4 w-4 text-cinnabar" />
                  载入 12 镜《雨夜银戒》
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
