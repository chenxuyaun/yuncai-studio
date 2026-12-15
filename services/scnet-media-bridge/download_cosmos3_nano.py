#!/usr/bin/env python3
"""Download and verify Cosmos3-Nano from the SCNet-reachable ModelScope mirror.

Run this on an SCNet login node, not in a Slurm compute job: compute nodes have
no outbound route. Large files are fetched with curl/IPv4 and can be resumed by
rerunning the script. Every file is checked against the pinned Hugging Face
tree's size and Git LFS SHA-256 (or Git blob SHA-1) before it is installed.
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import json
import os
import subprocess
from pathlib import Path


REPO_ID = "nvidia/Cosmos3-Nano"
MODEL_SCOPE_ID = "nv-community/Cosmos3-Nano"
REVISION = "45666784803b3a7ad577e0def405f9afcc3bddb2"
MODEL_DIR = Path(os.environ.get("COSMOS3_MODEL_DIR", "/public/share/acu34xik95/models/cosmos3-nano"))
TREE_URL = f"https://hf-mirror.com/api/models/{REPO_ID}/tree/{REVISION}?recursive=true"
MODELSCOPE_FILE_URL = f"https://modelscope.cn/api/v1/models/{MODEL_SCOPE_ID}/repo"
MAX_WORKERS = int(os.environ.get("COSMOS3_DOWNLOAD_WORKERS", "4"))


def run_curl(args: list[str], *, capture: bool = False) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        [
            "curl",
            "--ipv4",
            "--fail",
            "--location",
            "--silent",
            "--show-error",
            "--retry",
            "8",
            "--retry-delay",
            "2",
            "--connect-timeout",
            "20",
            *args,
        ],
        check=True,
        stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
    )


def git_blob_sha1(path: Path) -> str:
    size = path.stat().st_size
    digest = hashlib.sha1()
    digest.update(f"blob {size}\0".encode())
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(8 * 1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def expected_digest(item: dict[str, object]) -> tuple[str, str] | None:
    lfs = item.get("lfs")
    if isinstance(lfs, dict) and isinstance(lfs.get("oid"), str):
        return "sha256", str(lfs["oid"])
    oid = item.get("oid")
    if isinstance(oid, str) and len(oid) == 40:
        return "git-sha1", oid
    return None


def is_verified(path: Path, item: dict[str, object]) -> bool:
    if not path.is_file() or path.stat().st_size != int(item["size"]):
        return False
    digest = expected_digest(item)
    if digest is None:
        return True
    kind, expected = digest
    actual = sha256(path) if kind == "sha256" else git_blob_sha1(path)
    return actual == expected


def download_one(item: dict[str, object]) -> tuple[str, str]:
    rel = str(item["path"])
    expected_size = int(item["size"])
    target = MODEL_DIR / rel
    partial = target.with_name(target.name + ".part")
    target.parent.mkdir(parents=True, exist_ok=True)

    if is_verified(target, item):
        return "SKIP_VERIFIED", rel

    if partial.exists():
        if partial.stat().st_size >= expected_size:
            if is_verified(partial, item):
                partial.replace(target)
                return "SKIP_VERIFIED_PARTIAL", rel
            partial.unlink()

    if target.exists():
        if target.stat().st_size < expected_size:
            target.replace(partial)
        else:
            target.unlink()
    if partial.exists() and partial.stat().st_size > expected_size:
        partial.unlink()

    print("DOWNLOAD_START", rel, expected_size, flush=True)
    run_curl(
        [
            "--continue-at",
            "-",
            "--max-time",
            "43200",
            "--output",
            str(partial),
            "--get",
            "--data-urlencode",
            "Revision=master",
            "--data-urlencode",
            f"FilePath={rel}",
            MODELSCOPE_FILE_URL,
        ]
    )

    if partial.stat().st_size != expected_size:
        raise RuntimeError(f"size mismatch for {rel}: {partial.stat().st_size} != {expected_size}")
    digest = expected_digest(item)
    if digest is not None:
        kind, expected = digest
        actual = sha256(partial) if kind == "sha256" else git_blob_sha1(partial)
        if actual != expected:
            partial.unlink()
            raise RuntimeError(f"{kind} mismatch for {rel}: {actual} != {expected}")

    partial.replace(target)
    return "DOWNLOADED_VERIFIED", rel


def main() -> None:
    if MAX_WORKERS < 1 or MAX_WORKERS > 8:
        raise ValueError("COSMOS3_DOWNLOAD_WORKERS must be between 1 and 8")
    MODEL_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(MODEL_DIR, 0o700)

    print("COSMOS3_REPO", REPO_ID, flush=True)
    print("COSMOS3_REVISION", REVISION, flush=True)
    print("COSMOS3_MODEL_DIR", MODEL_DIR, flush=True)
    print("COSMOS3_DOWNLOAD_SOURCE", MODEL_SCOPE_ID, flush=True)
    tree = json.loads(run_curl(["--max-time", "120", TREE_URL], capture=True).stdout)
    files = [item for item in tree if item.get("type") == "file"]
    files.sort(key=lambda item: int(item.get("size", 0)), reverse=True)
    total_bytes = sum(int(item["size"]) for item in files)
    print("COSMOS3_FILES", len(files), "TOTAL_BYTES", total_bytes, flush=True)

    errors: list[tuple[str, str]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
        futures = {pool.submit(download_one, item): str(item["path"]) for item in files}
        for future in concurrent.futures.as_completed(futures):
            rel = futures[future]
            try:
                status, rel = future.result()
                print(status, rel, flush=True)
            except Exception as exc:  # report every failure; reruns resume successful partial files
                errors.append((rel, repr(exc)))
                print("DOWNLOAD_FAILED", rel, repr(exc), flush=True)

    if errors:
        print("COSMOS3_DOWNLOAD_ERRORS", json.dumps(errors), flush=True)
        raise SystemExit(1)

    required = [
        MODEL_DIR / "transformer" / "config.json",
        MODEL_DIR / "transformer" / "diffusion_pytorch_model-00001-of-00007.safetensors",
        MODEL_DIR / "vae" / "config.json",
        MODEL_DIR / "vision_encoder" / "config.json",
    ]
    missing = [str(path) for path in required if not path.is_file()]
    if missing:
        raise RuntimeError("missing required Cosmos3 files: " + ", ".join(missing))

    installed_bytes = sum(path.stat().st_size for path in MODEL_DIR.rglob("*") if path.is_file())
    print("COSMOS3_DOWNLOADED_BYTES", installed_bytes, flush=True)
    print("COSMOS3_DOWNLOAD=PASS", flush=True)


if __name__ == "__main__":
    main()
