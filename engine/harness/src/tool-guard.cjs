const fs = require("node:fs");
const path = require("node:path");

exports.name = "yuncai-tool-policy";
exports.inject = ["tools"];

const SAFE_WORKSPACE_TOOLS = new Set(["read", "read_image", "write", "edit"]);

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function safeFile(workspace, args, allowCreate) {
  const requested = args?.file_path ?? args?.path;
  if (typeof requested !== "string" || !requested.trim() ||
      requested.includes("\0") || /^[\\/]{2}/.test(requested)) return false;
  if (process.platform === "win32" && requested.replace(/^[A-Za-z]:[\\/]/, "").includes(":")) return false;
  const target = path.resolve(workspace, requested);
  if (!inside(workspace, target)) return false;
  try {
    const physical = fs.realpathSync.native(target);
    const stat = fs.statSync(physical);
    return inside(workspace, physical) && stat.isFile() && stat.nlink === 1;
  } catch (error) {
    if (!allowCreate || error.code !== "ENOENT") return false;
    try {
      // A dangling symlink is still an existing filesystem entry.
      fs.lstatSync(target);
      return false;
    } catch (missing) {
      if (missing.code !== "ENOENT") return false;
      try {
        return inside(workspace, fs.realpathSync.native(path.dirname(target)));
      } catch {
        return false;
      }
    }
  }
}

exports.makeGuard = function makeGuard({ workspace, allowedTools, deniedTools }) {
  const root = fs.realpathSync.native(workspace);
  const allow = new Set(allowedTools);
  const deny = new Set(deniedTools);
  return (execution) => {
    const name = execution?.name;
    if (!allow.has(name) || deny.has(name)) return "云章策略拒绝调用此工具。";
    if (!["read", "read_image", "write", "edit"].includes(name)) {
      return "此运行需要隔离，命令、MCP 和其他工具需要独立的执行边界。";
    }
    if (!safeFile(root, execution.arguments, name === "write")) {
      return "云章策略拒绝访问此路径。请使用工作区内的普通文件。";
    }
    return undefined;
  };
};

exports.apply = function apply(ctx, config) {
  if (typeof ctx.tools?.guard !== "function") {
    throw new Error("Yuncai tool policy requires DSH tools.guard");
  }
  if (typeof ctx.tools?.schemas !== "function") {
    throw new Error("Yuncai tool policy requires DSH tools.schemas");
  }
  const registered = ctx.tools.schemas();
  if (!Array.isArray(registered)) {
    throw new Error("DSH tools.schemas did not return a tool list");
  }
  const publishRegistry = (scope) => {
    try {
      const schemas = ctx.tools.schemas(scope);
      const safeTools = schemas
        .map((tool) => tool?.name)
        .filter((name) => typeof name === "string" && SAFE_WORKSPACE_TOOLS.has(name));
      process.stderr.write(`YUNCAI_TOOL_REGISTRY:${config.nonce}:${JSON.stringify(safeTools)}\n`);
    } catch (error) {
      process.stderr.write(`YUNCAI_TOOL_REGISTRY_ERROR:${config.nonce}:${String(error).slice(0, 300)}\n`);
    }
  };
  ctx.tools.guard(exports.makeGuard(config));
  publishRegistry();
  if (typeof ctx.on === "function") {
    ctx.on("tools/change", () => publishRegistry());
    ctx.on("agent/created", ({ agent } = {}) => publishRegistry(agent));
  }
  process.stderr.write(`YUNCAI_TOOL_GUARD_READY:${config.nonce}\n`);
};
