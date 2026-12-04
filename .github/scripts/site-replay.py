# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=11"]
# ///
"""Pull the timeline of one audit out of a sealed run, for the replay on the landing page.

The landing page plays back the audit of our own site of 29 October: the steps
of loep, every command an agent gave, every verdict, the signature. Everything
comes from the run, with the times it has, and nothing is smoothed: what the run
records in the same second happens in the same second. Pages were found and
measured in one step each, without a time per page, so the replay shows them
as one step too.

The field of the replay has one cell per mechanical measurement: every result
of the rule engines, every Tab stop, every contrast measurement, every state and
every command of an agent, in the order of the files, on a fixed raster of 300
columns. The run has a time per command of an agent but not per measurement of a
script, so those fill evenly within the real window of their step.

The script writes site/data/onderzoek.js, a small picture per page, the end state
of each band of the field as a picture for a page without a script, and the parts
of site/index.html between <!-- replay:... --> markers: the field, the grid of
criteria, five measurements up close, the counts per step and the timeline, so
the page reads the same without its script. --check builds both again from the committed data
and fails when the page differs, or when a value is missing.

onderzoek.js is JSON behind one assignment, window.loepReplay = {...}; the page
adds it as a classic script on the first click, because a shielded site on Toon
refuses fetch.

The run may be packed (gepakt.loep). The archive is only read, never changed.

Usage:
  uv run .github/scripts/site-replay.py <run-dir> <site-dir>   # write JSON, pictures and page, then check
  uv run .github/scripts/site-replay.py --check <site-dir>     # check the page against the committed JSON
"""

import html
import importlib.util
import io
import json
import re
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).parent
sys.dont_write_bytecode = True  # importing site-thread.py must not leave a cache next to it
spec = importlib.util.spec_from_file_location("site_thread", HERE / "site-thread.py")
thread = importlib.util.module_from_spec(spec)
spec.loader.exec_module(thread)
Run, local, number = thread.Run, thread.local, thread.number

REPORT = "voorbeeld/nerds/2026-10-29/"
DATA = "data/onderzoek.js"
PREFIX = "window.loepReplay = "
THUMB_BOX = (0, 96, 1280, 896)  # below the logo bar, one screen high
THUMB_SIZE = (240, 150)
KINDS = {"verken": "verkenner", "r": "rondgang", "b": "beoordelaar", "v": "controleur", "a": "afmaakronde"}
PRINCIPLES = {"Waarneembaar": "1", "Bedienbaar": "2", "Begrijpelijk": "3", "Robuust": "4"}
OUTCOME = {"passed": "voldoet", "failed": "voldoet niet", "inapplicable": "niet van toepassing"}
MARK = {"passed": "✓", "failed": "✕", "inapplicable": "–"}
PHASES = [("Vinden", "inventory"), ("Meten", "collect"), ("Oordelen", "tasks"), ("Tekenen", "evaluate")]


def names(run: Run, prefix: str) -> list[str]:
    found = {n for n in (run.index or {}) if n.startswith(prefix)}
    base = run.root / prefix
    if base.is_dir():
        found |= {str(p.relative_to(run.root)) for p in base.rglob("*") if p.is_file()}
    return sorted(found)


def seconds(stamp: str, t0: datetime) -> int:
    return round((local(stamp) - t0).total_seconds())


