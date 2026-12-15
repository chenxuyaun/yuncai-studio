#!/usr/bin/env python3
"""Stream checksum-pinned Qwen-Image-2512 assets from 124 to SCNet /work1."""

from __future__ import annotations

import argparse
import os
import posixpath
import re
import shlex
import subprocess
import sys
import time
from pathlib import PurePosixPath
from urllib.parse import quote

import requests


MODEL_ID = "Qwen/Qwen-Image-2512"
MODEL_REVISION = "05b946f4054ba58ab9871579d94bbf5236a55af8"
LIGHTNING_REVISION = "4609161e308ce82018a42c2a0c9b107e865bb751"
LIGHTNING_FILE = "Qwen-Image-2512-Lightning-8steps-V1.0-bf16.safetensors"
LIGHTNING_SIZE = 849_608_296
LIGHTNING_SHA256 = "b48fb1a8edd939354579c1cf0b403c92f28879b32dddbaaa91b9d424bfc72081"
REMOTE_ROOT = "/work1/share/acu34xik95/models/qwen-image-2512"
SSH = [
    "ssh", "-F", "/home/ubuntu/.ssh/scnet_config", "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=20", "scnet",
]


def run_remote(command: str, *, check: bool = True, timeout: int = 120) -> str:
    result = subprocess.run(
        SSH + [command], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        check=False, timeout=timeout, text=True,
    )
    if check and result.returncode:
        raise RuntimeError(f"SCNet command failed with exit code {result.returncode}")
    return result.stdout.strip()


def safe_relative_path(value: str) -> str:
    path = PurePosixPath(value)
    if path.is_absolute() or not path.parts or any(part in {".", ".."} for part in path.parts):
        raise ValueError(f"unsafe upstream model path: {value!r}")
    return str(path)


def file_manifest(session: requests.Session) -> list[tuple[str, int, str, str]]:
    api = f"https://modelscope.cn/api/v1/models/{MODEL_ID}/repo/files"
    response = session.get(
        api,
        params={"Revision": MODEL_REVISION, "Recursive": "True"},
        timeout=(20, 90),
    )
    response.raise_for_status()
    payload = response.json()
    if not payload.get("Success"):
        raise RuntimeError("ModelScope did not return a successful model manifest")
    entries = payload["Data"]["Files"]
    manifest: list[tuple[str, int, str, str]] = []
    for entry in entries:
        if entry.get("Type") != "blob":
            continue
        relative = safe_relative_path(str(entry.get("Path", "")))
        size = int(entry.get("Size", -1))
        digest = str(entry.get("Sha256", "")).lower()
        revision = str(entry.get("Revision", ""))
        if size < 0 or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise RuntimeError(f"ModelScope metadata lacks a size/hash for {relative}")
        if revision != MODEL_REVISION:
            raise RuntimeError(f"ModelScope revision mismatch for {relative}")
        manifest.append((relative, size, digest, "modelscope"))
    if not manifest:
        raise RuntimeError("ModelScope returned an empty model manifest")
    return manifest


def remote_size(path: str) -> int | None:
    output = run_remote(f"stat -c %s -- {shlex.quote(path)}", check=False)
    return int(output) if output.isdigit() else None


def remote_hash(path: str) -> str | None:
    output = run_remote(f"sha256sum -- {shlex.quote(path)}", check=False, timeout=1800)
    return output.split()[0].lower() if output else None


def remote_hash_retry(path: str, expected: str) -> str | None:
    actual = None
    for attempt in range(6):
        actual = remote_hash(path)
        if actual == expected:
            return actual
        if attempt < 5:
            time.sleep(3)
    return actual


