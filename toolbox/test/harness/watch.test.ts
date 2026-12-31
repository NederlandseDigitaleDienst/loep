import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { updateSite } from "../../src/harness/state.ts";
import { tempDir } from "../temp-dir.ts";

const cli = fileURLToPath(new URL("../../src/harness/cli.ts", import.meta.url));

/** A home of loep with one site in the backlog. The watch reads the state and never writes it. */
function home(): { dir: string; state: string; env: NodeJS.ProcessEnv } {
  const dir = tempDir("watch-");
  const env = { ...process.env, LOEP_HOME: dir, LOEP_MIN_FREE_GB: "0", LOEP_WATCH_INTERVAL_MS: "20" };
  const added = spawnSync("node", [cli, "add", "https://www.voorbeeld.nl/", "--agent", "claude", "--model", "proefmodel", "--organisation", "Ministerie van Voorbeeld", "--name", "Voorbeeld"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(added.status, 0, String(added.stderr));
  return { dir, state: join(dir, ".loep", "state.json"), env };
}

interface Watcher {
  output: () => string;
  stderr: () => string;
  ended: Promise<number | null>;
  kill: () => void;
}

/** Watch as a child process, so a test can change the state while it reads. */
function watching(env: NodeJS.ProcessEnv, args: string[] = []): Watcher {
  const child = spawn("node", [cli, "watch", ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (out += chunk));
  child.stderr.on("data", (chunk: string) => (err += chunk));
  const ended = new Promise<number | null>((resolve) => child.on("close", (code) => resolve(code)));
  return { output: () => out, stderr: () => err, ended, kill: () => void child.kill("SIGKILL") };
}

/** Wait for a line the watch should have written, and fail with what it wrote instead. */
async function until(watcher: Watcher, text: string): Promise<void> {
  // Starting the watch takes about two seconds on an idle machine, and more than three on a busy runner.
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (watcher.output().includes(text)) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error(`wachtte te lang op "${text}"; de watch schreef: ${JSON.stringify(watcher.output())} ${watcher.stderr()}`);
}

/** A process that keeps running and is no child of this test: a child that stops stays a zombie and looks alive. */
function slowProcess(dir: string): number {
  const pidFile = join(dir, "slow.pid");
  spawnSync("sh", ["-c", `sleep 30 >/dev/null 2>&1 & echo $! > ${pidFile}`]);
  return Number(readFileSync(pidFile, "utf8").trim());
}

const stop = (pid: number): void => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Al gestopt.
  }
};

test("watch zegt een vraag en stopt met 1 als er een mens nodig is (#768)", async () => {
  const { state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: process.pid, step: "gate", run: join(tmpdir(), "run") });
  const watcher = watching(env);
  try {
    await until(watcher, "voorbeeld.nl loopt, stap gate");
    updateSite(state, "voorbeeld.nl", { phase: "vraagt", question: { textNl: "Mag de gebruiker inloggen?\n\nHet testaccount staat klaar.", command: "loep audit login voorbeeld.nl" } });
    assert.equal(await watcher.ended, 1);
    assert.match(watcher.output(), /voorbeeld\.nl vraagt: Mag de gebruiker inloggen\? Het testaccount staat klaar\./);
  } finally {
    watcher.kill();
  }
});

test("watch schrijft een regel per stap en per rapport, en eindigt met 0 als niets op een mens wacht (#768)", async () => {
  const { state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: process.pid, step: "gate", run: join(tmpdir(), "run") });
  const watcher = watching(env);
  try {
    await until(watcher, "voorbeeld.nl loopt, stap gate");
    updateSite(state, "voorbeeld.nl", { step: "waves" });
    await until(watcher, "voorbeeld.nl: waves");
    updateSite(state, "voorbeeld.nl", { phase: "klaar", pid: null, handouts: ["/tmp/rapporten/rapport-voorbeeld.nl.pdf"] });
    assert.equal(await watcher.ended, 0);
    assert.match(watcher.output(), /voorbeeld\.nl klaar, rapport in \/tmp\/rapporten\/rapport-voorbeeld\.nl\.pdf/);
  } finally {
    watcher.kill();
  }
});

test("watch zegt het als de schijf onder de vloer komt en weer boven de vloer raakt (#783)", async () => {
  const { state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: process.pid, step: "gate", run: join(tmpdir(), "run") });
  const watcher = watching(env);
  try {
    await until(watcher, "voorbeeld.nl loopt, stap gate");
    updateSite(state, "voorbeeld.nl", { lowSpaceGb: 9 });
    await until(watcher, "voorbeeld.nl: de schijf is onder de vloer, 9 GB vrij; maak ruimte");
    updateSite(state, "voorbeeld.nl", { lowSpaceGb: null });
    await until(watcher, "voorbeeld.nl: de schijf is weer boven de vloer");
    updateSite(state, "voorbeeld.nl", { phase: "klaar", pid: null });
    assert.equal(await watcher.ended, 0);
  } finally {
    watcher.kill();
  }
});

