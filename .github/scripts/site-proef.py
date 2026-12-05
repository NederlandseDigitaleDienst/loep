# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=11"]
# ///
"""Pull what the trial replay needs out of a run: site/afgespeeld/data.js.

The trial plays the audit of 29 October on a copy of the site as it was that day
(NeRDS 0.3.11, built from its source, in site/afgespeeld/nerds-0.3.11/) and, for the
repair, on the version that fixed it (0.3.14). This script only reads the run.
Everything in data.js comes from it: the steps and their times, the Tab stops and
contrast measurements with their boxes, every command of an agent with its time,
the recipe the explorer recorded, the verdicts, and the recheck.

Usage: uv run .github/scripts/site-proef.py <run-dir> <site-dir> <design-system clone> <NeRDS clone>

The repair (the pull requests, their diffs and the releases) comes from local clones of the
two public repositories, without names of authors or reviewers.

After a change to the replay, run `just afgespeeld-check` (add --live before a release): it
compares what each moment shows with the stored counts in site-proef-beelden.json and
site-proef-afspelen.json, and checks that jumping gives the same picture as playing.
"""

import hashlib
import importlib.util
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).parent
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("site_thread", HERE / "site-thread.py")
thread = importlib.util.module_from_spec(spec)
spec.loader.exec_module(thread)
Run, local = thread.Run, thread.local

ZOOM_PAGE = "richtlijnen-algoritmen-645ec728"
FINDING_PAGE = "richtlijnen-open-source-8e7b79a6"
VARIANTS = ("licht 1280", "donker 1280", "licht 320", "donker 320")
OUTCOMES = ("passed", "failed", "cantTell", "exempt", "tekstlink", "duidelijk", "kandidaat", "inapplicable")
KINDS = ("tekst", "bediening", "beeld")
IMAGE_WIDTH = 640
# [time, kind, label, url]
DS = "https://github.com/NederlandseDigitaleDienst/design-system"
NERDS = "https://github.com/NederlandseDigitaleDienst/NeRDS"
# The repair, read from local clones of both public repositories. Only what the commits and the
# changelogs say; no author, reviewer or co-author, in a card or anywhere else.
DS_FIX = {"commit": "edd6a0c0", "pr": 318, "tag": "v0.13.2", "files": ["src/components/actions/menu/menu.ts", "src/utilities/tab-order.ts"],
          "related": "src/components/(actions/menu|navigation/menu-bar)/", "changelog": "Tab out of a menu goes on after the button that opened it."}
SITE_FIX = [{"pr": 460, "full": True}, {"pr": 462, "full": False}]
SITE_VERSION = "v0.3.14"
# The same finding in an earlier audit with loep of the same site: its date and the finding's id.
EARLIER = {"date": "16 oktober 2026", "id": "NERD-2.4.3-43f9"}
THUMB, THUMBS_ACROSS = 96, 10
THUMBS_PER_SHEET = THUMBS_ACROSS * THUMBS_ACROSS  # the stand-ins; close up, the camera shows the live copy
STEP_NAMES = {
    "inventory": "Pagina's vinden", "sample": "Steekproef", "explore": "Verkennen", "check-site": "Recepten naspelen",
    "collect": "Meten", "contrast": "Contrast", "states": "Toestanden", "documents": "Documenten", "gate": "Poort",
    "tasks": "Taken", "evaluate": "Rapport",
}
RECIPE = "process-feedback"


def narrow_320(site: Path, n: int):
    """Height at 320 wide of the copy of the page, from beelden/NN-320-licht.webp (made by site-proef-smal.mjs)."""
    from PIL import Image

    image = site / "afgespeeld" / "beelden" / f"{n:02d}-320-licht.webp"
    if not image.exists():
        return None
    w, h = Image.open(image).size
    return round(h * 320 / w)


def git(repo: Path, *args: str) -> str:
    import subprocess

    import os

    # Times as on the day of the run, in the Netherlands, whatever the zone of a commit.
    env = {**os.environ, "TZ": "Europe/Amsterdam"}
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True, env=env).stdout


def parse_diff(text: str) -> list[dict]:
    """A unified diff as files with numbered lines: [sign, old number, new number, text]."""
    files, cur, old, new = [], None, 0, 0
    for line in text.splitlines():
        if line.startswith("diff --git"):
            cur = {"path": line.split(" b/", 1)[1], "added": 0, "removed": 0, "lines": []}
            files.append(cur)
        elif cur is None or line.startswith(("index ", "--- ", "+++ ", "new file", "deleted file")):
            continue
        elif line.startswith("@@"):
            m = re.match(r"@@ -(\d+)(?:,\d+)? \+(\d+)", line)
            old, new = int(m.group(1)), int(m.group(2))
            cur["lines"].append(["@", None, None, line.split("@@")[2].strip() if line.count("@@") > 1 else ""])
        elif line.startswith("+"):
            cur["lines"].append(["+", None, new, line[1:]]); new += 1; cur["added"] += 1
        elif line.startswith("-"):
            cur["lines"].append(["-", old, None, line[1:]]); old += 1; cur["removed"] += 1
        elif line.startswith(" "):
            cur["lines"].append([" ", old, new, line[1:]]); old += 1; new += 1
    return files


def numstat(repo: Path, commit: str) -> list[list]:
    rows = []
    for line in git(repo, "show", "--numstat", "--format=", commit).splitlines():
        a, d, path = line.split("\t")
        rows.append([path, int(a) if a != "-" else 0, int(d) if d != "-" else 0])
    return rows


def commit_card(repo: Path, url: str, commit: str, number: int, full: list[str] | None) -> dict:
    """A pull request as it was merged (squashed): subject without its number, time, size and the diff."""
    stamp, subject = git(repo, "show", "-s", "--format=%ad%n%s", "--date=format-local:%Y-%m-%d %H:%M", commit).splitlines()[:2]
    stats = numstat(repo, commit)
    files = parse_diff(git(repo, "show", "--format=", commit, "--", *full)) if full else []
    return {"repo": url.split("github.com/")[1], "number": number, "title": re.sub(r"\s*\(#\d+\)$", "", subject), "merged": stamp,
            "files": len(stats), "added": sum(r[1] for r in stats), "removed": sum(r[2] for r in stats), "diff": files,
            "others": [r for r in stats if not full or r[0] not in full], "url": f"{url}/pull/{number}"}


