#!/usr/bin/env python3
"""模拟 Muse worker（仅测试用）。

用途：在没有真实上游 worker 时，把媒体桥的「建任务 → 认领 → 回传 → 取图」契约跑通，
用来验证客户端（云章 / dsh）的调用逻辑，不产出真实画面。

用法：
  python scripts/mock-worker.py --base http://127.0.0.1:8793 --token <token> [--once]
"""
import argparse
import base64
import json
import time
import urllib.request

# 1x1 透明 PNG（最小合法图）
_TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def call(url: str, token: str, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, method="POST" if data else "GET")
    req.add_header("X-Bridge-Token", token)
    if data:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode() or "{}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8793")
    ap.add_argument("--token", required=True)
    ap.add_argument("--once", action="store_true", help="处理一个任务就退出")
    ap.add_argument("--interval", type=float, default=1.0)
    args = ap.parse_args()

    done = 0
    while True:
        jobs = call(f"{args.base}/api/jobs", args.token).get("jobs", [])
        pending = [j for j in jobs if j.get("status") == "pending"]
        if pending:
            job = pending[0]
            jid = job["id"]
            call(f"{args.base}/claim/{jid}", args.token, {})
            call(
                f"{args.base}/result/{jid}",
                args.token,
                {
                    "status": "done",
                    "files": [{"name": f"{jid}.png", "b64": base64.b64encode(_TINY_PNG).decode()}],
                },
            )
            print(f"mock worker: 完成 {jid}", flush=True)
            done += 1
            if args.once:
                return
        else:
            if args.once:
                print("mock worker: 没有 pending 任务", flush=True)
                return
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
