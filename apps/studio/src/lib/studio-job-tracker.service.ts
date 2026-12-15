/**
 * 创作台任务跟踪器 —— 应用级单例服务（不随 StudioPage 卸载而销毁）。
 *
 * 为什么提升到应用级：早先轮次与轮询挂在 StudioPage 的 hook 里，切页即卸载，
 * 未落定的轮次被误标「应用重启，任务中断」，超时后重进也不继续跟踪，
 * 用户看不到已生成的结果，重试又重复下单。现在：
 *
 * - 轮次、轮询、对账、持久化都收在这个单例里；App 根部挂 Provider 激活它，
 *   StudioPage 只是它的 React 绑定（use-studio-turns.hook）。
 * - 切页不中断：页面卸载只摘掉「结果落画布」的 sink，轮询继续；
 *   回页重新挂 sink，把期间完成的结果补落画布（nodeId 幂等，只落一次）。
 * - 超时 ≠ 失败：10 分钟未落定 → trackingStopped（停止跟踪），与 settled 分离；
 *   「继续跟踪」按 job ID 调 query_jobs 重新对账后恢复轮询，不谎报失败。
 * - 重启对账：加载轮次先按 job ID 查后端持久账本（t1），后端有最终态就如实显示，
 *   查无此 job 才标中断；不再无条件把未落定轮次标失败。
 * - 防重复下单：上一轮未落定（含停止跟踪）时拒绝新轮与重试；
 *   重试前原 job 结果不确定的，先对账，仍在运行就恢复跟踪而不是重新下单。
 * - 取消如实：排队中可取消；运行中是否可取消由 job_capabilities 决定，
 *   不支持就明说任务仍在后端运行。
 *
 * 本服务只经 api-jobs 的 Tauri 命令与本机后端交互，不涉及任何外部 URL。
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
} from "./api";
import {
  isTerminalStatus,
  jobIsUncertain,
  loadDoc,
  newTurnId,
  saveDoc,
  type ImageRef,
  type StudioTurn,
  type TurnJob,
} from "./studioTurns";

/** 结果落画布：由 StudioPage 挂载期间提供，返回节点 id；页面不在时为 null。 */
export type PlaceResult = (turn: StudioTurn, job: TurnJob, path: string) => string | null;

export type TrackerSnapshot = {
  turns: StudioTurn[];
  base: ImageRef | null;
  boardName: string | null;
  /** 需要让用户知道的消息（保存失败/对账失败/防重复拦截等），页面挂载后取走 */
  notice: string | null;
  capabilities: JobCapabilities | null;
  submitting: boolean;
};

const POLL_MS = 900;
const SAVE_DEBOUNCE_MS = 500;
/** 跟踪上限：一张图正常几十秒；超过 10 分钟未落定就停止跟踪（不是失败）。 */
export const TURN_TIMEOUT_MS = 10 * 60_000;
/** 单次下单张数上限（与参数 chip 的可选值一致）。 */
export const MAX_TURN_COUNT = 4;
/** query_jobs 单批上限（t1 约定 ≤256）。 */
const QUERY_CHUNK = 256;
/** 画布文档记住的最近画布名（与 use-canvas-document 同一把钥匙）。 */
const LAST_BOARD_KEY = "canvas:last";

export type SubmitInput = {
  prompt: string;
  ratio: string;
  longEdge: number;
  count: number;
  source: ImageRef | null;
};

class StudioJobTracker {
  private turns: StudioTurn[] = [];
  private base: ImageRef | null = null;
  private boardName: string | null = null;
  private notice: string | null = null;
  private capabilities: JobCapabilities | null = null;
  private submitting = false;

  private sink: PlaceResult | null = null;
  private listeners = new Set<() => void>();
  private snapshot: TrackerSnapshot = {
    turns: [],
    base: null,
    boardName: null,
    notice: null,
    capabilities: null,
    submitting: false,
  };

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  /** attach 竞态守卫：切画布/StrictMode 双挂载时，过期的加载不得覆盖新状态。 */
  private attachSeq = 0;
  private activated = false;

