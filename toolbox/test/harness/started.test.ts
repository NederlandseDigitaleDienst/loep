import "./no-fence.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { isZombie, signalGroup } from "../../src/harness/process.ts";
import { readState } from "../../src/harness/state.ts";
import { closeStarted, openStarted, putAgent, startedRuns, STARTED_ENV, stopStarted } from "../../src/harness/started.ts";
import { SEE } from "./see.ts";
import { tempDir } from "../temp-dir.ts";

/*
 * Commands a regie started outlive a stop when they left its group (#797). The processes here are real and
 * detached; every test stops only the ones it started itself, by number.
 */

const cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const startedModule = new URL("../../src/harness/started.ts", import.meta.url).href;

async function until(what: string, ready: () => boolean): Promise<void> {
  for (let turn = 0; turn < 1500; turn += 1) {
    if (ready()) return;
    await new Promise((done) => setTimeout(done, 20));
  }
  assert.fail(`duurt te lang: ${what}`);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface Home {
  dir: string;
  env: NodeJS.ProcessEnv;
  call: (...args: string[]) => ReturnType<typeof spawnSync>;
  /** The processes that wrote their number under this name. */
  pids: (name: string) => number[];
  clean: () => void;
}

/** A home with one site, and a script that puts itself down as a command and then works on. */
function home(): Home {
  const dir = tempDir("loep-started-");
  mkdirSync(join(dir, "bin"), { recursive: true });
  // `work.mjs <name> [stubborn]`: a command of the toolbox that takes long.
  writeFileSync(
    join(dir, "work.mjs"),
    `import { appendFileSync } from "node:fs";
import { enterStarted } from ${JSON.stringify(startedModule)};
const [name] = process.argv.slice(2);
enterStarted(name, undefined);
// As Playwright does: hear the signal and go on. Only the waves may still do that.
process.on("SIGTERM", () => {});
appendFileSync(${JSON.stringify(join(dir, "pids"))}, name + " " + process.pid + "\\n");
setInterval(() => {}, 1000);
`,
  );
  const env = { ...process.env, LOEP_HOME: dir, LOEP_MIN_FREE_GB: "0", PATH: `${join(dir, "bin")}:${process.env["PATH"] ?? ""}` };
  const call = (...args: string[]): ReturnType<typeof spawnSync> => spawnSync("node", [cli, ...args], { env, encoding: "utf8" });
  const read = (): string[][] => (existsSync(join(dir, "pids")) ? readFileSync(join(dir, "pids"), "utf8").trim().split("\n").map((line) => line.split(" ")) : []);
  const pids = (name: string): number[] => read().filter(([found]) => found === name).map(([, pid]) => Number(pid));
  const clean = (): void => {
    for (const [, pid] of read()) {
      if (!isAlive(Number(pid))) continue;
      // A zombie is reaped when its parent goes: between the check and the kill it can be gone (ESRCH).
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  return { dir, env, call, pids, clean };
}

/**
 * The regie starts `shell` in a group of its own and lets go of it, as `nohup ... & disown` does, and works
 * on itself. With `inherit` the command also holds the output of the regie open. The probe gets its answer.
 */
function regieThatDetaches({ dir, call }: Home, shell: string, stdio = "ignore"): void {
  writeFileSync(join(dir, "detach.mjs"), `import { spawn } from "node:child_process";\nspawn("/bin/sh", ["-c", process.argv[2]], { detached: true, stdio: "${stdio}" }).unref();\n`);
  writeFileSync(
    join(dir, "bin", "claude"),
    `#!/bin/sh
case "$*" in *--append-system-prompt-file*) ;; *) echo "{\\"type\\":\\"result\\",\\"result\\":\\"${SEE}\\"}"; exit 0 ;; esac
echo "regie $$" >> ${dir}/pids
node ${dir}/detach.mjs '${shell}'
exec sleep 120
`,
    { mode: 0o755 },
  );
  const added = call("add", "https://www.voorbeeld.nl/", "--agent", "claude", "--model", "proefmodel", "--organisation", "Voorbeeld", "--name", "Voorbeeld");
  assert.equal(added.status, 0, String(added.stderr));
}

const stateOf = (dir: string): ReturnType<typeof readState>["sites"][string] | undefined => readState(join(dir, ".loep", "state.json")).sites["voorbeeld.nl"];

for (const killed of ["niets", "loep", "loep en de regie"]) {
  test(`loep stop stopt ook een losgekoppeld commando, en het volgende begint niet (weg: ${killed}) (#797)`, { timeout: 90_000 }, async () => {
    const here = home();
    const { dir, env, call, pids } = here;
    regieThatDetaches(here, `node ${dir}/work.mjs sweep; node ${dir}/work.mjs gate; echo klaar > ${dir}/klaar`);
    const child = spawn("node", [cli, "run"], { env, stdio: "ignore" });
    const closed = new Promise((done) => child.on("close", done));
    try {
      await until("het commando loopt", () => pids("sweep").length === 1 && stateOf(dir)?.regiePid != null);
      const [sweep, regie] = [pids("sweep")[0]!, pids("regie")[0]!];
      if (killed !== "niets") {
        child.kill("SIGKILL");
        await closed;
      }
      if (killed === "loep en de regie") {
        process.kill(regie, "SIGKILL");
        await until("de regie is weg", () => !isAlive(regie));
      }
      const stopped = call("stop", "voorbeeld.nl");
      assert.equal(stopped.status, 0, String(stopped.stderr));
      await closed;
      assert.equal(isAlive(sweep), false, "het losgekoppelde commando is weg zodra stop klaar is");
      assert.match(String(stopped.stdout), /ga verder met: loep resume/);
      await until("de losse shell is klaar", () => existsSync(join(dir, "klaar")));
      assert.deepEqual(pids("gate"), [], "het volgende commando van de losse shell begint niet meer");
      if (killed !== "loep en de regie") assert.equal(stateOf(dir)?.phase, "gepauzeerd");
    } finally {
      child.kill("SIGKILL");
      here.clean();
    }
  });
}

test("een commando dat niet stopt, houdt hervatten en pauzeren tegen tot het weg is (#797)", { timeout: 180_000 }, async () => {
  const here = home();
  const { dir, env, call, pids } = here;
  regieThatDetaches(here, `exec node ${dir}/work.mjs waves`);
  const child = spawn("node", [cli, "run"], { env, stdio: "ignore" });
  const closed = new Promise((done) => child.on("close", done));
  try {
    await until("het commando loopt", () => pids("waves").length === 1 && stateOf(dir)?.regiePid != null);
    const waves = pids("waves")[0]!;
    call("stop", "voorbeeld.nl");
    await closed;
    assert.equal(isAlive(waves), true);
    const named = new RegExp(`waves \\(proces ${String(waves)}\\)`);
    const before = stateOf(dir);
    const resumed = call("resume", "voorbeeld.nl");
    assert.equal(resumed.status, 1);
    assert.match(String(resumed.stderr), named);
    assert.deepEqual(stateOf(dir), before, "een weigering verandert de stand niet");
    assert.match(String(call("pause", "voorbeeld.nl").stderr), named);
    assert.match(String(call("status", "voorbeeld.nl").stdout), named);
    assert.match(String(call("stop", "voorbeeld.nl").stdout), new RegExp(`Er loopt nog ${named.source}`));
    assert.equal(pids("regie").length, 1, "er kwam geen tweede regie");
    process.kill(waves, "SIGKILL");
    await until("het commando is weg", () => !isAlive(waves));
    assert.doesNotMatch(String(call("status", "voorbeeld.nl").stdout), /Van de regie loopt nog/);
    const again = spawn("node", [cli, "resume", "voorbeeld.nl"], { env, stdio: "ignore" });
    const ended = new Promise((done) => again.on("close", done));
    await until("de run gaat verder", () => pids("regie").length === 2 && pids("waves").length === 2);
    call("stop", "voorbeeld.nl");
    await ended;
  } finally {
    child.kill("SIGKILL");
    here.clean();
  }
});

test("een stop sluit ook af als een losgekoppeld commando de uitvoer van de regie openhoudt (#797)", { timeout: 90_000 }, async () => {
  for (const killed of [false, true]) {
    const here = home();
    const { dir, env, call, pids } = here;
    regieThatDetaches(here, `node ${dir}/work.mjs sweep; node ${dir}/work.mjs gate`, "inherit");
    const child = spawn("node", [cli, "run"], { env, stdio: "ignore" });
    const closed = new Promise((done) => child.on("close", done));
    try {
      await until("het commando loopt", () => pids("sweep").length === 1 && stateOf(dir)?.regiePid != null);
      if (killed) {
        child.kill("SIGKILL");
        await closed;
      }
      assert.match(String(call("stop", "voorbeeld.nl").stdout), /ga verder met: loep resume/);
      await closed;
      assert.equal(isAlive(pids("sweep")[0]!), false);
      assert.deepEqual(pids("gate"), []);
      assert.equal(stateOf(dir)?.phase, "gepauzeerd");
    } finally {
      child.kill("SIGKILL");
      here.clean();
    }
  }
});

/** A folder of a start, in a home that this process uses. */
function opened(): { dir: string; folder: string; here: Home; restore: () => void } {
  const here = home();
  const before = { home: process.env["LOEP_HOME"], started: process.env[STARTED_ENV] };
  process.env["LOEP_HOME"] = here.dir;
  const folder = openStarted("voorbeeld.nl");
  process.env[STARTED_ENV] = folder;
  return {
    dir: here.dir,
    folder,
    here,
    restore: () => {
      for (const [name, value] of [["LOEP_HOME", before.home], [STARTED_ENV, before.started]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      here.clean();
    },
  };
}

test("een stop neemt mee wat in de groep van het commando zit, en laat los werk doorgaan (#797)", { timeout: 60_000 }, async () => {
  const { dir, folder, here, restore } = opened();
  try {
    // Het commando start een kind in de eigen groep en een kind dat met opzet losstaat, zoals de sessieproef.
    writeFileSync(
      join(dir, "parent.mjs"),
      `import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { enterStarted } from ${JSON.stringify(startedModule)};
enterStarted("waves", undefined);
const inside = spawn("sleep", ["120"], { stdio: "ignore" });
const outside = spawn("sleep", ["120"], { stdio: "ignore", detached: true });
appendFileSync(${JSON.stringify(join(dir, "pids"))}, "inside " + inside.pid + "\\noutside " + outside.pid + "\\nparent " + process.pid + "\\n");
setInterval(() => {}, 1000);
`,
    );
    const parent = spawn("node", [join(dir, "parent.mjs")], { env: { ...process.env, [STARTED_ENV]: folder }, stdio: "ignore", detached: true });
    await until("alles loopt", () => here.pids("parent").length === 1);
    assert.deepEqual(startedRuns("voorbeeld.nl").map(({ pid, name }) => ({ pid, name })), [{ pid: parent.pid, name: "waves" }]);
    stopStarted("voorbeeld.nl");
    await until("het commando is weg", () => startedRuns("voorbeeld.nl").length === 0);
    assert.equal(isAlive(here.pids("inside")[0]!), false);
    assert.equal(isAlive(here.pids("outside")[0]!), true);
  } finally {
    restore();
  }
});

test("een agent achter een startscript blijft bekend als het script al weg is (#797)", { timeout: 60_000 }, async () => {
  const { dir, here, restore } = opened();
  try {
    const script = spawn("/bin/sh", ["-c", `node -e 'process.on("SIGTERM",()=>{});require("fs").appendFileSync("${dir}/pids","agent "+process.pid+"\\n");setInterval(()=>{},1000)'; true`], { stdio: "ignore", detached: true });
    const closed = new Promise((done) => script.on("exit", done));
    await until("de agent loopt", () => here.pids("agent").length === 1);
    const put = putAgent(script.pid!, dir);
    put.putAll();
    script.kill("SIGKILL");
    await closed;
    assert.deepEqual(startedRuns("voorbeeld.nl").map(({ pid }) => pid), [here.pids("agent")[0]]);
  } finally {
    restore();
  }
});

test("elk commando van de toolbox meldt zich, en begint niet na een stop of een nieuwe start (#797)", () => {
  const { dir, folder, restore } = opened();
  try {
    const call = (...args: string[]): string => String(spawnSync("node", [cli, ...args], { env: { ...process.env, [STARTED_ENV]: folder }, encoding: "utf8" }).stderr);
    const refused = /de regie die \S+ startte is gestopt.*loep resume voorbeeld\.nl/;
    assert.match(call("audit", "check-site"), /needs --run/);
    assert.deepEqual(readdirSync(folder), [], "een commando dat klaar is, haalt zichzelf weg");
    closeStarted("voorbeeld.nl");
    assert.match(call("audit", "check-site"), refused);
    assert.match(call("session", "list", "--run", dir), refused);
    // Deze horen een stop te overleven, en de regie moet de stand kunnen lezen.
    assert.doesNotMatch(call("audit", "watch-session"), refused);
    assert.doesNotMatch(call("status"), refused);
    assert.notEqual(openStarted("voorbeeld.nl"), folder);
    assert.match(call("audit", "check-site"), refused, "ook de map van een vorige start telt als gestopt");
  } finally {
    restore();
  }
});

test("een commando met een open browser stopt, en opent daarna geen nieuwe (#797)", { timeout: 90_000 }, async () => {
  const { dir, here, restore } = opened();
  try {
    writeFileSync(
      join(dir, "browser.mjs"),
      `import { appendFileSync } from "node:fs";
import { enterStarted } from ${JSON.stringify(startedModule)};
import { launchBrowser } from ${JSON.stringify(new URL("../../src/browser/session.ts", import.meta.url).href)};
enterStarted("sweep", undefined);
// As a sweep: when the browser is gone, the next part opens another one.
for (;;) {
  const browser = await launchBrowser();
  appendFileSync(${JSON.stringify(join(dir, "pids"))}, "browser " + process.pid + "\\n");
  await new Promise((done) => browser.on("disconnected", done));
}
`,
    );
    const command = spawn("node", [join(dir, "browser.mjs")], { stdio: "ignore", detached: true });
    const ended = new Promise((done) => command.on("exit", done));
    await until("de browser is open", () => here.pids("browser").length === 1);
    stopStarted("voorbeeld.nl");
    await until("het commando is weg", () => startedRuns("voorbeeld.nl").length === 0);
    assert.equal(await ended, 143);
    assert.equal(here.pids("browser").length, 1, "er ging geen tweede browser open");
  } finally {
    restore();
  }
});

test("een commando dat zich meldt terwijl een nieuwe start de map opruimt, begint niet (#797)", () => {
  const { dir, folder, restore } = opened();
  try {
    // Precies tussen het melden en het kijken ruimt een nieuwe start de map op.
    writeFileSync(
      join(dir, "between.mjs"),
      `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const write = fs.writeFileSync;
fs.writeFileSync = (path, ...rest) => {
  write(path, ...rest);
  if (String(path).endsWith("_sweep")) { fs.writeFileSync = write; fs.rmSync(${JSON.stringify(folder)}, { recursive: true }); }
};
syncBuiltinESMExports();
const { enterStarted } = await import(${JSON.stringify(startedModule)});
enterStarted("sweep", undefined);
console.log("begonnen");
`,
    );
    const result = spawnSync("node", [join(dir, "between.mjs")], { encoding: "utf8" });
    assert.equal(existsSync(folder), false, "de map was weg voordat het commando keek");
    assert.doesNotMatch(result.stdout, /begonnen/);
    assert.match(result.stderr, /is gestopt/);
  } finally {
    restore();
  }
});

test("een commando dat na een stop begint, telt op geen enkel moment als lopend (#923)", () => {
  const { dir, restore } = opened();
  try {
    closeStarted("voorbeeld.nl");
    // Zoals een losse shell die na de stop zijn volgende commando start: wie kijkt op het moment dat het
    // zich meldt, ziet het niet lopen, ook al ruimt het zich een tel later weer op.
    writeFileSync(
      join(dir, "late.mjs"),
      `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
let started;
const write = fs.writeFileSync;
fs.writeFileSync = (path, ...rest) => {
  write(path, ...rest);
  if (String(path).endsWith("_gate")) console.log("gezien: " + JSON.stringify(started.startedRuns("voorbeeld.nl")));
};
syncBuiltinESMExports();
started = await import(${JSON.stringify(startedModule)});
started.enterStarted("gate", undefined);
console.log("begonnen");
`,
    );
    const result = spawnSync("node", [join(dir, "late.mjs")], { encoding: "utf8" });
    assert.match(result.stderr, /is gestopt/);
    assert.doesNotMatch(result.stdout, /begonnen/);
    assert.doesNotMatch(result.stdout, /gezien/, "de stop zou zeggen dat het commando nog loopt");
  } finally {
    restore();
  }
});

test("een zombie houdt een site niet tegen (#797)", { timeout: 60_000 }, async () => {
  const { dir, folder, here, restore } = opened();
  try {
    // De ouder ruimt haar kind niet op, zoals een container zonder init. Het kind stopt pas als de test dat zegt.
    const parent = spawn("/bin/sh", ["-c", `(while [ ! -e ${dir}/stop ]; do sleep 0.1; done) & echo "zombie $!" >> ${dir}/pids; echo "parent $$" >> ${dir}/pids; exec sleep 60`], { stdio: "ignore", detached: true });
    const ended = new Promise((done) => parent.on("exit", done));
    await until("het kind loopt", () => here.pids("parent").length === 1);
    const zombie = here.pids("zombie")[0]!;
    writeFileSync(join(folder, `${String(zombie)}_${String(Date.now())}_sweep`), "");
    assert.deepEqual(startedRuns("voorbeeld.nl").map(({ pid }) => pid), [zombie], "zolang het loopt, telt het");
    writeFileSync(join(dir, "stop"), "");
    await until("het kind is een zombie", () => spawnSync("ps", ["-o", "stat=", "-p", String(zombie)], { encoding: "utf8" }).stdout.trim().startsWith("Z"));
    assert.equal(isAlive(zombie), true);
    assert.deepEqual(startedRuns("voorbeeld.nl"), []);
    parent.kill("SIGKILL");
    await ended;
  } finally {
    restore();
  }
});

test("een stop zonder loep werkt ook als de map niet te schrijven is, en zegt dat (#797)", { timeout: 90_000 }, async () => {
  const here = home();
  const { dir, env, call, pids } = here;
  regieThatDetaches(here, `exec node ${dir}/work.mjs sweep`);
  const child = spawn("node", [cli, "run"], { env, stdio: "ignore" });
  const closed = new Promise((done) => child.on("close", done));
  const root = join(dir, ".loep", "voorbeeld.nl", "commands");
  try {
    await until("het commando loopt", () => pids("sweep").length === 1 && stateOf(dir)?.regiePid != null);
    child.kill("SIGKILL");
    await closed;
    const folder = join(root, readdirSync(root)[0]!);
    chmodSync(folder, 0o500);
    const stopped = call("stop", "voorbeeld.nl");
    chmodSync(folder, 0o700);
    assert.equal(isAlive(pids("sweep")[0]!), false, "het commando kreeg het signaal");
    assert.equal(isAlive(pids("regie")[0]!), false, "de regie ook");
    assert.equal(stateOf(dir)?.phase, "gepauzeerd");
    // Root mag overal schrijven, en dan gaat de map gewoon dicht.
    if (process.getuid?.() !== 0) assert.match(String(stopped.stderr), /gaat niet dicht/);
  } finally {
    child.kill("SIGKILL");
    for (const name of existsSync(root) ? readdirSync(root) : []) chmodSync(join(root, name), 0o700);
    here.clean();
  }
});

test("een proces waarvan de start niet te zien is krijgt geen signaal, en telt wel (#797)", { timeout: 60_000 }, async () => {
  const { dir, folder, here, restore } = opened();
  const path = process.env["PATH"];
  try {
    const other = spawn("sleep", ["60"], { stdio: "ignore" });
    writeFileSync(join(dir, "pids"), `other ${String(other.pid)}\n`);
    writeFileSync(join(folder, `${String(other.pid)}_${String(Date.now())}_sweep`), "");
    const real = spawnSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(join(dir, "bin", "ps"), `#!/bin/sh\ncase "$*" in *lstart*) exit 1 ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    process.env["PATH"] = `${join(dir, "bin")}:${path ?? ""}`;
    assert.match(stopStarted("voorbeeld.nl").join("\n"), /sweep \(proces \d+\) krijgt geen stopsignaal/);
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(other.exitCode ?? other.signalCode, null);
    assert.deepEqual(startedRuns("voorbeeld.nl").map(({ pid }) => pid), [other.pid]);
    assert.deepEqual(here.pids("other"), [other.pid]);
  } finally {
    process.env["PATH"] = path;
    restore();
  }
});

/**
 * A regie that opens a session of the run and sets a command waiting, as she does in a real run. The command is
 * under her, or on its own when the shell that started it ended. Next to it runs one that names another run.
 */
function regieThatWaits({ dir, call }: Home, loose: boolean): void {
  writeFileSync(
    join(dir, "wait.mjs"),
    `import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
const [run] = process.argv.slice(2);
for (const [name, where] of [["wacht", run], ["ander", run + "-2"]]) {
  const child = spawn("/bin/sh", ["-c", "sleep 120; echo " + where], { detached: true, stdio: "ignore" });
  appendFileSync(${JSON.stringify(join(dir, "pids"))}, name + " " + child.pid + "\\n");
  child.unref();
}
${loose ? "" : "setInterval(() => {}, 1000);"}
`,
  );
  writeFileSync(
    join(dir, "bin", "claude"),
    `#!/bin/sh
case "$*" in *--append-system-prompt-file*) ;; *) echo "{\\"type\\":\\"result\\",\\"result\\":\\"${SEE}\\"}"; exit 0 ;; esac
run=$(ls -d ${dir}/voorbeeld.nl/*)
node ${cli} session start --run "$run" --scope http://127.0.0.1:9/ --single-browser > ${dir}/sessie 2>&1
node ${dir}/wait.mjs "$run" ${loose ? "" : "&"}
echo "regie $$" >> ${dir}/pids
sleep 120
`,
    { mode: 0o755 },
  );
  const added = call("add", "https://www.voorbeeld.nl/", "--agent", "claude", "--model", "proefmodel", "--organisation", "Voorbeeld", "--name", "Voorbeeld");
  assert.equal(added.status, 0, String(added.stderr));
}

/** Whether a process still does something: one that ended and was not cleaned up yet does not. */
const works = (pid: number): boolean => isAlive(pid) && !isZombie(pid);

/** The shells of `regieThatWaits` with the `sleep` under each. */
function endWaiting({ pids }: Home): void {
  for (const pid of [...pids("wacht"), ...pids("ander")]) signalGroup(pid, "SIGKILL");
}

const sessionPid = (run: string): number => (JSON.parse(readFileSync(join(run, "session-daemon.json"), "utf8")) as { pid: number }).pid;

for (const loose of [true, false]) {
  test(`loep stop stopt ook het sessieproces en een wachtende opdracht, en niets van een andere run (${loose ? "ouder weg" : "onder de regie"})`, { timeout: 120_000 }, async () => {
    const here = home();
    const { dir, env, call, pids } = here;
    regieThatWaits(here, loose);
    const child = spawn("node", [cli, "run"], { env, stdio: "ignore" });
    const closed = new Promise((done) => child.on("close", done));
    let session: number | null = null;
    try {
      await until("de regie werkt", () => pids("regie").length === 1 && pids("ander").length === 1 && stateOf(dir)?.regiePid != null);
      session = sessionPid(stateOf(dir)!.run!);
      const [wait, other] = [pids("wacht")[0]!, pids("ander")[0]!];
      for (const pid of [session, wait, other]) assert.equal(isAlive(pid), true);
      const stopped = call("stop", "voorbeeld.nl");
      await closed;
      assert.match(String(stopped.stdout), /stand gepauzeerd\. De run blijft staan; ga verder met: loep resume/);
      // A process whose parent is gone is cleaned up by the machine, a moment after its end.
      assert.deepEqual([works(session), works(wait)], [false, false]);
      // Under the regie the other one is hers as well; on its own only the name of the run tells whose it is.
      assert.equal(isAlive(other), loose);
      assert.match(String(call("stop", "voorbeeld.nl").stderr), /loopt niet/);
    } finally {
      child.kill("SIGKILL");
      if (session !== null && isAlive(session)) process.kill(session, "SIGKILL");
      endWaiting(here);
      here.clean();
    }
  });
}

test("een stop wacht op een sessieproces dat zijn bestand al weghaalde maar nog loopt", { timeout: 120_000 }, async () => {
  const here = home();
  const { dir, env, call, pids } = here;
  regieThatWaits(here, true);
  const child = spawn("node", [cli, "run"], { env, stdio: "ignore" });
  const closed = new Promise((done) => child.on("close", done));
  let slow: number | undefined;
  try {
    await until("de regie werkt", () => pids("regie").length === 1 && stateOf(dir)?.regiePid != null);
    const pointer = join(stateOf(dir)!.run!, "session-daemon.json");
    call("stop", "voorbeeld.nl");
    await closed;
    // As the real one does: first its file goes, then the process. Here with time in between.
    slow = spawn("node", ["-e", `const fs=require("fs");process.on("SIGTERM",()=>{fs.rmSync(${JSON.stringify(pointer)},{force:true});setTimeout(()=>process.exit(0),2000)});fs.appendFileSync("${dir}/pids","sessie "+process.pid+"\\n");setInterval(()=>{},1000)`], { stdio: "ignore" }).pid!;
    await until("het sessieproces loopt", () => pids("sessie").length === 1);
    writeFileSync(pointer, JSON.stringify({ pid: slow, socket: join(dir, "geen.sock"), startedAt: new Date().toISOString() }));
    const stopped = call("stop", "voorbeeld.nl");
    assert.equal(existsSync(pointer), false, "het sessieproces kreeg het signaal");
    assert.equal(works(slow), false, "de stop is pas klaar als het proces weg is");
    assert.match(String(stopped.stdout), /De run blijft staan; ga verder met: loep resume/);
  } finally {
    child.kill("SIGKILL");
    if (slow !== undefined && isAlive(slow)) process.kill(slow, "SIGKILL");
    endWaiting(here);
    here.clean();
  }
});

test("een tweede stop noemt wat nog loopt, tot het weg is", { timeout: 120_000 }, async () => {
  const here = home();
  const { dir, env, call, pids } = here;
  // Een sessieproces dat het stopsignaal niet volgt, van een run waarvan loep en de regie al weg zijn.
  regieThatWaits(here, true);
  const child = spawn("node", [cli, "run"], { env, stdio: "ignore" });
  const closed = new Promise((done) => child.on("close", done));
  try {
    await until("de regie werkt", () => pids("regie").length === 1 && stateOf(dir)?.regiePid != null);
    const run = stateOf(dir)!.run!;
    call("stop", "voorbeeld.nl");
    await closed;
    const stubborn = spawn("node", ["-e", `process.on("SIGTERM",()=>{});require("fs").appendFileSync("${dir}/pids","sessie "+process.pid+"\\n");setInterval(()=>{},1000)`], { stdio: "ignore" });
    await until("het sessieproces loopt", () => pids("sessie").length === 1);
    writeFileSync(join(run, "session-daemon.json"), JSON.stringify({ pid: stubborn.pid, socket: join(dir, "geen.sock"), startedAt: new Date().toISOString() }));
    for (let turn = 0; turn < 2; turn += 1) {
      const stopped = call("stop", "voorbeeld.nl");
      assert.equal(stopped.status, 0, String(stopped.stderr));
      assert.match(String(stopped.stdout), new RegExp(`Er loopt nog sessieproces \\(proces ${String(stubborn.pid)}\\)`));
    }
    stubborn.kill("SIGKILL");
    await new Promise((done) => (stubborn.exitCode === null && stubborn.signalCode === null ? stubborn.on("exit", done) : done(null)));
    assert.match(String(call("stop", "voorbeeld.nl").stderr), /loopt niet/);
  } finally {
    child.kill("SIGKILL");
    endWaiting(here);
    here.clean();
  }
});
