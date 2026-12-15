import { useCallback, useEffect, useMemo, useState } from "react";
import { Clock, Eye, GitBranch, LoaderCircle, Network, Plus } from "lucide-react";
import {
  storyVideoApi,
  type NkgSnapshotView,
  type StoryDetailResponse,
  type StoryShotView,
} from "../story-video-api";

const EPISTEMIC_OPTIONS: Array<{
  value: "unaware" | "suspects" | "knows" | "believes_false";
  label: string;
  cls: string;
}> = [
  { value: "unaware", label: "不知情", cls: "border-line bg-paper-3/60 text-ink-3" },
  { value: "suspects", label: "怀疑中", cls: "border-amber-700/35 bg-amber-500/12 text-amber-900" },
  { value: "knows", label: "已知晓", cls: "border-jade/45 bg-jade/14 text-jade font-medium" },
  { value: "believes_false", label: "误信假象", cls: "border-cinnabar/40 bg-cinnabar/10 text-cinnabar" },
];

const EDGE_LABELS: Record<string, string> = {
  causes: "导致",
  enables: "促成",
  blocks: "阻断",
  reveals: "揭示",
  contradicts: "推翻",
};

interface Props {
  storyId: string;
  shots: StoryShotView[];
  clues: StoryDetailResponse["clues"];
  refreshNonce: number;
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
}

