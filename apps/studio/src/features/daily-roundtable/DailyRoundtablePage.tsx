import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Archive,
  AtSign,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Database,
  Download,
  Film,
  Flame,
  HelpCircle,
  LoaderCircle,
  MessageSquarePlus,
  Plus,
  Search,
  Send,
  Sparkles,
  Star,
  Swords,
  Trash2,
  Users,
  Video,
  Wand2,
  X,
} from "lucide-react";
import type { TopicHandoffContext } from "../topic-discovery/types/topic";
import type { NleProjectState } from "../../redesign/nle/nle-types";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  MICRO_SWAP_TRANSITION,
  TACTILE_SPRING,
  TOP_DRAWER_TRANSITION,
} from "../../redesign/utils/tactile-motion";
import {
  applyComradePreset,
  buildEditorialHandoffFromThread,
  buildVideoOsProjectFromThread,
  COMRADE_PRESET_GROUPS,
  composeTriggerNote,
  createDailyThread,
  DISCUSSION_MODE_META,
  loadRoundtableState,
  loadRoundtableStateFromBackend,
  saveRoundtableState,
  saveRoundtableStateToBackend,
  type ComradePresetKey,
} from "./services/roundtableStore";
import {
  archiveThreadToKnowledgeBase,
  formatThreadAsMarkdown,
  listOrganizationKnowledgeDocs,
  pickAndAnalyzeVideoForBrief,
} from "./services/roundtableKnowledge";
import { runRoundtableRound, synthesizeRoundtableAngles } from "./services/roundtableEngine";
import type {
  ComradeAccent,
  ComradePersona,
  DailyRoundtableState,
  DailySourceKind,
  DailyThinkingThread,
  LinkedKnowledgeRef,
  RoundtableMessage,
  SpeechMoveKind,
} from "./types/roundtable";

interface Props {
  onHandoffToEditorial: (context: TopicHandoffContext) => void;
  onHandoffToVideoOs: (project: NleProjectState) => void;
  onOpenSettings?: () => void;
}

const SOURCE_LABELS: Array<{ key: DailySourceKind; label: string }> = [
  { key: "video", label: "看到视频" },
  { key: "article", label: "读到文章" },
  { key: "thought", label: "每日随想" },
];

const MOVE_BADGES: Record<SpeechMoveKind, { label: string; cls: string }> = {
  proposition: { label: "立论", cls: "bg-[#FFF1EC] text-[#C84E24]" },
  rebuttal: { label: "反驳", cls: "bg-rose-50 text-rose-700" },
  evidence: { label: "佐证", cls: "bg-emerald-50 text-emerald-700" },
  translation: { label: "创作转译", cls: "bg-amber-50 text-amber-800" },
  question: { label: "追问", cls: "bg-indigo-50 text-indigo-700" },
};

const ACCENT_STYLES: Record<
  ComradeAccent,
  { badge: string; bar: string; dot: string }
> = {
  coral: {
    badge: "bg-[#FFF1EC] text-[#C84E24] border-[#FF7545]/25",
    bar: "bg-[#FF7545]",
    dot: "bg-[#FF7545]",
  },
  indigo: {
    badge: "bg-[#EEF2FF] text-[#3B49C8] border-[#6366F1]/25",
    bar: "bg-[#5B67E8]",
    dot: "bg-[#5B67E8]",
  },
  emerald: {
    badge: "bg-[#ECFDF5] text-[#177245] border-[#10B981]/25",
    bar: "bg-[#199968]",
    dot: "bg-[#199968]",
  },
  amber: {
    badge: "bg-[#FEF7E6] text-[#9A5B13] border-[#F59E0B]/25",
    bar: "bg-[#D9821E]",
    dot: "bg-[#D9821E]",
  },
  slate: {
    badge: "bg-slate-100 text-slate-700 border-slate-300/60",
    bar: "bg-slate-500",
    dot: "bg-slate-500",
  },
};

