# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=11"]
# ///
"""Pull the finding the landing page follows out of a sealed run.

The landing page follows one finding of the audit of our own site, from the
sentence in the report back to the measured value. Every number and time it
shows comes from the run. This script reads them from the run, writes them to
site/data/bevinding.json together with the two crops the checker took, and
checks that every value it wrote also appears in site/index.html, so a page
that drifts from the run fails here.

The run may be packed (gepakt.loep). The archive is only read, never changed.

Usage:
  uv run .github/scripts/site-thread.py <run-dir> <site-dir>   # write the JSON and crops, then check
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

CRITERION = "1.4.4"
FINDING = "F1"
FLIPPED = "2.4.3"  # the criterion where the checker overturned the judge
ZONE = ZoneInfo("Europe/Amsterdam")
CROPS = {"v-144/0007.png": "citaatblok-1280.webp", "v-144/0011.png": "citaatblok-640.webp"}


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


def decimal(value: str) -> str:
    return value.replace(".", ",")


def extract(run: Run) -> dict:
    final = read_json(run.root / "verdicts" / CRITERION / "final.json")
    finding = next(f for f in final["findings"] if f["key"] == FINDING)
    evaluation = read_json(run.root / "evaluation.json")
    report_finding = next(f for c in evaluation["criteria"] if c["id"] == CRITERION for f in c["findings"])

    judge_session = run.json("observations/b-144/session.json")
    judge_zoom = run.json("observations/b-144/0045.json")
    check_session = run.json("observations/v-144/session.json")
    wide = run.json("observations/v-144/0005.json")
    narrow = run.json("observations/v-144/0010.json")
    plain = run.json("observations/v-144/0006.json")
    wide_px = wide["result"]["values"]["font-size"].removesuffix("px")
    narrow_px = narrow["result"]["values"]["font-size"].removesuffix("px")
    ratio = 2 * float(narrow_px) / float(wide_px)

    flipped = read_json(run.root / "verdicts" / FLIPPED / "final.json")
    flipped_judge = read_json(run.root / "verdicts" / FLIPPED / "oordeel.json")
    flip_judge_session = run.json("observations/b-243/session.json")
    flip_check_session = run.json("observations/v-243/session.json")

    steps = read_json(run.root / "manifest.json")["steps"]
    evaluates = [s["at"] for s in steps if s["command"] == "evaluate"]
    tasks = [s["at"] for s in steps if s["command"] == "tasks"]
    signature = read_json(run.root / "signed" / "signature.json")
    defect = next(d for d in evaluation["defects"] if report_finding["id"] in d["findingIds"])
    decision = read_json(run.root / "besluiten" / f"{defect['id']}.json")
    recheck = sorted(p.name for p in (run.root / "rechecks" / report_finding["id"]).iterdir())[0]
    recheck_at = recheck[:11] + recheck[11:].replace("-", ":", 2)

    inventory = read_json(run.root / "inventory.json")["pages"]
    contrast = read_json(run.root / "contrast.json")
    names = list(run.index or {}) + [str(p.relative_to(run.root)) for p in (run.root / "observations").glob("*/*.json")]
    observations = sorted({n for n in names if re.fullmatch(r"observations/[^/]+/\d{4}\.json", n)})
    rondgang = [read_json(p) for p in (run.root / "rondgang").glob("*.json")]
    candidates = sum(len(r["candidates"]) for r in rondgang if isinstance(r, dict) and "candidates" in r)
    findings = sum(len(c["findings"]) for c in evaluation["criteria"])

    data = {
        "run": {"site": "nerds.digitaledienst.overheid.nl", "date": "2026-10-29", "seal": signature["sealSha256"]},
        "finding": {
            "id": report_finding["id"],
            "criterion": CRITERION,
            "title": finding["titleNl"],
            "severity": finding["severity"],
            "reportSentence": final["summaryNl"],
            "observed": finding["observedNl"],
            "impact": finding["impactNl"],
        },
        "judge": {
            "session": judge_session["session"],
            "start": clock(judge_session["startedAt"]),
            "commands": judge_session["commands"],
            "zoom": {"id": judge_zoom["id"], "at": clock(judge_zoom["time"])},
            "rule": final["rule"],
            "observed": next(o["observedNl"] for o in final["observations"] if judge_zoom["id"] in o["evidence"]),
        },
        "check": {
            "session": check_session["session"],
            "start": clock(check_session["startedAt"]),
            "seconds": round((local(check_session["stoppedAt"]) - local(check_session["startedAt"])).total_seconds()),
            "commands": check_session["commands"],
            "reproduced": final["verification"]["findings"][0]["reproduced"],
            "evidence": final["verification"]["findings"][0]["evidence"],
        },
        "observations": {
            "wide": {"id": wide["id"], "viewport": wide["page"]["viewport"], "target": wide["target"]["path"][0], "fontSize": wide["result"]["values"]["font-size"]},
            "narrow": {"id": narrow["id"], "viewport": narrow["page"]["viewport"], "fontSize": narrow["result"]["values"]["font-size"]},
            "plain": {"id": plain["id"], "fontSize": plain["result"]["values"]["font-size"]},
        },
        "measured": {"wide": decimal(wide_px), "narrow": decimal(narrow_px), "expected": decimal(f"{2 * float(wide_px):.3f}"), "got": decimal(f"{2 * float(narrow_px):.3f}"), "ratio": decimal(f"{ratio:.2f}")},
        "flipped": {
            "criterion": FLIPPED,
            "judgeStart": clock(flip_judge_session["startedAt"]),
            "checkStart": clock(flip_check_session["startedAt"]),
            "judgeOutcome": flipped["verification"]["judgeOutcome"],
            "outcome": flipped["outcome"],
            "judgeSummary": flipped_judge["summaryNl"],
            "attack": flipped["verification"]["attackNl"],
            "title": flipped["findings"][0]["titleNl"],
            "severity": flipped["findings"][0]["severity"],
            "dropped": sum(len(c["dropped"]) for c in evaluation["criteria"]),
        },
        "day": {
            "start": clock(steps[0]["at"]),
            "agentsFrom": clock(tasks[0]),
            "agentsUntil": clock(tasks[-1]),
            "report": clock(evaluates[0]),
            "signed": clock(signature["signedAt"]),
            "recheck": clock(recheck_at),
            "decided": clock(decision["decidedAt"]),
            "decision": decision["decision"],
        },
        "funnel": {
            "pages": len(inventory),
            "elements": sum(p["counts"]["elements"] for p in inventory),
            "contrast": sum(len(p["measurements"]) for p in contrast),
            "observations": len(observations),
            "sessions": len({n.split("/")[1] for n in observations}),
            "candidates": candidates,
            "criteria": len(evaluation["criteria"]),
            "findings": findings,
            "defects": len(evaluation["defects"]),
            "signatures": 1,
        },
    }
    return data


def shown(data: dict) -> list[str]:
    """The values the page has to show, written as the page writes them."""
    f, j, c, o, m, x, d, n = (data[k] for k in ("finding", "judge", "check", "observations", "measured", "flipped", "day", "funnel"))
    return [
        f["title"], f["reportSentence"], j["observed"], j["zoom"]["id"], j["start"], c["start"],
        f"{c['seconds']} seconden", f"{c['commands']} commando's", *c["evidence"],
        o["wide"]["id"], o["narrow"]["id"], o["wide"]["fontSize"], o["narrow"]["fontSize"], o["wide"]["target"],
        f"{m['wide']} pixels", f"{m['narrow']} pixels", m["expected"], m["got"], f"{m['ratio']} keer",
        x["judgeSummary"], x["title"], x["judgeStart"], x["checkStart"],
        d["start"], d["agentsFrom"], d["agentsUntil"], d["report"], d["signed"], d["recheck"], d["decided"],
        number(n["elements"]), number(n["contrast"]), number(n["observations"]), str(n["sessions"]), str(n["candidates"]),
    ]


def check(site: Path) -> None:
    data = read_json(site / "data" / "bevinding.json")
    page = " ".join((site / "index.html").read_text().split())
    missing = [value for value in shown(data) if " ".join(value.split()) not in page]
    if missing:
        sys.exit("index.html no longer shows these values from the run:\n  " + "\n  ".join(missing))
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
    for source, target in CROPS.items():
        image = Image.open(io.BytesIO(reader.read("observations/" + source))).convert("RGB")
        image.save(site / "img" / target, "WEBP", quality=82, method=6)
    check(site)


if __name__ == "__main__":
    main()
