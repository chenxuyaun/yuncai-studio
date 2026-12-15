# yuncai-knowledge —— AKOS 第一期（Source / Curation / Retrieval / Evaluation）

yuncai.site 知识库的**唯一事实源**在这里（git），服务器只是发布目标。
方案与验收标准：[`docs/AKOS-PLAN-2026-11-20.md`](../../docs/AKOS-PLAN-2026-11-20.md)。

## 目录

| 路径 | 是什么 | 谁写 |
| --- | --- | --- |
| `raw/` | 原始文档（6 篇，从服务器拉回的原始记录，**只读**，不改写） | 人 / Agent 拉取 |
| `wiki/` | 编译产物（主题页，只导航不复制细节，断言带 `[[source: raw/xxx.md#Lnn]]` 溯源） | 编译流程 |
| `meta/` | 索引与健康报告（`health.json` 由 `tools/check.mjs` 生成） | 工具生成 |
| `search/` | 检索服务（Node ≥22，BM25 + 中文 bigram，部署到服务器 `/opt/yuncai-knowledge/`） | 开发 |
| `tools/` | `check.mjs`（健康检查）、`deploy.mjs`（部署编排）、`remote-install.sh`（服务器端安装） | 开发 |

线上地址（部署后）：

- 原始文档：`https://yuncai.site/muse/assets/resources/docs/<NAME>.md`
- wiki 页：`https://yuncai.site/muse/assets/resources/wiki/<NAME>.md`
- 检索：`https://yuncai.site/knowledge/search?q=...`（另有 `/knowledge/doc/<id>`、`/knowledge/graph`、`/knowledge/health`）

## 部署

前置：本机 `DEPLOY_HOST` 免密 SSH 可达；服务器 `sudo -n` 免密；服务器有 nvm node v22
（部署脚本会校验）。nginx 的 `/knowledge/` location 是一次性手工步骤（见
`deploy/nginx/yuncai-knowledge.conf` 注释），装好后 `deploy.mjs` 每次都会实测验证。

```sh
node knowledge/tools/check.mjs                 # 健康检查，红了不能部署
node knowledge/tools/deploy.mjs --dry-run      # 看会部署什么
node knowledge/tools/deploy.mjs                # 部署：raw+wiki+检索服务+systemd
```

`deploy.mjs` 做的事：先跑 `check.mjs`（非全绿直接终止）→ scp 暂存到服务器
`/tmp/yuncai-knowledge-stage/` → 执行 `remote-install.sh`（sudo 拷入
`/var/www/openmuse/assets/resources/{docs,wiki}/`、按清单清理服务器上多余文件、
安装检索服务到 `/opt/yuncai-knowledge/`、重载 `yuncai-knowledge.service`）→
sha256 逐文件比对 + 本机经公网访问 `/knowledge/health` 实测。

回滚：`git revert` 后重新 `deploy.mjs`——服务器文件清单永远等于 git 清单。

## 约束（改代码前先读）

- `raw/` 是原始记录：**不就地改写**，修订走「拉新版覆盖 + git 记录差异」。
- wiki 文件名一律 ASCII（`workflow-creation.md` 这类）：云章 Rust 侧
  `is_safe_relative_path` 只放行 ASCII 路径段，中文文件名会被桌面端拒绝。
- wiki 只做导航与综合：公式 / 参数 / 序列链接回 `raw/`，不复制；
  每个内容块带 `[[source: raw/xxx.md#Lnn]]`；冲突显式写 `> ⚠️ 冲突：`。
- 检索服务内存上限 300M（服务器 1.9G 内存偏紧，systemd `MemoryMax=300M`）。
- AKOS 分期边界：不做向量库 / 图谱 / Memory（方案 §5），`/graph` 只返回占位。
