# 云章 Windows — 图像服务接入说明

本文描述当前**实际**的图像服务契约、代码接入点，以及在没有服务商的情况下如何验证链路。

## 现在的状态（2026-11-07）

| 组件 | 说明 |
| --- | --- |
| `ImageProvider` trait | 文生图与图生图共用同一契约（`crates/yz-kernel/src/provider.rs`） |
| `MockImageProvider` | 演示模式：程序化生成占位图。**不是模型**，界面标注「演示模式（非真实模型）」 |
| `BridgeProvider` | 真实 HTTP 路径：对接本地媒体桥（OpenAI 风格图片 API） |
| `DisconnectedProvider` | 占位实现，当前应用不会选它（保留给「显式断开」场景） |

配置来源（优先级从高到低）：

| 项 | 来源 |
| --- | --- |
| 令牌 | `PC_BRIDGE_TOKEN` / `PC_BRIDGE_TOKEN_FILE` → Windows 凭据管理器（`YunZhang/MediaBridge`） |
| 地址 | `PC_BRIDGE_URL` → `settings.json` 的 `bridgeUrl` → 默认 `http://127.0.0.1:8792` |
| 超时 | `PC_BRIDGE_TIMEOUT_SECS` → 默认 600（上限 900） |

选择逻辑在 `BridgeProvider::from_config()`：配置了令牌走 `BridgeProvider`，否则回退
`MockImageProvider`。**设置面板（设置 → 图片服务）**可以直接填令牌与地址：
令牌写进 Windows 凭据管理器、地址写进 `settings.json`，令牌不回传前端；
**改完不用重启**——生成工作线程每个任务重新解析一次配置。

> ✅ **真实图像模型已接通（2026-11-07 实测）**：本机媒体桥 `127.0.0.1:8792`
> （`media-bridge-pc`）用令牌鉴权，POST `/v1/images/generations` 返回 HTTP 200，
> 63.4 秒后拿到 `data[0].b64_json`（WebP），云章落盘 **1920×1280 / 858,592 字节**并写入历史。
> 也就是说这条链路不再只是「假桥画的条纹图」——出的是模型真实结果。
> 令牌不落盘到仓库或 SQLite：设置面板保存时进系统凭据管理器。

## 契约（kernel 已定义）

```rust
trait ImageProvider: Send + Sync {
    fn name(&self) -> &'static str;
    fn is_connected(&self) -> bool;
    fn generate(&self, request: &ImageJobRequest) -> Result<Vec<u8>, String>; // 成功返回图片字节
    fn edit(&self, request: &ImageJobRequest) -> Result<Vec<u8>, String>;
}
```

`ImageJobRequest { operation, prompt, source_image, aspect_ratio, width, height, count }`。
`edit` 额外带 `source_image`（原图必须保留，结果存为新资产）。
provider 在桌面派生的**工作线程**里跑，不阻塞 UI。

## 媒体桥 HTTP 契约（`BridgeProvider` 实际发送的内容）

```
POST {PC_BRIDGE_URL}/v1/images/generations
POST {PC_BRIDGE_URL}/v1/images/edits
Header: X-Bridge-Token: <PC_BRIDGE_TOKEN>

文生图 body:
  { "prompt": "...", "n": 1..4, "size": "1536x1024", "wait": 600 }

图生图 body:
  { "prompt": "...", "image": "data:image/png;base64,...", "n": 1, "size": "1536x1024", "wait": 600 }

成功响应（HTTP 200）:
  { "data": [ { "b64_json": "<图片字节的 base64>" } ] }

失败响应（HTTP 4xx/5xx）:
  { "error": { "message": "人类可读的原因" } }
```

`size` 是**加性字段**，用 OpenAI 兼容图片 API 的 `"宽x高"` 写法：不带上它，
用户在界面上选的「图片比例 / 图片尺寸」就传不到桥，输出尺寸完全由桥决定。
桥不认识 `size` 时可以忽略，按自己的默认尺寸返回。

环境变量：

| 变量 | 说明 |
| --- | --- |
| `PC_BRIDGE_TOKEN` | 桥令牌（必填，缺失即回退演示模式） |
| `PC_BRIDGE_TOKEN_FILE` | 或用文件路径给令牌，避免进命令行历史 |
| `PC_BRIDGE_URL` | 桥地址，默认 `http://127.0.0.1:8792` |
| `PC_BRIDGE_TIMEOUT_SECS` | 单次生成长等待，默认 600（上限 900） |

## 怎么验证（没有服务商时）

```powershell
# 一条命令跑完：起假桥 → 构建 → 真实 provider 生成 → 校验资产/历史/请求内容
pwsh -File scripts/verify-bridge-e2e.ps1
```

它会用 `YZ_DATA_DIR` 指向临时目录，**不会碰你真实的历史与资产**。
通过时输出资产大小、历史库大小和桥收到的请求摘要。

手动调试：

