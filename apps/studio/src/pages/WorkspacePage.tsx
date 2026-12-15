/** Image-first workspace: one project, one draft and one generation service. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, Monitor, X } from "lucide-react";
import { fileNameOf, inTauri, pickImage, pickSavePath, saveAs } from "../lib/api";
import { fillPromptArguments } from "../lib/prompt-arguments";
import {
  buildWorkspaceSeedFromStoryPack,
  loadProjectStoryPack,
  parseYuncaiStoryPack,
  saveProjectStoryPack,
  type YuncaiStoryPack,
} from "../lib/workspace/story-pack-import";
import { WorkspaceStoryPackDialog } from "../components/workspace/workspace-story-pack-dialog.component";
import { refFromPath, type WorkspaceRevision } from "../lib/workspace/revision.model";
import { useWorkspace } from "../hooks/use-workspace.hook";
import { PromptDrawer } from "../components/PromptDrawer";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { WorkspaceComposer } from "../components/workspace/workspace-composer.component";
import { WorkspaceEmptyState } from "../components/workspace/workspace-empty-state.component";
import { WorkspaceRevisionCard } from "../components/workspace/workspace-revision-card.component";
import { WorkspaceTopBar } from "../components/workspace/workspace-top-bar.component";
import { WorkspaceProjectSwitcher } from "../components/workspace/workspace-project-switcher.component";
import { WorkspaceVersionsPanel } from "../components/workspace/workspace-versions-panel.component";
import { WorkspaceWorksDrawer } from "../components/workspace/workspace-works-drawer.component";
import { WorkspaceTaskQueue } from "../components/workspace/workspace-task-queue.component";
import { WorkspaceEntryCards } from "../components/workspace/workspace-entry-cards.component";
import { WorkspaceResultsStage, type WorkspaceResult, type WorkspaceView } from "../components/workspace/workspace-results-stage.component";
import "../components/workspace/creative-workspace.css";

const MAX_COMPARE = 4;
const keyOf = (revisionId: string, jobId: string) => `${revisionId}:${jobId}`;
function completedOf(revisions: WorkspaceRevision[]): WorkspaceResult[] {
  return [...revisions].reverse().flatMap((revision) => revision.jobs
    .filter((job) => job.status === "完成" && job.path)
    .map((job) => ({ key: keyOf(revision.id, job.jobId), revisionId: revision.id,
      jobId: job.jobId, path: job.path!, prompt: revision.intent.prompt,
      ts: revision.ts, ratio: revision.intent.params.ratio })));
}

export function WorkspacePage({ initialPrompt, onConsumeInitial, initialSource, onConsumeSource, onOpenSettings }: {
  initialPrompt?: string | null; onConsumeInitial?: () => void;
  initialSource?: string | null; onConsumeSource?: () => void; onOpenSettings?: () => void;
} = {}) {
  const ws = useWorkspace();
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<WorkspaceView>("gallery");
  const [selected, setSelected] = useState<string | null>(null);
  const [compareKeys, setCompareKeys] = useState<string[]>([]);
  const [panel, setPanel] = useState<"versions" | "activity" | null>(null);
  const [inspirationOpen, setInspirationOpen] = useState(false);
  const [worksOpen, setWorksOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [pendingFill, setPendingFill] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  // Attach is asynchronous: never show A's results while switching to project B.
  const revisions = useMemo(() => ws.revisions.filter((revision) =>
    revision.intent.projectId === ws.project?.projectId), [ws.revisions, ws.project?.projectId]);
  const completed = useMemo(() => completedOf(revisions), [revisions]);
  const completedKeys = new Set(completed.map((item) => item.key));
  const visibleCompareKeys = compareKeys.filter((key) => completedKeys.has(key));
  const pending = revisions.filter((revision) => !revision.settled || revision.error || revision.jobs.some((job) => job.status === "失败"));
  const activeCount = revisions.reduce((count, revision) => count + revision.jobs.filter((job) =>
    !["完成", "失败", "已取消"].includes(job.status)).length, 0);
  const selectedItem = completed.find((item) => item.key === selected) ?? completed[0] ?? null;
  const busy = ws.submitting || revisions.some((revision) => !revision.settled);
  const providerLabel = ws.providerInfo?.label ?? (inTauri ? "正在读取图片服务" : "浏览器预览 · 不会调用模型");
  const providerConnected = ws.providerInfo?.snapshot?.connected ?? null;
  const providerStatus = !inTauri ? "浏览器预览" : providerConnected === null ? "读取中" : providerConnected ? "已连接" : "未连接";
  const providerStatusClass = !inTauri ? "is-unknown" : providerConnected === true ? "is-connected" : providerConnected === false ? "is-disconnected" : "is-unknown";
  const saveStatus = ws.attaching ? "切换项目中" : ws.saveError ? "保存需处理" : "自动保存";
  const parentRevision = ws.draft.parentRevisionId
    ? revisions.find((revision) => revision.id === ws.draft.parentRevisionId)
    : null;
  const parentOrdinal = parentRevision ? revisions.findIndex((revision) => revision.id === parentRevision.id) + 1 : null;

  // 解构出要进依赖的稳定方法：把整个 ws 放进依赖会每渲染重建回调。
  const { ackNotice, setPrompt: setDraftPrompt } = ws;
  useEffect(() => { setSelected(null); setCompareKeys([]); setView("gallery"); setNotice(null); setPendingFill(null); }, [ws.project?.projectId]);
  useEffect(() => { if (ws.notice) { setNotice(ws.notice); ackNotice(); } }, [ws.notice, ackNotice]);
  const fillDraft = useCallback((raw: string) => {
    const text = fillPromptArguments(raw).text;
    setInspirationOpen(false);
    if (ws.draft.prompt.trim() && ws.draft.prompt !== text) { setPendingFill(text); return; }
    setDraftPrompt(text); inputRef.current?.focus();
  }, [ws.draft.prompt, setDraftPrompt]);
  useEffect(() => {
    if (!ws.ready || !initialPrompt) return;
    fillDraft(initialPrompt); onConsumeInitial?.();
    // Consume handoffs once rather than reapplying them on every draft edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.ready, initialPrompt]);
  useEffect(() => {
    if (!ws.ready || !initialSource) return;
    ws.addRefs([refFromPath(initialSource)]); onConsumeSource?.();
    setNotice("参考图已加入，写下你想修改的地方即可。");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.ready, initialSource]);

  const chooseImage = async () => {
    if (!inTauri) { setNotice("请在云章桌面版中添加本地参考图。当前是界面预览，不会上传图片。"); return; }
    try { const path = await pickImage(); if (path) { ws.addRefs([refFromPath(path)]); inputRef.current?.focus(); } }
    catch (cause) { setNotice(`图片没有添加成功：${String(cause)}`); }
  };
  const exportImage = async (path: string) => {
    if (!inTauri) { setNotice("请在云章桌面版中导出作品。浏览器预览没有本地文件访问权限。"); return; }
    try {
      const name = fileNameOf(path);
      const target = await pickSavePath(name, [(name.match(/\.([a-z0-9]+)$/i)?.[1] ?? "png").toLowerCase()]);
      if (!target) return;
      await saveAs(path, target); setNotice(`作品已导出：${target}`);
    } catch (cause) { setNotice(`导出失败：${String(cause)}。作品已保留，可以重新导出。`); }
  };
  const continueEdit = (item: WorkspaceResult) => {
    ws.continueEdit(item.path, item.revisionId);
    setNotice("已设为修改参考。输入修改要求后，会保留原图并生成新版本。"); inputRef.current?.focus();
  };
  const toggleCompare = (key: string) => {
    const current = compareKeys.filter((item) => completedKeys.has(item));
    if (!current.includes(key) && current.length >= MAX_COMPARE) { setNotice("最多同时对比 4 张图片，请先移出一张。"); return; }
    setCompareKeys((previous) => {
      const valid = previous.filter((item) => completedKeys.has(item));
      return valid.includes(key) ? valid.filter((item) => item !== key) : [...valid, key];
    });
  };
  const startCompare = () => {
    if (visibleCompareKeys.length < 2 && completed.length >= 2) setCompareKeys(completed.slice(0, 2).map((item) => item.key));
    setView("compare");
  };
  const changeView = (next: WorkspaceView) => next === "compare" ? startCompare() : setView(next);

  const submit = () => {
    void ws.submit().then((ok) => {
      if (ok) {
        setNotice("已提交到图片服务，完成后会显示在作品区。");
        setView("gallery");
        inputRef.current?.focus();
      }
    }).catch((cause) => setNotice(`提交失败：${String(cause)}`));
  };
  const openAssistant = () => window.dispatchEvent(new Event("yuncai:open-assistant"));
  const storyPackInputRef = useRef<HTMLInputElement>(null);
  const pendingStoryPackRef = useRef<YuncaiStoryPack | null>(null);
  const [storyPackOpen, setStoryPackOpen] = useState(false);
  const [storyPackVersion, setStoryPackVersion] = useState(0);

  const activeStoryPack = useMemo(() => {
    void storyPackVersion;
    return loadProjectStoryPack(ws.project?.projectId);
  }, [ws.project?.projectId, storyPackVersion]);

  useEffect(() => {
    const pid = ws.project?.projectId;
    const pendingPack = pendingStoryPackRef.current;
    if (pid && pendingPack) {
      saveProjectStoryPack(pid, pendingPack);
      pendingStoryPackRef.current = null;
      setStoryPackVersion((v) => v + 1);
    }
  }, [ws.project?.projectId]);

  const handleStoryPackFile = async (file: File | null | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseYuncaiStoryPack(text);
      if (!parsed.ok) {
        setNotice(`导入设定包失败：${parsed.error}`);
        return;
      }
      const seed = buildWorkspaceSeedFromStoryPack(parsed.pack);
      pendingStoryPackRef.current = parsed.pack;
      const switched = await ws.createAndSwitch(seed.projectName);
      if (!switched) {
        pendingStoryPackRef.current = null;
        return;
      }
      await ws.updateMemory({
        styleDirectives: seed.styleDirectives,
        palette: seed.palette,
        bannedElements: seed.bannedElements,
      });
      if (seed.initialPrompt) ws.setPrompt(seed.initialPrompt);
      setNotice(seed.summary);
      setStoryPackOpen(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    } catch (cause) {
      pendingStoryPackRef.current = null;
      setNotice(`导入设定包失败：${String(cause)}`);
    }
  };
  const openWorkspaceModule = (moduleId: "canvas" | "video") => {
    // Route through the shell's existing section control so project-local state saves normally.
    const navigationItem = document.querySelector<HTMLButtonElement>(`[data-section="${moduleId}"]`);
    if (navigationItem) navigationItem.click();
    else setNotice(`暂时无法打开${moduleId === "canvas" ? "自由画布" : "视频工作台"}，请使用应用导航。`);
  };

  if (!ws.ready) return <div className="creative-loading" role="status">
    <span>{ws.projectError ? "暂时无法打开创作空间" : "正在准备你的创作空间…"}</span>{ws.projectError && <><p>{ws.projectError}</p>
      <button type="button" onClick={ws.retryProjectResolution}>重试打开</button></>}
  </div>;

  return <div className={`creative-workspace${completed.length === 0 ? " is-empty" : ""}`} data-workspace-page="r2">
    {(notice || ws.projectError || ws.saveError || ws.attachError || ws.attaching) && <div className="creative-notice" role="status">
      <span>{ws.attachError ?? ws.projectError ?? ws.saveError ?? (ws.attaching ? "正在保存当前项目并加载所选项目…" : notice)}</span>
      {ws.attachError && <button type="button" onClick={() => void ws.retryWorkspace()}>重试切换</button>}
      {!ws.attachError && ws.saveError && <button type="button" onClick={() => void ws.retryWorkspace()}>重试保存</button>}
      {notice && <button type="button" onClick={() => setNotice(null)} aria-label="关闭提示"><X size={16} /></button>}
    </div>}
    {ws.migrationNote && <div className="creative-notice"><span>{ws.migrationNote}</span><button onClick={ws.ackMigration} aria-label="关闭迁移说明"><X size={16} /></button></div>}
    <main className="creative-main" aria-label="图片创作工作区">
      <section className="creative-overview" aria-label="图片创作概览">
        <div className="creative-hero">
          <div className="creative-hero-tools">
            <WorkspaceTopBar projectName={ws.project?.name ?? "未命名创作"} saved={ws.saveError}
              activeCount={activeCount} exportTargetName={selectedItem ? fileNameOf(selectedItem.path) : null}
              onRename={(name) => void ws.rename(name)} onExport={() => selectedItem && void exportImage(selectedItem.path)} onRetrySave={() => void ws.retryWorkspace()}
              onOpenProjects={() => setProjectsOpen(true)} onImportStoryPack={() => storyPackInputRef.current?.click()} onOpenActivity={() => setPanel("activity")} />
            <input
              ref={storyPackInputRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                void handleStoryPackFile(file);
              }}
            />
          </div>
          <div className="creative-hero-content">
            <div className="creative-hero-copy">
              <span className="creative-hero-kicker">图片创作 · {ws.project?.name ?? "当前项目"}</span>
              <h1>欢迎来到云章</h1>
              <p>把灵感写下来，生成图片，再继续编辑和打磨。</p>
              <button type="button" className="creative-hero-cta" onClick={() => inputRef.current?.focus()}>开始创作 <ArrowUpRight size={16} /></button>
              {!inTauri && <span className="creative-hero-preview-note"><Monitor size={13} />浏览器预览 · 不会调用图片服务</span>}
            </div>
            <section className="creative-hero-stats" aria-label="当前项目创作数据">
              <div className="creative-hero-stats-heading"><span>当前项目</span><small>项目数据</small></div>
              <div className="creative-hero-stats-grid">
                <div><strong>{completed.length}</strong><span>已完成图片</span></div>
                <div><strong>{activeCount}</strong><span>进行中任务</span></div>
                <div><strong>{revisions.length}</strong><span>创作版本</span></div>
              </div>
            </section>
          </div>
        </div>
      </section>
      <WorkspaceEntryCards onStart={() => inputRef.current?.focus()} onEdit={() => void chooseImage()}
        onInspiration={() => setInspirationOpen(true)} onWorks={() => setWorksOpen(true)}
        onCanvas={() => openWorkspaceModule("canvas")} onVideo={() => openWorkspaceModule("video")} />
      <div className="creative-content-grid">
        <aside className="creative-task-column" aria-label="任务中心">
          {pending.length > 0 || ws.submitting ? <WorkspaceTaskQueue revisions={pending} submitting={ws.submitting} cancelRunning={ws.capabilities?.cancelRunning ?? false}
            onRetry={(id) => void ws.retry(id)} onResumeTracking={(id) => void ws.resumeTracking(id)}
            onCancel={(id, jobId) => void ws.cancel(id, jobId)} /> : <section className="creative-task-idle">
              <div><span className="creative-task-idle-mark" aria-hidden="true" /><div><h2>任务中心</h2><p>当前没有进行中的任务</p></div></div>
              <button type="button" onClick={() => setPanel("activity")}>查看任务记录 <ArrowUpRight size={14} /></button>
            </section>}
        </aside>
        <section className="creative-studio-column" aria-label="创作工作室">
          <div className="creative-studio-heading"><div><span>IMAGE STUDIO</span><h2>创作工作室</h2></div><span>{completed.length ? `${completed.length} 张作品` : "作品将在这里展示"}</span></div>
          {completed.length === 0 && view !== "compare" ? <WorkspaceEmptyState
            onPickPrompt={(text) => { if (text) fillDraft(text); inputRef.current?.focus(); }} /> :
            <WorkspaceResultsStage items={completed} selectedKey={selectedItem?.key ?? null} compareKeys={visibleCompareKeys} view={view}
              onSelect={setSelected} onToggleCompare={toggleCompare} onContinueEdit={continueEdit}
              onExport={(item) => void exportImage(item.path)} onReusePrompt={(item) => fillDraft(item.prompt)} onViewChange={changeView} />}
        </section>
        <aside className="creative-side-rail" aria-label="助手与系统状态">
          <section className="creative-assistant-card" aria-labelledby="creative-assistant-title">
            <div className="creative-side-heading"><span className="creative-assistant-avatar"><img src="/branding/mascot-yunzhang-v1.webp" alt="云章助手" /></span><div><span>云章 · 创作辅助</span><h2 id="creative-assistant-title">流程助理</h2></div></div>
            <p>需要整理创作步骤或继续梳理想法时，可以打开流程助理。</p>
            <button type="button" onClick={openAssistant}>打开流程助理 <ArrowUpRight size={14} /></button>
          </section>
          {activeStoryPack && (
            <section className="creative-assistant-card" aria-label="已导入剧本设定包">
              <div className="creative-side-heading">
                <div>
                  <span>STORY PACK</span>
                  <h2>{activeStoryPack.project.title}</h2>
                </div>
              </div>
              <p>
                {activeStoryPack.chapters.length} 章细纲 · {activeStoryPack.characters.length} 个角色 · {activeStoryPack.storyboardPrompts.length} 条分镜
              </p>
              <button type="button" onClick={() => setStoryPackOpen(true)}>
                打开设定包剧本 <ArrowUpRight size={14} />
              </button>
            </section>
          )}
          <section className="creative-system-card" aria-labelledby="creative-system-title">
            <div className="creative-side-heading"><span className="creative-side-icon is-status" aria-hidden="true"><Check size={15} /></span><div><span>WORKSPACE STATUS</span><h2 id="creative-system-title">系统状态</h2></div><span className={`creative-system-badge ${providerStatusClass}`}><i />{providerStatus}</span></div>
            <dl className="creative-system-list">
              <div><dt>图片服务</dt><dd title={providerLabel}>{providerLabel}</dd></div>
              <div><dt>工作区保存</dt><dd>{saveStatus}</dd></div>
              <div><dt>运行任务</dt><dd>{activeCount ? `${activeCount} 项进行中` : pending.length ? `${pending.length} 项需处理` : "当前空闲"}</dd></div>
              <div><dt>已完成作品</dt><dd>{completed.length} 张</dd></div>
            </dl>
            <button type="button" onClick={() => setPanel("activity")}>查看任务与版本 <ArrowUpRight size={14} /></button>
          </section>
        </aside>
      </div>
    </main>
    <div className="creative-composer-dock">
      <WorkspaceComposer prompt={ws.draft.prompt} onPrompt={ws.setPrompt} params={ws.draft.params} onParams={ws.setParams}
        refs={ws.draft.refs} maxRefs={ws.maxRefs} onRemoveRef={ws.removeRef} onPickImage={() => void chooseImage()}
        onOpenPrompts={() => setInspirationOpen(true)} onOpenWorks={() => setWorksOpen(true)} onClearRefs={ws.clearRefs}
        busy={busy} submitting={ws.submitting} editParentLabel={parentOrdinal ? `第 ${parentOrdinal} 版` : null}
        providerLabel={providerLabel} intent={ws.intent} maxCount={ws.maxCount}
        onSend={submit} inputRef={inputRef} projectSwitching={ws.attaching || !ws.attached}
        expanded={composerExpanded} onExpandedChange={setComposerExpanded}
        onPlan={() => void ws.runPlanner()} planning={ws.planning} brief={ws.brief}
        autoCritique={ws.autoCritique} onAutoCritiqueChange={ws.setAutoCritique}
        routeReason={ws.routeDecision.reason}
        onOpenMemory={() => setMemoryOpen(true)}
        memoryActive={Boolean(ws.memory?.styleDirectives.trim() || ws.memory?.palette.length || ws.memory?.bannedElements.trim())} />
      <div className="creative-dock-caption"><span><Check size={12} />草稿随项目保留</span>
        {onOpenSettings && <button onClick={onOpenSettings}>更换模型或连接服务<ArrowUpRight size={12} /></button>}</div>
    </div>
    <WorkspaceProjectSwitcher open={projectsOpen} onOpenChange={setProjectsOpen} projects={ws.allProjects}
      currentId={ws.project?.projectId ?? null} onRefresh={ws.refreshProjects} onSwitch={ws.switchProject} onCreate={ws.createAndSwitch}
      attachError={ws.attachError} onRetry={ws.retryWorkspace} />
    <WorkspaceStoryPackDialog
      open={storyPackOpen}
      onOpenChange={setStoryPackOpen}
      pack={activeStoryPack}
      onApplyPrompt={(prompt, label) => {
        ws.setPrompt(prompt);
        setNotice(`已填入「${label}」提示词，可直接生成。`);
        requestAnimationFrame(() => inputRef.current?.focus());
      }}
      onCopyText={(text, label) => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => setNotice(`已复制${label}。`))
          .catch(() => setNotice("复制失败，请检查剪贴板权限。"));
      }}
    />
    <Dialog open={memoryOpen} onOpenChange={setMemoryOpen}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>项目创作记忆</DialogTitle>
          <DialogDescription>以下风格与约束会自动注入本项目后续的每次生图。</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">风格与视觉基调</span>
            <input
              type="text"
              className="w-full rounded-md border border-border bg-background px-3 py-1.5"
              placeholder="如：极简现代、暖纸灰底色、几何无衬线感"
              value={ws.memory?.styleDirectives ?? ""}
              onChange={(e) => void ws.updateMemory({ styleDirectives: e.target.value })}
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">主色 / 辅色（逗号分隔 Hex）</span>
            <input
              type="text"
              className="w-full rounded-md border border-border bg-background px-3 py-1.5"
              placeholder="#E6E3DC, #171B1F, #F05A36"
              value={(ws.memory?.palette ?? []).join(", ")}
              onChange={(e) =>
                void ws.updateMemory({
                  palette: e.target.value
                    .split(/[,，]/)
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">固定禁用元素（负向约束）</span>
            <input
              type="text"
              className="w-full rounded-md border border-border bg-background px-3 py-1.5"
              placeholder="如：禁止霓虹渐变、禁止多余水印文字"
              value={ws.memory?.bannedElements ?? ""}
              onChange={(e) => void ws.updateMemory({ bannedElements: e.target.value })}
            />
          </label>
        </div>
      </DialogContent>
    </Dialog>
    <PromptDrawer open={inspirationOpen} onOpenChange={setInspirationOpen} onPick={fillDraft} />
    <WorkspaceWorksDrawer open={worksOpen} onOpenChange={setWorksOpen} onUseAsReference={(path) => {
      ws.addRefs([refFromPath(path)]); setWorksOpen(false); inputRef.current?.focus();
    }} />
    <Dialog open={panel !== null} onOpenChange={(open) => !open && setPanel(null)}>
      <DialogContent className="creative-history-dialog creative-workspace-dialog sm:max-w-[760px]">
        <DialogHeader><DialogTitle>项目记录</DialogTitle>
          <DialogDescription>{panel === "versions" ? "查看创作版本和结果。选择作品只改变预览，不会自动设为修改对象。" : "查看任务状态。继续跟踪不会重新下单；重新生成可能产生新的费用。"}</DialogDescription></DialogHeader>
        <div className="creative-history-tabs" role="group" aria-label="项目记录类型">
          <button type="button" aria-pressed={panel === "activity"} onClick={() => setPanel("activity")}>任务状态</button>
          <button type="button" aria-pressed={panel === "versions"} onClick={() => setPanel("versions")}>创作版本 <span>{revisions.length}</span></button>
        </div>
        <div className="creative-history-content">
          {revisions.length === 0 ? <p className="creative-history-empty">还没有创作记录。写下一句描述，开始你的第一张作品。</p> : panel === "versions" ?
            <WorkspaceVersionsPanel revisions={revisions} selectedKey={selectedItem?.key ?? null} onSelect={(revisionId, jobId) => {
              setSelected(keyOf(revisionId, jobId)); setView("single"); setPanel(null);
            }} /> : [...revisions].reverse().map((revision) => <WorkspaceRevisionCard key={revision.id} revision={revision}
              selectedJob={selectedItem?.key ?? null} compareKeys={visibleCompareKeys} cancelRunning={ws.capabilities?.cancelRunning ?? false}
              onSelectJob={({ revisionId, jobId }) => { setSelected(keyOf(revisionId, jobId)); setView("single"); setPanel(null); }}
              onToggleCompare={({ revisionId, jobId }) => toggleCompare(keyOf(revisionId, jobId))}
              onContinueEdit={(path, revisionId) => { ws.continueEdit(path, revisionId); setPanel(null); }} onExport={(path) => void exportImage(path)}
              onRetry={(id) => void ws.retry(id)} onResumeTracking={(id) => void ws.resumeTracking(id)} onCancel={(id, jobId) => void ws.cancel(id, jobId)} />)}
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={pendingFill !== null} onOpenChange={(open) => !open && setPendingFill(null)}>
      <DialogContent className="creative-workspace-dialog sm:max-w-[440px]" data-fill-choice="r3">
        <DialogHeader><DialogTitle>怎样使用这段灵感？</DialogTitle><DialogDescription>输入框里已有内容。选择追加或替换，参考图片会继续保留。</DialogDescription></DialogHeader>
        <div className="creative-fill-actions">
          <button onClick={() => setPendingFill(null)}>保留原稿</button>
          <button onClick={() => { ws.setPrompt(`${ws.draft.prompt.trimEnd()}\n${pendingFill ?? ""}`); setPendingFill(null); inputRef.current?.focus(); }}>追加描述</button>
          <button className="creative-button-primary" data-field="workspace-fill-replace" onClick={() => {
            ws.setPrompt(pendingFill ?? ""); setPendingFill(null); inputRef.current?.focus();
          }}>替换描述</button>
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}
