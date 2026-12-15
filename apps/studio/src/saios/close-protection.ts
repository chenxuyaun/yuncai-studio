/**
 * P0-1 关窗未保存保护 —— 前端侧状态（参考蛙蛙写作桌面壳 CloseState 设计）
 *
 * 小说页把「脏状态 + 保存动作」登记到这里，Shell 层监听 Rust 转发来的
 * studio:close-requested，据此决定先保存还是直接批准关闭。
 * 保持全局可读（不在组件树里传 props），Shell 挂载的监听器随时能拿到最新值。
 */
import { create } from "zustand";

type NovelSaveHandler = () => Promise<boolean>;

interface CloseProtectionState {
  /** 小说当前有未保存的修改 */
  dirty: boolean;
  /** 小说页注册的保存动作；返回 true 表示已落盘，false 表示保存失败 */
  saveHandler: NovelSaveHandler | null;
  setDirty: (v: boolean) => void;
  /** 登记保存动作，返回取消登记函数（小说页卸载时调用） */
  registerSaveHandler: (handler: NovelSaveHandler) => () => void;
}

export const useCloseProtection = create<CloseProtectionState>((set) => ({
  dirty: false,
  saveHandler: null,
  setDirty: (v) => set({ dirty: v }),
  registerSaveHandler: (handler) => {
    set({ saveHandler: handler });
    return () => set((prev) => (prev.saveHandler === handler ? { saveHandler: null } : {}));
  },
}));
