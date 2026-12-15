/**
 * 视图二：拉片表（PRD FR-B1 ~ FR-B4）。
 *
 * - 场次下拉 + 字段模式（三档互斥，分析字段是独立列组，不在完整字段上叠加）+ 搜索框；
 * - 场分组头行（跨列单元格）：标题 / 起止 / 镜数 / 平均 / 地点 / 时间 / 人物 + 摘要 + 价值变化与转折点；
 * - 表头点击排序：同一列 升序 → 降序 → 取消（表格局部状态，不入项目文件），
 *   只在该场分组内对镜头排序，组结构不变；搜索/场次筛选/字段模式照旧叠加；
 * - 点镜行在行下方内联展开完整详情卡，再点收起；
 * - 搜索按子串匹配镜头描述、六项分析与人物，不搜场次摘要，也不高亮；
 * - 导出（CSV 精简/完整、Markdown）跟随场次筛选与字段模式，**不跟随搜索与表头排序**（原镜序）。
 */
import { useMemo, useState } from "react";

import { pickCsvPath, writeText } from "../../lib/api";
import { saveDialog } from "../../lib/api-base";
import { clock, lapianTableGroups, nextSort, timecode, type LapianSort } from "../../lib/lapian/derive";
import { lapianCsvFull, lapianCsvSimple, lapianFileName, lapianMarkdown } from "../../lib/lapian/export";
import type { LapianAnalysis, LapianData, LapianFieldMode, LapianShot, LapianTextField } from "../../lib/lapian/types";
import { FIELD_MODES } from "../../lib/lapian/types";
import { LapianShotCard } from "./lapian-shot-card.component";

const ANALYSIS_KEYS = ["镜头语言", "构图分析", "剪辑分析", "台词分析", "声画关系", "叙事分析"] as const;

/** 每档字段模式追加的列（PRD FR-B3）。 */
function columnsFor(mode: LapianFieldMode): string[] {
  if (mode === "精简字段") return ["景别", "运镜", "台词", "剪辑点", "叙事功能"];
  if (mode === "完整字段")
    return ["景别", "角度", "运镜", "构图", "焦段感", "调度", "光和色", "台词", "声音", "剪辑点", "叙事功能"];
  return ["景别", "剪辑点", ...ANALYSIS_KEYS];
}

function cellValue(shot: LapianShot, column: string, fps: number): string {
  switch (column) {
    case "景别":
      return shot.size;
    case "角度":
      return shot.angle;
    case "运镜":
      return shot.movement;
    case "台词":
      return shot.lines.length > 0 ? shot.lines.join(" / ") : "—";
    case "剪辑点":
      return shot.cut;
    case "叙事功能":
      return shot.narrative;
    case "时间码":
      return `${timecode(shot.in, fps)} – ${timecode(shot.out, fps)}`;
    case "时长":
      return `${(shot.out - shot.in).toFixed(2)}s`;
    default: {
      const extra = shot.extra[column];
      if (extra) return extra.v;
      const analysis = shot.analysis[column as keyof typeof shot.analysis];
      return analysis ?? "—";
    }
  }
}

