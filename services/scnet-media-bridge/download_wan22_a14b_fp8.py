#!/usr/bin/env python3
"""Download checksum-pinned Wan2.2 I2V A14B FP8 weights on an SCNet login node.

SCNet login nodes do not resolve the Hugging Face mirror in this account, so
the mirror and Xet CDN IPs are explicit command-line options. The signed Xet
URL is still obtained from the mirror for every HTTP range request. Artifacts
are written to .part files and renamed only after the official SHA-256 matches.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import os
import shlex
import subprocess
import sys
from pathlib import Path


MIB = 1024 * 1024
GIB = 1024 * MIB
MIRROR_HOST = "hf-mirror.com"
XET_HOST = "cas-bridge.xethub.hf.co"
EXISTING_MODEL_ROOT = Path("/public/share/acu34xik95/models/wan22-ti2v-5b")
EXPECTED_T5_SHA256 = "7cace0da2b446bbbbc57d031ab6cf163a3d59b366da94e5afe36745b746fd81d"

FILES = (
    {
        "relative_path": "Wan2.1_VAE.pth",
        "repo": "Wan-AI/Wan2.2-I2V-A14B",
        "revision": "dfaf4867787b506ff2dd4910410b04bb7f280d5e",
        "filename": "Wan2.1_VAE.pth",
        "size": 507_609_880,
        "sha256": "38071ab59bd94681c686fa51d75a1968f64e470262043be31f7a094e442fd981",
    },
    {
        "relative_path": "high_noise_model/wan2.2_i2v_A14b_high_noise_scaled_fp8_e4m3_lightx2v_4step.safetensors",
        "repo": "lightx2v/Wan2.2-Distill-Models",
        "revision": "715f592b12e99e398923d255ee6a4dae85543cee",
        "filename": "wan2.2_i2v_A14b_high_noise_scaled_fp8_e4m3_lightx2v_4step.safetensors",
        "size": 15_007_794_120,
        "sha256": "9a1094bf57aaff9e735af253a5c3d8ef5a2b5d531feefcc7badf4d30f66a2dc1",
    },
    {
        "relative_path": "low_noise_model/wan2.2_i2v_A14b_low_noise_scaled_fp8_e4m3_lightx2v_4step.safetensors",
        "repo": "lightx2v/Wan2.2-Distill-Models",
        "revision": "715f592b12e99e398923d255ee6a4dae85543cee",
        "filename": "wan2.2_i2v_A14b_low_noise_scaled_fp8_e4m3_lightx2v_4step.safetensors",
        "size": 15_007_794_120,
        "sha256": "b24fa5327d1ee40510ffdb91b76abf2952d1bf3532363b91a2745913bbcf0166",
    },
)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(8 * MIB), b""):
            digest.update(block)
    return digest.hexdigest()


def mirror_url(repo: str, revision: str, filename: str) -> str:
    return f"https://{MIRROR_HOST}/{repo}/resolve/{revision}/{filename}"


def download_range(
    *,
    url: str,
    part_path: Path,
    start: int,
    end: int,
    mirror_ip: str,
    xet_ip: str,
    retries: int,
) -> None:
    seek_mib = start // MIB
    shell = " ".join(
        (
            "curl -fLsS --connect-timeout 30 --max-time 900 --retry 0",
            f"--resolve {shlex.quote(MIRROR_HOST + ':443:' + mirror_ip)}",
            f"--resolve {shlex.quote(XET_HOST + ':443:' + xet_ip)}",
            f"--range {start}-{end} --output - {shlex.quote(url)}",
            "| dd",
            f"of={shlex.quote(str(part_path))}",
            f"bs={MIB}",
            f"seek={seek_mib}",
            "conv=notrunc status=none",
        )
    )

    for attempt in range(1, retries + 1):
        result = subprocess.run(
            ["bash", "-o", "pipefail", "-c", shell],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
        )
        if result.returncode == 0:
            return
        if attempt == retries:
            details = result.stderr.strip().splitlines()
            tail = "\n".join(details[-5:])
            raise RuntimeError(f"range {start}-{end} failed after {retries} attempts:\n{tail}")
        print(
            f"retrying range {start}-{end} ({attempt}/{retries})",
            file=sys.stderr,
            flush=True,
        )


def prepare_reused_t5(model_root: Path) -> None:
    t5_source = EXISTING_MODEL_ROOT / "models_t5_umt5-xxl-enc-bf16.pth"
    tokenizer_source = EXISTING_MODEL_ROOT / "google/umt5-xxl"
    if not t5_source.is_file() or sha256_file(t5_source) != EXPECTED_T5_SHA256:
        raise RuntimeError(f"existing T5 encoder did not match the pinned A14B encoder: {t5_source}")
    if not tokenizer_source.is_dir():
        raise RuntimeError(f"existing T5 tokenizer was not found: {tokenizer_source}")

    for relative_path, source in (
        ("models_t5_umt5-xxl-enc-bf16.pth", t5_source),
        ("google/umt5-xxl", tokenizer_source),
    ):
        target = model_root / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists() or target.is_symlink():
            if target.is_symlink() and target.resolve() == source.resolve():
                continue
            raise RuntimeError(f"refusing to replace existing model component: {target}")
        target.symlink_to(source, target_is_directory=source.is_dir())
        print(f"REUSED {relative_path} -> {source}", flush=True)


def download_file(
    spec: dict[str, object],
    *,
    model_root: Path,
    mirror_ip: str,
    xet_ip: str,
    workers: int,
    chunk_size: int,
    retries: int,
) -> None:
    relative_path = str(spec["relative_path"])
    final_path = model_root / relative_path
    part_path = final_path.with_name(final_path.name + ".part")
    expected_size = int(spec["size"])
    expected_sha256 = str(spec["sha256"])

    final_path.parent.mkdir(parents=True, exist_ok=True)
    if final_path.is_file() and final_path.stat().st_size == expected_size:
        actual = sha256_file(final_path)
        if actual == expected_sha256:
            print(f"VERIFIED existing {relative_path} sha256={actual}", flush=True)
            return
        raise RuntimeError(f"existing file has the wrong SHA-256: {final_path} ({actual})")

    if part_path.exists():
        part_path.unlink()
    with part_path.open("wb") as target:
        target.truncate(expected_size)

    url = mirror_url(str(spec["repo"]), str(spec["revision"]), str(spec["filename"]))
    ranges = [
        (start, min(start + chunk_size, expected_size) - 1)
        for start in range(0, expected_size, chunk_size)
    ]
    print(
        f"START {relative_path} bytes={expected_size} ranges={len(ranges)} workers={workers}",
        flush=True,
    )

    completed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [
            pool.submit(
                download_range,
                url=url,
                part_path=part_path,
                start=start,
                end=end,
                mirror_ip=mirror_ip,
                xet_ip=xet_ip,
                retries=retries,
            )
            for start, end in ranges
        ]
        for future in concurrent.futures.as_completed(futures):
            future.result()
            completed += 1
            if completed == len(ranges) or completed % 8 == 0:
                print(f"PROGRESS {relative_path} ranges={completed}/{len(ranges)}", flush=True)

    if part_path.stat().st_size != expected_size:
        raise RuntimeError(f"wrong byte count for {relative_path}: {part_path.stat().st_size}")
    actual = sha256_file(part_path)
    if actual != expected_sha256:
        raise RuntimeError(f"SHA-256 mismatch for {relative_path}: {actual}")

    os.replace(part_path, final_path)
    print(f"VERIFIED {relative_path} bytes={expected_size} sha256={actual}", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        type=Path,
        default=Path("/public/share/acu34xik95/models/wan22-i2v-a14b-lightx2v-fp8"),
    )
    parser.add_argument("--mirror-ip", default="104.250.143.18")
    parser.add_argument("--xet-ip", default="143.204.181.22")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--chunk-mib", type=int, default=256)
    parser.add_argument("--retries", type=int, default=4)
    args = parser.parse_args()
    if args.workers < 1 or args.chunk_mib < 1 or args.retries < 1:
        parser.error("workers, chunk-mib, and retries must be positive")

    model_root = args.root.resolve()
    prepare_reused_t5(model_root)
    for spec in FILES:
        download_file(
            spec,
            model_root=model_root,
            mirror_ip=args.mirror_ip,
            xet_ip=args.xet_ip,
            workers=args.workers,
            chunk_size=args.chunk_mib * MIB,
            retries=args.retries,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
