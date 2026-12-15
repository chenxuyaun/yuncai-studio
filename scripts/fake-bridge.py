#!/usr/bin/env python3
"""本地「假媒体桥」—— 用于验证云章的真实 HTTP 链路，不调用任何真实模型。

它实现 `crates/yz-kernel/src/provider.rs::BridgeProvider` 依赖的契约：

    POST /v1/images/generations   {prompt, n, wait, size?}
    POST /v1/images/edits         {prompt, image(data URL), n, wait, size?}
    请求头 X-Bridge-Token: <token>
    响应   {"data": [{"b64_json": "<PNG base64>"}]}

用途：在没有服务商/没有 GPU worker 的机器上，证明「提交 → HTTP → 解码 → 落资产
→ 写历史 → 界面显示」这条链路是通的。**它生成的图是程序画的，不是模型产物。**

用法：
    python scripts/fake-bridge.py --token dev-token --port 8792
    python scripts/fake-bridge.py --token dev-token --delay 2     # 模拟慢生成
然后启动应用：
    $env:PC_BRIDGE_URL="http://127.0.0.1:8792"; $env:PC_BRIDGE_TOKEN="dev-token"
    cargo run -p yuncai-desktop
"""

from __future__ import annotations

import argparse
import base64
import json
import struct
import sys
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def encode_png(width: int, height: int, pixel) -> bytes:
    """最小 PNG 编码器（RGB8，无滤波）：不依赖 Pillow。"""
    rows = bytearray()
    for y in range(height):
        rows.append(0)  # filter type 0
        for x in range(width):
            rows.extend(pixel(x, y))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(rows), 6))
        + chunk(b"IEND", b"")
    )


def render(prompt: str, width: int, height: int) -> bytes:
    """按提示词生成一张可辨认的条纹图：不同提示词颜色不同，方便肉眼核对。"""
    seed = zlib.crc32(prompt.encode("utf-8")) & 0xFFFFFFFF
    base = (seed & 0xFF, (seed >> 8) & 0xFF, (seed >> 16) & 0xFF)
    accent = (240, 90, 54)  # 品牌朱橙，画几条参考线

    def pixel(x: int, y: int):
        stripe = ((x + y) // 24) % 2 == 0
        if x % 160 == 0 or y % 120 == 0:
            return accent
        if stripe:
            return base
        return tuple(max(0, channel - 40) for channel in base)

    return encode_png(width, height, pixel)


def parse_size(raw, fallback=(1024, 1024)) -> tuple[int, int]:
    """接受 "1536x1024" / [1536, 1024] / {"width":..,"height":..}，都不认识就用默认。"""
    try:
        if isinstance(raw, str) and "x" in raw.lower():
            left, right = raw.lower().split("x", 1)
            width, height = int(left), int(right)
            if 64 <= width <= 4096 and 64 <= height <= 4096:
                return width, height
        if isinstance(raw, (list, tuple)) and len(raw) == 2:
            return int(raw[0]), int(raw[1])
        if isinstance(raw, dict) and "width" in raw and "height" in raw:
            return int(raw["width"]), int(raw["height"])
    except (TypeError, ValueError):
        pass
    return fallback


class Handler(BaseHTTPRequestHandler):
    token = ""
    delay = 0.0

    # 关掉默认的每请求 stderr 噪声，改成结构化日志
    def log_message(self, fmt, *args):  # noqa: A003
        return

    def _reply(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        if self.path.rstrip("/") in ("/health", "/v1/health"):
            self._reply(200, {"ok": True, "mode": "fake-bridge"})
            return
        self._reply(404, {"error": {"message": "not found"}})

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        token = self.headers.get("X-Bridge-Token", "")
        if token != self.token:
            print(f"[fake-bridge] 401 鉴权失败 path={self.path}", flush=True)
            self._reply(401, {"error": {"message": "invalid bridge token"}})
            return

        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as error:
            self._reply(400, {"error": {"message": f"bad json: {error}"}})
            return

        path = self.path.split("?")[0].rstrip("/")
        if path not in ("/v1/images/generations", "/v1/images/edits"):
            self._reply(404, {"error": {"message": f"unknown endpoint {path}"}})
            return

        prompt = str(body.get("prompt") or "")
        width, height = parse_size(body.get("size"))
        wait = float(body.get("wait") or 0)
        sleep_for = min(self.delay, wait) if wait else self.delay
        if sleep_for > 0:
            time.sleep(sleep_for)

        has_image = isinstance(body.get("image"), str)
        png = render(prompt, width, height)
        b64 = base64.b64encode(png).decode("ascii")
        print(
            f"[fake-bridge] 200 {path} size={width}x{height} "
            f"n={body.get('n')} image={'yes' if has_image else 'no'} "
            f"png={len(png)}B prompt={prompt[:28]!r}",
            flush=True,
        )
        self._reply(200, {"created": int(time.time()), "data": [{"b64_json": b64}], "job_id": "fake"})


def main() -> int:
    parser = argparse.ArgumentParser(description="云章本地假媒体桥（仅用于链路验证）")
    parser.add_argument("--token", default="dev-token", help="期望的 X-Bridge-Token")
    parser.add_argument("--port", type=int, default=8792, help="监听端口，默认 8792")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--delay", type=float, default=0.0, help="每次生成模拟耗时（秒）")
    args = parser.parse_args()

    Handler.token = args.token
    Handler.delay = max(0.0, args.delay)
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(
        f"[fake-bridge] listening on http://{args.host}:{args.port} "
        f"(token={args.token!r}, delay={Handler.delay}s)",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("[fake-bridge] stopping", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
