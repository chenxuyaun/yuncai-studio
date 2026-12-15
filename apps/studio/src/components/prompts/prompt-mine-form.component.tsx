/** 「我的」页签里的新建表单。 */
import { Loader2, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function PromptMineForm({
  title,
  category,
  prompt,
  saving,
  onTitle,
  onCategory,
  onPrompt,
  onSave,
}: {
  title: string;
  category: string;
  prompt: string;
  saving: boolean;
  onTitle: (value: string) => void;
  onCategory: (value: string) => void;
  onPrompt: (value: string) => void;
  onSave: () => void;
}) {
  return (
    <section className="rounded-lg border border-hairline bg-surface px-4 py-3">
      <h2 className="text-[12px] font-medium text-fg">新建一条</h2>
      <div className="mt-2 flex flex-col gap-2">
        <div className="flex gap-2">
          <Input
            value={title}
            onChange={(event) => onTitle(event.target.value)}
            placeholder="标题（可空）"
            className="text-[12px]"
          />
          <Input
            value={category}
            onChange={(event) => onCategory(event.target.value)}
            placeholder="分类"
            className="w-32 text-[12px]"
          />
        </div>
        <textarea
          value={prompt}
          onChange={(event) => onPrompt(event.target.value)}
          placeholder="提示词正文…"
          rows={3}
          className="w-full resize-y rounded-[6px] border border-hairline bg-canvas px-2 py-1.5 text-[12px] leading-relaxed text-fg outline-none focus:border-brand"
        />
        <div>
          <Button
            size="sm"
            className="h-8 gap-1.5 bg-brand text-[12px] text-white hover:bg-brand-hover"
            disabled={saving || !prompt.trim()}
            onClick={onSave}
          >
            {saving ? (
              <Loader2 size={13} strokeWidth={2} className="animate-spin" />
            ) : (
              <Plus size={13} strokeWidth={1.8} />
            )}
            保存到「我的」
          </Button>
        </div>
      </div>
    </section>
  );
}
