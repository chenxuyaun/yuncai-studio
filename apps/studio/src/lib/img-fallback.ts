/**
 * 图片加载失败的统一兜底：src 换成内置 SVG 占位（虚线框 + 山形），
 * 而不是浏览器默认的破图标 —— 资产被清理、移动盘没挂上时界面不塌。
 *
 * 占位色用半透明灰，深浅主题都成立；只生效一次（dataset 标记），
 * 防止占位图自身异常导致 onError 死循环。
 */
const PLACEHOLDER =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 48">
      <rect x="1" y="1" width="62" height="46" rx="4" fill="none"
        stroke="rgba(128,128,128,0.45)" stroke-width="1.5" stroke-dasharray="4 3"/>
      <path d="M14 34l10-12 7 8 6-7 11 13" fill="none"
        stroke="rgba(128,128,128,0.5)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="22" cy="16" r="3" fill="rgba(128,128,128,0.4)"/>
    </svg>`,
  );

export function imgFallback(event: React.SyntheticEvent<HTMLImageElement>): void {
  const el = event.currentTarget;
  if (el.dataset.fallbackApplied) return;
  el.dataset.fallbackApplied = "1";
  el.src = PLACEHOLDER;
  el.title = "图片没能加载（资产可能已被移动或删除）";
}
