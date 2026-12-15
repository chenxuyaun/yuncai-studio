/**
 * 画布整理技能的桥（M1）。
 *
 * 画布文档只活在 CanvasPage 的 React hook 里，助手运行时不在组件树中，所以用「注册句柄」：
 * 画布页挂载时把自己的真实 action 注册进来，助手执行时调用；画布页没打开就如实拒绝
 * （不假装整理过，也不偷偷新建一份）。
 *
 * 纯模块（不 import Tauri/React），node 侧可直接断言注册/转发/未注册报错。
 */

export type CanvasOpsHandler = (boardName: string, ops: unknown[]) => Promise<string>;

let handler: CanvasOpsHandler | null = null;

/** 注册画布句柄；返回注销函数（组件卸载时调用）。 */
export function registerCanvasOpsHandler(next: CanvasOpsHandler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

/** 有没有画布页在（执行前可以先问，避免白跑一步）。 */
export function hasCanvasHandler(): boolean {
  return handler !== null;
}

/**
 * 执行整理；没有画布页时抛可读错误。
 * 成功返回**真实执行摘要**（动了什么），executor 写进 step-done 细节与审计——
 * 不再是空泛的「N 个操作」。
 */
export async function applyCanvasOps(boardName: string, ops: unknown[]): Promise<string> {
  if (!handler) {
    throw new Error("画布页没有打开：先切到画布再让我整理（我不会替你新建一份画布）");
  }
  return handler(boardName, ops);
}
