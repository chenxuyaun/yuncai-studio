/** 本地文件与系统对话框：选图/选目录/另存为/读写/画布索引/文件名。 */
import { invoke, convertFileSrc, inTauri, openDialog, saveDialog } from "./api-base";
import { getAppInfo } from "./api-jobs";
import { desktopDir } from "@tauri-apps/api/path";

/**
 * 桌面目录（用于「导出到桌面」的规则解析）。
 * 取不到就返回 null——调用方如实让用户改说别的，或稍后选保存位置。
 */
export async function desktopPath(): Promise<string | null> {
  if (!inTauri) return null;
  try {
    const dir = await desktopDir();
    return dir && dir.trim() ? dir : null;
  } catch {
    return null;
  }
}

/** 本地图片路径 → WebView 可直接 <img src> 的地址。 */
export function assetUrl(path: string): string {
  if (!inTauri) return path;
  return convertFileSrc(path);
}

export async function openPath(path: string): Promise<void> {
  if (!inTauri) return;
  await invoke("open_path", { path });
}

/** 产物核验：批量问「这些路径真的存在吗」（只读；浏览器预览一律 false）。 */
export async function pathExists(paths: string[]): Promise<boolean[]> {
  if (!inTauri) return paths.map(() => false);
  return invoke<boolean[]>("path_exists", { paths });
}

/** 导出前置检查：目标目录是否存在且是目录。 */
export async function dirExists(path: string): Promise<boolean> {
  if (!inTauri) return false;
  return invoke<boolean>("dir_exists", { path });
}

/**
 * 只读文件大小（字节）。Q6：选图时先量大小，超限在计划阶段就说清楚。
 * 浏览器预览 / 读不到时返回 null（调用方按「未知」处理，不假装 0 字节）。
 */
export async function fileSize(path: string): Promise<number | null> {
  if (!inTauri) return null;
  try {
    return await invoke<number>("file_size", { path });
  } catch {
    return null;
  }
}

/** 选一张本地图片（修改页的「选择/更换图片」）。 */
export async function pickImage(): Promise<string | null> {
  if (!inTauri) return null;
  const picked = await openDialog({
    multiple: false,
    filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }],
  });
  return typeof picked === "string" ? picked : null;
}

/** 选一个保存路径（另存为）。 */
export async function pickSavePath(
  defaultName: string,
  extensions: string[] = ["png"],
): Promise<string | null> {
  if (!inTauri) return null;
  const exts = extensions.length > 0 ? extensions : ["png"];
  const label = exts.includes("mp4") ? "视频" : exts.includes("png") ? "图片" : "文件";
  const path = await saveDialog({
    defaultPath: defaultName,
    filters: [{ name: label, extensions: exts }],
  });
  return path ?? null;
}

/** 复制资产到用户选的路径（不移动原件，历史记录还要指着它）。 */
export async function saveAs(from: string, to: string): Promise<void> {
  if (!inTauri) return;
  await invoke("save_as", { from, to });
}

/** 读本地文本；文件不存在返回 null。浏览器预览里回落到 localStorage。 */
export async function readText(path: string): Promise<string | null> {
  if (!inTauri) return window.localStorage.getItem(`canvas:${path}`);
  return invoke<string | null>("read_text", { path });
}

/** 列出已保存的画布名（不含扩展名）。浏览器预览里读 localStorage 的索引。 */
export async function listBoards(): Promise<string[]> {
  if (!inTauri) {
    try {
      return JSON.parse(window.localStorage.getItem("canvas:boards") ?? "[]") as string[];
    } catch {
      return [];
    }
  }
  return invoke<string[]>("list_boards");
}

/** 画布文档路径：`dataDir/boards/<name>.json`。 */
export async function boardPath(name: string): Promise<string> {
  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  return `${root}\\boards\\${name}.json`;
}

/** 选一个文件夹（批量导出用）；浏览器预览里没有目录对话框，返回 null。 */
export async function pickDirectory(): Promise<string | null> {
  if (!inTauri) return null;
  const picked = await openDialog({ directory: true, multiple: false });
  return typeof picked === "string" ? picked : null;
}

/** 选一个 JSON 文件（ARC 套件导入用）。 */
export async function pickJsonFile(): Promise<string | null> {
  if (!inTauri) return null;
  const picked = await openDialog({
    multiple: false,
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  return typeof picked === "string" ? picked : null;
}

/** 选一个 Markdown 保存路径（评估报告导出）。 */
export async function pickTextPath(defaultName: string): Promise<string | null> {
  if (!inTauri) return null;
  const path = await saveDialog({
    defaultPath: defaultName,
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  return path ?? null;
}

/** 选一个 JSON 保存路径（评估报告 JSON 导出）。 */
export async function pickJsonPath(defaultName: string): Promise<string | null> {
  if (!inTauri) return null;
  const path = await saveDialog({
    defaultPath: defaultName,
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  return path ?? null;
}

/** 选一个 CSV 保存路径（评估报告每单明细）。 */
export async function pickCsvPath(defaultName: string): Promise<string | null> {
  if (!inTauri) return null;
  const path = await saveDialog({
    defaultPath: defaultName,
    filters: [{ name: "CSV", extensions: ["csv"] }],
  });
  return path ?? null;
}

/** 请求 Rust 端一次性文件打开授权句柄（只返回句柄，不暴露系统文件选择器外的任意路径）。 */
export async function requestOpenGrant(extensions?: string[]): Promise<number | null> {
  if (!inTauri) return null;
  return invoke<number | null>("request_open_grant", {
    extensions: extensions?.length ? extensions : null,
  });
}

/** 读用户当场选的文档（拉片导入：json / srt / txt）。优先使用一次性授权句柄；无句柄仅放行受控数据目录。 */
export async function readDocument(path: string, grant?: number): Promise<string> {
  if (!inTauri) throw new Error("导入需要桌面版");
  return invoke<string>("read_document", {
    path: grant === undefined ? path : null,
    grant: grant ?? null,
  });
}

/** 把文本写到路径（父目录不存在时由 Rust 侧创建）。浏览器预览里落到 localStorage。 */
export async function writeText(path: string, text: string): Promise<void> {
  if (!inTauri) {
    window.localStorage.setItem(`canvas:${path}`, text);
    return;
  }
  await invoke("write_text", { path, text });
}

/** 写二进制（画布导出 PNG）。浏览器预览里改用下载。 */
export async function writeBytes(path: string, bytes: Uint8Array): Promise<void> {
  if (!inTauri) {
    const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: "image/png" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = path.split(/[\\/]/).pop() ?? "canvas.png";
    a.click();
    URL.revokeObjectURL(url);
    return;
  }
  await invoke("write_bytes", { path, bytes: Array.from(bytes) });
}
/** 文件名（另存为对话框的默认名）。 */
export function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || "yunzhang.png";
}

