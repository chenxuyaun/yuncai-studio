# yuncai.site 服务端接口（实测记录）

> 2026-11-16 用桌面端保存的令牌（Windows 凭据管理器 `YunZhang/PromptLibrary`，43 字节 UTF-8）
> 以**只读 GET** 探测。令牌不写进本文件，也没有做任何写操作。
> 未列出的路径一律 404（例如 `library/styles`、`library/looks`、`library/outfits`、
> `library/materials`、`library/assets`、`library/collections`、`library/tags`、`library/images`、
> `projects`、`account`、`assets`、`files`、`agent/looks`、`agent/outfits`、`comics/`）。

## 基础

- 基址：`https://yuncai.site/muse-api`
- 鉴权：`Authorization: Bearer <token>`（无名 401）
- 健康检查不需要令牌

| 方法 | 路径 | 状态 | 返回结构 |
| --- | --- | --- | --- |
| GET | `/api/health` | 200 | `ok, degraded, mode, build, agentConfigured, browserConfigured, worker, disk` |
| GET | `/api/auth/me` | 200 | `account` |

## 提示词库（桌面端在用）

| 方法 | 路径 | 状态 | 返回结构 |
| --- | --- | --- | --- |
| GET | `/api/library/prompts?offset=&limit=&q=&category=` | 200 | `total`（实测 **13984**）、`categories[]`、`items[{id,title,category,prompt,curated,source,origin,coverUrl}]` |

- `categories` **内嵌在** prompts 响应里（单独 `/api/library/categories` 是 404）。
- 实测 32 个分类，最大：平面设计(2742)、人像写真(2016)、摄影纪实(1261)、动漫二次元(1122)、UI与界面(993)。
- `origin` 实测值含 `qqsrc`；`source` 含 `saios`；`curated` 有 `true/false` 两种。

## 其它已存在但当前为空

| 方法 | 路径 | 状态 | 内容 |
| --- | --- | --- | --- |
| GET | `/api/agent/prompts` | 200 | `{prompts: []}` —— 空 |
| GET | `/api/comics?offset=&limit=` | 200 | `[]` —— 空 |

## 封面图托管（重要）

封面**不在** yuncai.site 上，而是在 Cloudflare R2 公共桶：

```
https://pub-54e40727ca014de0a7fecf608f7b0412.r2.dev/images/originals/<id>.jpg
```

**全量实测（2026-11-16，13,984/13,984 条扫完，487 秒）**：

| 指标 | 数值 |
| --- | --- |
| 服务器总数 | **13,984** |
| 有 `coverUrl` 字段 | **13,304** |
| 封面 HEAD 200 | **3,452** |
| 封面 404/失败 | **9,852** |
| **缺失率** | **74.1%** |
| 没有 `coverUrl` 字段 | **680** |

缺失最多的分类：平面设计 1822、人像写真 1476、摄影纪实 999、UI与界面 845、动漫二次元 769。
完整清单见 `docs/data/prompt-covers-missing-2026-11-16.csv`（9,852 行，1.4 MB），
含 `id,category,title,coverUrl` 四列，可直接交给服务器那边按单补图。
巡检脚本：`scripts/audit-prompt-covers.mjs`（令牌只从 `YZ_PROMPT_TOKEN` 读）。

早期 210 条抽样
- 封面正常 **49** 条，HEAD 失败 **161** 条 → **缺失率 76.7%**
- 缺失 id **随机分布**：offset=0 见到 14088–26919，offset=13000 见到 13787–29371，
  **不是「某个 id 之后都没上传」那种断层**
- 试过替代路径全部 404：`/images/thumbs/<id>.jpg`、`/images/cover*`、`/images/<id>.jpg`、
  `/originals/<id>.jpg`、`.png/.webp` 后缀 —— 缺失的图**在整个桶里都不存在**
- 界面侧已有 `onError={imgFallback}` 兜底，所以看到的是占位块而不是破图标

## 对「服装图」的现实结论

- 服务端**没有**可用的图片上传/资产接口（GET 层面没有资源集合，写接口未探测——不盲打）。
- 现有可存图片的地方只有：Cloudflare R2 公共桶（只读静态文件，当前只放 `images/originals/`）。
- 所以「把服装图放到服务器」目前**没有现成通道**；要么走 R2 桶上传（需要桶的写权限/密钥），
  要么先在桌面端用本地「资产」目录管理（`%LOCALAPPDATA%\云章\assets`）。

## 复现方式

```powershell
# 令牌：Windows 凭据管理器 YunZhang/PromptLibrary（UTF-8 字节），读法见本次会话
curl.exe -s -H "Authorization: Bearer <token>" "https://yuncai.site/muse-api/api/library/prompts?offset=0&limit=1"
```

## 服务端健康（2026-11-16 实测）

```
GET /muse-api/api/health → 200
{"ok":true,"degraded":false,"mode":"live","build":"a20d5ed.20261030-1848",
 "agentConfigured":true,"browserConfigured":true,"worker":{"fresh":true},
 "disk":{"usedPct":86}}
```

