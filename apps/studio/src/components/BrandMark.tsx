/**
 * 品牌标识：六边形。
 *
 * 内联 SVG 没有底色、任意缩放都清晰，颜色直接使用共享设计令牌。
 */
export function BrandMark({ size = 32, className = "" }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      {/* 外六边形 */}
      <path
        d="M16 2.6 27.4 9.3v13.4L16 29.4 4.6 22.7V9.3L16 2.6Z"
        stroke="var(--color-brand)"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      {/* 内六边形：主题强调色 */}
      <path
        d="M16 9.6 21.8 13v6.8L16 23.2 10.2 19.8V13L16 9.6Z"
        fill="var(--color-brand-soft)"
        stroke="var(--color-brand)"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <circle cx="16" cy="16.4" r="1.7" fill="var(--color-brand)" />
    </svg>
  );
}
