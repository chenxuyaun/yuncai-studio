#!/usr/bin/env bash
#SBATCH --job-name=yz-qwen2512-gpu
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=16
#SBATCH --mem=60G
#SBATCH --time=01:30:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/qwen-image-2512-%j.out
set -euo pipefail
umask 077

BASE=/public/home/acu34xik95/yuncai_media_models_20261125
LIGHTX2V=/public/share/acu34xik95/wan22-runtime/LightX2V
LIGHTX2V_EXTRA=/public/share/acu34xik95/wan22-runtime/python_extra_py310
LOGURU_EXTRA=/work1/share/acu34xik95/yuncai-tools/python_extra_loguru_0_8_0
IMAGEIO_EXTRA=/public/home/acu34xik95/yuncai_handraw_runtime_20261125/python_extra_diffusion_py310/imageio_pkg
IMAGEIO_FFMPEG_EXTRA=/public/home/acu34xik95/yuncai_handraw_runtime_20261125/python_extra_diffusion_py310/imageio_ffmpeg_pkg
MODEL=/work1/share/acu34xik95/models/qwen-image-2512
CONFIG="$BASE/worker/qwen-image-2512-gpu-resident.json"
OUTPUT_DIR="$BASE/outputs/qwen-image-2512-smoke-$SLURM_JOB_ID"
OUTPUT="$OUTPUT_DIR/image.png"

source "$BASE/worker/common-runtime.sh"
setup_flagos_runtime image
export PLATFORM=hygon_dcu
export LORA_DTYPE=BF16
export PYTHONPATH="$LOGURU_EXTRA:$LIGHTX2V_EXTRA:$IMAGEIO_EXTRA:$IMAGEIO_FFMPEG_EXTRA:$LIGHTX2V:$PYTHONPATH"
mkdir -p "$OUTPUT_DIR"

test -s "$MODEL/model_index.json"
test -s "$CONFIG"
test -s "$MODEL/lightning/Qwen-Image-2512-Lightning-8steps-V1.0-bf16.safetensors"
run_flagos_python -c 'import cv2, imageio, imageio_ffmpeg, loguru, pillow_heif; print("IMAGE_DEPS_IMPORT=PASS", cv2.__version__, imageio.__version__, loguru.__version__)'
printf 'RUNNING_QWEN_IMAGE_2512 slurm=%s node=%s\n' "$SLURM_JOB_ID" "$(hostname)"

cd "$LIGHTX2V"
run_flagos_python -m lightx2v.infer \
  --model_cls qwen_image \
  --task t2i \
  --model_path "$MODEL" \
  --config_json "$CONFIG" \
  --prompt '手绘风格的信息图，白色背景，三个蓝色标题的圆角卡片从左到右排列，黑色细线箭头连接。卡片内分别画一本书、一盏灯和一棵小树，简洁清晰，构图准确，固定平面视角。' \
  --seed 42 \
  --save_result_path "$OUTPUT"

run_flagos_python -c 'from PIL import Image; from pathlib import Path; import sys; path=Path(sys.argv[1]); image=Image.open(path); size=image.size; image.verify(); print("PNG_VERIFY=PASS", size, path.stat().st_size)' "$OUTPUT"
printf 'QWEN_IMAGE_2512_HYGON_SMOKE=PASS\n'
