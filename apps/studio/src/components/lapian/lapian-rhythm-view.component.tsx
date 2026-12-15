/**
 * 视图四：节奏与角色（PRD FR-R1 ~ FR-R3）。
 *
 * 节奏曲线手绘 SVG（零依赖）：柱＝每镜时长，线＝30 秒滑窗的每分钟切镜数，
 * 底色＝场次；**不含「不属于本片」那场**（场次统计表与角色表另按各自口径）。
 */
import { characterStats, clock, rhythm as buildRhythm, sceneStats } from "../../lib/lapian/derive";
import type { LapianData } from "../../lib/lapian/types";

const W = 1000;
const PAD_L = 36;
const PAD_T = 18;
const PLOT_H = 150;

export function LapianRhythmView({
  data,
  onPickShot,
}: {
  data: LapianData;
  onPickShot: (id: number) => void;
}) {
  const rhythm = buildRhythm(data);
  const sceneRows = sceneStats(data);
  const characterRows = characterStats(data);
  const duration = rhythm.duration || 1;
  const plotW = W - PAD_L - 12;
  const x = (t: number) => PAD_L + (t / duration) * plotW;
  const baseline = PAD_T + PLOT_H;
  const barTop = (value: number) => baseline - (value / rhythm.maxShot) * PLOT_H;
  const lineY = (value: number) => baseline - (value / rhythm.maxCut) * PLOT_H;
  const featureScenes = data.scenes.filter((scene) => !scene.notInFilm);

  const ticks: number[] = [];
  for (let t = 0; t <= duration; t += 10) ticks.push(t);

  return (
    <div className="space-y-3">
      <section className="rounded-[10px] border border-hairline bg-surface">
        <header className="border-b border-hairline px-3 py-2">
          <div className="text-[13px] font-medium text-fg">节奏曲线</div>
          <div className="text-[10px] text-fg-muted">
            柱 = 每个镜头的时长，线 = 每分钟切镜数（30 秒滑窗，右上角是线的满格值），底色 = 场次。点柱子就跳到那个镜头。
          </div>
        </header>
        <div className="overflow-x-auto p-2">
          <svg viewBox={`0 0 ${W} 230`} className="h-[230px] w-full min-w-[720px]" role="img" aria-label="节奏曲线">
            {/* 场次底色（交替） */}
            {featureScenes.map((scene, index) => (
              <g key={scene.id}>
                <rect
                  x={x(scene.start)}
                  y={PAD_T}
                  width={Math.max(1, x(scene.end) - x(scene.start))}
                  height={PLOT_H}
                  fill={index % 2 === 0 ? "#e8eef8" : "#f5ece0"}
                />
                <text x={x(scene.start) + 4} y={PAD_T + 11} fontSize="9" fill="#6b6b70">
                  {scene.id} {scene.title}
                </text>
              </g>
            ))}

            {/* 柱：每镜时长 */}
            {rhythm.bars.map((bar) => {
              const top = barTop(bar.duration);
              return (
                <rect
                  key={bar.id}
                  x={x(bar.t) + 1}
                  y={top}
                  width={Math.max(2, (bar.duration / duration) * plotW - 2)}
                  height={baseline - top}
                  fill="#7aa7e0"
                  className="cursor-pointer"
                  onClick={() => onPickShot(bar.id)}
                >
                  <title>{`#${bar.id} ${bar.duration.toFixed(2)}s`}</title>
                </rect>
              );
            })}

            {/* 线：30 秒滑窗切镜频率 */}
            <polyline
              points={rhythm.line.map((point) => `${x(point.t)},${lineY(point.v)}`).join(" ")}
              fill="none"
              stroke="#a11c2f"
              strokeWidth="1.5"
            />

            {/* 轴与刻度 */}
            <line x1={PAD_L} y1={baseline} x2={W - 12} y2={baseline} stroke="#e3e1da" />
            {ticks.map((t) => (
              <g key={t}>
                <line x1={x(t)} y1={baseline} x2={x(t)} y2={baseline + 4} stroke="#e3e1da" />
                <text x={x(t)} y={baseline + 16} fontSize="9" fill="#6b6b70" textAnchor="middle">
                  {clock(t).replace(".0", "")}
                </text>
              </g>
            ))}

            {/* 满格值标注 */}
            <text x={PAD_L} y={PAD_T + PLOT_H - 4} fontSize="9" fill="#6b6b70">
              柱满格 {rhythm.maxShot}s
            </text>
            <text x={W - 14} y={PAD_T + 10} fontSize="9" fill="#a11c2f" textAnchor="end">
              线满格 {rhythm.maxCut} 刀/分
            </text>
            <text x={PAD_L} y={230 - 4} fontSize="9" fill="#6b6b70">
              正片时间（不含第 5 场）
            </text>
          </svg>
        </div>
      </section>

      <section className="rounded-[10px] border border-hairline bg-surface">
        <header className="border-b border-hairline px-3 py-2 text-[13px] font-medium text-fg">场次统计</header>
        <table className="w-full border-collapse text-[11px]">
          <thead className="bg-canvas text-[10px] text-fg-muted">
            <tr>
              {["场", "标题", "时间", "镜头数", "平均", "最短/最长"].map((column) => (
                <th key={column} className="border-b border-hairline px-3 py-1.5 text-left font-normal">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sceneRows.map((row) => (
              <tr key={row.scene.id} className="border-b border-hairline last:border-0">
                <td className="px-3 py-1.5 tabular-nums text-fg">{row.scene.id}</td>
                <td className="px-3 py-1.5 text-fg">{row.scene.title}</td>
                <td className="px-3 py-1.5 tabular-nums text-fg-muted">
                  {clock(row.scene.start)}–{clock(row.scene.end)}
                </td>
                <td className="px-3 py-1.5 tabular-nums text-fg">{row.shots}</td>
                <td className="px-3 py-1.5 tabular-nums text-fg">{row.avg.toFixed(2)}s</td>
                <td className="px-3 py-1.5 tabular-nums text-fg-muted">
                  {row.min.toFixed(2)}/{row.max.toFixed(2)}s
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="rounded-[10px] border border-hairline bg-surface">
        <header className="border-b border-hairline px-3 py-2">
          <div className="text-[13px] font-medium text-fg">角色出镜</div>
          <div className="text-[10px] text-fg-muted">
            来自看图复核里每个镜头的「人物」；不含「不属于本片」的镜头。
          </div>
        </header>
        <table className="w-full border-collapse text-[11px]">
          <thead className="bg-canvas text-[10px] text-fg-muted">
            <tr>
              {["角色", "镜头数", "出镜", "占比", "场次", "首次"].map((column) => (
                <th key={column} className="border-b border-hairline px-3 py-1.5 text-left font-normal">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {characterRows.map((row) => (
              <tr key={row.name} className="border-b border-hairline last:border-0">
                <td className="px-3 py-1.5 text-fg">{row.name}</td>
                <td className="px-3 py-1.5 tabular-nums text-fg">{row.shots}</td>
                <td className="px-3 py-1.5 tabular-nums text-fg">{row.screen.toFixed(1)}s</td>
                <td className="px-3 py-1.5 tabular-nums text-fg">{row.pct}%</td>
                <td className="px-3 py-1.5 tabular-nums text-fg">{row.scenes}</td>
                <td className="px-3 py-1.5 tabular-nums text-fg-muted">{clock(row.first)}</td>
              </tr>
            ))}
            {characterRows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-4 text-center text-fg-muted">
                  演示数据里还没有看图复核的人物字段。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}
