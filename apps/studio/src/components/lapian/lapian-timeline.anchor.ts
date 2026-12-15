/**
 * 时间线「向光标缩放」的滚动锚定算式（T2-ANCHOR-01 修复）。
 *
 * 为什么单独放一个 .ts：node 侧回归（`scripts/regression.mjs`）不能 import 带 JSX 的
 * `.tsx`，而这条公式是这次修复的核心。放在这里，node 与浏览器回归断言的都是**同一份
 * 实现**，不在测试里重写一套规则。
 *
 * 算式推导：
 * - `offset = event.clientX - content.getBoundingClientRect().left`；
 *   内容左边缘本身被 scrollLeft 推走了，所以 `offset = 视口坐标 x0 + 缩放前 scrollLeft S`。
 * - 光标下的时间点 `time = offset / zoomBefore`，缩放后它在内容里的位置是 `time × zoomAfter`。
 * - 要让它留在光标处：`time × zoomAfter = x0 + scrollLeftAfter`
 *   → `scrollLeftAfter = time × zoomAfter − (offset − S)`。
 * - 漏掉 S（旧写法 `time × zoomAfter − offset`）在 S=0 时碰巧成立，横向滚过之后会整体漂 S 像素
 *   （S=1000、24→36 px/s 时，光标处的 62.5s 会漂到 34.72s）。
 * - 最左端夹到 0：那里没有负滚动，锚定精度让位于边界。
 */
export interface ZoomAnchor {
  /** 缩放前光标下的时间点（秒） */
  time: number;
  /** `event.clientX - content.getBoundingClientRect().left`（已含缩放前的 scrollLeft） */
  offset: number;
  /** 缩放发生前滚动容器的 `el.scrollLeft` */
  scrollLeft: number;
}

/** 向光标缩放后要还原的 `el.scrollLeft`。 */
export function anchorScrollLeft(anchor: ZoomAnchor, zoom: number): number {
  return Math.max(0, anchor.time * zoom - (anchor.offset - anchor.scrollLeft));
}
