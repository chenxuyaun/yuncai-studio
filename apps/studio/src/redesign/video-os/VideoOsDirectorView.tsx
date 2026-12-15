/**
 * AI Video OS 「AI 导演工作台」（#director）—— 暖纸浅色版：
 * 对应 AI Video OS v2.2 的 Director 主视图：
 * 1) 顶部项目状态栏 + 4 张实时世界状态指标卡；
 * 2) 左栏：真实调用 `runAiDirectorTurn` 的 AI 导演对话与快速指令标签；
 * 3) 中栏：`<VideoOsMonitorBox>` 实时音画监视器与镜头胶片条；
 * 4) 右栏：当前镜头检视器（AI 优化建议勾选 + 波纹延展时长 + 景别/焦段/景深/风格备注 + 跨页跳转）；
 * 5) 底部：`<VideoOsTimelineStrip mode="compact" />` 可折叠多轨时间线（拖拽排序、拆分、删除、撤销）。
 */
import { useState } from "react";
import {
  ArrowUpRight,
  Bot,
  Camera,
  Check,
  Clock,
  Film,
  LoaderCircle,
  Send,
  ShieldCheck,
  Sparkles,
  Undo2,
  Wand2,
} from "lucide-react";
import {
  produceFullAutoNleProject,
  repairMissingShotInProject,
  type AutoProduceProgress,
} from "../nle/nle-auto-producer";
import { probeNleVideoService, scanNleSmartCutShots } from "../nle/nle-api";
import {
  composeSmartMashupFromShots,
  resolveProjectBeatMarkers,
} from "../nle/nle-beat-sync";
import { isTauriEnv } from "../../saios/saios-api";
import {
  computeNleDeliverySummary,
  computeTotalProjectDuration,
  computeV1TimelineLayout,
  computeVideoOsWorldStatus,
  extendOrTrimV1ClipWithRipple,
  formatNleTimecode,
  makeNleId,
} from "../nle/nle-engine";
import { runAiDirectorTurn } from "../nle/nle-director-tools";
import type {
  NleDirectorChatMessage,
  NleDirectorContextAnchor,
  NleEditableSnapshot,
  NleFitMode,
  NleImpactFx,
  NleProjectState,
  NleSplitMode,
  NleTransitionKind,
  NleVideoClip,
} from "../nle/nle-types";
import { NLE_IMPACT_FX, NLE_SPLIT_MODES, NLE_TRANSITIONS } from "../nle/nle-types";
import { VideoOsMonitorBox } from "./VideoOsMonitorBox";
import { VideoOsTimelineStrip } from "./VideoOsTimelineStrip";
import type { VideoOsViewContext } from "./video-os-types";

interface Props {
  ctx: VideoOsViewContext;
  canUndo: boolean;
  canRedo?: boolean;
  onUndo: () => void;
  onRedo?: () => void;
  onRestoreSnapshot: (snap: NleEditableSnapshot) => void;
  onSplitAtPlayhead: () => void;
  onDuplicateSelectedShot?: () => void;
  onDeleteSelectedShot: () => void;
  onReorderV1: (fromIdx: number, toIdx: number) => void;
  onToggleTrackPref: (kind: "locked" | "hidden", trackKey: string) => void;
  onOpenExport: () => void;
}

const QUICK_DIRECTOR_PROMPTS = [
  "按自然镜边界与音乐起伏智能混剪全片",
  "把当前镜头延长 2 秒并顺延后续音画",
  "全片加上暖调胶片色彩与平滑推进转场",
  "为中段补充一条轻柔情绪底噪配乐",
];

const FRAMING_OPTIONS = ["远景", "全景", "中景", "近景", "特写"];
const LENS_OPTIONS = ["24mm", "35mm", "50mm", "85mm"];
const DEPTH_OPTIONS = ["浅景深 f/1.8", "均衡 f/2.8", "深景深 f/5.6"];
const nowEpochMs = () => Date.now();

