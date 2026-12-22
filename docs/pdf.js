/* Client-side publication-quality PDF generator using jsPDF + AutoTable.
 * Matches the editorial indigo/slate study-guide design of the Python backend.
 */
(function (root) {
  "use strict";

  const C = {
    indigo: [30, 58, 138],
    indigoMid: [37, 99, 235],
    indigoLight: [239, 246, 255],
    crimson: [220, 38, 38],
    mint: [5, 150, 105],
    mintBg: [236, 253, 245],
    amber: [217, 119, 6],
    amberBg: [255, 251, 235],
    slateBg: [241, 245, 249],
    slateDark: [15, 23, 42],
    codeText: [226, 232, 240],
    text: [30, 41, 59],
    muted: [100, 116, 139],
    border: [203, 213, 225],
    white: [255, 255, 255],
    zebra: [248, 250, 252]
  };

  function cleanText(raw) {
    return String(raw || "")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/__(.+?)__/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/→/g, "->")
      .replace(/←/g, "<-")
      .replace(/⇒/g, "=>")
      .replace(/≤/g, "<=")
      .replace(/≥/g, ">=")
      .replace(/≠/g, "!=")
      .replace(/≈/g, "~=")
      .replace(/×/g, "x")
      .replace(/–|—/g, " - ")
      .replace(/[•◦▪▸►]/g, "-")
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/…/g, "...")
      .replace(/[\u00a0]/g, " ")
      .replace(/[^\x09\x0A\x20-\x7E\xA1-\xFF]/g, "")
      .trim();
  }

  function safeFilename(title, videoId) {
    const slug = String(title || "video")
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 52) || "youtube_study_guide";
    return `${slug}_${videoId || "notes"}.pdf`;
  }

  async function fetchThumbnailDataUrl(videoId) {
    const urls = [
      `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
    ];
    for (const url of urls) {
      try {
        const res = await fetch(url, { mode: "cors" });
        if (!res.ok) continue;
        const blob = await res.blob();
        if (blob.size < 2048) continue;
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        return { dataUrl, size: blob.size };
      } catch {
        // continue
      }
    }
    return null;
  }

  function buildDoc({ meta, analysis, segments, includeTranscript, thumbDataUrl, tocPages }) {
    const { jsPDF } = root.jspdf;
    const doc = new jsPDF({ orientation: "p", unit: "mm", format: "a4" });
    const W = doc.internal.pageSize.getWidth();
    const H = doc.internal.pageSize.getHeight();
    const L = 16;
    const R = 16;
    const CW = W - L - R;
    const BOTTOM = H - 17;

    let y = 18;
    const recordedPages = {};
    const fmtTs = root.YTAnalyzer.formatTimestamp;
    const ytTsUrl = root.YTAnalyzer.timestampUrl;

    const ensureSpace = (needed) => {
      if (y + needed > BOTTOM) {
        doc.addPage();
        y = 18;
      }
    };

    const drawCallout = (title, bodyText, bg, accent, fontSize = 9.0) => {
      const body = cleanText(bodyText);
      if (!body) return;
      const innerW = CW - 11;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(fontSize);
      const lines = doc.splitTextToSize(body, innerW);
      const lineH = fontSize * 0.48;
      const h = 8.5 + lines.length * lineH + 2.8;

      if (h > 105) {
        ensureSpace(20);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(...accent);
        doc.text(cleanText(title).toUpperCase(), L, y + 4);
        y += 7;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(fontSize);
        doc.setTextColor(...C.text);
        for (const ln of lines) {
          ensureSpace(lineH + 2);
          doc.text(ln, L, y);
          y += lineH;
        }
        y += 3;
        return;
      }

      ensureSpace(h + 2);
      doc.setFillColor(...bg);
      doc.rect(L, y, CW, h, "F");
      doc.setFillColor(...accent);
      doc.rect(L, y, 1.8, h, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.6);
      doc.setTextColor(...accent);
      doc.text(cleanText(title).toUpperCase(), L + 5.2, y + 4.8);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(fontSize);
      doc.setTextColor(...C.text);
      doc.text(lines, L + 5.2, y + 9.2);
      y += h + 3.2;
    };

    const drawBullets = (items, color = C.indigoMid, fontSize = 9.0) => {
      const lineH = fontSize * 0.49;
      for (const item of items || []) {
        const text = cleanText(item);
        if (!text) continue;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(fontSize);
        const lines = doc.splitTextToSize(text, CW - 6);
        ensureSpace(Math.min(lines.length * lineH + 2.5, 45));
        doc.setFillColor(...color);
        doc.rect(L + 1.6, y - 2.3, 1.5, 1.5, "F");
        doc.setTextColor(...C.text);
        for (let i = 0; i < lines.length; i++) {
          if (i > 0) ensureSpace(lineH + 1.5);
          doc.text(lines[i], L + 5.6, y);
          y += lineH;
        }
        y += 1.4;
      }
    };

    const drawCodeBlock = (label, content) => {
      const code = String(content || "").replace(/\r\n/g, "\n").trim();
      if (!code) return;
      doc.setFont("courier", "normal");
      doc.setFontSize(7.7);
      const lineH = 3.9;
      const wrapped = [];
      for (const rawLine of code.split("\n")) {
        const parts = doc.splitTextToSize(rawLine || " ", CW - 8);
        wrapped.push(...parts);
      }
      const boxH = 8 + wrapped.length * lineH + 3;
      if (boxH > 120) {
        for (let i = 0; i < wrapped.length; i += 28) {
          drawCodeBlock(i === 0 ? label : `${label} (cont.)`, wrapped.slice(i, i + 28).join("\n"));
        }
        return;
      }
      ensureSpace(boxH + 2);
      doc.setFillColor(...C.slateDark);
      doc.rect(L, y, CW, boxH, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.1);
      doc.setTextColor(148, 163, 184);
      doc.text(cleanText(label).toUpperCase(), L + 4, y + 4.8);
      doc.setFont("courier", "normal");
      doc.setFontSize(7.7);
      doc.setTextColor(...C.codeText);
      let cy = y + 9.2;
      for (const line of wrapped) {
        doc.text(line, L + 4, cy);
        cy += lineH;
      }
      y += boxH + 3.4;
    };

    const drawSectionBanner = (eyebrow, title, badgeText = "", badgeUrl = "") => {
      ensureSpace(24);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12.8);
      const titleLines = doc.splitTextToSize(cleanText(title), CW - 9);
      const boxH = Math.max(14.5, 8.5 + titleLines.length * 5.4);
      doc.setFillColor(...C.slateBg);
      doc.rect(L, y, CW, boxH, "F");
      doc.setFillColor(...C.indigo);
      doc.rect(L, y, 2.2, boxH, "F");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.2);
      doc.setTextColor(...C.indigoMid);
      doc.text(cleanText(eyebrow).toUpperCase(), L + 5.2, y + 4.8);

      if (badgeText) {
        doc.setFont("courier", "bold");
        doc.setFontSize(7.1);
        const bw = Math.max(23, doc.getTextWidth(badgeText) + 5);
        const bx = L + CW - bw - 3;
        doc.setFillColor(...C.crimson);
        doc.rect(bx, y + 1.8, bw, 5.2, "F");
        doc.setTextColor(...C.white);
        doc.text(badgeText, bx + bw / 2, y + 5.4, { align: "center" });
        if (badgeUrl) doc.link(bx, y + 1.8, bw, 5.2, { url: badgeUrl });
      }

      doc.setFont("helvetica", "bold");
      doc.setFontSize(12.6);
      doc.setTextColor(...C.slateDark);
      doc.text(titleLines, L + 5.2, y + 10.6);
      y += boxH + 3.8;
    };

    // ==================== PAGE 1: COVER ====================
    doc.setFillColor(...C.indigo);
    doc.rect(0, 0, W, 34, "F");
    doc.setFillColor(...C.crimson);
    doc.rect(0, 34, W, 1.6, "F");

    const modeLabels = {
      "gemini-video": "AI MULTIMODAL (VIDEO + AUDIO)",
      "gemini-transcript": "AI DEEP ANALYSIS (GEMINI)",
      "local-browser": "OFFLINE BROWSER EXTRACTIVE ANALYSIS"
    };
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.2);
    doc.setTextColor(191, 219, 254);
    doc.text("COMPLETE YOUTUBE VIDEO STUDY GUIDE", L, 13);
    doc.setFontSize(15.5);
    doc.setTextColor(...C.white);
    doc.text(modeLabels[analysis.analysis_mode] || "VIDEO STUDY GUIDE", L, 24);

    y = 42;
    if (thumbDataUrl) {
      try {
        const imgW = 124;
        const imgH = 70;
        const imgX = (W - imgW) / 2;
        doc.setDrawColor(...C.border);
        doc.rect(imgX - 0.6, y - 0.6, imgW + 1.2, imgH + 1.2, "D");
        doc.addImage(thumbDataUrl, "JPEG", imgX, y, imgW, imgH);
        y += imgH + 8;
      } catch {
        y += 3;
      }
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(19.5);
    doc.setTextColor(...C.slateDark);
    const mainTitleLines = doc.splitTextToSize(cleanText(meta.title), CW);
    doc.text(mainTitleLines, L, y);
    y += mainTitleLines.length * 7.8 + 2.5;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(...C.indigoMid);
    doc.text(cleanText(meta.channel || "YouTube Channel"), L, y);
    y += 5.5;
    doc.setFont("courier", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...C.muted);
    doc.textWithLink(meta.url, L, y, { url: meta.url });
    y += 7;

    const stats = [
      ["DURATION", fmtTs(analysis.duration || meta.duration || 0)],
      ["TOPICS", String((analysis.topics || []).length)],
      ["MODE", analysis.analysis_mode || "auto"],
      ["LANGUAGE", analysis.language || "English"],
      ["TRANSCRIPT", segments && segments.length ? `${segments.length} lines` : "Direct Video"],
      ["GENERATED", new Date().toLocaleDateString()]
    ];
    const cw3 = CW / 3;
    const ch = 13;
    for (let i = 0; i < stats.length; i++) {
      const gx = L + (i % 3) * cw3;
      const gy = y + Math.floor(i / 3) * ch;
      doc.setFillColor(...C.slateBg);
      doc.setDrawColor(...C.border);
      doc.rect(gx, gy, cw3 - 1.6, ch - 1.6, "FD");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(6.6);
      doc.setTextColor(...C.muted);
      doc.text(stats[i][0], gx + 3, gy + 4.3);
      doc.setFontSize(8.8);
      doc.setTextColor(...C.slateDark);
      doc.text(cleanText(stats[i][1]).slice(0, 26), gx + 3, gy + 9.2);
    }
    y += ch * 2 + 5;

    if (analysis.overview) drawCallout("Executive Summary", analysis.overview, C.indigoLight, C.indigoMid, 9.2);
    if (analysis.audience_and_prerequisites) {
      ensureSpace(16);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.8);
      doc.setTextColor(...C.muted);
      doc.text("WHO THIS GUIDE IS FOR", L, y);
      y += 4.5;
      doc.setFont("helvetica", "italic");
      doc.setFontSize(8.8);
      doc.setTextColor(...C.text);
      const audLines = doc.splitTextToSize(cleanText(analysis.audience_and_prerequisites), CW);
      doc.text(audLines, L, y);
      y += audLines.length * 4.5 + 3;
    }
    for (const warn of (analysis.warnings || []).slice(0, 1)) {
      drawCallout("Analysis Note", warn, C.amberBg, C.amber, 7.8);
    }

    // ==================== PAGE 2: TABLE OF CONTENTS ====================
    doc.addPage();
    y = 20;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.setTextColor(...C.indigo);
    doc.text("TABLE OF CONTENTS", L, y);
    doc.setDrawColor(...C.indigo);
    doc.setLineWidth(0.6);
    doc.line(L, y + 2, L + 48, y + 2);
    y += 9;

    const tocEntries = [];
    for (const t of analysis.topics || []) {
      tocEntries.push({
        key: `topic_${t.number}`,
        label: `${String(t.number).padStart(2, "0")}. ${t.title}`,
        ts: fmtTs(t.start_time),
        yt: ytTsUrl(meta.video_id, t.start_time),
        isMajor: false
      });
    }
    if (analysis.glossary?.length) tocEntries.push({ key: "glossary", label: "Glossary & Key Terms", ts: "", yt: "", isMajor: true });
    if (analysis.action_items?.length || analysis.cheat_sheet?.length) tocEntries.push({ key: "cheatsheet", label: "Action Items & Quick Revision Cheat Sheet", ts: "", yt: "", isMajor: true });
    if (analysis.review_questions?.length) tocEntries.push({ key: "quiz", label: "Self-Check Review Questions", ts: "", yt: "", isMajor: true });
    if (includeTranscript && segments?.length) tocEntries.push({ key: "transcript", label: "Appendix: Full Timestamped Transcript", ts: `${segments.length} lines`, yt: "", isMajor: true });

    for (const entry of tocEntries) {
      ensureSpace(8);
      const pg = tocPages?.[entry.key];
      doc.setFont("helvetica", entry.isMajor ? "bold" : "normal");
      doc.setFontSize(9.2);
      doc.setTextColor(...(entry.isMajor ? C.indigo : C.slateDark));
      const shortLbl = cleanText(entry.label).slice(0, 72);
      if (pg) {
        doc.textWithLink(shortLbl, L, y, { pageNumber: pg });
      } else {
        doc.text(shortLbl, L, y);
      }

      if (entry.ts) {
        doc.setFont("courier", "normal");
        doc.setFontSize(7.8);
        doc.setTextColor(...(entry.yt ? C.crimson : C.muted));
        if (entry.yt) {
          doc.textWithLink(entry.ts, W - R - 18, y, { align: "right", url: entry.yt });
        } else {
          doc.text(entry.ts, W - R - 18, y, { align: "right" });
        }
      }

      if (pg) {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.4);
        doc.setTextColor(...C.muted);
        doc.textWithLink(`p. ${pg}`, W - R, y, { align: "right", pageNumber: pg });
      }

      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.15);
      doc.line(L, y + 2, W - R, y + 2);
      y += 6.8;
    }

    if (analysis.key_highlights?.length) {
      y += 6;
      ensureSpace(22);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12.5);
      doc.setTextColor(...C.indigo);
      doc.text("KEY HIGHLIGHTS AT A GLANCE", L, y);
      y += 6.5;
      drawBullets(analysis.key_highlights, C.crimson, 8.8);
    }

    // ==================== TOPICS ====================
    const topics = analysis.topics || [];
    for (const t of topics) {
      doc.addPage();
      y = 19;
      recordedPages[`topic_${t.number}`] = doc.getNumberOfPages();
      const tsRange = `${fmtTs(t.start_time)} - ${fmtTs(t.end_time)}`;
      const ytLink = ytTsUrl(meta.video_id, t.start_time);

      drawSectionBanner(`Topic ${String(t.number).padStart(2, "0")} of ${String(topics.length).padStart(2, "0")}`, t.title, tsRange, ytLink);

      doc.setFont("helvetica", "italic");
      doc.setFontSize(7.8);
      doc.setTextColor(...C.indigoMid);
      doc.textWithLink(`Watch on YouTube: ${ytLink}`, L, y, { url: ytLink });
      y += 5.5;

      if (t.summary) {
        doc.setFont("helvetica", "italic");
        doc.setFontSize(9.5);
        doc.setTextColor(51, 65, 85);
        const sLines = doc.splitTextToSize(cleanText(t.summary), CW);
        doc.text(sLines, L, y);
        y += sLines.length * 4.7 + 3.2;
      }

      if (t.detailed_explanation) {
        ensureSpace(14);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(...C.indigo);
        doc.text("DETAILED EXPLANATION", L, y);
        y += 5.2;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9.2);
        doc.setTextColor(...C.text);
        for (const para of String(t.detailed_explanation).split(/\n\n+/)) {
          const pLines = doc.splitTextToSize(cleanText(para), CW);
          for (const pl of pLines) {
            ensureSpace(5.5);
            doc.text(pl, L, y);
            y += 4.7;
          }
          y += 2.2;
        }
      }

      if (t.key_points?.length) {
        ensureSpace(14);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(...C.indigo);
        doc.text("KEY POINTS", L, y);
        y += 5.2;
        drawBullets(t.key_points, C.indigoMid, 9.0);
        y += 1.8;
      }

      for (const st of t.subtopics || []) {
        ensureSpace(16);
        const stTs = fmtTs(st.timestamp ?? t.start_time);
        const stUrl = ytTsUrl(meta.video_id, st.timestamp ?? t.start_time);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        doc.setTextColor(...C.slateDark);
        doc.text(cleanText(st.title), L, y);
        doc.setFont("courier", "bold");
        doc.setFontSize(7.6);
        doc.setTextColor(...C.crimson);
        doc.textWithLink(`[${stTs}]`, W - R, y, { align: "right", url: stUrl });
        y += 5.2;
        if (st.explanation) {
          doc.setFont("helvetica", "normal");
          doc.setFontSize(9);
          doc.setTextColor(...C.text);
          const eLines = doc.splitTextToSize(cleanText(st.explanation), CW);
          for (const el of eLines) {
            ensureSpace(5);
            doc.text(el, L, y);
            y += 4.5;
          }
          y += 1.8;
        }
        if (st.bullets?.length) drawBullets(st.bullets, C.muted, 8.6);
        y += 1.5;
      }

      for (const ex of t.examples || []) drawCallout("Example / Illustration", ex, C.amberBg, C.amber, 8.7);
      for (const cf of t.code_or_formulas || []) drawCodeBlock(cf.label || "Reference", cf.content);

      for (const tbl of t.tables || []) {
        if (!tbl.headers?.length || !tbl.rows?.length || typeof doc.autoTable !== "function") continue;
        ensureSpace(24);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.8);
        doc.setTextColor(...C.indigo);
        doc.text(cleanText(tbl.title || "Comparison"), L, y);
        y += 2.5;
        doc.autoTable({
          startY: y,
          head: [tbl.headers.map(cleanText)],
          body: tbl.rows.map((r) => r.map(cleanText)),
          margin: { left: L, right: R },
          headStyles: { fillColor: C.indigo, textColor: C.white, fontSize: 8 },
          bodyStyles: { fontSize: 8, textColor: C.text },
          alternateRowStyles: { fillColor: C.zebra }
        });
        y = doc.lastAutoTable.finalY + 5;
      }

      if (t.takeaway) drawCallout("Key Takeaway", t.takeaway, C.mintBg, C.mint, 9.0);
    }

    // ==================== GLOSSARY ====================
    if (analysis.glossary?.length) {
      doc.addPage();
      y = 19;
      recordedPages.glossary = doc.getNumberOfPages();
      drawSectionBanner("Reference", "Glossary & Key Terms");
      for (const g of analysis.glossary) {
        ensureSpace(14);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9.5);
        doc.setTextColor(...C.indigo);
        doc.text(cleanText(g.term), L, y);
        if (g.timestamp) {
          doc.setFont("courier", "bold");
          doc.setFontSize(7.6);
          doc.setTextColor(...C.crimson);
          doc.textWithLink(`[${fmtTs(g.timestamp)}]`, W - R, y, { align: "right", url: ytTsUrl(meta.video_id, g.timestamp) });
        }
        y += 4.6;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.8);
        doc.setTextColor(...C.text);
        const dLines = doc.splitTextToSize(cleanText(g.definition), CW);
        doc.text(dLines, L, y);
        y += dLines.length * 4.3 + 2.5;
        doc.setDrawColor(226, 232, 240);
        doc.line(L, y - 1, W - R, y - 1);
        y += 2.2;
      }
    }

    // ==================== ACTION ITEMS & CHEAT SHEET ====================
    if (analysis.action_items?.length || analysis.cheat_sheet?.length) {
      doc.addPage();
      y = 19;
      recordedPages.cheatsheet = doc.getNumberOfPages();
      drawSectionBanner("Quick Revision", "Action Items & Cheat Sheet");
      if (analysis.action_items?.length) {
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9);
        doc.setTextColor(...C.indigo);
        doc.text("ACTION ITEMS / NEXT STEPS", L, y);
        y += 5.5;
        drawBullets(analysis.action_items, C.mint, 9.0);
        y += 4;
      }
      if (analysis.cheat_sheet?.length) {
        ensureSpace(16);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9);
        doc.setTextColor(...C.indigo);
        doc.text("RAPID REVISION CHEAT SHEET", L, y);
        y += 5.5;
        drawBullets(analysis.cheat_sheet, C.indigoMid, 8.9);
      }
    }

    // ==================== REVIEW QUESTIONS ====================
    if (analysis.review_questions?.length) {
      doc.addPage();
      y = 19;
      recordedPages.quiz = doc.getNumberOfPages();
      drawSectionBanner("Self-Test", "Review Questions & Answers");
      analysis.review_questions.forEach((qa, idx) => {
        ensureSpace(20);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9.5);
        doc.setTextColor(...C.slateDark);
        const qLines = doc.splitTextToSize(cleanText(`Q${idx + 1}. ${qa.question}`), CW);
        doc.text(qLines, L, y);
        y += qLines.length * 4.7 + 2;
        drawCallout("Answer", qa.answer, C.indigoLight, C.indigoMid, 8.7);
      });
    }

    // ==================== FULL TRANSCRIPT APPENDIX ====================
    if (includeTranscript && segments?.length) {
      doc.addPage();
      y = 19;
      recordedPages.transcript = doc.getNumberOfPages();
      drawSectionBanner("Appendix", "Complete Timestamped Transcript", `${segments.length} lines`);
      let bStart = -1;
      let buf = [];
      const flush = () => {
        if (!buf.length) return;
        const text = cleanText(buf.join(" "));
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.0);
        const lines = doc.splitTextToSize(text, CW - 21);
        ensureSpace(Math.min(lines.length * 3.9 + 2, 40));
        doc.setFont("courier", "normal");
        doc.setFontSize(7.2);
        doc.setTextColor(...C.crimson);
        doc.textWithLink(`[${fmtTs(bStart)}]`, L, y, { url: ytTsUrl(meta.video_id, bStart) });
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.0);
        doc.setTextColor(...C.text);
        doc.text(lines, L + 21, y);
        y += lines.length * 3.9 + 1.5;
        buf = [];
      };
      for (const seg of segments) {
        if (!seg.text) continue;
        if (bStart < 0) bStart = seg.start;
        else if (seg.start - bStart >= 25 || buf.join(" ").length >= 240) {
          flush();
          bStart = seg.start;
        }
        buf.push(seg.text);
      }
      flush();
    }

    // ==================== RUNNING HEADERS & FOOTERS ====================
    const totalPages = doc.getNumberOfPages();
    const shortHeader = cleanText(meta.title).slice(0, 76);
    for (let p = 2; p <= totalPages; p++) {
      doc.setPage(p);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.4);
      doc.setTextColor(...C.muted);
      doc.text(shortHeader, L, 10);
      doc.setFont("helvetica", "normal");
      doc.text("VIDEO STUDY GUIDE", W - R, 10, { align: "right" });
      doc.setDrawColor(...C.border);
      doc.setLineWidth(0.2);
      doc.line(L, 12.2, W - R, 12.2);

      doc.line(L, H - 12.5, W - R, H - 12.5);
      doc.text(cleanText(meta.channel || "YouTube").slice(0, 50), L, H - 8.2);
      doc.text(`Page ${p} of ${totalPages}`, W - R, H - 8.2, { align: "right" });
    }

    return { doc, recordedPages, totalPages };
  }

  async function generateAndDownloadPDF({ meta, analysis, segments = [], includeTranscript = true, save = true }) {
    if (!root.jspdf || !root.jspdf.jsPDF) {
      throw new Error("PDF library (jsPDF) failed to load. Please check your internet connection and reload.");
    }
    const thumb = meta.video_id ? await fetchThumbnailDataUrl(meta.video_id) : null;
    const thumbDataUrl = thumb?.dataUrl || null;

    // Two-pass build for exact TOC page numbers
    const pass1 = buildDoc({ meta, analysis, segments, includeTranscript, thumbDataUrl, tocPages: null });
    const pass2 = buildDoc({ meta, analysis, segments, includeTranscript, thumbDataUrl, tocPages: pass1.recordedPages });
    const filename = safeFilename(meta.title, meta.video_id);
    if (save) {
      pass2.doc.save(filename);
    }
    return { filename, pages: pass2.totalPages };
  }

  root.YTPdf = { generateAndDownloadPDF, safeFilename };
})(typeof window !== "undefined" ? window : globalThis);
