import { useState } from "react";
import { BookMarked, Check, PauseCircle, Plus, Trash2 } from "lucide-react";
import type { ProductionExperienceView } from "../story-video-api";

const STATUS_BADGES: Record<string, { label: string; cls: string }> = {
  confirmed: { label: "已确认生效", cls: "border-jade/45 bg-jade/12 text-jade font-medium" },
  candidate: { label: "候选待确认", cls: "border-amber-700/35 bg-amber-500/12 text-amber-900" },
  disabled: { label: "已停用", cls: "border-line bg-paper-3/60 text-ink-3" },
};

interface Props {
  experiences: ProductionExperienceView[];
  busy: boolean;
  onCreate: (args: {
    category: string;
    patternSummary: string;
    visualHint?: string;
    motionHint?: string;
    negativeHint?: string;
  }) => Promise<void> | void;
  onUpdateStatus: (
    experienceId: string,
    status: "candidate" | "confirmed" | "disabled",
  ) => Promise<void> | void;
  onDelete: (experienceId: string) => Promise<void> | void;
}

export function StoryExperiencePanel({
  experiences,
  busy,
  onCreate,
  onUpdateStatus,
  onDelete,
}: Props) {
  const [showForm, setShowForm] = useState(false);
  const [category, setCategory] = useState("motion_control");
  const [summary, setSummary] = useState("");
  const [visualHint, setVisualHint] = useState("");
  const [motionHint, setMotionHint] = useState("");
  const [negativeHint, setNegativeHint] = useState("");

  const handleSubmit = async () => {
    if (!summary.trim()) return;
    await onCreate({
      category,
      patternSummary: summary.trim(),
      visualHint: visualHint.trim() || undefined,
      motionHint: motionHint.trim() || undefined,
      negativeHint: negativeHint.trim() || undefined,
    });
    setSummary("");
    setVisualHint("");
    setMotionHint("");
    setNegativeHint("");
    setShowForm(false);
  };

  const confirmedCount = experiences.filter((e) => e.status === "confirmed" && e.authorConfirmed).length;

  return (
    <div className="rounded-2xl border border-line bg-paper/85 p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookMarked className="h-4 w-4 text-cinnabar" aria-hidden="true" />
          <h3 className="text-[14px] font-semibold text-ink">
            生产经验记忆（Production Experience Memory）
          </h3>
          <span className="rounded-full border border-line bg-paper-3/60 px-2 py-0.5 text-[11px] text-ink-2">
            生效 {confirmedCount} / 总计 {experiences.length}
          </span>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-3 py-1 text-[11px] text-ink-2 hover:border-cinnabar/45 hover:text-ink disabled:opacity-50"
        >
          <Plus className="h-3 w-3" aria-hidden="true" />
          {showForm ? "收起表单" : "沉淀经验规则"}
        </button>
      </div>

      <p className="text-[11px] text-ink-3">
        仅经作者显式点选「确认生效」的经验规则会注入 Prompt Compiler；候选经验与停用规则不会影响提示词编译。
      </p>

      {showForm && (
        <div className="space-y-2.5 rounded-xl border border-cinnabar/35 bg-paper p-3.5 text-[12px]">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <select
              aria-label="经验类别"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[12px] outline-none"
            >
              <option value="motion_control">运镜与动作控制</option>
              <option value="character_consistency">角色外貌一致性</option>
              <option value="prop_continuity">道具连贯性</option>
              <option value="lighting_style">光影与氛围稳定</option>
            </select>
            <input
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="经验摘要（如：雨夜近景拾物需明确手指起止轨迹）"
              className="sm:col-span-2 rounded-lg border border-line bg-paper px-3 py-1.5 text-[12px] outline-none focus:border-cinnabar"
            />
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
            <input
              value={visualHint}
              onChange={(e) => setVisualHint(e.target.value)}
              placeholder="首帧视觉补充建议（可选）"
              className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[11px] outline-none focus:border-cinnabar"
            />
            <input
              value={motionHint}
              onChange={(e) => setMotionHint(e.target.value)}
              placeholder="视频运动补充建议（可选）"
              className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[11px] outline-none focus:border-cinnabar"
            />
            <input
              value={negativeHint}
              onChange={(e) => setNegativeHint(e.target.value)}
              placeholder="负面避坑词（如：手部冻结不动）"
              className="rounded-lg border border-line bg-paper px-2.5 py-1.5 text-[11px] outline-none focus:border-cinnabar"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-full border border-line bg-paper px-3 py-1 text-[11px] text-ink-3 hover:text-ink"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy || !summary.trim()}
              onClick={() => void handleSubmit()}
              className="rounded-full bg-ink px-3.5 py-1 text-[11px] font-medium !text-[#FAF6EE] hover:opacity-90 disabled:opacity-50"
            >
              保存为候选规则
            </button>
          </div>
        </div>
      )}

      {experiences.length === 0 ? (
        <p className="text-[12px] text-ink-3">
          暂无生产经验记录。当镜头经历 JEV 靶向修复并被你采纳提交时会自动沉淀候选经验，也可手动添加常用提示词约束。
        </p>
      ) : (
        <div className="space-y-2">
          {experiences.map((exp) => {
            const badge = STATUS_BADGES[exp.status] ?? STATUS_BADGES.candidate;
            return (
              <div
                key={exp.experienceId}
                className="rounded-xl border border-line/75 bg-paper p-3 space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded-full border px-2 py-0.5 text-[10px] ${badge.cls}`}>
                        {badge.label}
                      </span>
                      <span className="rounded bg-paper-3/70 px-1.5 py-0.5 text-[10px] text-ink-2">
                        {exp.category}
                      </span>
                      {exp.sourceReportId && (
                        <span className="mono text-[10px] text-ink-3">
                          源自 {exp.sourceReportId}
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] font-medium text-ink">{exp.patternSummary}</p>
                    <div className="flex flex-wrap gap-1.5 text-[11px] text-ink-2">
                      {exp.recommendedRule.visualHint && (
                        <span className="rounded bg-paper-3/50 px-2 py-0.5">
                          首帧：{exp.recommendedRule.visualHint}
                        </span>
                      )}
                      {exp.recommendedRule.motionHint && (
                        <span className="rounded bg-paper-3/50 px-2 py-0.5">
                          运动：{exp.recommendedRule.motionHint}
                        </span>
                      )}
                      {exp.recommendedRule.negativeHint && (
                        <span className="rounded bg-cinnabar/8 px-2 py-0.5 text-cinnabar">
                          避坑：{exp.recommendedRule.negativeHint}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {exp.status !== "confirmed" ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onUpdateStatus(exp.experienceId, "confirmed")}
                        className="inline-flex items-center gap-1 rounded-full bg-jade px-2.5 py-1 text-[11px] font-medium !text-[#FAF6EE] hover:opacity-90 disabled:opacity-50"
                      >
                        <Check className="h-3 w-3" aria-hidden="true" />
                        确认生效
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onUpdateStatus(exp.experienceId, "disabled")}
                        className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] text-ink-2 hover:text-ink disabled:opacity-50"
                      >
                        <PauseCircle className="h-3 w-3" aria-hidden="true" />
                        停用
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onDelete(exp.experienceId)}
                      title="遗忘删除"
                      className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2 py-1 text-[11px] text-ink-3 hover:border-cinnabar/45 hover:text-cinnabar disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                      遗忘
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
