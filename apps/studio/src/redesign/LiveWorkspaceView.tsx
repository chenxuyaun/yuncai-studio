import { lazy, Suspense } from "react";
import type { ComponentType, LazyExoticComponent } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { PageErrorBoundary } from "../saios/PageErrorBoundary";
import { isCreativeWorkspacePage, type EmbeddedShellPage } from "./workspace-routes";
import "./workspace-paper-theme.css";

const PAGE_LABELS: Record<EmbeddedShellPage, string> = {
  agents: "智能体广场",
  tools: "工具集市",
  toolkit: "工具集",
  knowledge: "知识库",
  tasks: "任务中心",
  resources: "资源管理",
  runtime: "AGI 运行时",
  "agent-os": "协同工作台",
  operator: "Agent 运维",
  orchestrator: "工作流编排",
  "model-router": "模型路由",
  "mcp-tools": "MCP 工具",
  "knowledge-graph": "知识图谱",
  "trace-replay": "链路追踪",
};

const PAGES = {
  agents: lazy(async () => ({ default: (await import("../saios/pages/SaiosAgentPlazaPage")).SaiosAgentPlazaPage })),
  tools: lazy(async () => ({ default: (await import("../saios/pages/SaiosToolMarketPage")).SaiosToolMarketPage })),
  toolkit: lazy(async () => ({ default: (await import("../saios/pages/SaiosToolkitPage")).SaiosToolkitPage })),
  knowledge: lazy(async () => ({ default: (await import("../saios/pages/SaiosKnowledgePage")).SaiosKnowledgePage })),
  tasks: lazy(async () => ({ default: (await import("../saios/pages/SaiosTaskCenterPage")).SaiosTaskCenterPage })),
  resources: lazy(async () => ({ default: (await import("../saios/pages/SaiosResourcePage")).SaiosResourcePage })),
  runtime: lazy(async () => ({ default: (await import("../saios/pages/SaiosRuntimePage")).SaiosRuntimePage })),
  "agent-os": lazy(async () => ({ default: (await import("../saios/pages/SaiosAgentOsPage")).SaiosAgentOsPage })),
  operator: lazy(async () => ({ default: (await import("../saios/pages/SaiosOperatorPage")).SaiosOperatorPage })),
  orchestrator: lazy(async () => ({ default: (await import("../saios/pages/SaiosOrchestratorPage")).SaiosOrchestratorPage })),
  "model-router": lazy(async () => ({ default: (await import("../saios/pages/SaiosModelRouterPage")).SaiosModelRouterPage })),
  "mcp-tools": lazy(async () => ({ default: (await import("../saios/pages/SaiosMcpToolsPage")).SaiosMcpToolsPage })),
  "knowledge-graph": lazy(async () => ({ default: (await import("../saios/pages/SaiosKnowledgeGraphPage")).SaiosKnowledgeGraphPage })),
  "trace-replay": lazy(async () => ({ default: (await import("../saios/pages/SaiosTraceReplayPage")).SaiosTraceReplayPage })),
} satisfies Record<EmbeddedShellPage, LazyExoticComponent<ComponentType>>;

export function LiveWorkspaceView({
  page,
  onBack,
  returnLabel,
}: {
  page: EmbeddedShellPage;
  onBack: () => void;
  returnLabel: string;
}) {
  const Page = PAGES[page];
  return (
    <section className="yuncai-live-workspace flex h-full min-h-0 min-w-0 flex-1 flex-col text-ink" aria-label={PAGE_LABELS[page]}>
      <header className="flex shrink-0 items-center gap-3 border-b border-line bg-paper/85 px-5 py-2.5 backdrop-blur md:px-8">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper/90 px-3 text-[12px] text-ink-2 transition hover:border-cinnabar/40 hover:bg-paper-3/40 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cinnabar/50"
          aria-label={`返回${returnLabel}`}
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          返回{returnLabel}
        </button>
        <nav aria-label="工作区面包屑" className="flex min-w-0 items-center gap-1.5 text-[12px] text-ink-3">
          <span className="truncate">{returnLabel}</span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate font-medium text-ink">{PAGE_LABELS[page]}</span>
        </nav>
        <span className="ml-auto hidden text-[11px] text-ink-3 lg:inline">
          {isCreativeWorkspacePage(page) ? "自动同步云章作品与保存保护" : "系统专业模块"}
        </span>
      </header>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5 md:px-8 md:py-6">
        <div className="mx-auto flex w-full max-w-[1440px] flex-col">
          <PageErrorBoundary pageId={page} onBackHome={onBack}>
            <Suspense fallback={<div className="grid min-h-64 place-items-center text-[13px] text-ink-2">正在打开{isCreativeWorkspacePage(page) ? "工作室" : "页面"}…</div>}>
              <Page />
            </Suspense>
          </PageErrorBoundary>
        </div>
      </div>
    </section>
  );
}
