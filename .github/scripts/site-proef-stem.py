# /// script
# requires-python = ">=3.11"
# dependencies = ["playwright>=1.45"]
# ///
"""The spoken narrator of the trial replay: one sound fragment per line of the script.

The script of the narrator is the object BOOK in site/afgespeeld/proef.js. Every point there has one or
more lines: the caption that is shown, the moment it comes (`at`, and `after` within a hold), and
room for a recorded voice (`spoken`, `seconds`). What the voice says is written in
site/afgespeeld/stem/tekst.json, per point a list with one entry per line of that point:

    "judge": [{"text": "clean transcript", "say": "how the voice says it (optional)",
               "subs": ["first caption", {"text": "next caption", "from": "words in say where it starts"}]}],
    "sample": [null]                      # a deliberate silence

This script reads BOOK from the page itself when it runs (in a headless Chrome on a local copy of
site/), so new points come along by themselves. It reports points without text and texts without a
point. Then it makes every fragment, trims silence, levels the loudness, and writes:

    site/afgespeeld/stem/<id>.mp3          the first line of a point (<id>-2.mp3 for its second line, ...)
    site/afgespeeld/stem/draaiboek.json    per line: id, at, subtitle, spoken, file, seconds

Usage:
    uv run .github/scripts/site-proef-stem.py --voice say                   # the Mac voice, no credit
    uv run .github/scripts/site-proef-stem.py --voice elevenlabs --dry-run  # what would be asked, nothing sent
    uv run .github/scripts/site-proef-stem.py --voice elevenlabs            # the cloned voice

The cache lives in .voice/ at the root of the work tree (add `.voice/` to .gitignore). A line that
did not change is not asked again. ElevenLabs is called at most --budget times in total, counted in
.voice/elevenlabs-calls.json across runs, and at most 3 at once (what the subscription allows). On
an error from the service the run stops; it does not retry.

The key is read from the environment (ELEVENLABS_API_KEY) or from --env-file. It is never printed.
The voice of the clone comes from the same place (ELEVENLABS_VOICE_ID).
"""

import argparse
import concurrent.futures
import contextlib
import functools
import hashlib
import http.server
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SITE = ROOT / "site"
OUT = SITE / "afgespeeld" / "stem"
SOURCE = OUT / "tekst.json"
CACHE = ROOT / ".voice"
CALLS = CACHE / "elevenlabs-calls.json"

# The voice of the clone is read like the key, from ELEVENLABS_VOICE_ID in the environment or the
# --env-file. It is not in the repository: the clone is of a person's own voice.
VOICE_ID = None
MODEL = "eleven_v4"
SETTINGS = {"stability": 0.5, "similarity_boost": 0.8, "style": 0.0, "use_speaker_boost": True, "speed": 1.0}
MAC_VOICE, MAC_RATE = "Xander", "175"
AT_ONCE = 3
KEEP_SILENCE = 0.12  # seconds of silence kept at each end of a fragment
LOUDNESS = -16.0     # LUFS
BITRATE = "64k"      # mono speech
# A fragment far outside this pace is probably cut off or padded. The Mac voice speaks faster.
WORDS_PER_SECOND = {"elevenlabs": (2.5, 3.5), "say": (2.2, 4.5)}


class Stop(Exception):
    """The service refused or failed: stop everything, do not retry."""


# --- the script of the narrator, read from the page ---------------------------------------------

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@contextlib.contextmanager
def serve(directory: Path):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(directory)))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()


def read_book() -> list[dict]:
    """BOOK as the page builds it: every point with its time and its lines, in the order they come."""
    from playwright.sync_api import sync_playwright

    with serve(SITE) as base, sync_playwright() as p:
        # The installed Chrome: nothing is downloaded.
        browser = p.chromium.launch(channel="chrome", headless=True)
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(f"{base}/afgespeeld/", wait_until="load")
            try:
                page.wait_for_function("window.loepProef && window.loepProef.book", timeout=30000)
            except Exception:
                raise SystemExit("BOOK niet gevonden op de pagina" + (": " + errors[0] if errors else ""))
            book = page.evaluate("""() => Object.entries(window.loepProef.book).map(([id, b]) => ({
                id, at: b.at == null ? null : b.at, hold: b.hold === undefined ? null : b.hold,
                lines: b.lines.map(l => ({ after: l.after, text: l.text }))
            }))""")
        finally:
            browser.close()
    # In the order of the replay; a point without a time keeps its place at the end.
    # A line outside the holds that shares its time with a hold comes first: the hold starts just after.
    return sorted(book, key=lambda b: (b["at"] is None, b["at"] or 0, b["hold"] is not None))


