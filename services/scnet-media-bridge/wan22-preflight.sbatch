#!/usr/bin/env bash
#SBATCH --job-name=yz-wan22-preflight
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --cpus-per-task=8
#SBATCH --mem=16G
#SBATCH --time=00:10:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/wan22-preflight-%j.out
set -euo pipefail
umask 077

BASE=/public/home/acu34xik95/yuncai_media_models_20261125
LIGHTX2V=/public/share/acu34xik95/wan22-runtime/LightX2V
WAN22_EXTRA=/public/share/acu34xik95/wan22-runtime/python_extra_py310
source "$BASE/worker/common-runtime.sh"
setup_flagos_runtime video
export PLATFORM=hygon_dcu
export PYTHONPATH="$WAN22_EXTRA:$LIGHTX2V:$PYTHONPATH"

printf 'WAN22_PREFLIGHT_JOB=%s NODE=%s PLATFORM=%s\n' "$SLURM_JOB_ID" "$(hostname)" "$PLATFORM"
run_flagos_python - <<'PY'
import os
import torch
import pydantic
import zmq

print("TORCH_VERSION", torch.__version__)
print("TORCH_HIP", getattr(torch.version, "hip", None))
print("DCU_AVAILABLE", torch.cuda.is_available())
print("DCU_COUNT", torch.cuda.device_count())
if torch.cuda.is_available() and torch.cuda.device_count():
    props = torch.cuda.get_device_properties(0)
    print("DCU_NAME", props.name)
    print("DCU_MEMORY_GIB", round(props.total_memory / 1024**3, 2))

import lightx2v.common.ops.attn.torch_sdpa_varlen
from lightx2v.utils.registry_factory import ATTN_WEIGHT_REGISTER

print("HYGON_ATTN_REGISTERED", "flash_attn_hygon_dcu" in ATTN_WEIGHT_REGISTER)
print("SDPA_VARLEN_REGISTERED", "torch_sdpa_varlen" in ATTN_WEIGHT_REGISTER)
try:
    from flash_attn import flash_attn_varlen_func

    print("HYGON_FLASH_ATTN_IMPORT", callable(flash_attn_varlen_func))
except Exception as exc:
    print("HYGON_FLASH_ATTN_IMPORT", type(exc).__name__, str(exc)[:240])
print("PYDANTIC_VERSION", pydantic.__version__)
print("PYZMQ_VERSION", zmq.__version__)
from lightx2v.models.runners.wan import wan_runner

print("WAN22_RUNNER_IMPORT=PASS", wan_runner.__name__)
print("WAN22_PREFLIGHT=PASS")
PY
run_flagos_python -m lightx2v.infer --help >/dev/null
printf 'WAN22_CLI_IMPORT=PASS\n'
