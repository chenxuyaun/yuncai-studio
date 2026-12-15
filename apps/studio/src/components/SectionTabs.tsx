import { ArrowRight } from "lucide-react";
import type { Module } from "../lib/mock";
import { isCompatibilityPage, moduleLabel, sectionOf } from "../lib/navigation";
import "./shell.css";

/** Compatibility pages keep their path back to the current section; normal pages have no extra tab row. */
export function SectionTabs({ active, onSelect }: { active: Module; onSelect: (module: Module) => void }) {
  const section = sectionOf(active);
  if (!section || !isCompatibilityPage(active)) return null;

  return (
    <div className="yz-shell-compat-banner">
      <span>正在使用{moduleLabel(active)}，原有内容与功能仍可访问。</span>
      <button type="button" onClick={() => onSelect(section.id)}>前往{section.label}<ArrowRight size={13} aria-hidden="true" /></button>
    </div>
  );
}
