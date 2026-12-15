#!/usr/bin/env bash
#SBATCH --job-name=yz-cosmos3-i2v
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=16
#SBATCH --mem=32G
#SBATCH --time=04:00:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/cosmos3-i2v-%j.out
set -euo pipefail
umask 077

BASE=/public/home/acu34xik95/yuncai_media_models_20261125
WAN22_ROOT=/public/share/acu34xik95/wan22-runtime
MODEL_PATH=/public/share/acu34xik95/models/cosmos3-nano
LIGHTX2V="$WAN22_ROOT/LightX2V"
WAN22_EXTRA="$WAN22_ROOT/python_extra_py310"
CONFIG="$WAN22_ROOT/cosmos3-nano-hygon-i2v.json"
INPUT="$BASE/inputs/62aabf6bb39443b886f3d38aa37a7599.webp"
OUTPUT_DIR="$BASE/outputs/cosmos3-i2v-$SLURM_JOB_ID"
OUTPUT="$OUTPUT_DIR/video.mp4"

test -s "$INPUT"
test -s "$MODEL_PATH/transformer/diffusion_pytorch_model-00001-of-00007.safetensors"
test -s "$MODEL_PATH/vae/diffusion_pytorch_model.safetensors"
mkdir -p "$OUTPUT_DIR"
chmod 0700 "$OUTPUT_DIR"
source "$BASE/worker/common-runtime.sh"
setup_flagos_runtime video
export PLATFORM=hygon_dcu
export PYTHONPATH="$WAN22_EXTRA:$LIGHTX2V:$PYTHONPATH"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-8}"

printf 'COSMOS3_I2V_JOB=%s NODE=%s PLATFORM=%s\n' "$SLURM_JOB_ID" "$(hostname)" "$PLATFORM"
printf 'MODEL_PATH=%s\nINPUT=%s\nOUTPUT=%s\nCONFIG=%s\n' "$MODEL_PATH" "$INPUT" "$OUTPUT" "$CONFIG"
run_flagos_python -m lightx2v.infer \
  --model_cls cosmos3 \
  --task i2v \
  --model_path "$MODEL_PATH" \
  --config_json "$CONFIG" \
  --prompt "Animate this exact hand-drawn technology desk illustration as a short paper-cut animation. Keep the camera locked and the complete composition fixed; do not zoom, pan, push in, pull back, or crop. Preserve the original ivory paper, olive ink outlines, laptop, keyboard, tablet, phone, stacked layers, memory chips, cable, and coffee cup with their exact shapes and positions. Make the motion clearly visible but gentle: coffee steam rises in two curling loops and fades; the laptop screen softly illuminates, then returns to its original cream tone; keys on the keyboard glow in a short left-to-right wave; the small memory chips and layered cards lift slightly, drift along their existing dotted paths, and settle back; the coiled cable gives one small springy bounce. Each object moves in place and returns, as if the still illustration is breathing. No new objects, no scene change, smooth continuous movement, stable line art." \
  --negative_prompt "camera movement, zoom, push in, pull back, pan, tilt, crop, cut, scene change, photorealism, extra objects, people, hands, changed layout, distorted laptop, warped keys, melting line art, flicker, jitter, blur, noise, text, harsh glow, exaggerated motion" \
  --image_path "$INPUT" \
  --save_result_path "$OUTPUT" \
  --seed 20261126

run_flagos_python - "$OUTPUT" <<'PY'
import os
import sys

import imageio.v2 as imageio
import numpy as np

path = sys.argv[1]
if not os.path.isfile(path) or os.path.getsize(path) <= 0:
    raise SystemExit("Cosmos3 output file is missing or empty")
reader = imageio.get_reader(path)
try:
    metadata = reader.get_meta_data()
    frames = reader.count_frames()
    samples = [
        np.asarray(reader.get_data(index), dtype=np.float32)
        for index in sorted({0, frames // 2, frames - 1})
    ]
finally:
    reader.close()
print("VIDEO_PATH", path)
print("FRAME_COUNT", frames)
print("FPS", metadata.get("fps"))
print("SIZE", metadata.get("size"))
print("BYTES", os.path.getsize(path))
mean_difference = sum(
    float(np.mean(np.abs(left - right))) for left, right in zip(samples, samples[1:])
) / max(1, len(samples) - 1)
print("SAMPLED_FRAME_MEAN_ABS_DIFF", round(mean_difference, 3))
if frames < 2 or mean_difference < 0.1:
    raise SystemExit("Cosmos3 output is effectively a static image")
print("COSMOS3_HYGON_I2V_SMOKE=PASS")
PY
