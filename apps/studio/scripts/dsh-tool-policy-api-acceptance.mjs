import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const dataRoot = await mkdtemp(join(tmpdir(), "yuncai-dsh-policy-api-"));
const executable = fileURLToPath(new URL("../../../target/debug/saios_server.exe", import.meta.url));
const portProbe = createServer();
await new Promise((resolve) => portProbe.listen(0, "127.0.0.1", resolve));
const port = portProbe.address().port;
await new Promise((resolve) => portProbe.close(resolve));
let child;

try {
  child = spawn(executable, [], {
    env: { ...process.env, YZ_DATA_DIR: dataRoot, YC_SAIOS_PORT: String(port) },
    windowsHide: true,
    stdio: "ignore",
  });
  let token = "";
  for (let attempt = 0; attempt < 60 && !token; attempt++) {
    try {
      token = (await readFile(join(dataRoot, "saios", ".rpc-token"), "utf8")).trim();
    } catch {
      await delay(200);
    }
  }
  assert.ok(token, "隔离的 saiOS 后端没有启动或没有生成 RPC token");

  const rpc = async (method, args = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/saios/rpc/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Yuncai-Token": token },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(30_000),
    });
    const payload = await response.json();
    if (!payload.ok) throw new Error(`${method}: ${payload.error}`);
    return payload.data;
  };

  const registry = await rpc("saios_agent_dsh_tool_registry");
  assert.ok(registry.tools.some((tool) => tool.name === "read" && tool.workspaceOnly));
  assert.ok(registry.tools.every((tool) => ["read", "read_image", "write", "edit"].includes(tool.name)));

  const saved = await rpc("saios_agent_bot_save", {
    name: "隔离验收 Bot",
    description: "测试 DSH 工具配置",
    instructions: "只处理显式工作区文件任务。",
    routingKeywords: [],
    model: null,
    skillId: null,
  });
  const bot = saved.items[0];
  assert.ok(bot.id.startsWith("bot-"));
  assert.deepEqual(bot.allowedDshTools ?? [], []);

  const configured = await rpc("saios_agent_bot_set_dsh_tools", {
    botId: bot.id,
    allowedDshTools: ["read", "read"],
  });
  assert.deepEqual(configured.items[0].allowedDshTools, ["read"]);
  await assert.rejects(
    rpc("saios_agent_bot_set_dsh_tools", { botId: bot.id, allowedDshTools: ["pwsh"] }),
    /不允许配置/,
  );
  const cleared = await rpc("saios_agent_bot_set_dsh_tools", { botId: bot.id, allowedDshTools: [] });
  assert.deepEqual(cleared.items[0].allowedDshTools ?? [], []);

  await assert.rejects(
    rpc("dsh_run_agent_turn", { botId: bot.id, preferSdkRuntime: false, prompt: "不能绕过 SDK 守卫" }),
    /只在受限 SDK Runtime 中执行/,
  );
  console.log(`PASS · 动态 DSH 工具目录 ${registry.tools.map((tool) => tool.name).join(", ")} · Bot 权限默认关闭、精确保存、危险工具拒绝、非 SDK 路径拒绝`);
} finally {
  if (child?.exitCode === null) {
    await new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill();
    });
  }
  await rm(dataRoot, { recursive: true, force: true });
}
