import assert from "node:assert/strict";
import { readDossierInFull } from "./fixtures/dossier-reads.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { adjust } from "../src/commands/adjust.ts";
import { answer } from "../src/commands/answer.ts";
import { gatherVerdicts } from "../src/commands/evaluate.ts";
import { BUDGETS, checkInstrumentVerdict, crossCandidates, crossLoops, instrumentPending, instrumentTasks, loadInstrumentIndex, loadObservations, NO_VERDICT_NL, skip, unruledCrossPoints, type InstrumentTask } from "../src/commands/instrument-tasks.ts";
import { render } from "../src/commands/render.ts";
import { writeEvaluation } from "../src/commands/sign.ts";
import { checkSeal, seal } from "../src/commands/verify.ts";
import { type CriterionResult, type Evaluation, openCriteria, openPointsInFailedNl, resolveCriterion, summarise } from "../src/lib/evaluation.ts";
import { writeManifest } from "../src/lib/manifest.ts";
import { deriveReport, renderMarkdown } from "../src/lib/report-markdown.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { FINISH_FACTOR, openPoint, type UncheckedFinding, type Verdict } from "../src/lib/verdict.ts";
import { criterionById } from "../src/lib/wcag.ts";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { noTerminal, saysYes } from "./fixtures/terminal.ts";
import { tempDir } from "./temp-dir.ts";
import { ruleFor } from "./rule-for.ts";

// The finishing round and the answers of a person, on a run as small as task generation allows.
// Every criterion here ends "cantTell" after the verifier, each for another reason.
const HOME = "https://site.test/";
const CONTACT = "https://site.test/contact/";
const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const SWEEP = "veegronde mist: het geopende menu is vooraf niet op het smalle scherm gemeten op de contactpagina.";
const BUDGET = "budget op: de vergrote weergave is op een van de twee pagina's bekeken; de contactpagina is niet bekeken.";
const PROBE = "proef werkte niet: de meting met ruimere tekstafstand gaf op de startpagina geen antwoord.";
const PERSON = "mens nodig: of de melding na het versturen door een schermlezer wordt voorgelezen, is met een schermlezer na te gaan op de contactpagina.";
const CHOICE = "keuze nodig: of de afbeelding in de kop een logo is, bepaalt de eigenaar van de site.";

function makeRun(only: string[]) {
  const dir = tempDir("loep-finish-");
  dirs.push(dir);
  const run = coveredRun([coveredPage("P1", HOME), coveredPage("P2", CONTACT)], {
    dir,
    inventory: { baseUrl: HOME } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: HOME, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: HOME, pages: [HOME] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const options = { run, only, buildDossier: () => ({ legend: { P1: {}, P2: {} }, evidence: { contrast: {} } }) };
  const write = (path: string, value: unknown): void => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), typeof value === "string" ? value : JSON.stringify(value));
  };
  let made = 0;
  /** A recorded observation, as a session writes it. */
  const observe = (session: string, command: string, error: string | null = null): string => {
    const id = `${session}-${String(++made).padStart(4, "0")}`;
    write(join("observations", session, `${String(made).padStart(4, "0")}.json`), { id, command, error, state: { id: "s1", start: { url: HOME }, steps: [] }, target: null, page: { url: HOME }, result: {} });
    return id;
  };
  write("sample.json", { items: [{ url: HOME }, { url: CONTACT }] });
  const digits = (id: string): string => id.replaceAll(".", "");
  const task = async (id: string): Promise<InstrumentTask> => (await loadInstrumentIndex(dir)).tasks.find((entry) => entry.criterion === id)!;
  const seen = (evidence: string[], ruling: "noIssue" | "open" | "finding" = "noIssue", finding?: string): Verdict["observations"][number] => ({ checkedNl: "De pagina's van de steekproef", howNl: "Bekeken en gemeten in de sessie", observedNl: "Wat er op de pagina staat, zoals gemeten", evidence, ruling, ...(finding ? { finding } : {}) });
  /** The session file of a session that used its budget and extended it as often as it may. */
  const extendedTwice = (session: string): void =>
    write(join("observations", session, "session.json"), { session, startedAt: "2026-01-01T10:00:00.000Z", commands: 160, limits: { maxCommands: 160, maxMinutes: 60 }, extensions: [1, 2].map(() => ({ at: "2026-01-01T10:20:00.000Z", reasonNl: "De contactpagina is nog niet vergroot bekeken.", commands: 40, minutes: 15, usedCommands: 80, usedMinutes: 12 })) });
  /** Every round leaves a probe that did not work or a part that did not load only after a real attempt in its own session (#318). */
  const attemptsFor = (session: string, points: string[]): Pick<Verdict, "attempts"> => {
    const tried = points.flatMap((point, position) => (/^(proef werkte niet|niet bereikbaar):/.test(point) ? [{ missing: position + 1, triedNl: "Het deel twee keer opnieuw geopend, met tijd ertussen, en het venster bekeken.", evidence: [observe(session, "open"), observe(session, "look")] }] : []));
    return tried.length > 0 ? { attempts: tried } : {};
  };
  /** Judge and verifier both leave the criterion open with these points. */
  const leaveOpen = async (id: string, points: string[]): Promise<void> => {
    const open = (session: string): Verdict => ({ criterion: id, outcome: "cantTell", rule: ruleFor(id, "cantTell"), summaryNl: "Er is geen afwijking gezien, maar niet alles is vastgesteld.", observations: [seen([observe(session, "look")], "open")], findings: [], missingNl: points, ...attemptsFor(session, points) });
    write(join("verdicts", id, "oordeel.json"), open(`b-${digits(id)}`));
    if (points.some((point) => /^(budget op|veegronde mist):/.test(point))) {
      // A point about the budget, or about what the sweep left out, is only accepted from a session that extended twice.
      assert.match((await checkInstrumentVerdict(dir, id, "judge")).join("\n"), /"(budget op|veegronde mist):" may only stand in the verdict of a session that extended its budget 2 times, and session "b-\d+" did so 0 times/);
      extendedTwice(`b-${digits(id)}`);
    }
    assert.deepEqual(await checkInstrumentVerdict(dir, id, "judge"), [], `judge ${id}`);
  };
  const verifyOpen = async (id: string, points: string[]): Promise<void> => {
    const session = `v-${digits(id)}`;
    const look = observe(session, "look");
    if (points.some((point) => point.startsWith("budget op:"))) extendedTwice(session);
    write(join("verdicts", id, "final.json"), { criterion: id, outcome: "cantTell", rule: ruleFor(id, "cantTell"), summaryNl: "Ook bij de controle is niet alles vastgesteld.", observations: [seen([look], "open")], findings: [], missingNl: points, ...attemptsFor(session, points), verification: { judgeOutcome: "cantTell", findings: [], attackNl: "Geprobeerd het open punt te beslechten met een tweede blik op de startpagina.", attackEvidence: [look] } } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(dir, id, "final"), [], `final ${id}`);
  };
  /** The observations a pass has to cite for this criterion, made in the given session. */
  const passEvidence = async (id: string, session: string): Promise<string[]> => (readDossierInFull(dir, session, id), [observe(session, "look"), ...(await task(id)).passCommands.map((command) => observe(session, command))]);
  return { dir, options, write, observe, digits, task, seen, leaveOpen, verifyOpen, passEvidence };
}

const CRITERIA = { sweep: "1.3.4", budget: "1.4.4", probe: "1.4.12", mixed: "2.2.1", person: "1.4.5", none: "1.4.3", passed: "1.4.11" };
const flow = makeRun(Object.values(CRITERIA));
const { dir } = flow;
const finding = (evidence: string[]): Verdict["findings"][number] => ({ key: "F1", titleNl: "Tekst valt weg bij vergroten", observedNl: "Bij 200% vergroting valt de laatste regel van de inleiding buiten beeld.", impactNl: "Slechtzienden missen een deel van de tekst.", fixNl: "Laat de tekst meegroeien met het venster en meet opnieuw op 320 pixels en op een tussenbreedte.", severity: "hoog", owner: "techniek", component: null, locations: [{ page: "P2", where: "inleiding", wholePage: true }], pagesAffected: "gemeten op P2", evidence });

