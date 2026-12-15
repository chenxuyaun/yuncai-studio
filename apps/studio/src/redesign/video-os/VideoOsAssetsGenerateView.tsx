/**
 * AI Video OS 「资产库」（#assets）&「镜头生成」（#generate）共用视图：
 * - 资产库：真实接入 `pickNleMediaFiles` + `importNleMediaFile` 本地入库、`creativeRuntime.collections.list()` 角色/风格卡同步，支持分类筛选、卡/表视图、资产检视与一键入轨；
 * - 镜头生成：真实接入 `chatComplete` 摄影提示词扩写 + `generateShotImageViaJobs` 队列出图 -> 入库/挂载时间线并配置运镜（视频模式时清晰标注本地由 AI 关键帧+动态运镜入轨）。
 */
import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  Film,
  FolderPlus,
  Globe,
  History,
  Image as ImageIcon,
  LayoutGrid,
  List,
  LoaderCircle,
  Music2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  Wand2,
  X,
} from "lucide-react";
import type { VideoEntry } from "../../lib/api-video";
import { chatComplete } from "../../lib/api-chat";
import {
  creativeRuntime,
  type AssetCollectionRecord,
} from "../../runtime/contracts/creative-runtime";
import { isTauriEnv, saiosAssetUrl } from "../../saios/saios-api";
import { listLibraryVideoFiles } from "../autocut/autocut-api";
import {
  extractNleAudioPeaks,
  generateNleI2vClip,
  importNleMediaFile,
  pickNleMediaFiles,
  probeNleVideoService,
  scanNleSmartCutShots,
  type NleShotSegment,
  type NleVideoServiceStatus,
} from "../nle/nle-api";
import {
  composeSmartMashupFromShots,
  resolveProjectBeatMarkers,
} from "../nle/nle-beat-sync";
import {
  HoverScrubThumb,
  VideoOsShotContactSheet,
} from "./VideoOsShotContactSheet";
import { generateShotImageViaJobs, repairMissingShotInProject } from "../nle/nle-auto-producer";
import {
  appendAssetToState,
  ensureVideoOsMeta,
  formatNleTimecode,
  makeNleId,
  recommendedFitForAsset,
  resolveMasterClockTarget,
} from "../nle/nle-engine";
import {
  NLE_MOTION_PRESETS,
  type NleMediaAsset,
  type NleMotionPreset,
  type VideoOsGenVariant,
} from "../nle/nle-types";
import { TACTILE_SPRING, TOP_DRAWER_TRANSITION } from "../utils/tactile-motion";
import type { VideoOsViewContext } from "./video-os-types";

interface Props {
  ctx: VideoOsViewContext;
  viewMode: "assets" | "generate";
}

const ASSET_CATS = ["全部", "视频", "图像", "音频", "AI生成", "角色与风格集"] as const;
const GEN_MODES = ["文生图", "文生视频", "图生视频", "图生图"] as const;
const GEN_STYLES = [
  "电影质感",
  "现代纪实",
  "赛博霓虹",
  "东方美学",
  "极简高定",
] as const;

