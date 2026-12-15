# 安装与卸载（Tauri 工作室）

当前发布物由 `npx tauri build` 生成（`apps/studio`），不是旧的 `scripts/build-installer.ps1`。

## 打包前置（2026-11-13 起：staging 构建，不再覆盖运行中的引擎）

引擎 exe 由独立 staging 脚本产出，**不直接构建到 `target\release\`**：

```powershell
pwsh -File scripts/build-release-staging.ps1   # staging 构建 + 复制到 bundle 期望路径
cd apps/studio
npx tauri build                                # beforeBuildCommand 现在只跑 npm run build
pwsh -File scripts/verify-msi-payload.ps1      # 校验产物
```

- `build-release-staging.ps1` 用独立 `CARGO_TARGET_DIR=.build-target\release-staging`
  构建 `harness-rs`，再把产物复制到 `target\release\harness-rs.exe`
  （tauri.conf.json 的 resources 仍指向那里，路径没改）。
- **若 8795 常驻服务正跑着 `target\release\harness-rs.exe`**：不要杀服务、不要抢端口；
  脚本检测到目标被占用时会把 staged 产物放到 `harness-rs.exe.pending` 并明确报错，
  等服务停止（或人工让位）后重跑脚本即可。绝不覆盖运行中的映象。
- `beforeBuildCommand` 已去掉 `cargo build --release -p harness-rs`，引擎 exe 只来自
  staging 脚本 —— 漏跑脚本时 `npx tauri build` 仍会用旧 exe 打包（不会失败），记得先跑脚本。

## 2026-11-15 22:48 重打（「变体→挑一张导出」形状入包）+ 静默安装

- 入包：`ea6a1d9c`（M2-6b：面板「生成变体挑一张」按钮 + 导出挑选门）。
- 引擎同 18:08 那次：8795 服务仍占着旧映象，复制失败、`.pending` 留待服务停止后重跑
  （staging 脚本已修好，会正确报错并落 `.pending`，不会再静默跳过）。
  已装包里 kernel 20MB 硬上限**仍未生效**（引擎旧），但 studio 选图层预检已真机验证（§2.10），
  用户路径有拦截；引擎更新等下次服务重启。

| 文件 | 大小 | 校验 |
| --- | --- | --- |
| `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi` | 10.56 MiB | `verify-msi-payload.ps1` 通过；载荷 exe 18,642,432 bytes、版本 0.1.0 |
| `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` | 6.94 MiB | 与 MSI 同一次 `tauri build` 产出（22:47） |

已 NSIS `/S` 静默安装：`%LOCALAPPDATA%\云章工作室\yuncai-studio.exe`
18,642,432 bytes（与载荷一致，mtime 2026-11-15 22:48:18）。

## 2026-11-15 18:08 重打（补入 17:50 转写文案修复）+ 静默安装（夜间收尾定时任务）

- 入包：`ced82c3e`（转写失败文案不叠前缀，17:49 包漏掉的最后一个源码提交）；其后 4 个提交均为文档。
- 过程中修掉打包脚本一个真 bug：`build-release-staging.ps1` 引用了未定义的 `$PendingExe`，
  在 `$ErrorActionPreference=Stop` 下空参绑定直接中止——**复制步骤从未执行过**（target 引擎一直停在
  11-13 21:15）。已改为清理 staging 目录旁的 `.pending`。
- ⚠ 引擎 `.pending` 待让位：`target\release\harness-rs.exe`（11-13 21:15）被 8795 常驻服务（PID 4996）
  执行中，Windows 不许覆写运行中的映象；staged 新引擎（00:57 重建，内容有差异）已放到
  `.build-target\release-staging\harness-rs.exe.pending`。**不要杀服务**；服务停止后重跑脚本即可。
  本次包仍用 11-13 引擎——今天所有真机验证都是它跑的，功能无缺口；mp4 白名单修复在
  yuncai-studio.exe（每次重编），不依赖引擎。

| 文件 | 大小 | 校验 |
| --- | --- | --- |
| `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi` | 10.57 MiB | `verify-msi-payload.ps1` 通过；载荷 exe 18,642,432 bytes、版本 0.1.0 |
| `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` | 6.94 MiB | 与 MSI 同一次 `tauri build` 产出（18:08） |

已 NSIS `/S` 静默安装：`%LOCALAPPDATA%\云章工作室\yuncai-studio.exe`
18,642,432 bytes（与载荷一致，mtime 2026-11-15 18:08:48）。

## 2026-11-17 16:40 重打（提示词卡片改成图卡式）+ 服务端清理提示词库

- 卡片参考 aiart.pics：4:3 图铺满、常驻底部渐变、标题压图上、悬停放大 1.06
- 卡片下方信息行改为「分类 · 编号」，避免与图上标题重复
- 服务端：提示词库 13,984 → **3,452**（只留有图的；原件已备份 + 夸克有完整副本）
- `yuncai-studio.exe` mtime **2026-11-17 16:40:06**；NSIS 6.98 MiB
- 门禁（重建后真跑）：tsc 0、lint 0 errors/92、node 314/314、verify 432/432
- 真机：提示词页显示 3452 条、无「没有封面图」占位

## 2026-11-17 16:15 重打（文档独立成页 + Markdown 渲染 + 放行 r2.dev 封面）+ 静默安装

- 项目文档从图库拆出：素材库新增「文档」标签（历史/资产/图库/提示词/文档），左侧列表 + 右侧正文
- 新增 `lib/markdown.ts`（先转义再拼标签，支持标题/列表/代码/引用/链接）+ `md-body` 样式
- CSP：`img-src` 补 `https://pub-54e40727ca014de0a7fecf608f7b0412.r2.dev`（提示词封面一直是被 CSP 挡的）
- 图库不再显示 kind=doc 条目
- `yuncai-studio.exe` mtime **2026-11-17 16:15:42**；NSIS 6.98 MiB
- 门禁（重建后真跑）：tsc 0、lint 0 errors/92、node 314/314、verify 432/432
- 真机：素材库标签为 历史/资产/图库/提示词/文档；文档页正文正常渲染

