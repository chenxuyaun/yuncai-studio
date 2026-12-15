/**
 * AI Video OS 「时间线编辑」（#timeline）&「声音制作」（#audio）共用视图：
 * - 时间线编辑：左栏片段/字幕定位导航 + `<VideoOsMonitorBox>` 监视器 + 右栏片段变换/调色/字幕样式精细面板 + 8 轨 `<VideoOsTimelineStrip mode="full" />`；
 * - 声音制作：真实调用 `narrateNleTts` 合成 AI 口播并自动写入字幕 + `generateNleBgmPreset` 合成配乐与音效 + 3 音轨音量/闪避/淡入淡出调控与波形。
 */
import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  Captions,
  Download,
  FileAudio,
  Globe,
  Layers,
  LoaderCircle,
  Mic,
  Music2,
  Pause,
  Play,
  Plus,
  Scissors,
  Search,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from "lucide-react";
import { chatComplete } from "../../lib/api-chat";
import { computeRetainedSegments, parseSubtitleText } from "../../core/video/autocut-engine";
import {
  analyzeAutoCutMedia,
  pickAutoCutSubtitleFile,
  transcribeAutoCutMedia,
} from "../autocut/autocut-api";
import {
  downloadNleMusicTrack,
  extractNleAudioPeaks,
  generateNleBgmPreset,
  importNleMediaFile,
  narrateNleTts,
  pickNleMediaFiles,
  scanNleSmartCutShots,
  searchNleMusicLibrary,
  type NleDownloadedMusicResult,
  type NleMusicLibraryTrack,
} from "../nle/nle-api";
import { isTauriEnv, saiosAssetUrl } from "../../saios/saios-api";
import {
  composeSmartMashupFromShots,
  computeEnergyArcSegments,
  detectBeatTimestampsFromPeaks,
  resolveProjectBeatMarkers,
  snapV1AndOverlaysToBeats,
} from "../nle/nle-beat-sync";
import {
  computeV1TimelineLayout,
  createTextOverlayClip,
  extractAudioFromVideoClip,
  formatNleTimecode,
  makeNleId,
  resolveMasterClockTarget,
  splitSubtitleCueAtTimelineTime,
} from "../nle/nle-engine";
import {
  NLE_COLOR_PRESETS,
  NLE_MOTION_PRESETS,
  NLE_SUBTITLE_PRESETS,
  NLE_TEXT_OVERLAY_TEMPLATES,
  type NleAudioGenPreset,
  type NleAudioRole,
  type NleColorPreset,
  type NleEditableSnapshot,
  type NleFitMode,
  type NleMotionPreset,
  type NleSubtitleMode,
  type NleSubtitlePreset,
  type NleTextOverlayStyle,
} from "../nle/nle-types";
import { TACTILE_SPRING } from "../utils/tactile-motion";
import { VideoOsMonitorBox } from "./VideoOsMonitorBox";
import { VideoOsTimelineStrip, VideoOsWaveform } from "./VideoOsTimelineStrip";
import type { VideoOsViewContext } from "./video-os-types";

interface Props {
  ctx: VideoOsViewContext;
  viewMode: "timeline" | "audio";
  canUndo: boolean;
  canRedo?: boolean;
  onUndo: () => void;
  onRedo?: () => void;
  onSplitAtPlayhead: () => void;
  onDuplicateSelectedShot?: () => void;
  onDeleteSelectedShot: () => void;
  onReorderV1: (fromIdx: number, toIdx: number) => void;
  onToggleTrackPref: (kind: "locked" | "hidden", trackKey: string) => void;
  onRestoreSnapshot?: (snap: NleEditableSnapshot) => void;
}

const BGM_PRESETS: { id: NleAudioGenPreset; label: string; hint: string }[] = [
  { id: "warm_piano", label: "温暖钢琴(预览)", hint: "本地合成 I-V-vi-IV 和弦分解预览，正式发片请使用上方免版权曲库或本地歌曲" },
  { id: "lofi_pulse", label: "轻律节拍(预览)", hint: "本地合成 120BPM 四和弦轻律动预览，可按波形直接卡点" },
  { id: "flash_groove", label: "快闪鼓点(预览)", hint: "本地合成 124BPM 前缓后燃动漫快闪节拍预览（建议正式版换真歌）" },
  { id: "rain_ambient", label: "雨声氛围", hint: "本地柔和雨夜环境声" },
  { id: "tense_pad", label: "悬疑铺底", hint: "本地低频悬疑氛围铺底" },
];

const SFX_PRESETS: { id: NleAudioGenPreset; label: string }[] = [
  { id: "sfx_whoosh", label: "转场风声" },
  { id: "sfx_pop", label: "气泡弹出" },
  { id: "sfx_ding", label: "要点提示" },
  { id: "sfx_boom", label: "重击落地" },
];

