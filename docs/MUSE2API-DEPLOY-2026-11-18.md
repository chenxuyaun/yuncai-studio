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

## 升级 v1.6.14 → v1.6.16（2026-12-17）

**为什么升**：不是「有新版本了随便升」，是**视频通道已经坏了**。

| 证据 | 内容 |
| --- | --- |
| 版本落后 | 服务器 1.6.14（11-24 发布，11-25 部署）→ 上游 v1.6.15（12-13）、v1.6.16（12-16，`999a956`） |
| 视频全挂 | `tasks.json` 最后 3 条 video 全 failed，最后一次成功 **12-09**；失败均为 `等待生成超时，未出现新的生成结果`、progress 卡 **40**、`elapsed 603s` |
| 图片正常 | 12-15 日志连续 `取到原图 2048x1152` → `POST /v1/images/generations 200`（故障只在视频通道） |
| 根因对应 | v1.6.15 适配 muse.ai **2026-12** 视频气泡改版（聊天里只渲染 `data-hatch-video-wrapper` 封面图，不再内嵌 `<video>`，1.6.14 干等一个永不出现的附件）+ 2026-12-13 新增的通道询问拦截 |
| 账号定时炸弹 | 6 账号 `hatch_vml`（48h）保活正常，但 `hatch_sess`（30 天）**1.6.14 不续** → 2027-01 中旬集体失效；v1.6.15 的 One-Tap 免密续签正是治这个 |

### 面板「检查更新」是假阴性——别信

`GET /admin/update/check` 打两个源，从 124 上实测：

| 源 | 结果 |
| --- | --- |
| `api.github.com/repos/.../commits` | **200**，正常拿到 `999a956` |
| `raw.githubusercontent.com/.../version.json` | **000（超时被墙）** |

`remote_version` 因此为空 → `has_update` 判 false → **面板不出现升级按钮**，但实际有更新。
升级后已写入 `data/.installed_sha`，本地 sha 与远端相等即 `has_update=false`；下次上游前进会自动变 true（`version.json` 的高亮文案仍会空，同因）。

### 升级步骤（绕过面板，手动 tarball）

为什么不用面板一键升级：本目录**不是 git 仓库**（`has_git:false`），一键接口会先 `git init` + fetch 再退 tarball；手动路径更可控、也不留 `.git`。

```bash
# 1. 备份代码（排除 .venv / data / __pycache__）
ts=$(date +%Y%m%d-%H%M); tar --exclude=.venv --exclude=data --exclude=__pycache__ \
  -czf /home/ubuntu/muse2api-backup-$ts.tar.gz -C /home/ubuntu muse2api
# 2. 拉目标提交归档（codeload 从 124 可达，200）
SHA=999a9561329ea47428e2f50b8704d8ece0bad809
curl -sSL -o /tmp/m2a.tgz https://codeload.github.com/czg86389-hub/muse2api/tar.gz/$SHA
mkdir -p /tmp/m2a-new && tar -xzf /tmp/m2a.tgz -C /tmp/m2a-new
# 3. 覆盖代码，严格保留 .env / data / .venv
rsync -a --exclude=.env --exclude=data --exclude=.venv --exclude=__pycache__ \
  /tmp/m2a-new/muse2api-$SHA/ /home/ubuntu/muse2api/
rm -rf /home/ubuntu/muse2api/__pycache__
printf %s $SHA > /home/ubuntu/muse2api/data/.installed_sha
# 4. 重启（见下方坑）
sudo systemctl restart muse2api
```

**前置**：`requirements.txt` 1.6.14 与 1.6.16 **完全一致** → 不动 `.venv`、不 pip install；扩展仍 1.0.3、油猴仍 1.1.2 → 客户端零改动；admin.html 子路径补丁在 11-25 那次升级已不存在，走 `muse.yuncai.site` 子域也不需要。

**坑：`Restart=on-failure` 不会自动拉起**。服务单元是 `Restart=on-failure`，而升级接口（`POST /admin/update/upgrade`）结尾是 `os._exit(0)`——退出码 0，systemd 判定为正常退出，**不会重启**。所以无论走面板一键接口还是手动覆盖，**都必须自己 `systemctl restart muse2api`**，否则服务停在那儿。

### 验证（升级当场实测）

| 检查 | 结果 |
| --- | --- |
| 版本落盘 | `version.json` = 1.6.16（2026-12-16），`data/.installed_sha` = 999a956 |
| 启动日志 | `【自动保活守护进程】已启动…（已启用 One-Tap 30d/90d 自动免密续签）` |
| 鉴权/账号 | `/healthz` 200；`/v1/models` 200（muse-spark / muse-image / muse-video）；6 账号全 `ok:true` |
| One-Tap 续签 | 4 个账号当场 `已自动续签 30 天 hatch_sess 与 90 天 one_tap`；1 个 `invalidNonce` 自动剔除令牌、继续用现有 hatch_sess |
| 文生图 | `POST /v1/images/generations`（3:2, b64）→ **200 / 131s**，1,029,510 字节真 WEBP，1536×1024 |
| 图生视频（生产形状） | `{duration:5, size:"16:9", images:[data-uri]}` → queued→processing(40)→ **completed / 131s**，progress 100；成片 11,123,788 字节，`ffprobe`：**h264 1280x720 5.000s** |

