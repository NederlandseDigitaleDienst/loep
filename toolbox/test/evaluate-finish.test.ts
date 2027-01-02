import assert from "node:assert/strict";
import { readDossierInFull } from "./fixtures/dossier-reads.ts";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AGENTS_LOG } from "../src/lib/judged-on.ts";
import { startFixture, type FixtureServer } from "../fixtures/serve.ts";
import { answerDocument } from "../src/commands/answer.ts";
import { collect } from "../src/commands/collect.ts";
import { contrast } from "../src/commands/contrast.ts";
import { evaluate } from "../src/commands/evaluate.ts";
import { exploreContext } from "../src/commands/explore.ts";
import { gaps } from "../src/commands/gaps.ts";
import { checkInstrumentVerdict, instrumentPending, instrumentTasks, loadInstrumentIndex, skip, type InstrumentTask } from "../src/commands/instrument-tasks.ts";
import { inventory } from "../src/commands/inventory.ts";
import { render } from "../src/commands/render.ts";
import { sample, type Sample } from "../src/commands/sample.ts";
import { states } from "../src/commands/states.ts";
import { readJson, sha256File, writeJson } from "../src/lib/canonical.ts";
import { emptyFacts } from "../src/lib/documents.ts";
import type { Evaluation } from "../src/lib/evaluation.ts";
import type { Manifest } from "../src/lib/manifest.ts";
import type { Verdict } from "../src/lib/verdict.ts";
import { noTerminal, saysYes } from "./fixtures/terminal.ts";
import { tempDir } from "./temp-dir.ts";
import { ruleFor } from "./rule-for.ts";

// The whole command `evaluate` on a run that went through all four phases: the sweep on the
// local test site, and then the verdicts of a judge, a verifier and a finishing round as agents
// would have written them. Four criteria, each ending another way.
const CRITERIA = { finishedPass: "1.3.4", finishedFail: "1.4.4", person: "1.4.5", verified: "1.4.11" };
const SWEEP = "veegronde mist: het geopende menu is vooraf niet op het smalle scherm gemeten op de tweede pagina.";
const BUDGET = "budget op: de vergrote weergave is op een van de twee pagina's bekeken; de tweede pagina is niet bekeken.";
const PERSON = "mens nodig: of de tekst in het logo ook als tekst wordt voorgelezen, is met een schermlezer na te gaan op de eerste pagina.";

const OLD_PDF = "https://site.test/jaarverslag-2003.pdf";

let fixture: FixtureServer;
let scratch: string;
let run: string;
let home: string;

before(async () => {
  scratch = tempDir("loep-evaluate-");
  fixture = await startFixture({ ports: { defect: 0, clean: 0, thirdParty: 0 }, logFile: join(scratch, "server.log") });
  run = join(scratch, "run");
});

after(async () => {
  await fixture.close();
  rmSync(scratch, { recursive: true, force: true });
});

const write = (path: string, value: unknown): void => {
  mkdirSync(join(run, path, ".."), { recursive: true });
  writeFileSync(join(run, path), JSON.stringify(value));
};
let made = 0;
/** A recorded observation, as a session writes it. */
const observe = (session: string, command: string, url = home): string => {
  const id = `${session}-${String(++made).padStart(4, "0")}`;
  write(join("observations", session, `${String(made).padStart(4, "0")}.json`), { id, command, error: null, state: { id: "s1", start: { url }, steps: [] }, target: null, page: { url }, result: {} });
  return id;
};
/** The session file of an agent; `extensions` is how often it added to its own budget. */
const sessionFile = (session: string, extensions = 0): void =>
  write(join("observations", session, "session.json"), {
    session,
    startedAt: "2026-01-01T10:00:00.000Z",
    stoppedAt: "2026-01-01T10:20:00.000Z",
    commands: 40,
    limits: { maxCommands: 80 + 40 * extensions, maxMinutes: 30 + 15 * extensions, maxSessions: 4 },
    ...(extensions > 0 ? { extensions: Array.from({ length: extensions }, () => ({ at: "2026-01-01T10:10:00.000Z", reasonNl: "De tweede pagina is nog niet vergroot bekeken.", commands: 40, minutes: 15, usedCommands: 70, usedMinutes: 9 })) } : {}),
  });
