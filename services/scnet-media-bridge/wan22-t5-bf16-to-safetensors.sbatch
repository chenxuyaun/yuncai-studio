#!/usr/bin/env bash
#SBATCH --job-name=yz-wan-t5-convert
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --nodelist=a02r3n16
#SBATCH --cpus-per-task=16
#SBATCH --mem=30000M
#SBATCH --time=00:45:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/wan22-t5-convert-%j.out
set -euo pipefail
umask 077

WORKER=/public/home/acu34xik95/yuncai_media_models_20261125/worker
LIGHTX2V=/public/share/acu34xik95/wan22-runtime/LightX2V
WAN22_EXTRA=/public/share/acu34xik95/wan22-runtime/python_extra_py310
INPUT=/public/share/acu34xik95/models/wan22-ti2v-5b/models_t5_umt5-xxl-enc-bf16.pth
OUTPUT=/public/share/acu34xik95/models/wan22-i2v-a14b-lightx2v-fp8/models_t5_umt5-xxl-enc-bf16.safetensors
OUTPUT_TMP="${OUTPUT}.tmp.${SLURM_JOB_ID}"

test -s "$INPUT"
test ! -e "$OUTPUT"
source "$WORKER/common-runtime.sh"
setup_flagos_runtime video
export PLATFORM=hygon_dcu
export PYTHONPATH="$WAN22_EXTRA:$LIGHTX2V:$PYTHONPATH"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-16}"
trap 'rm -f "$OUTPUT_TMP"' EXIT

printf 'T5_CONVERT_JOB=%s NODE=%s INPUT=%s OUTPUT=%s\n' "$SLURM_JOB_ID" "$(hostname)" "$INPUT" "$OUTPUT"
run_flagos_python - "$INPUT" "$OUTPUT_TMP" <<'PY'
import gc
import os
import sys

import torch
from safetensors.torch import save_file

from lightx2v.models.input_encoders.hf.wan.t5.checkpoint import remap_hf_umt5_weights

source, destination = sys.argv[1:3]
state = torch.load(source, map_location="cpu", weights_only=True, mmap=True)
if isinstance(state, dict) and isinstance(state.get("model_state"), dict):
    state = state["model_state"]

if "shared.weight" in state:
    state = remap_hf_umt5_weights(state, num_layers=24)
elif "token_embedding.weight" not in state:
    raise SystemExit(f"unexpected T5 checkpoint keys: {list(state)[:8]}")

blocks = {int(key.split(".")[1]) for key in state if key.startswith("blocks.")}
if blocks != set(range(24)):
    raise SystemExit(f"expected 24 remapped T5 blocks, got {sorted(blocks)}")
if not all(tensor.is_contiguous() for tensor in state.values()):
    raise SystemExit("checkpoint contains non-contiguous tensors; refusing an implicit full-size copy")

print(f"T5_KEYS={len(state)} BLOCKS={len(blocks)}", flush=True)
save_file(
    state,
    destination,
    metadata={"format": "pt", "model": "umt5-xxl", "dtype": "bfloat16", "key_format": "lightx2v"},
)
del state
gc.collect()
print(f"T5_CONVERTED_BYTES={os.path.getsize(destination)}", flush=True)
PY

test -s "$OUTPUT_TMP"
mv "$OUTPUT_TMP" "$OUTPUT"
trap - EXIT
printf 'T5_CONVERT=PASS OUTPUT=%s\n' "$OUTPUT"
