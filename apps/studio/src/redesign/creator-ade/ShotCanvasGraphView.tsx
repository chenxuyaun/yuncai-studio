import { useState } from "react";
import { ArrowRight, Link2, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import type { CreatorShotPlan } from "../creator-flow/script-planner";
import {
  ASSET_KIND_META,
  resolveShotVisualInput,
  type ShotReferenceBinding,
  type StoryAssetCard,
} from "./asset-bible";
import { CANVAS_QUICK_COMMANDS } from "./canvas-agent";

interface ShotCanvasGraphViewProps {
  shots: CreatorShotPlan[];
  shotImageMap: Record<string, string | undefined>;
  shotRunningMap: Record<string, boolean | undefined>;
  assetBible: StoryAssetCard[];
  shotBindings: Record<string, ShotReferenceBinding>;
  fallbackAnchorPath?: string | null;
  anchorFirstImage: boolean;
  activeShotIndex: number;
  onSelectShot: (index: number) => void;
  onUpdateBinding: (shotId: string, next: ShotReferenceBinding) => void;
  onGenerateShot: (shot: CreatorShotPlan, index: number) => void;
  onRunCanvasCommand?: (command: string) => void;
}

/**
 * 轻量「连镜流程图」视图（借鉴 zaylora/video-canvas 节点连线与上游参考传递）：
 * 横向直观展示 资产卡 -> 镜1 -> 镜2 -> ... 的连镜引用链，可一键切换上游参考镜与绑定资产。
 */
export function ShotCanvasGraphView({
  shots,
  shotImageMap,
  shotRunningMap,
  assetBible,
  shotBindings,
  fallbackAnchorPath,
  anchorFirstImage,
  activeShotIndex,
  onSelectShot,
  onUpdateBinding,
  onGenerateShot,
  onRunCanvasCommand,
}: ShotCanvasGraphViewProps) {
  const [commandInput, setCommandInput] = useState("");
  const [commandBarOpen, setCommandBarOpen] = useState(false);

  const submitCommand = (cmd: string) => {
    const clean = cmd.trim();
    if (!clean || !onRunCanvasCommand) return;
    onRunCanvasCommand(clean);
    setCommandInput("");
  };
  const toggleAsset = (shotId: string, assetId: string) => {
    const cur = shotBindings[shotId] ?? { refShotId: null, assetIds: [] };
    const exists = cur.assetIds.includes(assetId);
    onUpdateBinding(shotId, {
      ...cur,
      assetIds: exists ? cur.assetIds.filter((id) => id !== assetId) : [...cur.assetIds, assetId],
    });
  };

  const setRefShot = (shotId: string, refShotId: string | null) => {
    const cur = shotBindings[shotId] ?? { refShotId: null, assetIds: [] };
    onUpdateBinding(shotId, { ...cur, refShotId });
  };

  return (
    <div className="rounded-2xl border border-[#ECE8E0] bg-[#F6F4EF] p-3">
      <div className="mb-2 flex items-center justify-between text-[11px] text-[#525866]">
        <span>连镜节点流（横滑查看全部镜头 · 上游已出图自动作为下游参考输入）</span>
        <div className="flex items-center gap-2">
          <span>共 {shots.length} 镜</span>
          {onRunCanvasCommand && (
            <button
              type="button"
              onClick={() => setCommandBarOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                commandBarOpen
                  ? "border-[#FF7545] bg-[#FFF8F4] text-[#D95525]"
                  : "border-[#E5E2DB] bg-white text-[#525866] hover:border-[#FF7545] hover:text-[#17191D]"
              }`}
            >
              <Sparkles className="h-3 w-3 text-[#FF7545]" />
              <span>{commandBarOpen ? "收起指令" : "画布指令"}</span>
            </button>
          )}
        </div>
      </div>

      {onRunCanvasCommand && commandBarOpen && (
        <div className="mb-2.5 rounded-xl border border-[#E5E2DB] bg-white p-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 font-medium text-[#17191D]">
              <Sparkles className="h-3 w-3 text-[#FF7545]" />
              <span>画布指令</span>
            </span>
            <input
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitCommand(commandInput);
                }
              }}
              placeholder="输入如：全片连镜 / 交换第2和第4镜 / 把道具卡绑定到第2、3镜 / 节奏加快20%"
              className="min-w-[200px] flex-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 py-1 text-[11px] text-[#17191D] outline-none focus:border-[#FF7545]"
            />
            <button
              type="button"
              onClick={() => submitCommand(commandInput)}
              className="rounded-lg bg-[#17191D] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90"
            >
              执行
            </button>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {CANVAS_QUICK_COMMANDS.map((item) => (
              <button
                key={item.command}
                type="button"
                onClick={() => submitCommand(item.command)}
                className="rounded-full border border-[#E5E2DB] bg-[#FAF8F4] px-2 py-0.5 text-[10px] text-[#525866] hover:border-[#FF7545] hover:text-[#17191D]"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex items-stretch gap-2 overflow-x-auto pb-2">
        {shots.map((shot, idx) => {
          const binding = shotBindings[shot.id] ?? { refShotId: null, assetIds: [] };
          const imgPath = shotImageMap[shot.id];
          const running = Boolean(shotRunningMap[shot.id]);
          const resolved = resolveShotVisualInput({
            shot,
            shotIndex: idx,
            allShots: shots,
            shotImageMap,
            assetBible,
            binding,
            fallbackAnchorPath,
            allowFallbackAnchor: anchorFirstImage && shot.includeSubject !== false,
          });
          const isActive = idx === activeShotIndex;

          return (
            <div key={shot.id} className="flex shrink-0 items-center gap-2">
              <div
                onClick={() => onSelectShot(idx)}
                className={`flex w-[228px] cursor-pointer flex-col justify-between rounded-2xl border bg-white p-2.5 shadow-sm transition-colors ${
                  isActive ? "border-[#FF7545] ring-1 ring-[#FF7545]/30" : "border-[#E5E2DB] hover:border-[#CFCBC2]"
                }`}
              >
                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#17191D]">
                      <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#17191D] text-[10px] text-white">
                        {idx + 1}
                      </span>
                      <span>{shot.durationSec.toFixed(1)}s</span>
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        resolved.referenceSource === "upstream_shot"
                          ? "bg-indigo-50 text-indigo-700"
                          : resolved.referenceSource === "asset_card"
                            ? "bg-amber-50 text-amber-800"
                            : resolved.referenceSource === "first_anchor"
                              ? "bg-emerald-50 text-emerald-700"
                              : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {resolved.referenceLabel}
                    </span>
                  </div>

                  {/* 节点画面预览 */}
                  <div className="relative mb-2 h-28 w-full overflow-hidden rounded-xl border border-[#EFECE6] bg-[#FAF8F4]">
                    {imgPath ? (
                      <img
                        src={saiosAssetUrl(imgPath)}
                        alt={`镜 ${idx + 1}`}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[11px] text-[#8C93A4]">
                        {running ? "正在出图…" : "待生成画面"}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={running}
                      onClick={(e) => {
                        e.stopPropagation();
                        onGenerateShot(shot, idx);
                      }}
                      className="absolute bottom-1.5 right-1.5 inline-flex h-6 items-center gap-1 rounded-md bg-black/70 px-2 text-[10px] font-medium text-white hover:bg-black disabled:opacity-50"
                    >
                      {running ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-2.5 w-2.5" />}
                      <span>{imgPath ? "重绘" : "出图"}</span>
                    </button>
                  </div>

                  <p className="mb-2 line-clamp-2 text-[11px] leading-snug text-[#383E4A]">
                    {shot.caption}
                  </p>
                </div>

                <div className="space-y-1.5 border-t border-[#F0ECE4] pt-2 text-[10.5px]">
                  {/* 上游连镜选择器 */}
                  <label className="flex items-center justify-between gap-1 text-[#525866]">
                    <span className="inline-flex shrink-0 items-center gap-0.5">
                      <Link2 className="h-3 w-3 text-indigo-500" />
                      <span>连镜上游</span>
                    </span>
                    <select
                      value={binding.refShotId ?? ""}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setRefShot(shot.id, e.target.value || null)}
                      className="max-w-[128px] rounded-md border border-[#E5E2DB] bg-[#FAF8F4] px-1.5 py-0.5 text-[10.5px] text-[#17191D] outline-none focus:border-[#FF7545]"
                    >
                      <option value="">默认策略</option>
                      {shots.map((candidate, cIdx) => {
                        if (candidate.id === shot.id) return null;
                        const hasImg = Boolean(shotImageMap[candidate.id]);
                        return (
                          <option key={candidate.id} value={candidate.id}>
                            镜 {cIdx + 1} {hasImg ? "(已有图)" : "(待出图)"}
                          </option>
                        );
                      })}
                    </select>
                  </label>

                  {/* 资产卡绑定标签 */}
                  {assetBible.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {assetBible.map((asset) => {
                        const active = binding.assetIds.includes(asset.id);
                        return (
                          <button
                            key={asset.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleAsset(shot.id, asset.id);
                            }}
                            className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-medium transition-colors ${
                              active
                                ? "bg-[#17191D] text-white"
                                : "border border-[#E5E2DB] bg-[#FAF8F4] text-[#525866] hover:border-[#FF7545]"
                            }`}
                          >
                            {ASSET_KIND_META[asset.kind].short}:{asset.name.slice(0, 6)}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {idx < shots.length - 1 && (
                <div className="flex flex-col items-center text-[#B2B7C2]">
                  <ArrowRight className="h-4 w-4" />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
