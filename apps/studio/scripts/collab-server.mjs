/**
 * 云章独立托管 Hocuspocus 实时协作服务端（Yjs CRDT + Token 鉴权 + 磁盘房间持久化）。
 *
 * 环境变量：
 *   COLLAB_PORT      监听端口（默认 1234）
 *   COLLAB_HOST      监听地址（默认 0.0.0.0）
 *   COLLAB_TOKEN     可选鉴权令牌；配置后客户端须携带相同 token 才可加入房间
 *   COLLAB_DATA_DIR  房间快照持久化目录（默认 ./.collab-data）
 *
 * 启动：pnpm run collab:server
 */
import fs from "node:fs";
import path from "node:path";
import { Server } from "@hocuspocus/server";
import * as Y from "yjs";

function sanitizeRoomFilename(name) {
  return name.replaceAll(/[^a-zA-Z0-9._-]/g, "_") + ".yjs";
}

export function createCollabServer(opts = {}) {
  const port = Number(opts.port ?? process.env.COLLAB_PORT ?? 1234);
  const address = opts.address ?? process.env.COLLAB_HOST ?? "0.0.0.0";
  const expectedToken = (opts.token ?? process.env.COLLAB_TOKEN ?? "").trim();
  const dataDir = path.resolve(opts.dataDir ?? process.env.COLLAB_DATA_DIR ?? ".collab-data");

  fs.mkdirSync(dataDir, { recursive: true });

  return new Server({
    port,
    address,
    async onAuthenticate({ token }) {
      if (expectedToken && token !== expectedToken) {
        throw new Error("无效的协作房间令牌");
      }
      return { user: { authenticated: true } };
    },
    async onLoadDocument({ documentName, document }) {
      const filePath = path.join(dataDir, sanitizeRoomFilename(documentName));
      if (fs.existsSync(filePath)) {
        const buf = fs.readFileSync(filePath);
        if (buf.length > 0) {
          Y.applyUpdate(document, new Uint8Array(buf));
        }
      }
    },
    async onStoreDocument({ documentName, document }) {
      const filePath = path.join(dataDir, sanitizeRoomFilename(documentName));
      const update = Y.encodeStateAsUpdate(document);
      fs.writeFileSync(filePath, Buffer.from(update));
    },
  });
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isMain) {
  const server = createCollabServer();
  server.listen().then(() => {
    const port = process.env.COLLAB_PORT ?? 1234;
    const host = process.env.COLLAB_HOST ?? "0.0.0.0";
    console.log(`[yuncai-collab] Hocuspocus server listening on ws://${host}:${port}`);
  });
}
