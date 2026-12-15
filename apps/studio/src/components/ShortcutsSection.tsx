/** 设置里的快捷键总表（对齐 Codeg 的 shortcuts 设置区，但不做自定义改键）。 */
import { Keyboard } from "lucide-react";

const GROUPS: { title: string; rows: [string, string][] }[] = [
  {
    title: "创作台",
    rows: [
      ["Ctrl + Enter", "发送这一轮出图"],
      ["Esc", "关闭浮层 / 取消选中"],
    ],
  },
  {
    title: "画布",
    rows: [
      ["Ctrl + Z", "撤销"],
      ["Ctrl + Shift + Z / Ctrl + Y", "重做"],
      ["Ctrl + F", "搜索节点"],
      ["Ctrl + A", "全选节点"],
      ["Ctrl + C / Ctrl + V", "复制 / 粘贴节点"],
      ["Ctrl + D", "复制选中节点"],
      ["Ctrl + G / Ctrl + Shift + G", "成组 / 解组"],
      ["Delete / Backspace", "删除选中"],
      ["方向键", "微移 1px（按住 Shift 为 10px）"],
      ["Shift + F10", "在指针处打开菜单"],
      ["Esc", "关闭预览 / 取消选择 / 收起菜单"],
    ],
  },
  {
    title: "通用",
    rows: [
      ["Ctrl + 滚轮", "画布缩放"],
      ["拖入图片", "创作台自动作为本轮引用"],
    ],
  },
];

export function ShortcutsSection() {
  return (
    <section className="rounded-lg border border-hairline bg-surface px-4 py-3">
      <div className="flex items-center gap-2">
        <Keyboard size={13} strokeWidth={1.5} className="text-brand" />
        <h2 className="text-[12px] font-medium text-fg">快捷键</h2>
        <span className="text-[10px] text-fg-muted">当前只读，暂不支持自定义改键</span>
      </div>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        {GROUPS.map((group) => (
          <div key={group.title}>
            <div className="mb-1 text-[10px] uppercase tracking-wide text-fg-muted">{group.title}</div>
            <dl className="flex flex-col gap-1">
              {group.rows.map(([keys, action]) => (
                <div key={keys} className="flex items-baseline justify-between gap-2 text-[11px]">
                  <dt className="shrink-0 rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-fg">
                    {keys}
                  </dt>
                  <dd className="text-right leading-relaxed text-fg-muted">{action}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}