/** The ruling on the one document of the sample, under a criterion that takes documents into account. */
const onDocument = (id: string, session: string): Pick<Verdict, "documentRulings"> => {
  if (id !== CRITERIA.person && id !== CRITERIA.verified) return {};
  const look = `${session}-${String(++made).padStart(4, "0")}`;
  write(join("observations", session, `${look.slice(-4)}.json`), { id: look, command: "document", args: ["D01"], error: null, state: null, target: null, page: null, result: {} });
  return { documentRulings: [{ document: "D01", ruling: "noIssue", reasonNl: "Een pagina met tekst en zonder afbeeldingen.", evidence: [look] }] };
};
const digits = (id: string): string => id.replaceAll(".", "");
const task = async (id: string): Promise<InstrumentTask> => (await loadInstrumentIndex(run)).tasks.find((entry) => entry.criterion === id)!;
const seen = (evidence: string[], ruling: "noIssue" | "open" | "finding" = "noIssue", finding?: string): Verdict["observations"][number] => ({ checkedNl: "De pagina's van de steekproef", howNl: "Bekeken en gemeten in de sessie", observedNl: "Wat er op de pagina staat, zoals gemeten", evidence, ruling, ...(finding ? { finding } : {}) });
const passEvidence = async (id: string, session: string): Promise<string[]> => (readDossierInFull(run, session, id), [observe(session, "look"), ...(await task(id)).passCommands.map((command) => observe(session, command))]);
const valid = async (id: string, round: "judge" | "final" | "finish"): Promise<void> => assert.deepEqual(await checkInstrumentVerdict(run, id, round), [], `${id} ${round}`);

