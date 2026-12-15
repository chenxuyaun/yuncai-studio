# 前端回归清单

> **2026-11-14**：`npm run verify` 当前 **409 项全过**（画布交互 + 页面回归，含助理面板与主线 E2E）；
> 下文「60 项 / 59 项」是旧拆分口径，**项数以套件输出「共 N 项」为准**。

两套无头测试，都在 `apps/studio` 下跑，需要先起预览服务：

```powershell
cd apps/studio
npx vite preview --port 5199 --strictPort   # 另开一个终端
npm run test:regression   # 60 项：全部页面 + 关键交互（项数以套件输出「共 N 项」为准）
npm run test:canvas       # 59 项：画布交互 + 图片工具入口
```

## `test:regression`（60 项）

逐个模块渲染，检查「页面在 + 关键控件在 + 没有未捕获错误」：

| 覆盖 | 检查点 |
| --- | --- |
| 创作台 | 对话输入区、参数 chip（比例/张数）、并列画布面板（生成 + 修改 已合并到这里）；画布栏入口条（画布/历史/轨迹/文本/提示词）、只有一套画布控制簇、对话栏 380px 且画布更宽 |
| 画布 | 页面渲染、工具栏有「新建文本/提示词节点」（标签在 `title` 上） |
| 视频 | 页面渲染、本地合成参数（比例/分辨率/合成按钮）、铺满/完整适配、硬切/淡入淡出/滑动/上滑/推近转场、配乐音量、本地/历史/资产选图入口、片头/片尾卡入口、最近合成区、字幕入口提示、AI 生成（本地媒体桥）模式、如实说明 AI 生成的前提（桥在跑 + worker 在线）与边界（不做图生视频） |
| 历史 | 列表、筛选、多选；详情里「加入资产库」与多选「归档所选」 |
| 资产 | 页面渲染、导入图片/新建文本入口；新建文本后卡片出现；多选能选中、批量导出在预览里如实提示；「加入画布」切到画布并落下同名节点 |
| 任务 | `个任务` 统计、运行/流水线切换、流水线视图可用 |
| 模型中心 | 页面、`出图通道`、媒体桥 + 火山两张卡 |
| 提示词 | 页面、搜索框（placeholder） |
| 设置 | `harness 引擎`（内置只读状态，无端口）、有账号/数据、快捷键总表、**没有模型配置** |
| 全局 | 导航 10 项 + 设置齐全；旧「生成/修改」导航已移除 |
| 拉片 | 页面渲染、统计串与 PRD 附录逐字一致、四个视图标签、六轨提示、六项分析、看图/自动徽标、拉片表场分组与三个导出按钮、场次下拉与字段模式、全片分析七维度、场次卡目标/阻力/节拍、节奏曲线与两张表、角色表数字（12 项） |

## `test:canvas`（59 项）

画布交互：右键菜单、拖拽建节点、框选、连线、连线标签、撤销重做、复制、删除、
缩放、自动布局、成组/解组、导出 PNG、画布新建/切换、缩略图、下单提示等；
图片工具：注入图片节点 → 右键菜单有裁剪/旋转/拆分/放大 → 裁剪与拆分弹窗能打开
（浏览器预览没有本地写权限，真正的像素变换由 Rust 4 项单测覆盖）。

> 已知：连续多次运行之间不要并发开两个套件（同一个预览服务、共享 localStorage 索引）。
> 单独串行跑 3 次实测稳定通过。

## 视频技术体检（2026-11-30）

- `cargo test -p yuncai-studio --lib video_checkup`：**9 passed / 0 failed**（解析器 + 区间合并 + take/export 选择 + JEV 汇总）。
- `npm --prefix apps/studio run test:unit`：**289 passed / 0 failed**（含 `video-checkup.test.ts` 6 项）。
- `node apps/studio/scripts/video-checkup-api-acceptance.mjs`：**5/5 passed**（隔离数据根 + 本机 FFmpeg 合成素材；扫黑帧 → 响度归一 → 剪段复检；fresh server binary）。
- `cargo build -p yuncai-studio --bin saios_server`：exit 0。
- `npm run build`：exit 0。
- 入口：命令面板（Ctrl/⌘+K）「给剧集做体检」→ 切到剧集并打开体检 tab。
- 真实窗口/浏览器 tab 入口、扫描进度、结果链接：**未验**，等用户明确授权后补。
- 详见 [verify/ACCEPTANCE-video-checkup](verify/ACCEPTANCE-video-checkup.md)。

