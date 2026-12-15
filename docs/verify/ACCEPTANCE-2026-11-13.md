# 五条真实用户路径回归验收记录（2026-11-13）

- 任务：t11（扩展并运行五条真实用户路径回归验收）
- 执行：qa-review（AgentTeams yuncai-workflow-closure）
- 范围：在 `apps/studio/scripts/regression.mjs` 基础上固化 t16+t18 跟踪器回归、新增五路径 node 侧断言，并运行沙箱内可跑的全部门禁；浏览器/ffmpeg 全量回归如实标注环境限制。
- 硬约束遵守：全程未引入任何外部 URL；媒体桥/网关地址一律来自真实本机配置（媒体桥默认 `http://127.0.0.1:8792`，harness 预览 `http://127.0.0.1:8795`），无 routify 等代理替换。

## 一、结论速览

| 路径 | node 侧（真实生产源码 + mock Tauri 后端） | 浏览器全量（真实 remount/渲染） |
| --- | --- | --- |
| ① 运行中切页返回，状态续更、完成只落一次节点 | ✅ 5/5 PASS | ⛔ 环境限制未跑（需 vite preview + Chrome） |
| ② 重启按 job ID 对账（有终态如实显示，查无才标中断） | ✅ 4/4 PASS | ⛔ 同上 |
| ③ 拉片编辑切页返回数据不丢（非演示） | ✅ 12/12 PASS（含纯 parseSrt/applySrt 链） | ⛔ 同上；ffmpeg 造片/取帧 4 项 SKIP |
| ④ 引用图发起 Harness + 输入清单 + 令牌不入订单 | ✅ 10/10 PASS（6 模板+harnessDraft 全干净、provenance 映射） | ⛔ 同上（Rust include_str! 回归锁已由 cargo test 机器验证） |
| ⑤ 画布选素材→视频草稿→切页恢复 | ✅ 8/8 PASS | ⛔ 同上 |

**node 侧合计 75 项：71 PASS / 0 FAIL / 4 SKIP（ffmpeg 环境限制）。SKIP 不算通过。**
node 侧断言全部跑在真实生产源码上（node 24 原生 TS 剥离 + `module.register` resolve 钩子把 `./api`/`../api` 重定向到脚本本地 mock，不触网、不起 Tauri），锁的是服务/store 层状态机与持久化契约；页面是它们的薄绑定。**node 侧 PASS 不等于浏览器 E2E 通过**，真实 remount/渲染/导航回归需在普通终端补跑（见 §五）。

## 二、固化内容（t16+t18 回归永久化）

原平台临时目录 `%LOCALAPPDATA%\Temp\t16-tracker-regression\`（temp 清理会丢）整套固化进工作区：

- `apps/studio/scripts/regression-hooks.mjs`：resolve 钩子（`./api`/`../api` → mock；相对导入补 `.ts` 回退）。
- `apps/studio/scripts/regression-mock-api.mjs`：mock api（t16 原 mock 的超集；新增 `saveAs`/`invoke`/`boardPath`/`listBoards` 记录与可选内存文件映射 `state.files`，供 store 往返）。仅脚本使用，不进生产构建。
- `apps/studio/scripts/regression.mjs` 新增两节：
  - `runTrackerRegression()`：t16 场景 A（A1–A8，含反证 A8：trackedAt 改回旧值同一拍即被 pollTick 停掉）+ 场景 B（B1–B5）；t18 C1a–d / C2a–c / C3a–b / D1–D2。与临时脚本逐条对应，共 24 条。
  - `runUserPathChecks()`：五路径 node 侧断言 39 条。
  - 新增 `skip()` 语义：环境限制记 SKIP（单列汇总，不算通过也不算失败）；`runLapianChain` 开头探测 piped-stdio spawn，EPERM 时 ffmpeg 依赖项如实 SKIP。

## 三、运行命令与证据（沙箱内实跑）

| 命令 | 结果 |
| --- | --- |
| `node scripts/regression.mjs --node-only`（apps/studio 下） | **exit 0**；共 75 项，通过 71，失败 0，环境跳过 4 |
| `cargo test -p yz-kernel --lib` | **exit 0**；62 passed / 0 failed（t13 时间炸弹修复后基线绿） |
| `cargo test -p yuncai-studio --lib` | **exit 0**；72 passed / 0 failed / 5 ignored（ignored 为真调云端/手动项） |
| `npm run lint`（oxlint） | **exit 0**；0 errors / 79 warnings（regression.mjs 的 4 条警告均为既有代码；本次新增代码零警告） |
| `npx tsc --noEmit -p tsconfig.app.json` | **exit 0**（tsconfig.json 为 files:[] 方案文件，app 工程是实际检查面） |
| `npm run verify` | **exit 1（环境限制）**：vite preview 起不来，60s 超时。根因见 §四 |
| `node scripts/canvas-ui-test.mjs http://127.0.0.1:5199` | **失败（环境限制）**：puppeteer 启动 Chrome `spawn EPERM`（piped stdio 被禁） |

cargo 环境变通（本机沙箱怪癖，普通终端无需）：

- `CARGO_TARGET_DIR=D:\software\code\ideas\yuncai\.build-target`：默认 `target\debug\.cargo-lock` 被低完整性令牌 NO_WRITE_UP 拒绝（os error 5，无 cargo/rustc 进程，陈旧锁）。
- `TMP`/`TEMP=D:\software\code\ideas\yuncai\.build-target\tmp\w\a\b\c\deeptmp`：层级要深——engine `missing_exe_is_a_hard_error` 会从临时目录向上 4 层找 `target\{profile}\harness-rs.exe`，太浅会误触仓库根 target 而误报（本轮深 TMP 下该测试通过）。见 docs/LAPIAN.md §六。

