import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { gatherVerdicts } from "../src/commands/evaluate.ts";
import { checkInstrumentVerdict, instrumentPending, instrumentTasks, loadInstrumentIndex, loadObservations, skip, verdictStanding, type InstrumentTask } from "../src/commands/instrument-tasks.ts";
import { canonicalJson, sha256, sha256File } from "../src/lib/canonical.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { VERDICT_RULES_VERSION, type Verdict } from "../src/lib/verdict.ts";
import { ObservationLog, observationId, type Observation } from "../src/session/observations.ts";
import { keysDir, ObservationSigner } from "../src/session/provenance.ts";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { readDossierInFull } from "./fixtures/dossier-reads.ts";
import { tempDir } from "./temp-dir.ts";

// A stamp is a file an agent can write, so it never carries a verdict by itself: whoever takes the
// verdict over applies the rules again, and looks who wrote the observations it cites (#178).

const HOME = "https://site.test/";
const ID = "1.4.11";
const JUDGE = "b-1411";
const OUTPUT = join("verdicts", ID, "oordeel.json");
const STAMP = join("verdicts", ID, "oordeel.stamp.json");

const stateHome = process.env["XDG_STATE_HOME"];
before(() => void (process.env["XDG_STATE_HOME"] = tempDir("standing-keys-")));
after(() => {
  if (stateHome === undefined) delete process.env["XDG_STATE_HOME"];
  else process.env["XDG_STATE_HOME"] = stateHome;
});

const record = (session: string, nr: number, command: string): Observation =>
  ({ id: observationId(session, nr), nr, session, time: "2026-01-01T10:00:00.000Z", command, args: [], options: {}, error: null, state: { id: "s1", start: { url: HOME }, steps: [] }, target: null, page: { url: HOME }, result: {}, blocked: [], images: [] }) as unknown as Observation;

/** A run with one criterion, up to its judge. `signed`: its session is one of the session process, or else its observations are files without a log, as in a run from before. */
async function judged(signed: boolean) {
  const dir = tempDir("standing-run-");
  const write = (path: string, value: unknown): void => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), canonicalJson(value));
  };
  const run = coveredRun([coveredPage("P1", HOME)], {
    dir,
    inventory: { baseUrl: HOME } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: HOME, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: HOME, pages: [HOME] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const options = { run, only: [ID], buildDossier: () => ({ legend: { P1: {} }, evidence: { contrast: {} } }) };
  write("sample.json", { items: [{ url: HOME }] });
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);
  const task = async (): Promise<InstrumentTask> => (await loadInstrumentIndex(dir)).tasks[0]!;
  const log = signed ? new ObservationLog(dir, JUDGE, ObservationSigner.open(dir, keysDir())) : null;
  await log?.init();
  const evidence: string[] = [];
  for (const [position, command] of ["look", ...(await task()).passCommands].entries()) {
    const nr = position + 1;
    if (log) await log.write(record(JUDGE, log.reserve(), command));
    else write(join("observations", JUDGE, `${String(nr).padStart(4, "0")}.json`), record(JUDGE, nr, command));
    evidence.push(observationId(JUDGE, nr));
  }
  readDossierInFull(dir, JUDGE, ID);
  const verdict = (cited: string[] = evidence): Verdict => ({ criterion: ID, outcome: "passed", rule: "R6", summaryNl: "Randen en pictogrammen steken genoeg af op de bekeken pagina's.", observations: [{ checkedNl: "De pagina's van de steekproef", howNl: "Bekeken en gemeten in de sessie", observedNl: "Wat er op de pagina staat, zoals gemeten", evidence: cited, ruling: "noIssue" }], findings: [] });
  write(OUTPUT, verdict());
  assert.deepEqual(await checkInstrumentVerdict(dir, ID, "judge"), []);
  /** Put this verdict in the place of the one that was checked, with a stamp of which every hash is right. */
  const forge = async (value: Verdict, change: Record<string, unknown> = {}): Promise<void> => {
    write(OUTPUT, value);
    const cited = [...new Set(value.observations.flatMap((entry) => entry.evidence))].sort();
    const observations = Object.fromEntries(cited.map((id) => [id, sha256(readFileSync(join(dir, "observations", JUDGE, `${id.slice(-4)}.json`), "utf8"))]));
    write(STAMP, { ...stamp(), verdictSha256: await sha256File(join(dir, OUTPUT)), observations, ...change });
  };
  const stamp = (): Record<string, unknown> => JSON.parse(readFileSync(join(dir, STAMP), "utf8"));
  const standing = async () => verdictStanding(dir, await task(), "judge");
  return { dir, write, task, verdict, evidence, forge, stamp, standing };
}

test("a verdict that passed its check counts, and its stamp names the rules", async () => {
  const run = await judged(true);
  assert.equal(run.stamp().rules, VERDICT_RULES_VERSION);
  assert.deepEqual(await run.standing(), { counts: true });
  assert.deepEqual((await gatherVerdicts(run.dir, await run.task())).rejected, []);
  assert.deepEqual(loadObservations(run.dir).origin.notesNl(), []);
});

