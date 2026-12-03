/*
 * Mark in the list next to the sentence which station of the thread is in view.
 *
 * Without this script the list is a set of plain links to the stations, and the page
 * reads the same. With it, the link of the station in the middle of the window gets
 * aria-current, which loep.css shows as a bar and bold text. Nothing moves. A classic
 * script on purpose: a shielded site on Toon refuses module scripts of its own.
 */
(function () {
  "use strict";

  function enhance() {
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

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", enhance);
  else enhance();
})();
