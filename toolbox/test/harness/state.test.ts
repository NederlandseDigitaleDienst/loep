import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { lockPath, lockPaths } from "../../src/harness/runner.ts";
import { acquireLock, isGone, readLock, readState, regieRuns, releaseLock, releaseStateLock, siteState, standNl, updateSite } from "../../src/harness/state.ts";

const stateFile = (): string => join(mkdtempSync(join(tmpdir(), "backlog-state-")), "state.json");
const lockFile = (): string => join(mkdtempSync(join(tmpdir(), "backlog-lock-")), "run.lock");

/** A second writer, as its own process, so the lock has to work between processes. */
function runNode(code: string): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += String(chunk);
    });
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

test("een site die nog niets deed staat op nieuw", () => {
  const state = readState(stateFile());
  const site = siteState(state, "voorbeeld.nl");
  assert.equal(site.phase, "nieuw");
  assert.equal(site.run, null);
  assert.equal(site.question, null);
});

test("updateSite houdt wat er al stond en zet de tijd", () => {
  const path = stateFile();
  updateSite(path, "voorbeeld.nl", { phase: "loopt", step: "gate" });
  const later = updateSite(path, "voorbeeld.nl", { step: "Workflow stap 6" });
  assert.equal(later.phase, "loopt");
  assert.equal(later.step, "Workflow stap 6");
  assert.notEqual(later.updatedAt, "");
  assert.equal(readState(path).sites["voorbeeld.nl"]?.phase, "loopt");
});

test("een vraag aan een mens staat in de state, met het commando erbij", () => {
  const path = stateFile();
  updateSite(path, "voorbeeld.nl", { phase: "vraagt", question: { textNl: "hoort docs.example.org erbij?", command: "loep audit answer voorbeeld.nl" } });
  assert.equal(readState(path).sites["voorbeeld.nl"]?.question?.command, "loep audit answer voorbeeld.nl");
});

test("een state die niet leest kost een regel, geen run", () => {
  const path = stateFile();
  updateSite(path, "voorbeeld.nl", { phase: "loopt" });
  writeFileSync(path, "{niet json");
  assert.deepEqual(readState(path).sites, {});
});

test("een run waarvan het proces weg is leest niet als lopend", () => {
  const gone = siteState(readState(stateFile()), "voorbeeld.nl");
  assert.equal(isGone(gone), false, "een site die nog niet begon is niet weg");
  assert.equal(isGone({ ...gone, phase: "loopt", pid: 999_999 }), true);
  assert.equal(isGone({ ...gone, phase: "loopt", pid: process.pid }), false);
  assert.equal(isGone({ ...gone, phase: "loopt", pid: null }), true);
  assert.equal(isGone({ ...gone, phase: "vraagt", pid: 999_999 }), false);
});

test("een regie die loep overleeft telt als lopend werk", () => {
  // Een kill -9 op loep laat de regie doorlopen; de state mag dat niet als stilstand lezen.
  const gone = siteState(readState(stateFile()), "voorbeeld.nl");
  const now = new Date().toISOString();
  const zonderLoep = { ...gone, phase: "loopt" as const, pid: 999_999 };
  assert.equal(regieRuns({ ...zonderLoep, regiePid: null, regieSince: null }), false);
  assert.equal(regieRuns({ ...zonderLoep, regiePid: 999_999, regieSince: now }), false, "een proces dat weg is, is de regie niet");
  assert.equal(regieRuns({ ...zonderLoep, regiePid: process.pid, regieSince: now }), true);
  // Een pid die intussen bij een ander proces hoort, begon later dan de regie: dat is de regie niet.
  assert.equal(regieRuns({ ...zonderLoep, regiePid: process.pid, regieSince: "2000-01-01T00:00:00Z" }), false);
  assert.equal(standNl({ ...zonderLoep, regiePid: process.pid, regieSince: now }), "loopt zonder loep");
  assert.equal(standNl({ ...zonderLoep, regiePid: null, regieSince: null }), "proces weg");
});

test("de loper pakt het slot en laat het weer los", () => {
  const path = lockFile();
  const taken = acquireLock(path, "voorbeeld.nl");
  assert.equal(taken.ok, true);
  assert.equal(readLock(path)?.slug, "voorbeeld.nl");
  assert.equal(readLock(path)?.pid, process.pid);
  releaseLock(path);
  assert.equal(readLock(path), null);
});

test("een slot van een levend proces op deze machine houdt de loper tegen", () => {
  const path = lockFile();
  writeFileSync(path, JSON.stringify({ pid: process.ppid, host: hostname(), since: new Date().toISOString(), slug: "voorbeeld.nl" }));
  const result = acquireLock(path, "voorbeeld.nl");
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.lock.slug, "voorbeeld.nl");
});

test("een slot van een proces dat weg is wordt overgenomen", () => {
  const path = lockFile();
  writeFileSync(path, JSON.stringify({ pid: 999_999, host: hostname(), since: new Date().toISOString(), slug: "voorbeeld.nl" }));
  const result = acquireLock(path, "voorbeeld.nl");
  assert.equal(result.ok, true);
  assert.equal(readLock(path)?.pid, process.pid);
});

test("een slot met een pid die intussen bij een ander proces hoort, wordt overgenomen", () => {
  // Na een herstart komt het nummer terug voor een ander proces; dat proces begon na het slot.
  const path = lockFile();
  writeFileSync(path, JSON.stringify({ pid: process.ppid, host: hostname(), since: "2000-01-01T00:00:00.000Z", slug: "voorbeeld.nl" }));
  const result = acquireLock(path, "voorbeeld.nl");
  assert.equal(result.ok, true);
  assert.equal(readLock(path)?.pid, process.pid);
  assert.equal(isGone({ ...siteState(readState(stateFile()), "x"), phase: "loopt", pid: process.ppid, updatedAt: "2000-01-01T00:00:00.000Z" }), true);
});

