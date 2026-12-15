import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowRight, Loader2, MessageSquareText, Sparkles, X } from "lucide-react";
import { chatComplete } from "../../../lib/api-chat";
import { listOpsRecords } from "../../../redesign/ops-analytics/ops-analytics-store";
import {
  formatRecordInlineBadge,
  type OpsAnalyticsRecord,
} from "../../../redesign/ops-analytics/ops-analytics-types";
import { BACKDROP_TRANSITION, DIALOG_SPRING } from "../../../redesign/utils/tactile-motion";
import type { TopicHandoffContext } from "../types/topic";

export interface CommentSequelProposal {
  title: string;
  angle: string;
  hook: string;
}

export interface CommentMiningResult {
  painPoints: string[];
  sequels: CommentSequelProposal[];
  usedFallback: boolean;
}

function extractJsonObject(raw: string): string | null {
  const cleaned = raw.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  return cleaned.slice(start, end + 1);
}

/**
 * 确定性兜底：直接从真实粘贴的读者评论中抽取高信息量问题并生成续篇切入角（绝不编造评论内容）。
 */
export function buildFallbackCommentMining(
  postTitle: string,
  rawComments: string,
): CommentMiningResult {
  const cleanTitle = postTitle.trim() || "上一期爆文";
  const lines = rawComments
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/^[\d.\-*•、\s]+/, "").trim())
    .filter((l) => l.length >= 4)
    .slice(0, 8);

  const questions = lines.filter((l) => /[？?怎么如何为什么到底能不能求问]/.test(l));
  const painPoints = (questions.length >= 2 ? questions : lines).slice(0, 3);
  const firstPoint = painPoints[0]?.slice(0, 20) || cleanTitle.slice(0, 16);

  return {
    painPoints:
      painPoints.length > 0 ? painPoints : [`读者围绕「${cleanTitle.slice(0, 14)}」的延伸追问`],
    sequels: [
      {
        title: `回复评论区最多人问的：${firstPoint}`,
        angle: "正面回应高频追问",
        hook: "直接把上一篇评论区呼声最高的真实疑问摊开讲透，给出有事实支撑的续篇解答。",
      },
      {
        title: `${cleanTitle.slice(0, 12)}续篇：大家争论最多的 2 个分歧`,
        angle: "评论区观点交锋拆解",
        hook: "汇总评论区支持与质疑两种真实声音，用更冷静的补充资料把争议讲明白。",
      },
    ],
    usedFallback: true,
  };
}

/**
 * L3 评论区痛点反哺下一篇选题：把公众号/小红书真实评论提炼为 3 个真问题 + 2–3 个可直接开写的续篇角度。
 */
export async function mineCommentSequels(
  postTitle: string,
  rawComments: string,
): Promise<CommentMiningResult> {
  const cleanComments = rawComments.trim();
  if (!cleanComments) {
    return buildFallbackCommentMining(postTitle, rawComments);
  }

  const sys = [
    "你是资深公众号与小红书内容主编，擅长从读者真实评论区里挖出下一篇高打开、高收藏的续篇选题。",
    "规则：",
    "1. 只基于用户提供的真实评论内容提炼痛点与分歧，绝不编造评论区没提过的细节。",
    "2. 标题克制锐利（10–20 字），严禁出现「绝绝子、家人们、情绪出口、建议收藏、全网第一」。",
    "3. 只输出严格 JSON 对象，不要解释文字：",
    '{"painPoints":["真问题1","真问题2","真问题3"],"sequels":[{"title":"续篇标题","angle":"4-8字切入定位","hook":"1句为什么读者会点开看"}]}',
  ].join("\n");

  const user = [
    postTitle.trim() ? `原文章/笔记标题：${postTitle.trim()}` : "",
    `以下是读者真实评论（共 ${cleanComments.split("\n").filter((l) => l.trim()).length} 条左右）：`,
    cleanComments.slice(0, 3500),
    "请提炼 3 个最值得回应的读者真问题，并给出 2–3 个续篇选题 JSON：",
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const reply = await chatComplete(user, sys);
    const jsonStr = reply?.text ? extractJsonObject(reply.text) : null;
    if (jsonStr) {
      const parsed = JSON.parse(jsonStr) as {
        painPoints?: unknown[];
        sequels?: Array<{ title?: string; angle?: string; hook?: string }>;
      };
      const painPoints = Array.isArray(parsed.painPoints)
        ? parsed.painPoints.map((x) => String(x).trim()).filter(Boolean).slice(0, 4)
        : [];
      const sequels = Array.isArray(parsed.sequels)
        ? parsed.sequels
            .map((s) => ({
              title: String(s?.title ?? "").trim(),
              angle: String(s?.angle ?? "评论区续篇").trim(),
              hook: String(s?.hook ?? "").trim(),
            }))
            .filter((s) => Boolean(s.title))
            .slice(0, 3)
        : [];
      if (sequels.length > 0) {
        return {
          painPoints:
            painPoints.length > 0
              ? painPoints
              : buildFallbackCommentMining(postTitle, rawComments).painPoints,
          sequels,
          usedFallback: false,
        };
      }
    }
  } catch {
    // deterministic fallback
  }

  return buildFallbackCommentMining(postTitle, rawComments);
}

