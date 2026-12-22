"""Publication-quality PDF generator for analyzed YouTube videos using fpdf2."""

from __future__ import annotations

import os
import re
import struct
import warnings
from datetime import datetime
from pathlib import Path
from typing import Any

# Suppress expected warning when Pillow is absent; we embed baseline JPEGs directly.
warnings.filterwarnings("ignore", message=".*Pillow could not be imported.*")

from fpdf import FPDF
from fpdf.image_datastructures import RasterImageInfo

from config import ANDROID_DOWNLOAD_DIR, OUTPUT_DIR, can_write_android_downloads, ensure_dirs
from fetcher import VideoBundle, format_timestamp, timestamp_url

# System font candidates on Android AGY (with built-in Helvetica/Courier fallback)
FONT_CANDIDATES = {
    "display": [
        "/system/fonts/BarlowSemiCondensed-Bold.ttf",
        "/system/fonts/DroidSansBoldBBK.ttf",
        "/system/fonts/RobotoStatic-Regular.ttf",
    ],
    "display_semi": [
        "/system/fonts/BarlowSemiCondensed-SemiBold.ttf",
        "/system/fonts/DroidSansMediumBBK.ttf",
        "/system/fonts/RobotoStatic-Regular.ttf",
    ],
    "body": [
        "/system/fonts/RobotoStatic-Regular.ttf",
        "/system/fonts/Roboto-Regular.ttf",
    ],
    "italic": [
        "/system/fonts/BarlowSemiCondensed-Italic.ttf",
        "/system/fonts/RobotoStatic-Regular.ttf",
    ],
    "mono": [
        "/system/fonts/DroidSansMono.ttf",
        "/system/fonts/CutiveMono.ttf",
    ],
}

# Editorial Indigo + Slate Palette
C_INDIGO = (30, 58, 138)       # #1E3A8A
C_INDIGO_MID = (37, 99, 235)   # #2563EB
C_INDIGO_LIGHT = (239, 246, 255)  # #EFF6FF
C_CRIMSON = (220, 38, 38)      # #DC2626
C_MINT_BG = (236, 253, 245)    # #ECFDF5
C_MINT = (5, 150, 105)         # #059669
C_AMBER_BG = (255, 251, 235)   # #FFFBEB
C_AMBER = (217, 119, 6)        # #D97706
C_SLATE_BG = (241, 245, 249)   # #F1F5F9
C_SLATE_DARK = (15, 23, 42)    # #0F172A
C_CODE_TEXT = (226, 232, 240)  # #E2E8F0
C_TEXT = (30, 41, 59)          # #1E293B
C_MUTED = (100, 116, 139)      # #64748B
C_BORDER = (203, 213, 225)     # #CBD5E1
C_WHITE = (255, 255, 255)
C_ZEBRA = (248, 250, 252)      # #F8FAFC

GLYPH_REPLACEMENTS = {
    "→": "->",
    "←": "<-",
    "↔": "<->",
    "⇒": "=>",
    "⇐": "<=",
    "≤": "<=",
    "≥": ">=",
    "≠": "!=",
    "≈": "~=",
    "×": "x",
    "÷": "/",
    "−": "-",
    "–": "-",
    "—": " - ",
    "•": "-",
    "◦": "-",
    "▪": "-",
    "▸": ">",
    "►": ">",
    "✓": "[x]",
    "✔": "[x]",
    "✗": "[ ]",
    "✘": "[ ]",
    "★": "*",
    "☆": "*",
    "…": "...",
    "\u00a0": " ",
    "\u200b": "",
    "\u200c": "",
    "\u200d": "",
    "\ufeff": "",
}

EMOJI_RE = re.compile(
    "["
    "\U0001F000-\U0001FFFF"
    "\U00002600-\U000027BF"
    "\U0001F900-\U0001F9FF"
    "]+",
    flags=re.UNICODE,
)


def _find_font(kind: str) -> str | None:
    for path in FONT_CANDIDATES.get(kind, []):
        if os.path.isfile(path):
            return path
    return None


def _parse_jpeg_header(data: bytes) -> tuple[int, int, int] | None:
    """Extract (width, height, components) from a JPEG byte stream without Pillow."""
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        return None
    pos = 2
    n = len(data)
    while pos < n:
        if data[pos] != 0xFF:
            pos += 1
            continue
        while pos < n and data[pos] == 0xFF:
            pos += 1
        if pos >= n:
            break
        marker = data[pos]
        pos += 1
        if marker in (0xD8, 0xD9) or (0xD0 <= marker <= 0xD7) or marker == 0x01:
            continue
        if pos + 2 > n:
            break
        seg_len = struct.unpack(">H", data[pos : pos + 2])[0]
        if seg_len < 2 or pos + seg_len > n:
            break
        # Baseline / Extended / Progressive SOF markers
        if marker in (0xC0, 0xC1, 0xC2):
            if pos + 7 <= n:
                _precision, height, width, comps = struct.unpack(">BHHB", data[pos + 2 : pos + 8])
                if width > 0 and height > 0 and comps in (1, 3, 4):
                    return width, height, comps
            return None
        pos += seg_len
    return None


def _clean_pdf_text(text: str, unicode_mode: bool = True) -> str:
    if not text:
        return ""
    out = str(text)
    out = EMOJI_RE.sub("", out)
    for src, dst in GLYPH_REPLACEMENTS.items():
        if src in out:
            out = out.replace(src, dst)
    out = out.replace("\r\n", "\n").replace("\r", "\n")
    # Strip control characters except newline/tab
    out = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", out)
    if not unicode_mode:
        out = (
            out.replace("“", '"')
            .replace("”", '"')
            .replace("‘", "'")
            .replace("’", "'")
            .replace("₹", "Rs. ")
        )
        out = out.encode("latin-1", "replace").decode("latin-1")
    return out


