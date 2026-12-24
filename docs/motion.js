/* Lightweight GPU-friendly motion controller (zero dependencies). */
(function () {
  "use strict";

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // 1. Sliding spring pill inside segmented tab bar
  function initTabSlider() {
    const nav = document.querySelector(".tabs");
    const slider = document.getElementById("tabSlider");
    const buttons = Array.from(document.querySelectorAll(".tab-btn"));
    if (!nav || !slider || !buttons.length) return;

    const move = (btn) => {
      const idx = Math.max(0, buttons.indexOf(btn));
      slider.style.transform = `translate3d(${idx * 100}%, 0, 0)`;
    };

    const initial = buttons.find((b) => b.classList.contains("active")) || buttons[0];
    move(initial);
    buttons.forEach((btn) => btn.addEventListener("click", () => move(btn)));
  }

  // 2. Scroll-reveal entrance via IntersectionObserver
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
      { threshold: 0.12, rootMargin: "0px 0px -24px 0px" }
    );
    items.forEach((el) => io.observe(el));
  }

  // 3. Ambient cursor spotlight on glass cards (desktop/pointer devices)
  function initSpotlight() {
    if (reduced) return;
    document.querySelectorAll(".card").forEach((card) => {
      card.addEventListener("pointermove", (e) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
        card.style.setProperty("--my", `${e.clientY - rect.top}px`);
      }, { passive: true });
    });
  }

  // 4. Smooth CTA focus jump to YouTube input
  function initStartButton() {
    const cta = document.getElementById("startAnalyzeCta");
    if (!cta) return;
    cta.addEventListener("click", () => {
      const analyzeTab = document.querySelector('.tab-btn[data-tab="analyze"]');
      if (analyzeTab) analyzeTab.click();
      setTimeout(() => {
        const input = document.getElementById("ytUrl");
        if (input) input.focus({ preventScroll: true });
      }, 420);
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    initTabSlider();
    initScrollReveal();
    initSpotlight();
    initStartButton();
  });
})();
