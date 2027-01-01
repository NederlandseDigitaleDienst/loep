import "./no-fence.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Site } from "../../src/harness/backlog.ts";
import { toolboxCli } from "../../src/harness/paths.ts";
import { stepOf } from "../../src/harness/backend.ts";
import { isSealed, readQuestion, readTranscript, runSnapshot } from "../../src/harness/run.ts";
import { gbPerRun, handOutMissing, outagePacing, runSite as runSiteFor, spaceForRunNl, spaceProblemNl, spaceStep, NotStartedError, StoppedError } from "../../src/harness/runner.ts";
import { choiceOfRun } from "../../src/harness/waves.ts";
import { signalGroup } from "../../src/harness/process.ts";
import { readState, siteState, updateSite, regieRuns } from "../../src/harness/state.ts";
import { tempDir } from "../temp-dir.ts";

/** The fake regie seals the way the regie does: with loep, so that `verify` agrees. */
const SEAL = `node ${toolboxCli} seal --run "$run" >/dev/null`;
/** A fake regie that did something leaves a result in the run: that is what growth is (#741). */
const WORK = `mkdir -p "$run/uitkomst" && echo '{}' > "$run/uitkomst/stap-$n.json"`;

const site = (overrides: Partial<Site> = {}): Site => ({
  url: "https://www.voorbeeld.nl/",
  slug: "voorbeeld.nl",
  name: "Voorbeeld",
  organisation: "Ministerie van Voorbeeld",
  purpose: "verbeteren",
  sending: { allow: false, max: null, to: [] },
  alsoOrigins: [],
  outsideOrigins: [],
  excludePaths: [], urls: null, chosen: null, maxPages: null, previous: null,
  neverOpen: [],
  forbidden: [],
  neverPress: [],
  login: null,
  atOnce: 3,
  navigationDelay: null,
  mailbox: null,
  choice: { agent: "claude", model: "proefmodel", command: null, passEnv: [] },
  vendorTags: [],
  note: "",
  ...overrides,
});

/** `runSite` on a model that answers; a test of the question itself gives its own probe. */
const runSite = (options: Parameters<typeof runSiteFor>[0]): ReturnType<typeof runSiteFor> => runSiteFor({ probe: async () => null, ...options });

/** A home of loep in a temporary folder, with a `claude` on the path that does what the body says. */
function fakeHome(body: string): string {
  const home = tempDir("backlog-home-");
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  process.env["LOEP_HOME"] = home;
  // De schijf van de machine waar de proef draait zegt niets over wat hier getest wordt.
  process.env["LOEP_MIN_FREE_GB"] = "0";
  process.env["PATH"] = `${bin}:${process.env["PATH"]}`;
  return home;
}