export function LapianTableView({
  data,
  currentShotId,
  sceneFilter,
  onSceneFilter,
  fieldMode,
  onFieldMode,
  search,
  onSearch,
  onPickShot,
  onNotice,
  onUpdateField,
  onUpdateLines,
  onUpdateAnalysis,
  onUpdateExtra,
}: {
  data: LapianData;
  currentShotId: number;
  sceneFilter: number | "all";
  onSceneFilter: (value: number | "all") => void;
  fieldMode: LapianFieldMode;
  onFieldMode: (value: LapianFieldMode) => void;
  search: string;
  onSearch: (value: string) => void;
  onPickShot: (id: number) => void;
  onNotice: (message: string) => void;
  /** 展开行里的详情卡可编辑：编辑动作由 LapianPage 从 hook 透传下来。 */
  onUpdateField?: (id: number, field: LapianTextField, value: string) => void;
  onUpdateLines?: (id: number, lines: string[]) => void;
  onUpdateAnalysis?: (id: number, key: keyof LapianAnalysis, value: string) => void;
  onUpdateExtra?: (id: number, name: string, value: string) => void;
}) {
  const [expanded, setExpanded] = useState<number | null>(null);
  /** 表头排序（表格局部状态，不入项目文件）：null＝原镜序；点同一列 asc→desc→取消。 */
  const [sort, setSort] = useState<LapianSort | null>(null);
  const columns = columnsFor(fieldMode);

  /** 场分组 + 搜索 + 场内排序都走 derive.ts 的纯函数（node 侧回归直接断言同一套规则）。 */
  const groups = useMemo(
    () => lapianTableGroups(data, { sceneFilter, search, sort }),
    [data, sceneFilter, search, sort],
  );

  /** 导出跟随场次筛选、**不跟随搜索与表头排序**（CSV/Markdown 都是原镜序）。 */
  const exportRowCount = (sceneFilter === "all" ? data.shots : data.shots.filter((shot) => shot.sceneId === sceneFilter)).length;

  const toggleSort = (column: string) => setSort((prev) => nextSort(prev, column));

  const sortDirectionOf = (column: string) =>
    sort && sort.column === column ? sort.direction : "none";
  const sortIndicator = (column: string) => {
    const direction = sortDirectionOf(column);
    return direction === "asc" ? "↑" : direction === "desc" ? "↓" : "↕";
  };

  const exportCsv = async (mode: "精简" | "完整") => {
    const text =
      mode === "精简" ? lapianCsvSimple(data, sceneFilter) : lapianCsvFull(data, sceneFilter);
    const target = await pickCsvPath(lapianFileName(data, mode === "精简" ? "csv-精简" : "csv-完整"));
    if (!target) return;
    try {
      await writeText(target, text);
      onNotice(
        `已导出${mode} CSV：${exportRowCount} 行（跟随场次筛选；不受搜索与表头排序影响，按原镜序）`,
      );
    } catch (cause) {
      onNotice(String(cause));
    }
  };

  const exportMarkdown = async () => {
    const target = await saveDialog({
      defaultPath: lapianFileName(data, "md"),
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (!target) return;
    try {
      await writeText(target, lapianMarkdown(data, sceneFilter, fieldMode));
      onNotice("已导出 Markdown（跟随场次筛选与字段模式；不受表头排序影响，按原镜序）");
    } catch (cause) {
      onNotice(String(cause));
    }
  };

  return (
    <section className="flex min-h-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-hairline bg-surface px-3 py-2 text-[11px]">
        <select
          value={String(sceneFilter)}
          onChange={(event) =>
            onSceneFilter(event.target.value === "all" ? "all" : Number(event.target.value))
          }
          className="rounded-[6px] border border-hairline bg-canvas px-2 py-1 text-fg"
          aria-label="场次"
        >
          <option value="all">全部场次</option>
          {data.scenes.map((scene) => (
            <option key={scene.id} value={scene.id}>
              第 {scene.id} 场 {scene.title}（{data.shots.filter((shot) => shot.sceneId === scene.id).length} 镜）
            </option>
          ))}
        </select>

        <select
          value={fieldMode}
          onChange={(event) => onFieldMode(event.target.value as LapianFieldMode)}
          className="rounded-[6px] border border-hairline bg-canvas px-2 py-1 text-fg"
          aria-label="字段模式"
        >
          {FIELD_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {mode}
            </option>
          ))}
        </select>

        <input
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          placeholder="搜台词 / 字段"
          className="w-[180px] rounded-[6px] border border-hairline bg-canvas px-2 py-1 text-fg outline-none focus:border-brand"
        />

        <div className="ml-auto flex items-center gap-1.5">
          <button type="button" onClick={() => void exportCsv("精简")} className="rounded-[6px] border border-hairline px-2 py-1 hover:border-brand hover:text-brand">
            导出 CSV（精简）
          </button>
          <button type="button" onClick={() => void exportCsv("完整")} className="rounded-[6px] border border-hairline px-2 py-1 hover:border-brand hover:text-brand">
            导出 CSV（完整）
          </button>
          <button type="button" onClick={() => void exportMarkdown()} className="rounded-[6px] border border-hairline px-2 py-1 hover:border-brand hover:text-brand">
            导出 Markdown
          </button>
        </div>
      </div>

      <p className="text-[10px] leading-relaxed text-fg-muted">
        本片不是影视剧：视线匹配、正反打、越轴、J-cut / L-cut 本片不适用。
        <span className="text-fg-muted"> 灰字 = 自动测量（未复核）</span>，
        <span className="text-fg"> 黑字 = 看图复核</span>。点一行展开完整卡片，点时间码跳到时间轴。
        点表头在该场分组内排序：升序 → 降序 → 取消；导出仍按原镜序（只跟随场次筛选与字段模式）。
      </p>

      <div className="min-h-0 overflow-auto rounded-[10px] border border-hairline bg-surface">
        <table className="w-full border-collapse text-[11px]" data-lapian-table>
          <thead className="sticky top-0 z-10 bg-canvas text-[10px] text-fg-muted">
            <tr>
              {["镜号", "帧", "时间码", "时长", ...columns].map((column) => {
                const direction = sortDirectionOf(column);
                return (
                  <th
                    key={column}
                    aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none"}
                    className="whitespace-nowrap border-b border-hairline px-2 py-1.5 text-left font-normal"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(column)}
                      data-lapian-sort={column}
                      data-lapian-sort-direction={direction}
                      title={
                        direction === "none"
                          ? `按${column}升序排序`
                          : direction === "asc"
                            ? `按${column}降序排序`
                            : `取消${column}排序`
                      }
                      className={`flex items-center gap-1 ${
                        direction === "none" ? "text-fg-muted hover:text-fg" : "text-fg"
                      }`}
                    >
                      {column}
                      <span aria-hidden className={direction === "none" ? "opacity-40" : ""}>
                        {sortIndicator(column)}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {groups.map(({ scene, shots }) => (
              <Fragment key={scene.id}>
                <tr>
                  <td colSpan={4 + columns.length} className="border-b border-hairline bg-canvas/60 px-3 py-2">
                    <div className="text-[12px] font-medium text-fg">
                      第 {scene.id} 场：{scene.title}
                      {scene.notInFilm && <span className="ml-2 text-[10px] text-red-600 dark:text-red-400">不属于本片</span>}
                    </div>
                    <div className="text-[10px] text-fg-muted">
                      {clock(scene.start)}–{clock(scene.end)} · {shots.length} 镜 · 地点：{scene.tags}
                    </div>
                    <div className="mt-1 text-[11px] leading-relaxed text-fg">{scene.summary}</div>
                    {scene.turningPoint !== "—" && (
                      <div className="mt-1 text-[10px] text-fg-muted">
                        价值变化：{scene.valueChange} · 转折点：{scene.turningPoint}
                      </div>
                    )}
                  </td>
                </tr>
                {shots.map((shot) => (
                  <Fragment key={shot.id}>
                    <tr
                      onClick={() => setExpanded((value) => (value === shot.id ? null : shot.id))}
                      data-lapian-row-id={shot.id}
                      className={`cursor-pointer border-b border-hairline ${
                        shot.id === currentShotId ? "bg-brand-soft/40" : "hover:bg-canvas/50"
                      }`}
                    >
                      <td className="px-2 py-1 tabular-nums text-fg">{shot.id}</td>
                      <td className="px-2 py-1 text-fg-muted">{shot.thumbs.length > 0 ? "有" : "—"}</td>
                      <td className="px-2 py-1">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            onPickShot(shot.id);
                          }}
                          className="tabular-nums text-[#0a66c2] underline"
                        >
                          {timecode(shot.in, data.meta.fps)}
                        </button>
                      </td>
                      <td className="px-2 py-1 tabular-nums text-fg-muted">{(shot.out - shot.in).toFixed(2)}s</td>
                      {columns.map((column) => (
                        <td key={column} className="px-2 py-1 align-top text-fg">
                          <span className="line-clamp-2">{cellValue(shot, column, data.meta.fps)}</span>
                        </td>
                      ))}
                    </tr>
                    {expanded === shot.id && (
                      <tr>
                        <td colSpan={4 + columns.length} className="bg-canvas/30 p-2">
                          <LapianShotCard
                            data={data}
                            shot={shot}
                            onUpdateField={onUpdateField}
                            onUpdateLines={onUpdateLines}
                            onUpdateAnalysis={onUpdateAnalysis}
                            onUpdateExtra={onUpdateExtra}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
        {groups.length === 0 && (
          <p className="px-3 py-6 text-center text-[12px] text-fg-muted">没有匹配的镜头。</p>
        )}
      </div>
    </section>
  );
}

/** 行分组用的 Fragment（避免引入额外依赖）。 */
function Fragment({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
