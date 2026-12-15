import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  History,
  ImagePlus,
  LoaderCircle,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import {
  baoyuWechatStatus,
  exportWechatMarkdown,
  gaorenDeaiClean,
  pushWechatDraft,
  saveBaoyuWechatCredentials,
  wechatArticleDelete,
  wechatArticleList,
  wechatArticleSave,
  type BaoyuWechatStatus,
  type GaorenDeaiResult,
  type WechatArticleRecord,
  type WechatCoCreateSeed,
  type WechatOutlineNode,
  type WebSearchItem,
} from "../../../lib/api-creator";
import { makeWorkKey, saveWorkProjectLink } from "../../../core/works/project-work.model";
import { inTauri, openDialog } from "../../../lib/api-base";
import { listProjects, type ProjectManifest } from "../../../lib/workspace/project.model";
import { fetchVerifiedImageHistory, navigateWithContext, saiosAssetUrl, type HistoryRecord } from "../../saios-api";
import {
  buildXiaohongshuHandoffPayload,
  fetchGroundedWebFacts,
  formatGroundedFactsText,
  generateWechatArticleBody,
  generateWechatHanddrawnIllustrations,
  generateWechatOutline,
  generateWechatTitleCandidates,
  handoffArticleToHandraw,
  insertIllustrationsIntoMarkdown,
} from "./wechat-co-create";
import {
  extractMarkdownImagePaths,
  generateAndUploadNewspicCards,
  NEWSPIC_RATIOS,
  NEWSPIC_TEMPLATES,
  type NewspicRatioId,
  type NewspicTemplateId,
} from "./wechat-newspic-cards";
import { resolveRecipeDraft, updateRecipeDraft } from "./workshop/workshop-drafts";

