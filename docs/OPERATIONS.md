# 运维手册

这份文档只记「线上状态 + 怎么改 + 出问题怎么退」，不重复产品功能说明。

## 服务在哪

| 项 | 值 |
| --- | --- |
| 主机 | `<SERVER_IP>:<SSH_PORT>`（用户 `<DEPLOY_USER>`） |
| 代码 | `~/openmuse`（**不是 git 仓库**，是部署副本） |
| 进程 | systemd user unit `openmuse.service`，Node 22 |
| 工作目录 | `/home/ubuntu/openmuse`（`.env` 只从这里读） |
| 监听 | `127.0.0.1:8787`，nginx 反代到 `https://yuncai.site/muse-api` |

常用命令：

```bash
cd ~/openmuse
systemctl --user restart openmuse.service
systemctl --user is-active openmuse.service
journalctl --user -u openmuse.service -n 50 --no-pager
pnpm build:server          # tsc 编译到 dist/
npx tsx --test tests/auth.test.ts
```

## 邮件通道（忘记密码验证码）

实现在 `apps/server/src/mail.ts`，两种方式**按环境变量自动选择，SMTP 优先**：

**SMTP（当前线上用的这条）**

```bash
YZ_SMTP_HOST=smtp.qq.com
YZ_SMTP_PORT=465
YZ_SMTP_USER=<你的邮箱>@qq.com
YZ_SMTP_PASS=<16 位授权码>          # 不是登录密码
YZ_MAIL_FROM=云章 <你的邮箱>@qq.com  # 可省，默认用 YZ_SMTP_USER
```

**HTTP 邮件 API（备选，需要验证发件域名）**

```bash
YZ_MAIL_API_URL=https://api.resend.com/emails
YZ_MAIL_API_KEY=...
YZ_MAIL_FROM=云章 <no-reply@your-domain>
```

两项都缺 → `/api/auth/forgot` 一律 `503`，不会假装发送。

### 换授权码（怀疑泄露时）

```bash
cd ~/openmuse
cp .env ".env.bak-$(date +%Y%m%d-%H%M%S)"
sed -i 's|^YZ_SMTP_PASS=.*|YZ_SMTP_PASS=新的授权码|' .env
systemctl --user restart openmuse.service
```

验证发信（不依赖应用）：

```bash
cd ~/openmuse
cat > /tmp/probe.mts <<'TS'
import { readConfig } from "/home/ubuntu/openmuse/apps/server/src/config.ts";
import { createMailer } from "/home/ubuntu/openmuse/apps/server/src/mail.ts";
const c = readConfig();
console.log("isConfigured:", createMailer(c).isConfigured());
await createMailer(c).send({ to: c.smtpUser!, subject: "云章：通道自检", text: "ok" });
console.log("发送成功");
TS
npx tsx /tmp/probe.mts && rm -f /tmp/probe.mts
```

## 账号与验证码规则

- 验证码：6 位数字，库里只存 `sha256(email + code)`，10 分钟过期，最多试 5 次，用一次即作废。
- 邮箱不存在也返回 `200`（不泄露注册状态），且不真的发信。
- 重置成功后该账号**所有旧会话吊销**，同时返回新会话。

## 回滚点

| 路径 | 内容 |
| --- | --- |
| `~/yz-reset-backup-20261104-222733/` | 加重置密码功能**之前**的 `auth.ts` / `app.ts` / `config.ts` |
| `~/openmuse/.env.bak-yz-*` | 加邮件配置之前的 `.env`（权限 600） |
| `~/openmuse/package.json.bak-yz` | 装 `nodemailer` 之前 |
| `~/openmuse/pnpm-lock.yaml.bak-yz` | 同上，锁文件 |

还原某个文件：

```bash
cp ~/yz-reset-backup-20261104-222733/apps/server/src/auth.ts ~/openmuse/apps/server/src/auth.ts
cd ~/openmuse && pnpm build:server && systemctl --user restart openmuse.service
```

## 已知临时物

- 账号 `ui-verify-20261103@yunzhang.local` 是**验证用的一次性账号**（密码在会话记录里，
  不要当正式账号）。客户端「提示词库」当前用的令牌就来自它。
  想换成你自己的账号：应用里「设置 → 提示词库 → 退出登录」后用自己邮箱登录。
  换成自己的之后，这个账号可以删掉（会连带删掉它的会话）。

## 排查速查

| 现象 | 含义 |
| --- | --- |
| `503 服务器还没有配置邮件通道` | `.env` 缺 SMTP/API 配置，或改完没 `restart` |
| `502 验证码邮件发送失败：<原因>` | SMTP 拒绝了（授权码过期 / 发件人被限制 / 收件人拒收），原因在括号里 |
| `400 验证码无效或已过期` | 码错、超过 10 分钟、或已用过 |
| `429 尝试次数太多` | 连错 5 次，记录已作废，重新获取 |
