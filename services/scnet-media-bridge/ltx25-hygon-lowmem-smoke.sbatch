#!/usr/bin/env bash
#SBATCH --job-name=yz-ltx25-lowmem
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=16
#SBATCH --mem=59G
#SBATCH --time=02:00:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/ltx25-lowmem-smoke-%j.out
set -euo pipefail

BASE=/public/home/acu34xik95/yuncai_media_models_20261125
REPO=/public/share/acu34xik95/wan22-runtime/LightX2V
MODEL_ROOT=/public/share/acu34xik95/models/ltx-2.5-bf16
CONFIG="$BASE/worker/ltx25-hygon-lowmem-smoke.json"
INPUT="$BASE/inputs/62aabf6bb39443b886f3d38aa37a7599.webp"
OUTPUT_DIR="$BASE/outputs/ltx25-lowmem-smoke-${SLURM_JOB_ID}"
OUTPUT="$OUTPUT_DIR/video.mp4"

source "$BASE/worker/common-runtime.sh"
setup_flagos_runtime video
export PYTHONPATH="/public/share/acu34xik95/wan22-runtime/python_extra_ltx25_py310:$REPO:$PYTHONPATH"
export PLATFORM=hygon_dcu
export DTYPE=BF16
lightx2v_path="$REPO"
model_path="$MODEL_ROOT"
source "$REPO/scripts/base/base.sh"

test -s "$INPUT"
test -s "$CONFIG"
test -s "$MODEL_ROOT/diffusion_models/ltx-2.5-22b-distilled-transformer-bf16.safetensors"
mkdir -p "$OUTPUT_DIR"

run_flagos_python - <<'PY'
import torch
count = torch.cuda.device_count()
print("VISIBLE_HYGON_DCUS", count)
if not torch.cuda.is_available() or count != 1:
    raise SystemExit("expected exactly 1 visible Hygon DCU under the account quota")
PY

PROMPT='A hand-drawn 2D technology infographic animation. Keep the whole landscape page at the exact same scale and position with a locked camera: absolutely no zoom, pan, tilt, crop, or camera movement. Preserve the warm cream paper, thin olive-brown outlines, and original layout. Animate only the tea cup: two clearly visible, delicate curls of steam rise gently and continuously from the cup, then fade. All other objects and every line remain still in their original positions. No new objects, no layout change, no flicker, no morphing.'

run_flagos_python -m lightx2v.infer \
  --model_cls ltx2_5 \
  --task i2av \
  --model_path "$MODEL_ROOT" \
  --config_json "$CONFIG" \
  --image_path "$INPUT" \
  --image_frame_indices 0 \
  --image_strength 0.7 \
  --prompt "$PROMPT" \
  --num_frames 49 \
  --seed 42 \
  --save_result_path "$OUTPUT"

test -s "$OUTPUT"
run_flagos_python - "$OUTPUT" <<'PY'
import av
import os
import sys
import numpy as np

path = sys.argv[1]
container = av.open(path)
stream = next(s for s in container.streams if s.type == "video")
frames = list(container.decode(video=0))
if len(frames) < 24:
    raise RuntimeError(f"too few decoded frames: {len(frames)}")
first = frames[0].to_ndarray(format="gray").astype(np.float32)
last = frames[-1].to_ndarray(format="gray").astype(np.float32)
mean_abs_diff = float(np.mean(np.abs(first - last)))
print("VIDEO_PATH", path)
print("FRAME_COUNT", len(frames))
print("FPS", float(stream.average_rate))
print("SIZE", stream.width, stream.height)
print("BYTES", os.path.getsize(path))
print("FIRST_LAST_MEAN_ABS_DIFF", mean_abs_diff)
if mean_abs_diff < 0.5:
    raise RuntimeError("video is effectively static")
print("LTX25_HYGON_LOWMEM_SAMPLE=PASS")
PY