## 最近一次结果（2026-11-12 20:0x，拉片页接入）

```
npm run verify    画布 59 项 + 页面回归 60 项：全绿（exit 0）
cargo test -p harness-rs --lib    140 通过
cargo test -p yuncai-studio --lib 58 通过 / 4 忽略（含图片工具 4 项、视频合成 12 项、拉片导入白名单 1 项、拉片分析 5 项）
cargo test -p yuncai-studio --lib -- --ignored   4 通过（视频合成 2 项真跑 ffmpeg + 拉片分析 2 项：造片切镜取帧、真实视频由 YC_LAPIAN_TEST_VIDEO 指路径）
```

> 拉片这 12 条里最硬的一条是「统计串与 PRD 附录逐字一致」：46 镜的时间码是按
> 「上一镜出点 = 下一镜入点」算出来的，改坏任何一段时长都会立刻红。

> 桥那 3 项单测第一次在全量并行下偶发失败：假桥「只读一次请求就回应」会让客户端
> 还没写完 body 就收到响应 + 连接关闭，Windows 上发 RST（`os error 10054`）。
> 改成「读满请求（含 `Content-Length` 的 body）+ 回应后读干净再关」后，连跑 5 次全量稳定通过。

本轮回归改动的检查项：

- 创作台新增 3 项结构断言：右栏入口条、左下控制簇只有一套（防重复）、对话栏 380px 且画布更宽（防 `flex-1` 把宽度吃成 50/50）
- 创作台对话输入区改看 textarea 的 placeholder（空时间线的引导文案会随状态消失，placeholder 一直在，之前用 studio.includes 撞上了空时间线才通过，是脆弱判）
- 设置页断言从「有端口」翻成「有内置引擎与数据 + 不再有端口配置」
- verify.mjs 不再写死「20 项」这类数字，项数以套件自身输出为准
- 新增协作页渲染与模式模板检查、导航从 6+设置 改 9+设置（协作/资产/视频入口）
- 资产库 4 项：页面入口、新建文本落卡片、「加入画布」跨页落节点
- 视频工作台 3 项：页面渲染、本地合成参数、如实标注 AI 视频未接入（按条计费）
- 历史详情「加入资产库」入口；设置页快捷键总表
- 资产库 2 项：多选能选中、批量导出在预览里如实提示（桌面版才真导出）
- 视频页新增「片头/片尾卡」与「最近合成」检查
- 视频页新增「字幕」入口提示检查
- 视频页新增「铺满/完整适配」检查
- 视频页新增「硬切/淡入淡出/滑动/上滑/推近转场」检查（转场扩展这轮把断言一并扩到五种）+ 「配乐音量」检查
- 视频页「如实标注 AI 未接入」改成两条：「有 AI 生成（本地媒体桥）模式」+「如实说明前提（桥在跑 + worker 在线）与边界（不做图生视频）」——本地桥接进来之后，原来的断言会变成假话，必须跟着改

## 装包后的桌面端回归（UIA，2026-11-11 09:14）【迁移前快照】

> 本节是**引擎内置化之前**的实测记录：那时「生成/修改」还在、任务页要等 harness 服务
> 启动（约 8 秒）。2026-11-11 之后导航为 7 项 + 设置（「生成/修改」合并成创作台、新增协作页）、
> 任务页打开即连内置引擎（不需要等服务），
> 下方页面清单按旧布局保留作历史。

在已安装的 `云章工作室 0.1.0` 上逐页切导航，用 UI Automation 读窗口文本：

```
PASS 生成页（创作设置）
PASS 修改页（选图提示）
PASS 画布页（新建文本节点）
PASS 历史页（历史记录）
PASS 任务页（210 个任务；harness 启动约 8 秒，要等）
PASS 模型中心（出图通道）
PASS 提示词页（账号里的库 · 13984 条）
PASS 设置页（harness 引擎）

通过 8 / 失败 0
```

两点经验（写进清单，避免下次误报）：

- 浏览器预览里任务页连的是 CLI 兼容服务（verify 会自动起，结束后收掉自己起的那个）；
  桌面版走内置引擎，没有「等服务起来」这回事
