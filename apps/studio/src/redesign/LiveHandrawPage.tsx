import { useCallback, useEffect, useState } from "react";
import {
  BookOpen,
  ExternalLink,
  FileText,
  Layers,
  Palette,
  PenTool,
  Search,
  Wand2,
  Zap,
} from "lucide-react";
import {
  HANDRAW_AUTHOR_NAME,
  HANDRAW_COLORS,
  HANDRAW_LAYOUTS,
  HANDRAW_PROJECT_NAME,
  HANDRAW_RESOURCE_VERSION,
  HANDRAW_SOURCE_URL,
  HANDRAW_STYLES,
  HANDRAW_TONES,
  readHandrawFavorites,
  toggleHandrawFavorite,
  type HandrawFavorites,
  type HandrawKind,
} from "../saios/pages/toolkit/handraw/handraw-resources";
import { HandrawAnnotateTab } from "./handraw/HandrawAnnotateTab";
import { HandrawArticleTab } from "./handraw/HandrawArticleTab";
import { HandrawAtlasTab } from "./handraw/HandrawAtlasTab";
import { HandrawSeriesTab } from "./handraw/HandrawSeriesTab";
import { HandrawStudioTab } from "./handraw/HandrawStudioTab";
import {
  appendHandrawWorkVersion,
  createHandrawWork,
  deleteCustomLayout,
  deleteCustomStyle,
  deleteHandrawWork,
  deleteUserRecipe,
  importRecipesJson,
  listAllRecipes,
  readActiveHandrawDraft,
  readCustomResources,
  readHandrawWorks,
  saveActiveHandrawDraft,
  saveUserRecipe,
  toggleHandrawWorkStar,
  upsertCustomLayout,
  upsertCustomStyle,
} from "./handraw/handraw-store";
import type {
  HandrawAnnotationPin,
  HandrawCustomResources,
  HandrawRecipe,
  HandrawRecipeConfig,
  HandrawWork,
} from "./handraw/handraw-types";

export type HandrawSubTab = "atlas" | "studio" | "series" | "article" | "annotate";

export interface HandrawIncomingFocus {
  tab?: HandrawSubTab;
  styleId?: string;
  layoutId?: string;
  colorId?: string;
  toneId?: string;
  recipeId?: string;
  workId?: string;
  nonce: string;
}

interface Props {
  incomingFocus?: HandrawIncomingFocus | null;
  worksSyncNonce?: number;
  onOpenQuickShot: () => void;
  onOpenPalette: () => void;
  onUsePromptInChat?: (prompt: string) => void;
  onApplyStoryStyle?: (styleText: string, label: string) => void;
  onSendToBrowser?: (payload: {
    title?: string;
    body?: string;
    files?: string[];
    targetUrl?: string;
    goal?: string;
    sourceLabel?: string;
    openTab?: "agent" | "queue" | "elements";
  }) => void;
  onQueueUpdated?: (openBrowserQueue?: boolean) => void;
}

const SUB_TABS: { key: HandrawSubTab; label: string; icon: typeof Palette }[] = [
  { key: "atlas", label: "风格画册", icon: BookOpen },
  { key: "studio", label: "配方创作", icon: Wand2 },
  { key: "series", label: "系列图批量", icon: Layers },
  { key: "article", label: "文章配图", icon: FileText },
  { key: "annotate", label: "批注改图", icon: PenTool },
];