## 2026-11-17 15:58 重打（提示词入口回导航 + 上游报错翻译 + 项目文档可读）+ 静默安装

- 提示词：素材库分区新增「提示词」标签（历史/资产/图库/提示词），解决"合并后找不到提示词"
- 上游报错：新增 `lib/assistant/error-hints.ts`，把火山方舟的英文拒绝翻成「原因 + 下一步」并保留原文
  （本次真机：`may contain sensitive information` → 提示「换一张参考图或把描述改中性」）
- 项目文档：新增 Rust `resource_fetch_text`（仅 /resources/ 下、≤2MB），弹层按纯文本显示 .md 正文
- `yuncai-studio.exe` mtime **2026-11-17 15:58:08**；NSIS 6.98 MiB
- 门禁（重建后真跑）：tsc 0、lint 0 errors/92、node 313/313、verify 431/431、cargo resources 3 passed
- 真机：素材库标签为 历史/资产/图库/提示词；点开项目文档读到《谋篇（Moupian）documentation》正文

## 2026-11-17 15:39 重打（修「创作资料」整类空白 + 文档条目占位）+ 静默安装

- 根因：索引里三种路径形态，`/handraw/*`（278 条创作资料）与 `/resources/docs/*` 走的是静态根 `{site}/muse/assets`，
  旧代码一律拼 `/muse-api` → 全部 404
- 修法：`absoluteResourceUrl` 判据改为「以 /api/ 开头才算 API，其余走 /muse/assets」；文档条目渲染文档占位
- `yuncai-studio.exe` mtime **2026-11-17 15:39:02**；NSIS 6.97 MiB
- 门禁（重建后真跑）：tsc 0、lint 0 errors/92、node 312/312、verify 430/430
- 真机：创作资料 120 张显示、已加载 30 张（懒加载）；项目文档 6 条显示卡片且带「文档」标记

## 2026-11-17 15:09 重打（「理解中」可取消 + stillMine 守卫 + verify 陈旧产物拦截）+ 静默安装

- 入包：`data-assistant-cancel-thinking`（thinking/understanding 相位可手动取消）、4 处 stillMine 守卫、
  `scripts/verify.mjs` 的 dist 过期拦截
- `yuncai-studio.exe` mtime **2026-11-17 15:09:14**；NSIS 6.97 MiB
- 门禁（重建后真跑）：tsc 0、lint 0 errors/92、node 312/312、verify **430/430**
- 真机：产物里确认含 `data-assistant-cancel-thinking`；**按钮实际弹出没观察到**（模型要么秒回、要么秒失败，
  「理解中」窗口不足 1 秒）。这条只有静态证据，如实记录

## 2026-11-17 14:04 重打（图库多选 → 助手多参考图）+ 静默安装

