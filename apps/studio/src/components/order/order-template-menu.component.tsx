/** 下单弹窗里的「模板库」下拉：分类分组、套用模板、只插验收块、来源说明。 */
import { ClipboardPaste } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { HarnessTemplate } from "../../lib/api";

export function OrderTemplateMenu({
  groups,
  loading,
  source,
  count,
  onApply,
  onInsertAcceptance,
}: {
  groups: { category: string; items: HarnessTemplate[] }[];
  loading: boolean;
  source: "server" | "local";
  count: number;
  onApply: (template: HarnessTemplate) => void;
  onInsertAcceptance: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex shrink-0 items-center gap-0.5 text-brand hover:underline"
        >
          <ClipboardPaste size={11} strokeWidth={2} /> 模板库
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} style={{ width: 460, maxWidth: "calc(100vw - 2rem)" }}>
        <DropdownMenuLabel className="flex items-center justify-between gap-2">
          <span>任务模板库</span>
          <span className="text-[10px] font-normal text-fg-muted">选中即覆盖正文</span>
        </DropdownMenuLabel>
        {groups.map((group) => (
          <DropdownMenuGroup key={group.category}>
            <DropdownMenuLabel>{group.category}</DropdownMenuLabel>
            {group.items.map((template) => (
              <DropdownMenuItem key={template.id} onSelect={() => onApply(template)} className="py-1.5">
                <span className="w-full min-w-0">
                  <span className="block text-[12px] font-medium text-fg">{template.title}</span>
                  <span className="block text-[10px] leading-snug text-fg-muted">
                    {template.summary}
                  </span>
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onInsertAcceptance} className="text-[11px] text-fg-muted">
          <ClipboardPaste size={11} strokeWidth={2} />
          只插入验收块（保留当前正文）
        </DropdownMenuItem>
        <div className="sticky bottom-0 mt-1 border-t border-hairline bg-popover px-2 pb-1 pt-1 text-[10px] text-fg-muted">
          {loading
            ? "正在读取服务端模板…"
            : source === "server"
              ? `服务端模板 · ${count} 条`
              : "本地模板（服务端不可用）"}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
