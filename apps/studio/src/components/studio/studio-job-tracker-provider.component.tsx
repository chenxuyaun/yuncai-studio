/**
 * 应用级任务跟踪 Provider：挂在 App 根部（不随 StudioPage 卸载销毁）。
 *
 * 跟踪器本体是模块单例（studio-job-tracker.service），这里只负责在应用启动
 * 时激活它：探测任务能力（运行中取消/持久账本），并按最近画布恢复上一会话
 * 的轮次对账与跟踪 —— 即使重启后还没进创作台，任务状态也在应用级续上。
 */
import { useEffect } from "react";

import { studioJobTracker } from "../../lib/studio-job-tracker.service";

export function StudioJobTrackerProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    studioJobTracker.activate();
  }, []);
  return <>{children}</>;
}