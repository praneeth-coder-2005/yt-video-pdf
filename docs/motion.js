/* Original scroll-scrubbed Cinema-to-PDF animation controller (v10.0).
 * Stage 1: Live YouTube Cinema Frame & audio waveform
 * Stage 2: 3D fanned minute-by-minute slices
 * Stage 3: Blueprint drafting board with live stroke-dashoffset SVG drawing
 * Stage 4: Bound printed PDF booklet with animated seal stamp
 */
(function () {
  "use strict";

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const smooth = (t) => t * t * (3 - 2 * t);
  const seg = (p, a, b) => smooth(clamp((p - a) / (b - a)));

  function fmtClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function initCinemaStory() {
    const scroller = document.getElementById("story");
    const sticky = document.getElementById("storySticky");
    if (!scroller || !sticky) return;

    const scrubberFill = document.getElementById("scrubberFill");
    const cfBarInner = document.getElementById("cfBarInner");
    const cfClock = document.getElementById("cfClock");
    const telTime = document.getElementById("telTime");
    const telStage = document.getElementById("telStage");
    const telMode = document.getElementById("telMode");
    const scrollCue = document.getElementById("scrollCue");

    const draftGrid = document.getElementById("draftGrid");
    const bpLayer = document.getElementById("blueprintLayer");
    const cinemaFrame = document.getElementById("cinemaFrame");
    const slices = Array.from(document.querySelectorAll(".minute-slice"));
    const bpBoard = document.getElementById("bpBoard");
    const drawStrokes = Array.from(document.querySelectorAll(".draw-stroke"));
    const booklet = document.getElementById("pdfBooklet");
    const stamp = document.getElementById("pdfStamp");

    const copies = [
      document.getElementById("stage1"),
      document.getElementById("stage2"),
      document.getElementById("stage3"),
      document.getElementById("stage4")
    ];

    let ticking = false;

    function update() {
      ticking = false;
      const rect = scroller.getBoundingClientRect();
      const maxScroll = Math.max(1, scroller.offsetHeight - window.innerHeight);
      const p = reduced ? 0.12 : clamp(-rect.top / maxScroll, 0, 1);

      // Top YouTube-style razor scrubber & live fake 18:40 video clock
      if (scrubberFill) scrubberFill.style.width = `${(p * 100).toFixed(2)}%`;
      const virtualSec = p * 1120; // 18:40
      const formatted = fmtClock(virtualSec);
      if (cfClock) cfClock.textContent = `${formatted} / 18:40`;
      if (cfBarInner) cfBarInner.style.width = `${Math.min(100, p * 340).toFixed(1)}%`;
      if (telTime) telTime.textContent = formatted;
      if (scrollCue) scrollCue.style.opacity = String(1 - seg(p, 0.04, 0.18));

      // Active stage telemetry label
      if (p < 0.27) {
        if (telStage) telStage.textContent = "01 / 04";
        if (telMode) telMode.textContent = "STREAM";
      } else if (p < 0.53) {
        if (telStage) telStage.textContent = "02 / 04";
        if (telMode) telMode.textContent = "SLICE";
      } else if (p < 0.78) {
        if (telStage) telStage.textContent = "03 / 04";
        if (telMode) telMode.textContent = "DIAGRAM";
      } else {
        if (telStage) telStage.textContent = "04 / 04";
        if (telMode) telMode.textContent = "BOUND";
      }

      // Subtle graph paper drift
      if (draftGrid) {
        draftGrid.style.transform = `translate3d(${(-p * 24).toFixed(1)}px, ${(p * 18).toFixed(1)}px, 0)`;
      }

      // Stage 1: Cinema frame slides & tilts away as slices unfold
      if (cinemaFrame) {
        const leave = seg(p, 0.18, 0.34);
        const sc = 0.94 + seg(p, 0, 0.16) * 0.08 - leave * 0.28;
        const rotX = leave * 42;
        const shiftY = -leave * 70;
        cinemaFrame.style.opacity = (1 - leave).toFixed(3);
        cinemaFrame.style.transform = `translate3d(0, ${shiftY.toFixed(1)}px, 0) rotateX(${rotX.toFixed(1)}deg) scale(${sc.toFixed(3)})`;
      }

      // Stage 2: 4 minute slices fan out in 3D space (0.20 -> 0.56)
      const sliceIn = seg(p, 0.20, 0.34);
      const sliceOut = seg(p, 0.48, 0.60);
      const offsets = [-108, -36, 36, 108];
      slices.forEach((el, i) => {
        const stagger = seg(p, 0.20 + i * 0.025, 0.34 + i * 0.025);
        const ySpread = offsets[i] * stagger;
        const rotY = (i - 1.5) * 4 * (1 - sliceOut) - sliceOut * 14;
        const op = clamp(stagger - sliceOut, 0, 1);
        el.style.opacity = op.toFixed(3);
        el.style.transform = `translate3d(${(sliceOut * (i % 2 === 0 ? -40 : 40)).toFixed(1)}px, ${ySpread.toFixed(1)}px, ${(stagger * 18).toFixed(1)}px) rotateY(${rotY.toFixed(1)}deg) scale(${(0.9 + stagger * 0.1 - sliceOut * 0.12).toFixed(3)})`;
      });

      // Stage 3: Blueprint drafting board + live stroke-dashoffset SVG drawing (0.50 -> 0.82)
      const bpIn = seg(p, 0.48, 0.60);
      const bpOut = seg(p, 0.74, 0.84);
      const bpAlpha = clamp(bpIn - bpOut, 0, 1);
      if (bpLayer) bpLayer.style.opacity = bpAlpha.toFixed(3);
      sticky.classList.toggle("is-blueprint", bpAlpha > 0.35);

      if (bpBoard) {
        bpBoard.style.opacity = bpAlpha.toFixed(3);
        const sc = 0.88 + bpIn * 0.12 - bpOut * 0.1;
        const lift = (1 - bpIn) * 32 - bpOut * 28;
        bpBoard.style.transform = `translate3d(0, ${lift.toFixed(1)}px, 0) scale(${sc.toFixed(3)})`;
      }
      // Scrub SVG lines live with scroll inside [0.54 -> 0.74]
      const drawProg = clamp((p - 0.54) / 0.19, 0, 1);
      drawStrokes.forEach((path, i) => {
        const len = Number(path.getAttribute("data-len") || 420);
        const local = clamp((drawProg - i * 0.08) / 0.55, 0, 1);
        path.style.strokeDasharray = String(len);
        path.style.strokeDashoffset = (len * (1 - local)).toFixed(1);
      });

      // Stage 4: Bound printed PDF booklet + green seal stamp (0.76 -> 1.00)
      const bIn = seg(p, 0.76, 0.90);
      if (booklet) {
        booklet.style.opacity = bIn.toFixed(3);
        const lift = (1 - bIn) * 44;
        const rotY = -22 + bIn * 14;
        const rotX = 10 - bIn * 6;
        const sc = 0.76 + bIn * 0.24;
        booklet.style.transform = `translate3d(0, ${lift.toFixed(1)}px, 0) rotateY(${rotY.toFixed(1)}deg) rotateX(${rotX.toFixed(1)}deg) scale(${sc.toFixed(3)})`;
      }
      if (stamp) {
        const stIn = seg(p, 0.87, 0.96);
        stamp.style.opacity = stIn.toFixed(3);
        const sc = stIn < 0.01 ? 1.4 : 1.35 - stIn * 0.35;
        stamp.style.transform = `rotate(8deg) scale(${sc.toFixed(3)})`;
      }

      // Cross-fade left copy across the 4 stages
      const windows = [
        [0.0, 0.0, 0.22, 0.30],
        [0.24, 0.32, 0.47, 0.55],
        [0.50, 0.58, 0.72, 0.80],
        [0.75, 0.84, 1.1, 1.2]
      ];
      copies.forEach((el, idx) => {
        if (!el) return;
        const [a, b, c, d] = windows[idx];
        const fi = idx === 0 ? 1 : seg(p, a, b);
        const fo = idx === 3 ? 0 : seg(p, c, d);
        el.style.opacity = clamp(fi - fo, 0, 1).toFixed(3);
        el.style.transform = `translate3d(0, ${((1 - fi) * 18 - fo * 14).toFixed(1)}px, 0)`;
      });
    }

    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(update);
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    update();
  }

  function initTabSlider() {
    const slider = document.getElementById("tabSlider");
    const buttons = Array.from(document.querySelectorAll(".tab-btn"));
    if (!slider || !buttons.length) return;
    const move = (btn) => {
      const idx = Math.max(0, buttons.indexOf(btn));
      slider.style.transform = `translate3d(${idx * 100}%, 0, 0)`;
    };
    move(buttons.find((b) => b.classList.contains("active")) || buttons[0]);
    buttons.forEach((btn) => btn.addEventListener("click", () => move(btn)));
  }

  function initScrollReveal() {
    const items = document.querySelectorAll(".reveal");
    if (!items.length) return;
    if (reduced || !("IntersectionObserver" in window)) {
      items.forEach((el) => el.classList.add("in-view"));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("in-view");
            io.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.12 }
    );
    items.forEach((el) => io.observe(el));
  }

  document.addEventListener("DOMContentLoaded", () => {
    initCinemaStory();
    initTabSlider();
    initScrollReveal();
  });
})();
