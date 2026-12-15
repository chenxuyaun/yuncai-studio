#!/usr/bin/env bash
#SBATCH --job-name=yz-cosmos3-preflight
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=8
#SBATCH --mem=16G
#SBATCH --time=00:20:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/cosmos3-preflight-%j.out
set -euo pipefail
umask 077

BASE=/public/home/acu34xik95/yuncai_media_models_20261125
WAN22_ROOT=/public/share/acu34xik95/wan22-runtime
LIGHTX2V="$WAN22_ROOT/LightX2V"
WAN22_EXTRA="$WAN22_ROOT/python_extra_py310"
source "$BASE/worker/common-runtime.sh"
setup_flagos_runtime video
export PLATFORM=hygon_dcu
export PYTHONPATH="$WAN22_EXTRA:$LIGHTX2V:$PYTHONPATH"

run_flagos_python - <<'PY'
import torch
from lightx2v.models.runners.cosmos3 import cosmos3_runner
from lightx2v.models.networks.cosmos3 import model
from lightx2v.utils.registry_factory import ATTN_WEIGHT_REGISTER, ROPE_REGISTER

print("TORCH_VERSION", torch.__version__)
print("DEVICE", torch.cuda.get_device_name(0))
print("COSMOS3_RUNNER_IMPORT=PASS", cosmos3_runner.__name__)
print("COSMOS3_MODEL_IMPORT=PASS", model.__name__)
print("TORCH_SDPA_REGISTERED", "torch_sdpa" in ATTN_WEIGHT_REGISTER)
print("COSMOS3_ROPE_REGISTERED", "cosmos3_rope" in ROPE_REGISTER)
if "torch_sdpa" not in ATTN_WEIGHT_REGISTER or "cosmos3_rope" not in ROPE_REGISTER:
    raise SystemExit("Hygon fallback ops for Cosmos3 are incomplete")
print("COSMOS3_HYGON_PREFLIGHT=PASS")
PY
