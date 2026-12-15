/**
 * 应用级工作区服务 Provider：挂在 App 根部（不随 WorkspacePage 卸载销毁）。
 *
 * 与 StudioJobTrackerProvider 同一个理由：服务本体是模块单例
 * （workspace/generation.service），这里只负责应用启动时激活它（探测任务能力）。
 * 版本链在进入工作区页时按项目绑定；未落定的任务在切页/重启后
 * 由 attach 时的对账续上 —— A 项目的运行结果不会串到 B。
 */
import { useEffect } from "react";

import { workspaceGeneration } from "../../lib/workspace/generation.service";

export function WorkspaceGenerationProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    workspaceGeneration.activate();
  }, []);
  return <>{children}</>;
}
