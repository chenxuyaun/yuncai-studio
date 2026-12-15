#!/usr/bin/env python3
"""Local bridge server that syncs images + metadata from X (Twitter) into Yuncai Meitu."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

STORE_LOCK = threading.Lock()
ALLOWED_X_PREFIXES = (
    "https://x.com/",
    "https://www.x.com/",
    "https://twitter.com/",
    "https://www.twitter.com/",
)
ALLOWED_CATEGORIES = ("赤焰", "冷色", "白紫", "鎏金", "自选")
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def default_data_root() -> Path:
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(local_app) / "云章"
    return Path.home() / ".local" / "share" / "yuncai"


def upgrade_x_image_url(url: str) -> list[str]:
    """Return candidate URLs ordered from highest quality to original."""
    clean = url.strip()
    if "pbs.twimg.com/media/" not in clean:
        return [clean]
    parsed = urllib.parse.urlsplit(clean)
    qs = urllib.parse.parse_qs(parsed.query)
    if "format" not in qs:
        m = re.search(r"\.(jpg|jpeg|png|webp)$", parsed.path, re.I)
        if m:
            qs["format"] = [m.group(1).lower().replace("jpeg", "jpg")]
    orig_qs = {**qs, "name": ["orig"]}
    large_qs = {**qs, "name": ["large"]}
    orig_url = urllib.parse.urlunsplit(
        (parsed.scheme, parsed.netloc, parsed.path, urllib.parse.urlencode(orig_qs, doseq=True), "")
    )
    large_url = urllib.parse.urlunsplit(
        (parsed.scheme, parsed.netloc, parsed.path, urllib.parse.urlencode(large_qs, doseq=True), "")
    )
    candidates = []
    for cand in (orig_url, large_url, clean):
        if cand not in candidates:
            candidates.append(cand)
    return candidates


def infer_ext(url: str, content_type: str) -> str:
    ct = (content_type or "").lower()
    if "png" in ct:
        return "png"
    if "webp" in ct:
        return "webp"
    if "jpeg" in ct or "jpg" in ct:
        return "jpg"
    qs = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
    fmt = (qs.get("format") or [""])[0].lower()
    if fmt in ("png", "webp", "jpg", "jpeg"):
        return "jpg" if fmt == "jpeg" else fmt
    m = re.search(r"\.(png|webp|jpe?g)(?:$|\?)", url, re.I)
    if m:
        ext = m.group(1).lower()
        return "jpg" if ext == "jpeg" else ext
    return "jpg"


def download_image(url: str) -> tuple[bytes, str]:
    last_err: Exception | None = None
    for cand in upgrade_x_image_url(url):
        req = urllib.request.Request(
            cand,
            headers={"User-Agent": USER_AGENT, "Referer": "https://x.com/"},
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read()
                if len(data) < 256:
                    continue
                ext = infer_ext(cand, resp.headers.get("Content-Type", ""))
                return data, ext
        except Exception as exc:  # noqa: BLE001
            last_err = exc
    raise RuntimeError(f"下载图片失败 ({url}): {last_err}")


def extract_prompt_from_tweet(tweet_text: str) -> str | None:
    """Detect whether a tweet already contains an AI image prompt and extract it cleanly."""
    text = (tweet_text or "").strip()
    if not text:
        return None

    # 1. 代码块里的提示词
    code_match = re.search(r"```(?:\w+)?\s*([\s\S]{20,}?)```", text)
    if code_match:
        return code_match.group(1).strip()

    # 2. 显式 Prompt / 提示词 标记
    label_match = re.search(
        r"(?:^|\n)\s*(?:prompt|prompts|提示词|咒语|mj\s*prompt)\s*[:：]\s*([\s\S]{15,})",
        text,
        re.I,
    )
    if label_match:
        return label_match.group(1).strip()

    # 3. 含 Midjourney / Flux 参数标志（--ar, --v, --style, --niji 等）
    if re.search(r"--(?:ar|v|niji|style|stylize|chaos|sref|cref|seed)\b", text, re.I):
        return text

    # 4. 较长的英文视觉描述（含典型摄影/绘画/光影关键词）
    without_urls = re.sub(r"https?://\S+|#\S+|@\S+", "", text).strip()
    ascii_chars = sum(1 for ch in without_urls if ch.isascii() and ch.isalpha())
    if len(without_urls) >= 55 and ascii_chars / max(1, len(without_urls)) > 0.65:
        if re.search(
            r"\b(lighting|cinematic|portrait|aesthetic|illustration|anime|photorealistic|style|render|8k|4k|camera|lens|background|glow|texture|shadow|color)\b",
            without_urls,
            re.I,
        ):
            return without_urls

    return None


def resolve_vision_config(data_root: Path) -> tuple[str, str, str] | None:
    """Resolve (base_url, model, api_key) from env or Yuncai's local default model-providers.json."""
    env_key = (os.environ.get("MEITU_VISION_API_KEY") or os.environ.get("OPENAI_API_KEY") or "").strip()
    env_base = (os.environ.get("MEITU_VISION_BASE_URL") or os.environ.get("OPENAI_BASE_URL") or "").strip().rstrip("/")
    env_model = (os.environ.get("MEITU_VISION_MODEL") or os.environ.get("OPENAI_VISION_MODEL") or "").strip()
    if env_key:
        return (env_base or "https://api.openai.com/v1", env_model or "gpt-4o-mini", env_key)

    providers_file = data_root / "model-providers.json"
    if providers_file.is_file():
        try:
            cfg = json.loads(providers_file.read_text(encoding="utf-8"))
            providers = cfg.get("providers") if isinstance(cfg, dict) else []
            default_id = cfg.get("defaultId") if isinstance(cfg, dict) else ""
            chosen = next((p for p in providers if p.get("id") == default_id), None)
            if not chosen:
                chosen = next((p for p in providers if p.get("kind") == "chat"), None)
            if chosen:
                base_url = str(chosen.get("baseUrl") or chosen.get("base_url") or "").strip().rstrip("/")
                model = str(chosen.get("model") or "").strip()
                if base_url.startswith("http://127.0.0.1") or base_url.startswith("http://localhost"):
                    return (base_url, model or "auto", "local")
        except Exception:
            pass
    return None


