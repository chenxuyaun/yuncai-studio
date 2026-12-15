---
name: knowledge-search
description: >-
  检索 yuncai.site 知识库（AKOS 一期：6 篇原始文档 + 4 页编译 wiki，BM25 中文检索）。
  当用户问「谋篇/云章知识库里的××是怎么设计的」「去知识库查一下」「写文档/方案要引用项目知识」，
  或需要知道 demo 录制、交互设计、功能边界、资源页、MCP 规则、场景工坊等事实时激活。
  先检索命中段落，再按锚点读原文，禁止凭记忆编造。
---

# 知识库检索（yuncai.site knowledge）

## 端点（公网可达，web_fetch 直接调）

- 检索：`https://yuncai.site/knowledge/search?q=<URL编码查询>&limit=10`
- 文档原文：`https://yuncai.site/knowledge/doc/raw-<名字>` 或 `wiki-<名字>`
  （如 `raw-DEMO`、`wiki-glossary`）
- 健康检查：`https://yuncai.site/knowledge/health`（返回 blocks/docs 数；不 ok 说明部署有问题，如实报告）

## 用法

1. 把用户问题压成 1-3 个关键词查询（支持中英混排，如「场景工坊 星尘」「browser 工具」）。
2. web_fetch 检索端点，取 results 数组：每条含 `docId`（raw-xxx / wiki-xxx）、
   `heading`、`line`（原文行号）、`anchor`、`snippet`（≤200 字摘要）、`score`。
3. 需要更多上下文时再取原文：web_fetch `https://yuncai.site/knowledge/doc/<docId>`，
   或直接读静态文件 `https://yuncai.site/muse/assets/resources/docs/<名字>.md`。
4. 回答时**带出处**：引用格式 `（<docId>#L<line>）`；snippet 不够时读原文再引。

## 结果语义（wiki 页的特殊规则）

- `raw-xxx` 是原始文档（英文为主），`wiki-xxx` 是编译主题页（中文，带溯源标记）。
- wiki 页的断言带 `[[source: raw/xxx.md#Lnn]]` 标记：该断言的原始出处；要原始细节按行号进 raw。
- wiki 只导航不复制：公式/参数/表格细节都在 raw 里，wiki 命中只是入口。

## 约束

- 检索词为空或服务不可达时，如实告知，不要伪造结果。
- health 显示 blocks=0 或请求 5xx：说明检索服务没部署好，报告实况而不是猜答案。
- 该知识库内容是「谋篇（Moupian，上游 OpenMuse fork）」的产品知识，与云章桌面端自身
  代码无关——别把两者混为一谈。
