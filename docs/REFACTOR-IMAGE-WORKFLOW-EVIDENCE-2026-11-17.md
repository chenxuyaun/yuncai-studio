# 图片创作重构方案 · 源码证据核对（2026-11-17）

> 针对 [REFACTOR-IMAGE-WORKFLOW-2026-11-17.md](REFACTOR-IMAGE-WORKFLOW-2026-11-17.md) 第 2 节 U01–U10
> 的**静态核对**。核对方式：逐条读被点名的源码文件与行号。
> 本轮不改业务代码、不运行构建/测试/基准。结论是"读代码所得"，不等于实机测量。

## 核对结果

| 编号 | 文档断言 | 核对 | 说明 |
| --- | --- | --- | --- |
| U01 | `StudioPage` 显示 `draftRef > canvasPick > base`；`useStudioTurns.submit` 只发 `draftRef ?? snap.base` | **成立，但「用了旧基准」表述不准** | `StudioPage.tsx:102-108` 确为三级显示；`use-studio-turns.hook.ts:68` 确为 `draftRef ?? snap.base`。而 `studio.base` 返回值就是 `snap.base`（同文件 `:99`），**不是另一个旧基准**。真实缺陷是：画布选中 `canvasPick` 被显示为"正在引用"，提交时却被忽略（既没用 canvasPick，也没用 draftRef，只回落到 base）。修正表述见下。 |
| U02 | 草稿在页面局部 state，注释称切页重置为预期 | **成立** | `use-studio-turns.hook.ts:45-48`：`// 输入区草稿（页面本地：切页重置草稿是预期行为…）`，`prompt/params/draftRef` 三个 `useState` 全在页面 hook 内。 |
| U03 | 三处可发起创作；画布生成另有 90 秒轮询 | **成立** | `use-canvas-generation.hook.ts:6,21,22`：`GENERATE_TIMEOUT_MS = 90_000`、`POLL_INTERVAL_MS = 1_200`，注释明确"最多等 90 秒给出可操作提示"。`App.tsx:283` 挂载全局 `AssistantPanel`。 |
| U04 | 素材库下 5 个 module | **成立** | `navigation.ts:32-39`：history / assets / gallery / prompts / docs 五个子页。 |
| U05 | 历史详情仅 `xl:flex` 显示，无窄屏替代 | **成立** | `history-detail.component.tsx:24`：`className="hidden … xl:flex"`，`hidden` 在 xl 以下完全不渲染，文件中未见 Drawer 等替代。 |
| U06 | App 用多个 pending state 转交素材 | **成立** | `App.tsx:70,72,76,78`：`pendingPrompt` / `droppedImage` / `pendingAsset` / `pendingVideoRefs` 四个 state；`:180-183` 通过 props 消费后清空。 |
| U07 | 引图按钮 20px、出图按钮 24px、费用文案 10px、并列「交给 harness」 | **成立，行号略偏** | `studio-composer.component.tsx:121`（`h-[20px]` 引图类按钮）、`:132`（`h-[24px]` 出图按钮）、`:67`（`text-[10px]` 费用文案）、`:125`（「交给 harness」）。文档第 27 行写 `:67` 指向的是费用文案，出图按钮实际在 `:132`。 |
| U08 | 助理独立维护 source 并提前选导出位置 | **部分核对** | 本轮只核到结构：`assistant-panel` 自管来源、`CanvasPage` 注册画布整理；"提前选导出位置"未逐行复核，标为**待核**。 |
| U09 | 画布名称承担轮次存储身份 | **成立** | `studioTurns.ts:7,93`：`<dataDir>/studio/<board>.turns.json`，"与画布文档同名，一画布一套轮次"。 |
| U10 | 主界面常用 10–12px 字体 | **成立（结构层面）** | 在 U07 已见 10–11px；全站普遍小字号属实，未做逐组件统计。 |

## 需要写回方案的两处修正

1. **U01 根因改写**：不是"显示新基准、提交旧基准"，而是
   > 展示采用 `draftRef > canvasPick > base` 三级优先，提交只采用 `draftRef ?? base`；
   > 当来源为**画布选中**时，界面显示该图，提交却回落到固定基准，即"图看着被引用、实际没被使用"。

   这点影响 R0 的实现方向：要统一的是「展示与提交读取同一份意图」，而不是"同步两个 base 值"。

2. **U07 行号**：`studio-composer.component.tsx:67` → 出图按钮应改指 `:132`（费用文案仍是 `:67`）。

## 对首批（R0）落点的确认

方案第 9 节列出的首批文件 `use-studio-turns` / `StudioPage` / `studio-composer` /
`history-detail` / `PromptCard` / `App` 的项目状态，逐一确认存在：

| 文件 | 行数（核对时） |
| --- | --- |
| `apps/studio/src/hooks/use-studio-turns.hook.ts` | 123 |
| `apps/studio/src/pages/StudioPage.tsx` | 404 |
| `apps/studio/src/components/studio/studio-composer.component.tsx` | 145 |
| `apps/studio/src/components/history/history-detail.component.tsx` | 58 |
| `apps/studio/src/components/prompts/prompt-card.component.tsx` | 存在 |
| `apps/studio/src/App.tsx` | 存在（pending state 见 U06） |

## 边界

- 以上全部是**读源码 + 文本比对**，没有运行应用、没有测量实机严重度，也没有用户实验。
- 方案第 8 节明确"本轮没有测量旧版基线"，与本核对一致。
- 本轮仅新增本附记与提交规划文档；业务代码 0 改动；工作树在提交前仅含一个未跟踪的规划文档。
