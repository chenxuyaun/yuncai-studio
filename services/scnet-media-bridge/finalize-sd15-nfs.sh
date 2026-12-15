#!/usr/bin/env bash
set -euo pipefail

LOG=/tmp/yz-sd15-finalize-v3.log
UPLOAD_LOG=/tmp/yz-sd15-serial.log
UPLOAD_PID=3030159
SCNET_SSH=/home/ubuntu/.ssh/scnet_config

echo "[$(date -Is)] waiting for sequential uploader" >> "$LOG"
while ! grep -q 'ALL DONE' "$UPLOAD_LOG"; do
  uploader=$(ps -p "$UPLOAD_PID" -o args= 2>/dev/null || true)
  if [ "$uploader" != "bash /tmp/upload-sd15-serial.sh" ]; then
    echo "[$(date -Is)] uploader exited before ALL DONE; stop" >> "$LOG"
    exit 1
  fi
  sleep 60
done

for id in 00 01 02 03; do
  if ! grep -Fq "part-$id rc=0" "$UPLOAD_LOG"; then
    echo "[$(date -Is)] part-$id did not report success; stop" >> "$LOG"
    exit 1
  fi
done

if ssh -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -F "$SCNET_SSH" scnet bash -s <<'REMOTE_SCRIPT' >> "$LOG" 2>&1
set -euo pipefail
umask 077
BASE=/public/home/acu34xik95/yuncai_media_models_20261125
PARTS="$BASE/sd15_parts"
ARCHIVE="$BASE/sd15-model-verified.tar"
EXPECTED_SHA256=7733c76dada65c0f8ee520678d757dabd45d36da52f0f62c24aad1ec4726f86e
expected=(734003200 734003200 734003200 540239872)
ids=(00 01 02 03)

if [ -e "$ARCHIVE" ]; then
  echo "[$(date -Is)] verified archive already exists; stop without overwrite"
  exit 1
fi
if [ -e "$BASE/sd15" ] && [ ! -d "$BASE/sd15" ]; then
  echo "[$(date -Is)] sd15 target exists and is not a directory; stop without overwrite"
  exit 1
fi
if [ -d "$BASE/sd15" ] && [ -n "$(find "$BASE/sd15" -mindepth 1 -print -quit)" ]; then
  echo "[$(date -Is)] sd15 target is not empty; stop without overwrite"
  exit 1
fi
for i in "${!ids[@]}"; do
  file="$PARTS/part-${ids[$i]}"
  actual=$(stat -c %s "$file")
  if [ "$actual" != "${expected[$i]}" ]; then
    echo "[$(date -Is)] size mismatch ${ids[$i]} actual=$actual expected=${expected[$i]}; stop"
    exit 1
  fi
done

tmp="$BASE/.sd15-model.tar.$$"
trap 'rm -f -- "$tmp"' EXIT
cat "$PARTS/part-00" "$PARTS/part-01" "$PARTS/part-02" "$PARTS/part-03" > "$tmp"
actual_sha256=$(sha256sum "$tmp" | awk '{print $1}')
if [ "$actual_sha256" != "$EXPECTED_SHA256" ]; then
  echo "[$(date -Is)] SHA256 mismatch actual=$actual_sha256; stop"
  exit 1
fi
mv -- "$tmp" "$ARCHIVE"
trap - EXIT

listing="$BASE/.sd15-model-list.$$"
incoming="$BASE/.sd15.incoming.$$"
trap 'rm -f -- "$listing"; rm -rf -- "$incoming"' EXIT
python3 - "$ARCHIVE" "$listing" <<'PY'
import pathlib
import sys
import tarfile

archive_path, listing_path = sys.argv[1:]
with tarfile.open(archive_path, "r:") as archive, open(listing_path, "w", encoding="utf-8") as listing:
    for member in archive:
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or ".." in path.parts:
            raise SystemExit(f"unsafe archive path: {member.name!r}")
        if not (member.isfile() or member.isdir()):
            raise SystemExit(f"non-regular archive entry: {member.name!r}")
        listing.write(member.name + "\n")
PY
for required in \
  model_index.json \
  unet/diffusion_pytorch_model.fp16.safetensors \
  text_encoder/model.fp16.safetensors \
  vae/diffusion_pytorch_model.fp16.safetensors; do
  if ! grep -Fxq "$required" "$listing"; then
    echo "[$(date -Is)] archive is missing $required; extraction stopped"
    exit 1
  fi
done

mkdir -m 700 "$incoming"
tar --no-same-owner -xf "$ARCHIVE" -C "$incoming"
for required in \
  model_index.json \
  unet/diffusion_pytorch_model.fp16.safetensors \
  text_encoder/model.fp16.safetensors \
  vae/diffusion_pytorch_model.fp16.safetensors; do
  if [ ! -s "$incoming/$required" ]; then
    echo "[$(date -Is)] extracted file is missing or empty: $required; stop"
    exit 1
  fi
done
if [ -d "$BASE/sd15" ]; then
  rmdir -- "$BASE/sd15"
fi
mv -- "$incoming" "$BASE/sd15"
rm -f -- "$listing"
trap - EXIT
echo "[$(date -Is)] SD15_VERIFY_AND_EXTRACT=PASS sha256=$actual_sha256"
REMOTE_SCRIPT
then
  echo "[$(date -Is)] SD15_VERIFY_AND_EXTRACT=PASS" >> "$LOG"
else
  echo "[$(date -Is)] remote verification or extraction failed; inspect preceding output" >> "$LOG"
  exit 1
fi
