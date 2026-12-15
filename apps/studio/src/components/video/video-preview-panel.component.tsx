/**
 * 右侧成片区：成片预览 + 另存为/播放 + 「已就位 / 未接入」两块说明。
 *
 * 为什么单独一个组件：VideoPage 加上「本地合成 / AI 生成」两种模式后顶到了
 * 项目约定（前端单文件 ≤400 行），这里整块搬出来。
 */
import { Clapperboard, Play, Save, Sparkles } from "lucide-react";

import { assetUrl } from "../../lib/api";

export function VideoPreviewPanel({
  mode,
  activePath,
  summary,
  onSave,
  onOpen,
}: {
  mode: "local" | "bridge";
  activePath: string | null;
  summary: string;
  onSave: () => void;
  onOpen: (path: string) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-hairline bg-surface px-4 py-2 text-[10px] text-fg-muted">
        <span className="text-fg">成片</span>
        <span className="ml-auto tabular-nums">{summary}</span>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center bg-canvas p-6">
        {activePath ? (
          <div className="flex w-full max-w-[720px] flex-col gap-3">
            <video
              key={activePath}
              src={assetUrl(activePath)}
              controls
              className="w-full rounded-[8px] border border-hairline bg-black"
            />
            <div className="flex items-center gap-2 text-[10px] text-fg-muted">
              <span className="min-w-0 flex-1 truncate" title={activePath}>
                {activePath}
              </span>
              <button
                type="button"
                onClick={onSave}
                className="flex shrink-0 items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 py-1 hover:text-fg"
              >
                <Save size={11} /> 另存为
              </button>
              <button
                type="button"
                onClick={() => onOpen(activePath)}
                className="flex shrink-0 items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 py-1 hover:text-fg"
              >
                播放
              </button>
            </div>
          </div>
        ) : (
          <div className="flex aspect-video w-full max-w-[640px] flex-col items-center justify-center gap-2 rounded-[8px] border border-dashed border-hairline bg-surface/60 text-[12px] text-fg-muted">
            <Clapperboard size={30} strokeWidth={1.2} className="text-fg-muted/50" />
            <p className="text-[13px] text-fg">成片会在这里播放</p>
            <p>
              {mode === "bridge"
                ? "写下提示词，点「提交给本地媒体桥」；出片快慢取决于你自己的 worker。"
                : "放几张图，点「合成视频」；本地渲染，几秒到几十秒。"}
            </p>
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-hairline bg-surface px-4 py-3">
        <div className="grid gap-2 text-[10px] text-fg-muted sm:grid-cols-2">
          <div className="rounded-[6px] border border-hairline px-2.5 py-2">
            <div className="mb-1 flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
              <Play size={11} /> 已就位（0 元）
            </div>
            图片序列、每张时长、推拉运镜、转场（硬切/淡入淡出/滑动/上滑/推近）、配乐与音量、
            比例/分辨率、本地 mp4 落盘与预览、成片定位与删除；AI 生成走本地媒体桥（提示词 → 你自己的 worker）
          </div>
          <div className="rounded-[6px] border border-hairline px-2.5 py-2">
            <div className="mb-1 flex items-center gap-1 text-amber-600 dark:text-amber-400">
              <Sparkles size={11} /> 未接入（按条计费）
            </div>
            云端按条计费的视频模型（不接，免得扣钱）、图生视频（这一版桥没有首帧字段）、镜头级提示词与视频转视频
          </div>
        </div>
      </div>
    </div>
  );
}