test("een regel van de stream zegt welke stap de regie doet", () => {
  const bash = (command: string): string => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] } });
  assert.equal(stepOf("claude", bash("node /x/toolbox/src/cli.ts gate --run /r")), "gate");
  assert.equal(stepOf("claude", bash("node /x/toolbox/src/cli.ts pending --run /r --brief")), "pending");
  // Een stap van het onderzoek staat onder audit: de laag zegt waar hij zit, niet wat hij is.
  assert.equal(stepOf("claude", bash("node /x/toolbox/src/cli.ts audit check-gate --run /r")), "check-gate");
  assert.equal(stepOf("claude", bash("node /x/toolbox/src/cli.ts audit sweep --run /r")), "sweep");
  assert.equal(stepOf("claude", bash("node /x/toolbox/src/cli.ts dev procedures")), "procedures");
  assert.equal(stepOf("claude", bash("ls /r")), null);
  assert.equal(stepOf("claude", JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Workflow", input: {} }] } })), "werkstroom");
  assert.equal(stepOf("claude", JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Task", input: {} }] } })), "subagent");
  assert.equal(stepOf("claude", '{"type":"system","subtype":"init"}'), "gestart");
  assert.equal(stepOf("claude", "geen json"), null);
});

test("een vraag met een commando wordt uit elkaar gehouden", () => {
  const home = fakeHome(":");
  const dir = join(home, "vraag");
  mkdirSync(dir, { recursive: true });
  assert.equal(readQuestion(dir), null);
  writeFileSync(join(dir, "vraag.md"), "# Vraag\n\nMag het versturen?\n\n```\nnode cli.ts inventory x\n```\n");
  assert.deepEqual(readQuestion(dir), { textNl: "Mag het versturen?", command: "node cli.ts inventory x" });
});

test("een regie die een vraag achterlaat, zet de site op vraagt en bewaart het commando", async () => {
  const home = fakeHome(`cat > vraag.md <<'EOF'
# Vraag

Mag de gebruiker inloggen?

\`\`\`
node /x/cli.ts login --run /r --url https://www.voorbeeld.nl/inloggen
\`\`\`
EOF
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"node /x/cli.ts gate"}}]}}'
echo "$@" > args.txt
echo "$CLAUDE_CONFIG_DIR" > config.txt
echo '{"type":"result","result":"klaar"}'`);
  const state = await runSite({ site: site() });
  assert.equal(state.phase, "vraagt");
  assert.match(state.question?.textNl ?? "", /inloggen/);
  assert.equal(state.question?.command, "node /x/cli.ts login --run /r --url https://www.voorbeeld.nl/inloggen");
  assert.equal(state.step, "gate");
  const dir = join(home, ".loep", "voorbeeld.nl");
  assert.equal((readFileSync(join(dir, "config.txt"), "utf8")).trim(), join(home, ".loep", "claude-home"));
  const args = readFileSync(join(dir, "args.txt"), "utf8");
  // De opdracht staat met de procedure in de systeemopdracht, en niet in het gesprek: dat wordt samengevat.
  const brief = /--append-system-prompt-file (\S+)/.exec(args)?.[1] ?? "";
  assert.equal(brief, join(dir, "opdracht.md"));
  assert.match(readFileSync(brief, "utf8"), /# Procedure[\s\S]*# Je opdracht[\s\S]*https:\/\/www\.voorbeeld\.nl/);
  assert.doesNotMatch(args, /voorbeeld\.nl\/ /);
  assert.match(args, /--add-dir/);
  assert.equal(readState(join(home, ".loep", "state.json")).sites["voorbeeld.nl"]?.phase, "vraagt");
});

test("de regie begint in de map van de site en de run staat in de state", async () => {
  const home = fakeHome("pwd > cwd.txt\necho '{\"type\":\"result\",\"result\":\"niets\"}'");
  const state = await runSite({ site: site({ slug: "tweede.example" }) });
  assert.equal(state.phase, "fout");
  assert.equal(state.step, null);
  const dir = join(home, ".loep", "tweede.example");
  // macOS geeft /tmp als /private/var/... terug: de werkmap van de regie moet dezelfde map zijn, niet dezelfde letters.
  assert.equal(realpathSync(readFileSync(join(dir, "cwd.txt"), "utf8").trim()), realpathSync(dir));
  assert.ok(state.run?.startsWith(join(home, "tweede.example")));
});

test("een regie die voor haar eerste stap met een fout stopt, zegt welke fout dat was (#962)", async () => {
  const home = fakeHome("echo 'oude fout' >&2\nexit 1");
  const first = await runSite({ site: site({ slug: "derde.example" }) });
  assert.equal(first.step, "start, fout van de agent: oude fout");
  writeFileSync(join(home, "bin", "claude"), "#!/bin/sh\nprintf 'Error: Unexpected error\\ndatabase is locked\\n' >&2\nexit 1\n", { mode: 0o755 });
  const state = await runSite({ site: site({ slug: "derde.example" }) });
  assert.equal(state.phase, "fout");
  assert.equal(state.step, "start, fout van de agent: database is locked");
  // Without a word on its error stream nothing is made up, also not the error of an earlier start.
  writeFileSync(join(home, "bin", "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  assert.equal((await runSite({ site: site({ slug: "derde.example" }) })).step, null);
});

test("de vraag van een vorige stop wordt bewaard, niet overschreven", async () => {
  const home = fakeHome("echo '{\"type\":\"result\",\"result\":\"niets\"}'");
  const dir = join(home, ".loep", "voorbeeld.nl");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "vraag.md"), "# Vraag\n\neerder\n");
  await runSite({ site: site() });
  // In a folder of its own: next to the work of the regie the dated name reads as an example to follow.
  const kept = readdirSync(join(dir, "vragen"));
  assert.equal(kept.length, 1);
  assert.match(readFileSync(join(dir, "vragen", kept[0]!), "utf8"), /eerder/);
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith("vraag")), []);
});

test("een vraag onder een naam met een datum bereikt de gebruiker ook", async () => {
  // Seen when the login of a run expired: the regie wrote its question twice, under the kind of name loep gave answered ones.
  const home = fakeHome(`printf 'Log opnieuw in, eerste versie.\n' > vraag-2026-12-25T14-02-55.md
touch -d '2 minutes ago' vraag-2026-12-25T14-02-55.md 2>/dev/null || touch -t 202001010000 vraag-2026-12-25T14-02-55.md
printf '# Vraag\n\nLog opnieuw in.\n\n\\140\\140\\140\nnode /x/cli.ts login --run /r\n\\140\\140\\140\n' > vraag-2026-12-25T14-03-18.md
echo '{"type":"result","result":"klaar"}'`);
  const state = await runSite({ site: site() });
  assert.equal(state.phase, "vraagt");
  assert.deepEqual(state.question, { textNl: "Log opnieuw in.", command: "node /x/cli.ts login --run /r" });
  const dir = join(home, ".loep", "voorbeeld.nl");
  assert.match(readFileSync(join(dir, "vraag.md"), "utf8"), /Log opnieuw in\.\n/, "waar loep en de documentatie naar verwijzen");
  assert.match(readFileSync(join(dir, "loep.log"), "utf8"), /vraag-2026-12-25T14-03-18\.md/);
});

test("een beantwoorde vraag uit een eerdere versie van loep telt niet als een nieuwe", async () => {
  const home = fakeHome("echo '{\"type\":\"result\",\"result\":\"niets\"}'");
  const dir = join(home, ".loep", "voorbeeld.nl");
  mkdirSync(dir, { recursive: true });
  const old = "vraag-2026-12-24T09-00-00-000Z.md";
  writeFileSync(join(dir, old), "Al beantwoord?");
  assert.notEqual((await runSite({ site: site() })).phase, "vraagt");
  assert.equal(readFileSync(join(dir, "vragen", old), "utf8"), "Al beantwoord?");
});

test("na een loep die werd gestopt telt alleen een gedateerde vraag van de laatste regie", async () => {
  const home = fakeHome("echo '{\"type\":\"result\",\"result\":\"niets\"}'");
  const dir = join(home, ".loep", "voorbeeld.nl");
  const statePath = join(home, ".loep", "state.json");
  await runSite({ site: site() });
  const killed = (): unknown => updateSite(statePath, "voorbeeld.nl", { phase: "loopt", pid: 999_999, regieSince: new Date(Date.now() - 60_000).toISOString() });
  const path = join(dir, "vraag-2026-12-25T14-03-18.md");
  writeFileSync(path, "Al beantwoord?");
  utimesSync(path, new Date(), new Date(Date.now() - 3_600_000));
  killed();
  assert.notEqual((await runSite({ site: site() })).phase, "vraagt");
  writeFileSync(path, "Nog niet getoond?");
  killed();
  const state = await runSite({ site: site() });
  assert.equal(state.question?.textNl, "Nog niet getoond?");
});

test("een run met een zegel is klaar", () => {
  const home = fakeHome(":");
  const run = join(home, "run");
  mkdirSync(run, { recursive: true });
  assert.equal(isSealed(run), false);
  writeFileSync(join(run, "inventory.json"), "{}\n");
  spawnSync("node", [toolboxCli, "seal", "--run", run]);
  assert.equal(isSealed(run), true);
  // Na een antwoord van een mens hoort de run opnieuw door evaluate, render en seal; het oude zegel telt dan niet.
  mkdirSync(join(run, "antwoorden"));
  writeFileSync(join(run, "antwoorden", "1.4.3.json"), "{}\n");
  assert.equal(isSealed(run), false);
});

test("een regie die haar beurt teruggeeft met een half af onderzoek wordt door loep verder gestuurd", async () => {
  // Precies wat er in de praktijk gebeurde: de regie meldt dat de verkenner bezig is en stopt.
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
n=0; [ -f beurten ] && n=$(cat beurten); n=$((n + 1)); echo $n > beurten
cp opdracht.md "opdracht-$n.md"
if [ "$n" = "1" ]; then ${WORK}; fi
if [ "$n" = "2" ]; then ${SEAL}; fi
echo '{"type":"result","result":"klaar"}'`);
  const state = await runSite({ site: site() });
  assert.equal(state.phase, "klaar");
  assert.equal(state.continues, 0, "een afgemaakte run telt geen beurten meer");
  const dir = join(home, ".loep", "voorbeeld.nl");
  assert.equal(readFileSync(join(dir, "beurten"), "utf8").trim(), "2");
  const tweede = readFileSync(join(dir, "opdracht-2.md"), "utf8");
  assert.match(tweede, /De vorige beurt stopte zonder een vraag/);
  assert.match(tweede, /pending --run .* --brief/);
  assert.match(readFileSync(join(dir, "loep.log"), "utf8"), /beurt 1 van 20/);
});

test("een beurt die golven en sessies draaide en antwoorden schreef is groei, ook zonder stap in het manifest (#741)", async () => {
  // De golven, de sessies en `audit waves` schrijven geen manifeststap: hun werk staat in de run zelf.
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
n=0; [ -f beurten ] && n=$(cat beurten); n=$((n + 1)); echo $n > beurten
if [ "$n" = "1" ]; then mkdir -p "$run/antwoorden" && echo '{}' > "$run/antwoorden/1.1.1.json"; fi
if [ "$n" = "2" ]; then ${SEAL}; fi
echo '{"type":"result","result":"klaar"}'`);
  const state = await runSite({ site: site() });
  assert.equal(state.phase, "klaar", "de antwoorden van de eerste beurt tellen als groei");
  const dir = join(home, ".loep", "voorbeeld.nl");
  assert.equal(readFileSync(join(dir, "beurten"), "utf8").trim(), "2");
});

test("een regie die de run niet laat groeien krijgt geen tweede beurt", async () => {
  // Zonder deze grens kost een regie die vastloopt twintig keer dezelfde minuten.
  const home = fakeHome(`n=0; [ -f beurten ] && n=$(cat beurten); n=$((n + 1)); echo $n > beurten
echo '{"type":"result","result":"niets"}'`);
  const state = await runSite({ site: site() });
  assert.equal(state.phase, "fout");
  const dir = join(home, ".loep", "voorbeeld.nl");
  assert.equal(readFileSync(join(dir, "beurten"), "utf8").trim(), "1");
  assert.match(readFileSync(join(dir, "loep.log"), "utf8"), /niet veranderd/);
});

/** What claude writes when the service gave nothing but a 502. */
const BAD_GATEWAY = `echo '{"type":"result","subtype":"success","is_error":true,"api_error_status":502,"result":"API Error: 502"}'; exit 1`;
const TURNS = `run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
n=0; [ -f beurten ] && n=$(cat beurten); n=$((n + 1)); echo $n > beurten`;

/** Waits of milliseconds instead of minutes, for one test. */
async function withPacing(pacing: { waitsMs: number[]; limitMs: number }, body: () => Promise<void>): Promise<void> {
  const before = { ...outagePacing };
  Object.assign(outagePacing, pacing);
  try {
    await body();
  } finally {
    Object.assign(outagePacing, before);
  }
}

