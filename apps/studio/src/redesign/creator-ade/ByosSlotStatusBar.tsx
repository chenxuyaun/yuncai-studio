import { useCallback, useEffect, useState } from "react";
import { Check, CheckCircle2, Pencil, RefreshCw, Settings2, WifiOff, X } from "lucide-react";
import { inTauri, invoke } from "../../lib/api-base";
import {
  BYOS_DESLOP_STORAGE_KEY,
  DEFAULT_DESLOP_ENDPOINT,
  getConfiguredDeslopEndpoint,
} from "../creator-flow/script-planner";

interface DeslopHealthState {
  checking: boolean;
  ok: boolean;
  model?: string;
}

interface ByosSlotStatusBarProps {
  onOpenSettings?: () => void;
}

/**
 * BYOS 5 大可插拔能力槽位状态条（抄 Zed ACP / T3 Code 解耦控制面）：
 * 支持实时探活并在线修改 160 去 AI 味服务地址，免重编译热切换。
 */
export function ByosSlotStatusBar({ onOpenSettings }: ByosSlotStatusBarProps) {
  const [endpoint, setEndpoint] = useState<string>(() => getConfiguredDeslopEndpoint());
  const [editingEndpoint, setEditingEndpoint] = useState(false);
  const [endpointDraft, setEndpointDraft] = useState(endpoint);
  const [deslopHealth, setDeslopHealth] = useState<DeslopHealthState>({
    checking: false,
    ok: false,
  });

  const probeDeslop = useCallback(
    async (targetUrl?: string) => {
      if (!inTauri) return;
      const activeUrl = (targetUrl ?? endpoint).trim() || DEFAULT_DESLOP_ENDPOINT;
      setDeslopHealth((prev) => ({ ...prev, checking: true }));
      try {
        const res = await invoke<{ ok?: boolean; model?: string }>("creator_deslop_health", {
          endpoint: activeUrl,
        });
        setDeslopHealth({
          checking: false,
          ok: Boolean(res?.ok),
          model: res?.model,
        });
      } catch {
        setDeslopHealth({ checking: false, ok: false });
      }
    },
    [endpoint],
  );

  useEffect(() => {
    void probeDeslop();
  }, [probeDeslop]);

  const handleSaveEndpoint = () => {
    const clean = endpointDraft.trim() || DEFAULT_DESLOP_ENDPOINT;
    setEndpoint(clean);
    setEndpointDraft(clean);
    setEditingEndpoint(false);
    try {
      localStorage.setItem(BYOS_DESLOP_STORAGE_KEY, clean);
    } catch {
      // ignore storage quota errors
    }
    void probeDeslop(clean);
  };

  const slots = [
    { id: "search", label: "① 查证", detail: "多源联网 (8s)", ok: true },
    { id: "writer", label: "② 撰稿", detail: "模型中心 BYOS", ok: true },
    {
      id: "deslop",
      label: "③ 去AI味",
      detail: deslopHealth.checking
        ? "探活中…"
        : deslopHealth.ok
          ? `在线 (${deslopHealth.model?.replace("160-ollama-", "") ?? "18760"})`
          : "离线 · 自动降级",
      ok: deslopHealth.ok,
      editable: true,
    },
    { id: "media", label: "④ 画面", detail: "0成本杂志景别", ok: true },
    { id: "voiceAlign", label: "⑤ 音画对齐", detail: "分镜级 0ms 精准", ok: true },
  ];

  return (
    <div className="mb-3 space-y-2 rounded-2xl border border-[#EAE6DE] bg-white/90 px-3.5 py-2 text-[11px] shadow-[0_1px_4px_rgba(23,25,29,0.02)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 font-semibold text-[#17191D]">ADE 槽位</span>
          {slots.map((slot) => (
            <span
              key={slot.id}
              onClick={
                slot.editable
                  ? () => {
                      setEndpointDraft(endpoint);
                      setEditingEndpoint((prev) => !prev);
                    }
                  : undefined
              }
              title={slot.editable ? `当前去 AI 味地址：${endpoint}（点击可修改）` : undefined}
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 ring-1 ${
                slot.editable ? "cursor-pointer hover:ring-[#FF7545]" : ""
              } ${
                slot.ok
                  ? "bg-[#FAF8F4] text-[#383E4A] ring-[#E9E6E0]"
                  : "bg-amber-50 text-amber-800 ring-amber-200"
              }`}
            >
              {slot.ok ? (
                <CheckCircle2 className="h-3 w-3 text-emerald-600" />
              ) : (
                <WifiOff className="h-3 w-3 text-amber-600" />
              )}
              <span className="font-medium">{slot.label}</span>
              <span className="text-[#8C93A4]">{slot.detail}</span>
              {slot.editable && <Pencil className="h-2.5 w-2.5 text-[#9AA0AC]" />}
            </span>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => { void probeDeslop(); }}
            disabled={deslopHealth.checking}
            title="重新探测去 AI 味服务状态"
            className="inline-flex h-6 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2 text-[10.5px] text-[#525866] hover:text-[#17191D] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${deslopHealth.checking ? "animate-spin" : ""}`} />
            <span>探活</span>
          </button>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex h-6 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2 text-[10.5px] text-[#525866] hover:text-[#17191D]"
            >
              <Settings2 className="h-3 w-3" />
              <span>模型槽位</span>
            </button>
          )}
        </div>
      </div>

      {editingEndpoint && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[#F1EDE5] pt-2">
          <span className="text-[10.5px] font-medium text-[#525866]">去 AI 味服务地址：</span>
          <input
            value={endpointDraft}
            onChange={(e) => setEndpointDraft(e.target.value)}
            placeholder={DEFAULT_DESLOP_ENDPOINT}
            className="h-7 min-w-[260px] flex-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 font-mono text-[11px] text-[#17191D] outline-none focus:border-[#FF7545] focus:bg-white"
          />
          <button
            type="button"
            onClick={handleSaveEndpoint}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#17191D] px-2.5 text-[10.5px] font-medium text-white hover:opacity-90"
          >
            <Check className="h-3 w-3" /> 保存并探活
          </button>
          <button
            type="button"
            onClick={() => setEditingEndpoint(false)}
            className="grid h-7 w-7 place-items-center rounded-lg border border-[#E5E2DB] text-[#777B83] hover:text-[#17191D]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}
    </div>
  );
}