def reverse_prompt_with_vision(
    img_bytes: bytes,
    ext: str,
    tweet_text: str = "",
    data_root: Path | None = None,
) -> dict | None:
    """Optionally call an OpenAI-compatible vision model to reverse-engineer prompt & metadata."""
    resolved = resolve_vision_config(data_root or default_data_root())
    if not resolved:
        return None
    base_url, model, api_key = resolved

    mime = "image/png" if ext == "png" else "image/webp" if ext == "webp" else "image/jpeg"
    data_url = f"data:{mime};base64,{base64.b64encode(img_bytes).decode('ascii')}"
    sys_prompt = (
        "你是资深 AI 绘画视觉分析师。请分析图片并输出严格 JSON："
        '{"title":"4-12字中文意境标题","category":"赤焰|冷色|白紫|鎏金|自选 五选一",'
        '"prompt":"高质量英文绘画提示词(含主体、构图、光线、色调、材质、风格)",'
        '"promptZh":"一句中文画面与光影拆解","tags":["标签1","标签2","标签3"]}。'
    )
    user_text = "请反推这张图的绘画提示词并归类。"
    if tweet_text.strip():
        user_text += f"\n原帖文字参考：{tweet_text.strip()[:300]}"

    payload = {
        "model": model,
        "temperature": 0.3,
        "max_tokens": 2000,
        "messages": [
            {"role": "system", "content": sys_prompt},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": user_text},
                    {"type": "image_url", "image_url": {"url": data_url}},
                ],
            },
        ],
    }
    req = urllib.request.Request(
        f"{base_url}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = json.loads(resp.read().decode("utf-8", errors="ignore"))
        content = (
            body.get("choices", [{}])[0]
            .get("message", {})
            .get("content", "")
            .strip()
        )
        content = re.sub(r"<think>[\s\S]*?</think>", "", content, flags=re.I).strip()
        m = re.search(r"\{[\s\S]*\}", content)
        if not m:
            return None
        parsed = json.loads(m.group(0))
        cat = str(parsed.get("category") or "自选").strip()
        if cat not in ALLOWED_CATEGORIES:
            cat = "自选"
        return {
            "title": str(parsed.get("title") or "").strip()[:120],
            "category": cat,
            "prompt": str(parsed.get("prompt") or "").strip(),
            "promptZh": str(parsed.get("promptZh") or "").strip(),
            "tags": [str(t).strip()[:40] for t in (parsed.get("tags") or []) if str(t).strip()][:5],
        }
    except Exception:
        return None


def normalize_source_url(url: str) -> str:
    s = (url or "").strip()
    if not s:
        return ""
    if any(s.lower().startswith(p) for p in ALLOWED_X_PREFIXES):
        return s
    return ""


def atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def sync_x_post_to_meitu(data_root: Path, payload: dict) -> dict:
    raw_images = payload.get("images") or []
    images = [str(u).strip() for u in raw_images if str(u).strip().startswith("http")]
    if not images:
        raise ValueError("未收到有效的图片 URL")

    source_url = normalize_source_url(str(payload.get("sourceUrl") or ""))
    author = str(payload.get("author") or "").strip()
    raw_title = str(payload.get("title") or "").strip()
    raw_notes = str(payload.get("notes") or "").strip()
    category = (str(payload.get("category") or "自选").strip() or "自选")[:40]
    raw_tags = payload.get("tags") or []
    tags = [str(t).strip()[:40] for t in raw_tags if str(t).strip()][:20]
    if "X同步" not in tags:
        tags.insert(0, "X同步")

    extracted_prompt = extract_prompt_from_tweet(raw_notes)
    prompt_mode = "tweet-prompt" if extracted_prompt else "image-only"

    uploads_dir = data_root / "assets" / "uploads"
    uploads_dir.mkdir(parents=True, exist_ok=True)
    store_file = data_root / "image-inspirations.json"

    downloaded: list[tuple[str, Path, bytes, str]] = []
    for img_url in images[:9]:
        img_bytes, ext = download_image(img_url)
        digest = hashlib.sha1(f"{source_url}|{img_url}".encode("utf-8")).hexdigest()[:16]
        entry_id = f"x-sync-{digest}"
        dest = uploads_dir / f"inspiration-{entry_id}.{ext}"
        dest.write_bytes(img_bytes)
        downloaded.append((entry_id, dest, img_bytes, ext))

    vision_info: dict | None = None
    if not extracted_prompt and downloaded:
        _, _, first_bytes, first_ext = downloaded[0]
        vision_info = reverse_prompt_with_vision(first_bytes, first_ext, raw_notes, data_root)
        if vision_info and vision_info.get("prompt"):
            prompt_mode = "ai-vision"
            if vision_info.get("category"):
                category = vision_info["category"]
            for vt in vision_info.get("tags") or []:
                if vt not in tags:
                    tags.append(vt)

    if prompt_mode == "tweet-prompt" and "自带提示词" not in tags:
        tags.append("自带提示词")
    elif prompt_mode == "ai-vision" and "AI反推提示词" not in tags:
        tags.append("AI反推提示词")
    elif prompt_mode == "image-only" and "纯图风格参考" not in tags:
        tags.append("纯图风格参考")

    now_ms = int(time.time() * 1000)
    saved_entries = []

    with STORE_LOCK:
        if store_file.is_file():
            try:
                store = json.loads(store_file.read_text(encoding="utf-8"))
                if not isinstance(store, dict) or not isinstance(store.get("items"), list):
                    store = {"items": []}
            except Exception:
                store = {"items": []}
        else:
            store = {"items": []}

        items: list[dict] = store["items"]
        total = len(downloaded)
        for idx, (entry_id, dest, _, _) in enumerate(downloaded):
            base_title = (
                (vision_info.get("title") if vision_info else "")
                or raw_title
                or (f"{author} 的 X 灵感" if author else "X 灵感收藏")
            )
            title = (f"{base_title} ({idx + 1}/{total})" if total > 1 else base_title)[:120]

            notes_parts = []
            if extracted_prompt:
                notes_parts.append(f"【原帖提示词】\n{extracted_prompt}")
            elif vision_info and vision_info.get("prompt"):
                notes_parts.append(f"【AI 视觉反推提示词】\n{vision_info['prompt']}")
                if vision_info.get("promptZh"):
                    notes_parts.append(f"【画面拆解】{vision_info['promptZh']}")
            else:
                notes_parts.append("【纯图风格参考】原帖未附带提示词，可在云章「美图」中直接点「带入对话」做视觉风格参考。")

            if author:
                notes_parts.append(f"作者：{author}")
            if raw_notes and raw_notes != extracted_prompt:
                notes_parts.append(f"原帖内容：{raw_notes}")
            notes = "\n\n".join(notes_parts)[:4000]

            existing_idx = next((i for i, it in enumerate(items) if it.get("id") == entry_id), None)
            created_at = items[existing_idx].get("createdAt", now_ms) if existing_idx is not None else now_ms
            record = {
                "id": entry_id,
                "title": title,
                "category": category,
                "sourceUrl": source_url,
                "notes": notes,
                "tags": tags[:20],
                "imagePath": str(dest),
                "createdAt": created_at,
                "updatedAt": now_ms,
            }
            if existing_idx is not None:
                items[existing_idx] = record
            else:
                items.append(record)
            saved_entries.append(record)

        items.sort(key=lambda x: int(x.get("updatedAt") or 0), reverse=True)
        atomic_write_json(store_file, {"items": items})

    return {
        "ok": True,
        "savedCount": len(saved_entries),
        "promptMode": prompt_mode,
        "dataRoot": str(data_root),
        "entries": saved_entries,
    }


def make_handler(data_root: Path):
    class Handler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, body: dict) -> None:
            raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
            try:
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.end_headers()
                self.wfile.write(raw)
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                pass

        def do_OPTIONS(self) -> None:  # noqa: N802
            self._send_json(204, {})

        def do_GET(self) -> None:  # noqa: N802
            if self.path.rstrip("/") == "/health":
                store_file = data_root / "image-inspirations.json"
                count = 0
                if store_file.is_file():
                    try:
                        count = len(json.loads(store_file.read_text(encoding="utf-8")).get("items", []))
                    except Exception:
                        count = 0
                self._send_json(200, {"ok": True, "dataRoot": str(data_root), "count": count})
                return
            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self) -> None:  # noqa: N802
            if self.path.rstrip("/") != "/sync":
                self._send_json(404, {"ok": False, "error": "Not found"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > 2 * 1024 * 1024:
                    raise ValueError("Invalid payload size")
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                result = sync_x_post_to_meitu(data_root, body)
                self._send_json(200, result)
            except Exception as exc:  # noqa: BLE001
                print(f"[x-meitu-sync] sync error: {exc}", flush=True)
                self._send_json(400, {"ok": False, "error": str(exc)})

        def log_message(self, fmt: str, *args) -> None:  # noqa: A003
            print(f"[x-meitu-sync] {fmt % args}", flush=True)

    return Handler


def load_local_env_file(env_path: Path) -> None:
    """Load simple KEY=VALUE pairs from vision.env next to the script."""
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ and val:
            os.environ[key] = val


def main() -> None:
    load_local_env_file(Path(__file__).with_name("vision.env"))
    parser = argparse.ArgumentParser(description="Sync X (Twitter) images to Yuncai Meitu")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18421)
    parser.add_argument("--data-root", default=str(default_data_root()))
    args = parser.parse_args()

    data_root = Path(args.data_root)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(data_root))
    resolved = resolve_vision_config(data_root)
    print(f"[x-meitu-sync] listening on http://{args.host}:{args.port} -> {data_root}", flush=True)
    if resolved:
        v_base, v_model, _ = resolved
        print(f"[x-meitu-sync] vision: ENABLED (model={v_model}, base={v_base})", flush=True)
    else:
        print("[x-meitu-sync] vision: DISABLED (未检测到本地视觉网关或 vision.env)", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
