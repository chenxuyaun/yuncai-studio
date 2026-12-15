#!/usr/bin/env python3
"""Loopback-only media bridge that submits bounded jobs to SCNet Slurm."""

from __future__ import annotations

import base64
import binascii
import hmac
import json
import os
import re
import sqlite3
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import unquote, urlsplit


JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")
SIZE_RE = re.compile(r"^(\d{2,4})x(\d{2,4})$")
DATA_URL_RE = re.compile(r"^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=\r\n]+)$")
MAX_REQUEST_BYTES = 12 * 1024 * 1024
MAX_PROMPT_CHARS = 4000
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_ACTIVE_JOBS = 2
TERMINAL = {"done", "error", "cancelled"}
RESULT_BY_KIND = {
    "sd15_image": "image.png",
    "svd_xt_video": "video.mp4",
    "wan22_i2v": "video.mp4",
    "cosmos3_i2v": "video.mp4",
    "handraw_inference": "result.json",
}
DEFAULT_ENABLED_KINDS = frozenset({"sd15_image", "svd_xt_video", "handraw_inference"})
CONTENT_TYPE_BY_RESULT = {
    "image.png": "image/png",
    "video.mp4": "video/mp4",
    "result.json": "application/json; charset=utf-8",
}


class BridgeError(Exception):
    def __init__(self, message: str, status: int = HTTPStatus.BAD_REQUEST):
        super().__init__(message)
        self.status = int(status)


@dataclass(frozen=True)
class Job:
    job_id: str
    kind: str
    slurm_job_id: str | None
    status: str
    created_at: int
    error: str | None


class Backend(Protocol):
    def submit(self, job_id: str, kind: str, manifest: dict[str, Any]) -> str: ...

    def lookup(self, job_id: str, kind: str) -> str | None: ...

    def status(self, job_id: str, slurm_job_id: str, kind: str) -> dict[str, Any]: ...

    def download(self, job_id: str, kind: str, filename: str) -> bytes: ...

    def cancel(self, slurm_job_id: str) -> None: ...