- 提示词页的标题是「提示词」，正文写「账号里的库（N 条）」——没有「提示词库」这个词

## 一条命令：`npm run verify`（2026-11-11）

不用手动起预览了：

```powershell
cd apps/studio
npm run verify            # 自动挑空端口起 preview → 跑画布 59 项 + 页面回归 60 项 → 关掉预览
npm run verify -- --keep  # 跑完保留预览，方便人工点
```

行为：

- 端口从 5199 往上找空闲的（不跟手动开的预览抢）
- 60 秒内等 preview 返回 200，超时直接失败
- 两套测试串行跑，最后打印汇总；**任一失败 → 退出码 1**
- 项数以各套件自报的「共 N 项」为准（verify 的汇总标签不再写死数字，避免改了脚本没改文档）
- `Ctrl+C` 会先关掉 preview 再退出

实测（2026-11-12 09:5x，创作台右栏补齐后）：

```
共 46 项，通过 46，失败 0        ← regression.mjs 自报
✅  画布交互：通过
✅  页面回归：通过
全部通过                      exit=0
```

失败路径也验过：临时把回归脚本改名后 `npm run verify` 输出
`❌ 页面回归：失败`、`1 套失败`，退出码 **1**。

## 全量回归快照（2026-11-13 12:0x，t8 verifier 串行复跑）

> 分功能点并行开发收口后的独立全量回归。命令逐条、退出码与完整输出见
> `docs/ACCEPTANCE-2026-11-13.md` 的「t8 verifier 独立验收」一节；这里只留可复用的清单。
> 环境：Node v24.20.0（PATH 前置 `C:\Program Files\nodejs`）、`CARGO_TARGET_DIR=<repo>\.build-target`、
> `TEMP/TMP=<repo>\.build-target\tmp\w\a\b\c\deeptmp`（≥4 层深，避免 `pick_harness_exe` 假红）、
> `YC_LAPIAN_TEST_VIDEO` 指 25.38s 真实录屏。全部串行，未与别线抢 cargo 锁；8795 上用户常驻
> harness 全程复用、未被杀。

```
cargo test -p harness-rs --lib                    exit 0   168 passed / 0 failed / 0 ignored（11.70s）
cargo test -p yuncai-studio --lib                 exit 0    59 passed / 0 failed / 5 ignored（0.31s）
cargo test -p yuncai-studio --lib -- --ignored   exit 0     5 passed / 0 failed / 59 filtered（16.43s）
cd apps/studio; npm run verify                   exit 0    画布 82 条 PASS 全绿 + 页面回归「共 81 项，通过 81，失败 0」
npx tsc -b                                       exit 0    零错误
npm run build                                    exit 0    2349 modules / built in 1.69s
```

与上一段（2026-11-12 20:0x）的 140 / 58+4 / 46 项相比，本轮基线变成 168 / 59+5 /
画布 82 + 页面 81。新增断言覆盖：t4 画布资产选择器（§22，工具条打开/搜索/多选「已选 3」/插入
落 image+text 节点并自动连线/不重叠）与节点设置 popover（§23，模型/提示词/比例写回、与属性
面板同源）；t6 拉片真实链 12 条（真实 ffmpeg 造片 + 真实 `import.ts` 的 `parseSrt`/`applySrt`
按字幕中点落镜 + `?lapian-e2e=1` 同卡 3 张帧图真解码）；t7 日志页（真实 runs / 事件、级别/
关键字/时间过滤、无匹配时诚实空态、计数恢复）。`--node-only` 与 `--lapian-chain-only`
两个开关仍在，本轮走的是无参数全量。

实机抽验（非 headless 脚本，用户 Chrome + vite preview :5201）：

- 日志页读到真实账本 **60 条 run / 选中 run 的 12 条真实事件**；输入不存在的关键字后如实显示
  「过滤后 0 / 共 12 条事件」与「没有匹配的事件」，没有把空渲染成正常。
- 资产页新建 1 条文本素材 → 画布「从资产库加图」显示「同一份素材 · 共 1 条」并列出同一条 →
  加入画布后 `1 节点 · 0 连线`，标题/正文随节点带入 → 节点「节点设置」就地弹出 popover 且内容同源。
  抽验素材已删回 `共 0 条`，自开标签页/预览均已关闭。

