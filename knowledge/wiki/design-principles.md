# 谋篇设计原则（交互 · 能力 · 边界）

> 合并视图：EXPERIENCE（交互设计）+ FEATURES（功能清单）。结论在此，细节链回原文。
> [[source: raw/EXPERIENCE.md#L1]] [[source: raw/FEATURES.md#L1]]

## 对话与工作（核心交互约定）

- 一个 workspace 一条主会话，本地保存、刷新恢复。 [[source: raw/EXPERIENCE.md#L7]]
- Composer 回复期间保持可用：发送箭头原位变停止方块，跑完变回；停止保留草稿。
  [[source: raw/EXPERIENCE.md#L8]]
- Follow-up 进可见队列按序执行；停止回复只是**暂停**队列，不取消已委派任务；
  队列恢复靠「Send queued messages」。 [[source: raw/EXPERIENCE.md#L9]]
- 队列存在**打开的应用里**（不是服务器收件箱）：要保持应用开着直到发完；
  已委派任务才是持久的服务端工作。 [[source: raw/EXPERIENCE.md#L10]]
- 回看旧消息不强制滚到底；「回到最新」控件返回实时会话。 [[source: raw/EXPERIENCE.md#L11]]

> ⚠️ 冲突：EXPERIENCE 与 DEMO 对「停止行为」的表述口径不同——EXPERIENCE 说停止**暂停**队列
> （#L9），DEMO 说「有暂停队列时通过 Send queued messages 恢复」是同一件事的另一面，
> 但 DEMO #L57 还写了「无 held follow-ups 时新消息立即继续」的分支。两处以 EXPERIENCE 的
> 分类为准（暂停队列 ≠ 取消委派任务），分支细节看 DEMO 原文。
> [[source: raw/EXPERIENCE.md#L9]] [[source: raw/DEMO.md#L57]]

## 透明与控制

- 点头像看活动、评审与回执；状态栏显示当前工作或需要的输入。 [[source: raw/EXPERIENCE.md#L15]]
- 后台更新只显示「有意义的完成」或「请求输入」，链接到保存的任务、可关闭。 [[source: raw/EXPERIENCE.md#L16]]
- 结构化评审屏保留精确的收件人 / 动作 / 接受拒绝控件；读公开页不需要额外评审。
  [[source: raw/EXPERIENCE.md#L17]]
- Agent 的名字、语气、记忆在 Apps 里可编辑；目标、跟踪、产物在聊天外仍可用。
  [[source: raw/EXPERIENCE.md#L18]]

## 视觉语言

留白画布、灰/天蓝双气泡、大触控目标、圆角输入与导航胶囊、克制的产物框；
邮件 / 浏览器 / PDF 预览展示**真实工具结果**。头像与配色（沙、天蓝、丁香）沿用上游
OpenMuse 的水豚吉祥物与色觉偏好，未改动。细节与出处见原文。 [[source: raw/EXPERIENCE.md#L22]]

## 能力边界（已实现 vs 待扩展）

功能总表（Chat / Ideas / Goals / Browser / PDF / 产物 / 通知 / Connectors / OpenBot
九个域的「当前实现 | 待扩展」两列）**只在原文表里维护**，本页不复制表格内容。
[[source: raw/FEATURES.md#L5]] [[source: raw/FEATURES.md#L7]]

- Agent 核心跑在本地；线上模型/可选基建要单独配置与验证。 [[source: raw/FEATURES.md#L3]]
- 浏览器工具：持久 Chromium、公开页读取、快照、控制台接管、PDF 下载；
  自动化订票与按人 VM 编排仍是待扩展。 [[source: raw/FEATURES.md#L12]]
- PDF 任务：导入、翻页、填字段、存副本、分享；OCR/扫描件未支持。 [[source: raw/FEATURES.md#L13]]
- 通知：应用内持久收件箱；APNs/FCM 设备推送未接。 [[source: raw/FEATURES.md#L15]]

## 硬边界（没有的东西）

- 浏览器只做公开网页访问；**没有 Linux 终端、没有文件系统工作区**——
  Docker 工作区在 2026-10-10 功能裁剪中移除。 [[source: raw/EXPERIENCE.md#L26]] [[source: raw/FEATURES.md#L19]]
- Docker 不变量的现状：只剩 stdio MCP 传输这一条承载（见资源页 wiki）。 [[source: raw/FEATURES.md#L19]]
- 模型推理与 Google 账号需要凭据，缺省不可用。 [[source: raw/EXPERIENCE.md#L26]]

## 计划不是承诺

原文明确：计划中的扩展**不是当前支持**的声明；实现与验证细节在 VERIFICATION.md，
优先级在 ROADMAP。 [[source: raw/FEATURES.md#L21]]
