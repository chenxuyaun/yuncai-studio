import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  ImagePlus,
  Loader2,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Video,
  Wand2,
  X,
} from "lucide-react";
import type { TopicHandoffContext } from "../features/topic-discovery/types/topic";
import { inTauri } from "../lib/api-base";
import { pickImage } from "../lib/api-files";
import { revealVideo } from "../lib/api-video";
import {
  HANDRAW_STYLES,
  getStyleResource,
  handrawImageSrc,
  readHandrawFavorites,
} from "../saios/pages/toolkit/handraw/handraw-resources";
import { browserApi } from "./browser/browser-api";
import type { BrowserHandoffPayload } from "./browser/browser-types";
import { buildNleProjectFromEditorialDeck } from "./nle/nle-auto-producer";
import type { NleProjectState } from "./nle/nle-types";
import { EditorialCardPoster } from "./editorial-studio/EditorialCardPoster";
import { exportEditorialDeckToPngs } from "./editorial-studio/editorial-canvas-renderer";
import {
  convertPageLayoutPreservingContent,
  generateEditorialPageWithHandrawStyle,
  getCuratedHandrawStyles,
  resolveHandrawStyle,
  type EditorialHandrawMode,
} from "./editorial-studio/editorial-handraw-bridge";
import { HandrawStyleGalleryDrawer } from "./editorial-studio/HandrawStyleGalleryDrawer";
import {
  deriveWechatShortTitle,
  exportWechatCoverPairToPngs,
  fixEditorialPostCompliance,
  renderWechatCoverPair,
  scanEditorialPostCompliance,
  type WechatCoverPairResult,
} from "./editorial-studio/wechat-cover-composer";
import {
  buildWechatRichTextFromDeck,
  copyWechatRichTextToClipboard,
} from "./editorial-studio/wechat-richtext-builder";
import {
  deslopEditorialDeck,
  generateEditorialDeckFromAngle,
  proposeEditorialAngles,
  proposeTitleVariantsFromOps,
  rewriteSingleEditorialPage,
  runDeckQualityOptimizerLoop,
  runEditorialTopicResearch,
  verifyDeckFactGrounding,
} from "./editorial-studio/editorial-planner";
import type { TopicResearchItem } from "./creator-flow/script-planner";
import {
  evaluateEditorialTitle,
  evaluateScriptQuality,
} from "./creator-ade/script-critic";
import { computeChineseTextDiff } from "./creator-ade/text-diff";
import {
  computeRewriteSimilarity,
  rewriteXhsPostForOriginality,
} from "./editorial-studio/editorial-rewrite-guard";
import { fetchAndLearnWechatTheme } from "./editorial-studio/wechat-theme-learner";
import {
  deleteEditorialDeck,
  listEditorialDecks,
  saveEditorialDeck,
} from "./editorial-studio/editorial-store";
import {
  createBlankEditorialPage,
  createStarterEditorialDeck,
  EDITORIAL_LAYOUTS,
  EDITORIAL_THEMES,
  type EditorialAngleProposal,
  type EditorialCardPage,
  type EditorialDeck,
  type EditorialLayoutId,
} from "./editorial-studio/editorial-types";
import {
  BUILTIN_CHANNEL_PRESETS,
  loadChannelRules,
  saveChannelRules,
  type ChannelRulesProfile,
} from "./creator-ade/channel-rules";
import { computeOpsDiagnostics } from "./ops-analytics/ops-analytics-analyzer";
import { listOpsRecords, OPS_ANALYTICS_UPDATED_EVENT } from "./ops-analytics/ops-analytics-store";
import type { OpsAnalyticsRecord } from "./ops-analytics/ops-analytics-types";
import {
  CANVAS_STAGE_TRANSITION,
  DIALOG_SPRING,
  TACTILE_SPRING,
  TOP_DRAWER_TRANSITION,
} from "./utils/tactile-motion";

interface LiveEditorialStudioPageProps {
  active: boolean;
  incomingTopic?: TopicHandoffContext | null;
  incomingDeckId?: { id: string; nonce: string } | null;
  onSendToBrowser?: (payload: BrowserHandoffPayload) => void;
  onSendToNleProject?: (project: NleProjectState) => void;
  onSwitchToLegacyVideo?: () => void;
  onDecksChanged?: () => void;
}

const CURATED_HANDRAW_STYLES = getCuratedHandrawStyles();

/**
 * 云章「高颜值图文工坊」主工作台：
 * 极简 3 栏所见即所得设计（左：页轨 / 中：3:4 真实杂志画布 / 右：只改当前页），零技术术语噪音。
 */
