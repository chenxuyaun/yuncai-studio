const PATHS: Record<string, string> = {
  chat: "M21 11.5a8.4 8.4 0 0 1-12.2 7.5L3 20.5l1.6-5A8.4 8.4 0 1 1 21 11.5Z",
  film: "M4 5h16v14H4z M8 5v14 M16 5v14 M4 9.5h4 M4 14.5h4 M16 9.5h4 M16 14.5h4",
  image: "M4 5h16v14H4z M4 16l4.5-4.5 4 4 3-3L20 17 M9 9.5h.01",
  leaf: "M5 19c0-8 5-13 15-14 0 9-4 15-12 15-1 0-2-.3-3-1Z M5 19c3-5 6-8 10-10",
  clip: "m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7L9.2 17.2a1.7 1.7 0 0 1-2.4-2.4L14.5 7",
  send: "M3 11 21 3l-6 18-3.5-7.5L3 11Z M11.5 13.5 21 3",
  stop: "M7 7h10v10H7z",
  edit: "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z M13.5 6.5l4 4",
  check: "m5 12.5 4.5 4.5L19 7.5",
  x: "M6 6l12 12M18 6 6 18",
  split: "M12 3v18 M4 6h5v12H4z M15 6h5v12h-5z",
  sliders: "M4 7h9 M17 7h3 M4 17h3 M11 17h9 M13 5v4 M7 15v4",
  lock: "M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z",
  chevron: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  cmd: "M9 9V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V9Z",
  panel: "M4 5h16v14H4z M15 5v14",
  menu: "M4 7h16M4 12h16M4 17h16",
  plus: "M12 5v14M5 12h14",
  history: "M3 12a9 9 0 1 0 3-6.7L3 8 M3 3v5h5 M12 7.5V12l3 2",
  layers: "m12 3 9 5-9 5-9-5 9-5Z m-9 9 9 5 9-5 M3 16l9 5 9-5",
  star: "m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3Z",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z m5 12 4 4",
  cpu: "M7 7h10v10H7z M10 10h4v4h-4z M9 3v3 M15 3v3 M9 18v3 M15 18v3 M3 9h3 M3 15h3 M18 9h3 M18 15h3",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z",
  download: "M12 4v11 M7 11l5 5 5-5 M5 20h14",
  palette: "M12 3a9 9 0 1 0 0 18h1.5a2.5 2.5 0 0 0 0-5H13a1.5 1.5 0 0 1 0-3h3.5A4.5 4.5 0 0 0 21 8.5 5.5 5.5 0 0 0 12 3Z M7.5 10.5h.01 M10.5 7.5h.01 M14.5 7.5h.01",
  zap: "M13 2 4 14h7l-1 8 9-12h-7l1-8Z",
  globe: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z M2 12h20 M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z",
  scissors: "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M20 4 8.12 15.88 M14.47 14.48 20 20 M8.12 8.12 12 12",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75",
};

export function Icon({ name, className = "h-[18px] w-[18px]", stroke = 1.6 }: { name: keyof typeof PATHS | string; className?: string; stroke?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d={PATHS[name] ?? ""} />
    </svg>
  );
}