def transfer_file(
    session: requests.Session,
    relative: str,
    expected_size: int,
    expected_hash: str,
    source: str,
) -> None:
    final_path = posixpath.join(REMOTE_ROOT, relative)
    part_path = final_path + ".part"
    parent = posixpath.dirname(final_path)
    run_remote(f"umask 077; mkdir -p -- {shlex.quote(parent)}")

    final_size = remote_size(final_path)
    if final_size is not None:
        if final_size == expected_size and remote_hash_retry(final_path, expected_hash) == expected_hash:
            print(f"HAVE {relative} {expected_size}", flush=True)
            return
        raise RuntimeError(f"Existing SCNet file fails size/hash verification: {relative}")

    offset = remote_size(part_path) or 0
    if offset >= expected_size:
        if offset == expected_size and remote_hash_retry(part_path, expected_hash) == expected_hash:
            run_remote(f"mv -- {shlex.quote(part_path)} {shlex.quote(final_path)}")
            print(f"VERIFIED {relative} {expected_size} {expected_hash}", flush=True)
            return
        archived = f"{part_path}.bad-{int(time.time())}"
        run_remote(f"mv -- {shlex.quote(part_path)} {shlex.quote(archived)}")
        offset = 0

    if source == "modelscope":
        url = (
            f"https://modelscope.cn/models/{MODEL_ID}/resolve/"
            f"{MODEL_REVISION}/{quote(relative, safe='/')}"
        )
    elif source == "huggingface":
        url = (
            "https://huggingface.co/lightx2v/Qwen-Image-2512-Lightning/resolve/"
            f"{LIGHTNING_REVISION}/{quote(relative, safe='/')}"
        )
    else:
        raise ValueError("unknown weight source")

    headers = {"Range": f"bytes={offset}-"} if offset else {}
    response = session.get(url, headers=headers, stream=True, timeout=(30, 180))
    if offset:
        if response.status_code != 206:
            response.close()
            archived = f"{part_path}.restart-{int(time.time())}"
            if remote_size(part_path):
                run_remote(f"mv -- {shlex.quote(part_path)} {shlex.quote(archived)}")
            offset = 0
            response = session.get(url, stream=True, timeout=(30, 180))
        else:
            content_range = response.headers.get("Content-Range", "")
            match = re.match(r"bytes (\d+)-\d+/(\d+|\*)$", content_range)
            if not match or int(match.group(1)) != offset:
                response.close()
                raise RuntimeError(f"upstream returned an invalid Range response for {relative}")
    expected_status = 206 if offset else 200
    if response.status_code != expected_status:
        status = response.status_code
        response.close()
        raise RuntimeError(f"upstream returned HTTP {status} for {relative}")

    mode = ">>" if offset else ">"
    command = f"umask 077; cat {mode} {shlex.quote(part_path)}"
    process = subprocess.Popen(SSH + [command], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    assert process.stdin is not None
    sent = offset
    last_report = sent
    print(f"GET {relative} from byte {offset} of {expected_size}", flush=True)
    try:
        for chunk in response.iter_content(chunk_size=1024 * 1024):
            if not chunk:
                continue
            process.stdin.write(chunk)
            sent += len(chunk)
            if sent - last_report >= 1024 * 1024 * 1024:
                print(f"PROGRESS {relative} {sent}/{expected_size}", flush=True)
                last_report = sent
        process.stdin.close()
        return_code = process.wait()
    except BaseException:
        response.close()
        try:
            process.stdin.close()
        except BrokenPipeError:
            pass
        process.wait()
        raise
    finally:
        response.close()
    if return_code:
        raise RuntimeError(f"SCNet stream write failed for {relative}")
    if sent != expected_size:
        raise RuntimeError(f"stream byte count mismatch for {relative}: {sent} != {expected_size}")
    if remote_size(part_path) != expected_size:
        raise RuntimeError(f"SCNet file size mismatch for {relative}")
    if remote_hash_retry(part_path, expected_hash) != expected_hash:
        actual = remote_hash(part_path) or "unavailable"
        raise RuntimeError(f"SCNet SHA-256 mismatch for {relative}: expected {expected_hash}, got {actual}; partial retained")
    run_remote(f"mv -- {shlex.quote(part_path)} {shlex.quote(final_path)}")
    print(f"VERIFIED {relative} {expected_size} {expected_hash}", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preflight", action="store_true", help="verify the pinned manifest and remote NFS only")
    args = parser.parse_args()
    proxy = os.environ.get("TG_PROXY", "").strip()
    if not proxy:
        raise RuntimeError("TG_PROXY is unavailable in the 124 environment")
    session = requests.Session()
    session.proxies.update({"http": proxy, "https": proxy})
    run_remote(f"umask 077; mkdir -p -- {shlex.quote(REMOTE_ROOT)}")

    manifest = file_manifest(session)
    model_total = sum(item[1] for item in manifest)
    print(f"MODEL {MODEL_ID}@{MODEL_REVISION} files={len(manifest)} bytes={model_total}", flush=True)
    if args.preflight:
        print("PREFLIGHT=PASS", flush=True)
        return 0
    for index, item in enumerate(manifest, start=1):
        print(f"[{index}/{len(manifest)}]", flush=True)
        transfer_file(session, *item)

    print("LIGHTNING 8-step BF16", flush=True)
    transfer_file(session, LIGHTNING_FILE, LIGHTNING_SIZE, LIGHTNING_SHA256, "huggingface")
    print("QWEN_IMAGE_2512_ASSETS=PASS", flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"stage_qwen_image_2512: {exc}", file=sys.stderr)
        raise SystemExit(1)
