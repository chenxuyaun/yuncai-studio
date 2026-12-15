# 服务器补丁草案：让 `/api/resources/file` 也接受 HEAD（2026-11-17 起草，**未应用**）

## 现象

同一资源地址：`GET` → 200，`HEAD` → **401**。

```
GET  https://yuncai.site/muse-api/api/resources/file?source=costume&variant=full&path=AUT-0026.png → 200 image/png 927121B
HEAD 同上                                                                                            → 401
```

## 原因

`~/openmuse/apps/server/src/app.ts:449` 的公开豁免只认 `GET`：

```ts
const publicResourceFile = c.req.method === "GET" && c.req.path === "/api/resources/file";
```

`HEAD` 落到 `auth.owner(...)` 分支，没带令牌就 401。

## 补丁（一行）

```diff
--- a/apps/server/src/app.ts
+++ b/apps/server/src/app.ts
@@
-    const publicResourceFile = c.req.method === "GET" && c.req.path === "/api/resources/file";
+    // HEAD 也要放行：探活/预取常用 HEAD，只放行 GET 会让它们误判"无权限"。
+    const publicResourceFile =
+      (c.req.method === "GET" || c.req.method === "HEAD") &&
+      c.req.path === "/api/resources/file";
```

同时确认路由处能响应 HEAD（Hono 的 `app.get` 默认也处理 HEAD；若实测不行，
需要显式 `app.on(["GET", "HEAD"], "/api/resources/file", handler)`）。

## 应用步骤（需要授权；会影响线上服务）

```bash
ssh <DEPLOY_HOST>
cd ~/openmuse
cp apps/server/src/app.ts apps/server/src/app.ts.bak-$(date +%Y%m%d-%H%M%S)
# 手工按上面 diff 改一行
npm run build --workspace apps/server   # 或项目既有构建命令
systemctl --user restart openmuse
# 验证
curl -s -o /dev/null -w "HEAD %{http_code}\n" -I "https://yuncai.site/muse-api/api/resources/file?source=costume&variant=full&path=AUT-0026.png"
curl -s -o /dev/null -w "GET  %{http_code}\n"   "https://yuncai.site/muse-api/api/resources/file?source=costume&variant=full&path=AUT-0026.png"
```

**风险**：重启 `openmuse` 会短暂中断 API（含创作任务 worker 所在进程）。建议在没人用时做。

## 替代方案（不改生产代码）

桌面端和脚本**一律用 GET 探活**（`fetch(url, { method: "GET" })` 或 `curl -s -o /dev/null -w %{http_code}`）。
本次巡检脚本 `scripts/audit-prompt-covers.mjs` 对封面用的是 `HEAD`，但目标是 `r2.dev` 静态文件，不受影响。