/** 全局低频设置：账号、出图模式、内置引擎、数据目录与关于。 */
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  Cpu,
  FlaskConical,
  FolderOpen,
  HardDrive,
  LogOut,
  Settings as SettingsIcon,
  UserRound,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../components/ui/button";
import { AppearanceSection } from "../components/appearance/appearance-section.component";
import { JevSettingsSection } from "../components/JevSettingsSection";
import { ShortcutsSection } from "../components/ShortcutsSection";
import { accountState, getAppInfo, inTauri, openPath, type AccountState } from "../lib/api";
import { getProviderMode, setProviderMode, type ProviderMode } from "../lib/api-provider-mode";
import { invoke } from "@tauri-apps/api/core";
import "./settings.css";

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

function SectionTitle({ icon, title, hint, id }: { icon: React.ReactNode; title: string; hint?: string; id?: string }) {
  return (
    <div className="yz-settings-section-title">
      <span className="yz-settings-section-icon" aria-hidden="true">{icon}</span>
      <div className="min-w-0">
        <h2 id={id}>{title}</h2>
        {hint && <p>{hint}</p>}
      </div>
    </div>
  );
}

type EngineInfo = {
  embedded: boolean;
  stopped: boolean;
  runs_root: string;
  exe: string;
  running: string | null;
  queued: number;
};

type AppDetails = { dataDir: string; provider: string; connected: boolean; version: string };

