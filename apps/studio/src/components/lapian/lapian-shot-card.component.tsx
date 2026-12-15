/**
 * 镜头详情卡（PRD FR-T2）。
 *
 * 徽标语义：灰「自动」＝自动测量 / 自动语义分析，未复核（灰字）；
 * 绿「看图」＝人工复核过（黑字）。源码里徽标只是状态显示，这里保持一致。
 *
 * 字段来源：`shot.sources[字段]` 显式记录优先（浏览器编辑过的记 reviewed）；
 * 旧项目文件 / 演示数据没有这张 map 时沿用原口径 —— 景别/角度/运镜/叙事功能这些
 * 看图复核字段记「看图」，其余（台词/剪辑点/分析六维）记「自动」＝待复核，
 * 不把自动分析当成实测。
 *
 * 编辑（P3）：点字段值就地改 —— 景别 / 角度 / 运镜 / 台词 / 剪辑点 / 叙事功能 +
 * 分析六维 + 「更多字段」里的 extra。提交走 LapianPage / 拉片表透传的 hook action
 * （改值 + 来源标 reviewed + 防抖自动保存）。没有回调时保持只读，旧调用点不受影响。
 */
import { ChevronDown, ChevronRight } from "lucide-react";
import { useRef, useState } from "react";

import { assetUrl } from "../../lib/api";
import type {
  FieldSource,
  LapianAnalysis,
  LapianData,
  LapianShot,
  LapianTextField,
} from "../../lib/lapian/types";
import { fieldSourceOf } from "../../lib/lapian/types";
import { clock, sceneOf, timecode } from "../../lib/lapian/derive";

function Badge({ source }: { source: FieldSource }) {
  return source === "reviewed" ? (
    <span className="shrink-0 rounded-[3px] bg-emerald-50 px-1 text-[9px] text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
      看图
    </span>
  ) : (
    <span className="shrink-0 rounded-[3px] bg-canvas px-1 text-[9px] text-fg-muted">自动</span>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 border-t border-hairline px-3 py-1.5 text-[11px] leading-relaxed">
      <span className="w-[68px] shrink-0 text-fg-muted">{label}</span>
      <div className="min-w-0 flex-1 text-fg">{children}</div>
    </div>
  );
}

/**
 * 就地编辑器：Enter 提交（多行按 Ctrl/⌘+Enter）、Esc 取消、失焦提交。
 * 提交/取消只生效一次（失焦紧跟 Esc 时不会连提交两次）。
 */
function FieldEditor({
  ariaLabel,
  initial,
  multiline,
  onCommit,
  onCancel,
}: {
  ariaLabel: string;
  initial: string;
  multiline?: boolean;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const settled = useRef(false);
  const finish = (commit: boolean) => {
    if (settled.current) return;
    settled.current = true;
    if (commit) onCommit(value);
    else onCancel();
  };
  const className =
    "w-full rounded-[4px] border border-brand bg-canvas px-1 py-0.5 text-[11px] leading-relaxed text-fg outline-none";
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
      return;
    }
    if (event.key === "Enter" && (!multiline || event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      finish(true);
    }
  };
  return multiline ? (
    <textarea
      aria-label={ariaLabel}
      data-lapian-field-editor
      rows={3}
      value={value}
      autoFocus
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={onKeyDown}
      className={className}
    />
  ) : (
    <input
      aria-label={ariaLabel}
      data-lapian-field-editor
      value={value}
      autoFocus
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={onKeyDown}
      className={className}
    />
  );
}

/**
 * 一个可编辑字段：未编辑时是按钮（黑字=复核，灰字=自动），点一下换成输入框。
 * 编辑中的那一项由 `editingKey === dataKey` 决定（键里带镜号，换镜自动收起）。
 */