def repair_cards(ds_repo: Path, nerds_repo: Path) -> dict:
    ds = commit_card(ds_repo, DS, DS_FIX["commit"], DS_FIX["pr"], DS_FIX["files"])
    related = [r for r in ds["others"] if re.match(DS_FIX["related"], r[0])]
    ds["others"], ds["rest"] = related, ds["files"] - len(DS_FIX["files"]) - len(related)
    changelog = git(ds_repo, "show", f"{DS_FIX['tag']}:CHANGELOG.md")
    bullet = next(line for line in changelog.splitlines() if DS_FIX["changelog"] in line)
    tagged = git(ds_repo, "log", "-1", "--format=%ad", "--date=format-local:%Y-%m-%d %H:%M", DS_FIX["tag"]).strip()
    release = {"name": "@nldd/design-system " + DS_FIX["tag"][1:], "date": tagged, "line": re.sub(r"[*`]", "", bullet.lstrip("- ")).strip(),
               "url": f"{DS}/compare/v0.13.1...{DS_FIX['tag']}"}
    site = []
    for fix in SITE_FIX:
        commit = git(nerds_repo, "log", "--all", "-1", "--format=%H", f"--grep=(#{fix['pr']})").strip()
        card = commit_card(nerds_repo, NERDS, commit, fix["pr"], None)
        if fix["full"]:
            card["diff"] = parse_diff(git(nerds_repo, "show", "--format=", commit))
            card["others"] = []
        card["at"] = card["merged"]
        card["time"] = git(nerds_repo, "show", "-s", "--format=%ad", "--date=format-local:%H:%M:%S", commit).strip()
        site.append(card)
    version_time = git(nerds_repo, "log", "-1", "--format=%ad", "--date=format-local:%H:%M:%S", SITE_VERSION).strip()
    notes, keep = [], False
    for line in git(nerds_repo, "show", f"{SITE_VERSION}:CHANGELOG.md").splitlines():
        if line.startswith("## "):
            keep = any(v in line for v in ("[0.3.12]", "[0.3.13]", "[0.3.14]"))
            version = re.match(r"## \[([\d.]+)\]", line)
        elif keep and line.startswith("* "):
            notes.append([version.group(1), re.sub(r"\s*\(\[[#\w]+\]\([^)]*\)\)", "", line[2:]).strip()])
    return {"ds": ds, "release": release, "site": site,
            "version": {"name": "NeRDS " + SITE_VERSION[1:], "time": version_time, "notes": notes, "url": f"{NERDS}/releases/tag/{SITE_VERSION}"}}


# Observation 3 of 2.4.3 in appendix A, and the commands it grew from. The run says which measurements
# carry the observation, but not which sentence each one supports. That link is made here, by page and
# width, by kind of command or by an outcome field, and "by" says which of these it was.
OBSERVATION = {"criterion": "2.4.3", "session": "v-243", "from": 30, "to": 48}
HOW_PARTS = [
    ("knop gefocust", ["v-243-0033", "v-243-0041"], "soort meting"),
    ("Enter", ["v-243-0034", "v-243-0042"], "soort meting"),
    ("daarna Tab", ["v-243-0036", "v-243-0037", "v-243-0043"], "soort meting"),
    ("volgorde in de code bekeken", ["v-243-0047", "v-243-0048"], "soort meting"),
]
OBSERVED_LINKS = [
    ("Op P21 ", ["v-243-0042", "v-243-0043", "v-243-0044"], "zelfde pagina en breedte"),
    ("Op P03 ", ["v-243-0034", "v-243-0036", "v-243-0037", "v-243-0038"], "zelfde pagina en breedte"),
    ("Het menu staat in de code ", ["v-243-0048", "v-243-0047"], "soort meting"),
    ("Het blijft open ", ["v-243-0036", "v-243-0043"], "menu nog open"),
]
OBSERVATION_PICTURES = ("0038", "0044", "0048")
SENTENCE_ABBREVIATIONS = re.compile(r"(?:^|\s)(?:bijv|bv|bijvoorbeeld|o\.a|e\.d|enz|nl|ca|zgn|resp|d\.w\.z|i\.p\.v|m\.b\.v|m\.n|t\.o\.v|incl|excl|max|min|vgl|z\.o\.z)\.$", re.I)


def sentences(value: str) -> list[str]:
    """Split as firstSentence() in toolbox/src/lib/report-html.ts does, one sentence after the other."""
    rest, out = re.sub(r"\s+", " ", value).strip(), []
    while rest:
        head, in_code = rest, False
        for i, ch in enumerate(rest):
            if ch == "`":
                in_code = not in_code
            if in_code or ch not in ".!?" or (i + 1 < len(rest) and rest[i + 1] != " "):
                continue
            if SENTENCE_ABBREVIATIONS.search(rest[: i + 1]) or re.search(r"\d\.$", rest[: i + 1]):
                continue
            head = rest[: i + 1]
            break
        out.append(head)
        rest = rest[len(head):].strip()
    return out


