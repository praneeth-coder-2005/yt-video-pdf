"""Full-video analysis engine supporting Gemini (video & transcript), OpenAI-compatible APIs, and local offline analysis."""

from __future__ import annotations

import json
import math
import re
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from typing import Any, Callable

from fetcher import TranscriptSegment, VideoBundle, format_timestamp

ProgressCallback = Callable[[str, int], None]

STOPWORDS = {
    "a", "an", "the", "and", "or", "but", "if", "then", "else", "when", "at", "by", "for",
    "with", "about", "against", "between", "into", "through", "during", "before", "after",
    "above", "below", "to", "from", "up", "down", "in", "out", "on", "off", "over", "under",
    "again", "further", "once", "here", "there", "where", "why", "how", "all", "any", "both",
    "each", "few", "more", "most", "other", "some", "such", "no", "nor", "not", "only", "own",
    "same", "so", "than", "too", "very", "s", "t", "can", "will", "just", "don", "should",
    "now", "is", "am", "are", "was", "were", "be", "been", "being", "have", "has", "had",
    "having", "do", "does", "did", "doing", "this", "that", "these", "those", "it", "its",
    "they", "them", "their", "we", "our", "you", "your", "he", "him", "his", "she", "her",
    "i", "me", "my", "mine", "what", "which", "who", "whom", "would", "could", "also",
    "really", "actually", "basically", "literally", "going", "gonna", "wanna", "like",
    "know", "mean", "well", "right", "okay", "yeah", "yes", "kind", "sort", "thing", "things",
    "get", "got", "make", "made", "take", "see", "look", "want", "need", "think", "say",
    "said", "one", "two", "let", "lets", "very", "much", "lot", "lots", "way", "still",
    "even", "back", "come", "goes", "went", "something", "anything", "everything", "nothing",
    "because", "maybe", "probably", "pretty", "quite", "here's", "that's", "it's", "you're",
    "we're", "they're", "i'm", "don't", "doesn't", "didn't", "won't", "can't", "isn't",
    "aren't", "wasn't", "weren't", "haven't", "hasn't", "hadn't", "i've", "we've", "you've",
    "i'll", "we'll", "you'll", "there's", "what's", "who's", "uh", "um", "ah", "oh", "hmm",
    "music", "applause", "laughter", "video", "subscribe", "channel", "guys", "everyone",
}

DETAIL_INSTRUCTIONS = {
    "exhaustive": (
        "Be EXHAUSTIVE and thorough like a textbook chapter + masterclass study guide. "
        "Do NOT skip ANY topic, subtopic, example, step, number, formula, command, code snippet, "
        "comparison, caveat, or explanation from the video. Cover every section from 00:00 to the end."
    ),
    "balanced": (
        "Be clear, complete, and well-structured. Cover every major topic and subtopic with "
        "solid explanations, concrete examples, formulas/code where present, and crisp takeaways."
    ),
    "concise": (
        "Be crisp, high-signal, and easy to scan while still covering every topic from start to finish."
    ),
}


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    """Parse a JSON object from LLM output, stripping markdown code fences if present."""
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    try:
        data = json.loads(text)
        if isinstance(data, dict):
            return data
    except json.JSONDecodeError:
        pass

    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        snippet = text[start : end + 1]
        try:
            data = json.loads(snippet)
            if isinstance(data, dict):
                return data
        except json.JSONDecodeError:
            pass
    raise ValueError("Model response did not contain valid JSON.")


def _http_post_json(url: str, payload: dict[str, Any], headers: dict[str, str], timeout: int = 180) -> dict[str, Any]:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")[:600]
        raise RuntimeError(f"API HTTP {exc.code}: {err_body}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Network error calling API: {exc.reason}") from exc


def _call_gemini(
    api_key: str,
    model: str,
    prompt: str,
    youtube_url: str | None = None,
    max_tokens: int = 16384,
    _retried: bool = False,
) -> str:
    model_name = (model or "gemini-3.5-flash-lite").strip()
    if not model_name.startswith("models/"):
        endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"
    else:
        endpoint = f"https://generativelanguage.googleapis.com/v1beta/{model_name}:generateContent"

    parts: list[dict[str, Any]] = []
    if youtube_url:
        parts.append({"file_data": {"file_uri": youtube_url}})
    parts.append({"text": prompt})

    payload = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": max_tokens,
            "responseMimeType": "application/json",
        },
    }
    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": api_key.strip(),
    }
    try:
        data = _http_post_json(endpoint, payload, headers=headers, timeout=240)
    except RuntimeError as exc:
        if "HTTP 404" in str(exc) and not _retried:
            match = re.search(r"use\s+(models/[A-Za-z0-9._-]+)", str(exc), re.I)
            if match:
                return _call_gemini(api_key, match.group(1), prompt, youtube_url, max_tokens, _retried=True)
        raise
    candidates = data.get("candidates") or []
    if not candidates:
        block = data.get("promptFeedback") or {}
        raise RuntimeError(f"Gemini returned no candidates. Details: {block}")
    content_parts = candidates[0].get("content", {}).get("parts", [])
    text = "".join(str(p.get("text", "")) for p in content_parts if isinstance(p, dict))
    if not text.strip():
        raise RuntimeError("Gemini returned empty text.")
    return text