- 构建号 `a20d5ed.20261030-1848`，worker 状态 fresh（后台任务在跑）
- **磁盘已用 86%** —— 如果图片写入/同步频繁失败，这是首要可疑项

## 夸克网盘：服务端没有任何相关接口

- 前端 bundle（1.9MB）里 grep `quark` / `夸克` / `pan.quark` / `drive` → **0 命中**
- 探测 `/api/quark`、`/api/drive`、`/api/storage`、`/api/sync` 等 → 404
- R2 桶根目录不可列（404，公共桶未开 listing）
- 结论：**夸克 → R2 的同步是服务端内部/离线作业，没有对外接口**；
  桌面端和 Web 端都只看到最终产物（`r2.dev` 上的静态图）。
  所以「封面缺 76.7%」要么是同步作业没跑完/失败，要么是源文件在夸克侧被移动或改名。

## 资源图库代理（2026-11-16 服务器实测，**更正前文结论**）

> **更正**：本文早前写「夸克没有对外接口」是**错的**。原因是探测时把
> `404 {"error":"文件不在网盘上。"}` 误读成「路由不存在」——实际上路由存在且工作正常，
> 404 只是那个文件名不在网盘上。

### 接口

```
GET https://yuncai.site/muse-api/api/resources/file?source=<源>&path=<相对路径>&variant=thumb|full
```

- **免登录**（openmuse 里唯一免鉴权的读取路径；`source`/`path` 都走白名单校验）
- 实现在服务器 `~/openmuse/apps/server/src/resource-files.ts`（Node/Hono，端口 8787）
- nginx：`location ^~ /muse-api/` 剥前缀反代到 8787

### source → 网盘目录（缩略图 / 原图）

| source | variant=thumb 目录 | variant=full 目录 |
| --- | --- | --- |
| `costume` | `costume` | `costume-png` |
| `pose` | `pose` | `pose-png` |
| `portrait` | `portrait` | `portrait-png` |
| `depth` | `gallery/img/depth/thumbs` | `gallery/img/depth/original` |
| `handraw` | `handraw` | `handraw` |
| `gallery` | `zhiguan-gallery` | `zhiguan-gallery` |

网盘根目录：`yuncai-resources`；凭据只在服务器环境变量 `QUARK_WEBDAV_PASSWORD`。

### 实际验证（字节数与 manifest 完全一致）

| 请求 | 结果 |
| --- | --- |
| `source=costume&path=AUT-0004.webp&variant=thumb` | **200 image/webp 9296 B** |
| `source=costume&path=SPR-0002.png&variant=full` | **200 image/png 936916 B** |
| `source=pose&path=full_sexy_P002_front.jpg&variant=thumb` | **200 image/jpeg 10007 B** |
| `source=pose&path=full_sexy_P001_side.png&variant=full` | **200 image/png 538566 B** |

### 清单（服务器 `~/quark-manifests`）

| 清单 | 文件数 | 体积 | 备注 |
| --- | --- | --- | --- |
| `costume.json` | 1407 | 9.8 MB | 缩略图，id 形如 `AUT-0004.webp` |
| `costume-full.json` | 1377 | 1302 MB | 原图，id 形如 `SPR-0002.png` |
| `pose.json` | 1423 | 21.7 MB | 缩略图 |
| `pose-full.json` | 1427 | 632.6 MB | 原图 |
| `portrait.json` | 1459 | 25.9 MB | 缩略图 |
| `handraw.json` | 278 | 8.8 MB | |
| `zhiguan-gallery.json` | 720 | 51.0 MB | |
| `gallery.json` | 11534 | 2289 MB | 大图库 |

**坑（重要）**：`thumb` 与 `full` 的**文件名不是同一套**（costume 缩略图是 `AUT-*.webp`，
原图是 `SPR-*.png`）。所以一个 variant 的 id 不能直接拿去请求另一个 variant。

### 缓存

- 磁盘 LRU：`~/openmuse/.openmuse/resource-file-cache`，实测 **16 MB / 462 个文件**
- 冷文件回源一次后落地；超上限按 mtime 淘汰；写缓存失败不影响本次响应
- 夸克桥：`quark-webdav.service`（`quarkdrive-webdav --host 127.0.0.1 -p 8080`）

### 服务器运维入口（同一次核实）

- `<DEPLOY_HOST>`（`<SERVER_IP>:<SSH_PORT>`，用户 `<DEPLOY_USER>`），已配免密 sudo
- 10 个用户级服务在跑：`openmuse`(8787) / `vnext-backend`(8789) / `moupian-worker` /
  `gugu-host` / `quark-webdav` / `model-hub` / `lighthouse-chromium` / `openclaw-gateway` 等
- 根分区 **41G/50G（86%）**

## 图库索引（桌面端图库页的数据源，2026-11-16 实测）

```
GET https://yuncai.site/muse/assets/resources/index.json     # 公开，无需令牌
→ 6068 条：[{id,title,cat,kind,thumb,full}]
```

