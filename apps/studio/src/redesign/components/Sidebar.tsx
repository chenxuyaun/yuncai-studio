import { useState } from "react";
import { motion } from "motion/react";
import { Icon } from "./Icon";
import { Film, Play, Settings } from "lucide-react";
import type { Project, ViewKey } from "../types";
import { TACTILE_SPRING } from "../utils/tactile-motion";
import yuncaiLogo from "../../assets/yuncai-logo.jpg";

function ThreadCoverThumbnail({ project, running }: { project: Project; running: boolean }) {
  const [imageFailed, setImageFailed] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const isVideo = project.coverKind === "video";
  const showShimmer = running || Boolean(project.coverRunning);

  return (
    <span className="relative h-[42px] w-[58px] shrink-0 overflow-hidden rounded-md border border-line bg-paper-3/60">
      {isVideo ? (
        project.cover && !imageFailed ? (
          <img
            src={project.cover}
            alt=""
            className="h-full w-full object-cover"
            style={{ filter: project.coverFilter }}
            onError={() => setImageFailed(true)}
          />
        ) : project.coverVideoSrc && !videoFailed ? (
          <video
            src={project.coverVideoSrc}
            muted
            playsInline
            preload="metadata"
            aria-hidden="true"
            className="pointer-events-none h-full w-full object-cover"
            onError={() => setVideoFailed(true)}
          />
        ) : (
          <span aria-label="视频预览" className="grid h-full w-full place-items-center bg-paper-3/80 text-ink-2">
            <Film className="h-4 w-4" aria-hidden="true" />
          </span>
        )
      ) : project.cover && !imageFailed ? (
        <img
          src={project.cover}
          alt=""
          className="h-full w-full object-cover"
          style={{ filter: project.coverFilter }}
          onError={() => setImageFailed(true)}
        />
      ) : (
        <span aria-label="暂无图片预览" className="grid h-full w-full place-items-center bg-paper-3/60 text-ink-3">
          <Icon name="chat" className="h-4 w-4" />
        </span>
      )}
      {isVideo && (
        <span
          aria-label="视频会话"
          className="pointer-events-none absolute right-1 bottom-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-ink/75 text-paper shadow-sm"
        >
          <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
        </span>
      )}
      {showShimmer && <span className="absolute inset-0 shimmer" />}
    </span>
  );
}

interface Props {
  view: ViewKey;
  setView: (v: ViewKey) => void;
  projects: Project[];
  currentId: string;
  onOpen: (id: string) => void;
  onNew: () => void;
  onOpenSettings?: () => void;
  busy: boolean;
  worksCount?: number | null;
  availableViews?: ViewKey[];
  runtimeLabel?: string;
  runtimeStatus?: string;
  runtimeOnline?: boolean;
}

const BASE_NAV: { key: ViewKey; step: string; label: string; icon: string }[] = [
  { key: "roundtable", step: "00", label: "每日探讨", icon: "users" },
  { key: "inspire", step: "01", label: "选题发现", icon: "leaf" },
  { key: "creator-flow", step: "02", label: "图文工坊", icon: "sparkle" },
  { key: "works", step: "03", label: "作品资产", icon: "image" },
  { key: "browser", step: "04", label: "平台发布", icon: "globe" },
];

