#!/usr/bin/env python3
"""Run a real Cosmos3 bridge -> Slurm -> MP4 API acceptance from server 124."""

from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def request(url: str, token: str, body: bytes | None = None):
    headers = {"X-Bridge-Token": token}
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = Request(url, data=body, headers=headers, method="POST" if body is not None else "GET")
    try:
        return urlopen(req, timeout=90)
    except HTTPError as error:
        if body is not None and error.code == 504:
            return error
        raise


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("image", type=Path)
    parser.add_argument("--base-url", default="http://127.0.0.1:18792")
    parser.add_argument("--token-file", type=Path, default=Path("/home/ubuntu/.config/yuncai-scnet-bridge/token"))
    parser.add_argument("--timeout", type=int, default=1800)
    args = parser.parse_args()

    image_bytes = args.image.read_bytes()
    if not image_bytes or len(image_bytes) > 8 * 1024 * 1024:
        raise SystemExit("test image must be between 1 byte and 8 MiB")
    mime = mimetypes.guess_type(args.image.name)[0]
    if mime not in {"image/png", "image/jpeg", "image/webp"}:
        raise SystemExit("test image must be PNG, JPEG, or WebP")
    token = args.token_file.read_text(encoding="utf-8").strip()
    if not token:
        raise SystemExit("bridge token file is empty")

    payload = {
        "image": f"data:{mime};base64,{base64.b64encode(image_bytes).decode('ascii')}",
        "prompt": (
            "Locked camera. Keep the exact composition and illustration style. "
            "Animate only two small steam curls rising gently from the coffee cup; "
            "the steam curls upward and fades. Every other object stays still at "
            "the same size and position. No zoom, pan, crop, or scene change."
        ),
        "negative_prompt": "whole-image zoom, camera movement, crop, pan, scene change, warped line art, flicker",
        "seed": 20261127,
    }
    response = request(
        f"{args.base_url.rstrip('/')}/v1/videos/cosmos3/generations",
        token,
        json.dumps(payload, ensure_ascii=False).encode("utf-8"),
    )
    receipt = json.loads(response.read().decode("utf-8"))
    job_id = receipt.get("job_id")
    if not isinstance(job_id, str) or len(job_id) != 32:
        raise SystemExit("bridge did not return a valid job ID")

    deadline = time.monotonic() + args.timeout
    while time.monotonic() < deadline:
        with request(f"{args.base_url.rstrip('/')}/api/jobs/{job_id}", token) as response:
            state = json.loads(response.read().decode("utf-8"))
        status = state.get("status")
        print("JOB_STATUS", status, flush=True)
        if status == "done":
            break
        if status == "error":
            raise SystemExit("bridge job failed: " + str(state.get("error") or "unknown error"))
        time.sleep(10)
    else:
        raise SystemExit(f"bridge job timed out: {job_id}")

    with request(f"{args.base_url.rstrip('/')}/api/jobs/{job_id}/files/video.mp4", token) as response:
        video = response.read()
    if len(video) < 1024 or len(video) < 12 or video[4:8] != b"ftyp":
        raise SystemExit("bridge returned an invalid MP4")
    print("COSMOS3_BRIDGE_API=PASS")
    print("JOB_ID", job_id)
    print("MP4_BYTES", len(video))


if __name__ == "__main__":
    main()