def load_text(book: list[dict]) -> tuple[list[dict], list[str]]:
    """Every line of BOOK with what the voice says on it, and the problems found on the way."""
    source = json.loads(SOURCE.read_text()) if SOURCE.exists() else {}
    problems = []
    ids = {b["id"] for b in book}
    for extra in sorted(set(source) - ids):
        problems.append(f"tekst zonder punt in BOOK: {extra}")
    lines = []
    for b in book:
        entries = source.get(b["id"])
        if entries is None:
            problems.append(f"punt in BOOK zonder tekst: {b['id']}")
            entries = []
        if entries and len(entries) != len(b["lines"]):
            problems.append(f"{b['id']}: BOOK heeft {len(b['lines'])} regel(s), tekst.json {len(entries)}")
        for i, line in enumerate(b["lines"]):
            entry = entries[i] if i < len(entries) else None
            text = (entry or {}).get("text", "").strip()
            lines.append({
                "id": b["id"], "line": i, "at": b["at"], "hold": b["hold"], "after": line["after"],
                "subtitle": line["text"], "spoken": text or None,
                "say": ((entry or {}).get("say") or text).strip() or None,
                # The captions on screen for a spoken line: the same words, shortened, in the same order.
                "subs_source": (entry or {}).get("subs") or [],
                "subs": None,
                "file": None, "seconds": None,
            })
    return lines, problems


def file_name(line: dict) -> str:
    return f"{line['id'].lower()}{'' if line['line'] == 0 else '-' + str(line['line'] + 1)}.mp3"


# --- sound ----------------------------------------------------------------------------------------

def run(*args, **kw):
    return subprocess.run([str(a) for a in args], check=True, **kw)


def duration(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True, check=True).stdout
    return float(out.strip())


# English loanwords the cloned voice says in English: IPA between slashes, which eleven_v4 reads.
# Only the text sent to ElevenLabs changes; captions and tekst.json keep the plain word.
# Off by default: the Dutch "agent" sounded better. --english-agent turns it on.
ENGLISH_AGENT = [(re.compile(r"\bagents\b", re.I), "/ˈeɪdʒənts/"), (re.compile(r"\bagent\b", re.I), "/ˈeɪdʒənt/")]
PRONOUNCE: list = []


def pronounce(text: str) -> str:
    for pattern, ipa in PRONOUNCE:
        text = pattern.sub(ipa, text)
    return text


def cache_key(voice: str, say: str, previous: str, following: str) -> str:
    parts = [voice, VOICE_ID, MODEL, SETTINGS, pronounce(say), pronounce(previous), pronounce(following)] if voice == "elevenlabs" else [voice, MAC_VOICE, MAC_RATE, say]
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()[:20]


def env_value(name: str, env_file: Path) -> str | None:
    value = os.environ.get(name)
    if not value and env_file.exists():
        for row in env_file.read_text().splitlines():
            if row.strip().startswith(name + "="):
                value = row.split("=", 1)[1].strip().strip('"').strip("'")
    return value or None


def api_key(env_file: Path) -> str | None:
    return env_value("ELEVENLABS_API_KEY", env_file)


class Budget:
    """Calls to ElevenLabs, counted across runs; the count goes up before the call is made."""

    def __init__(self, limit: int):
        self.limit = limit
        self.lock = threading.Lock()
        self.used = json.loads(CALLS.read_text())["calls"] if CALLS.exists() else 0

    def take(self):
        with self.lock:
            if self.used >= self.limit:
                raise Stop(f"budget op: {self.used} van {self.limit} aanroepen gedaan")
            self.used += 1
            CALLS.write_text(json.dumps({"calls": self.used}))


