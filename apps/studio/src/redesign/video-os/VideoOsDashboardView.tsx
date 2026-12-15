/**
 * AI Video OS 项目总览页（#dashboard）—— 暖纸浅色版：
 * 对接云章真实保存的视频工程列表（`listNleProjects`）、真实连续性得分、快捷入口与版本动态。
 */
import { useState } from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  Bolt,
  Check,
  Clapperboard,
  Clock,
  Download,
  Film,
  History,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import { computeNleDeliverySummary, computeVideoOsWorldStatus, createEmptyNleProject, formatNleTimecode } from "../nle/nle-engine";
import type { NleProjectState } from "../nle/nle-types";
import { TACTILE_SPRING } from "../utils/tactile-motion";
import type { VideoOsRoute } from "./video-os-types";

interface Props {
  activeProject: NleProjectState;
  projects: NleProjectState[];
  globalQuery: string;
  onOpenProject: (project: NleProjectState) => void;
  onCreateProject?: (project: NleProjectState) => void;
  onNavigate: (route: VideoOsRoute) => void;
}

const DEFAULT_TASKS = [
  "完善分镜场次与旁白节奏",
  "在资产库补全角色与视觉参考",
  "运行 AI 导演连续性与音画体检",
  "导出多比例 9:16 / 16:9 成片 MP4",
];

