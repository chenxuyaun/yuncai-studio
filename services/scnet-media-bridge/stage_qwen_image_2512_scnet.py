#!/usr/bin/env python3
"""Download pinned Qwen-Image-2512 weights directly on the SCNet login node."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import posixpath
import re
import subprocess
import sys
import time
from pathlib import PurePosixPath
from urllib.parse import quote


BASE_REPO = "Qwen/Qwen-Image-2512"
BASE_REVISION = "05b946f4054ba58ab9871579d94bbf5236a55af8"
LIGHTNING_REPO = "lightx2v/Qwen-Image-2512-Lightning"
LIGHTNING_REVISION = "c2511f53d2c904f41658426261dc76d03cda6799"
LIGHTNING_FILE = "Qwen-Image-2512-Lightning-8steps-V1.0-bf16.safetensors"
LIGHTNING_SIZE = 849_608_296
LIGHTNING_SHA256 = "b48fb1a8edd939354579c1cf0b403c92f28879b32dddbaaa91b9d424bfc72081"
REMOTE_ROOT = "/work1/share/acu34xik95/models/qwen-image-2512"
HEX_SHA256 = re.compile(r"^[0-9a-f]{64}$")


def curl_base() -> list[str]:
    modelscope_ip = os.environ.get("MODELSCOPE_IP", "").strip()
    cdn_ip = os.environ.get("MODELSCOPE_CDN_IP", "").strip()
    if not modelscope_ip or not cdn_ip:
        raise RuntimeError("MODELSCOPE_IP and MODELSCOPE_CDN_IP must be supplied")
    return [
        "curl", "--noproxy", "*",
        "--resolve", f"modelscope.cn:443:{modelscope_ip}",
        "--resolve", f"cdn-lfs-cn-1.modelscope.cn:443:{cdn_ip}",
        "--connect-timeout", "20", "--retry", "5", "--retry-delay", "2",
        "--retry-connrefused",
    ]


def run_curl(args: list[str], *, timeout: int = 180) -> bytes:
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, check=False)
    if result.returncode:
        detail = result.stderr.decode("utf-8", errors="replace")[-400:].strip()
        raise RuntimeError(f"curl failed ({result.returncode}): {detail}")
    return result.stdout


def safe_path(value: str) -> str:
    path = PurePosixPath(value)
    if path.is_absolute() or not path.parts or any(part in {".", ".."} for part in path.parts):
        raise ValueError(f"unsafe upstream model path: {value!r}")
    return str(path)


def manifest(repo: str, revision: str) -> list[tuple[str, int, str]]:
    api = f"https://modelscope.cn/api/v1/models/{repo}/repo/files"
    raw = run_curl(
        curl_base() + [
            "--fail", "--silent", "--show-error", "--location", "--get",
            "--data-urlencode", f"Revision={revision}",
            "--data-urlencode", "Recursive=True", api,
        ],
    )
    payload = json.loads(raw)
    if not payload.get("Success"):
        raise RuntimeError(f"ModelScope manifest failed for {repo}")
    files: list[tuple[str, int, str]] = []
    for item in payload["Data"]["Files"]:
        if item.get("Type") != "blob":
            continue
        path = safe_path(str(item.get("Path", "")))
        size = int(item.get("Size", -1))
        digest = str(item.get("Sha256", "")).lower()
        if size < 0 or not HEX_SHA256.fullmatch(digest):
            raise RuntimeError(f"ModelScope metadata lacks size or SHA-256 for {repo}/{path}")
        # ModelScope returns the commit that last changed each file in this
        # snapshot, which can differ from the requested repository revision.
        # The resolve URL below remains pinned to `revision`; downloaded bytes
        # must match the SHA-256 supplied by this revision's manifest.
        files.append((path, size, digest))
    if not files:
        raise RuntimeError(f"ModelScope returned no files for {repo}")
    return files


def file_size(path: str) -> int | None:
    try:
        return os.path.getsize(path)
    except FileNotFoundError:
        return None


def file_sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as source:
        while chunk := source.read(16 * 1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def verified_sha256(path: str, expected: str) -> str:
    actual = ""
    for attempt in range(6):
        actual = file_sha256(path)
        if actual == expected:
            return actual
        if attempt < 5:
            time.sleep(3)
    return actual


def transfer(repo: str, revision: str, relative: str, size: int, digest: str) -> None:
    final_path = posixpath.join(REMOTE_ROOT, relative)
    part_path = final_path + ".part"
    os.makedirs(posixpath.dirname(final_path), mode=0o700, exist_ok=True)

    final_size = file_size(final_path)
    if final_size is not None:
        if final_size == size and verified_sha256(final_path, digest) == digest:
            print(f"HAVE {relative} {size}", flush=True)
            return
        raise RuntimeError(f"existing file fails size/hash validation: {relative}")

    part_size = file_size(part_path) or 0
    if part_size == size:
        if verified_sha256(part_path, digest) == digest:
            os.replace(part_path, final_path)
            print(f"VERIFIED {relative} {size} {digest}", flush=True)
            return
        os.replace(part_path, f"{part_path}.bad-{int(time.time())}")
        part_size = 0
    elif part_size > size:
        os.replace(part_path, f"{part_path}.oversize-{int(time.time())}")
        part_size = 0

    url = f"https://modelscope.cn/models/{repo}/resolve/{revision}/{quote(relative, safe='/')}"
    print(f"GET {relative} from byte {part_size} of {size}", flush=True)
    command = curl_base() + [
        "--fail", "--silent", "--show-error", "--location", "--continue-at", "-",
        "--output", part_path, url,
    ]
    result = subprocess.run(command, check=False)
    if result.returncode:
        raise RuntimeError(f"direct SCNet download failed for {relative} (curl {result.returncode}); partial retained")
    actual_size = file_size(part_path)
    if actual_size != size:
        raise RuntimeError(f"size mismatch for {relative}: expected {size}, got {actual_size}; partial retained")
    actual_hash = verified_sha256(part_path, digest)
    if actual_hash != digest:
        raise RuntimeError(f"SHA-256 mismatch for {relative}: expected {digest}, got {actual_hash}; partial retained")
    os.replace(part_path, final_path)
    print(f"VERIFIED {relative} {size} {digest}", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preflight", action="store_true", help="verify pinned manifests and direct NFS access only")
    args = parser.parse_args()

    os.makedirs(REMOTE_ROOT, mode=0o700, exist_ok=True)
    if not os.access(REMOTE_ROOT, os.W_OK):
        raise RuntimeError("private /work1 model directory is not writable")
    base_files = manifest(BASE_REPO, BASE_REVISION)
    lightning_files = manifest(LIGHTNING_REPO, LIGHTNING_REVISION)
    lightning = next((item for item in lightning_files if item[0] == LIGHTNING_FILE), None)
    if lightning != (LIGHTNING_FILE, LIGHTNING_SIZE, LIGHTNING_SHA256):
        raise RuntimeError("pinned LightX2V 8-step LoRA metadata does not match expected size/SHA-256")
    print(f"BASE {BASE_REPO}@{BASE_REVISION} files={len(base_files)} bytes={sum(f[1] for f in base_files)}", flush=True)
    print(f"LIGHTNING {LIGHTNING_REPO}@{LIGHTNING_REVISION} {LIGHTNING_FILE} bytes={LIGHTNING_SIZE}", flush=True)
    if args.preflight:
        print("DIRECT_SCNET_PREFLIGHT=PASS", flush=True)
        return 0

    for index, (path, size, digest) in enumerate(base_files, start=1):
        print(f"[{index}/{len(base_files)}]", flush=True)
        transfer(BASE_REPO, BASE_REVISION, path, size, digest)
    lightning_relative = posixpath.join("lightning", LIGHTNING_FILE)
    transfer(LIGHTNING_REPO, LIGHTNING_REVISION, LIGHTNING_FILE, LIGHTNING_SIZE, LIGHTNING_SHA256)
    staged_lora = posixpath.join(REMOTE_ROOT, LIGHTNING_FILE)
    final_lora = posixpath.join(REMOTE_ROOT, lightning_relative)
    os.makedirs(posixpath.dirname(final_lora), mode=0o700, exist_ok=True)
    if os.path.exists(final_lora):
        if file_size(final_lora) != LIGHTNING_SIZE or verified_sha256(final_lora, LIGHTNING_SHA256) != LIGHTNING_SHA256:
            raise RuntimeError("existing Lightning LoRA target fails validation")
        os.unlink(staged_lora)
    else:
        os.replace(staged_lora, final_lora)
    print("QWEN_IMAGE_2512_ASSETS=PASS", flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"stage_qwen_image_2512_scnet: {exc}", file=sys.stderr)
        raise SystemExit(1)