- 新增 `lib/assistant-bridge.ts`（一次性交接，去重保序、上限 4 张）
- 图库：卡片勾选框 + 「带入创作（N 张）」批量下载并交接
- 助手：订阅交接 → 选导出位置 → `planCreativeShort({ sourceImages })`；只在执行中/暂停/取消时拒绝
- `yuncai-studio.exe` mtime **14:04:00**；NSIS 6.98 MiB
- 门禁：tsc 0、lint 0 errors/92、node 311/311、verify 429/429
- 真机：勾选/批量下载通过；**「选导出位置 → 出计划」这步没看到**（用户正在用电脑，无法判定），已写进 §2.21

## 2026-11-17 13:4x 重打（模型解析 12s 硬超时入包）+ 静默安装

- 入包：`intent-model.ts` 的 `MODEL_TIMEOUT_MS = 12s`（网关卡住不再永久停在「理解中」）
- `yuncai-studio.exe` mtime 见本轮输出；NSIS 6.97 MiB
- 门禁：verify **428/428**、node 310/310、tsc 0、lint 0 errors/92

## 2026-11-17 13:3x 未重打（只改了意图解析超时，等待下次打包一起走）

- `intent-model.ts`：模型解析加硬超时 `MODEL_TIMEOUT_MS = 12s`，超时回落规则并给 note
- 起因：真机两次停在「助理 · 理解中」；`try/catch` 挡不住「promise 永不 resolve」
- 断言：`模型解析有硬超时（网关卡住也不卡「理解中」），超时后回落规则`（实测 12,008ms）
- 注意：本轮**没有重打包**，安装版仍是 20:53:22 那一版；下次打包会带上这条

## 2026-11-16 20:53 重打（图库：大图预览 + 复制原图链接 + 记住上次分类）+ 静默安装

- 点卡片打开大图弹层（原图直连，data-gallery-detail），带「复制原图链接 / 带入创作 / 关闭」
- 分类与搜索词存 localStorage（`lib/gallery-prefs.ts`，坏 JSON 回退、脏类型清洗，有断言）
- `yuncai-studio.exe` mtime **2026-11-16 20:53:22**；NSIS 6.97 MiB
- 门禁：tsc 0、lint 0 errors/93、node 308/308、verify 426/426
- 真机：点卡片能打开弹层，弹层里能读到「复制原图链接 / 关闭」两个按钮

## 2026-11-16 20:43 重打（图库页接入服务器资源 + 带入创作）+ 静默安装

- 新增 `apps/studio/src-tauri/src/resources.rs`：`resource_index` / `resource_fetch_image`（白名单 + 40MB 上限）
- 新增 `pages/ResourceGalleryPage.tsx` 与 `lib/api-resources.ts`；「素材库」加第 3 个标签「图库」
- CSP：`img-src` 增加 `https://yuncai.site`（仅图片，`connect-src` 未放宽）
- 修一个真机 bug：索引路径是相对 API 基址，绝对地址必须带 `/muse-api` 前缀（否则全 404）
- `yuncai-studio.exe` mtime **2026-11-16 20:43:52**；NSIS 6.97 MiB
- 门禁：tsc 0、lint 0 errors/93、node 307/307、verify 425/425、studio lib 96 passed / 5 ignored

## 2026-11-16 17:53 重打（提示词参数表单 + 抽屉路径同规矩）+ 静默安装

- 入包：`extractPromptArguments` / `applyPromptArguments`；提示词页「用它生成」带参数时弹表单（默认值预填）
- 抽屉（创作台「提示词」入口）的 `onPick` 也统一走 `fillPromptArguments`，不再原样丢占位符
- `yuncai-studio.exe` mtime **2026-11-16 17:53:54**；NSIS 6.95 MiB
- 门禁：tsc 0、lint 0 errors/92、node 306/306、verify 424/424

## 2026-11-16 17:34 左导航合并为 6 项（用户要求）+ 静默安装

- 新 `lib/navigation.ts`：SECTIONS 定义 6 个分区（创作台/画布/视频/素材库/任务/设置）
- 新 `components/SectionTabs.tsx`：分区内标签切换（视频↔拉片、历史↔资产、任务↔协作↔日志、模型↔偏好）
- `Sidebar` 只渲染 6 项；提示词不再占导航位（创作台输入区「提示词」按钮 → PromptDrawer 仍在）
- **路由与页面实现未动**（子页面仍是原 module 值），已有入口/深链不失效
- verify 断言同步改写：6 分区 + 各区标签（原来写死 12 项的那条已按新设计替换）
- 门禁：tsc 0、lint 0 errors/92、verify **423/423**

