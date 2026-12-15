# MUSE2API 部署记录（124 服务器，2026-11-18）

把 `explame/muse2api`（muse.ai 网页端逆向桥，OpenAI 兼容）部署到 124 服务器，
作为云章的**免费图片/视频生成通道**。对应接入代码见提交 `433fbaa5`。

## 部署形态

裸机 systemd（不是 Docker——磁盘 86% 只剩 6.8G，镜像要 1G+；裸机 venv 只占 63MB）。

| 项 | 值 |
| --- | --- |
| 位置 | `/home/ubuntu/muse2api`（app.py + .venv + data/ 运行时生成） |
| 服务 | `muse2api.service`（systemd，`User=ubuntu`，`MemoryMax=700M`，崩溃自动重启） |
| 启动 | `.venv/bin/uvicorn app:app --host 127.0.0.1 --port 18610`（app.py 无 `__main__`，必须 uvicorn） |
| 浏览器 | 服务器已有 `/usr/bin/google-chrome`（`.env` 里 `MUSE2API_CHROMIUM` 指向它） |
| 鉴权 | `MUSE2API_KEY=m2a_…`（存在服务器 `~/muse2api/.env`，chmod 600；填进云章模型中心） |
| 并发 | `MUSE2API_CONCURRENCY=1`（1.9G 内存机器，保守起步） |
| 外网 | `https://yuncai.site/muse2api/…` → nginx `location ^~ /muse2api/` 反代（rewrite 去前缀；`client_max_body_size 200m` 按上游 README 要求；SSE/长任务关缓冲、900s 超时） |

## 管理入口

- 管理面板：`https://yuncai.site/muse2api/admin?key=<MUSE2API_KEY>`
- 云章模型中心填：地址 `https://yuncai.site/muse2api/v1`，密钥 `m2a_…`
  （「文生图」与「视频生成」各加一条，同一地址同一 key；「用于出图」选图片那条）

## 导入 muse.ai 账号（激活生成能力）

1. 本地浏览器装导号扩展：`explame/muse2api-extension.zip`（已打包；Chrome → 扩展 →
   开发者模式 → 加载已解压 / 或拖 zip；无痕窗口要在扩展详情里允许）
