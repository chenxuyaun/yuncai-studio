/**
 * 任务模板的类型与分类（数据在 ./general.ts 等同目录文件里）。
 *
 * harness 只认带 ```yaml acceptance 围栏块的任务文件，每条模板的 body 都必须有且只有一个
 * 验收块；块里的 id 在同一单内唯一，kind 只能是 command 或 artifact。
 */

export const ORDER_TEMPLATE_CATEGORIES = ["通用", "代码", "文档", "数据", "云章出图"] as const;

export type OrderTemplateCategory = (typeof ORDER_TEMPLATE_CATEGORIES)[number];

export type OrderTemplate = {
  id: string;
  category: OrderTemplateCategory;
  title: string;
  summary: string;
  /** 完整任务正文（Markdown + 一个 yaml acceptance 围栏块）。 */
  body: string;
};
