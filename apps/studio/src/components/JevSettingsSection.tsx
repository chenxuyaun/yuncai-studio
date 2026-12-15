/**
 * 设置 → Jev 决策层。
 *
 * key 只经 Tauri 命令写 Windows 凭据管理器，前端不保存、不回显；
 * 没配 key 时如实标「未配置 → 引擎确定性回退」，不冒充真实判断。
 */
import { useCallback, useEffect, useState } from "react";
import { Zap } from "lucide-react";

import { Button } from "./ui/button";
import { clearJev, jevState, saveJev, type JevState } from "../lib/api";
import { inTauri } from "../lib/api-base";

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function JevSettingsSection() {
  const [state, setState] = useState<JevState | null>(null);
  const [key, setKey] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(inTauri);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!inTauri) { setLoading(false); return; }
    setLoading(true);
    setLoadError(null);
    try {
      const value = await jevState();
      if (!value) throw new Error("没有返回 Jev 配置状态");
      setState(value);
      setEnabled(value.enabled);
      setBaseUrl(value.baseUrl);
      setModel(value.model);
    } catch (error) {
      setLoadError(errorText(error));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!inTauri) return;
    const ctrl = new AbortController();
    jevState()
      .then((value) => {
        if (ctrl.signal.aborted) return;
        if (!value) throw new Error("没有返回 Jev 配置状态");
        setState(value);
        setEnabled(value.enabled);
        setBaseUrl(value.baseUrl);
        setModel(value.model);
        setLoadError(null);
      })
      .catch((error) => {
        if (!ctrl.signal.aborted) setLoadError(errorText(error));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, []);

  if (!inTauri) {
    return (
      <section className="rounded-lg border border-hairline bg-surface px-4 py-3">
        <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
          <Zap size={13} strokeWidth={1.5} className="text-brand" />
          Jev 决策层
        </div>
        <div className="mt-1.5 text-[11px] leading-relaxed text-fg-muted">
          浏览器预览没有 Windows 凭据管理器；请在桌面版「设置」里填写 Jev API Key。
        </div>
      </section>
    );
  }

  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      const next = await saveJev({ key, enabled, baseUrl, model });
      setState(next);
      setKey("");
      setNote(next?.configured ? "已保存，新任务开始生效。" : "已保存（未配置 key，引擎会回退）。");
    } catch (error) {
      setNote(`保存失败：${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    setNote(null);
    try {
      setState(await clearJev());
      setNote("已清除 Jev key；引擎会确定性回退，不再调用 Jev。");
    } catch (error) {
      setNote(`清除失败：${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-hairline bg-surface px-4 py-3">
      <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
        <Zap size={13} strokeWidth={1.5} className="text-brand" />
        Jev 决策层（快速判断 / 引擎加速）
      </div>
      <div className="mt-1.5 text-[11px] leading-relaxed text-fg-muted">
        70–500ms 的 System-One 结构化判断，插在慢模型调用之前做任务路由 / 放行 / 完成度预判。
        不生成代码，不替代慢模型；未配置或超时会确定性回退并写进账本。
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]" aria-live="polite">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${
            loadError
              ? "bg-rose-400"
              : state?.configured && state?.enabled
              ? "bg-emerald-500"
              : "bg-amber-500"
          }`}
        />
        <span className="text-fg">
          {loadError
            ? `读取失败：${loadError}`
            : loading || !state
            ? "读取中…"
            : !state.configured
              ? "未配置 key → 引擎确定性回退（不冒充 Jev 判断）"
              : !state.enabled
                ? "已配置但已停用"
                : `已启用 · key 来自${state.origin === "env" ? "环境变量" : "Windows 凭据管理器"}`}
        </span>
        {loadError && <Button variant="outline" size="xs" className="h-7" onClick={() => void load()}>重新读取</Button>}
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-[11px] text-fg-muted">
          API Key（只进凭据管理器，不回显）
          <input
            type="password"
            value={key}
            disabled={loading || !!loadError}
            onChange={(e) => setKey(e.target.value)}
            placeholder={state?.configured ? "••••••••（已保存，留空不改）" : "sk-…"}
            className="h-[32px] rounded-[6px] border border-hairline bg-canvas px-2.5 text-[12px] text-fg placeholder:text-fg-muted focus:border-brand focus:outline-none"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-fg-muted">
          模型
          <input
            value={model}
            disabled={loading || !!loadError}
            onChange={(e) => setModel(e.target.value)}
            placeholder="jev-latest"
            className="h-[32px] rounded-[6px] border border-hairline bg-canvas px-2.5 text-[12px] text-fg placeholder:text-fg-muted focus:border-brand focus:outline-none"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11px] text-fg-muted sm:col-span-2">
          接口地址
          <input
            value={baseUrl}
            disabled={loading || !!loadError}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.typesafe.ai/v1/systemone"
            className="h-[32px] rounded-[6px] border border-hairline bg-canvas px-2.5 text-[12px] text-fg placeholder:text-fg-muted focus:border-brand focus:outline-none"
          />
        </label>
      </div>

      <label className="mt-2 flex items-center gap-2 text-[11px] text-fg">
        <input
          type="checkbox"
          checked={enabled}
          disabled={loading || !!loadError}
          onChange={(e) => setEnabled(e.target.checked)}
          className="accent-brand"
        />
        启用 Jev 决策门（关掉后完全不调用）
      </label>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button size="sm" className="h-[30px] gap-1.5 text-[12px]" disabled={busy || loading || !!loadError || !state} onClick={() => void save()}>
          {busy ? "保存中…" : "保存"}
        </Button>
        <Button variant="outline" size="sm" className="h-[30px] text-[12px]" disabled={busy || loading || !!loadError || !state} onClick={() => void clear()}>
          清除 key
        </Button>
        {note && <span className="text-[11px] text-fg-muted">{note}</span>}
      </div>
    </section>
  );
}
