/**
 * 出图通道：本地媒体桥 + 火山方舟（云端）。
 *
 * 从「设置」搬到这里，因为它们本质是出图通道的配置，和模型目录属于同一件事。
 * 两种通道可以同时存在，优先级由后端决定：
 * 模型中心的图片服务 → 火山方舟 → 本地媒体桥 → 演示图。
 */
import { Image as ImageIcon, Loader2, Save, Stethoscope, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";

import {
  bridgeStatus,
  clearProvider,
  clearVolcengine,
  inTauri,
  providerState,
  saveProvider,
  saveVolcengine,
  volcengineState,
  type BridgeDiagnostics,
  type ProviderState,
  type VolcengineState,
} from "../../lib/api";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:8792";
const DEFAULT_VOLC_URL = "https://ark.cn-beijing.volces.com/api/v3";
const DEFAULT_VOLC_MODEL = "doubao-seedream-4-5-251128";

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

/** 桥的三态文案：已连接 / 已配置未连接 / 未配置（此时跑演示图）。 */
function bridgeStatusLabel(state: ProviderState | null): { text: string; cls: string; note?: string } {
  if (!state) {
    return { text: inTauri ? "未配置" : "浏览器预览（只在桌面壳里可配置）", cls: "text-fg-muted" };
  }
  if (state.connected) return { text: "已连接（本地媒体桥）", cls: "text-emerald-700 dark:text-emerald-300" };
  if (state.configured || state.provider === "bridge") {
    return { text: "已配置，未连接（本地媒体桥）", cls: "text-red-600" };
  }
  return { text: "未配置", cls: "text-fg-muted", note: "演示模式（非真实模型）" };
}

function originLabel(state: ProviderState | null): string {
  switch (state?.origin) {
    case "env":
      return "桥地址/令牌来自环境变量";
    case "credential":
      return "令牌保存在 Windows 凭据管理器";
    case "none":
      return "还没有保存过桥令牌";
    default:
      return "读不到图片服务状态";
  }
}

export function ImageChannels() {
  const [provider, setProvider] = useState<ProviderState | null>(null);
  const [bridgeUrl, setBridgeUrl] = useState(DEFAULT_BRIDGE_URL);
  const [bridgeToken, setBridgeToken] = useState("");
  const [providerBusy, setProviderBusy] = useState(false);
  const [providerNotice, setProviderNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [diagnostics, setDiagnostics] = useState<BridgeDiagnostics | null>(null);
  const [probeBusy, setProbeBusy] = useState(false);
  const [volc, setVolc] = useState<VolcengineState | null>(null);
  const [volcKey, setVolcKey] = useState("");
  const [volcModel, setVolcModel] = useState(DEFAULT_VOLC_MODEL);
  const [volcUrl, setVolcUrl] = useState(DEFAULT_VOLC_URL);
  const [volcBusy, setVolcBusy] = useState(false);
  const [volcNotice, setVolcNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  useEffect(() => {
    providerState()
      .then((state) => {
        if (!state) return;
        setProvider(state);
        setBridgeUrl(state.url || DEFAULT_BRIDGE_URL);
      })
      .catch((cause) => setProviderNotice({ kind: "error", text: errorText(cause) }));
    volcengineState()
      .then((state) => {
        if (!state) return;
        setVolc(state);
        setVolcModel(state.model || DEFAULT_VOLC_MODEL);
        setVolcUrl(state.url || DEFAULT_VOLC_URL);
      })
      .catch(() => undefined);
  }, []);

  const status = bridgeStatusLabel(provider);

  const saveBridge = async () => {
    setProviderNotice(null);
    const url = bridgeUrl.trim();
    const token = bridgeToken.trim();
    if (!/^https?:\/\//i.test(url)) {
      setProviderNotice({ kind: "error", text: "桥地址要以 http:// 或 https:// 开头，例如 http://127.0.0.1:8792。" });
      return;
    }
    if (!token) {
      setProviderNotice({ kind: "error", text: "令牌不能为空；要清掉已保存的令牌请点「清除」。" });
      return;
    }
    setProviderBusy(true);
    try {
      const next = await saveProvider({ token, url });
      if (!next) {
        setProviderNotice({ kind: "error", text: "保存没有返回状态，请看主进程日志。" });
        return;
      }
      setProvider(next);
      setBridgeUrl(next.url || url);
      setBridgeToken("");
      setProviderNotice({ kind: "ok", text: `已保存：${bridgeStatusLabel(next).text}` });
    } catch (cause) {
      setProviderNotice({ kind: "error", text: errorText(cause) });
    } finally {
      setProviderBusy(false);
    }
  };

  const clearBridge = async () => {
    setProviderNotice(null);
    setProviderBusy(true);
    try {
      const next = await clearProvider();
      if (!next) {
        setProviderNotice({ kind: "error", text: "清除没有返回状态，请看主进程日志。" });
        return;
      }
      setProvider(next);
      setBridgeUrl(next.url || DEFAULT_BRIDGE_URL);
      setBridgeToken("");
      setProviderNotice({ kind: "ok", text: `已清除：现在是「${bridgeStatusLabel(next).text}」` });
    } catch (cause) {
      setProviderNotice({ kind: "error", text: errorText(cause) });
    } finally {
      setProviderBusy(false);
    }
  };

  /** 体检：桥在不在、队列有没有积压（积压 = worker 可能离线）。 */
  const probeBridge = async () => {
    setProviderNotice(null);
    setProbeBusy(true);
    try {
      const result = await bridgeStatus();
      if (!result) {
        setProviderNotice({ kind: "error", text: "浏览器预览不能体检，请在云章桌面版里操作。" });
        return;
      }
      setDiagnostics(result);
    } catch (cause) {
      setProviderNotice({ kind: "error", text: errorText(cause) });
    } finally {
      setProbeBusy(false);
    }
  };

  const saveVolc = async () => {
    setVolcNotice(null);
    if (!volcKey.trim()) {
      setVolcNotice({ kind: "error", text: "请粘贴火山方舟的 API Key。" });
      return;
    }
    setVolcBusy(true);
    try {
      const next = await saveVolcengine({ key: volcKey.trim(), model: volcModel.trim(), url: volcUrl.trim() });
      if (!next) {
        setVolcNotice({ kind: "error", text: "浏览器预览不能保存，请在桌面版里操作。" });
        return;
      }
      setVolc(next);
      setVolcKey("");
      setVolcNotice({ kind: "ok", text: `已保存：模型 ${next.model}` });
    } catch (cause) {
      setVolcNotice({ kind: "error", text: errorText(cause) });
    } finally {
      setVolcBusy(false);
    }
  };

  const clearVolc = async () => {
    setVolcNotice(null);
    setVolcBusy(true);
    try {
      const next = await clearVolcengine();
      setVolc(next);
      setVolcNotice({ kind: "ok", text: "已清除火山方舟配置。" });
    } catch (cause) {
      setVolcNotice({ kind: "error", text: errorText(cause) });
    } finally {
      setVolcBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* 本地媒体桥 */}
      <section className="rounded-lg border border-hairline bg-surface px-4 py-3">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
          <ImageIcon size={13} strokeWidth={1.5} className="text-brand" />
          本地媒体桥
        </div>
        <div className="mt-1 text-[12px] text-fg">
          <span className={status.cls}>{status.text}</span>
          {status.note && <span className="ml-2 text-[11px] text-amber-700 dark:text-amber-300">{status.note}</span>}
          <span className="ml-2 text-[11px] text-fg-muted">{originLabel(provider)}</span>
        </div>
        {provider?.message && (
          <div className="mt-1 text-[10px] leading-relaxed text-fg-muted">{provider.message}</div>
        )}
        <label className="mt-2 flex flex-col gap-1">
          <span className="text-[11px] text-fg-muted">桥地址</span>
          <Input
            value={bridgeUrl}
            onChange={(event) => setBridgeUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void saveBridge();
            }}
            spellCheck={false}
            placeholder={DEFAULT_BRIDGE_URL}
            className="font-mono text-[12px]"
          />
        </label>
        <label className="mt-2 flex flex-col gap-1">
          <span className="text-[11px] text-fg-muted">令牌</span>
          <Input
            type="password"
            value={bridgeToken}
            onChange={(event) => setBridgeToken(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void saveBridge();
            }}
            spellCheck={false}
            autoComplete="off"
            placeholder="粘贴本地媒体桥的令牌"
            className="text-[12px]"
          />
          <span className="text-[10px] text-fg-muted">令牌存进 Windows 凭据管理器，不写配置文件。</span>
        </label>
        <div className="mt-2 flex gap-2">
          <Button size="sm" className="h-[30px] gap-1.5 bg-brand text-[12px] text-white hover:bg-brand-hover" disabled={providerBusy} onClick={() => void saveBridge()}>
            {providerBusy ? <Loader2 size={13} strokeWidth={2} className="animate-spin" /> : <Save size={13} strokeWidth={1.8} />}
            保存
          </Button>
          <Button variant="outline" size="sm" className="h-[30px] gap-1.5 text-[12px]" disabled={providerBusy} onClick={() => void clearBridge()}>
            <Trash2 size={13} strokeWidth={1.5} />
            清除
          </Button>
          <Button variant="outline" size="sm" className="h-[30px] gap-1.5 text-[12px]" disabled={providerBusy || probeBusy} onClick={() => void probeBridge()}>
            {probeBusy ? <Loader2 size={13} strokeWidth={2} className="animate-spin" /> : <Stethoscope size={13} strokeWidth={1.5} />}
            检测
          </Button>
        </div>
        {diagnostics && (
          <div
            className={`mt-2 rounded-[6px] border px-2.5 py-2 text-[11px] leading-relaxed ${
              diagnostics.jobsPending > 0 ? "border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/45 text-amber-800" : "border-hairline bg-canvas text-fg-muted"
            }`}
          >
            <div>{diagnostics.message}</div>
            <div className="mt-1 text-[10px] opacity-80">
              健康 {diagnostics.health ? "✓" : "✗"} · 排队 {diagnostics.jobsPending} · 完成 {diagnostics.jobsDone} · 失败{" "}
              {diagnostics.jobsError}
            </div>
          </div>
        )}
        {providerNotice && (
          <div
            className={`mt-2 whitespace-pre-wrap rounded-[6px] border px-2.5 py-2 text-[11px] leading-relaxed ${
              providerNotice.kind === "ok" ? "border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300" : "border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300"
            }`}
          >
            {providerNotice.text}
          </div>
        )}
      </section>

      {/* 火山方舟 */}
      <section className="rounded-lg border border-hairline bg-surface px-4 py-3">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
          <ImageIcon size={13} strokeWidth={1.5} className="text-brand" />
          火山方舟（云端出图）
        </div>
        <div className="mt-1 text-[12px] text-fg">
          {volc?.configured ? (
            <span className="text-emerald-600">已配置 · {volc.model}</span>
          ) : (
            <span className="text-fg-muted">未配置</span>
          )}
          <span className="ml-2 text-[10px] text-fg-muted">配置后优先于本地媒体桥；密钥存 Windows 凭据管理器</span>
        </div>
        <label className="mt-2 flex flex-col gap-1">
          <span className="text-[11px] text-fg-muted">模型</span>
          <Input
            value={volcModel}
            onChange={(event) => setVolcModel(event.target.value)}
            spellCheck={false}
            placeholder={DEFAULT_VOLC_MODEL}
            className="font-mono text-[12px]"
          />
        </label>
        <label className="mt-2 flex flex-col gap-1">
          <span className="text-[11px] text-fg-muted">API 基址</span>
          <Input
            value={volcUrl}
            onChange={(event) => setVolcUrl(event.target.value)}
            spellCheck={false}
            placeholder={DEFAULT_VOLC_URL}
            className="font-mono text-[12px]"
          />
        </label>
        <label className="mt-2 flex flex-col gap-1">
          <span className="text-[11px] text-fg-muted">API Key</span>
          <Input
            type="password"
            value={volcKey}
            onChange={(event) => setVolcKey(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void saveVolc();
            }}
            spellCheck={false}
            autoComplete="off"
            placeholder="粘贴火山方舟 API Key（保存后不再显示）"
            className="text-[12px]"
          />
          <span className="text-[10px] text-fg-muted">
            只会写进 Windows 凭据管理器（目标名 YunZhang/Volcengine），不落配置文件。
          </span>
        </label>
        <div className="mt-2 flex gap-2">
          <Button size="sm" className="h-[30px] gap-1.5 bg-brand text-[12px] text-white hover:bg-brand-hover" disabled={volcBusy} onClick={() => void saveVolc()}>
            {volcBusy ? <Loader2 size={13} strokeWidth={2} className="animate-spin" /> : <Save size={13} strokeWidth={1.8} />}
            保存
          </Button>
          <Button variant="outline" size="sm" className="h-[30px] gap-1.5 text-[12px]" disabled={volcBusy} onClick={() => void clearVolc()}>
            <Trash2 size={13} strokeWidth={1.5} />
            清除
          </Button>
        </div>
        {volcNotice && (
          <div
            className={`mt-2 rounded-[6px] border px-2.5 py-2 text-[11px] leading-relaxed ${
              volcNotice.kind === "ok" ? "border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300" : "border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300"
            }`}
          >
            {volcNotice.text}
          </div>
        )}
      </section>
    </div>
  );
}