def extract(run: Run, site: Path) -> dict:
    steps = run.json("manifest.json")["steps"]
    t0 = local(steps[0]["startedAt"])
    sec = lambda stamp: seconds(stamp, t0)

    out_steps = [
        {"command": s["command"], "from": sec(s["startedAt"]), "to": sec(s["at"]), **{k: s[k] for k in ("pages", "measurements", "atOnce", "criteria", "walks", "verifiers", "finishers", "defects", "stage", "items", "replays") if k in s}}
        for s in steps
    ]
    phases = []
    for name, command in PHASES:
        first = next(s for s in out_steps if s["command"] == command)
        phases.append({"name": name, "from": first["from"]})

    # Pages: titles in the order of the sample, and a small picture of each.
    inventory = run.json("inventory.json")
    by_url = {p["url"].split("#")[0]: p for p in inventory["pages"]}
    sample = run.json("sample.json")["items"]
    pages = []
    (site / "img" / "onderzoek").mkdir(parents=True, exist_ok=True)
    for i, item in enumerate(sample):
        slug = item["slug"]
        title = re.sub(r"\s+-\s+NeRDS.*$", "", item["title"]).strip()
        image = Image.open(io.BytesIO(run.read(f"pages/{slug}/screenshot-light.png"))).convert("RGB")
        thumb = image.crop(THUMB_BOX).resize(THUMB_SIZE, Image.LANCZOS)
        name = f"p{i + 1:02d}.webp"
        thumb.save(site / "img" / "onderzoek" / name, "WEBP", quality=70, method=6)
        pages.append({"title": title, "slug": slug, "img": f"img/onderzoek/{name}"})
    page_index = {p["slug"]: i for i, p in enumerate(pages)}

    # Every command an agent gave, in time order.
    raw = []
    for n in names(run, "observations/"):
        if not n.endswith(".json"):
            continue
        o = run.json(n)
        if "time" not in o:  # the closing note of a session has no command
            continue
        url = (o.get("page") or {}).get("url", "").split("#")[0]
        slug = by_url[url]["slug"] if url in by_url else None
        raw.append((o["time"], o["session"], o["command"], page_index.get(slug, -1), o["id"]))
    raw.sort()
    sessions, commands = [], []
    session_index, command_index = {}, {}
    for _, s, c, _, _ in raw:
        if s not in session_index:
            session_index[s] = len(sessions)
            sessions.append({"id": s, "kind": KINDS[s.split("-")[0]], "from": None, "to": None, "n": 0})
        if c not in command_index:
            command_index[c] = len(commands)
            commands.append(c)
    obs = {"t": [], "s": [], "c": [], "p": []}
    last = 0
    for t, s, c, p, _ in raw:
        at = sec(t)
        obs["t"].append(at - last)
        last = at
        obs["s"].append(session_index[s])
        obs["c"].append(command_index[c])
        obs["p"].append(p)
        session = sessions[session_index[s]]
        session["from"] = at if session["from"] is None else session["from"]
        session["to"] = at
        session["n"] += 1

    # The verdicts: first verdict, check, and for three criteria a finishing round.
    evaluation = run.json("evaluation.json")
    criteria = []
    for c in evaluation["criteria"]:
        cid = c["id"]
        entry = {"id": cid, "title": c["titleNl"], "principle": PRINCIPLES[c["principle"]], "final": c["outcome"]}
        for key, file in (("judge", "oordeel"), ("check", "final"), ("finish", "afmaak")):
            if f"verdicts/{cid}/{file}.json" not in names(run, f"verdicts/{cid}/"):
                continue
            verdict = run.json(f"verdicts/{cid}/{file}.json")
            stamp = run.json(f"verdicts/{cid}/{file}.stamp.json")
            prefix = {"judge": "b-", "check": "v-", "finish": "a-"}[key]
            session = next(k.rsplit("-", 1)[0] for k in sorted(stamp["observations"]) if k.startswith(prefix)) if any(k.startswith(prefix) for k in stamp["observations"]) else None
            start = sessions[session_index[session]]["from"] if session in session_index else None
            entry[key] = {"session": session, "from": start, "at": sec(stamp["stampedAt"]), "outcome": verdict["outcome"]}
        last_outcome = (entry.get("finish") or entry["check"])["outcome"]
        if last_outcome != entry["final"]:
            sys.exit(f"{cid}: the last verdict ({last_outcome}) is not the outcome in the report ({entry['final']})")
        criteria.append(entry)
    criteria.sort(key=lambda e: [int(x) for x in e["id"].split(".")])

    signature = run.json("signed/signature.json")
    field = measurements(run, sample, out_steps, [r[4] for r in raw], site)
    contrast = next(s for s in out_steps if s["command"] == "contrast")
    found = next(s for s in out_steps if s["command"] == "inventory")
    report = [s for s in out_steps if s["command"] == "evaluate"][1]  # the second evaluate wrote the report that was signed
    gates = [s for s in out_steps if s["command"] == "gate"]
    return {
        "date": t0.strftime("%Y-%m-%d"),
        "t0": t0.strftime("%H:%M:%S"),
        "steps": out_steps,
        "phases": phases,
        "gateReview": {"from": gates[0]["to"], "to": gates[1]["from"]},
        "pagesFound": {"at": found["to"], "n": len(pages)},
        "contrast": {"at": contrast["to"], "n": contrast["measurements"]},
        "report": report["to"],
        "signed": sec(signature["signedAt"]),
        "signedBy": signature["role"],
        "pages": pages,
        "commands": commands,
        "sessions": sessions,
        "obs": obs,
        "criteria": criteria,
        "seal": signature["sealSha256"],
        "stamps": stamps(run),
        "thread": {k: json.loads((site / "data" / "bevinding.json").read_text())[k]["tab"] for k in ("judge", "check")},
        **field,
    }


