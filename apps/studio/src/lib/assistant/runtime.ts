/**
 * 助理运行时（M1）：会话状态 + 计划执行 + 审计的唯一入口。
 *
 * 为什么是模块单例 + 订阅：面板可能被切页/重挂载，但一轮任务不能因为组件卸载就断。
 * 和 studio-job-tracker 同一思路：状态在应用级，React 只订阅并渲染。
 *
 * 依赖注入：执行器 deps 与审计 sink 由外部配置（UI 用真实命令；node 测试用假依赖）。
 * 这样运行时本身不 import Tauri，node 侧可以直接断言整条闭环。
 */
import type { ExecResult, ExecutorDeps } from "./executors";
import { executeItem, requiresSelection, SETTLED } from "./executors";
import { parseSelectionRule, pickByRule } from "./selection-rules";
import {
  initialSession,
  reduceSession,
  type AuditEntry,
  type SessionEvent,
  type SessionState,
} from "./session";
import {
  planCreativeShort,
  skillContract,
  updatePlanArgs as applyPlanPatch,
  validateRequest,
  type CreativeShortInput,
} from "./skills";
import {
  RESUMABLE_PHASES,
  SESSION_SNAPSHOT_VERSION,
  restorePhase,
  type SessionSnapshot,
} from "./session-format";
import type { Plan } from "./types";

type Listener = () => void;
type AuditSink = (entries: AuditEntry[]) => Promise<number>;

export interface RuntimeConfig {
  deps: ExecutorDeps;
  /** 审计落盘（UI 传 appendAudit；测试传假函数）。 */
  audit?: AuditSink;
  /** 审计写失败时通知 UI（不静默吞掉；状态机不受影响）。 */
  onAuditError?: (message: string) => void;
  /** 会话快照落盘（重启恢复用；测试传假函数）。 */
  persist?: (snapshot: SessionSnapshot) => Promise<boolean>;
  /** 会话快照写失败时通知 UI（不静默吞；任务状态不受影响）。 */
  onPersistError?: (message: string) => void;
  /** 读回上次会话快照（没有就 null）。 */
  restore?: () => Promise<SessionSnapshot | null>;
  /** 每步之间的轮询间隔（测试可调小）。 */
  tickMs?: number;
  /** 快照写盘防抖（毫秒；测试传 0 立即写）。 */
  persistDebounceMs?: number;
}

