#!/usr/bin/env python3
"""SCNet-side control CLI. Runs on the login node only to stage files and call Slurm."""

from __future__ import annotations

import base64
import binascii
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any


JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")
SLURM_ID_RE = re.compile(r"^\d+$")
KINDS = {"sd15_image", "svd_xt_video", "wan22_i2v", "cosmos3_i2v", "handraw_inference"}
RESULTS = {
    "sd15_image": "image.png",
    "svd_xt_video": "video.mp4",
    "wan22_i2v": "video.mp4",
    "cosmos3_i2v": "video.mp4",
    "handraw_inference": "result.json",
}
SCRIPT_NAMES = {
    "sd15_image": "sd15-image.sbatch",
    "svd_xt_video": "svd-xt-video.sbatch",
    "wan22_i2v": "wan22-i2v.sbatch",
    "cosmos3_i2v": "cosmos3-i2v.sbatch",
    "handraw_inference": "handraw-inference.sbatch",
}
ROOT = Path(os.environ.get(
    "SCNET_REMOTE_ROOT", "/public/home/acu34xik95/yuncai_media_models_20261125"
))
WORKER = ROOT / "worker"
JOBS = ROOT / "jobs"
OUTPUTS = ROOT / "outputs"
INPUTS = ROOT / "inputs"
SLURM_LOGS = Path("/public/home/acu34xik95/slurm_media")


def _run(args: list[str], *, input_bytes: bytes | None = None, timeout: int = 30) -> str:
    proc = subprocess.run(
        args,
        input=input_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        check=False,
    )
    if proc.returncode:
        message = proc.stderr.decode("utf-8", errors="replace")[-1200:].strip()
        raise RuntimeError(message or f"命令退出码 {proc.returncode}: {args[0]}")
    return proc.stdout.decode("utf-8", errors="replace").strip()


def _read_payload() -> dict[str, Any]:
    raw = sys.stdin.buffer.read(16 * 1024 * 1024 + 1)
    if len(raw) > 16 * 1024 * 1024:
        raise ValueError("manifest 超过 16 MiB")
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError("payload 必须是 JSON 对象")
    return value


def _atomic_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    data = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, path)
    finally:
        try:
            os.unlink(tmp_name)
        except FileNotFoundError:
            pass


def _validate_ids(job_id: Any, kind: Any) -> tuple[str, str]:
    if not isinstance(job_id, str) or not JOB_ID_RE.fullmatch(job_id):
        raise ValueError("job_id 无效")
    if not isinstance(kind, str) or kind not in KINDS:
        raise ValueError("任务类型无效")
    return job_id, kind


