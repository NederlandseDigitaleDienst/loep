import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { handout } from "../src/commands/handout.ts";
import { checkSeal, seal } from "../src/commands/verify.ts";
import { sessionElements, contribute } from "../src/commands/contribute.ts";
import { packOlder } from "../src/commands/pack-older.ts";
import { isPacked, openPack, PACK_ARCHIVE, packRun, readPackRecord, SUMMARY_FILE, unpackRun } from "../src/lib/pack.ts";
import type { Site } from "../src/harness/backlog.ts";
import { statePath } from "../src/harness/paths.ts";
import { runSite } from "../src/harness/runner.ts";
import { updateSite } from "../src/harness/state.ts";
import { tempDir } from "./temp-dir.ts";

const cli = join(import.meta.dirname, "..", "src", "cli.ts");
/** The version of the toolbox in this checkout: a run made by another version is not continued. */
const toolboxVersion = (JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string }).version;

/** A small run with a report, evidence that compresses, and the same screenshot under two names. */
function makeRun(): string {
  const run = tempDir("loep-pack-");
  writeFileSync(join(run, "evaluation.json"), JSON.stringify({ site: { baseUrl: "https://www.example.nl/", name: "Voorbeeld" }, evaluatedAt: "2026-11-15T10:20:30.000Z", criteria: [{ id: "1.1.1", outcome: "passed" }] }));
  writeFileSync(join(run, "manifest.json"), JSON.stringify({ steps: [], toolbox: { version: toolboxVersion } }));
  mkdirSync(join(run, "verdicts", "1.1.1"), { recursive: true });
  writeFileSync(join(run, "verdicts", "1.1.1", "oordeel.json"), JSON.stringify({ outcome: "passed" }));
  mkdirSync(join(run, "report"), { recursive: true });
  writeFileSync(join(run, "report", "rapport.pdf"), "pdf");
  writeFileSync(join(run, "report", "rapport.html"), "<html></html>");
  mkdirSync(join(run, "pages", "p1", "probes"), { recursive: true });
  writeFileSync(join(run, "pages", "p1", "facts.json"), JSON.stringify({ url: "https://www.example.nl/" }));
  writeFileSync(join(run, "pages", "p1", "screenshot-light.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.alloc(500, 7)]));
  writeFileSync(join(run, "pages", "p1", "probes", "textspacing.json"), JSON.stringify({ text: "zin. ".repeat(20000) }));
  mkdirSync(join(run, "observations", "a"), { recursive: true });
  mkdirSync(join(run, "observations", "b"), { recursive: true });
  const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.alloc(2000, 7)]);
  writeFileSync(join(run, "observations", "a", "0001.png"), picture);
  writeFileSync(join(run, "observations", "b", "0001.png"), picture);
  return run;
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
}

