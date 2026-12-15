/**
 * AKOS 知识库部署编排（本地侧）。git 是唯一事实源，本脚本把它发布到服务器。
 *
 * 流程：check.mjs 全绿 → 组装暂存目录（web 文件 / 语料副本 / 检索服务）→
 * tar + scp 上服务器 → remote-install.sh（sudo 拷入 web 根、装服务、插 nginx、重载）→
 * sha256 逐文件比对 + 公网 /knowledge/health、/knowledge/search 实测。
 *
 * 用法：node knowledge/tools/deploy.mjs [--dry-run]
 * 前置：`DEPLOY_HOST` 免密 SSH；服务器 `sudo -n` 免密；服务器有 nvm node v22。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const KNOWLEDGE = resolve(HERE, "..");
const DRY_RUN = process.argv.includes("--dry-run");
const HOST = process.env.DEPLOY_HOST || "<DEPLOY_HOST>";
const SSH = ["-o", "BatchMode=yes"];
const WEBROOT = "/var/www/openmuse/assets/resources";
const APPDIR = "/opt/yuncai-knowledge";

function sh(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, { stdio: opts.inherit ? "inherit" : "pipe", shell: false, ...opts });
  if (result.status !== 0) {
    const tail = result.stderr ? String(result.stderr).slice(-600) : "";
    throw new Error(`${cmd} ${args.join(" ")} 失败（exit ${result.status}）${tail ? `\n${tail}` : ""}`);
  }
  return result;
}
function sshRemote(command) {
  return execFileSync("ssh", [...SSH, HOST, command], { encoding: "utf8" });
}

// ── 1. 健康闸门：非全绿不放行（方案 §3-5）──────────────────────────────
console.log("== [1/6] check.mjs 健康闸门 ==");
sh(process.execPath, [join(HERE, "check.mjs")], { inherit: true });

// ── 2. 组装暂存目录 ─────────────────────────────────────────────────────
console.log("== [2/6] 组装暂存目录 ==");
const stage = join(os.tmpdir(), `yuncai-knowledge-stage-${Date.now()}`);
rmSync(stage, { recursive: true, force: true });
for (const dir of ["docs", "wiki", "meta", "corpus/raw", "corpus/wiki", "service/lib"]) {
  mkdirSync(join(stage, dir), { recursive: true });
}
const rawFiles = readdirSync(join(KNOWLEDGE, "raw")).filter((f) => f.toLowerCase().endsWith(".md"));
const wikiFiles = readdirSync(join(KNOWLEDGE, "wiki")).filter((f) => f.toLowerCase().endsWith(".md"));
for (const f of rawFiles) {
  cpSync(join(KNOWLEDGE, "raw", f), join(stage, "docs", f));
  cpSync(join(KNOWLEDGE, "raw", f), join(stage, "corpus/raw", f));
}
for (const f of wikiFiles) {
  cpSync(join(KNOWLEDGE, "wiki", f), join(stage, "wiki", f));
  cpSync(join(KNOWLEDGE, "wiki", f), join(stage, "corpus/wiki", f));
}
cpSync(join(KNOWLEDGE, "meta", "health.json"), join(stage, "meta", "health.json"));
cpSync(join(KNOWLEDGE, "search", "server.mjs"), join(stage, "service", "server.mjs"));
for (const f of readdirSync(join(KNOWLEDGE, "search", "lib"))) cpSync(join(KNOWLEDGE, "search", "lib", f), join(stage, "service", "lib", f));
cpSync(join(KNOWLEDGE, "deploy", "systemd", "yuncai-knowledge.service"), join(stage, "service", "yuncai-knowledge.service"));
writeFileSync(join(stage, "manifest-docs.txt"), `${[...rawFiles].sort().join("\n")}\n`, "utf8");
writeFileSync(join(stage, "manifest-wiki.txt"), `${[...wikiFiles].sort().join("\n")}\n`, "utf8");

const plan = [
  `${WEBROOT}/docs/ ← ${rawFiles.length} 篇 raw（manifest 清理多余）`,
  `${WEBROOT}/wiki/ ← ${wikiFiles.length} 页 wiki（manifest 清理多余）`,
  `${WEBROOT}/meta/health.json`,
  `${APPDIR}/ ← 检索服务 + 语料副本（systemd yuncai-knowledge.service，127.0.0.1:18700）`,
  "nginx `location ^~ /knowledge/`（缺失时自动插入，失败回滚备份）",
];
for (const line of plan) console.log(`   ${line}`);
if (DRY_RUN) {
  console.log("dry-run：到此为止，未接触服务器。");
  process.exit(0);
}

// ── 3. 上传 ─────────────────────────────────────────────────────────────
console.log("== [3/6] 上传暂存包 ==");
const tgz = join(os.tmpdir(), `yuncai-knowledge-${Date.now()}.tgz`);
sh("tar", ["-czf", tgz, "-C", stage, "."]);
sshRemote("rm -rf /tmp/yuncai-knowledge-stage && mkdir -p /tmp/yuncai-knowledge-stage");
execFileSync("scp", [...SSH, "-q", tgz, "124:/tmp/yuncai-knowledge.tgz"], { stdio: "inherit" });
sshRemote("tar -xzf /tmp/yuncai-knowledge.tgz -C /tmp/yuncai-knowledge-stage");
execFileSync("scp", [...SSH, "-q", join(HERE, "remote-install.sh"), "124:/tmp/yuncai-knowledge-remote-install.sh"], { stdio: "inherit" });

// ── 4. 服务器端安装 ─────────────────────────────────────────────────────
console.log("== [4/6] 服务器端安装（remote-install.sh）=");
const installOut = sshRemote("bash /tmp/yuncai-knowledge-remote-install.sh");
console.log(installOut.trimEnd());

// ── 5. sha256 逐文件比对 ────────────────────────────────────────────────
console.log("== [5/6] 部署结果比对（sha256）=");
const localHashes = new Map();
for (const [sub, files] of [["docs", rawFiles], ["wiki", wikiFiles]]) {
  for (const f of files) {
    const buf = readFileSync(join(KNOWLEDGE, sub === "docs" ? "raw" : "wiki", f));
    localHashes.set(`${WEBROOT}/${sub}/${f}`, createHash("sha256").update(buf).digest("hex"));
  }
}
localHashes.set(`${WEBROOT}/meta/health.json`, createHash("sha256").update(readFileSync(join(KNOWLEDGE, "meta", "health.json"))).digest("hex"));
const remoteList = [...localHashes.keys()].map((p) => `sudo -n sha256sum '${p}'`).join("; ");
const remoteOut = sshRemote(remoteList);
let mismatch = 0;
for (const line of remoteOut.trim().split("\n")) {
  const [hash, path] = line.trim().split(/\s+/, 2);
  if (localHashes.get(path) !== hash) {
    console.error(`   ✗ 不一致：${path}`);
    mismatch += 1;
  }
}
if (mismatch > 0) throw new Error(`${mismatch} 个文件 sha256 不一致，部署视为失败`);
console.log(`   ✓ ${localHashes.size} 个文件全部一致`);

// ── 6. 公网实测 ─────────────────────────────────────────────────────────
console.log("== [6/6] 公网实测 ==");
async function fetchJson(url, tries = 6) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (error) {
      if (i === tries) throw new Error(`${url} 连续 ${tries} 次失败：${error.message}`);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}
const health = await fetchJson("https://yuncai.site/knowledge/health");
if (!health.ok) throw new Error("health 端点返回异常");
console.log(`   ✓ /knowledge/health ok（blocks=${health.blocks} docs=${health.docs}）`);
const smoke = await fetchJson(`https://yuncai.site/knowledge/search?q=${encodeURIComponent("场景工坊")}&limit=3`);
if (!smoke.results || smoke.results.length === 0) throw new Error("search 冒烟测试无结果");
console.log(`   ✓ /knowledge/search「场景工坊」→ ${smoke.results.length} 条，Top1 = ${smoke.results[0].docId}${smoke.results[0].anchor}`);
const wikiRes = await fetch("https://yuncai.site/muse/assets/resources/wiki/INDEX.md", { signal: AbortSignal.timeout(8000) });
if (!wikiRes.ok) throw new Error(`wiki INDEX.md 公网不可达：HTTP ${wikiRes.status}`);
console.log("   ✓ wiki INDEX.md 公网可达");
console.log("部署完成：全部实测通过。");

rmSync(stage, { recursive: true, force: true });
rmSync(tgz, { force: true });
