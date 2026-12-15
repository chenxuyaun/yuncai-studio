import { useCallback, useState } from "react";
import { Check, Download, FolderOpen, KeyRound, Plus, RefreshCw, Shield, Trash2, X } from "lucide-react";
import "../settings-redesign.css";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  type DshRuntimeStatus,
  type ResourcesOverviewData,
  type SystemMetrics,
  applySaiosTheme,
  downloadTextFile,
  formatBytes,
  navigateSaios,
  saiosRpc,
  useSaiosInit,
} from "../saios-api";

interface ProviderItem {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  kind: string;
  provider: string;
  modelTts?: string;
  hasKey: boolean;
}

interface ModelProvidersPayload {
  providers: ProviderItem[];
  defaultId: string;
  imageId: string;
  videoId?: string;
}

interface VolcengineState {
  configured: boolean;
  model: string;
  url: string;
}

interface BridgeProviderState {
  configured: boolean;
  provider: string;
  connected: boolean;
  url: string;
  origin: string;
}

interface JevState {
  configured: boolean;
  origin: string;
  enabled: boolean;
  baseUrl?: string;
  base_url?: string;
  model: string;
}

interface AutoCutEnvDiagnostics {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  speechConfigured: boolean;
  jevConfigured: boolean;
  jevEnabled: boolean;
  jevModel: string;
}

interface NleServiceDiag {
  configured: boolean;
  providerLabel: string;
  protocol: string;
  model: string;
  mockMode: boolean;
  reason?: string;
}

interface NleVideoJobDiagItem {
  jobId: string;
  status: string;
  provider: string;
  shotId?: string;
  updatedAt?: number;
}

const SETTINGS_TABS = ["账号与环境", "外观主题", "模型管理", "存储与算力", "DSH 与安全"];

