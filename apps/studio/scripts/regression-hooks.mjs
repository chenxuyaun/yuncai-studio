// 回归专用 resolve 钩子（t16/t18 固化，原平台临时目录 hooks.mjs 的永久版）：
// 把真实生产源码里对 "./api" / "../api" 的导入重定向到 regression-mock-api.mjs
// （不触网、不起 Tauri）；bundler 风格无扩展名相对导入补 .ts 回退（node ESM 需要）。
// 只影响本回归进程，不进入生产构建。
export async function resolve(specifier, context, nextResolve) {
  if (
    /^\.{1,2}\/api$/.test(specifier) &&
    context.parentURL &&
    context.parentURL.includes("/src/")
  ) {
    return { url: new URL("./regression-mock-api.mjs", import.meta.url).href, shortCircuit: true };
  }
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (err.code === "ERR_MODULE_NOT_FOUND" && specifier.startsWith(".") && !specifier.endsWith(".ts")) {
      return nextResolve(`${specifier}.ts`, context);
    }
    throw err;
  }
}