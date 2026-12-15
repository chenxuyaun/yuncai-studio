/**
 * AI Video OS 五步新建项目向导（#new）—— 暖纸浅色版：
 * 步骤 1~5 完成后真实调用 `planFullAutoVideoScript` 初始化剧本场次与分镜规划，落盘云章本地工程。
 */
import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Clapperboard,
  LoaderCircle,
  Sparkles,
} from "lucide-react";
import {
  planFullAutoVideoScript,
  produceFullAutoNleProject,
  type AutoProduceProgress,
} from "../nle/nle-auto-producer";
import { probeNleVideoService, type NleVideoServiceStatus } from "../nle/nle-api";
import { isTauriEnv } from "../../saios/saios-api";
import { createEmptyNleProject, makeNleId } from "../nle/nle-engine";
import type { NleCreationMode, NleCreativeBrief, NleProjectState, NleRatio } from "../nle/nle-types";
import { DEFAULT_VIDEO_OS_DRAFT, type VideoOsCreationDraft } from "./video-os-types";

interface Props {
  onCancel: () => void;
  onCreateProject: (project: NleProjectState) => Promise<void>;
  onError: (err: string) => void;
}

const STEP_LABELS = ["创作意图", "生成规划", "资源与风格", "工程参数", "确认创建"] as const;

