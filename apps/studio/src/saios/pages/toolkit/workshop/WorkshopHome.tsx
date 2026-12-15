import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Bot,
  Brush,
  Calculator,
  Clapperboard,
  Coins,
  Database,
  Flame,
  History,
  Image,
  ListChecks,
  MessageSquare,
  Music2,
  PenLine,
  PenTool,
  Presentation,
  RefreshCw,
  Search,
  Sparkles,
  Trophy,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  filterWorksForBrowser,
  WORK_MEDIUM_LABELS,
  type CrossMediaWorkspaceSnapshot,
  type WorkItem,
  type WorkMedium,
} from "../../../../core/works/project-work.model";
import { loadCrossMediaWorkspace } from "../../../../core/works/work-adapters";
import { saiosAssetUrl, saiosRpc, type SystemMetrics } from "../../../saios-api";
import {
  clearToolUsage,
  formatTimeAgo,
  matchWorkshopIntent,
  readToolUsage,
  readWorkshopDrafts,
  searchWorkshopCatalog,
  WORKSHOP_CATEGORIES,
  WORKSHOP_CATEGORY_META,
  WORKSHOP_COST_LABELS,
  WORKSHOP_SCENE_CHIPS,
  WORKSHOP_PLANNED_TOOLS,
  WORKSHOP_RECIPES,
  WORKSHOP_TOOLS,
  type WorkshopCategoryId,
  type WorkshopIntentResult,
  type WorkshopRecipe,
  type WorkshopTool,
} from "./workshop-catalog";
import {
  createRecipeDraft,
  deleteRecipeDraft,
  listRecipeDrafts,
  RECIPE_DRAFT_STATUS_LABELS,
  type RecipeDraft,
} from "./workshop-drafts";
import { createProject, type ProjectManifest } from "../../../../lib/workspace/project.model";
import "./workshop.css";

const TOOL_ICONS: Record<string, typeof Image> = {
  "proposal-ppt": Presentation,
  "handdraw-cover": Brush,
  quote: Calculator,
  "image-gen": Image,
  comic: PenTool,
  novel: BookOpen,
  video: Clapperboard,
  music: Music2,
  "wechat-article": BookOpen,
  tasks: ListChecks,
};

const MEDIUM_ICONS: Record<WorkMedium, typeof Image> = {
  novel: BookOpen,
  "image-studio": Image,
  image: Image,
  "video-project": Clapperboard,
  video: Clapperboard,
  drawing: Brush,
  comic: PenTool,
  music: Music2,
  character: Bot,
  knowledge: Database,
  dialogue: MessageSquare,
  presentation: Presentation,
  "wechat-article": BookOpen,
};

function toolIcon(toolId: string) {
  return TOOL_ICONS[toolId] ?? Sparkles;
}

function mediumIcon(medium: WorkMedium) {
  return MEDIUM_ICONS[medium] ?? Sparkles;
}

const RECIPE_ART_TONES: Record<string, "ppt" | "image" | "efficiency"> = {
  "proposal-ppt": "ppt",
  "handdraw-cover": "image",
  quote: "efficiency",
};

export interface WorkshopHomeProps {
  /** 打开工具：toolkit-view 工具在页内切换并带入预填（可带配方草稿 ID）；page 工具由外层负责跳转。 */
  onOpenTool: (tool: WorkshopTool, prefill?: string, draftId?: string) => void;
  /** 从右栏/作品行继续一个真实作品（跨媒介作品列表的 resumeContext）。 */
  onResumeWork: (work: WorkItem) => void;
}

const CHOICE_NEW = "__new__";
const CHOICE_UNARCHIVED = "unarchived";

/** 配方预填字段：按工具的 prefillField 落到草稿记录。 */
function recipePrefill(recipe: WorkshopRecipe): RecipeDraft["prefill"] {
  const tool = WORKSHOP_TOOLS.find((item) => item.id === recipe.toolId);
  const value = recipe.templateInput;
  if (tool?.route.kind === "toolkit-view") {
    if (tool.route.prefillField === "theme") return { theme: value };
    if (tool.route.prefillField === "brief") return { brief: value };
    return { project: value };
  }
  return {};
}

