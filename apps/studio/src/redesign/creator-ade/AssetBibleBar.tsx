import { useState } from "react";
import { ChevronDown, ChevronUp, ImagePlus, Layers, Plus, Sparkles, Trash2, X } from "lucide-react";
import { pickImage } from "../../lib/api-files";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  ASSET_KIND_META,
  createStoryAssetCard,
  type StoryAssetCard,
  type StoryAssetKind,
} from "./asset-bible";

interface AssetBibleBarProps {
  assets: StoryAssetCard[];
  onChangeAssets: (next: StoryAssetCard[]) => void;
  onAutoExtract?: () => void;
}

/**
 * 「连镜」资产圣经三表（角色 / 场景 / 道具商品）：
 * 集中管理全片一致的视觉设定与本地参考图，供每个分镜按需勾选绑定。
 */
export function AssetBibleBar({
  assets,
  onChangeAssets,
  onAutoExtract,
}: AssetBibleBarProps) {
  const [expanded, setExpanded] = useState(false);

  const addAsset = (kind: StoryAssetKind) => {
    const next = [...assets, createStoryAssetCard({ kind, name: ASSET_KIND_META[kind].label })];
    onChangeAssets(next);
    setExpanded(true);
  };

  const updateAsset = (id: string, patch: Partial<StoryAssetCard>) => {
    onChangeAssets(assets.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const removeAsset = (id: string) => {
    onChangeAssets(assets.filter((a) => a.id !== id));
  };

  const handlePickRef = async (id: string) => {
    const path = await pickImage();
    if (path) {
      updateAsset(id, { refImagePath: path });
    }
  };

  return (
    <div className="mb-3 rounded-2xl border border-[#EFECE6] bg-[#FAF8F4] px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#17191D]"
        >
          <Layers className="h-3.5 w-3.5 text-[#FF7545]" />
          <span>连镜资产库（角色 / 场景 / 道具）</span>
          <span className="rounded-full bg-white px-2 py-0.5 text-[10.5px] font-medium text-[#525866] ring-1 ring-[#E5E2DB]">
            {assets.length} 张
          </span>
          {expanded ? <ChevronUp className="h-3.5 w-3.5 text-[#8C93A4]" /> : <ChevronDown className="h-3.5 w-3.5 text-[#8C93A4]" />}
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          {onAutoExtract && (
            <button
              type="button"
              onClick={() => {
                onAutoExtract();
                setExpanded(true);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-white px-2 text-[11px] font-medium text-[#525866] hover:border-[#FF7545] hover:text-[#17191D]"
            >
              <Sparkles className="h-3 w-3 text-[#FF7545]" />
              <span>自动提取资产</span>
            </button>
          )}
          {(["character", "scene", "prop"] as StoryAssetKind[]).map((kind) => (
            <button
              key={kind}
              type="button"
              onClick={() => addAsset(kind)}
              className="inline-flex h-7 items-center gap-0.5 rounded-lg border border-[#E5E2DB] bg-white px-2 text-[11px] font-medium text-[#17191D] hover:border-[#FF7545]"
            >
              <Plus className="h-3 w-3" />
              <span>{ASSET_KIND_META[kind].short}</span>
            </button>
          ))}
        </div>
      </div>

      {expanded && (
        <div className="mt-2.5">
          {assets.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#E5E2DB] bg-white/70 px-3 py-2 text-[11px] text-[#8C93A4]">
              暂无资产卡。点右上角「自动提取资产」或「+ 角色 / + 场景 / + 道具」，上传商品实拍图或角色图后，下方任意分镜可直接勾选绑定。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {assets.map((asset) => {
                const meta = ASSET_KIND_META[asset.kind];
                return (
                  <div
                    key={asset.id}
                    className="flex flex-col gap-1.5 rounded-xl border border-[#ECE8E0] bg-white p-2.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ${meta.colorClass}`}>
                        {meta.label}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => { void handlePickRef(asset.id); }}
                          title="绑定本地参考图（如商品实拍图或角色设定图）"
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-[#E5E2DB] bg-[#FAF8F4] px-1.5 text-[10px] text-[#525866] hover:border-[#FF7545] hover:text-[#17191D]"
                        >
                          <ImagePlus className="h-3 w-3" />
                          <span>{asset.refImagePath ? "换参考图" : "选参考图"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => removeAsset(asset.id)}
                          title="删除资产卡"
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[#8C93A4] hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-start gap-2">
                      {asset.refImagePath && (
                        <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-[#E5E2DB]">
                          <img
                            src={saiosAssetUrl(asset.refImagePath)}
                            alt={asset.name}
                            className="h-full w-full object-cover"
                          />
                          <button
                            type="button"
                            onClick={() => updateAsset(asset.id, { refImagePath: null })}
                            className="absolute right-0.5 top-0.5 rounded-full bg-black/60 p-0.5 text-white hover:bg-black"
                            title="清除参考图"
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <input
                          value={asset.name}
                          onChange={(e) => updateAsset(asset.id, { name: e.target.value })}
                          placeholder="资产名称（如：铜制手冲壶）"
                          className="w-full rounded-md border border-[#E5E2DB] px-2 py-0.5 text-[11.5px] font-medium text-[#17191D] outline-none focus:border-[#FF7545]"
                        />
                        <input
                          value={asset.visualPrompt}
                          onChange={(e) => updateAsset(asset.id, { visualPrompt: e.target.value })}
                          placeholder="视觉外观描述（注入所有绑定该资产的分镜）"
                          className="w-full rounded-md border border-[#E5E2DB] px-2 py-0.5 text-[11px] text-[#525866] outline-none focus:border-[#FF7545]"
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
