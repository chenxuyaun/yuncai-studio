/**
 * 任务页「模板库」的静态模板（按分类拆到 ./order-templates/ 下）。
 *
 * 每一条 body 都是**完整的任务正文**：直接交给 harness 就能下单。
 * 改模板时保持契约：一个 ```yaml acceptance 围栏块，id 唯一，kind 只允许 command / artifact。
 */
import { GENERAL_TEMPLATES } from "./order-templates/general";
import { CODE_TEMPLATES } from "./order-templates/code";
import { DOCS_TEMPLATES } from "./order-templates/docs";
import { DATA_TEMPLATES } from "./order-templates/data";
import { MEDIA_TEMPLATES } from "./order-templates/media";

export {
  ORDER_TEMPLATE_CATEGORIES,
  type OrderTemplateCategory,
  type OrderTemplate,
} from "./order-templates/types";

export const ORDER_TEMPLATES: import("./order-templates/types").OrderTemplate[] = [
  ...GENERAL_TEMPLATES,
  ...CODE_TEMPLATES,
  ...DOCS_TEMPLATES,
  ...DATA_TEMPLATES,
  ...MEDIA_TEMPLATES,
];
