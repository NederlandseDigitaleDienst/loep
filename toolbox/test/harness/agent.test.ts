import "./no-fence.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { AGENT_LOGS_DIR, isJudgedTask, runOneAgent, workPrompt } from "../../src/harness/agent.ts";
import { AGENTS_LOG, readJudgedOn } from "../../src/lib/judged-on.ts";
import type { Choice } from "../../src/harness/backend.ts";
import { workflowFunction } from "../../src/harness/waves.ts";
import { SEE } from "./see.ts";
import { tempDir } from "../temp-dir.ts";

/*
 * One agent for one task file, the way the waves start theirs (#902): the same words around the task, the agent
 * and the model of the run, a log in the run, and the final text as the answer.
 */

const HOME = tempDir("agent-thuis-");
process.env["HOME"] = HOME;
process.env["LOEP_HOME"] = HOME;
after(() => rmSync(HOME, { recursive: true, force: true }));

// loep refuses a choice whose agent is not on PATH, also with an own command. CI has no claude, so a stub stands
// on PATH for that check; each test runs its own fake through `command`.
const STUB = tempDir("agent-pad-");
writeFileSync(join(STUB, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
process.env["PATH"] = `${STUB}:${process.env["PATH"] ?? "/usr/bin:/bin"}`;
after(() => rmSync(STUB, { recursive: true, force: true }));

const cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const SEEN = async (): Promise<{ problemNl: null; blind: false }> => ({ problemNl: null, blind: false });

/** A fake claude: it reads the picture of the question before the agent, and answers the task with `answer`. */
function fakeClaude(answer: string): { bin: string; choice: Choice } {
  const bin = tempDir("agent-bin-");
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
case "$2" in "Open met Read dit bestand:"*) echo "{\\"type\\":\\"result\\",\\"result\\":\\"${SEE}\\"}"; exit 0 ;; esac
printf '%s' "$2" > "${bin}/prompt"
${answer}
`,
    { mode: 0o755 },
  );
  return { bin, choice: { agent: "claude", model: "proefmodel", command: join(bin, "claude"), passEnv: [] } };
}

function aRun(): { run: string; task: string } {
  const run = join(mkdtempSync(join(HOME, "site-")), "2026-12-04");
  mkdirSync(join(run, "tasks", "weeg"), { recursive: true });
  const task = join(run, "tasks", "weeg", "taak.md");
  writeFileSync(task, "Weeg de bevindingen.\n");
  return { run, task };
}

test("de opdracht om het bestand heen is die van de werkstroom (#902)", async () => {
  const prompts: string[] = [];
  let stand = 0;
  const workflow = workflowFunction();
  await workflow(
    { cli: "/x/cli.ts", run: "/x/run", neverOpen: ["geheim.example"] },
    async (prompt: string, options: { phase?: string }) => {
      prompts.push(prompt);
      if (options.phase !== "Stand") return "klaar";
      stand += 1;
      return stand === 1 ? { phase: "walks", walks: [{ id: "start", attempts: 0 }], judges: [], verifiers: [], finishers: [] } : stand === 2 ? "ok" : { phase: "done", walks: [], judges: [], verifiers: [], finishers: [] };
    },
    (thunks: Array<() => Promise<unknown>>) => Promise.all(thunks.map((thunk) => thunk())),
    () => {},
  );
  const own = workPrompt("/x/run/rondgang/start.md", ["geheim.example"]);
  assert.ok(prompts.includes(own), "de werkstroom geeft een rondgang precies deze opdracht");
  assert.match(own, /^Lees het bestand \/x\/run\/rondgang\/start\.md en voer de opdracht/);
  assert.match(own, /geheim\.example/);
  assert.doesNotMatch(workPrompt("/x/taak.md"), /Open of bevraag nooit/);
});

test("één agent geeft zijn eindtekst, met het logboek in de run en zonder geheimen (#902)", async () => {
  const { run, task } = aRun();
  const { choice } = fakeClaude(`echo "sleutel $AGENT_PROEF_KEY" >&2\nprintf '%s\\n' '{"type":"result","result":"gewogen"}'`);
  process.env["AGENT_PROEF_KEY"] = "geheim-1234";
  try {
    const result = await runOneAgent({ run, task, choice, probe: SEEN, log: () => {} });
    assert.equal(result.answer, "gewogen");
    assert.equal(result.error, null);
    assert.equal(join(run, AGENT_LOGS_DIR), join(result.logFile, ".."));
    assert.match(result.logFile, /-tasks-weeg-taak\.log$/);
    const log = readFileSync(result.logFile, "utf8");
    assert.match(log, /opdracht: .*tasks\/weeg\/taak\.md/);
    assert.match(log, /afsluitcode 0/);
    assert.match(log, /eindtekst\ngewogen/);
    assert.doesNotMatch(log, /geheim-1234/);
  } finally {
    delete process.env["AGENT_PROEF_KEY"];
  }
  const prompt = readFileSync(join(choice.command!, "..", "prompt"), "utf8");
  assert.equal(prompt, workPrompt(task));
});

test("elke agent krijgt de verboden van de run boven zijn opdracht, wie die opdracht ook schreef", async () => {
  const { run, task } = aRun();
  const { bin, choice } = fakeClaude(`printf '%s\\n' '{"type":"result","result":"klaar"}'`);
  writeFileSync(join(run, "bans.json"), JSON.stringify({ version: 1, forbidden: ["Open geen chat met een medewerker"], neverPress: ["Bel mij terug"] }));
  await runOneAgent({ run, task, choice, probe: SEEN, log: () => {} });
  const prompt = readFileSync(join(bin, "prompt"), "utf8");
  assert.match(prompt, /^Wat op deze site niet mag\./);
  assert.match(prompt, /Open geen chat met een medewerker/);
  assert.match(prompt, /"Bel mij terug"/);
  assert.ok(prompt.endsWith(workPrompt(task)));
});

test("een rondgang of oordeel via audit agent staat in agents.jsonl, een weging niet (#902, review)", async () => {
  const { run, task } = aRun();
  assert.equal(isJudgedTask(run, join(run, "rondgang", "start.md")), true);
  assert.equal(isJudgedTask(run, join(run, "tasks", "1.1.1", "beoordeel.md")), true);
  assert.equal(isJudgedTask(run, join(run, "tasks", "1.1.1", "verifieer.md")), true);
  assert.equal(isJudgedTask(run, join(run, "tasks", "1.1.1", "afmaak.md")), true);
  assert.equal(isJudgedTask(run, task), false);
  assert.equal(isJudgedTask(run, join(run, "explore", "verken.md")), false);
  assert.equal(isJudgedTask(run, join(run, "tasks", "a", "b", "beoordeel.md")), false);
  const { choice } = fakeClaude(`printf '%s\\n' '{"type":"result","result":"klaar"}'`);
  await runOneAgent({ run, task, choice, probe: SEEN, log: () => {} });
  assert.equal(existsSync(join(run, AGENTS_LOG)), false);
  mkdirSync(join(run, "tasks", "1.1.1"), { recursive: true });
  const judge = join(run, "tasks", "1.1.1", "beoordeel.md");
  writeFileSync(judge, "Beoordeel.\n");
  await runOneAgent({ run, task: judge, choice, probe: SEEN, log: () => {} });
  assert.deepEqual(readJudgedOn(run), [{ agent: "claude", model: "proefmodel", images: true }]);
});

test("een agent zonder antwoord is een fout, en het logboek zegt waarom (#902)", async () => {
  const { run, task } = aRun();
  const { choice } = fakeClaude(`echo 'model kapot' >&2\nexit 3`);
  const result = await runOneAgent({ run, task, choice, probe: SEEN, log: () => {} });
  assert.equal(result.answer, null);
  assert.match(String(result.error), /gaf geen antwoord \(code 3\): model kapot/);
  assert.match(readFileSync(result.logFile, "utf8"), /geen antwoord na \d+s/);
});

test("een agent die door eigen toedoen niets oplevert, is ook een fout", async () => {
  const { run, task } = aRun();
  const { choice } = fakeClaude(`printf '%s\\n' '{"type":"result","subtype":"error_max_turns","is_error":true}'`);
  const result = await runOneAgent({ run, task, choice, probe: SEEN, log: () => {} });
  assert.deepEqual([result.answer, result.error], [null, "de agent bereikte het maximum aantal beurten"]);
  assert.match(readFileSync(result.logFile, "utf8"), /geen antwoord na \d+s: de agent bereikte het maximum aantal beurten/);
});

test("een model dat het beeld niet leest start geen agent (#902)", async () => {
  const { run, task } = aRun();
  const { bin, choice } = fakeClaude(`printf '%s\\n' '{"type":"result","result":"gewogen"}'`);
  await assert.rejects(runOneAgent({ run, task, choice, probe: async () => ({ problemNl: "het las het getal niet", blind: true }), log: () => {} }), /de agent start niet: claude met proefmodel.* werkt niet: het las het getal niet/);
  assert.equal(existsSync(join(bin, "prompt")), false);
  assert.equal(existsSync(join(run, AGENT_LOGS_DIR)), false);
});

test("loep audit agent drukt de eindtekst af, en eindigt met een fout als de agent niets gaf (#902)", () => {
  const { run, task } = aRun();
  const call = (choice: Choice, ...extra: string[]) =>
    spawnSync("node", [cli, "audit", "agent", "--run", run, "--task", task, "--agent", choice.agent, "--model", choice.model, "--command", choice.command!, ...extra], {
      env: { ...process.env, PATH: `${join(choice.command!, "..")}:${process.env["PATH"]}` },
      encoding: "utf8",
    });
  const good = call(fakeClaude(`printf '%s\\n' '{"type":"result","result":"gewogen"}'`).choice);
  assert.equal(good.status, 0, good.stderr);
  assert.equal(good.stdout, "gewogen\n");
  assert.equal(readdirSync(join(run, AGENT_LOGS_DIR)).length, 1);
  const bad = call(fakeClaude("exit 2").choice);
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, "");
  assert.match(bad.stderr, /de agent gaf geen antwoord: .*code 2.*Het logboek staat in /);
  const missing = spawnSync("node", [cli, "audit", "agent", "--run", run], { encoding: "utf8" });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /agent vraagt --task/);
  const noModel = spawnSync("node", [cli, "audit", "agent", "--run", run, "--task", task], { encoding: "utf8" });
  assert.match(noModel.stderr, /agent heeft --agent en --model nodig/);
});

test("op een verzegelde run start alleen de agent van een nameting, met zijn logboek buiten het zegel (#902)", () => {
  const { run, task } = aRun();
  writeFileSync(join(run, "inventory.json"), "{}");
  const sealed = spawnSync("node", [cli, "audit", "seal", "--run", run], { encoding: "utf8" });
  assert.equal(sealed.status, 0, sealed.stderr);
  const { choice } = fakeClaude(`printf '%s\\n' '{"type":"result","result":"nog aanwezig"}'`);
  const call = (file: string) =>
    spawnSync("node", [cli, "audit", "agent", "--run", run, "--task", file, "--agent", "claude", "--model", "proefmodel", "--command", choice.command!], {
      env: { ...process.env, PATH: `${join(choice.command!, "..")}:${process.env["PATH"]}` },
      encoding: "utf8",
    });
  const refused = call(task);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /verzegeld/);
  const recheck = join(run, "rechecks", "1.1.1", "nu");
  mkdirSync(recheck, { recursive: true });
  writeFileSync(join(recheck, "opdracht.md"), "Meet opnieuw.\n");
  const allowed = call(join(recheck, "opdracht.md"));
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(allowed.stdout, "nog aanwezig\n");
  assert.ok(readdirSync(recheck).some((file) => /^agent-.*\.log$/.test(file)));
  assert.equal(existsSync(join(run, AGENT_LOGS_DIR)), false);
  assert.equal(spawnSync("node", [cli, "audit", "verify", "--run", run], { encoding: "utf8" }).status, 0);
});