export function VideoOsDashboardView({
  activeProject,
  projects,
  globalQuery,
  onOpenProject,
  onCreateProject,
  onNavigate,
}: Props) {
  const [filter, setFilter] = useState<"全部" | "制作中" | "已审核" | "已成片">("全部");
  const [tasks, setTasks] = useState(() =>
    DEFAULT_TASKS.map((label, idx) => ({ id: idx, label, done: idx === 0 && activeProject.videoTrack.length > 0 })),
  );

  const world = computeVideoOsWorldStatus(activeProject);
  const renderedCount = projects.filter((p) => Boolean(p.lastRender?.verified && p.lastRender?.outputPath)).length;
  const totalJobs = projects.reduce((acc, p) => acc + (p.videoOsMeta?.jobs.length ?? 0), 0);

  const projectStatusLabel = (p: NleProjectState) => {
    const summary = computeNleDeliverySummary(p);
    if (summary.stage === "approved") return "已审核";
    if (summary.stage === "pending_approval" || summary.stage === "rendered_unchecked") return "已成片";
    return "制作中";
  };

  const filtered = projects.filter((p) => {
    const st = projectStatusLabel(p);
    if (filter !== "全部" && st !== filter) return false;
    if (globalQuery.trim()) {
      const q = globalQuery.toLowerCase();
      return (
        p.title.toLowerCase().includes(q) ||
        (p.videoOsMeta?.projectType ?? "").toLowerCase().includes(q)
      );
    }
    return true;
  });

  const quickItems: Array<{ route: VideoOsRoute; icon: typeof Plus; title: string; desc: string }> = [
    { route: "new", icon: Plus, title: "新建项目", desc: "五步创作意图向导" },
    { route: "director", icon: Sparkles, title: "AI 导演创作", desc: "自然语言统筹与改片" },
    { route: "script", icon: Clapperboard, title: "生成剧本", desc: "三幕结构与场次拆解" },
    { route: "storyboard", icon: LayoutGrid, title: "制作分镜", desc: "镜头景别与节拍规划" },
    { route: "assets", icon: ImageIcon, title: "创意资产", desc: "统一管理图片与视频" },
    { route: "review", icon: ShieldCheck, title: "质量审查", desc: "连续性评分与真导出" },
  ];

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_300px]">
      {/* 主列 */}
      <div className="space-y-4">
        {/* Hero 横幅 */}
        <section className="tactile-card relative overflow-hidden rounded-[22px] bg-gradient-to-br from-white via-[#FBF9F5] to-[#F1ECF9] p-5 ring-1 ring-black/6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="max-w-xl">
              <span className="inline-flex items-center gap-1 rounded-full bg-[#7959F5]/12 px-2.5 py-0.5 text-[11px] font-semibold text-[#5E3FD9]">
                AI Video OS v2.2 · 真引擎驱动
              </span>
              <h1 className="mt-2 text-[22px] font-bold tracking-tight text-ink">
                你的 AI 原生视频制作工作台
              </h1>
              <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">
                从创作意图、三幕剧本、故事板分镜、镜头生成、8 轨时间线到作品状态审查与 FFmpeg 真 MP4 成片交付，全链路数据实时持久化。
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-4 text-[11.5px]">
                {[
                  { icon: Clapperboard, title: "AI 导演", sub: "意念控剪与涟漪顺延" },
                  { icon: Bolt, title: "全流程生产", sub: "剧本 · 分镜 · 成片" },
                  { icon: Layers, title: "状态引擎", sub: "全局一致与体检评分" },
                ].map((f) => {
                  const Icon = f.icon;
                  return (
                    <div key={f.title} className="flex items-center gap-2">
                      <span className="grid h-7 w-7 place-items-center rounded-xl bg-white text-[#FF7545] shadow-xs ring-1 ring-black/6">
                        <Icon className="h-3.5 w-3.5" aria-hidden />
                      </span>
                      <div>
                        <div className="font-semibold text-ink">{f.title}</div>
                        <div className="text-[10.5px] text-ink-3">{f.sub}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {onCreateProject && (
                <button
                  type="button"
                  onClick={() => onCreateProject(createEmptyNleProject("未命名视频工程"))}
                  className="tactile-press inline-flex items-center gap-1.5 rounded-2xl bg-white px-3.5 py-2.5 text-[12px] font-semibold text-ink ring-1 ring-black/10 hover:bg-paper-2"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                  新建空白视频工程
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate("director")}
                className="tactile-press inline-flex items-center gap-2 rounded-2xl bg-[#17191D] px-4 py-2.5 text-[12.5px] font-semibold text-white shadow-sm hover:opacity-92"
              >
                <Play className="h-4 w-4 fill-current text-[#FF7545]" aria-hidden />
                进入 AI 导演台
              </button>
            </div>
          </div>
        </section>

        {/* 4 枚 SVG 数据概览卡 */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="tactile-card flex flex-col justify-between rounded-2xl bg-white p-3.5 ring-1 ring-black/6">
            <div className="flex items-center justify-between text-[11.5px] font-medium text-ink-2">
              <span className="flex items-center gap-1.5">
                <Film className="h-3.5 w-3.5 text-[#7959F5]" aria-hidden />
                活跃项目
              </span>
              <span className="text-[10.5px] text-jade">本地库</span>
            </div>
            <div className="mt-1 flex items-end justify-between">
              <strong className="text-[24px] font-bold text-ink tabular-nums-strict">
                {projects.length}
              </strong>
              <svg viewBox="0 0 70 28" className="h-7 w-16" aria-hidden="true">
                <path
                  d="M2 24 Q14 22 24 14 T44 16 T68 5"
                  fill="none"
                  stroke="#7959F5"
                  strokeWidth="2"
                />
              </svg>
            </div>
          </div>

          <div className="tactile-card flex flex-col justify-between rounded-2xl bg-white p-3.5 ring-1 ring-black/6">
            <div className="flex items-center justify-between text-[11.5px] font-medium text-ink-2">
              <span className="flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
                当前镜头
              </span>
              <span className="font-mono text-[10.5px] text-ink-3 tabular-nums-strict">
                {formatNleTimecode(world.totalDurationSec)}
              </span>
            </div>
            <div className="mt-1 flex items-end justify-between">
              <strong className="text-[24px] font-bold text-ink tabular-nums-strict">
                {activeProject.videoTrack.length}
              </strong>
              <svg viewBox="0 0 48 28" className="h-7 w-12" aria-hidden="true">
                {[10, 18, 14, 22, 26, 17].map((h, idx) => (
                  <rect
                    key={idx}
                    x={idx * 8 + 1}
                    y={28 - h}
                    width="5"
                    height={h}
                    rx="1.5"
                    fill="#FF7545"
                    opacity={0.75}
                  />
                ))}
              </svg>
            </div>
          </div>

          <div className="tactile-card flex flex-col justify-between rounded-2xl bg-white p-3.5 ring-1 ring-black/6">
            <div className="flex items-center justify-between text-[11.5px] font-medium text-ink-2">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-jade" aria-hidden />
                连续性评分
              </span>
              <span className="text-[10.5px] text-jade">实时检测</span>
            </div>
            <div className="mt-1 flex items-end justify-between">
              <strong className="text-[24px] font-bold text-ink tabular-nums-strict">
                {world.continuityScore}%
              </strong>
              <svg viewBox="0 0 32 32" className="h-8 w-8" aria-hidden="true">
                <circle cx="16" cy="16" r="12" fill="none" stroke="#EAE7E0" strokeWidth="4" />
                <circle
                  cx="16"
                  cy="16"
                  r="12"
                  fill="none"
                  stroke="#3B9A74"
                  strokeWidth="4"
                  strokeDasharray={`${Math.round((world.continuityScore / 100) * 75)} 80`}
                  strokeLinecap="round"
                  transform="rotate(-90 16 16)"
                />
              </svg>
            </div>
          </div>

          <div className="tactile-card flex flex-col justify-between rounded-2xl bg-white p-3.5 ring-1 ring-black/6">
            <div className="flex items-center justify-between text-[11.5px] font-medium text-ink-2">
              <span className="flex items-center gap-1.5">
                <Download className="h-3.5 w-3.5 text-[#4E87D9]" aria-hidden />
                已导出成片
              </span>
              <span className="text-[10.5px] text-ink-3">队列 {totalJobs}</span>
            </div>
            <div className="mt-1 flex items-end justify-between">
              <strong className="text-[24px] font-bold text-ink tabular-nums-strict">
                {renderedCount}
              </strong>
              <svg viewBox="0 0 48 28" className="h-7 w-12" aria-hidden="true">
                {[12, 16, 22, 14, 24, 20].map((h, idx) => (
                  <rect
                    key={idx}
                    x={idx * 8 + 1}
                    y={28 - h}
                    width="5"
                    height={h}
                    rx="1.5"
                    fill="#4E87D9"
                    opacity={0.78}
                  />
                ))}
              </svg>
            </div>
          </div>
        </div>

        {/* 快速开始 */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-[13px] font-semibold text-ink">快速开始</h2>
            <button
              type="button"
              onClick={() => onNavigate("generate")}
              className="inline-flex items-center gap-0.5 text-[11.5px] text-ink-2 hover:text-ink"
            >
              镜头生成 <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {quickItems.map((q) => {
              const Icon = q.icon;
              return (
                <button
                  key={q.route}
                  type="button"
                  onClick={() => onNavigate(q.route)}
                  className="tactile-press flex flex-col items-start rounded-2xl bg-white p-3 text-left ring-1 ring-black/6 transition hover:bg-paper"
                >
                  <Icon className="h-4 w-4 text-[#FF7545]" aria-hidden />
                  <b className="mt-2 text-[12px] text-ink">{q.title}</b>
                  <small className="mt-0.5 text-[10.5px] text-ink-3">{q.desc}</small>
                </button>
              );
            })}
          </div>
        </div>

        {/* 最近项目列表 */}
        <div>
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[13px] font-semibold text-ink">最近工程 ({filtered.length})</h2>
            <div className="relative flex gap-1 rounded-xl bg-white p-1 ring-1 ring-black/6">
              {(["全部", "制作中", "已审核", "已成片"] as const).map((tab) => {
                const active = filter === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFilter(tab)}
                    className={`relative z-10 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      active ? "text-white" : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="vos-dash-filter"
                        transition={TACTILE_SPRING}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 -z-10 rounded-lg bg-[#17191D]"
                      />
                    )}
                    {tab}
                  </button>
                );
              })}
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="tactile-card rounded-2xl bg-white p-8 text-center text-[12px] text-ink-3 ring-1 ring-black/6">
              暂无符合条件的剪辑工程，点右上角「新建项目」或从「图文工坊」一键导入。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((proj) => {
                const isActive = proj.projectId && proj.projectId === activeProject.projectId;
                const coverThumb =
                  proj.videoTrack[0]?.mediaType === "image"
                    ? saiosAssetUrl(proj.videoTrack[0].sourcePath)
                    : proj.videoTrack[0]?.thumbs[0]
                      ? saiosAssetUrl(proj.videoTrack[0].thumbs[0])
                      : "";
                const stLabel = projectStatusLabel(proj);
                const projStatus = computeVideoOsWorldStatus(proj);
                const delivery = computeNleDeliverySummary(proj);
                const missingCount = proj.missingShots?.length ?? 0;
                return (
                  <button
                    key={proj.projectId || proj.title}
                    type="button"
                    onClick={() => {
                      onOpenProject(proj);
                      onNavigate("director");
                    }}
                    className={`tactile-press group flex flex-col overflow-hidden rounded-2xl bg-white p-2.5 text-left ring-1 transition ${
                      isActive ? "ring-2 ring-[#FF7545]" : "ring-black/6 hover:ring-black/20"
                    }`}
                  >
                    <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-[#17191D]">
                      {coverThumb ? (
                        <img
                          src={coverThumb}
                          alt={proj.title}
                          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div className="grid h-full w-full place-items-center text-white/35">
                          <Film className="h-6 w-6" aria-hidden />
                        </div>
                      )}
                      {missingCount > 0 && (
                        <span className="absolute left-2 top-2 rounded-md bg-amber-600/90 px-1.5 py-0.5 text-[10px] font-medium text-white tabular-nums-strict">
                          缺 {missingCount} 镜
                        </span>
                      )}
                      <span className="absolute right-2 bottom-2 rounded-md bg-black/70 px-1.5 py-0.5 font-mono text-[10px] text-white tabular-nums-strict">
                        {formatNleTimecode(projStatus.totalDurationSec)}
                      </span>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <h3 className="truncate text-[12.5px] font-semibold text-ink">{proj.title}</h3>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          delivery.stage === "approved" || delivery.stage === "pending_approval"
                            ? "bg-jade/12 text-jade"
                            : "bg-amber-500/12 text-amber-800"
                        }`}
                      >
                        {delivery.label || stLabel}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10.5px] text-ink-3 tabular-nums-strict">
                      <span>
                        {proj.videoTrack.length} 镜 · {proj.ratio}
                      </span>
                      <span>{projStatus.meta.versions[0]?.name ?? "v1.0"}</span>
                    </div>
                    <div className="mt-1 truncate text-[10px] text-ink-2">
                      {proj.lastRender?.verified && proj.lastRender.outputPath
                        ? `可播成片：${proj.lastRender.outputPath.split(/[\\/]/).pop()}`
                        : `下一步：${delivery.nextAction}`}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 右侧待办与版本动态 */}
      <aside className="space-y-3">
        <section className="tactile-card rounded-2xl bg-white p-3.5 ring-1 ring-black/6">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-[12.5px] font-semibold text-ink">制作任务</h3>
            <button
              type="button"
              onClick={() => onNavigate("render")}
              className="text-[11px] text-[#FF7545] hover:underline"
            >
              渲染队列
            </button>
          </div>
          <div className="space-y-1.5">
            {tasks.map((t) => (
              <label
                key={t.id}
                className={`flex cursor-pointer items-center gap-2 rounded-xl px-2.5 py-1.5 text-[11.5px] transition ${
                  t.done ? "bg-paper-2/70 text-ink-3 line-through" : "bg-paper-2 text-ink"
                }`}
              >
                <input
                  type="checkbox"
                  checked={t.done}
                  onChange={() =>
                    setTasks((prev) =>
                      prev.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)),
                    )
                  }
                  className="accent-[#17191D]"
                />
                <span className="flex-1">{t.label}</span>
                {t.done ? (
                  <Check className="h-3 w-3 text-jade" aria-hidden />
                ) : (
                  <Clock className="h-3 w-3 text-ink-3" aria-hidden />
                )}
              </label>
            ))}
          </div>
        </section>

        <section className="tactile-card rounded-2xl bg-white p-3.5 ring-1 ring-black/6">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink">
              <History className="h-3.5 w-3.5 text-[#7959F5]" aria-hidden />
              当前工程版本
            </h3>
            <button
              type="button"
              onClick={() => onNavigate("world")}
              className="inline-flex items-center gap-0.5 text-[11px] text-ink-2 hover:text-ink"
            >
              <ArrowLeft className="h-3 w-3 rotate-180" /> 状态图
            </button>
          </div>
          <div className="space-y-1.5">
            {world.meta.versions.slice(0, 6).map((v) => (
              <div
                key={v.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-paper-2 px-2.5 py-1.5 text-[11px]"
              >
                <div className="min-w-0">
                  <span className="mr-1.5 rounded bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink">
                    {v.name}
                  </span>
                  <span className="truncate text-ink-2">{v.text}</span>
                </div>
                <span className="shrink-0 text-[10px] text-ink-3 tabular-nums-strict">{v.time}</span>
              </div>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
}
