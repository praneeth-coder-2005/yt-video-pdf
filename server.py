#!/usr/bin/env python3
"""Local web server and REST API for YouTube Video Analyzer to PDF."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import threading
import time
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from analyzer import analyze_video
from config import (
    APP_ROOT,
    DEFAULT_HOST,
    DEFAULT_PORT,
    OUTPUT_DIR,
    THUMB_DIR,
    append_history,
    ensure_dirs,
    load_history,
    load_settings,
    public_settings,
    save_history,
    save_settings,
)
from fetcher import canonical_url, extract_video_id, fetch_video_bundle, format_timestamp
from pdf_builder import build_pdf

STATIC_DIR = APP_ROOT / "static"
JOBS_LOCK = threading.Lock()
JOBS: dict[str, dict[str, Any]] = {}


def _safe_pdf_name(name: str) -> str | None:
    cleaned = os.path.basename(urllib.parse.unquote(name or ""))
    if not cleaned or not cleaned.endswith(".pdf"):
        return None
    if not re.match(r"^[A-Za-z0-9_.\-]+\.pdf$", cleaned):
        return None
    return cleaned


def _update_job(job_id: str, **fields: Any) -> None:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            return
        job.update(fields)
        job["updated_at"] = time.time()


def _append_job_log(job_id: str, message: str, percent: int | None = None) -> None:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if not job:
            return
        stamp = time.strftime("%H:%M:%S")
        job["message"] = message
        if percent is not None:
            job["percent"] = max(job.get("percent", 0), min(100, int(percent)))
        logs = job.setdefault("logs", [])
        logs.append(f"[{stamp}] {message}")
        if len(logs) > 80:
            job["logs"] = logs[-80:]
        job["updated_at"] = time.time()


def _run_job(job_id: str, params: dict[str, Any]) -> None:
    started = time.time()
    try:
        settings = load_settings()
        url = str(params.get("url") or "").strip()
        mode = str(params.get("mode") or settings["mode"]).strip()
        language = str(params.get("language") or settings["target_language"]).strip()
        detail = str(params.get("detail_level") or settings["detail_level"]).strip()
        include_transcript = bool(params.get("include_transcript", settings["include_transcript"]))
        save_to_downloads = bool(params.get("save_to_downloads", settings["save_to_downloads"]))

        def progress(msg: str, pct: int) -> None:
            _append_job_log(job_id, msg, pct)

        _update_job(job_id, status="running", stage="fetching")
        bundle = fetch_video_bundle(url, target_language=language, progress_cb=progress)
        _update_job(
            job_id,
            stage="analyzing",
            video={
                "video_id": bundle.video_id,
                "title": bundle.title,
                "channel": bundle.channel,
                "duration": format_timestamp(bundle.duration),
                "segment_count": len(bundle.transcript),
                "chapter_count": len(bundle.chapters),
                "transcript_language": bundle.transcript_language,
            },
        )
        if bundle.transcript:
            progress(
                f"Loaded {len(bundle.transcript)} transcript lines ({bundle.transcript_language}) "
                f"and {len(bundle.chapters)} chapters.",
                32,
            )
        else:
            progress("No captions found; will use Gemini video analysis if configured.", 32)

        analysis = analyze_video(
            bundle=bundle,
            settings=settings,
            requested_mode=mode,
            target_language=language,
            detail_level=detail,
            progress_cb=progress,
        )

        _update_job(job_id, stage="rendering")
        progress(
            f"Analysis complete ({len(analysis.get('topics') or [])} topics). Rendering PDF...",
            84,
        )
        pdf_info = build_pdf(
            bundle=bundle,
            analysis=analysis,
            include_transcript=include_transcript,
            save_to_downloads=save_to_downloads,
        )

        elapsed = round(time.time() - started, 1)
        record = {
            "filename": pdf_info["filename"],
            "title": bundle.title,
            "channel": bundle.channel,
            "video_id": bundle.video_id,
            "url": bundle.url,
            "duration": format_timestamp(bundle.duration),
            "topics_count": len(analysis.get("topics") or []),
            "pages": pdf_info["pages"],
            "size_bytes": pdf_info["size_bytes"],
            "mode": analysis["analysis_mode"],
            "model": analysis["model_used"],
            "language": language,
            "downloads_path": pdf_info["downloads_path"],
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "elapsed_sec": elapsed,
            "warnings": analysis.get("warnings") or [],
        }
        append_history(record)
        _append_job_log(job_id, f"PDF ready: {pdf_info['pages']} pages in {elapsed}s!", 100)
        _update_job(job_id, status="done", stage="done", result=record, elapsed_sec=elapsed)
    except Exception as exc:
        elapsed = round(time.time() - started, 1)
        _append_job_log(job_id, f"Failed: {exc}", None)
        _update_job(job_id, status="error", stage="error", error=str(exc), elapsed_sec=elapsed)


class AppHandler(BaseHTTPRequestHandler):
    server_version = "YTVideoPDF/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        # Keep console output crisp and quiet for routine polls
        if "/api/jobs/" in (self.path or "") and "200" in str(args):
            return
        super().log_message(fmt, *args)

    def _send_json(self, payload: Any, status: int = 200) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > 2_000_000:
            raise ValueError("Request body too large.")
        raw = self.rfile.read(length).decode("utf-8", errors="replace")
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError("JSON object expected.")
        return data

    def _serve_file(self, file_path: Path, content_type: str | None = None, download_name: str | None = None) -> None:
        if not file_path.is_file():
            self._send_json({"error": "File not found."}, status=404)
            return
        data = file_path.read_bytes()
        ctype = content_type or mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if download_name:
            self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
        else:
            self.send_header("Content-Disposition", f'inline; filename="{file_path.name}"')
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path in ("/", "/index.html"):
            self._serve_file(STATIC_DIR / "index.html", "text/html; charset=utf-8")
            return

        if path == "/api/settings":
            self._send_json(public_settings())
            return

        if path == "/api/preview":
            raw_url = (qs.get("url") or [""])[0].strip()
            try:
                vid = extract_video_id(raw_url)
                url = canonical_url(vid)
                oembed_url = f"https://www.youtube.com/oembed?url={urllib.parse.quote(url, safe='')}&format=json"
                req = urllib.request.Request(oembed_url, headers={"User-Agent": "Mozilla/5.0 (Linux; Android 14)"})
                with urllib.request.urlopen(req, timeout=8) as resp:
                    info = json.loads(resp.read().decode("utf-8", errors="replace"))
                self._send_json({
                    "video_id": vid,
                    "url": url,
                    "title": info.get("title", ""),
                    "channel": info.get("author_name", ""),
                    "thumbnail_url": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                })
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=400)
            return

        if path == "/api/history":
            items = load_history()
            filtered = []
            for item in items:
                fname = _safe_pdf_name(str(item.get("filename", "")))
                if fname and (OUTPUT_DIR / fname).is_file():
                    filtered.append(item)
            if len(filtered) != len(items):
                save_history(filtered)
            self._send_json({"items": filtered})
            return

        if path.startswith("/api/jobs/"):
            job_id = path[len("/api/jobs/") :].strip()
            with JOBS_LOCK:
                job = JOBS.get(job_id)
                if not job:
                    self._send_json({"error": "Job not found."}, status=404)
                    return
                snapshot = dict(job)
                snapshot["logs"] = list(job.get("logs") or [])
            self._send_json(snapshot)
            return

        if path.startswith("/api/pdf/"):
            raw_name = path[len("/api/pdf/") :]
            safe_name = _safe_pdf_name(raw_name)
            if not safe_name:
                self._send_json({"error": "Invalid PDF filename."}, status=400)
                return
            is_download = (qs.get("download") or ["0"])[0] in ("1", "true", "yes")
            self._serve_file(
                OUTPUT_DIR / safe_name,
                content_type="application/pdf",
                download_name=safe_name if is_download else None,
            )
            return

        if path.startswith("/api/thumb/"):
            vid = path[len("/api/thumb/") :].replace(".jpg", "").strip()
            if not re.match(r"^[A-Za-z0-9_-]{11}$", vid):
                self._send_json({"error": "Invalid thumbnail ID."}, status=400)
                return
            self._serve_file(THUMB_DIR / f"{vid}.jpg", content_type="image/jpeg")
            return

        self._send_json({"error": "Not found."}, status=404)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/settings":
            try:
                body = self._read_json()
                updated = save_settings(body)
                self._send_json(public_settings(updated))
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=400)
            return

        if path == "/api/analyze":
            try:
                body = self._read_json()
                raw_url = str(body.get("url") or "").strip()
                extract_video_id(raw_url)  # validate early
            except Exception as exc:
                self._send_json({"error": str(exc)}, status=400)
                return

            job_id = uuid.uuid4().hex[:12]
            with JOBS_LOCK:
                JOBS[job_id] = {
                    "id": job_id,
                    "status": "queued",
                    "stage": "queued",
                    "percent": 2,
                    "message": "Starting analysis job...",
                    "logs": [],
                    "video": None,
                    "result": None,
                    "error": "",
                    "created_at": time.time(),
                    "updated_at": time.time(),
                }
            thread = threading.Thread(target=_run_job, args=(job_id, body), daemon=True)
            thread.start()
            self._send_json({"job_id": job_id}, status=202)
            return

        self._send_json({"error": "Not found."}, status=404)

    def do_DELETE(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if path.startswith("/api/history/"):
            safe_name = _safe_pdf_name(path[len("/api/history/") :])
            if not safe_name:
                self._send_json({"error": "Invalid filename."}, status=400)
                return
            pdf_path = OUTPUT_DIR / safe_name
            if pdf_path.is_file():
                try:
                    pdf_path.unlink()
                except OSError:
                    pass
            items = [i for i in load_history() if i.get("filename") != safe_name]
            save_history(items)
            self._send_json({"ok": True})
            return
        self._send_json({"error": "Not found."}, status=404)


def main() -> None:
    ensure_dirs()
    parser = argparse.ArgumentParser(description="Start the YouTube Video to PDF web server.")
    parser.add_argument("--host", default=DEFAULT_HOST, help=f"Bind host (default: {DEFAULT_HOST})")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"Bind port (default: {DEFAULT_PORT})")
    args = parser.parse_args()

    httpd = ThreadingHTTPServer((args.host, args.port), AppHandler)
    print(f"YT Video -> PDF Studio running at http://{args.host}:{args.port}", flush=True)
    print("Press Ctrl+C to stop.", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        httpd.server_close()


if __name__ == "__main__":
    main()
