/**
 * 画布任务 Markdown（纯函数）。
 *
 * 画布「导出任务」和「下单给 harness」用的是同一份文本：
 * 节点清单 + 连线 + `yaml acceptance` 块（harness 靠它判定完成）。
 */
import type { CanvasBoard } from "./canvasTypes";

/**
 * 把画布（或选中的节点）写成 harness 任务草稿。
 *
 * @param board {CanvasBoard} 当前画布
 * @param selectedIds {Set<string>} 选中节点；为空表示整张画布
 * @param boardName {string} 画布名（验收块里的 boards/<name>.json 用它）
 * @returns {string | null} 没有节点时返回 null
 */
export function buildTaskMarkdown(
  board: CanvasBoard,
  selectedIds: Set<string>,
  boardName: string,
): string | null {
  const nodes = board.nodes.filter((node) => selectedIds.size === 0 || selectedIds.has(node.id));
  if (nodes.length === 0) return null;
  const lines: string[] = [`# 画布任务：${board.title}`, "", "## 节点", ""];
  for (const node of nodes) {
    lines.push(
      `- ${node.kind} · ${node.title}${node.model ? ` · 模型 ${node.model}` : ""}${
        node.labels?.length ? ` · 标签 ${node.labels.join(",")}` : ""
      }`,
    );
    if (node.kind === "image" && node.content) lines.push(`  - 资产：\`${node.content}\``);
    if (node.prompt) lines.push(`  - 提示词：${node.prompt}`);
    if ((node.kind === "text" || node.kind === "prompt") && node.content) {
      lines.push(`  - 内容：${node.content.slice(0, 200)}`);
    }
  }
  const edges = board.edges.filter(
    (edge) => nodes.some((node) => node.id === edge.from) && nodes.some((node) => node.id === edge.to),
  );
  if (edges.length > 0) {
    lines.push("", "## 连线", "");
    edges.forEach((edge) => {
      const from = nodes.find((node) => node.id === edge.from)?.title ?? edge.from;
      const to = nodes.find((node) => node.id === edge.to)?.title ?? edge.to;
      lines.push(`- ${from} → ${to}`);
    });
  }
  lines.push(
    "",
    "## 验收",
    "",
    "```yaml acceptance",
    "- id: board-json",
    "  kind: artifact",
    `  path: boards/${boardName}.json`,
    "  min_bytes: 2",
    "```",
  );
  return lines.join("\n");
}
