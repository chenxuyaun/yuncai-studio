const PATHS: Record<string, string> = {
  chat: "M21 11.5a8.4 8.4 0 0 1-12.2 7.5L3 20.5l1.6-5A8.4 8.4 0 1 1 21 11.5Z",
  image: "M4 5h16v14H4z M4 16l4.5-4.5 4 4 3-3L20 17 M9 9.5h.01",
  leaf: "M5 19c0-8 5-13 15-14 0 9-4 15-12 15-1 0-2-.3-3-1Z M5 19c3-5 6-8 10-10",
  plus: "M12 5v14M5 12h14",
  cpu: "M7 7h10v10H7z M10 10h4v4h-4z M9 3v3 M15 3v3 M9 18v3 M15 18v3 M3 9h3 M3 15h3 M18 9h3 M18 15h3",
};

export function ReferenceIcon({
  name,
  className = "h-[18px] w-[18px]",
  stroke = 1.6,
}: {
  name: keyof typeof PATHS;
  className?: string;
  stroke?: number;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
