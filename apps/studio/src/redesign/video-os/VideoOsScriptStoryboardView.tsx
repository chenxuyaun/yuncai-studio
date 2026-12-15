/**
 * AI Video OS 「创意与剧本」（#script）&「分镜与故事板」（#storyboard）共用视图：
 * - 支持剧本与故事板标签互通切换；
 * - 三幕结构大纲 + 带行号的剧本编辑区 + `chatComplete` AI 真改写 + 节拍情绪条 + 分镜网格卡片（可直接跳转生成或审片）。
 */
import { useState } from "react";
import { motion } from "motion/react";
import {
  ArrowRight,
  BookOpen,
  Clapperboard,
  Film,
  LoaderCircle,
  Plus,
  Sparkles,
  Users,
  Wand2,
} from "lucide-react";
import { chatComplete } from "../../lib/api-chat";
import { saiosAssetUrl } from "../../saios/saios-api";
import { generateNleI2vClip, importNleMediaFile, probeNleVideoService } from "../nle/nle-api";
import { generateShotImageViaJobs } from "../nle/nle-auto-producer";
import {
  computeTotalProjectDuration,
  computeV1TimelineLayout,
  computeVideoOsWorldStatus,
  ensureVideoOsMeta,
  formatNleTimecode,
  makeNleId,
  recommendedFitForAsset,
} from "../nle/nle-engine";
import { TACTILE_SPRING } from "../utils/tactile-motion";
import type { VideoOsViewContext } from "./video-os-types";

interface Props {
  ctx: VideoOsViewContext;
  viewMode: "script" | "storyboard";
}

