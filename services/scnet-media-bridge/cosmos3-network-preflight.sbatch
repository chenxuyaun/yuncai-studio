#!/usr/bin/env bash
#SBATCH --job-name=yz-cosmos3-net
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=1
#SBATCH --mem=2G
#SBATCH --time=00:05:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/cosmos3-network-%j.out
set -u
printf 'HOST=%s\n' "$(hostname)"
MIRROR_IP=104.250.143.18
printf 'HF_MIRROR_DNS (expected to fail on compute nodes)\n'
getent hosts hf-mirror.com || true
printf 'HF_MIRROR_API_WITH_PINNED_IP\n'
curl --resolve "hf-mirror.com:443:${MIRROR_IP}" -fsSI --connect-timeout 10 --max-time 20 \
  https://hf-mirror.com/api/models/nvidia/Cosmos3-Nano
printf 'HF_MIRROR_API_CURL_EXIT=%s\n' "$?"
printf 'HF_MIRROR_CONFIG_REDIRECTS\n'
curl --resolve "hf-mirror.com:443:${MIRROR_IP}" -sSIL --connect-timeout 10 --max-time 30 \
  'https://hf-mirror.com/nvidia/Cosmos3-Nano/resolve/main/config.json?download=true'
printf 'HF_MIRROR_CONFIG_CURL_EXIT=%s\n' "$?"
