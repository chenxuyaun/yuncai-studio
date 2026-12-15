/**
 * 拉片播放器（PRD FR-T1）。
 *
 * 视频是本地文件：没选视频时给空态，选了就用云章的 `asset://` 播放。
 * 时间码 `MM:SS.d / MM:SS.d`，总长含「不属于本片」那场（PRD 明确如此）。
 */
import { Pause, Play, SkipBack, SkipForward } from "lucide-react";
import type { RefObject } from "react";

import { assetUrl } from "../../lib/api";
import { clock } from "../../lib/lapian/derive";

export function LapianPlayer({
  videoPath,
  videoRef,
  playing,
  currentTime,
  totalDuration,
  onTogglePlay,
  onStep,
  onTimeUpdate,
  onPickVideo,
}: {
  videoPath: string | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  playing: boolean;
  currentTime: number;
  totalDuration: number;
  onTogglePlay: () => void;
  onStep: (delta: number) => void;
  onTimeUpdate: (time: number) => void;
  onPickVideo: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-[8px] border border-hairline bg-black">
        {videoPath ? (
          <>
            <video
              ref={videoRef}
              src={assetUrl(videoPath)}
              className="h-full w-full object-contain"
              onTimeUpdate={(event) => onTimeUpdate(event.currentTarget.currentTime)}
              onPlay={() => onTimeUpdate(videoRef.current?.currentTime ?? 0)}
              onClick={onTogglePlay}
            />
            {!playing && (
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label="播放"
                className="absolute inset-0 flex items-center justify-center bg-black/20 text-white/85"
              >
                <Play size={54} strokeWidth={1.2} />
              </button>
            )}
          </>
        ) : (
          <div className="flex flex-col items-center gap-2 p-6 text-center text-[11px] text-fg-muted">
            <span className="text-[12px] text-fg">还没加载视频</span>
            <p className="leading-relaxed">
              演示数据里的时间码是固定的（总长 03:07.5）；视频你自己挑一条，时间码对不上时以视频为准。
            </p>
            <button
              type="button"
              onClick={onPickVideo}
              className="rounded-[6px] border border-hairline bg-surface px-2.5 py-1.5 text-[11px] text-fg hover:border-brand hover:text-brand"
            >
              选择本地视频
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 text-[11px] text-fg-muted">
        <button
          type="button"
          onClick={onTogglePlay}
          disabled={!videoPath}
          className="flex h-7 w-7 items-center justify-center rounded-[6px] border border-hairline bg-surface text-fg hover:border-brand hover:text-brand disabled:opacity-40"
          title={playing ? "暂停" : "播放"}
        >
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button
          type="button"
          onClick={() => onStep(-1)}
          className="flex h-7 items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 text-fg hover:border-brand hover:text-brand"
        >
          <SkipBack size={12} /> 上一镜
        </button>
        <button
          type="button"
          onClick={() => onStep(1)}
          className="flex h-7 items-center gap-1 rounded-[6px] border border-hairline bg-surface px-2 text-fg hover:border-brand hover:text-brand"
        >
          <SkipForward size={12} /> 下一镜
        </button>
        <span className="ml-auto tabular-nums text-fg">
          {clock(currentTime)} / {clock(totalDuration)}
        </span>
      </div>

      {videoPath && (
        <div className="flex items-center gap-2 text-[10px] text-fg-muted">
          <span className="min-w-0 flex-1 truncate" title={videoPath}>
            {videoPath}
          </span>
          <button type="button" onClick={onPickVideo} className="shrink-0 underline hover:text-fg">
            换一条
          </button>
        </div>
      )}
    </div>
  );
}
