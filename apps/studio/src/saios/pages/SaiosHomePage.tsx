import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Bot,
  CheckCircle2,
  Clapperboard,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  Music,
  Palette,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Users,
  Wrench,
  Zap,
} from "lucide-react";
import {
  buildFallbackGoalPlan,
  buildStepResumeContext,
  parseGoalPlan,
  type GoalStep,
} from "../../core/works/goal-planner";
import {
  ALL_WORK_MEDIA,
  formatWorkTimestamp,
  saveWorkProjectLink,
  WORK_MEDIUM_LABELS,
  type CrossMediaWorkspaceSnapshot,
  type WorkItem,
  type WorkMedium,
} from "../../core/works/project-work.model";
import { loadCrossMediaWorkspace } from "../../core/works/work-adapters";
import { createProject } from "../../lib/workspace/project.model";
import { navigateWithContext, saiosAssetUrl, saiosRpc } from "../saios-api";
import type { SaiosPageId } from "../saios-types";

const CREATE_ENTRIES: {
  id: SaiosPageId;
  title: string;
  subtitle: string;
  gradient: string;
  icon: typeof ImageIcon;
}[] = [
  { id: "novel", title: "小说创作", subtitle: "章节与设定集", gradient: "from-teal-500/80 via-cyan-500/70 to-sky-700/80", icon: BookOpen },
  { id: "image", title: "AI 生图与工程", subtitle: "出图与图层工作室", gradient: "from-indigo-500/80 via-blue-500/70 to-indigo-700/80", icon: ImageIcon },
  { id: "video", title: "AI 视频", subtitle: "分镜合成短片", gradient: "from-blue-500/80 via-sky-500/70 to-indigo-600/80", icon: Clapperboard },
  { id: "comic", title: "AI 漫画", subtitle: "多格分镜剧本", gradient: "from-orange-400/85 via-amber-500/75 to-rose-500/80", icon: Palette },
  { id: "music", title: "AI 音乐", subtitle: "编曲与旋律生成", gradient: "from-violet-500/80 via-purple-500/70 to-fuchsia-700/80", icon: Music },
  { id: "character", title: "角色设定", subtitle: "人设卡与音色", gradient: "from-emerald-500/80 via-teal-500/70 to-cyan-700/80", icon: Users },
];

const ADVANCED_ENTRIES: { id: SaiosPageId; label: string; icon: typeof Bot }[] = [
  { id: "model-router", label: "模型路由", icon: SlidersHorizontal },
  { id: "agents", label: "智能体协同", icon: Bot },
  { id: "orchestrator", label: "引擎调度", icon: Layers },
  { id: "tools", label: "工具市场", icon: Wrench },
];

type ProjectFilter = "all" | "unarchived" | string;
type TaskBucketFilter = "all" | "running" | "done" | "failed";

