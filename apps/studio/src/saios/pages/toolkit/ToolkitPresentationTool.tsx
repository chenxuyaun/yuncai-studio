import { useEffect, useRef, useState } from "react";
import { ArrowRight, Download, FileImage, Presentation } from "lucide-react";
import { loadExportImage } from "../../../core/export/export-engine";
import { createProject, listProjects, type ProjectManifest } from "../../../lib/workspace/project.model";
import {
  makeWorkKey,
  readWorkArchiveMap,
  readWorkUnarchiveSet,
  saveWorkProjectLink,
} from "../../../core/works/project-work.model";
import { creativeRuntime } from "../../../runtime/contracts/creative-runtime";
import { downloadBlob, saiosAssetUrl } from "../../saios-api";
import {
  planPresentation, presentationOutlineSchema, presentationSchema, writePresentationContent,
} from "./toolkit-creative";
import { buildNativePresentation } from "./toolkit-pptx";
import {
  addPptRevision,
  buildPptRecoveryDump,
  deletePptProject,
  emptyPptDraft,
  getPptProject,
  listPptProjects,
  newPptDraftId,
  PPT_BRIEF_LIMIT,
  PPT_PROJECTS_LIMIT,
  PPT_REVISIONS_LIMIT,
  readActivePptProject,
  readPptStore,
  savePptDraft,
  setActivePptProject,
  upsertPptProject,
  type PptProject,
  type PptWriteResult,
} from "./toolkit-storage";
import {
  RECIPE_DRAFT_STATUS_LABELS,
  resolveRecipeDraft,
  updateRecipeDraft,
  type RecipeDraft,
} from "./workshop/workshop-drafts";
import {
  resolveWorkshopRecipe,
  resolveWorkshopTool,
  type WorkshopTool,
} from "./workshop/workshop-catalog";

const BRIEF_LIMIT = PPT_BRIEF_LIMIT;
const CHOICE_NEW = "__new__";

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("无法读取配图。"));
    reader.onerror = () => reject(reader.error || new Error("无法读取配图。"));
    reader.readAsDataURL(blob);
  });
}

async function readPresentationImage(path: string) {
  const image = await loadExportImage(saiosAssetUrl(path));
  if (!image || !image.naturalWidth || !image.naturalHeight) throw new Error("无法读取已保存的配图，请重新添加。");
  const ratio = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前窗口无法处理 PPT 配图。");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { data: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height };
}