class Store:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS jobs (
                job_id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                slurm_job_id TEXT,
                status TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                error TEXT
            )""")
            db.execute("CREATE INDEX IF NOT EXISTS jobs_created_at ON jobs(created_at DESC)")

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA busy_timeout=10000")
        return db

    @staticmethod
    def _job(row: sqlite3.Row | None) -> Job | None:
        if row is None:
            return None
        return Job(
            job_id=row["job_id"],
            kind=row["kind"],
            slurm_job_id=row["slurm_job_id"],
            status=row["status"],
            created_at=row["created_at"],
            error=row["error"],
        )

    def create(self, job_id: str, kind: str) -> Job:
        now = int(time.time())
        with self._connect() as db:
            active = db.execute(
                "SELECT COUNT(*) FROM jobs WHERE status IN ('queued','running','pending')"
            ).fetchone()[0]
            if active >= MAX_ACTIVE_JOBS:
                raise BridgeError("SCNet 桥接队列已满，请稍后重试", HTTPStatus.TOO_MANY_REQUESTS)
            db.execute(
                "INSERT INTO jobs(job_id,kind,status,created_at) VALUES(?,?,?,?)",
                (job_id, kind, "queued", now),
            )
            row = db.execute("SELECT * FROM jobs WHERE job_id=?", (job_id,)).fetchone()
            assert row is not None
            return self._job(row)  # type: ignore[return-value]

    def get(self, job_id: str) -> Job | None:
        with self._connect() as db:
            return self._job(db.execute("SELECT * FROM jobs WHERE job_id=?", (job_id,)).fetchone())

    def update(self, job_id: str, *, slurm_job_id: str | None = None,
               status: str | None = None, error: str | None = None) -> Job | None:
        fields: list[str] = []
        values: list[Any] = []
        if slurm_job_id is not None:
            fields.append("slurm_job_id=?")
            values.append(slurm_job_id)
        if status is not None:
            fields.append("status=?")
            values.append(status)
        if error is not None or status in TERMINAL:
            fields.append("error=?")
            values.append(error)
        if fields:
            values.append(job_id)
            with self._connect() as db:
                db.execute(f"UPDATE jobs SET {','.join(fields)} WHERE job_id=?", values)
        return self.get(job_id)

    def recent(self, limit: int = 100) -> list[Job]:
        with self._connect() as db:
            rows = db.execute("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
            return [self._job(row) for row in rows if row is not None]  # type: ignore[misc]

    def active(self) -> list[Job]:
        with self._connect() as db:
            rows = db.execute(
                "SELECT * FROM jobs WHERE status IN ('queued','running','pending') ORDER BY created_at"
            ).fetchall()
            return [self._job(row) for row in rows if row is not None]  # type: ignore[misc]


class SlurmBackend:
    """Calls one fixed remote CLI; all user inputs travel as JSON on stdin."""

    def __init__(self, ssh_config: str, remote_alias: str, remote_worker: str):
        self.ssh_config = ssh_config
        self.remote_alias = remote_alias
        self.remote_worker = remote_worker
        self.ssh_lock = threading.Lock()

    def _call(self, action: str, payload: dict[str, Any] | None = None) -> bytes:
        if action not in {"submit", "lookup", "status", "download", "cancel"}:
            raise BridgeError("不支持的远端操作", HTTPStatus.INTERNAL_SERVER_ERROR)
        cmd = [
            "ssh", "-F", self.ssh_config, "-oBatchMode=yes", "-oConnectTimeout=20",
            "-oServerAliveInterval=30", "-oServerAliveCountMax=4",
            "-oControlMaster=auto", "-oControlPersist=60",
            "-oControlPath=/tmp/yuncai-scnet-bridge-%C", "-oUpdateHostKeys=no",
            self.remote_alias, "python3", self.remote_worker, action,
        ]
        try:
            with self.ssh_lock:
                proc = subprocess.run(
                    cmd,
                    input=(json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else b""),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    timeout=120,
                    check=False,
                )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise BridgeError(f"连接 SCNet worker 失败：{exc}", HTTPStatus.BAD_GATEWAY) from exc
        if proc.returncode != 0:
            detail = proc.stderr.decode("utf-8", errors="replace")[-1000:].strip()
            raise BridgeError(detail or "SCNet worker 执行失败", HTTPStatus.BAD_GATEWAY)
        return proc.stdout

    def submit(self, job_id: str, kind: str, manifest: dict[str, Any]) -> str:
        raw = self._call("submit", {"job_id": job_id, "kind": kind, "manifest": manifest})
        try:
            value = json.loads(raw)
            slurm_id = value["slurm_job_id"]
        except (json.JSONDecodeError, KeyError, TypeError) as exc:
            raise BridgeError("SCNet worker 返回了无效提交回执", HTTPStatus.BAD_GATEWAY) from exc
        if not re.fullmatch(r"\d+", str(slurm_id)):
            raise BridgeError("SCNet worker 返回了无效 Slurm job ID", HTTPStatus.BAD_GATEWAY)
        return str(slurm_id)

    def status(self, job_id: str, slurm_job_id: str, kind: str) -> dict[str, Any]:
        raw = self._call("status", {"job_id": job_id, "slurm_job_id": slurm_job_id, "kind": kind})
        try:
            value = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise BridgeError("SCNet worker 返回了无效状态", HTTPStatus.BAD_GATEWAY) from exc
        if value.get("status") not in {"queued", "running", "done", "error"}:
            raise BridgeError("SCNet worker 返回了未知状态", HTTPStatus.BAD_GATEWAY)
        return value

    def lookup(self, job_id: str, kind: str) -> str | None:
        raw = self._call("lookup", {"job_id": job_id, "kind": kind})
        try:
            value = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise BridgeError("SCNet worker 无法恢复远端作业关联", HTTPStatus.BAD_GATEWAY) from exc
        slurm_id = value.get("slurm_job_id")
        if slurm_id is None:
            return None
        if not re.fullmatch(r"\d+", str(slurm_id)):
            raise BridgeError("SCNet worker 返回了无效 Slurm job ID", HTTPStatus.BAD_GATEWAY)
        return str(slurm_id)

    def download(self, job_id: str, kind: str, filename: str) -> bytes:
        return self._call("download", {"job_id": job_id, "kind": kind, "filename": filename})

    def cancel(self, slurm_job_id: str) -> None:
        self._call("cancel", {"slurm_job_id": slurm_job_id})


class BridgeApp:
    def __init__(
        self,
        db_path: str | Path,
        token: str,
        backend: Backend,
        enabled_kinds: set[str] | None = None,
    ):
        if not token:
            raise ValueError("bridge token must not be empty")
        supported_kinds = set(RESULT_BY_KIND)
        self.enabled_kinds = set(DEFAULT_ENABLED_KINDS) if enabled_kinds is None else set(enabled_kinds)
        if not self.enabled_kinds <= supported_kinds:
            raise ValueError("enabled_kinds contains an unsupported task kind")
        self.store = Store(db_path)
        self.token = token
        self.backend = backend
        self.submit_lock = threading.Lock()

    def submit(self, kind: str, payload: dict[str, Any]) -> Job:
        if kind not in self.enabled_kinds:
            raise BridgeError("该能力尚未完成模型验证，暂不可用", HTTPStatus.SERVICE_UNAVAILABLE)
        job_id = uuid.uuid4().hex
        manifest = build_manifest(kind, payload)
        with self.submit_lock:
            # Reconcile old jobs before enforcing the local cap. A client may
            # disappear without polling its completed Slurm task; stale queued
            # rows must not permanently consume both bridge slots.
            for active_job in self.store.active():
                self.status(active_job.job_id)
            job = self.store.create(job_id, kind)
            try:
                slurm_job_id = self.backend.submit(job_id, kind, manifest)
            except BridgeError as exc:
                # SSH may drop after Slurm accepted the batch job. Recover by its
                # unique job name/manifest before reporting an error or risking a duplicate.
                try:
                    slurm_job_id = self.backend.lookup(job_id, kind)
                except BridgeError:
                    slurm_job_id = None
                if not slurm_job_id:
                    self.store.update(job_id, status="error", error=str(exc))
                    raise
            updated = self.store.update(job_id, slurm_job_id=slurm_job_id, status="queued")
            assert updated is not None
            return updated

    def status(self, job_id: str) -> tuple[Job, dict[str, Any]]:
        _validate_job_id(job_id)
        job = self.store.get(job_id)
        if job is None:
            raise BridgeError("任务不存在", HTTPStatus.NOT_FOUND)
        state: dict[str, Any] = {"status": job.status, "results": [], "error": job.error}
        if job.status not in TERMINAL and not job.slurm_job_id and int(time.time()) - job.created_at > 30:
            try:
                recovered = self.backend.lookup(job.job_id, job.kind)
            except BridgeError as exc:
                return job, {"status": job.status, "results": [], "message": f"SCNet 暂时不可达：{exc}"}
            if recovered:
                job = self.store.update(job.job_id, slurm_job_id=recovered, status="queued") or job
            else:
                job = self.store.update(
                    job.job_id,
                    status="error",
                    error="未能恢复 SCNet Slurm 作业关联；为避免重复提交，请核对后再重试。",
                ) or job
        if job.status not in TERMINAL and job.slurm_job_id:
            try:
                state = self.backend.status(job.job_id, job.slurm_job_id, job.kind)
            except BridgeError as exc:
                return job, {"status": job.status, "results": [], "message": f"SCNet 暂时不可达：{exc}"}
            job = self.store.update(job.job_id, status=state["status"], error=state.get("error")) or job
        if job.status == "done":
            state["status"] = "done"
            state["results"] = [RESULT_BY_KIND[job.kind]]
            state.pop("error", None)
        elif job.status == "error":
            state["status"] = "error"
            state["error"] = job.error or state.get("error") or "SCNet 作业失败"
            state["results"] = []
        elif job.status == "cancelled":
            state["status"] = "error"
            state["error"] = job.error or "任务已取消"
            state["results"] = []
        else:
            state["status"] = job.status
            state["results"] = []
        return job, state

    def download(self, job_id: str, filename: str) -> bytes:
        job, state = self.status(job_id)
        if state["status"] != "done":
            raise BridgeError("任务尚未完成，当前没有可下载产物", HTTPStatus.CONFLICT)
        expected = RESULT_BY_KIND[job.kind]
        if filename != expected:
            raise BridgeError("产物文件名无效", HTTPStatus.NOT_FOUND)
        data = self.backend.download(job_id, job.kind, filename)
        if not data:
            raise BridgeError("远端产物为空", HTTPStatus.BAD_GATEWAY)
        return data

    def cancel(self, job_id: str) -> Job:
        _validate_job_id(job_id)
        job = self.store.get(job_id)
        if job is None:
            raise BridgeError("任务不存在", HTTPStatus.NOT_FOUND)
        if job.status in TERMINAL:
            return job
        if job.slurm_job_id:
            self.backend.cancel(job.slurm_job_id)
        updated = self.store.update(job_id, status="cancelled", error="任务已取消")
        assert updated is not None
        return updated


def _validate_job_id(job_id: str) -> None:
    if not JOB_ID_RE.fullmatch(job_id):
        raise BridgeError("任务 ID 无效", HTTPStatus.BAD_REQUEST)


def _prompt(payload: dict[str, Any]) -> str:
    value = payload.get("prompt")
    if not isinstance(value, str) or not value.strip():
        raise BridgeError("prompt 不能为空")
    prompt = value.strip()
    if len(prompt) > MAX_PROMPT_CHARS:
        raise BridgeError(f"prompt 最多 {MAX_PROMPT_CHARS} 个字符")
    return prompt


def _size(payload: dict[str, Any]) -> tuple[int, int]:
    value = payload.get("size", "512x512")
    if not isinstance(value, str) or not (match := SIZE_RE.fullmatch(value)):
        raise BridgeError("size 必须是宽x高，例如 512x512")
    width, height = map(int, match.groups())
    if not (256 <= width <= 1024 and 256 <= height <= 1024):
        raise BridgeError("SD1.5 当前支持 256 至 1024 像素的边长")
    if width % 8 or height % 8:
        raise BridgeError("宽和高必须是 8 的倍数")
    return width, height


def _image_data(payload: dict[str, Any]) -> tuple[str, str]:
    value = payload.get("image")
    if not isinstance(value, str):
        raise BridgeError("image 必须是 data:image/...;base64,...")
    match = DATA_URL_RE.fullmatch(value)
    if not match:
        raise BridgeError("只接受 base64 编码的 PNG、JPEG 或 WebP 图片")
    ext = "jpg" if match.group(1) == "jpeg" else match.group(1)
    try:
        raw = base64.b64decode(re.sub(r"\s+", "", match.group(2)), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise BridgeError("image 的 Base64 无效") from exc
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        raise BridgeError("输入图片为空或超过 8 MiB")
    signatures = {
        "png": raw.startswith(b"\x89PNG\r\n\x1a\n"),
        "jpeg": raw.startswith(b"\xff\xd8\xff"),
        "webp": len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP",
    }
    if not signatures[match.group(1)]:
        raise BridgeError("图片内容与声明的 MIME 类型不符")
    return ext, base64.b64encode(raw).decode("ascii")


def build_manifest(kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    if kind == "sd15_image":
        count = payload.get("n", 1)
        if isinstance(count, bool) or not isinstance(count, int) or count != 1:
            raise BridgeError("当前 SCNet SD1.5 worker 每次只接受 1 张图")
        width, height = _size(payload)
        steps = payload.get("steps", 20)
        seed = payload.get("seed", 20261125)
        if isinstance(steps, bool) or not isinstance(steps, int) or not 8 <= steps <= 40:
            raise BridgeError("steps 当前须为 8 至 40 的整数")
        if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**32 - 1:
            raise BridgeError("seed 当前须为 32 位非负整数")
        negative_prompt = payload.get("negative_prompt", "")
        if not isinstance(negative_prompt, str):
            raise BridgeError("negative_prompt 必须是字符串")
        manifest: dict[str, Any] = {
            "kind": kind,
            "prompt": _prompt(payload),
            "negative_prompt": negative_prompt[:MAX_PROMPT_CHARS],
            "width": width,
            "height": height,
            "steps": steps,
            "seed": seed,
        }
        return manifest
    if kind in {"svd_xt_video", "wan22_i2v", "cosmos3_i2v", "handraw_inference"}:
        ext, image_b64 = _image_data(payload)
        manifest = {"kind": kind, "input_image_ext": ext, "input_image_base64": image_b64}
        if kind == "svd_xt_video":
            prompt = payload.get("prompt", "")
            if not isinstance(prompt, str):
                raise BridgeError("prompt 必须是字符串")
            manifest["prompt"] = prompt[:MAX_PROMPT_CHARS]
        elif kind in {"wan22_i2v", "cosmos3_i2v"}:
            manifest["prompt"] = _prompt(payload)
            negative_prompt = payload.get("negative_prompt", "")
            if not isinstance(negative_prompt, str):
                raise BridgeError("negative_prompt 必须是字符串")
            seed = payload.get("seed", 20261126)
            if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**32 - 1:
                raise BridgeError("seed 须为 32 位非负整数")
            manifest["negative_prompt"] = negative_prompt[:MAX_PROMPT_CHARS]
            manifest["seed"] = seed
        return manifest
    raise BridgeError("不支持的媒体任务类型")


class Handler(BaseHTTPRequestHandler):
    server_version = "YunZhangSCNetBridge/0.1"

    @property
    def app(self) -> BridgeApp:
        return self.server.app  # type: ignore[attr-defined]

    def log_message(self, _format: str, *_args: Any) -> None:
        # Do not log prompt text, request headers or the bridge token.
        return

    def _authorized(self) -> bool:
        supplied = self.headers.get("X-Bridge-Token", "")
        if hmac.compare_digest(supplied, self.app.token):
            return True
        self._json(HTTPStatus.UNAUTHORIZED, {"error": {"message": "令牌无效"}})
        return False

    def _json(self, status: int, value: dict[str, Any]) -> None:
        data = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(int(status))
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _body(self) -> dict[str, Any]:
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length or "0")
        except ValueError as exc:
            raise BridgeError("Content-Length 无效") from exc
        if length <= 0 or length > MAX_REQUEST_BYTES:
            raise BridgeError("请求体为空或超过 12 MiB", HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        try:
            value = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise BridgeError("请求体不是有效 JSON") from exc
        if not isinstance(value, dict):
            raise BridgeError("请求体必须是 JSON 对象")
        return value

    def _handle_error(self, exc: Exception) -> None:
        if isinstance(exc, BridgeError):
            status = exc.status
            message = str(exc)
        else:
            status = HTTPStatus.INTERNAL_SERVER_ERROR
            message = "SCNet 桥接服务内部错误"
        self._json(status, {"error": {"message": message}})

    def do_GET(self) -> None:  # noqa: N802
        path = unquote(urlsplit(self.path).path)
        if path == "/health":
            self._json(HTTPStatus.OK, {"ok": True, "service": "scnet-media-bridge"})
            return
        if not self._authorized():
            return
        if path == "/api/jobs":
            jobs = self.app.store.recent()
            rows = [
                {
                    "id": job.job_id,
                    "status": "done" if job.status == "done" else "error" if job.status in {"error", "cancelled"} else "pending",
                }
                for job in jobs
            ]
            self._json(HTTPStatus.OK, {"jobs": rows})
            return
        file_match = re.fullmatch(r"/api/jobs/([0-9a-f]{32})/files/([a-z0-9_.-]+)", path)
        if file_match:
            job_id, filename = file_match.groups()
            try:
                data = self.app.download(job_id, filename)
                content_type = CONTENT_TYPE_BY_RESULT[filename]
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)
            except Exception as exc:
                self._handle_error(exc)
            return
        match = re.fullmatch(r"/api/jobs/([0-9a-f]{32})", path)
        if match:
            try:
                job, state = self.app.status(match.group(1))
                state["job_id"] = job.job_id
                self._json(HTTPStatus.OK, state)
            except Exception as exc:
                self._handle_error(exc)
            return
        self._json(HTTPStatus.NOT_FOUND, {"error": {"message": "路径不存在"}})

    def do_POST(self) -> None:  # noqa: N802
        if not self._authorized():
            return
        path = unquote(urlsplit(self.path).path)
        if path == "/v1/images/edits":
            self._json(HTTPStatus.NOT_IMPLEMENTED, {
                "error": {"message": "当前 Hygon SD1.5 worker 只验证了文生图，暂不支持图生图编辑"}
            })
            return
        kinds = {
            "/v1/images/generations": "sd15_image",
            "/v1/videos/generations": "svd_xt_video",
            "/v1/videos/wan22/generations": "wan22_i2v",
            "/v1/videos/cosmos3/generations": "cosmos3_i2v",
            "/v1/handraw/reverse-prompt": "handraw_inference",
        }
        kind = kinds.get(path)
        if kind is None:
            self._json(HTTPStatus.NOT_FOUND, {"error": {"message": "路径不存在"}})
            return
        try:
            payload = self._body()
            job = self.app.submit(kind, payload)
            # BridgeProvider treats 504+job_id as an accepted asynchronous image task.
            self._json(HTTPStatus.GATEWAY_TIMEOUT, {
                "job_id": job.job_id,
                "error": {"message": "已进入 SCNet Slurm 队列"},
            })
        except Exception as exc:
            self._handle_error(exc)

    def do_DELETE(self) -> None:  # noqa: N802
        if not self._authorized():
            return
        path = unquote(urlsplit(self.path).path)
        match = re.fullmatch(r"/api/jobs/([0-9a-f]{32})", path)
        if not match:
            self._json(HTTPStatus.NOT_FOUND, {"error": {"message": "路径不存在"}})
            return
        try:
            job = self.app.cancel(match.group(1))
            self._json(HTTPStatus.OK, {"job_id": job.job_id, "status": job.status})
        except Exception as exc:
            self._handle_error(exc)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], app: BridgeApp):
        super().__init__(address, Handler)
        self.app = app


def _read_token(path: str) -> str:
    token_path = Path(path)
    stat = token_path.stat()
    if stat.st_mode & 0o077:
        raise RuntimeError(f"token file permissions must be 0600: {token_path}")
    token = token_path.read_text(encoding="utf-8").strip()
    if len(token) < 32:
        raise RuntimeError("bridge token must contain at least 32 characters")
    return token


def main() -> None:
    bind = os.environ.get("SCNET_BRIDGE_BIND", "127.0.0.1")
    if bind not in {"127.0.0.1", "::1", "localhost"}:
        raise RuntimeError("SCNet bridge only supports loopback binding")
    port = int(os.environ.get("SCNET_BRIDGE_PORT", "18792"))
    db_path = os.environ.get("SCNET_BRIDGE_DB", "/home/ubuntu/.local/share/yuncai-scnet-bridge/jobs.sqlite3")
    token_path = os.environ.get("SCNET_BRIDGE_TOKEN_FILE", "/home/ubuntu/.config/yuncai-scnet-bridge/token")
    ssh_config = os.environ.get("SCNET_SSH_CONFIG", "/home/ubuntu/.ssh/scnet_config")
    remote_alias = os.environ.get("SCNET_SSH_ALIAS", "scnet")
    remote_root = os.environ.get(
        "SCNET_REMOTE_ROOT", "/public/home/acu34xik95/yuncai_media_models_20261125"
    )
    remote_worker = os.environ.get("SCNET_REMOTE_WORKER", f"{remote_root}/worker/scnet_worker.py")
    raw_enabled = os.environ.get("SCNET_BRIDGE_ENABLED_KINDS")
    enabled_kinds = (
        set(DEFAULT_ENABLED_KINDS)
        if raw_enabled is None
        else {part.strip() for part in raw_enabled.split(",") if part.strip()}
    )
    unknown_kinds = enabled_kinds - set(RESULT_BY_KIND)
    if unknown_kinds:
        raise RuntimeError(f"unsupported SCNet bridge task kinds: {sorted(unknown_kinds)}")
    app = BridgeApp(
        db_path,
        _read_token(token_path),
        SlurmBackend(ssh_config, remote_alias, remote_worker),
        enabled_kinds,
    )
    server = Server((bind, port), app)
    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