export function Sidebar({
  view,
  setView,
  projects,
  currentId,
  onOpen,
  onNew,
  onOpenSettings,
  busy,
  worksCount,
  availableViews = ["roundtable", "inspire", "creator-flow", "works", "browser"],
  runtimeLabel,
  runtimeStatus,
  runtimeOnline,
}: Props) {
  const navItems: { key: ViewKey; step: string; label: string; icon: string }[] = [];
  for (const item of BASE_NAV) {
    navItems.push(item);
    if (item.key === "creator-flow" && availableViews.includes("autocut")) {
      navItems.push({ key: "autocut", step: "··", label: "视频剪辑", icon: "scissors" });
    }
  }
  if (availableViews.includes("story-video")) {
    navItems.push({ key: "story-video", step: "··", label: "剧集", icon: "film" });
  }
  return (
    <aside
      className="relative flex h-full w-[256px] shrink-0 flex-col overflow-hidden border-r border-slate-200/85 bg-[#F8F9FB] text-[#111318]"
      style={{ fontFamily: '"Inter", "Noto Sans SC", "PingFang SC", "Segoe UI", sans-serif' }}
    >
      {/* 全新品牌顶栏 */}
      <div className="relative flex items-center gap-3 px-6 pt-6 pb-5">
        <img
          src={yuncaiLogo}
          alt="云章 Logo"
          className="h-9 w-9 rounded-[11px] object-cover shadow-sm ring-1 ring-black/10"
        />
        <div className="min-w-0">
          <div className="text-[18px] font-bold leading-tight tracking-tight text-[#111318]">云章</div>
          <div className="text-[11px] text-slate-500">杂志图文创作工作台</div>
        </div>
      </div>

      {/* 4 步直线主导航（共享 layoutId 弹性滑块 + 触感按压阻尼） */}
      <nav className="relative space-y-1 px-3">
        {navItems.map((n) => {
          const active = view === n.key;
          const available = availableViews.includes(n.key);
          return (
            <button
              key={n.key}
              onClick={() => available && setView(n.key)}
              disabled={!available}
              title={available ? undefined : `${n.label}暂未启用`}
              className={`tactile-press group relative flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-[14px] font-medium disabled:cursor-not-allowed disabled:opacity-45 ${
                active
                  ? "text-white"
                  : "text-slate-600 hover:bg-slate-200/55 hover:text-[#17191D]"
              }`}
            >
              {active && (
                <motion.span
                  layoutId="sidebar-nav-pill"
                  transition={TACTILE_SPRING}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-xl bg-[#17191D] shadow-[0_2px_10px_rgba(23,25,29,0.16)]"
                />
              )}
              {active && (
                <motion.span
                  layoutId="sidebar-nav-accent"
                  transition={TACTILE_SPRING}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-1.5 top-2 bottom-2 z-10 w-[3px] rounded-full bg-[#FF7545]"
                />
              )}
              <span
                className={`relative z-10 font-mono text-[11px] font-semibold tabular-nums-strict ${
                  active ? "text-white/70" : "text-slate-400"
                }`}
              >
                {n.step}
              </span>
              <Icon name={n.icon} className="relative z-10 h-[18px] w-[18px] shrink-0" stroke={1.6} />
              <span className="relative z-10 tracking-wide">{n.label}</span>
              {n.key === "works" && worksCount !== undefined && worksCount !== null && (
                <span
                  className={`mono tabular-nums-strict relative z-10 ml-auto rounded-full px-2 py-0.5 text-[10px] ${
                    active ? "bg-white/20 text-white" : "bg-slate-200/80 text-slate-600"
                  }`}
                >
                  {worksCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="relative mx-5 my-4 h-px bg-slate-200/80" />

      {projects.length > 0 ? (
        <>
          <div className="relative flex items-center justify-between px-6 pb-2">
            <span className="text-[12px] font-medium text-slate-400">最近记录</span>
            <button
              onClick={onNew}
              disabled={busy}
              title="新建"
              className="grid h-6 w-6 place-items-center rounded-full text-slate-500 transition hover:bg-slate-200 hover:text-[#111318] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Icon name="plus" className="h-4 w-4" />
            </button>
          </div>
          <div className="relative min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-4">
            {projects.map((p) => {
              const active = p.id === currentId && view === "chat";
              const running = p.msgs.some((m) => m.status === "running");
              return (
                <button
                  key={p.id}
                  onClick={() => onOpen(p.id)}
                  disabled={busy}
                  title={busy && !active ? "请先等待本轮完成再切换" : undefined}
                  className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
                    active ? "bg-slate-200/80" : "hover:bg-slate-200/50"
                  }`}
                >
                  <ThreadCoverThumbnail
                    key={`${p.id}:${p.coverKind ?? "img"}:${p.cover ?? ""}:${p.coverVideoSrc ?? ""}`}
                    project={p}
                    running={running}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-[#111318]">{p.title}</span>
                    <span className="mono block truncate text-[10px] text-slate-400">{running ? "生成中…" : p.updated}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 px-5">
          <div className="rounded-xl border border-slate-200/80 bg-white/80 p-3.5 text-[12px] leading-relaxed text-slate-500">
            <div className="font-semibold text-[#111318]">杂志图文 3 步出片</div>
            <p className="mt-1 text-[11px]">
              定 3 个切入角 → 3 栏画布逐页微调（换主题/换版式/放实拍图）→ 导出 1080×1440 高清套图。
            </p>
          </div>
        </div>
      )}

      {onOpenSettings && (
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="打开系统设置"
          aria-current={view === "settings" ? "page" : undefined}
          title="系统设置"
          className={`relative mx-4 mb-2 flex items-center gap-3 rounded-lg px-4 py-2.5 text-left text-[14px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cinnabar/50 ${view === "settings" ? "brush-active text-ink" : "text-ink-2 hover:bg-paper-3/60 hover:text-ink"}`}
        >
          {view === "settings" && <span className="absolute -left-4 top-1.5 bottom-1.5 w-[3px] rounded-full bg-cinnabar" />}
          <Settings className="h-[19px] w-[19px] shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <span>系统设置</span>
        </button>
      )}

      {/* AGI node status */}
      <div className="relative m-4 mt-0 rounded-xl border border-line bg-paper/70 p-3 backdrop-blur">
        <div className="flex items-center gap-2">
          <span className={`h-2 w-2 rounded-full ${busy ? "bg-cinnabar" : runtimeOnline === false ? "bg-ink-3" : "bg-jade orb"}`} />
          <span className="mono min-w-0 truncate text-[10px] uppercase text-ink-2">
            {runtimeLabel ? (runtimeStatus ?? (busy ? "生成中" : "就绪")) : `Atlas-7 · ${busy ? "推理中" : "在线"}`}
          </span>
          <Icon name="cpu" className="ml-auto h-4 w-4 shrink-0 text-ink-3" />
        </div>
        {runtimeLabel ? (
          <div className="mono mt-2 truncate text-[10px] text-ink-3" title={runtimeLabel}>{runtimeLabel}</div>
        ) : (
          <div className="mt-2.5 flex h-6 items-end gap-[3px]">
            {Array.from({ length: 24 }).map((_, i) => (
              <span
                key={i}
                className={`w-full rounded-sm ${busy ? "bg-cinnabar/60" : "bg-indigo-ink/35"}`}
                style={{ height: `${25 + ((i * 37) % 70)}%`, transition: "height .4s" }}
              />
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