def submit(payload: dict[str, Any]) -> dict[str, str]:
    job_id, kind = _validate_ids(payload.get("job_id"), payload.get("kind"))
    manifest = payload.get("manifest")
    if not isinstance(manifest, dict) or manifest.get("kind") != kind:
        raise ValueError("manifest 与任务类型不符")
    script = WORKER / SCRIPT_NAMES[kind]
    if not script.is_file():
        raise RuntimeError(f"Slurm 脚本不存在：{script}")
    for directory in (JOBS, INPUTS, OUTPUTS, SLURM_LOGS):
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    job_dir = JOBS / job_id
    job_dir.mkdir(parents=True, exist_ok=False, mode=0o700)
    manifest = dict(manifest)
    image_b64 = manifest.pop("input_image_base64", None)
    if image_b64 is not None:
        if not isinstance(image_b64, str) or len(image_b64) > 12 * 1024 * 1024:
            raise ValueError("输入图片编码无效或超限")
        try:
            image = base64.b64decode(image_b64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("输入图片 Base64 无效") from exc
        if not image or len(image) > 8 * 1024 * 1024:
            raise ValueError("输入图片为空或超过 8 MiB")
        ext = manifest.get("input_image_ext")
        if ext not in {"png", "jpg", "webp"}:
            raise ValueError("输入图片扩展名无效")
        INPUTS.mkdir(parents=True, exist_ok=True, mode=0o700)
        input_path = INPUTS / f"{job_id}.{ext}"
        input_path.write_bytes(image)
        os.chmod(input_path, 0o600)
        manifest["input_image_path"] = str(input_path)
        manifest.pop("input_image_ext", None)
    manifest.update({
        "job_id": job_id,
        "kind": kind,
        "output_dir": str(OUTPUTS / job_id),
    })
    _atomic_json(job_dir / "manifest.json", manifest)
    (OUTPUTS / job_id).mkdir(parents=True, exist_ok=True, mode=0o700)
    output = _run([
        "sbatch", "--parsable", f"--export=ALL,YZ_JOB_ID={job_id}",
        f"--job-name=yz-{job_id}", str(script), job_id,
    ])
    slurm_job_id = output.split(";", 1)[0].strip()
    if not SLURM_ID_RE.fullmatch(slurm_job_id):
        raise RuntimeError("sbatch 未返回有效 job ID")
    manifest["slurm_job_id"] = slurm_job_id
    _atomic_json(job_dir / "manifest.json", manifest)
    return {"slurm_job_id": slurm_job_id}


def _map_state(state: str, exit_code: str, job_id: str, kind: str) -> dict[str, Any]:
    state = state.split(" ", 1)[0].split("+", 1)[0].upper()
    if state in {"PENDING", "CONFIGURING", "SUSPENDED", "REQUEUED", "RESV_DEL_HOLD"}:
        return {"status": "queued"}
    if state in {"RUNNING", "COMPLETING", "STAGE_OUT", "SIGNALING"}:
        return {"status": "running"}
    if state == "COMPLETED" and exit_code.startswith("0:"):
        result = OUTPUTS / job_id / RESULTS[kind]
        if result.is_file() and result.stat().st_size > 0:
            return {"status": "done", "results": [RESULTS[kind]]}
        return {"status": "running", "message": "Slurm 已完成，等待 NFS 产物可见"}
    if state == "CANCELLED":
        return {"status": "error", "error": "Slurm 作业已取消"}
    detail = f"Slurm 状态 {state or 'UNKNOWN'}，退出码 {exit_code or '未知'}"
    return {"status": "error", "error": detail}


def status(payload: dict[str, Any]) -> dict[str, Any]:
    job_id, kind = _validate_ids(payload.get("job_id"), payload.get("kind"))
    slurm_job_id = str(payload.get("slurm_job_id", ""))
    if not SLURM_ID_RE.fullmatch(slurm_job_id):
        raise ValueError("Slurm job ID 无效")
    sacct = _run([
        "sacct", "--noheader", "--parsable2", "--jobs", slurm_job_id,
        "--format=JobIDRaw,State,ExitCode,Elapsed,MaxRSS",
    ])
    if sacct:
        rows = [line.split("|") for line in sacct.splitlines() if line.strip()]
        primary = next((row for row in rows if row[0] == slurm_job_id), rows[0] if rows else [])
        if len(primary) >= 3:
            result = _map_state(primary[1], primary[2], job_id, kind)
            if len(primary) > 3:
                result["elapsed"] = primary[3]
            # Slurm usually records MaxRSS on the .batch step, while the
            # allocation row returned by --allocations leaves that column blank.
            max_rss = next((row[4] for row in rows if len(row) > 4 and row[4]), "")
            if max_rss:
                result["max_rss"] = max_rss
            return result
    queue_state = _run(["squeue", "--noheader", "--jobs", slurm_job_id, "--format=%T"])
    if queue_state:
        return _map_state(queue_state.splitlines()[0].strip(), "", job_id, kind)
    return {"status": "error", "error": "Slurm 查询不到该作业记录"}


def lookup(payload: dict[str, Any]) -> dict[str, str | None]:
    job_id, kind = _validate_ids(payload.get("job_id"), payload.get("kind"))
    manifest_path = JOBS / job_id / "manifest.json"
    if manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest.get("job_id") != job_id or manifest.get("kind") != kind:
            raise ValueError("远端 manifest 与任务不匹配")
        slurm_id = manifest.get("slurm_job_id")
        if isinstance(slurm_id, str) and SLURM_ID_RE.fullmatch(slurm_id):
            return {"slurm_job_id": slurm_id}
    unique_name = f"yz-{job_id}"
    output = _run([
        "sacct", "--noheader", "--parsable2", "--name", unique_name,
        "--format=JobIDRaw", "--allocations",
    ])
    for line in output.splitlines():
        candidate = line.split("|", 1)[0].strip()
        if SLURM_ID_RE.fullmatch(candidate):
            return {"slurm_job_id": candidate}
    output = _run(["squeue", "--noheader", "--name", unique_name, "--format=%A"])
    candidate = output.splitlines()[0].strip() if output else ""
    if SLURM_ID_RE.fullmatch(candidate):
        return {"slurm_job_id": candidate}
    return {"slurm_job_id": None}


def download(payload: dict[str, Any]) -> bytes:
    job_id, kind = _validate_ids(payload.get("job_id"), payload.get("kind"))
    filename = payload.get("filename")
    if filename != RESULTS[kind]:
        raise ValueError("产物文件名无效")
    path = OUTPUTS / job_id / filename
    if not path.is_file() or path.stat().st_size <= 0:
        raise FileNotFoundError("产物文件不存在")
    return path.read_bytes()


def cancel(payload: dict[str, Any]) -> dict[str, bool]:
    slurm_job_id = str(payload.get("slurm_job_id", ""))
    if not SLURM_ID_RE.fullmatch(slurm_job_id):
        raise ValueError("Slurm job ID 无效")
    _run(["scancel", slurm_job_id])
    return {"cancelled": True}


def main() -> int:
    try:
        if len(sys.argv) != 2 or sys.argv[1] not in {"submit", "lookup", "status", "download", "cancel"}:
            raise ValueError("用法：scnet_worker.py submit|lookup|status|download|cancel")
        action = sys.argv[1]
        payload = _read_payload()
        if action == "download":
            sys.stdout.buffer.write(download(payload))
        else:
            result = {
                "submit": submit,
                "lookup": lookup,
                "status": status,
                "cancel": cancel,
            }[action](payload)
            sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
        return 0
    except Exception as exc:
        sys.stderr.write(f"scnet_worker: {exc}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