def observation(run, sec, number, by_url, final: dict, written: float, pictures: Path) -> dict:
    """Observation 3 of 2.4.3 as the report prints it, each part with the measurements it came from."""
    from PIL import Image

    spec = OBSERVATION
    index = next(i for i, o in enumerate(final["observations"]) if o.get("ruling") == "finding")
    obs = final["observations"][index]
    finding = next(f for f in final["findings"] if f["key"] == obs["finding"])
    # The report prints the observation literally; its label and the id of the finding come from there.
    report = run.root / "report" / "rapport.md"
    text = report.read_text() if report.exists() else run.read("report/rapport.md").decode()
    head = re.search(rf"^{index + 1}\. Uitkomst: (.+?), zie bevinding \[(NERD-[\w.-]+)\]\(#\2\)\n   - Onderzocht: {re.escape(obs['checkedNl'])}\n"
                     rf"   - Hoe: {re.escape(obs['howNl'])}\n   - Waargenomen: {re.escape(obs['observedNl'])}\n   - Bewijs: (.+)$", text, re.M)
    if not head:
        sys.exit("observation: the report does not print observation %d of %s as final.json has it" % (index + 1, spec["criterion"]))
    if re.findall(r"`([^`]+)`", head.group(3)) != obs["evidence"]:
        sys.exit("observation: the evidence in the report differs from final.json")

    how = [{"text": t, "ids": ids, "by": by} for t, ids, by in HOW_PARTS]
    for part in how:
        if part["text"] not in obs["howNl"]:
            sys.exit(f"observation: '{part['text']}' is no longer in the how")
    said = sentences(obs["observedNl"])
    if len(said) != len(OBSERVED_LINKS) or any(not s.startswith(p) for s, (p, _, _) in zip(said, OBSERVED_LINKS)):
        sys.exit(f"observation: the sentences changed: {said}")
    observed = [{"text": s, "ids": ids, "by": by} for s, (_, ids, by) in zip(said, OBSERVED_LINKS)]

    steps = []
    for k in range(spec["from"], spec["to"] + 1):
        o = run.json(f"observations/{spec['session']}/{k:04d}.json")
        r = o.get("result") if isinstance(o.get("result"), dict) else {}
        page = o.get("page") or {}
        url = page.get("url", "").split("#")[0]
        stops = [None if s.get("outside") else s.get("text") for s in r.get("stops") or []]
        focus = (r.get("focus") or {}).get("text")
        cmd = o["command"]
        if cmd == "open":
            said_nl = "pagina geladen"
        elif cmd == "find":
            said_nl = f"gevonden: {(r.get('items') or [{}])[0].get('text')}"
        elif cmd == "html":
            said_nl = "html van <" + re.match(r"<([\w-]+)", r.get("html", "<?")).group(1) + ">"
        elif cmd == "focus":
            said_nl = f"focus op {(o.get('target') or {}).get('text')}"
        elif cmd == "key":
            said_nl = (" en ".join(r["appeared"]) + " verschijnen, " if r.get("appeared") else "") + (f"focus op {focus}" if focus else "focus nergens")
        elif cmd == "tab":
            said_nl = "focus verlaat de pagina" if stops and stops[-1] is None else ", ".join(s or "buiten de pagina" for s in stops)
        elif cmd == "look":
            seen = next((i.get("text") for i in r.get("items") or [] if i.get("ref") == r.get("focusRef")), None)
            said_nl = f"schermafbeelding, focus op {seen}"
        elif cmd == "crop":
            said_nl = "uitsnede"
        elif cmd == "order":
            said_nl = f"{len(r['methods'][0]['result']['sequence'])} stops in de volgorde van de code"
        else:
            said_nl = cmd
        step = {"id": o["id"], "at": sec(o["time"]), "n": number.get(by_url.get(url), 0), "width": page.get("viewport", {}).get("width"), "cmd": cmd,
                "arg": " ".join(str(a) for a in o.get("args") or []), "saidNl": said_nl, "inEvidence": o["id"] in obs["evidence"]}
        if cmd in ("key", "tab"):
            step["open"] = bool(r.get("expandedAfter"))
        if stops:
            step["stops"] = stops
        if f"{k:04d}" in OBSERVATION_PICTURES:
            image = Image.open(run.root / f"observations/{spec['session']}/{k:04d}.png").convert("RGB")
            name = f"{spec['session']}-{k:04d}.webp"
            image.save(pictures / name, "WEBP", quality=62, method=6)
            step["picture"], step["size"] = f"beelden/{name}", list(image.size)
        steps.append(step)

    known = {s["id"] for s in steps}
    linked = {i for part in observed for i in part["ids"]}
    if set(obs["evidence"]) - linked:
        sys.exit(f"observation: no sentence for {sorted(set(obs['evidence']) - linked)}")
    if (linked | {i for p in how for i in p["ids"]}) - known:
        sys.exit("observation: a sentence names a measurement outside the steps")

    order_obs = run.json(f"observations/{spec['session']}/{spec['to']:04d}.json")
    result = order_obs["result"]["methods"][0]["result"]
    tail = result["sequence"][-10:]
    first = tail[0]["index"]
    order = {"id": order_obs["id"], "count": len(result["sequence"]),
             "stops": [{"i": s["index"], "x": s["box"]["x"], "y": s["box"]["y"], "w": s["box"]["width"], "h": s["box"]["height"],
                        "where": "menu" if s["path"][0].startswith("#nldd-menu") else "voet" if (s.get("region") or "").startswith(("contentinfo", "nav:Juridische")) else s.get("region"),
                        "text": s["text"].split(" , ")[0]} for s in tail],
             "jumps": [j for j in result["jumps"] if j["from"] >= first]}
    return {"criterion": spec["criterion"], "index": index, "session": spec["session"], "written": written, "ruling": obs["ruling"],
            "findingKey": obs["finding"], "findingId": head.group(2), "findingTitle": finding["titleNl"], "labelNl": head.group(1),
            "anchor": f"bijlage-{spec['criterion']}", "checked": obs["checkedNl"], "how": {"text": obs["howNl"], "parts": how},
            "observed": observed, "evidence": obs["evidence"], "steps": steps, "order": order}


def check_replays(run):
    return run.json("site-check.json")["replays"]


