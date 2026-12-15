/**
 * 拟人助理的会话状态机（纯 reducer，M1）。
 *
 * 为什么是纯函数：语音/计划/执行是三条异步线，容易写出「状态乱跳」的 bug。
 * 把状态迁移收在一个 reducer 里，node 侧可以直接断言（不依赖浏览器、不耗额度），
 * React 侧只负责 dispatch 与渲染。
 *
 * 阶段流转（M1）：
 *   idle → listening → thinking → planning → awaiting-confirm → executing → done
 *   任意阶段可 fail（→ error）/ cancel（→ idle，记审计）
 *   executing 可 pause（→ paused）→ resume（→ executing）
 */
import type { Plan, SkillRisk } from "./types";

export type AssistantPhase =
  | "idle"
  | "listening"
  | "transcribing"
  | "thinking"
  | "understanding"
  | "planning"
  | "clarification"
  | "awaiting-confirm"
  | "executing"
  | "verifying"
  | "selecting"
  | "paused"
  | "cancelling"
  | "cancelled"
  | "speaking"
  | "done"
  | "recoverable"
  | "error";

export type AuditKind =
  | "heard"
  | "transcribe"
  | "plan"
  | "confirm"
  | "select"
  | "reject"
  | "step-start"
  | "step-done"
  | "step-failed"
  | "pause"
  | "resume"
  | "cancel"
  | "reconcile"
  | "clarify"
  | "speak"
  | "error";

export interface AuditEntry {
  ts: number;
  kind: AuditKind;
  /** 人话摘要（不含密钥；参数只放必要信息）。 */
  text: string;
  /** 关联身份：旧记录可能没有这些字段（读取时按可选处理）。 */
  sessionId?: string;
  taskId?: string;
  stepId?: string;
  risk?: SkillRisk;
}

export interface StepResult {
  stepId: string;
  ok: boolean;
  detail: string;
}

/** 产物：哪一步产出了哪些真实文件（用于预览/打开/导出溯源）。 */
export interface Artifact {
  stepId: string;
  paths: string[];
  /** 产物来源摘要（引用图/参数/时长），面板作为溯源提示；旧快照没有也可用。 */
  detail?: string;
}

/** 候选选择：上一步产物需要用户挑（不静默切片）。 */
export interface SelectionState {
  stepId: string;
  candidates: string[];
  /** 最多选几个（对应计划里的 pick）。 */
  limit: number;
  chosen: string[];
}

export interface SessionState {
  /** 本次会话 id：所有审计条目都带上它，便于按会话回溯。 */
  sessionId: string;
  phase: AssistantPhase;
  /** 用户最后一次说的话（语音转写或文字输入）。 */
  transcript: string;
  /** 助手要说/正在说的话（给 TTS；同时上屏）。 */
  reply: string;
  plan: Plan | null;
  /** 当前执行到第几步（0 起）。 */
  currentStep: number;
  results: StepResult[];
  /** 各步产物（有界保存，便于面板预览与溯源）。 */
  artifacts: Artifact[];
  audit: AuditEntry[];
  error: string | null;
  paused: boolean;
  cancelled: boolean;
  /** 需要用户挑候选时的上下文；没有就是 null。 */
  selection: SelectionState | null;
  /** 导出目标已存在时，等用户单独确认覆盖。 */
  conflict: { stepId: string; path: string } | null;
}

export type SessionEvent =
  | { type: "listen" }
  | { type: "heard"; text: string }
  | { type: "transcribing" }
  | { type: "transcribe-failed"; error: string }
  | {
      type: "understanding";
      /** 用户给了新指令（文字或转写文本）：进入理解中，记 transcript 与审计。 */
      text: string;
    }
  | { type: "clarify"; note: string }
  | { type: "think"; reply?: string }
  | { type: "planned"; plan: Plan }
  | { type: "confirm" }
  | { type: "reject"; reason?: string }
  | { type: "step-start"; stepId: string }
  | { type: "step-done"; stepId: string; detail: string; outputs?: string[] }
  | { type: "step-failed"; stepId: string; error: string }
  | { type: "resume"; stepId?: never }
  | { type: "resume-from"; stepId: string }
  | { type: "conflict"; stepId: string; path: string }
  | { type: "conflict-resolved"; mode: "overwrite" | "cancel" | "change-path" }
  | { type: "plan-updated"; plan: Plan }
  | { type: "selection-required"; stepId: string; candidates: string[]; limit: number }
  | { type: "selected"; stepId: string; paths: string[]; ruleNote?: string }
  | { type: "recoverable"; error: string }
  | {
      type: "reconciled";
      /** 重启对账：中断步骤的 job 真实状态（done=都完成 / running=还在跑 / failed=失败取消）。 */
      stepId: string;
      outcome: "done" | "running" | "failed";
      detail: string;
      outputs?: string[];
    }
  | { type: "verify" }
  /** 收尾核验结果：missing 非空就如实报错（产物可能被别人删了）。 */
  | { type: "verified"; missing: string[]; error?: string }
  | { type: "speak"; text: string }
  | { type: "speak-done" }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "cancel" }
  | { type: "cancelling" }
  | { type: "cancelled" }
  | { type: "fail"; error: string }
  | { type: "reset" };

