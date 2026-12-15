/**
 * AI Video OS 「作品状态引擎」（#world）—— 暖纸浅色版：
 * 1:1 复刻 AI-Video-OS-v2.2 放射状 6 节点 WorldState 依赖图（故事/角色/场景/资产/时间/质量），
 * 全部节点数值、卫星叶子节点与影响链均由 `computeVideoOsWorldStatus(state)` 实时驱动。
 */
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  GitBranch,
  RotateCcw,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  computeTotalProjectDuration,
  computeVideoOsWorldStatus,
  ensureVideoOsMeta,
  formatNleTimecode,
} from "../nle/nle-engine";
import type { VideoOsRoute, VideoOsViewContext } from "./video-os-types";

interface Props {
  ctx: VideoOsViewContext;
}

type WorldNodeId = "story" | "character" | "scene" | "asset" | "time" | "quality";

interface NodeSpec {
  id: WorldNodeId;
  label: string;
  x: number;
  y: number;
  accent: string;
  route: VideoOsRoute;
  summary: (w: ReturnType<typeof computeVideoOsWorldStatus>, state: VideoOsViewContext["state"]) => string;
  score: (w: ReturnType<typeof computeVideoOsWorldStatus>) => number;
  deps: WorldNodeId[];
}

const WORLD_NODES: NodeSpec[] = [
  {
    id: "story",
    label: "故事状态",
    x: 450,
    y: 108,
    accent: "#FF7545",
    route: "script",
    summary: (w) => `${w.meta.scenes.length} 场次 · 剧本完成 ${w.storyScore}%`,
    score: (w) => w.storyScore,
    deps: ["character", "scene", "time"],
  },
  {
    id: "character",
    label: "角色状态",
    x: 260,
    y: 204,
    accent: "#7959F5",
    route: "assets",
    summary: (_w, st) => `${st.voiceoverTrack.length} 段声线 · 一致性锚定`,
    score: (w) => w.visualScore,
    deps: ["story", "asset", "quality"],
  },
  {
    id: "scene",
    label: "场景状态",
    x: 640,
    y: 204,
    accent: "#0891B2",
    route: "storyboard",
    summary: (w, st) => `${w.meta.scenes.length} 场景 · ${st.videoTrack.length} 镜头`,
    score: (w) => Math.round((w.storyScore + w.visualScore) / 2),
    deps: ["story", "asset", "time"],
  },
  {
    id: "asset",
    label: "资产关系",
    x: 260,
    y: 352,
    accent: "#D97706",
    route: "assets",
    summary: (_w, st) => `${st.assets.length} 份真实媒体已入库`,
    score: (w) => w.visualScore,
    deps: ["character", "scene", "quality"],
  },
  {
    id: "time",
    label: "时间状态",
    x: 640,
    y: 352,
    accent: "#059669",
    route: "timeline",
    summary: (w, st) => `${formatNleTimecode(w.totalDurationSec)} · ${st.subtitleTrack.length} 字幕`,
    score: (w) => w.audioScore,
    deps: ["story", "scene", "quality"],
  },
  {
    id: "quality",
    label: "质量状态",
    x: 450,
    y: 422,
    accent: "#E11D48",
    route: "review",
    summary: (w) => `${w.continuityScore}分 · ${w.unresolvedFindings.length} 项待核`,
    score: (w) => w.continuityScore,
    deps: ["character", "asset", "time"],
  },
];

