import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** 云章数据根目录：与 Rust 侧 `yz_kernel::default_data_root` 保持一致（含 YZ_DATA_DIR 便携覆盖）。 */
function dataRoot(): string {
  const override = process.env.YZ_DATA_DIR?.trim();
  if (override) return override;
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(local, "云章");
}

let cachedToken = "";
let cachedAt = 0;

/**
 * 读取本地回环 RPC 令牌（后端启动时写入 `<data_root>/saios/.rpc-token`）。
 * 短缓存：后端重启令牌会变，2 秒后自动跟随；读不到就让请求以 401 显式失败，便于发现问题。
 * 令牌只在本机 Node 代理与后端之间流转，不下发给浏览器 JS（Q1）。
 */
function rpcToken(): string {
  const now = Date.now();
  if (!cachedToken || now - cachedAt > 2000) {
    try {
      const raw = fs
        .readFileSync(path.join(dataRoot(), "saios", ".rpc-token"), "utf8")
        .trim();
      if (raw) {
        cachedToken = raw;
        cachedAt = now;
      }
    } catch {
      /* 后端尚未写入令牌：放行无头请求，由后端返回 401 */
    }
  }
  return cachedToken;
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api/saios": {
        target: "http://127.0.0.1:8796",
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (proxyReq) => {
            const token = rpcToken();
            if (token) {
              proxyReq.setHeader("X-Yuncai-Token", token);
            }
          });
        },
      },
    },
  },
});