test("a run with open criteria of every kind gets a finishing task for what the evaluation itself left open, and none for what asks a person", async () => {
  await instrumentTasks(dir, flow.options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, flow.options);
  const points: Record<string, string[]> = { [CRITERIA.sweep]: [SWEEP], [CRITERIA.budget]: [BUDGET], [CRITERIA.probe]: [PROBE], [CRITERIA.mixed]: [PERSON, SWEEP], [CRITERIA.person]: [PERSON, CHOICE] };
  for (const [id, missing] of Object.entries(points)) await flow.leaveOpen(id, missing);
  // One judge passes, and one never gives a valid verdict.
  flow.write(join("verdicts", CRITERIA.passed, "oordeel.json"), { criterion: CRITERIA.passed, outcome: "passed", rule: ruleFor(CRITERIA.passed, "passed"), summaryNl: "Randen en pictogrammen steken genoeg af op de bekeken pagina's.", observations: [flow.seen(await flow.passEvidence(CRITERIA.passed, `b-${flow.digits(CRITERIA.passed)}`))], findings: [] });
  assert.deepEqual(await checkInstrumentVerdict(dir, CRITERIA.passed, "judge"), []);
  await skip(dir, { criterion: CRITERIA.none }, "De agent leverde twee keer geen geldig oordeel.");
  assert.equal((await instrumentTasks(dir, flow.options)).finishers, 0, "while a verifier is still out, nobody knows which criteria need the round");
  assert.equal((await instrumentPending(dir)).phase, "verifiers");
  assert.deepEqual((await instrumentPending(dir)).finishers, []);

  for (const [id, missing] of Object.entries(points)) await flow.verifyOpen(id, missing);
  const attack = await flow.passEvidence(CRITERIA.passed, `v-${flow.digits(CRITERIA.passed)}`);
  flow.write(join("verdicts", CRITERIA.passed, "final.json"), { criterion: CRITERIA.passed, outcome: "passed", rule: ruleFor(CRITERIA.passed, "passed"), summaryNl: "Ook bij de controle steken randen en pictogrammen genoeg af.", observations: [flow.seen(attack)], findings: [], verification: { judgeOutcome: "passed", findings: [], attackNl: "Gezocht naar een rand die te licht is op de contactpagina; geen gevonden.", attackEvidence: attack } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(dir, CRITERIA.passed, "final"), []);

  // Every verifier is in: the phase is the finishing round, and the tasks are not written yet.
  const before = await instrumentPending(dir);
  assert.equal(before.phase, "finishers");
  assert.match(before.noteNl, /Draai `tasks`/);
  assert.deepEqual(await instrumentTasks(dir, flow.options), { walks: 1, judges: 7, verifiers: 6, finishers: 5 });
  const index = await loadInstrumentIndex(dir);
  const withTask = index.tasks.filter((entry) => entry.finish).map((entry) => entry.criterion).sort();
  assert.deepEqual(withTask, [CRITERIA.sweep, CRITERIA.none, CRITERIA.budget, CRITERIA.probe, CRITERIA.mixed].sort());
  assert.ok(!(await flow.task(CRITERIA.person)).finish, "a criterion that only waits for a person or a choice gets no finishing round");
  assert.ok(!(await flow.task(CRITERIA.passed)).finish);
  assert.equal(index.finishDecided, true);
  const pending = await instrumentPending(dir);
  assert.equal(pending.phase, "finishers");
  assert.deepEqual(pending.finishers.map((entry) => entry.criterion).sort(), withTask);
  assert.deepEqual(pending.finishers.find((entry) => entry.criterion === CRITERIA.sweep)!.session, "a-134");

  // The task names the open points to the letter, with the earlier verdict and a budget of its own.
  const mixed = (await flow.task(CRITERIA.mixed)).finish!;
  assert.deepEqual(mixed.points, [PERSON, SWEEP], "every open point is listed, also the one that asks a person");
  const prompt = readFileSync(join(dir, mixed.prompt), "utf8");
  assert.doesNotMatch(prompt, /\{\{\w+\}\}/, "no placeholder is left");
  assert.ok(prompt.includes(`werkmap: \`${join(dir, "werk", mixed.session)}\``) && existsSync(join(dir, "werk", mixed.session)), "the finisher has a work folder of its own session");
  assert.ok(prompt.includes(`1. ${PERSON}`) && prompt.includes(`2. ${SWEEP}`));
  assert.ok(prompt.includes(join(dir, "verdicts", CRITERIA.mixed, "final.json")) && prompt.includes(join(dir, "tasks", CRITERIA.mixed, "dossier.json")));
  assert.deepEqual([BUDGETS.finish.commands, BUDGETS.finish.minutes], [BUDGETS.judge.commands * FINISH_FACTOR, BUDGETS.judge.minutes * FINISH_FACTOR]);
  assert.ok(FINISH_FACTOR >= 3 && FINISH_FACTOR <= 4, "three to four times what a judge gets");
  assert.match(prompt, new RegExp(`session start --run \\S+ --session a-221 --max-commands ${BUDGETS.finish.commands} --max-minutes ${BUDGETS.finish.minutes} `));
  assert.match(prompt, /check-verdict --run \S+ --criterion 2\.2\.1 --round finish/);
  // A verdict that never came is an open point of the evaluation too.
  const none = (await flow.task(CRITERIA.none)).finish!;
  assert.deepEqual(none.points, [NO_VERDICT_NL]);
  assert.match(readFileSync(join(dir, none.prompt), "utf8"), /Er is geen eerder oordeel/);
});

test("a finishing verdict that still names missing coverage or a spent budget is refused, and an instrument that did not work needs a real attempt", async () => {
  const session = "a-134";
  const look = flow.observe(session, "look");
  const still = (missingNl: string[], extra: Partial<Verdict["finish"]> = {}): Verdict => ({ criterion: CRITERIA.sweep, outcome: "cantTell", rule: ruleFor(CRITERIA.sweep, "cantTell"), summaryNl: "Het menu is opnieuw bekeken, maar niet overal gemeten.", observations: [flow.seen([look], "open")], findings: [], missingNl, finish: { points: [{ point: 1, settled: false, howNl: "Het menu is op één pagina bekeken, niet op de andere.", evidence: [look] }], coverageNl: "Gemeten op 1 van de 2 pagina's, alleen breed.", findings: [], ...extra } });
  const out = join("verdicts", CRITERIA.sweep, "afmaak.json");
  flow.write(out, still([SWEEP]));
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish")).join("\n"), /missingNl\[0\]: "veegronde mist:" cannot stay after the finishing round/);
  flow.write(out, still([BUDGET]));
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish")).join("\n"), /"budget op:" cannot stay after the finishing round/);
  assert.equal((await instrumentPending(dir)).finishers.some((entry) => entry.criterion === CRITERIA.sweep), true, "a refused verdict leaves the task open");
  // An instrument that did not work: said, tried in more than one way, and shown in the log.
  flow.write(out, still([PROBE]));
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish")).join("\n"), /stays open only after a real attempt/);
  flow.write(out, still([PROBE], { attempts: [{ missing: 1, triedNl: "De meting is op de startpagina gestart en gaf geen antwoord.", evidence: [look] }] }));
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish")).join("\n"), /cite at least 2 observations of session "a-134"/);
  const failed = flow.observe(session, "spacing", "geen antwoord binnen de tijd");
  flow.write(out, still([PROBE], { attempts: [{ missing: 1, triedNl: "De meting is op de startpagina gestart en daarna op de contactpagina; beide keren kwam er geen antwoord.", evidence: [look, failed] }] }));
  assert.deepEqual(await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish"), []);
  // What asks a person may stay; every point of the task is accounted for; no verifier's block.
  flow.write(out, { ...still([PERSON]), finish: { points: [], coverageNl: "Gemeten op 2 van de 2 pagina's.", findings: [] } });
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish")).join("\n"), /finish\.points, point 1: every point of the task needs exactly one entry/);
  flow.write(out, still([PERSON]));
  assert.deepEqual(await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish"), []);
  // A pass settles every point, with an observation of the finisher's own session.
  const evidence = await flow.passEvidence(CRITERIA.sweep, session);
  const passed: Verdict = { criterion: CRITERIA.sweep, outcome: "passed", rule: ruleFor(CRITERIA.sweep, "passed"), summaryNl: "Het geopende menu werkt staand en liggend op beide pagina's.", observations: [flow.seen(evidence)], findings: [], finish: { points: [{ point: 1, settled: false, howNl: "Het menu is op één pagina bekeken, niet op de andere.", evidence }], coverageNl: "Gemeten op 2 van de 2 pagina's, breed en op 320 pixels, met het menu open.", findings: [] } };
  flow.write(out, passed);
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish")).join("\n"), /a "passed" outcome settles every point that stood open/);
  flow.write(out, { ...passed, finish: { ...passed.finish!, points: [{ point: 1, settled: true, howNl: "Het menu is op beide pagina's geopend op 320 pixels en bekeken.", evidence: [flow.observe("v-134", "look")] }] } });
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish")).join("\n"), /a settled point needs at least one look or measure observation of session "a-134"/);
  // What turned out to lie outside the scope is not settled, and holds nothing open (#965).
  const outsideNl = ["buiten de afbakening: het menu op https://inloggen.example.net hoort niet bij dit onderzoek."];
  flow.write(out, { ...passed, missingNl: outsideNl });
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish")).join("\n"), /names in howNl the address/, "a gap within the scope does not go along with a point about another place");
  flow.write(out, { ...passed, missingNl: outsideNl, finish: { ...passed.finish!, points: [{ point: 1, settled: false, howNl: "Dit menu staat op https://inloggen.example.net, een ander domein.", evidence }] } });
  assert.deepEqual(await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish"), []);
  flow.write(out, { ...passed, finish: { ...passed.finish!, points: [{ point: 1, settled: true, howNl: "Het menu is op beide pagina's geopend op 320 pixels en bekeken.", evidence }] } });
  assert.deepEqual(await checkInstrumentVerdict(dir, CRITERIA.sweep, "finish"), []);
  assert.equal((await instrumentPending(dir)).finishers.some((entry) => entry.criterion === CRITERIA.sweep), false);
});

test("a finding of the finishing round is shown twice, the second time from a fresh page", async () => {
  const session = "a-144";
  const first = flow.observe(session, "zoom");
  const second = flow.observe(session, "zoom");
  const verdict = (finish: Verdict["finish"]): Verdict => ({ criterion: CRITERIA.budget, outcome: "failed", rule: ruleFor(CRITERIA.budget, "failed"), summaryNl: "Op de contactpagina valt tekst weg bij 200% vergroting.", observations: [flow.seen([first], "finding", "F1")], findings: [finding([first, second])], finish });
  const points = [{ point: 1, settled: true, howNl: "De contactpagina is op 200% bekeken en gemeten.", evidence: [first] }];
  const coverageNl = "Gemeten op 2 van de 2 pagina's op 200% vergroting.";
  const out = join("verdicts", CRITERIA.budget, "afmaak.json");
  flow.write(out, verdict({ points, coverageNl, findings: [] }));
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.budget, "finish")).join("\n"), /finish\.findings "F1": every finding needs exactly one entry/);
  flow.write(out, verdict({ points, coverageNl, findings: [{ key: "F1", first: [first], repeated: [second] }] }));
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.budget, "finish")).join("\n"), /has to be seen again from a fresh page/);
  flow.observe(session, "open");
  const again = flow.observe(session, "zoom");
  const finished = (entry: Partial<UncheckedFinding>): Verdict => ({ ...verdict({ points, coverageNl, findings: [{ key: "F1", first: [first], repeated: [again], ...entry }] }), findings: [finding([first, again])] });
  // Nobody reads this finding after the round, so it rests on a passage of the procedure, not on the reading of its agent.
  flow.write(out, finished({}));
  assert.match((await checkInstrumentVerdict(dir, CRITERIA.budget, "finish")).join("\n"), /finish\.findings "F1": ruleNl quotes/);
  // The verdict before it was open, not a pass: there is nothing to answer.
  flow.write(out, finished({ ruleNl: "De procedure zegt \u201ewordt tekst afgekapt of bedekt zonder dat de gebruiker de rest kan bereiken\u201d, en de rest is hier niet te bereiken." }));
  assert.deepEqual(await checkInstrumentVerdict(dir, CRITERIA.budget, "finish"), []);
});

/** The criterion as `evaluate` resolves it, from what the run holds. */
async function resolved(id: string): Promise<CriterionResult> {
  const gathered = await gatherVerdicts(dir, await flow.task(id));
  return resolveCriterion({ criterion: criterionById(id)!, verdicts: gathered.verdicts, answers: gathered.answers, ...(gathered.adjustments ? { adjustments: gathered.adjustments } : {}), procedure: null, provenance: { dossierSha256: null, verdictSha256: gathered.hashes } }, "SITE");
}

/** The example evaluation with the criteria of this run in it. */
async function evaluationOfRun(): Promise<Evaluation> {
  const evaluation = exampleEvaluation();
  const mine = new Map<string, CriterionResult>();
  for (const id of Object.values(CRITERIA)) mine.set(id, await resolved(id));
  const criteria = evaluation.criteria.map((criterion) => mine.get(criterion.id) ?? criterion);
  return { ...evaluation, criteria, summary: summarise(criteria), defects: undefined };
}

