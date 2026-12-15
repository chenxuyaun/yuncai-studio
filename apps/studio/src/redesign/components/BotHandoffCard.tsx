import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowUpRight, GitBranch } from "lucide-react";
import { saiosRpc } from "../../saios/saios-api";
import type { AgentBotHandoffResponse, AgentBotHandoffStatus, AgentBotProfile } from "../../saios/saios-api";

const labels: Record<AgentBotHandoffStatus["status"], string> = {
  missing: "目标对话已不可用",
  not_started: "尚未提交",
  running: "处理中",
  completed: "已完成",
  failed: "处理失败",
  cancelled: "已停止",
  awaiting_approval: "等待确认",
  pending: "处理中",
  interrupted: "运行已中断",
};

const action = "inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-xs text-ink-2 hover:bg-paper-3 hover:text-ink disabled:opacity-50";
const field = "mt-1 block w-full rounded-md border border-line bg-paper px-3 py-2 text-sm text-ink";

export function BotHandoffCard({ parentRunId, targetThreadId, targetBotId, bots, targets, onDispatched, onOpen }: {
  parentRunId: string;
  targetThreadId?: string;
  targetBotId?: string | null;
  bots: ReadonlyMap<string, AgentBotProfile>;
  targets: AgentBotProfile[];
  onDispatched: () => void;
  onOpen: (threadId: string) => void;
}) {
  const formId = useId();
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState("");
  const [task, setTask] = useState("");
  const [receipt, setReceipt] = useState<AgentBotHandoffResponse | null>(null);
  const [snapshot, setSnapshot] = useState<AgentBotHandoffStatus | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const submittingRef = useRef(false);
  const threadId = snapshot?.targetThreadId ?? targetThreadId ?? receipt?.targetThreadId;
  const botId = snapshot?.targetBotId ?? targetBotId ?? receipt?.targetBotId;
  const targetName = botId ? bots.get(botId)?.name ?? botId : "目标 Bot";
  const resolvedTarget = botId ?? (targets.some((bot) => bot.id === selected) ? selected : targets[0]?.id ?? "");

  useEffect(() => {
    if (!targetThreadId && !receipt?.targetThreadId) return;
    let disposed = false;
    let timer: number | undefined;
    const poll = async () => {
      let pollAgain = true;
      try {
        const result = await saiosRpc<AgentBotHandoffStatus>("saios_agent_bot_handoff_status", { parentRunId });
        if (disposed) return;
        setSnapshot(result);
        setStatusError(false);
        pollAgain = ["running", "pending", "awaiting_approval"].includes(result.status);
      } catch {
        if (!disposed) setStatusError(true);
      }
      if (!disposed && pollAgain) timer = window.setTimeout(poll, 1500);
    };
    void poll();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [parentRunId, targetThreadId, receipt?.targetThreadId, receipt?.childRunId]);

  const canDispatch = targets.some((bot) => bot.id === resolvedTarget) && (!threadId || snapshot?.status === "not_started");
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = task.trim();
    if (!canDispatch || !text || Array.from(text).length > 2000 || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError("");
    try {
      const result = await saiosRpc<AgentBotHandoffResponse>("saios_agent_bot_handoff", {
        parentRunId, targetBotId: resolvedTarget, task: text,
      });
      setSnapshot(null);
      setReceipt(result);
      setExpanded(false);
      setTask("");
      onDispatched();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "交接提交失败，请重试。");
      onDispatched();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!threadId && !canDispatch) return null;

  return (
    <section className="mt-3 max-w-lg text-sm" aria-label="Bot 交接">
      {threadId && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-paper-2 px-3 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <GitBranch size={15} className="shrink-0 text-indigo-ink" aria-hidden="true" />
            <strong className="break-all font-medium text-ink">交给 {targetName}</strong>
            <span className="text-xs text-ink-2" role="status">
              {statusError ? "状态暂不可用，正在重试" : snapshot ? labels[snapshot.status] : "正在查询状态"}
            </span>
          </div>
          {snapshot?.status !== "missing" && (
            <button type="button" className={action} onClick={() => onOpen(threadId)}>
              打开目标对话 <ArrowUpRight size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {canDispatch && (
        <button
          type="button" className={`${action} ${threadId ? "mt-2" : ""}`}
          aria-expanded={expanded} aria-controls={expanded ? formId : undefined}
          onClick={() => setExpanded((open) => !open)} disabled={submitting}
        >
          <GitBranch size={13} aria-hidden="true" /> {threadId ? "继续提交交接" : "交给另一个 Bot"}
        </button>
      )}
      {expanded && canDispatch && (
        <form id={formId} className="mt-2 grid gap-3 rounded-xl border border-line bg-paper-2 p-3" onSubmit={(event) => void submit(event)}>
          <label className="text-xs text-ink-2">
            目标 Bot
            <select className={field} value={resolvedTarget} onChange={(event) => setSelected(event.target.value)} disabled={submitting || Boolean(threadId)}>
              {targets.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
            </select>
          </label>
          <label className="text-xs text-ink-2">
            交接任务
            <textarea className={field} rows={3} value={task} onChange={(event) => setTask(event.target.value)} disabled={submitting} required aria-describedby={`${formId}-hint`} />
          </label>
          <p id={`${formId}-hint`} className="text-xs text-ink-2">仅发送此处填写的文字，最多 2000 字。</p>
          <div>
            <button type="submit" className={action} disabled={submitting || !task.trim() || Array.from(task.trim()).length > 2000}>
              {submitting ? "正在交接…" : "发送交接"}
            </button>
          </div>
        </form>
      )}
      {error && <p className="mt-2 text-xs text-cinnabar" role="alert">{error}</p>}
    </section>
  );
}
