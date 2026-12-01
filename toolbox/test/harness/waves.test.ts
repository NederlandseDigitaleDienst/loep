import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AGENTS_LOG, readJudgedOn } from "../../src/lib/judged-on.ts";
import type { Choice } from "../../src/harness/backend.ts";
import { signalGroup } from "../../src/harness/process.ts";
import type { Answer } from "../../src/harness/probe.ts";
import { updateSite } from "../../src/harness/state.ts";
import { choiceOfRun, jsonIn, runAgent, runWaves, workDirFor, workflowFunction } from "../../src/harness/waves.ts";

/*
 * The waves run the workflow file that the audit already had, with the three globals the Workflow tool
 * used to give it. These tests hold that wiring: the script loads, the arguments reach it, and an agent
 * that says nothing pauses the run instead of skipping it.
 */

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

test("de werkmap van een agent is die van de site, ook buiten de vaste map", () => {
  const home = mkdtempSync(join(tmpdir(), "waves-"));
  const before = process.env["LOEP_HOME"];
  process.env["LOEP_HOME"] = home;
  try {
    assert.equal(workDirFor(join(home, "voorbeeld.nl", "2026-11-28")), join(home, ".loep", "voorbeeld.nl"));
    assert.equal(workDirFor("/elders/site/2026-11-28"), "/elders/site");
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
  const dir = mkdtempSync(join(tmpdir(), "waves-agent-"));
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

test("een fout van het model telt als geen antwoord, ook met code 0", async () => {
  const dir = fakeClaude(`printf '%s\\n' '{"type":"result","is_error":true,"result":"API Error: limiet"}'`);
  await assert.rejects(withPath(dir, async () => runAgent(CLAUDE, "vraag", {}, dir, "/x/run")), /geen antwoord \(code 0\)/);
});

test("een agent die met een foutcode stopt telt als geen antwoord", async () => {
  const dir = fakeClaude(`printf '%s\\n' '{"type":"result","result":"klaar"}'\nexit 1`);
  await assert.rejects(withPath(dir, async () => runAgent(CLAUDE, "vraag", {}, dir, "/x/run")), /geen antwoord \(code 1\)/);
});

test("een agent draait op het model van de run, of op dat van zijn rol (#787)", async () => {
  const dir = fakeClaude(`model=""\nwhile [ $# -gt 0 ]; do case "$1" in --model) model="$2"; shift ;; esac; shift; done\nprintf '{"type":"result","result":"%s"}\\n' "$model"`);
  assert.equal(await withPath(dir, async () => runAgent(CLAUDE, "vraag", {}, dir, "/x/run")), "proefmodel");
  assert.equal(await withPath(dir, async () => runAgent(CLAUDE, "vraag", { model: "sonnet" }, dir, "/x/run")), "sonnet");
});

/** Run the body with a home of loep of its own. */
async function withHome(body: (home: string) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "waves-home-"));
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
  const dir = mkdtempSync(join(tmpdir(), "waves-command-"));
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
  const dir = mkdtempSync(join(tmpdir(), "waves-stop-"));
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
