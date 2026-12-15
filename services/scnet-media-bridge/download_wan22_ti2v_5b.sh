#!/usr/bin/env bash
set -euo pipefail

# Run directly on an SCNet login node: it can reach ModelScope faster than the
# 124-to-SCNet SSH stream. Model artifacts stay in the SCNet account share.
MODEL_REVISION="d85a629fe7c710f90851baa4b7a53c1b5c4d7f69"
MODEL_ID="Wan-AI/Wan2.2-TI2V-5B"
MODEL_BASE="https://www.modelscope.cn/models/${MODEL_ID}/resolve/${MODEL_REVISION}"
MODEL_DIR="${WAN22_MODEL_DIR:-/public/share/acu34xik95/models/wan22-ti2v-5b}"
MAX_PARALLEL="${WAN22_MAX_PARALLEL:-4}"

promote_part() {
  local part="$1"
  local target="$2"
  local attempt
  for attempt in 1 2 3 4; do
    if { [[ ! -f "$part" ]] || mv -f -- "$part" "$target"; } && [[ -f "$target" ]]; then
      chmod 0640 "$target"
      return 0
    fi
    sleep 2
  done
  return 1
}

download_file() {
  local relative_path="$1"
  local expected_size="$2"
  local expected_sha="$3"
  local target="${MODEL_DIR}/${relative_path}"
  local part="${target}.part"
  local parent="${target%/*}"
  local current="0"
  local actual=""
  local digest=""

  mkdir -p "$parent"
  chmod 0750 "$parent"
  if [[ -f "$target" ]]; then
    current="$(stat -c %s "$target")"
    if [[ "$current" == "$expected_size" ]]; then
      digest="$(sha256sum "$target" | cut -d' ' -f1)"
      if [[ "$digest" == "$expected_sha" ]]; then
        printf 'WEIGHT_OK %s %s %s\n' "$relative_path" "$current" "$digest"
        return
      fi
      printf 'EXISTING_HASH_MISMATCH %s; downloading verified replacement\n' "$relative_path" >&2
    fi
  fi

  if [[ -f "$part" ]]; then
    current="$(stat -c %s "$part")"
  fi
  if (( current > expected_size )); then
    truncate -s 0 "$part"
    current=0
  elif (( current == expected_size )); then
    digest="$(sha256sum "$part" | cut -d' ' -f1)"
    if [[ "$digest" == "$expected_sha" ]]; then
      promote_part "$part" "$target"
      printf 'TRANSFER_OK %s %s %s\n' "$relative_path" "$current" "$digest"
      return
    fi
    printf 'PART_HASH_MISMATCH %s; restarting this file\n' "$relative_path" >&2
    truncate -s 0 "$part"
    current=0
  fi

  printf 'DOWNLOADING %s (%s bytes, resume=%s)\n' "$relative_path" "$expected_size" "$current"
  if (( current > 0 )); then
    curl --fail --location --silent --show-error --range "${current}-" \
      "${MODEL_BASE}/${relative_path}" >> "$part"
  else
    curl --fail --location --silent --show-error \
      "${MODEL_BASE}/${relative_path}" -o "$part"
  fi

  actual="$(stat -c %s "$part")"
  if [[ "$actual" != "$expected_size" ]]; then
    printf 'SIZE_MISMATCH %s actual=%s expected=%s; rerun to resume\n' \
      "$relative_path" "$actual" "$expected_size" >&2
    return 1
  fi
  digest="$(sha256sum "$part" | cut -d' ' -f1)"
  if [[ "$digest" != "$expected_sha" ]]; then
    printf 'SHA256_MISMATCH %s actual=%s expected=%s\n' \
      "$relative_path" "$digest" "$expected_sha" >&2
    return 1
  fi

  promote_part "$part" "$target"
  printf 'TRANSFER_OK %s %s %s\n' "$relative_path" "$actual" "$digest"
}

mkdir -p "$MODEL_DIR"
chmod 0750 "$MODEL_DIR"

# Small metadata and tokenizer files first, then weight files in parallel.
download_file README.md 15977 628f2381ca2b49cacdb4455d6f11cafc4df4c42eb70279caabff18cff1cef22e
download_file config.json 251 d1fea36899d00c2501b836c13ad65af56e2f9529ba622e50886d3f5c3e6c02bc
download_file configuration.json 309 b79968dbf190e7f4802d48dbb7e8c3a4d1064f5faf90a44435d86239c3e6198a
download_file diffusion_pytorch_model.safetensors.index.json 72865 bfa2337f1163e195d24151a72298daf34a620543898109be47e414c8daa5b3fe
download_file google/umt5-xxl/special_tokens_map.json 6623 7b8a9f5040adb67b5805abdfd42c1f8d0f3d0e711f10726580eb3789cd0ad61d
download_file google/umt5-xxl/spiece.model 4548313 e3909a67b780650b35cf529ac782ad2b6b26e6d1f849d3fbb6a872905f452458
download_file google/umt5-xxl/tokenizer.json 16837417 6e197b4d3dbd71da14b4eb255f4fa91c9c1f2068b20a2de2472967ca3d22602b
download_file google/umt5-xxl/tokenizer_config.json 61728 ed9a3a8b0faa71a70a32847e0435fe036e6e112d4df4edb7bb48a921e344dc05

pids=()
for entry in \
  'Wan2.2_VAE.pth|2818839170|20eb789667fa5e60e7516bf509512f6cb61f01b0aa0695eadaea930c13892b36' \
  'diffusion_pytorch_model-00001-of-00003.safetensors|9825014472|720b06c4ade5e87c1246bba8ac95b664c638749cd9b102cf84d823bb44c026a1' \
  'diffusion_pytorch_model-00002-of-00003.safetensors|9995661736|09ec5ef720d8396f6cfa51fbdcbdb2327e37722afd6e89fd38f1e7e5e782c283' \
  'diffusion_pytorch_model-00003-of-00003.safetensors|178558176|6306f7894c345de9093ad588771c2abfaeb668a81f7a6d9a918bd26ba3568e49' \
  'models_t5_umt5-xxl-enc-bf16.pth|11361920418|7cace0da2b446bbbbc57d031ab6cf163a3d59b366da94e5afe36745b746fd81d'; do
  IFS='|' read -r path size sha <<< "$entry"
  download_file "$path" "$size" "$sha" &
  pids+=("$!")
  if (( ${#pids[@]} >= MAX_PARALLEL )); then
    wait "${pids[0]}"
    pids=("${pids[@]:1}")
  fi
done
for pid in "${pids[@]}"; do wait "$pid"; done

printf 'WAN22_MODEL_TRANSFER=PASS revision=%s path=%s\n' \
  "$MODEL_REVISION" "$MODEL_DIR"