def synthesize(voice: str, say: str, previous: str, following: str, raw: Path, key: str | None, budget: Budget | None):
    if voice == "say":
        run("say", "-v", MAC_VOICE, "-r", MAC_RATE, "-o", raw.with_suffix(".aiff"), say)
        raw.with_suffix(".aiff").rename(raw)
        return
    budget.take()
    say, previous, following = pronounce(say), pronounce(previous), pronounce(following)
    body = {"text": say, "model_id": MODEL, "language_code": "nl", "voice_settings": SETTINGS}
    if previous:
        body["previous_text"] = previous
    if following:
        body["next_text"] = following
    request = urllib.request.Request(
        f"https://api.elevenlabs.io/v1/text-to-speech/{VOICE_ID}?output_format=mp3_44100_128",
        data=json.dumps(body).encode(), headers={"xi-api-key": key, "content-type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            raw.write_bytes(response.read())
    except urllib.error.HTTPError as error:
        detail = error.read().decode(errors="replace")[:300].replace(key, "<sleutel>")
        raise Stop(f"ElevenLabs gaf HTTP {error.code}: {detail}")
    except urllib.error.URLError as error:
        raise Stop(f"ElevenLabs niet bereikt: {error.reason}")


def trimmed(voice: str, say: str, previous: str, following: str, key: str | None, budget: Budget | None) -> Path:
    """The fragment as the voice gave it, with the silence at both ends cut back: cached."""
    wav = CACHE / voice / f"{cache_key(voice, say, previous, following)}.wav"
    if wav.exists():
        return wav
    wav.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / "raw"
        synthesize(voice, say, previous, following, raw, key, budget)
        cut = f"silenceremove=start_periods=1:start_threshold=-50dB:start_silence={KEEP_SILENCE}"
        run("ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", raw, "-af", f"{cut},areverse,{cut},areverse",
            "-ar", "44100", "-ac", "1", Path(tmp) / "out.wav")
        (Path(tmp) / "out.wav").rename(wav)
    return wav


def level(wav: Path, mp3: Path):
    """Every fragment on the same loudness, as a mono mp3 for speech.

    The ends are trimmed once more, a little stricter than in the cache: a soft hum between -50 and
    -45 dB stayed behind on some fragments. The loudness is measured (EBU R128) and set with one
    plain gain and a limiter: loudnorm itself falls back to dynamic mode on clips under 3 seconds
    and left those about 3 dB too quiet.
    """
    cut = f"silenceremove=start_periods=1:start_threshold=-45dB:start_silence={KEEP_SILENCE}"
    trim = f"{cut},areverse,{cut},areverse"
    probe = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-i", str(wav), "-af",
                            f"{trim},ebur128", "-f", "null", "-"],
                           capture_output=True, text=True, check=True).stderr
    measured = float(re.findall(r"^\s+I:\s+(-?[\d.]+) LUFS", probe, re.M)[-1])
    gain = LOUDNESS - measured
    run("ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", wav,
        "-af", f"{trim},volume={gain:.2f}dB,alimiter=limit=0.84:level=false",
        "-ar", "44100", "-ac", "1", "-c:a", "libmp3lame", "-b:a", BITRATE, mp3)


def pauses(mp3: Path) -> list[float]:
    """Where the voice starts again after a short pause, in seconds into the fragment."""
    out = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-i", str(mp3), "-af",
                          "silencedetect=n=-40dB:d=0.12", "-f", "null", "-"],
                         capture_output=True, text=True, check=True).stderr
    return [float(x) for x in re.findall(r"silence_end: ([\d.]+)", out)]