test("a packed run keeps the report and the evaluation, stores a file that appears twice once, and verifies as before", async () => {
  const run = makeRun();
  try {
    await seal(run);
    const before = new Map(filesUnder(run).map((path) => [path.slice(run.length + 1), readFileSync(path)]));
    const record = await packRun(run);

    // What the run found stays readable: the evaluation, the verdict, the measurements, the report.
    for (const name of ["evaluation.json", "verdicts/1.1.1/oordeel.json", "pages/p1/facts.json", "pages/p1/probes/textspacing.json", "manifest.json", "report/rapport.pdf", "report/rapport.html", "evidence-index.json"]) assert.ok(existsSync(join(run, name)), name);
    // The screenshots and the raw observations went in the archive.
    for (const name of ["observations/a/0001.png", "observations/b/0001.png", "pages/p1/screenshot-light.png"]) assert.ok(!existsSync(join(run, name)), name);
    assert.equal(isPacked(run), true);
    assert.deepEqual(readPackRecord(run), record);
    assert.equal(record.files, 3);
    assert.equal(record.blobs, record.files - 1, "de twee gelijke schermafbeeldingen delen één blob");
    assert.ok(record.archiveBytes < record.rawBytes, `het archief is kleiner: ${String(record.archiveBytes)} < ${String(record.rawBytes)}`);

    // The summary is there without unpacking: site, date, loep version and the outcome per criterion.
    const summary = JSON.parse(readFileSync(join(run, SUMMARY_FILE), "utf8")) as { site: { name: string }; date: string; toolbox: string; criteria: { id: string; outcome: string }[] };
    assert.equal(summary.site.name, "Voorbeeld");
    assert.equal(summary.date, "2026-11-15");
    assert.equal(summary.toolbox, toolboxVersion);
    assert.deepEqual(summary.criteria, [{ id: "1.1.1", outcome: "passed" }]);

    const reader = openPack(run);
    assert.ok(reader);
    try {
      assert.ok(reader.names().includes("observations/a/0001.png"));
      assert.ok(!reader.names().includes("evaluation.json"));
      assert.ok(!reader.names().includes("pages/p1/probes/textspacing.json"));
      assert.deepEqual(reader.read("observations/b/0001.png"), before.get("observations/b/0001.png"));
    } finally {
      reader.close();
    }

    const check = await checkSeal(run);
    assert.equal(check?.problems.length, 0);
    // Het zegel dekt het bewijs, niet het conceptrapport: die vier bestanden staan er dus buiten.
    const outsideSeal = ["evidence-index.json", SUMMARY_FILE, "report/rapport.pdf", "report/rapport.html"];
    assert.equal(check?.files, before.size - outsideSeal.length);

    const out = join(run, "..", `uit-${String(Date.now())}`);
    const handed = await handout(run, out);
    assert.deepEqual(handed.written.map((file) => file.slice(out.length + 1)).sort(), ["rapport-example.nl-2026-11-15-concept.html", "rapport-example.nl-2026-11-15-concept.pdf"]);
    rmSync(out, { recursive: true, force: true });

    assert.equal(unpackRun(run).files, record.files);
    assert.equal(isPacked(run), false);
    assert.equal(existsSync(join(run, "gepakt.loep")), false);
    for (const [name, bytes] of before) assert.deepEqual(readFileSync(join(run, name)), bytes, name);
    assert.equal((await checkSeal(run))?.problems.length, 0);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("packing refuses a run without a seal, and the toolbox refuses to open a seal of a packed run", async () => {
  const run = makeRun();
  try {
    const refused = spawnSync("node", [cli, "pack", "--run", run], { encoding: "utf8" });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /niet verzegeld/);
    assert.equal(existsSync(join(run, "gepakt.loep")), false);

    await seal(run);
    await packRun(run);
    // A change after the seal is not packed: the archive would no longer be the sealed run.
    const sealed = spawnSync("node", [cli, "verify", "--run", run], { encoding: "utf8" });
    assert.equal(sealed.status, 0, sealed.stderr);
    assert.match(sealed.stdout, /ingepakt/);

    const again = spawnSync("node", [cli, "pack", "--run", run], { encoding: "utf8" });
    assert.notEqual(again.status, 0);
    assert.match(again.stderr, /al ingepakt/);

    const sealAgain = spawnSync("node", [cli, "seal", "--run", run], { encoding: "utf8" });
    assert.notEqual(sealAgain.status, 0);
    assert.match(sealAgain.stderr, /ingepakt; pak hem eerst uit/);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("a packed run is not resumed: the harness says to unpack first, and a new run goes next to it", async () => {
  const home = tempDir("loep-pack-home-");
  const earlier = { home: process.env["LOEP_HOME"], free: process.env["LOEP_MIN_FREE_GB"] };
  process.env["LOEP_HOME"] = home;
  process.env["LOEP_MIN_FREE_GB"] = "0";
  try {
    const run = join(home, "voorbeeld.nl", "2026-11-19");
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, "gepakt.json"), JSON.stringify({ schema: "loep/gepakt/1", archive: "gepakt.loep", archiveSha256: "x", archiveBytes: 0, sealSha256: "x", files: 0, blobs: 0, rawBytes: 0, packedAt: new Date().toISOString() }));
    writeFileSync(join(run, "gepakt.loep"), "");
    updateSite(statePath(), "voorbeeld.nl", { run, phase: "klaar" });
    const site: Site = { url: "https://www.voorbeeld.nl/", slug: "voorbeeld.nl", name: "Voorbeeld", organisation: "Een organisatie", purpose: "verbeteren", choice: { agent: "claude", model: "proefmodel", command: null, passEnv: [] }, sending: { allow: false, max: null, to: [] }, alsoOrigins: [], outsideOrigins: [], excludePaths: [], urls: null, chosen: null, maxPages: null, previous: null, neverOpen: [], forbidden: [], neverPress: [], login: null, atOnce: 3, navigationDelay: null, mailbox: null, vendorTags: [], note: "" };
    await assert.rejects(runSite({ site }), /is ingepakt: .*Pak hem eerst uit/s);
  } finally {
    if (earlier.home === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = earlier.home;
    if (earlier.free === undefined) delete process.env["LOEP_MIN_FREE_GB"];
    else process.env["LOEP_MIN_FREE_GB"] = earlier.free;
    rmSync(home, { recursive: true, force: true });
  }
});

test("an archive that broke on the disk is refused, and the run stays packed", async () => {
  const run = makeRun();
  try {
    await seal(run);
    await packRun(run);
    const archivePath = join(run, PACK_ARCHIVE);
    // A disk that filled up or broke halfway leaves an archive that ends before its index.
    const whole = readFileSync(archivePath);
    writeFileSync(archivePath, whole.subarray(0, Math.floor(whole.length / 2)));
    const result = spawnSync("node", [cli, "unpack", "--run", run], { encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /gepakt\.loep/);
    assert.equal(isPacked(run), true, "het archief is de enige kopie van wat erin zat; de run blijft ingepakt");
    assert.ok(!existsSync(join(run, "observations", "a", "0001.png")), "er is niets half uitgepakt");
    assert.deepEqual(filesUnder(run).filter((path) => path.endsWith(".tmp")), [], "een halve poging laat geen half bestand achter");
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("unpacking refuses when the disk is too full, and a second try with room puts the run back", async () => {
  const run = makeRun();
  try {
    await seal(run);
    const record = await packRun(run);
    assert.throws(() => unpackRun(run, () => 1024), /niet genoeg schijfruimte om uit te pakken: .* nodig, .* vrij/s);
    assert.equal(isPacked(run), true, "het archief blijft staan als er geen ruimte is");
    assert.ok(!existsSync(join(run, "observations", "a", "0001.png")), "er is niets geschreven");
    assert.equal(unpackRun(run, () => Number.MAX_SAFE_INTEGER).files, record.files);
    assert.equal(isPacked(run), false);
    assert.ok(existsSync(join(run, "observations", "a", "0001.png")));
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("a record without its archive says what is gone instead of failing on a file that is not there", async () => {
  const run = makeRun();
  try {
    await seal(run);
    await packRun(run);
    rmSync(join(run, PACK_ARCHIVE));
    assert.throws(() => unpackRun(run), /gepakt\.json zegt dat deze run ingepakt is, maar gepakt\.loep staat er niet meer/);
    await assert.rejects(packRun(run), /gepakt\.json zegt dat deze run ingepakt is, maar gepakt\.loep staat er niet meer/);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("a temporary archive of a pack that died is removed, and the one of a running pack is left alone", async () => {
  const run = makeRun();
  try {
    await seal(run);
    // 999999 is above the highest pid of the machine, so this one belongs to a process that is gone.
    const dead = join(run, `${PACK_ARCHIVE}.999999-abcdef12.tmp`);
    const live = join(run, `${PACK_ARCHIVE}.${String(process.pid)}-abcdef12.tmp`);
    writeFileSync(dead, "half");
    writeFileSync(live, "half");
    await packRun(run);
    assert.equal(existsSync(dead), false, "wat een gestorven pak achterliet gaat weg");
    assert.ok(existsSync(live), "een pak die nog loopt houdt zijn eigen tijdelijke bestand");
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("a step that is not one of the front steps unpacks a packed run before it starts", async () => {
  const run = makeRun();
  try {
    await seal(run);
    await packRun(run);
    // purpose is no front step: the run is unpacked first, so the manifest is there when it starts.
    const result = spawnSync("node", [cli, "purpose", "--run", run], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /is ingepakt; uitgepakt om purpose/);
    assert.equal(isPacked(run), false);
    assert.ok(existsSync(join(run, "manifest.json")));
    assert.ok(existsSync(join(run, "observations", "a", "0001.png")));
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

/** A home with runs of a site on several days, each sealed unless said otherwise. */
async function homeWithRuns(runs: { path: string; at: string; sealed?: boolean }[]): Promise<string> {
  const home = tempDir("loep-pack-older-");
  for (const { path, at, sealed } of runs) {
    const made = makeRun();
    const run = join(home, path);
    cpSync(made, run, { recursive: true });
    rmSync(made, { recursive: true, force: true });
    const evaluation = JSON.parse(readFileSync(join(run, "evaluation.json"), "utf8")) as object;
    writeFileSync(join(run, "evaluation.json"), JSON.stringify({ ...evaluation, evaluatedAt: at }));
    if (sealed !== false) await seal(run);
  }
  return home;
}
const plenty = (): number => Number.MAX_SAFE_INTEGER;

test("pack --older packs every run but the newest of each site, and what it found stays readable", async () => {
  const home = await homeWithRuns([
    { path: "a.nl/2026-10-01", at: "2026-10-01T10:00:00.000Z" },
    { path: "a.nl/2026-10-01-2", at: "2026-10-01T15:00:00.000Z" },
    { path: "a.nl/2026-12-01", at: "2026-12-01T10:00:00.000Z" },
    { path: "b.nl/2026-09-01", at: "2026-09-01T10:00:00.000Z" },
    { path: "meting/c/2026-08-01", at: "2026-08-01T10:00:00.000Z" },
    { path: "meting/c/2026-08-02", at: "2026-08-02T10:00:00.000Z" },
  ]);
  try {
    const picture = readFileSync(join(home, "a.nl/2026-10-01/observations/a/0001.png"));
    const looked = await packOlder(home, { dryRun: true, freeRoom: plenty });
    assert.equal(looked.planned.length, 3);
    assert.equal(looked.packed.length, 0);
    assert.equal(isPacked(join(home, "a.nl/2026-10-01")), false, "kijken verandert niets");

    const result = await packOlder(home, { freeRoom: plenty });
    assert.deepEqual(result.packed.map(({ run }) => run.slice(home.length + 1)).sort(), ["a.nl/2026-10-01", "a.nl/2026-10-01-2", "meting/c/2026-08-01"]);
    assert.deepEqual([result.passed, result.failed], [[], []]);
    for (const path of ["a.nl/2026-12-01", "b.nl/2026-09-01", "meting/c/2026-08-02"]) assert.equal(isPacked(join(home, path)), false, path);
    const old = join(home, "a.nl/2026-10-01");
    for (const name of ["evaluation.json", "report/rapport.pdf", "verdicts/1.1.1/oordeel.json", SUMMARY_FILE]) assert.ok(existsSync(join(old, name)), name);
    assert.equal((await checkSeal(old))?.problems.length, 0);

    const again = await packOlder(home, { freeRoom: plenty });
    assert.equal(again.already, 3);
    assert.equal(again.packed.length, 0);
    // The newest goes too when someone asks for it, also when the state still names it as the run of the site.
    updateSite(join(home, ".loep", "state.json"), "a.nl", { run: join(home, "a.nl/2026-12-01"), phase: "klaar" });
    const all = await packOlder(home, { all: true, freeRoom: plenty });
    assert.equal(all.packed.length, 3);
    assert.deepEqual([all.newest, all.passed], [[], []]);
    unpackRun(old, plenty);
    assert.deepEqual(readFileSync(join(old, "observations/a/0001.png")), picture);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("pack --older leaves a run alone when there is doubt, and says why", async () => {
  const day = (n: number): string => `2026-10-0${String(n)}T10:00:00.000Z`;
  const home = await homeWithRuns([
    { path: "a.nl/open", at: day(1), sealed: false },
    { path: "a.nl/vraag", at: day(2) },
    { path: "a.nl/stand", at: day(3) },
    { path: "a.nl/veranderd", at: day(4) },
    { path: "a.nl/nieuwste", at: day(5) },
    { path: "b.nl/oud", at: day(1) },
    { path: "b.nl/ongezegeld-nieuw", at: day(2), sealed: false },
  ]);
  try {
    writeFileSync(join(home, "a.nl/vraag/vraag.md"), "Welke?");
    writeFileSync(join(home, "a.nl/veranderd/observations/a/0001.png"), "iets anders");
    updateSite(join(home, ".loep", "state.json"), "a.nl", { run: join(home, "a.nl/stand"), phase: "loopt" });
    const result = await packOlder(home, { freeRoom: plenty });
    assert.deepEqual(result.packed, []);
    const why = new Map(result.passed.map(({ run, whyNl }) => [run.slice(home.length + 1), whyNl]));
    assert.match(why.get("a.nl/open") ?? "", /niet verzegeld/);
    assert.match(why.get("a.nl/vraag") ?? "", /wacht nog op een mens/);
    assert.match(why.get("a.nl/stand") ?? "", /staat op "loopt", niet op klaar/);
    assert.match(why.get("a.nl/veranderd") ?? "", /zegel dat niet klopt/);
    // An unfinished run does not make the last finished one an older run.
    assert.ok(result.newest.includes(join(home, "b.nl/oud")));
    assert.ok(existsSync(join(home, "a.nl/veranderd/observations/a/0001.png")));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("pack --older does not fill the disk: a run whose archive does not fit is passed by", async () => {
  const home = await homeWithRuns([
    { path: "a.nl/oud", at: "2026-10-01T10:00:00.000Z" },
    { path: "a.nl/nieuw", at: "2026-10-02T10:00:00.000Z" },
  ]);
  try {
    const result = await packOlder(home, { freeRoom: () => 1024 });
    assert.match(result.passed[0]?.whyNl ?? "", /extra nodig/);
    assert.equal(isPacked(join(home, "a.nl/oud")), false);
    const line = spawnSync("node", [cli, "audit", "pack", "--older", "--under", home, "--dry-run"], { encoding: "utf8" });
    assert.equal(line.status, 0, line.stderr);
    assert.match(line.stdout, /1 onderzoek is in te pakken/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a packed run gives the same sheet as before, and stays packed", async () => {
  const run = makeRun();
  try {
    writeFileSync(join(run, "observations", "a", "session.json"), JSON.stringify({ startedAt: "2026-11-15T09:00:00.000Z", scope: { runDir: run } }));
    writeFileSync(join(run, "observations", "a", "0001.json"), JSON.stringify({ command: "rules", page: { url: "https://www.example.nl/" }, result: { grouped: { elements: [{ criterion: "1.1.1", where: "img", verdicts: { axe: "failed" }, rules: { axe: ["image-alt"] } }] } } }));
    writeFileSync(join(run, "observations", "b", "0002.json"), "{ half");
    await seal(run);
    const elements = sessionElements(run);
    assert.equal(elements.length, 1);
    const before = contribute(run, { key: "k".repeat(64) });
    assert.equal(before.evidence?.sessions.length, 1);
    await packRun(run);
    assert.deepEqual(sessionElements(run), elements);
    const after = contribute(run, { key: "k".repeat(64) });
    assert.deepEqual([after.sheet, after.evidence], [before.sheet, before.evidence]);
    assert.equal(isPacked(run), true);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});
