/**
 * 协作设置面板（只读参考）。
 *
 * 诚实标注（协作设置诚实化 · 选项 a）：
 *   - 云章没有接入 codeg-mcp 一类的协作伴生服务，也没有可写的委托设置通道，
 *     所以「启用委托 / 最大委托深度」两个控件一律 disabled，只展示 Codeg 的
 *     默认参考值（关闭 / 深度 1）。不再用 useState 假装能改 —— 那正是
 *     「能点但不生效」的来源，已移除。
 *   - 云章真实的委派走 harness 流水线（本页上方「协作模式模板」启动台）：
 *     节点按 depends_on 推进、各自独立工作区，没有独立的「委托深度上限」设置。
 *   - 将来真接了协作服务，再在这里接真实的持久化与生效逻辑（那时才恢复可交互）。
 *
 * 移植自 Codeg 的 collaboration-settings / delegation-settings，仅取其形态与
 * 默认参考值；交互语义按云章实际情况改为只读。
 */
import {
  Info,
  Lock,
  Minus,
  Network,
  Plus,
  Power,
  ServerCog,
  Users,
} from "lucide-react";

import { cn } from "../../lib/utils";

/** Codeg 的默认参考值（仅展示，未生效）。 */
const REFERENCE_ENABLED = false;
const DEPTH_MIN = 1;
const DEPTH_MAX = 8;
const REFERENCE_DEPTH = DEPTH_MIN;

/** 禁用控件的统一提示：说清为什么点不了。 */
const READ_ONLY_HINT = "未连接协作服务：只读，不可调整";

export function CollaborationSettings({ className }: { className?: string } = {}) {
  return (
    <div className={cn("rounded-lg border border-border bg-card", className)}>
      {/* 顶部：服务状态 + 只读标记（如实标注） */}
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <ServerCog size={14} className="text-muted-foreground" aria-hidden="true" />
        <span className="text-xs font-semibold text-foreground">协作设置</span>
        <span className="inline-flex items-center gap-1 rounded-full border border-border bg-canvas px-2 py-0.5 text-[10px] font-medium text-fg-muted">
          <Lock size={10} aria-hidden="true" /> 只读
        </span>
        <span
          className="ml-auto inline-flex items-center gap-1 rounded-full border border-border bg-canvas px-2 py-0.5 text-[10px] font-medium text-fg-muted"
          title="云章未接入 codeg-mcp 一类的协作伴生服务"
        >
          <span className="size-1.5 rounded-full bg-fg-muted/60" />
          协作服务 · 未连接
        </span>
      </div>

      <div className="space-y-3 px-3 py-3">
        <div className="flex items-start gap-1.5 rounded-[6px] border border-border bg-canvas px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
          <Info size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            未连接协作服务：以下两项只读、不可调整，也不写入任何后端。云章真实的委派走上方
            「协作模式模板」的 harness 流水线（节点按 depends_on 推进），没有独立的委托深度上限。
            下方数值仅为 Codeg 默认参考，不代表当前生效配置。
          </span>
        </div>

        {/* 启用委托（禁用态） */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Power size={14} className="text-muted-foreground" aria-hidden="true" />
            <div>
              <div className="text-xs font-medium text-foreground">启用委托</div>
              <div className="text-[10px] text-muted-foreground">
                允许主导智能体把子任务派给别的智能体（参考值，未生效）
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={REFERENCE_ENABLED}
            aria-disabled="true"
            disabled
            title={READ_ONLY_HINT}
            aria-label={`启用委托（${READ_ONLY_HINT}）`}
            className="relative h-5 w-9 shrink-0 cursor-not-allowed rounded-full bg-border opacity-60"
          >
            <span className="absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow" />
          </button>
        </div>

        {/* 最大委托深度（禁用态） */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Network size={14} className="text-muted-foreground" aria-hidden="true" />
            <div>
              <div className="text-xs font-medium text-foreground">最大委托深度</div>
              <div className="text-[10px] text-muted-foreground">
                Codeg 参考：默认 {DEPTH_MIN}，范围 {DEPTH_MIN}–{DEPTH_MAX}（未生效）
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled
              title={READ_ONLY_HINT}
              aria-label={`减小深度（${READ_ONLY_HINT}）`}
              className="flex size-6 cursor-not-allowed items-center justify-center rounded-[6px] border border-border text-muted-foreground opacity-40"
            >
              <Minus size={12} aria-hidden="true" />
            </button>
            <span className="w-6 text-center font-mono text-xs font-semibold text-foreground">
              {REFERENCE_DEPTH}
            </span>
            <button
              type="button"
              disabled
              title={READ_ONLY_HINT}
              aria-label={`增大深度（${READ_ONLY_HINT}）`}
              className="flex size-6 cursor-not-allowed items-center justify-center rounded-[6px] border border-border text-muted-foreground opacity-40"
            >
              <Plus size={12} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* 子智能体配置提示（流水线节点的真实约束） */}
        <div className="flex items-start gap-2 rounded-[6px] border border-border bg-canvas px-2.5 py-2">
          <Users size={14} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="text-[11px] leading-relaxed text-muted-foreground">
            <span className="font-medium text-foreground">流水线节点（子智能体）：</span>
            冷启动，只看得到委派过去的任务文本。默认共享同一工作目录；切分大范围任务时给各自 worktree。
            写好委派提示词要「具体、自成一体的请求、指向真实文件、说清要拿回什么」。
          </div>
        </div>
      </div>
    </div>
  );
}

export default CollaborationSettings;