import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";

export interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  commands,
  placeholder = "输入指令、画风编号（FA-002）、配方，或 /封面 主题…",
  resolveQueryCommand,
}: {
  open: boolean;
  onClose: () => void;
  commands: Command[];
  placeholder?: string;
  resolveQueryCommand?: (query: string) => Command | null;
}) {
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ("");
      setIdx(0);
      setTimeout(() => ref.current?.focus(), 30);
    }
  }, [open]);

  const list = useMemo(() => {
    const trimmed = q.trim();
    const dynamic = trimmed && resolveQueryCommand ? resolveQueryCommand(trimmed) : null;
    const lowered = trimmed.toLowerCase();
    const matched = lowered
      ? commands.filter((c) => `${c.label} ${c.hint ?? ""}`.toLowerCase().includes(lowered))
      : commands;
    const capped = matched.slice(0, 60);
    return dynamic ? [dynamic, ...capped] : capped;
  }, [commands, q, resolveQueryCommand]);

  if (!open) return null;

  const exec = (c?: Command) => {
    if (!c) return;
    onClose();
    c.run();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-ink/25 pt-[14vh] backdrop-blur-sm" onClick={onClose}>
      <div className="rise glass w-[600px] max-w-[92vw] overflow-hidden rounded-2xl border border-line shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
          <Icon name="search" className="h-5 w-5 text-ink-3" />
          <input
            ref={ref}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIdx((i) => Math.min(i + 1, Math.max(0, list.length - 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIdx((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                exec(list[idx]);
              } else if (e.key === "Escape") onClose();
            }}
            placeholder={placeholder}
            className="flex-1 bg-transparent text-[15px] outline-none placeholder:text-ink-3"
          />
          <kbd className="mono rounded border border-line px-1.5 py-0.5 text-[10px] text-ink-3">ESC</kbd>
        </div>
        <ul className="max-h-[360px] overflow-y-auto p-2">
          {list.length === 0 && <li className="px-3 py-6 text-center text-[14px] text-ink-3">没有匹配的指令或画风编号</li>}
          {list.map((c, i) => (
            <li key={c.id}>
              <button
                onMouseEnter={() => setIdx(i)}
                onClick={() => exec(c)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition ${i === idx ? "bg-paper-3/80" : ""}`}
              >
                <Icon name={c.icon} className="h-[18px] w-[18px] shrink-0 text-ink-2" />
                <span className="flex-1 truncate text-[14px]">{c.label}</span>
                {c.hint && <span className="mono shrink-0 text-[10.5px] text-ink-3">{c.hint}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