  // ── React 绑定（useSyncExternalStore）─────────────────────────────────

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): TrackerSnapshot => this.snapshot;

  private emit() {
    this.snapshot = {
      turns: this.turns,
      base: this.base,
      boardName: this.boardName,
      notice: this.notice,
      capabilities: this.capabilities,
      submitting: this.submitting,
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

  /** App 根部 Provider 调用（幂等）：探测能力，并按最近画布恢复跟踪。 */
  activate() {
    if (this.activated) return;
    this.activated = true;
    if (!inTauri) return;
    void this.refreshCapabilities();
    // 重启后即使还没进创作台，也先把上一会话的轮次对账/续跟踪起来
    const last = window.localStorage.getItem(LAST_BOARD_KEY) ?? "默认";
    void this.attach(last, null);
  }

  private async refreshCapabilities() {
    try {
      this.capabilities = await getJobCapabilities();
      this.emit();
    } catch {
      // 探测失败就保持 null：界面按「未知」如实处理，不假装支持取消
      this.capabilities = null;
    }
  }

  /**
   * 绑定画布：StudioPage 就绪时调用（sink 为落画布回调），
   * activate 恢复跟踪时 sink 传 null。同一画布重复绑定只换 sink，不重载。
   */
  async attach(boardName: string, sink: PlaceResult | null): Promise<void> {
    if (sink) this.sink = sink;
    if (!inTauri) {
      // 浏览器预览：没有后端，不加载不持久化（与旧行为一致）；换画布清空演示轮次
      if (this.boardName !== boardName) {
        this.turns = [];
        this.base = null;
      }
      this.boardName = boardName;
      this.emit();
      return;
    }
    if (this.boardName === boardName) {
      // 同一画布（含正在加载中的）：挂上 sink，把已完成未落画布的结果补上
      this.sweepPlacements();
      this.ensurePolling();
      return;
    }
    const seq = ++this.attachSeq;
    // 上一张画布先落盘，防止把 A 的轮次写进 B 的文件
    if (this.boardName !== null) await this.flushSave();
    if (seq !== this.attachSeq) return;
    this.boardName = boardName;
    this.turns = [];
    this.base = null;
    this.emit();
    try {
      const { doc, note } = await loadDoc(boardName);
      if (seq !== this.attachSeq) return;
      this.turns = doc.turns;
      this.base = doc.base;
      // 重启/回页对账：先按 job ID 问后端账本，再决定落定/续跟踪
      await this.reconcileLoaded();
      if (seq !== this.attachSeq) return;
      this.dirty = true;
      this.sweepPlacements();
      this.ensurePolling();
      this.emit();
      await this.flushSave();
      if (note) this.setNotice(note);
    } catch (cause) {
      if (seq !== this.attachSeq) return;
      this.setNotice(`轮次加载失败：${String(cause)}`);
    }
  }

  /** StudioPage 卸载：只摘 sink，轮询与轮次继续（切页不中断）。 */
  detach(sink: PlaceResult | null) {
    if (sink !== null && this.sink === sink) this.sink = null;
    void this.flushSave();
  }

  // ── 持久化 ────────────────────────────────────────────────────────────

  private scheduleSave() {
    this.dirty = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flushSave(), SAVE_DEBOUNCE_MS);
  }

  /** 落盘当前轮次。写失败如实报 UI —— 不能只进控制台。 */
  flushSave = async (): Promise<void> => {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty || !inTauri || this.boardName === null) return;
    this.dirty = false;
    try {
      await saveDoc(this.boardName, {
        version: 1,
        board: this.boardName,
        turns: this.turns,
        base: this.base,
      });
    } catch (cause) {
      this.setNotice(`轮次保存失败：${String(cause)}`);
    }
  };

  // ── 对账（t1：query_jobs 与 poll_jobs 同源，持久账本）─────────────────

  /** 把查询结果按 job ID 应用到轮次；onlyPending=true 时不动已终态的 job。 */
  private applyQueryResults(results: JobQueryResult[], onlyPending: boolean) {
    const byId = new Map(results.map((result) => [result.id, result]));
    let changed = false;
    const next = this.turns.map((turn) => {
      let turnChanged = false;
      const jobs = turn.jobs.map((job) => {
        const result = byId.get(job.jobId);
        if (!result) return job;
        if (onlyPending && isTerminalStatus(job.status)) return job;
        if (!result.found || !result.job) {
          // 后端账本查无此 job：这才标中断（不编造后端状态）
          if (job.status === "失败" && /查无/.test(job.message ?? "")) return job;
          turnChanged = true;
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
        turnChanged = true;
        return {
          ...job,
          status: live.status,
          path: live.resultPath ?? job.path,
          // 消息以后端为准：null 即清空旧文案，否则旧「中断」说明会残留到
          // 完成态，卡片误显「完成但有警告」（不谎报）。
          message: live.message,
        };
      });
      if (!turnChanged) return turn;
      changed = true;
      const settled = jobs.every((job) => isTerminalStatus(job.status));
      return {
        ...turn,
        jobs,
        settled,
        trackingStopped: settled ? false : turn.trackingStopped,
      };
    });
    if (changed) {
      this.turns = next;
      this.scheduleSave();
      this.emit();
    }
  }

  private async queryInChunks(ids: string[]): Promise<JobQueryResult[] | null> {
    const all: JobQueryResult[] = [];
    for (let index = 0; index < ids.length; index += QUERY_CHUNK) {
      try {
        const results = await queryJobs(ids.slice(index, index + QUERY_CHUNK));
        all.push(...results);
      } catch (cause) {
        this.setNotice(`任务对账失败：${String(cause)}（可稍后点「继续跟踪」重试）`);
        return null;
      }
    }
    return all;
  }

  /**
   * 加载后对账：未落定的轮次、以及旧版本误标「中断/找不到」的已落定轮次，
   * 都先按 job ID 问后端账本 —— 有最终态如实显示，查无才标中断。
   */
  private async reconcileLoaded() {
    const targets = this.turns.filter(
      (turn) => !turn.settled || turn.jobs.some(jobIsUncertain),
    );
    const ids = [...new Set(targets.flatMap((turn) => turn.jobs.map((job) => job.jobId)))];
    if (ids.length === 0) return;
    const results = await this.queryInChunks(ids);
    if (results) this.applyQueryResults(results, false);
  }

  /** 轮询时内存表里没有的 job：查持久账本再下结论，不直接标失败。 */
  private async reconcileMissing(ids: string[]) {
    const results = await this.queryInChunks(ids);
    if (results) this.applyQueryResults(results, true);
    this.sweepPlacements();
    this.ensurePolling();
  }

  // ── 轮询 ──────────────────────────────────────────────────────────────

  /** 有「未落定且在跟踪」的轮次才轮询；全部落定/停止跟踪自动停表。 */
  private ensurePolling() {
    const active = this.turns.some((turn) => !turn.settled && !turn.trackingStopped);
    if (active && this.pollTimer === null && inTauri) {
      this.pollTimer = setInterval(() => void this.pollTick(), POLL_MS);
    } else if (!active && this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async pollTick() {
    if (!inTauri) return;
    let live: JobView[];
    try {
      live = await pollJobs();
    } catch {
      return; // 瞬时失败：下一拍再试，不改轮次状态
    }
    const byId = new Map(live.map((job) => [job.id, job]));
    const missing: string[] = [];
    const now = Date.now();
    let changed = false;
    const next = this.turns.map((turn) => {
      if (turn.settled || turn.trackingStopped) return turn;
      let turnChanged = false;
      const jobs = turn.jobs.map((job) => {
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
        turnChanged = true;
        return {
          ...job,
          status: view.status,
          path: view.resultPath ?? job.path,
          // 消息以后端为准：null 即清空旧文案（同 applyQueryResults，不谎报）。
          message: view.message,
        };
      });
      const settled = jobs.every((job) => isTerminalStatus(job.status));
      // 超时上限：到点只是「停止跟踪」，job 状态按后端原样保留，不谎报失败。
      if (!settled && now - (turn.trackedAt ?? turn.ts) > TURN_TIMEOUT_MS) {
        changed = true;
        return { ...turn, jobs, trackingStopped: true };
      }
      if (!turnChanged && !settled) return turn;
      changed = true;
      return { ...turn, jobs, settled: settled || turn.settled };
    });
    if (changed) {
      this.turns = next;
      this.scheduleSave();
      this.emit();
    }
    if (missing.length > 0) {
      await this.reconcileMissing([...new Set(missing)]);
    }
    this.sweepPlacements();
    this.ensurePolling();
  }

  // ── 结果落画布（nodeId 幂等）──────────────────────────────────────────

  /** 把已完成但还没落画布的结果补上；sink 不在（页面未挂载）就等回页再落。 */
  private sweepPlacements() {
    const sink = this.sink;
    if (!sink) return;
    let changed = false;
    const next = this.turns.map((turn) => {
      let turnChanged = false;
      const jobs = turn.jobs.map((job) => {
        if (job.status !== "完成" || !job.path || job.nodeId) return job;
        const nodeId = sink(turn, job, job.path);
        if (!nodeId) return job;
        turnChanged = true;
        return { ...job, nodeId };
      });
      if (!turnChanged) return turn;
      changed = true;
      return { ...turn, jobs };
    });
    if (changed) {
      this.turns = next;
      this.scheduleSave();
      this.emit();
    }
  }

  // ── 用户操作 ──────────────────────────────────────────────────────────

  /** 提交一轮：一次 submitJob，整批 ids 归入这一轮。未落定时拒绝（防重复下单）。 */
  async submit(input: SubmitInput): Promise<boolean> {
    const text = input.prompt.trim();
    if (!text) {
      this.setNotice("先写一句画面描述");
      return false;
    }
    if (this.submitting) {
      this.setNotice("正在提交上一单，请稍候");
      return false;
    }
    // 上一轮还没落定（含停止跟踪：后端可能仍在跑）不接新轮。
    // 按钮有 busy 禁用，但 Ctrl+Enter 会绕过它，防护必须做在这里。
    if (this.turns.some((turn) => !turn.settled)) {
      this.setNotice(
        "上一轮还没落定（后端可能仍在运行）。等它落定，或先点「继续跟踪」对账，再发下一轮，避免重复下单",
      );
      return false;
    }
    const count = Math.min(Math.max(1, Math.floor(input.count)), MAX_TURN_COUNT);
    this.submitting = true;
    this.emit();
    const now = Date.now();
    const turn: StudioTurn = {
      id: newTurnId(),
      ts: now,
      prompt: text,
      ratio: input.ratio,
      longEdge: input.longEdge,
      count,
      source: input.source,
      jobs: [],
      settled: false,
      error: null,
      trackingStopped: false,
      trackedAt: now,
    };
    try {
      const ids = await submitJob({
        prompt: text,
        ratio: input.ratio,
        longEdge: input.longEdge,
        count,
        sourceImage: input.source?.path ?? null,
      });
      if (!ids || ids.length === 0) {
        turn.error = "这是浏览器预览，生成需要桌面版（Tauri）";
        turn.settled = true;
        this.turns = [...this.turns, turn];
        this.scheduleSave();
        this.setNotice(turn.error);
        return false;
      }
      turn.jobs = ids.map<TurnJob>((id) => ({
        jobId: id,
        status: "排队中",
        path: null,
        message: null,
        nodeId: null,
      }));
    } catch (cause) {
      turn.error = String(cause);
      turn.settled = true;
      this.turns = [...this.turns, turn];
      this.scheduleSave();
      this.setNotice(turn.error);
      return false;
    } finally {
      this.submitting = false;
      this.emit();
    }
    this.turns = [...this.turns, turn];
    this.scheduleSave();
    this.ensurePolling();
    this.emit();
    return true;
  }

  /**
   * 重试 = 用同样的参数/引用再开一轮（新的一批 job）。
   * 原 job 结果不确定（中断/找不到）时先按 job ID 对账：
   * 仍在运行就恢复跟踪、拒绝重复下单；确认已终态才弹确认重新下单。
   */
  async retry(turnId: string): Promise<void> {
    if (this.submitting) {
      this.setNotice("正在提交上一单，请稍候");
      return;
    }
    if (this.turns.some((turn) => !turn.settled)) {
      this.setNotice("上一轮还没落定（后端可能仍在运行）。先点「继续跟踪」对账，不要重复下单");
      return;
    }
    const origin = this.turns.find((turn) => turn.id === turnId);
    if (!origin) return;
    const uncertain = origin.jobs.filter(jobIsUncertain);
    if (uncertain.length > 0 && inTauri) {
      try {
        const results = await queryJobs(uncertain.map((job) => job.jobId));
        this.applyQueryResults(results, false);
        // 对账揭示的完成结果立即落画布：无论该轮复活还是仍落定都要 sweep，
        // 否则已落定轮次里「其实已完成」的结果要等下次进页面才落节点。
        this.sweepPlacements();
        const refreshed = this.turns.find((turn) => turn.id === turnId);
        if (refreshed && !refreshed.settled) {
          // 复活必须重置跟踪基准：误标轮次的 ts 往往早于 10 分钟，
          // 不重置的话下一拍 pollTick 又会立刻停跟踪，「已恢复跟踪」就成谎话。
          this.turns = this.turns.map((turn) =>
            turn.id === turnId
              ? { ...turn, trackingStopped: false, trackedAt: Date.now() }
              : turn,
          );
          this.setNotice("原任务仍在后端运行，已恢复跟踪，未重复下单");
          this.ensurePolling();
          this.scheduleSave();
          return;
        }
      } catch (cause) {
        this.setNotice(
          `重试前对账失败：${String(cause)}。为免重复下单，请先确认原任务状态（可重新进入创作台自动对账）`,
        );
        return;
      }
    }
    // 重复提交确认：如实给出模型/数量/上限；估算不了金额就不报假价格
    const provider = this.capabilities?.provider ?? "当前模型";
    const confirmed = window.confirm(
      `重新下单会再次计费：\n模型：${provider}\n数量：${origin.count} 张（单次上限 ${MAX_TURN_COUNT} 张）\n无法在此估算具体金额，以所选模型实际计费为准。\n\n确认用相同的提示词、参数和引用再出一批？`,
    );
    if (!confirmed) return;
    await this.submit({
      prompt: origin.prompt,
      ratio: origin.ratio,
      longEdge: origin.longEdge,
      count: origin.count,
      source: origin.source,
    });
  }

  /** 继续跟踪：按 job ID 重新对账，重置超时基准，未落定则恢复轮询。 */
  async resumeTracking(turnId: string): Promise<void> {
    const turn = this.turns.find((item) => item.id === turnId);
    if (!turn || turn.settled) return;
    this.turns = this.turns.map((item) =>
      item.id === turnId
        ? { ...item, trackingStopped: false, trackedAt: Date.now() }
        : item,
    );
    this.emit();
    const ids = turn.jobs
      .filter((job) => !isTerminalStatus(job.status))
      .map((job) => job.jobId);
    if (ids.length > 0 && inTauri) {
      try {
        const results = await queryJobs(ids);
        this.applyQueryResults(results, true);
      } catch (cause) {
        this.setNotice(`对账失败：${String(cause)}（已恢复轮询，稍后自动重试）`);
      }
    }
    this.sweepPlacements();
    this.ensurePolling();
    this.scheduleSave();
  }

  /** 取消一个 job：排队中可取消；运行中能否取消由后端能力决定（错误原样显示）。 */
  async cancel(turnId: string, jobId: string): Promise<void> {
    try {
      await apiCancelJob(jobId);
      this.turns = this.turns.map((turn) => {
        if (turn.id !== turnId) return turn;
        const jobs = turn.jobs.map((job) =>
          job.jobId === jobId ? { ...job, status: "已取消" } : job,
        );
        return { ...turn, jobs, settled: jobs.every((job) => isTerminalStatus(job.status)) };
      });
      this.scheduleSave();
      this.ensurePolling();
      this.emit();
    } catch (cause) {
      this.setNotice(String(cause));
    }
  }

  /** 固定/解除基准图。 */
  pinBase(ref: ImageRef | null) {
    this.base = ref;
    this.scheduleSave();
    this.setNotice(ref ? `已固定基准：${ref.name}` : "已解除基准");
  }

  /** 清空时间线：只清轮次记录，画布节点/历史/资产都不动。 */
  clearTurns() {
    const pending = this.turns.some((turn) => !turn.settled);
    const message = pending
      ? "仍有任务未落定：清空后本页不再跟踪它们（后端可能仍在运行，且无法再从这里继续跟踪）。确认清空对话时间线？画布结果与历史记录不会删除。"
      : "清空对话时间线？画布上的结果和历史记录不会删除。";
    if (!window.confirm(message)) return;
    this.turns = [];
    this.scheduleSave();
    this.ensurePolling();
    this.emit();
  }
}

/** 应用级单例：App 根部 Provider 激活，StudioPage 通过 hook 绑定。 */
export const studioJobTracker = new StudioJobTracker();