# ---------- The field: every mechanical measurement as one cell ----------

COLS = 300  # a fixed raster: the same cell always lands in the same place
PITCH, CELL = 7, 6
GLYPH = {"passed": "F", "failed": "T", "cantTell": "O", "inapplicable": "D", "exempt": "D", "duidelijk": "F", "kandidaat": "O", "tekstlink": "D"}
# Colours of the design system tokens, as the browser computes them, for the pictures shown without a script.
TOKENS = {
    "light": {"base": (1, 0, 0), "tint": (0.974, 0.004, 257.4), "F": (0.348, 0.02, 257.4), "T": (0.513, 0.177, 29.5), "O": (0.387, 0.097, 253.4), "D": (0.491, 0.032, 257.4), "A": (0.322, 0.127, 308.6)},
    "dark": {"base": (0.261, 0.015, 257.4), "tint": (0.234, 0.013, 257.4), "F": (0.898, 0.011, 257.4), "T": (0.696, 0.156, 29.5), "O": (0.678, 0.097, 253.4), "D": (0.719, 0.026, 257.4), "A": (0.651, 0.127, 308.6)},
}


def measurements(run: Run, sample: list, steps: list, observation_ids: list, site: Path) -> dict:
    step = lambda command: next(s for s in steps if s["command"] == command)
    collect, contrast_step, states_step = step("collect"), step("contrast"), step("states")
    titles = {i["slug"]: re.sub(r"\s+-\s+NeRDS.*$", "", i["title"]).strip() for i in sample}

    engines, engine_segments, engine_moment = [], [], None
    in_scope = {c["id"] for c in run.json("evaluation.json")["criteria"]}
    for item in sample:
        n = 0
        for scheme in ("light", "dark"):
            for result in run.json(f"pages/{item['slug']}/engines-{scheme}.json")["results"]:
                if engine_moment is None and result["outcome"] == "failed" and set(result["criteria"]) & in_scope:
                    engine_moment = {"cell": len(engines), "page": titles[item["slug"]], "scheme": scheme, **{k: result[k] for k in ("engine", "rule", "criteria", "nodeCount")}, "message": result["nodes"][0]["message"], "target": result["nodes"][0]["target"]}
                engines.append(GLYPH[result["outcome"]])
                n += 1
        engine_segments.append(n)

    focus, focus_segments = [], []
    for item in sample:
        n = sum(1 for name in names(run, f"pages/{item['slug']}/probes/") if re.fullmatch(rf"pages/{re.escape(item['slug'])}/probes/focus(-dark|-narrow)?/[^/]+\.png", name))
        focus += ["F"] * n
        focus_segments.append(n)

    contrast, contrast_segments, contrast_moment = [], [], None
    blocks = run.json("contrast.json")
    lowest = min((m["ratio"], b["slug"], m["text"]) for b in blocks if b["scheme"] == "light" and "width" not in b for m in b["measurements"] if m["outcome"] == "passed")
    for block in blocks:
        n = 0
        for m in block["measurements"]:
            if contrast_moment is None and block["scheme"] == "light" and "width" not in block and (m["ratio"], block["slug"], m["text"]) == lowest:
                contrast_moment = {"cell": len(contrast), "page": titles[block["slug"]], "slug": block["slug"], "scheme": block["scheme"], "width": 1280, **{k: m[k] for k in ("text", "tag", "foreground", "background", "ratio", "required", "box", "fontSizePx")}}
            contrast.append(GLYPH[m["outcome"]])
            n += 1
        for kind in ("controls", "graphics"):
            for m in block[kind]:
                contrast.append(GLYPH[m["outcome"]])
                n += 1
        contrast_segments.append(n)
    text_count = sum(len(b["measurements"]) for b in blocks)

    states, state_segments = [], []
    for value in run.json("states.json").values():
        if isinstance(value, list) and value:
            states += ["F"] * len(value)
            state_segments.append(len(value))

    agents = ["F"] * len(observation_ids)
    judge_tab, check_tab = observation_ids.index("b-243-0046"), observation_ids.index("v-243-0043")

    # The checker's screenshot, cut around the measured text, for the contrast moment.
    m = contrast_moment
    image = Image.open(io.BytesIO(run.read(f"pages/{m['slug']}/screenshot-light.png"))).convert("RGB")
    x, y, w, h = (m["box"][k] for k in ("x", "y", "width", "height"))
    pad_x, pad_y = 140, 48
    crop = (max(0, x - pad_x), max(0, y - pad_y), min(image.width, x + w + pad_x), min(image.height, y + h + pad_y))
    detail = image.crop(crop)
    detail = detail.resize((detail.width * 2, detail.height * 2), Image.LANCZOS)
    detail.save(site / "img" / "onderzoek" / "contrast-detail.webp", "WEBP", quality=85, method=6)
    m["crop"] = {"img": "img/onderzoek/contrast-detail.webp", "width": detail.width, "height": detail.height, "mark": [round((x - crop[0]) / (crop[2] - crop[0]) * 100, 2), round((y - crop[1]) / (crop[3] - crop[1]) * 100, 2), round(w / (crop[2] - crop[0]) * 100, 2), round(h / (crop[3] - crop[1]) * 100, 2)]}

    band = lambda id, name, unit, what, cells, segments, window: {"id": id, "name": name, "unit": unit, "what": what, "cells": "".join(cells), "segments": segments, "from": window["from"] if window else None, "to": window["to"] if window else None}
    bands = [
        band("engines", "Regel-engines", "uitkomsten", "axe-core en alfa, licht en donker", engines, engine_segments, collect),
        band("focus", "Tab-stops", "focusbeelden", "elke Tab-stop vastgelegd, licht, donker en smal", focus, focus_segments, collect),
        band("contrast", "Contrast", "metingen", f"{number(text_count)} teksten, de rest bedieningselementen en beelden, licht en donker, 1280 en 320 breed", contrast, contrast_segments, contrast_step),
        band("states", "Toestanden", "metingen", "menu's, vensters, hover en pijltjestoetsen", states, state_segments, states_step),
        band("agents", "Agents", "commando's", "elk commando van een agent, op de eigen tijd", agents, [len(agents)], None),
    ]
    return {
        "bands": bands,
        "contrastText": {"n": text_count, "outcomes": dict(Counter(m["outcome"] for b in blocks for m in b["measurements"]))},
        "moments": {"engine": engine_moment, "contrast": contrast_moment, "judgeTab": judge_tab, "checkTab": check_tab},
    }