2. 浏览器登录 [muse.ai](https://muse.ai)
3. 点扩展图标，填服务地址 `https://yuncai.site/muse2api` 和 `MUSE2API_KEY`，一键推送登录态
4. 管理面板里确认账号在线；之后即可出图/生视频

## 已验证（部署当场实测）

| 检查 | 结果 |
| --- | --- |
| systemd 服务 | active，admin 页 200，内存 56MB（空闲态） |
| 鉴权 | 无 key → 401；带 key → `/v1/models` 列出 muse-spark/muse-image/muse-video |
| 生图（无账号） | 502 `没有可用的生成账号` —— 明确报错不挂死 |
| 生图（带 `aspect_ratio`） | 参数解析正常（422 无、落到等账号的 502）——云章 `OpenAiImageProvider` 请求形状兼容 |
| 视频（无账号） | 提交 200 返回 task id + `queued`；轮询 → `failed` + `error:"没有可用的生成账号"` —— 云章轮询会把失败如实上屏 |
| 外网 HTTPS | `https://yuncai.site/muse2api/v1/models` 200；无鉴权 401 |

## 已知边界

- **稳定性取决于 muse.ai 改版**（上游逆向，v1.6.11 还在跟适配）；账号会话约 48h，到期要重导
- 服务器内存 1.9G 且常驻服务多：`MemoryMax=700M` 保护；Chromium 生成时吃内存，若频繁 OOM
  可清理 `openmuse-backups`（1.9G）腾 swap 空间（当前 swap 9.9G 充足）
- 磁盘 86%：muse2api 生成媒体落在 `~/muse2api/data/media`，会持续增长——定期清理或后续挂对象存储
- 服务升级：上游 README 说面板有一键升级；裸机部署用 `git pull`（如有仓库）或重新上传打包件

## 部署后修复：管理页绝对路径在子路径反代下断裂（2026-11-18 当天）

**现象**：管理页点「⬇ 下载 muse2api-extension.zip」报 Chrome「失败 - 未知服务器错误」。

**根因**：admin.html 里所有链接和 `fetch()` 都是**绝对根路径**（`/admin/...`）。
用户从 `https://yuncai.site/muse2api/admin` 进入管理页后，页面自己发出的
`/admin/extension` 请求落在**域名根**——被 saiOS 的兜底正则
`location ~ ^/(…|admin|…)(/|$)` 截到 `proxy_pass :5000`（该服务未运行）→ 502。

**修复**：nginx 增加一条 `location ^~ /admin/`（前缀匹配 + `^~` 阻止正则检查，
优先于 saiOS 正则）转给 18610。已核对域名根 `/admin/` 无其它服务占用
（saiOS 的 :5000 当前未运行；真要用时它有完整路径集合可改）。

**验证**：`https://yuncai.site/admin/extension` → 200 application/zip 12KB；
`/admin/status` 200；`/muse2api/v1/models` 仍 200（互不影响）。

> 管理页进法不变：`https://yuncai.site/muse2api/admin?key=<KEY>`。
> 「BASE URL（填进扩展）」栏会显示正确的外网地址。

## 追加修复（同日第二轮）：管理页 401 与生图 404

**现象 1**：管理页顶部提示「API Key 未填写或填写错误」，账号池加载不出。
- 根因：admin.html 的 KEY 取值是 `localStorage('muse2api_key')` **优先于** URL `?key=`。
  浏览器在 yuncai.site origin 下残留过旧 key（哪怕 URL 带了正确 ?key= 也被无视）→ 全部管理 API 401。
  `/admin/update/check` 恰好是公开端点（无鉴权），所以「检查更新」一直 200，更迷惑人。
- 修复：服务端补丁 admin.html——URL `?key=` 显式提供时**覆盖** localStorage。
- 用户侧立即可用的替代法：地址栏进 `chrome://settings/siteData` 删 yuncai.site，或先打开
  无痕窗口进管理页。

**现象 2**：管理页「在线生图测试」点生成报 404（`/v1/images/tasks` 落在域名根，无转发）。
- 修复：nginx 增补 `location ^~ /v1/` → 18610（域名根裸 `/v1/` 核对过无冲突：
  现有的是 `/api/v1/*`、`/llm/v1`、`/v1-`，互不相撞）。

**顺带修**：管理页「BASE URL（接口地址）」显示 `location.origin + '/v1'`，在子路径反代下
少了 `/muse2api` 前缀——用户照着复制会配出错误地址。已改为按当前路径自动推导前缀。

**验证**：`POST /v1/images/tasks`（域名根）→ 200 返回 task id（无账号时随后如实 failed）；
`/muse2api/v1/models` 200 不受影响；管理页源码含 `_urlKey` 补丁。

> **给云章的配置结论**：模型中心里填的地址是
> `https://yuncai.site/muse2api/v1`（带前缀，走已验证的正规反代路径）。
> 域名根的 `/admin/*`、`/v1/*` 只是管理页自用的兜底，不作为下游接入推荐。

## 第三轮：401 自愈重试（URL key 自动替换）与补丁备份（2026-11-18）

用户刷新后仍报 401——浏览器缓存了旧 HTML（或从无 `?key=` 的入口进入，localStorage 残留依旧生效）。

**追加补丁**：admin.html 的 `api()` 401 分支增加**自愈重试**——URL 显式带 `?key=` 且与当前 KEY
不同时，自动用它替换重试一次；成功则更新 localStorage 与输入框，仍 401 才报错。
即：**只要从带正确 `?key=` 的链接进管理页，旧残留会被自动纠正，无需手动清缓存**。

**补丁清单（服务器 admin.html，共 3 处，备份在 `docs/patch/muse2api-admin-patched-2026-11-18.html`）**：
1. KEY 初始化：URL `?key=` 优先于 localStorage
2. `api()` 401 自愈重试（上述）
3. BASE URL 显示按当前路径推导前缀

**关于「更新仓库」**：不需要。`explame/` 在 .gitignore 里（本地参考副本，不入库）；
服务器代码 = 上游 v1.6.11 + 上述 3 处补丁，重部署时用备份文件覆盖 `admin.html` 即可。
上游如果发新版本，面板一键升级会覆盖 admin.html——届时需要重新套用补丁（备份文件在 docs/patch/）。

## 第四轮（同日）：子域 muse.yuncai.site —— 管理页路径问题的治本方案

**为什么**：子路径反代下 admin.html 的绝对根路径需要两条 nginx 兜底 + 自愈补丁才能工作，
依然别扭（首次进入必须拼 `?key=`、缓存旧 HTML 会踩 401）。

**方案**：独立子域 `muse.yuncai.site` → 18610。服务独占域名根，admin.html 的
`/admin/*`、`/v1/*`、`/cookie-helper` 全部天然成立，任何兜底都不再需要。

**实施**：
- 用户在 DNS 加 A 记录 `muse → <SERVER_IP>`
- nginx 新 server 块（`sites-available/muse.yuncai.site`）：80（ACME 验证 + 跳转）+ 443（TLS）
- 证书：certbot webroot `/var/www/muse` 签发，`--dry-run` 续期演练通过（certbot.timer 自动续）

**验证（外网实测）**：
- `https://muse.yuncai.site/admin` → 200（无 key 也能打开页面，key 输一次存 localStorage）
- `http://…` → 301 跳 HTTPS
- `/v1/models`（根路径）→ 200
- `/admin/status` → 200
- `/admin/extension` → 200 application/zip（原报错路径，现在天然正确）

**最终推荐入口（替换此前所有写法）**：
| 用途 | 地址 |
| --- | --- |
| 管理页 | `https://muse.yuncai.site/admin`（首次打开后在页面里填一次 API Key） |
| 云章模型中心 | `https://muse.yuncai.site/v1` |
| 扩展 BASE URL | `https://muse.yuncai.site` |

> 此前的 `yuncai.site/muse2api/...` 路径、nginx /admin /v1 兜底与 admin.html 自愈补丁
> **全部保留**——它们继续服务旧入口，子域是更干净的正选。probe 测试账号已清理。

## 端到端真实生成验证（2026-11-19，全部通过）

账号导入后（4 个 muse.ai 账号，全部走本机 mihomo 代理，会话有效、免费额度 0%）：

| 链路 | 结果 |
| --- | --- |
| **文生图** | `POST /v1/images/generations`（3:2, b64_json）→ **HTTP 200 / 28 秒**，返回真 WEBP 50KB（`RIFF…WEBP` 魔数确认） |
| **文生视频** | `POST /v1/videos`（5s, 16:9）→ queued → processing → **completed / progress 100**，产物 4.84MB 真 MP4（ISO Media 魔数确认） |
| 云章接入 | model-providers.json 追加「Muse 免费出图」（image）与「Muse 免费视频」（video）两条，base `https://muse.yuncai.site/v1`；key 写入凭据管理器 `YunZhang/Model/<id>`（CredWriteW 与 Rust 同 API，写后读回验证一致）；`imageId` 已指向 Muse |
| 样张 | 桌面「Muse 生成验证」文件夹（庭院真图.webp + 枫叶真视频.mp4） |

**接入即用**：打开云章 → 创作空间直接生成（免费通道已设为默认出图）；视频页「AI 生成」
自动优先走 Muse。火山方舟条目保留，需要付费高质量时在模型中心切回。

**运维备忘**：4 账号每周免费额度各自独立（10 亿 token/周，周四/周五重置）；
代理 = 服务器本机 mihomo（`:7897`，Basic 认证 yuncai/…），账号导入时经
管理 API `proxy.server` 写入，失败不静默直连。媒体文件在 `~/muse2api/data/media/`
会持续增长，注意磁盘（当前 86%）。