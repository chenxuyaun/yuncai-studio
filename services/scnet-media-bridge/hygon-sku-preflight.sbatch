#!/usr/bin/env bash
# Identify the allocated Hygon SKU before selecting a single-card Qwen3.8 recipe.
#SBATCH --job-name=yz-hygon-sku
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=1
#SBATCH --mem=2G
#SBATCH --time=00:03:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/hygon-sku-%j.out
set -euo pipefail
umask 077

module load compiler/dtk/26.04
printf 'HYGON_NODE=%s\n' "$(hostname)"
if command -v hy-smi >/dev/null 2>&1; then
  hy-smi
fi
if command -v rocm-smi >/dev/null 2>&1; then
  rocm-smi --showproductname --showbus
fi
if command -v rocminfo >/dev/null 2>&1; then
  rocminfo | grep -E 'Name:|Marketing Name:|Device Type:' | head -n 20
fi
