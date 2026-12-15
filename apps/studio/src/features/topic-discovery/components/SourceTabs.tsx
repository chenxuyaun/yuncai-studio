import { motion } from "motion/react";
import { TACTILE_SPRING } from "../../../redesign/utils/tactile-motion";
import type { TopicSourceTab } from "../types/topic";

const TABS: { id: TopicSourceTab; label: string }[] = [
  { id: "all", label: "全部爆款" },
  { id: "douyin", label: "抖音热门" },
  { id: "xiaohongshu", label: "小红书高藏赞" },
  { id: "low-follower", label: "低粉高爆" },
  { id: "hotspot", label: "实时热点" },
  { id: "favorites", label: "我的收藏" },
];

interface Props {
  activeTab: TopicSourceTab;
  favoriteCount: number;
  onChange: (tab: TopicSourceTab) => void;
}

export function SourceTabs({ activeTab, favoriteCount, onChange }: Props) {
  return (
    <div className="flex items-center gap-6 overflow-x-auto border-b border-[#E9E6E0]">
      {TABS.map((tab) => {
        const active = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`tactile-press relative shrink-0 pb-3 text-[14px] ${
              active
                ? "font-semibold text-[#17191D]"
                : "font-normal text-[#777B83] hover:text-[#17191D]"
            }`}
          >
            <span>{tab.label}</span>
            {tab.id === "favorites" && favoriteCount > 0 && (
              <span
                className={`tabular-nums-strict ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                  active ? "bg-[#17191D] text-white" : "bg-[#EAE7E0] text-[#525866]"
                }`}
              >
                {favoriteCount}
              </span>
            )}
            {active && (
              <motion.span
                layoutId="topic-source-underline"
                transition={TACTILE_SPRING}
                className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#17191D]"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
