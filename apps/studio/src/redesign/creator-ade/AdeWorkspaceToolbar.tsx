import { useMemo, useState } from "react";
import { Activity, BookOpen, Check, ChevronDown, ChevronUp, RotateCcw, ShieldAlert, Zap } from "lucide-react";
import {
  BUILTIN_CHANNEL_PRESETS,
  saveChannelRules,
  type ChannelRulesProfile,
} from "./channel-rules";
import { saveReactionPolicy, type ReactionPolicy } from "./reactions-engine";
import { summarizeTraceEvents, type CreationTraceEvent } from "./trace-log";

interface AdeWorkspaceToolbarProps {
  channelRules: ChannelRulesProfile;
  onChangeChannelRules: (next: ChannelRulesProfile) => void;
  reactionPolicy: ReactionPolicy;
  onChangeReactionPolicy: (next: ReactionPolicy) => void;
  traceEvents: CreationTraceEvent[];
  onClearTrace?: () => void;
}

/**
 * Creation ADE 工作区工具条（紧贴 BYOS 槽位栏下方）：
 * 1. 频道人设宪法（CREATOR_RULES，借鉴 Traycer AGENTS.md）：一次设置，自动注入每次采编与质检。
 * 2. 结构化执行轨迹（Trace Timeline，借鉴 Zed ACP / T3 Code）：透明展示每步槽位、耗时与降级记录。
 */
