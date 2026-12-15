#!/usr/bin/env bash
#SBATCH --job-name=yz-handraw-eval
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=8
#SBATCH --mem=16G
#SBATCH --time=01:00:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/handraw-candidate-eval-%j.out
set -euo pipefail
umask 077

ROOT=/public/home/acu34xik95/yuncai_models/handraw_reverse_prompt_trial
BASE=/public/home/acu34xik95/yuncai_media_models_20261125
EXPERIMENT="$BASE/worker/experiments/handraw_epoch4_lr1e5"
OUTPUT="$EXPERIMENT/comparison_all16.json"

source "$BASE/worker/common-runtime.sh"
setup_flagos_runtime inference

run_flagos_python "$BASE/worker/evaluate_handraw_lora_hygon.py" \
  --root "$ROOT" \
  --adapter "epoch3=$ROOT/adapter_epoch_3" \
  --adapter "epoch4=$EXPERIMENT/adapter" \
  --output "$OUTPUT"
