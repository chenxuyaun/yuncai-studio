import { BookOpen, FolderOpen, MoreHorizontal, Sparkles, type LucideIcon } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  COMPATIBILITY_PAGES, PRIMARY_SECTIONS, SETTINGS_SECTION,
  TOOL_SECTIONS, activeSectionId, sectionPages,
} from "../lib/navigation";
import type { Module } from "../lib/mock";
import "./shell.css";

const ICONS: Partial<Record<Module, LucideIcon>> = {
  workspace: Sparkles, prompts: BookOpen, works: FolderOpen,
};

/** 窄屏保留三个目的地，其他功能用支持键盘和焦点管理的菜单。 */
export function BottomNav({ active, onSelect }: { active: Module; onSelect: (module: Module) => void }) {
  const current = activeSectionId(active);
  const moreActive = !PRIMARY_SECTIONS.some((section) => section.id === current);
  const ariaCurrent = (module: Module) =>
    current === module ? (active === module ? "page" : "location") : undefined;
  return (
    <nav className="yz-shell-bottom-nav lg:hidden" aria-label="移动端主导航">
      {PRIMARY_SECTIONS.map((section) => {
        const Icon = ICONS[section.id] ?? Sparkles;
        return (
          <button
            type="button"
            key={section.id}
            onClick={() => onSelect(section.id)}
            aria-current={
              current === section.id
                ? active === section.id
                  ? "page"
                  : "location"
                : undefined
            }
            className={current === section.id ? "is-active" : ""}
          >
            <Icon size={19} strokeWidth={1.6} aria-hidden="true" /><span>{section.label}</span>
          </button>
        );
      })}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={moreActive ? "is-active" : ""}
            aria-label="更多工具与设置"
            aria-current={moreActive ? "location" : undefined}
          >
            <MoreHorizontal size={20} strokeWidth={1.6} aria-hidden="true" /><span>更多</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" sideOffset={12} className="yz-shell-menu">
          <DropdownMenuLabel>其他页面</DropdownMenuLabel>
          {PRIMARY_SECTIONS.flatMap((section) =>
            sectionPages(section)
              .filter((page) => page.id !== section.id)
              .map((page) => (
                <DropdownMenuItem
                  key={page.id}
                  onSelect={() => onSelect(page.id)}
                  aria-current={active === page.id ? "page" : undefined}
                >
                  {page.label}
                </DropdownMenuItem>
              )),
          )}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>专业工具</DropdownMenuLabel>
          {TOOL_SECTIONS.flatMap((section) => [
            <DropdownMenuItem
              key={section.id}
              onSelect={() => onSelect(section.id)}
              aria-current={ariaCurrent(section.id)}
            >
              {section.label}
            </DropdownMenuItem>,
            ...sectionPages(section)
              .filter((page) => page.id !== section.id)
              .map((page) => (
                <DropdownMenuItem
                  key={page.id}
                  onSelect={() => onSelect(page.id)}
                  aria-current={active === page.id ? "page" : undefined}
                >
                  {page.label}
                </DropdownMenuItem>
              )),
          ])}
          <DropdownMenuSeparator />
          {SETTINGS_SECTION.pages.map((page) => (
            <DropdownMenuItem
              key={page.id}
              onSelect={() => onSelect(page.id)}
              aria-current={active === page.id ? "page" : undefined}
            >
              {page.label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>兼容入口</DropdownMenuLabel>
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
    </nav>
  );
}