export function VideoOsDirectorView({
  ctx,
  canUndo,
  canRedo = false,
  onUndo,
  onRedo,
  onRestoreSnapshot,
  onSplitAtPlayhead,
  onDuplicateSelectedShot,
  onDeleteSelectedShot,
  onReorderV1,
  onToggleTrackPref,
  onOpenExport,
}: Props) {
  const { state, shotIndex, currentTime, playing } = ctx;
  const world = computeVideoOsWorldStatus(state);
  const meta = world.meta;
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const activeSlot = slots[shotIndex] ?? slots[0] ?? null;
  const activeClip = activeSlot?.clip ?? null;
  const totalDur = computeTotalProjectDuration(state);

  const [promptInput, setPromptInput] = useState("");
  const [sending, setSending] = useState(false);
  const [autoPanelOpen, setAutoPanelOpen] = useState(false);
  const [autoTopic, setAutoTopic] = useState(
    () =>
      meta.creationIntent ||
      (state.title && state.title !== "云章 AI 视频工程" && state.title !== "未命名视频工程"
        ? state.title
        : ""),
  );
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoProg, setAutoProg] = useState<AutoProduceProgress | null>(null);
  const [customAnchors, setCustomAnchors] = useState<NleDirectorContextAnchor[]>([]);
  const [messages, setMessages] = useState<NleDirectorChatMessage[]>(() => [
    {
      id: "welcome-director",
      role: "director",
      text: `你好，我是 AI 导演。当前工程共有 ${state.videoTrack.length} 个镜头、总时长 ${formatNleTimecode(totalDur)}。你可以直接点选下方快捷指令，或用自然语言让我修改镜头时长、运镜、色调与音画节奏。`,
      createdAt: Date.now(),
    },
  ]);

  const [adviceChecks, setAdviceChecks] = useState<[boolean, boolean, boolean]>([true, true, false]);

  const runPrompt = async (rawText: string) => {
    const clean = rawText.trim();
    if (!clean || sending) return;
    setSending(true);
    const userMsg: NleDirectorChatMessage = {
      id: makeNleId("msg"),
      role: "user",
      text: clean,
      createdAt: nowEpochMs(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setPromptInput("");

    try {
      const anchors: NleDirectorContextAnchor[] = [...customAnchors];
      if (activeSlot && !anchors.some((a) => a.targetId === activeSlot.clip.id)) {
        anchors.push({
          id: makeNleId("anc"),
          kind: "video",
          targetId: activeSlot.clip.id,
          label: activeSlot.clip.label,
          startSec: activeSlot.timelineStart,
          endSec: activeSlot.timelineEnd,
          summary: `第 ${shotIndex + 1} 镜`,
        });
      }

      const res = await runAiDirectorTurn({
        userPrompt: clean,
        state,
        anchors: anchors.length > 0 ? anchors : undefined,
        history: messages,
      });

      ctx.onCommitState(() => res.nextState, `AI 导演：${clean.slice(0, 18)}`);
      setMessages((prev) => [
        ...prev,
        {
          id: makeNleId("msg"),
          role: "director",
          text: res.reply,
          impacts: res.impacts,
          undoSnapshot: res.undoSnapshot,
          usedFallback: res.usedFallback,
          createdAt: nowEpochMs(),
        },
      ]);
      ctx.onNotify("AI 导演已完成时间线调度并同步全局状态");
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const [repairingShotId, setRepairingShotId] = useState<string | null>(null);

  const handleRunAutoProduceHere = async () => {
    const topic = autoTopic.trim();
    if (!topic || autoBusy) return;
    setAutoBusy(true);
    setAutoProg(null);
    try {
      const creationMode = state.timelinePolicy?.creationMode ?? "narration_explainer";
      const masterClock = state.timelinePolicy?.masterClock ?? "voiceover";
      const isMashupMode = creationMode === "music_mashup" || masterClock === "music";
      const hasRealClips = state.assets.some((a) => a.mediaType === "video");
      const videoSvc = isTauriEnv()
        ? await probeNleVideoService().catch(() => null)
        : null;
      const visualMode =
        isMashupMode && hasRealClips
          ? "reuse_assets"
          : videoSvc?.configured
            ? "ai_videos"
            : "ai_images";
      const brief = meta.brief ?? {
        genre: meta.projectType,
        visualStyle: meta.visualStyle,
        mood: meta.mood,
        ratio: state.ratio,
        lockedRequirements: [topic],
      };
      const res = await produceFullAutoNleProject(
        {
          topicOrScript: topic,
          ratio: state.ratio,
          subtitlePreset: state.subtitlePreset,
          existingAssets: state.assets,
          visualMode,
          creationMode,
          masterClock,
          brief,
          fallbackPolicy: "strict_missing",
          characterRefPaths: state.continuityVault?.characterRefs.map((r) => r.imagePath),
          sceneRefPaths: state.continuityVault?.sceneRefs.map((r) => r.imagePath),
          propRefPaths: state.continuityVault?.propRefs.map((r) => r.imagePath),
        },
        (p) => setAutoProg(p),
      );
      let finalProject: NleProjectState = {
        ...res.project,
        projectId: state.projectId,
        bgmTrack: res.project.bgmTrack.length > 0 ? res.project.bgmTrack : state.bgmTrack,
        videoOsMeta: {
          ...meta,
          creationIntent: topic,
          brief,
        },
      };
      if (isMashupMode && hasRealClips && isTauriEnv()) {
        const videoPaths = state.assets.filter((a) => a.mediaType === "video").map((a) => a.sourcePath);
        const scan = await scanNleSmartCutShots(videoPaths, topic, true).catch(() => null);
        if (scan && scan.shots.length > 0) {
          const leadBgm = finalProject.bgmTrack[0];
          const peaks = leadBgm?.waveformPeaks ?? [];
          const span = leadBgm ? Math.max(4, leadBgm.sourceEnd - leadBgm.sourceStart) : 0;
          const beats =
            leadBgm && peaks.length >= 8 && span > 0
              ? resolveProjectBeatMarkers(finalProject, 0.55)
              : [];
          if (beats.length > 0) {
            finalProject = composeSmartMashupFromShots(finalProject, scan.shots, beats, peaks, {
              fastCutFlash: Boolean(finalProject.timelinePolicy?.allowFastCutFlash),
              editingGrammar: finalProject.timelinePolicy?.editingGrammar ?? "film_v2",
            }).nextState;
          }
        }
      }
      const missingCount = finalProject.missingShots?.length ?? 0;
      ctx.onCommitState(
        () => finalProject,
        `AI 全自动编排 (${finalProject.videoTrack.length} 镜${missingCount > 0 ? ` · ${missingCount} 缺镜` : ""})`,
      );
      setAutoPanelOpen(false);
      ctx.onNotify(
        missingCount > 0
          ? `已完成首版编排：${finalProject.videoTrack.length} 镜可用，另有 ${missingCount} 个缺镜待补齐（未擅自用静态图或循环镜头掩盖）`
          : `已完成多轨自动编排：${finalProject.videoTrack.length} 镜画面、${finalProject.voiceoverTrack.length} 段配音、${finalProject.subtitleTrack.length} 条字幕（尚需 FFmpeg 渲染核验）`,
      );
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoBusy(false);
    }
  };

  const handleRepairMissingShot = async (slotId: string) => {
    const slot = state.missingShots?.find((m) => m.shotId === slotId);
    if (!slot || repairingShotId) return;
    setRepairingShotId(slotId);
    try {
      const repaired = await repairMissingShotInProject(state, slot.shotId);
      ctx.onCommitState(() => repaired.nextProject, `补齐缺镜「${slot.label}」`);
      ctx.onNotify(`已定向补齐缺镜「${repaired.repairedClip.label}」`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRepairingShotId(null);
    }
  };

  const applyInspectorChecks = () => {
    if (!activeClip) return;
    const actions: string[] = [];
    ctx.onCommitState((prev) => {
      let next = prev;
      if (adviceChecks[0]) {
        const curSlot = computeV1TimelineLayout(next.videoTrack).slots[shotIndex];
        if (curSlot) {
          const r = extendOrTrimV1ClipWithRipple(next, curSlot.clip.id, 1.5);
          if (r) {
            next = r.nextState;
            actions.push("镜头延展 +1.5s");
          }
        }
      }
      if (adviceChecks[1]) {
        next = {
          ...next,
          videoTrack: next.videoTrack.map((c, idx) =>
            idx === shotIndex
              ? {
                  ...c,
                  fit: c.fit === "contain" ? "blur_fill" : c.fit,
                  motionPreset: c.motionPreset === "none" ? "zoom_in" : c.motionPreset,
                  colorPreset: c.colorPreset === "none" ? "warm_film" : c.colorPreset,
                }
              : c,
          ),
        };
        actions.push("补全运镜与胶片调色");
      }
      if (adviceChecks[2]) {
        next = {
          ...next,
          videoTrack: next.videoTrack.map((c, idx) =>
            idx === shotIndex
              ? { ...c, transitionAfter: c.transitionAfter === "none" ? "dissolve" : c.transitionAfter }
              : c,
          ),
        };
        actions.push("加入平滑叠化转场");
      }
      return next;
    }, actions.join(" · ") || "应用导演微调");
    ctx.onNotify(actions.length > 0 ? `已应用：${actions.join("、")}` : "未勾选建议项");
  };

  const updateActiveClip = (patch: Partial<NleVideoClip>, note?: string) => {
    if (!activeClip) return;
    ctx.onCommitState(
      (prev) => ({
        ...prev,
        videoTrack: prev.videoTrack.map((c) => (c.id === activeClip.id ? { ...c, ...patch } : c)),
      }),
      note,
    );
  };

  const handleRippleDurationChange = (nextDur: number) => {
    if (!activeClip || !activeSlot) return;
    const clamped = Math.max(0.8, Math.min(45, nextDur));
    const deltaSec = Math.round((clamped - activeSlot.effectiveDuration) * 100) / 100;
    if (Math.abs(deltaSec) < 0.05) return;
    ctx.onCommitState((prev) => {
      const r = extendOrTrimV1ClipWithRipple(prev, activeClip.id, deltaSec);
      return r ? r.nextState : prev;
    }, `波纹调整镜头时长至 ${clamped.toFixed(1)}s`);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 顶部工程头与世界状态 4 指标 */}
      <section className="tactile-card rounded-[20px] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[#FF7545]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#FF7545]">
                {meta.projectType || "AI 视频导演"}
              </span>
              <h2 className="truncate text-[16px] font-semibold text-ink">{state.title}</h2>
              <span className="text-[11px] text-ink-3 tabular-nums-strict">
                {state.ratio === "source" ? "原始比例" : state.ratio} · {state.fps} fps · {formatNleTimecode(totalDur)}
              </span>
            </div>
            <p className="mt-1 truncate text-[12px] text-ink-2">
              创作意图：{meta.creationIntent || "通过 AI 导演统一驱动镜头节奏、视觉一致性与成片输出"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoPanelOpen((v) => !v)}
              className="tactile-press flex items-center gap-1 rounded-xl bg-[#FFF4EE] px-3 py-1.5 text-[12px] font-semibold text-[#D95525] ring-1 ring-[#FF7545]/25"
            >
              <Sparkles className="h-3.5 w-3.5" />
              一键 AI 成片
            </button>
            <button
              type="button"
              onClick={() => ctx.onNavigate("world")}
              className="tactile-press rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:text-ink"
            >
              查看状态依赖图
            </button>
            <button
              type="button"
              onClick={() => ctx.onNavigate("review")}
              className="tactile-press rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:text-ink"
            >
              审片体检
            </button>
            <button
              type="button"
              onClick={onOpenExport}
              className="tactile-press flex items-center gap-1.5 rounded-xl bg-[#FF7545] px-3.5 py-1.5 text-[12px] font-semibold text-white shadow-sm"
            >
              <Film className="h-3.5 w-3.5" />
              导出 MP4
            </button>
          </div>
        </div>

        {autoPanelOpen && (
          <div className="mt-3 rounded-2xl bg-[#FBF9F5] p-3 ring-1 ring-[#FF7545]/25">
            <div className="mb-1.5 flex items-center justify-between text-[12px] font-semibold text-ink">
              <span>✨ 主题/文案一键全自动成片（策划分镜 → Edge-TTS 配音 → AI 补镜 → 同步 4 轨）</span>
              {autoProg && (
                <span className="text-[11px] font-normal text-[#FF7545]">
                  {autoProg.message} ({autoProg.current}/{autoProg.total})
                </span>
              )}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={autoTopic}
                onChange={(e) => setAutoTopic(e.target.value)}
                placeholder="输入你想创作的视频主题、观点话题或分镜要点..."
                className="tactile-input flex-1 rounded-xl bg-white px-3 py-1.5 text-[12px]"
              />
              <button
                type="button"
                disabled={autoBusy || !autoTopic.trim()}
                onClick={() => void handleRunAutoProduceHere()}
                className="tactile-press flex items-center justify-center gap-1 rounded-xl bg-[#FF7545] px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
              >
                {autoBusy ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                {autoBusy ? "全自动制作中..." : "立即生成多轨工程"}
              </button>
            </div>
          </div>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2.5 md:grid-cols-4">
          {[
            {
              label: "连续性状态",
              value: `${world.continuityScore}分`,
              sub: `${world.unresolvedFindings.length} 条待优化`,
              route: "world" as const,
            },
            {
              label: "剧本场次",
              value: `${meta.scenes.length} 场`,
              sub: `完成度 ${world.storyScore}%`,
              route: "script" as const,
            },
            {
              label: "时间线镜头",
              value: `${state.videoTrack.length} 镜`,
              sub: `${state.subtitleTrack.length} 条字幕`,
              route: "timeline" as const,
            },
            {
              label: "音画协同度",
              value: `${world.audioScore}分`,
              sub: `${state.voiceoverTrack.length} 口播 · ${state.bgmTrack.length} 配乐`,
              route: "audio" as const,
            },
          ].map((m) => (
            <button
              key={m.label}
              type="button"
              onClick={() => ctx.onNavigate(m.route)}
              className="tactile-press flex items-center justify-between rounded-2xl bg-paper-2/75 px-3 py-2.5 text-left ring-1 ring-black/5 hover:bg-paper-2"
            >
              <div>
                <div className="text-[11px] text-ink-3">{m.label}</div>
                <div className="mt-0.5 text-[16px] font-semibold text-ink tabular-nums-strict">{m.value}</div>
                <div className="text-[11px] text-ink-2">{m.sub}</div>
              </div>
              <ArrowUpRight className="h-4 w-4 text-ink-3" />
            </button>
          ))}
        </div>
      </section>

      {/* 三栏主力区：AI 导演对话 / 实时音画监视器 / 镜头检视器 */}
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-12">
        {/* 左栏：AI 导演对话 */}
        <section className="tactile-card flex flex-col rounded-[20px] bg-white p-3.5 xl:col-span-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-[#7959F5]/12 text-[#7959F5]">
                <Bot className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-[13px] font-semibold text-ink">AI 视频导演</h3>
                <p className="text-[11px] text-ink-3">直接修改世界状态与多轨时间线</p>
              </div>
            </div>
            {activeClip && (
              <span className="rounded-full bg-[#FF7545]/10 px-2 py-0.5 text-[10px] font-medium text-[#FF7545]">
                锚定 #{shotIndex + 1}
              </span>
            )}
          </div>

          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {slots.slice(0, 6).map((s, idx) => {
              const pinned = customAnchors.some((a) => a.targetId === s.clip.id);
              return (
                <button
                  key={s.clip.id}
                  type="button"
                  onClick={() => {
                    setCustomAnchors((prev) =>
                      pinned
                        ? prev.filter((a) => a.targetId !== s.clip.id)
                        : [
                            ...prev,
                            {
                              id: makeNleId("anc"),
                              kind: "video",
                              targetId: s.clip.id,
                              label: s.clip.label,
                              startSec: s.timelineStart,
                              endSec: s.timelineEnd,
                              summary: `#${idx + 1}`,
                            },
                          ],
                    );
                  }}
                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                    pinned
                      ? "bg-[#7959F5] text-white"
                      : "bg-paper-2 text-ink-3 hover:text-ink"
                  }`}
                >
                  @{idx + 1} {s.clip.label.slice(0, 6)}
                </button>
              );
            })}
          </div>

          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {QUICK_DIRECTOR_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={sending}
                onClick={() => void runPrompt(q)}
                className="tactile-press rounded-full bg-paper-2 px-2.5 py-1 text-[11px] text-ink-2 ring-1 ring-black/5 hover:text-ink"
              >
                {q}
              </button>
            ))}
          </div>

          <div className="flex max-h-[310px] min-h-[210px] flex-1 flex-col gap-2 overflow-y-auto rounded-2xl bg-paper-2/60 p-2.5">
            {messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-2xl px-3 py-2 text-[12px] leading-relaxed ${
                  m.role === "user"
                    ? "ml-6 bg-[#17191D] text-white"
                    : "mr-4 bg-white text-ink ring-1 ring-black/6"
                }`}
              >
                <p className="whitespace-pre-wrap">{m.text}</p>
                {m.impacts && m.impacts.length > 0 && (
                  <div className="mt-1.5 space-y-1 border-t border-black/6 pt-1.5 text-[11px] text-ink-2">
                    {m.impacts.map((imp, idx) => (
                      <div key={idx} className="flex items-center gap-1">
                        <Check className="h-3 w-3 shrink-0 text-emerald-600" />
                        <span>{imp.summary}</span>
                      </div>
                    ))}
                  </div>
                )}
                {m.undoSnapshot && !m.undone && (
                  <button
                    type="button"
                    onClick={() => {
                      onRestoreSnapshot(m.undoSnapshot!);
                      setMessages((prev) =>
                        prev.map((x) => (x.id === m.id ? { ...x, undone: true } : x)),
                      );
                    }}
                    className="tactile-press mt-1.5 inline-flex items-center gap-1 rounded-lg bg-paper-2 px-2 py-0.5 text-[11px] text-ink-2 hover:text-ink"
                  >
                    <Undo2 className="h-3 w-3" />
                    撤回此次导演调度
                  </button>
                )}
              </div>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runPrompt(promptInput);
            }}
            className="mt-2.5 flex items-center gap-2"
          >
            <input
              type="text"
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              placeholder="告诉 AI 导演你想修改哪一镜或节奏..."
              className="tactile-input flex-1 rounded-xl bg-paper-2 px-3 py-2 text-[12px] text-ink"
            />
            <button
              type="submit"
              disabled={sending || !promptInput.trim()}
              className="tactile-press flex h-9 items-center gap-1 rounded-xl bg-[#FF7545] px-3 text-[12px] font-semibold text-white disabled:opacity-45"
            >
              {sending ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              发送
            </button>
          </form>
        </section>

        {/* 中栏：实时预览监视器 */}
        <section className="tactile-card flex flex-col rounded-[20px] bg-white p-3.5 xl:col-span-5">
          <VideoOsMonitorBox
            state={state}
            shotIndex={shotIndex}
            currentTime={currentTime}
            playing={playing}
            onSelectShot={ctx.onSelectShot}
            onSeekTo={ctx.onSeekTo}
            onTogglePlay={ctx.onTogglePlay}
            onToggleFit={(nextFit: NleFitMode) => {
              if (activeClip) updateActiveClip({ fit: nextFit }, `切换画幅适应为 ${nextFit}`);
            }}
          />
        </section>

        {/* 右栏：当前镜头检视与局部导演微调 */}
        <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-3.5 xl:col-span-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Camera className="h-4 w-4 text-[#FF7545]" />
              <h3 className="text-[13px] font-semibold text-ink">
                {activeClip ? `镜头 #${shotIndex + 1} 检视` : "镜头检视"}
              </h3>
            </div>
            {activeClip && (
              <span className="rounded-full bg-paper-2 px-2 py-0.5 text-[11px] text-ink-2 tabular-nums-strict">
                {activeSlot?.effectiveDuration.toFixed(1)}s
              </span>
            )}
          </div>

          {!activeClip ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-black/10 p-5 text-center text-[12px] text-ink-3">
              当前时间线暂无镜头。可前往「镜头生成」或「资产库」加入画面。
              <button
                type="button"
                onClick={() => ctx.onNavigate("generate")}
                className="tactile-press mt-3 rounded-xl bg-[#FF7545] px-3 py-1.5 text-[12px] font-medium text-white"
              >
                去生成第一个镜头
              </button>
            </div>
          ) : (
            <>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-ink-2">镜头标题</label>
                <input
                  type="text"
                  value={activeClip.label}
                  onChange={(e) => updateActiveClip({ label: e.target.value })}
                  className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 text-[12px] text-ink"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-[11px]">
                  <span className="flex items-center gap-1 font-medium text-ink-2">
                    <Clock className="h-3 w-3" />
                    波纹延展时长（同步后移字幕/音频）
                  </span>
                  <span className="font-semibold text-ink tabular-nums-strict">
                    {activeSlot?.effectiveDuration.toFixed(1)}s
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={25}
                  step={0.5}
                  value={activeSlot?.effectiveDuration ?? 3}
                  onChange={(e) => handleRippleDurationChange(Number(e.target.value))}
                  className="w-full accent-[#FF7545]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-ink-2">景别</label>
                  <select
                    value={activeClip.framing || "中景"}
                    onChange={(e) => updateActiveClip({ framing: e.target.value })}
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px] text-ink"
                  >
                    {FRAMING_OPTIONS.map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-ink-2">焦段</label>
                  <select
                    value={activeClip.lens || "35mm"}
                    onChange={(e) => updateActiveClip({ lens: e.target.value })}
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px] text-ink"
                  >
                    {LENS_OPTIONS.map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-ink-2">景深</label>
                  <select
                    value={activeClip.depth || "均衡 f/2.8"}
                    onChange={(e) => updateActiveClip({ depth: e.target.value })}
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px] text-ink"
                  >
                    {DEPTH_OPTIONS.map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-ink-2">镜头后转场</label>
                  <select
                    value={activeClip.transitionAfter}
                    onChange={(e) =>
                      updateActiveClip({ transitionAfter: e.target.value as NleTransitionKind })
                    }
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px] text-ink"
                  >
                    {NLE_TRANSITIONS.map((t) => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-ink-2">双画面炫技分屏</label>
                  <select
                    value={activeClip.splitMode ?? "none"}
                    onChange={(e) => {
                      const nextMode = e.target.value as NleSplitMode;
                      const fallbackCompanion =
                        state.videoTrack.find((v) => v.sourcePath !== activeClip.sourcePath) ??
                        state.videoTrack[(shotIndex + 1) % Math.max(1, state.videoTrack.length)];
                      const fallbackThird =
                        state.videoTrack.find(
                          (v) =>
                            v.sourcePath !== activeClip.sourcePath &&
                            v.sourcePath !== fallbackCompanion?.sourcePath,
                        ) ??
                        state.videoTrack[(shotIndex + 2) % Math.max(1, state.videoTrack.length)];
                      updateActiveClip({
                        splitMode: nextMode,
                        companionClip:
                          nextMode !== "none" && !activeClip.companionClip && fallbackCompanion
                            ? {
                                sourcePath: fallbackCompanion.sourcePath,
                                sourceStart: fallbackCompanion.sourceStart,
                                sourceEnd: fallbackCompanion.sourceEnd,
                                label: fallbackCompanion.label,
                                colorPreset: fallbackCompanion.colorPreset,
                              }
                            : activeClip.companionClip,
                        thirdClip:
                          nextMode === "triptych_3" && !activeClip.thirdClip && fallbackThird
                            ? {
                                sourcePath: fallbackThird.sourcePath,
                                sourceStart: fallbackThird.sourceStart,
                                sourceEnd: fallbackThird.sourceEnd,
                                label: fallbackThird.label,
                                colorPreset: fallbackThird.colorPreset,
                              }
                            : activeClip.thirdClip,
                      });
                    }}
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px] text-ink"
                  >
                    {NLE_SPLIT_MODES.map((m) => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-ink-2">节拍冲击动效</label>
                  <select
                    value={activeClip.impactFx ?? "none"}
                    onChange={(e) =>
                      updateActiveClip({ impactFx: e.target.value as NleImpactFx })
                    }
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px] text-ink"
                  >
                    {NLE_IMPACT_FX.map((fx) => (
                      <option key={fx.value} value={fx.value}>{fx.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-ink-2">全局剪辑语法</label>
                  <select
                    value={state.timelinePolicy?.editingGrammar ?? "film_v2"}
                    onChange={(e) => {
                      const nextG = e.target.value as "film_v2" | "flash_showoff";
                      ctx.onCommitState(
                        (prev) => ({
                          ...prev,
                          timelinePolicy: {
                            ...(prev.timelinePolicy ?? {
                              creationMode: "music_mashup",
                              masterClock: "music",
                            }),
                            editingGrammar: nextG,
                          },
                        }),
                        `切换剪辑语法为 ${nextG === "film_v2" ? "电影叙事 V2" : "炫技分屏"}`,
                      );
                    }}
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px] text-ink"
                  >
                    <option value="film_v2">电影叙事 V2（80%硬切+视线顺接+静音留白）</option>
                    <option value="flash_showoff">炫技分屏（三联/斜劈/物理合并）</option>
                  </select>
                </div>
              </div>

              {/* AI 优化建议卡片 */}
              <div className="rounded-2xl bg-paper-2/85 p-2.5 ring-1 ring-black/5">
                <div className="mb-1.5 flex items-center gap-1 text-[11px] font-semibold text-ink">
                  <Sparkles className="h-3.5 w-3.5 text-[#7959F5]" />
                  AI 导演局部微调建议
                </div>
                <div className="space-y-1.5 text-[11px] text-ink-2">
                  {[
                    "当前镜头时长延展 +1.5s 留出旁白呼吸感",
                    "自动补齐平滑推进运镜与暖调胶片调色",
                    "镜头末尾追加柔和叠化转场消除跳切",
                  ].map((txt, idx) => (
                    <label key={txt} className="flex cursor-pointer items-start gap-1.5">
                      <input
                        type="checkbox"
                        checked={adviceChecks[idx]}
                        onChange={(e) =>
                          setAdviceChecks((prev) => {
                            const next: [boolean, boolean, boolean] = [...prev];
                            next[idx] = e.target.checked;
                            return next;
                          })
                        }
                        className="mt-0.5 accent-[#FF7545]"
                      />
                      <span>{txt}</span>
                    </label>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={applyInspectorChecks}
                  className="tactile-press mt-2 flex w-full items-center justify-center gap-1 rounded-xl bg-[#17191D] py-1.5 text-[11px] font-medium text-white"
                >
                  <Wand2 className="h-3 w-3" />
                  一键应用勾选调整
                </button>
              </div>

              <div className="mt-auto grid grid-cols-2 gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => ctx.onNavigate("generate")}
                  className="tactile-press rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink-2 hover:text-ink"
                >
                  去重绘此镜
                </button>
                <button
                  type="button"
                  onClick={() => ctx.onNavigate("storyboard")}
                  className="tactile-press rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink-2 hover:text-ink"
                >
                  在分镜板查看
                </button>
              </div>
            </>
          )}
        </section>
      </div>

      {/* 底部多轨时间线（精简联动版） */}
      <VideoOsTimelineStrip
        state={state}
        mode="compact"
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
        onExpandFull={() => ctx.onNavigate("timeline")}
      />

      {(state.missingShots?.length ?? 0) > 0 && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50/90 p-3 text-[11.5px] text-amber-950">
          <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
            <span>尚有 {state.missingShots!.length} 个未补齐/失败镜位（拒绝用静态图或重复片段静默顶替）</span>
            <button
              type="button"
              onClick={() => ctx.onNavigate("generate")}
              className="text-[#D95525] hover:underline"
            >
              前往镜头生成器 →
            </button>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {state.missingShots!.map((m) => (
              <div
                key={m.shotId}
                className="flex items-center gap-2 rounded-xl bg-white px-2.5 py-1.5 ring-1 ring-amber-200"
              >
                <span className="font-medium">
                  #{m.shotIndex + 1} {m.label} ({m.targetDurationSec.toFixed(1)}s)
                </span>
                <span className="text-[10.5px] text-ink-3">{m.reason}</span>
                <button
                  type="button"
                  disabled={repairingShotId === m.shotId}
                  onClick={() => void handleRepairMissingShot(m.shotId)}
                  className="tactile-press rounded-lg bg-[#17191D] px-2 py-0.5 text-[10.5px] font-medium text-white disabled:opacity-50"
                >
                  {repairingShotId === m.shotId ? "重补中…" : "单镜重补"}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {(() => {
        const delivery = computeNleDeliverySummary(state);
        return (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-[11px] font-medium ${
              delivery.stage === "approved" || delivery.stage === "pending_approval"
                ? "bg-emerald-50 text-emerald-700"
                : world.unresolvedFindings.length === 0
                  ? "bg-paper-2 text-ink-2"
                  : "bg-amber-50 text-amber-800"
            }`}
          >
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5" />
              当前阶段：{delivery.label}（{delivery.actualClipCount} 镜可用 / 缺 {delivery.missingShotCount} 镜）
            </span>
            {delivery.nextAction && <span>下一步：{delivery.nextAction}</span>}
          </div>
        );
      })()}
    </div>
  );
}
