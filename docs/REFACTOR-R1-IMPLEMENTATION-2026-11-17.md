# R1 实施记录：八种交互状态原型（2026-11-17）

对应 [REFACTOR-IMAGE-WORKFLOW-2026-11-17.md](REFACTOR-IMAGE-WORKFLOW-2026-11-17.md) §7 R1：
空态、带参考草稿、生成中、候选图、对比、版本、导出、失败/恢复八种**可点击状态**，
加路由映射与组件规范。退出条件是用三个真实任务走查后确认默认结果视图、侧栏和主操作位置。

## 怎么用

桌面版或浏览器预览打开：**`?module=workspace-proto`**（例如 `http://127.0.0.1:5173/?module=workspace-proto`）。
原型**不占主导航**，只能通过深链进入；现有 6 个分区和所有页面行为完全不变。

- 顶部一排八个状态 chip，点哪个切哪个；
- 每个状态都有可点的主操作与次级按钮，不是死图；
- 「组件规范」开关展示该态的交互契约、主操作、用户此刻要回答的问题；
- 右侧「按需侧栏」可开灵感/参数/版本，一次只开一类；
- 底部固定输入区，附三个走查任务入口（点第一个状态）。

## 改动（6 个文件，全前端；无后端、无真实请求）

| 文件 | 作用 |
| --- | --- |
| `apps/studio/src/lib/workspace-proto-model.ts`（新增） | 八态的**状态契约**：`ProtoState`、`STATE_SPECS`（每态的 question / primary / contract）、三个走查任务、假作品与版本链数据。纯数据，R2 可沿用状态名接真实服务。 |
| `apps/studio/src/components/workspace/workspace-proto-stage.component.tsx`（新增） | 八态的渲染与可点交互；占位作品用 CSS 渐变，不引用任何外部/版权图片。 |
| `apps/studio/src/pages/WorkspaceProtoPage.tsx`（新增） | 页面框架：顶部条、状态切换、视图切换（单图/对比/自由画布）、按需侧栏、固定底部输入区、走查任务。 |
| `apps/studio/src/lib/mock.ts` | `Module` 联合类型加 `workspace-proto`。 |
| `apps/studio/src/lib/navigation.ts` | 加 `WORKSPACE_PROTO_PAGE` 并纳入 `VALID_MODULES` 白名单；**不进 `SECTIONS`**（不占导航）。 |
| `apps/studio/src/App.tsx` | `lazy()` 懒加载原型页 + `module === "workspace-proto"` 渲染分支。 |

## 设计约束的落实

- **不接后端**：原型里没有 `invoke` / `fetch` / `submitJob`，不下单、不产生费用、不读本地文件。
- **不破坏现有**：新 module 只在白名单里，非法 `?module=` 仍回退历史页；首屏不加载原型 chunk。
- **不照搬参考站**：用云章品牌与现有 token，卡片/按钮/状态文案都是本项目自己的；
  4:3 图卡与底部渐变这类通用规律来自已核实观察，颜色与文案不复制。
- **可达性**：状态 chip、主操作、侧栏按钮都有 `aria-pressed` / `aria-label` / 焦点态；
  主按钮 44px，次级 ≥36px（沿用 R0/U07 规范）。
- **减少动效**：只有生成中态的 `animate-spin`（加载指示），其余静态。

## 验证（本轮实际跑过）

| 检查 | 结果 |
| --- | --- |
| `npx tsc -b` | **exit 0** |
| `npm run build` | **exit 0**，独立 chunk `WorkspaceProtoPage-*.js` 20.7KB，首屏不加载 |
| `npx oxlint`（全量） | **0 errors / 93 warnings**（与 R0 后一致，未新增） |
| R1 静态契约 10 条（临时脚本，验完删除） | 全过：八态定义/渲染/契约、三任务、无真实请求、不占导航、白名单、懒加载 |
| 命令/参数/文档链接检查 | 均与 R0 后一致 |

> **未做**：浏览器实机走查（需用户打开深链试用）、默认入口切换、R2 的真实服务接入。
> 原型是「给决策者看的可点击稿」，不是成品工作区。Rust 侧仍未 `cargo build`。

## R1 退出条件（待用户走查）

请按三个任务各走一遍：
1. **文生两张图**：空态 → 描述生成 → 生成中 → 候选图；
2. **用原图修改**：候选图 → 继续修改 → 生成中 → 版本；
3. **找模板继续创作**：空态 → 找个灵感 → 对比 → 导出。

走查要回答：默认结果视图对不对、侧栏该常驻还是按需、主操作位置顺不顺手。
确认后再进 R2（统一工作区 + GenerationService + 真实图片主线）。
