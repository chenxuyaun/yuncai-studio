# 蛙蛙写作功能融入云章 —— 落地与技术方案（2026-11-24）

本文记录用 REA 逆向分析蛙蛙写作（`D:\software\devtool\wawawriter`，Electron 薄壳 + 远程 Web 应用）后，
将能力融入云章 studio 的结果。竞品分析来源：REA MCP 的 `analyze_javascript_application`（app.asar，149 个 JS 文件、
1454 条发现）、`analyze_web_bundle`（62 个脚本、186 条路由、API 端点候选）与关键 chunk 源码。

## 1. 架构判定与差距结论

蛙蛙写作 = **Electron 薄壳加载 `https://wawawriter.com/app/`**，核心功能全在 Web 端。
桌面壳值得借鉴的是工程实践（脏状态关窗保护、加载兜底页、导航白名单、诊断日志、OTA）。

差距矩阵结论：

| 能力 | 状态 |
| --- | --- |
| 小说转剧本 / 续写 / 大纲 / 去 AI 味 / 审校 / 正史 | 云章已有且更全（13 个 AI mode），打平或领先 |
| 关窗未保存保护 | 云章缺失（关窗直接丢未保存稿）→ 本次 P0-1 补齐 |
| 用户高频词库 | 云章缺失 → 本次 P0-2 补齐 |
| 一键开篇（灵感→开篇正文→建书） | 云章只有模板开书（只给细纲不给正文）→ 本次 P1-3 补齐 |
| Agent 长期记忆服务写作线 | 云章记忆层只服务图像线 → 本次 P1-4 接入 |
| 章节视频化 | 云章分镜→视频交接丢数据（送 markdown 但视频页不读）→ 本次 P2 一键视频化修复并串联 |
| 工作流/技能分享广场 | 云章只有本地技能广场 → 本次 P2 落地本地分享态（导出/导入），在线广场见 §3 |

## 2. 本次已落地（无界面验证全部通过）

> 验证方式：`cargo check --lib`、`cargo test`（close_guard 3 测试、novel_db 2 测试全绿）、
> `npx tsc --noEmit` 全绿、`vitest` 既有套件全绿（video-director 10、novel-core+novel-agi 18）。

| 项 | 文件 |
| --- | --- |
| **P0-1 关窗未保存保护** | `src-tauri/src/close_guard.rs`（新建：一次性批准 + 5 秒二次强制放行）、`lib.rs`（`on_window_event` 拦截主窗口 + `saios_window_approve_close` 命令）、`capabilities/default.json`（加 `core:window:allow-close`）、`saios/close-protection.ts`（全局脏状态/保存动作登记）、`saios/use-close-requested.ts`（Shell 监听钩子）、`SaiosShell.tsx`（挂钩子）、`SaiosNovelPage.tsx`（登记 saveState 与 handleSaveBook，handleSaveBook 返回布尔） |
| **P0-2 作者高频词库** | `novel_db.rs`（`novel_user_words` 表 + list/add/remove + 2 测试）、`saios_store.rs`（novel_user_words 等包装 + `novel_ai_assist` 在 continue/rewrite_selection/deslop/polish/continue_branches/character_sim 五模式注入 `[作者高频词库]`）、`lib.rs` + `http_bridge.rs`（三命令双通道）、`saios-api.ts`（novelRuntime.userWords 等）、`SaiosNovelPage.tsx`（文风偏好面板内编辑器） |
| **P1-3 一键开篇** | `dialogue_novel.rs`（`quick_opening`：灵感卡 → 全书方案 + 第一章 800-1200 字开篇正文，注入用户高频词，复用 `build_book_from_proposal_json`）、`lib.rs` + `http_bridge.rs`（`saios_novel_quick_opening`）、`novel/quick-openings.ts`（10 张本地灵感卡）、`SaiosNovelPage.tsx`（新书面板内灵感卡选择 + 生成后跳第一章） |
| **P1-4 写作线记忆接入** | `saios_store.rs`（`novel_ai_assist` 注入 `domain=novel` 的 kernel_memory，用户确认事实标注「作者确认」优先）、`SaiosNovelPage.tsx`（文风偏好面板内长期记忆列表/增/删，走既有 `creativeRuntime.memory`） |
| **P2 章节一键视频化** | `core/video/video-director.ts`（`StoryboardSceneHandoff` + `storyboardScenesToVideoShots`：场次→镜头、imagePrompt→visualPrompt、运镜关键词→ShotMotion、时长截断 [1,15]；`hydrateVideoWorkspaceFromHandoff` 支持 scenes/scriptText + 2 个测试）、`NovelScriptPanel.tsx`（按钮改「一键生成视频时间轴」，送结构化分镜）、`SaiosVideoPage.tsx`（交接分支消费 scenes，自动入轨） |
| **P2 工作流分享广场（本地分享态）** | `SaiosAgentPlazaPage.tsx`（「导出分享」把选中技能导出为 `yuncai-skill@1` JSON 文件、「导入技能文件」校验 schema 后通过既有 `dsh_skill_save` 安装） |
| **P2 在线工作流广场（后端 + 客户端）** | 见 §3.1——后端 `yuncai-site/src/marketplace.rs`（文件存储 + 管理员审核 + 频控，3 单测绿）与客户端「在线广场」Tab 已实现，**尚未部署到 124**，待部署后端走实机 |

