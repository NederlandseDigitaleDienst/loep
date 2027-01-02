import "./no-fence.ts";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { after, test } from "node:test";
import { AGENTS_LOG, readJudgedOn } from "../../src/lib/judged-on.ts";
import type { Choice } from "../../src/harness/backend.ts";
import type { Answer } from "../../src/harness/probe.ts";
import { familyOf, signalGroup } from "../../src/harness/process.ts";
import { putAgent, takeRun, wavesFolder } from "../../src/harness/started.ts";
import { runSnapshot } from "../../src/harness/run.ts";
import { updateSite } from "../../src/harness/state.ts";
import { choiceOfRun, jsonIn, pacing, runAgent, runWaves, workDirFor, workflowFunction } from "../../src/harness/waves.ts";
import { tempDir } from "../temp-dir.ts";

/*
 * The waves run the workflow file that the audit already had, with the three globals the Workflow tool
 * used to give it. These tests hold that wiring: the script loads, the arguments reach it, and an agent
 * that says nothing pauses the run instead of skipping it.
 */

// What loep keeps about waves is in the home of the person, and these tests stay out of it.
const HOME = tempDir("waves-thuis-");
process.env["HOME"] = HOME;
after(() => rmSync(HOME, { recursive: true, force: true }));

const CLAUDE: Choice = { agent: "claude", model: "proefmodel", command: null, passEnv: [] };

test("de workflow laadt en stopt als de stand zegt dat de run klaar is", async () => {
  const workflow = workflowFunction();
  const seen: string[] = [];
  const agent = async (prompt: string): Promise<unknown> => {
    seen.push(prompt);
    return { phase: "done", walks: [], judges: [], verifiers: [], finishers: [] };
  };
  const result = (await workflow({ cli: "/x/cli.ts", run: "/x/run" }, agent, (thunks: Array<() => Promise<unknown>>) => Promise.all(thunks.map((thunk) => thunk())), () => {})) as { last: string };
  assert.equal(result.last, "done");
  assert.equal(seen.length, 1);
  // De stand krijgt de opdrachten van de toolbox, met de laag erin.
  assert.match(seen[0]!, /audit tasks --run \/x\/run/);
  assert.match(seen[0]!, /audit pending --run \/x\/run --brief/);
});

test("een agent die niets zegt pauzeert de run en slaat niets over", async () => {
  const workflow = workflowFunction();
  const result = (await workflow(
    { cli: "/x/cli.ts", run: "/x/run" },
    async () => {
      throw new Error("geen antwoord");
    },
    (thunks: Array<() => Promise<unknown>>) => Promise.all(thunks.map((thunk) => thunk())),
    () => {},
  )) as { paused: string | null; skipped: string[] };
  assert.match(String(result.paused), /storing van het model/);
  assert.deepEqual(result.skipped, []);
});

test("een antwoord met JSON in een codeblok of met tekst eromheen leest ook", () => {
  assert.deepEqual(jsonIn('{"phase":"done"}'), { phase: "done" });
  assert.deepEqual(jsonIn('```json\n{"phase":"walks"}\n```'), { phase: "walks" });
  assert.deepEqual(jsonIn('Hier is het: {"phase":"judges"} klaar.'), { phase: "judges" });
  assert.equal(jsonIn("geen json"), null);
  assert.equal(jsonIn(""), null);
});

test("de werkmap van een agent is die van de site, en van een run ergens anders een eigen map bij loep", () => {
  const home = tempDir("waves-");
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = home;
  try {
    assert.equal(workDirFor(join(home, "voorbeeld.nl", "2026-11-28")), join(home, ".loep", "voorbeeld.nl"));
    const elsewhere = workDirFor("/elders/site/2026-11-28");
    assert.equal(dirname(elsewhere), join(home, ".loep", ".elders"), "niet in de map van iemand anders");
    assert.notEqual(workDirFor("/anders/site/2026-11-28"), elsewhere, "twee mappen met dezelfde naam");
    assert.equal(workDirFor("/elders/site/2026-11-29"), elsewhere, "een volgende ronde van dezelfde site");
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
  }
});

/*
 * An agent of a wave is a process that can stop with an error of the model: a limit of the subscription, a
 * failure of the service. That is no attempt of its task, so the promise rejects and the workflow gives the
 * task back in the next round instead of counting it.
 */