实测分类：**衣服 1407 / 深度图 1439 / 发型参考 1499 / 创作资料 278 / 姿势参考 1439 / 项目文档 6**。
`thumb` / `full` 是**相对 API 基址**的路径（`/api/resources/file?...`）。

**踩坑（真机复现）**：直接把索引里的路径拼到站点根会 404 ——
`https://yuncai.site/api/...` ❌（nginx 只把 `/muse-api/` 剥前缀转给 openmuse）
`https://yuncai.site/muse-api/api/...` ✅
表现为图库页「已显示 120 张 ·图已加载 0 张 · 失败 25」。

## 桌面端图库页（2026-11-16 落地）

- 位置：左侧「素材库」→ 标签「图库」（第 3 个标签页）
- 数据：Rust 命令 `resource_index`（拉上面那份索引）；缩略图 `<img>` 直连 `https://yuncai.site/muse-api/...`
  - CSP 因此放开一处：`img-src` 增加 `https://yuncai.site`（`connect-src` 未放宽）
- 「带入创作」：Rust 命令 `resource_fetch_image(relative)` 下载到资产目录
  （白名单：只认 `/api/resources/file?` 且 source 在 6 个源里、路径不许 `..`/绝对路径），
  随后切到创作台并把本地文件当显式参考图
- 真机验证：图库页显示「全部 6068」与 6 个分类；缩略图加载 25/120（懒加载）；点「带入创作」后
  资产目录出现 `resource-18f1254c….png` **1,118,048 B**（与服务器 `AUT-0001.png` 字节数一致），
  创作台出现该参考图 chip

### 索引里的三种路径形态（2026-11-17 修正，真机踩过）

`/muse/assets/resources/index.json` 的 `thumb` / `full` **混着三种前缀**，拼接基址各不相同：

| 形态 | 条数 | 正确基址 | 例子 |
| --- | --- | --- | --- |
| `/api/resources/file?…` | 5,784 | `https://yuncai.site/muse-api` | `/api/resources/file?source=costume&variant=thumb&path=AUT-0001.webp` |
| `/handraw/001.webp` | 278（**创作资料**） | `https://yuncai.site/muse/assets` | `https://yuncai.site/muse/assets/handraw/001.webp` → 200 image/webp |
| `/resources/docs/README.md` | 6（**项目文档**） | `https://yuncai.site/muse/assets` | 200 `application/octet-stream` |

**踩坑记录**：早前一律按 `/muse-api` 拼，结果「创作资料」278 张全部 404、整类空白
（真机表现：切到该分类后一张图都不出来）。现在判据是「以 `/api/` 开头才算 API 路径，其余走静态根」。
「项目文档」是 `.md` 不是图片，界面改成文档占位（FileText 图标 + 「文档」），不再尝试当图片渲染。

## 提示词封面到底存在哪（2026-11-17 核对，别再猜）

用户印象里"夸克存过一份封面"。实测结论：**夸克存的是提示词数据，不是封面图**。

```
/yuncai-resources/prompt-library/   ← 只有 prompts.ndjson（26,934,451 B）
                                     其中 13,984 行、13,304 行带 coverUrl
                                     coverUrl 100% 指向 pub-54e40727ca014de0a7fecf608f7b0412.r2.dev
                                     相对/本地路径：0 条
```

也就是说：
- **数据**在夸克（`prompts.ndjson`）✅
- **封面图**只在 R2 上，夸克里没有任何一份副本 ❌（`/yuncai-resources/` 下 11 个目录都没有 covers 相关目录）

桌面端「看不到封面」还有一个独立原因：**CSP 没放行 r2.dev**。
`img-src` 原先只有 `'self' asset: blob: data: https://yuncai.site`，
2026-11-17 已补 `https://pub-54e40727ca014de0a7fecf608f7b0412.r2.dev`。
放行后**存在的 26% 能显示**；缺的 74%（9,852 条）源头就没有图，清单见
`docs/data/prompt-covers-missing-2026-11-16.csv`。

## 提示词库清理：只留有图的（2026-11-17 执行）

按「没有图片的全部清理掉」执行，判据是**真的能取到图**（不是"有 coverUrl 字段"）：

| 项 | 条数 |
| --- | --- |
| 清理前 | **13,984** |
| 保留（有图） | **3,452** |
| 清理：没有 `coverUrl` 字段 | 680 |
| 清理：`coverUrl` 源站 404 | 9,852 |
| 清理：坏行 | 0 |

- 脚本：`scripts/prune-prompts-no-cover.mjs`（默认 dry-run，`--apply` 才写）
- 备份：`~/openmuse/.openmuse/prompt-library/prompts.ndjson.bak-2026-11-17T08-30-32`（26.9 MB 原件）
- 写入方式：临时文件 + 原子 `mv`；服务端 60 秒缓存，**无需重启**
- 验证：`GET /muse-api/api/library/prompts` → `total: 3452`，18 个分类，条目均带封面

> 注意：被清掉的 9,852 条**源头本来就没有图**（不是我们弄丢的）。原始全量除本地备份外，
> 夸克 `yuncai-resources/prompt-library/prompts.ndjson` 也有一份完整副本。