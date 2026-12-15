import { useEffect, useMemo, useState } from "react";
import { inspectImageFile } from "../../../lib/asset-upload";
import { Copy, Download, ExternalLink, Image, Languages, Sparkles, Wand2 } from "lucide-react";
import { makeWorkKey, saveWorkProjectLink } from "../../../core/works/project-work.model";
import { createProject, listProjects, type ProjectManifest } from "../../../lib/workspace/project.model";
import type { SubmitPayload } from "../../../lib/api-jobs";
import { critiqueGeneratedImage } from "../../../lib/workspace/planner.service";
import { navigateSaios, navigateWithContext, queryJobsByIds, saiosAssetUrl, saiosRpc } from "../../saios-api";
import { saveLayeredCover } from "./toolkit-cover";
import {
  COVER_RATIOS,
  coverPlanSchema,
  planCover,
  recommendComboUpdate,
  translateThemeEn,
  type CoverPlan,
} from "./toolkit-creative";
import { readHanddrawRun, saveHanddrawRun } from "./toolkit-storage";
import { resolveRecipeDraft, updateRecipeDraft, RECIPE_DRAFT_STATUS_LABELS, type RecipeDraft } from "./workshop/workshop-drafts";
import { resolveWorkshopRecipe } from "./workshop/workshop-catalog";
import { HANDRAW_SOURCE } from "./toolkit-model";
import { consumeHandrawArticleHandoff } from "./wechat-co-create";
import {
  composeHanddrawPrompts,
  FREE_LAYOUT_ID,
  HANDRAW_COLORS,
  HANDRAW_LAYOUTS,
  HANDRAW_RESOURCE_VERSION,
  HANDRAW_STYLES,
  HANDRAW_USAGE_LABELS,
  NATURAL_COLOR_ID,
  readHandrawCombos,
  saveHandrawCombo,
  deleteHandrawCombo,
  type HandrawCombo,
  type HandrawKind,
  type HandrawUsage,
} from "./handraw/handraw-resources";
import { HandrawResourceBrowser } from "./handraw/HandrawResourceBrowser";

const CHOICE_NEW = "__new__";
const CHOICE_UNARCHIVED = "unarchived";
const REF_LIMIT = 4;

const DEFAULT_DRAFT: CoverPlan = {
  headline: "",
  subtitle: "",
  scene: "",
  styleId: HANDRAW_STYLES[0]?.id ?? "",
  layoutId: "SC-001",
  colorId: NATURAL_COLOR_ID,
  ratio: "3:4",
  usage: "titled-cover",
};

interface JobView {
  id: string;
  message: string;
  done: boolean;
  resultPath?: string;
}