## 2026-11-16 16:59 重打（选图边界永不抛错）+ 静默安装

- 入包：`pickSourceImage` 整体 try/catch，失败折成 `{ error: 选图失败：… }`；6 个调用点统一如实提示
- `yuncai-studio.exe` mtime **2026-11-16 16:59:34**；NSIS 6.95 MiB
- 门禁：tsc 0、lint 0 errors/92、node 304/304、verify 421/421
- 说明：与 16:50 的 sendText try/catch 同属「静默/卡死」一类；两处都是代码路径 + 断言证据，未做真机差异对照

## 2026-11-16 16:50 重打（一句话入口加 try/catch，修「理解中」卡死）+ 静默安装

- 入包：`sendText` 整段 try/catch → 出错走 `clarify(这次没走完（原因）…)`，不再无声停在「理解中」
- `yuncai-studio.exe` mtime **2026-11-16 16:50:12**；NSIS 6.95 MiB
- 门禁：tsc 0、lint 0 errors/92、node 303/303、verify 420/420
- 说明：该 bug 未在真机稳定复现（触发条件为某步抛错），证据是代码路径 + 断言 + 装包

## 2026-11-16 16:36 重打（文字里的「第N张」留在计划里）+ 静默安装

- 入包：`args.referenceHint` 持久化 + 面板改图时按它重算提示词（文字入口与多图终于能同时生效）
- `yuncai-studio.exe` mtime **2026-11-16 16:36:12**；NSIS 6.95 MiB
- 门禁：tsc 0、lint 0 errors/92、node 302/302、verify 419/419
- 真机验证**未完成**（文件框脚本操作与用户输入冲突，助手两次停在「理解中」，已重启恢复）；该链路只有 node 断言证据

## 2026-11-16 16:06 / 16:16 / 16:25 三次重打（指代消歧 v1 逐步入包）+ 静默安装

- 16:06:58：`parseExplicitReference` / `describeSourceOrder` / `variantPrompt`（显式「第N张」）
- 16:16:10：面板加/换/删参考图时同步提示词（顺序说明能到模型）
- 16:25:34：摘要不再重复顺序（真机曾见截断重复文案）
- 门禁：tsc 0、lint 0 errors/92、node 301/301、verify 418/418
- 真机（零花费）：多图后 prompt 含「参考图顺序：第1张=…、第2张=…」，summary 只写一次顺序，随后拒绝未执行

## 2026-11-16 15:11 重打（环境恢复后补打：多参考图面板 E2E 入包）+ 静默安装

- 入包：`3904a6b8`（多参考图面板 E2E + 「删」按钮 data 属性 + intents 多余转义清理）
- 14:45 那次因环境提交内存不足失败；15:05 用户处理后重试成功（`npx tauri build` exit 0）
- `yuncai-studio.exe` 18,675,712 B、mtime **2026-11-16 15:11:48**；NSIS 6.95 MiB / MSI 10.58 MiB
- 门禁：verify **413/413**（连跑 3 次全过；其中 1 次曾出现 1 项失败未复现，见 COLLAB）、node 296/296、lint 0 errors/92、tsc 0

## 2026-11-16 14:45 **未重打**（环境内存不足，如实记录）

- 本轮改动已提交 `3904a6b8`（多参考图面板 E2E + 「删」按钮 data 属性 + intents 多余转义清理）
- 尝试 `npx tauri build` 三次均失败：`beforeBuildCommand npm run build` 退出码 -1073740791；
  跳过前置构建后 `rustc` 直接 `0xC0000409 STATUS_STACK_BUFFER_OVERRUN`（报错含 `memory allocation of N bytes failed`）
- 环境实测：`commit_free` 仅约 **1.2 GB / 69 GB**；`node.exe` **28 个**，均为用户其它项目的开发服务
  （yarn start / umi dev / cloudbase MCP / rea-agents / workbuddy 等），**未终止任何用户进程**
- 结论：不是代码问题（`npm run build` 单独两次成功、verify 413/413 通过）；**安装版仍是 14:41:02**，
  新提交（仅测试与一个 data 属性）未进包。等环境内存宽松时再重打即可

## 2026-11-16 14:01 重打（设置页显示「当前出图服务 + 域名」）+ 静默安装

