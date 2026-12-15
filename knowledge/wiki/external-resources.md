# 资源与外部能力（演化版）

> RESOURCES-ROADMAP 的导航视图：批次史在此压缩为时间线，实现细节、代码路径、API 名一律链回原文。
> [[source: raw/RESOURCES-ROADMAP.md#L1]]

## 入口结构（现状，2026-10-10 起）

资源页是**三组**：素材 / 能力 / 参考资料。2026-10-10 入口收敛把旧的
「提示词 / 技能 / 流程 / 外部能力」四组重组：提示词三处入口并成一个搜索与收藏入口、
「流程」整组删除、392 张未接入手绘卡撤下（资产未删）。 [[source: raw/RESOURCES-ROADMAP.md#L5]]

> ⚠️ 冲突：本文档正文「批次①」仍按**旧四组**描述资源页（写于收敛前）。
> 现状以三组为准，批次①段落只当历史看——原文顶部已自我声明这一冲突。 [[source: raw/RESOURCES-ROADMAP.md#L3]] [[source: raw/RESOURCES-ROADMAP.md#L5]]

## 地基决策（定死，不再讨论）

五条地基决策表（资源归口、我的提示词范式、MCP 传输闸门、带代码扩展的通道、诚实标注）
**整表只在原文**——每一条都是约束性决定，引用时读原文对应行。 [[source: raw/RESOURCES-ROADMAP.md#L10]]

其中最常被引用的三条（速记，细节仍看原文行）：

- MCP stdio 只允许跑在 Docker 容器里，Docker 不可用就明确报不可用，**不做裸宿主机回退**。
  [[source: raw/RESOURCES-ROADMAP.md#L16]]
- 带代码的扩展只能经 MCP 通道进入；服务端不内联执行用户 JS，不造第二套沙箱。
  [[source: raw/RESOURCES-ROADMAP.md#L17]]
- 没用上的资产如实标「尚未接入」，不摆点不动的按钮。 [[source: raw/RESOURCES-ROADMAP.md#L18]]

## 批次时间线（全部已交付）

| 批次 | 内容一句话 | 溯源 |
| --- | --- | --- |
| ① 资源页 + 我的提示词 | 四组资源页 + owner 级提示词记录（存储/服务/路由/工具/界面五层） | [[source: raw/RESOURCES-ROADMAP.md#L22]] |
| ② 资源可用化 | 提示词预填、handraw「用它画一本」、封面模板接入 | [[source: raw/RESOURCES-ROADMAP.md#L45]] |
| ③ MCP | HTTP 过 guarded fetch + 容器内 stdio（硬ening 参数见原文） | [[source: raw/RESOURCES-ROADMAP.md#L49]] |
| ④ 扩展 | 声明式包 `{name,version,prompts,…}`，导入=校验→落库→装配，卸载连带清理 | [[source: raw/RESOURCES-ROADMAP.md#L56]] |
| ⑤ 内置包目录 + 一处搜 | 三份内置包（只装提示词、零凭据）；只统一视图不合并数据 | [[source: raw/RESOURCES-ROADMAP.md#L60]] |

各批次的提交号、代码路径（`records` kind、`AgentService` 方法、路由、`mcp__<server>__<tool>`
命名等）都在原文对应小节，需要时按行号进入。 [[source: raw/RESOURCES-ROADMAP.md#L36]] [[source: raw/RESOURCES-ROADMAP.md#L52]]

## 实现注意（三个坑）

- `AssetLibrary` 组内嵌：单组时隐藏组 chips。 [[source: raw/RESOURCES-ROADMAP.md#L70]]
- 提示词工具的错误契约：拒绝要在工具结果里回来，**不能抛断整轮**。 [[source: raw/RESOURCES-ROADMAP.md#L71]]
- 系统提示词已把 "You are Moupian" 改为「云章」，并补「我的提示词」段落（存的是给人用的材料，
  不是给模型自己的指令）。 [[source: raw/RESOURCES-ROADMAP.md#L72]]

## 与其它主题页的关系

- 提示词工具 / MCP 与 Agent 能力的交界：见 [谋篇设计原则](design-principles.md)「能力边界」。
  [[source: raw/RESOURCES-ROADMAP.md#L16]] [[source: raw/RESOURCES-ROADMAP.md#L17]]
- handraw 技能卡「去画一本」指向的创作入口流程：见 [创作流程](workflow-creation.md)。
  [[source: raw/RESOURCES-ROADMAP.md#L27]]
