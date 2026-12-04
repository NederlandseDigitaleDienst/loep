/*
 * Two small additions to the landing page. Without this script the page reads the same.
 *
 * 1. Mark in the list next to the sentence which station of the thread is in view: the
 *    link of the station in the middle of the window gets aria-current, which loep.css
 *    shows as a bar and bold text.
 * 2. Show the play button on the checker's screenshot, and play once on a click: the
 *    marks of the three Tabs appear one after the other. Nothing moves by itself, and
 *    with reduced motion the button stays hidden, because the end state is already there.
 * 3. Draw the field of the audit of 29 October, one cell per measurement, from
 *    data/onderzoek.js, which site-replay.py wrote from the run, and play it back on a
 *    click: the cells fall into their fixed places in the order of the run, and the
 *    machine stops at five measurements. With reduced motion only the end state is drawn.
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


  // ---------- 3. The replay: a machine with a fixed raster ----------

  // The raster of site-replay.py: 300 columns. A cell is drawn on whole device pixels,
  // as large as the width allows, so the raster stays sharp at every size.
  var COLS = 300;
  // Run seconds per second of playback. The machine runs fast, slower where a step pours out
  // its measurements, slow just before it stops at one measurement, and stands still there.
  var RATE = 450, APPROACH = 45, APPROACH_RATE = 15, HOLD = 5;
  var DENSE = { collect: 5, contrast: 6, states: 3 }; // seconds of playback for these steps

  var OUTCOME = { passed: "voldoet", failed: "voldoet niet", inapplicable: "niet van toepassing" };
  var MARK = { passed: "✓", failed: "✕", inapplicable: "–" };
  var STATION = {
    inventory: ["Vinden", "inventory zoekt alle pagina's van de site"],
    verkenner: ["Verkennen", "een agent zoekt menu's en vensters en schrijft er recepten voor"],
    "check-site": ["Recepten naspelen", "een script speelt elk recept na, tot alles klopt"],
    collect: ["Meten", "regel-engines, Tab-stops, zoom en herschikken, zes pagina's tegelijk"],
    contrast: ["Contrast", "elke tekst, elk bedieningselement en elk beeld, in twee schema's en op twee breedtes"],
    states: ["Toestanden", "menu's en vensters open en dicht, hover en pijltjestoetsen"],
    gate: ["Poort", "een agent bekijkt de beelden: is het bewijs bruikbaar"],
    rondgang: ["Rondgang", "agents lopen elk paginatype rond en noteren wat ze zien"],
    beoordelaar: ["Beoordelen", "per criterium één agent, met een dossier van de metingen"],
    controleur: ["Controleren", "per criterium een tweede agent, op een verse pagina"],
    afmaakronde: ["Laatste ronde", "drie criteria krijgen nog een ronde"],
    evaluate: ["Rapport", "het rapport wordt geschreven en verzegeld"]
  };

  function number(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }

  function replay() {
    var root = document.getElementById("replay");
    var controls = root && root.querySelector(".lp-replay-controls");
    if (!controls) return;
    var toggle = controls.querySelector("[data-replay='toggle']");
    var again = controls.querySelector("[data-replay='again']");
    function part(name) {
      return root.querySelector("[data-replay='" + name + "']");
    }
    var el = {
      clock: part("clock"), tempo: part("tempo"), station: part("station"), detail: part("detail"),
      now: part("now"), verdicts: part("verdicts"), zoom: part("zoom"), live: part("live")
    };
    var endText = {};
    ["clock", "tempo", "station", "detail", "now", "verdicts"].forEach(function (key) {
      endText[key] = el[key].textContent;
    });
    var pages = Array.prototype.slice.call(root.querySelectorAll(".lp-machine-pages li"));
    var cells = {};
    Array.prototype.forEach.call(root.querySelectorAll("[data-criterion]"), function (cell) {
      cells[cell.getAttribute("data-criterion")] = { el: cell, html: cell.innerHTML, cls: cell.className };
    });
    var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    var data = null, bands = [], anchors = [], walls = null, total = 0;
    var mode = "idle", wall = 0, last = 0, frame = 0, held = null, phase = "", lastKey = null;

    function load(done) {
      if (window.loepReplay) return done();
      var script = document.createElement("script");
      script.src = "data/onderzoek.js";
      script.onload = done;
      document.head.appendChild(script);
    }

    // ----- drawing: the colours of the design system, one glyph per outcome -----

    function colours(node) {
      var probe = document.createElement("span");
      node.appendChild(probe);
      var out = {};
      var vars = {
        tint: "--semantics-surfaces-tinted-background-color", F: "--context-content-color",
        T: "--semantics-content-critical-color", O: "--semantics-content-accent-color",
        D: "--context-content-secondary-color", A: "--semantics-categories-paars-filled-background-color"
      };
      Object.keys(vars).forEach(function (key) {
        probe.style.color = "var(" + vars[key] + ")";
        out[key] = getComputedStyle(probe).color;
      });
      node.removeChild(probe);
      return out;
    }

    function prepareBands() {
      bands = data.bands.map(function (band) {
        var wrap = root.querySelector(".lp-band[data-band='" + band.id + "']");
        var canvas = wrap.querySelector("canvas");
        var segment = new Uint16Array(band.cells.length);
        var at = 0;
        band.segments.forEach(function (n, s) {
          segment.fill(s, at, at + n);
          at += n;
        });
        var times = null;
        if (band.id === "agents") {
          times = new Float64Array(data.obs.t.length);
          var sum = 0;
          data.obs.t.forEach(function (dt, i) { sum += dt; times[i] = sum; });
        }
        return {
          data: band, wrap: wrap, canvas: canvas, ctx: canvas.getContext("2d"), segment: segment, times: times,
          count: wrap.querySelector("[data-count]"), ring: wrap.querySelector(".lp-band-ring"), drawn: 0, colours: null
        };
      });
    }

    function draw(b, upto) {
      var ctx = b.ctx, cells = b.data.cells, c = b.colours, agents = b.data.id === "agents";
      var P = b.pitch, C = Math.max(1, P - 1), D = Math.max(1, Math.round(C / 3));
      for (var i = b.drawn; i < upto; i++) {
        var x = (i % COLS) * P, y = Math.floor(i / COLS) * P, g = cells.charAt(i);
        if (b.segment[i] % 2) {
          ctx.fillStyle = c.tint;
          ctx.fillRect(x, y, P, P);
        }
        ctx.fillStyle = agents ? c.A : c[g];
        if (g === "F" || (C < 4 && g !== "D")) ctx.fillRect(x, y, C, C);
        else if (g === "T") for (var r = 0; r < C; r++) ctx.fillRect(x, y + r, r + 1, 1);
        else if (g === "O") {
          ctx.fillRect(x, y, C, 1); ctx.fillRect(x, y + C - 1, C, 1);
          ctx.fillRect(x, y, 1, C); ctx.fillRect(x + C - 1, y, 1, C);
        } else ctx.fillRect(x + Math.floor((C - D) / 2), y + Math.floor((C - D) / 2), D, D);
      }
      b.drawn = Math.max(b.drawn, upto);
    }

    // Size the canvas to the width it has: a whole number of device pixels per cell.
    function clear(b) {
      var dpr = window.devicePixelRatio || 1;
      var room = b.canvas.parentNode.clientWidth;
      b.pitch = Math.max(1, Math.floor((room * dpr) / COLS));
      var w = COLS * b.pitch, h = Math.ceil(b.data.cells.length / COLS) * b.pitch;
      if (b.canvas.width !== w) b.canvas.width = w;
      if (b.canvas.height !== h) b.canvas.height = h;
      // On a narrow screen with one device pixel per cell, one cell per pixel is wider than the room: then it scales down a little.
      b.canvas.style.width = Math.min(w / dpr, room) + "px";
      b.colours = colours(b.wrap);
      b.ctx.clearRect(0, 0, w, h);
      b.drawn = 0;
    }

    // How many cells of a band stand at run time t: on their own time for the agents,
    // evenly within the step for the others, because the run has no time per measurement.
    function visible(b, t) {
      var n = b.data.cells.length;
      if (b.times) {
        var lo = 0, hi = n;
        while (lo < hi) {
          var mid = (lo + hi) >> 1;
          if (b.times[mid] <= t) lo = mid + 1; else hi = mid;
        }
        return lo;
      }
      if (t <= b.data.from) return 0;
      return Math.min(n, Math.floor(((t - b.data.from) * n) / (b.data.to - b.data.from) + 1e-6));
    }

    function cellTime(b, i) {
      if (b.times) return b.times[i];
      return b.data.from + ((i + 1) * (b.data.to - b.data.from)) / b.data.cells.length;
    }

    // ----- the timetable: run time against playback time, computed once -----

    function plan() {
      var byId = {};
      bands.forEach(function (b) { byId[b.data.id] = b; });
      anchors = Array.prototype.map.call(document.querySelectorAll(".lp-moments > [data-moment]"), function (card) {
        var band = card.getAttribute("data-band"), cell = +card.getAttribute("data-cell");
        var at = band ? cellTime(byId[band], cell) : data.report;
        if (card.getAttribute("data-moment") === "check") at = criterion("2.4.3").check.at;
        return { card: card, band: band && byId[band], cell: cell, at: at };
      }).sort(function (a, b) { return a.at - b.at; });

      var dense = data.steps.filter(function (s) { return DENSE[s.command]; });
      function rate(t) {
        var r = RATE;
        dense.forEach(function (s) {
          if (t >= s.from && t < s.to) r = Math.min(r, (s.to - s.from) / DENSE[s.command]);
        });
        anchors.forEach(function (a) {
          if (t >= a.at - APPROACH && t < a.at) r = Math.min(r, APPROACH_RATE);
        });
        return r;
      }
      // walls[i]: seconds of playback at run second i, without the stops.
      var end = Math.ceil(data.report);
      walls = new Float64Array(end + 1);
      for (var i = 0; i < end; i++) walls[i + 1] = walls[i] + 1 / rate(i);
      anchors.forEach(function (a, k) {
        a.wallFrom = wallOf(a.at) + k * HOLD;
        a.wallTo = a.wallFrom + HOLD;
      });
      total = walls[end] + anchors.length * HOLD + 1.5; // the last second and a half: the signature
    }

    function wallOf(t) {
      var i = Math.min(Math.floor(t), walls.length - 2);
      return walls[i] + (walls[i + 1] - walls[i]) * (t - i);
    }

    // Run time at playback time w, and the measurement the machine stands still at, if any.
    function runAt(w) {
      var shift = 0;
      for (var k = 0; k < anchors.length; k++) {
        if (w >= anchors[k].wallFrom && w < anchors[k].wallTo) return { t: anchors[k].at, hold: anchors[k] };
        if (w >= anchors[k].wallTo) shift += HOLD;
      }
      var w0 = w - shift;
      if (w0 >= walls[walls.length - 1]) return { t: data.signed, hold: null };
      var lo = 0, hi = walls.length - 1;
      while (lo < hi - 1) {
        var mid = (lo + hi) >> 1;
        if (walls[mid] <= w0) lo = mid; else hi = mid;
      }
      return { t: lo + (w0 - walls[lo]) / (walls[hi] - walls[lo]), hold: null };
    }

    // ----- what the page shows at run time t -----

    function criterion(id) {
      return data.criteria.filter(function (c) { return c.id === id; })[0];
    }

    function clock(seconds) {
      var parts = data.t0.split(":");
      var all = +parts[0] * 3600 + +parts[1] * 60 + +parts[2] + Math.floor(seconds);
      var h = Math.floor(all / 3600), m = Math.floor((all % 3600) / 60), s = all % 60;
      return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
    }

    function set(node, text) {
      if (node && node.textContent !== text) node.textContent = text;
    }

    function station(t) {
      var best = null;
      function consider(key, from, to) {
        if (t >= from && t <= to && (!best || from >= best.from)) best = { key: key, from: from };
      }
      data.steps.forEach(function (s) {
        if (STATION[s.command] && s.to > s.from) consider(s.command, s.from, s.to);
      });
      consider("gate", data.gateReview.from, data.gateReview.to);
      var kinds = {};
      data.sessions.forEach(function (s) {
        var k = kinds[s.kind] || (kinds[s.kind] = { from: s.from, to: s.to });
        k.from = Math.min(k.from, s.from);
        k.to = Math.max(k.to, s.to);
      });
      Object.keys(kinds).forEach(function (kind) { consider(kind, kinds[kind].from, kinds[kind].to); });
      return best ? best.key : null;
    }

    function standing(c, t) {
      var s = { outcome: null, busy: false, first: false, turned: null };
      [c.judge, c.check, c.finish].filter(Boolean).forEach(function (round, i) {
        if (t >= round.from && t < round.at) s.busy = true;
        if (t >= round.at) {
          if (s.outcome && s.outcome !== round.outcome) s.turned = round.at;
          s.outcome = round.outcome;
          s.first = i === 0;
        }
      });
      return s;
    }

    function paintCells(t, hold) {
      data.criteria.forEach(function (c) {
        var cell = cells[c.id];
        if (!cell) return;
        var s = standing(c, t);
        var cls = "lp-cell " + (s.outcome ? "lp-cell-" + s.outcome : "lp-cell-wait");
        var state = s.outcome ? (s.first ? "eerste oordeel " : "") + OUTCOME[s.outcome] : "nog niet beoordeeld";
        if (s.busy) cls += " lp-cell-busy";
        if (s.first) cls += " lp-cell-first";
        if (s.turned !== null) cls += " lp-cell-flip";
        if (hold && hold.card.getAttribute("data-moment") === "check" && c.id === "2.4.3") cls += " lp-cell-now";
        if (cell.el.className !== cls) cell.el.className = cls;
        set(cell.el.querySelector(".lp-cell-mark"), s.busy && !s.outcome ? "…" : s.outcome ? MARK[s.outcome] : "");
        set(cell.el.querySelector(".lp-cell-state"), (s.busy ? "bezig, " : "") + state);
      });
    }

    function show(hold) {
      if (held === hold) return;
      held = hold;
      bands.forEach(function (b) { b.ring.hidden = true; });
      if (!hold) {
        el.zoom.hidden = true;
        el.zoom.textContent = "";
        return;
      }
      var copy = hold.card.cloneNode(true);
      copy.removeAttribute("id");
      el.zoom.textContent = "";
      el.zoom.appendChild(copy);
      el.zoom.setAttribute("aria-hidden", "true");
      var target = hold.band ? hold.band.wrap : root.querySelector(".lp-band-verdicts");
      el.zoom.style.top = target.offsetTop + "px";
      el.zoom.hidden = false;
      el.zoom.classList.remove("lp-zoom-left");
      if (hold.band) {
        var P = hold.band.pitch, x = (hold.cell % COLS) * P + P / 2, y = Math.floor(hold.cell / COLS) * P + P / 2;
        var scale = hold.band.canvas.clientWidth / hold.band.canvas.width;
        hold.band.ring.style.left = x * scale + "px";
        hold.band.ring.style.top = y * scale + "px";
        hold.band.ring.hidden = false;
        // the card stands on the other half, so the ring stays in view
        if (x / hold.band.canvas.width > 0.45) el.zoom.classList.add("lp-zoom-left");
      }
      set(el.live, "Van dichtbij: " + hold.card.querySelector(".lp-moment-title").textContent);
    }

    function paint() {
      var at = runAt(wall);
      var t = at.t;
      var signed = t >= data.signed;
      var shown = signed ? data.report : t;
      bands.forEach(function (b) {
        var n = visible(b, shown);
        if (at.hold && at.hold.band === b) n = Math.max(n, at.hold.cell + 1);
        if (n < b.drawn) clear(b);
        draw(b, n);
        set(b.count, number(n));
        b.wrap.classList.toggle("lp-band-now", n > 0 && n < b.data.cells.length && !at.hold);
      });
      pages.forEach(function (li) { li.classList.toggle("lp-in", shown >= data.pagesFound.at); });
      root.classList.toggle("lp-replay-waiting", shown < data.pagesFound.at);
      paintCells(shown, at.hold);
      var checked = data.criteria.filter(function (c) { return shown >= (c.finish || c.check).at; }).length;
      set(el.verdicts, String(checked));

      set(el.clock, clock(signed ? data.signed : shown));
      // Between two stations the last one stays named: the machine waits there.
      var key = signed ? null : station(shown) || lastKey;
      lastKey = key;
      var name = signed ? "Getekend" : shown >= data.report ? "Rapport" : key ? STATION[key][0] : "";
      set(el.station, name);
      set(el.detail, signed ? "Een mens heeft het rapport gelezen en getekend." : shown >= data.report ? "Het rapport is klaar en verzegeld." : key ? STATION[key][1] : "");
      if (name && name !== phase) {
        phase = name;
        if (!at.hold) set(el.live, name);
      }
      var speed = at.hold ? "stil" : signed ? "einde" : "×" + Math.round(rateNow());
      set(el.tempo, speed);

      var agents = bands.filter(function (b) { return b.times; })[0];
      var now = "";
      var running = bands.filter(function (b) { return !b.times && b.drawn > 0 && b.drawn < b.data.cells.length; });
      if (running.length) {
        now = "audit " + stepOf(running[0]) + "  " + running.map(function (b) {
          return number(b.drawn) + " / " + number(b.data.cells.length) + " " + b.data.unit;
        }).join(", ");
      } else if (agents.drawn > 0 && !signed) {
        var i = agents.drawn - 1;
        var session = data.sessions[data.obs.s[i]];
        var page = data.obs.p[i];
        now = session.id + "  " + data.commands[data.obs.c[i]] + (page >= 0 ? "  " + data.pages[page].title : "");
      }
      set(el.now, now);
      show(at.hold);
    }

    function stepOf(b) {
      return { engines: "collect", focus: "collect", contrast: "contrast", states: "states" }[b.data.id];
    }

    function rateNow() {
      var a = runAt(wall), b = runAt(wall + 0.25);
      return Math.max(1, (b.t - a.t) * 4);
    }

    // ----- play, pause, again -----

    function button(node, text, icon) {
      node.setAttribute("text", text);
      node.setAttribute("start-icon", icon);
    }

    function tick(now) {
      if (mode !== "playing") return;
      wall += Math.min(now - last, 100) / 1000;
      last = now;
      paint();
      if (wall >= total) return finish();
      frame = window.requestAnimationFrame(tick);
    }

    function play() {
      if (mode === "ended" || mode === "idle") restart();
      mode = "playing";
      button(toggle, "Pauzeer", "pause");
      again.hidden = false;
      last = performance.now();
      frame = window.requestAnimationFrame(tick);
    }

    function pause() {
      mode = "paused";
      window.cancelAnimationFrame(frame);
      button(toggle, "Speel verder", "play");
    }

    function restart() {
      wall = 0;
      phase = "";
      lastKey = null;
      held = null;
      bands.forEach(clear);
      paint();
    }

    // The end state: every cell drawn, the words as the page has them without a script.
    function endState() {
      bands.forEach(function (b) {
        clear(b);
        draw(b, b.data.cells.length);
        set(b.count, number(b.data.cells.length));
        b.wrap.classList.remove("lp-band-now");
        b.ring.hidden = true;
      });
      Object.keys(endText).forEach(function (key) { set(el[key], endText[key]); });
      Object.keys(cells).forEach(function (id) {
        cells[id].el.className = cells[id].cls;
        cells[id].el.innerHTML = cells[id].html;
      });
      pages.forEach(function (li) { li.classList.add("lp-in"); });
      root.classList.remove("lp-replay-waiting");
      el.zoom.hidden = true;
      el.zoom.textContent = "";
      held = null;
    }

    function finish() {
      mode = "ended";
      button(toggle, "Speel opnieuw af", "arrow-clockwise");
      if (document.activeElement === again) toggle.focus();
      again.hidden = true;
      endState();
    }

    function ready(done) {
      load(function () {
        if (!data) {
          data = window.loepReplay;
          prepareBands();
          plan();
        }
        done();
      });
    }

    // Draw the end state at once, so the canvas carries the design system's colours.
    ready(endState);
    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function () {
        if (!data) return;
        if (mode === "playing" || mode === "paused") {
          bands.forEach(clear);
          paint();
        } else endState();
      });
    }
    // A verdict that gets the focus is never under the card: the card steps aside.
    root.addEventListener("focusin", function (event) {
      if (event.target.closest && event.target.closest("[data-criterion]")) el.zoom.hidden = true;
    });
    var resized = 0;
    window.addEventListener("resize", function () {
      window.clearTimeout(resized);
      resized = window.setTimeout(function () {
        if (!data) return;
        if (mode === "playing" || mode === "paused") {
          bands.forEach(clear);
          paint();
        } else endState();
      }, 150);
    });
    if (reduced) return;
    toggle.addEventListener("click", function () {
      if (mode === "playing") return pause();
      ready(play);
    });
    again.addEventListener("click", function () {
      window.cancelAnimationFrame(frame);
      mode = "idle";
      play();
    });
    controls.hidden = false;
  }

  function enhance() {
    followStations();
    playButtons();
    replay();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", enhance);
  else enhance();
})();
