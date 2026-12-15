import { useMemo, useState } from "react";
import {
  Activity,
  BookOpen,
  Cpu,
  ShoppingBag,
  X,
  Zap,
} from "lucide-react";
import type { CreatorPlatformId } from "../creator-flow/platform-presets";
import type { CreatorStylePack } from "../creator-flow/style-packs";
import { AdeWorkspaceToolbar } from "./AdeWorkspaceToolbar";
import { ByosSlotStatusBar } from "./ByosSlotStatusBar";
import type { ChannelRulesProfile } from "./channel-rules";
import { saveReactionPolicy, type ReactionPolicy } from "./reactions-engine";
import { StoryMarketingDrawer } from "./StoryMarketingDrawer";
import type { ImportedCreationBundle } from "./story-marketing-importer";
import { summarizeTraceEvents, type CreationTraceEvent } from "./trace-log";

type CompactDrawerId = "none" | "slots" | "ade" | "import";

interface StudioCompactBarProps {
  onOpenSettings?: () => void;
  channelRules: ChannelRulesProfile;
  onChangeChannelRules: (next: ChannelRulesProfile) => void;
  reactionPolicy: ReactionPolicy;
  onChangeReactionPolicy: (next: ReactionPolicy) => void;
  traceEvents: CreationTraceEvent[];
  onClearTrace: () => void;
  primaryPlatform: CreatorPlatformId;
  stylePack: CreatorStylePack;
  shotCount: number;
  onApplyBundle: (bundle: ImportedCreationBundle, modeLabel: string) => void;
}

/**
 * 极简顶部单行状态胶囊栏（渐进式披露）：
 * 把原来的 3 条独立工具栏（BYOS 槽位 + 频道宪法/轨迹/自愈 + 小说/带货导入）收拢成 1 行安静的胶囊。
 * 默认全部折叠，按需点开对应抽屉，保持工作区干净专注。
 */
export function StudioCompactBar({
  onOpenSettings,
  channelRules,
  onChangeChannelRules,
  reactionPolicy,
  onChangeReactionPolicy,
  traceEvents,
  onClearTrace,
  primaryPlatform,
  stylePack,
  shotCount,
  onApplyBundle,
}: StudioCompactBarProps) {
  const [activeDrawer, setActiveDrawer] = useState<CompactDrawerId>("none");
  const traceSummary = useMemo(() => summarizeTraceEvents(traceEvents), [traceEvents]);

  const toggle = (id: CompactDrawerId) =>
    setActiveDrawer((prev) => (prev === id ? "none" : id));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#ECE8E0] bg-white/90 px-3 py-1.5 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => toggle("slots")}
            className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 font-medium transition-colors ${
              activeDrawer === "slots"
                ? "bg-[#17191D] text-white"
                : "bg-[#FAF8F4] text-[#525866] hover:bg-[#F2EFE9] hover:text-[#17191D]"
            }`}
          >
            <Cpu className="h-3.5 w-3.5" />
            <span>引擎槽位</span>
          </button>

          <button
            type="button"
            onClick={() => toggle("ade")}
            className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 font-medium transition-colors ${
              activeDrawer === "ade"
                ? "bg-[#17191D] text-white"
                : "bg-[#FAF8F4] text-[#525866] hover:bg-[#F2EFE9] hover:text-[#17191D]"
            }`}
          >
            <BookOpen className="h-3.5 w-3.5 text-[#FF7545]" />
            <span>频道宪法 · {channelRules.name.split("·")[0].trim()}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = saveReactionPolicy({ autoHealScript: !reactionPolicy.autoHealScript });
              onChangeReactionPolicy(next);
            }}
            title="质检不达标或含禁词时自动回炉精修（最多 2 次）"
            className={`inline-flex h-7 items-center gap-1 rounded-full px-2.5 font-medium transition-colors ${
              reactionPolicy.autoHealScript
                ? "bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                : "bg-[#FAF8F4] text-[#8C93A4] hover:text-[#17191D]"
            }`}
          >
            <Zap className="h-3 w-3" />
            <span>质检自愈：{reactionPolicy.autoHealScript ? "开" : "关"}</span>
          </button>

          <button
            type="button"
            onClick={() => toggle("ade")}
            className="inline-flex h-7 items-center gap-1 rounded-full bg-[#FAF8F4] px-2.5 font-medium text-[#525866] hover:bg-[#F2EFE9] hover:text-[#17191D]"
          >
            <Activity className="h-3 w-3 text-indigo-500" />
            <span>轨迹 ({traceSummary.totalEvents})</span>
          </button>

          <button
            type="button"
            onClick={() => toggle("import")}
            className={`inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 font-medium transition-colors ${
              activeDrawer === "import"
                ? "bg-[#17191D] text-white"
                : "bg-[#FAF8F4] text-[#525866] hover:bg-[#F2EFE9] hover:text-[#17191D]"
            }`}
          >
            <ShoppingBag className="h-3.5 w-3.5 text-amber-600" />
            <span>导入剧本 / 带货快启</span>
          </button>
        </div>

        {activeDrawer !== "none" && (
          <button
            type="button"
            onClick={() => setActiveDrawer("none")}
            className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] text-[#8C93A4] hover:bg-[#F3F1EC] hover:text-[#17191D]"
          >
            <X className="h-3 w-3" />
            <span>收起</span>
          </button>
        )}
      </div>

      {activeDrawer === "slots" && (
        <ByosSlotStatusBar onOpenSettings={onOpenSettings} />
      )}

      {activeDrawer === "ade" && (
        <AdeWorkspaceToolbar
          channelRules={channelRules}
          onChangeChannelRules={onChangeChannelRules}
          reactionPolicy={reactionPolicy}
          onChangeReactionPolicy={onChangeReactionPolicy}
          traceEvents={traceEvents}
          onClearTrace={onClearTrace}
        />
      )}

      {activeDrawer === "import" && (
        <StoryMarketingDrawer
          primaryPlatform={primaryPlatform}
          stylePack={stylePack}
          shotCount={shotCount}
          onApplyBundle={(bundle, label) => {
            onApplyBundle(bundle, label);
            setActiveDrawer("none");
          }}
        />
      )}
    </div>
  );
}
