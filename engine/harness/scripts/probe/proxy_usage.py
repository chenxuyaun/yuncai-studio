"""ROUND-4 A/B instrumentation proxy: same key-swap as fake_provider_proxy.py,
plus the two measurements the A/B needs.

Why a second proxy instead of editing the ROUND-3 one: that file is archived
evidence for ROUND-3's conclusions, and its log is quoted in MASTER.md. Editing
it would make the archived run unreproducible. This is a strict superset.

What it adds, and why each one is a real measurement rather than a guess:

  messages_chars
      Sum of len(json.dumps(m)) over the request's `messages` array. This is the
      EXACT size of the context the model is being fed on that call. It needs no
      cooperation from the upstream and no tokenizer, so it is the honest
      primary signal for "does the context actually grow between rounds".

  usage
      Captured only if the upstream chooses to send it. We deliberately do NOT
      inject `stream_options.include_usage` by default: an extra trailing SSE
      chunk with `choices: []` is legal OpenAI wire format but a strict client
      parser may reject it, and breaking the turn would cost more than the token
      count is worth. `--inject-usage` turns it on for a one-off compatibility
      test, off by default.

Also records message_count and the roles, so a request can be attributed to a
round without trusting the harness's own bookkeeping.

Usage:
    python proxy_usage.py --port 8401 --log <path> [--inject-usage]
"""
from __future__ import annotations

import argparse
import json
import os
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

KEY_FILE = os.path.join(os.path.expanduser("~"), ".dsh", "openai-gateway", "api-key")

UPSTREAM = "http://127.0.0.1:8326"
UPSTREAM_KEY = ""
LOG_PATH = ""
INJECT_USAGE = False
RUN_TAG = ""

_log_lock = threading.Lock()


def log(entry: dict) -> None:
    entry.setdefault("run_tag", RUN_TAG)
    line = json.dumps(entry, ensure_ascii=False)
    with _log_lock:
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
            fh.flush()
            os.fsync(fh.fileno())
    print(line, flush=True)


def describe_messages(payload: dict) -> dict:
    """Exact context size + shape, computed locally, no upstream cooperation."""
    messages = payload.get("messages") or []
    total = 0
    roles: list[str] = []
    system_chars = 0
    for m in messages:
        try:
            size = len(json.dumps(m, ensure_ascii=False))
            total += size
            if isinstance(m, dict) and m.get("role") == "system":
                system_chars += size
        except (TypeError, ValueError):
            pass
        if isinstance(m, dict):
            roles.append(str(m.get("role")))
    tools = payload.get("tools") or []
    return {
        "message_count": len(messages),
        "messages_chars": total,
        # ROUND-8: the two fixed-cost terms, separated. `system_chars` isolates the
        # system prompt (plan-mode/skill sections live there); `tool_count` +
        # `tool_names` make a tools-surface change verifiable from the log alone.
        "system_chars": system_chars,
        "tool_count": len(tools),
        "tool_names": [
            (t.get("function") or {}).get("name") or t.get("name")
            for t in tools if isinstance(t, dict)
        ],
        "tool_schema_chars": len(json.dumps(tools, ensure_ascii=False)) if tools else 0,
        # the runtime's own per-call output clamp: the direct evidence for the
        # context-starvation failure mode (added in ROUND-7; older logs lack it).
        # ROUND-8: this runtime sends the OpenAI `max_completion_tokens` key, not
        # `max_tokens` (arm D's raw bodies showed it) -- so log both, or the U22
        # clamp readings would silently be None.
        "max_tokens": payload.get("max_tokens"),
        "max_completion_tokens": payload.get("max_completion_tokens"),
    }


def parse_usage(obj: object) -> dict | None:
    if isinstance(obj, dict) and isinstance(obj.get("usage"), dict):
        return obj["usage"]
    return None


