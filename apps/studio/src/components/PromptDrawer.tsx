import { useEffect, useRef, useState } from "react";
import { Search, Loader2, Copy, Check } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { inTauri, searchPrompts, type PromptPageView } from "../lib/api";

const PAGE_SIZE = 30;

/**
 * 提示词库抽屉：搜索 → 点一条填入画面描述。
 * 数据走 Rust 命令（`search_prompts`），令牌来自凭据管理器。
 */
export function PromptDrawer({
  open,
  onOpenChange,
  onPick,
  initialQuery = "",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (prompt: string) => void;
  /** 从顶栏搜索带进来的关键词 */
  initialQuery?: string;
}) {
  const [text, setText] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [data, setData] = useState<PromptPageView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const debounce = useRef<number | null>(null);

  async function load(nextPage: number, nextText = text, nextCategory = category) {
    setLoading(true);
    setError(null);
    try {
      const result = await searchPrompts({
        text: nextText,
        category: nextCategory,
        offset: nextPage * PAGE_SIZE,
        limit: PAGE_SIZE,
      });
      if (!result) {
        setError("浏览器预览里没有提示词库，请用桌面版");
        setData(null);
      } else {
        setData(result);
        setPage(nextPage);
      }
    } catch (cause) {
      setError(String(cause));
      setData(null);
    } finally {
      setLoading(false);
    }
  }

  // 打开时把顶栏关键词带进来，并自动查一页
  useEffect(() => {
    if (!open) return;
    if (initialQuery && initialQuery !== text) setText(initialQuery);
    if (inTauri && !data) void load(0, initialQuery || text, category);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 输入 300ms 防抖
  useEffect(() => {
    if (!open || !inTauri) return;
    if (debounce.current) window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(() => void load(0, text, category), 300);
    return () => {
      if (debounce.current) window.clearTimeout(debounce.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, category]);

  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[70vh] max-w-[560px] flex-col gap-0 p-0">
        <DialogHeader className="border-b border-hairline px-5 py-3.5">
          <DialogTitle className="text-[14px] font-semibold">提示词库</DialogTitle>
        </DialogHeader>

        <div className="border-b border-hairline px-5 py-3">
          <div className="relative">
            <Search
              size={14}
              strokeWidth={1.5}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted"
            />
            <Input
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="搜索标题 / 提示词 / 分类"
              className="h-[36px] pl-9 text-[12px]"
            />
          </div>

          {data && data.categories.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              <Chip
                active={category === null}
                onClick={() => setCategory(null)}
                label={`全部 ${data.total}`}
              />
              {data.categories.slice(0, 8).map((item) => (
                <Chip
                  key={item.name}
                  active={category === item.name}
                  onClick={() => setCategory(item.name)}
                  label={`${item.name} ${item.count}`}
                />
              ))}
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {loading && (
            <div className="flex items-center gap-2 py-6 text-[12px] text-fg-muted">
              <Loader2 size={14} className="animate-spin" strokeWidth={1.5} />
              正在加载…
            </div>
          )}
          {error && (
            <div className="rounded-[6px] border border-destructive/40 bg-destructive/5 px-3 py-2 text-[11px] text-destructive">
              {error}
            </div>
          )}
          {!loading && !error && data?.items.length === 0 && (
            <div className="py-6 text-[12px] text-fg-muted">没有匹配的提示词</div>
          )}
          <div className="flex flex-col gap-2">
            {data?.items.map((item) => (
              <div
                key={item.id}
                className="group flex items-start gap-2 rounded-[6px] border border-hairline bg-surface px-3 py-2.5 hover:border-[#bfc7bc]"
              >
                <button
                  onClick={() => {
                    onPick(item.prompt);
                    onOpenChange(false);
                  }}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="truncate text-[12px] font-medium text-fg">
                    {item.title || "未命名"}
                  </div>
                  <div className="mt-0.5 line-clamp-2 text-[11px] leading-[1.6] text-fg-muted">
                    {item.prompt}
                  </div>
                  <div className="mt-1 text-[10px] text-brand">{item.category}</div>
                </button>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-[26px] shrink-0 gap-1 px-2 text-[10px]"
                  onClick={async () => {
                    await navigator.clipboard.writeText(item.prompt);
                    setCopiedId(item.id);
                    setTimeout(() => setCopiedId(null), 1200);
                  }}
                >
                  {copiedId === item.id ? (
                    <Check size={11} strokeWidth={1.5} />
                  ) : (
                    <Copy size={11} strokeWidth={1.5} />
                  )}
                  复制
                </Button>
              </div>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-hairline px-5 py-2.5 text-[11px] text-fg-muted">
          <span>{data ? `共 ${data.total} 条` : "—"}</span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-[26px] text-[11px]"
              disabled={page === 0 || loading}
              onClick={() => void load(page - 1)}
            >
              上一页
            </Button>
            <span>
              {page + 1} / {pages}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-[26px] text-[11px]"
              disabled={page + 1 >= pages || loading}
              onClick={() => void load(page + 1)}
            >
              下一页
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Chip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`rounded-[6px] border px-2 py-1 text-[11px] transition-colors ${
        active
          ? "border-brand bg-brand-soft text-brand"
          : "border-hairline bg-surface text-fg-muted hover:text-fg"
      }`}
    >
      {label}
    </button>
  );
}
