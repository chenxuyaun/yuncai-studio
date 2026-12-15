import { useState } from "react";
import { BookText, ImagePlus, ShoppingBag, Sparkles, X } from "lucide-react";
import { pickImage } from "../../lib/api-files";
import { saiosAssetUrl } from "../../saios/saios-api";
import type { CreatorPlatformId } from "../creator-flow/platform-presets";
import type { CreatorStylePack } from "../creator-flow/style-packs";
import {
  buildPlanFromStoryText,
  buildProductMarketingBundle,
  type ImportedCreationBundle,
} from "./story-marketing-importer";

interface StoryMarketingDrawerProps {
  primaryPlatform: CreatorPlatformId;
  stylePack: CreatorStylePack;
  shotCount: number;
  onApplyBundle: (bundle: ImportedCreationBundle, modeLabel: string) => void;
}

/**
 * 「小说/长文剧本导入」+「商品带货营销快启」折叠条（借鉴 zaylora/video-canvas）。
 */
export function StoryMarketingDrawer({
  primaryPlatform,
  stylePack,
  shotCount,
  onApplyBundle,
}: StoryMarketingDrawerProps) {
  const [mode, setMode] = useState<"none" | "story" | "product">("none");

  // 小说/长文导入状态
  const [storyTitle, setStoryTitle] = useState("");
  const [storyText, setStoryText] = useState("");

  // 商品带货快启状态
  const [productName, setProductName] = useState("");
  const [sellingPoints, setSellingPoints] = useState("");
  const [painPoint, setPainPoint] = useState("");
  const [productImg, setProductImg] = useState<string | null>(null);

  const handleImportStory = () => {
    if (!storyText.trim()) return;
    const bundle = buildPlanFromStoryText({
      title: storyTitle || "故事短片改编",
      storyText,
      primaryPlatform,
      stylePack,
      shotCount,
    });
    onApplyBundle(bundle, "故事/剧本导入");
    setMode("none");
  };

  const handleBuildMarketing = () => {
    if (!productName.trim()) return;
    const bundle = buildProductMarketingBundle({
      productName,
      sellingPoints,
      targetPainPoint: painPoint,
      productImagePath: productImg,
      primaryPlatform,
      stylePack,
    });
    onApplyBundle(bundle, "商品带货快启");
    setMode("none");
  };

  const handlePickProductImg = async () => {
    const p = await pickImage();
    if (p) setProductImg(p);
  };

  return (
    <div className="mb-3 rounded-2xl border border-[#EFECE6] bg-white px-3.5 py-2 text-[11.5px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-[#8C93A4]">快捷建项模式：</span>
          <button
            type="button"
            onClick={() => setMode((m) => (m === "story" ? "none" : "story"))}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
              mode === "story"
                ? "border-[#FF7545] bg-[#FFF8F4] text-[#D95525]"
                : "border-[#E5E2DB] bg-[#FAF8F4] text-[#17191D] hover:border-[#FF7545]"
            }`}
          >
            <BookText className="h-3.5 w-3.5 text-[#FF7545]" />
            <span>导入小说 / 剧本</span>
          </button>
          <button
            type="button"
            onClick={() => setMode((m) => (m === "product" ? "none" : "product"))}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
              mode === "product"
                ? "border-amber-400 bg-amber-50 text-amber-900"
                : "border-[#E5E2DB] bg-[#FAF8F4] text-[#17191D] hover:border-amber-400"
            }`}
          >
            <ShoppingBag className="h-3.5 w-3.5 text-amber-600" />
            <span>商品带货快启</span>
          </button>
        </div>
        <span className="text-[10.5px] text-[#8C93A4]">
          自动拆出角色/场景/道具三表 + 绑定连镜参考
        </span>
      </div>

      {mode === "story" && (
        <div className="mt-2.5 space-y-2 border-t border-[#EFECE6] pt-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#17191D]">粘贴小说 / 剧本 / 长文片段</span>
            <button type="button" onClick={() => setMode("none")} className="text-[#8C93A4] hover:text-[#17191D]">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            value={storyTitle}
            onChange={(e) => setStoryTitle(e.target.value)}
            placeholder="故事标题（如：雨夜旧书店）"
            className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
          />
          <textarea
            rows={3}
            value={storyText}
            onChange={(e) => setStoryText(e.target.value)}
            placeholder="粘贴 100–500 字原文剧情，系统将忠实按原句拆镜，并自动提取角色/场景/道具三表 + 开启全片连镜…"
            className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1.5 text-[11.5px] outline-none focus:border-[#FF7545]"
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!storyText.trim()}
              onClick={handleImportStory}
              className="inline-flex items-center gap-1 rounded-lg bg-[#17191D] px-3 py-1 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#FF7545]" />
              <span>生成连镜分镜与三表资产</span>
            </button>
          </div>
        </div>
      )}

      {mode === "product" && (
        <div className="mt-2.5 space-y-2 border-t border-[#EFECE6] pt-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#17191D]">商品带货快启（实拍图自动锁定全片商品特写）</span>
            <button type="button" onClick={() => setMode("none")} className="text-[#8C93A4] hover:text-[#17191D]">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              value={productName}
              onChange={(e) => setProductName(e.target.value)}
              placeholder="商品名称（如：钛金属手冲咖啡杯）"
              className="rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
            />
            <input
              value={painPoint}
              onChange={(e) => setPainPoint(e.target.value)}
              placeholder="目标痛点（可选，如：普通保温杯重且容易串味）"
              className="rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
            />
          </div>
          <input
            value={sellingPoints}
            onChange={(e) => setSellingPoints(e.target.value)}
            placeholder="核心卖点（顿号或逗号分隔，如：轻至85克、纯钛不串味、保温6小时）"
            className="w-full rounded-lg border border-[#E5E2DB] px-2.5 py-1 text-[11.5px] outline-none focus:border-[#FF7545]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => { void handlePickProductImg(); }}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 py-1 text-[11px] font-medium text-[#17191D] hover:border-[#FF7545]"
              >
                <ImagePlus className="h-3.5 w-3.5 text-[#FF7545]" />
                <span>{productImg ? "更换商品实拍图" : "上传商品实拍图"}</span>
              </button>
              {productImg && (
                <div className="flex items-center gap-1.5">
                  <img
                    src={saiosAssetUrl(productImg)}
                    alt="商品图"
                    className="h-8 w-8 rounded-md border border-[#E5E2DB] object-cover"
                  />
                  <span className="text-[10.5px] text-emerald-700">已绑定为商品道具参考图</span>
                </div>
              )}
            </div>
            <button
              type="button"
              disabled={!productName.trim()}
              onClick={handleBuildMarketing}
              className="inline-flex items-center gap-1 rounded-lg bg-[#17191D] px-3 py-1 text-[11.5px] font-medium text-white hover:opacity-90 disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-400" />
              <span>生成带货分镜与商品资产卡</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
