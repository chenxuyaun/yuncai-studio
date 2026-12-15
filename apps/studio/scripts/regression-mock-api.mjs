// 回归专用 mock api（t16/t18 固化 + 五路径扩展）：替换 src/lib 的 "./api"/"../api"。
// 只供 scripts/regression.mjs 使用，不进入工作区生产代码/生产构建。
// 默认行为与 t16 临时目录 mock-api.mjs 一致；state.files 提供可选内存文件映射，
// 供拉片/视频草稿 store 做真实 save→load 往返。
const state = {
  queryJobsImpl: async () => [],
  pollJobsImpl: async () => [],
  readTextImpl: async () => null,
  /** 可选：自定义 writeText 行为（默认只记录；files 非 null 时同时写内存映射）。 */
  writeTextImpl: null,
  /** 可选：自定义 saveAs 行为（默认只记录，模拟复制成功）。 */
  saveAsImpl: null,
  /** 可选：内存文件映射（path→text）。非 null 时 readText/writeText 走它。 */
  files: null,
  submitCalls: [],
  cancelCalls: [],
  writeTextCalls: [],
  saveAsCalls: [],
  invokeCalls: [],
  confirmAnswer: false,
};
globalThis.__mockApi = state;

/** 每个场景组开始前重置，避免跨组串状态。 */
export function resetMock() {
  state.queryJobsImpl = async () => [];
  state.pollJobsImpl = async () => [];
  state.readTextImpl = async () => null;
  state.writeTextImpl = null;
  state.saveAsImpl = null;
  state.files = null;
  state.submitCalls = [];
  state.cancelCalls = [];
  state.writeTextCalls = [];
  state.saveAsCalls = [];
  state.invokeCalls = [];
  state.confirmAnswer = false;
}

export const inTauri = true;
export async function queryJobs(ids) {
  return state.queryJobsImpl(ids);
}
export async function pollJobs() {
  return state.pollJobsImpl();
}
export async function submitJob(payload) {
  state.submitCalls.push(payload);
  return [`new-job-${state.submitCalls.length}`];
}
export async function cancelJob(id) {
  state.cancelCalls.push(id);
}
export async function getJobCapabilities() {
  return { cancelQueued: true, cancelRunning: false, persistentLedger: true, provider: "mock-provider" };
}
export async function getAppInfo() {
  return { version: "test", dataDir: "C:\\mock-data", provider: "mock", providerConnected: true };
}
export async function readText(path) {
  if (state.files) {
    return Object.prototype.hasOwnProperty.call(state.files, path) ? state.files[path] : null;
  }
  return state.readTextImpl(path);
}
export async function writeText(path, text) {
  state.writeTextCalls.push({ path, text });
  if (state.writeTextImpl) return state.writeTextImpl(path, text);
  if (state.files) state.files[path] = text;
}
export async function saveAs(source, target) {
  state.saveAsCalls.push({ source, target });
  if (state.saveAsImpl) return state.saveAsImpl(source, target);
}
export async function invoke(cmd, args) {
  state.invokeCalls.push({ cmd, args });
  return null;
}
export function fileNameOf(p) {
  return p.split(/[\\/]/).pop() ?? p;
}
export function assetUrl(p) {
  return p;
}
export async function boardPath(name) {
  return `C:\\mock-data\\canvas\\${name}.json`;
}
export async function listBoards() {
  return [];
}