def _call_openai_compat(
    api_key: str,
    base_url: str,
    model: str,
    prompt: str,
    system_prompt: str = "You are an expert educator and technical note-taker. Always respond with valid JSON only.",
    max_tokens: int = 8192,
) -> str:
    base = (base_url or "https://api.openai.com/v1").rstrip("/")
    endpoint = f"{base}/chat/completions"
    payload = {
        "model": (model or "gpt-4o-mini").strip(),
        "temperature": 0.2,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": prompt},
        ],
    }
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key.strip()}",
    }
    try:
        data = _http_post_json(endpoint, payload, headers=headers, timeout=240)
    except RuntimeError as exc:
        # Retry without response_format if a compatible endpoint rejects it
        if "response_format" in str(exc):
            payload.pop("response_format", None)
            data = _http_post_json(endpoint, payload, headers=headers, timeout=240)
        else:
            raise
    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError("OpenAI-compatible API returned no choices.")
    content = choices[0].get("message", {}).get("content", "")
    if not str(content).strip():
        raise RuntimeError("OpenAI-compatible API returned empty content.")
    return str(content)


def _format_transcript_block(segments: list[TranscriptSegment]) -> str:
    lines: list[str] = []
    bucket_start = -1.0
    bucket_texts: list[str] = []

    def flush() -> None:
        nonlocal bucket_start, bucket_texts
        if bucket_texts:
            lines.append(f"[{format_timestamp(bucket_start)}] {' '.join(bucket_texts)}")
            bucket_texts = []

    for seg in segments:
        if not seg.text:
            continue
        if bucket_start < 0:
            bucket_start = seg.start
        elif seg.start - bucket_start >= 18.0 and sum(len(t) for t in bucket_texts) >= 120:
            flush()
            bucket_start = seg.start
        bucket_texts.append(seg.text)
    flush()
    return "\n".join(lines)


def _chunk_transcript(segments: list[TranscriptSegment], max_chars: int = 20000) -> list[list[TranscriptSegment]]:
    chunks: list[list[TranscriptSegment]] = []
    current: list[TranscriptSegment] = []
    current_len = 0
    for seg in segments:
        seg_len = len(seg.text) + 12
        if current and current_len + seg_len > max_chars:
            chunks.append(current)
            current = []
            current_len = 0
        current.append(seg)
        current_len += seg_len
    if current:
        chunks.append(current)
    return chunks


def _format_chapters_hint(bundle: VideoBundle) -> str:
    if not bundle.chapters:
        return "None provided."
    return "\n".join(
        f"- [{format_timestamp(ch.start_time)} - {format_timestamp(ch.end_time)}] {ch.title}"
        for ch in bundle.chapters
    )


