/** 片头/片尾卡字段：开关 + 标题 + 副标题 + 版式 + 主色 + 时长。 */
import { TITLE_CARD_ACCENTS, TITLE_CARD_TEMPLATES, type TitleCardTemplate } from "./video-title-card";
import { CLIP_MAX_SECONDS, CLIP_MIN_SECONDS, clampClipSeconds, formatSeconds } from "./video-duration";

export function VideoCardFields({
  label,
  enabled,
  onEnabled,
  title,
  onTitle,
  subtitle,
  onSubtitle,
  duration,
  onDuration,
  template,
  onTemplate,
  accent,
  onAccent,
}: {
  label: string;
  enabled: boolean;
  onEnabled: (value: boolean) => void;
  title: string;
  onTitle: (value: string) => void;
  subtitle: string;
  onSubtitle: (value: string) => void;
  duration: number;
  onDuration: (value: number) => void;
  template: TitleCardTemplate;
  onTemplate: (value: TitleCardTemplate) => void;
  accent: string;
  onAccent: (value: string) => void;
}) {
  return (
    <div className="rounded-[6px] border border-hairline bg-surface p-2.5">
      <label className="flex items-center gap-2 text-[11px] text-fg">
        <input type="checkbox" checked={enabled} onChange={(event) => onEnabled(event.target.checked)} />
        {label}
        <span className="text-[10px] text-fg-muted">标题图 · {formatSeconds(duration)}s</span>
      </label>
      {enabled && (
        <div className="mt-2 flex flex-col gap-1.5">
          <input
            value={title}
            onChange={(event) => onTitle(event.target.value)}
            placeholder="片名 / 标题"
            maxLength={60}
            className="h-7 rounded-[6px] border border-hairline bg-canvas px-2 text-[11px] text-fg outline-none focus:border-brand"
          />
          <input
            value={subtitle}
            onChange={(event) => onSubtitle(event.target.value)}
            placeholder="副标题（可选）"
            maxLength={80}
            className="h-7 rounded-[6px] border border-hairline bg-canvas px-2 text-[10px] text-fg outline-none focus:border-brand"
          />

          <div className="flex flex-wrap items-center gap-1 text-[10px] text-fg-muted">
            <span>版式</span>
            {TITLE_CARD_TEMPLATES.map((item) => (
              <button
                key={item.value}
                type="button"
                title={item.hint}
                onClick={() => onTemplate(item.value)}
                className={`rounded-full px-2 py-0.5 ${
                  template === item.value
                    ? "bg-brand-soft text-brand"
                    : "border border-hairline hover:text-fg"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-fg-muted">
            <span>主色</span>
            {TITLE_CARD_ACCENTS.map((item) => (
              <button
                key={item.value}
                type="button"
                title={item.label}
                aria-label={`主色 ${item.label}`}
                aria-pressed={accent === item.value}
                onClick={() => onAccent(item.value)}
                style={{ backgroundColor: item.value }}
                className={`h-4 w-4 rounded-full border ${
                  accent === item.value ? "border-fg" : "border-hairline"
                }`}
              />
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1 text-[10px] text-fg-muted">
            <span>时长</span>
            {[2, 3, 4].map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => onDuration(value)}
                className={`rounded-full px-2 py-0.5 ${
                  duration === value
                    ? "bg-brand-soft text-brand"
                    : "border border-hairline hover:text-fg"
                }`}
              >
                {value}s
              </button>
            ))}
            <input
              type="text"
              inputMode="decimal"
              value={formatSeconds(duration)}
              aria-label={`${label}时长（秒）`}
              onChange={(event) => {
                const parsed = Number.parseFloat(event.target.value);
                if (Number.isFinite(parsed)) onDuration(clampClipSeconds(parsed));
              }}
              className="h-6 w-10 rounded-[4px] border border-hairline bg-canvas px-0.5 text-center text-[10px] tabular-nums text-fg outline-none focus:border-brand"
            />
            <span>s（{CLIP_MIN_SECONDS}–{CLIP_MAX_SECONDS}）</span>
          </div>
        </div>
      )}
    </div>
  );
}