test("na een storing van het model wacht loep en gaat de regie verder, ook als de run niet veranderde", async () => {
  // What happened: a 502 right after the gate, then a turn with nothing but 502s, and loep stopped with nineteen turns left.
  const home = fakeHome(`${TURNS}
if [ "$n" = "1" ]; then ${WORK}; echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"node /x/cli.ts gate"}}]}}'; ${BAD_GATEWAY}; fi
if [ "$n" -lt "4" ]; then ${BAD_GATEWAY}; fi
${SEAL}
echo '{"type":"result","result":"klaar"}'`);
  // The first answer is the one before the start; after the first turn the model stays away for one question more.
  const answers = [null, "geen antwoord", null];
  let asked = 0;
  await withPacing({ waitsMs: [5], limitMs: 60_000 }, async () => {
    const state = await runSite({ site: site(), probe: async () => answers[asked++] ?? null });
    assert.equal(state.phase, "klaar");
  });
  const dir = join(home, ".loep", "voorbeeld.nl");
  assert.equal(readFileSync(join(dir, "beurten"), "utf8").trim(), "4");
  assert.equal(asked, 5, "voor elke volgende beurt antwoordde het model eerst");
  const log = readFileSync(join(dir, "loep.log"), "utf8");
  assert.match(log, /storing van het model: fout 502 \(Bad Gateway\)/);
  assert.match(log, /het model werkt nog niet: geen antwoord/);
  assert.match(log, /beurt 1 van 20/);
  assert.doesNotMatch(log, /beurt 2 van 20|niet veranderd/, "een beurt zonder één antwoord telt niet mee");
  assert.match(readFileSync(join(dir, "opdracht.md"), "utf8"), /pending --run .* --brief/);
});

test("duurt de storing te lang, dan stopt loep en noemt het de storing", async () => {
  const home = fakeHome(`${TURNS}
${BAD_GATEWAY}`);
  let asked = 0;
  await withPacing({ waitsMs: [20], limitMs: 1_500 }, async () => {
    const state = await runSite({ site: site(), probe: async () => (asked++ === 0 ? null : "geen antwoord") });
    assert.equal(state.phase, "fout");
    assert.match(state.step ?? "", /^storing van het model: fout 502 \(Bad Gateway\), .* lang$/);
  });
  const dir = join(home, ".loep", "voorbeeld.nl");
  assert.equal(readFileSync(join(dir, "beurten"), "utf8").trim(), "1", "zolang het model zwijgt begint er geen beurt");
  assert.match(readFileSync(join(dir, "loep.log"), "utf8"), /loep resume voorbeeld\.nl/);
  // Also when the question gets an answer and the regie does not: the outage goes on, and so does its clock.
  await withPacing({ waitsMs: [20], limitMs: 1_500 }, async () => {
    const state = await runSite({ site: site(), byPerson: true });
    assert.equal(state.phase, "fout");
    assert.match(state.step ?? "", /^storing van het model/);
  });
  assert.ok(Number(readFileSync(join(dir, "beurten"), "utf8")) > 2);
});

test("een stop tijdens het wachten op het model pauzeert de site meteen", async () => {
  const home = fakeHome(`${TURNS}
${BAD_GATEWAY}`);
  const stop = new AbortController();
  const began = Date.now();
  await withPacing({ waitsMs: [60_000], limitMs: 120_000 }, async () => {
    const state = await runSite({ site: site(), signal: stop.signal, onStep: (step) => { if (step.startsWith("wacht op het model")) setTimeout(() => stop.abort(), 50); } });
    assert.equal(state.phase, "gepauzeerd");
  });
  assert.ok(Date.now() - began < 30_000);
  assert.equal(readFileSync(join(home, ".loep", "voorbeeld.nl", "beurten"), "utf8").trim(), "1");
});

test("een tweede run van dezelfde dag komt naast de eerste, niet erover heen", async () => {
  // Een run hoort bij één checkout; na een nieuwe versie is er geen doorgaan maar een nieuwe run.
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
${SEAL}
echo '{"type":"result","result":"klaar"}'`);
  const first = await runSite({ site: site() });
  assert.equal(first.phase, "klaar");
  const second = await runSite({ site: site(), newRun: true });
  assert.equal(second.phase, "klaar");
  assert.notEqual(first.run, second.run);
  assert.match(second.run ?? "", /-\d+$/);
  assert.ok(existsSync(first.run ?? ""));
  assert.ok(existsSync(second.run ?? ""));
});

test("een run uit een andere checkout hervat niet, en --new zegt wat dan wel kan", async () => {
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
${SEAL}
echo '{"type":"result","result":"klaar"}'`);
  await runSite({ site: site() });
  const path = join(home, ".loep", "state.json");
  const state = readState(path);
  state.sites["voorbeeld.nl"]!.version = { plugin: "0.1.0", describe: "v0.1.0-1-g0000000", sha: "0000000" };
  writeFileSync(path, JSON.stringify(state));
  await assert.rejects(() => runSite({ site: site() }), /--new/);
  const fresh = await runSite({ site: site(), newRun: true });
  assert.equal(fresh.phase, "klaar");
  assert.notEqual(readState(path).sites["voorbeeld.nl"]!.version?.sha, "0000000");
});

test("een verzegelde run zonder evaluatie geeft geen rapport uit, en zegt dat", async () => {
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
${SEAL}
echo '{"type":"result","result":"klaar"}'`);
  const state = await runSite({ site: site() });
  assert.equal(state.phase, "klaar");
  assert.deepEqual(state.handouts, []);
  assert.match(readFileSync(join(home, ".loep", "voorbeeld.nl", "loep.log"), "utf8"), /geen rapport om uit te geven/);
});

test("een verzegelde run met een evaluatie geeft het rapport uit onder de naam van de site", async () => {
  // De hele keten: loep roept loep handout aan, en de naam zegt de slug en niet de host van de url.
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
mkdir -p "$run/report"
echo '{"site":{"baseUrl":"https://www.voorbeeld.nl/","name":"Voorbeeld"},"evaluatedAt":"2026-11-23T10:00:00.000Z","criteria":[]}' > "$run/evaluation.json"
echo pdf > "$run/report/rapport.pdf"
${SEAL}
echo '{"type":"result","result":"klaar"}'`);
  const state = await runSite({ site: site() });
  assert.equal(state.phase, "klaar");
  assert.deepEqual(state.handouts.map((file) => file.slice(file.lastIndexOf("/") + 1)), ["rapport-voorbeeld.nl-2026-11-23-concept.pdf"]);
  assert.ok(existsSync(join(home, "rapporten", "rapport-voorbeeld.nl-2026-11-23-concept.pdf")));
  assert.equal(readFileSync(join(home, "rapporten", "rapport-voorbeeld.nl-2026-11-23-concept.pdf"), "utf8"), "pdf\n");
});