def _full_schema_instructions(target_language: str, detail_level: str) -> str:
    depth = DETAIL_INSTRUCTIONS.get(detail_level, DETAIL_INSTRUCTIONS["exhaustive"])
    return f"""Write ALL output in {target_language}.
{depth}

Return strictly ONE valid JSON object with this exact structure (no markdown commentary outside JSON):
{{
  "overview": "Comprehensive multi-sentence executive summary of the entire video.",
  "key_highlights": ["5 to 10 high-impact key takeaways covering the whole video"],
  "audience_and_prerequisites": "Who this video is for and any prerequisites mentioned.",
  "topics": [
    {{
      "number": 1,
      "title": "Clear descriptive topic title",
      "start_time": 0,
      "end_time": 300,
      "summary": "2-3 sentence summary of this topic.",
      "detailed_explanation": "Thorough multi-paragraph explanation (use \\n\\n between paragraphs). Explain the WHY, HOW, steps, nuances, and context completely.",
      "key_points": ["Specific concrete bullet points from this topic"],
      "subtopics": [
        {{
          "title": "Subtopic name",
          "timestamp": 120,
          "explanation": "Complete explanation of this subtopic.",
          "bullets": ["Supporting details, steps, rules, or facts"]
        }}
      ],
      "examples": ["Concrete examples, analogies, case studies, or demos given in this section"],
      "code_or_formulas": [
        {{"label": "Label (e.g. Formula / CLI Command / Code Snippet)", "content": "exact formula or code"}}
      ],
      "tables": [
        {{"title": "Table title", "headers": ["Col 1", "Col 2"], "rows": [["val 1", "val 2"]]}}
      ],
      "takeaway": "Crisp one-sentence bottom-line takeaway for this topic."
    }}
  ],
  "glossary": [
    {{"term": "Important term or acronym", "definition": "Clear accurate definition as used in the video", "timestamp": 120}}
  ],
  "action_items": ["Practical steps or recommendations a viewer should apply"],
  "cheat_sheet": ["Ultra-scannable rapid revision bullets capturing core facts/rules/numbers"],
  "review_questions": [
    {{"question": "Self-test question covering video material", "answer": "Clear concise answer"}}
  ]
}}

Rules:
- Use numeric seconds (integers) for start_time, end_time, and timestamp.
- Cover the ENTIRE video chronologically without skipping beginning, middle, or conclusion.
- Omit empty code_or_formulas/tables arrays if none exist in that section (just use []).
- Never hallucinate facts not supported by the video content.
"""


def _normalize_analysis(raw: dict[str, Any], bundle: VideoBundle, mode: str, model_used: str, language: str, warnings: list[str] | None = None) -> dict[str, Any]:
    topics_out: list[dict[str, Any]] = []
    raw_topics = raw.get("topics") if isinstance(raw.get("topics"), list) else []
    for idx, t in enumerate(raw_topics, start=1):
        if not isinstance(t, dict):
            continue
        start_t = _safe_seconds(t.get("start_time", 0))
        end_t = _safe_seconds(t.get("end_time", bundle.duration or start_t))
        if end_t < start_t:
            end_t = start_t
        subtopics_out = []
        for st in (t.get("subtopics") or []):
            if isinstance(st, dict) and str(st.get("title", "")).strip():
                subtopics_out.append({
                    "title": str(st.get("title", "")).strip(),
                    "timestamp": _safe_seconds(st.get("timestamp", start_t)),
                    "explanation": str(st.get("explanation", "")).strip(),
                    "bullets": [str(b).strip() for b in (st.get("bullets") or []) if str(b).strip()],
                })
        code_out = []
        for item in (t.get("code_or_formulas") or []):
            if isinstance(item, dict) and str(item.get("content", "")).strip():
                code_out.append({
                    "label": str(item.get("label", "Reference")).strip(),
                    "content": str(item.get("content", "")).strip(),
                })
        tables_out = []
        for tbl in (t.get("tables") or []):
            if isinstance(tbl, dict) and isinstance(tbl.get("headers"), list) and isinstance(tbl.get("rows"), list):
                headers = [str(h).strip() for h in tbl["headers"]]
                rows = [[str(c).strip() for c in r] for r in tbl["rows"] if isinstance(r, list)]
                if headers and rows:
                    tables_out.append({
                        "title": str(tbl.get("title", "Summary Table")).strip(),
                        "headers": headers,
                        "rows": rows,
                    })
        topics_out.append({
            "number": idx,
            "title": str(t.get("title") or f"Section {idx}").strip(),
            "start_time": start_t,
            "end_time": end_t,
            "summary": str(t.get("summary", "")).strip(),
            "detailed_explanation": str(t.get("detailed_explanation", "")).strip(),
            "key_points": [str(p).strip() for p in (t.get("key_points") or []) if str(p).strip()],
            "subtopics": subtopics_out,
            "examples": [str(e).strip() for e in (t.get("examples") or []) if str(e).strip()],
            "code_or_formulas": code_out,
            "tables": tables_out,
            "takeaway": str(t.get("takeaway", "")).strip(),
        })

    glossary_out = []
    for g in (raw.get("glossary") or []):
        if isinstance(g, dict) and str(g.get("term", "")).strip():
            glossary_out.append({
                "term": str(g.get("term", "")).strip(),
                "definition": str(g.get("definition", "")).strip(),
                "timestamp": _safe_seconds(g.get("timestamp", 0)),
            })

    qa_out = []
    for q in (raw.get("review_questions") or []):
        if isinstance(q, dict) and str(q.get("question", "")).strip():
            qa_out.append({
                "question": str(q.get("question", "")).strip(),
                "answer": str(q.get("answer", "")).strip(),
            })

    return {
        "analysis_mode": mode,
        "model_used": model_used,
        "language": language,
        "overview": str(raw.get("overview", "")).strip(),
        "key_highlights": [str(h).strip() for h in (raw.get("key_highlights") or []) if str(h).strip()],
        "audience_and_prerequisites": str(raw.get("audience_and_prerequisites", "")).strip(),
        "topics": topics_out,
        "glossary": glossary_out,
        "action_items": [str(a).strip() for a in (raw.get("action_items") or []) if str(a).strip()],
        "cheat_sheet": [str(c).strip() for c in (raw.get("cheat_sheet") or []) if str(c).strip()],
        "review_questions": qa_out,
        "warnings": list(warnings or []),
    }