export function StoryNkgPanel({
  storyId,
  shots,
  clues,
  refreshNonce,
  onNotice,
  onError,
}: Props) {
  // "latest" 表示全部开放态，否则为 `${dayIndex}:${orderIndex}`
  const [sliceKey, setSliceKey] = useState<string>("latest");
  const [snapshot, setSnapshot] = useState<NkgSnapshotView | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // 新增时态关系表单
  const [relSource, setRelSource] = useState("");
  const [relTarget, setRelTarget] = useState("");
  const [relType, setRelType] = useState("suspects");
  const [relNote, setRelNote] = useState("");

  // 新增事件因果边表单
  const [edgeFrom, setEdgeFrom] = useState("");
  const [edgeTo, setEdgeTo] = useState("");
  const [edgeType, setEdgeType] = useState<"causes" | "enables" | "blocks" | "reveals" | "contradicts">("causes");

  const activeClock = useMemo(() => {
    if (sliceKey === "latest") return null;
    const [dStr, oStr] = sliceKey.split(":");
    const dayIndex = Number(dStr);
    const clockOrder = Number(oStr);
    if (!Number.isFinite(dayIndex) || !Number.isFinite(clockOrder)) return null;
    return { dayIndex, clockOrder };
  }, [sliceKey]);

  const loadSnapshot = useCallback(async () => {
    if (!storyId) return;
    setLoading(true);
    try {
      const snap = await storyVideoApi.nkgSnapshot(
        storyId,
        activeClock?.dayIndex,
        activeClock?.clockOrder,
      );
      setSnapshot(snap);
      if (snap.entities.length >= 2) {
        setRelSource((prev) => (prev && snap.entities.some((e) => e.entityId === prev) ? prev : snap.entities[0].entityId));
        setRelTarget((prev) => (prev && snap.entities.some((e) => e.entityId === prev) ? prev : snap.entities[1].entityId));
      }
      if (snap.events.length >= 2) {
        setEdgeFrom((prev) => (prev && snap.events.some((e) => e.eventId === prev) ? prev : snap.events[0].eventId));
        setEdgeTo((prev) => (prev && snap.events.some((e) => e.eventId === prev) ? prev : snap.events[1].eventId));
      }
    } catch (cause) {
      onError?.(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, [storyId, activeClock, onError]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot, refreshNonce]);

  const characterEntities = useMemo(
    () => (snapshot?.entities ?? []).filter((e) => e.entityType === "character"),
    [snapshot],
  );

  const eventMap = useMemo(() => {
    const m = new Map<string, { summary: string; dayIndex: number; clockOrder: number }>();
    for (const ev of snapshot?.events ?? []) {
      m.set(ev.eventId, { summary: ev.summary, dayIndex: ev.dayIndex, clockOrder: ev.clockOrder });
    }
    return m;
  }, [snapshot]);

  const handleEpistemicChange = async (
    characterEntityId: string,
    clueId: string,
    epistemicState: "unaware" | "suspects" | "knows" | "believes_false",
  ) => {
    setSubmitting(true);
    try {
      const dayIndex = activeClock?.dayIndex ?? 1;
      const clockOrder = activeClock?.clockOrder ?? 0;
      const matchedShot = shots.find(
        (s) => s.storyClock.dayIndex === dayIndex && s.storyClock.orderIndex === clockOrder,
      );
      const next = await storyVideoApi.nkgUpsertKnowledge({
        storyId,
        characterEntityId,
        factOrClueId: clueId,
        epistemicState,
        dayIndex,
        clockOrder,
        learnedInShotId: matchedShot?.shotId,
      });
      setSnapshot(next);
      onNotice?.(`已更新角色在 D${dayIndex}·#${clockOrder} 的认知防剧透状态`);
    } catch (cause) {
      onError?.(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddRelation = async () => {
    if (!relSource || !relTarget || !relType.trim()) return;
    setSubmitting(true);
    try {
      const dayIndex = activeClock?.dayIndex ?? 1;
      const clockOrder = activeClock?.clockOrder ?? 0;
      const next = await storyVideoApi.nkgUpsertRelation({
        storyId,
        sourceEntityId: relSource,
        targetEntityId: relTarget,
        relationType: relType.trim(),
        dayIndex,
        clockOrder,
        note: relNote.trim(),
      });
      setSnapshot(next);
      setRelNote("");
      onNotice?.(`已在 D${dayIndex}·#${clockOrder} 写入实体时态关系`);
    } catch (cause) {
      onError?.(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddCausalEdge = async () => {
    if (!edgeFrom || !edgeTo) return;
    setSubmitting(true);
    try {
      const next = await storyVideoApi.nkgAddCausalEdge({
        storyId,
        fromEventId: edgeFrom,
        toEventId: edgeTo,
        edgeType,
      });
      setSnapshot(next);
      onNotice?.("已写入事件因果链并完成环路校验");
    } catch (cause) {
      onError?.(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 时间切片控制栏 */}
      <div className="rounded-2xl border border-line bg-paper/90 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Network className="h-4 w-4 text-cinnabar" aria-hidden="true" />
            <h3 className="text-[15px] font-semibold text-ink">
              三层叙事知识图谱（NKG · 时态切片查询）
            </h3>
            {loading && <LoaderCircle className="h-3.5 w-3.5 animate-spin text-cinnabar" />}
          </div>
          <div className="flex items-center gap-2 text-[11px] text-ink-3">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              当前切片：
              {activeClock
                ? `AS OF D${activeClock.dayIndex}·#${activeClock.clockOrder}`
                : "全部开放态（最新进展）"}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setSliceKey("latest")}
            className={`rounded-full border px-2.5 py-1 text-[11px] transition ${
              sliceKey === "latest"
                ? "border-cinnabar bg-cinnabar !text-[#FAF6EE]"
                : "border-line bg-paper text-ink-2 hover:border-cinnabar/45"
            }`}
          >
            全部开放态
          </button>
          <button
            type="button"
            onClick={() => setSliceKey("1:0")}
            className={`rounded-full border px-2.5 py-1 text-[11px] transition ${
              sliceKey === "1:0"
                ? "border-cinnabar bg-cinnabar !text-[#FAF6EE]"
                : "border-line bg-paper text-ink-2 hover:border-cinnabar/45"
            }`}
          >
            开场前 D1·#0
          </button>
          {shots.map((sh) => {
            const k = `${sh.storyClock.dayIndex}:${sh.storyClock.orderIndex}`;
            return (
              <button
                key={sh.shotId}
                type="button"
                onClick={() => setSliceKey(k)}
                className={`rounded-full border px-2.5 py-1 text-[11px] transition ${
                  sliceKey === k
                    ? "border-cinnabar bg-cinnabar !text-[#FAF6EE]"
                    : "border-line bg-paper text-ink-2 hover:border-cinnabar/45"
                }`}
              >
                镜 #{sh.episodeShotOrder}
              </button>
            );
          })}
        </div>
      </div>

      {/* Layer 3: 角色认知防剧透矩阵 */}
      <div className="rounded-2xl border border-line bg-paper/85 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Eye className="h-4 w-4 text-jade" aria-hidden="true" />
            <h4 className="text-[14px] font-semibold text-ink">
              Layer 3 · 角色认知防剧透矩阵（Character × Clue）
            </h4>
          </div>
          <span className="text-[11px] text-ink-3">
            L1 JEV 依据此时刻矩阵拦截未揭晓伏笔台词
          </span>
        </div>

        {characterEntities.length === 0 || clues.length === 0 ? (
          <p className="text-[12px] text-ink-3">
            暂无角色实体或伏笔线索，载入 12 镜演示剧或从小说建剧后自动建立。
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-line text-[11px] text-ink-3">
                  <th className="py-2 pr-3 font-medium">角色</th>
                  {clues.map((c) => (
                    <th key={c.clueId} className="py-2 px-2 font-medium">
                      <div className="mono text-[10px] text-ink-3">{c.clueId}</div>
                      <div className="max-w-[200px] truncate text-ink" title={c.description}>
                        {c.description}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {characterEntities.map((ch) => (
                  <tr key={ch.entityId} className="border-b border-line/60 last:border-0">
                    <td className="py-2.5 pr-3 font-medium text-ink">{ch.name}</td>
                    {clues.map((c) => {
                      const cell = snapshot?.epistemicMatrix.find(
                        (m) => m.characterEntityId === ch.entityId && m.clueId === c.clueId,
                      );
                      const st = cell?.epistemicState ?? "unaware";
                      const meta =
                        EPISTEMIC_OPTIONS.find((o) => o.value === st) ?? EPISTEMIC_OPTIONS[0];
                      return (
                        <td key={c.clueId} className="py-2 px-2 align-middle">
                          <div className="flex flex-col gap-1">
                            <select
                              aria-label={`${ch.name}对${c.clueId}的认知状态`}
                              disabled={submitting}
                              value={st}
                              onChange={(e) =>
                                void handleEpistemicChange(
                                  ch.entityId,
                                  c.clueId,
                                  e.target.value as "unaware" | "suspects" | "knows" | "believes_false",
                                )
                              }
                              className={`w-fit rounded-full border px-2.5 py-0.5 text-[11px] outline-none ${meta.cls}`}
                            >
                              {EPISTEMIC_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                            {cell?.learnedInShotId && (
                              <span className="mono text-[10px] text-ink-3">
                                源自 {cell.learnedInShotId}
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Layer 1 + Layer 2 并排网格 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Layer 1: 实体与时态关系 */}
        <div className="rounded-2xl border border-line bg-paper/85 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-[14px] font-semibold text-ink">
              Layer 1 · 实体与时态关系 ({snapshot?.relations.length ?? 0})
            </h4>
            <span className="text-[11px] text-ink-3">
              实体 {snapshot?.entities.length ?? 0} 个
            </span>
          </div>

          <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-1">
            {(snapshot?.relations ?? []).length === 0 ? (
              <p className="text-[12px] text-ink-3">暂无实体时态关系记录。</p>
            ) : (
              (snapshot?.relations ?? []).map((rel) => (
                <div
                  key={rel.relationId}
                  className={`rounded-xl border px-3 py-2 text-[12px] ${
                    rel.activeAtClock
                      ? "border-jade/35 bg-paper"
                      : "border-line/60 bg-paper-3/30 opacity-65"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">
                      {rel.sourceName}
                      <span className="mx-1.5 rounded bg-paper-3 px-1.5 py-0.5 text-[10px] text-indigo-ink">
                        {rel.relationType}
                      </span>
                      {rel.targetName}
                    </span>
                    <span
                      className={`shrink-0 text-[10px] ${
                        rel.activeAtClock ? "text-jade font-medium" : "text-ink-3"
                      }`}
                    >
                      {rel.activeAtClock ? "当前生效" : "非当前区间"}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-ink-3">
                    <span className="truncate">{rel.note || "无备注"}</span>
                    <span className="mono shrink-0">
                      D{rel.validFromDay}·#{rel.validFromOrder} →{" "}
                      {rel.validToDay != null ? `D${rel.validToDay}·#${rel.validToOrder ?? 0}` : "开放"}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* 新增时态关系紧凑表单 */}
          {(snapshot?.entities.length ?? 0) >= 2 && (
            <div className="space-y-2 border-t border-line/70 pt-3">
              <div className="grid grid-cols-3 gap-1.5">
                <select
                  aria-label="关系起点实体"
                  value={relSource}
                  onChange={(e) => setRelSource(e.target.value)}
                  className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px] outline-none"
                >
                  {(snapshot?.entities ?? []).map((e) => (
                    <option key={e.entityId} value={e.entityId}>
                      {e.name}
                    </option>
                  ))}
                </select>
                <input
                  value={relType}
                  onChange={(e) => setRelType(e.target.value)}
                  placeholder="关系(如 trusts)"
                  className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px] outline-none focus:border-cinnabar"
                />
                <select
                  aria-label="关系终点实体"
                  value={relTarget}
                  onChange={(e) => setRelTarget(e.target.value)}
                  className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px] outline-none"
                >
                  {(snapshot?.entities ?? []).map((e) => (
                    <option key={e.entityId} value={e.entityId}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <input
                  value={relNote}
                  onChange={(e) => setRelNote(e.target.value)}
                  placeholder="关系变化说明（按当前切片时刻生效）"
                  className="flex-1 rounded-lg border border-line bg-paper px-2.5 py-1 text-[11px] outline-none focus:border-cinnabar"
                />
                <button
                  type="button"
                  disabled={submitting || !relSource || !relTarget || relSource === relTarget}
                  onClick={() => void handleAddRelation()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full bg-ink px-3 py-1 text-[11px] font-medium !text-[#FAF6EE] hover:opacity-90 disabled:opacity-50"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  新增关系
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Layer 2: 事件因果链 */}
        <div className="rounded-2xl border border-line bg-paper/85 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <GitBranch className="h-4 w-4 text-indigo-ink" aria-hidden="true" />
              <h4 className="text-[14px] font-semibold text-ink">
                Layer 2 · 事件因果链 ({snapshot?.eventEdges.length ?? 0} 条边)
              </h4>
            </div>
            <span className="text-[11px] text-ink-3">
              自动拦截因果环路
            </span>
          </div>

          <div className="max-h-[210px] space-y-1.5 overflow-y-auto pr-1">
            {(snapshot?.eventEdges ?? []).length === 0 ? (
              <p className="text-[12px] text-ink-3">暂无因果连边。</p>
            ) : (
              (snapshot?.eventEdges ?? []).map((edge) => {
                const fromEv = eventMap.get(edge.fromEventId);
                const toEv = eventMap.get(edge.toEventId);
                return (
                  <div
                    key={`${edge.fromEventId}-${edge.toEventId}-${edge.edgeType}`}
                    className="rounded-xl border border-line/70 bg-paper px-3 py-2 text-[11px]"
                  >
                    <div className="flex items-center gap-1.5 text-ink">
                      <span className="truncate font-medium">
                        {fromEv ? `D${fromEv.dayIndex}·#${fromEv.clockOrder} ${fromEv.summary}` : edge.fromEventId}
                      </span>
                      <span className="shrink-0 rounded bg-indigo-ink/10 px-1.5 py-0.5 text-[10px] text-indigo-ink">
                        {EDGE_LABELS[edge.edgeType] ?? edge.edgeType} →
                      </span>
                      <span className="truncate">
                        {toEv ? `D${toEv.dayIndex}·#${toEv.clockOrder} ${toEv.summary}` : edge.toEventId}
                      </span>
                    </div>
                  </div>
                );
              })
            )}

            {(snapshot?.events ?? []).length > 0 && (
              <div className="pt-1">
                <div className="mb-1 text-[10px] font-medium text-ink-3">关键剧情事件节点</div>
                <div className="flex flex-wrap gap-1">
                  {(snapshot?.events ?? []).map((ev) => (
                    <span
                      key={ev.eventId}
                      title={`${ev.summary} (${ev.commitStatus})`}
                      className={`rounded-full border px-2 py-0.5 text-[10px] ${
                        ev.commitStatus === "committed"
                          ? "border-jade/40 bg-jade/10 text-jade"
                          : ev.commitStatus === "rolled_back"
                            ? "border-cinnabar/40 bg-cinnabar/8 text-cinnabar line-through"
                            : ev.happenedByClock
                              ? "border-line bg-paper text-ink-2"
                              : "border-line/60 bg-paper-3/40 text-ink-3 opacity-60"
                      }`}
                    >
                      D{ev.dayIndex}·#{ev.clockOrder} {ev.summary.slice(0, 14)}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 新增事件因果边紧凑表单 */}
          {(snapshot?.events.length ?? 0) >= 2 && (
            <div className="space-y-2 border-t border-line/70 pt-3">
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                <select
                  aria-label="前置因事件"
                  value={edgeFrom}
                  onChange={(e) => setEdgeFrom(e.target.value)}
                  className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px] outline-none"
                >
                  {(snapshot?.events ?? []).map((ev) => (
                    <option key={ev.eventId} value={ev.eventId}>
                      D{ev.dayIndex}·#{ev.clockOrder} {ev.summary.slice(0, 14)}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="因果边类型"
                  value={edgeType}
                  onChange={(e) =>
                    setEdgeType(
                      e.target.value as "causes" | "enables" | "blocks" | "reveals" | "contradicts",
                    )
                  }
                  className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px] outline-none"
                >
                  {Object.entries(EDGE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl} ({k})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="后置果事件"
                  value={edgeTo}
                  onChange={(e) => setEdgeTo(e.target.value)}
                  className="rounded-lg border border-line bg-paper px-2 py-1 text-[11px] outline-none"
                >
                  {(snapshot?.events ?? []).map((ev) => (
                    <option key={ev.eventId} value={ev.eventId}>
                      D{ev.dayIndex}·#{ev.clockOrder} {ev.summary.slice(0, 14)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={submitting || !edgeFrom || !edgeTo || edgeFrom === edgeTo}
                  onClick={() => void handleAddCausalEdge()}
                  className="inline-flex items-center gap-1 rounded-full bg-ink px-3 py-1 text-[11px] font-medium !text-[#FAF6EE] hover:opacity-90 disabled:opacity-50"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  关联因果边
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
