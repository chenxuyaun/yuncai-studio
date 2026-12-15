const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { makeGuard } = require("./tool-guard.cjs");

test("required policy denies commands, remote tools and paths outside the workspace", (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "yuncai-policy-test-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const workspace = path.join(fixture, "workspace");
  fs.mkdirSync(workspace);
  const outside = path.join(fixture, "outside.txt");
  fs.writeFileSync(outside, "private");
  fs.writeFileSync(path.join(workspace, "notes.txt"), "workspace");
  fs.linkSync(outside, path.join(workspace, "alias.txt"));

  const guard = makeGuard({
    workspace,
    allowedTools: ["read", "read_image", "write", "edit", "pwsh", "mcp_example"],
    deniedTools: ["edit"],
  });
  const call = (name, file) => guard({ name, arguments: { file_path: file } });
  assert.equal(call("read", "notes.txt"), undefined);
  assert.equal(call("write", "new.txt"), undefined);
  assert.match(call("read", outside), /路径/);
  assert.match(call("read_image", "../outside.txt"), /路径/);
  assert.match(call("read", "alias.txt"), /路径/);
  assert.match(call("write", "../new.txt"), /路径/);
  assert.match(call("read", "notes.txt:stream"), /路径/);
  assert.match(call("edit", "notes.txt"), /拒绝/);
  assert.match(call("apply_patch", "notes.txt"), /拒绝/);
  assert.match(call("pwsh", "notes.txt"), /执行边界/);
  assert.match(call("mcp_example", "notes.txt"), /执行边界/);
});

const runtime = process.env.DSH_POLICY_TEST_RUNTIME;
test("installed DSH rejects restricted calls before executing them", { skip: !runtime, timeout: 20_000 }, async (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "yuncai-policy-runtime-"));
  const workspace = path.join(fixture, "workspace");
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, "inside.txt"), "POLICY_INSIDE_FIXTURE");
  fs.writeFileSync(path.join(fixture, "outside.txt"), "POLICY_OUTSIDE_FIXTURE");
  fs.copyFileSync(path.join(__dirname, "tool-guard.cjs"), path.join(fixture, "guard.cjs"));
  fs.writeFileSync(path.join(fixture, "probe.cjs"), `
exports.name = "yuncai-policy-test";
exports.inject = ["tools"];
exports.apply = (ctx) => {
  setTimeout(async () => {
    try {
      const execute = (id, name, args) => ctx.tools.execute({
        callId: id, name, arguments: args, signal: new AbortController().signal,
      });
      const results = [
        await execute("inside", "read", { file_path: "inside.txt" }),
        await execute("outside", "read", { file_path: "../outside.txt" }),
        await execute("command", "pwsh", { command: "Write-Output POLICY_COMMAND_FIXTURE", description: "policy test" }),
      ];
      console.error("YUNCAI_TEST_RESULT:" + JSON.stringify(results));
    } catch (error) {
      console.error("YUNCAI_TEST_ERROR:" + error.message);
    }
  }, 500);
};
`);
  const policy = { workspace, allowedTools: ["read", "pwsh"], deniedTools: [], nonce: "test" };
  const patch = path.join(fixture, "guard.yml");
  fs.writeFileSync(patch, `- insert:
  - id: yuncai-tool-policy
    name: ./guard.cjs
    config: ${JSON.stringify(policy)}
  - id: yuncai-policy-test
    name: ./probe.cjs
`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|TEMP|TMP|USERPROFILE|HOME|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROCESSOR_ARCHITECTURE)$/i.test(key)));
  const child = spawn(runtime, ["--profile", "sdk", "--patch", patch], {
    cwd: workspace,
    env: { ...env, DSH_HOME: path.join(fixture, "dsh"), DEEPSEEK_BASE_URL: "http://127.0.0.1:1", DEEPSEEK_API_KEY: "fixture" },
    windowsHide: true,
  });
  t.after(async () => {
    if (child.exitCode === null) await new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill();
    });
    fs.rmSync(fixture, { recursive: true, force: true });
  });
  child.stdout.resume();
  child.stdin.on("error", () => {});
  let runtimeOutput = "";
  const result = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("DSH policy fixture timed out")), 12_000);
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`DSH policy fixture exited: ${code}`)); });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      runtimeOutput += chunk;
      const line = runtimeOutput.match(/^YUNCAI_TEST_(RESULT|ERROR):(.*)$/m);
      if (!line || !runtimeOutput.slice(runtimeOutput.indexOf(line[0])).includes("\n")) return;
      clearTimeout(timeout);
      if (line[1] === "RESULT") resolve(line[2]);
      else reject(new Error(line[2]));
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {
      cwd: workspace, provider: "deepseek-official", model: "deepseek-chat",
    } }) + "\n");
  });
  const [inside, outside, command] = JSON.parse(result);
  assert.equal(inside.isError, false, JSON.stringify(inside));
  assert.match(JSON.stringify(inside), /POLICY_INSIDE_FIXTURE/);
  assert.equal(outside.isError, true, JSON.stringify({ outside, runtimeOutput: runtimeOutput.slice(0, 3_000) }));
  assert.match(JSON.stringify(outside), /云章策略拒绝访问此路径/);
  assert.equal(command.isError, true);
  assert.match(JSON.stringify(command), /需要独立的执行边界/);
  assert.match(runtimeOutput, /YUNCAI_TOOL_REGISTRY:test:\["read"\]/);
  assert.match(runtimeOutput, /YUNCAI_TOOL_GUARD_READY:test/);
});