def _safe_seconds(value: Any) -> int:
    if isinstance(value, (int, float)):
        return max(0, int(value))
    text = str(value or "0").strip()
    if ":" in text:
        parts = text.split(":")
        try:
            nums = [int(float(p)) for p in parts]
            if len(nums) == 3:
                return max(0, nums[0] * 3600 + nums[1] * 60 + nums[2])
            if len(nums) == 2:
                return max(0, nums[0] * 60 + nums[1])
        except ValueError:
            return 0
    try:
        return max(0, int(float(text)))
    except ValueError:
        return 0


def _analyze_with_llm_single(
    bundle: VideoBundle,
    call_fn: Callable[[str], str],
    target_language: str,
    detail_level: str,
    mode: str,
    model_used: str,
    warnings: list[str],
    emit: ProgressCallback,
    use_video_url: bool = False,
) -> dict[str, Any]:
    meta_block = (
        f"Title: {bundle.title}\n"
        f"Channel: {bundle.channel}\n"
        f"Duration: {format_timestamp(bundle.duration)} ({int(bundle.duration)} seconds)\n"
        f"URL: {bundle.url}\n"
        f"Chapters:\n{_format_chapters_hint(bundle)}\n"
    )
    if bundle.description:
        meta_block += f"\nDescription excerpt:\n{bundle.description[:1800]}\n"

    if use_video_url:
        emit("Analyzing full YouTube video (visuals + audio) with Gemini...", 45)
        prompt = (
            "You are given a complete YouTube video. Watch and listen to the ENTIRE video carefully "
            "from 00:00 to the very end, including slides, diagrams, whiteboard notes, on-screen text, "
            "code, demos, and narration.\n\n"
            f"Video metadata:\n{meta_block}\n"
            + _full_schema_instructions(target_language, detail_level)
        )
    else:
        transcript_text = _format_transcript_block(bundle.transcript)
        emit("Analyzing complete transcript with AI...", 45)
        prompt = (
            "Analyze the ENTIRE YouTube video transcript below from start to finish and produce a "
            "complete, crystal-clear study guide PDF dataset.\n\n"
            f"Video metadata:\n{meta_block}\n"
            f"Full timestamped transcript:\n{transcript_text}\n\n"
            + _full_schema_instructions(target_language, detail_level)
        )

    raw_resp = call_fn(prompt)
    emit("Structuring topics, glossary, and study guide...", 72)
    parsed = _extract_json_object(raw_resp)
    return _normalize_analysis(parsed, bundle, mode, model_used, target_language, warnings)


