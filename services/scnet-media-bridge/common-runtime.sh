#!/usr/bin/env bash
# Shared Hygon FlagOS userspace bootstrap used only inside Slurm compute jobs.

setup_flagos_runtime() {
  local media_kind="$1"
  SIF=/public/home/acu34xik95/containers/flagos-runtime-hygon-dtk26.04-2.3.0-highmem.sif
  ROOTFS=/tmp/${USER}/yz-host-userspace-1211830/rootfs
  LOCAL_BASE=/tmp/${USER}/yz-media-${SLURM_JOB_ID}
  RUNTIME=/public/home/acu34xik95/yuncai_handraw_runtime_20261125
  EXTRA=$RUNTIME/python_extra_py310
  DIFF_EXTRA=$RUNTIME/python_extra_diffusion_py310
  TRITON_EXTRA=$DIFF_EXTRA/triton_pkg

  mkdir -p "$LOCAL_BASE/hostlibs" "$LOCAL_BASE/dtklibs" "$LOCAL_BASE/shim"
  chmod 700 "$LOCAL_BASE" "$LOCAL_BASE/hostlibs" "$LOCAL_BASE/dtklibs" "$LOCAL_BASE/shim"
  trap cleanup_flagos_runtime EXIT

  module load compiler/dtk/26.04
  module load apps/apptainer/1.3.4
  if [ ! -d "$ROOTFS" ]; then
    mkdir -p "$(dirname "$ROOTFS")"
    apptainer build --sandbox --fix-perms "$ROOTFS" "$SIF"
  fi
  test -d "$ROOTFS"

  cp -L /lib64/libmsgpackc.so.2 "$LOCAL_BASE/hostlibs/libmsgpackc.so.2"
  while IFS= read -r f; do
    base=$(basename "$f")
    case "$base" in libamd_smi.so*) continue;; esac
    cp -L "$f" "$LOCAL_BASE/hostlibs/$base" 2>/dev/null || true
  done < <(find /opt/hyhal/lib /opt/hyhal/lib64 -maxdepth 1 \( -type f -o -type l \) -name '*.so*' -print 2>/dev/null)
  while IFS= read -r f; do
    base=$(basename "$f")
    case "$base" in libamd_smi.so*) continue;; esac
    cp -L "$f" "$LOCAL_BASE/dtklibs/$base" 2>/dev/null || true
  done < <(find /public/software/compiler/dtk-26.04/lib /public/software/compiler/dtk-26.04/lib64 -maxdepth 1 \( -type f -o -type l \) -name '*.so*' -print 2>/dev/null)
  for f in /public/software/compiler/dtk-26.04/llvm/lib/libomp.so /public/software/compiler/dtk-26.04/lib/libomp.so /public/software/compiler/dtk-26.04/lib64/libomp.so /opt/hyhal/lib/libomp.so; do
    if [ -e "$f" ]; then cp -L "$f" "$LOCAL_BASE/hostlibs/libomp.so"; break; fi
  done

  printf 'HOST_KFD_OPEN='
  python3 -c 'import os; f=os.open("/dev/kfd",os.O_RDWR); print("PASS"); os.close(f)'
  PYBASE=$(find "$ROOTFS/root/.local/share/uv/python" -mindepth 1 -maxdepth 1 -type d -name 'cpython-3.10*-linux-x86_64-gnu' -print -quit)
  PY="$PYBASE/bin/python3.10"
  LOADER="$ROOTFS/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2"
  if [ ! -x "$LOADER" ]; then LOADER="$ROOTFS/lib64/ld-linux-x86-64.so.2"; fi
  test -x "$PY"
  test -x "$LOADER"
  export PYTHONHOME="$PYBASE"

  case "$media_kind" in
    image)
      # Diffusers 0.35.2 imports any detected flash-attn >= 2.6.3 even when
      # the configured backend is its native SDPA path. The Hygon image's
      # flash-attn package has an incomplete pytest dependency, so shadow only
      # its package metadata for this job and let Diffusers use native SDPA.
      mkdir -p "$LOCAL_BASE/shim/flash_attn-0.0.0.dist-info"
      printf 'Metadata-Version: 2.1\nName: flash_attn\nVersion: 0.0.0\n' > "$LOCAL_BASE/shim/flash_attn-0.0.0.dist-info/METADATA"
      export PYTHONPATH="$LOCAL_BASE/shim:$EXTRA:$TRITON_EXTRA:$DIFF_EXTRA/diffusers_pkg:$ROOTFS/flagos/lib/python3.10/site-packages"
      ;;
    video)
      mkdir -p "$LOCAL_BASE/shim/flash_attn-0.0.0.dist-info"
      printf 'Metadata-Version: 2.1\nName: flash_attn\nVersion: 0.0.0\n' > "$LOCAL_BASE/shim/flash_attn-0.0.0.dist-info/METADATA"
      export PYTHONPATH="$LOCAL_BASE/shim:$EXTRA:$TRITON_EXTRA:$DIFF_EXTRA/diffusers_pkg:$DIFF_EXTRA/imageio_pkg:$DIFF_EXTRA/imageio_ffmpeg_pkg:$ROOTFS/flagos/lib/python3.10/site-packages"
      ;;
    inference)
      export PYTHONPATH="$LOCAL_BASE/shim:$EXTRA:$ROOTFS/flagos/lib/python3.10/site-packages"
      ;;
    *) echo "unknown media runtime: $media_kind" >&2; return 2 ;;
  esac
  if [ "$media_kind" = image ] || [ "$media_kind" = video ]; then
    for triton_clang in "$ROOTFS/opt/dtk-26.04/aillvm/bin/clang-18" /public/software/compiler/dtk-26.04/aillvm/bin/clang-18; do
      if [ -x "$triton_clang" ]; then
        export TRITON_HIP_CLANG_PATH="$triton_clang"
        break
      fi
    done
  fi
  printf 'raise ModuleNotFoundError("amdsmi ABI incompatible with Hygon host; use HIP enumeration")\n' > "$LOCAL_BASE/shim/amdsmi.py"

  IMAGE_LD_PATH="$PYBASE/lib:$ROOTFS/flagos/lib/python3.10/site-packages/torch/lib:$ROOTFS/flagos/lib:$ROOTFS/flagos/lib64:$ROOTFS/opt/dtk-26.04/hip/lib:$ROOTFS/opt/dtk-26.04/llvm/lib:$ROOTFS/opt/dtk-26.04/dcc/lib:$ROOTFS/opt/dtk-26.04/lib:$ROOTFS/opt/dtk-26.04/lib64:$ROOTFS/opt/dtk-26.04/opencl/lib:$ROOTFS/lib/x86_64-linux-gnu:$ROOTFS/usr/lib/x86_64-linux-gnu:$ROOTFS/lib64:$ROOTFS/usr/lib64:$LOCAL_BASE/hostlibs:$LOCAL_BASE/dtklibs:/lib64:/usr/lib64:/lib:/usr/lib"
  export TORCH_DEVICE_BACKEND_AUTOLOAD=0 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 TOKENIZERS_PARALLELISM=false
  unset LD_LIBRARY_PATH
}

run_flagos_python() {
  "$LOADER" --library-path "$IMAGE_LD_PATH" "$PY" "$@"
}

cleanup_flagos_runtime() {
  local rc=$?
  printf 'JOB_EXIT=%s\n' "$rc"
  if [ -n "${LOCAL_BASE:-}" ] && [ -d "$LOCAL_BASE" ]; then
    env -u LD_LIBRARY_PATH rm -rf -- "$LOCAL_BASE"
  fi
  exit "$rc"
}