test("a stamp written by hand does not carry a verdict the rules refuse", async () => {
  const run = await judged(true);
  // A pass that cites only a look, and not the measurements the procedure asks for.
  await run.forge(run.verdict([run.evidence[0]!]));
  const standing = await run.standing();
  assert.equal(standing.counts, false);
  assert.equal(!standing.counts && standing.why, "rules");
  const gathered = await gatherVerdicts(run.dir, await run.task());
  assert.equal(gathered.verdicts.a, null);
  assert.match(gathered.rejected[0]!, /^1\.4\.11\/judge: refused by the rules: aangenomen onder versie \d+ van de regels, geweigerd onder versie \d+: /);
  // The task is open again: what `evaluate` refuses, `pending` asks for.
  assert.deepEqual((await instrumentPending(run.dir)).judges.map((entry) => entry.criterion), [ID]);
});

test("a verdict accepted under an earlier rule is refused when the rules of now refuse it, and counts when they do not", async () => {
  const run = await judged(true);
  await run.forge(run.verdict(), { rules: 0 });
  assert.deepEqual(await run.standing(), { counts: true }, "nothing to do again for a verdict that still holds");
  await run.forge(run.verdict([run.evidence[0]!]), { rules: 0 });
  const standing = await run.standing();
  assert.match(!standing.counts ? standing.detailNl : "", /^aangenomen onder versie 0 van de regels, geweigerd onder versie/);
});

test("a stamp without a version of the rules is refused where the session process kept a log", async () => {
  const run = await judged(true);
  await run.forge(run.verdict(), { rules: undefined });
  const standing = await run.standing();
  assert.match(!standing.counts ? standing.detailNl : "", /noemt geen versie van de regels/);
});

test("in a run of the session process, a verdict for a session that never ran is no verdict from before", async () => {
  const run = await judged(true);
  const index = JSON.parse(readFileSync(join(run.dir, "tasks", "index.json"), "utf8")) as { tasks: { judge: { session: string } }[] };
  index.tasks[0]!.judge.session = "b-1411-2";
  run.write(join("tasks", "index.json"), index);
  await run.forge(run.verdict(), { rules: undefined });
  assert.equal((await run.standing()).counts, false);
});

test("a verdict that cites an observation written by hand is refused, by check-verdict and with a stamp made by hand", async () => {
  const run = await judged(true);
  const nr = run.evidence.length + 1;
  const forged = observationId(JUDGE, nr);
  run.write(join("observations", JUDGE, `${String(nr).padStart(4, "0")}.json`), record(JUDGE, nr, "look"));
  await run.forge(run.verdict([...run.evidence, forged]));
  const standing = await run.standing();
  assert.equal(!standing.counts && standing.why, "origin");
  assert.match((await gatherVerdicts(run.dir, await run.task())).rejected[0]!, new RegExp(`observation not from the session process: waarneming ${forged} telt niet`));
  assert.match((await checkInstrumentVerdict(run.dir, ID, "judge")).join("\n"), new RegExp(`waarneming ${forged} telt niet: ze staat niet in het logboek`));
  assert.match(loadObservations(run.dir).origin.notesNl().join(" "), new RegExp(`1 waarneming telt niet mee.*${forged}`));
});

test("a dossier changed after tasks wrote it is refused", async () => {
  const run = await judged(true);
  run.write((await run.task()).dossier, { legend: { P1: {} }, evidence: {} });
  assert.match((await checkInstrumentVerdict(run.dir, ID, "judge")).join("\n"), /dossier\.json changed after tasks wrote it/);
  assert.equal((await run.standing()).counts, false);
});

test("a run from before stays readable: its verdicts count, and what cannot be checked is said", async () => {
  const run = await judged(false);
  await run.forge(run.verdict(), { rules: undefined });
  assert.deepEqual(await run.standing(), { counts: true });
  assert.match(loadObservations(run.dir).origin.notesNl().join(" "), /niet na te gaan of het sessieproces/);
  // Accepted then, and refused by the rules of now: it still counts, and evaluate names it.
  await run.forge(run.verdict([run.evidence[0]!]), { rules: undefined });
  const gathered = await gatherVerdicts(run.dir, await run.task());
  assert.equal(gathered.verdicts.a?.outcome, "passed");
  assert.match(gathered.olderRules[0]!, /^1\.4\.11\/judge: /);
});

test("a walk that cites an observation nobody has is not current, also with a stamp that says it is missing", async () => {
  const run = await judged(true);
  const walk = (await loadInstrumentIndex(run.dir)).walks[0]!;
  rmSync(join(run.dir, walk.output.replace(/\.json$/, ".skipped.json")), { force: true });
  run.write(walk.output, { pageType: "start", page: "P1", states: [{ nameNl: "Breed", evidence: ["r-start-0001"] }], candidates: [], notWalkedNl: [] });
  run.write(walk.output.replace(/\.json$/, ".stamp.json"), { promptSha256: await sha256File(join(run.dir, walk.prompt)), outputSha256: await sha256File(join(run.dir, walk.output)), observations: { "r-start-0001": "missing" } });
  const { walkIsCurrent } = await import("../src/commands/instrument-tasks.ts");
  assert.equal(await walkIsCurrent(run.dir, walk), false);
});