export function VideoOsWorldEngineView({ ctx }: Props) {
  const { state } = ctx;
  const world = computeVideoOsWorldStatus(state);
  const meta = ensureVideoOsMeta(state);
  const totalDur = computeTotalProjectDuration(state);

  const [selectedId, setSelectedId] = useState<WorldNodeId>("story");
  const [selectedLeaf, setSelectedLeaf] = useState<{ id: string; label: string } | null>(null);
  const [zoomPct, setZoomPct] = useState(100);
  const [showEdges, setShowEdges] = useState(true);
  const [showLeaves, setShowLeaves] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<"info" | "deps" | "assets" | "health">("info");

  const activeNode = WORLD_NODES.find((n) => n.id === selectedId) ?? WORLD_NODES[0];

  const leafNodes = useMemo(() => {
    const items: Array<{ id: string; parent: WorldNodeId; label: string; dx: number; dy: number }> = [];
    meta.scenes.slice(0, 3).forEach((s, i) => {
      items.push({ id: `sc-${s.id}`, parent: "story", label: s.title.slice(0, 8), dx: (i - 1) * 92, dy: -58 });
    });
    state.videoTrack.slice(0, 3).forEach((v, i) => {
      items.push({ id: `sh-${v.id}`, parent: "scene", label: v.label.slice(0, 8), dx: 96, dy: (i - 1) * 44 });
    });
    state.assets.slice(0, 3).forEach((a, i) => {
      items.push({ id: `as-${a.id}`, parent: "asset", label: a.name.slice(0, 8), dx: -102, dy: (i - 1) * 42 });
    });
    if (state.bgmTrack[0]) {
      items.push({ id: "bgm-0", parent: "time", label: state.bgmTrack[0].label.slice(0, 8), dx: 102, dy: 28 });
    }
    if (state.voiceoverTrack[0]) {
      items.push({ id: "vo-0", parent: "character", label: "主口播声线", dx: -104, dy: -26 });
    }
    return items;
  }, [meta.scenes, state.assets, state.bgmTrack, state.videoTrack, state.voiceoverTrack]);

  const toggleResolvedFinding = (findingId: string) => {
    ctx.onCommitState((prev) => {
      const cur = ensureVideoOsMeta(prev);
      const exists = cur.resolvedFindingIds.includes(findingId);
      return {
        ...prev,
        videoOsMeta: {
          ...cur,
          resolvedFindingIds: exists
            ? cur.resolvedFindingIds.filter((x) => x !== findingId)
            : [...cur.resolvedFindingIds, findingId],
        },
      };
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 顶栏 */}
      <section className="tactile-card flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-white p-4">
        <div>
          <div className="flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-[#7959F5]" />
            <h2 className="text-[16px] font-semibold text-ink">AI 原生作品世界状态引擎（WorldState）</h2>
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 tabular-nums-strict">
              连续性 {world.continuityScore}分
            </span>
          </div>
          <p className="mt-0.5 text-[12px] text-ink-2">
            修改任一节点（剧本、镜头时长、声音或资产）都会沿紫色依赖弧线自动计算全局波及影响。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {[
            { label: "依赖曲线", checked: showEdges, toggle: () => setShowEdges((v) => !v) },
            { label: "叶子节点", checked: showLeaves, toggle: () => setShowLeaves((v) => !v) },
            { label: "参照网格", checked: showGrid, toggle: () => setShowGrid((v) => !v) },
          ].map((ctl) => (
            <label
              key={ctl.label}
              className="flex cursor-pointer items-center gap-1 rounded-full bg-paper-2 px-2.5 py-1 text-ink-2"
            >
              <input
                type="checkbox"
                checked={ctl.checked}
                onChange={ctl.toggle}
                className="accent-[#7959F5]"
              />
              <span>{ctl.label}</span>
            </label>
          ))}
          <div className="flex items-center gap-1 rounded-full bg-paper-2 px-2 py-1">
            <button type="button" onClick={() => setZoomPct((z) => Math.max(70, z - 10))} title="缩小">
              <ZoomOut className="h-3.5 w-3.5 text-ink-2" />
            </button>
            <span className="w-10 text-center font-semibold text-ink tabular-nums-strict">{zoomPct}%</span>
            <button type="button" onClick={() => setZoomPct((z) => Math.min(160, z + 10))} title="放大">
              <ZoomIn className="h-3.5 w-3.5 text-ink-2" />
            </button>
            <button
              type="button"
              onClick={() => {
                setZoomPct(100);
                setSelectedId("story");
              }}
              title="重置视图"
            >
              <RotateCcw className="h-3.5 w-3.5 text-ink-2" />
            </button>
          </div>
        </div>
      </section>

      {/* 主体：左 SVG 状态图 + 右节点检视器 */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <section className="tactile-card relative overflow-hidden rounded-[20px] bg-[#FBF9F5] p-3 lg:col-span-8">
          <div className="h-[510px] w-full overflow-auto rounded-2xl border border-black/6 bg-white/80">
            <svg
              viewBox="0 0 900 520"
              style={{ width: `${zoomPct}%`, height: `${zoomPct}%`, minWidth: "100%", minHeight: "100%" }}
              className="select-none"
            >
              <defs>
                <pattern id="worldGridPattern" width="32" height="32" patternUnits="userSpaceOnUse">
                  <path d="M 32 0 L 0 0 0 32" fill="none" stroke="rgba(23,25,29,0.045)" strokeWidth="1" />
                </pattern>
              </defs>
              {showGrid && <rect width="900" height="520" fill="url(#worldGridPattern)" />}

              {/* 核心中心连线与跨节点曲线 */}
              {showEdges && (
                <g>
                  {WORLD_NODES.map((n) => (
                    <path
                      key={`core-${n.id}`}
                      d={`M 450 278 Q ${(450 + n.x) / 2} ${(278 + n.y) / 2 - 14} ${n.x} ${n.y}`}
                      fill="none"
                      stroke={n.id === selectedId ? "#FF7545" : "rgba(121,89,245,0.28)"}
                      strokeWidth={n.id === selectedId ? 2.4 : 1.4}
                    />
                  ))}
                  {activeNode.deps.map((depId) => {
                    const target = WORLD_NODES.find((x) => x.id === depId);
                    if (!target) return null;
                    return (
                      <path
                        key={`dep-${activeNode.id}-${depId}`}
                        d={`M ${activeNode.x} ${activeNode.y} C ${activeNode.x} ${(activeNode.y + target.y) / 2}, ${target.x} ${(activeNode.y + target.y) / 2}, ${target.x} ${target.y}`}
                        fill="none"
                        stroke="#7959F5"
                        strokeWidth={2}
                        strokeDasharray="6 4"
                      />
                    );
                  })}
                </g>
              )}

              {/* 动态卫星叶子节点 */}
              {showLeaves &&
                leafNodes.map((leaf) => {
                  const p = WORLD_NODES.find((n) => n.id === leaf.parent);
                  if (!p) return null;
                  const lx = p.x + leaf.dx;
                  const ly = p.y + leaf.dy;
                  const leafActive = selectedLeaf?.id === leaf.id;
                  return (
                    <g
                      key={leaf.id}
                      onClick={() => {
                        setSelectedLeaf({ id: leaf.id, label: leaf.label });
                        setSelectedId(leaf.parent);
                      }}
                      className="cursor-pointer"
                    >
                      <line
                        x1={p.x}
                        y1={p.y}
                        x2={lx}
                        y2={ly}
                        stroke={leafActive ? p.accent : "rgba(23,25,29,0.16)"}
                        strokeWidth={leafActive ? 1.8 : 1}
                      />
                      <rect
                        x={lx - 42}
                        y={ly - 13}
                        width={84}
                        height={26}
                        rx={13}
                        fill={leafActive ? "#FFF7F3" : "#FFFFFF"}
                        stroke={leafActive ? p.accent : "rgba(23,25,29,0.12)"}
                        strokeWidth={leafActive ? 1.8 : 1}
                      />
                      <text
                        x={lx}
                        y={ly + 4}
                        textAnchor="middle"
                        fontSize="10"
                        fontWeight={leafActive ? "600" : "400"}
                        fill={leafActive ? "#17191D" : "#4B5563"}
                      >
                        {leaf.label}
                      </text>
                    </g>
                  );
                })}

              {/* 中心核心枢纽 */}
              <g>
                <circle cx={450} cy={278} r={42} fill="#17191D" />
                <circle cx={450} cy={278} r={49} fill="none" stroke="#FF7545" strokeOpacity={0.35} strokeWidth={2} />
                <text x={450} y={273} textAnchor="middle" fontSize="11" fontWeight="600" fill="#FFFFFF">
                  世界状态核
                </text>
                <text x={450} y={291} textAnchor="middle" fontSize="11" fill="#FF7545">
                  {formatNleTimecode(totalDur)}
                </text>
              </g>

              {/* 6 大主状态节点 */}
              {WORLD_NODES.map((n) => {
                const isSelected = n.id === selectedId;
                const sc = n.score(world);
                return (
                  <g
                    key={n.id}
                    onClick={() => setSelectedId(n.id)}
                    className="cursor-pointer"
                  >
                    <rect
                      x={n.x - 76}
                      y={n.y - 31}
                      width={152}
                      height={62}
                      rx={16}
                      fill="#FFFFFF"
                      stroke={isSelected ? n.accent : "rgba(23,25,29,0.12)"}
                      strokeWidth={isSelected ? 2.5 : 1.2}
                    />
                    <circle cx={n.x - 56} cy={n.y - 11} r={5} fill={n.accent} />
                    <text
                      x={n.x - 44}
                      y={n.y - 7}
                      fontSize="12"
                      fontWeight="600"
                      fill="#17191D"
                    >
                      {n.label}
                    </text>
                    <text
                      x={n.x + 62}
                      y={n.y - 7}
                      textAnchor="end"
                      fontSize="11"
                      fontWeight="700"
                      fill={n.accent}
                    >
                      {sc}%
                    </text>
                    <text
                      x={n.x}
                      y={n.y + 15}
                      textAnchor="middle"
                      fontSize="10.5"
                      fill="#5A606B"
                    >
                      {n.summary(world, state)}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>

          {/* 右下缩略小地图 */}
          <div className="pointer-events-none absolute bottom-5 right-5 hidden rounded-xl bg-white/95 p-2 shadow-sm ring-1 ring-black/8 sm:block">
            <div className="mb-1 text-[9px] font-semibold text-ink-3">MINIMAP · {zoomPct}%</div>
            <svg viewBox="0 0 900 520" className="h-14 w-24 rounded bg-paper-2">
              <circle cx={450} cy={278} r={22} fill="#17191D" />
              {WORLD_NODES.map((n) => (
                <circle
                  key={n.id}
                  cx={n.x}
                  cy={n.y}
                  r={n.id === selectedId ? 24 : 15}
                  fill={n.id === selectedId ? n.accent : "#7959F5"}
                />
              ))}
            </svg>
          </div>
        </section>

        {/* 右侧节点检视器（4 Tabs） */}
        <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-4">
          <div className="flex items-center justify-between">
            <div>
              <span
                className="inline-block rounded-full px-2.5 py-0.5 text-[10px] font-semibold text-white"
                style={{ backgroundColor: activeNode.accent }}
              >
                {activeNode.label}
              </span>
              <h3 className="mt-1 text-[14px] font-semibold text-ink">
                {activeNode.summary(world, state)}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => ctx.onNavigate(activeNode.route)}
              className="tactile-press flex items-center gap-1 rounded-xl bg-paper-2 px-2.5 py-1.5 text-[11px] font-medium text-ink"
            >
              进入模块
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-4 gap-1 rounded-xl bg-paper-2 p-1 text-[11px]">
            {[
              { id: "info" as const, label: "基本信息" },
              { id: "deps" as const, label: "依赖关系" },
              { id: "assets" as const, label: "关联资产" },
              { id: "health" as const, label: "质量检查" },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setInspectorTab(t.id)}
                className={`rounded-lg py-1 font-medium ${
                  inspectorTab === t.id ? "bg-white text-ink shadow-sm" : "text-ink-2"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto text-[12px]">
            {inspectorTab === "info" && (
              <div className="space-y-2.5">
                <div className="rounded-2xl bg-paper-2/75 p-3">
                  <div className="text-[11px] text-ink-3">节点健康度</div>
                  <div className="mt-0.5 text-[22px] font-semibold text-ink tabular-nums-strict">
                    {activeNode.score(world)}%
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${activeNode.score(world)}%`,
                        backgroundColor: activeNode.accent,
                      }}
                    />
                  </div>
                </div>
                <div className="rounded-2xl bg-paper-2/75 p-3 space-y-1">
                  <div className="font-semibold text-ink">当前世界快照</div>
                  <div className="text-[11px] text-ink-2">工程：{state.title}</div>
                  <div className="text-[11px] text-ink-2">画面比例：{state.ratio} · {state.fps} fps</div>
                  <div className="text-[11px] text-ink-2">
                    镜头 {state.videoTrack.length} 镜 · 口播 {state.voiceoverTrack.length} 段 · 字幕 {state.subtitleTrack.length} 条
                  </div>
                  {selectedLeaf && (
                    <div className="mt-1 rounded-lg bg-white px-2 py-1 text-[11px] text-[#FF7545]">
                      已锚定子节点：{selectedLeaf.label}
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-paper-2/75 p-2.5 text-center">
                  <div className="rounded-xl bg-white py-2">
                    <div className="text-[14px] font-semibold text-ink tabular-nums-strict">
                      {activeNode.deps.length}
                    </div>
                    <div className="text-[10px] text-ink-3">关联主域</div>
                  </div>
                  <div className="rounded-xl bg-white py-2">
                    <div className="text-[14px] font-semibold text-ink tabular-nums-strict">
                      {state.videoTrack.length + state.subtitleTrack.length}
                    </div>
                    <div className="text-[10px] text-ink-3">波及轨项</div>
                  </div>
                  <div className="rounded-xl bg-white py-2">
                    <div className="text-[14px] font-semibold text-[#FF7545] tabular-nums-strict">
                      {world.unresolvedFindings.length}
                    </div>
                    <div className="text-[10px] text-ink-3">待审告警</div>
                  </div>
                </div>
              </div>
            )}

            {inspectorTab === "deps" && (
              <div className="space-y-2">
                <div className="text-[11px] text-ink-2">修改当前节点将触发以下关联节点重算：</div>
                {activeNode.deps.map((depId) => {
                  const target = WORLD_NODES.find((x) => x.id === depId);
                  if (!target) return null;
                  return (
                    <button
                      key={depId}
                      type="button"
                      onClick={() => setSelectedId(depId)}
                      className="tactile-press flex w-full items-center justify-between rounded-xl bg-paper-2/75 p-2.5 text-left ring-1 ring-black/5"
                    >
                      <div>
                        <div className="font-semibold text-ink">{target.label}</div>
                        <div className="text-[11px] text-ink-3">{target.summary(world, state)}</div>
                      </div>
                      <span className="text-[11px] font-semibold text-[#7959F5] tabular-nums-strict">
                        {target.score(world)}%
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {inspectorTab === "assets" && (
              <div className="space-y-1.5">
                {state.assets.length === 0 ? (
                  <div className="rounded-xl bg-paper-2 p-4 text-[11px] text-ink-3">工程暂无关联资产</div>
                ) : (
                  state.assets.slice(0, 8).map((a) => (
                    <div
                      key={a.id}
                      className="flex items-center justify-between rounded-xl bg-paper-2/70 px-3 py-2 text-[11px]"
                    >
                      <span className="truncate font-medium text-ink">{a.name}</span>
                      <span className="shrink-0 text-ink-3 tabular-nums-strict">
                        {a.mediaType} · {a.durationSec.toFixed(1)}s
                      </span>
                    </div>
                  ))
                )}
              </div>
            )}

            {inspectorTab === "health" && (
              <div className="space-y-2">
                {world.allFindings.length === 0 ? (
                  <div className="flex items-center gap-2 rounded-2xl bg-emerald-50 p-3 text-emerald-700">
                    <ShieldCheck className="h-4 w-4" />
                    <span>当前工程无连续性或音画冲突问题</span>
                  </div>
                ) : (
                  world.allFindings.map((f) => {
                    const resolved = meta.resolvedFindingIds.includes(f.id);
                    return (
                      <div
                        key={f.id}
                        className={`rounded-2xl p-2.5 ring-1 ${
                          resolved
                            ? "bg-paper-2/50 ring-black/5 opacity-60"
                            : f.severity === "blocker"
                              ? "bg-rose-50 ring-rose-200"
                              : "bg-amber-50 ring-amber-200"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-1.5">
                            {resolved ? (
                              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                            ) : (
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                            )}
                            <div>
                              <div className="font-semibold text-ink">{f.title}</div>
                              <div className="text-[11px] text-ink-2">{f.detail}</div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleResolvedFinding(f.id)}
                            className="shrink-0 rounded-lg bg-white px-2 py-0.5 text-[10px] font-medium text-ink ring-1 ring-black/8"
                          >
                            {resolved ? "重开" : "标记已处理"}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
