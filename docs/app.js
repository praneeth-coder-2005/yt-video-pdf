/* Main UI controller for YT -> PDF Studio (GitHub Pages client-side edition). */
(function () {
  "use strict";

  const SETTINGS_KEY = "yt_pdf_studio_settings_v1";
  const LIBRARY_KEY = "yt_pdf_studio_library_v1";
  const $ = (id) => document.getElementById(id);

  let currentMeta = null;
  let currentRecord = null;
  let currentVisuals = null;
  let previewTimer = null;
  let lastPreviewUrl = "";

  const defaultSettings = {
    mode: "gemini-video",
    geminiKey: "",
    geminiModel: "gemini-3.5-flash-lite",
    detailLevel: "exhaustive",
    videoFps: "0.2",
    language: "English",
    includeVisuals: true,
    includeTranscript: true
  };

  function loadSettings() {
    try {
      const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      const merged = { ...defaultSettings, ...raw };
      if (!merged.geminiModel || merged.geminiModel === "gemini-2.5-flash" || merged.geminiModel === "models/gemini-2.5-flash") {
        merged.geminiModel = "gemini-3.5-flash-lite";
        if (raw.geminiModel) {
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
        }
      }
      return merged;
    } catch {
      return { ...defaultSettings };
    }
  }

  function saveSettings(s) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  }

  function loadLibrary() {
    try {
      const items = JSON.parse(localStorage.getItem(LIBRARY_KEY) || "[]");
      return Array.isArray(items) ? items : [];
    } catch {
      return [];
    }
  }

  function saveLibrary(items) {
    try {
      localStorage.setItem(LIBRARY_KEY, JSON.stringify(items.slice(0, 25)));
    } catch {
      // Trim oldest if quota exceeded
      try {
        localStorage.setItem(LIBRARY_KEY, JSON.stringify(items.slice(0, 8)));
      } catch {
        // ignore storage limit
      }
    }
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function syncSettingsUI() {
    const s = loadSettings();
    $("modeSelect").value = s.mode;
    $("detailSelect").value = s.detailLevel;
    $("fpsSelect").value = String(s.videoFps || "0.2");
    $("langInput").value = s.language;
    $("includeVisuals").checked = s.includeVisuals !== false;
    $("includeTranscript").checked = !!s.includeTranscript;
    $("geminiKey").value = s.geminiKey || "";
    $("geminiModel").value = s.geminiModel || "gemini-3.5-flash-lite";
    $("headerModePill").textContent = s.geminiKey ? "AI Ready · Gemini" : "Offline Mode";
    updateModeHint();
  }

  function updateModeHint() {
    const mode = $("modeSelect").value;
    const hasKey = !!loadSettings().geminiKey;
    const hint = $("modeHint");
    const txWrap = $("transcriptWrap");
    const fpsWrap = $("fpsWrap");
    if (mode === "gemini-video") {
      txWrap.style.display = "none";
      fpsWrap.style.display = "block";
      hint.innerHTML = hasKey
        ? "Reads the <strong>entire YouTube video directly</strong> (slides, code on screen, diagrams & audio). Uses <strong>0.2 fps</strong> by default so longer videos stay within Gemini's Free Tier quota."
        : "<strong>Needs a free Gemini API key</strong> in the Settings tab. Direct video mode works right on GitHub Pages with no backend!";
    } else if (mode === "gemini-transcript") {
      txWrap.style.display = "block";
      fpsWrap.style.display = "none";
      hint.innerHTML = "Paste captions or upload an <strong>.SRT / .VTT / .TXT</strong> transcript below. Uses ~10× fewer tokens than direct video mode!";
    } else {
      txWrap.style.display = "block";
      fpsWrap.style.display = "none";
      hint.innerHTML = "<strong>Zero API key needed!</strong> Paste captions or upload an <strong>.SRT / .VTT / .TXT</strong> transcript below for instant browser-side TF-IDF analysis.";
    }
  }

  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $("panel-" + btn.dataset.tab).classList.add("active");
      if (btn.dataset.tab === "library") renderLibrary();
    });
  });

  $("modeSelect").addEventListener("change", updateModeHint);

  $("saveSettingsBtn").addEventListener("click", () => {
    const s = {
      ...loadSettings(),
      mode: $("modeSelect").value,
      detailLevel: $("detailSelect").value,
      videoFps: $("fpsSelect").value,
      language: $("langInput").value.trim() || "English",
      includeVisuals: $("includeVisuals").checked,
      includeTranscript: $("includeTranscript").checked,
      geminiKey: $("geminiKey").value.trim(),
      geminiModel: $("geminiModel").value.trim() || "gemini-3.5-flash-lite"
    };
    saveSettings(s);
    syncSettingsUI();
    $("savedToast").classList.add("show");
    setTimeout(() => $("savedToast").classList.remove("show"), 2600);
  });

  $("clearKeyBtn").addEventListener("click", () => {
    const s = loadSettings();
    s.geminiKey = "";
    saveSettings(s);
    syncSettingsUI();
  });

  async function fetchYouTubeMeta(rawUrl) {
    const videoId = window.YTAnalyzer.extractVideoId(rawUrl);
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    let title = `YouTube Video (${videoId})`;
    let channel = "YouTube";
    try {
      const oembed = `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`;
      const res = await fetch(oembed);
      if (res.ok) {
        const data = await res.json();
        title = data.title || title;
        channel = data.author_name || channel;
      }
    } catch {
      // ignore oEmbed failure
    }
    return {
      video_id: videoId,
      url,
      title,
      channel,
      thumbnail_url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      duration: 0
    };
  }

  async function handlePreview(rawUrl) {
    if (!rawUrl || rawUrl === lastPreviewUrl) return;
    lastPreviewUrl = rawUrl;
    try {
      const meta = await fetchYouTubeMeta(rawUrl);
      currentMeta = meta;
      $("previewThumb").src = meta.thumbnail_url;
      $("previewTitle").textContent = meta.title;
      $("previewChannel").textContent = meta.channel;
      $("previewCard").classList.add("show");
    } catch {
      currentMeta = null;
      $("previewCard").classList.remove("show");
    }
  }

  $("ytUrl").addEventListener("input", () => {
    clearTimeout(previewTimer);
    const val = $("ytUrl").value.trim();
    if (val.length >= 11) {
      previewTimer = setTimeout(() => handlePreview(val), 400);
    } else {
      lastPreviewUrl = "";
      currentMeta = null;
      $("previewCard").classList.remove("show");
    }
  });

  $("pasteBtn").addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        $("ytUrl").value = text.trim();
        handlePreview(text.trim());
      }
    } catch {
      $("ytUrl").focus();
    }
  });

  $("transcriptFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    $("transcriptInput").value = text;
    $("fileNameLabel").textContent = `Loaded: ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
  });

  function logProgress(msg, pct) {
    const stamp = new Date().toLocaleTimeString([], { hour12: false });
    $("statusMessage").textContent = msg;
    if (typeof pct === "number") {
      $("statusPercent").textContent = `${pct}%`;
      $("progressFill").style.width = `${pct}%`;
    }
    const box = $("logBox");
    box.textContent += (box.textContent ? "\n" : "") + `[${stamp}] ${msg}`;
    box.scrollTop = box.scrollHeight;
  }

  function showError(msg) {
    const el = $("formError");
    if (!msg) {
      el.style.display = "none";
      el.textContent = "";
    } else {
      el.style.display = "block";
      el.textContent = msg;
    }
  }

  $("analyzeBtn").addEventListener("click", async () => {
    showError("");
    const rawUrl = $("ytUrl").value.trim();
    if (!rawUrl) {
      showError("Please paste a YouTube video URL first.");
      return;
    }

    const s = loadSettings();
    const mode = $("modeSelect").value;
    const detailLevel = $("detailSelect").value;
    const videoFps = Number($("fpsSelect").value) || 0.2;
    const language = $("langInput").value.trim() || "English";
    const includeVisuals = $("includeVisuals").checked;
    const includeTranscript = $("includeTranscript").checked;
    const rawTranscript = $("transcriptInput").value.trim();

    saveSettings({ ...s, mode, detailLevel, videoFps: String(videoFps), language, includeVisuals, includeTranscript });

    $("analyzeBtn").disabled = true;
    $("analyzeBtn").classList.add("is-loading");
    $("analyzeBtnLabel").textContent = "Analyzing Video...";
    $("resultCard").style.display = "none";
    $("readerCard").style.display = "none";
    $("progressCard").style.display = "block";
    $("logBox").textContent = "";
    currentVisuals = null;
    logProgress("Validating YouTube URL & fetching video metadata...", 10);

    const started = performance.now();
    try {
      const meta = currentMeta && currentMeta.url.includes(window.YTAnalyzer.extractVideoId(rawUrl))
        ? currentMeta
        : await fetchYouTubeMeta(rawUrl);
      currentMeta = meta;
      logProgress(`Loaded: "${meta.title}" by ${meta.channel}`, 20);

      const segments = rawTranscript ? window.YTAnalyzer.parseTranscript(rawTranscript) : [];
      if (segments.length) {
        logProgress(`Parsed ${segments.length} transcript lines.`, 28);
      }

      let analysis;
      if (mode === "gemini-video") {
        analysis = await window.YTAnalyzer.analyzeWithGeminiVideo({
          meta,
          apiKey: s.geminiKey,
          model: s.geminiModel,
          language,
          detailLevel,
          videoFps,
          includeVisuals,
          onProgress: logProgress
        });
      } else if (mode === "gemini-transcript") {
        analysis = await window.YTAnalyzer.analyzeWithGeminiTranscript({
          meta,
          segments,
          apiKey: s.geminiKey,
          model: s.geminiModel,
          language,
          detailLevel,
          includeVisuals,
          onProgress: logProgress
        });
      } else {
        analysis = window.YTAnalyzer.analyzeLocalTranscript({
          meta,
          segments,
          language,
          detailLevel,
          onProgress: logProgress
        });
      }

      let visualAssets = null;
      if (includeVisuals && analysis.format === "markdown" && analysis.markdown_notes && window.YTPdf.resolveVisuals) {
        visualAssets = await window.YTPdf.resolveVisuals(analysis.markdown_notes, logProgress);
        currentVisuals = visualAssets;
        logProgress(`Embedded ${visualAssets.wikiCount || 0} picture(s) & ${visualAssets.diagramCount || 0} diagram(s).`, 88);
      }

      logProgress(`Analyzed ${analysis.topics.length} sections. Building PDF...`, 90);
      const pdfRes = await window.YTPdf.generateAndDownloadPDF({
        meta,
        analysis,
        segments,
        includeTranscript,
        visualAssets,
        onProgress: logProgress,
        save: true
      });

      const elapsed = ((performance.now() - started) / 1000).toFixed(1);
      const record = {
        id: `${meta.video_id}_${Date.now()}`,
        meta,
        analysis,
        segments: includeTranscript ? segments.slice(0, 1500) : [],
        filename: pdfRes.filename,
        pages: pdfRes.pages,
        wikiCount: visualAssets?.wikiCount || 0,
        diagramCount: visualAssets?.diagramCount || 0,
        elapsed,
        createdAt: new Date().toLocaleString()
      };
      currentRecord = record;
      if (visualAssets) visualAssets._recordId = record.id;

      const lib = loadLibrary().filter((item) => item.id !== record.id);
      lib.unshift(record);
      saveLibrary(lib);

      logProgress(`Done! Downloaded ${pdfRes.filename} (${pdfRes.pages} pages) in ${elapsed}s.`, 100);
      showResult(record);
    } catch (err) {
      showError(err.message || String(err));
      logProgress(`Error: ${err.message || err}`);
    } finally {
      $("analyzeBtn").disabled = false;
      $("analyzeBtn").classList.remove("is-loading");
      $("analyzeBtnLabel").textContent = "Analyze Entire Video & Download PDF";
    }
  });

  function showResult(record) {
    currentRecord = record;
    $("resultTitle").textContent = record.meta.title;
    $("resultChannel").textContent = `${record.meta.channel} · ${window.YTAnalyzer.formatTimestamp(record.analysis.duration || 0)}`;
    const picChip = record.wikiCount ? `<span class="chip">${record.wikiCount} Pictures</span>` : "";
    const diagChip = record.diagramCount ? `<span class="chip">${record.diagramCount} Diagrams</span>` : "";
    $("resultStats").innerHTML = `
      <span class="chip">${record.analysis.topics.length} Sections</span>
      <span class="chip">${record.pages || "?"} Pages</span>
      ${picChip}
      ${diagChip}
      <span class="chip">${escapeHtml(record.analysis.analysis_mode)}</span>
      <span class="chip">${record.elapsed || "-"}s</span>
    `;
    $("resultWarnings").innerHTML = (record.analysis.warnings || [])
      .map((w) => `<div class="note-box">${escapeHtml(w)}</div>`)
      .join("");
    $("resultCard").style.display = "block";
    renderReader(record);
    $("resultCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  $("redownloadPdfBtn").addEventListener("click", async () => {
    if (!currentRecord) return;
    const reuse = currentVisuals && currentVisuals._recordId === currentRecord.id ? currentVisuals : null;
    await window.YTPdf.generateAndDownloadPDF({
      meta: currentRecord.meta,
      analysis: currentRecord.analysis,
      segments: currentRecord.segments || [],
      includeTranscript: $("includeTranscript").checked,
      visualAssets: reuse,
      save: true
    });
  });

  $("downloadMdBtn").addEventListener("click", () => {
    if (!currentRecord) return;
    const md = window.YTAnalyzer.toMarkdown(currentRecord);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = currentRecord.filename.replace(/\.pdf$/i, ".md");
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $("toggleReaderBtn").addEventListener("click", () => {
    const rc = $("readerCard");
    rc.style.display = rc.style.display === "none" ? "block" : "none";
    if (rc.style.display === "block") rc.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  function inlineMd(text) {
    return escapeHtml(text)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*(.+?)\*/g, "<em>$1</em>");
  }

  function renderMarkdownHtml(markdown, meta) {
    const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
    const fmtTs = window.YTAnalyzer.formatTimestamp;
    const ytTsUrl = window.YTAnalyzer.timestampUrl;
    const parseTs = window.YTAnalyzer.parseTimestampStr;
    const h2TsRe = /^##\s+(?:\[?(\d{1,2}:)?(\d{1,2}):(\d{2})(?:\s*[-–—]\s*(?:(\d{1,2}:)?(\d{1,2}):(\d{2})))?\]?\s*)?(.+?)\s*$/;

    const out = [];
    let inCode = false;
    let codeBuf = [];
    let inList = false;
    let tableRows = [];

    const closeList = () => { if (inList) { out.push("</ul>"); inList = false; } };
    const closeTable = () => {
      if (!tableRows.length) return;
      const parsed = tableRows
        .filter((r) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r))
        .map((r) => r.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim()));
      tableRows = [];
      if (parsed.length >= 2) {
        out.push(
          `<div class="reader-table-wrap"><table class="reader-table"><thead><tr>` +
          parsed[0].map((h) => `<th>${inlineMd(h)}</th>`).join("") +
          `</tr></thead><tbody>` +
          parsed.slice(1).map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join("")}</tr>`).join("") +
          `</tbody></table></div>`
        );
      }
    };

    for (const raw of lines) {
      const t = raw.trim();
      if (t.startsWith("```")) {
        closeList(); closeTable();
        if (!inCode) {
          inCode = true;
          codeBuf = [];
          renderMarkdownHtml._lang = t.slice(3).trim().toLowerCase();
        } else {
          if (renderMarkdownHtml._lang === "mermaid") {
            const key = codeBuf.join("\n").trim();
            const diag = currentVisuals?.mermaidMap?.get(key);
            if (diag) {
              out.push(`<figure class="reader-figure"><img src="${diag.dataUrl}" alt="Concept diagram" /><figcaption>Concept Diagram</figcaption></figure>`);
            } else {
              out.push(`<pre class="reader-code">${escapeHtml(key)}</pre>`);
            }
          } else {
            out.push(`<pre class="reader-code">${escapeHtml(codeBuf.join("\n"))}</pre>`);
          }
          inCode = false;
          renderMarkdownHtml._lang = "";
        }
        continue;
      }
      if (inCode) { codeBuf.push(raw); continue; }

      const imgMatch = t.match(/^!\[([^\]]*)\]\(wiki:([^)]+)\)\s*$/i);
      if (imgMatch) {
        closeList(); closeTable();
        const cap = imgMatch[1].trim();
        const topic = imgMatch[2].trim();
        const asset = currentVisuals?.wikiMap?.get(topic.toLowerCase());
        if (asset) {
          out.push(
            `<figure class="reader-figure">` +
            `<img src="${asset.dataUrl}" alt="${escapeHtml(cap || asset.title)}" />` +
            `<figcaption>${escapeHtml(cap || asset.title)} · <a href="${escapeHtml(asset.pageUrl || "#")}" target="_blank" rel="noopener">Wikipedia</a></figcaption>` +
            `</figure>`
          );
        }
        continue;
      }

      if (t.startsWith("|") && t.endsWith("|") && t.split("|").length >= 3) {
        closeList();
        tableRows.push(t);
        continue;
      }
      closeTable();

      if (!t) { closeList(); continue; }
      if (/^---+$/.test(t)) { closeList(); out.push(`<hr style="border:0;border-top:1px solid var(--border);margin:14px 0;">`); continue; }

      if (t.startsWith("# ") && !t.startsWith("## ")) {
        closeList();
        out.push(`<h2 style="color:var(--indigo);font-size:17px;margin:18px 0 8px;">${inlineMd(t.slice(2))}</h2>`);
        continue;
      }
      if (t.startsWith("## ")) {
        closeList();
        const m = t.match(h2TsRe);
        const hasStart = m && m[2] !== undefined && m[3] !== undefined;
        const startSec = hasStart ? parseTs(`${m[1] || ""}${m[2]}:${m[3]}`) : 0;
        const hasEnd = m && m[5] !== undefined && m[6] !== undefined;
        const endSec = hasEnd ? parseTs(`${m[4] || ""}${m[5]}:${m[6]}`) : startSec + 60;
        const title = (m ? m[7] : t.slice(3)).replace(/^[-–—:|•\s]+/, "").trim();
        const badge = hasStart
          ? `<a class="ts-badge" href="${ytTsUrl(meta.video_id, startSec)}" target="_blank" rel="noopener">${fmtTs(startSec)}${hasEnd ? " – " + fmtTs(endSec) : ""}</a>`
          : "";
        out.push(`<div class="reader-section" style="margin-bottom:8px;padding:10px 14px;"><div class="reader-head" style="margin:0;"><h3>${inlineMd(title)}</h3>${badge}</div></div>`);
        continue;
      }
      if (/^#{3,4}\s+/.test(t)) {
        closeList();
        out.push(`<h4 style="color:var(--indigo-2);margin:10px 0 4px;">${inlineMd(t.replace(/^#{3,4}\s+/, ""))}</h4>`);
        continue;
      }
      if (/^>\s?/.test(t)) {
        closeList();
        const qText = t.replace(/^>\s?/, "");
        const plain = qText.replace(/\*/g, "");
        let cls = "takeaway";
        if (/^\s*(?:MUST REMEMBER|REMEMBER THIS|IMPORTANT FACT)/i.test(plain)) cls = "must-remember";
        else if (/^\s*(?:MEMORY TRICK|MNEMONIC|ANALOGY|QUICK TRICK)/i.test(plain)) cls = "memory-trick";
        else if (/^\s*(?:WATCH OUT|COMMON MISTAKE|WARNING|EXAM TRAP|TRAP)/i.test(plain)) cls = "watch-out";
        else if (/^\s*(?:EXAMPLE|ILLUSTRATION|CASE STUDY)/i.test(plain)) cls = "example";
        out.push(`<div class="reader-callout ${cls}">${inlineMd(qText)}</div>`);
        continue;
      }
      if (/^[-*+]\s+/.test(t) || /^\d+\.\s+/.test(t)) {
        if (!inList) { out.push(`<ul class="reader-ul">`); inList = true; }
        out.push(`<li>${inlineMd(t.replace(/^(?:[-*+]|\d+\.)\s+/, ""))}</li>`);
        continue;
      }
      closeList();
      out.push(`<p class="reader-p">${inlineMd(t)}</p>`);
    }
    closeList(); closeTable();
    if (inCode && codeBuf.length) out.push(`<pre class="reader-code">${escapeHtml(codeBuf.join("\n"))}</pre>`);
    return out.join("");
  }

  function renderReader(record) {
    const { meta, analysis } = record;
    if (analysis.format === "markdown" && analysis.markdown_notes) {
      $("readerContent").innerHTML = renderMarkdownHtml(analysis.markdown_notes, meta);
      return;
    }
    const fmtTs = window.YTAnalyzer.formatTimestamp;
    const ytTsUrl = window.YTAnalyzer.timestampUrl;

    let html = `<p class="reader-p"><strong>Executive Summary:</strong> ${escapeHtml(analysis.overview)}</p>`;
    if (analysis.key_highlights?.length) {
      html += `<ul class="reader-ul">${analysis.key_highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join("")}</ul>`;
    }
    html += `<hr style="border:0;border-top:1px solid var(--border);margin:14px 0;">`;

    for (const t of analysis.topics || []) {
      const yt = ytTsUrl(meta.video_id, t.start_time);
      html += `<div class="reader-section">
        <div class="reader-head">
          <h3>${t.number}. ${escapeHtml(t.title)}</h3>
          <a class="ts-badge" href="${yt}" target="_blank" rel="noopener">${fmtTs(t.start_time)} – ${fmtTs(t.end_time)}</a>
        </div>`;
      if (t.summary) html += `<p class="reader-p"><em>${escapeHtml(t.summary)}</em></p>`;
      if (t.detailed_explanation) {
        html += String(t.detailed_explanation).split(/\n\n+/).map((p) => `<p class="reader-p">${escapeHtml(p)}</p>`).join("");
      }
      if (t.key_points?.length) {
        html += `<ul class="reader-ul">${t.key_points.map((k) => `<li>${escapeHtml(k)}</li>`).join("")}</ul>`;
      }
      for (const cf of t.code_or_formulas || []) {
        html += `<div style="font-size:11.5px;font-weight:700;color:var(--muted);margin-top:6px;">${escapeHtml(cf.label)}</div>
          <pre class="reader-code">${escapeHtml(cf.content)}</pre>`;
      }
      for (const tbl of t.tables || []) {
        html += `<div class="reader-table-wrap"><table class="reader-table">
          <thead><tr>${tbl.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
          <tbody>${tbl.rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>
        </table></div>`;
      }
      if (t.takeaway) {
        html += `<div class="reader-takeaway"><strong>Takeaway:</strong> ${escapeHtml(t.takeaway)}</div>`;
      }
      html += `</div>`;
    }
    $("readerContent").innerHTML = html;
  }

  function renderLibrary() {
    const items = loadLibrary();
    const el = $("historyList");
    if (!items.length) {
      el.innerHTML = '<div class="empty">No study guides saved in this browser yet.</div>';
      return;
    }
    el.innerHTML = items.map((item, i) => `
      <div class="history-item">
        <img src="${escapeHtml(item.meta.thumbnail_url)}" alt="thumb" loading="lazy" />
        <div class="history-body">
          <div class="history-title">${escapeHtml(item.meta.title)}</div>
          <div class="history-meta">${escapeHtml(item.meta.channel)} · ${item.analysis.topics.length} topics · ${item.pages || "?"} pages · ${escapeHtml(item.createdAt || "")}</div>
          <div class="btn-row">
            <button class="btn btn-emerald btn-sm" data-action="dl" data-idx="${i}">Download PDF</button>
            <button class="btn btn-secondary btn-sm" data-action="open" data-idx="${i}">Read</button>
            <button class="btn btn-danger btn-sm" data-action="del" data-idx="${i}">Delete</button>
          </div>
        </div>
      </div>
    `).join("");

    el.querySelectorAll("button[data-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.idx);
        const list = loadLibrary();
        const item = list[idx];
        if (!item) return;
        if (btn.dataset.action === "del") {
          list.splice(idx, 1);
          saveLibrary(list);
          renderLibrary();
        } else if (btn.dataset.action === "open") {
          document.querySelector('.tab-btn[data-tab="analyze"]').click();
          showResult(item);
          $("readerCard").style.display = "block";
        } else if (btn.dataset.action === "dl") {
          await window.YTPdf.generateAndDownloadPDF({
            meta: item.meta,
            analysis: item.analysis,
            segments: item.segments || [],
            includeTranscript: !!item.segments?.length,
            save: true
          });
        }
      });
    });
  }

  $("refreshHistoryBtn").addEventListener("click", renderLibrary);
  syncSettingsUI();
})();