def timed_captions(line: dict, mp3: Path) -> list[dict] | None:
    """The captions of a line with the moment each one comes, estimated from the fragment.

    A caption after the first names the words of the spoken form where it starts ("from"). Its time
    is that place as a share of the spoken form, times the length of the fragment, moved to the
    nearest pause in the voice if one lies within 0.6 s: a new caption then comes with a new phrase.
    """
    source = line["subs_source"]
    if not source:
        return None
    say, total = line["say"].lower(), line["seconds"]
    breaks = pauses(mp3)
    captions, last = [], -1.0
    for i, entry in enumerate(source):
        text = entry if isinstance(entry, str) else entry["text"]
        at = 0.0
        if i:
            anchor = entry.get("from", "") if isinstance(entry, dict) else ""
            place = say.find(anchor.lower()) if anchor else -1
            if place < 0:
                print(f"let op: {line['id']}.{line['line'] + 1}: ondertitel zonder plek in de zin: {text}")
                place = int(len(say) * i / len(source))
            at = total * place / len(say)
            near = [b for b in breaks if abs(b - at) <= 0.6]
            if near:
                at = min(near, key=lambda b: abs(b - at))
        if at <= last:
            print(f"let op: {line['id']}.{line['line'] + 1}: ondertitels niet op volgorde bij: {text}")
        if len(text) > 64:
            print(f"let op: {line['id']}.{line['line'] + 1}: ondertitel van {len(text)} tekens: {text}")
        captions.append({"at": round(at, 2), "text": text})
        last = at
    return captions


# --- the run --------------------------------------------------------------------------------------

