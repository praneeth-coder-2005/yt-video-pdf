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

  function buildMarkdownDoc({ meta, analysis, segments, includeTranscript, thumbDataUrl, visualAssets, tocPages }) {
    const { jsPDF } = root.jspdf;
    const doc = new jsPDF({ orientation: "p", unit: "mm", format: "a4" });
    const W = doc.internal.pageSize.getWidth();
    const H = doc.internal.pageSize.getHeight();
    const L = 15;
    const R = 15;
    const CW = W - L - R;
    const BOTTOM = H - 17;

    let y = 18;
    const recordedPages = {};
    const fmtTs = root.YTAnalyzer.formatTimestamp;
    const ytTsUrl = root.YTAnalyzer.timestampUrl;
    const parseTs = root.YTAnalyzer.parseTimestampStr;

    const ensureSpace = (needed) => {
      if (y + needed > BOTTOM) {
        doc.addPage();
        y = 18;
      }
    };

    const drawCodeBox = (langLabel, codeLines) => {
      const lineH = 3.85;
      doc.setFont("courier", "normal");
      doc.setFontSize(7.6);
      const wrapped = [];
      for (const rl of codeLines) {
        const clean = String(rl || "").replace(/[^\x09\x20-\x7E]/g, "");
        const parts = doc.splitTextToSize(clean || " ", CW - 8);
        wrapped.push(...parts);
      }
      if (!wrapped.length) return;
      const maxPerBox = 30;
      for (let i = 0; i < wrapped.length; i += maxPerBox) {
        const chunk = wrapped.slice(i, i + maxPerBox);
        const h = 7.5 + chunk.length * lineH + 3;
        ensureSpace(Math.min(h + 2, 125));
        doc.setFillColor(...C.slateDark);
        doc.rect(L, y, CW, h, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.9);
        doc.setTextColor(148, 163, 184);
        const hdr = (langLabel ? langLabel.toUpperCase() : "CODE / FORMULA") + (i > 0 ? " (CONT.)" : "");
        doc.text(hdr, L + 4, y + 4.4);
        doc.setFont("courier", "normal");
        doc.setFontSize(7.6);
        doc.setTextColor(...C.codeText);
        let cy = y + 8.7;
        for (const wl of chunk) {
          doc.text(wl, L + 4, cy);
          cy += lineH;
        }
        y += h + 3.0;
      }
    };

    const drawQuoteBox = (text) => {
      const body = cleanText(text);
      if (!body) return;
      const styles = [
        { re: /^\s*(?:MUST REMEMBER|REMEMBER THIS|IMPORTANT FACT)\s*:?\s*/i, label: "MUST REMEMBER", bg: [254, 242, 242], accent: [220, 38, 38] },
        { re: /^\s*(?:MEMORY TRICK|MNEMONIC|ANALOGY|QUICK TRICK)\s*:?\s*/i, label: "MEMORY TRICK", bg: [245, 243, 255], accent: [124, 58, 237] },
        { re: /^\s*(?:WATCH OUT|COMMON MISTAKE|WARNING|EXAM TRAP|TRAP)\s*:?\s*/i, label: "WATCH OUT", bg: C.amberBg, accent: C.amber },
        { re: /^\s*(?:EXAMPLE|ILLUSTRATION|CASE STUDY)\s*:?\s*/i, label: "EXAMPLE", bg: C.indigoLight, accent: C.indigoMid },
        { re: /^\s*(?:KEY TAKEAWAY|TAKEAWAY|SUMMARY|ANSWER|BOTTOM LINE)\s*:?\s*/i, label: "KEY TAKEAWAY", bg: C.mintBg, accent: C.mint }
      ];
      let chosen = { label: "NOTE", bg: C.mintBg, accent: C.mint };
      let content = body;
      for (const st of styles) {
        if (st.re.test(body)) {
          chosen = st;
          content = body.replace(st.re, "").trim() || body;
          break;
        }
      }
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.8);
      const lines = doc.splitTextToSize(content, CW - 11);
      const lineH = 4.35;
      const h = 9.0 + lines.length * lineH + 2.4;
      if (h > 95) {
        ensureSpace(14);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7.4);
        doc.setTextColor(...chosen.accent);
        doc.text(chosen.label, L, y);
        y += 4.5;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.8);
        doc.setTextColor(...C.text);
        for (const ln of lines) {
          ensureSpace(lineH + 1.5);
          doc.text(ln, L + 3, y);
          y += lineH;
        }
        y += 2.5;
        return;
      }
      ensureSpace(h + 2);
      doc.setFillColor(...chosen.bg);
      doc.rect(L, y, CW, h, "F");
      doc.setFillColor(...chosen.accent);
      doc.rect(L, y, 2.0, h, "F");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.2);
      doc.setTextColor(...chosen.accent);
      doc.text(chosen.label, L + 5.2, y + 4.8);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.8);
      doc.setTextColor(...C.text);
      doc.text(lines, L + 5.2, y + 9.4);
      y += h + 3.0;
    };

    const drawFigureCard = (asset, captionText, sourceLabel = "") => {
      if (!asset || !asset.dataUrl || !asset.width || !asset.height) return;
      const maxW = CW - 10;
      const maxH = 74;
      const ratio = asset.width / asset.height;
      let drawW = maxW;
      let drawH = drawW / ratio;
      if (drawH > maxH) {
        drawH = maxH;
        drawW = drawH * ratio;
      }
      const cap = cleanText(captionText || asset.title || "Visual Reference");
      doc.setFont("helvetica", "italic");
      doc.setFontSize(7.8);
      const capLines = doc.splitTextToSize(cap + (sourceLabel ? ` (${sourceLabel})` : ""), CW - 8);
      const boxH = drawH + 8 + capLines.length * 3.8;

      ensureSpace(boxH + 4);
      doc.setFillColor(...C.white);
      doc.setDrawColor(...C.border);
      doc.setLineWidth(0.3);
      doc.rect(L, y, CW, boxH, "FD");

      const imgX = L + (CW - drawW) / 2;
      const imgY = y + 3.5;
      try {
        doc.addImage(asset.dataUrl, asset.format || "PNG", imgX, imgY, drawW, drawH);
      } catch {
        return;
      }

      doc.setFont("helvetica", "italic");
      doc.setFontSize(7.7);
      doc.setTextColor(...C.muted);
      const capY = imgY + drawH + 4.8;
      doc.text(capLines, L + CW / 2, capY, { align: "center" });
      if (asset.pageUrl) {
        doc.link(L + 4, capY - 3, CW - 8, capLines.length * 3.8 + 1, { url: asset.pageUrl });
      }
      y += boxH + 3.8;
    };

    const drawRichParagraph = (rawText, xStart = L, maxW = CW, fontSize = 9.1, lineH = 4.65) => {
      const text = String(rawText || "")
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
      if (!text) return;

      // Tokenize **bold** spans cleanly for true inline bold rendering
      const segs = [];
      const re = /\*\*(.+?)\*\*/g;
      let lastIdx = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (m.index > lastIdx) segs.push({ bold: false, str: text.slice(lastIdx, m.index).replace(/\*/g, "") });
        segs.push({ bold: true, str: m[1] });
        lastIdx = re.lastIndex;
      }
      if (lastIdx < text.length) segs.push({ bold: false, str: text.slice(lastIdx).replace(/\*/g, "") });

      // Flatten into words preserving bold state
      const tokens = [];
      for (const seg of segs) {
        const parts = seg.str.split(/(\s+)/);
        for (const p of parts) {
          if (p) tokens.push({ bold: seg.bold, str: p });
        }
      }

      let cx = xStart;
      doc.setFontSize(fontSize);
      doc.setTextColor(...C.text);
      ensureSpace(lineH + 1);
      for (const tk of tokens) {
        doc.setFont("helvetica", tk.bold ? "bold" : "normal");
        const isSpace = /^\s+$/.test(tk.str);
        const w = doc.getTextWidth(tk.str);
        if (!isSpace && cx > xStart && cx + w > xStart + maxW) {
          y += lineH;
          cx = xStart;
          ensureSpace(lineH + 1);
        }
        if (isSpace && cx === xStart) continue;
        // Hard-wrap single extra-long token (e.g. URL)
        if (!isSpace && w > maxW) {
          const splitParts = doc.splitTextToSize(tk.str, maxW);
          for (let si = 0; si < splitParts.length; si++) {
            if (si > 0) {
              y += lineH;
              cx = xStart;
              ensureSpace(lineH + 1);
            }
            doc.text(splitParts[si], cx, y);
            cx += doc.getTextWidth(splitParts[si]);
          }
          continue;
        }
        doc.text(tk.str, cx, y);
        cx += w;
      }
      y += lineH;
    };

    // ==================== PAGE 1: COVER ====================
    doc.setFillColor(...C.indigo);
    doc.rect(0, 0, W, 34, "F");
    doc.setFillColor(...C.crimson);
    doc.rect(0, 34, W, 1.6, "F");

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.2);
    doc.setTextColor(191, 219, 254);
    doc.text("COMPLETE MINUTE-BY-MINUTE STUDY NOTES", L, 13);
    doc.setFontSize(15.5);
    doc.setTextColor(...C.white);
    doc.text(analysis.analysis_mode === "gemini-video" ? "AI MULTIMODAL (VIDEO + AUDIO)" : "AI TRANSCRIPT STUDY GUIDE", L, 24);

    y = 43;
    if (thumbDataUrl) {
      try {
        const imgW = 126;
        const imgH = 71;
        const imgX = (W - imgW) / 2;
        doc.setDrawColor(...C.border);
        doc.rect(imgX - 0.6, y - 0.6, imgW + 1.2, imgH + 1.2, "D");
        doc.addImage(thumbDataUrl, "JPEG", imgX, y, imgW, imgH);
        y += imgH + 9;
      } catch {
        y += 3;
      }
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(19.5);
    doc.setTextColor(...C.slateDark);
    const titleLines = doc.splitTextToSize(cleanText(meta.title), CW);
    doc.text(titleLines, L, y);
    y += titleLines.length * 7.8 + 2.5;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(10.5);
    doc.setTextColor(...C.indigoMid);
    doc.text(cleanText(meta.channel || "YouTube"), L, y);
    y += 5.5;
    doc.setFont("courier", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...C.muted);
    doc.textWithLink(meta.url, L, y, { url: meta.url });
    y += 8;

    const mdWords = analysis.word_count || String(analysis.markdown_notes || "").split(/\s+/).filter(Boolean).length;
    const stats = [
      ["SECTIONS / MINUTES", String((analysis.topics || []).length)],
      ["DURATION", fmtTs(analysis.duration || meta.duration || 0)],
      ["NOTE WORDS", mdWords.toLocaleString()],
      ["MODEL", analysis.model_used || "gemini"],
      ["LANGUAGE", analysis.language || "English"],
      ["GENERATED", new Date().toLocaleDateString()]
    ];
    const cw3 = CW / 3;
    const ch = 13.5;
    for (let i = 0; i < stats.length; i++) {
      const gx = L + (i % 3) * cw3;
      const gy = y + Math.floor(i / 3) * ch;
      doc.setFillColor(...C.slateBg);
      doc.setDrawColor(...C.border);
      doc.rect(gx, gy, cw3 - 1.6, ch - 1.6, "FD");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(6.6);
      doc.setTextColor(...C.muted);
      doc.text(stats[i][0], gx + 3, gy + 4.4);
      doc.setFontSize(8.7);
      doc.setTextColor(...C.slateDark);
      doc.text(cleanText(stats[i][1]).slice(0, 26), gx + 3, gy + 9.4);
    }
    y += ch * 2 + 8;

    if (analysis.overview) {
      drawQuoteBox(`Executive Summary: ${analysis.overview}`);
    }

    // ==================== PAGE 2: TABLE OF CONTENTS ====================
    const tocList = analysis.topics || [];
    if (tocList.length) {
      doc.addPage();
      y = 20;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(15.5);
      doc.setTextColor(...C.indigo);
      doc.text("TABLE OF CONTENTS (MINUTE-BY-MINUTE)", L, y);
      doc.setDrawColor(...C.indigo);
      doc.setLineWidth(0.6);
      doc.line(L, y + 2, L + 52, y + 2);
      y += 9;

      tocList.forEach((t, idx) => {
        ensureSpace(7.5);
        const key = `h2_${idx + 1}`;
        const pg = tocPages?.[key];
        const tsText = t.start_time || t.end_time ? `${fmtTs(t.start_time)}` : "";
        const yt = ytTsUrl(meta.video_id, t.start_time);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.9);
        doc.setTextColor(...C.slateDark);
        const lbl = cleanText(`${idx + 1}. ${t.title}`).slice(0, 74);
        if (pg) doc.textWithLink(lbl, L, y, { pageNumber: pg });
        else doc.text(lbl, L, y);

        if (tsText) {
          doc.setFont("courier", "bold");
          doc.setFontSize(7.6);
          doc.setTextColor(...C.crimson);
          doc.textWithLink(tsText, W - R - 16, y, { align: "right", url: yt });
        }
        if (pg) {
          doc.setFont("helvetica", "bold");
          doc.setFontSize(8.2);
          doc.setTextColor(...C.muted);
          doc.textWithLink(`p. ${pg}`, W - R, y, { align: "right", pageNumber: pg });
        }
        doc.setDrawColor(226, 232, 240);
        doc.setLineWidth(0.15);
        doc.line(L, y + 1.8, W - R, y + 1.8);
        y += 6.2;
      });
    }

    // ==================== MARKDOWN BODY ====================
    doc.addPage();
    y = 19;

    const lines = String(analysis.markdown_notes || "").replace(/\r\n/g, "\n").split("\n");
    let h2Counter = 0;
    let inCode = false;
    let codeLang = "";
    let codeBuf = [];
    let tableRows = [];
    let quoteBuf = [];

    const flushQuote = () => {
      if (quoteBuf.length) {
        drawQuoteBox(quoteBuf.join(" "));
        quoteBuf = [];
      }
    };

    const flushTable = () => {
      if (!tableRows.length) return;
      const parsed = tableRows
        .filter((r) => !/^\s*\|?[\s:|-]+\|?\s*$/.test(r))
        .map((r) => r.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|").map((c) => cleanText(c)));
      tableRows = [];
      if (parsed.length >= 2 && typeof doc.autoTable === "function") {
        ensureSpace(22);
        doc.autoTable({
          startY: y,
          head: [parsed[0]],
          body: parsed.slice(1),
          margin: { left: L, right: R },
          headStyles: { fillColor: C.indigo, textColor: C.white, fontSize: 8.0 },
          bodyStyles: { fontSize: 7.9, textColor: C.text },
          alternateRowStyles: { fillColor: C.zebra }
        });
        y = doc.lastAutoTable.finalY + 4.5;
      }
    };

    const h2TsRe = /^##\s+(?:\[?(\d{1,2}:)?(\d{1,2}):(\d{2})(?:\s*[-–—]\s*(?:(\d{1,2}:)?(\d{1,2}):(\d{2})))?\]?\s*)?(.+?)\s*$/;

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();

      // Fenced code blocks (including ```mermaid diagrams!)
      if (trimmed.startsWith("```")) {
        flushQuote();
        flushTable();
        if (!inCode) {
          inCode = true;
          codeLang = trimmed.slice(3).trim();
          codeBuf = [];
        } else {
          if (codeLang.toLowerCase() === "mermaid") {
            const key = codeBuf.join("\n").trim();
            const diagram = visualAssets?.mermaidMap?.get(key);
            if (diagram) {
              drawFigureCard(diagram, "Concept Diagram", "Generated from video");
            } else {
              drawCodeBox("DIAGRAM OUTLINE", codeBuf);
            }
          } else {
            drawCodeBox(codeLang, codeBuf);
          }
          inCode = false;
          codeLang = "";
          codeBuf = [];
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(raw);
        continue;
      }

      // Embedded reference pictures ![caption](wiki:Topic)
      const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(wiki:([^)]+)\)\s*$/i);
      if (imgMatch) {
        flushQuote();
        flushTable();
        const caption = imgMatch[1].trim();
        const topic = imgMatch[2].trim();
        const asset = visualAssets?.wikiMap?.get(topic.toLowerCase());
        if (asset) {
          drawFigureCard(asset, caption || asset.title, "Source: Wikipedia");
        }
        continue;
      }

      // Markdown tables
      if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.split("|").length >= 3) {
        flushQuote();
        tableRows.push(trimmed);
        continue;
      } else {
        flushTable();
      }

      // Blockquotes
      if (/^>\s?/.test(trimmed)) {
        quoteBuf.push(trimmed.replace(/^>\s?/, ""));
        continue;
      } else {
        flushQuote();
      }

      // Empty line
      if (!trimmed) {
        y += 2.0;
        continue;
      }

      // Horizontal rule
      if (/^---+$/.test(trimmed)) {
        ensureSpace(6);
        doc.setDrawColor(...C.border);
        doc.setLineWidth(0.25);
        doc.line(L, y, W - R, y);
        y += 4.5;
        continue;
      }

      // H1 heading
      if (trimmed.startsWith("# ") && !trimmed.startsWith("## ")) {
        ensureSpace(18);
        y += 3;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(13.5);
        doc.setTextColor(...C.indigo);
        const t = cleanText(trimmed.slice(2)).toUpperCase();
        const tLines = doc.splitTextToSize(t, CW);
        doc.text(tLines, L, y);
        y += tLines.length * 5.6 + 1;
        doc.setDrawColor(...C.indigo);
        doc.setLineWidth(0.55);
        doc.line(L, y, L + 44, y);
        y += 5.5;
        continue;
      }

      // H2 heading (with optional clickable YouTube timestamp pill!)
      if (trimmed.startsWith("## ")) {
        h2Counter++;
        const m = trimmed.match(h2TsRe);
        const hasStart = m && m[2] !== undefined && m[3] !== undefined;
        const startSec = hasStart ? parseTs(`${m[1] || ""}${m[2]}:${m[3]}`) : 0;
        const hasEnd = m && m[5] !== undefined && m[6] !== undefined;
        const endSec = hasEnd ? parseTs(`${m[4] || ""}${m[5]}:${m[6]}`) : startSec + 60;
        const title = cleanText(m ? m[7] : trimmed.slice(3)).replace(/^[-–—:|•\s]+/, "").trim();
        const badge = hasStart ? (hasEnd ? `${fmtTs(startSec)} - ${fmtTs(endSec)}` : fmtTs(startSec)) : "";
        const yt = hasStart ? ytTsUrl(meta.video_id, startSec) : "";

        ensureSpace(20);
        y += 2.5;
        recordedPages[`h2_${h2Counter}`] = doc.getNumberOfPages();
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11.0);
        const titleMaxW = badge ? CW - 34 : CW - 8;
        const tLines = doc.splitTextToSize(title, titleMaxW);
        const boxH = Math.max(10.5, 4.5 + tLines.length * 4.8);

        doc.setFillColor(...C.slateBg);
        doc.rect(L, y - 4, CW, boxH, "F");
        doc.setFillColor(...C.indigo);
        doc.rect(L, y - 4, 2.0, boxH, "F");
        doc.setTextColor(...C.slateDark);
        doc.text(tLines, L + 4.8, y + 1.5);

        if (badge) {
          doc.setFont("courier", "bold");
          doc.setFontSize(7.1);
          const bw = Math.max(22, doc.getTextWidth(badge) + 4.5);
          const bx = W - R - bw - 2.5;
          doc.setFillColor(...C.crimson);
          doc.rect(bx, y - 2.0, bw, 5.0, "F");
          doc.setTextColor(...C.white);
          doc.text(badge, bx + bw / 2, y + 1.5, { align: "center" });
          doc.link(bx, y - 2.0, bw, 5.0, { url: yt });
        }
        y += boxH + 1.5;
        continue;
      }

      // H3/H4 heading
      if (/^#{3,4}\s+/.test(trimmed)) {
        ensureSpace(10);
        y += 1.5;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9.8);
        doc.setTextColor(...C.indigoMid);
        const tLines = doc.splitTextToSize(cleanText(trimmed.replace(/^#{3,4}\s+/, "")), CW);
        doc.text(tLines, L, y);
        y += tLines.length * 4.6 + 1.5;
        continue;
      }

      // Bullet list item
      if (/^[-*+]\s+/.test(trimmed)) {
        const item = trimmed.replace(/^[-*+]\s+/, "");
        ensureSpace(6);
        doc.setFillColor(...C.indigoMid);
        doc.rect(L + 1.8, y - 2.1, 1.4, 1.4, "F");
        drawRichParagraph(item, L + 5.6, CW - 5.6, 8.9, 4.5);
        y += 0.9;
        continue;
      }

      // Numbered list item
      const numMatch = trimmed.match(/^(\d+\.)\s+(.+)$/);
      if (numMatch) {
        ensureSpace(6);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.8);
        doc.setTextColor(...C.indigo);
        doc.text(numMatch[1], L + 0.8, y);
        drawRichParagraph(numMatch[2], L + 6.5, CW - 6.5, 8.9, 4.5);
        y += 0.9;
        continue;
      }

      // Normal paragraph
      drawRichParagraph(trimmed, L, CW, 9.0, 4.65);
      y += 1.2;
    }

    flushQuote();
    flushTable();
    if (inCode && codeBuf.length) drawCodeBox(codeLang, codeBuf);

    // Optional transcript appendix
    if (includeTranscript && segments?.length) {
      doc.addPage();
      y = 19;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(13.5);
      doc.setTextColor(...C.indigo);
      doc.text("APPENDIX: FULL TIMESTAMPED TRANSCRIPT", L, y);
      y += 8;
      let bStart = -1;
      let buf = [];
      const flush = () => {
        if (!buf.length) return;
        const text = cleanText(buf.join(" "));
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.9);
        const wLines = doc.splitTextToSize(text, CW - 21);
        ensureSpace(Math.min(wLines.length * 3.8 + 2, 40));
        doc.setFont("courier", "normal");
        doc.setFontSize(7.1);
        doc.setTextColor(...C.crimson);
        doc.textWithLink(`[${fmtTs(bStart)}]`, L, y, { url: ytTsUrl(meta.video_id, bStart) });
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.9);
        doc.setTextColor(...C.text);
        doc.text(wLines, L + 21, y);
        y += wLines.length * 3.8 + 1.4;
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

    // Running headers & footers
    const totalPages = doc.getNumberOfPages();
    const shortHeader = cleanText(meta.title).slice(0, 76);
    for (let p = 2; p <= totalPages; p++) {
      doc.setPage(p);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.3);
      doc.setTextColor(...C.muted);
      doc.text(shortHeader, L, 9.8);
      doc.setFont("helvetica", "normal");
      doc.text("MINUTE-BY-MINUTE STUDY NOTES", W - R, 9.8, { align: "right" });
      doc.setDrawColor(...C.border);
      doc.setLineWidth(0.2);
      doc.line(L, 12.0, W - R, 12.0);
      doc.line(L, H - 12.5, W - R, H - 12.5);
      doc.text(cleanText(meta.channel || "YouTube").slice(0, 50), L, H - 8.2);
      doc.text(`Page ${p} of ${totalPages}`, W - R, H - 8.2, { align: "right" });
    }

    return { doc, recordedPages, totalPages };
  }

  function imageBlobToPngAsset(blob, extra = {}) {
    return new Promise((resolve) => {
      const objUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        try {
          const maxDim = 1100;
          let w = img.naturalWidth || img.width || 600;
          let h = img.naturalHeight || img.height || 400;
          if (w > maxDim) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          }
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          resolve({
            dataUrl: canvas.toDataURL("image/png"),
            width: w,
            height: h,
            format: "PNG",
            ...extra
          });
        } catch {
          resolve(null);
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        resolve(null);
      };
      img.src = objUrl;
    });
  }

  async function fetchWikiImage(topic) {
    const query = String(topic || "").trim();
    if (!query) return null;
    try {
      const apiUrl =
        "https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=3&gsrsearch=" +
        encodeURIComponent(query) +
        "&prop=pageimages|info&inprop=url&pithumbsize=840&piprop=thumbnail&format=json&origin=*";
      const res = await fetch(apiUrl);
      if (!res.ok) return null;
      const data = await res.json();
      const pages = Object.values(data.query?.pages || {}).sort((a, b) => (a.index || 99) - (b.index || 99));
      for (const page of pages) {
        const thumbUrl = page.thumbnail?.source;
        if (!thumbUrl) continue;
        // Skip tiny icons or flags
        if (/\.svg$/i.test(thumbUrl) && !/\.png/i.test(thumbUrl)) continue;
        try {
          const imgRes = await fetch(thumbUrl, { mode: "cors" });
          if (!imgRes.ok) continue;
          const blob = await imgRes.blob();
          if (blob.size < 4096) continue;
          const asset = await imageBlobToPngAsset(blob, {
            title: page.title || query,
            pageUrl: page.fullurl || `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title || query)}`
          });
          if (asset && asset.width >= 160 && asset.height >= 120) {
            return asset;
          }
        } catch {
          continue;
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  let _mermaidReady = false;
  function ensureMermaid() {
    if (!root.mermaid) return false;
    if (!_mermaidReady) {
      try {
        root.mermaid.initialize({
          startOnLoad: false,
          theme: "base",
          themeVariables: {
            primaryColor: "#eff6ff",
            primaryTextColor: "#0f172a",
            primaryBorderColor: "#1e3a8a",
            lineColor: "#2563eb",
            secondaryColor: "#ecfdf5",
            tertiaryColor: "#f5f3ff",
            fontFamily: "Helvetica, Arial, sans-serif",
            fontSize: "14px"
          },
          flowchart: { htmlLabels: false, curve: "basis" },
          securityLevel: "loose"
        });
        _mermaidReady = true;
      } catch {
        return false;
      }
    }
    return true;
  }

  async function renderMermaidToPng(code, idx) {
    if (!ensureMermaid()) return null;
    const cleaned = String(code || "").trim();
    if (!cleaned) return null;
    try {
      const id = `ytpdf_mmd_${Date.now()}_${idx}`;
      const { svg } = await root.mermaid.render(id, cleaned);
      // Remove any residual temp container created by mermaid
      const tmp = document.getElementById("d" + id);
      if (tmp) tmp.remove();

      const parser = new DOMParser();
      const svgDoc = parser.parseFromString(svg, "image/svg+xml");
      const svgEl = svgDoc.documentElement;
      const vb = (svgEl.getAttribute("viewBox") || "").split(/\s+/).map(Number);
      let w = vb.length === 4 && vb[2] > 0 ? vb[2] : parseFloat(svgEl.getAttribute("width")) || 800;
      let h = vb.length === 4 && vb[3] > 0 ? vb[3] : parseFloat(svgEl.getAttribute("height")) || 400;
      if (!svgEl.getAttribute("width")) svgEl.setAttribute("width", String(w));
      if (!svgEl.getAttribute("height")) svgEl.setAttribute("height", String(h));

      const scale = Math.min(2.0, 1200 / Math.max(w, 1));
      const outW = Math.max(300, Math.round(w * scale));
      const outH = Math.max(140, Math.round(h * scale));
      const serialized = new XMLSerializer().serializeToString(svgEl);
      const svgBlob = new Blob([serialized], { type: "image/svg+xml;charset=utf-8" });
      const objUrl = URL.createObjectURL(svgBlob);

      return await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          try {
            const canvas = document.createElement("canvas");
            canvas.width = outW;
            canvas.height = outH;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, outW, outH);
            ctx.drawImage(img, 0, 0, outW, outH);
            resolve({
              dataUrl: canvas.toDataURL("image/png"),
              width: outW,
              height: outH,
              format: "PNG",
              title: "Concept Diagram"
            });
          } catch {
            resolve(null);
          } finally {
            URL.revokeObjectURL(objUrl);
          }
        };
        img.onerror = () => {
          URL.revokeObjectURL(objUrl);
          resolve(null);
        };
        img.src = objUrl;
      });
    } catch {
      return null;
    }
  }

  async function resolveVisuals(markdown, onProgress) {
    const wikiMap = new Map();
    const mermaidMap = new Map();
    const text = String(markdown || "");
    if (!text) return { wikiMap, mermaidMap };

    // Extract unique wiki topics (cap at 10 for crisp speed)
    const wikiTopics = [];
    const wikiRe = /!\[[^\]]*\]\(wiki:([^)]+)\)/gi;
    let wm;
    while ((wm = wikiRe.exec(text)) !== null) {
      const t = wm[1].trim();
      const key = t.toLowerCase();
      if (t && !wikiTopics.some((x) => x.toLowerCase() === key)) wikiTopics.push(t);
      if (wikiTopics.length >= 10) break;
    }

    // Extract unique mermaid blocks (cap at 8)
    const mermaidBlocks = [];
    const mmdRe = /```mermaid\s*\n([\s\S]*?)```/gi;
    let mm;
    while ((mm = mmdRe.exec(text)) !== null) {
      const code = mm[1].trim();
      if (code && !mermaidBlocks.includes(code)) mermaidBlocks.push(code);
      if (mermaidBlocks.length >= 8) break;
    }

    if (wikiTopics.length && typeof onProgress === "function") {
      onProgress(`Fetching ${wikiTopics.length} relevant reference picture(s)...`, 80);
    }
    await Promise.all(
      wikiTopics.map(async (topic) => {
        const asset = await fetchWikiImage(topic);
        if (asset) wikiMap.set(topic.toLowerCase(), asset);
      })
    );

    if (mermaidBlocks.length && typeof onProgress === "function") {
      onProgress(`Rendering ${mermaidBlocks.length} visual concept diagram(s)...`, 84);
    }
    for (let i = 0; i < mermaidBlocks.length; i++) {
      const asset = await renderMermaidToPng(mermaidBlocks[i], i);
      if (asset) mermaidMap.set(mermaidBlocks[i], asset);
    }

    return { wikiMap, mermaidMap, wikiCount: wikiMap.size, diagramCount: mermaidMap.size };
  }

  async function generateAndDownloadPDF({
    meta,
    analysis,
    segments = [],
    includeTranscript = true,
    visualAssets = null,
    onProgress = null,
    save = true
  }) {
    if (!root.jspdf || !root.jspdf.jsPDF) {
      throw new Error("PDF library (jsPDF) failed to load. Please check your internet connection and reload.");
    }
    const thumb = meta.video_id ? await fetchThumbnailDataUrl(meta.video_id) : null;
    const thumbDataUrl = thumb?.dataUrl || null;

    let resolved = visualAssets;
    if (!resolved && analysis && analysis.format === "markdown" && analysis.markdown_notes) {
      resolved = await resolveVisuals(analysis.markdown_notes, onProgress);
    }

    const renderer = analysis && analysis.format === "markdown" ? buildMarkdownDoc : buildDoc;
    // Two-pass build for exact TOC page numbers
    const pass1 = renderer({ meta, analysis, segments, includeTranscript, thumbDataUrl, visualAssets: resolved, tocPages: null });
    const pass2 = renderer({ meta, analysis, segments, includeTranscript, thumbDataUrl, visualAssets: resolved, tocPages: pass1.recordedPages });
    const filename = safeFilename(meta.title, meta.video_id);
    if (save) {
      pass2.doc.save(filename);
    }
    return { filename, pages: pass2.totalPages, visualAssets: resolved };
  }

  root.YTPdf = { generateAndDownloadPDF, resolveVisuals, safeFilename };
})(typeof window !== "undefined" ? window : globalThis);
