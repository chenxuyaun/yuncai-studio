# 云章 AI 导演热更新中心（`director-hub`）

- **零第三方依赖**（纯 Node 20+ 内置模块）
- **零视频/图片落盘**（总磁盘占用 < 50 MB，只存 KB 级导演策略 JSON 与发布复盘文本）
- 随时在云主机启动：

```bash
PORT=18740 DIRECTOR_ADMIN_TOKEN=your-secret node services/director-hub/server.mjs
```

### 接口
- `GET /api/health`：健康检查
- `GET /api/directors`：拉取 5 位 AI 导演热更新配置
- `PUT /api/directors`：更新导演策略（需 `Authorization: Bearer <DIRECTOR_ADMIN_TOKEN>`）
- `POST /api/feedback`：写入抖音/小红书发布后数据复盘（播放/点赞/收藏）