def write_book_js(out: Path):
    """The same script as a plain script, which loads where fetch may be refused. Each fragment carries
    the start of its hash, so a fragment recorded again under the same name is not played from a cache."""
    book = json.loads((out / "draaiboek.json").read_text())
    for line in book["lines"]:
        if line.get("file") and (out / line["file"]).is_file():
            line["hash"] = hashlib.sha256((out / line["file"]).read_bytes()).hexdigest()[:10]
    (out / "draaiboek.js").write_text("window.loepVoiceBook = " + json.dumps(book, ensure_ascii=False, separators=(",", ":")) + ";\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--voice", choices=["say", "elevenlabs"], default="say")
    parser.add_argument("--english-agent", action="store_true", help="say agent and agents in English (IPA); off by default")
    parser.add_argument("--dry-run", action="store_true", help="show what would be made and asked, make and ask nothing")
    parser.add_argument("--show-book", action="store_true", help="print the points of BOOK and stop")
    parser.add_argument("--budget",type=int, default=80, help="calls to ElevenLabs in total, across runs")
    parser.add_argument("--book-js", action="store_true", help="write draaiboek.js from draaiboek.json and stop")
    parser.add_argument("--only", help="comma-separated lines to make, as id (its first line) or id.N; no draaiboek.json then")
    parser.add_argument("--out", type=Path, default=OUT, help="where the fragments go")
    parser.add_argument("--env-file", type=Path, default=CACHE / ".env")
    args = parser.parse_args()
    if args.english_agent:
        PRONOUNCE.extend(ENGLISH_AGENT)

    if args.book_js:
        write_book_js(args.out)
        return
    book = read_book()
    if args.show_book:
        for b in book:
            for i, line in enumerate(b["lines"]):
                at = "-" if b["at"] is None else f"{b['at']:.1f}"
                print(f"{b['id']}.{i + 1}\tat {at}\thold {b['hold']}\tafter {line['after']}\t{line['text']}")
        return
    lines, problems = load_text(book)
    for p in problems:
        print("let op:", p)
    spoken = [l for l in lines if l["say"]]
    # Each line knows the one before and after it, for the intonation.
    context = {}
    for i, l in enumerate(spoken):
        context[id(l)] = (spoken[i - 1]["say"] if i else "", spoken[i + 1]["say"] if i + 1 < len(spoken) else "")

    # A sample of a few lines keeps the context of the whole script, so the full set reuses it from the cache.
    if args.only:
        wanted = [w.strip() for w in args.only.split(",") if w.strip()]
        tags = {f"{l['id']}.{l['line'] + 1}": l for l in spoken}
        unknown = [w for w in wanted if (w if "." in w else w + ".1") not in tags]
        if unknown:
            raise SystemExit(f"geen gesproken regel: {', '.join(unknown)}")
        chosen = {id(tags[w if "." in w else w + ".1"]) for w in wanted}
        spoken = [l for l in spoken if id(l) in chosen]
        lines = [l for l in lines if id(l) in chosen]

    if args.voice == "elevenlabs":
        global VOICE_ID
        VOICE_ID = env_value("ELEVENLABS_VOICE_ID", args.env_file)
        if not VOICE_ID:
            raise SystemExit("stem van de kloon ontbreekt (ELEVENLABS_VOICE_ID of --env-file)")
    CACHE.mkdir(exist_ok=True)
    todo = [l for l in spoken if not (CACHE / args.voice / f"{cache_key(args.voice, l['say'], *context[id(l)])}.wav").exists()]
    budget = key = None
    if args.voice == "elevenlabs":
        budget = Budget(args.budget)
        key = api_key(args.env_file)
        print(f"sleutel gevonden: {'ja' if key else 'nee'}; aanroepen tot nu toe: {budget.used} van {budget.limit}")
        if len(todo) > budget.limit - budget.used:
            raise SystemExit(f"te veel nieuwe zinnen: {len(todo)}, er zijn nog {budget.limit - budget.used} aanroepen over")
    if args.dry_run:
        for l in todo:
            print(f"zou vragen: {file_name(l):18} {len(l['say']):4} tekens")
        print(f"{len(spoken)} gesproken regels, {len(todo)} niet in de cache: {len(todo) if args.voice == 'elevenlabs' else 0} aanroepen naar ElevenLabs")
        return
    if args.voice == "elevenlabs" and todo and not key:
        raise SystemExit("ElevenLabs-sleutel ontbreekt (ELEVENLABS_API_KEY of --env-file)")

    stop = threading.Event()

    def job(l):
        if stop.is_set():
            return None
        try:
            return trimmed(args.voice, l["say"], *context[id(l)], key, budget)
        except Stop:
            stop.set()
            raise

    wavs, failure = {}, None
    with concurrent.futures.ThreadPoolExecutor(AT_ONCE if args.voice == "elevenlabs" else 4) as pool:
        futures = {pool.submit(job, l): l for l in spoken}
        for f in concurrent.futures.as_completed(futures):
            try:
                wav = f.result()
            except Stop as error:
                failure = failure or str(error)
                continue
            if wav:
                wavs[id(futures[f])] = wav
    if failure:
        raise SystemExit(f"gestopt: {failure}")

    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    made = set()
    for l in spoken:
        name = file_name(l)
        level(wavs[id(l)], out / name)
        l["file"] = name
        l["seconds"] = round(duration(out / name), 3)
        l["subs"] = timed_captions(l, out / name)
        made.add(name)
    for old in out.glob("*.mp3"):
        if old.name not in made:
            old.unlink()

    total = round(sum(l["seconds"] for l in spoken), 3)
    size = sum((out / n).stat().st_size for n in made)
    if not args.only:
        (out / "draaiboek.json").write_text(json.dumps({
            "voice": args.voice, "seconds": total, "fragments": len(spoken),
            "lines": [{k: l[k] for k in ("id", "line", "at", "hold", "after", "subtitle", "subs", "spoken", "file", "seconds")} for l in lines],
        }, ensure_ascii=False, indent=1) + "\n")
        write_book_js(out)

    for l in lines:
        if not l["say"]:
            print(f"{l['id']:>10}.{l['line'] + 1}   stil")
            continue
        words = len(re.findall(r"\w+", l["say"]))
        rate = words / l["seconds"]
        low, high = WORDS_PER_SECOND[args.voice]
        flag = "" if low <= rate <= high else f"  <- {rate:.1f} woorden/s"
        room = ""
        ends = l["after"] + l["seconds"]
        # The next line of the same point, if it comes before this one is done.
        following = next((m for m in lines if m["id"] == l["id"] and m["line"] == l["line"] + 1), None)
        if following and following["after"] < ends:
            room = f"  (loopt {ends - following['after']:.1f} s door in de volgende regel)"
        elif l["hold"] and ends > l["hold"]:
            room = f"  (langer dan houdmoment {l['hold']} s: eindigt op {ends:.1f})"
        print(f"{l['id']:>10}.{l['line'] + 1} {l['seconds']:6.2f} s  {words:3} woorden{flag}{room}")
        if l["seconds"] < 0.5:
            print("    let op: fragment bijna leeg")
    print(f"totaal {total:.1f} s in {len(spoken)} fragmenten, {size / 1024:.0f} kB")
    if budget:
        print(f"aanroepen naar ElevenLabs tot nu toe: {budget.used} van {budget.limit}")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        sys.exit(f"opdracht mislukt: {error.cmd[0]} ({error.returncode})")