export function SaiosSettingsPage({ onNavigate, onModelsChanged }: {
  onNavigate?: (page: string) => void;
  onModelsChanged?: () => Promise<void>;
} = {}) {
  const [tab, setTab] = useState(SETTINGS_TABS[2]);
  const [mode, setMode] = useState(() => localStorage.getItem("saios:mode") || "深色");
  const [accent, setAccent] = useState(() => localStorage.getItem("saios:accent") || "星紫");
  const [appInfo, setAppInfo] = useState<{ version: string; dataDir: string; provider: string; providerConnected: boolean } | null>(null);
  const [modelState, setModelState] = useState<ModelProvidersPayload>({ providers: [], defaultId: "", imageId: "", videoId: "" });
  const [providerMode, setProviderMode] = useState<string>("auto");
  const [dsh, setDsh] = useState<DshRuntimeStatus | null>(null);
  const [sys, setSys] = useState<SystemMetrics | null>(null);
  const [resData, setResData] = useState<ResourcesOverviewData | null>(null);
  const [volc, setVolc] = useState<VolcengineState | null>(null);
  const [bridgeSt, setBridgeSt] = useState<BridgeProviderState | null>(null);
  const [jev, setJev] = useState<JevState | null>(null);
  const [mediaDiag, setMediaDiag] = useState<AutoCutEnvDiagnostics | null>(null);
  const [videoSvcDiag, setVideoSvcDiag] = useState<NleServiceDiag | null>(null);
  const [videoJobsDiag, setVideoJobsDiag] = useState<NleVideoJobDiagItem[]>([]);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");
  // 本地更新（顶栏更新入口收口后，更新检查放在系统设置里）
  const [updateInfo, setUpdateInfo] = useState<{
    hasUpdate: boolean;
    canAutoApply: boolean;
    installerName?: string | null;
    reason?: string;
  } | null>(null);
  const [updating, setUpdating] = useState(false);

  // 模型服务表单弹窗
  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [fetchingCatalog, setFetchingCatalog] = useState(false);
  const [modalError, setModalError] = useState("");
  const [modalNotice, setModalNotice] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newBaseUrl, setNewBaseUrl] = useState("http://127.0.0.1:3425/v1");
  const [newModel, setNewModel] = useState("");
  const [newModelTts, setNewModelTts] = useState("");
  const [newKind, setNewKind] = useState("chat");
  const [newKey, setNewKey] = useState("");
  const [catalogModels, setCatalogModels] = useState<string[]>([]);

  // Ark / Bridge / JEV 表单
  const [arkKey, setArkKey] = useState("");
  const [arkModel, setArkModel] = useState("");
  const [arkUrl, setArkUrl] = useState("");
  const [brToken, setBrToken] = useState("");
  const [brUrl, setBrUrl] = useState("");
  const [jevKey, setJevKey] = useState("");
  const [jevUrl, setJevUrl] = useState("");
  const [jevModel, setJevModel] = useState("");
  const [jevEnabled, setJevEnabled] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [info, models, pMode, dshSt, metrics, resInfo, vSt, br, jSt, mDiag, vSvc, vJobs] = await Promise.all([
        saiosRpc<typeof appInfo>("app_info"),
        saiosRpc<ModelProvidersPayload>("model_providers"),
        saiosRpc<string>("get_provider_mode"),
        saiosRpc<DshRuntimeStatus>("dsh_status"),
        saiosRpc<SystemMetrics>("system_metrics"),
        saiosRpc<ResourcesOverviewData>("saios_resources_overview"),
        saiosRpc<VolcengineState>("volcengine_state").catch(() => null),
        saiosRpc<BridgeProviderState>("provider_state").catch(() => null),
        saiosRpc<JevState>("jev_state").catch(() => null),
        saiosRpc<AutoCutEnvDiagnostics>("autocut_capabilities").catch(() => null),
        saiosRpc<NleServiceDiag>("nle_probe_video_service").catch(() => null),
        saiosRpc<NleVideoJobDiagItem[]>("nle_list_video_jobs").catch(() => []),
      ]);
      setError("");
      setAppInfo(info);
      setModelState(models);
      setProviderMode(pMode);
      setDsh(dshSt);
      setSys(metrics);
      setResData(resInfo);
      setMediaDiag(mDiag);
      setVideoSvcDiag(vSvc);
      setVideoJobsDiag(Array.isArray(vJobs) ? vJobs : []);
      if (vSt) {
        setVolc(vSt);
        setArkModel(vSt.model || "");
        setArkUrl(vSt.url || "");
      }
      if (br) {
        setBridgeSt(br);
        setBrUrl(br.url || "http://127.0.0.1:8792");
      }
      if (jSt) {
        setJev(jSt);
        setJevEnabled(Boolean(jSt.enabled));
        setJevUrl(jSt.baseUrl || jSt.base_url || "");
        setJevModel(jSt.model || "");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loading = useSaiosInit(loadAll);

  const updateThemeMode = (nextMode: string) => {
    setMode(nextMode);
    localStorage.setItem("saios:mode", nextMode);
    applySaiosTheme(nextMode, undefined);
    setStatusMsg(`已切换界面模式：${nextMode}`);
  };

  const updateThemeAccent = (nextAccent: string) => {
    setAccent(nextAccent);
    localStorage.setItem("saios:accent", nextAccent);
    applySaiosTheme(undefined, nextAccent);
    setStatusMsg(`已切换主题色：${nextAccent}`);
  };

  const handleToggleProviderMode = async (next: string) => {
    try {
      const m = await saiosRpc<string>("set_provider_mode", { mode: next });
      setProviderMode(m);
      setStatusMsg(`生图运行模式已切换为：${m === "mock" ? "演练模式 (零费用)" : "自动模式 (真实服务)"}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const openCreateProviderModal = () => {
    setEditingId(null);
    setNewName("");
    setNewBaseUrl("http://127.0.0.1:3425/v1");
    setNewModel("");
    setNewModelTts("");
    setNewKind("chat");
    setNewKey("");
    setCatalogModels([]);
    setModalError("");
    setModalNotice("");
    setProviderModalOpen(true);
  };

  const openEditProviderModal = (p: ProviderItem) => {
    setEditingId(p.id);
    setNewName(p.name);
    setNewBaseUrl(p.baseUrl);
    setNewModel(p.model);
    setNewModelTts(p.modelTts || "");
    setNewKind(p.kind || "chat");
    setNewKey("");
    setCatalogModels([]);
    setModalError("");
    setModalNotice("");
    setProviderModalOpen(true);
  };

  const handleSaveProvider = async () => {
    if (savingProvider) return;
    if (!newName.trim() || !newBaseUrl.trim() || !newModel.trim()) {
      setModalError("请填写服务名称、Base URL 与模型名");
      return;
    }
    setSavingProvider(true);
    try {
      setError("");
      setModalError("");
      const res = await saiosRpc<ModelProvidersPayload>("save_model_provider", {
        id: editingId,
        name: newName.trim(),
        baseUrl: newBaseUrl.trim(),
        model: newModel.trim(),
        kind: newKind,
        provider: "",
        key: newKey.trim() || null,
        makeDefault: editingId ? false : newKind === "chat",
        modelTts: newKind === "speech" ? newModelTts.trim() || null : null,
      });
      setModelState(res);
      setEditingId(null);
      setNewName("");
      setNewModel("");
      setNewModelTts("");
      setNewKey("");
      setCatalogModels([]);
      setProviderModalOpen(false);
      setStatusMsg(newKind === "video" ? "视频模型服务已保存，密钥已安全存入系统凭据库" : "模型服务已保存，密钥已安全存入系统凭据库");
      await onModelsChanged?.();
    } catch (e) {
      setModalError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingProvider(false);
    }
  };

  const handleFetchCatalog = async () => {
    if (!newBaseUrl.trim()) {
      setModalError("请先填写 Base URL");
      return;
    }
    setFetchingCatalog(true);
    try {
      setError("");
      setModalError("");
      setModalNotice("");
      const res = await saiosRpc<string[] | { models?: string[]; count?: number }>("fetch_model_catalog", {
        baseUrl: newBaseUrl.trim(),
        key: newKey.trim(),
      });
      const list = Array.isArray(res) ? res : Array.isArray(res?.models) ? res.models : [];
      setCatalogModels(list);
      if (list.length > 0 && (!newModel || !list.includes(newModel))) {
        setNewModel(list[0]);
      }
      const msg =
        list.length > 0
          ? `已探测到 ${list.length} 个可用模型，可在下方下拉框选择`
          : "接口返回了空列表，请手动填写模型 ID";
      setModalNotice(msg);
      setStatusMsg(msg);
    } catch (e) {
      setCatalogModels([]);
      setModalNotice("");
      setModalError(e instanceof Error ? e.message : String(e));
    } finally {
      setFetchingCatalog(false);
    }
  };

  const handleSelectVideoProvider = async (id: string, name: string) => {
    try {
      setError("");
      const result = await saiosRpc<ModelProvidersPayload>("set_video_provider", { id });
      setModelState(result);
      setStatusMsg(`已将「${name}」设为默认视频服务`);
      await onModelsChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleTestProvider = async (id: string, name: string) => {
    try {
      setError("");
      const res = await saiosRpc<{ ok: boolean; count: number; found: boolean }>("test_model_provider", { id });
      setStatusMsg(`${name} 连通测试成功：发现 ${res.count} 个模型（当前模型${res.found ? "在列表中" : "未出现在标准列表"}）`);
    } catch (e) {
      setError(`${name} 测试失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleSaveVolcengine = async () => {
    try {
      setError("");
      const st = await saiosRpc<VolcengineState>("save_volcengine", {
        key: arkKey.trim(),
        model: arkModel.trim(),
        url: arkUrl.trim(),
      });
      setVolc(st);
      setArkKey("");
      setStatusMsg("火山方舟配置已存至系统凭据库");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSaveBridge = async () => {
    try {
      setError("");
      const st = await saiosRpc<BridgeProviderState>("save_provider", {
        token: brToken.trim(),
        url: brUrl.trim(),
      });
      setBridgeSt(st);
      setBrToken("");
      setStatusMsg("媒体桥配置已保存并生效");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSaveJev = async () => {
    try {
      setError("");
      const st = await saiosRpc<JevState>("save_jev", {
        key: jevKey.trim() || null,
        enabled: jevEnabled,
        baseUrl: jevUrl.trim(),
        model: jevModel.trim(),
      });
      setJev(st);
      setJevKey("");
      setStatusMsg("JEV 决策层配置已保存");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportSettings = () => {
    const snapshot = {
      exportedAt: new Date().toISOString(),
      appInfo,
      providerMode,
      theme: { mode, accent },
      providers: modelState.providers.map(({ hasKey, ...rest }) => ({ ...rest, hasKey })),
      volcengine: volc,
      bridge: bridgeSt,
      jev,
      dshStatus: dsh,
    };
    downloadTextFile("yuncai-saios-config.json", JSON.stringify(snapshot, null, 2), "application/json");
    setStatusMsg("已导出脱敏配置 JSON（不含任何密钥）");
  };

  const handleBootDshWeb = async () => {
    try {
      const res = await saiosRpc<{ message: string; url: string }>("dsh_web_ensure");
      setStatusMsg(res.message);
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="saios-settings-page" style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">系统设置</h1>
          <p className="saios-page-subtitle">真实连接本地数据目录、系统凭据库（Ark / 媒体桥 / JEV / 模型中心）与 DeepSeek Harness</p>
        </div>
        <button type="button" onClick={() => void loadAll()} className="saios-btn-ghost is-sm">
          <RefreshCw size={13} /> 刷新环境
        </button>
      </div>

      {statusMsg && (
        <div className="saios-subcard" style={{ borderColor: "rgb(40 120 88 / 30%)", padding: "8px 12px", fontSize: 12, color: "var(--saios-emerald)" }}>
          <Check size={13} style={{ display: "inline", marginRight: 6 }} />
          {statusMsg}
        </div>
      )}
      {error && (
        <div className="saios-subcard" style={{ borderColor: "rgb(161 62 54 / 30%)", padding: "8px 12px", fontSize: 12, color: "var(--saios-rose)" }}>
          ⚠ {error}
        </div>
      )}

      <div className="saios-cols-3-narrow" style={{ gridTemplateColumns: "220px minmax(0, 1fr) 280px" }}>
        <section className="saios-panel" style={{ gap: 6 }}>
          {SETTINGS_TABS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`saios-subcard is-clickable ${tab === t ? "is-active" : ""}`}
              style={{ padding: "9px 12px", fontSize: 12.5, fontWeight: tab === t ? 700 : 500 }}
            >
              {t}
            </button>
          ))}
        </section>

        <section className="saios-panel" style={{ gap: 16 }}>
          {(tab === "账号与环境" || tab === "外观主题") && (
            <>
              <div>
                <h2 className="saios-panel-title" style={{ marginBottom: 10 }}>👤 工作台运行环境</h2>
                <div className="saios-subcard" style={{ gap: 6, fontSize: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ color: "var(--saios-muted)" }}>版本</span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <strong>v{appInfo?.version ?? "0.1.0"}</strong>
                      <button
                        type="button"
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, fontSize: 11 }}
                        onClick={() => {
                          void saiosRpc<typeof updateInfo>("check_local_update")
                            .then((st) => {
                              setUpdateInfo(st);
                              setStatusMsg(st?.hasUpdate ? `发现新版本：${st.installerName ?? "已就绪"}` : st?.reason || "已是最新");
                            })
                            .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
                        }}
                      >
                        检查更新
                      </button>
                    </span>
                  </div>
                  {updateInfo?.hasUpdate && (
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ color: "var(--saios-muted)" }}>{updateInfo.installerName ?? "新版本已就绪"}</span>
                      <button
                        type="button"
                        className="saios-btn-primary is-sm"
                        style={{ height: 22, fontSize: 11 }}
                        disabled={updating}
                        onClick={() => {
                          setUpdating(true);
                          void saiosRpc<{ launched: boolean; message?: string }>("apply_local_update")
                            .then((r) => setStatusMsg(r?.message || "更新已启动，应用即将重启"))
                            .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
                            .finally(() => setUpdating(false));
                        }}
                      >
                        {updating ? "更新中…" : "立即更新并重启"}
                      </button>
                    </div>
                  )}
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ color: "var(--saios-muted)" }}>本地数据目录</span>
                    <strong style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>{appInfo?.dataDir || "—"}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ color: "var(--saios-muted)" }}>当前出图服务</span>
                    <strong>{appInfo?.provider || "未配置"}</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ color: "var(--saios-muted)" }}>本地音视频工具链</span>
                    <strong>
                      {mediaDiag
                        ? `FFmpeg ${mediaDiag.ffmpegAvailable ? "可用" : "缺失"} · FFprobe ${mediaDiag.ffprobeAvailable ? "可用" : "缺失"}`
                        : "未探测（离线或环境异常）"}
                    </strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <span style={{ color: "var(--saios-muted)" }}>动态视频服务与可恢复任务</span>
                    <strong>
                      {videoSvcDiag?.configured
                        ? `${videoSvcDiag.providerLabel}${videoSvcDiag.mockMode ? " (Mock)" : ""}`
                        : "未配置（禁止静默降级）"}{" "}
                      · 台账 {videoJobsDiag.length} 项
                    </strong>
                  </div>
                </div>
              </div>

              <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                <h2 className="saios-panel-title">🎨 外观主题</h2>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <span style={{ width: 64, fontSize: 12, color: "var(--saios-muted)" }}>界面模式</span>
                  {["深色", "深空高对比"].map((m) => (
                    <button key={m} type="button" onClick={() => updateThemeMode(m)} className={`saios-pill ${mode === m ? "is-active" : ""}`}>{m}</button>
                  ))}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <span style={{ width: 64, fontSize: 12, color: "var(--saios-muted)" }}>主题色</span>
                  {["星紫", "星空蓝", "樱花粉"].map((c) => (
                    <button key={c} type="button" onClick={() => updateThemeAccent(c)} className={`saios-pill ${accent === c ? "is-active" : ""}`}>{c}</button>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === "模型管理" && (
            <>
              <div className="saios-panel-head">
                <h2 className="saios-panel-title">⚙ 模型中心服务 ({loading && modelState.providers.length === 0 ? "…" : modelState.providers.length})</h2>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <button type="button" onClick={() => void handleToggleProviderMode("auto")} className={`saios-pill ${providerMode === "auto" ? "is-active" : ""}`}>真实出图 (auto)</button>
                  <button type="button" onClick={() => void handleToggleProviderMode("mock")} className={`saios-pill ${providerMode === "mock" ? "is-active" : ""}`}>演练模式 (mock)</button>
                  <button type="button" onClick={openCreateProviderModal} className="saios-btn-primary is-sm">
                    <Plus size={12} /> 添加模型服务
                  </button>
                  <button
                    type="button"
                    onClick={() => (onNavigate ? onNavigate("model-router") : navigateSaios("model-router"))}
                    className="saios-btn-ghost is-sm"
                  >
                    模型路由 →
                  </button>
                </div>
              </div>

              {!loading && modelState.providers.length === 0 && (
                <div className="saios-subcard" style={{ gap: 8, padding: "12px 14px", borderColor: "rgb(56 189 248 / 28%)" }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--saios-text)" }}>
                    当前默认直连本地 DSH · Magpie 模型目录（{dsh?.dshModelsCount ?? 0} 个可用模型）
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--saios-muted)", lineHeight: 1.5 }}>
                    尚未单独覆盖云章模型中心服务。如需新增独立对话模型、生图服务、视频服务或自定义 TTS，可点击上方「添加模型服务」。
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <button type="button" onClick={openCreateProviderModal} className="saios-btn-primary is-sm">
                      <Plus size={12} /> 添加模型服务
                    </button>
                    <button type="button" onClick={() => onNavigate ? onNavigate("model-router") : navigateSaios("model-router")} className="saios-btn-ghost is-sm">
                      前往模型路由 →
                    </button>
                    <button type="button" onClick={() => setTab("DSH 与安全")} className="saios-btn-ghost is-sm">
                      查看 DSH 与凭据
                    </button>
                  </div>
                </div>
              )}

              {modelState.providers.length > 0 && (
                <div className="saios-settings-provider-list" aria-label="已配置的模型服务列表">
                  {modelState.providers.map((p) => {
                    const isDefChat = p.id === modelState.defaultId;
                    const isDefImg = p.id === modelState.imageId;
                    const isDefVideo = Boolean(modelState.videoId) && p.id === modelState.videoId;
                    return (
                      <div key={p.id} className="saios-subcard" style={{ gap: 8 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <div>
                            <strong style={{ fontSize: 13 }}>{p.name}</strong>{" "}
                            <span className="saios-tag">{p.kind || "chat"}</span>{" "}
                            {isDefChat && <span className="saios-tag is-green">默认对话</span>}
                            {isDefImg && <span className="saios-tag is-cyan">默认出图</span>}
                            {isDefVideo && <span className="saios-tag is-amber">默认视频</span>}
                          </div>
                          <span style={{ fontSize: 11, color: p.hasKey ? "var(--saios-emerald)" : "var(--saios-amber)" }}>
                            {p.hasKey ? "● 已保存密钥" : "○ 未存密钥"}
                          </span>
                        </div>
                        <div style={{ fontSize: 11.5, color: "var(--saios-muted)", fontFamily: "var(--font-mono)", wordBreak: "break-all" }}>
                          {p.baseUrl} · {p.model}
                        </div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button type="button" onClick={() => void handleTestProvider(p.id, p.name)} className="saios-btn-ghost is-sm">测试连通</button>
                          <button
                            type="button"
                            onClick={() => openEditProviderModal(p)}
                            className="saios-btn-ghost is-sm"
                          >
                            编辑
                          </button>
                          {(p.kind === "chat" || !p.kind) && !isDefChat && (
                            <button type="button" onClick={() => void saiosRpc<ModelProvidersPayload>("set_default_model_provider", { id: p.id }).then(async (result) => { setModelState(result); setStatusMsg(`已将「${p.name}」设为默认对话服务`); await onModelsChanged?.(); }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))} className="saios-btn-ghost is-sm">
                              设为默认对话
                            </button>
                          )}
                          {(p.kind === "image" || p.kind === "edit") && !isDefImg && (
                            <button type="button" onClick={() => void saiosRpc<ModelProvidersPayload>("set_image_provider", { id: p.id }).then(async (result) => { setModelState(result); setStatusMsg(`已将「${p.name}」设为默认出图服务`); await onModelsChanged?.(); }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))} className="saios-btn-ghost is-sm">
                              设为出图用
                            </button>
                          )}
                          {p.kind === "video" && !isDefVideo && (
                            <button type="button" onClick={() => void handleSelectVideoProvider(p.id, p.name)} className="saios-btn-ghost is-sm">
                              设为视频用
                            </button>
                          )}
                          <button type="button" onClick={() => void saiosRpc<ModelProvidersPayload>("delete_model_provider", { id: p.id }).then(async (result) => { setModelState(result); setStatusMsg(`已删除模型服务「${p.name}」`); await onModelsChanged?.(); }).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))} className="saios-btn-ghost is-sm is-danger">
                            <Trash2 size={11} /> 删除
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {tab === "存储与算力" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <h2 className="saios-panel-title">💾 存储与算力真实状态</h2>
              <div className="saios-subcard" style={{ gap: 8 }}>
                <div className="saios-field-label">
                  <span>磁盘占用</span>
                  <strong>{sys ? `${formatBytes(sys.diskUsedBytes)} / ${formatBytes(sys.diskTotalBytes)} (${sys.diskPercent}%)` : "—"}</strong>
                </div>
                <div className="saios-progress-track">
                  <div className="saios-progress-fill" style={{ width: `${sys?.diskPercent ?? 0}%` }} />
                </div>
              </div>
              <div className="saios-grid-3" style={{ gap: 8 }}>
                <div className="saios-subcard"><div style={{ fontSize: 11, color: "var(--saios-muted)" }}>图片资产</div><strong>{formatBytes(resData?.breakdown.imageBytes ?? 0)}</strong></div>
                <div className="saios-subcard"><div style={{ fontSize: 11, color: "var(--saios-muted)" }}>视频文件</div><strong>{formatBytes(resData?.breakdown.videoBytes ?? 0)}</strong></div>
                <div className="saios-subcard"><div style={{ fontSize: 11, color: "var(--saios-muted)" }}>知识文档</div><strong>{formatBytes(resData?.breakdown.docBytes ?? 0)}</strong></div>
              </div>
              <div className="saios-subcard" style={{ gap: 6, fontSize: 12 }}>
                <div className="saios-panel-head">
                  <strong style={{ fontSize: 12.5 }}>🎬 媒体渲染与可恢复 I2V 任务诊断</strong>
                  <span className={`saios-tag ${mediaDiag?.ffmpegAvailable && mediaDiag?.ffprobeAvailable ? "is-green" : ""}`}>
                    {mediaDiag?.ffmpegAvailable && mediaDiag?.ffprobeAvailable ? "媒体工具就绪" : "工具缺口"}
                  </span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ color: "var(--saios-muted)" }}>FFmpeg / FFprobe / 语音</span>
                  <strong>
                    {mediaDiag
                      ? `${mediaDiag.ffmpegAvailable ? "✓" : "✗"} FFmpeg · ${mediaDiag.ffprobeAvailable ? "✓" : "✗"} FFprobe · ${mediaDiag.speechConfigured ? "已配语音" : "仅系统/离线语音"}`
                      : "环境未探测"}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ color: "var(--saios-muted)" }}>外部动态视频服务</span>
                  <strong>
                    {videoSvcDiag?.configured
                      ? `${videoSvcDiag.providerLabel} · ${videoSvcDiag.model || "默认"}${videoSvcDiag.mockMode ? " [Mock]" : ""}`
                      : videoSvcDiag?.reason || "未配置"}
                  </strong>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                  <span style={{ color: "var(--saios-muted)" }}>I2V 异步断点台账</span>
                  <strong>
                    总计 {videoJobsDiag.length}（完成 {videoJobsDiag.filter((j) => j.status === "done").length} · 待对账{" "}
                    {videoJobsDiag.filter((j) => j.status === "reconcile_pending" || j.status === "submitted").length} · 失败{" "}
                    {videoJobsDiag.filter((j) => j.status === "failed").length}）
                  </strong>
                </div>
              </div>
            </div>
          )}

          {tab === "DSH 与安全" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <h2 className="saios-panel-title"><Shield size={15} /> DSH 探针与专项凭据配置（仅写入系统凭据库）</h2>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {[
                  ["DSH Home", dsh?.dshHome || "未检测到"],
                  ["Magpie 网关 (3425)", dsh?.magpieOnline ? "在线" : "未启动"],
                  ["媒体桥 (8792)", `${bridgeSt?.connected ? "在线" : "未连"} · ${bridgeSt?.provider || ""}`],
                  ["Skills / Sessions / Models", `${dsh?.skillsCount ?? 0} / ${dsh?.sessionsCount ?? 0} / ${dsh?.dshModelsCount ?? 0}`],
                ].map(([k, v]) => (
                  <div key={k} className="saios-subcard" style={{ flexDirection: "row", justifyContent: "space-between", fontSize: 12, gap: 12 }}>
                    <span style={{ color: "var(--saios-muted)" }}>{k}</span>
                    <strong style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>{v}</strong>
                  </div>
                ))}
              </div>

              <div className="saios-subcard" style={{ gap: 8 }}>
                <div className="saios-panel-head">
                  <strong style={{ fontSize: 12.5 }}><KeyRound size={12} style={{ display: "inline" }} /> 火山方舟 Ark（图生通道）</strong>
                  <span className={`saios-tag ${volc?.configured ? "is-green" : ""}`}>{volc?.configured ? "已配置密钥" : "未配置"}</span>
                </div>
                <div className="saios-grid-3" style={{ gap: 6 }}>
                  <input type="password" value={arkKey} onChange={(e) => setArkKey(e.target.value)} placeholder="Ark API Key" className="saios-input" />
                  <input value={arkModel} onChange={(e) => setArkModel(e.target.value)} placeholder="Endpoint / Model ID" className="saios-input" />
                  <input value={arkUrl} onChange={(e) => setArkUrl(e.target.value)} placeholder="Ark Base URL" className="saios-input" />
                </div>
                <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    onClick={() =>
                      void saiosRpc<VolcengineState>("clear_volcengine")
                        .then((st) => {
                          setVolc(st);
                          setStatusMsg("已清除火山方舟密钥");
                        })
                        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                    }
                    className="saios-btn-ghost is-sm is-danger"
                  >
                    清除密钥
                  </button>
                  <button type="button" onClick={() => void handleSaveVolcengine()} className="saios-btn-primary is-sm">保存 Ark 配置</button>
                </div>
              </div>

              <div className="saios-subcard" style={{ gap: 8 }}>
                <div className="saios-panel-head">
                  <strong style={{ fontSize: 12.5 }}>云章媒体桥 (Media Bridge)</strong>
                  <span className={`saios-tag ${bridgeSt?.configured ? "is-green" : ""}`}>{bridgeSt?.configured ? "已配置" : "未配置"}</span>
                </div>
                <div className="saios-grid-2" style={{ gap: 6 }}>
                  <input value={brUrl} onChange={(e) => setBrUrl(e.target.value)} placeholder="Bridge URL (SCNet 隧道通常为 http://127.0.0.1:18792)" className="saios-input" />
                  <input type="password" value={brToken} onChange={(e) => setBrToken(e.target.value)} placeholder="Bridge Token" className="saios-input" />
                </div>
                <p style={{ margin: 0, fontSize: 10.5, lineHeight: 1.55, color: "var(--saios-muted)" }}>
                  SCNet 生图与 Hygon SVD-XT 共用此媒体桥配置。先在电脑保持 SSH 隧道运行（124 服务器：18792），再填隧道地址与桥令牌。
                </p>
                <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    onClick={() =>
                      void saiosRpc<BridgeProviderState>("clear_provider")
                        .then((st) => {
                          setBridgeSt(st);
                          setStatusMsg("已清除媒体桥凭据");
                        })
                        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                    }
                    className="saios-btn-ghost is-sm is-danger"
                  >
                    清除桥凭据
                  </button>
                  <button type="button" onClick={() => void handleSaveBridge()} className="saios-btn-primary is-sm">保存媒体桥</button>
                </div>
              </div>

              <div className="saios-subcard" style={{ gap: 8 }}>
                <div className="saios-panel-head">
                  <strong style={{ fontSize: 12.5 }}>JEV 决策层（Harness Runner Key）</strong>
                  <label style={{ fontSize: 11.5, display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                    <input type="checkbox" checked={jevEnabled} onChange={(e) => setJevEnabled(e.target.checked)} /> 启用 JEV
                  </label>
                </div>
                <div className="saios-grid-3" style={{ gap: 6 }}>
                  <input type="password" value={jevKey} onChange={(e) => setJevKey(e.target.value)} placeholder="JEV Key" className="saios-input" />
                  <input value={jevUrl} onChange={(e) => setJevUrl(e.target.value)} placeholder="Base URL" className="saios-input" />
                  <input value={jevModel} onChange={(e) => setJevModel(e.target.value)} placeholder="Model ID" className="saios-input" />
                </div>
                <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    onClick={() =>
                      void saiosRpc<JevState>("clear_jev")
                        .then((st) => {
                          setJev(st);
                          setStatusMsg("已清除 JEV 配置");
                        })
                        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                    }
                    className="saios-btn-ghost is-sm is-danger"
                  >
                    清除 JEV
                  </button>
                  <button type="button" onClick={() => void handleSaveJev()} className="saios-btn-primary is-sm">保存 JEV 配置</button>
                </div>
              </div>
            </div>
          )}
        </section>

        <aside className="saios-panel" style={{ gap: 10 }}>
          <h2 className="saios-panel-title">⚡ 快捷操作</h2>
          <button
            type="button"
            onClick={() => appInfo?.dataDir && void saiosRpc("open_path", { path: appInfo.dataDir })}
            className="saios-subcard is-clickable"
            style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
          >
            <FolderOpen size={16} style={{ color: "var(--saios-accent)" }} />
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: "var(--saios-text)" }}>打开数据目录</div>
              <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>在资源管理器查看资产与账本</div>
            </div>
          </button>
          <button
            type="button"
            onClick={() => void handleBootDshWeb()}
            className="saios-subcard is-clickable"
            style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
          >
            <RefreshCw size={16} style={{ color: "var(--saios-cyan)" }} />
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: "var(--saios-text)" }}>
                {dsh?.dshWebOnline ? "DSH Web 运行中 (3080)" : "启动 DSH Web 服务"}
              </div>
              <div style={{ fontSize: 11, color: "var(--saios-emerald)" }}>dsh --profile web --port 3080</div>
            </div>
          </button>
          <button
            type="button"
            onClick={handleExportSettings}
            className="saios-subcard is-clickable"
            style={{ flexDirection: "row", alignItems: "center", gap: 10 }}
          >
            <Download size={16} style={{ color: "var(--saios-accent)" }} />
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: "var(--saios-text)" }}>导出配置清单</div>
              <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>仅导出非机密配置（不含密钥）</div>
            </div>
          </button>
          <div className="saios-subcard" style={{ gap: 6 }}>
            <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--saios-text)" }}>⌨️ 系统级全局唤起快捷键（桌面端）</div>
            <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>
              默认 <code>CommandOrControl+Shift+Y</code>，支持一键唤起最小化的云章窗口。
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                onClick={() =>
                  void saiosRpc<string>("set_global_summon_shortcut", { shortcut: "CommandOrControl+Shift+Y" })
                    .then((res) => setStatusMsg(`已注册系统级全局唤起热键：${res}`))
                    .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                }
                className="saios-btn-ghost is-sm"
              >
                启用 Ctrl/Cmd+Shift+Y
              </button>
              <button
                type="button"
                onClick={() =>
                  void saiosRpc<string>("set_global_summon_shortcut", { shortcut: "" })
                    .then(() => setStatusMsg("已注销系统级全局唤起热键"))
                    .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                }
                className="saios-btn-ghost is-sm"
              >
                停用热键
              </button>
            </div>
          </div>
          <div className="saios-subcard" style={{ marginTop: "auto", fontSize: 11.5, color: "var(--saios-muted)", lineHeight: 1.6 }}>
            💡 提示：所有 API Key / Token 统一交由操作系统凭据库或 <code>~/.dsh/.env</code> 守护，绝不落前端明文。
          </div>
        </aside>
      </div>

      <Dialog
        open={providerModalOpen}
        onOpenChange={(open) => {
          if (savingProvider) return;
          setProviderModalOpen(open);
          if (!open) {
            setEditingId(null);
            setModalError("");
          }
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="saios-settings-modal flex max-h-[85vh] max-w-xl flex-col overflow-hidden border border-line bg-paper p-5 text-ink shadow-2xl sm:max-w-xl md:p-6"
        >
          <DialogHeader className="pr-10 text-left">
            <DialogTitle className="font-serif text-[19px] font-semibold text-ink">
              {editingId ? "编辑模型服务" : "添加模型服务"}
            </DialogTitle>
            <DialogDescription className="text-[12px] leading-relaxed text-ink-2">
              配置对话、生图、语音或视频服务端点；密钥将安全写入操作系统凭据库，不会以明文落盘到前端。
            </DialogDescription>
          </DialogHeader>
          <DialogClose
            aria-label="关闭模型服务弹窗"
            disabled={savingProvider}
            className="absolute right-4 top-4 grid h-8 w-8 place-items-center rounded-full text-ink-2 transition hover:bg-paper-3 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </DialogClose>

          <form
            id="saios-provider-modal-form"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSaveProvider();
            }}
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-1 pr-1"
          >
            {modalError && (
              <div
                role="alert"
                className="rounded-lg border border-cinnabar/30 bg-cinnabar/5 px-3 py-2 text-[12px] text-cinnabar"
              >
                ⚠ {modalError}
              </div>
            )}
            {modalNotice && !modalError && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-700">
                ✓ {modalNotice}
              </div>
            )}

            <div className="saios-grid-2" style={{ gap: 10 }}>
              <label className="flex flex-col gap-1.5 text-[12px] text-ink-2">
                <span>服务名称</span>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="名称（如 DeepSeek / SVD-XT）"
                  className="saios-input"
                />
              </label>
              <label className="flex flex-col gap-1.5 text-[12px] text-ink-2">
                <span>服务类型</span>
                <select value={newKind} onChange={(e) => setNewKind(e.target.value)} className="saios-select">
                  <option value="chat">对话 (chat)</option>
                  <option value="image">生图 (image)</option>
                  <option value="speech">语音 (speech)</option>
                  <option value="video">视频 (video)</option>
                </select>
              </label>
            </div>

            <label className="flex flex-col gap-1.5 text-[12px] text-ink-2">
              <span>Base URL</span>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  value={newBaseUrl}
                  onChange={(e) => setNewBaseUrl(e.target.value)}
                  placeholder="Base URL（如 http://127.0.0.1:3425/v1）"
                  className="saios-input"
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  disabled={fetchingCatalog}
                  onClick={() => void handleFetchCatalog()}
                  className="saios-btn-ghost is-sm"
                  style={{ whiteSpace: "nowrap" }}
                >
                  {fetchingCatalog ? "探测中…" : "探测模型列表"}
                </button>
              </div>
            </label>

            <label className="flex flex-col gap-1.5 text-[12px] text-ink-2">
              <span>模型 ID</span>
              <input
                value={newModel}
                onChange={(e) => setNewModel(e.target.value)}
                placeholder="模型 ID（如 auto/glm-5.3-flash）"
                className="saios-input"
              />
            </label>

            {catalogModels.length > 0 && (
              <label className="flex flex-col gap-1.5 text-[12px] text-ink-2">
                <span>从已探测模型快速选择（共 {catalogModels.length} 项）</span>
                <select value={newModel} onChange={(e) => setNewModel(e.target.value)} className="saios-select" style={{ fontSize: 12 }}>
                  {catalogModels.slice(0, 60).map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </label>
            )}

            {newKind === "speech" && (
              <label className="flex flex-col gap-1.5 text-[12px] text-ink-2">
                <span>口播朗读模型 TTS（可选）</span>
                <input
                  value={newModelTts}
                  onChange={(e) => setNewModelTts(e.target.value)}
                  placeholder="如 FunAudioLLM/CosyVoice2-0.5B（留空则沿用上方模型 ID）"
                  className="saios-input"
                />
                <span className="text-[11px] text-ink-3">
                  同一家语音服务常分「识别模型（如 SenseVoiceSmall）」与「朗读模型（如 CosyVoice2-0.5B）」，口播配音优先用这里填的 TTS 模型。
                </span>
              </label>
            )}

            <label className="flex flex-col gap-1.5 text-[12px] text-ink-2">
              <span>API Key</span>
              <input
                type="password"
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                placeholder="留空保持原密钥 / 沿用本地 DSH .env"
                className="saios-input"
              />
            </label>

            {newKind === "video" && (
              <p className="m-0 rounded-lg border border-line bg-paper-2/60 px-3 py-2 text-[11.5px] leading-relaxed text-ink-2">
                首组视频服务保存后会自动成为默认视频路由；存在多组视频服务时，可在列表中随时点击「设为视频用」切换。
              </p>
            )}
          </form>

          <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              disabled={savingProvider}
              onClick={() => {
                setProviderModalOpen(false);
                setEditingId(null);
                setModalError("");
              }}
              className="saios-btn-ghost is-sm"
            >
              取消
            </button>
            <button
              type="submit"
              form="saios-provider-modal-form"
              disabled={savingProvider}
              className="saios-btn-primary is-sm"
            >
              <Plus size={12} /> {savingProvider ? "保存中…" : editingId ? "更新服务" : "保存服务"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