def stamps(run: Run) -> dict:
    return {name: len(run.json(f"{name}.stamp.json").get("pages", {})) for name in ("contrast", "states")}


def oklch(l: float, c: float, h: float) -> tuple:
    """An oklch colour as 8-bit sRGB."""
    import math

    a, b = c * math.cos(math.radians(h)), c * math.sin(math.radians(h))
    l_, m_, s_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3, (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, (l - 0.0894841775 * a - 1.2914855480 * b) ** 3
    rgb = (4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_, -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_, -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_)
    gamma = lambda v: 12.92 * v if v <= 0.0031308 else 1.055 * v ** (1 / 2.4) - 0.055
    return tuple(round(min(1, max(0, gamma(v))) * 255) for v in rgb)


def rows(band: dict) -> int:
    return -(-len(band["cells"]) // COLS)


def render(band: dict, scheme: str) -> Image.Image:
    """The end state of a band, cell for cell as loep.js draws it."""
    colours = {k: oklch(*v) for k, v in TOKENS[scheme].items()}
    image = Image.new("RGB", (COLS * PITCH - 1, rows(band) * PITCH - 1), colours["base"])
    draw = ImageDraw.Draw(image)

    def rect(x, y, w, h, colour):
        draw.rectangle((x, y, x + w - 1, y + h - 1), fill=colour)

    index = 0
    bounds = []
    for segment, n in enumerate(band["segments"]):
        bounds.append((index, index + n, segment))
        index += n
    for start, end, seg in bounds:
        for i in range(start, end):
            x, y = (i % COLS) * PITCH, (i // COLS) * PITCH
            if seg % 2:
                rect(x, y, PITCH, PITCH, colours["tint"])
            glyph = band["cells"][i]
            colour = colours["A"] if band["id"] == "agents" else colours[glyph]
            if glyph == "F":
                rect(x, y, CELL, CELL, colour)
            elif glyph == "T":
                for r in range(CELL):
                    rect(x, y + r, r + 1, 1, colour)
            elif glyph == "O":
                rect(x, y, CELL, 1, colour)
                rect(x, y + CELL - 1, CELL, 1, colour)
                rect(x, y, 1, CELL, colour)
                rect(x + CELL - 1, y, 1, CELL, colour)
            else:
                rect(x + 2, y + 2, 2, 2, colour)
    return image



def clock(data: dict, at: int) -> str:
    h, m, s = (int(x) for x in data["t0"].split(":"))
    total = h * 3600 + m * 60 + s + at
    return f"{total // 3600:02d}:{total % 3600 // 60:02d}"


def strip(data: dict) -> str:
    """The pages that went in: a small picture of each, in the order of the sample."""
    items = "".join(f'<li><img src="{p["img"]}" alt="" width="240" height="150" loading="lazy"></li>' for p in data["pages"])
    return f'<ol class="lp-machine-pages" aria-hidden="true">{items}</ol>'


def grid(data: dict) -> str:
    """The 56 criteria in their end state, as the page shows them without its script."""
    labels = {"1": "Waarneembaar", "2": "Bedienbaar", "3": "Begrijpelijk", "4": "Robuust"}
    lines = []
    for principle, label in labels.items():
        lines.append(f'<div class="lp-grid-group"><p class="lp-grid-label">{principle}. {label}</p><ol class="lp-grid" aria-label="{label}">')
        for c in (c for c in data["criteria"] if c["principle"] == principle):
            outcome = c["final"]
            flipped = c["judge"]["outcome"] != outcome
            title = html.escape(c["title"])
            note = f", eerst {OUTCOME[c['judge']['outcome']]}" if flipped else ""
            cls = f"lp-cell lp-cell-{outcome}" + (" lp-cell-flip" if flipped else "")
            lines.append(
                f'<li><a class="{cls}" href="{REPORT}#sc-{c["id"]}" data-criterion="{c["id"]}">'
                f'<span class="lp-cell-id">{c["id"]}</span><span class="lp-cell-mark" aria-hidden="true">{MARK[outcome]}</span>'
                f'<span class="lp-hidden">{title}: <span class="lp-cell-state">{OUTCOME[outcome]}{note}</span></span></a></li>'
            )
        lines.append("</ol></div>")
    return "\n".join(lines)


def table(data: dict) -> str:
    """The timeline as rows: who did what, and when."""
    step = {s["command"]: s for s in data["steps"]}
    steps = data["steps"]
    sessions = data["sessions"]
    first = lambda kind: min(s["from"] for s in sessions if s["kind"] == kind)
    count = lambda kind: sum(1 for s in sessions if s["kind"] == kind)
    checks = [s for s in steps if s["command"] == "check-site"]
    c243 = next(c for c in data["criteria"] if c["id"] == "2.4.3")
    flips = [c for c in data["criteria"] if c["judge"]["outcome"] != c["final"]]
    judged = sum(1 for c in data["criteria"] if "judge" in c)
    rows = [
        (step["inventory"]["from"], "Script", f"Vindt alle {data['pagesFound']['n']} pagina's van de site."),
        (first("verkenner"), "Agent", f"Verkent de site en schrijft recepten voor menu's en vensters, in {next(s['n'] for s in sessions if s['kind'] == 'verkenner')} commando's."),
        (checks[0]["from"], "Script", f"Speelt de recepten na, {len(checks)} keer, tot alles klopt."),
        (step["collect"]["from"], "Script", f"Meet {step['collect']['pages']} pagina's met regel-engines, toetsenbord en zoom."),
        (step["contrast"]["from"], "Script", f"Meet het contrast, {number(data['contrast']['n'])} keer."),
        (data["gateReview"]["from"], "Agent", "Bekijkt de beelden, zodat de poort het bewijs vrijgeeft."),
        (first("rondgang"), "Agent", f"Loopt {count('rondgang')} paginatypes rond."),
        (first("beoordelaar"), "Agent", f"Beoordeelt {judged} criteria, elk in een eigen sessie."),
        (c243["judge"]["at"], "Agent", "Eerste oordeel over 2.4.3 Focus volgorde: voldoet."),
        (first("controleur"), "Agent", "Een tweede agent controleert elk oordeel op een verse pagina."),
        (c243["check"]["at"], "Agent", "De controle draait 2.4.3 om: voldoet niet."),
    ]
    for c in flips:
        if c["id"] != "2.4.3":
            rows.append((c["finish"]["at"], "Agent", f"Een laatste ronde draait {c['id']} {html.escape(c['title'])} om: {OUTCOME[c['final']]}."))
    rows += [
        (data["report"], "Script", "Het rapport staat klaar, met het zegel."),
        (data["signed"], "Mens", "Leest het rapport en tekent."),
    ]
    rows.sort(key=lambda r: r[0])
    body = "\n".join(
        f'<nldd-table-row><nldd-cell><nldd-text size="sm"><p><time datetime="{data["date"]}T{clock(data, at)}+01:00">{clock(data, at)}</time></p></nldd-text></nldd-cell><nldd-cell><nldd-text size="sm"><p>{who}</p></nldd-text></nldd-cell><nldd-cell row-header><nldd-text size="sm"><p>{what}</p></nldd-text></nldd-cell></nldd-table-row>'
        for at, who, what in rows
    )
    return (
        '<nldd-table accessible-label="Het onderzoek van 29 oktober, stap voor stap" columns="4.5rem 5rem 1fr" sm-columns="3.5rem 4rem minmax(0, 1fr)" background="base">\n'
        '<nldd-table-row slot="header"><nldd-cell><nldd-text size="sm"><p>Tijd</p></nldd-text></nldd-cell><nldd-cell><nldd-text size="sm"><p>Wie</p></nldd-text></nldd-cell><nldd-cell><nldd-text size="sm"><p>Wat</p></nldd-text></nldd-cell></nldd-table-row>\n'
        f"{body}\n</nldd-table>"
    )


def ratio(value: float) -> str:
    return f"{value:g}".replace(".", ",")


def field(data: dict) -> str:
    """The bands of the field, each with a picture of its end state for a page without a script."""
    out = []
    for band in data["bands"]:
        n = len(band["cells"])
        w, h = COLS * PITCH - 1, rows(band) * PITCH - 1
        img = f"img/onderzoek/veld-{band['id']}"
        out.append(
            f'<div class="lp-band" data-band="{band["id"]}">'
            f'<div class="lp-band-label"><p class="lp-band-name">{band["name"]}</p>'
            f'<p class="lp-band-count"><span class="lp-band-n" data-count>{number(n)}</span> {band["unit"]}</p>'
            f'<p class="lp-band-what">{band["what"]}</p></div>'
            f'<div class="lp-band-field"><canvas width="{w}" height="{h}" aria-hidden="true">'
            f'<picture><source srcset="{img}-dark.png" media="(prefers-color-scheme: dark)"><img src="{img}-light.png" alt="" width="{w}" height="{h}"></picture>'
            f'</canvas><span class="lp-band-ring" hidden></span></div></div>'
        )
    return "\n".join(out)


def moments(data: dict) -> str:
    """Five measurements up close: the cards the replay stops at, here as a list."""
    e, c = data["moments"]["engine"], data["moments"]["contrast"]
    j, k = data["thread"]["judge"], data["thread"]["check"]
    c243 = next(x for x in data["criteria"] if x["id"] == "2.4.3")
    final = {x["id"]: x["final"] for x in data["criteria"]}
    scheme = {"light": "licht", "dark": "donker"}
    stops = lambda tab: ", dan ".join("buiten de pagina" if s is None else s for s in tab["stops"])
    crit = " en ".join(e["criteria"])
    in_scope = [x for x in e["criteria"] if x in final]
    m = c["crop"]["mark"]
    cards = [
        ("engine", "engines", e["cell"], "Regel-engine", f"Eén regel, {e['nodeCount']} elementen",
         '<p class="lp-moment-big"><span class="lp-moment-glyph lp-glyph-T" aria-hidden="true"></span>voldoet niet</p>',
         [("Engine en regel", f"<code>{e['engine']} {e['rule']}</code>"), ("Criterium", crit), ("Pagina", f"{html.escape(e['page'])}, {scheme[e['scheme']]}"),
          ("Melding", html.escape(e["message"])), ("Eerste element", f"<code>{html.escape(e['target'])}</code>")],
         f"Een regel-engine meldt, maar oordeelt niet. Over {in_scope[0]} zegt het rapport: {OUTCOME[final[in_scope[0]]]}.", ""),
        ("contrast", "contrast", c["cell"], "Contrast", "Eén tekst, precies op de grens",
         f'<p class="lp-moment-big"><span class="lp-swatch" style="background:{c["foreground"]}"></span><span class="lp-swatch" style="background:{c["background"]}"></span>{ratio(c["ratio"])} : 1</p>',
         [("Eis", f"{ratio(c['required'])} : 1"), ("Tekst", f"{html.escape(c['text'])}, <code>{c['tag']}</code>, {ratio(c['fontSizePx'])} pixels"), ("Kleuren", f"<code>{c['foreground']}</code> op <code>{c['background']}</code>"),
          ("Pagina", f"{html.escape(c['page'])}, {scheme[c['scheme']]}, {c['width']} breed")],
         "Dit is de laagste verhouding die voldoet, van alle teksten op 1280 breed in het lichte schema.",
         (f'<figure class="lp-moment-shot"><span class="lp-moment-frame"><img src="{c["crop"]["img"]}" alt="Uitsnede van de pagina met de tekst {html.escape(c["text"])}" width="{c["crop"]["width"]}" height="{c["crop"]["height"]}" loading="lazy">'
          f'<span class="lp-moment-mark" style="left:{m[0]}%;top:{m[1]}%;width:{m[2]}%;height:{m[3]}%"></span></span></figure>')),
        ("judge", "agents", data["moments"]["judgeTab"], "Beoordelaar van 2.4.3", "Eén keer Tab",
         f'<p class="lp-moment-big"><code>{j["command"]}</code></p>',
         [("Om", j["at"]), ("Venster", f"{j['viewport']['width']} pixels breed"), ("Vanaf", j["from"]), ("Focus daarna", stops(j))],
         f"Om {clock(data, c243['judge']['at'])} stempelt de beoordelaar 2.4.3: {OUTCOME[c243['judge']['outcome']]}.", ""),
        ("check", "agents", data["moments"]["checkTab"], "Controleur van 2.4.3", "Drie keer Tab, en het oordeel draait om",
         f'<p class="lp-moment-big"><code>{k["command"]}</code></p>',
         [("Om", k["at"]), ("Venster", f"{k['viewport']['width']} pixels breed"), ("Vanaf", k["from"]), ("Focus daarna", stops(k))],
         f"Om {clock(data, c243['check']['at'])} stempelt de controleur 2.4.3: {OUTCOME[c243['check']['outcome']]}. Het eerste oordeel was {OUTCOME[c243['judge']['outcome']]}.",
         '<figure class="lp-moment-shot"><img src="img/focus-controleur.webp" alt="De bovenkant van de pagina met het open menu Meer opties" width="700" height="300" loading="lazy"></figure>'),
        ("seal", None, None, "Rapport en handtekening", "Het zegel",
         f'<p class="lp-moment-big lp-moment-hash"><code>{data["seal"]}</code></p>',
         [("Rapport", f"klaar om {clock(data, data['report'])}"), ("Getekend", f"om {clock(data, data['signed'])}, door een {html.escape(data['signedBy'])}"),
          ("Stempels", f"contrast en toestanden, elk met een hash voor alle {data['stamps']['contrast']} pagina's")],
         "Wie dezelfde run opnieuw afspeelt, krijgt dezelfde cellen op dezelfde plek, en hetzelfde zegel.", ""),
    ]
    out = ['<ol class="lp-moments">']
    for key, band, cell, who, title, big, rows_, note, shot in cards:
        attrs = f' data-moment="{key}"' + (f' data-band="{band}" data-cell="{cell}"' if band else "")
        items = "".join(f"<div><dt>{a}</dt><dd>{b}</dd></div>" for a, b in rows_)
        out.append(
            f'<li class="lp-moment" id="meting-{key}"{attrs}><p class="lp-moment-who">{who}</p><h4 class="lp-moment-title">{title}</h4>{big}'
            f'<dl class="lp-moment-facts">{items}</dl><p class="lp-moment-note">{note}</p>{shot}</li>'
        )
    out.append("</ol>")
    return "\n".join(out)


def measured(data: dict) -> str:
    """How many of each, per step: the field as numbers."""
    bands = {b["id"]: b for b in data["bands"]}
    step = {s["command"]: s for s in data["steps"]}
    window = lambda command: f"{clock(data, step[command]['from'])} tot {clock(data, step[command]['to'])}"
    glyphs = lambda band, names_: ", ".join(f"{number(band['cells'].count(g))} {name}" for g, name in names_ if band["cells"].count(g))
    text = data["contrastText"]
    kinds = Counter(data["sessions"][s]["kind"] for s in data["obs"]["s"])
    plural = {"verkenner": "verkenner", "rondgang": "rondgangen", "beoordelaar": "beoordelaars", "controleur": "controleurs", "afmaakronde": "laatste ronde"}
    last = max(s["to"] for s in data["sessions"])
    rows_ = [
        ("Vinden", "Pagina's", str(data["pagesFound"]["n"]), window("inventory")),
        ("Meten", f"Uitkomsten van regel-engines: {glyphs(bands['engines'], [('F', 'voldoet'), ('T', 'voldoet niet'), ('O', 'kan niet bepalen'), ('D', 'niet van toepassing')])}", number(len(bands["engines"]["cells"])), window("collect")),
        ("Meten", "Focusbeelden van Tab-stops", number(len(bands["focus"]["cells"])), window("collect")),
        ("Contrast", f"Teksten: {number(text['outcomes'].get('passed', 0))} voldoet, {number(text['outcomes'].get('cantTell', 0))} kan niet bepalen, {number(text['outcomes'].get('exempt', 0))} vrijgesteld", number(text["n"]), window("contrast")),
        ("Contrast", "Bedieningselementen en beelden", number(len(bands["contrast"]["cells"]) - text["n"]), window("contrast")),
        ("Toestanden", "Menu's, vensters, hover en pijltjestoetsen", number(len(bands["states"]["cells"])), window("states")),
        ("Agents", "Commando's: " + ", ".join(f"{number(kinds[k])} van {plural[k]}" for k in plural if kinds[k]), number(len(bands["agents"]["cells"])), f"{clock(data, data['sessions'][0]['from'])} tot {clock(data, last)}"),
        ("Oordelen", "Eerste oordelen, controles en een laatste ronde", f"{len(data['criteria'])}, {sum(1 for c in data['criteria'] if 'check' in c)} en {sum(1 for c in data['criteria'] if 'finish' in c)}", f"{clock(data, min(c['judge']['at'] for c in data['criteria']))} tot {clock(data, max((c.get('finish') or c['check'])['at'] for c in data['criteria']))}"),
    ]
    cell = lambda text_: f'<nldd-cell><nldd-text size="sm"><p>{text_}</p></nldd-text></nldd-cell>'
    body = "\n".join(f"<nldd-table-row>{cell(a)}<nldd-cell row-header><nldd-text size=\"sm\"><p>{b}</p></nldd-text></nldd-cell>{cell(c)}{cell(d)}</nldd-table-row>" for a, b, c, d in rows_)
    return (
        '<nldd-table accessible-label="Wat er gemeten is, per stap" columns="6rem 1fr 6rem 7.5rem" sm-columns="5rem minmax(0, 1fr) 4.5rem 5.5rem" background="base">\n'
        f'<nldd-table-row slot="header">{cell("Stap")}{cell("Wat")}{cell("Aantal")}{cell("Wanneer")}</nldd-table-row>\n{body}\n</nldd-table>'
    )



def fill(page: str, marker: str, content: str) -> str:
    pattern = re.compile(rf"(<!-- replay:{marker} -->).*?(\n[ \t]*<!-- /replay:{marker} -->)", re.DOTALL)
    if not pattern.search(page):
        sys.exit(f"index.html has no markers for replay:{marker}")
    return pattern.sub(lambda m: m.group(1) + "\n" + content + m.group(2), page, count=1)


def build(page: str, data: dict) -> str:
    for marker, content in (("grid", grid(data)), ("pages", strip(data)), ("table", table(data)), ("field", field(data)), ("moments", moments(data)), ("measured", measured(data))):
        page = fill(page, marker, content)
    return page


def check(site: Path) -> None:
    data = json.loads((site / DATA).read_text().removeprefix(PREFIX).removesuffix(";\n"))
    page = (site / "index.html").read_text()
    if build(page, data) != page:
        sys.exit("index.html differs from what the run gives for the grid, the figures or the timeline; run this script on the run again")
    span = f"van {clock(data, 0)} tot {clock(data, data['report'])}"
    if span not in page:
        sys.exit(f"index.html does not say the audit ran {span}")
    missing = [p["img"] for p in data["pages"] if not (site / p["img"]).exists()]
    if missing:
        sys.exit("pictures missing: " + ", ".join(missing))
    for band in data["bands"]:
        for scheme in ("light", "dark"):
            path = site / "img" / "onderzoek" / f"veld-{band['id']}-{scheme}.png"
            if not path.exists() or Image.open(path).convert("RGB").tobytes() != render(band, scheme).tobytes():
                sys.exit(f"{path.name} is not the end state of the {band['id']} band; run this script on the run again")
    obs = len(data["obs"]["t"])
    cells = sum(len(b["cells"]) for b in data["bands"])
    print(f"index.html matches the run: {number(cells)} cells in {len(data['bands'])} bands, {len(data['criteria'])} criteria, {obs} commands, {len(data['pages'])} pages, report {clock(data, data['report'])}, signed {clock(data, data['signed'])}")


def main() -> None:
    if sys.argv[1:2] == ["--check"]:
        check(Path(sys.argv[2]))
        return
    run, site = Path(sys.argv[1]).expanduser(), Path(sys.argv[2])
    data = extract(Run(run), site)
    (site / DATA).write_text(PREFIX + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n")
    for band in data["bands"]:
        for scheme in ("light", "dark"):
            render(band, scheme).save(site / "img" / "onderzoek" / f"veld-{band['id']}-{scheme}.png", optimize=True)
    page = (site / "index.html").read_text()
    (site / "index.html").write_text(build(page, data))
    check(site)


if __name__ == "__main__":
    main()