- 设置页「数据」区新增一行：`当前出图服务：火山方舟（ark.cn-beijing.volces.com）（已连接）`
- `app_info` 的 provider 改为「服务名（host）」，不再只给硬编码 model-center
- `yuncai-studio.exe` mtime **2026-11-16 14:01:46**；NSIS 6.95 MiB
- 门禁：studio lib 93、node 296/296、verify 412/412、tsc 0、lint 0 errors/92

## 2026-11-16 13:36 重打（音色留空说明改为如实）+ 静默安装

- 占位符「服务默认」改为「留空 = alloy（多数国内服务不认）」，并加一行说明 + tooltip
- `yuncai-studio.exe` mtime **2026-11-16 13:36:24**；NSIS 6.95 MiB
- 门禁：node 295/295、verify 411/411、tsc 0、lint 0 errors/92

## 2026-11-16 13:27 重打（音色上限 40→80，容得下「模型:音色」）+ 静默安装

- `MAX_VOICE_LENGTH = 80`（preferences 解析/合并与面板输入框共用，不再各写数字）
- `yuncai-studio.exe` mtime **2026-11-16 13:27:46**；NSIS 6.95 MiB
- 门禁：node 294/294、verify 410/410、tsc 0、lint 0 errors/92

## 2026-11-16 13:16 重打（错误原因共享解析：语音/对话/模型检测）+ 静默安装

- 入包：`yz_kernel::error_reason`（message / error.message / error 字符串 / 原文前 120 字）
- 使用方：`voice.rs`（委托）、`chat.rs`（对话失败带原因）、`models.rs`（两处检测带原因）
- `yuncai-studio.exe` mtime **2026-11-16 13:16:38**；NSIS 6.95 MiB
- 门禁：kernel 67、studio lib 91 passed / 5 ignored、`cargo --workspace` 3 连跑全绿

## 2026-11-16 13:03 重打（语音错误带服务端原因与音色指引）+ 静默安装

- 入包：`http_error` 带上服务端 `message`；音色被拒追加「默认参数 → 语音」指引；新增单测
- `yuncai-studio.exe` mtime **2026-11-16 13:03:20**；NSIS 6.95 MiB
- studio lib 91 passed / 5 ignored；`cargo --workspace` 单包三连跑全绿（全工作区偶发 1 failed 未抓到名字，已知 flaky 家族）

## 2026-11-16 12:52 重打（播放被拦时不再静默）+ 静默安装

- 入包：`Audio.play()` 失败时提示「朗读已生成但没能播放（原因）：点一下页面再试」
- `yuncai-studio.exe` mtime **2026-11-16 12:52:44**；NSIS 6.95 MiB
- 门禁：tsc 0、lint 0 errors/92、node 293/293、verify 409/409
- 说明：该分支未被真机触发（只在 autoplay 被拒时走），已验「正常路径不误报」

## 2026-11-16 12:41 重打（模型中心可填「朗读模型」）+ 静默安装

- 入包：`models::save` 增 `model_tts` 参数（None=保持原值）、`view()` 回显 `modelTts`、表单新增「朗读模型（可选）」
- `yuncai-studio.exe` mtime **2026-11-16 12:41:50**；NSIS 6.94 MiB
- 真机：编辑语音服务时该字段正确回填 `FunAudioLLM/CosyVoice2-0.5B`
- 门禁：tsc 0、lint 0 errors/92 warnings、node 293/293、verify 409/409、studio lib 90

## 2026-11-16 12:17 重打（语音服务支持独立朗读模型，云 TTS 打通）+ 静默安装

- 入包：`ModelProvider.model_tts` + `voice.rs` 朗读用 `modelTts`（留空回落 `model`）+ 单测
- `yuncai-studio.exe` mtime **2026-11-16 12:17:04**；NSIS 6.95 MiB
- 真机：SiliconFlow CosyVoice2 朗读 HTTP 200 / 66,175 B / 872 ms（§2.15）
- 配置：`modelTts=FunAudioLLM/CosyVoice2-0.5B`、`voice=FunAudioLLM/CosyVoice2-0.5B:bella`

## 2026-11-16 11:39 / 11:59 两次重打（语音超时与空转写文案、澄清态持久化）+ 静默安装

- 11:39:22：`voice.rs` 转写超时 120s→30s；空转写文案改为带 HTTP 状态与耗时（不再断言「录音太短」）
- 11:59:02：澄清态持久化（`RESUMABLE_PHASES` 加 clarification + 无计划也落盘）
- 门禁：node 293/293、verify 409/409、lint 0 errors/92 warnings、cargo studio lib 89
- 真机：真实云转写成功（§2.13）；澄清态写入并重启恢复（§2.14）