/** 这些阶段允许「没有计划」也落盘：空闲（覆盖旧快照）与澄清（在问用户话，本来就可能无计划）。 */
const PHASES_WITHOUT_PLAN = new Set(["idle", "clarification"]);
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AssistantRuntime {
  private state: SessionState = initialSession();
  private listeners = new Set<Listener>();
  private config: RuntimeConfig | null = null;
  private outputs: Record<string, string[]> = {};
  /** 用户挑过的候选（按产物步骤 id）；没有就不能静默挑片。 */
  private selections: Record<string, string[]> = {};
  /** 已提交的出图 job（按步骤 id）：重启后按它对账，不重复下单。 */
  private jobIds: Record<string, string[]> = {};
  private selectionResolver: ((paths: string[] | null) => void) | null = null;
  /** 按规则自动挑时暂存的「规则+命中」说明，随 selected 事件进审计。 */
  private pendingRuleNote: string | undefined;
  private running = false;
  /** 恢复只做一次（面板收回再打开不拿旧快照覆盖内存状态）。 */
  private restoreAttempted = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  /** 审计写盘串行化：读-改-写不能并发，否则会丢条目。 */
  private auditChain: Promise<void> = Promise.resolve();
  private cancelled = false;
  private paused = false;
  private resumeGate: (() => void) | null = null;
  private persistedCount = 0;

  configure(config: RuntimeConfig): void {
    this.config = config;
  }

  /**
   * 读回上次会话（应用启动时调用）：执行中被中断的任务一律降级为 recoverable，
   * **不自动重跑**；等待确认的计划可以原样恢复。
   */
  async activate(): Promise<boolean> {
    // 只尝试恢复一次：面板收起再打开会再次调用 activate，不能拿旧快照覆盖内存里的新状态。
    if (this.restoreAttempted) return false;
    this.restoreAttempted = true;
    const restore = this.config?.restore;
    if (!restore) return false;
    const snapshot = await restore();
    if (!snapshot) return false;
    const strategy = restorePhase(snapshot);
    if (!strategy) return false;
    const base = initialSession(snapshot.sessionId);
    this.outputs = {};
    this.selections = {};
    this.jobIds = snapshot.submittedJobs ?? {};
    this.apply({
      ...base,
      phase: strategy.phase as SessionState["phase"],
      plan: snapshot.plan,
      currentStep: snapshot.currentStep,
      results: snapshot.results,
      artifacts: snapshot.artifacts ?? [],
      selection: snapshot.selection,
      conflict: snapshot.conflict ?? null,
      reply: strategy.note ?? snapshot.reply ?? base.reply,
      error: strategy.note ?? snapshot.error,
    });
    // 重启对账：先查已提交 job 的真实状态再决定展示什么（不自动重跑，不重复下单）。
    if (strategy.phase === "recoverable") await this.reconcileInterrupted();
    if (strategy.phase === "selecting") {
      // 挑选态恢复：把已完成步骤的产物接回 outputs，再把「挑图门」重新挂上。
      // 否则面板会显示候选、点「继续」却没人接（selectionResolver 为空），成了死胡同。
      for (const entry of snapshot.artifacts ?? []) this.outputs[entry.stepId] = entry.paths;
      const done = new Set(snapshot.results.filter((item) => item.ok).map((item) => item.stepId));
      const next = snapshot.plan?.items.find((item) => !done.has(item.id));
      // 只在「下一步就是在等挑图」时接续：绝不会因为恢复而重新提交出图任务。
      if (next && requiresSelection(next)) void this.run();
    }
    return true;
  }

  /**
   * 对账执行中被中断的步骤：查快照里记录的 job 状态。
   * - 都完成：把该步标成已完成，停在等确认（确认后从下一步继续，不重复下单）；
   * - 还在跑：recoverable + 引导去任务页「继续跟踪」；
   * - 失败/取消：recoverable + 失败原因；
   * - 没记录过 jobId / 查不到 / 查询失败：保持保守提示（去任务页对账）。
   */
  private async reconcileInterrupted(): Promise<void> {
    const deps = this.config?.deps;
    const plan = this.state.plan;
    if (!deps || !plan) return;
    const done = new Set(this.state.results.filter((item) => item.ok).map((item) => item.stepId));
    const item = plan.items.find((entry) => !done.has(entry.id));
    if (!item) return;
    const ids = this.jobIds[item.id] ?? [];
    if (ids.length === 0) return;
    try {
      const results = await deps.queryJobs(ids);
      const jobs = results
        .filter((entry) => entry.found && entry.job)
        .map((entry) => entry.job!);
      if (jobs.length === 0) return;
      const pending = jobs.filter((job) => !SETTLED.has(job.status));
      const failed = jobs.filter((job) => job.status !== "完成");
      if (pending.length > 0) {
        this.dispatch({
          type: "reconciled",
          stepId: item.id,
          outcome: "running",
          detail: `${pending.length}/${ids.length} 个还在跑：${pending[0].status}`,
        });
        return;
      }
      if (failed.length > 0) {
        this.dispatch({
          type: "reconciled",
          stepId: item.id,
          outcome: "failed",
          detail: `${failed.length} 个失败/取消：${failed[0].message ?? failed[0].status}`,
        });
        return;
      }
      const outputs = jobs
        .map((job) => job.resultPath)
        .filter((path): path is string => !!path);
      if (outputs.length !== ids.length) {
        // 任务显示完成但产物路径不全：不能标完成（下游会拿到空/缺产物），如实降级为对账失败。
        this.dispatch({
          type: "reconciled",
          stepId: item.id,
          outcome: "failed",
          detail: `任务已完成但只核到 ${outputs.length}/${ids.length} 个产物路径，去任务页核对结果`,
        });
        return;
      }
      this.outputs[item.id] = outputs;
      this.dispatch({
        type: "reconciled",
        stepId: item.id,
        outcome: "done",
        detail: `${outputs.length} 个产物已核到`,
        outputs,
      });
    } catch {
      // 对账查询失败（服务没起等）：保持保守提示，不影响状态机。
    }
  }

  getState(): SessionState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 用户说的话（语音转写或文字输入）。 */
  heard(text: string): void {
    this.dispatch({ type: "heard", text });
  }

  /** 用户给了新指令（文字/转写文本）：记 transcript + 审计，进入理解中。 */
  understanding(text: string): void {
    this.dispatch({ type: "understanding", text });
  }

  /** 理解不了或还缺输入：停在澄清态，直说缺什么（不猜默认值往下跑）。 */
  clarify(note: string): void {
    this.dispatch({ type: "clarify", note });
  }

  /** 进入聆听态（面板上的麦克风按钮）。 */
  listen(): void {
    this.dispatch({ type: "listen" });
  }

  /** 录音结束、正在转写（明确状态，不让界面停在 idle 装没事）。 */
  transcribing(): void {
    this.dispatch({ type: "transcribing" });
  }

  /** 转写失败：回 idle 但把原因留在 error/reply，面板另给重试/改用文字。 */
  transcribeFailed(error: string): void {
    this.dispatch({ type: "transcribe-failed", error });
  }

  /** 助手要播报的话（TTS 由 UI 负责，播报不阻塞状态机）。 */
  speak(text: string): void {
    this.dispatch({ type: "speak", text });
  }

  speakDone(): void {
    this.dispatch({ type: "speak-done" });
  }

  /** 从「一张图做短片」输入直接生成计划（M1 主线）；执行中拒绝覆盖当前计划。 */
  planCreativeShort(input: CreativeShortInput): Plan | null {
    if (this.busyPlan()) return null;
    const plan = planCreativeShort(input);
    this.resetTaskState();
    this.dispatch({ type: "planned", plan });
    return plan;
  }

  /** 直接给一个现成计划（测试/高级入口）。 */
  plan(plan: Plan): void {
    if (this.busyPlan()) return;
    // 新计划 = 新任务身份：旧 jobId、旧产物、旧候选选择都不许带进这次任务。
    this.resetTaskState();
    this.dispatch({ type: "planned", plan });
  }

  /** 清掉上一个任务的运行时缓存（outputs/selections/jobIds），避免跨任务串数据。 */
  private resetTaskState(): void {
    this.outputs = {};
    this.selections = {};
    this.jobIds = {};
  }

  /** 正在执行/暂停/取消/挑选时，不允许用新计划覆盖当前任务。 */
  private busyPlan(): boolean {
    return (
      this.running ||
      this.state.phase === "executing" ||
      this.state.phase === "verifying" ||
      this.state.phase === "paused" ||
      this.state.phase === "cancelling" ||
      this.state.phase === "selecting"
    );
  }

  /** 确认并开始执行；返回是否真的跑起来了。 */
  async confirm(): Promise<boolean> {
    if (this.state.phase !== "awaiting-confirm") return false;
    this.dispatch({ type: "confirm" });
    await this.run();
    return true;
  }

  reject(reason?: string): void {
    this.dispatch({ type: "reject", reason });
  }

  cancel(): void {
    const running = this.state.phase === "executing" || this.state.phase === "verifying";
    this.cancelled = true;
    this.paused = false;
    this.releaseGate();
    this.releaseSelection(null);
    // 尽力取消尚未完成的后台任务：不让排队任务在用户取消后继续消耗额度。
    this.cancelPendingJobs();
    // 执行中：先进「正在取消」，等当前步骤收尾再进「已取消」，不谎报立刻停住。
    this.dispatch({ type: running ? "cancelling" : "cancel" });
  }

  /** 取消当前步骤已提交但未完成的任务；失败只影响进度提示，不阻塞取消。 */
  private cancelPendingJobs(): void {
    const deps = this.config?.deps;
    if (!deps?.cancelJob) return;
    const plan = this.state.plan;
    if (!plan) return;
    const done = new Set(this.state.results.filter((item) => item.ok).map((item) => item.stepId));
    const current = plan.items.find((item) => !done.has(item.id));
    const ids = current ? (this.jobIds[current.id] ?? []) : [];
    for (const id of ids) {
      void deps.cancelJob(id).catch(() => undefined);
    }
  }

  /** 正在取消时补最后一条状态；其它情况不动。 */
  private finishCancel(): void {
    if (this.state.phase === "cancelling") this.dispatch({ type: "cancelled" });
  }

  /**
   * 用户挑完候选后继续（面板调用）。数量不合法返回 false，状态不动。
   * 注意：挑选是**必走**的一步——executor 不会自己切片。
   * ruleNote：按规则自动挑时把「规则+命中」带进 selected 审计（不静默决策）。
   */
  choose(paths: string[], ruleNote?: string): boolean {
    const selection = this.state.selection;
    const resolver = this.selectionResolver;
    if (!selection || !resolver) return false;
    const valid = paths.filter((path) => selection.candidates.includes(path));
    if (valid.length === 0 || valid.length > selection.limit) return false;
    this.selectionResolver = null;
    this.pendingRuleNote = ruleNote?.trim() || undefined;
    resolver(valid);
    return true;
  }

  /** 暂停：当前正在执行的单步不会被强行打断，会在下一步之前停住（如实口径）。 */
  pause(): void {
    if (this.state.phase !== "executing") return;
    this.paused = true;
    this.dispatch({ type: "pause" });
  }

  resume(): void {
    if (this.state.phase !== "paused") return;
    this.paused = false;
    this.releaseGate();
    this.dispatch({ type: "resume" });
  }

  /** 清空会话（不动审计文件）。 */
  reset(): void {
    this.outputs = {};
    this.selections = {};
    this.jobIds = {};
    this.releaseSelection(null);
    this.dispatch({ type: "reset" });
  }

  private releaseSelection(paths: string[] | null): void {
    const resolver = this.selectionResolver;
    this.selectionResolver = null;
    if (resolver) resolver(paths);
  }

  /** 等用户挑候选；取消时返回 null。 */
  private waitForSelection(): Promise<string[] | null> {
    return new Promise<string[] | null>((resolve) => {
      this.selectionResolver = resolve;
    });
  }

  private releaseGate(): void {
    const gate = this.resumeGate;
    this.resumeGate = null;
    if (gate) gate();
  }

  /** 等用户按继续（或取消）；取消时返回 false。 */
  private async waitIfPaused(): Promise<boolean> {
    while (this.paused && !this.cancelled) {
      await new Promise<void>((resolve) => {
        this.resumeGate = resolve;
      });
    }
    return !this.cancelled;
  }

  private dispatch(event: SessionEvent): void {
    this.apply(reduceSession(this.state, event));
  }

  private apply(next: SessionState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
    void this.persistAudit();
    this.schedulePersist();
  }

  /**
   * 立刻写一次快照（不防抖）。
   * 提交 job 成功后必须马上落盘：否则「submit 返回 → 防抖窗口内被杀」会丢 jobId，
   * 重启只能保守对账。这段窗口很小，但代价也小（一次几 KB 的写），值得堵上。
   */
  private persistNow(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    const persist = this.config?.persist;
    if (!persist) return;
    // 只存可安全恢复的阶段；空闲快照也要写（用来覆盖取消/新任务前的旧计划）。
    if (!RESUMABLE_PHASES.has(this.state.phase)) return;
    // 澄清态本来就可能没有计划（「模型判断这不是做短片的请求」），不能因为没有计划就不写。
    if (!PHASES_WITHOUT_PLAN.has(this.state.phase) && !this.state.plan) return;
    const snapshot: SessionSnapshot = {
      version: SESSION_SNAPSHOT_VERSION,
      savedAt: Date.now(),
      sessionId: this.state.sessionId,
      phase: this.state.phase,
      plan: this.state.plan,
      currentStep: this.state.currentStep,
      results: this.state.results,
      artifacts: this.state.artifacts,
      selection: this.state.selection,
      conflict: this.state.conflict,
      reply: this.state.reply,
      error: this.state.error,
      submittedJobs: this.jobIds,
    };
    void persist(snapshot).catch((error) => {
      // 快照写失败不影响任务，但要让人知道「重启后可能恢复不了」。
      this.config?.onPersistError?.(String(error));
    });
  }

  /** 会话快照写盘：只存可安全恢复的阶段，防抖；失败静默（不影响任务）。 */
  private schedulePersist(): void {
    if (!this.config?.persist) return;
    // 空闲快照也要写：用它覆盖取消/新任务之前的旧快照，避免重启读回已作废的计划。
    if (!RESUMABLE_PHASES.has(this.state.phase)) return;
    if (!PHASES_WITHOUT_PLAN.has(this.state.phase) && !this.state.plan) return;
    const delay = this.config?.persistDebounceMs ?? 300;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    if (delay <= 0) {
      this.persistNow();
      return;
    }
    this.persistTimer = setTimeout(() => this.persistNow(), delay);
  }

  /** 只把新增的审计条目追加落盘；失败不改状态机（审计是旁路），由 UI 另报。 */
  private async persistAudit(): Promise<void> {
    const sink = this.config?.audit;
    if (!sink) return;
    const fresh = this.state.audit.slice(this.persistedCount);
    if (fresh.length === 0) return;
    this.persistedCount = this.state.audit.length;
    // 串行化：appendAudit 是「读旧→追加→写回」，并发调用会互相覆盖。
    this.auditChain = this.auditChain
      .then(() => sink(fresh))
      .then(() => undefined)
      .catch((error) => {
        // 回退游标，下次状态变化会重试这批条目。
        this.persistedCount -= fresh.length;
        // 审计是旁路，但失败要让人看见（不静默吞）。
        this.config?.onAuditError?.(String(error));
      });
    await this.auditChain;
  }

  /**
   * 用户改计划参数（数量/时长/标题/导出路径）。只在等确认或澄清时允许，
   * 执行中改计划会让状态和真实产物对不上。
   */
  updatePlanArgs(
    stepId: string,
    patch: Record<string, unknown>,
  ): { ok: boolean; reason?: string } {
    const plan = this.state.plan;
    if (!plan) return { ok: false, reason: "没有计划可改" };
    if (this.state.phase !== "awaiting-confirm" && this.state.phase !== "clarification") {
      return { ok: false, reason: "只有「等你确认」或「等你补充」时才能改计划" };
    }
    const next = applyPlanPatch(plan, stepId, patch);
    this.dispatch({ type: "plan-updated", plan: next });
    const item = next.items.find((entry) => entry.id === stepId);
    return item && item.problems.length > 0
      ? { ok: true, reason: item.problems.join("；") }
      : { ok: true };
  }

  /** 用户确认覆盖同名文件：只给当前导出步骤加 overwrite，然后从该步续跑。 */
  async confirmOverwrite(): Promise<boolean> {
    const conflict = this.state.conflict;
    const plan = this.state.plan;
    if (!conflict || !plan) return false;
    const item = plan.items.find((entry) => entry.id === conflict.stepId);
    if (!item) return false;
    item.args = { ...item.args, overwrite: true };
    this.dispatch({ type: "conflict-resolved", mode: "overwrite" });
    await this.run();
    return true;
  }

  /** 用户拒绝覆盖：停止后续步骤，已完成的产物保留。 */
  rejectOverwrite(): void {
    if (!this.state.conflict) return;
    this.dispatch({ type: "conflict-resolved", mode: "cancel" });
  }

  /**
   * 冲突时换个导出位置：只改当前导出步的 path（清掉 overwrite），再从那一步续跑。
   * 路径合法性重校验；不合法就保持冲突，不动计划。
   */
  async changeConflictPath(target: string): Promise<boolean> {
    const conflict = this.state.conflict;
    const plan = this.state.plan;
    const path = target.trim();
    if (!conflict || !plan || !path) return false;
    const item = plan.items.find((entry) => entry.id === conflict.stepId);
    if (!item) return false;
    const problems = validateRequest({ skill: item.skill, args: { ...item.args, path } });
    if (problems.length > 0) return false;
    // 走同一条「改计划参数」通道：版本号 +1、重算影响面/标题（与面板改参数一致）。
    const next = applyPlanPatch(plan, item.id, { path });
    const patched = next.items.find((entry) => entry.id === item.id);
    if (patched) {
      const args: Record<string, unknown> = { ...patched.args };
      delete args.overwrite;
      patched.args = args;
      patched.problems = validateRequest({ skill: patched.skill, args });
    }
    this.dispatch({ type: "plan-updated", plan: next });
    this.dispatch({ type: "conflict-resolved", mode: "change-path" });
    try {
      await this.run();
    } catch {
      this.dispatch({ type: "plan-updated", plan });
      return false;
    }
    return true;
  }

  /**
   * 从失败步骤重试：只重跑没成功的步骤；非 retryable 技能（出图）拒绝自动重跑，
   * 让用户先去任务页对账，避免重复计费。
   */
  async retryFailedStep(): Promise<{ ok: boolean; reason?: string }> {
    const plan = this.state.plan;
    if (!plan) return { ok: false, reason: "没有计划可重试" };
    if (this.state.phase !== "recoverable" && this.state.phase !== "error") {
      return { ok: false, reason: "当前不是失败/可恢复状态" };
    }
    const done = new Set(this.state.results.filter((item) => item.ok).map((item) => item.stepId));
    const next = plan.items.find((item) => !done.has(item.id));
    if (!next) {
      // 步骤都成功了、卡在收尾核验：不能让人只看到「没有待重试的步骤」这种死胡同提示。
      const verifyFailed = String(this.state.error ?? "").includes("产物核验");
      return {
        ok: false,
        reason: verifyFailed
          ? "步骤都成功了，只是收尾核验发现产物不见了：去产物列表点「打开」核对；要再导一份就重新说一次导出到哪"
          : "没有待重试的步骤",
      };
    }
    const contract = skillContract(next.skill);
    if (!contract?.retryable) {
      return {
        ok: false,
        reason: `「${contract?.title ?? next.skill}」不能自动重跑（可能重复计费）：先去任务页对账`,
      };
    }
    this.dispatch({ type: "resume-from", stepId: next.id });
    await this.run();
    return { ok: true };
  }

  /**
   * 「继续跟踪」：不重新提交，只按已记录的 jobId 查真实状态。
   * - 全部完成 → 接管产物、把该步记为完成，从下一步继续；
   * - 还在跑/有失败 → 如实说明，不动计划。
   */
  async resumeTracking(): Promise<{ ok: boolean; reason?: string }> {
    const plan = this.state.plan;
    const deps = this.config?.deps;
    if (!plan || !deps) return { ok: false, reason: "没有可跟踪的计划" };
    if (this.state.phase !== "error" && this.state.phase !== "recoverable") {
      return { ok: false, reason: "当前不是失败/可恢复状态" };
    }
    const done = new Set(this.state.results.filter((item) => item.ok).map((item) => item.stepId));
    const next = plan.items.find((item) => !done.has(item.id));
    if (!next) return { ok: false, reason: "没有待跟踪的步骤" };
    const ids = this.jobIds[next.id] ?? [];
    if (ids.length === 0) {
      return { ok: false, reason: "这一步没有提交过任务，没法跟踪（可以改参数后重试）" };
    }
    const entries = await deps.queryJobs(ids);
    const settled = new Set(["完成", "失败", "已取消"]);
    const unknown = entries.filter((entry) => !entry.found);
    if (unknown.length > 0) {
      return { ok: false, reason: `有 ${unknown.length} 个任务查不到记录（可能已被清理）` };
    }
    const running = entries.filter((entry) => !settled.has(entry.job?.status ?? ""));
    if (running.length > 0) {
      return {
        ok: false,
        reason: `任务还在跑：${entries.length - running.length}/${entries.length} 已结束，稍后再点「继续跟踪」`,
      };
    }
    const failed = entries.filter((entry) => entry.job?.status !== "完成");
    if (failed.length > 0) {
      return { ok: false, reason: `有 ${failed.length} 个任务未完成（不会自动重跑）：${failed[0].job?.message ?? ""}` };
    }
    const paths = entries
      .map((entry) => entry.job?.resultPath ?? "")
      .filter((path) => path.length > 0);
    if (paths.length !== entries.length) {
      return {
        ok: false,
        reason: `任务完成但只核到 ${paths.length}/${entries.length} 个产物路径，去任务页核对后再说`,
      };
    }
    if (deps.pathExists) {
      const flags = await deps.pathExists(paths);
      const missing = paths.filter((_, index) => !flags[index]);
      if (missing.length > 0) {
        return { ok: false, reason: `任务说完成，但 ${missing.length} 个产物文件不存在` };
      }
    }
    this.outputs[next.id] = paths;
    this.dispatch({
      type: "step-done",
      stepId: next.id,
      detail: `继续跟踪：接管 ${paths.length} 个已完成产物（未重新提交）`,
      outputs: paths,
    });
    this.dispatch({ type: "resume-from", stepId: next.id });
    await this.run();
    return { ok: true };
  }

  private async run(): Promise<void> {
    if (this.running) return;
    const plan = this.state.plan;
    const deps = this.config?.deps;
    if (!plan || !deps) {
      this.dispatch({ type: "fail", error: "助理还没配置执行能力（缺少 deps）" });
      return;
    }
    this.running = true;
    this.cancelled = false;
    this.paused = false;
    try {
      for (const item of plan.items) {
        if (this.cancelled) { this.finishCancel(); return; }
        // 已经成功的步骤不重跑（重试从失败步骤继续，避免重复计费）。
        if (this.state.results.some((result) => result.ok && result.stepId === item.id)) {
          continue;
        }
        if (!(await this.waitIfPaused())) { this.finishCancel(); return; }
        // 等暂停期间用户可能已经取消：恢复后必须再查一次，否则会多跑一步。
        if (this.cancelled) { this.finishCancel(); return; }

        // 依赖上一步候选的步骤：必须先让用户挑，不许静默切片。
        // 例外：计划里带「挑选规则」（用户确认计划=显式授权）→ 按规则自动挑并写审计；
        // 规则认不出/没命中 → 回落手挑（如实，不硬凑）。
        const need = requiresSelection(item);
        if (need) {
          const key = `step-${need.fromStep}`;
          if (!this.selections[key] || this.selections[key].length === 0) {
            const candidates = this.outputs[key] ?? [];
            if (candidates.length === 0) {
              this.dispatch({
                type: "step-failed",
                stepId: item.id,
                error: `第 ${need.fromStep} 步没有产物可挑，不能合成`,
              });
              return;
            }
            const planRule = typeof item.args?.rule === "string" ? item.args.rule.trim() : "";
            const rule = planRule ? parseSelectionRule(planRule) : null;
            const outcome = rule ? pickByRule(candidates, rule, need.limit) : null;
            if (rule && outcome) {
              // 先进选择态（候选可见），再立即按规则选中：审计/时间线都有据可查。
              this.dispatch({
                type: "selection-required",
                stepId: item.id,
                candidates,
                limit: need.limit,
              });
              this.dispatch({
                type: "selected",
                stepId: item.id,
                paths: outcome.picked,
                ruleNote: `${outcome.note}（计划级规则）`,
              });
              this.selections[key] = outcome.picked;
            } else {
              if (planRule && !rule) {
                // 规则认不出：如实记一笔再手挑（不猜）。
                this.dispatch({ type: "clarify", note: `计划里的挑选规则「${planRule}」我认不出，请你手挑。` });
              } else if (planRule && rule && !outcome) {
                this.dispatch({ type: "clarify", note: `规则「${planRule}」在这些候选上没命中，请你手挑。` });
              }
              this.dispatch({
                type: "selection-required",
                stepId: item.id,
                candidates,
                limit: need.limit,
              });
              const chosen = await this.waitForSelection();
              if (!chosen) {
                this.finishCancel();
                return;
              }
              this.dispatch({
                type: "selected",
                stepId: item.id,
                paths: chosen,
                ruleNote: this.pendingRuleNote,
              });
              this.pendingRuleNote = undefined;
              this.selections[key] = chosen;
            }
          }
        }

        this.dispatch({ type: "step-start", stepId: item.id });
        let result: ExecResult;
        try {
          result = await executeItem(
            item,
            { outputs: this.outputs, selections: this.selections },
            {
              ...deps,
              // 取消后轮询要能停：否则「正在取消」会卡到 10 分钟超时。
              shouldAbort: () => this.cancelled,
              // 提交成功立刻把 jobId 记进快照：重启后才能按 ID 对账，不重复下单。
              onJobsSubmitted: (stepId, ids) => {
                this.jobIds[stepId] = ids;
                // 立即落盘，不等防抖：这段窗口里被杀会丢掉 jobId（Q2）。
                this.persistNow();
              },
            },
          );
        } catch (error) {
          result = { ok: false, detail: String(error) };
        }
        if (this.cancelled) { this.finishCancel(); return; }
        if (!result.ok) {
          // 导出同名：不落盘，等用户单独确认覆盖（不并进计划级泛化授权）。
          if (result.code === "conflict" && result.conflictPath) {
            this.dispatch({
              type: "conflict",
              stepId: item.id,
              path: result.conflictPath,
            });
            return;
          }
          // 可重试技能（画布/合成）降为 recoverable，可从这里继续；出图类一律 error（防重复计费）。
          const retryable = skillContract(item.skill)?.retryable ?? false;
          if (retryable) {
            this.dispatch({ type: "recoverable", error: result.detail });
          } else {
            this.dispatch({ type: "step-failed", stepId: item.id, error: result.detail });
          }
          return;
        }
        if (result.outputs && result.outputs.length > 0) this.outputs[item.id] = result.outputs;
        this.dispatch({
          type: "step-done",
          stepId: item.id,
          detail: result.detail,
          outputs: result.outputs,
        });
        const tick = this.config?.tickMs ?? 0;
        if (tick > 0) await sleep(tick);
      }
      // 收尾核验：全部步骤成功后，再整体查一遍产物是否真的还在（可能被别的程序挪走/删掉）。
      if (this.state.phase === "done") await this.finalVerify();
    } finally {
      this.running = false;
    }
  }

  /** 收尾核验：只读检查；没有核验能力就跳过（不假装验过）。 */
  private async finalVerify(): Promise<void> {
    const deps = this.config?.deps;
    const paths = this.state.artifacts.flatMap((artifact) => artifact.paths);
    if (!deps?.pathExists || paths.length === 0) return;
    this.dispatch({ type: "verify" });
    try {
      const flags = await deps.pathExists(paths);
      this.dispatch({
        type: "verified",
        missing: paths.filter((_, index) => !flags[index]),
      });
    } catch (error) {
      // 核验本身出错：如实说没验成，但不把已完成的成果标成失败。
      const reason = String(error instanceof Error ? error.message : error).slice(0, 80);
      this.dispatch({ type: "verified", missing: [], error: reason });
    }
  }
}

/** 应用级单例：面板/页面切来切去都不丢这一轮。 */
export const assistantRuntime = new AssistantRuntime();


