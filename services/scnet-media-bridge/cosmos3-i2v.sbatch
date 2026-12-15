#!/usr/bin/env bash
#SBATCH --job-name=yz-cosmos3-i2v
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=16
#SBATCH --mem=32G
#SBATCH --time=04:00:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/yuncai-scnet-%j.out
set -euo pipefail
umask 077

JOB_ID="${YZ_JOB_ID:?missing YZ_JOB_ID}"
BASE=/public/home/acu34xik95/yuncai_media_models_20261125
WAN22_ROOT=/public/share/acu34xik95/wan22-runtime
MODEL_PATH=/public/share/acu34xik95/models/cosmos3-nano
LIGHTX2V="$WAN22_ROOT/LightX2V"
CONFIG="$BASE/worker/cosmos3-nano-hygon-i2v-5s.json"
MANIFEST="$BASE/jobs/$JOB_ID/manifest.json"

source "$BASE/worker/common-runtime.sh"
setup_flagos_runtime video
export LOADER PY IMAGE_LD_PATH
export PLATFORM=hygon_dcu
export PYTHONPATH="$WAN22_ROOT/python_extra_py310:$LIGHTX2V:$PYTHONPATH"
printf 'RUNNING_COSMOS3_I2V job=%s slurm=%s node=%s\n' "$JOB_ID" "$SLURM_JOB_ID" "$(hostname)"
run_flagos_python "$BASE/worker/run_cosmos3_i2v.py" "$MANIFEST" "$CONFIG"
