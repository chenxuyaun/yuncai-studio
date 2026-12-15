import { ArrowLeft } from "lucide-react";
import { useCallback, useState } from "react";
import { ToolkitBusinessTool } from "./toolkit/ToolkitBusinessTool";
import { ToolkitHanddrawTool } from "./toolkit/ToolkitHanddrawTool";
import { ToolkitPresentationTool } from "./toolkit/ToolkitPresentationTool";
import { ToolkitWechatTool } from "./toolkit/ToolkitWechatTool";
import type { WechatCoCreateSeed } from "../../lib/api-creator";
import { WorkshopHome } from "./toolkit/workshop/WorkshopHome";
import {
  consumePageContext,
  navigateWithContext,
} from "../saios-api";
import {
  recordToolUsage,
  resolveWorkshopTool,
  type WorkshopTool,
  type WorkshopToolViewId,
} from "./toolkit/workshop/workshop-catalog";

const VIEW_TITLES: Record<WorkshopToolViewId, string> = {
  ppt: "客户提案与报价",
  handdraw: "手绘宣传封面",
  quote: "接单报价",
  wechat: "公众号爆文共创",
};

const CONTEXT_VIEW_IDS: WorkshopToolViewId[] = ["ppt", "handdraw", "quote", "wechat"];

interface WorkshopToolViewState {
  viewId: WorkshopToolViewId;
  prefill?: string;
  /** 配方草稿记录 ID：应用配方时创建，贯穿到执行与重开。 */
  draftId?: string;
  /** PPT 工程 ID：从统一作品列表重开演示文稿工程。 */
  pptProjectId?: string;
  wechatArticleId?: string;
  wechatSeed?: WechatCoCreateSeed;
  seq: number;
}

function readInitialView(): WorkshopToolViewState | null {
  // 深链：navigateWithContext("toolkit", { tool: "ppt", pptProjectId: "…" })
  const ctx = consumePageContext<{
    tool?: string;
    prefill?: string;
    draftId?: string;
    pptProjectId?: string;
    wechatArticleId?: string;
    wechatSeed?: WechatCoCreateSeed;
  }>("toolkit");
  if (ctx?.tool && CONTEXT_VIEW_IDS.includes(ctx.tool as WorkshopToolViewId)) {
    return {
      viewId: ctx.tool as WorkshopToolViewId,
      prefill: ctx.prefill,
      draftId: ctx.draftId,
      pptProjectId: ctx.pptProjectId,
      wechatArticleId: ctx.wechatArticleId,
      wechatSeed: ctx.wechatSeed,
      seq: 0,
    };
  }
  return null;
}

export function SaiosToolkitPage() {
  const [view, setView] = useState<WorkshopToolViewState | null>(readInitialView);

  const openWorkshopTool = useCallback((tool: WorkshopTool, prefill?: string, draftId?: string) => {
    recordToolUsage(tool.id);
    if (tool.route.kind === "toolkit-view") {
      setView({ viewId: tool.route.tool, prefill, draftId, seq: Date.now() });
      return;
    }
    // page 工具：跳转到现有工作台；支持文字预填的页面把原需求带过去。
    const context: Record<string, unknown> = {};
    if (tool.route.contextField && prefill) {
      context[tool.route.contextField] = prefill;
    }
    navigateWithContext(tool.route.page, context);
  }, []);

  const resumeWork = useCallback((work: { targetPage: string; resumeContext: Record<string, unknown> }) => {
    navigateWithContext(work.targetPage, work.resumeContext);
  }, []);

  if (view) {
    const quoteTool = resolveWorkshopTool("quote");
    return (
      <div className="grid gap-4">
        <nav className="flex items-center gap-3" aria-label="工坊导航">
          <button type="button" className="saios-btn-ghost" onClick={() => setView(null)}>
            <ArrowLeft size={14} aria-hidden="true" /> 返回工坊首页
          </button>
          <strong className="text-sm">{VIEW_TITLES[view.viewId]}</strong>
          <span className="saios-page-subtitle">生成与导出在此确认执行</span>
        </nav>
        {view.viewId === "ppt" && (
          <ToolkitPresentationTool
            key={view.seq}
            initialBrief={view.prefill}
            recipeDraftId={view.draftId}
            pptProjectId={view.pptProjectId}
            chainOpen={quoteTool ? (tool, prefill) => openWorkshopTool(tool, prefill) : undefined}
          />
        )}
        {view.viewId === "handdraw" && (
          <ToolkitHanddrawTool key={view.seq} initialTheme={view.prefill} draftId={view.draftId} />
        )}
        {view.viewId === "quote" && (
          <ToolkitBusinessTool key={view.seq} initialProject={view.prefill} />
        )}
        {view.viewId === "wechat" && (
          <ToolkitWechatTool
            key={view.seq}
            initialBrief={view.prefill}
            recipeDraftId={view.draftId}
            wechatArticleId={view.wechatArticleId}
            wechatSeed={view.wechatSeed}
          />
        )}
      </div>
    );
  }

  return <WorkshopHome onOpenTool={openWorkshopTool} onResumeWork={resumeWork} />;
}
