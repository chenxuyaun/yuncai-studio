---
name: yuncai-ui-ux-expert
description: >-
  云章（Yuncai Studio）专属 UI/UX 产品设计与工程审查专家。串联 ui-ux-pro-max、frontend-design、
  web-app-ux-auditor、web-design-guidelines 与 vercel-react-best-practices 五大技能，
  结合云章桌面端（Tauri 2 + React 19 + Tailwind v4 + shadcn/ui）架构与主题契约，
  执行系统性产品体检、Design System 沉淀、界面重构与自动化验收。
---

# 云章 UI/UX 产品设计专家

## 1. 职责分工与协作管线

禁止多个设计 Skill 各自发挥、互相覆盖样式决策。严格按阶段分工：

| 阶段 | 主导 Skill | 核心产出 |
| :--- | :--- | :--- |
| **1. 现状与体验审查** | `web-app-ux-auditor` | 信息架构、操作路径、空/加载/错误态、功能断点与冗余清单 |
| **2. 设计体系规划** | `ui-ux-pro-max` | 配色、字体、间距、层级 Token 与 `design-system/yuncai/` 规范资产 |
| **3. 视觉与交互开发** | `frontend-design` | 反模板化的专业桌面软件质感、微交互、精细组件实现 |
| **4. 界面与无障碍验收** | `web-design-guidelines` | 焦点状态、键盘导航、对比度、表单/弹窗/响应式合规检查 |
| **5. 前端工程优化** | `vercel-react-best-practices` | 减少重渲染、按需懒加载、控制 Bundle 体积（忽略 Next.js 专属规则） |

## 2. 云章项目架构约束

- **主力前端**：`apps/studio`（Tauri 2 + React 19 + Vite 8 + Tailwind CSS v4 + Radix UI / shadcn/ui + Lucide）。
  - `apps/desktop`（egui）为历史冻结壳，**不要改动**。
- **外观与主题系统**：
  - 主题状态：`apps/studio/src/lib/appearance.ts` + `apps/studio/src/components/appearance/appearance-provider.tsx`（`neutral` / `zinc` / `yuncai`，支持 `light` / `dark` / `system`）。
  - 全局令牌：`apps/studio/src/index.css`（同时承载 shadcn oklch 变量 `--background`/`--card`/`--primary`/`--sidebar` 与云章业务令牌 `--color-page`/`--color-surface`/`--color-brand`）。
  - 应用壳样式：`apps/studio/src/components/shell.css`（注意避免硬编码脱离主题的色值，应尽量消费主题变量）。
- **核心分区**：创作台 / 工作区（`StudioPage` / `WorkspacePage`）、画布（`CanvasPage`）、视频（`VideoPage`）、拉片（`LapianPage`）、提示词（`PromptLibraryPage`）、作品/历史/资产（`WorksPage` / `HistoryPage` / `AssetsPage`）、任务（`HarnessPage`）、模型中心（`ModelCenterPage`）、设置（`SettingsPage`）。
- **只读审查原则**：做全面体检时，**先输出报告与方案，不直接改源码**；不删除现有功能，不擅自改变后端契约（`yz-kernel` / Tauri commands）。

## 3. 设计规范资产沉淀

将跨页面共用的设计决策沉淀到 `design-system/yuncai/`（若尚未建立，在设计规划阶段创建）：
- `MASTER.md`：桌面软件视觉原则、信息密度规范、明暗主题对比度标准
- `tokens.css` / `tokens.json`：与 `apps/studio/src/index.css` 对齐的三层设计令牌（基础色板 → 语义变量 → 组件/壳层变量）
- `pages/<module>.md`：各核心工作台（如 `workspace.md`、`canvas.md`、`settings.md`）的局部布局与交互约束

## 4. 开发后必跑验收

每次修改 `apps/studio` 样式或组件后，必须在 `apps/studio` 目录执行：
1. `npm run lint`（`oxlint` 静态检查）
2. `npm run build`（`tsc -b && vite build` 类型与构建验证）
3. `npm run verify`（回归测试与主线 E2E 校验）