export const AUDIT_LIMIT = 200;

let sessionSequence = 0;

/** 新会话 id（node/浏览器都有；不为美观引入依赖）。 */
export function newSessionId(): string {
  sessionSequence += 1;
  return `session-${Date.now().toString(36)}-${sessionSequence}`;
}

export function initialSession(sessionId: string = newSessionId()): SessionState {
  return {
    sessionId,
    phase: "idle",
    transcript: "",
    reply: "",
    plan: null,
    currentStep: 0,
    results: [],
    artifacts: [],
    audit: [],
    error: null,
    paused: false,
    cancelled: false,
    selection: null,
    conflict: null,
  };
}

function entry(state: SessionState, kind: AuditKind, text: string, extra: Partial<AuditEntry> = {}): AuditEntry[] {
  const next = [
    ...state.audit,
    {
      ts: Date.now(),
      kind,
      text,
      sessionId: state.sessionId,
      taskId: state.plan?.taskId,
      ...extra,
    } satisfies AuditEntry,
  ];
  return next.slice(Math.max(0, next.length - AUDIT_LIMIT));
}

function withAudit(state: SessionState, kind: AuditKind, text: string, extra: Partial<AuditEntry> = {}): SessionState {
  return { ...state, audit: entry(state, kind, text, extra) };
}

