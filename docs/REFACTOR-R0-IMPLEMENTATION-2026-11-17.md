# R0 实施记录：先修操作阻断（2026-11-17）

对应 [REFACTOR-IMAGE-WORKFLOW-2026-11-17.md](REFACTOR-IMAGE-WORKFLOW-2026-11-17.md) 第 9 节「第一张工作单」的
R0/①：引用显示与提交一致、切页保留草稿、窄屏详情可达、按钮和键盘操作。

## 改动（6 个文件，均为前端；业务后端 0 改动）

| 编号 | 文件 | 实现 |
| --- | --- | --- |
| U01 | `apps/studio/src/hooks/use-studio-turns.hook.ts` | 新增纯函数 `resolveEffectiveRef(draftRef, canvasPick, base)`，**唯一**实现引用优先级。`effectiveRef`（给界面）和 `submit` 的 `source`（给 payload）都调它。 |
| U01 | `apps/studio/src/pages/StudioPage.tsx` | 删掉页面里自己另算的三级 `effectiveRef`，改用 `studio.effectiveRef`；把 `canvasPick` 传进 hook。 |
| U02 | `apps/studio/src/lib/studio-draft.ts`（新增） | 草稿（prompt / params / draftRef）按画布名存 localStorage；纯函数 + 可注入 storage；坏数据逐字段回退默认值；只存路径不存图片内容。 |
| U02 | `apps/studio/src/hooks/use-studio-turns.hook.ts` | 挂载按画布恢复草稿，变更即写；`ready` 之前不读不写，避免默认画布键覆盖真实画布。三个 setter 签名不变。 |
| U05 | `apps/studio/src/components/history/history-detail.component.tsx` | 内容抽成 `HistoryDetailContent`；宽屏保留 `xl:flex` 侧栏；新增 `HistoryDetailDialog`（shadcn Dialog）供窄屏用，两处共用同一组操作。 |
| U05 | `apps/studio/src/pages/HistoryPage.tsx` | 用 `matchMedia("(min-width: 1280px)")` 判断宽窄；窄屏点记录弹 Dialog（多选时不弹）；Dialog 的 `open` 由 `!isWide` 派生，不用 effect 关。顺带修 `getAppInfo()` 返回 `AppInfo \| null` 的既存类型错误（`info?.historyWarning`）。 |
| U07 | `apps/studio/src/components/studio/studio-composer.component.tsx` | 出图按钮 24px → **44px**、字号 11→14px、加 `focus-visible` 焦点环与 `aria-label`；引图/提示词/harness 20px → **36px** 触控区、10→12px；费用文案 10→12px；输入框 12→14px。Ctrl+Enter 与全部现有回调保留。 |

## 为什么这样改

- **U01 的根因**不是"显示新基准、提交旧基准"（`snap.base` 就是 `studio.base`），
  而是**画布选中被显示为引用、提交时却被忽略**。修法不是同步两个值，而是让展示与提交
  **调用同一个纯函数**，从结构上消除分裂。见 [证据核对](REFACTOR-IMAGE-WORKFLOW-EVIDENCE-2026-11-17.md)。
- **U02** 用 localStorage 而非 Rust 落盘：草稿是输入态，浏览器预览也要能恢复；
  轮次/任务仍由 `studioJobTracker` 落盘，两者职责不混。按画布隔离避免 A 的草稿串到 B。
- **U05** 只写一遍内容，宽窄两处呈现，避免行为慢慢分叉。多选模式不弹窗，不打断批量操作。
- **U07** 保留「交给 harness」入口但降为 36px 次级操作，主按钮独占 44px 视觉焦点。

## 验证（本轮实际跑过）

| 检查 | 结果 |
| --- | --- |
| `npx tsc -b` | **exit 0**（基线那条 `info is possibly null` 一并修掉） |
| `npx oxlint`（全量） | **0 errors**；warnings 95 → 93（修掉 `set-state-in-effect`、`exhaustive-deps` 各 1，未新增） |
| `npm run build`（tsc -b + vite build） | **exit 0**，2396 模块，2.28s；仅有既存的 Vite `__dirname` 与 chunk >500kB 提示 |
| R0 静态契约核对（临时脚本，验完删除） | 14 条断言全过：引用优先级 6 例、`resolveEffectiveRef` 唯一实现、展示/提交同源、草稿键隔离/坏数据回退/只存路径 |
| `node scripts/check-commands.mjs` | 前端 109 / 后端 114 全注册，exit 0 |
| `node scripts/check-new-command-params.mjs` | 6 条参数契约一致 |
| `pwsh -File scripts/check-doc-links.ps1` | 43 文件全有效，exit 0 |
| 受保护文件 | `regression.mjs`、`api-resources.ts` 均 clean |

> 说明：这是本会话自 18 轮审查以来**首次运行前端构建**。之前那些 Rust 改动
> （`lib.rs`/`video_tools.rs`/`provider_mode.rs` 等）**仍未 `cargo build`**，不在本次验证范围。
> 本轮也没有运行 `npm run verify`（浏览器 E2E）或真实桌面端走查，窄屏 Dialog 的实机表现
> 需用户试用确认。

## 未做（按方案属于后续批次）

R1 八种交互状态原型、R2 统一工作区/GenerationService、R3 灵感与作品接入、
R4 稳定 ProjectId 与迁移、R5 实机验收 —— 均**未开始**。本轮只交付 R0 的四项操作阻断修复。
