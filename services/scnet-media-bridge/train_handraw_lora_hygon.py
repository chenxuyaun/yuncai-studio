#!/usr/bin/env python3
"""One controlled low-LR continuation epoch for the Handraw LoRA.

The validated epoch-3 adapter is read-only input; the new adapter and held-out
evaluation are written to distinct NFS paths. This intentionally does not
replace the production/inference adapter.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import time
from pathlib import Path
from typing import Any

import torch
from PIL import Image
from peft import PeftModel
from transformers import AutoImageProcessor, AutoTokenizer, Qwen3VLForConditionalGeneration
from transformers.models.qwen3_vl.processing_qwen3_vl import Qwen3VLProcessor
from transformers.models.qwen3_vl.video_processing_qwen3_vl import Qwen3VLVideoProcessor


class ImageOnlyQwen3VLProcessor(Qwen3VLProcessor):
    def check_argument_for_proper_class(self, argument_name: str, argument: Any) -> Any:
        if argument_name == "video_processor" and isinstance(argument, Qwen3VLVideoProcessor):
            return Qwen3VLVideoProcessor
        return super().check_argument_for_proper_class(argument_name, argument)


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def image_for(record: dict[str, Any], data_dir: Path) -> Image.Image:
    path = (data_dir / record["image"]).resolve()
    if not path.is_relative_to(data_dir.resolve()) or not path.is_file():
        raise ValueError(f"image is missing or escapes the dataset directory: {record.get('id')}")
    with Image.open(path) as source:
        image = source.convert("RGB")
        image.thumbnail((512, 512))
        return image


def user_message(record: dict[str, Any]) -> list[dict[str, Any]]:
    return [{"role": "user", "content": [{"type": "image"}, {"type": "text", "text": record["question"]}]}]


def prepare_processor(model_dir: Path):
    tokenizer = AutoTokenizer.from_pretrained(str(model_dir), local_files_only=True)
    image_processor = AutoImageProcessor.from_pretrained(str(model_dir), local_files_only=True, use_fast=False)
    processor = ImageOnlyQwen3VLProcessor(
        image_processor=image_processor,
        tokenizer=tokenizer,
        video_processor=Qwen3VLVideoProcessor(),
    )
    processor.chat_template = json.loads((model_dir / "chat_template.json").read_text(encoding="utf-8"))["chat_template"]
    return tokenizer, processor


def encode_record(record: dict[str, Any], data_dir: Path, tokenizer, processor) -> tuple[dict[str, torch.Tensor], int]:
    image = image_for(record, data_dir)
    prompt = tokenizer.apply_chat_template(user_message(record), tokenize=False, add_generation_prompt=True)
    full_messages = user_message(record) + [{"role": "assistant", "content": record["target"]}]
    full = tokenizer.apply_chat_template(full_messages, tokenize=False, add_generation_prompt=False)
    prompt_inputs = processor(text=[prompt], images=[image], return_tensors="pt")
    inputs = processor(text=[full], images=[image], return_tensors="pt")
    prefix_length = int(prompt_inputs["input_ids"].shape[-1])
    if prefix_length >= inputs["input_ids"].shape[-1]:
        raise ValueError(f"empty assistant target after tokenization: {record.get('id')}")
    return inputs, prefix_length


def move_inputs(inputs: dict[str, torch.Tensor]) -> dict[str, torch.Tensor]:
    return {
        key: value.to("cuda") if isinstance(value, torch.Tensor) and key != "image_grid_thw" else value
        for key, value in inputs.items()
    }


def predict(model, tokenizer, processor, record: dict[str, Any], data_dir: Path) -> str:
    image = image_for(record, data_dir)
    prompt = tokenizer.apply_chat_template(user_message(record), tokenize=False, add_generation_prompt=True)
    inputs = processor(text=[prompt], images=[image], return_tensors="pt")
    inputs = move_inputs(inputs)
    with torch.inference_mode():
        output = model.generate(**inputs, max_new_tokens=220, do_sample=False)
    return tokenizer.decode(output[0, inputs["input_ids"].shape[-1] :], skip_special_tokens=True).strip()


def layout_id(text: str) -> str | None:
    match = re.search(r"图型\s*[：:]\s*([A-Z]{2}-\d{3})", text)
    return match.group(1) if match else None


def evaluate(model, tokenizer, processor, records: list[dict[str, Any]], data_dir: Path) -> dict[str, Any]:
    model.eval()
    items: list[dict[str, Any]] = []
    for index, record in enumerate(records, start=1):
        answer = predict(model, tokenizer, processor, record, data_dir)
        expected = record["id"]
        predicted = layout_id(answer)
        items.append({
            "id": record["id"],
            "expected_id": expected,
            "predicted_id": predicted,
            "exact_layout_id": predicted == expected,
            "category_match": bool(predicted and predicted.split("-")[0] == expected.split("-")[0]),
            "answer": answer,
        })
        print(f"EVAL {index}/{len(records)} id={record['id']} predicted={predicted}", flush=True)
    n = len(items)
    exact = sum(item["exact_layout_id"] for item in items)
    category = sum(item["category_match"] for item in items)
    return {
        "summary": {
            "n": n,
            "exact_layout_id": exact,
            "accuracy": exact / n if n else 0.0,
            "category_match": category,
            "category_accuracy": category / n if n else 0.0,
        },
        "items": items,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--adapter-input", type=Path, required=True)
    parser.add_argument("--adapter-output", type=Path, required=True)
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--evaluation", type=Path, required=True)
    args = parser.parse_args()

    for path in (args.adapter_input, args.root / "base_model"):
        if not path.is_dir():
            raise FileNotFoundError(path)
    if args.adapter_output.exists() or args.log.exists() or args.evaluation.exists():
        raise FileExistsError("refusing to overwrite a prior experiment artifact")
    train_records = load_jsonl(args.root / "data" / "train.jsonl")
    val_records = load_jsonl(args.root / "data" / "val.jsonl")
    if len(train_records) != 154 or len(val_records) != 16:
        raise ValueError(f"unexpected split: train={len(train_records)}, validation={len(val_records)}")

    random.seed(20261126)
    torch.manual_seed(20261126)
    torch.cuda.manual_seed_all(20261126)
    tokenizer, processor = prepare_processor(args.root / "base_model")
    model = Qwen3VLForConditionalGeneration.from_pretrained(
        str(args.root / "base_model"),
        torch_dtype=torch.bfloat16,
        device_map={"": "cuda:0"},
        attn_implementation="eager",
        local_files_only=True,
    )
    model = PeftModel.from_pretrained(model, str(args.adapter_input), is_trainable=True)
    model.train()
    trainable = [parameter for parameter in model.parameters() if parameter.requires_grad]
    if not trainable:
        raise RuntimeError("adapter has no trainable parameters")
    optimizer = torch.optim.AdamW(trainable, lr=1e-5, weight_decay=0.0)
    order = list(range(len(train_records)))
    random.shuffle(order)
    args.log.parent.mkdir(parents=True, exist_ok=True)
    started = time.monotonic()
    last_loss = 0.0
    with args.log.open("x", encoding="utf-8") as log:
        log.write(json.dumps({
            "event": "start",
            "source_adapter": str(args.adapter_input),
            "train_n": len(train_records),
            "validation_n": len(val_records),
            "epochs": 1,
            "learning_rate": 1e-5,
            "seed": 20261126,
            "attribution": "Handraw Style by yang0 — https://github.com/yang0/handraw-style",
        }, ensure_ascii=False) + "\n")
        for step, index in enumerate(order, start=1):
            record = train_records[index]
            inputs, prefix_length = encode_record(record, args.root / "data", tokenizer, processor)
            inputs = move_inputs(inputs)
            labels = inputs["input_ids"].clone()
            labels[:, :prefix_length] = -100
            labels[inputs["attention_mask"] == 0] = -100
            optimizer.zero_grad(set_to_none=True)
            loss = model(**inputs, labels=labels).loss
            if not torch.isfinite(loss):
                raise RuntimeError(f"non-finite loss at step {step}")
            loss.backward()
            torch.nn.utils.clip_grad_norm_(trainable, 1.0)
            optimizer.step()
            last_loss = float(loss.detach().item())
            if step % 20 == 0 or step == len(order):
                torch.cuda.synchronize()
                event = {"event": "step", "step": step, "loss": last_loss, "elapsed_s": round(time.monotonic() - started, 2)}
                log.write(json.dumps(event) + "\n")
                log.flush()
                print(f"TRAIN step={step}/{len(order)} loss={last_loss:.5f} elapsed_s={event['elapsed_s']}", flush=True)

        torch.cuda.synchronize()
        args.adapter_output.mkdir(parents=True, mode=0o700)
        model.save_pretrained(str(args.adapter_output), safe_serialization=True)
        tokenizer.save_pretrained(str(args.adapter_output))
        metrics = evaluate(model, tokenizer, processor, val_records, args.root / "data")
        args.evaluation.write_text(json.dumps(metrics, ensure_ascii=False, indent=2), encoding="utf-8")
        summary = {
            "event": "complete",
            "final_train_loss": last_loss,
            "elapsed_s": round(time.monotonic() - started, 2),
            "peak_gpu_gib": round(torch.cuda.max_memory_allocated() / 1024**3, 2),
            **metrics["summary"],
        }
        log.write(json.dumps(summary, ensure_ascii=False) + "\n")
        log.flush()
        print("HANDRAW_CONTINUATION=PASS", json.dumps(summary, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