export function SettingsPage({
  onLoggedOut,
  onOpenModelCenter,
  onOpenPromptLibrary,
}: {
  onLoggedOut?: () => void | Promise<void>;
  onOpenModelCenter?: () => void;
  onOpenPromptLibrary?: () => void;
}) {
  const [info, setInfo] = useState<AppDetails | null>(null);
  const [infoLoading, setInfoLoading] = useState(inTauri);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [account, setAccount] = useState<AccountState | null>(null);
  const [accountLoading, setAccountLoading] = useState(true);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountBusy, setAccountBusy] = useState(false);
  const [accountFeedback, setAccountFeedback] = useState<string | null>(null);
  const [engine, setEngine] = useState<EngineInfo | null>(null);
  const [engineLoading, setEngineLoading] = useState(inTauri);
  const [engineError, setEngineError] = useState<string | null>(null);
  /** mock = local placeholder implementation; auto may call a paid upstream. */
  const [providerMode, setMode] = useState<ProviderMode | null>(null);
  const [modeBusy, setModeBusy] = useState(false);
  const [modeFeedback, setModeFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [dataFeedback, setDataFeedback] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    const alive = () => !ctrl.signal.aborted;

    getAppInfo()
      .then((value) => {
        if (!alive()) return;
        setInfo(value ? {
          dataDir: value.dataDir,
          provider: value.provider,
          connected: value.providerConnected,
          version: value.version,
        } : null);
      })
      .catch((cause) => { if (alive()) setInfoError(errorText(cause)); })
      .finally(() => { if (alive()) setInfoLoading(false); });

    accountState()
      .then((value) => { if (alive()) setAccount(value); })
      .catch((cause) => { if (alive()) setAccountError(errorText(cause)); })
      .finally(() => { if (alive()) setAccountLoading(false); });

    getProviderMode().then((value) => { if (alive()) setMode(value); });

    if (inTauri) {
      invoke<EngineInfo>("engine_status")
        .then((value) => { if (alive()) setEngine(value); })
        .catch((cause) => { if (alive()) setEngineError(errorText(cause)); })
        .finally(() => { if (alive()) setEngineLoading(false); });
    }

    return () => {
      ctrl.abort();
      if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    };
  }, []);

  const announceDataFeedback = (kind: "success" | "error", text: string) => {
    setDataFeedback({ kind, text });
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    if (kind === "success") {
      feedbackTimer.current = setTimeout(() => setDataFeedback(null), 2400);
    }
  };

  const changeProviderMode = async (next: ProviderMode) => {
    setModeBusy(true);
    setModeFeedback(null);
    try {
      await setProviderMode(next);
      setMode(next);
      setModeFeedback({ kind: "success", text: `已切换为${next === "mock" ? "演练模式" : "正常模式"}。` });
    } catch (cause) {
      setModeFeedback({ kind: "error", text: `切换失败：${errorText(cause)}` });
    } finally {
      setModeBusy(false);
    }
  };

  const signOut = async () => {
    setAccountBusy(true);
    setAccountFeedback(null);
    try {
      await onLoggedOut?.();
      setAccount({ configured: false, origin: "none" });
      setAccountFeedback("已退出登录。");
    } catch (cause) {
      setAccountFeedback(`退出失败：${errorText(cause)}`);
    } finally {
      setAccountBusy(false);
    }
  };

  const copyDataPath = async () => {
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.dataDir);
      announceDataFeedback("success", "数据目录路径已复制。");
    } catch (cause) {
      announceDataFeedback("error", `复制失败：${errorText(cause)}`);
    }
  };

  const openDataPath = async () => {
    if (!info) return;
    try {
      await openPath(info.dataDir);
      announceDataFeedback("success", "已在文件管理器中打开数据目录。");
    } catch (cause) {
      announceDataFeedback("error", `打开失败：${errorText(cause)}`);
    }
  };

  const activeMode = inTauri ? providerMode : null;
  const engineLabel = engineError
    ? "状态读取失败"
    : engineLoading
      ? "读取引擎状态…"
      : !engine
        ? "未获取到引擎状态"
        : engine.stopped
          ? "已停止 · 不再接收新任务"
          : engine.running
            ? "正在运行任务"
            : engine.queued > 0
              ? `空闲 · 排队 ${engine.queued}`
              : "空闲";

  return (
    <div className="yz-settings-page">
      <div className="yz-settings-inner">
        <header className="yz-settings-header">
          <span className="yz-settings-eyebrow">WORKSPACE PREFERENCES</span>
          <div className="yz-settings-title-row">
            <span className="yz-settings-header-icon" aria-hidden="true"><SettingsIcon size={19} /></span>
            <div>
              <h1>偏好设置</h1>
              <p>管理账号、本地运行状态与工作室外观。</p>
            </div>
          </div>
        </header>

        <section className="yz-settings-mode-card" aria-labelledby="settings-mode-title">
          <div className="yz-settings-mode-head">
            <div className="yz-settings-mode-title-wrap">
              <span className="yz-settings-mode-icon" aria-hidden="true"><FlaskConical size={18} /></span>
              <div>
                <h2 id="settings-mode-title">出图模式</h2>
                <p>开始生成前，请先确认当前模式。</p>
              </div>
            </div>
            <span className={`yz-settings-status-pill ${activeMode === "mock" ? "is-safe" : activeMode === "auto" ? "is-caution" : "is-neutral"}`} data-provider-mode-current>
              <span className="yz-settings-status-dot" aria-hidden="true" />
              {!inTauri ? "浏览器预览" : providerMode === null ? "读取中" : providerMode === "mock" ? "演练中" : "正常模式"}
            </span>
          </div>

          <p className="yz-settings-mode-description">
            {!inTauri
              ? "浏览器预览没有真实出图服务，以下模式仅展示桌面版设置。"
            : providerMode === null
              ? "正在读取桌面版的出图模式设置。"
              : providerMode === "mock"
                ? "演练模式只使用本地假实现，不会调用付费上游；生成结果是用于跑通流程的占位图。"
                : "正常模式按模型中心与环境配置选择渠道，可能调用付费上游并产生费用。"}
          </p>

          <div className="yz-settings-mode-options" role="group" aria-label="出图模式选择">
            <button
              type="button"
              className={`yz-settings-mode-option ${activeMode === "mock" ? "is-selected" : ""}`}
              aria-pressed={activeMode === "mock"}
              disabled={!inTauri || modeBusy || providerMode === null}
              data-provider-mode="mock"
              onClick={() => void changeProviderMode("mock")}
            >
              <span className="yz-settings-mode-option-icon"><FlaskConical size={16} /></span>
              <span><strong>演练模式</strong><small>本地占位，不调用付费上游</small></span>
              {activeMode === "mock" && <Check size={17} className="yz-settings-option-check" aria-hidden="true" />}
            </button>
            <button
              type="button"
              className={`yz-settings-mode-option ${activeMode === "auto" ? "is-selected" : ""}`}
              aria-pressed={activeMode === "auto"}
              disabled={!inTauri || modeBusy || providerMode === null}
              data-provider-mode="auto"
              onClick={() => void changeProviderMode("auto")}
            >
              <span className="yz-settings-mode-option-icon"><ArrowUpRight size={16} /></span>
              <span><strong>正常模式</strong><small>按渠道配置运行，可能产生费用</small></span>
              {activeMode === "auto" && <Check size={17} className="yz-settings-option-check" aria-hidden="true" />}
            </button>
          </div>

          <div className="yz-settings-mode-foot">
            <span>这里只保存偏好；需要你在创作页提交任务才会开始生成。</span>
            {inTauri && <span>环境变量 <code>YZ_FORCE_MOCK=1</code> 会强制使用演练实现。</span>}
          </div>
          {modeBusy && <p className="yz-settings-feedback" role="status" aria-live="polite">正在保存出图模式…</p>}
          {modeFeedback && <p className={`yz-settings-feedback is-${modeFeedback.kind}`} role={modeFeedback.kind === "error" ? "alert" : "status"} aria-live="polite">{modeFeedback.text}</p>}
        </section>

        <div className="yz-settings-grid">
          <section className="yz-settings-card" aria-labelledby="settings-account-title">
            <SectionTitle icon={<UserRound size={16} />} title="账号" hint="登录状态与本地凭据来源" id="settings-account-title" />
            <div className="yz-settings-account-state" aria-live="polite">
              <span className={`yz-settings-state-orb ${inTauri && account?.configured ? "is-online" : "is-idle"}`} aria-hidden="true" />
              <div>
                <strong>
                  {accountLoading ? "正在读取账号状态…" : accountError ? "账号状态不可用" : !inTauri ? "浏览器预览" : account?.configured ? "已登录" : "未登录"}
                </strong>
                <p>{accountLoading ? "正在连接本地账号服务" : accountError ? accountError : !inTauri ? "预览模式没有桌面账号会话" : account?.origin === "env" ? "令牌来自环境变量" : account?.origin === "credential" ? "令牌保存在 Windows 凭据管理器" : "提示词库需要账号"}</p>
              </div>
            </div>
            {!accountLoading && !accountError && account?.configured && inTauri && onLoggedOut && (
              <Button variant="outline" size="sm" className="yz-settings-action-button" disabled={accountBusy} onClick={() => void signOut()}>
                <LogOut size={14} />{accountBusy ? "正在退出…" : "退出登录"}
              </Button>
            )}
            {!inTauri && <p className="yz-settings-inline-note">浏览器预览不会读取或修改桌面账号。</p>}
            {accountError && <p className="yz-settings-inline-error" role="alert">读取失败：{accountError}</p>}
            {accountFeedback && <p className="yz-settings-inline-note" role="status" aria-live="polite">{accountFeedback}</p>}
          </section>

          <section className="yz-settings-card" aria-labelledby="settings-engine-title">
            <SectionTitle icon={<Cpu size={16} />} title="内置任务引擎" hint="任务服务运行在云章进程中" id="settings-engine-title" />
            <div className="yz-settings-engine-state" aria-live="polite">
              <span className={`yz-settings-state-orb ${!inTauri ? "is-idle" : engineError || engine?.stopped ? "is-caution" : engineLoading ? "is-loading" : "is-online"}`} aria-hidden="true" />
              <strong>{inTauri ? engineLabel : "浏览器预览"}</strong>
            </div>
            <p className="yz-settings-card-copy">
              {inTauri ? "无需独立服务或端口。" : "预览模式连接 CLI 兼容服务（harness-rs serve），默认 http://127.0.0.1:8795。"}
            </p>
            {inTauri && engine && !engineError && (
              <div className="yz-settings-engine-details">
                <div><span>运行任务</span><code title={engine.running ?? "无"}>{engine.running ? engine.running.split(/[\\/]/).pop() : "无"}</code></div>
                <div><span>队列</span><code>{engine.queued}</code></div>
                <div><span>账本目录</span><code title={engine.runs_root}>{engine.runs_root}</code></div>
                <div><span>执行体</span><code title={engine.exe}>{engine.exe}</code></div>
              </div>
            )}
            {engineLoading && <div className="yz-settings-skeleton" aria-label="正在加载引擎信息"><span /><span /></div>}
            {engineError && <p className="yz-settings-inline-error" role="alert"><CircleAlert size={14} />引擎状态读取失败：{engineError}</p>}
          </section>

          <section className="yz-settings-card" aria-labelledby="settings-data-title">
            <SectionTitle icon={<HardDrive size={16} />} title="本地数据" hint="应用数据目录与当前出图服务" id="settings-data-title" />
            <div className="yz-settings-data-path" title={info?.dataDir ?? undefined}>
              {infoLoading ? <span className="yz-settings-skeleton-line" aria-label="正在读取数据目录" /> : infoError ? "读取失败" : info?.dataDir ?? "浏览器预览 · 无本地目录"}
            </div>
            <div className="yz-settings-provider-line" aria-live="polite" data-active-image-provider>
              <span>当前出图服务</span>
              <strong>{infoLoading ? "正在读取…" : infoError ? "状态不可用" : info ? `${info.provider}${info.connected ? " · 已连接" : " · 未连接"}` : "浏览器预览"}</strong>
            </div>
            {infoError && <p className="yz-settings-inline-error" role="alert">读取应用信息失败：{infoError}</p>}
            <div className="yz-settings-actions">
              <Button variant="outline" size="sm" className="yz-settings-action-button" disabled={!info || !inTauri} onClick={() => void openDataPath()}>
                <FolderOpen size={14} />打开目录
              </Button>
              <Button variant="outline" size="sm" className="yz-settings-action-button" disabled={!info || !inTauri} onClick={() => void copyDataPath()}>
                <Copy size={14} />复制路径
              </Button>
            </div>
            {dataFeedback && <p className={`yz-settings-inline-feedback is-${dataFeedback.kind}`} role={dataFeedback.kind === "error" ? "alert" : "status"} aria-live="polite">{dataFeedback.text}</p>}
          </section>

          <section className="yz-settings-card yz-settings-shortcuts-card" aria-labelledby="settings-links-title">
            <SectionTitle icon={<SettingsIcon size={16} />} title="更多配置" hint="模型与提示词配置在各自工作区" id="settings-links-title" />
            <div className="yz-settings-shortcut-links">
              <button type="button" className="yz-settings-link-card" onClick={onOpenModelCenter} disabled={!onOpenModelCenter}>
                <span className="yz-settings-link-icon"><Cpu size={16} /></span>
                <span><strong>模型服务</strong><small>模型、出图通道与媒体服务</small></span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
              <button type="button" className="yz-settings-link-card" onClick={onOpenPromptLibrary} disabled={!onOpenPromptLibrary}>
                <span className="yz-settings-link-icon is-violet"><FlaskConical size={16} /></span>
                <span><strong>提示词灵感</strong><small>浏览、管理和复用提示词</small></span>
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
          </section>
        </div>

        <div className="yz-settings-section-wrap"><AppearanceSection /></div>
        <div className="yz-settings-section-wrap"><ShortcutsSection /></div>
        <div className="yz-settings-section-wrap"><JevSettingsSection /></div>

        <footer className="yz-settings-footer">
          <span>云章工作室 · 版本 {info?.version ?? "0.1.0"}</span>
          <span>{inTauri ? "桌面运行" : "浏览器预览"}</span>
        </footer>
      </div>
    </div>
  );
}
