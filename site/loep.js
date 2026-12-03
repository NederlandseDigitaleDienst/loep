/*
 * Follow one finding back, one station at a time.
 *
 * Without this script the thread is an ordered list with every station visible. With it,
 * only the sentence from the report shows at first, and a button reveals the next
 * station and moves the focus to its heading. Nothing moves until someone presses the
 * button, and loep.css skips the animation under prefers-reduced-motion. The buttons move
 * along to the end of the newest station, so the reading order stays heading, content,
 * button. A classic script on purpose: a shielded site on Toon refuses module scripts of
 * its own.
 */
(function () {
  "use strict";

  function enhance() {
    var thread = document.getElementById("draad-lijst");
    var controls = document.getElementById("draad-knoppen");
    var next = document.getElementById("draad-volgende");
    var all = document.getElementById("draad-alles");
    if (!thread || !controls || !next || !all) return;

    var stations = Array.prototype.slice.call(thread.querySelectorAll(":scope > .lp-station"));
    if (stations.length < 2) return;
    var shown = 1;

    function label() {
      if (shown === 1) return "Volg de zin terug";
      return "Volgende stap, " + (shown + 1) + " van " + stations.length;
    }

    function reveal(station, focus) {
      station.hidden = false;
      // The buttons follow the newest station, so Tab from its heading reaches them.
      station.appendChild(controls);
      station.classList.add("lp-arrive");
      if (focus) {
        var heading = station.querySelector("h3");
        if (heading) {
          heading.setAttribute("tabindex", "-1");
          heading.focus({ preventScroll: false });
        }
      }
    }

    function finish() {
      controls.hidden = true;
    }

    stations.forEach(function (station, i) {
      if (i > 0) station.hidden = true;
    });
    next.setAttribute("text", label());
    controls.hidden = false;

    next.addEventListener("click", function () {
      if (shown >= stations.length) return;
      reveal(stations[shown], true);
      shown += 1;
      if (shown >= stations.length) finish();
      else next.setAttribute("text", label());
    });

    all.addEventListener("click", function () {
      var first = stations[shown];
      for (var i = shown; i < stations.length; i += 1) reveal(stations[i], false);
      shown = stations.length;
      finish();
      if (first) reveal(first, true);
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", enhance);
  else enhance();
})();
