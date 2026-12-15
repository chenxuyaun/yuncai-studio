import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Ban, Pin, RefreshCw, SlidersHorizontal } from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import type {
  ReferencePackOverrides,
  StoryAssetView,
  StoryShotView,
} from "../story-video-api";

type OverrideMode = "auto" | "pin" | "exclude";

const ROLE_LABELS: Record<string, string> = {
  keyframe: "首帧锚点",
  prev_tail_frame: "上镜尾帧",
  hero_character_identity: "主角定妆",
  character_identity: "角色定妆",
  key_prop: "核心道具",
  prop: "道具锚点",
  location_anchor: "场景锚点",
  location: "场景环境",
  style_anchor: "全局影调",
  style_sheet: "全局影调",
};

interface Props {
  shot: StoryShotView;
  assets: StoryAssetView[];
  busy: boolean;
  onRecompile: (overrides: ReferencePackOverrides) => Promise<void> | void;
}

export function StoryReferencePackEditor({ shot, assets, busy, onRecompile }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [modes, setModes] = useState<Record<string, OverrideMode>>({});
  const [slotBudget, setSlotBudget] = useState<string>("auto");
  const [inheritPrevTail, setInheritPrevTail] = useState<boolean>(
    Boolean(shot.filmDsl?.transitionOut?.inheritsPrevTailFrame),
  );

  useEffect(() => {
    setModes({});
    setSlotBudget("auto");
    setInheritPrevTail(Boolean(shot.filmDsl?.transitionOut?.inheritsPrevTailFrame));
  }, [shot.shotId, shot.filmDsl?.transitionOut?.inheritsPrevTailFrame]);

  const assetMap = useMemo(() => {
    const m = new Map<string, StoryAssetView>();
    for (const a of assets) m.set(a.assetId, a);
    return m;
  }, [assets]);

  // 收集本镜涉及的候选资产（角色 + 场景 + 道具 + 全局风格）
  const candidateAssets = useMemo(() => {
    const ids = new Set<string>();
    for (const c of shot.filmDsl?.cast ?? []) if (c.assetId) ids.add(c.assetId);
    if (shot.filmDsl?.location?.assetId) ids.add(shot.filmDsl.location.assetId);
    for (const p of shot.filmDsl?.props ?? []) if (p.assetId) ids.add(p.assetId);
    for (const a of assets) {
      if (a.assetFamily === "style") ids.add(a.assetId);
    }
    for (const it of shot.referencePack?.items ?? []) {
      if (it.assetId && it.assetId !== "prev_shot_tail") ids.add(it.assetId);
    }
    return Array.from(ids)
      .map((id) => assetMap.get(id))
      .filter((a): a is StoryAssetView => Boolean(a));
  }, [shot, assets, assetMap]);

  const cycleMode = (assetId: string, target: OverrideMode) => {
    setModes((prev) => ({
      ...prev,
      [assetId]: prev[assetId] === target ? "auto" : target,
    }));
  };

  const handleApply = () => {
    const pinnedAssetIds = Object.entries(modes)
      .filter(([, m]) => m === "pin")
      .map(([id]) => id);
    const excludedAssetIds = Object.entries(modes)
      .filter(([, m]) => m === "exclude")
      .map(([id]) => id);
    const parsedBudget = slotBudget === "auto" ? null : Number(slotBudget);
    const overrides: ReferencePackOverrides = {
      pinnedAssetIds,
      excludedAssetIds,
      slotBudgetOverride: parsedBudget && Number.isFinite(parsedBudget) ? parsedBudget : null,
      inheritPrevTailFrame: shot.episodeShotOrder > 1 ? inheritPrevTail : false,
    };
    void onRecompile(overrides);
  };

  const pack = shot.referencePack;

  return (
    <div className="rounded-2xl border border-line bg-paper/80 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-[13px] font-semibold text-ink">
            ReferencePack 多图参考编排
          </span>
          {pack ? (
            <span className="rounded-full border border-line bg-paper-3/60 px-2 py-0.5 text-[11px] text-ink-2">
              已绑定 {pack.items.length}/{pack.maxSlotsBudget} 槽
            </span>
          ) : (
            <span className="rounded-full border border-line bg-paper-3/60 px-2 py-0.5 text-[11px] text-ink-3">
              尚未编译参考包
            </span>
          )}
          {shot.filmDsl?.transitionOut?.inheritsPrevTailFrame && (
            <span className="rounded-full border border-indigo-ink/30 bg-indigo-ink/8 px-2 py-0.5 text-[10px] text-indigo-ink">
              尾帧接戏已启用
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 rounded-full border border-line bg-paper px-2.5 py-1 text-[11px] text-ink-2 transition hover:border-cinnabar/45 hover:text-ink"
        >
          <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
          {expanded ? "收起导演编排" : "导演槽位编排"}
        </button>
      </div>

      {/* 已绑定视觉槽位卡片网格 */}
      {pack && pack.items.length > 0 ? (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {pack.items.map((it) => {
            const matchedAsset = assetMap.get(it.assetId);
            return (
              <div
                key={`${it.slotIndex}-${it.assetId}`}
                className="overflow-hidden rounded-xl border border-line bg-paper"
              >
                <div className="relative aspect-[4/3] w-full bg-paper-3/60">
                  {it.previewPath ? (
                    <img
                      src={saiosAssetUrl(it.previewPath)}
                      alt={matchedAsset?.name ?? it.promptAlias}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="grid h-full w-full place-items-center px-2 text-center text-[11px] text-ink-3">
                      {it.assetId === "prev_shot_tail" ? "上镜实测尾帧" : "未生成定妆图"}
                    </div>
                  )}
                  <span className="absolute left-1.5 top-1.5 rounded bg-ink/80 px-1.5 py-0.5 text-[10px] font-medium !text-[#FAF6EE]">
                    {it.promptAlias}
                  </span>
                </div>
                <div className="p-2">
                  <div className="truncate text-[11px] font-medium text-ink">
                    {matchedAsset?.name ?? (it.assetId === "prev_shot_tail" ? "上一镜尾帧" : it.assetId)}
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-1 text-[10px] text-ink-3">
                    <span className="truncate">{ROLE_LABELS[it.role] ?? it.role}</span>
                    {it.stateId && <span className="shrink-0 text-jade">含时间态</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[12px] text-ink-3">
          {pack
            ? "当前镜头关联的资产尚未生成定妆图，系统已自动降级为外貌文本锁定约束；生成定妆图后重编译即可注入多图参考。"
            : "点击「① 编译预检」或展开下方编排面板，按优先级装配角色、场景、道具与上镜尾帧参考图。"}
        </p>
      )}

      {/* 显式降级槽位说明 */}
      {pack && pack.degradedSlots.length > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-700/25 bg-amber-500/8 px-3 py-2 text-[11px] text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            显式降级为文本约束的槽位：
            {pack.degradedSlots
              .map((d) => {
                const nm = d.assetId ? (assetMap.get(d.assetId)?.name ?? d.assetId) : d.role;
                return `${nm}(${d.reason})`;
              })
              .join("、")}
          </span>
        </div>
      )}

      {/* 导演精细编排抽屉 */}
      {expanded && (
        <div className="space-y-3 rounded-xl border border-line/80 bg-paper-3/35 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="font-medium text-ink">精细指定各资产参考优先级（置顶 P1 / 排除出图槽）</span>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-[11px] text-ink-2">
                <span>槽位预算</span>
                <select
                  aria-label="参考图槽位预算"
                  value={slotBudget}
                  onChange={(e) => setSlotBudget(e.target.value)}
                  className="rounded-md border border-line bg-paper px-2 py-1 text-[11px] outline-none focus:border-cinnabar"
                >
                  <option value="auto">按模型默认</option>
                  <option value="1">1 槽</option>
                  <option value="2">2 槽</option>
                  <option value="3">3 槽</option>
                  <option value="4">4 槽</option>
                  <option value="6">6 槽</option>
                </select>
              </label>

              <label
                className={`flex items-center gap-1.5 text-[11px] ${
                  shot.episodeShotOrder <= 1 ? "text-ink-3 opacity-60" : "text-ink-2"
                }`}
              >
                <input
                  type="checkbox"
                  disabled={shot.episodeShotOrder <= 1}
                  checked={shot.episodeShotOrder > 1 && inheritPrevTail}
                  onChange={(e) => setInheritPrevTail(e.target.checked)}
                />
                接上一镜尾帧
              </label>
            </div>
          </div>

          <div className="space-y-1.5">
            {candidateAssets.map((a) => {
              const mode = modes[a.assetId] ?? "auto";
              return (
                <div
                  key={a.assetId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/70 bg-paper px-3 py-1.5 text-[12px]"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="truncate font-medium text-ink">{a.name}</span>
                    <span className="mono text-[10px] text-ink-3">v{a.activeVersionNo}</span>
                    {!a.previewPath && (
                      <span className="text-[10px] text-amber-800">未生图</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => cycleMode(a.assetId, "pin")}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition ${
                        mode === "pin"
                          ? "border-cinnabar bg-cinnabar !text-[#FAF6EE]"
                          : "border-line bg-paper text-ink-2 hover:border-cinnabar/40"
                      }`}
                    >
                      <Pin className="h-2.5 w-2.5" aria-hidden="true" />
                      置顶 P1
                    </button>
                    <button
                      type="button"
                      onClick={() => cycleMode(a.assetId, "exclude")}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition ${
                        mode === "exclude"
                          ? "border-ink bg-ink !text-[#FAF6EE]"
                          : "border-line bg-paper text-ink-2 hover:border-ink/40"
                      }`}
                    >
                      <Ban className="h-2.5 w-2.5" aria-hidden="true" />
                      排除出图槽
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setModes({});
                setSlotBudget("auto");
              }}
              className="rounded-full border border-line bg-paper px-3 py-1 text-[11px] text-ink-2 hover:text-ink"
            >
              重置默认
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleApply}
              className="inline-flex items-center gap-1 rounded-full bg-ink px-3.5 py-1 text-[11px] font-medium !text-[#FAF6EE] transition hover:opacity-90 disabled:opacity-50"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              按编排重编译
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