export function reduceSession(state: SessionState, event: SessionEvent): SessionState {
  switch (event.type) {
    case "reset":
      return initialSession();

    case "listen":
      if (state.phase === "executing" || state.phase === "paused") {
        // 执行中不抢占：先让用户暂停/取消（避免两条指令打架）。
        return withAudit(state, "error", "正在执行任务，先暂停或取消再说话");
      }
      return { ...state, phase: "listening", error: null, transcript: "", reply: "" };

    case "transcribing":
      return withAudit(
        { ...state, phase: "transcribing", error: null, reply: "正在转写录音…" },
        "transcribe",
        "开始转写录音",
      );

    case "transcribe-failed": {
      // 传进来的描述本身就可能是「转写失败（录音已保留）：…」（voice-retry 的 describeFailure），
      // 再套一层前缀会变成「转写失败：转写失败（录音已保留）：…」——真机踩过，这里只补一次。
      const reason = event.error.startsWith("转写失败") ? event.error : `转写失败：${event.error}`;
      return withAudit(
        {
          ...state,
          phase: "idle",
          error: event.error,
          reply: reason,
        },
        "error",
        reason,
      );
    }

    case "heard": {
      const text = event.text.trim();
      if (!text) {
        return withAudit({ ...state, phase: "error", error: "没有听清（转写为空）" }, "error", "转写为空");
      }
      // 审计最小化：完整转写留在会话状态（当次任务要用），账本只记前 80 字。
      const digest = text.length > 80 ? `${text.slice(0, 80)}…` : text;
      return withAudit({ ...state, phase: "thinking", transcript: text, error: null }, "heard", digest);
    }

    case "understanding": {
      // 文字/语音入口的真实起点：先记下用户说了什么（transcript + 审计），再进理解中。
      if (state.phase === "executing" || state.phase === "paused" || state.phase === "cancelling") {
        return withAudit(state, "error", "正在执行任务，先暂停或取消再说话");
      }
      const text = event.text.trim();
      if (!text) {
        return withAudit({ ...state, phase: "error", error: "没有听清（转写为空）" }, "error", "转写为空");
      }
      // 审计最小化：完整原文进 transcript（当次任务用），账本只留前 80 字。
      const digest = text.length > 80 ? `${text.slice(0, 80)}…` : text;
      return withAudit({ ...state, phase: "understanding", transcript: text, error: null }, "heard", digest);
    }

    case "clarify":
      // 理解不了或还缺输入：停在澄清态，直说缺什么（不猜默认值往下跑）。
      return withAudit(
        { ...state, phase: "clarification", reply: event.note, error: null },
        "clarify",
        event.note.slice(0, 120),
      );

    case "think":
      return { ...state, phase: "thinking", reply: event.reply ?? state.reply };

    case "planned": {
      const plan = event.plan;
      if (!plan.executable || plan.items.length === 0) {
        const reasons = plan.items
          .filter((item) => item.problems.length > 0)
          .map((item) => `${item.title}：${item.problems.join("；")}`)
          .join(" / ");
        if (!reasons) {
          return withAudit(
            { ...state, phase: "error", plan, error: "空计划：没有可执行的步骤" },
            "error",
            "空计划",
          );
        }
        return withAudit(
          { ...state, phase: "error", plan, error: `计划有问题，先修正：${reasons}` },
          "error",
          `计划不可执行：${reasons}`,
        );
      }
      const next = withAudit(
        {
          ...state,
          plan,
          // 一律停在待确认：needsConfirm 只表示计划里有没有「必须单独确认」的步骤，
          // 不代表计划可以不经用户点头就开跑（以前这里会进 executing 却没有 runner）。
          phase: "awaiting-confirm",
          currentStep: 0,
          results: [],
          artifacts: [],
          error: null,
          cancelled: false,
          selection: null,
          conflict: null,
          reply: `我列了 ${plan.items.length} 步：${plan.items
            .map((item) => item.title)
            .join("，")}。确认后我就开始。`,
        },
        "plan",
        `计划 ${plan.items.length} 步：${plan.items.map((item) => item.title).join(" → ")}`,
      );
      return next;
    }

    case "confirm":
      if (state.phase !== "awaiting-confirm") {
        return withAudit(state, "error", "当前没有待确认的计划");
      }
      return withAudit({ ...state, phase: "executing", paused: false }, "confirm", "用户确认执行计划");

    case "reject":
      if (state.phase !== "awaiting-confirm") {
        return withAudit(state, "error", "当前没有待确认的计划");
      }
      return withAudit(
        { ...state, phase: "idle", cancelled: true, reply: "好，先不动。" },
        "reject",
        event.reason?.trim() ? `用户拒绝：${event.reason.trim()}` : "用户拒绝执行",
      );

    case "selection-required": {
      if (event.candidates.length === 0) {
        return withAudit(
          { ...state, phase: "error", error: "上一步没有产物可挑" },
          "error",
          "选择：没有候选",
          { stepId: event.stepId },
        );
      }
      return withAudit(
        {
          ...state,
          phase: "selecting",
          selection: {
            stepId: event.stepId,
            candidates: event.candidates,
            limit: event.limit,
            chosen: [],
          },
          reply: `出了 ${event.candidates.length} 个候选，挑 1–${event.limit} 个继续。`,
        },
        "select",
        `等待挑选：${event.candidates.length} 个候选，最多 ${event.limit} 个`,
        { stepId: event.stepId },
      );
    }

    case "selected": {
      if (!state.selection) {
        return withAudit(state, "error", "没有待挑选的候选");
      }
      const chosen = event.paths.filter((path) => state.selection!.candidates.includes(path));
      if (chosen.length === 0 || chosen.length > state.selection.limit) {
        return withAudit(
          { ...state, error: `挑选数量要在 1–${state.selection.limit} 之间（已选 ${chosen.length}）` },
          "error",
          `挑选无效：${chosen.length} 个`,
        );
      }
      return withAudit(
        {
          ...state,
          phase: "executing",
          error: null,
          selection: { ...state.selection, chosen },
          reply: `已选 ${chosen.length} 个。`,
        },
        "select",
        `已挑选 ${chosen.length} 个：${chosen.map((path) => path.split(/[\\/]/).pop()).join("、")}${
          event.ruleNote ? `（按规则：${event.ruleNote}）` : ""
        }`,
        { stepId: state.selection.stepId },
      );
    }

    case "verify":
      return { ...state, phase: "verifying", reply: "在核对产物是否真的存在。" };

    case "verified": {
      if (event.error) {
        // 核验本身没跑成：不把成果标失败，也不能说「已核验」。
        return withAudit(
          { ...state, phase: "done", reply: `完成（但产物核验没跑成：${event.error}）` },
          "error",
          `收尾核验没跑成：${event.error}`,
        );
      }
      if (event.missing.length === 0) {
        return { ...state, phase: "done", reply: "完成：产物已核验存在。" };
      }
      return withAudit(
        {
          ...state,
          phase: "error",
          error: `产物核验：${event.missing.length} 个文件不见了（${event.missing[0]}）`,
          reply: `产物核验没通过：${event.missing.length} 个文件找不到。已完成的其他产物保留，去资产/视频目录核对后再决定。`,
        },
        "error",
        `收尾核验失败：${event.missing.length} 个文件不存在`,
      );
    }

    case "recoverable":
      return withAudit(
        {
          ...state,
          phase: "recoverable",
          error: event.error,
          reply: `出错了：${event.error}。已完成的产物保留，可以从失败步骤重试。`,
        },
        "error",
        `可恢复失败：${event.error}`,
      );

    case "reconciled": {
      // 重启对账（不自动重跑）：任务其实完成 → 等确认从下一步继续；还在跑 → 引导去任务页跟踪。
      if (event.outcome === "done") {
        const results = [
          ...state.results,
          { stepId: event.stepId, ok: true, detail: event.detail },
        ];
        const artifacts =
          event.outputs && event.outputs.length > 0
            ? [...state.artifacts, { stepId: event.stepId, paths: event.outputs }].slice(-20)
            : state.artifacts;
        return withAudit(
          {
            ...state,
            results,
            artifacts,
            phase: "awaiting-confirm",
            error: null,
            reply: `重启对账：${event.stepId} 的任务其实已经完成（${event.detail}）。确认后从下一步继续，不会重复下单。`,
          },
          "reconcile",
          `重启对账：${event.stepId} 已完成（${event.outputs?.length ?? 0} 个产物）`,
          { stepId: event.stepId },
        );
      }
      if (event.outcome === "running") {
        return withAudit(
          {
            ...state,
            phase: "recoverable",
            error: null,
            reply: `重启对账：${event.stepId} 的任务还在后端跑（${event.detail}）。去任务页「继续跟踪」，不要重新下单。`,
          },
          "reconcile",
          `重启对账：${event.stepId} 仍在运行（${event.detail}）`,
          { stepId: event.stepId },
        );
      }
      return withAudit(
        {
          ...state,
          phase: "recoverable",
          error: event.detail,
          reply: `重启对账：${event.stepId} 的任务失败或已取消（${event.detail}）。已完成的产物保留，去任务页对账后再决定。`,
        },
        "reconcile",
        `重启对账：${event.stepId} 失败（${event.detail}）`,
        { stepId: event.stepId },
      );
    }

    case "step-start": {
      const item = state.plan?.items.find((entry) => entry.id === event.stepId);
      return withAudit(
        {
          ...state,
          phase: "executing",
          reply: item ? `正在做 ${item.title}。` : `正在做 ${event.stepId}。`,
        },
        "step-start",
        `开始 ${event.stepId}`,
        { stepId: event.stepId },
      );
    }

    case "step-done": {
      const results = [...state.results, { stepId: event.stepId, ok: true, detail: event.detail }];
      const artifacts =
        event.outputs && event.outputs.length > 0
          ? [
              ...state.artifacts,
              { stepId: event.stepId, paths: event.outputs, detail: event.detail },
            ].slice(-20)
          : state.artifacts;
      const total = state.plan?.items.length ?? 0;
      // 以「成功步骤数」判完成：重试/跳过时下标不能代表进度。
      const doneCount = results.filter((item) => item.ok).length;
      const finished = total > 0 && doneCount >= total;
      const nextIndex = state.currentStep + 1;
      return withAudit(
        {
          ...state,
          results,
          artifacts,
          currentStep: nextIndex,
          phase: finished ? "done" : "executing",
          reply: finished ? "都做完了：" + event.detail : `${event.stepId} 完成：${event.detail}`,
        },
        "step-done",
        `${event.stepId} 完成：${event.detail}`,
        { stepId: event.stepId },
      );
    }

    case "plan-updated": {
      const blocking = event.plan.items
        .filter((item) => item.problems.length > 0)
        .map((item) => `${item.title}：${item.problems.join("；")}`)
        .join(" / ");
      return withAudit(
        {
          ...state,
          plan: event.plan,
          phase: event.plan.executable ? "awaiting-confirm" : "clarification",
          // 改了参数（尤其导出路径）后，旧的覆盖冲突不再成立，清掉重算。
          conflict: null,
          error: blocking || null,
          reply: event.plan.executable
            ? `计划已更新到 v${event.plan.version}，确认后开始。`
            : `计划还有问题：${blocking}`,
        },
        "plan",
        `修改计划参数 → v${event.plan.version}${blocking ? `（仍有问题：${blocking}）` : ""}`,
      );
    }

    case "conflict":
      return withAudit(
        {
          ...state,
          phase: "clarification",
          conflict: { stepId: event.stepId, path: event.path },
          reply: `导出目标已存在：${event.path}。要覆盖它，还是换个位置？`,
        },
        "error",
        `导出冲突：${event.path}（等用户确认覆盖）`,
        { stepId: event.stepId },
      );

    case "conflict-resolved": {
      if (event.mode === "change-path") {
        return withAudit(
          {
            ...state,
            phase: "executing",
            conflict: null,
            error: null,
            reply: "已换到新路径，继续导出。",
          },
          "confirm",
          `用户改了导出位置：${state.conflict?.path ?? ""}`,
          state.conflict ? { stepId: state.conflict.stepId } : {},
        );
      }
      if (event.mode === "overwrite") {
        return withAudit(
          {
            ...state,
            phase: "executing",
            conflict: null,
            error: null,
            reply: "好，覆盖导出。",
          },
          "confirm",
          `用户确认覆盖：${state.conflict?.path ?? ""}`,
          state.conflict ? { stepId: state.conflict.stepId } : {},
        );
      }
      return withAudit(
        {
          ...state,
          phase: "cancelled",
          cancelled: true,
          conflict: null,
          reply: "已取消导出；已完成的产物保留在产物列表里。",
        },
        "cancel",
        `用户拒绝覆盖：${state.conflict?.path ?? ""}`,
      );
    }

    case "resume-from":
      return withAudit(
        { ...state, phase: "executing", error: null, paused: false, reply: `从 ${event.stepId} 继续。` },
        "resume",
        `从 ${event.stepId} 继续`,
        { stepId: event.stepId },
      );

    case "step-failed":
      return withAudit(
        {
          ...state,
          phase: "error",
          error: event.error,
          reply: `出错了：${event.error}`,
          results: [...state.results, { stepId: event.stepId, ok: false, detail: event.error }],
        },
        "step-failed",
        `${event.stepId} 失败：${event.error}`,
        { stepId: event.stepId },
      );

    case "speak":
      return withAudit({ ...state, phase: "speaking", reply: event.text }, "speak", event.text.slice(0, 80));

    case "speak-done":
      // 说完回到「刚才该在的阶段」：done/error/idle 保持，其它回到 idle。
      return {
        ...state,
        phase:
          state.phase === "done" || state.phase === "error"
            ? state.phase
            : "idle",
      };

    case "pause":
      if (state.phase !== "executing") return state;
      return withAudit({ ...state, phase: "paused", paused: true }, "pause", "用户暂停");

    case "resume":
      if (state.phase !== "paused") return state;
      return withAudit({ ...state, phase: "executing", paused: false }, "resume", "用户继续");

    case "cancel":
      return withAudit(
        {
          ...state,
          phase: "idle",
          cancelled: true,
          paused: false,
          selection: null,
          conflict: null,
          reply: "已取消。",
          error: null,
        },
        "cancel",
        "用户取消",
      );

    case "cancelling":
      return withAudit(
        {
          ...state,
          phase: "cancelling",
          paused: false,
          selection: null,
          conflict: null,
          reply: "正在取消…（不会删除已完成产物；正在等待的后台任务会停止跟踪）",
        },
        "cancel",
        "用户取消（等当前步骤收尾）",
      );

    case "cancelled":
      return withAudit(
        {
          ...state,
          phase: "cancelled",
          cancelled: true,
          paused: false,
          selection: null,
          conflict: null,
          reply: "已取消；已完成的产物保留在产物列表里。",
          error: null,
        },
        "cancel",
        "已取消（保留已完成产物）",
      );

    case "fail":
      return withAudit({ ...state, phase: "error", error: event.error }, "error", event.error);

    default:
      return state;
  }
}