function fakeClaude(script: string): string {
  const dir = tempDir("waves-agent-");
  writeFileSync(join(dir, "claude"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return dir;
}

async function withPath<T>(dir: string, body: () => Promise<T>): Promise<T> {
  const before = process.env["PATH"];
  process.env["PATH"] = `${dir}:${before ?? "/usr/bin:/bin"}`;
  try {
    return await body();
  } finally {
    if (before === undefined) delete process.env["PATH"];
    else process.env["PATH"] = before;
  }
}

test("een agent die een antwoord geeft levert het antwoord", async () => {
  const dir = fakeClaude(`printf '%s\\n' '{"type":"result","result":"klaar"}'`);
  const answer = await withPath(dir, async () => runAgent(CLAUDE, "vraag", {}, dir, "/x/run"));
  assert.equal(answer, "klaar");
});

test("na het einde van een agent stopt loep de sessies die hij open liet, ook als hij geen antwoord gaf (#972)", async () => {
  const run = tempDir("waves-release-");
  const socket = join(run, "sessie.sock");
  const asked: { op: string; owner?: string; modelOutage?: boolean }[] = [];
  const server = createServer((connection) => {
    connection.on("data", (chunk) => {
      asked.push(JSON.parse(String(chunk)) as { op: string });
      connection.end(`${JSON.stringify({ ok: true, print: { stopped: ["b-324"] } })}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  writeFileSync(join(run, "session-daemon.json"), JSON.stringify({ socket }));
  const lines: string[] = [];
  try {
    const good = fakeClaude(`echo "$LOEP_AGENT" > '${run}/owner'\nprintf '%s\\n' '{"type":"result","result":"klaar"}'`);
    await withPath(good, async () => runAgent(CLAUDE, "vraag", { label: "judges 3.2.4" }, good, run, (line) => lines.push(line)));
    assert.deepEqual(asked, [{ op: "release", owner: readFileSync(join(run, "owner"), "utf8").trim(), modelOutage: false }]);
    assert.match(asked[0]!.owner!, new RegExp(`^${process.pid}:`));
    assert.deepEqual(lines, ["judges 3.2.4: sessie b-324 stond nog open en is gestopt"]);
    const bad = fakeClaude("exit 1");
    await assert.rejects(withPath(bad, async () => runAgent(CLAUDE, "vraag", {}, bad, run)));
    assert.equal(asked.length, 2);
    assert.notEqual(asked[1]!.owner, asked[0]!.owner, "every start is an agent of its own");
    assert.equal(asked[1]!.modelOutage, false, "an agent that just ends says nothing about the model");
    const down = fakeClaude(`printf '%s\\n' '{"type":"result","is_error":true,"api_error_status":502,"result":"weg"}'\nexit 1`);
    await assert.rejects(withPath(down, async () => runAgent(CLAUDE, "vraag", {}, down, run)));
    assert.equal(asked[2]!.modelOutage, true, "the session hears that its agent lost the model");
  } finally {
    server.close();
  }
});

test("een fout van het model telt als geen antwoord, ook met code 0", async () => {
  const dir = fakeClaude(`printf '%s\\n' '{"type":"result","is_error":true,"result":"API Error: limiet"}'`);
  await assert.rejects(withPath(dir, async () => runAgent(CLAUDE, "vraag", {}, dir, "/x/run")), /geen antwoord \(code 0\)/);
});

test("een agent die zijn beurten of context opmaakt, geeft een antwoord zonder resultaat en geen storing (#915)", async () => {
  const turns = fakeClaude(`printf '%s\\n' '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{}}]}}' '{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":200}'\nexit 1`);
  assert.equal(await withPath(turns, async () => runAgent(CLAUDE, "vraag", {}, turns, "/x/run")), "geen resultaat: de agent bereikte het maximum aantal beurten");
  const full = fakeClaude(`printf '%s\\n' '{"type":"result","subtype":"success","is_error":true,"api_error_status":400,"result":"Prompt is too long"}'\nexit 1`);
  assert.equal(await withPath(full, async () => runAgent(CLAUDE, "vraag", {}, full, "/x/run")), "geen resultaat: de context van de agent liep vol");
  // A limit of the service stays no answer, so the workflow pauses after a few.
  const limited = fakeClaude(`printf '%s\\n' '{"type":"result","subtype":"success","is_error":true,"api_error_status":429,"result":"API Error: 429"}'\nexit 1`);
  await assert.rejects(withPath(limited, async () => runAgent(CLAUDE, "vraag", {}, limited, "/x/run")), /geen antwoord \(code 1\)/);
});

test("een agent die met een foutcode stopt telt als geen antwoord", async () => {
  const dir = fakeClaude(`printf '%s\\n' '{"type":"result","result":"klaar"}'\nexit 1`);
  await assert.rejects(withPath(dir, async () => runAgent(CLAUDE, "vraag", {}, dir, "/x/run")), /geen antwoord \(code 1\)/);
});

/*
 * Eight opencode agents at once wrote into one SQLite database, and one could stop with "database is locked"
 * before it did anything (#900). Such an agent starts again after a pause, a few times, and the workflow never
 * hears of it. Each agent has a database of its own now, so agents that run at the same time start at once.
 */
const OPENCODE: Choice = { agent: "opencode", model: "proef/model", command: null, passEnv: [] };

/** A fake opencode that fails with `error` on its first `fails` starts, and counts its starts in a file. */
function fakeOpencode(fails: number, error: string): { dir: string; starts: () => number } {
  const dir = tempDir("waves-opencode-");
  const count = join(dir, "starts");
  writeFileSync(
    join(dir, "opencode"),
    `#!/bin/sh\necho x >> '${count}'\nn=$(wc -l < '${count}')\nif [ "$n" -le ${fails} ]; then echo '${error}' >&2; exit 1; fi\nprintf '%s\\n' '{"type":"text","part":{"text":"klaar"}}'\n`,
    { mode: 0o755 },
  );
  return { dir, starts: () => (existsSync(count) ? readFileSync(count, "utf8").trim().split("\n").length : 0) };
}

async function withPacing<T>(values: Partial<typeof pacing>, body: () => Promise<T>): Promise<T> {
  const before = { ...pacing };
  Object.assign(pacing, values);
  try {
    return await body();
  } finally {
    Object.assign(pacing, before);
  }
}

test("een bezette database van opencode telt niet als poging: de agent start opnieuw (#900)", async () => {
  const fake = fakeOpencode(2, "Error: database is locked");
  const lines: string[] = [];
  const answer = await withPacing({ busyPauseMs: 10 }, () => withPath(fake.dir, async () => runAgent(OPENCODE, "vraag", { label: "oordeel 1.1.1" }, fake.dir, "/x/run", (line) => lines.push(line))));
  assert.equal(answer, "klaar");
  assert.equal(fake.starts(), 3);
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /^oordeel 1\.1\.1: opencode vond zijn database bezet, .*\(1 van 3\); dit telt niet als poging$/);
});

test("ook SQLITE_BUSY in de stroom van opencode is een bezette database (#900)", async () => {
  const dir = tempDir("waves-opencode-");
  const count = join(dir, "starts");
  writeFileSync(
    join(dir, "opencode"),
    `#!/bin/sh\necho x >> '${count}'\nif [ "$(wc -l < '${count}')" -le 1 ]; then printf '%s\\n' '{"type":"error","error":{"message":"SQLITE_BUSY: database is busy"}}'; exit 0; fi\nprintf '%s\\n' '{"type":"text","part":{"text":"klaar"}}'\n`,
    { mode: 0o755 },
  );
  assert.equal(await withPacing({ busyPauseMs: 10 }, () => withPath(dir, async () => runAgent(OPENCODE, "vraag", {}, dir, "/x/run"))), "klaar");
  assert.equal(readFileSync(count, "utf8").trim().split("\n").length, 2);
});

test("blijft de database bezet, dan stopt de agent na een paar nieuwe starts met de fout (#900)", async () => {
  const fake = fakeOpencode(99, "Error: database is locked");
  await assert.rejects(
    withPacing({ busyPauseMs: 10 }, () => withPath(fake.dir, async () => runAgent(OPENCODE, "vraag", {}, fake.dir, "/x/run"))),
    /opencode gaf geen antwoord \(code 1\): Error: database is locked/,
  );
  assert.equal(fake.starts(), pacing.busyRestarts + 1);
});

/** A fake opencode that writes `lines` as its stream, exits with `code`, and counts its starts. */
function fakeOpencodeStream(lines: unknown[], code: number): { dir: string; starts: () => number } {
  const dir = tempDir("waves-opencode-");
  const count = join(dir, "starts");
  const stream = join(dir, "stream");
  writeFileSync(stream, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
  writeFileSync(join(dir, "opencode"), `#!/bin/sh\necho x >> '${count}'\ncat '${stream}'\nexit ${code}\n`, { mode: 0o755 });
  return { dir, starts: () => (existsSync(count) ? readFileSync(count, "utf8").trim().split("\n").length : 0) };
}

test("een pagina die 'database is locked' zegt, start een agent niet opnieuw (#900)", async () => {
  // The agent read a page with those words and then stopped on its model: that is no busy database of opencode.
  const fake = fakeOpencodeStream(
    [
      { type: "tool_use", part: { tool: "bash", state: { input: { command: "loep audit read" }, output: "Fout 500: database is locked. Probeer het later." } } },
      { type: "error", error: { message: "rate limit" } },
    ],
    1,
  );
  await assert.rejects(withPacing({ busyPauseMs: 10 }, () => withPath(fake.dir, async () => runAgent(OPENCODE, "vraag", {}, fake.dir, "/x/run"))), /geen antwoord/);
  assert.equal(fake.starts(), 1);
});

test("een agent die al iets deed, start bij een bezette database niet opnieuw (#900)", async () => {
  // It may have sent a form or opened a session; a new start would do that a second time.
  const fake = fakeOpencodeStream(
    [
      { type: "tool_use", part: { tool: "bash", state: { input: { command: "loep audit send" }, output: "verstuurd" } } },
      { type: "error", error: { message: "SQLITE_BUSY: database is locked" } },
    ],
    1,
  );
  await assert.rejects(withPacing({ busyPauseMs: 10 }, () => withPath(fake.dir, async () => runAgent(OPENCODE, "vraag", {}, fake.dir, "/x/run"))), /geen antwoord/);
  assert.equal(fake.starts(), 1);
});

test("een andere fout start de agent niet opnieuw (#900)", async () => {
  const fake = fakeOpencode(99, "Error: rate limit");
  await assert.rejects(withPacing({ busyPauseMs: 10 }, () => withPath(fake.dir, async () => runAgent(OPENCODE, "vraag", {}, fake.dir, "/x/run"))), /code 1\): Error: rate limit/);
  assert.equal(fake.starts(), 1);
});

test("agents die tegelijk draaien starten tegelijk: elk heeft een eigen database", async () => {
  const dir = tempDir("waves-opencode-");
  const times = join(dir, "times");
  writeFileSync(join(dir, "opencode"), `#!/bin/sh\n'${process.execPath}' -e 'console.log(Math.round(performance.timeOrigin))' >> '${times}'\nsleep 1\nprintf '%s\\n' '{"type":"text","part":{"text":"klaar"}}'\n`, { mode: 0o755 });
  await withPath(dir, async () => Promise.all([1, 2, 3, 4].map(() => runAgent(OPENCODE, "vraag", {}, dir, "/x/run"))));
  const started = readFileSync(times, "utf8").trim().split("\n").map(Number).sort((a, b) => a - b);
  assert.equal(started.length, 4);
  // Every agent runs a second, so a start that waited for another start comes at least that much later.
  assert.ok(started[3]! - started[0]! < 900, `de laatste start ${started[3]! - started[0]!} ms na de eerste`);
});

test("een agent draait op het model van de run, of op dat van zijn rol (#787)", async () => {
  const dir = fakeClaude(`model=""\nwhile [ $# -gt 0 ]; do case "$1" in --model) model="$2"; shift ;; esac; shift; done\nprintf '{"type":"result","result":"%s"}\\n' "$model"`);
  assert.equal(await withPath(dir, async () => runAgent(CLAUDE, "vraag", {}, dir, "/x/run")), "proefmodel");
  assert.equal(await withPath(dir, async () => runAgent(CLAUDE, "vraag", { model: "sonnet" }, dir, "/x/run")), "sonnet");
});

/** Run the body with a home of loep of its own. */
async function withHome(body: (home: string) => Promise<void>): Promise<void> {
  const home = tempDir("waves-home-");
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = home;
  try {
    await body(home);
  } finally {
    if (before === undefined) delete process.env["LOEP_HOME"];
    else process.env["LOEP_HOME"] = before;
    rmSync(home, { recursive: true, force: true });
  }
}

test("de golven nemen de keuze van de run over, en weigeren een andere (#787)", async () => {
  await withHome(async (home) => {
    const run = join(home, "voorbeeld.nl", "2026-12-01");
    mkdirSync(run, { recursive: true });
    updateSite(join(home, ".loep", "state.json"), "voorbeeld.nl", { run, choice: CLAUDE });
    assert.deepEqual(choiceOfRun(run, {}), CLAUDE);
    assert.deepEqual(choiceOfRun(run, { agent: "claude", model: "proefmodel" }), CLAUDE);
    assert.throws(() => choiceOfRun(run, { model: "ander-model" }), /draait op claude met proefmodel, niet op claude met ander-model/);
    assert.throws(() => choiceOfRun(run, { agent: "opencode" }), /laat --agent, --model, --command en --images weg/);
    assert.throws(() => choiceOfRun(run, { passEnv: ["EEN_SLEUTEL"] }), /laat --pass-env weg/);
  });
});

test("een run buiten het harnas vraagt agent en model, en loep vult niets in (#787)", async () => {
  await withHome(async (home) => {
    const run = join(home, "los");
    assert.throws(() => choiceOfRun(run, {}), /--agent en --model nodig/);
    assert.throws(() => choiceOfRun(run, { agent: "claude" }), /--agent en --model nodig/);
    assert.throws(() => choiceOfRun(run, { agent: "codex", model: "een-model" }), /kies uit/);
    assert.deepEqual(choiceOfRun(run, { agent: "claude", model: "een-model" }), { ...CLAUDE, model: "een-model" });
    assert.deepEqual(choiceOfRun(run, { ...CLAUDE, command: "start-agent", passEnv: ["EEN_SLEUTEL"] }), { ...CLAUDE, command: "start-agent", passEnv: ["EEN_SLEUTEL"] });
    // Een stand die niet te lezen is kan deze run bevatten, dus dan beslissen de opties niet.
    mkdirSync(join(home, ".loep"), { recursive: true });
    writeFileSync(join(home, ".loep", "state.json"), "{kapot");
    assert.throws(() => choiceOfRun(run, { agent: "claude", model: "een-model" }), /is niet te lezen/);
  });
});

test("op opencode is een model per rol een fout, en geen optie die niets doet (#787)", async () => {
  await assert.rejects(runWaves({ run: "/x/run", choice: { agent: "opencode", model: "provider/een-model", command: null, passEnv: [] }, models: { walks: "sonnet" }, log: () => {} }), /--models werkt alleen bij claude;/);
});

test("een agent van de golven start met het commando van de gebruiker (#787)", async () => {
  const dir = tempDir("waves-command-");
  const command = join(dir, "start-agent");
  writeFileSync(command, `#!/bin/sh\nprintf '%s\\n' '{"type":"result","result":"via het script"}'\n`, { mode: 0o755 });
  assert.equal(await runAgent({ ...CLAUDE, command }, "vraag", {}, dir, "/x/run"), "via het script");
});

test("een model per rol krijgt vooraf ook een vraag, en gaat niet samen met vlam-claude (#787)", async () => {
  const dir = fakeClaude("exit 1");
  const asked: string[] = [];
  const probe = async (choice: Choice): Promise<Answer> => {
    asked.push(choice.model);
    // Ook zonder antwoord een fout: een model dat iemand net voor een rol opgaf, kan een typefout zijn.
    return choice.model === "sonnet" ? { problemNl: "geen antwoord", blind: false, noAnswer: true } : { problemNl: null, blind: false };
  };
  await withPath(dir, async () => {
    await assert.rejects(runWaves({ run: "/x/run", choice: CLAUDE, models: { walks: "sonnet", judges: "sonnet" }, probe, log: () => {} }), /claude met sonnet werkt niet/);
    await assert.rejects(runWaves({ run: "/x/run", choice: { ...CLAUDE, command: "/opt/bin/vlam-claude" }, models: { walks: "sonnet" }, probe, log: () => {} }), /--models werkt niet met vlam-claude/);
  });
  // Eerst het model van de run zelf (#799).
  assert.deepEqual(asked, ["proefmodel", "sonnet"]);
});

test("een stop van de golven bereikt de agent achter een startscript, die in hun groep blijft (#787)", { timeout: 60_000 }, async () => {
  const dir = tempDir("waves-stop-");
  writeFileSync(join(dir, "claude"), `#!/bin/sh\nsleep 60 &\necho "$! $(ps -o pgid= -p $!)" > '${dir}/agent.tmp' && mv '${dir}/agent.tmp' '${dir}/agent'\nwait\n`, { mode: 0o755 });
  const script = `import { runWaves } from ${JSON.stringify(new URL("../../src/harness/waves.ts", import.meta.url).href)};
await runWaves({ run: ${JSON.stringify(join(dir, "run"))}, choice: ${JSON.stringify(CLAUDE)}, probe: async () => ({ problemNl: null, blind: false }), log: () => {} });`;
  const env = { ...process.env, LOEP_HOME: dir, PATH: `${dir}:${process.env["PATH"]}` };
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env, stdio: "ignore", detached: true });
  const closed = new Promise((resolve) => child.on("close", resolve));
  try {
    for (let turn = 0; turn < 1000 && !existsSync(join(dir, "agent")); turn += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    const [pid, group] = readFileSync(join(dir, "agent"), "utf8").trim().split(/\s+/).map(Number);
    // Wie de groep van de golven stopt, stopt de agent dus ook.
    assert.equal(group, child.pid);
    process.kill(child.pid!, "SIGTERM");
    await closed;
    let alive = true;
    for (let turn = 0; turn < 100 && alive; turn += 1) {
      try {
        process.kill(pid!, 0);
        await new Promise((resolve) => setTimeout(resolve, 50));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false);
  } finally {
    signalGroup(child.pid!, "SIGKILL");
  }
});

test("de golven leggen vast waarmee een rondgang en een oordeel zijn gemaakt, en niet waarmee de stand is opgevraagd (#794)", { timeout: 60_000 }, async () => {
  // De stand geeft eerst een rondgang, dan een oordeel, en dan is de run klaar.
  const dir = fakeClaude(`case "$2" in
  *"audit pending"*) n=$(cat stand 2>/dev/null || echo 0); echo $((n + 1)) > stand
    case $n in
      0) phase=walks; walks='{\\"id\\":\\"start\\",\\"attempts\\":0}'; judges= ;;
      1) phase=judges; walks=; judges='{\\"id\\":\\"1.1.1\\",\\"attempts\\":0}' ;;
      *) phase=done; walks=; judges= ;;
    esac
    printf '{"type":"result","result":"{\\\\"phase\\\\":\\\\"%s\\\\",\\\\"walks\\\\":[%s],\\\\"judges\\\\":[%s],\\\\"verifiers\\\\":[],\\\\"finishers\\\\":[]}"}\\n' "$phase" "$walks" "$judges" ;;
  *) echo gestart >> werk; printf '%s\\n' '{"type":"result","result":"klaar"}' ;;
esac`);
  await withHome(async (home) => {
    const run = join(home, "voorbeeld.nl", "2026-12-01");
    mkdirSync(run, { recursive: true });
    const result = await withPath(dir, async () => runWaves({ run, choice: CLAUDE, models: { stand: "haiku", walks: "sonnet" }, probe: async () => ({ problemNl: null, blind: false }), log: () => {} }));
    assert.equal(result["last"], "done", JSON.stringify(result));
    assert.deepEqual(readJudgedOn(run), [{ agent: "claude", model: "sonnet", images: true }, { agent: "claude", model: "proefmodel", images: true }]);
    // Is het niet vast te leggen, dan start er geen agent en noemt de fout het bestand. Een map op die plek geeft voor elke gebruiker een fout.
    rmSync(join(run, AGENTS_LOG));
    mkdirSync(join(run, AGENTS_LOG));
    assert.ok(existsSync(join(workDirFor(run), "werk")), "eerst startten er wel agents");
    for (const file of ["stand", "werk"]) rmSync(join(workDirFor(run), file));
    await assert.rejects(
      withPath(dir, async () => runWaves({ run, choice: CLAUDE, probe: async () => ({ problemNl: null, blind: false }), log: () => {} })),
      /agents\.jsonl in de run is niet bij te werken, dus er start geen agent/,
    );
    assert.equal(existsSync(join(workDirFor(run), "werk")), false);
  });
  rmSync(dir, { recursive: true, force: true });
});

test("elke agent van de golven laat een logboek in de run na, zonder sleutels, en dat telt niet als groei", { timeout: 60_000 }, async () => {
  // A fake opencode: the agent that asks where the run stands gives one walk and then done; the walk says its key.
  const dir = tempDir("waves-logboek-");
  writeFileSync(
    join(dir, "opencode"),
    `#!${process.execPath}
const { readFileSync, writeFileSync } = require("node:fs");
const prompt = process.argv.at(-1);
const say = (text) => console.log(JSON.stringify({ type: "text", part: { text } }));
if (prompt.includes("audit pending")) {
  let n = 0;
  try { n = Number(readFileSync("stand", "utf8")); } catch {}
  writeFileSync("stand", String(n + 1));
  say(JSON.stringify({ phase: n === 0 ? "walks" : "done", walks: n === 0 ? [{ id: "start", attempts: 0 }] : [], judges: [], verifiers: [], finishers: [] }));
} else {
  console.error("de sleutel is " + process.env.PROEF_SLEUTEL);
  say("rondgang gedaan");
}
`,
    { mode: 0o755 },
  );
  process.env["PROEF_SLEUTEL"] = "geheim-proef-0123456789";
  try {
    await withHome(async (home) => {
      const run = join(home, "voorbeeld.nl", "2026-12-09");
      mkdirSync(run, { recursive: true });
      const choice: Choice = { ...OPENCODE, passEnv: ["PROEF_SLEUTEL"] };
      const result = await withPath(dir, async () => runWaves({ run, choice, probe: async () => ({ problemNl: null, blind: false }), log: () => {} }));
      assert.equal(result["last"], "done", JSON.stringify(result));
      const logs = readdirSync(join(run, "agent-logs")).map((name) => readFileSync(join(run, "agent-logs", name), "utf8"));
      // Two agents asked where the run stands, and one walked.
      assert.equal(logs.length, 3, logs.join("\n----\n"));
      const walk = logs.filter((log) => log.includes("rondgang gedaan"));
      assert.equal(walk.length, 1);
      assert.match(walk[0]!, /^# .* agent op opencode met proef\/model\n/);
      assert.match(walk[0]!, /# opdracht\n/);
      assert.match(walk[0]!, /# start 1: afsluitcode 0\n# uitvoer\n/);
      assert.match(walk[0]!, /# fouten\nde sleutel is /);
      assert.match(walk[0]!, /# klaar in \d+s\n# eindtekst\nrondgang gedaan/);
      assert.equal(logs.filter((log) => log.includes("audit pending")).length, 2, "de stand staat er ook in");
      for (const log of logs) assert.doesNotMatch(log, /geheim-proef-0123456789/);
      // A log says that an agent ran, not what came of it.
      const grown = runSnapshot(run);
      rmSync(join(run, "agent-logs"), { recursive: true });
      assert.equal(runSnapshot(run), grown);
    });
  } finally {
    delete process.env["PROEF_SLEUTEL"];
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Waves in a process of their own, on fake agents and with a home of their own for what loep keeps about waves. */
function wavesIn(dir: string): { start: (run: string, loepHome?: string) => ReturnType<typeof spawn>; said: (child: ReturnType<typeof spawn>) => Promise<string>; ends: () => string; agents: () => number[]; clean: () => Promise<void> } {
  const children: ReturnType<typeof spawn>[] = [];
  const errors = new Map<ReturnType<typeof spawn>, string>();
  // Only lines that are finished: the file is there before the first number is in it, and an empty line reads as process 0.
  const agents = (): number[] => (existsSync(join(dir, "agents")) ? readFileSync(join(dir, "agents"), "utf8").split("\n").slice(0, -1).map(Number) : []);
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  return {
    agents,
    start: (run, loepHome = "loep") => {
      const script = `import { runWaves } from ${JSON.stringify(new URL("../../src/harness/waves.ts", import.meta.url).href)};
await runWaves({ run: ${JSON.stringify(run)}, choice: ${JSON.stringify(CLAUDE)}, probe: async () => ({ problemNl: null, blind: false }), log: () => {} }).then((result) => console.error(JSON.stringify(result).slice(0, 1000))).catch((error) => { console.error(error.message); process.exit(1); });`;
      const env = { ...process.env, HOME: join(dir, "thuis"), LOEP_HOME: join(dir, loepHome), PATH: `${dir}:${process.env["PATH"]}` };
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], { env, stdio: ["ignore", "ignore", "pipe"], detached: true });
      children.push(child);
      child.stderr!.on("data", (part) => errors.set(child, (errors.get(child) ?? "") + String(part)));
      return child;
    },
    // How every start of the waves stands, for a test that waits in vain: did they refuse, end, or still run?
    ends: () => children.map((child) => `golven ${String(child.pid)}: ${child.exitCode === null && child.signalCode === null ? "lopen nog" : `einde ${String(child.exitCode ?? child.signalCode)}`}${errors.has(child) ? `, ${errors.get(child)!.trim()}` : ""}`).join("; "),
    said: async (child) => {
      let text = "";
      child.stderr!.on("data", (part) => (text += String(part)));
      assert.equal(await new Promise((resolve) => child.on("close", resolve)), 1);
      return text;
    },
    clean: async () => {
      for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      for (const pid of agents()) if (alive(pid)) process.kill(pid, "SIGKILL");
      for (let turn = 0; turn < 200 && agents().some(alive); turn += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

async function untilTrue(what: string, ready: () => boolean, ends: () => string = () => ""): Promise<void> {
  for (let turn = 0; turn < 1500 && !ready(); turn += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(ready(), `duurt te lang: ${what}. ${ends()}`.trim());
}

/**
 * An agent that writes down its number. After a signal it says so, and it stops when the test lets it. The
 * start script stays between it and the waves, and goes at the signal itself.
 */
function slowAgent(dir: string, launcher: "sh" | "node" | "filter" = "sh"): { heard: () => boolean; let: () => void } {
  writeFileSync(join(dir, "agent.mjs"), `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const stop = () => { writeFileSync(${JSON.stringify(join(dir, "signaal"))}, ""); setInterval(() => existsSync(${JSON.stringify(join(dir, "mag"))}) && process.exit(1), 20); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
appendFileSync(${JSON.stringify(join(dir, "agents"))}, process.pid + "\\n");
setTimeout(() => process.exit(1), 60000);
`);
  const agent = join(dir, "agent.mjs");
  const script = launcher === "filter" ? `#!/bin/sh\n'${process.execPath}' '${agent}' 2>&1 | cat\n` : launcher === "sh" ? `#!/bin/sh\n'${process.execPath}' '${agent}'\nexit $?\n` : `#!${process.execPath}\nrequire("node:child_process").spawnSync(process.execPath, [${JSON.stringify(agent)}], { stdio: "inherit" });\n`;
  writeFileSync(join(dir, "claude"), script, { mode: 0o755 });
  return { heard: () => existsSync(join(dir, "signaal")), let: () => writeFileSync(join(dir, "mag"), "") };
}

test("een tweede golf op dezelfde run begint niet, ook niet met een andere naam of map van loep (#790)", { timeout: 60_000 }, async () => {
  const dir = tempDir("waves-samen-");
  const waves = wavesIn(dir);
  try {
    slowAgent(dir);
    const run = join(dir, "repo", "run");
    mkdirSync(run, { recursive: true });
    symlinkSync(run, join(dir, "andere-naam"));
    const first = waves.start(run);
    await untilTrue("de agent start", () => waves.agents().length === 1);
    const said = await waves.said(waves.start(join(dir, "andere-naam"), "andere-loep"));
    assert.match(said, new RegExp(`waves \\(proces ${String(first.pid)}\\).*Er is niets gestart.*over een paar minuten opnieuw`));
    assert.doesNotMatch(said, /tunnel|Stop het/, "wie golven ziet lopen, krijgt geen raad om iets te stoppen");
    assert.equal(waves.agents().length, 1);
    // Only the log of the agent of the first waves: the second wrote nothing.
    assert.deepEqual(readdirSync(run), ["agent-logs"]);
    assert.equal(readdirSync(join(run, "agent-logs")).length, 1);
    assert.deepEqual(readdirSync(join(dir, "repo")), ["run"], "er staat niets naast de run");
    // Een andere run heeft er geen last van.
    const other = join(dir, "repo", "andere-run");
    mkdirSync(other);
    waves.start(other);
    await untilTrue("de agent van de andere run start", () => waves.agents().length === 2);
  } finally {
    await waves.clean();
  }
});

// Ctrl-C gaat naar de hele groep. Een startscript in node is dan meteen weg, en de agent eronder niet.
for (const [how, launcher, signal, group] of [
  ["een stopsignaal", "sh", "SIGTERM", false],
  // Het filter stopt meteen, dus de uitvoer sluit terwijl de agent nog stopt.
  ["een stopsignaal met een filter in het startscript", "filter", "SIGTERM", false],
  ["Ctrl-C meteen na de start", "node", "SIGINT", true],
  ["een kill -9 van de golven en hun startscript", "node", "SIGKILL", false],
] as const) {
  test(`nieuwe golven beginnen pas als de oude agent weg is, na ${how} (#790)`, { timeout: 90_000 }, async () => {
    const dir = tempDir("waves-na-stop-");
    const waves = wavesIn(dir);
    try {
      const agent = slowAgent(dir, launcher);
      const run = join(dir, "run");
      mkdirSync(run);
      const first = waves.start(run);
      const ended = new Promise((resolve) => first.on("close", resolve));
      await untilTrue("de agent start", () => waves.agents().length === 1);
      const pid = waves.agents()[0]!;
      const files = (): string[] => readdirSync(join(dir, "thuis", ".loep", "waves"), { recursive: true }).map(String);
      if (signal === "SIGKILL") {
        // Wat het startscript startte, staat er na twee seconden in. Daarna gaat ook het script weg.
        await untilTrue("de agent onder het script is vastgelegd", () => files().some((file) => file.includes(`/${String(pid)}_`)));
        const script = Number(/\/(\d+)_\d+_agent$/.exec(files().find((file) => file.endsWith("_agent") && !file.includes(`/${String(pid)}_`))!)![1]);
        first.kill("SIGKILL");
        process.kill(script, "SIGKILL");
      } else {
        process.kill(group ? -first.pid! : first.pid!, signal);
        await untilTrue("de agent hoort het signaal", agent.heard);
      }
      const said = await waves.said(waves.start(run));
      assert.match(said, /op deze run loopt nog (waves|agent) \(proces \d+\)/);
      assert.deepEqual(waves.agents(), [pid], "er startte geen tweede agent");
      assert.doesNotThrow(() => process.kill(pid, 0), "de oude agent liep nog");
      if (signal === "SIGKILL") process.kill(pid, "SIGKILL");
      else agent.let();
      await ended;
      if (signal !== "SIGKILL") assert.equal(first.signalCode, signal, "de golven eindigen met het signaal, en niet met een uitkomst");
      await untilTrue("de oude agent is weg", () => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      });
      waves.start(run);
      await untilTrue("de tweede agent start", () => waves.agents().length === 2, waves.ends);
    } finally {
      await waves.clean();
    }
  });
}

// Een achtergrondtaak van sh hoort geen Ctrl-C, en met nohup ook het sluiten van de terminal niet. De agent en
// het script zijn dan al weg als de golven het signaal verwerken, dus de tunnel hangt niet meer onder het script.
for (const [how, signal, launch] of [
  ["Ctrl-C", "SIGINT", ""],
  ["het sluiten van de terminal", "SIGHUP", "nohup "],
] as const) {
  test(`een tunnel van het startscript stopt mee, en houdt nieuwe golven niet tegen, na ${how} (#790)`, { timeout: 60_000 }, async () => {
    const dir = tempDir("waves-tunnel-stop-");
    const waves = wavesIn(dir);
    try {
      // De tunnel is agent 1, en het script wacht daarna zelf, zoals bij een agent zonder exec.
      writeFileSync(join(dir, "claude"), `#!/bin/sh\n${launch}sleep 60 </dev/null >/dev/null 2>&1 &\necho $! >> '${dir}/agents'\nsleep 60\n`, { mode: 0o755 });
      const run = join(dir, "run");
      mkdirSync(run);
      const first = waves.start(run);
      const ended = new Promise((resolve) => first.on("close", resolve));
      await untilTrue("de tunnel start", () => waves.agents().length === 1);
      const tunnel = waves.agents()[0]!;
      const files = (): string[] => readdirSync(join(dir, "thuis", ".loep", "waves"), { recursive: true }).map(String);
      await untilTrue("de tunnel is vastgelegd", () => files().some((file) => file.includes(`/${String(tunnel)}_`)));
      process.kill(-first.pid!, signal);
      await ended;
      assert.equal(first.signalCode, signal);
      await untilTrue("de tunnel is weg", () => {
        try {
          process.kill(tunnel, 0);
          return false;
        } catch {
          return true;
        }
      });
      waves.start(run);
      await untilTrue("de nieuwe golven beginnen", () => waves.agents().length === 2);
    } finally {
      await waves.clean();
    }
  });
}

test("wat een agent na het vastleggen startte, stopt ook mee als de agent niet meer onder het script hangt (#790)", { timeout: 90_000 }, async () => {
  const dir = tempDir("waves-laat-kind-");
  const waves = wavesIn(dir);
  try {
    // De agent hoort Ctrl-C niet en het stopsignaal wel. Zijn kind hoort Ctrl-C ook niet, en
    // begint pas als loep niets meer vastlegt.
    writeFileSync(join(dir, "agent.mjs"), `import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
process.on("SIGINT", () => {});
appendFileSync(${JSON.stringify(join(dir, "agents"))}, process.pid + "\\n");
setTimeout(() => spawn("/bin/sh", ["-c", "trap '' INT; echo $$ >> '${dir}/agents'; exec sleep 60"], { stdio: "ignore" }), 16000);
setTimeout(() => process.exit(1), 60000);
`);
    writeFileSync(join(dir, "claude"), `#!${process.execPath}\nrequire("node:child_process").spawnSync(process.execPath, [${JSON.stringify(join(dir, "agent.mjs"))}], { stdio: "inherit" });\n`, { mode: 0o755 });
    const run = join(dir, "run");
    mkdirSync(run);
    const first = waves.start(run);
    const ended = new Promise((resolve) => first.on("close", resolve));
    await untilTrue("het late kind start", () => waves.agents().length === 2);
    const late = waves.agents()[1]!;
    const files = readdirSync(join(dir, "thuis", ".loep", "waves"), { recursive: true }).map(String);
    assert.ok(!files.some((file) => file.includes(`/${String(late)}_`)), "het kind was nog niet vastgelegd");
    process.kill(-first.pid!, "SIGINT");
    await ended;
    waves.start(run);
    await untilTrue("de nieuwe golven beginnen", () => waves.agents().length === 3);
    assert.throws(() => process.kill(late, 0), "het late kind is weg als er nieuwe golven beginnen");
  } finally {
    await waves.clean();
  }
});

test("de golven wachten ook op hun agent als niemand hun regels meer leest (#790)", { timeout: 60_000 }, async () => {
  const dir = tempDir("waves-epipe-");
  const waves = wavesIn(dir);
  try {
    const agent = slowAgent(dir, "node");
    const run = join(dir, "run");
    mkdirSync(run);
    // Na "start" leest niemand meer mee. Zonder de vangst eindigen de golven al bij de volgende regels.
    const script = `import { existsSync } from "node:fs";
import { runWaves } from ${JSON.stringify(new URL("../../src/harness/waves.ts", import.meta.url).href)};
console.error("start");
while (!existsSync(${JSON.stringify(join(dir, "dicht"))})) await new Promise((done) => setTimeout(done, 20));
await runWaves({ run: ${JSON.stringify(run)}, choice: ${JSON.stringify(CLAUDE)}, probe: async () => ({ problemNl: null, blind: false }) });`;
    const env = { ...process.env, HOME: join(dir, "thuis"), LOEP_HOME: join(dir, "loep"), PATH: `${dir}:${process.env["PATH"]}` };
    const first = spawn(process.execPath, ["--input-type=module", "-e", script], { env, stdio: ["ignore", "ignore", "pipe"], detached: true });
    const ended = new Promise((resolve) => first.on("close", resolve));
    try {
      await new Promise((resolve) => first.stderr!.once("data", resolve));
      first.stderr!.destroy();
      writeFileSync(join(dir, "dicht"), "");
      await untilTrue("de agent start", () => waves.agents().length === 1);
      process.kill(-first.pid!, "SIGINT");
      await untilTrue("de agent hoort het signaal", agent.heard);
      const said = await waves.said(waves.start(run));
      assert.match(said, /op deze run loopt nog/);
      assert.equal(first.exitCode, null, "de golven zijn niet met een fout geëindigd");
      assert.equal(waves.agents().length, 1, "er startte geen tweede agent");
      agent.let();
      await ended;
      assert.equal(first.signalCode, "SIGINT");
    } finally {
      if (first.exitCode === null && first.signalCode === null) first.kill("SIGKILL");
    }
  } finally {
    await waves.clean();
  }
});

test("van starts op hetzelfde moment krijgt er nooit meer dan één de run (#790)", { timeout: 120_000 }, async () => {
  const dir = tempDir("waves-tegelijk-");
  const run = join(dir, "run");
  mkdirSync(run);
  // Elk proces neemt de run steeds even, en schrijft op wanneer hij hem had. Soms ligt er iets van een proces dat weg is.
  const script = `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { takeRun, wavesFolder } from ${JSON.stringify(new URL("../../src/harness/started.ts", import.meta.url).href)};
const name = process.argv[1];
while (Date.now() < Number(process.argv[2])) await new Promise((done) => setTimeout(done, 1));
for (let turn = 0; turn < 12; turn += 1) {
  const taken = await takeRun(${JSON.stringify(run)});
  if (!("release" in taken)) continue;
  appendFileSync(${JSON.stringify(join(dir, "log"))}, "in " + name + "\\n");
  if (turn % 3 === 0) { mkdirSync(wavesFolder(${JSON.stringify(run)}), { recursive: true }); writeFileSync(wavesFolder(${JSON.stringify(run)}) + "/999999_1_waves", ""); }
  await new Promise((done) => setTimeout(done, 5));
  appendFileSync(${JSON.stringify(join(dir, "log"))}, "uit " + name + "\\n");
  taken.release();
}`;
  try {
    const at = String(Date.now() + 1500);
    const codes = await Promise.all(
      ["a", "b", "c", "d"].map(
        (name) =>
          new Promise((resolve) => {
            spawn(process.execPath, ["--input-type=module", "-e", script, name, at], { env: { ...process.env, HOME: dir }, stdio: "inherit" }).on("close", resolve);
          }),
      ),
    );
    assert.deepEqual(codes, [0, 0, 0, 0]);
    const lines = readFileSync(join(dir, "log"), "utf8").trim().split("\n");
    assert.ok(lines.length >= 8, "er kreeg wel steeds iemand de run");
    for (let index = 0; index < lines.length; index += 2) assert.equal(lines[index + 1], lines[index]!.replace("in ", "uit "), `regel ${String(index)}: ${lines.slice(index, index + 4).join(", ")}`);
    const left = readdirSync(join(dir, ".loep", "waves"), { recursive: true }).map(String);
    assert.deepEqual(left.filter((file) => file.includes("/")), [], "er blijft geen bestand liggen");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("de run is weer vrij na een pauze en na een fout, en één proces krijgt hem ook maar één keer (#790)", async () => {
  const dir = fakeClaude("exit 1");
  const before = process.env["HOME"];
  process.env["HOME"] = dir;
  try {
    await withHome(async (home) => {
      const run = join(home, "voorbeeld.nl", "2026-12-01");
      mkdirSync(run, { recursive: true });
      const [one, two] = await Promise.all([takeRun(run), takeRun(run)]);
      assert.ok("release" in one && "running" in two);
      let asked = 0;
      const probe = async (): Promise<Answer> => {
        asked += 1;
        return { problemNl: null, blind: false };
      };
      await assert.rejects(withPath(dir, async () => runWaves({ run, choice: CLAUDE, probe, log: () => {} })), /op deze run loopt nog waves/);
      assert.equal(asked, 0, "een geweigerde start vraagt het model niets");
      one.release();
      const result = await withPath(dir, async () => runWaves({ run, choice: CLAUDE, probe: async () => ({ problemNl: null, blind: false }), log: () => {} }));
      assert.equal(result["last"], "storing");
      await assert.rejects(withPath(dir, async () => runWaves({ run, choice: { ...CLAUDE, agent: "opencode" }, models: { walks: "sonnet" }, log: () => {} })), /--models werkt alleen bij claude/);
      assert.deepEqual(readdirSync(wavesFolder(run)), []);
    });
  } finally {
    process.env["HOME"] = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("een lege HOME wijst niet naar de map waar iemand werkt (#790)", () => {
  const before = process.env["HOME"];
  process.env["HOME"] = "";
  try {
    assert.equal(isAbsolute(wavesFolder("/x/run")), true);
  } finally {
    process.env["HOME"] = before;
  }
});

test("wat in de ene map niet vast te leggen is, komt wel in de andere, en weghalen geeft nooit een fout (#790)", { skip: process.getuid?.() === 0 ? "root mag overal schrijven" : false }, async () => {
  const dir = tempDir("waves-twee-");
  const run = join(dir, "run");
  const regie = join(dir, "regie");
  mkdirSync(run);
  mkdirSync(regie);
  const before = process.env["LOEP_STARTED"];
  process.env["LOEP_STARTED"] = regie;
  const parent = spawn("/bin/sh", ["-c", "sleep 60 & wait"], { stdio: "ignore", detached: true });
  const closed = new Promise((resolve) => parent.on("close", resolve));
  const taken = await takeRun(run);
  try {
    assert.ok("release" in taken);
    const put = putAgent(parent.pid!, run);
    await untilTrue("het kind loopt", () => familyOf(parent.pid!).length === 2);
    chmodSync(regie, 0o500);
    assert.throws(() => put.putAll(), /EACCES/);
    assert.equal(readdirSync(wavesFolder(run)).filter((file) => file.endsWith("_agent")).length, 2);
    put.leave();
    assert.equal(readdirSync(wavesFolder(run)).filter((file) => file.endsWith("_agent")).length, 0);
  } finally {
    chmodSync(regie, 0o700);
    if ("release" in taken) taken.release();
    if (before === undefined) delete process.env["LOEP_STARTED"];
    else process.env["LOEP_STARTED"] = before;
    signalGroup(parent.pid!, "SIGKILL");
    await closed;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("wat een startscript laat draaien, houdt na een gewone afloop niets tegen (#790)", { timeout: 60_000 }, async () => {
  const dir = tempDir("waves-tunnel-");
  const regie = join(dir, "regie");
  mkdirSync(regie);
  const before = process.env["LOEP_STARTED"];
  process.env["LOEP_STARTED"] = regie;
  // Het script laat een tunnel draaien in zijn eigen groep, zonder de uitvoer vast te houden. De agent duurt
  // langer dan twee seconden, dus loep heeft de tunnel dan al vastgelegd.
  writeFileSync(join(dir, "claude"), `#!/bin/sh\nsleep 60 </dev/null >/dev/null 2>&1 &\necho $! >> '${dir}/tunnels'\nsleep 3\nexit 1\n`, { mode: 0o755 });
  const tunnels = (): number[] => (existsSync(join(dir, "tunnels")) ? readFileSync(join(dir, "tunnels"), "utf8").trim().split("\n").map(Number) : []);
  const run = join(dir, "run");
  mkdirSync(run);
  try {
    await withHome(async () => {
      const going = withPath(dir, async () => runWaves({ run, choice: CLAUDE, probe: async () => ({ problemNl: null, blind: false }), log: () => {} }));
      await untilTrue("de tunnel is vastgelegd", () => tunnels().length === 1 && [wavesFolder(run), regie].every((folder) => readdirSync(folder).some((file) => file.startsWith(`${String(tunnels()[0])}_`))));
      assert.equal((await going)["last"], "storing");
      assert.doesNotThrow(() => process.kill(tunnels()[0]!, 0), "de tunnel loopt nog");
      assert.deepEqual(readdirSync(regie), []);
      const again = await takeRun(run);
      assert.ok("release" in again, "de run is vrij");
      again.release();
    });
  } finally {
    if (before === undefined) delete process.env["LOEP_STARTED"];
    else process.env["LOEP_STARTED"] = before;
    for (const pid of tunnels()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Al gestopt.
      }
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("de golven controleren het model bij elke start, ook als het harnas de run begon (#799)", async () => {
  const dir = fakeClaude("exit 1");
  await withHome(async (home) => {
    const asked: string[] = [];
    const probe = async (choice: Choice): Promise<Answer> => {
      asked.push(choice.model);
      return { problemNl: "ziet niets", blind: true };
    };
    const run = join(home, "voorbeeld.nl", "2026-12-01");
    mkdirSync(run, { recursive: true });
    await withPath(dir, async () => {
      await assert.rejects(runWaves({ run, choice: CLAUDE, probe, log: () => {} }), /claude met proefmodel werkt niet: ziet niets/);
      // Een oudere loep kan deze run zijn begonnen, en die controleerde geen beeld.
      updateSite(join(home, ".loep", "state.json"), "voorbeeld.nl", { run, choice: CLAUDE });
      await assert.rejects(runWaves({ run, choice: CLAUDE, probe, log: () => {} }), /ziet niets/);
    });
    assert.deepEqual(asked, ["proefmodel", "proefmodel"]);
    assert.equal(existsSync(join(run, AGENTS_LOG)), false, "er is niets vastgelegd");
  });
  rmSync(dir, { recursive: true, force: true });
});

test("antwoordt het model nu niet, dan pauzeren de golven zoals bij elke storing, zonder agent (#799)", async () => {
  const dir = fakeClaude("echo gestart >> werk");
  await withHome(async (home) => {
    const run = join(home, "voorbeeld.nl", "2026-12-01");
    mkdirSync(run, { recursive: true });
    const result = await withPath(dir, async () => runWaves({ run, choice: CLAUDE, probe: async () => ({ problemNl: "geen antwoord: 429", blind: false, noAnswer: true }), log: () => {} }));
    assert.equal(result["last"], "storing");
    assert.match(String(result["paused"]), /^storing van het model, run gepauzeerd; start de werkstroom opnieuw.*claude met proefmodel werkt niet: geen antwoord: 429/);
    assert.equal(existsSync(join(workDirFor(run), "werk")), false, "er startte geen agent");
    assert.equal(existsSync(join(run, AGENTS_LOG)), false, "er is niets vastgelegd");
  });
  rmSync(dir, { recursive: true, force: true });
});

// Het startscript gaat aan het signaal dood, of het geeft door met exec en de agent sluit zelf af met 128 plus
// het signaal, zoals een agent die het signaal afhandelt.
for (const [how, agent] of [
  ["het script gaat aan het signaal dood", "sleep 60"],
  ["de agent sluit af met code 129", `exec '${process.execPath}' -e 'process.on("SIGHUP", () => process.exit(129)); setTimeout(() => {}, 60000)'`],
] as const) {
  test(`een tunnel stopt ook mee als de golven het einde van de agent eerder horen dan het signaal: ${how} (#901)`, { timeout: 60_000 }, async () => {
    const dir = tempDir("waves-tunnel-eerst-");
    const waves = wavesIn(dir);
    try {
      writeFileSync(join(dir, "claude"), `#!/bin/sh\nnohup sleep 60 </dev/null >/dev/null 2>&1 &\necho $! >> '${dir}/agents'\necho $$ > '${dir}/script'\n${agent}\n`, { mode: 0o755 });
      const run = join(dir, "run");
      mkdirSync(run);
      const first = waves.start(run);
      const ended = new Promise((resolve) => first.on("close", resolve));
      await untilTrue("de tunnel start", () => waves.agents().length === 1);
      const tunnel = waves.agents()[0]!;
      const files = (): string[] => readdirSync(join(dir, "thuis", ".loep", "waves"), { recursive: true }).map(String);
      await untilTrue("de tunnel is vastgelegd", () => files().some((file) => file.includes(`/${String(tunnel)}_`)));
      // Het sluiten van de terminal bereikt het script en zijn sleep net eerder dan de golven: de uitvoer sluit, en
      // pas daarna hoort het proces van de golven het signaal.
      const script = Number(readFileSync(join(dir, "script"), "utf8"));
      const below = execFileSync("pgrep", ["-P", String(script)], { encoding: "utf8" }).trim();
      // Het script eerst: is zijn sleep weg, dan loopt het zelf af, en dan is er soms geen proces meer voor het signaal.
      process.kill(script, "SIGHUP");
      for (const pid of below === "" ? [] : below.split("\n").map(Number)) if (pid !== tunnel) process.kill(pid, "SIGHUP");
      await untilTrue("het script is weg", () => {
        try {
          process.kill(script, 0);
          return false;
        } catch {
          return true;
        }
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      process.kill(-first.pid!, "SIGHUP");
      await ended;
      await untilTrue("de tunnel is weg", () => {
        try {
          process.kill(tunnel, 0);
          return false;
        } catch {
          return true;
        }
      });
      assert.equal(first.signalCode, "SIGHUP", "de golven hoorden het signaal nog");
    } finally {
      await waves.clean();
    }
  });
}