export function DailyRoundtablePage({
  onHandoffToEditorial,
  onHandoffToVideoOs,
  onOpenSettings,
}: Props) {
  const [rtState, setRtState] = useState<DailyRoundtableState>(() => loadRoundtableState());
  const [threadFilter, setThreadFilter] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newSourceKind, setNewSourceKind] = useState<DailySourceKind>("video");
  const [newSourceUrl, setNewSourceUrl] = useState("");
  const [newFacts, setNewFacts] = useState("");
  const [newComments, setNewComments] = useState("");
  const [newTrigger, setNewTrigger] = useState("");

  const [topPanel, setTopPanel] = useState<"none" | "comrades" | "memory">("none");
  const [deskBriefOpen, setDeskBriefOpen] = useState(true);
  const [knowledgeCandidates, setKnowledgeCandidates] = useState<LinkedKnowledgeRef[]>([]);
  const [knowledgeLoading, setKnowledgeLoading] = useState(false);

  const [customName, setCustomName] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [customStance, setCustomStance] = useState("");

  const [hostInput, setHostInput] = useState("");
  const [targetComradeId, setTargetComradeId] = useState<string>("");
  const [speakingComradeId, setSpeakingComradeId] = useState<string | null>(null);
  const [roundBusy, setRoundBusy] = useState(false);
  const [synthBusy, setSynthBusy] = useState(false);
  const [videoBriefBusy, setVideoBriefBusy] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);

  const [rightTab, setRightTab] = useState<"tension" | "embryo">("tension");
  const [embryoKind, setEmbryoKind] = useState<"editorial" | "video">("editorial");
  const [selectedTitle, setSelectedTitle] = useState<string>("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const userEditedBeforeHydrateRef = useRef(false);
  const backendHydratedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void loadRoundtableStateFromBackend().then((remote) => {
      if (cancelled || !remote || userEditedBeforeHydrateRef.current) {
        backendHydratedRef.current = true;
        return;
      }
      backendHydratedRef.current = true;
      setRtState(remote);
      saveRoundtableState(remote);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    saveRoundtableState(rtState);
    if (!backendHydratedRef.current) {
      userEditedBeforeHydrateRef.current = true;
    }
    const timer = setTimeout(() => {
      void saveRoundtableStateToBackend(rtState);
    }, 350);
    return () => clearTimeout(timer);
  }, [rtState]);

  const activeThread = useMemo<DailyThinkingThread>(
    () =>
      rtState.threads.find((t) => t.id === rtState.activeThreadId) ??
      rtState.threads[0]!,
    [rtState.threads, rtState.activeThreadId],
  );

  const selectThread = (threadId: string) => {
    setSelectedTitle("");
    setNotice(null);
    setRtState((prev) => ({ ...prev, activeThreadId: threadId }));
  };

  const updateActiveThread = (updater: (prev: DailyThinkingThread) => DailyThinkingThread) => {
    setRtState((prev) => ({
      ...prev,
      threads: prev.threads.map((t) => (t.id === prev.activeThreadId ? updater(t) : t)),
    }));
  };

  const updateDeskLayer = (
    patch: Partial<Pick<DailyThinkingThread, "observedFacts" | "commentHighlights" | "personalTrigger">>,
  ) => {
    updateActiveThread((t) => {
      const observedFacts = patch.observedFacts ?? t.observedFacts;
      const commentHighlights = patch.commentHighlights ?? t.commentHighlights;
      const personalTrigger = patch.personalTrigger ?? t.personalTrigger;
      return {
        ...t,
        observedFacts,
        commentHighlights,
        personalTrigger,
        triggerNote: composeTriggerNote({
          observedFacts,
          commentHighlights,
          personalTrigger,
          fallback: t.triggerNote,
        }),
        updatedAt: Date.now(),
      };
    });
  };

  const filteredThreads = useMemo(() => {
    const q = threadFilter.trim().toLowerCase();
    if (!q) return rtState.threads;
    return rtState.threads.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.triggerNote.toLowerCase().includes(q) ||
        t.dateKey.includes(q),
    );
  }, [rtState.threads, threadFilter]);

  const groupedByDate = useMemo(() => {
    const groups = new Map<string, DailyThinkingThread[]>();
    for (const thread of filteredThreads) {
      const list = groups.get(thread.dateKey) ?? [];
      list.push(thread);
      groups.set(thread.dateKey, list);
    }
    return Array.from(groups.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filteredThreads]);

  const activeComrades = useMemo(
    () => rtState.comrades.filter((c) => c.active),
    [rtState.comrades],
  );

  const pastThreadMemories = useMemo<LinkedKnowledgeRef[]>(
    () =>
      rtState.threads
        .filter((t) => t.id !== activeThread.id && (t.messages.length > 0 || t.synthesis))
        .slice(0, 8)
        .map((t) => ({
          id: t.id,
          title: `${t.dateKey} · ${t.title}`,
          excerpt:
            t.synthesis?.consensus.slice(0, 2).join("；") ||
            t.personalTrigger ||
            t.triggerNote.slice(0, 140),
          source: "past_thread" as const,
        })),
    [rtState.threads, activeThread.id],
  );

  const openMemoryDrawer = async () => {
    const next = topPanel === "memory" ? "none" : "memory";
    setTopPanel(next);
    if (next === "memory" && knowledgeCandidates.length === 0) {
      setKnowledgeLoading(true);
      try {
        const docs = await listOrganizationKnowledgeDocs();
        setKnowledgeCandidates(docs);
      } finally {
        setKnowledgeLoading(false);
      }
    }
  };

  const handleToggleMemoryRef = (item: LinkedKnowledgeRef) => {
    updateActiveThread((t) => {
      const exists = t.linkedMemories.some((m) => m.id === item.id);
      return {
        ...t,
        linkedMemories: exists
          ? t.linkedMemories.filter((m) => m.id !== item.id)
          : [...t.linkedMemories, item],
        updatedAt: Date.now(),
      };
    });
  };

  const handleCreateThread = () => {
    if (!newFacts.trim() && !newComments.trim() && !newTrigger.trim() && !newTitle.trim()) return;
    const created = createDailyThread({
      title: newTitle,
      sourceKind: newSourceKind,
      discussionMode: activeThread.discussionMode,
      sourceUrl: newSourceUrl,
      observedFacts: newFacts || newTitle,
      commentHighlights: newComments,
      personalTrigger: newTrigger,
      comradeIds: activeComrades.map((c) => c.id),
    });
    setRtState((prev) => ({
      ...prev,
      threads: [created, ...prev.threads],
      activeThreadId: created.id,
    }));
    setSelectedTitle("");
    setNotice(null);
    setNewTitle("");
    setNewSourceUrl("");
    setNewFacts("");
    setNewComments("");
    setNewTrigger("");
    setNewOpen(false);
    setDeskBriefOpen(true);
  };

  const handleToggleComrade = (id: string) => {
    setRtState((prev) => ({
      ...prev,
      comrades: prev.comrades.map((c) => (c.id === id ? { ...c, active: !c.active } : c)),
    }));
    if (targetComradeId === id) setTargetComradeId("");
  };

  const handleApplyComradePreset = (presetKey: ComradePresetKey) => {
    const preset = COMRADE_PRESET_GROUPS.find((g) => g.key === presetKey);
    setRtState((prev) => ({
      ...prev,
      comrades: applyComradePreset(prev.comrades, presetKey),
    }));
    setTargetComradeId("");
    if (preset) {
      setNotice(`已切换参会阵容为「${preset.label}」（${preset.desc}）`);
    }
  };

  const handleAddCustomComrade = () => {
    const name = customName.trim();
    const title = customTitle.trim() || "组织特邀视角";
    const stance = customStance.trim();
    if (!name || !stance) return;
    const persona: ComradePersona = {
      id: `comrade-custom-${Date.now().toString(36)}`,
      name,
      title,
      stance,
      systemDirective: `你从「${stance}」这一核心角度深度审视话题，结合具体事实和前面的发言直接表达洞察或异议。`,
      accent: "slate",
      active: true,
    };
    setRtState((prev) => ({ ...prev, comrades: [...prev.comrades, persona] }));
    setCustomName("");
    setCustomTitle("");
    setCustomStance("");
  };

  const handleStartOrContinueRound = async (
    overrideFollowUp?: string,
    explicitTargetId?: string,
  ) => {
    if (roundBusy) return;
    if (!activeThread.triggerNote.trim()) {
      setDeskBriefOpen(true);
      setNotice("请先在案头简报填下所见事实或你的触动，再发起组织探讨。");
      return;
    }
    const followUp = (overrideFollowUp ?? hostInput).trim();
    const targetId = explicitTargetId ?? (targetComradeId || undefined);

    setRoundBusy(true);
    setNotice(null);
    updateActiveThread((t) => ({
      ...t,
      status: "discussing",
      errorMsg: null,
      comradeIds: activeComrades.map((c) => c.id),
      updatedAt: Date.now(),
    }));
    if (!overrideFollowUp && followUp) setHostInput("");

    const snapshotThread: DailyThinkingThread = {
      ...activeThread,
      comradeIds: activeComrades.map((c) => c.id),
    };

    try {
      await runRoundtableRound({
        thread: snapshotThread,
        comrades: rtState.comrades,
        userFollowUp: followUp || undefined,
        targetComradeId: targetId,
        onActiveSpeaker: setSpeakingComradeId,
        onMessage: (msg) => {
          setRtState((prev) => ({
            ...prev,
            threads: prev.threads.map((t) =>
              t.id === snapshotThread.id
                ? {
                    ...t,
                    messages: [...t.messages, msg],
                    status: t.synthesis ? "synthesized" : "discussing",
                    updatedAt: Date.now(),
                  }
                : t,
            ),
          }));
          requestAnimationFrame(() => {
            feedEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
          });
        },
      });
      if (snapshotThread.messages.length === 0) {
        setDeskBriefOpen(false);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "圆桌探讨调用失败";
      updateActiveThread((t) => ({
        ...t,
        status: t.messages.length > 0 ? "discussing" : "error",
        errorMsg: msg,
        updatedAt: Date.now(),
      }));
    } finally {
      setSpeakingComradeId(null);
      setRoundBusy(false);
    }
  };

  const handleSynthesize = async () => {
    if (synthBusy || roundBusy) return;
    setSynthBusy(true);
    setNotice(null);
    try {
      const synthesis = await synthesizeRoundtableAngles({ thread: activeThread });
      updateActiveThread((t) => ({
        ...t,
        synthesis,
        status: "synthesized",
        errorMsg: null,
        updatedAt: Date.now(),
      }));
      if (synthesis.titleCandidates[0]) setSelectedTitle(synthesis.titleCandidates[0]);
      setNotice("已收敛出交锋图谱、图文骨架与可编辑分镜口播胚胎。");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "提炼失败";
      updateActiveThread((t) => ({ ...t, errorMsg: msg }));
    } finally {
      setSynthBusy(false);
    }
  };

  const handleImportVideoBrief = async () => {
    if (videoBriefBusy) return;
    setVideoBriefBusy(true);
    setNotice(null);
    try {
      const brief = await pickAndAnalyzeVideoForBrief(activeThread.title);
      if (!brief) return;
      updateActiveThread((t) => ({
        ...t,
        videoBrief: brief,
        observedFacts: t.observedFacts
          ? t.observedFacts
          : brief.vlmSummary ?? t.observedFacts,
        updatedAt: Date.now(),
      }));
      setDeskBriefOpen(true);
      setNotice(`已导入视频「${brief.fileName}」并抽取 ${brief.frames.length} 帧视觉简报。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "读取视频简报失败";
      updateActiveThread((t) => ({ ...t, errorMsg: msg }));
    } finally {
      setVideoBriefBusy(false);
    }
  };

  const handleArchiveKnowledge = async () => {
    if (archiveBusy) return;
    setArchiveBusy(true);
    setNotice(null);
    try {
      const res = await archiveThreadToKnowledgeBase(activeThread);
      updateActiveThread((t) => ({
        ...t,
        archivedKnowledgeTitle: res.title,
        archivedAt: Date.now(),
        errorMsg: null,
      }));
      setNotice(`已正式沉淀入云章知识库：「${res.title}」（并已同步导出 Markdown）。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "入库失败";
      updateActiveThread((t) => ({ ...t, errorMsg: msg }));
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleExportMarkdown = async () => {
    const md = formatThreadAsMarkdown(activeThread);
    try {
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${activeThread.dateKey}-${activeThread.title.replace(/[\\/:*?"<>|]/g, "_")}.md`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice("已导出今日组织探讨 Markdown 笔记。");
    } catch {
      await navigator.clipboard.writeText(md).catch(() => {});
      setNotice("已复制 Markdown 思考笔记到剪贴板。");
    }
  };

  const handleCounterPhrase = (msg: RoundtableMessage) => {
    const skeptic =
      activeComrades.find((c) => c.id === "comrade-skeptic" && c.id !== msg.authorId) ??
      activeComrades.find((c) => c.id !== msg.authorId);
    const snippet = msg.coreClaim || msg.content.slice(0, 42);
    void handleStartOrContinueRound(
      `请反方直接挑刺 ${msg.authorName} 这句「${snippet}」：如果顺着它往下走，会忽视什么现实代价或隐蔽陷阱？`,
      skeptic?.id,
    );
  };

  const handleAskCase = (msg: RoundtableMessage) => {
    const snippet = msg.coreClaim || msg.content.slice(0, 42);
    void handleStartOrContinueRound(
      `请 ${msg.authorName} 别停在抽象概念上，针对「${snippet}」举一个具体的现实生活或传播案例来佐证或推翻自己。`,
      msg.authorId,
    );
  };

  const handleToggleStar = (msgId: string) => {
    updateActiveThread((t) => ({
      ...t,
      messages: t.messages.map((m) => (m.id === msgId ? { ...m, starred: !m.starred } : m)),
      updatedAt: Date.now(),
    }));
  };

  const handleToggleConsensusIndex = (idx: number) => {
    updateActiveThread((t) => {
      if (!t.synthesis) return t;
      const cur = t.synthesis.selectedConsensusIndices ?? t.synthesis.consensus.map((_, i) => i);
      const next = cur.includes(idx) ? cur.filter((x) => x !== idx) : [...cur, idx];
      return {
        ...t,
        synthesis: { ...t.synthesis, selectedConsensusIndices: next },
        updatedAt: Date.now(),
      };
    });
  };

  const handleCopyMessage = async (msg: RoundtableMessage) => {
    try {
      await navigator.clipboard.writeText(`${msg.authorName}（${msg.authorTitle}）：${msg.content}`);
      setCopiedId(msg.id);
      setTimeout(() => setCopiedId((prev) => (prev === msg.id ? null : prev)), 1500);
    } catch {
      /* ignore */
    }
  };

  const handleDeleteThread = (id: string) => {
    if (rtState.threads.length <= 1) return;
    setRtState((prev) => {
      const remaining = prev.threads.filter((t) => t.id !== id);
      const nextActive = prev.activeThreadId === id ? remaining[0]?.id ?? "" : prev.activeThreadId;
      return { ...prev, threads: remaining, activeThreadId: nextActive };
    });
  };

  const starredMessages = useMemo(
    () => activeThread.messages.filter((m) => m.starred),
    [activeThread.messages],
  );

  const chosenTitle =
    selectedTitle.trim() ||
    activeThread.synthesis?.titleCandidates[0] ||
    activeThread.title;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[#F4F3F0] text-[#111318]">
      {/* 顶栏：标题 + 议程模式切换 + 组织记忆/入库 */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#111318]/[0.06] bg-[#FAF8F4]/95 px-5 py-3 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#17191D] text-white shadow-sm">
            <Users className="h-4.5 w-4.5" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-[15.5px] font-bold tracking-tight text-[#111318]">
                每日思考 · 智能组织探讨工作室
              </h1>
              <span className="tabular-nums-strict rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 ring-1 ring-black/6">
                {rtState.threads.length} 篇思考 · {activeThread.linkedMemories.length} 条记忆挂载
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <div className="inline-flex rounded-full bg-[#EFECE5] p-0.5">
                {DISCUSSION_MODE_META.map((mode) => {
                  const active = activeThread.discussionMode === mode.key;
                  return (
                    <button
                      key={mode.key}
                      type="button"
                      title={mode.desc}
                      onClick={() =>
                        updateActiveThread((t) => ({
                          ...t,
                          discussionMode: mode.key,
                          updatedAt: Date.now(),
                        }))
                      }
                      className={`relative rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                        active ? "text-white" : "text-slate-600 hover:text-[#111318]"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="roundtable-mode-pill"
                          transition={TACTILE_SPRING}
                          className="absolute inset-0 rounded-full bg-[#17191D]"
                        />
                      )}
                      <span className="relative z-10">{mode.label}</span>
                    </button>
                  );
                })}
              </div>
              <span className="text-[11px] text-slate-500">
                {DISCUSSION_MODE_META.find((m) => m.key === activeThread.discussionMode)?.desc}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void openMemoryDrawer()}
            className={`tactile-press inline-flex items-center gap-1.5 rounded-[11px] px-2.5 py-1.5 text-[12px] font-medium ring-1 ${
              topPanel === "memory"
                ? "bg-[#17191D] text-white ring-[#17191D]"
                : "bg-white text-[#17191D] ring-black/8 hover:bg-[#FAF8F4]"
            }`}
          >
            <Database className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="tabular-nums-strict">
              组织记忆 ({activeThread.linkedMemories.length})
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTopPanel((p) => (p === "comrades" ? "none" : "comrades"))}
            className={`tactile-press inline-flex items-center gap-1.5 rounded-[11px] px-2.5 py-1.5 text-[12px] font-medium ring-1 ${
              topPanel === "comrades"
                ? "bg-[#17191D] text-white ring-[#17191D]"
                : "bg-white text-[#17191D] ring-black/8 hover:bg-[#FAF8F4]"
            }`}
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            <span>组织阵容</span>
          </button>
          <button
            type="button"
            onClick={() => void handleArchiveKnowledge()}
            disabled={archiveBusy}
            className="tactile-press inline-flex items-center gap-1.5 rounded-[11px] bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#17191D] ring-1 ring-black/8 hover:bg-[#FAF8F4] disabled:opacity-50"
          >
            {archiveBusy ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Archive className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            )}
            <span>{activeThread.archivedAt ? "已入库" : "沉淀知识库"}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleExportMarkdown()}
            title="导出为今日思考 Markdown 日记"
            className="tactile-press inline-flex items-center gap-1 rounded-[11px] bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-600 ring-1 ring-black/8 hover:bg-[#FAF8F4] hover:text-[#111318]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>.md</span>
          </button>
          <button
            type="button"
            onClick={() => setNewOpen((v) => !v)}
            className="tactile-press inline-flex items-center gap-1.5 rounded-[11px] bg-[#17191D] px-3 py-1.5 text-[12px] font-semibold text-white shadow-xs hover:opacity-92"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>记下今日所见</span>
          </button>
        </div>
      </header>

      {/* 折叠抽屉 1：新起今日思考（三层结构化） */}
      <AnimatePresence initial={false}>
        {newOpen && (
          <motion.section
            key="new-thought-drawer"
            initial={{ opacity: 0, y: -8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.985 }}
            transition={TOP_DRAWER_TRANSITION}
            className="mx-5 mt-3 shrink-0"
          >
            <div className="tactile-card rounded-[20px] bg-white p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[13.5px] font-semibold text-[#111318]">
                    新起一条每日思考 · 三层案头记录
                  </span>
                  <div className="inline-flex rounded-full bg-[#F4F3F0] p-0.5">
                    {SOURCE_LABELS.map((item) => {
                      const active = newSourceKind === item.key;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => setNewSourceKind(item.key)}
                          className={`relative rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                            active ? "text-white" : "text-slate-600 hover:text-[#111318]"
                          }`}
                        >
                          {active && (
                            <motion.span
                              layoutId="roundtable-source-kind"
                              transition={TACTILE_SPRING}
                              className="absolute inset-0 rounded-full bg-[#17191D]"
                            />
                          )}
                          <span className="relative z-10">{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setNewOpen(false)}
                  aria-label="关闭新建思考面板"
                  className="tactile-press rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>

              <div className="grid gap-2.5 md:grid-cols-2">
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="议题标题（可留空，自动截取）"
                  className="tactile-input rounded-[11px] px-3 py-1.5 text-[12.5px]"
                />
                <input
                  type="text"
                  value={newSourceUrl}
                  onChange={(e) => setNewSourceUrl(e.target.value)}
                  placeholder="参考链接（选填）"
                  className="tactile-input rounded-[11px] px-3 py-1.5 text-[12.5px]"
                />
              </div>
              <div className="mt-2.5 grid gap-2.5 md:grid-cols-3">
                <textarea
                  rows={3}
                  value={newFacts}
                  onChange={(e) => setNewFacts(e.target.value)}
                  placeholder="① 看到的画面 / 事实细节：发生了什么反差？"
                  className="tactile-input resize-none rounded-[11px] px-3 py-2 text-[12.5px]"
                />
                <textarea
                  rows={3}
                  value={newComments}
                  onChange={(e) => setNewComments(e.target.value)}
                  placeholder="② 评论区 / 原文高频声音：大家在刷什么？"
                  className="tactile-input resize-none rounded-[11px] px-3 py-2 text-[12.5px]"
                />
                <textarea
                  rows={3}
                  value={newTrigger}
                  onChange={(e) => setNewTrigger(e.target.value)}
                  placeholder="③ 我的直觉困惑：哪一处最值得跟同志掰开聊？"
                  className="tactile-input resize-none rounded-[11px] px-3 py-2 text-[12.5px]"
                />
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewOpen(false)}
                  className="tactile-press rounded-[11px] px-3 py-1.5 text-[12px] text-slate-600 hover:bg-slate-100"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleCreateThread}
                  disabled={!newFacts.trim() && !newComments.trim() && !newTrigger.trim() && !newTitle.trim()}
                  className="tactile-press inline-flex items-center gap-1.5 rounded-[11px] bg-[#17191D] px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>放入今日探讨台</span>
                </button>
              </div>
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      {/* 折叠抽屉 2：组织阵容 / 组织长期记忆挂载 */}
      <AnimatePresence initial={false}>
        {topPanel === "comrades" && (
          <motion.section
            key="comrade-manager"
            initial={{ opacity: 0, y: -8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.985 }}
            transition={TOP_DRAWER_TRANSITION}
            className="mx-5 mt-3 shrink-0"
          >
            <div className="tactile-card rounded-[20px] bg-white p-4">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-semibold text-[#111318]">
                    参会同志阵容（按需开关，或一键召入哲学流派博士组）
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {COMRADE_PRESET_GROUPS.map((preset) => {
                      const activeBuiltinIds = rtState.comrades
                        .filter((c) => c.active && !c.id.startsWith("custom-"))
                        .map((c) => c.id);
                      const isMatch =
                        activeBuiltinIds.length === preset.memberIds.length &&
                        preset.memberIds.every((id) => activeBuiltinIds.includes(id));
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          title={preset.desc}
                          onClick={() => handleApplyComradePreset(preset.key)}
                          className={`tactile-press rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                            isMatch
                              ? "bg-[#17191D] text-white"
                              : "bg-[#F4F3F0] text-slate-600 hover:text-[#111318]"
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTopPanel("none")}
                  aria-label="收起组织阵容"
                  className="tactile-press rounded-lg p-1 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              <div className="grid max-h-[270px] gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-4">
                {rtState.comrades.map((c) => {
                  const st = ACCENT_STYLES[c.accent];
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => handleToggleComrade(c.id)}
                      className={`tactile-press flex flex-col items-start rounded-[14px] border p-2.5 text-left ${
                        c.active
                          ? "border-[#111318]/15 bg-[#FAF8F4]"
                          : "border-black/5 bg-white opacity-50"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className="flex items-center gap-1.5 text-[12.5px] font-semibold">
                          <span className={`h-2 w-2 rounded-full ${st.dot}`} />
                          {c.name}
                        </span>
                        <span className="text-[10.5px] text-slate-500">
                          {c.active ? "参会" : "离席"}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] font-medium text-slate-600">{c.title}</div>
                      <div className="mt-1 line-clamp-2 text-[11px] text-slate-500">{c.stance}</div>
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-black/5 pt-3">
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder="新同志称呼"
                  className="tactile-input w-32 rounded-[10px] px-2.5 py-1.5 text-[12px]"
                />
                <input
                  type="text"
                  value={customTitle}
                  onChange={(e) => setCustomTitle(e.target.value)}
                  placeholder="视角定位"
                  className="tactile-input w-36 rounded-[10px] px-2.5 py-1.5 text-[12px]"
                />
                <input
                  type="text"
                  value={customStance}
                  onChange={(e) => setCustomStance(e.target.value)}
                  placeholder="核心思考立场与挑刺方向……"
                  className="tactile-input min-w-[200px] flex-1 rounded-[10px] px-2.5 py-1.5 text-[12px]"
                />
                <button
                  type="button"
                  onClick={handleAddCustomComrade}
                  disabled={!customName.trim() || !customStance.trim()}
                  className="tactile-press inline-flex items-center gap-1 rounded-[10px] bg-[#17191D] px-3 py-1.5 text-[12px] font-medium text-white disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>邀请入席</span>
                </button>
              </div>
            </div>
          </motion.section>
        )}

        {topPanel === "memory" && (
          <motion.section
            key="memory-drawer"
            initial={{ opacity: 0, y: -8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.985 }}
            transition={TOP_DRAWER_TRANSITION}
            className="mx-5 mt-3 shrink-0"
          >
            <div className="tactile-card rounded-[20px] bg-white p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#111318]">
                  挂载组织长期记忆（历史每日思考 + 云章知识库，选中后同志发言会直接引用互文）
                </span>
                <button
                  type="button"
                  onClick={() => setTopPanel("none")}
                  aria-label="收起组织记忆面板"
                  className="tactile-press rounded-lg p-1 text-slate-400 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
              {knowledgeLoading ? (
                <div className="flex items-center gap-2 py-3 text-[12px] text-slate-500">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>正在读取云章知识库……</span>
                </div>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {[...pastThreadMemories, ...knowledgeCandidates].length === 0 ? (
                    <div className="col-span-full rounded-xl bg-[#FAF8F4] px-3 py-3 text-[12px] text-slate-500">
                      暂无更多历史思考或本地知识库条目；探讨完点击右上角「沉淀知识库」，后续每日讨论即可自动互文关联。
                    </div>
                  ) : (
                    [...pastThreadMemories, ...knowledgeCandidates].slice(0, 9).map((mem) => {
                      const linked = activeThread.linkedMemories.some((m) => m.id === mem.id);
                      return (
                        <button
                          key={mem.id}
                          type="button"
                          onClick={() => handleToggleMemoryRef(mem)}
                          className={`tactile-press flex flex-col items-start rounded-[12px] border p-2.5 text-left ${
                            linked
                              ? "border-[#17191D] bg-[#FAF8F4]"
                              : "border-black/6 bg-white hover:bg-[#FAF8F4]/60"
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="line-clamp-1 text-[12px] font-semibold text-[#111318]">
                              {mem.title}
                            </span>
                            <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                              {mem.source === "past_thread" ? "往日思考" : "知识库"}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-[11px] text-slate-500">
                            {mem.excerpt}
                          </p>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      {/* 主三栏工作室 */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-hidden p-4 lg:grid-cols-12">
        {/* 左栏：每日思考时间线与检索 */}
        <aside className="tactile-card flex min-h-0 flex-col overflow-hidden rounded-[22px] bg-white p-3.5 lg:col-span-3">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-[12.5px] font-semibold text-[#111318]">每日思考脉络</span>
            <span className="tabular-nums-strict text-[11px] text-slate-400">
              {groupedByDate.length} 天
            </span>
          </div>
          <div className="relative mb-2.5">
            <Search
              className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={threadFilter}
              onChange={(e) => setThreadFilter(e.target.value)}
              placeholder="检索往日思考、关键词或日期"
              className="tactile-input w-full rounded-[10px] py-1.5 pr-2.5 pl-8 text-[12px]"
            />
          </div>

          <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto pr-0.5">
            {groupedByDate.map(([dateKey, items]) => (
              <div key={dateKey} className="space-y-1.5">
                <div className="tabular-nums-strict flex items-center justify-between px-1 text-[11px] font-semibold text-slate-400">
                  <span>{dateKey}</span>
                  <span>{items.length} 条</span>
                </div>
                <div className="space-y-1.5">
                  {items.map((item) => {
                    const selected = item.id === activeThread.id;
                    return (
                      <div key={item.id} className="group relative">
                        <button
                          type="button"
                          onClick={() => selectThread(item.id)}
                          className={`tactile-press relative w-full rounded-[14px] p-2.5 text-left ${
                            selected ? "text-[#111318]" : "bg-[#FAF8F4]/70 text-slate-600 hover:bg-[#FAF8F4]"
                          }`}
                        >
                          {selected && (
                            <motion.span
                              layoutId="roundtable-thread-pill"
                              transition={TACTILE_SPRING}
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 rounded-[14px] bg-[#FAF8F4] ring-1 ring-[#17191D]/20 shadow-xs"
                            />
                          )}
                          <div className="relative z-10 flex items-start justify-between gap-2">
                            <span className="line-clamp-2 text-[12.5px] font-semibold leading-snug">
                              {item.title}
                            </span>
                            <span className="shrink-0 rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-500 ring-1 ring-black/6">
                              {item.sourceKind === "video"
                                ? "视频"
                                : item.sourceKind === "article"
                                  ? "文章"
                                  : "随想"}
                            </span>
                          </div>
                          <div className="relative z-10 mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-400">
                            <span className="tabular-nums-strict">{item.messages.length} 轮</span>
                            {item.synthesis && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                                已孵化出发点
                              </span>
                            )}
                            {item.archivedAt && (
                              <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                                已入库
                              </span>
                            )}
                          </div>
                        </button>
                        {rtState.threads.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteThread(item.id)}
                            aria-label={`删除思考「${item.title}」`}
                            className="tactile-press absolute right-2 bottom-2 z-20 hidden rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 group-hover:block"
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* 中栏：三层案头简报 + 组织实时辩论场 */}
        <section className="tactile-card flex min-h-0 flex-col overflow-hidden rounded-[22px] bg-white lg:col-span-5">
          {/* 顶部议题与席位状态条 */}
          <div className="shrink-0 border-b border-black/6 bg-[#FAF8F4]/80 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                type="text"
                value={activeThread.title}
                onChange={(e) =>
                  updateActiveThread((t) => ({ ...t, title: e.target.value, updatedAt: Date.now() }))
                }
                aria-label="探讨主题标题"
                className="tactile-input min-w-0 flex-1 rounded-[10px] bg-white px-2.5 py-1 text-[14px] font-bold text-[#111318]"
              />
              <button
                type="button"
                onClick={() => void handleStartOrContinueRound()}
                disabled={roundBusy}
                className="tactile-press inline-flex shrink-0 items-center gap-1.5 rounded-[11px] bg-[#17191D] px-3.5 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
              >
                {roundBusy ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Swords className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden="true" />
                )}
                <span>
                  {activeThread.messages.length === 0 ? "开启组织交锋" : "全员再来一轮"}
                </span>
              </button>
            </div>

            {/* 席位状态灯 + 案头开关 */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {activeComrades.map((c) => {
                  const st = ACCENT_STYLES[c.accent];
                  const isSpeaking = speakingComradeId === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setTargetComradeId((prev) => (prev === c.id ? "" : c.id))}
                      className={`tactile-press inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${st.badge} ${
                        isSpeaking ? "ring-2 ring-[#FF7545]/60" : ""
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${st.dot} ${
                          isSpeaking ? "animate-ping" : ""
                        }`}
                      />
                      <span>{c.name}</span>
                      {isSpeaking && <span className="text-[10px]">发言中…</span>}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setDeskBriefOpen((v) => !v)}
                className="tactile-press inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-white"
              >
                <span>{deskBriefOpen ? "收起案头" : "展开案头与视频"}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${deskBriefOpen ? "rotate-180" : ""}`}
                  aria-hidden="true"
                />
              </button>
            </div>

            {/* 可折叠三层案头输入 + 视频 VLM 识帧 */}
            <AnimatePresence initial={false}>
              {deskBriefOpen && (
                <motion.div
                  key="desk-brief"
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={TOP_DRAWER_TRANSITION}
                  className="mt-2.5 space-y-2 border-t border-black/5 pt-2.5"
                >
                  <div className="grid gap-2 sm:grid-cols-2">
                    <textarea
                      rows={2}
                      value={activeThread.observedFacts}
                      onChange={(e) => updateDeskLayer({ observedFacts: e.target.value })}
                      aria-label="看到的画面与事实"
                      placeholder="① 看到的画面 / 事实……"
                      className="tactile-input resize-none rounded-[10px] bg-white px-2.5 py-1.5 text-[12px]"
                    />
                    <textarea
                      rows={2}
                      value={activeThread.commentHighlights}
                      onChange={(e) => updateDeskLayer({ commentHighlights: e.target.value })}
                      aria-label="评论区高频声音"
                      placeholder="② 评论区高频声音 / 大家在争论什么……"
                      className="tactile-input resize-none rounded-[10px] bg-white px-2.5 py-1.5 text-[12px]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={activeThread.personalTrigger}
                      onChange={(e) => updateDeskLayer({ personalTrigger: e.target.value })}
                      aria-label="我的直觉困惑"
                      placeholder="③ 我的直觉触动 / 最想掰开问清的点……"
                      className="tactile-input min-w-[200px] flex-1 rounded-[10px] bg-white px-2.5 py-1.5 text-[12px]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleImportVideoBrief()}
                      disabled={videoBriefBusy}
                      className="tactile-press inline-flex shrink-0 items-center gap-1 rounded-[10px] bg-white px-2.5 py-1.5 text-[11.5px] font-medium text-[#111318] ring-1 ring-black/10 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {videoBriefBusy ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Video className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden="true" />
                      )}
                      <span>导视频拆简报</span>
                    </button>
                  </div>

                  {activeThread.videoBrief && (
                    <div className="rounded-[12px] bg-white p-2.5 ring-1 ring-black/6">
                      <div className="flex items-center justify-between text-[11px] text-slate-600">
                        <span className="font-semibold text-[#111318]">
                          视频案头：{activeThread.videoBrief.fileName}
                        </span>
                        <span>{activeThread.videoBrief.vlmModel ?? "4 帧视觉简报"}</span>
                      </div>
                      {activeThread.videoBrief.frames.length > 0 && (
                        <div className="mt-1.5 grid grid-cols-4 gap-1.5">
                          {activeThread.videoBrief.frames.slice(0, 4).map((fp, idx) => (
                            <img
                              key={`${fp}-${idx}`}
                              src={saiosAssetUrl(fp)}
                              alt={`参考视频帧 ${idx + 1}`}
                              className="h-12 w-full rounded-md object-cover ring-1 ring-black/6"
                            />
                          ))}
                        </div>
                      )}
                      {activeThread.videoBrief.vlmSummary && (
                        <p className="mt-1.5 text-[11.5px] leading-relaxed text-slate-600">
                          {activeThread.videoBrief.vlmSummary}
                        </p>
                      )}
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* 诚实提示条 */}
          <AnimatePresence>
            {(activeThread.errorMsg || notice) && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={MICRO_SWAP_TRANSITION}
                className={`mx-4 mt-2.5 flex shrink-0 items-center justify-between gap-2 rounded-[11px] px-3 py-2 text-[12px] ${
                  activeThread.errorMsg
                    ? "border border-rose-200 bg-rose-50 text-rose-800"
                    : "border border-emerald-200 bg-emerald-50 text-emerald-800"
                }`}
              >
                <span className="min-w-0 flex-1">{activeThread.errorMsg || notice}</span>
                {activeThread.errorMsg && onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="tactile-press shrink-0 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200"
                  >
                    检查模型设置
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* 交锋发言流 */}
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {activeThread.messages.length === 0 ? (
              <div className="flex h-full min-h-[200px] flex-col items-center justify-center rounded-[16px] border border-dashed border-black/10 bg-[#FAF8F4]/60 p-6 text-center">
                <Swords className="h-7 w-7 text-slate-400" aria-hidden="true" />
                <p className="mt-2 text-[13.5px] font-semibold text-[#111318]">
                  案头材料已备好，点击「开启组织交锋」
                </p>
                <p className="mt-1 max-w-sm text-[12px] leading-relaxed text-slate-500">
                  当前处于「{DISCUSSION_MODE_META.find((m) => m.key === activeThread.discussionMode)?.label}」模式，
                  {activeComrades.map((c) => c.name).join("、")}会按议程逐位立论、互驳并指出盲区。
                </p>
              </div>
            ) : (
              activeThread.messages.map((m) => {
                const isUser = m.roleType === "user";
                const accent = ACCENT_STYLES[m.accent ?? "slate"];
                const moveMeta = m.moveKind ? MOVE_BADGES[m.moveKind] : null;
                return (
                  <motion.article
                    key={m.id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={TACTILE_SPRING}
                    className={`relative rounded-[16px] border p-3.5 ${
                      isUser
                        ? "border-[#17191D]/15 bg-[#17191D] text-white"
                        : "border-black/6 bg-[#FAF8F4]/70 text-[#111318]"
                    }`}
                  >
                    {!isUser && (
                      <span
                        aria-hidden="true"
                        className={`absolute left-0 top-3.5 bottom-3.5 w-[3px] rounded-r-full ${accent.bar}`}
                      />
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12.5px] font-bold">{m.authorName}</span>
                        <span className={`text-[11px] ${isUser ? "text-white/70" : "text-slate-500"}`}>
                          {m.authorTitle}
                        </span>
                        {moveMeta && !isUser && (
                          <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${moveMeta.cls}`}>
                            {moveMeta.label}
                          </span>
                        )}
                        {m.replyTo && !isUser && (
                          <span className="rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-600 ring-1 ring-black/6">
                            回应 @{m.replyTo}
                          </span>
                        )}
                        <span
                          className={`tabular-nums-strict rounded px-1.5 py-0.5 text-[10px] ${
                            isUser
                              ? "bg-white/15 text-white/85"
                              : "bg-white text-slate-500 ring-1 ring-black/6"
                          }`}
                        >
                          第 {m.round} 轮
                        </span>
                        {m.model && (
                          <span className="max-w-[120px] truncate text-[10px] text-slate-400">
                            {m.model}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => handleToggleStar(m.id)}
                          aria-label={m.starred ? "取消标星金句" : "标星为出发点金句"}
                          className={`tactile-press rounded-lg p-1 ${
                            m.starred
                              ? "bg-amber-100 text-amber-600"
                              : isUser
                                ? "text-white/60 hover:bg-white/15 hover:text-white"
                                : "text-slate-400 hover:bg-white hover:text-amber-600"
                          }`}
                        >
                          <Star className={`h-3.5 w-3.5 ${m.starred ? "fill-amber-500" : ""}`} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(m)}
                          aria-label="复制该条发言"
                          className={`tactile-press rounded-lg p-1 ${
                            isUser
                              ? "text-white/60 hover:bg-white/15 hover:text-white"
                              : "text-slate-400 hover:bg-white hover:text-slate-700"
                          }`}
                        >
                          <AnimatePresence mode="wait" initial={false}>
                            {copiedId === m.id ? (
                              <motion.span
                                key="copied"
                                initial={{ scale: 0.75, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                exit={{ scale: 0.75, opacity: 0 }}
                                transition={MICRO_SWAP_TRANSITION}
                                className="inline-flex text-emerald-600"
                              >
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              </motion.span>
                            ) : (
                              <motion.span
                                key="copy"
                                initial={{ scale: 0.85, opacity: 0 }}
                                animate={{ scale: 1, opacity: 1 }}
                                exit={{ scale: 0.85, opacity: 0 }}
                                transition={MICRO_SWAP_TRANSITION}
                                className="inline-flex"
                              >
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              </motion.span>
                            )}
                          </AnimatePresence>
                        </button>
                      </div>
                    </div>

                    {m.coreClaim && !isUser && (
                      <div className="mt-2 rounded-lg bg-white px-2.5 py-1.5 text-[12px] font-semibold text-[#111318] ring-1 ring-black/6">
                        {m.coreClaim}
                      </div>
                    )}

                    <p
                      className={`mt-2 whitespace-pre-wrap text-[12.5px] leading-relaxed ${
                        isUser ? "text-white/95" : "text-slate-700"
                      }`}
                    >
                      {m.content}
                    </p>

                    {!isUser && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-black/5 pt-2">
                        <button
                          type="button"
                          disabled={roundBusy}
                          onClick={() => handleCounterPhrase(m)}
                          className="tactile-press inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200/80 hover:bg-rose-50 disabled:opacity-45"
                        >
                          <Flame className="h-3 w-3" aria-hidden="true" />
                          <span>让反方怼这句</span>
                        </button>
                        <button
                          type="button"
                          disabled={roundBusy}
                          onClick={() => handleAskCase(m)}
                          className="tactile-press inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-medium text-slate-700 ring-1 ring-black/8 hover:bg-slate-50 disabled:opacity-45"
                        >
                          <HelpCircle className="h-3 w-3" aria-hidden="true" />
                          <span>举现实案例</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setTargetComradeId(m.authorId)}
                          className="tactile-press inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-medium text-slate-600 ring-1 ring-black/8 hover:bg-slate-50"
                        >
                          <AtSign className="h-3 w-3" aria-hidden="true" />
                          <span>点名追问</span>
                        </button>
                      </div>
                    )}
                  </motion.article>
                );
              })
            )}
            <div ref={feedEndRef} />
          </div>

          {/* 主持人插话区 */}
          <div className="shrink-0 border-t border-black/6 bg-[#FAF8F4]/80 p-3">
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-500">回应对象：</span>
              <button
                type="button"
                onClick={() => setTargetComradeId("")}
                className={`tactile-press rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  !targetComradeId
                    ? "bg-[#17191D] text-white"
                    : "bg-white text-slate-600 ring-1 ring-black/8"
                }`}
              >
                全体同志
              </button>
              {activeComrades.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setTargetComradeId(c.id)}
                  className={`tactile-press rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    targetComradeId === c.id
                      ? "bg-[#17191D] text-white"
                      : "bg-white text-slate-600 ring-1 ring-black/8"
                  }`}
                >
                  @{c.name}
                </button>
              ))}
            </div>
            <div className="flex items-end gap-2">
              <textarea
                rows={2}
                value={hostInput}
                onChange={(e) => setHostInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (hostInput.trim()) void handleStartOrContinueRound();
                  }
                }}
                placeholder="作为主持人插话、驳斥某位同志，或抛一个反直觉追问……（Enter 发送）"
                className="tactile-input min-h-[50px] flex-1 resize-none rounded-[12px] bg-white px-3 py-2 text-[12.5px]"
              />
              <button
                type="button"
                onClick={() => void handleStartOrContinueRound()}
                disabled={roundBusy || !hostInput.trim()}
                className="tactile-press inline-flex h-[40px] shrink-0 items-center gap-1.5 rounded-[12px] bg-[#17191D] px-3.5 text-[12px] font-semibold text-white disabled:opacity-40"
              >
                {roundBusy ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>发言</span>
              </button>
            </div>
          </div>
        </section>

        {/* 右栏：张力图谱 & 作品胚胎孵化台 */}
        <aside className="tactile-card flex min-h-0 flex-col overflow-hidden rounded-[22px] bg-white lg:col-span-4">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-black/6 px-4 py-3">
            <div className="inline-flex rounded-full bg-[#F4F3F0] p-1">
              {(
                [
                  { key: "tension", label: "张力与分歧" },
                  { key: "embryo", label: "作品胚胎工坊" },
                ] as const
              ).map((tab) => {
                const active = rightTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setRightTab(tab.key)}
                    className={`relative rounded-full px-3 py-1 text-[11.5px] font-semibold transition-colors ${
                      active ? "text-white" : "text-slate-600 hover:text-[#111318]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="roundtable-right-panel"
                        transition={TACTILE_SPRING}
                        className="absolute inset-0 rounded-full bg-[#17191D]"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => void handleSynthesize()}
              disabled={synthBusy || roundBusy || activeThread.messages.length === 0}
              className="tactile-press inline-flex items-center gap-1.5 rounded-[11px] bg-[#17191D] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
            >
              {synthBusy ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Wand2 className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden="true" />
              )}
              <span>提炼出发点</span>
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4">
            {!activeThread.synthesis ? (
              <div className="space-y-3">
                <section className="rounded-[16px] bg-[#FAF8F4] p-3 ring-1 ring-black/5">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-[12px] font-semibold">
                      <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-500" aria-hidden="true" />
                      主持人标星金句
                    </span>
                    <span className="tabular-nums-strict text-[11px] text-slate-500">
                      {starredMessages.length} 条
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11.5px] text-slate-500">
                    在中间辩论流点亮金句，再点上方「提炼出发点」，这里会产出对峙图谱与可直接编辑的图文/分镜胚胎。
                  </p>
                </section>
                <div className="rounded-[16px] border border-dashed border-black/10 p-6 text-center">
                  <Sparkles className="mx-auto h-5 w-5 text-slate-400" aria-hidden="true" />
                  <p className="mt-2 text-[12.5px] font-medium text-slate-700">
                    交锋满 1 轮后点右上角「提炼出发点」
                  </p>
                </div>
              </div>
            ) : (
              <AnimatePresence mode="wait">
                {rightTab === "tension" ? (
                  <motion.div
                    key="panel-tension"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={MICRO_SWAP_TRANSITION}
                    className="space-y-3.5"
                  >
                    {/* 对峙分歧卡片（支持就单一分歧再辩一轮） */}
                    {activeThread.synthesis.clashes.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-[11.5px] font-semibold text-[#C84E24]">
                          核心交锋对峙（点击加赛一轮）
                        </div>
                        {activeThread.synthesis.clashes.map((cl) => (
                          <div
                            key={cl.id}
                            className="rounded-[14px] border border-[#FF7545]/20 bg-[#FFF8F5] p-3"
                          >
                            <div className="text-[12.5px] font-bold text-[#111318]">{cl.topic}</div>
                            <div className="mt-2 grid gap-1.5 text-[11.5px]">
                              <div className="rounded-lg bg-white px-2.5 py-1.5 text-slate-700 ring-1 ring-black/5">
                                <span className="font-semibold text-[#C84E24]">一方：</span>
                                {cl.sideA}
                              </div>
                              <div className="rounded-lg bg-white px-2.5 py-1.5 text-slate-700 ring-1 ring-black/5">
                                <span className="font-semibold text-[#3B49C8]">对峙：</span>
                                {cl.sideB}
                              </div>
                            </div>
                            <div className="mt-2 flex justify-end">
                              <button
                                type="button"
                                disabled={roundBusy}
                                onClick={() =>
                                  void handleStartOrContinueRound(
                                    `就「${cl.topic}」这一核心分歧再深辩一轮：${cl.sideA} 与 ${cl.sideB} 谁能成立，关键判据是什么？`,
                                  )
                                }
                                className="tactile-press inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-[11px] font-semibold text-[#111318] ring-1 ring-black/10 hover:bg-slate-50 disabled:opacity-45"
                              >
                                <Swords className="h-3 w-3 text-[#FF7545]" aria-hidden="true" />
                                <span>就该分歧加赛一轮</span>
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* 可勾选带入下游作品的共识 */}
                    <div className="rounded-[14px] bg-[#FAF8F4] p-3">
                      <div className="mb-1.5 flex items-center justify-between text-[11.5px] font-semibold text-emerald-700">
                        <span>勾选并带入下游创作的组织共识</span>
                        <span className="tabular-nums-strict text-[11px] text-slate-500">
                          {(activeThread.synthesis.selectedConsensusIndices ?? activeThread.synthesis.consensus.map((_, i) => i)).length}/{activeThread.synthesis.consensus.length}
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {activeThread.synthesis.consensus.map((item, idx) => {
                          const checked = (
                            activeThread.synthesis?.selectedConsensusIndices ??
                            activeThread.synthesis?.consensus.map((_, i) => i) ??
                            []
                          ).includes(idx);
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => handleToggleConsensusIndex(idx)}
                              className="tactile-press flex w-full items-start gap-2 rounded-lg bg-white px-2.5 py-2 text-left text-[12px] leading-relaxed text-slate-700 ring-1 ring-black/5"
                            >
                              <span
                                className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded ${
                                  checked ? "bg-[#17191D] text-white" : "border border-slate-300"
                                }`}
                              >
                                {checked && <Check className="h-3 w-3" aria-hidden="true" />}
                              </span>
                              <span className="min-w-0 flex-1">{item}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* 未解之问（点一下填入插话框） */}
                    {activeThread.synthesis.unresolvedQuestions.length > 0 && (
                      <div className="rounded-[14px] bg-[#FAF8F4] p-3">
                        <div className="mb-1.5 text-[11.5px] font-semibold text-slate-600">
                          尚未彻底聊透的追问（点击填入提问框）
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {activeThread.synthesis.unresolvedQuestions.map((q, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => setHostInput(q)}
                              className="tactile-press rounded-lg bg-white px-2.5 py-1 text-left text-[11.5px] text-slate-700 ring-1 ring-black/8 hover:bg-slate-50"
                            >
                              {q}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 主持人标星金句 */}
                    {starredMessages.length > 0 && (
                      <div className="rounded-[14px] bg-[#FAF8F4] p-3">
                        <div className="mb-1.5 text-[11.5px] font-semibold text-amber-700">
                          已标星金句（将随作品包带出）
                        </div>
                        <ul className="space-y-1.5">
                          {starredMessages.map((s) => (
                            <li key={s.id} className="rounded-lg bg-white px-2.5 py-1.5 text-[11.5px] text-slate-700 ring-1 ring-black/5">
                              <span className="font-semibold text-[#111318]">{s.authorName}：</span>
                              {s.content}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </motion.div>
                ) : (
                  <motion.div
                    key="panel-embryo"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -4 }}
                    transition={MICRO_SWAP_TRANSITION}
                    className="space-y-3"
                  >
                    <div>
                      <div className="mb-1.5 text-[11.5px] font-semibold text-slate-500">
                        点选立意标题
                      </div>
                      <div className="space-y-1.5">
                        {activeThread.synthesis.titleCandidates.map((cand) => {
                          const active = chosenTitle === cand;
                          return (
                            <button
                              key={cand}
                              type="button"
                              onClick={() => setSelectedTitle(cand)}
                              className={`tactile-press flex w-full items-center justify-between gap-2 rounded-[11px] px-3 py-2 text-left text-[12px] font-medium ${
                                active
                                  ? "bg-[#17191D] text-white"
                                  : "bg-[#FAF8F4] text-[#111318] hover:bg-slate-100"
                              }`}
                            >
                              <span className="min-w-0 flex-1">{cand}</span>
                              {active && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 text-[11.5px] font-semibold text-slate-500">
                        开篇钩子（可直接编辑微调）
                      </div>
                      <input
                        type="text"
                        value={activeThread.synthesis.hook}
                        onChange={(e) =>
                          updateActiveThread((t) =>
                            t.synthesis
                              ? { ...t, synthesis: { ...t.synthesis, hook: e.target.value } }
                              : t,
                          )
                        }
                        className="tactile-input w-full rounded-[10px] px-2.5 py-1.5 text-[12.5px] font-medium"
                      />
                    </div>

                    <div className="inline-flex rounded-full bg-[#F4F3F0] p-1">
                      {(
                        [
                          { key: "editorial", label: "图文大纲胚胎" },
                          { key: "video", label: "短视频分镜口播" },
                        ] as const
                      ).map((tab) => {
                        const active = embryoKind === tab.key;
                        return (
                          <button
                            key={tab.key}
                            type="button"
                            onClick={() => setEmbryoKind(tab.key)}
                            className={`relative rounded-full px-3 py-1 text-[11.5px] font-medium transition-colors ${
                              active ? "text-white" : "text-slate-600 hover:text-[#111318]"
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="roundtable-embryo-kind"
                                transition={TACTILE_SPRING}
                                className="absolute inset-0 rounded-full bg-[#17191D]"
                              />
                            )}
                            <span className="relative z-10">{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {embryoKind === "editorial" ? (
                      <div className="space-y-1.5">
                        {activeThread.synthesis.editorialOutline.map((line, i) => (
                          <textarea
                            key={i}
                            rows={2}
                            value={line}
                            onChange={(e) =>
                              updateActiveThread((t) => {
                                if (!t.synthesis) return t;
                                const next = [...t.synthesis.editorialOutline];
                                next[i] = e.target.value;
                                return {
                                  ...t,
                                  synthesis: { ...t.synthesis, editorialOutline: next },
                                };
                              })
                            }
                            className="tactile-input w-full resize-none rounded-[10px] px-2.5 py-1.5 text-[12px] leading-relaxed"
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {activeThread.synthesis.videoSceneDrafts.length > 0 ? (
                          activeThread.synthesis.videoSceneDrafts.map((sc, i) => (
                            <div
                              key={sc.id}
                              className="rounded-[12px] bg-[#FAF8F4] p-2.5 ring-1 ring-black/6"
                            >
                              <div className="flex items-center justify-between text-[11.5px] font-semibold text-[#111318]">
                                <span>{sc.title}</span>
                                <span className="tabular-nums-strict rounded bg-white px-1.5 py-0.5 text-[10.5px] text-slate-600">
                                  {sc.durationSec}s
                                </span>
                              </div>
                              <div className="mt-1 text-[11px] text-slate-500">
                                画面：{sc.visual}
                              </div>
                              <textarea
                                rows={2}
                                value={sc.narration}
                                onChange={(e) =>
                                  updateActiveThread((t) => {
                                    if (!t.synthesis) return t;
                                    const next = t.synthesis.videoSceneDrafts.map((item, idx) =>
                                      idx === i ? { ...item, narration: e.target.value } : item,
                                    );
                                    return {
                                      ...t,
                                      synthesis: { ...t.synthesis, videoSceneDrafts: next },
                                    };
                                  })
                                }
                                className="tactile-input mt-1.5 w-full resize-none rounded-[8px] bg-white px-2 py-1 text-[12px]"
                              />
                            </div>
                          ))
                        ) : (
                          <div className="rounded-[12px] bg-[#FAF8F4] p-3 text-[12px] text-slate-700">
                            {activeThread.synthesis.videoVisualNotes.join("\n")}
                          </div>
                        )}
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            )}
          </div>

          {/* 底部直达创作工坊 */}
          <div className="grid shrink-0 grid-cols-2 gap-2 border-t border-black/6 bg-[#FAF8F4]/80 p-3">
            <button
              type="button"
              onClick={() =>
                onHandoffToEditorial(buildEditorialHandoffFromThread(activeThread, chosenTitle))
              }
              className="tactile-press inline-flex items-center justify-center gap-1.5 rounded-[11px] bg-white px-3 py-2 text-[12px] font-semibold text-[#111318] ring-1 ring-black/10 hover:bg-slate-50"
            >
              <BookOpen className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden="true" />
              <span>送去图文工坊</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onHandoffToVideoOs(buildVideoOsProjectFromThread(activeThread, chosenTitle))
              }
              className="tactile-press inline-flex items-center justify-center gap-1.5 rounded-[11px] bg-[#17191D] px-3 py-2 text-[12px] font-semibold text-white hover:opacity-92"
            >
              <Film className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden="true" />
              <span>转为视频工程</span>
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
