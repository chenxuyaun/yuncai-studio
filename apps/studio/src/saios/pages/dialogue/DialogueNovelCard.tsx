import { useState } from "react";
import {
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Film,
  GitBranch,
  Image as ImageIcon,
  Layers,
  Loader2,
  Palette,
  Sparkles,
  Wand2,
} from "lucide-react";
import {
  type DialogueNovelCard,
  type NovelScriptStoryboard,
  navigateWithContext,
} from "../../saios-api";

function clampShotDuration(secs: number): number {
  if (!Number.isFinite(secs) || secs <= 0) return 5;
  return Math.max(1, Math.min(10, Math.round(secs)));
}

function formatStoryboardToMarkdown(sb: NovelScriptStoryboard): string {
  const lines: string[] = [
    `# ${sb.title || `${sb.bookTitle} · ${sb.chapterTitle}`}`,
    "",
    `- 来源章节：《${sb.bookTitle}》 ${sb.chapterTitle}`,
    `- 镜头数：${sb.scenes.length} 镜 · 预计总时长：${sb.targetDurationSecs} 秒`,
    "",
  ];
  for (const sc of sb.scenes) {
    const dur = clampShotDuration(sc.durationSecs);
    lines.push(`## 镜 ${sc.sceneNo}｜${sc.location} · ${sc.timeOfDay}（${dur}s｜${sc.cameraShot}）`);
    if (sc.characters.length > 0) {
      lines.push(`- 出场角色：${sc.characters.join("、")}`);
    }
    lines.push(`- 画面动作：${sc.action}`);
    if (sc.narration.trim()) {
      lines.push(`- 旁白：${sc.narration.trim()}`);
    }
    if (sc.dialogue.length > 0) {
      lines.push("- 台词：");
      for (const d of sc.dialogue) {
        lines.push(`  - **${d.speaker}**（${d.emotion || "平静"}）：「${d.line}」`);
      }
    }
    lines.push(`- 生图提示词：\`${sc.imagePrompt}\``);
    lines.push(`- 图生视频运镜提示词：\`${sc.videoPrompt}\``);
    lines.push("");
  }
  return lines.join("\n");
}

function buildStoryboardComicIdea(sb: NovelScriptStoryboard): string {
  const header = `《${sb.title || sb.bookTitle}》（${sb.chapterTitle}）漫剧分镜：\n`;
  const body = sb.scenes
    .slice(0, 6)
    .map((sc) => {
      const dlg = sc.dialogue.map((d) => `${d.speaker}：「${d.line}」`).join(" ");
      return `镜${sc.sceneNo}[${sc.location}/${sc.cameraShot}]：${sc.action}${dlg ? ` ${dlg}` : ""}`;
    })
    .join("\n");
  return `${header}${body}`.slice(0, 900);
}

export interface DialogueNovelCardProps {
  card: DialogueNovelCard;
  messageId: string;
  threadId?: string;
  busy?: boolean;
  onCommitAction?: (payload: {
    messageId: string;
    action: "create_book_only" | "create_book_and_draft_ch1" | "adopt_chapter_draft" | "adopt_branch";
    applyMode?: "replace" | "append";
    branchId?: string;
  }) => void;
  onQuickFollowup?: (prompt: string) => void;
  onGenerateShotImage?: (imagePrompt: string) => void;
  onCreateBookFromTemplate?: (templateId: string, newTitle: string, newPremise: string) => void;
}

