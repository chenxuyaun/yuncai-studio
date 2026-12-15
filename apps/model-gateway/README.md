# 云章 · 模型网关（yuncai-model-gateway）

本地单进程服务：**自己的模型配置 + OpenAI 兼容端点 + 写作参考知识库**。
不依赖云章是否打开；只绑 `127.0.0.1`。

## 它能做什么

- **模型配置页**（浏览器打开 `http://127.0.0.1:8799/`）：添加/编辑/删除模型服务、保存密钥、测试连通、设默认。
- **OpenAI 兼容端点**：
  - `GET /v1/models`
  - `POST /v1/chat/completions`（含 `stream: true` SSE）
  - `POST /v1/embeddings`
  - `POST /v1/responses`（含流式事件 `response.created` / `response.output_text.delta` / `response.completed`）
  任何支持 OpenAI 接口的工具（Cherry Studio、Cline、脚本）把 Base URL 指到 `http://127.0.0.1:8799/v1`，Key 填配置页里的令牌即可。
- **写作页**（`http://127.0.0.1:8799/write`）：对话式写作，可开「参考知识库」，右侧显示本次命中的参考片段。
- **写作参考知识库（BM25）** 三源：
  1. 小说语料库：`<数据目录>/kb/corpus.jsonl`（每行 `{"title","text"}`；也可在配置页填自定义路径）；
  2. 自己的作品/设定：只读扫描 `%LOCALAPPDATA%\云章\saios\novels.db`；
  3. 写作方法论：配置页里的文档目录（默认仓库 `docs/`，只收 `.md/.txt`）。
  配置页「重建索引」后，聊天请求带 `x-reference: on` 时会检索 top5 片段注入 system 提示，并在响应头 `x-references-b64` 返回引用清单。

## 构建与启动

```bash
cargo build --release -p yuncai-model-gateway
./target/release/yuncai-model-gateway        # Windows: target\release\yuncai-model-gateway.exe
```

- 端口默认 `8799`，`YC_GATEWAY_PORT` 可覆盖。
- 数据目录默认 `%LOCALAPPDATA%\云章\model-gateway`，`YZ_GATEWAY_DATA` 可覆盖（验收脚本用它隔离）。
- 首次启动会**只读导入**云章「模型中心」里已有的服务清单（密钥不复制，仍从系统凭据库读取，目标名 `YunZhang/Model/<id>`）。
- 网关访问令牌：首次启动生成，存系统凭据库 `YunZhang/Gateway/Token`，配置页可查看/复制/重置（重置后重启生效）。

### 开机自启（可选）

把 `target\release\yuncai-model-gateway.exe` 的快捷方式放进
`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` 即可。

## 接入示例

```bash
curl http://127.0.0.1:8799/v1/chat/completions \
  -H "Authorization: Bearer <配置页里的令牌>" \
  -H "Content-Type: application/json" \
  -H "x-reference: on" \
  -d '{"model":"你的模型","messages":[{"role":"user","content":"续写雨夜书店的第七次敲门"}]}'
```

## 验收

```bash
cargo test -p yuncai-model-gateway
node apps/model-gateway/scripts/acceptance.mjs
```

验收用确定性假上游覆盖：令牌 401、models、chat 非流式/流式、embeddings、responses 非流式/流式、知识库重建与检索、`x-reference` 注入与引用头。

## 边界

- 不改蛙蛙写作本体、不劫持任何第三方服务的接口。
- 不改云章 UI/行为；只读共用其模型清单、密钥目标名与作品库。
- 第一版不做多用户、计费、代理池、管理后台。