export function AdeWorkspaceToolbar({
  channelRules,
  onChangeChannelRules,
  reactionPolicy,
  onChangeReactionPolicy,
  traceEvents,
  onClearTrace,
}: AdeWorkspaceToolbarProps) {
  const [openPanel, setOpenPanel] = useState<"none" | "rules" | "trace">("none");
  const [draftRules, setDraftRules] = useState<ChannelRulesProfile>(channelRules);
  const [forbiddenInput, setForbiddenInput] = useState(channelRules.forbiddenWords.join("、"));
  const [savedTip, setSavedTip] = useState(false);

  const traceSummary = useMemo(() => summarizeTraceEvents(traceEvents), [traceEvents]);

  const toggleRules = () => {
    if (openPanel === "rules") {
      setOpenPanel("none");
    } else {
      setDraftRules(channelRules);
      setForbiddenInput(channelRules.forbiddenWords.join("、"));
      setOpenPanel("rules");
    }
  };

  const handleSaveRules = () => {
    const words = forbiddenInput
      .split(/[、,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const saved = saveChannelRules({
      ...draftRules,
      forbiddenWords: words,
    });
    onChangeChannelRules(saved);
    setSavedTip(true);
    setTimeout(() => setSavedTip(false), 1800);
  };

  const applyPreset = (preset: ChannelRulesProfile) => {
    const cloned: ChannelRulesProfile = {
      ...preset,
      forbiddenWords: [...preset.forbiddenWords],
    };
    setDraftRules(cloned);
    setForbiddenInput(cloned.forbiddenWords.join("、"));
  };

  return (
    <div className="mb-4 rounded-2xl border border-[#EFECE6] bg-white px-3.5 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleRules}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium transition-colors ${
              openPanel === "rules"
                ? "border-[#FF7545]/50 bg-[#FFF8F4] text-[#D95525]"
                : "border-[#E5E2DB] bg-[#FAF8F4] text-[#17191D] hover:border-[#FF7545]"
            }`}
          >
            <BookOpen className="h-3.5 w-3.5 text-[#FF7545]" />
            <span>频道宪法：{channelRules.name}</span>
            <span className="text-[10.5px] text-[#8C93A4]">
              ({channelRules.forbiddenWords.length} 禁词)
            </span>
            {openPanel === "rules" ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>

          <button
            type="button"
            onClick={() => setOpenPanel((prev) => (prev === "trace" ? "none" : "trace"))}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium transition-colors ${
              openPanel === "trace"
                ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                : "border-[#E5E2DB] bg-[#FAF8F4] text-[#525866] hover:border-indigo-300 hover:text-[#17191D]"
            }`}
          >
            <Activity className="h-3.5 w-3.5 text-indigo-500" />
            <span>执行轨迹 ({traceSummary.totalEvents})</span>
            {traceSummary.fallbackCount > 0 && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.2 text-[10px] text-amber-800">
                <ShieldAlert className="h-2.5 w-2.5" />
                {traceSummary.fallbackCount} 降级
              </span>
            )}
            {traceSummary.totalDurationMs > 0 && (
              <span className="text-[10.5px] text-[#8C93A4]">
                {(traceSummary.totalDurationMs / 1000).toFixed(1)}s
              </span>
            )}
            {openPanel === "trace" ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>

          <button
            type="button"
            onClick={() => {
              const next = saveReactionPolicy({ autoHealScript: !reactionPolicy.autoHealScript });
              onChangeReactionPolicy(next);
            }}
            title="借鉴 agent-orchestrator Reactions：质检 < 75 分或含禁词时自动回炉精修（最多 2 次，超过熔断交由人工）"
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium transition-colors ${
              reactionPolicy.autoHealScript
                ? "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                : "border-[#E5E2DB] bg-[#FAF8F4] text-[#8C93A4] hover:text-[#17191D]"
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            <span>
              质检自愈：{reactionPolicy.autoHealScript ? `开 (≤${reactionPolicy.maxRetries}次)` : "关"}
            </span>
          </button>
        </div>

        <span className="text-[10.5px] text-[#8C93A4]">
          CREATOR_RULES 自动注入撰稿 · 每次执行留痕可追溯
        </span>
      </div>

      {openPanel === "rules" && (
        <div className="mt-2.5 space-y-2.5 border-t border-[#EFECE6] pt-2.5 text-[11.5px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[#8C93A4]">快速套用频道模板：</span>
            {BUILTIN_CHANNEL_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset)}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                  draftRules.id === preset.id
                    ? "border-[#FF7545] bg-[#FFF0E8] font-medium text-[#D95525]"
                    : "border-[#E5E2DB] bg-white text-[#525866] hover:border-[#FF7545]"
                }`}
              >
                {preset.name}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-0.5 block text-[10.5px] text-[#8C93A4]">频道名称</span>
              <input
                value={draftRules.name}
                onChange={(e) => setDraftRules((p) => ({ ...p, id: "custom", name: e.target.value }))}
                className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
              />
            </label>
            <label className="block">
              <span className="mb-0.5 block text-[10.5px] text-[#8C93A4]">目标受众</span>
              <input
                value={draftRules.audience}
                onChange={(e) => setDraftRules((p) => ({ ...p, audience: e.target.value }))}
                className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
              />
            </label>
            <label className="block">
              <span className="mb-0.5 block text-[10.5px] text-[#8C93A4]">口吻风格</span>
              <input
                value={draftRules.tone}
                onChange={(e) => setDraftRules((p) => ({ ...p, tone: e.target.value }))}
                className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
              />
            </label>
            <label className="block">
              <span className="mb-0.5 block text-[10.5px] text-[#8C93A4]">3 秒开头纪律</span>
              <input
                value={draftRules.hookRule}
                onChange={(e) => setDraftRules((p) => ({ ...p, hookRule: e.target.value }))}
                className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
              />
            </label>
          </div>

          <label className="block">
            <span className="mb-0.5 block text-[10.5px] text-[#8C93A4]">
              频道禁用词（顿号或逗号分隔，自动注入撰稿 + 审稿质检红牌扫描）
            </span>
            <input
              value={forbiddenInput}
              onChange={(e) => setForbiddenInput(e.target.value)}
              className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
            />
          </label>

          <label className="block">
            <span className="mb-0.5 block text-[10.5px] text-[#8C93A4]">额外写作宪法（CREATOR_RULES）</span>
            <textarea
              rows={2}
              value={draftRules.extraDirective}
              onChange={(e) => setDraftRules((p) => ({ ...p, extraDirective: e.target.value }))}
              className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
            />
          </label>

          <div className="flex items-center justify-end gap-2">
            {savedTip && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700">
                <Check className="h-3.5 w-3.5" />
                已保存并立即生效
              </span>
            )}
            <button
              type="button"
              onClick={handleSaveRules}
              className="rounded-lg bg-[#17191D] px-3 py-1 text-[11.5px] font-medium text-white hover:opacity-90"
            >
              保存频道宪法
            </button>
          </div>
        </div>
      )}

      {openPanel === "trace" && (
        <div className="mt-2.5 border-t border-[#EFECE6] pt-2.5 text-[11.5px]">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] text-[#8C93A4]">
              最近 {traceEvents.length} 条执行记录（最新在前）
            </span>
            {traceEvents.length > 0 && onClearTrace && (
              <button
                type="button"
                onClick={onClearTrace}
                className="inline-flex items-center gap-1 text-[11px] text-[#8C93A4] hover:text-[#17191D]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>清空记录</span>
              </button>
            )}
          </div>
          {traceEvents.length === 0 ? (
            <div className="rounded-xl bg-[#FAF8F4] px-3 py-2 text-[11px] text-[#8C93A4]">
              暂无执行轨迹。点击「4 步采编」「160 去 AI 味」或「合成成片」后，这里会记录真实槽位、耗时与降级路径。
            </div>
          ) : (
            <div className="max-h-40 space-y-1.5 overflow-y-auto">
              {traceEvents.slice(0, 15).map((ev) => (
                <div
                  key={ev.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F0ECE4] bg-[#FAF8F4] px-2.5 py-1.5"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                        ev.status === "ok"
                          ? "bg-emerald-50 text-emerald-700"
                          : ev.status === "fallback"
                            ? "bg-amber-50 text-amber-800"
                            : "bg-rose-50 text-rose-700"
                      }`}
                    >
                      {ev.status === "ok" ? "OK" : ev.status === "fallback" ? "降级" : "异常"}
                    </span>
                    <span className="font-medium text-[#17191D]">{ev.phase}</span>
                    <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#525866]">
                      {ev.slot}:{ev.providerId}
                    </span>
                    <span className="text-[#525866]">{ev.summary}</span>
                  </div>
                  <span className="font-mono text-[10.5px] text-[#8C93A4]">
                    {ev.durationMs >= 1000
                      ? `${(ev.durationMs / 1000).toFixed(1)}s`
                      : `${ev.durationMs}ms`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
