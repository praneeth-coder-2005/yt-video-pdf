#!/usr/bin/env python3
"""CLI entrypoint for analyzing a YouTube video and generating a complete study guide PDF."""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

from analyzer import analyze_video
from config import append_history, load_settings
from fetcher import fetch_video_bundle, format_timestamp
from pdf_builder import build_pdf


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Analyze an entire YouTube video and export every topic clearly into a PDF."
    )
    parser.add_argument("url", help="YouTube video URL or 11-character video ID")
    parser.add_argument(
        "--mode",
        choices=["auto", "gemini-video", "gemini-transcript", "openai-transcript", "local"],
        default=None,
        help="Analysis backend (default: value from settings or 'auto')",
    )
    parser.add_argument("--language", default=None, help="Output language (e.g. English, Hindi, Telugu)")
    parser.add_argument(
        "--detail",
        choices=["exhaustive", "balanced", "concise"],
        default=None,
        help="Note depth level",
    )
    parser.add_argument(
        "--no-transcript",
        action="store_true",
        help="Exclude the complete timestamped transcript appendix from the PDF",
    )
    parser.add_argument(
        "--no-downloads-copy",
        action="store_true",
        help="Do not copy the generated PDF to /storage/emulated/0/Download",
    )
    parser.add_argument("--pdf-out", default=None, help="Custom output PDF file path")
    args = parser.parse_args()

    settings = load_settings()
    started = time.time()

    def progress(msg: str, pct: int) -> None:
        print(f"[{pct:3d}%] {msg}", flush=True)

    try:
        bundle = fetch_video_bundle(
            args.url,
            target_language=args.language or settings["target_language"],
            progress_cb=progress,
        )
        print(
            f"      Video: {bundle.title} | {bundle.channel} | "
            f"{format_timestamp(bundle.duration)} | {len(bundle.transcript)} transcript lines",
            flush=True,
        )

        analysis = analyze_video(
            bundle=bundle,
            settings=settings,
            requested_mode=args.mode,
            target_language=args.language,
            detail_level=args.detail,
            progress_cb=progress,
        )

        progress("Building publication-quality PDF...", 88)
        include_transcript = (not args.no_transcript) and bool(settings.get("include_transcript", True))
        if args.no_transcript:
            include_transcript = False
        save_dl = (not args.no_downloads_copy) and bool(settings.get("save_to_downloads", True))

        pdf_info = build_pdf(
            bundle=bundle,
            analysis=analysis,
            include_transcript=include_transcript,
            save_to_downloads=save_dl,
            output_path=Path(args.pdf_out) if args.pdf_out else None,
        )

        elapsed = round(time.time() - started, 1)
        append_history(
            {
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
                "downloads_path": pdf_info["downloads_path"],
                "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            }
        )

        progress("Done!", 100)
        print(f"\nPDF generated in {elapsed}s:")
        print(f"  File:   {pdf_info['path']}")
        print(f"  Pages:  {pdf_info['pages']} ({pdf_info['size_bytes'] / 1024:.1f} KB)")
        print(f"  Topics: {len(analysis.get('topics') or [])} | Mode: {analysis['analysis_mode']}")
        if pdf_info["downloads_path"]:
            print(f"  Saved to Downloads: {pdf_info['downloads_path']}")
        return 0
    except Exception as exc:
        print(f"\nError: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
