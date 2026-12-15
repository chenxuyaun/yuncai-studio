# 创作流程（创作域操作知识）

> 综合自 DEMO 与 SCENE-STUDIO 的流程知识。本页只导航与综合；
> 命令、参数、时间轴等细节链接回原文，不复制。 [[source: raw/DEMO.md#L1]] [[source: raw/SCENE-STUDIO.md#L1]]

## 演示录制流程（demo 录制）

录演示前必须知道：现有录制来自上游 OpenMuse（2026-09-16），品牌是上游的 `OpenMuse 🪁`，
**不能当成谋篇自己的 demo 展示**，展示前要按本文流程重录。
[[source: raw/DEMO.md#L3]] [[source: raw/README.md#L5]]

- 复现环境：仓库根 `pnpm install --frozen-lockfile` 起 demo（AI Mock + 8788 API + 8791 浏览器 worker），
  完整命令与端口细节见原文。 [[source: raw/DEMO.md#L63]] [[source: raw/DEMO.md#L71]]
- 桌面故事话术与分镜脚本（学校郊游邮件 → 水族馆研究）的完整时间轴见原文表格。
  [[source: raw/DEMO.md#L39]] [[source: raw/DEMO.md#L41]]
- 录制规范：iPhone 用 `xcrun simctl io booted recordVideo`，Web 用 production export + 本地静态服务，
  分辨率与发布前检查清单见原文。 [[source: raw/DEMO.md#L93]] [[source: raw/DEMO.md#L102]] [[source: raw/DEMO.md#L104]]
- 模型节奏参数（`DEMO_MODEL_FIRST_BYTE_DELAY_MS` 等）与演示令牌边界（本地公开、非部署凭据）见原文。
  [[source: raw/DEMO.md#L89]]

## 场景工坊生成流程（一句话 → 3D 小镇）

流程：一句话 → 模型写 SceneSpec（zod 校验的数据，**不写代码**）→ 浏览器渲染器 → 画面/PNG/JSON。
[[source: raw/SCENE-STUDIO.md#L3]] [[source: raw/SCENE-STUDIO.md#L6]]

- 文件地图（契约 / 组件目录 / 流场 / 编辑操作 / 服务 / 屏幕等 13 个文件各自是什么）见原文表。
  [[source: raw/SCENE-STUDIO.md#L18]]
- 生成链路：`POST /api/scenes/generate` 起后台任务，seed 由服务端按任务 id 决定并要求模型原样写回
  （模型换种子会被换回来）；预设 `defaultSceneSpec()` 不花额度。 [[source: raw/SCENE-STUDIO.md#L51]] [[source: raw/SCENE-STUDIO.md#L52]]
- 验收命令（单测 + 三个里程碑的真浏览器脚本）见原文代码块。 [[source: raw/SCENE-STUDIO.md#L55]] [[source: raw/SCENE-STUDIO.md#L62]]

## 线上生成的两个坑（2026-10-09 实测）

- 兜底推理模型（`deepseek-v4-pro-0813`）输出额度大半耗在 reasoning tokens，JSON 会被截断——
  所以读 spec 用宽容解析而不是 `JSON.parse`，收 25 组件小镇好过生成失败。 [[source: raw/SCENE-STUDIO.md#L70]] [[source: raw/SCENE-STUDIO.md#L72]]
- 网关配额打满后报 `quota exceeded`，如实显示即可，别当代码 bug。 [[source: raw/SCENE-STUDIO.md#L77]]

## 交互红线（录 demo / 走查时注意）

发送/停止是同一个控件位（Send ↔ Stop reply），打断保留草稿；无挂起 follow-up 时新消息立即继续。
细节与自测步骤见原文。 [[source: raw/DEMO.md#L55]] [[source: raw/DEMO.md#L57]] [[source: raw/DEMO.md#L59]]
