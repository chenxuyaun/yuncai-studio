#!/usr/bin/env bash
#SBATCH --job-name=yz-wan22-smoke
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=8
#SBATCH --mem=16G
#SBATCH --time=03:00:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/wan22-smoke-%j.out
set -euo pipefail
umask 077

BASE=/public/home/acu34xik95/yuncai_media_models_20261125
MODEL_PATH=/public/share/acu34xik95/models/wan22-ti2v-5b
LIGHTX2V=/public/share/acu34xik95/wan22-runtime/LightX2V
WAN22_EXTRA=/public/share/acu34xik95/wan22-runtime/python_extra_py310
CONFIG=/public/share/acu34xik95/wan22-runtime/wan22-hygon-smoke.json
INPUT="$BASE/inputs/62aabf6bb39443b886f3d38aa37a7599.webp"
OUTPUT_DIR="$BASE/outputs/wan22-smoke-$SLURM_JOB_ID"
OUTPUT="$OUTPUT_DIR/video.mp4"

test -s "$INPUT"
mkdir -p "$OUTPUT_DIR"
chmod 0700 "$OUTPUT_DIR"
source "$BASE/worker/common-runtime.sh"
setup_flagos_runtime video
export PLATFORM=hygon_dcu
export PYTHONPATH="$WAN22_EXTRA:$LIGHTX2V:$PYTHONPATH"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-8}"

printf 'WAN22_SMOKE_JOB=%s NODE=%s PLATFORM=%s\n' "$SLURM_JOB_ID" "$(hostname)" "$PLATFORM"
printf 'MODEL_PATH=%s\nINPUT=%s\nOUTPUT=%s\n' "$MODEL_PATH" "$INPUT" "$OUTPUT"
run_flagos_python - <<'PY'
import pydantic
import zmq
from lightx2v.models.runners.wan import wan_runner

print("PYDANTIC_VERSION", pydantic.__version__)
print("PYZMQ_VERSION", zmq.__version__)
print("WAN22_RUNNER_IMPORT=PASS", wan_runner.__name__)
PY
run_flagos_python -m lightx2v.infer \
  --model_cls wan2.2 \
  --task i2v \
  --model_path "$MODEL_PATH" \
  --config_json "$CONFIG" \
  --prompt "Animate this exact hand-drawn desk illustration for a calm five-second product film. Preserve the original composition, every object, proportions, ivory paper texture, and olive ink linework. Camera is fully locked: the frame never pans, zooms, pushes in, pulls back, or crops. Show clear but restrained object motion only: three delicate wisps of steam rise continuously from the small ceramic coffee mug, curl in an S shape, and fade; the laptop screen softly brightens to warm cream and settles; one gentle highlight glides across the keyboard. Keep all outlines crisp and stable, and finish in the same composition." \
  --negative_prompt "photorealistic, extra objects, people, hands, warped laptop, changed composition, melting outlines, text, camera movement, camera shake, zoom, push in, pull back, crop, cuts, flicker, jitter, blur, noise, overexposure, static image" \
  --image_path "$INPUT" \
  --save_result_path "$OUTPUT"

run_flagos_python - "$OUTPUT" <<'PY'
import os
import sys
import imageio.v2 as imageio
import numpy as np

path = sys.argv[1]
if not os.path.isfile(path) or os.path.getsize(path) <= 0:
    raise SystemExit("WAN22 output file is missing or empty")
reader = imageio.get_reader(path)
metadata = reader.get_meta_data()
frames = reader.count_frames()
samples = [np.asarray(reader.get_data(index), dtype=np.float32) for index in sorted({0, frames // 2, frames - 1})]
reader.close()
print("VIDEO_PATH", path)
print("FRAME_COUNT", frames)
print("FPS", metadata.get("fps"))
print("SIZE", metadata.get("size"))
print("BYTES", os.path.getsize(path))
if frames != 121 or tuple(metadata.get("size") or ()) != (1248, 704) or abs(float(metadata.get("fps") or 0) - 24) > 0.5:
    raise SystemExit("WAN22 output does not match 121 frames at 1248x704 / 24 fps")
mean_difference = sum(float(np.mean(np.abs(left - right))) for left, right in zip(samples, samples[1:])) / max(1, len(samples) - 1)
print("SAMPLED_FRAME_MEAN_ABS_DIFF", round(mean_difference, 3))
if mean_difference < 0.1:
    raise SystemExit("WAN22 output is effectively a static image")
print("WAN22_HYGON_SMOKE=PASS")
PY
