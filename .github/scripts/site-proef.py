# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=11"]
# ///
"""Pull what the trial replay needs out of a run: site/proef/data.js.

The trial plays the audit of 29 October on a copy of the site as it was that day
(NeRDS 0.3.11, built from its source, in site/proef/nerds-0.3.11/) and, for the
repair, on the version that fixed it (0.3.14). This script only reads the run.
Everything in data.js comes from it: the steps and their times, the Tab stops and
contrast measurements with their boxes, every command of an agent with its time,
the recipe the explorer recorded, the verdicts, and the recheck.

Usage: uv run .github/scripts/site-proef.py <run-dir> <site-dir>
"""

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

TRACK = ["home-80e5c5fe", "over-nerds-362505fb", "richtlijnen-d8bc4dbe", "richtlijnen-algoritmen-645ec728", "richtlijnen-open-source-8e7b79a6"]
STEP_NAMES = {
    "inventory": "Pagina's vinden", "sample": "Steekproef", "explore": "Verkennen", "check-site": "Recepten naspelen",
    "collect": "Meten", "contrast": "Contrast", "states": "Toestanden", "documents": "Documenten", "gate": "Poort",
    "tasks": "Taken", "evaluate": "Rapport",
}
RECIPE = "process-feedback"


def main(run_dir: Path, site: Path) -> None:
    run = Run(run_dir)
    steps = run.json("manifest.json")["steps"]
    t0 = local(steps[0]["startedAt"])
    sec = lambda stamp: round((local(stamp) - t0).total_seconds(), 3)

    sample = run.json("sample.json")["items"]
    number = {item["slug"]: i + 1 for i, item in enumerate(sample)}
    by_url = {item["url"].split("#")[0]: item["slug"] for item in sample}
    title = lambda item: re.sub(r"\s+-\s+NeRDS.*$", "", item["title"]).strip()

    # Steps in their real order. The two gates, the task rounds and the walks are named from what they did.
    out_steps = [{"command": s["command"], "name": STEP_NAMES.get(s["command"], s["command"]), "from": sec(s["startedAt"]), "to": sec(s["at"])} for s in steps]

    # Pages on the track, with their Tab stops and contrast measurements where the run placed them.
    track = []
    contrast = run.json("contrast.json")
    for slug in TRACK:
        item = next(i for i in sample if i["slug"] == slug)
        stops = []
        for variant, label in (("", "licht"), ("-dark", "donker"), ("-narrow", "smal")):
            for s in run.json(f"pages/{slug}/probes/tabwalk{variant}.json")["stops"]:
                b = s["box"]
                stops.append({"v": label, "box": [b["x"], b["y"], b["width"], b["height"]], "text": (s.get("text") or s.get("ariaLabel") or "")[:40], "tag": s["tag"],
                              "visible": bool(s.get("focusVisible")), "compared": not s.get("focusNotMeasured"), "ratio": s.get("indicatorRatio")})
        measures = []
        for block in (b for b in contrast if b["slug"] == slug):
            where = ("licht" if block["scheme"] == "light" else "donker") + (" 320" if "width" in block else " 1280")
            for kind, label in (("measurements", "tekst"), ("controls", "bediening"), ("graphics", "beeld")):
                for m in block[kind]:
                    b = m["box"]
                    measures.append({"at": where, "kind": label, "box": [b["x"], b["y"], b["width"], b["height"]], "text": (m.get("text") or "")[:40], "outcome": m["outcome"],
                                     "ratio": m.get("ratio"), "required": m.get("required"), "fg": m.get("foreground"), "bg": m.get("background")})
        path = item["url"].split("nerds.digitaledienst.overheid.nl", 1)[1].split("#")[0]
        track.append({"slug": slug, "n": number[slug], "title": title(item), "path": path, "stops": stops, "contrast": measures})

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
        if o["command"] == "voiceover":
            methods = result.get("methods") or [{}]
            spoken = (methods[0].get("result") or {}).get("spoken") or []
            said = spoken[0] if spoken else None
        arg = " ".join(str(a) for a in o.get("args") or [])[:32]
        raw.append((sec(o["time"]), o["session"], o["command"], arg, number.get(slug, 0), (o.get("page") or {}).get("viewport", {}).get("width"), o.get("error") is not None, said, o["id"]))
    raw.sort()
    commands = [list(r) for r in raw]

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
        "contrast": {"page": TRACK.index("richtlijnen-algoritmen-645ec728"), "text": "beschikbaar"},
        "judge": {"id": "b-243-0046", "at": ids["b-243-0046"][0], "stops": ["Feedback", "GitHub"]},
        "check": {"id": "v-243-0043", "at": ids["v-243-0043"][0], "stops": ["Feedback", "GitHub", None, "Ga direct naar de inhoud"]},
        "finding": {"title": finding["titleNl"], "evidence": [e for e in carrying["evidence"] if e in ids], "at": next(c["check"][0] for c in criteria if c["id"] == "2.4.3")},
        "recheck": {"at": sec(recheck["time"]), "version": "0.3.14", "stops": ["Feedback", "GitHub", "Richtlijnen", "Bekijken"], "observed": json.loads((recheck_dir / "uitkomst.json").read_text())["findings"][0]["observedNl"]},
        "report": next(s for s in reversed(out_steps) if s["command"] == "evaluate" and s["from"] < sec(signature["signedAt"]))["to"],
        "signed": sec(signature["signedAt"]),
        "seal": signature["sealSha256"],
    }

    # The pages show their own sender in the frame; our lines do not repeat the name of a ministry.
    def scrub(value):
        if isinstance(value, str):
            return re.sub(r"[Mm]inisterie\b.*", "(afzender van de site)", value)
        if isinstance(value, list):
            return [scrub(v) for v in value]
        if isinstance(value, dict):
            return {k: scrub(v) for k, v in value.items()}
        return value

    data = {"t0": t0.strftime("%H:%M:%S"), "date": t0.strftime("%Y-%m-%d"), "steps": out_steps, "track": track, "commands": commands, "recipe": recipe_out, "criteria": criteria, "moments": moments}
    data = scrub(data)
    (site / "proef" / "data.js").write_text("window.loepProef = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n")
    print(f"proef/data.js: {len(track)} pages, {sum(len(p['stops']) for p in track)} Tab stops, {sum(len(p['contrast']) for p in track)} contrast measurements, {len(commands)} commands, {len(criteria)} criteria")


if __name__ == "__main__":
    main(Path(sys.argv[1]).expanduser(), Path(sys.argv[2]))