def _analyze_with_llm_chunked(
    bundle: VideoBundle,
    call_fn: Callable[[str], str],
    target_language: str,
    detail_level: str,
    mode: str,
    model_used: str,
    warnings: list[str],
    emit: ProgressCallback,
    chunk_chars: int = 20000,
) -> dict[str, Any]:
    chunks = _chunk_transcript(bundle.transcript, max_chars=chunk_chars)
    total_chunks = len(chunks)
    all_topics: list[dict[str, Any]] = []
    all_glossary: list[dict[str, Any]] = []
    chunk_summaries: list[str] = []
    depth = DETAIL_INSTRUCTIONS.get(detail_level, DETAIL_INSTRUCTIONS["exhaustive"])

    for idx, segs in enumerate(chunks, start=1):
        pct = 35 + int((idx - 1) / max(1, total_chunks) * 35)
        start_ts = format_timestamp(segs[0].start)
        end_ts = format_timestamp(segs[-1].start + segs[-1].duration)
        emit(f"Deep-analyzing part {idx}/{total_chunks} ({start_ts} - {end_ts})...", pct)

        chunk_prompt = (
            f"You are analyzing PART {idx} of {total_chunks} of the YouTube video:\n"
            f"Title: {bundle.title} | Channel: {bundle.channel}\n"
            f"Part time range: {start_ts} ({int(segs[0].start)}s) to {end_ts} ({int(segs[-1].start + segs[-1].duration)}s)\n"
            f"Chapters hint:\n{_format_chapters_hint(bundle)}\n\n"
            f"Write ALL output in {target_language}.\n{depth}\n\n"
            "Extract EVERY topic, subtopic, explanation, step, example, formula, code snippet, table, "
            "and key term appearing in THIS part ONLY. Return strictly valid JSON:\n"
            """{
  "part_summary": "3-5 sentence summary of this part",
  "topics": [
    {
      "title": "Topic title",
      "start_time": 0,
      "end_time": 300,
      "summary": "2-3 sentence summary",
      "detailed_explanation": "Thorough multi-paragraph explanation (use \\n\\n).",
      "key_points": ["Specific facts/points"],
      "subtopics": [{"title": "...", "timestamp": 0, "explanation": "...", "bullets": ["..."]}],
      "examples": ["..."],
      "code_or_formulas": [{"label": "...", "content": "..."}],
      "tables": [{"title": "...", "headers": ["..."], "rows": [["..."]]}],
      "takeaway": "..."
    }
  ],
  "glossary": [{"term": "...", "definition": "...", "timestamp": 0}]
}\n\n"""
            f"Transcript segment:\n{_format_transcript_block(segs)}"
        )
        parsed_chunk = _extract_json_object(call_fn(chunk_prompt))
        chunk_summaries.append(f"Part {idx} ({start_ts}-{end_ts}): {parsed_chunk.get('part_summary', '')}")
        for t in (parsed_chunk.get("topics") or []):
            if isinstance(t, dict):
                all_topics.append(t)
        for g in (parsed_chunk.get("glossary") or []):
            if isinstance(g, dict):
                all_glossary.append(g)

    emit("Synthesizing master overview, cheat sheet & review questions...", 74)
    synth_prompt = (
        f"You analyzed the ENTIRE YouTube video '{bundle.title}' by '{bundle.channel}' "
        f"(duration {format_timestamp(bundle.duration)}) across {total_chunks} parts.\n"
        f"Write ALL output in {target_language}.\n"
        "Based on the part summaries and topic titles below, produce strictly valid JSON for the master synthesis:\n"
        """{
  "overview": "Comprehensive executive summary of the entire video from start to finish.",
  "key_highlights": ["7 to 12 most important insights across the whole video"],
  "audience_and_prerequisites": "Target audience and prerequisites.",
  "action_items": ["Practical next steps / action items"],
  "cheat_sheet": ["10 to 15 ultra-scannable rapid revision bullets"],
  "review_questions": [{"question": "...", "answer": "..."}]
}\n\n"""
        "Part summaries:\n"
        + "\n".join(chunk_summaries)
        + "\n\nTopic titles:\n"
        + "\n".join(f"- {t.get('title', 'Section')}" for t in all_topics)
    )
    synth = _extract_json_object(call_fn(synth_prompt))

    # Deduplicate glossary terms preserving first occurrence
    seen_terms: set[str] = set()
    dedup_glossary = []
    for g in all_glossary:
        term_key = str(g.get("term", "")).strip().lower()
        if term_key and term_key not in seen_terms:
            seen_terms.add(term_key)
            dedup_glossary.append(g)

    combined = {
        "overview": synth.get("overview", ""),
        "key_highlights": synth.get("key_highlights", []),
        "audience_and_prerequisites": synth.get("audience_and_prerequisites", ""),
        "topics": all_topics,
        "glossary": dedup_glossary[:40],
        "action_items": synth.get("action_items", []),
        "cheat_sheet": synth.get("cheat_sheet", []),
        "review_questions": synth.get("review_questions", []),
    }
    return _normalize_analysis(combined, bundle, mode, model_used, target_language, warnings)


# ---------------------------------------------------------------------------
# Offline / Zero-API-Key Extractive Analyzer
# ---------------------------------------------------------------------------

def _tokenize_words(text: str) -> list[str]:
    return [
        w.lower()
        for w in re.findall(r"[A-Za-z][A-Za-z0-9'+#.-]{1,}", text or "")
        if len(w) > 2 and w.lower() not in STOPWORDS
    ]


