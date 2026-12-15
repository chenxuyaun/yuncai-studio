# 提示词封面镜像进夸克（2026-11-17 实际执行中）

## 为什么做

封面图原先只在 R2 上有一份：

```
prompts.ndjson（13,984 行）里 13,304 条 coverUrl
  100% 指向 pub-54e40727ca014de0a7fecf608f7b0412.r2.dev
  相对/本地路径 0 条
```

源站一旦下线，这些封面就全没了 → 按用户要求**镜像进夸克**。

## 已经做了什么

脚本：`scripts/mirror-prompt-covers.mjs`（服务器上跑 `~/mirror-prompt-covers.mjs`）

- 逐条读 `prompts.ndjson` → GET 封面 → PUT 到网盘
  `/yuncai-resources/prompt-library/covers/<id>.<ext>`（经本机 quark-webdav `127.0.0.1:8080`）
- 已存在的跳过（可断点续跑）；源站 404 的记进 `missing`（这些**本来就没图**）；写入失败单独记
- 小样本实测（12 条）：**written 5 / missing 7 / error 0**，写入 997,193 B
- 取回验证：`covers/s002f90240c3681f7.jpg` → `JPEG 1200x1200`，197,878 B ✅

全量：13,304 条带封面的在跑，并发 10；报告落
`~/openmuse/.openmuse/prompt-library/cover-mirror-<日期>.json`。

**预期结果**：约 3,452 张能镜像（源站只有这么多），其余 ~9,852 条源站 404 ——
这些不是本次失败，而是**从一开始就没有图**（清单见 `docs/data/prompt-covers-missing-2026-11-16.csv`）。

## 镜像之后：怎么让桌面端优先用夸克里的图（补丁草案，**未应用**）

现在桌面端直接 `<img src="https://pub-….r2.dev/…">`。镜像完成后应改成：

**① 服务端加一个只读 source**（`apps/server/src/resource-files.ts`）

```diff
+  "prompt-cover": {
+    dirs: ["prompt-library/covers"],
+    variants: { thumb: "", full: "" },
+    // 只允许 <id>.<jpg|png|webp>，id 限定字母数字与 -_ 
+  },
```

（具体形状照抄该文件已有的 source 表；`path` 仍走既有白名单校验）

**② 客户端两级兜底**（桌面端 `prompt-card`）

```
先试 /api/resources/file?source=prompt-cover&variant=full&path=<id>.jpg
  ↓ 404（这张没镜像成功 / 源站本来就没有）
回落到 coverUrl（R2）
  ↓ 再失败
显示占位（现状）
```

这样：夸克有图就用夸克（不怕源站关站），夸克没有就仍显示 R2，两边都没有才占位。

**风险**：第 ① 步要改生产代码并重启 openmuse，需授权；② 只改桌面端，可先做。

## 顺带说明：图库那批早就在夸克

`/yuncai-resources/` 下 11 个目录（costume、costume-png、pose、pose-png、portrait、
portrait-png、handraw、zhiguan-gallery、gallery、prompt-library）——
图库的图**本来就是从夸克取的**（`/api/resources/file` 直读网盘），
真正只依赖外部源站的只有**提示词封面**。
