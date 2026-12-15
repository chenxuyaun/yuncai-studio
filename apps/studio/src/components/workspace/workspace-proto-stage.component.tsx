/**
 * R1 原型的八种状态渲染：只画界面与可点操作，不接后端、不读真实文件。
 *
 * 目标是让用户走查「默认结果视图、侧栏位置、主操作位置」——
 * 每个按钮都要能点，点了要么切状态、要么给可见反馈，不能是死图。
 */
import { useState } from "react";
import { Check, ChevronRight, ImagePlus, Layers, Loader2, Sparkles, Upload } from "lucide-react";
import {
  PROTO_WORKS,
  PROTO_VERSIONS,
  STATE_SPECS,
  type ProtoState,
  type ProtoWork,
} from "../../lib/workspace-proto-model";

/** 占位作品卡：CSS 渐变代替真实图片，避免引用外部/版权素材。 */
function WorkCard({
  work,
  selected,
  onSelect,
  compact,
}: {
  work: ProtoWork;
  selected?: boolean;
  onSelect?: () => void;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={`group relative flex flex-col overflow-hidden rounded-xl border bg-surface text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand ${
        selected ? "border-brand ring-2 ring-brand/30" : "border-hairline hover:border-brand/60"
      }`}
    >
      <div className={`aspect-[4/3] w-full bg-gradient-to-br ${work.tone}`}>
        <span className="flex h-full items-center justify-center text-[12px] text-black/30">
          {compact ? "" : "作品预览"}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <span className="truncate text-[13px] text-fg">{work.label}</span>
        <span className="shrink-0 text-[11px] text-fg-muted">{work.ratio}</span>
      </div>
      {selected && (
        <span className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-brand text-white">
          <Check size={14} strokeWidth={2} />
        </span>
      )}
    </button>
  );
}

function StageFrame({
  state,
  go,
  children,
}: {
  state: ProtoState;
  go: (next: ProtoState) => void;
  children: React.ReactNode;
}) {
  const spec = STATE_SPECS[state];
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-[15px] font-medium text-fg">结果区</h3>
        <span className="rounded-full bg-brand-soft px-2.5 py-1 text-[12px] text-brand">{spec.label}</span>
        <span className="text-[12px] text-fg-muted">{spec.question}</span>
      </div>
      {children}
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
        <button
          type="button"
          onClick={() => go("export")}
          className="flex h-[44px] items-center gap-1.5 rounded-[8px] bg-brand px-4 text-[14px] font-medium text-white hover:bg-brand-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
        >
          {spec.primary}
          <ChevronRight size={16} strokeWidth={2} />
        </button>
        <span className="text-[12px] text-fg-muted">常驻主操作：{spec.primary}</span>
      </div>
    </section>
  );
}

