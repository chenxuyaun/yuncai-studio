/**
 * Tauri 命令桥的统一出口。
 *
 * 按域拆成 `api-*.ts`（文件/历史/任务/提示词/账号/harness/模型），
 * 这里只做汇总再导出，调用方仍然 `import { ... } from "../lib/api"`。
 *
 * 新增命令时放进对应域的文件，别往这里堆实现。
 */
export * from "./api-base";
export * from "./api-files";
export * from "./api-history";
export * from "./api-jobs";
export * from "./api-prompts";
export * from "./api-account";
export * from "./api-harness";
export * from "./api-models";
export * from "./api-jev";
