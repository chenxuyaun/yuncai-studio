import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Sidebar } from "./components/Sidebar";
import { ChatView } from "./components/ChatView";
import { Inspector } from "./components/Inspector";
import { Works } from "./components/Works";
import { Inspire } from "./components/Inspire";
import { CommandPalette } from "./components/CommandPalette";
import type { Command } from "./components/CommandPalette";
import { DEFAULT_PARAMS, FALLBACK_RULE, RULES, SOURCES, img, seedProjects } from "./data";
import type { Inspiration } from "./data";
import type { Msg, Params, Project, Version, ViewKey } from "./types";

const uid = () => Math.random().toString(36).slice(2, 9);
const STEP_MS = 650;

interface RunOpts {
  base?: Version | null;
  forceSrc?: string;
  refs?: string[];
}

export default function App() {
  const [projects, setProjects] = useState<Project[]>(seedProjects);
  const [currentId, setCurrentId] = useState(seedProjects[0].id);
  const [view, setView] = useState<ViewKey>("chat");
  const [inspectorOpen, setInspectorOpen] = useState(() => (typeof window !== "undefined" ? window.innerWidth >= 1280 : true));
  const [palette, setPalette] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [locks, setLocks] = useState<string[]>(["人物", "场景结构"]);
  const [params, setParams] = useState<Params>(DEFAULT_PARAMS);
  const [mode, setMode] = useState<"collab" | "auto">("collab");
  const [toast, setToast] = useState<string | null>(null);

  const ctx = useRef({ projects, locks, params, mode });
  ctx.current = { projects, locks, params, mode };
  const toastTimer = useRef<number | undefined>(undefined);

  const notify = useCallback((t: string) => {
    setToast(t);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const project = projects.find((p) => p.id === currentId) ?? projects[0];
  const busy = project.msgs.some((m) => m.status === "running");
  const anyBusy = projects.some((p) => p.msgs.some((m) => m.status === "running"));

  const patchProject = useCallback((pid: string, fn: (p: Project) => Project) => {
    setProjects((ps) => ps.map((p) => (p.id === pid ? fn(p) : p)));
  }, []);

  /* ---------- generation ---------- */
  const runAgent = useCallback(
    (pid: string, text: string, opts: RunOpts = {}) => {
      const { projects: ps, locks: lk, params: pr, mode: md } = ctx.current;
      const proj = ps.find((p) => p.id === pid);
      if (!proj) return;

      const versions = proj.msgs.flatMap((m) => (m.version ? [m.version] : []));
      const base = opts.base === undefined ? versions.find((v) => v.id === proj.activeVersion) ?? versions[versions.length - 1] ?? null : opts.base;
      const rule = RULES.find((r) => r.test.test(text)) ?? FALLBACK_RULE;
      const colorLocked = rule.kind === "color" && lk.includes("色彩");
      const lightLocked = rule.kind === "light" && lk.includes("光影");
      const ruleBlocked = !!base && (colorLocked || lightLocked);
      const canonOn = !!proj.canon && proj.canonOn;
      const sim = Math.round(70 + pr.consistency * 0.28 - pr.variation * 0.1);

      const steps: string[] = [
        base ? `解析意图 · 修改对象「${rule.label}」` : "解析意图 · 识别主体与场景",
        canonOn ? `读取设定集《${proj.canon!.name}》· 载入 ${proj.canon!.entries.length} 条记忆` : "未沿用设定集 · 使用通用风格先验",
      ];
      if (opts.refs?.length) steps.push(`解析参考图 · ${opts.refs.length} 张`);
      steps.push(lk.length && base ? `锁定图层 · ${lk.join("、")}` : "未锁定图层 · 允许整体重绘");
      steps.push(`规划${rule.kind === "light" ? "光层" : "色彩"} · 变化强度 ${pr.variation}%`);
      steps.push("渲染候选 · 3 路并行采样");
      if (md === "auto") steps.push("自我评审 · 自动挑选最佳候选");
      if (base) steps.push(`一致性校验 · 与上一版相似度 ${sim}%`);
      if (md === "auto") steps.push("写入长期记忆 · 更新设定集");

      const agentId = uid();
      const versionId = uid();
      const userMsg: Msg = { id: uid(), role: "user", text, refs: opts.refs };
      const agentMsg: Msg = { id: agentId, role: "agent", text: "", status: "running", steps, stepIdx: 0 };

      patchProject(pid, (p) => ({
        ...p,
        title: p.msgs.length === 0 && p.title === "新对话" ? text.replace(/[,。,.!!?? ]/g, "").slice(0, 8) || "新对话" : p.title,
        msgs: [...p.msgs, userMsg, agentMsg],
        updated: "刚刚",
      }));

      steps.forEach((_, i) => {
        window.setTimeout(() => {
          patchProject(pid, (p) => ({ ...p, msgs: p.msgs.map((m) => (m.id === agentId ? { ...m, stepIdx: i + 1 } : m)) }));
        }, STEP_MS * (i + 1));
      });

      window.setTimeout(() => {
        // pick source image
        let src = opts.forceSrc;
        if (!src) {
          if (base) {
            src = base.src;
            if (rule.kind === "light" && !ruleBlocked && base.src === img("city-v1.jpg")) src = img("city-v2.jpg");
          } else {
            src = SOURCES.find((s) => s.test.test(text))?.src ?? img("city-v2.jpg");
          }
        }
        // compose filter
        const lightAdj = Math.abs(pr.light - 50) > 3 ? ` brightness(${(0.8 + pr.light / 250).toFixed(2)})` : "";
        let filter: string | undefined;
        if (base && ruleBlocked) filter = base.filter;
        else if (base && rule.kind === "light") filter = [base.filter, rule.filter].filter(Boolean).join(" ");
        else filter = rule.filter;
        if (lightAdj) filter = `${filter ?? ""}${lightAdj}`.trim();
        if (!base && opts.forceSrc) filter = undefined;

        const reply = !base
          ? `已按你的描述生成首版画面${canonOn ? `,并沿用《${proj.canon!.name}》` : ""}。`
          : ruleBlocked
            ? "这部分已被锁定,所以我保留了原有设定,只做了一次细腻的微调。"
            : lk.length
              ? `我保留了${lk.join("和")},只${rule.desc}。`
              : `这一次没有锁定任何图层,我${rule.desc}。`;

        const elapsed = `${(steps.length * 0.45 + 0.4).toFixed(1)}s`;

        patchProject(pid, (p) => {
          const no = p.msgs.filter((m) => m.version).length + 1;
          const v: Version = {
            id: versionId,
            no,
            title: !base ? text.replace(/[,。,.!!?? ]/g, "").slice(0, 6) || "首版" : rule === FALLBACK_RULE ? "细节微调" : rule.label,
            note: !base ? "首版画面" : ruleBlocked ? "锁定生效 · 仅微调" : lk.length ? `${lk.join("与")}沿用上一版` : "整体重绘",
            src: src!,
            filter,
            saved: false,
            params: { ...pr, consistency: base ? Math.min(99, sim) : pr.consistency },
            locks: base ? lk : [],
            ts: "刚刚",
          };
          const canon =
            p.canon ?? {
              name: `${p.title}设定集`,
              entries: [
                { kind: "主题", name: v.title },
                { kind: "指令", name: text.slice(0, 14) },
              ],
            };
          return {
            ...p,
            canon: md === "auto" && p.canon ? { ...p.canon, entries: [...p.canon.entries, { kind: "新增", name: text.slice(0, 14) }].slice(-6) } : canon,
            canonOn: p.canon ? p.canonOn : true,
            cover: v.src,
            coverFilter: v.filter,
            activeVersion: v.id,
            msgs: p.msgs.map((m) => (m.id === agentId ? { ...m, status: "done", text: reply, version: v, elapsed } : m)),
          };
        });
      }, STEP_MS * steps.length + 500);
    },
    [patchProject],
  );

  /* ---------- actions ---------- */
  const newProject = useCallback(() => {
    const id = uid();
    setProjects((ps) => [{ id, title: "新对话", canon: null, canonOn: false, cover: img("ink-peaks.jpg"), msgs: [], updated: "刚刚" }, ...ps]);
    setCurrentId(id);
    setView("chat");
    setDrawer(false);
  }, []);

  const openProject = useCallback((id: string, vid?: string) => {
    setCurrentId(id);
    setView("chat");
    setDrawer(false);
    if (vid) setProjects((ps) => ps.map((p) => (p.id === id ? { ...p, activeVersion: vid } : p)));
  }, []);

  const toggleSave = useCallback(
    (pid: string, vid: string) => {
      patchProject(pid, (p) => ({
        ...p,
        msgs: p.msgs.map((m) => (m.version?.id === vid ? { ...m, version: { ...m.version, saved: !m.version.saved } } : m)),
      }));
      const cur = ctx.current.projects.find((p) => p.id === pid)?.msgs.find((m) => m.version?.id === vid)?.version;
      notify(cur?.saved ? "已取消保留" : "已保留此版,可在「作品」中查看");
    },
    [patchProject, notify],
  );

  const pickInspiration = useCallback(
    (i: Inspiration) => {
      const id = uid();
      setProjects((ps) => [{ id, title: "新对话", canon: null, canonOn: false, cover: i.src, msgs: [], updated: "刚刚" }, ...ps]);
      ctx.current = { ...ctx.current, projects: [{ id, title: "新对话", canon: null, canonOn: false, cover: i.src, msgs: [], updated: "刚刚" }, ...ctx.current.projects] };
      setCurrentId(id);
      setView("chat");
      setDrawer(false);
      runAgent(id, i.prompt, { base: null, forceSrc: i.src });
    },
    [runAgent],
  );

  const works = useMemo(
    () =>
      projects
        .flatMap((p) => p.msgs.flatMap((m) => (m.version ? [{ v: m.version, project: p }] : [])))
        .reverse(),
    [projects],
  );

  /* ---------- keyboard ---------- */
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const activeVersion = project.msgs.flatMap((m) => (m.version ? [m.version] : [])).find((v) => v.id === project.activeVersion);

  const commands: Command[] = [
    { id: "new", label: "新建对话", hint: "创作", icon: "plus", run: newProject },
    { id: "chat", label: "前往 · 对话", hint: "导航", icon: "chat", run: () => setView("chat") },
    { id: "works", label: "前往 · 作品", hint: "导航", icon: "image", run: () => setView("works") },
    { id: "inspire", label: "前往 · 灵感", hint: "导航", icon: "leaf", run: () => setView("inspire") },
    { id: "insp", label: inspectorOpen ? "收起创作控制台" : "展开创作控制台", hint: "界面", icon: "panel", run: () => setInspectorOpen((o) => !o) },
    { id: "mode", label: mode === "collab" ? "切换为 · 自主深度推进" : "切换为 · 协作逐步确认", hint: "Agent", icon: "cpu", run: () => setMode((m) => (m === "collab" ? "auto" : "collab")) },
    ...(activeVersion ? [{ id: "save", label: `${activeVersion.saved ? "取消保留" : "保留"}当前版本 V${String(activeVersion.no).padStart(2, "0")}`, hint: "版本", icon: "check", run: () => toggleSave(project.id, activeVersion.id) }] : []),
    ...projects.map((p) => ({ id: `open-${p.id}`, label: `打开 · ${p.title}`, hint: "最近", icon: "image", run: () => openProject(p.id) })),
  ];

  return (
    <div className="paper-bg flex h-screen w-full overflow-hidden text-ink">
      <div className="hidden md:block">
        <Sidebar view={view} setView={setView} projects={projects} currentId={project.id} onOpen={openProject} onNew={newProject} busy={anyBusy} worksCount={works.length} />
      </div>

      {drawer && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-ink/30 backdrop-blur-sm" onClick={() => setDrawer(false)} />
          <div className="rise relative h-full w-[272px]">
            <Sidebar
              view={view}
              setView={(v) => {
                setView(v);
                setDrawer(false);
              }}
              projects={projects}
              currentId={project.id}
              onOpen={openProject}
              onNew={newProject}
              busy={anyBusy}
              worksCount={works.length}
            />
          </div>
        </div>
      )}

      <main className="flex min-w-0 flex-1">
        {view === "chat" && (
          <>
            <ChatView
              key={project.id}
              project={project}
              locks={locks}
              params={params}
              busy={busy}
              inspectorOpen={inspectorOpen}
              onToggleInspector={() => setInspectorOpen((o) => !o)}
              onOpenPalette={() => setPalette(true)}
              onOpenDrawer={() => setDrawer(true)}
              onSend={(text, refs) => runAgent(project.id, text, { refs: refs.map((ref) => ref.name) })}
              onToggleSave={(vid) => toggleSave(project.id, vid)}
              onToggleCanon={() => patchProject(project.id, (p) => ({ ...p, canonOn: !p.canonOn }))}
              onSetActive={(vid) => patchProject(project.id, (p) => ({ ...p, activeVersion: vid }))}
            />
            {inspectorOpen && (
              <div className="rise fixed inset-y-0 right-0 z-30 max-w-[90vw] shadow-2xl xl:static xl:z-auto xl:shadow-none">
                <Inspector
                  project={project}
                  locks={locks}
                  setLocks={setLocks}
                  params={params}
                  setParams={setParams}
                  mode={mode}
                  setMode={setMode}
                  onToggleCanon={() => patchProject(project.id, (p) => ({ ...p, canonOn: !p.canonOn }))}
                  onSetActive={(vid) => patchProject(project.id, (p) => ({ ...p, activeVersion: vid }))}
                  onToggleSave={(vid) => toggleSave(project.id, vid)}
                  onClose={() => setInspectorOpen(false)}
                />
              </div>
            )}
          </>
        )}
        {view === "works" && <Works items={works} onOpen={(pid, vid) => openProject(pid, vid)} onToggleSave={toggleSave} onOpenDrawer={() => setDrawer(true)} />}
        {view === "inspire" && <Inspire onUse={pickInspiration} onOpenDrawer={() => setDrawer(true)} />}
      </main>

      <CommandPalette open={palette} onClose={() => setPalette(false)} commands={commands} />

      {toast && (
        <div className="rise mono glass fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full border border-line px-5 py-2.5 text-[12px] text-ink shadow-xl">{toast}</div>
      )}
    </div>
  );
}
