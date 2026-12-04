/*
 * Two small additions to the landing page. Without this script the page reads the same.
 *
 * 1. Mark in the list next to the sentence which station of the thread is in view: the
 *    link of the station in the middle of the window gets aria-current, which loep.css
 *    shows as a bar and bold text.
 * 2. Show the play button on the checker's screenshot, and play once on a click: the
 *    marks of the three Tabs appear one after the other. Nothing moves by itself, and
 *    with reduced motion the button stays hidden, because the end state is already there.
 * 3. Play back the audit of 29 October on a click: the clock, who is at work, the
 *    figures and the 56 criteria, from data/onderzoek.js, which site-replay.py wrote
 *    from the run. The page shows the end state until then. Nothing slides or fades,
 *    only text and borders change, so the button is there with reduced motion too.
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


  // The run from 12:58 until the report at 15:59 plays in this many seconds.
  var REPLAY_SECONDS = 50;
  // A turned verdict stays marked for this many seconds of playback.
  var FLIP_SECONDS = 3;
  // Without a command for this long, the line shows the step a script is running.
  var QUIET = 90;

  var OUTCOME = { passed: "voldoet", failed: "voldoet niet", inapplicable: "niet van toepassing" };
  var MARK = { passed: "✓", failed: "✕", inapplicable: "–" };
  var KIND = {
    verkenner: ["verkenner", "verkenners"],
    rondgang: ["agent op rondgang", "agents op rondgang"],
    beoordelaar: ["beoordelaar", "beoordelaars"],
    controleur: ["controleur", "controleurs"],
    afmaakronde: ["agent in de laatste ronde", "agents in de laatste ronde"]
  };
  var STEP = {
    inventory: "vindt de pagina's",
    sample: "kiest de pagina's",
    explore: "zet de verkenning klaar",
    "check-site": "speelt de recepten na",
    collect: "meet de pagina's",
    contrast: "meet het contrast",
    states: "meet menu's en vensters",
    documents: "zoekt documenten",
    gate: "controleert het bewijs",
    tasks: "zet de opdrachten klaar",
    evaluate: "schrijft het rapport"
  };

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
      clock: part("clock"), phase: part("phase"), script: part("script"), agent: part("agent"),
      mens: part("mens"), pages: part("pages"), obs: part("obs"), contrast: part("contrast"),
      verdicts: part("verdicts"), now: part("now"), shot: part("shot"), live: part("live")
    };
    var endState = {};
    Object.keys(el).forEach(function (key) {
      if (el[key] && key !== "live") endState[key] = el[key].textContent;
    });
    var cells = {};
    Array.prototype.forEach.call(root.querySelectorAll("[data-criterion]"), function (cell) {
      cells[cell.getAttribute("data-criterion")] = {
        el: cell, cls: cell.className, mark: cell.querySelector(".lp-cell-mark"),
        state: cell.querySelector(".lp-cell-state"), html: cell.innerHTML
      };
    });

    var data = null;
    var mode = "idle"; // idle, playing, paused, ended
    var at = 0;        // seconds since the start of the run
    var last = 0;      // performance.now() of the previous frame
    var frame = 0;
    var next = 0;      // index of the next command to count
    var passed = 0;    // run time at the command before next
    var phase = "";
    var rate = 1;
    var byCriterion = {};

    function clock(seconds) {
      var parts = data.t0.split(":");
      var total = +parts[0] * 3600 + +parts[1] * 60 + +parts[2] + Math.floor(seconds);
      var h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60);
      return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m;
    }

    function number(n) {
      return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    }

    function set(node, text) {
      if (node && node.textContent !== text) node.textContent = text;
    }

    function load(done) {
      if (window.loepReplay) return done();
      var script = document.createElement("script");
      script.src = "data/onderzoek.js";
      script.onload = done;
      document.head.appendChild(script);
    }

    function prepare() {
      data = window.loepReplay;
      rate = data.report / REPLAY_SECONDS;
      data.criteria.forEach(function (c) {
        ["judge", "check", "finish"].forEach(function (key) {
          if (c[key]) byCriterion[c[key].session] = c;
        });
      });
    }

    // Where a criterion stands at a moment: its outcome so far, whether an agent works on it,
    // whether the outcome still waits for its check, and when it last turned.
    function standing(c, t) {
      var s = { outcome: null, busy: false, first: false, turned: null };
      var rounds = [c.judge, c.check, c.finish].filter(Boolean);
      rounds.forEach(function (round, i) {
        if (t >= round.from && t < round.at) s.busy = true;
        if (t >= round.at) {
          if (s.outcome && s.outcome !== round.outcome) s.turned = round.at;
          s.outcome = round.outcome;
          s.first = i === 0;
        }
      });
      return s;
    }

    function paintCell(c, t) {
      var cell = cells[c.id];
      if (!cell) return;
      var s = standing(c, t);
      var cls = "lp-cell";
      var state = "nog niet beoordeeld";
      if (s.outcome) {
        cls += " lp-cell-" + s.outcome;
        state = s.first ? "eerste oordeel " + OUTCOME[s.outcome] : OUTCOME[s.outcome];
      } else {
        cls += " lp-cell-wait";
      }
      if (s.busy) {
        cls += " lp-cell-busy";
        state = (s.outcome ? "wordt gecontroleerd, " : "wordt beoordeeld") + (s.outcome ? state : "");
      }
      if (s.first) cls += " lp-cell-first";
      if (s.turned !== null) cls += " lp-cell-flip";
      if (s.turned !== null && t < s.turned + FLIP_SECONDS * rate) cls += " lp-cell-now";
      if (cell.el.className !== cls) cell.el.className = cls;
      set(cell.mark, s.busy && !s.outcome ? "…" : s.outcome ? MARK[s.outcome] : "");
      set(cell.state, state);
    }

    function describe(session) {
      var c = byCriterion[session.id];
      var label = KIND[session.kind][0];
      if (c) return label.charAt(0).toUpperCase() + label.slice(1) + " van " + c.id + " " + c.title;
      if (session.kind === "rondgang") return "Agent op rondgang langs " + session.id.slice(2).replace(/-/g, " ");
      return label.charAt(0).toUpperCase() + label.slice(1);
    }

    function paint() {
      var t = at;
      var signed = t >= data.signed;
      var shown = signed ? data.report : Math.min(t, data.report);
      while (next < data.obs.t.length && passed + data.obs.t[next] <= shown) {
        passed += data.obs.t[next];
        next += 1;
      }
      set(el.clock, clock(signed ? data.signed : shown));

      var name = signed ? "Getekend" : data.phases.filter(function (p) { return p.from <= shown; }).pop().name;
      if (name !== phase) {
        phase = name;
        set(el.live, name === "Getekend" ? "Getekend om " + clock(data.signed) : "Fase " + name + ", " + clock(shown));
      }
      set(el.phase, name);

      var steps = data.steps.filter(function (s) { return s.from <= shown && shown <= s.to && s.to > s.from; });
      var step = steps[steps.length - 1];
      setActive(el.script, !!step && !signed);
      set(el.script, step && !signed ? STEP[step.command] || step.command : signed || shown >= data.report ? "klaar" : "wacht");

      var working = {};
      var count = 0;
      data.sessions.forEach(function (s) {
        if (s.from <= shown && shown <= s.to) {
          working[s.kind] = (working[s.kind] || 0) + 1;
          count += 1;
        }
      });
      var inReview = shown >= data.gateReview.from && shown < data.gateReview.to;
      var words = Object.keys(working).map(function (kind) {
        var n = working[kind];
        return n + " " + KIND[kind][n === 1 ? 0 : 1];
      });
      if (inReview) words.push("1 agent bekijkt de beelden");
      setActive(el.agent, (count > 0 || inReview) && !signed);
      set(el.agent, words.length && !signed ? words.join(", ") : shown >= data.report || signed ? "klaar" : "wacht");
      setActive(el.mens, signed);
      set(el.mens, signed ? "heeft getekend" : shown >= data.report ? "leest het rapport" : "wacht op het rapport");

      set(el.pages, shown >= data.pagesFound.at ? String(data.pagesFound.n) : "0");
      set(el.obs, number(next));
      set(el.contrast, shown >= data.contrast.at ? number(data.contrast.n) : "0");
      var checked = data.criteria.filter(function (c) { return shown >= (c.finish || c.check).at; }).length;
      set(el.verdicts, checked + " van " + data.criteria.length);

      var turning = null;
      data.criteria.forEach(function (c) {
        paintCell(c, shown);
        var s = standing(c, shown);
        if (s.turned !== null && shown < s.turned + FLIP_SECONDS * rate) turning = c;
      });

      var text = "";
      var page = -1;
      if (signed) {
        text = "Een mens leest het rapport en tekent, om " + clock(data.signed) + ".";
      } else if (shown >= data.report) {
        text = "Het rapport staat klaar, om " + clock(data.report) + ". Tekenen gebeurt pas na het lezen.";
      } else if (turning) {
        var s = standing(turning, shown);
        text = turning.id + " " + turning.title + " draait om: eerst " + OUTCOME[turning.judge.outcome] + ", nu " + OUTCOME[s.outcome] + ".";
      } else if (next > 0 && shown - passed < QUIET) {
        var i = next - 1;
        var session = data.sessions[data.obs.s[i]];
        text = describe(session) + ": " + data.commands[data.obs.c[i]];
        page = data.obs.p[i];
        if (page >= 0) text += ", op " + data.pages[page].title;
      } else if (step) {
        text = "Script audit " + step.command + ": " + (STEP[step.command] || step.command) + ".";
      } else {
        text = "Wacht op de volgende stap.";
      }
      set(el.now, text);
      if (page >= 0) {
        var src = data.pages[page].img;
        if (el.shot.getAttribute("src") !== src) el.shot.setAttribute("src", src);
        el.shot.hidden = false;
      } else {
        el.shot.hidden = true;
      }
    }

    function setActive(node, on) {
      var item = node && node.closest("li");
      if (item) item.classList.toggle("lp-active", on);
    }

    function button(node, text, icon) {
      node.setAttribute("text", text);
      node.setAttribute("start-icon", icon);
    }

    function tick(now) {
      if (mode !== "playing") return;
      var step = Math.min(now - last, 100) / 1000;
      last = now;
      var before = at;
      at += step * rate;
      // The evening between the report and the signature is skipped: a pause, then 19:41.
      if (before < data.report && at >= data.report) at = data.report;
      else if (before >= data.report && at < data.signed) {
        if (at >= data.report + 2 * rate) at = data.signed;
      }
      paint();
      if (at >= data.signed) return finish();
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
      at = 0;
      next = 0;
      passed = 0;
      phase = "";
    }

    function finish() {
      mode = "ended";
      button(toggle, "Speel opnieuw af", "arrow-clockwise");
      if (document.activeElement === again) toggle.focus();
      again.hidden = true;
      // Back to the page as it reads without this script, links and words included.
      Object.keys(endState).forEach(function (key) {
        set(el[key], endState[key]);
      });
      Object.keys(cells).forEach(function (id) {
        var cell = cells[id];
        cell.el.className = cell.cls;
        cell.el.innerHTML = cell.html;
        cell.mark = cell.el.querySelector(".lp-cell-mark");
        cell.state = cell.el.querySelector(".lp-cell-state");
      });
      ["script", "agent"].forEach(function (key) { setActive(el[key], false); });
      setActive(el.mens, true);
      el.shot.hidden = true;
    }

    toggle.addEventListener("click", function () {
      if (mode === "playing") return pause();
      load(function () {
        if (!data) prepare();
        play();
      });
    });
    again.addEventListener("click", function () {
      window.cancelAnimationFrame(frame);
      restart();
      play();
    });
    setActive(el.mens, true);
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
