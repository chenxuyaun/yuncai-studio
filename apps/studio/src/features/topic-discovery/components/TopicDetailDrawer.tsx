import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { BACKDROP_TRANSITION, DRAWER_SPRING } from "../../../redesign/utils/tactile-motion";
import { formatAnalysisAsMarkdown } from "../services/topicAnalysisService";
import type { Topic } from "../types/topic";
import { formatFavoriteRatio, formatMetricCount, formatRelativeDate } from "../utils/formatMetrics";

interface Props {
  topic: Topic | null;
  onClose: () => void;
  onToggleFavorite: (topicId: string) => void;
  onRunAnalysis: (topicId: string, force?: boolean) => void;
  onDeleteTopic: (topicId: string) => void;
  onMakeShortVideo: (topic: Topic) => void;
  onOpenSettings?: () => void;
}

export function TopicDetailDrawer({
  topic,
  onClose,
  onToggleFavorite,
  onRunAnalysis,
  onDeleteTopic,
  onMakeShortVideo,
  onOpenSettings,
}: Props) {
  const [copied, setCopied] = useState(false);

  const ratioLabel = topic ? formatFavoriteRatio(topic.favoriteRatio) : null;
  const analysis = topic?.analysis;

  async function handleCopyAnalysis() {
    if (!topic || !analysis) return;
    try {
      await navigator.clipboard.writeText(formatAnalysisAsMarkdown(topic, analysis));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard error
    }
  }

  return (
    <AnimatePresence>
      {topic && (
        <div className="fixed inset-0 z-50 flex justify-end">
          {/* 半透明呼吸遮罩 */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={BACKDROP_TRANSITION}
            className="absolute inset-0 bg-[#17191D]/22 backdrop-blur-[2px]"
            onClick={onClose}
          />

          {/* 右侧详情与智能拆解抽屉（高阻尼弹簧滑入） */}
          <motion.aside
            initial={{ x: 48, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 48, opacity: 0 }}
            transition={DRAWER_SPRING}
            className="tactile-drawer relative z-10 flex h-full w-full max-w-[540px] flex-col text-[#17191D]"
          >
        {/* 顶栏 */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#E9E6E0] px-6 py-4">
          <div className="flex items-center gap-2">
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                topic.platform === "douyin"
                  ? "bg-[#17191D] text-white"
                  : "bg-[#FFE9EC] text-[#E11D48]"
              }`}
            >
              {topic.platform === "douyin" ? "抖音" : "小红书"}
            </span>
            <span className="rounded-md bg-[#F7F5F1] px-2 py-0.5 text-[11px] text-[#525866]">
              {topic.category}
            </span>
            <span className="text-[11px] text-[#9AA0AC]">
              {topic.sourceType === "demo"
                ? "示例选题"
                : topic.sourceType === "manual"
                  ? "自建选题"
                  : "平台数据"}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onToggleFavorite(topic.id)}
              title={topic.collected ? "取消收藏" : "收藏选题"}
              className={`grid h-8 w-8 place-items-center rounded-lg border transition-colors ${
                topic.collected
                  ? "border-[#FFD8C7] bg-[#FFF0E8] text-[#FF7545]"
                  : "border-[#E9E6E0] text-[#777B83] hover:text-[#17191D]"
              }`}
            >
              <Star className={`h-4 w-4 ${topic.collected ? "fill-current" : ""}`} />
            </button>
            {topic.sourceType === "manual" && (
              <button
                type="button"
                onClick={() => {
                  onDeleteTopic(topic.id);
                  onClose();
                }}
                title="删除此自建选题"
                className="grid h-8 w-8 place-items-center rounded-lg border border-[#E9E6E0] text-[#777B83] hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭详情"
              className="grid h-8 w-8 place-items-center rounded-lg text-[#777B83] hover:bg-[#F7F5F1] hover:text-[#17191D]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 内容滚动区 */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* 1. 原作品基本信息 */}
          <div>
            <h2 className="text-[19px] font-bold leading-snug text-[#17191D]">{topic.title}</h2>
            <p className="mt-2 text-[13px] leading-relaxed text-[#525866]">{topic.summary}</p>
            <div className="mt-3 flex flex-wrap items-center gap-3 text-[12px] text-[#777B83]">
              <span>作者：{topic.authorName || "未提供"}</span>
              <span>·</span>
              <span>{formatRelativeDate(topic.publishedAt)}</span>
              {topic.originalUrl && (
                <>
                  <span>·</span>
                  <a
                    href={topic.originalUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#FF7545] hover:underline"
                  >
                    原链接 <ExternalLink className="h-3 w-3" />
                  </a>
                </>
              )}
            </div>
          </div>

          {/* 2. 选题价值判断与真实指标 */}
          <div className="rounded-2xl border border-[#E9E6E0] bg-[#FAF8F4] p-4">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[#17191D]">选题价值判断</span>
              <div className="flex items-center gap-1.5">
                {topic.isLowFollowerViral && (
                  <span className="rounded-md bg-[#FFF0E8] px-2 py-0.5 text-[11px] font-medium text-[#FF7545]">
                    低粉高爆
                  </span>
                )}
                {ratioLabel && (
                  <span className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-[#525866]">
                    藏赞比 {ratioLabel}
                  </span>
                )}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-white py-2.5">
                <div className="font-mono text-[15px] font-semibold text-[#17191D]">
                  {formatMetricCount(topic.likes)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#777B83]">点赞数</div>
              </div>
              <div className="rounded-xl bg-white py-2.5">
                <div className="font-mono text-[15px] font-semibold text-[#17191D]">
                  {formatMetricCount(topic.favorites)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#777B83]">收藏数</div>
              </div>
              <div className="rounded-xl bg-white py-2.5">
                <div className="font-mono text-[15px] font-semibold text-[#17191D]">
                  {formatMetricCount(topic.authorFollowers)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#777B83]">作者粉丝</div>
              </div>
            </div>
            {topic.hook && (
              <div className="mt-3 rounded-xl bg-white px-3 py-2 text-[12px] text-[#525866]">
                <span className="mr-1.5 font-semibold text-[#FF7545]">前 3 秒钩子</span>
                {topic.hook}
              </div>
            )}
          </div>

          {/* 3–8. AI 结构化深度拆解 */}
          <div className="rounded-2xl border border-[#E9E6E0] bg-white p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[14px] font-semibold text-[#17191D]">
                <Sparkles className="h-4 w-4 text-[#FF7545]" />
                AI 深度选题拆解
              </div>
              <div className="flex items-center gap-1.5">
                {analysis && (
                  <button
                    type="button"
                    onClick={() => { void handleCopyAnalysis(); }}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E9E6E0] px-2.5 py-1 text-[11px] text-[#525866] hover:text-[#17191D]"
                  >
                    {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                    {copied ? "已复制" : "复制拆解"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={topic.analysisStatus === "analyzing"}
                  onClick={() => onRunAnalysis(topic.id, Boolean(analysis))}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#17191D] px-3 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {topic.analysisStatus === "analyzing" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  {topic.analysisStatus === "analyzing"
                    ? "AI 拆解中…"
                    : analysis
                      ? "重新拆解"
                      : "开始 AI 拆解"}
                </button>
              </div>
            </div>

            {topic.analysisStatus === "analyzing" && (
              <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-[13px] text-[#777B83]">
                <Loader2 className="h-6 w-6 animate-spin text-[#FF7545]" />
                <span>正在调用云章对话模型拆解标题、前 3 秒钩子、用户痛点与拍摄结构…</span>
              </div>
            )}

            {topic.analysisStatus === "error" && (
              <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3.5 text-[12px] text-rose-700">
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="flex-1">
                    <div className="font-medium">AI 拆解未完成</div>
                    <p className="mt-1 leading-relaxed">{topic.analysisError || "模型服务暂不可用"}</p>
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onRunAnalysis(topic.id, true)}
                        className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-700"
                      >
                        重试分析
                      </button>
                      {onOpenSettings && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenSettings();
                          }}
                          className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] text-rose-700 hover:bg-rose-50"
                        >
                          去配置对话模型
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {topic.analysisStatus === "idle" && !analysis && (
              <div className="rounded-xl bg-[#FAF8F4] px-4 py-6 text-center text-[12px] text-[#777B83]">
                点击上方「开始 AI 拆解」，实时调用你配置的对话模型分析标题吸引力、前 3 秒钩子、用户痛点、拍摄结构与原创改编建议（结果自动缓存）。
              </div>
            )}

            {analysis && topic.analysisStatus !== "analyzing" && (
              <div className="space-y-4 text-[13px]">
                <section>
                  <h4 className="mb-1 text-[12px] font-semibold text-[#17191D]">标题吸引力分析</h4>
                  <p className="leading-relaxed text-[#525866]">{analysis.titleAnalysis}</p>
                </section>
                <section>
                  <h4 className="mb-1 text-[12px] font-semibold text-[#17191D]">前 3 秒开头钩子分析</h4>
                  <p className="leading-relaxed text-[#525866]">{analysis.hookAnalysis}</p>
                </section>
                {analysis.audiencePainPoints.length > 0 && (
                  <section>
                    <h4 className="mb-1.5 text-[12px] font-semibold text-[#17191D]">用户核心痛点</h4>
                    <ul className="space-y-1 text-[#525866]">
                      {analysis.audiencePainPoints.map((p, i) => (
                        <li key={i} className="rounded-lg bg-[#FAF8F4] px-3 py-1.5 text-[12px]">
                          {i + 1}. {p}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {analysis.contentStructure.length > 0 && (
                  <section>
                    <h4 className="mb-1.5 text-[12px] font-semibold text-[#17191D]">可照拍内容结构</h4>
                    <ol className="space-y-1 text-[#525866]">
                      {analysis.contentStructure.map((step, i) => (
                        <li key={i} className="rounded-lg bg-[#FAF8F4] px-3 py-1.5 text-[12px]">
                          {step}
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
                {analysis.engagementReasons.length > 0 && (
                  <section>
                    <h4 className="mb-1 text-[12px] font-semibold text-[#17191D]">为什么能引发高互动</h4>
                    <ul className="list-disc space-y-1 pl-4 text-[12px] text-[#525866]">
                      {analysis.engagementReasons.map((r, i) => <li key={i}>{r}</li>)}
                    </ul>
                  </section>
                )}
                {analysis.creativeAngles.length > 0 && (
                  <section>
                    <h4 className="mb-1 text-[12px] font-semibold text-[#17191D]">可复用创作角度</h4>
                    <ul className="list-disc space-y-1 pl-4 text-[12px] text-[#525866]">
                      {analysis.creativeAngles.map((a, i) => <li key={i}>{a}</li>)}
                    </ul>
                  </section>
                )}
                {analysis.originalitySuggestions.length > 0 && (
                  <section>
                    <h4 className="mb-1 text-[12px] font-semibold text-[#17191D]">原创改编建议</h4>
                    <ul className="list-disc space-y-1 pl-4 text-[12px] text-[#525866]">
                      {analysis.originalitySuggestions.map((s, i) => <li key={i}>{s}</li>)}
                    </ul>
                  </section>
                )}
                <div className="pt-1 text-[11px] text-[#9AA0AC]">
                  由对话模型 {analysis.model || "默认模型"} 实时分析生成 · 已本地缓存
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 底部固定转化按钮 */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#E9E6E0] bg-[#FAF8F4] px-6 py-4">
          <div className="text-[12px] text-[#777B83]">
            将携带完整选题上下文{analysis ? "与 AI 拆解结构" : ""}进入图文工坊
          </div>
          <button
            type="button"
            onClick={() => {
              onMakeShortVideo(topic);
              onClose();
            }}
            className="tactile-press inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-[#17191D] px-5 text-[13px] font-medium text-white shadow-[0_2px_10px_rgba(23,25,29,0.16)] hover:bg-[#24272D]"
          >
            <span>去做图文</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
