"""Configuration and local settings management for YT Video Analyzer to PDF."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

APP_ROOT = Path(__file__).resolve().parent
DATA_DIR = APP_ROOT / "data"
OUTPUT_DIR = DATA_DIR / "pdfs"
THUMB_DIR = DATA_DIR / "thumbs"
SETTINGS_PATH = DATA_DIR / "settings.json"
HISTORY_PATH = DATA_DIR / "history.json"

ANDROID_DOWNLOAD_DIR = Path("/storage/emulated/0/Download")

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8000

DEFAULT_SETTINGS: dict[str, Any] = {
    "mode": "auto",  # auto | gemini-video | gemini-transcript | openai-transcript | local
    "gemini_api_key": "",
    "gemini_model": "gemini-3.5-flash-lite",
    "openai_api_key": "",
    "openai_base_url": "https://api.openai.com/v1",
    "openai_model": "gpt-4o-mini",
    "target_language": "English",
    "detail_level": "exhaustive",  # exhaustive | balanced | concise
    "include_transcript": True,
    "save_to_downloads": True,
}


def ensure_dirs() -> None:
    """Create runtime data directories if they do not exist."""
    for path in (DATA_DIR, OUTPUT_DIR, THUMB_DIR):
        path.mkdir(parents=True, exist_ok=True)


def can_write_android_downloads() -> bool:
    """Return True if Android shared Download folder is present and writable."""
    try:
        return ANDROID_DOWNLOAD_DIR.is_dir() and os.access(ANDROID_DOWNLOAD_DIR, os.W_OK)
    except OSError:
        return False


def load_settings() -> dict[str, Any]:
    """Load persisted settings merged with defaults and environment variables."""
    ensure_dirs()
    settings = dict(DEFAULT_SETTINGS)
    if SETTINGS_PATH.is_file():
        try:
            stored = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(stored, dict):
                for key, value in stored.items():
                    if key in DEFAULT_SETTINGS:
                        settings[key] = value
        except (OSError, json.JSONDecodeError):
            pass

    # Environment variables act as fallbacks when settings field is blank
    if not settings.get("gemini_api_key"):
        settings["gemini_api_key"] = os.environ.get("GEMINI_API_KEY", "").strip()
    if not settings.get("openai_api_key"):
        settings["openai_api_key"] = os.environ.get("OPENAI_API_KEY", "").strip()
    if os.environ.get("OPENAI_BASE_URL") and settings.get("openai_base_url") == DEFAULT_SETTINGS["openai_base_url"]:
        settings["openai_base_url"] = os.environ["OPENAI_BASE_URL"].strip()

    return settings


def save_settings(updates: dict[str, Any]) -> dict[str, Any]:
    """Persist allowed settings updates to disk and return the merged settings."""
    ensure_dirs()
    current = {}
    if SETTINGS_PATH.is_file():
        try:
            stored = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(stored, dict):
                current = stored
        except (OSError, json.JSONDecodeError):
            current = {}

    for key, value in updates.items():
        if key not in DEFAULT_SETTINGS:
            continue
        # Keep existing key when masked placeholder is sent back unchanged
        if key in ("gemini_api_key", "openai_api_key") and isinstance(value, str) and value.startswith("••"):
            continue
        current[key] = value

    SETTINGS_PATH.write_text(json.dumps(current, indent=2), encoding="utf-8")
    try:
        os.chmod(SETTINGS_PATH, 0o600)
    except OSError:
        pass
    return load_settings()


def mask_secret(value: str) -> str:
    """Return a masked display string for an API key."""
    if not value:
        return ""
    if len(value) <= 8:
        return "••••••••"
    return "••••" + value[-4:]


def public_settings(settings: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return settings safe to expose to the web UI (API keys masked)."""
    cfg = settings if settings is not None else load_settings()
    return {
        "mode": cfg["mode"],
        "gemini_api_key_set": bool(cfg.get("gemini_api_key")),
        "gemini_api_key_masked": mask_secret(str(cfg.get("gemini_api_key", ""))),
        "gemini_model": cfg["gemini_model"],
        "openai_api_key_set": bool(cfg.get("openai_api_key")),
        "openai_api_key_masked": mask_secret(str(cfg.get("openai_api_key", ""))),
        "openai_base_url": cfg["openai_base_url"],
        "openai_model": cfg["openai_model"],
        "target_language": cfg["target_language"],
        "detail_level": cfg["detail_level"],
        "include_transcript": bool(cfg["include_transcript"]),
        "save_to_downloads": bool(cfg["save_to_downloads"]),
        "android_downloads_available": can_write_android_downloads(),
    }


def load_history() -> list[dict[str, Any]]:
    """Load generated PDF history sorted newest-first."""
    ensure_dirs()
    if not HISTORY_PATH.is_file():
        return []
    try:
        data = json.loads(HISTORY_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (OSError, json.JSONDecodeError):
        return []


def save_history(items: list[dict[str, Any]]) -> None:
    """Persist history list (capped to 100 entries)."""
    ensure_dirs()
    HISTORY_PATH.write_text(json.dumps(items[:100], indent=2), encoding="utf-8")


def append_history(entry: dict[str, Any]) -> None:
    """Prepend a newly generated PDF record to history."""
    items = load_history()
    items = [item for item in items if item.get("filename") != entry.get("filename")]
    items.insert(0, entry)
    save_history(items)
