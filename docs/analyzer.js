/* Client-side YouTube URL parsing, transcript parsing (.srt/.vtt/.txt),
 * Gemini direct video/transcript analysis, and offline TF-IDF extractive analyzer.
 */
(function (root) {
  "use strict";

  const STOPWORDS = new Set([
    "a","an","the","and","or","but","if","then","else","when","at","by","for","with","about",
    "against","between","into","through","during","before","after","above","below","to","from",
    "up","down","in","out","on","off","over","under","again","further","once","here","there",
    "where","why","how","all","any","both","each","few","more","most","other","some","such",
    "no","nor","not","only","own","same","so","than","too","very","can","will","just","don",
    "should","now","is","am","are","was","were","be","been","being","have","has","had","having",
    "do","does","did","doing","this","that","these","those","it","its","they","them","their",
    "we","our","you","your","he","him","his","she","her","i","me","my","mine","what","which",
    "who","whom","would","could","also","really","actually","basically","literally","going",
    "gonna","wanna","like","know","mean","well","right","okay","yeah","yes","kind","sort",
    "thing","things","get","got","make","made","take","see","look","want","need","think","say",
    "said","one","two","let","lets","much","lot","lots","way","still","even","back","come",
    "goes","went","something","anything","everything","nothing","because","maybe","probably",
    "pretty","quite","uh","um","ah","oh","hmm","music","applause","laughter","video","subscribe",
    "channel","guys","everyone","thats","heres","youre","dont","didnt","doesnt","cant","wont"
  ]);

  const DETAIL_INSTRUCTIONS = {
    exhaustive:
      "Be EXHAUSTIVE and thorough like a textbook chapter + masterclass study guide. " +
      "Do NOT skip ANY topic, subtopic, example, step, number, formula, command, code snippet, " +
      "comparison, caveat, slide detail, or explanation from the video. Cover every section from 00:00 to the end.",
    balanced:
      "Be clear, complete, and well-structured. Cover every major topic and subtopic with " +
      "solid explanations, concrete examples, formulas/code where present, and crisp takeaways.",
    concise:
      "Be crisp, high-signal, and easy to scan while still covering every topic from start to finish."
  };

  function extractVideoId(raw) {
    let val = String(raw || "").trim();
    if (!val) throw new Error("Please enter a YouTube video URL.");
    if (/^[A-Za-z0-9_-]{11}$/.test(val)) return val;
    if (!/^https?:\/\//i.test(val)) val = "https://" + val;
    let parsed;
    try {
      parsed = new URL(val);
    } catch {
      throw new Error("That does not look like a valid URL.");
    }
    const host = parsed.hostname.toLowerCase().replace(/^(www|m)\./, "");
    const parts = parsed.pathname.split("/").filter(Boolean);
    let candidate = "";
    if (host === "youtu.be" && parts[0]) {
      candidate = parts[0];
    } else if (["youtube.com", "music.youtube.com", "youtube-nocookie.com"].includes(host)) {
      candidate = parsed.searchParams.get("v") || "";
      if (!candidate && parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0])) {
        candidate = parts[1];
      }
    }
    if (/^[A-Za-z0-9_-]{11}$/.test(candidate)) return candidate;
    throw new Error("Could not find a valid 11-character YouTube video ID in that URL.");
  }

  function formatTimestamp(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function timestampUrl(videoId, seconds) {
    return `https://youtu.be/${videoId}?t=${Math.max(0, Math.floor(Number(seconds) || 0))}`;
  }

  function parseTimestampStr(str) {
    if (typeof str === "number" && Number.isFinite(str)) return Math.max(0, Math.floor(str));
    const clean = String(str || "0").trim();
    if (clean.includes(":")) {
      const nums = clean.split(":").map((p) => Number(p.replace(",", ".")));
      if (nums.some((n) => !Number.isFinite(n))) return 0;
      if (nums.length === 3) return Math.max(0, Math.floor(nums[0] * 3600 + nums[1] * 60 + nums[2]));
      if (nums.length === 2) return Math.max(0, Math.floor(nums[0] * 60 + nums[1]));
    }
    const n = Number(clean);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  }

  /** Parse SRT, VTT, timestamped plain text (`01:23 Hello`), or plain transcript paragraphs. */
  function parseTranscript(rawText) {
    const text = String(rawText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (!text) return [];

    // 1. VTT / SRT cue blocks
    const cueRe = /(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})/;
    if (cueRe.test(text)) {
      const lines = text.split("\n");
      const segs = [];
      let i = 0;
      while (i < lines.length) {
        const m = lines[i].match(cueRe);
        if (!m) { i++; continue; }
        const start = (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / 1000;
        const end = (+(m[5] || 0)) * 3600 + (+m[6]) * 60 + (+m[7]) + (+m[8]) / 1000;
        i++;
        const parts = [];
        while (i < lines.length && lines[i].trim() !== "") {
          parts.push(lines[i].replace(/<[^>]+>/g, "").trim());
          i++;
        }
        const cleaned = parts.join(" ").replace(/\s+/g, " ").trim();
        if (cleaned) {
          const prev = segs[segs.length - 1];
          if (prev && (cleaned === prev.text || prev.text.endsWith(cleaned))) continue;
          if (prev && cleaned.startsWith(prev.text) && cleaned.length > prev.text.length) {
            prev.text = cleaned;
            prev.duration = Math.max(prev.duration, end - prev.start);
          } else {
            segs.push({ start, duration: Math.max(0.5, end - start), text: cleaned });
          }
        }
      }
      if (segs.length) return segs;
    }

    // 2. Lines beginning with timestamp `[01:23] ...` or `01:23 ...`
    const lineTsRe = /^\s*[\[(]?(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[\])]?\s*[-–—:|]?\s*(.+)$/;
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const tsHits = lines.filter((l) => lineTsRe.test(l)).length;
    if (tsHits >= 2) {
      const segs = [];
      let curStart = 0;
      for (const line of lines) {
        const m = line.match(lineTsRe);
        if (m) {
          curStart = (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
          const body = m[4].trim();
          if (body) segs.push({ start: curStart, duration: 5, text: body });
        } else if (segs.length) {
          segs[segs.length - 1].text += " " + line;
        } else {
          segs.push({ start: curStart, duration: 5, text: line });
        }
      }
      return segs;
    }

    // 3. Plain text transcript (estimate timestamps at ~150 words/min)
    const sentences = text
      .replace(/\n+/g, " ")
      .split(/(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    let elapsed = 0;
    return sentences.map((s) => {
      const words = s.split(/\s+/).length;
      const dur = Math.max(2, (words / 150) * 60);
      const seg = { start: elapsed, duration: dur, text: s };
      elapsed += dur;
      return seg;
    });
  }

  function formatTranscriptBlock(segments) {
    const lines = [];
    let bucketStart = -1;
    let bucket = [];
    const flush = () => {
      if (bucket.length) {
        lines.push(`[${formatTimestamp(bucketStart)}] ${bucket.join(" ")}`);
        bucket = [];
      }
    };
    for (const seg of segments) {
      if (!seg.text) continue;
      if (bucketStart < 0) bucketStart = seg.start;
      else if (seg.start - bucketStart >= 20 && bucket.join(" ").length >= 140) {
        flush();
        bucketStart = seg.start;
      }
      bucket.push(seg.text);
    }
    flush();
    return lines.join("\n");
  }

  function repairJsonText(input) {
    // 1. Escape raw newlines/tabs/control chars inside double-quoted strings
    let out = "";
    let inStr = false;
    let esc = false;
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (inStr) {
        if (esc) {
          out += ch;
          esc = false;
        } else if (ch === "\\") {
          out += ch;
          esc = true;
        } else if (ch === '"') {
          out += ch;
          inStr = false;
        } else if (ch === "\n") {
          out += "\\n";
        } else if (ch === "\r") {
          out += "\\r";
        } else if (ch === "\t") {
          out += "\\t";
        } else if (ch.charCodeAt(0) < 0x20) {
          out += " ";
        } else {
          out += ch;
        }
      } else {
        out += ch;
        if (ch === '"') inStr = true;
      }
    }

    // 2. Remove trailing commas before } or ] outside of string literals
    let cleaned = "";
    inStr = false;
    esc = false;
    for (let i = 0; i < out.length; i++) {
      const ch = out[i];
      if (inStr) {
        cleaned += ch;
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') {
        inStr = true;
        cleaned += ch;
      } else if (ch === ",") {
        let j = i + 1;
        while (j < out.length && /\s/.test(out[j])) j++;
        if (j < out.length && (out[j] === "}" || out[j] === "]")) {
          continue; // skip trailing comma
        }
        cleaned += ch;
      } else {
        cleaned += ch;
      }
    }
    return cleaned;
  }

  function closeTruncatedJson(input) {
    let s = input.trim();
    const stack = [];
    let inStr = false;
    let esc = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') {
        inStr = true;
      } else if (ch === "{") {
        stack.push("}");
      } else if (ch === "[") {
        stack.push("]");
      } else if ((ch === "}" || ch === "]") && stack.length && stack[stack.length - 1] === ch) {
        stack.pop();
      }
    }
    if (inStr) s += '"';
    s = s.replace(/,\s*$/, "");
    // Trim dangling key without value like `, "foo":`
    s = s.replace(/,\s*"[^"]*"\s*:\s*$/, "");
    while (stack.length) s += stack.pop();
    return repairJsonText(s);
  }

  function extractJsonObject(raw) {
    let text = String(raw || "").trim();
    if (text.startsWith("```")) {
      text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    }
    const candidates = [text];
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end > start) {
      candidates.push(text.slice(start, end + 1));
    } else if (start !== -1) {
      candidates.push(text.slice(start));
    }

    let lastErr = null;
    for (const cand of candidates) {
      for (const attempt of [
        cand,
        repairJsonText(cand),
        closeTruncatedJson(repairJsonText(cand))
      ]) {
        try {
          const parsed = JSON.parse(attempt);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
        } catch (err) {
          lastErr = err;
        }
      }
    }

    // Final fallback: walk back from end to the last complete '}' and re-close
    if (start !== -1) {
      const base = repairJsonText(text.slice(start));
      let cut = base.lastIndexOf("}");
      for (let tries = 0; tries < 6 && cut > 0; tries++) {
        try {
          const closed = closeTruncatedJson(base.slice(0, cut + 1));
          const parsed = JSON.parse(closed);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray(parsed.topics)) {
            return parsed;
          }
        } catch {
          // keep walking back
        }
        cut = base.lastIndexOf("}", cut - 1);
      }
    }

    throw new Error(`AI returned invalid JSON (${lastErr ? lastErr.message : "parse error"}). Please retry.`);
  }

  function normalizeAnalysis(raw, meta, mode, modelUsed, language, warnings) {
    const topicsRaw = Array.isArray(raw.topics) ? raw.topics : [];
    const topics = topicsRaw
      .filter((t) => t && typeof t === "object")
      .map((t, idx) => {
        const start = parseTimestampStr(t.start_time ?? 0);
        let end = parseTimestampStr(t.end_time ?? meta.duration ?? start);
        if (end < start) end = start;
        return {
          number: idx + 1,
          title: String(t.title || `Section ${idx + 1}`).trim(),
          start_time: start,
          end_time: end,
          summary: String(t.summary || "").trim(),
          detailed_explanation: String(t.detailed_explanation || "").trim(),
          key_points: (Array.isArray(t.key_points) ? t.key_points : []).map((x) => String(x).trim()).filter(Boolean),
          subtopics: (Array.isArray(t.subtopics) ? t.subtopics : [])
            .filter((st) => st && typeof st === "object" && String(st.title || "").trim())
            .map((st) => ({
              title: String(st.title).trim(),
              timestamp: parseTimestampStr(st.timestamp ?? start),
              explanation: String(st.explanation || "").trim(),
              bullets: (Array.isArray(st.bullets) ? st.bullets : []).map((b) => String(b).trim()).filter(Boolean)
            })),
          examples: (Array.isArray(t.examples) ? t.examples : []).map((e) => String(e).trim()).filter(Boolean),
          code_or_formulas: (Array.isArray(t.code_or_formulas) ? t.code_or_formulas : [])
            .filter((c) => c && typeof c === "object" && String(c.content || "").trim())
            .map((c) => ({ label: String(c.label || "Reference").trim(), content: String(c.content).trim() })),
          tables: (Array.isArray(t.tables) ? t.tables : [])
            .filter((tb) => tb && Array.isArray(tb.headers) && Array.isArray(tb.rows) && tb.headers.length && tb.rows.length)
            .map((tb) => ({
              title: String(tb.title || "Comparison Table").trim(),
              headers: tb.headers.map((h) => String(h).trim()),
              rows: tb.rows.filter(Array.isArray).map((r) => r.map((c) => String(c).trim()))
            })),
          takeaway: String(t.takeaway || "").trim()
        };
      });

    const maxTopicEnd = topics.reduce((acc, t) => Math.max(acc, t.end_time), 0);
    const duration = Math.max(Number(meta.duration) || 0, maxTopicEnd);

    return {
      analysis_mode: mode,
      model_used: modelUsed,
      language,
      duration,
      overview: String(raw.overview || "").trim(),
      key_highlights: (Array.isArray(raw.key_highlights) ? raw.key_highlights : []).map((x) => String(x).trim()).filter(Boolean),
      audience_and_prerequisites: String(raw.audience_and_prerequisites || "").trim(),
      topics,
      glossary: (Array.isArray(raw.glossary) ? raw.glossary : [])
        .filter((g) => g && String(g.term || "").trim())
        .map((g) => ({
          term: String(g.term).trim(),
          definition: String(g.definition || "").trim(),
          timestamp: parseTimestampStr(g.timestamp ?? 0)
        })),
      action_items: (Array.isArray(raw.action_items) ? raw.action_items : []).map((x) => String(x).trim()).filter(Boolean),
      cheat_sheet: (Array.isArray(raw.cheat_sheet) ? raw.cheat_sheet : []).map((x) => String(x).trim()).filter(Boolean),
      review_questions: (Array.isArray(raw.review_questions) ? raw.review_questions : [])
        .filter((q) => q && String(q.question || "").trim())
        .map((q) => ({ question: String(q.question).trim(), answer: String(q.answer || "").trim() })),
      warnings: Array.isArray(warnings) ? warnings : []
    };
  }

  function schemaPrompt(language, detailLevel) {
    const depth = DETAIL_INSTRUCTIONS[detailLevel] || DETAIL_INSTRUCTIONS.exhaustive;
    return `Write ALL output in ${language}.
${depth}

Return strictly ONE valid JSON object with this exact schema (no markdown commentary outside JSON):
{
  "overview": "Comprehensive multi-sentence executive summary covering the entire video.",
  "key_highlights": ["5 to 10 high-impact key takeaways across the whole video"],
  "audience_and_prerequisites": "Who this video is for and any prerequisites.",
  "topics": [
    {
      "title": "Clear descriptive topic title",
      "start_time": 0,
      "end_time": 300,
      "summary": "2-3 sentence summary of this topic.",
      "detailed_explanation": "Thorough multi-paragraph explanation (use \\n\\n between paragraphs).",
      "key_points": ["Specific concrete bullet points from this topic"],
      "subtopics": [
        {
          "title": "Subtopic title",
          "timestamp": 120,
          "explanation": "Complete explanation of this subtopic.",
          "bullets": ["Supporting details"]
        }
      ],
      "examples": ["Concrete examples, analogies, case studies, or demos"],
      "code_or_formulas": [{"label": "Formula / Code / Command", "content": "..."}],
      "tables": [{"title": "Table title", "headers": ["Col 1", "Col 2"], "rows": [["a", "b"]]}],
      "takeaway": "Crisp one-sentence bottom-line takeaway."
    }
  ],
  "glossary": [{"term": "...", "definition": "...", "timestamp": 120}],
  "action_items": ["Practical steps the viewer should apply"],
  "cheat_sheet": ["Ultra-scannable rapid revision bullets"],
  "review_questions": [{"question": "...", "answer": "..."}]
}

Rules:
- Use integer seconds for start_time, end_time, and timestamp.
- Cover the ENTIRE video chronologically without skipping beginning, middle, or conclusion.
- Use [] for code_or_formulas or tables if none appear in that topic.
- Never fabricate facts not present in the video.`;
  }

  function minuteByMinutePrompt(meta, language, detailLevel, includeVisuals = true) {
    const styleNote =
      detailLevel === "concise"
        ? "Cover EVERY topic and timestamp cleanly and clearly, keeping explanations crisp and focused."
        : detailLevel === "balanced"
          ? "Cover EVERY section and important minute clearly with strong explanations, examples, formulas/code, and takeaways."
          : "DO NOT summarize briefly! Write EXHAUSTIVE, crystal-clear, easy-to-understand tutor-style lecture notes covering EVERY SINGLE MINUTE of the video from 00:00 to the very end. A student reading ONLY this PDF must understand EVERY concept, definition, step, analogy, example, number, formula, command, code line, and slide shown in the video without needing to re-watch it.";

    const visualInstructions = includeVisuals
      ? `\n\nVISUALS & MEMORY AIDS (VERY IMPORTANT — INCLUDE THESE THROUGHOUT THE NOTES!):
1. **Relevant Reference Pictures:** Whenever a concrete real-world concept, scientific process, anatomy, architecture, historical figure, map, hardware component, algorithm, or famous diagram is discussed, insert a picture tag on its own line using the EXACT Wikipedia article name:
   \`![Short clear caption describing what to notice](wiki:Exact Wikipedia Topic Name)\`
   Examples:
   - \`![Structure of a biological neuron](wiki:Neuron)\`
   - \`![Overview of photosynthesis](wiki:Photosynthesis)\`
   - \`![Layers of a neural network](wiki:Neural network (machine learning))\`
   Include **3 to 8** genuinely relevant, accurate pictures across the whole video (never invent fake URLs, only use \`wiki:...\`).
2. **Custom Concept Diagrams / Flowcharts (Mermaid):** Include **2 to 5** clean \`\`\`mermaid diagrams explaining processes, step-by-step workflows, timelines, architectures, or comparisons from the video!
   - Use ONLY \`flowchart TD\`, \`flowchart LR\`, or \`sequenceDiagram\`.
   - Always quote node labels containing parentheses, brackets, or punctuation, e.g.: \`A["Step 1: Input (Pixels)"] --> B["Step 2: Hidden Layer"]\`
   - Keep node labels short and easy to read (max ~6 words per node, no HTML tags).
3. **Color-Coded Memory Boxes:** Inside important minutes, add vivid, unmistakable memory cues using these EXACT bold prefixes inside blockquotes:
   - \`> **MUST REMEMBER:** ...\` (critical facts, rules, numbers, formulas, definitions you must NOT forget!)
   - \`> **MEMORY TRICK:** ...\` (simple analogy, mnemonic, shortcut, or mental image so it sticks immediately!)
   - \`> **WATCH OUT:** ...\` (common mistake, exam trap, confusion, or exception!)
   - \`> **EXAMPLE:** ...\` (concrete worked example or real-life case!)
   - \`> **KEY TAKEAWAY:** ...\` (crisp 1-line bottom-line summary!)`
      : "";

    return `Write ALL notes in ${language} using clean, well-structured Markdown (NOT JSON).

${styleNote}

Video Title: ${meta.title}
Channel: ${meta.channel}
URL: ${meta.url}${visualInstructions}

Use this exact Markdown structure:

# Executive Summary
Write a clear overview explaining what the whole video teaches and why it matters.

# Big Picture Visual Flow
(Include a concise \`\`\`mermaid flowchart LR diagram summarizing the entire video's journey from start to finish!)

# Key Highlights
- 6 to 12 most important insights across the entire video.

# Minute-by-Minute Complete Study Notes
Go strictly chronologically from the start to the very end of the video. Create a \`##\` heading for EVERY minute (or cohesive ~1-minute segment for very long videos) using this exact timestamp format:

## [00:00 - 01:00] Clear Topic Title for This Minute
Explain clearly in simple, natural language EVERYTHING the speaker teaches and shows on screen during this minute. Use multiple short paragraphs so it is effortless to study and understand.
- Break down key concepts, definitions, rules, or steps as bullet points.
- Include exact numbers, names, formulas, or slide text shown on screen.
- Insert relevant \`![Caption](wiki:Topic)\` pictures and \`\`\`mermaid diagrams wherever visuals help!
- Put any code, CLI commands, or equations inside fenced \`\`\` code blocks.
- Put comparisons or structured facts inside Markdown tables (\`| Col 1 | Col 2 |\`).
> **MUST REMEMBER:** Highlight the exact critical fact/rule/formula from this minute.
> **MEMORY TRICK:** Give a quick analogy, mnemonic, or easy mental hook whenever helpful.
> **WATCH OUT:** Note any common mistake or trap (only when relevant).
> **KEY TAKEAWAY:** Crisp bottom-line point from this minute.

## [01:00 - 02:00] Next Topic Title
...continue chronologically covering EVERY minute until the very end of the video. NEVER skip the middle or conclusion, and NEVER group 10 minutes into one short paragraph!

# Must-Remember Summary Sheet
Gather EVERY critical rule, formula, date, number, definition, mistake to avoid, and memory trick from the whole video into one ultra-clear revision page!

# Glossary & Key Terms
- **Term** [MM:SS]: Clear definition as explained in the video.

# Self-Check Review Questions & Answers
- **Q1.** Question covering an important concept?
  > **KEY TAKEAWAY:** Clear, complete answer.

Formatting rules:
- Use standard Markdown only (headings #, ##, ###, **bold**, *italic*, bullets -, numbered lists 1., blockquotes >, fenced code blocks \`\`\`, mermaid blocks \`\`\`mermaid, wiki image tags \`![caption](wiki:Topic)\`, and pipe tables).
- Never wrap the whole response in a code fence or JSON.
- Never fabricate facts not present in the video.`;
  }

  function parseMarkdownOutline(markdown) {
    const text = String(markdown || "");
    const lines = text.split(/\r?\n/);
    const topics = [];
    let maxEnd = 0;
    const h2Re = /^##\s+(?:\[?(\d{1,2}:)?(\d{1,2}):(\d{2})(?:\s*[-–—]\s*(?:(\d{1,2}:)?(\d{1,2}):(\d{2})))?\]?\s*)?(.+?)\s*$/;
    for (const line of lines) {
      if (!line.startsWith("## ")) continue;
      const m = line.match(h2Re);
      if (!m) continue;
      const hasStart = m[2] !== undefined && m[3] !== undefined;
      const startSec = hasStart ? parseTimestampStr(`${m[1] || ""}${m[2]}:${m[3]}`) : 0;
      const hasEnd = m[5] !== undefined && m[6] !== undefined;
      const endSec = hasEnd ? parseTimestampStr(`${m[4] || ""}${m[5]}:${m[6]}`) : startSec + 60;
      if (endSec > maxEnd) maxEnd = endSec;
      const title = String(m[7] || "").replace(/^[-–—:|•\s]+/, "").trim();
      if (!title) continue;
      topics.push({
        number: topics.length + 1,
        title,
        start_time: startSec,
        end_time: Math.max(startSec, endSec),
        summary: "",
        detailed_explanation: "",
        key_points: [],
        subtopics: [],
        examples: [],
        code_or_formulas: [],
        tables: [],
        takeaway: ""
      });
    }
    return { topics, duration: maxEnd };
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function callGemini(
    { apiKey, model, prompt, youtubeUrl, videoFps = 0.2, maxTokens = 32768, responseMimeType = "text/plain", onProgress },
    _retried = false,
    _transientAttempt = 0
  ) {
    const modelName = String(model || "gemini-3.5-flash-lite").trim().replace(/^models\//, "");
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    const parts = [];
    if (youtubeUrl) {
      const videoPart = { file_data: { file_uri: youtubeUrl } };
      if (videoFps && Number(videoFps) > 0 && Number(videoFps) < 1) {
        videoPart.video_metadata = { fps: Number(videoFps) };
      }
      parts.push(videoPart);
    }
    parts.push({ text: prompt });

    const generationConfig = {
      temperature: 0.25,
      maxOutputTokens: maxTokens
    };
    if (responseMimeType && responseMimeType !== "text/plain") {
      generationConfig.responseMimeType = responseMimeType;
    }

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey.trim()
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig
      })
    });

    if (!res.ok) {
      const errText = (await res.text()).slice(0, 700);
      if (res.status === 404 && !_retried) {
        const match = errText.match(/use\s+(models\/[A-Za-z0-9._-]+)/i);
        if (match && match[1]) {
          return callGemini({ apiKey, model: match[1], prompt, youtubeUrl, videoFps, maxTokens, responseMimeType, onProgress }, true, _transientAttempt);
        }
      }
      if (res.status === 400 && videoFps && /video_metadata|fps/i.test(errText) && !_retried) {
        return callGemini({ apiKey, model, prompt, youtubeUrl, videoFps: 0, maxTokens, responseMimeType, onProgress }, true, _transientAttempt);
      }
      if (res.status === 400 && maxTokens > 16384 && /maxOutputTokens|token/i.test(errText) && !_retried) {
        return callGemini({ apiKey, model, prompt, youtubeUrl, videoFps, maxTokens: 16384, responseMimeType, onProgress }, true, _transientAttempt);
      }
      if ([500, 502, 503, 504].includes(res.status) && _transientAttempt < 2) {
        const waitSec = _transientAttempt === 0 ? 5 : 12;
        if (typeof onProgress === "function") {
          onProgress(`Gemini server busy (HTTP ${res.status}). Auto-retrying in ${waitSec}s (attempt ${_transientAttempt + 2}/3)...`, 38 + _transientAttempt * 8);
        }
        await sleep(waitSec * 1000);
        return callGemini({ apiKey, model, prompt, youtubeUrl, videoFps, maxTokens, responseMimeType, onProgress }, _retried, _transientAttempt + 1);
      }
      if (res.status === 503) {
        throw new Error(
          `Gemini's servers (${modelName}) are temporarily overloaded (HTTP 503). ` +
          `This is a short Google-side traffic spike — please tap Analyze again in 30–60 seconds, ` +
          `or try another model in Settings (e.g. gemini-3.5-flash).`
        );
      }
      if (res.status === 429) {
        const retryMatch = errText.match(/retry in\s+([0-9.]+s)/i);
        const waitHint = retryMatch ? ` Please wait ${retryMatch[1]} before retrying.` : " Please wait ~60 seconds before retrying.";
        throw new Error(
          `Gemini Free Tier rate limit reached (250,000 input tokens/min).${waitHint} ` +
          `Tip: set Video Frame Rate to "Ultra-Low (0.1 fps)" for long videos, or switch to ` +
          `"Gemini AI · Transcript" mode which uses ~10× fewer tokens!`
        );
      }
      throw new Error(`Gemini API HTTP ${res.status}: ${errText}`);
    }
    const data = await res.json();
    const candidates = data.candidates || [];
    if (!candidates.length) {
      throw new Error("Gemini returned no content. The video may be private, age-restricted, or too long.");
    }
    const text = (candidates[0].content?.parts || []).map((p) => p.text || "").join("");
    if (!text.trim()) throw new Error("Gemini returned an empty response.");
    return text.trim();
  }

  function buildMarkdownAnalysis(rawMarkdown, meta, mode, modelUsed, language, warnings = []) {
    let clean = String(rawMarkdown || "").trim();
    // Strip accidental outer ```markdown fence
    if (/^```(?:markdown|md)?\s*\n/i.test(clean) && /\n```\s*$/.test(clean)) {
      clean = clean.replace(/^```(?:markdown|md)?\s*\n/i, "").replace(/\n```\s*$/, "").trim();
    }
    const outline = parseMarkdownOutline(clean);
    const words = clean.split(/\s+/).filter(Boolean).length;
    const summaryMatch = clean.match(/#\s*Executive Summary\s*\n+([\s\S]*?)(?:\n#|\n##|$)/i);
    const overview = summaryMatch ? summaryMatch[1].trim().slice(0, 600) : "";

    return {
      format: "markdown",
      markdown_notes: clean,
      word_count: words,
      analysis_mode: mode,
      model_used: modelUsed,
      language,
      duration: Math.max(Number(meta.duration) || 0, outline.duration),
      overview,
      key_highlights: [],
      audience_and_prerequisites: "",
      topics: outline.topics,
      glossary: [],
      action_items: [],
      cheat_sheet: [],
      review_questions: [],
      warnings
    };
  }

  async function analyzeWithGeminiVideo({ meta, apiKey, model, language, detailLevel, videoFps = 0.2, includeVisuals = true, onProgress }) {
    if (!apiKey) throw new Error("Please add your Gemini API key in Settings first.");
    const activeModel = String(model || "gemini-3.5-flash-lite").trim();
    const fps = Number(videoFps) > 0 ? Number(videoFps) : 0.2;
    onProgress(`Writing minute-by-minute notes with visuals via Gemini (${activeModel} · ${fps} fps)...`, 35);

    const prompt =
      `Watch and listen to this ENTIRE YouTube video carefully from 00:00 to the very end, ` +
      `including every slide, diagram, whiteboard note, on-screen text, code, demo, and spoken explanation.\n\n` +
      minuteByMinutePrompt(meta, language, detailLevel, includeVisuals);

    const rawText = await callGemini({
      apiKey,
      model: activeModel,
      prompt,
      youtubeUrl: meta.url,
      videoFps: fps,
      responseMimeType: "text/plain",
      onProgress
    });
    onProgress("Fetching reference pictures & rendering diagrams...", 76);
    return buildMarkdownAnalysis(rawText, meta, "gemini-video", activeModel, language);
  }

  function chunkSegments(segments, maxChars = 22000) {
    const chunks = [];
    let cur = [];
    let len = 0;
    for (const seg of segments) {
      const slen = seg.text.length + 12;
      if (cur.length && len + slen > maxChars) {
        chunks.push(cur);
        cur = [];
        len = 0;
      }
      cur.push(seg);
      len += slen;
    }
    if (cur.length) chunks.push(cur);
    return chunks;
  }

  async function analyzeWithGeminiTranscript({ meta, segments, apiKey, model, language, detailLevel, includeVisuals = true, onProgress }) {
    if (!apiKey) throw new Error("Please add your Gemini API key in Settings first.");
    if (!segments.length) throw new Error("No transcript text provided. Paste captions or switch to Gemini Direct Video mode.");
    const activeModel = String(model || "gemini-3.5-flash-lite").trim();
    const totalChars = segments.reduce((a, s) => a + s.text.length + 12, 0);

    if (totalChars <= 30000) {
      onProgress(`Writing minute-by-minute notes with visuals (${activeModel})...`, 40);
      const prompt =
        minuteByMinutePrompt(meta, language, detailLevel, includeVisuals) +
        `\n\nFull Timestamped Transcript:\n${formatTranscriptBlock(segments)}`;
      const rawText = await callGemini({
        apiKey,
        model: activeModel,
        prompt,
        responseMimeType: "text/plain",
        onProgress
      });
      onProgress("Fetching reference pictures & rendering diagrams...", 76);
      return buildMarkdownAnalysis(rawText, meta, "gemini-transcript", activeModel, language);
    }

    const chunks = chunkSegments(segments, 22000);
    const mdParts = [];
    for (let i = 0; i < chunks.length; i++) {
      const segs = chunks[i];
      const startTs = formatTimestamp(segs[0].start);
      const endTs = formatTimestamp(segs[segs.length - 1].start + segs[segs.length - 1].duration);
      onProgress(`Writing detailed notes for part ${i + 1}/${chunks.length} (${startTs} - ${endTs})...`, 28 + Math.round((i / chunks.length) * 44));
      const prompt =
        `You are writing PART ${i + 1} of ${chunks.length} of complete minute-by-minute study notes for "${meta.title}" by ${meta.channel} (${startTs} to ${endTs}).\n` +
        `Write in ${language} using clean Markdown (NOT JSON). DO NOT summarize briefly — explain EVERY SINGLE MINUTE clearly like a great tutor!\n` +
        `Use \`## [MM:SS - MM:SS] Topic Title\` for each minute, with clear paragraphs, bullets, examples, formulas/code blocks, tables, and \`> **Takeaway:** ...\`.\n\n` +
        `Transcript segment:\n${formatTranscriptBlock(segs)}`;
      const partText = await callGemini({
        apiKey,
        model: activeModel,
        prompt,
        responseMimeType: "text/plain",
        onProgress
      });
      mdParts.push(partText.trim());
    }

    onProgress("Combining all minute-by-minute parts into master study guide...", 78);
    const combined =
      `# Executive Summary\nComplete minute-by-minute study notes for **${meta.title}** by ${meta.channel}, covering all ${chunks.length} parts from start to finish.\n\n` +
      `# Minute-by-Minute Complete Study Notes\n\n` +
      mdParts.join("\n\n---\n\n");
    return buildMarkdownAnalysis(combined, meta, "gemini-transcript", activeModel, language);
  }

  // -------------------- Offline Browser TF-IDF Analyzer --------------------
  function tokenize(text) {
    return (String(text || "").match(/[A-Za-z][A-Za-z0-9'+#.-]{1,}/g) || [])
      .map((w) => w.toLowerCase())
      .filter((w) => w.length > 2 && !STOPWORDS.has(w));
  }

  function analyzeLocalTranscript({ meta, segments, language, detailLevel, onProgress }) {
    if (!segments || !segments.length) {
      throw new Error(
        "Local browser mode needs a transcript (paste captions or upload an .SRT/.VTT/.TXT file). " +
        "Or add a Gemini API key in Settings to analyze directly from the YouTube link!"
      );
    }
    onProgress("Running offline browser TF-IDF analysis...", 48);

    const last = segments[segments.length - 1];
    const duration = Math.max(Number(meta.duration) || 0, last.start + Math.max(last.duration || 1, 1));
    const numSections = duration <= 300
      ? Math.max(2, Math.min(4, Math.floor(duration / 90) + 1))
      : duration <= 1200
        ? Math.max(4, Math.min(7, Math.floor(duration / 180) + 1))
        : Math.max(6, Math.min(14, Math.floor(duration / 360) + 1));

    const step = duration / numSections;
    const sections = [];
    for (let i = 0; i < numSections; i++) {
      const start = i * step;
      const end = i === numSections - 1 ? duration : (i + 1) * step;
      const secSegs = segments.filter((s) => s.start >= start && (i === numSections - 1 ? true : s.start < end));
      if (!secSegs.length) continue;

      // Group into readable sentences
      const sents = [];
      let buf = [];
      let curTs = secSegs[0].start;
      for (const seg of secSegs) {
        if (!buf.length) curTs = seg.start;
        buf.push(seg.text);
        const joined = buf.join(" ");
        if ((/[.!?]$/.test(seg.text) && joined.length >= 65) || joined.length >= 240) {
          sents.push({ ts: curTs, text: joined.replace(/\s+/g, " ").trim() });
          buf = [];
        }
      }
      if (buf.length) sents.push({ ts: curTs, text: buf.join(" ").replace(/\s+/g, " ").trim() });
      sections.push({ start, end, sents });
    }

    const df = new Map();
    const globalFreq = new Map();
    const firstSeen = new Map();
    for (const sec of sections) {
      const unique = new Set();
      for (const s of sec.sents) {
        for (const tok of tokenize(s.text)) {
          unique.add(tok);
          globalFreq.set(tok, (globalFreq.get(tok) || 0) + 1);
          if (!firstSeen.has(tok)) firstSeen.set(tok, { ts: s.ts, ctx: s.text });
        }
      }
      for (const u of unique) df.set(u, (df.get(u) || 0) + 1);
    }

    const N = Math.max(1, sections.length);
    const idf = (w) => Math.log((N + 1) / ((df.get(w) || 0) + 1)) + 1;
    const bulletLimit = detailLevel === "concise" ? 3 : detailLevel === "balanced" ? 5 : 7;

    const topics = [];
    const highlights = [];
    const cheatSheet = [];

    sections.forEach((sec, idx) => {
      if (!sec.sents.length) return;
      const scored = sec.sents.map((s, si) => {
        const toks = tokenize(s.text);
        const tf = new Map();
        for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
        let raw = 0;
        for (const [w, c] of tf.entries()) raw += (1 + Math.log(c)) * idf(w);
        let norm = raw / (Math.sqrt(toks.length) + 1.5);
        if (/\b(\d+(?:\.\d+)?%?|step|first|second|important|remember|means|example|because)\b/i.test(s.text)) norm *= 1.18;
        return { si, score: norm };
      });

      const ranked = [...scored].sort((a, b) => b.score - a.score);
      const pickedIdx = ranked.slice(0, bulletLimit).map((r) => r.si).sort((a, b) => a - b);
      const keyPoints = pickedIdx.map((i) => sec.sents[i].text);

      // Section title from top TF-IDF words
      const secCounts = new Map();
      for (const s of sec.sents) for (const w of tokenize(s.text)) secCounts.set(w, (secCounts.get(w) || 0) + 1);
      const topWords = [...secCounts.entries()]
        .sort((a, b) => b[1] * idf(b[0]) - a[1] * idf(a[0]))
        .slice(0, 3)
        .map(([w]) => w.charAt(0).toUpperCase() + w.slice(1));
      const title = topWords.length ? `Part ${idx + 1}: ${topWords.join(" · ")}` : `Part ${idx + 1}`;

      const paras = [];
      let pBuf = [];
      for (const s of sec.sents) {
        pBuf.push(s.text);
        if (pBuf.join(" ").length >= 460) {
          paras.push(pBuf.join(" "));
          pBuf = [];
        }
      }
      if (pBuf.length) paras.push(pBuf.join(" "));

      const summary = sec.sents[ranked[0].si].text;
      const examples = sec.sents
        .map((s) => s.text)
        .filter((t) => /\b(for example|for instance|imagine|suppose|such as)\b/i.test(t))
        .slice(0, 3);

      topics.push({
        title,
        start_time: Math.floor(sec.start),
        end_time: Math.floor(sec.end),
        summary,
        detailed_explanation: paras.slice(0, detailLevel === "exhaustive" ? 6 : 3).join("\n\n"),
        key_points: keyPoints,
        subtopics: [],
        examples,
        code_or_formulas: [],
        tables: [],
        takeaway: keyPoints[keyPoints.length - 1] || summary
      });
      highlights.push(`[${formatTimestamp(sec.start)}] ${title}: ${summary.slice(0, 175)}`);
      if (keyPoints[0]) cheatSheet.push(`${title} — ${keyPoints[0].slice(0, 185)}`);
    });

    const glossary = [...globalFreq.entries()]
      .filter(([w, c]) => c >= 3 && w.length >= 4)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([w, c]) => {
        const fs = firstSeen.get(w) || { ts: 0, ctx: "" };
        return {
          term: w.charAt(0).toUpperCase() + w.slice(1),
          definition: `Mentioned ${c}× in transcript. First context: "${fs.ctx.slice(0, 155)}"`,
          timestamp: Math.floor(fs.ts)
        };
      });

    const topTerms = glossary.slice(0, 6).map((g) => g.term).join(", ");
    const overview =
      `Complete browser-analyzed study guide for "${meta.title}" by ${meta.channel} ` +
      `(${formatTimestamp(duration)}), divided into ${topics.length} chronological topics. ` +
      (topTerms ? `Key recurring concepts: ${topTerms}. ` : "") +
      `Every section includes clickable YouTube timestamps and extracted key points.`;

    const warnings = [
      "Analyzed using Offline Browser Mode (no API key used). Add a free Gemini API key in Settings " +
      "for full AI rewriting, visual slide reading, code/formula blocks, comparison tables, and Q&A."
    ];

    return normalizeAnalysis(
      {
        overview,
        key_highlights: highlights.slice(0, 10),
        audience_and_prerequisites: `Viewers studying ${meta.channel}'s coverage of ${meta.title}.`,
        topics,
        glossary,
        action_items: [
          "Use clickable timestamps in the Table of Contents to jump straight to any topic on YouTube.",
          "Review the Glossary terms and revisit their first-occurrence timestamps.",
          "Add a Gemini API key in Settings for textbook-quality AI explanations from the video URL alone."
        ],
        cheat_sheet: cheatSheet.slice(0, 12),
        review_questions: topics.slice(0, 6).map((t) => ({
          question: `What is the main focus of "${t.title}" (${formatTimestamp(t.start_time)})?`,
          answer: t.summary
        }))
      },
      { ...meta, duration },
      "local-browser",
      "browser-tfidf-extractive",
      language,
      warnings
    );
  }

  function toMarkdown(record) {
    const { meta, analysis } = record;
    if (analysis.format === "markdown" && analysis.markdown_notes) {
      return [
        `# ${meta.title}`,
        ``,
        `- **Channel:** ${meta.channel}`,
        `- **URL:** ${meta.url}`,
        `- **Duration:** ${formatTimestamp(analysis.duration || meta.duration)}`,
        `- **Mode:** ${analysis.analysis_mode} (${analysis.model_used})`,
        ``,
        analysis.markdown_notes
      ].join("\n");
    }
    const lines = [
      `# ${meta.title}`,
      ``,
      `- **Channel:** ${meta.channel}`,
      `- **URL:** ${meta.url}`,
      `- **Duration:** ${formatTimestamp(analysis.duration || meta.duration)}`,
      `- **Mode:** ${analysis.analysis_mode} (${analysis.model_used})`,
      ``,
      `## Executive Summary`,
      analysis.overview || "",
      ``
    ];
    if (analysis.key_highlights?.length) {
      lines.push("## Key Highlights", ...analysis.key_highlights.map((h) => `- ${h}`), "");
    }
    lines.push("## Table of Contents");
    for (const t of analysis.topics || []) {
      lines.push(`- [${formatTimestamp(t.start_time)}] **${t.number}. ${t.title}** — ${timestampUrl(meta.video_id, t.start_time)}`);
    }
    lines.push("");
    for (const t of analysis.topics || []) {
      lines.push(`## ${t.number}. ${t.title} [${formatTimestamp(t.start_time)} - ${formatTimestamp(t.end_time)}]`);
      if (t.summary) lines.push(`*${t.summary}*`, "");
      if (t.detailed_explanation) lines.push(t.detailed_explanation, "");
      if (t.key_points?.length) lines.push("### Key Points", ...t.key_points.map((k) => `- ${k}`), "");
      for (const ex of t.examples || []) lines.push(`> **Example:** ${ex}`, "");
      for (const cf of t.code_or_formulas || []) lines.push(`**${cf.label}:**`, "```", cf.content, "```", "");
      if (t.takeaway) lines.push(`> **Key Takeaway:** ${t.takeaway}`, "");
    }
    if (analysis.glossary?.length) {
      lines.push("## Glossary", ...analysis.glossary.map((g) => `- **${g.term}** (${formatTimestamp(g.timestamp)}): ${g.definition}`), "");
    }
    if (analysis.cheat_sheet?.length) {
      lines.push("## Quick Revision Cheat Sheet", ...analysis.cheat_sheet.map((c) => `- ${c}`), "");
    }
    if (analysis.review_questions?.length) {
      lines.push("## Review Questions");
      analysis.review_questions.forEach((q, i) => {
        lines.push(`**Q${i + 1}. ${q.question}**`, `> ${q.answer}`, "");
      });
    }
    return lines.join("\n");
  }

  const api = {
    extractVideoId,
    formatTimestamp,
    timestampUrl,
    parseTimestampStr,
    parseTranscript,
    formatTranscriptBlock,
    parseMarkdownOutline,
    extractJsonObject,
    normalizeAnalysis,
    analyzeWithGeminiVideo,
    analyzeWithGeminiTranscript,
    analyzeLocalTranscript,
    toMarkdown
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.YTAnalyzer = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
