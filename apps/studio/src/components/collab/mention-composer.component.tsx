/**
 * @ 提及委派输入框。
 *
 * 理念（来自 Codeg 文档）：「用 @ 点名智能体是最可靠的委派触发」。
 * 输入 `@` 弹出选择面板（智能体 / 文件 / 会话，原生实现、不依赖下拉组件），
 * 选中后把 @名 插入正文、并在下方落成可删除的徽标（chip）。
 * 提交时把「谁 + 做什么」整理成一条委派草稿回调出去——这里只产出草稿，
 * 不假装真的派了活。
 */
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AtSign, CornerDownLeft, FileText, MessagesSquare, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { cn } from "../../lib/utils";

export type MentionKind = "agent" | "file" | "session";

export interface MentionOption {
  id: string;
  label: string;
  kind: MentionKind;
  hint?: string;
}

/** 一条委派草稿：谁被点名 + 要它做什么。 */
export interface DelegationDraft {
  /** 完整正文（含 @名 token） */
  text: string;
  /** 被点名的智能体名（who），没有点名时为空 */
  who: string[];
  /** 去掉 @ token 后的任务描述（what） */
  task: string;
  /** 所有被选中的提及项 */
  mentions: MentionOption[];
}

const KIND_META: Record<MentionKind, { label: string; Icon: LucideIcon }> = {
  agent: { label: "智能体", Icon: AtSign },
  file: { label: "文件", Icon: FileText },
  session: { label: "会话", Icon: MessagesSquare },
};

/** 内置的一小组示意项；调用方可通过 options 覆盖。 */
const DEFAULT_OPTIONS: MentionOption[] = [
  { id: "planner", label: "planner", kind: "agent", hint: "主导 / 计划" },
  { id: "executor", label: "executor", kind: "agent", hint: "实现" },
  { id: "reviewer", label: "reviewer", kind: "agent", hint: "只读复核" },
  { id: "codex", label: "Codex", kind: "agent", hint: "通用子智能体" },
  { id: "file:spec", label: "apps/studio/package.json", kind: "file", hint: "真实文件" },
  { id: "session:latest", label: "最近一次评审会话", kind: "session", hint: "会话交接" },
];

/** 从光标前的文本里找 `@query`（最后一个 @ 到光标，query 不含空格）。 */
function findMentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  const segment = before.slice(at + 1);
  if (/\s/.test(segment)) return null;
  return { start: at, query: segment };
}

export function MentionComposer({
  options = DEFAULT_OPTIONS,
  onDelegate,
  placeholder = "用 @ 点名一个智能体，写清要它拿回什么…",
  hint,
  className,
}: {
  options?: MentionOption[];
  /** 提交委派草稿 */
  onDelegate?: (draft: DelegationDraft) => void;
  placeholder?: string;
  /** 覆盖说明文案 */
  hint?: string;
  className?: string;
} = {}) {
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<MentionOption[]>([]);
  const [match, setMatch] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    if (!match) return [];
    const q = match.query.toLowerCase();
    return options.filter((option) => option.label.toLowerCase().includes(q)).slice(0, 8);
  }, [match, options]);

  const open = match !== null && filtered.length > 0;

  const refreshMatch = (value: string, caret: number) => {
    const found = findMentionQuery(value, caret);
    setMatch(found);
    setActive(0);
  };

  const choose = (option: MentionOption) => {
    if (!match) return;
    const el = inputRef.current;
    const caret = el?.selectionStart ?? text.length;
    const before = text.slice(0, match.start);
    const after = text.slice(caret);
    const inserted = `@${option.label} `;
    setText(before + inserted + after);
    setSelected((prev) =>
      prev.some((item) => item.id === option.id) ? prev : [...prev, option],
    );
    setMatch(null);
    setActive(0);
    // 光标落到插入文本之后
    requestAnimationFrame(() => {
      const next = (before + inserted).length;
      el?.focus();
      el?.setSelectionRange(next, next);
    });
  };

  const removeChip = (id: string) => {
    setSelected((prev) => prev.filter((item) => item.id !== id));
  };

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed || !onDelegate) return;
    const who = selected.filter((item) => item.kind === "agent").map((item) => item.label);
    // 任务描述：去掉 @token，剩下的就是「要它做什么」
    const task = trimmed.replace(/@\S+/g, "").replace(/\s+/g, " ").trim();
    onDelegate({ text: trimmed, who, task, mentions: selected });
    setText("");
    setSelected([]);
    setMatch(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (open) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActive((value) => (value + 1) % filtered.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActive((value) => (value - 1 + filtered.length) % filtered.length);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMatch(null);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        choose(filtered[active] ?? filtered[0]);
        return;
      }
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className={cn("relative rounded-lg border border-border bg-card px-3 py-2.5", className)}>
      <div className="mb-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
        <AtSign size={13} className="mt-0.5 shrink-0 text-brand" aria-hidden="true" />
        <span>
          {hint ??
            "@ 提及 = 明确的委派指令。点名智能体，写清「具体、自成一体的请求、指向真实文件、说清要拿回什么」，交接不阻塞、可并行扇出。"}
        </span>
      </div>

      {/* 已选徽标：原生 input 放不下内联 chip，用一行可删除的徽标忠实呈现 */}
      {selected.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {selected.map((item) => {
            const meta = KIND_META[item.kind];
            const { Icon } = meta;
            return (
              <span
                key={item.id}
                className="inline-flex items-center gap-1 rounded-full border border-brand/30 bg-brand-soft px-2 py-0.5 text-[10px] font-medium text-brand"
                title={`${meta.label} · ${item.hint ?? item.id}`}
              >
                <Icon size={10} aria-hidden="true" />
                @{item.label}
                <button
                  type="button"
                  onClick={() => removeChip(item.id)}
                  className="ml-0.5 rounded-full hover:text-brand-hover"
                  aria-label={`移除 @${item.label}`}
                >
                  <X size={10} aria-hidden="true" />
                </button>
              </span>
            );
          })}
        </div>
      )}

      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            refreshMatch(event.target.value, event.target.selectionStart ?? event.target.value.length);
          }}
          onClick={(event) =>
            refreshMatch(event.currentTarget.value, event.currentTarget.selectionStart ?? 0)
          }
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/70"
        />
        <button
          type="button"
          onClick={submit}
          disabled={!text.trim()}
          className="flex shrink-0 items-center gap-1 rounded-[6px] bg-brand px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-brand-hover disabled:opacity-40"
        >
          <CornerDownLeft size={12} aria-hidden="true" />
          生成委派草稿
        </button>
      </div>

      {/* @ 选择面板 */}
      {open && (
        <div className="absolute bottom-full left-3 right-3 z-30 mb-1 max-h-60 overflow-y-auto rounded-lg border border-border bg-popover shadow-lg">
          <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            点名 · 智能体 / 文件 / 会话
          </div>
          {filtered.map((option, index) => {
            const meta = KIND_META[option.kind];
            const { Icon } = meta;
            return (
              <button
                key={option.id}
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
                onMouseEnter={() => setActive(index)}
                className={cn(
                  "flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs transition-colors",
                  index === active ? "bg-brand-soft text-brand" : "text-foreground hover:bg-canvas",
                )}
              >
                <Icon size={13} className="shrink-0 opacity-70" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-medium">{option.label}</span>
                <span className="shrink-0 text-[10px] text-muted-foreground">
                  {option.hint ?? meta.label}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default MentionComposer;
