#!/usr/bin/env python3
import json
import sys
import time
from pathlib import Path

import torch
from diffusers import StableDiffusionPipeline


MODEL = Path("/public/home/acu34xik95/yuncai_media_models_20261125/sd15")
BASE = Path("/public/home/acu34xik95/yuncai_media_models_20261125")


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: run_sd15.py MANIFEST.json")
    manifest_path = Path(sys.argv[1]).resolve()
    if not manifest_path.is_relative_to((BASE / "jobs").resolve()):
        raise ValueError("manifest path is outside the private job directory")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("kind") != "sd15_image":
        raise ValueError("manifest kind mismatch")
    output_dir = Path(manifest["output_dir"]).resolve()
    if not output_dir.is_relative_to((BASE / "outputs").resolve()):
        raise ValueError("output directory is outside the private output directory")
    output_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    width, height = int(manifest["width"]), int(manifest["height"])
    if not (256 <= width <= 1024 and 256 <= height <= 1024 and width % 8 == 0 and height % 8 == 0):
        raise ValueError("invalid image size")

    torch.cuda.reset_peak_memory_stats()
    started = time.monotonic()
    pipe = StableDiffusionPipeline.from_pretrained(
        str(MODEL), torch_dtype=torch.float16, variant="fp16", local_files_only=True
    )
    pipe = pipe.to("cuda")
    pipe.enable_attention_slicing()
    generator = torch.Generator(device="cuda").manual_seed(int(manifest["seed"]))
    image = pipe(
        prompt=manifest["prompt"],
        negative_prompt=manifest.get("negative_prompt") or None,
        height=height,
        width=width,
        num_inference_steps=int(manifest["steps"]),
        guidance_scale=7.0,
        generator=generator,
    ).images[0]
    torch.cuda.synchronize()
    output = output_dir / "image.png"
    image.save(output)
    if not output.is_file() or output.stat().st_size == 0:
        raise RuntimeError("image output was not created")
    print("IMAGE_PATH", output)
    print("IMAGE_SIZE", width, height, "BYTES", output.stat().st_size)
    print("INFERENCE_SECONDS", round(time.monotonic() - started, 2))
    print("MAX_GPU_MEMORY_GIB", round(torch.cuda.max_memory_allocated() / 1024**3, 2))
    print("SD15_IMAGE=PASS")


if __name__ == "__main__":
    main()
