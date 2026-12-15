#!/usr/bin/env bash
#SBATCH --job-name=yz-handraw-lora-e4
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=8
#SBATCH --mem=16G
#SBATCH --time=00:30:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/handraw-lora-e4-%j.out
set -euo pipefail

ROOT=/public/home/acu34xik95/yuncai_models/handraw_reverse_prompt_trial
RUNTIME=/public/home/acu34xik95/yuncai_handraw_runtime_20261125
EXPERIMENT=/public/home/acu34xik95/yuncai_media_models_20261125/worker/experiments/handraw_epoch4_lr1e5
source /public/home/acu34xik95/yuncai_media_models_20261125/worker/common-runtime.sh
setup_flagos_runtime inference

run_flagos_python /public/home/acu34xik95/yuncai_media_models_20261125/worker/train_handraw_lora_hygon.py \
  --root "$ROOT" \
  --adapter-input "$ROOT/adapter_epoch_3" \
  --adapter-output "$EXPERIMENT/adapter" \
  --log "$EXPERIMENT/training_progress.jsonl" \
  --evaluation "$EXPERIMENT/validation.json"
