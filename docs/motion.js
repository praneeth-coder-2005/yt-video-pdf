/* Scroll-driven storybook animation engine (Matka Dahi style, 60fps rAF scrubbing)
 * plus sliding tab pill & scroll-reveal observer.
 */
(function () {
  "use strict";

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const smooth = (t) => t * t * (3 - 2 * t);
  const seg = (p, a, b) => smooth(clamp((p - a) / (b - a)));

  function initStoryScroll() {
    const scroller = document.getElementById("story");
    if (!scroller) return;

    const dripWave = document.getElementById("dripWave");
    const sketchBg = document.getElementById("sketchBg");
    const duskWash = document.getElementById("duskWash");
    const videoObj = document.getElementById("heroVideoObj");
    const bookObj = document.getElementById("heroBookObj");
    const orbitRing = document.getElementById("orbitRing");
    const halo = document.getElementById("softHalo");
    const stamp = document.getElementById("stampRibbon");
    const arcWidget = document.getElementById("arcWidget");
    const arcDot = document.getElementById("arcDot");
    const scrollFill = document.getElementById("scrollFill");
    const scrollCue = document.getElementById("scrollCue");

    const copies = [
      document.getElementById("stage1"),
      document.getElementById("stage2"),
      document.getElementById("stage3"),
      document.getElementById("stage4")
    ];
    const tsPills = Array.from(document.querySelectorAll(".ts-pill-float"));
    const noteCards = Array.from(document.querySelectorAll(".mini-note-card"));

    let ticking = false;

    function update() {
      ticking = false;
      const rect = scroller.getBoundingClientRect();
      const maxScroll = Math.max(1, scroller.offsetHeight - window.innerHeight);
      const p = reduced ? 0.08 : clamp(-rect.top / maxScroll, 0, 1);

      if (scrollFill) scrollFill.style.width = `${(p * 100).toFixed(1)}%`;
      if (scrollCue) scrollCue.style.opacity = String(1 - seg(p, 0.05, 0.22));

      // Top liquid sky-blue wave softly lifts on scroll
      if (dripWave) {
        dripWave.style.transform = `translate3d(0, ${(-p * 34).toFixed(1)}px, 0) scaleY(${(1 - p * 0.14).toFixed(3)})`;
      }

      // Desk ink-sketch subtle depth zoom
      if (sketchBg) {
        sketchBg.style.transform = `scale(${(1 + p * 0.07).toFixed(3)}) translate3d(0, ${(p * 18).toFixed(1)}px, 0)`;
        sketchBg.style.opacity = String((0.96 - seg(p, 0.50, 0.62) * 0.72 + seg(p, 0.74, 0.88) * 0.72).toFixed(3));
      }

      // Dusk sky transition during Stage 3 (0.50 -> 0.84)
      const duskIn = seg(p, 0.48, 0.60);
      const duskOut = seg(p, 0.74, 0.86);
      const duskAlpha = clamp(duskIn - duskOut, 0, 0.92);
      if (duskWash) duskWash.style.opacity = duskAlpha.toFixed(3);

      // Centerpiece 1: Matte terracotta video reel cube (0.00 -> 0.78)
      if (videoObj) {
        const enterX = (1 - seg(p, 0.0, 0.14)) * -22;
        const scaleV = 0.88 + seg(p, 0.0, 0.22) * 0.16 - seg(p, 0.58, 0.78) * 0.26;
        const rotV = -4 + p * 12;
        const opacityV = 1 - seg(p, 0.68, 0.84);
        videoObj.style.opacity = opacityV.toFixed(3);
        videoObj.style.transform = `translate3d(${enterX.toFixed(1)}%, ${(Math.sin(p * Math.PI) * -10).toFixed(1)}px, 0) scale(${scaleV.toFixed(3)}) rotate(${rotV.toFixed(2)}deg)`;
      }

      // Stage 2: Orbit ring + floating timestamp pills (0.20 -> 0.56)
      const s2In = seg(p, 0.20, 0.32);
      const s2Out = seg(p, 0.50, 0.62);
      const s2Alpha = clamp(s2In - s2Out, 0, 1);
      if (orbitRing) {
        orbitRing.style.opacity = s2Alpha.toFixed(3);
        orbitRing.style.transform = `rotate(${(p * 140).toFixed(1)}deg) scale(${(0.86 + s2In * 0.16).toFixed(3)})`;
      }
      tsPills.forEach((pill, i) => {
        const lag = i * 0.03;
        const a = clamp(seg(p, 0.22 + lag, 0.34 + lag) - seg(p, 0.49, 0.60), 0, 1);
        pill.style.opacity = a.toFixed(3);
        pill.style.transform = `translate3d(0, ${((1 - a) * 18).toFixed(1)}px, 0) scale(${(0.9 + a * 0.1).toFixed(3)})`;
      });

      // Stage 3: Floating mini memory/diagram cards + dusk moon->sun arc widget (0.50 -> 0.80)
      const s3In = seg(p, 0.50, 0.62);
      const s3Out = seg(p, 0.74, 0.84);
      const s3Alpha = clamp(s3In - s3Out, 0, 1);
      noteCards.forEach((card, i) => {
        const delay = i * 0.035;
        const a = clamp(seg(p, 0.51 + delay, 0.62 + delay) - s3Out, 0, 1);
        card.style.opacity = a.toFixed(3);
        card.style.transform = `translate3d(0, ${((1 - a) * 20).toFixed(1)}px, 0) scale(${(0.92 + a * 0.08).toFixed(3)})`;
      });

      if (arcWidget) {
        arcWidget.style.opacity = s3Alpha.toFixed(3);
        arcWidget.style.transform = `translate3d(0, ${((1 - s3Alpha) * 16).toFixed(1)}px, 0)`;
      }
      if (arcDot) {
        const t = clamp((p - 0.50) / 0.30, 0, 1);
        const angle = Math.PI - t * Math.PI; // left horizon -> top -> right horizon
        const cx = 70 + Math.cos(angle) * 52;
        const cy = 62 - Math.sin(angle) * 44;
        arcDot.setAttribute("cx", cx.toFixed(1));
        arcDot.setAttribute("cy", cy.toFixed(1));
      }

      // Stage 4: Stitched terracotta leather PDF book reveal (0.72 -> 1.00)
      const bIn = seg(p, 0.72, 0.88);
      if (bookObj) {
        bookObj.style.opacity = bIn.toFixed(3);
        const bScale = 0.78 + bIn * 0.24;
        const bLift = (1 - bIn) * 34;
        const bTilt = (1 - bIn) * 8 - 1.5;
        bookObj.style.transform = `translate3d(0, ${bLift.toFixed(1)}px, 0) scale(${bScale.toFixed(3)}) rotate(${bTilt.toFixed(2)}deg)`;
      }
      if (stamp) {
        const stIn = seg(p, 0.84, 0.96);
        stamp.style.opacity = stIn.toFixed(3);
        stamp.style.transform = `translate3d(0, ${((1 - stIn) * 18).toFixed(1)}px, 0) scale(${(0.92 + stIn * 0.08).toFixed(3)})`;
      }
      if (halo) {
        halo.style.opacity = (0.45 + bIn * 0.45).toFixed(3);
        halo.style.transform = `scale(${(0.95 + bIn * 0.22).toFixed(3)})`;
      }

      // Stage left editorial serif headlines cross-fade cleanly
      const windows = [
        [0.0, 0.0, 0.22, 0.30],
        [0.24, 0.32, 0.48, 0.56],
        [0.50, 0.58, 0.73, 0.80],
        [0.75, 0.84, 1.1, 1.2]
      ];
      copies.forEach((el, idx) => {
        if (!el) return;
        const [a, b, c, d] = windows[idx];
        const fadeIn = idx === 0 ? 1 : seg(p, a, b);
        const fadeOut = idx === 3 ? 0 : seg(p, c, d);
        const op = clamp(fadeIn - fadeOut, 0, 1);
        el.style.opacity = op.toFixed(3);
        el.style.transform = `translate3d(0, ${((1 - fadeIn) * 18 - fadeOut * 14).toFixed(1)}px, 0)`;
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
    initStoryScroll();
    initTabSlider();
    initScrollReveal();
  });
})();