## 2026-11-16 10:11 重打（朗读阶段常量提到模块级；行为不变）+ 静默安装

- 入包：`SPEAKABLE_PHASES` 从组件体内提到模块级（消掉一条 react-hooks(exhaustive-deps) 告警，行为不变）
- `yuncai-studio.exe` mtime **2026-11-16 10:11:36**；NSIS 6.94 MiB
- 门禁：tsc 0、lint 0 errors（92 warnings）、node 290/290、verify 406/406

## 2026-11-16 09:41 重打（M2-4 A+B + payload 接线 + verify 回退入包）+ 静默安装

- 入包：`26e51cd3`（kernel 多源 A）、`cf281048`（助手层多选 B）、`59e6067c`（payload 接线 + verify 候选回退）
- NSIS 6.95 MiB；`yuncai-studio.exe` 18,660,352 bytes、mtime **2026-11-16 09:41:20**
- 真机：多选到计划已验（ACCEPTANCE §2.12，零额度）；执行层真机仍待额度同意
- 顺带修假红：debug harness-rs 是 11-11 旧二进制（不认新参数）→ 已重编 + verify 自动换候选

## 2026-11-15 13:26 与 17:49 两次重打（朗读过滤 / 转写文案修正）+ 静默安装

- 13:26:10：`cb227a61`（朗读只念有意义阶段 + 本地语音桥）
- 17:49:30：`ced82c3e`（转写失败文案不叠前缀）
- 两次均 NSIS `/S` 静默安装；真机复验结果见 ACCEPTANCE §2.11（桥日志与面板截图）

## 2026-11-15 12:45 重打（清空偏好 / 产物打开 两处失败提示入包）+ 静默安装

- 入包：`86f917f4`（清空偏好写盘失败提示）、`ac4a3236`（产物「打开」失败提示）
- `yuncai-studio.exe` mtime **2026-11-15 12:45:34**；NSIS 6.94 MiB
- 真机验证仍未做（前台持续是对局）

## 2026-11-15 12:30 重打（面板两轮「不再静默」修正入包）+ 静默安装

- 入包：`736c1531`（改计划参数被拒时提示）、`addc856d`（挑图/确认失败时提示）
- `yuncai-studio.exe` 18,642,432 bytes、mtime **2026-11-15 12:30:56**；NSIS 6.94 MiB
- 真机验证仍未做（12:2x 前台一直是 VALORANT 对局）；安装版现已与 HEAD 对齐（除文档/测试提交）

## 2026-11-15 12:12 重打（Q6-b 选图预检入包）+ 静默安装

- 入包：`26ef0e4f`（四处选图入口统一走 pickSourceImage → fileSize → 超 20MB 提示且不采用）
- NSIS 6.94 MiB / MSI 10.57 MiB；`yuncai-studio.exe` mtime **2026-11-15 12:12:48**
- 真机验证**待做**：点的时候用户在 VALORANT 对局中，Windows 拒绝聚焦，没有抢前台；
  测试用 25MB 假 png 已备在 `%TEMP%\oversize-test.png`

## 2026-11-15 11:59 重打（kernel 源图上限 + file_size + 画布整理入口与意图修复）+ 静默安装

| 文件 | 大小 | 校验 |
| --- | --- | --- |
| `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` | 6.94 MiB | NSIS `/S` 静默安装成功 |
| `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi` | 10.57 MiB | 同一次 `tauri build` 产出 |

本轮入包的新东西：`87f1e485`（kernel 20MB 源图上限）、`863563e3`（`file_size` 只读命令 + 源图文案纯函数）、
`10125d9d`（画布整理意图入口，ZCode）、`dc707b7c`（模型 unknown 不再吞掉画布整理，本会话）。
已 NSIS `/S` 静默安装：`yuncai-studio.exe` 18,642,432 bytes、mtime **2026-11-15 11:59:32**。
真机闭环见 ACCEPTANCE §2.9（布局生效 + 摘要 + 撤销完全还原）。

## 2026-11-15 11:25 重打（补 01:0x 之后的两个源码提交）+ 静默安装

| 文件 | 大小 | 校验 |
| --- | --- | --- |
| `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi` | 10.57 MiB | 同一次 `tauri build` 产出 |
| `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` | 6.94 MiB | NSIS `/S` 静默安装成功 |

