#!/usr/bin/env python3
"""Validate a private bridge manifest and run pinned Wan2.2 TI2V-5B on Hygon."""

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
MODEL_PATH = Path("/public/share/acu34xik95/models/wan22-ti2v-5b")
CONFIG = WAN22_ROOT / "wan22-ti2v-5b-hygon.json"
JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")
MAX_PROMPT_CHARS = 4000
TARGET_FRAME_AREA = 704 * 1248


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
    if not isinstance(manifest, dict) or manifest.get("kind") != "wan22_i2v":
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
    seed = manifest.get("seed", 20261126)
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**32 - 1:
        raise ValueError("seed must be a nonnegative 32-bit integer")
    return prompt.strip(), negative, seed


def _run_inference(prompt: str, negative: str, seed: int, source: Path, output: Path) -> None:
    loader = os.environ.get("LOADER")
    library_path = os.environ.get("IMAGE_LD_PATH")
    python = os.environ.get("PY")
    if not loader or not library_path or not python:
        raise RuntimeError("FlagOS Python loader environment is incomplete")
    if not MODEL_PATH.is_dir() or not CONFIG.is_file():
        raise RuntimeError("Wan2.2 model weights or runtime config are missing")

    command = [
        loader,
        "--library-path",
        library_path,
        python,
        "-m",
        "lightx2v.infer",
        "--model_cls",
        "wan2.2",
        "--task",
        "i2v",
        "--model_path",
        str(MODEL_PATH),
        "--config_json",
        str(CONFIG),
        "--prompt",
        prompt,
        "--negative_prompt",
        negative,
        "--image_path",
        str(source),
        "--save_result_path",
        str(output),
        "--seed",
        str(seed),
    ]
    started = time.monotonic()
    result = subprocess.run(command, check=False)
    if result.returncode:
        raise RuntimeError(f"LightX2V exited with code {result.returncode}")
    print("INFERENCE_AND_EXPORT_SECONDS", round(time.monotonic() - started, 2), flush=True)


def _verify_video(path: Path, source: Path) -> None:
    if not path.is_file() or path.stat().st_size < 1024:
        raise RuntimeError("Wan2.2 output is missing or too small")
    with path.open("rb") as source:
        header = source.read(12)
    if len(header) < 12 or header[4:8] != b"ftyp":
        raise RuntimeError("Wan2.2 output is not an MP4 container")
    reader = imageio.get_reader(str(path))
    try:
        metadata = reader.get_meta_data()
        frame_count = reader.count_frames()
        sample_indices = sorted({0, frame_count // 2, frame_count - 1})
        samples = [np.asarray(reader.get_data(index), dtype=np.float32) for index in sample_indices]
    finally:
        reader.close()
    if frame_count != 49:
        raise RuntimeError(f"Wan2.2 output frame count mismatch: {frame_count} (expected 49)")
    fps = float(metadata.get("fps") or 0)
    size = tuple(metadata.get("size") or ())
    if len(size) != 2 or min(size) <= 0:
        raise RuntimeError(f"Wan2.2 output has invalid dimensions: {size}")
    output_width, output_height = (int(size[0]), int(size[1]))
    source_frame = imageio.imread(str(source))
    if source_frame.ndim < 2 or min(source_frame.shape[:2]) <= 0:
        raise RuntimeError(f"Wan2.2 input image has invalid dimensions: {source_frame.shape}")
    source_height, source_width = source_frame.shape[:2]
    source_ratio = source_width / source_height
    output_ratio = output_width / output_height
    ratio_error = abs(output_ratio - source_ratio) / source_ratio
    area_ratio = (output_width * output_height) / TARGET_FRAME_AREA
    # LightX2V Wan I2V derives H/W from the input aspect ratio under a target
    # pixel area, so square and portrait inputs do not have a fixed landscape size.
    if (
        abs(fps - 24.0) > 0.5
        or ratio_error > 0.08
        or not 0.65 <= area_ratio <= 1.35
    ):
        raise RuntimeError(
            "Wan2.2 output format mismatch: "
            f"size={size} fps={fps} source_ratio={source_ratio:.4f} "
            f"output_ratio={output_ratio:.4f} area_ratio={area_ratio:.3f}"
        )
    differences = [float(np.mean(np.abs(left - right))) for left, right in zip(samples, samples[1:])]
    mean_difference = sum(differences) / max(1, len(differences))
    print("SAMPLED_FRAME_MEAN_ABS_DIFF", round(mean_difference, 3))
    if mean_difference < 0.1:
        raise RuntimeError("Wan2.2 output is effectively a static image")
    print("VIDEO_PATH", path)
    print("FRAME_COUNT", frame_count)
    print("FPS", fps)
    print("SIZE", size)
    print("SOURCE_ASPECT_RATIO", round(source_ratio, 4))
    print("OUTPUT_ASPECT_RATIO", round(output_ratio, 4))
    print("BYTES", path.stat().st_size)
    print("WAN22_HYGON_I2V=PASS")


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: run_wan22_i2v.py MANIFEST.json")
    manifest, source, output = _load_manifest(Path(sys.argv[1]))
    prompt, negative, seed = _validate_prompt(manifest)
    _run_inference(prompt, negative, seed, source, output)
    _verify_video(output, source)


if __name__ == "__main__":
    main()