export function WorkshopHome({ onOpenTool, onResumeWork }: WorkshopHomeProps) {
  const [snapshot, setSnapshot] = useState<CrossMediaWorkspaceSnapshot | null>(null);
  const [worksError, setWorksError] = useState(false);
  const [worksLoading, setWorksLoading] = useState(true);
  const [intentInput, setIntentInput] = useState("");
  const [intentResult, setIntentResult] = useState<WorkshopIntentResult | null>(null);
  const [usage, setUsage] = useState(() => readToolUsage());
  const [ops, setOps] = useState<{ provider: string; gatewayOnline: boolean; inferenceCalls: number } | null>(null);
  const [opsError, setOpsError] = useState(false);
  const [drafts] = useState(() => readWorkshopDrafts());
  const [recipeDrafts, setRecipeDrafts] = useState(() => listRecipeDrafts());
  const [applyRecipe, setApplyRecipe] = useState<WorkshopRecipe | null>(null);
  const [applyProjectChoice, setApplyProjectChoice] = useState("");
  const [applyNewProjectName, setApplyNewProjectName] = useState("");
  const [createdProjects, setCreatedProjects] = useState<ProjectManifest[]>([]);
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyError, setApplyError] = useState("");
  const [openCats, setOpenCats] = useState<WorkshopCategoryId[]>([]);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchActive, setSearchActive] = useState(0);
  const searchRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const refreshWorks = useCallback(async () => {
    try {
      const snap = await loadCrossMediaWorkspace();
      setSnapshot(snap);
      setWorksError(false);
    } catch {
      setWorksError(true);
    } finally {
      setWorksLoading(false);
    }
  }, []);

  const refreshOps = useCallback(async () => {
    try {
      const [metrics, capabilities] = await Promise.all([
        saiosRpc<SystemMetrics>("system_metrics"),
        saiosRpc<{ provider: string }>("job_capabilities").catch(() => null),
      ]);
      setOps({
        provider: capabilities?.provider ?? "",
        gatewayOnline: Boolean(metrics.dsh?.magpieOnline),
        inferenceCalls: metrics.inferenceCalls ?? 0,
      });
      setOpsError(false);
    } catch {
      setOpsError(true);
    }
  }, []);

  useEffect(() => {
    void refreshWorks();
    void refreshOps();
  }, [refreshWorks, refreshOps]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (searchRef.current && event.target instanceof Node && !searchRef.current.contains(event.target)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  const works = useMemo(() => snapshot?.works ?? [], [snapshot]);

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of snapshot?.projects ?? []) map.set(project.id, project.name);
    return map;
  }, [snapshot]);

  const featuredWorks = useMemo(
    () =>
      works
        .filter((work) => work.canResume)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 5),
    [works],
  );

  const recentTools = useMemo(
    () => [...usage].sort((a, b) => b.lastAt - a.lastAt).slice(0, 5),
    [usage],
  );
  const topTools = useMemo(() => usage.slice(0, 5), [usage]);
  const hasUsage = usage.length > 0;

  const searchWorks = useMemo(
    () => (searchQuery.trim() ? filterWorksForBrowser(works, { query: searchQuery }).slice(0, 4) : []),
    [works, searchQuery],
  );

  const searchCatalog = useMemo(() => searchWorkshopCatalog(searchQuery), [searchQuery]);
  const searchCount = searchCatalog.tools.length + searchCatalog.recipes.length + searchWorks.length;

  type SearchEntry =
    | { kind: "tool"; label: string; detail: string; tool: WorkshopTool }
    | { kind: "recipe"; label: string; detail: string; recipe: WorkshopRecipe }
    | { kind: "work"; label: string; detail: string; work: WorkItem };

  const searchEntries = useMemo<SearchEntry[]>(() => {
    const entries: SearchEntry[] = [
      ...searchCatalog.tools.map((tool) => ({
        kind: "tool" as const,
        label: tool.title,
        detail: tool.description,
        tool,
      })),
      ...searchCatalog.recipes.map((recipe) => ({
        kind: "recipe" as const,
        label: `配方：${recipe.title}`,
        detail: recipe.deliverable,
        recipe,
      })),
      ...searchWorks.map((work) => ({
        kind: "work" as const,
        label: work.title,
        detail: `${WORK_MEDIUM_LABELS[work.medium]}${work.canResume ? ` · ${work.statusLabel}` : " · 不可恢复"}`,
        work,
      })),
    ];
    return entries.slice(0, 9);
  }, [searchCatalog, searchWorks]);

  const runSearchEntry = useCallback(
    (entry: SearchEntry) => {
      setSearchOpen(false);
      setSearchQuery("");
      setSearchActive(0);
      searchInputRef.current?.focus();
      if (entry.kind === "tool") {
        onOpenTool(entry.tool);
      } else if (entry.kind === "recipe") {
        const tool = WORKSHOP_TOOLS.find((item) => item.id === entry.recipe.toolId);
        if (tool) onOpenTool(tool, entry.recipe.templateInput || undefined);
      } else {
        onResumeWork(entry.work);
      }
    },
    [onOpenTool, onResumeWork],
  );

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      // Esc 退出下拉，焦点留在搜索框内便于继续输入或再次打开。
      setSearchOpen(false);
      event.preventDefault();
    } else if (event.key === "ArrowDown" && searchEntries.length > 0) {
      event.preventDefault();
      setSearchActive((index) => (index + 1) % searchEntries.length);
    } else if (event.key === "ArrowUp" && searchEntries.length > 0) {
      event.preventDefault();
      setSearchActive((index) => (index - 1 + searchEntries.length) % searchEntries.length);
    } else if (event.key === "Enter" && searchOpen && searchEntries[searchActive]) {
      event.preventDefault();
      runSearchEntry(searchEntries[searchActive]);
    }
  };

  const submitIntent = useCallback(
    (raw: string) => {
      const input = raw.trim();
      if (!input) return;
      const result = matchWorkshopIntent(input);
      setIntentResult(result);
      if (result.direct) {
        const tool = WORKSHOP_TOOLS.find((item) => item.id === result.direct?.toolId);
        // 只预填并进入工作台，提交生成仍由工具里的确认按钮触发。
        if (tool) onOpenTool(tool, result.direct.prefillValue);
      }
    },
    [onOpenTool],
  );

  const toggleCategory = (id: WorkshopCategoryId) => {
    setOpenCats((open) => (open.includes(id) ? open.filter((entry) => entry !== id) : [...open, id]));
  };
  const allOpen = openCats.length === WORKSHOP_CATEGORIES.length;
  const toggleAllCategories = () => {
    setOpenCats(allOpen ? [] : WORKSHOP_CATEGORIES.map(({ id }) => id));
  };

  const clearUsage = () => {
    clearToolUsage();
    setUsage([]);
  };

  const applyProjectOptions: { id: string; name: string }[] = [
    ...(snapshot?.projects ?? []).map((project) => ({ id: project.id, name: project.name })),
    ...createdProjects.map((project) => ({ id: project.projectId, name: project.name })),
  ];

  const recipeDraftCount = (recipeId: string) => recipeDrafts.filter((draft) => draft.recipeId === recipeId).length;

  const recipeDraftRows = recipeDrafts.slice(0, 4).map((draft) => ({
    draft,
    recipe: WORKSHOP_RECIPES.find((recipe) => recipe.id === draft.recipeId),
    tool: WORKSHOP_TOOLS.find((tool) => tool.id === draft.toolId),
  }));

  async function confirmApplyRecipe() {
    if (!applyRecipe || applyBusy) return;
    setApplyBusy(true);
    setApplyError("");
    try {
      let projectId: string | null = null;
      if (applyProjectChoice === CHOICE_NEW) {
        const name = applyNewProjectName.trim();
        if (!name) {
          setApplyError("请填写新项目名称。");
          return;
        }
        const created = await createProject(name);
        setCreatedProjects((list) => [...list, created]);
        projectId = created.projectId;
      } else if (applyProjectChoice === CHOICE_UNARCHIVED) {
        projectId = null;
      } else if (applyProjectChoice) {
        projectId = applyProjectChoice;
      } else {
        setApplyError("请选择项目，或选择「暂不归档」。");
        return;
      }
      const draft = createRecipeDraft({ recipeId: applyRecipe.id, projectId, prefill: recipePrefill(applyRecipe) });
      if (!draft) {
        setApplyError("配方草稿创建失败，请重试。");
        return;
      }
      setRecipeDrafts(listRecipeDrafts());
      const tool = WORKSHOP_TOOLS.find((item) => item.id === applyRecipe.toolId);
      setApplyRecipe(null);
      setApplyProjectChoice("");
      setApplyNewProjectName("");
      // 应用配方 = 创建独立草稿并进入工具；提交仍由工具内确认操作触发。
      if (tool) onOpenTool(tool, applyRecipe.templateInput || undefined, draft.id);
    } catch (cause) {
      setApplyError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setApplyBusy(false);
    }
  }

  const categoryLabel = (id: WorkshopCategoryId) =>
    WORKSHOP_CATEGORIES.find((category) => category.id === id)?.label ?? "";

  return (
    <div className="yk-workshop">
      <div className="yk-top">
        <div className="yk-search" ref={searchRef}>
          <Search size={15} aria-hidden="true" />
          <input
            ref={searchInputRef}
            role="combobox"
            aria-expanded={searchOpen && searchEntries.length > 0}
            aria-controls="yk-search-listbox"
            aria-activedescendant={searchOpen && searchEntries[searchActive] ? `yk-search-opt-${searchActive}` : undefined}
            aria-label="搜索工具、配方或作品"
            placeholder="搜索工具、配方、作品…"
            value={searchQuery}
            onChange={(event) => {
              setSearchQuery(event.target.value);
              setSearchOpen(true);
              setSearchActive(0);
            }}
            onFocus={() => setSearchOpen(true)}
            onKeyDown={onSearchKeyDown}
          />
          <span className="yk-search-kbd" aria-hidden="true">Esc 关闭</span>
          {searchOpen && (
            <div className="yk-search-pop" role="listbox" id="yk-search-listbox" aria-label="搜索结果">
              {searchEntries.length === 0 ? (
                <div className="yk-search-empty">
                  {searchQuery.trim()
                    ? "没有匹配的工具、配方或作品。可以试试下方分类，或用「开始创作」描述你的目标。"
                    : "输入名称搜索工具、配方和作品。"}
                </div>
              ) : (
                <>
                  {searchEntries.map((entry, index) => (
                    <button
                      key={`${entry.kind}-${entry.label}-${index}`}
                      id={`yk-search-opt-${index}`}
                      type="button"
                      role="option"
                      aria-selected={index === searchActive}
                      className={`yk-search-item ${index === searchActive ? "is-active" : ""}`}
                      onMouseEnter={() => setSearchActive(index)}
                      onMouseDown={(event) => {
                        // mousedown 触发以抢在输入框 blur 之前完成选择。
                        event.preventDefault();
                        runSearchEntry(entry);
                      }}
                    >
                      <span>{entry.label}</span>
                      <em>{entry.detail}</em>
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </button>
                  ))}
                  <div className="yk-search-group">共 {searchCount} 条结果 · Enter 打开选中项</div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <section className="yk-hero" aria-labelledby="yk-hero-title">
        <div className="yk-hero-copy">
          <h1 id="yk-hero-title">云章 · AI 创作工坊</h1>
          <p className="yk-hero-sub">用 AI 让创意更简单，让想法变成作品</p>
          <form
            className="yk-intent"
            onSubmit={(event) => {
              event.preventDefault();
              submitIntent(intentInput);
            }}
          >
            <input
              aria-label="告诉我你想做什么"
              placeholder="告诉我你想做什么，例如：做一份产品介绍 PPT"
              value={intentInput}
              maxLength={400}
              onChange={(event) => setIntentInput(event.target.value)}
            />
            <button type="submit" className="yk-btn-primary" disabled={!intentInput.trim()}>
              <Sparkles size={16} aria-hidden="true" /> 开始创作
            </button>
          </form>
          <div className="yk-chip-row" aria-label="热荐场景">
            <span className="yk-hot-pill">热荐</span>
            {WORKSHOP_SCENE_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                className="yk-chip"
                onClick={() => {
                  setIntentInput(chip);
                  submitIntent(chip);
                }}
              >
                {chip}
              </button>
            ))}
          </div>
          {intentResult && !intentResult.direct && intentResult.choices.length > 0 && (
            <div className="yk-choices" role="group" aria-label="匹配到的候选入口">
              <span className="yk-choices-title">没有唯一匹配，选一个入口（原需求会带入并保留）</span>
              <div className="yk-choices-row">
                {intentResult.choices.map((choice) => (
                  <button
                    key={choice.toolId}
                    type="button"
                    className="yk-btn-ghost"
                    title={choice.reason}
                    onClick={() => {
                      const tool = WORKSHOP_TOOLS.find((item) => item.id === choice.toolId);
                      if (tool) onOpenTool(tool, choice.prefillValue);
                    }}
                  >
                    去 {choice.title} <ArrowRight size={13} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="yk-body">
        <div className="yk-main">
          <section className="yk-sec" aria-labelledby="yk-cats-title">
            <div className="yk-sec-head">
              <div>
                <h2 className="yk-sec-head-title" id="yk-cats-title">工具分类</h2>
                <p className="yk-sec-head-sub">按场景快速找到你需要的 AI 创作工具，点击卡片展开真实入口</p>
              </div>
              <button type="button" className="yk-sec-link" onClick={toggleAllCategories} aria-expanded={allOpen}>
                {allOpen ? "收起全部工具" : "查看全部工具"} <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
            <div className="yk-cats">
              {WORKSHOP_CATEGORIES.map((category) => {
                const meta = WORKSHOP_CATEGORY_META[category.id];
                const tools = WORKSHOP_TOOLS.filter((tool) => tool.category === category.id);
                const CategoryIcon = toolIcon(tools[0]?.id ?? "");
                const open = openCats.includes(category.id);
                return (
                  <button
                    key={category.id}
                    type="button"
                    className={`yk-cat tone-${meta.tone}`}
                    aria-expanded={open}
                    onClick={() => toggleCategory(category.id)}
                  >
                    <span className="yk-cat-icon" aria-hidden="true"><CategoryIcon size={24} /></span>
                    <strong>{meta.cardTitle}</strong>
                    <small>{meta.description}</small>
                    <span className="yk-cat-count">
                      {tools.length > 0 ? `${tools.length} 个工具` : "准备中"}
                    </span>
                  </button>
                );
              })}
            </div>
            {WORKSHOP_CATEGORIES.filter((category) => openCats.includes(category.id)).map((category) => {
              const tools = WORKSHOP_TOOLS.filter((tool) => tool.category === category.id);
              const planned = WORKSHOP_PLANNED_TOOLS.filter((tool) => tool.category === category.id);
              return (
                <div key={category.id} className="yk-cat-expand" role="group" aria-label={`${category.label}分类的工具`}>
                  {tools.map((tool) => {
                    const Icon = toolIcon(tool.id);
                    return (
                      <button key={tool.id} type="button" className="yk-tool-row" onClick={() => onOpenTool(tool)}>
                        <span className="yk-tool-icon" aria-hidden="true"><Icon size={16} /></span>
                        <span className="yk-tool-copy">
                          <strong>{tool.title}</strong>
                          <small>{tool.description} · {WORKSHOP_COST_LABELS[tool.cost.kind]}</small>
                        </span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    );
                  })}
                  {planned.map((tool) => (
                    <div key={tool.id} className="yk-tool-row yk-tool-planned" title={tool.note}>
                      <span className="yk-tool-icon" aria-hidden="true"><Sparkles size={16} /></span>
                      <span className="yk-tool-copy">
                        <strong>{tool.title}</strong>
                        <small>{tool.note}</small>
                      </span>
                      <span className="yk-planned-badge">准备中</span>
                    </div>
                  ))}
                </div>
              );
            })}
          </section>

          <section className="yk-sec" aria-labelledby="yk-recipes-title">
            <div className="yk-sec-head">
              <div>
                <h2 className="yk-sec-head-title" id="yk-recipes-title">
                  <Flame size={18} aria-hidden="true" style={{ color: "#ff7a45" }} /> 热门创作配方
                </h2>
                <p className="yk-sec-head-sub">精选高频场景的创作方案，快速上手</p>
              </div>
            </div>
            <div className="yk-recipes">
              {WORKSHOP_RECIPES.map((recipe, index) => {
                const tone = RECIPE_ART_TONES[recipe.toolId] ?? "ppt";
                const ArtIcon = toolIcon(recipe.toolId);
                return (
                  <article className="yk-recipe" key={recipe.id} aria-label={`配方：${recipe.title}`}>
                    <div className={`yk-recipe-art tone-${tone}`} aria-hidden="true">
                      {index === 0 && <span className="yk-recipe-hot">HOT</span>}
                      <ArtIcon size={34} strokeWidth={1.6} />
                    </div>
                    <div className="yk-recipe-body">
                      <h3 className="yk-recipe-title">{recipe.title}</h3>
                      <p className="yk-recipe-summary">{recipe.summary}</p>
                      <p className="yk-recipe-steps">{recipe.steps.join(" → ")}</p>
                      <div className="yk-recipe-tags">
                        {recipe.tags.map((tag) => (
                          <span key={tag} className={`yk-tag tone-${tone}`}>{tag}</span>
                        ))}
                      </div>
                      <details className="yk-recipe-more">
                        <summary>素材、检查项与适用范围</summary>
                        <p>所需素材：{recipe.requirements.materials.join("；")}</p>
                        <p>输入项：{recipe.requirements.inputs.join("；")}</p>
                        <p>检查项：{recipe.checks.join("；")}</p>
                        <p>适用范围：{recipe.audience}</p>
                        <p>{recipe.authorization}</p>
                      </details>
                      <div className="yk-recipe-foot">
                        <a className="yk-recipe-source" href={recipe.source.url} target="_blank" rel="noreferrer">
                          来源 · {recipe.source.label}
                        </a>
                        <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap" }}>
                          {recipeDraftCount(recipe.id) > 0 && (
                            <button
                              type="button"
                              className="yk-btn-ghost"
                              title="打开该配方最近的一份草稿"
                              onClick={() => {
                                const latest = recipeDrafts.find((draft) => draft.recipeId === recipe.id);
                                const tool = WORKSHOP_TOOLS.find((item) => item.id === recipe.toolId);
                                if (latest && tool) onOpenTool(tool, undefined, latest.id);
                              }}
                            >
                              继续草稿 {recipeDraftCount(recipe.id)}
                            </button>
                          )}
                          <button
                            type="button"
                            className="yk-btn-ghost"
                            onClick={() => {
                              setApplyRecipe(recipe);
                              setApplyProjectChoice("");
                              setApplyNewProjectName("");
                              setApplyError("");
                            }}
                          >
                            应用配方 <ArrowRight size={13} aria-hidden="true" />
                          </button>
                        </span>
                      </div>
                      {applyRecipe?.id === recipe.id && (
                        <div role="group" aria-label="应用配方：选择项目" style={{ display: "grid", gap: 8 }}>
                          <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                            应用到哪个项目？（同一配方在不同项目下是彼此独立的草稿）
                            <select
                              className="yk-select"
                              value={applyProjectChoice}
                              onChange={(e) => setApplyProjectChoice(e.target.value)}
                            >
                              <option value="" disabled>请选择项目…</option>
                              <option value={CHOICE_UNARCHIVED}>暂不归档（未归档草稿）</option>
                              {applyProjectOptions.map((project) => (
                                <option key={project.id} value={project.id}>{project.name}</option>
                              ))}
                              <option value={CHOICE_NEW}>＋ 新建项目…</option>
                            </select>
                          </label>
                          {applyProjectChoice === CHOICE_NEW && (
                            <input
                              className="yk-select"
                              style={{ height: 32 }}
                              value={applyNewProjectName}
                              maxLength={40}
                              placeholder="新项目名称"
                              aria-label="新项目名称"
                              onChange={(e) => setApplyNewProjectName(e.target.value)}
                            />
                          )}
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                            <button
                              type="button"
                              className="yk-btn-primary"
                              style={{ height: 34, padding: "0 14px", fontSize: 12.5 }}
                              disabled={applyBusy || (applyProjectChoice === CHOICE_NEW && !applyNewProjectName.trim()) || applyProjectChoice === ""}
                              onClick={() => void confirmApplyRecipe()}
                            >
                              {applyBusy ? "正在创建草稿…" : "创建草稿并进入"}
                            </button>
                            <button type="button" className="yk-btn-ghost" onClick={() => setApplyRecipe(null)}>取消</button>
                          </div>
                          {applyError && <p role="alert" style={{ margin: 0, fontSize: 12, color: "#b42318" }}>{applyError}</p>}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="yk-sec" aria-labelledby="yk-works-title">
            <div className="yk-sec-head">
              <div>
                <h2 className="yk-sec-head-title" id="yk-works-title">精选作品</h2>
                <p className="yk-sec-head-sub">你最近的真实作品，点击继续编辑</p>
              </div>
              <button
                type="button"
                className="yk-sec-link"
                onClick={() => {
                  setWorksLoading(true);
                  void refreshWorks();
                }}
              >
                <RefreshCw size={12} aria-hidden="true" /> 刷新
              </button>
            </div>
            {worksError ? (
              <div className="yk-error">
                无法读取作品列表（各媒介服务可能未就绪）。
                <button
                  type="button"
                  className="yk-btn-ghost"
                  onClick={() => {
                    setWorksLoading(true);
                    void refreshWorks();
                  }}
                >
                  重试
                </button>
              </div>
            ) : worksLoading ? (
              <div className="yk-empty">正在读取各媒介真实作品…</div>
            ) : featuredWorks.length === 0 ? (
              <div className="yk-empty">
                还没有可继续的作品。从上方配方或「开始创作」发起一次创作，作品会出现在这里。
              </div>
            ) : (
              <div className="yk-works">
                {featuredWorks.map((work) => {
                  const ThumbIcon = mediumIcon(work.medium);
                  return (
                    <button
                      key={work.workKey}
                      type="button"
                      className="yk-work-card"
                      onClick={() => onResumeWork(work)}
                      title={`${work.title} · ${work.statusLabel}`}
                    >
                      <span className="yk-work-thumb">
                        {work.previewPath
                          ? <img src={saiosAssetUrl(work.previewPath)} alt="" loading="lazy" />
                          : <ThumbIcon size={26} aria-hidden="true" />}
                        <span className="yk-work-kind">{WORK_MEDIUM_LABELS[work.medium]}</span>
                      </span>
                      <span className="yk-work-copy">
                        <strong>{work.title}</strong>
                        <small>{work.statusLabel}</small>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <aside className="yk-rail" aria-label="最近使用与可继续的草稿">
          <section className="yk-rail-card" aria-labelledby="yk-recent-title">
            <div className="yk-rail-head">
              <span className="yk-rail-head-icon" aria-hidden="true"><History size={14} /></span>
              <strong id="yk-recent-title">最近使用</strong>
              {hasUsage && (
                <button type="button" className="yk-rail-action" onClick={clearUsage}>清空</button>
              )}
            </div>
            {recentTools.length === 0 ? (
              <div className="yk-empty">还没有使用记录。打开过的工具会按时间显示在这里。</div>
            ) : (
              recentTools.map((entry) => {
                const tool = WORKSHOP_TOOLS.find((item) => item.id === entry.toolId);
                if (!tool) return null;
                const Icon = toolIcon(entry.toolId);
                return (
                  <button key={entry.toolId} type="button" className="yk-rail-item" onClick={() => onOpenTool(tool)}>
                    <span className="yk-tool-icon" aria-hidden="true"><Icon size={16} /></span>
                    <span className="yk-rail-copy">
                      <strong>{tool.title}</strong>
                      <small>{categoryLabel(tool.category)} · {formatTimeAgo(entry.lastAt)}</small>
                    </span>
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </button>
                );
              })
            )}
          </section>

          <section className="yk-rail-card" aria-labelledby="yk-drafts-title">
            <div className="yk-rail-head">
              <span className="yk-rail-head-icon" aria-hidden="true"><PenLine size={14} /></span>
              <strong id="yk-drafts-title">可继续的草稿</strong>
            </div>
            {drafts.length === 0 && recipeDraftRows.length === 0 ? (
              <div className="yk-empty">还没有本地草稿。应用配方或发起一次创作，草稿会出现在这里。</div>
            ) : (
              <>
                {drafts.map((draft) => {
                  const tool = WORKSHOP_TOOLS.find((item) => item.id === draft.toolId);
                  if (!tool) return null;
                  const Icon = toolIcon(draft.toolId);
                  return (
                    <button key={draft.id} type="button" className="yk-rail-item" onClick={() => onOpenTool(tool)}>
                      <span className="yk-tool-icon" aria-hidden="true"><Icon size={16} /></span>
                      <span className="yk-rail-copy">
                        <strong>{draft.label}</strong>
                        <small>
                          {draft.detail}
                          {draft.projectId
                            ? ` · 归属：${projectNameById.get(draft.projectId) ?? (snapshot ? "未知项目" : "读取中")}`
                            : " · 未归档"}
                        </small>
                      </span>
                      <span className="yk-rail-kind">继续</span>
                    </button>
                  );
                })}
                {recipeDraftRows.map(({ draft, recipe, tool }) => {
                  if (!recipe || !tool) return null;
                  const Icon = toolIcon(draft.toolId);
                  return (
                    <span key={draft.id} className="yk-rail-item" style={{ display: "flex" }}>
                      <button
                        type="button"
                        style={{ display: "flex", flex: 1, minWidth: 0, alignItems: "center", gap: 10 }}
                        onClick={() => onOpenTool(tool, undefined, draft.id)}
                        title="打开这份配方草稿"
                      >
                        <span className="yk-tool-icon" aria-hidden="true"><Icon size={16} /></span>
                        <span className="yk-rail-copy">
                          <strong>配方 · {recipe.title}</strong>
                          <small>
                            {draft.projectId
                              ? `归属：${projectNameById.get(draft.projectId) ?? "未知项目"}`
                              : "未归档"}
                            {" · "}{RECIPE_DRAFT_STATUS_LABELS[draft.status]}
                          </small>
                        </span>
                        <span className="yk-rail-kind">继续</span>
                      </button>
                      <button
                        type="button"
                        aria-label={`删除配方草稿（${recipe.title}）`}
                        style={{ color: "var(--yk-faint)", fontSize: 11, flexShrink: 0 }}
                        onClick={() => setRecipeDrafts(deleteRecipeDraft(draft.id))}
                      >
                        ✕
                      </button>
                    </span>
                  );
                })}
              </>
            )}
          </section>

          <section className="yk-rail-card" aria-labelledby="yk-top-title">
            <div className="yk-rail-head">
              <span className="yk-rail-head-icon" aria-hidden="true"><Trophy size={14} /></span>
              <strong id="yk-top-title">常用工具</strong>
            </div>
            {topTools.length === 0 ? (
              <div className="yk-empty">还没有使用数据。打开过的工具会按本机使用次数排序。</div>
            ) : (
              topTools.map((entry, index) => {
                const tool = WORKSHOP_TOOLS.find((item) => item.id === entry.toolId);
                if (!tool) return null;
                const Icon = toolIcon(entry.toolId);
                return (
                  <button key={entry.toolId} type="button" className="yk-rail-item" onClick={() => onOpenTool(tool)}>
                    <span className={`yk-rank-num ${index < 3 ? `is-${index + 1}` : ""}`} aria-hidden="true">{index + 1}</span>
                    <span className="yk-tool-icon" aria-hidden="true"><Icon size={16} /></span>
                    <span className="yk-rail-copy">
                      <strong>{tool.title}</strong>
                      <small>{categoryLabel(tool.category)}</small>
                    </span>
                    <span className="yk-usage-count">{entry.count} 次使用</span>
                  </button>
                );
              })
            )}
          </section>

          <section className="yk-rail-card" aria-labelledby="yk-ops-title">
            <div className="yk-rail-head">
              <span className="yk-rail-head-icon" aria-hidden="true"><Coins size={14} /></span>
              <strong id="yk-ops-title">使用与成本</strong>
              <button
                type="button"
                className="yk-rail-action"
                onClick={() => void refreshOps()}
                title="重新读取系统状态"
              >
                刷新
              </button>
            </div>
            {opsError ? (
              <div className="yk-error">
                无法读取系统状态（服务可能未就绪）。
                <button type="button" className="yk-btn-ghost" onClick={() => void refreshOps()}>重试</button>
              </div>
            ) : ops ? (
              <>
                {([
                  ["模型网关", ops.gatewayOnline ? "在线" : "未检测到"],
                  ["推理调用", `${ops.inferenceCalls} 次`],
                  ["生图通道", ops.provider === "demo" ? "演练（占位图）" : ops.provider || "未配置"],
                  ["本机工具使用", `${usage.reduce((sum, entry) => sum + entry.count, 0)} 次打开`],
                ] as [string, string][]).map(([label, value]) => (
                  <div key={label} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "3px 0", fontSize: 12.5 }}>
                    <span style={{ color: "var(--yk-muted)" }}>{label}</span>
                    <strong style={{ fontWeight: 650, fontVariantNumeric: "tabular-nums" }}>{value}</strong>
                  </div>
                ))}
                <p className="m-0" style={{ fontSize: 11, color: "var(--yk-faint)", lineHeight: 1.6, marginTop: 6 }}>
                  云章当前未开启会员或付费体系；生图与模型调用按所配置服务商的计费或配额执行，权益以执行接口校验为准。
                </p>
              </>
            ) : (
              <div className="yk-empty">正在读取系统状态…</div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