```powershell
python scripts/fake-bridge.py --token dev-token --port 8792 --delay 2
$env:PC_BRIDGE_URL="http://127.0.0.1:8792"; $env:PC_BRIDGE_TOKEN="dev-token"
cargo run -p yuncai-desktop -- --generate "现代东方庭院"
```

## 接入真实模型时需要补的信息

| 项目 | 说明 |
| --- | --- |
| worker | 媒体桥背后接真实模型（本地 GPU 或云端 API），把结果写回 `data[].b64_json` |
| 尺寸支持 | 模型实际支持的尺寸/比例；不支持的组合要么映射，要么在界面上禁掉 |
| 错误语义 | 限流、余额不足、内容审核拒绝，分别对应什么 HTTP 码与 `error.message` |
| 超时 | 单张最长耗时，用于 `PC_BRIDGE_TIMEOUT_SECS` 与 `wait` |

## 提示词库接口（在线只读）

生成页右栏抽屉用的就是这条接口，已用真实请求验证（当前库 13,984 条 / 467 页）：

```
GET {YZ_PROMPT_API}/api/library/prompts?q=&category=&offset=&limit=
Authorization: Bearer <YZ_PROMPT_TOKEN>

→ {
    "total": 13984,
    "categories": [ { "name": "平面设计", "count": 2742 }, ... ],
    "items": [ { "id": "g0001", "title": "...", "category": "平面设计",
                 "prompt": "...", "curated": true, "source": "aigc-studio" } ]
  }
```

- `q` 匹配标题/提示词/分类；`limit` 上限 100（客户端用 30）；未登录返回 `401 {"error":"Sign in to YunZhang"}`。
- 请求在工作线程里跑（`yz_kernel::PromptLoader`），UI 线程只取结果；连点搜索时旧结果按序号丢弃。
- **翻页缓存**：按 `(关键词, 分类, offset, limit)` 缓存最近 24 页，翻回上一页不重复打接口
  （`PageCache` + `loader_serves_repeat_queries_from_cache` 测试钉住）。

### 登录 / 注册

设置面板里直接登录，不用手动倒腾令牌：

```
POST {YZ_PROMPT_API}/api/auth/login     {email, password} → 200 {token, account}
POST {YZ_PROMPT_API}/api/auth/register  {email, password} → 201 {token, account}
```

- 服务端校验：邮箱需合法、密码至少 8 位；并发有节流，可能返回 429。
- 失败语义：401「邮箱或密码不对」/ 409「这个邮箱已经注册过了」/ 429「尝试次数太多」，
  客户端把这些翻译成一句能照做的话（`yz_kernel::auth::map_error`）。
- 客户端先做本地校验（邮箱形状、密码 ≥ 8 位），不合规不发网络请求。
- **密码只在内存里**：请求在工作线程执行，拿到结果后输入框与线程内的密码副本都被清空，
  不落盘、不进日志、不进历史记录。成功拿到的令牌写进 Windows 凭据管理器。
- **记住邮箱**：登录成功后把邮箱写进 `{数据目录}/settings.json`（`{"promptEmail": "..."}`），
  下次打开设置自动预填；**密码不记**。

### 忘记密码（邮箱验证码）

```
POST {YZ_PROMPT_API}/api/auth/forgot  {email}                      → 200 {ok:true}
POST {YZ_PROMPT_API}/api/auth/reset   {email, code, password}      → 200 {token, account}
```

服务端实现（`apps/server/src/auth.ts` 的 `requestPasswordReset` / `resetPassword`）：

| 规则 | 说明 |
| --- | --- |
| 验证码 | 6 位数字，`crypto.randomInt` 生成；库里只存 `sha256(email + code)` |
| 有效期 | 10 分钟 |
| 尝试上限 | 5 次，超过即作废（逼你重新获取） |
| 一次性 | 重置成功后记录删除，同一个码不能再用 |
| 不泄露邮箱 | 邮箱不存在也回 `200`，且**不真的发信** |
| 重置后 | 该账号**所有旧会话吊销**，同时返回一张新会话（不用再登一次） |
| 发信通道未配置 | 一律 `503`「服务器还没有配置邮件通道」，不假装成功 |

发信有两条路，按环境变量自动选择（**SMTP 优先**）：

**A. SMTP（门槛最低：自己的邮箱 + 授权码，不需要域名）**

```
YZ_SMTP_HOST=smtp.qq.com      # 163 用 smtp.163.com
YZ_SMTP_PORT=465              # 465 隐式 TLS；587 走 STARTTLS
YZ_SMTP_USER=你的邮箱@qq.com
YZ_SMTP_PASS=16位授权码        # 不是登录密码！在邮箱设置里开启 SMTP 后生成
YZ_MAIL_FROM=云章 <你的邮箱@qq.com>   # 可省，默认用 YZ_SMTP_USER
```

**B. HTTP 邮件 API（Resend / Postmark 等兼容端点，需要验证发件域名）**