export function ToolkitPresentationTool({ initialBrief, recipeDraftId, pptProjectId, chainOpen }: {
  initialBrief?: string;
  recipeDraftId?: string;
  /** 从统一作品列表重开指定演示工程。 */
  pptProjectId?: string;
  chainOpen?: (tool: WorkshopTool, prefill?: string) => void;
}) {
  const [recipeDraft, setRecipeDraft] = useState<RecipeDraft | undefined>(() =>
    recipeDraftId ? resolveRecipeDraft(recipeDraftId) : undefined);
  const recipe = recipeDraft ? resolveWorkshopRecipe(recipeDraft.recipeId) : undefined;
  const [project, setProject] = useState<PptProject>(() => {
    const stored = pptProjectId ? getPptProject(pptProjectId) : readActivePptProject();
    const now = Date.now();
    const draft: PptProject = stored
      ? { ...stored }
      : { ...emptyPptDraft(), draftId: newPptDraftId(now), createdAt: now, updatedAt: now, revisions: [] };
    // 作品列表的归属覆盖（未归档墓碑 / 显式归档）优先于工程自身的 projectId：
    // 否则首页解除归档后，重新打开 PPT 会看到旧项目并把用户带回原项目。
    const workKey = makeWorkKey("presentation", draft.draftId);
    const explicitlyUnarchived = readWorkUnarchiveSet().has(workKey);
    const overlayProjectId = explicitlyUnarchived ? null : readWorkArchiveMap()[workKey];
    const base: PptProject = overlayProjectId === undefined
      ? draft
      : { ...draft, projectId: overlayProjectId };
    const brief = initialBrief ?? (recipeDraftId ? resolveRecipeDraft(recipeDraftId)?.prefill.brief : undefined);
    // 预填只创建新草稿：已有大纲或逐页稿的进行中草稿不被覆盖。
    if (brief && !base.outline && !base.deck && !base.brief.trim()) {
      return { ...base, brief: brief.slice(0, BRIEF_LIMIT) };
    }
    return base;
  });
  const [pptProjects, setPptProjects] = useState(() => listPptProjects());
  const [storeIssue, setStoreIssue] = useState(() => readPptStore().issue?.message ?? "");
  const [saveError, setSaveError] = useState("");
  // 仅用于决定「首次挂载是否跳过自动保存」：已落库的工程只读取，新草稿（含配方预填）要落库。
  const [initiallyPersisted] = useState(() => Boolean(getPptProject(project.draftId)));
  const [saveState, setSaveState] = useState<"idle" | "saved" | "error">(
    initiallyPersisted ? "saved" : "idle",
  );
  const skipFirstAutoSaveRef = useRef(initiallyPersisted);

  function refreshPptProjects() {
    const snapshot = readPptStore();
    setPptProjects(snapshot.projects);
    if (snapshot.issue) setStoreIssue(snapshot.issue.message);
  }
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [projects, setProjects] = useState<ProjectManifest[]>([]);
  const [projectChoice, setProjectChoice] = useState<string>(
    () => project.projectId ?? "",
  );
  const [newProjectName, setNewProjectName] = useState("");
  const { brief, count, outline, deck, draftId } = project;
  const currentSlide = deck?.slides[page];

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await listProjects();
        if (!cancelled) setProjects(list);
      } catch {
        // 项目列表读取失败时保留「未归档」与手输 ID 能力，草稿本身不受影响。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 自动保存：每次编辑都尝试落库并回读核验；失败时保留内存内容并提示重试。
  // 首次进入只读取、不写回：仅打开工程不应刷新 updatedAt，也不应凭空创建空工程。
  useEffect(() => {
    if (skipFirstAutoSaveRef.current) {
      skipFirstAutoSaveRef.current = false;
      return;
    }
    const result = savePptDraft(project);
    queueMicrotask(() => {
      if (result.ok) {
        setSaveState("saved");
        setSaveError("");
        if (result.issue?.message) setStoreIssue(result.issue.message);
      } else {
        setSaveState("error");
        setSaveError(result.error);
        if (result.issue?.message) setStoreIssue(result.issue.message);
      }
    });
  }, [project]);

  /** 把真实写入结果同步到界面；返回是否成功，调用方据此决定要不要显示成功文案。 */
  function reportWrite(result: PptWriteResult, successMessage?: string): boolean {
    if (!result.ok) {
      setSaveState("error");
      setSaveError(result.error);
      setStatus("");
      if (result.issue?.message) setStoreIssue(result.issue.message);
      return false;
    }
    setSaveState("saved");
    setSaveError("");
    if (result.issue?.message) setStoreIssue(result.issue.message);
    if (successMessage) setStatus(successMessage);
    return true;
  }

  function retrySave() {
    if (reportWrite(savePptDraft(project), "已重新保存到本地。")) {
      refreshPptProjects();
    }
  }

  /**
   * PPT 的归属同时写作品层（archive map / 未归档墓碑）与工程自身 projectId，
   * 保证「首页改归属」和「PPT 内改归属」看到同一结果。
   */
  async function persistProjectLink(projectId: string | null, draftId: string = project.draftId): Promise<boolean> {
    const result = await saveWorkProjectLink(makeWorkKey("presentation", draftId), projectId, "presentation");
    if (!result.persistedBackend && !result.persistedLocal) {
      setError(`归属没有保存：${result.error ?? "本地与后端都不可用"}。已保持上一次确认结果，可重试。`);
      return false;
    }
    if (!result.persistedBackend) {
      setSaveError(`归属已在本机保存，后端暂时不可用：${result.error ?? "后端恢复后可重试同步"}`);
    } else if (!result.persistedLocal) {
      setSaveError(`归属已写入后端，本机缓存失败：${result.error ?? "刷新后可能以本地缓存为准"}`);
    } else {
      setSaveError("");
    }
    return true;
  }

  function downloadRecovery() {
    const blob = new Blob([buildPptRecoveryDump()], { type: "application/json" });
    void downloadBlob(`云章-PPT-恢复-${new Date().toISOString().slice(0, 10)}.json`, blob)
      .then((savedPath) => {
        setStatus(savedPath
          ? `已导出恢复文件：${savedPath}`
          : "已导出本地工程库、活动指针与损坏备份的原始数据，可据此恢复或人工核对。");
      })
      .catch(() => setStatus("恢复文件已回退浏览器下载；如未出现请检查浏览器下载记录。"));
  }

  // 配方草稿绑定当前 PPT 草稿 ID（单份草稿阶段的重开锚点，Phase 5 多工程后由工程自身承载）。
  useEffect(() => {
    if (!recipeDraft?.id || recipeDraft.refs?.pptDraftId || !project.draftId) return;
    let cancelled = false;
    // 延迟到微任务写回，避免在 effect 内同步 setState。
    void Promise.resolve().then(() => {
      if (cancelled) return;
      const updated = updateRecipeDraft(recipeDraft.id, { refs: { pptDraftId: project.draftId } });
      if (!cancelled && updated) setRecipeDraft(updated);
    });
    return () => {
      cancelled = true;
    };
  }, [recipeDraft?.id, recipeDraft?.refs?.pptDraftId, project.draftId]);

  async function run(label: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setError("");
    setStatus("");
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy("");
    }
  }

  function updateSlide(update: Partial<NonNullable<typeof currentSlide>>) {
    setProject((value) => ({
      ...value,
      deck: value.deck ? {
        ...value.deck,
        slides: value.deck.slides.map((slide, index) => index === page ? { ...slide, ...update } : slide),
      } : null,
    }));
  }

  function updateBrief(nextBrief: string) {
    setProject((value) => ({ ...value, brief: nextBrief }));
  }

  // —— 多工程管理（Phase 5）：切换 / 新建 / 另存为 / 删除 / 版本 ——
  function switchPptProject(id: string) {
    if (id === project.draftId) return;
    const target = getPptProject(id);
    if (!target) {
      setError("要切换的演示工程不存在（可能已被删除），请刷新工程列表后重试。");
      return;
    }
    setProject(target);
    setProjectChoice(target.projectId ?? "");
    const pointer = setActivePptProject(id);
    if (!pointer.ok) setSaveError(pointer.error ?? "活动工程指针保存失败。");
    setStatus(`已切换到工程「${target.deck?.title || target.outline?.title || "未命名工程"}」。`);
  }

  function freshPptProject(): PptProject {
    const now = Date.now();
    return { ...emptyPptDraft(), draftId: newPptDraftId(now), createdAt: now, updatedAt: now, revisions: [] };
  }

  function createPptProject() {
    const fresh = freshPptProject();
    // 先真实落库再切换：达到容量上限时不会把界面留在一个从未保存的工程上。
    const saved = upsertPptProject(fresh);
    if (!reportWrite(saved, "已新建演示工程，归属默认未归档。")) return;
    setProject(saved.ok ? saved.project : fresh);
    setActivePptProject(fresh.draftId);
    setProjectChoice("");
    refreshPptProjects();
  }

  function copyPptProject() {
    const now = Date.now();
    const copy: PptProject = { ...project, draftId: newPptDraftId(now), createdAt: now, updatedAt: now, revisions: [] };
    const saved = upsertPptProject(copy);
    if (!reportWrite(saved, "已另存为新工程（副本），内容与当前一致，可继续修改或更改归属。")) return;
    setProject(saved.ok ? saved.project : copy);
    setActivePptProject(copy.draftId);
    void persistProjectLink(copy.projectId ?? null, copy.draftId);
    refreshPptProjects();
  }

  function removePptProject() {
    if (!window.confirm("删除这份演示工程？版本历史会一并删除。")) return;
    const removed = deletePptProject(project.draftId);
    if (!removed.ok) {
      setError(removed.error ?? "删除失败，工程保持原样。");
      return;
    }
    const snapshot = readPptStore();
    setPptProjects(snapshot.projects);
    if (snapshot.issue) setStoreIssue(snapshot.issue.message);
    const next = snapshot.projects[0];
    if (next) {
      setProject(next);
      setProjectChoice(next.projectId ?? "");
      setActivePptProject(next.draftId);
    } else {
      const fresh = freshPptProject();
      const saved = upsertPptProject(fresh);
      setProject(saved.ok ? saved.project : fresh);
      setProjectChoice("");
      setActivePptProject(fresh.draftId);
    }
    setStatus("已删除工程。");
  }

  function saveRevision(label: string) {
    const saved = upsertPptProject(project);
    if (!reportWrite(saved)) return;
    setProject(saved.ok ? saved.project : project);
    const updated = addPptRevision(project.draftId, label);
    if (!updated.ok) {
      setSaveError(updated.error);
      setSaveState("error");
      setStatus(`工程内容已保存，但版本「${label}」没有写入。`);
    } else {
      setProject(updated.project);
      const latestRev = updated.project.revisions.at(-1)?.rev;
      setStatus(`已保存版本${latestRev ? ` v${latestRev}` : ""}（${label}）。`);
    }
    refreshPptProjects();
  }

  function restoreRevision(rev: number) {
    const target = project.revisions.find((entry) => entry.rev === rev);
    if (!target) return;
    const restored: PptProject = { ...project, ...target.snapshot };
    const saved = upsertPptProject(restored);
    if (!saved.ok) {
      // 恢复内容留在内存里，明确标注尚未保存，避免看起来已经生效。
      setProject(restored);
      setSaveState("error");
      setSaveError(saved.error);
      setStatus(`已恢复到 v${rev}（${target.label}），但尚未写入本地；可重试保存或先导出备份。`);
      return;
    }
    setProject(saved.project);
    setActivePptProject(saved.project.draftId);
    setStatus(`已恢复到 v${rev}（${target.label}），继续编辑会自动保存为当前内容。`);
  }

  return (
    <section className="saios-panel" aria-labelledby="toolkit-pptx-title">
      <div>
        <h2 id="toolkit-pptx-title" className="saios-panel-title"><Presentation size={16} /> 制作客户 PPT</h2>
        <p className="saios-page-subtitle">客户需求 → 确认大纲 → 编辑逐页稿 → 导出 PPTX</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span>草稿归属：</span>
        <select
          className="saios-select min-w-0"
          aria-label="选择草稿归属项目"
          value={projectChoice}
          disabled={Boolean(busy)}
          onChange={(e) => {
            const value = e.target.value;
            const previous = projectChoice;
            setProjectChoice(value);
            if (value === CHOICE_NEW) return;
            setProject((current) => ({ ...current, projectId: value === "" ? null : value }));
            setNewProjectName("");
            void persistProjectLink(value === "" ? null : value).then((saved) => {
              if (saved) return;
              setProjectChoice(previous);
              setProject((current) => ({ ...current, projectId: previous === "" ? null : previous }));
            });
          }}
        >
          <option value="">未归档（独立草稿）</option>
          {projects.length > 0 && project.projectId && !projects.some((p) => p.projectId === project.projectId) && (
            <option value={project.projectId}>项目已删除，请重新选择</option>
          )}
          {projects.map((p) => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}
          <option value={CHOICE_NEW}>＋ 新建项目…</option>
        </select>
        {projectChoice === CHOICE_NEW && (
          <>
            <input
              className="saios-input"
              style={{ maxWidth: 200 }}
              value={newProjectName}
              maxLength={40}
              placeholder="新项目名称"
              onChange={(e) => setNewProjectName(e.target.value)}
            />
            <button
              type="button"
              className="saios-btn-ghost"
              disabled={!newProjectName.trim() || Boolean(busy)}
              onClick={() => void run("正在创建项目…", async () => {
                const created = await createProject(newProjectName.trim());
                setProjects((list) => [...list, created]);
                setProject((current) => ({ ...current, projectId: created.projectId }));
                setProjectChoice(created.projectId);
                setNewProjectName("");
                await persistProjectLink(created.projectId);
                setStatus(`已创建项目「${created.name}」，草稿归属该项目。`);
              })}
            >
              创建并归档
            </button>
          </>
        )}
        <span className="saios-page-subtitle">草稿 ID：{draftId ?? "未生成"}</span>
        {recipeDraft && recipe && (
          <span className="saios-page-subtitle">
            配方：{recipe.title} · 归属：{recipeDraft.projectId ? (projects.find((p) => p.projectId === recipeDraft.projectId)?.name ?? `项目 ${recipeDraft.projectId}`) : "未归档"} ·
            {" "}{RECIPE_DRAFT_STATUS_LABELS[recipeDraft.status]}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <span>工程：</span>
        <select
          className="saios-select min-w-0"
          style={{ maxWidth: 220 }}
          aria-label="切换演示工程"
          value={project.draftId}
          disabled={Boolean(busy)}
          onChange={(e) => switchPptProject(e.target.value)}
        >
          {[project, ...pptProjects.filter((entry) => entry.draftId !== project.draftId)].map((entry) => (
            <option key={entry.draftId} value={entry.draftId}>
              {entry.deck?.title || entry.outline?.title || entry.brief.trim().slice(0, 16) || "未命名工程"}
              {entry.draftId === project.draftId ? "（当前）" : ""}
            </option>
          ))}
        </select>
        <button type="button" className="saios-btn-ghost is-sm" disabled={Boolean(busy)} onClick={createPptProject}>
          新建工程
        </button>
        <button type="button" className="saios-btn-ghost is-sm" disabled={Boolean(busy)} onClick={copyPptProject}>
          另存为副本
        </button>
        <button
          type="button"
          className="saios-btn-ghost is-sm"
          style={{ color: "#f87171" }}
          disabled={Boolean(busy)}
          onClick={removePptProject}
        >
          删除工程
        </button>
        <button type="button" className="saios-btn-ghost is-sm" disabled={Boolean(busy)} onClick={() => saveRevision("手动保存")}>
          保存版本
        </button>
        <span className="saios-page-subtitle">版本 {project.revisions.length} · 导出文件为浏览器下载，可重复导出最新内容</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <span
          role="status"
          aria-live="polite"
          style={{ color: saveState === "error" ? "#f87171" : "var(--saios-muted)" }}
        >
          {saveState === "error" ? "未保存到本地" : saveState === "saved" ? "已保存到本地" : "等待首次保存"}
        </span>
        <span className="saios-page-subtitle">
          本地最多 {PPT_PROJECTS_LIMIT} 份工程 · 每份保留最近 {PPT_REVISIONS_LIMIT} 个版本
        </span>
        {saveState === "error" && (
          <button type="button" className="saios-btn-ghost is-sm" onClick={retrySave}>
            重试保存
          </button>
        )}
        {(Boolean(storeIssue) || Boolean(saveError)) && (
          <button type="button" className="saios-btn-ghost is-sm" onClick={downloadRecovery}>
            导出恢复文件
          </button>
        )}
      </div>
      {saveError && (
        <p role="alert" className="m-0 text-sm text-red-300">
          未保存：{saveError}
        </p>
      )}
      {storeIssue && <p role="status" className="saios-page-subtitle">{storeIssue}</p>}
      {project.revisions.length > 0 && (
        <details className="text-[12px]">
          <summary className="cursor-pointer">版本历史（最近 {project.revisions.length} 份，可恢复）</summary>
          <ul className="m-0 grid list-none gap-1 pl-0">
            {project.revisions.slice().reverse().map((revision) => (
              <li key={revision.rev} className="flex flex-wrap items-center gap-2">
                <span className="text-[var(--saios-muted)]">
                  v{revision.rev} · {revision.label} · {new Date(revision.at).toLocaleString("zh-CN")}
                </span>
                <button type="button" className="saios-btn-ghost is-sm" onClick={() => restoreRevision(revision.rev)}>
                  恢复
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <fieldset disabled={Boolean(busy)} className="m-0 grid min-w-0 gap-3 border-0 p-0">
        <label className="grid gap-1 text-sm">
          客户需求和资料
          <textarea
            className="saios-textarea"
            rows={4}
            value={brief}
            maxLength={BRIEF_LIMIT}
            placeholder="例如 给品牌客户做一份春季活动提案，受众是市场负责人，重点讲活动目标、方案和上线安排。"
            onChange={(e) => updateBrief(e.target.value)}
          />
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm">
            导入材料（TXT 或 Markdown）
            <input
              type="file"
              className="saios-input"
              accept=".txt,.md,text/plain,text/markdown"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void run("正在读取资料…", async () => {
                  const text = await file.text();
                  if (!text.trim() || text.length > BRIEF_LIMIT) throw new Error("请选一份非空、12,000 字符以内的文本资料。");
                  updateBrief(text);
                });
              }}
            />
          </label>
          <label className="grid gap-1 text-sm">
            页数
            <select className="saios-select" value={count} onChange={(e) => {
              const nextCount = Number(e.target.value);
              setProject((value) => ({ ...value, count: nextCount }));
            }}>
              {[4, 6, 8, 10, 12].map((n) => <option key={n} value={n}>{n} 页</option>)}
            </select>
          </label>
          <button
            type="button"
            className="saios-btn-primary"
            disabled={!brief.trim()}
            onClick={() => void run("正在整理逐页大纲…", async () => {
              const planned = await planPresentation(brief.trim(), count);
              const next: PptProject = { ...project, outline: planned, deck: null };
              // 先落库再快照，保证版本内容与工程一致；写入失败不谎报成功。
              const saved = upsertPptProject(next);
              if (!saved.ok) {
                setProject(next);
                reportWrite(saved);
                setStatus("大纲已在内存中生成，但未能保存到本地。可重试保存或先导出恢复文件，刷新前请勿关闭页面。");
                return;
              }
              const updated = addPptRevision(saved.project.draftId, "生成大纲");
              if (!updated.ok) {
                setProject(saved.project);
                setSaveState("error");
                setSaveError(updated.error);
                setStatus("大纲已保存，但版本快照写入失败；可重试保存版本。");
              } else {
                setProject(updated.project);
                setStatus("大纲已生成并保存，请检查每页的重点。");
              }
              setPage(0);
              refreshPptProjects();
            })}
          >
            生成逐页大纲
          </button>
        </div>
        {outline && (
          <div className="grid gap-3 rounded-lg border border-[var(--saios-line)] p-3">
            <h3 className="m-0 text-sm font-semibold">{outline.pages.length} 页大纲</h3>
            <label className="grid gap-1 text-[13px]">
              演示文稿名称
              <input className="saios-input" value={outline.title} maxLength={60} onChange={(e) => {
                const title = e.target.value;
                setProject((value) => ({ ...value, outline: { ...outline, title } }));
              }} />
            </label>
            <ol className="m-0 grid list-decimal gap-2 pl-5">
              {outline.pages.map((item, index) => (
                <li key={index}>
                  <div className="grid gap-2 md:grid-cols-[1fr_2fr]">
                    {(["title", "focus"] as const).map((field) => (
                      <input
                        key={field}
                        className="saios-input min-w-0"
                        aria-label={`第 ${index + 1} 页${field === "title" ? "标题" : "内容重点"}`}
                        maxLength={field === "title" ? 46 : 140}
                        value={item[field]}
                        onChange={(e) => {
                          const text = e.target.value;
                          const pages = outline.pages.map((entry, i) => i === index ? { ...entry, [field]: text } : entry);
                          setProject((value) => ({ ...value, outline: { ...outline, pages } }));
                        }}
                      />
                    ))}
                  </div>
                </li>
              ))}
            </ol>
            <button
              type="button"
              className="saios-btn-primary justify-self-start"
              disabled={!presentationOutlineSchema.safeParse(outline).success}
              onClick={() => void run("正在撰写逐页稿并检查页数、顺序和文字长度…", async () => {
                const planned = presentationOutlineSchema.parse(outline);
                const generated = await writePresentationContent(brief.trim(), planned);
                const next: PptProject = { ...project, deck: generated };
                const saved = upsertPptProject(next);
                if (!saved.ok) {
                  setProject(next);
                  reportWrite(saved);
                  setStatus(`已生成 ${generated.slides.length} 页逐页稿，但未能保存到本地。可重试保存或先导出恢复文件。`);
                  return;
                }
                const updated = addPptRevision(saved.project.draftId, "生成逐页稿");
                if (!updated.ok) {
                  setProject(saved.project);
                  setSaveState("error");
                  setSaveError(updated.error);
                  setStatus(`逐页稿已保存，但版本快照写入失败；可重试保存版本。`);
                } else {
                  setProject(updated.project);
                  setStatus(`已生成 ${generated.slides.length} 页并保存，页数与确认的大纲一致，可继续修改。`);
                }
                setPage(0);
                refreshPptProjects();
              })}
            >
              确认大纲并生成逐页稿
            </button>
          </div>
        )}
        {currentSlide && deck && (
          <div className="grid gap-3 rounded-lg border border-[var(--saios-line)] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="m-0 mr-auto text-sm font-semibold">编辑逐页稿</h3>
              <label className="flex items-center gap-2 text-[13px]">
                当前页
                <select className="saios-select" value={page} onChange={(e) => setPage(Number(e.target.value))}>
                  {deck.slides.map((slide, index) => <option key={index} value={index}>{index + 1}. {slide.title}</option>)}
                </select>
              </label>
            </div>
            <label className="grid gap-1 text-[13px]">
              本页标题
              <input className="saios-input" value={currentSlide.title} maxLength={46} onChange={(e) => updateSlide({ title: e.target.value })} />
            </label>
            <label className="grid gap-1 text-[13px]">
              本页正文（1–4 行，每行最多 90 字）
              <textarea
                className="saios-textarea"
                rows={4}
                maxLength={600}
                value={currentSlide.points.join("\n")}
                onChange={(e) => updateSlide({ points: e.target.value.split("\n") })}
              />
            </label>
            <div className="flex flex-wrap items-end gap-2">
              <label className="grid gap-1 text-[13px]">
                <span className="inline-flex items-center gap-1"><FileImage size={14} /> 添加本页配图（PNG/JPG）</span>
                <input type="file" className="saios-input" accept="image/png,image/jpeg" onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void run("正在保存配图…", async () => {
                    if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 8 * 1024 * 1024) {
                      throw new Error("请选择不超过 8 MB 的 PNG 或 JPG。");
                    }
                    const data = await readDataUrl(file);
                    const asset = await creativeRuntime.assets.importBase64(data.split(",")[1], file.name);
                    updateSlide({ imagePath: asset.filePath });
                  });
                }} />
              </label>
              {currentSlide.imagePath && <button type="button" className="saios-btn-ghost" onClick={() => updateSlide({ imagePath: undefined })}>移除配图</button>}
            </div>
            {currentSlide.imagePath && <img className="max-h-40 max-w-full rounded" src={saiosAssetUrl(currentSlide.imagePath)} alt={`第 ${page + 1} 页配图`} />}
            <button
              type="button"
              className="saios-btn-primary justify-self-start"
              disabled={!presentationSchema.safeParse(deck).success}
              onClick={() => void run("正在组装可编辑 PPTX…", async () => {
                const blob = await buildNativePresentation(deck, readPresentationImage);
                const savedPath = await downloadBlob(`${deck.title.replace(/[<>:"/\\|?*]/g, "_")}.pptx`, blob);
                setStatus(savedPath
                  ? `已导出 ${deck.slides.length} 页 PPTX：${savedPath}`
                  : `已生成并发起浏览器下载 ${deck.slides.length} 页 PPTX。`);
                if (recipeDraft) {
                  setRecipeDraft(updateRecipeDraft(recipeDraft.id, { status: "submitted" }) ?? recipeDraft);
                }
              })}
            >
              <Download size={15} /> 导出可编辑 PPTX
            </button>
            {chainOpen && deck && (
              <button
                type="button"
                className="saios-btn-ghost justify-self-start"
                onClick={() => {
                  const quoteTool = resolveWorkshopTool("quote");
                  if (quoteTool) chainOpen(quoteTool, deck.title);
                }}
              >
                下一步：用接单报价生成报价单 <ArrowRight size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </fieldset>
      {busy && <p role="status" className="saios-page-subtitle">{busy}</p>}
      {status && <p role="status" className="saios-page-subtitle">{status}</p>}
      {error && <p role="alert" className="m-0 text-sm text-red-300">{error}</p>}
    </section>
  );
}
