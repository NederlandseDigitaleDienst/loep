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

The script writes site/data/onderzoek.js and a small picture per page, and
writes the grid of criteria and the timeline table into site/index.html between
the markers <!-- replay:grid --> and <!-- replay:table -->, so the page reads
the same without its script. --check builds both again from the committed data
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
from datetime import datetime
from pathlib import Path

from PIL import Image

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
        raw.append((o["time"], o["session"], o["command"], page_index.get(slug, -1)))
    raw.sort()
    sessions, commands = [], []
    session_index, command_index = {}, {}
    for _, s, c, _ in raw:
        if s not in session_index:
            session_index[s] = len(sessions)
            sessions.append({"id": s, "kind": KINDS[s.split("-")[0]], "from": None, "to": None, "n": 0})
        if c not in command_index:
            command_index[c] = len(commands)
            commands.append(c)
    obs = {"t": [], "s": [], "c": [], "p": []}
    last = 0
    for t, s, c, p in raw:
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
    }


def clock(data: dict, at: int) -> str:
    h, m, s = (int(x) for x in data["t0"].split(":"))
    total = h * 3600 + m * 60 + s + at
    return f"{total // 3600:02d}:{total % 3600 // 60:02d}"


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


def counts(data: dict) -> str:
    """The figures at the end of the audit."""
    n = len(data["criteria"])
    rows = [
        ("Pagina's", "pages", str(data["pagesFound"]["n"])),
        ("Waarnemingen van agents", "obs", number(len(data["obs"]["t"]))),
        ("Contrastmetingen", "contrast", number(data["contrast"]["n"])),
        ("Oordelen, gecontroleerd", "verdicts", f"{n} van {n}"),
    ]
    items = "".join(f'<div><dt>{label}</dt><dd data-replay="{key}">{value}</dd></div>' for label, key, value in rows)
    return f'<dl class="lp-replay-counts">{items}</dl>'


def fill(page: str, marker: str, content: str) -> str:
    pattern = re.compile(rf"(<!-- replay:{marker} -->).*?(\n[ \t]*<!-- /replay:{marker} -->)", re.DOTALL)
    if not pattern.search(page):
        sys.exit(f"index.html has no markers for replay:{marker}")
    return pattern.sub(lambda m: m.group(1) + "\n" + content + m.group(2), page, count=1)


def build(page: str, data: dict) -> str:
    return fill(fill(fill(page, "grid", grid(data)), "table", table(data)), "counts", counts(data))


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
    obs = len(data["obs"]["t"])
    print(f"index.html matches the run: {len(data['criteria'])} criteria, {obs} commands, {len(data['pages'])} pages, report {clock(data, data['report'])}, signed {clock(data, data['signed'])}")


def main() -> None:
    if sys.argv[1:2] == ["--check"]:
        check(Path(sys.argv[2]))
        return
    run, site = Path(sys.argv[1]).expanduser(), Path(sys.argv[2])
    data = extract(Run(run), site)
    (site / DATA).write_text(PREFIX + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n")
    page = (site / "index.html").read_text()
    (site / "index.html").write_text(build(page, data))
    check(site)


if __name__ == "__main__":
    main()
