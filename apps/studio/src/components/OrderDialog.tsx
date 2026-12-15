/**
 * 「下一单」弹窗：写任务正文（含验收块）→ 下单给 harness。
 *
 * 状态与副作用在 `use-order-form.hook`；模板库在 `components/order/order-template-menu`。
 * 这里只保留骨架和表单摆放。
 */
import { CheckCircle2, Loader2, Send, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { OrderTemplateMenu } from "./order/order-template-menu.component";
import { useOrderForm } from "../hooks/use-order-form.hook";

export { acceptanceProblem } from "../lib/order-form.service";

export function OrderDialog({
  open,
  onOpenChange,
  onPlaced,
  initialBody,
  initialWorkspace,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPlaced?: (dir: string | null) => void;
  initialBody?: string;
  initialWorkspace?: string;
}) {
  const { areaRef, ...form } = useOrderForm(
    open,
    initialBody,
    initialWorkspace,
    (dir) => onPlaced?.(dir),
    onOpenChange,
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[600px] gap-0 p-0">
        <DialogHeader className="border-b border-hairline px-5 py-4">
          <DialogTitle className="flex items-center gap-1.5 text-[15px] font-semibold">
            <Send size={14} strokeWidth={1.8} className="text-brand" />
            下一单
          </DialogTitle>
        </DialogHeader>

        <div className="flex max-h-[70vh] flex-col gap-4 overflow-auto px-5 py-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-fg">任务正文</span>
            <Textarea
              ref={areaRef}
              value={form.goal}
              onChange={(event) => {
                form.setGoal(event.target.value);
                form.setBodyEdited(true);
              }}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
                  event.preventDefault();
                  void form.submit();
                }
              }}
              spellCheck={false}
              placeholder={"# 任务标题\n\n要改什么、验收怎么算。\n\n```yaml acceptance\n- id: build\n  kind: command\n  cmd: npm run build\n  expect_exit: 0\n```"}
              className="min-h-[180px] resize-y font-mono text-[12px] leading-relaxed"
            />
            <div className="flex items-start justify-between gap-2 text-[11px] leading-relaxed">
              <div className="min-w-0">
                {!form.goal.trim() ? (
                  <span className="text-fg-muted">
                    任务正文必须包含 <code className="rounded bg-surface px-1">```yaml acceptance</code>{" "}
                    围栏块；没有验收标准的订单会被 harness 拒绝。
                  </span>
                ) : form.problem ? (
                  <span className="flex items-start gap-1 text-amber-700 dark:text-amber-300">
                    <TriangleAlert size={12} strokeWidth={2} className="mt-0.5 shrink-0" />
                    {form.problem}
                  </span>
                ) : (
                  <span className="flex items-start gap-1 text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 size={12} strokeWidth={2} className="mt-0.5 shrink-0" />
                    已找到验收块，harness 会按它逐条判定。
                  </span>
                )}
              </div>
              <OrderTemplateMenu
                groups={form.templateGroups}
                loading={form.templatesLoading}
                source={form.templateSource}
                count={form.templateCount}
                onApply={form.applyTemplate}
                onInsertAcceptance={form.insertAcceptanceBlock}
              />
            </div>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium text-fg">工作区路径</span>
            <Input
              value={form.workspace}
              onChange={(event) => {
                form.setWorkspace(event.target.value);
                form.setWorkspaceTouched(true);
              }}
              spellCheck={false}
              className="font-mono text-[12px]"
              placeholder="C:\Users\你\harness-ws\task-1"
            />
            <span className="text-[10px] text-fg-muted">
              默认按任务名放在 <code className="rounded bg-surface px-1">{form.home}\harness-ws</code>{" "}
              下；目录不存在会由 harness 建。可以改成任意已有目录。
            </span>
          </label>

          <label className="flex w-[160px] flex-col gap-1.5">
            <span className="text-[12px] font-medium text-fg">轮数（1–8）</span>
            <Input
              type="number"
              min={1}
              max={8}
              step={1}
              value={form.rounds}
              onChange={(event) => form.setRounds(event.target.value)}
              className="text-[12px]"
            />
          </label>

          {form.error && (
            <div className="whitespace-pre-wrap rounded-[6px] border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/45 px-2.5 py-2 text-[11px] leading-relaxed text-red-700 dark:text-red-300">
              {form.error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-hairline px-5 py-3">
          <span className="text-[10px] text-fg-muted">Ctrl+Enter 提交</span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-[30px] text-[12px]"
              disabled={form.busy}
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              size="sm"
              className="h-[30px] gap-1.5 bg-brand text-[12px] text-white hover:bg-brand-hover"
              disabled={form.busy}
              onClick={() => void form.submit()}
            >
              {form.busy ? (
                <Loader2 size={13} strokeWidth={2} className="animate-spin" />
              ) : (
                <Send size={13} strokeWidth={2} />
              )}
              {form.busy ? "提交中…" : "下单"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