test("een slot van een levend proces houdt de loper tegen, ook als de hostnaam intussen anders is", () => {
  // macOS verandert de hostnaam met het netwerk; dezelfde run loopt dan nog steeds.
  const path = lockFile();
  writeFileSync(path, JSON.stringify({ pid: process.ppid, host: "andere-naam.local", since: new Date().toISOString(), slug: null }));
  assert.equal(acquireLock(path, null).ok, false);
});

test("een slot dat niet leest, is van een proces dat halverwege het schrijven stopte en wordt overgenomen", () => {
  const path = lockFile();
  writeFileSync(path, "");
  assert.equal(acquireLock(path, null).ok, true);
  assert.equal(readLock(path)?.pid, process.pid);
});

test("elke site heeft zijn eigen slot, en een bezet slot geldt niet voor een andere site (#759)", () => {
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = mkdtempSync(join(tmpdir(), "backlog-slots-"));
  try {
    mkdirSync(join(process.env["LOEP_HOME"]!, ".loep"), { recursive: true });
    assert.equal(basename(lockPath("een.nl")), "run-een.nl.lock");
    assert.equal(basename(dirname(lockPath("een.nl"))), "locks", "de sloten staan in een eigen map (#759)");
    assert.notEqual(lockPath("een.nl"), lockPath("twee.nl"));
    assert.equal(acquireLock(lockPath("een.nl"), "een.nl").ok, true);
    assert.equal(acquireLock(lockPath("twee.nl"), "twee.nl").ok, true, "een tweede site pakt zijn eigen slot");
    // Een ander proces dat hetzelfde slot houdt: het slot van deze site is bezet, dat van de andere niet.
    writeFileSync(lockPath("een.nl"), `${JSON.stringify({ pid: process.ppid, host: hostname(), since: new Date().toISOString(), slug: "een.nl" })}\n`);
    assert.equal(acquireLock(lockPath("een.nl"), "een.nl").ok, false, "hetzelfde slot is bezet");
    assert.equal(acquireLock(lockPath("twee.nl"), "twee.nl").ok, true, "het slot van de andere site blijft vrij");
    assert.deepEqual(lockPaths().map((path) => basename(path)).sort(), ["run-een.nl.lock", "run-twee.nl.lock"]);
  } finally {
    releaseLock(lockPath("een.nl"));
    releaseLock(lockPath("twee.nl"));
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
  }
});

test("een slot van de vorige versie in de hoofdmap telt nog mee (#759)", () => {
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = mkdtempSync(join(tmpdir(), "backlog-slots-"));
  try {
    mkdirSync(join(process.env["LOEP_HOME"]!, ".loep"), { recursive: true });
    assert.equal(acquireLock(lockPath("nieuw.nl"), "nieuw.nl").ok, true);
    // Een loep van voor deze versie liet zijn slot in de hoofdmap staan.
    writeFileSync(join(process.env["LOEP_HOME"]!, ".loep", "run-oud.nl.lock"), "");
    assert.deepEqual(lockPaths().map((path) => basename(path)).sort(), ["run-nieuw.nl.lock", "run-oud.nl.lock"]);
    releaseLock(lockPath("nieuw.nl"));
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
  }
});

test("twee schrijvers naast elkaar houden elkaars wijzigingen (#759)", async () => {
  const path = stateFile();
  const moduleUrl = new URL("../../src/harness/state.ts", import.meta.url).href;
  const writer = (slug: string): string => `
import { updateSite } from ${JSON.stringify(moduleUrl)};
for (let i = 0; i < 80; i += 1) updateSite(${JSON.stringify(path)}, ${JSON.stringify(slug)}, { step: "stap " + i });
`;
  const results = await Promise.all([runNode(writer("een.nl")), runNode(writer("twee.nl"))]);
  for (const result of results) assert.equal(result.code, 0, result.stderr);
  const state = readState(path);
  assert.equal(state.sites["een.nl"]?.step, "stap 79", "de ene schrijver hield zijn laatste stap");
  assert.equal(state.sites["twee.nl"]?.step, "stap 79", "de andere schrijver hield zijn laatste stap");
});

test("een verouderd slot wordt overgenomen, en de oude houder gooit het nieuwe niet weg (#759)", () => {
  const path = stateFile();
  const lock = `${path}.lock`;
  // Een houder die stilviel: zijn slot is ouder dan de stale-grens, dus de volgende schrijver neemt het over.
  writeFileSync(lock, "oude-houder\n");
  const old = new Date(Date.now() - 11_000);
  utimesSync(lock, old, old);
  updateSite(path, "voorbeeld.nl", { phase: "loopt" });
  assert.equal(readState(path).sites["voorbeeld.nl"]?.phase, "loopt");
  assert.equal(existsSync(lock), false, "de nieuwe houder gaf zijn eigen slot weer vrij");
  // De oude houder wordt wakker en laat zijn token los; dat van de nieuwe houder blijft staan.
  writeFileSync(lock, "nieuwe-houder\n");
  releaseStateLock(lock, "oude-houder");
  assert.equal(readFileSync(lock, "utf8").trim(), "nieuwe-houder", "een oude houder verwijdert het slot van een ander niet");
  releaseStateLock(lock, "nieuwe-houder");
  assert.equal(existsSync(lock), false);
});
