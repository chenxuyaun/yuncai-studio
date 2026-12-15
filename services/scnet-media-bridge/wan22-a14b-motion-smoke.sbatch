#!/usr/bin/env bash
#SBATCH --job-name=yz-wan22-motion
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --nodelist=f11r3n05
#SBATCH --cpus-per-task=16
#SBATCH --mem=62208M
#SBATCH --time=03:00:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/wan22-a14b-%j.out
set -euo pipefail
umask 077

BASE=/public/home/acu34xik95/yuncai_media_models_20261125
WORKER="$BASE/worker"
MODEL_PATH=/public/share/acu34xik95/models/wan22-i2v-a14b-lightx2v-fp8
LIGHTX2V=/public/share/acu34xik95/wan22-runtime/LightX2V
WAN22_EXTRA=/public/share/acu34xik95/wan22-runtime/python_extra_py310
CONFIG="$WORKER/wan22-a14b-hygon-motion.json"
INPUT="$BASE/inputs/62aabf6bb39443b886f3d38aa37a7599.webp"
OUTPUT_DIR="$BASE/outputs/wan22-a14b-motion-smoke-$SLURM_JOB_ID"
OUTPUT="$OUTPUT_DIR/video.mp4"

test -s "$INPUT"
test -s "$CONFIG"
test -s "$MODEL_PATH/config.json"
test -s "$MODEL_PATH/models_t5_umt5-xxl-enc-bf16.safetensors"
test -s "$MODEL_PATH/high_noise_model/wan2.2_i2v_A14b_high_noise_scaled_fp8_e4m3_lightx2v_4step.safetensors"
test -s "$MODEL_PATH/low_noise_model/wan2.2_i2v_A14b_low_noise_scaled_fp8_e4m3_lightx2v_4step.safetensors"
mkdir -p "$OUTPUT_DIR"
chmod 0700 "$OUTPUT_DIR"
source "$WORKER/common-runtime.sh"
setup_flagos_runtime video
export PLATFORM=hygon_dcu
export PYTHONPATH="$WAN22_EXTRA:$LIGHTX2V:$PYTHONPATH"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-16}"

printf 'WAN22_A14B_MOTION_SMOKE_JOB=%s NODE=%s PLATFORM=%s\n' "$SLURM_JOB_ID" "$(hostname)" "$PLATFORM"
printf 'MODEL_PATH=%s\nINPUT=%s\nOUTPUT=%s\n' "$MODEL_PATH" "$INPUT" "$OUTPUT"
run_flagos_python -m lightx2v.infer \
  --model_cls wan2.2_moe \
  --task i2v \
  --model_path "$MODEL_PATH" \
  --config_json "$CONFIG" \
  --prompt "Animate this exact hand-drawn explainer diagram as a clean 2-second motion graphic. Preserve the original composition, object positions, proportions, ivory paper texture, and olive ink linework. Camera is fully locked with no pan, zoom, push, pull, or crop. Animate only the existing dashed connector paths: one small olive pulse dot travels smoothly along the drawn dotted curves from the phone and tablet toward the laptop, then from the laptop toward the keyboard and power bank. As the pulse reaches the laptop, its screen gives one soft warm glow and returns to the original shade. Keep every device, the cup and its small curl, all outlines and all spacing unchanged; finish on the original layout." \
  --negative_prompt "photorealistic, extra objects, people, hands, hearts, sprouts, plants, flowers, stems, steam, smoke, new shapes, warped laptop, changed composition, altered outlines, melting, text, camera movement, camera shake, zoom, push in, pull back, crop, cuts, flicker, jitter, blur, noise, overexposure" \
  --image_path "$INPUT" \
  --save_result_path "$OUTPUT" \
  --seed 20261127

run_flagos_python - "$OUTPUT" <<'PY'
import os
import sys
import imageio.v2 as imageio
import numpy as np

path = sys.argv[1]
if not os.path.isfile(path) or os.path.getsize(path) <= 1024:
    raise SystemExit("Wan2.2 A14B output is missing or too small")
reader = imageio.get_reader(path)
try:
    metadata = reader.get_meta_data()
    frames = reader.count_frames()
    indices = sorted({0, frames // 4, frames // 2, (3 * frames) // 4, frames - 1})
    samples = [np.asarray(reader.get_data(index), dtype=np.float32) for index in indices]
finally:
    reader.close()
if frames != 49:
    raise SystemExit(f"expected 49 frames, got {frames}")
diffs = [float(np.mean(np.abs(a - b))) for a, b in zip(samples, samples[1:])]
print("VIDEO_PATH", path)
print("FRAME_COUNT", frames)
print("FPS", metadata.get("fps"))
print("SIZE", metadata.get("size"))
print("BYTES", os.path.getsize(path))
print("SAMPLED_FRAME_MEAN_ABS_DIFFS", [round(value, 3) for value in diffs])
if not diffs or max(diffs) < 0.1:
    raise SystemExit("Wan2.2 A14B output appears static")
print("WAN22_A14B_MOTION_SMOKE=PASS")
PY