interface Props {
  open: boolean;
  onClose: () => void;
  onStartEditorial: (context: TopicHandoffContext) => void;
}

export function CommentSequelDialog({ open, onClose, onStartEditorial }: Props) {
  const [opsRecords, setOpsRecords] = useState<OpsAnalyticsRecord[]>([]);
  const [selectedRecordId, setSelectedRecordId] = useState("");
  const [postTitle, setPostTitle] = useState("");
  const [commentsInput, setCommentsInput] = useState("");
  const [mining, setMining] = useState(false);
  const [result, setResult] = useState<CommentMiningResult | null>(null);

  useEffect(() => {
    if (!open) return;
    void listOpsRecords().then(setOpsRecords);
  }, [open]);

  const handleSelectOpsRecord = (id: string) => {
    setSelectedRecordId(id);
    const rec = opsRecords.find((r) => r.id === id);
    if (!rec) return;
    setPostTitle(rec.title);
    if (rec.readerFeedbackNote && !commentsInput.trim()) {
      setCommentsInput(rec.readerFeedbackNote);
    }
  };

  const handleMine = async () => {
    if (!commentsInput.trim() || mining) return;
    setMining(true);
    try {
      const next = await mineCommentSequels(postTitle, commentsInput);
      setResult(next);
    } finally {
      setMining(false);
    }
  };

  const handleLaunchSequel = (seq: CommentSequelProposal) => {
    const context: TopicHandoffContext = {
      topicId: `comment-sequel-${Date.now().toString(36)}`,
      title: seq.title,
      summary: seq.hook,
      hook: seq.hook,
      category: "热点观点",
      platform: "xiaohongshu",
      painPoints: result?.painPoints,
      creativeAngles: [seq.angle, seq.hook],
      notes: [
        postTitle.trim() ? `承接上一篇：《${postTitle.trim()}》` : "",
        result?.painPoints.length
          ? `读者高频追问：\n- ${result.painPoints.join("\n- ")}`
          : "",
        `真实评论摘录：\n${commentsInput.trim().slice(0, 900)}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      sourceLabel: "01 选题发现 · 评论区挖续篇",
      nonce: crypto.randomUUID(),
    };
    onStartEditorial(context);
    onClose();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={BACKDROP_TRANSITION}
          className="fixed inset-0 z-50 grid place-items-center bg-[#17191D]/28 p-4 backdrop-blur-[2px]"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={DIALOG_SPRING}
            className="tactile-dialog flex max-h-[88vh] w-full max-w-[680px] flex-col overflow-hidden text-[#17191D]"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-start justify-between gap-3 border-b border-black/[0.06] bg-white px-6 py-5">
              <div className="flex items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[12px] bg-[#F5F4F1] text-[#17191D]">
                  <MessageSquareText className="h-4.5 w-4.5" strokeWidth={1.7} />
                </span>
                <div>
                  <h2 className="text-[16px] font-bold tracking-[-0.015em]">评论区挖续篇</h2>
                  <p className="mt-0.5 text-[12px] text-[#777B83]">
                    粘贴公众号或小红书评论区真实留言，提炼读者最想看的下一篇续集
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="tactile-press grid h-8 w-8 place-items-center rounded-xl text-[#777B83] hover:bg-[#F5F4F1] hover:text-[#17191D]"
                aria-label="关闭评论区挖续篇弹窗"
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto bg-[#FAF9F7] p-6">
              {opsRecords.length > 0 && (
                <label className="block space-y-1">
                  <span className="text-[11.5px] font-medium text-[#525866]">
                    从已复盘的高表现文章快速选一篇（可选）
                  </span>
                  <select
                    value={selectedRecordId}
                    onChange={(e) => handleSelectOpsRecord(e.target.value)}
                    className="tactile-input h-10 w-full rounded-[12px] border border-black/[0.08] bg-white px-3 text-[12.5px] text-[#17191D]"
                  >
                    <option value="">手动输入任意文章标题…</option>
                    {opsRecords.slice(0, 20).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title.slice(0, 32)} · {formatRecordInlineBadge(r)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="block space-y-1">
                <span className="text-[11.5px] font-medium text-[#525866]">原文章 / 笔记标题</span>
                <input
                  value={postTitle}
                  onChange={(e) => setPostTitle(e.target.value)}
                  placeholder="例如：黑龙江漠河零下40度实拍 / 35岁一人公司账本"
                  className="tactile-input h-10 w-full rounded-[12px] border border-black/[0.08] bg-white px-3.5 text-[13px]"
                />
              </label>

          <label className="block space-y-1">
            <span className="text-[11.5px] font-medium text-[#525866]">
              粘贴 3–15 条真实评论区留言 *（一行一条即可，0 爬虫手动复制最安全）
            </span>
            <textarea
              rows={5}
              value={commentsInput}
              onChange={(e) => setCommentsInput(e.target.value)}
              placeholder={"直接把高赞评论粘进来，例如：\n1. 请问手机在零下40度怎么防止自动关机？\n2. 普通人过去玩三天预算大概要多少？\n3. 感觉滤镜有点重，想看当地人真实日常开销"}
              className="tactile-input w-full rounded-[14px] border border-black/[0.08] bg-white p-3.5 text-[12.5px] leading-relaxed"
            />
          </label>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={mining || !commentsInput.trim()}
              onClick={() => { void handleMine(); }}
              className="tactile-press inline-flex h-10 items-center gap-1.5 rounded-[12px] bg-[#17191D] px-4.5 text-[12.5px] font-semibold text-white shadow-[0_2px_10px_rgba(23,25,29,0.16)] hover:bg-[#24272D] disabled:opacity-45"
            >
              {mining ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4 text-[#FF7545]" />}
              <span>{mining ? "正在提炼读者痛点…" : "提炼读者痛点并生成续篇选题"}</span>
            </button>
          </div>

          <AnimatePresence>
            {result && (
              <motion.div
                initial={{ opacity: 0, y: 8, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4 }}
                transition={DIALOG_SPRING}
                className="tactile-card space-y-3 rounded-[18px] p-4"
              >
                <div>
                  <div className="text-[12px] font-semibold text-[#17191D]">
                    评论区最核心的读者追问
                  </div>
                  <ul className="mt-1.5 space-y-1 text-[12px] text-[#525866]">
                    {result.painPoints.map((p, idx) => (
                      <li key={idx}>• {p}</li>
                    ))}
                  </ul>
                </div>

                <div className="space-y-2 border-t border-black/[0.06] pt-3">
                  <div className="text-[12px] font-semibold text-[#17191D]">
                    点选一个续篇选题，直接带评论素材进入图文工坊：
                  </div>
                  {result.sequels.map((seq, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleLaunchSequel(seq)}
                      className="tactile-press group flex w-full items-center justify-between gap-3 rounded-[14px] border border-black/[0.07] bg-[#FAF9F7] p-3 text-left hover:border-[#17191D]/30 hover:bg-white"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="shrink-0 whitespace-nowrap rounded-full bg-[#FFF0E8] px-2 py-0.5 text-[10.5px] font-semibold text-[#C84A1E]">
                            {seq.angle}
                          </span>
                          <span className="text-[13px] font-bold leading-snug text-[#17191D]">
                            {seq.title}
                          </span>
                        </div>
                        <p className="mt-1 text-[11.5px] leading-relaxed text-[#616672]">{seq.hook}</p>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] bg-[#17191D] px-2.5 py-1.5 text-[11.5px] font-medium text-white">
                        去做图文
                        <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                    </button>
                  ))}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
