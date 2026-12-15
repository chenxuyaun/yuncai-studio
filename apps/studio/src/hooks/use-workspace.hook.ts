/**
 * 工作区的 React 绑定层（R2）。
 *
 * 与 use-studio-turns.hook 同构的三件事：
 * 1. 把 workspaceGeneration 单例绑进 React（useSyncExternalStore），页面卸载不销毁单例；
 * 2. 持有项目草稿（提示词/参数/引用列表/修改父版本），按 projectId 存 localStorage；
 * 3. 产出**唯一的 GenerationIntent**：composer 显示（主按钮文字/费用摘要/当前操作）
 *    和 submit payload 都从它派生 —— 展示与提交同源（U01 的结构化解法）。
 *
 * 项目解析：打开工作区 = 最近使用的项目 → 索引里最新的 → 自动新建一个
 * （方案 §4：第一次输入前不弹新建项目表单）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { getAppInfo, modelProviders, type ModelProvider } from "../lib/api";
import type { ImageRef } from "../lib/studioTurns";
import {
  createProject,
  listProjects,
  rememberLastProject,
  renameProject as renameProjectInIndex,
  resolveCurrentProject,
  type ProjectManifest,
} from "../lib/workspace/project.model";
import {
  loadWorkspaceDraft,
  saveWorkspaceDraft,
  EMPTY_WORKSPACE_DRAFT,
  clearSubmittedDraftIfUnchanged,
  type WorkspaceDraft,
} from "../lib/workspace/draft.store";
import {
  buildIntent,
  MAX_WORKSPACE_COUNT,
  MAX_WORKSPACE_REFS,
  type GenerationIntent,
  type GenParams,
  type ProviderSnapshot,
} from "../lib/workspace/intent.model";
import {
  applyMemoryToIntent,
  loadProjectMemory,
  memoryContextSummary,
  saveProjectMemory,
  type ProjectVisualMemory,
} from "../lib/workspace/memory.model";
import { planVisualBrief, type CreativeBrief } from "../lib/workspace/planner.service";
import { routeImageProvider, type RouteDecision } from "../lib/workspace/routing.service";
import { refFromPath } from "../lib/workspace/revision.model";
import { workspaceGeneration } from "../lib/workspace/generation.service";
import {
  migrateLegacyBoards,
  migrationSummary,
} from "../lib/workspace/legacy-migrate";

/** localStorage 在浏览器预览里也可用；SSR/测试环境没有就回退空草稿。 */
function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export type WorkspaceProviderInfo = {
  /** 给人看的标签（「火山方舟」「模型中心（未连接）」…） */
  label: string;
  snapshot: ProviderSnapshot;
};