export function VideoOsScriptStoryboardView({ ctx, viewMode }: Props) {
  const { state, sceneIndex, shotIndex } = ctx;
  const meta = ensureVideoOsMeta(state);
  const world = computeVideoOsWorldStatus(state);
  const scenes = meta.scenes;
  const activeScene = scenes[sceneIndex] ?? scenes[0] ?? null;
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const totalDur = computeTotalProjectDuration(state);

  const [rewriting, setRewriting] = useState(false);
  const [batchFilling, setBatchFilling] = useState(false);
  const [batchProgressText, setBatchProgressText] = useState("");
  const [innerTab, setInnerTab] = useState<"scenes" | "arcs">(
    "scenes",
  );

  const handleBatchFillScenesToV1 = async (asDynamicVideo = false) => {
    if (batchFilling || scenes.length === 0) return;
    setBatchFilling(true);
    let added = 0;
    try {
      if (asDynamicVideo) {
        const videoStatus = await probeNleVideoService().catch(() => null);
        if (!videoStatus?.configured) {
          ctx.onError("动态视频模型（I2V）未配置或不可用，请先在「模型中心」配置后重试");
          return;
        }
      }
      for (let i = 0; i < scenes.length; i++) {
        const sc = scenes[i];
        setBatchProgressText(
          asDynamicVideo
            ? `第 ${i + 1}/${scenes.length} 幕：首帧 + 动态生镜中...`
            : `正在补齐第 ${i + 1}/${scenes.length} 幕：${sc.title}`,
        );
        const prompt = `${meta.visualStyle || "Realistic cinematic photography, natural lighting, 35mm film grain"}, ${sc.title}, ${sc.goal}, ${sc.mood}, grounded everyday detail, no text, no watermark`;
        const res = await generateShotImageViaJobs(prompt, state.ratio);
        if (!res.ok || !res.path) {
          ctx.onError(res.error || `第 ${i + 1} 幕生成未就绪，已停止批量补齐`);
          break;
        }
        let mediaPath = res.path;
        let isVideoClip = false;
        let clipThumbs = [res.path];
        if (asDynamicVideo) {
          const i2v = await generateNleI2vClip({
            prompt: `${meta.visualStyle || "Realistic handheld film camera motion, subtle natural movement"}, ${sc.goal}`,
            firstFramePath: res.path,
            ratio: state.ratio,
            durationSec: 5,
            timeoutSec: 580,
          });
          mediaPath = i2v.videoPath;
          isVideoClip = true;
          clipThumbs = [res.path];
        }
        const asset = await importNleMediaFile(mediaPath);
        const clipDur =
          isVideoClip && asset.durationSec > 0.8
            ? Math.round(asset.durationSec * 100) / 100
            : 2.5;
        ctx.onCommitState((prev) => {
          const exists = prev.assets.some((x) => x.sourcePath === asset.sourcePath);
          const nextAssets = exists ? prev.assets : [...prev.assets, asset];
          return {
            ...prev,
            assets: nextAssets,
            videoTrack: [
              ...prev.videoTrack,
              {
                id: makeNleId("vclip"),
                assetId: asset.id,
                sourcePath: asset.sourcePath,
                mediaType: isVideoClip ? "video" : "image",
                label: sc.title,
                sceneIndex: i,
                sourceStart: 0,
                sourceEnd: clipDur,
                sourceDuration: clipDur,
                speed: 1,
                volume: 0,
                fit: recommendedFitForAsset(prev.ratio, asset.width, asset.height),
                motionPreset: isVideoClip ? "none" : i % 2 === 0 ? "zoom_in" : "zoom_out",
                colorPreset: meta.projectType?.includes("动漫") ? "vivid" : "none",
                transitionAfter: i === scenes.length - 1 ? "none" : "dissolve",
                transitionDuration: i === scenes.length - 1 ? 0 : 0.35,
                hasAudio: false,
                thumbs: clipThumbs,
              },
            ],
          };
        }, `批量补齐${isVideoClip ? "动态视频" : "分镜"}「${sc.title}」`);
        added += 1;
      }
      if (added > 0) {
        ctx.onNotify(
          `已按剧本批量生成并排入 ${added} 个${asDynamicVideo ? "动态视频" : "关键帧"}镜头`,
        );
      }
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchFilling(false);
      setBatchProgressText("");
    }
  };

  const scriptLines = (activeScene?.scriptText || "").split("\n");

  const updateActiveScene = (patch: Partial<typeof activeScene>) => {
    if (!activeScene) return;
    ctx.onCommitState((prev) => {
      const m = ensureVideoOsMeta(prev);
      return {
        ...prev,
        videoOsMeta: {
          ...m,
          scenes: m.scenes.map((s, i) => (i === sceneIndex ? { ...s, ...patch } : s)),
        },
      };
    });
  };

  const handleAddScene = () => {
    const idx = scenes.length + 1;
    ctx.onCommitState((prev) => {
      const m = ensureVideoOsMeta(prev);
      return {
        ...prev,
        videoOsMeta: {
          ...m,
          scenes: [
            ...m.scenes,
            {
              id: makeNleId("scene"),
              title: `第 ${idx} 场 · 新推进`,
              goal: "承上启下推进核心视觉事件",
              location: "核心场域",
              timeOfDay: "日间",
              mood: "推进",
              scriptText: `【第 ${idx} 场】\n描写人物行动与关键台词…`,
            },
          ],
        },
      };
    }, `新增场次 #${idx}`);
    ctx.onSelectScene(scenes.length);
  };

  const handleAiPolishScene = async () => {
    if (!activeScene || rewriting) return;
    setRewriting(true);
    try {
      const polished = await chatComplete(
        `请根据以下视频工程背景优化当前场次对白与动作描写，保留画面感与节奏感，直接输出润色后的中文剧本文本（不要额外解释）：
工程标题：${state.title}
视觉风格：${meta.visualStyle || "电影质感"}
当前场次：${activeScene.title}
目标：${activeScene.goal}
地点/时间：${activeScene.location} / ${activeScene.timeOfDay}
原文：
${activeScene.scriptText}`,
        "你是资深电影与短视频编剧，擅长用克制、画面感强的语言写分场剧本。",
        { tier: "balanced", temperature: 0.55 },
      );
      if (polished?.text?.trim()) {
        updateActiveScene({ scriptText: polished.text.trim() });
        ctx.onNotify("AI 编剧已完成当前场次润色");
      }
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRewriting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 顶部栏 + 模式切换 */}
      <section className="tactile-card rounded-[20px] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-[#FF7545]" />
              <h2 className="text-[16px] font-semibold text-ink">
                {viewMode === "script" ? "创意与剧本工作台" : "分镜与故事板"}
              </h2>
              <span className="rounded-full bg-paper-2 px-2.5 py-0.5 text-[11px] text-ink-2 tabular-nums-strict">
                {scenes.length} 场次 · {state.videoTrack.length} 镜头 · {formatNleTimecode(totalDur)}
              </span>
            </div>
            <p className="mt-1 text-[12px] text-ink-2">
              {meta.creationIntent || "三幕剧本结构实时绑定多轨分镜，改动场次情绪与节奏会自动同步世界状态。"}
            </p>
          </div>

          <div className="flex items-center gap-1 rounded-full bg-paper-2 p-1 ring-1 ring-black/6">
            {[
              { id: "script" as const, label: "剧本视图" },
              { id: "storyboard" as const, label: "故事板分镜" },
            ].map((tab) => {
              const active = viewMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => ctx.onNavigate(tab.id)}
                  className={`relative rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                    active ? "text-ink" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="scriptStoryboardTabPill"
                      transition={TACTILE_SPRING}
                      className="absolute inset-0 rounded-full bg-white shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 4 指标 */}
        <div className="mt-3 grid grid-cols-2 gap-2.5 md:grid-cols-4">
          <div className="rounded-2xl bg-paper-2/75 px-3 py-2 ring-1 ring-black/5">
            <div className="text-[11px] text-ink-3">剧本完成度</div>
            <div className="text-[16px] font-semibold text-ink tabular-nums-strict">{world.storyScore}%</div>
          </div>
          <div className="rounded-2xl bg-paper-2/75 px-3 py-2 ring-1 ring-black/5">
            <div className="text-[11px] text-ink-3">视觉风格</div>
            <div className="truncate text-[15px] font-semibold text-ink">{meta.visualStyle || "现代纪实"}</div>
          </div>
          <div className="rounded-2xl bg-paper-2/75 px-3 py-2 ring-1 ring-black/5">
            <div className="text-[11px] text-ink-3">核心情绪基调</div>
            <div className="truncate text-[15px] font-semibold text-ink">{meta.mood || "专注"}</div>
          </div>
          <div className="rounded-2xl bg-paper-2/75 px-3 py-2 ring-1 ring-black/5">
            <div className="text-[11px] text-ink-3">已生成镜头</div>
            <div className="text-[16px] font-semibold text-ink tabular-nums-strict">
              {state.videoTrack.length} 镜
            </div>
          </div>
        </div>
      </section>

      {viewMode === "script" ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* 左栏：场次大纲 + 角色弧线 */}
          <section className="tactile-card flex flex-col gap-2.5 rounded-[20px] bg-white p-3.5 lg:col-span-3">
            <div className="flex items-center justify-between">
              <div className="flex gap-1.5 text-[12px] font-semibold">
                <button
                  type="button"
                  onClick={() => setInnerTab("scenes")}
                  className={`rounded-lg px-2 py-1 ${innerTab === "scenes" ? "bg-paper-2 text-ink" : "text-ink-3"}`}
                >
                  场次大纲
                </button>
                <button
                  type="button"
                  onClick={() => setInnerTab("arcs")}
                  className={`rounded-lg px-2 py-1 ${innerTab === "arcs" ? "bg-paper-2 text-ink" : "text-ink-3"}`}
                >
                  角色/情绪弧
                </button>
              </div>
              <button
                type="button"
                onClick={handleAddScene}
                className="tactile-press flex items-center gap-1 rounded-lg bg-[#FF7545]/12 px-2 py-1 text-[11px] font-medium text-[#FF7545]"
              >
                <Plus className="h-3 w-3" />
                加场
              </button>
            </div>

            {innerTab === "scenes" ? (
              <div className="space-y-1.5">
                {scenes.map((sc, i) => {
                  const selected = i === sceneIndex;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => ctx.onSelectScene(i)}
                      className={`tactile-press w-full rounded-2xl p-2.5 text-left ring-1 transition-colors ${
                        selected
                          ? "bg-[#FF7545]/10 ring-[#FF7545]/35"
                          : "bg-paper-2/65 ring-black/5 hover:bg-paper-2"
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-[#FF7545] tabular-nums-strict">
                          SCENE {String(i + 1).padStart(2, "0")}
                        </span>
                        <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-ink-2">
                          {sc.mood}
                        </span>
                      </div>
                      <div className="mt-1 truncate text-[12px] font-semibold text-ink">{sc.title}</div>
                      <div className="mt-0.5 truncate text-[11px] text-ink-3">{sc.goal}</div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2 rounded-2xl bg-paper-2/65 p-3 text-[12px]">
                <div className="flex items-center gap-1.5 font-semibold text-ink">
                  <Users className="h-3.5 w-3.5 text-[#7959F5]" />
                  叙事推进曲线
                </div>
                {scenes.map((sc, i) => (
                  <div key={sc.id} className="rounded-xl bg-white p-2 ring-1 ring-black/5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-ink">
                      <span>{sc.title}</span>
                      <span className="text-[#7959F5]">{sc.mood}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-ink-2">{sc.goal}</p>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-paper-2">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-[#FF7545] to-[#7959F5]"
                        style={{ width: `${Math.min(100, 38 + ((i + 1) / Math.max(1, scenes.length)) * 62)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 中栏：场次设定 + 带行号剧本编辑器 + 节拍结构条 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-6">
            {activeScene && (
              <>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[11px] text-ink-2">场次标题</label>
                    <input
                      type="text"
                      value={activeScene.title}
                      onChange={(e) => updateActiveScene({ title: e.target.value })}
                      className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 text-[12px] text-ink"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-ink-2">空间与时间</label>
                    <input
                      type="text"
                      value={`${activeScene.location} · ${activeScene.timeOfDay}`}
                      onChange={(e) => {
                        const [loc, tod] = e.target.value.split("·").map((x) => x.trim());
                        updateActiveScene({ location: loc || e.target.value, timeOfDay: tod || activeScene.timeOfDay });
                      }}
                      className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 text-[12px] text-ink"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-ink-2">情绪基调</label>
                    <input
                      type="text"
                      value={activeScene.mood}
                      onChange={(e) => updateActiveScene({ mood: e.target.value })}
                      className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 text-[12px] text-ink"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-ink">剧本正文（支持实时 AI 编剧润色）</span>
                  <button
                    type="button"
                    disabled={rewriting}
                    onClick={() => void handleAiPolishScene()}
                    className="tactile-press flex items-center gap-1 rounded-xl bg-[#7959F5] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                  >
                    {rewriting ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Wand2 className="h-3.5 w-3.5" />
                    )}
                    AI 编剧润色此场
                  </button>
                </div>

                {/* 带行号的暖纸稿纸编辑器 */}
                <div className="flex min-h-[260px] overflow-hidden rounded-2xl bg-[#FBF9F5] ring-1 ring-black/8">
                  <div className="select-none border-r border-black/6 bg-paper-2/60 px-2.5 py-3 text-right font-mono text-[11px] leading-6 text-ink-3 tabular-nums-strict">
                    {Array.from({ length: Math.max(12, scriptLines.length) }, (_, idx) => (
                      <div key={idx}>{idx + 1}</div>
                    ))}
                  </div>
                  <textarea
                    value={activeScene.scriptText}
                    onChange={(e) => updateActiveScene({ scriptText: e.target.value })}
                    rows={12}
                    placeholder="在此编写场次动作、环境音与口播/旁白对白…"
                    className="w-full resize-none bg-transparent p-3 text-[13px] leading-6 text-ink outline-none"
                  />
                </div>

                {/* 节拍结构条 */}
                <div className="rounded-2xl bg-paper-2/75 p-3">
                  <div className="mb-1.5 flex items-center justify-between text-[11px] text-ink-2">
                    <span className="font-semibold text-ink">全片节拍结构（点击场次快速定位）</span>
                    <span className="tabular-nums-strict">{scenes.length} 幕联动</span>
                  </div>
                  <div className="flex h-3 w-full gap-1 overflow-hidden rounded-full bg-white p-0.5 ring-1 ring-black/6">
                    {scenes.map((sc, i) => (
                      <button
                        key={sc.id}
                        type="button"
                        onClick={() => ctx.onSelectScene(i)}
                        title={`${sc.title} (${sc.mood})`}
                        className={`flex-1 rounded-full transition-all ${
                          i === sceneIndex
                            ? "bg-[#FF7545]"
                            : i % 2 === 0
                              ? "bg-[#7959F5]/45 hover:bg-[#7959F5]"
                              : "bg-black/15 hover:bg-black/30"
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </>
            )}
          </section>

          {/* 右栏：关联镜头与跳转 */}
          <section className="tactile-card flex flex-col gap-2.5 rounded-[20px] bg-white p-3.5 lg:col-span-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[13px] font-semibold text-ink">关联镜头序列</h3>
              <button
                type="button"
                onClick={() => ctx.onNavigate("storyboard")}
                className="text-[11px] font-medium text-[#FF7545] hover:underline"
              >
                打开故事板 →
              </button>
            </div>
            <div className="space-y-1.5">
              {slots.length === 0 ? (
                <div className="rounded-2xl bg-paper-2 p-3 text-[12px] text-ink-3">
                  尚无画面镜头，前往「镜头生成」即可按剧本生成分镜。
                </div>
              ) : (
                slots.map((s, idx) => (
                  <button
                    key={s.clip.id}
                    type="button"
                    onClick={() => {
                      ctx.onSelectShot(idx);
                      ctx.onSeekTo(s.timelineStart);
                      ctx.onNavigate("director");
                    }}
                    className={`tactile-press flex w-full items-center gap-2 rounded-xl p-2 text-left ring-1 ${
                      idx === shotIndex
                        ? "bg-[#FF7545]/10 ring-[#FF7545]/35"
                        : "bg-paper-2/70 ring-black/5 hover:bg-paper-2"
                    }`}
                  >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white text-[11px] font-semibold text-ink tabular-nums-strict">
                      #{idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] font-medium text-ink">{s.clip.label}</div>
                      <div className="text-[10px] text-ink-3 tabular-nums-strict">
                        {formatNleTimecode(s.timelineStart)} · {s.effectiveDuration.toFixed(1)}s
                      </div>
                    </div>
                    <ArrowRight className="h-3.5 w-3.5 text-ink-3" />
                  </button>
                ))
              )}
            </div>
            <button
              type="button"
              onClick={() => ctx.onNavigate("generate")}
              className="tactile-press mt-auto flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#FF7545] py-2 text-[12px] font-semibold text-white"
            >
              <Sparkles className="h-3.5 w-3.5" />
              按此剧本生成新镜头
            </button>
          </section>
        </div>
      ) : (
        /* 分镜与故事板模式 */
        <section className="tactile-card rounded-[20px] bg-white p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Clapperboard className="h-4 w-4 text-[#FF7545]" />
              <span className="text-[13px] font-semibold text-ink">
                全片视觉故事板（共 {slots.length} 镜）
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={batchFilling}
                onClick={() => void handleBatchFillScenesToV1(true)}
                className="tactile-press flex items-center gap-1 rounded-xl bg-[#17191D] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
              >
                {batchFilling ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Film className="h-3.5 w-3.5 text-[#FF7545]" />
                )}
                {batchFilling ? batchProgressText || "生成中..." : "按分场批量生成动态视频 (I2V)"}
              </button>
              <button
                type="button"
                disabled={batchFilling}
                onClick={() => void handleBatchFillScenesToV1(false)}
                className="tactile-press flex items-center gap-1 rounded-xl bg-[#7959F5] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
              >
                {batchFilling ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5" />
                )}
                {batchFilling ? batchProgressText || "批量生成中..." : "按分场剧本批量补齐画面"}
              </button>
              <button
                type="button"
                onClick={() => ctx.onNavigate("generate")}
                className="tactile-press flex items-center gap-1 rounded-xl bg-[#FF7545] px-3 py-1.5 text-[12px] font-semibold text-white"
              >
                <Plus className="h-3.5 w-3.5" />
                生成新分镜
              </button>
              <button
                type="button"
                onClick={() => ctx.onNavigate("director")}
                className="tactile-press rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:text-ink"
              >
                回到导演工作台
              </button>
            </div>
          </div>

          {slots.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-black/12 p-8 text-center text-[13px] text-ink-3">
              当前工程尚无已入轨的分镜画面，请点击右上角「生成新分镜」或前往「资产库」导入本地视频/图像。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {slots.map((s, idx) => {
                const thumb = s.clip.thumbs[0] || s.clip.sourcePath;
                const active = idx === shotIndex;
                return (
                  <div
                    key={s.clip.id}
                    className={`tactile-card flex flex-col overflow-hidden rounded-2xl bg-paper-2/65 ring-1 ${
                      active ? "ring-[#FF7545]" : "ring-black/6"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        ctx.onSelectShot(idx);
                        ctx.onSeekTo(s.timelineStart);
                      }}
                      className="relative aspect-video w-full overflow-hidden bg-[#17191D]"
                    >
                      {thumb && (s.clip.mediaType === "image" || s.clip.thumbs[0]) ? (
                        <img
                          src={saiosAssetUrl(thumb)}
                          alt={s.clip.label}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-white/50">
                          <Film className="h-7 w-7" />
                        </div>
                      )}
                      <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-white tabular-nums-strict">
                        #{idx + 1} · {s.effectiveDuration.toFixed(1)}s
                      </span>
                      <span className="absolute bottom-2 right-2 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-medium text-ink">
                        {s.clip.framing || "中景"} · {s.clip.lens || "35mm"}
                      </span>
                    </button>
                    <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                      <div>
                        <div className="truncate text-[12px] font-semibold text-ink">{s.clip.label}</div>
                        <div className="mt-0.5 text-[11px] text-ink-3 tabular-nums-strict">
                          {formatNleTimecode(s.timelineStart)} → {formatNleTimecode(s.timelineEnd)}
                        </div>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            ctx.onSelectShot(idx);
                            ctx.onSeekTo(s.timelineStart);
                            ctx.onNavigate("director");
                          }}
                          className="tactile-press flex-1 rounded-lg bg-white py-1 text-[11px] font-medium text-ink ring-1 ring-black/6"
                        >
                          导演调度
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            ctx.onSelectShot(idx);
                            ctx.onNavigate("generate");
                          }}
                          className="tactile-press flex-1 rounded-lg bg-[#FF7545]/12 py-1 text-[11px] font-medium text-[#FF7545]"
                        >
                          重绘镜头
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
