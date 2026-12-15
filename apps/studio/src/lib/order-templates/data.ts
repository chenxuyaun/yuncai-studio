/** 「数据」分类的任务模板（完整正文，可直接下单）。 */
import type { OrderTemplate } from "./types";

export const DATA_TEMPLATES: OrderTemplate[] = [
  {
    id: "data-csv-json",
    category: "数据",
    title: "清洗 CSV 并导出 JSON",
    summary: "规范列名、数值与去重，验收 clean.json 行数不少于 10。",
    body: `# 清洗 CSV 并导出 JSON

## 目标
把 data/raw.csv 清洗成 data/clean.json：字段名规范化、数值转数字、去掉完全重复的行，并保证行数可核对。

## 要做的
1. 先看表头与 10 行样本，确认分隔符、编码、缺失值写法（空串、NULL、短横线都算缺失）。
2. 字段名转小写、空格与连字符改成下划线；去掉首尾空格。
3. 数值列转数字；缺失值统一成 null；不要丢掉整行，除非该行所有字段都为空。
4. 完全重复的行只保留第一条；输出顶层是数组。
5. 把清洗前后的行数写进 data/README.md（至少 100 字节）。
6. 不要修改 data/raw.csv。

## 验收标准
数据至少 10 行，脚本用 Node 读取 JSON。
\`\`\`yaml acceptance
- id: clean-json
  kind: artifact
  path: data/clean.json
  min_bytes: 500
- id: row-count
  kind: command
  cmd: powershell -NoProfile -Command $raw=Get-Content -Raw -Encoding UTF8 'data/clean.json'; $rows=ConvertFrom-Json -InputObject $raw; if(@($rows).Count -lt 10){exit 1}
  expect_exit: 0
- id: notes
  kind: artifact
  path: data/README.md
  min_bytes: 100
\`\`\`
`,
  },
  {
    id: "data-quality",
    category: "数据",
    title: "CSV 数据质量报告与清洗副本",
    summary: "统计空值/重复并清洗出副本，验收清洗行数不少于 20。",
    body: `# CSV 数据质量报告与清洗副本

## 目标
检查 data/orders.csv 的质量，产出一份清洗后的 CSV 和一份可复核的质量报告。

## 要做的
1. 统计总行数、空值数、重复行数、每列类型；把数字写进报告，不要只写结论。
2. 清洗规则：去首尾空格；金额列去掉货币符号与千分位后转数字；日期统一成 YYYY-MM-DD；完全重复的行只保留一条。
3. 清洗结果写 data/orders.clean.csv，保留原表头顺序；不要改 data/orders.csv。
4. 报告写 reports/data-quality.md，包含「总览」「问题清单」「处理方式」三节，并记录清洗前后行数。
5. 清洗后至少 20 行（含表头至少 21 行）。

## 验收标准
\`\`\`yaml acceptance
- id: clean-csv
  kind: artifact
  path: data/orders.clean.csv
  min_bytes: 300
- id: clean-rows
  kind: command
  cmd: powershell -NoProfile -Command $lines=Get-Content -Encoding UTF8 'data/orders.clean.csv'; if(@($lines).Count -lt 21){exit 1}
  expect_exit: 0
- id: report
  kind: artifact
  path: reports/data-quality.md
  min_bytes: 500
\`\`\`
`,
  },
  {
    id: "data-aggregate",
    category: "数据",
    title: "按月聚合 CSV 并输出 JSON",
    summary: "按月份汇总订单数/金额/均值，验收 JSON 至少 3 个月。",
    body: `# 按月聚合 CSV 并输出 JSON

## 目标
把 data/sales.csv 按月份聚合成 reports/monthly.json，供图表直接使用。

## 要做的
1. 读取 data/sales.csv，识别日期列与金额列；日期无法解析的行单独计数，不要静默丢弃。
2. 按月（YYYY-MM）汇总：订单数、金额合计、金额均值；金额保留两位小数。
3. 输出 reports/monthly.json：按月份升序的数组，每项含 month、orders、total、average。
4. 同时写 reports/monthly.md，用表格展示同样的数字，并写明无法解析的行数。
5. 聚合结果至少 3 个月；若数据不足，就在报告里说明，不要编造月份。

## 验收标准
\`\`\`yaml acceptance
- id: monthly-json
  kind: artifact
  path: reports/monthly.json
  min_bytes: 300
- id: monthly-shape
  kind: command
  cmd: powershell -NoProfile -Command $raw=Get-Content -Raw -Encoding UTF8 'reports/monthly.json'; $m=ConvertFrom-Json -InputObject $raw; if(@($m).Count -lt 3){exit 1}; foreach($x in @($m)){if(-not $x.month -or $null -eq $x.total){exit 1}}
  expect_exit: 0
- id: monthly-md
  kind: artifact
  path: reports/monthly.md
  min_bytes: 300
\`\`\`
`,
  },

];
