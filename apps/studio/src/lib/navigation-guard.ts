/**
 * 离开确认守卫：让页面在切换前插一次「保存 / 放弃 / 继续编辑」。
 *
 * 用法（页面挂载时注册，卸载时清空）：
 *   setNavigationGuard(() => promptIfDirty());
 * 外壳的 selectPage 在导航前 await canLeaveCurrentPage()，返回 false 则留在原页。
 * 仅桌面端 SPA 内导航；窗口关闭由页面自己的 beforeunload 处理。
 */
type NavigationGuard = () => boolean | Promise<boolean>;

let activeGuard: NavigationGuard | null = null;

export function setNavigationGuard(guard: NavigationGuard | null): void {
  activeGuard = guard;
}

export async function canLeaveCurrentPage(): Promise<boolean> {
  if (!activeGuard) return true;
  try {
    return await activeGuard();
  } catch {
    return true;
  }
}