export function SaiosHomePage({ onNavigate }: { onNavigate: (page: SaiosPageId) => void }) {
  const [snapshot, setSnapshot] = useState<CrossMediaWorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>("all");
  const [mediumFilter, setMediumFilter] = useState<WorkMedium | "all">("all");
  const [taskFilter, setTaskFilter] = useState<TaskBucketFilter>("all");

  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [projectBusy, setProjectBusy] = useState(false);
  const [goalInput, setGoalInput] = useState("");
  const [planningGoal, setPlanningGoal] = useState(false);
  const [goalPlan, setGoalPlan] = useState<GoalStep[]>([]);
  const [goalPlanSource, setGoalPlanSource] = useState<"ai" | "fallback" | null>(null);
  const [actionNotice, setActionNotice] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const next = await loadCrossMediaWorkspace();
      setSnapshot(next);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newProjectName.trim();
    if (!trimmed || projectBusy) return;
    setProjectBusy(true);
    setActionNotice("");
    try {
      const created = await createProject(trimmed);
      setNewProjectName("");
      setCreatingProject(false);
      setProjectFilter(created.projectId);
      setActionNotice(`已创建项目「${created.name}」`);
      await refresh();
    } catch (err) {
      setActionNotice(`创建项目失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setProjectBusy(false);
    }
  };

  const handleAssignProject = async (work: WorkItem, nextProjectId: string) => {
    const targetId = nextProjectId === "__unarchived__" ? null : nextProjectId;
    setSnapshot((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        works: prev.works.map((w) =>
          w.workKey === work.workKey
            ? {
                ...w,
                projectId: targetId,
                resumeContext: { ...w.resumeContext, projectId: targetId },
              }
            : w,
        ),
      };
    });
    const res = await saveWorkProjectLink(work.workKey, targetId, work.medium);
    const projectName = targetId
      ? snapshot?.projects.find((p) => p.id === targetId)?.name ?? targetId
      : "未归档作品";
    if (res.persistedBackend) {
      setActionNotice(`已将「${work.title}」归档到「${projectName}」（已同步后端）`);
    } else {
      setActionNotice(`已将「${work.title}」暂存到「${projectName}」（仅本地生效：${res.error || "离线模式"}）`);
    }
  };

  const handleStartNewCreation = (page: SaiosPageId) => {
    if (projectFilter !== "all" && projectFilter !== "unarchived") {
      navigateWithContext(page, { projectId: projectFilter });
    }
    onNavigate(page);
  };

  const handleLaunchGoal = (target: "dialogue" | "video" | "novel" | "comic") => {
    const goal = goalInput.trim();
    if (!goal) return;
    const activeProjectId =
      projectFilter !== "all" && projectFilter !== "unarchived" ? projectFilter : undefined;
    navigateWithContext(target, {
      projectId: activeProjectId,
      prompt: goal,
      title: goal.slice(0, 24),
      storyIdea: goal,
    });
    onNavigate(target);
  };

  const handlePlanGoal = async () => {
    const goal = goalInput.trim();
    if (!goal || planningGoal) return;
    setPlanningGoal(true);
    setActionNotice("");
    try {
      const res = await saiosRpc<{ content?: string }>("chat_complete_v2", {
        messages: [
          {
            role: "system",
            content:
              '你是云章 AGI 跨媒介导演。请把用户的创作目标拆解为 4 步可执行创作计划，直接输出 JSON 数组（不要 markdown 代码块），每项字段：{"title":"步骤标题","targetPage":"character|novel|image|comic|video|music|knowledge","rationale":"为什么需要这一步","prompt":"带入该工作空间的提示词"}',
          },
          { role: "user", content: `创作目标：${goal}` },
        ],
        maxTokens: 900,
        temperature: 0.6,
      });
      const parsed = res.content ? parseGoalPlan(res.content) : null;
      if (parsed) {
        setGoalPlan(parsed);
        setGoalPlanSource("ai");
        setActionNotice(`AI 已拆解「${goal}」为 ${parsed.length} 步跨媒介执行计划`);
      } else {
        setGoalPlan(buildFallbackGoalPlan(goal));
        setGoalPlanSource("fallback");
        setActionNotice("AI 返回结构非标准 JSON，已切换为标准 4 步跨媒介模板，可勾选调整后执行");
      }
    } catch (e) {
      setGoalPlan(buildFallbackGoalPlan(goal));
      setGoalPlanSource("fallback");
      setActionNotice(
        `AI 规划暂不可用（${e instanceof Error ? e.message : String(e)}），已生成本地 4 步标准模板供预览`,
      );
    } finally {
      setPlanningGoal(false);
    }
  };

  const handleRunPlanStep = (step: GoalStep) => {
    const activeProjectId =
      projectFilter !== "all" && projectFilter !== "unarchived" ? projectFilter : undefined;
    navigateWithContext(step.targetPage, buildStepResumeContext(step, activeProjectId));
    onNavigate(step.targetPage);
  };

  const handleResumeWork = (work: WorkItem) => {
    if (!work.canResume) return;
    navigateWithContext(work.targetPage, work.resumeContext);
    onNavigate(work.targetPage);
  };

  const projectMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of snapshot?.projects ?? []) {
      map.set(p.id, p.name);
    }
    return map;
  }, [snapshot?.projects]);

  const filteredWorks = useMemo(() => {
    const all = snapshot?.works ?? [];
    return all.filter((w) => {
      if (projectFilter === "unarchived" && w.projectId !== null) return false;
      if (projectFilter !== "all" && projectFilter !== "unarchived" && w.projectId !== projectFilter) {
        return false;
      }
      if (mediumFilter !== "all" && w.medium !== mediumFilter) return false;
      return true;
    });
  }, [snapshot?.works, projectFilter, mediumFilter]);

  const unarchivedCount = useMemo(
    () => (snapshot?.works ?? []).filter((w) => w.projectId === null).length,
    [snapshot?.works],
  );

  const failedDomains = useMemo(
    () => (snapshot?.domains ?? []).filter((d) => Boolean(d.error)),
    [snapshot?.domains],
  );

  const filteredTasks = useMemo(() => {
    const all = snapshot?.tasks ?? [];
    if (taskFilter === "all") return all.slice(0, 6);
    return all.filter((t) => t.status === taskFilter).slice(0, 6);
  }, [snapshot?.tasks, taskFilter]);

  const runningTaskCount = useMemo(
    () => (snapshot?.tasks ?? []).filter((t) => t.status === "running").length,
    [snapshot?.tasks],
  );

  const selectedProjectAnchors = useMemo(() => {
    if (projectFilter === "all" || projectFilter === "unarchived") return null;
    const projectWorks = (snapshot?.works ?? []).filter((w) => w.projectId === projectFilter);
    return {
      characters: projectWorks.filter((w) => w.medium === "character"),
      knowledge: projectWorks.filter((w) => w.medium === "knowledge"),
    };
  }, [snapshot?.works, projectFilter]);

  return (
    <div className="mx-auto -my-2 max-w-[1440px] space-y-2">
      {/* 顶部 Hero（透明融入星空背景）+ 真实创作总览 */}
      <div className="grid grid-cols-1 gap-2.5 xl:grid-cols-[1fr_320px]">
        <section className="relative flex min-h-[108px] flex-col justify-center px-1 py-0.5">
          <div className="relative z-10 max-w-[780px]">
            <h1 className="text-[24px] font-bold tracking-tight text-white drop-shadow-[0_2px_12px_rgba(3,10,30,0.75)]">
              项目与创作作品入口
            </h1>
            <p className="mt-0.5 text-[12px] text-indigo-100/85 drop-shadow-[0_1px_6px_rgba(3,10,30,0.7)]">
              围绕「项目 → 创作任务 → 可继续编辑的作品」组织小说、图像、视频、漫画、音乐、角色与知识资产。
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setCreatingProject((v) => !v)}
                className="saios-btn-primary h-9 rounded-full px-5 text-[13px]"
              >
                <FolderPlus size={14} /> 新建项目
              </button>
              <button
                type="button"
                onClick={() => onNavigate("image")}
                className="saios-btn-ghost h-9 rounded-full px-4 text-[13px]"
              >
                <Sparkles size={14} /> 发起新创作
              </button>
              <button
                type="button"
                onClick={() => onNavigate("dialogue")}
                className="saios-btn-ghost h-9 rounded-full px-4 text-[13px]"
              >
                对话中枢
              </button>
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={loading}
                className="saios-btn-ghost h-9 rounded-full px-3.5 text-[12.5px]"
                title="刷新各媒介真实状态"
              >
                <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
                {loading ? "读取中..." : "刷新"}
              </button>
            </div>
            {creatingProject && (
              <form onSubmit={handleCreateProject} className="mt-3 flex max-w-[420px] items-center gap-2">
                <input
                  type="text"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="输入项目名称（如：赛博短剧第一季）"
                  className="saios-input h-9 flex-1 text-[13px]"
                  autoFocus
                />
                <button
                  type="submit"
                  disabled={projectBusy || !newProjectName.trim()}
                  className="saios-btn-primary h-9 px-4 text-[12.5px]"
                >
                  {projectBusy ? "创建中..." : "确认创建"}
                </button>
              </form>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={goalInput}
                onChange={(e) => setGoalInput(e.target.value)}
                placeholder="一句话发起跨媒介目标（如：赛博侦探悬疑短片）"
                className="saios-input h-9 min-w-[240px] flex-1 text-[12.5px]"
              />
              <button
                type="button"
                disabled={!goalInput.trim() || planningGoal}
                onClick={() => void handlePlanGoal()}
                className="saios-btn-primary h-9 px-3.5 text-[12px]"
              >
                <Sparkles size={13} /> {planningGoal ? "AI 拆解中..." : "AI 拆解执行计划"}
              </button>
              <button
                type="button"
                disabled={!goalInput.trim()}
                onClick={() => handleLaunchGoal("dialogue")}
                className="saios-btn-ghost h-9 px-3 text-[12px]"
              >
                对话导演拆解
              </button>
              <button
                type="button"
                disabled={!goalInput.trim()}
                onClick={() => handleLaunchGoal("video")}
                className="saios-btn-ghost h-9 px-3 text-[12px]"
              >
                视频拆镜
              </button>
              <button
                type="button"
                disabled={!goalInput.trim()}
                onClick={() => handleLaunchGoal("novel")}
                className="saios-btn-ghost h-9 px-3 text-[12px]"
              >
                小说起稿
              </button>
            </div>
            {goalPlan.length > 0 && (
              <div className="mt-3 rounded-xl border border-indigo-400/25 bg-slate-950/60 p-3">
                <div className="mb-2 flex items-center justify-between text-[12px]">
                  <span className="font-semibold text-white">
                    跨媒介执行计划（{goalPlanSource === "ai" ? "AI 规划生成" : "本地标准模板"}）
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setGoalPlan([]);
                      setGoalPlanSource(null);
                    }}
                    className="text-[11px] text-[#93a3c8] hover:text-white"
                  >
                    收起计划
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {goalPlan.map((step) => (
                    <div
                      key={step.id}
                      className="flex items-start justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.03] p-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-indigo-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-200">
                            #{step.step} {step.mediumLabel}
                          </span>
                          <span className="truncate text-[12px] font-semibold text-white">
                            {step.title}
                          </span>
                        </div>
                        <div className="mt-1 line-clamp-2 text-[11px] text-[#93a3c8]">
                          {step.rationale}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRunPlanStep(step)}
                        className="saios-btn-ghost is-sm shrink-0 text-[11px]"
                      >
                        执行此步 →
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>

        <aside className="saios-glass flex flex-col justify-between rounded-2xl p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-white">工作区真实状态</span>
            <span className="text-[10.5px] text-[#93a3c8]">
              {snapshot ? formatWorkTimestamp(snapshot.loadedAt) : "读取中"}
            </span>
          </div>
          {loadError ? (
            <div className="my-2 rounded-xl border border-rose-400/30 bg-rose-500/10 p-2.5 text-[12px] text-rose-200">
              工作区读取失败：{loadError}
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-2 py-2 text-center">
              <div className="rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5">
                <div className="text-[17px] font-bold tabular-nums text-white">
                  {snapshot ? snapshot.projects.length : "—"}
                </div>
                <div className="text-[10px] text-[#93a3c8]">项目</div>
              </div>
              <div className="rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5">
                <div className="text-[17px] font-bold tabular-nums text-white">
                  {snapshot ? snapshot.works.length : "—"}
                </div>
                <div className="text-[10px] text-[#93a3c8]">作品</div>
              </div>
              <div className="rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5">
                <div className="text-[17px] font-bold tabular-nums text-amber-300">
                  {snapshot ? unarchivedCount : "—"}
                </div>
                <div className="text-[10px] text-[#93a3c8]">未归档</div>
              </div>
              <div className="rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5">
                <div className="text-[17px] font-bold tabular-nums text-cyan-300">
                  {snapshot ? runningTaskCount : "—"}
                </div>
                <div className="text-[10px] text-[#93a3c8]">进行中</div>
              </div>
            </div>
          )}
          <div className="border-t border-white/10 pt-2 text-[11px] text-[#93a3c8]">
            {failedDomains.length > 0 ? (
              <span className="text-amber-300">
                ⚠ {failedDomains.length} 个媒介数据源读取异常（详见下方提示）
              </span>
            ) : snapshot ? (
              <span>已接入 {ALL_WORK_MEDIA.length} 类创作媒介 · 仅展示真实记录</span>
            ) : (
              <span>正在读取各媒介真实作品...</span>
            )}
          </div>
        </aside>
      </div>

      {/* 异常/操作反馈提示 */}
      {(actionNotice || snapshot?.projectsError || failedDomains.length > 0) && (
        <div className="space-y-2">
          {actionNotice && (
            <div className="rounded-xl border border-indigo-400/30 bg-indigo-500/10 px-4 py-2 text-[12.5px] text-indigo-100">
              {actionNotice}
            </div>
          )}
          {snapshot?.projectsError && (
            <div className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-2 text-[12.5px] text-rose-200">
              项目列表读取失败：{snapshot.projectsError}
            </div>
          )}
          {failedDomains.length > 0 && (
            <div className="rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-2.5 text-[12px] text-amber-100">
              <div className="font-semibold">部分媒介数据未能读取：</div>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-amber-200/90">
                {failedDomains.map((d) => (
                  <span key={d.medium}>
                    • {d.label}：{d.error}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 主体：项目与最近作品 + 创作任务 */}
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-[1.45fr_1fr]">
        {/* 左栏：项目筛选 + 可继续编辑的作品列表 */}
        <section className="saios-glass rounded-2xl p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-white">最近作品与项目归档</h2>
            <span className="text-[11px] text-[#93a3c8]">
              显示 {filteredWorks.length} / {snapshot?.works.length ?? 0} 项 · 未关联项目可手动归档
            </span>
          </div>

          {/* 项目维度的筛选条 */}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setProjectFilter("all")}
              className={`saios-pill ${projectFilter === "all" ? "is-active" : ""}`}
            >
              全部作品 ({snapshot?.works.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setProjectFilter("unarchived")}
              className={`saios-pill ${projectFilter === "unarchived" ? "is-active" : ""}`}
            >
              未归档作品 ({unarchivedCount})
            </button>
            {(snapshot?.projects ?? []).map((proj) => {
              const count = (snapshot?.works ?? []).filter((w) => w.projectId === proj.id).length;
              return (
                <button
                  key={proj.id}
                  type="button"
                  onClick={() => setProjectFilter(proj.id)}
                  className={`saios-pill ${projectFilter === proj.id ? "is-active" : ""}`}
                >
                  {proj.name} ({count})
                </button>
              );
            })}
          </div>

          {/* 媒介维度筛选条 */}
          <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-white/10 pt-2.5">
            <button
              type="button"
              onClick={() => setMediumFilter("all")}
              className={`rounded-lg px-2.5 py-1 text-[11.5px] transition ${
                mediumFilter === "all"
                  ? "bg-indigo-500/30 text-white"
                  : "bg-white/[0.04] text-[#93a3c8] hover:text-white"
              }`}
            >
              全部媒介
            </button>
            {ALL_WORK_MEDIA.map((m) => {
              const domainInfo = snapshot?.domains.find((d) => d.medium === m);
              const count = domainInfo?.count ?? 0;
              const hasErr = Boolean(domainInfo?.error);
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMediumFilter(m)}
                  className={`rounded-lg px-2.5 py-1 text-[11.5px] transition ${
                    mediumFilter === m
                      ? "bg-indigo-500/30 text-white"
                      : "bg-white/[0.04] text-[#93a3c8] hover:text-white"
                  }`}
                  title={hasErr ? domainInfo?.error : undefined}
                >
                  {WORK_MEDIUM_LABELS[m]} ({hasErr ? "失败" : count})
                </button>
              );
            })}
          </div>

          {selectedProjectAnchors && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-400/20 bg-cyan-500/[0.06] px-3 py-2 text-[11.5px]">
              <div className="flex flex-wrap items-center gap-3 text-[#cbd5e1]">
                <span className="font-semibold text-cyan-200">项目设定锚点：</span>
                <span>
                  角色卡 {selectedProjectAnchors.characters.length} 个
                  {selectedProjectAnchors.characters.length > 0 &&
                    `（${selectedProjectAnchors.characters.map((c) => c.title).slice(0, 3).join("、")}）`}
                </span>
                <span>知识与设定 {selectedProjectAnchors.knowledge.length} 篇</span>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => handleStartNewCreation("character")}
                  className="text-cyan-300 hover:text-white"
                >
                  + 角色锚点
                </button>
                <button
                  type="button"
                  onClick={() => handleStartNewCreation("knowledge")}
                  className="text-cyan-300 hover:text-white"
                >
                  + 设定文档
                </button>
              </div>
            </div>
          )}

          {/* 作品列表（限制内部滚动高度，确保首页一屏可见） */}
          <div className="mt-2 max-h-[112px] space-y-1.5 overflow-y-auto pr-1">
            {loading && !snapshot ? (
              <div className="rounded-xl border border-white/10 bg-white/[0.02] p-6 text-center text-[13px] text-[#93a3c8]">
                正在读取各媒介作品...
              </div>
            ) : filteredWorks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-6 text-center text-[12.5px] text-[#93a3c8]">
                {projectFilter === "unarchived"
                  ? "当前没有未归档作品。"
                  : "当前筛选条件下暂无作品。你可以从下方选择媒介发起新创作，或切换到「全部作品」。"}
              </div>
            ) : (
              filteredWorks.slice(0, 24).map((work) => {
                const projectName = work.projectId ? projectMap.get(work.projectId) : null;
                return (
                  <div
                    key={work.workKey}
                    className="saios-card flex flex-col gap-2.5 p-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      {work.previewPath && (
                        <img
                          src={saiosAssetUrl(work.previewPath)}
                          alt={work.title}
                          className="h-11 w-11 shrink-0 rounded-lg border border-white/10 object-cover"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-indigo-500/25 px-1.5 py-0.5 text-[10.5px] font-medium text-indigo-200">
                          {WORK_MEDIUM_LABELS[work.medium]}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10.5px] ${
                            projectName
                              ? "bg-emerald-500/20 text-emerald-200"
                              : "bg-amber-500/20 text-amber-200"
                          }`}
                        >
                          {projectName ? `项目：${projectName}` : "未归档"}
                        </span>
                        <span className="truncate text-[13.5px] font-semibold text-white">
                          {work.title}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[#93a3c8]">
                        {work.subtitle && <span>{work.subtitle}</span>}
                        <span>更新：{formatWorkTimestamp(work.updatedAt)}</span>
                        <span className={work.canResume ? "text-emerald-300" : "text-amber-300"}>
                          状态：{work.statusLabel}
                        </span>
                      </div>
                      {!work.canResume && work.unavailableReason && (
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-amber-200/90">
                          <AlertTriangle size={12} className="shrink-0" />
                          <span>无法恢复：{work.unavailableReason}</span>
                        </div>
                      )}
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <select
                        aria-label={`将 ${work.title} 归档到项目`}
                        value={work.projectId ?? "__unarchived__"}
                        onChange={(e) => void handleAssignProject(work, e.target.value)}
                        className="h-8 rounded-lg border border-white/15 bg-slate-900/70 px-2 text-[11.5px] text-[#cbd5e1]"
                      >
                        <option value="__unarchived__">未归档作品</option>
                        {(snapshot?.projects ?? []).map((p) => (
                          <option key={p.id} value={p.id}>
                            归档：{p.name}
                          </option>
                        ))}
                      </select>

                      {work.canResume ? (
                        <button
                          type="button"
                          onClick={() => handleResumeWork(work)}
                          className="saios-btn-primary h-8 px-3.5 text-[12px]"
                        >
                          继续编辑 <ArrowRight size={12} />
                        </button>
                      ) : (
                        <span className="inline-flex h-8 items-center rounded-lg border border-white/10 bg-white/[0.04] px-3 text-[11.5px] text-[#93a3c8]">
                          暂不可恢复
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* 右栏：真实创作任务（复用 Harness + 生图队列） */}
        <section className="saios-glass flex flex-col justify-between rounded-2xl p-3.5">
          <div>
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[14px] font-semibold text-white">
                <Zap size={15} className="text-indigo-400" />
                <span>创作任务状态</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate("tasks")}
                className="cursor-pointer text-[12px] text-indigo-300 hover:text-white"
              >
                任务中心 →
              </button>
            </div>

            <div className="mb-3 flex flex-wrap gap-1.5">
              {(
                [
                  { id: "all", label: "全部" },
                  { id: "running", label: "进行中" },
                  { id: "done", label: "已完成" },
                  { id: "failed", label: "已失败" },
                ] as { id: TaskBucketFilter; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setTaskFilter(tab.id)}
                  className={`saios-pill ${taskFilter === tab.id ? "is-active" : ""}`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {snapshot?.tasksError && (
              <div className="mb-3 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-200">
                {snapshot.tasksError}
              </div>
            )}

            <div className="max-h-[84px] space-y-1.5 overflow-y-auto pr-1">
              {filteredTasks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-5 text-center text-[12px] text-[#93a3c8]">
                  当前筛选下暂无创作任务记录
                </div>
              ) : (
                filteredTasks.map((task) => (
                  <div key={task.id} className="saios-card flex items-start justify-between gap-2.5 p-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-[#cbd5e1]">
                          {task.kind === "image-job" ? "出图队列" : "引擎任务"}
                        </span>
                        <span className="truncate text-[12.5px] font-medium text-white">
                          {task.title}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#93a3c8]">
                        {task.detail && <span>{task.detail}</span>}
                        {task.updatedAt > 0 && <span>{formatWorkTimestamp(task.updatedAt)}</span>}
                      </div>
                    </div>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] ${
                        task.status === "done"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : task.status === "running"
                            ? "bg-cyan-500/20 text-cyan-200"
                            : task.status === "failed"
                              ? "bg-rose-500/20 text-rose-200"
                              : "bg-white/10 text-[#cbd5e1]"
                      }`}
                    >
                      {task.status === "done" && <CheckCircle2 size={11} />}
                      {task.statusLabel}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* 人工审批门禁 (HITL) */}
          <div className="mt-4 border-t border-white/10 pt-3">
            <div className="mb-2 flex items-center justify-between text-[11.5px]">
              <span className="font-medium text-white">待你介入 / 审批门禁 (HITL)</span>
              <button
                type="button"
                onClick={() => onNavigate("operator")}
                className="text-[11px] text-indigo-300 hover:text-white"
              >
                Operator 控制台 →
              </button>
            </div>
            {(snapshot?.pendingApprovals?.length ?? 0) === 0 ? (
              <div className="rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2 text-[11px] text-[#93a3c8]">
                当前无待人工确认的高风险动作（待审批：0）
              </div>
            ) : (
              <div className="space-y-1.5">
                {snapshot!.pendingApprovals!.slice(0, 3).map((apr) => (
                  <div
                    key={apr.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11.5px]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold text-amber-100">{apr.title}</div>
                      <div className="truncate text-[10.5px] text-amber-200/80">{apr.reason}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onNavigate("operator")}
                      className="saios-btn-ghost is-sm shrink-0 text-[11px]"
                    >
                      审批 →
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 高级能力入口（次级降级区） */}
          <div className="mt-4 border-t border-white/10 pt-3">
            <div className="mb-2 text-[11px] font-medium text-[#93a3c8]">高级能力与平台运维</div>
            <div className="flex flex-wrap gap-1.5">
              {ADVANCED_ENTRIES.map((adv) => {
                const Icon = adv.icon;
                return (
                  <button
                    key={adv.id}
                    type="button"
                    onClick={() => onNavigate(adv.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11.5px] text-[#b6c3e2] transition hover:border-white/25 hover:text-white"
                  >
                    <Icon size={12} />
                    {adv.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </div>

      {/* 底部：发起新创作（紧凑一屏条） */}
      <section className="saios-glass rounded-2xl p-3">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-white">
            <Sparkles size={13} className="text-indigo-400" />
            <span>发起新创作</span>
          </div>
          <span className="text-[11px] text-[#93a3c8]">选择媒介直接进入对应工作空间</span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {CREATE_ENTRIES.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleStartNewCreation(item.id)}
                className={`group relative flex h-[56px] cursor-pointer items-center gap-2 overflow-hidden rounded-xl border border-white/15 bg-gradient-to-br ${item.gradient} px-2.5 text-left transition hover:-translate-y-0.5 hover:shadow-[0_10px_24px_rgba(79,70,229,0.35)]`}
              >
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/15 text-white backdrop-blur-sm">
                  <Icon size={16} />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-bold text-white">{item.title}</div>
                  <div className="truncate text-[10.5px] text-white/80">{item.subtitle}</div>
                </div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