export function LiveHandrawPage({
  incomingFocus,
  worksSyncNonce = 0,
  onOpenQuickShot,
  onOpenPalette,
  onUsePromptInChat,
  onApplyStoryStyle,
  onSendToBrowser,
  onQueueUpdated,
}: Props) {
  const [subTab, setSubTab] = useState<HandrawSubTab>("atlas");
  const [draft, setDraft] = useState(() => readActiveHandrawDraft());
  const [favorites, setFavorites] = useState<HandrawFavorites>(() => readHandrawFavorites());
  const [recipes, setRecipes] = useState<HandrawRecipe[]>(() => listAllRecipes());
  const [customResources, setCustomResources] = useState<HandrawCustomResources>(() =>
    readCustomResources(),
  );
  const [works, setWorks] = useState<HandrawWork[]>(() => readHandrawWorks());
  const [selectedWorkId, setSelectedWorkId] = useState<string | null>(null);

  useEffect(() => {
    saveActiveHandrawDraft(draft);
  }, [draft]);

  useEffect(() => {
    if (worksSyncNonce > 0) {
      setWorks(readHandrawWorks());
    }
  }, [worksSyncNonce]);

  useEffect(() => {
    if (!incomingFocus) return;
    if (incomingFocus.tab) setSubTab(incomingFocus.tab);
    if (incomingFocus.workId) {
      setSelectedWorkId(incomingFocus.workId);
      setWorks(readHandrawWorks());
    }
    if (incomingFocus.recipeId) {
      const hit = listAllRecipes().find((r) => r.id === incomingFocus.recipeId);
      if (hit) {
        setDraft((prev) => ({ ...prev, config: { ...hit.config } }));
      }
    }
    const patch: Partial<HandrawRecipeConfig> = {};
    if (incomingFocus.styleId) patch.styleId = incomingFocus.styleId;
    if (incomingFocus.layoutId) patch.layoutId = incomingFocus.layoutId;
    if (incomingFocus.colorId) patch.colorIds = [incomingFocus.colorId];
    if (incomingFocus.toneId) patch.toneId = incomingFocus.toneId;
    if (Object.keys(patch).length > 0) {
      setDraft((prev) => ({ ...prev, config: { ...prev.config, ...patch } }));
    }
  }, [incomingFocus]);

  const handlePatchConfig = useCallback((patch: Partial<HandrawRecipeConfig>) => {
    setDraft((prev) => ({ ...prev, config: { ...prev.config, ...patch } }));
  }, []);

  const handleGoStudio = useCallback((patch?: Partial<HandrawRecipeConfig>) => {
    if (patch) {
      setDraft((prev) => ({ ...prev, config: { ...prev.config, ...patch } }));
    }
    setSubTab("studio");
  }, []);

  const handleToggleFav = useCallback((kind: HandrawKind, id: string) => {
    setFavorites(toggleHandrawFavorite(kind, id));
  }, []);

  const handleRecordWork = useCallback(
    (input: {
      title: string;
      theme: string;
      sourceTab: HandrawWork["sourceTab"];
      recipe: HandrawRecipeConfig;
      tags: string;
      jobId: string;
      imagePath: string;
      prompt: string;
    }) => {
      const res = createHandrawWork(input);
      setWorks(res.works);
      return res.work;
    },
    [],
  );

  const handleAppendVersion = useCallback(
    (
      workId: string,
      versionInput: {
        jobId: string;
        imagePath: string;
        prompt: string;
        note: string;
        annotations?: HandrawAnnotationPin[];
      },
    ) => {
      const res = appendHandrawWorkVersion(workId, versionInput);
      setWorks(res.works);
    },
    [],
  );

  const handleOpenAnnotate = useCallback((workId: string) => {
    setSelectedWorkId(workId);
    setWorks(readHandrawWorks());
    setSubTab("annotate");
  }, []);

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-paper">
      {/* 顶栏 */}
      <header className="shrink-0 border-b border-line bg-paper-2/75 px-6 py-4 backdrop-blur-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-cinnabar/12 text-cinnabar">
              <Palette className="h-5 w-5" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-display text-[20px] font-semibold tracking-tight text-ink">
                  手绘画册工作台
                </h1>
                <span className="mono rounded-full border border-line bg-paper px-2.5 py-0.5 text-[10.5px] text-ink-3">
                  {HANDRAW_STYLES.length} 画风 · {HANDRAW_LAYOUTS.length} 图型 · {HANDRAW_COLORS.length} 配色 · {HANDRAW_TONES.length} 影调
                </span>
              </div>
              <p className="text-[12px] text-ink-3">
                直连云章本地模型出图：画风检索、双风融合、系列图、文章配图与点击批注局部改图
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenPalette}
              className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-paper px-3 py-1.5 text-[12px] text-ink-2 transition hover:bg-paper-3"
              title="全局检索画风、图型、配色与配方 (Ctrl+K)"
            >
              <Search className="h-3.5 w-3.5" />
              <span>全局检索</span>
              <kbd className="mono rounded border border-line bg-paper-2 px-1 text-[10px] text-ink-3">
                Ctrl+K
              </kbd>
            </button>
            <button
              type="button"
              onClick={onOpenQuickShot}
              className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-3.5 py-1.5 text-[12.5px] font-medium text-paper transition hover:bg-ink/90"
              title="随时唤起快门一键出图 (Alt+Space)"
            >
              <Zap className="h-3.5 w-3.5 text-amber-300" />
              <span>快门</span>
              <kbd className="mono rounded bg-paper/15 px-1 text-[10px] text-paper/85">Alt+Space</kbd>
            </button>
          </div>
        </div>

        {/* 五大模块子导航 */}
        <nav className="mt-3.5 flex flex-wrap items-center gap-1.5" aria-label="画册模块">
          {SUB_TABS.map((tab) => {
            const IconComp = tab.icon;
            const active = subTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setSubTab(tab.key)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-medium transition ${
                  active
                    ? "bg-cinnabar text-paper shadow-xs"
                    : "border border-line bg-paper text-ink-2 hover:bg-paper-3 hover:text-ink"
                }`}
              >
                <IconComp className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
                {tab.key === "annotate" && works.length > 0 && (
                  <span
                    className={`mono rounded-full px-1.5 py-0.2 text-[10px] ${
                      active ? "bg-paper/20 text-paper" : "bg-paper-3 text-ink-3"
                    }`}
                  >
                    {works.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      {/* 内容滚动区 */}
      <main className="flex-1 overflow-y-auto px-6 py-5">
        {subTab === "atlas" && (
          <HandrawAtlasTab
            config={draft.config}
            theme={draft.theme}
            favorites={favorites}
            customResources={customResources}
            onToggleFavorite={handleToggleFav}
            onPatchConfig={handlePatchConfig}
            onGoStudio={handleGoStudio}
            onUpsertCustomStyle={(input) => setCustomResources(upsertCustomStyle(input).all)}
            onDeleteCustomStyle={(id) => setCustomResources(deleteCustomStyle(id))}
            onUpsertCustomLayout={(input) => setCustomResources(upsertCustomLayout(input).all)}
            onDeleteCustomLayout={(id) => setCustomResources(deleteCustomLayout(id))}
            onRecordWork={handleRecordWork}
            onOpenAnnotate={handleOpenAnnotate}
          />
        )}

        {subTab === "studio" && (
          <HandrawStudioTab
            theme={draft.theme}
            onChangeTheme={(theme) => setDraft((prev) => ({ ...prev, theme }))}
            config={draft.config}
            onPatchConfig={handlePatchConfig}
            onApplyRecipe={(recipe) =>
              setDraft((prev) => ({ ...prev, config: { ...recipe.config } }))
            }
            recipes={recipes}
            onSaveRecipe={(name, description) => {
              saveUserRecipe({ name, description, config: draft.config });
              setRecipes(listAllRecipes());
            }}
            onDeleteRecipe={(id) => {
              deleteUserRecipe(id);
              setRecipes(listAllRecipes());
            }}
            onImportRecipes={(raw) => {
              const res = importRecipesJson(raw);
              setRecipes(listAllRecipes());
              return { added: res.added };
            }}
            customResources={customResources}
            works={works}
            onRecordWork={handleRecordWork}
            onOpenAtlas={() => setSubTab("atlas")}
            onOpenAnnotate={handleOpenAnnotate}
            onUsePromptInChat={onUsePromptInChat}
            onApplyStoryStyle={onApplyStoryStyle}
            onSendToBrowser={onSendToBrowser}
            onQueueUpdated={onQueueUpdated}
          />
        )}

        {subTab === "series" && (
          <HandrawSeriesTab
            config={draft.config}
            recipes={recipes}
            customResources={customResources}
            onApplyRecipe={(recipe) =>
              setDraft((prev) => ({ ...prev, config: { ...recipe.config } }))
            }
            onRecordWork={handleRecordWork}
            onOpenAnnotate={handleOpenAnnotate}
            onQueueUpdated={onQueueUpdated}
          />
        )}

        {subTab === "article" && (
          <HandrawArticleTab
            handoffNonce={incomingFocus?.nonce}
            config={draft.config}
            customResources={customResources}
            onPatchConfig={handlePatchConfig}
            onRecordWork={handleRecordWork}
            onOpenAnnotate={handleOpenAnnotate}
          />
        )}

        {subTab === "annotate" && (
          <HandrawAnnotateTab
            works={works}
            selectedWorkId={selectedWorkId}
            onSelectWork={setSelectedWorkId}
            onCreateWork={handleRecordWork}
            onAppendVersion={handleAppendVersion}
            onToggleStar={(id) => setWorks(toggleHandrawWorkStar(id))}
            onDeleteWork={(id) => {
              const remaining = deleteHandrawWork(id);
              setWorks(remaining);
              if (selectedWorkId === id) setSelectedWorkId(remaining[0]?.id ?? null);
            }}
          />
        )}
      </main>

      {/* MIT + 署名合规页脚（遵循 explame/handraw-client/LICENSE 要求） */}
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line bg-paper-2/60 px-6 py-2 text-[11px] text-ink-3">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            画风/图型/配色/影调与提示词规范源自{" "}
            <strong className="font-medium text-ink-2">{HANDRAW_PROJECT_NAME}</strong>（原作者{" "}
            <strong className="font-medium text-ink-2">{HANDRAW_AUTHOR_NAME}</strong> · MIT + 署名许可）
          </span>
          <span className="mono opacity-75">{HANDRAW_RESOURCE_VERSION}</span>
        </div>
        <a
          href={HANDRAW_SOURCE_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-ink-2 hover:text-cinnabar hover:underline"
        >
          <span>{HANDRAW_SOURCE_URL}</span>
          <ExternalLink className="h-3 w-3" />
        </a>
      </footer>
    </div>
  );
}
