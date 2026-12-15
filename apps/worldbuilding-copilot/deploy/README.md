# 部署到独立子域名

本站是纯静态站点。构建后只需要一个静态根目录和 nginx，不需要 Node / 数据库 / 环境变量。

默认示例：`worldbuilding.yuncai.site` → `/var/www/worldbuilding-copilot`。

> **已上线（2026-12-11 12:05）**：`https://worldbuilding.yuncai.site/`。线上为用户源码基线的「海蓝纸船」界面 + 参考小说本地学样（TXT/MD/EPUB/DOCX/章节 JSON/工作台项目 JSON），设定分类为 7 类；项目库误选参考小说 JSON 会自动识别；待确认条目会在右栏显示计数与前 8 条。旧深色静态版备份在 `/var/www/worldbuilding-copilot.bak-20261210-211244`；源码基线迭代备份在 `...211456`、`...211712`、`...20261211-113325`、`...20261211-113738`、`...20261211-114257`、`...20261211-120506`。静态根 `/var/www/worldbuilding-copilot`，nginx 配置在 `/etc/nginx/sites-enabled/worldbuilding-copilot`，Let's Encrypt 证书有效期至 2027-03-10，certbot 续期 dry-run 通过。以下步骤保留为更新/迁移 runbook。

## 1. 本地构建

```bash
cd apps/worldbuilding-copilot
npm ci
npm test
npm run build
```

构建产物在 `dist/`。检查 `dist/index.html` 引用的 `assets/` 均存在。

## 2. DNS

为子域名添加 A / AAAA 记录，指向承载静态站的服务器。与 `horror.yuncai.site`、`kb.yuncai.site` 同级，通常只增加一条 A 记录。

## 3. 上传静态产物

先在服务器建目录（首次）：

```bash
sudo mkdir -p /var/www/worldbuilding-copilot
sudo chown -R "$USER":www-data /var/www/worldbuilding-copilot
```

在本地项目目录上传（不要加 `--delete`，避免误删服务器上尚未纳入构建的文件）：

```bash
rsync -av dist/ <user>@<server>:/var/www/worldbuilding-copilot/
```

如果使用 tar 打包（Windows 上 GNU tar 需要 `--force-local`）：

```bash
TAR_OPTIONS=--force-local tar -C dist -czf worldbuilding-dist.tar.gz .
scp worldbuilding-dist.tar.gz <user>@<server>:/tmp/
ssh <user>@<server> 'tar -C /var/www/worldbuilding-copilot -xzf /tmp/worldbuilding-dist.tar.gz'
```

## 4. nginx

```bash
sudo cp deploy/nginx.worldbuilding.conf /etc/nginx/conf.d/worldbuilding-copilot.conf
sudo editor /etc/nginx/conf.d/worldbuilding-copilot.conf
# 修改：server_name / root / ssl_certificate / ssl_certificate_key
sudo nginx -t
sudo systemctl reload nginx
```

首次没有证书时，先只启用 80 端口的 server 块（保留 `/.well-known/acme-challenge/` 到 `/var/www/letsencrypt` 的路由），再用 webroot 申请证书：

```bash
sudo certbot certonly --webroot -w /var/www/letsencrypt \
  -d worldbuilding.yuncai.site --non-interactive --agree-tos \
  --cert-name worldbuilding.yuncai.site
```

证书签发后再安装最终的 `nginx.worldbuilding.conf`（含 443、CSP、HSTS、ACME 续期路径），`nginx -t` 通过后 reload。本站不使用 `certbot --nginx` 自动改写，避免覆盖手写的安全头与缓存策略。首次部署实际使用的就是这条 webroot 路径；续期 dry-run 已验证通过。

## 5. 验收

```bash
curl -I https://worldbuilding.yuncai.site/
curl -s https://worldbuilding.yuncai.site/ | head
```

浏览器打开后检查：

1. 首页出现示例项目或空状态；控制台无报错。
2. 三栏工作台：分类树、对话/检查、底稿/待确认/风险。
3. 锁定一条设定生成版本；版本对比可打开；回滚需要确认。
4. 待确认项四种处理可用。
5. 参考档案可导入 TXT（或用 EPUB/DOCX 各一本）；生成候选进入待确认。
6. 导出 Markdown / JSON 可下载，内容完整。
7. 刷新页面后项目仍在；换域名前先备份，换域名后导入。
8. 手机宽度下出现「分类 / 对话 / 底稿」底部 Tab，无横向滚动。

## 6. 更新与回滚

发版：

```bash
npm run build
rsync -av dist/ <user>@<server>:/var/www/worldbuilding-copilot/
```

Vite 的 `assets/` 文件名带内容哈希，入口 `index.html` 不缓存，因此普通发版无需清 CDN。若需要保留上一版：

```bash
ssh <user>@<server> 'cp -a /var/www/worldbuilding-copilot /var/www/worldbuilding-copilot.bak-$(date +%F-%H%M)'
```

回滚时把备份目录恢复到静态根并 reload nginx。

## 7. 注意事项

- **不要在服务器上放模型 Key**。模型 Key 只存在用户浏览器的 `sessionStorage`，由浏览器直连模型服务。
- 站点没有服务端写入，nginx 不需要开放请求体；`client_max_body_size` 保持默认即可。
- AI 接口必须允许浏览器 CORS，并使用 HTTPS（本机 localhost 除外）。这属于用户侧配置，不影响站点静态可用性。
- IndexedDB 按 origin 隔离：从 `worldbuilding.yuncai.site` 换到另一个域名，旧项目不会自动出现。项目库「备份项目」→ 新域名「导入项目 JSON」。
- CSP 的 `connect-src https:` 是为了允许用户填写任意 HTTPS 兼容端点；如果只允许固定供应商，可收窄为具体域名。
