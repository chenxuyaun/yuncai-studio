import { Link2, MessageSquareText, Plus, RefreshCw } from "lucide-react";

interface Props {
  onOpenPasteLink: () => void;
  onOpenCommentSequel: () => void;
  onOpenCreateTopic: () => void;
  onRefreshLive: () => void;
  liveRefreshing?: boolean;
}

export function TopicHeader({
  onOpenPasteLink,
  onOpenCommentSequel,
  onOpenCreateTopic,
  onRefreshLive,
  liveRefreshing = false,
}: Props) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="inline-block h-6 w-[4px] -skew-x-12 rounded-full bg-[#FF7545]"
          />
          <h1 className="text-[26px] font-bold leading-tight tracking-tight text-[#17191D]">
            选题发现
          </h1>
        </div>
        <p className="mt-1 pl-[14px] text-[13px] text-[#777B83]">
          实时公开热榜 + 手动粘贴对标链接（免登录 0 Cookie · 不触发账号风控）
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          disabled={liveRefreshing}
          onClick={onRefreshLive}
          className="tactile-press inline-flex h-10 items-center gap-1.5 rounded-[12px] border border-[#FF7545]/35 bg-[#FFF5F1] px-4 text-[13px] font-medium text-[#D84E24] shadow-[0_1px_2px_rgba(23,25,29,0.03)] hover:bg-[#FFEBE3] disabled:opacity-55"
        >
          <RefreshCw className={`h-4 w-4 ${liveRefreshing ? "animate-spin" : ""}`} />
          {liveRefreshing ? "拉取实时热榜…" : "刷新实时热榜"}
        </button>
        <button
          type="button"
          onClick={onOpenCommentSequel}
          className="tactile-press inline-flex h-10 items-center gap-1.5 rounded-[12px] border border-black/[0.08] bg-white px-4 text-[13px] font-medium text-[#17191D] shadow-[0_1px_2px_rgba(23,25,29,0.03)] hover:border-[#FF7545]/50 hover:bg-[#FFF8F4]"
        >
          <MessageSquareText className="h-4 w-4 text-[#FF7545]" />
          评论区挖续篇
        </button>
        <button
          type="button"
          onClick={onOpenPasteLink}
          className="tactile-press inline-flex h-10 items-center gap-1.5 rounded-[12px] border border-black/[0.08] bg-white px-4 text-[13px] font-medium text-[#17191D] shadow-[0_1px_2px_rgba(23,25,29,0.03)] hover:border-black/[0.16] hover:bg-[#FAF9F7]"
        >
          <Link2 className="h-4 w-4 text-[#525866]" />
          粘贴链接拆解
        </button>
        <button
          type="button"
          onClick={onOpenCreateTopic}
          className="tactile-press inline-flex h-10 items-center gap-1.5 rounded-[12px] bg-[#17191D] px-4 text-[13px] font-medium text-white shadow-[0_2px_10px_rgba(23,25,29,0.16)] hover:bg-[#24272D]"
        >
          <Plus className="h-4 w-4" />
          新建我的选题
        </button>
      </div>
    </header>
  );
}
