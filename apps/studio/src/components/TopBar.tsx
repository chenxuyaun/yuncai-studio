import { Search, Settings2 } from "lucide-react";
import "./shell.css";

export function TopBar({
  query, onQuery, placeholder, showSearch = true, onAccount,
}: {
  query: string;
  onQuery: (value: string) => void;
  placeholder: string;
  showSearch?: boolean;
  onAccount: () => void;
}) {
  return (
    <header className="yz-shell-topbar">
      <div className="yz-shell-topbar-leading" aria-hidden="true" />
      {showSearch && (
        <label className="yz-shell-search">
          <Search size={15} strokeWidth={1.6} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder={placeholder}
            aria-label={placeholder || "搜索"}
          />
        </label>
      )}
      <button type="button" aria-label="打开偏好设置" onClick={onAccount} className="yz-shell-account">
        <Settings2 size={16} strokeWidth={1.6} aria-hidden="true" />
        <span>设置</span>
      </button>
    </header>
  );
}