```
YZ_MAIL_API_URL=https://api.resend.com/emails
YZ_MAIL_API_KEY=...
YZ_MAIL_FROM=云章 <no-reply@your-domain>
```

缺任意一项 → `isConfigured()` 为 false，`/api/auth/forgot` 返回 503（fail-closed）。
密钥只存在于服务器环境变量，不落库、不回传。

**测试**：`tests/auth.test.ts` 里 4 项用例用假邮件网关跑完整链路 ——
发码真发信、错码被拒、正确码重置后旧会话失效且新密码可登录、验证码一次性、
陌生邮箱不发信、未配置通道 503、连错 5 次作废。

### 令牌存哪里

解析顺序：`YZ_PROMPT_TOKEN` / `YZ_PROMPT_TOKEN_FILE` → **Windows 凭据管理器** → 空。

- 设置面板里粘贴保存 = 写进凭据管理器（目标名 `YunZhang/PromptLibrary`，`CRED_TYPE_GENERIC`，
  `CRED_PERSIST_LOCAL_MACHINE`），由系统加密保管，**不落任何配置文件或 SQLite**。
- 环境变量优先是有意的：临时换账号或 CI 里跑，不该被系统里存的旧令牌挡住；界面会标明当前来源。
- 改完不用重启：抽屉每次打开都会重新解析配置，变了就换 loader 并清掉旧缓存。

## 密钥安全要求（硬性）

- 服务端密钥**不得**写入源码、配置文件或 EXE。
- 当前 `BridgeProvider` 只从**环境变量**读令牌，不落盘。
- 将来做用户自带密钥时：用 **Windows 凭据管理器**或等价安全存储；
  **不得**明文存入 SQLite。
- 每个新 provider 接入时评审：不出站到未知域名、不记录密钥。

---

## 火山方舟（Ark）云端出图

2026-11-10 接入。配置后**优先于本地媒体桥**（不需要 worker / Tailscale）。

| 项 | 值 |
| --- | --- |
| 基址 | `https://ark.cn-beijing.volces.com/api/v3`（`PC_VOLC_URL` 或 settings.json `volcUrl` 覆盖） |
| 端点 | `POST {base}/images/generations` |
| 鉴权 | `Authorization: Bearer <API Key>`；Key 存 Windows 凭据管理器 `YunZhang/Volcengine` |
| 模型 | 默认 `doubao-seedream-4-5-251128`；`PC_VOLC_MODEL` / settings.json `volcModel` 覆盖 |
| 尺寸 | 模型要求面积 ≥ **3 686 400** 像素；代码按比例放大并对齐 16 的倍数 |
| 返回 | `data[0].b64_json`（JPEG） |

### 优先级

`active_provider()`：火山方舟（已配置）→ 本地媒体桥（已配置）→ 演示 Mock。

### 实测（2026-11-10）

- 直连 API：`1920x1920`、8.2 秒、1,174,177 字节 JPEG
- 应用内（画布点「生成图片」）：**10 秒**得到 `2368×1568` JPEG（1,200,130 字节），
  历史库写入 `generate` 记录；同一时间桥队列**没有**新任务 —— 证明走的是火山而不是桥

### 踩过的坑

- `doubao-seedream-4-0-250828` 返回 `InvalidEndpointOrModel.NotFound`（账号无权限）；
  `doubao-seedream-5-0-flash-260915` 返回 `ModelNotOpen`（未开通）；
  4.5 可用。
- `1024x1024` 被 400：`image size must be at least 3686400 pixels`。
- Tauri 命令必须在 `generate_handler!` 里注册，否则前端 `invoke` 直接失败；
  这次忘了注册，`volcengine_state` 在 exe 里根本不存在。

### 安全

- 密钥只进凭据管理器；`settings.json` 只有模型名与基址。
- **如果密钥曾以明文出现在聊天/日志里，建议在火山控制台轮换一次。**

---

## 图生图（2026-11-10 接入）

协议（火山方舟 seedream 4.5 实测）：仍然打 `POST {base}/images/generations`，
把参考图放进 `image` 数组，元素必须是 **data URL**（`data:image/jpeg;base64,...`）或公网 URL。
裸 base64 会返回 `InvalidParameter: invalid url specified`。

- `VolcengineProvider::edit` 与 `OpenAiImageProvider::edit` 共用 `openai_image_edit()`
- 参考图取自 `ImageJobRequest.source_image`，MIME 按扩展名判断（png/webp/gif，其余按 jpeg）
- 尺寸沿用文生图那套（面积不足按 16 对齐放大）
- `watermark=false` 会对火山 / BytePlus 透传（`is_ark_host` 判断）

实测：
- 端到端 `cargo test -p yuncai-studio ark_edit_live -- --ignored`：**12.4 秒**，输出 1.03 MB
  （对比媒体桥 70–95 秒）
- 水印说明：上游会**保留源图上的水印**。用带「AI 生成」水印的源图做图生图，
  输出仍能看到；换成无水印源图后输出干净 —— 所以「水印关不掉」是误判，不是接口问题。
