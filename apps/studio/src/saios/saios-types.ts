export type SaiosPageId =
  | "home"
  | "dialogue"
  | "image"
  | "video"
  | "drawing"
  | "music"
  | "comic"
  | "novel"
  | "character"
  | "agents"
  | "tools"
  | "toolkit"
  | "knowledge"
  | "tasks"
  | "resources"
  | "settings"
  | "runtime"
  | "agent-os"
  | "operator"
  | "orchestrator"
  | "model-router"
  | "mcp-tools"
  | "knowledge-graph"
  | "trace-replay";

export const SAIOS_SEARCH_PLACEHOLDERS: Record<SaiosPageId, string> = {
  home: "搜索功能、智能体、工具或内容...",
  dialogue: "搜索对话、模型、文档内容...",
  image: "搜索功能、智能体、工具或内容...",
  video: "搜索分镜、视频项目或模板...",
  drawing: "搜索绘制工程、参考图或导出记录...",
  music: "搜索曲风、情绪、曲目、模板...",
  comic: "搜索分镜、章节或画风模板...",
  novel: "搜索章节、角色、设定、灵感...",
  character: "搜索角色、标签、作品...",
  agents: "搜索功能、智能体、工具或内容...",
  tools: "搜索工具、插件、模板...",
  toolkit: "搜索工具、配方、作品...",
  knowledge: "搜索文档、素材、知识内容...",
  tasks: "搜索任务、类型、状态、任务名称...",
  resources: "搜索文件名、标签、格式...",
  settings: "搜索设置、账号、安全、模型配置...",
  runtime: "搜索 Agent、任务、模型、工具...",
  "agent-os": "搜索工作流、Agent 或协同任务...",
  operator: "搜索智能体、审批记录或策略...",
  orchestrator: "搜索 DAG 节点、Run ID 或日志...",
  "model-router": "搜索模型、路由策略或 API 端点...",
  "mcp-tools": "搜索 MCP 工具、服务或风险等级...",
  "knowledge-graph": "搜索实体、关系或记忆节点...",
  "trace-replay": "搜索 Span、检索结果或追踪链路...",
};

export const VALID_SAIOS_PAGES = new Set<SaiosPageId>(
  Object.keys(SAIOS_SEARCH_PLACEHOLDERS) as SaiosPageId[],
);

export function normalizeSaiosPageId(raw?: string): SaiosPageId {
  if (raw && VALID_SAIOS_PAGES.has(raw as SaiosPageId)) {
    return raw as SaiosPageId;
  }
  return "home";
}
