#!/usr/bin/env python3
"""Validate a private bridge manifest and run the tested Cosmos3 Nano I2V profile."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import imageio.v2 as imageio
import numpy as np


BASE = Path("/public/home/acu34xik95/yuncai_media_models_20261125")
JOBS = BASE / "jobs"
INPUTS = BASE / "inputs"
OUTPUTS = BASE / "outputs"
WAN22_ROOT = Path("/public/share/acu34xik95/wan22-runtime")
MODEL_PATH = Path("/public/share/acu34xik95/models/cosmos3-nano")
JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")
MAX_PROMPT_CHARS = 4000
EXPECTED_FRAMES = 121
EXPECTED_FPS = 24.0
EXPECTED_SIZE = (832, 480)


def _within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _load_manifest(path: Path) -> tuple[dict, Path, Path]:
    manifest_path = path.resolve()
    if not _within(manifest_path, JOBS):
        raise ValueError("manifest path is outside the private jobs directory")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or manifest.get("kind") != "cosmos3_i2v":
        raise ValueError("manifest kind mismatch")
    job_id = manifest.get("job_id")
    if not isinstance(job_id, str) or not JOB_ID_RE.fullmatch(job_id):
        raise ValueError("job ID is invalid")
    if manifest_path != (JOBS / job_id / "manifest.json").resolve():
        raise ValueError("manifest path and job ID do not match")

    source = Path(str(manifest.get("input_image_path", ""))).resolve()
    if not _within(source, INPUTS) or not source.is_file():
        raise ValueError("input image is missing or outside the private input directory")
    output_dir = Path(str(manifest.get("output_dir", ""))).resolve()
    expected_output = (OUTPUTS / job_id).resolve()
    if output_dir != expected_output:
        raise ValueError("output directory does not match the private job directory")
    output_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(output_dir, 0o700)
    return manifest, source, output_dir / "video.mp4"


def _validate_prompt(manifest: dict) -> tuple[str, str, int]:
    prompt = manifest.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
        raise ValueError("prompt is empty or too long")
    negative = manifest.get("negative_prompt", "")
    if not isinstance(negative, str) or len(negative) > MAX_PROMPT_CHARS:
        raise ValueError("negative prompt is invalid")
    seed = manifest.get("seed", 20261127)
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**32 - 1:
        raise ValueError("seed must be a nonnegative 32-bit integer")
    return prompt.strip(), negative, seed


def _run_inference(prompt: str, negative: str, seed: int, source: Path, output: Path, config: Path) -> None:
    loader = os.environ.get("LOADER")
    library_path = os.environ.get("IMAGE_LD_PATH")
    python = os.environ.get("PY")
    if not loader or not library_path or not python:
        raise RuntimeError("FlagOS Python loader environment is incomplete")
    if not MODEL_PATH.is_dir() or not (MODEL_PATH / "transformer/diffusion_pytorch_model-00001-of-00007.safetensors").is_file():
        raise RuntimeError("Cosmos3 Nano model weights are missing")
    if not config.is_file() or config.resolve() != (BASE / "worker/cosmos3-nano-hygon-i2v-5s.json").resolve():
        raise RuntimeError("Cosmos3 I2V runtime config is missing or outside the pinned worker directory")

    command = [
        loader, "--library-path", library_path, python, "-m", "lightx2v.infer",
        "--model_cls", "cosmos3", "--task", "i2v", "--model_path", str(MODEL_PATH),
        "--config_json", str(config), "--prompt", prompt, "--negative_prompt", negative,
        "--image_path", str(source), "--save_result_path", str(output), "--seed", str(seed),
    ]
    started = time.monotonic()
    result = subprocess.run(command, check=False)
    if result.returncode:
        raise RuntimeError(f"LightX2V exited with code {result.returncode}")
    print("INFERENCE_AND_EXPORT_SECONDS", round(time.monotonic() - started, 2), flush=True)


def _verify_video(path: Path) -> None:
    if not path.is_file() or path.stat().st_size < 1024:
        raise RuntimeError("Cosmos3 output is missing or too small")
    with path.open("rb") as source:
        header = source.read(12)
    if len(header) < 12 or header[4:8] != b"ftyp":
        raise RuntimeError("Cosmos3 output is not an MP4 container")
    reader = imageio.get_reader(str(path))
    try:
        metadata = reader.get_meta_data()
        frame_count = reader.count_frames()
        samples = [
            np.asarray(reader.get_data(index), dtype=np.float32)
            for index in sorted({0, frame_count // 2, frame_count - 1})
        ]
    finally:
        reader.close()
    fps = float(metadata.get("fps") or 0)
    size = tuple(metadata.get("size") or ())
    if frame_count != EXPECTED_FRAMES:
        raise RuntimeError(f"Cosmos3 frame count mismatch: {frame_count} (expected {EXPECTED_FRAMES})")
    if abs(fps - EXPECTED_FPS) > 0.5 or size != EXPECTED_SIZE:
        raise RuntimeError(f"Cosmos3 output format mismatch: size={size} fps={fps}")
    differences = [float(np.mean(np.abs(left - right))) for left, right in zip(samples, samples[1:])]
    mean_difference = sum(differences) / max(1, len(differences))
    print("SAMPLED_FRAME_MEAN_ABS_DIFF", round(mean_difference, 3))
    if mean_difference < 0.1:
        raise RuntimeError("Cosmos3 output is effectively a static image")
    print("VIDEO_PATH", path)
    print("FRAME_COUNT", frame_count)
    print("FPS", fps)
    print("SIZE", size)
    print("BYTES", path.stat().st_size)
    print("COSMOS3_HYGON_I2V=PASS")


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: run_cosmos3_i2v.py MANIFEST.json CONFIG.json")
    manifest, source, output = _load_manifest(Path(sys.argv[1]))
    prompt, negative, seed = _validate_prompt(manifest)
    _run_inference(prompt, negative, seed, source, output, Path(sys.argv[2]))
    _verify_video(output)


if __name__ == "__main__":
    main()