def _strip_md(text: str) -> str:
    """Clean simple markdown markers for crisp PDF body text."""
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    text = re.sub(r"__(.+?)__", r"\1", text)
    text = re.sub(r"`([^`]+)`", r"\1", text)
    return text


def _safe_filename(title: str, video_id: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9]+", "_", (title or "video").strip()).strip("_")
    if not slug:
        slug = "youtube_video"
    slug = slug[:56].rstrip("_")
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    return f"{slug}_{video_id}_{stamp}.pdf"


class StudyGuidePDF(FPDF):
    """Custom FPDF subclass with running header/footer, theme fonts, and direct JPEG embedding."""

    def __init__(self, doc_title: str, channel: str, video_url: str) -> None:
        super().__init__(orientation="P", unit="mm", format="A4")
        self.doc_title = doc_title
        self.channel = channel
        self.video_url = video_url
        self.unicode_mode = False
        self.show_chrome = False
        self.set_margins(left=16, top=18, right=16)
        self.set_auto_page_break(auto=True, margin=18)
        self.alias_nb_pages()
        self._load_fonts()

    def _load_fonts(self) -> None:
        display = _find_font("display")
        semi = _find_font("display_semi")
        body = _find_font("body")
        italic = _find_font("italic")
        mono = _find_font("mono")

        if body and display:
            try:
                self.add_font("Body", "", body)
                self.add_font("Body", "B", semi or display)
                self.add_font("Body", "I", italic or body)
                self.add_font("Display", "", display)
                self.add_font("Display", "B", display)
                self.add_font("Mono", "", mono or body)
                self.unicode_mode = True
                return
            except Exception:
                pass

        self.unicode_mode = False

    def fname(self, role: str) -> str:
        if not self.unicode_mode:
            return "Courier" if role == "Mono" else "Helvetica"
        return role

    def txt(self, value: str) -> str:
        return _clean_pdf_text(_strip_md(value), self.unicode_mode)

    def txt_raw(self, value: str) -> str:
        return _clean_pdf_text(value, self.unicode_mode)

    def content_width(self) -> float:
        return self.w - self.l_margin - self.r_margin

    def header(self) -> None:
        if not self.show_chrome or self.page_no() == 1:
            return
        self.set_y(8)
        self.set_font(self.fname("Body"), "B", 7.5)
        self.set_text_color(*C_MUTED)
        short_title = self.txt(self.doc_title)
        if len(short_title) > 78:
            short_title = short_title[:75] + "..."
        self.cell(self.content_width() * 0.72, 4.5, short_title, align="L")
        self.set_font(self.fname("Body"), "", 7.5)
        self.cell(self.content_width() * 0.28, 4.5, "VIDEO STUDY GUIDE", align="R")
        self.set_draw_color(*C_BORDER)
        self.set_line_width(0.25)
        self.line(self.l_margin, 13.5, self.w - self.r_margin, 13.5)
        self.set_y(18)

    def footer(self) -> None:
        if not self.show_chrome or self.page_no() == 1:
            return
        self.set_y(-12.5)
        self.set_draw_color(*C_BORDER)
        self.set_line_width(0.2)
        self.line(self.l_margin, self.get_y(), self.w - self.r_margin, self.get_y())
        self.ln(1.8)
        self.set_font(self.fname("Body"), "", 7.5)
        self.set_text_color(*C_MUTED)
        ch = self.txt(self.channel)[:50]
        self.cell(self.content_width() * 0.65, 5, ch, align="L", link=self.video_url)
        self.cell(self.content_width() * 0.35, 5, f"Page {self.page_no()} of {{nb}}", align="R")

    def embed_jpeg_direct(self, path: str, x: float, y: float, max_w: float, max_h: float) -> float:
        """Embed a baseline/progressive JPEG directly as a PDF XObject without requiring Pillow.

        Returns rendered height in mm, or 0.0 if embedding failed.
        """
        if not path or not os.path.isfile(path):
            return 0.0
        try:
            data = Path(path).read_bytes()
            parsed = _parse_jpeg_header(data)
            if not parsed:
                return 0.0
            px_w, px_h, comps = parsed
            colspace = {1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK"}.get(comps)
            if not colspace:
                return 0.0

            aspect = px_w / float(px_h)
            w = max_w
            h = w / aspect
            if h > max_h:
                h = max_h
                w = h * aspect

            # Center horizontally inside [x, x + max_w]
            draw_x = x + (max_w - w) / 2.0
            cache_key = f"direct_jpg_{os.path.basename(path)}_{len(data)}"
            if cache_key in self.image_cache.images:
                info = self.image_cache.images[cache_key]
            else:
                info = RasterImageInfo(
                    i=len(self.image_cache.images) + 1,
                    data=data,
                    w=px_w,
                    h=px_h,
                    cs=colspace,
                    bpc=8,
                    dpn=comps,
                    f="DCTDecode",
                    inverted=False,
                    iccp=None,
                    dp=f"/ColorTransform 1" if comps == 3 else "",
                    usages=0,
                )
                self.image_cache.images[cache_key] = info

            # Draw subtle shadow/frame
            self.set_draw_color(*C_BORDER)
            self.set_line_width(0.4)
            self.rect(draw_x - 0.6, y - 0.6, w + 1.2, h + 1.2, style="D")

            # Use internal raster image placement
            self._render_image_info(info, draw_x, y, w, h)
            return h
        except Exception:
            return 0.0

    def _render_image_info(self, info: RasterImageInfo, x: float, y: float, w: float, h: float) -> None:
        y_pdf = (self.h - y - h) * self.k
        x_pdf = x * self.k
        w_pdf = w * self.k
        h_pdf = h * self.k
        self._out(f"q {w_pdf:.2f} 0 0 {h_pdf:.2f} {x_pdf:.2f} {y_pdf:.2f} cm /I{info['i']} Do Q")
        info["usages"] = int(info.get("usages", 0)) + 1


def _ensure_space(pdf: StudyGuidePDF, needed_mm: float) -> None:
    if pdf.get_y() + needed_mm > pdf.h - pdf.b_margin:
        pdf.add_page()


def _estimate_lines(pdf: StudyGuidePDF, text: str, width_mm: float) -> int:
    if not text:
        return 0
    total = 0
    usable = max(12.0, width_mm - 2.0)
    for para in text.split("\n"):
        if not para.strip():
            total += 1
            continue
        words = para.split(" ")
        line = ""
        count = 1
        for word in words:
            cand = f"{line} {word}".strip()
            if pdf.get_string_width(cand) <= usable:
                line = cand
            else:
                count += 1
                line = word
        total += count
    return max(1, total)


def _draw_callout(
    pdf: StudyGuidePDF,
    title: str,
    body_text: str,
    bg_color: tuple[int, int, int],
    accent_color: tuple[int, int, int],
    font_size: float = 9.0,
) -> None:
    body = pdf.txt(body_text).strip()
    if not body:
        return
    cw = pdf.content_width()
    pad_x = 4.5
    inner_w = cw - pad_x * 2 - 2.0
    line_h = font_size * 0.50

    pdf.set_font(pdf.fname("Body"), "", font_size)
    est_h = 8.5 + _estimate_lines(pdf, body, inner_w) * line_h + 3.0
    # Split long callouts gracefully by rendering paragraph directly if taller than half a page
    if est_h > 110:
        _ensure_space(pdf, 20)
        pdf.set_font(pdf.fname("Body"), "B", 8.5)
        pdf.set_text_color(*accent_color)
        pdf.cell(cw, 5.5, pdf.txt(title.upper()), new_x="LMARGIN", new_y="NEXT")
        pdf.set_font(pdf.fname("Body"), "", font_size)
        pdf.set_text_color(*C_TEXT)
        pdf.multi_cell(cw, line_h, body)
        pdf.ln(3)
        return

    _ensure_space(pdf, est_h + 2)
    y0 = pdf.get_y()
    pdf.set_fill_color(*bg_color)
    pdf.set_draw_color(*bg_color)
    pdf.rect(pdf.l_margin, y0, cw, est_h, style="F")
    pdf.set_fill_color(*accent_color)
    pdf.rect(pdf.l_margin, y0, 1.8, est_h, style="F")

    pdf.set_xy(pdf.l_margin + pad_x + 1.0, y0 + 2.6)
    pdf.set_font(pdf.fname("Body"), "B", 7.8)
    pdf.set_text_color(*accent_color)
    pdf.cell(inner_w, 4.2, pdf.txt(title.upper()), new_x="LMARGIN", new_y="NEXT")

    pdf.set_x(pdf.l_margin + pad_x + 1.0)
    pdf.set_font(pdf.fname("Body"), "", font_size)
    pdf.set_text_color(*C_TEXT)
    pdf.multi_cell(inner_w, line_h, body)

    pdf.set_y(max(pdf.get_y() + 2.2, y0 + est_h) + 3.0)


def _draw_code_block(pdf: StudyGuidePDF, label: str, content: str) -> None:
    code = pdf.txt_raw(content).strip()
    if not code:
        return
    cw = pdf.content_width()
    inner_w = cw - 8.0
    font_size = 7.8
    line_h = 4.0

    pdf.set_font(pdf.fname("Mono"), "", font_size)
    # Soft-wrap overly long lines so nothing overflows box
    wrapped_lines: list[str] = []
    for raw_line in code.split("\n"):
        if not raw_line:
            wrapped_lines.append("")
            continue
        if pdf.get_string_width(raw_line) <= inner_w:
            wrapped_lines.append(raw_line)
        else:
            cur = ""
            for ch in raw_line:
                if pdf.get_string_width(cur + ch) <= inner_w:
                    cur += ch
                else:
                    wrapped_lines.append(cur)
                    cur = ch
            if cur:
                wrapped_lines.append(cur)

    # Chunk very tall code blocks across pages
    max_lines_per_box = 42
    for chunk_idx in range(0, len(wrapped_lines), max_lines_per_box):
        chunk = wrapped_lines[chunk_idx : chunk_idx + max_lines_per_box]
        box_h = 8.0 + len(chunk) * line_h + 3.5
        _ensure_space(pdf, min(box_h + 2, 120))
        y0 = pdf.get_y()
        pdf.set_fill_color(*C_SLATE_DARK)
        pdf.rect(pdf.l_margin, y0, cw, box_h, style="F")

        pdf.set_xy(pdf.l_margin + 4, y0 + 2.2)
        pdf.set_font(pdf.fname("Body"), "B", 7.2)
        pdf.set_text_color(148, 163, 184)
        hdr = pdf.txt(label.upper()) if chunk_idx == 0 else f"{pdf.txt(label.upper())} (CONT.)"
        pdf.cell(inner_w, 4.0, hdr, new_x="LMARGIN", new_y="NEXT")

        pdf.set_font(pdf.fname("Mono"), "", font_size)
        pdf.set_text_color(*C_CODE_TEXT)
        y_line = y0 + 7.2
        for line in chunk:
            pdf.set_xy(pdf.l_margin + 4, y_line)
            pdf.cell(inner_w, line_h, line)
            y_line += line_h
        pdf.set_y(y0 + box_h + 3.2)


def _draw_table(pdf: StudyGuidePDF, title: str, headers: list[str], rows: list[list[str]]) -> None:
    if not headers or not rows:
        return
    cw = pdf.content_width()
    num_cols = len(headers)
    col_w = cw / num_cols

    _ensure_space(pdf, 24)
    pdf.set_font(pdf.fname("Body"), "B", 8.8)
    pdf.set_text_color(*C_INDIGO)
    pdf.cell(cw, 5.5, pdf.txt(title), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(0.8)

    def render_row(cells: list[str], is_header: bool, fill_rgb: tuple[int, int, int]) -> None:
        font_sz = 8.0
        line_h = 4.2
        pdf.set_font(pdf.fname("Body"), "B" if is_header else "", font_sz)
        cleaned = [pdf.txt(c) for c in cells]
        while len(cleaned) < num_cols:
            cleaned.append("")
        max_lines = max(_estimate_lines(pdf, c, col_w - 3.5) for c in cleaned[:num_cols])
        row_h = max(7.0, max_lines * line_h + 3.2)

        if pdf.get_y() + row_h > pdf.h - pdf.b_margin:
            pdf.add_page()
            if not is_header:
                render_row(headers, True, C_INDIGO)
                pdf.set_font(pdf.fname("Body"), "", font_sz)

        y0 = pdf.get_y()
        pdf.set_fill_color(*fill_rgb)
        pdf.set_draw_color(*C_BORDER)
        pdf.set_line_width(0.2)
        for ci in range(num_cols):
            cx = pdf.l_margin + ci * col_w
            pdf.rect(cx, y0, col_w, row_h, style="DF")
            pdf.set_xy(cx + 1.8, y0 + 1.6)
            pdf.set_text_color(*(C_WHITE if is_header else C_TEXT))
            pdf.multi_cell(col_w - 3.6, line_h, cleaned[ci])
        pdf.set_y(y0 + row_h)

    render_row(headers, True, C_INDIGO)
    for r_idx, row in enumerate(rows):
        bg = C_WHITE if r_idx % 2 == 0 else C_ZEBRA
        render_row(row, False, bg)
    pdf.ln(3.5)


def _draw_bullet_list(pdf: StudyGuidePDF, items: list[str], bullet_color: tuple[int, int, int] = C_INDIGO_MID, font_size: float = 9.0) -> None:
    cw = pdf.content_width()
    line_h = font_size * 0.50
    for item in items:
        text = pdf.txt(item).strip()
        if not text:
            continue
        _ensure_space(pdf, 7.5)
        y0 = pdf.get_y()
        pdf.set_fill_color(*bullet_color)
        pdf.rect(pdf.l_margin + 1.8, y0 + 1.7, 1.5, 1.5, style="F")
        pdf.set_xy(pdf.l_margin + 5.6, y0)
        pdf.set_font(pdf.fname("Body"), "", font_size)
        pdf.set_text_color(*C_TEXT)
        pdf.multi_cell(cw - 5.6, line_h, text)
        pdf.ln(1.3)


def _draw_section_banner(pdf: StudyGuidePDF, eyebrow: str, title: str, badge_text: str = "", badge_url: str = "") -> None:
    _ensure_space(pdf, 24)
    cw = pdf.content_width()
    y0 = pdf.get_y()

    # Soft header bar with bold left accent
    pdf.set_fill_color(*C_SLATE_BG)
    pdf.rect(pdf.l_margin, y0, cw, 14.5, style="F")
    pdf.set_fill_color(*C_INDIGO)
    pdf.rect(pdf.l_margin, y0, 2.2, 14.5, style="F")

    pdf.set_xy(pdf.l_margin + 5.2, y0 + 1.8)
    pdf.set_font(pdf.fname("Body"), "B", 7.3)
    pdf.set_text_color(*C_INDIGO_MID)
    pdf.cell(cw * 0.6, 3.8, pdf.txt(eyebrow.upper()))

    if badge_text:
        pdf.set_font(pdf.fname("Mono"), "", 7.2)
        bw = max(24.0, pdf.get_string_width(badge_text) + 5.0)
        bx = pdf.l_margin + cw - bw - 3.0
        by = y0 + 2.0
        pdf.set_fill_color(*C_CRIMSON)
        pdf.rect(bx, by, bw, 5.2, style="F")
        pdf.set_xy(bx, by + 0.6)
        pdf.set_text_color(*C_WHITE)
        pdf.cell(bw, 4.0, badge_text, align="C", link=badge_url or None)

    pdf.set_xy(pdf.l_margin + 5.2, y0 + 6.0)
    pdf.set_font(pdf.fname("Display"), "B", 13.0)
    pdf.set_text_color(*C_SLATE_DARK)
    safe_title = pdf.txt(title)
    max_title_w = cw - 8.5
    if pdf.get_string_width(safe_title) > max_title_w:
        pdf.set_font(pdf.fname("Display"), "B", 10.8)
    pdf.multi_cell(max_title_w, 5.6, safe_title)

    pdf.set_y(max(pdf.get_y() + 2.2, y0 + 16.5))


def _render_document(
    bundle: VideoBundle,
    analysis: dict[str, Any],
    include_transcript: bool,
    toc_pages: dict[str, int] | None = None,
) -> tuple[StudyGuidePDF, dict[str, int]]:
    """Build the PDF document. When toc_pages is None, computes exact page numbers (pass 1)."""
    pdf = StudyGuidePDF(bundle.title, bundle.channel, bundle.url)
    cw = pdf.content_width()
    recorded_pages: dict[str, int] = {}
    toc_links: dict[str, int] = {}

    mode_labels = {
        "gemini-video": "AI MULTIMODAL (VIDEO + AUDIO)",
        "gemini-transcript": "AI DEEP ANALYSIS (GEMINI)",
        "openai-transcript": "AI DEEP ANALYSIS (OPENAI-COMPAT)",
        "local": "SMART LOCAL EXTRACTIVE ANALYSIS",
    }
    mode_label = mode_labels.get(analysis.get("analysis_mode", "local"), "VIDEO ANALYSIS")

    # =====================================================================
    # PAGE 1: COVER PAGE
    # =====================================================================
    pdf.show_chrome = False
    pdf.add_page()

    # Top Indigo Hero Band
    pdf.set_fill_color(*C_INDIGO)
    pdf.rect(0, 0, pdf.w, 34, style="F")
    pdf.set_fill_color(*C_CRIMSON)
    pdf.rect(0, 34, pdf.w, 1.5, style="F")

    pdf.set_xy(pdf.l_margin, 10)
    pdf.set_font(pdf.fname("Body"), "B", 8.5)
    pdf.set_text_color(191, 219, 254)
    pdf.cell(cw, 5, "COMPLETE YOUTUBE VIDEO STUDY GUIDE", new_x="LMARGIN", new_y="NEXT")

    pdf.set_x(pdf.l_margin)
    pdf.set_font(pdf.fname("Display"), "B", 16.5)
    pdf.set_text_color(*C_WHITE)
    pdf.cell(cw, 8.5, f"{mode_label}", new_x="LMARGIN", new_y="NEXT")

    pdf.set_y(42)

    # Thumbnail centered
    thumb_h = pdf.embed_jpeg_direct(bundle.thumbnail_path, pdf.l_margin, 42, cw, 68)
    if thumb_h > 0:
        pdf.set_y(42 + thumb_h + 7)
    else:
        pdf.set_y(45)

    # Main Video Title
    pdf.set_font(pdf.fname("Display"), "B", 20.5)
    pdf.set_text_color(*C_SLATE_DARK)
    pdf.multi_cell(cw, 8.5, pdf.txt(bundle.title), align="L")
    pdf.ln(3)

    # Channel + clickable URL pill
    pdf.set_font(pdf.fname("Body"), "B", 10.5)
    pdf.set_text_color(*C_INDIGO_MID)
    pdf.cell(cw, 5.5, pdf.txt(bundle.channel), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font(pdf.fname("Mono"), "", 8.0)
    pdf.set_text_color(*C_MUTED)
    pdf.cell(cw, 5.0, bundle.url, link=bundle.url, new_x="LMARGIN", new_y="NEXT")
    pdf.ln(4.5)

    # Metadata Grid (2x3)
    meta_items = [
        ("DURATION", format_timestamp(bundle.duration)),
        ("TOPICS COVERED", str(len(analysis.get("topics") or []))),
        ("UPLOAD DATE", bundle.upload_date or "Unknown"),
        ("VIEWS", f"{bundle.view_count:,}" if bundle.view_count else "N/A"),
        ("TRANSCRIPT", f"{len(bundle.transcript)} lines ({bundle.transcript_language or 'none'})" if bundle.transcript else "None (video mode)"),
        ("GENERATED ON", datetime.now().strftime("%Y-%m-%d %H:%M")),
    ]
    cell_w = cw / 3.0
    cell_h = 13.5
    grid_y = pdf.get_y()
    for idx, (label, value) in enumerate(meta_items):
        row = idx // 3
        col = idx % 3
        gx = pdf.l_margin + col * cell_w
        gy = grid_y + row * cell_h
        pdf.set_fill_color(*C_SLATE_BG)
        pdf.set_draw_color(*C_BORDER)
        pdf.set_line_width(0.2)
        pdf.rect(gx, gy, cell_w - 1.5, cell_h - 1.5, style="DF")
        pdf.set_xy(gx + 3, gy + 2.0)
        pdf.set_font(pdf.fname("Body"), "B", 6.8)
        pdf.set_text_color(*C_MUTED)
        pdf.cell(cell_w - 7.5, 3.2, label)
        pdf.set_xy(gx + 3, gy + 5.8)
        pdf.set_font(pdf.fname("Body"), "B", 8.8)
        pdf.set_text_color(*C_SLATE_DARK)
        pdf.cell(cell_w - 7.5, 4.5, pdf.txt(value)[:30])
    pdf.set_y(grid_y + cell_h * 2 + 4.5)

    # Executive Summary Box
    if analysis.get("overview"):
        _draw_callout(pdf, "Executive Summary", analysis["overview"], C_INDIGO_LIGHT, C_INDIGO_MID, font_size=9.2)

    if analysis.get("audience_and_prerequisites"):
        pdf.set_font(pdf.fname("Body"), "B", 8.0)
        pdf.set_text_color(*C_MUTED)
        pdf.cell(cw, 4.5, "WHO THIS GUIDE IS FOR", new_x="LMARGIN", new_y="NEXT")
        pdf.set_font(pdf.fname("Body"), "I", 8.8)
        pdf.set_text_color(*C_TEXT)
        pdf.multi_cell(cw, 4.6, pdf.txt(analysis["audience_and_prerequisites"]))
        pdf.ln(3)

    # Key warnings (e.g., local mode notice)
    for warn in (analysis.get("warnings") or [])[:2]:
        _draw_callout(pdf, "Analysis Note", warn, C_AMBER_BG, C_AMBER, font_size=7.8)

    # =====================================================================
    # PAGE 2: TABLE OF CONTENTS & HIGHLIGHTS
    # =====================================================================
    pdf.show_chrome = True
    pdf.add_page()
    pdf.set_font(pdf.fname("Display"), "B", 16.5)
    pdf.set_text_color(*C_INDIGO)
    pdf.cell(cw, 9, "TABLE OF CONTENTS", new_x="LMARGIN", new_y="NEXT")
    pdf.set_draw_color(*C_INDIGO)
    pdf.set_line_width(0.6)
    pdf.line(pdf.l_margin, pdf.get_y(), pdf.l_margin + 46, pdf.get_y())
    pdf.ln(5)

    topics = analysis.get("topics") or []
    toc_entries: list[tuple[str, str, str, str]] = []
    for t in topics:
        key = f"topic_{t['number']}"
        ts_label = f"{format_timestamp(t['start_time'])}"
        toc_entries.append((key, f"{t['number']:02d}. {t['title']}", ts_label, timestamp_url(bundle.video_id, t["start_time"])))
    if analysis.get("glossary"):
        toc_entries.append(("glossary", "Glossary & Key Terms", "", ""))
    if analysis.get("action_items") or analysis.get("cheat_sheet"):
        toc_entries.append(("cheatsheet", "Action Items & Quick Revision Cheat Sheet", "", ""))
    if analysis.get("review_questions"):
        toc_entries.append(("quiz", "Self-Check Review Questions", "", ""))
    if include_transcript and bundle.transcript:
        toc_entries.append(("transcript", "Appendix: Complete Timestamped Transcript", f"{len(bundle.transcript)} lines", ""))

    for key, label, ts_label, yt_link in toc_entries:
        toc_links[key] = pdf.add_link()
        _ensure_space(pdf, 8.0)
        y0 = pdf.get_y()
        page_num = (toc_pages or {}).get(key, 0)
        page_str = f"p. {page_num}" if page_num else ""

        ts_w = 24.0
        pg_w = 14.0
        title_w = cw - ts_w - pg_w - 2.0

        pdf.set_font(pdf.fname("Body"), "B" if not key.startswith("topic_") else "", 9.2)
        pdf.set_text_color(*(C_INDIGO if not key.startswith("topic_") else C_SLATE_DARK))
        short_lbl = pdf.txt(label)
        if len(short_lbl) > 74:
            short_lbl = short_lbl[:71] + "..."
        pdf.cell(title_w, 6.2, short_lbl, link=toc_links[key])

        pdf.set_font(pdf.fname("Mono"), "", 7.8)
        pdf.set_text_color(*C_CRIMSON if yt_link else C_MUTED)
        pdf.cell(ts_w, 6.2, ts_label, align="R", link=yt_link or None)

        pdf.set_font(pdf.fname("Body"), "B", 8.5)
        pdf.set_text_color(*C_MUTED)
        pdf.cell(pg_w, 6.2, page_str, align="R", link=toc_links[key], new_x="LMARGIN", new_y="NEXT")

        pdf.set_draw_color(226, 232, 240)
        pdf.set_line_width(0.15)
        pdf.line(pdf.l_margin, y0 + 6.3, pdf.w - pdf.r_margin, y0 + 6.3)
        pdf.ln(0.8)

    # Key Highlights on TOC page if space
    highlights = analysis.get("key_highlights") or []
    if highlights:
        pdf.ln(6)
        _ensure_space(pdf, 24)
        pdf.set_font(pdf.fname("Display"), "B", 13.0)
        pdf.set_text_color(*C_INDIGO)
        pdf.cell(cw, 7.5, "KEY HIGHLIGHTS AT A GLANCE", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(1.5)
        _draw_bullet_list(pdf, highlights, bullet_color=C_CRIMSON, font_size=8.8)

    # =====================================================================
    # TOPIC-BY-TOPIC DEEP DIVE
    # =====================================================================
    for t in topics:
        pdf.add_page()
        key = f"topic_{t['number']}"
        recorded_pages[key] = pdf.page_no()
        if key in toc_links:
            pdf.set_link(toc_links[key], page=pdf.page_no(), y=pdf.t_margin)

        ts_badge = f"{format_timestamp(t['start_time'])} - {format_timestamp(t['end_time'])}"
        yt_link = timestamp_url(bundle.video_id, t["start_time"])
        _draw_section_banner(
            pdf,
            eyebrow=f"Topic {t['number']:02d} of {len(topics):02d}",
            title=t["title"],
            badge_text=ts_badge,
            badge_url=yt_link,
        )

        # Clickable watch hint
        pdf.set_font(pdf.fname("Body"), "I", 7.6)
        pdf.set_text_color(*C_INDIGO_MID)
        pdf.cell(cw, 4.2, f"Watch this topic on YouTube: {yt_link}", link=yt_link, new_x="LMARGIN", new_y="NEXT")
        pdf.ln(2.2)

        if t.get("summary"):
            pdf.set_font(pdf.fname("Body"), "I", 9.6)
            pdf.set_text_color(51, 65, 85)
            pdf.multi_cell(cw, 5.0, pdf.txt(t["summary"]))
            pdf.ln(3.0)

        if t.get("detailed_explanation"):
            pdf.set_font(pdf.fname("Body"), "B", 8.2)
            pdf.set_text_color(*C_INDIGO)
            pdf.cell(cw, 5.0, "DETAILED EXPLANATION", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font(pdf.fname("Body"), "", 9.2)
            pdf.set_text_color(*C_TEXT)
            for para in str(t["detailed_explanation"]).split("\n\n"):
                cleaned = pdf.txt(para).strip()
                if not cleaned:
                    continue
                _ensure_space(pdf, 12)
                pdf.multi_cell(cw, 4.9, cleaned)
                pdf.ln(2.2)

        if t.get("key_points"):
            _ensure_space(pdf, 14)
            pdf.set_font(pdf.fname("Body"), "B", 8.2)
            pdf.set_text_color(*C_INDIGO)
            pdf.cell(cw, 5.2, "KEY POINTS", new_x="LMARGIN", new_y="NEXT")
            _draw_bullet_list(pdf, t["key_points"], bullet_color=C_INDIGO_MID, font_size=9.0)
            pdf.ln(1.5)

        for st in (t.get("subtopics") or []):
            _ensure_space(pdf, 18)
            st_ts = format_timestamp(st.get("timestamp", t["start_time"]))
            st_url = timestamp_url(bundle.video_id, st.get("timestamp", t["start_time"]))
            pdf.set_font(pdf.fname("Body"), "B", 10.0)
            pdf.set_text_color(*C_SLATE_DARK)
            pdf.cell(cw - 22, 5.5, pdf.txt(st.get("title", "")))
            pdf.set_font(pdf.fname("Mono"), "", 7.5)
            pdf.set_text_color(*C_CRIMSON)
            pdf.cell(22, 5.5, f"[{st_ts}]", align="R", link=st_url, new_x="LMARGIN", new_y="NEXT")
            if st.get("explanation"):
                pdf.set_font(pdf.fname("Body"), "", 9.0)
                pdf.set_text_color(*C_TEXT)
                pdf.multi_cell(cw, 4.7, pdf.txt(st["explanation"]))
                pdf.ln(1.5)
            if st.get("bullets"):
                _draw_bullet_list(pdf, st["bullets"], bullet_color=C_MUTED, font_size=8.6)
            pdf.ln(1.5)

        for ex in (t.get("examples") or []):
            _draw_callout(pdf, "Example / Illustration", ex, C_AMBER_BG, C_AMBER, font_size=8.7)

        for cf in (t.get("code_or_formulas") or []):
            _draw_code_block(pdf, cf.get("label", "Reference"), cf.get("content", ""))

        for tbl in (t.get("tables") or []):
            _draw_table(pdf, tbl.get("title", "Comparison"), tbl.get("headers", []), tbl.get("rows", []))

        if t.get("takeaway"):
            _draw_callout(pdf, "Key Takeaway", t["takeaway"], C_MINT_BG, C_MINT, font_size=9.0)

    # =====================================================================
    # GLOSSARY
    # =====================================================================
    glossary = analysis.get("glossary") or []
    if glossary:
        pdf.add_page()
        recorded_pages["glossary"] = pdf.page_no()
        if "glossary" in toc_links:
            pdf.set_link(toc_links["glossary"], page=pdf.page_no(), y=pdf.t_margin)
        _draw_section_banner(pdf, "Reference", "Glossary & Key Terms")

        for g in glossary:
            _ensure_space(pdf, 14)
            ts_val = g.get("timestamp", 0)
            yt_l = timestamp_url(bundle.video_id, ts_val)
            pdf.set_font(pdf.fname("Body"), "B", 9.6)
            pdf.set_text_color(*C_INDIGO)
            pdf.cell(cw - 24, 5.2, pdf.txt(g.get("term", "")))
            if ts_val:
                pdf.set_font(pdf.fname("Mono"), "", 7.5)
                pdf.set_text_color(*C_CRIMSON)
                pdf.cell(24, 5.2, f"[{format_timestamp(ts_val)}]", align="R", link=yt_l, new_x="LMARGIN", new_y="NEXT")
            else:
                pdf.ln(5.2)
            pdf.set_font(pdf.fname("Body"), "", 8.8)
            pdf.set_text_color(*C_TEXT)
            pdf.multi_cell(cw, 4.5, pdf.txt(g.get("definition", "")))
            pdf.set_draw_color(226, 232, 240)
            pdf.set_line_width(0.15)
            pdf.line(pdf.l_margin, pdf.get_y() + 1.5, pdf.w - pdf.r_margin, pdf.get_y() + 1.5)
            pdf.ln(3.2)

    # =====================================================================
    # ACTION ITEMS & CHEAT SHEET
    # =====================================================================
    action_items = analysis.get("action_items") or []
    cheat_sheet = analysis.get("cheat_sheet") or []
    if action_items or cheat_sheet:
        pdf.add_page()
        recorded_pages["cheatsheet"] = pdf.page_no()
        if "cheatsheet" in toc_links:
            pdf.set_link(toc_links["cheatsheet"], page=pdf.page_no(), y=pdf.t_margin)
        _draw_section_banner(pdf, "Quick Revision", "Action Items & Cheat Sheet")

        if action_items:
            pdf.set_font(pdf.fname("Body"), "B", 9.0)
            pdf.set_text_color(*C_INDIGO)
            pdf.cell(cw, 5.5, "ACTION ITEMS / NEXT STEPS", new_x="LMARGIN", new_y="NEXT")
            pdf.ln(1)
            _draw_bullet_list(pdf, action_items, bullet_color=C_MINT, font_size=9.0)
            pdf.ln(4)

        if cheat_sheet:
            pdf.set_font(pdf.fname("Body"), "B", 9.0)
            pdf.set_text_color(*C_INDIGO)
            pdf.cell(cw, 5.5, "RAPID REVISION CHEAT SHEET", new_x="LMARGIN", new_y="NEXT")
            pdf.ln(1)
            _draw_bullet_list(pdf, cheat_sheet, bullet_color=C_INDIGO_MID, font_size=8.9)

    # =====================================================================
    # SELF-CHECK REVIEW QUESTIONS
    # =====================================================================
    review_qs = analysis.get("review_questions") or []
    if review_qs:
        pdf.add_page()
        recorded_pages["quiz"] = pdf.page_no()
        if "quiz" in toc_links:
            pdf.set_link(toc_links["quiz"], page=pdf.page_no(), y=pdf.t_margin)
        _draw_section_banner(pdf, "Self-Test", "Review Questions & Answers")

        for idx, qa in enumerate(review_qs, start=1):
            _ensure_space(pdf, 20)
            pdf.set_font(pdf.fname("Body"), "B", 9.5)
            pdf.set_text_color(*C_SLATE_DARK)
            pdf.multi_cell(cw, 4.9, pdf.txt(f"Q{idx}. {qa.get('question', '')}"))
            pdf.ln(1.0)
            _draw_callout(pdf, "Answer", qa.get("answer", ""), C_INDIGO_LIGHT, C_INDIGO_MID, font_size=8.7)

    # =====================================================================
    # APPENDIX: COMPLETE TIMESTAMPED TRANSCRIPT
    # =====================================================================
    if include_transcript and bundle.transcript:
        pdf.add_page()
        recorded_pages["transcript"] = pdf.page_no()
        if "transcript" in toc_links:
            pdf.set_link(toc_links["transcript"], page=pdf.page_no(), y=pdf.t_margin)
        _draw_section_banner(
            pdf,
            "Appendix",
            "Complete Timestamped Transcript",
            badge_text=f"{len(bundle.transcript)} lines",
        )

        # Group caption snippets into clean ~25s readable lines
        ts_col_w = 19.0
        txt_col_w = cw - ts_col_w - 2.0
        bucket_start = -1.0
        bucket_parts: list[str] = []

        def flush_line() -> None:
            nonlocal bucket_start, bucket_parts
            if not bucket_parts:
                return
            text = pdf.txt(" ".join(bucket_parts))
            _ensure_space(pdf, 6.0)
            y0 = pdf.get_y()
            yt_l = timestamp_url(bundle.video_id, bucket_start)
            pdf.set_font(pdf.fname("Mono"), "", 7.3)
            pdf.set_text_color(*C_CRIMSON)
            pdf.cell(ts_col_w, 4.0, f"[{format_timestamp(bucket_start)}]", link=yt_l)
            pdf.set_xy(pdf.l_margin + ts_col_w + 2.0, y0)
            pdf.set_font(pdf.fname("Body"), "", 8.0)
            pdf.set_text_color(*C_TEXT)
            pdf.multi_cell(txt_col_w, 4.0, text)
            pdf.ln(1.0)
            bucket_parts = []

        for seg in bundle.transcript:
            if not seg.text:
                continue
            if bucket_start < 0:
                bucket_start = seg.start
            elif seg.start - bucket_start >= 25.0 or sum(len(x) for x in bucket_parts) >= 240:
                flush_line()
                bucket_start = seg.start
            bucket_parts.append(seg.text)
        flush_line()

    return pdf, recorded_pages


def build_pdf(
    bundle: VideoBundle,
    analysis: dict[str, Any],
    include_transcript: bool = True,
    save_to_downloads: bool = True,
    output_path: str | Path | None = None,
) -> dict[str, Any]:
    """Generate the PDF using two-pass rendering so TOC page numbers are exact."""
    ensure_dirs()
    # Pass 1: calculate exact page numbers for every section
    _, page_map = _render_document(bundle, analysis, include_transcript, toc_pages=None)
    # Pass 2: render final PDF with accurate TOC page numbers & internal links
    final_pdf, _ = _render_document(bundle, analysis, include_transcript, toc_pages=page_map)

    if output_path:
        dest = Path(output_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        filename = dest.name
    else:
        filename = _safe_filename(bundle.title, bundle.video_id)
        dest = OUTPUT_DIR / filename

    final_pdf.output(str(dest))
    size_bytes = dest.stat().st_size

    downloads_copy = ""
    if save_to_downloads and can_write_android_downloads():
        try:
            dl_dest = ANDROID_DOWNLOAD_DIR / filename
            dl_dest.write_bytes(dest.read_bytes())
            downloads_copy = str(dl_dest)
        except OSError:
            downloads_copy = ""

    return {
        "filename": filename,
        "path": str(dest),
        "downloads_path": downloads_copy,
        "size_bytes": size_bytes,
        "pages": final_pdf.page_no(),
    }
