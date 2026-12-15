/** Independent interaction preview. No project store, generation API or file writes. */
import { StrictMode, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowUpRight, Lightbulb, Monitor, X } from "lucide-react";
import { AppearanceProvider } from "./components/appearance/appearance-provider";
import { Sidebar } from "./components/Sidebar";
import { WorkspaceComposer } from "./components/workspace/workspace-composer.component";
import { WorkspaceResultsStage, type WorkspaceResult, type WorkspaceView } from "./components/workspace/workspace-results-stage.component";
import { buildIntent, type GenParams } from "./lib/workspace/intent.model";
import type { ImageRef } from "./lib/studioTurns";
import "./index.css";
import "./components/workspace/creative-workspace.css";

const SAMPLE_FILES = ["preview-main.png", "recent-01.png", "recent-02.png", "recent-03.png"];
const SAMPLE_PROMPTS = [
  "现代东方庭院，深色木格栅与通透玻璃，秋日枫树映在雨后石板上，温暖的夕阳穿过枝叶。",
  "保留庭院的构图与建筑比例，让秋日傍晚的阳光更柔和，突出木材质感与安静的水面倒影。",
  "临水的现代庭院，浅色石材与木质屋檐，远处山景，柔和的阴天光线，干净克制的建筑摄影。",
  "从木格栅长廊望向庭院，暖色夕阳与深色阴影相映，保留材质细节和安静的空间氛围。",
];
const EXAMPLES: WorkspaceResult[] = SAMPLE_FILES.map((file, index) => ({
  key: `preview-example-${index}`, revisionId: "interaction-example", jobId: `example-${index}`,
  path: new URL(`/mock/${file}`, window.location.href).href,
  prompt: SAMPLE_PROMPTS[index], ts: 0, ratio: "3:2",
}));

function DesignPreview() {
  const [prompt, setPrompt] = useState(SAMPLE_PROMPTS[0]);
  const [params, setParams] = useState<GenParams>({ ratio: "3:2", longEdge: 1536, count: 1 });
  const [refs, setRefs] = useState<ImageRef[]>([]);
  const [view, setView] = useState<WorkspaceView>("gallery");
  const [selected, setSelected] = useState<string | null>(EXAMPLES[0].key);
  const [compareKeys, setCompareKeys] = useState<string[]>([EXAMPLES[0].key, EXAMPLES[2].key]);
  const [notice, setNotice] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const intent = useMemo(() => buildIntent({ projectId: "design-preview-only", prompt, refs, params,
    provider: { provider: "mock", connected: false } }), [prompt, refs, params]);
  const focusInput = () => inputRef.current?.focus();
  const continueEdit = (item: WorkspaceResult) => {
    setSelected(item.key);
    setRefs([{ path: item.path, name: `示例参考 ${EXAMPLES.indexOf(item) + 1}` }]);
    setPrompt("保留建筑的构图和材质，把光线改成日落后的蓝调时刻。");
    setNotice("这张示例图已设为参考。可以编辑修改要求；此预览不会请求模型或保存版本。");
    focusInput();
  };
  const addSampleReference = () => {
    const next = EXAMPLES.find((item) => !refs.some((ref) => ref.path === item.path));
    if (!next) { setNotice("4 张示例参考图已全部加入，可以移除其中一张再选择。"); return; }
    setRefs((previous) => [...previous, { path: next.path, name: `示例参考 ${EXAMPLES.indexOf(next) + 1}` }]);
    setNotice("已添加一张项目自带的示例参考图。当前预览不读取本地文件。");
    focusInput();
  };
  const toggleCompare = (key: string) => setCompareKeys((previous) => previous.includes(key)
    ? previous.filter((item) => item !== key) : previous.length < 4 ? [...previous, key] : previous);
  const reuse = (item: WorkspaceResult) => {
    setPrompt(item.prompt); setNotice("示例描述已填入输入框。参考图继续保留，可自由调整。"); focusInput();
  };
  const showExportNote = () => setNotice("这是导出操作的交互示例，没有创建或下载文件。桌面版会让你选择保存位置。");

  return (
    <div className="flex h-full min-h-0">
      <div className="hidden lg:flex">
        <Sidebar active="workspace" onSelect={(module) => {
          if (module === "workspace") { setView("gallery"); setNotice("已回到交互示例中的创作空间，输入内容仍保留。"); }
          else setNotice("此页面只预览创作空间。其它导航入口在正式应用中使用，本页不会连接服务或更改项目。");
        }} />
      </div>
      <div className="creative-workspace" data-design-preview="true">
        <header className="creative-topbar">
          <div className="creative-project-name"><span className="creative-breadcrumb">创作空间<span>/</span></span><strong className="creative-project-picker">庭院光影 · 交互示例</strong></div>
          <div className="creative-topbar-actions"><button type="button" className="creative-export-button" onClick={showExportNote}>体验导出<ArrowUpRight size={15} /></button></div>
        </header>
        <div className="creative-project-strip">
          <div className="creative-project-heading"><span className="creative-eyebrow">DESIGN INTERACTION PREVIEW</span><h1>每一个想法，都值得继续。</h1></div>
          <div className="creative-quick-actions"><button type="button" onClick={() => { setPrompt(SAMPLE_PROMPTS[2]); setNotice("已填入另一段示例灵感，未访问远程提示词库。"); focusInput(); }}><Lightbulb size={16} />换个灵感</button></div>
        </div>
        <div className="creative-preview-note" role="note"><Monitor size={15} /><span>交互示例，不连接模型、不写项目记录。以下是应用自带的示例图片，并非本次生成结果。</span></div>
        {notice && <div className="creative-notice" role="status"><span>{notice}</span><button type="button" onClick={() => setNotice(null)} aria-label="关闭提示"><X size={16} /></button></div>}
        <main className="creative-main" aria-label="示例图片与结果操作">
          <WorkspaceResultsStage items={EXAMPLES} selectedKey={selected} compareKeys={compareKeys} view={view}
            onSelect={setSelected} onToggleCompare={toggleCompare} onContinueEdit={continueEdit}
            onExport={showExportNote} onReusePrompt={reuse} onViewChange={setView} />
        </main>
        <div className="creative-composer-dock">
          <WorkspaceComposer prompt={prompt} onPrompt={setPrompt} params={params} onParams={setParams}
            refs={refs} maxRefs={4} onRemoveRef={(path) => setRefs((previous) => previous.filter((ref) => ref.path !== path))}
            onPickImage={addSampleReference} onOpenPrompts={() => { setPrompt(SAMPLE_PROMPTS[3]); setNotice("已填入示例灵感，仅更新本页输入框。"); focusInput(); }}
            busy={false} providerLabel="交互预览 · 不连接模型" intent={intent} maxCount={4} inputRef={inputRef}
            onSend={() => setNotice(`已演示${refs.length ? "修改" : "生成"}操作反馈：${params.ratio}、${params.count} 张。没有发起任务、产生费用或新增图片。`)} />
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><AppearanceProvider><DesignPreview /></AppearanceProvider></StrictMode>);
