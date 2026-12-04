/*
 * The trial replay of the audit of 29 October, on a copy of the site as it was then.
 *
 * One camera moves over one layer (a transform, nothing else) along a row of pages,
 * each a frame of the copy of NeRDS 0.3.11 at 1280 pixels wide, plus the page of the
 * finding at 700 wide in 0.3.11 and in 0.3.14, the version that fixed it. What happens
 * comes from data.js, which site-proef.py wrote from the run: the measurements appear
 * on their place in the page and as a line in a margin, the commands of the agents at
 * their own time, the recipe and the Tabs of 2.4.3 really run in the frame.
 *
 * A classic script on purpose: a shielded site on Toon refuses module scripts of its own.
 */
(function () {
  "use strict";

  var D = window.loepProef;
  var root = document.getElementById("proef");
  if (!D || !root) return;
  function part(name) { return root.querySelector("[data-pf='" + name + "']"); }
  var el = {
    view: part("view"), world: part("world"), left: part("left"), right: part("right"), say: part("say"),
    toggle: part("toggle"), clock: part("clock"), rate: part("rate"), tempo: part("tempo"), steps: part("steps"), criteria: part("criteria")
  };
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var GAP = 240;
  var VERSION = "nerds-0.3.11";
  var LINES = 140; // lines kept in a margin; older ones fall off the top

  // ---------- helpers ----------

  function clock(t) {
    var p = D.t0.split(":");
    var all = +p[0] * 3600 + +p[1] * 60 + +p[2] + Math.floor(t);
    function two(n) { return (n < 10 ? "0" : "") + n; }
    return two(Math.floor(all / 3600) % 24) + ":" + two(Math.floor((all % 3600) / 60)) + ":" + two(all % 60);
  }
  function num(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "."); }
  function ratio(r) { return r == null ? "" : String(r).replace(".", ","); }
  function pn(n) { return n ? "P" + (n < 10 ? "0" : "") + n : ""; }

  // An element in a frame, through shadow roots: a list of selectors, each inside the previous one.
  function deep(doc, path) {
    var node = doc;
    for (var i = 0; i < path.length; i++) {
      var scope = node.shadowRoot || node;
      node = scope.querySelector(path[i]);
      if (!node) return null;
    }
    return node;
  }
  function byText(doc, selector, text) {
    var found = null;
    (function walk(scope) {
      scope.querySelectorAll(selector).forEach(function (n) {
        var label = (n.getAttribute("aria-label") || n.textContent || "").trim();
        if (!found && label === text && n.getBoundingClientRect().width > 0) found = n;
      });
      if (found) return;
      scope.querySelectorAll("*").forEach(function (n) { if (!found && n.shadowRoot) walk(n.shadowRoot); });
    })(doc);
    return found;
  }

  // ---------- the world: a row of frames ----------

  var entries = D.track.map(function (p) {
    return { kind: "page", page: p, src: VERSION + p.path, w: 1280, h: 2000, label: pn(p.n) + "  " + p.title };
  });
  var finding = D.track[D.track.length - 1];
  entries.push({ kind: "before", src: VERSION + finding.path, w: 700, h: 800, label: pn(finding.n) + "  0.3.11  700 breed" });
  entries.push({ kind: "after", src: "nerds-" + D.moments.recheck.version + finding.path, w: 700, h: 800, label: pn(finding.n) + "  " + D.moments.recheck.version + "  700 breed" });
  var x = 0;
  entries.forEach(function (e) {
    e.x = x;
    x += e.w + GAP;
    var box = document.createElement("div");
    box.className = "pf-entry";
    box.style.left = e.x + "px";
    box.style.width = e.w + "px";
    var label = document.createElement("p");
    label.className = "pf-entry-label";
    label.textContent = e.label;
    var frame = document.createElement("iframe");
    frame.title = e.label;
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    frame.setAttribute("tabindex", "-1");
    frame.setAttribute("aria-hidden", "true");
    frame.width = e.w;
    frame.height = e.h;
    frame.loading = "eager";
    var marks = document.createElement("div");
    marks.className = "pf-marks";
    box.appendChild(label);
    box.appendChild(frame);
    box.appendChild(marks);
    el.world.appendChild(box);
    e.box = box; e.frame = frame; e.marks = marks;
  });
  var before = entries[entries.length - 2], after = entries[entries.length - 1];
  var address = document.createElement("p");
  address.className = "pf-address";
  address.textContent = "https://nerds.digitaledienst.overheid.nl/";
  el.world.appendChild(address);

  function load(e) {
    return new Promise(function (resolve) {
      e.frame.onload = function () {
        var doc = e.frame.contentDocument;
        // Nothing in the copy leaves it: no links, no forms, no new windows.
        doc.addEventListener("click", function (ev) { if (!ev.isTrusted) return; ev.preventDefault(); }, true);
        e.frame.contentWindow.open = function () { return null; };
        setTimeout(function () {
          // The frame is as tall as its page, so the page never scrolls inside it: the camera moves instead.
          e.h = Math.max(doc.documentElement.scrollHeight, doc.body ? doc.body.scrollHeight : 0);
          e.frame.height = e.h;
          resolve();
        }, 400);
      };
      e.frame.src = e.src;
    });
  }
  function inert(e, on) {
    if (on) e.box.setAttribute("inert", "");
    else e.box.removeAttribute("inert");
  }

  // ---------- the camera ----------

  var cam = { x: 0, y: 0, s: 1 };
  function viewSize() { return { w: el.view.clientWidth, h: el.view.clientHeight }; }
  function apply(c) {
    var v = viewSize();
    el.world.style.transform = "translate(" + (v.w / 2 - c.x * c.s) + "px," + (v.h / 2 - c.y * c.s) + "px) scale(" + c.s + ")";
    el.world.style.setProperty("--pf-px", (1 / c.s).toFixed(4) + "px"); // a line of one screen pixel, at any zoom
  }
  // Camera targets, all from the size of the view at the moment of the shot.
  function fit(e) { return (viewSize().w * 0.94) / e.w; }
  function top(e, s) { s = s || fit(e); return { x: e.x + e.w / 2, y: viewSize().h / 2 / s - 80 / s, s: s }; }
  function bottom(e, s) { s = s || fit(e); return { x: e.x + e.w / 2, y: e.h - viewSize().h / 2 / s, s: s }; }
  function overview() {
    var pages = entries.filter(function (e) { return e.kind === "page"; });
    var w = pages[pages.length - 1].x + pages[pages.length - 1].w;
    var s = (viewSize().w * 0.96) / w;
    return { x: w / 2, y: viewSize().h / 2 / s - 1100, s: s };
  }
  function at(e, box, s) { return { x: e.x + box[0] + box[2] / 2, y: box[1] + box[3] / 2, s: s }; }
  function mix(a, b, f) {
    if (f <= 0) return a;
    if (f >= 1) return b;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, s: Math.exp(Math.log(a.s) + (Math.log(b.s) - Math.log(a.s)) * f) };
  }
  // A path: keyframes [key, camera-or-function]; linear between them, so a fixed speed per piece.
  function along(keys, k) {
    var shots = keys.map(function (p) { return [p[0], typeof p[1] === "function" ? p[1]() : p[1]]; });
    if (k <= shots[0][0]) return shots[0][1];
    for (var i = 1; i < shots.length; i++) {
      if (k <= shots[i][0]) return mix(shots[i - 1][1], shots[i][1], (k - shots[i - 1][0]) / (shots[i][0] - shots[i - 1][0]));
    }
    return shots[shots.length - 1][1];
  }

  // ---------- the margins ----------

  var pending = { L: [], R: [] };
  function line(side, cells, cls) { pending[side].push([cells, cls || ""]); }
  function flush() {
    ["L", "R"].forEach(function (side) {
      var list = side === "L" ? el.left : el.right;
      var batch = pending[side];
      if (!batch.length) return;
      pending[side] = [];
      var frag = document.createDocumentFragment();
      batch.slice(-LINES).forEach(function (b) {
        var li = document.createElement("li");
        if (b[1]) li.className = b[1];
        var names = ["pf-t", "pf-k", "pf-v", "pf-o"];
        b[0].forEach(function (text, i) {
          var span = document.createElement("span");
          span.className = names[i];
          span.textContent = text;
          li.appendChild(span);
        });
        frag.appendChild(li);
      });
      list.appendChild(frag);
      while (list.children.length > LINES) list.removeChild(list.firstChild);
    });
  }
  function mark(e, box, cls) {
    var m = document.createElement("div");
    m.className = "pf-m " + cls;
    m.style.left = box[0] + "px";
    m.style.top = box[1] + "px";
    m.style.width = Math.max(box[2], 4) + "px";
    m.style.height = Math.max(box[3], 4) + "px";
    e.marks.appendChild(m);
    return m;
  }

  // ---------- the timeline: run segments and holds ----------

  var events = []; // [run time, function], fired once in order
  function on(t, fn) { events.push([t, fn]); }
  var segments = [];
  var holds = [];
  var M = D.moments;
  var pages = entries.filter(function (e) { return e.kind === "page"; });
  var step = function (command) { return D.steps.filter(function (s) { return s.command === command; }); };
  var inventory = step("inventory")[0], collect = step("collect")[0], contrast = step("contrast")[0], states = step("states")[0];
  var checks = step("check-site");
  var lastCheck = checks[checks.length - 1];
  var end = M.recheck.at + 1;

  // Speed: the slider sets the base; some stretches run faster, and where a person should see one thing happen it runs slowly.
  var zones;
  var recipe = D.recipe;
  var made = recipe.made;
  var rFrom = made[0][0], rTo = recipe.savedAt;
  zones = [
    { from: rFrom - 2, to: rTo + 1, cap: 1.5 },
    { from: lastCheck.from, to: lastCheck.from + 14, cap: 2 },
    { from: contrast.from, to: contrast.to, cap: 25 },
    { from: states.from, to: states.to, boost: 4 },
    { from: 2656, to: 10780, boost: 4 },
    { from: 10850, to: 23120, boost: 400 },
    { from: 23140, to: M.recheck.at - 5, boost: 400 }
  ];
  function rate(t, user) {
    var r = user;
    zones.forEach(function (z) {
      if (t >= z.from && t < z.to) {
        if (z.boost) r = user * z.boost;
        if (z.cap) r = Math.min(r, z.cap);
      }
    });
    return r;
  }

  // Holds: the clock stands still, the camera does one thing. [run time, seconds, path(f), actions [[second, fn]], line]
  function hold(t, seconds, path, actions) { holds.push({ t: t, d: seconds, path: path, actions: actions || [] }); }

  // ----- the run: camera keys by run time -----
  var runKeys = [];
  function key(t, c) { runKeys.push([t, c]); }

  // 1. Finding the pages: zoomed out, they appear one by one within the real window of the step.
  key(0, overview);
  pages.forEach(function (e, i) {
    on(inventory.from + ((i + 1) * (inventory.to - inventory.from)) / (pages.length + 1), function () {
      e.box.classList.add("pf-found");
      line("L", [clock(inventory.from + i), "gevonden", pn(e.page.n), e.page.path]);
    });
  });
  on(inventory.to, function () {
    before.box.classList.add("pf-found");
    after.box.classList.add("pf-found");
    say("loep vond " + 29 + " pagina's en neemt ze allemaal in de steekproef.");
  });
  on(0, function () { say("loep krijgt één adres: nerds.digitaledienst.overheid.nl."); });

  // 2. The explorer walks the site; the camera goes to the start page, where it records a recipe.
  var home = pages[0];
  on(D.commands.filter(function (c) { return c[1] === "verken"; })[0][0], function () { say("Een agent verkent de site en schrijft recepten om menu's en vensters te openen."); });
  key(rFrom - 40, overview);
  key(rFrom - 2, function () { return top(home); });
  key(made[2][0], function () { return { x: home.x + 1080, y: 180, s: 2.2 }; });
  key(rTo, function () { return { x: home.x + 1080, y: 420, s: 1.6 }; });
  key(rTo + 30, function () { return top(home); });

  var typed = "Testbericht van loep (toegankelijkheidso";
  function homeDoc() { return home.frame.contentDocument; }
  function recipeStep(i, phase) {
    var s = recipe.steps[i];
    var doc = homeDoc();
    var target = deep(doc, s.target) || deep(doc, [s.target[0]]);
    if (s.command === "click") (deep(doc, s.target) || deep(doc, [s.target[0]])).click();
    if (s.command === "select") {
      var select = deep(doc, s.target) || doc.querySelector("select");
      if (select) {
        for (var o = 0; o < select.options.length; o++) if (select.options[o].text.trim() === s.args[0]) select.selectedIndex = o;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    line("L", [phase, "recept", s.command + " " + (s.args[0] || ""), s.name + "  ✓"], "pf-hi");
    return target;
  }
  function textarea() {
    var host = homeDoc().getElementById("feedback-text");
    return host && (host.shadowRoot ? host.shadowRoot.querySelector("textarea") : host.querySelector("textarea"));
  }
  made.forEach(function (c) {
    on(c[0], function () {
      if (c[1] === "click" && c[2] === "2") recipeStep(0, clock(c[0]));
      if (c[1] === "select") recipeStep(1, clock(c[0]));
      if (c[1] === "type") { recipeStep(2, clock(c[0])); }
      if (c[1] === "state" && /process-feedback/.test(c[2])) {
        line("L", [clock(c[0]), "recept", "opgeslagen", recipe.name + ", " + recipe.steps.length + " stappen"], "pf-hi");
        say("Het recept process-feedback is opgenomen: Feedback openen, Vraag kiezen, een tekst typen.");
      }
    });
  });

  // 3. The recipes are replayed, until all of them work. This one on the start page, from a fresh page.
  on(checks[0].from, function () { say("Een script speelt elk recept na, vier keer, tot alles klopt."); });
  checks.forEach(function (c, i) {
    on(c.from, function () { line("L", [clock(c.from), "check-site", "ronde " + (i + 1), ""]); });
  });
  var replayAt = lastCheck.from + 2;
  on(lastCheck.from, function () { home.frame.contentWindow.location.reload(); });
  on(replayAt, function () { recipeStep(0, clock(replayAt)); });
  on(replayAt + 4, function () { recipeStep(1, clock(replayAt + 4)); });
  on(replayAt + 6, function () { recipeStep(2, clock(replayAt + 6)); });
  on(replayAt + 9, function () {
    line("L", [clock(replayAt + 9), "naspelen", recipe.replay.ok ? "klopt" : "mislukt", "na: " + recipe.replay.after], "pf-hi");
    say("Nagespeeld met dezelfde uitkomst: het venster gaat open en de tekst staat erin.");
  });
  key(lastCheck.from, function () { return top(home); });
  key(replayAt + 1, function () { return { x: home.x + 1080, y: 180, s: 2.2 }; });
  key(replayAt + 8, function () { return { x: home.x + 1080, y: 420, s: 1.6 }; });
  key(replayAt + 12, function () { return top(home); });
  key(collect.from, function () { return top(home); });

  // 4. Measuring: page by page, every Tab stop on its place, the camera down each page.
  // The run measured six pages at once and has no time per stop: they share the step evenly.
  function perPage(stepWindow, list, each, start) {
    var span = (stepWindow.to - stepWindow.from) / pages.length;
    pages.forEach(function (e, i) {
      var from = stepWindow.from + i * span, to = from + span;
      key(from + span * 0.06, function () { return top(e); });
      key(to - span * 0.04, function () { return bottom(e); });
      var items = list(e);
      items.forEach(function (item, k) {
        var t = from + span * 0.06 + ((k + 1) * span * 0.88) / (items.length + 1);
        on(t, function () { each(e, item, t, k); });
      });
      if (start) on(from, function () { start(e, i); });
    });
  }
  on(collect.from, function () { say("Nu meet loep elke pagina: twee regel-engines, en een Tab-loop over alles wat focus krijgt, licht, donker en smal."); });
  perPage(collect, function (e) { return e.page.stops; }, function (e, s, t, k) {
    if (s.v === "licht") mark(e, s.box, "pf-m-tab");
    line("L", [clock(t), "tab " + s.v, s.tag + (s.ratio ? " " + ratio(s.ratio) + ":1" : ""), (s.compared ? "focus zichtbaar  " : "niet te vergelijken  ") + pn(e.page.n) + " " + s.text], s.compared ? "" : "pf-doubt");
  });

  // 5. Contrast: every text, control and graphic, light and dark, 1280 and 320 wide.
  on(contrast.from, function () { say("Nu meet loep elk stukje tekst tegen zijn achtergrond. " + num(contrastTotal()) + " keer op deze vijf pagina's."); });
  function contrastTotal() { return pages.reduce(function (n, e) { return n + e.page.contrast.length; }, 0); }
  var zoomAt = null;
  var zoomPage = pages[M.contrast.page];
  var zoomItem = zoomPage.page.contrast.filter(function (m) { return m.at === "licht 1280" && m.text === M.contrast.text; })[0];
  perPage(contrast, function (e) { return e.page.contrast; }, function (e, m, t) {
    if (m.at === "licht 1280") {
      var node = mark(e, m.box, "pf-m-" + m.outcome);
      if (m === zoomItem) node.classList.add("pf-m-now");
    }
    var value = m.ratio != null ? ratio(m.ratio) + (m.required ? " ≥" + ratio(m.required) : "") : m.kind;
    var outcome = { passed: "voldoet", cantTell: "kan niet bepalen", exempt: "vrijgesteld", failed: "voldoet niet", duidelijk: "duidelijk", kandidaat: "nader bekijken", tekstlink: "tekstlink" }[m.outcome] || m.outcome;
    line("L", [clock(t), "contrast", value, outcome + "  " + pn(e.page.n) + " " + m.at + " " + m.text], m.outcome === "cantTell" ? "pf-doubt" : m.outcome === "failed" ? "pf-bad" : m === zoomItem ? "pf-hi" : "");
    if (m === zoomItem) zoomAt = t;
  });
  // the moment: the camera goes to the one text that just reaches the requirement
  (function () {
    var span = (contrast.to - contrast.from) / pages.length;
    var list = zoomPage.page.contrast;
    var k = list.indexOf(zoomItem);
    var t = contrast.from + M.contrast.page * span + span * 0.06 + ((k + 1) * span * 0.88) / (list.length + 1);
    hold(t + 0.001, 7, [
      [0, null],
      [2, function () { return at(zoomPage, zoomItem.box, 3.5); }],
      [5.5, function () { return at(zoomPage, zoomItem.box, 3.5); }],
      [7, function () { return at(zoomPage, zoomItem.box, fit(zoomPage)); }]
    ], [[0.2, function () {
      say("Wit op groen meet " + ratio(zoomItem.ratio) + " : 1. De eis is " + ratio(zoomItem.required) + " : 1. Precies genoeg.");
      line("L", [clock(t), "contrast", zoomItem.fg + " op " + zoomItem.bg, zoomItem.text + "  " + zoomItem.at + "  " + zoomItem.box.join(",")], "pf-hi");
    }]]);
  })();

  // 6. States, the gate, the walks: the camera steps back; the agents take over.
  on(states.from, function () { say("Menu's en vensters gaan open en dicht; loep drukt op pijltjestoetsen en wijst aan met de muis."); });
  key(contrast.to, function () { return bottom(pages[pages.length - 1]); });
  key(states.from + 60, overview);
  on(step("gate")[0].from, function () { say("Een agent bekijkt de beelden van de metingen: alleen bruikbaar bewijs gaat door."); });

  // 7. Every command of an agent, on its own time, in the right margin; its page lights up.
  var kinds = { verken: "verkenner", r: "rondgang", b: "beoordelaar", v: "controleur", a: "laatste ronde" };
  var firstOf = {};
  var agentMark = null;
  D.commands.forEach(function (c) {
    var kind = kinds[c[1].split("-")[0]];
    if (!firstOf[kind]) firstOf[kind] = c[0];
    on(c[0], function () {
      var value = c[2] + (c[3] ? " " + c[3] : "");
      var tail = (c[7] ? "VoiceOver: “" + c[7] + "”  " : "") + pn(c[4]) + (c[5] && c[5] !== 1280 ? " " + c[5] : "");
      line("R", [clock(c[0]), c[1], value, c[6] ? "fout  " + tail : tail], c[6] ? "pf-bad" : c[7] ? "pf-hi" : "");
      var e = pages.filter(function (p) { return p.page.n === c[4]; })[0];
      if (e && c[0] > 2600) {
        if (!agentMark || agentMark.parentNode !== e.marks) {
          if (agentMark) agentMark.remove();
          agentMark = mark(e, [0, 0, e.w, e.h], "pf-m-agent");
        }
      }
    });
  });
  on(firstOf.rondgang, function () { say("Vijftien agents lopen elk een soort pagina rond en schrijven op wat ze zien."); });
  on(firstOf.beoordelaar, function () { say("Per criterium beoordeelt één agent de site, met een dossier van alle metingen."); });
  on(firstOf.controleur, function () { say("Een tweede agent controleert elk oordeel, op een verse pagina."); });
  on(firstOf["laatste ronde"], function () { say("Drie criteria krijgen nog een laatste ronde."); });

  // 8. 2.4.3: the judge presses Tab once, the checker three times. It really runs in the frame of 0.3.11.
  function menu(e) {
    var doc = e.frame.contentDocument;
    var button = byText(doc, "button", "Meer opties");
    if (button) { button.focus(); button.click(); }
  }
  function stopElement(e, name) {
    var doc = e.frame.contentDocument;
    if (name === "Feedback") return deep(doc, ["#nldd-menu-item-0", "button"]);
    if (name === "GitHub") return deep(doc, ["#nldd-menu-item-1", "a"]);
    if (name === "Ga direct naar de inhoud") return deep(doc, ["nldd-skip-link", "a"]);
    if (name === "Richtlijnen") return deep(doc, ["#sidebar-open", "button"]);
    if (name === "Bekijken") return deep(doc, ["#content nldd-collection nldd-card nldd-container:nth-of-type(2) nldd-button", "a"]);
    return null;
  }
  var ring = null;
  function focusOn(e, name) {
    if (ring) { ring.remove(); ring = null; }
    var doc = e.frame.contentDocument;
    if (name === null) {
      var active = doc.activeElement;
      if (active && active.blur) active.blur();
      ring = document.createElement("div");
      ring.className = "pf-m pf-m-outside";
      ring.textContent = "focus buiten de pagina";
      e.marks.appendChild(ring);
      return;
    }
    var target = stopElement(e, name);
    if (!target) return;
    inert(e, false);
    try { target.focus({ focusVisible: true }); } catch (err) { target.focus(); }
    inert(e, true);
    var r = target.getBoundingClientRect();
    ring = mark(e, [r.left - 6, r.top - 6, r.width + 12, r.height + 12], "pf-m-now");
  }
  function tabs(e, stops, t0, gap, who) {
    var actions = [[t0, function () { e.frame.contentWindow.location.reload(); }], [t0 + 0.8, function () { menu(e); }], [t0 + 1.4, function () { focusOn(e, stops[0]); }]];
    stops.slice(1).forEach(function (name, i) {
      actions.push([t0 + 1.4 + gap * (i + 1), function () {
        focusOn(e, name);
        line("R", ["", who, "Tab " + (i + 1), name === null ? "focus verlaat de pagina" : "focus op " + name], name === null ? "pf-bad" : "pf-hi");
      }]);
    });
    return actions;
  }
  var menuCam = function (e) { return function () { return { x: e.x + e.w / 2, y: 260, s: Math.min(2.4, (viewSize().h * 0.8) / 700) }; }; };
  hold(M.judge.at + 0.001, 8, [[0, null], [1.5, menuCam(before)], [8, menuCam(before)]],
    [[0.1, function () { say("De beoordelaar van 2.4.3 opent het menu Meer opties en drukt één keer op Tab. De focus gaat naar GitHub."); }]].concat(tabs(before, M.judge.stops, 1.5, 2, "b-243")));
  hold(M.check.at + 0.001, 12, [[0, null], [1.5, menuCam(before)], [12, menuCam(before)]],
    [[0.1, function () { say("De controleur drukt drie keer op Tab. De focus verlaat de pagina."); }]].concat(tabs(before, M.check.stops, 1.5, 2.2, "v-243")));
  // The finding, and the measurements that carry it: the camera goes between them.
  hold(M.finding.at + 0.001, 7, [[0, null], [1, function () { return top(pages[pages.length - 1]); }], [3.5, menuCam(before)], [7, overview]],
    [[0.1, function () {
      say("2.4.3 voldoet niet: " + M.finding.title + ".");
      M.finding.evidence.forEach(function (id) {
        var c = D.commands.filter(function (x) { return x[8] === id; })[0];
        if (c) line("R", [clock(c[0]), c[1], c[2] + (c[3] ? " " + c[3] : ""), "draagt de bevinding  " + id], "pf-hi");
      });
    }]]);

  // 9. The report, the signature, and the repair: the same page in 0.3.14, the same Tabs.
  on(M.report, function () { say("Het rapport is klaar en verzegeld."); });
  on(M.signed, function () { say("Een mens leest het rapport en tekent."); line("R", [clock(M.signed), "getekend", "zegel", M.seal.slice(0, 16) + "…"], "pf-hi"); });
  key(10780, overview);
  key(M.recheck.at - 8, function () { return { x: (before.x + after.x + after.w) / 2, y: 400, s: (viewSize().w * 0.9) / (after.x + after.w - before.x) }; });
  hold(M.recheck.at + 0.001, 13, [[0, null], [1.5, menuCam(after)], [11, menuCam(after)], [13, function () { return { x: (before.x + after.x + after.w) / 2, y: 400, s: (viewSize().w * 0.9) / (after.x + after.w - before.x) }; }]],
    [[0.1, function () { say("Het designsysteem is hersteld. In NeRDS " + M.recheck.version + " gaat de focus na het menu verder op de pagina."); }]].concat(tabs(after, M.recheck.stops, 1.5, 2.2, "nameting")).concat([[12, function () { say(M.recheck.observed.split(". ")[0] + "."); }]]));
  key(end, function () { return { x: (before.x + after.x + after.w) / 2, y: 400, s: (viewSize().w * 0.9) / (after.x + after.w - before.x) }; });

  events.sort(function (a, b) { return a[0] - b[0]; });
  runKeys.sort(function (a, b) { return a[0] - b[0]; });
  holds.sort(function (a, b) { return a.t - b.t; });

  // ---------- the panel ----------

  function say(text) { if (el.say.textContent !== text) el.say.textContent = text; }
  var chapters = [
    ["Pagina's vinden", inventory.from], ["Verkennen", firstOf.verkenner], ["Recepten naspelen", checks[0].from], ["Meten", collect.from],
    ["Contrast", contrast.from], ["Toestanden", states.from], ["Poort", step("gate")[0].from], ["Rondgang", firstOf.rondgang],
    ["Beoordelen", firstOf.beoordelaar], ["Controleren", firstOf.controleur], ["Laatste ronde", firstOf["laatste ronde"]],
    ["Rapport", M.report], ["Getekend", M.signed], ["Nameting", M.recheck.at]
  ];
  chapters.forEach(function (c) {
    var li = document.createElement("li");
    li.textContent = clock(c[1]).slice(0, 5) + " " + c[0];
    el.steps.appendChild(li);
    c.push(li);
  });
  var cells = D.criteria.map(function (c) {
    var li = document.createElement("li");
    li.innerHTML = "<span></span><span aria-hidden='true'></span>";
    li.firstChild.textContent = c.id;
    el.criteria.appendChild(li);
    return { c: c, li: li, mark: li.lastChild };
  });
  var MARK = { passed: "✓", failed: "✕", inapplicable: "–" };
  var WORD = { passed: "voldoet", failed: "voldoet niet", inapplicable: "niet van toepassing" };
  function paintPanel(t) {
    set(el.clock, clock(t));
    chapters.forEach(function (c, i) {
      var active = t >= c[1] && (i === chapters.length - 1 || t < chapters[i + 1][1]);
      c[2].classList.toggle("pf-done", t >= c[1]);
      if (active) c[2].setAttribute("aria-current", "step"); else c[2].removeAttribute("aria-current");
    });
    cells.forEach(function (x) {
      var rounds = [x.c.judge, x.c.check, x.c.finish].filter(Boolean);
      var now = null, first = false, flip = false;
      rounds.forEach(function (r, i) { if (t >= r[0]) { if (now && now !== r[1]) flip = true; now = r[1]; first = i === 0; } });
      var cls = now ? "pf-" + now + (first ? " pf-first" : "") + (flip ? " pf-flip" : "") : "";
      if (x.li.className !== cls) x.li.className = cls;
      set(x.mark, now ? MARK[now] : "");
      x.li.setAttribute("aria-label", x.c.id + " " + x.c.title + ": " + (now ? WORD[now] : "nog niet beoordeeld"));
    });
  }
  function set(node, text) { if (node.textContent !== text) node.textContent = text; }

  // ---------- playback ----------

  var t = 0, fired = 0, holding = null, held = 0, done = {}, mode = "idle", last = 0, frame = 0;
  var userRate = 40;
  function fromSlider() {
    var v = +el.tempo.value;
    userRate = Math.round(Math.pow(10, (v / 100) * 4));
    el.tempo.setAttribute("aria-valuetext", num(userRate) + " keer zo snel");
  }
  el.tempo.addEventListener("input", fromSlider);
  fromSlider();

  function fire(upto) {
    while (fired < events.length && events[fired][0] <= upto) {
      events[fired][1]();
      fired++;
    }
  }
  function nextHold() {
    for (var i = 0; i < holds.length; i++) if (!done[i] && holds[i].t > t - 1e-6) return i;
    return -1;
  }
  function frameCam() {
    if (holding !== null) {
      var h = holds[holding];
      var keys = h.path.map(function (p) { return [p[0], p[1] === null ? h.from : p[1]]; });
      return along(keys, held);
    }
    return along(runKeys, t);
  }
  function step2(dt) {
    if (holding !== null) {
      var h = holds[holding];
      var before2 = held;
      held += dt;
      h.actions.forEach(function (a) { if (a[0] > before2 && a[0] <= held) a[1](); });
      if (held >= h.d) { done[holding] = true; holding = null; }
      return;
    }
    var r = rate(t, userRate);
    var next = t + dt * r;
    var k = nextHold();
    if (k >= 0 && holds[k].t <= next) {
      next = holds[k].t;
      fire(next);
      t = next;
      holding = k;
      held = 0;
      holds[k].from = along(runKeys, t);
      return;
    }
    if (next >= end) next = end;
    fire(next);
    t = next;
  }
  function paint() {
    // typing runs with the clock, a character at a time, while the recipe is made and replayed
    var area = textarea();
    if (area) {
      var typedAt = made.filter(function (c) { return c[1] === "type"; })[0][0];
      var n = 0;
      if (t >= typedAt && t < lastCheck.from) n = Math.min(typed.length, Math.floor((t - typedAt) * 40));
      if (t >= replayAt + 6) n = Math.min(typed.length, Math.floor((t - replayAt - 6) * 12));
      if (n && area.value !== typed.slice(0, n)) area.value = typed.slice(0, n);
    }
    flush();
    paintPanel(t);
    set(el.rate, holding !== null ? "vertraagd" : "×" + num(Math.round(rate(t, userRate))));
    cam = frameCam();
    apply(cam);
  }
  function tick(now) {
    if (mode !== "playing") return;
    var dt = Math.min(now - last, 100) / 1000;
    last = now;
    step2(dt);
    paint();
    if (t >= end && holding === null) { mode = "ended"; button("Speel opnieuw af", "arrow-clockwise"); return; }
    frame = requestAnimationFrame(tick);
  }
  function button(text, icon) { el.toggle.setAttribute("text", text); el.toggle.setAttribute("start-icon", icon); }
  function play() {
    if (mode === "ended") { location.reload(); return; }
    mode = "playing";
    button("Pauzeer", "pause");
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  function pause() {
    mode = "paused";
    cancelAnimationFrame(frame);
    button("Speel verder", "play");
  }

  // Load every frame, measure the pages, then show the start: the camera stands still until a click.
  entries.forEach(function (e) { inert(e, true); });
  Promise.all(entries.map(load)).then(function () {
    apply(along(runKeys, 0));
    paintPanel(0);
    if (reduced) {
      // Still pictures: the end of each step at once, nothing moves.
      fire(end);
      flush();
      paintPanel(end);
      apply(overview());
      say("Beweging staat uit: alle metingen staan op hun plek, de stappen en criteria in de eindstand.");
      return;
    }
    el.toggle.removeAttribute("disabled");
    el.toggle.addEventListener("click", function () { if (mode === "playing") pause(); else play(); });
  });
  var resized = 0;
  window.addEventListener("resize", function () {
    clearTimeout(resized);
    resized = setTimeout(function () { apply(frameCam()); }, 100);
  });

  // For screenshots and checks: run the clock forward to a run time, stopping before a hold; then play.
  window.loepProef.seek = function (target) {
    while (t < target) {
      var k = nextHold();
      if (k >= 0 && holds[k].t <= target) {
        fire(holds[k].t);
        t = holds[k].t;
        done[k] = true; // a hold that is jumped over is skipped, with its actions
        continue;
      }
      fire(target);
      t = target;
    }
    paint();
    return clock(t);
  };
  window.loepProef.holdTimes = function () { return holds.map(function (h) { return h.t; }); };
  window.loepProef.play = function () { if (mode !== "playing") play(); };
})();
