/**
 * 视图三：场次与全片分析（PRD FR-A1 ~ FR-A3）。
 *
 * 节拍里的镜号是**红色下划线链接**，点了跳时间轴对应镜；「不属于本片」那场也显示独立卡片，
 * 但它的镜头仍从正片分析口径里排除（口径由 derive 决定，这里只负责显示）。
 */
import { clock } from "../../lib/lapian/derive";
import type { LapianData } from "../../lib/lapian/types";

const FULL_KEYS = ["结构", "节奏", "视听风格", "母题", "叙述方式", "可借鉴", "可改进"] as const;

/** 节拍文本里的镜号范围 → 可点的镜号列表（`3–4`、`9–11` 都支持）。 */
function beatShots(shots: number[]): number[] {
  return shots;
}

export function LapianAnalysisView({
  data,
  onPickShot,
}: {
  data: LapianData;
  onPickShot: (id: number) => void;
}) {
  return (
    <div className="space-y-3">
      <p className="text-[10px] leading-relaxed text-fg-muted">
        依据：镜头语言、构图与光色、剪辑理论、声音与台词、叙事与场景（~施福曦/skill/references）。
        点节拍里的镜头号跳到时间轴。
      </p>

      <section className="rounded-[10px] border border-hairline bg-surface">
        <header className="border-b border-hairline px-3 py-2 text-[13px] font-medium text-fg">全片分析</header>
        <div className="divide-y divide-hairline">
          {FULL_KEYS.map((key) => (
            <div key={key} className="flex gap-3 px-3 py-2 text-[11px] leading-relaxed">
              <span className="w-[68px] shrink-0 text-fg-muted">{key}</span>
              <div className="min-w-0 flex-1 text-fg">{data.fullAnalysis[key] ?? "—"}</div>
            </div>
          ))}
        </div>
      </section>

      {data.scenes.map((scene) => {
        const shots = data.shots.filter((shot) => shot.sceneId === scene.id);
        const total = shots.reduce((sum, shot) => sum + (shot.out - shot.in), 0);
        const avg = shots.length > 0 ? total / shots.length : 0;
        return (
          <section key={scene.id} className="rounded-[10px] border border-hairline bg-surface">
            <header className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
              <h3 className="text-[13px] font-medium text-fg">
                第 {scene.id} 场：{scene.title}
              </h3>
              <span className="text-[10px] text-fg-muted">
                {clock(scene.start)}–{clock(scene.end)} · {shots.length} 镜 · 平均 {avg.toFixed(2)}s
              </span>
              {scene.notInFilm && (
                <span className="rounded-[3px] bg-[#f3d7d7] px-1.5 py-0.5 text-[10px] text-red-800">
                  不属于本片（不计入正片统计）
                </span>
              )}
            </header>

            <div className="px-3 py-2 text-[11px] leading-relaxed text-fg">{scene.summary}</div>

            <div className="divide-y divide-hairline border-t border-hairline">
              {[
                ["目标", scene.goal],
                ["阻力", scene.obstacle],
                ["转折点", scene.turningPoint],
                ["价值变化", scene.valueChange],
                ["视听策略", scene.strategy],
                ["作用", scene.role],
              ]
                .filter(([, value]) => value && value !== "—")
                .map(([label, value]) => (
                  <div key={label} className="flex gap-3 px-3 py-1.5 text-[11px] leading-relaxed">
                    <span className="w-[68px] shrink-0 text-fg-muted">{label}</span>
                    <div className="min-w-0 flex-1 text-fg">{value}</div>
                  </div>
                ))}

              {scene.beats.length > 0 && (
                <div className="flex gap-3 px-3 py-1.5 text-[11px] leading-relaxed">
                  <span className="w-[68px] shrink-0 text-fg-muted">节拍</span>
                  <ol className="min-w-0 flex-1 list-decimal space-y-1 pl-4 text-fg">
                    {scene.beats.map((beat, index) => (
                      <li key={index}>
                        <span className="mr-1 text-fg-muted">镜</span>
                        {beatShots(beat.shots).map((id, position) => (
                          <span key={id}>
                            {position > 0 && <span className="text-fg-muted">–</span>}
                            <button
                              type="button"
                              onClick={() => onPickShot(id)}
                              className="text-[#c2410c] underline"
                            >
                              {id}
                            </button>
                          </span>
                        ))}
                        <span className="text-fg-muted">：</span>
                        {beat.text}
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