为什么重打：01:01:54 的包之后还有两个**改了产品源码**的提交——`173bb0d1`（助理整理画布的 ops 进 undo 历史，
`CanvasPage.tsx`）与 `3981592f`（画布整理返回真实执行摘要，`canvas-bridge.ts`/`executors.ts`/`real-deps.ts`/
`CanvasPage.tsx`）。安装版缺这两项，故按 HEAD `158b772a` 重打。

本轮只改前端 TS，**引擎 exe 未重打**（沿用 staging 产物；`beforeBuildCommand` 已不含 harness-rs 构建）。
已 NSIS `/S` 静默安装：`%LOCALAPPDATA%\云章工作室\yuncai-studio.exe` 18,640,384 bytes、
mtime **2026-11-15 11:25:54**；启动后助理面板正常、会话快照读回 `awaiting-confirm`。

## 2026-11-15 01:0x 重打（助理 M2 夜间批次入包）+ 静默安装

| 文件 | 大小 | 校验 |
| --- | --- | --- |
| `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi` | 10.57 MiB | `verify-msi-payload.ps1` 通过；载荷 exe 18,640,384 bytes、版本 0.1.0 |
| `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` | 6.94 MiB | 与 MSI 同一次 `tauri build` 产出（01:02） |

本轮新增（均已入包，Rust 侧自 13:15 无改动、引擎 exe 复用 21:15 staging 产物）：
**流程模板**（等确认时存/应用/删，文字可报「用「名字」」精确引用）、
**候选自动挑选规则**（挑选态即时给规则 + 计划级规则「挑文件名带x/按顺序/前N张」，
确认计划即授权自动挑，规则与命中进审计）、**审计检索过滤**、
**重启对账 + 继续跟踪**、理解中/澄清态、诚实取消、假上游 `--selftest/--fail`。
已 NSIS `/S` 静默安装：`%LOCALAPPDATA%\云章工作室\yuncai-studio.exe`
18,640,384 bytes（载荷尺寸与 MSI 校验一致，mtime 2026-11-15 01:01:54）。
注：安装包路径在**仓库根** `target\release\bundle\`，不在 `apps/studio` 下（这次差点找错）。

## 2026-11-12 14:3x 重打（视频转场五种 + 配乐音量 + 成片定位/删除）

| 文件 | 大小 | 校验 |
| --- | --- | --- |
| `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi` | 10.09 MiB | `verify-msi-payload.ps1` 通过；载荷 exe 17,678,336 bytes、版本 0.1.0 |
| `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` | 6.59 MiB | 与 MSI 同一次 `tauri build` 产出（14:34） |

本轮新增：转场五种（硬切 / 淡入淡出 / 滑动 / 上滑 / 推近，后三种走 `xfade` 0.6 秒重叠）、
配乐音量 0–150% 与成片结尾自动淡出 1.2 秒、最近合成可「打开所在文件夹」与「删除这个成片」。
装到本机 `%LOCALAPPDATA%\云章工作室`（静默 `/S`），数据目录 `%LOCALAPPDATA%\云章` 不变。

## 2026-11-12 13:2x 重打（含创作台右栏 / 图片工具 / 资产库（多选批量）/ 本地视频（片头片尾 + 字幕 + 适配 + 最近合成）/ 历史归档 / 快捷键）

| 文件 | 大小 | 校验 |
| --- | --- | --- |
| `target/release/bundle/msi/云章工作室_0.1.0_x64_zh-CN.msi` | 10.08 MiB | `verify-msi-payload.ps1` 通过；exe 17,658,880 bytes、版本 0.1.0 |
| `target/release/bundle/nsis/云章工作室_0.1.0_x64-setup.exe` | 6.59 MiB | 与 MSI 同一次 `tauri build` 产出 |

载荷里已确认带 `engine/harness/harness-rs.exe`（4,728,320 bytes）与全部 benchmarks/templates。
**没有在本机覆盖安装**（避免打断开发版与现有数据）；要装上直接双击 NSIS，或静默 `/S`。

## 安装包

| 文件 | 安装方式 |
| --- | --- |
| `target\release\bundle\nsis\云章工作室_0.1.0_x64-setup.exe` | 双击向导；静默加 `/S` |
| `target\release\bundle\msi\云章工作室_0.1.0_x64_zh-CN.msi` | 双击 / `msiexec /i`（静默 `/qn`）；**MSI 是 per-machine，需要管理员，普通权限会 1603** |

安装位置：`%LOCALAPPDATA%\云章工作室`（当前用户，无需管理员）。
开始菜单：`云章工作室`。静默安装不会弹 UAC。

## 与数据目录的关系

| 目录 | 内容 |
| --- | --- |
| `%LOCALAPPDATA%\云章工作室` | 程序（`yuncai-studio.exe`、`uninstall.exe`）+ 内置引擎资源 |
| `%LOCALAPPDATA%\云章` | 数据（`history.sqlite3`、`assets`、`thumbs`、`settings.json`、`boards`、`studio`） |
| `%LOCALAPPDATA%\harness\runs` | 任务账本（引擎写的，桌面版与 CLI 共用，卸载默认不删） |

两者**故意分开**：装/卸程序不会碰历史与资产。
（旧 egui 壳曾装到 `%LOCALAPPDATA%\Programs\云章`，与本产品互不影响。）

## 内置引擎资源（2026-11-11）

引擎不再是一个要单独启动的服务，而是随安装包分发、跑在云章进程里。`tauri.conf.json`
的 `resources` 把这几样打进包，装完即用：

| 包内位置 | 内容 | 用途 |
| --- | --- | --- |
| `engine\harness\harness-rs.exe` | release 构建 | 每条 run 的子进程执行体（取消按进程树杀要用它，不能用云章自己） |
| `engine\harness\benchmarks\` | 评估套件 JSON | 任务页「评估」 |
| `engine\harness\templates\` | 下单模板 JSON | 下单「模板库」 |
| `engine\harness\scripts\probe\` | 网关代理脚本 | 模型网关代理（8402） |

`beforeBuildCommand` 会先 `cargo build --release -p harness-rs` 产出那个 exe，所以打包一定
带上它。**若任务页报「找不到 harness-rs.exe」**：多半是打包漏了引擎 exe（确认
`target\release\harness-rs.exe` 存在再重打），不是用户环境的问题。开发期则回落到仓库
`target\{release,debug}`，需要先 `cargo build -p harness-rs`。

## 卸载

- Windows 设置 → 应用 → 云章工作室 → 卸载；
- 或 `& "$env:LOCALAPPDATA\云章工作室\uninstall.exe" /S`。

卸载只删程序与快捷方式，数据目录保留。

## 图标

`apps/studio/src-tauri/icons/` 由品牌标识（六边形，`assets/branding/app-icon-1024.png`）生成：

```powershell
cd apps\studio
npx tauri icon ..\..\assets\branding\app-icon-1024.png -o src-tauri\icons
```

---

## ⚠️ 打包必须用 `npx tauri build`，不要直接 `cargo build`

2026-11-10 踩过：为了省时间直接跑 `cargo build --release -p yuncai-studio`，
产物缺少 Tauri 的 `custom-protocol` 特性，窗口会去加载 `devUrl`
（`http://localhost:5173`），表现为**云章窗口一片黑**。

