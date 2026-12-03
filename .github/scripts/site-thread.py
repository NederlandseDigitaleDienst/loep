# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=11"]
# ///
"""Pull the finding the landing page follows out of a sealed run.

The landing page follows one finding of the audit of our own site, from the
sentence in the report back to the observations under it. The finding is the
one where the two agents disagreed: the judge passed criterion 2.4.3 after one
Tab in the menu Meer opties, the checker pressed Tab three times and failed it.
Every number, time, quote and record the page shows comes from the run. This
script reads them from the run, writes them to site/data/bevinding.json together
with two screenshots the agents took, and checks that every value it wrote also
appears in site/index.html, so a page that drifts from the run fails here.

The run may be packed (gepakt.loep). The archive is only read, never changed.

Usage:
  uv run .github/scripts/site-thread.py <run-dir> <site-dir>   # write the JSON and images, then check
  uv run .github/scripts/site-thread.py --check <site-dir>     # check the page against the committed JSON
"""

import gzip
import io
import json
import re
import struct
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from PIL import Image

CRITERION = "2.4.3"
JUDGE = "b-243"
CHECKER = "v-243"
ZONE = ZoneInfo("Europe/Amsterdam")
# The judge's Tab, the checker's Tab, and the checker's look at the code order.
JUDGE_TAB, JUDGE_LOOK = "0046", "0047"
CHECK_OPEN, CHECK_TAB, CHECK_LOOK, CHECK_ORDER = "0042", "0043", "0044", "0048"
RECHECK_TAB = "0006"
# The top of the page at 700 pixels wide: the header with the open menu.
SHOT_BOX = (0, 0, 700, 210)
SHOTS = {f"{JUDGE}/{JUDGE_LOOK}.png": "focus-beoordelaar.webp", f"{CHECKER}/{CHECK_LOOK}.png": "focus-controleur.webp"}
# Code-order stops shown in the table: the menu button, then the end of the page.
ORDER_HEAD = (4,)
ORDER_TAIL = 4  # the last four stops


def read_json(path: Path):
    return json.loads(path.read_text())


class Run:
    """A run folder, with files that went into gepakt.loep read from the archive."""

    def __init__(self, root: Path):
        self.root = root
        self.index = None
        archive = root / "gepakt.loep"
        if archive.exists():
            self.archive = archive.open("rb")
            header = self.archive.read(24)
            if header[:8] != b"LOEPPAK1":
                sys.exit(f"{archive} is not a loep archive")
            offset, length = struct.unpack("<QQ", header[8:24])
            self.archive.seek(offset)
            self.index = json.loads(gzip.decompress(self.archive.read(length)))["files"]

    def read(self, name: str) -> bytes:
        path = self.root / name
        if path.exists():
            return path.read_bytes()
        if self.index is None or name not in self.index:
            sys.exit(f"{name} is not in the run")
        _, offset, stored, _, compressed = self.index[name]
        self.archive.seek(offset)
        data = self.archive.read(stored)
        return gzip.decompress(data) if compressed else data

    def json(self, name: str):
        return json.loads(self.read(name))


