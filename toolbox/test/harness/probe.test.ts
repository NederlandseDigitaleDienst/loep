import "./no-fence.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Choice } from "../../src/harness/backend.ts";
import { askModel, probeProblemNl } from "../../src/harness/probe.ts";
import { groupRuns, signalTree } from "../../src/harness/process.ts";
import { looksLikeKey, redact } from "../../src/harness/redact.ts";
import { FONT, numberOf, pictureOf } from "../../src/harness/picture.ts";
import { numberIn, SEE } from "./see.ts";
import { readBacklog } from "../../src/harness/backlog.ts";
import { readSettings, writeSettings } from "../../src/harness/settings.ts";
import { openStarted, STARTED_ENV, startedRuns, stopStarted } from "../../src/harness/started.ts";
import { tempDir } from "../temp-dir.ts";

/*
 * The question before a run (#787). It has to notice everything that would leave a run waiting: a program
 * that is not there, a model that does not exist, and a model that never answers.
 */

const dir = tempDir("probe-");
process.env["LOEP_HOME"] = dir;

/** An agent that runs this script, with the agent itself on the path as well. */
function agent(name: "opencode" | "claude", script: string): Choice {
  const bin = tempDir("probe-bin-");
  writeFileSync(join(bin, name), "#!/bin/sh\nexit 9\n", { mode: 0o755 });
  const command = join(bin, "start-agent");
  writeFileSync(command, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  process.env["PATH"] = `${bin}:/usr/bin:/bin`;
  return { agent: name, model: "provider/een-model", command, passEnv: [] };
}

test("een model dat antwoordt is goed, ook als de agent eerst van stdin leest", async () => {
  assert.equal(await probeProblemNl(agent("claude", `cat > /dev/null; echo "{\\"type\\":\\"result\\",\\"result\\":\\"${SEE}\\"}"`), { timeoutMs: 10_000 }), null);
  assert.equal(await probeProblemNl(agent("opencode", `echo "{\\"type\\":\\"text\\",\\"part\\":{\\"text\\":\\"${SEE}\\"}}"`), { timeoutMs: 10_000 }), null);
});

test("een fout van de agent komt in de melding, en code 0 zonder antwoord is ook een fout", async () => {
  const failing = agent("opencode", `echo '{"type":"error","error":{"data":{"message":"model bestaat niet."}}}'; exit 1`);
  assert.equal(await probeProblemNl(failing, { timeoutMs: 10_000 }), "geen antwoord: model bestaat niet (staat het model in de lijst van opencode models, en werkt de sleutel?)");
  assert.equal(await probeProblemNl(agent("claude", `echo '{"type":"result","is_error":true,"result":"limiet bereikt"}'`), { timeoutMs: 10_000 }), "geen antwoord: limiet bereikt");
  assert.equal(await probeProblemNl(agent("claude", "echo 'tunnel is uitgelogd' >&2; exit 3"), { timeoutMs: 10_000 }), "geen antwoord: tunnel is uitgelogd");
  assert.equal(await probeProblemNl(agent("claude", "exit 0"), { timeoutMs: 10_000 }), "geen antwoord");
});

test("een model dat nooit antwoordt stopt na de grens, en een programma dat er niet is meteen", async () => {
  assert.equal(await probeProblemNl(agent("opencode", "exec sleep 30"), { timeoutMs: 1_000 }), "geen antwoord binnen 1 seconden");
  const gone = { ...agent("opencode", ""), command: "bestaat-echt-niet" };
  assert.equal(await probeProblemNl(gone, { timeoutMs: 10_000 }), "het programma bij command is niet gevonden");
});

test("instellingen die niet kloppen zijn een fout, en de inhoud komt niet in de melding", () => {
  const path = join(tempDir("settings-"), "instellingen.yaml");
  assert.equal(readSettings(path), null);
  const choice: Choice = { agent: "opencode", model: "provider/een-model", command: "start-agent", passEnv: ["EEN_SLEUTEL"], images: true };
  writeSettings(choice, path);
  assert.deepEqual(readSettings(path), choice);
  for (const wrong of ["", "- agent: opencode", "agent: opencode", "agent: [geheim-123", "agent: opencode\nmodel: a/b\npass-env: [sk-geheim-123]", "agent: opencode\nmodel: a/b\nimages: geheim", "agent: claude\nmodel: b\nimages: true"]) {
    writeFileSync(path, wrong);
    assert.throws(() => readSettings(path), (error: Error) => /loep setup/.test(error.message) && !error.message.includes("geheim"), wrong);
  }
});

/** Whether a process is gone, with some time for the system to clean it up. */
async function gone(pid: number): Promise<boolean> {
  for (let turn = 0; turn < 40; turn += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

/** A start script that leaves its agent running as a child, and writes down the pid of that child. */
function leaving(after: string): { choice: Choice; pid: () => number } {
  const file = join(tempDir("probe-pid-"), "pid");
  const choice = agent("claude", `sleep 60 &\necho $! > '${file}.tmp' && mv '${file}.tmp' '${file}'\n${after}`);
  return { choice, pid: () => (existsSync(file) ? Number(readFileSync(file, "utf8")) : 0) };
}

test("na de grens en na een antwoord blijft er geen agent van een startscript achter", { timeout: 60_000 }, async () => {
  const slow = leaving("wait");
  assert.equal(await probeProblemNl(slow.choice, { timeoutMs: 4_000 }), "geen antwoord binnen 4 seconden");
  assert.ok(slow.pid() > 0 && (await gone(slow.pid())), "na de grens");
  const quick = leaving(`echo "{\\"type\\":\\"result\\",\\"result\\":\\"${SEE}\\"}"`);
  assert.equal(await probeProblemNl(quick.choice, { timeoutMs: 10_000 }), null);
  assert.ok(quick.pid() > 0 && (await gone(quick.pid())), "na een antwoord");
});

test("een stop breekt de vraag af, met alles wat het startscript startte", { timeout: 60_000 }, async () => {
  const stop = new AbortController();
  const slow = leaving("wait");
  const asked = probeProblemNl(slow.choice, { timeoutMs: 30_000, signal: stop.signal });
  while (slow.pid() === 0) await new Promise((resolve) => setTimeout(resolve, 20));
  stop.abort();
  assert.equal(await asked, "onderbroken");
  assert.ok(await gone(slow.pid()));
  assert.equal(await probeProblemNl(slow.choice, { signal: stop.signal }), "onderbroken");
});

test("een sleutel in de uitvoer van de agent komt niet in de melding", async () => {
  process.env["EEN_WAARDE"] = "geheime waarde";
  const leaks = agent("claude", `echo "afgewezen: $EEN_WAARDE en sk-abcdefghij123" >&2; exit 1`);
  assert.equal(await probeProblemNl({ ...leaks, passEnv: ["EEN_WAARDE"] }, { timeoutMs: 10_000 }), "geen antwoord: afgewezen: *** en ***");
  delete process.env["EEN_WAARDE"];
  // Een sleutel die alleen het startscript kent, herkent loep aan de vorm. Een modelnaam blijft leesbaar.
  assert.equal(redact("Bearer abc.def", []), "Bearer ***");
  assert.equal(redact("https://naam:wachtwoord@host/pad", []), "https://***@host/pad");
  assert.equal(redact("sleutel aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY fout", []), "sleutel *** fout");
  assert.equal(redact("vlam/mistral-medium-3.5-128b-vast bestaat niet", []), "vlam/mistral-medium-3.5-128b-vast bestaat niet");
});

test("een backlog die geen yaml is noemt de plek, en niet de regel zelf", () => {
  const path = join(tempDir("backlog-yaml-"), "backlog.yaml");
  writeFileSync(path, "- url: https://www.voorbeeld.nl/\n  pass-env: [geheim-123\n");
  assert.throws(() => readBacklog(path), (error: Error) => /regel \d+, kolom \d+/.test(error.message) && !error.message.includes("geheim"));
});

test("een proces dat uit de groep stapt houdt de vraag niet tegen", { timeout: 60_000 }, async () => {
  const file = join(tempDir("probe-escape-"), "pid");
  // Dit proces krijgt een eigen groep en houdt de uitvoer van het startscript open.
  const escape = `'${process.execPath}' -e 'const c = require("node:child_process").spawn("sleep", ["60"], { detached: true, stdio: "inherit" }); require("node:fs").writeFileSync(process.argv[1], String(c.pid)); c.unref()' '${file}'`;
  const cleanUp = (): void => {
    if (!existsSync(file)) return;
    try {
      process.kill(Number(readFileSync(file, "utf8")), "SIGKILL");
    } catch {
      // Gone already; the first error of the test is the one that counts.
    }
  };
  try {
    const slow = agent("claude", `${escape}\nexec sleep 30`);
    const began = Date.now();
    assert.equal(await probeProblemNl(slow, { timeoutMs: 5_000 }), "geen antwoord binnen 5 seconden");
    assert.ok(Date.now() - began < 15_000);
    cleanUp();
    // Een antwoord dat er al was telt, ook als de uitvoer daarna open blijft.
    const quick = agent("claude", `echo "{\\"type\\":\\"result\\",\\"result\\":\\"${SEE}\\"}"\n${escape}`);
    assert.equal(await probeProblemNl(quick, { timeoutMs: 15_000 }), null);
  } finally {
    cleanUp();
  }
});

test("een filter achter het startscript mag het antwoord nog doorgeven", { timeout: 60_000 }, async () => {
  // Het script is klaar voordat het filter iets schrijft. Een echte run wacht daarop, dus de vraag ook.
  const late = agent("claude", `(sleep 0.5; echo "{\\"type\\":\\"result\\",\\"result\\":\\"${SEE}\\"}") &\nexit 0`);
  assert.equal(await probeProblemNl(late, { timeoutMs: 20_000 }), null);
});

test("een sleutel in een andere vorm gaat eruit, en gewone woorden blijven staan", () => {
  assert.equal(redact("x-api-key=AbCdEf12345 geweigerd"), "x-api-key=*** geweigerd");
  assert.equal(redact("sleutel 123e4567-e89b-12d3-a456-426614174000 geweigerd"), "sleutel *** geweigerd");
  for (const key of ["sk-aB3d-E5fG7hJ-tu", "gsk_abcdefgh123", "xai-abcdefghijklmnopqrst123", "AIzaSyA-bcdefgh"]) {
    assert.equal(redact(`${key}!`), "***!");
    assert.equal(looksLikeKey(key), true);
  }
  assert.equal(looksLikeKey("vlam/vlam-code-vast"), false);
  assert.equal(looksLikeKey("litellm/xai-grok-4-fast"), false);
  assert.equal(redact("password=geheimwachtwoord"), "password=***");
  for (const plain of ["key_model_access_denied", "Basic authentication failed", "Bearer token invalid", "keystone-model bestaat niet", "API key: missing", "token: expired", "key=model_not_found", "model xai-grok-4-fast bestaat niet"]) assert.equal(redact(plain), plain);
});

test("een stop voor een agent van de golven bereikt ook wat zijn startscript startte", { timeout: 60_000 }, async () => {
  const { choice, pid } = leaving("wait");
  const child = spawn(choice.command!, [], { stdio: "ignore" });
  while (pid() === 0) await new Promise((resolve) => setTimeout(resolve, 20));
  signalTree(child.pid!, "SIGTERM");
  assert.ok(await gone(pid()));
  // Deze agent heeft geen eigen groep: wie de golven met hun groep stopt, stopt hem ook.
  assert.equal(groupRuns(child.pid!), false);
});

test("zonder bruikbare ps telt een groep als levend, en een zombie telt niet (#787)", async () => {
  const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
  const bin = tempDir("probe-ps-");
  const before = process.env["PATH"];
  process.env["PATH"] = `${bin}:/usr/bin:/bin`;
  const ps = (line: string): void => writeFileSync(join(bin, "ps"), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
  try {
    for (const [line, runs] of [["exit 1", true], ["echo onzin", true], [`echo ${child.pid}`, true], [`echo ${child.pid} S`, true], [`echo ${child.pid} Z+`, false]] as const) {
      ps(line);
      assert.equal(groupRuns(child.pid!), runs, line);
    }
  } finally {
    process.env["PATH"] = before;
    child.kill("SIGKILL");
  }
});

test("het getal staat alleen in de pixels van de afbeelding (#799)", () => {
  for (const number of ["11111", "23457", "75432", numberOf(5)]) {
    const png = pictureOf(number);
    assert.equal(numberIn(png), number);
    assert.equal(png.includes(number), false);
  }
  assert.equal(new Set(Object.values(FONT).map((rows) => rows.join())).size, 6, "elk cijfer ziet er anders uit");
  for (const rows of Object.values(FONT)) assert.ok(rows.length === 7 && rows.every((row) => /^[01]{5}$/.test(row)));
});

const opencodeSays = (answer: string): string => `echo "{\\"type\\":\\"text\\",\\"part\\":{\\"text\\":\\"${answer}\\"}}"`;

test("een model dat antwoordt zonder de afbeelding te zien, is niet goed (#799)", async () => {
  for (const answer of ["klaar", "GEEN BEELD", "89068", `1${SEE}`, `${SEE}7`, `Het is 66666, 88888 of ${SEE}`]) {
    const { problemNl, blind } = await askModel(agent("opencode", opencodeSays(answer)), { timeoutMs: 10_000 });
    assert.equal(blind, true, answer);
    assert.match(problemNl ?? "", /leest het getal in een afbeelding niet.*images: true/, answer);
  }
  // Met de instelling aan, en bij Claude Code, helpt die raad niet.
  assert.doesNotMatch((await probeProblemNl({ ...agent("opencode", opencodeSays("GEEN BEELD")), images: true })) ?? "", /images: true/);
  assert.doesNotMatch((await probeProblemNl(agent("claude", `echo '{"type":"result","result":"GEEN BEELD"}'`))) ?? "", /images: true/);
  // Een zin eromheen, een los cijfer en een spatie of komma in het getal mogen.
  assert.equal(await probeProblemNl(agent("opencode", opencodeSays(`5 cijfers: ${SEE}`)), { timeoutMs: 10_000 }), null);
  assert.equal(await probeProblemNl(agent("opencode", opencodeSays(`$(echo ${SEE} | sed 's/^../&,/')`)), { timeoutMs: 10_000 }), null);
  assert.equal(await probeProblemNl(agent("opencode", opencodeSays(`Het getal is ${SEE}.`)), { timeoutMs: 10_000 }), null);
  assert.equal(await probeProblemNl(agent("opencode", opencodeSays(`$(echo ${SEE} | sed 's/^../& /')`)), { timeoutMs: 10_000 }), null);
  // Een fout van de agent zelf zegt niets over beeld.
  assert.equal((await askModel(agent("opencode", "exit 1"), { timeoutMs: 10_000 })).blind, false);
  assert.deepEqual(readdirSync(join(dir, ".loep")).filter((name) => name.startsWith("proef-")), [], "de afbeeldingen zijn weg");
});

test("een map die niet te schrijven is geeft een melding, en laat niets achter (#799)", { skip: process.getuid?.() === 0 ? "root mag overal schrijven" : false }, async () => {
  const before = process.env["LOEP_HOME"];
  const home = tempDir("probe-dicht-");
  process.env["LOEP_HOME"] = home;
  try {
    const choice = agent("opencode", opencodeSays(SEE));
    mkdirSync(join(home, ".loep", "opencode"), { recursive: true });
    for (const [closed, left] of [[join(home, ".loep"), ["opencode"]], [join(home, ".loep", "opencode"), ["opencode"]]] as const) {
      chmodSync(closed, 0o500);
      const { problemNl, blind } = await askModel(choice, { timeoutMs: 10_000 });
      chmodSync(closed, 0o700);
      assert.match(problemNl ?? "", /niet klaar te zetten in .* \(EACCES\)/);
      assert.equal(blind, false);
      assert.deepEqual(readdirSync(join(home, ".loep")), left);
    }
  } finally {
    process.env["LOEP_HOME"] = before;
    rmSync(home, { recursive: true, force: true });
  }
});

test("de vraag op OpenCode krijgt een eigen gegevensmap, die weg is als het antwoord er is, ook zonder antwoord", async () => {
  const seen = join(tempDir("probe-gegevens-"), "mappen");
  const run = join(dir, "voorbeeld.nl", "2026-12-09");
  for (const [script, problem] of [
    [`echo "$XDG_DATA_HOME" >> '${seen}'; ${opencodeSays(SEE)}`, null],
    [`echo "$XDG_DATA_HOME" >> '${seen}'; exec sleep 30`, /geen antwoord binnen/],
  ] as const) {
    const found = await probeProblemNl(agent("opencode", script), { timeoutMs: problem === null ? 10_000 : 1_000, run });
    if (problem === null) assert.equal(found, null);
    else assert.match(found ?? "", problem);
    const folder = readFileSync(seen, "utf8").trim().split("\n").at(-1)!;
    assert.match(folder, new RegExp(`/\\.loep/opencode/data/voorbeeld\\.nl/2026-12-09/${process.pid}-[0-9a-f]{8}$`));
    assert.equal(existsSync(folder), false);
  }
});

test("een verkeerd gelezen getal krijgt één nieuwe afbeelding, en geen beeld niet (#799)", async () => {
  const tries = join(tempDir("probe-keer-"), "keren");
  const counted = (first: string, then: string): Choice => {
    rmSync(tries, { force: true });
    return agent("opencode", `echo x >> '${tries}'; if [ "$(wc -l < '${tries}')" -eq 1 ]; then ${opencodeSays(first)}; else ${opencodeSays(then)}; fi`);
  };
  const asked = (): number => readFileSync(tries, "utf8").trim().split("\n").length;
  assert.equal(await probeProblemNl(counted("89068", SEE), { timeoutMs: 10_000 }), null);
  assert.equal(asked(), 2);
  assert.equal((await askModel(counted("89068", "86980"), { timeoutMs: 10_000 })).blind, true);
  assert.equal(asked(), 2);
  assert.equal(await probeProblemNl(counted("8906", `Het getal is ${SEE}. Dus: ${SEE}`), { timeoutMs: 10_000 }), null);
  assert.equal(asked(), 2);
  assert.equal((await askModel(counted("GEEN BEELD", SEE), { timeoutMs: 10_000 })).blind, true);
  assert.equal(asked(), 1);
});

test("een agent die meer kan dan een bestand openen, telt niet (#799)", async () => {
  // Een andere laag of configuratie kan de agent van de controle weghalen; OpenCode gaat dan door met een andere.
  const tool = (name: string): string => `echo '{"type":"tool_use","part":{"tool":"${name}","state":{}}}'`;
  for (const script of [`${tool("read")}; ${tool("bash")}; ${opencodeSays(SEE)}`, `echo '!  agent "loep-beeldcontrole" not found. Falling back to default agent' >&2; ${opencodeSays(SEE)}`]) {
    const { problemNl, blind, noAnswer } = await askModel(agent("opencode", script), { timeoutMs: 10_000 });
    assert.match(problemNl ?? "", /draaide niet met alleen Read/);
    assert.deepEqual([blind, noAnswer === true], [false, false]);
  }
  assert.equal(await probeProblemNl(agent("opencode", `${tool("read")}; ${tool("invalid")}; ${opencodeSays(SEE)}`), { timeoutMs: 10_000 }), null);
});

test("een startscript dat laat zien wat het start, is geen andere agent (#799)", async () => {
  // Met set -x staat de hele opdrachtregel in stderr, met de naam van de agent erin.
  const shown = `set -x; : "$@"; set +x`;
  assert.equal(await probeProblemNl(agent("opencode", `${shown}; ${opencodeSays(SEE)}`), { timeoutMs: 10_000 }), null);
  const down = await askModel(agent("opencode", `${shown}; echo 'limiet bereikt' >&2; exit 1`), { timeoutMs: 10_000 });
  assert.equal(down.noAnswer, true);
  assert.match(down.problemNl ?? "", /limiet bereikt/);
});

test("geen antwoord is iets anders dan geen beeld of een controle die niet start (#799)", async () => {
  const noAnswer = async (choice: Choice, timeoutMs = 10_000): Promise<boolean> => (await askModel(choice, { timeoutMs })).noAnswer === true;
  assert.equal(await noAnswer(agent("opencode", "echo 'limiet bereikt' >&2; exit 1")), true);
  assert.equal(await noAnswer(agent("opencode", "exec sleep 30"), 1_000), true);
  assert.equal(await noAnswer(agent("opencode", opencodeSays("GEEN BEELD"))), false);
  assert.equal(await noAnswer({ ...agent("opencode", ""), command: "bestaat-echt-niet" }), false);
  const stop = new AbortController();
  const asked = askModel(agent("opencode", "exec sleep 30"), { timeoutMs: 10_000, signal: stop.signal });
  stop.abort();
  assert.equal((await asked).noAnswer === true, false);
});

/**
 * Ask in a process of its own, as `loep doctor --probe`, `loep setup` and the waves do: without a signal of
 * their own, so a signal to the process stops the question and then the process. It says what came back,
 * and then lives on for a while, as the waves would with their agents.
 */
function askingProcess(choice: Choice, ps: string | null = null): { child: ReturnType<typeof spawn>; out: () => string; ended: Promise<NodeJS.Signals | number | null> } {
  const bin = choice.command!.replace(/\/[^/]+$/, "");
  if (ps !== null) writeFileSync(join(bin, "ps"), `#!/bin/sh\n${ps}\nexec /bin/ps "$@"\n`, { mode: 0o755 });
  const probe = new URL("../../src/harness/probe.ts", import.meta.url).href;
  const script = `const { askModel } = await import(${JSON.stringify(probe)});
const answer = await askModel(JSON.parse(process.argv[1]), { timeoutMs: 20000 });
process.stdout.write("klaar: " + JSON.stringify(answer));
setTimeout(() => {}, 5000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, JSON.stringify(choice)], { env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` }, stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  child.stdout!.setEncoding("utf8").on("data", (text: string) => (out += text));
  const ended = new Promise<NodeJS.Signals | number | null>((resolve) => child.on("exit", (code, signal) => resolve(signal ?? code)));
  return { child, out: () => out, ended };
}

const pictures = (): string[] => (existsSync(join(dir, ".loep")) ? readdirSync(join(dir, ".loep")).filter((name) => name.startsWith("proef-")) : []);

async function until(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 400 && !done(); turn += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(done(), "it came");
}

test("een stop terwijl loep aan het einde van de controle kijkt wat er nog draait, gaat niet verloren (#807)", { timeout: 60_000 }, async () => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    // A tunnel of the start script stays in the group, so the end of the question looks with ps, which here is slow.
    // It does not hold the output open, so the question ends as soon as the start script does.
    const folder = tempDir("probe-ps-");
    const choice = agent("claude", `sleep 60 >/dev/null 2>&1 &\necho $! > '${folder}/pid'\necho "{\\"type\\":\\"result\\",\\"result\\":\\"${SEE}\\"}"`);
    const asking = askingProcess(choice, `touch '${folder}/ps'; sleep 1.5`);
    await until(() => existsSync(join(folder, "ps")));
    asking.child.kill(signal);
    assert.equal(await asking.ended, signal, asking.out());
    assert.equal(asking.out(), "");
    assert.ok(await gone(Number(readFileSync(join(folder, "pid"), "utf8"))));
  }
});

test("na een stop tijdens de controle blijft er geen afbeelding staan (#807)", { timeout: 60_000 }, async () => {
  const before = pictures().length;
  const started = join(tempDir("probe-started-"), "started");
  const asking = askingProcess(agent("claude", `touch '${started}'\nexec sleep 30`));
  await until(() => existsSync(started));
  assert.equal(pictures().length, before + 1);
  asking.child.kill("SIGINT");
  assert.equal(await asking.ended, "SIGINT");
  assert.equal(pictures().length, before);
});

test("loep stop vindt de agent van de controle, en zijn einde is dan geen storing van het model (#807)", { timeout: 60_000 }, async () => {
  process.env[STARTED_ENV] = openStarted("voorbeeld.nl");
  try {
    const started = join(tempDir("probe-started-"), "started");
    const asked = askModel(agent("claude", `touch '${started}'\nexec sleep 30`), { timeoutMs: 20_000, run: tempDir("probe-run-") });
    await until(() => existsSync(started));
    assert.deepEqual(startedRuns("voorbeeld.nl").map(({ name }) => name), ["agent"]);
    assert.deepEqual(stopStarted("voorbeeld.nl"), []);
    assert.deepEqual(await asked, { problemNl: "onderbroken", blind: false });
    assert.deepEqual(startedRuns("voorbeeld.nl"), []);
  } finally {
    delete process.env[STARTED_ENV];
  }
});
