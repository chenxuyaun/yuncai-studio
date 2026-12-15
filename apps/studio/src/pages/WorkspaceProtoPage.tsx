/**
 * R1 图片工作区交互原型页（?module=workspace-proto）。
 *
 * 这是给**用户走查**用的可点击原型，不是成品页：
 * - 八个状态都能点、能切、能看到主操作与说明；
 * - 不接后端、不读真实文件、不下单、不产生费用；
 * - 不占主导航，只能通过深链进入，现有页面行为完全不变。
 *
 * 退出条件（方案 §7 R1）：用「文生两张图 / 用原图修改 / 找模板继续创作」
 * 三个任务走查后，确认默认结果视图、侧栏和主操作位置，再进 R2。
 */
import { useState } from "react";
import { ChevronRight, Info, Layers3 } from "lucide-react";
import {
  PROTO_STATES,
  STATE_SPECS,
  WALKTHROUGH_TASKS,
  type ProtoState,
} from "../lib/workspace-proto-model";
import { ProtoStage } from "../components/workspace/workspace-proto-stage.component";

export function WorkspaceProtoPage() {
  const [state, setState] = useState<ProtoState>("empty");
  const [sidebar, setSidebar] = useState<"none" | "inspiration" | "params" | "versions">("none");
  const [showSpec, setShowSpec] = useState(false);
  const spec = STATE_SPECS[state];

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-proto-page="workspace-r1">
      {/* 顶部条：项目名 / 保存状态 / 模型与模式 / 后台活动 / 导出 */}
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline bg-surface px-4 py-2">
        <span className="text-[13px] font-medium text-brand">云章</span>
        <span className="text-[13px] text-fg">我的第一个项目 ▾</span>
        <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[11px] text-brand">已保存</span>
        <span className="ml-2 text-[12px] text-fg-muted">火山方舟 · 真实生成</span>
        <span className="text-[12px] text-fg-muted">后台活动：无</span>
        <button
          type="button"
          onClick={() => setState("export")}
          className="ml-auto flex h-[32px] items-center rounded-[6px] border border-hairline px-2.5 text-[12px] text-fg hover:border-brand"
        >
          导出
        </button>
      </header>

      {/* 状态切换条：八个状态一键直达，便于逐个走查 */}
      <nav className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-hairline bg-surface px-4 py-2" aria-label="原型状态">
        <span className="mr-1 text-[12px] text-fg-muted">状态：</span>
        {PROTO_STATES.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => setState(id)}
            aria-pressed={state === id}
            className={`flex h-[32px] items-center rounded-full px-3 text-[12px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand ${
              state === id ? "bg-brand text-white" : "border border-hairline text-fg-muted hover:text-fg"
            }`}
          >
            {STATE_SPECS[id].label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setShowSpec((v) => !v)}
          aria-pressed={showSpec}
          className="ml-auto flex h-[32px] items-center gap-1 rounded-full border border-hairline px-2.5 text-[12px] text-fg-muted hover:text-fg"
        >
          <Info size={13} /> 组件规范
        </button>
      </nav>

      {showSpec && (
        <div className="shrink-0 border-b border-hairline bg-canvas/40 px-4 py-3">
          <p className="mb-2 text-[13px] font-medium text-fg">{spec.label} · 交互契约</p>
          <p className="text-[12px] leading-relaxed text-fg-muted">{spec.contract}</p>
          <p className="mt-1 text-[12px] text-fg-muted">主操作：{spec.primary}　｜　用户此刻要回答：{spec.question}</p>
        </div>
      )}

      {/* 主体：结果区 + 按需侧栏（一次只开一类） */}
      <div className="flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          {/* 视图切换：单图 / 对比 / 自由画布（原型里切换到对应状态） */}
          <div className="flex shrink-0 items-center gap-1 border-b border-hairline px-4 py-1.5">
            {(
              [
                ["单图", "candidates"],
                ["对比", "compare"],
                ["自由画布", "versions"],
              ] as const
            ).map(([label, target]) => (
              <button
                key={label}
                type="button"
                onClick={() => setState(target)}
                className="h-[30px] rounded-[6px] px-2.5 text-[12px] text-fg-muted hover:bg-surface hover:text-fg"
              >
                {label}
              </button>
            ))}
            <span className="ml-auto text-[11px] text-fg-muted">三个视图共享同一份作品与草稿</span>
          </div>
          <ProtoStage state={state} go={setState} />
        </main>

        <aside className="hidden w-[260px] shrink-0 flex-col gap-3 border-l border-hairline bg-surface p-4 lg:flex">
          <div className="flex items-center gap-2 text-[13px] font-medium text-fg">
            <Layers3 size={15} /> 按需侧栏
          </div>
          <p className="text-[12px] leading-relaxed text-fg-muted">一次只开一类，不常驻占地方。</p>
          {(
            [
              ["灵感", "inspiration"],
              ["参数", "params"],
              ["版本", "versions"],
            ] as const
          ).map(([label, key]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSidebar((v) => (v === key ? "none" : key))}
              aria-pressed={sidebar === key}
              className={`flex h-[38px] items-center justify-between rounded-[8px] border px-3 text-[13px] ${
                sidebar === key ? "border-brand bg-brand-soft text-brand" : "border-hairline text-fg hover:border-brand"
              }`}
            >
              {label} <ChevronRight size={14} />
            </button>
          ))}
          {sidebar !== "none" && (
            <div className="mt-1 rounded-[8px] border border-dashed border-hairline p-3 text-[12px] leading-relaxed text-fg-muted">
              {sidebar === "inspiration" && "灵感抽屉：搜索/筛选案例 → 查看完整提示词 → 填入当前草稿。已有未发送内容时让你选替换还是追加。"}
              {sidebar === "params" && "参数抽屉：比例、张数、更多高级项。默认只露出常用的，高级路由收进菜单。"}
              {sidebar === "versions" && "版本抽屉：父版本链、所用意图、产物。原图始终可访问。"}
            </div>
          )}
        </aside>
      </div>

      {/* 底部输入区（固定） + 三个走查任务 */}
      <footer className="shrink-0 border-t border-hairline bg-surface px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            defaultValue="一方青石庭院，午后暖光，一池浅水，远山薄雾"
            aria-label="画面描述"
            className="h-[44px] min-w-0 flex-1 rounded-[8px] border border-hairline bg-canvas px-3 text-[14px] text-fg focus:border-brand focus:outline-none"
          />
          <button type="button" onClick={() => setState("withRef")} className="flex h-[44px] items-center rounded-[8px] border border-hairline px-3 text-[13px] text-fg hover:border-brand">参考图</button>
          <button type="button" onClick={() => setState("generating")} className="flex h-[44px] items-center gap-1.5 rounded-[8px] bg-brand px-4 text-[14px] font-medium text-white hover:bg-brand-hover">生成</button>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-fg-muted">
          <span>走查任务：</span>
          {WALKTHROUGH_TASKS.map((task) => (
            <button
              key={task.label}
              type="button"
              onClick={() => setState(task.states[0])}
              title={task.states.map((s) => STATE_SPECS[s].label).join(" → ")}
              className="rounded-full border border-hairline px-2.5 py-1 hover:border-brand hover:text-fg"
            >
              {task.label}
            </button>
          ))}
          <span className="ml-auto">原型不产生真实请求，也不读取本地文件。</span>
        </div>
      </footer>
    </div>
  );
}