export function ToolkitHanddrawTool({ initialTheme, draftId }: { initialTheme?: string; draftId?: string }) {
  const [recipeDraft, setRecipeDraft] = useState<RecipeDraft | undefined>(() =>
    draftId ? resolveRecipeDraft(draftId) : undefined);
  const [articleHandoff] = useState(() => consumeHandrawArticleHandoff());
  const recipeTitle = recipeDraft ? resolveWorkshopRecipe(recipeDraft.recipeId)?.title : undefined;
  const [theme, setTheme] = useState(
    articleHandoff?.title ?? initialTheme ?? recipeDraft?.prefill.theme ?? "",
  );
  const [themeEn, setThemeEn] = useState("");
  const [translating, setTranslating] = useState(false);
  const [draft, setDraft] = useState<CoverPlan>(() => {
    if (articleHandoff) {
      const excerpt = articleHandoff.article
        .replace(/^#+.*$/gm, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 220);
      return {
        ...DEFAULT_DRAFT,
        headline: articleHandoff.title.slice(0, 28),
        scene: excerpt ? `${articleHandoff.title} —— ${excerpt}` : articleHandoff.title,
      };
    }
    const run = readHanddrawRun();
    if (run?.plan) return { ...DEFAULT_DRAFT, ...run.plan };
    return { ...DEFAULT_DRAFT, scene: initialTheme ?? "" };
  });
  /** 用户手动改过的字段：AI 只补未锁定的项。 */
  const [touched, setTouched] = useState<Set<keyof CoverPlan>>(() => new Set());
  const [planning, setPlanning] = useState(false);
  const [recommending, setRecommending] = useState(false);
  const [recommendation, setRecommendation] = useState<{ reason?: string; dropped: string[] } | null>(null);
  const [aiError, setAiError] = useState("");
  const [promptOverrides, setPromptOverrides] = useState<{ zh: string | null; en: string | null }>({ zh: null, en: null });
  const [copied, setCopied] = useState("");

  const [refs, setRefs] = useState<string[]>([]);
  const [uploadingRef, setUploadingRef] = useState(false);
  const [count, setCount] = useState(1);
  const [provider, setProvider] = useState("");

  const [combos, setCombos] = useState(() => readHandrawCombos());
  const [comboLabel, setComboLabel] = useState("");
  const [comboStatus, setComboStatus] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [review, setReview] = useState<{ id: string; text: string; fixScene?: string } | null>(null);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [run, setRun] = useState(() => readHanddrawRun());
  const [projects, setProjects] = useState<ProjectManifest[]>([]);
  const [projectsError, setProjectsError] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<"save" | "relink">("save");
  const [pickerChoice, setPickerChoice] = useState("");
  const [newProjectName, setNewProjectName] = useState("");

  const jobId = run?.id ?? "";
  const [jobView, setJobView] = useState<JobView | null>(null);
  const activeJob = jobView?.id === jobId ? jobView : null;
  const busy = planning || recommending || submitting || saving || reviewing || uploadingRef || Boolean(jobId && !activeJob?.done);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const capabilities = await saiosRpc<{ provider: string }>("job_capabilities");
        if (!cancelled) setProvider(capabilities.provider);
      } catch {
        if (!cancelled) setProvider("");
      }
      try {
        const list = await listProjects();
        if (!cancelled) setProjects(list);
      } catch {
        if (!cancelled) setProjectsError("项目列表读取失败，可稍后在首页作品列表中归档。");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!jobId) return;
    const poll: { active: boolean; timer?: number } = { active: true };

    async function refresh() {
      let result: JobView;
      try {
        const job = (await queryJobsByIds([jobId])).get(jobId);
        if (!job) {
          result = { id: jobId, message: "找不到该任务的记录，可重试生成。", done: true };
        } else if (job.status === "完成") {
          const path = job.resultPath;
          const exists = path && (await saiosRpc<boolean[]>("path_exists", { paths: [path] }))[0];
          result = exists
            ? { id: jobId, message: "图片已保存", done: true, resultPath: path }
            : { id: jobId, message: "任务已完成，但生成的图片文件当前不可用，可重试生成。", done: true };
        } else {
          result = {
            id: jobId,
            message: job.message || job.status,
            done: job.status === "失败" || job.status === "已取消",
          };
        }
      } catch {
        result = { id: jobId, message: "暂时无法查询任务，正在重试。", done: false };
      }
      if (!poll.active) return;
      setJobView(result);
      if (!result.done) poll.timer = window.setTimeout(refresh, 1500);
    }

    void refresh();
    return () => {
      poll.active = false;
      window.clearTimeout(poll.timer);
    };
  }, [jobId]);

  const composed = useMemo(() => {
    try {
      return composeHanddrawPrompts({
        themeZh: draft.scene,
        themeEn: themeEn || undefined,
        styleId: draft.styleId,
        layoutId: draft.layoutId,
        colorId: draft.colorId,
        usage: draft.usage,
      });
    } catch {
      return { promptZh: "", promptEn: "", warnings: [] as string[] };
    }
  }, [draft.scene, draft.styleId, draft.layoutId, draft.colorId, draft.usage, themeEn]);

  // 参数变化后提示词回到组合结果；手工编辑只对当前这份草稿生效（下一份草稿重新组合）。
  useEffect(() => {
    setPromptOverrides({ zh: null, en: null });
  }, [composed.promptZh]);

  const prompts = {
    zh: promptOverrides.zh ?? composed.promptZh,
    en: promptOverrides.en ?? composed.promptEn,
    warnings: composed.warnings,
  };

  const normalizedPlan = coverPlanSchema.safeParse(draft);
  const resultReady = Boolean(activeJob?.done && activeJob?.resultPath);
  // 任务失败/记录丢失/产物不可用才允许重新生成；有产物时重试只走保存，不会重复生图。
  const generationFailed = Boolean(activeJob?.done && !activeJob?.resultPath);
  const planChanged = Boolean(
    run?.plan && normalizedPlan.success && JSON.stringify(normalizedPlan.data) !== JSON.stringify(run.plan),
  );
  const canGenerate = normalizedPlan.success && Boolean(prompts.zh) && (!run || generationFailed || planChanged);

  function updateDraft(patch: Partial<CoverPlan>) {
    setDraft((current) => ({ ...current, ...patch }));
    setTouched((current) => new Set([...current, ...(Object.keys(patch) as (keyof CoverPlan)[])]));
  }

  function clearComboField(field: "styleId" | "layoutId" | "colorId") {
    updateDraft({ [field]: "" } as Partial<CoverPlan>);
  }

  function applyResource(kind: HandrawKind, id: string) {
    if (kind === "style") updateDraft({ styleId: id });
    else if (kind === "layout") updateDraft({ layoutId: id });
    else updateDraft({ colorId: id });
    setComboStatus(`已应用${kind === "style" ? "画风" : kind === "layout" ? "图型" : "配色"} ${id}`);
  }

  async function copyPrompt(text: string, which: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      window.setTimeout(() => setCopied(""), 1500);
    } catch {
      setCopied("");
    }
  }

  async function createPlan() {
    const goal = theme.trim() || draft.scene.trim();
    if (!goal || busy) return;
    setPlanning(true);
    setAiError("");
    try {
      const locked = Object.fromEntries(
        [...touched].map((field) => [field, draft[field]]).filter(([, value]) => value !== undefined),
      ) as Partial<CoverPlan>;
      setDraft(await planCover(goal, { current: draft, locked }));
      setRecommendation(null);
    } catch (cause) {
      setAiError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPlanning(false);
    }
  }

  async function recommendPicks() {
    const goal = theme.trim() || draft.scene.trim();
    if (!goal || busy) return;
    setRecommending(true);
    setAiError("");
    try {
      const result = await recommendComboUpdate(goal, {
        styleId: draft.styleId, layoutId: draft.layoutId, colorId: draft.colorId,
      });
      const patch: Partial<CoverPlan> = {};
      // 用户手动改过的维度不再覆盖（touched 且非空视为锁定）。
      if (result.picks.styleId && !(touched.has("styleId") && draft.styleId)) patch.styleId = result.picks.styleId;
      if (result.picks.layoutId && !(touched.has("layoutId") && draft.layoutId)) patch.layoutId = result.picks.layoutId;
      if (result.picks.colorId && !(touched.has("colorId") && draft.colorId)) patch.colorId = result.picks.colorId;
      if (Object.keys(patch).length > 0) updateDraft(patch);
      setRecommendation({ reason: result.reason, dropped: result.dropped });
    } catch (cause) {
      // 离线/失败：保留当前选择，只提示。
      setAiError(cause instanceof Error ? cause.message : String(cause));
      setRecommendation(null);
    } finally {
      setRecommending(false);
    }
  }

  async function translateTheme() {
    const source = theme.trim() || draft.scene.trim();
    if (!source || busy) return;
    setTranslating(true);
    setAiError("");
    try {
      setThemeEn(await translateThemeEn(source));
    } catch (cause) {
      // 翻译不可用：英文提示词保持「中文原文」标记，可手工补充或重试。
      setAiError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setTranslating(false);
    }
  }

  async function uploadRefFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploadingRef(true);
    setError("");
    try {
      const remaining = Math.max(0, REF_LIMIT - refs.length);
      if (remaining === 0) {
        setError(`参考图最多 ${REF_LIMIT} 张，请先移除一张。`);
        return;
      }
      for (const file of Array.from(files).slice(0, remaining)) {
        const inspection = await inspectImageFile(file);
        if (!inspection.ok) throw new Error(inspection.error);
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error(`读取本地图片失败：${file.name}`));
          reader.readAsDataURL(file);
        });
        const savedPath = await saiosRpc<string>("upload_image_base64", { dataBase64: dataUrl, prefix: "ref" });
        setRefs((current) => [...current, savedPath]);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setUploadingRef(false);
    }
  }

  async function generate() {
    if (!canGenerate || !normalizedPlan.success || busy) return;
    setSubmitting(true);
    setError("");
    try {
      const payload: SubmitPayload = {
        prompt: prompts.zh,
        ratio: normalizedPlan.data.ratio,
        longEdge: 1024,
        count,
        sourceImages: refs.length > 0 ? refs : null,
      };
      const result = await saiosRpc<{ ids: string[]; items?: { error: string | null }[]; message?: string }>(
        "submit_job", { payload },
      );
      const id = result.ids?.[0];
      if (!id) throw new Error(result.items?.[0]?.error || result.message || "生图任务未能创建");
      const nextRun = {
        id,
        demo: provider === "demo",
        plan: normalizedPlan.data,
        prompts: { zh: prompts.zh, en: prompts.en },
        count,
        resourceVersion: HANDRAW_RESOURCE_VERSION,
        model: provider || undefined,
        themeEn: themeEn || undefined,
      };
      setRun(nextRun);
      saveHanddrawRun(nextRun);
      // 配方草稿回填任务锚点（按 ID 贯穿到重开）。
      if (recipeDraft) {
        setRecipeDraft(updateRecipeDraft(recipeDraft.id, { status: "submitted", refs: { taskId: id } }) ?? recipeDraft);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSubmitting(false);
    }
  }

  async function checkImage() {
    const imagePath = activeJob?.resultPath;
    if (!run?.plan || !imagePath || run.demo || busy) return;
    setReviewing(true);
    try {
      const result = await critiqueGeneratedImage({
        imagePath,
        goal: `${run.plan.scene}。检查画面上部是否留有标题空间，底图是否包含意外文字。`,
      });
      const text = result.critique
        ? result.critique.issues.join("；") || (result.critique.passed ? "视觉复核通过。" : "建议检查主体和标题留白。")
        : result.error || "无法完成视觉复核。";
      const fixScene = result.critique?.passed === false ? result.critique.fixPrompt?.trim() : undefined;
      setReview({ id: run.id, text, fixScene: fixScene && fixScene.length <= 640 ? fixScene : undefined });
    } finally {
      setReviewing(false);
    }
  }

  function openSavePicker(mode: "save" | "relink") {
    setPickerMode(mode);
    setPickerChoice(mode === "relink" ? (run?.projectId ?? CHOICE_UNARCHIVED) : "");
    setNewProjectName("");
    setSaveError("");
    setPickerOpen(true);
  }

  async function resolveChoiceProject(): Promise<string | null | "invalid"> {
    if (pickerChoice === CHOICE_UNARCHIVED) return null;
    if (pickerChoice === CHOICE_NEW) {
      const name = newProjectName.trim();
      if (!name) return "invalid";
      const created = await createProject(name);
      setProjects((list) => [...list, created]);
      return created.projectId;
    }
    return pickerChoice || "invalid";
  }

  async function confirmSave() {
    if (!run?.plan || !activeJob?.resultPath || busy) return;
    setSaving(true);
    setSaveError("");
    try {
      const chosen = await resolveChoiceProject();
      if (chosen === "invalid") {
        setSaveError("请选择一个项目、新建项目，或选择「暂不归档」。");
        return;
      }
      const documentId = await saveLayeredCover(run.plan, activeJob.resultPath, run.id, {
        projectId: chosen,
        themeEn: run.themeEn,
      });
      // 归属写入跨媒介作品链接表（workKey 按任务 ID 固定，重试不会新增作品）。
      const link = await saveWorkProjectLink(makeWorkKey("image-studio", documentId), chosen, "image-studio");
      const nextRun = {
        ...run,
        documentId,
        projectId: chosen,
        linkError: link.persistedBackend ? undefined : (link.error ?? "项目关联写入未确认"),
      };
      setRun(nextRun);
      saveHanddrawRun(nextRun);
      // 配方草稿回填作品锚点并标记已归档。
      if (recipeDraft) {
        setRecipeDraft(updateRecipeDraft(recipeDraft.id, {
          status: "archived",
          refs: { workKey: makeWorkKey("image-studio", documentId) },
        }) ?? recipeDraft);
      }
      setPickerOpen(false);
    } catch (cause) {
      // 保存失败保留同一任务与快照：重试保存沿用同一结果，不会重新生图。
      setSaveError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  async function confirmRelink() {
    if (!run?.documentId || busy) return;
    setSaving(true);
    setSaveError("");
    try {
      const chosen = await resolveChoiceProject();
      if (chosen === "invalid") {
        setSaveError("请选择一个项目、新建项目，或选择「暂不归档」。");
        return;
      }
      const link = await saveWorkProjectLink(makeWorkKey("image-studio", run.documentId), chosen, "image-studio");
      const nextRun = {
        ...run,
        projectId: chosen,
        linkError: link.persistedBackend ? undefined : (link.error ?? "项目关联写入未确认"),
      };
      setRun(nextRun);
      saveHanddrawRun(nextRun);
      setPickerOpen(false);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  function saveCombo() {
    if (!normalizedPlan.success) return;
    const label = comboLabel.trim() || `${draft.usage === "illustration" ? "纯插画" : "封面"}组合 ${new Date().toLocaleDateString("zh-CN")}`;
    setCombos(saveHandrawCombo({
      label,
      styleId: draft.styleId,
      layoutId: draft.layoutId,
      colorId: draft.colorId,
      usage: draft.usage,
      ratio: draft.ratio,
    }));
    setComboLabel("");
    setComboStatus(`已保存组合「${label}」，可在下方一键应用。`);
  }

  function applyCombo(combo: HandrawCombo) {
    updateDraft({ styleId: combo.styleId, layoutId: combo.layoutId, colorId: combo.colorId, usage: combo.usage, ratio: combo.ratio });
    setComboStatus(`已应用组合「${combo.label}」`);
  }

  const projectName = (id: string | null | undefined) =>
    id ? projects.find((project) => project.projectId === id)?.name ?? `项目 ${id}` : "";

  const pickerValid = pickerChoice === CHOICE_UNARCHIVED ||
    (pickerChoice === CHOICE_NEW && Boolean(newProjectName.trim())) ||
    (pickerChoice !== "" && pickerChoice !== CHOICE_NEW && projects.some((project) => project.projectId === pickerChoice));

  const comboSelects: { label: string; field: "styleId" | "layoutId" | "colorId"; value: string; clearable: boolean; options: { id: string; label: string }[] }[] = [
    { label: "画风", field: "styleId", value: draft.styleId, clearable: true, options: HANDRAW_STYLES.map((style) => ({ id: style.id, label: `${style.id} ${style.enName}` })) },
    { label: "图型", field: "layoutId", value: draft.layoutId, clearable: true, options: [{ id: FREE_LAYOUT_ID, label: `${FREE_LAYOUT_ID} 自由插画（无固定版式）` }, ...HANDRAW_LAYOUTS.map((layout) => ({ id: layout.id, label: `${layout.id} ${layout.zhName}` }))] },
    { label: "配色", field: "colorId", value: draft.colorId, clearable: true, options: [{ id: NATURAL_COLOR_ID, label: `${NATURAL_COLOR_ID} 由主题决定` }, ...HANDRAW_COLORS.map((color) => ({ id: color.id, label: `${color.id} ${color.zhName}` }))] },
  ];

  return (
    <section className="saios-panel" aria-labelledby="toolkit-handdraw-title">
      <div>
        <h2 id="toolkit-handdraw-title" className="saios-panel-title">做手绘封面</h2>
        <p className="saios-page-subtitle">
          目标 → 资源组合（编号检索 / AI 推荐）→ 中英提示词 → 确认生成 → 选项目保存可编辑封面
        </p>
        {recipeDraft && (
          <p role="status" className="saios-page-subtitle">
            配方：{recipeTitle} · 归属：{recipeDraft.projectId ? projectName(recipeDraft.projectId) : "未归档"} ·
            {" "}{RECIPE_DRAFT_STATUS_LABELS[recipeDraft.status]}
            {recipeDraft.refs?.taskId ? ` · 任务 ${recipeDraft.refs.taskId}` : ""}
          </p>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-3">
          <label className="grid gap-1 text-[13px]">
            创作目标（AI 方案与推荐用）
            <textarea
              className="saios-textarea"
              rows={2}
              value={theme}
              disabled={busy}
              maxLength={1800}
              placeholder="例如 旧书交换日，两个人在窗边交换书本，上方留标题区"
              onChange={(e) => setTheme(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="saios-btn-primary" disabled={busy || !(theme.trim() || draft.scene.trim())} onClick={createPlan}>
              <Sparkles size={14} aria-hidden="true" /> {planning ? "正在策划…" : "AI 生成封面方案"}
            </button>
            <button type="button" className="saios-btn-ghost" disabled={busy || !(theme.trim() || draft.scene.trim())} onClick={recommendPicks}>
              <Wand2 size={14} aria-hidden="true" /> {recommending ? "正在推荐…" : "AI 推荐组合"}
            </button>
            <button type="button" className="saios-btn-ghost" disabled={busy || !(theme.trim() || draft.scene.trim())} onClick={translateTheme}>
              <Languages size={14} aria-hidden="true" /> {translating ? "正在翻译…" : "翻译英文主题"}
            </button>
          </div>
          {aiError && <p role="alert" className="m-0 text-[12px] text-red-300">{aiError}</p>}
          {recommendation && (
            <p role="status" className="m-0 text-[12px] text-[var(--saios-muted)]">
              {recommendation.reason ? `推荐理由：${recommendation.reason}` : "已按推荐更新未锁定的维度。"}
              {recommendation.dropped.length > 0 && ` 已丢弃目录外编号：${recommendation.dropped.join("、")}（保留当前选择）。`}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-[13px]">
              封面标题（文字保留为可编辑图层）
              <input className="saios-input" value={draft.headline} maxLength={36} disabled={busy}
                onChange={(e) => updateDraft({ headline: e.target.value })} />
            </label>
            <label className="grid gap-1 text-[13px]">
              副标题（选填）
              <input className="saios-input" value={draft.subtitle} maxLength={54} disabled={busy}
                onChange={(e) => updateDraft({ subtitle: e.target.value })} />
            </label>
          </div>
          <label className="grid gap-1 text-[13px]">
            底图描述（提示词的画面主题）
            <textarea className="saios-textarea" rows={2} value={draft.scene} maxLength={640} disabled={busy}
              onChange={(e) => updateDraft({ scene: e.target.value })} />
          </label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="grid gap-1 text-[13px]">
              用途
              <select className="saios-select min-w-0" value={draft.usage} disabled={busy}
                onChange={(e) => updateDraft({ usage: e.target.value as HandrawUsage })}>
                {(Object.keys(HANDRAW_USAGE_LABELS) as HandrawUsage[]).map((usage) => (
                  <option key={usage} value={usage}>{HANDRAW_USAGE_LABELS[usage]}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-[13px]">
              比例
              <select className="saios-select min-w-0" value={draft.ratio} disabled={busy}
                onChange={(e) => updateDraft({ ratio: e.target.value as CoverPlan["ratio"] })}>
                {COVER_RATIOS.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            {comboSelects.map(({ label, field, value, options }) => (
              <label className="grid gap-1 text-[13px]" key={field}>
                {label}
                <span className="flex min-w-0 gap-1">
                  <select
                    className="saios-select min-w-0"
                    value={value}
                    disabled={busy}
                    onChange={(e) => updateDraft({ [field]: e.target.value } as Partial<CoverPlan>)}
                  >
                    <option value="">未选择</option>
                    {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                  {value && (
                    <button type="button" className="saios-btn-ghost is-sm shrink-0" disabled={busy}
                      title="清除该项（提示词将省略这一段）" onClick={() => clearComboField(field)}>
                      清除
                    </button>
                  )}
                </span>
              </label>
            ))}
          </div>
          <div className="grid gap-1 text-[13px]">
            参考图（可选，最多 {REF_LIMIT} 张）
            {provider === "demo" ? (
              <p className="m-0 text-[12px] text-[var(--saios-muted)]">当前为演练通道（占位图），参考图不可用。</p>
            ) : (
              <span className="flex flex-wrap items-center gap-2">
                <input
                  type="file"
                  className="saios-input"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={busy || refs.length >= REF_LIMIT}
                  aria-label="添加参考图"
                  onChange={(e) => {
                    const files = e.target.files;
                    e.target.value = "";
                    void uploadRefFiles(files);
                  }}
                />
                {refs.map((path, index) => (
                  <span key={path} className="relative">
                    <img src={saiosAssetUrl(path)} alt={`参考图 ${index + 1}`} className="h-12 w-12 rounded border border-[var(--saios-line)] object-cover" />
                    <button
                      type="button"
                      className="absolute -right-1.5 -top-1.5 rounded-full border border-[var(--saios-line)] bg-black/70 px-1 text-[10px]"
                      aria-label={`移除参考图 ${index + 1}`}
                      onClick={() => setRefs((current) => current.filter((entry) => entry !== path))}
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </span>
            )}
          </div>
        </div>

        <div className="min-w-0">
          <HandrawResourceBrowser onApply={applyResource} />
        </div>
      </div>

      <details className="text-[13px]" open>
        <summary className="cursor-pointer font-semibold">提示词（中文 / 英文，可直接编辑，提交用当前内容）</summary>
        <div className="mt-2 grid gap-3 lg:grid-cols-2">
          {([
            ["zh", "中文提示词", prompts.zh],
            ["en", "英文提示词", prompts.en],
          ] as const).map(([lang, label, text]) => (
            <label className="grid gap-1 text-[13px]" key={lang}>
              <span className="flex items-center justify-between gap-2">
                {label}
                {promptOverrides[lang] !== null && <span className="text-[11px] text-amber-300">已手改（改参数后恢复组合结果）</span>}
                <button type="button" className="saios-btn-ghost is-sm" onClick={() => void copyPrompt(text, lang)}>
                  <Copy size={12} aria-hidden="true" /> {copied === lang ? "已复制" : "复制"}
                </button>
              </span>
              <textarea
                className="saios-textarea"
                rows={5}
                value={text}
                disabled={busy || !text}
                onChange={(e) => setPromptOverrides((current) => ({ ...current, [lang]: e.target.value }))}
              />
            </label>
          ))}
        </div>
        <label className="mt-2 grid gap-1 text-[13px]">
          英文主题（翻译失败时可手工补充；留空则英文提示词标注中文原文）
          <span className="flex flex-wrap gap-2">
            <input className="saios-input min-w-0 flex-1" value={themeEn} maxLength={600} disabled={busy}
              placeholder="例如 used-book swap day, two people exchanging books by a window"
              onChange={(e) => setThemeEn(e.target.value)} />
            <button type="button" className="saios-btn-ghost" disabled={busy || !(theme.trim() || draft.scene.trim())} onClick={translateTheme}>
              {translating ? "正在翻译…" : "重试翻译"}
            </button>
          </span>
        </label>
        {prompts.warnings.length > 0 && (
          <p role="status" className="m-0 mt-2 text-[12px] text-amber-300">{prompts.warnings.join(" ")}</p>
        )}
      </details>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12.5px] text-[var(--saios-muted)]">
          提交预览：模型 <b>{provider || "读取中"}</b> · 比例 <b>{draft.ratio}</b> · 张数
        </span>
        <select className="saios-select" style={{ width: 64 }} value={count} disabled={busy} aria-label="生成张数"
          onChange={(e) => setCount(Number(e.target.value))}>
          {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        {canGenerate && (
          <button type="button" className="saios-btn-primary" disabled={busy} onClick={generate}>
            <Image size={15} aria-hidden="true" /> {submitting ? "正在提交…" : run ? (generationFailed ? "重试生成" : "按新方案重新生成") : "确认提交生成"}
          </button>
        )}
        {jobId && !resultReady && !generationFailed && (
          <button type="button" className="saios-btn-ghost" onClick={() => navigateSaios("tasks")}>任务中心</button>
        )}
        <span className="flex flex-wrap items-center gap-2">
          <input className="saios-input" style={{ width: 150 }} value={comboLabel} maxLength={40} disabled={busy}
            placeholder="组合名称（选填）" aria-label="组合名称" onChange={(e) => setComboLabel(e.target.value)} />
          <button type="button" className="saios-btn-ghost" disabled={busy || !normalizedPlan.success} onClick={saveCombo}>
            保存组合
          </button>
        </span>
        <a className="saios-btn-ghost" href={HANDRAW_SOURCE} target="_blank" rel="noreferrer">
          画风与版式参考 · yang0 / handraw-style <ExternalLink size={13} aria-hidden="true" />
        </a>
      </div>
      {comboStatus && <p role="status" className="saios-page-subtitle">{comboStatus}</p>}
      {combos.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] text-[var(--saios-muted)]">已存组合：</span>
          {combos.slice(0, 6).map((combo) => (
            <span key={combo.id} className="flex items-center gap-1 rounded-full border border-[var(--saios-line)] px-2 py-0.5 text-[11.5px]">
              <button type="button" disabled={busy} onClick={() => applyCombo(combo)} title={`${combo.styleId || "无画风"} / ${combo.layoutId || "无图型"} / ${combo.colorId || "无配色"}`}>
                {combo.label}
              </button>
              <button type="button" aria-label={`删除组合 ${combo.label}`} className="text-[var(--saios-muted)]"
                onClick={() => setCombos(deleteHandrawCombo(combo.id))}>✕</button>
            </span>
          ))}
        </div>
      )}
      {error && <p role="alert" className="m-0 text-sm text-red-300">{error}</p>}
      {jobId && (
        <p role="status" className="saios-page-subtitle">
          {activeJob?.message ?? "正在查询生图任务…"}
          {run?.demo ? "（提交时使用演练通道，产物为占位图）" : ""}
        </p>
      )}
      {resultReady && activeJob?.resultPath && (
        <div className="grid justify-items-start gap-3">
          {run?.plan && (
            <div className="grid gap-1">
              <strong>{run.plan.headline}</strong>
              {run.plan.subtitle && <span className="saios-page-subtitle">{run.plan.subtitle}</span>}
            </div>
          )}
          <img
            className="max-h-96 max-w-full rounded-lg border border-[var(--saios-line)] object-contain"
            src={saiosAssetUrl(activeJob.resultPath)}
            alt="生成的手绘图"
          />
          <div className="flex flex-wrap gap-2">
            {run?.documentId ? (
              <>
                <button type="button" className="saios-btn-primary" onClick={() =>
                  navigateWithContext("image", { studioDocId: run.documentId })
                }>打开封面工程</button>
                {!pickerOpen && (
                  <button type="button" className="saios-btn-ghost" disabled={busy} onClick={() => openSavePicker("relink")}>
                    更改归属
                  </button>
                )}
              </>
            ) : run?.plan && !pickerOpen && (
              <button type="button" className="saios-btn-primary" disabled={busy} onClick={() => openSavePicker("save")}>
                保存为可编辑封面
              </button>
            )}
            {run?.plan && !run.demo && (
              <button type="button" className="saios-btn-ghost" disabled={busy} onClick={checkImage}>
                {reviewing ? "正在检查…" : "检查画面"}
              </button>
            )}
            <a
              href={saiosAssetUrl(activeJob.resultPath)}
              download={activeJob.resultPath.split(/[\\/]/).pop() || "手绘图"}
              className="saios-btn-ghost"
            >
              <Download size={15} aria-hidden="true" /> 下载图片
            </a>
            <button
              type="button"
              className="saios-btn-ghost"
              onClick={() => navigateWithContext("image", { sourceImagePath: activeJob.resultPath })}
            >
              在 AI 生图中继续修改
            </button>
          </div>
          {pickerOpen && run?.plan && (
            <fieldset disabled={saving} className="m-0 grid min-w-0 gap-2 rounded-lg border border-[var(--saios-line)] p-3">
              <legend className="px-1 text-sm font-semibold">
                {pickerMode === "save" ? "保存到哪个项目？" : "归档到哪个项目？"}
              </legend>
              <label className="grid gap-1 text-[13px]">
                项目
                <select
                  className="saios-select min-w-0"
                  value={pickerChoice}
                  onChange={(e) => setPickerChoice(e.target.value)}
                >
                  <option value="" disabled>请选择项目…</option>
                  <option value={CHOICE_UNARCHIVED}>暂不归档（未归档）</option>
                  {projects.map((project) => (
                    <option key={project.projectId} value={project.projectId}>{project.name}</option>
                  ))}
                  <option value={CHOICE_NEW}>＋ 新建项目…</option>
                </select>
              </label>
              {pickerChoice === CHOICE_NEW && (
                <label className="grid gap-1 text-[13px]">
                  新项目名称
                  <input
                    className="saios-input"
                    value={newProjectName}
                    maxLength={40}
                    aria-label="新项目名称"
                    placeholder="例如 客户 A 的封面合集"
                    onChange={(e) => setNewProjectName(e.target.value)}
                  />
                </label>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="saios-btn-primary"
                  disabled={!pickerValid || saving}
                  onClick={pickerMode === "save" ? confirmSave : confirmRelink}
                >
                  {saving ? "正在保存与核验…" : pickerMode === "save" ? "确认保存" : "确认归档"}
                </button>
                <button type="button" className="saios-btn-ghost" disabled={saving} onClick={() => setPickerOpen(false)}>
                  取消
                </button>
              </div>
              {projectsError && <p className="m-0 text-[12px] text-amber-300">{projectsError}</p>}
            </fieldset>
          )}
          {saveError && <p role="alert" className="m-0 text-sm text-red-300">{saveError}</p>}
          {run?.documentId && (
            <p role="status" className="saios-page-subtitle">
              已保存，可从图像工作室或首页作品列表继续编辑。
              归属：{run.projectId ? projectName(run.projectId) : "未归档"}
              {run.linkError ? "（项目关联未写入，可重试归档）" : ""}
              {run.resourceVersion ? ` · 资源版本 ${run.resourceVersion}` : ""}
            </p>
          )}
          {run?.documentId && run.linkError && !pickerOpen && (
            <button type="button" className="saios-btn-ghost" disabled={busy} onClick={() => openSavePicker("relink")}>
              重试归档
            </button>
          )}
          {review && review.id === run?.id && (
            <div className="grid justify-items-start gap-2">
              <p role="status" className="saios-page-subtitle">{review.text}</p>
              {review.fixScene && run.plan && (
                <button type="button" className="saios-btn-ghost" disabled={busy} onClick={() => {
                  if (run.plan && review.fixScene) updateDraft({ scene: review.fixScene });
                }}>将修改建议带入方案</button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
