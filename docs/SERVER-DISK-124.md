# 服务器 124 磁盘盘点（2026-11-16，只读，未删任何东西）

## 现状

```
/dev/vda2   50G   41G   7.0G   86%   /
内存 1.9G（used 1.1G，available 812M）
Swap 9.9G（已用 3.0G）—— /swap.img 1.9G 已 100% 用满，/swapfile 8G 用了 1.1G
```

**结论：内存太小（1.9G）导致 swap 被吃满，磁盘又只剩 7G。** 两个问题互相牵连，
不是单纯"删点垃圾"能解决的。

## 占用清单（`du -shx`，按大小）

| 位置 | 大小 | 说明 | 可清？ |
| --- | --- | --- | --- |
| `/swapfile` | **8.1G** | swap，已用 1.1G | ❌ 在用 |
| `/swap.img` | **1.9G** | swap，**已 100% 用满** | ❌ 在用且吃紧 |
| `/var/lib/containerd` | **4.5G** | 容器镜像层 | ⚠️ 可 `prune` 无用镜像，需确认 |
| `/var/www/vnext` | 1015M | 前端产物 | ⚠️ 见下 |
| `/home/ubuntu/openmuse/node_modules` | 1.2G | 生产运行依赖 | ❌ 运行需要 |
| `/home/ubuntu/openmuse/explema` | 778M | `deepseek-harness` 482M + `handraw-style` 297M | ⚠️ 像是素材/样例，需确认 |
| `/var/www/yuncai` | 770M | 旧静态站 | ⚠️ 需确认是否还用 |
| `/var/www/openmuse` | 759M | 其中 `_expo` 204M | ⚠️ `_expo` 可能是构建缓存 |
| `/home/ubuntu/free_web_mcp` | 1.3G | 其它项目 | ❓ 你决定 |
| `/home/ubuntu/ten` | 982M | 其它项目 | ❓ |
| `/home/ubuntu/writers` | 708M | 其它项目 | ❓ |
| `/home/ubuntu/openmuse-backups` | **1.8G** | 7 份每日数据 tar（每份约 260M） | ✅ 保留最近 3 份可省 **约 1.0G** |
| `/var/lib/docker` | 1.4G | 镜像/卷 | ⚠️ 同上 |
| `/var/log` | 282M | journal 212M | ✅ `journalctl --vacuum-size=50M` 可省 **约 160M** |
| `/var/lib/apt` | 211M | 包缓存 | ✅ `apt clean` 可省 **约 200M** |
| `/home/ubuntu/backups` | 218M | 另一批备份 | ❓ |
| `/var/www/vnext` 里的旧产物 | **365M** | `dist.bak-20261103` 120M + `dist.old-20261102` 110M + `dist.prevswap` 55M + 其它 | ✅ 确认当前 `dist` 正常后可删 **约 285M** |

## 建议的三档动作（都需要你点头）

**A. 零风险、可立刻做（约省 1.4G）**
1. `journalctl --vacuum-size=50M` → 省 ~160M
2. `apt clean` → 省 ~200M
3. 备份只留最近 3 份（删 4 份旧的 openmuse-data-*.tar.gz）→ 省 ~1.0G

**B. 低风险、要确认一次**
4. 删 `/var/www/vnext` 里的 `dist.bak-*` / `dist.old-*` / `dist.prevswap`（确认当前 dist 正常）→ ~285M
5. `containerd` / `docker` 清理未使用镜像 → 视情况，几百 M 到几 G

**C. 需要你判断归属**
6. `free_web_mcp` 1.3G、`ten` 982M、`writers` 708M、`explema` 778M、`/var/www/yuncai` 770M
7. `/home/ubuntu/apps`、`aigc-studio-存档-20261028`、`grok2api-cli-oauth.tar` 等零散存档

## 更根本的问题

1.9G 内存 + 10 个常驻服务（openmuse / vnext-backend / moupian-worker / gugu-host /
quark-webdav / model-hub / lighthouse-chromium / openclaw-gateway …）**本身就很挤**。
即便清出 1.4G 磁盘，swap 打满导致的响应抖动不会消失。真要稳，得升内存或减少常驻服务。

## 本次操作边界

以上全部是 `du` / `df` / `free` / `swapon --show` / `journalctl --disk-usage` **只读命令**，
**没有删除、没有改动任何文件或服务**。