## 3. 后端类功能技术方案

以下功能蛙蛙写作均走后端服务；云章是本地优先的桌面应用，要落地需按「vnext 线上服务 + studio 客户端」两段式做。

### 3.1 在线工作流/技能分享广场（后端与客户端已实现，待部署）

**已实现（2026-11-24 追加）**：

- **服务端**：`yuncai-site/src/marketplace.rs`（本地源码副本在 `D:\software\code\ideas\yuncai-site`），文件存储零依赖：
  - `POST /site-api/marketplace/publish` —— 发布技能进 `data/marketplace/pending/` 待审核队列（body ≤ 64KB，按 IP 10 分钟频控）
  - `POST /site-api/marketplace/admin/approve|reject` —— Bearer 令牌审核（`YC_MARKET_ADMIN_TOKEN` 环境变量），通过后落 `skills/<slug>.json` 并计 `publishedAt`
  - `GET /site-api/marketplace/skills?category=&q=&sort=likes|newest` —— 列表搜索排序（limit ≤ 200）
  - `GET /site-api/marketplace/skills/{slug}` —— 原文 JSON
  - `POST /site-api/marketplace/skills/{slug}/like` —— 点赞（按 IP 60 秒频控）
  - 4 个单元测试覆盖发布/审核/列表/点赞主路径 + Router 构造冒烟（axum 0.8 `:slug` 旧语法会 panic，已改 `{slug}` 并用测试钉住）
- **客户端**：`SaiosAgentPlazaPage.tsx` 加「本地技能 / 在线广场」双 Tab：
  - 在线 Tab：搜索（回车）、热度/最新排序、刷新、技能卡（作者/发布日期/点赞数）、「一键安装」（拉正文 → `dsh_skill_save` 落本地并跳回本地 Tab 选中）、「👍」点赞
  - 本地 Tab 头加「发布到广场」按钮：复用 `yuncai-skill@1` 信封 POST 到 publish
- **部署状态（2026-11-24 已上线）**：已部署到 124（`/var/www/yuncai-site`，8789，nginx `location /` 兜底转发，无需改 nginx）。上线过程与坑：
  - 线上 `main.rs` 比本地副本新（提示词库已改直读 ndjson），**以线上版本为基底**叠加 marketplace（旧 main.rs 备份 `src/main.rs.bak-20261124-143104`）
  - 服务器 2GB 内存扛不住 `lto=true` release 编译（rustc 被 OOM SIGKILL），用 `CARGO_PROFILE_RELEASE_LTO=false cargo build --release -j 1`
  - 无 systemd unit，裸进程 + `start.sh`（env 全部写死在脚本里，含 `YC_MARKET_ADMIN_TOKEN=$(cat .env.market)`，令牌文件 chmod 600）
  - 公网全链路冒烟通过：发布→无令牌审核 401→带令牌上架→列表→详情→点赞；冒烟数据已清理，广场当前为空
  - 已知遗留：裸进程无进程守护（重启机器不会自启），建议后续补 systemd unit；`pkill -f` 会自杀（用 `pkill -x yuncai-site`）

**未做**：登录鉴权（广场沿用 yuncai-site 无鉴权定位，作者名前端自填）、排行榜（sort=likes 已够用）、install 计数。

**后续方案**（如需更强形态）：复用 vnext PG 存用户发布记录、登录态校验作者身份；把 `resources/` 内置包目录 19 个资源集合首批上架做冷启动。

### 3.2 征文比赛 + UGC 广场 + 社区

- 蛙蛙写作 `/contest`（征稿/投票/作品页）、`/ugc-plaza`（内容流）、`/community`。云章若做：服务端新增 `contests`（赛题/截止/奖励）、`ugc_works`（作品公开 visibility、授权协议）、`comments` 三组表；客户端在门户加「广场」入口，作品详情页（已有 `content-detail/:id` 形态）加投稿参赛按钮。
- **合规前置**：UGC 需内容审核（先审后发）与举报通道，企业备案主体要求见 [[yuncai-appstore-materials]]。

### 3.3 任务中心 / 签到 / 幸运转盘（留存套件）

- 蛙蛙写作 `/m/task-center` + `me/tasks` + `claim` 接口 + 转盘。云章若做：服务端 `tasks`（每日任务定义/进度/领取）、`signin`（连续签到）、`wheel`（奖池与次数）。客户端移动门户加任务中心页。
- **定位判断**：这套是「免费用户活跃度」打法，与云章「简单、不搞花活」的用户取向（[[user-north-star-simplicity]]）有冲突，建议仅在小程序/移动端试验，不在桌面 studio 上。