test("een run die klaar was voordat loep rapporten uitgaf, krijgt ze alsnog", async () => {
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
mkdir -p "$run/report"
echo '{"site":{"baseUrl":"https://www.voorbeeld.nl/","name":"Voorbeeld"},"evaluatedAt":"2026-11-23T10:00:00.000Z","criteria":[]}' > "$run/evaluation.json"
echo pdf > "$run/report/rapport.pdf"
${SEAL}
echo '{"type":"result","result":"klaar"}'`);
  const state = await runSite({ site: site() });
  assert.equal(state.handouts.length, 1);
  // De stand van toen: klaar, maar zonder de kopie.
  const path = join(home, ".loep", "state.json");
  const older = readState(path);
  older.sites["voorbeeld.nl"]!.handouts = [];
  writeFileSync(path, JSON.stringify(older));
  rmSync(join(home, "rapporten"), { recursive: true, force: true });
  const again = handOutMissing("voorbeeld.nl", siteState(readState(path), "voorbeeld.nl"));
  assert.equal(again.length, 1);
  assert.deepEqual(readState(path).sites["voorbeeld.nl"]!.handouts, again);
  assert.ok(existsSync(again[0]!));
});

test("onder de vijftien gigabyte begint loep geen run", () => {
  // Een run van uren schrijft gigabytes; loopt de schijf vol, dan is de run weg en het rapport ook.
  delete process.env["LOEP_MIN_FREE_GB"];
  assert.match(spaceProblemNl(9) ?? "", /9 GB vrij; onder 15 GB/);
  assert.equal(spaceProblemNl(15), null);
  assert.equal(spaceProblemNl(null), null, "een schijf die niet te lezen is, is geen reden om te weigeren");
  // Een run die al begon, staat niet uren stil om ruimte die hij niet meer nodig heeft (#541).
  assert.equal(spaceProblemNl(14, true), null);
  assert.equal(spaceProblemNl(5, true), null);
  assert.match(spaceProblemNl(4, true) ?? "", /4 GB vrij; onder 5 GB gaat loep niet verder/);
  process.env["LOEP_MIN_FREE_GB"] = "2";
  assert.equal(spaceProblemNl(2, true), null, "wie de vloer zelf lager zet, houdt die lagere vloer");
  delete process.env["LOEP_MIN_FREE_GB"];
});

test("de vloer is voor de laatste site die start; de sites daarvoor hebben ruimte van zichzelf nodig (#783)", () => {
  // Zonder deze grens begonnen drie runs van elk twee gigabyte op dezelfde vijftien: de schijf liep vol
  // halverwege, en dan is niet alleen de run weg maar ook het rapport dat eruit had moeten komen.
  assert.equal(spaceForRunNl(40, 1, 15, 2), null, "één site heeft aan de vloer genoeg");
  assert.equal(spaceForRunNl(18, 3, 15, 2), "er is 18 GB vrij; 3 sites die nu starten hebben samen 19 GB nodig (15 GB vloer, en 2 GB voor elke site na de eerste). Start er minder met --sites, of maak ruimte");
  assert.equal(spaceForRunNl(19, 3, 15, 2), null, "precies genoeg is genoeg");
  assert.match(spaceForRunNl(16, 2, 15, 2) ?? "", /2 sites die nu starten hebben samen 17 GB nodig/);
  assert.equal(spaceForRunNl(null, 3, 15, 2), null, "een schijf die niet te lezen is, is geen reden om te weigeren");
  // Hoeveel een run schrijft, verschilt per machine; twee is de stand, en LOEP_GB_PER_RUN zegt het anders.
  const before = process.env["LOEP_GB_PER_RUN"];
  try {
    delete process.env["LOEP_GB_PER_RUN"];
    assert.equal(gbPerRun(), 2);
    process.env["LOEP_GB_PER_RUN"] = "5";
    assert.equal(gbPerRun(), 5);
    process.env["LOEP_GB_PER_RUN"] = "veel";
    assert.equal(gbPerRun(), 2, "een waarde die geen getal is, maakt de grens niet losser");
  } finally {
    // Een assertie die hier faalt, laat de rest van het bestand niet met "veel" ronddraaien.
    if (before === undefined) delete process.env["LOEP_GB_PER_RUN"];
    else process.env["LOEP_GB_PER_RUN"] = before;
  }
});

test("de vijfminutencontrole zegt het één keer, opnieuw bij een daling, en zwijgt als de schijf niet te lezen is (#783)", () => {
  // Onder de vloer: één regel, en de state houdt de ruimte en de vloer van dat moment.
  const below = spaceStep(9, 15, null);
  assert.equal(below.logNl, "de schijf is onder de vloer: 9 GB vrij (vloer 15 GB); de run gaat door, maar maak ruimte");
  assert.deepEqual(below.lowSpace, { gb: 9, floor: 15 });
  assert.equal(below.warned, 9);
  // Eronder blijven zonder nieuwe daling: niets te zeggen en de state blijft.
  assert.deepEqual(spaceStep(9, 15, 9), { logNl: null, lowSpace: undefined, warned: 9 });
  assert.equal(spaceStep(10, 15, 9).logNl, null, "iets meer ruimte is geen herstel");
  // Dieper: opnieuw een regel, met het nieuwe getal.
  assert.match(spaceStep(4, 15, 9).logNl ?? "", /4 GB vrij/);
  // Weer erboven: één regel en de waarschuwing verdwijnt uit de state.
  const back = spaceStep(30, 15, 4);
  assert.equal(back.logNl, "de schijf is weer boven de vloer: 30 GB vrij");
  assert.equal(back.lowSpace, null);
  assert.equal(back.warned, null);
  // Op precies de vloer is er geen tekort: de grens weigert pas eronder, net als spaceProblemNl.
  assert.equal(spaceStep(14.9, 15, null).lowSpace?.gb, 14.9);
  assert.equal(spaceStep(15, 15, null).lowSpace, undefined);
  // Een schijf die niet te lezen is, is geen schijf die hersteld is: de waarschuwing blijft staan.
  assert.deepEqual(spaceStep(null, 15, 4), { logNl: null, lowSpace: undefined, warned: 4 });
  assert.deepEqual(spaceStep(null, 15, null), { logNl: null, lowSpace: undefined, warned: null });
  // De laatste blik bij het einde van een run belooft niet dat de run doorgaat, want hij stopt.
  assert.equal(spaceStep(9, 15, null, true).logNl, "de schijf is onder de vloer: 9 GB vrij (vloer 15 GB)");
});

test("een regie die iemand stopt, krijgt geen volgende beurt, ook niet als de run groeide", async () => {
  // Ctrl-C in het venster van loep: zonder deze grens begon loep meteen aan de volgende beurt.
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
n=0; [ -f beurten ] && n=$(cat beurten); n=$((n + 1)); echo $n > beurten
echo vooruitgang > "$run/vooruitgang-$n.txt"
echo '{"type":"system","subtype":"init"}'
exec sleep 30`);
  const running = runSite({ site: site() });
  const dir = join(home, ".loep", "voorbeeld.nl");
  for (let wait = 0; wait < 100 && !existsSync(join(dir, "beurten")); wait += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  await new Promise((resolve) => setTimeout(resolve, 200));
  process.emit("SIGINT");
  const state = await running;
  assert.equal(state.phase, "gepauzeerd");
  assert.equal(readFileSync(join(dir, "beurten"), "utf8").trim(), "1");
  assert.match(readFileSync(join(dir, "loep.log"), "utf8"), /onderbroken/);
});

test("een run waarvan loep werd gekild, gaat verder bij pending en begint niet opnieuw", async () => {
  const home = fakeHome(`echo "$@" > args.txt
echo '{"type":"result","result":"niets"}'`);
  const first = await runSite({ site: site() });
  // Zo laat een kill de stand achter: loopt, met een proces dat er niet meer is.
  const path = join(home, ".loep", "state.json");
  const state = readState(path);
  state.sites["voorbeeld.nl"] = { ...state.sites["voorbeeld.nl"]!, phase: "loopt", pid: 999_999 };
  writeFileSync(path, JSON.stringify(state));
  const again = await runSite({ site: site() });
  assert.equal(again.run, first.run);
  const brief = readFileSync(join(home, ".loep", "voorbeeld.nl", "opdracht.md"), "utf8");
  assert.match(brief, /Deze run loopt al/);
  assert.match(brief, /pending --run .* --brief/);
});

test("de pid van de regie staat in de state zolang die loopt", async () => {
  const home = fakeHome(`echo $$ > regie.pid
sleep 1
echo '{"type":"result","result":"niets"}'`);
  const running = runSite({ site: site() });
  const dir = join(home, ".loep", "voorbeeld.nl");
  const path = join(home, ".loep", "state.json");
  const pidFile = join(dir, "regie.pid");
  let seen: number | null = null;
  for (let wait = 0; wait < 100 && (seen === null || !existsSync(pidFile)); wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    seen = siteState(readState(path), "voorbeeld.nl").regiePid;
  }
  assert.notEqual(seen, null, "de state kent de pid van de regie");
  assert.equal(seen, Number(readFileSync(pidFile, "utf8").trim()));
  const state = await running;
  assert.equal(state.regiePid, null, "na de beurt is de regie weg en de pid ook");
  assert.equal(readState(path).sites["voorbeeld.nl"]?.regiePid, null);
});