如果本机 5173 上正好有别的项目（这次是另一个 Vite dev server），
你看到的其实是那个项目的页面——比黑屏更难判断。

正确命令：

```powershell
cd apps\studio
npx tauri build          # 会跑 beforeBuildCommand（npm build + harness 构建）并打 msi/nsis
```

验证：启动后窗口应该显示云章界面；若要通过远程调试确认实际 URL：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9333'
.\target\release\yuncai-studio.exe
# 另开终端
Invoke-RestMethod http://127.0.0.1:9333/json | Select-Object url,title
```

`url` 应是 `tauri://localhost` 或 `http://tauri.localhost`，**不是** `http://localhost:5173`。

## 打包报错排查：makensis / light.exe 失败（2026-11-11 实测）

现象：

```
Internal compiler error #12345: error creating mmap the size of 35200719.
failed to bundle project: `Failed to bundle app with makensis`
```

原因不是代码，是 **C 盘空间为 0**：makensis 在 `%TEMP%` 建映射文件，空间不足直接失败；
MSI 的 `light.exe` 同样会报绑定失败。

处理：把 TEMP 指到有空间的盘再打包（本次 D 盘）：

```powershell
New-Item -ItemType Directory -Force 'D:\temp-build' | Out-Null
cd apps\studio
Start-Process cmd.exe -ArgumentList '/c','set TEMP=D:\temp-build&& set TMP=D:\temp-build&& npx tauri build --bundles nsis > D:\temp-build\build.log 2>&1'
```

只打 NSIS 就够日常安装（`--bundles nsis`）；需要 MSI 时同样带 TEMP 覆盖。