### 3.4 会员 + 虚拟币计费

- 蛙蛙写作：会员订阅 + 蛙币（iOS IAP / 支付宝 / 微信支付全套，`PaymentPanel`/`alipayRedirect`/`xpayEntry`/`iosIapCatalog`）。
- 云章现状：本地 studio 无计费；线上有模型中心配额（[[yuncai-p0-hardening]] 用量桶 6/12/20）。若做：服务端新增 `membership`（档位/权益/到期）、`coins`（余额/消耗流水）、接支付通道（个人主体上架墙问题同 3.2）。
- **建议**：维持配额制，会员化排在 UGC 之后。

## 4. 蛙蛙写作可继续挖的点（未列入范围）

- **章节视频视觉风格上传**（`/wrhp-api/api/v2/novel/chapter/video/visual_style/upload`）：章节级视觉一致性，云章分镜可加「全书视觉风格锚点」。
- **选题洞察**（`topic-insight`）：平台级选题数据，需要用户量，暂缓。
- **桌面壳 OTA**：云章 Tauri 有 updater 插件可对齐，属运维项。

## 5. 交付状态与真机验收清单

无界面验证（截至 2026-11-24）：`cargo check` 干净、Rust 新增 5 个单测全过、`tsc --noEmit` 退出 0、vitest 204/204 全过、yuncai-site marketplace 后端 3/3 单测。

| 模块 | 代码已实现 | 无界面验证通过 | 真实窗口已验 |
| --- | --- | --- | --- |
| P0-1 关窗未保存保护 | ✓ | ✓ | 待验 |
| P0-2 作者高频词库 | ✓ | ✓ | 待验 |
| P1-3 一键开篇 | ✓ | ✓ | 待验 |
| P1-4 写作线记忆接入 | ✓ | ✓ | 待验 |
| P2 章节一键视频化 | ✓ | ✓ | 待验 |
| P2 技能广场（本地分享 + 在线） | ✓ | ✓（在线广场公网全链路冒烟通过） | 待验 |

真机验收步骤（用户授权「可以控制电脑」后执行）：

1. **关窗保护**：在小说页输入正文制造脏状态 → 点窗口关闭按钮 → 应弹保存流程而非直接关闭；保存失败时弹确认；5 秒内二次点关闭应强制放行。
2. **高频词库**：文风偏好面板加入 2-3 个词 → 调一次续写 → 回读章节正文确认词被自然贴入（或至少 AI 响应未报错）。
3. **一键开篇**：新书面板选灵感卡 → 生成 → 确认自动建书并跳到第一章、首章有 800-1200 字开篇正文。
4. **记忆接入**：文风偏好面板加一条长期记忆（如「主角姓沈」）→ 续写 → 确认正文遵循。
5. **一键视频化**：章节分镜产出后点「一键生成视频时间轴」 → 视频页确认分镜场次自动入轨、镜头数与分镜数一致、scriptText 保留。
6. **技能广场**：本地选一个技能 → 导出分享得到 JSON → 导入回来即时生效；再试发布到广场（后端部署后）与在线 Tab 列表/安装。

配置项与外部依赖的实际状态：

- REA 6.10.1：MCP 可用（本会话反编译蛙蛙写作全部走它）；CLI 走便携 Node 24.22.1 包装 `D:\software\devtool\node-rea\rea.cmd`。
- **Ghidra 原生引擎已配好（2026-11-24）**：REA 6.10.1 要求 Ghidra ≥12.2 + JDK ≥25（挖 dist 源码确认，12.1.4/JDK 21 均无效，已下错作废）。最终配置：
  - Ghidra 12.2（`ghidra_12.2_PUBLIC_20261016.zip`，570MB，多镜像续传；中途开头被镜像写进 144 字节 403 HTML + 一个文件数据损坏，按中心目录定位用 range 请求逐段补修后 `unzip -t` 全绿）
  - Temurin JDK 25.0.5.1（141MB）与便携 Node 24.22.1 均在 `D:\software\devtool\` 下，不改系统 PATH/nvm
  - `rea doctor` 全 10 项检查通过（version 12.2 / headless / native decompile.exe pe x86_64 / java 25.0.5.1 accepted）；CLI 端 `rea analyze C:/Windows/System32/hostname.exe` 经 Ghidra 完成原生导入与分析，端到端跑通
  - MCP 侧：`%USERPROFILE%\.zcode\cli\config.json` 的 `mcpServers.rea.env` 已写入 `GHIDRA_INSTALL_DIR` 与 `JAVA_HOME`（备份 `config.json.bak-before-ghidra-env`）；**需重启 ZCode** 让 REA MCP 服务重读 env，之后 `mcp__rea__binary_session` 的 ghidra provider 才会转 available。
