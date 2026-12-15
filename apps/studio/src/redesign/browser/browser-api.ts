/**
 * 云章内置浏览器 Tauri IPC / RPC 客户端封装。
 */
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauriEnv, saiosRpc } from "../../saios/saios-api";
import type {
  BrowserActionRisk,
  BrowserBounds,
  BrowserDownloadEntry,
  BrowserDownloadInfo,
  BrowserPageSnapshot,
  BrowserStateSnapshot,
} from "./browser-types";

export const browserApi = {
  isDesktopSupported: (): boolean => isTauriEnv(),

  state: (): Promise<BrowserStateSnapshot> => saiosRpc("browser_state"),

  openTab: (params?: {
    url?: string;
    bounds?: BrowserBounds;
    show?: boolean;
  }): Promise<BrowserStateSnapshot> => saiosRpc("browser_open_tab", params ?? {}),

  navigate: (url: string, tabId?: string): Promise<BrowserStateSnapshot> =>
    saiosRpc("browser_navigate", { url, tabId: tabId ?? null }),

  openExternal: (url: string): Promise<boolean> =>
    saiosRpc("browser_open_external", { url }),

  selectTab: (tabId: string): Promise<BrowserStateSnapshot> =>
    saiosRpc("browser_select_tab", { tabId }),

  closeTab: (tabId: string): Promise<BrowserStateSnapshot> =>
    saiosRpc("browser_close_tab", { tabId }),

  setBounds: (bounds: BrowserBounds): Promise<BrowserStateSnapshot> =>
    saiosRpc("browser_set_bounds", { bounds }),

  setVisible: (visible: boolean): Promise<BrowserStateSnapshot> =>
    saiosRpc("browser_set_visible", { visible }),

  toggleDetach: (detach?: boolean): Promise<BrowserStateSnapshot> =>
    saiosRpc("browser_toggle_detach", { detach: detach ?? null }),

  historyAction: (
    action: "back" | "forward" | "reload",
    tabId?: string,
  ): Promise<{ ok: boolean }> =>
    saiosRpc("browser_history_action", { action, tabId: tabId ?? null }),

  snapshot: (tabId?: string): Promise<BrowserPageSnapshot> =>
    saiosRpc("browser_snapshot", { tabId: tabId ?? null }),

  screenshot: (
    tabId?: string,
    quality = 76,
  ): Promise<{ tabId: string; mime: string; dataUrl: string }> =>
    saiosRpc("browser_screenshot", { tabId: tabId ?? null, quality }),

  click: (params: {
    refId?: string;
    x?: number;
    y?: number;
    tabId?: string;
  }): Promise<{ ok: boolean; x: number; y: number }> =>
    saiosRpc("browser_click", {
      refId: params.refId ?? null,
      x: params.x ?? null,
      y: params.y ?? null,
      tabId: params.tabId ?? null,
    }),

  hover: (params: {
    refId?: string;
    x?: number;
    y?: number;
    tabId?: string;
  }): Promise<{ ok: boolean; x: number; y: number }> =>
    saiosRpc("browser_hover", {
      refId: params.refId ?? null,
      x: params.x ?? null,
      y: params.y ?? null,
      tabId: params.tabId ?? null,
    }),

  type: (params: {
    refId: string;
    text: string;
    clear?: boolean;
    pressEnter?: boolean;
    tabId?: string;
  }): Promise<{ ok: boolean; chars: number }> =>
    saiosRpc("browser_type", {
      refId: params.refId,
      text: params.text,
      clear: params.clear ?? true,
      pressEnter: params.pressEnter ?? false,
      tabId: params.tabId ?? null,
    }),

  typeAt: (params: {
    x: number;
    y: number;
    text: string;
    clear?: boolean;
    pressEnter?: boolean;
    tabId?: string;
  }): Promise<{ ok: boolean; x: number; y: number; chars: number }> =>
    saiosRpc("browser_type_at", {
      x: params.x,
      y: params.y,
      text: params.text,
      clear: params.clear ?? true,
      pressEnter: params.pressEnter ?? false,
      tabId: params.tabId ?? null,
    }),

  scroll: (deltaY: number, tabId?: string): Promise<{ ok: boolean }> =>
    saiosRpc("browser_scroll", { deltaY, tabId: tabId ?? null }),

  scrollAt: (params: {
    x?: number;
    y?: number;
    deltaX?: number;
    deltaY?: number;
    tabId?: string;
  }): Promise<{ ok: boolean }> =>
    saiosRpc("browser_scroll_at", {
      x: params.x ?? null,
      y: params.y ?? null,
      deltaX: params.deltaX ?? null,
      deltaY: params.deltaY ?? null,
      tabId: params.tabId ?? null,
    }),

  pressKey: (params: {
    keys: string[];
    tabId?: string;
  }): Promise<{ ok: boolean; key: string; modifiers: number }> =>
    saiosRpc("browser_press_key", {
      keys: params.keys,
      tabId: params.tabId ?? null,
    }),

  drag: (params: {
    fromX: number;
    fromY: number;
    toX: number;
    toY: number;
    steps?: number;
    tabId?: string;
  }): Promise<{ ok: boolean }> =>
    saiosRpc("browser_drag", {
      fromX: params.fromX,
      fromY: params.fromY,
      toX: params.toX,
      toY: params.toY,
      steps: params.steps ?? null,
      tabId: params.tabId ?? null,
    }),

  uploadFiles: (params: {
    files: string[];
    refId?: string;
    selector?: string;
    tabId?: string;
  }): Promise<{ ok: boolean; uploadedCount: number; files: string[] }> =>
    saiosRpc("browser_upload_files", {
      files: params.files,
      refId: params.refId ?? null,
      selector: params.selector ?? null,
      tabId: params.tabId ?? null,
    }),

  evalJs: <T = unknown>(expression: string, tabId?: string): Promise<T> =>
    saiosRpc("browser_eval", { expression, tabId: tabId ?? null }),

  classifyRisk: (
    action: string,
    targetLabel: string,
    text = "",
  ): Promise<BrowserActionRisk> =>
    saiosRpc("browser_classify_risk", { action, targetLabel, text }),

  readDownloadedFile: (
    path?: string,
  ): Promise<{
    path: string;
    fileName: string;
    bytesBase64: string;
    sheetRows?: string[][] | null;
  }> => saiosRpc("browser_read_downloaded_file", { path: path ?? null }),

  listDownloads: (): Promise<BrowserDownloadEntry[]> =>
    saiosRpc("browser_list_downloads"),

  fetchMediaToDownloads: (params: {
    url: string;
    title?: string;
    referer?: string;
  }): Promise<BrowserDownloadEntry> =>
    saiosRpc("browser_fetch_media_to_downloads", {
      url: params.url,
      title: params.title ?? null,
      referer: params.referer ?? null,
    }),

  parseExcelBase64: (bytesBase64: string): Promise<string[][]> =>
    saiosRpc("browser_parse_excel_base64", { bytesBase64 }),

  listenState: async (
    handler: (snap: BrowserStateSnapshot) => void,
  ): Promise<UnlistenFn> => {
    if (!isTauriEnv()) return () => {};
    return listen<BrowserStateSnapshot>("browser:state", (ev) => {
      if (ev.payload) handler(ev.payload);
    });
  },

  listenDownload: async (
    handler: (info: BrowserDownloadInfo) => void,
  ): Promise<UnlistenFn> => {
    if (!isTauriEnv()) return () => {};
    return listen<BrowserDownloadInfo>("browser:download", (ev) => {
      if (ev.payload) handler(ev.payload);
    });
  },
};
