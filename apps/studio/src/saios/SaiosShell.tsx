import { useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Bell,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  FileText,
  FolderOpen,
  Home,
  LayoutGrid,
  ListChecks,
  MessageSquare,
  Search,
  Settings,
  Sparkles,
  Store,
} from "lucide-react";
import type { SaiosPageId } from "./saios-types";
import { SAIOS_SEARCH_PLACEHOLDERS } from "./saios-types";
import "./saios.css";

interface SaiosShellProps {
  activePage: SaiosPageId;
  onNavigate: (page: SaiosPageId) => void;
  onBack?: () => void;
  onExitSaios: () => void;
  children: ReactNode;
}

export function SaiosShell({
  activePage,
  onNavigate,
  onBack,
  onExitSaios,
  children,
}: SaiosShellProps) {
  const [engineOpen, setEngineOpen] = useState(false);
  const [search, setSearch] = useState("");

  return (
    <div className={`saios-root ${activePage === "settings" ? "is-settings-redesign" : ""}`}>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧导航栏 */}
        <aside
          className="flex w-[228px] shrink-0 flex-col border-r border-[rgba(118,150,255,0.14)] bg-[rgba(9,14,31,0.88)] px-3 py-4 backdrop-blur-xl"
          aria-label="saiOS 主导航"
        >
          {/* 品牌标识 */}
          <button
            type="button"
            onClick={() => onNavigate("home")}
            className="mb-4 flex cursor-pointer items-center gap-2.5 rounded-xl px-2 py-1 text-left transition hover:bg-white/5"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 via-violet-500 to-cyan-400 shadow-[0_0_20px_rgba(99,102,241,0.45)]">
              <Sparkles size={18} className="text-white" />
            </div>
            <div>
              <div className="text-[16px] font-bold tracking-wide text-white leading-tight">
                云章工作台
              </div>
              <div className="text-[10px] text-[#8f9fc2]">项目 · 创作 · 作品</div>
            </div>
          </button>

          {/* 导航菜单 */}
          <nav className="saios-scroll flex-1 space-y-1 overflow-y-auto pr-0.5">
            <button
              type="button"
              onClick={() => onNavigate("home")}
              className={`saios-nav-item ${activePage === "home" ? "is-active" : ""}`}
            >
              <Home size={16} />
              <span>项目与作品</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("dialogue")}
              className={`saios-nav-item ${activePage === "dialogue" ? "is-active" : ""}`}
            >
              <MessageSquare size={16} />
              <span>对话中枢</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("knowledge")}
              className={`saios-nav-item ${activePage === "knowledge" ? "is-active" : ""}`}
            >
              <Database size={16} />
              <span>知识库</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("tasks")}
              className={`saios-nav-item ${activePage === "tasks" ? "is-active" : ""}`}
            >
              <ListChecks size={16} />
              <span>任务中心</span>
            </button>

            {/* 平台引擎（高级）默认折叠 */}
            <div>
              <button
                type="button"
                onClick={() => setEngineOpen((v) => !v)}
                className="saios-nav-item justify-between"
              >
                <span className="flex items-center gap-2.5">
                  <Bot size={16} />
                  <span>平台引擎（高级）</span>
                </span>
                {engineOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
              {engineOpen && (
                <div className="mt-0.5 space-y-0.5">
                  <button
                    type="button"
                    onClick={() => onNavigate("agents")}
                    className={`saios-subnav-item ${activePage === "agents" ? "is-active" : ""}`}
                  >
                    <Bot size={14} />
                    <span>智能体广场</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate("tools")}
                    className={`saios-subnav-item ${activePage === "tools" ? "is-active" : ""}`}
                  >
                    <Store size={14} />
                    <span>工具集市</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onNavigate("resources")}
              className={`saios-nav-item ${activePage === "resources" ? "is-active" : ""}`}
            >
              <FolderOpen size={16} />
              <span>资源管理</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate("settings")}
              className={`saios-nav-item ${activePage === "settings" ? "is-active" : ""}`}
            >
              <Settings size={16} />
              <span>系统设置</span>
            </button>
          </nav>

          {/* 底部吉祥物与返回经典壳 */}
          <div className="mt-3 space-y-2 pt-2">
            <div className="relative overflow-hidden rounded-2xl border border-[rgba(118,150,255,0.2)] bg-gradient-to-br from-indigo-950/90 via-slate-900/90 to-cyan-950/80 p-3">
              <div className="text-[11px] leading-relaxed text-indigo-100/90">
                和我一起，
                <br />
                探索无限可能~ <span className="text-amber-300">✦</span>
              </div>
              <div className="mt-1 flex items-end justify-between">
                <span className="text-[10px] text-cyan-300/80">大肥鱼 · 在线</span>
                <svg width="42" height="34" viewBox="0 0 64 52" fill="none" aria-hidden="true">
                  <ellipse cx="32" cy="30" rx="22" ry="17" fill="url(#whaleGrad)" />
                  <path d="M52 28 C60 22, 62 32, 54 35 Z" fill="#60a5fa" />
                  <circle cx="22" cy="26" r="2.6" fill="#0f172a" />
                  <circle cx="21" cy="25" r="0.9" fill="#fff" />
                  <circle cx="33" cy="26" r="2.6" fill="#0f172a" />
                  <circle cx="32" cy="25" r="0.9" fill="#fff" />
                  <path d="M25 32 Q27.5 35 30 32" stroke="#0f172a" strokeWidth="1.6" strokeLinecap="round" fill="none" />
                  <ellipse cx="30" cy="40" rx="13" ry="6" fill="#e0f2fe" opacity="0.85" />
                  <defs>
                    <linearGradient id="whaleGrad" x1="10" y1="12" x2="54" y2="46" gradientUnits="userSpaceOnUse">
                      <stop stopColor="#60a5fa" />
                      <stop offset="1" stopColor="#6366f1" />
                    </linearGradient>
                  </defs>
                </svg>
              </div>
            </div>

            <button
              type="button"
              onClick={onExitSaios}
              className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 text-[11px] text-[#8f9fc2] transition hover:bg-white/[0.08] hover:text-white"
            >
              <ArrowLeft size={12} />
              返回云章经典版
            </button>
          </div>
        </aside>

        {/* 右侧主区域 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* 顶部栏 */}
          <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[rgba(118,150,255,0.14)] bg-[rgba(9,14,31,0.65)] px-6 backdrop-blur-md">
            <button
              type="button"
              onClick={() => (onBack ? onBack() : onNavigate("home"))}
              aria-label="返回上一页"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#93a3c8] transition hover:bg-white/5 hover:text-white"
            >
              <ChevronLeft size={18} />
            </button>

            <div className="relative flex w-full max-w-[460px] items-center">
              <Search size={15} className="pointer-events-none absolute left-3.5 text-[#7f91b8]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={SAIOS_SEARCH_PLACEHOLDERS[activePage]}
                className="h-9 w-full rounded-xl border border-[rgba(118,150,255,0.2)] bg-[rgba(15,23,46,0.75)] pl-10 pr-14 text-[12.5px] text-white placeholder:text-[#7f91b8] focus:border-indigo-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
              />
              <kbd className="pointer-events-none absolute right-2.5 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] text-[#93a3c8]">
                ⌘ K
              </kbd>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                aria-label="通知"
                onClick={() => onNavigate("tasks")}
                className="relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-[#b4c2e0] transition hover:bg-white/10 hover:text-white"
              >
                <Bell size={15} />
                <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-rose-500" />
              </button>
              <button
                type="button"
                aria-label="快捷工具"
                onClick={() => onNavigate("tools")}
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-[#b4c2e0] transition hover:bg-white/10 hover:text-white"
              >
                <LayoutGrid size={15} />
              </button>
              <button
                type="button"
                aria-label="个人设置"
                onClick={() => onNavigate("settings")}
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-gradient-to-br from-indigo-400 to-cyan-400 text-[12px] font-bold text-slate-950 ring-2 ring-indigo-400/40"
              >
                星
              </button>
            </div>
          </header>

          {/* 主内容区 */}
          <main className="saios-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">
            {children}
          </main>

          {/* 底部状态栏 */}
          <footer className="flex h-8 shrink-0 items-center justify-between border-t border-[rgba(118,150,255,0.12)] bg-[rgba(7,11,24,0.85)] px-6 text-[11px] text-[#7e8eb2]">
            <div className="flex items-center gap-2">
              <FileText size={12} className="text-indigo-400" />
              <span>saiOS · 让 AI 融入创作，点亮每一个想法</span>
            </div>
            <span className="font-mono text-[11px] text-[#6d7da3]">v1.0.0</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
