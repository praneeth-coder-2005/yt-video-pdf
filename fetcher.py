"""YouTube metadata, chapters, thumbnail, and full timestamped transcript fetcher."""

from __future__ import annotations

import html
import json
import re
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from config import THUMB_DIR, ensure_dirs

ProgressCallback = Callable[[str, int], None]

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
CHAPTER_LINE_RE = re.compile(
    r"^\s*(?:\[|\()?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\]|\))?\s*[-–—:|•]?\s*(.+?)\s*$"
)
VTT_TIME_RE = re.compile(
    r"(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})"
)
TAG_RE = re.compile(r"<[^>]+>")

LANG_NAME_TO_CODE = {
    "english": "en",
    "hindi": "hi",
    "telugu": "te",
    "tamil": "ta",
    "kannada": "kn",
    "malayalam": "ml",
    "spanish": "es",
    "french": "fr",
    "german": "de",
    "portuguese": "pt",
    "japanese": "ja",
    "korean": "ko",
    "chinese": "zh",
    "arabic": "ar",
    "russian": "ru",
    "italian": "it",
    "indonesian": "id",
}


@dataclass
class TranscriptSegment:
    start: float
    duration: float
    text: str


@dataclass
class Chapter:
    title: str
    start_time: float
    end_time: float


@dataclass
class VideoBundle:
    video_id: str
    url: str
    title: str
    channel: str
    duration: float
    upload_date: str = ""
    view_count: int = 0
    description: str = ""
    thumbnail_path: str = ""
    thumbnail_url: str = ""
    chapters: list[Chapter] = field(default_factory=list)
    transcript: list[TranscriptSegment] = field(default_factory=list)
    transcript_language: str = ""
    transcript_source: str = ""
    transcript_is_generated: bool = False
    transcript_error: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "video_id": self.video_id,
            "url": self.url,
            "title": self.title,
            "channel": self.channel,
            "duration": self.duration,
            "duration_formatted": format_timestamp(self.duration),
            "upload_date": self.upload_date,
            "view_count": self.view_count,
            "chapter_count": len(self.chapters),
            "segment_count": len(self.transcript),
            "transcript_language": self.transcript_language,
            "transcript_source": self.transcript_source,
            "has_transcript": bool(self.transcript),
            "transcript_error": self.transcript_error,
        }


def extract_video_id(raw_url: str) -> str:
    """Extract an 11-character YouTube video ID from common URL formats."""
    value = (raw_url or "").strip()
    if not value:
        raise ValueError("Please enter a YouTube video URL.")

    if VIDEO_ID_RE.match(value):
        return value

    if not re.match(r"^https?://", value, re.IGNORECASE):
        value = "https://" + value

    parsed = urllib.parse.urlparse(value)
    host = parsed.netloc.lower().replace("www.", "").replace("m.", "")
    path_parts = [p for p in parsed.path.split("/") if p]

    candidate = ""
    if host == "youtu.be" and path_parts:
        candidate = path_parts[0]
    elif host in ("youtube.com", "music.youtube.com", "youtube-nocookie.com"):
        qs = urllib.parse.parse_qs(parsed.query)
        if "v" in qs and qs["v"]:
            candidate = qs["v"][0]
        elif len(path_parts) >= 2 and path_parts[0] in ("shorts", "embed", "live", "v"):
            candidate = path_parts[1]

    candidate = candidate.strip()
    if VIDEO_ID_RE.match(candidate):
        return candidate

    raise ValueError("Could not find a valid YouTube video ID in that URL.")


def canonical_url(video_id: str) -> str:
    return f"https://www.youtube.com/watch?v={video_id}"


def timestamp_url(video_id: str, seconds: float) -> str:
    sec = max(0, int(seconds))
    return f"https://youtu.be/{video_id}?t={sec}"


