/* Aspirant Study-Notes scroll-scrubbed animation engine (v11.0)
 * Features: inertia lerp damping, live captions, laser scan slice,
 * highlighter marker swipe, SVG circle/diagram draw, 3D multi-page flip booklet,
 * ink-ring stamp press, rolling odometer digits, chapter dots, pointer 3D tilt,
 * and live 4-step generation progress sync.
 */
(function () {
  "use strict";

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const smooth = (t) => t * t * (3 - 2 * t);
  const seg = (p, a, b) => smooth(clamp((p - a) / (b - a)));

  function initAspirantStory() {
    const scroller = document.getElementById("story");
    const sticky = document.getElementById("storySticky");
    const rig = document.getElementById("rigStage");
    if (!scroller || !sticky || !rig) return;

    const scrubberFill = document.getElementById("scrubberFill");
    const rigShadow = document.getElementById("rigShadow");
    const notebookBg = document.getElementById("notebookBg");
    const focusLamp = document.getElementById("focusLampBg");
    const scrollCue = document.getElementById("scrollCue");

    const lectureCard = document.getElementById("lectureCard");
    const lecProgressIn = document.getElementById("lecProgressIn");
    const lecCaption = document.getElementById("lecCaption");
    const lecLaser = document.getElementById("lecLaser");
    const panicNotes = Array.from(document.querySelectorAll(".panic-note"));

    const sheets = Array.from(document.querySelectorAll(".note-sheet"));
    const focusPage = document.getElementById("focusPage");
    const hiSwipeBg = document.getElementById("hiSwipeBg");
    const drawPaths = Array.from(document.querySelectorAll(".draw-path"));
    const fpChips = Array.from(document.querySelectorAll(".fp-chip"));

    const bookWrap = document.getElementById("bookWrap");
    const bookCover = document.getElementById("bookCoverFront");
    const flipSheets = Array.from(document.querySelectorAll(".flip-sheet"));
    const stampSeal = document.getElementById("stampSeal");
    const stampRipple = document.getElementById("stampRipple");

    const odoStrips = {
      m1: document.getElementById("odoM1"),
      m2: document.getElementById("odoM2"),
      s1: document.getElementById("odoS1"),
      s2: document.getElementById("odoS2")
    };
    const telStage = document.getElementById("telStage");
    const telPhase = document.getElementById("telPhase");
    const chDots = Array.from(document.querySelectorAll(".ch-dot"));
    const copies = [
      document.getElementById("stage1"),
      document.getElementById("stage2"),
      document.getElementById("stage3"),
      document.getElementById("stage4")
    ];

    const captionPhrases = [
      "\"Wait... pause and rewind 15 seconds?\"",
      "\"Too fast — how do I remember this formula?\"",
      "\"Let's organize every minute cleanly...\"",
      "\"Capturing key facts, diagrams & tricks...\"",
      "\"All revised. Ready for tomorrow's exam!\""
    ];

    // Clickable chapter dot jumps
    chDots.forEach((dot, idx) => {
      dot.addEventListener("click", () => {
        const targets = [0.02, 0.34, 0.64, 0.94];
        const maxScroll = Math.max(1, scroller.offsetHeight - window.innerHeight);
        const top = scroller.offsetTop + targets[idx] * maxScroll;
        window.scrollTo({ top, behavior: "smooth" });
      });
    });

    // Subtle pointer / touch 3D tilt depth
    let tiltX = 0, tiltY = 0, targetTiltX = 0, targetTiltY = 0;
    if (!reduced) {
      sticky.addEventListener("pointermove", (e) => {
        const nx = (e.clientX / window.innerWidth - 0.5) * 2;
        const ny = (e.clientY / window.innerHeight - 0.5) * 2;
        targetTiltY = nx * 4.5;
        targetTiltX = -ny * 3.5;
      }, { passive: true });
      sticky.addEventListener("pointerleave", () => { targetTiltX = 0; targetTiltY = 0; });
    }

    let targetP = 0;
    let currentP = 0;
    let rafId = null;

    function computeTargetP() {
      const rect = scroller.getBoundingClientRect();
      const maxScroll = Math.max(1, scroller.offsetHeight - window.innerHeight);
      targetP = reduced ? 0.08 : clamp(-rect.top / maxScroll, 0, 1);
    }

    function setOdo(el, digit) {
      if (!el) return;
      el.style.transform = `translate3d(0, ${-digit * 28}px, 0)`;
    }

    function render(p) {
      // Smooth global scrubber & rolling odometer timer (00:00 -> 18:40)
      if (scrubberFill) scrubberFill.style.width = `${(p * 100).toFixed(2)}%`;
      if (scrollCue) scrollCue.style.opacity = String(1 - seg(p, 0.04, 0.16));

      const totalSec = Math.round(p * 1120);
      const mins = Math.floor(totalSec / 60);
      const secs = totalSec % 60;
      setOdo(odoStrips.m1, Math.floor(mins / 10));
      setOdo(odoStrips.m2, mins % 10);
      setOdo(odoStrips.s1, Math.floor(secs / 10));
      setOdo(odoStrips.s2, secs % 10);

      // Active stage indicator
      const activeIdx = p < 0.25 ? 0 : p < 0.52 ? 1 : p < 0.78 ? 2 : 3;
      chDots.forEach((d, i) => d.classList.toggle("active", i === activeIdx));
      if (telStage) telStage.textContent = `0${activeIdx + 1} / 04`;
      if (telPhase) telPhase.textContent = ["OVERWHELM", "CAPTURE", "HIGHLIGHT", "REVISED"][activeIdx];

      // Subtle ruled paper drift
      if (notebookBg) notebookBg.style.transform = `translate3d(0, ${(p * 24).toFixed(1)}px, 0)`;

      // Whole 3D rig gentle pointer tilt
      rig.style.transform = `rotateX(${tiltX.toFixed(2)}deg) rotateY(${tiltY.toFixed(2)}deg)`;

      // Dynamic contact shadow
      if (rigShadow) {
        const sScale = 0.85 + Math.sin(p * Math.PI) * 0.22;
        rigShadow.style.transform = `scale(${sScale.toFixed(3)})`;
        rigShadow.style.opacity = (0.65 - seg(p, 0.50, 0.62) * 0.45 + seg(p, 0.74, 0.86) * 0.45).toFixed(2);
      }

      // STAGE 1: Lecture card + typing captions + laser scan-line + vanishing panic stickies
      if (lectureCard) {
        const leave = seg(p, 0.20, 0.34);
        lectureCard.style.opacity = (1 - leave).toFixed(3);
        lectureCard.style.transform = `translate3d(0, ${(-leave * 56).toFixed(1)}px, 0) rotateX(${(leave * 32).toFixed(1)}deg) scale(${(0.95 + seg(p, 0, 0.14) * 0.06 - leave * 0.22).toFixed(3)})`;
      }
      if (lecProgressIn) lecProgressIn.style.width = `${Math.min(100, 8 + p * 360).toFixed(1)}%`;
      if (lecCaption) {
        const ci = Math.min(captionPhrases.length - 1, Math.floor(clamp(p / 0.28, 0, 0.99) * captionPhrases.length));
        const phrase = captionPhrases[ci];
        if (lecCaption.textContent !== phrase) lecCaption.textContent = phrase;
      }
      if (lecLaser) {
        const lIn = seg(p, 0.14, 0.19);
        const lOut = seg(p, 0.26, 0.32);
        const lProg = clamp((p - 0.14) / 0.16, 0, 1);
        lecLaser.style.opacity = clamp(lIn - lOut, 0, 1).toFixed(3);
        lecLaser.style.transform = `translate3d(${(lProg * 380).toFixed(1)}px, 0, 0)`;
      }
      panicNotes.forEach((n, i) => {
        const out = seg(p, 0.13 + i * 0.025, 0.24 + i * 0.025);
        n.style.opacity = (1 - out).toFixed(3);
        n.style.transform = `translate3d(${((i % 2 === 0 ? -1 : 1) * out * 48).toFixed(1)}px, ${(-out * 30).toFixed(1)}px, 0) rotate(${((i === 0 ? -7 : i === 1 ? 6 : 4) + out * 16).toFixed(1)}deg) scale(${(1 - out * 0.3).toFixed(3)})`;
      });

      // STAGE 2: Calm fanned ruled notebook sheets (0.20 -> 0.56)
      const offsets = [-108, -36, 36, 108];
      const s2Out = seg(p, 0.47, 0.58);
      sheets.forEach((el, i) => {
        const st = seg(p, 0.21 + i * 0.026, 0.35 + i * 0.026);
        el.style.opacity = clamp(st - s2Out, 0, 1).toFixed(3);
        el.style.transform = `translate3d(${(s2Out * (i % 2 === 0 ? -36 : 36)).toFixed(1)}px, ${(offsets[i] * st).toFixed(1)}px, ${(st * 16).toFixed(1)}px) rotateY(${((i - 1.5) * 3.5).toFixed(1)}deg) scale(${(0.9 + st * 0.1 - s2Out * 0.1).toFixed(3)})`;
      });

      // STAGE 3: Focused night-desk lamp + live highlighter swipe + SVG circle/flow draw
      const fIn = seg(p, 0.48, 0.59);
      const fOut = seg(p, 0.74, 0.84);
      const fAlpha = clamp(fIn - fOut, 0, 1);
      if (focusLamp) focusLamp.style.opacity = fAlpha.toFixed(3);
      sticky.classList.toggle("is-focus", fAlpha > 0.35);

      if (focusPage) {
        focusPage.style.opacity = fAlpha.toFixed(3);
        focusPage.style.transform = `translate3d(0, ${((1 - fIn) * 30 - fOut * 28).toFixed(1)}px, 0) scale(${(0.88 + fIn * 0.12 - fOut * 0.1).toFixed(3)})`;
      }
      if (hiSwipeBg) hiSwipeBg.style.transform = `scaleX(${seg(p, 0.55, 0.65).toFixed(3)})`;
      const drawProg = clamp((p - 0.56) / 0.18, 0, 1);
      drawPaths.forEach((path, i) => {
        const len = Number(path.getAttribute("data-len") || 380);
        const local = clamp((drawProg - i * 0.09) / 0.52, 0, 1);
        path.style.strokeDasharray = String(len);
        path.style.strokeDashoffset = (len * (1 - local)).toFixed(1);
      });
      fpChips.forEach((chip, i) => {
        const ca = seg(p, 0.63 + i * 0.03, 0.71 + i * 0.03);
        chip.style.opacity = ca.toFixed(3);
        chip.style.transform = `translate3d(0, ${((1 - ca) * 10).toFixed(1)}px, 0) scale(${(0.9 + ca * 0.1).toFixed(3)})`;
      });

      // STAGE 4: Real 3D multi-page flip closing + cover snap + rubber stamp ripple
      const bIn = seg(p, 0.76, 0.86);
      if (bookWrap) {
        bookWrap.style.opacity = bIn.toFixed(3);
        bookWrap.style.transform = `translate3d(0, ${((1 - bIn) * 40).toFixed(1)}px, 0) rotateY(${(-18 + bIn * 10).toFixed(1)}deg) rotateX(${(10 - bIn * 6).toFixed(1)}deg) scale(${(0.8 + bIn * 0.2).toFixed(3)})`;
      }
      // 3 inner pages flip shut one by one as user scrolls 0.79 -> 0.91
      flipSheets.forEach((sheet, i) => {
        const fl = seg(p, 0.79 + i * 0.032, 0.86 + i * 0.032);
        sheet.style.transform = `rotateY(${(-175 + fl * 175).toFixed(1)}deg)`;
      });
      if (bookCover) {
        const cov = seg(p, 0.87, 0.94);
        bookCover.style.transform = `rotateY(${(-160 + cov * 160).toFixed(1)}deg)`;
      }
      if (stampSeal) {
        const st = seg(p, 0.92, 0.985);
        stampSeal.style.opacity = st.toFixed(3);
        stampSeal.style.transform = `rotate(9deg) scale(${(1.45 - st * 0.45).toFixed(3)})`;
      }
      if (stampRipple) {
        const rp = clamp((p - 0.93) / 0.07, 0, 1);
        stampRipple.style.opacity = (rp > 0 && rp < 1 ? (1 - rp) * 0.85 : 0).toFixed(3);
        stampRipple.style.transform = `rotate(9deg) scale(${(0.9 + rp * 0.95).toFixed(3)})`;
      }

      // Cross-fade left editorial headlines
      const windows = [
        [0.0, 0.0, 0.21, 0.29],
        [0.24, 0.31, 0.46, 0.54],
        [0.49, 0.57, 0.72, 0.80],
        [0.75, 0.83, 1.1, 1.2]
      ];
      copies.forEach((el, idx) => {
        if (!el) return;
        const [a, b, c, d] = windows[idx];
        const fi = idx === 0 ? 1 : seg(p, a, b);
        const fo = idx === 3 ? 0 : seg(p, c, d);
        el.style.opacity = clamp(fi - fo, 0, 1).toFixed(3);
        el.style.transform = `translate3d(0, ${((1 - fi) * 16 - fo * 12).toFixed(1)}px, 0)`;
      });
    }

    function tick() {
      const lerp = reduced ? 1 : 0.11;
      currentP += (targetP - currentP) * lerp;
      tiltX += (targetTiltX - tiltX) * 0.09;
      tiltY += (targetTiltY - tiltY) * 0.09;
      render(currentP);
      if (
        Math.abs(targetP - currentP) > 0.0004 ||
        Math.abs(targetTiltX - tiltX) > 0.01 ||
        Math.abs(targetTiltY - tiltY) > 0.01
      ) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    }

    const schedule = () => {
      computeTargetP();
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };

    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    sticky.addEventListener("pointermove", () => { if (!rafId) rafId = window.requestAnimationFrame(tick); }, { passive: true });
    computeTargetP();
    currentP = targetP;
    render(currentP);
  }

  // Sync live 4-step generation pills with #statusPercent updates in app.js
  function initLiveStepSync() {
    const pctEl = document.getElementById("statusPercent");
    const steps = Array.from(document.querySelectorAll(".ls-step"));
    if (!pctEl || !steps.length || !("MutationObserver" in window)) return;
    const sync = () => {
      const val = parseInt(pctEl.textContent || "0", 10) || 0;
      const thresholds = [15, 35, 76, 95];
      steps.forEach((el, i) => {
        el.classList.toggle("is-done", val >= thresholds[i]);
        el.classList.toggle("is-active", val < thresholds[i] && (i === 0 || val >= thresholds[i - 1]));
      });
    };
    new MutationObserver(sync).observe(pctEl, { childList: true, characterData: true, subtree: true });
    sync();
  }

  function initTabSlider() {
    const slider = document.getElementById("tabSlider");
    const buttons = Array.from(document.querySelectorAll(".tab-btn"));
    if (!slider || !buttons.length) return;
    const move = (btn) => { slider.style.transform = `translate3d(${Math.max(0, buttons.indexOf(btn)) * 100}%, 0, 0)`; };
    move(buttons.find((b) => b.classList.contains("active")) || buttons[0]);
    buttons.forEach((btn) => btn.addEventListener("click", () => move(btn)));
  }

  function initScrollReveal() {
    const items = document.querySelectorAll(".reveal");
    if (!items.length) return;
    if (reduced || !("IntersectionObserver" in window)) { items.forEach((el) => el.classList.add("in-view")); return; }
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => { if (entry.isIntersecting) { entry.target.classList.add("in-view"); io.unobserve(entry.target); } });
    }, { threshold: 0.12 });
    items.forEach((el) => io.observe(el));
  }

  document.addEventListener("DOMContentLoaded", () => {
    initAspirantStory();
    initLiveStepSync();
    initTabSlider();
    initScrollReveal();
  });
})();