test("a valid finishing verdict is the final outcome, the earlier verdict is kept, and the report says how it was established", async () => {
  const sweep = await resolved(CRITERIA.sweep);
  assert.equal(sweep.outcome, "passed");
  assert.deepEqual(sweep.rounds, { a: "cantTell", b: null, final: "cantTell", finish: "passed" });
  assert.equal(sweep.established?.by, "finishing");
  assert.deepEqual(sweep.established?.before, { roundNl: "controle", outcome: "cantTell", summaryNl: "Ook bij de controle is niet alles vastgesteld.", missingNl: [SWEEP] });
  assert.deepEqual(sweep.missingNl, []);
  assert.ok(existsSync(join(dir, "verdicts", CRITERIA.sweep, "final.json")), "the verdict of the verifier stays in the run");
  assert.ok(typeof sweep.provenance.verdictSha256.finish === "string" && typeof sweep.provenance.verdictSha256.final === "string");
  const budget = await resolved(CRITERIA.budget);
  assert.equal(budget.outcome, "failed");
  assert.deepEqual(budget.findings.map((entry) => entry.titleNl), ["Tekst valt weg bij vergroten"]);
  // A criterion without a finishing round is established by the verifier, as before.
  const passed = await resolved(CRITERIA.passed);
  assert.equal(passed.established?.by, "verification");
  assert.ok(!("finish" in passed.rounds) && !("finish" in passed.provenance.verdictSha256));

  const evaluation = await evaluationOfRun();
  // `evaluate` marks a finding of the finishing round as seen twice by the same agent.
  evaluation.criteria.find((criterion) => criterion.id === CRITERIA.budget)!.findings[0]!.verification = { status: "repeated", evidence: [] };
  const markdown = renderMarkdown(evaluation);
  const derived = deriveReport(evaluation);
  assert.match(derived.briefs[CRITERIA.sweep]!.certaintyNl, /^Vastgesteld in een aanvullende meting: .* Daarvoor kwam de controle op kan niet bepalen\.$/);
  assert.equal(derived.briefs[CRITERIA.sweep]!.coverageNl, "Gemeten op 2 van de 2 pagina's, breed en op 320 pixels, met het menu open.");
  assert.match(markdown, /^\| <a id="sc-1\.3\.4"><\/a>\[1\.3\.4 [^|]+\| AA \| ● Voldoet \|  \|$/m);
  assert.ok(markdown.includes("Eerste beoordeling: Kan niet bepalen. Controle: Kan niet bepalen. Aanvullende meting, tevens eindoordeel: Voldoet."));
  assert.ok(markdown.includes(`- Stond open: ${SWEEP.replace(/\.$/, "")}`), "what stood open before the round is kept in the appendix");
  assert.ok(markdown.includes("Controle: Uit de aanvullende meting, twee keer gezien door één beoordelaar"));
  assert.match(markdown, /\*\*Afmaken\.\*\* Bleef een criterium na de controle open door een beperking van het onderzoek/);
});

test("the report counts honestly: what asks a person apart from what the evaluation did not establish, and says when it is not finished", async () => {
  const evaluation = await evaluationOfRun();
  const open = openCriteria(evaluation.criteria);
  // The probe that did not work is still out, and so is the verdict that never came: both are the evaluation's.
  assert.ok(open.evaluation.includes(CRITERIA.probe) && open.evaluation.includes(CRITERIA.none) && open.evaluation.includes(CRITERIA.mixed));
  assert.ok(open.owner.includes(CRITERIA.person) && !open.evaluation.includes(CRITERIA.person));
  assert.ok(!open.owner.includes(CRITERIA.sweep) && !open.evaluation.includes(CRITERIA.sweep), "what the finishing round settled is not open");
  const line = deriveReport(evaluation).statusLine;
  assert.equal(line.unfinished, true);
  assert.match(line.openNl, new RegExp(`^Open criteria: ${open.owner.length + open.evaluation.length}\\. ${open.owner.length} vra(agt|gen) een mens of een keuze van de eigenaar \\([^)]*1\\.4\\.5[^)]*\\); ${open.evaluation.length} (is|zijn) door dit onderzoek niet vastgesteld \\([^)]*1\\.4\\.12[^)]*\\)\\. Zolang er een criterium open is, is status A of B niet mogelijk\\.`));
  const markdown = renderMarkdown(evaluation);
  assert.ok(markdown.split("## Samenvatting")[1]!.split("\n## ")[0]!.includes("**Het onderzoek is onvolledig.** Open criteria:"), "it stands in the summary, with the status");
  // With nothing open through the evaluation itself the report says what is left for a person, and nothing about unfinished.
  const closed = evaluation.criteria.map((criterion) => (open.evaluation.includes(criterion.id) ? { ...criterion, outcome: "passed" as const, missingNl: [] } : criterion));
  const done = deriveReport({ ...evaluation, criteria: closed, summary: summarise(closed) }).statusLine;
  // The rule for the status itself did not change: a criterion that waits for a person still means C.
  assert.match(done.headingNl, /status: C/i);
  assert.equal(done.unfinished, false);
  // A reason that holds for no criterion is left out, and with one reason the count is not repeated.
  assert.match(done.openNl, new RegExp(`^Open criteria: ${open.owner.length}, vra(agt|gen) een mens of een keuze van de eigenaar \\([^)]*\\)\\. Daar kan geen instrument verder mee`));
  assert.doesNotMatch(done.openNl, /\b0 (is|zijn)\b/);
  const none = closed.map((criterion) => (criterion.outcome === "cantTell" || criterion.outcome === "untested" ? { ...criterion, outcome: "passed" as const, missingNl: [] } : criterion));
  assert.equal(deriveReport({ ...evaluation, criteria: none, summary: summarise(none) }).statusLine.openNl, "Open criteria: geen. Elk criterium heeft een oordeel.");
});

test("an open point in a criterion that already fails is reported with its kind, and leaves the outcome and the open criteria as they are", async () => {
  const criteria = (await evaluationOfRun()).criteria;
  const before = openCriteria(criteria);
  assert.equal(criteria.find((criterion) => criterion.id === CRITERIA.budget)!.outcome, "failed");
  assert.equal(openPointsInFailedNl(criteria), null, "a failed criterion without an open point, and points of criteria that are open themselves, say nothing here");
  const withPoints = (missingNl: string[]): CriterionResult[] => criteria.map((criterion) => (criterion.id === CRITERIA.budget ? { ...criterion, missingNl } : criterion));
  assert.equal(openPointsInFailedNl(withPoints([PERSON])), 'open binnen een afgekeurd criterium: 1 punt bij 1.4.4 (1 keer "mens nodig"). De afkeuring blijft staan, maar wat deze punten noemen is niet vastgesteld.');
  const several = withPoints([PERSON, PROBE, PERSON]);
  assert.match(openPointsInFailedNl(several)!, /3 punten bij 1\.4\.4 \(2 keer "mens nodig", 1 keer "proef werkte niet"\)/);
  assert.deepEqual(openCriteria(several), before);
});

const PERSON_NAME = "Een Toetser";

test("the answer of a person closes a criterion, stands in the report and under the seal, and the name is not in the report", async () => {
  // What the evaluation itself left open goes to the finishing round first.
  await assert.rejects(answer({ run: dir, criterion: CRITERIA.mixed, point: 1, did: "Met een schermlezer de melding beluisterd op de contactpagina.", outcome: "passed", name: PERSON_NAME, role: "Toetser" }), /nog geen afmaakronde gehad/);
  await assert.rejects(answer({ run: dir, criterion: CRITERIA.passed }), /geen open punt om te beantwoorden/);

  const listed = await answer({ run: dir, criterion: CRITERIA.person });
  assert.deepEqual(listed.points.map((point) => [point.number, point.kindNl, point.answered]), [[1, "mens nodig", null], [2, "keuze nodig", null]]);
  assert.equal(listed.written, null, "without a point nothing is written");
  assert.ok(!existsSync(join(dir, "antwoorden")));
  const given = { run: dir, criterion: CRITERIA.person, name: PERSON_NAME, role: "Toetser", terminal: saysYes() };
  await assert.rejects(answer({ ...given, point: 3, did: "Met een schermlezer de melding beluisterd.", outcome: "passed" }), /--point is het nummer van een open punt: 1 tot en met 2/);
  await assert.rejects(answer({ ...given, point: 1, did: "Gedaan.", outcome: "passed" }), /--did zegt wat de persoon heeft gedaan/);
  await assert.rejects(answer({ ...given, point: 1, did: "Met een schermlezer de melding beluisterd.", outcome: "cantTell" }), /--outcome is de uitkomst/);
  await assert.rejects(answer({ run: dir, criterion: CRITERIA.person, point: 1, did: "Met een schermlezer de melding beluisterd.", outcome: "passed", role: "Toetser" }), /de naam staat alleen in antwoorden/);
  // How the answer comes about is said: without a terminal and without the conversation's confirmation and summary, nothing is recorded.
  await assert.rejects(answer({ ...given, terminal: noTerminal, point: 1, did: "Met een schermlezer de melding beluisterd.", outcome: "passed" }), /geen interactieve terminal/);
  await assert.rejects(answer({ ...given, terminal: noTerminal, point: 1, did: "Met een schermlezer de melding beluisterd.", outcome: "passed", recordedVia: "gesprek", confirmation: "Ja." }), /--summary "<samenvatting>"/);
  assert.ok(!existsSync(join(dir, "antwoorden")), "a refused answer writes nothing");

  // One of two points answered: the criterion is still open, with the point that is left.
  const one = await answer({ ...given, point: 1, did: "Met VoiceOver in Safari het formulier op de contactpagina verstuurd; de melding wordt voorgelezen.", outcome: "passed" });
  assert.deepEqual([one.written, one.left], [join("antwoorden", `${CRITERIA.person}.json`), 1]);
  const half = await resolved(CRITERIA.person);
  assert.deepEqual([half.outcome, half.missingNl, half.established?.by, half.answers?.length], ["cantTell", [CHOICE], "verification", 1]);
  // Both answered: the outcome is the person's, and it says so.
  await answer({ ...given, terminal: noTerminal, point: 2, did: "De afbeelding in de kop is het logo van de organisatie; dat is zo besloten.", outcome: "passed", role: "Eigenaar van de site", recordedVia: "gesprek", confirmation: "Ja, dat is ons logo.", summary: "De afbeelding in de kop is het logo; dat is besloten." });
  const kept = JSON.parse(readFileSync(join(dir, "antwoorden", `${CRITERIA.person}.json`), "utf8")) as { answers: { recordedVia: string; confirmationNl?: string; summaryNl?: string }[] };
  assert.deepEqual(kept.answers.map((entry) => [entry.recordedVia, entry.confirmationNl, entry.summaryNl]), [["terminal", undefined, undefined], ["gesprek", "Ja, dat is ons logo.", "De afbeelding in de kop is het logo; dat is besloten."]], "each answer says how it came about; one from the conversation keeps the confirmation and the summary");
  const closed = await resolved(CRITERIA.person);
  assert.equal(closed.outcome, "passed");
  assert.equal(closed.established?.by, "person");
  assert.match(closed.established!.noteNl, /^Vastgesteld door een persoon, niet door een instrument \(functie: Toetser, Eigenaar van de site\)/);
  assert.deepEqual(closed.missingNl, []);
  assert.deepEqual(closed.rounds, { a: "cantTell", b: null, final: "cantTell" }, "what the agents concluded stays as it was");
  assert.ok(!JSON.stringify(closed).includes(PERSON_NAME), "the evaluation carries the role, not the name");
  assert.ok(readFileSync(join(dir, "antwoorden", `${CRITERIA.person}.json`), "utf8").includes(PERSON_NAME), "the name stands in the file of the run");

  // After its finishing round a criterion that still asks a person can be answered; a point found failing fails it.
  const look = flow.observe("a-221", "look");
  flow.write(join("verdicts", CRITERIA.mixed, "afmaak.json"), { criterion: CRITERIA.mixed, outcome: "cantTell", rule: ruleFor(CRITERIA.mixed, "cantTell"), summaryNl: "Het menu is nu gemeten; wat een schermlezer voorleest blijft open.", observations: [flow.seen([look], "open")], findings: [], missingNl: [PERSON], finish: { points: [{ point: 1, settled: false, howNl: "Geen instrument van de sessie kan dit vaststellen.", evidence: [] }, { point: 2, settled: true, howNl: "Het menu is op 320 pixels geopend en gemeten.", evidence: [look] }], coverageNl: "Gemeten op 2 van de 2 pagina's op 320 pixels.", findings: [] } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(dir, CRITERIA.mixed, "finish"), []);
  await answer({ run: dir, criterion: CRITERIA.mixed, point: 1, did: "Met NVDA in Firefox het formulier verstuurd; de melding wordt niet voorgelezen.", outcome: "failed", name: PERSON_NAME, role: "Toetser", terminal: saysYes() });
  const failed = await resolved(CRITERIA.mixed);
  assert.deepEqual([failed.outcome, failed.established?.by, failed.established?.before?.roundNl, failed.rounds.finish], ["failed", "person", "aanvullende meting", "cantTell"]);

  // In the report: who established it, by function; and in the run: sealed with everything else.
  const evaluation = await evaluationOfRun();
  const markdown = renderMarkdown(evaluation);
  assert.ok(!markdown.includes(PERSON_NAME), "the report does not name the person");
  assert.match(markdown, /^\| <a id="sc-1\.4\.5"><\/a>\[1\.4\.5 [^|]+\| AA \| ● Voldoet \| Vastgesteld door een persoon \|$/m);
  assert.ok(markdown.includes("Zekerheid: Vastgesteld door een persoon, niet door een instrument (functie: Toetser, Eigenaar van de site)."));
  assert.ok(markdown.includes("Een persoon, niet een instrument, tevens eindoordeel: Voldoet."));
  assert.match(markdown, /Antwoord van een persoon \(functie: Toetser, bevestigd in een terminal op \d+ \w+ \d{4} om \d{2}:\d{2}\): Met VoiceOver in Safari het formulier op de contactpagina verstuurd; de melding wordt voorgelezen\. Uitkomst op dit punt: voldoet\./);
  assert.match(markdown, /### Door een persoon vastgesteld\n\n[^\n]+\n\n- \[2\.2\.1 [^\]]+\]\(#sc-2\.2\.1\): Met NVDA in Firefox het formulier verstuurd; de melding wordt niet voorgelezen \(functie: Toetser\)/);
  assert.ok(!openCriteria(evaluation.criteria).owner.includes(CRITERIA.person), "an answered criterion is no longer open");

  await writeEvaluation(join(dir, "evaluation.json"), evaluation);
  await writeManifest(dir, { command: "evaluate" });
  const report = await render(dir);
  assert.ok(!readFileSync(report.markdown, "utf8").includes(PERSON_NAME));
  assert.ok(!readFileSync(join(dir, "evaluation.json"), "utf8").includes(PERSON_NAME));
  if (report.pdf !== null) assert.deepEqual(report.pdfChecks.filter((problem) => !problem.includes("is niet geïnstalleerd")), []);
  await seal(dir);
  const sealed = Object.keys(JSON.parse(readFileSync(join(dir, "evidence-index.json"), "utf8")).files);
  assert.ok(sealed.includes(`antwoorden/${CRITERIA.person}.json`) && sealed.includes(`antwoorden/${CRITERIA.mixed}.json`) && sealed.includes(`verdicts/${CRITERIA.sweep}/afmaak.json`), "the answers and the finishing verdicts are sealed with the run");
  // An answer that is changed after the seal is seen.
  const path = join(dir, "antwoorden", `${CRITERIA.person}.json`);
  writeFileSync(path, readFileSync(path, "utf8").replace("VoiceOver", "een schermlezer"));
  assert.deepEqual((await checkSeal(dir))!.problems, [`gewijzigd: antwoorden/${CRITERIA.person}.json`]);
});

test("a person withdraws a finding with a reason, and nothing is recorded without who, why, what was checked and a confirmation", async () => {
  const store = async (): Promise<Evaluation> => {
    const evaluation = await evaluationOfRun();
    await writeEvaluation(join(dir, "evaluation.json"), evaluation);
    return evaluation;
  };
  const of = async (id: string): Promise<CriterionResult> => (await store()).criteria.find((criterion) => criterion.id === id)!;
  const { id } = (await of(CRITERIA.budget)).findings[0]!;
  const listed = await adjust({ run: dir, criterion: CRITERIA.budget });
  assert.deepEqual([listed.findings, listed.written], [[{ id, criterion: CRITERIA.budget, severity: "hoog", titleNl: "Tekst valt weg bij vergroten", pages: ["P2"], withdrawn: false }], null]);

  const file = join(dir, "bijstellingen", `${CRITERIA.budget}.json`);
  const given = { run: dir, finding: id, reason: "De laatste regel staat in beeld; loep keek naar een verborgen kopie van de tekst.", did: "De contactpagina in Firefox op 200% bekeken: de hele inleiding is te lezen.", party: "owner", name: PERSON_NAME, role: "Webbeheerder", terminal: saysYes() };
  await assert.rejects(adjust({ ...given, reason: "Klopt niet." }), /--reason zegt in een hele zin waarom/);
  await assert.rejects(adjust({ ...given, did: undefined }), /--did zegt in een hele zin wat de persoon heeft nagegaan/);
  await assert.rejects(adjust({ ...given, party: undefined }), /--party zegt of deze persoon bij de eigenaar van de site hoort/);
  await assert.rejects(adjust({ ...given, role: " " }), /de naam staat alleen in bijstellingen/);
  await assert.rejects(adjust({ ...given, finding: "SITE-1.4.4-zzzz" }), /staat niet in dit onderzoek/);
  await assert.rejects(adjust({ ...given, restore: true }), /telt al mee/);
  await assert.rejects(adjust({ ...given, finding: undefined }), /er is niets vastgelegd/);
  await assert.rejects(adjust({ ...given, finding: undefined, criterion: CRITERIA.budget, outcome: "passed" }), /heeft bevindingen \(SITE-1\.4\.4-\w+\): laat de onterechte vervallen met --finding/);
  // An agent without a person at a terminal, and without what that person said, records nothing.
  await assert.rejects(adjust({ ...given, terminal: noTerminal }), /geen interactieve terminal/);
  await assert.rejects(adjust({ ...given, terminal: noTerminal, recordedVia: "gesprek", summary: "Deze bevinding klopt niet." }), /--confirmation "<letterlijke tekst>"/);
  assert.ok(!existsSync(file), "a refused step writes nothing");

  const terminal = saysYes();
  const done = await adjust({ ...given, terminal });
  assert.equal(done.written, join("bijstellingen", `${CRITERIA.budget}.json`));
  assert.deepEqual(done.findings.map((entry) => entry.withdrawn), [true]);
  assert.match(terminal.asked[0]!, /^Bevinding SITE-1\.4\.4-\w+ \(1\.4\.4\) vervalt: Tekst valt weg bij vergroten\nReden: .+\nNagegaan: .+\nDoor: Een Toetser, Webbeheerder \(hoort bij de eigenaar van de site\)/);
  await assert.rejects(adjust(given), /is al vervallen; met --restore telt ze weer mee/);
  const emptied = await of(CRITERIA.budget);
  assert.deepEqual([emptied.outcome, emptied.findings.length, emptied.withdrawnFindings!.map((entry) => [entry.id, entry.withdrawn!.role, entry.withdrawn!.party])], ["cantTell", 0, [[id, "Webbeheerder", "owner"]]]);
  assert.ok(!JSON.stringify(emptied).includes(PERSON_NAME) && readFileSync(file, "utf8").includes(PERSON_NAME), "the name stands in the file of the run and not in the evaluation");
  assert.deepEqual((await adjust({ run: dir, criterion: CRITERIA.budget })).findings.map((entry) => entry.withdrawn), [true], "still listed, as withdrawn");

  // What is left is answered like any other point that asks a person.
  const open = await answer({ run: dir, criterion: CRITERIA.budget });
  assert.match(open.points.at(-1)!.textNl, /^Elke bevinding bij dit criterium is vervallen door een persoon/);
  await answer({ run: dir, criterion: CRITERIA.budget, point: open.points.at(-1)!.number, did: "Beide pagina's in Firefox op 200% bekeken; alle tekst blijft in beeld.", outcome: "passed", name: PERSON_NAME, role: "Toetser", terminal: saysYes() });
  assert.deepEqual([(await of(CRITERIA.budget)).outcome, (await of(CRITERIA.budget)).established!.by], ["passed", "person"]);

  // Undone: the finding counts again, and every step stays in the file.
  await adjust({ ...given, restore: true, reason: "Bij nader inzien valt de regel op een smal scherm wel weg.", terminal: noTerminal, recordedVia: "gesprek", confirmation: "Nee, hij klopte toch.", summary: "De bevinding over de vergrote tekst telt weer mee." });
  const back = await of(CRITERIA.budget);
  assert.deepEqual([back.outcome, back.findings.map((entry) => entry.id), back.withdrawnFindings], ["failed", [id], undefined]);
  const steps = (JSON.parse(readFileSync(file, "utf8")) as { adjustments: { state: string; recordedVia: string; confirmationNl?: string }[] }).adjustments;
  assert.deepEqual(steps.map((step) => [step.state, step.recordedVia, step.confirmationNl]), [["withdrawn", "terminal", undefined], ["restored", "gesprek", "Nee, hij klopte toch."]]);
});

test("a person adjusts an outcome that has no findings, and not one that an answer settles", async () => {
  await writeEvaluation(join(dir, "evaluation.json"), await evaluationOfRun());
  const given = { run: dir, criterion: CRITERIA.passed, outcome: "failed", reason: "De rand van het zoekveld is op een donkere achtergrond niet te zien.", did: "Op de contactpagina de rand gemeten met een kleurkiezer: 1,8 op 1.", party: "other", name: PERSON_NAME, role: "Toetser", terminal: saysYes() };
  await assert.rejects(adjust({ ...given, outcome: "passed" }), /heeft de uitkomst "Voldoet" al/);
  await assert.rejects(adjust({ ...given, criterion: CRITERIA.probe }), /er is geen oordeel om bij te stellen\. Een open punt sluit een persoon met answer/);
  await assert.rejects(adjust({ ...given, criterion: CRITERIA.person }), /komt van het antwoord van een persoon/);
  await adjust(given);
  const adjusted = await resolved(CRITERIA.passed);
  assert.deepEqual([adjusted.outcome, adjusted.established!.by, adjusted.rounds.final], ["failed", "person", "passed"]);
  await writeEvaluation(join(dir, "evaluation.json"), await evaluationOfRun());
  await assert.rejects(adjust({ ...given, outcome: "passed" }), /zet het terug met --restore/);
  await adjust({ ...given, outcome: undefined, restore: true });
  assert.deepEqual([(await resolved(CRITERIA.passed)).outcome, (await resolved(CRITERIA.passed)).adjustment], ["passed", undefined]);
});

test("nothing is withdrawn from a signed report, or from a verdict that changed after the last evaluate", async () => {
  const evaluation = await evaluationOfRun();
  const at = evaluation.criteria.find((criterion) => criterion.id === CRITERIA.budget)!;
  const given = { run: dir, finding: at.findings[0]!.id, reason: "De laatste regel staat in beeld; loep keek naar een verborgen kopie.", did: "De contactpagina in Firefox op 200% bekeken: alles is te lezen.", party: "owner", name: PERSON_NAME, role: "Webbeheerder", terminal: saysYes() };
  await writeEvaluation(join(dir, "evaluation.json"), { ...evaluation, criteria: evaluation.criteria.map((criterion) => (criterion === at ? { ...at, provenance: { ...at.provenance, verdictSha256: { ...at.provenance.verdictSha256, finish: "0".repeat(64) } } } : criterion)) });
  await assert.rejects(adjust(given), /is veranderd na de laatste evaluate: draai evaluate opnieuw/);
  await writeEvaluation(join(dir, "evaluation.json"), evaluation);
  const { sha256: sealSha256 } = await seal(dir, { again: "De antwoorden en de bijstellingen zijn erbij gekomen." });
  flow.write(join("signed", "signature.json"), { sealSha256 });
  await assert.rejects(adjust(given), /dit onderzoek is afgetekend: .* Leg met decide vast/);
  rmSync(join(dir, "signed"), { recursive: true });
});

test("an answer belongs to the verdict it was given to: after another verdict it no longer counts", async () => {
  // The verifier of the criterion writes another final verdict: the answers were given to the earlier one.
  const id = CRITERIA.person;
  const look = flow.observe(`v-${flow.digits(id)}`, "look");
  flow.write(join("verdicts", id, "final.json"), { criterion: id, outcome: "cantTell", rule: ruleFor(id, "cantTell"), summaryNl: "Na een tweede controle staat alleen de keuze nog open.", observations: [flow.seen([look], "open")], findings: [], missingNl: [CHOICE], verification: { judgeOutcome: "cantTell", findings: [], attackNl: "Opnieuw gekeken naar de afbeelding in de kop van de startpagina.", attackEvidence: [look] } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(dir, id, "final"), []);
  const gathered = await gatherVerdicts(dir, await flow.task(id));
  assert.deepEqual(gathered.answers, []);
  assert.deepEqual(gathered.rejected, [`${id}/answer: 2 given to an earlier verdict`]);
  assert.equal((await resolved(id)).outcome, "cantTell");
});

test("a run without a criterion that the evaluation left open skips the phase and behaves as before", async () => {
  const small = makeRun([CRITERIA.passed, CRITERIA.person]);
  await instrumentTasks(small.dir, small.options);
  await skip(small.dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(small.dir, small.options);
  await small.leaveOpen(CRITERIA.person, [PERSON]);
  const judged = await small.passEvidence(CRITERIA.passed, "b-1411");
  small.write(join("verdicts", CRITERIA.passed, "oordeel.json"), { criterion: CRITERIA.passed, outcome: "passed", rule: ruleFor(CRITERIA.passed, "passed"), summaryNl: "Randen en pictogrammen steken genoeg af op de bekeken pagina's.", observations: [small.seen(judged)], findings: [] });
  assert.deepEqual(await checkInstrumentVerdict(small.dir, CRITERIA.passed, "judge"), []);
  await instrumentTasks(small.dir, small.options);
  await small.verifyOpen(CRITERIA.person, [PERSON]);
  const attack = await small.passEvidence(CRITERIA.passed, "v-1411");
  small.write(join("verdicts", CRITERIA.passed, "final.json"), { criterion: CRITERIA.passed, outcome: "passed", rule: ruleFor(CRITERIA.passed, "passed"), summaryNl: "Ook bij de controle steken randen en pictogrammen genoeg af.", observations: [small.seen(attack)], findings: [], verification: { judgeOutcome: "passed", findings: [], attackNl: "Gezocht naar een rand die te licht is op de contactpagina; geen gevonden.", attackEvidence: attack } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(small.dir, CRITERIA.passed, "final"), []);

  assert.deepEqual(await instrumentTasks(small.dir, small.options), { walks: 1, judges: 2, verifiers: 2, finishers: 0 });
  const pending = await instrumentPending(small.dir);
  assert.deepEqual([pending.phase, pending.finishers, pending.verifiers], ["done", [], []]);
  assert.match(pending.noteNl, /Ga door met `evaluate`/);
  const index = await loadInstrumentIndex(small.dir);
  assert.ok(index.tasks.every((entry) => !entry.finish), "no task has a finishing round");
  assert.ok(!existsSync(join(small.dir, "tasks", CRITERIA.person, "afmaak.md")) && !existsSync(join(small.dir, "tasks", CRITERIA.passed, "afmaak.md")));
  assert.match((await checkInstrumentVerdict(small.dir, CRITERIA.passed, "finish")).join(), /no task for the finishing round/);
  await assert.rejects(skip(small.dir, { criterion: CRITERIA.passed, round: "finish" }, "Er is geen afmaakronde voor dit criterium."), /exists in this run/);
  // The outcome is that of the verifier, with the shape an evaluation always had.
  const gathered = await gatherVerdicts(small.dir, index.tasks.find((entry) => entry.criterion === CRITERIA.passed)!);
  assert.deepEqual(Object.keys(gathered.hashes), ["a", "b", "final"]);
  const result = resolveCriterion({ criterion: criterionById(CRITERIA.passed)!, verdicts: gathered.verdicts, answers: gathered.answers, procedure: null, provenance: { dossierSha256: null, verdictSha256: gathered.hashes } }, "SITE");
  assert.deepEqual([result.outcome, result.rounds, result.established?.by, result.answers], ["passed", { a: "passed", b: null, final: "passed" }, "verification", undefined]);
});

test("what a judge passes on to another criterion counts there: unruled it leaves the criterion open, and without a verifier the finishing round gets it", async () => {
  const cross = makeRun([CRITERIA.person, CRITERIA.passed]);
  await instrumentTasks(cross.dir, cross.options);
  await skip(cross.dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(cross.dir, cross.options);
  // The judge of 1.4.5 sees something that belongs to 1.4.11 and passes it on; the judge of 1.4.11 never gives a verdict.
  const look = cross.observe("b-145", "look");
  const crop = cross.observe("b-145", "crop");
  cross.write(join("verdicts", CRITERIA.person, "oordeel.json"), { criterion: CRITERIA.person, outcome: "cantTell", rule: ruleFor(CRITERIA.person, "cantTell"), summaryNl: "Er is geen afwijking gezien, maar niet alles is vastgesteld.", observations: [cross.seen([look], "open"), { ...cross.seen([crop]), ruling: "otherCriterion" }], findings: [], missingNl: [PERSON], crossCandidates: [{ criterion: CRITERIA.passed, page: "P1", where: "rand van het zoekveld", evidence: [crop], noteNl: "De rand van het zoekveld is lichtgrijs op wit." }] } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(cross.dir, CRITERIA.person, "judge"), []);
  await skip(cross.dir, { criterion: CRITERIA.passed }, "De agent leverde twee keer geen geldig oordeel.");
  await instrumentTasks(cross.dir, cross.options);
  await cross.verifyOpen(CRITERIA.person, [PERSON]);
  assert.equal((await instrumentTasks(cross.dir, cross.options)).finishers, 1);
  const finish = (await cross.task(CRITERIA.passed)).finish!;
  assert.deepEqual((JSON.parse(readFileSync(join(cross.dir, finish.candidates), "utf8")) as { id: string }[]).map((candidate) => candidate.id), ["X145-01"], "without a verifier, the finishing round rules on what was passed on");

  // A verdict that ruled on it says nothing more; one that did not leaves the criterion open, with a point for the finishing round.
  const judged = new Map([[CRITERIA.person, { a: JSON.parse(readFileSync(join(cross.dir, "verdicts", CRITERIA.person, "oordeel.json"), "utf8")) as Verdict }]]);
  const passed: Verdict = { criterion: CRITERIA.passed, outcome: "passed", rule: ruleFor(CRITERIA.passed, "passed"), summaryNl: "Randen steken genoeg af.", observations: [cross.seen([look])], findings: [] };
  const ruled: Verdict = { ...passed, candidates: [{ id: "X145-01", ruling: "noIssue", reasonNl: "Gemeten: de rand is 3,4 op 1.", evidence: [look] }] };
  assert.deepEqual(unruledCrossPoints(judged, CRITERIA.passed, [null, ruled], new Map()), []);
  const points = unruledCrossPoints(judged, CRITERIA.passed, [null, passed], new Map());
  assert.deepEqual(points, ["veegronde mist: de beoordelaar van 1.4.5 zag op P1 (rand van het zoekveld) iets dat bij dit criterium hoort, en geen verifieerder of afmaakronde heeft dat beoordeeld (X145-01): De rand van het zoekveld is lichtgrijs op wit."]);
  assert.equal(openPoint(points[0]!).kind?.reader, "toolbox", "the evaluation itself is not finished");
  const base = { criterion: criterionById(CRITERIA.passed)!, procedure: null, provenance: { dossierSha256: null, verdictSha256: {} } };
  const open = resolveCriterion({ ...base, verdicts: { a: null, final: null, finish: passed }, unruledNl: points }, "SITE");
  assert.equal(open.outcome, "cantTell");
  assert.deepEqual(open.missingNl, points);
  assert.match(open.summaryNl, /^Niet vastgesteld: een waarneming die een andere beoordelaar doorgaf, is door niemand beoordeeld\. Het oordeel zonder die waarneming was voldoet: /);
  assert.deepEqual(openCriteria([open]).evaluation, [CRITERIA.passed]);
  // A failure stays a failure: what was passed on can only add to it. It is a limit of the failed criterion (#318), so it does not vanish from the report.
  const failing = resolveCriterion({ ...base, verdicts: { a: null, final: null, finish: { ...passed, outcome: "failed", findings: [finding([look])] } }, unruledNl: points }, "SITE");
  assert.deepEqual([failing.outcome, failing.missingNl, failing.limitsNl], ["failed", [], points]);
  assert.equal(failing.summaryNl, "Randen steken genoeg af.");
  // A criterion outside the run (tasks --only) keeps what was passed on to it as an open point too.
  const outside = resolveCriterion({ ...base, verdicts: { a: null, final: null }, unruledNl: points }, "SITE");
  assert.deepEqual([outside.outcome, outside.missingNl], ["untested", points]);
  assert.deepEqual(unruledCrossPoints(judged, "2.4.7", [null, null], new Map()), [], "only what was passed on to that criterion");
});

test("what a verifier passes on reaches the finishing round of that criterion, also when it passed; what a finishing round passes on gets a round of its own with --again", async () => {
  const cross = makeRun([CRITERIA.person, CRITERIA.passed]);
  const tasks = (again: string[] = []): ReturnType<typeof instrumentTasks> => instrumentTasks(cross.dir, { ...cross.options, again });
  await tasks();
  await skip(cross.dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await tasks();
  await cross.leaveOpen(CRITERIA.person, [PERSON]);
  cross.write(join("verdicts", CRITERIA.passed, "oordeel.json"), { criterion: CRITERIA.passed, outcome: "passed", rule: ruleFor(CRITERIA.passed, "passed"), summaryNl: "Randen steken genoeg af.", observations: [cross.seen(await cross.passEvidence(CRITERIA.passed, "b-1411"))], findings: [] } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(cross.dir, CRITERIA.passed, "judge"), []);
  await tasks();
  // The verifier of 1.4.5 sees something that belongs to 1.4.11, after the verifier of 1.4.11 was given its candidates.
  const look = cross.observe("v-145", "look");
  const crop = cross.observe("v-145", "crop");
  cross.write(join("verdicts", CRITERIA.person, "final.json"), { criterion: CRITERIA.person, outcome: "cantTell", rule: ruleFor(CRITERIA.person, "cantTell"), summaryNl: "Ook bij de controle is niet alles vastgesteld.", observations: [cross.seen([look], "open"), { ...cross.seen([crop]), ruling: "otherCriterion" }], findings: [], missingNl: [PERSON], crossCandidates: [{ criterion: CRITERIA.passed, page: "P1", where: "rand van het zoekveld", evidence: [crop], noteNl: "De rand van het zoekveld is lichtgrijs op wit." }], verification: { judgeOutcome: "cantTell", findings: [], attackNl: "Geprobeerd het open punt te beslechten met een tweede blik op de startpagina.", attackEvidence: [look] } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(cross.dir, CRITERIA.person, "final"), []);
  const attack = await cross.passEvidence(CRITERIA.passed, "v-1411");
  cross.write(join("verdicts", CRITERIA.passed, "final.json"), { criterion: CRITERIA.passed, outcome: "passed", rule: ruleFor(CRITERIA.passed, "passed"), summaryNl: "Ook bij de controle steken randen genoeg af.", observations: [cross.seen(attack)], findings: [], verification: { judgeOutcome: "passed", findings: [], attackNl: "Gezocht naar een rand die te licht is op de contactpagina; geen gevonden.", attackEvidence: attack } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(cross.dir, CRITERIA.passed, "final"), []);
  const resolved = async (id: string): Promise<CriterionResult> => {
    const index = await loadInstrumentIndex(cross.dir);
    const gathered = new Map(await Promise.all(index.tasks.map(async (task) => [task.criterion, await gatherVerdicts(cross.dir, task)] as const)));
    const { verdicts, answers, hashes } = gathered.get(id)!;
    const passing = new Map([...gathered].map(([criterion, entry]) => [criterion, entry.verdicts]));
    return resolveCriterion({ criterion: criterionById(id)!, verdicts, answers, procedure: null, provenance: { dossierSha256: null, verdictSha256: hashes }, unruledNl: unruledCrossPoints(passing, id, [verdicts.final, verdicts.finish], new Map()) }, "SITE");
  };
  assert.equal((await resolved(CRITERIA.passed)).outcome, "cantTell", "nobody ruled on it yet, so 1.4.11 does not pass");

  // 1.4.11 passed, but gets a finishing round for what the verifier passed on; 1.4.5 only waits for a person.
  assert.equal((await tasks()).finishers, 1);
  const point = "veegronde mist: de verifieerder van 1.4.5 zag op P1 (rand van het zoekveld) iets dat bij dit criterium hoort, en geen verifieerder of afmaakronde heeft dat beoordeeld (XV145-01): De rand van het zoekveld is lichtgrijs op wit.";
  const finish = (await cross.task(CRITERIA.passed)).finish!;
  assert.deepEqual(finish.points, [point]);
  assert.deepEqual((await instrumentPending(cross.dir)).finishers.map((entry) => entry.criterion), [CRITERIA.passed]);
  assert.deepEqual((JSON.parse(readFileSync(join(cross.dir, finish.candidates), "utf8")) as { id: string }[]).map((candidate) => candidate.id), ["XV145-01"]);
  assert.ok(!(await cross.task(CRITERIA.person)).finish);
  // The task says that the criterion had passed and that the point is a question of another agent, not that nobody judged it.
  const text = readFileSync(join(cross.dir, finish.prompt), "utf8");
  assert.ok(text.includes('met als uitkomst "voldoet"') && text.includes("is een vraag, geen gebrek") && !text.includes("heeft toch geen oordeel"));

  // To turn the pass, the round quotes the procedure and answers what the verdict before it said of the place.
  const seenFirst = (await cross.passEvidence(CRITERIA.passed, "a-1411"))[0]!;
  cross.observe("a-1411", "open");
  const seenAgain = (await cross.passEvidence(CRITERIA.passed, "a-1411"))[0]!;
  cross.write(join("verdicts", CRITERIA.passed, "afmaak.json"), { criterion: CRITERIA.passed, outcome: "failed", rule: ruleFor(CRITERIA.passed, "failed"), summaryNl: "De rand van het zoekveld steekt te weinig af.", observations: [cross.seen([seenFirst], "finding", "F1")], findings: [finding([seenFirst, seenAgain])], candidates: [{ id: "XV145-01", ruling: "finding", finding: "F1", reasonNl: "Gemeten: de rand is 1,6 op 1.", evidence: [seenFirst] }], finish: { points: [{ point: 1, settled: true, howNl: "De rand van het zoekveld gemeten op de startpagina.", evidence: [seenFirst] }], coverageNl: "Gemeten op 2 van de 2 pagina's.", findings: [{ key: "F1", first: [seenFirst], repeated: [seenAgain] }] } } satisfies Verdict);
  const turned = (await checkInstrumentVerdict(cross.dir, CRITERIA.passed, "finish")).join("\n");
  assert.match(turned, /finish\.findings "F1": ruleNl quotes/);
  assert.match(turned, /finish\.findings "F1": the verdict before yours was "passed"\. answersNl says/);

  // The finishing round of 1.4.11 rules on it, and passes something on to 1.4.5 in turn.
  const evidence = await cross.passEvidence(CRITERIA.passed, "a-1411");
  const button = cross.observe("a-1411", "crop");
  cross.write(join("verdicts", CRITERIA.passed, "afmaak.json"), { criterion: CRITERIA.passed, outcome: "passed", rule: ruleFor(CRITERIA.passed, "passed"), summaryNl: "Ook de rand van het zoekveld steekt genoeg af.", observations: [cross.seen(evidence), { ...cross.seen([button]), ruling: "otherCriterion" }], findings: [], candidates: [{ id: "XV145-01", ruling: "noIssue", reasonNl: "Gemeten: de rand van het zoekveld is 3,4 op 1.", evidence: [evidence[0]!] }], crossCandidates: [{ criterion: CRITERIA.person, page: "P2", where: "knop Verzenden", evidence: [button], noteNl: "De tekst op de knop Verzenden is een afbeelding van tekst." }], finish: { points: [{ point: 1, settled: true, howNl: "De rand van het zoekveld gemeten op de startpagina.", evidence }], coverageNl: "Gemeten op 2 van de 2 pagina's.", findings: [] } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(cross.dir, CRITERIA.passed, "finish"), []);
  assert.equal((await resolved(CRITERIA.passed)).outcome, "passed");

  // The finishing round of 1.4.5 does not come by itself: the finishing rounds run side by side. 1.4.5 stays open with it until a round has ruled on it,
  // and pending names it under again, so the workflow asks for that round once.
  await tasks();
  assert.ok(!(await cross.task(CRITERIA.person)).finish);
  const done = await instrumentPending(cross.dir);
  assert.equal(done.phase, "done");
  assert.deepEqual(done.again, [CRITERIA.person]);
  assert.match(done.noteNl, /`evaluate`: dat meldt welke punten niet zijn vastgesteld, ook binnen een afgekeurd criterium\./);
  assert.doesNotMatch(done.noteNl, /niets bleef open/, "a criterion that fails can still hold an open point");
  assert.match(done.noteNl, /Een afmaakronde gaf iets door aan 1\.4\.5 waarover nog niemand besliste\. Zet een nieuwe afmaakronde klaar met tasks --again 1\.4\.5 en draai daarna pending\./);
  const passedOn = "veegronde mist: de afmaakronde van 1.4.11 zag op P2 (knop Verzenden) iets dat bij dit criterium hoort, en geen verifieerder of afmaakronde heeft dat beoordeeld (XA1411-01): De tekst op de knop Verzenden is een afbeelding van tekst.";
  assert.deepEqual((await resolved(CRITERIA.person)).missingNl, [PERSON, passedOn]);
  await assert.rejects(tasks([CRITERIA.passed]), /--again: het eindoordeel van 1\.4\.11 staat niet open met een punt "proef werkte niet" of "niet bereikbaar", en niets wat een ander criterium eraan doorgaf, is nog onbeoordeeld/);
  assert.equal((await tasks([CRITERIA.person])).finishers, 2);
  const again = (await cross.task(CRITERIA.person)).finish!;
  assert.deepEqual(again.points, [PERSON, passedOn]);
  assert.deepEqual((JSON.parse(readFileSync(join(cross.dir, again.candidates), "utf8")) as { id: string }[]).map((candidate) => candidate.id), ["XA1411-01"]);
  assert.deepEqual((await instrumentPending(cross.dir)).finishers.map((entry) => entry.criterion), [CRITERIA.person], "the round of 1.4.11 still counts");
  // A plain tasks keeps the round as it was asked for.
  await tasks();
  assert.deepEqual((await cross.task(CRITERIA.person)).finish, again);
});

test("what a verifier or finishing round passes on again, after a round before it of the same criterion did, is passed on once", () => {
  const cross = (where: string): NonNullable<Verdict["crossCandidates"]>[number] => ({ criterion: "1.4.11", page: "P1", where, evidence: [], noteNl: "Een rand die te licht is." });
  const verdict = (passed: string[]): Verdict => ({ criterion: "1.4.5", outcome: "passed", rule: ruleFor("1.4.5", "passed"), summaryNl: "Voldoet.", observations: [], findings: [], crossCandidates: passed.map(cross) });
  const passing = new Map([["1.4.5", { a: verdict(["zoekveld"]), final: verdict(["zoekveld", "knop"]), finish: verdict(["knop", "menu"]) }]]);
  assert.deepEqual(crossCandidates(passing, "1.4.11", ["a", "final", "finish"]).map((candidate) => candidate.id), ["X145-01", "XV145-02", "XA145-02"]);
  assert.deepEqual(crossCandidates(passing, "1.4.11").map((candidate) => candidate.id), ["X145-01"], "the judges' alone, by default");
});

/** An observation that measured one element, as a session writes it: the same element has the same path in every session. */
function measure(run: ReturnType<typeof makeRun>, session: string, command: string, path: string[]): string {
  const id = run.observe(session, command);
  const file = join(run.dir, "observations", session, `${id.slice(session.length + 1)}.json`);
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), target: { path } }));
  return id;
}

// The loop of #302: a region whose name stands only in an aria-label ("Collectie"). 2.4.6 says a name nobody sees is
// no label, so it is for 4.1.2; 4.1.2 says it has a role and a name, so whether that name describes it is for 2.4.6.
const REGION = ["#events > site-collection", "div > div"];
const NAME_ONLY = "Het gebied met de evenementen heet alleen Collectie, en die naam staat alleen in een aria-label.";
const NO_LABEL = "Een naam die niemand ziet, is geen label; of die naam goed genoeg is, hoort bij 4.1.2.";

test("a candidate two criteria pass on to each other closes the loop: it opens neither again, --again refuses it, and the report names it at both", async () => {
  const loop = makeRun(["2.4.6", "4.1.2"]);
  const tasks = (again: string[] = []): ReturnType<typeof instrumentTasks> => instrumentTasks(loop.dir, { ...loop.options, again });
  await tasks();
  await skip(loop.dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await tasks();
  for (const [id, session] of [["2.4.6", "b-246"], ["4.1.2", "b-412"]] as const) {
    loop.write(join("verdicts", id, "oordeel.json"), { criterion: id, outcome: "passed", rule: ruleFor(id, "passed"), summaryNl: "Voldoet op de bekeken pagina's.", observations: [loop.seen(await loop.passEvidence(id, session))], findings: [] } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(loop.dir, id, "judge"), [], `judge ${id}`);
  }
  await tasks();
  // The verifier of 2.4.6 measures the name of the region and passes it on: no visible label, so for 4.1.2.
  const named = measure(loop, "v-246", "name", REGION);
  const attack = await loop.passEvidence("2.4.6", "v-246");
  loop.write(join("verdicts", "2.4.6", "final.json"), { criterion: "2.4.6", outcome: "passed", rule: ruleFor("2.4.6", "passed"), summaryNl: "Ook bij de controle zijn koppen en labels beschrijvend.", observations: [loop.seen(attack), { ...loop.seen([named]), ruling: "otherCriterion" }], findings: [], crossCandidates: [{ criterion: "4.1.2", page: "P1", where: "rij evenementen, div.collection__items[role=region]", evidence: [named], noteNl: NO_LABEL }], verification: { judgeOutcome: "passed", findings: [], attackNl: "Gezocht naar een kop of label dat niet beschrijft; geen gevonden.", attackEvidence: attack } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(loop.dir, "2.4.6", "final"), []);
  const verified = await loop.passEvidence("4.1.2", "v-412");
  loop.write(join("verdicts", "4.1.2", "final.json"), { criterion: "4.1.2", outcome: "passed", rule: ruleFor("4.1.2", "passed"), summaryNl: "Ook bij de controle hebben de onderdelen een naam en een rol.", observations: [loop.seen(verified)], findings: [], verification: { judgeOutcome: "passed", findings: [], attackNl: "Gezocht naar een onderdeel zonder naam of rol; geen gevonden.", attackEvidence: verified } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(loop.dir, "4.1.2", "final"), []);

  // One way only, as since #262: 4.1.2 gets a finishing round for what the verifier of 2.4.6 passed on.
  assert.equal((await tasks()).finishers, 1);
  const finish = (await loop.task("4.1.2")).finish!;
  assert.deepEqual((JSON.parse(readFileSync(join(loop.dir, finish.candidates), "utf8")) as { id: string }[]).map((candidate) => candidate.id), ["XV246-01"]);

  // The finishing round of 4.1.2 measures the same name of the same region, and passes it back: role and name are there.
  const again = measure(loop, "a-412", "name", REGION);
  const evidence = await loop.passEvidence("4.1.2", "a-412");
  const back = "Rol region en naam Collectie zijn er; of die naam de rij beschrijft, hoort bij 2.4.6. In de procedure: \"Of een naam duidelijk genoeg is, hoort bij 2.4.4 en 2.4.6.\"";
  loop.write(join("verdicts", "4.1.2", "afmaak.json"), { criterion: "4.1.2", outcome: "passed", rule: ruleFor("4.1.2", "passed"), summaryNl: "Ook het gebied met de evenementen heeft een rol en een naam.", observations: [loop.seen(evidence), { ...loop.seen([again]), ruling: "otherCriterion" }], findings: [], candidates: [{ id: "XV246-01", ruling: "otherCriterion", criterion: "2.4.6", reasonNl: back, evidence: [again] }], crossCandidates: [{ criterion: "2.4.6", page: "P1", where: "het gebied met de evenementen", evidence: [again], noteNl: NAME_ONLY }], finish: { points: [{ point: 1, settled: true, howNl: "De naam van het gebied gemeten: rol region, naam Collectie.", evidence: [again] }], coverageNl: "Gemeten op 2 van de 2 pagina's.", findings: [] } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(loop.dir, "4.1.2", "finish"), []);

  // The loop is closed: 2.4.6 is not opened again, gets no finishing round, and --again refuses it.
  await tasks();
  assert.ok(!(await loop.task("2.4.6")).finish);
  assert.equal((await instrumentPending(loop.dir)).phase, "done");
  await assert.rejects(tasks(["2.4.6"]), /--again: het eindoordeel van 2\.4\.6 staat niet open/);
  const resolved = async (id: string): Promise<CriterionResult> => {
    const index = await loadInstrumentIndex(loop.dir);
    const gathered = new Map(await Promise.all(index.tasks.map(async (task) => [task.criterion, await gatherVerdicts(loop.dir, task)] as const)));
    const { verdicts, answers, hashes } = gathered.get(id)!;
    const passing = new Map([...gathered].map(([criterion, entry]) => [criterion, entry.verdicts]));
    const { records } = loadObservations(loop.dir);
    return resolveCriterion({ criterion: criterionById(id)!, verdicts, answers, procedure: null, provenance: { dossierSha256: null, verdictSha256: hashes }, unruledNl: unruledCrossPoints(passing, id, [verdicts.final, verdicts.finish], records), loops: crossLoops(passing, id, records).loops }, "SITE");
  };
  const [ours, theirs] = [await resolved("2.4.6"), await resolved("4.1.2")];
  assert.deepEqual([ours.outcome, ours.missingNl, theirs.outcome, theirs.missingNl], ["passed", [], "passed", []]);
  // Recorded at both, with what each said.
  assert.deepEqual(ours.crossLoops, [{ with: "4.1.2", page: "P1", where: "het gebied met de evenementen", reasons: [{ criterion: "4.1.2", noteNl: NAME_ONLY }, { criterion: "2.4.6", noteNl: NO_LABEL }] }]);
  assert.equal(theirs.crossLoops?.[0]?.with, "2.4.6");
  const evaluation = { ...exampleEvaluation(), criteria: [ours, theirs] } as Evaluation;
  const briefs = deriveReport(evaluation).briefs;
  assert.match(briefs["2.4.6"]!.loopsNl[0]!, /^Op P1 \(het gebied met de evenementen\): 4\.1\.2 en 2\.4\.6 gaven het elk aan het andere door\. 4\.1\.2: Het gebied/);
  assert.equal(briefs["4.1.2"]!.loopsNl.length, 1);
  assert.match(renderMarkdown(evaluation), /Door twee criteria bekeken, hoort bij geen van beide:/);
});

test("two finishing rounds that pass something on to each other each get it once, and neither undoes the verdict of the other", async () => {
  const pair = makeRun(["2.4.6", "4.1.2"]);
  const ids = ["2.4.6", "4.1.2"] as const;
  const other = { "2.4.6": "4.1.2", "4.1.2": "2.4.6" } as const;
  const tasks = (again: string[] = []): ReturnType<typeof instrumentTasks> => instrumentTasks(pair.dir, { ...pair.options, again });
  const candidatesOf = async (id: string): Promise<string[]> => (JSON.parse(readFileSync(join(pair.dir, (await pair.task(id)).finish!.candidates), "utf8")) as { id: string }[]).map((candidate) => candidate.id);
  const passOn = (from: (typeof ids)[number], session: string, where: string): Pick<Verdict, "observations" | "crossCandidates"> => {
    const look = pair.observe(session, "look");
    return { observations: [{ ...pair.seen([look]), ruling: "otherCriterion" }], crossCandidates: [{ criterion: other[from], page: "P1", where, evidence: [look], noteNl: `Dit hoort bij criterium ${other[from]}.` }] };
  };
  await tasks();
  await skip(pair.dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await tasks();
  for (const id of ids) {
    pair.write(join("verdicts", id, "oordeel.json"), { criterion: id, outcome: "passed", rule: ruleFor(id, "passed"), summaryNl: "Voldoet op de bekeken pagina's.", observations: [pair.seen(await pair.passEvidence(id, `b-${pair.digits(id)}`))], findings: [] } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(pair.dir, id, "judge"), []);
  }
  await tasks();
  for (const id of ids) {
    const session = `v-${pair.digits(id)}`;
    const attack = await pair.passEvidence(id, session);
    const passed = passOn(id, session, `de film, volgens de controle van ${id}`);
    pair.write(join("verdicts", id, "final.json"), { criterion: id, outcome: "passed", rule: ruleFor(id, "passed"), summaryNl: "Ook bij de controle voldoet het.", observations: [pair.seen(attack), ...passed.observations], findings: [], crossCandidates: passed.crossCandidates!, verification: { judgeOutcome: "passed", findings: [], attackNl: "Gezocht naar een onderdeel dat niet voldoet; geen gevonden.", attackEvidence: attack } } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(pair.dir, id, "final"), []);
  }
  const finish = async (id: (typeof ids)[number]): Promise<void> => {
    const part = (await pair.task(id)).finish!;
    const evidence = await pair.passEvidence(id, part.session);
    const passed = passOn(id, part.session, `de film, volgens de afmaakronde van ${id}`);
    pair.write(part.output, {
      criterion: id, outcome: "passed", rule: ruleFor(id, "passed"), summaryNl: "Ook de film voldoet.", observations: [pair.seen(evidence), ...passed.observations], findings: [], crossCandidates: passed.crossCandidates!,
      candidates: (await candidatesOf(id)).map((candidate) => ({ id: candidate, ruling: "noIssue" as const, reasonNl: "De film heeft wat dit criterium vraagt.", evidence })),
      finish: { points: part.points.map((_point, position) => ({ point: position + 1, settled: true, howNl: "De film zelf bekeken en gemeten.", evidence })), coverageNl: "Gemeten op 2 van de 2 pagina's.", findings: [] },
    } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(pair.dir, id, "finish"), [], `finish ${id}`);
  };
  assert.equal((await tasks()).finishers, 2);
  for (const id of ids) await finish(id);
  await tasks();
  assert.deepEqual((await instrumentPending(pair.dir)).again, [...ids]);

  // Both rounds are asked for at once: each gets the candidate its points name, also though the verdict it comes from is set aside.
  await tasks([...ids]);
  assert.deepEqual([await candidatesOf("2.4.6"), await candidatesOf("4.1.2")], [["XV412-01", "XA412-01"], ["XV246-01", "XA246-01"]]);
  const asked = (await pair.task("4.1.2")).finish!;
  const text = readFileSync(join(pair.dir, asked.prompt), "utf8");
  assert.ok(text.includes("Sindsdien gaf een ander criterium nog iets door") && !text.includes("niet bereikbaar was of een instrument niet werkte. Open dat deel"));

  // The verdict of one changes nothing about the task of the other, and the other way round (seen on a run of five rounds in forty minutes).
  await finish("2.4.6");
  await tasks();
  assert.deepEqual((await pair.task("4.1.2")).finish, asked);
  assert.deepEqual((await instrumentPending(pair.dir)).finishers.map((entry) => entry.criterion), ["4.1.2"]);
  await finish("4.1.2");
  await tasks();
  const done = await instrumentPending(pair.dir);
  assert.deepEqual([done.phase, done.again], ["done", undefined], "what a round passes on again keeps its identifier, so it is ruled on");
  for (const id of ids) assert.deepEqual(await checkInstrumentVerdict(pair.dir, id, "finish"), [], `still holds ${id}`);
});

test("the same measurement in other words is passed on once, one element more is new, and a new candidate never gets a used identifier", () => {
  const cross = (where: string, evidence: string[]): NonNullable<Verdict["crossCandidates"]>[number] => ({ criterion: "1.2.2", page: "P1", where, evidence, noteNl: "Een video met geluid." });
  const verdict = (crossCandidates: Verdict["crossCandidates"]): Verdict => ({ criterion: "1.2.1", outcome: "passed", rule: ruleFor("1.2.1", "passed"), summaryNl: "Voldoet.", observations: [], findings: [], crossCandidates: crossCandidates! });
  const media = (path: string): { command: string; target: { path: string[] }; page: { url: string } } => ({ command: "media", target: { path: [path] }, page: { url: HOME } });
  const records = new Map([["v-121-0001", media("#own")], ["a-121-0001", media("#own")], ["a-121-0002", media("#frame")], ["a-121-2-0001", media("#own")]]);
  const idsOf = (rounds: Parameters<typeof crossCandidates>[0] extends Map<string, infer Rounds> ? Rounds : never): string[] => crossCandidates(new Map([["1.2.1", rounds]]), "1.2.2", ["a", "final", "finish"], records).map((candidate) => candidate.id);
  const final = verdict([cross("eigen video", ["v-121-0001"])]);
  assert.deepEqual(idsOf({ final, finish: verdict([cross("de video van de vergadering", ["a-121-0001"])]) }), ["XV121-01"]);
  assert.deepEqual(idsOf({ final, finish: verdict([cross("beide video's", ["a-121-0001", "a-121-0002"])]) }), ["XV121-01", "XA121-01"]);
  // In a round that ran again: the first entry is the old one in other words, the second is new.
  const earlierFinish = [verdict([cross("een knop", []), cross("de video", ["a-121-0001"])])];
  assert.deepEqual(idsOf({ earlierFinish, finish: verdict([cross("eigen opname", ["a-121-2-0001"]), cross("een kaart", [])]) }), ["XA121-02", "XA121-04"]);
});

test("a loop is the same candidate: the same property measured on the same element; another element or another measurement on the same page is no loop", () => {
  const records = new Map([
    ["v-246-0001", { command: "name", target: { path: REGION }, page: { url: HOME } }],
    ["a-412-0001", { command: "name", target: { path: REGION }, page: { url: HOME } }],
    ["a-412-0002", { command: "name", target: { path: ["#page-footer", "nav"] }, page: { url: HOME } }],
    ["a-412-0003", { command: "contrast", target: { path: REGION }, page: { url: HOME } }],
    ["a-412-0004", { command: "look", target: { path: REGION }, page: { url: HOME } }],
    ["v-246-0002", { command: "look", target: null, page: { url: HOME } }],
    ["a-412-0005", { command: "look", target: null, page: { url: HOME } }],
  ]);
  type Cross = NonNullable<Verdict["crossCandidates"]>[number];
  const cross = (criterion: string, evidence: string[], where = "rij evenementen", extra: Partial<Cross> = {}): Cross => ({ criterion, page: "P1", where, evidence, noteNl: NAME_ONLY, ...extra });
  const verdict = (criterion: string, passed: Cross[]): Verdict => ({ criterion, outcome: "passed", rule: ruleFor(criterion, "passed"), summaryNl: "Voldoet.", observations: [], findings: [], crossCandidates: passed });
  const passing = (back: Cross[], from: Cross[] = [cross("4.1.2", ["v-246-0001"])]) => new Map([["2.4.6", { final: verdict("2.4.6", from) }], ["4.1.2", { finish: verdict("4.1.2", back) }]]);
  const open = (back: Cross[], criterion = "2.4.6"): string[] => unruledCrossPoints(passing(back), criterion, [null, null], records);
  // The same name of the same region: the loop closes at both.
  assert.deepEqual([open([cross("2.4.6", ["a-412-0001"])]), open([cross("2.4.6", ["a-412-0001"])], "4.1.2")], [[], []]);
  // The footer navigation on the same page is another candidate; so is the contrast of the same region, and a look at it.
  for (const evidence of [["a-412-0002"], ["a-412-0003"], ["a-412-0004"]]) {
    assert.equal(open([cross("2.4.6", evidence)]).length, 1, `${evidence[0]} is no loop`);
    assert.equal(open([cross("2.4.6", evidence)], "4.1.2").length, 1, `${evidence[0]} leaves 4.1.2 open too`);
    assert.deepEqual(crossLoops(passing([cross("2.4.6", evidence)]), "2.4.6", records).loops, []);
  }
  // Without a measurement of an element on either side, only the same page and the same words for the place make it the same.
  const looks = (where: string) => passing([cross("2.4.6", ["a-412-0005"], where)], [cross("4.1.2", ["v-246-0002"])]);
  assert.equal(crossLoops(looks("Rij  Evenementen"), "2.4.6", records).loops.length, 1);
  assert.equal(crossLoops(looks("rij projecten"), "2.4.6", records).loops.length, 0);
  // A round that could not decide makes it a question for a person, at its own criterion.
  const undecided = crossLoops(passing([cross("2.4.6", ["a-412-0001"], "rij evenementen", { undecidedNl: "De naam kan ook als label bedoeld zijn; dat beslist geen instrument." })]), "2.4.6", records).loops;
  assert.deepEqual(undecided[0]!.undecided, ["4.1.2"]);
  const result = resolveCriterion({ criterion: criterionById("2.4.6")!, verdicts: { a: null, final: verdict("2.4.6", []) }, procedure: null, provenance: { dossierSha256: null, verdictSha256: {} }, loops: undecided }, "SITE");
  const evaluation = { ...exampleEvaluation(), criteria: [result] } as Evaluation;
  assert.match(deriveReport(evaluation).briefs["2.4.6"]!.loopsNl[0]!, /De ronde van 4\.1\.2 kon niet beslissen of het er toch bij hoort; dat beslist een mens\.$/);
});

test("a criterion that failed only on an old document gets a finishing round for the rest, which leaves that document out (#964)", async () => {
  const small = makeRun([CRITERIA.passed]);
  small.options.buildDossier = () => ({ legend: { P1: {}, P2: {}, D01: {} }, evidence: { contrast: {} } });
  small.write("sample.json", { items: [{ url: HOME }, { url: CONTACT }], documents: [{ label: "D01", url: "https://site.test/oud.pdf", kind: "pdf", slug: "oud", reason: "", linkedFrom: [], bytes: null, lastModified: "2004-05-13T10:00:00.000Z" }] });
  await instrumentTasks(small.dir, small.options);
  await skip(small.dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(small.dir, small.options);
  const id = CRITERIA.passed;
  const onOld = (evidence: string[]): Verdict["findings"][number] => ({ ...finding(evidence), locations: [{ page: "D01", where: "pagina 1", wholePage: true }], pagesAffected: "gemeten op D01" });
  const failing = (evidence: string[]): Verdict => ({ criterion: id, outcome: "failed", rule: ruleFor(id, "failed"), summaryNl: "Een grafiek in het oude jaarverslag steekt te weinig af.", observations: [small.seen(evidence, "finding", "F1")], findings: [onOld(evidence)] });
  readDossierInFull(small.dir, "b-1411", id);
  small.write(join("verdicts", id, "oordeel.json"), failing([small.observe("b-1411", "look"), small.observe("b-1411", "contrast")]));
  assert.deepEqual(await checkInstrumentVerdict(small.dir, id, "judge"), []);
  await instrumentTasks(small.dir, small.options);
  readDossierInFull(small.dir, "v-1411", id);
  const seenAgain = [small.observe("v-1411", "look"), small.observe("v-1411", "contrast")];
  small.write(join("verdicts", id, "final.json"), { ...failing(seenAgain), verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: true, evidence: seenAgain }] } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(small.dir, id, "final"), []);

  assert.equal((await instrumentPending(small.dir)).phase, "finishers");
  assert.equal((await instrumentTasks(small.dir, small.options)).finishers, 1);
  const task = (await loadInstrumentIndex(small.dir)).tasks[0]!;
  assert.match(task.finish!.points[0]!, /het oordeel rust alleen op D01, .* Beoordeel het criterium zonder D01/);
  // The same finding again is no answer to that question.
  const session = task.finish!.session;
  const first = small.observe(session, "contrast");
  small.observe(session, "open");
  const again = small.observe(session, "contrast");
  const points = [{ point: 1, settled: true, howNl: "Beide pagina's zijn breed en smal bekeken en gemeten.", evidence: [first] }];
  const coverageNl = "Gemeten op 2 van de 2 pagina's, breed en op 320 pixels.";
  small.write(join("verdicts", id, "afmaak.json"), { ...failing([first, again]), finish: { points, coverageNl, findings: [{ key: "F1", first: [first], repeated: [again] }] } } satisfies Verdict);
  assert.match((await checkInstrumentVerdict(small.dir, id, "finish")).join("\n"), /findings\[0\]: it lies only on a document under the exemption/);
  const evidence = await small.passEvidence(id, session);
  small.write(join("verdicts", id, "afmaak.json"), { criterion: id, outcome: "passed", rule: ruleFor(id, "passed"), summaryNl: "Randen en pictogrammen steken genoeg af op de pagina's.", observations: [small.seen(evidence)], findings: [], finish: { points: [{ ...points[0]!, evidence }], coverageNl, findings: [] } } satisfies Verdict);
  assert.deepEqual(await checkInstrumentVerdict(small.dir, id, "finish"), []);
  assert.equal((await instrumentPending(small.dir)).phase, "done");
});

test("a verifier that turns an approval around on another reading of the same picture brings a third reader, who enlarges it and decides", async () => {
  const id = CRITERIA.passed;
  const make = async () => {
    const small = makeRun([id]);
    await instrumentTasks(small.dir, small.options);
    await skip(small.dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
    await instrumentTasks(small.dir, small.options);
    /** A picture of one element, as `crop` records it; with `at` a piece of it, enlarged. */
    const crop = (session: string, path: string, at?: object): string => {
      const ref = small.observe(session, "crop");
      const file = join("observations", session, `${ref.slice(-4)}.json`);
      const record = JSON.parse(readFileSync(join(small.dir, file), "utf8")) as Record<string, unknown>;
      small.write(file, { ...record, target: { path: [path] }, page: { url: HOME, scheme: "light", viewport: { width: 1280 }, domSha256: "abc" }, result: at ? { at } : {} });
      return ref;
    };
    small.write(join("verdicts", id, "oordeel.json"), { criterion: id, outcome: "passed", rule: ruleFor(id, "passed"), summaryNl: "Het pictogram klopt.", observations: [small.seen([...(await small.passEvidence(id, "b-1411")), crop("b-1411", "#bord")])], findings: [] } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(small.dir, id, "judge"), []);
    await instrumentTasks(small.dir, small.options);
    const procedure = readFileSync(join(small.dir, (await small.task(id)).verify!.prompt), "utf8");
    const quote = procedure.slice(procedure.indexOf("## Wat het criterium vraagt")).split("\n").find((line) => line.length > 80 && !line.startsWith("#"))!.slice(0, 60);
    /** The verdict of the verifier: a finding on what it saw at `path`, first with `command`. */
    const turnAround = async (path: string, measured = false): Promise<void> => {
      const evidence = await small.passEvidence(id, "v-1411");
      const first = measured ? evidence.at(-1)! : crop("v-1411", path);
      small.observe("v-1411", "open");
      const again = crop("v-1411", path, { x: 0, y: 0, width: 10, height: 10 });
      small.write(join("verdicts", id, "final.json"), {
        criterion: id, outcome: "failed", rule: ruleFor(id, "failed"), summaryNl: "Het bord toont iets anders.", observations: [small.seen([first], "finding", "V1")],
        findings: [{ ...finding([first, again]), key: "V1", locations: [{ page: "P1", where: "bord", wholePage: true }], pagesAffected: "gemeten op P1" }],
        verification: { judgeOutcome: "passed", findings: [], attackNl: "De uitsnede van het bord opnieuw bekeken op de startpagina.", attackEvidence: [first], added: [{ key: "V1", first: [first], repeated: [again], ruleNl: `De procedure zegt "${quote}", en dat geldt hier.`, answersNl: "De beoordelaar zag op deze plek geen gebrek; mijn uitsnede laat het wel zien." }] },
      } satisfies Verdict);
      assert.deepEqual(await checkInstrumentVerdict(small.dir, id, "final"), []);
    };
    return { small, crop, turnAround };
  };

  // Another element, or a measurement: the verifier saw something the judge had not looked at, and its verdict stands.
  for (const [path, measured] of [["#ander-bord", false], ["#bord", true]] as const) {
    const { small, turnAround } = await make();
    await turnAround(path, measured);
    assert.equal((await instrumentTasks(small.dir, small.options)).finishers, 0, path);
    assert.equal((await instrumentPending(small.dir)).phase, "done");
  }

  const { small, crop, turnAround } = await make();
  await turnAround("#bord");
  assert.equal((await instrumentPending(small.dir)).phase, "finishers");
  assert.equal((await instrumentTasks(small.dir, small.options)).finishers, 1);
  const finish = (await small.task(id)).finish!;
  assert.deepEqual(finish.points, ["Twee agents zagen in hetzelfde beeld iets anders: het element `#bord` op P1. Wat toont dat beeld, en wat betekent dat voor dit criterium?"], "the place, and not what either of them saw");
  const prompt = readFileSync(join(small.dir, finish.prompt), "utf8");
  assert.match(prompt, /Kijk eerst zelf en lees pas daarna wat zij schreven/);
  assert.doesNotMatch(prompt, /heeft toch geen oordeel/);

  // The third reader has to enlarge the picture; then its verdict counts.
  const evidence = await small.passEvidence(id, finish.session);
  const passes = (look: string): Verdict => ({ criterion: id, outcome: "passed", rule: ruleFor(id, "passed"), summaryNl: "Vergroot bekeken klopt het pictogram.", observations: [small.seen([...evidence, look])], findings: [], finish: { points: [{ point: 1, settled: true, howNl: "Het bord vergroot bekeken op de startpagina: het pictogram klopt.", evidence: [look] }], coverageNl: "Gemeten op 1 van de 1 paginatypen, met het bord vergroot.", findings: [] } });
  small.write(finish.output, passes(crop(finish.session, "#bord")));
  assert.match((await checkInstrumentVerdict(small.dir, id, "finish")).join("\n"), /two agents read this picture differently\. Enlarge the piece/);
  small.write(finish.output, passes(crop(finish.session, "#bord", { x: 0, y: 0, width: 10, height: 10 })));
  assert.deepEqual(await checkInstrumentVerdict(small.dir, id, "finish"), []);
  assert.equal((await instrumentPending(small.dir)).phase, "done");
  const gathered = await gatherVerdicts(small.dir, await small.task(id));
  const result = resolveCriterion({ criterion: criterionById(id)!, verdicts: gathered.verdicts, answers: gathered.answers, procedure: null, provenance: { dossierSha256: null, verdictSha256: gathered.hashes } }, "SITE");
  assert.deepEqual([result.outcome, result.findings.length, result.established?.by], ["passed", 0, "finishing"]);
  assert.match(result.established!.noteNl, /zagen in hetzelfde beeld iets anders, en een derde beoordelaar heeft het vergroot bekeken/);
});