test("evaluate on a run with a finishing round: its verdict is the outcome, what asks a person stays open, and the extensions are counted", { timeout: 600_000 }, async (t) => {
  // The sweep, on two pages of the local test site.
  const origin = fixture.origins.clean;
  home = `${origin}/sitemap.html`;
  await inventory({ baseUrl: `${origin}/`, out: run, maxPages: 5, fixedUrls: [home, `${origin}/openingstijden.html`] });
  const context = exploreContext(await readJson(join(run, "inventory.json")));
  writeFileSync(join(run, "site.json"), JSON.stringify({ version: 1, baseUrl: context.baseUrl, descriptionNl: "Twee pagina's van een gemeentesite.", pageTypes: context.proposedPageTypes.map((type, index) => ({ ...type, descriptionNl: `Paginatype ${index + 1}` })), blockers: [], components: [], processes: [], frames: context.frames.map((frame) => ({ address: frame.address, class: "no-content", descriptionNl: "Leeg venster", reasonNl: "Toont de bezoeker niets." })), notesNl: [] }, null, 2));
  await writeJson(join(run, "site-check.json"), { ok: true, siteSha256: await sha256File(join(run, "site.json")), checkedAt: new Date().toISOString(), problems: [], replays: [], unusedRecipes: [] });
  await sample(run, "seed");
  // One pdf from 2004 in the sample: under the exemption for old office files (#964).
  const drawn = await readJson<Sample>(join(run, "sample.json"));
  await writeJson(join(run, "sample.json"), {
    ...drawn,
    documents: [{ label: "D01", url: OLD_PDF, kind: "pdf", slug: "jaarverslag-2003", reason: "alle documenten", linkedFrom: [], bytes: 1000, lastModified: "2004-05-13T10:00:00.000Z" }],
    documentPopulation: { onSite: 1, byKind: { pdf: 1 }, elsewhere: 0, notChosen: 0, notChosenByKind: {} },
  });
  write(join("documents", "jaarverslag-2003", "facts.json"), { ...emptyFacts("D01", OLD_PDF, "pdf", "read", null), title: "Jaarverslag 2003", pages: 1 });
  await collect({ run });
  // The other two stages of the sweep: without them `tasks` refuses a judgment (#765).
  await contrast(run, { atOnce: 2 });
  await states(run, { atOnce: 2 });

  // Walks: given up on. Judges and verifiers: three criteria stay open, one passes.
  const only = Object.values(CRITERIA);
  const written = await instrumentTasks(run, { only });
  for (const walk of (await loadInstrumentIndex(run)).walks) await skip(run, { pageType: walk.pageType }, "Voor deze test is geen rondgang nodig.");
  assert.equal(written.judges, 4);
  // The budget in the index is the computed one: 1.4.4 and 1.4.5 each had a judge at its limit in an earlier run and get half more than the floor. The one document adds a command.
  assert.deepEqual([(await task(CRITERIA.finishedFail)).judge.maxCommands, (await task(CRITERIA.person)).judge.maxCommands], [120, 121]);
  assert.equal((await task(CRITERIA.finishedPass)).judge.maxCommands, 80);

  const open: Record<string, string[]> = { [CRITERIA.finishedPass]: [SWEEP], [CRITERIA.finishedFail]: [BUDGET], [CRITERIA.person]: [PERSON] };
  for (const [id, points] of Object.entries(open)) {
    const session = `b-${digits(id)}`;
    // A point about the budget or about a gap in the sweep is accepted from a judge that extended twice.
    sessionFile(session, points.includes(BUDGET) || points.includes(SWEEP) ? 2 : 0);
    write(join("verdicts", id, "oordeel.json"), { criterion: id, outcome: "cantTell", rule: ruleFor(id, "cantTell"), summaryNl: "Er is geen afwijking gezien, maar niet alles is vastgesteld.", observations: [seen([observe(session, "look")], "open")], findings: [], missingNl: points, ...onDocument(id, session) } satisfies Verdict);
    await valid(id, "judge");
  }
  sessionFile(`b-${digits(CRITERIA.verified)}`);
  write(join("verdicts", CRITERIA.verified, "oordeel.json"), { criterion: CRITERIA.verified, outcome: "passed", rule: ruleFor(CRITERIA.verified, "passed"), summaryNl: "Randen en pictogrammen steken genoeg af op de bekeken pagina's.", observations: [seen(await passEvidence(CRITERIA.verified, `b-${digits(CRITERIA.verified)}`))], findings: [], ...onDocument(CRITERIA.verified, `b-${digits(CRITERIA.verified)}`) } satisfies Verdict);
  await valid(CRITERIA.verified, "judge");

  assert.equal((await instrumentTasks(run, { only })).verifiers, 4);
  for (const [id, points] of Object.entries(open)) {
    const session = `v-${digits(id)}`;
    sessionFile(session, points.includes(BUDGET) ? 2 : 0);
    const look = observe(session, "look");
    write(join("verdicts", id, "final.json"), { criterion: id, outcome: "cantTell", rule: ruleFor(id, "cantTell"), summaryNl: "Ook bij de controle is niet alles vastgesteld.", observations: [seen([look], "open")], findings: [], missingNl: points, ...onDocument(id, session), verification: { judgeOutcome: "cantTell", findings: [], attackNl: "Geprobeerd het open punt te beslechten met een tweede blik op de eerste pagina.", attackEvidence: [look] } } satisfies Verdict);
    await valid(id, "final");
  }
  sessionFile(`v-${digits(CRITERIA.verified)}`);
  const attack = await passEvidence(CRITERIA.verified, `v-${digits(CRITERIA.verified)}`);
  write(join("verdicts", CRITERIA.verified, "final.json"), { criterion: CRITERIA.verified, outcome: "passed", rule: ruleFor(CRITERIA.verified, "passed"), summaryNl: "Ook bij de controle steken randen en pictogrammen genoeg af.", observations: [seen(attack)], findings: [], ...onDocument(CRITERIA.verified, `v-${digits(CRITERIA.verified)}`), verification: { judgeOutcome: "passed", findings: [], attackNl: "Gezocht naar een rand die te licht is op de tweede pagina; geen gevonden.", attackEvidence: attack } } satisfies Verdict);
  await valid(CRITERIA.verified, "final");

  // The finishing round: for the two criteria the evaluation itself left open, not for the one that asks a person.
  assert.equal((await instrumentTasks(run, { only })).finishers, 2);
  assert.deepEqual((await instrumentPending(run)).finishers.map((entry) => entry.criterion), [CRITERIA.finishedPass, CRITERIA.finishedFail]);
  // The round of 1.4.4 follows its judge: half more than the floor of 280 commands and 105 minutes.
  assert.deepEqual([(await task(CRITERIA.finishedPass)).finish!.maxCommands, (await task(CRITERIA.finishedFail)).finish!.maxCommands, (await task(CRITERIA.finishedFail)).finish!.maxMinutes], [280, 420, 158]);

  const passSession = `a-${digits(CRITERIA.finishedPass)}`;
  sessionFile(passSession, 1);
  const evidence = await passEvidence(CRITERIA.finishedPass, passSession);
  write(join("verdicts", CRITERIA.finishedPass, "afmaak.json"), { criterion: CRITERIA.finishedPass, outcome: "passed", rule: ruleFor(CRITERIA.finishedPass, "passed"), summaryNl: "Het geopende menu werkt staand en liggend op beide pagina's.", observations: [seen(evidence)], findings: [], finish: { points: [{ point: 1, settled: true, howNl: "Het menu is op beide pagina's geopend op 320 pixels en bekeken.", evidence }], coverageNl: "Gemeten op 2 van de 2 pagina's, breed en op 320 pixels, met het menu open.", findings: [] } } satisfies Verdict);
  await valid(CRITERIA.finishedPass, "finish");

  const failSession = `a-${digits(CRITERIA.finishedFail)}`;
  // The label of the second page, as the legend of the dossier has it.
  const second = Object.keys((await readJson<{ legend: Record<string, unknown> }>(join(run, (await task(CRITERIA.finishedFail)).dossier))).legend).filter((label) => label.startsWith("P"))[1]!;
  sessionFile(failSession);
  const first = observe(failSession, "zoom");
  observe(failSession, "open");
  const again = observe(failSession, "zoom");
  const inDocument = observe(failSession, "zoom", OLD_PDF);
  observe(failSession, "open");
  const inDocumentAgain = observe(failSession, "zoom", OLD_PDF);
  // Seen first, so it stands before the finding that counts.
  const oldFinding = { key: "F0", titleNl: "Tekst in de scan is niet te vergroten", observedNl: "De titelpagina van het jaarverslag is een scan zonder tekst.", impactNl: "Slechtzienden kunnen de letters niet scherp vergroten.", fixNl: "Vervang de scan door een pagina met echte tekst en meet opnieuw op 320 pixels en op een tussenbreedte.", severity: "midden" as const, owner: "content" as const, component: null, locations: [{ page: "D01", where: "pagina 1", wholePage: true }], pagesAffected: "gemeten op D01", evidence: [inDocument, inDocumentAgain] };
  const ruleNl = "De procedure zegt \u201ewordt tekst afgekapt of bedekt zonder dat de gebruiker de rest kan bereiken\u201d, en de rest is hier niet te bereiken.";
  write(join("verdicts", CRITERIA.finishedFail, "afmaak.json"), {
    criterion: CRITERIA.finishedFail,
    outcome: "failed",
    rule: "R1",
    summaryNl: "Op de tweede pagina valt tekst weg bij 200% vergroting.",
    observations: [seen([inDocument], "finding", "F0"), seen([first], "finding", "F1")],
    findings: [oldFinding, { key: "F1", titleNl: "Tekst valt weg bij vergroten", observedNl: "Bij 200% vergroting valt de laatste regel van de inleiding buiten beeld.", impactNl: "Slechtzienden missen een deel van de tekst.", fixNl: "Laat de tekst meegroeien met het venster en meet opnieuw op 320 pixels en op een tussenbreedte.", severity: "hoog", owner: "techniek", component: null, locations: [{ page: second, where: "inleiding", wholePage: true }], pagesAffected: `gemeten op ${second}`, evidence: [first, again] }],
    // The defect settles the outcome; what asks a person is still open within it.
    missingNl: [PERSON],
    finish: { points: [{ point: 1, settled: true, howNl: "De tweede pagina is op 200% bekeken en gemeten.", evidence: [first] }], coverageNl: "Gemeten op 2 van de 2 pagina's op 200% vergroting.", findings: [{ key: "F0", first: [inDocument], repeated: [inDocumentAgain], ruleNl }, { key: "F1", first: [first], repeated: [again], ruleNl }] },
  } satisfies Verdict);
  await valid(CRITERIA.finishedFail, "finish");
  assert.equal((await instrumentPending(run)).phase, "done");

  // The whole command.
  const lines = t.mock.method(process.stderr, "write", () => true);
  const evaluation = await evaluate({ run, name: "Berkenveen", organisation: "Gemeente Berkenveen", model: "voorbeeld-model-1" });
  // No session process wrote these observations: the evaluation says that nobody can tell who did (#178).
  assert.ok(evaluation.limitationsNl.some((limit) => /^Van \d+ waarnemingen is niet na te gaan of het sessieproces van loep ze schreef/.test(limit)));
  const said = lines.mock.calls.map((call) => String(call.arguments[0])).join("");
  lines.mock.restore();
  assert.match(said, /^open binnen een afgekeurd criterium: 1 punt bij 1\.4\.4 \(1 keer "mens nodig"\)\./m, "a point left open in a failed criterion is said, not only the open criteria");
  const of = (id: string): Evaluation["criteria"][number] => evaluation.criteria.find((criterion) => criterion.id === id)!;
  assert.deepEqual(Object.values(CRITERIA).map((id) => [id, of(id).outcome, of(id).established?.by]), [
    [CRITERIA.finishedPass, "passed", "finishing"],
    [CRITERIA.finishedFail, "failed", "finishing"],
    [CRITERIA.person, "cantTell", "verification"],
    [CRITERIA.verified, "passed", "verification"],
  ]);
  // The earlier rounds are kept next to the one that counts.
  assert.deepEqual(of(CRITERIA.finishedPass).rounds, { a: "cantTell", b: null, final: "cantTell", finish: "passed" });
  assert.deepEqual(of(CRITERIA.finishedPass).established?.before, { roundNl: "controle", outcome: "cantTell", summaryNl: "Ook bij de controle is niet alles vastgesteld.", missingNl: [SWEEP] });
  assert.deepEqual(of(CRITERIA.finishedPass).missingNl, []);
  // A finding of the finishing round was seen twice by the same agent; nobody verified it.
  const finding = of(CRITERIA.finishedFail).findings[0]!;
  assert.match(finding.id, /^BERK-/);
  assert.deepEqual(finding.verification, { status: "repeated", evidence: [again] });
  // The finding on the old document stands apart and does not count; what happened to it is kept with it.
  assert.deepEqual([of(CRITERIA.finishedFail).findings.map((entry) => entry.key), of(CRITERIA.finishedFail).exemptFindings?.map((entry) => [entry.key, entry.verification?.status])], [["F1"], [["F0", "repeated"]]]);
  assert.match(evaluation.limitationsNl.join("\n"), /van voor 23 september 2018 \(D01\)/);
  assert.deepEqual(of(CRITERIA.person).missingNl, [PERSON]);
  // Every criterion outside the four has no task and so no verdict.
  assert.equal(evaluation.criteria.filter((criterion) => criterion.outcome === "untested").length, evaluation.criteria.length - 4);
  assert.ok(evaluation.judgment.rounds.includes("afmaakronde voor wat het onderzoek zelf open liet"));
  assert.match(evaluation.limitationsNl.join("\n"), /Bij 2 criteria \(1\.3\.4, 1\.4\.4\) is het oordeel vastgesteld in een aanvullende meting, nadat het eerst open bleef door een beperking van het onderzoek, of nadat twee beoordelaars in hetzelfde beeld iets anders zagen\./);
  assert.equal(evaluation.judgment.model, "voorbeeld-model-1");
  // What the operator names is no proof of what the verdicts were made with (#794).
  assert.equal(evaluation.judgedOn, null);
  writeFileSync(join(run, AGENTS_LOG), '{"agent":"opencode","model":"vlam/een-model"}\n');
  const known = await evaluate({ run, name: "Berkenveen", organisation: "Gemeente Berkenveen", model: "voorbeeld-model-1" });
  assert.deepEqual(known.judgedOn, [{ agent: "opencode", model: "vlam/een-model" }]);
  // Readable by a machine: a language model drafted the verdicts. The agents of this run gave no model.
  assert.deepEqual(evaluation.aiGenerated, { models: ["voorbeeld-model-1"], humanReview: { signature: "signed/signature.json", criteriaByPerson: [] } });

  // The extensions, per role: two judges of four, one verifier of four, one finisher of two.
  assert.deepEqual(evaluation.judgment.extensions, [
    { role: "judge", roleNl: "beoordelaar", sessions: 4, extended: 2, extensions: 4 },
    { role: "verifier", roleNl: "verifieerder", sessions: 4, extended: 1, extensions: 2 },
    { role: "finisher", roleNl: "afmaakronde", sessions: 2, extended: 1, extensions: 1 },
  ]);
  const step = (await readJson<Manifest>(join(run, "manifest.json"))).steps.findLast((entry) => entry.command === "evaluate")!;
  assert.deepEqual(step.establishedBy, { verification: 2, finishing: 2, person: 0 });
  assert.deepEqual(step.open, { owner: [CRITERIA.person], evaluation: evaluation.criteria.filter((criterion) => criterion.outcome === "untested").map((criterion) => criterion.id) });
  assert.deepEqual(step.extensions, evaluation.judgment.extensions);
  assert.deepEqual((step.agentPhases as { phase: string; agents: number }[]).map((phase) => [phase.phase, phase.agents]), [["judges", 4], ["verifiers", 4], ["finishers", 2]]);

  // What evaluate wrote is what it returned, and the report is made from it.
  const stored = await readJson<Evaluation>(join(run, "evaluation.json"));
  assert.deepEqual(stored.criteria.find((criterion) => criterion.id === CRITERIA.finishedFail)!.established, of(CRITERIA.finishedFail).established);
  const report = readFileSync((await render(run)).markdown, "utf8");
  assert.match(report, /Afmaken/);
  assert.match(report, /^- Verlengd budget: beoordelaar: 1 van de 4 sessies \(2 keer\); verifieerder: 1 van de 4 sessies \(2 keer\); afmaakronde: 1 van de 2 sessies \(1 keer\)\. /m);
  assert.match(report, /Uit de aanvullende meting, twee keer gezien door één beoordelaar/);

  // The open points of the run, for whoever improves the sweep: what the rounds wrote, and what still stands.
  const list = gaps([run]);
  assert.deepEqual(list.kinds.map((kind) => [kind.kind, kind.points, kind.distinct, kind.standing]), [["veegronde mist", 2, 1, 0], ["budget op", 2, 1, 0], ["mens nodig", 3, 2, 2]]);

  // A trial is marked on the evaluation, said in the method, and stays a trial when it is evaluated again without the option (#925).
  assert.equal(evaluation.trial, undefined);
  const tried = await evaluate({ run, name: "Berkenveen", organisation: "Gemeente Berkenveen", model: "voorbeeld-model-1", trial: "procedures-877" });
  assert.equal(tried.trial, "procedures-877");
  assert.match(tried.method.deviationsNl.join("\n"), /Deze run is een proef \(procedures-877\)/);
  assert.equal((await evaluate({ run, name: "Berkenveen", organisation: "Gemeente Berkenveen", model: "voorbeeld-model-1" })).trial, "procedures-877");
  await assert.rejects(evaluate({ run, name: "Berkenveen", organisation: "Gemeente Berkenveen", model: "voorbeeld-model-1", trial: "Een proef op de site" }), /geen naam voor een proef/);

  // The owner says the old document is needed for a running process: then it counts like any other.
  const about = { run, document: "D01", did: "Het jaarverslag hoort bij een subsidieaanvraag die nog loopt.", outcome: "needed", name: "Een Toetser", role: "Eigenaar van de site" };
  await assert.rejects(answerDocument({ ...about, terminal: noTerminal }), /geen interactieve terminal/);
  await assert.rejects(answerDocument({ ...about, document: "D02", terminal: saysYes() }), /D02 is geen document van voor 23 september 2018 in de steekproef van deze run\. Wel: D01/);
  await assert.rejects(answerDocument({ ...about, outcome: "passed", terminal: saysYes() }), /needed .* of exempt/);
  assert.equal((await answerDocument({ ...about, terminal: saysYes() })).written, join("antwoorden", "documenten.json"));
  const needed = await evaluate({ run, name: "Berkenveen", organisation: "Gemeente Berkenveen", model: "voorbeeld-model-1" });
  const counted = needed.criteria.find((criterion) => criterion.id === CRITERIA.finishedFail)!;
  assert.deepEqual([counted.findings.map((entry) => entry.key), counted.exemptFindings], [["F0", "F1"], undefined]);
  assert.match(needed.limitationsNl.join("\n"), /Document D01 is volgens de server van voor 23 september 2018, maar telt mee: een persoon \(functie: Eigenaar van de site\)/);
  assert.ok(!JSON.stringify(needed).includes("Een Toetser"), "the name stays in the run");
  // And back again.
  await answerDocument({ ...about, did: "De subsidieaanvraag is afgerond, het verslag is nu archief.", outcome: "exempt", terminal: saysYes() });
  assert.equal((await evaluate({ run, name: "Berkenveen", organisation: "Gemeente Berkenveen", model: "voorbeeld-model-1" })).criteria.find((criterion) => criterion.id === CRITERIA.finishedFail)!.exemptFindings?.length, 1);
});