## 四、环境限制（实测证据，非推测）

1. **沙箱禁 piped-stdio 子进程 spawn**：`spawnSync(node, ['-e','0'], {encoding:'utf8'})` → `status=null, error=EPERM`（stdio:'inherit'/'ignore' 才可）。影响：
   - ffmpeg 造片/切镜取帧（`spawnSync` 管道读 stderr）→ 4 项 SKIP；
   - puppeteer 启动 Chrome（piped stdio）→ canvas-ui-test 与 regression 浏览器段无法执行；
   - verify.mjs 的 `runNode`（stdio pipe）→ 即便预览起来也跑不了测试子进程。
2. **vite preview 在本沙箱起不来**：`vite preview` 加载 vite.config.ts 时内部 `optimizeSafeRealPathSync` 走 `execFile`（piped）→ `spawn EPERM`，并连带 `@tailwindcss/oxide` 原生绑定加载失败（UNLOADABLE_DEPENDENCY）。实测 `node node_modules/vite/bin/vite.js preview --port 5299` 直接 exit 1。dist/ 存在（历史构建产物），但 preview 在配置加载阶段即失败。
3. **npm run build 的 tsbuildinfo 写入 ACL 怪癖（TS5033）**：docs/LAPIAN.md 已记录；本轮未尝试 build（preview 失败发生在配置阶段，与 build 无关）。
4. **cargo 默认 target 锁文件 ACL**：见 §三 变通。

## 五、未覆盖项（需在普通终端复跑，不得视为已通过）

- **浏览器全量页面回归**（regression.mjs 浏览器段：10+设置导航、创作台布局、视频/画布/历史/资产/任务/协作/模型/提示词/设置/拉片 12 条 UI、日志页、拉片真实链浏览器 3 条）与 **canvas-ui-test.mjs（54 条画布交互）**：需 `npm run verify`（自动起 preview + harness）或手动 `vite preview` 后 `node scripts/regression.mjs <base>` / `node scripts/canvas-ui-test.mjs <base>`。
- **五路径的真实浏览器 remount 流程**：真实 React 卸载/挂载、真实画布节点渲染、真实页面导航（node 侧已锁服务/store 契约，浏览器层待补）。
- **ffmpeg 造片/取帧链**（4 项 SKIP）与拉片真实链「同卡可见」浏览器断言：需 ffmpeg 可用且非 piped-stdio 限制的环境。
- Rust ignored 测试（真调云端出图/真实媒体桥冒烟等 5 项）：产生费用/需真实桥，手动执行。

## 六、五路径断言明细（node 侧，全部 PASS）

- **路径①**（tracker 服务层，真实 detach/attach/pollTick）：切页后排队中→运行中续更；离开期间不落画布（sink 已摘）；离开期间完成落定仍不落；回页补落恰好一次（nodeId 写回）；后续轮询不重复（nodeId 幂等）。
- **路径②**（重启对账，三个独立实例）：后端已完成→如实显示完成+落画布（不标失败）；found=false→才标「查无」中断；后端「失败（重启中断）」→原样显示后端事实。
- **路径③**（lapian store + import.ts 真实链）：parseSrt 4 条；中点落镜/跨切点归属/越界丢弃/字幕来源；用户修改+复核标记+视图偏好 save→load 不丢（源视频路径在，非演示）；落盘剥 base64 只留路径；损坏→doc=null+如实 note+.bak 留证；备份也损坏→如实报错；好备份→可恢复。
- **路径④**（harnessDraft + asset-ref + media.ts + 引擎 JSON + harness-api.service）：订单带完整参数（提示词/比例/长边/数量）+引用图输入清单（inputs/ref-1.png、ref-2.jpg）+provenance.json 指引+改图标注；可信侧分工与凭据禁令保留；订单无 token/pc-token/X-Bridge-Token；文生图如实标无输入；前端 3 模板+引擎 3 模板全干净且逐字一致；copyHandoffInputs 逐张复制+provenance 源→工作区映射；单张失败其余照常+错误如实收集。
- **路径⑤**（asset-ref + video-draft）：画布图片节点→AssetRef（source=canvas）；非图片节点→null；草稿 save→load 完整恢复（镜头/转场/字幕/音乐/片头/成片路径）；clips 只存路径引用无 base64；损坏→.bak+note；备份损坏如实报错/好备份可恢复；时长/运镜/比例/音量归一到后端口径。

## 七、备注

- t16/t18 临时脚本与固化版断言逐条对应；固化版额外用独立模块实例（`?suite=`/`?path=` 查询串）隔离场景组，避免跨组串状态，并在每组结束停掉轮询/落盘定时器。
- 本轮发现并修正的是**测试脚本自身**对备份语义的误解（loadProject 会把当前坏文件留证为 .bak、覆盖旧备份）；产品行为正确，已把「备份也损坏→如实报错」与「好备份→可恢复」拆成两条显式断言。
- 范围外观察（沿用 t15/t17 记录，不在本轮处理）：studioTurns 消息残留已由 t18 修复并经本轮 C1b/C2b 机器验证。kernel 传输守卫（非回环强制 HTTPS）**已接线完成**（captain 2026-11-13 核实 + 本轮复查：`checked_bridge_token` 守住全部 4 个 X-Bridge-Token 请求点、`guarded_authorization` 守住 Bearer 请求点、`BridgeConfig::validate` 保存前校验，含单测；cargo check 无 dead_code 警告）——t15/t11 报告里「4 个守卫未接线」的观察基于旧快照，已更正。剩余 2 条既有 trivial 警告（volc 多余 mut、lapian_analyze.rs unused PathBuf）为可选清理项，非阻塞。