def main(run_dir: Path, site: Path, ds_repo: Path, nerds_repo: Path) -> None:
    run = Run(run_dir)
    steps = run.json("manifest.json")["steps"]
    t0 = local(steps[0]["startedAt"])
    sec = lambda stamp: round((local(stamp) - t0).total_seconds(), 3)
    sec_cet = lambda clock: round((t0.replace(hour=int(clock[:2]), minute=int(clock[3:5]), second=int(clock[6:8]), microsecond=0) - t0).total_seconds(), 3)

    sample = run.json("sample.json")["items"]
    number = {item["slug"]: i + 1 for i, item in enumerate(sample)}
    by_url = {item["url"].split("#")[0]: item["slug"] for item in sample}
    title = lambda item: re.sub(r"\s+-\s+NeRDS.*$", "", item["title"]).strip()

    # Steps in their real order. The two gates, the task rounds and the walks are named from what they did.
    out_steps = [{"command": s["command"], "name": STEP_NAMES.get(s["command"], s["command"]), "from": sec(s["startedAt"]), "to": sec(s["at"])} for s in steps]
    # A round of check-site: how many recipes it played back and how many problems it found.
    for o, s in zip(out_steps, steps):
        if s["command"] == "check-site":
            o["replays"], o["problems"] = s.get("replays"), s.get("problems")

    # Every page of the sample, in the order of the run, with its Tab stops and contrast measurements
    # where the run placed them, and the screenshots the run took of it as stand-ins.
    from PIL import Image

    pictures = site / "afgespeeld" / "beelden"
    pictures.mkdir(parents=True, exist_ok=True)
    contrast = run.json("contrast.json")
    track = []
    for item in sample:
        slug = item["slug"]
        sizes = {}
        for name, out_name, width in (("screenshot-light.png", "licht", IMAGE_WIDTH), ("screenshot-dark.png", "donker", IMAGE_WIDTH), ("screenshot-narrow.png", "smal", None)):
            image = Image.open(run.root / "pages" / slug / name).convert("RGB")
            sizes[out_name] = image.size
            if width and image.width > width:
                image = image.resize((width, round(image.height * width / image.width)), Image.LANCZOS)
            image.save(pictures / f"{number[slug]:02d}-{out_name}.webp", "WEBP", quality=62 if width else 45, method=6)
        stops = []
        for v, variant in enumerate(("", "-dark", "-narrow")):
            name = f"pages/{slug}/probes/tabwalk{variant}.json"
            if name not in (run.index or {}) and not (run.root / name).exists():
                continue
            for st in run.json(name)["stops"]:
                b = st["box"]
                stops.append([v, round(b["x"]), round(b["y"]), round(b["width"]), round(b["height"]), (st.get("text") or st.get("ariaLabel") or "")[:28], st["tag"],
                              0 if st.get("focusNotMeasured") else 1, st.get("indicatorRatio")])
        measures = []
        for block in (b for b in contrast if b["slug"] == slug):
            where = VARIANTS.index(("licht" if block["scheme"] == "light" else "donker") + (" 320" if "width" in block else " 1280"))
            for kind, label in (("measurements", "tekst"), ("controls", "bediening"), ("graphics", "beeld")):
                for m in block[kind]:
                    b = m["box"]
                    # The two colours that were compared: text on background, a control's edge or fill against what is around it.
                    fg = m.get("foreground") or m.get("edge") or m.get("fill")
                    bg = m.get("background") or m.get("outside")
                    value = m.get("ratio")
                    if kind == "controls" and value is None:
                        # A control is seen by its edge or its fill against what is around it: the stronger of the two counts.
                        options = [(m.get(r), m.get(c)) for r, c in (("edgeRatio", "edge"), ("fillRatio", "fill")) if m.get(r) is not None]
                        if options:
                            value, fg = max(options, key=lambda o: o[0])
                            value = None if value <= 1 else value
                    measures.append([where, KINDS.index(label), round(b["x"]), round(b["y"]), round(b["width"]), round(b["height"]), OUTCOMES.index(m["outcome"]),
                                     value, m.get("required"), (m.get("text") or "")[:28], (fg or "")[1:7], (bg or "")[1:7]])
        # The two rule engines, light and dark: every rule that applied, with its outcome and how many elements.
        engines = []
        for v, scheme in enumerate(("light", "dark")):
            for r in run.json(f"pages/{slug}/engines-{scheme}.json")["results"]:
                if r.get("outcome") in ("passed", "failed", "cantTell"):
                    engines.append([v, 0 if r["engine"] == "alfa" else 1, r["rule"], OUTCOMES.index(r["outcome"]), r.get("nodeCount") or 0])
        path = item["url"].split("nerds.digitaledienst.overheid.nl", 1)[1].split("#")[0]
        track.append({"slug": slug, "n": number[slug], "title": title(item), "path": path, "h": sizes["licht"][1], "hn": sizes["smal"][1], "h320": narrow_320(site, number[slug]), "stops": stops, "contrast": measures, "engines": engines})
    zoom = next(m for m in next(p for p in track if p["slug"] == ZOOM_PAGE)["contrast"] if m[0] == 0 and m[9] == "beschikbaar")
    zoom_detail = next(m for block in contrast if block["slug"] == ZOOM_PAGE and block["scheme"] == "light" and "width" not in block for m in block["measurements"] if m.get("text") == "beschikbaar")

    # Every command of an agent, on its own time.
    raw = []
    base = run.root / "observations"
    names = sorted({n for n in (run.index or {}) if n.startswith("observations/") and n.endswith(".json")} | ({str(p.relative_to(run.root)) for p in base.rglob("*.json")} if base.is_dir() else set()))
    for n in names:
        o = run.json(n)
        if "time" not in o:
            continue
        url = (o.get("page") or {}).get("url", "").split("#")[0]
        slug = by_url.get(url)
        result = o.get("result") if isinstance(o.get("result"), dict) else {}
        said = None
        if o["command"] in ("voiceover", "speak"):
            methods = result.get("methods") or [{}]
            spoken = (methods[0].get("result") or {}).get("spoken") or []
            said = spoken[0] if spoken else None
        arg = " ".join(str(a) for a in o.get("args") or [])[:32]
        # Where on the page the command looked: the element it found, the focus it saw, the part it cut out.
        box = None
        if o["command"] == "find" and (result.get("items") or []):
            box = result["items"][0].get("box")
        elif o["command"] in ("look", "tab") and result.get("focusRef") is not None:
            box = next((i.get("box") for i in result.get("items") or [] if i.get("ref") == result["focusRef"]), None)
        elif o["command"] == "crop":
            box = result.get("box")
        if box and (box.get("width", 0) < 2 or box.get("height", 0) < 2):
            box = None
        box = [round(box["x"]), round(box["y"]), round(box["width"]), round(box["height"])] if box else None
        page = o.get("page") or {}
        # The picture the command took, if any: the first one, not the WebKit copy or the before.
        images = [i["path"] for i in o.get("images") or [] if i["path"].endswith(".png")]
        picture = next((i for i in images if not re.search(r"-(webkit|before|unfocused|textonly)\.png$", i)), images[0] if images else None)
        raw.append((sec(o["time"]), o["session"], o["command"], arg, number.get(slug, 0), page.get("viewport", {}).get("width"), o.get("error") is not None, said, o["id"],
                    box, 1 if page.get("scheme") == "dark" else 0, picture))
    raw.sort()
    # Thumbnails of the pictures at tile size, in sprite sheets: one request per hundred pictures.
    thumbs = site / "afgespeeld" / "duimen"
    thumbs.mkdir(parents=True, exist_ok=True)
    for old in thumbs.glob("*.webp"):
        old.unlink()
    with_picture = [r for r in raw if r[11]]
    for sheet in range(0, len(with_picture), THUMBS_PER_SHEET):
        canvas = Image.new("RGB", (THUMB * THUMBS_ACROSS, THUMB * THUMBS_ACROSS), (128, 128, 128))
        for k, r in enumerate(with_picture[sheet:sheet + THUMBS_PER_SHEET]):
            image = Image.open(run.root / r[11]).convert("RGB")
            image.thumbnail((THUMB, THUMB), Image.LANCZOS)
            canvas.paste(image, ((k % THUMBS_ACROSS) * THUMB + (THUMB - image.width) // 2, (k // THUMBS_ACROSS) * THUMB + (THUMB - image.height) // 2))
        canvas.save(thumbs / f"{sheet // THUMBS_PER_SHEET:02d}.webp", "WEBP", quality=60, method=6)
    spot = {id(r): k for k, r in enumerate(with_picture)}
    commands = [list(r[:11]) + [spot.get(id(r))] for r in raw]
    print(f"afgespeeld/duimen: {len(with_picture)} pictures, {sum(f.stat().st_size for f in thumbs.glob('*.webp')) // 1024} kB")

    # The recipes replayed by check-site, with the pages they were replayed on.
    # The replays of the last round, each with its recipe: the page and width it starts on, its steps
    # with the place of each, and the postcondition before and after as check-site read it.
    # What the explorer typed, by the name of the value in the recipe: the run keeps it on the command.
    entered = {}
    for c in raw:
        if c[1] == "verken" and c[2] == "type":
            obs = run.json(f"observations/verken/{c[8].split('-')[1]}.json")
            entered[obs["args"][-1]] = (obs.get("result") or {}).get("entered")

    def outcome(before: str, after: str) -> str:
        """The postcondition of a replay in a few words: the count that changed, or the text."""
        import re
        if "Gekopieerd" in before:
            return "Gekopieerd: niet zichtbaar, dan zichtbaar"
        if 'waarde "' in after:
            return "waarde leeg, dan “" + after.split('waarde "', 1)[1].rstrip('"') + "”"
        b, a = re.findall(r"\d+", before), re.findall(r"\d+", after)
        if "aria-expanded" in before:
            return f"open: {b[-1]}, dan {a[-1]}"
        if "dialoog" in before:
            return f"dialoog open: {b[0]}, dan {a[0]}"
        return f"zichtbaar: {b[-1]}, dan {a[-1]}"

    def replay_out(r):
        rec = run.json(f"recipes/{r['recipe']}.json")
        url = rec["start"]["url"].split("#")[0]
        return {"recipe": r["recipe"], "ok": r["ok"], "outcome": outcome(r["before"], r["after"]),
                "page": number[by_url[url]] if url in by_url else None, "width": rec["start"]["width"], "saved": sec(rec["savedAt"]),
                "steps": [[st["command"], [entered.get(x, x) for x in st["args"]] if st["command"] == "type" else st["args"], st["target"], st["locators"].get("name"), st["locators"].get("role"), st["locators"].get("nth", 0)] for st in rec["steps"]],
                "pages": sorted({number[by_url[t["url"].split("#")[0]]] for t in r.get("onPageTypes") or [] if t.get("reached") and t["url"].split("#")[0] in by_url})}
    replays = [replay_out(r) for r in check_replays(run)]

    # One state measured while the mouse points at a control: the button Feedback on the start page.
    hover_row = next(r for r in run.json("states.json")["hoverContrast"]
                     if r["control"].startswith('button "Feedback"') and r["page"] == "P01" and r["trigger"] == "hover" and not r.get("viewport"))
    ht = hover_row["texts"][0]
    hover = {"page": 1, "control": hover_row["control"], "where": hover_row["where"], "text": ht["text"],
             "fg": ht["foreground"], "bg": ht["background"], "ratio": ht["ratio"], "required": ht["required"]}

    # The recipe the explorer recorded, step by step on the commands that made it, and its replays.
    recipe = run.json(f"recipes/{RECIPE}.json")
    check = run.json("site-check.json")
    replay = next(r for r in check["replays"] if r["recipe"] == RECIPE)
    saved = sec(recipe["savedAt"])
    opened = max(c[0] for c in raw if c[1] == "verken" and c[2] == "open" and c[0] <= saved)
    made = [c for c in raw if c[1] == "verken" and opened <= c[0] <= saved]
    checks = [s for s in out_steps if s["command"] == "check-site"]
    recipe_out = {
        "name": RECIPE, "savedAt": saved, "page": recipe["url"].split("nerds.digitaledienst.overheid.nl", 1)[1],
        "steps": [{"command": s["command"], "args": s["args"], "name": s["locators"]["name"], "target": s["target"]} for s in recipe["steps"]],
        "made": [[c[0], c[2], c[3], c[8]] for c in made],
        "replay": {"before": replay["before"], "after": replay["after"], "ok": replay["ok"], "checks": [[s["from"], s["to"]] for s in checks]},
    }

    # Verdicts: first verdict, check and finishing round per criterion.
    evaluation = run.json("evaluation.json")
    criteria = []
    for c in evaluation["criteria"]:
        entry = {"id": c["id"], "title": c["titleNl"], "final": c["outcome"]}
        for key, file in (("judge", "oordeel"), ("check", "final"), ("finish", "afmaak")):
            name = f"verdicts/{c['id']}/{file}.json"
            if name not in (run.index or {}) and not (run.root / name).exists():
                continue
            verdict = run.json(name)
            stamp = run.json(f"verdicts/{c['id']}/{file}.stamp.json")
            entry[key] = [sec(stamp["stampedAt"]), verdict["outcome"]]
        criteria.append(entry)
    criteria.sort(key=lambda e: [int(x) for x in e["id"].split(".")])

    # 2.4.3: the judge's Tab, the checker's three Tabs, the measurements that carry the finding, and the recheck.
    final = run.json("verdicts/2.4.3/final.json")
    carrying = next(o for o in final["observations"] if o.get("ruling") == "finding")
    ids = {c[8]: c for c in raw}
    recheck_dir = next(p for p in sorted((run.root / "rechecks" / "NERD-2.4.3-43f9").iterdir()) if p.is_dir())
    recheck = json.loads((recheck_dir / "observations" / "n-243" / "0006.json").read_text())
    finding = final["findings"][0]
    signature = run.json("signed/signature.json")
    moments = {
        "contrast": {"n": number[ZOOM_PAGE], "box": zoom[2:6], "fg": zoom_detail.get("foreground"), "bg": zoom_detail.get("background")},
        "page": number[FINDING_PAGE],
        "judge": {"id": "b-243-0046", "at": ids["b-243-0046"][0], "stops": ["Feedback", "GitHub"]},
        "check": {"id": "v-243-0043", "at": ids["v-243-0043"][0], "stops": ["Feedback", "GitHub", None, "Ga direct naar de inhoud"]},
        "finding": {"title": finding["titleNl"], "evidence": [e for e in carrying["evidence"] if e in ids], "at": next(c["check"][0] for c in criteria if c["id"] == "2.4.3")},
        "recheck": {"at": sec(recheck["time"]), "version": "0.3.14", "stops": ["Feedback", "GitHub", "Richtlijnen", "Bekijken"], "observed": json.loads((recheck_dir / "uitkomst.json").read_text())["findings"][0]["observedNl"]},
        "report": next(s for s in reversed(out_steps) if s["command"] == "evaluate" and s["from"] < sec(signature["signedAt"]))["to"],
        "signed": sec(signature["signedAt"]),
        "seal": signature["sealSha256"],
        # The signer by function and organisation; the name stays in the run.
        "signer": {"role": signature["role"], "organisation": signature["organisation"], "statement": signature["statementNl"]},
    }
    moments["observation"] = observation(run, sec, number, by_url, final, moments["finding"]["at"], site / "afgespeeld" / "beelden")
    # The decisions of the site owner: only what was decided, on which criterion and when. Never the name.
    decisions = []
    for path in sorted((run.root / "besluiten").glob("NERD-*.json")):
        made = json.loads(path.read_text())
        for step in [*made.get("previous", []), made]:
            decisions.append([sec(step["decidedAt"]), step["decision"], made["defect"]["mainCriterion"]])
    decisions.sort()
    # VoiceOver in Safari: what it said, where, and which verdicts cite it. The run keeps no element and no picture.
    cited = {}
    for path in sorted((run.root / "verdicts").glob("*/*.json")):
        if path.stem not in ("oordeel", "final", "afmaak"):
            continue
        text = path.read_text()
        verdict = json.loads(text)
        for c in raw:
            if c[2] == "voiceover" and f'"{c[8]}"' in text:
                cited.setdefault(c[8], []).append([path.parent.name, verdict.get("outcome")])
    voiceover = []
    for c in raw:
        if c[2] != "voiceover":
            continue
        o = run.json(f"observations/{c[1]}/{c[8].rsplit('-', 1)[1]}.json")
        result = o.get("result") if isinstance(o.get("result"), dict) else {}
        spoken = ((result.get("methods") or [{}])[0].get("result") or {}).get("spoken") or []
        url = (o.get("page") or {}).get("url", "")
        voiceover.append({"id": c[8], "at": c[0], "session": c[1], "n": c[4], "path": url.split("overheid.nl", 1)[-1].split("#")[0] or "/", "width": c[5],
                          "lines": spoken[:6], "error": c[6], "cited": sorted({tuple(x) for x in cited.get(c[8], [])})})
    moments["voiceover"] = voiceover

    # The states step: what loep tried on every control, per probe. The run keeps no time per probe.
    states_run = run.json("states.json")
    state_items = []
    for kind, items in states_run.items():
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            label = item.get("control") or item.get("dialogName") or item.get("fromTabStop") or ""
            label = re.sub(r'^\w+ "', "", label).split('"')[0] if '"' in label else label
            if kind == "arrowFocus":
                label = item.get("key") or ""
            page = item.get("page") or ""
            entry = [kind, label[:24], int(page[1:]) if re.fullmatch(r"P\d+", page) else 0]
            text = (item.get("texts") or [None])[0] if kind == "hoverContrast" else None
            if text:
                entry.append([(text.get("foreground") or "")[1:7], (text.get("background") or "")[1:7], text.get("ratio"), item.get("trigger")])
            state_items.append(entry)
    data_states = state_items

    # The rechecks after the repair: per finding, what, when and what was seen. Titles from the verdicts.
    repairs = []
    for folder in sorted((run.root / "rechecks").glob("NERD-*")):
        criterion = folder.name.split("-")[1]
        session = next(p for p in sorted(folder.iterdir()) if p.is_dir())
        outcome = json.loads((session / "uitkomst.json").read_text())["findings"][0]
        times = [sec(json.loads(f.read_text())["time"]) for f in (session / "observations").rglob("*.json") if "time" in json.loads(f.read_text())]
        title = None
        for file in ("final", "afmaak", "oordeel"):
            name = f"verdicts/{criterion}/{file}.json"
            if (run.root / name).exists():
                title = title or next((f["titleNl"] for f in run.json(name).get("findings", []) if f.get("titleNl")), None)
        repairs.append({"criterion": criterion, "title": title, "from": min(times), "to": max(times), "outcome": outcome["outcome"]})
    moments["repairs"] = repairs
    # The repair outside the run, from the public repositories of the design system and of NeRDS.
    repair = repair_cards(ds_repo, nerds_repo)
    for card in repair["site"]:
        card["t"] = sec_cet(card["time"])
    repair["version"]["t"] = sec_cet(repair["version"]["time"])
    repair["earlier"] = EARLIER
    moments["repair"] = repair
    moments["decisions"] = decisions
    moments["decided"] = decisions[0][0]

    # The pages show their own sender in the frame; our lines do not repeat the name of a ministry.
    def scrub(value):
        if isinstance(value, str):
            return re.sub(r"[Mm]inisterie\b.*", "(afzender van de site)", value)
        if isinstance(value, list):
            return [scrub(v) for v in value]
        if isinstance(value, dict):
            return {k: scrub(v) for k, v in value.items()}
        return value

    at_once = {s["command"]: s.get("atOnce") for s in steps if s.get("atOnce")}
    data = {"t0": t0.strftime("%H:%M:%S"), "date": t0.strftime("%Y-%m-%d"), "steps": out_steps, "atOnce": at_once, "variants": VARIANTS, "outcomes": OUTCOMES, "kinds": KINDS,
            "hover": hover, "track": track, "commands": commands, "replays": replays, "recipe": recipe_out, "criteria": criteria, "moments": moments, "states": data_states,
            # The gate before the agents begin: every check with its note and whether it held.
            "gate": [[c["noteNl"], bool(c["ok"])] for c in run.json("gate.json")["checks"]]}
    data = scrub(data)
    (site / "afgespeeld" / "data.js").write_text("window.loepProef = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n")
    write_still(site / "afgespeeld" / "index.html", data)
    write_desk(site / "afgespeeld" / "index.html", data)
    write_transcript(site / "afgespeeld" / "index.html")
    stamp_versions(site / "afgespeeld" / "index.html")
    print(f"afgespeeld/data.js: {len(json.dumps(data)) // 1024} kB, {len(track)} pages, {sum(len(p['stops']) for p in track)} Tab stops, {sum(len(p['contrast']) for p in track)} contrast measurements, {len(commands)} commands, {len(criteria)} criteria")


STILL_START, STILL_END = "<!-- still:start -->", "<!-- still:end -->"


def write_still(index: Path, data: dict) -> None:
    """The same run as plain HTML in the page: what a screen reader reads, and all there is without JavaScript."""
    from html import escape

    h0, m0, s0 = (int(x) for x in data["t0"].split(":"))

    def clock(t: float) -> str:
        total = h0 * 3600 + m0 * 60 + s0 + int(t)
        return f"{total // 3600 % 24:02d}:{total % 3600 // 60:02d}:{total % 60:02d}"

    def num(n: int) -> str:
        return f"{n:,}".replace(",", ".")

    track = data["track"]
    total = lambda key: sum(len(p[key]) for p in track)
    rows = [("Script", "pagina's gevonden", len(track)), ("Script", "Tab-stops, licht, donker en smal", total("stops")),
            ("Script", "regels van de twee engines die van toepassing waren", total("engines")), ("Script", "contrastmetingen", total("contrast")),
            ("Script", "toestanden nagelopen", len(data["states"])), ("Script", "recepten nagespeeld in de laatste ronde", len(data["replays"]))]
    by_command: dict[str, int] = {}
    for c in data["commands"]:
        by_command[c[2]] = by_command.get(c[2], 0) + 1
    rows += [("Agents", f"commando {k}", n) for k, n in sorted(by_command.items(), key=lambda kv: -kv[1])]
    report = f"../voorbeeld/nerds/{data['date']}/"
    word = {"passed": "voldoet", "failed": "voldoet niet", "inapplicable": "niet van toepassing"}
    solved = {r["criterion"] for r in data["moments"]["repairs"] if r["outcome"] == "opgelost"}
    out = ['<table>', '<caption>Wat loep deed op 29 oktober</caption>', '<tr><th scope="col">Wie</th><th scope="col">Wat</th><th scope="col">Aantal</th></tr>']
    out += [f"<tr><td>{who}</td><td>{escape(what)}</td><td>{num(n)}</td></tr>" for who, what, n in rows]
    out.append("</table>")
    out.append(f'<h2>Het oordeel per criterium</h2>\n<p><a href="{report}">Lees het rapport</a>.</p>\n<ul class="pf-still-criteria">')
    for c in data["criteria"]:
        extra = ", opgelost bij de nameting" if c["id"] in solved else ""
        out.append(f'<li><a href="{report}#sc-{c["id"]}">{c["id"]} {escape(c["title"])}</a>: {word.get(c["final"], c["final"])}{extra}</li>')
    out.append("</ul>\n<h2>Wat VoiceOver zei</h2>\n<ul>")
    for v in data["moments"]["voiceover"]:
        # VoiceOver spoke English: each quote carries its language, so a screen reader reads it as such.
        said = ", ".join(f'<span lang="en">“{escape(x)}”</span>' for x in v["lines"][:3]) if v["lines"] else "niets, de toestand was in Safari niet na te spelen"
        wide = f", {v['width']} breed" if v["width"] != 1280 else ""
        cited = ". Bewijs bij " + ", ".join(c[0] for c in v["cited"]) if v["cited"] else ""
        out.append(f"<li>{clock(v['at'])}, {escape(v['path'])}{wide}: {said}{cited}.</li>")
    out.append("</ul>")
    page = index.read_text()
    start, end = page.index(STILL_START) + len(STILL_START), page.index(STILL_END)
    index.write_text(page[:start] + "\n" + "\n".join(out) + "\n" + page[end:])


DESK_START, DESK_END = "<!-- desk:start -->", "<!-- desk:end -->"
MONTHS = ("januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december")


def write_desk(index: Path, data: dict) -> None:
    """The document and the repair as real text: the cards the replay shows on its own surface."""
    from html import escape

    m, rep = data["moments"], data["moments"]["repair"]
    report = f"../voorbeeld/nerds/{data['date']}/"
    h0, m0, s0 = (int(x) for x in data["t0"].split(":"))

    def clock(t: float) -> str:
        total = h0 * 3600 + m0 * 60 + s0 + int(t)
        return f"{total // 3600 % 24:02d}:{total % 3600 // 60:02d}"

    def day(stamp: str) -> str:
        y, mo, d = stamp[:10].split("-")
        return f"{int(d)} {MONTHS[int(mo) - 1]} {y}, {stamp[11:16]}"

    def num(n: int) -> str:
        return f"{n:,}".replace(",", ".")

    def diff_table(f: dict) -> str:
        # A file that is only added has no old line numbers: then it gets one number column.
        new_only = all(sign in "+@" for sign, *_ in f["lines"])
        rows = []
        for sign, old, new, text in f["lines"]:
            if sign == "@":
                rows.append(f'<tr class="pf-d-hunk"><td colspan="{2 if new_only else 3}"></td><td><code>{escape(text)}</code></td></tr>')
                continue
            cls = {"+": "pf-d-add", "-": "pf-d-del", " ": ""}[sign]
            mark = {"+": "+", "-": "−", " ": ""}[sign]
            olds = "" if new_only else f'<td>{old or ""}</td>'
            rows.append(f'<tr class="{cls}">{olds}<td>{new or ""}</td><td>{mark}</td><td><code>{escape(text)}</code></td></tr>')
        oldh = "" if new_only else '<th scope="col">Oud</th>'
        head = f'<thead class="pf-sr"><tr>{oldh}<th scope="col">{"Regel" if new_only else "Nieuw"}</th><th scope="col">Wijziging</th><th scope="col">Code</th></tr></thead>'
        return (f'<figure class="pf-file"><figcaption><span>{escape(f["path"])}</span> <span class="pf-d-count">+{f["added"]} −{f["removed"]}</span></figcaption>'
                f'<div class="pf-d-scroll"><table class="pf-difftab">{head}<tbody lang="en">{"".join(rows)}</tbody></table></div></figure>')

    def pr_card(c: dict, key: str, kind: str, pick: str = "") -> str:
        """A pull request as a card. pick: what we take out of a large one, as the heading above its own title."""
        files = "".join(diff_table(f) for f in c["diff"])
        others = "".join(f'<li><span>{escape(r[0])}</span> <span class="pf-d-count">+{r[1]} −{r[2]}</span></li>' for r in c["others"])
        rest = f'<li>en {c["rest"]} andere bestanden</li>' if c.get("rest") else ""
        more = f'<ul class="pf-pr-more">{others}{rest}</ul>' if others or rest else ""
        # The design system writes its pull requests in English.
        lang = ' lang="en"' if c["repo"].endswith("/design-system") else ""
        title = f'<span{lang}>{escape(c["title"])}</span> <span class="pf-pr-num">#{c["number"]}</span>'
        head = (f'<h3 class="pf-pr-pick">{escape(pick)}</h3><p class="pf-pr-title pf-pr-title-small">{title}</p>' if pick
                else f'<h3 class="pf-pr-title">{title}</h3>')
        return (f'<li class="pf-card pf-pr" data-card="{key}"><p class="pf-c-kind">{kind}</p>'
                f'<p class="pf-pr-repo">{escape(c["repo"])}</p>{head}'
                f'<p class="pf-pr-meta"><span class="pf-merged">Gemerged</span> <span>{day(c["merged"])}</span> '
                f'<span>{c["files"]} {"bestand" if c["files"] == 1 else "bestanden"}, +{num(c["added"])} −{num(c["removed"])}</span></p>'
                f'<div class="pf-pr-body" role="region" tabindex="0" aria-label="De wijzigingen in pull request {c["number"]}">{files}{more}<p><a href="{c["url"]}">Pull request {c["number"]} op GitHub</a></p></div></li>')

    s = m["signer"]
    decided = next(d for d in m["decisions"] if d[0] == m["decided"])
    sentence = m["finding"]["title"]
    out = [
        '<h2 class="pf-desk-title" id="pf-desk-title">Het rapport, het aftekenen en het herstel</h2>',
        '<div class="pf-act pf-act-doc" data-pf="doc">',
        '<div class="pf-sheets" data-pf="sheets"></div>',
        '<ol class="pf-doc-cards">',
        f'<li class="pf-card pf-c-finding" data-card="report"><p class="pf-c-kind">Rapport, {clock(m["report"])}</p>'
        f'<h3>2.4.3 Focusvolgorde: voldoet niet</h3><p class="pf-c-quote">“{escape(sentence)}”</p>'
        f'<p><a href="{report}">Lees het rapport</a></p></li>',
        f'<li class="pf-card pf-c-sign" data-card="sign"><p class="pf-c-kind">Afgetekend, {clock(m["signed"])}</p>'
        f'<p class="pf-sign-role">{escape(s["role"])}, {escape(s["organisation"])}</p>'
        f'<blockquote class="pf-sign-text">{escape(s["statement"])}</blockquote>'
        f'<p class="pf-seal"><span>Zegel, sha256 over het getekende rapport</span> <code data-pf="seal">{m["seal"]}</code></p></li>',
        f'<li class="pf-card pf-c-decision" data-card="decision"><p class="pf-c-kind">Besluit, {clock(decided[0])}</p>'
        f'<p>De eigenaar van de site plant het herstel van {decided[2]}.</p></li>',
        '</ol></div>',
        '<div class="pf-act pf-act-bench" data-pf="bench"><ol class="pf-bench">',
        f'<li class="pf-card pf-c-finding" data-card="finding"><p class="pf-c-kind">De bevinding</p>'
        f'<h3>2.4.3 Focusvolgorde</h3><p class="pf-c-quote">“{escape(sentence)}”</p>'
        f'<p>Een eerder onderzoek met loep vond dezelfde bevinding op {rep["earlier"]["date"]}.</p>'
        f'<p><a href="{report}#NERD-G-2eaa">De bevinding in het rapport</a></p></li>',
        pr_card(rep["ds"], "ds", "In het designsysteem",
                f'Uit deze pull request: het menu, {rep["ds"]["diff"][0]["path"]}, +{rep["ds"]["diff"][0]["added"]}'),
        f'<li class="pf-card pf-c-release" data-card="release"><p class="pf-c-kind">Release</p><h3>{escape(rep["release"]["name"])}</h3>'
        f'<p class="pf-pr-meta">{day(rep["release"]["date"])}</p><p>Uit de changelog:</p><blockquote lang="en">{escape(rep["release"]["line"])}</blockquote>'
        f'<p><a href="{rep["release"]["url"]}">Wat er veranderde in 0.13.2</a></p></li>',
    ]
    out += [pr_card(c, f"site-{c['number']}", "In de site") for c in rep["site"]]
    v = rep["version"]
    notes = "".join(f"<li><span>{escape(n[0])}</span> {escape(n[1])}</li>" for n in v["notes"])
    out.append(f'<li class="pf-card pf-c-release" data-card="version"><p class="pf-c-kind">Release van de site, {v["time"][:5]}</p><h3>{escape(v["name"])}</h3>'
               f'<ul class="pf-notes">{notes}</ul><p><a href="{v["url"]}">NeRDS {escape(v["name"][6:])} op GitHub</a></p></li>')
    out.append("</ol></div>")
    page = index.read_text()
    start, end = page.index(DESK_START) + len(DESK_START), page.index(DESK_END)
    index.write_text(page[:start] + "\n" + "\n".join(out) + "\n" + page[end:])



TRANSCRIPT_START, TRANSCRIPT_END = "<!-- transcript:start -->", "<!-- transcript:end -->"


def write_transcript(index: Path) -> None:
    """What the voice says, in order, as text in the page under "Wat de stem zegt": to read along, or
    instead of listening, also without JavaScript.

    The voice is made by site-proef-stem.py into afgespeeld/stem/draaiboek.json. Without that file the
    section stays empty."""
    from html import escape
    script = index.parent / "stem" / "draaiboek.json"
    out = []
    if script.exists():
        lines = [l for l in json.loads(script.read_text())["lines"] if l.get("spoken")]
        out.append("<ol>")
        out += [f"<li>{escape(l['spoken'])}</li>" for l in lines]
        out.append("</ol>")
    page = index.read_text()
    start, end = page.index(TRANSCRIPT_START) + len(TRANSCRIPT_START), page.index(TRANSCRIPT_END)
    index.write_text(page[:start] + "\n" + "\n".join(out) + "\n" + page[end:])


def stamp_versions(index: Path) -> None:
    """Put the start of the hash of each script and stylesheet of the replay in its address on the page,
    so that an ordinary reload always gets the current one. Run again after changing one of them."""

    def stamp(match: re.Match[str]) -> str:
        file = index.parent / match.group(2)
        if not file.is_file():
            return match.group(0)
        return f"{match.group(1)}{match.group(2)}?v={hashlib.sha256(file.read_bytes()).hexdigest()[:10]}{match.group(4)}"

    page = index.read_text()
    index.write_text(re.sub(r'(<script\b[^>]*\bsrc="|<link\b[^>]*\brel="stylesheet"[^>]*\bhref=")([^":?#]+\.(?:js|css))(\?v=[0-9a-f]+)?(")', stamp, page))


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--stamp":
        index = Path(sys.argv[2]).expanduser() / "afgespeeld" / "index.html"
        write_transcript(index)
        stamp_versions(index)
        sys.exit(0)
    if len(sys.argv) != 5:
        sys.exit("usage: site-proef.py <run-dir> <site-dir> <design-system clone> <NeRDS clone>\n       site-proef.py --stamp <site-dir>   (transcript from the voice script, then the versions)")
    main(*(Path(a).expanduser() for a in sys.argv[1:5]))