def _segments_to_sentences(segments: list[TranscriptSegment]) -> list[tuple[float, str]]:
    """Merge short caption snippets into readable timestamped sentences."""
    if not segments:
        return []
    sentences: list[tuple[float, str]] = []
    cur_start = segments[0].start
    cur_parts: list[str] = []

    for i, seg in enumerate(segments):
        text = re.sub(r"\[(?:Music|Applause|Laughter|Silence)\]", "", seg.text, flags=re.I).strip()
        if not text:
            continue
        if not cur_parts:
            cur_start = seg.start
        cur_parts.append(text)
        joined = " ".join(cur_parts)
        gap = 0.0
        if i + 1 < len(segments):
            gap = segments[i + 1].start - (seg.start + max(seg.duration, 0.5))

        ends_sentence = bool(re.search(r"[.!?][\"')\]]?$", text))
        if (ends_sentence and len(joined) >= 65) or len(joined) >= 240 or (gap >= 2.2 and len(joined) >= 50):
            sentences.append((cur_start, re.sub(r"\s+", " ", joined).strip()))
            cur_parts = []

    if cur_parts:
        sentences.append((cur_start, re.sub(r"\s+", " ", " ".join(cur_parts)).strip()))
    return sentences


def _score_sentences(sentences: list[tuple[float, str]], idf: dict[str, float]) -> list[float]:
    scores: list[float] = []
    for _, text in sentences:
        words = _tokenize_words(text)
        if not words:
            scores.append(0.0)
            continue
        tf = Counter(words)
        raw = sum((1.0 + math.log(c)) * idf.get(w, 1.0) for w, c in tf.items())
        # Mild normalization favoring informative medium-length sentences
        norm = raw / (math.sqrt(len(words)) + 1.5)
        if re.search(r"\b(\d+(?:\.\d+)?%?|step|first|second|third|important|remember|means|defined|example|because|therefore)\b", text, re.I):
            norm *= 1.18
        scores.append(norm)
    return scores


