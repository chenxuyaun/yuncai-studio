#!/usr/bin/env python3
import contextlib
import importlib.util
import io
import json
import sys
import time
from pathlib import Path

import torch


BASE = Path("/public/home/acu34xik95/yuncai_media_models_20261125")
RUNTIME = Path("/public/home/acu34xik95/yuncai_handraw_runtime_20261125")
INPUT_ROOT = BASE / "inputs"
OUTPUT_ROOT = BASE / "outputs"
INFERENCE_SCRIPT = RUNTIME / "run_inference_hygon.py"


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: run_handraw.py MANIFEST.json")
    manifest_path = Path(sys.argv[1]).resolve()
    if not manifest_path.is_relative_to((BASE / "jobs").resolve()):
        raise ValueError("manifest path is outside the private job directory")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("kind") != "handraw_inference":
        raise ValueError("manifest kind mismatch")
    source = Path(manifest["input_image_path"]).resolve()
    if not source.is_relative_to(INPUT_ROOT.resolve()) or not source.is_file():
        raise ValueError("input image is missing or outside the private input directory")
    output_dir = Path(manifest["output_dir"]).resolve()
    if not output_dir.is_relative_to(OUTPUT_ROOT.resolve()):
        raise ValueError("output directory is outside the private output directory")
    output_dir.mkdir(parents=True, exist_ok=True, mode=0o700)

    spec = importlib.util.spec_from_file_location("run_inference_hygon", INFERENCE_SCRIPT)
    if spec is None or spec.loader is None:
        raise RuntimeError("cannot load the validated Handraw inference script")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)

    captured = io.StringIO()
    torch.cuda.reset_peak_memory_stats()
    started = time.monotonic()
    old_argv = sys.argv
    try:
        sys.argv = [str(INFERENCE_SCRIPT), str(source), "--max-new-tokens", "220"]
        with contextlib.redirect_stdout(captured):
            module.main()
    finally:
        sys.argv = old_argv
    torch.cuda.synchronize()
    answer = captured.getvalue().strip()
    if not answer:
        raise RuntimeError("Handraw inference returned an empty prompt")
    result = {
        "prompt": answer,
        "model": "Qwen3-VL-4B + Handraw LoRA",
        "inferenceSeconds": round(time.monotonic() - started, 2),
        "maxGpuMemoryGiB": round(torch.cuda.max_memory_allocated() / 1024**3, 2),
    }
    output = output_dir / "result.json"
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print("INFERENCE_RESULT", output)
    print("INFERENCE_SECONDS", result["inferenceSeconds"])
    print("MAX_GPU_MEMORY_GIB", result["maxGpuMemoryGiB"])
    print("HANDRAW_INFERENCE=PASS")


if __name__ == "__main__":
    main()