export function LiveEditorialStudioPage({
  active,
  incomingTopic,
  incomingDeckId,
  onSendToBrowser,
  onSendToNleProject,
  onSwitchToLegacyVideo,
  onDecksChanged,
}: LiveEditorialStudioPageProps) {
  const [deck, setDeck] = useState<EditorialDeck>(() => createStarterEditorialDeck());
  const [savedDecks, setSavedDecks] = useState<EditorialDeck[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  // 顶部清爽抽屉：新建构思（3 角度拍板）/ 我的图文 / 发布与双封面 / Handraw 全套画风库
  const [openDrawer, setOpenDrawer] = useState<"none" | "new" | "decks" | "copy" | "handraw">("none");
  const [copyTab, setCopyTab] = useState<"xhs" | "wechat">("xhs");
  const [favStyleIds, setFavStyleIds] = useState<string[]>(() => readHandrawFavorites().style);
  const [wechatShortTitle, setWechatShortTitle] = useState("");
  const [wechatPreview, setWechatPreview] = useState<WechatCoverPairResult | null>(null);
  const [exportingWechat, setExportingWechat] = useState(false);
  const [wechatIncludeImageHints, setWechatIncludeImageHints] = useState(true);
  const [wechatShowPreview, setWechatShowPreview] = useState(false);
  const [wechatDarkPreview, setWechatDarkPreview] = useState(false);
  const [showThemeLearner, setShowThemeLearner] = useState(false);
  const [themeLearnerInput, setThemeLearnerInput] = useState("");
  const [learningWechatTheme, setLearningWechatTheme] = useState(false);
  const [rewritingOriginality, setRewritingOriginality] = useState(false);
  const [copiedWechatRich, setCopiedWechatRich] = useState(false);
  const [convertingVideo, setConvertingVideo] = useState(false);
  const [batchImgProgress, setBatchImgProgress] = useState<{ done: number; total: number } | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);

  // 构思 3 个切入角状态
  const [ideaInput, setIdeaInput] = useState("");
  const [extraMaterial, setExtraMaterial] = useState("");
  const [proposingAngles, setProposingAngles] = useState(false);
  const [researchingOnly, setResearchingOnly] = useState(false);
  const [researchItems, setResearchItems] = useState<TopicResearchItem[]>([]);
  const [angles, setAngles] = useState<EditorialAngleProposal[]>([]);
  const [factSummary, setFactSummary] = useState("");
  const [opsRecords, setOpsRecords] = useState<OpsAnalyticsRecord[]>([]);
  const [useOpsFeedback, setUseOpsFeedback] = useState(true);
  const [channelRules, setChannelRules] = useState<ChannelRulesProfile>(() => loadChannelRules());
  const [editingChannelRules, setEditingChannelRules] = useState(false);
  const [desloppingDeck, setDesloppingDeck] = useState(false);
  const [optimizingDeck, setOptimizingDeck] = useState(false);
  const [deslopDiff, setDeslopDiff] = useState<{ before: string; after: string; engine: string } | null>(null);
  const [titleVariants, setTitleVariants] = useState<string[]>([]);
  const [proposingTitles, setProposingTitles] = useState(false);

  useEffect(() => {
    const syncOps = () => {
      void listOpsRecords().then(setOpsRecords);
    };
    syncOps();
    window.addEventListener(OPS_ANALYTICS_UPDATED_EVENT, syncOps);
    return () => window.removeEventListener(OPS_ANALYTICS_UPDATED_EVENT, syncOps);
  }, []);

  const opsDiagnostics = useMemo(() => computeOpsDiagnostics(opsRecords), [opsRecords]);
  const [buildingDeck, setBuildingDeck] = useState(false);

  // 当前页局部精修 & 配图 & 导出状态
  const [rewritingPage, setRewritingPage] = useState(false);
  const [customRewrite, setCustomRewrite] = useState("");
  const [generatingImg, setGeneratingImg] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [copiedCopy, setCopiedCopy] = useState(false);
  const [toast, setToast] = useState<string>("");

  const handledTopicNonceRef = useRef<string | null>(null);
  const handledDeckNonceRef = useRef<string | null>(null);
  const onDecksChangedRef = useRef(onDecksChanged);
  onDecksChangedRef.current = onDecksChanged;
  const dirtyRef = useRef(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  // 启动加载已有图文作品
  useEffect(() => {
    void listEditorialDecks().then((items) => {
      setSavedDecks(items);
      if (items.length > 0 && !dirtyRef.current) {
        setDeck(items[0]);
        setActiveIndex(0);
      }
    });
  }, []);

  // 从「01 选题发现」带入选题 → 打开 3 角度构思栏并自动出 3 个角度
  useEffect(() => {
    if (!incomingTopic || handledTopicNonceRef.current === incomingTopic.nonce) return;
    handledTopicNonceRef.current = incomingTopic.nonce;
    const title = incomingTopic.title.trim();
    const extra = [
      incomingTopic.summary,
      incomingTopic.hook ? `钩子：${incomingTopic.hook}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    setIdeaInput(title);
    setExtraMaterial(extra);
    setOpenDrawer("new");
    setProposingAngles(true);
    setAngles([]);
    void proposeEditorialAngles(title, extra)
      .then((res) => {
        setAngles(res.angles);
        setFactSummary(res.factSummary);
        setResearchItems(res.researchItems);
      })
      .finally(() => setProposingAngles(false));
  }, [incomingTopic]);

  // 从「03 作品资产」重新打开某套图文
  useEffect(() => {
    if (!incomingDeckId || handledDeckNonceRef.current === incomingDeckId.nonce) return;
    handledDeckNonceRef.current = incomingDeckId.nonce;
    void listEditorialDecks().then((items) => {
      setSavedDecks(items);
      const found = items.find((d) => d.id === incomingDeckId.id);
      if (found) {
        dirtyRef.current = false;
        setDeck(found);
        setActiveIndex(0);
        setOpenDrawer("none");
        showToast(`已打开《${found.postTitle || found.topic}》`);
      }
    });
  }, [incomingDeckId, showToast]);

  // 自动静默保存（仅在用户修改过之后）
  useEffect(() => {
    if (!dirtyRef.current) return;
    const timer = window.setTimeout(() => {
      void saveEditorialDeck(deck).then((next) => {
        setSavedDecks(next);
        onDecksChangedRef.current?.();
      });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [deck]);

  const currentPage: EditorialCardPage = deck.pages[activeIndex] ?? deck.pages[0];

  const updateDeck = useCallback((updater: (prev: EditorialDeck) => EditorialDeck) => {
    dirtyRef.current = true;
    setDeck(updater);
  }, []);

  const updateCurrentPage = useCallback(
    (patch: Partial<EditorialCardPage>) => {
      updateDeck((prev) => ({
        ...prev,
        pages: prev.pages.map((p, i) => (i === activeIndex ? { ...p, ...patch } : p)),
      }));
    },
    [activeIndex, updateDeck],
  );

  const handleResearchOnly = async () => {
    const clean = ideaInput.trim();
    if (!clean || researchingOnly) return;
    setResearchingOnly(true);
    try {
      const res = await runEditorialTopicResearch(clean);
      setResearchItems(res.items);
      setFactSummary(res.factSummary);
      showToast(
        res.items.length > 0
          ? `已查证 ${res.items.length} 条一手/公开资料（${res.source}）`
          : "未检索到外网条目，可在下方补充参考素材后生成",
      );
    } finally {
      setResearchingOnly(false);
    }
  };

  const handleProposeAngles = async () => {
    const clean = ideaInput.trim();
    if (!clean || proposingAngles) return;
    setProposingAngles(true);
    setAngles([]);
    try {
      const res = await proposeEditorialAngles(clean, extraMaterial, {
        opsContext: useOpsFeedback ? opsDiagnostics.promptDirective : "",
      });
      setAngles(res.angles);
      setFactSummary(res.factSummary);
      setResearchItems(res.researchItems);
    } finally {
      setProposingAngles(false);
    }
  };

  const handlePickAngle = async (angle: EditorialAngleProposal) => {
    if (buildingDeck) return;
    setBuildingDeck(true);
    setDeslopDiff(null);
    setTitleVariants([]);
    showToast(`正在按「${angle.tag}」生成 6 页杂志图文并过一遍去 AI 味…`);
    try {
      const { deck: created, usedFallback, deslopEngine, qualityLoop } = await generateEditorialDeckFromAngle({
        topic: ideaInput.trim() || angle.coverTitle.replace(/\n/g, ""),
        angle,
        extraContext: extraMaterial,
        factSummary,
        researchItems,
        opsContext: useOpsFeedback ? opsDiagnostics.promptDirective : "",
      });
      const topOpsStyleId = useOpsFeedback ? opsDiagnostics.topStyles[0]?.handrawStyleId : undefined;
      const finalDeck: EditorialDeck =
        topOpsStyleId && getStyleResource(topOpsStyleId)
          ? { ...created, handrawStyleId: topOpsStyleId }
          : created;
      dirtyRef.current = true;
      setDeck(finalDeck);
      setActiveIndex(0);
      setOpenDrawer("none");
      const saved = await saveEditorialDeck(finalDeck);
      setSavedDecks(saved);
      onDecksChangedRef.current?.();
      const deslopLabel =
        deslopEngine === "ronghua-160"
          ? "160去AI味完成"
          : deslopEngine === "llm-deslop"
            ? "Humanizer去AI味完成"
            : "基础清理";
      const loopLabel =
        qualityLoop.roundsRun > 0 && qualityLoop.improved
          ? ` · 自检闭环 ${qualityLoop.initialScore}→${qualityLoop.finalScore}分`
          : ` · 体检 ${qualityLoop.finalScore}分`;
      showToast(
        usedFallback
          ? "对话模型返回超时，已基于查证事实生成基础专题页（可点右侧局部重写润色）。"
          : `${finalDeck.pages.length} 页已生成（${deslopLabel}${loopLabel}${topOpsStyleId ? ` · 画风 ${topOpsStyleId}` : ""}），点击任意页即可微调。`,
      );
    } finally {
      setBuildingDeck(false);
    }
  };

  const handleSwitchLayout = (nextLayout: EditorialLayoutId) => {
    if (!currentPage || currentPage.layout === nextLayout) return;
    updateCurrentPage(convertPageLayoutPreservingContent(currentPage, nextLayout));
  };

  const handleRewriteCurrentPage = async (instruction: string) => {
    if (!currentPage || rewritingPage) return;
    setRewritingPage(true);
    showToast(`正在精修第 ${activeIndex + 1} 页…`);
    try {
      const next = await rewriteSingleEditorialPage({
        page: currentPage,
        deckTopic: deck.topic,
        instruction,
      });
      updateCurrentPage(next);
      setCustomRewrite("");
      showToast(`第 ${activeIndex + 1} 页已按要求重写（其他页面未受影响）。`);
    } finally {
      setRewritingPage(false);
    }
  };

  const handlePickLocalImage = async () => {
    const path = await pickImage();
    if (!path) return;
    updateCurrentPage({ imagePath: path });
    showToast("已放入你的实拍/截图素材。");
  };

  const activeHandrawStyle = resolveHandrawStyle(deck.handrawStyleId);

  // 右侧 6 格快捷画风条：收藏招牌画风置顶，其次自动推举真实运营数据高表现画风
  const quickHandrawStyles = useMemo(() => {
    const pinned = favStyleIds
      .map((id) => getStyleResource(id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
    const opsWinners = opsDiagnostics.topStyles
      .map((item) => getStyleResource(item.handrawStyleId))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
    const merged = [...pinned];
    for (const s of [...opsWinners, ...CURATED_HANDRAW_STYLES]) {
      if (!merged.some((m) => m.id === s.id)) merged.push(s);
      if (merged.length >= 6) break;
    }
    return merged.slice(0, 6);
  }, [favStyleIds, opsDiagnostics.topStyles]);

  const postComplianceHits = useMemo(() => scanEditorialPostCompliance(deck), [deck]);
  const editorialQuality = useMemo(
    () =>
      evaluateScriptQuality({
        article: [deck.postTitle, deck.postBody].filter(Boolean).join("\n"),
        researchFacts: researchItems,
        extraForbiddenWords: channelRules.forbiddenWords,
      }),
    [deck.postTitle, deck.postBody, researchItems, channelRules.forbiddenWords],
  );
  const factGrounding = useMemo(
    () => verifyDeckFactGrounding(deck, factSummary, extraMaterial),
    [deck, factSummary, extraMaterial],
  );
  const titleAudit = useMemo(
    () => evaluateEditorialTitle(deck.postTitle || deck.angleTitle || deck.topic),
    [deck.postTitle, deck.angleTitle, deck.topic],
  );
  const wechatRichText = useMemo(
    () =>
      buildWechatRichTextFromDeck(deck, {
        includeImagePlaceholders: wechatIncludeImageHints,
        customTheme: deck.wechatCustomTheme,
      }),
    [deck, wechatIncludeImageHints],
  );
  const crossPlatformSimilarity = useMemo(
    () =>
      computeRewriteSimilarity(
        wechatRichText.cardPagesPlainText || wechatRichText.plainText,
        [deck.postTitle, deck.postBody].filter(Boolean).join("\n"),
      ),
    [wechatRichText.cardPagesPlainText, wechatRichText.plainText, deck.postTitle, deck.postBody],
  );

  const handleRewriteOriginality = async () => {
    if (rewritingOriginality) return;
    setRewritingOriginality(true);
    showToast("正在对照公众号长文重构小红书叙事结构，降低双平台重合度…");
    try {
      const res = await rewriteXhsPostForOriginality({
        wechatReferenceText: wechatRichText.cardPagesPlainText || wechatRichText.plainText,
        currentXhsTitle: deck.postTitle,
        currentXhsBody: deck.postBody,
        topic: deck.topic || deck.angleTitle,
      });
      updateDeck((p) => ({
        ...p,
        postTitle: res.title,
        postBody: res.body,
      }));
      const beforePct = Math.round(res.beforeReport.maxSimilarity * 100);
      const afterPct = Math.round(res.afterReport.maxSimilarity * 100);
      showToast(`小红书差异化改写完成：4-gram 重合度 ${beforePct}% -> ${afterPct}%`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "差异化改写失败");
    } finally {
      setRewritingOriginality(false);
    }
  };

  const handleLearnWechatTheme = async () => {
    if (learningWechatTheme) return;
    if (!themeLearnerInput.trim()) {
      showToast("请先粘贴公众号文章链接（https://...）或 HTML 源码");
      return;
    }
    setLearningWechatTheme(true);
    try {
      const res = await fetchAndLearnWechatTheme({ urlOrHtml: themeLearnerInput });
      updateDeck((p) => ({
        ...p,
        wechatCustomTheme: res.theme,
      }));
      setThemeLearnerInput("");
      setShowThemeLearner(false);
      setWechatShowPreview(true);
      showToast(res.summary);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "皮肤学习失败");
    } finally {
      setLearningWechatTheme(false);
    }
  };

  const handleDeslopDeck = async () => {
    if (desloppingDeck) return;
    setDesloppingDeck(true);
    showToast("正在调用 160 去 AI 味 / Humanizer 精修全文…");
    try {
      const res = await deslopEditorialDeck(deck);
      updateDeck(() => res.deck);
      const engLabel =
        res.engine === "ronghua-160"
          ? "160 模型"
          : res.engine === "llm-deslop"
            ? "对话模型 Humanizer"
            : "本地规则";
      setDeslopDiff({
        before: res.beforePostBody,
        after: res.afterPostBody,
        engine: engLabel,
      });
      showToast(`已通过「${engLabel}」完成去 AI 味精修，事实数值已保留`);
    } finally {
      setDesloppingDeck(false);
    }
  };

  const handleProposeTitleVariants = async () => {
    if (proposingTitles) return;
    setProposingTitles(true);
    try {
      const list = await proposeTitleVariantsFromOps(
        deck,
        useOpsFeedback ? opsDiagnostics.promptDirective : "",
      );
      setTitleVariants(list);
    } finally {
      setProposingTitles(false);
    }
  };

  const handleOptimizeDeck = async () => {
    if (optimizingDeck) return;
    setOptimizingDeck(true);
    const beforeBody = deck.postBody;
    showToast("正在执行「评估器→反馈重写」质检闭环（最多 2 轮）…");
    try {
      const res = await runDeckQualityOptimizerLoop(deck, {
        factSummary,
        extraContext: extraMaterial,
        researchItems,
        minScore: 86,
        maxRounds: 2,
      });
      if (res.improved) {
        updateDeck(() => res.deck);
        if (beforeBody !== res.deck.postBody) {
          setDeslopDiff({
            before: beforeBody,
            after: res.deck.postBody,
            engine: `质检闭环（${res.roundsRun} 轮 · ${res.initialScore}→${res.finalScore}分）`,
          });
        }
        showToast(`质检闭环提升：${res.initialScore} 分 → ${res.finalScore} 分（${res.roundsRun} 轮修正）`);
      } else {
        showToast(
          res.unresolvedIssues.length === 0
            ? `已达优等线（${res.finalScore} 分，事实与合规均通过）`
            : `已完成检测（${res.finalScore} 分），建议结合上方扣分点微调`,
        );
      }
    } finally {
      setOptimizingDeck(false);
    }
  };

  // 打开公众号双封面标签时实时渲染 21:9 + 1:1 预览
  useEffect(() => {
    if (openDrawer !== "copy" || copyTab !== "wechat") return;
    let alive = true;
    const defaultShort = deriveWechatShortTitle(deck.pages[0]?.title || deck.postTitle || deck.topic);
    if (!wechatShortTitle) setWechatShortTitle(defaultShort);
    void renderWechatCoverPair({
      deck,
      shortTitleOverride: wechatShortTitle || defaultShort,
    }).then((res) => {
      if (alive) setWechatPreview(res);
    });
    return () => {
      alive = false;
    };
  }, [copyTab, deck, openDrawer, wechatShortTitle]);

  const handleExportWechatCovers = async () => {
    if (exportingWechat) return;
    setExportingWechat(true);
    try {
      const res = await exportWechatCoverPairToPngs({
        deck,
        shortTitleOverride: wechatShortTitle || undefined,
      });
      setWechatPreview(res.preview);
      showToast(
        res.folderPath
          ? `已导出公众号 21:9 + 1:1 双封面至 ${res.folderPath}`
          : "已下载公众号 21:9 + 1:1 双封面 PNG",
      );
      if (inTauri && res.filePaths[0]) {
        void revealVideo(res.filePaths[0]).catch(() => {});
      }
    } finally {
      setExportingWechat(false);
    }
  };

  const handleGenerateHandrawForCurrentPage = async (mode: EditorialHandrawMode) => {
    if (!currentPage || generatingImg) return;
    if (!inTauri) {
      showToast("AI 生图需在桌面端运行，你可以先点击「上传实拍/截图」。");
      return;
    }
    setGeneratingImg(true);
    const modeLabel = mode === "graphic-text" ? "手绘整图直出" : "手绘插画";
    showToast(`正在参考 Handraw「${activeHandrawStyle.id}」生成本页${modeLabel}…`);
    try {
      const res = await generateEditorialPageWithHandrawStyle({
        page: currentPage,
        deckTopic: deck.topic,
        pageIndex: activeIndex,
        styleId: activeHandrawStyle.id,
        layoutId: deck.handrawLayoutId,
        colorId: deck.handrawColorId,
        mode,
        onStatus: (s) => showToast(`${activeHandrawStyle.id} ${modeLabel}：${s}`),
      });
      updateCurrentPage({
        imagePath: res.imagePath,
        ...(mode === "graphic-text" ? { layout: "handraw-full" } : {}),
      });
      showToast(
        res.usedStyleRef
          ? `已参考 Handraw「${res.style.id}」样图生成本页${modeLabel}！`
          : `已按 Handraw「${res.style.id}」风格生成本页${modeLabel}！`,
      );
    } catch (err) {
      showToast(`生图未成功：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setGeneratingImg(false);
    }
  };

  const handleBatchGenerateHandrawForDeck = async (mode: EditorialHandrawMode) => {
    if (batchImgProgress) {
      batchAbortRef.current?.abort();
      batchAbortRef.current = null;
      setBatchImgProgress(null);
      showToast("已停止全套配图。");
      return;
    }
    if (!inTauri) {
      showToast("批量生图需在桌面端运行。");
      return;
    }
    const ctrl = new AbortController();
    batchAbortRef.current = ctrl;
    const total = deck.pages.length;
    setBatchImgProgress({ done: 0, total });
    const modeLabel = mode === "graphic-text" ? "手绘整图" : "手绘插画";
    let okCount = 0;

    try {
      for (let i = 0; i < total; i += 1) {
        if (ctrl.signal.aborted) break;
        const targetPage = deck.pages[i];
        setActiveIndex(i);
        setBatchImgProgress({ done: i, total });
        showToast(`正在按 Handraw「${activeHandrawStyle.id}」绘制第 ${i + 1}/${total} 页${modeLabel}…`);
        try {
          const res = await generateEditorialPageWithHandrawStyle({
            page: targetPage,
            deckTopic: deck.topic,
            pageIndex: i,
            styleId: activeHandrawStyle.id,
            layoutId: deck.handrawLayoutId,
            colorId: deck.handrawColorId,
            mode,
            signal: ctrl.signal,
          });
          okCount += 1;
          updateDeck((prev) => ({
            ...prev,
            pages: prev.pages.map((p) =>
              p.id === targetPage.id
                ? {
                    ...p,
                    imagePath: res.imagePath,
                    ...(mode === "graphic-text" ? { layout: "handraw-full" } : {}),
                  }
                : p,
            ),
          }));
        } catch (err) {
          if (ctrl.signal.aborted) break;
          showToast(`第 ${i + 1} 页跳过：${err instanceof Error ? err.message : "生图失败"}`);
        }
      }
      if (!ctrl.signal.aborted) {
        showToast(`已完成 ${okCount}/${total} 页 Handraw「${activeHandrawStyle.id}」${modeLabel}！可直接点「导出高清套图」。`);
      }
    } finally {
      batchAbortRef.current = null;
      setBatchImgProgress(null);
    }
  };

  const handleAddPage = () => {
    const newPage = createBlankEditorialPage("checklist", deck.pages.length + 1);
    updateDeck((prev) => ({ ...prev, pages: [...prev.pages, newPage] }));
    setActiveIndex(deck.pages.length);
  };

  const handleMovePage = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= deck.pages.length) return;
    updateDeck((prev) => {
      const next = [...prev.pages];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return { ...prev, pages: next };
    });
    setActiveIndex(target);
  };

  const handleDeletePage = (idx: number) => {
    if (deck.pages.length <= 1) return;
    updateDeck((prev) => ({
      ...prev,
      pages: prev.pages.filter((_, i) => i !== idx),
    }));
    setActiveIndex((prev) => Math.max(0, Math.min(prev, deck.pages.length - 2)));
  };

  const handleExportAll = async () => {
    if (exporting) return;
    setExporting(true);
    showToast(`正在高清渲染 ${deck.pages.length} 张 1080×1440 PNG…`);
    try {
      const res = await exportEditorialDeckToPngs(deck);
      const updatedDeck: EditorialDeck = {
        ...deck,
        lastExportDir: res.folderPath,
        lastExportedFiles: res.filePaths,
        updatedAt: Date.now(),
      };
      setDeck(updatedDeck);
      const saved = await saveEditorialDeck(updatedDeck);
      setSavedDecks(saved);
      onDecksChangedRef.current?.();
      showToast(
        res.folderPath
          ? `已导出 ${res.filePaths.length} 张高清 PNG 至 ${res.folderPath}`
          : `已下载全部 ${res.filePaths.length} 张高清 PNG`,
      );
      if (inTauri && res.filePaths[0]) {
        void revealVideo(res.filePaths[0]).catch(() => {});
      }
    } catch (err) {
      showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const handleCopyXhsPost = async () => {
    const tags = deck.postTags.map((t) => `#${t.replace(/^#/, "")}`).join(" ");
    const full = `${deck.postTitle}\n\n${deck.postBody}\n\n${tags}`.trim();
    try {
      await navigator.clipboard.writeText(full);
      setCopiedCopy(true);
      setTimeout(() => setCopiedCopy(false), 1800);
      showToast("已复制小红书标题 + 正文 + 标签。");
    } catch {
      showToast("请手动全选复制文本框内容。");
    }
  };

  const handleCopyWechatRichText = async () => {
    try {
      const mode = await copyWechatRichTextToClipboard(
        wechatRichText.html,
        wechatRichText.plainText,
      );
      setCopiedWechatRich(true);
      setTimeout(() => setCopiedWechatRich(false), 2000);
      showToast(
        mode === "plain-fallback"
          ? "已复制公众号纯文本（当前环境不支持 HTML 剪贴板）。"
          : "已复制公众号杂志富文本，切到微信公众平台编辑器 Ctrl+V 即可保留完整排版。",
      );
    } catch {
      showToast("复制失败，请稍后重试。");
    }
  };

  const handleSendWechatToBrowser = async () => {
    if (!onSendToBrowser) return;
    await copyWechatRichTextToClipboard(wechatRichText.html, wechatRichText.plainText).catch(() => {});
    const coverFiles = await exportWechatCoverPairToPngs({
      deck,
      shortTitleOverride: wechatShortTitle || undefined,
    })
      .then((r) => r.filePaths.filter((p): p is string => Boolean(p)))
      .catch(() => [] as string[]);
    let cardFiles = (deck.lastExportedFiles ?? []).filter((p): p is string => Boolean(p));
    if (cardFiles.length === 0) {
      const cardRes = await exportEditorialDeckToPngs(deck).catch(() => ({ filePaths: [] as string[] }));
      cardFiles = cardRes.filePaths.filter((p): p is string => Boolean(p));
    }
    // 21:9 封面置顶，便于单图封面框优先取头条图；全部套图一并挂载供「图片/文字」或正文图片上传使用
    const allFiles = [...new Set([...(coverFiles.slice(0, 1)), ...cardFiles, ...coverFiles.slice(1)])];
    onSendToBrowser({
      targetUrl: "https://mp.weixin.qq.com/",
      title: deck.postTitle || deck.topic,
      body: wechatRichText.plainText,
      files: allFiles,
      goal: `在微信公众号后台新建草稿并完成传图与填文（已挂载 ${allFiles.length} 张封面与套图 PNG，带样式富文本已同步复制到剪贴板）：优先点「图片/文字」一次上传多张套图，或在「文章」页先填标题正文再点开封面/本地上传控件完成 upload_files（严禁跳过传图，请人工核对后再发布）`,
      autoRun: false,
      sourceLabel: "图文工坊 · 微信公众号排版与双封面",
      openTab: "agent",
      nonce: crypto.randomUUID(),
    });
  };

  const handleConvertToNleVideo = async () => {
    if (!onSendToNleProject || convertingVideo) return;
    setConvertingVideo(true);
    try {
      let files =
        deck.lastExportedFiles && deck.lastExportedFiles.length >= deck.pages.length
          ? deck.lastExportedFiles
          : [];
      if (files.length === 0) {
        const res = await exportEditorialDeckToPngs(deck);
        files = res.filePaths.filter((p): p is string => Boolean(p));
        if (files.length > 0) {
          const updatedDeck: EditorialDeck = {
            ...deck,
            lastExportDir: res.folderPath,
            lastExportedFiles: files,
            updatedAt: Date.now(),
          };
          setDeck(updatedDeck);
          const saved = await saveEditorialDeck(updatedDeck);
          setSavedDecks(saved);
          onDecksChangedRef.current?.();
        }
      }
      if (!inTauri || files.length === 0) {
        showToast("「转为多轨视频」需要在云章桌面端导出卡片 PNG 后导入剪辑时间线。");
        return;
      }
      showToast("正在为图文卡片自动合成逐页配音与字幕…");
      const { project, warnings } = await buildNleProjectFromEditorialDeck(deck, files, {
        withVoiceover: true,
        ratio: "9:16",
        subtitlePreset: "editorial",
      });
      project.sourceWorkKey = `editorial:${deck.id}`;
      project.sourceProjectId = deck.id;
      if (warnings.length > 0) {
        showToast(warnings[0]);
      }
      onSendToNleProject(project);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "图文转多轨视频失败");
    } finally {
      setConvertingVideo(false);
    }
  };

  const handleSendToPublish = async () => {
    if (!onSendToBrowser) return;
    let files = deck.lastExportedFiles ?? [];
    if (files.length === 0) {
      const res = await exportEditorialDeckToPngs(deck);
      files = res.filePaths;
    }
    onSendToBrowser({
      targetUrl: "https://creator.xiaohongshu.com/publish/publish",
      title: deck.postTitle,
      body: `${deck.postBody}\n\n${deck.postTags.map((t) => `#${t.replace(/^#/, "")}`).join(" ")}`.trim(),
      files,
      goal: "将高颜值图文套图与正文填入当前打开平台的草稿箱（请人工核对后再发布）",
      autoRun: false,
      sourceLabel: "图文工坊 · 高清套图",
      openTab: "agent",
      nonce: crypto.randomUUID(),
    });
  };

  if (!active) return null;

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[#F5F2EC] text-[#17191D]">
      {/* 顶部极简工具栏（单行 56px，零技术术语，1280/1440px 零拥挤裁剪） */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[#E5E1D8] bg-white px-3.5">
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setOpenDrawer((d) => (d === "new" ? "none" : "new"))}
            className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[12.5px] font-semibold transition-colors ${
              openDrawer === "new"
                ? "bg-[#17191D] text-white"
                : "bg-[#FFF0E8] text-[#D95525] hover:bg-[#FFE4D6]"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0" />
            <span>新建构思</span>
          </button>

          <button
            type="button"
            onClick={() => setOpenDrawer((d) => (d === "decks" ? "none" : "decks"))}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 text-[12px] font-medium text-[#383E4A] hover:border-[#17191D]"
          >
            <FolderOpen className="h-3.5 w-3.5 shrink-0" />
            <span>我的图文 ({savedDecks.length})</span>
          </button>

          <input
            value={deck.authorMark}
            onChange={(e) => updateDeck((p) => ({ ...p, authorMark: e.target.value }))}
            aria-label="底部署名"
            title="每张卡片右下角署名"
            className="hidden h-8 w-24 rounded-lg border border-transparent bg-transparent px-2 text-[12px] text-[#777B83] outline-none hover:border-[#E5E2DB] focus:border-[#17191D] focus:bg-white focus:text-[#17191D] 2xl:block"
          />
        </div>

        {/* 中央：8 套杂志/瑞士大师配色一键换装（共享 layoutId 滑动选环） */}
        <div className="flex shrink-0 items-center gap-1 rounded-full border border-black/[0.07] bg-[#F6F4EF] px-2 py-1">
          <span className="mr-0.5 hidden whitespace-nowrap text-[11px] font-medium text-[#777B83] 2xl:inline">主题</span>
          {EDITORIAL_THEMES.map((t) => {
            const selected = deck.themeId === t.id;
            return (
              <button
                key={t.id}
                type="button"
                title={`${t.name}（${t.mode === "swiss" ? "瑞士风" : "杂志纸墨"}）`}
                onClick={() => updateDeck((p) => ({ ...p, themeId: t.id }))}
                className={`tactile-press group relative flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 ${
                  selected ? "text-white" : "hover:bg-black/[0.05]"
                }`}
              >
                {selected && (
                  <motion.span
                    layoutId="editorial-theme-pill"
                    transition={TACTILE_SPRING}
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-full bg-[#17191D] shadow-xs"
                  />
                )}
                <span
                  className="relative z-10 h-3.5 w-3.5 shrink-0 rounded-full border border-black/15"
                  style={{ backgroundColor: t.swatch }}
                />
                {selected && (
                  <span className="relative z-10 hidden pr-1 text-[10.5px] font-medium 2xl:inline">
                    {t.name}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 右侧：画风配图 + 文案 + 导出 + 备用短视频入口 */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setOpenDrawer((d) => (d === "handraw" ? "none" : "handraw"))}
            title="从云章 Handraw 百套手绘样图库选择参考画风"
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
              openDrawer === "handraw"
                ? "border-[#17191D] bg-[#17191D] text-white"
                : "border-[#E5E2DB] bg-[#FAF8F4] text-[#17191D] hover:border-[#17191D]"
            }`}
          >
            <img
              src={handrawImageSrc(activeHandrawStyle.image)}
              alt={activeHandrawStyle.id}
              className="h-4 w-4 rounded-sm object-cover ring-1 ring-black/15"
            />
            <span className="hidden xl:inline">画风 {activeHandrawStyle.id}</span>
          </button>

          <button
            type="button"
            onClick={() => { void handleBatchGenerateHandrawForDeck("illustration"); }}
            title="以当前 Handraw 画风样图为参考，为整套 6 页批量生成统一手绘插画"
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
              batchImgProgress
                ? "border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100"
                : "border-[#FFD9C7] bg-[#FFF8F4] text-[#D95525] hover:bg-[#FFF0E8]"
            }`}
          >
            {batchImgProgress ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Palette className="h-3.5 w-3.5" />}
            <span>
              {batchImgProgress
                ? `停止配图 (${batchImgProgress.done}/${batchImgProgress.total})`
                : "全套画风配图"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setOpenDrawer((d) => (d === "copy" ? "none" : "copy"))}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors ${
              openDrawer === "copy"
                ? "border-[#17191D] bg-[#17191D] text-white"
                : "border-[#E5E2DB] bg-white text-[#17191D] hover:bg-[#FAF8F4]"
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>发布与双封面</span>
          </button>

          <button
            type="button"
            disabled={exporting}
            onClick={() => { void handleExportAll(); }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#17191D] px-3.5 text-[12px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            <span>{exporting ? "导出中…" : "导出高清套图"}</span>
          </button>

          {onSendToNleProject && (
            <button
              type="button"
              disabled={convertingVideo}
              onClick={() => { void handleConvertToNleVideo(); }}
              title="将当前图文卡片 PNG 自动配音并转为 4 轨可编辑视频工程"
              className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#FF7545] px-3 text-[12px] font-semibold text-white shadow-xs hover:opacity-92 disabled:opacity-50"
            >
              {convertingVideo ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Clapperboard className="h-3.5 w-3.5" />
              )}
              <span>{convertingVideo ? "转视频中…" : "转为多轨视频"}</span>
            </button>
          )}

          {onSwitchToLegacyVideo && (
            <button
              type="button"
              onClick={onSwitchToLegacyVideo}
              title="切换到旧版短视频分镜工坊"
              className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[11px] text-[#8C93A4] hover:bg-[#F3F1EC] hover:text-[#17191D]"
            >
              <Video className="h-3.5 w-3.5" />
              <span className="hidden 2xl:inline">短视频</span>
            </button>
          )}
        </div>
      </header>

      {/* 可折叠抽屉 1：新建构思（先定 3 个切入角，拍板后再出图） */}
      <AnimatePresence mode="wait">
      {openDrawer === "new" && (
        <motion.section
          key="drawer-new"
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={TOP_DRAWER_TRANSITION}
          className="shrink-0 border-b border-black/[0.07] bg-white px-6 py-4 shadow-[0_8px_24px_-12px_rgba(17,19,24,0.08)]"
        >
          <div className="mx-auto max-w-5xl">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-[14px] font-bold text-[#17191D]">第一步：先定角度，再出 6 页杂志图文</h2>
                <p className="text-[11.5px] text-[#777B83]">
                  输入主题（或粘贴参考笔记/素材），AI 先核查事实并给出 3 个不同角度让你挑选
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpenDrawer("none")}
                className="rounded-lg p-1 text-[#8C93A4] hover:bg-[#F3F1EC] hover:text-[#17191D]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              <input
                value={ideaInput}
                onChange={(e) => setIdeaInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleProposeAngles();
                  }
                }}
                placeholder="输入主题，如：35岁转行做一人公司的真实账本 / 为什么你的小红书没人收藏…"
                className="h-10 min-w-[260px] flex-1 rounded-xl border border-[#DFDBD2] bg-[#FAF8F4] px-3.5 text-[13px] outline-none focus:border-[#17191D] focus:bg-white"
              />
              <button
                type="button"
                disabled={researchingOnly || !ideaInput.trim()}
                onClick={() => { void handleResearchOnly(); }}
                className="tactile-press inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#DFDBD2] bg-white px-3.5 text-[12.5px] font-medium text-[#17191D] hover:bg-[#FAF8F4] disabled:opacity-45"
                title="先联网核查公开报道与正文事实，查看可采信来源"
              >
                {researchingOnly ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5 text-[#315D93]" />}
                <span>{researchingOnly ? "查证中…" : "先查资料"}</span>
              </button>
              <button
                type="button"
                disabled={proposingAngles || !ideaInput.trim()}
                onClick={() => { void handleProposeAngles(); }}
                className="tactile-press inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#17191D] px-4 text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-45"
              >
                {proposingAngles ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4 text-[#FF7545]" />}
                <span>{proposingAngles ? "正在构思 3 个角度…" : "构思 3 个切入角"}</span>
              </button>
            </div>

            {researchItems.length > 0 && (
              <div className="mt-2.5 rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] p-2.5">
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[#17191D]">
                    已查证参考信源（{researchItems.length} 条 · 写作时严格约束只用其中事实）
                  </span>
                  <button
                    type="button"
                    onClick={() => { void handleResearchOnly(); }}
                    disabled={researchingOnly}
                    className="inline-flex items-center gap-1 text-[#315D93] hover:underline"
                  >
                    <RefreshCw className={`h-3 w-3 ${researchingOnly ? "animate-spin" : ""}`} />
                    重查
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
                  {researchItems.slice(0, 4).map((item, i) => (
                    <div key={`${item.title}-${i}`} className="flex flex-col justify-between rounded-lg border border-[#ECE8E0] bg-white px-2.5 py-1.5 text-[11px]">
                      <div className="line-clamp-1 font-medium text-[#17191D]" title={item.title}>
                        [{i + 1}] {item.title}
                      </div>
                      {item.snippet && (
                        <div className="mt-0.5 line-clamp-2 text-[10.5px] text-[#616672]">{item.snippet}</div>
                      )}
                      <div className="mt-1 flex items-center justify-between text-[10px] text-[#8C93A4]">
                        <span>{item.source || "公开信源"}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setExtraMaterial((prev) =>
                              prev.includes(item.title)
                                ? prev
                                : `${prev ? `${prev}\n` : ""}参考[${i + 1}] ${item.title}：${item.snippet}`.trim(),
                            )
                          }
                          className="font-medium text-[#D95525] hover:underline"
                        >
                          + 固定到补充素材
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <textarea
              rows={2}
              value={extraMaterial}
              onChange={(e) => setExtraMaterial(e.target.value)}
              placeholder="可选：粘贴你自己的真实经历、产品卖点或参考资料（有真实细节会更像大V写的）"
              className="mt-2 w-full rounded-xl border border-[#ECE8E0] bg-[#FAF8F4] px-3 py-2 text-[12px] outline-none focus:border-[#17191D] focus:bg-white"
            />

            {/* 频道人设宪法 + 运营复盘战绩双引擎条 */}
            <div className="mt-2 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EFECE5] bg-[#FAF8F4] px-3 py-2 text-[11.5px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-[#17191D] px-2 py-0.5 text-[10.5px] font-semibold text-white">
                    频道人设
                  </span>
                  <span className="font-medium text-[#17191D]">{channelRules.name}</span>
                  <span className="hidden text-[#777B83] md:inline">
                    · {channelRules.tone.slice(0, 26)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {BUILTIN_CHANNEL_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        const saved = saveChannelRules(preset);
                        setChannelRules(saved);
                        showToast(`已切换频道人设：${saved.name}`);
                      }}
                      className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium transition ${
                        channelRules.id === preset.id
                          ? "bg-[#17191D] text-white"
                          : "border border-[#E5E2DB] bg-white text-[#525866] hover:border-[#17191D]"
                      }`}
                    >
                      {preset.name.split("·")[0].trim()}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setEditingChannelRules((v) => !v)}
                    className="rounded-full border border-[#E5E2DB] bg-white px-2.5 py-0.5 text-[10.5px] font-medium text-[#D95525] hover:border-[#FF7545]"
                  >
                    {editingChannelRules ? "收起人设" : "自定义人设"}
                  </button>
                </div>
              </div>

              {editingChannelRules && (
                <div className="grid grid-cols-1 gap-2 rounded-xl border border-[#E5E2DB] bg-white p-3 text-[11.5px] sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[#525866]">频道定位名</span>
                    <input
                      value={channelRules.name}
                      onChange={(e) =>
                        setChannelRules((prev) =>
                          saveChannelRules({ ...prev, id: "custom", name: e.target.value }),
                        )
                      }
                      className="h-8 w-full rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 text-[12px]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[#525866]">目标读者</span>
                    <input
                      value={channelRules.audience}
                      onChange={(e) =>
                        setChannelRules((prev) =>
                          saveChannelRules({ ...prev, id: "custom", audience: e.target.value }),
                        )
                      }
                      className="h-8 w-full rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 text-[12px]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[#525866]">文风口吻</span>
                    <input
                      value={channelRules.tone}
                      onChange={(e) =>
                        setChannelRules((prev) =>
                          saveChannelRules({ ...prev, id: "custom", tone: e.target.value }),
                        )
                      }
                      className="h-8 w-full rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 text-[12px]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] font-medium text-[#525866]">禁用词（空格或顿号分隔）</span>
                    <input
                      value={channelRules.forbiddenWords.join("、")}
                      onChange={(e) =>
                        setChannelRules((prev) =>
                          saveChannelRules({
                            ...prev,
                            id: "custom",
                            forbiddenWords: e.target.value
                              .split(/[\s,，、]+/)
                              .map((w) => w.trim())
                              .filter(Boolean),
                          }),
                        )
                      }
                      className="h-8 w-full rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 text-[12px]"
                    />
                  </label>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#EFECE5] bg-[#FAF8F4] px-3 py-2 text-[11.5px]">
              {opsDiagnostics.totalRecords > 0 ? (
                <>
                  <label className="flex cursor-pointer items-center gap-2 text-[#17191D]">
                    <input
                      type="checkbox"
                      checked={useOpsFeedback}
                      onChange={(e) => setUseOpsFeedback(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[#17191D]"
                    />
                    <span className="font-medium">
                      参考本账号 {opsDiagnostics.totalRecords} 篇真实运营数据（公众号 {opsDiagnostics.wechat.count} · 小红书 {opsDiagnostics.xhs.count}）
                    </span>
                  </label>
                  <div className="flex flex-wrap items-center gap-2 text-[#616672]">
                    {opsDiagnostics.keyTakeaways[0] && (
                      <span className="truncate max-w-[340px]" title={opsDiagnostics.keyTakeaways.join("；")}>
                        {opsDiagnostics.keyTakeaways[0]}
                      </span>
                    )}
                    {opsDiagnostics.topStyles[0] && getStyleResource(opsDiagnostics.topStyles[0].handrawStyleId) && (
                      <button
                        type="button"
                        onClick={() => {
                          const sid = opsDiagnostics.topStyles[0].handrawStyleId;
                          updateDeck((p) => ({ ...p, handrawStyleId: sid }));
                          showToast(`已切换为历史高表现画风 ${sid}`);
                        }}
                        className="rounded-full bg-[#FFF0E8] px-2.5 py-0.5 text-[11px] font-medium text-[#C84A1E] hover:bg-[#FFE3D4]"
                      >
                        套用高表现画风 {opsDiagnostics.topStyles[0].handrawStyleId}
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <span className="text-[#777B83]">
                  尚无运营复盘数据 · 去「03 作品资产 → 运营复盘」或「04 平台发布」点「AI 一键同步」后，构思与配图将自动参考你的真实战绩
                </span>
              )}
              </div>
            </div>

            {angles.length > 0 && (
              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
                {angles.map((angle) => (
                  <button
                    key={angle.id}
                    type="button"
                    disabled={buildingDeck}
                    onClick={() => { void handlePickAngle(angle); }}
                    className="group flex flex-col justify-between rounded-2xl border border-[#E5E2DB] bg-[#FAF8F4] p-3.5 text-left transition-all hover:border-[#17191D] hover:bg-white hover:shadow-sm disabled:opacity-50"
                  >
                    <div>
                      <span className="inline-block rounded-full bg-white px-2 py-0.5 text-[10.5px] font-semibold text-[#D95525] ring-1 ring-[#FFD9C7]">
                        {angle.tag}
                      </span>
                      <div className="mt-2 whitespace-pre-line text-[14px] font-bold leading-snug text-[#17191D]">
                        {angle.coverTitle}
                      </div>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-[#525866]">{angle.hook}</p>
                    </div>
                    <div className="mt-3 flex items-center justify-between border-t border-[#ECE8E0] pt-2 text-[11px] font-semibold text-[#17191D]">
                      <span>{buildingDeck ? "正在生成 6 页…" : "选这个角度生成 6 页"}</span>
                      <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </motion.section>
      )}

      {/* 可折叠抽屉 2：我的图文列表 */}
      {openDrawer === "decks" && (
        <motion.section
          key="drawer-decks"
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={TOP_DRAWER_TRANSITION}
          className="shrink-0 border-b border-black/[0.07] bg-white px-6 py-3.5 shadow-[0_8px_24px_-12px_rgba(17,19,24,0.08)]"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[13px] font-bold">已保存的图文套图（点击恢复编辑）</span>
            <button type="button" onClick={() => setOpenDrawer("none")} className="text-[#8C93A4] hover:text-[#17191D]">
              <X className="h-4 w-4" />
            </button>
          </div>
          {savedDecks.length === 0 ? (
            <p className="text-[12px] text-[#777B83]">暂无已保存记录，修改任意内容后会自动保存。</p>
          ) : (
            <div className="flex gap-2.5 overflow-x-auto pb-1">
              {savedDecks.map((item) => (
                <div
                  key={item.id}
                  onClick={() => {
                    dirtyRef.current = false;
                    setDeck(item);
                    setActiveIndex(0);
                    setOpenDrawer("none");
                  }}
                  className={`flex w-56 shrink-0 cursor-pointer flex-col justify-between rounded-xl border p-2.5 transition-colors ${
                    item.id === deck.id
                      ? "border-[#17191D] bg-[#FAF8F4]"
                      : "border-[#E5E2DB] bg-white hover:border-[#9AA0AC]"
                  }`}
                >
                  <div>
                    <div className="line-clamp-1 text-[12.5px] font-semibold">{item.postTitle || item.topic}</div>
                    <div className="mt-0.5 text-[11px] text-[#777B83]">
                      {item.pages.length} 页 · {EDITORIAL_THEMES.find((t) => t.id === item.themeId)?.name}
                    </div>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[10.5px] text-[#8C93A4]">
                    <span>{new Date(item.updatedAt).toLocaleDateString()}</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteEditorialDeck(item.id).then((next) => {
                          setSavedDecks(next);
                          onDecksChangedRef.current?.();
                        });
                      }}
                      className="rounded p-0.5 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </motion.section>
      )}

      {/* 可折叠抽屉 3：发布与双封面（小红书防封核验发布 + 公众号 21:9 / 1:1 配套双封面） */}
      {openDrawer === "copy" && (
        <motion.section
          key="drawer-copy"
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={TOP_DRAWER_TRANSITION}
          className="shrink-0 border-b border-black/[0.07] bg-white px-6 py-4 shadow-[0_8px_24px_-12px_rgba(17,19,24,0.08)]"
        >
          <div className="mx-auto max-w-5xl space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-[12px] bg-[#F4F2EC] p-1 text-[12px]">
                <button
                  type="button"
                  onClick={() => setCopyTab("xhs")}
                  className={`tactile-press relative rounded-[9px] px-3 py-1 font-semibold ${
                    copyTab === "xhs" ? "text-white" : "text-[#525866] hover:text-[#17191D]"
                  }`}
                >
                  {copyTab === "xhs" && (
                    <motion.span
                      layoutId="editorial-copy-tab"
                      transition={TACTILE_SPRING}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 rounded-[9px] bg-[#17191D] shadow-xs"
                    />
                  )}
                  <span className="relative z-10">小红书文案与发布</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCopyTab("wechat")}
                  className={`tactile-press relative rounded-[9px] px-3 py-1 font-semibold ${
                    copyTab === "wechat" ? "text-white" : "text-[#525866] hover:text-[#17191D]"
                  }`}
                >
                  {copyTab === "wechat" && (
                    <motion.span
                      layoutId="editorial-copy-tab"
                      transition={TACTILE_SPRING}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 rounded-[9px] bg-[#17191D] shadow-xs"
                    />
                  )}
                  <span className="relative z-10">微信公众号 · 排版与双封面</span>
                </button>
              </div>
              <button type="button" onClick={() => setOpenDrawer("none")} className="tactile-press rounded-lg p-1 text-[#8C93A4] hover:bg-[#F3F1EC] hover:text-[#17191D]">
                <X className="h-4 w-4" />
              </button>
            </div>

            {copyTab === "xhs" ? (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {postComplianceHits.length === 0 ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        未检出平台限流/违禁词
                      </span>
                    ) : (
                      <>
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          命中 {postComplianceHits.length} 处限流风险词（{postComplianceHits.slice(0, 3).map((h) => h.word).join("、")}）
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            updateDeck((p) => fixEditorialPostCompliance(p));
                            showToast("已一键将风险词替换为安全表达。");
                          }}
                          className="rounded-lg bg-rose-600 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-rose-700"
                        >
                          一键安全替换
                        </button>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={desloppingDeck}
                      onClick={() => { void handleDeslopDeck(); }}
                      className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#FF7545]/40 bg-[#FFF5F0] px-3 text-[12px] font-medium text-[#C84A20] hover:bg-[#FFE9DF] disabled:opacity-45"
                      title="调用 160 去 AI 味服务与 Humanizer 规则精修正文（保留真实数字）"
                    >
                      {desloppingDeck ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                      <span>{desloppingDeck ? "去AI味中…" : "160 / 去AI味精修"}</span>
                    </button>
                    {(editorialQuality.overallScore < 85 ||
                      factGrounding.ungroundedClaims.length > 0 ||
                      editorialQuality.flaggedWords.length > 0) && (
                      <button
                        type="button"
                        disabled={optimizingDeck}
                        onClick={() => { void handleOptimizeDeck(); }}
                        className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#17191D]/25 bg-[#17191D] px-3 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-45"
                        title="按四维扣分项与事实核验自动打回重写（最多 2 轮）"
                      >
                        {optimizingDeck ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-[#FF9D78]" />}
                        <span>{optimizingDeck ? "闭环重写中…" : "质检闭环重修"}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={proposingTitles}
                      onClick={() => { void handleProposeTitleVariants(); }}
                      className="tactile-press inline-flex h-8 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-white px-2.5 text-[12px] font-medium text-[#17191D] hover:border-[#17191D] disabled:opacity-45"
                      title="结合本账号 31 篇实测战绩生成 3 个高点击备选标题"
                    >
                      {proposingTitles ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-[#FF7545]" />}
                      <span>3 备选标题</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => { void handleCopyXhsPost(); }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-3 text-[12px] font-medium hover:border-[#17191D]"
                    >
                      {copiedCopy ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedCopy ? "已复制" : "一键复制全文"}</span>
                    </button>
                    {deck.lastExportedFiles?.[0] && inTauri && (
                      <button
                        type="button"
                        onClick={() => { void revealVideo(deck.lastExportedFiles![0]).catch(() => {}); }}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-white px-2.5 text-[12px] font-medium hover:border-[#17191D]"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        <span>打开套图目录</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void handleCopyXhsPost();
                        void browserApi
                          .openExternal("https://creator.xiaohongshu.com/publish/publish")
                          .catch(() => window.open("https://creator.xiaohongshu.com/publish/publish", "_blank"));
                        showToast("已复制文案并在系统浏览器打开小红书发布页（安全防封）。");
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FFD9C7] bg-[#FFF8F4] px-3 text-[12px] font-medium text-[#D95525] hover:bg-[#FFF0E8]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>系统浏览器发布</span>
                    </button>
                    {onSendToNleProject && (
                      <button
                        type="button"
                        disabled={convertingVideo}
                        onClick={() => { void handleConvertToNleVideo(); }}
                        className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#FF7545] px-3 text-[12px] font-semibold text-white hover:opacity-92 disabled:opacity-50"
                      >
                        {convertingVideo ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Clapperboard className="h-3.5 w-3.5" />
                        )}
                        <span>{convertingVideo ? "合成中…" : "转为多轨视频"}</span>
                      </button>
                    )}
                    {onSendToBrowser && (
                      <button
                        type="button"
                        onClick={() => { void handleSendToPublish(); }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#17191D] px-3 text-[12px] font-semibold text-white hover:opacity-90"
                      >
                        <Send className="h-3.5 w-3.5" />
                        <span>内置浏览器填草稿</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#ECE8E0] bg-[#FAF8F4] px-3 py-2 text-[11px]">
                    <span className="tabular-nums-strict rounded-md bg-[#17191D] px-2 py-0.5 font-mono font-bold text-white">
                      文案体检 {editorialQuality.grade} · {editorialQuality.overallScore}分
                    </span>
                    {editorialQuality.dimensions.map((d) => (
                      <span
                        key={d.id}
                        className={`tabular-nums-strict rounded-full px-2 py-0.5 font-medium ${
                          d.status === "good"
                            ? "bg-emerald-50 text-emerald-700"
                            : d.status === "warn"
                              ? "bg-amber-50 text-amber-800"
                              : "bg-rose-50 text-rose-700"
                        }`}
                      >
                        {d.label} {d.score}/{d.maxScore}
                      </span>
                    ))}
                    <span
                      title={titleAudit.issues.join("；") || "标题长度、前 15 字核心词锚点、句式健康"}
                      className={`rounded-full px-2 py-0.5 font-medium ${
                        titleAudit.passed
                          ? "bg-emerald-50 text-emerald-700"
                          : "bg-amber-50 text-amber-800"
                      }`}
                    >
                      {titleAudit.passed
                        ? "标题前15字锚点✓"
                        : `标题提示：${titleAudit.issues[0] ?? "建议优化"}`}
                    </span>
                    <span
                      className={`ml-auto text-[10.5px] ${
                        factGrounding.ungroundedClaims.length > 0 ? "text-amber-700 font-medium" : "text-[#616672]"
                      }`}
                    >
                      {factGrounding.note}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#ECE8E0] bg-white px-3 py-1.5 text-[11px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`tabular-nums-strict rounded-full px-2 py-0.5 font-semibold ${
                          crossPlatformSimilarity.needsRewrite
                            ? "bg-amber-50 text-amber-800"
                            : "bg-emerald-50 text-emerald-700"
                        }`}
                      >
                        公众号↔小红书重合度 {Math.round(crossPlatformSimilarity.maxSimilarity * 100)}%
                      </span>
                      <span className="text-[#616672]">{crossPlatformSimilarity.summary}</span>
                    </div>
                    <button
                      type="button"
                      disabled={rewritingOriginality}
                      onClick={() => { void handleRewriteOriginality(); }}
                      className="tactile-press inline-flex h-6 items-center gap-1 rounded-lg border border-[#FF7545]/40 bg-[#FFF8F4] px-2.5 text-[11px] font-semibold text-[#C84A20] hover:bg-[#FFEFE6] disabled:opacity-50"
                    >
                      {rewritingOriginality ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3" />
                      )}
                      <span>{rewritingOriginality ? "重构中…" : "防重差异化改写"}</span>
                    </button>
                  </div>
                </div>

                {titleVariants.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="font-medium text-[#777B83]">点击采用备选标题：</span>
                    {titleVariants.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => {
                          updateDeck((p) => ({ ...p, postTitle: t.slice(0, 22) }));
                          showToast(`已选用标题：${t}`);
                        }}
                        className="tactile-press rounded-full border border-[#FF7545]/35 bg-[#FFF6F2] px-2.5 py-0.5 font-medium text-[#C84A20] hover:bg-[#FFEBE2]"
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                )}

                {deslopDiff && (() => {
                  const diff = computeChineseTextDiff(deslopDiff.before, deslopDiff.after);
                  return (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[#DFDBD2] bg-[#FAF8F4] px-3 py-2 text-[11px] text-[#525866]">
                      <span>
                        ✨ {deslopDiff.engine} 改写完成：删 {diff.removedChars} 字 · 增{" "}
                        {diff.addedChars} 字
                        {diff.clearedCliches.length > 0
                          ? `（清套话：${diff.clearedCliches.join("、")}）`
                          : ""}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            updateDeck((p) => ({ ...p, postBody: deslopDiff.before }));
                            setDeslopDiff(null);
                            showToast("已撤销本次去 AI 味改写");
                          }}
                          className="font-medium text-[#C84A20] hover:underline"
                        >
                          恢复原稿
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeslopDiff(null)}
                          className="text-[#8C93A4] hover:text-[#17191D]"
                        >
                          收起
                        </button>
                      </div>
                    </div>
                  );
                })()}

                <div className="flex items-center gap-2">
                  <input
                    value={deck.postTitle}
                    onChange={(e) => updateDeck((p) => ({ ...p, postTitle: e.target.value }))}
                    placeholder="小红书标题（建议 20 字以内）"
                    className="h-9 flex-1 rounded-xl border border-[#E5E2DB] px-3 text-[13px] font-semibold outline-none focus:border-[#17191D]"
                  />
                  <span className={`text-[11px] font-mono ${deck.postTitle.length > 20 ? "text-rose-600" : "text-[#8C93A4]"}`}>
                    {deck.postTitle.length}/20
                  </span>
                </div>

                <textarea
                  rows={4}
                  value={deck.postBody}
                  onChange={(e) => updateDeck((p) => ({ ...p, postBody: e.target.value }))}
                  placeholder="小红书正文…"
                  className="w-full rounded-xl border border-[#E5E2DB] px-3 py-2 text-[12.5px] leading-relaxed outline-none focus:border-[#17191D]"
                />

                <input
                  value={deck.postTags.join(" ")}
                  onChange={(e) =>
                    updateDeck((p) => ({
                      ...p,
                      postTags: e.target.value
                        .split(/[\s,，#]+/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    }))
                  }
                  placeholder="话题标签（空格分隔）"
                  className="h-8 w-full rounded-lg border border-[#ECE8E0] bg-[#FAF8F4] px-3 text-[12px] text-[#525866] outline-none focus:border-[#17191D] focus:bg-white"
                />
              </div>
            ) : (
              <div className="space-y-3">
                {/* 1. 微信公众号一键杂志富文本排版复制 & 草稿联动 */}
                <div className="rounded-2xl border border-[#ECE8E0] bg-[#FAF8F4] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="tabular-nums-strict text-[12.5px] font-bold text-[#17191D]">
                        公众号杂志富文本（{wechatRichText.charCount} 字
                        {wechatRichText.footnoteCount > 0 ? ` · ${wechatRichText.footnoteCount} 条脚注` : ""}
                        · 100% 内联样式）
                      </span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[#525866]">
                        <input
                          type="checkbox"
                          checked={wechatIncludeImageHints}
                          onChange={(e) => setWechatIncludeImageHints(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[#17191D]"
                        />
                        含配图插位提示
                      </label>
                      <button
                        type="button"
                        onClick={() => setWechatShowPreview((v) => !v)}
                        className="tactile-press rounded-lg border border-[#E5E2DB] bg-white px-2.5 py-0.5 text-[11.5px] font-medium text-[#525866] hover:border-[#17191D] hover:text-[#17191D]"
                      >
                        {wechatShowPreview ? "收起排版预览" : "预览公众号排版"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowThemeLearner((v) => !v)}
                        className={`tactile-press inline-flex items-center gap-1 rounded-lg border px-2.5 py-0.5 text-[11.5px] font-medium ${
                          deck.wechatCustomTheme
                            ? "border-[#FF7545]/50 bg-[#FFF6F2] text-[#C84A20]"
                            : "border-[#E5E2DB] bg-white text-[#525866] hover:border-[#17191D] hover:text-[#17191D]"
                        }`}
                      >
                        <Palette className="h-3 w-3" />
                        <span>
                          {deck.wechatCustomTheme
                            ? `对标皮肤：${deck.wechatCustomTheme.name.slice(0, 10)}`
                            : "学习对标皮肤"}
                        </span>
                      </button>
                      {deck.wechatCustomTheme && (
                        <button
                          type="button"
                          onClick={() => {
                            updateDeck((p) => ({ ...p, wechatCustomTheme: null }));
                            showToast("已恢复内置杂志主题皮肤");
                          }}
                          title="恢复默认皮肤"
                          className="inline-flex items-center gap-0.5 text-[11px] text-[#777B83] hover:text-[#17191D]"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>恢复默认</span>
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => { void handleCopyWechatRichText(); }}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#17191D] px-3.5 text-[12px] font-semibold text-white hover:opacity-90"
                      >
                        {copiedWechatRich ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{copiedWechatRich ? "已复制富文本" : "一键复制公众号富文本"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void handleCopyWechatRichText();
                          void browserApi
                            .openExternal("https://mp.weixin.qq.com/")
                            .catch(() => window.open("https://mp.weixin.qq.com/", "_blank"));
                        }}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FFD9C7] bg-[#FFF8F4] px-3 text-[12px] font-medium text-[#D95525] hover:bg-[#FFF0E8]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>打开公众号后台</span>
                      </button>
                      {onSendToNleProject && (
                      <button
                        type="button"
                        disabled={convertingVideo}
                        onClick={() => { void handleConvertToNleVideo(); }}
                        className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#FF7545] px-3 text-[12px] font-semibold text-white hover:opacity-92 disabled:opacity-50"
                      >
                        {convertingVideo ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Clapperboard className="h-3.5 w-3.5" />
                        )}
                        <span>{convertingVideo ? "合成中…" : "转为多轨视频"}</span>
                      </button>
                    )}
                    {onSendToBrowser && (
                        <button
                          type="button"
                          onClick={() => { void handleSendWechatToBrowser(); }}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#E5E2DB] bg-white px-3 text-[12px] font-medium text-[#17191D] hover:border-[#17191D]"
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span>内置浏览器填草稿</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {showThemeLearner && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-[#DFDBD2] bg-white p-2.5">
                      <input
                        value={themeLearnerInput}
                        onChange={(e) => setThemeLearnerInput(e.target.value)}
                        placeholder="粘贴对标公众号文章链接（https://mp.weixin.qq.com/...）或整段文章 HTML 源码"
                        className="tactile-input h-8 min-w-[240px] flex-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 text-[12px] outline-none focus:border-[#17191D] focus:bg-white"
                      />
                      <button
                        type="button"
                        disabled={learningWechatTheme}
                        onClick={() => { void handleLearnWechatTheme(); }}
                        className="tactile-press inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#17191D] px-3 text-[12px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
                      >
                        {learningWechatTheme ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Palette className="h-3.5 w-3.5" />
                        )}
                        <span>{learningWechatTheme ? "学习中…" : "提取并应用皮肤"}</span>
                      </button>
                    </div>
                  )}

                  {wechatShowPreview && (
                    <div
                      className={`mt-3 rounded-xl border px-5 py-3 shadow-inner transition-colors duration-200 ${
                        wechatDarkPreview
                          ? "border-[#2D3036] bg-[#191919] text-[#E5E5E5]"
                          : "border-[#E5E2DB] bg-white text-[#17191D]"
                      }`}
                    >
                      <div className="mb-2 flex items-center justify-between border-b border-current/10 pb-2">
                        <span className="text-[11px] opacity-70">
                          {wechatDarkPreview
                            ? "模拟微信夜间模式预览（已清除硬编码 #fff 并注入 data-darkmode 属性）"
                            : "微信浅色阅读视图"}
                        </span>
                        <button
                          type="button"
                          onClick={() => setWechatDarkPreview((v) => !v)}
                          className={`tactile-press inline-flex items-center gap-1 rounded-lg border px-2.5 py-0.5 text-[11px] font-medium ${
                            wechatDarkPreview
                              ? "border-white/20 bg-[#26282E] text-white"
                              : "border-[#E5E2DB] bg-[#FAF8F4] text-[#525866] hover:text-[#17191D]"
                          }`}
                        >
                          {wechatDarkPreview ? (
                            <Sun className="h-3 w-3 text-amber-400" />
                          ) : (
                            <Moon className="h-3 w-3" />
                          )}
                          <span>{wechatDarkPreview ? "切回浅色模式" : "模拟微信夜间模式"}</span>
                        </button>
                      </div>
                      <div className="max-h-[260px] overflow-y-auto">
                        <div
                          className={`mx-auto max-w-[540px] ${
                            wechatDarkPreview
                              ? "[&_*]:!text-[#E2E2E2] [&_blockquote]:!bg-[#23262B] [&_h1]:!text-[#F5F5F5] [&_h2]:!text-[#F5F5F5] [&_section]:!bg-transparent"
                              : ""
                          }`}
                          dangerouslySetInnerHTML={{ __html: wechatRichText.html }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* 2. 微信公众号 21:9 头条封面 + 1:1 分享方图 */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] text-[#525866]">1:1 分享方图短标题（≤12字）：</span>
                    <input
                      value={wechatShortTitle}
                      onChange={(e) => setWechatShortTitle(e.target.value)}
                      placeholder="大字短标题"
                      className="h-8 w-56 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 text-[12.5px] font-semibold outline-none focus:border-[#17191D] focus:bg-white"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={exportingWechat}
                    onClick={() => { void handleExportWechatCovers(); }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#17191D] bg-white px-3.5 text-[12px] font-semibold text-[#17191D] hover:bg-[#17191D] hover:text-white disabled:opacity-45"
                  >
                    {exportingWechat ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    <span>导出 21:9 + 1:1 双封面 PNG</span>
                  </button>
                </div>

                {wechatPreview && (
                  <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-[#ECE8E0] bg-[#FAF8F4] p-3">
                    <div className="min-w-[260px] flex-1">
                      <div className="mb-1 text-[11px] font-medium text-[#777B83]">
                        2.35:1 头条主封面（1175×500 · 自动嵌入封面主视觉）
                      </div>
                      <img
                        src={wechatPreview.wideDataUrl}
                        alt="公众号 21:9 主封面"
                        className="w-full rounded-lg border border-[#E5E2DB] shadow-xs"
                      />
                    </div>
                    <div className="w-[180px] shrink-0">
                      <div className="mb-1 text-[11px] font-medium text-[#777B83]">
                        1:1 分享方图（900×900）
                      </div>
                      <img
                        src={wechatPreview.squareDataUrl}
                        alt="公众号 1:1 方形封面"
                        className="h-[180px] w-[180px] rounded-lg border border-[#E5E2DB] shadow-xs"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </motion.section>
      )}
      </AnimatePresence>

      {/* 可折叠抽屉 4：全量 Handraw 样式库（372 画风 + 170 图型 + 36 配色） */}
      <AnimatePresence>
      {openDrawer === "handraw" && (
        <HandrawStyleGalleryDrawer
          key="drawer-handraw"
          activeStyleId={activeHandrawStyle.id}
          activeLayoutId={deck.handrawLayoutId}
          activeColorId={deck.handrawColorId}
          onSelectStyle={(styleId, label) => {
            updateDeck((p) => ({ ...p, handrawStyleId: styleId }));
            showToast(`已切换参考画风：${label}`);
          }}
          onSelectLayout={(layoutId, label) => {
            updateDeck((p) => ({ ...p, handrawLayoutId: layoutId }));
            showToast(`已切换图型版式：${label}`);
          }}
          onSelectColor={(colorId, label) => {
            updateDeck((p) => ({ ...p, handrawColorId: colorId }));
            showToast(`已切换主题配色：${label}`);
          }}
          onFavoritesChanged={(ids) => {
            setFavStyleIds(ids);
            showToast(ids.length > 0 ? `已收藏 ${ids.length} 套招牌画风，自动置顶到右侧快捷栏。` : "已清空收藏画风。");
          }}
          onBatchFullGraphicText={() => {
            setOpenDrawer("none");
            void handleBatchGenerateHandrawForDeck("graphic-text");
          }}
          onClose={() => setOpenDrawer("none")}
        />
      )}
      </AnimatePresence>

      {/* 核心 3 栏所见即所得作品区 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左栏：页面缩略轨（Keynote / Figma 风格） */}
        <aside className="flex w-[164px] shrink-0 flex-col border-r border-[#E5E1D8] bg-white">
          <div className="flex-1 space-y-3 overflow-y-auto p-3">
            {deck.pages.map((p, idx) => {
              const isCurrent = idx === activeIndex;
              return (
                <div
                  key={p.id}
                  onClick={() => setActiveIndex(idx)}
                  className={`tactile-press group relative cursor-pointer rounded-xl p-1.5 ${
                    isCurrent ? "" : "hover:bg-[#FAF8F4]"
                  }`}
                >
                  {isCurrent && (
                    <motion.span
                      layoutId="editorial-page-frame"
                      transition={TACTILE_SPRING}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 rounded-xl bg-[#17191D]/[0.05] ring-2 ring-[#17191D]"
                    />
                  )}
                  <div className="relative z-10 mb-1 flex items-center justify-between text-[10.5px]">
                    <span className="tabular-nums-strict font-mono font-bold text-[#17191D]">
                      {String(idx + 1).padStart(2, "0")} · {EDITORIAL_LAYOUTS.find((l) => l.id === p.layout)?.label}
                    </span>
                    <div className="hidden items-center gap-0.5 group-hover:flex">
                      {idx > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMovePage(idx, -1);
                          }}
                          className="rounded p-0.5 hover:bg-white"
                          title="上移"
                        >
                          <ArrowUp className="h-2.5 w-2.5" />
                        </button>
                      )}
                      {idx < deck.pages.length - 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMovePage(idx, 1);
                          }}
                          className="rounded p-0.5 hover:bg-white"
                          title="下移"
                        >
                          <ArrowDown className="h-2.5 w-2.5" />
                        </button>
                      )}
                      {deck.pages.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeletePage(idx);
                          }}
                          className="rounded p-0.5 text-rose-500 hover:bg-rose-50"
                          title="删除"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="pointer-events-none overflow-hidden rounded-sm">
                    <EditorialCardPoster
                      page={p}
                      themeId={deck.themeId}
                      pageIndex={idx}
                      totalPages={deck.pages.length}
                      authorMark={deck.authorMark}
                      width={126}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="border-t border-[#ECE8E0] p-2.5">
            <button
              type="button"
              onClick={handleAddPage}
              className="inline-flex h-8 w-full items-center justify-center gap-1 rounded-lg border border-dashed border-[#CFCBC2] text-[12px] font-medium text-[#525866] hover:border-[#17191D] hover:text-[#17191D]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>新增一页</span>
            </button>
          </div>
        </aside>

        {/* 中央：所见即所得 3:4 真实杂志画布（平滑微缩放翻页） */}
        <main className="flex min-w-0 flex-1 flex-col items-center justify-between overflow-y-auto bg-[#EBE7DF] px-6 py-5">
          <div className="flex flex-1 items-center justify-center">
            <AnimatePresence mode="wait">
              {currentPage && (
                <motion.div
                  key={currentPage.id}
                  initial={{ opacity: 0, scale: 0.985, y: 4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.99, y: -3 }}
                  transition={CANVAS_STAGE_TRANSITION}
                >
                  <EditorialCardPoster
                    page={currentPage}
                    themeId={deck.themeId}
                    pageIndex={activeIndex}
                    totalPages={deck.pages.length}
                    authorMark={deck.authorMark}
                    width={420}
                    onClickImageSlot={
                      currentPage.layout === "cover" || currentPage.layout === "evidence"
                        ? () => { void handlePickLocalImage(); }
                        : undefined
                    }
                  />
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
            <div className="tactile-card inline-flex items-center gap-1 rounded-full px-2 py-1 text-[12px]">
              <button
                type="button"
                disabled={activeIndex === 0}
                onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                className="tactile-press rounded-full p-1 hover:bg-[#F3F1EC] disabled:opacity-35"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="tabular-nums-strict px-2 font-mono text-[11.5px] font-semibold">
                {activeIndex + 1} / {deck.pages.length}
              </span>
              <button
                type="button"
                disabled={activeIndex >= deck.pages.length - 1}
                onClick={() => setActiveIndex((i) => Math.min(deck.pages.length - 1, i + 1))}
                className="tactile-press rounded-full p-1 hover:bg-[#F3F1EC] disabled:opacity-35"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <AnimatePresence>
              {toast && (
                <motion.span
                  key={toast}
                  initial={{ opacity: 0, y: 6, scale: 0.94 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.96 }}
                  transition={DIALOG_SPRING}
                  className="rounded-full bg-[#17191D]/90 px-3.5 py-1 text-[11.5px] text-white shadow-[0_6px_18px_rgba(23,25,29,0.18)]"
                >
                  {toast}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
        </main>

        {/* 右栏：当前页精修面板（只管当前这一页） */}
        <aside className="flex w-[344px] shrink-0 flex-col overflow-y-auto border-l border-[#E5E1D8] bg-white p-4">
          {currentPage && (
            <div className="space-y-4">
              {/* 1. 切换本页版式（共享滑块 + 按压阻尼） */}
              <div>
                <div className="mb-2 text-[12px] font-bold text-[#17191D]">本页版式（切换不丢文字）</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {EDITORIAL_LAYOUTS.map((item) => {
                    const activeL = currentPage.layout === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSwitchLayout(item.id)}
                        className={`tactile-press relative rounded-lg border px-2 py-1.5 text-[11.5px] font-medium ${
                          activeL
                            ? "border-transparent text-white"
                            : "border-[#E5E2DB] bg-[#FAF8F4] text-[#525866] hover:border-[#17191D] hover:text-[#17191D]"
                        }`}
                      >
                        {activeL && (
                          <motion.span
                            layoutId="editorial-layout-pill"
                            transition={TACTILE_SPRING}
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 rounded-lg bg-[#17191D] shadow-xs"
                          />
                        )}
                        <span className="relative z-10">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. 局部 AI 精修（只动本页，绝不污染其他页） */}
              <div className="rounded-xl border border-[#ECE8E0] bg-[#FAF8F4] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[12px] font-bold text-[#17191D]">AI 局部重写本页</span>
                  {rewritingPage && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FF7545]" />}
                </div>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {[
                    { label: "去AI味人话化", cmd: "去掉所有AI套话和铺垫（这不仅而且/值得注意/强行升华），改成自然克制的真人手记口吻，保留真实事实数字" },
                    { label: "更犀利有冲突", cmd: "把本页重写得更犀利、更有观点冲击力，去掉平庸废话" },
                    { label: "精简字数留白", cmd: "把本页文字精简 30%，保留核心短句，让杂志排版更有呼吸感" },
                    { label: "补具体生活细节", cmd: "给本页补充真实具体的生活/工作场景细节，不要空泛讲大道理" },
                  ].map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      disabled={rewritingPage}
                      onClick={() => { void handleRewriteCurrentPage(chip.cmd); }}
                      className="rounded-full border border-[#E5E2DB] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#383E4A] hover:border-[#FF7545] hover:text-[#D95525] disabled:opacity-45"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
                <div className="flex gap-1.5">
                  <input
                    value={customRewrite}
                    onChange={(e) => setCustomRewrite(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && customRewrite.trim()) {
                        e.preventDefault();
                        void handleRewriteCurrentPage(customRewrite.trim());
                      }
                    }}
                    placeholder="或输入你的改法，如：换成职场新人视角…"
                    className="h-8 flex-1 rounded-lg border border-[#E5E2DB] bg-white px-2.5 text-[11.5px] outline-none focus:border-[#17191D]"
                  />
                  <button
                    type="button"
                    disabled={rewritingPage || !customRewrite.trim()}
                    onClick={() => { void handleRewriteCurrentPage(customRewrite.trim()); }}
                    className="h-8 rounded-lg bg-[#17191D] px-2.5 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-40"
                  >
                    重写
                  </button>
                </div>
              </div>

              {/* 3. 配图与 Handraw 参考画风区（所有页面均可一键按 Handraw 样图生插画或整图直出） */}
              <div className="rounded-xl border border-[#ECE8E0] bg-white p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[12px] font-bold text-[#17191D]">Handraw 画风配图</span>
                  <button
                    type="button"
                    onClick={() => setOpenDrawer("handraw")}
                    className="text-[11px] font-medium text-[#D95525] hover:underline"
                  >
                    全部 {HANDRAW_STYLES.length} 套画风 →
                  </button>
                </div>

                {/* 6 套常用/收藏画风真实样图快捷切换（收藏的招牌画风自动排前面） */}
                <div className="mb-2.5 grid grid-cols-6 gap-1">
                  {quickHandrawStyles.map((st) => {
                    const selected = activeHandrawStyle.id === st.id;
                    const isFav = favStyleIds.includes(st.id);
                    return (
                      <button
                        key={st.id}
                        type="button"
                        title={`${isFav ? "★ 已收藏 · " : ""}${st.id} · ${st.enName}（${st.category}）`}
                        onClick={() => updateDeck((p) => ({ ...p, handrawStyleId: st.id }))}
                        className={`relative h-10 overflow-hidden rounded-md border transition-all ${
                          selected ? "border-[#17191D] ring-2 ring-[#17191D]" : "border-[#E5E2DB] opacity-80 hover:opacity-100"
                        }`}
                      >
                        <img
                          src={handrawImageSrc(st.image)}
                          alt={st.id}
                          className="h-full w-full object-cover"
                        />
                        {isFav && (
                          <Star className="absolute right-0.5 top-0.5 h-2.5 w-2.5 fill-amber-400 text-amber-500 drop-shadow" />
                        )}
                      </button>
                    );
                  })}
                </div>
                <div className="mb-2 truncate text-[10.5px] text-[#777B83]">
                  参考样图：<span className="font-mono font-semibold text-[#17191D]">{activeHandrawStyle.id}</span> · {activeHandrawStyle.enName}
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={generatingImg || Boolean(batchImgProgress)}
                    onClick={() => { void handleGenerateHandrawForCurrentPage("illustration"); }}
                    className="inline-flex h-8 items-center justify-center gap-1 rounded-lg bg-[#17191D] px-2 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-45"
                  >
                    {generatingImg ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-[#FF7545]" />}
                    <span>按画风生插画</span>
                  </button>
                  <button
                    type="button"
                    disabled={generatingImg || Boolean(batchImgProgress)}
                    onClick={() => { void handleGenerateHandrawForCurrentPage("graphic-text"); }}
                    title="直接把本页标题与要点按所选 Handraw 画风画成整张 3:4 图文一体手绘卡"
                    className="inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-[#FFD9C7] bg-[#FFF8F4] px-2 text-[11px] font-semibold text-[#D95525] hover:bg-[#FFF0E8] disabled:opacity-45"
                  >
                    <Palette className="h-3.5 w-3.5" />
                    <span>手绘整图直出</span>
                  </button>
                </div>

                <div className="mt-1.5 flex items-center justify-between gap-1.5">
                  <button
                    type="button"
                    onClick={() => { void handlePickLocalImage(); }}
                    className="inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2 text-[11px] font-medium text-[#525866] hover:border-[#17191D] hover:text-[#17191D]"
                  >
                    <ImagePlus className="h-3 w-3" />
                    <span>或上传本地实拍/截图</span>
                  </button>
                  {currentPage.imagePath && (
                    <button
                      type="button"
                      onClick={() => updateCurrentPage({ imagePath: null })}
                      className="inline-flex h-7 items-center rounded-lg px-2 text-[11px] text-rose-600 hover:bg-rose-50"
                    >
                      移除图
                    </button>
                  )}
                </div>
              </div>

              {/* 4. 本页内容直接编辑（所见即所得） */}
              <div className="space-y-2.5">
                <div className="text-[12px] font-bold text-[#17191D]">文字内容（改完左侧实时生效）</div>
                <label className="block">
                  <span className="mb-1 block text-[11px] text-[#777B83]">顶部刊头小标</span>
                  <input
                    value={currentPage.kicker}
                    onChange={(e) => updateCurrentPage({ kicker: e.target.value })}
                    className="h-8 w-full rounded-lg border border-[#E5E2DB] px-2.5 text-[12px] outline-none focus:border-[#17191D]"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-[11px] text-[#777B83]">
                    {currentPage.layout === "quote" ? "核心金句" : "主标题（可回车换行）"}
                  </span>
                  <textarea
                    rows={2}
                    value={currentPage.title}
                    onChange={(e) => updateCurrentPage({ title: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1.5 text-[12.5px] font-semibold outline-none focus:border-[#17191D]"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-[11px] text-[#777B83]">副标题 / 导语</span>
                  <textarea
                    rows={2}
                    value={currentPage.subtitle}
                    onChange={(e) => updateCurrentPage({ subtitle: e.target.value })}
                    className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1.5 text-[12px] outline-none focus:border-[#17191D]"
                  />
                </label>

                {/* 按当前版式动态展示结构化编辑项 */}
                {(currentPage.layout === "cover" ||
                  currentPage.layout === "checklist" ||
                  currentPage.layout === "evidence" ||
                  currentPage.layout === "tech-card") && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-[#777B83]">
                        {currentPage.layout === "tech-card"
                          ? "如何运作（1-2-3 步骤）"
                          : currentPage.layout === "checklist"
                            ? "清单要点"
                            : "关键注释条目"}
                      </span>
                      {(currentPage.items?.length ?? 0) < 5 && (
                        <button
                          type="button"
                          onClick={() =>
                            updateCurrentPage({
                              items: [...(currentPage.items ?? []), { title: "新增要点", detail: "补充一句具体后果或细节" }],
                            })
                          }
                          className="text-[11px] font-medium text-[#D95525] hover:underline"
                        >
                          + 加一条
                        </button>
                      )}
                    </div>
                    {(currentPage.items ?? []).map((it, idx) => (
                      <div key={idx} className="space-y-1 rounded-lg border border-[#ECE8E0] bg-[#FAF8F4] p-2">
                        <div className="flex items-center gap-1">
                          <input
                            value={it.title}
                            onChange={(e) => {
                              const next = [...(currentPage.items ?? [])];
                              next[idx] = { ...next[idx], title: e.target.value };
                              updateCurrentPage({ items: next });
                            }}
                            className="h-7 flex-1 rounded border border-[#E5E2DB] bg-white px-2 text-[11.5px] font-semibold outline-none focus:border-[#17191D]"
                          />
                          {(currentPage.items?.length ?? 0) > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                updateCurrentPage({
                                  items: (currentPage.items ?? []).filter((_, i) => i !== idx),
                                })
                              }
                              className="p-1 text-[#8C93A4] hover:text-rose-600"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        <input
                          value={it.detail}
                          onChange={(e) => {
                            const next = [...(currentPage.items ?? [])];
                            next[idx] = { ...next[idx], detail: e.target.value };
                            updateCurrentPage({ items: next });
                          }}
                          className="h-7 w-full rounded border border-[#E5E2DB] bg-white px-2 text-[11px] text-[#525866] outline-none focus:border-[#17191D]"
                        />
                      </div>
                    ))}
                  </div>
                )}

                {currentPage.layout === "comparison" && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        value={currentPage.leftHeading ?? ""}
                        onChange={(e) => updateCurrentPage({ leftHeading: e.target.value })}
                        placeholder="左栏标题"
                        className="h-7 rounded-lg border border-[#E5E2DB] px-2 text-[11.5px] outline-none focus:border-[#17191D]"
                      />
                      <input
                        value={currentPage.rightHeading ?? ""}
                        onChange={(e) => updateCurrentPage({ rightHeading: e.target.value })}
                        placeholder="右栏标题"
                        className="h-7 rounded-lg border border-[#E5E2DB] px-2 text-[11.5px] outline-none focus:border-[#17191D]"
                      />
                    </div>
                    {(currentPage.comparisons ?? []).map((row, idx) => (
                      <div key={idx} className="grid grid-cols-2 gap-1.5 rounded-lg border border-[#ECE8E0] bg-[#FAF8F4] p-2">
                        <textarea
                          rows={2}
                          value={row.left}
                          onChange={(e) => {
                            const next = [...(currentPage.comparisons ?? [])];
                            next[idx] = { ...next[idx], left: e.target.value };
                            updateCurrentPage({ comparisons: next });
                          }}
                          className="rounded border border-[#E5E2DB] bg-white p-1.5 text-[11px] outline-none focus:border-[#17191D]"
                        />
                        <textarea
                          rows={2}
                          value={row.right}
                          onChange={(e) => {
                            const next = [...(currentPage.comparisons ?? [])];
                            next[idx] = { ...next[idx], right: e.target.value };
                            updateCurrentPage({ comparisons: next });
                          }}
                          className="rounded border border-[#E5E2DB] bg-white p-1.5 text-[11px] outline-none focus:border-[#17191D]"
                        />
                      </div>
                    ))}
                  </div>
                )}

                {currentPage.layout === "data" && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-3 gap-1.5">
                      <input
                        value={currentPage.bigStat ?? ""}
                        onChange={(e) => updateCurrentPage({ bigStat: e.target.value })}
                        placeholder="如 73%"
                        className="h-8 rounded-lg border border-[#E5E2DB] px-2 font-mono text-[12.5px] font-bold outline-none focus:border-[#17191D]"
                      />
                      <input
                        value={currentPage.bigStatLabel ?? ""}
                        onChange={(e) => updateCurrentPage({ bigStatLabel: e.target.value })}
                        placeholder="核心指标说明"
                        className="col-span-2 h-8 rounded-lg border border-[#E5E2DB] px-2 text-[11.5px] outline-none focus:border-[#17191D]"
                      />
                    </div>
                    {(currentPage.metrics ?? []).map((m, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-1 rounded-lg border border-[#ECE8E0] bg-[#FAF8F4] p-1.5">
                        <input
                          value={m.label}
                          onChange={(e) => {
                            const next = [...(currentPage.metrics ?? [])];
                            next[idx] = { ...next[idx], label: e.target.value };
                            updateCurrentPage({ metrics: next });
                          }}
                          className="col-span-6 h-7 rounded border border-[#E5E2DB] bg-white px-1.5 text-[11px] outline-none"
                        />
                        <input
                          value={m.valueText}
                          onChange={(e) => {
                            const next = [...(currentPage.metrics ?? [])];
                            next[idx] = { ...next[idx], valueText: e.target.value };
                            updateCurrentPage({ metrics: next });
                          }}
                          className="col-span-3 h-7 rounded border border-[#E5E2DB] bg-white px-1.5 font-mono text-[11px] outline-none"
                        />
                        <input
                          type="number"
                          min={10}
                          max={100}
                          value={m.percent}
                          onChange={(e) => {
                            const next = [...(currentPage.metrics ?? [])];
                            next[idx] = { ...next[idx], percent: Number(e.target.value) || 10 };
                            updateCurrentPage({ metrics: next });
                          }}
                          className="col-span-3 h-7 rounded border border-[#E5E2DB] bg-white px-1 font-mono text-[11px] outline-none"
                        />
                      </div>
                    ))}
                  </div>
                )}

                {currentPage.layout === "tech-card" && (
                  <div className="space-y-2">
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-[#777B83]">模式示意节点（用 {"->"} 分隔）</span>
                      <input
                        value={(currentPage.flowNodes ?? []).join(" -> ")}
                        onChange={(e) =>
                          updateCurrentPage({
                            flowNodes: e.target.value
                              .split(/->|→/)
                              .map((s) => s.trim())
                              .filter(Boolean)
                              .slice(0, 5),
                          })
                        }
                        placeholder="输入 -> 评估器 -> 优化器 -> 输出"
                        className="h-8 w-full rounded-lg border border-[#E5E2DB] px-2.5 text-[11.5px] outline-none focus:border-[#17191D]"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="block">
                        <span className="mb-1 block text-[11px] text-[#777B83]">✓ 适用场景（每行 1 条）</span>
                        <textarea
                          rows={3}
                          value={(currentPage.prosItems ?? []).join("\n")}
                          onChange={(e) =>
                            updateCurrentPage({
                              prosItems: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 3),
                            })
                          }
                          className="w-full rounded-lg border border-[#E5E2DB] p-2 text-[11px] outline-none focus:border-[#17191D]"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-[11px] text-[#777B83]">× 避免使用（每行 1 条）</span>
                        <textarea
                          rows={3}
                          value={(currentPage.consItems ?? []).join("\n")}
                          onChange={(e) =>
                            updateCurrentPage({
                              consItems: e.target.value.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 3),
                            })
                          }
                          className="w-full rounded-lg border border-[#E5E2DB] p-2 text-[11px] outline-none focus:border-[#17191D]"
                        />
                      </label>
                    </div>
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-[#777B83]">黄金法则</span>
                      <input
                        value={currentPage.goldenRule ?? ""}
                        onChange={(e) => updateCurrentPage({ goldenRule: e.target.value })}
                        className="h-8 w-full rounded-lg border border-[#E5E2DB] px-2.5 text-[11.5px] outline-none focus:border-[#17191D]"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-[11px] text-[#777B83]">试试这个 Prompt</span>
                      <textarea
                        rows={2}
                        value={currentPage.promptExample ?? ""}
                        onChange={(e) => updateCurrentPage({ promptExample: e.target.value })}
                        className="w-full rounded-lg border border-[#E5E2DB] p-2 font-mono text-[11px] outline-none focus:border-[#17191D]"
                      />
                    </label>
                  </div>
                )}

                {currentPage.layout === "quote" && (
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-[#777B83]">收尾寄语 / 评论引导</span>
                    <textarea
                      rows={3}
                      value={currentPage.body ?? ""}
                      onChange={(e) => updateCurrentPage({ body: e.target.value })}
                      className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1.5 text-[12px] outline-none focus:border-[#17191D]"
                    />
                  </label>
                )}

                <label className="block">
                  <span className="mb-1 block text-[11px] text-[#777B83]">左下角页脚说明</span>
                  <input
                    value={currentPage.footerNote ?? ""}
                    onChange={(e) => updateCurrentPage({ footerNote: e.target.value })}
                    className="h-8 w-full rounded-lg border border-[#E5E2DB] px-2.5 text-[11.5px] outline-none focus:border-[#17191D]"
                  />
                </label>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
