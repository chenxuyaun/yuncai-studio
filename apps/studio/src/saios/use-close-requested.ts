/**
 * P0-1 关窗未保存保护 —— Shell 层监听钩子
 *
 * 流程：用户点窗口 X → Rust CloseRequested 拦截并 prevent_close，
 * 转发 studio:close-requested 到这里 → 若小说有未保存修改先保存，
 * 保存失败时弹确认对话框（可强制关闭，本地自动备份仍在），
 * 最后调用 saios_window_approve_close 批准并重新 close 主窗口。
 */
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirm } from "@tauri-apps/plugin-dialog";
import { isTauriEnv } from "./saios-api";
import { useCloseProtection } from "./close-protection";

const CLOSE_REQUESTED_EVENT = "studio:close-requested";

export function useCloseRequested(): void {
  useEffect(() => {
    if (!isTauriEnv()) return;
    let cancelled = false;
    const unlistenPromise = listen(CLOSE_REQUESTED_EVENT, async () => {
      const { dirty, saveHandler } = useCloseProtection.getState();
      if (dirty && saveHandler) {
        let saved = false;
        try {
          saved = await saveHandler();
        } catch {
          saved = false;
        }
        if (!saved) {
          const force = await confirm(
            "保存失败。仍然关闭？未保存的修改会留在本地自动备份里。",
            { title: "云章", kind: "warning" },
          );
          if (!force) return; // 留在原窗口，等用户处理
        }
      }
      if (cancelled) return;
      try {
        await invoke("saios_window_approve_close");
        await getCurrentWindow().close();
      } catch {
        // 批准/关闭失败时不应再拦截下一次关窗：直接再发一次批准兜底
        await invoke("saios_window_approve_close").catch(() => {});
      }
    });
    return () => {
      cancelled = true;
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);
}