function FieldCell({
  dataKey,
  label,
  value,
  displayValue,
  source,
  editingKey,
  editable,
  multiline,
  onEdit,
  onCommit,
  onCancel,
}: {
  dataKey: string;
  label: string;
  value: string;
  /** 未编辑时的显示文本（台词用「 / 」拼，编辑时仍是一行一句）。 */
  displayValue?: string;
  source: FieldSource;
  editingKey: string | null;
  editable: boolean;
  multiline?: boolean;
  onEdit: (key: string) => void;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  if (editingKey === dataKey) {
    return (
      <FieldEditor
        ariaLabel={`编辑${label}`}
        initial={value}
        multiline={multiline}
        onCommit={onCommit}
        onCancel={onCancel}
      />
    );
  }
  const shown = displayValue ?? value;
  return (
    <button
      type="button"
      data-lapian-field={dataKey}
      data-lapian-source={source}
      onClick={(event) => {
        event.stopPropagation();
        if (editable) onEdit(dataKey);
      }}
      disabled={!editable}
      title={editable ? `点击编辑${label}` : undefined}
      className={`min-w-0 text-left ${
        source === "reviewed" ? "text-fg" : "text-fg-muted"
      } ${editable ? "cursor-text rounded-[3px] hover:bg-canvas" : "cursor-default"}`}
    >
      {shown.length > 0 ? shown : "—"}
    </button>
  );
}

const ANALYSIS_KEYS = ["镜头语言", "构图分析", "剪辑分析", "台词分析", "声画关系", "叙事分析"] as const;

export function LapianShotCard({
  data,
  shot,
  onUpdateField,
  onUpdateLines,
  onUpdateAnalysis,
  onUpdateExtra,
}: {
  data: LapianData;
  shot: LapianShot;
  onUpdateField?: (id: number, field: LapianTextField, value: string) => void;
  onUpdateLines?: (id: number, lines: string[]) => void;
  onUpdateAnalysis?: (id: number, key: keyof LapianAnalysis, value: string) => void;
  onUpdateExtra?: (id: number, name: string, value: string) => void;
}) {
  const [extraOpen, setExtraOpen] = useState(false);
  /** 正在编辑哪一项：「<镜号>|<字段键>」。带镜号 → 换镜后旧编辑态自然失效，不用 effect 清理。 */
  const [editing, setEditing] = useState<string | null>(null);
  const scene = sceneOf(data, shot);
  const fps = data.meta.fps;
  const duration = shot.out - shot.in;
  const extraNames = Object.keys(shot.extra);
  const canEditText = Boolean(onUpdateField);
  const canEditAnything =
    canEditText || Boolean(onUpdateLines) || Boolean(onUpdateAnalysis) || Boolean(onUpdateExtra);

  const prefix = `${shot.id}|`;
  const editingKey = editing !== null && editing.startsWith(prefix) ? editing.slice(prefix.length) : null;
  const beginEdit = (key: string) => setEditing(`${prefix}${key}`);
  const cancelEdit = () => setEditing(null);

  /** 提交基础文本字段；值没变就不写、不标复核。 */
  const commitText = (field: LapianTextField) => (raw: string) => {
    cancelEdit();
    const next = raw.trim();
    if (next === shot[field] || !onUpdateField) return;
    onUpdateField(shot.id, field, next);
  };

  const commitLines = (raw: string) => {
    cancelEdit();
    const next = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (next.join("\n") === shot.lines.join("\n") || !onUpdateLines) return;
    onUpdateLines(shot.id, next);
  };

  const commitAnalysis = (key: keyof LapianAnalysis) => (raw: string) => {
    cancelEdit();
    const next = raw.trim();
    if (next === shot.analysis[key] || !onUpdateAnalysis) return;
    onUpdateAnalysis(shot.id, key, next);
  };

  const commitExtra = (name: string) => (raw: string) => {
    cancelEdit();
    const next = raw.trim();
    if (next === (shot.extra[name]?.v ?? "") || !onUpdateExtra) return;
    onUpdateExtra(shot.id, name, next);
  };

  return (
    <section className="flex min-h-0 flex-col rounded-[10px] border border-hairline bg-surface">
      <header className="flex items-center gap-2 border-b border-hairline px-3 py-2">
        <h2 className="text-[13px] font-medium text-fg">
          #{shot.id} · 第{shot.sceneId}场：{scene?.title ?? "—"}
        </h2>
        {canEditAnything && (
          <span className="text-[9px] text-fg-muted" data-lapian-edit-hint>
            点字段可编辑（Enter 保存 / Esc 取消）
          </span>
        )}
        <span className="ml-auto text-[10px] text-fg-muted">
          {shot.characters.length > 0 ? `人物：${shot.characters.join(" / ")}` : "人物：—"}
        </span>
      </header>

      {/* 缩略图行：演示数据没有关键帧，如实说明而不是画三张假图 */}
      <div className="flex gap-2 border-b border-hairline px-3 py-2">
        {[0, 1, 2].map((index) => {
          const thumb = shot.thumbs[index];
          return (
            <div
              key={index}
              className="flex h-[54px] flex-1 items-center justify-center overflow-hidden rounded-[6px] border border-dashed border-hairline bg-canvas text-[9px] text-fg-muted"
            >
              {thumb ? (
                <img
                  src={assetUrl(thumb)}
                  alt={`镜 ${shot.id} 关键帧 ${index + 1}`}
                  className="h-full w-full object-cover"
                />
              ) : (
                <span>{clock(shot.in + (duration * index) / 3)}</span>
              )}
            </div>
          );
        })}
      </div>

      {/* 基础字段表：时间码 / 时长 / 景别 / 角度 / 运镜（后三个可编辑） */}
      <div className="grid grid-cols-5 gap-px border-b border-hairline bg-hairline text-[11px]">
        <div className="bg-surface px-2 py-1.5">
          <div className="text-[9px] text-fg-muted">时间码</div>
          <div className="tabular-nums text-fg">
            {timecode(shot.in, fps)} – {timecode(shot.out, fps)}
          </div>
        </div>
        <div className="bg-surface px-2 py-1.5">
          <div className="text-[9px] text-fg-muted">时长</div>
          <div className="flex items-center gap-1 text-fg">
            {duration.toFixed(2)}s
            {shot.durationAuto && <Badge source="auto" />}
          </div>
        </div>
        <div className="bg-surface px-2 py-1.5">
          <div className="text-[9px] text-fg-muted">景别</div>
          <div className="flex items-center gap-1">
            <FieldCell
              dataKey="size"
              label="景别"
              value={shot.size}
              source={fieldSourceOf(shot, "size")}
              editingKey={editingKey}
              editable={canEditText}
              onEdit={beginEdit}
              onCommit={commitText("size")}
              onCancel={cancelEdit}
            />
            <Badge source={fieldSourceOf(shot, "size")} />
          </div>
        </div>
        <div className="bg-surface px-2 py-1.5">
          <div className="text-[9px] text-fg-muted">角度</div>
          <div className="flex items-center gap-1">
            <FieldCell
              dataKey="angle"
              label="角度"
              value={shot.angle}
              source={fieldSourceOf(shot, "angle")}
              editingKey={editingKey}
              editable={canEditText}
              onEdit={beginEdit}
              onCommit={commitText("angle")}
              onCancel={cancelEdit}
            />
            <Badge source={fieldSourceOf(shot, "angle")} />
          </div>
        </div>
        <div className="bg-surface px-2 py-1.5">
          <div className="text-[9px] text-fg-muted">运镜</div>
          <div className="flex items-center gap-1">
            <FieldCell
              dataKey="movement"
              label="运镜"
              value={shot.movement}
              source={fieldSourceOf(shot, "movement")}
              editingKey={editingKey}
              editable={canEditText}
              onEdit={beginEdit}
              onCommit={commitText("movement")}
              onCancel={cancelEdit}
            />
            <Badge source={fieldSourceOf(shot, "movement")} />
          </div>
          <div className="text-[9px] text-fg-muted">自动：{shot.movementAuto}</div>
        </div>
      </div>

      <Row label="台词">
        <div className="flex items-start gap-1">
          <FieldCell
            dataKey="lines"
            label="台词（一行一句）"
            value={shot.lines.join("\n")}
            displayValue={shot.lines.join(" / ")}
            source={fieldSourceOf(shot, "lines")}
            editingKey={editingKey}
            editable={Boolean(onUpdateLines)}
            multiline
            onEdit={beginEdit}
            onCommit={commitLines}
            onCancel={cancelEdit}
          />
          <Badge source={fieldSourceOf(shot, "lines")} />
        </div>
      </Row>
      <Row label="剪辑点">
        <div className="flex items-center gap-1">
          <FieldCell
            dataKey="cut"
            label="剪辑点"
            value={shot.cut}
            source={fieldSourceOf(shot, "cut")}
            editingKey={editingKey}
            editable={canEditText}
            onEdit={beginEdit}
            onCommit={commitText("cut")}
            onCancel={cancelEdit}
          />
          <Badge source={fieldSourceOf(shot, "cut")} />
        </div>
      </Row>
      <Row label="叙事功能">
        <div className="flex items-start gap-1">
          <FieldCell
            dataKey="narrative"
            label="叙事功能"
            value={shot.narrative}
            source={fieldSourceOf(shot, "narrative")}
            editingKey={editingKey}
            editable={canEditText}
            onEdit={beginEdit}
            onCommit={commitText("narrative")}
            onCancel={cancelEdit}
          />
          <Badge source={fieldSourceOf(shot, "narrative")} />
        </div>
      </Row>

      <div className="border-t border-hairline bg-canvas/40 px-3 py-1 text-[10px] text-fg-muted">
        分析（自动语义分析未复核 = 灰字，编辑后转为复核 = 黑字）
      </div>
      {ANALYSIS_KEYS.map((key) => (
        <Row key={key} label={key}>
          <div className="flex items-start gap-1">
            <FieldCell
              dataKey={key}
              label={key}
              value={shot.analysis[key]}
              source={fieldSourceOf(shot, key)}
              editingKey={editingKey}
              editable={Boolean(onUpdateAnalysis)}
              multiline
              onEdit={beginEdit}
              onCommit={commitAnalysis(key)}
              onCancel={cancelEdit}
            />
            <Badge source={fieldSourceOf(shot, key)} />
          </div>
        </Row>
      ))}

      <button
        type="button"
        onClick={() => setExtraOpen((value) => !value)}
        className="flex items-center gap-1 border-t border-hairline px-3 py-2 text-left text-[10px] text-fg-muted hover:text-fg"
      >
        {extraOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        更多字段：{extraNames.join("、")}、测量依据
      </button>
      {extraOpen && (
        <div className="border-t border-hairline">
          {extraNames.map((name) => {
            const field = shot.extra[name];
            const source: FieldSource = field.reviewed ? "reviewed" : "auto";
            return (
              <Row key={name} label={name}>
                <div className="flex items-start gap-1">
                  <FieldCell
                    dataKey={`extra:${name}`}
                    label={name}
                    value={field.v}
                    source={source}
                    editingKey={editingKey}
                    editable={Boolean(onUpdateExtra)}
                    onEdit={beginEdit}
                    onCommit={commitExtra(name)}
                    onCancel={cancelEdit}
                  />
                  <Badge source={source} />
                </div>
                {field.auto && <div className="text-[9px] text-fg-muted">自动：{field.auto}</div>}
              </Row>
            );
          })}
          <Row label="测量依据">
            <span className="text-fg-muted">{shot.measure}</span>
          </Row>
        </div>
      )}
    </section>
  );
}