def local(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone(ZONE)


def clock(stamp: str) -> str:
    return local(stamp).strftime("%H:%M")


def number(value: int) -> str:
    return f"{value:,}".replace(",", ".")


def sentence(text: str, start: str) -> str:
    """The sentence in text that starts with start."""
    return next(s.strip() for s in re.split(r"(?<=\.) ", text) if s.strip().startswith(start))


def stops(observation: dict) -> list[str | None]:
    """Where each Tab of a tab command landed; None is outside the page."""
    return [None if s.get("outside") else s["text"] for s in observation["result"]["stops"]]


def record(observation: dict) -> str:
    """The observation as the page prints it, whole."""
    text = json.dumps(observation, ensure_ascii=False, indent=2)
    if "<" in text or "&" in text:
        sys.exit(f"{observation['id']} needs escaping before it can go into the page")
    return text


def tab(observation: dict, before: dict) -> dict:
    return {
        "id": observation["id"],
        "at": clock(observation["time"]),
        "command": f"{observation['command']} {' '.join(observation['args'])}",
        "viewport": observation["page"]["viewport"],
        "from": before["result"]["focus"]["text"],
        "stops": stops(observation),
    }


def extract(run: Run) -> dict:
    final = read_json(run.root / "verdicts" / CRITERION / "final.json")
    judged = read_json(run.root / "verdicts" / CRITERION / "oordeel.json")
    evaluation = read_json(run.root / "evaluation.json")
    criterion = next(c for c in evaluation["criteria"] if c["id"] == CRITERION)
    report_finding = criterion["findings"][0]
    defect = next(d for d in evaluation["defects"] if report_finding["id"] in d["findingIds"])
    decision = read_json(run.root / "besluiten" / f"{defect['id']}.json")

    judge_session = run.json(f"observations/{JUDGE}/session.json")
    judge_tab = run.json(f"observations/{JUDGE}/{JUDGE_TAB}.json")
    judge_before = run.json(f"observations/{JUDGE}/{int(JUDGE_TAB) - 1:04d}.json")
    check_session = run.json(f"observations/{CHECKER}/session.json")
    check_open = run.json(f"observations/{CHECKER}/{CHECK_OPEN}.json")
    check_tab = run.json(f"observations/{CHECKER}/{CHECK_TAB}.json")
    order = run.json(f"observations/{CHECKER}/{CHECK_ORDER}.json")
    sequence = order["result"]["methods"][0]["result"]["sequence"]
    middle = [s for s in sequence if ORDER_HEAD[-1] < s["index"] <= len(sequence) - ORDER_TAIL]

    recheck_dir = sorted((run.root / "rechecks" / report_finding["id"]).iterdir())[0]
    recheck_at = recheck_dir.name[:11] + recheck_dir.name[11:].replace("-", ":", 2)
    outcome = read_json(recheck_dir / "uitkomst.json")
    recheck_session = outcome["session"]
    recheck_tab = read_json(recheck_dir / "observations" / recheck_session / f"{RECHECK_TAB}.json")
    recheck_before = read_json(recheck_dir / "observations" / recheck_session / f"{int(RECHECK_TAB) - 1:04d}.json")

    steps = read_json(run.root / "manifest.json")["steps"]
    evaluates = [s["at"] for s in steps if s["command"] == "evaluate"]
    tasks = [s["at"] for s in steps if s["command"] == "tasks"]
    signature = read_json(run.root / "signed" / "signature.json")

    inventory = read_json(run.root / "inventory.json")["pages"]
    contrast = read_json(run.root / "contrast.json")
    names = list(run.index or {}) + [str(p.relative_to(run.root)) for p in (run.root / "observations").glob("*/*.json")]
    observations = sorted({n for n in names if re.fullmatch(r"observations/[^/]+/\d{4}\.json", n)})

    menu_note = next(o for o in judged["observations"] if "Meer opties" in o["checkedNl"])
    return {
        "run": {"site": "nerds.digitaledienst.overheid.nl", "date": "2026-10-29", "seal": signature["sealSha256"]},
        "finding": {
            "id": report_finding["id"],
            "criterion": CRITERION,
            "criterionTitle": criterion["titleNl"],
            "title": report_finding["titleNl"],
            "severity": final["findings"][0]["severity"],
            "outcome": final["outcome"],
            "reportSentence": criterion["summaryNl"],
            "observed": report_finding["observedNl"],
            "defect": defect["id"],
        },
        "judge": {
            "session": JUDGE,
            "start": clock(judge_session["startedAt"]),
            "commands": judge_session["commands"],
            "outcome": final["verification"]["judgeOutcome"],
            "summary": judged["summaryNl"],
            "menuNote": sentence(menu_note["observedNl"], "Meer opties:"),
            "tab": tab(judge_tab, judge_before),
            "look": f"{JUDGE}-{JUDGE_LOOK}",
            "record": record(judge_tab),
        },
        "check": {
            "session": CHECKER,
            "start": clock(check_session["startedAt"]),
            "commands": check_session["commands"],
            "outcome": final["outcome"],
            "attack": sentence(final["verification"]["attackNl"], "Daarna"),
            "tab": tab(check_tab, check_open),
            "look": f"{CHECKER}-{CHECK_LOOK}",
            "record": record(check_tab),
        },
        "order": {
            "id": order["id"],
            "at": clock(order["time"]),
            "total": len(sequence),
            "rows": [
                {"index": s["index"], "text": s["text"], "y": s["box"]["y"], "menu": s["path"][0].startswith("#nldd-menu")}
                for s in sequence
                if s["index"] in ORDER_HEAD or s["index"] > len(sequence) - ORDER_TAIL
            ],
            "middle": {"from": middle[0]["index"], "to": middle[-1]["index"], "yFrom": min(s["box"]["y"] for s in middle), "yTo": max(s["box"]["y"] for s in middle)},
        },
        "recheck": {
            "session": recheck_session,
            "start": clock(recheck_at),
            "outcome": outcome["findings"][0]["outcome"],
            "tab": tab(recheck_tab, recheck_before),
            "menuClosed": recheck_tab["result"]["expandedAfter"] == 0,
        },
        "decision": {
            "planned": clock(decision["previous"][0]["decidedAt"]),
            "decided": clock(decision["decidedAt"]),
            "decision": decision["decision"],
            "what": decision["whatNl"].split(";")[0],
        },
        "day": {
            "start": clock(steps[0]["at"]),
            "agentsFrom": clock(tasks[0]),
            "agentsUntil": clock(tasks[-1]),
            "report": clock(evaluates[0]),
            "signed": clock(signature["signedAt"]),
        },
        "figures": {
            "pages": len(inventory),
            "observations": len(observations),
            "sessions": len({n.split("/")[1] for n in observations}),
            "contrast": sum(len(p["measurements"]) for p in contrast),
            "criteria": len(evaluation["criteria"]),
            "open": sum(c["outcome"] == "cantTell" for c in evaluation["criteria"]),
            "signatures": 1,
        },
    }


def shown(data: dict) -> list[str]:
    """The values the page has to show, written as the page writes them."""
    f, j, c, o, r, d, day, n = (data[k] for k in ("finding", "judge", "check", "order", "recheck", "decision", "day", "figures"))
    values = [
        f["title"], f["criterionTitle"], f"Ernst {f['severity']}",
        j["session"], j["start"], j["menuNote"], j["tab"]["id"], j["tab"]["command"], j["look"], j["record"],
        c["session"], c["start"], c["attack"], c["tab"]["id"], c["tab"]["command"], c["look"], c["record"],
        o["id"], o["at"], f"van {o['total']}", f"{o['middle']['from']} tot en met {o['middle']['to']}", f"{o['middle']['yFrom']} tot {o['middle']['yTo']}",
        r["session"], r["start"], r["tab"]["id"],
        f"{d['decided']}: {d['decision']}", d["what"], d["planned"],
        day["start"], day["agentsFrom"], day["agentsUntil"], day["report"], day["signed"],
        f"{n['pages']} pagina's", number(n["observations"]), number(n["contrast"]), f"{n['criteria']} oordelen", f"{n['open']} open",
    ]
    for t in (j["tab"], c["tab"], r["tab"]):
        values += [s for s in t["stops"] if s] + [t["from"], f"{t['viewport']['width']} pixels breed"]
    for row in o["rows"]:
        values += [f">{row['index']}<", f">{row['y']}<"]
    return values


def check(site: Path) -> None:
    data = read_json(site / "data" / "bevinding.json")
    html = (site / "index.html").read_text()
    page = " ".join(html.split())
    text = " ".join(re.sub(r"<[^>]+>", " ", html).split())  # the words a reader sees, without markup
    missing = [value for value in shown(data) if " ".join(value.split()) not in page and " ".join(value.split()) not in text]
    if missing:
        sys.exit("index.html no longer shows these values from the run:\n  " + "\n  ".join(v[:120] for v in missing))
    print(f"index.html shows all {len(shown(data))} values from the run")


def main() -> None:
    if sys.argv[1:2] == ["--check"]:
        check(Path(sys.argv[2]))
        return
    run, site = Path(sys.argv[1]).expanduser(), Path(sys.argv[2])
    reader = Run(run)
    data = extract(reader)
    (site / "data").mkdir(exist_ok=True)
    (site / "data" / "bevinding.json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    for source, target in SHOTS.items():
        image = Image.open(io.BytesIO(reader.read("observations/" + source))).convert("RGB").crop(SHOT_BOX)
        image.save(site / "img" / target, "WEBP", quality=86, method=6)
    check(site)


if __name__ == "__main__":
    main()
