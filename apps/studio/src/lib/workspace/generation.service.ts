/**
 * 图片工作区的共享执行服务（R2）—— 应用级单例，按 GenerationIntent 组织任务。
 *
 * 对齐 REFACTOR-IMAGE-WORKFLOW-2026-11-17.md §6「执行与保存」：
 * - 页面只订阅；A 项目运行时切到 B / 切页 / 重启，结果仍归原项目。
 * - 提交用幂等 requestId；上一单未落定拒绝新单（防重复计费）。
 * - 超时 = 停止跟踪，不是失败；「继续跟踪」按 job ID 对账。
 * - 轮次/对账/落盘口径与 studioJobTracker 同构，但以 intent 为单位、
 *   支持多引用与修改父链，且**不做画布落点**（结果视图直接从 jobs[].path 渲染，
 *   画布节点接入留给 R3/R4）。
 *
 * 与旧创作台 tracker 的关系：R2 阶段两者并存（旧页面零改动），
 * 后端命令同一套（submit_job/poll_jobs/query_jobs），文档文件互不相干；
 * R4 迁移时以本服务为权威写入方收口。
 *
 * 本服务只经 api 的 Tauri 命令与本机后端交互，不涉及任何外部 URL。
 */
import {
  cancelJob as apiCancelJob,
  getJobCapabilities,
  inTauri,
  pollJobs,
  queryJobs,
  submitJob,
  type JobCapabilities,
  type JobQueryResult,
  type JobView,
} from "../api";
import { isTerminalStatus, jobIsUncertain } from "./revision.model";
import {
  loadRevisions,
  newRevisionId,
  saveRevisions,
  type WorkspaceRevision,
} from "./revision.model";
import {
  MAX_WORKSPACE_COUNT,
  renewRequestId,
  toSubmitPayload,
  validateIntent,
  type GenerationIntent,
} from "./intent.model";

/** 轮询间隔 / 保存防抖 / 跟踪上限 —— 与 studioJobTracker 同值同义。 */
const POLL_MS = 900;
const SAVE_DEBOUNCE_MS = 500;
/** 一张图正常几十秒；超过 10 分钟未落定就停止跟踪（不是失败）。 */
export const WORKSPACE_TIMEOUT_MS = 10 * 60_000;
/** query_jobs 单批上限（t1 约定 ≤256）。 */
const QUERY_CHUNK = 256;

export type WorkspaceSnapshot = {
  projectId: string | null;
  /** 项目版本链已加载并对账，只有匹配时才允许提交。 */
  attachedProjectId: string | null;
  attaching: boolean;
  attachError: string | null;
  revisions: WorkspaceRevision[];
  /** 需要让用户知道的消息（对账失败/防重复拦截等），页面取走后 ack */
  notice: string | null;
  capabilities: JobCapabilities | null;
  submitting: boolean;
  /** 版本链落盘状态：null = 已保存/无待写；字符串 = 最近一次写失败的原因 */
  saveError: string | null;
};

class WorkspaceGenerationService {
  private projectId: string | null = null;
  private revisions: WorkspaceRevision[] = [];
  private notice: string | null = null;
  private capabilities: JobCapabilities | null = null;
  private submitting = false;
  private saveError: string | null = null;

  private listeners = new Set<() => void>();
  private snapshot: WorkspaceSnapshot = {
    projectId: null,
    attachedProjectId: null,
    attaching: false,
    attachError: null,
    revisions: [],
    notice: null,
    capabilities: null,
    submitting: false,
    saveError: null,
  };

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  /** attach 竞态守卫：切项目/StrictMode 双挂载时，过期的加载不得覆盖新状态。 */
  private attachSeq = 0;
  /** 项目 id 写入早于异步版本加载；只有 load + reconcile 完成后才允许提交。 */
  private attachedProjectId: string | null = null;
  private desiredProjectId: string | null = null;
  private attaching = false;
  private attachError: string | null = null;
  private attachPromise: Promise<boolean> | null = null;
  private attachPromiseProjectId: string | null = null;
  private activated = false;
  /** 项目切换等待正在提交的请求归档，避免回包写入新项目版本链。 */
  private submitSettled: Promise<void> | null = null;
  private resolveSubmitSettled: (() => void) | null = null;
  private savePromise: Promise<boolean> | null = null;

