/*
 * The trial replay of the audit of 29 October, on the pages as they were then.
 *
 * All 29 pages of the sample hang in one band of columns, each page under the one before, in
 * the order of the run. One camera moves over that band (a transform on one layer, nothing
 * else): it pulls back to show the whole stack, rides down a page as loep measures it, and
 * zooms in on an element when something happens there. Far away a page is the screenshot loep
 * took of it during the run; close up it becomes a live copy of NeRDS 0.3.11, the version that
 * was online, built from its source. Everything that happens comes from data.js, which
 * site-proef.py wrote from the run: the measurements land on their place on the page and as a
 * line in the left margin, every command of an agent at its own time in the right margin, the
 * recipe and the Tabs of 2.4.3 really run in the copy.
 *
 * A classic script on purpose: a shielded site on Toon refuses module scripts of its own.
 */
(function () {
  "use strict";

  var D = window.loepProef;
  var root = document.getElementById("proef");
  if (!D || !root) return;
  function part(name) { return root.querySelector("[data-pf='" + name + "']"); }
  // The panel stays; the stage is built anew for every jump in time, from a copy of how it was at the start.
  var ui = {
    say: part("say"), subs: part("subs"), subToggle: part("subToggle"), toggle: part("toggle"), voiceButton: part("voice"), back: part("back"), next: part("next"), again: part("again"), clock: part("clock"), rate: part("rate"),
    meter: part("meter"), steps: part("steps"), criteria: part("criteria"), site: part("site"), read: part("read"), announce: part("announce"),
    intro: part("intro"), skip: part("skip"), outro: part("outro"), outroAgain: part("outroAgain"), points: []
  };
  var pristine = part("stage").cloneNode(true);
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var player = { mode: "idle" };

  // The recorded voice. One audio element, unlocked by the click that starts playing, so a browser lets
  // it speak later too. Off for a visitor who asks for less motion, and off when the visitor says so,
  // for the rest of the visit. Without it everything runs on reading time, the captions stay.
  // In a sandbox without an origin, storage throws: then a choice lasts for this page only.
  function stored(key) { try { return sessionStorage.getItem(key); } catch (e) { return null; } }
  function store(key, value) { try { sessionStorage.setItem(key, value); } catch (e) { /* this page only */ } }
  // Each fragment is fetched once and played with Web Audio: one request per fragment, also in a
  // browser that would ask for a sound file in pieces, and a fragment that fails is asked again.
  var Ctx = window.AudioContext || window.webkitAudioContext;
  var voice = {
    lines: null,
    on: !!Ctx && !reduced && stored("loep-proef-stem") !== "uit",
    ctx: null,
    node: null,
    current: "",
    started: 0,
    seq: 0,
    data: {},
    // For checks: per fragment its start and end on the clock of the AudioContext, and how it ended.
    log: [],
    active: function () { return !!(voice.lines && voice.on); },
    // Within the click that starts playing: the browser lets the voice speak from here on.
    unlock: function () {
      if (!Ctx) return;
      if (!voice.ctx) {
        voice.ctx = new Ctx();
        var b = voice.ctx.createBufferSource();
        b.buffer = voice.ctx.createBuffer(1, 1, 22050);
        b.connect(voice.ctx.destination);
        b.start(0);
      }
      if (voice.ctx.state !== "running") voice.ctx.resume().catch(function () {});
    },
    // The sound of a fragment, fetched with a few tries: after half a second, one, two, or as long as the server asks.
    load: function (file) {
      if (!voice.data[file]) {
        voice.data[file] = fetchRetry("stem/" + file, 4).then(function (r) { return r.arrayBuffer(); });
        voice.data[file].catch(function () { delete voice.data[file]; });
      }
      return voice.data[file];
    },
    speak: function (file, next) {
      if (!voice.active() || player.mode !== "playing" || !voice.ctx) return;
      voice.halt("next");
      var seq = ++voice.seq, asked = performance.now();
      voice.current = file;
      voice.load(file).then(function (raw) {
        // decodeAudioData takes the buffer over: a copy, so the fragment can be played again.
        return new Promise(function (ok, fail) { voice.ctx.decodeAudioData(raw.slice(0), ok, fail); });
      }).then(function (buffer) {
        // The fetched bytes are let go once decoded: a jump back asks the browser's cache again.
        delete voice.data[file];
        if (seq !== voice.seq) return;
        // Late after a retry: the fragment starts where the picture is, or not at all.
        var late = (performance.now() - asked) / 1000;
        if (late > buffer.duration - 0.3) return;
        var node = voice.ctx.createBufferSource();
        node.buffer = buffer;
        node.connect(voice.ctx.destination);
        var entry = { file: file, start: voice.ctx.currentTime, offset: late > 0.25 ? late : 0, seconds: buffer.duration, end: null, how: null };
        voice.log.push(entry);
        if (voice.log.length > 200) voice.log.shift();
        node.onended = function () {
          if (!entry.how) { entry.how = "end"; entry.end = voice.ctx.currentTime; }
          if (voice.node === node) voice.node = null;
        };
        node.entry = entry;
        node.start(0, late > 0.25 ? late : 0);
        if (run) run.heard(buffer.duration - (late > 0.25 ? late : 0));
        voice.node = node;
        voice.started = voice.ctx.currentTime - (late > 0.25 ? late : 0);
      }).catch(function () { if (seq === voice.seq && run) run.voiceFailed(); });
      voice.preload(next);
    },
    preload: function (files) { (files || []).forEach(function (f) { voice.load(f).catch(function () { /* asked again when it is said */ }); }); },
    halt: function (why) {
      if (!voice.node) return;
      var e = voice.node.entry;
      if (e && !e.how) { e.how = why || "stop"; e.end = voice.ctx.currentTime; }
      try { voice.node.stop(); } catch (x) { /* already ended */ }
      voice.node = null;
    },
    pause: function () { if (voice.ctx && voice.ctx.state === "running") voice.ctx.suspend().catch(function () {}); },
    resume: function () { if (voice.ctx && voice.ctx.state !== "running") voice.ctx.resume().catch(function () {}); },
    stop: function () { voice.seq++; voice.halt("stop"); voice.current = ""; }
  };
  // A request that fails, or that the server refuses for now (429, 503), is made again after a pause.
  function fetchRetry(url, tries) {
    return fetch(url).then(function (r) {
      if (r.ok) return r;
      if (tries > 1 && (r.status === 429 || r.status >= 500)) return wait(r, tries).then(function () { return fetchRetry(url, tries - 1); });
      throw new Error(r.status + " " + url);
    }, function (err) {
      if (tries > 1) return wait(null, tries).then(function () { return fetchRetry(url, tries - 1); });
      throw err;
    });
  }
  function wait(r, tries) {
    var after = r && +r.headers.get("Retry-After");
    var ms = after > 0 ? Math.min(after, 20) * 1000 : 500 * Math.pow(2, 4 - tries);
    return new Promise(function (ok) { setTimeout(ok, ms); });
  }

  // A picture the server refused or lost (a limit on requests, a dropped connection) is asked for again,
  // a few times, a little later each time: a server that counts per minute gets room, and not all
  // pictures come back at once.
  var RETRY = [2, 5, 15, 30];
  root.addEventListener("error", function (ev) {
    var img = ev.target;
    if (!img || img.tagName !== "IMG" || !img.getAttribute("src")) return;
    var n = +(img.getAttribute("data-retry") || 0);
    if (n >= 4) return;
    img.setAttribute("data-retry", n + 1);
    setTimeout(function () {
      if (!img.isConnected) return;
      var src = img.getAttribute("src").replace(/[?&]r=\d+$/, "");
      img.setAttribute("src", src + (src.indexOf("?") < 0 ? "?" : "&") + "r=" + (n + 1));
    }, (RETRY[n] + Math.random()) * 1000);
  }, true);

  var W = 1280;          // the width the run measured at, and the width of a page in the band
  var LABEL = 64;        // room above a page for its label
  var GAP_Y = 120, GAP_X = 200;
  var CAP = 1.75;        // the camera never shows the text of a page larger than this
  var DETAIL = 4;        // except for a deliberate cut-out of one detail
  var LINES = 160;       // lines kept in a margin
  var M = D.moments;

  // ---------- helpers ----------

  function two(n) { return (n < 10 ? "0" : "") + n; }
  function clock(t) {
    var p = D.t0.split(":");
    var all = +p[0] * 3600 + +p[1] * 60 + +p[2] + Math.floor(t);
    return two(Math.floor(all / 3600) % 24) + ":" + two(Math.floor((all % 3600) / 60)) + ":" + two(all % 60);
  }
  function num(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "."); }
  function ratio(r) { return r == null ? "" : String(r).replace(".", ","); }
  function pn(n) { return n ? "P" + two(n) : ""; }
  function set(node, text) { if (node.textContent !== text) node.textContent = text; }
  // The subtitle. A line of the narrator shows until its time is over (on the clock of playing, so a
  // pause keeps it); a message of the page itself stays until the next line.
  var sub = { on: stored("loep-proef-ondertitel") !== "uit", until: Infinity, text: "" };
  function say(text, opts) {
    opts = opts || {};
    set(ui.say, text);
    ui.say.classList.toggle("pf-caption-small", !!opts.small);
    sub.text = text;
    sub.until = opts.until == null ? Infinity : opts.until;
    sub.queue = opts.queue || [];
    ui.say.classList.toggle("pf-on", sub.on && !!text);
  }
  // A spoken line comes in parts, each on its own time within the fragment.
  function subTick(now) {
    while (sub.queue && sub.queue.length && now >= sub.queue[0].at) {
      var part = sub.queue.shift();
      set(ui.say, part.text);
      sub.text = part.text;
      ui.say.classList.toggle("pf-on", sub.on);
    }
    if (sub.text && now > sub.until) { sub.text = ""; ui.say.classList.remove("pf-on"); }
  }
  function deep(doc, path) {
    var node = doc;
    for (var i = 0; i < path.length; i++) {
      node = (node.shadowRoot || node).querySelector(path[i]);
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
  // A button that opens a menu or window says so with aria-expanded, on itself or on the component around it.
  function expanded(b) {
    if (!b) return false;
    if (b.getAttribute("aria-expanded") === "true") return true;
    var host = b.getRootNode && b.getRootNode().host;
    return !!(host && host.getAttribute && host.getAttribute("aria-expanded") === "true");
  }
  // Any open window in a copy, wherever it sits among the shadow roots.
  function openDialog(d) {
    var found = null;
    (function walk(scope) {
      scope.querySelectorAll("*").forEach(function (n) {
        if (!found && n.tagName === "DIALOG" && n.open) found = n;
        if (!found && n.shadowRoot) walk(n.shadowRoot);
      });
    })(d);
    return found;
  }
  // Opening a menu or window in a copy is a click, and a click toggles: a second one closes again. So
  // click only while it is closed, look again a moment later, and click once more if the button or its
  // component was not ready yet, for at most two seconds from the first click. A copy that is still
  // loading after a jump gets up to ten seconds to show the button. Jumping and playing end alike.
  // A click that was just given has not shown yet: the component updates a moment later. A second
  // click in that moment would close it again, so it counts as open for a short while.
  function opening(b) { return !!(b && b.pfClicked && performance.now() - b.pfClicked < 400); }
  function press1(b) {
    try { b.focus({ preventScroll: true }); } catch (err) { /* not focusable yet */ }
    b.pfClicked = performance.now();
    b.click();
  }
  // Do something with an element of a copy as soon as it is there: right away while playing, and after
  // a jump into the middle of a moment once the copy has loaded, for at most ten seconds.
  function when(getDoc, find, fn, alive) {
    var until = performance.now() + 10000;
    (function attempt() {
      if (alive && !alive()) return;
      var d = getDoc(), el = d && find(d);
      if (el) fn(el, d);
      else if (performance.now() < until) setTimeout(attempt, 100);
    })();
  }
  function openIn(getDoc, find, isOpen, missing) {
    var now = performance.now(), until = now + 10000, seen = false;
    (function attempt() {
      var d = getDoc(), b = d && find(d);
      if (b && isOpen(d, b)) return;
      if (b) {
        if (!seen) until = Math.min(until, performance.now() + 2000);
        seen = true;
        if (!opening(b)) press1(b);
      }
      if (performance.now() < until) setTimeout(function () {
        var d2 = getDoc(), b2 = d2 && find(d2);
        if (!(b2 && isOpen(d2, b2))) attempt();
      }, 300);
      else if (!seen && missing) missing();
    })();
  }

  // ---------- one replay: the whole state as it follows from the run time ----------

  // A replay starts at time 0 and only goes forward. To go back, the stage is restored and a new replay
  // runs forward to the new time without animation: the state at a time is the same, played or jumped to.
  // The text of every copy, fetched once for the visit: a jump builds the stage anew, not its copies.
  var copies = {};
  function Replay() {
  var el = {
    stage: part("stage"), view: part("view"), world: part("world"), left: part("left"), right: part("right"), links: part("links"), say: ui.say,
    nowL: part("nowL"), nowR: part("nowR"), countL: part("countL"), countR: part("countR"), restL: part("restL"), restR: part("restR"),
    clock: ui.clock, rate: ui.rate, criteria: ui.criteria
  };
  // The camera moves the world, never the view. Focus that lands in a copy (a menu that opens, a window
  // that takes focus) makes the browser scroll the view to show it, and then the stage is empty: undo it.
  el.view.addEventListener("scroll", function () { if (el.view.scrollTop || el.view.scrollLeft) { el.view.scrollTop = 0; el.view.scrollLeft = 0; } });

  // ---------- the band: every page, in the order of the run ----------

  var QGAP = 80, QUAD = [["licht", 1280, "licht"], ["donker", 1280, "donker"], ["licht", 320, "320-licht"], ["donker", 320, "320-donker"]];
  var pages = D.track.map(function (p) {
    var e = { p: p, n: p.n, h: p.h, mode: "licht", marks: [], flash: 0 };
    e.f = Math.min(1, p.h / p.hn);            // the narrow page, scaled to fit the height of the page
    e.nx = (W - 360 * e.f) / 2;
    var box = document.createElement("div");
    box.className = "pf-entry";
    box.style.width = W + "px";
    box.style.height = p.h + "px";
    var label = document.createElement("p");
    label.className = "pf-entry-label";
    label.textContent = pn(p.n) + "  " + p.title;
    var face = document.createElement("div");
    face.className = "pf-face";
    ["licht", "donker"].forEach(function (k) {
      var img = document.createElement("img");
      img.alt = "";
      img.className = "pf-img pf-img-" + k;
      // The light one at once; the dark one when the page first shows it, so a visit starts with few requests.
      if (k === "licht") img.src = "beelden/" + two(p.n) + "-" + k + ".webp";
      else img.setAttribute("data-src", "beelden/" + two(p.n) + "-" + k + ".webp");
      img.width = W;
      img.height = p.h;
      img.decoding = "async";
      face.appendChild(img);
    });
    var narrow = document.createElement("div");
    narrow.className = "pf-narrow";
    narrow.style.width = "360px";
    narrow.style.height = p.hn + "px";
    narrow.style.transform = "translate(" + e.nx + "px,0) scale(" + e.f + ")";
    var nimg = document.createElement("img");
    nimg.alt = "";
    nimg.setAttribute("data-src", "beelden/" + two(p.n) + "-smal.webp");
    nimg.width = 360;
    nimg.height = p.hn;
    var nmarks = document.createElement("div");
    nmarks.className = "pf-marks";
    narrow.appendChild(nimg);
    narrow.appendChild(nmarks);
    var marks = document.createElement("div");
    marks.className = "pf-marks";
    // Which variant of the page is shown: scheme and width, as the director sets it.
    var tag = document.createElement("p");
    tag.className = "pf-tag";
    box.appendChild(tag);
    e.tag = tag;
    box.appendChild(label);
    box.appendChild(face);
    box.appendChild(narrow);
    box.appendChild(marks);
    box.appendChild(buildQuad(e));
    el.world.appendChild(box);
    e.box = box; e.face = face; e.wide = marks; e.narrowMarks = nmarks; e.frames = {};
    return e;
  });
  var byN = {};
  pages.forEach(function (e) { byN[e.n] = e; });

  // Four variants measured at once: the same page four times, whole, side by side on the place of the
  // one page, each at its true size and with its own label. Wide 1280 from the run; 320 wide from the copy.
  // All four as high as the page: the narrow ones then stand visibly narrower next to the wide ones.
  function buildQuad(e) {
    var p = e.p, h320 = p.h320 || p.hn, k = Math.min(1, p.h / h320);
    var quad = document.createElement("div");
    quad.className = "pf-quad";
    var x = 0;
    e.quad = { el: quad, subs: [], w: 0, h: p.h };
    QUAD.forEach(function (q) {
      var w = q[1], h = w === W ? p.h : h320, scale = w === W ? 1 : k;
      var sub = document.createElement("div");
      sub.className = "pf-sub";
      sub.style.left = x + "px";
      sub.style.width = w + "px";
      sub.style.height = h + "px";
      sub.style.transform = "scale(" + scale + ")";
      var img = document.createElement("img");
      img.alt = "";
      img.width = w;
      img.height = h;
      img.dataset.src = "beelden/" + two(p.n) + "-" + q[2] + ".webp";
      var layer = document.createElement("div");
      layer.className = "pf-marks";
      sub.appendChild(img);
      sub.appendChild(layer);
      var chip = document.createElement("p");
      // The two narrow ones are too narrow for two labels on one line: the first one sits a row higher.
      chip.className = "pf-chip" + (q[2] === "320-licht" ? " pf-chip-up" : "");
      chip.style.left = x + "px";
      chip.textContent = q[0] + "\n" + w;
      quad.appendChild(sub);
      quad.appendChild(chip);
      e.quad.subs.push({ x: x, w: w, h: h, k: scale, img: img, layer: layer });
      x += w * scale + QGAP;
    });
    e.quad.w = x - QGAP;
    quad.style.width = e.quad.w + "px";
    quad.style.height = e.quad.h + "px";
    quad.style.left = (W - e.quad.w) / 2 + "px";
    return quad;
  }
  // The pictures a page shows only in another variant, dark or narrow, or in the four side by side:
  // loaded the first time it needs them.
  function variants(e, four) {
    if (!e) return;
    var scope = four ? e.quad.el : e.box;
    Array.prototype.forEach.call(scope.querySelectorAll("img[data-src]"), function (img) {
      if (!img.getAttribute("src") && (four || !e.quad.el.contains(img))) img.setAttribute("src", img.getAttribute("data-src"));
    });
  }
  // The camera on the four: the whole of them, with room above for the labels.
  function quadShot(e) {
    var v = viewSize(), q = e.quad, room = 96;
    var s = Math.min(1, (v.w * 0.94) / q.w, (v.h * 0.94 - room) / q.h);
    var x0 = e.x + (W - q.w) / 2, y0 = e.y - room / s;
    return { x: x0 + q.w / 2, y: y0 + (q.h + room / s) / 2, s: s };
  }
  // gone: the mark would be cleared again before the time a jump lands on, so it is not drawn at all.
  function quadMark(e, v, box, cls, side, gone) {
    var sub = e.quad.subs[v];
    if (box[0] < 0 || box[1] < 0 || box[0] + box[2] > sub.w + 1 || box[1] + box[3] > sub.h + 1) return null;
    if (gone) {
      if (lastMark[side] && lastMark[side].m) lastMark[side].m.classList.remove("pf-m-now");
      lastMark[side] = { m: null, seq: ++markSeq, world: { x: e.x + (W - e.quad.w) / 2 + sub.x + (box[0] + box[2] / 2) * sub.k, y: e.y + (box[1] + box[3] / 2) * sub.k } };
      return null;
    }
    var m = document.createElement("div");
    m.className = "pf-m " + cls;
    m.style.left = box[0] + "px";
    m.style.top = box[1] + "px";
    m.style.width = Math.max(box[2], 4) + "px";
    m.style.height = Math.max(box[3], 4) + "px";
    sub.layer.appendChild(m);
    var world = { x: e.x + (W - e.quad.w) / 2 + sub.x + (box[0] + box[2] / 2) * sub.k, y: e.y + (box[1] + box[3] / 2) * sub.k };
    if (side) {
      if (lastMark[side] && lastMark[side].m) lastMark[side].m.classList.remove("pf-m-now");
      m.classList.add("pf-m-now");
      lastMark[side] = { m: m, seq: ++markSeq, world: world };
    }
    return m;
  }

  // The band in columns: contiguous runs of pages, as many columns as make the whole stack largest on screen.
  var sheet = { w: 0, h: 0 };
  function layout() {
    var v = viewSize(), best = null;
    var sizes = pages.map(function (e) { return LABEL + e.h + GAP_Y; });
    for (var k = 1; k <= 14; k++) {
      var cols = split(sizes, k);
      if (!cols) continue;
      var w = cols.length * W + (cols.length - 1) * GAP_X;
      var h = Math.max.apply(null, cols.map(function (c) { return c.reduce(function (a, i) { return a + sizes[i]; }, 0); }));
      var s = Math.min((v.w * 0.96) / w, (v.h * 0.94) / h);
      if (!best || s > best.s) best = { s: s, cols: cols, w: w, h: h };
    }
    best.cols.forEach(function (c, ci) {
      var y = 0;
      c.forEach(function (i) {
        var e = pages[i];
        e.x = ci * (W + GAP_X);
        e.col = ci;
        e.y = y + LABEL;
        e.box.style.left = e.x + "px";
        e.box.style.top = e.y + "px";
        y += sizes[i];
      });
    });
    sheet = { w: best.w, h: best.h };
  }
  function split(sizes, k) {
    var lo = Math.max.apply(null, sizes), hi = sizes.reduce(function (a, b) { return a + b; }, 0);
    function pack(limit) {
      var cols = [[]], sum = 0;
      sizes.forEach(function (s, i) {
        if (sum + s > limit && cols[cols.length - 1].length) { cols.push([]); sum = 0; }
        cols[cols.length - 1].push(i);
        sum += s;
      });
      return cols;
    }
    while (hi - lo > 1) {
      var mid = (lo + hi) / 2;
      if (pack(mid).length <= k) hi = mid; else lo = mid;
    }
    var cols = pack(hi);
    return cols.length === k ? cols : null;
  }

  // A page shows the light or dark screenshot, the narrow one, both schemes side by side, or the
  // live copy on top. The director sets scheme and width; the visitor's own preference plays no part.
  var TAGS = { licht: "licht, 1280 breed", donker: "donker, 1280 breed", smal: "licht, 360 breed", beide: "" };
  function setMode(e, mode, tag) {
    e.tag.textContent = tag != null ? tag : TAGS[mode];
    if (e.mode === mode) return;
    e.mode = mode;
    if (mode !== "licht") variants(e);
    // The four of the next page in the row of contrast come along, so they are there when it is its turn.
    if (mode === "beide") { variants(e, true); variants(pages[pages.indexOf(e) + 1], true); }
    e.box.classList.toggle("pf-dark", mode === "donker");
    e.box.classList.toggle("pf-is-narrow", mode === "smal");
    e.box.classList.toggle("pf-both", mode === "beide");
    Object.keys(e.frames).forEach(function (k) { scheme(e.frames[k]); });
  }
  // The pages being measured right now carry their variant; the tag stays in sight while the camera rides down.
  var taggedPages = [];
  function tagged(e, on) {
    e.box.classList.toggle("pf-tagged", on);
    taggedPages = taggedPages.filter(function (o) { return o !== e; });
    if (on) taggedPages.push(e);
    else e.tag.style.transform = "";
  }
  function pinTags(c, v) {
    var top = c.y - v.h / 2 / c.s, left = c.x - v.w / 2 / c.s;
    taggedPages.forEach(function (e) {
      var y = Math.max(0, Math.min(e.h - 200, top - e.y + 8 / c.s));
      var x = Math.max(e.mode === "smal" ? e.nx : 0, Math.min(W - 400, left - e.x + 8 / c.s));
      e.tag.style.transform = "translate(" + x.toFixed(1) + "px," + y.toFixed(1) + "px)";
    });
  }
  function scheme(fr) {
    if (!fr.ready) return;
    var dark = fr.scheme ? fr.scheme === "dark" : fr.e.mode === "donker";
    fr.frame.contentDocument.documentElement.setAttribute("data-scheme", dark ? "dark" : "light");
  }

  // ---------- live copies ----------

  // A copy is written into its frame as srcdoc, with a <base> to its own folder: a site that forbids
  // being framed (frame-ancestors 'none') still shows it, and the copy keeps the origin of this page.
  function copyUrl(path) { return new URL(path, location.href).href; }
  function copyHtml(path) {
    var url = copyUrl(path);
    if (!copies[url]) copies[url] = fetchRetry(url, 4).then(function (r) { return r.text(); });
    return copies[url];
  }
  function copyInto(frame, path) {
    var url = copyUrl(path);
    copyHtml(path).then(function (html) {
      var folder = url.replace(/[^/]*$/, ""), base = '<base href="' + folder + '">' + GUARD;
      // Addresses of the copy itself absolute as well: Firefox fetches ahead before it has seen the <base>.
      var absolute = function (v) { return /^(#|[a-z][a-z0-9+.-]*:|\/\/)/i.test(v) ? v : new URL(v, folder).href; };
      // Only in the markup: the text of an inline script stays as it is.
      html = html.split(/(<script\b[^>]*>[\s\S]*?<\/script>)/i).map(function (piece, i) {
        if (i % 2) return piece.replace(/^<script\b[^>]*>/i, function (tag) { return tag.replace(/(\ssrc=")([^"]*)"/i, function (m, a, v) { return a + absolute(v) + '"'; }); });
        return rewrite(piece);
      }).join("");
      function rewrite(html) { return html.replace(/(\s(?:src|href|poster)=")([^"]*)"/gi, function (m, a, v) { return a + absolute(v) + '"'; })
        .replace(/(\ssrcset=")([^"]*)"/gi, function (m, a, v) { return a + v.split(",").map(function (part) { var bits = part.trim().split(/\s+/); bits[0] = absolute(bits[0]); return bits.join(" "); }).join(", ") + '"'; })
        .replace(/url\((['"]?)(?!data:|#|[a-z]+:|\/\/)([^'")]+)\1\)/gi, function (m, q, v) { return "url(" + q + absolute(v) + q + ")"; }); }
      html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, function (h) { return h + base; }) : base + html;
      if (frame.isConnected) frame.srcdoc = html;
    }, function () { delete copies[url]; });
  }
  // First in the copy: it counts every script or stylesheet that did not load, and every module that
  // could not be imported, so a copy without its components is loaded again before it shows.
  var GUARD = "<script>window.__loepFailed=0;addEventListener('error',function(e){var t=e.target;if(t&&(t.tagName==='SCRIPT'||t.tagName==='LINK'))window.__loepFailed++;},true);" +
    "addEventListener('unhandledrejection',function(e){if(/import|fetch/i.test(String(e.reason&&e.reason.message||e.reason)))window.__loepFailed++;});<\/script>";

  // A copy of a page in an iframe on the place of the page: [version, width, x, scale] say which and where.
  var liveCount = 0;
  function live(e, key, opts) {
    opts = opts || {};
    if (e.frames[key]) return e.frames[key];
    var fr = { e: e, key: key, width: opts.width || W, x: opts.x || 0, scale: opts.scale || 1, scheme: opts.scheme || null, ready: false };
    var frame = document.createElement("iframe");
    frame.title = pn(e.n);
    frame.setAttribute("tabindex", "-1");
    frame.setAttribute("aria-hidden", "true");
    frame.className = "pf-live";
    frame.width = fr.width;
    frame.height = opts.height || e.h;
    frame.style.transform = "translate(" + fr.x + "px,0) scale(" + fr.scale + ")";
    frame.onload = function () {
      var doc = frame.contentDocument;
      if (!frame.hasAttribute("srcdoc")) return;
      // A copy that went to a real address anyway (a script setting location) is put back.
      if (!doc || doc.URL !== "about:srcdoc") { frame.setAttribute("srcdoc", frame.getAttribute("srcdoc")); return; }
      // Nothing in the copy leaves it: no links, also not where the director clicks, no forms, no new windows.
      doc.addEventListener("click", function (ev) {
        var path = ev.composedPath ? ev.composedPath() : [ev.target];
        if (ev.isTrusted || path.some(function (n) { return n.tagName === "A" && n.hasAttribute("href"); })) ev.preventDefault();
      }, true);
      doc.addEventListener("submit", function (ev) { ev.preventDefault(); }, true);
      frame.contentWindow.open = function () { return null; };
      // The copy may not write to the clipboard of the visitor; a copy button still does what it did in the run.
      try { Object.defineProperty(frame.contentWindow.navigator, "clipboard", { value: { writeText: function () { return Promise.resolve(); }, readText: function () { return Promise.resolve(""); } } }); } catch (err) { /* keep the browser's own */ }
      if (broken()) return;
      fr.ready = true;
      scheme(fr);
      // Ready, it may now cover a copy under it: looked at again, also when nothing moves.
      setTimeout(function () { if (!broken()) { frame.classList.add("pf-ready"); gateCopies(cam, viewSize()); uncover(); } }, 250);
      // A component that is imported late can still fail: looked at once more.
      setTimeout(broken, 2000);
    };
    // A copy with a part that did not load is parsed again, a little later each time; it shows only when whole.
    var tries = 0;
    function broken() {
      var w = frame.contentWindow;
      if (!w || !w.__loepFailed || tries >= 4 || !frame.isConnected) return false;
      tries++;
      fr.ready = false;
      frame.classList.remove("pf-ready");
      setTimeout(function () { reloadCopy(fr); }, 500 * Math.pow(2, tries - 1));
      return true;
    }
    var path = /^\/deze-pagina-bestaat-niet/.test(e.p.path) ? "/404.html" : e.p.path;
    e.box.insertBefore(frame, e.wide);
    copyInto(frame, "nerds-" + (opts.version || "0.3.11") + path);
    fr.frame = frame;
    e.frames[key] = fr;
    liveCount++;
    return fr;
  }
  // Loading the page again: the same srcdoc, parsed anew.
  function reloadCopy(fr) { if (fr.frame.hasAttribute("srcdoc")) fr.frame.setAttribute("srcdoc", fr.frame.getAttribute("srcdoc")); }
  function drop(e, key) {
    var fr = e.frames[key];
    if (!fr) return;
    fr.frame.remove();
    delete e.frames[key];
    liveCount--;
    // A copy it covered is drawn again, also when nothing moves.
    gateCopies(cam, viewSize());
  }
  function dropAll(except) {
    // The copy of a moment still to come stays: it is loaded ahead so it is sharp when the moment begins.
    pages.forEach(function (e) { Object.keys(e.frames).forEach(function (k) { if (k !== except && k.indexOf("spot-") !== 0) drop(e, k); }); });
  }
  function doc(fr) { return fr && fr.ready ? fr.frame.contentDocument : null; }

  // ---------- the camera ----------

  var cam = { x: 0, y: 0, s: 1 };
  var size = null;
  function viewSize() { return size || (size = { w: el.view.clientWidth, h: el.view.clientHeight }); }
  var pxStep = 0;
  function apply(c) {
    var v = viewSize();
    el.world.style.transform = "translate(" + (v.w / 2 - c.x * c.s) + "px," + (v.h / 2 - c.y * c.s) + "px) scale(" + c.s + ")";
    if (taggedPages.length) pinTags(c, v);
    if (voPanel && voPanel.corner) placeVo(c, v);
    // Lines of a fixed width on screen, recalculated only when the zoom changes a step.
    // From afar the labels of a moment would be larger than the pages they belong to.
    var far = c.s < 0.4;
    if (far !== el.world.classList.contains("pf-far")) el.world.classList.toggle("pf-far", far);
    var step = Math.round(Math.log(c.s) / Math.log(1.25));
    if (step !== pxStep) { pxStep = step; el.world.style.setProperty("--pf-px", (1 / Math.pow(1.25, step)).toFixed(4) + "px"); }
    gateCopies(c, v);
  }
  // A live copy costs the browser a whole page of pixels at full resolution, also when the camera shows
  // it a few pixels wide: fourteen of them took gigabytes, and a phone closed the tab. A copy that is too
  // small to read, outside the view, or covered by a later copy on the same place is not drawn; the
  // screenshot or the copy over it shows the same page. It stays loaded and laid out, so it is there at
  // once when the camera comes close or the copy over it goes.
  var MIN_COPY = 120; // pixels on screen, in width
  function gateCopies(c, v) {
    pages.forEach(function (e) {
      // In the order of the page: a later copy lies over an earlier one.
      var list = [];
      for (var k in e.frames) list.push(e.frames[k]);
      list.sort(function (a, b) { return a.frame.compareDocumentPosition(b.frame) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1; });
      // From the top one down, so whether a copy over it is drawn is already known.
      list.slice().reverse().forEach(function (fr) {
        var i = list.indexOf(fr), s = c.s * fr.scale, w = (+fr.frame.width || fr.width) * s, h = (+fr.frame.height || e.h) * s;
        var x = v.w / 2 + (e.x + fr.x - c.x) * c.s, y = v.h / 2 + (e.y - c.y) * c.s;
        var shown = w >= MIN_COPY && x < v.w && x + w > 0 && y < v.h && y + h > 0 && !list.slice(i + 1).some(function (o) { return covers(o, fr); });
        if (shown === !!fr.gated) { fr.gated = !shown; fr.frame.classList.toggle("pf-gated", !shown); }
      });
      standIn(e, list);
    });
  }
  // A special page hides its screenshots and shows only its copy. With no copy drawn, a screenshot
  // stands in for it, of the same width: the narrow one for a narrow copy, the wide one otherwise.
  function standIn(e, list) {
    var top = null;
    if (e.box.classList.contains("pf-special") && !list.some(function (fr) { return !fr.gated && fr.frame.style.visibility !== "hidden"; })) top = list[list.length - 1];
    var w = top ? (+top.frame.width || top.width) * top.scale : 0, h = top ? (+top.frame.height || e.h) * top.scale : 0;
    var kind = top ? (w <= 400 ? "narrow" : "wide") : "";
    var at = top ? [kind, top.x, w, h].join() : "";
    if (at === (e.standIn || "")) return;
    e.standIn = at;
    if (kind) variants(e);
    e.box.classList.toggle("pf-stand-narrow", kind === "narrow");
    e.box.classList.toggle("pf-stand-wide", kind === "wide");
    // The wide screenshot shows only where the copy would be, and the outline of the copy stays.
    e.face.style.clipPath = kind === "wide" ? "inset(0 " + Math.max(0, W - top.x - w) + "px " + Math.max(0, e.h - h) + "px " + top.x + "px)" : "";
    if (!e.standBox) { e.standBox = document.createElement("div"); e.standBox.className = "pf-stand"; e.box.insertBefore(e.standBox, e.wide); }
    e.standBox.hidden = !kind;
    if (kind) { e.standBox.style.left = top.x + "px"; e.standBox.style.width = w + "px"; e.standBox.style.height = Math.min(h, e.h) + "px"; }
  }
  // Whether copy o is drawn and lies over all of copy fr: both start at the top of the page.
  function covers(o, fr) {
    if (o.gated || !o.frame.classList.contains("pf-ready") || o.frame.style.visibility === "hidden") return false;
    var ow = (+o.frame.width || o.width) * o.scale, fw = (+fr.frame.width || fr.width) * fr.scale;
    var oh = (+o.frame.height || 0) * o.scale, fh = (+fr.frame.height || 0) * fr.scale;
    return o.x <= fr.x && o.x + ow >= fr.x + fw && oh >= fh;
  }
  function toScreen(x, y) {
    var v = viewSize();
    return { x: v.w / 2 + (x - cam.x) * cam.s, y: v.h / 2 + (y - cam.y) * cam.s };
  }
  // A shot fits a box in the middle with room around it, and never closer than the cap.
  function fit(x, y, w, h, cap, pad) {
    var v = viewSize();
    pad = pad == null ? 0.1 : pad;
    var s = Math.min(cap || CAP, (v.w * (1 - 2 * pad)) / w, (v.h * (1 - 2 * pad)) / h);
    return { x: x + w / 2, y: y + h / 2, s: s };
  }
  function overview() { return fit(0, -LABEL, sheet.w, sheet.h, 1, 0.02); }
  function group(list) {
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    list.forEach(function (e) { x0 = Math.min(x0, e.x); y0 = Math.min(y0, e.y - LABEL); x1 = Math.max(x1, e.x + W); y1 = Math.max(y1, e.y + e.h); });
    return fit(x0, y0, x1 - x0, y1 - y0, 1, 0.03);
  }
  // On a page: its width fills the middle, the camera centred on height y of the page.
  function ride(e, y, narrow) {
    var v = viewSize();
    var w = narrow ? 360 * e.f : W, x = narrow ? e.x + e.nx : e.x;
    var s = Math.min(CAP, (v.w * 0.92) / w);
    var half = v.h / 2 / s;
    var cy = e.h + 2 * LABEL < 2 * half ? e.y + e.h / 2 : Math.max(e.y - LABEL + half, Math.min(e.y + e.h - half + 40 / s, e.y + y));
    return { x: x + w / 2, y: cy, s: s };
  }
  // An element on a page, with enough of the page around it to know where it is.
  function on(e, box, cap, narrow) {
    var b = narrow ? [e.x + e.nx + box[0] * e.f, e.y + box[1] * e.f, box[2] * e.f, box[3] * e.f] : [e.x + box[0], e.y + box[1], box[2], box[3]];
    var cx = b[0] + b[2] / 2, cy = b[1] + b[3] / 2;
    var w = Math.max(b[2], cap > CAP ? 0 : 640), h = Math.max(b[3], cap > CAP ? 0 : 420);
    var pad = cap > CAP ? 0.3 : 0.1, f = fit(cx - w / 2, cy - h / 2, w, h, cap || CAP, pad);
    // The element of the moment stays above the band where the subtitle floats.
    var v = viewSize(), band = Math.min(100, v.h * 0.18);
    var sc = Math.min(f.s, Math.max(v.h * (1 - 2 * pad) - band, v.h * 0.35) / h);
    return { x: f.x, y: f.y + band / 2 / sc, s: sc };
  }
  function mix(a, b, f) {
    if (f <= 0) return a;
    if (f >= 1) return b;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, s: Math.exp(Math.log(a.s) + (Math.log(b.s) - Math.log(a.s)) * f) };
  }
  function shot(k) { return typeof k === "function" ? k() : k; }
  // Keyframes [time, shot]; straight lines between them, so a fixed speed per piece. Binary search: there are many.
  function along(keys, k) {
    if (!keys.length) return overview();
    if (k <= keys[0][0]) return shot(keys[0][1]);
    var lo = 0, hi = keys.length - 1;
    if (k >= keys[hi][0]) return shot(keys[hi][1]);
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (keys[mid][0] <= k) lo = mid; else hi = mid; }
    return mix(shot(keys[lo][1]), shot(keys[hi][1]), (k - keys[lo][0]) / (keys[hi][0] - keys[lo][0]));
  }

  // ---------- marks on the pages, lines in the margins ----------

  var lastMark = { L: null, R: null }, markSeq = 0;
  var landingTo = null; // the time a jump runs forward to, while it does
  function mark(e, box, cls, side, narrow) {
    // A mark lies on its own page or not at all: a box outside the variant's page has no place.
    var width = narrow ? 360 : W, height = narrow ? e.p.hn : e.h;
    if (box[0] < 0 || box[1] < 0 || box[0] + box[2] > width + 1 || box[1] + box[3] > height + 1) return null;
    var m = document.createElement("div");
    m.className = "pf-m " + cls;
    m.style.left = box[0] + "px";
    m.style.top = box[1] + "px";
    m.style.width = Math.max(box[2], 4) + "px";
    m.style.height = Math.max(box[3], 4) + "px";
    (narrow ? e.narrowMarks : e.wide).appendChild(m);
    var world = narrow ? { x: e.x + e.nx + (box[0] + box[2] / 2) * e.f, y: e.y + (box[1] + box[3] / 2) * e.f } : { x: e.x + box[0] + box[2] / 2, y: e.y + box[1] + box[3] / 2 };
    if (side) {
      if (lastMark[side] && lastMark[side].m) lastMark[side].m.classList.remove("pf-m-now");
      m.classList.add("pf-m-now");
      lastMark[side] = { m: m, seq: ++markSeq, world: world };
    }
    return m;
  }
  // A mark on an element in a live copy goes along with that element while both are there: a window
  // that slides open, a menu that unfolds or a field that pushes it down never leaves the ring behind
  // where the element was when it was drawn. box(r) turns the element's rectangle into the box of the mark.
  function follow(e, m, el, box) {
    if (!m || !el) return m;
    (function place() {
      if (!m.isConnected || !el.isConnected) return;
      var r = el.getBoundingClientRect();
      if (r.width) {
        var b = box(r);
        m.style.left = b[0] + "px";
        m.style.top = b[1] + "px";
        m.style.width = Math.max(b[2], 4) + "px";
        m.style.height = Math.max(b[3], 4) + "px";
        ["L", "R"].forEach(function (side) { if (lastMark[side] && lastMark[side].m === m) lastMark[side].world = { x: e.x + b[0] + b[2] / 2, y: e.y + b[1] + b[3] / 2 }; });
      }
      requestAnimationFrame(place);
    })();
    return m;
  }
  // When a page moves on to its next variant, what passed goes; what needs a closer look stays.
  function clearMarks(e) {
    [e.wide, e.narrowMarks].concat(e.quad.subs.map(function (s) { return s.layer; })).forEach(function (layer) {
      Array.prototype.slice.call(layer.children).forEach(function (m) { if (!m.classList.contains("pf-keep")) m.remove(); });
    });
  }
  var transient = [];
  var played = 0; // seconds of playing, the clock of everything that comes and goes
  function blink(e, box, seconds) {
    var m = box ? mark(e, box, "pf-m-agent", "R") : null;
    // Without a box the action belongs to the page as a whole: its line is only drawn from afar, where it
    // points at a page; close up it would end on a spot where nothing happened.
    if (!box) lastMark.R = { m: null, seq: ++markSeq, page: true, world: { x: e.x + W / 2, y: e.y + 200 } };
    e.box.classList.add("pf-busy");
    e.flash = played + (seconds || 0.6);
    if (m) transient.push([m, played + (seconds || 0.6)]);
  }
  function expire() {
    if (captionUntil && captionUntil <= played) { captionUntil = 0; hideCaption(); }
    // A side with nothing to do goes quiet: its wall dims, its title stays.
    var idleL = played - lastTile.L > 3, idleR = played - lastTile.R > 3;
    el.left.classList.toggle("pf-idle", idleL);
    el.right.classList.toggle("pf-idle", idleR);
    set(el.restL, !idleL ? "" : t >= gates[0].from ? "Het script is klaar met meten; nu werken de agents." : "Het script wacht even.");
    set(el.restR, !idleR ? "" : t < firstOf.rondgang ? "De agents wachten tot het meten klaar is." : "De agents zijn even stil.");
    transient = transient.filter(function (x) { if (x[1] <= played) { x[0].remove(); return false; } return true; });
    pages.forEach(function (e) { if (e.flash && e.flash <= played) { e.flash = 0; e.box.classList.remove("pf-busy"); } });
  }

  // ---------- the margins: a wall of small tiles, one per measurement ----------
  // Left the script measures, right the agents look. A tile shows what was measured in the shape of
  // its kind: the two colours of a contrast, the ring of a Tab stop, the picture an agent took.
  // The newest tile is briefly larger; below the wall one line says in words what just happened.
  var pending = { L: [], R: [] };
  var counts = { L: {}, R: {} };
  var total = { L: 0, R: 0 };
  var recent = { L: [], R: [] };
  function tile(side, spec) {
    spec.seq = total[side]++;
    pending[side].push(spec);
    recent[side].push(spec);
    if (recent[side].length > 400) recent[side].shift();
    counts[side][spec.c || spec.k] = (counts[side][spec.c || spec.k] || 0) + 1;
  }
  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  var SHEET = 100, ACROSS = 10;
  function render(s) {
    var li = node("li", "pf-tile pf-t-" + s.k + (s.cls ? " " + s.cls : ""));
    if (s.k === "page") {
      li.style.backgroundImage = "url(beelden/" + two(s.n) + "-licht.webp)";
    } else if (s.k === "stop") {
      var ring = node("span", "pf-ring" + (s.v === 2 ? " pf-ring-narrow" : ""), s.text || s.tag);
      li.appendChild(ring);
      li.appendChild(node("span", "pf-seq", String(s.seq)));
      if (s.v === 1) li.classList.add("pf-on-dark");
    } else if (s.k === "swatch") {
      if (s.bg) li.style.background = "#" + s.bg;
      var word = node("span", "pf-word", s.word || "Aa");
      if (s.fg) word.style.color = "#" + s.fg;
      li.appendChild(word);
      li.appendChild(node("span", "pf-ratio", s.ratio));
    } else if (s.k === "quiet") {
      var dot = node("span", "pf-dot");
      if (s.bg) dot.style.background = "#" + s.bg;
      if (s.fg) dot.style.borderColor = "#" + s.fg;
      li.appendChild(dot);
    } else if (s.k === "rule") {
      li.appendChild(node("span", "pf-sign", s.sign));
      li.appendChild(node("span", "pf-rule", s.rule));
      var bar = node("span", "pf-bar");
      bar.style.width = Math.min(100, 18 * Math.log2(1 + s.count)) + "%";
      li.appendChild(bar);
    } else if (s.k === "pic") {
      var sheet = Math.floor(s.spot / SHEET), cell = s.spot % SHEET;
      li.style.backgroundImage = "url(duimen/" + two(sheet) + ".webp)";
      li.style.backgroundPosition = ((cell % ACROSS) * 100) / (ACROSS - 1) + "% " + (Math.floor(cell / ACROSS) * 100) / (ACROSS - 1) + "%";
    } else if (s.k === "vo") {
      var wave = node("span", "pf-wave");
      for (var i = 0; i < 7; i++) wave.appendChild(node("i"));
      li.appendChild(wave);
      li.appendChild(node("span", "pf-text", fitWords(s.text)));
    } else {
      // key, say, act: a sign and a few words
      if (s.sign) li.appendChild(node("span", "pf-sign", s.sign));
      if (s.text) li.appendChild(node("span", "pf-text", fitWords(s.text)));
    }
    if (s.p) li.appendChild(node("span", "pf-p", s.p));
    return li;
  }
  // A tile has room for about ten letters a line: a longer word ends in an ellipsis, it never breaks in two.
  function fitWords(text) {
    return String(text).split(/\s+/).map(function (w) { return w.length > 10 ? w.slice(0, 9) + "…" : w; }).join(" ");
  }
  var lines = { L: [], R: [] }, lineFor = { L: 0, R: 0 };
  var lastTile = { L: 0, R: 0 };
  var grown = { L: null, R: null };
  function flush() {
    ["L", "R"].forEach(function (side) {
      var list = side === "L" ? el.left : el.right;
      var batch = pending[side];
      if (!batch.length) return;
      pending[side] = [];
      if (list.classList.contains("pf-summary")) return;
      var first = trim(side), cols = list.cols || list.lastCols || 1;
      var frag = document.createDocumentFragment(), last = null;
      batch.forEach(function (spec) { if (spec.seq >= first) { last = render(spec); last.spec = spec; frag.appendChild(last); } });
      list.appendChild(frag);
      last = list.lastChild;
      if (grown[side]) grown[side].classList.remove("pf-grown");
      // It grows into the wall from its own corner, so its frame stays inside the wall on every side.
      var col = (list.children.length - 1) % cols;
      last.style.transformOrigin = (col === 0 ? "0" : col === cols - 1 ? "100%" : "50%") + " 100%";
      last.classList.add("pf-grown");
      grown[side] = last;
      set(side === "L" ? el.nowL : el.nowR, last.spec.say || "");
      (side === "L" ? el.nowL : el.nowR).className = "pf-nowline" + (last.spec.cls ? " " + last.spec.cls : "");
      lastTile[side] = played;
      // The tile that just landed draws a short line to its place on the page, if it has one.
      var lm = lastMark[side];
      if (lm && lm.seq !== lineFor[side]) {
        lineFor[side] = lm.seq;
        lines[side].push({ world: lm.world, page: !!lm.page, m: lm.m, tile: list.lastChild, born: played });
        if (lines[side].length > 4) lines[side].shift();
      }
      countsText();
    });
  }
  // Whole rows leave at the top, so the wall moves up a row at a time and nothing shifts sideways.
  // Which tiles show follows from their number and the size of the wall alone: the same, played or jumped to.
  function trim(side) {
    var list = side === "L" ? el.left : el.right;
    // The summary of the script is a fixed set of its own, not the latest rows.
    if (list.classList.contains("pf-summary")) return 0;
    var room = capacity(list), cols = list.cols || list.lastCols || 1;
    var first = Math.max(0, Math.ceil((total[side] - room) / cols)) * cols;
    while (list.firstChild && !(list.firstChild.spec && list.firstChild.spec.seq >= first)) list.removeChild(list.firstChild);
    // A wall that got higher takes back the rows it dropped before.
    var top = list.firstChild && list.firstChild.spec ? list.firstChild.spec.seq : null;
    if (top !== null && top > first) {
      var frag = document.createDocumentFragment();
      recent[side].forEach(function (spec) { if (spec.seq >= first && spec.seq < top) { var n = render(spec); n.spec = spec; frag.appendChild(n); } });
      list.insertBefore(frag, list.firstChild);
    }
    return first;
  }
  var TILE = 60, TILE_GAP = 4;
  function capacity(list) {
    if (!list.cols) {
      var w = list.clientWidth, h = list.clientHeight;
      // The numbers of the checker stand above the right wall for a while, and grow as the observation is
      // written. The wall is counted at its full height all the same, so how many tiles it holds does not
      // depend on when it was measured; it is aligned at the bottom, and only its oldest rows go under.
      if (list === el.right && obSheet && obSheet.offsetHeight) h += obSheet.offsetHeight + (parseFloat(getComputedStyle(obSheet).marginBottom) || 0);
      // A wall that has given way to the desk has no size: it keeps the size it had, until it is back.
      if (!w && list.lastCols) return list.lastCols * list.lastRows;
      list.cols = Math.max(1, Math.floor((w + TILE_GAP) / (TILE + TILE_GAP)));
      list.rows = Math.max(2, Math.floor((h + TILE_GAP) / (TILE + TILE_GAP)));
      list.lastCols = list.cols;
      list.lastRows = list.rows;
    }
    return list.cols * list.rows;
  }
  function countsText() {
    function words(side, names) {
      return names.filter(function (n) { return counts[side][n[0]]; }).map(function (n) { return num(counts[side][n[0]]) + " " + n[1]; }).join(", ");
    }
    set(el.countL, words("L", [["page", "pagina's"], ["stop", "Tab-stops"], ["rule", "regels"], ["swatch", "contrasten"], ["replay", "naspelingen"], ["state", "toestanden"]]));
    set(el.countR, words("R", [["pic", "beelden"], ["key", "toetsen"], ["find", "zoekacties"], ["speak", "uitspraken"], ["vo", "VoiceOver"], ["act", "acties"]]));
  }
  // The lines from the walls to the pages: every tile that lands draws one to its place on the page, from
  // the side that measured it, and it fades as the next ones land. At a high tempo that is a fan of short
  // flashes from both margins: the machine at work. One canvas over the stage, drawn every frame.
  var canvas = el.links, ctx = canvas.getContext ? canvas.getContext("2d") : null, geo = null;
  var LIFE = 1.2;                       // seconds a line takes to fade, on the clock of the screen
  var WEIGHT = [0.9, 0.55, 0.32, 0.18]; // the newest line strongest, each older one weaker
  function measureLines() {
    var stage = el.stage.getBoundingClientRect(), view = el.view.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    var cs = getComputedStyle(canvas);
    geo = { dpr: dpr, w: stage.width, h: stage.height, vx: view.left - stage.left, vy: view.top - stage.top, vw: view.width, vh: view.height,
      color: { L: cs.color, R: cs.caretColor }, shown: cs.display !== "none", wall: {} };
    geo.x = stage.left;
    geo.y = stage.top;
    canvas.width = Math.round(geo.w * dpr);
    canvas.height = Math.round(geo.h * dpr);
  }
  // A mark belongs to an element. When something opens in a copy over that element (a sheet, a
  // dialog, a menu), the element is no longer the top one at its place: the mark goes, and its line
  // with it, until the element is in view again. The check asks the copy what is on top at the middle
  // of the mark, through shadow roots, and keeps the mark when that element or one of its ancestors
  // covers about the same box.
  function topAt(d, x, y) {
    var hit = d.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) {
      var inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }
  function upward(n) { return n.assignedSlot || n.parentElement || (n.getRootNode && n.getRootNode().host) || null; }
  function overlap(a, b) {
    var w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w <= 0 || h <= 0) return 0;
    var i = w * h;
    return i / (a.width * a.height + b.width * b.height - i);
  }
  function markShown(m, frames) {
    var r = m.getBoundingClientRect();
    if (!r.width || !r.height) return true;
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    for (var i = 0; i < frames.length; i++) {
      var f = frames[i], fb = f.frame.getBoundingClientRect();
      // A copy that is not drawn cannot cover a mark: the screenshot shows under it.
      if (f.gated) continue;
      if (cx < fb.left || cx > fb.right || cy < fb.top || cy > fb.bottom) continue;
      var d = doc(f);
      if (!d) return true;
      var k = fb.width / f.frame.width;
      var box = { left: (r.left - fb.left) / k, top: (r.top - fb.top) / k, right: (r.right - fb.left) / k, bottom: (r.bottom - fb.top) / k };
      box.width = box.right - box.left;
      box.height = box.bottom - box.top;
      var n = topAt(d, (cx - fb.left) / k, (cy - fb.top) / k);
      if (!n) return true;
      for (var up = 0; n && up < 12; up++, n = upward(n)) {
        if (n.nodeType !== 1) continue;
        var nb = n.getBoundingClientRect();
        if (overlap(box, nb) >= 0.3) return true;
        // A small mark on a larger element, such as a ring on a word, counts when it lies inside it.
        if (box.width * box.height < 0.3 * nb.width * nb.height && nb.left <= box.left + 2 && nb.top <= box.top + 2 && nb.right >= box.right - 2 && nb.bottom >= box.bottom - 2 && nb.width * nb.height < 9 * box.width * box.height) return true;
      }
      return false;
    }
    return true;
  }
  function uncover() {
    pages.forEach(function (e) {
      var frames = Object.keys(e.frames).map(function (k) { return e.frames[k]; }).filter(function (f) { return f.ready; });
      var marks = e.box.querySelectorAll(frames.length ? ".pf-m" : ".pf-m-off");
      for (var i = 0; i < marks.length; i++) {
        var off = frames.length ? !markShown(marks[i], frames) : false;
        if (marks[i].classList.contains("pf-m-off") !== off) marks[i].classList.toggle("pf-m-off", off);
      }
    });
  }
  // The slide of the moment over the stage; when the last one ends, it gives way to the stage behind it.
  function introPaint() {
    var h = holding !== null ? holds[holding] : null;
    var k = h && h.slide != null ? (h.outro ? 100 : 0) + h.slide : -1;
    // Between two slides the clock is outside a hold for a frame: the slide stays until the next comes.
    if (k < 0 && introShown !== null && introShown >= 0 && (t < introEnd || (introShown >= 100 && t > closeAt))) return;
    if (k === introShown) return;
    introShown = k;
    ui.intro.classList.toggle("pf-on", k >= 0 && k < 100);
    ui.outro.classList.toggle("pf-on", k >= 100);
    // Without motion the close is one section to read, all slides at once.
    ui.outro.classList.toggle("pf-all", reduced && k >= 100);
    slides.forEach(function (sl, i) { sl.classList.toggle("pf-on", i === k); });
    outroSlides.forEach(function (sl, i) { sl.classList.toggle("pf-on", i + 100 === k); });
    ui.skip.hidden = !(k >= 0 && k < 100);
  }
  var introShown = null;
  // Close up in a moment only the page of the moment is in view: a neighbour would be its screenshot,
  // blown up and blurred. It steps back until the moment is over.
  function solo() {
    var close = holding !== null && cam.s >= 0.35;
    pages.forEach(function (e) {
      var mine = cam.x >= e.x && cam.x <= e.x + W && cam.y >= e.y - LABEL && cam.y <= e.y + Math.max(e.h, 1000);
      var out = close && !mine;
      if (e.out !== out) { e.out = out; e.box.classList.toggle("pf-out", out); }
    });
  }
  var drawn = 0;
  function lineDebug() {
    var h = holding !== null ? holds[holding] : null;
    return { clock: clock(played), hold: h ? { lines: h.lines } : null, cam: +cam.s.toFixed(2), grownR: !!grown.R, grownL: !!grown.L,
      R: lines.R.map(function (ln) { return { page: ln.page, off: !!(ln.m && ln.m.classList.contains("pf-m-off")), conn: ln.tile.isConnected, p: toScreen(ln.world.x, ln.world.y) }; }),
      L: lines.L.map(function (ln) { return { page: ln.page, off: !!(ln.m && ln.m.classList.contains("pf-m-off")), conn: ln.tile.isConnected, p: toScreen(ln.world.x, ln.world.y) }; }), drawn: drawn };
  }
  function drawLines() {
    drawn = 0;
    if (!ctx) return;
    if (!geo) measureLines();
    ctx.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
    ctx.clearRect(0, 0, geo.w, geo.h);
    // None before the first play, none for less motion, none over a caption or the desk.
    if (!geo.shown || reduced || player.mode === "idle" || player.mode === "ended" || voPanel || desk.classList.contains("pf-on")) return;
    var h = holding !== null ? holds[holding] : null;
    if (h && !h.lines) return;
    var st = el.stage.getBoundingClientRect();
    geo.x = st.left;
    geo.y = st.top;
    ctx.lineWidth = 1.25;
    ["L", "R"].forEach(function (side) {
      var list = lines[side];
      for (var k = list.length - 1; k >= 0; k--) {
        var rank = list.length - 1 - k, ln = list[k];
        // In a hold only the line of the moment, for as long as it lasts.
        var a = h ? (rank === 0 ? 0.9 : 0) : WEIGHT[rank] * Math.max(0, 1 - (played - ln.born) / LIFE);
        if (a < 0.02 || (ln.page && cam.s >= 0.3) || (ln.m && ln.m.classList.contains("pf-m-off"))) continue;
        var p = toScreen(ln.world.x, ln.world.y);
        if (p.x < 0 || p.y < 0 || p.x > geo.vw || p.y > geo.vh) continue;
        var px = p.x + geo.vx, py = p.y + geo.vy;
        // From the tile itself, or from the enlarged one in a hold; a tile that left the wall has no line.
        var from = rank === 0 && h && grown[side] ? grown[side] : ln.tile;
        if (!from.isConnected) continue;
        var r = from.getBoundingClientRect();
        if (!r.width) continue;
        var ox = (side === "L" ? r.right : r.left) - geo.x, oy = r.top + r.height / 2 - geo.y;
        drawn++;
        ctx.globalAlpha = a;
        ctx.strokeStyle = geo.color[side];
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.fillStyle = geo.color[side];
        ctx.beginPath();
        ctx.arc(px, py, 2.5, 0, 6.283);
        ctx.fill();
      }
    });
    ctx.globalAlpha = 1;
  }

  // ---------- the timeline ----------

  var events = [];
  function at(t, fn) { events.push([t, fn]); }
  var keys = [];
  function key(t, s) { keys.push([t, s]); }
  var holds = [];
  // A hold may say that its own line, from the tile to its place, belongs to the moment.
  function hold(t, seconds, path, actions, tick) { var h = { t: t, d: seconds, path: path, actions: actions || [], tick: tick }; holds.push(h); return h; }

  function step(command) { return D.steps.filter(function (s) { return s.command === command; }); }
  var inventory = step("inventory")[0], sample = step("sample")[0], explore = step("explore")[0];
  var checks = step("check-site"), collect = step("collect")[0], contrast = step("contrast")[0], states = step("states")[0], gates = step("gate");
  var lastCheck = checks[checks.length - 1];
  // The end: the last finding the owner marks as solved, after the rechecks.
  // After the last decision the camera takes in the whole picture, then the closing slides.
  var closeAt = Math.max.apply(null, M.decisions.map(function (d) { return d[0]; })) + 4;
  // Slides follow each other a millisecond of run time apart: each hold must lie before the next slide.
  var SLIDE = 0.001;
  var end = closeAt + 0.01;
  var home = byN[1];
  var finding = byN[M.page];
  var recipe = D.recipe, made = recipe.made, rFrom = made[0][0], rTo = recipe.savedAt;
  var replayAt = lastCheck.from + 2;
  var kinds = { verken: "verkenner", r: "rondgang", b: "beoordelaar", v: "controleur", a: "laatste ronde" };
  var firstOf = {};
  D.commands.forEach(function (c) { var k = kinds[c[1].split("-")[0]]; if (k && firstOf[k] == null) firstOf[k] = c[0]; });

  // Tempo: the director slows down where one thing should be seen and races through the waiting.
  var zones = [
    { from: rFrom - 3, to: rTo + 2, factor: 1.5 / 40 },
    { from: lastCheck.from, to: lastCheck.from + 13, factor: 2 / 40 },
    { from: checks[1].from, to: lastCheck.from, factor: 2 },
    { from: collect.from, to: collect.to, factor: 1.5 },
    { from: contrast.from, to: contrast.to, factor: 0.3 },
    { from: states.from, to: states.to, factor: 8 },
    { from: gates[0].from, to: firstOf.beoordelaar, factor: 10 },
    // After the moment of 2.4.3 the voice says the agent approves it: its cell turns soon after, not twelve seconds later.
    { from: M.judge.at, to: (D.criteria.filter(function (c) { return c.id === "2.4.3"; })[0] || { judge: [M.judge.at] }).judge[0] + 2, factor: 1 },
    { from: firstOf.beoordelaar, to: 10790, factor: 8 },
    { from: 10850, to: 23120, factor: 400 },
    { from: 23140, to: M.recheck.at - 5, factor: 400 }
  ];
  function factor(t) {
    for (var i = 0; i < zones.length; i++) if (t >= zones[i].from && t < zones[i].to) return zones[i].factor;
    return 1;
  }

  // ---------- the script of the narrator ----------
  // Every line the narrator says, in one place. A line is shown as a caption; "spoken" and "seconds" are
  // for a recorded voice later. A moment that holds the clock lasts as long as its entry says: the
  // hold, or longer if a spoken fragment needs it. So a voice can set the pace without touching the director.
  function L(text, after) { return { after: after || 0, text: text, spoken: "", seconds: null }; }
  var DECIDED = { gepland: "herstel gepland", opgelost: "opgelost", zienswijze: "een zienswijze", onbesloten: "nog niet besloten" };
  var decisionGroups = [];
  M.decisions.forEach(function (d) {
    var g = decisionGroups[decisionGroups.length - 1];
    // Decisions within two minutes of each other are one moment; the same decision twice is said once.
    if (g && d[0] - g.t < 120) { if (!g.list.some(function (x) { return x[1] === d[1] && x[2] === d[2]; })) g.list.push(d); }
    else decisionGroups.push({ t: d[0], list: [d] });
  });
  var otherRepairs = M.repairs.filter(function (r) { return r.criterion !== "2.4.3"; });
  var VO = M.voiceover, R = M.repair, signer = M.signer;
  // When the fields of the observation are written in its moment, in seconds: typing starts and ends.
  // On the second line of the moment: typing starts as the voice says the checker writes it down
  // (about 1.3 s into the line), and no number goes under Bewijs before the voice says Bewijs (4.2 s in).
  var FORM = { checked: [6.2, 7], how: [7.1, 8.6], observed: [8.7, 14.7], bewijs: 9.4, machine: 14.9, end: 16.3 };
  var SENT = (FORM.observed[1] - FORM.observed[0]) / M.observation.observed.length;
  var OBS_P03 = M.observation.steps.filter(function (s) { return s.id === "v-243-0034"; })[0];
  var SENTENCE = "Tab vanuit het menu Meer opties slaat de rest van de pagina over";
  // The count of the engine rule that reports scroll areas without a keyboard, on the start page.
  // The first evaluation after the last round: every criterion has its verdict.
  var evaluated = step("evaluate")[0].to;
  function sia84() { var r = (byN[1].p.engines || []).filter(function (x) { return x[2] === "sia-r84"; })[0]; return r ? r[4] : "?"; }
  var BOOK = {
    find: { at: inventory.from + 1, lines: [L("loep krijgt één adres en zoekt de pagina's van de site.")] },
    sample: { at: sample.from, lines: [L("Alle " + pages.length + " pagina's gaan in de steekproef, ook de foutpagina.")] },
    explore: { at: explore.from, lines: [L("Een agent verkent de site en schrijft recepten om menu's en vensters te openen.")] },
    recipe: { hold: 12, lines: [L("De agent neemt het recept process-feedback op: Feedback openen, Vraag kiezen, een tekst typen.")] },
    checks: { at: checks[0].from, lines: [L("Een recept is hoe loep een menu of venster opnieuw opent, zodat ook wat achter een klik zit gemeten wordt. Een script speelt elk recept na op een verse pagina.")] },
    round1: { at: checks[0].to, lines: [L("Ronde 1: elf recepten geven dezelfde uitkomst als bij het opnemen. Eén onderdeel had nog geen recept: de knop Kopieer bij een codevoorbeeld op " + pn(4) + ".")] },
    recorded: { hold: 7.5, lines: [L("De agent zoekt de knop op, klikt, en het label Gekopieerd verschijnt. Dat wordt het recept code-kopieren.", 0.1)] },
    recorded2: { hold: 4, lines: [L("Er komt er nog een bij: Meer opties in de hoofdnavigatie, een knop die pas op 1008 breed verschijnt.", 0.1)] },
    round2: { at: checks[1].to, lines: [L("De agent neemt er twee recepten bij op. Daarna kloppen ze alle dertien.")] },
    replayed: { at: replayAt + 9, hold: 7, lines: [L("Opgenomen door de agent, nagespeeld door het script: dezelfde stappen, dezelfde uitkomst. Het venster gaat open en de tekst staat erin.", 0.1)] },
    replays: { hold: 14, lines: [L("De laatste ronde: dertien recepten, elk op een verse pagina, en elk doet wat het belooft.", 0.1)] },
    collect: { at: collect.from, lines: [L("Nu meet loep, " + D.atOnce.collect + " pagina's tegelijk: twee regel-engines, en een Tab-loop over alles wat focus krijgt, licht, donker en smal.")] },
    contrast: { at: contrast.from, lines: [L("Dezelfde pagina wordt tegelijk in licht en donker gemeten, op 1280 en op 320 breed: " +
      num(pages.reduce(function (n, e) { return n + e.p.contrast.length; }, 0)) + " contrastmetingen over " + pages.length + " pagina's.")] },
    zoom: { hold: 7, lines: [L("Wit op groen: " + ratio(4.5) + " : 1, en de eis is " + ratio(4.5) + " : 1. Precies genoeg.", 0.1)] },
    states: { at: states.from, lines: [L("Menu's en vensters gaan open en dicht; loep drukt op pijltjestoetsen en wijst aan met de muis.")] },
    gate: { at: gates[0].from, lines: [L("Een agent bekijkt de beelden van de metingen: alleen bruikbaar bewijs gaat door.")] },
    walk: { at: firstOf.rondgang, lines: [L("Vijftien agents lopen elk een soort pagina rond en schrijven op wat ze zien.")] },
    judges: { at: firstOf.beoordelaar, lines: [L("Per criterium beoordeelt een agent de site, met een dossier van alle metingen.")] },
    checkers: { at: firstOf.controleur, lines: [L("Een tweede agent controleert elk oordeel, op een verse pagina.")] },
    lastRound: { at: firstOf["laatste ronde"], lines: [L("Drie criteria krijgen nog een laatste ronde.")] },
    voiceover: { hold: 13, lines: [L("Nu luistert loep met een echte schermlezer: VoiceOver in Safari, op " + pn(VO[0].n) + ".", 0.1),
      L("Verderop dient wat VoiceOver zei als bewijs bij de oordelen over 3.3.1, 4.1.2, 4.1.3 en 3.3.7. Geen bevinding steunt erop.", 8.5)] },
    judge: { hold: 13, lines: [L("De beoordelaar van 2.4.3 opent het menu Meer opties op " + pn(M.page) + ", 700 breed, en drukt één keer op Tab. De focus gaat naar GitHub.", 0.1)] },
    w1: { hold: 12.8, lines: [L("De controleur gaat niet af op het oordeel over 2.4.3 en probeert het zelf. Eerst " + pn(OBS_P03.n) + ", op " + OBS_P03.width + " breed. Menu open, één keer Tab, en de focus is van de pagina af.", 0.1)] },
    w3: { hold: 7, lines: [L("Dan kijkt de controleur in de code. Het menu staat helemaal achteraan, na de voet.", 0.1)] },
    check: { hold: 14, lines: [L("Dan " + pn(M.page) + ", op 700 breed. Drie keer Tab: na GitHub verlaat de focus de pagina.", 0.1)] },
    finding: { hold: null, lines: [L("2.4.3 voldoet niet: " + M.finding.title + ".", 0.1),
      L("Ruim twee minuten later schrijft de controleur op wat er te zien was. Onder Bewijs komen negen meetnummers, en elk nummer is een meting die je net zag.", 4.5)] },
    report: { hold: 18, lines: [L("Om 19:24 loopt de evaluatie nog eens, en het rapport is klaar. loep schrijft het zelf, van voorblad tot bijlagen.", 0.1), L("2.4.3 voldoet niet: “" + SENTENCE + "”.", 7),
      L("In bijlage A staat die waarneming woord voor woord, met dezelfde negen nummers.", 12.2)] },
    sign: { hold: 12, lines: [L("Een mens leest het rapport en tekent het: " + signer.role + ", " + signer.organisation + ".", 0.1),
      L("Daarna is het verzegeld: een sha256 over het getekende rapport. Wie een teken verandert, krijgt een ander zegel.", 6)] },
    repair: { hold: 26, lines: [L("De bevinding was niet nieuw: een eerder onderzoek met loep vond haar al op " + R.earlier.date + ".", 4),
      L("In het designsysteem was het menu al hersteld, in pull request " + R.ds.number + ": Tab na het laatste item sluit het menu en gaat verder na de knop die het opende.", 8),
      L("Die wijziging zit in versie 0.13.2 van het designsysteem.", 20)] },
    site460: { hold: 7, lines: [L("Om " + clock(R.site[0].t).slice(0, 5) + " neemt de site versie 0.13.2 van het designsysteem over, in pull request 460: twee regels.", 0.1)] },
    site462: { hold: 5, lines: [L("Om " + clock(R.site[1].t).slice(0, 5) + " volgen in pull request 462 de andere bevindingen, in de site zelf.", 0.1)] },
    version: { hold: 6, lines: [L("Om " + clock(R.version.t).slice(0, 5) + " komt " + R.version.name + " uit, met beide erin.", 0.1)] },
    recheck: { hold: 19, lines: [L("Het designsysteem is hersteld. In NeRDS " + M.recheck.version + " gaat de focus na het menu verder op de pagina.", 0.1),
      L(M.recheck.observed.split(". ")[0] + ".", 13)] },
    tabstop: { hold: 5, lines: [L("Eén Tab-stop van dichtbij: de focus op Home, met een rand van " + ratio(9.7) + " : 1 tegen de achtergrond.", 0.1)] },
    gateCheck: { hold: 4, lines: [L("De poort: pas als alle metingen er zijn en bruikbaar zijn, mogen de agents beginnen. Op 29 oktober klopten alle twaalf controles.", 0.1)] },
    f131: { hold: 5.5, lines: [L("1.3.1 voldoet niet: Home, Richtlijnen en Over NeRDS staan in de hoofdnavigatie als losse links, niet als lijst.", 0.1)] },
    f1410: { hold: 3, lines: [L("1.4.10 voldoet: op 320 pixels breed schuift geen van de 29 pagina's opzij.", 0.1)] },
    f244: { hold: 4, lines: [L("2.4.4 voldoet niet: op de pagina Versies heten links alleen #458 of 6cf3c2b. De agent legt de regel vast in een uitsnede.", 0.1)] },
    f312: { hold: 3, lines: [L("3.1.2 voldoet niet: een link begint met vijf Engelse woorden, zonder eigen taal.", 0.1)] },
    c312: { hold: 2, lines: [L("De controleur meet 3.1.2 opnieuw op een verse pagina en komt tot hetzelfde oordeel.", 0.1)] },
    f144: { hold: 6, lines: [L("De agent zet de pagina op 200%. De tekst in het citaatblok wordt maar 1,78 keer zo groot: 1.4.4 voldoet niet.", 0.1)] },
    f247: { hold: 15, lines: [L("In de laatste ronde draait 2.4.7 om. De aanleiding kwam om 15:13 van de controleur van 2.4.11.", 0.1),
      L("Na Enter op Link toevoegen schuift de knop met de focus van 725 naar 857 pixels, onder de rand van het scherm van 800. Ernst: midden.", 6.8)] },
    f246: { hold: 4, lines: [L("2.4.6 voldoet niet: op " + pn(13) + " staan onder één kop twee uitklappers die allebei Praktische tips heten, met verschillende tips erin.", 0.1)] },
    f246b: { hold: 4, lines: [L("Nagemeten in NeRDS 0.3.14: de twee uitklappers hebben nu elk een eigen naam. 2.4.6 is opgelost.", 0.1)] },
    f211: { hold: 11, lines: [L("Meten is nog geen oordelen. De regel-engine Alfa meldt op de startpagina " + sia84() + " scrollgebieden die het toetsenbord niet bereikt, zoals deze paginatitel.", 0.1),
      L("De controleur meet: overflow visible, de titel scrolt niet. 2.1.1 voldoet.", 6.7)] },
    f1412: { hold: 5, lines: [L("Met de ruimere tekstafstand uit WCAG past Over NeRDS niet meer in de navigatie. De link schuift achter de knop Meer opties en blijft te bereiken: 1.4.12 voldoet.", 0.1)] },
    closing: { hold: 4, lines: [L("Dit was het hele onderzoek: 29 pagina's, de metingen links, de agents rechts, en 55 oordelen.", 0.1)] },
    evaluated: { at: evaluated, lines: [L(clock(evaluated).slice(0, 5) + ": elk criterium heeft een oordeel. Het onderzoek zelf duurde drie uur.")] },
    hover: { hold: 4, lines: [L("Ook de toestanden worden gemeten. Wijst de muis Feedback aan, dan komt er een grijs vlak achter de tekst: " + ratio(D.hover.ratio) + " : 1, de eis is " + ratio(D.hover.required) + " : 1.", 0.1)] },
    others: { at: Math.max.apply(null, otherRepairs.map(function (r) { return r.to; })) + 1,
      lines: [L("Ook nagemeten en opgelost: " + otherRepairs.map(function (r) { return r.criterion; }).join(", ") + ".")] }
  };
  // Said per defect, not per criterion: 1.4.1 and 1.4.11 are one defect, as in the report.
  // Between two decisions nothing happens: the clock races to the next.
  decisionGroups.forEach(function (g, i) {
    var next = decisionGroups[i + 1];
    if (next && next.t - g.t > 60 && g.t > M.recheck.at) zones.push({ from: g.t + 8, to: next.t - 2, factor: 4000 });
  });
  function cap(text) { return text.charAt(0).toUpperCase() + text.slice(1); }
  var COUNT = ["geen", "één", "twee", "drie", "vier", "vijf", "zes", "zeven", "acht", "negen"];
  function defects(list) { return list.filter(function (c) { return !(c === "1.4.11" && list.indexOf("1.4.1") >= 0); }); }
  var decidedSoFar = 0;
  decisionGroups.forEach(function (g, i) {
    var by = {}, last = i === decisionGroups.length - 1;
    g.list.forEach(function (d) { (by[d[1]] = by[d[1]] || []).push(d[2]); });
    var solved = defects(by.opgelost || []), planned = defects(by.gepland || []);
    var rest = defects(g.list.filter(function (d) { return d[1] !== "opgelost"; }).map(function (d) { return d[2]; })
      .filter(function (c, k, a) { return a.indexOf(c) === k; }));
    var text;
    if (solved.length) {
      text = cap(COUNT[solved.length] + " gebreken zijn opgelost.") + (rest.length ? " Bij " + COUNT[rest.length] + " volgt het besluit later." : "");
    } else if (last && decidedSoFar && planned.length) {
      text = "Voor de andere " + COUNT[planned.length] + " wordt herstel gepland.";
    } else {
      text = "Een mens besluit: " + Object.keys(by).map(function (k) { return by[k].join(", ") + " " + DECIDED[k]; }).join("; ") + ".";
    }
    decidedSoFar += solved.length;
    BOOK["decision" + (i + 1)] = { at: g.t, lines: [L(text)] };
    // The decision taken when the repair begins is said in that moment, over its own card: not before it, with the card still to come.
    if (g.t === M.decided) { BOOK["decision" + (i + 1)].hold = 0; BOOK["decision" + (i + 1)].inRepair = true; }
  });
  // The introduction: its slides are text in the page, so the words are in one place. Each holds the
  // clock as long as it takes to read, until a spoken fragment sets the length.
  var slides = Array.prototype.slice.call(ui.intro.querySelectorAll(".pf-slide"));
  var outroSlides = Array.prototype.slice.call(ui.outro.querySelectorAll(".pf-slide"));
  // A slide is said line by line: the heading with its first paragraph, then each paragraph after it.
  slides.concat(outroSlides).forEach(function (sl) {
    // The source of a quote is for reading, not for saying.
    var parts = Array.prototype.map.call(sl.querySelectorAll("p"), function (x) {
      var c = x.cloneNode(true);
      Array.prototype.forEach.call(c.querySelectorAll("cite"), function (n) { n.remove(); });
      return c.textContent.trim();
    });
    parts[0] = sl.querySelector("h2").textContent + ". " + parts[0];
    var lines = [], after = 0.1;
    parts.forEach(function (text) {
      lines.push(L(text, after));
      after += Math.max(2.5, text.split(/\s+/).length / 3.6 + 0.5);
    });
    BOOK[sl.getAttribute("data-slide")] = { hold: Math.max(4, Math.round(after + 1)), lines: lines, slide: true };
  });
  D.book = BOOK;
  // The recorded voice, when it is on: each line gets its fragment and its length from the script of the voice.
  if (voice.active()) Object.keys(BOOK).forEach(function (id) {
    var v = voice.lines[id];
    if (v) BOOK[id].lines.forEach(function (l, i) { if (v[i] && v[i].file) { l.file = v[i].file; l.seconds = v[i].seconds; l.spoken = v[i].spoken || ""; l.subs = v[i].subs || null; } });
    // A later line of a moment waits until the one before has been said, and a breath.
    BOOK[id].lines.forEach(function (l, i) {
      var prev = BOOK[id].lines[i - 1];
      if (prev && prev.file) l.after = Math.max(l.after, prev.after + prev.seconds + 0.7);
    });
    // A slide that is spoken goes on when the voice is done: the next fragment after a breath, and a
    // paragraph the voice does not say separately gives no extra time. Pause to read it all.
    var b = BOOK[id];
    if (b.slide && b.lines.some(function (l) { return l.file; })) {
      var end = b.lines[0].after;
      b.lines.forEach(function (l, i) {
        if (i > 0) l.after = end;
        if (l.file) end = l.after + l.seconds + 0.7; else l.quiet = true;
      });
    }
  });
  // A spoken line keeps the next one waiting: its length and half a second, on the clock of playing.
  var speakUntil = 0, voiceEnd = 0, cued = null, gateLog = {}, saidLast = "", gating = null, hurryUntil = null;
  function line(id, i) {
    var l = BOOK[id].lines[i || 0], spoken = !!(l.file && l.spoken);
    saidLast = id + "." + ((i || 0) + 1);
    var h = holding !== null ? holds[holding] : null, slide = !!(h && h.slide != null);
    caption(l, slide);
    if (!l.file) return;
    // Landing on a point: a line on that very time (not one of a moment, which plays when entered) is said once playing starts.
    if (landingTo !== null) { cued = holding === null && Math.abs(landingTo - BOOK[id].at) < 1e-6 ? l : null; return; }
    speak(l);
  }
  // For checks: every fragment the voice starts, on the clock of playing.
  var spokenLog = [];
  // A slide shows its own text, the same as the line: the subtitle only gives what the voice says, smaller.
  function caption(l, slide) {
    var spoken = !!(l.file && l.spoken);
    if (slide && !spoken) say("");
    else if (spoken && l.subs && l.subs.length) say(l.subs[0].text, { small: slide, until: played + l.seconds + 0.6,
      queue: l.subs.slice(1).map(function (x) { return { at: played + x.at, text: x.text }; }) });
    else say(spoken ? l.spoken : l.text, { small: slide, until: played + (l.file ? l.seconds + 0.6 : reading(l.text) + 1) });
  }
  function speak(l) {
    spokenLog.push([played, l.seconds, saidLast, t]);
    voiceEnd = played + l.seconds;
    speakUntil = voiceEnd + GAP;
    hurryUntil = null;
    voice.speak(l.file, upcoming());
  }
  // The next fragment after now, to load ahead.
  function upcoming() {
    return voiced.filter(function (v) { return v[0] > t; }).slice(0, 1).map(function (v) { return v[1]; });
  }
  // How long a moment holds the clock: its own length, or to the end of its longest spoken fragment and the pause after it.
  function holdLength(id, fallback) {
    var b = BOOK[id];
    return b.hold || fallback || 0;
  }
  // A moment of the script: the hold starts just after its run time, so a jump to that time lands at its start.
  function cue(id, x, fallback, path, actions, tick) {
    BOOK[id].at = x;
    var h = hold(x + 0.0001, holdLength(id, fallback), path, actions, tick);
    h.id = id;
    BOOK[id].lines.forEach(function (l) { if (l.file) voiced.push([h.t, l.file, true]); });
    return h;
  }
  // Run times where a spoken line begins, in order: the clock does not pass one while the voice still speaks.
  var voiced = [];
  // With the voice, a moment lasts as long as the picture moves and the voice speaks, and a breath
  // after: not its reading time. A line without a fragment keeps its reading time. What a moment did
  // at its end (putting things back, the camera going out) moves along with the new end. A moment
  // that draws itself frame by frame (tick) is never shortened, only lengthened.
  // Between two moments the next line comes at most GAP and HURRY after the last one ended.
  var BREATH = 0.7, LEAVE = 0.45, GAP = 0.5, HURRY = 0.2;
  // Within a moment, where the voice is silent, the picture goes faster: the next line comes after
  // QUIET at most, the end of the moment after GAP. Each step that happens in between keeps BEAT.
  var QUIET = 0.7, BEAT = 0.25;
  function reading(text) { return Math.max(2.5, text.split(/\s+/).length / 3.6 + 0.5); }
  // When in a moment the voice says a word: line li, part of the subtitle, and how far into that part
  // (0 to 1). Without the voice the same place, in proportion to the reading time of the moment;
  // without the script of the voice at all, the fallback.
  function word(id, li, part, frac, fallback) {
    var v = voice.lines && voice.lines[id], b = BOOK[id];
    var l = v && v[li], subs = l && l.subs;
    if (!subs || !subs[part]) return fallback;
    var from = subs[part].at, to = subs[part + 1] ? subs[part + 1].at : l.seconds;
    var at = b.lines[li].after + from + frac * (to - from);
    if (voice.active()) return at;
    var total = 0;
    b.lines.forEach(function (x, i) { if (v[i]) total = Math.max(total, x.after + v[i].seconds); });
    return at * (b.hold - 0.3) / total;
  }
  function fitToVoice(h) {
    var b = h.id && BOOK[h.id];
    if (!b || !b.lines.some(function (l) { return l.file; })) return;
    var base = h.d, end = base - 0.05, need = 0, moving = 0;
    // After the last word the picture stays a breath, and only then the camera leaves (a slide has no camera).
    b.lines.forEach(function (l) { need = Math.max(need, l.after + (l.file ? l.seconds + BREATH + (b.slide ? 0 : LEAVE) : l.quiet ? 0 : reading(l.text))); });
    h.actions.forEach(function (a) { if (a[0] < end) moving = Math.max(moving, a[0] + 0.3); });
    h.path.forEach(function (k) { if (k[0] < base - 0.45) moving = Math.max(moving, k[0]); });
    moving = Math.max(moving, h.busyUntil || 0);
    var d = Math.max(need, moving, h.tick ? base : 0);
    if (Math.abs(d - base) < 0.05) return;
    // Steps of a moment keep their time: they are on a word of the voice, or before the end.
    // Only what happened at the old end moves; a later line of the voice already has its own time.
    h.actions.forEach(function (a) { if (a[0] >= end && a[0] <= base + 0.05 && a[2] !== "fixed") a[0] += d - base; });
    // The camera stays on the moment until the new end: its last still key moves along too.
    h.path.forEach(function (k) { if (k[0] >= base - 0.45) k[0] += d - base; });
    h.fitted = { from: base, need: need, moving: moving };
    h.d = d;
  }
  // The lines outside the holds come on their own run time.
  Object.keys(BOOK).forEach(function (id) {
    if (BOOK[id].at == null || BOOK[id].hold !== undefined) return;
    at(BOOK[id].at, function () { line(id); });
    if (BOOK[id].lines[0].file) voiced.push([BOOK[id].at, BOOK[id].lines[0].file]);
  });

  // 0. The introduction, before anything is found: one slide after the other.
  var slideHolds = slides.map(function (sl, i) {
    var id = sl.getAttribute("data-slide");
    var h = cue(id, i * SLIDE, BOOK[id].hold, [[0, null], [1, overview]], slideLines(id));
    h.slide = i;
    return h;
  });
  var introEnd = slides.length * SLIDE + 0.0002;
  // A slide says its first line at the start, and each later line that has a fragment on its own time.
  function slideLines(id) {
    var out = [[0.1, function () { line(id); }]];
    BOOK[id].lines.forEach(function (l, i) { if (i && l.file) out.push([l.after, function () { line(id, i); }]); });
    return out;
  }

  // The close: the whole picture for a moment, then the slides that say what was seen.
  cue("closing", closeAt, 4, [[0, null], [1.5, overview], [4, overview]], [[0.1, function () { line("closing"); }]]);
  outroSlides.forEach(function (sl, i) {
    var id = sl.getAttribute("data-slide");
    var h = cue(id, closeAt + SLIDE * (i + 1), BOOK[id].hold, [[0, null], [1, overview]], slideLines(id));
    h.slide = i;
    h.outro = true;
  });

  // 1. One address; loep finds the pages, and takes all of them in the sample. The stack grows.
  key(0, overview);
  // While the sample is named, the camera goes to the error page that is in it too, and back while the explorer starts.
  var errorPage = pages.filter(function (e) { return /^\/deze-pagina-bestaat-niet/.test(e.p.path); })[0];
  if (errorPage) {
    key(sample.from, overview);
    key(explore.from - 1.5, function () { return on(errorPage, [0, 0, W, 500]); });
    key(explore.from - 0.5, function () { return on(errorPage, [0, 0, W, 500]); });
    key(Math.min(explore.from + 60, rFrom - 13), overview);
  }
  // One address goes in: it lights up in the panel while loep looks for the pages behind it.
  var site = part("site");
  at(0, function () { site.classList.add("pf-now"); });
  at(sample.from, function () { site.classList.remove("pf-now"); });
  pages.forEach(function (e, i) {
    at(inventory.from + ((i + 0.5) * (inventory.to - inventory.from)) / pages.length, function () {
      e.box.classList.add("pf-found");
      tile("L", { k: "page", n: e.n, p: pn(e.n), say: "Gevonden: " + e.p.path });
    });
    at(sample.from + ((i + 0.5) * (sample.to - sample.from)) / pages.length, function () {
      e.box.classList.add("pf-chosen");
    });
  });

  // 2. Every command of an agent, on its own time, on its place on the page where the run has one.
  var SIGNS = { open: "↗", click: "⊙", select: "▾", type: "Aa", scroll: "↕", zoom: "⊕", reflow: "⇔", spacing: "↔", swipe: "⇠", drag: "✥", focus: "◎", html: "</>", ax: "ax",
    name: "naam", style: "css", contrast: "◐", taborder: "1→2", state: "□", target: "⌖", wait: "⏱", status: "i", hover: "↖", press: "⊙" };
  function agentTile(c) {
    var cmd = c[2], arg = (c[3] || "").replace(/^https?:\/\/[^/]+/, "");
    var where = pn(c[4]) + (c[5] && c[5] !== W ? " " + c[5] : "");
    var said = c[1] + ": " + cmd + (arg ? " " + arg : "") + (c[4] ? ", " + pn(c[4]) : "") + (c[5] && c[5] !== W ? ", " + c[5] + " breed" : "") + (c[6] ? ", fout" : "");
    var spec;
    if (cmd === "voiceover") spec = { k: "vo", text: c[7] || "", say: c[7] ? "VoiceOver zegt: “" + c[7] + "”" : said, cls: "pf-hi" };
    else if (c[11] != null) spec = { k: "pic", c: "pic", spot: c[11] };
    else if (cmd === "speak") spec = { k: "say", c: "speak", text: c[7] || arg };
    else if (cmd === "tab") spec = { k: "key", text: "Tab" + (arg && arg !== "1" ? " ×" + arg : "") };
    else if (cmd === "key") spec = { k: "key", text: arg };
    else if (cmd === "find") spec = { k: "find", sign: "⌕", text: arg };
    else spec = { k: "act", c: "act", sign: SIGNS[cmd] || cmd.slice(0, 4), text: arg };
    spec.p = spec.text === where ? "" : where;
    spec.say = spec.say || said;
    if (c[6]) spec.cls = "pf-bad";
    return spec;
  }
  // A command a moment plays itself gets its tile from that moment, not a second one from the clock.
  var owned = {};
  D.commands.forEach(function (c) {
    at(c[0], function () {
      if (owned[c[8]]) return;
      tile("R", agentTile(c));
      var e = byN[c[4]];
      if (e && e.box.classList.contains("pf-chosen")) blink(e, c[9] && c[5] === W && e.mode !== "smal" ? c[9] : null);
    });
  });

  // 3. The recipe process-feedback, recorded on the start page: it really happens in the copy.
  function textarea() {
    var d = doc(home.frames.rec);
    var host = d && d.getElementById("feedback-text");
    return host && (host.shadowRoot ? host.shadowRoot.querySelector("textarea") : host.querySelector("textarea"));
  }
  function recipeStep(i, when, replayed) {
    var s = recipe.steps[i];
    var d = doc(home.frames.rec);
    if (d) {
      var target = deep(d, s.target) || deep(d, [s.target[0]]);
      if (s.command === "click" && target) target.click();
      if (s.command === "select") {
        var select = target && target.tagName === "SELECT" ? target : deep(d, s.target) || d.querySelector("select");
        if (select) {
          for (var o = 0; o < select.options.length; o++) if (select.options[o].text.trim() === s.args[0]) select.selectedIndex = o;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
      if (target) {
        var r = target.getBoundingClientRect();
        mark(home, [r.left - 6, r.top - 6, r.width + 12, r.height + 12], "pf-m-tab", "L");
      }
    }
    if (replayed) tile("L", { k: "act", c: "replay", sign: SIGNS[s.command] || "▶", text: s.name, p: pn(home.n), say: "Naspelen: " + s.command + " " + s.name, cls: "pf-hi" });
  }
  function buttonBox() {
    var d = doc(home.frames.rec), b = d && d.getElementById("feedback-open");
    if (!b) return [1100, 16, 140, 48];
    var r = b.getBoundingClientRect();
    return [r.left, r.top, r.width, r.height];
  }
  var sheetBox = [W - 620, 0, 620, 800];
  at(rFrom - 25, function () { live(home, "rec", { scheme: "light" }); });
  key(rFrom - 12, overview);
  key(rFrom - 2, function () { return on(home, buttonBox()); });
  // What the agent did is shown while the voice names it: open on "opent", Vraag on "kiest Vraag", the text on "typt".
  // The run time stops just before the click; after the moment the copy is as the agent left it.
  var clickAt = made.filter(function (c) { return c[1] === "click"; })[0][0];
  var typed = "Testbericht van loep (toegankelijkheidso"; // as far as the run kept it
  var opensAt = word("recipe", 0, 2, 0.3, 5.5), picksAt = word("recipe", 0, 3, 0.05, 8), typesAt = word("recipe", 0, 3, 0.5, 8.8);
  var recipeHold = cue("recipe", clickAt - 0.5, 12, [[0, null], [0.8, function () { return on(home, buttonBox()); }],
    [opensAt + 0.6, function () { return on(home, buttonBox()); }], [opensAt + 2.4, function () { return on(home, sheetBox); }], [12, function () { return on(home, sheetBox); }]],
    [[0.1, function () { line("recipe"); }],
     [opensAt, function () { recipeStep(0, clock(clickAt)); }],
     [picksAt, function () { recipeStep(1, clock(clickAt)); }],
     [typesAt, function () { recipeStep(2, clock(clickAt)); }]],
    function (held) { var area = textarea(); if (area && held >= typesAt) { var v = typed.slice(0, Math.floor((held - typesAt) * 40)); if (area.value !== v) area.value = v; } });
  key(clickAt - 0.4, function () { return on(home, sheetBox); });
  key(rTo + 3, function () { return on(home, sheetBox); });
  key(rTo + 22, overview);

  // 4. check-site replays every recipe on fresh pages, four rounds, until all of them work.
  // The run keeps the replays of the last round only: the earlier rounds are one tile each.
  checks.forEach(function (c, i) {
    if (i < checks.length - 1) {
      at(c.to, function () {
        tile("L", { k: "act", c: "round", sign: "▶ ✓", text: "ronde " + (i + 1),
          // A part without a recipe is missing, not failed: no red for it.
          say: "Naspelen, ronde " + (i + 1) + ": " + c.replays + " recepten, dezelfde uitkomst" + (c.problems ? "; " + c.problems + " onderdeel nog zonder recept" : "") });
      });
      return;
    }
    // The last round plays its recipes in a row at its end, in the copies (see "The last round" below).
  });
  at(lastCheck.from, function () { var fr = home.frames.rec; if (fr && fr.ready) { fr.ready = false; fr.frame.classList.remove("pf-ready"); reloadCopy(fr); } });
  at(replayAt, function () { recipeStep(0, clock(replayAt), true); });
  at(replayAt + 4, function () { recipeStep(1, clock(replayAt + 4), true); });
  at(replayAt + 6, function () { recipeStep(2, clock(replayAt + 6), true); });
  at(replayAt + 9, function () {
    tile("L", { k: "act", c: "replay", sign: recipe.replay.ok ? "▶ ✓" : "▶ ✕", text: recipe.name, p: pn(home.n), say: "Nagespeeld: " + recipe.name + (recipe.replay.ok ? ", dezelfde uitkomst" : ", mislukt"), cls: "pf-hi" });
  });
  at(replayAt + 14, function () { drop(home, "rec"); });
  key(lastCheck.from - 10, overview);
  key(lastCheck.from, function () { return on(home, buttonBox()); });
  key(replayAt + 1.5, function () { return on(home, sheetBox); });
  key(replayAt + 11, function () { return on(home, sheetBox); });
  key(lastCheck.from + 30, overview);

  // 5. Measuring: six pages at a time, as the run did. Each goes light, dark and narrow; every Tab stop lands on its place.
  // The run keeps no time per page or per stop: within the step they share the time evenly, in the order of the sample.
  function batches(window, size, variants, each) {
    var count = Math.ceil(pages.length / size), span = (window.to - window.from) / count;
    for (var b = 0; b < count; b++) {
      var list = pages.slice(b * size, b * size + size), from = window.from + b * span;
      key(from + span * 0.02, (function (l) { return function () { return group(l); }; })(list));
      key(from + span * 0.1, (function (l) { return function () { return group(l); }; })(list));
      list.forEach(function (e, i) { each(e, from + span * 0.1, span * 0.86, i === 0); });
      key(from + span * 0.98, (function (l) { return function () { return group(l); }; })(list));
    }
    return span;
  }
  function phases(e, from, span, n, mode, items, land, lead, yOf) {
    var part = span / n;
    for (var v = 0; v < n; v++) {
      (function (v) {
        var start = from + v * part;
        at(start, function () { clearMarks(e); setMode(e, mode(v)); tagged(e, true); });
        var mine = items.filter(function (it) { return it[0] === v; });
        mine.forEach(function (it, k) {
          var t = start + part * 0.05 + ((k + 0.5) * part * 0.9) / mine.length;
          at(t, function () { land(e, it, t, v); });
          // The camera rides down the first page of the group, along what is measured.
          if (lead && k % Math.max(1, Math.round(mine.length / 24)) === 0) {
            var narrow = mode(v) === "smal";
            key(t, (function (y) { return function () { return ride(e, y, narrow); }; })(narrow ? yOf(it) * e.f : yOf(it)));
          }
        });
        if (lead && !mine.length) key(start + part / 2, function () { return ride(e, 0); });
      })(v);
    }
    at(from + span, function () { clearMarks(e); setMode(e, "licht"); tagged(e, false); });
  }
  var V3 = ["licht", "donker", "smal"];
  at(contrast.from - 2, function () { variants(pages[0], true); });
  batches(collect, D.atOnce.collect, 3, function (e, from, span, lead) {
    if (lead) {
      at(from - 1, function () { dropAll(); live(e, "ride"); });
      at(from + span + 0.5, function () { drop(e, "ride"); });
    }
    phases(e, from, span, 3, function (v) { return V3[v]; }, e.p.stops, function (e, s, t, v) {
      var box = [s[1], s[2], s[3], s[4]];
      mark(e, box, s[7] ? "pf-m-tab" : "pf-m-tab pf-m-cantTell pf-keep", "L", v === 2);
      var seq = (e.seq = (e.seqV === v ? e.seq : 0) + 1);
      e.seqV = v;
      tile("L", { k: "stop", v: v, seq: seq, text: (s[5] || "").slice(0, 14), tag: s[6], p: pn(e.n), cls: s[7] ? "" : "pf-doubt",
        say: "Tab " + seq + ", " + TAGS[V3[v]] + ": " + (s[5] || s[6]) + (s[7] ? "" : ", focus niet te vergelijken") + ", " + pn(e.n) });
    }, lead, function (s) { return s[2] + s[4] / 2; });
    // The two rule engines run first on the light and on the dark page.
    var part3 = span / 3;
    [0, 1].forEach(function (v) {
      var list = e.p.engines.filter(function (r) { return r[0] === v; });
      list.forEach(function (r, k) {
        at(from + v * part3 + part3 * 0.02 + ((k + 0.5) * part3 * 0.3) / list.length, function () {
          var outcome = D.outcomes[r[3]];
          tile("L", { k: "rule", sign: outcome === "passed" ? "✓" : outcome === "failed" ? "✕" : "?", rule: r[2].replace(/^sia-/, ""), count: r[4], p: pn(e.n),
            cls: outcome === "failed" ? "pf-bad" : outcome === "cantTell" ? "pf-doubt" : "",
            say: (r[1] ? "axe-core" : "Alfa") + " " + r[2] + ", " + (v ? "donker" : "licht") + ": " + (OUT[outcome] || outcome) + ", " + r[4] + " elementen, " + pn(e.n) });
        });
      });
    });
  });
  key(collect.to, overview);

  // 6. Contrast: four pages at a time; every text, control and graphic against its background, light and dark, 1280 and 320 wide.
  var OUT = { passed: "voldoet", cantTell: "kan niet bepalen", exempt: "vrijgesteld", failed: "voldoet niet", duidelijk: "duidelijk", kandidaat: "nader bekijken", tekstlink: "tekstlink", inapplicable: "n.v.t." };
  var zoomPage = byN[M.contrast.n];
  // The run measured contrast in four passes at the same time (light and dark, 1280 and 320 wide),
  // each pass walking the pages in the order of the sample. So all four stand on the same page:
  // the page shows light on the left and dark on the right, every pass lands in the margin.
  var perPage = (contrast.to - contrast.from) / pages.length, zoomAt = 0;
  function swatch(e, m, outcome) {
    // Without a value (a text link judged as text, a picture without a ratio) the tile is small and quiet.
    if (m[7] == null) return { k: "quiet", c: "swatch", fg: m[10], bg: m[11], cls: outcome === "cantTell" ? "pf-doubt" : "",
      say: "Contrast, " + D.variants[m[0]] + ": " + (m[9] ? "“" + m[9] + "” " : D.kinds[m[1]] + " ") + (OUT[outcome] || outcome) + ", " + pn(e.n) };
    var edge = m[7] != null && m[8] != null && ratio(m[7]) === ratio(m[8]);
    // A text shows its first word in its own colours; a control or a picture its shape in its colour.
    var word = D.kinds[m[1]] === "tekst" ? (m[9] || "").split(/\s+/)[0].slice(0, 9) || "Aa" : D.kinds[m[1]] === "beeld" ? "◆" : "▭";
    return { k: "swatch", fg: m[10], bg: m[11], word: word,
      ratio: m[7] != null ? ratio(m[7]) : OUT[outcome] || outcome, p: pn(e.n),
      cls: outcome === "cantTell" ? "pf-doubt" : outcome === "failed" ? "pf-bad" : edge ? "pf-edge" : "",
      say: "Contrast, " + D.variants[m[0]] + ": " + (m[9] ? "“" + m[9] + "” " : D.kinds[m[1]] + " ") + (m[7] != null ? ratio(m[7]) + (m[8] ? " tegen " + ratio(m[8]) : "") + ", " : "") + (OUT[outcome] || outcome) + ", " + pn(e.n) };
  }
  pages.forEach(function (e, i) {
    var from = contrast.from + i * perPage;
    at(from, function () { clearMarks(e); setMode(e, "beide"); });
    key(from + perPage * 0.15, function () { return quadShot(e); });
    key(from + perPage * 0.85, function () { return quadShot(e); });
    var items = e.p.contrast;
    items.forEach(function (m, k) {
      var t = from + perPage * 0.05 + ((k + 0.5) * perPage * 0.9) / items.length;
      at(t, function () {
        var outcome = D.outcomes[m[6]];
        var problem = outcome === "failed" || outcome === "cantTell";
        // Every pass marks its own page of the four.
        quadMark(e, m[0], [m[2], m[3], m[4], m[5]], "pf-m-" + outcome + (problem ? " pf-keep" : ""), "L", !problem && landingTo !== null && landingTo >= from + perPage);
        tile("L", swatch(e, m, outcome));
      });
    });
    at(from + perPage, function () { clearMarks(e); setMode(e, "licht"); });
  });
  // the moment: the one text that just reaches the requirement, close up
  (function () {
    var i = pages.indexOf(zoomPage), from = contrast.from + i * perPage;
    var items = zoomPage.p.contrast;
    var k = items.findIndex(function (m) { return m[0] === 0 && m[2] === M.contrast.box[0] && m[3] === M.contrast.box[1]; });
    var t = from + perPage * 0.05 + ((k + 0.5) * perPage * 0.9) / items.length;
    var box = M.contrast.box;
    // Close up the screenshot is not sharp enough: the live copy of the page takes over.
    // Two run seconds before were a quarter of a second on screen at this tempo: too short for the copy
    // to load, so the blurry 640-px picture showed close up. Now the copy loads when contrast begins.
    at(contrast.from - 5, function () { live(zoomPage, "zoom", { scheme: "light" }); });
    at(contrast.to, function () { drop(zoomPage, "zoom"); });
    zoomAt = t;
    cue("zoom", t, 8, [
      [0, null],
      [1.5, function () { return on(zoomPage, box); }],
      [3, function () { return on(zoomPage, box, DETAIL); }],
      [6.5, function () { return on(zoomPage, box, DETAIL); }],
      [8, function () { return group(pages.filter(function (o) { return o.col === zoomPage.col; })); }]
    ], [[0.1, function () {
      // Close up only the light 1280 pass counts: that is where this text was measured.
      setMode(zoomPage, "licht");
      line("zoom");
      var m = zoomPage.p.contrast[k];
      var spec = swatch(zoomPage, m, "passed");
      spec.cls = "pf-hi pf-edge";
      spec.c = "again"; // the same measurement once more, close up: not counted twice
      // Its line goes to the text on the page in the light, as the camera shows it; the frame is already there.
      lastMark.L = { m: null, seq: ++markSeq, world: { x: zoomPage.x + box[0] + box[2] / 2, y: zoomPage.y + box[1] + box[3] / 2 } };
      spec.say = "Contrast " + M.contrast.fg + " op " + M.contrast.bg + ": " + ratio(m[7]) + " tegen een eis van " + ratio(m[8]) + ", beschikbaar, " + pn(zoomPage.n);
      tile("L", spec);
    }]]);
  })();
  key(contrast.to, overview);

  // 7. States, the gate, the walks: the whole stack in view, the agents flash over it.
  // When the scripts are done, their wall does not keep the last few contrasts of the last page: it
  // becomes a summary, a few of every kind, interleaved, dimmed, with the counts in words below.
  function summarizeLeft() {
    var list = el.left, room = capacity(list);
    pending.L = [];
    countsText();
    var pick = function (arr, n) { var out = []; for (var i = 0; i < n && arr.length; i++) out.push(arr[Math.floor((i + 0.5) * arr.length / n)]); return out; };
    var stops = [], rules = [], swatches = [], quiet = [];
    pages.forEach(function (e) {
      e.p.stops.forEach(function (st, k) { if (k % 7 === 3) stops.push({ k: "stop", v: st[0], seq: k + 1, text: (st[5] || "").slice(0, 14), tag: st[6], p: pn(e.n) }); });
      e.p.engines.forEach(function (r) {
        var o = D.outcomes[r[3]];
        rules.push({ k: "rule", sign: o === "passed" ? "✓" : o === "failed" ? "✕" : "?", rule: r[2].replace(/^sia-/, ""), count: r[4], p: pn(e.n), cls: o === "failed" ? "pf-bad" : o === "cantTell" ? "pf-doubt" : "" });
      });
      e.p.contrast.forEach(function (m) { var sp = swatch(e, m, D.outcomes[m[6]]); (sp.k === "quiet" ? quiet : swatches).push(sp); });
    });
    var seenWord = {};
    var distinct = function (x) { var k = x.word + x.fg + x.bg; if (seenWord[k]) return false; seenWord[k] = true; return true; };
    var bad = swatches.filter(function (x) { return (x.cls === "pf-bad" || x.cls === "pf-doubt") && distinct(x); });
    var good = swatches.filter(function (x) { return !x.cls && distinct(x); });
    var groups = [
      pick(pages.map(function (e) { return { k: "page", n: e.n, p: pn(e.n) }; }), 4),
      pick(stops, 6),
      pick(rules.filter(function (x) { return x.cls; }), 3).concat(pick(rules.filter(function (x) { return !x.cls; }), 3)),
      pick(bad, 3).concat(swatches.filter(function (x) { return x.cls === "pf-edge"; }).slice(0, 1), pick(good, 6)),
      pick(D.states.map(function (st) { var pr = PROBES[st[0]] || ["?"]; return { k: "act", c: "state", sign: pr[0], text: st[1], p: pn(st[2]) }; }), 4),
      pick(D.replays.map(function (r) { return { k: "act", c: "replay", sign: "▶ ✓", text: r.recipe.replace(/^component-/, "") }; }), 3),
      pick(quiet, 2)
    ];
    var specs = [];
    for (var round = 0; specs.length < room && groups.some(function (g) { return g.length; }); round++) {
      groups.forEach(function (g) { if (g.length && specs.length < room) specs.push(g.shift()); });
    }
    while (list.firstChild) list.removeChild(list.firstChild);
    specs.forEach(function (sp) { list.appendChild(render(sp)); });
    list.classList.add("pf-summary");
    grown.L = null;
    set(el.nowL, "Samen: " + el.countL.textContent + ".");
    el.nowL.className = "pf-nowline";
  }
  at(gates[0].from, summarizeLeft);

  // The states step: every probe as a tile, spread evenly over the step (the run keeps no time per probe).
  var PROBES = { hover: ["↖", "aanwijzen"], hoverContrast: ["◐", "contrast bij aanwijzen of focus"], downEvents: ["⊙↓", "indrukken en loslaten"], dialogs: ["□", "venster"],
    arrowFocus: ["⇣", "pijltjestoets"], formErrors: ["!", "formulier leeg versturen"], settings: ["▾", "instelling wijzigen"] };
  D.states.forEach(function (st, i) {
    var t = states.from + ((i + 0.5) * (states.to - states.from)) / D.states.length;
    at(t, function () {
      var probe = PROBES[st[0]] || ["?", st[0]];
      var spec = st[3] ? { k: "swatch", fg: st[3][0], bg: st[3][1], word: (st[1] || "").split(/\s+/)[0].slice(0, 9), ratio: st[3][2] != null ? ratio(st[3][2]) : "", c: "state" }
        : { k: "act", c: "state", sign: probe[0], text: st[1] };
      spec.p = pn(st[2]);
      spec.say = "Toestand, " + probe[1] + ": " + (st[1] || "") + (st[2] ? ", " + pn(st[2]) : "");
      tile("L", spec);
    });
  });
  key(states.from + 40, overview);

  // 8. 2.4.3, on its own page at 700 wide: the judge presses Tab once, the checker three times, in the copy of 0.3.11.
  function stopElement(d, name) {
    if (name === "Feedback") return deep(d, ["#nldd-menu-item-0", "button"]);
    if (name === "Over NeRDS") return deep(d, ["#nldd-menu-item-0", "a"]);
    if (name === "Home") return deep(d, ["nldd-top-navigation-bar", "nldd-menu-bar", "nldd-menu-bar-item", "a"]) || byText(d, "a", "Home");
    if (name === "GitHub") return deep(d, ["#nldd-menu-item-1", "a"]);
    if (name === "Ga direct naar de inhoud") return deep(d, ["nldd-skip-link", "a"]);
    if (name === "Richtlijnen") return deep(d, ["#sidebar-open", "button"]);
    if (name === "Bekijken") return deep(d, ["#content nldd-collection nldd-card nldd-container:nth-of-type(2) nldd-button", "a"]);
    if (name === "Meer opties") return byText(d, "button", name);
    return byText(d, "a", name);
  }
  var ring = null;
  var focusSeq = 0;
  function focusOn(fr, name) {
    var seq = ++focusSeq;
    if (ring) { ring.remove(); ring = null; }
    var e = fr.e;
    if (name === null) {
      var d = doc(fr);
      if (d && d.activeElement && d.activeElement.blur) d.activeElement.blur();
      ring = mark(e, [fr.x + 40, 520, fr.width * fr.scale - 80, 80], "pf-m-outside", "R");
      if (ring) ring.textContent = "focus buiten de pagina";
      return;
    }
    if (IN_MENU[name]) when(function () { return doc(fr); }, menuButton, function (mb) { if (!expanded(mb) && !opening(mb)) press1(mb); }, function () { return seq === focusSeq; });
    when(function () { return doc(fr); }, function (d) { return stopElement(d, name); }, function (target, d) { focusTarget(fr, e, d, target, seq); }, function () { return seq === focusSeq; });
  }
  function focusTarget(fr, e, d, target, seq) {
    // The key itself goes to the element that has focus, so a menu that closes on Tab closes; the focus then moves the way the run saw it.
    var active = d.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    if (active && active !== d.body) active.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", code: "Tab", bubbles: true, composed: true }));
    e.box.removeAttribute("inert");
    try { target.focus({ focusVisible: true, preventScroll: true }); } catch (err) { target.focus({ preventScroll: true }); }
    e.box.setAttribute("inert", "");
    function box(r) { return [fr.x + (r.left - 6) * fr.scale, (r.top - 6) * fr.scale, (r.width + 12) * fr.scale, (r.height + 12) * fr.scale]; }
    // An item in a menu that is still unfolding has no size yet: the ring comes as soon as it has one.
    var tries = 0;
    (function place() {
      if (seq !== focusSeq || ring || !target.isConnected) return;
      var r = target.getBoundingClientRect();
      if (r.width) ring = follow(e, mark(e, box(r), "pf-m-now", "R"), target, box);
      else if (++tries < 40) setTimeout(place, 50);
    })();
  }
  function menuButton(d) { return byText(d, "button", "Meer opties"); }
  function menu(fr) {
    openIn(function () { return doc(fr); }, menuButton, function (d, b) { return expanded(b); });
  }
  // A stop in the menu: a menu that is closed opens first, so the focus never goes to an item nobody sees.
  var IN_MENU = { "Feedback": true, "GitHub": true, "Over NeRDS": true };
  // times: reload, menu open, focus on the first stop, then one per Tab. Or t0 and a gap between them.
  function tabTimes(stops, t0, gap) {
    var list = [t0, t0 + 0.9, t0 + 1.5];
    stops.slice(1).forEach(function (_, i) { list.push(t0 + 1.5 + gap * (i + 1)); });
    return list;
  }
  function tabs(fr, stops, times, who) {
    var actions = [[times[0], function () { if (fr.ready) { fr.ready = false; reloadCopy(fr); } }], [times[1], function () { menu(fr); }], [times[2], function () { focusOn(fr, stops[0]); }]];
    stops.slice(1).forEach(function (name, i) {
      actions.push([times[3 + i], function () {
        focusOn(fr, name);
        tile("R", { k: "key", text: "Tab", p: pn(finding.n) + " 700", cls: name === null ? "pf-bad" : "pf-hi", say: who + ", Tab " + (i + 1) + ": " + (name === null ? "focus verlaat de pagina" : "focus op " + name) });
      }]);
    });
    return actions;
  }
  var before = null, after = null;
  // The page of the finding shows only its copies from here: the marks of the measurements at 1280 would sit wrong on it.
  function special(tag) {
    finding.box.classList.add("pf-special");
    setMode(finding, "licht", tag);
    tagged(finding, true);
    [finding.wide, finding.narrowMarks].forEach(function (layer) { while (layer.firstChild) layer.removeChild(layer.firstChild); });
  }
  at(M.judge.at - 60, function () {
    special("licht, 700 breed, zoals de agent");
    before = live(finding, "before", { width: 700, height: finding.h, scheme: "light" });
  });
  var menuShot = function () { return on(finding, [0, 0, 700, 620]); };
  // The Tabs are planned when a moment starts; until the last one has been seen, the picture moves.
  function tabsEnd(stops, gap) { return 3 + gap * (stops.length - 1) + 1; }
  // The judge opens the menu on "Meer opties" and presses Tab on "Tab"; the checker's three Tabs fall
  // in its first sentence, and the focus leaves the page on "verlaat".
  var judgeMenu = word("judge", 0, 1, 0.75, 2.4);
  var judgeTimes = [0.3, judgeMenu, judgeMenu + 0.4, Math.max(judgeMenu + 1, word("judge", 0, 2, 0.8, 5))];
  var checkMenu = Math.max(1.2, word("check", 0, 0, 0.15, 2.4));
  var checkTimes = [0.1, checkMenu, checkMenu + 0.4, Math.max(checkMenu + 1, word("check", 0, 0, 0.55, 5.4)), word("check", 0, 1, 0.3, 7.8), word("check", 0, 2, 0, 10.2)];
  cue("judge", M.judge.at, 9, [[0, null], [1.5, menuShot], [9, menuShot]],
    [[BOOK.judge.lines[0].after, function () { line("judge"); }]]
      .concat([[0.2, function () { tabsFor("before", M.judge.stops, judgeTimes.slice(0, M.judge.stops.length + 2), "b-243"); }]])).busyUntil = judgeTimes[judgeTimes.length - 1] + 1;
  // W2: the same on P21 at 700 wide. Its numbers land on the worksheet as the menu opens, after the
  // third Tab, and with the screenshot the checker took of where the focus landed.
  var checkLast = checkTimes[checkTimes.length - 1];
  cue("check", M.check.at, 14, [[0, null], [1.5, menuShot], [12.6, menuShot], [14, null]],
    [[BOOK.check.lines[0].after, function () { line("check"); }],
      [0.2, function () { tabsFor("before", M.check.stops, checkTimes.slice(0, M.check.stops.length + 2), "v-243"); }],
      [checkTimes[1], function () { obChip("v-243-0041"); obChip("v-243-0042"); }],
      [checkLast + 0.05, function () { obChip("v-243-0043"); }],
      [checkLast + 0.9, function () { obChip("v-243-0044"); obShot(finding, "v-243-0044", 0); }]]).busyUntil = checkLast + 2;
  // Actions of a hold are known only when the hold starts: the copy must be there.
  var scheduled = [];
  function tabsFor(which, stops, times, who) {
    var fr = which === "before" ? before : after;
    if (!fr) return;
    tabs(fr, stops, times, who).forEach(function (a) { scheduled.push(a); });
  }
  // Observation 3 of 2.4.3 as it grew. While measuring, each command of the checker that ends up under
  // Bewijs leaves its number on a worksheet in the margin of the agents (W1 on P03, W2 on P21, W3 in the
  // code). At 15:23:56 the checker writes the observation from them (W4); at 19:24 the report prints it
  // in appendix A (W5). Which sentence goes with which numbers is the replay's own link, made by page and
  // width, by kind of command or by an outcome; the run only says which numbers carry the observation.
  var OB = M.observation, obStep = {};
  OB.steps.forEach(function (s) { obStep[s.id] = s; });
  function obCommand(id) { return D.commands.filter(function (c) { return c[8] === id; })[0]; }
  var p03 = byN[obStep["v-243-0034"].n], p03Width = obStep["v-243-0034"].width, p03X = (W - p03Width) / 2;
  var W1 = obStep["v-243-0033"].at - 0.3, W3 = obStep["v-243-0047"].at - 0.1;
  ["v-243-0033", "v-243-0034", "v-243-0035", "v-243-0036", "v-243-0037", "v-243-0038", "v-243-0047", "v-243-0048"].forEach(function (id) { owned[id] = true; });
  // The worksheet: above the wall of the agents, a tray where the numbers land.
  var obSheet = node("section", "pf-obs");
  obSheet.setAttribute("aria-hidden", "true");
  obSheet.appendChild(node("p", "pf-obs-head", "Meetnummers van de controleur van " + OB.criterion));
  var obForm = node("dl", "pf-obs-form"), obField = {};
  [["checked", "Onderzocht"], ["how", "Hoe"], ["observed", "Waargenomen"], ["evidence", "Bewijs"]].forEach(function (f) {
    var row = node("div", "pf-obs-row pf-obs-" + f[0]);
    row.appendChild(node("dt", null, f[1]));
    obField[f[0]] = row.appendChild(node("dd"));
    obForm.appendChild(row);
  });
  obSheet.appendChild(obForm);
  var obMachine = obSheet.appendChild(node("p", "pf-obs-machine"));
  var obTray = obSheet.appendChild(node("ol", "pf-obs-tray"));
  el.right.parentNode.insertBefore(obSheet, el.right);
  // A number on the worksheet. What the checker did that is not under Bewijs lands too, grey and without number.
  var obChips = {};
  function obChip(id) {
    var s = obStep[id];
    var c = node("li", "pf-obs-chip" + (s.inEvidence ? "" : " pf-obs-aside"), s.inEvidence ? id : s.cmd === "focus" ? "focus" : s.arg === "ArrowDown" ? "pijl omlaag" : s.cmd);
    obChips[id] = c;
    obTray.appendChild(c);
    obSheet.classList.add("pf-on");
    // Only when played: a jump puts the numbers in place without anything falling.
    if (landingTo === null) c.classList.add("pf-drop");
    return c;
  }
  // The tile of one of the checker's commands, and its number on the worksheet.
  function obDo(id) {
    var c = obCommand(id), spec = agentTile(c);
    var st = obStep[id];
    if (st.inEvidence) spec.cls = (spec.cls ? spec.cls + " " : "") + "pf-hi";
    // A Tab after which the focus is outside the page is the defect itself.
    if (st.stops && st.stops[st.stops.length - 1] === null) { spec.cls = "pf-bad"; spec.say = c[1] + ", Tab: " + st.saidNl; }
    tile("R", spec);
    obChip(id);
  }
  // The picture the checker took, laid over the copy it was taken of.
  var obShots = {};
  function obShot(e, id, x) {
    var s = obStep[id], fig = node("figure", "pf-obs-shot");
    var img = node("img");
    img.alt = "";
    img.src = s.picture;
    img.width = s.size[0];
    img.height = s.size[1];
    fig.appendChild(img);
    fig.appendChild(node("figcaption", null, "Schermafbeelding " + id));
    fig.style.left = x + "px";
    e.box.insertBefore(fig, e.wide);
    obShots[id] = fig;
    if (landingTo === null) fig.classList.add("pf-drop");
    return fig;
  }
  function p03Shot() { return on(p03, [p03X, 0, p03Width, 640]); }

  // W1: P03 at 1008 wide. The checker focuses Meer opties, opens it, presses arrow down, then Tab, and the
  // focus leaves the page; three more and it is on Home at the top. Then a screenshot.
  var p03Tabs = obStep["v-243-0037"].stops;
  // The steps fall on the words of the line: the camera is on P03 when the voice says it, the menu opens
  // on "Menu open, één keer Tab", the focus leaves on "van de pagina af".
  var w1Hold = cue("w1", W1, 12.8, [[0, null], [2.5, p03Shot], [11.6, p03Shot], [12.8, null]], [
    [0.1, function () { line("w1"); }],
    [5.1, function () { obDo("v-243-0033"); focusOn(p03.frames.ev, "Meer opties"); }],
    [8.5, function () { obDo("v-243-0034"); var fr = p03.frames.ev; menu(fr); focusOn(fr, "Over NeRDS"); }],
    [9.3, function () { obDo("v-243-0035"); }],
    [10.4, function () { obDo("v-243-0036"); focusOn(p03.frames.ev, null); }],
    [10.9, function () { focusOn(p03.frames.ev, p03Tabs[0]); }],
    [11.3, function () { focusOn(p03.frames.ev, p03Tabs[1]); }],
    [11.7, function () { obDo("v-243-0037"); focusOn(p03.frames.ev, p03Tabs[2]); }],
    [12.2, function () { obDo("v-243-0038"); obShot(p03, "v-243-0038", p03X); }]
  ]);
  w1Hold.busyUntil = 12.6;

  // W3: the order in the code, from 0048, on its own screenshot of the whole page next to the copy: the
  // last stops are the footer at the bottom, the stops after them are the menu at the top.
  var ORDER_K = 0.8, orderX = 720, obStrip = null;
  // The camera starts at the footer, at the bottom of the page, and follows the order up to the menu at the top.
  function stripAt(y) { return function () { return on(finding, [orderX - 40, y * ORDER_K - 210, 640, 420]); }; }
  var orderUp = OB.order.jumps[0], orderFrom = OB.order.stops.filter(function (st) { return st.i === orderUp.from; })[0], orderTo = OB.order.stops.filter(function (st) { return st.i === orderUp.to; })[0];
  function orderStrip() {
    var o = OB.order, s = obStep[o.id], NS = "http://www.w3.org/2000/svg";
    var box = node("div", "pf-obs-strip");
    box.style.left = orderX + "px";
    box.style.width = s.size[0] * ORDER_K + "px";
    box.style.height = s.size[1] * ORDER_K + "px";
    var img = node("img");
    img.alt = "";
    img.src = s.picture;
    img.width = s.size[0] * ORDER_K;
    img.height = s.size[1] * ORDER_K;
    box.appendChild(img);
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + s.size[0] + " " + s.size[1]);
    svg.setAttribute("width", s.size[0] * ORDER_K);
    svg.setAttribute("height", s.size[1] * ORDER_K);
    function add(tag, attrs, text) {
      var n = document.createElementNS(NS, tag);
      Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
      if (text != null) n.textContent = text;
      svg.appendChild(n);
      return n;
    }
    var mid = o.stops.map(function (st) { return [st.x + st.w / 2, st.y + st.h / 2]; });
    o.stops.forEach(function (st, i) {
      if (i) {
        var up = o.jumps.some(function (j) { return j.from === o.stops[i - 1].i && j.to === st.i; });
        var ln = add("line", { x1: mid[i - 1][0], y1: mid[i - 1][1], x2: mid[i][0], y2: mid[i][1], class: up ? "pf-obs-up" : "pf-obs-seq" });
        if (up) { box.upLine = ln; box.upLength = Math.hypot(mid[i][0] - mid[i - 1][0], mid[i][1] - mid[i - 1][1]); }
      }
    });
    o.stops.forEach(function (st) {
      add("rect", { x: st.x - 4, y: st.y - 4, width: st.w + 8, height: st.h + 8, class: "pf-obs-stop pf-obs-" + st.where });
    });
    // The order number of each stop, and once per group where it is: the footer, the menu.
    // Stacked stops (the menu) carry their number on the left, stops in a row above.
    o.stops.forEach(function (st, i) {
      var left = st.where === "menu";
      add("text", { x: left ? st.x - 14 : mid[i][0], y: left ? (st.h > 40 ? st.y - 8 : mid[i][1]) : st.y - 14, class: "pf-obs-numtext pf-obs-" + st.where + (left ? " pf-obs-left" : "") }, String(st.i));
    });
    var groups = {};
    o.stops.forEach(function (st) {
      var g = groups[st.where] = groups[st.where] || { from: st.i, to: st.i, top: st.y, bottom: st.y + st.h };
      g.to = st.i;
      g.top = Math.min(g.top, st.y);
      g.bottom = Math.max(g.bottom, st.y + st.h);
    });
    // The menu is named above it, at the top of the page; the footer below it, at the bottom.
    var WHERE = { voet: "de voet", menu: "het menu" };
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      if (WHERE[k]) add("text", { x: s.size[0] / 2, y: k === "menu" ? g.top - 60 : g.bottom + 70, class: "pf-obs-where" }, g.from + " tot " + g.to + ": " + WHERE[k]);
    });
    box.appendChild(svg);
    finding.box.insertBefore(box, finding.wide);
    if (landingTo === null) box.classList.add("pf-drop");
    return box;
  }
  // The jump up is drawn as the camera follows it, on the time of the moment: a jump in time draws it whole.
  var UP_FROM = 2.6, UP_TO = 4.4;
  cue("w3", W3, 7, [[0, null], [1.4, stripAt(orderFrom.y)], [UP_FROM, stripAt(orderFrom.y)], [UP_TO, stripAt(orderTo.y)], [5.9, stripAt(orderTo.y)], [7, null]], [
    [0.1, function () { line("w3"); }],
    [0.4, function () { obDo("v-243-0047"); }],
    [1.4, function () { obDo("v-243-0048"); obStrip = orderStrip(); }]
  ], function (h) {
    if (!obStrip || !obStrip.upLine) return;
    var f = ease((h - UP_FROM) / (UP_TO - UP_FROM));
    obStrip.upLine.style.strokeDasharray = obStrip.upLength;
    obStrip.upLine.style.strokeDashoffset = (obStrip.upLength * (1 - f)).toFixed(1);
  }).busyUntil = UP_TO + 1;

  // The finding, and the measurements that carry it: the camera goes from one to the next.
  var evidence = M.finding.evidence.map(function (id) { return D.commands.filter(function (c) { return c[8] === id; })[0]; }).filter(Boolean);
  // Evidence measured at another width is shown on a live copy at that width, not on the 1280 screenshot.
  var narrowed = {};
  evidence.forEach(function (c) {
    var e = byN[c[4]];
    if (e === finding || !c[5] || c[5] === W || narrowed[e.n]) return;
    narrowed[e.n] = c[5];
    at(M.finding.at - 1200, function () { live(e, "ev", { width: c[5], x: (W - c[5]) / 2, scheme: c[10] ? "dark" : "light" }); });
    at(e === p03 ? W1 - 20 : M.finding.at, function () {
      e.box.classList.add("pf-special");
      e.box.style.setProperty("--pf-copy-x", (W - c[5]) / 2 + "px");
      // Marks measured at 1280 would sit wrong on the narrower copy.
      [e.wide, e.narrowMarks].forEach(function (layer) { while (layer.firstChild) layer.removeChild(layer.firstChild); });
      setMode(e, c[10] ? "donker" : "licht", (c[10] ? "donker, " : "licht, ") + c[5] + " breed, zoals de agent");
      tagged(e, true);
    });
    at(M.finding.at + 60, function () {
      drop(e, "ev");
      Object.keys(obShots).forEach(function (id) { obShots[id].remove(); });
      if (obStrip) obStrip.remove();
      e.box.classList.remove("pf-special");
      e.box.style.removeProperty("--pf-copy-x");
      [e.wide, e.narrowMarks].forEach(function (layer) { while (layer.firstChild) layer.removeChild(layer.firstChild); });
      tagged(e, false);
      setMode(e, "licht");
    });
  });
  // W4: at 15:23:56 the checker writes the observation, field by field, from what is on the worksheet.
  // Each field lights the numbers it comes from, and for each sentence the camera goes to what was seen.
  // Everything here follows the time of the moment, so a jump lands on the same worksheet as playing.
  var obsText = OB.observed.map(function (o) { return o.text; }).join(" ");
  // Where each sentence starts in the text of the field, and when it is typed.
  var sentAt = [], pos = 0;
  OB.observed.forEach(function (o, i) { sentAt.push({ from: pos, to: pos + o.text.length, t0: FORM.observed[0] + i * SENT, t1: FORM.observed[0] + i * SENT + SENT * 0.7 }); pos += o.text.length + 1; });
  // When a number goes under Bewijs: as the first sentence that names it is written. In this observation
  // that keeps the order of final.json; a number no sentence names goes at the end.
  var evidenceAt = {};
  OB.evidence.forEach(function (id) {
    var i = OB.observed.map(function (o) { return o.ids.indexOf(id) >= 0; }).indexOf(true);
    evidenceAt[id] = Math.max(FORM.bewijs, i >= 0 ? sentAt[i].t0 + 0.6 : FORM.observed[1]);
  });
  var howParts = OB.how.parts.map(function (part) { var k = OB.how.text.indexOf(part.text); return { from: k, to: k + part.text.length, ids: part.ids, by: part.by }; });
  var obNote = node("p", "pf-obs-note");
  obSheet.insertBefore(obNote, obTray);
  var formShown = {};
  function typeField(key, text, t0, t1, h) {
    var n = h <= t0 ? 0 : h >= t1 ? text.length : Math.round(text.length * (h - t0) / (t1 - t0));
    if (formShown[key] !== n) { formShown[key] = n; obField[key].textContent = text.slice(0, n); }
    return n;
  }
  // A number moves from the tray to Bewijs; played, it slides there from where it was.
  function toEvidence(id) {
    var c = obChips[id];
    if (!c || c.parentElement === obField.evidence) return;
    var from = landingTo === null && !reduced ? c.getBoundingClientRect() : null;
    obField.evidence.appendChild(c);
    if (!from) return;
    var to = c.getBoundingClientRect();
    c.style.transition = "none";
    c.style.transform = "translate(" + (from.left - to.left) + "px," + (from.top - to.top) + "px)";
    c.getBoundingClientRect();
    c.style.transition = "transform 0.45s ease-out";
    c.style.transform = "";
  }
  function writeObservation(h) {
    obSheet.classList.toggle("pf-writing", h > 0);
    var lit = {}, note = "";
    typeField("checked", OB.checked, FORM.checked[0], FORM.checked[1], h);
    if (h > FORM.checked[0] && h < FORM.checked[1] + 0.2) OB.evidence.forEach(function (id) { lit[id] = "pf-faint"; });
    var nHow = typeField("how", OB.how.text, FORM.how[0], FORM.how[1], h);
    if (h > FORM.how[0] && h < FORM.how[1] + 0.2) howParts.forEach(function (part) {
      if (nHow > part.from && nHow <= part.to + 12) { part.ids.forEach(function (id) { lit[id] = "pf-lit"; }); note = part.by; }
    });
    var nObs = 0;
    sentAt.forEach(function (sa) { if (h > sa.t0) nObs = sa.from + Math.round(Math.min(1, (h - sa.t0) / (sa.t1 - sa.t0)) * (sa.to - sa.from)); });
    if (formShown.observed !== nObs) { formShown.observed = nObs; obField.observed.textContent = obsText.slice(0, nObs); }
    var now = sentence(h);
    if (now >= 0) { OB.observed[now].ids.forEach(function (id) { lit[id] = "pf-lit"; }); note = OB.observed[now].by; }
    OB.evidence.forEach(function (id) { if (h >= evidenceAt[id]) toEvidence(id); });
    Object.keys(obChips).forEach(function (id) {
      var c = obChips[id];
      c.classList.toggle("pf-lit", lit[id] === "pf-lit");
      c.classList.toggle("pf-faint", lit[id] === "pf-faint");
    });
    var noteText = note ? "Koppeling van de afspeler: " + note : "";
    if (obNote.textContent !== noteText) obNote.textContent = noteText;
    var done = h >= FORM.machine;
    obMachine.textContent = "verdicts/" + OB.criterion + "/final.json, " + clock(OB.written) + ', "ruling": "' + OB.ruling + '", "finding": "' + OB.findingKey + '"';
    obSheet.classList.toggle("pf-written", done);
  }
  // The sentence being written, while it is typed and a moment after.
  function sentence(h) {
    for (var i = sentAt.length - 1; i >= 0; i--) if (h > sentAt[i].t0) return h < sentAt[i].t0 + SENT ? i : -1;
    return -1;
  }
  // For each sentence the camera goes to what it says: P21 with 0044, P03 with 0038, the order, and P21 again.
  var sentShots = [menuShot, p03Shot, stripAt(orderTo.y), menuShot];
  var formPath = [[0, null], [1.4, menuShot], [FORM.observed[0] - 0.2, menuShot]];
  sentAt.forEach(function (sa, i) { formPath.push([sa.t0 + 0.6, sentShots[i]], [sa.t0 + SENT - 0.3, sentShots[i]]); });
  formPath.push([FORM.end - 0.6, null], [FORM.end, null]);
  var formHold = cue("finding", M.finding.at, FORM.end, formPath, [
    [BOOK.finding.lines[0].after, function () { line("finding"); }],
    [BOOK.finding.lines[1].after, function () { line("finding", 1); }]
  ], writeObservation);
  formHold.busyUntil = FORM.machine + 0.6;
  // Afterwards the worksheet stands aside, small: the numbers under Bewijs and the line in final.json.
  at(M.finding.at + 1, function () { obSheet.classList.add("pf-aside"); });


  // 8c. More moments: one finding at a time, and the mechanical work in between, each once close up.
  // Every moment stands on one command or verdict of the run: its page, its box, its numbers.
  function cmd(id) { return D.commands.filter(function (c) { return c[8] === id; })[0]; }
  function crit(id) { return D.criteria.filter(function (c) { return c.id === id; })[0]; }
  function cellOf(id) { return cells.filter(function (x) { return x.c.id === id; })[0]; }
  // A moment on a live copy of a page. o: page, width, scale, box (in the copy), cls, tile, steps.
  function spot(id, x, o) {
    var e = o.page, width = o.width || W, scale = o.scale || 1, ox = (W - width * scale) / 2, key = "spot-" + id, prev = null, fr = null;
    var rect = o.box ? [ox + o.box[0] * scale - 40, Math.max(0, o.box[1] * scale - 220), o.box[2] * scale + 80, 520] : [ox, 0, width * scale, 700];
    if (o.view) rect = o.view;
    at(x - 300, function () { fr = live(e, key, { width: width, x: ox, scale: scale, height: o.height || Math.ceil(e.h / scale), scheme: o.dark ? "dark" : "light", version: o.version }); });
    at(x + 120, function () { drop(e, key); });
    var d = BOOK[id].hold;
    // The tile of the moment stays in the wall while it lasts, so its line has a start.
    var h = cue(id, x, d, [[0, null], [0.8, function () { return on(e, rect); }], [d - 0.4, function () { return on(e, rect); }], [d, function () { return along(keys, x); }]],
      [[0.05, function () {
        prev = e.mode;
        e.box.classList.add("pf-special");
        e.box.style.setProperty("--pf-copy-x", ox + "px");
        [e.wide, e.narrowMarks].forEach(function (layer) { while (layer.firstChild) layer.removeChild(layer.firstChild); });
        setMode(e, o.dark ? "donker" : "licht", critLabel(h, x) + (o.note ? o.note + ", " : "") + (o.dark ? "donker, " : "licht, ") + width + " breed" + (scale !== 1 ? ", " + Math.round(scale * 100) + "%" : ""));
        tagged(e, true);
      }]].concat(BOOK[id].lines.map(function (l, i) { return [l.after, function () { line(id, i); }]; })).concat([
      [o.markAt || 0.9, function () {
        var pad = o.pad || 4;
        if (o.box) mark(e, [ox + o.box[0] * scale - pad, o.box[1] * scale - pad, o.box[2] * scale + 2 * pad, o.box[3] * scale + 2 * pad], o.cls || "pf-m-now", "R");
        (o.more || []).forEach(function (b) { mark(e, [ox + b[0] * scale - 4, b[1] * scale - 4, b[2] * scale + 8, b[3] * scale + 8], o.cls || "pf-m-now", null); });
      }, "fixed"],
      [o.tileAt || 0.9, function () {
        if (o.tile) { var spec = o.tile(); spec.cls = "pf-hi"; spec.c = "again"; tile("R", spec); }
      }, "fixed"]].concat((o.steps || []).map(function (st) { return [st[0], function () { st[1](fr); }, "fixed"]; }))
      .concat([[d, function () {
        e.box.classList.remove("pf-special");
        e.box.style.removeProperty("--pf-copy-x");
        [e.wide, e.narrowMarks].forEach(function (layer) { while (layer.firstChild) layer.removeChild(layer.firstChild); });
        tagged(e, false);
        setMode(e, prev || "licht");
      }]])));
    h.lines = true;
    return h;
  }
  // A verdict lights its cell while the moment lasts.
  function verdictCell(id, h) { h.crit = id; }
  // On the tag of the page in a moment: the criterion it is about, and its verdict at that time, so the
  // number is in the picture and the subtitle can stay short.
  function critLabel(h, x) {
    if (!h.crit || Array.isArray(h.crit)) return "";
    var c = crit(h.crit), now = null;
    [c.judge, c.check, c.finish].filter(Boolean).forEach(function (r) { if (x >= r[0] - 0.001) now = r[1]; });
    return c.id + " " + c.title + (now ? ": " + WORD[now] : "") + ", ";
  }
  var MORE = [];
  function more(id, name, x) { MORE.push({ name: name, t: x, moment: id, small: true }); }
  more("w1", "2.4.3 op " + pn(p03.n), W1);
  more("finding", "Waarneming van 2.4.3", M.finding.at);

  // The recipe the script plays back: the moment the window is open and the text is in it.
  // Recorded and played back side by side: the agent's commands on the right, the script's steps on
  // the left, and the outcome check-site read.
  var compare = node("div", "pf-gate pf-compare");
  el.view.appendChild(compare);
  (function () {
    var left = node("div", "pf-compare-col"), right = node("div", "pf-compare-col");
    left.appendChild(node("p", "pf-gate-title", "Nagespeeld door het script, ronde " + checks.length + ", " + clock(replayAt).slice(0, 5)));
    right.appendChild(node("p", "pf-gate-title", "Opgenomen door de agent, " + clock(recipe.made[0][0]).slice(0, 5)));
    // The same steps on both sides: the recipe's own, with the time the agent did each and what it typed.
    var full = D.replays.filter(function (r) { return r.recipe === recipe.name; })[0];
    var done = recipe.made.filter(function (c) { return ["click", "select", "type"].indexOf(c[1]) >= 0; });
    var ls = node("ol", null), rs = node("ol", null);
    recipe.steps.forEach(function (st, i) {
      var value = full && full.steps[i] && full.steps[i][1].length ? ": “" + full.steps[i][1][0] + "”" : "";
      var text = st.command + " " + st.name + value;
      ls.appendChild(node("li", null, text));
      rs.appendChild(node("li", null, (done[i] ? clock(done[i][0]) + ", " : "") + text));
    });
    left.appendChild(ls);
    right.appendChild(rs);
    compare.appendChild(left);
    compare.appendChild(right);
    var out = node("p", "pf-compare-out", "Uitkomst, volgens check-site: " + recipe.replay.after.replace(/^.*waarde /, "waarde ") + (recipe.replay.ok ? ". Zelfde uitkomst." : "."));
    compare.appendChild(out);
  })();
  cue("replayed", replayAt + 9, 7, [[0, null], [7, function () { return on(home, sheetBox); }]], [[0.1, function () { line("replayed"); compare.classList.add("pf-on"); }], [7, function () { compare.classList.remove("pf-on"); }]]);
  more("replayed", "Recept nagespeeld", replayAt + 9);

  // The rounds of check-site as rows of boxes, one per recipe, ticked as the round goes. The run keeps
  // the count per round, not the time of each replay: the boxes share the time of the round evenly.
  // The card sits at the top of the margin of the script, for the whole step, so it covers no page.
  var rounds = node("div", "pf-rounds");
  el.left.parentNode.insertBefore(rounds, el.left);
  rounds.appendChild(node("p", "pf-rounds-title", "Recepten naspelen"));
  rounds.appendChild(node("p", "pf-rounds-key", "Elk vakje is één recept dat het script naspeelt. Groen: dezelfde uitkomst als bij het opnemen."));
  var NEW = ["component-code-kopieren", "component-meer-opties-hoofdnavigatie"];
  var roundBoxes = [], newBoxes = [];
  checks.forEach(function (c, i) {
    var row = node("p", "pf-round");
    row.appendChild(node("span", "pf-round-name", "Ronde " + (i + 1)));
    var boxes = [];
    // The thirteen of the later rounds, in the order of the last; round 1 lacks the two recorded after it.
    D.replays.forEach(function (r, k) {
      if (i === 0 && NEW.indexOf(r.recipe) >= 0) return;
      var b = row.appendChild(node("span", "pf-box"));
      boxes[k] = b;
      if (i === 1 && NEW.indexOf(r.recipe) >= 0) { b.classList.add("pf-box-new"); newBoxes[NEW.indexOf(r.recipe)] = b; }
    });
    var missing = null;
    if (c.problems) missing = row.appendChild(node("span", "pf-box pf-box-missing"));
    rounds.appendChild(row);
    roundBoxes.push(boxes);
    var list = boxes.filter(Boolean);
    // The last round is played again in the copies at its end: there a box turns green when its replay is done.
    if (i < checks.length - 1) list.forEach(function (b, k) { at(c.from + ((k + 1) * (c.to - c.from)) / (list.length + 1), function () { b.classList.add("pf-box-ok"); }); });
    if (missing) {
      var note = node("p", "pf-rounds-note", "Eén onderdeel had nog geen recept: de knop Kopieer bij een codevoorbeeld.");
      rounds.appendChild(note);
      at(c.to, function () { missing.classList.add("pf-box-on"); note.classList.add("pf-on"); });
    }
    // Row 2 is there once round 1 is done, so the two new recipes can be seen arriving in it.
    at(i === 1 ? checks[0].to : c.from, function () { row.classList.add("pf-on"); });
    at(c.from, function () { row.classList.add("pf-now"); });
    at(c.to, function () { row.classList.remove("pf-now"); });
  });
  var roundNow = rounds.appendChild(node("p", "pf-rounds-now"));
  // While the last round is played again, the box of the recipe that runs lights up, with its name.
  function lightBox(k, name) {
    roundBoxes[roundBoxes.length - 1].forEach(function (b, j) { if (b) b.classList.toggle("pf-box-lit", j === k); });
    roundNow.textContent = "";
    if (k < 0) return;
    roundNow.appendChild(document.createTextNode("Nu nagespeeld: "));
    roundNow.appendChild(node("code", null, name));
  }
  function showRounds(on) {
    rounds.classList.toggle("pf-on", on);
    el.left.cols = 0;
  }
  at(checks[0].from, function () { showRounds(true); });
  at(collect.from, function () { showRounds(false); });
  more("round1", "Ronde 1", checks[0].to);
  more("round2", "Ronde 2", checks[1].to);

  // Between round 1 and 2 the agent records the missing button, and one more: both in the copy.
  var codeRecipe = D.replays.filter(function (r) { return r.recipe === "component-code-kopieren"; })[0];
  var navRecipe = D.replays.filter(function (r) { return r.recipe === "component-meer-opties-hoofdnavigatie"; })[0];
  var cFind = cmd("verken-0189"), cClick = cmd("verken-0190"), nFind = cmd("verken-0193"), nClick = cmd("verken-0194");
  function press(fr, steps) {
    var d = doc(fr);
    if (!d) return null;
    var hit = null;
    steps.forEach(function (st) { var tgt = deep(d, st[2]); if (tgt) { hit = tgt; perform(tgt, st); } });
    return hit;
  }
  function perform(tgt, st) {
    if (st[0] === "click") tgt.click();
    else if (st[0] === "select") {
      var sel = tgt.tagName === "SELECT" ? tgt : tgt.querySelector && tgt.querySelector("select");
      if (sel) { for (var o = 0; o < sel.options.length; o++) if (sel.options[o].text.trim() === st[1][0]) sel.selectedIndex = o; sel.dispatchEvent(new Event("change", { bubbles: true })); }
    } else if (st[0] === "type") {
      var field = tgt.matches && tgt.matches("input, textarea") ? tgt : (tgt.shadowRoot || tgt).querySelector && (tgt.shadowRoot || tgt).querySelector("input, textarea");
      if (field) { field.value = st[1][0] || ""; field.dispatchEvent(new Event("input", { bubbles: true, composed: true })); }
    }
  }
  // The copy button lies under two shadow roots. Its label "Gekopieerd" stays two seconds after a click.
  function copyButton(fr) {
    var d = doc(fr), cv = d && d.querySelector("#content > nldd-code-viewer:nth-of-type(1)");
    var tip = cv && cv.shadowRoot && cv.shadowRoot.querySelector(".code-viewer__copy-button nldd-tooltip");
    var ib = tip && tip.querySelector("nldd-icon-button");
    return ib && ib.shadowRoot ? ib.shadowRoot.querySelector("button") : null;
  }
  if (codeRecipe && cFind && cClick) {
    // The ring lies around the button, not on it, so its icon stays in view. The agent finds it on
    // "Kopieer", clicks on "klikt", and the label is there while the voice says it.
    spot("recorded", cClick[0], { page: byN[4], box: cFind[9], pad: 9, cls: "pf-m-agent", view: [cFind[9][0] - 520, cFind[9][1] - 260, 640, 420],
      tile: function () { return agentTile(cClick); },
      steps: [[word("recorded", 0, 0, 0.55, 1.2), function (fr) { var b = copyButton(fr); if (b) b.focus({ focusVisible: true, preventScroll: true }); }],
        [word("recorded", 0, 1, 0.7, 1.6), function (fr) { var b = copyButton(fr); if (b) b.click(); else press(fr, codeRecipe.steps); }],
        [word("recorded", 0, 2, 0.4, 2.8), function (fr) { var b = copyButton(fr); if (b) b.click(); }],
        [word("recorded", 0, 3, 0.8, 4.5), function () { tile("R", agentTile(cmd("verken-0191"))); if (newBoxes[0]) newBoxes[0].classList.add("pf-box-in"); }]] });
    more("recorded", "Opgenomen: Kopieer", cClick[0]);
  }
  // Meer opties in the main navigation, under two shadow roots; on 1008 at [602, 96, 44, 44].
  function moreButton(fr) {
    var d = doc(fr), bar = d && d.querySelector("html > body > nldd-shell > nldd-page > nldd-skip-link > nldd-top-navigation-bar > nldd-menu-bar:nth-of-type(1)");
    var item = bar && bar.shadowRoot && bar.shadowRoot.querySelector("nav > div > nldd-menu-bar-item");
    return item && item.shadowRoot ? item.shadowRoot.querySelector("nldd-tooltip > button") : null;
  }
  if (navRecipe && nFind && nClick) {
    var nx = (W - 1008) / 2;
    spot("recorded2", nClick[0], { page: byN[10], width: 1008, box: nFind[9], pad: 9, cls: "pf-m-agent", view: [nx + nFind[9][0] - 300, -70, 720, 470],
      tile: function () { return agentTile(nClick); },
      steps: [[word("recorded2", 0, 0, 0.8, 1.0), function (fr) { var b = moreButton(fr); if (b) b.focus({ focusVisible: true, preventScroll: true }); }],
        // One pixel narrower the whole bar folds into a Menu button; at 1008 Meer opties is back.
        [word("recorded2", 0, 1, 0.05, 1.6), function (fr) { fr.frame.width = 1007; setMode(fr.e, "licht", "licht, 1007 breed"); }],
        [word("recorded2", 0, 1, 0.5, 2.3), function (fr) { fr.frame.width = 1008; setMode(fr.e, "licht", "licht, 1008 breed"); var b = moreButton(fr); if (b) b.focus({ focusVisible: true, preventScroll: true }); }],
        [word("recorded2", 0, 1, 0.85, 2.9), function (fr) { openIn(function () { return doc(fr); }, function () { return moreButton(fr); }, function (d, b) { return expanded(b); }, function () { press(fr, navRecipe.steps); }); }],
        [word("recorded2", 0, 1, 1, 3.3), function () { tile("R", agentTile(cmd("verken-0195"))); if (newBoxes[1]) newBoxes[1].classList.add("pf-box-in"); }]] });
    more("recorded2", "Opgenomen: Meer opties", nClick[0]);

  }

  // The last round, all thirteen in a row, each in its own fresh copy: the control gets its mark, the
  // steps happen, the menu or window opens, and the tile says what changed.
  (function () {
    var T = lastCheck.to, seq = [], o = 0.6;
    D.replays.forEach(function (r, k) {
      var e = byN[r.page];
      if (!e) return;
      var d = 0.75 + 0.35 * r.steps.length;
      seq.push({ r: r, e: e, k: k, key: "rp-" + k, at: o, d: d, ox: (W - r.width) / 2 });
      o += d;
    });
    var total = o + 0.8;
    BOOK.replays.hold = Math.ceil(total);
    seq.forEach(function (q) {
      at(checks[1].to, function () { live(q.e, q.key, { width: q.r.width, x: q.ox, height: 800, scheme: "light" }); });
      at(T + 1, function () { drop(q.e, q.key); });
    });
    function only(q) {
      // Any other copy of this page, such as one loaded ahead for a later moment, steps aside.
      Object.keys(q.e.frames).forEach(function (k) { q.e.frames[k].frame.style.visibility = k === q.key ? "" : "hidden"; });
    }
    function targetBox(q) {
      var d = doc(q.e.frames[q.key]), tgt = d && deep(d, q.r.steps[0][2]);
      if (!tgt) return null;
      var b = tgt.getBoundingClientRect();
      return b.width ? [q.ox + b.left, b.top, b.width, b.height] : null;
    }
    function viewOf(q) {
      var b = targetBox(q) || [q.ox + q.r.width / 2 - 60, 60, 120, 40];
      var w = Math.max(560, Math.min(q.r.width + 160, 900)), h = w * 0.62;
      return on(q.e, [Math.max(q.ox - 80, b[0] + b[2] / 2 - w / 2), Math.max(0, b[1] + b[3] / 2 - h / 3), w, h]);
    }
    var path = [[0, null]], actions = [[0.1, function () { line("replays"); }]];
    seq.forEach(function (q) {
      path.push([q.at, function () { return viewOf(q); }]);
      path.push([q.at + q.d - 0.15, function () { return viewOf(q); }]);
      actions.push([q.at - 0.05, function () {
        if (q.prev === undefined) q.prev = q.e.mode;
        tagged(q.e, true);
        q.e.box.style.setProperty("--pf-copy-x", q.ox + "px");
        setMode(q.e, "licht", "licht, " + q.r.width + " breed");
        only(q);
        lightBox(q.k, q.r.recipe);
        [q.e.wide, q.e.narrowMarks].forEach(function (layer) { while (layer.firstChild) layer.removeChild(layer.firstChild); });
      }]);
      // What happens in the copy waits for the copy: a step runs once its time has come and the copy is loaded.
      q.todo = [[0.15, function () {
        // The run's window was 800 high: a control further down is scrolled to, as the browser did.
        var d = doc(q.e.frames[q.key]), tgt = d && deep(d, q.r.steps[0][2]);
        if (tgt) tgt.scrollIntoView({ block: "center" });
        var b = targetBox(q);
        if (b) mark(q.e, [b[0] - 5, b[1] - 5, b[2] + 10, b[3] + 10], "pf-m-tab", "L"); }]];
      q.r.steps.forEach(function (st, j) {
        q.todo.push([0.4 + j * 0.35, function () { var d = doc(q.e.frames[q.key]), tgt = d && deep(d, st[2]); if (tgt) perform(tgt, st); }]);
        actions.push([q.at + 0.4 + j * 0.35, function () {
          tile("L", { k: "act", c: "act", sign: SIGNS[st[0]] || "▶", text: st[3] || st[0], p: pn(q.r.page), say: "Naspelen: " + st[0] + " " + (st[3] || "") + (st[0] === "type" ? ", “" + st[1][0] + "”" : "") });
        }]);
      });
      actions.push([q.at + q.d - 0.2, function () {
        var box = roundBoxes[roundBoxes.length - 1][q.k];
        if (box && q.r.ok) box.classList.add("pf-box-ok");
        tile("L", { k: "act", c: "replay", sign: q.r.ok ? "▶ ✓" : "▶ ✕", text: q.r.recipe.replace(/^(component|process)-/, ""), p: pn(q.r.page) + (q.r.width !== W ? " " + q.r.width : ""),
          say: "Nagespeeld: " + q.r.recipe + ", " + q.r.outcome, cls: "pf-hi" });
      }]);
    });
    actions.push([total - 0.1, function () {
      lightBox(-1);
      seq.forEach(function (q) {
        if (q.prev === undefined) return;
        q.e.box.classList.remove("pf-special");
        Object.keys(q.e.frames).forEach(function (k) { q.e.frames[k].frame.style.visibility = ""; });
        q.e.box.style.removeProperty("--pf-copy-x");
        [q.e.wide, q.e.narrowMarks].forEach(function (layer) { while (layer.firstChild) layer.removeChild(layer.firstChild); });
        tagged(q.e, false);
        setMode(q.e, q.prev || "licht");
        q.prev = undefined;
      });
    }]);
    path.push([total, overview]);
    // The copy shows once it is loaded; until then the page stays as the run photographed it.
    function tick(held) {
      seq.forEach(function (q) {
        var now = held >= q.at - 0.05 && held < q.at + q.d - 0.05 && held < total - 0.1, fr = q.e.frames[q.key];
        if (!now) return;
        q.e.box.classList.toggle("pf-special", !!(fr && fr.ready));
        if (!fr || !fr.ready) return;
        while (q.todo.length && held >= q.at + q.todo[0][0]) q.todo.shift()[1]();
      });
    }
    var h = cue("replays", T, Math.ceil(total), path, actions, tick);
    h.lines = true;
    // Where the voice is silent, each replay keeps its own beat, not each of its steps.
    h.beats = seq.map(function (q) { return q.at; }).concat([total - 0.1], path.map(function (k) { return k[0]; }));
    more("replays", "Ronde " + checks.length + " nagespeeld", T);
  })();

  // One Tab stop close up: the real focus on Home in the copy of P01, with its contrast from the run.
  var homeStop = home.p.stops.filter(function (st) { return st[5] === "Home"; })[0];
  var tabAt = collect.from + 220;
  if (homeStop) {
    spot("tabstop", tabAt, { page: home, box: [homeStop[1], homeStop[2], homeStop[3], homeStop[4]], cls: "pf-m-tab",
      view: [homeStop[1] - 260, 0, 760, 360],
      tile: function () { return { k: "key", text: "Tab", p: pn(home.n), say: "Tab-stop: Home, " + pn(home.n) + ", focusrand " + ratio(homeStop[8]) + " : 1" }; },
      steps: [[0.6, function (fr) { var d = doc(fr), a = d && byText(d, "a", "Home"); if (a) { fr.e.box.removeAttribute("inert"); try { a.focus({ focusVisible: true, preventScroll: true }); } catch (err) { a.focus(); } fr.e.box.setAttribute("inert", ""); } }]] });
    more("tabstop", "Eén Tab-stop", tabAt);
  }

  // The gate: what is checked before the agents may begin.
  var gateCard = node("div", "pf-gate");
  el.view.appendChild(gateCard);
  gateCard.appendChild(node("p", "pf-gate-title", "De poort, " + clock(gates[0].from).slice(0, 5)));
  var gateList = node("ul", null);
  (D.gate || []).forEach(function (g) { gateList.appendChild(node("li", g[1] ? "pf-ok" : "pf-no", (g[1] ? "✓ " : "✕ ") + g[0])); });
  gateCard.appendChild(gateList);
  cue("gateCheck", gates[0].from + 3, 4, [[0, null], [4, overview]], [[0.1, function () { line("gateCheck"); gateCard.classList.add("pf-on"); }], [4, function () { gateCard.classList.remove("pf-on"); }]]);
  more("gateCheck", "De poort", gates[0].from + 3);

  // Findings, each on its own page, at the moment the judge decides.
  var c131 = cmd("v-131-0002"), c244a = cmd("v-244-0002"), c244b = cmd("v-244-0003"), c244crop = cmd("v-244-0012"), c312 = cmd("v-312-0002"), c144 = cmd("v-144-0009");
  if (c131) {
    var h_f131 = spot("f131", crit("1.3.1").judge[0], { page: byN[c131[4]], box: c131[9], cls: "pf-m-failed", tile: function () { return agentTile(c131); } });
    verdictCell("1.3.1", h_f131);
    more("f131", "1.3.1", crit("1.3.1").judge[0]);
  }
  // A criterion that passes, with its evidence: the page at 320 wide, nothing slides sideways.
  var h1410 = spot("f1410", crit("1.4.10").judge[0], { page: home, width: 320, view: [W / 2 - 240, 0, 480, 760] });
  verdictCell("1.4.10", h1410);
  more("f1410", "1.4.10 voldoet", crit("1.4.10").judge[0]);
  if (c244a && c244b && c244crop) {
    var x244 = crit("2.4.4").judge[0];
    var h_f244 = spot("f244", x244, { page: byN[c244a[4]], box: c244crop[9], cls: "pf-m-agent",
      tile: function () { return agentTile(c244crop); },
      steps: [[2.2, function () { var e = byN[c244a[4]]; mark(e, [c244a[9][0] - 3, c244a[9][1] - 3, c244a[9][2] + 6, c244a[9][3] + 6], "pf-m-failed", "R"); }],
        [2.8, function () { var e = byN[c244b[4]]; mark(e, [c244b[9][0] - 3, c244b[9][1] - 3, c244b[9][2] + 6, c244b[9][3] + 6], "pf-m-failed", "R"); }]] });
    verdictCell("2.4.4", h_f244);
    more("f244", "2.4.4", x244);
  }
  if (c312) {
    var x312 = crit("3.1.2").judge[0];
    var h_f312 = spot("f312", x312, { page: byN[c312[4]], box: c312[9], cls: "pf-m-failed", tile: function () { return agentTile(c312); } });
    verdictCell("3.1.2", h_f312);
    more("f312", "3.1.2", x312);
    var y312 = crit("3.1.2").check[0];
    var h_c312 = spot("c312", y312, { page: byN[c312[4]], box: c312[9], cls: "pf-m-failed" });
    verdictCell("3.1.2", h_c312);
    more("c312", "3.1.2 bevestigd", y312);
  }
  // 1.4.4: the agent sets the page to 200 percent, as a window of 640 at twice the size.
  if (c144) {
    // The block on "twee keer zo groot", the measurement on "1,78".
    var h_f144 = spot("f144", c144[0] - 1, { page: byN[c144[4]], width: 640, scale: 2, box: c144[9], cls: "pf-m-failed",
      tile: function () { return { k: "act", c: "act", sign: "⊕", text: "1,78 ×", p: pn(c144[4]) + " 640", say: "1.4.4 voldoet niet: op 200% wordt de tekst in het citaatblok maar 1,78 keer zo groot.", cls: "pf-bad" }; },
      markAt: word("f144", 0, 1, 0.5, 0.9), tileAt: word("f144", 0, 2, 0.45, 2.5) });
    verdictCell("1.4.4", h_f144);
    more("f144", "1.4.4", c144[0] - 1);
  }
  // The last round: 2.4.7 turns. In the copy at 320 by 800, as in the run: the feedback window opens, the
  // focus goes to Link toevoegen, Enter, and the new field pushes the button below the edge of the screen.
  (function () {
    var f = crit("2.4.7").finish;
    if (!f) return;
    var btn = null, e = home, ox = (W - 320) / 2;
    function linkButton(d) { var b = byText(d, "button", "Link toevoegen"); return b; }
    function ringAt(fr) {
      when(function () { return doc(fr); }, linkButton, function (b) {
        btn = b;
        function box(r) { return [ox + r.left - 4, r.top - 4, r.width + 8, r.height + 8]; }
        follow(e, mark(e, box(b.getBoundingClientRect()), "pf-m-now", "R"), b, box);
      });
    }
    var h = spot("f247", f[0], { page: e, width: 320, height: 800, view: [ox - 160, 0, 640, 1000],
      // The trigger on "zag iets"; the window on the narrow screen when the agent measures again; Enter
      // on "Enter"; the button below the edge on "schuift onder de rand".
      steps: [[word("f247", 0, 1, 0.3, 0.3), function () {
          tile("R", { k: "act", c: "act", sign: "↻", text: "2.4.11", p: "15:13", say: "Aanleiding: de controleur van 2.4.11, om 15:13.", cls: "pf-hi" });
        }],
        [word("f247", 1, 0, 0.5, 0.6), function (fr) { openIn(function () { return doc(fr); }, function (d) { return byText(d, "button", "Feedback"); }, function (d, b) { return expanded(b) || !!openDialog(d); }); }],
        [word("f247", 1, 1, 0.05, 1.4), function (fr) { ringAt(fr); }],
        [word("f247", 1, 1, 0.4, 2.4), function (fr) { when(function () { return doc(fr); }, linkButton, function (b) { if (!fr.entered) { fr.entered = true; b.click(); } }); }],
        [word("f247", 1, 1, 0.6, 2.9), function (fr) { [e.wide].forEach(function (layer) { while (layer.firstChild) layer.removeChild(layer.firstChild); }); ringAt(fr); }],
        [word("f247", 1, 3, 0.5, 3.4), function () {
          tile("R", { k: "act", c: "act", sign: "↓", text: "725 → 857", p: pn(1) + " 320", say: "2.4.7 voldoet niet: de knop met de focus schuift van 725 naar 857 pixels, onder de rand van 800. Ernst: midden.", cls: "pf-bad" });
        }]] });
    verdictCell("2.4.7", h);
    more("f247", "2.4.7 draait om", f[0]);
  })();

  // Mark an element found in the copy; side "R" gives it the line of the moment.
  function markIn(fr, e, el, cls, side, ox) {
    if (!el) return null;
    function box(r) { return [(ox || 0) + r.left - 4, r.top - 4, r.width + 8, r.height + 8]; }
    var r = el.getBoundingClientRect();
    return r.width ? follow(e, mark(e, box(r), cls, side), el, box) : null;
  }
  function tipsIn(fr) {
    var d = doc(fr);
    return d ? Array.prototype.slice.call(d.querySelectorAll("#content > details")).filter(function (x, i) { return i === 1 || i === 2; }) : [];
  }

  // 2.4.6: two expanders under one heading with the same name, and after the repair each its own.
  (function () {
    var c = crit("2.4.6"), e = byN[13];
    if (!c || !c.judge || !e) return;
    var view = [270, 3190, 1000, 520];
    var h = spot("f246", c.judge[0], { page: e, view: view,
      steps: [[0.9, function (fr) { tipsIn(fr).forEach(function (x, i) { markIn(fr, e, x.querySelector("summary") || x, "pf-m-failed", i ? null : "R"); }); }]],
      tile: function () { return { k: "find", sign: "⌕", text: "Praktische tips", p: pn(13), say: "Twee uitklappers, één naam: Praktische tips, " + pn(13) }; } });
    verdictCell("2.4.6", h);
    more("f246", "2.4.6", c.judge[0]);
    var fix = M.repairs.filter(function (r) { return r.criterion === "2.4.6"; })[0];
    if (!fix) return;
    spot("f246b", fix.from, { page: e, view: view, version: M.recheck.version,
      steps: [[0.9, function (fr) { tipsIn(fr).forEach(function (x, i) { markIn(fr, e, x.querySelector("summary") || x, "pf-m-passed", i ? null : "R"); }); }]],
      tile: function () { return { k: "find", sign: "⌕", text: "2.4.6 opgelost", p: pn(13), say: "Nagemeten in NeRDS " + M.recheck.version + ": twee namen, " + pn(13) }; } });
    more("f246b", "2.4.6 nagemeten", fix.from);
  })();

  // A rule of an engine is no verdict: Alfa reports scroll areas, the checker measures that they do not scroll.
  (function () {
    var found = cmd("v-211-0125"), style = cmd("v-211-0126");
    if (!found || !style) return;
    var box = found[9];
    var h = spot("f211", style[0], { page: home, box: box, cls: "pf-m-failed", note: "melding van Alfa", view: [box[0] - 60, box[1] - 140, box[2] + 120, 420],
      tile: function () { return agentTile(found); },
      // The measurement of the checker on the line that says it.
      steps: [[BOOK.f211.lines[1].after + 0.3, function () {
        [home.wide].forEach(function (layer) { while (layer.firstChild) layer.removeChild(layer.firstChild); });
        mark(home, [box[0] - 4, box[1] - 4, box[2] + 8, box[3] + 8], "pf-m-passed", "R");
        tile("R", agentTile(style));
      }]] });
    verdictCell("2.1.1", h);
    more("f211", "2.1.1 voldoet", style[0]);
  })();

  // 1.4.12 passes: with the text spacing of WCAG, Over NeRDS moves behind Meer opties and stays reachable.
  (function () {
    var click = cmd("v-1412-0008");
    if (!click) return;
    var SPACING = "*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}p{margin-bottom:2em!important}";
    function spaced(fr) {
      var d = doc(fr);
      if (!d) return;
      var roots = [d];
      (function walk(scope) { scope.querySelectorAll("*").forEach(function (n) { if (n.shadowRoot) { roots.push(n.shadowRoot); walk(n.shadowRoot); } }); })(d);
      roots.forEach(function (r) { var st = d.createElement("style"); st.textContent = SPACING; (r.head || r).appendChild(st); });
    }
    function more1(fr) { var d = doc(fr); return d && byText(d, "button", "Meer opties"); }
    var linkMark = null;
    // The menu that is open now, wherever it sits among the shadow roots.
    function openPopover(d) {
      var found = null;
      (function walk(scope) {
        scope.querySelectorAll("*").forEach(function (n) {
          try { if (!found && n.matches(":popover-open") && n.getBoundingClientRect().width > 0) found = n; } catch (err) { /* no popovers here */ }
          if (!found && n.shadowRoot) walk(n.shadowRoot);
        });
      })(d || document.createDocumentFragment());
      return found;
    }
    var h = spot("f1412", click[0], { page: home, view: [380, -40, 780, 420],
      tile: function () { return agentTile(cmd("v-1412-0002") || click); },
      // On the words: the link Over NeRDS in the bar, the spacing on "ruimere", Meer opties on
      // "schuift", the menu on "menu", and the link in it on "bereikbaar".
      steps: [[word("f1412", 0, 0, 0.85, 0.4), function (fr) { var d = doc(fr); linkMark = d && markIn(fr, home, byText(d, "a", "Over NeRDS"), "pf-m-agent", null); }],
        [word("f1412", 0, 1, 0.1, 0.6), function (fr) { if (linkMark) linkMark.remove(); spaced(fr); }],
        [word("f1412", 0, 2, 0.3, 1.8), function (fr) { markIn(fr, home, more1(fr), "pf-m-agent", "R"); }],
        [word("f1412", 0, 2, 0.55, 2.6), function (fr) { openIn(function () { return doc(fr); }, function () { return more1(fr); }, function (d, b) { return expanded(b) || !!openPopover(d); }); tile("R", agentTile(click)); }],
        [word("f1412", 0, 2, 0.9, 3.4), function (fr) { markIn(fr, home, openPopover(doc(fr)), "pf-m-now", null); }]] });
    verdictCell("1.4.12", h);
    more("f1412", "1.4.12 voldoet", click[0]);
  })();

  // One state: the mouse on Feedback, measured with the colours of that state.
  (function () {
    var hv = D.hover, at0 = states.from + 30;
    if (!hv) return;
    var sw = node("div", "pf-gate pf-swatch");
    el.view.appendChild(sw);
    sw.appendChild(node("p", "pf-gate-title", "Aangewezen met de muis, " + pn(hv.page)));
    var chip = node("span", "pf-chip", hv.text);
    chip.style.color = hv.fg;
    chip.style.background = hv.bg;
    sw.appendChild(chip);
    sw.appendChild(node("span", null, " " + hv.fg + " op " + hv.bg + ", " + ratio(hv.ratio) + " : 1, eis " + ratio(hv.required) + " : 1"));
    function feedback(fr) { var d = doc(fr); return d && deep(d, hv.where.split(" >>> ")); }
    spot("hover", at0, { page: byN[hv.page], view: [760, -40, 620, 300],
      tile: function () { return { k: "act", c: "act", sign: SIGNS.hover, text: hv.text, p: pn(hv.page), say: "Aanwijzen: " + hv.control + ", " + ratio(hv.ratio) + " : 1" }; },
      steps: [[0.8, function (fr) { markIn(fr, byN[hv.page], feedback(fr), "pf-m-passed", "R"); sw.classList.add("pf-on"); }], [3.9, function () { sw.classList.remove("pf-on"); }]] });
    more("hover", "Aanwijzen", at0);
  })();

  // What the run did, as a table and lists, is in the page itself (written by site-proef.py).

  // 8b. VoiceOver in Safari: a real screen reader. What it said comes in a panel that belongs to the page it
  // reads, in its lower left corner: an instrument, not a subtitle. The utterance before stays above, small,
  // so the reading from element to element shows. The run keeps the sentences, not the element or a picture.
  var VO_W = 376, VO_H = 104;
  var voPanel = null, captionUntil = 0;
  function showCaption(text, e, at) {
    if (!voPanel || voPanel.page !== e || !voPanel.el.isConnected) {
      hideCaption();
      var el = node("div", "pf-vo");
      var head = el.appendChild(node("p", "pf-vo-head"));
      var icon = head.appendChild(document.createElement("nldd-icon"));
      icon.setAttribute("icon", "speaker-volume-high");
      icon.setAttribute("size", "16");
      head.appendChild(document.createTextNode("VoiceOver in Safari, " + pn(e.n)));
      voPanel = { page: e, el: el, prev: el.appendChild(node("p", "pf-vo-prev")), now: el.appendChild(node("p", "pf-vo-now")) };
      // What VoiceOver said, it said in English.
      voPanel.prev.lang = voPanel.now.lang = "en";
      e.wide.appendChild(el);
    }
    var pos = at || [16, 16];
    voPanel.el.style.left = pos[0] + "px";
    voPanel.el.style.top = pos[1] + "px";
    voPanel.corner = !!at;
    if (at) placeVo(cam, viewSize());
    voPanel.prev.textContent = voPanel.now.textContent;
    voPanel.now.textContent = text;
  }
  // In the lower left corner of what the camera shows of the page, just above the band of the subtitle.
  function placeVo(c, v) {
    var e = voPanel.page, band = Math.min(100, v.h * 0.18);
    var y = c.y + (v.h / 2 - band - 16) / c.s - e.y - VO_H;
    var x = Math.max(0, c.x - v.w / 2 / c.s - e.x) + 16 / c.s;
    voPanel.el.style.top = Math.max(0, y).toFixed(1) + "px";
    voPanel.el.style.left = Math.min(x, W - 620 - VO_W - 16).toFixed(1) + "px";
  }
  function hideCaption() { if (voPanel) { voPanel.el.remove(); voPanel = null; } }
  VO.forEach(function (v, i) {
    if (i === 0) return;
    at(v.at, function () {
      if (!v.lines.length) return;
      showCaption(v.lines[0], byN[v.n]);
      captionUntil = played + 1.6;
    });
  });
  (function () {
    var v = VO[0], e = byN[v.n];
    function vdoc() { return doc(e.frames.vo); }
    function frameOf(n) { var r = n.getBoundingClientRect(); return [r.left - 4, r.top - 4, r.width + 8, r.height + 8]; }
    var targets = [
      function (d) { return [W - 620, 0, 620, 800]; },
      function (d) { var h = byText(d, "h2", "Feedback geven"); return h ? frameOf(h) : null; },
      function (d) { var b = byText(d, "button", "Sluit") || byText(d, "nldd-button", "Sluit"); return b ? frameOf(b) : null; }
    ];
    var cursor = null;
    function speak(k) {
      var d = vdoc(), box = d ? targets[k](d) : null;
      if (cursor) cursor.remove();
      cursor = box ? mark(e, box, "pf-m-vo", "R") : null;
      // In the lower left corner of what the camera shows of the page, next to the window of the feedback.
      showCaption(v.lines[k], e, [W - 620 - VO_W - 16, 800 - VO_H - 16]);
      var spec = { k: "vo", text: v.lines[k], p: pn(e.n), cls: "pf-hi", say: "VoiceOver zegt: “" + v.lines[k] + "”" };
      tile("R", spec);
    }
    at(v.at - 400, function () { live(e, "vo", { scheme: "light" }); });
    // The window of the feedback and, to its left, room for the panel of VoiceOver in the lower left corner.
    var sheet = function () { return on(e, [W - 620 - VO_W - 32, 0, 620 + VO_W + 32, 800]); };
    // The criteria where what VoiceOver said serves as evidence light up in the panel while it lasts.
    var voHold = cue("voiceover", v.at, 13, [[0, null], [2, sheet], [12, sheet], [13, overview]], [
      [BOOK.voiceover.lines[0].after, function () { line("voiceover"); }],
      [1.2, function () { openIn(vdoc, function (d) { return d.getElementById("feedback-open"); }, function (d, b) { return expanded(b) || !!openDialog(d); }); }],
      [3.5, function () { speak(0); }],
      [6, function () { speak(1); }],
      [8.5, function () { speak(2); }],
      [BOOK.voiceover.lines[1].after, function () { line("voiceover", 1); }],
      [12.5, function () { hideCaption(); if (cursor) { cursor.remove(); cursor = null; } }]
    ]);
    voHold.crit = ["3.3.1", "4.1.2", "4.1.3", "3.3.7"];
    at(v.at + 30, function () { drop(e, "vo"); });
  })();

  // 9. The report, the signature, and the repair: on its place, 0.3.11 and 0.3.14 next to each other, the same Tabs.
  // The report itself, in the middle: loaded as the step comes near, not to be used, scrolled by the director.
  var REPORT = "../voorbeeld/nerds/" + D.date + "/";
  var report = null;
  function reportDoc() { return report && report.ready ? report.frame.contentDocument : null; }
  function openReport() {
    if (report) return;
    var frame = node("iframe", "pf-report");
    frame.title = "Het rapport";
    frame.setAttribute("tabindex", "-1");
    frame.setAttribute("aria-hidden", "true");
    frame.setAttribute("inert", "");
    report = { frame: frame, ready: false };
    frame.onload = function () {
      var d = frame.contentDocument;
      if (!d || !frame.hasAttribute("srcdoc")) return;
      d.documentElement.setAttribute("data-scheme", "light");
      d.addEventListener("click", function (ev) { ev.preventDefault(); }, true);
      report.ready = true;
      // The report loads after a jump: it is put where the moments before now left it, once its parts have laid out.
      [0, 200, 600].forEach(function (ms) { setTimeout(settleReport, ms); });
    };
    part("sheets").appendChild(frame);
    copyInto(frame, REPORT + "index.html");
  }
  // The first element with this text that comes after a given element in the document.
  function textIn(d, after, text) {
    var walker = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      var n = walker.currentNode;
      if (n.nodeValue.indexOf(text) < 0) continue;
      if (after && !(after.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
      return n.parentElement;
    }
    return null;
  }
  function topOf(d, n) { return n ? n.getBoundingClientRect().top + d.defaultView.scrollY - 140 : 0; }
  function scrollReport(y) { var d = reportDoc(); if (d) d.defaultView.scrollTo(0, Math.max(0, y)); }
  function highlight(n) {
    if (!n) return;
    n.style.outline = "4px solid #e17000";
    n.style.outlineOffset = "4px";
    n.style.background = "rgb(255 220 160 / 0.6)";
  }
  var ease = function (x) { x = Math.max(0, Math.min(1, x)); return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; };
  var spots = null;
  function measureReport() {
    var d = reportDoc();
    if (!d) return null;
    // The finding's own card: its title carries the sentence (as an attribute, so not as text in the page).
    var title = d.querySelector('nldd-card nldd-title[text="' + SENTENCE + '"]');
    var sentence = title ? title.closest("nldd-card") : textIn(d, d.getElementById("sc-2.4.3"), SENTENCE);
    var signature = textIn(d, null, "Afgetekend door");
    // The observation of 2.4.3 in annex A: the item of the list that holds its sentence of what was seen.
    var seen = textIn(d, d.getElementById(M.observation.anchor), M.observation.observed[0].text);
    var obsLi = seen && seen.closest("li") && seen.closest("li").parentElement.closest("li");
    return { obsLi: obsLi, observation: topOf(d, obsLi), end: d.documentElement.scrollHeight - d.defaultView.innerHeight, sentence: topOf(d, sentence), sentenceNode: sentence, signature: topOf(d, signature), signatureNode: signature };
  }
  at(M.report - 3000, openReport);

  // ---------- the desk: the document and the repair, apart from the site ----------

  var desk = part("desk"), deskDoc = part("doc"), bench = part("bench"), benchList = bench.firstElementChild;
  var cardsBy = {};
  Array.prototype.forEach.call(desk.querySelectorAll("[data-card]"), function (c) { cardsBy[c.getAttribute("data-card")] = c; });
  // The text behind the replay (the run in numbers, the desk) is for reading, not for Tab: its links stay
  // out of the tab order, where they would be invisible stops before the controls. Without JavaScript they count.
  Array.prototype.forEach.call(document.querySelectorAll("[data-pf=still] a, [data-pf=desk] a"), function (a) { a.setAttribute("tabindex", "-1"); });
  // The stack steps aside: small and grey on the left, still recognisable, while the desk has the middle.
  function aside() {
    var v = viewSize();
    if (v.w < 700) return overview();
    var s = Math.min((v.w * 0.2) / sheet.w, (v.h * 0.9) / sheet.h);
    return { x: (v.w / 2 - v.w * 0.12) / s + sheet.w / 2, y: sheet.h / 2 - LABEL / 2, s: s };
  }
  function act(name) {
    if (name) desk.setAttribute("data-act", name); else desk.removeAttribute("data-act");
    desk.classList.toggle("pf-on", !!name);
    el.view.classList.toggle("pf-aside", !!name);
    // A diff that scrolls can be reached with the keyboard while the bench shows it.
    Array.prototype.forEach.call(desk.querySelectorAll(".pf-pr-body"), function (b) {
      // Out of the bench it is no stop at all: a browser makes a scrolling box a Tab stop of its own.
      b.setAttribute("tabindex", name === "bench" ? "0" : "-1");
    });
    // The walls give way to the desk, and come back with the site; the camera is measured on the new stage at once.
    if (el.stage.classList.contains("pf-on-desk") !== !!name) {
      el.stage.classList.toggle("pf-on-desk", !!name);
      remeasure();
    }
  }
  Array.prototype.forEach.call(desk.querySelectorAll(".pf-pr-body"), function (b) { b.setAttribute("tabindex", "-1"); });
  function show(key) { cardsBy[key].classList.add("pf-shown"); }
  var benchX = 0, benchTarget = 0;
  // Where a card stands is read from the layout only when the frame is painted, not between the
  // events of a jump: reading the layout there would make the browser lay out the page again and again.
  var benchCard = null, benchSnap = false;
  function current(key) {
    Object.keys(cardsBy).forEach(function (k) { cardsBy[k].classList.toggle("pf-current", k === key); });
    var c = cardsBy[key];
    if (c.parentElement === benchList) benchCard = c;
  }
  // The bench slides to its card at the pace of the replay, so a pause stops it too.
  function slideBench(dt) {
    if (benchCard && bench.clientWidth) { benchTarget = bench.clientWidth / 2 - (benchCard.offsetLeft + benchCard.offsetWidth / 2); benchCard = null; }
    if (reduced || benchSnap || Math.abs(benchTarget - benchX) < 0.5) benchX = benchTarget; else benchX += (benchTarget - benchX) * Math.min(1, dt * 5);
    benchSnap = false;
    benchList.style.transform = "translateX(" + benchX.toFixed(1) + "px)";
  }
  var afterLayout = [];
  function toLine(card, text) { afterLayout.push(function () { scrollToLine(card, text); }); }
  // Scroll a card so that a line of its diff stands a third from the top.
  function scrollToLine(card, text) {
    var rows = card.querySelectorAll(".pf-difftab tr"), box = card.querySelector(".pf-pr-body") || card;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].textContent.indexOf(text) < 0) continue;
      box.scrollTop += rows[i].getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
      return rows[i];
    }
    return null;
  }
  function markRows(card, from, to) {
    var rows = card.querySelectorAll(".pf-difftab tr"), on = false;
    Array.prototype.forEach.call(rows, function (r) {
      if (r.textContent.indexOf(from) >= 0) on = true;
      r.classList.toggle("pf-d-hi", on);
      if (on && r.textContent.indexOf(to) >= 0) on = false;
    });
  }

  // Act two, the document. The report is written: a sheet on the desk, read to the sentence of 2.4.3.
  // W5: then on to annex A, where the worksheet of 15:23:56 slides over the third observation and dissolves
  // into it: the text in the report is the same text, and the line from final.json becomes its label.
  var W5 = { scroll: [10.5, 12.5], over: [12.5, 13.5], label: 14, dissolve: [15.6, 16.8], end: 18 };
  var overlay = null;
  // The annexes are a second tab of the report. They are shown under the report itself, so the page
  // scrolls on to them instead of switching: what is on screen stays where it is.
  function openAnnex() {
    var d = reportDoc(), li = spots && spots.obsLi;
    if (!d || !li) return;
    var panel = li.closest("[role=tabpanel]");
    if (panel && panel.hidden) panel.hidden = false;
    // The components in the annex lay themselves out after it is shown: measured again each time.
    // Its top just under the edge, so the subtitle leaves the numbers under Bewijs free.
    spots.observation = topOf(d, li) + 140 - 16;
  }
  // Where the report stands at the current time, when it was not there yet as its moments passed.
  function settleReport() {
    if (t <= M.report + 0.001 || (holding && holding.id === "report")) return;
    spots = spots || measureReport();
    if (!spots) return;
    highlight(spots.sentenceNode);
    if (t < M.signed) { openAnnex(); highlight(spots.obsLi); scrollReport(spots.observation); }
    else { closeAnnex(); scrollReport(spots.signature); highlight(spots.signatureNode); }
  }
  // From the signature on, the report is a report again: the annexes go back behind their tab.
  function closeAnnex() {
    var li = spots && spots.obsLi, panel = li && li.closest("[role=tabpanel]");
    if (panel && !panel.hidden) panel.hidden = true;
  }
  // The worksheet over the item is a copy of that item, so its text falls on the same lines. Only the
  // first line differs: the line from final.json, and the numbers under Bewijs are drawn as on the worksheet.
  function buildOverlay(d, li) {
    var o = li.cloneNode(true);
    o.removeAttribute("id");
    Array.prototype.forEach.call(o.querySelectorAll("[id]"), function (n) { n.removeAttribute("id"); });
    o.setAttribute("aria-hidden", "true");
    // Out of the flow, and not counted: the items after it keep their numbers.
    o.style.cssText = "position:absolute;z-index:10;pointer-events:none;list-style:none;counter-increment:none;box-sizing:border-box;margin:0;" +
      "background:#fff;outline:2px solid #154273;outline-offset:8px;box-shadow:0 0 0 8px #fff,0 8px 28px 8px rgb(0 0 0 / 0.25);";
    var sub = o.querySelector("ul");
    while (o.firstChild && o.firstChild !== sub) o.removeChild(o.firstChild);
    var head = d.createElement("span");
    head.style.cssText = "display:inline-block;max-width:100%;white-space:nowrap;overflow:hidden;vertical-align:bottom;";
    o.insertBefore(head, sub);
    Array.prototype.forEach.call(o.querySelectorAll("code"), function (c) { c.style.boxShadow = "0 0 0 1.5px #154273"; });
    li.parentElement.appendChild(o);
    return { box: o, head: head, li: li, label: null, fit: false };
  }
  function placeOverlay(h) {
    var d = reportDoc(), li = spots && spots.obsLi;
    if (!d || !li) return;
    var shown = h < W5.over[0] ? 0 : h < W5.dissolve[0] ? ease((h - W5.over[0]) / (W5.over[1] - W5.over[0])) : 1 - ease((h - W5.dissolve[0]) / (W5.dissolve[1] - W5.dissolve[0]));
    if (overlay) overlay.box.style.display = shown > 0 ? "" : "none";
    if (!shown) return;
    // Built once the annex is open and laid out, at the width of the item.
    if (!overlay || overlay.li !== li) overlay = buildOverlay(d, li);
    var o = overlay.box;
    o.style.width = li.getBoundingClientRect().width + "px";
    var label = h >= W5.label;
    if (overlay.label !== label) {
      overlay.label = label;
      var head = overlay.head;
      head.textContent = "";
      head.style.fontFamily = label ? "" : "var(--primitives-font-family-monospace, monospace)";
      head.style.fontSize = "";
      if (label) {
        var strong = d.createElement("strong");
        strong.textContent = "Uitkomst: " + M.observation.labelNl;
        head.appendChild(strong);
        head.appendChild(d.createTextNode(", zie bevinding " + M.observation.findingId));
      } else {
        head.textContent = "verdicts/" + M.observation.criterion + "/final.json, " + clock(M.observation.written) + ', "ruling": "' + M.observation.ruling + '", "finding": "' + M.observation.findingKey + '"';
        // On one line, like the label it becomes: smaller where the column is narrow.
        if (head.scrollWidth > head.clientWidth) head.style.fontSize = (0.95 * head.clientWidth / head.scrollWidth) + "em";
      }
    }
    // Put it where the item is: measured without the slide, then moved by the difference.
    o.style.transform = "";
    var r = li.getBoundingClientRect(), q = o.getBoundingClientRect();
    o.style.left = (parseFloat(o.style.left) || 0) + r.left - q.left + "px";
    o.style.top = (parseFloat(o.style.top) || 0) + r.top - q.top + "px";
    o.style.opacity = shown.toFixed(3);
    var slide = h < W5.over[1] ? (1 - ease((h - W5.over[0]) / (W5.over[1] - W5.over[0]))) * 160 : 0;
    o.style.transform = slide ? "translateX(" + slide.toFixed(1) + "px)" : "";
  }
  cue("report", M.report, W5.end, [[0, null], [1.5, aside], [W5.end, aside]], [
    [0.1, function () { act("doc"); show("report"); current("report"); spots = measureReport(); }],
    [BOOK.report.lines[0].after, function () { line("report"); }],
    [7, function () { spots = spots || measureReport(); if (spots) highlight(spots.sentenceNode); }],
    [BOOK.report.lines[1].after, function () { line("report", 1); }],
    [BOOK.report.lines[2].after, function () { line("report", 2); }],
    [W5.scroll[0], function () { spots = spots || measureReport(); openAnnex(); }],
    [W5.dissolve[0], function () { spots = spots || measureReport(); if (spots) highlight(spots.obsLi); }],
    [W5.dissolve[1], function () { if (overlay) { overlay.box.remove(); overlay = null; } }]
  ], function (h) {
    if (!spots) spots = measureReport();
    if (!spots) return;
    if (h < 5) scrollReport(ease((h - 0.6) / 4.4) * spots.end);
    else if (h < 7) scrollReport(spots.end + (spots.sentence - spots.end) * ease((h - 5) / 2));
    else if (h < W5.scroll[0]) scrollReport(spots.sentence);
    else { openAnnex(); scrollReport(spots.sentence + (spots.observation - spots.sentence) * ease((h - W5.scroll[0]) / (W5.scroll[1] - W5.scroll[0]))); }
    if (h < W5.dissolve[1]) placeOverlay(h);
    // Also when the report came in only during the moment.
    if (h >= 7) highlight(spots.sentenceNode);
    if (h >= W5.dissolve[0]) highlight(spots.obsLi);
  }).busyUntil = W5.dissolve[1] + 0.5;
  key(M.report + 1, aside);
  // The signature: a person, by function, and the seal that is set on the signed report.
  var seal = desk.querySelector("[data-pf=seal]");
  cue("sign", M.signed, 12, [[0, null], [12, aside]], [
    [0.1, function () {
      act("doc"); show("sign"); current("sign"); deskDoc.classList.add("pf-signing"); set(seal, "");
      spots = spots || measureReport(); closeAnnex(); if (spots) { scrollReport(spots.signature); highlight(spots.signatureNode); }
    }],
    [BOOK.sign.lines[0].after, function () { line("sign"); }],
    [BOOK.sign.lines[1].after, function () { line("sign", 1); }],
    [11.5, function () { deskDoc.classList.remove("pf-signing"); set(seal, M.seal); }]
  ], function (h) { if (h > 6) set(seal, M.seal.slice(0, Math.min(64, Math.floor((h - 6) * 24)))); });
  at(M.signed + 1, function () { show("sign"); set(seal, M.seal); });
  // Act three, the repair. The decision of the owner, then the cause: the fix in the design system,
  // shown without a time on our clock, with its own date on its card.
  var decisionHere = Object.keys(BOOK).filter(function (id) { return BOOK[id].inRepair; })[0];
  var decided = decisionHere && BOOK[decisionHere].lines[0];
  // The rest of the moment waits until the decision has been said.
  var dr = decided && decided.file ? Math.max(0, 0.1 + decided.seconds + BREATH - 4) : 0;
  if (dr) BOOK.repair.lines.forEach(function (l) { l.after += dr; });
  if (decided && decided.file) voiced.push([M.decided + 0.0001, decided.file, true]);
  cue("repair", M.decided, 26 + dr, [[0, null], [26 + dr, aside]], [
    [0.1, function () { act("doc"); show("decision"); current("decision"); if (decisionHere) line(decisionHere); }],
    [4 + dr, function () { act("bench"); benchX = benchTarget = 0; current("finding"); toLine(cardsBy.ds, "this._tabOut(event)) return"); }],
    [BOOK.repair.lines[0].after, function () { line("repair", 0); }],
    [8 + dr, function () { current("ds"); toLine(cardsBy.ds, "this._tabOut(event)) return"); markRows(cardsBy.ds, "this._tabOut(event)) return", "this._tabOut(event)) return"); }],
    [BOOK.repair.lines[1].after, function () { line("repair", 1); }],
    [12.5 + dr, function () { toLine(cardsBy.ds, "private _tabOut"); markRows(cardsBy.ds, "private _tabOut", "return true;"); }],
    [20 + dr, function () { current("release"); }],
    [BOOK.repair.lines[2].after, function () { line("repair", 2); }]
  ]).voiceAt = decided && decided.file ? [0.1] : [];
  // The site takes the fix over, each step on its own time.
  R.site.forEach(function (c) {
    var id = "site" + c.number;
    cue(id, c.t, 6, [[0, null], [8, aside]], [[0.1, function () { act("bench"); current("site-" + c.number); line(id); }]]);
  });
  cue("version", R.version.t, 6, [[0, null], [6, aside]], [[0.1, function () { act("bench"); current("version"); line("version"); }]]);
  key(M.recheck.at - 120, aside);
  // Then the site comes back for the recheck: the closing piece is on the stage again.
  at(M.recheck.at - 100, function () { act(null); });

  key(10790, overview);
  at(M.recheck.at - 200, function () {
    // Two whole pages next to each other, each with its own label: the version of the audit and the repaired one.
    special("");
    [[0, "0.3.11"], [640, M.recheck.version]].forEach(function (c) {
      var chip = node("p", "pf-chip pf-chip-pair", "NeRDS " + c[1] + "\nlicht, 700 breed");
      chip.style.left = c[0] + "px";
      chip.style.bottom = "auto";
      chip.style.top = "0";
      finding.box.appendChild(chip);
    });
    drop(finding, "before");
    before = live(finding, "before", { width: 700, height: Math.floor(finding.h / 0.9), scale: 0.9, scheme: "light" });
    after = live(finding, "after", { width: 700, height: Math.floor(finding.h / 0.9), scale: 0.9, x: 640, version: M.recheck.version, scheme: "light" });
  });
  var pairShot = function () { return on(finding, [0, 0, W, 1000]); };
  var afterShot = function () { return on(finding, [640, 0, 630, 1000]); };
  key(M.recheck.at - 30, pairShot);
  cue("recheck", M.recheck.at, 15, [[0, null], [1.5, afterShot], [12, afterShot], [14, pairShot], [15, pairShot]],
    [[BOOK.recheck.lines[0].after, function () { line("recheck"); }],
      [0.2, function () { tabsFor("after", M.recheck.stops, tabTimes(M.recheck.stops, 1.5, 2.4), "nameting"); }],
      [BOOK.recheck.lines[1].after, function () { line("recheck", 1); }]]).busyUntil = tabsEnd(M.recheck.stops, 2.4);
  key(end, pairShot);


  events.sort(function (a, b) { return a[0] - b[0]; });
  keys.sort(function (a, b) { return a[0] - b[0]; });
  // Lines only in the holds where the line is the moment: the close-up of a contrast, the Tabs of 2.4.3,
  // the measurements that carry the finding, and the Tabs after the report.
  var lineMoments = [zoomAt, M.judge.at, W1, M.check.at, W3, M.finding.at, M.recheck.at];
  holds.forEach(function (h) { h.lines = h.lines || lineMoments.some(function (x) { return Math.abs(h.t - x) < 0.01; }); });
  holds.sort(function (a, b) { return a.t - b.t; });

  // ---------- the panel ----------

  // The points a visitor can jump to: the steps of the run, and the moments the clock holds for in between.
  var points = [
    ["Inleiding", 0], ["Pagina's vinden", Math.max(inventory.from, introEnd)], ["Steekproef", sample.from], ["Verkennen", explore.from], ["Recepten naspelen", checks[0].from], ["Meten", collect.from],
    ["Contrast", contrast.from], ["Toestanden", states.from], ["Poort", gates[0].from], ["Rondgang", firstOf.rondgang],
    ["Beoordelen", firstOf.beoordelaar], ["Controleren", firstOf.controleur], ["Laatste ronde", firstOf["laatste ronde"]],
    ["Rapport", M.report, "human-doc"], ["Mens tekent", M.signed, "human"], ["Mens besluit", M.decided, "human"], ["Herstel", R.site[0].t], ["Nameting", M.recheck.at],
    ["Tot slot", closeAt]
  ].map(function (c) { return { name: c[0], t: c[1], human: c[2] === "human", step: true, moment: { "Inleiding": "intro1", "Tot slot": "closing" }[c[0]] }; }).concat([
    { name: "Contrast dichtbij", t: BOOK.zoom.at, moment: "zoom" },
    { name: "VoiceOver", t: BOOK.voiceover.at, moment: "voiceover" },
    { name: "2.4.3", t: BOOK.judge.at, moment: "judge" }
  ]).concat(MORE).concat(slides.slice(1).map(function (sl, i) {
    return { name: sl.querySelector("h2").textContent, t: (i + 1) * SLIDE, moment: sl.getAttribute("data-slide"), small: true };
  })).concat(outroSlides.map(function (sl, i) {
    return { name: sl.querySelector("h2").textContent, t: closeAt + SLIDE * (i + 1), moment: sl.getAttribute("data-slide"), small: true };
  })).concat([{ name: "Elk criterium een oordeel", t: evaluated, small: true }]).sort(function (a, b) { return a.t - b.t; });
  points.forEach(function (pt) { if (pt.moment) pt.hold = holds.filter(function (h) { return Math.abs(h.t - pt.t - 0.0001) < 1e-6; })[0]; });
  var stepsOnly = points.filter(function (pt) { return pt.step; });

  // The 55 criteria of WCAG 2.2 A and AA. 4.1.1 is only in WCAG 2.1: the report keeps it apart, the panel leaves it out.
  var cells = D.criteria.filter(function (c) { return c.id !== "4.1.1"; }).map(function (c) {
    var li = document.createElement("li");
    li.innerHTML = "<span></span><span aria-hidden='true'></span>";
    li.firstChild.textContent = c.id;
    el.criteria.appendChild(li);
    return { c: c, li: li, mark: li.lastChild, label: "" };
  });
  var solvedAt = {};
  M.repairs.forEach(function (r) { if (r.outcome === "opgelost") solvedAt[r.criterion] = r.to; });
  var MARK = { passed: "✓", failed: "✕", inapplicable: "–" };
  var WORD = { passed: "voldoet", failed: "voldoet niet", inapplicable: "niet van toepassing" };
  // Which point is current: a moment while its hold runs, otherwise the step the clock is in.
  function currentPoint() {
    var h = holding !== null ? holds[holding] : null;
    // A moment is current while its hold runs, and when a jump has just landed on its start.
    for (var i = 0; i < points.length; i++) if (points[i].hold && (points[i].hold === h || Math.abs(t - points[i].t) < 1e-6)) return points[i];
    var cur = stepsOnly[0];
    stepsOnly.forEach(function (pt) { if (t >= pt.t) cur = pt; });
    return cur;
  }
  // In a row of steps that scrolls, the current step is scrolled into view, without moving the page.
  function inView(li) {
    var row = ui.steps;
    if (li.hidden || row.scrollWidth <= row.clientWidth + 1) return;
    var l = li.offsetLeft - row.offsetLeft, r = l + li.offsetWidth;
    if (l < row.scrollLeft) row.scrollLeft = l;
    else if (r > row.scrollLeft + row.clientWidth) row.scrollLeft = r - row.clientWidth;
  }
  function paintPanel(t) {
    set(el.clock, clock(t));
    var cur = currentPoint();
    ui.points.forEach(function (u, i) {
      var pt = points[i];
      u.li.classList.toggle("pf-done", t >= pt.t);
      var on = pt === cur;
      if (on !== u.button.hasAttribute("aria-current")) {
        if (on) { u.button.setAttribute("aria-current", "step"); inView(u.li); } else u.button.removeAttribute("aria-current");
      }
      // The bar along the steps: full for what is past, filling for the step the clock is in.
      var k = stepsOnly.indexOf(pt), fill = 0;
      if (k >= 0) {
        var to = k + 1 < stepsOnly.length ? stepsOnly[k + 1].t : end;
        fill = t >= to ? 1 : t <= pt.t ? 0 : (t - pt.t) / (to - pt.t);
      } else fill = pt === cur ? Math.min(1, held / pt.hold.d) : t > pt.t + 0.001 ? 1 : 0;
      var f = fill.toFixed(3);
      if (u.fill !== f) { u.fill = f; u.li.style.setProperty("--pf-fill", f); }
    });
    cells.forEach(function (x) {
      var now = null, first = false, flip = false;
      [x.c.judge, x.c.check, x.c.finish].filter(Boolean).forEach(function (r, i) { if (t >= r[0]) { if (now && now !== r[1]) flip = true; now = r[1]; first = i === 0; } });
      var solved = solvedAt[x.c.id] != null && t >= solvedAt[x.c.id];
      var cls = now ? "pf-" + now + (first ? " pf-first" : "") + (flip ? " pf-flip" : "") + (solved ? " pf-solved" : "") : "";
      if (holding !== null && [].concat(holds[holding].crit).indexOf(x.c.id) >= 0) cls += " pf-spot";
      if (x.li.className !== cls) x.li.className = cls;
      set(x.mark, solved ? "✓" : now ? MARK[now] : "");
      var label = x.c.id + " " + x.c.title + ": " + (now ? WORD[now] : "nog niet beoordeeld") + (solved ? ", opgelost bij de nameting" : "");
      if (x.label !== label) { x.label = label; x.li.setAttribute("aria-label", label); }
    });
  }

  // ---------- tempo ----------

  // The director sets the tempo alone: it slows down where one thing should be seen and races through
  // the waiting. The visitor sees it at the clock, as a number and on a meter, but does not set it.
  // On a narrow screen there is less to look at at once: it goes at half the tempo.
  var narrowScreen = window.matchMedia && window.matchMedia("(max-width: 1000px)").matches;
  var BASE = narrowScreen ? 20 : 40;
  var lr = Math.log10(BASE); // the tempo now, as a power of ten; it ramps at a fixed rate, it never jumps
  var RAMP = 2.5;            // powers of ten per second
  var MAXLR = Math.log10(BASE * 400);
  function target(t) { return holding !== null ? 1 : BASE * factor(t); }
  // Seconds on screen from a to b at the tempo of the zones, without the ramp.
  function natural(a, b) {
    var cuts = [a, b];
    zones.forEach(function (z) { [z.from, z.to].forEach(function (x) { if (x > a && x < b) cuts.push(x); }); });
    cuts.sort(function (x, y) { return x - y; });
    var sum = 0;
    for (var i = 1; i < cuts.length; i++) if (cuts[i] > cuts[i - 1]) sum += (cuts[i] - cuts[i - 1]) / (BASE * factor((cuts[i] + cuts[i - 1]) / 2));
    return sum;
  }
  function showTempo() {
    var still = player.mode !== "playing";
    set(el.rate, still ? "stil" : holding !== null ? "vertraagd" : "×" + num(Math.round(Math.pow(10, lr))));
    var w = still ? 0 : Math.min(1, Math.max(0.04, lr / MAXLR));
    var f = (Math.round(w * 50) / 50).toFixed(2);
    if (ui.meter.dataset.f !== f) { ui.meter.dataset.f = f; ui.meter.style.setProperty("--pf-tempo", f); }
  }

  // ---------- going forward ----------

  var t = 0, fired = 0, holding = null, held = 0, done = {};
  function fire(upto) {
    while (fired < events.length && events[fired][0] <= upto) { events[fired][1](); fired++; }
  }
  function nextHold() {
    for (var i = 0; i < holds.length; i++) if (!done[i] && holds[i].t > t - 1e-6) return i;
    return -1;
  }
  function frameCam() {
    if (holding !== null) {
      var h = holds[holding];
      return along(h.path.map(function (p) { return [p[0], p[1] === null ? h.from : p[1]]; }), held);
    }
    return along(keys, t);
  }
  function enter(k) {
    fire(holds[k].t);
    t = holds[k].t;
    holds[k].from = along(keys, t);
    holding = k;
    held = 0;
    scheduled = [];
    spokenLog.push([played, 0, "[" + (holds[k].id || "hold") + " " + holds[k].d.toFixed(1) + "]", t]);
  }
  // One frame of playing. stop: a run time not to pass (for checks).
  function advance(dt, stop) {
    var goal = Math.log10(target(t));
    lr += Math.max(-RAMP * dt, Math.min(RAMP * dt, goal - lr));
    played += dt;
    if (holding !== null) {
      var h = holds[holding], was = held;
      held = Math.min(h.d, held + dt * squeeze(h, dt));
      // A line is never cut off by the next: while the voice speaks, and a breath after, the moment
      // stops just before its next spoken line.
      if (busy()) { var cap = nextVoiced(h, was); if (cap <= held) held = Math.max(was, cap - 1e-6); }
      if (h.tick) h.tick(held);
      h.actions.concat(scheduled).forEach(function (a) { if (a[0] > was && a[0] <= held) a[1](); });
      if (held >= h.d) { done[holding] = true; holding = null; scheduled = []; }
      return;
    }
    var next = t + dt * Math.pow(10, lr);
    // With the voice, the next spoken line starts a breath after the last one ends: the clock of the run
    // speeds up or slows down in between, keeping the shape of the tempo, so time in the run is never a
    // reason for silence. A line that ended without the next in sight makes it hurry.
    var wait = null;
    if (voice.active()) for (var i = 0; i < voiced.length; i++) if (voiced[i][0] > t) { wait = voiced[i][0]; break; }
    if (wait !== null) {
      if (played >= speakUntil && hurryUntil === null) hurryUntil = played + HURRY;
      var left = Math.max(dt, played < speakUntil ? speakUntil - played : hurryUntil - played);
      var rate = target(t) * natural(t, wait) / Math.max(dt, left);
      next = Math.max(t, Math.min(wait, t + dt * rate));
      lr += (Math.log10(Math.max(1, rate)) - lr) * Math.min(1, dt * 6);
      var g = gateLog[saidLast] || (gateLog[saidLast] = { s: 0, still: 0, run: 0, longest: 0, silent: 0, from: t, to: t });
      g.s += dt; g.to = next; gating = g;
      if (played >= speakUntil) g.silent += dt;
    }
    if (busy() && wait !== null) next = Math.max(t, Math.min(next, wait - 1e-6));
    if (stop != null) next = Math.min(next, stop);
    var k = nextHold();
    if (k >= 0 && holds[k].t <= next) { enter(k); return; }
    if (next >= end) next = end;
    var before = fired;
    fire(next);
    if (gating) {
      // Still: nothing happened and the camera did not move a pixel.
      var a0 = along(keys, t), a1 = along(keys, next);
      var moved = fired > before || Math.abs(a1.s / a0.s - 1) > 1e-3 || Math.hypot(a1.x - a0.x, a1.y - a0.y) * a1.s > 0.5;
      if (moved) gating.run = 0;
      else { gating.still += dt; gating.run += dt; gating.longest = Math.max(gating.longest, gating.run); }
      gating = null;
    }
    t = next;
  }
  // The voice still speaks, or the breath after it has not passed: on the end the sound itself reports.
  function busy() { return voice.active() && played < voiceEnd + BREATH; }
  // The first point in a moment after held where a line is spoken.
  function nextVoiced(h, from) {
    var b = h.id ? BOOK[h.id] : null, x = Infinity;
    if (b) b.lines.forEach(function (l) { if (l.file && l.after > from + 1e-6) x = Math.min(x, l.after); });
    (h.voiceAt || []).forEach(function (v) { if (v > from + 1e-6) x = Math.min(x, v); });
    return x;
  }
  // How much faster than the clock of playing a moment runs now: 1 while the voice speaks, more where it
  // is silent, so the next line or the end of the moment comes soon. Never faster than one step per BEAT.
  function squeeze(h, dt) {
    if (!voice.active() || played < voiceEnd || !h.id) return 1;
    var b = BOOK[h.id], next = h.d, target = GAP, steps = 0, reads = false;
    // A line not recorded yet keeps its reading time with the voice on, and the picture does not hurry to it.
    b.lines.forEach(function (l) {
      if (!l.file && held >= l.after - 1e-6 && held < l.after + reading(l.text)) reads = true;
      if (l.after > held + 1e-6 && l.after < next) { next = l.after; target = QUIET; }
    });
    if (reads) return 1;
    (h.voiceAt || []).forEach(function (x) { if (x > held + 1e-6 && x < next) { next = x; target = QUIET; } });
    if (next - held < 1e-6) return 1;
    var beats = h.beats || h.actions.map(function (a) { return a[0]; }).concat(h.path.map(function (k) { return k[0]; }));
    beats.concat(scheduled.map(function (a) { return a[0]; })).forEach(function (x) { if (x > held && x < next - 1e-6) steps++; });
    var left = Math.max(target - (played - voiceEnd), steps * BEAT, dt);
    return Math.max(1, (next - held) / left);
  }
  // A whole hold at once, its actions in their order, as playing would run them.
  function runHold(k) {
    var h = holds[k];
    for (;;) {
      var next = Infinity;
      h.actions.concat(scheduled).forEach(function (a) { if (a[0] > held && a[0] < next) next = a[0]; });
      if (next > h.d) break;
      var was = held;
      held = next;
      if (h.tick) h.tick(held);
      h.actions.concat(scheduled).forEach(function (a) { if (a[0] > was && a[0] <= held) a[1](); });
    }
    held = h.d;
    if (h.tick) h.tick(held);
    done[k] = true;
    holding = null;
    scheduled = [];
  }
  // Run forward to a time without animation: every event, every hold on the way, as if played.
  function land(to) {
    to = Math.min(to, end);
    landingTo = to;
    for (;;) {
      var k = nextHold();
      if (k >= 0 && holds[k].t <= to) { enter(k); runHold(k); continue; }
      fire(to);
      t = Math.max(t, to);
      break;
    }
    played += 60;
    // The line that begins on the very point landed on starts again from its first words, with the voice.
    if (cued) caption(cued, false);
    expire();
    lastTile.L = lastTile.R = played;
    landingTo = null;
    benchSnap = true;
    slideBench(0);
    lr = Math.log10(target(t));
    paint();
  }
  function paint() {
    var area = textarea();
    if (area) {
      var n = 0;
      if (t > recipeHold.t && t < lastCheck.from) n = typed.length;
      if (t >= replayAt + 6) n = Math.min(typed.length, Math.floor((t - replayAt - 6) * 12));
      if (n && area.value !== typed.slice(0, n)) area.value = typed.slice(0, n);
    }
    expire();
    flush();
    while (afterLayout.length) afterLayout.shift()();
    paintPanel(t);
    showTempo();
    cam = frameCam();
    apply(cam);
    solo();
    uncover();
    introPaint();
    drawLines();
    subTick(played);
  }
  // At the end the report can be read: a link in the panel, and every criterion links to its place in it.
  var finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    ui.read.href = REPORT;
    ui.read.hidden = false;
    cells.forEach(function (x) {
      var a = node("a", null, x.c.id);
      a.href = REPORT + "#sc-" + x.c.id;
      x.li.replaceChild(a, x.li.firstChild);
    });
  }
  // A still for someone who asks for less motion: the moment itself, as its hold shows it in the middle.
  function still(pt) {
    var k = pt.hold ? holds.indexOf(pt.hold) : -1;
    if (k < 0) return;
    enter(k);
    runHold(k);
    holding = k;
    var path = pt.hold.path;
    held = path.length > 2 ? path[path.length - 2][0] : pt.hold.d;
    paint();
  }

  voiced.sort(function (a, b) { return a[0] - b[0]; });
  if (voice.active()) holds.forEach(fitToVoice);
  layout();
  capacity(el.left);
  capacity(el.right);
  pages.forEach(function (e) { e.box.setAttribute("inert", ""); });
  apply(along(keys, 0));
  var resized = 0;
  // The stage is what is left above the panel. Whatever changes its size (the window, a font that
  // loads late, a component that upgrades), the camera is measured again on the real stage.
  function remeasure() {
    size = null; geo = null; el.left.cols = el.right.cols = 0; layout(); apply((cam = frameCam()));
    if (el.left.clientWidth) trim("L");
    if (el.right.clientWidth) trim("R");
  }
  var observer = new ResizeObserver(function () { clearTimeout(resized); resized = setTimeout(remeasure, 60); });
  observer.observe(el.view);
  // A wall gets lower when the text around it takes another line: it drops its oldest rows at once,
  // so the newest tile stays in view.
  var walls = new ResizeObserver(function (list) {
    list.forEach(function (x) { var side = x.target === el.left ? "L" : "R"; x.target.cols = 0; if (x.target.clientWidth) trim(side); });
  });
  walls.observe(el.left);
  walls.observe(el.right);
  // A copy that is still loading after a jump: playing waits for it, a few seconds at most.
  var since = performance.now();
  function loading() {
    if (performance.now() - since > 4000) return false;
    var busy = report && !report.ready;
    pages.forEach(function (e) { Object.keys(e.frames).forEach(function (k) { if (!e.frames[k].ready) busy = true; }); });
    return busy;
  }

  return {
    points: points, end: end,
    images: function () { return Array.prototype.slice.call(el.world.querySelectorAll("img")); },
    land: land, still: still, advance: advance, finish: finish, paint: paint, loading: loading,
    step: function (dt, stop) { advance(dt, stop); slideBench(dt); paint(); return t >= end && holding === null; },
    time: function () { return t; },
    holding: function () { return holding; },
    // The line of the point a jump landed on is said when playing starts.
    startVoice: function () { if (cued) { speak(cued); cued = null; } },
    voiceFailed: function () { speakUntil = 0; voiceEnd = 0; },
    // The sound started: it ends this many seconds from now, which may be later than the script says.
    heard: function (left) { voiceEnd = Math.max(voiceEnd, played + left); speakUntil = Math.max(speakUntil, voiceEnd + GAP); },
    upcoming: upcoming,
    destroy: function () { observer.disconnect(); walls.disconnect(); clearTimeout(resized); },
    // For checks: what is on screen now, as data.
    snapshot: function () {
      function wall(list) { return Array.prototype.map.call(list.children, function (li) { return li.spec ? li.spec.seq + ":" + (li.spec.say || li.spec.text || li.spec.k) : "s"; }); }
      return {
        t: t, clock: clock(t), say: el.say.textContent, marks: el.world.querySelectorAll(".pf-m:not(.pf-m-agent)").length, counts: [el.countL.textContent, el.countR.textContent],
        criteria: cells.map(function (x) { return x.li.className + x.mark.textContent; }).join("|"),
        // pf-busy is the flash of under a second on a page an agent touches: it goes on the clock of the screen, not of the run.
        modes: pages.map(function (e) { return e.mode + "/" + e.tag.textContent + "/" + e.box.className.replace(" pf-busy", "").replace(" pf-out", ""); }).join("|"),
        frames: pages.map(function (e) { return Object.keys(e.frames).sort().join(","); }).join("|"),
        cam: { x: +cam.x.toFixed(2), y: +cam.y.toFixed(2), s: +cam.s.toFixed(5) },
        left: wall(el.left), right: wall(el.right), sheet: obSheet.className + "/" + [obTray, obField.evidence].map(function (list) { return Array.prototype.map.call(list.children, function (c) { return c.textContent + (c.className.indexOf("pf-lit") >= 0 ? "*" : ""); }).join(","); }).join("/") + "/" + obField.observed.textContent.length, desk: desk.className + "/" + (desk.getAttribute("data-act") || "") + "/" +
          Object.keys(cardsBy).filter(function (k) { return cardsBy[k].className.indexOf("pf-current") >= 0; }).join(",")
      };
    },
    state: function () { return { t: t, clock: clock(t), holding: holding, lines: drawn, rate: Math.pow(10, lr), live: liveCount, cam: cam, view: viewSize() }; },
    holdTimes: function () { return holds.map(function (h) { return h.t; }); },
    // For checks: per moment its length, what the lines need, until when the picture moves, and the dead time after.
    gateLog: function () { return gateLog; },
    spokenLog: function () { return spokenLog; },
    holdInfo: function () {
      return holds.map(function (h) {
        var b = h.id && BOOK[h.id], need = 0, moving = 0, end = h.d - 0.05;
        if (b) b.lines.forEach(function (l) { need = Math.max(need, l.after + (l.file ? l.seconds + BREATH : reading(l.text))); });
        h.actions.forEach(function (a) { if (a[0] < end) moving = Math.max(moving, a[0] + 0.3); });
        h.path.forEach(function (k) { if (k[0] < h.d - 0.45) moving = Math.max(moving, k[0]); });
        moving = Math.max(moving, h.busyUntil || 0);
        return [h.t, h.d, h.id || "", need, moving, !!h.tick];
      });
    },
    lineDebug: lineDebug,
    fits: function () {
      var targets = { "recept knop": [home, buttonBox()], "recept venster": [home, sheetBox], "inzoomen": [zoomPage, M.contrast.box, DETAIL], "menu 2.4.3": [finding, [0, 0, 700, 620]], "voor en na": [finding, [0, 0, W, 1000]] };
      var v = viewSize(), out = {};
      Object.keys(targets).forEach(function (k) {
        var x = targets[k], e = x[0], b = x[1], c = on(e, b, x[2]);
        var l = v.w / 2 + (e.x + b[0] - c.x) * c.s, r = l + b[2] * c.s, tp = v.h / 2 + (e.y + b[1] - c.y) * c.s, bt = tp + b[3] * c.s;
        out[k] = { scale: +c.s.toFixed(2), inside: l >= 0 && r <= v.w && tp >= 0 && bt <= v.h, room: Math.round(Math.min(l, v.w - r, tp, v.h - bt)) };
      });
      return { view: v, targets: out };
    }
  };
  }

  // ---------- the player: play, pause, jump ----------

  var run = Replay();
  var points = run.points;
  // The steps in the panel are buttons: each jumps to the start of its step or moment.
  points.forEach(function (pt, i) {
    var li = document.createElement("li");
    if (pt.moment && !pt.step) li.className = "pf-moment";
    // The small moments are reached with Previous and Next; the row of steps keeps the large ones.
    if (pt.small) li.hidden = true;
    if (pt.human) li.classList.add("pf-human");
    var b = document.createElement("button");
    b.type = "button";
    b.className = "pf-point";
    var time = document.createElement("span");
    time.className = "pf-point-time";
    time.textContent = clock(pt.t).slice(0, 5);
    var name = document.createElement("span");
    name.className = "pf-point-name";
    name.textContent = pt.name;
    name.setAttribute("data-name", pt.name);
    b.appendChild(time);
    b.appendChild(document.createTextNode(" "));
    b.appendChild(name);
    b.addEventListener("click", function () { jump(i); });
    li.appendChild(b);
    ui.steps.appendChild(li);
    ui.points.push({ li: li, button: b, fill: null });
  });
  // One row: as many columns as there are visible steps.
  ui.steps.style.setProperty("--pf-n", ui.points.filter(function (u) { return !u.li.hidden; }).length);

  var frameId = 0, last = 0, fps = { frames: 0, since: 0, last: 0 }, loadWait = false;
  function button(text, icon) { ui.toggle.setAttribute("text", text); ui.toggle.setAttribute("start-icon", icon); }
  function tick(now) {
    if (player.mode !== "playing") return;
    var dt = Math.min(now - last, 100) / 1000;
    last = now;
    fps.frames++;
    if (now - fps.since > 1000) { fps.last = Math.round((fps.frames * 1000) / (now - fps.since)); fps.frames = 0; fps.since = now; }
    // While a copy of the site still loads, the picture waits, and the voice with it.
    if (run.loading()) {
      if (!loadWait) { loadWait = true; voice.pause(); }
      run.paint(); frameId = requestAnimationFrame(tick); return;
    }
    if (loadWait) { loadWait = false; voice.resume(); }
    if (run.step(dt)) { player.mode = "ended"; button("Opnieuw", "arrow-clockwise"); run.finish(); run.paint(); return; }
    frameId = requestAnimationFrame(tick);
  }
  function play() {
    if (player.mode === "ended") { jump(0, true); return; }
    player.mode = "playing";
    // Within the click: the browser lets the voice speak from here on.
    voice.unlock();
    voice.resume();
    run.startVoice();
    button("Pauzeer", "pause");
    last = performance.now();
    cancelAnimationFrame(frameId);
    frameId = requestAnimationFrame(tick);
  }
  // In a tab in the background the picture stops, so the voice holds as well and goes on together with it.
  document.addEventListener("visibilitychange", function () {
    if (player.mode !== "playing") return;
    if (document.hidden) voice.pause();
    else { if (!loadWait) voice.resume(); last = performance.now(); }
  });
  function pause() {
    player.mode = "paused";
    loadWait = false;
    voice.pause();
    cancelAnimationFrame(frameId);
    button("Verder", "play");
    run.paint();
  }
  // A jump builds the stage anew and runs forward to the point, without animation. It lands on the
  // start of a step or a moment, never halfway through a movement: there a sentence of the voice will begin.
  // The stage built anew, run forward to a time without animation. The voice stops: the line of the new time comes when playing starts.
  function build(to) {
    cancelAnimationFrame(frameId);
    voice.stop();
    run.destroy();
    part("stage").replaceWith(pristine.cloneNode(true));
    ui.criteria.textContent = "";
    ui.read.hidden = true;
    ui.site.classList.remove("pf-now");
    say("");
    var b0 = performance.now();
    run = Replay();
    D.lastBuild = performance.now() - b0;
    run.land(to);
    voice.preload(run.upcoming());
  }
  function jump(i, autoplay) {
    i = Math.max(0, Math.min(points.length - 1, i));
    var playing = autoplay || player.mode === "playing";
    build(points[i].t);
    if (reduced) run.still(run.points[i]);
    // The live region says the name of the step, and nothing else.
    set(ui.announce, "");
    setTimeout(function () { set(ui.announce, points[i].name); }, 60);
    landed = { i: i, at: performance.now() };
    if (reduced) { player.mode = "paused"; return; }
    if (playing) play();
    else { player.mode = "paused"; button(i === 0 ? "Speel af" : "Verder", "play"); run.paint(); }
  }
  // Back goes to the start of the current point, or to the one before if that is where the clock is.
  function currentIndex() {
    var now = run.time(), k = 0;
    points.forEach(function (pt, i) { if (now >= pt.t) k = i; });
    return k;
  }
  var landed = { i: -1, at: 0 };
  function back() {
    var k = currentIndex();
    var fresh = landed.i === k && performance.now() - landed.at < 1500;
    jump(!fresh && (run.time() > points[k].t + 0.001 || run.holding() !== null) ? k : k - 1);
  }
  function forward() { jump(currentIndex() + 1); }
  ui.back.addEventListener("click", back);
  ui.next.addEventListener("click", forward);
  ui.again.addEventListener("click", function () { jump(0, !reduced); });
  if (!reduced) {
    ui.outroAgain.hidden = false;
    ui.outroAgain.addEventListener("click", function () { jump(0, true); ui.toggle.focus(); });
  }
  // Skip the introduction: straight to the first step of the run, playing.
  ui.skip.addEventListener("click", function () {
    var k = points.findIndex(function (pt) { return pt.name === "Pagina's vinden"; });
    jump(k, !reduced);
    ui.toggle.focus();
  });
  // Left and right arrows go to the point before and after, when the focus is on the steps or the buttons.
  // No keys without focus on these controls, and no single letters.
  function arrows(ev) {
    if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight" || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    ev.preventDefault();
    var onStep = ev.target.closest && ev.target.closest(".pf-point");
    if (ev.key === "ArrowLeft") back(); else forward();
    if (!onStep) return;
    for (var k = landed.i; k >= 0; k--) if (!points[k].small) { ui.points[k].button.focus(); break; }
  }
  ui.steps.addEventListener("keydown", arrows);
  part("controls").addEventListener("keydown", function (ev) { if (ev.target !== ui.read) arrows(ev); });

  // The stage built anew where it is now, for a voice that comes or goes: a moment that was holding
  // starts again from its beginning, with or without the voice.
  function rebuildHere() {
    var k = run.holding(), to = k !== null ? run.holdTimes()[k] - 0.0002 : run.time();
    var playing = player.mode === "playing";
    build(to);
    if (playing) play(); else run.paint();
  }
  function setVoice(on) {
    voice.on = on;
    store("loep-proef-stem", on ? "aan" : "uit");
    if (ui.voiceButton.selected !== on) ui.voiceButton.selected = on;
    if (voice.lines) rebuildHere();
  }
  ui.voiceButton.selected = voice.on;
  ui.subToggle.selected = sub.on;
  ui.subToggle.addEventListener("change", function () {
    sub.on = !!ui.subToggle.selected;
    store("loep-proef-ondertitel", sub.on ? "aan" : "uit");
    ui.say.classList.toggle("pf-on", sub.on && !!sub.text);
  });
  ui.voiceButton.addEventListener("change", function () { setVoice(!!ui.voiceButton.selected); });
  // The script of the voice: which fragment goes with which line, and how long it is. Without it, or
  // with less motion asked for, there is no voice and no button for it.
  // A plain script (stem/draaiboek.js), not a fetch: on Toon the page has no origin to fetch from.
  var book = window.loepVoiceBook;
  if (!reduced && Ctx && book && book.lines) {
    var lines = {};
    book.lines.forEach(function (l) { if (l.file) (lines[l.id] = lines[l.id] || [])[l.line] = { file: l.hash ? l.file + "?v=" + l.hash : l.file, seconds: l.seconds, spoken: l.spoken, subs: l.subs }; });
    voice.lines = lines;
    ui.voiceButton.hidden = false;
    if (voice.on) rebuildHere();
  }

  // Play waits until every screenshot is decoded, so the stack never shows holes.
  run.paint();
  Promise.all(run.images().map(function (img) { return img.decode ? img.decode().catch(function () {}) : Promise.resolve(); })).then(function () {
    [ui.back, ui.next, ui.again].forEach(function (b) { b.removeAttribute("disabled"); });
    if (reduced) {
      // Still: no playing. The steps and moments show their own still; it starts at the end.
      ui.toggle.classList.add("pf-gone");
      jump(points.length - 1);
      // Said at the top of the close, which scrolls: a subtitle over it would cover its text.
      part("outroNote").textContent = "Je systeem vraagt om minder beweging, dus dit speelt niet af. Kies een stap voor een stilstaand beeld; je ziet nu het slot.";
      part("outroNote").hidden = false;
    } else {
      ui.toggle.removeAttribute("disabled");
      ui.toggle.addEventListener("click", function () { if (player.mode === "playing") pause(); else play(); });
    }
  });

  // For screenshots and checks.
  D.seek = function (to) {
    cancelAnimationFrame(frameId);
    run.destroy();
    part("stage").replaceWith(pristine.cloneNode(true));
    ui.criteria.textContent = "";
    ui.site.classList.remove("pf-now");
    run = Replay();
    run.land(to);
    if (player.mode === "playing") { last = performance.now(); frameId = requestAnimationFrame(tick); }
    return clock(run.time());
  };
  D.jump = function (i) { var t0 = performance.now(); jump(i); return performance.now() - t0; };
  D.points = function () { return points.map(function (pt) { return { name: pt.name, t: pt.t }; }); };
  // Play to a run time in frames of 1/60 s, holds included, and stop there: for the check that playing and jumping agree.
  // For checks: how long the whole replay takes on screen, played from the start without a voice, in seconds.
  // The length on screen, played from the start; with marks (run times) it also says when each was passed.
  D.duration = function (marks) {
    jump(0);
    cancelAnimationFrame(frameId);
    var n = 0, end = run.end, passed = (marks || []).map(function () { return null; });
    player.mode = "measuring";
    while ((run.time() < end || run.holding() !== null) && n < 2e6) {
      run.advance(1 / 60);
      n++;
      (marks || []).forEach(function (m, i) { if (passed[i] === null && run.time() >= m) passed[i] = n / 60; });
    }
    player.mode = "paused";
    return marks ? { total: n / 60, passed: passed } : n / 60;
  };
  // For checks: played from the start with the voice, every silence longer than a second between two fragments.
  D.silences = function (min) {
    var total = D.duration();
    var log = run.spokenLog(), out = [];
    if (min === 0) return log.map(function (x) { return [Math.round(x[0] * 10) / 10, x[1], x[2], clock(x[3])]; });
    log = log.filter(function (x) { return x[1]; });
    for (var i = 1; i < log.length; i++) {
      var gap = log[i][0] - (log[i - 1][0] + log[i - 1][1]);
      if (gap > (min || 1)) out.push({ s: Math.round(gap * 10) / 10, after: log[i - 1][2], next: log[i][2], at: clock(log[i - 1][3]) });
    }
    return { total: total, spoken: log.length, gaps: out };
  };
  D.voiceState = function () {
    var c = voice.ctx, speaking = !!(voice.node && c && c.state === "running");
    return { ctx: c ? c.state : "none", on: voice.active(), src: voice.node ? voice.current.replace(/^.*\//, "") : "", paused: !speaking, time: speaking ? Math.round((c.currentTime - voice.started) * 10) / 10 : 0, mode: player.mode, clock: clock(run.time()) };
  };
  // Fragments the next line cut off before their end: must stay empty.
  D.voiceLog = function () { return voice.log.slice(); };
  D.voice = function (on) { setVoice(on); return voice.active(); };
  D.playTo = function (to) {
    cancelAnimationFrame(frameId);
    player.mode = "playing";
    var n = 0;
    while ((run.time() < to || run.holding() !== null) && n++ < 2e6) { run.advance(1 / 60, to); if (n % 20 === 0) run.paint(); }
    player.mode = "paused";
    run.paint();
    return clock(run.time());
  };
  D.snapshot = function () { return run.snapshot(); };
  D.fits = function () { return run.fits(); };
  D.holdTimes = function () { return run.holdTimes(); };
  D.holdInfo = function () { return run.holdInfo(); };
  D.gateLog = function () { return run.gateLog(); };
  D.run = function () { return run; };
  D.lineDebug = function () { return run.lineDebug(); };
  D.play = function () { if (player.mode !== "playing") play(); };
  D.pause = function () { if (player.mode === "playing") pause(); };
  D.state = function () { var st = run.state(); st.mode = player.mode; st.fps = fps.last; return st; };
})();
