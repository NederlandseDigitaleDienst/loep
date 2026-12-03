/*
 * Two small additions to the landing page. Without this script the page reads the same.
 *
 * 1. Mark in the list next to the sentence which station of the thread is in view: the
 *    link of the station in the middle of the window gets aria-current, which loep.css
 *    shows as a bar and bold text.
 * 2. Show the play button on the checker's screenshot, and play once on a click: the
 *    marks of the three Tabs appear one after the other. Nothing moves by itself, and
 *    with reduced motion the button stays hidden, because the end state is already there.
 *
 * A classic script on purpose: a shielded site on Toon refuses module scripts of its own.
 */
(function () {
  "use strict";

  function followStations() {
    var links = Array.prototype.slice.call(document.querySelectorAll(".lp-index a[href^='#station-']"));
    if (!links.length || !("IntersectionObserver" in window)) return;

    var byId = {};
    links.forEach(function (link) {
      byId[link.getAttribute("href").slice(1)] = link;
    });

    function mark(id) {
      links.forEach(function (link) {
        if (link === byId[id]) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      });
    }

    // A band around the middle of the window: the station that crosses it is the one in view.
    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) mark(entry.target.id);
        });
      },
      { rootMargin: "-45% 0px -50% 0px" }
    );

    Object.keys(byId).forEach(function (id) {
      var station = document.getElementById(id);
      if (station) observer.observe(station);
    });
  }

  // Long enough for the last mark of loep.css (1.5s delay, 2s ring) to finish.
  var PLAY_MS = 2300;

  function playButtons() {
    if (!window.matchMedia || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    Array.prototype.forEach.call(document.querySelectorAll("[data-play]"), function (button) {
      var target = document.getElementById(button.getAttribute("data-play"));
      var wrapper = button.closest(".lp-play");
      if (!target || !wrapper) return;
      var timer = 0;

      button.addEventListener("click", function () {
        window.clearTimeout(timer);
        target.classList.remove("lp-playing");
        void target.offsetWidth; // restart the animation on a second click
        target.classList.add("lp-playing");
        timer = window.setTimeout(function () {
          target.classList.remove("lp-playing");
        }, PLAY_MS);
      });
      wrapper.hidden = false;
    });
  }

  function enhance() {
    followStations();
    playButtons();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", enhance);
  else enhance();
})();
