# YT → PDF Studio

Analyze an **entire YouTube video** from `00:00` to the end and export every topic, explanation, key point, example, formula/code snippet, table, glossary, cheat sheet, review Q&A, and optional full timestamped transcript into a clean, publication-quality PDF with **clickable YouTube timestamps** and an exact two-pass Table of Contents.

## Features

- **Multiple Analysis Modes:**
  - `auto` — automatically picks the best available engine.
  - `local` — **works immediately with zero API key!** Uses chapter/timeline segmentation + TF-IDF extractive scoring + glossary extraction + full cleaned transcript.
  - `gemini-transcript` — deep AI study-guide generation using the full timestamped transcript (auto-chunks long lectures so nothing is skipped).
  - `gemini-video` — native multimodal YouTube URL analysis via Gemini (reads slides, diagrams, code on screen, and audio — works even when a video has **no captions**!).
  - `openai-transcript` — compatible with OpenAI, OpenRouter, Groq, DeepSeek, Ollama, etc.
- **Publication-Quality PDF (`fpdf2`):**
  - Cover page with embedded YouTube JPEG thumbnail (works even without Pillow), metadata grid, and Executive Summary.
  - Two-pass exact Table of Contents with clickable internal page links **and** clickable YouTube timestamp links (`https://youtu.be/ID?t=SEC`).
  - Topic-by-topic deep dive with styled headers, subtopics, callout boxes, dark monospace code/formula blocks, zebra-striped comparison tables, glossary, cheat sheet, self-check Q&A, and optional full transcript appendix.
- **Mobile-First Web UI + CLI:**
  - Web studio binds to `http://127.0.0.1:8000` (safe port).
  - Automatically saves a copy to `/storage/emulated/0/Download` on Android when enabled.

## Structure

- [config.py](file:///data/user/0/com.agy/files/.gemini/antigravity-app/scratch/yt-video-pdf/config.py) — paths, settings persistence, masked secrets, and PDF history.
- [fetcher.py](file:///data/user/0/com.agy/files/.gemini/antigravity-app/scratch/yt-video-pdf/fetcher.py) — YouTube metadata, chapters, JPEG thumbnail, and transcript extraction (`youtube-transcript-api` + `yt-dlp` fallback).
- [analyzer.py](file:///data/user/0/com.agy/files/.gemini/antigravity-app/scratch/yt-video-pdf/analyzer.py) — Gemini video/transcript, OpenAI-compatible chunked analysis, and offline TF-IDF extractive analyzer.
- [pdf_builder.py](file:///data/user/0/com.agy/files/.gemini/antigravity-app/scratch/yt-video-pdf/pdf_builder.py) — two-pass `fpdf2` PDF renderer with Android system TTF fonts and direct JPEG embedding.
- [server.py](file:///data/user/0/com.agy/files/.gemini/antigravity-app/scratch/yt-video-pdf/server.py) — zero-extra-dependency Python `ThreadingHTTPServer` backend.
- [analyze.py](file:///data/user/0/com.agy/files/.gemini/antigravity-app/scratch/yt-video-pdf/analyze.py) — command-line interface.
- [static/index.html](file:///data/user/0/com.agy/files/.gemini/antigravity-app/scratch/yt-video-pdf/static/index.html) — responsive single-page web UI.

## Quick Start

### 1. Launch Web UI
```bash
python server.py
```
Open `http://127.0.0.1:8000` in your browser, paste any YouTube URL, and tap **Analyze Entire Video & Generate PDF**.

### 2. CLI Usage
```bash
# Auto mode (uses Gemini if configured, else offline smart local analysis)
python analyze.py "https://www.youtube.com/watch?v=VIDEO_ID"

# Force local offline mode
python analyze.py "https://youtu.be/VIDEO_ID" --mode local --detail exhaustive

# Gemini multimodal visual+audio mode (requires GEMINI_API_KEY or Settings)
python analyze.py "https://youtu.be/VIDEO_ID" --mode gemini-video --language English

# Custom output path without full transcript appendix
python analyze.py "https://youtu.be/VIDEO_ID" --no-transcript --pdf-out my_notes.pdf
```

### 3. API Key Configuration (Optional)
Open the **Settings** tab in the Web UI (stored locally in `data/settings.json` with `0600` permissions), or set environment variables:
```bash
export GEMINI_API_KEY="your-key"
# or
export OPENAI_API_KEY="your-key"
export OPENAI_BASE_URL="https://api.openai.com/v1"
```

## GitHub Pages (Always-On Static Web App)

The [docs/](file:///data/user/0/com.agy/files/.gemini/antigravity-app/scratch/yt-video-pdf/docs) folder contains a **100% client-side** version ready for GitHub Pages (plus [.github/workflows/pages.yml](file:///data/user/0/com.agy/files/.gemini/antigravity-app/scratch/yt-video-pdf/.github/workflows/pages.yml) for auto-deploy on push to `main`):

- **Gemini AI · Direct Video + Audio:** Paste any YouTube URL + add your free Gemini API key in Settings (stored only in your browser's `localStorage`). Gemini watches the entire video natively — no backend needed, works even with no captions!
- **Gemini AI · Transcript / Captions:** Paste captions or upload `.srt` / `.vtt` / `.txt` (auto-chunks long lectures).
- **Offline Browser · Transcript (No Key):** Paste captions or upload `.srt` / `.vtt` / `.txt` for zero-API-key TF-IDF topic analysis right in the browser.
- Generates a downloadable two-pass PDF via `jsPDF` + `jspdf-autotable` with cover thumbnail, clickable YouTube timestamps, code blocks, comparison tables, glossary, cheat sheet, Q&A, plus an in-page reader and Markdown export.

### Deploy to GitHub Pages
1. Create a new repository on GitHub (e.g. `yt-video-pdf`).
2. Push this project to `main`:
   ```bash
   git remote add origin https://github.com/YOUR_USERNAME/yt-video-pdf.git
   git push -u origin main
   ```
3. In your GitHub repo go to **Settings → Pages → Source** and choose **GitHub Actions** (or **Deploy from a branch → `main` / `/docs`**).
4. Your live app will be available at `https://YOUR_USERNAME.github.io/yt-video-pdf/`.

## Local Python Dependencies
Installed via `pip` (only needed for the optional Python CLI/server):
- `yt-dlp`
- `youtube-transcript-api`
- `fpdf2` (with `--no-deps`)
- `fonttools`
- `defusedxml`
- `charset-normalizer`

