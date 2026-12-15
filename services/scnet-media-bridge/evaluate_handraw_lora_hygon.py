#!/usr/bin/env python3
"""Compare immutable Handraw LoRA checkpoints on the fixed private 16-image holdout."""

from __future__ import annotations

import argparse
import gc
import json
import time
from pathlib import Path

import torch
from peft import PeftModel
from transformers import Qwen3VLForConditionalGeneration

import train_handraw_lora_hygon as handraw


BASE = Path("/public/home/acu34xik95/yuncai_media_models_20261125")
PRIVATE_ROOTS = (
    Path("/public/home/acu34xik95/yuncai_models/handraw_reverse_prompt_trial"),
    BASE / "worker/experiments",
)


def _within(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _parse_adapter(value: str) -> tuple[str, Path]:
    label, separator, raw_path = value.partition("=")
    if not separator or not label.strip() or not raw_path.strip():
        raise ValueError("adapter must use LABEL=/absolute/private/path format")
    path = Path(raw_path).resolve()
    if not path.is_dir() or not any(_within(path, root) for root in PRIVATE_ROOTS):
        raise ValueError(f"adapter is missing or outside the private model directories: {label}")
    return label.strip(), path


def _evaluate_adapter(root: Path, label: str, adapter_path: Path, records: list[dict]) -> dict:
    tokenizer, processor = handraw.prepare_processor(root / "base_model")
    torch.cuda.reset_peak_memory_stats()
    started = time.monotonic()
    model = Qwen3VLForConditionalGeneration.from_pretrained(
        str(root / "base_model"),
        torch_dtype=torch.bfloat16,
        device_map={"": "cuda:0"},
        attn_implementation="eager",
        local_files_only=True,
    )
    model = PeftModel.from_pretrained(model, str(adapter_path), is_trainable=False)
    metrics = handraw.evaluate(model, tokenizer, processor, records, root / "data")
    torch.cuda.synchronize()
    result = {
        "label": label,
        "adapter": str(adapter_path),
        "elapsed_s": round(time.monotonic() - started, 2),
        "peak_gpu_gib": round(torch.cuda.max_memory_allocated() / 1024**3, 2),
        **metrics,
    }
    del model, processor, tokenizer
    gc.collect()
    torch.cuda.empty_cache()
    torch.cuda.synchronize()
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--adapter", action="append", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    root = args.root.resolve()
    if not any(_within(root, private_root) for private_root in PRIVATE_ROOTS):
        raise ValueError("model/data root is outside the private trial directory")
    if len(args.adapter) < 2:
        raise ValueError("provide at least two adapters for a controlled comparison")
    output = args.output.resolve()
    if not _within(output, BASE / "worker/experiments"):
        raise ValueError("output must stay in the private experiment directory")
    if output.exists():
        raise FileExistsError(output)
    if not torch.cuda.is_available():
        raise RuntimeError("Hygon CUDA-compatible device is unavailable")

    records = handraw.load_jsonl(root / "data/val.jsonl")
    if len(records) != 16:
        raise ValueError(f"expected all 16 held-out samples, found {len(records)}")
    adapters = [_parse_adapter(item) for item in args.adapter]
    result = {
        "experiment": "handraw_lora_fixed_holdout_comparison",
        "base_model": str(root / "base_model"),
        "holdout_n": len(records),
        "seed": 20261126,
        "adapters": [],
    }
    for label, adapter_path in adapters:
        print(f"EVALUATING_ADAPTER {label}", flush=True)
        result["adapters"].append(_evaluate_adapter(root, label, adapter_path, records))

    if len(result["adapters"]) >= 2:
        first, second = result["adapters"][:2]
        result["comparison"] = {
            "exact_layout_id_delta": (
                second["summary"]["exact_layout_id"] - first["summary"]["exact_layout_id"]
            ),
            "category_match_delta": (
                second["summary"]["category_match"] - first["summary"]["category_match"]
            ),
        }
    output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with output.open("x", encoding="utf-8") as target:
        target.write(json.dumps(result, ensure_ascii=False, indent=2))
        target.write("\n")
    print("HANDRAW_HOLDOUT_COMPARISON=PASS", json.dumps(result.get("comparison", {})), flush=True)
    print("EVALUATION_PATH", output, flush=True)


if __name__ == "__main__":
    main()
