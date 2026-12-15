#!/usr/bin/env python3
import json
import os
import sys
import time
from pathlib import Path

import imageio.v2 as imageio
import torch
from diffusers import StableVideoDiffusionPipeline
from diffusers.utils import export_to_video
from PIL import Image, ImageOps


BASE = Path("/public/home/acu34xik95/yuncai_media_models_20261125")
MODEL = BASE / "svd_xt"


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: run_svd_xt.py MANIFEST.json")
    manifest_path = Path(sys.argv[1]).resolve()
    if not manifest_path.is_relative_to((BASE / "jobs").resolve()):
        raise ValueError("manifest path is outside the private job directory")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("kind") != "svd_xt_video":
        raise ValueError("manifest kind mismatch")
    source = Path(manifest["input_image_path"]).resolve()
    if not source.is_relative_to((BASE / "inputs").resolve()) or not source.is_file():
        raise ValueError("input image is missing or outside the private input directory")
    output_dir = Path(manifest["output_dir"]).resolve()
    if not output_dir.is_relative_to((BASE / "outputs").resolve()):
        raise ValueError("output directory is outside the private output directory")
    output_dir.mkdir(parents=True, exist_ok=True, mode=0o700)

    image = Image.open(source).convert("RGB")
    image = ImageOps.fit(image, (1024, 576), method=Image.Resampling.LANCZOS)
    torch.cuda.reset_peak_memory_stats()
    started = time.monotonic()
    pipe = StableVideoDiffusionPipeline.from_pretrained(
        str(MODEL), torch_dtype=torch.float16, variant="fp16", local_files_only=True
    )
    pipe.to("cuda")
    # SVD uses AutoencoderKLTemporalDecoder; decode_chunk_size below bounds VAE memory.
    frames = pipe(
        image,
        num_frames=14,
        decode_chunk_size=4,
        num_inference_steps=8,
        generator=torch.Generator(device="cuda").manual_seed(int(manifest.get("seed", 20261125))),
    ).frames[0]
    torch.cuda.synchronize()
    output = output_dir / "video.mp4"
    export_to_video(frames, str(output), fps=7)

    reader = imageio.get_reader(str(output))
    metadata = reader.get_meta_data()
    frame_count = reader.count_frames()
    reader.close()
    if frame_count != 14 or output.stat().st_size == 0:
        raise RuntimeError(f"invalid video output: frames={frame_count}")
    print("VIDEO_PATH", output)
    print("FRAME_COUNT", frame_count, "FPS", metadata.get("fps"), "SIZE", metadata.get("size"), "BYTES", output.stat().st_size)
    print("INFERENCE_AND_EXPORT_SECONDS", round(time.monotonic() - started, 2))
    print("MAX_GPU_MEMORY_GIB", round(torch.cuda.max_memory_allocated() / 1024**3, 2))
    print("SVD_XT_VIDEO=PASS")


if __name__ == "__main__":
    main()
