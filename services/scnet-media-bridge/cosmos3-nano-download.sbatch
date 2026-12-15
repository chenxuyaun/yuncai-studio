#!/usr/bin/env bash
#SBATCH --job-name=yz-cosmos3-fetch
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=8
#SBATCH --mem=8G
#SBATCH --time=04:00:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/cosmos3-download-%j.out
set -euo pipefail
umask 077

WAN22_ROOT=/public/share/acu34xik95/wan22-runtime
PYTHONPATH_EXTRA="$WAN22_ROOT/hf-download-deps"
export PYTHONPATH="$PYTHONPATH_EXTRA:${PYTHONPATH:-}"
export HF_HOME=/public/share/acu34xik95/hf-cache
export HF_HUB_DISABLE_TELEMETRY=1
export HF_ENDPOINT=https://hf-mirror.com
export HF_HUB_DISABLE_XET=1

python3 -u "$WAN22_ROOT/download_cosmos3_nano.py"
