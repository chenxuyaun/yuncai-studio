import { useState } from "react";
import { ArrowRight, Check, Flame, Heart, Lightbulb, Plus, Star, Users, Zap } from "lucide-react";
import { saveCreatorFlowDraft } from "../../../redesign/creator-flow/creator-flow-store";
import { createBacklogTaskDraft } from "../../../redesign/creator-ade/task-machine";
import type { Topic } from "../types/topic";
import { formatFavoriteRatio, formatMetricCount } from "../utils/formatMetrics";

interface Props {
  topic: Topic;
  onToggleFavorite: (topicId: string) => void;
  onOpenDetail: (topic: Topic) => void;
  onAnalyzePainPoints: (topic: Topic) => void;
  onMakeShortVideo: (topic: Topic) => void;
}

function PlatformIcon({ platform }: { platform: Topic["platform"] }) {
  if (platform === "douyin") {
    return (
      <span
        title="抖音"
        className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-[6px] bg-[#17191D] text-white"
      >
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 fill-current" aria-hidden="true">
          <path d="M16.6 5.82A4.3 4.3 0 0 1 15.54 3h-2.9v12.4a2.55 2.55 0 1 1-1.82-2.44V10a5.45 5.45 0 1 0 4.72 5.4V9.34a7.2 7.2 0 0 0 4.21 1.35V7.82a4.32 4.32 0 0 1-3.15-2Z" />
        </svg>
      </span>
    );
  }
  return (
    <span
      title="小红书"
      className="inline-flex h-[22px] shrink-0 items-center justify-center rounded-[6px] bg-[#FF2442] px-1.5 text-[10px] font-bold tracking-tight text-white"
    >
      小红书
    </span>
  );
}

export function TopicCard({
  topic,
  onToggleFavorite,
  onOpenDetail,
  onAnalyzePainPoints,
  onMakeShortVideo,
}: Props) {
  const ratioLabel = formatFavoriteRatio(topic.favoriteRatio);
  const [imgFailed, setImgFailed] = useState(false);
  const [queuedKanban, setQueuedKanban] = useState(false);

  return (
    <article className="tactile-card group flex flex-col justify-between rounded-[20px] p-4 hover:-translate-y-0.5">
      {/* 5.1 顶部信息：平台图标 + 单一核心信号胶囊 + 收藏星标 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PlatformIcon platform={topic.platform} />

          {topic.isLowFollowerViral ? (
            <span className="inline-flex h-[24px] items-center gap-1 rounded-full bg-[#FFF0E8] px-2.5 text-[11px] font-semibold text-[#E86435]">
              <span>低粉高爆</span>
              <Flame className="h-3 w-3 fill-[#FF7545] text-[#FF7545]" />
            </span>
          ) : ratioLabel ? (
            <span className="inline-flex h-[24px] items-center rounded-full bg-[#F3F1EC] px-2.5 text-[11px] font-medium text-[#525866]">
              藏赞比 {ratioLabel}
            </span>
          ) : topic.isHotspot ? (
            <span className="inline-flex h-[24px] items-center gap-1 rounded-full bg-[#FFF0E8] px-2.5 text-[11px] font-semibold text-[#E86435]">
              <span>实时热点</span>
              <Zap className="h-3 w-3 fill-[#FF7545] text-[#FF7545]" />
            </span>
          ) : (
            <span className="inline-flex h-[24px] items-center rounded-full bg-[#F3F1EC] px-2.5 text-[11px] font-medium text-[#525866]">
              {topic.category}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onToggleFavorite(topic.id)}
          aria-label={topic.collected ? "取消收藏" : "收藏选题"}
          title={topic.collected ? "取消收藏" : "收藏到我的选题"}
          className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg transition-colors ${
            topic.collected
              ? "text-[#FF7545]"
              : "text-[#A0A5B0] hover:bg-[#F7F5F1] hover:text-[#17191D]"
          }`}
        >
          <Star className={`h-[18px] w-[18px] ${topic.collected ? "fill-current" : ""}`} strokeWidth={1.6} />
        </button>
      </div>

      {/* 5.2 中间左图右文（1:1 对齐设计图） */}
      <button
        type="button"
        onClick={() => onOpenDetail(topic)}
        className="mt-3.5 flex w-full items-start gap-3.5 text-left"
      >
        {topic.coverUrl && !imgFailed ? (
          <img
            src={topic.coverUrl}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="h-[88px] w-[76px] shrink-0 rounded-[12px] object-cover ring-1 ring-black/[0.04]"
          />
        ) : (
          <div className="grid h-[88px] w-[76px] shrink-0 place-items-center rounded-[12px] bg-[#F5F2EC] text-[11px] font-medium text-[#8C93A4]">
            {topic.category}
          </div>
        )}

        <div className="min-w-0 flex-1 pt-0.5">
          <h3 className="line-clamp-2 text-[15px] font-bold leading-[1.38] text-[#17191D] transition-colors group-hover:text-[#FF7545]">
            {topic.title}
          </h3>
          <p className="mt-2 line-clamp-2 text-[12px] leading-[1.45] text-[#777B83]">
            {topic.summary}
          </p>
        </div>
      </button>

      {/* 5.3 核心数据指标行（无多余横线，左对齐紧凑排布） */}
      <div className="tabular-nums-strict mt-3.5 flex items-center gap-4 text-[12px] text-[#525866]">
        <span className="inline-flex items-center gap-1" title="点赞数">
          <Heart className="h-3.5 w-3.5 text-[#777B83]" strokeWidth={1.7} />
          <span className="font-medium text-[#2A2D34]">{formatMetricCount(topic.likes)}</span>
        </span>
        <span className="inline-flex items-center gap-1" title="收藏数">
          <Star className="h-3.5 w-3.5 text-[#777B83]" strokeWidth={1.7} />
          <span className="font-medium text-[#2A2D34]">{formatMetricCount(topic.favorites)}</span>
        </span>
        <span className="inline-flex items-center gap-1" title="作者粉丝数">
          <Users className="h-3.5 w-3.5 text-[#777B83]" strokeWidth={1.7} />
          <span className="font-medium text-[#2A2D34]">{formatMetricCount(topic.authorFollowers)}</span>
        </span>
        <button
          type="button"
          disabled={queuedKanban}
          onClick={() => {
            const draft = createBacklogTaskDraft({
              topic: topic.title,
              summary: topic.summary,
              primaryPlatform: topic.platform === "xiaohongshu" ? "xhs" : "douyin",
            });
            void saveCreatorFlowDraft(draft).then(() => setQueuedKanban(true));
          }}
          title="加入 03 作品资产「待采编」看板，稍后批量处理"
          className={`ml-auto inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium transition-colors ${
            queuedKanban
              ? "bg-emerald-50 text-emerald-700"
              : "text-[#777B83] hover:bg-[#F5F2EC] hover:text-[#17191D]"
          }`}
        >
          {queuedKanban ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
          <span>{queuedKanban ? "已入看板" : "入看板"}</span>
        </button>
      </div>

      {/* 5.4 底部双按钮：左暖米柔底「拆解痛点」+ 右纯黑实底「去做图文 →」 */}
      <div className="mt-3.5 grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => onAnalyzePainPoints(topic)}
          className="tactile-press inline-flex h-9 items-center justify-center gap-1.5 rounded-[12px] bg-[#F5F3EE] px-3 text-[12.5px] font-medium text-[#17191D] hover:bg-[#ECE8DF]"
        >
          <Lightbulb className="h-3.5 w-3.5 text-[#17191D]" strokeWidth={1.8} />
          <span>{topic.analysisStatus === "done" ? "查看拆解" : "拆解痛点"}</span>
        </button>
        <button
          type="button"
          onClick={() => onMakeShortVideo(topic)}
          className="tactile-press inline-flex h-9 items-center justify-center gap-1 rounded-[12px] bg-[#17191D] px-3 text-[12.5px] font-medium text-white shadow-[0_2px_8px_rgba(23,25,29,0.14)] hover:bg-[#24272D]"
        >
          <span>去做图文</span>
          <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} />
        </button>
      </div>
    </article>
  );
}
