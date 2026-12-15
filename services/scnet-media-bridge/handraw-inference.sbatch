#!/usr/bin/env bash
#SBATCH --job-name=yz-handraw-infer
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=8
#SBATCH --mem=16G
#SBATCH --time=00:30:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/yuncai-scnet-%j.out
set -euo pipefail
JOB_ID="${YZ_JOB_ID:?missing YZ_JOB_ID}"
BASE=/public/home/acu34xik95/yuncai_media_models_20261125
MANIFEST="$BASE/jobs/$JOB_ID/manifest.json"
source "$BASE/worker/common-runtime.sh"
setup_flagos_runtime inference
printf 'RUNNING_HANDRAW_INFERENCE job=%s slurm=%s\n' "$JOB_ID" "$SLURM_JOB_ID"
run_flagos_python "$BASE/worker/run_handraw.py" "$MANIFEST"