export function VideoOsAssetsGenerateView({ ctx, viewMode }: Props) {
  const { state, shotIndex } = ctx;
  const meta = ensureVideoOsMeta(state);

  // --- 资产库状态 ---
  const [cat, setCat] = useState<(typeof ASSET_CATS)[number]>("全部");
  const [layoutMode, setLayoutMode] = useState<"card" | "table">("card");
  const [query, setQuery] = useState("");
  const [hdOnly, setHdOnly] = useState(false);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(
    state.assets[0]?.id ?? null,
  );
  const [importing, setImporting] = useState(false);
  const [collections, setCollections] = useState<AssetCollectionRecord[]>([]);

  // --- 生成器状态 ---
  const [genMode, setGenMode] = useState<(typeof GEN_MODES)[number]>("文生图");
  const [genStyle, setGenStyle] = useState<(typeof GEN_STYLES)[number]>("电影质感");
  const [genPrompt, setGenPrompt] = useState(
    state.videoTrack[shotIndex]?.styleNote ||
      meta.scenes[ctx.sceneIndex]?.scriptText?.slice(0, 120) ||
      "清晨柔光下的电影感城市街角与主人公背影，35mm 定焦镜头，自然皮肤质感，无文字水印",
  );
  const [genFraming, setGenFraming] = useState("中景");
  const [genLens, setGenLens] = useState("35mm");
  const [genMotion, setGenMotion] = useState<NleMotionPreset>("zoom_in");
  const [genDuration, setGenDuration] = useState(4);
  const [expandingPrompt, setExpandingPrompt] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [promptMode, setPromptMode] = useState<"free" | "structured">("free");
  const [structFields, setStructFields] = useState({
    subject: "城市清晨街角的旅人背影",
    camera: "缓慢推进跟拍",
    lighting: "金色晨光 + 柔和轮廓光",
    texture: "35mm 胶片颗粒与自然肤色",
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryVideos, setLibraryVideos] = useState<VideoEntry[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [scanningHighlights, setScanningHighlights] = useState(false);
  const [refAssetIds, setRefAssetIds] = useState<string[]>([]);
  const [contactSheetOpen, setContactSheetOpen] = useState(false);
  const [contactSheetTitle, setContactSheetTitle] = useState("");
  const [contactSheetShots, setContactSheetShots] = useState<NleShotSegment[]>([]);
  const [contactSheetLoading, setContactSheetLoading] = useState(false);
  const [pinnedShotKeys, setPinnedShotKeys] = useState<Set<string>>(() => new Set());
  const [excludedShotKeys, setExcludedShotKeys] = useState<Set<string>>(() => new Set());
  const [videoStatus, setVideoStatus] = useState<NleVideoServiceStatus | null>(null);

  const loadCollections = async () => {
    try {
      const list = await creativeRuntime.collections.list();
      setCollections(list);
    } catch {
      setCollections([]);
    }
  };

  useEffect(() => {
    let cancelled = false;
    void creativeRuntime.collections
      .list()
      .then((list) => {
        if (!cancelled) setCollections(list);
      })
      .catch(() => {
        if (!cancelled) setCollections([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isTauriEnv()) return;
    let cancelled = false;
    void probeNleVideoService()
      .then((st) => {
        if (!cancelled) setVideoStatus(st);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [viewMode]);

  const syncStructuredPrompt = (nextFields: typeof structFields) => {
    setStructFields(nextFields);
    setGenPrompt(
      [nextFields.subject, nextFields.camera, nextFields.lighting, nextFields.texture]
        .map((s) => s.trim())
        .filter(Boolean)
        .join("，"),
    );
  };

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return state.assets.filter((a) => {
      if (cat === "视频" && a.mediaType !== "video") return false;
      if (cat === "图像" && a.mediaType !== "image") return false;
      if (cat === "音频" && a.mediaType !== "audio") return false;
      if (cat === "AI生成" && !meta.generated.some((g) => g.sourcePath === a.sourcePath)) {
        return false;
      }
      if (hdOnly && a.mediaType !== "audio" && a.width && a.height && Math.min(a.width, a.height) < 720) {
        return false;
      }
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [cat, hdOnly, meta.generated, query, state.assets]);

  const selectedAsset: NleMediaAsset | null =
    state.assets.find((a) => a.id === selectedAssetId) ?? filteredAssets[0] ?? null;

  const handleImportFiles = async (kind: "all" | "video" | "image" | "audio") => {
    setImporting(true);
    try {
      const paths = await pickNleMediaFiles(kind);
      if (paths.length === 0) return;
      const imported: NleMediaAsset[] = [];
      for (const p of paths) {
        imported.push(await importNleMediaFile(p));
      }
      ctx.onCommitState((prev) => {
        let next = prev;
        for (const a of imported) {
          const exists = next.assets.some((x) => x.sourcePath === a.sourcePath);
          next = exists ? next : { ...next, assets: [...next.assets, a] };
        }
        return next;
      }, `导入 ${imported.length} 份本地素材`);
      if (imported[0]) setSelectedAssetId(imported[0].id);
      ctx.onNotify(`已导入 ${imported.length} 份本地素材到项目资产库`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleAddAssetToTimeline = (asset: NleMediaAsset) => {
    ctx.onCommitState(
      (prev) => appendAssetToState(prev, asset),
      `将「${asset.name}」排入时间线`,
    );
    ctx.onNotify(`已将「${asset.name}」加入多轨时间线`);
  };

  const handleOpenLibrary = async () => {
    setLibraryOpen(true);
    setLibraryLoading(true);
    try {
      const list = await listLibraryVideoFiles();
      setLibraryVideos(list);
    } catch {
      setLibraryVideos([]);
    } finally {
      setLibraryLoading(false);
    }
  };

  const handleImportLibraryVideo = async (entry: VideoEntry) => {
    setImporting(true);
    try {
      const imported = await importNleMediaFile(entry.path);
      ctx.onCommitState((prev) => {
        const exists = prev.assets.some((x) => x.sourcePath === imported.sourcePath);
        const withAsset = exists ? prev : { ...prev, assets: [...prev.assets, imported] };
        return appendAssetToState(withAsset, imported);
      }, `从作品库直导「${imported.name}」`);
      setSelectedAssetId(imported.id);
      setLibraryOpen(false);
      ctx.onNotify(`已将作品库视频「${imported.name}」导入并加入时间线`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleVisionHighlightCut = async (asset: NleMediaAsset) => {
    if (asset.mediaType !== "video" || scanningHighlights) return;
    setScanningHighlights(true);
    try {
      const goal =
        meta.creationIntent ||
        (meta.projectType?.includes("动漫")
          ? "提取情绪张力高光名场面与无跨切点连续镜头"
          : "抽取画面高光与主体核心动作片段");
      const res = await scanNleSmartCutShots([asset.sourcePath], goal, true);
      const list = (res.shots ?? []).filter((s) => s.score >= 0.35 && s.outSec > s.inSec + 0.45);
      const picked = [...list].sort((a, b) => b.score - a.score).slice(0, 6);
      if (picked.length === 0) {
        ctx.onNotify("未检测到独立高光自然镜，已保留完整素材供手工裁剪");
        return;
      }
      ctx.onCommitState((prev) => {
        const addedClips = picked.map((sh, idx) => {
          const pad = sh.durationSec > 1.0 ? 0.08 : 0.02;
          const inSec = Math.round((sh.inSec + pad) * 100) / 100;
          const outSec = Math.round(Math.min(sh.outSec - pad, inSec + 3.2) * 100) / 100;
          return {
            id: makeNleId("vclip"),
            assetId: asset.id,
            sourcePath: asset.sourcePath,
            mediaType: "video" as const,
            label: sh.label || `${asset.name} 镜#${idx + 1}`,
            sourceStart: inSec,
            sourceEnd: Math.max(inSec + 0.6, outSec),
            sourceDuration: asset.durationSec || sh.outSec,
            speed: 1,
            volume: asset.hasAudio ? 0.8 : 0,
            fit: recommendedFitForAsset(prev.ratio, asset.width, asset.height),
            transitionAfter: (idx === picked.length - 1
              ? "none"
              : sh.energy === "intense"
                ? "flash"
                : "none") as "none" | "flash",
            transitionDuration: sh.energy === "intense" ? 0.18 : 0,
            hasAudio: asset.hasAudio,
            thumbs: sh.thumbPath ? [sh.thumbPath] : asset.thumbs,
          };
        });
        return { ...prev, videoTrack: [...prev.videoTrack, ...addedClips] };
      }, `自然镜高光抽取 ${picked.length} 镜`);
      ctx.onNotify(`已从「${asset.name}」按自然镜切点抽取 ${picked.length} 个不跨切点高光镜头（${res.source}）`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningHighlights(false);
    }
  };

  const handleSmartMashupAllAssets = async () => {
    const visualAssets = state.assets.filter((a) => a.mediaType === "video" || a.mediaType === "image");
    if (visualAssets.length === 0 || scanningHighlights) {
      ctx.onError("请先导入至少 1 条视频或图片素材后再执行全库自然镜混剪");
      return;
    }
    setScanningHighlights(true);
    try {
      const scan = await scanNleSmartCutShots(
        visualAssets.map((a) => a.sourcePath),
        meta.creationIntent || state.title || "画面质感与叙事连贯",
        true,
      );
      const leadAudio = state.bgmTrack[0] ?? state.voiceoverTrack[0];
      let peaks = leadAudio?.waveformPeaks ?? [];
      if (leadAudio && peaks.length < 8 && isTauriEnv()) {
        peaks = await extractNleAudioPeaks(leadAudio.sourcePath, 96).catch(() => []);
      }
      const beats =
        leadAudio && peaks.length >= 8
          ? resolveProjectBeatMarkers(state, 0.55)
          : [];
      const masterClock = resolveMasterClockTarget(state);
      if (masterClock.masterClock === "music" && beats.length === 0) {
        ctx.onError("音乐卡点模式需要先导入包含可识别鼓点的 BGM 音轨（系统不再伪造固定假拍）");
        return;
      }
      const allowFlash = Boolean(state.timelinePolicy?.allowFastCutFlash && masterClock.masterClock === "music");

      const preview = composeSmartMashupFromShots(state, scan.shots, beats, peaks, {
        fastCutFlash: allowFlash,
      });
      const count = preview.snappedClips;
      ctx.onCommitState((prev) => {
        const res = composeSmartMashupFromShots(prev, scan.shots, beats, peaks, {
          fastCutFlash: allowFlash,
        });
        return res.nextState;
      }, `全库自然镜智能编排 (${scan.shots.length} 候选镜)`);
      ctx.onNotify(`已从 ${visualAssets.length} 个素材识别 ${scan.shots.length} 个自然镜，智能编排 ${count} 镜入 V1`);
      ctx.onNavigate("timeline");
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningHighlights(false);
    }
  };

  const handleOpenContactSheet = async (targetAssets: NleMediaAsset[], title: string) => {
    const visuals = targetAssets.filter((a) => a.mediaType === "video" || a.mediaType === "image");
    if (visuals.length === 0) {
      ctx.onError("请先导入视频或图片素材后再拆解胶片接触表");
      return;
    }
    setContactSheetTitle(title);
    setContactSheetShots([]);
    setPinnedShotKeys(new Set());
    setExcludedShotKeys(new Set());
    setContactSheetOpen(true);
    setContactSheetLoading(true);
    try {
      const scan = await scanNleSmartCutShots(
        visuals.map((a) => a.sourcePath),
        meta.creationIntent || state.title || "画面质感与叙事连贯",
        true,
      );
      setContactSheetShots(scan.shots ?? []);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setContactSheetLoading(false);
    }
  };

  const handleCommitContactSheetMashup = async () => {
    if (contactSheetShots.length === 0) return;
    setScanningHighlights(true);
    try {
      const leadAudio = state.bgmTrack[0] ?? state.voiceoverTrack[0];
      let peaks = leadAudio?.waveformPeaks ?? [];
      if (leadAudio && peaks.length < 8 && isTauriEnv()) {
        peaks = await extractNleAudioPeaks(leadAudio.sourcePath, 96).catch(() => []);
      }
      const beats =
        leadAudio && peaks.length >= 8
          ? resolveProjectBeatMarkers(state, 0.55)
          : [];
      const masterClock = resolveMasterClockTarget(state);
      if (masterClock.masterClock === "music" && beats.length === 0) {
        ctx.onError("当前 BGM 未识别到可用鼓点（不会使用假拍切片）");
        return;
      }

      const options = {
        fastCutFlash: Boolean(state.timelinePolicy?.allowFastCutFlash && masterClock.masterClock === "music"),
        pinnedKeys: pinnedShotKeys,
        excludedKeys: excludedShotKeys,
      };
      const preview = composeSmartMashupFromShots(state, contactSheetShots, beats, peaks, options);
      const count = preview.snappedClips;
      ctx.onCommitState((prev) => {
        const res = composeSmartMashupFromShots(prev, contactSheetShots, beats, peaks, options);
        return res.nextState;
      }, `接触表精选混剪 (${count} 镜)`);
      setContactSheetOpen(false);
      ctx.onNotify(
        `已按接触表 Pin(${pinnedShotKeys.size})/剔除(${excludedShotKeys.size}) 偏好编排 ${count} 镜入 V1`,
      );
      ctx.onNavigate("timeline");
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningHighlights(false);
    }
  };

  const handleDeleteAsset = (assetId: string) => {
    ctx.onCommitState(
      (prev) => ({
        ...prev,
        assets: prev.assets.filter((a) => a.id !== assetId),
      }),
      "从资产库移除素材",
    );
    if (selectedAssetId === assetId) setSelectedAssetId(null);
  };

  const handleAiExpandPrompt = async () => {
    if (!genPrompt.trim() || expandingPrompt) return;
    setExpandingPrompt(true);
    try {
      const res = await chatComplete(
        `请把以下分镜描述改写为可直接用于电影级 AI 出图的英文提示词（80词以内），包含景别(${genFraming})、焦段(${genLens})、光线质感与「${genStyle}」氛围，末尾附加 no text, no watermark，只输出英文提示词本身：
描述：${genPrompt}`,
        "你是电影摄影指导兼视觉提示词专家。",
        { tier: "balanced", temperature: 0.45 },
      );
      if (res?.text?.trim()) {
        setGenPrompt(res.text.trim());
        ctx.onNotify("已完成摄影提示词扩写");
      }
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setExpandingPrompt(false);
    }
  };

  const handleRunGenerate = async () => {
    if (!genPrompt.trim() || generating) return;
    setGenerating(true);
    try {
      const refImageAssets = state.assets.filter(
        (a) => refAssetIds.includes(a.id) && a.mediaType !== "audio",
      );
      const refImagePaths = refImageAssets
        .filter((a) => a.mediaType === "image")
        .map((a) => a.sourcePath);
      const refNotes = refImageAssets
        .map((a) => a.name.replace(/\.[^.]+$/, ""))
        .join(", ");
      const fullPrompt = `${genStyle}, ${genFraming}, ${genLens} lens, ${
        refNotes ? `consistent subject (${refNotes}), ` : ""
      }${genPrompt.trim()}, crisp detail, no text, no watermark`;

      const wantsVideo = genMode === "文生视频" || genMode === "图生视频";
      let outputPath = "";
      let producedVideo = false;

      if (wantsVideo) {
        if (!videoStatus?.configured) {
          ctx.onError(
            "动态视频模型（I2V）尚未配置或不可用，不能拿静态图片缩放冒充动态视频；请先配置视频模型或改选「文生图」明确生成关键帧配图。",
          );
          return;
        }
        let firstFramePath =
          genMode === "图生视频" ? refImagePaths[0] : undefined;
        if (!firstFramePath) {
          const kfRes = await generateShotImageViaJobs(
            fullPrompt,
            state.ratio,
            undefined,
            refImagePaths,
          );
          if (!kfRes.ok || !kfRes.path) {
            ctx.onError(kfRes.error || "首帧生成失败，无法驱动视频生成");
            return;
          }
          firstFramePath = kfRes.path;
        }

        const vidRes = await generateNleI2vClip({
          prompt: `${genStyle}, ${genFraming}, ${genLens}, ${genPrompt.trim()}`,
          firstFramePath,
          ratio: state.ratio,
          durationSec: genDuration,
        });
        outputPath = vidRes.videoPath;
        producedVideo = true;
      } else {
        const result = await generateShotImageViaJobs(
          fullPrompt,
          state.ratio,
          undefined,
          refImagePaths,
        );
        if (!result.ok || !result.path) {
          ctx.onError(result.error || "生成任务未返回文件路径");
          return;
        }
        outputPath = result.path;
      }

      const imported = await importNleMediaFile(outputPath);
      const variant: VideoOsGenVariant = {
        id: makeNleId("gen"),
        name: `${genFraming}·${genStyle}`,
        sourcePath: imported.sourcePath,
        kind: producedVideo ? "视频" : "图像",
        mode: producedVideo ? `${genMode}·I2V` : genMode,
        prompt: genPrompt.trim(),
        duration: producedVideo && imported.durationSec > 0.5 ? Math.round(imported.durationSec * 10) / 10 : genDuration,
      };
      ctx.onCommitState((prev) => {
        const curMeta = ensureVideoOsMeta(prev);
        const withAsset = prev.assets.some((x) => x.sourcePath === imported.sourcePath)
          ? prev
          : { ...prev, assets: [imported, ...prev.assets] };
        return {
          ...withAsset,
          videoOsMeta: {
            ...curMeta,
            generated: [variant, ...curMeta.generated].slice(0, 24),
          },
        };
      }, `AI 生成分镜「${variant.name}」`);
      ctx.onNotify(
        producedVideo
          ? `已调用「${videoStatus?.providerLabel || "视频模型"}」生成真实动态视频并入库`
          : "已生成高清分镜画面（支持 2× 超采样防糊运镜）并保存到资产库",
      );
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const attachVariantToTimeline = (variant: VideoOsGenVariant) => {
    ctx.onCommitState((prev) => {
      const targetClipId = makeNleId("vclip");
      const asset = prev.assets.find((a) => a.sourcePath === variant.sourcePath);
      const isRealVideo =
        asset?.mediaType === "video" ||
        /\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(variant.sourcePath);
      const clipDur = Math.max(
        1.5,
        isRealVideo && asset?.durationSec ? asset.durationSec : variant.duration,
      );
      const resolvedMotion: NleMotionPreset = isRealVideo ? "none" : genMotion;
      const realization = isRealVideo
        ? ("real_video_clip" as const)
        : resolvedMotion === "none"
          ? ("still_image" as const)
          : ("image_2d_motion" as const);
      const newClip = {
        id: targetClipId,
        assetId: asset?.id ?? makeNleId("asset"),
        sourcePath: variant.sourcePath,
        mediaType: (isRealVideo ? "video" : "image") as "video" | "image",
        label: variant.name,
        sourceStart: 0,
        sourceEnd: clipDur,
        sourceDuration: clipDur,
        speed: 1,
        volume: 0,
        fit: asset ? recommendedFitForAsset(prev.ratio, asset.width, asset.height) : ("blur_fill" as const),
        framing: genFraming,
        lens: genLens,
        styleNote: variant.prompt,
        motionPreset: resolvedMotion,
        realization,
        production: {
          shotId: targetClipId,
          requestedMedia: isRealVideo ? ("ai_dynamic_video" as const) : ("ai_image" as const),
          actualRealization: realization,
        },
        colorPreset: "none" as const,
        transitionAfter: "dissolve" as const,
        transitionDuration: 0.45,
        hasAudio: asset?.hasAudio ?? false,
        thumbs: asset?.thumbs?.length ? asset.thumbs : isRealVideo ? [] : [variant.sourcePath],
      };
      return {
        ...prev,
        videoTrack: [...prev.videoTrack, newClip],
      };
    }, `将生成变体「${variant.name}」加入 V1 时间线`);
    ctx.onSelectShot(state.videoTrack.length);
    ctx.onNotify("已将生成镜头排入 V1 时间线");
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 顶栏切换 */}
      <section className="tactile-card flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-white p-4">
        <div>
          <h2 className="text-[16px] font-semibold text-ink">
            {viewMode === "assets" ? "项目资产库（真实媒体文件 + 全局角色风格卡）" : "AI 镜头生成器"}
          </h2>
          <p className="mt-0.5 text-[12px] text-ink-2">
            {viewMode === "assets"
              ? `当前工程已入库 ${state.assets.length} 份素材，全局角色/品牌集 ${collections.length} 组`
              : "由云章出图队列驱动生成分镜关键帧，支持一键附带运镜入轨到时间线"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-full bg-paper-2 p-1 ring-1 ring-black/6">
            {[
              { id: "assets" as const, label: "资产库" },
              { id: "generate" as const, label: "镜头生成" },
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
                      layoutId="assetsGenerateTabPill"
                      transition={TACTILE_SPRING}
                      className="absolute inset-0 rounded-full bg-white shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{t.label}</span>
                </button>
              );
            })}
          </div>
          {state.assets.some((a) => a.mediaType === "video" || a.mediaType === "image") && (
            <>
              <button
                type="button"
                disabled={scanningHighlights || contactSheetLoading}
                onClick={() =>
                  void handleOpenContactSheet(
                    state.assets.filter((a) => a.mediaType === "video" || a.mediaType === "image"),
                    state.title || "全库素材",
                  )
                }
                className="tactile-press flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-[12px] font-medium text-ink ring-1 ring-black/8 hover:text-[#7959F5] disabled:opacity-50"
                title="展开自然镜胶片接触表，人工 Pin 必留或剔除片段后再智能排镜"
              >
                <LayoutGrid className="h-3.5 w-3.5 text-[#7959F5]" />
                自然镜胶片拆解
              </button>
              <button
                type="button"
                disabled={scanningHighlights}
                onClick={() => void handleSmartMashupAllAssets()}
                className="tactile-press flex items-center gap-1.5 rounded-xl bg-[#7959F5] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
                title="按 FFmpeg 自然镜切点 + VLM 视觉评分自动交错混剪所有资产到 V1"
              >
                {scanningHighlights ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                全库自然镜混剪
              </button>
            </>
          )}
          {ctx.onOpenBrowserUrl && (
            <button
              type="button"
              onClick={() => ctx.onOpenBrowserUrl?.("https://www.sakugabooru.com/post?tags=clannad", "下载无字幕动画切片后一键导入云章剪辑")}
              className="tactile-press flex items-center gap-1.5 rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink hover:text-[#FF7545]"
              title="打开内置浏览器下载无字幕动画原画切片或免费配乐"
            >
              <Globe className="h-3.5 w-3.5 text-[#FF7545]" />
              内置浏览器找素材
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleOpenLibrary()}
            className="tactile-press flex items-center gap-1.5 rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink hover:text-[#FF7545]"
          >
            <Film className="h-3.5 w-3.5" />
            作品库直导
          </button>
          <button
            type="button"
            onClick={() => setHistoryOpen(true)}
            className="tactile-press flex items-center gap-1.5 rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink hover:text-[#FF7545]"
          >
            <History className="h-3.5 w-3.5" />
            生成历史 ({meta.generated.length})
          </button>
          <button
            type="button"
            disabled={importing}
            onClick={() => void handleImportFiles("all")}
            className="tactile-press flex items-center gap-1.5 rounded-xl bg-[#FF7545] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
          >
            {importing ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderPlus className="h-3.5 w-3.5" />
            )}
            导入本地素材
          </button>
        </div>
      </section>

      {viewMode === "assets" ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* 左+中：分类与列表 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {ASSET_CATS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCat(c)}
                    className={`tactile-press rounded-full px-3 py-1 text-[11px] font-medium ${
                      cat === c
                        ? "bg-[#17191D] text-white"
                        : "bg-paper-2 text-ink-2 hover:text-ink"
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setHdOnly((v) => !v)}
                  className={`tactile-press rounded-full px-2.5 py-1 text-[11px] font-medium ring-1 ${
                    hdOnly
                      ? "bg-emerald-50 text-emerald-700 ring-emerald-500/35"
                      : "bg-paper-2 text-ink-3 ring-black/6"
                  }`}
                  title="只保留短边 ≥720px 的高清画面素材"
                >
                  {hdOnly ? "✓ 仅看 ≥720P 高清" : "全部画质"}
                </button>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="过滤文件名..."
                    className="tactile-input w-40 rounded-xl bg-paper-2 py-1 pl-7 pr-2.5 text-[12px]"
                  />
                </div>
                <div className="flex rounded-xl bg-paper-2 p-0.5">
                  <button
                    type="button"
                    onClick={() => setLayoutMode("card")}
                    className={`rounded-lg p-1.5 ${layoutMode === "card" ? "bg-white shadow-sm" : "text-ink-3"}`}
                    title="卡片视图"
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutMode("table")}
                    className={`rounded-lg p-1.5 ${layoutMode === "table" ? "bg-white shadow-sm" : "text-ink-3"}`}
                    title="表格视图"
                  >
                    <List className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {cat === "角色与风格集" ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[12px] text-ink-2">
                  <span>同步自云章创意资产库（CreativeRuntime）</span>
                  <button
                    type="button"
                    onClick={() => void loadCollections()}
                    className="inline-flex items-center gap-1 text-[11px] text-[#FF7545]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    刷新
                  </button>
                </div>
                {collections.length === 0 ? (
                  <div className="rounded-2xl bg-paper-2 p-6 text-center text-[12px] text-ink-3">
                    全局角色/品牌集暂无条目，可在「作品资产」中建立角色设定后自动同步到此。
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {collections.map((col) => (
                      <div key={col.id} className="rounded-2xl bg-paper-2/75 p-3 ring-1 ring-black/5">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-ink">
                            <UserCheck className="h-3.5 w-3.5 text-[#7959F5]" />
                            {col.name}
                          </span>
                          <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-ink-2">
                            {col.kind}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11px] text-ink-3">{col.specJson}</p>
                        <button
                          type="button"
                          onClick={() => {
                            setGenPrompt(`${col.name} (${col.kind}) 角色出镜画面，电影质感，35mm`);
                            ctx.onNavigate("generate");
                          }}
                          className="tactile-press mt-2 rounded-lg bg-white px-2.5 py-1 text-[11px] font-medium text-[#FF7545] ring-1 ring-black/6"
                        >
                          带入镜头生成器 →
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : filteredAssets.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-black/12 p-8 text-center text-[12px] text-ink-3">
                当前分类暂无素材，可点击右上角「导入本地素材」或去「镜头生成」创建画面。
              </div>
            ) : layoutMode === "card" ? (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {filteredAssets.map((a) => {
                  const thumb = a.thumbs[0] || (a.mediaType === "image" ? a.sourcePath : "");
                  const selected = selectedAsset?.id === a.id;
                  return (
                    <div
                      key={a.id}
                      onClick={() => setSelectedAssetId(a.id)}
                      className={`tactile-card cursor-pointer overflow-hidden rounded-2xl bg-paper-2/65 ring-1 ${
                        selected ? "ring-[#FF7545]" : "ring-black/6"
                      }`}
                    >
                      <div className="relative">
                        <HoverScrubThumb
                          thumbs={a.thumbs}
                          fallbackSrc={thumb}
                          mediaType={a.mediaType}
                          alt={a.name}
                        />
                        <span className="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[10px] text-white">
                          <span>{a.mediaType === "video" ? "视频" : a.mediaType === "image" ? "图像" : "音频"}</span>
                          {a.mediaType !== "audio" && a.width && a.height ? (
                            <span
                              className={`rounded px-1 text-[9px] font-semibold ${
                                Math.min(a.width, a.height) < 480
                                  ? "bg-amber-400 text-black"
                                  : Math.min(a.width, a.height) >= 1080
                                    ? "bg-emerald-400 text-black"
                                    : Math.min(a.width, a.height) >= 720
                                      ? "bg-sky-400 text-black"
                                      : "bg-white/25 text-white"
                              }`}
                            >
                              {Math.min(a.width, a.height) < 480
                                ? "⚠ 低清"
                                : Math.min(a.width, a.height) >= 1080
                                  ? "1080P+"
                                  : Math.min(a.width, a.height) >= 720
                                    ? "720P"
                                    : "SD"}
                            </span>
                          ) : null}
                        </span>
                      </div>
                      <div className="p-2.5">
                        <div className="truncate text-[12px] font-semibold text-ink">{a.name}</div>
                        <div className="mt-0.5 text-[11px] text-ink-3 tabular-nums-strict">
                          {formatNleTimecode(a.durationSec)}
                          {a.width && a.height ? ` · ${a.width}×${a.height}` : ""}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl ring-1 ring-black/6">
                <table className="w-full text-left text-[12px]">
                  <thead className="bg-paper-2 text-[11px] text-ink-2">
                    <tr>
                      <th className="px-3 py-2">名称</th>
                      <th className="px-3 py-2">类型</th>
                      <th className="px-3 py-2">时长</th>
                      <th className="px-3 py-2">分辨率</th>
                      <th className="px-3 py-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAssets.map((a) => (
                      <tr
                        key={a.id}
                        onClick={() => setSelectedAssetId(a.id)}
                        className="cursor-pointer border-t border-black/6 hover:bg-paper-2/50"
                      >
                        <td className="px-3 py-2 font-medium text-ink">{a.name}</td>
                        <td className="px-3 py-2 text-ink-2">{a.mediaType}</td>
                        <td className="px-3 py-2 tabular-nums-strict">{a.durationSec.toFixed(1)}s</td>
                        <td className="px-3 py-2 text-ink-3 tabular-nums-strict">
                          {a.width && a.height ? `${a.width}×${a.height}` : "—"}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAddAssetToTimeline(a);
                            }}
                            className="rounded-lg bg-[#FF7545]/12 px-2 py-0.5 text-[11px] font-medium text-[#FF7545]"
                          >
                            加入轨道
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 右栏：选中资产检视器 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-4">
            <h3 className="text-[13px] font-semibold text-ink">资产属性检视</h3>
            {!selectedAsset ? (
              <div className="rounded-2xl bg-paper-2 p-6 text-center text-[12px] text-ink-3">
                点击左侧任意素材可查看详情并一键排入时间线。
              </div>
            ) : (
              <>
                <div className="overflow-hidden rounded-2xl bg-[#17191D] aspect-video flex items-center justify-center">
                  {selectedAsset.mediaType === "video" ? (
                    <video
                      src={saiosAssetUrl(selectedAsset.sourcePath)}
                      controls
                      className="h-full w-full object-contain"
                    />
                  ) : selectedAsset.mediaType === "image" ? (
                    <img
                      src={saiosAssetUrl(selectedAsset.sourcePath)}
                      alt={selectedAsset.name}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 p-4 text-white">
                      <Music2 className="h-7 w-7 text-[#FF7545]" />
                      <audio src={saiosAssetUrl(selectedAsset.sourcePath)} controls className="w-full" />
                    </div>
                  )}
                </div>
                <div className="space-y-1 text-[12px]">
                  <div className="font-semibold text-ink">{selectedAsset.name}</div>
                  <div className="break-all text-[11px] text-ink-3">{selectedAsset.sourcePath}</div>
                  <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                    <span className="rounded-full bg-paper-2 px-2 py-0.5 text-ink-2 tabular-nums-strict">
                      时长 {selectedAsset.durationSec.toFixed(2)}s
                    </span>
                    {selectedAsset.width && selectedAsset.height && (
                      <span className="rounded-full bg-paper-2 px-2 py-0.5 text-ink-2 tabular-nums-strict">
                        {selectedAsset.width}×{selectedAsset.height}
                      </span>
                    )}
                    <span className="rounded-full bg-paper-2 px-2 py-0.5 text-ink-2">
                      {selectedAsset.hasAudio ? "含音轨" : "无音轨"}
                    </span>
                  </div>
                </div>
                <div className="mt-auto space-y-2">
                  {selectedAsset.mediaType === "video" && (
                    <div className="grid grid-cols-1 gap-1.5">
                      <button
                        type="button"
                        disabled={scanningHighlights}
                        onClick={() => void handleVisionHighlightCut(selectedAsset)}
                        className="tactile-press flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#7959F5] py-2 text-[12px] font-semibold text-white disabled:opacity-50"
                      >
                        {scanningHighlights ? (
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" />
                        )}
                        {scanningHighlights ? "正在视觉扫描高光镜头..." : "视觉高光智能混剪入 V1"}
                      </button>
                      <button
                        type="button"
                        disabled={contactSheetLoading}
                        onClick={() => void handleOpenContactSheet([selectedAsset], selectedAsset.name)}
                        className="tactile-press flex w-full items-center justify-center gap-1.5 rounded-xl bg-paper-2 py-1.5 text-[11.5px] font-medium text-ink ring-1 ring-black/6 hover:text-[#7959F5]"
                      >
                        <LayoutGrid className="h-3.5 w-3.5 text-[#7959F5]" />
                        打开自然镜胶片接触表（Pin / 剔除）
                      </button>
                    </div>
                  )}
                  {selectedAsset.mediaType !== "audio" && (
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setRefAssetIds((prev) =>
                            prev.includes(selectedAsset.id)
                              ? prev.filter((x) => x !== selectedAsset.id)
                              : [...prev, selectedAsset.id],
                          );
                        }}
                        className={`tactile-press rounded-xl py-1.5 text-[11px] font-medium ring-1 ${
                          refAssetIds.includes(selectedAsset.id)
                            ? "bg-[#FFF4EE] text-[#D95525] ring-[#FF7545]/35"
                            : "bg-paper-2 text-ink-2 ring-black/6"
                        }`}
                      >
                        {refAssetIds.includes(selectedAsset.id) ? "✓ 已设参考图" : "+ 设为参考图"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          ctx.onCommitState(
                            (prev) => appendAssetToState(prev, selectedAsset, "overlay"),
                            `将「${selectedAsset.name}」作为 V2 贴片`,
                          );
                          ctx.onNotify(`已加入 V2 画中画/贴片轨`);
                        }}
                        className="tactile-press rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink ring-1 ring-black/6 hover:text-[#7959F5]"
                      >
                        + 作为 V2 贴片/画中画
                      </button>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleAddAssetToTimeline(selectedAsset)}
                      className="tactile-press flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#FF7545] py-2 text-[12px] font-semibold text-white"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      排入多轨时间线
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteAsset(selectedAsset.id)}
                      className="tactile-press rounded-xl bg-rose-50 px-3 py-2 text-rose-600"
                      title="从工程移除"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      ) : (
        /* AI 镜头生成模式 */
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-5">
            <div>
              <div className="mb-1.5 text-[12px] font-semibold text-ink">生成模式</div>
              <div className="grid grid-cols-4 gap-1.5">
                {GEN_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setGenMode(m)}
                    className={`tactile-press rounded-xl py-1.5 text-[11px] font-medium ring-1 ${
                      genMode === m
                        ? "bg-[#17191D] text-white ring-[#17191D]"
                        : "bg-paper-2 text-ink-2 ring-black/5"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              {genMode.includes("视频") && (
                <p
                  className={`mt-1.5 rounded-xl px-2.5 py-1.5 text-[11px] ${
                    videoStatus?.configured
                      ? "bg-emerald-50 text-emerald-800"
                      : "bg-amber-50 text-amber-800"
                  }`}
                >
                  {videoStatus?.configured
                    ? `✓ 已直连视频模型「${videoStatus.providerLabel} (${videoStatus.model})」，将基于首帧/参考图直接产出真实动态 MP4 视频`
                    : `未检测到视频模型服务（请在「设置 → 模型中心」配置火山 Seedance / 硅基流动 Wan2.2 / Muse）；当前将生成高清首帧并启用 2× 超采样抗糊运镜（${genMotion}）`}
                </p>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-semibold text-ink">画面提示词</span>
                  <div className="flex rounded-lg bg-paper-2 p-0.5 text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => setPromptMode("free")}
                      className={`rounded-md px-2 py-0.5 ${promptMode === "free" ? "bg-white font-semibold text-ink shadow-2xs" : "text-ink-3"}`}
                    >
                      自由描述
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPromptMode("structured");
                        syncStructuredPrompt(structFields);
                      }}
                      className={`rounded-md px-2 py-0.5 ${promptMode === "structured" ? "bg-white font-semibold text-ink shadow-2xs" : "text-ink-3"}`}
                    >
                      结构化拼装
                    </button>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {state.videoTrack[shotIndex] && (
                    <button
                      type="button"
                      onClick={() => {
                        const clip = state.videoTrack[shotIndex]!;
                        setPromptMode("free");
                        setGenPrompt(
                          clip.styleNote ||
                            `${clip.label}，${clip.framing || "中景"}，${clip.lens || "35mm"}，${meta.visualStyle || "电影质感"}`,
                        );
                        ctx.onNotify(`已从第 ${shotIndex + 1} 镜反推提示词`);
                      }}
                      className="tactile-press rounded-lg bg-paper-2 px-2 py-1 text-[11px] font-medium text-ink-2 hover:text-ink"
                    >
                      从当前镜反推
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={expandingPrompt}
                    onClick={() => void handleAiExpandPrompt()}
                    className="tactile-press inline-flex items-center gap-1 rounded-lg bg-[#7959F5]/12 px-2 py-1 text-[11px] font-medium text-[#7959F5]"
                  >
                    {expandingPrompt ? (
                      <LoaderCircle className="h-3 w-3 animate-spin" />
                    ) : (
                      <Wand2 className="h-3 w-3" />
                    )}
                    AI 扩写摄影词
                  </button>
                </div>
              </div>
              {promptMode === "structured" ? (
                <div className="grid grid-cols-2 gap-2 rounded-2xl bg-paper-2/75 p-2.5 ring-1 ring-black/5">
                  {(
                    [
                      { key: "subject", label: "主体与动作" },
                      { key: "camera", label: "机位与运镜" },
                      { key: "lighting", label: "光线氛围" },
                      { key: "texture", label: "胶片与材质" },
                    ] as const
                  ).map((f) => (
                    <div key={f.key}>
                      <label className="mb-0.5 block text-[10px] text-ink-3">{f.label}</label>
                      <input
                        type="text"
                        value={structFields[f.key]}
                        onChange={(e) =>
                          syncStructuredPrompt({ ...structFields, [f.key]: e.target.value })
                        }
                        className="tactile-input w-full rounded-lg bg-white px-2 py-1 text-[11px] text-ink"
                      />
                    </div>
                  ))}
                  <div className="col-span-2 rounded-lg bg-white/80 px-2 py-1 text-[10.5px] text-ink-2">
                    合成词：{genPrompt}
                  </div>
                </div>
              ) : (
                <textarea
                  rows={4}
                  value={genPrompt}
                  onChange={(e) => setGenPrompt(e.target.value)}
                  className="tactile-input w-full rounded-2xl bg-paper-2 p-3 text-[12px] leading-relaxed text-ink"
                  placeholder="描写主体、景别、光影与材质..."
                />
              )}
            </div>

            <div>
              <div className="mb-1.5 text-[12px] font-semibold text-ink">视觉风格预设</div>
              <div className="flex flex-wrap gap-1.5">
                {GEN_STYLES.map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setGenStyle(st)}
                    className={`tactile-press rounded-full px-3 py-1 text-[11px] font-medium ${
                      genStyle === st ? "bg-[#FF7545] text-white" : "bg-paper-2 text-ink-2"
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-ink-2">景别 / 焦段</label>
                <div className="flex gap-1.5">
                  <select
                    value={genFraming}
                    onChange={(e) => setGenFraming(e.target.value)}
                    className="tactile-input w-1/2 rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                  >
                    {["远景", "全景", "中景", "近景", "特写"].map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                  <select
                    value={genLens}
                    onChange={(e) => setGenLens(e.target.value)}
                    className="tactile-input w-1/2 rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                  >
                    {["24mm", "35mm", "50mm", "85mm"].map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-ink-2">动态运镜 & 时长 ({genDuration}s)</label>
                <div className="flex gap-1.5">
                  <select
                    value={genMotion}
                    onChange={(e) => setGenMotion(e.target.value as NleMotionPreset)}
                    className="tactile-input w-2/3 rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                  >
                    {NLE_MOTION_PRESETS.map((m) => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={2}
                    max={15}
                    value={genDuration}
                    onChange={(e) => setGenDuration(Math.max(2, Number(e.target.value) || 4))}
                    className="tactile-input w-1/3 rounded-xl bg-paper-2 px-2 py-1.5 text-[12px] tabular-nums-strict"
                  />
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={generating || !genPrompt.trim()}
              onClick={() => void handleRunGenerate()}
              className="tactile-press mt-auto flex items-center justify-center gap-2 rounded-2xl bg-[#FF7545] py-2.5 text-[13px] font-semibold text-white shadow-sm disabled:opacity-50"
            >
              {generating ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {generating ? "正在调用出图队列生成中..." : "立即生成镜头画面"}
            </button>
          </section>

          {/* 右栏：已生成变体结果 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-7">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <ImageIcon className="h-4 w-4 text-[#FF7545]" />
                <h3 className="text-[13px] font-semibold text-ink">
                  本次生成候选镜头（{meta.generated.length}）
                </h3>
              </div>
              <button
                type="button"
                onClick={() => ctx.onNavigate("director")}
                className="text-[11px] font-medium text-[#FF7545] hover:underline"
              >
                返回导演台 →
              </button>
            </div>

            {(state.missingShots?.length ?? 0) > 0 && (
              <div className="rounded-2xl border border-amber-300 bg-amber-50/90 p-3 text-[11.5px] text-amber-950">
                <div className="mb-1.5 font-semibold">
                  待补齐镜位（{state.missingShots!.length} 镜 · 仅单镜补齐，不影响已锁定镜头）
                </div>
                <div className="space-y-1.5">
                  {state.missingShots!.map((m) => (
                    <div
                      key={m.shotId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-2.5 py-1.5 ring-1 ring-amber-200"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">
                          #{m.shotIndex + 1} {m.label} · {m.targetDurationSec.toFixed(1)}s
                        </div>
                        <div className="truncate text-[10.5px] text-ink-3">{m.reason}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void repairMissingShotInProject(state, m.shotId)
                            .then((r) => {
                              ctx.onCommitState(() => r.nextProject, `补齐缺镜「${m.label}」`);
                              ctx.onNotify(`已定向补齐缺镜「${r.repairedClip.label}」`);
                            })
                            .catch((err) => ctx.onError(err instanceof Error ? err.message : String(err)));
                        }}
                        className="tactile-press rounded-lg bg-[#17191D] px-2.5 py-1 text-[11px] font-medium text-white"
                      >
                        单镜补齐
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {meta.generated.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-black/10 p-10 text-center text-[12px] text-ink-3">
                点击左侧「立即生成镜头画面」后，真实生成的图片将在此展示，支持一键排入 V1 主时间线。
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {meta.generated.map((v) => {
                  const isVid = /\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(v.sourcePath);
                  return (
                    <div key={v.id} className="tactile-card overflow-hidden rounded-2xl bg-paper-2/65 ring-1 ring-black/6">
                      <div className="relative aspect-video bg-[#17191D]">
                        {isVid ? (
                          <video
                            src={saiosAssetUrl(v.sourcePath)}
                            controls
                            muted
                            loop
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <img src={saiosAssetUrl(v.sourcePath)} alt={v.name} className="h-full w-full object-cover" />
                        )}
                        <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] text-white">
                          {v.mode} · {v.duration}s
                        </span>
                      </div>
                      <div className="p-3">
                        <div className="text-[12px] font-semibold text-ink">{v.name}</div>
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-ink-3">{v.prompt}</p>
                        <button
                          type="button"
                          onClick={() => attachVariantToTimeline(v)}
                          className="tactile-press mt-2.5 flex w-full items-center justify-center gap-1 rounded-xl bg-[#17191D] py-1.5 text-[11px] font-medium text-white"
                        >
                          <Check className="h-3.5 w-3.5 text-[#FF7545]" />
                          采纳并排入 V1 时间线
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* 作品库直导视频弹窗 */}
      <AnimatePresence>
        {libraryOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs"
            onClick={() => setLibraryOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={TOP_DRAWER_TRANSITION}
              onClick={(e) => e.stopPropagation()}
              className="tactile-card flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-[24px] bg-white p-5 shadow-xl"
            >
              <div className="mb-3 flex items-center justify-between border-b border-black/6 pb-3">
                <div className="flex items-center gap-2">
                  <Film className="h-4 w-4 text-[#FF7545]" />
                  <h3 className="text-[15px] font-semibold text-ink">从云章作品库直导视频</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setLibraryOpen(false)}
                  className="rounded-lg p-1 text-ink-3 hover:bg-paper-2 hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto pr-1">
                {libraryLoading ? (
                  <div className="flex items-center justify-center gap-2 p-8 text-[12px] text-ink-3">
                    <LoaderCircle className="h-4 w-4 animate-spin" />
                    正在读取作品库视频列表...
                  </div>
                ) : libraryVideos.length === 0 ? (
                  <div className="rounded-2xl bg-paper-2 p-8 text-center text-[12px] text-ink-3">
                    作品库暂无已生成视频，您可直接点击「导入本地素材」选择磁盘里的番剧/实拍文件。
                  </div>
                ) : (
                  libraryVideos.map((v) => (
                    <div
                      key={v.path}
                      className="flex items-center justify-between gap-3 rounded-2xl bg-paper-2/75 p-3 ring-1 ring-black/6"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[12px] font-semibold text-ink">{v.name}</div>
                        <div className="mt-0.5 truncate text-[11px] text-ink-3 tabular-nums-strict">
                          {(v.size / (1024 * 1024)).toFixed(1)} MB · {v.path}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={importing}
                        onClick={() => void handleImportLibraryVideo(v)}
                        className="tactile-press shrink-0 rounded-xl bg-[#FF7545] px-3 py-1.5 text-[11px] font-semibold text-white"
                      >
                        导入入轨
                      </button>
                    </div>
                  ))
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 生成历史抽屉/弹窗 */}
      <AnimatePresence>
        {historyOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-xs"
            onClick={() => setHistoryOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={TOP_DRAWER_TRANSITION}
              onClick={(e) => e.stopPropagation()}
              className="tactile-card flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-[24px] bg-white p-5 shadow-xl"
            >
              <div className="mb-3 flex items-center justify-between border-b border-black/6 pb-3">
                <div className="flex items-center gap-2">
                  <History className="h-4 w-4 text-[#FF7545]" />
                  <h3 className="text-[15px] font-semibold text-ink">
                    镜头生成历史记录（{meta.generated.length}）
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setHistoryOpen(false)}
                  className="rounded-lg p-1 text-ink-3 hover:bg-paper-2 hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
                {(state.missingShots?.length ?? 0) > 0 && (
              <div className="rounded-2xl border border-amber-300 bg-amber-50/90 p-3 text-[11.5px] text-amber-950">
                <div className="mb-1.5 font-semibold">
                  待补齐镜位（{state.missingShots!.length} 镜 · 仅单镜补齐，不影响已锁定镜头）
                </div>
                <div className="space-y-1.5">
                  {state.missingShots!.map((m) => (
                    <div
                      key={m.shotId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-2.5 py-1.5 ring-1 ring-amber-200"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">
                          #{m.shotIndex + 1} {m.label} · {m.targetDurationSec.toFixed(1)}s
                        </div>
                        <div className="truncate text-[10.5px] text-ink-3">{m.reason}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void repairMissingShotInProject(state, m.shotId)
                            .then((r) => {
                              ctx.onCommitState(() => r.nextProject, `补齐缺镜「${m.label}」`);
                              ctx.onNotify(`已定向补齐缺镜「${r.repairedClip.label}」`);
                            })
                            .catch((err) => ctx.onError(err instanceof Error ? err.message : String(err)));
                        }}
                        className="tactile-press rounded-lg bg-[#17191D] px-2.5 py-1 text-[11px] font-medium text-white"
                      >
                        单镜补齐
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {meta.generated.length === 0 ? (
                  <div className="rounded-2xl bg-paper-2 p-8 text-center text-[12px] text-ink-3">
                    暂无历史生成记录，在「镜头生成」出图后将自动归档于此。
                  </div>
                ) : (
                  meta.generated.map((v) => (
                    <div
                      key={v.id}
                      className="flex flex-wrap items-center gap-3 rounded-2xl bg-paper-2/75 p-2.5 ring-1 ring-black/6"
                    >
                      <img
                        src={saiosAssetUrl(v.sourcePath)}
                        alt={v.name}
                        className="h-16 w-28 shrink-0 rounded-xl bg-[#17191D] object-cover"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[12px] font-semibold text-ink">{v.name}</span>
                          <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-ink-2">
                            {v.mode} · {v.duration}s
                          </span>
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-ink-3">{v.prompt}</p>
                      </div>
                      <div className="flex shrink-0 flex-col gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setGenPrompt(v.prompt);
                            setPromptMode("free");
                            setHistoryOpen(false);
                            ctx.onNavigate("generate");
                          }}
                          className="tactile-press rounded-lg bg-white px-2.5 py-1 text-[11px] font-medium text-ink ring-1 ring-black/8"
                        >
                          复用提示词
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            attachVariantToTimeline(v);
                            setHistoryOpen(false);
                          }}
                          className="tactile-press rounded-lg bg-[#FF7545] px-2.5 py-1 text-[11px] font-medium text-white"
                        >
                          排入 V1
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <VideoOsShotContactSheet
        open={contactSheetOpen}
        title={contactSheetTitle}
        shots={contactSheetShots}
        pinnedKeys={pinnedShotKeys}
        excludedKeys={excludedShotKeys}
        loading={contactSheetLoading}
        onTogglePin={(key) => {
          setPinnedShotKeys((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
          setExcludedShotKeys((prev) => {
            if (!prev.has(key)) return prev;
            const next = new Set(prev);
            next.delete(key);
            return next;
          });
        }}
        onToggleExclude={(key) => {
          setExcludedShotKeys((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          });
          setPinnedShotKeys((prev) => {
            if (!prev.has(key)) return prev;
            const next = new Set(prev);
            next.delete(key);
            return next;
          });
        }}
        onResetMarks={() => {
          setPinnedShotKeys(new Set());
          setExcludedShotKeys(new Set());
        }}
        onClose={() => setContactSheetOpen(false)}
        onCommitMashup={() => void handleCommitContactSheetMashup()}
      />
    </div>
  );
}