export function VideoOsTimelineAudioView({
  ctx,
  viewMode,
  canUndo,
  canRedo = false,
  onUndo,
  onRedo,
  onSplitAtPlayhead,
  onDuplicateSelectedShot,
  onDeleteSelectedShot,
  onReorderV1,
  onToggleTrackPref,
}: Props) {
  const { state, shotIndex, currentTime, playing } = ctx;
  const { slots, totalDurationSec } = computeV1TimelineLayout(state.videoTrack);
  const activeClip = state.videoTrack[shotIndex] ?? state.videoTrack[0] ?? null;

  const leadAudioClip = state.bgmTrack[0] ?? state.voiceoverTrack[0] ?? null;
  const energyArcSegments = (() => {
    const peaks = leadAudioClip?.waveformPeaks ?? [];
    if (peaks.length < 4) return [];
    const span = leadAudioClip
      ? Math.max(1, leadAudioClip.sourceEnd - leadAudioClip.sourceStart)
      : Math.max(4, totalDurationSec);
    return computeEnergyArcSegments(peaks, span, 28);
  })();

  const [ttsText, setTtsText] = useState(() => {
    const subs = state.subtitleTrack.map((s) => s.text).filter(Boolean).join("。");
    if (subs) return subs;
    const sceneSpeech = (state.videoOsMeta?.scenes ?? [])
      .map((sc) => {
        const hit = sc.scriptText.match(/【口播】([^\n]+)/);
        return hit ? hit[1]!.trim() : "";
      })
      .filter(Boolean)
      .join(" ");
    if (sceneSpeech) return sceneSpeech;
    return "";
  });
  const [ttsGenerating, setTtsGenerating] = useState(false);
  const [deAiBusy, setDeAiBusy] = useState(false);
  const [bgmGenerating, setBgmGenerating] = useState(false);
  const [audioOpBusy, setAudioOpBusy] = useState(false);
  const [leftTab, setLeftTab] = useState<"clips" | "subs" | "overlays">("clips");
  const [lastBeatSummary, setLastBeatSummary] = useState<{ beats: number; clips: number; mode?: string } | null>(null);

  // 在线免版权音乐库检索与试听状态
  const [musicQuery, setMusicQuery] = useState("");
  const [musicSource, setMusicSource] = useState<"all" | "openverse" | "archive">("all");
  const [musicSearching, setMusicSearching] = useState(false);
  const [musicResults, setMusicResults] = useState<NleMusicLibraryTrack[]>([]);
  const [musicEffectiveQuery, setMusicEffectiveQuery] = useState("");
  const [musicWarning, setMusicWarning] = useState("");
  const [downloadingTrackId, setDownloadingTrackId] = useState<string | null>(null);
  const [previewLoadingTrackId, setPreviewLoadingTrackId] = useState<string | null>(null);
  const [previewingTrackId, setPreviewingTrackId] = useState<string | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewCacheRef = useRef<Map<string, NleDownloadedMusicResult>>(new Map());
  const previewReqSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current.src = "";
        previewAudioRef.current = null;
      }
    };
  }, []);

  const handleImportSubtitleFile = async () => {
    try {
      const picked = await pickAutoCutSubtitleFile();
      if (!picked?.content) return;
      const cues = parseSubtitleText(picked.content);
      if (cues.length === 0) {
        ctx.onError("未能从字幕文件解析出有效时间码条目");
        return;
      }
      ctx.onCommitState((prev) => ({
        ...prev,
        subtitleTrack: cues.map((c) => ({
          id: c.id || makeNleId("sub"),
          start: c.start,
          end: c.end,
          text: c.text,
          speaker: c.speaker,
        })),
      }), `导入字幕文件「${picked.name}」`);
      ctx.onNotify(`已导入 ${cues.length} 条外部字幕（${picked.name}）`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSplitSubtitleAtPlayhead = () => {
    ctx.onCommitState((prev) => {
      const nextSubs = splitSubtitleCueAtTimelineTime(prev.subtitleTrack, currentTime);
      return nextSubs ? { ...prev, subtitleTrack: nextSubs } : prev;
    }, `在 ${currentTime.toFixed(1)}s 切分字幕`);
  };

  const handleAddTextOverlay = (style: NleTextOverlayStyle) => {
    const clip = createTextOverlayClip(style, currentTime, 2.5);
    ctx.onCommitState((prev) => ({
      ...prev,
      overlayTrack: [...(prev.overlayTrack ?? []), clip],
    }), `添加花字「${clip.label}」`);
    setLeftTab("overlays");
    ctx.onNotify(`已在 ${formatNleTimecode(currentTime)} 插入「${clip.label}」`);
  };

  const handleImportExternalBgm = async () => {
    try {
      const paths = await pickNleMediaFiles("audio");
      if (paths.length === 0) return;
      const imported = await importNleMediaFile(paths[0]);
      ctx.onCommitState((prev) => ({
        ...prev,
        assets: prev.assets.some((x) => x.sourcePath === imported.sourcePath)
          ? prev.assets
          : [...prev.assets, imported],
        bgmTrack: [
          ...prev.bgmTrack,
          {
            id: makeNleId("bgm"),
            assetId: imported.id,
            sourcePath: imported.sourcePath,
            label: imported.name.replace(/\.[^.]+$/, ""),
            timelineStart: 0,
            sourceStart: 0,
            sourceEnd: imported.durationSec || Math.max(12, totalDurationSec),
            sourceDuration: imported.durationSec || 180,
            volume: 0.55,
            fadeIn: 0.5,
            fadeOut: 1.0,
            duckOnSpeech: true,
            waveformPeaks: imported.waveformPeaks,
          },
        ],
      }), `导入外部配乐「${imported.name}」`);
      ctx.onNotify(`已导入外部音乐「${imported.name}」到 A2 配乐轨`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTranscribeActiveVideo = async () => {
    const vid = activeClip?.mediaType === "video" ? activeClip : state.videoTrack.find((v) => v.mediaType === "video");
    if (!vid) {
      ctx.onError("当前时间线暂无实拍视频片段可提取语音");
      return;
    }
    setAudioOpBusy(true);
    try {
      const res = await transcribeAutoCutMedia(vid.sourcePath);
      if (res.cues.length === 0) {
        ctx.onNotify("未识别到人声台词");
        return;
      }
      ctx.onCommitState((prev) => ({
        ...prev,
        subtitleTrack: [
          ...prev.subtitleTrack,
          ...res.cues.map((c) => ({
            id: c.id || makeNleId("sub"),
            start: c.start,
            end: c.end,
            text: c.text,
            speaker: c.speaker,
          })),
        ],
      }), `提取 ${res.cues.length} 条语音字幕`);
      ctx.onNotify(`已从「${vid.label}」提取 ${res.cues.length} 条时间轴字幕`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setAudioOpBusy(false);
    }
  };

  const handleTrimSilencesActiveVideo = async () => {
    const vid = activeClip?.mediaType === "video" ? activeClip : state.videoTrack.find((v) => v.mediaType === "video");
    if (!vid) {
      ctx.onError("当前时间线暂无视频片段可供静音切分");
      return;
    }
    setAudioOpBusy(true);
    try {
      const res = await analyzeAutoCutMedia({ sourcePath: vid.sourcePath });
      const accepted = res.suggestions.map((s) => s.id);
      const retained = computeRetainedSegments(res.probe.durationSec, res.suggestions, accepted);
      if (retained.length <= 1) {
        ctx.onNotify("未检测到明显停顿静音区间，画面保持紧凑");
        return;
      }
      ctx.onCommitState((prev) => {
        const asset = prev.assets.find((a) => a.sourcePath === vid.sourcePath);
        const newClips = retained.map((seg, idx) => ({
          ...vid,
          id: makeNleId("vclip"),
          label: `${vid.label} #${idx + 1}`,
          sourceStart: seg.start,
          sourceEnd: seg.end,
          sourceDuration: res.probe.durationSec,
          thumbs: asset?.thumbs ?? vid.thumbs,
        }));
        const idx = prev.videoTrack.findIndex((c) => c.id === vid.id);
        return {
          ...prev,
          videoTrack: [
            ...prev.videoTrack.slice(0, idx),
            ...newClips,
            ...prev.videoTrack.slice(idx + 1),
          ],
        };
      }, `智能剔除静音气口拆为 ${retained.length} 段`);
      ctx.onNotify(`已自动剔除静音停顿，原片段拆分为 ${retained.length} 个紧凑镜头`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setAudioOpBusy(false);
    }
  };

  const updateClip = (patch: Partial<NonNullable<typeof activeClip>>, note?: string) => {
    if (!activeClip) return;
    ctx.onCommitState(
      (prev) => ({
        ...prev,
        videoTrack: prev.videoTrack.map((c) => (c.id === activeClip.id ? { ...c, ...patch } : c)),
      }),
      note,
    );
  };

  const handleBeatSyncTimeline = async () => {
    const leadClip = state.bgmTrack[0] ?? state.voiceoverTrack[0];
    if (!leadClip) {
      ctx.onError("请先在配乐或口播轨道导入/下载音频后再执行鼓点卡点");
      return;
    }
    const candidatePaths = Array.from(
      new Set([
        ...state.videoTrack.map((c) => c.sourcePath),
        ...state.assets
          .filter((a) => a.mediaType === "video" || a.mediaType === "image")
          .map((a) => a.sourcePath),
      ].filter(Boolean)),
    );
    if (state.videoTrack.length === 0 && candidatePaths.length === 0) {
      ctx.onError("当前 V1 主轨还没有画面镜头，请先去「分镜与故事板 → 按分场剧本批量补齐画面」或「资产库」加入镜头后再卡点");
      return;
    }
    setAudioOpBusy(true);
    try {
      let peaks = leadClip.waveformPeaks ?? [];
      if (peaks.length < 8) {
        peaks = await extractNleAudioPeaks(leadClip.sourcePath, 96);
      }
      const clipSpan = Math.max(1, leadClip.sourceEnd - leadClip.sourceStart);
      const clock = resolveMasterClockTarget(state);
      const resolvedBeats = resolveProjectBeatMarkers(state, 0.55);
      const beats =
        resolvedBeats.length > 0
          ? resolvedBeats.map((b) => b - (state.bgmTrack[0]?.timelineStart ?? 0))
          : detectBeatTimestampsFromPeaks(peaks, clipSpan, { minGapSec: 0.55 });
      if (beats.length === 0 && state.voiceoverTrack.length === 0) {
        ctx.onError("未能识别到足够鼓点，请确认音频包含有效节奏");
        return;
      }
      const absBeats =
        resolvedBeats.length > 0
          ? resolvedBeats
          : beats.map((b) => leadClip.timelineStart + b);
      const allowFlash = Boolean(state.timelinePolicy?.allowFastCutFlash && clock.masterClock === "music");

      // 先做 FFmpeg 自然镜切分 + 可选 VLM/JEV 看图评分，再在单镜内部不跨切点完成对齐（口播模式保护人声不截短）
      const scanGoal =
        [
          state.videoOsMeta?.creationIntent,
          state.title,
          state.videoOsMeta?.brief?.genre,
          state.videoOsMeta?.brief?.mood,
        ]
          .filter(Boolean)
          .join(" · ") || "画面叙事与节奏连贯";
      const preserveStoryboardOrder =
        clock.masterClock === "voiceover" &&
        state.videoTrack.length >= 2 &&
        (state.videoTrack.every((v) => v.mediaType === "image") ||
          state.videoTrack.every((v) => typeof v.sceneIndex === "number"));

      const scanRes =
        !preserveStoryboardOrder && isTauriEnv() && candidatePaths.length > 0
          ? await scanNleSmartCutShots(
              candidatePaths,
              scanGoal,
              true,
            ).catch(() => null)
          : null;

      const modeLabel =
        scanRes?.source === "vision+jev"
          ? "自然镜+VLM+JEV"
          : scanRes?.source === "vision"
            ? "自然镜+VLM"
            : scanRes?.source === "jev+scene_detect"
              ? "自然镜+JEV"
              : scanRes?.shots?.length
                ? "自然镜切分"
                : clock.masterClock === "voiceover"
                  ? "人声对齐"
                  : "能量节拍";

      const syncedPreview =
        scanRes && scanRes.shots.length > 0
          ? composeSmartMashupFromShots(state, scanRes.shots, absBeats, peaks, {
              fastCutFlash: allowFlash,
              editingGrammar: state.timelinePolicy?.editingGrammar ?? "film_v2",
            })
          : snapV1AndOverlaysToBeats(state, absBeats, { fastCutFlash: allowFlash });
      const snappedCount = syncedPreview.snappedClips;

      ctx.onCommitState((prev) => {
        const synced =
          scanRes && scanRes.shots.length > 0
            ? composeSmartMashupFromShots(prev, scanRes.shots, absBeats, peaks, {
                fastCutFlash: allowFlash,
                editingGrammar: prev.timelinePolicy?.editingGrammar ?? "film_v2",
              })
            : snapV1AndOverlaysToBeats(prev, absBeats, { fastCutFlash: allowFlash });
        return {
          ...synced.nextState,
          bgmTrack: synced.nextState.bgmTrack.map((c) =>
            c.id === leadClip.id ? { ...c, waveformPeaks: peaks } : c,
          ),
          voiceoverTrack: synced.nextState.voiceoverTrack.map((c) =>
            c.id === leadClip.id ? { ...c, waveformPeaks: peaks } : c,
          ),
        };
      }, `智能切镜卡点 (${beats.length} 拍 · ${modeLabel})`);
      setLastBeatSummary({ beats: beats.length, clips: snappedCount, mode: modeLabel });
      ctx.onNotify(
        scanRes && scanRes.shots.length > 0
          ? `已完成「${modeLabel}」（识别 ${scanRes.shots.length} 个自然镜，避开原片内切点），按音乐起伏排出 ${snappedCount} 镜平滑卡点`
          : `已识别 ${beats.length} 个强鼓点并按音乐能量完成 ${snappedCount} 镜 V1、V2 与 T1 对齐`,
      );
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setAudioOpBusy(false);
    }
  };

  const handleSearchOnlineMusic = async (overrideQuery?: string) => {
    const q = (overrideQuery ?? musicQuery).trim();
    if (!q || musicSearching) return;
    if (overrideQuery !== undefined) setMusicQuery(overrideQuery);
    setMusicSearching(true);
    setMusicWarning("");
    try {
      const res = await searchNleMusicLibrary(q, musicSource, 1);
      setMusicResults(res.tracks);
      setMusicEffectiveQuery(res.effectiveQuery);
      if (res.tracks.length === 0) {
        setMusicWarning(
          res.warnings[0] ||
            `免版权 CC 曲库未收录「${q}」（如商业/动漫原声带版权曲）；可点上方风格词搜相似氛围，或点下方「导入 MP3/WAV 配乐」使用本地文件。`,
        );
      } else if (res.warnings.length > 0) {
        setMusicWarning(`部分源提示：${res.warnings[0]}`);
      }
    } catch (err) {
      setMusicWarning(err instanceof Error ? err.message : String(err));
    } finally {
      setMusicSearching(false);
    }
  };

  const playLocalCachedTrack = async (track: NleMusicLibraryTrack, seq: number) => {
    let cached = previewCacheRef.current.get(track.streamUrl);
    if (!cached) {
      setPreviewLoadingTrackId(track.id);
      try {
        cached = await downloadNleMusicTrack(track.streamUrl, track.title);
        previewCacheRef.current.set(track.streamUrl, cached);
      } catch (err) {
        if (previewReqSeqRef.current === seq) {
          setPreviewingTrackId(null);
          setMusicWarning(`试听拉取失败：${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      } finally {
        if (previewReqSeqRef.current === seq) {
          setPreviewLoadingTrackId(null);
        }
      }
    }
    if (previewReqSeqRef.current !== seq || !previewAudioRef.current) return;
    previewAudioRef.current.src = saiosAssetUrl(cached.sourcePath);
    setPreviewingTrackId(track.id);
    try {
      await previewAudioRef.current.play();
    } catch (err) {
      if (previewReqSeqRef.current === seq) {
        setPreviewingTrackId(null);
        setMusicWarning(`试听播放受阻（${err instanceof Error ? err.message : "blocked"}），可直接点击「入轨 A2」`);
      }
    }
  };

  const handleTogglePreviewTrack = async (track: NleMusicLibraryTrack) => {
    if (previewingTrackId === track.id) {
      previewReqSeqRef.current += 1;
      previewAudioRef.current?.pause();
      setPreviewingTrackId(null);
      return;
    }

    const seq = ++previewReqSeqRef.current;
    previewAudioRef.current?.pause();
    setPreviewingTrackId(null);
    setMusicWarning("");

    if (!previewAudioRef.current) {
      previewAudioRef.current = new Audio();
      previewAudioRef.current.addEventListener("ended", () => setPreviewingTrackId(null));
    }

    const cached = previewCacheRef.current.get(track.streamUrl);
    if (cached) {
      previewAudioRef.current.onerror = () => {
        if (previewReqSeqRef.current === seq) {
          setPreviewingTrackId(null);
          setMusicWarning("音频解码或加载受阻，可点击「入轨 A2」或换一首重试");
        }
      };
      previewAudioRef.current.src = saiosAssetUrl(cached.sourcePath);
      setPreviewingTrackId(track.id);
      try {
        await previewAudioRef.current.play();
      } catch {
        if (previewReqSeqRef.current === seq) setPreviewingTrackId(null);
      }
      return;
    }

    // Stream directly first (sub-second start via CSP-whitelisted media-src); fall back to Rust cache if blocked.
    previewAudioRef.current.onerror = () => {
      if (previewReqSeqRef.current !== seq) return;
      if (isTauriEnv()) {
        previewAudioRef.current!.onerror = null;
        void playLocalCachedTrack(track, seq);
      } else {
        setPreviewingTrackId(null);
        setMusicWarning("当前浏览器内核拦截了外链试听，可下载本地后导入 A2 播放");
      }
    };
    previewAudioRef.current.src = track.streamUrl;
    setPreviewingTrackId(track.id);
    try {
      await previewAudioRef.current.play();
    } catch {
      if (previewReqSeqRef.current !== seq) return;
      if (isTauriEnv()) {
        previewAudioRef.current.onerror = null;
        await playLocalCachedTrack(track, seq);
      } else {
        setPreviewingTrackId(null);
        setMusicWarning("当前浏览器内核拦截了外链试听，可下载本地后导入 A2 播放");
      }
    }
  };

  const handleDownloadTrackToA2 = async (track: NleMusicLibraryTrack) => {
    if (downloadingTrackId) return;
    setDownloadingTrackId(track.id);
    try {
      let dl = previewCacheRef.current.get(track.streamUrl);
      if (!dl) {
        dl = await downloadNleMusicTrack(track.streamUrl, track.title);
        previewCacheRef.current.set(track.streamUrl, dl);
      }
      ctx.onCommitState((prev) => ({
        ...prev,
        bgmTrack: [
          ...prev.bgmTrack,
          {
            id: makeNleId("bgm"),
            sourcePath: dl.sourcePath,
            label: dl.label,
            timelineStart: 0,
            sourceStart: 0,
            sourceEnd: Math.max(4, Math.min(dl.durationSec, Math.max(24, totalDurationSec || 24))),
            sourceDuration: dl.durationSec,
            volume: 0.58,
            fadeIn: 0.5,
            fadeOut: 1.0,
            duckOnSpeech: true,
            waveformPeaks: dl.waveformPeaks,
          },
        ],
      }), `导入在线配乐「${dl.label}」`);
      ctx.onNotify(`已下载「${dl.label}」（${dl.durationSec.toFixed(1)}s）到 A2 配乐轨，可直接点击「按音乐鼓点卡点排镜」`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingTrackId(null);
    }
  };

  const handleDeAiVoiceoverText = async (mode: "speech" | "natural" = "natural") => {
    const clean = ttsText.trim();
    if (!clean || deAiBusy) return;
    setDeAiBusy(true);
    try {
      const contextLines = [
        state.title ? `作品主题：${state.title}` : "",
        state.videoOsMeta?.creationIntent ? `创作立意与案头：${state.videoOsMeta.creationIntent}` : "",
        (state.videoOsMeta?.scenes ?? []).length > 0
          ? `分场内容参考：\n${(state.videoOsMeta?.scenes ?? [])
              .map((sc, idx) => `${idx + 1}. ${sc.title}（画面：${sc.goal}）：${sc.scriptText}`)
              .join("\n")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const prompt =
        mode === "speech"
          ? [
              "请根据下面提供的真实案头背景与草稿，梳理并重写成一段 **170~250 字、有思考深度的观点探讨口播稿**：",
              "零编造与写作硬要求：",
              "1. 【严禁编造事实】只依据下方背景与草稿中明确提到的事实展开讨论！绝对不要虚构没给过的原片动作细节、弹幕位置或生活苦情案例（禁止编造房贷短信、凌晨改表格、鼠标茧、加班外卖等未给出的故事）；",
              "2. 【聚焦“为什么会这样”】把核心现象的因果和矛盾层层剥开：第1步摆出已知的现象反差并直问“为什么会这样”；第2步从人物设定与大众日常的落差切入分析；第3步点破大家心里自嘲、避责或跟风玩梗的真实动因；第4步克制收束，不喊空洞鸡汤口号；",
              "3. 保持真人复盘聊天的诚恳口语，短句带换气感；严禁“不是……而是……”“没有……只有……”对称排比和生造学术黑话；直接输出重写后的正文，不要标题和编号。",
              contextLines ? `已知背景与立意：\n${contextLines}` : "",
              `当前口播草稿：\n${clean}`,
            ]
              .filter(Boolean)
              .join("\n\n")
          : `请把下面这段口播文稿改成自然诚恳的真人口语，严禁编造原文没有提到的事实或虚构故事：\n1. 删掉所有“不是……而是……”“没有……只有……”“从没……缺的是……”等对称套话；\n2. 严禁“照面”“坐标”“豁免”“重量伦理”等生造书面黑话；\n3. 保留原本探讨的核心逻辑，多用短句与日常大白话，直接输出改完后的全文：\n\n${clean}`;

      const sys =
        mode === "speech"
          ? "你是客观敏锐的中文观点探讨编导。你只基于已给事实推演原因，严禁虚构剧情、画面或悲情故事，只靠精准拆解逻辑与心理机制打动听众。"
          : "你是反套路短视频口播编导，擅长在不编造任何事实的前提下，把书面腔改成自然诚恳的人话。";

      const reply = await chatComplete(prompt, sys, {
        tier: mode === "speech" ? "strong" : "balanced",
        temperature: 0.4,
      });
      if (reply?.text?.trim()) {
        setTtsText(reply.text.trim());
        ctx.onNotify(
          mode === "speech"
            ? "已提炼为无编造深度探讨口播，可试听或点击「生成 AI 口播并对齐字幕」"
            : "已把口播改写为自然口语，可试着点「生成 AI 口播并对齐字幕」",
        );
      } else {
        ctx.onError("未能调用对话模型改写口播，请先在「模型中心」检查默认对话模型");
      }
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : "演讲稿精修失败");
    } finally {
      setDeAiBusy(false);
    }
  };

  const handleSynthesizeTts = async () => {
    const clean = ttsText.trim();
    if (!clean || ttsGenerating) return;
    setTtsGenerating(true);
    try {
      const res = await narrateNleTts(clean);
      const startAt = state.voiceoverTrack.reduce(
        (acc, c) => Math.max(acc, c.timelineStart + (c.sourceEnd - c.sourceStart)),
        0,
      );
      const voId = makeNleId("vo");
      ctx.onCommitState((prev) => ({
        ...prev,
        voiceoverTrack: [
          ...prev.voiceoverTrack,
          {
            id: voId,
            sourcePath: res.audioPath,
            label: clean.slice(0, 14),
            timelineStart: startAt,
            sourceStart: 0,
            sourceEnd: res.durationSec,
            sourceDuration: res.durationSec,
            volume: 1,
            fadeIn: 0.05,
            fadeOut: 0.1,
            duckOnSpeech: false,
          },
        ],
        subtitleTrack: [
          ...prev.subtitleTrack,
          ...res.cues.map((c) => ({
            id: makeNleId("sub"),
            start: startAt + c.start,
            end: startAt + c.end,
            text: c.text,
            words: c.words?.map((w) => ({
              ...w,
              start: startAt + w.start,
              end: startAt + w.end,
            })),
          })),
        ],
      }), `合成旁白口播 (${res.durationSec.toFixed(1)}s)`);
      ctx.onNotify(`已合成 ${res.durationSec.toFixed(1)}s 旁白并同步写入字幕轨`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setTtsGenerating(false);
    }
  };

  const handleGenerateAudioPreset = async (preset: NleAudioGenPreset) => {
    if (bgmGenerating) return;
    setBgmGenerating(true);
    try {
      const isSfx = preset.startsWith("sfx_");
      const dur = isSfx ? 1.5 : Math.max(8, Math.round(totalDurationSec || 18));
      const res = await generateNleBgmPreset(preset, dur);
      ctx.onCommitState((prev) => ({
        ...prev,
        bgmTrack: [
          ...prev.bgmTrack,
          {
            id: makeNleId(isSfx ? "sfx" : "bgm"),
            sourcePath: res.sourcePath,
            label: res.label,
            timelineStart: isSfx ? Math.max(0, currentTime) : 0,
            sourceStart: 0,
            sourceEnd: res.durationSec,
            sourceDuration: res.durationSec,
            volume: isSfx ? 0.65 : 0.32,
            fadeIn: isSfx ? 0.02 : 0.6,
            fadeOut: isSfx ? 0.15 : 1.0,
            duckOnSpeech: !isSfx,
            waveformPeaks: res.waveformPeaks,
          },
        ],
      }), `生成音轨「${res.label}」`);
      ctx.onNotify(`已生成并加入「${res.label}」`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBgmGenerating(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 头部切换 */}
      <section className="tactile-card flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-white p-4">
        <div>
          <h2 className="text-[16px] font-semibold text-ink">
            {viewMode === "timeline" ? "时间线精剪工作台（8 轨视图）" : "声音制作中心（TTS 口播 · 配乐 · 音效）"}
          </h2>
          <p className="mt-0.5 text-[12px] text-ink-2">
            {viewMode === "timeline"
              ? "直接调节单镜缩放/偏移/调色与全片字幕烧录预设，下方支持 8 轨拖拽与切分"
              : "支持中文 AI 配音并自动切分逐字时间轴字幕，BGM 自动闪避人声"}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-full bg-paper-2 p-1 ring-1 ring-black/6">
          {[
            { id: "timeline" as const, label: "时间线编辑" },
            { id: "audio" as const, label: "声音制作" },
          ].map((t) => {
            const active = viewMode === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => ctx.onNavigate(t.id)}
                className={`relative rounded-full px-3 py-1 text-[12px] font-medium ${
                  active ? "text-ink" : "text-ink-2 hover:text-ink"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="timelineAudioTabPill"
                    transition={TACTILE_SPRING}
                    className="absolute inset-0 rounded-full bg-white shadow-sm"
                  />
                )}
                <span className="relative z-10">{t.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {viewMode === "timeline" ? (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-12">
          {/* 左：镜头 / 字幕 / 花字贴片导航 */}
          <section className="tactile-card flex flex-col gap-2.5 rounded-[20px] bg-white p-3.5 xl:col-span-3">
            <div className="flex flex-wrap gap-1 text-[11.5px] font-semibold">
              <button
                type="button"
                onClick={() => setLeftTab("clips")}
                className={`rounded-lg px-2 py-1 ${leftTab === "clips" ? "bg-paper-2 text-ink" : "text-ink-3"}`}
              >
                镜头 ({slots.length})
              </button>
              <button
                type="button"
                onClick={() => setLeftTab("subs")}
                className={`rounded-lg px-2 py-1 ${leftTab === "subs" ? "bg-paper-2 text-ink" : "text-ink-3"}`}
              >
                字幕 ({state.subtitleTrack.length})
              </button>
              <button
                type="button"
                onClick={() => setLeftTab("overlays")}
                className={`rounded-lg px-2 py-1 ${leftTab === "overlays" ? "bg-paper-2 text-ink" : "text-ink-3"}`}
              >
                花字 ({(state.overlayTrack ?? []).length})
              </button>
            </div>

            {leftTab === "clips" ? (
              <div className="max-h-[360px] space-y-1.5 overflow-y-auto pr-0.5">
                {slots.map((s, idx) => (
                  <button
                    key={s.clip.id}
                    type="button"
                    onClick={() => {
                      ctx.onSelectShot(idx);
                      ctx.onSeekTo(s.timelineStart);
                    }}
                    className={`tactile-press flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[12px] ring-1 ${
                      idx === shotIndex
                        ? "bg-[#FF7545]/10 ring-[#FF7545]/40 font-semibold text-ink"
                        : "bg-paper-2/70 ring-black/5 text-ink-2 hover:text-ink"
                    }`}
                  >
                    <span className="truncate">#{idx + 1} {s.clip.label}</span>
                    <span className="shrink-0 text-[10px] text-ink-3 tabular-nums-strict">
                      {formatNleTimecode(s.timelineStart)}
                    </span>
                  </button>
                ))}
              </div>
            ) : leftTab === "subs" ? (
              <div className="flex flex-col gap-2">
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleImportSubtitleFile()}
                    className="tactile-press inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-paper-2 py-1.5 text-[11px] font-medium text-ink"
                  >
                    <Upload className="h-3 w-3" />
                    导入 .srt/.vtt
                  </button>
                  <button
                    type="button"
                    onClick={handleSplitSubtitleAtPlayhead}
                    className="tactile-press inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-paper-2 py-1.5 text-[11px] font-medium text-ink"
                  >
                    <Scissors className="h-3 w-3" />
                    播放头拆条
                  </button>
                </div>
                <div className="max-h-[320px] space-y-1.5 overflow-y-auto pr-0.5">
                  {state.subtitleTrack.length === 0 ? (
                    <div className="rounded-xl bg-paper-2 p-3 text-[11px] text-ink-3">
                      暂无字幕，可点击上方导入 `.srt` 或在「声音制作」合成/提取对白。
                    </div>
                  ) : (
                    state.subtitleTrack.map((cue) => (
                      <div key={cue.id} className="rounded-xl bg-paper-2/75 p-2 ring-1 ring-black/5">
                        <button
                          type="button"
                          onClick={() => ctx.onSeekTo(cue.start)}
                          className="mb-1 text-[10px] font-medium text-[#FF7545] tabular-nums-strict"
                        >
                          {formatNleTimecode(cue.start)} → {formatNleTimecode(cue.end)}
                        </button>
                        <input
                          type="text"
                          value={cue.text}
                          onChange={(e) => {
                            const val = e.target.value;
                            ctx.onCommitState((prev) => ({
                              ...prev,
                              subtitleTrack: prev.subtitleTrack.map((x) =>
                                x.id === cue.id ? { ...x, text: val } : x,
                              ),
                            }));
                          }}
                          className="tactile-input w-full rounded-lg bg-white px-2 py-1 text-[11px] text-ink"
                        />
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : (
              /* V2 花字 / 贴片管理 */
              <div className="flex flex-col gap-2">
                <div className="grid grid-cols-2 gap-1">
                  {NLE_TEXT_OVERLAY_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.style}
                      type="button"
                      onClick={() => handleAddTextOverlay(tpl.style)}
                      className="tactile-press flex items-center justify-center gap-1 rounded-lg bg-[#FFF4EE] py-1.5 text-[10.5px] font-medium text-[#D95525]"
                    >
                      <Plus className="h-3 w-3" />
                      {tpl.label}
                    </button>
                  ))}
                </div>
                <div className="max-h-[300px] space-y-1.5 overflow-y-auto pr-0.5">
                  {(state.overlayTrack ?? []).length === 0 ? (
                    <div className="rounded-xl bg-paper-2 p-3 text-[11px] text-ink-3">
                      点击上方按钮即可在当前时间码插入快闪标题、角标或金句条。
                    </div>
                  ) : (
                    (state.overlayTrack ?? []).map((ov) => (
                      <div key={ov.id} className="space-y-1 rounded-xl bg-paper-2/75 p-2 ring-1 ring-black/5">
                        <div className="flex items-center justify-between text-[10px]">
                          <button
                            type="button"
                            onClick={() => ctx.onSeekTo(ov.timelineStart)}
                            className="font-medium text-[#FF7545] tabular-nums-strict"
                          >
                            {formatNleTimecode(ov.timelineStart)} · {ov.durationSec.toFixed(1)}s
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              ctx.onCommitState((prev) => ({
                                ...prev,
                                overlayTrack: (prev.overlayTrack ?? []).filter((x) => x.id !== ov.id),
                              }), "移除花字贴片")
                            }
                            className="text-rose-500"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={ov.text || ov.label}
                          onChange={(e) => {
                            const txt = e.target.value;
                            ctx.onCommitState((prev) => ({
                              ...prev,
                              overlayTrack: (prev.overlayTrack ?? []).map((x) =>
                                x.id === ov.id ? { ...x, text: txt, label: txt.slice(0, 14) || x.label } : x,
                              ),
                            }));
                          }}
                          className="tactile-input w-full rounded-lg bg-white px-2 py-1 text-[11px] text-ink"
                        />
                        <div className="grid grid-cols-3 gap-1 text-[10px] text-ink-3">
                          <label className="flex items-center gap-1">
                            <span>X</span>
                            <input
                              type="range"
                              min={0.1}
                              max={0.9}
                              step={0.02}
                              value={ov.x}
                              onChange={(e) => {
                                const nx = Number(e.target.value);
                                ctx.onCommitState((prev) => ({
                                  ...prev,
                                  overlayTrack: (prev.overlayTrack ?? []).map((x) =>
                                    x.id === ov.id ? { ...x, x: nx } : x,
                                  ),
                                }));
                              }}
                              className="w-full accent-[#FF7545]"
                            />
                          </label>
                          <label className="flex items-center gap-1">
                            <span>Y</span>
                            <input
                              type="range"
                              min={0.1}
                              max={0.9}
                              step={0.02}
                              value={ov.y}
                              onChange={(e) => {
                                const ny = Number(e.target.value);
                                ctx.onCommitState((prev) => ({
                                  ...prev,
                                  overlayTrack: (prev.overlayTrack ?? []).map((x) =>
                                    x.id === ov.id ? { ...x, y: ny } : x,
                                  ),
                                }));
                              }}
                              className="w-full accent-[#FF7545]"
                            />
                          </label>
                          <label className="flex items-center gap-1">
                            <span>时长</span>
                            <input
                              type="number"
                              min={0.5}
                              max={15}
                              step={0.2}
                              value={ov.durationSec}
                              onChange={(e) => {
                                const d = Math.max(0.5, Number(e.target.value) || 2);
                                ctx.onCommitState((prev) => ({
                                  ...prev,
                                  overlayTrack: (prev.overlayTrack ?? []).map((x) =>
                                    x.id === ov.id ? { ...x, durationSec: d } : x,
                                  ),
                                }));
                              }}
                              className="tactile-input w-full rounded bg-white px-1 py-0.5 text-[10px] tabular-nums-strict"
                            />
                          </label>
                        </div>
                        {ov.mediaType === "text" && (
                          <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5 text-[10px]">
                            <div className="flex items-center gap-1">
                              <span className="text-ink-3">底色:</span>
                              {["#17191D", "#FF7545", "#7959F5", "#FBF9F5"].map((bg) => (
                                <button
                                  key={bg}
                                  type="button"
                                  title={`切换底色 ${bg}`}
                                  onClick={() =>
                                    ctx.onCommitState((prev) => ({
                                      ...prev,
                                      overlayTrack: (prev.overlayTrack ?? []).map((x) =>
                                        x.id === ov.id
                                          ? {
                                              ...x,
                                              bgColor: bg,
                                              textColor: bg === "#FBF9F5" ? "#17191D" : "#FFFFFF",
                                            }
                                          : x,
                                      ),
                                    }))
                                  }
                                  style={{ backgroundColor: bg }}
                                  className={`h-3.5 w-3.5 rounded-full ring-1 ${
                                    ov.bgColor === bg ? "ring-[#FF7545] scale-110" : "ring-black/20"
                                  }`}
                                />
                              ))}
                            </div>
                            <label className="flex items-center gap-1 text-ink-3">
                              <span>大小</span>
                              <input
                                type="range"
                                min={0.4}
                                max={1.3}
                                step={0.05}
                                value={ov.scale}
                                onChange={(e) => {
                                  const sc = Number(e.target.value);
                                  ctx.onCommitState((prev) => ({
                                    ...prev,
                                    overlayTrack: (prev.overlayTrack ?? []).map((x) =>
                                      x.id === ov.id ? { ...x, scale: sc } : x,
                                    ),
                                  }));
                                }}
                                className="w-16 accent-[#7959F5]"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 中：监视器 */}
          <section className="tactile-card rounded-[20px] bg-white p-3.5 xl:col-span-5">
            <VideoOsMonitorBox
              state={state}
              shotIndex={shotIndex}
              currentTime={currentTime}
              playing={playing}
              onSelectShot={ctx.onSelectShot}
              onSeekTo={ctx.onSeekTo}
              onTogglePlay={ctx.onTogglePlay}
              onToggleFit={(nextFit: NleFitMode) => {
                if (activeClip) updateClip({ fit: nextFit }, `切换画幅为 ${nextFit}`);
              }}
            />
          </section>

          {/* 右：变换、调色、字幕风格面板 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-3.5 xl:col-span-4">
            <div className="flex items-center gap-1.5">
              <Sliders className="h-4 w-4 text-[#FF7545]" />
              <h3 className="text-[13px] font-semibold text-ink">画面精调 & 字幕样式</h3>
            </div>

            {activeClip ? (
              <div className="space-y-2.5 text-[12px]">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-ink-2">运镜效果</label>
                    <select
                      value={activeClip.motionPreset ?? "none"}
                      onChange={(e) => updateClip({ motionPreset: e.target.value as NleMotionPreset })}
                      className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                    >
                      {NLE_MOTION_PRESETS.map((m) => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-ink-2">色彩风格 LUT</label>
                    <select
                      value={activeClip.colorPreset ?? "none"}
                      onChange={(e) => updateClip({ colorPreset: e.target.value as NleColorPreset })}
                      className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                    >
                      {NLE_COLOR_PRESETS.map((c) => (
                        <option key={c.value} value={c.value}>{c.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-ink-2">
                    <span>画面缩放</span>
                    <span className="tabular-nums-strict">{(activeClip.scale ?? 1).toFixed(2)}×</span>
                  </div>
                  <input
                    type="range"
                    min={0.6}
                    max={2}
                    step={0.05}
                    value={activeClip.scale ?? 1}
                    onChange={(e) => updateClip({ scale: Number(e.target.value) })}
                    className="w-full accent-[#FF7545]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="flex justify-between text-[11px] text-ink-2">
                      <span>播放倍速</span>
                      <span className="tabular-nums-strict">{(activeClip.speed || 1).toFixed(2)}×</span>
                    </div>
                    <input
                      type="range"
                      min={0.5}
                      max={2}
                      step={0.05}
                      value={activeClip.speed || 1}
                      onChange={(e) => updateClip({ speed: Number(e.target.value) })}
                      className="w-full accent-[#FF7545]"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-ink-2">
                      <span>饱和度</span>
                      <span className="tabular-nums-strict">{(activeClip.saturation ?? 1).toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1.8}
                      step={0.05}
                      value={activeClip.saturation ?? 1}
                      onChange={(e) => updateClip({ saturation: Number(e.target.value) })}
                      className="w-full accent-[#FF7545]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-0.5 block text-[10.5px] text-ink-2">素材入点 (s)</label>
                    <input
                      type="number"
                      min={0}
                      max={Math.max(0, activeClip.sourceEnd - 0.5)}
                      step={0.1}
                      value={activeClip.sourceStart}
                      onChange={(e) => {
                        const v = Math.max(0, Math.min(activeClip.sourceEnd - 0.5, Number(e.target.value) || 0));
                        updateClip({ sourceStart: v });
                      }}
                      className="tactile-input w-full rounded-lg bg-paper-2 px-2 py-1 text-[11.5px] tabular-nums-strict"
                    />
                  </div>
                  <div>
                    <label className="mb-0.5 block text-[10.5px] text-ink-2">素材出点 (s)</label>
                    <input
                      type="number"
                      min={activeClip.sourceStart + 0.5}
                      max={Math.max(activeClip.sourceDuration || 60, activeClip.sourceEnd + 10)}
                      step={0.1}
                      value={activeClip.sourceEnd}
                      onChange={(e) => {
                        const v = Math.max(activeClip.sourceStart + 0.5, Number(e.target.value) || activeClip.sourceEnd);
                        updateClip({ sourceEnd: v });
                      }}
                      className="tactile-input w-full rounded-lg bg-paper-2 px-2 py-1 text-[11.5px] tabular-nums-strict"
                    />
                  </div>
                </div>

                {activeClip.mediaType === "video" && activeClip.hasAudio && (
                  <button
                    type="button"
                    onClick={() => {
                      ctx.onCommitState((prev) => {
                        const detached = extractAudioFromVideoClip(prev, activeClip.id);
                        return detached ?? prev;
                      }, `分离「${activeClip.label}」原声到 A1`);
                      ctx.onNotify("已分离视频原声至 A1 音轨");
                    }}
                    className="tactile-press flex w-full items-center justify-center gap-1 rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink hover:text-[#FF7545]"
                  >
                    <Layers className="h-3.5 w-3.5" />
                    分离原声至 A1（方便做 J/L Cut）
                  </button>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="flex justify-between text-[11px] text-ink-2">
                      <span>亮度</span>
                      <span className="tabular-nums-strict">{(activeClip.brightness ?? 0).toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={-0.3}
                      max={0.3}
                      step={0.02}
                      value={activeClip.brightness ?? 0}
                      onChange={(e) => updateClip({ brightness: Number(e.target.value) })}
                      className="w-full accent-[#FF7545]"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-ink-2">
                      <span>对比度</span>
                      <span className="tabular-nums-strict">{(activeClip.contrast ?? 1).toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.7}
                      max={1.4}
                      step={0.02}
                      value={activeClip.contrast ?? 1}
                      onChange={(e) => updateClip({ contrast: Number(e.target.value) })}
                      className="w-full accent-[#FF7545]"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-paper-2 p-3 text-[12px] text-ink-3">请先在时间线加入视频片段</div>
            )}

            <div className="border-t border-black/6 pt-2.5 text-[12px]">
              <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-ink">
                <Captions className="h-3.5 w-3.5 text-[#7959F5]" />
                成片字幕烧录模式与预设
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={state.subtitleMode}
                  onChange={(e) =>
                    ctx.onCommitState((prev) => ({
                      ...prev,
                      subtitleMode: e.target.value as NleSubtitleMode,
                    }))
                  }
                  className="tactile-input rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                >
                  <option value="burn">硬烧录进画面</option>
                  <option value="sidecar">外挂 .srt 字幕</option>
                  <option value="none">关闭字幕</option>
                </select>
                <select
                  value={state.subtitlePreset}
                  onChange={(e) =>
                    ctx.onCommitState((prev) => ({
                      ...prev,
                      subtitlePreset: e.target.value as NleSubtitlePreset,
                    }))
                  }
                  className="tactile-input rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                >
                  {NLE_SUBTITLE_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
              </div>
            </div>
          </section>
        </div>
      ) : (
        /* 声音制作中心 */
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* AI 口播合成 + BGM/SFX 合成 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Mic className="h-4 w-4 text-[#FF7545]" />
                <h3 className="text-[13px] font-semibold text-ink">AI 旁白配音生成（同步写回 T1 字幕）</h3>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={deAiBusy || !ttsText.trim()}
                  onClick={() => void handleDeAiVoiceoverText("speech")}
                  className="tactile-press rounded-lg bg-[#17191D] px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-45"
                >
                  {deAiBusy ? "提炼中..." : "提炼探讨口播稿"}
                </button>
                <button
                  type="button"
                  disabled={deAiBusy || !ttsText.trim()}
                  onClick={() => void handleDeAiVoiceoverText("natural")}
                  className="tactile-press rounded-lg bg-paper-2 px-2.5 py-1 text-[11px] font-medium text-ink-2 ring-1 ring-black/8 hover:text-ink disabled:opacity-45"
                >
                  {deAiBusy ? "改写中..." : "去 AI 味顺口语"}
                </button>
              </div>
            </div>
            <textarea
              rows={5}
              value={ttsText}
              onChange={(e) => setTtsText(e.target.value)}
              placeholder="输入观点探讨口播稿（严禁编造未给事实，建议围绕“为什么会这样”层层拆解），点击生成后自动对齐入 A1 轨道与字幕轨道..."
              className="tactile-input w-full rounded-2xl bg-paper-2 p-3 text-[12px] leading-relaxed text-ink"
            />
            <button
              type="button"
              disabled={ttsGenerating || !ttsText.trim()}
              onClick={() => void handleSynthesizeTts()}
              className="tactile-press flex items-center justify-center gap-1.5 rounded-xl bg-[#FF7545] py-2 text-[12px] font-semibold text-white disabled:opacity-50"
            >
              {ttsGenerating ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {ttsGenerating ? "正在合成配音..." : "生成 AI 口播并对齐字幕"}
            </button>

            <div className="border-t border-black/6 pt-3">
              <div className="mb-1.5 flex items-center justify-between text-[12px] font-semibold text-ink">
                <span className="flex items-center gap-1.5">
                  <Globe className="h-3.5 w-3.5 text-[#FF7545]" />
                  在线免版权音乐库（搜歌 · 试听 · 入轨 A2）
                </span>
                <select
                  value={musicSource}
                  onChange={(e) => setMusicSource(e.target.value as "all" | "openverse" | "archive")}
                  className="rounded-lg bg-paper-2 px-1.5 py-0.5 text-[10.5px] font-normal text-ink-2"
                >
                  <option value="all">Openverse + Archive</option>
                  <option value="openverse">仅 Openverse</option>
                  <option value="archive">仅 Internet Archive</option>
                </select>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={musicQuery}
                  onChange={(e) => setMusicQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSearchOnlineMusic();
                  }}
                  placeholder="搜配乐关键词，如 温柔钢琴 / 悬疑铺底 / 轻快节奏..."
                  className="tactile-input min-w-0 flex-1 rounded-xl bg-paper-2 px-2.5 py-1.5 text-[11.5px] text-ink"
                />
                <button
                  type="button"
                  disabled={musicSearching || !musicQuery.trim()}
                  onClick={() => void handleSearchOnlineMusic()}
                  className="tactile-press inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#17191D] px-3 py-1.5 text-[11.5px] font-semibold text-white disabled:opacity-50"
                >
                  {musicSearching ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Search className="h-3.5 w-3.5" />
                  )}
                  搜歌
                </button>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {["治愈温柔钢琴", "轻快鼓点", "悬疑氛围", "八音盒纯音乐", "悲伤小提琴"].map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    onClick={() => void handleSearchOnlineMusic(kw)}
                    className="rounded-full bg-paper-2 px-2 py-0.5 text-[10.5px] text-ink-2 hover:bg-[#FFF4EE] hover:text-[#D95525]"
                  >
                    {kw}
                  </button>
                ))}
              </div>
              {musicEffectiveQuery && musicResults.length > 0 && (
                <div className="mt-1.5 text-[10.5px] text-ink-3">
                  检索词「{musicEffectiveQuery}」命中 {musicResults.length} 首（免 Key CC 协议曲库）
                </div>
              )}
              {musicWarning && (
                <div className="mt-1.5 rounded-lg bg-amber-50 px-2 py-1 text-[10.5px] text-amber-800">
                  {musicWarning}
                </div>
              )}
              {musicResults.length > 0 && (
                <div className="mt-2 max-h-[190px] space-y-1.5 overflow-y-auto pr-1">
                  {musicResults.map((tr) => {
                    const isPlayingPreview = previewingTrackId === tr.id;
                    const isDl = downloadingTrackId === tr.id;
                    return (
                      <div
                        key={tr.id}
                        className="flex items-center justify-between gap-2 rounded-xl bg-paper-2/75 px-2.5 py-1.5 ring-1 ring-black/5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[11.5px] font-medium text-ink">{tr.title}</div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-ink-3">
                            <span className="truncate max-w-[110px]">{tr.creator}</span>
                            {typeof tr.durationSec === "number" && (
                              <span className="tabular-nums-strict">
                                {formatNleTimecode(tr.durationSec).slice(0, 5)}
                              </span>
                            )}
                            <span className="rounded bg-white px-1 py-px text-[9.5px] text-ink-2">
                              {tr.license} · {tr.source}
                            </span>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={previewLoadingTrackId === tr.id}
                            onClick={() => void handleTogglePreviewTrack(tr)}
                            className="tactile-press inline-flex items-center gap-0.5 rounded-lg bg-white px-2 py-1 text-[10.5px] font-medium text-ink ring-1 ring-black/8 disabled:opacity-60"
                            title={isPlayingPreview ? "停止试听" : "本地缓存试听"}
                          >
                            {previewLoadingTrackId === tr.id ? (
                              <LoaderCircle className="h-3 w-3 animate-spin text-[#FF7545]" />
                            ) : isPlayingPreview ? (
                              <Pause className="h-3 w-3 text-[#FF7545]" />
                            ) : (
                              <Play className="h-3 w-3" />
                            )}
                            {previewLoadingTrackId === tr.id ? "缓冲" : isPlayingPreview ? "停" : "试听"}
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(downloadingTrackId)}
                            onClick={() => void handleDownloadTrackToA2(tr)}
                            className="tactile-press inline-flex items-center gap-0.5 rounded-lg bg-[#FF7545] px-2 py-1 text-[10.5px] font-semibold text-white disabled:opacity-50"
                          >
                            {isDl ? (
                              <LoaderCircle className="h-3 w-3 animate-spin" />
                            ) : (
                              <Download className="h-3 w-3" />
                            )}
                            入轨 A2
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="border-t border-black/6 pt-3">
              <div className="mb-1.5 flex items-center justify-between text-[12px] font-semibold text-ink">
                <span className="flex items-center gap-1.5">
                  <Music2 className="h-3.5 w-3.5 text-[#7959F5]" />
                  本地导入 & 极简合成音效
                </span>
                <div className="flex items-center gap-1.5">
                  {ctx.onOpenBrowserUrl && (
                    <button
                      type="button"
                      onClick={() => ctx.onOpenBrowserUrl?.("https://mixkit.co/free-stock-music/instrument/piano/", "下载 Mixkit / DOVA 免费配乐并一键导入 A2")}
                      className="tactile-press inline-flex items-center gap-1 rounded-lg bg-paper-2 px-2 py-1 text-[11px] font-medium text-ink-2 hover:text-[#FF7545]"
                      title="在云章内置浏览器中打开 Mixkit / DOVA 下载免费 MP3"
                    >
                      <Globe className="h-3 w-3 text-[#FF7545]" />
                      去浏览器下歌
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleImportExternalBgm()}
                    className="tactile-press inline-flex items-center gap-1 rounded-lg bg-[#FFF4EE] px-2 py-1 text-[11px] font-medium text-[#D95525]"
                  >
                    <FileAudio className="h-3 w-3" />
                    导入 MP3/WAV 配乐
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {BGM_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    title={p.hint}
                    disabled={bgmGenerating}
                    onClick={() => void handleGenerateAudioPreset(p.id)}
                    className="tactile-press rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink-2 hover:text-ink disabled:opacity-50"
                  >
                    + {p.label}
                  </button>
                ))}
                {SFX_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={bgmGenerating}
                    onClick={() => void handleGenerateAudioPreset(p.id)}
                    className="tactile-press rounded-xl bg-paper-2/70 py-1.5 text-[11px] text-ink-2 hover:text-ink disabled:opacity-50"
                  >
                    SFX · {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t border-black/6 pt-3">
              <div className="mb-1.5 text-[12px] font-semibold text-ink">实拍视频人声提取 & 静音剔除</div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={audioOpBusy}
                  onClick={() => void handleTranscribeActiveVideo()}
                  className="tactile-press rounded-xl bg-[#17191D] py-1.5 text-[11px] font-medium text-white disabled:opacity-50"
                >
                  提取视频语音字幕
                </button>
                <button
                  type="button"
                  disabled={audioOpBusy}
                  onClick={() => void handleTrimSilencesActiveVideo()}
                  className="tactile-press rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink disabled:opacity-50"
                >
                  自动删静音气口
                </button>
              </div>
            </div>
          </section>

          {/* 右：音轨卡片调控 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-ink">
                工程音轨与闪避调控（口播 {state.voiceoverTrack.length} 段 · 配乐/音效 {state.bgmTrack.length} 段）
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                {lastBeatSummary && (
                  <button
                    type="button"
                    onClick={() => ctx.onNavigate("timeline")}
                    className="tactile-press rounded-xl bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200"
                  >
                    已对齐 {lastBeatSummary.beats} 拍 / {lastBeatSummary.clips} 镜{lastBeatSummary.mode ? `（${lastBeatSummary.mode}）` : ""} · 去时间线查看 →
                  </button>
                )}
                <button
                  type="button"
                  disabled={audioOpBusy || (state.bgmTrack.length === 0 && state.voiceoverTrack.length === 0)}
                  onClick={() => void handleBeatSyncTimeline()}
                  className="tactile-press inline-flex items-center gap-1 rounded-xl bg-[#7959F5] px-3 py-1.5 text-[11.5px] font-semibold text-white disabled:opacity-45"
                >
                  {audioOpBusy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {audioOpBusy ? "自然镜分析中..." : "按音乐鼓点卡点排镜"}
                </button>
              </div>
            </div>
            <div className="max-h-[310px] space-y-2 overflow-y-auto pr-1">
              {[
                ...state.voiceoverTrack.map((c) => ({ track: "voiceoverTrack" as const, tag: "对白 A1", color: "#34d399", clip: c })),
                ...state.bgmTrack.map((c) => ({ track: "bgmTrack" as const, tag: "配乐/音效 A2", color: "#fbbf24", clip: c })),
              ].length === 0 ? (
                <div className="rounded-2xl bg-paper-2 p-6 text-center text-[12px] text-ink-3">
                  尚无音轨，可使用左侧生成器生成中文旁白或氛围配乐。
                </div>
              ) : (
                [
                  ...state.voiceoverTrack.map((c, idx) => ({ track: "voiceoverTrack" as const, tag: "对白 A1", color: "#34d399", clip: c, idx })),
                  ...state.bgmTrack.map((c, idx) => ({ track: "bgmTrack" as const, tag: "配乐 A2", color: "#fbbf24", clip: c, idx })),
                ].map(({ track, tag, color, clip, idx }) => (
                  <div key={clip.id} className="rounded-2xl bg-paper-2/70 p-3 ring-1 ring-black/5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-ink">
                          {tag}
                        </span>
                        <span className="text-[12px] font-semibold text-ink">{clip.label}</span>
                        <span className="text-[11px] text-ink-3 tabular-nums-strict">
                          {formatNleTimecode(clip.timelineStart)} · {(clip.sourceEnd - clip.sourceStart).toFixed(1)}s
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            ctx.onCommitState((prev) => ({
                              ...prev,
                              [track]: prev[track].map((x) =>
                                x.id === clip.id ? { ...x, volume: x.volume > 0 ? 0 : 0.6 } : x,
                              ),
                            }))
                          }
                          className="rounded-lg bg-white p-1 text-ink-2 ring-1 ring-black/6"
                          title={clip.volume === 0 ? "取消静音" : "静音"}
                        >
                          {clip.volume === 0 ? <VolumeX className="h-3.5 w-3.5 text-rose-500" /> : <Volume2 className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            ctx.onCommitState((prev) => ({
                              ...prev,
                              [track]: prev[track].filter((x) => x.id !== clip.id),
                            }), "移除音轨片段")
                          }
                          className="rounded-lg bg-white p-1 text-rose-500 ring-1 ring-black/6"
                          title="删除片段"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-2 h-6 overflow-hidden rounded-lg bg-white px-1 ring-1 ring-black/5">
                      <VideoOsWaveform seed={idx + 1} color={color} peaks={clip.waveformPeaks} />
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px]">
                      <select
                        value={clip.role ?? (track === "voiceoverTrack" ? "voiceover" : "music")}
                        onChange={(e) => {
                          const role = e.target.value as NleAudioRole;
                          ctx.onCommitState((prev) => ({
                            ...prev,
                            [track]: prev[track].map((x) => (x.id === clip.id ? { ...x, role } : x)),
                          }));
                        }}
                        className="tactile-input rounded-lg bg-white px-2 py-1 text-[10.5px] text-ink ring-1 ring-black/8"
                        title="音轨声部角色"
                      >
                        <option value="voiceover">旁白</option>
                        <option value="dialogue">对白</option>
                        <option value="music">音乐</option>
                        <option value="ambience">环境声</option>
                        <option value="sfx">音效</option>
                        <option value="original">原声</option>
                      </select>
                      <label className="flex flex-1 items-center gap-2 text-ink-2">
                        <span>音量 {Math.round(clip.volume * 100)}%</span>
                        <input
                          type="range"
                          min={0}
                          max={1.5}
                          step={0.05}
                          value={clip.volume}
                          onChange={(e) => {
                            const vol = Number(e.target.value);
                            ctx.onCommitState((prev) => ({
                              ...prev,
                              [track]: prev[track].map((x) => (x.id === clip.id ? { ...x, volume: vol } : x)),
                            }));
                          }}
                          className="flex-1 accent-[#FF7545]"
                        />
                      </label>
                      {track === "bgmTrack" && (
                        <label className="flex cursor-pointer items-center gap-1.5 text-ink-2">
                          <input
                            type="checkbox"
                            checked={clip.duckOnSpeech}
                            onChange={(e) => {
                              const d = e.target.checked;
                              ctx.onCommitState((prev) => ({
                                ...prev,
                                bgmTrack: prev.bgmTrack.map((x) =>
                                  x.id === clip.id ? { ...x, duckOnSpeech: d } : x,
                                ),
                              }));
                            }}
                            className="accent-[#FF7545]"
                          />
                          <span>遇对白自动闪避</span>
                        </label>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* 音乐能量热力节奏带（Beat Energy Arc） */}
      {energyArcSegments.length > 0 && (
        <section className="tactile-card rounded-[16px] border border-black/6 bg-white px-4 py-2.5">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 font-semibold text-ink">
              <Music2 className="h-3.5 w-3.5 text-[#FF7545]" />
              <span>音乐能量热力节奏带 · {leadAudioClip?.label || "主配乐"}</span>
            </div>
            <div className="flex items-center gap-3 text-[10.5px] text-ink-2">
              <span className="inline-flex items-center gap-1">
                <i className="inline-block h-2 w-2 rounded-full bg-sky-500" />
                抒情长镜
              </span>
              <span className="inline-flex items-center gap-1">
                <i className="inline-block h-2 w-2 rounded-full bg-amber-500" />
                中速推进
              </span>
              <span className="inline-flex items-center gap-1">
                <i className="inline-block h-2 w-2 rounded-full bg-[#FF7545]" />
                高燃快切
              </span>
            </div>
          </div>
          <div className="flex h-5 items-end gap-1 rounded-lg bg-paper-2/80 px-1.5 py-1">
            {energyArcSegments.map((seg, idx) => {
              const barCls =
                seg.level === "intense"
                  ? "bg-[#FF7545]"
                  : seg.level === "medium"
                    ? "bg-amber-400"
                    : "bg-sky-400";
              const heightPct = Math.round(Math.max(24, seg.normalized * 100));
              const isNearPlayhead =
                currentTime >= seg.startSec && currentTime < seg.endSec;
              return (
                <button
                  key={`${seg.startSec}-${idx}`}
                  type="button"
                  onClick={() => ctx.onSeekTo(seg.startSec)}
                  title={`${seg.startSec.toFixed(1)}s–${seg.endSec.toFixed(1)}s · ${
                    seg.level === "intense" ? "高燃" : seg.level === "medium" ? "中速" : "抒情"
                  }`}
                  className={`flex-1 rounded-xs transition-transform hover:scale-y-110 ${barCls} ${
                    isNearPlayhead ? "ring-1 ring-[#17191D]" : "opacity-85"
                  }`}
                  style={{ height: `${heightPct}%` }}
                />
              );
            })}
          </div>
        </section>
      )}

      {/* 8 轨全展开时间线 */}
      <VideoOsTimelineStrip
        state={state}
        mode="full"
        shotIndex={shotIndex}
        currentTime={currentTime}
        canUndo={canUndo}
        canRedo={canRedo}
        onSelectShot={ctx.onSelectShot}
        onSeekTo={ctx.onSeekTo}
        onUndo={onUndo}
        onRedo={onRedo}
        onSplitAtPlayhead={onSplitAtPlayhead}
        onDuplicateSelectedShot={onDuplicateSelectedShot}
        onDeleteSelectedShot={onDeleteSelectedShot}
        onReorderV1={onReorderV1}
        onToggleTrackPref={onToggleTrackPref}
      />
    </div>
  );
}