  // ── React 绑定（useSyncExternalStore）─────────────────────────────────

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): WorkspaceSnapshot => this.snapshot;

  private emit() {
    this.snapshot = {
      projectId: this.projectId,
      attachedProjectId: this.attachedProjectId,
      attaching: this.attaching,
      attachError: this.attachError,
      revisions: this.revisions,
      notice: this.notice,
      capabilities: this.capabilities,
      submitting: this.submitting,
      saveError: this.saveError,
    };
    for (const listener of this.listeners) listener();
  }

  private setNotice(message: string | null) {
    this.notice = message;
    this.emit();
  }

  /** 页面把消息取走后确认，避免同一条反复弹。 */
  ackNotice() {
    if (this.notice !== null) {
      this.notice = null;
      this.emit();
    }
  }

  // ── 生命周期 ──────────────────────────────────────────────────────────

  /** App 根部 Provider 调用（幂等）：探测能力，并恢复最近项目的跟踪。 */
  activate() {
    if (this.activated) return;
    this.activated = true;
    if (!inTauri) return;
    void this.refreshCapabilities();
  }

  private async refreshCapabilities() {
    try {
      this.capabilities = await getJobCapabilities();
    } catch {
      // 探测失败就保持 null：界面按「未知」如实处理，不假装支持取消
      this.capabilities = null;
    }
    this.emit();
  }

  /**
   * 绑定项目：加载版本链 → 按 job ID 对账 → 需要时恢复轮询。
   * 同一项目重复绑定直接返回（不重复加载）。
   */
  attach(projectId: string): Promise<boolean> {
    if (this.projectId === projectId && this.attachedProjectId === projectId && !this.attaching) {
      this.ensurePolling();
      return Promise.resolve(true);
    }
    if (this.attaching && this.attachPromiseProjectId === projectId && this.attachPromise) {
      return this.attachPromise;
    }
    const promise = this.attachProject(projectId);
    this.attachPromise = promise;
    this.attachPromiseProjectId = projectId;
    void promise.then(() => {
      if (this.attachPromise === promise) {
        this.attachPromise = null;
        this.attachPromiseProjectId = null;
      }
    }, () => {
      if (this.attachPromise === promise) {
        this.attachPromise = null;
        this.attachPromiseProjectId = null;
      }
    });
    return promise;
  }

  private async attachProject(projectId: string): Promise<boolean> {
    const seq = ++this.attachSeq;
    this.desiredProjectId = projectId;
    this.attaching = true;
    this.attachError = null;
    this.attachedProjectId = null;
    this.notice = null;
    this.stopPolling();
    this.emit();
    if (this.submitting && this.submitSettled) await this.submitSettled;
    if (seq !== this.attachSeq) return false;
    if (!inTauri) {
      // 浏览器预览：没有后端，不加载不持久化（与旧创作台行为一致）
      if (this.projectId !== projectId) {
        this.revisions = [];
        this.projectId = projectId;
      }
      this.attachedProjectId = projectId;
      this.attaching = false;
      this.emit();
      return true;
    }
    // 上一项目先落盘，防止把 A 的版本写进 B 的文件
    if (this.projectId !== null && !(await this.flushSave())) {
      if (seq === this.attachSeq) {
        this.attachError = this.saveError ?? "当前项目版本尚未保存，切换已暂停。";
        this.attaching = false;
        this.emit();
      }
      return false;
    }
    if (seq !== this.attachSeq) return false;
    this.projectId = projectId;
    this.revisions = [];
    this.emit();
    try {
      const { revisions, note } = await loadRevisions(projectId);
      if (seq !== this.attachSeq) return false;
      this.revisions = revisions;
      // 重启/回页对账：先按 job ID 问后端账本，再决定落定/续跟踪
      await this.reconcileLoaded(seq);
      if (seq !== this.attachSeq) return false;
      this.ensurePolling();
      if (note) this.setNotice(note);
      this.attachedProjectId = projectId;
      this.attaching = false;
      this.attachError = null;
      this.emit();
      // 对账产生的修正尽量落盘；失败仍保留 dirty，并提供显式重试。
      await this.flushSave();
      return seq === this.attachSeq && this.attachedProjectId === projectId;
    } catch (cause) {
      if (seq !== this.attachSeq) return false;
      this.attachError = `版本记录加载失败：${String(cause)}`;
      this.attachedProjectId = null;
      this.attaching = false;
      this.emit();
      return false;
    }
  }

  // ── 持久化 ────────────────────────────────────────────────────────────

  private scheduleSave() {
    this.dirty = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flushSave(), SAVE_DEBOUNCE_MS);
  }

  /** 落盘当前项目的版本链。写失败如实进 saveError —— 不能只进控制台。 */
  flushSave = async (): Promise<boolean> => {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.savePromise) {
      const previousSaved = await this.savePromise;
      if (!previousSaved) return false;
      return this.dirty ? this.flushSave() : true;
    }
    if (!this.dirty || !inTauri || this.projectId === null) return true;
    const projectId = this.projectId;
    const revisions = this.revisions;
    this.dirty = false;
    const saving = (async () => {
      try {
        await saveRevisions(projectId, revisions);
        if (this.projectId === projectId && this.saveError !== null) {
          this.saveError = null;
          this.emit();
        }
        return true;
      } catch (cause) {
        // 保留 dirty，项目切换会停住；用户修复权限/磁盘后可以重试，不丢内存版本。
        if (this.projectId === projectId) {
          this.dirty = true;
          this.saveError = `版本保存失败：${String(cause)}`;
          this.emit();
        }
        return false;
      }
    })();
    this.savePromise = saving;
    const saved = await saving;
    if (this.savePromise === saving) this.savePromise = null;
    if (!saved) return false;
    // 新变化可能在写盘期间进入；同一项目继续串行保存最新快照。
    if (this.dirty && this.projectId === projectId) return this.flushSave();
    return true;
  };

  /** 保存失败或项目加载失败后，重试当前界面所选项目的切换/持久化。 */
  retryWorkspace = async (projectId?: string | null): Promise<boolean> => {
    const target = projectId ?? this.desiredProjectId ?? this.projectId;
    if (target && (this.projectId !== target || this.attachedProjectId !== target)) {
      return this.attach(target);
    }
    return this.flushSave();
  };

  // ── 对账（query_jobs 与 poll_jobs 同源，持久账本）────────────────────

  /** 把查询结果按 job ID 应用到版本；onlyPending=true 时不动已终态的 job。 */
  private applyQueryResults(results: JobQueryResult[], onlyPending: boolean) {
    const byId = new Map(results.map((result) => [result.id, result]));
    let changed = false;
    const next = this.revisions.map((revision) => {
      let revisionChanged = false;
      const jobs = revision.jobs.map((job) => {
        const result = byId.get(job.jobId);
        if (!result) return job;
        if (onlyPending && isTerminalStatus(job.status)) return job;
        if (!result.found || !result.job) {
          // 后端账本查无此 job：这才标中断（不编造后端状态）
          if (job.status === "失败" && /查无/.test(job.message ?? "")) return job;
          revisionChanged = true;
          return {
            ...job,
            status: "失败",
            message: "后端账本中查无此 job（可能未提交成功，或记录已被清理）",
          };
        }
        const live = result.job;
        if (
          live.status === job.status &&
          (live.resultPath ?? null) === job.path &&
          (live.message ?? null) === job.message
        ) {
          return job;
        }
        revisionChanged = true;
        return {
          ...job,
          status: live.status,
          path: live.resultPath ?? job.path,
          // 消息以后端为准：null 即清空旧文案，否则旧「中断」说明会残留
          message: live.message,
        };
      });
      if (!revisionChanged) return revision;
      changed = true;
      const settled = jobs.every((job) => isTerminalStatus(job.status));
      return {
        ...revision,
        jobs,
        settled,
        trackingStopped: settled ? false : revision.trackingStopped,
      };
    });
    if (changed) {
      this.revisions = next;
      this.scheduleSave();
      this.emit();
    }
  }

  private async queryInChunks(ids: string[], expectedSeq = this.attachSeq): Promise<JobQueryResult[] | null> {
    const all: JobQueryResult[] = [];
    for (let index = 0; index < ids.length; index += QUERY_CHUNK) {
      try {
        const results = await queryJobs(ids.slice(index, index + QUERY_CHUNK));
        if (expectedSeq !== this.attachSeq) return null;
        all.push(...results);
      } catch (cause) {
        if (expectedSeq === this.attachSeq) {
          this.setNotice(`任务对账失败：${String(cause)}（可稍后点「继续跟踪」重试）`);
        }
        return null;
      }
    }
    return all;
  }

  /** 加载后对账：未落定的、以及结果「不确定」的，都先按 job ID 问后端账本。 */
  private async reconcileLoaded(expectedSeq: number) {
    const targets = this.revisions.filter(
      (revision) => !revision.settled || revision.jobs.some(jobIsUncertain),
    );
    const ids = [...new Set(targets.flatMap((revision) => revision.jobs.map((job) => job.jobId)))];
    if (ids.length === 0) return;
    const results = await this.queryInChunks(ids, expectedSeq);
    if (expectedSeq === this.attachSeq && results) this.applyQueryResults(results, false);
  }

  // ── 轮询 ──────────────────────────────────────────────────────────────

  /** 有「未落定且在跟踪」的版本才轮询；全部落定/停止跟踪自动停表。 */
  private ensurePolling() {
    const active = this.revisions.some(
      (revision) => !revision.settled && !revision.trackingStopped,
    );
    if (active && this.pollTimer === null && inTauri) {
      const projectId = this.projectId;
      const seq = this.attachSeq;
      this.pollTimer = setInterval(() => void this.pollTick(projectId, seq), POLL_MS);
    } else if (!active && this.pollTimer !== null) {
      this.stopPolling();
    }
  }

  private stopPolling() {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async pollTick(projectId: string | null, expectedSeq: number) {
    if (!inTauri || !projectId || expectedSeq !== this.attachSeq || projectId !== this.projectId) return;
    let live: JobView[];
    try {
      live = await pollJobs();
    } catch {
      return; // 瞬时失败：下一拍再试，不改版本状态
    }
    if (expectedSeq !== this.attachSeq || projectId !== this.projectId) return;
    const byId = new Map(live.map((job) => [job.id, job]));
    const missing: string[] = [];
    const now = Date.now();
    let changed = false;
    const next = this.revisions.map((revision) => {
      if (revision.settled || revision.trackingStopped) return revision;
      let revisionChanged = false;
      const jobs = revision.jobs.map((job) => {
        if (isTerminalStatus(job.status)) return job;
        const view = byId.get(job.jobId);
        if (!view) {
          missing.push(job.jobId);
          return job;
        }
        if (
          view.status === job.status &&
          (view.resultPath ?? null) === job.path &&
          (view.message ?? null) === job.message
        ) {
          return job;
        }
        revisionChanged = true;
        return {
          ...job,
          status: view.status,
          path: view.resultPath ?? job.path,
          message: view.message,
        };
      });
      const settled = jobs.every((job) => isTerminalStatus(job.status));
      // 超时上限：到点只是「停止跟踪」，job 状态按后端原样保留，不谎报失败。
      if (!settled && now - (revision.trackedAt || revision.ts) > WORKSPACE_TIMEOUT_MS) {
        changed = true;
        return { ...revision, jobs, trackingStopped: true };
      }
      if (!revisionChanged && !settled) return revision;
      changed = true;
      return { ...revision, jobs, settled: settled || revision.settled };
    });
    if (changed) {
      this.revisions = next;
      this.scheduleSave();
      this.emit();
    }
    if (missing.length > 0) {
      const results = await this.queryInChunks([...new Set(missing)], expectedSeq);
      if (expectedSeq === this.attachSeq && projectId === this.projectId && results) {
        this.applyQueryResults(results, true);
      }
      this.ensurePolling();
    } else {
      this.ensurePolling();
    }
  }

  // ── 用户操作 ──────────────────────────────────────────────────────────

  /**
   * 提交一个意图：一次 submitJob，整批 job 归入一个 Revision。
   * 防重复（submitting / 未落定）与校验都在这里把关，页面不用重复实现。
   */
  async submit(intent: GenerationIntent, parentRevisionId: string | null): Promise<boolean> {
    if (!this.projectId || this.attachedProjectId !== this.projectId) {
      this.setNotice("工作区还没就绪，稍候再试");
      return false;
    }
    if (intent.projectId !== this.projectId) {
      this.setNotice("当前项目已切换，请确认输入内容后再提交");
      return false;
    }
    const invalid = validateIntent(intent, MAX_WORKSPACE_COUNT);
    if (invalid) {
      this.setNotice(invalid);
      return false;
    }
    if (this.submitting) {
      this.setNotice("正在提交上一单，请稍候");
      return false;
    }
    // 上一单还没落定（含停止跟踪：后端可能仍在跑）不接新单。
    // 按钮有 busy 禁用，但 Ctrl+Enter 会绕过它，防护必须做在这里。
    if (this.revisions.some((revision) => !revision.settled)) {
      this.setNotice(
        "上一单还没落定（后端可能仍在运行）。等它落定，或先点「继续跟踪」对账，再发下一单，避免重复下单",
      );
      return false;
    }
    this.submitting = true;
    this.submitSettled = new Promise<void>((resolve) => {
      this.resolveSubmitSettled = resolve;
    });
    this.emit();
    const now = Date.now();
    const revision: WorkspaceRevision = {
      id: newRevisionId(),
      ts: now,
      intent,
      parentRevisionId,
      jobs: [],
      settled: false,
      error: null,
      trackingStopped: false,
      trackedAt: now,
    };
    try {
      const ids = await submitJob(toSubmitPayload(intent));
      if (!ids || ids.length === 0) {
        revision.error = "这是浏览器预览，生成需要桌面版（Tauri）";
        revision.settled = true;
        this.revisions = [...this.revisions, revision];
        this.scheduleSave();
        this.setNotice(revision.error);
        return false;
      }
      revision.jobs = ids.map((id) => ({
        jobId: id,
        status: "排队中",
        path: null,
        message: null,
        nodeId: null,
      }));
    } catch (cause) {
      revision.error = String(cause);
      revision.settled = true;
      this.revisions = [...this.revisions, revision];
      this.scheduleSave();
      this.setNotice(revision.error);
      return false;
    } finally {
      this.submitting = false;
      this.emit();
      this.resolveSubmitSettled?.();
      this.resolveSubmitSettled = null;
      this.submitSettled = null;
    }
    this.revisions = [...this.revisions, revision];
    this.scheduleSave();
    this.ensurePolling();
    this.emit();
    return true;
  }

  /**
   * 重试 = 用同样的意图再开一版（新 requestId，新的一批 job）。
   * 原 job 结果不确定（中断/找不到）时先按 job ID 对账：
   * 仍在运行就恢复跟踪、拒绝重复下单；确认已终态才确认重新下单。
   */
  async retry(revisionId: string): Promise<void> {
    const projectId = this.projectId;
    const expectedSeq = this.attachSeq;
    if (!projectId || this.attachedProjectId !== projectId) {
      this.setNotice("工作区还没就绪，稍候再试");
      return;
    }
    if (this.submitting) {
      this.setNotice("正在提交上一单，请稍候");
      return;
    }
    if (this.revisions.some((revision) => !revision.settled)) {
      this.setNotice("上一单还没落定（后端可能仍在运行）。先点「继续跟踪」对账，不要重复下单");
      return;
    }
    const origin = this.revisions.find((revision) => revision.id === revisionId);
    if (!origin) return;
    const uncertain = origin.jobs.filter(jobIsUncertain);
    if (uncertain.length > 0 && inTauri) {
      try {
        const results = await queryJobs(uncertain.map((job) => job.jobId));
        if (expectedSeq !== this.attachSeq || projectId !== this.projectId) return;
        this.applyQueryResults(results, false);
        const refreshed = this.revisions.find((revision) => revision.id === revisionId);
        if (refreshed && !refreshed.settled) {
          // 复活必须重置跟踪基准：误标版本的 trackedAt 往往早于 10 分钟
          this.revisions = this.revisions.map((revision) =>
            revision.id === revisionId
              ? { ...revision, trackingStopped: false, trackedAt: Date.now() }
              : revision,
          );
          this.setNotice("原任务仍在后端运行，已恢复跟踪，未重复下单");
          this.ensurePolling();
          this.scheduleSave();
          return;
        }
      } catch (cause) {
        if (expectedSeq !== this.attachSeq || projectId !== this.projectId) return;
        this.setNotice(
          `重试前对账失败：${String(cause)}。为免重复下单，请先确认原任务状态（可重新进入工作区自动对账）`,
        );
        return;
      }
    }
    // 重复提交确认：如实给出模型/数量/上限；估算不了金额就不报假价格
    const provider = this.capabilities?.provider ?? "当前模型";
    const confirmed = window.confirm(
      `重新下单会再次计费：\n模型：${provider}\n数量：${origin.intent.params.count} 张（单次上限 ${MAX_WORKSPACE_COUNT} 张）\n无法在此估算具体金额，以所选模型实际计费为准。\n\n确认用相同的描述、参数和参考图再出一批？`,
    );
    if (!confirmed) return;
    const { parentRevisionId } = origin;
    await this.submit(renewRequestId(origin.intent), parentRevisionId);
  }

  /** 继续跟踪：按 job ID 重新对账，重置超时基准，未落定则恢复轮询。 */
  async resumeTracking(revisionId: string): Promise<void> {
    const projectId = this.projectId;
    const expectedSeq = this.attachSeq;
    if (!projectId || this.attachedProjectId !== projectId) return;
    const revision = this.revisions.find((item) => item.id === revisionId);
    if (!revision || revision.settled) return;
    this.revisions = this.revisions.map((item) =>
      item.id === revisionId ? { ...item, trackingStopped: false, trackedAt: Date.now() } : item,
    );
    this.emit();
    const ids = revision.jobs
      .filter((job) => !isTerminalStatus(job.status))
      .map((job) => job.jobId);
    if (ids.length > 0 && inTauri) {
      try {
        const results = await queryJobs(ids);
        if (expectedSeq !== this.attachSeq || projectId !== this.projectId) return;
        this.applyQueryResults(results, true);
      } catch (cause) {
        if (expectedSeq !== this.attachSeq || projectId !== this.projectId) return;
        this.setNotice(`对账失败：${String(cause)}（已恢复轮询，稍后自动重试）`);
      }
    }
    this.ensurePolling();
    this.scheduleSave();
  }

  /** 取消一个 job：排队中可取消；运行中能否取消由后端能力决定（错误原样显示）。 */
  async cancel(revisionId: string, jobId: string): Promise<void> {
    const projectId = this.projectId;
    const expectedSeq = this.attachSeq;
    try {
      await apiCancelJob(jobId);
      if (expectedSeq !== this.attachSeq || projectId !== this.projectId) return;
      this.revisions = this.revisions.map((revision) => {
        if (revision.id !== revisionId) return revision;
        const jobs = revision.jobs.map((job) =>
          job.jobId === jobId ? { ...job, status: "已取消" } : job,
        );
        return { ...revision, jobs, settled: jobs.every((job) => isTerminalStatus(job.status)) };
      });
      this.scheduleSave();
      this.ensurePolling();
      this.emit();
    } catch (cause) {
      if (expectedSeq === this.attachSeq && projectId === this.projectId) {
        this.setNotice(String(cause));
      }
    }
  }
}

/** 应用级单例：App 根部 Provider 激活，工作区页通过 hook 绑定。 */
export const workspaceGeneration = new WorkspaceGenerationService();