升级前同一条图生视频链路：603 秒超时、progress 卡 40、零产物 —— **同一账号池，仅版本不同**。

### 遗留与建议

- **内存顶格**：升级前那个进程生命周期内 `memory peak 700.1M`、`swap peak 581.9M` —— 正好撞上 `MemoryMax=700M`。生成时 Chromium 吃内存，建议把 `MemoryMax` 提到 `900M`（机器 1.9G，当前可用 800M+），否则高负载下会 OOM/换页拖慢出片。
- **磁盘 90%**：`~/muse2api/data` 已 846M（media 为主），另有 `~/openmuse` 2.9G、`~/openmuse-backups` 705M 可以清。1.6.15 起支持 `MUSE2API_MEDIA_RETENTION_DAYS` 自动清理超期媒体，建议启用。
- **剩下的 `invalidNonce` 账号**：免密令牌在外部失效，1.6.16 会自动剔除令牌并继续用现有 `hatch_sess`；若该账号将来掉线，仍需手动重导一次。

## 资源与磁盘加固（2026-12-17 同日第二轮）

上面两条遗留当场做掉了。

### 1. MemoryMax 700M → 900M

| 项 | 值 |
| --- | --- |
| 单元文件 | `/etc/systemd/system/muse2api.service`，`MemoryMax=700M` → `MemoryMax=900M` |
| 单元备份 | `/etc/systemd/system/muse2api.service.bak-20261217-1217` |
| 生效 | `systemctl daemon-reload` + `restart`（约 5 秒不可用，任务队列为空时操作） |

**为什么必须改**：日志里旧进程（生命周期 2min44s）`Consumed 700.0M memory peak` —— 精确等于 `MemoryMax`，说明它一直在硬顶上限跑。`MemorySwapMax` 是 `infinity`，所以超限不会被 OOM kill，而是**疯狂换页**（同一进程 `swap peak 263.9M`，更早一轮 581.9M）——这正是出图从 27 秒劣化到 131 秒的嫌疑。

改后实测：单次文生图 `MemoryPeak=916344832`（874MiB）< `MemoryMax=943718400`（900MiB），峰值降到上限以内、不再顶格换页，**耗时从 131s 回到 27s**。

> ⚠️ 900M 对当前负载是**够用但偏紧**（峰值占 97%）。若视频高峰期出现明显变慢，可再提到 `1.1G`；但**宿主机只有 1.9G 总内存且 swap 已用 2.5G**，往上调是把压力转给 swap，别一步到 1.5G+。

### 2. 媒体自动回收：`MUSE2API_MEDIA_RETENTION_DAYS=14`

`.env` 追加一行（`.env` 备份 `.env.bak-20261217-1217`，原 md5 `9d0dfc36…`，改后 `5a4b07cb…`，原有键一个未动）。

清理实现在 `app.py::_cleanup_storage_sync()`：`mtime` 早于 N 天的 `data/media/*` 会被删除并同步清缩略图；`0` = 关闭。触发时机是**每次启动后 1 秒**跑一次，另外跟随保活循环周期执行。

实测：重启即打出 `【存储回收】已清理临时下载目录 0 项，超期媒体 473 项`，`data/media` **846M → 170M**（720 个文件 → 247 个），保留期内媒体仍可正常取（`GET /v1/media/<name>` 200，字节数一致）。

> 取 14 天是因为桌面端拿到成片后会立刻下载到本机 `<dataDir>/videos/`，服务端只是中转缓存；如需更省可降到 7 天。

### 3. 删除过期备份

`~/openmuse-backups/` 是 openmuse 的每日 04:30 数据快照（每天 350M 左右，**不是 muse2api 的**）。删掉 `openmuse-data-20261216-0430.tar.gz`（352M），保留当天最新的 `openmuse-data-20261217-0430.tar.gz`（353M）。

> 注意：crontab 里能看到 `pg-backup.sh`（03:30）、`free-web-mcp-backup.sh`（04:30）、`tg-backup-daily.sh`（04:45），**openmuse 的备份任务不在这份 crontab 里**（另有来源），所以它不会自动清理旧包——要长期控制磁盘得给它加保留份数。

### 加固后总览

| 指标 | 加固前 | 加固后 |
| --- | --- | --- |
| 根分区 | 43G/50G，**90%**，剩 4.8G | 42G/50G，**88%**，剩 5.9G |
| `data/media` | 846M / 720 文件 | 170M / 247 文件 |
| `openmuse-backups` | 705M / 2 份 | 353M / 1 份 |
| `MemoryMax` | 700M（撞顶换页） | 900M（峰值 874MiB 内） |
| 文生图耗时 | 131s（顶格期） | 27s |
| 版本 / 服务 | 1.6.16 / active | 1.6.16 / active，6 账号 ok，外网子域 200 |

### 回滚

```bash
sudo cp /etc/systemd/system/muse2api.service.bak-20261217-1217 /etc/systemd/system/muse2api.service
sudo systemctl daemon-reload && sudo systemctl restart muse2api
cp /home/ubuntu/muse2api/.env.bak-20261217-1217 /home/ubuntu/muse2api/.env && chmod 600 /home/ubuntu/muse2api/.env
# 代码回滚：tar -xzf /home/ubuntu/muse2api-backup-20261217-1150.tar.gz -C /home/ubuntu
```