function createEmptyRecord(seed?: WechatCoCreateSeed, initialBrief?: string): WechatArticleRecord {
  const now = Math.floor(Date.now() / 1000);
  const title = seed?.title || initialBrief || "";
  return {
    id: "",
    title,
    subtitle: "",
    category: seed?.category || "公众号长文",
    track: seed?.track || "",
    sourceKind: seed?.sourceKind || "manual",
    sourceRef: seed?.sourceRef || "",
    sourceTitle: seed?.sourceTitle || title,
    step: 1,
    candidateTitles: title ? [title] : [],
    outline: [
      { id: "sec-1", title: "一、真实场景与痛点破局", points: ["用具体人物、时间或反差事件开场"] },
      { id: "sec-2", title: "二、反常识拆解与真实代价", points: ["写清大多数人做偏的原因与关键细节"] },
      { id: "sec-3", title: "三、可直接照做的落地步骤", points: ["给出 2-3 个可验证动作，收束余韵"] },
    ],
    draft: "",
    wordCount: 0,
    deaiApplied: false,
    deaiSummary: "",
    projectId: null,
    revisions: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function ToolkitWechatTool({
  initialBrief,
  recipeDraftId,
  wechatArticleId,
  wechatSeed,
  onOpenHandrawArticle,
}: {
  initialBrief?: string;
  recipeDraftId?: string;
  wechatArticleId?: string;
  wechatSeed?: WechatCoCreateSeed;
  onOpenHandrawArticle?: (payload: { title: string; article: string }) => void;
}) {
  const recipeDraft = useMemo(
    () => (recipeDraftId ? resolveRecipeDraft(recipeDraftId) : undefined),
    [recipeDraftId],
  );
  const [articles, setArticles] = useState<WechatArticleRecord[]>([]);
  const [projects, setProjects] = useState<ProjectManifest[]>([]);
  const [record, setRecord] = useState<WechatArticleRecord>(() =>
    createEmptyRecord(wechatSeed, initialBrief ?? recipeDraft?.prefill.brief),
  );
  const [topicInput, setTopicInput] = useState(
    wechatSeed?.title || initialBrief || recipeDraft?.prefill.brief || "",
  );
  const [notesInput, setNotesInput] = useState(wechatSeed?.notes || "");
  const [targetWords, setTargetWords] = useState(2000);
  const [angleHint, setAngleHint] = useState("");
  const [enableWebGrounding, setEnableWebGrounding] = useState(true);
  const [groundedQuery, setGroundedQuery] = useState("");
  const [groundedSources, setGroundedSources] = useState<WebSearchItem[]>([]);
  const [groundedFetchedAt, setGroundedFetchedAt] = useState("");
  const [groundedNote, setGroundedNote] = useState("");
  const [deaiReport, setDeaiReport] = useState<GaorenDeaiResult | null>(null);
  const [baoyuStatus, setBaoyuStatus] = useState<BaoyuWechatStatus | null>(null);
  const [baoyuTheme, setBaoyuTheme] = useState<"grace" | "default" | "simple" | "modern">("grace");
  const [articleType, setArticleType] = useState<"news" | "newspic">("news");
  const [newspicImages, setNewspicImages] = useState<string[]>([]);
  const [newspicTemplate, setNewspicTemplate] = useState<"auto" | NewspicTemplateId>("handraw-sketch");
  const [newspicRatio, setNewspicRatio] = useState<NewspicRatioId>("3:4");
  const [newspicCount, setNewspicCount] = useState(4);
  const [newspicMatchNote, setNewspicMatchNote] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyImages, setHistoryImages] = useState<HistoryRecord[]>([]);
  const [exportedPath, setExportedPath] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [showCredForm, setShowCredForm] = useState(false);
  const [wxAppIdInput, setWxAppIdInput] = useState("");
  const [wxAppSecretInput, setWxAppSecretInput] = useState("");
  const [savingCreds, setSavingCreds] = useState(false);

  const [busyAction, setBusyAction] = useState<"" | "titles" | "outline" | "body" | "deai-ai" | "deai-fast" | "save" | "export" | "gen-newspic" | "handraw-illus" | "prune" | "push-browser" | "push-api">("");
  const [errorMsg, setErrorMsg] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  const persistRecord = useCallback(
    async (next: WechatArticleRecord, revisionLabel?: string): Promise<WechatArticleRecord> => {
      const res = await wechatArticleSave(next, revisionLabel);
      setArticles(res.articles);
      setRecord(res.article);
      if (res.article.projectId && res.article.id) {
        saveWorkProjectLink(makeWorkKey("wechat-article", res.article.id), res.article.projectId, "wechat-article");
      }
      if (recipeDraftId && res.article.id) {
        updateRecipeDraft(recipeDraftId, {
          status: res.article.draft.trim() ? "archived" : "submitted",
          refs: { workKey: makeWorkKey("wechat-article", res.article.id) },
        });
      }
      return res.article;
    },
    [recipeDraftId],
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await wechatArticleList();
        if (!active) return;
        setArticles(res.articles);
        const requested = wechatArticleId
          ? res.articles.find((a) => a.id === wechatArticleId)
          : undefined;
        if (requested) {
          setRecord(requested);
          setTopicInput(requested.sourceTitle || requested.title);
          setStatusMsg(`已恢复公众号文稿《${requested.title || "未命名"}》。`);
        } else if (!wechatSeed && !initialBrief && !recipeDraft?.prefill.brief && res.articles[0]) {
          setRecord(res.articles[0]);
          setTopicInput(res.articles[0].sourceTitle || res.articles[0].title);
        }
      } catch (err) {
        if (active) setErrorMsg(err instanceof Error ? err.message : String(err));
      }
      try {
        const pList = await listProjects();
        if (active) setProjects(pList);
      } catch {
        // 项目列表非阻塞
      }
      try {
        const bStatus = await baoyuWechatStatus();
        if (active) setBaoyuStatus(bStatus);
      } catch {
        // 推送状态检查非阻塞
      }
    })();
    return () => {
      active = false;
    };
  }, [initialBrief, recipeDraft?.prefill.brief, wechatArticleId, wechatSeed]);

  const handleGenerateTitles = async () => {
    if (!topicInput.trim() || busyAction) return;
    setBusyAction("titles");
    setErrorMsg("");
    setStatusMsg("");
    try {
      const res = await generateWechatTitleCandidates({
        topic: topicInput.trim(),
        category: record.category,
        track: record.track,
        notes: notesInput.trim(),
      });
      setAngleHint(res.angleSummary);
      const next: WechatArticleRecord = {
        ...record,
        sourceTitle: topicInput.trim(),
        candidateTitles: res.titles,
        title: res.titles[0] || record.title || topicInput.trim(),
        step: Math.max(record.step, 1),
      };
      await persistRecord(next);
      setStatusMsg("已生成 4 个候选标题，点选一个最满意的进入大纲。");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const resolveGroundedFacts = useCallback(
    async (queryText: string): Promise<string> => {
      if (!enableWebGrounding) return "";
      const clean = queryText.trim();
      if (!clean) return "";
      if (groundedSources.length > 0 && groundedQuery === clean) {
        return formatGroundedFactsText(groundedSources, groundedFetchedAt);
      }
      const res = await fetchGroundedWebFacts(clean);
      setGroundedQuery(clean);
      setGroundedSources(res.items);
      setGroundedFetchedAt(res.fetchedAt);
      setGroundedNote(res.message);
      return res.contextText;
    },
    [enableWebGrounding, groundedFetchedAt, groundedQuery, groundedSources],
  );

  const handleGenerateOutline = async () => {
    const activeTitle = record.title.trim() || topicInput.trim();
    if (!activeTitle || busyAction) return;
    setBusyAction("outline");
    setErrorMsg("");
    setStatusMsg(enableWebGrounding ? "正在联网检索实时参考事实并生成大纲…" : "");
    try {
      const searchKey = topicInput.trim() || activeTitle;
      const groundedFacts = await resolveGroundedFacts(searchKey);
      const sections = await generateWechatOutline({
        title: activeTitle,
        topic: searchKey,
        notes: notesInput.trim(),
        groundedFacts,
      });
      const next: WechatArticleRecord = {
        ...record,
        title: activeTitle,
        outline: sections,
        step: 2,
      };
      await persistRecord(next);
      setStatusMsg(
        enableWebGrounding && groundedFacts
          ? "已结合全网实时检索事实生成 3 阶段大纲，支持直接修改小节标题与要点。"
          : "已生成 3 阶段大纲，支持直接修改小节标题与要点。",
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleGenerateBody = async () => {
    const activeTitle = record.title.trim() || topicInput.trim();
    if (!activeTitle || record.outline.length === 0 || busyAction) return;
    setBusyAction("body");
    setErrorMsg("");
    setStatusMsg(enableWebGrounding ? "正在核对联网参考事实并撰写正文…" : "");
    try {
      const searchKey = topicInput.trim() || activeTitle;
      const groundedFacts = await resolveGroundedFacts(searchKey);
      const { body, deai } = await generateWechatArticleBody({
        title: activeTitle,
        subtitle: record.subtitle,
        outline: record.outline,
        notes: notesInput.trim(),
        groundedFacts,
        targetWords,
      });
      setDeaiReport(deai);
      const next: WechatArticleRecord = {
        ...record,
        title: activeTitle,
        draft: body,
        step: 3,
        deaiApplied: true,
        deaiSummary: deai.summary,
      };
      await persistRecord(next, "AI 共创初稿");
      setStatusMsg(
        enableWebGrounding && groundedFacts
          ? "已结合联网参考事实生成正文并完成首轮高仁规则净化，已存为版本快照。"
          : "正文已生成并完成首轮高仁规则净化，已自动存为版本快照。",
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleDeai = async (useModel: boolean) => {
    if (!record.draft.trim() || busyAction) return;
    setBusyAction(useModel ? "deai-ai" : "deai-fast");
    setErrorMsg("");
    setStatusMsg("");
    try {
      const res = await gaorenDeaiClean({ content: record.draft, useModel });
      setDeaiReport(res);
      const next: WechatArticleRecord = {
        ...record,
        draft: res.content,
        deaiApplied: true,
        deaiSummary: res.summary,
        step: 3,
      };
      await persistRecord(next, useModel ? "高仁模型去AI味" : "高仁规则快洗");
      setStatusMsg(res.aiError ? `${res.summary}（提示：${res.aiError}）` : res.summary);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleManualSave = async () => {
    if (busyAction) return;
    setBusyAction("save");
    setErrorMsg("");
    try {
      await persistRecord(record, record.draft.trim() ? "手动保存" : undefined);
      setStatusMsg("已保存到本地公众号共创档案。");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleExportMd = async () => {
    if (!record.title.trim() || !record.draft.trim() || busyAction) return;
    setBusyAction("export");
    setErrorMsg("");
    try {
      const res = await exportWechatMarkdown({
        title: record.title,
        summary: record.subtitle,
        body: record.draft,
      });
      setExportedPath(res.filePath);
      setStatusMsg(`已导出 Markdown 文件，可直接交给 baoyu-post-to-wechat 写入公众号草稿箱。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handlePushDraft = async (mode: "browser" | "api") => {
    if (!record.title.trim() || !record.draft.trim() || busyAction) return;
    setBusyAction(mode === "api" ? "push-api" : "push-browser");
    setErrorMsg("");
    setStatusMsg("");
    try {
      const res = await pushWechatDraft({
        title: record.title,
        summary: record.subtitle,
        body: record.draft,
        mode,
        theme: baoyuTheme,
        articleType,
        imagePaths: articleType === "newspic" ? newspicImages : [],
      });
      setExportedPath(res.filePath);
      setStatusMsg(res.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handlePickLocalImages = async () => {
    if (!inTauri) {
      setErrorMsg("本地多选图片请在云章桌面端使用，或在下方从「画册/历史生图」选择。");
      return;
    }
    try {
      const selected = await openDialog({
        multiple: true,
        title: "选择贴图配图（最多 9 张）",
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }],
      });
      if (!selected) return;
      const list = Array.isArray(selected) ? selected : [selected];
      setNewspicImages((prev) => Array.from(new Set([...prev, ...list])).slice(0, 9));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleHistoryImages = async () => {
    const next = !historyOpen;
    setHistoryOpen(next);
    if (next && historyImages.length === 0) {
      try {
        const list = await fetchVerifiedImageHistory(24);
        setHistoryImages(list.filter((item) => Boolean(item.assetPath)));
      } catch {
        // 非阻塞
      }
    }
  };

  const handleGenerateNewspicCards = async () => {
    if (!record.draft.trim() || busyAction) return;
    setBusyAction("gen-newspic");
    setErrorMsg("");
    setStatusMsg("");
    try {
      const res = await generateAndUploadNewspicCards({
        title: record.title.trim() || topicInput.trim() || "公众号观点卡片",
        summary: record.subtitle,
        body: record.draft,
        preferredTemplate: newspicTemplate,
        ratio: newspicRatio,
        cardCount: newspicCount,
      });
      setNewspicImages(res.imagePaths.slice(0, 9));
      setNewspicMatchNote(`已匹配「${res.templateName}」（${newspicRatio}）：${res.templateReason}`);
      setStatusMsg(`已根据正文自动生成 ${res.imagePaths.length} 张贴图卡片，可直接预览或推送到公众号草稿箱。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleSendToHandraw = () => {
    const title = record.title.trim() || "公众号文章";
    const article = record.draft.trim();
    if (!article) return;
    handoffArticleToHandraw({ title, article });
    if (onOpenHandrawArticle) {
      onOpenHandrawArticle({ title, article });
    } else {
      navigateWithContext("handraw", { tab: "article", title });
    }
  };

  const handleGenerateHanddrawnIllustrations = async () => {
    if (!record.draft.trim() || busyAction) return;
    setBusyAction("handraw-illus");
    setErrorMsg("");
    setStatusMsg("正在用 Handraw 手绘风为文章小节生成 2 张插图…");
    try {
      const title = record.title.trim() || topicInput.trim() || "公众号长文";
      const illus = await generateWechatHanddrawnIllustrations({
        title,
        draft: record.draft,
        maxImages: 2,
      });
      if (illus.length === 0) {
        throw new Error("未能生成手绘插图，请检查图像模型配置后重试。");
      }
      const nextDraft = insertIllustrationsIntoMarkdown(record.draft, illus);
      const next = { ...record, draft: nextDraft };
      await persistRecord(next, `配手绘插图（${illus.length} 张）`);
      setStatusMsg(`已生成 ${illus.length} 张手绘插图并插入正文对应小节，推草稿箱或生成贴图时将自动带上。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const handleSendToXiaohongshu = () => {
    if (!record.draft.trim() && newspicImages.length === 0) return;
    const title = record.title.trim() || topicInput.trim() || "今日观察";
    const payload = buildXiaohongshuHandoffPayload({
      title,
      draft: record.draft,
      topic: topicInput,
    });
    const files = newspicImages.length > 0 ? newspicImages : extractMarkdownImagePaths(record.draft);
    navigateWithContext("browser", {
      title: payload.title,
      body: payload.body,
      files,
      targetUrl: "https://creator.xiaohongshu.com/publish/publish?from=menu&target=image",
      sourceLabel: "公众号共创",
      goal: "若当前在上传视频先点击上传图文，上传已挂载的全部贴图并填入标题与正文，最后点击发布按钮（发布前弹出人工确认卡）",
      openTab: "agent",
    });
  };

  const handlePruneEmptyDrafts = async () => {
    const empties = articles.filter((a) => !a.draft.trim());
    if (empties.length === 0 || busyAction) return;
    setBusyAction("prune");
    setErrorMsg("");
    try {
      for (const item of empties) {
        await wechatArticleDelete(item.id);
      }
      const res = await wechatArticleList();
      const nextList = res.articles ?? [];
      setArticles(nextList);
      if (!record.draft.trim()) {
        const firstNonEmpty = nextList.find((a) => a.draft.trim());
        setRecord(firstNonEmpty ?? createEmptyRecord());
      }
      setStatusMsg(`已清理 ${empties.length} 条 0 字空草稿。`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction("");
    }
  };

  const updateOutlineNode = (idx: number, patch: Partial<WechatOutlineNode>) => {
    setRecord((prev) => ({
      ...prev,
      outline: prev.outline.map((sec, i) => (i === idx ? { ...sec, ...patch } : sec)),
    }));
  };

  const liveWordCount = record.draft.replace(/\s+/g, "").length;
  const baoyuCmd = exportedPath
    ? articleType === "newspic"
      ? `npx -y bun "%USERPROFILE%\\.gemini\\config\\skills\\baoyu-post-to-wechat\\scripts\\wechat-api.ts" "${exportedPath}" --type newspic`
      : `npx -y bun "%USERPROFILE%\\.gemini\\config\\skills\\baoyu-post-to-wechat\\scripts\\wechat-article.ts" --markdown "${exportedPath}" --theme ${baoyuTheme} --submit`
    : "";

  return (
    <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
      {/* 左侧历史档与归属项目 */}
      <aside className="flex flex-col gap-3 rounded-2xl border border-line bg-paper/75 p-3.5">
        <div className="flex items-center justify-between gap-1.5">
          <strong className="text-[13px] text-ink">共创历史（{articles.length}）</strong>
          <div className="flex items-center gap-1.5">
            {articles.some((a) => !a.draft.trim()) && (
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => void handlePruneEmptyDrafts()}
                title="清理所有 0 字空草稿"
                className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-1 text-[11px] text-ink-3 hover:border-cinnabar/50 hover:text-cinnabar disabled:opacity-50"
              >
                <Trash2 className="h-3 w-3" /> 清 0 字
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const fresh = createEmptyRecord();
                setRecord(fresh);
                setTopicInput("");
                setNotesInput("");
                setDeaiReport(null);
                setExportedPath("");
                setStatusMsg("已开启新篇共创。");
              }}
              className="inline-flex items-center gap-1 rounded-full border border-line px-2.5 py-1 text-[11px] text-ink-2 hover:bg-paper-3/60"
            >
              <Plus className="h-3 w-3" /> 新建
            </button>
          </div>
        </div>

        <label className="block text-[11px] text-ink-3">
          归属项目
          <select
            value={record.projectId || ""}
            onChange={(e) => setRecord((prev) => ({ ...prev, projectId: e.target.value || null }))}
            className="mt-1 w-full rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12px] text-ink outline-none"
          >
            <option value="">未归档（独立文稿）</option>
            {projects.map((p) => (
              <option key={p.projectId} value={p.projectId}>
                {p.name}
              </option>
            ))}
          </select>
        </label>

        <div className="max-h-[420px] space-y-2 overflow-y-auto pr-0.5">
          {articles.length === 0 && (
            <p className="rounded-xl border border-dashed border-line p-3 text-[11px] text-ink-3">
              暂无历史共创稿件，生成标题或大纲后会自动落盘。
            </p>
          )}
          {articles.map((item) => (
            <div
              key={item.id}
              className={`group flex items-start gap-2 rounded-xl border p-2.5 text-left transition ${
                record.id === item.id ? "border-cinnabar/60 bg-cinnabar/5" : "border-line bg-paper hover:border-ink-3"
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setRecord(item);
                  setTopicInput(item.sourceTitle || item.title);
                  setDeaiReport(null);
                  setExportedPath("");
                  setStatusMsg(`已打开文稿《${item.title || "未命名"}》。`);
                }}
                className="min-w-0 flex-1 text-left"
              >
                <div className="truncate text-[12px] font-medium text-ink">{item.title || "未命名草稿"}</div>
                <div className="mt-0.5 flex items-center gap-2 text-[10px] text-ink-3">
                  <span>第 {item.step || 1} 步</span>
                  <span>{item.wordCount || 0} 字</span>
                  {item.deaiApplied && <span className="text-cinnabar">已去AI味</span>}
                </div>
              </button>
              <button
                type="button"
                aria-label="删除文稿"
                onClick={() => {
                  void wechatArticleDelete(item.id).then((res) => {
                    setArticles(res.articles);
                    if (record.id === item.id) setRecord(createEmptyRecord());
                  });
                }}
                className="rounded p-1 text-ink-3 opacity-70 hover:bg-cinnabar/10 hover:text-cinnabar group-hover:opacity-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        {record.revisions.length > 0 && (
          <div className="border-t border-line pt-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-ink-2">
              <History className="h-3.5 w-3.5" /> 版本快照（{record.revisions.length}）
            </div>
            <div className="max-h-36 space-y-1.5 overflow-y-auto">
              {record.revisions.map((rev) => (
                <button
                  key={rev.id}
                  type="button"
                  onClick={() => {
                    setRecord((prev) => ({ ...prev, draft: rev.draft, step: 3 }));
                    setStatusMsg(`已恢复版本快照「${rev.label}」，如需保存请点击保存。`);
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-line/80 bg-paper px-2.5 py-1.5 text-[11px] text-ink-2 hover:bg-paper-3/60"
                >
                  <span className="truncate">{rev.label}</span>
                  <span className="mono text-[10px] text-ink-3">{rev.wordCount}字</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>

      {/* 右侧三节点共创主画布 */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-paper/80 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 1, label: "1 · 出选题（4 选 1）" },
              { id: 2, label: "2 · 调大纲（可编辑）" },
              { id: 3, label: "3 · 写正文 & 高仁去AI味" },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setRecord((prev) => ({ ...prev, step: s.id }))}
                className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${
                  record.step === s.id
                    ? "bg-indigo-ink text-white"
                    : "border border-line bg-paper text-ink-2 hover:bg-paper-3/60"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <span className="mono text-[11px] text-ink-3">{liveWordCount} 字</span>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => void handleManualSave()}
              className="rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3/60 disabled:opacity-50"
            >
              {busyAction === "save" ? "保存中…" : "保存档案"}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div role="alert" className="rounded-xl border border-cinnabar/30 bg-cinnabar/5 px-4 py-2.5 text-[12px] text-cinnabar">
            {errorMsg}
          </div>
        )}
        {statusMsg && (
          <div className="rounded-xl border border-line bg-paper-2/80 px-4 py-2 text-[12px] text-ink-2">
            {statusMsg}
          </div>
        )}

        {/* 节点 1：出选题 */}
        <section className="space-y-3 rounded-2xl border border-line bg-paper/80 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-[14px] font-semibold text-ink">节点一 · 选题定调与 4 选 1 标题</h3>
            {record.sourceKind !== "manual" && (
              <span className="rounded-full bg-cinnabar/10 px-2.5 py-0.5 text-[11px] text-cinnabar">
                来自{record.sourceKind === "topic" ? "选题库" : record.sourceKind === "lowfan" ? "低粉爆文" : "热点"}
              </span>
            )}
          </div>
          <div className="grid gap-3 md:grid-cols-[1fr_1fr]">
            <label className="block text-[12px] text-ink-2">
              创作主题 / 关键词
              <input
                value={topicInput}
                onChange={(e) => setTopicInput(e.target.value)}
                placeholder="例如：AI 一天写 100 篇，为什么爆款还是少数人的"
                className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-[13px] text-ink outline-none focus:border-cinnabar/50"
              />
            </label>
            <label className="block text-[12px] text-ink-2">
              参考爆点 / 案例备注（可选）
              <input
                value={notesInput}
                onChange={(e) => setNotesInput(e.target.value)}
                placeholder="可填写对标账号痛点、数据或个人案例线索"
                className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-[13px] text-ink outline-none focus:border-cinnabar/50"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!topicInput.trim() || Boolean(busyAction)}
              onClick={() => void handleGenerateTitles()}
              className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-4 py-2 text-[12px] text-white disabled:opacity-50"
            >
              {busyAction === "titles" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              生成 4 个候选标题
            </button>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-line bg-paper px-3 py-1.5 text-[11px] text-ink-2">
              <input
                type="checkbox"
                checked={enableWebGrounding}
                onChange={(e) => setEnableWebGrounding(e.target.checked)}
                className="accent-indigo-ink"
              />
              <Globe className="h-3 w-3 text-indigo-ink" />
              生成大纲/正文前自动联网搜事实（防编造）
            </label>
            {angleHint && <span className="text-[12px] text-ink-2">切入建议：{angleHint}</span>}
          </div>

          {groundedSources.length > 0 && (
            <div className="space-y-1.5 rounded-xl border border-indigo-ink/20 bg-indigo-ink/[0.04] p-3 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-indigo-ink">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Globe className="h-3 w-3" />
                  已检索并注入参考事实（{groundedSources.length} 条{groundedFetchedAt ? ` · ${groundedFetchedAt}` : ""}）
                </span>
                {groundedNote && <span className="text-ink-3">{groundedNote}</span>}
              </div>
              <div className="flex flex-wrap gap-2">
                {groundedSources.map((src) => (
                  <a
                    key={src.id}
                    href={src.url}
                    target="_blank"
                    rel="noreferrer"
                    title={src.snippet || src.title}
                    className="inline-flex max-w-[320px] items-center gap-1 truncate rounded-full border border-line bg-paper px-2.5 py-0.5 text-ink-2 hover:text-ink"
                  >
                    <span className="truncate">{src.title}</span>
                    <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {record.candidateTitles.length > 0 && (
            <div className="grid gap-2 md:grid-cols-2">
              {record.candidateTitles.map((cand, idx) => (
                <button
                  key={`${idx}-${cand}`}
                  type="button"
                  onClick={() => setRecord((prev) => ({ ...prev, title: cand }))}
                  className={`rounded-xl border px-3 py-2 text-left text-[13px] transition ${
                    record.title === cand
                      ? "border-cinnabar bg-cinnabar/8 font-medium text-ink"
                      : "border-line bg-paper text-ink-2 hover:border-ink-3"
                  }`}
                >
                  {cand}
                </button>
              ))}
            </div>
          )}

          <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
            <label className="block text-[12px] text-ink-2">
              最终确认标题
              <input
                value={record.title}
                onChange={(e) => setRecord((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="选中或直接改写最终公众号标题"
                className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-[13px] font-medium text-ink outline-none focus:border-cinnabar/50"
              />
            </label>
            <label className="block text-[12px] text-ink-2">
              摘要 / 导语（可选）
              <input
                value={record.subtitle}
                onChange={(e) => setRecord((prev) => ({ ...prev, subtitle: e.target.value }))}
                placeholder="用于公众号草稿摘要"
                className="mt-1 w-full rounded-xl border border-line bg-paper px-3 py-2 text-[13px] text-ink outline-none focus:border-cinnabar/50"
              />
            </label>
          </div>
        </section>

        {/* 节点 2：可编辑 3 阶段大纲 */}
        <section className="space-y-3 rounded-2xl border border-line bg-paper/80 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[14px] font-semibold text-ink">节点二 · 3 阶段大纲（先改定再出正文）</h3>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={Boolean(busyAction) || (!record.title.trim() && !topicInput.trim())}
                onClick={() => void handleGenerateOutline()}
                className="inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-1.5 text-[12px] text-ink hover:bg-paper-3/60 disabled:opacity-50"
              >
                {busyAction === "outline" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                AI 生成大纲
              </button>
              <button
                type="button"
                onClick={() =>
                  setRecord((prev) => ({
                    ...prev,
                    outline: [
                      ...prev.outline,
                      { id: `sec-${Date.now().toString(36)}`, title: `第 ${prev.outline.length + 1} 部分`, points: ["补充核心场景与动作"] },
                    ],
                  }))
                }
                className="rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3/60"
              >
                + 新增阶段
              </button>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            {record.outline.map((sec, idx) => (
              <div key={sec.id} className="flex flex-col gap-2 rounded-xl border border-line bg-paper p-3">
                <div className="flex items-center gap-2">
                  <input
                    value={sec.title}
                    onChange={(e) => updateOutlineNode(idx, { title: e.target.value })}
                    className="min-w-0 flex-1 rounded-lg border border-line/80 bg-paper-2/40 px-2.5 py-1.5 text-[12px] font-medium text-ink outline-none"
                  />
                  {record.outline.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setRecord((prev) => ({
                          ...prev,
                          outline: prev.outline.filter((_, i) => i !== idx),
                        }))
                      }
                      className="text-ink-3 hover:text-cinnabar"
                      aria-label="删除阶段"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <textarea
                  value={sec.points.join("\n")}
                  onChange={(e) => updateOutlineNode(idx, { points: e.target.value.split("\n") })}
                  rows={4}
                  placeholder="每行一条展开要点…"
                  className="w-full resize-y rounded-lg border border-line/70 bg-paper px-2.5 py-1.5 text-[12px] leading-relaxed text-ink-2 outline-none"
                />
              </div>
            ))}
          </div>
        </section>

        {/* 节点 3：写正文 + 高仁去AI味 + 下游闭环 */}
        <section className="space-y-3 rounded-2xl border border-line bg-paper/80 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[14px] font-semibold text-ink">节点三 · 长文写作、高仁去 AI 味与导出</h3>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-[12px] text-ink-2">
                目标字数
                <select
                  value={targetWords}
                  onChange={(e) => setTargetWords(Number(e.target.value))}
                  className="rounded-lg border border-line bg-paper px-2 py-1 text-[12px]"
                >
                  <option value={1200}>1200 字</option>
                  <option value={1500}>1500 字</option>
                  <option value={1800}>1800 字</option>
                  <option value={2000}>2000 字</option>
                  <option value={2500}>2500 字</option>
                </select>
              </label>
              <button
                type="button"
                disabled={Boolean(busyAction) || (!record.title.trim() && !topicInput.trim())}
                onClick={() => void handleGenerateBody()}
                className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-4 py-1.5 text-[12px] text-white disabled:opacity-50"
              >
                {busyAction === "body" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
                按大纲生成正文
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction) || !record.draft.trim()}
                onClick={() => void handleGenerateHanddrawnIllustrations()}
                className="inline-flex items-center gap-1.5 rounded-full border border-indigo-ink/40 bg-indigo-ink/8 px-3.5 py-1.5 text-[12px] text-indigo-ink hover:bg-indigo-ink/15 disabled:opacity-50"
              >
                {busyAction === "handraw-illus" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />}
                {busyAction === "handraw-illus" ? "正在生成手绘插图…" : "配手绘插图"}
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction) || !record.draft.trim()}
                onClick={() => void handleDeai(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-cinnabar/40 bg-cinnabar/8 px-3.5 py-1.5 text-[12px] text-cinnabar disabled:opacity-50"
              >
                {busyAction === "deai-ai" && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                高仁去 AI 味（深改）
              </button>
              <button
                type="button"
                disabled={Boolean(busyAction) || !record.draft.trim()}
                onClick={() => void handleDeai(false)}
                className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-2 hover:bg-paper-3/60 disabled:opacity-50"
              >
                快速规则净化
              </button>
            </div>
          </div>

          <textarea
            value={record.draft}
            onChange={(e) => setRecord((prev) => ({ ...prev, draft: e.target.value }))}
            rows={14}
            placeholder="生成或粘贴公众号长文正文（Markdown 格式），支持手动精修和去 AI 味净化…"
            className="w-full resize-y rounded-xl border border-line bg-paper p-3.5 text-[13px] leading-relaxed text-ink outline-none focus:border-cinnabar/50"
          />

          {deaiReport && (
            <div className="space-y-2 rounded-xl border border-line bg-paper-2/60 p-3 text-[12px]">
              <div className="font-medium text-ink">{deaiReport.summary}</div>
              {deaiReport.replacedTerms.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-ink-2">
                  <span>已清除禁用词：</span>
                  {deaiReport.replacedTerms.map((term) => (
                    <span key={term} className="rounded bg-cinnabar/10 px-1.5 py-0.5 text-[11px] text-cinnabar">
                      {term}
                    </span>
                  ))}
                </div>
              )}
              {deaiReport.auditCandidates.length > 0 && (
                <div className="space-y-1 border-t border-line/70 pt-2">
                  <div className="flex items-center gap-1 text-[11px] font-medium text-amber-700">
                    <AlertTriangle className="h-3.5 w-3.5" /> 待作者手动核查（防幻觉经历/绝对化承诺）：
                  </div>
                  {deaiReport.auditCandidates.map((item, idx) => (
                    <div key={`${item.ruleId}-${idx}`} className="text-[11px] text-ink-2">
                      [{item.ruleId} · {item.kind}] {item.snippet}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <button
              type="button"
              disabled={!record.draft.trim()}
              onClick={handleSendToHandraw}
              className="inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-4 py-2 text-[12px] text-white disabled:opacity-50"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              送去文章配图与微信排版
            </button>
            <button
              type="button"
              disabled={!record.draft.trim() && newspicImages.length === 0}
              onClick={handleSendToXiaohongshu}
              title="将贴图或手绘插图与适配好的 20 字标题正文一键载入内置浏览器小红书发布台"
              className="inline-flex items-center gap-1.5 rounded-full border border-cinnabar/45 bg-cinnabar/10 px-4 py-2 text-[12px] font-medium text-cinnabar hover:bg-cinnabar/15 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              送去小红书发布
            </button>
            <button
              type="button"
              disabled={!record.title.trim() || !record.draft.trim() || Boolean(busyAction)}
              onClick={() => void handleExportMd()}
              className="inline-flex items-center gap-1.5 rounded-full border border-line px-4 py-2 text-[12px] text-ink-2 hover:bg-paper-3/60 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              导出 Markdown
            </button>

            <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />

            <div className="inline-flex rounded-full border border-line bg-paper p-0.5 text-[11px]" role="group" aria-label="公众号发布形式">
              <button
                type="button"
                onClick={() => setArticleType("news")}
                className={`rounded-full px-2.5 py-1 transition ${articleType === "news" ? "bg-ink text-paper" : "text-ink-2 hover:text-ink"}`}
              >
                长文章
              </button>
              <button
                type="button"
                onClick={() => setArticleType("newspic")}
                className={`rounded-full px-2.5 py-1 transition ${articleType === "newspic" ? "bg-ink text-paper" : "text-ink-2 hover:text-ink"}`}
              >
                贴图 ({newspicImages.length}/9)
              </button>
            </div>

            {articleType === "news" && (
              <label className="flex items-center gap-1.5 text-[12px] text-ink-2">
                排版风格
                <select
                  value={baoyuTheme}
                  onChange={(e) => setBaoyuTheme(e.target.value as "grace" | "default" | "simple" | "modern")}
                  className="rounded-lg border border-line bg-paper px-2 py-1 text-[12px]"
                >
                  <option value="grace">优雅 grace</option>
                  <option value="default">经典 default</option>
                  <option value="simple">极简 simple</option>
                  <option value="modern">现代 modern</option>
                </select>
              </label>
            )}
            <button
              type="button"
              disabled={!record.title.trim() || !record.draft.trim() || Boolean(busyAction) || !baoyuStatus?.hasBrowserScript}
              onClick={() => void handlePushDraft("browser")}
              title={
                articleType === "newspic"
                  ? "打开 Chrome 扫码写入公众号「贴图」草稿箱（最多 9 张）"
                  : "不会直接群发，仅打开 Chrome 扫码写入公众号草稿箱"
              }
              className="inline-flex items-center gap-1.5 rounded-full border border-cinnabar/45 bg-cinnabar/8 px-3.5 py-2 text-[12px] text-cinnabar hover:bg-cinnabar/15 disabled:opacity-50"
            >
              {busyAction === "push-browser" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {articleType === "newspic" ? "扫码推贴图草稿" : "扫码推入公众号草稿箱"}
            </button>
            <button
              type="button"
              disabled={!record.title.trim() || !record.draft.trim() || Boolean(busyAction) || !baoyuStatus?.hasApiScript}
              onClick={() => void handlePushDraft("api")}
              title={
                baoyuStatus?.hasApiCredentials
                  ? `使用当前公众号凭证（${baoyuStatus.maskedAppId || "已配置"}）直推草稿`
                  : `尚未检测到公众号凭证，请点右侧配置 AppID / AppSecret`
              }
              className="inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-2 text-[12px] text-ink-2 hover:bg-paper-3/60 disabled:opacity-50"
            >
              {busyAction === "push-api" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {articleType === "newspic" ? "API 直推贴图草稿" : "API 直推草稿"}
              {baoyuStatus && !baoyuStatus.hasApiCredentials ? "（待填凭证）" : ""}
            </button>
            <button
              type="button"
              onClick={() => setShowCredForm((v) => !v)}
              className="inline-flex items-center gap-1 rounded-full border border-line px-3 py-1.5 text-[11px] text-ink-2 hover:bg-paper-3/60"
            >
              {baoyuStatus?.hasApiCredentials
                ? `凭证已就绪 (${baoyuStatus.maskedAppId || "本机"}) · 更换`
                : "配置 AppID / AppSecret"}
            </button>
          </div>

          {articleType === "newspic" && (
            <div className="space-y-3 rounded-xl border border-line bg-paper-2/70 p-3.5 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="text-ink">贴图配图清单（{newspicImages.length} / 9）</strong>
                  <span className="ml-2 text-[11px] text-ink-3">支持根据正文自动匹配模板生成多比例卡片图，或手动从本地/画册选图。</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={newspicImages.length >= 9}
                    onClick={() => void handlePickLocalImages()}
                    className="rounded-full border border-line px-3 py-1 text-[11px] text-ink-2 hover:bg-paper disabled:opacity-50"
                  >
                    + 本地选图
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleHistoryImages()}
                    className="rounded-full border border-line px-3 py-1 text-[11px] text-ink-2 hover:bg-paper"
                  >
                    {historyOpen ? "收起画册历史" : "从画册 / 生图历史选"}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line/80 bg-paper/80 p-2.5">
                <label className="flex items-center gap-1.5 text-[11px] text-ink-2">
                  模板
                  <select
                    value={newspicTemplate}
                    onChange={(e) => setNewspicTemplate(e.target.value as "auto" | NewspicTemplateId)}
                    className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px]"
                  >
                    <option value="auto">自动匹配（推荐）</option>
                    {NEWSPIC_TEMPLATES.map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px] text-ink-2">
                  比例
                  <select
                    value={newspicRatio}
                    onChange={(e) => setNewspicRatio(e.target.value as NewspicRatioId)}
                    className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px]"
                  >
                    {NEWSPIC_RATIOS.map((r) => (
                      <option key={r.id} value={r.id}>{r.label}</option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-[11px] text-ink-2">
                  张数
                  <select
                    value={newspicCount}
                    onChange={(e) => setNewspicCount(Number(e.target.value))}
                    className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px]"
                  >
                    <option value={3}>3 张</option>
                    <option value={4}>4 张</option>
                    <option value={5}>5 张</option>
                    <option value={6}>6 张</option>
                  </select>
                </label>
                <button
                  type="button"
                  disabled={!record.draft.trim() || Boolean(busyAction)}
                  onClick={() => void handleGenerateNewspicCards()}
                  className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-indigo-ink px-3.5 py-1.5 text-[11px] text-white hover:bg-indigo-ink/90 disabled:opacity-50"
                >
                  {busyAction === "gen-newspic" ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  {busyAction === "gen-newspic" ? "正在匹配模板并出图…" : "按正文自动匹配模板生成贴图"}
                </button>
              </div>

              {newspicMatchNote && (
                <div className="rounded-lg bg-indigo-ink/[0.06] px-3 py-1.5 text-[11px] text-indigo-ink">
                  {newspicMatchNote}
                </div>
              )}

              {newspicImages.length > 0 && (
                <div className="flex flex-wrap gap-2.5">
                  {newspicImages.map((imgPath, idx) => (
                    <div key={imgPath} className="group relative h-20 w-20 overflow-hidden rounded-xl border border-line bg-paper">
                      <img src={saiosAssetUrl(imgPath)} alt={`贴图 ${idx + 1}`} className="h-full w-full object-cover" />
                      <span className="absolute left-1 top-1 rounded bg-paper/90 px-1 text-[10px] text-ink">{idx + 1}</span>
                      <button
                        type="button"
                        onClick={() => setNewspicImages((prev) => prev.filter((p) => p !== imgPath))}
                        title="移除"
                        className="absolute right-1 top-1 rounded-full bg-ink/75 px-1.5 text-[10px] text-paper opacity-90 hover:bg-cinnabar"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {historyOpen && (
                <div className="space-y-1.5 border-t border-line/70 pt-2.5">
                  <div className="text-[11px] text-ink-3">点击图片加入贴图队列（最多 9 张）：</div>
                  <div className="flex flex-wrap gap-2">
                    {historyImages.slice(0, 12).map((item) => {
                      const added = newspicImages.includes(item.assetPath);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={added || newspicImages.length >= 9}
                          onClick={() =>
                            setNewspicImages((prev) =>
                              prev.includes(item.assetPath) || prev.length >= 9 ? prev : [...prev, item.assetPath],
                            )
                          }
                          className={`relative h-16 w-16 overflow-hidden rounded-lg border transition ${
                            added ? "border-cinnabar opacity-50" : "border-line hover:border-indigo-ink"
                          }`}
                          title={item.prompt || item.assetPath}
                        >
                          <img src={saiosAssetUrl(item.assetPath)} alt="" className="h-full w-full object-cover" />
                        </button>
                      );
                    })}
                    {historyImages.length === 0 && <span className="text-[11px] text-ink-3">暂无历史生图记录。</span>}
                  </div>
                </div>
              )}
            </div>
          )}

          {showCredForm && (
            <div className="space-y-2.5 rounded-xl border border-line bg-paper-2/70 p-3.5 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-ink">微信公众号 API 凭证（本地写入 ~/.baoyu-skills/.env，不上传云端）</span>
                {baoyuStatus?.hasApiCredentials && (
                  <span className="text-[11px] text-jade">
                    当前生效：{baoyuStatus.maskedAppId}（来源：{baoyuStatus.credentialSource === "env" ? "系统环境变量" : baoyuStatus.envPath}）
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  value={wxAppIdInput}
                  onChange={(e) => setWxAppIdInput(e.target.value)}
                  placeholder="WECHAT_APP_ID（如 wx...）"
                  className="rounded-lg border border-line bg-paper px-3 py-1.5 text-[12px] text-ink outline-none focus:border-cinnabar/50"
                />
                <input
                  type="password"
                  value={wxAppSecretInput}
                  onChange={(e) => setWxAppSecretInput(e.target.value)}
                  placeholder="WECHAT_APP_SECRET"
                  className="rounded-lg border border-line bg-paper px-3 py-1.5 text-[12px] text-ink outline-none focus:border-cinnabar/50"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-3">
                <span>提示：API 直推需在微信公众平台「开发 → 基本配置 → IP 白名单」加入本机公网 IP；否则点左侧「扫码推入公众号草稿箱」即可免配置。</span>
                <button
                  type="button"
                  disabled={savingCreds || !wxAppIdInput.trim() || !wxAppSecretInput.trim()}
                  onClick={() => {
                    void (async () => {
                      setSavingCreds(true);
                      setErrorMsg("");
                      try {
                        const nextStatus = await saveBaoyuWechatCredentials({
                          appId: wxAppIdInput.trim(),
                          appSecret: wxAppSecretInput.trim(),
                        });
                        setBaoyuStatus(nextStatus);
                        setWxAppSecretInput("");
                        setShowCredForm(false);
                        setStatusMsg(`已保存公众号 API 凭证（${nextStatus.maskedAppId || "已就绪"}）。`);
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setSavingCreds(false);
                      }
                    })();
                  }}
                  className="rounded-full bg-indigo-ink px-4 py-1.5 text-[11px] text-white disabled:opacity-50"
                >
                  {savingCreds ? "保存中…" : "保存凭证"}
                </button>
              </div>
            </div>
          )}

          {exportedPath && (
            <div className="space-y-2 rounded-xl border border-line bg-paper-2/70 p-3 text-[12px]">
              <div className="text-ink">导出文件：{exportedPath}</div>
              <div className="flex flex-wrap items-center gap-2">
                <code className="flex-1 overflow-x-auto rounded bg-paper px-2.5 py-1.5 text-[11px] text-ink-2">{baoyuCmd}</code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(baoyuCmd).then(() => {
                      setCopiedCmd(true);
                      window.setTimeout(() => setCopiedCmd(false), 1500);
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-line px-3 py-1 text-[11px] text-ink-2"
                >
                  {copiedCmd ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedCmd ? "已复制命令" : "复制推草稿命令"}
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
