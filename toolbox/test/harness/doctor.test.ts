import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { updateSite } from "../../src/harness/state.ts";
import { checkoutVersion } from "../../src/harness/version.ts";

const cli = fileURLToPath(new URL("../../src/harness/cli.ts", import.meta.url));

/** A home of loep with one site in the backlog, and the doctor of that home as a person types it. */
function home(): { state: string; env: NodeJS.ProcessEnv; call: (...args: string[]) => ReturnType<typeof spawnSync> } {
  const dir = mkdtempSync(join(tmpdir(), "doctor-run-"));
  // De doctor kijkt of de agent er is; deze hangt niet af van wat er op de machine staat.
  const bin = mkdtempSync(join(tmpdir(), "doctor-bin-"));
  writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const env = { ...process.env, LOEP_HOME: dir, LOEP_MIN_FREE_GB: "0", PATH: `${bin}:${process.env["PATH"]}` };
  const added = spawnSync("node", [cli, "add", "https://www.voorbeeld.nl/", "--agent", "claude", "--model", "proefmodel", "--organisation", "Ministerie van Voorbeeld", "--name", "Voorbeeld"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(added.status, 0, String(added.stderr));
  return { state: join(dir, ".loep", "state.json"), env, call: (...args: string[]) => spawnSync("node", [cli, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
}

test("doctor --run zegt de schijfruimte, de checkout en de regie van een gestopte run (#768)", () => {
  const { state, call } = home();
  const run = mkdtempSync(join(tmpdir(), "doctor-runmap-"));
  updateSite(state, "voorbeeld.nl", { phase: "klaar", run, version: checkoutVersion() });
  const result = call("doctor", "--run", "voorbeeld.nl");
  assert.equal(result.status, 0, String(result.stdout) + String(result.stderr));
  const text = String(result.stdout);
  assert.match(text, /voorbeeld\.nl {2}klaar/);
  assert.match(text, /schijf .*\d+ GB vrij; onder 0 GB begint loep geen nieuwe site/);
  assert.match(text, /checkout .*deze checkout is dezelfde als waarin de run begon/);
  assert.match(text, /regie .*geen regie; de site staat klaar/);
});

test("doctor --run wijst een checkout aan die niet meer die van de run is (#768)", () => {
  const { state, call } = home();
  const run = mkdtempSync(join(tmpdir(), "doctor-runmap-"));
  updateSite(state, "voorbeeld.nl", { phase: "gepauzeerd", run, version: { plugin: "0.1.0", describe: "v0.1.0", sha: "0000000" } });
  const result = call("doctor", "--run", "voorbeeld.nl");
  assert.equal(result.status, 1, String(result.stdout) + String(result.stderr));
  const text = String(result.stdout);
  assert.match(text, /de run begon in 0\.1\.0/);
  assert.match(text, /loep resume weigert/);
  assert.match(text, /loep run --only voorbeeld\.nl --new/);
});

test("doctor --run vergelijkt geen versie als de run-map weg is, want resume begint dan een nieuwe run (#768)", () => {
  const { state, call } = home();
  updateSite(state, "voorbeeld.nl", { phase: "gepauzeerd", run: join(tmpdir(), "weg-deze-run"), version: { plugin: "0.1.0", describe: "v0.1.0", sha: "0000000" } });
  const result = call("doctor", "--run", "voorbeeld.nl");
  assert.equal(result.status, 0, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stdout), /de run-map .*weg-deze-run bestaat niet meer; loep resume begint een nieuwe run in deze checkout/);
  assert.doesNotMatch(String(result.stdout), /loep resume weigert/);
});

test("doctor --run ziet de regie en het loep-proces die nog leven (#768)", () => {
  const { state, call } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: process.pid, step: "gate", run: join(tmpdir(), "run"), version: checkoutVersion(), regiePid: process.pid, regieSince: new Date().toISOString() });
  // De korte vorm, `loep doctor <site>`, doet hetzelfde als --run.
  const result = call("doctor", "voorbeeld.nl");
  assert.equal(result.status, 0, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stdout), /de regie loopt in proces \d+, sinds \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
});

test("doctor --run ziet een run waarvan loep en de regie weg zijn (#768)", () => {
  const { state, call } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: 999_999, run: join(tmpdir(), "run"), version: checkoutVersion() });
  const result = call("doctor", "--run", "voorbeeld.nl");
  assert.equal(result.status, 1, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stdout), /de stand zegt loopt, maar het loep-proces en de regie zijn weg; ga verder met: loep run --only voorbeeld\.nl/);
});

test("doctor --run ziet een regie die loep overleefde (#768)", () => {
  const { state, call } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: 999_999, run: join(tmpdir(), "run"), version: checkoutVersion(), regiePid: process.pid, regieSince: new Date().toISOString() });
  const result = call("doctor", "--run", "voorbeeld.nl");
  assert.equal(result.status, 1, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stdout), /de regie loopt in proces \d+.*maar het loep-proces is weg; stop hem met: loep stop voorbeeld\.nl/);
});

test("doctor zonder site blijft de machine controleren, niet een run (#768)", () => {
  const { call } = home();
  const result = call("doctor");
  assert.match(String(result.stdout), /backlog/);
  assert.doesNotMatch(String(result.stdout), /de run begon in|deze checkout is dezelfde/);
});

test("doctor --run op een site die nog niet begon zegt wat er ontbreekt (#768)", () => {
  const { call } = home();
  const result = call("doctor", "--run", "voorbeeld.nl");
  assert.equal(result.status, 1, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stdout), /nog niet begonnen/);
  assert.match(String(result.stdout), /geen regie; de site staat nog niet begonnen/);
});

test("doctor --run zegt het als de stand niet te lezen is, in plaats van dat de site nooit begon (#768)", () => {
  const { state, call } = home();
  updateSite(state, "voorbeeld.nl", { phase: "klaar" });
  writeFileSync(state, "{kapot");
  const result = call("doctor", "--run", "voorbeeld.nl");
  assert.equal(result.status, 1, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stdout), /de stand in .*state\.json is niet te lezen; herstel het bestand\. Verwijder het niet/);
  assert.doesNotMatch(String(result.stdout), /nog niet begonnen/);
});

test("doctor zonder site ziet een stand die niet leest, want watch en doctor --run verwijzen ernaar (#768)", () => {
  const { env, state } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: process.pid });
  writeFileSync(state, "{kapot");
  const result = spawnSync("node", [cli, "doctor"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(result.status, 1, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stdout), /LET OP stand .*state\.json is niet te lezen; herstel het bestand\. Verwijder het niet/);
});

test("doctor --run noemt loep run als de stand wel een versie maar geen run kent (#768)", () => {
  const { state, call } = home();
  updateSite(state, "voorbeeld.nl", { version: { plugin: "0.1.0", describe: "v0.1.0", sha: "0000000" } });
  const result = call("doctor", "--run", "voorbeeld.nl");
  assert.equal(result.status, 0, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stdout), /de stand kent geen run; loep resume weigert en loep run --only voorbeeld\.nl begint er een/);
  assert.doesNotMatch(String(result.stdout), /loep resume begint een nieuwe run/);
});

test("--run hoort bij doctor en niet bij de andere verben (#768)", () => {
  const { call } = home();
  const result = call("status", "voorbeeld.nl", "--run", "voorbeeld.nl");
  assert.equal(result.status, 1, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stderr), /--run hoort bij loep doctor; de andere verben nemen de site als woord/);
});
