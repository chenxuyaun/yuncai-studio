import type { Module } from "./mock";

/** 导航只组织入口；既有 module 值继续作为深链与页面契约。 */
export type Section = {
  id: Module;
  label: string;
  group: "primary" | "tool" | "settings";
  pages: { id: Module; label: string }[];
};

export const SECTIONS: Section[] = [
  {
    id: "workspace", label: "创作空间", group: "primary",
    pages: [{ id: "workspace", label: "创作空间" }, { id: "studio", label: "旧版创作台" }],
  },
  {
    id: "prompts", label: "灵感库", group: "primary",
    pages: [{ id: "prompts", label: "提示词灵感" }, { id: "gallery", label: "参考图库" }],
  },
  {
    id: "works", label: "我的作品", group: "primary",
    pages: [
      { id: "works", label: "我的作品" },
      { id: "history", label: "历史记录（旧版）" },
      { id: "assets", label: "资产管理（旧版）" },
    ],
  },
  { id: "canvas", label: "自由画布", group: "tool", pages: [{ id: "canvas", label: "自由画布" }] },
  {
    id: "video", label: "视频工作台", group: "tool",
    pages: [{ id: "video", label: "视频制作" }, { id: "lapian", label: "拉片分析" }],
  },
  {
    id: "harness", label: "任务中心", group: "tool",
    pages: [
      { id: "harness", label: "任务" }, { id: "collab", label: "协作" }, { id: "logs", label: "运行日志" },
    ],
  },
  { id: "docs", label: "项目文档", group: "tool", pages: [{ id: "docs", label: "项目文档" }] },
  {
    id: "models", label: "设置", group: "settings",
    pages: [{ id: "models", label: "模型服务" }, { id: "settings", label: "偏好设置" }],
  },
];

export const PRIMARY_SECTIONS = SECTIONS.filter((section) => section.group === "primary");
export const TOOL_SECTIONS = SECTIONS.filter((section) => section.group === "tool");
export const SETTINGS_SECTION = SECTIONS.find((section) => section.group === "settings")!;

/** 兼容入口可达，但不再与当前主流程并列显示。 */
export const COMPATIBILITY_PAGES: { id: Module; label: string }[] = [
  { id: "studio", label: "旧版创作台" },
  { id: "history", label: "历史记录（旧版）" },
  { id: "assets", label: "资产管理（旧版）" },
];
const compatibilityIds = new Set<Module>(COMPATIBILITY_PAGES.map((page) => page.id));

export function sectionOf(module: Module): Section | null {
  return SECTIONS.find((section) => section.pages.some((page) => page.id === module)) ?? null;
}

export function activeSectionId(module: Module): Module {
  return sectionOf(module)?.id ?? module;
}

export function sectionPages(section: Section) {
  return section.pages.filter((page) => !compatibilityIds.has(page.id));
}

export function isCompatibilityPage(module: Module): boolean {
  return compatibilityIds.has(module);
}

export function moduleLabel(module: Module): string {
  if (module === "workspace-proto") return "工作区原型";
  return sectionOf(module)?.pages.find((page) => page.id === module)?.label ?? "云章工作室";
}

export const PROMPTS_PAGE: { id: Module; label: string } = { id: "prompts", label: "灵感库" };
export const WORKSPACE_PROTO_PAGE: { id: Module; label: string } = {
  id: "workspace-proto", label: "工作区原型",
};
export const WORKSPACE_PAGE: { id: Module; label: string } = {
  id: "workspace", label: "创作空间",
};

export const VALID_MODULES: Module[] = Array.from(
  new Set<Module>([
    ...SECTIONS.flatMap((section) => section.pages.map((page) => page.id)),
    WORKSPACE_PROTO_PAGE.id,
  ]),
);

/** 缺省进创作空间；未知旧深链保留历史页回退和可见提示契约。 */
export function parseModuleParam(raw: string | null): { module: Module; invalid: string | null } {
  const value = (raw ?? "").trim();
  if (!value) return { module: "workspace", invalid: null };
  if ((VALID_MODULES as string[]).includes(value)) return { module: value as Module, invalid: null };
  return { module: "history", invalid: value };
}

/** Update only the module query while retaining the current path, other query values, and hash. */
export function moduleHref(
  module: Module,
  location: Pick<Location, "pathname" | "search" | "hash">,
): string {
  const query = new URLSearchParams(location.search);
  query.set("module", module);
  const search = query.toString();
  return `${location.pathname}${search ? `?${search}` : ""}${location.hash}`;
}