def _build_local_sections(bundle: VideoBundle) -> list[tuple[str, float, float, list[TranscriptSegment]]]:
    segs = bundle.transcript
    if not segs:
        return []

    duration = bundle.duration or (segs[-1].start + max(segs[-1].duration, 1.0))

    # Prefer explicit chapters from YouTube/description when available
    if bundle.chapters:
        sections: list[tuple[str, float, float, list[TranscriptSegment]]] = []
        for idx, ch in enumerate(bundle.chapters):
            end_t = ch.end_time if idx + 1 < len(bundle.chapters) else max(duration, ch.start_time + 1)
            sec_segs = [s for s in segs if ch.start_time <= s.start < end_t]
            if not sec_segs and idx == len(bundle.chapters) - 1:
                sec_segs = [s for s in segs if s.start >= ch.start_time]
            if sec_segs:
                sections.append((ch.title, ch.start_time, end_t, sec_segs))
        if sections:
            return sections

    # Otherwise divide timeline evenly into readable topic sections
    if duration <= 300:
        num_sections = max(2, min(4, int(duration // 90) + 1))
    elif duration <= 1200:
        num_sections = max(4, min(7, int(duration // 180) + 1))
    else:
        num_sections = max(6, min(16, int(duration // 360) + 1))

    step = duration / num_sections
    sections = []
    for i in range(num_sections):
        start_t = i * step
        end_t = duration if i == num_sections - 1 else (i + 1) * step
        sec_segs = [s for s in segs if start_t <= s.start < (end_t + (1.0 if i == num_sections - 1 else 0.0))]
        if not sec_segs:
            continue
        sections.append((f"Part {i + 1}", start_t, end_t, sec_segs))
    return sections


def _make_section_title(fallback: str, sec_sentences: list[tuple[float, str]], idf: dict[str, float]) -> str:
    if not fallback.startswith("Part "):
        return fallback
    words: list[str] = []
    for _, text in sec_sentences:
        words.extend(_tokenize_words(text))
    if not words:
        return fallback
    counts = Counter(words)
    ranked = sorted(counts.items(), key=lambda item: item[1] * idf.get(item[0], 1.0), reverse=True)
    top_words = [w.title() for w, _ in ranked[:3]]
    if top_words:
        return f"{fallback}: {' · '.join(top_words)}"
    return fallback


def _analyze_local(bundle: VideoBundle, target_language: str, detail_level: str, warnings: list[str], emit: ProgressCallback) -> dict[str, Any]:
    emit("Running smart local transcript analysis...", 48)
    if not bundle.transcript:
        raise RuntimeError(
            "This video has no downloadable captions/transcript. "
            "Add a Gemini API key in Settings and select 'Gemini Video (Visual + Audio)' "
            "to analyze videos without subtitles."
        )

    sections = _build_local_sections(bundle)
    all_section_sents = [_segments_to_sentences(sec[3]) for sec in sections]
    doc_freq: Counter[str] = Counter()
    for sents in all_section_sents:
        unique_words = set()
        for _, text in sents:
            unique_words.update(_tokenize_words(text))
        doc_freq.update(unique_words)

    num_docs = max(1, len(all_section_sents))
    idf = {word: math.log((num_docs + 1) / (df + 1)) + 1.0 for word, df in doc_freq.items()}

    # Global keyword & bigram frequency for glossary candidates
    global_words: list[str] = []
    first_seen: dict[str, tuple[float, str]] = {}
    for sents in all_section_sents:
        for ts, text in sents:
            toks = _tokenize_words(text)
            global_words.extend(toks)
            for t in toks:
                if t not in first_seen:
                    first_seen[t] = (ts, text)

    top_counts = Counter(global_words)
    bullet_limit = {"exhaustive": 7, "balanced": 5, "concise": 3}.get(detail_level, 6)

    topics: list[dict[str, Any]] = []
    highlights: list[str] = []
    cheat_sheet: list[str] = []

    for idx, ((raw_title, start_t, end_t, _), sents) in enumerate(zip(sections, all_section_sents), start=1):
        if not sents:
            continue
        scores = _score_sentences(sents, idf)
        ranked_indices = sorted(range(len(sents)), key=lambda i: scores[i], reverse=True)
        picked_indices = sorted(ranked_indices[:bullet_limit])
        key_points = [sents[i][1] for i in picked_indices]

        # Build clean multi-paragraph explanation from full section prose
        prose_chunks: list[str] = []
        para_buf: list[str] = []
        for _, txt in sents:
            para_buf.append(txt)
            if sum(len(x) for x in para_buf) >= 480:
                prose_chunks.append(" ".join(para_buf))
                para_buf = []
        if para_buf:
            prose_chunks.append(" ".join(para_buf))

        title = _make_section_title(raw_title, sents, idf)
        summary = sents[ranked_indices[0]][1] if ranked_indices else sents[0][1]
        takeaway = key_points[-1] if key_points else summary

        example_sents = [
            t for _, t in sents
            if re.search(r"\b(for example|for instance|imagine|suppose|let's say|such as|like when)\b", t, re.I)
        ][:3]

        topics.append({
            "number": idx,
            "title": title,
            "start_time": int(start_t),
            "end_time": int(end_t),
            "summary": summary,
            "detailed_explanation": "\n\n".join(prose_chunks[:6]) if detail_level == "exhaustive" else "\n\n".join(prose_chunks[:3]),
            "key_points": key_points,
            "subtopics": [],
            "examples": example_sents,
            "code_or_formulas": [],
            "tables": [],
            "takeaway": takeaway,
        })
        if ranked_indices:
            highlights.append(f"[{format_timestamp(start_t)}] {title}: {summary[:180]}")
        if key_points:
            cheat_sheet.append(f"{title} — {key_points[0][:190]}")

    # Glossary built from most prominent domain terms + contextual snippet
    glossary = []
    for word, count in top_counts.most_common(40):
        if count < 3 or len(word) < 4:
            continue
        ts, ctx = first_seen.get(word, (0.0, ""))
        glossary.append({
            "term": word.title(),
            "definition": f"Mentioned {count}× in the video. First context: \"{ctx[:160]}\"",
            "timestamp": int(ts),
        })
        if len(glossary) >= 15:
            break

    top_terms = ", ".join(g["term"] for g in glossary[:6])
    overview = (
        f"This study document covers the complete {format_timestamp(bundle.duration)} video "
        f"\"{bundle.title}\" by {bundle.channel}, organized into {len(topics)} chronological topics. "
        + (f"Core recurring themes include: {top_terms}. " if top_terms else "")
        + "Every section includes its key points, context from the narration, clickable YouTube timestamps, "
        "and the full timestamped transcript appendix is available at the end."
    )

    warnings.append(
        "Generated using Smart Local Extractive Mode (no API key required). "
        "Add a free Gemini API key in Settings for deeper AI rewriting, conceptual explanations, "
        "tables, code/formula extraction, and visual slide analysis."
    )

    return _normalize_analysis(
        {
            "overview": overview,
            "key_highlights": highlights[:10],
            "audience_and_prerequisites": f"Viewers watching {bundle.channel}'s coverage of {bundle.title}.",
            "topics": topics,
            "glossary": glossary,
            "action_items": [
                "Review the Table of Contents timestamps to jump straight to any concept on YouTube.",
                "Highlight unfamiliar terms in the Glossary and revisit their first-occurrence timestamps.",
                "Enable Gemini AI mode in Settings for rewritten textbook-quality explanations & quiz answers.",
            ],
            "cheat_sheet": cheat_sheet[:12],
            "review_questions": [
                {
                    "question": f"What is the main focus of '{t['title']}' ({format_timestamp(t['start_time'])})?",
                    "answer": t["summary"],
                }
                for t in topics[:6]
            ],
        },
        bundle=bundle,
        mode="local",
        model_used="local-tfidf-extractive",
        language=target_language,
        warnings=warnings,
    )


def analyze_video(
    bundle: VideoBundle,
    settings: dict[str, Any],
    requested_mode: str | None = None,
    target_language: str | None = None,
    detail_level: str | None = None,
    progress_cb: ProgressCallback | None = None,
) -> dict[str, Any]:
    """Run full-video analysis using the selected or best available backend."""
    def emit(msg: str, pct: int) -> None:
        if progress_cb:
            progress_cb(msg, pct)

    mode = (requested_mode or settings.get("mode") or "auto").strip().lower()
    lang = (target_language or settings.get("target_language") or "English").strip()
    depth = (detail_level or settings.get("detail_level") or "exhaustive").strip().lower()

    gemini_key = str(settings.get("gemini_api_key") or "").strip()
    gemini_model = str(settings.get("gemini_model") or "gemini-3.5-flash-lite").strip()
    openai_key = str(settings.get("openai_api_key") or "").strip()
    openai_base = str(settings.get("openai_base_url") or "https://api.openai.com/v1").strip()
    openai_model = str(settings.get("openai_model") or "gpt-4o-mini").strip()

    warnings: list[str] = []

    if mode == "auto":
        if gemini_key:
            mode = "gemini-transcript" if bundle.transcript else "gemini-video"
        elif openai_key and bundle.transcript:
            mode = "openai-transcript"
        else:
            mode = "local"

    # Gemini direct multimodal YouTube URL mode (reads slides + visuals + speech)
    if mode == "gemini-video":
        if not gemini_key:
            raise ValueError("Gemini API key is required for 'Gemini Video' mode. Add it in Settings.")
        try:
            return _analyze_with_llm_single(
                bundle=bundle,
                call_fn=lambda p: _call_gemini(gemini_key, gemini_model, p, youtube_url=bundle.url),
                target_language=lang,
                detail_level=depth,
                mode="gemini-video",
                model_used=gemini_model,
                warnings=warnings,
                emit=emit,
                use_video_url=True,
            )
        except Exception as exc:
            if bundle.transcript:
                warnings.append(f"Gemini direct video analysis failed ({exc}); fell back to full transcript analysis.")
                mode = "gemini-transcript"
            else:
                raise RuntimeError(f"Gemini video analysis failed: {exc}") from exc

    if mode == "gemini-transcript":
        if not gemini_key:
            raise ValueError("Gemini API key is required for 'Gemini Transcript' mode. Add it in Settings.")
        if not bundle.transcript:
            warnings.append("No transcript available; switching to Gemini native YouTube video analysis.")
            return _analyze_with_llm_single(
                bundle=bundle,
                call_fn=lambda p: _call_gemini(gemini_key, gemini_model, p, youtube_url=bundle.url),
                target_language=lang,
                detail_level=depth,
                mode="gemini-video",
                model_used=gemini_model,
                warnings=warnings,
                emit=emit,
                use_video_url=True,
            )

        total_chars = sum(len(s.text) + 12 for s in bundle.transcript)
        call_fn = lambda p: _call_gemini(gemini_key, gemini_model, p)
        if total_chars > 32000:
            return _analyze_with_llm_chunked(
                bundle, call_fn, lang, depth, "gemini-transcript", gemini_model, warnings, emit, chunk_chars=24000
            )
        return _analyze_with_llm_single(
            bundle, call_fn, lang, depth, "gemini-transcript", gemini_model, warnings, emit, use_video_url=False
        )

    if mode == "openai-transcript":
        if not openai_key:
            raise ValueError("OpenAI-compatible API key is required. Add it in Settings.")
        if not bundle.transcript:
            raise RuntimeError("This video has no captions/transcript for OpenAI-compatible text analysis.")
        total_chars = sum(len(s.text) + 12 for s in bundle.transcript)
        call_fn = lambda p: _call_openai_compat(openai_key, openai_base, openai_model, p)
        if total_chars > 24000:
            return _analyze_with_llm_chunked(
                bundle, call_fn, lang, depth, "openai-transcript", openai_model, warnings, emit, chunk_chars=18000
            )
        return _analyze_with_llm_single(
            bundle, call_fn, lang, depth, "openai-transcript", openai_model, warnings, emit, use_video_url=False
        )

    return _analyze_local(bundle, lang, depth, warnings, emit)
