import { useState } from "react";
import { Icon } from "./Icon";
import { INSPIRATIONS } from "../data";
import type { Inspiration } from "../data";

interface Props {
  onUse: (i: Inspiration) => void;
  onOpenDrawer: () => void;
}

export function Inspire({ onUse, onOpenDrawer }: Props) {
  const tags = Array.from(new Set(INSPIRATIONS.flatMap((i) => i.tags)));
  const [tag, setTag] = useState<string | null>(null);
  const list = tag ? INSPIRATIONS.filter((i) => i.tags.includes(tag)) : INSPIRATIONS;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header className="flex items-end gap-3 px-6 pt-5 md:px-10">
        <button onClick={onOpenDrawer} className="mb-2 grid h-9 w-9 place-items-center rounded-full text-ink-2 hover:bg-paper-3 md:hidden">
          <Icon name="menu" />
        </button>
        <div className="flex flex-1 items-end gap-4 border-b border-line pb-3">
          <h1 className="text-[28px] font-semibold leading-none tracking-wide md:text-[34px]">灵感</h1>
          <span className="mono mb-0.5 text-[11px] text-ink-3">由 Atlas-7 策展 · 一键带入对话</span>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-7 md:px-10">
        <div className="mx-auto max-w-[1280px]">
          <div className="mb-6 flex flex-wrap gap-2">
            <button onClick={() => setTag(null)} className={`rounded-full border px-3.5 py-1 text-[13px] transition ${tag === null ? "border-ink bg-ink text-paper" : "border-line text-ink-2 hover:border-ink-3"}`}>
              全部
            </button>
            {tags.map((t) => (
              <button key={t} onClick={() => setTag(t)} className={`rounded-full border px-3.5 py-1 text-[13px] transition ${tag === t ? "border-ink bg-ink text-paper" : "border-line text-ink-2 hover:border-ink-3"}`}>
                {t}
              </button>
            ))}
          </div>

          <div className="columns-1 gap-6 sm:columns-2 xl:columns-3 [&>*]:mb-6">
            {list.map((i, idx) => (
              <article key={i.id} className="rise group relative break-inside-avoid overflow-hidden rounded-2xl border border-line bg-paper/70" style={{ animationDelay: `${idx * 60}ms` }}>
                <div className="relative overflow-hidden">
                  <img src={i.src} alt={i.title} className={`w-full object-cover transition duration-700 group-hover:scale-105 ${idx % 2 ? "aspect-[4/5]" : "aspect-[4/3]"}`} />
                  <div className="absolute inset-0 bg-gradient-to-t from-ink/70 via-transparent to-transparent opacity-0 transition group-hover:opacity-100" />
                  <button
                    onClick={() => onUse(i)}
                    className="absolute bottom-4 left-4 flex translate-y-2 items-center gap-2 rounded-full bg-paper px-4 py-2 text-[14px] text-indigo-ink opacity-0 shadow-lg transition group-hover:translate-y-0 group-hover:opacity-100"
                  >
                    <Icon name="sparkle" className="h-4 w-4" />
                    带入对话
                  </button>
                </div>
                <div className="p-4">
                  <div className="text-[17px]">{i.title}</div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">{i.prompt}</p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {i.tags.map((t) => (
                      <span key={t} className="mono rounded bg-paper-3/70 px-1.5 py-0.5 text-[10px] text-ink-2">
                        #{t}
                      </span>
                    ))}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