export function ProtoStage({
  state,
  go,
}: {
  state: ProtoState;
  go: (next: ProtoState) => void;
}) {
  const [selected, setSelected] = useState<string>("w2");

  if (state === "empty") {
    return (
      <StageFrame state={state} go={go}>
        <div className="grid flex-1 place-items-center rounded-xl border border-dashed border-hairline bg-canvas/40 p-8">
          <div className="flex max-w-md flex-col items-center gap-5 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-soft text-brand">
              <Sparkles size={26} strokeWidth={1.8} />
            </div>
            <div>
              <p className="text-[16px] font-medium text-fg">想做什么图？</p>
              <p className="mt-1 text-[13px] leading-relaxed text-fg-muted">
                直接写一句话开始；也可以先放一张参考图，或从灵感里挑一个方向。
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" onClick={() => go("withRef")} className="flex h-[40px] items-center gap-1.5 rounded-[8px] bg-brand px-3.5 text-[13px] text-white hover:bg-brand-hover">
                <Sparkles size={15} /> 描述生成
              </button>
              <button type="button" onClick={() => go("withRef")} className="flex h-[40px] items-center gap-1.5 rounded-[8px] border border-hairline px-3.5 text-[13px] text-fg hover:border-brand">
                <Upload size={15} /> 上传图片修改
              </button>
              <button type="button" onClick={() => go("withRef")} className="flex h-[40px] items-center gap-1.5 rounded-[8px] border border-hairline px-3.5 text-[13px] text-fg hover:border-brand">
                <ImagePlus size={15} /> 找个灵感
              </button>
            </div>
            <p className="text-[12px] text-fg-muted">上次的项目会自动留在这里，不用先命名。</p>
          </div>
        </div>
      </StageFrame>
    );
  }

  if (state === "withRef") {
    return (
      <StageFrame state={state} go={go}>
        <div className="flex flex-1 flex-col gap-4 rounded-xl border border-hairline bg-surface p-5">
          <div className="flex items-center gap-3">
            <div className="h-16 w-16 shrink-0 rounded-[8px] bg-gradient-to-br from-amber-200 to-orange-300" />
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-fg">参考图 · 青石庭院.jpg</p>
              <p className="text-[12px] text-brand">当前操作：修改这张图</p>
              <p className="mt-0.5 text-[12px] text-fg-muted">移除后就回到生成模式，不会偷偷带进请求</p>
            </div>
          </div>
          <label className="text-[13px] text-fg" htmlFor="proto-prompt">画面描述或修改要求</label>
          <textarea
            id="proto-prompt"
            rows={3}
            defaultValue="一方青石庭院，午后暖光，加一池浅水，远山薄雾，写实摄影"
            className="w-full resize-none rounded-[8px] border border-hairline bg-canvas px-3 py-2 text-[14px] leading-relaxed text-fg focus:border-brand focus:outline-none"
          />
          <div className="flex flex-wrap gap-2 text-[12px] text-fg-muted">
            <span className="rounded-[6px] border border-hairline px-2 py-1">比例 3:2</span>
            <span className="rounded-[6px] border border-hairline px-2 py-1">数量 2 张</span>
            <span className="rounded-[6px] border border-hairline px-2 py-1">真实生成 · 火山方舟</span>
            <span className="rounded-[6px] bg-brand-soft px-2 py-1 text-brand">已保存草稿</span>
          </div>
          <button type="button" onClick={() => go("generating")} className="h-[40px] w-fit rounded-[8px] border border-hairline px-4 text-[13px] text-fg hover:border-brand">
            切去设置后再回来，草稿仍在
          </button>
        </div>
      </StageFrame>
    );
  }

  if (state === "generating") {
    return (
      <StageFrame state={state} go={go}>
        <div className="grid flex-1 grid-cols-2 gap-3">
          {[0, 1].map((i) => (
            <div key={i} className="flex aspect-[4/3] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-hairline bg-canvas/40">
              <Loader2 size={24} className="animate-spin text-brand" />
              <span className="text-[13px] text-fg">{i === 0 ? "运行中" : "排队中"}</span>
              <span className="text-[12px] text-fg-muted">火山方舟 · 这张图完成后就地显示</span>
            </div>
          ))}
        </div>
        <p className="text-[12px] text-fg-muted">
          占位卡占住未来结果的位置；没有百分比时只说当前阶段，不编造进度。切换到别的项目也不会中断。
        </p>
        <button type="button" onClick={() => go("candidates")} className="h-[36px] w-fit rounded-[8px] border border-hairline px-3 text-[12px] text-fg hover:border-brand">
          模拟出图完成
        </button>
      </StageFrame>
    );
  }

  if (state === "candidates") {
    return (
      <StageFrame state={state} go={go}>
        <div className="grid flex-1 grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
          {PROTO_WORKS.map((work) => (
            <WorkCard key={work.id} work={work} selected={selected === work.id} onSelect={() => setSelected(work.id)} />
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => go("withRef")} className="h-[36px] rounded-[8px] border border-hairline px-3 text-[12px] text-fg hover:border-brand">继续修改</button>
          <button type="button" onClick={() => go("compare")} className="h-[36px] rounded-[8px] border border-hairline px-3 text-[12px] text-fg hover:border-brand">对比</button>
          <button type="button" onClick={() => go("versions")} className="h-[36px] rounded-[8px] border border-hairline px-3 text-[12px] text-fg hover:border-brand">版本</button>
          <button type="button" onClick={() => go("export")} className="h-[36px] rounded-[8px] border border-hairline px-3 text-[12px] text-fg hover:border-brand">导出</button>
        </div>
        <p className="text-[12px] text-fg-muted">结果自动进「我的作品」；选中只改查看对象，不改变已明确设置的修改参考。</p>
      </StageFrame>
    );
  }

  if (state === "compare") {
    const pair = PROTO_WORKS.slice(0, 2);
    return (
      <StageFrame state={state} go={go}>
        <div className="grid flex-1 grid-cols-1 gap-3 md:grid-cols-2">
          {pair.map((work) => (
            <WorkCard key={work.id} work={work} selected={selected === work.id} onSelect={() => setSelected(work.id)} />
          ))}
        </div>
        <p className="text-[12px] text-fg-muted">比例不同用适配显示；并排 / 切换两种方式都不裁切内容，裁切需要显式操作。</p>
      </StageFrame>
    );
  }

  if (state === "versions") {
    return (
      <StageFrame state={state} go={go}>
        <div className="flex flex-1 flex-col gap-2">
          {PROTO_VERSIONS.map((work, i) => (
            <div key={work.id} className="flex items-center gap-3 rounded-[8px] border border-hairline bg-surface p-2.5">
              <div className={`h-12 w-12 shrink-0 rounded-[6px] bg-gradient-to-br ${work.tone}`} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] text-fg">{work.label}</p>
                <p className="text-[12px] text-fg-muted">{work.parent ? `由 ${PROTO_VERSIONS[i - 1]?.label} 修改而来` : "原始版本 · 始终可访问"}</p>
              </div>
              <button type="button" onClick={() => setSelected(work.id)} className="h-[34px] shrink-0 rounded-[6px] border border-hairline px-2.5 text-[12px] text-fg hover:border-brand">查看</button>
            </div>
          ))}
        </div>
        <p className="text-[12px] text-fg-muted">每次修改产生子版本；原图不会被覆盖，父版本与使用的意图一起记录。</p>
      </StageFrame>
    );
  }

  if (state === "export") {
    return (
      <StageFrame state={state} go={go}>
        <div className="flex flex-1 flex-col gap-4 rounded-xl border border-hairline bg-surface p-5">
          <p className="text-[14px] font-medium text-fg">导出 1 张作品</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-[13px] text-fg">格式
              <select className="h-[40px] rounded-[8px] border border-hairline bg-canvas px-2 text-[13px] text-fg">
                <option>PNG（无损）</option><option>JPEG（较小）</option><option>WebP</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[13px] text-fg">范围
              <select className="h-[40px] rounded-[8px] border border-hairline bg-canvas px-2 text-[13px] text-fg">
                <option>当前选中</option><option>全部候选（4 张）</option>
              </select>
            </label>
          </div>
          <div className="rounded-[8px] border border-dashed border-hairline p-3 text-[13px] text-fg-muted">
            内部作品已经保存好了，这一步才选择系统里的外部位置。
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => go("candidates")} className="h-[40px] rounded-[8px] bg-brand px-4 text-[13px] text-white hover:bg-brand-hover">选择位置导出</button>
            <button type="button" onClick={() => go("failure")} className="h-[40px] rounded-[8px] border border-hairline px-3 text-[13px] text-fg hover:border-brand">模拟保存失败</button>
          </div>
          <p className="text-[12px] text-fg-muted">导出取消或覆盖冲突不会清空草稿与作品；下载重试不会重新生成。</p>
        </div>
      </StageFrame>
    );
  }

  // failure
  return (
    <StageFrame state={state} go={go}>
      <div className="flex flex-1 flex-col gap-4 rounded-xl border border-[#e8d3d3] bg-[#fbf0f0] p-5">
        <div className="flex items-center gap-2 text-[14px] font-medium text-[#b06060]">
          <Layers size={18} /> 这一单没能确认结果
        </div>
        <p className="text-[13px] leading-relaxed text-fg">
          请求可能仍在上游运行。页面不会推断它已经停止，用原任务 ID 继续对账。
        </p>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => go("candidates")} className="h-[40px] rounded-[8px] bg-brand px-4 text-[13px] text-white hover:bg-brand-hover">继续跟踪</button>
          <button type="button" onClick={() => go("candidates")} className="h-[40px] rounded-[8px] border border-hairline bg-surface px-3 text-[13px] text-fg hover:border-brand">重试下载</button>
          <button type="button" onClick={() => go("generating")} className="h-[40px] rounded-[8px] border border-hairline bg-surface px-3 text-[13px] text-fg hover:border-brand">重新生成（会新下单）</button>
        </div>
        <p className="text-[12px] text-fg-muted">三个动作含义不同：只有「重新生成」会提交新请求并说明费用；重复点击不会重复下单。</p>
      </div>
    </StageFrame>
  );
}