test("de stand zegt welke stap de regie doet, terwijl ze nog loopt (#748)", async () => {
  // Een run duurt uren en de stand werd alleen bij de start en het eind geschreven: `loep status` in een
  // tweede venster zei wat de regie deed toen ze voor het laatst stopte, niet wat ze nu doet.
  const home = fakeHome(`echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"node /x/toolbox/src/cli.ts audit check-gate --run /r"}}]}}'
exec sleep 30`);
  const path = join(home, ".loep", "state.json");
  const running = runSite({ site: site() });
  let step: string | null = null;
  let phase: string | null = null;
  for (let wait = 0; wait < 100 && step !== "check-gate"; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const now = siteState(readState(path), "voorbeeld.nl");
    step = now.step;
    phase = now.phase;
  }
  assert.equal(step, "check-gate");
  assert.equal(phase, "loopt", "de stap staat er terwijl de regie nog bezig is");
  process.emit("SIGINT");
  await running;
});

test("een regel van de stream die niets zegt, staat niet in het log (#748)", () => {
  const home = fakeHome(":");
  const transcript = join(home, "transcript.ndjson");
  writeFileSync(transcript, [
    JSON.stringify({ type: "step_start", part: { id: "een" } }),
    JSON.stringify({ type: "text", part: { text: "Ik kijk naar de site." } }),
    JSON.stringify({ type: "step_finish", part: { reason: "tool-calls" } }),
  ].join("\n") + "\n");
  assert.deepEqual(readTranscript(transcript), ["gestart", "Ik kijk naar de site."]);
});

test("een loep die weg is maar wiens regie nog loopt, begint geen tweede regie", async () => {
  // kill -9 op loep: de regie leeft door, en een tweede start zou in dezelfde run schrijven.
  const home = fakeHome("echo '{\"type\":\"result\",\"result\":\"niets\"}'");
  const path = join(home, ".loep", "state.json");
  updateSite(path, "voorbeeld.nl", { phase: "loopt", pid: 999_999, regiePid: process.pid, regieSince: new Date().toISOString() });
  await assert.rejects(runSite({ site: site() }), /de regie van voorbeeld.nl loopt nog/);
  assert.equal(existsSync(join(home, ".loep", "voorbeeld.nl", "loep.log")), false, "er is niets gestart");
  assert.equal(siteState(readState(path), "voorbeeld.nl").phase, "loopt", "de stand blijft die van de lopende regie");
});