test("watch noemt een run waarvan het proces weg is en stopt met 1 (#768)", () => {
  const { state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: 999_999, step: "gate", run: join(tmpdir(), "run") });
  const result = spawnSync("node", [cli, "watch", "voorbeeld.nl"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(result.status, 1, String(result.stdout) + String(result.stderr));
  assert.match(String(result.stdout), /voorbeeld\.nl: het proces van loep is weg terwijl de run nog liep; ga verder met: loep run --only voorbeeld\.nl/);
});

test("watch ziet een regie die loep overleeft en meldt pas dat de run weg is als de regie stopt (#768)", async () => {
  const { dir, state, env } = home();
  const regie = slowProcess(dir);
  try {
    updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: 999_999, regiePid: regie, regieSince: new Date().toISOString(), run: join(tmpdir(), "run") });
    const watcher = watching(env);
    try {
      await until(watcher, `voorbeeld.nl loopt zonder loep: de regie werkt door in proces ${regie}`);
      stop(regie);
      assert.equal(await watcher.ended, 1);
      assert.match(watcher.output(), /voorbeeld\.nl: het proces van loep is weg terwijl de run nog liep/);
    } finally {
      watcher.kill();
    }
  } finally {
    stop(regie);
  }
});

test("watch zonder site zegt dat er niets loopt als elke site klaar is (#768)", () => {
  const { state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "klaar", handouts: ["/tmp/rapport.pdf"] });
  const result = spawnSync("node", [cli, "watch"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(result.status, 0, String(result.stderr));
  assert.match(String(result.stdout), /Er loopt niets en er wacht geen vraag\./);
});

test("watch op een site die al klaar is zegt waar het rapport staat (#768)", () => {
  const { state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "klaar", handouts: ["/tmp/rapport.pdf"] });
  const result = spawnSync("node", [cli, "watch", "voorbeeld.nl"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(result.status, 0, String(result.stderr));
  assert.match(String(result.stdout), /voorbeeld\.nl klaar, rapport in \/tmp\/rapport\.pdf/);
});

test("watch laat de stand staan en neemt geen slot (#768)", async () => {
  const { dir, state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: process.pid, step: "gate", run: join(tmpdir(), "run") });
  const before = readFileSync(state, "utf8");
  const listing = readdirSync(join(dir, ".loep")).sort();
  const watcher = watching(env);
  try {
    await until(watcher, "voorbeeld.nl loopt, stap gate");
    // Een paar rondes later: naast de stand is er niets bijgekomen, en de stand zelf staat er nog zoals hij stond.
    await new Promise((done) => setTimeout(done, 120));
    assert.equal(readFileSync(state, "utf8"), before, "de watch leest de stand en schrijft er niet in");
    assert.deepEqual(readdirSync(join(dir, ".loep")).sort(), listing, "de watch maakt geen bestand naast de stand");
    assert.equal(existsSync(join(dir, ".loep", "state.json.lock")), false, "de watch neemt geen slot");
  } finally {
    watcher.kill();
  }
});

test("watch meldt een stand die onder de run wegvalt en stopt met 1 (#768)", async () => {
  const { state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: process.pid, step: "gate", run: join(tmpdir(), "run") });
  const watcher = watching(env);
  try {
    await until(watcher, "voorbeeld.nl loopt, stap gate");
    rmSync(state);
    assert.equal(await watcher.ended, 1);
    assert.match(watcher.output(), /de stand in .*state\.json is weg of niet te lezen terwijl de watch keek; herstel het bestand en verwijder het niet/);
    assert.doesNotMatch(watcher.output(), /is nog niet begonnen/, "een verdwenen stand is geen run die nooit begon");
  } finally {
    watcher.kill();
  }
});

test("watch meldt een stand die niet meer leest en stopt met 1 (#768)", async () => {
  const { state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: process.pid, step: "gate", run: join(tmpdir(), "run") });
  const watcher = watching(env);
  try {
    await until(watcher, "voorbeeld.nl loopt, stap gate");
    writeFileSync(state, "{kapot");
    assert.equal(await watcher.ended, 1);
    assert.match(watcher.output(), /is weg of niet te lezen terwijl de watch keek/);
    assert.doesNotMatch(watcher.output(), /is nog niet begonnen/);
  } finally {
    watcher.kill();
  }
});

test("watch zegt het als de stand al niet leest voordat hij begint (#768)", () => {
  const { state, env } = home();
  updateSite(state, "voorbeeld.nl", { phase: "loopt", pid: process.pid, step: "gate" });
  writeFileSync(state, "{kapot");
  const result = spawnSync("node", [cli, "watch", "voorbeeld.nl"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(result.status, 1, String(result.stderr));
  assert.match(String(result.stdout), /de stand in .*state\.json is niet te lezen; herstel het bestand\. Verwijder het niet/);
  assert.doesNotMatch(String(result.stdout), /terwijl de watch keek/, "de watch keek nog niet toen hij de stand voor het eerst las");
  assert.doesNotMatch(String(result.stdout), /is nog niet begonnen/);
});
