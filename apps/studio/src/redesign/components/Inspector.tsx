import { useState } from "react";
import { Icon } from "./Icon";
import { LOCK_OPTIONS } from "../data";
import type { Params, Project } from "../types";

interface Props {
  project: Project;
  locks: string[];
  setLocks: (l: string[]) => void;
  params: Params;
  setParams: (p: Params) => void;
  mode: "collab" | "auto";
  setMode: (m: "collab" | "auto") => void;
  onToggleCanon: () => void;
  onSetActive: (id: string) => void;
  onToggleSave: (id: string) => void;
  onClose: () => void;
}

type Tab = "context" | "params" | "versions";

const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: "context", label: "沿用", icon: "lock" },
  { key: "params", label: "参数", icon: "sliders" },
  { key: "versions", label: "版本", icon: "history" },
];

export function Inspector({ project, locks, setLocks, params, setParams, mode, setMode, onToggleCanon, onSetActive, onToggleSave, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("context");
  const versions = project.msgs.flatMap((m) => (m.version ? [m.version] : []));
  const tokens = Math.min(198, 6 + project.msgs.length * 3.4 + (project.canonOn ? 4 : 0));

  const toggleLock = (l: string) => setLocks(locks.includes(l) ? locks.filter((x) => x !== l) : [...locks, l]);

  return (
    <aside className="glass flex h-full w-[320px] shrink-0 flex-col border-l border-line">
      <div className="flex items-center justify-between px-5 pt-5">
        <div>
          <div className="mono text-[10px] uppercase text-ink-3">Agent Console</div>
          <div className="text-[17px] font-semibold tracking-wide">创作控制台</div>
        </div>
        <button onClick={onClose} className="grid h-8 w-8 place-items-center rounded-full text-ink-2 hover:bg-paper-3" title="收起">
          <Icon name="x" className="h-4 w-4" />
        </button>
      </div>

      {/* Agent state */}
      <div className="mx-5 mt-4 rounded-xl border border-line bg-paper/70 p-3.5">
        <div className="flex items-center gap-2.5">
          <span className="relative grid h-9 w-9 place-items-center rounded-full bg-[conic-gradient(from_200deg,#b2352b,#274a9d,#2f7d6b,#b2352b)]">
            <span className="grid h-[30px] w-[30px] place-items-center rounded-full bg-paper">
              <Icon name="sparkle" className="h-4 w-4 text-indigo-ink" />
            </span>
          </span>
          <div className="min-w-0">
            <div className="text-[14px]">云章 · Atlas-7</div>
            <div className="mono text-[10px] text-ink-3">多模态创作智能体 · 长程记忆</div>
          </div>
        </div>
        <div className="mt-3">
          <div className="mono flex justify-between text-[10px] text-ink-3">
            <span>上下文记忆</span>
            <span>{tokens.toFixed(1)}k / 200k</span>
          </div>
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-paper-3">
            <div className="h-full rounded-full bg-gradient-to-r from-cinnabar via-indigo-ink to-jade transition-all duration-700" style={{ width: `${(tokens / 200) * 100 * 4}%` }} />
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-paper-3/60 p-1 text-[13px]">
          {(
            [
              ["collab", "协作 · 逐步确认"],
              ["auto", "自主 · 深度推进"],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              onClick={() => setMode(k)}
              className={`rounded-md px-2 py-1.5 transition ${mode === k ? "bg-paper text-ink shadow-sm" : "text-ink-2 hover:text-ink"}`}
            >
              {l}
            </button>
          ))}
        </div>
      </div>

      {/* Tabs */}
      <div className="mt-4 flex gap-1 border-b border-line px-5">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`relative flex items-center gap-1.5 px-3 pb-2.5 text-[14px] transition ${tab === t.key ? "text-ink" : "text-ink-3 hover:text-ink-2"}`}
          >
            <Icon name={t.icon} className="h-4 w-4" />
            {t.label}
            {tab === t.key && <span className="absolute inset-x-2 -bottom-px h-[2px] rounded bg-cinnabar" />}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {tab === "context" && (
          <div className="rise space-y-5">
            <section>
              <div className="mono mb-2 text-[10px] uppercase text-ink-3">锁定图层 · 本次不改动</div>
              <div className="flex flex-wrap gap-2">
                {LOCK_OPTIONS.map((l) => {
                  const on = locks.includes(l);
                  return (
                    <button
                      key={l}
                      onClick={() => toggleLock(l)}
                      className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] transition ${
                        on ? "border-indigo-ink/40 bg-indigo-ink/10 text-indigo-ink" : "border-line bg-paper/60 text-ink-2 hover:border-ink-3"
                      }`}
                    >
                      <Icon name={on ? "lock" : "eye"} className="h-3.5 w-3.5" />
                      {l}
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 text-[12px] leading-relaxed text-ink-3">被锁定的元素会在下一次生成时原样保留,云章只改动其余部分。</p>
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between">
                <div className="mono text-[10px] uppercase text-ink-3">长期记忆 · 设定集</div>
                {project.canon && (
                  <button onClick={onToggleCanon} className={`relative h-5 w-9 rounded-full transition ${project.canonOn ? "bg-jade" : "bg-paper-3"}`}>
                    <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-paper shadow transition-all ${project.canonOn ? "left-[18px]" : "left-0.5"}`} />
                  </button>
                )}
              </div>
              {project.canon ? (
                <div className={`rounded-xl border border-line bg-paper/70 p-3 transition ${project.canonOn ? "" : "opacity-50"}`}>
                  <div className="flex items-center gap-2 text-[14px]">
                    <Icon name="layers" className="h-4 w-4 text-cinnabar" />
                    {project.canon.name}
                  </div>
                  <ul className="mt-2.5 space-y-1.5">
                    {project.canon.entries.map((e) => (
                      <li key={e.name} className="flex items-center gap-2 text-[13px]">
                        <span className="mono rounded bg-paper-3 px-1.5 py-0.5 text-[10px] text-ink-2">{e.kind}</span>
                        <span className="truncate text-ink-2">{e.name}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-line p-4 text-center text-[13px] text-ink-3">
                  此对话尚无设定集。
                  <br />
                  继续创作,云章会自动沉淀角色与世界观。
                </div>
              )}
            </section>
          </div>
        )}

        {tab === "params" && (
          <div className="rise space-y-6">
            <Slider label="变化强度" hint="越高越敢改" value={params.variation} onChange={(v) => setParams({ ...params, variation: v })} />
            <Slider label="光照亮度" hint="整体明暗倾向" value={params.light} onChange={(v) => setParams({ ...params, light: v })} />
            <Slider label="一致性" hint="与上一版的贴合度" value={params.consistency} onChange={(v) => setParams({ ...params, consistency: v })} />
            <button
              onClick={() => setParams({ variation: 32, light: 50, consistency: 88 })}
              className="mono text-[11px] text-ink-3 underline-offset-4 hover:text-cinnabar hover:underline"
            >
              恢复默认参数
            </button>
          </div>
        )}

        {tab === "versions" && (
          <ol className="rise relative space-y-4 pl-5 before:absolute before:left-[5px] before:top-2 before:bottom-2 before:w-px before:bg-line">
            {versions.length === 0 && <li className="text-[13px] text-ink-3">还没有版本,说出你的想法开始吧。</li>}
            {[...versions].reverse().map((v) => {
              const active = project.activeVersion === v.id;
              return (
                <li key={v.id} className="relative">
                  <span className={`absolute -left-5 top-3 h-[11px] w-[11px] rounded-full border-2 border-paper ${active ? "bg-cinnabar" : "bg-ink-3"}`} />
                  <button
                    onClick={() => onSetActive(v.id)}
                    className={`block w-full overflow-hidden rounded-xl border text-left transition ${active ? "border-cinnabar/50 shadow-md" : "border-line hover:border-ink-3"}`}
                  >
                    <img src={v.src} alt="" className="h-20 w-full object-cover" style={{ filter: v.filter }} />
                    <div className="flex items-center gap-2 bg-paper/80 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] text-ink">版本 {String(v.no).padStart(2, "0")} · {v.title}</div>
                        <div className="mono text-[10px] text-ink-3">{v.ts}</div>
                      </div>
                      <span
                        role="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleSave(v.id);
                        }}
                        className={`grid h-7 w-7 place-items-center rounded-full ${v.saved ? "bg-cinnabar/10 text-cinnabar" : "text-ink-3 hover:bg-paper-3"}`}
                        title={v.saved ? "已保留" : "保留此版"}
                      >
                        <Icon name={v.saved ? "check" : "star"} className="h-4 w-4" />
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </aside>
  );
}

function Slider({ label, hint, value, onChange }: { label: string; hint: string; value: number; onChange: (v: number) => void }) {
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <span className="text-[14px]">
          {label} <span className="ml-1 text-[11px] text-ink-3">{hint}</span>
        </span>
        <span className="mono text-[12px] text-indigo-ink">{value}</span>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="ink-range"
        style={{ ["--p" as string]: `${value}%` }}
      />
    </div>
  );
}