test("een oud zegel na een antwoord is geen afgemaakte run: de regie moet opnieuw verzegelen", async () => {
  // Na het antwoord draait beurt 1 evaluate en render maar stopt voor seal; beurt 2 verzegelt.
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
if [ -f hervat ]; then
  n=0; [ -f beurten ] && n=$(cat beurten); n=$((n + 1)); echo $n > beurten
  if [ "$n" = "1" ]; then ${WORK}; fi
  if [ "$n" = "2" ]; then ${SEAL} --again "de mens legde een antwoord vast"; fi
fi
echo '{"type":"result","result":"klaar"}'`);
  const first = await runSite({ site: site() });
  const run = first.run!;
  writeFileSync(join(run, "inventory.json"), "{}\n");
  spawnSync("node", [toolboxCli, "seal", "--run", run]);
  mkdirSync(join(run, "antwoorden"));
  writeFileSync(join(run, "antwoorden", "1.4.3.json"), "{}\n");
  writeFileSync(join(home, ".loep", "voorbeeld.nl", "hervat"), "");
  const state = await runSite({ site: site(), resumeNl: "De mens legde een antwoord vast.", byPerson: true });
  assert.equal(state.phase, "klaar");
  assert.equal(readFileSync(join(home, ".loep", "voorbeeld.nl", "beurten"), "utf8").trim(), "2");
});

test("een mens die hervat, geeft de run zijn beurten terug", async () => {
  const home = fakeHome(`run=""
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
n=0; [ -f beurten ] && n=$(cat beurten); n=$((n + 1)); echo $n > beurten
if [ "$n" = "2" ]; then ${WORK}; fi
if [ "$n" = "3" ]; then ${SEAL}; fi
echo '{"type":"result","result":"klaar"}'`);
  const first = await runSite({ site: site() });
  const path = join(home, ".loep", "state.json");
  const state = readState(path);
  state.sites["voorbeeld.nl"] = { ...state.sites["voorbeeld.nl"]!, continues: 20 };
  writeFileSync(path, JSON.stringify(state));
  assert.equal(first.phase, "fout");
  const again = await runSite({ site: site(), resumeNl: "De mens keek ernaar.", byPerson: true });
  assert.equal(again.phase, "klaar");
});

test("de groei van een run is wat er in de run bij kwam, niet de wijzigingstijd en niet de stapelog (#741)", () => {
  const run = tempDir("loep-groei-");
  try {
    assert.match(runSnapshot(run), /^inhoud /);
    assert.equal(runSnapshot(join(run, "bestaat-niet")), "leeg");
    writeFileSync(join(run, "manifest.json"), JSON.stringify({ purpose: "verbeteren", steps: [{ command: "inventory" }] }));
    const one = runSnapshot(run);
    // Een commando dat alleen een stap in het manifest schrijft is geen groei: er kwam geen resultaat bij.
    writeFileSync(join(run, "manifest.json"), JSON.stringify({ purpose: "verbeteren", steps: [{ command: "inventory" }, { command: "states" }] }));
    assert.equal(runSnapshot(run), one, "een stap erbij is geen groei");
    // Wat het manifest buiten de stapelog zegt telt wel: `audit purpose` schrijft daar en nergens anders.
    writeFileSync(join(run, "manifest.json"), JSON.stringify({ purpose: "verantwoorden", steps: [{ command: "inventory" }, { command: "states" }] }));
    const purpose = runSnapshot(run);
    assert.notEqual(purpose, one, "een gewijzigd doel in het manifest is groei");
    // Een bestand aanraken ook niet: alleen de tijd verandert.
    writeFileSync(join(run, "antwoorden.json"), "{}\n");
    const two = runSnapshot(run);
    utimesSync(join(run, "antwoorden.json"), new Date(), new Date(Date.now() + 60_000));
    assert.equal(runSnapshot(run), two, "alleen een aanraking telt niet als groei");
    // Een antwoord dat erbij kwam wel.
    assert.notEqual(two, one, "een bestand dat erbij kwam is groei");
    mkdirSync(join(run, "antwoorden"));
    writeFileSync(join(run, "antwoorden", "1.1.1.json"), "{}\n");
    assert.notEqual(runSnapshot(run), two, "een antwoord in een map is ook groei");
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("een run houdt zijn agent en model, en hervatten op iets anders laat alles zoals het was (#787)", async () => {
  const home = fakeHome(`echo "$@" > args.txt
echo "# Vraag

Mag het?" > vraag.md
echo '{"type":"result","result":"klaar"}'`);
  const first = await runSite({ site: site() });
  assert.deepEqual(first.choice, site().choice);
  assert.match(readFileSync(join(home, ".loep", "voorbeeld.nl", "args.txt"), "utf8"), /--model proefmodel/);
  assert.match(readFileSync(join(home, ".loep", "voorbeeld.nl", "loep.log"), "utf8"), /regie: claude met proefmodel/);

  const path = join(home, ".loep", "state.json");
  const before = readFileSync(path, "utf8");
  await assert.rejects(() => runSite({ site: site({ choice: { ...site().choice, model: "ander-model" } }), resumeNl: "Ga door.", byPerson: true }), /begonnen op claude met proefmodel en de backlog zegt nu claude met ander-model.*--new/s);
  assert.equal(readFileSync(path, "utf8"), before);
  assert.ok(existsSync(join(home, ".loep", "voorbeeld.nl", "vraag.md")), "de vraag staat er nog");

  // Een ander startcommando is ook een andere keuze; een andere naam voor de sleutel niet.
  await assert.rejects(() => runSite({ site: site({ choice: { ...site().choice, command: "start-agent" } }) }), /gestart met start-agent/);
  process.env["EEN_SLEUTEL"] = "x";
  assert.equal((await runSite({ site: site({ choice: { ...site().choice, passEnv: ["EEN_SLEUTEL"] } }) })).run, first.run);
  delete process.env["EEN_SLEUTEL"];

  const fresh = await runSite({ site: site({ choice: { ...site().choice, model: "ander-model" } }), newRun: true });
  assert.equal(fresh.choice?.model, "ander-model");
  assert.notEqual(fresh.run, first.run);
});

test("een run op OpenCode ruimt de gegevensmappen op: van de regie na elke beurt, en wat gestopte processen achterlieten", async () => {
  const home = fakeHome(":");
  const dead = Number(spawnSync(process.execPath, ["-e", "console.log(process.pid)"], { encoding: "utf8" }).stdout.trim());
  // The regie writes down its data folder, leaves the folder of an agent of the waves that was killed, and
  // leaves a process in its group, as a tunnel of a start script does after a normal turn.
  writeFileSync(
    join(home, "bin", "opencode"),
    `#!/bin/sh
echo "$XDG_DATA_HOME" >> gegevensmappen.txt
mkdir -p "$(dirname "$XDG_DATA_HOME")/${dead}-0badc0de/opencode"
sleep 30 >/dev/null 2>&1 &
echo $! > blijft.pid
printf '# Vraag\n\nMag het?\n' > vraag.md
echo '{"type":"text","part":{"text":"klaar"}}'
`,
    { mode: 0o755 },
  );
  const data = join(home, ".loep", "opencode", "data");
  // Left by a loep that was killed: in an earlier run of this site, and by a question before a run.
  const earlier = join(data, "voorbeeld.nl", "2026-01-01", `${dead}-0badc0de`);
  const withoutRun = join(data, "zonder-run", `${dead}-0badc0de`);
  // Of a loep that still runs, in another site: that loep removes it itself.
  const otherSite = join(data, "ander.nl", "2026-01-01", "1-0badc0de");
  for (const dir of [earlier, withoutRun, otherSite]) mkdirSync(join(dir, "opencode"), { recursive: true });
  const dir = join(home, ".loep", "voorbeeld.nl");
  try {
    const state = await runSite({ site: site({ choice: { agent: "opencode", model: "proef/model", command: null, passEnv: [] } }) });
    assert.equal(state.phase, "vraagt");
    const [regie] = readFileSync(join(dir, "gegevensmappen.txt"), "utf8").trim().split("\n");
    assert.match(regie!, new RegExp(`/\\.loep/opencode/data/voorbeeld\\.nl/[0-9-]+/${process.pid}-[0-9a-f]{8}$`));
    assert.equal(existsSync(regie!), false, "de map van de regie is weg, ook als er nog iets in haar groep draait");
    assert.equal(existsSync(join(regie!, "..", `${dead}-0badc0de`)), false, "het eind van de run veegt wat een gestopte agent achterliet");
    assert.equal(existsSync(earlier), false, "de start veegt de eerdere runs van de site");
    assert.equal(existsSync(withoutRun), false, "de start veegt de vragen zonder run");
    assert.equal(existsSync(otherSite), true);
  } finally {
    const linger = Number(readFileSync(join(dir, "blijft.pid"), "utf8"));
    try {
      process.kill(linger, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
});

test("een run op OpenCode legt de provider van de gebruiker vast en houdt die bij hervatten (#802)", async () => {
  const home = fakeHome(":");
  writeFileSync(
    join(home, "bin", "opencode"),
    `#!/bin/sh
echo "$XDG_CONFIG_HOME" > xdg.txt
cp "$OPENCODE_CONFIG" laag.json
echo "# Vraag

Mag het?" > vraag.md
echo '{"type":"text","part":{"text":"klaar"}}'
`,
    { mode: 0o755 },
  );
  const userXdg = join(home, "xdg-van-de-gebruiker");
  mkdirSync(join(userXdg, "opencode"), { recursive: true });
  const config = (baseURL: string): string => JSON.stringify({ provider: { eigen: { options: { baseURL, apiKey: "{env:EIGEN_KEY}" }, models: { "een-model": { limit: { context: 240000, output: 32000 } } } } }, mcp: { iets: { type: "local", command: ["x"] } } });
  writeFileSync(join(userXdg, "opencode", "opencode.json"), config("https://eerst.voorbeeld/v1"));
  const before = process.env["XDG_CONFIG_HOME"];
  process.env["XDG_CONFIG_HOME"] = userXdg;
  try {
    const opencode = site({ choice: { agent: "opencode", model: "eigen/een-model", command: null, passEnv: [] } });
    const first = await runSite({ site: opencode });
    const dir = join(home, ".loep", "voorbeeld.nl");
    // The regie runs on the configuration folder of loep, not on that of the person.
    assert.equal(readFileSync(join(dir, "xdg.txt"), "utf8").trim(), join(home, ".loep", "opencode", "xdg"));
    const layer = (): { provider: Record<string, { options: { baseURL: string } }>; mcp?: unknown } => JSON.parse(readFileSync(join(dir, "laag.json"), "utf8")) as never;
    assert.equal(layer().provider["eigen"]?.options.baseURL, "https://eerst.voorbeeld/v1");
    assert.equal(layer().mcp, undefined);
    // The run keeps the provider, without a key.
    const kept = siteState(readState(join(home, ".loep", "state.json")), "voorbeeld.nl").choice?.opencodeProvider as { options: Record<string, string> };
    assert.deepEqual(kept.options, { baseURL: "https://eerst.voorbeeld/v1", apiKey: "{env:EIGEN_KEY}" });
    assert.match(readFileSync(join(dir, "loep.log"), "utf8"), /OpenCode draait op de configuratie van loep, met provider eigen uit je eigen configuratie/);
    // The person changes the configuration; the run goes on with what it had.
    writeFileSync(join(userXdg, "opencode", "opencode.json"), config("https://later.voorbeeld/v1"));
    const resumed = await runSite({ site: opencode, resumeNl: "Ga door.", byPerson: true });
    assert.equal(resumed.run, first.run);
    assert.equal(layer().provider["eigen"]?.options.baseURL, "https://eerst.voorbeeld/v1");
    // A new run takes the provider as it is now.
    await runSite({ site: opencode, newRun: true });
    assert.equal(layer().provider["eigen"]?.options.baseURL, "https://later.voorbeeld/v1");
    // A key written in the provider itself: the site does not start, and loep says why without the key.
    writeFileSync(join(userXdg, "opencode", "opencode.json"), JSON.stringify({ provider: { eigen: { options: { apiKey: "een-echte-sleutel" } } } }));
    await assert.rejects(
      () => runSite({ site: opencode, newRun: true }),
      (error: Error) => error instanceof NotStartedError && /voorbeeld\.nl start niet: in je configuratie van OpenCode staat bij provider eigen een sleutel zelf \(bij options\.apiKey\)/.test(error.message) && !error.message.includes("een-echte-sleutel"),
    );
  } finally {
    if (before === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = before;
  }
});

test("een site zonder agent en model begint niet, en loep zegt welke regels erbij moeten (#787)", async () => {
  const home = fakeHome("touch gestart");
  await assert.rejects(() => runSite({ site: site({ choice: { agent: "", model: "", command: null, passEnv: [] } }) }), /agent en model ontbreken.*agent: opencode\n {2}model: <provider>\/<model>/s);
  assert.equal(existsSync(join(home, ".loep", "voorbeeld.nl", "gestart")), false);
  assert.equal(readState(join(home, ".loep", "state.json")).sites["voorbeeld.nl"], undefined);
});

/** Every file under a folder with its content, to show that nothing changed. */
const contents = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path, readFileSync(path, "utf8")]),
  );

test("een model dat niet antwoordt verandert niets, ook niet bij een run waarvan de map weg is (#787)", async () => {
  const home = fakeHome(`echo start >> starts
echo "Mag het?" > vraag.md
echo '{"type":"result","result":"klaar"}'`);
  const first = await runSite({ site: site() });
  const asked: string[] = [];
  const silent = async (choice: { model: string }): Promise<string> => {
    asked.push(choice.model);
    return "geen antwoord";
  };
  const before = contents(home);
  await assert.rejects(() => runSite({ site: site(), resumeNl: "Ga door.", byPerson: true, probe: silent }), NotStartedError);
  assert.deepEqual(contents(home), before);
  // Zonder de map begint er een nieuwe run, en dan mag er een ander model in de backlog staan. Dat krijgt de vraag ook.
  rmSync(first.run!, { recursive: true });
  const gone = contents(home);
  await assert.rejects(() => runSite({ site: site({ choice: { ...site().choice, model: "stil-model" } }), resumeNl: "Ga door.", byPerson: true, probe: silent }), /stil-model werkt niet/);
  assert.deepEqual(asked, ["proefmodel", "stil-model"]);
  assert.deepEqual(contents(home), gone);
});

test("bij een andere keuze of versie krijgt het model geen vraag (#787)", async () => {
  fakeHome("echo '{\"type\":\"result\",\"result\":\"klaar\"}'");
  await runSite({ site: site() });
  const probe = async (): Promise<null> => assert.fail("er is een vraag gesteld");
  await assert.rejects(() => runSite({ site: site({ choice: { ...site().choice, model: "ander-model" } }), probe }), /begonnen op/);
});

test("met een stand die niet te lezen is start er niets, en het bestand blijft zoals het is (#787)", async () => {
  const home = fakeHome("echo start >> starts");
  await runSite({ site: site() });
  const path = join(home, ".loep", "state.json");
  writeFileSync(path, "{kapot");
  const before = contents(home);
  const probe = async (): Promise<null> => assert.fail("er is een vraag gesteld");
  await assert.rejects(() => runSite({ site: site({ choice: { ...site().choice, model: "ander-model" } }), probe }), /is niet te lezen/);
  assert.throws(() => updateSite(path, "voorbeeld.nl", { phase: "klaar" }), /is niet te lezen/);
  // Ook als het bestand stukgaat terwijl het model nadenkt.
  writeFileSync(path, '{"sites":{}}');
  const breaks = async (): Promise<null> => {
    writeFileSync(path, "{kapot");
    return null;
  };
  await assert.rejects(() => runSite({ site: site(), newRun: true, probe: breaks }), /is niet te lezen/);
  assert.deepEqual(contents(home), before);
});

test("gaat de stand stuk terwijl de regie loopt, dan komt haar vraag toch bij de mens (#787)", async () => {
  // loep writes the pid of the regie right after starting it. Breaking the file before that write has landed
  // lets loep put its read-and-replace back over the broken file, and then nothing is broken any more. On a
  // busy runner the shell can get there within that window, so the fake regie first waits for the pid.
  const home = fakeHome(`echo start >> starts
for i in $(seq 1 1000); do grep -q '"regiePid": [0-9]' ../state.json && break; sleep 0.01; done
cp ../state.json ../goed.json
printf '{kapot' > ../state.json
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Workflow","input":{}}]}}'
sleep 0.3
echo "Mag het?" > vraag.md
echo '{"type":"result","result":"klaar"}'`);
  const dir = join(home, ".loep", "voorbeeld.nl");
  const problems: string[] = [];
  const state = await runSite({ site: site(), onUnsaved: (problem) => problems.push(problem) });
  assert.deepEqual([state.phase, state.question?.textNl], ["vraagt", "Mag het?"]);
  assert.match(problems.join(), /is niet bewaard: .*is niet te lezen/);
  const log = readFileSync(join(dir, "loep.log"), "utf8");
  assert.match(log, /de stand is niet bij te werken/);
  assert.match(log, /stand: vraagt/);
  // Na het herstel van het bestand staat de vraag er nog, en er start geen regie overheen.
  writeFileSync(join(home, ".loep", "state.json"), readFileSync(join(home, ".loep", "goed.json")));
  const shown = await runSite({ site: site(), probe: async () => assert.fail("er is een vraag aan het model gesteld") });
  assert.deepEqual([shown.phase, shown.question?.textNl, shown.run], ["vraagt", "Mag het?", state.run]);
  assert.ok(existsSync(join(dir, "vraag.md")));
  assert.equal(readFileSync(join(dir, "starts"), "utf8").trim(), "start");
});

/** The run fails the way another command would change it while the model thinks. */
const during = (change: () => void) => async (): Promise<null> => {
  change();
  return null;
};

test("wat er tijdens de vraag verandert gaat niet verloren (#787)", async () => {
  const home = fakeHome(`echo start >> starts
echo "$@" > args.txt
echo '{"type":"result","result":"klaar"}'`);
  const path = join(home, ".loep", "state.json");
  const starts = (): number => readFileSync(join(home, ".loep", "voorbeeld.nl", "starts"), "utf8").trim().split("\n").length;
  const first = await runSite({ site: site() });
  // Een pauze wint van een start.
  await assert.rejects(() => runSite({ site: site(), probe: during(() => updateSite(path, "voorbeeld.nl", { phase: "gepauzeerd" })) }), /de stand veranderde/);
  assert.equal(readState(path).sites["voorbeeld.nl"]?.phase, "gepauzeerd");
  assert.equal(starts(), 1);
  // Een stap van een mens komt bij de regie, en daarna pas is de aantekening weg. Ook zonder resume.
  for (const options of [{}, { byPerson: true, resumeNl: (now: { humanNl: string | null }) => now.humanNl ?? "niets" }]) {
    await runSite({ site: site(), ...options, probe: during(() => updateSite(path, "voorbeeld.nl", { humanNl: "De mens tekende net." })) });
    assert.match(readFileSync(join(home, ".loep", "voorbeeld.nl", "opdracht.md"), "utf8"), /De mens tekende net\./);
    assert.equal(readState(path).sites["voorbeeld.nl"]?.humanNl, null);
  }
  // Een run die intussen weg is krijgt geen lege map onder zijn oude naam.
  await assert.rejects(() => runSite({ site: site(), probe: during(() => rmSync(first.run!, { recursive: true })) }), /ingepakt of verplaatst/);
  assert.equal(existsSync(first.run!), false);
  assert.equal(starts(), 3);
});

test("een stop terwijl loep het zegel nakijkt geeft geen volgende beurt (#787)", async () => {
  const home = fakeHome(`echo beurt >> beurten
while [ $# -gt 0 ]; do case "$1" in --add-dir) run="$2"; shift ;; esac; shift; done
echo groei > "$run/groei-$$.txt"
echo '{}' > "$run/evidence-index.json"
echo '{"type":"result","result":"nog niet klaar"}'`);
  // Het zegel van een eerdere beurt klopt niet meer, dus loep kijkt het na en de run is nog niet af.
  // loep wacht zonder pauze op verify. Pas daarna kan de stop binnenkomen, en dan is de regie al klaar.
  const verifying = join(home, "verify");
  writeFileSync(join(home, "bin", "node"), `#!/bin/sh\ncase "$*" in *" verify "*) touch '${verifying}'; sleep 0.3 ;; esac\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  const stop = new AbortController();
  const timer = setInterval(() => {
    if (existsSync(verifying)) stop.abort();
  }, 5);
  const state = await runSite({ site: site(), signal: stop.signal }).finally(() => clearInterval(timer));
  assert.ok(existsSync(verifying), "verify draaide");
  assert.equal(state.phase, "gepauzeerd");
  assert.equal(readFileSync(join(home, ".loep", "voorbeeld.nl", "beurten"), "utf8").trim(), "beurt");
  rmSync(join(home, "bin", "node"));
});

test("een agent achter een startscript zonder exec houdt een tweede regie tegen (#787)", { timeout: 60_000 }, async () => {
  const home = fakeHome("exit 1");
  // Zo laat kill -9 op loep en op het script het achter: de leider van de groep is weg, de agent niet.
  const script = spawn("/bin/sh", ["-c", "sleep 60 & echo $! > pid.tmp && mv pid.tmp pid; exit 0"], { cwd: home, detached: true, stdio: "ignore" });
  const since = new Date().toISOString();
  await new Promise((resolve) => script.on("exit", resolve));
  const agentPid = Number(readFileSync(join(home, "pid"), "utf8"));
  const path = join(home, ".loep", "state.json");
  try {
    updateSite(path, "voorbeeld.nl", { phase: "loopt", pid: 999_999, regiePid: script.pid!, regieSince: since });
    assert.equal(regieRuns(readState(path).sites["voorbeeld.nl"]!), true);
    await assert.rejects(() => runSite({ site: site() }), /de regie van voorbeeld.nl loopt nog/);
    assert.equal(signalGroup(script.pid!, "SIGTERM"), true);
    for (let turn = 0; turn < 100 && regieRuns(readState(path).sites["voorbeeld.nl"]!); turn += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(regieRuns(readState(path).sites["voorbeeld.nl"]!), false);
    assert.throws(() => process.kill(agentPid, 0));
  } finally {
    signalGroup(script.pid!, "SIGKILL");
  }
});

test("json die geen stand is telt niet als een lege stand (#787)", async () => {
  const home = fakeHome("exit 1");
  const path = join(home, ".loep", "state.json");
  mkdirSync(join(home, ".loep"), { recursive: true });
  for (const wrong of ["{}", "[]", "null", '{"sites":[]}', '{"sites":null}']) {
    writeFileSync(path, wrong);
    await assert.rejects(() => runSite({ site: site() }), /is niet te lezen/, wrong);
    assert.throws(() => updateSite(path, "voorbeeld.nl", { phase: "klaar" }), /is niet te lezen/, wrong);
    assert.equal(readFileSync(path, "utf8"), wrong);
  }
});

test("een oude run waarvan niemand weet waarop hij draaide blijft na --new van het harnas (#787)", async () => {
  const home = fakeHome("echo '{\"type\":\"result\",\"result\":\"klaar\"}'");
  const first = await runSite({ site: site() });
  updateSite(join(home, ".loep", "state.json"), "voorbeeld.nl", { choice: null });
  await runSite({ site: site(), newRun: true });
  assert.throws(() => choiceOfRun(first.run!, { agent: "claude", model: "ander-model" }), /loep weet niet waarop/);
});

test("na een stop start een site niet meer, ook niet als haar model net antwoordt (#787)", async () => {
  const home = fakeHome("echo start >> starts");
  const stop = new AbortController();
  const probe = async (): Promise<null> => {
    stop.abort();
    return null;
  };
  await assert.rejects(() => runSite({ site: site(), signal: stop.signal, probe }), StoppedError);
  assert.deepEqual(contents(home), contents(join(home, "bin")));
});

test("een run zonder vastgelegde keuze gaat niet verder op wat er nu in de backlog staat (#787)", async () => {
  const home = fakeHome("echo '{\"type\":\"result\",\"result\":\"klaar\"}'");
  await runSite({ site: site() });
  updateSite(join(home, ".loep", "state.json"), "voorbeeld.nl", { choice: null });
  await assert.rejects(() => runSite({ site: site() }), /weet niet waarop de run .* is begonnen/);
});

test("na --new blijft bekend waarop de vorige run draait (#787)", async () => {
  fakeHome("echo '{\"type\":\"result\",\"result\":\"klaar\"}'");
  const first = await runSite({ site: site() });
  const second = await runSite({ site: site({ choice: { ...site().choice, model: "ander-model" } }), newRun: true });
  assert.equal(choiceOfRun(first.run!, {}).model, "proefmodel");
  assert.equal(choiceOfRun(second.run!, {}).model, "ander-model");
  assert.throws(() => choiceOfRun(first.run!, { model: "ander-model" }), /draait op claude met proefmodel/);
});

test("wat een mens zei blijft bewaard tot een regie er klaar mee is (#787)", async () => {
  const home = fakeHome(`echo "$@" > args.txt
echo '{"type":"result","result":"klaar"}'`);
  const path = join(home, ".loep", "state.json");
  const brief = (): string => readFileSync(join(home, ".loep", "voorbeeld.nl", "opdracht.md"), "utf8");
  const first = await runSite({ site: site() });
  await runSite({ site: site(), byPerson: true, resumeNl: "De mens tekende." });
  assert.equal(readState(path).sites["voorbeeld.nl"]?.toldNl, null);
  // Zo laat een crash het achter: de regie kreeg de tekst, en loep zag haar niet eindigen. Het zegel klopt nog.
  writeFileSync(join(first.run!, "evidence-index.json"), "{}");
  writeFileSync(join(home, "bin", "node"), `#!/bin/sh\ncase "$*" in *" verify "*) exit 0 ;; esac\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  updateSite(path, "voorbeeld.nl", { phase: "loopt", pid: 999_999, toldNl: "De mens nam een besluit." });
  rmSync(join(home, ".loep", "voorbeeld.nl", "args.txt"));
  await runSite({ site: site() });
  assert.match(brief(), /De mens nam een besluit\./);
  // Zonder zo'n stap is dezelfde run gewoon klaar, en start er niets.
  updateSite(path, "voorbeeld.nl", { phase: "loopt", pid: 999_999 });
  rmSync(join(home, ".loep", "voorbeeld.nl", "args.txt"));
  assert.equal((await runSite({ site: site() })).phase, "klaar");
  assert.equal(existsSync(join(home, ".loep", "voorbeeld.nl", "args.txt")), false);
  // Een volgende proef moet het echte verify weer krijgen.
  rmSync(join(home, "bin", "node"));
});

test("kan loep de mappen niet klaarzetten, dan blijft alles zoals het was (#787)", async () => {
  const home = fakeHome("echo '{\"type\":\"result\",\"result\":\"klaar\"}'");
  const path = join(home, ".loep", "state.json");
  const first = await runSite({ site: site() });
  const question = { textNl: "Mag het?", command: null };
  updateSite(path, "voorbeeld.nl", { phase: "vraagt", question, humanNl: "De mens tekende." });
  // Een bestand op de plek van de map geeft voor elke gebruiker een fout, ook voor root in een container.
  const dir = join(home, ".loep", "voorbeeld.nl");
  rmSync(dir, { recursive: true });
  writeFileSync(dir, "");
  await assert.rejects(() => runSite({ site: site(), byPerson: true, resumeNl: "Ja." }), NotStartedError);
  const after = readState(path).sites["voorbeeld.nl"]!;
  assert.deepEqual([after.phase, after.question, after.humanNl, after.toldNl, after.run], ["vraagt", question, "De mens tekende.", null, first.run]);
});

test("een oude vraag telt niet meer als de map van haar run weg is (#787)", async () => {
  const home = fakeHome("echo '{\"type\":\"result\",\"result\":\"klaar\"}'");
  const first = await runSite({ site: site() });
  writeFileSync(join(home, ".loep", "voorbeeld.nl", "vraag.md"), "Oude vraag?");
  updateSite(join(home, ".loep", "state.json"), "voorbeeld.nl", { phase: "loopt", pid: 999_999 });
  rmSync(first.run!, { recursive: true });
  const again = await runSite({ site: site() });
  assert.notEqual(again.phase, "vraagt");
});
