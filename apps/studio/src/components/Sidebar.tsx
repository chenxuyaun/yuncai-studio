import {
  BookOpen, Clapperboard, FolderOpen, LayoutGrid, ListChecks, MoreHorizontal,
  Settings2, SlidersHorizontal, Sparkles, type LucideIcon,
} from "lucide-react";
import { BrandMark } from "./BrandMark";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import type { Module } from "../lib/mock";
import {
  COMPATIBILITY_PAGES, PRIMARY_SECTIONS, SETTINGS_SECTION,
  TOOL_SECTIONS, activeSectionId, sectionPages, type Section,
} from "../lib/navigation";
import "./shell.css";

const ICONS: Partial<Record<Module, LucideIcon>> = {
  workspace: Sparkles, prompts: BookOpen, works: FolderOpen,
  canvas: LayoutGrid, video: Clapperboard, harness: ListChecks,
  docs: BookOpen, models: Settings2, settings: SlidersHorizontal,
};

/** 导航只改变呈现；每个入口仍指向既有 module。 */
export function Sidebar({ active, onSelect }: { active: Module; onSelect: (module: Module) => void }) {
  const current = activeSectionId(active);
  const compatibilityActive = COMPATIBILITY_PAGES.some((page) => page.id === active);

  const sectionNav = (section: Section) => {
    const Icon = ICONS[section.id] ?? LayoutGrid;
    const selected = current === section.id;
    const childPages = sectionPages(section).filter((page) => page.id !== section.id);

    return (
      <div key={section.id} className="yz-shell-nav-section">
        <button
          type="button"
          onClick={() => onSelect(section.id)}
          data-section={section.id}
          aria-current={selected ? (active === section.id ? "page" : "location") : undefined}
          className={`yz-shell-nav-item ${selected ? "is-active" : ""}`}
        >
          <Icon size={17} strokeWidth={1.65} aria-hidden="true" />
          <span>{section.label}</span>
          {selected && <span className="yz-shell-nav-dot" aria-hidden="true" />}
        </button>
        {selected && childPages.length > 0 && (
          <div className="yz-shell-subnav" role="group" aria-label={`${section.label}页面`}>
            {childPages.map((page) => (
              <button
                key={page.id}
                type="button"
                onClick={() => onSelect(page.id)}
                data-page={page.id}
                aria-current={active === page.id ? "page" : undefined}
                className={active === page.id ? "is-active" : ""}
              >
                <span className="yz-shell-subnav-marker" aria-hidden="true" />
                <span>{page.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="yz-shell-sidebar" aria-label="主导航">
      <button type="button" className="yz-shell-brand" onClick={() => onSelect("workspace")} aria-label="云章，返回创作空间">
        <BrandMark size={30} />
        <span><strong>云章</strong><small>让灵感成为作品</small></span>
      </button>

      <div className="yz-shell-nav-scroll" data-sidebar-sections>
        <div className="yz-shell-group-label">创作与作品</div>
        <nav className="yz-shell-nav-group" aria-label="创作与作品">
          {PRIMARY_SECTIONS.map(sectionNav)}
        </nav>
        <div className="yz-shell-group-label">专业工具</div>
        <nav className="yz-shell-nav-group" aria-label="专业工具">
          {TOOL_SECTIONS.map(sectionNav)}
        </nav>
      </div>

      <div className="yz-shell-sidebar-footer">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={`yz-shell-nav-item yz-shell-compat-trigger ${compatibilityActive ? "is-active" : ""}`}
              aria-current={compatibilityActive ? "location" : undefined}
            >
              <MoreHorizontal size={17} aria-hidden="true" /><span>兼容入口</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="end" className="yz-shell-menu">
            <DropdownMenuLabel>旧版功能仍可使用</DropdownMenuLabel>
            {COMPATIBILITY_PAGES.map((page) => (
              <DropdownMenuItem
                key={page.id}
                onSelect={() => onSelect(page.id)}
                aria-current={active === page.id ? "page" : undefined}
              >
                {page.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="yz-shell-group-label yz-shell-settings-label">设置</div>
        <nav className="yz-shell-nav-group" aria-label="设置">
          {SETTINGS_SECTION.pages.map((page) => {
            const Icon = ICONS[page.id] ?? Settings2;
            return (
              <button
                type="button"
                key={page.id}
                onClick={() => onSelect(page.id)}
                data-page={page.id}
                aria-current={active === page.id ? "page" : undefined}
                className={`yz-shell-nav-item yz-shell-settings-item ${active === page.id ? "is-active" : ""}`}
              >
                <Icon size={16} strokeWidth={1.65} aria-hidden="true" />
                <span>{page.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="yz-shell-footer-note"><span>云章工作室</span><span>v0.1</span></div>
      </div>
    </aside>
  );
}
