import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { analyzeTopicWithAI } from "../services/topicAnalysisService";
import {
  buildManualTopic,
  fetchLiveHotTopics,
  loadAllTopics,
  mapLiveDtoToTopic,
  saveTopicDiscoveryState,
  type CreateManualTopicInput,
  type HotSourceStatus,
  type TopicDiscoveryPersistedState,
} from "../services/topicService";
import type {
  Topic,
  TopicCategory,
  TopicSortBy,
  TopicSourceTab,
} from "../types/topic";

export interface UseTopicsFilters {
  sourceTab: TopicSourceTab;
  category: TopicCategory | "全部";
  searchInput: string;
  sortBy: TopicSortBy;
}

export function filterAndSortTopics(
  topics: Topic[],
  filters: {
    sourceTab: TopicSourceTab;
    category: TopicCategory | "全部";
    debouncedQuery: string;
    sortBy: TopicSortBy;
  },
): Topic[] {
  const q = filters.debouncedQuery.trim().toLowerCase();

  const filtered = topics.filter((topic) => {
    if (filters.sourceTab === "douyin" && topic.platform !== "douyin") return false;
    if (filters.sourceTab === "xiaohongshu" && topic.platform !== "xiaohongshu") return false;
    if (filters.sourceTab === "low-follower" && !topic.isLowFollowerViral) return false;
    if (filters.sourceTab === "hotspot" && !topic.isHotspot) return false;
    if (filters.sourceTab === "favorites" && !topic.collected) return false;

    if (filters.category !== "全部" && topic.category !== filters.category) return false;

    if (q) {
      const hay = [
        topic.title,
        topic.summary,
        topic.hook,
        topic.category,
        topic.authorName ?? "",
        topic.notes ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (filters.sortBy) {
      case "favoriteRatio":
        return (b.favoriteRatio ?? -1) - (a.favoriteRatio ?? -1);
      case "likes":
        return (b.likes ?? -1) - (a.likes ?? -1);
      case "latest":
        return b.publishedAt - a.publishedAt;
      case "popularity":
      default:
        // 用户手动新建的排在综合热度最前或按综合热度降序
        if (a.sourceType === "manual" && b.sourceType !== "manual") return -1;
        if (b.sourceType === "manual" && a.sourceType !== "manual") return 1;
        return b.popularityScore - a.popularityScore;
    }
  });
}

export function useTopics() {
  const [topics, setTopics] = useState<Topic[]>([]);
  const [loading, setLoading] = useState(true);
  const [liveRefreshing, setLiveRefreshing] = useState(false);
  const [hasLiveData, setHasLiveData] = useState(false);
  const [liveSources, setLiveSources] = useState<HotSourceStatus[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [sourceTab, setSourceTab] = useState<TopicSourceTab>("all");
  const [category, setCategory] = useState<TopicCategory | "全部">("全部");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [sortBy, setSortBy] = useState<TopicSortBy>("popularity");

  const persistedRef = useRef<TopicDiscoveryPersistedState>({
    version: 1,
    favoriteIds: [],
    manualTopics: [],
    deletedIds: [],
    analysisCache: {},
  });

  // 搜索防抖（220ms）
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput), 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const refreshLiveTopics = useCallback(async (silent = false): Promise<{ count: number; error?: string }> => {
    setLiveRefreshing(true);
    try {
      const res = await fetchLiveHotTopics(8);
      if (!res?.items?.length) {
        return { count: 0, error: "公开热榜暂未返回数据，请稍后重试" };
      }
      const mapped = res.items.map(mapLiveDtoToTopic);
      const nextState: TopicDiscoveryPersistedState = {
        ...persistedRef.current,
        liveTopics: mapped,
        liveFetchedAt: res.fetchedAt,
        liveSources: res.sources,
      };
      persistedRef.current = nextState;
      await saveTopicDiscoveryState(nextState);
      setLiveSources(res.sources);
      setHasLiveData(true);
      const favSet = new Set(nextState.favoriteIds);
      const deletedSet = new Set(nextState.deletedIds);
      const merged = [
        ...nextState.manualTopics.filter((t) => !deletedSet.has(t.id)),
        ...mapped.filter((t) => !deletedSet.has(t.id)),
      ].map((t) => {
        const cached = nextState.analysisCache[t.id] ?? t.analysis ?? null;
        return {
          ...t,
          collected: favSet.has(t.id),
          analysis: cached,
          analysisStatus: cached ? ("done" as const) : ("idle" as const),
        };
      });
      setTopics(merged);
      return { count: mapped.length };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "实时热榜刷新失败";
      if (!silent) setError(null);
      return { count: 0, error: msg };
    } finally {
      setLiveRefreshing(false);
    }
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { topics: loaded, state, hasLiveData: isLive } = await loadAllTopics();
      persistedRef.current = state;
      setTopics(loaded);
      setHasLiveData(isLive);
      setLiveSources(state.liveSources ?? []);
      // 若无缓存或缓存超过 15 分钟，自动拉取免登录公开实时热榜
      const stale = !state.liveFetchedAt || Date.now() - state.liveFetchedAt > 15 * 60 * 1000;
      if (!isLive || stale) {
        void refreshLiveTopics(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载选题列表失败");
    } finally {
      setLoading(false);
    }
  }, [refreshLiveTopics]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const persist = useCallback(async (nextState: TopicDiscoveryPersistedState) => {
    persistedRef.current = nextState;
    try {
      await saveTopicDiscoveryState(nextState);
    } catch {
      // 忽略写入失败以避免打断当前浏览，错误由调用方按需提示
    }
  }, []);

  const toggleFavorite = useCallback(
    async (topicId: string): Promise<boolean> => {
      const current = persistedRef.current;
      const exists = current.favoriteIds.includes(topicId);
      const nextFavs = exists
        ? current.favoriteIds.filter((id) => id !== topicId)
        : [topicId, ...current.favoriteIds];

      setTopics((prev) =>
        prev.map((t) => (t.id === topicId ? { ...t, collected: !exists } : t)),
      );
      await persist({ ...current, favoriteIds: nextFavs });
      return !exists;
    },
    [persist],
  );

  const createTopic = useCallback(
    async (input: CreateManualTopicInput): Promise<{ ok: boolean; topic?: Topic; error?: string }> => {
      const cleanTitle = input.title.trim();
      if (!cleanTitle) {
        return { ok: false, error: "选题标题不能为空" };
      }
      // 防重复创建：同名选题校验
      const dup = topics.find(
        (t) => t.title.trim().toLowerCase() === cleanTitle.toLowerCase(),
      );
      if (dup) {
        return { ok: false, error: "列表中已存在相同标题的选题，请勿重复创建" };
      }

      const nextTopic = buildManualTopic(input);
      const current = persistedRef.current;
      const nextState: TopicDiscoveryPersistedState = {
        ...current,
        manualTopics: [nextTopic, ...current.manualTopics],
        favoriteIds: current.favoriteIds.includes(nextTopic.id)
          ? current.favoriteIds
          : [nextTopic.id, ...current.favoriteIds],
      };

      setTopics((prev) => [nextTopic, ...prev]);
      await persist(nextState);
      return { ok: true, topic: nextTopic };
    },
    [persist, topics],
  );

  const deleteTopic = useCallback(
    async (topicId: string) => {
      const current = persistedRef.current;
      const nextState: TopicDiscoveryPersistedState = {
        ...current,
        manualTopics: current.manualTopics.filter((t) => t.id !== topicId),
        favoriteIds: current.favoriteIds.filter((id) => id !== topicId),
        deletedIds: current.deletedIds.includes(topicId)
          ? current.deletedIds
          : [...current.deletedIds, topicId],
      };
      setTopics((prev) => prev.filter((t) => t.id !== topicId));
      await persist(nextState);
    },
    [persist],
  );

  const runAnalysis = useCallback(
    async (topicId: string, forceRefresh = false) => {
      const target = topics.find((t) => t.id === topicId);
      if (!target) return;
      if (!forceRefresh && target.analysis && target.analysisStatus === "done") return;

      setTopics((prev) =>
        prev.map((t) =>
          t.id === topicId ? { ...t, analysisStatus: "analyzing", analysisError: null } : t,
        ),
      );

      try {
        const result = await analyzeTopicWithAI(target);
        setTopics((prev) =>
          prev.map((t) =>
            t.id === topicId
              ? { ...t, analysisStatus: "done", analysis: result, analysisError: null }
              : t,
          ),
        );
        const current = persistedRef.current;
        await persist({
          ...current,
          analysisCache: { ...current.analysisCache, [topicId]: result },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setTopics((prev) =>
          prev.map((t) =>
            t.id === topicId ? { ...t, analysisStatus: "error", analysisError: msg } : t,
          ),
        );
      }
    },
    [persist, topics],
  );

  const visibleTopics = useMemo(
    () =>
      filterAndSortTopics(topics, {
        sourceTab,
        category,
        debouncedQuery,
        sortBy,
      }),
    [topics, sourceTab, category, debouncedQuery, sortBy],
  );

  const clearAllFilters = useCallback(() => {
    setSourceTab("all");
    setCategory("全部");
    setSearchInput("");
    setDebouncedQuery("");
  }, []);

  const favoriteCount = useMemo(() => topics.filter((t) => t.collected).length, [topics]);

  const liveStatusText = useMemo(() => {
    if (liveRefreshing) return "正在拉取免登录官方公开热榜…";
    if (!hasLiveData) return "离线演示样例（点击「刷新实时热榜」拉取真实公开榜单）";
    const okParts = liveSources.filter((s) => s.ok && s.count > 0).map((s) => `${s.name} ${s.count}`);
    return okParts.length
      ? `实时公开热榜（${okParts.join(" · ")} · 免登录 0 封号风险）`
      : "实时公开热榜（免登录 0 封号风险）";
  }, [hasLiveData, liveRefreshing, liveSources]);

  return {
    topics,
    visibleTopics,
    loading,
    liveRefreshing,
    hasLiveData,
    liveStatusText,
    refreshLiveTopics,
    error,
    reload,
    sourceTab,
    setSourceTab,
    category,
    setCategory,
    searchInput,
    setSearchInput,
    sortBy,
    setSortBy,
    favoriteCount,
    toggleFavorite,
    createTopic,
    deleteTopic,
    runAnalysis,
    clearAllFilters,
  };
}
