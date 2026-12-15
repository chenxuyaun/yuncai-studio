#!/usr/bin/env bash
#SBATCH --job-name=yz-wan-a14b-contact
#SBATCH --partition=hx1hdnormal
#SBATCH --gres=dcu:Hygon:1
#SBATCH --nodelist=a02r3n16
#SBATCH --cpus-per-task=1
#SBATCH --mem=2048M
#SBATCH --time=00:05:00
#SBATCH --output=/public/home/acu34xik95/slurm_media/wan22-a14b-contact-%j.out
set -euo pipefail
umask 077

WORKER=/public/home/acu34xik95/yuncai_media_models_20261125/worker
LIGHTX2V=/public/share/acu34xik95/wan22-runtime/LightX2V
WAN22_EXTRA=/public/share/acu34xik95/wan22-runtime/python_extra_py310
VIDEO=/public/home/acu34xik95/yuncai_media_models_20261125/outputs/wan22-a14b-smoke-1246502/video.mp4
CONTACT=/public/home/acu34xik95/yuncai_media_models_20261125/outputs/wan22-a14b-smoke-1246502/contact-sheet.png

test -s "$VIDEO"
source "$WORKER/common-runtime.sh"
setup_flagos_runtime video
export PLATFORM=hygon_dcu
export PYTHONPATH="$WAN22_EXTRA:$LIGHTX2V:$PYTHONPATH"

run_flagos_python - "$VIDEO" "$CONTACT" <<'PY'
import sys

import imageio.v2 as imageio
import numpy as np

video, contact = sys.argv[1:3]
reader = imageio.get_reader(video)
try:
    frames = reader.count_frames()
    indices = sorted({0, frames // 4, frames // 2, (3 * frames) // 4, frames - 1})
    samples = [np.asarray(reader.get_data(i), dtype=np.uint8)[::2, ::2, :3] for i in indices]
finally:
    reader.close()

height, width = samples[0].shape[:2]
canvas = np.zeros((2 * height, 3 * width, 3), dtype=np.uint8)
for position, frame in enumerate(samples):
    row, column = divmod(position, 3)
    canvas[row * height:(row + 1) * height, column * width:(column + 1) * width] = frame
imageio.imwrite(contact, canvas)
print("CONTACT_SHEET", contact)
print("SAMPLED_FRAME_INDICES", indices)
PY