export function VideoOsNewProjectWizard({ onCancel, onCreateProject, onError }: Props) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<VideoOsCreationDraft>(DEFAULT_VIDEO_OS_DRAFT);
  const [creating, setCreating] = useState(false);
  const [autoProduceFull, setAutoProduceFull] = useState(false);
  const [creationMode, setCreationMode] = useState<NleCreationMode>("narration_explainer");
  const [visualPreference, setVisualPreference] = useState<"ai_videos" | "ai_images">("ai_images");
  const [videoServiceInfo, setVideoServiceInfo] = useState<NleVideoServiceStatus | null>(null);
  const [autoProgress, setAutoProgress] = useState<AutoProduceProgress | null>(null);

  useEffect(() => {
    if (step !== 4 || !isTauriEnv()) return;
    let alive = true;
    void probeNleVideoService()
      .then((res) => {
        if (!alive) return;
        setVideoServiceInfo(res);
        if (res.configured && visualPreference === "ai_images" && creationMode === "ai_narrative") {
          setVisualPreference("ai_videos");
        }
      })
      .catch(() => {
        if (alive) setVideoServiceInfo(null);
      });
    return () => {
      alive = false;
    };
  }, [step, creationMode, visualPreference]);

  const buildBrief = (cleanIntent: string): NleCreativeBrief => ({
    genre: draft.projectType,
    visualStyle: draft.visualStyle,
    mood: draft.mood,
    ratio: draft.ratio,
    targetDurationSec: (() => {
      const [mm, ss] = draft.duration.split(":").map(Number);
      return Number.isFinite(mm) && Number.isFinite(ss) ? mm * 60 + ss : 30;
    })(),
    musicBrief: creationMode === "music_mashup" ? `贴合「${draft.mood}」情绪，预留明显节拍变化` : undefined,
    forbiddenElements: ["严禁静态图片缩放运镜冒充动态视频", "严禁口播被裁切截断"],
    lockedRequirements: [cleanIntent],
  });

  const handleConfirm = async () => {
    const cleanName = draft.name.trim() || "未命名 AI 视频工程";
    const cleanIntent = draft.intent.trim() || cleanName;
    const brief = buildBrief(cleanIntent);
    setCreating(true);
    setAutoProgress(null);
    try {
      if (autoProduceFull) {
        const videoSvc = videoServiceInfo ?? (isTauriEnv() ? await probeNleVideoService().catch(() => null) : null);
        const requestedVisualMode =
          visualPreference === "ai_videos" && !videoSvc?.configured ? "ai_images" : visualPreference;
        if (visualPreference === "ai_videos" && !videoSvc?.configured) {
          throw new Error(
            "当前未配置可用的 AI 动态视频生成模型。请先在设置中配置视频模型，或改选「关键帧配图 + 2D 运镜」模式再创建。",
          );
        }
        const autoRes = await produceFullAutoNleProject(
          {
            topicOrScript: `${cleanName}：${cleanIntent}`,
            ratio: draft.ratio,
            subtitlePreset: draft.projectType.includes("动漫") ? "cinema" : "douyin",
            visualMode: requestedVisualMode,
            creationMode,
            masterClock: creationMode === "music_mashup" ? "music" : "voiceover",
            brief,
            fallbackPolicy: "strict_missing",
          },
          (p) => setAutoProgress(p),
        );
        const fullProj = autoRes.project;
        const missingCount = fullProj.missingShots?.length ?? 0;
        fullProj.videoOsMeta = {
          projectType: draft.projectType,
          visualStyle: draft.visualStyle,
          mood: draft.mood,
          creationIntent: cleanIntent,
          brief,
          scenes: autoRes.plan.shots.map((s, idx) => ({
            id: makeNleId("scene"),
            title: s.label || `场次 ${idx + 1}`,
            goal: s.imagePrompt.slice(0, 60),
            location: "AI 自动策划场景",
            timeOfDay: idx === 0 ? "开篇" : idx === autoRes.plan.shots.length - 1 ? "尾声" : "推进",
            mood: draft.mood,
            scriptText: s.narrationText,
          })),
          versions: [
            {
              id: makeNleId("ver"),
              name: "v1.0",
              text:
                missingCount > 0
                  ? `初版生成完成（${fullProj.videoTrack.length} 镜可用 · ${missingCount} 镜待补 · ${fullProj.voiceoverTrack.length} 口播）`
                  : `初版轨道生成完成（${fullProj.videoTrack.length} 镜 · ${fullProj.voiceoverTrack.length} 口播 · 待 FFmpeg 渲染核验）`,
              time: "刚刚",
            },
          ],
          comments: [],
          jobs: [],
          generated: [],
          approved: false,
          resolvedFindingIds: [],
          lockedTracks: {},
          hiddenTracks: {},
        };
        await onCreateProject(fullProj);
        return;
      }

      let scenes = [
        {
          id: makeNleId("scene"),
          title: "序章 · 开场建立",
          goal: `围绕「${cleanIntent.slice(0, 28)}」建立主题钩子`,
          location: "开场空间",
          timeOfDay: "开篇",
          mood: draft.mood,
          scriptText: `【开场】\n${cleanIntent}`,
        },
      ];

      if (draft.plan[0]) {
        const plan = await planFullAutoVideoScript(`${cleanName}：${cleanIntent}`, {
          ratio: draft.ratio,
          targetShots: 4,
          brief,
        });
        scenes = plan.shots.map((s, idx) => ({
          id: makeNleId("scene"),
          title: s.label || `场次 ${idx + 1}`,
          goal: s.imagePrompt.slice(0, 60),
          location: "预设场景",
          timeOfDay: idx === 0 ? "开篇" : idx === plan.shots.length - 1 ? "尾声" : "推进",
          mood: draft.mood,
          scriptText: s.narrationText,
        }));
      }

      const project = createEmptyNleProject(cleanName);
      project.ratio = draft.ratio;
      project.timelinePolicy = {
        creationMode,
        masterClock: creationMode === "music_mashup" ? "music" : "voiceover",
        allowFastCutFlash: creationMode === "music_mashup",
        allowAutoSlowdown: false,
        allowRepeatFiller: false,
      };
      project.videoOsMeta = {
        projectType: draft.projectType,
        visualStyle: draft.visualStyle,
        mood: draft.mood,
        creationIntent: cleanIntent,
        brief,
        scenes,
        versions: [
          {
            id: makeNleId("ver"),
            name: "v1.0",
            text: draft.plan[0] ? "AI 策划初始化多场次剧本" : "初始化空白视频工程",
            time: "刚刚",
          },
        ],
        comments: [],
        jobs: [],
        generated: [],
        approved: false,
        resolvedFindingIds: [],
        lockedTracks: {},
        hiddenTracks: {},
      };
      await onCreateProject(project);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onCancel}
          className="tactile-press inline-flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-[12px] font-medium text-ink-2 ring-1 ring-black/6 hover:text-ink"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          返回总览
        </button>
        <div className="flex items-center gap-1.5">
          {STEP_LABELS.map((label, idx) => (
            <button
              key={label}
              type="button"
              onClick={() => idx <= step && setStep(idx)}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                idx === step
                  ? "bg-[#17191D] text-white"
                  : idx < step
                    ? "bg-jade/15 text-jade"
                    : "bg-white text-ink-3 ring-1 ring-black/6"
              }`}
            >
              <span className="font-mono tabular-nums-strict">{idx + 1}</span>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_320px]">
        <section className="tactile-card space-y-4 rounded-[22px] bg-white p-5 ring-1 ring-black/6">
          <div className="flex items-center gap-2.5 border-b border-black/6 pb-3">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-[#FFF4EE] text-[#FF7545]">
              <Clapperboard className="h-4.5 w-4.5" aria-hidden />
            </span>
            <div>
              <h2 className="text-[15px] font-bold text-ink">
                第 {step + 1} 步 · {STEP_LABELS[step]}
              </h2>
              <p className="text-[11.5px] text-ink-3">
                告诉 AI 导演你的创作意图，系统将直接生成可剪辑、可导出真 MP4 的云章工程。
              </p>
            </div>
          </div>

          {step === 0 && (
            <div className="space-y-3.5 text-[12px]">
              <label className="block space-y-1">
                <span className="font-medium text-ink">项目名称 *</span>
                <input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="例如：黑夜微光 · 城市人物短片"
                  className="tactile-input w-full rounded-xl bg-paper-2 px-3 py-2 text-ink"
                />
              </label>

              <div className="space-y-1">
                <span className="font-medium text-ink">项目类型</span>
                <div className="flex flex-wrap gap-1.5">
                  {["剧情短片", "动漫快闪 / AMV", "广告片", "品牌宣传片", "产品视频", "纪录片"].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setDraft({ ...draft, projectType: t })}
                      className={`tactile-press rounded-xl px-3 py-1.5 text-[11.5px] font-medium ${
                        draft.projectType === t
                          ? "bg-[#17191D] text-white"
                          : "bg-paper-2 text-ink-2 hover:text-ink"
                      }`}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-ink">创作概念 / 核心创意 *</span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((d) => ({
                        ...d,
                        intent:
                          (d.intent ? `${d.intent}\n` : "") +
                          "视觉情绪对比强烈，先抑后扬，结尾留白。",
                      }))
                    }
                    className="inline-flex items-center gap-1 text-[11px] text-[#FF7545] hover:underline"
                  >
                    <Sparkles className="h-3 w-3" /> 补充导演约束
                  </button>
                </div>
                <textarea
                  rows={4}
                  value={draft.intent}
                  onChange={(e) => setDraft({ ...draft, intent: e.target.value })}
                  placeholder="描述你的故事主线、镜头节奏、视觉风格与核心情绪…"
                  className="tactile-input w-full resize-none rounded-xl bg-paper-2 p-3 text-ink"
                />
              </label>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-2.5 text-[12px]">
              {["自动规划分场剧本（真实调用 LLM）", "初始化故事板节奏结构", "自动接入项目资产目录", "准备多轨时间线草稿"].map(
                (label, idx) => (
                  <label
                    key={label}
                    className="flex cursor-pointer items-center justify-between rounded-xl bg-paper-2 px-3.5 py-2.5"
                  >
                    <span className="font-medium text-ink">{label}</span>
                    <input
                      type="checkbox"
                      checked={draft.plan[idx]}
                      onChange={() =>
                        setDraft((d) => {
                          const next = [...d.plan] as [boolean, boolean, boolean, boolean];
                          next[idx] = !next[idx];
                          return { ...d, plan: next };
                        })
                      }
                      className="accent-[#17191D]"
                    />
                  </label>
                ),
              )}
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3 text-[12px]">
              <div className="space-y-1">
                <span className="font-medium text-ink">视觉风格</span>
                <div className="grid grid-cols-3 gap-2">
                  {["电影质感", "科幻未来", "暖调纪实", "唯美国风", "赛博光影", "极简商业"].map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setDraft({ ...draft, visualStyle: s })}
                      className={`tactile-press rounded-xl py-2 text-[11.5px] font-medium ${
                        draft.visualStyle === s
                          ? "bg-[#17191D] text-white"
                          : "bg-paper-2 text-ink-2 hover:text-ink"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <span className="font-medium text-ink">创作氛围</span>
                <div className="flex flex-wrap gap-1.5">
                  {["史诗", "温暖", "悬疑", "励志", "冷峻"].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setDraft({ ...draft, mood: m })}
                      className={`tactile-press rounded-xl px-3 py-1.5 text-[11.5px] ${
                        draft.mood === m
                          ? "bg-[#FF7545] font-medium text-white"
                          : "bg-paper-2 text-ink-2 hover:text-ink"
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-3 text-[12px]">
              <div className="space-y-1">
                <span className="font-medium text-ink">默认成片画幅</span>
                <div className="grid grid-cols-3 gap-2">
                  {(["16:9", "9:16", "1:1"] as NleRatio[]).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setDraft({ ...draft, ratio: r })}
                      className={`tactile-press rounded-xl py-2 font-mono text-[12px] font-semibold ${
                        draft.ratio === r
                          ? "bg-[#17191D] text-white"
                          : "bg-paper-2 text-ink-2"
                      }`}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <span className="font-medium text-ink">目标时长参考</span>
                <div className="flex flex-wrap gap-1.5">
                  {["00:30", "01:00", "03:00", "05:00"].map((dur) => (
                    <button
                      key={dur}
                      type="button"
                      onClick={() => setDraft({ ...draft, duration: dur })}
                      className={`tactile-press rounded-xl px-3 py-1.5 font-mono text-[11.5px] ${
                        draft.duration === dur
                          ? "bg-[#17191D] text-white"
                          : "bg-paper-2 text-ink-2"
                      }`}
                    >
                      {dur}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-3">
              <div className="space-y-2 rounded-2xl bg-paper-2 p-3.5 text-[12px]">
                {[
                  ["项目名称", draft.name.trim() || "未命名 AI 视频工程"],
                  ["项目类型", draft.projectType],
                  ["视觉风格", `${draft.visualStyle} · ${draft.mood}`],
                  ["画幅比例", draft.ratio],
                  ["AI 自动拆场", draft.plan[0] ? "开启（创建时生成初始剧本）" : "关闭"],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between border-b border-black/5 pb-1.5 last:border-0 last:pb-0">
                    <span className="text-ink-3">{k}</span>
                    <span className="font-medium text-ink">{v}</span>
                  </div>
                ))}
              </div>

              <div className="space-y-2 rounded-2xl bg-paper-2 p-3 text-[12px]">
                <div className="font-medium text-ink">创作主时钟与模式</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: "narration_explainer", label: "口播/旁白定轴" },
                      { id: "ai_narrative", label: "原创故事动态" },
                      { id: "music_mashup", label: "音乐节拍混剪" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setCreationMode(m.id)}
                      className={`tactile-press rounded-xl px-2 py-1.5 text-[11px] font-medium ${
                        creationMode === m.id ? "bg-[#17191D] text-white" : "bg-white text-ink-2 ring-1 ring-black/6"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex cursor-pointer items-start gap-2.5 rounded-2xl bg-[#FFF6F2] p-3 ring-1 ring-[#FF7545]/25 text-[12px]">
                <input
                  type="checkbox"
                  checked={autoProduceFull}
                  onChange={(e) => setAutoProduceFull(e.target.checked)}
                  className="mt-0.5 accent-[#FF7545]"
                />
                <div className="flex-1">
                  <div className="font-semibold text-ink">
                    ✨ 创建并启动首版多轨自动编排（Edge-TTS 配音 + 视觉生成 + 对齐字幕）
                  </div>
                  <div className="mt-0.5 text-[11px] text-ink-2">
                    勾选后将按「{creationMode === "music_mashup" ? "音乐主轴" : "口播定轴"}」生成可编辑多轨工程；如动态视频模型未配置，不会悄悄拿静态图片缩放冒充动态视频。
                  </div>
                  {autoProduceFull && (
                    <div className="mt-2 space-y-1.5 rounded-xl bg-white/80 p-2 text-[11px] ring-1 ring-black/6">
                      <div className="flex items-center justify-between text-ink-2">
                        <span>动态视频服务：</span>
                        <span className={videoServiceInfo?.configured ? "font-semibold text-jade" : "font-semibold text-amber-700"}>
                          {videoServiceInfo
                            ? videoServiceInfo.configured
                              ? `已就绪 (${videoServiceInfo.providerLabel || videoServiceInfo.model})`
                              : `未配置 (${videoServiceInfo.reason || "需先在设置配置图生视频接口"})`
                            : "探测中 / 非桌面环境"}
                        </span>
                      </div>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => setVisualPreference("ai_images")}
                          className={`tactile-press flex-1 rounded-lg px-2 py-1 font-medium ${
                            visualPreference === "ai_images" ? "bg-[#17191D] text-white" : "bg-paper-2 text-ink-2"
                          }`}
                        >
                          关键帧配图 + 2D 运镜
                        </button>
                        <button
                          type="button"
                          onClick={() => setVisualPreference("ai_videos")}
                          className={`tactile-press flex-1 rounded-lg px-2 py-1 font-medium ${
                            visualPreference === "ai_videos" ? "bg-[#17191D] text-white" : "bg-paper-2 text-ink-2"
                          }`}
                        >
                          AI 真实动态视频（I2V）
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </label>

              {autoProgress && (
                <div className="rounded-xl bg-white p-2.5 text-[11.5px] text-ink ring-1 ring-black/8">
                  <div className="flex justify-between font-medium">
                    <span>{autoProgress.message}</span>
                    <span className="tabular-nums-strict">
                      {autoProgress.current}/{autoProgress.total}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={() => (step > 0 ? setStep(step - 1) : onCancel())}
              className="tactile-press rounded-xl bg-paper-2 px-4 py-2 text-[12px] font-medium text-ink-2 hover:text-ink"
            >
              {step > 0 ? "上一步" : "取消"}
            </button>
            {step < 4 ? (
              <button
                type="button"
                onClick={() => {
                  if (step === 0 && !draft.name.trim()) {
                    onError("请先填写项目名称");
                    return;
                  }
                  setStep(step + 1);
                }}
                className="tactile-press inline-flex items-center gap-1 rounded-xl bg-[#17191D] px-4 py-2 text-[12px] font-semibold text-white"
              >
                下一步 <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                disabled={creating}
                onClick={() => void handleConfirm()}
                className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-[#FF7545] px-5 py-2 text-[12px] font-semibold text-white shadow-sm disabled:opacity-50"
              >
                {creating ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Check className="h-3.5 w-3.5" aria-hidden />
                )}
                {creating ? "正在创建并策划..." : "确认创建工程"}
              </button>
            )}
          </div>
        </section>

        <aside className="tactile-card space-y-3 rounded-[22px] bg-white p-4 ring-1 ring-black/6">
          <h3 className="text-[12.5px] font-semibold text-ink">工程预览摘要</h3>
          <div className="rounded-xl bg-paper-2 p-3 text-[11.5px]">
            <div className="font-semibold text-ink">{draft.name.trim() || "未命名作品"}</div>
            <div className="mt-1 text-ink-3">
              {draft.projectType} · {draft.ratio} · {draft.visualStyle}
            </div>
            {draft.intent && (
              <p className="mt-2 line-clamp-4 text-[11px] leading-relaxed text-ink-2">{draft.intent}</p>
            )}
          </div>
          <div className="text-[11px] leading-relaxed text-ink-3">
            创建后将自动保存到云章本地工程数据库，可在「AI 导演工作台」「创意剧本」「镜头生成」「时间线」「质量审查」间实时联动。
          </div>
        </aside>
      </div>
    </div>
  );
}