export function useWorkspace() {
  const snap = useSyncExternalStore(
    workspaceGeneration.subscribe,
    workspaceGeneration.getSnapshot,
  );

  // ── 项目解析（一次性）：迁移旧数据 → 最近使用 → 最新的 → 自动新建 ──────
  const [project, setProject] = useState<ProjectManifest | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  /** R4 迁移摘要（导入了什么/跳过了什么），进 WorkspacePage 的提示条。 */
  const [migrationNote, setMigrationNote] = useState<string | null>(null);
  const [resolveAttempt, setResolveAttempt] = useState(0);
  const projectSwitchSeq = useRef(0);
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      setProjectError(null);
      void (async () => {
        try {
          // 先迁移旧创作台画布（幂等；无旧数据时空操作），再解析当前项目 ——
          // 这样 legacy 项目才会出现在索引里，可被「最近使用/最新」选中。
          const migrated = await migrateLegacyBoards();
          if (ctrl.signal.aborted) return;
          const summary = migrationSummary(migrated);
          if (summary) setMigrationNote(summary);
          const manifest = await resolveCurrentProject();
          if (ctrl.signal.aborted) return;
          setProject(manifest);
          rememberLastProject(manifest.projectId);
        } catch (cause) {
          if (!ctrl.signal.aborted) setProjectError(String(cause));
        }
      })();
    }, 0);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [resolveAttempt]);

  const projectId = project?.projectId ?? null;
  const projectIdRef = useRef(projectId);
  useEffect(() => {
    projectIdRef.current = projectId;
  }, [projectId]);

  // 绑定只跟随稳定身份；改显示名不会重新加载同一项目。
  useEffect(() => {
    if (!projectId) return;
    void workspaceGeneration.attach(projectId);
  }, [projectId]);

  // 身份与草稿同帧更新，防止切到 B 后把上一帧 A 的草稿保存到 B。
  const [ownedDraft, setOwnedDraft] = useState<{
    ownerProjectId: string | null;
    draft: WorkspaceDraft;
  }>({ ownerProjectId: null, draft: EMPTY_WORKSPACE_DRAFT });
  const draftReady = projectId !== null && ownedDraft.ownerProjectId === projectId;
  const draft = draftReady ? ownedDraft.draft : EMPTY_WORKSPACE_DRAFT;
  useEffect(() => {
    if (!projectId || ownedDraft.ownerProjectId === projectId) return;
    const ctrl = new AbortController();
    queueMicrotask(() => {
      if (ctrl.signal.aborted) return;
      setOwnedDraft({
        ownerProjectId: projectId,
        draft: loadWorkspaceDraft(storage(), projectId),
      });
    });
    return () => ctrl.abort();
  }, [projectId, ownedDraft.ownerProjectId]);
  useEffect(() => {
    if (!projectId || ownedDraft.ownerProjectId !== projectId) return;
    saveWorkspaceDraft(storage(), projectId, ownedDraft.draft);
  }, [projectId, ownedDraft]);

  // 旧项目留下的异步回调不能改动当前项目；未完成初始化时也不接受编辑。
  const updateDraft = useCallback((update: (previous: WorkspaceDraft) => WorkspaceDraft) => {
    if (!projectId || projectIdRef.current !== projectId) return;
    setOwnedDraft((previous) => previous.ownerProjectId === projectId
      ? { ...previous, draft: update(previous.draft) }
      : previous);
  }, [projectId]);

  // ── 服务状态如实展示（U10：主界面只呈现可用性/费用/结果/下一步）────────
  const [providerInfo, setProviderInfo] = useState<WorkspaceProviderInfo | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    void getAppInfo().then((info) => {
      if (ctrl.signal.aborted || !info) return;
      // 内核回的是机器名（bridge/volcengine/…），界面说人话
      const friendly: Record<string, string> = {
        "model-center": "模型中心",
        bridge: "本地媒体桥",
        volcengine: "火山方舟",
        demo: "演示模式",
        disconnected: "未连接",
      };
      const label = friendly[info.provider] ?? info.provider;
      setProviderInfo({
        label: info.providerConnected ? label : `${label}（未连接）`,
        snapshot: { provider: info.provider, connected: info.providerConnected },
      });
    }).catch(() => {
      if (!ctrl.signal.aborted) setProviderInfo(null);
    });
    return () => {
      ctrl.abort();
    };
  }, []);

  // ── 草稿 setters（引用列表唯一权威；引用清空 → 父版本锚点一并清空）─────
  const setPrompt = useCallback((value: string) => {
    updateDraft((prev) => ({ ...prev, prompt: value }));
  }, [updateDraft]);
  const setParams = useCallback((params: GenParams) => {
    updateDraft((prev) => ({ ...prev, params }));
  }, [updateDraft]);
  const addRefs = useCallback((refs: ImageRef[]) => {
    updateDraft((prev) => {
      const seen = new Set(prev.refs.map((ref) => ref.path));
      const merged = [...prev.refs];
      for (const ref of refs) {
        if (seen.has(ref.path)) continue;
        if (merged.length >= MAX_WORKSPACE_REFS) break;
        merged.push(ref);
        seen.add(ref.path);
      }
      return { ...prev, refs: merged };
    });
  }, [updateDraft]);
  const removeRef = useCallback((path: string) => {
    updateDraft((prev) => {
      const refs = prev.refs.filter((ref) => ref.path !== path);
      // 无引用就不存在「修改」：父版本锚点同步清空（方案 §4 删除参考即恢复生成模式）
      return { ...prev, refs, parentRevisionId: refs.length === 0 ? null : prev.parentRevisionId };
    });
  }, [updateDraft]);
  const clearRefs = useCallback(() => {
    updateDraft((prev) => ({ ...prev, refs: [], parentRevisionId: null }));
  }, [updateDraft]);

  /** 「继续修改」：一个版本明确成为参考，下一版指回它（方案 §4 连续修改流程）。 */
  const continueEdit = useCallback((path: string, revisionId: string) => {
    updateDraft((prev) => ({
      ...prev,
      refs: [refFromPath(path)],
      parentRevisionId: revisionId,
    }));
  }, [updateDraft]);

  // ── 项目级创作记忆（Step 2）+ 语义路由（Step 3）+ 策划简报（Step 1）─────
  const [memory, setMemory] = useState<ProjectVisualMemory | null>(null);
  useEffect(() => {
    if (!projectId) {
      setMemory(null);
      return;
    }
    const ctrl = new AbortController();
    void loadProjectMemory(projectId).then((loaded) => {
      if (!ctrl.signal.aborted && projectIdRef.current === projectId) {
        setMemory(loaded);
      }
    });
    return () => ctrl.abort();
  }, [projectId]);

  const updateMemory = useCallback(
    async (patch: Partial<Omit<ProjectVisualMemory, "schemaVersion" | "projectId" | "updatedAt">>) => {
      if (!memory || projectIdRef.current !== memory.projectId) return;
      const saved = await saveProjectMemory({ ...memory, ...patch });
      if (projectIdRef.current === saved.projectId) setMemory(saved);
    },
    [memory],
  );

  const [imageProviders, setImageProviders] = useState<ModelProvider[]>([]);
  const [defaultImageId, setDefaultImageId] = useState<string>("");
  useEffect(() => {
    const ctrl = new AbortController();
    void modelProviders()
      .then((state) => {
        if (ctrl.signal.aborted || !state) return;
        setImageProviders(state.providers);
        setDefaultImageId(state.imageId);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, []);

  const [autoCritique, setAutoCritique] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [brief, setBrief] = useState<CreativeBrief | null>(null);

  const runPlanner = useCallback(async () => {
    if (!draft.prompt.trim()) return null;
    setPlanning(true);
    try {
      const result = await planVisualBrief({
        prompt: draft.prompt,
        memoryContext: memoryContextSummary(memory),
        refNames: draft.refs.map((r) => r.name),
      });
      setBrief(result);
      if (result?.refinedPrompt) {
        setPrompt(result.refinedPrompt);
      }
      return result;
    } finally {
      setPlanning(false);
    }
  }, [draft.prompt, draft.refs, memory, setPrompt]);

  const routeDecision: RouteDecision = useMemo(
    () =>
      routeImageProvider(
        { prompt: draft.prompt, hasMask: false, refCount: draft.refs.length },
        imageProviders,
        defaultImageId,
      ),
    [draft.prompt, draft.refs.length, imageProviders, defaultImageId],
  );

  // ── GenerationIntent：显示与提交的唯一来源 ────────────────────────────
  const intent: GenerationIntent | null = useMemo(() => {
    if (!project || !draftReady) return null;
    const baseInput = applyMemoryToIntent(
      {
        projectId: project.projectId,
        prompt: draft.prompt,
        refs: draft.refs,
        negativePrompt: brief?.negativePrompt ?? undefined,
        routedProviderId: routeDecision.providerId,
        autoCritique,
        brief,
        params: draft.params,
        provider: providerInfo?.snapshot ?? null,
      },
      memory,
    );
    return buildIntent(baseInput);
  }, [project, draft, draftReady, providerInfo, memory, brief, routeDecision.providerId, autoCritique]);

  const submit = useCallback(async (): Promise<boolean> => {
    if (!project || !intent || !draftReady) return false;
    const submittedDraft = draft;
    const parent = draft.parentRevisionId;
    const ok = await workspaceGeneration.submit(intent, parent);
    if (ok) {
      // 提交的意图已定死进 Revision；草稿回到干净状态开始下一轮
      updateDraft((prev) => clearSubmittedDraftIfUnchanged(prev, submittedDraft));
    }
    return ok;
  }, [project, intent, draft, draftReady, updateDraft]);

  /** 改显示名：只动 manifest，草稿/版本/产物不挪。 */
  const rename = useCallback(
    async (name: string) => {
      if (!project) return;
      const renamedProjectId = project.projectId;
      try {
        const manifests = await renameProjectInIndex(renamedProjectId, name);
        const next = manifests.find((manifest) => manifest.projectId === renamedProjectId);
        if (next) setProject((current) => current?.projectId === renamedProjectId ? next : current);
      } catch (cause) {
        if (projectIdRef.current === renamedProjectId) setProjectError(`改名失败：${String(cause)}`);
      }
    },
    [project],
  );

  // ── R4：项目切换（A/B 对账收口的用户入口）────────────────────────────
  const [allProjects, setAllProjects] = useState<ProjectManifest[] | null>(null);

  /** 打开切换器时拉一次索引（不常驻订阅：项目数量小、改动点少）。 */
  const refreshProjects = useCallback(async (): Promise<ProjectManifest[]> => {
    const manifests = await listProjects();
    setAllProjects(manifests);
    return manifests;
  }, []);

  /** 切换项目：单例 attach 有竞态守卫（先落盘 A 再载 B），这里只负责解析 manifest。 */
  const switchProject = useCallback(
    async (projectId: string): Promise<boolean> => {
      const seq = ++projectSwitchSeq.current;
      try {
        const manifests = await listProjects();
        if (seq !== projectSwitchSeq.current) return false;
        const target = manifests.find((manifest) => manifest.projectId === projectId);
        if (!target) {
          setProjectError(`找不到项目：${projectId}`);
          return false;
        }
        setProject(target);
        setProjectError(null);
        rememberLastProject(target.projectId);
        setAllProjects(manifests);
        return await workspaceGeneration.attach(target.projectId);
      } catch (cause) {
        if (seq === projectSwitchSeq.current) setProjectError(`切换失败：${String(cause)}`);
        return false;
      }
    },
    [],
  );

  /** 新建并切换过去（方案 §4：不弹表单，名称自动生成，可后改）。 */
  const createAndSwitch = useCallback(
    async (name?: string): Promise<boolean> => {
      const seq = ++projectSwitchSeq.current;
      try {
        const manifest = await createProject(name);
        if (seq !== projectSwitchSeq.current) return false;
        setProject(manifest);
        setProjectError(null);
        rememberLastProject(manifest.projectId);
        const attached = await workspaceGeneration.attach(manifest.projectId);
        if (seq !== projectSwitchSeq.current) return false;
        setAllProjects(await listProjects());
        return attached;
      } catch (cause) {
        if (seq === projectSwitchSeq.current) setProjectError(`新建失败：${String(cause)}`);
        return false;
      }
    },
    [],
  );

  const ackNotice = useCallback(() => workspaceGeneration.ackNotice(), []);
  const retryWorkspace = useCallback(
    () => workspaceGeneration.retryWorkspace(projectId),
    [projectId],
  );
  const retryProjectResolution = useCallback(() => setResolveAttempt((previous) => previous + 1), []);
  const retry = useCallback(
    (revisionId: string) => workspaceGeneration.retry(revisionId),
    [],
  );
  const resumeTracking = useCallback(
    (revisionId: string) => workspaceGeneration.resumeTracking(revisionId),
    [],
  );
  const cancel = useCallback(
    (revisionId: string, jobId: string) => workspaceGeneration.cancel(revisionId, jobId),
    [],
  );

  return {
    ready: draftReady,
    project,
    projectError,
    retryProjectResolution,
    rename,
    /** R4：旧创作台画布迁移摘要（无迁移时为 null） */
    migrationNote,
    ackMigration: useCallback(() => setMigrationNote(null), []),
    /** R4：项目切换（A/B 对账在服务层 attach 的竞态守卫里） */
    allProjects,
    refreshProjects,
    switchProject,
    createAndSwitch,
    attaching: snap.attaching,
    attachError: snap.attachError,
    attached: !!projectId && snap.attachedProjectId === projectId,
    retryWorkspace,
    draft,
    setPrompt,
    setParams,
    addRefs,
    removeRef,
    clearRefs,
    continueEdit,
    intent,
    memory,
    updateMemory,
    autoCritique,
    setAutoCritique,
    planning,
    brief,
    setBrief,
    runPlanner,
    routeDecision,
    maxCount: MAX_WORKSPACE_COUNT,
    maxRefs: MAX_WORKSPACE_REFS,
    providerInfo,
    revisions: snap.revisions,
    notice: snap.notice,
    ackNotice,
    saveError: snap.saveError,
    capabilities: snap.capabilities,
    submitting: snap.submitting,
    submit,
    retry,
    resumeTracking,
    cancel,
  };
}
