import { ImagePlus } from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  getEditorialTheme,
  type EditorialCardPage,
  type EditorialThemeId,
} from "./editorial-types";

interface EditorialCardPosterProps {
  page: EditorialCardPage;
  themeId: EditorialThemeId;
  pageIndex: number;
  totalPages: number;
  authorMark: string;
  /** 目标显示宽度（默认 420px；左侧缩略图轨可传 116px），按 540×720 等比无损缩放 */
  width?: number;
  onClickImageSlot?: () => void;
}

const LOGICAL_W = 540;
const LOGICAL_H = 720;

/**
 * 3:4 杂志 / 瑞士国际主义实时海报渲染器（固定 540×720 逻辑画板，等比缩放）。
 * 无论缩略图还是中央大画布，版式比例、字体层级、留白与最终导出的 1080×1440 PNG 完全一致。
 */
export function EditorialCardPoster({
  page,
  themeId,
  pageIndex,
  totalPages,
  authorMark,
  width = 420,
  onClickImageSlot,
}: EditorialCardPosterProps) {
  const theme = getEditorialTheme(themeId);
  const scale = width / LOGICAL_W;
  const height = Math.round(LOGICAL_H * scale);
  const isSwiss = theme.mode === "swiss";

  const displayFont = isSwiss
    ? '"PingFang SC", "Microsoft YaHei", "Helvetica Neue", sans-serif'
    : '"Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", Georgia, serif';
  const bodyFont = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';
  const monoFont = '"SF Mono", "Cascadia Mono", Consolas, monospace';

  const pageNum = `${String(pageIndex + 1).padStart(2, "0")} / ${String(totalPages).padStart(2, "0")}`;
  const imgUrl = page.imagePath ? saiosAssetUrl(page.imagePath) : null;

  // Handraw 手绘整图直出模式：有图时 3:4 无遮挡铺满整张画布
  if (page.layout === "handraw-full" && imgUrl) {
    return (
      <div
        style={{ width, height, backgroundColor: theme.paper }}
        onClick={onClickImageSlot}
        className={`relative shrink-0 overflow-hidden select-none shadow-[0_14px_40px_rgba(15,15,15,0.14)] ${
          onClickImageSlot ? "cursor-pointer" : ""
        }`}
      >
        <img src={imgUrl} alt={page.title} className="h-full w-full object-cover" />
      </div>
    );
  }

  return (
    <div
      style={{ width, height }}
      className="relative shrink-0 overflow-hidden select-none shadow-[0_14px_40px_rgba(15,15,15,0.14)]"
    >
      <div
        style={{
          width: LOGICAL_W,
          height: LOGICAL_H,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          backgroundColor: theme.paper,
          color: theme.ink,
          fontFamily: bodyFont,
        }}
        className="relative flex flex-col justify-between px-9 py-8"
      >
        {/* 纸墨氛围层与细颗粒（暗夜鎏金使用星光提亮，纸墨使用淡纸纹） */}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background: theme.dark
              ? "radial-gradient(80% 50% at 24% 14%, rgba(212,160,74,0.13), transparent 65%), linear-gradient(180deg, rgba(236,226,207,0.02), rgba(0,0,0,0.34))"
              : isSwiss
                ? "none"
                : "radial-gradient(75% 45% at 85% 12%, rgba(0,0,0,0.03), transparent 70%), linear-gradient(180deg, rgba(255,255,255,0.22), rgba(0,0,0,0.03))",
          }}
        />
        {theme.id === "tech-grid" ? (
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              opacity: 0.65,
              backgroundImage:
                "linear-gradient(to right, rgba(22,23,26,0.035) 1px, transparent 1px), linear-gradient(to bottom, rgba(22,23,26,0.035) 1px, transparent 1px)",
              backgroundSize: "16px 16px",
            }}
          />
        ) : (
          !isSwiss && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                opacity: theme.dark ? 0.22 : 0.14,
                backgroundImage: theme.dark
                  ? "radial-gradient(rgba(255,244,214,0.18) 1px, transparent 1px)"
                  : "radial-gradient(rgba(10,10,11,0.14) 1px, transparent 1px)",
                backgroundSize: "12px 12px",
              }}
            />
          )
        )}

        {/* 顶部刊头线 */}
        <header
          className="relative z-10 flex items-center justify-between pb-3"
          style={{ borderBottom: `1px solid ${theme.line}` }}
        >
          <div className="flex items-center gap-2">
            <span
              className="inline-block h-2 w-2"
              style={{ backgroundColor: theme.accent }}
            />
            <span
              className="text-[11px] font-semibold tracking-[0.14em] uppercase"
              style={{ fontFamily: monoFont, color: theme.muted }}
            >
              {page.kicker || `ISSUE ${pageNum}`}
            </span>
          </div>
          <span
            className="text-[11px] font-medium tracking-[0.12em]"
            style={{ fontFamily: monoFont, color: theme.muted }}
          >
            {pageNum}
          </span>
        </header>

        {/* 中央主体（6 种专业版式） */}
        <main className="relative z-10 flex flex-1 flex-col justify-between py-6">
          {page.layout === "cover" && (
            <>
              <div>
                <h1
                  className="whitespace-pre-line text-[42px] leading-[1.18] font-bold tracking-[-0.02em]"
                  style={{ fontFamily: displayFont }}
                >
                  {page.title}
                </h1>
                <div
                  className="mt-4 h-[3px] w-14"
                  style={{ backgroundColor: theme.accent }}
                />
                {page.subtitle && (
                  <p
                    className="mt-3.5 text-[16px] leading-[1.6]"
                    style={{ color: theme.muted }}
                  >
                    {page.subtitle}
                  </p>
                )}
              </div>

              {/* 封面配图井（有实拍/AI图则铺满展示，无图则用杂志专题提要框保持高密度不显空） */}
              {imgUrl ? (
                <div
                  onClick={onClickImageSlot}
                  className={`relative my-4 h-[230px] w-full overflow-hidden ${onClickImageSlot ? "cursor-pointer" : ""}`}
                  style={{
                    border: `1px solid ${theme.line}`,
                    backgroundColor: theme.paperAlt,
                  }}
                >
                  <img
                    src={imgUrl}
                    alt=""
                    className="h-full w-full object-cover"
                  />
                </div>
              ) : (page.items ?? []).length > 0 ? (
                <div
                  onClick={onClickImageSlot}
                  className={`my-4 flex flex-col justify-center gap-3 p-5 ${onClickImageSlot ? "cursor-pointer hover:opacity-90" : ""}`}
                  style={{
                    backgroundColor: theme.dark ? "rgba(255,255,255,0.03)" : theme.paperAlt,
                    borderLeft: `4px solid ${theme.accent}`,
                  }}
                >
                  {(page.items ?? []).slice(0, 3).map((it, i) => (
                    <div key={i} className="flex items-baseline gap-3">
                      <span
                        className="shrink-0 text-[12px] font-bold"
                        style={{ fontFamily: monoFont, color: theme.accent }}
                      >
                        0{i + 1}
                      </span>
                      <div className="min-w-0">
                        <span className="text-[15px] font-bold">{it.title}</span>
                        {it.detail && (
                          <span className="ml-2 text-[13.5px]" style={{ color: theme.muted }}>
                            — {it.detail}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div
                  onClick={onClickImageSlot}
                  className={`my-4 flex flex-col justify-center gap-2 p-5 ${onClickImageSlot ? "cursor-pointer hover:opacity-90" : ""}`}
                  style={{
                    backgroundColor: theme.dark ? "rgba(255,255,255,0.03)" : theme.paperAlt,
                    borderLeft: `4px solid ${theme.accent}`,
                  }}
                >
                  <span
                    className="text-[11px] font-semibold tracking-[0.12em] uppercase"
                    style={{ fontFamily: monoFont, color: theme.accent }}
                  >
                    FEATURE COVER · 封面主视觉位
                  </span>
                  <p className="text-[14px] leading-[1.65]" style={{ color: theme.muted }}>
                    {page.body?.trim() ||
                      page.imagePrompt?.trim() ||
                      "点击此处上传实拍图，或在右侧选择 Handraw 画风一键生成杂志插画。"}
                  </p>
                </div>
              )}

              {/* 底部封面要点栏（当有图时显示 3 列要点条；无图时显示引导阅读提示） */}
              {imgUrl && (page.items ?? []).length > 0 && (
                <div
                  className="grid grid-cols-3 gap-3 pt-3"
                  style={{ borderTop: `1px solid ${theme.line}` }}
                >
                  {(page.items ?? []).slice(0, 3).map((it, i) => (
                    <div key={i}>
                      <div
                        className="text-[11px] font-bold"
                        style={{ fontFamily: monoFont, color: theme.accent }}
                      >
                        0{i + 1} · {it.title}
                      </div>
                      <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug" style={{ color: theme.muted }}>
                        {it.detail}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {page.layout === "checklist" && (
            <>
              <div>
                <h2
                  className="text-[30px] leading-[1.24] font-bold tracking-[-0.015em]"
                  style={{ fontFamily: displayFont }}
                >
                  {page.title}
                </h2>
                {page.subtitle && (
                  <p className="mt-1.5 text-[14px] leading-relaxed" style={{ color: theme.muted }}>
                    {page.subtitle}
                  </p>
                )}
              </div>

              {imgUrl && (
                <div
                  onClick={onClickImageSlot}
                  className={`mt-3 h-[146px] w-full shrink-0 overflow-hidden ${onClickImageSlot ? "cursor-pointer" : ""}`}
                  style={{ border: `1px solid ${theme.line}`, backgroundColor: theme.paperAlt }}
                >
                  <img src={imgUrl} alt="" className="h-full w-full object-cover" />
                </div>
              )}

              <div className="my-3 flex flex-1 flex-col justify-center">
                {(page.items ?? []).slice(0, imgUrl ? 4 : 5).map((it, idx) => (
                  <div
                    key={idx}
                    className={`flex items-start gap-4 ${imgUrl ? "py-2.5" : "py-3.5"}`}
                    style={{
                      borderTop: `1px solid ${theme.line}`,
                      borderBottom:
                        idx === Math.min(page.items?.length ?? 1, imgUrl ? 4 : 5) - 1
                          ? `1px solid ${theme.line}`
                          : "none",
                    }}
                  >
                    <span
                      className="mt-0.5 shrink-0 text-[17px] font-bold leading-none"
                      style={{ fontFamily: monoFont, color: theme.accent }}
                    >
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[16px] font-bold leading-snug">{it.title}</div>
                      {it.detail && (
                        <p className="mt-0.5 text-[13px] leading-[1.45]" style={{ color: theme.muted }}>
                          {it.detail}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {page.layout === "comparison" && (
            <>
              <div>
                <h2
                  className="text-[29px] leading-[1.24] font-bold tracking-[-0.015em]"
                  style={{ fontFamily: displayFont }}
                >
                  {page.title}
                </h2>
                {page.subtitle && (
                  <p className="mt-1.5 text-[14px]" style={{ color: theme.muted }}>
                    {page.subtitle}
                  </p>
                )}
              </div>

              {imgUrl && (
                <div
                  onClick={onClickImageSlot}
                  className={`mt-3 h-[142px] w-full shrink-0 overflow-hidden ${onClickImageSlot ? "cursor-pointer" : ""}`}
                  style={{ border: `1px solid ${theme.line}`, backgroundColor: theme.paperAlt }}
                >
                  <img src={imgUrl} alt="" className="h-full w-full object-cover" />
                </div>
              )}

              <div className="my-3 flex flex-1 flex-col justify-center">
                {/* 列头 */}
                <div
                  className="grid grid-cols-2 gap-4 pb-2.5 text-[12.5px] font-bold tracking-wide"
                  style={{ borderBottom: `2px solid ${theme.ink}` }}
                >
                  <div style={{ color: theme.muted }}>✕ {page.leftHeading || "常见误区"}</div>
                  <div style={{ color: theme.accent }}>✓ {page.rightHeading || "高阶做法"}</div>
                </div>

                {(page.comparisons ?? []).slice(0, 4).map((row, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-2 gap-4 py-4"
                    style={{ borderBottom: `1px solid ${theme.line}` }}
                  >
                    <div className="text-[14px] leading-[1.55]" style={{ color: theme.muted }}>
                      {row.left}
                    </div>
                    <div
                      className="pl-3 text-[14.5px] font-semibold leading-[1.55]"
                      style={{ borderLeft: `2px solid ${theme.accent}` }}
                    >
                      {row.right}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {page.layout === "data" && (
            <>
              <div>
                <h2
                  className="text-[29px] leading-[1.24] font-bold tracking-[-0.015em]"
                  style={{ fontFamily: displayFont }}
                >
                  {page.title}
                </h2>
                {page.subtitle && (
                  <p className="mt-2 text-[14px]" style={{ color: theme.muted }}>
                    {page.subtitle}
                  </p>
                )}
              </div>

              {/* 大字核心指标 */}
              <div
                className="my-4 flex items-baseline gap-4 px-5 py-4"
                style={{
                  backgroundColor: theme.dark ? "rgba(255,255,255,0.04)" : theme.paperAlt,
                  borderLeft: `4px solid ${theme.accent}`,
                }}
              >
                <span
                  className="shrink-0 text-[52px] font-bold leading-none tracking-[-0.03em]"
                  style={{ fontFamily: monoFont, color: theme.accent }}
                >
                  {page.bigStat || "73%"}
                </span>
                <span className="text-[14px] font-medium leading-snug">
                  {page.bigStatLabel || "关键结构占比实测观察"}
                </span>
              </div>

              {/* 瑞士水平比例条 */}
              <div className="flex flex-1 flex-col justify-center gap-4">
                {(page.metrics ?? []).slice(0, 4).map((m, idx) => (
                  <div key={idx}>
                    <div className="mb-1.5 flex items-baseline justify-between gap-2 text-[13.5px]">
                      <span className="font-semibold">{m.label}</span>
                      <span
                        className="shrink-0 font-bold"
                        style={{ fontFamily: monoFont, color: idx === 0 ? theme.accent : theme.ink }}
                      >
                        {m.valueText}
                      </span>
                    </div>
                    <div
                      className="h-2.5 w-full overflow-hidden"
                      style={{ backgroundColor: theme.dark ? "rgba(255,255,255,0.08)" : theme.paperAlt }}
                    >
                      <div
                        className="h-full"
                        style={{
                          width: `${Math.max(10, Math.min(100, m.percent))}%`,
                          backgroundColor: idx === 0 ? theme.accent : theme.ink,
                          opacity: idx === 0 ? 1 : 0.72 - idx * 0.12,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {page.layout === "evidence" && (
            <>
              <div>
                <h2
                  className="text-[28px] leading-[1.25] font-bold tracking-[-0.015em]"
                  style={{ fontFamily: displayFont }}
                >
                  {page.title}
                </h2>
                {page.subtitle && (
                  <p className="mt-1.5 text-[13.5px]" style={{ color: theme.muted }}>
                    {page.subtitle}
                  </p>
                )}
              </div>

              {/* 证据大图画框 */}
              <div
                onClick={onClickImageSlot}
                className={`relative my-4 flex h-[300px] w-full items-center justify-center overflow-hidden ${onClickImageSlot ? "cursor-pointer" : ""}`}
                style={{
                  backgroundColor: theme.paperAlt,
                  border: `1px solid ${theme.line}`,
                }}
              >
                {imgUrl ? (
                  <img src={imgUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-center" style={{ color: theme.muted }}>
                    <ImagePlus className="h-8 w-8 opacity-60" />
                    <span className="text-[14px] font-medium">点击上传你的实拍图 / 截图</span>
                    <span className="text-[12px] opacity-80">或从右侧点「AI 生成配图」</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4 pt-2" style={{ borderTop: `1px solid ${theme.line}` }}>
                {(page.items ?? []).slice(0, 2).map((it, idx) => (
                  <div key={idx}>
                    <div
                      className="text-[12px] font-bold"
                      style={{ fontFamily: monoFont, color: theme.accent }}
                    >
                      NOTE 0{idx + 1} · {it.title}
                    </div>
                    <p className="mt-1 text-[13px] leading-snug" style={{ color: theme.muted }}>
                      {it.detail}
                    </p>
                  </div>
                ))}
              </div>
            </>
          )}

          {page.layout === "quote" && (
            <div className="flex flex-1 flex-col justify-center">
              {imgUrl && (
                <div
                  onClick={onClickImageSlot}
                  className={`mb-6 h-[196px] w-full shrink-0 overflow-hidden ${onClickImageSlot ? "cursor-pointer" : ""}`}
                  style={{ border: `1px solid ${theme.line}`, backgroundColor: theme.paperAlt }}
                >
                  <img src={imgUrl} alt="" className="h-full w-full object-cover" />
                </div>
              )}
              <div
                className="pl-6"
                style={{ borderLeft: `5px solid ${theme.accent}` }}
              >
                <blockquote
                  className={`${imgUrl ? "text-[28px]" : "text-[34px]"} leading-[1.35] font-bold tracking-[-0.015em]`}
                  style={{ fontFamily: displayFont }}
                >
                  {page.title}
                </blockquote>
                {page.subtitle && (
                  <p className="mt-4 text-[15.5px] leading-[1.65]" style={{ color: theme.muted }}>
                    {page.subtitle}
                  </p>
                )}
              </div>

              {page.body && (
                <div
                  className="mt-8 pt-5 text-[14px] leading-[1.7]"
                  style={{ borderTop: `1px solid ${theme.line}`, color: theme.muted }}
                >
                  {page.body}
                </div>
              )}
            </div>
          )}

          {page.layout === "tech-card" && (
            <div className="flex flex-1 flex-col justify-between gap-2.5">
              {/* 1. 大号数字索引 + 模式标题与一句话定论 */}
              <div>
                <div className="flex items-baseline gap-3">
                  <span
                    className="text-[36px] leading-none font-bold tracking-tight"
                    style={{ fontFamily: monoFont, color: theme.muted }}
                  >
                    {String(pageIndex + 1).padStart(2, "0")}
                  </span>
                  <h2
                    className="text-[24px] leading-[1.2] font-bold tracking-[-0.015em]"
                    style={{ fontFamily: displayFont }}
                  >
                    {page.title}
                  </h2>
                </div>
                {page.subtitle && (
                  <p className="mt-1 pl-[48px] text-[12px] leading-snug font-medium" style={{ color: theme.muted }}>
                    {page.subtitle}
                  </p>
                )}
              </div>

              {/* 2. 模式示意（轻量流程图） */}
              {(page.flowNodes?.length ?? 0) > 0 && (
                <div
                  className="rounded-lg px-3 py-2.5"
                  style={{ backgroundColor: theme.paperAlt, border: `1px solid ${theme.line}` }}
                >
                  <div className="mb-1.5 text-[10px] font-medium" style={{ color: theme.muted }}>
                    模式示意
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    {(page.flowNodes ?? []).slice(0, 5).map((node, idx, arr) => (
                      <div key={idx} className="flex min-w-0 flex-1 items-center gap-1">
                        <div
                          className="min-w-0 flex-1 truncate rounded px-1.5 py-1 text-center text-[10.5px] font-semibold"
                          style={{
                            backgroundColor: idx === 0 || idx === arr.length - 1 ? theme.paper : theme.accentSoft,
                            border: `1px solid ${theme.line}`,
                            color: theme.ink,
                          }}
                          title={node}
                        >
                          {node}
                        </div>
                        {idx < arr.length - 1 && (
                          <span className="shrink-0 text-[11px]" style={{ color: theme.muted }}>
                            →
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 3. 如何运作 1-2-3 */}
              {(page.items?.length ?? 0) > 0 && (
                <div>
                  <div className="mb-1.5 text-[10.5px] font-bold" style={{ color: theme.muted }}>
                    — 如何运作
                  </div>
                  <div className="space-y-1.5">
                    {(page.items ?? []).slice(0, 3).map((it, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-[11.5px] leading-snug">
                        <span
                          className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] text-[10px] font-bold"
                          style={{
                            fontFamily: monoFont,
                            backgroundColor: theme.accent,
                            color: theme.accentOn,
                          }}
                        >
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <span className="font-semibold">{it.title}：</span>
                          <span style={{ color: theme.muted }}>{it.detail}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 4. 适用场景 vs 避免使用 */}
              {((page.prosItems?.length ?? 0) > 0 || (page.consItems?.length ?? 0) > 0) && (
                <div className="grid grid-cols-2 gap-3 pt-1" style={{ borderTop: `1px solid ${theme.line}` }}>
                  <div>
                    <div className="mb-1 text-[10.5px] font-bold" style={{ color: theme.muted }}>
                      — 适用场景
                    </div>
                    <div className="space-y-0.5 text-[11px] leading-snug">
                      {(page.prosItems ?? []).slice(0, 3).map((p, idx) => (
                        <div key={idx} className="truncate" style={{ color: theme.ink }}>
                          <span className="mr-1 font-bold" style={{ color: theme.accent }}>✓</span>
                          {p}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="mb-1 text-[10.5px] font-bold" style={{ color: theme.muted }}>
                      — 避免使用
                    </div>
                    <div className="space-y-0.5 text-[11px] leading-snug">
                      {(page.consItems ?? []).slice(0, 3).map((c, idx) => (
                        <div key={idx} className="truncate" style={{ color: theme.muted }}>
                          <span className="mr-1 font-bold">×</span>
                          {c}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* 5. 黄金法则 + 试试这个 Prompt */}
              {page.goldenRule && (
                <div
                  className="rounded-md px-3 py-2 text-[11px] leading-snug"
                  style={{
                    backgroundColor: theme.paperAlt,
                    borderLeft: `3px solid ${theme.accent}`,
                    color: theme.ink,
                  }}
                >
                  <span className="mr-1.5 font-bold" style={{ color: theme.muted }}>
                    黄金法则 ·
                  </span>
                  {page.goldenRule}
                </div>
              )}
              {page.promptExample && (
                <div
                  className="rounded-md px-3 py-2 text-[10.5px] leading-snug"
                  style={{
                    fontFamily: monoFont,
                    backgroundColor: theme.paperAlt,
                    border: `1px solid ${theme.line}`,
                    color: theme.muted,
                  }}
                >
                  <div className="mb-0.5 font-sans text-[10px] font-bold" style={{ color: theme.ink }}>
                    试试这个 Prompt
                  </div>
                  <div className="line-clamp-2">{page.promptExample}</div>
                </div>
              )}
            </div>
          )}

          {page.layout === "handraw-full" && !imgUrl && (
            <div className="flex flex-1 flex-col items-center justify-center text-center">
              <div
                className="flex w-full flex-col items-center gap-3 px-6 py-10"
                style={{
                  backgroundColor: theme.dark ? "rgba(255,255,255,0.03)" : theme.paperAlt,
                  border: `1px dashed ${theme.line}`,
                }}
              >
                <ImagePlus className="h-9 w-9 opacity-60" style={{ color: theme.accent }} />
                <div className="text-[22px] font-bold" style={{ fontFamily: displayFont }}>
                  {page.title}
                </div>
                <p className="max-w-[340px] text-[13.5px] leading-relaxed" style={{ color: theme.muted }}>
                  点击右侧「Handraw 手绘整图直出」，将按所选 Handraw 画风样图把本页标题与要点画成 3:4 整张手绘信息图。
                </p>
              </div>
            </div>
          )}
        </main>

        {/* 底部页脚线 */}
        <footer
          className="relative z-10 flex items-center justify-between pt-3 text-[11px]"
          style={{ borderTop: `1px solid ${theme.line}`, color: theme.muted }}
        >
          <span className="truncate pr-4">{page.footerNote || "原创图文拆解"}</span>
          <span className="shrink-0 font-medium" style={{ fontFamily: monoFont }}>
            {authorMark || "@云章编辑部"}
          </span>
        </footer>
      </div>
    </div>
  );
}