def format_timestamp(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    hours, rem = divmod(total, 3600)
    minutes, secs = divmod(rem, 60)
    if hours > 0:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def language_to_code(lang: str) -> str:
    cleaned = (lang or "en").strip().lower()
    if len(cleaned) in (2, 3) and cleaned.isalpha():
        return cleaned
    return LANG_NAME_TO_CODE.get(cleaned, "en")


def _clean_text(text: str) -> str:
    text = html.unescape(text or "")
    text = TAG_RE.sub("", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _parse_chapters_from_description(description: str, duration: float) -> list[Chapter]:
    raw_entries: list[tuple[float, str]] = []
    for line in (description or "").splitlines():
        match = CHAPTER_LINE_RE.match(line)
        if not match:
            continue
        hours = int(match.group(1) or 0)
        minutes = int(match.group(2))
        secs = int(match.group(3))
        if minutes >= 60 or secs >= 60:
            continue
        start = hours * 3600 + minutes * 60 + secs
        title = match.group(4).strip(" -–—:|•\t")
        if not title or len(title) > 140:
            continue
        if duration > 0 and start >= duration:
            continue
        raw_entries.append((float(start), title))

    if len(raw_entries) < 2:
        return []

    raw_entries.sort(key=lambda item: item[0])
    deduped: list[tuple[float, str]] = []
    for start, title in raw_entries:
        if deduped and abs(start - deduped[-1][0]) < 1.0:
            continue
        deduped.append((start, title))

    if len(deduped) < 2:
        return []

    chapters: list[Chapter] = []
    for idx, (start, title) in enumerate(deduped):
        end = deduped[idx + 1][0] if idx + 1 < len(deduped) else max(duration, start + 60.0)
        chapters.append(Chapter(title=title, start_time=start, end_time=end))
    return chapters


def _format_upload_date(raw: str) -> str:
    if raw and len(raw) == 8 and raw.isdigit():
        return f"{raw[0:4]}-{raw[4:6]}-{raw[6:8]}"
    return raw or ""


def _download_thumbnail(video_id: str, thumbnail_url: str) -> str:
    ensure_dirs()
    out_path = THUMB_DIR / f"{video_id}.jpg"
    candidates = [
        f"https://i.ytimg.com/vi/{video_id}/maxresdefault.jpg",
        f"https://i.ytimg.com/vi/{video_id}/sddefault.jpg",
        f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
        thumbnail_url,
    ]
    raw_bytes = b""
    for url in candidates:
        if not url:
            continue
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": "Mozilla/5.0 (Linux; Android 14)"}
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = resp.read()
                if len(data) > 2048 and (data[:2] == b"\xff\xd8" or url == thumbnail_url):
                    raw_bytes = data
                    break
        except Exception:
            continue

    if not raw_bytes:
        return ""

    if raw_bytes[:2] == b"\xff\xd8":
        out_path.write_bytes(raw_bytes)
        return str(out_path)

    try:
        import io
        from PIL import Image

        with Image.open(io.BytesIO(raw_bytes)) as img:
            rgb = img.convert("RGB")
            rgb.thumbnail((1280, 720))
            rgb.save(out_path, format="JPEG", quality=88)
        return str(out_path)
    except Exception:
        return ""


def _fetch_metadata_ytdlp(url: str) -> dict[str, Any]:
    import yt_dlp

    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "extract_flat": False,
        "noplaylist": True,
        "socket_timeout": 20,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=False)
        return info or {}


def _fetch_metadata_oembed(url: str) -> dict[str, Any]:
    oembed_url = (
        "https://www.youtube.com/oembed?url="
        + urllib.parse.quote(url, safe="")
        + "&format=json"
    )
    req = urllib.request.Request(
        oembed_url, headers={"User-Agent": "Mozilla/5.0 (Linux; Android 14)"}
    )
    with urllib.request.urlopen(req, timeout=12) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    return {
        "title": data.get("title", "YouTube Video"),
        "uploader": data.get("author_name", "Unknown Channel"),
        "thumbnail": data.get("thumbnail_url", ""),
    }


def _extract_snippet_fields(item: Any) -> TranscriptSegment | None:
    if isinstance(item, dict):
        text = _clean_text(str(item.get("text", "")))
        start = float(item.get("start", 0.0))
        duration = float(item.get("duration", 0.0))
    else:
        text = _clean_text(str(getattr(item, "text", "")))
        start = float(getattr(item, "start", 0.0))
        duration = float(getattr(item, "duration", 0.0))
    if not text:
        return None
    return TranscriptSegment(start=start, duration=duration, text=text)


def _fetch_transcript_yta(video_id: str, lang_code: str) -> tuple[list[TranscriptSegment], str, bool]:
    from youtube_transcript_api import YouTubeTranscriptApi

    # Support youtube-transcript-api >= 1.0 (instance API) and older < 1.0 (class method)
    if hasattr(YouTubeTranscriptApi, "list_transcripts"):
        transcript_list = YouTubeTranscriptApi.list_transcripts(video_id)
    else:
        api = YouTubeTranscriptApi()
        transcript_list = api.list(video_id)

    all_transcripts = list(transcript_list)
    if not all_transcripts:
        raise RuntimeError("No transcripts listed for this video.")

    preferred_codes = []
    for code in (lang_code, "en", "en-US", "en-GB"):
        if code and code not in preferred_codes:
            preferred_codes.append(code)

    chosen = None
    # 1. Manual captions in preferred language
    for code in preferred_codes:
        for tr in all_transcripts:
            if not getattr(tr, "is_generated", False) and str(tr.language_code).lower().startswith(code.lower()):
                chosen = tr
                break
        if chosen:
            break

    # 2. Auto-generated captions in preferred language
    if not chosen:
        for code in preferred_codes:
            for tr in all_transcripts:
                if getattr(tr, "is_generated", False) and str(tr.language_code).lower().startswith(code.lower()):
                    chosen = tr
                    break
            if chosen:
                break

    # 3. Any manual transcript, optionally translated
    if not chosen:
        manuals = [tr for tr in all_transcripts if not getattr(tr, "is_generated", False)]
        chosen = manuals[0] if manuals else all_transcripts[0]

    source_lang = str(getattr(chosen, "language", getattr(chosen, "language_code", "unknown")))
    is_generated = bool(getattr(chosen, "is_generated", False))

    raw = chosen.fetch()
    segments: list[TranscriptSegment] = []
    for item in raw:
        seg = _extract_snippet_fields(item)
        if seg:
            segments.append(seg)

    if not segments:
        raise RuntimeError("Transcript returned no text segments.")
    return segments, source_lang, is_generated


def _parse_json3_subtitles(raw_text: str) -> list[TranscriptSegment]:
    data = json.loads(raw_text)
    segments: list[TranscriptSegment] = []
    for ev in data.get("events", []):
        segs = ev.get("segs")
        if not segs:
            continue
        text = _clean_text("".join(s.get("utf8", "") for s in segs))
        if not text:
            continue
        start = float(ev.get("tStartMs", 0)) / 1000.0
        duration = float(ev.get("dDurationMs", 0)) / 1000.0
        segments.append(TranscriptSegment(start=start, duration=duration, text=text))
    return _dedupe_rolling_segments(segments)


def _parse_vtt_subtitles(raw_text: str) -> list[TranscriptSegment]:
    segments: list[TranscriptSegment] = []
    lines = raw_text.splitlines()
    idx = 0
    while idx < len(lines):
        match = VTT_TIME_RE.search(lines[idx])
        if not match:
            idx += 1
            continue
        sh = int(match.group(1) or 0)
        sm = int(match.group(2))
        ss = int(match.group(3))
        sms = int(match.group(4))
        eh = int(match.group(5) or 0)
        em = int(match.group(6))
        es = int(match.group(7))
        ems = int(match.group(8))
        start = sh * 3600 + sm * 60 + ss + sms / 1000.0
        end = eh * 3600 + em * 60 + es + ems / 1000.0

        idx += 1
        text_parts: list[str] = []
        while idx < len(lines) and lines[idx].strip():
            text_parts.append(lines[idx].strip())
            idx += 1
        text = _clean_text(" ".join(text_parts))
        if text:
            segments.append(TranscriptSegment(start=start, duration=max(0.1, end - start), text=text))
    return _dedupe_rolling_segments(segments)


def _dedupe_rolling_segments(segments: list[TranscriptSegment]) -> list[TranscriptSegment]:
    """Remove duplicated rolling captions commonly emitted in YouTube auto-VTT."""
    cleaned: list[TranscriptSegment] = []
    for seg in segments:
        if not seg.text:
            continue
        if cleaned:
            prev = cleaned[-1]
            if seg.text == prev.text:
                prev.duration = max(prev.duration, (seg.start + seg.duration) - prev.start)
                continue
            if seg.text.startswith(prev.text) and len(seg.text) > len(prev.text):
                prev.text = seg.text
                prev.duration = max(prev.duration, (seg.start + seg.duration) - prev.start)
                continue
            if prev.text.endswith(seg.text):
                continue
        cleaned.append(seg)
    return cleaned


def _fetch_transcript_ytdlp(info: dict[str, Any], lang_code: str) -> tuple[list[TranscriptSegment], str, bool]:
    subtitles = info.get("subtitles") or {}
    auto_subs = info.get("automatic_captions") or {}

    def pick_track(pool: dict[str, Any]) -> tuple[str, list[dict[str, Any]]] | None:
        if not pool:
            return None
        for code in (lang_code, "en", "en-US", "en-GB", "en-orig"):
            for key, tracks in pool.items():
                if key.lower() == code.lower() or key.lower().startswith(code.lower() + "-"):
                    if tracks:
                        return key, tracks
        for key, tracks in pool.items():
            if tracks:
                return key, tracks
        return None

    is_generated = False
    picked = pick_track(subtitles)
    if not picked:
        picked = pick_track(auto_subs)
        is_generated = True
    if not picked:
        raise RuntimeError("No subtitles or auto-captions found via yt-dlp.")

    chosen_lang, tracks = picked
    ordered = sorted(
        tracks,
        key=lambda t: {"json3": 0, "vtt": 1, "srv3": 2, "ttml": 3}.get(t.get("ext", ""), 9),
    )

    for track in ordered:
        sub_url = track.get("url")
        ext = track.get("ext", "")
        if not sub_url or ext not in ("json3", "vtt"):
            continue
        try:
            req = urllib.request.Request(
                sub_url, headers={"User-Agent": "Mozilla/5.0 (Linux; Android 14)"}
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                raw_text = resp.read().decode("utf-8", errors="replace")
            if ext == "json3":
                segments = _parse_json3_subtitles(raw_text)
            else:
                segments = _parse_vtt_subtitles(raw_text)
            if segments:
                return segments, chosen_lang, is_generated
        except Exception:
            continue

    raise RuntimeError("Could not download or parse subtitle track from yt-dlp.")


def fetch_video_bundle(
    raw_url: str,
    target_language: str = "English",
    progress_cb: ProgressCallback | None = None,
) -> VideoBundle:
    """Fetch complete video metadata, chapters, thumbnail, and transcript."""
    def emit(msg: str, pct: int) -> None:
        if progress_cb:
            progress_cb(msg, pct)

    video_id = extract_video_id(raw_url)
    url = canonical_url(video_id)
    lang_code = language_to_code(target_language)

    emit("Fetching video metadata & chapters...", 10)
    info: dict[str, Any] = {}
    try:
        info = _fetch_metadata_ytdlp(url)
    except Exception:
        try:
            info = _fetch_metadata_oembed(url)
        except Exception:
            info = {"title": f"YouTube Video ({video_id})", "uploader": "Unknown Channel"}

    title = str(info.get("title") or f"YouTube Video ({video_id})").strip()
    channel = str(info.get("uploader") or info.get("channel") or "Unknown Channel").strip()
    duration = float(info.get("duration") or 0.0)
    upload_date = _format_upload_date(str(info.get("upload_date") or ""))
    view_count = int(info.get("view_count") or 0)
    description = str(info.get("description") or "").strip()
    thumb_url = str(info.get("thumbnail") or "")

    # Extract chapters from yt-dlp or fallback to description timestamps
    chapters: list[Chapter] = []
    raw_chapters = info.get("chapters") or []
    for ch in raw_chapters:
        ch_title = str(ch.get("title") or "").strip()
        start = float(ch.get("start_time") or 0.0)
        end = float(ch.get("end_time") or duration or (start + 60.0))
        if ch_title:
            chapters.append(Chapter(title=ch_title, start_time=start, end_time=end))
    if not chapters and description:
        chapters = _parse_chapters_from_description(description, duration)

    emit("Downloading video thumbnail...", 18)
    thumbnail_path = _download_thumbnail(video_id, thumb_url)

    emit("Extracting full timestamped transcript...", 26)
    transcript: list[TranscriptSegment] = []
    transcript_lang = ""
    transcript_source = ""
    is_generated = False
    transcript_error = ""

    errors: list[str] = []
    try:
        transcript, transcript_lang, is_generated = _fetch_transcript_yta(video_id, lang_code)
        transcript_source = "youtube-transcript-api"
    except Exception as exc:
        errors.append(f"transcript-api: {exc}")

    if not transcript and info:
        try:
            transcript, transcript_lang, is_generated = _fetch_transcript_ytdlp(info, lang_code)
            transcript_source = "yt-dlp"
        except Exception as exc:
            errors.append(f"yt-dlp: {exc}")

    if not transcript:
        transcript_error = "; ".join(errors) if errors else "No captions available."

    # Fill missing duration from transcript end
    if duration <= 0 and transcript:
        duration = transcript[-1].start + max(transcript[-1].duration, 1.0)

    # Refresh description chapter end time if duration came from transcript
    if chapters and duration > 0 and chapters[-1].end_time < chapters[-1].start_time + 1:
        chapters[-1].end_time = duration

    return VideoBundle(
        video_id=video_id,
        url=url,
        title=title,
        channel=channel,
        duration=duration,
        upload_date=upload_date,
        view_count=view_count,
        description=description,
        thumbnail_path=thumbnail_path,
        thumbnail_url=thumb_url,
        chapters=chapters,
        transcript=transcript,
        transcript_language=transcript_lang,
        transcript_source=transcript_source,
        transcript_is_generated=is_generated,
        transcript_error=transcript_error,
    )