class Proxy(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args) -> None:
        pass

    def _read(self) -> tuple[dict, bytes, dict | None]:
        auth = self.headers.get("Authorization") or ""
        body = b""
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            body = self.rfile.read(length)
        info: dict = {
            "t": round(time.time(), 3),
            "method": self.command,
            "path": self.path,
            "inbound_token_len": len(auth.partition(" ")[2]),
        }
        payload = None
        if body:
            try:
                payload = json.loads(body.decode("utf-8"))
            except Exception:
                info["body_bytes"] = len(body)
        if isinstance(payload, dict):
            info["model"] = payload.get("model")
            info["stream"] = payload.get("stream")
            info.update(describe_messages(payload))
            if INJECT_USAGE and payload.get("stream"):
                payload["stream_options"] = {"include_usage": True}
                body = json.dumps(payload).encode("utf-8")
        return info, body, payload

    def _forward(self, body: bytes, stream: bool) -> None:
        headers = {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + UPSTREAM_KEY,
            "Accept": self.headers.get("Accept") or "*/*",
        }
        req = urllib.request.Request(UPSTREAM + self.path, data=body or None,
                                     headers=headers, method=self.command)
        t0 = time.time()
        try:
            upstream = urllib.request.urlopen(req, timeout=900)
        except urllib.error.HTTPError as exc:
            detail = exc.read(2000)
            log({"forward_error": exc.code,
                 "detail": detail[:400].decode("utf-8", "replace")})
            self.send_response(exc.code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(detail)))
            self.end_headers()
            self.wfile.write(detail)
            return

        status = upstream.status
        ctype = upstream.headers.get("Content-Type", "application/json")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        if stream:
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            chunks = 0
            usage = None
            tail = b""
            try:
                for raw in upstream:
                    if not raw:
                        continue
                    chunks += 1
                    # Keep the last few KB so a usage-bearing final chunk can be
                    # recovered even when the upstream never sends it on its own.
                    tail = (tail + raw)[-8192:]
                    self.wfile.write(b"%X\r\n" % len(raw) + raw + b"\r\n")
                    self.wfile.flush()
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError) as exc:
                log({"stream_client_gone": type(exc).__name__, "chunks": chunks})
                return
            for line in tail.split(b"\n"):
                line = line.strip()
                if line.startswith(b"data:"):
                    try:
                        usage = parse_usage(json.loads(line[5:].strip())) or usage
                    except Exception:
                        pass
            log({"forward_ok": True, "status": status, "chunks": chunks,
                 "elapsed": round(time.time() - t0, 2), "usage": usage})
        else:
            payload = upstream.read()
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            usage = None
            try:
                usage = parse_usage(json.loads(payload.decode("utf-8")))
            except Exception:
                pass
            log({"forward_ok": True, "status": status, "bytes": len(payload),
                 "elapsed": round(time.time() - t0, 2), "usage": usage})

    def do_GET(self) -> None:  # noqa: N802
        info, _body, _p = self._read()
        log(info)
        self._forward(b"", stream=False)

    def do_POST(self) -> None:  # noqa: N802
        info, body, _p = self._read()
        log(info)
        self._forward(body, stream=bool(info.get("stream")))


def main() -> int:
    global UPSTREAM, UPSTREAM_KEY, LOG_PATH, INJECT_USAGE, RUN_TAG
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8401)
    ap.add_argument("--upstream", default=UPSTREAM)
    ap.add_argument("--log", required=True)
    ap.add_argument("--tag", default="")
    ap.add_argument("--inject-usage", action="store_true")
    args = ap.parse_args()
    UPSTREAM = args.upstream.rstrip("/")
    LOG_PATH = args.log
    INJECT_USAGE = args.inject_usage
    RUN_TAG = args.tag
    os.makedirs(os.path.dirname(os.path.abspath(LOG_PATH)), exist_ok=True)
    UPSTREAM_KEY = open(KEY_FILE, encoding="utf-8").read().strip()
    print(f"proxy 127.0.0.1:{args.port} -> {UPSTREAM} tag={RUN_TAG!r} "
          f"inject_usage={INJECT_USAGE} log={LOG_PATH}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", args.port), Proxy).serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