打包（按 `docs/INSTALLER.md`）：`cd apps/studio; npx tauri build` → MSI 10,862,592 B（12:24:41）、
NSIS 7,107,221 B（12:25:01），`verify-msi-payload.ps1` exit 0（主程序 18,204,160 B / 0.1.0），
MSI 内 `engine\harness\harness-rs.exe` 4,982,272 B 为本轮重编版本，benchmarks 18 / templates 5 齐全。
一次环境坑如实记：8795 正执行 `target\release\harness-rs.exe` 时 cargo 无法覆写（os error 5）；
把运行中的 exe 改名让位（不杀服务、health 前后均 200）后第二次 `npx tauri build` exit 0。

## F1–F10 治理轮快照（2026-11-13 16:4x，Captain 汇总）

> 静态审查 10 条 finding 的修复验收，逐条结论与全部命令/退出码见
> `docs/ACCEPTANCE-2026-11-13-fixes.md`。此轮新增：独立 serve 默认令牌 + CORS 来源白名单、
> 请求头 8KiB/64KiB/128 行/10s 绝对上限、事件日志 256KB/500 行有界读取 + SSE 末尾窗口控制行、
> 账本增量索引 + 评分历史流式倒读、非回环强制 HTTPS、Tauri 授权句柄 + asset scope 收窄、
> staging 打包脚本、server.rs 抽出 server_events/server_ledger 两模块、前端五页 React.lazy。
> 环境：同上（Node v24 / CARGO_TARGET_DIR=.build-target / 深层 TEMP）。

```
cargo test -p harness-rs --lib                exit 101  176 passed / 1 failed（唯一失败 = taskkill Access denied 环境阻塞）
同上 -- --skip a_cancelled_run...             exit 0   176 passed / 0 failed（168 基线 + 8 条新单测）
cargo test -p yuncai-studio --lib             exit 0    73 passed / 0 failed / 5 ignored
cargo test -p yuncai-studio --lib -- --ignored exit 0    5 passed（真实 ffmpeg/录屏链路）
npx tsc -p tsconfig.app.json --noEmit         exit 0    零错误（tsc -b 因 tsbuildinfo 拒写 TS5033，沙箱边界）
npm run verify                                exit 1    vite preview 起不来（spawn 沙箱边界）；node-only 16 过 13（3 条 ffmpeg spawnSync 环境阻塞）
pwsh -File scripts/check-doc-links.ps1        exit 0    31 个文件全有效
8796 实测矩阵                                 全绿      401/200/403/204/431×2；8795 全程 200
```

新增回归锚点（改动这些行为必须先改断言）：serve 无 token 必 401、CORS 只回显白名单 Origin
（绝不 `*`）、非回环 http 带凭据必拒、控制行 `type=harness/log-window` 不进事件列表、
`build-release-staging.ps1` 必须用 pwsh 7 跑。

## 待验闭环快照（2026-11-13 17:5x，danger-full-access 复跑）

> 四项原「待完全权限环境」全部实测闭环，逐条证据见
> `docs/ACCEPTANCE-2026-11-13-fixes.md` ③节。提交树独立复验方式：
> `git worktree add .agents/worktrees/<名> --detach <sha>` + junction 共享 node_modules。

```
npx tsc -b                                        exit 0   TS5033 已消失
cargo test -p harness-rs --lib                    exit 0   177 passed / 0 failed（无 skip，taskkill 用例转绿）
vite build                                        exit 0   首屏 737.50 KB（-18% vs 897.86）；懒加载 chunk：Lapian 80.6 / Video 46.0 / ModelCenter 25.0 / Canvas 19.1 / Logs 13.6
npm run verify（提交树 @d87209e0）                 exit 0   画布全部通过 + 页面 83/83（含 2 条新日志模型断言）
npx tauri build                                   exit 0   MSI 9.36 MiB + NSIS 6.86 MiB（.build-target\release\bundle，target\release 未被触碰、8795 全程 200）
verify-msi-payload -Msi <新包绝对路径>             exit 0   载荷 18,477,056 B / 0.1.0（注意必须传绝对路径，相对路径 msiexec 报 1619）
```

提交：`e0dee553`（治理主体）+ `d87209e0`（链接悬挂 fixup）。lapian-p3 并行批次的 108 条新断言
中 2 条 WIP 暂红（P3 编辑/锚定），与本提交无关。





