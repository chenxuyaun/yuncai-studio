# 对话生图结果回填状态接口（2026-11-26）

## 目标与边界

为另一位前端开发者提供一个会话级、只读的生图任务状态接口：会话页面可轮询真实任务账本，知道某个审批后创建的生图任务是否完成、结果文件是否仍存在，以及是否可进入下一步回填。接口不返回本地文件路径、不修改作品，也不绕过现有审批。

本轮仅修改 Rust 后端、HTTP RPC/Tauri IPC 注册、无界面验收脚本和本调研记录；不涉及前端和桌面窗口验收。

## 公开资料与 GitHub 参考

- ComfyUI 官方[服务端路由文档](https://github.com/Comfy-Org/docs/blob/main/development/comfyui-server/comms_routes.mdx)说明 `/prompt` 返回任务 ID 与队列信息、WebSocket 用于观察执行事件、`/history/{prompt_id}` 用于查询完成结果。云章的任务查询也应把持久任务账本当成最终状态来源，而不能把“收到完成事件”直接等同于结果已经可用。
- ComfyUI 官方[WebSocket 示例](https://github.com/Comfy-Org/ComfyUI/blob/master/script_examples/websockets_api_example.py)在收到执行事件后继续读取 history 并取回输出，支持“异步状态与成品存在性分开核验”的做法。
- 单独 GitHub 检索确认了上述官方文档和示例的实现边界；未复制代码、未引入依赖，也未增加第二套任务账本。

## 云章现状与决定

- `dialogue_agent` 已在审批后调用实际生图 Worker，并将 `jobId → threadId/runId/projectId/workKey/targetId/kind` 写入 `saios/pending_image_jobs.json`。
- `query_job`/`job_by_id_of` 会消费 Worker 事件并回读主 `jobs-ledger.json`，支持进程重启后的任务对账；绑定会话和主任务账本本来就是分开的，因此回填入口需要按 `threadId + projectId` 安全连接两者。
- 选择新增共享 Rust 逻辑 `dialogue_pending_image_jobs`，由 Tauri 和 HTTP Bridge 共用。它校验会话当前项目/作品绑定，限制单次最多返回 256 条，仅返回该会话的任务摘要，并在每次查询时从主账本刷新状态。
- `readyToApply=true` 仅在主任务账本状态为「完成」且结果文件仍存在时成立；不返回绝对路径。失败、取消、未知账本任务如实呈现。查询不消费 pending 绑定。
- 写入仍复用已有审批票据、基线版本冲突校验和对应媒介工作室；本接口不执行自动回填。旧绑定记录若没有 `threadId` 不会被错误地展示给某个会话。

## 前端调用契约

调用 Tauri IPC 或 POST `/api/saios/rpc/saios_dialogue_pending_image_jobs`：

```json
{
  "threadId": "dlg-…",
  "projectId": "wsp-…",
  "workKey": "可选的目标作品 key"
}
```

响应包含 `threadId`、`projectId`、`workKey`、`total`、`returned`、`truncated`、`readyCount`、`failedCount`、`jobs[]` 和 `writeRequiresApproval: true`。任务摘要包含 `jobId`、`runId`、`kind`、`targetId`、`outputType`、`status`、`readyToApply`、`message` 等安全字段；不含 `resultPath`。错误项目或作品绑定会拒绝请求，而不是返回其他范围的数据。

推荐由会话前端在会话可见时轮询此 RPC；当 `readyToApply` 为真时提供下一步动作，由媒介工作室按现有审批流程预览与回填。纯聊天消息/视频消息列表的缩略图展示仍由前端依据 `DialogueMessage.media[].kind/status` 决定，纯文本对话不需要虚构封面。

## 无界面验证

- 新增 `apps/studio/scripts/dialogue-pending-image-jobs-acceptance.mjs`：启动隔离 `saios_server`，用本地 mock Worker 生成两张真实任务产物，把两条会话绑定记录写入隔离账本，再验证任务状态刷新、结果文件核验、同项目下会话隔离、跨项目/跨作品拒绝、缺参数拒绝，以及查询不会删除 pending 绑定。
- 该脚本不控制浏览器/桌面、不调用真实模型或付费媒体服务。真实窗口验收留待用户明确授权后，与其它接入功能集中执行。

## 追加：任务已提交但待回填关联写失败

- **触发条件**：Worker 已接收任务并返回任务 ID，但 `pending_image_jobs.json` 因权限、磁盘或替换失败而无法保存关联。
- **风险**：若把关联写失败当成整个审批失败，用户可能重试并重复下单；若仅忽略错误，任务会从本对话待回填列表消失。
- **公开资料与 GitHub 参考**：AWS 的 [Transactional Outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html) 说明跨存储/外部副作用的双写需要持久化协调；Temporal 的 [Activity 定义与幂等性](https://docs.temporal.io/activity-definition) 要求长任务重试具备幂等语义。GitHub 参考：[AWS transactional-outbox-pattern](https://github.com/aws-samples/transactional-outbox-pattern) 与 [Temporal idempotency patterns](https://github.com/temporalio/skill-temporal-developer/blob/main/references/core/patterns.md)。
- **本地判断**：任务账本与待回填绑定分别落在 `jobs-ledger.json` 和 `pending_image_jobs.json`；当前审批会持久保存 `external_job_id`，但绑定失败后没有可靠的跨文件原子恢复协议。回填后绑定会被移除，因此按“run 有 job ID、pending 中没有”自动补回可能复活已处理任务。
- **决定**：本轮不盲目自动补挂，也不把已提交任务回报为可重试失败。三个审批生图路径现在保留 `task_created` 和任务 ID，并在正文追加明确警告：不要重复提交、关联写入失败、当前待回填列表暂不可见。以后若要自动修复，应先把任务与绑定合并到同一权威账本，或增加含“已回填”终态的幂等 outbox，而不是依赖两个 JSON 文件猜测状态。
- **验证**：新增纯函数单测锁定正常路径原文不变，以及失败提示包含任务 ID、禁止重复提交和关联缺失说明；现有隔离 API 验收继续覆盖任务完成状态、结果文件与会话/项目隔离。

## 追加：待回填关联并发写入保护

- **公开资料**：[Rust `File::lock`](https://doc.rust-lang.org/std/fs/struct.File.html)与 [fs2 `FileExt`](https://docs.rs/fs2/latest/fs2/trait.FileExt.html)说明独占文件锁用于协调同时读写同一文件的访问。
- **GitHub 实现参考**：[GreyforgeLabs/tongs](https://github.com/GreyforgeLabs/tongs)把互斥锁用于 JSON store 的整个 read-modify-write 事务；[openclaw/fs-safe](https://github.com/openclaw/fs-safe/blob/main/docs/json.md)也明确区分“单次原子写入”和“需要锁的 JSON 更新”。只参考事务边界，不引入代码或依赖。
- **本地根因**：`record_pending_image_job` 与 `clear_pending_image_job` 原先只做原子文件替换，却没有把读取、修改、写回串行化；两个审批同时更新时，后写者可能覆盖先写者，丢失一个任务关联。`saios_store::update_dialogue_store` 已有同一进程 mutex + 跨进程 `FileLock` 的成熟模式。
- **决定**：新增 `update_pending_image_jobs`，让新增和清理操作统一持有 `store_mutex` 与目标文件锁，再写入临时文件原子替换；不增加数据库或依赖。
- **验证**：并发单测由 12 个线程同时各登记 8 项，核对 96 个唯一绑定全部保留；再运行 targeted Rust test 与 `saios_server` 编译。
- **追加数据损坏保护**：更新逻辑改为严格解析现有账本；读取失败、JSON 损坏或 `jobs` 类型错误时返回错误并保留原文件，不再用空 map 覆盖旧内容。参考 GitHub [tongs JSON store corruption policy](https://github.com/GreyforgeLabs/tongs) 与云章主任务账本 `JobStore::backup_corrupt`。新增单测断言损坏字节原样保留。