export function DialogueNovelCardView({
  card,
  messageId,
  threadId,
  busy = false,
  onCommitAction,
  onQuickFollowup,
  onGenerateShotImage,
  onCreateBookFromTemplate,
}: DialogueNovelCardProps) {
  const [showDiff, setShowDiff] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [tplTitle, setTplTitle] = useState("");
  const [tplPremise, setTplPremise] = useState("");
  const [showTplForm, setShowTplForm] = useState(false);

  if (card.kind === "book_proposal") {
    const p = card.proposal ?? {};
    const chapters = p.chapters ?? [];
    const chars = p.characters ?? [];
    const rules = p.worldRules ?? [];
    return (
      <div
        aria-label="开书方案卡片"
        style={{
          border: "1px solid rgb(56 189 248 / 38%)",
          background: "rgb(8 20 44 / 82%)",
          borderRadius: 11,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <BookOpen size={15} color="#38bdf8" />
            <strong style={{ fontSize: 14, color: "#f8fafc" }}>《{p.title || "未命名新书"}》</strong>
            {p.genre && (
              <span className="saios-tag" style={{ fontSize: 10.5 }}>
                {p.genre}
              </span>
            )}
          </div>
          {card.committed && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, color: "#4ade80" }}>
              <CheckCircle2 size={12} /> 已建书并绑定当前对话
            </span>
          )}
        </div>

        {p.summary && (
          <div style={{ fontSize: 12.5, lineHeight: 1.6, color: "#cbd5e1" }}>{p.summary}</div>
        )}

        {chars.length > 0 && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {chars.slice(0, 5).map((c, idx) => (
              <span
                key={`${c.name ?? "char"}-${idx}`}
                style={{
                  fontSize: 11,
                  padding: "3px 8px",
                  borderRadius: 6,
                  background: "rgb(30 58 138 / 35%)",
                  border: "1px solid rgb(96 165 250 / 32%)",
                  color: "#dbeafe",
                }}
              >
                <strong>{c.name || "角色"}</strong>
                {c.role ? ` · ${c.role}` : ""}
              </span>
            ))}
          </div>
        )}

        {rules.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: "#93c5fd" }}>世界观硬规则</div>
            {rules.slice(0, 3).map((r, idx) => (
              <div key={`${r.title ?? "rule"}-${idx}`} style={{ fontSize: 11.5, color: "#cbd5e1" }}>
                • <strong>{r.title || "规则"}</strong>：{r.content}
              </div>
            ))}
          </div>
        )}

        {chapters.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: "#93c5fd" }}>开篇章节规划（前 {chapters.length} 章）</div>
            {chapters.slice(0, 4).map((ch, idx) => (
              <div
                key={`${ch.title ?? "ch"}-${idx}`}
                style={{
                  fontSize: 11.5,
                  padding: "6px 8px",
                  borderRadius: 7,
                  background: "rgb(15 23 42 / 72%)",
                  border: "1px solid rgb(92 135 209 / 20%)",
                  color: "#e2e8f0",
                }}
              >
                <div style={{ fontWeight: 600 }}>
                  {ch.title || `第 ${idx + 1} 章`}
                  {ch.pov ? <span style={{ color: "#94a3b8", fontWeight: 400 }}> · POV {ch.pov}</span> : null}
                </div>
                {ch.outline && <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 2 }}>{ch.outline}</div>}
              </div>
            ))}
          </div>
        )}

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingTop: 4 }}>
          {!card.committed ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => onCommitAction?.({ messageId, action: "create_book_and_draft_ch1" })}
                className="saios-btn-primary is-sm"
              >
                {busy ? <Loader2 size={12} className="saios-spin" /> : <Sparkles size={12} />}
                一键建书并写第 1 章
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onCommitAction?.({ messageId, action: "create_book_only" })}
                className="saios-btn-ghost is-sm"
              >
                仅建书
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() =>
                navigateWithContext("novel", {
                  bookId: card.bookId,
                  chapterId: card.chapterId,
                  returnThreadId: threadId,
                })
              }
              className="saios-btn-primary is-sm"
            >
              <BookOpen size={12} /> 打开小说编辑器
            </button>
          )}
        </div>
      </div>
    );
  }

  if (card.kind === "chapter_draft") {
    const modeLabel =
      card.mode === "ch1_initial"
        ? "第 1 章正文"
        : card.mode === "deslop"
          ? "去 AI 味精修"
          : card.mode === "next_chapter"
            ? "下一章初稿"
            : card.applyMode === "append"
              ? "续写片段"
              : "章节修订稿";
    const wordCount = card.proposedContent.replace(/\s+/g, "").length;
    const hasPrev = Boolean(card.previousContent?.trim());
    return (
      <div
        aria-label="章节草稿卡片"
        style={{
          border: "1px solid rgb(52 211 153 / 36%)",
          background: "rgb(6 24 38 / 82%)",
          borderRadius: 11,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 9,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
            <Wand2 size={14} color="#34d399" />
            <strong style={{ fontSize: 13, color: "#ecfdf5" }}>
              《{card.bookTitle}》 · {card.chapterTitle}
            </strong>
            <span className="saios-tag" style={{ fontSize: 10.5 }}>
              {modeLabel} · {wordCount} 字
            </span>
          </div>
          {hasPrev && (
            <button
              type="button"
              onClick={() => setShowDiff((v) => !v)}
              className="saios-btn-ghost is-sm"
              style={{ height: 22, fontSize: 10.5 }}
            >
              {showDiff ? "隐藏原稿对比" : "对比原稿"}
            </button>
          )}
        </div>

        {showDiff && hasPrev && (
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 7,
              background: "rgb(15 23 42 / 78%)",
              border: "1px solid rgb(148 163 184 / 22%)",
              fontSize: 11.5,
              color: "#94a3b8",
              maxHeight: 160,
              overflowY: "auto",
              whiteSpace: "pre-wrap",
              lineHeight: 1.65,
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 600, color: "#cbd5e1", marginBottom: 4 }}>修改前原稿</div>
            {card.previousContent}
          </div>
        )}

        <div
          style={{
            padding: "10px 12px",
            borderRadius: 8,
            background: "rgb(4 13 28 / 78%)",
            border: "1px solid rgb(52 211 153 / 22%)",
            fontSize: 12.5,
            color: "#e2e8f0",
            whiteSpace: "pre-wrap",
            lineHeight: 1.75,
            maxHeight: 340,
            overflowY: "auto",
          }}
        >
          {card.proposedContent}
        </div>

        {card.usedContextSources && card.usedContextSources.length > 0 && (
          <div style={{ fontSize: 10.5, color: "#7dd3fc" }}>
            已注入正史上下文：{card.usedContextSources.slice(0, 4).join(" · ")}
            {card.usedContextSources.length > 4 ? ` 等 ${card.usedContextSources.length} 项` : ""}
          </div>
        )}

        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {!card.adopted ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  onCommitAction?.({
                    messageId,
                    action: "adopt_chapter_draft",
                    applyMode: card.applyMode === "append" ? "append" : "replace",
                  })
                }
                className="saios-btn-primary is-sm"
              >
                {busy ? <Loader2 size={12} className="saios-spin" /> : <Check size={12} />}
                {card.applyMode === "append" ? "采纳并续接入章节" : "采纳写入章节（自动备份原稿）"}
              </button>
              {card.applyMode !== "append" && hasPrev && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    onCommitAction?.({
                      messageId,
                      action: "adopt_chapter_draft",
                      applyMode: "append",
                    })
                  }
                  className="saios-btn-ghost is-sm"
                >
                  改为追加到末尾
                </button>
              )}
            </>
          ) : (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11.5, color: "#4ade80" }}>
              <CheckCircle2 size={13} /> 已写入章节
            </span>
          )}

          <button
            type="button"
            onClick={() =>
              navigateWithContext("novel", {
                bookId: card.bookId,
                chapterId: card.chapterId,
                returnThreadId: threadId,
              })
            }
            className="saios-btn-ghost is-sm"
            style={{ marginLeft: "auto" }}
          >
            <BookOpen size={11} /> 打开小说编辑器
          </button>
        </div>

        {onQuickFollowup && (
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap", paddingTop: 4, borderTop: "1px solid rgb(92 135 209 / 16%)" }}>
            {[
              "把主角对白写狠一点",
              "这一章去 AI 味",
              "给三个后续走向",
              "把这一章改成漫剧剧本",
            ].map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={busy}
                onClick={() => onQuickFollowup(chip)}
                className="saios-btn-ghost is-sm"
                style={{ height: 22, padding: "0 8px", fontSize: 10.5 }}
              >
                {chip}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (card.kind === "continue_branches") {
    return (
      <div
        aria-label="三走向续写卡片"
        style={{
          border: "1px solid rgb(168 85 247 / 38%)",
          background: "rgb(17 14 40 / 82%)",
          borderRadius: 11,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
          <GitBranch size={14} color="#c084fc" />
          <strong style={{ fontSize: 13, color: "#f3e8ff" }}>
            《{card.bookTitle}》 · {card.chapterTitle} · 3 条后续走向
          </strong>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8 }}>
          {card.branches.map((br) => {
            const isAdopted = card.adoptedBranchId === br.id;
            return (
              <div
                key={br.id}
                style={{
                  border: isAdopted
                    ? "1px solid rgb(74 222 128 / 60%)"
                    : "1px solid rgb(168 85 247 / 28%)",
                  background: "rgb(10 15 34 / 84%)",
                  borderRadius: 9,
                  padding: 10,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <span className="saios-tag" style={{ fontSize: 10.5, color: "#e9d5ff" }}>
                    {br.tag}
                  </span>
                  {isAdopted && <span style={{ fontSize: 10.5, color: "#4ade80" }}>已采纳</span>}
                </div>
                <div style={{ fontSize: 12, fontWeight: 600, color: "#f8fafc" }}>{br.hook}</div>
                <div style={{ fontSize: 11, color: "#94a3b8" }}>{br.summary}</div>
                <div
                  style={{
                    fontSize: 11.5,
                    color: "#cbd5e1",
                    lineHeight: 1.6,
                    maxHeight: 140,
                    overflowY: "auto",
                    whiteSpace: "pre-wrap",
                    padding: "6px 8px",
                    borderRadius: 6,
                    background: "rgb(4 10 24 / 70%)",
                  }}
                >
                  {br.prose}
                </div>
                <button
                  type="button"
                  disabled={busy || Boolean(card.adoptedBranchId)}
                  onClick={() =>
                    onCommitAction?.({
                      messageId,
                      action: "adopt_branch",
                      branchId: br.id,
                    })
                  }
                  className={isAdopted ? "saios-btn-ghost is-sm" : "saios-btn-primary is-sm"}
                  style={{ marginTop: "auto" }}
                >
                  {isAdopted ? "✓ 已写入章节" : `采纳「${br.tag}」续写`}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (card.kind === "deconstruct_report") {
    const tpl = card.template;
    return (
      <div
        aria-label="智能拆书骨架卡片"
        style={{
          border: "1px solid rgb(251 191 36 / 38%)",
          background: "rgb(26 20 10 / 75%)",
          borderRadius: 11,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 9,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <Layers size={14} color="#fbbf24" />
            <strong style={{ fontSize: 13.5, color: "#fef3c7" }}>{tpl.name}</strong>
            <span className="saios-tag" style={{ fontSize: 10.5 }}>
              {tpl.sourceKind === "script" ? "剧本骨架" : "小说骨架"} · {tpl.genre}
            </span>
          </div>
          <span style={{ fontSize: 10.5, color: "#fcd34d" }}>仅提炼结构骨架，零原文复制</span>
        </div>

        <div style={{ fontSize: 12, color: "#fde68a" }}>
          <strong>核心钩子：</strong>{tpl.coreHook}
        </div>
        <div style={{ fontSize: 12, color: "#e2e8f0" }}>
          <strong>节奏曲线：</strong>{tpl.pacingCurve}
        </div>

        {tpl.chapterBeatTemplate.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: "#fcd34d" }}>章节节拍公式</div>
            {tpl.chapterBeatTemplate.map((beat, i) => (
              <div key={`${beat}-${i}`} style={{ fontSize: 11.5, color: "#e2e8f0" }}>
                {i + 1}. {beat}
              </div>
            ))}
          </div>
        )}

        {tpl.styleFingerprint.length > 0 && (
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            {tpl.styleFingerprint.map((fp, i) => (
              <span key={`${fp}-${i}`} className="saios-tag" style={{ fontSize: 10.5 }}>
                {fp}
              </span>
            ))}
          </div>
        )}

        {onCreateBookFromTemplate && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 4 }}>
            {!showTplForm ? (
              <button
                type="button"
                onClick={() => setShowTplForm(true)}
                className="saios-btn-primary is-sm"
                style={{ alignSelf: "flex-start" }}
              >
                <Sparkles size={12} /> 按此骨架开一本原创新书
              </button>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: 8, borderRadius: 8, background: "rgb(10 15 30 / 80%)" }}>
                <input
                  value={tplTitle}
                  onChange={(e) => setTplTitle(e.target.value)}
                  placeholder="新书书名（如：霓虹问道录）"
                  className="saios-input"
                />
                <input
                  value={tplPremise}
                  onChange={(e) => setTplPremise(e.target.value)}
                  placeholder="新书核心创意（全新主角、世界观与主线冲突）"
                  className="saios-input"
                />
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    disabled={busy || (!tplTitle.trim() && !tplPremise.trim())}
                    onClick={() => {
                      onCreateBookFromTemplate(tpl.id, tplTitle.trim(), tplPremise.trim());
                      setShowTplForm(false);
                    }}
                    className="saios-btn-primary is-sm"
                  >
                    生成原创新书
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowTplForm(false)}
                    className="saios-btn-ghost is-sm"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // script_storyboard
  const sb = card.storyboard;
  const copyScript = async () => {
    try {
      await navigator.clipboard.writeText(formatStoryboardToMarkdown(sb));
      setCopiedScript(true);
      window.setTimeout(() => setCopiedScript(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      aria-label="漫剧剧本分镜卡片"
      style={{
        border: "1px solid rgb(56 189 248 / 40%)",
        background: "rgb(7 18 38 / 86%)",
        borderRadius: 11,
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
          <Film size={15} color="#38bdf8" />
          <strong style={{ fontSize: 13.5, color: "#f0f9ff" }}>{sb.title || `${sb.bookTitle} 漫剧剧本`}</strong>
          <span className="saios-tag" style={{ fontSize: 10.5 }}>
            {sb.scenes.length} 镜 · 约 {sb.targetDurationSecs}s
          </span>
        </div>
        <button type="button" onClick={() => void copyScript()} className="saios-btn-ghost is-sm" style={{ height: 24, fontSize: 11 }}>
          {copiedScript ? <Check size={11} /> : <Copy size={11} />}
          {copiedScript ? "已复制剧本 MD" : "复制剧本 Markdown"}
        </button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {sb.scenes.map((sc) => {
          const dur = clampShotDuration(sc.durationSecs);
          return (
            <div
              key={`shot-${sc.sceneNo}`}
              style={{
                border: "1px solid rgb(92 135 209 / 26%)",
                background: "rgb(12 24 48 / 74%)",
                borderRadius: 9,
                padding: 9,
                display: "flex",
                flexDirection: "column",
                gap: 5,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#bae6fd" }}>
                  镜 {sc.sceneNo} · {sc.location}（{sc.timeOfDay}）
                </span>
                <span className="saios-tag" style={{ fontSize: 10 }}>
                  {sc.cameraShot} · {dur}s
                </span>
              </div>
              <div style={{ fontSize: 12, color: "#e2e8f0", lineHeight: 1.55 }}>{sc.action}</div>
              {sc.narration && (
                <div style={{ fontSize: 11.5, color: "#94a3b8", fontStyle: "italic" }}>旁白：{sc.narration}</div>
              )}
              {sc.dialogue.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                  {sc.dialogue.map((d, idx) => (
                    <div key={`${d.speaker}-${idx}`} style={{ fontSize: 11.5, color: "#fde68a" }}>
                      <strong>{d.speaker}</strong>（{d.emotion || "平静"}）：「{d.line}」
                    </div>
                  ))}
                </div>
              )}
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", paddingTop: 3 }}>
                {onGenerateShotImage && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onGenerateShotImage(`画一张 ${sc.imagePrompt}`)}
                    className="saios-btn-primary is-sm"
                    style={{ height: 24, fontSize: 11 }}
                    title="直接在当前对话生成这镜关键帧，出图后可一键转 5 秒视频"
                  >
                    <ImageIcon size={11} /> 画这镜关键帧
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", paddingTop: 4 }}>
        <button
          type="button"
          onClick={() =>
            navigateWithContext("comic", {
              storyIdea: buildStoryboardComicIdea(sb),
              returnThreadId: threadId,
            })
          }
          className="saios-btn-ghost is-sm"
        >
          <Palette size={12} /> 送往 AI 漫画分镜
        </button>
        <button
          type="button"
          onClick={() =>
            navigateWithContext("video", {
              title: sb.title || `${sb.bookTitle} 漫剧`,
              scriptText: formatStoryboardToMarkdown(sb),
              returnThreadId: threadId,
            })
          }
          className="saios-btn-ghost is-sm"
        >
          <Film size={12} /> 打开视频编辑器
        </button>
        <button
          type="button"
          onClick={() =>
            navigateWithContext("novel", {
              bookId: sb.bookId,
              chapterId: sb.chapterId,
              returnThreadId: threadId,
            })
          }
          className="saios-btn-ghost is-sm"
          style={{ marginLeft: "auto" }}
        >
          <BookOpen size={12} /> 返回原章节
        </button>
      </div>
    </div>
  );
}
