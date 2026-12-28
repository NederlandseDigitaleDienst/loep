import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { checkInstrumentVerdict, instrumentPending, instrumentTasks, loadInstrumentIndex, renewsEvidenceNl, skip, type InstrumentTask } from "../src/commands/instrument-tasks.ts";
import type { RunData } from "../src/lib/rundata.ts";
import type { Verdict } from "../src/lib/verdict.ts";
import { extendDeclaration, raiseWrites, recordWrites, writesAfterRaises, writesAllowedNl, writesForRun, WRITES_LOG, type WritePermission } from "../src/lib/writes.ts";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { readDossierInFull } from "./fixtures/dossier-reads.ts";
import { tempDir } from "./temp-dir.ts";
import { ruleFor } from "./rule-for.ts";

// A person raises the budget for sending after the run is done: that opens no round but the one asked for (#400).
const HOME = "https://www.example.nl/";
const OUT = "versturen niet toegestaan: het budget voor versturen van deze run is op (5 van 5 verstuurd)";
const PROBE = "proef werkte niet: de proef voor het zoomen gaf geen uitkomst op de contactpagina, ook niet bij een tweede poging.";
const CRITERIA = { sending: "2.4.3", finished: "1.4.5", passed: "1.4.11" };
const permission: WritePermission = { origin: "https://www.example.nl", local: false, declaredBy: { name: "Iemand", role: "beheerder" }, declaredAt: "2026-10-01T10:00:00.000Z", recordedVia: "terminal", maxWrites: 5, spacingSeconds: 0 };
const CONVERSATION = { recordedVia: "gesprek", confirmation: "ja, verhoog maar naar 10", summary: "Het budget gaat van 5 naar 10 verzendingen." } as const;

const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A run of three criteria that may send, with the helpers to fill in its rounds. */
async function newRun() {
  const dir = tempDir("loep-raise-");
  dirs.push(dir);
  await recordWrites(dir, permission);
  const run = coveredRun([coveredPage("P1", HOME)], {
    dir,
    inventory: { baseUrl: HOME } as unknown as RunData["inventory"],
    writes: writesForRun(dir),
    siteModel: { version: 1, baseUrl: HOME, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: HOME, pages: [HOME] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const dossier = { value: { legend: { P1: {} }, evidence: { contrast: {} } } };
  const options = { run, only: Object.values(CRITERIA), buildDossier: () => dossier.value };
  const write = (path: string, value: unknown): void => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), typeof value === "string" ? value : JSON.stringify(value));
  };
  let made = 0;
  const observe = (session: string, command: string, blocked: { kind: string }[] = []): string => {
    const id = `${session}-${String(++made).padStart(4, "0")}`;
    write(join("observations", session, `${String(made).padStart(4, "0")}.json`), { id, command, error: null, state: { id: "s1", start: { url: HOME }, steps: [] }, target: null, page: { url: HOME }, result: {}, blocked });
    return id;
  };
  const task = async (id: string): Promise<InstrumentTask> => (await loadInstrumentIndex(dir)).tasks.find((entry) => entry.criterion === id)!;
  const seen = (evidence: string[], ruling: "noIssue" | "open"): Verdict["observations"][number] => ({ checkedNl: "De pagina's van de steekproef", howNl: "Bekeken en gemeten in de sessie", observedNl: "Wat er op de pagina staat, zoals gemeten", evidence, ruling });
  const passEvidence = async (id: string, session: string): Promise<string[]> => (readDossierInFull(dir, session, id), [observe(session, "look"), ...(await task(id)).passCommands.map((command) => observe(session, command))]);
  const attempts = (points: string[], session: string): Verdict["attempts"] => {
    const tried = points.map((point, position) => ({ missing: position + 1, triedNl: "De proef twee keer opnieuw gedraaid, met tijd ertussen, en het venster bekeken.", evidence: point === PROBE ? [observe(session, "open"), observe(session, "look")] : [observe(session, "press", [{ kind: "method" }])] }));
    return tried.length > 0 ? tried : undefined;
  };
  const judge = async (id: string, points: string[]): Promise<void> => {
    const { session } = (await task(id)).judge;
    const open = points.length > 0;
    write(join("verdicts", id, "oordeel.json"), { criterion: id, outcome: open ? "cantTell" : "passed", rule: ruleFor(id, open ? "cantTell" : "passed"), summaryNl: "Wat de beoordeling vaststelde op de bekeken pagina's.", observations: [seen(open ? [observe(session, "look")] : await passEvidence(id, session), open ? "open" : "noIssue")], findings: [], ...(open ? { missingNl: points, attempts: attempts(points, session) } : {}) } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(dir, id, "judge"), [], `judge ${id}`);
  };
  const verify = async (id: string, points: string[]): Promise<void> => {
    const session = `v-${id.replaceAll(".", "")}`;
    const open = points.length > 0;
    const evidence = open ? [observe(session, "look")] : await passEvidence(id, session);
    write(join("verdicts", id, "final.json"), { criterion: id, outcome: open ? "cantTell" : "passed", rule: ruleFor(id, open ? "cantTell" : "passed"), summaryNl: "Ook bij de controle is dit wat vaststaat.", observations: [seen(evidence, open ? "open" : "noIssue")], findings: [], ...(open ? { missingNl: points, attempts: attempts(points, session) } : {}), verification: { judgeOutcome: open ? "cantTell" : "passed", findings: [], attackNl: "Geprobeerd het oordeel onderuit te halen met een tweede blik op de contactpagina.", attackEvidence: evidence } } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(dir, id, "final"), [], `final ${id}`);
  };
  const sendAll = (): void => {
    for (let sent = 0; sent < 5; sent++) appendFileSync(join(dir, WRITES_LOG), `${JSON.stringify({ at: new Date(Date.now() - 3_600_000).toISOString(), source: "r-start", method: "POST", path: "/contact" })}\n`);
  };
  /** Up to and including the verifiers. */
  const toVerdicts = async (): Promise<void> => {
    sendAll();
    await instrumentTasks(dir, options);
    await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
    await instrumentTasks(dir, options);
    await judge(CRITERIA.sending, [OUT]);
    await judge(CRITERIA.finished, [PROBE]);
    await judge(CRITERIA.passed, []);
    await instrumentTasks(dir, options);
    await verify(CRITERIA.sending, [OUT]);
    await verify(CRITERIA.finished, [PROBE]);
    await verify(CRITERIA.passed, []);
    await instrumentTasks(dir, options);
  };
  /** The finishing round of 1.4.5 settles its point: this verdict must stay valid through a raise. */
  const finishProbe = async (): Promise<void> => {
    const session = "a-145";
    const evidence = await passEvidence(CRITERIA.finished, session);
    write(join("verdicts", CRITERIA.finished, "afmaak.json"), { criterion: CRITERIA.finished, outcome: "passed", rule: ruleFor(CRITERIA.finished, "passed"), summaryNl: "De proef werkt nu; op de hele site is geen tekst in beeld gevonden.", observations: [seen(evidence, "noIssue")], findings: [], finish: { points: [{ point: 1, settled: true, howNl: "De proef op de contactpagina opnieuw gedraaid.", evidence }], coverageNl: "Gemeten op 1 van de 1 pagina's.", findings: [] } } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(dir, CRITERIA.finished, "finish"), []);
  };
  const sessions = async (): Promise<string[]> => (await loadInstrumentIndex(dir)).tasks.flatMap((entry) => [entry.judge.session, entry.verify?.session, entry.finish?.session].filter((name): name is string => Boolean(name)));
  const taskFile = (path: string): string => readFileSync(join(dir, path), "utf8");
  return { dir, run, dossier, options, task, toVerdicts, finishProbe, sessions, taskFile, judge, verify };
}

test("a raise after the end of a run keeps every verdict, tasks --again works at once, and pending names only the finishers asked for", async () => {
  const { dir, run, options, task, toVerdicts, finishProbe, sessions, taskFile } = await newRun();
  await toVerdicts();
  // 1.4.5 gets its finishing round for the probe; 2.4.3 stays open for the budget, which is no point of the evaluation's own.
  assert.deepEqual((await instrumentPending(dir)).finishers.map((entry) => entry.criterion), [CRITERIA.finished]);
  await finishProbe();
  assert.equal((await instrumentPending(dir)).phase, "done");
  const before = { sessions: await sessions(), judge: taskFile((await task(CRITERIA.sending)).judge.prompt), verify: taskFile((await task(CRITERIA.sending)).verify!.prompt), finish: taskFile((await task(CRITERIA.finished)).finish!.prompt), dossier: taskFile((await task(CRITERIA.sending)).dossier) };

  run.writes = await raiseWrites(dir, "10", CONVERSATION);

  // A raise by itself opens nothing: not in pending, and not after a plain tasks.
  assert.equal((await instrumentPending(dir)).phase, "done");
  await instrumentTasks(dir, options);
  assert.equal((await instrumentPending(dir)).phase, "done");

  assert.equal((await instrumentTasks(dir, { ...options, again: [CRITERIA.sending] })).finishers, 2);
  const pending = await instrumentPending(dir);
  assert.deepEqual([pending.phase, pending.finishers.map((entry) => [entry.criterion, entry.session]), pending.judges, pending.verifiers], ["finishers", [[CRITERIA.sending, "a-243"]], [], []]);

  // Only the round that was asked for hears of the raise; what was done keeps its task, its dossier and its session.
  const prompt = taskFile((await task(CRITERIA.sending)).finish!.prompt);
  assert.match(prompt, /budget voor versturen verhoogd van 5 naar 10/);
  assert.match(prompt, /Het budget voor versturen is 10 verzendingen/);
  assert.equal(taskFile((await task(CRITERIA.sending)).judge.prompt), before.judge);
  assert.equal(taskFile((await task(CRITERIA.sending)).verify!.prompt), before.verify);
  assert.equal(taskFile((await task(CRITERIA.finished)).finish!.prompt), before.finish);
  assert.equal(taskFile((await task(CRITERIA.sending)).dossier), before.dossier);
  for (const name of before.sessions) assert.ok((await sessions()).includes(name), `session ${name} stays`);
  assert.equal((await sessions()).length, before.sessions.length + 1);
  assert.equal((await task(CRITERIA.sending)).finish!.raises, 1);
  assert.equal((await task(CRITERIA.finished)).finish!.raises, undefined);
  assert.equal(writesForRun(dir)?.maxWrites, 10);
});

test("a second raise reaches a round that was written after the first and has not started", async () => {
  const { dir, run, options, task, toVerdicts, finishProbe, taskFile } = await newRun();
  await toVerdicts();
  await finishProbe();
  run.writes = await raiseWrites(dir, "10", CONVERSATION);
  await instrumentTasks(dir, { ...options, again: [CRITERIA.sending] });
  const prompt = taskFile((await task(CRITERIA.sending)).finish!.prompt);

  run.writes = await raiseWrites(dir, "20", { ...CONVERSATION, confirmation: "ja, verhoog maar naar 20", summary: "Het budget gaat van 10 naar 20 verzendingen." });
  await instrumentTasks(dir, options);
  // Its agent has not started: the task is still open, so it says what holds now.
  const now = taskFile((await task(CRITERIA.sending)).finish!.prompt);
  assert.notEqual(now, prompt);
  assert.match(now, /Het budget voor versturen is 20 verzendingen/);
  assert.equal((await task(CRITERIA.sending)).finish!.session, "a-243");
});

test("a raise while the run is under way reaches the tasks that are still to start, and leaves verdicts that are in", async () => {
  const { dir, run, options, task, taskFile, toVerdicts } = await newRun();
  await toVerdicts();
  // What came in stays; the finishing round that is open hears of the raise.
  const judge = taskFile((await task(CRITERIA.finished)).judge.prompt);
  assert.doesNotMatch(taskFile((await task(CRITERIA.finished)).finish!.prompt), /verhoogd/);
  run.writes = await raiseWrites(dir, "10", CONVERSATION);
  await instrumentTasks(dir, options);
  assert.match(taskFile((await task(CRITERIA.finished)).finish!.prompt), /budget voor versturen verhoogd van 5 naar 10/);
  assert.equal(taskFile((await task(CRITERIA.finished)).judge.prompt), judge);
  assert.deepEqual((await instrumentPending(dir)).finishers.map((entry) => [entry.criterion, entry.session]), [[CRITERIA.finished, "a-145"]]);
});

test("an origin added to the declaration while the run is under way reaches the tasks still to start, like a raise, and leaves verdicts that are in", async () => {
  const { dir, run, options, task, taskFile, toVerdicts, sessions } = await newRun();
  await toVerdicts();
  const judge = taskFile((await task(CRITERIA.finished)).judge.prompt);
  const verify = taskFile((await task(CRITERIA.sending)).verify!.prompt);
  const before = await sessions();
  assert.doesNotMatch(taskFile((await task(CRITERIA.finished)).finish!.prompt), /uitgebreid/);
  run.writes = await extendDeclaration(dir, ["https://api.example.nl"], "Iemand Anders, testcoordinator", { interactive: true, ask: async () => "https://api.example.nl" });
  await instrumentTasks(dir, options);
  const finish = await task(CRITERIA.finished);
  assert.match(taskFile(finish.finish!.prompt), /later uitgebreid met https:\/\/api\.example\.nl, verklaard door iemand met de functie testcoordinator/);
  assert.doesNotMatch(taskFile(finish.finish!.prompt), /Iemand Anders/);
  assert.equal(finish.finish!.extensions, 1);
  assert.equal(finish.judge.extensions, undefined);
  assert.equal(taskFile((await task(CRITERIA.finished)).judge.prompt), judge);
  assert.equal(taskFile((await task(CRITERIA.sending)).verify!.prompt), verify);
  assert.deepEqual(await sessions(), before, "no round opens again and no session is replaced");
  assert.deepEqual((await instrumentPending(dir)).finishers.map((entry) => [entry.criterion, entry.session]), [[CRITERIA.finished, "a-145"]]);
});

test("after an origin is added to the declaration, tasks --again takes a point that could not send there, and only that one", async () => {
  const { dir, run, options, task, taskFile, judge, verify, finishProbe } = await newRun();
  const notSent = "versturen niet toegestaan: het contactformulier stuurt naar https://api.example.nl/v1/contact, en dat verzoek is tegengehouden; wat erna verschijnt, is niet gezien.";
  const elsewhere = "versturen niet toegestaan: de chat stuurt naar https://chat.elders.nl/send, en dat verzoek is tegengehouden; wat erna verschijnt, is niet gezien.";
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);
  await judge(CRITERIA.sending, [notSent]);
  await judge(CRITERIA.finished, [PROBE]);
  await judge(CRITERIA.passed, [elsewhere]);
  await instrumentTasks(dir, options);
  await verify(CRITERIA.sending, [notSent]);
  await verify(CRITERIA.finished, [PROBE]);
  await verify(CRITERIA.passed, [elsewhere]);
  await instrumentTasks(dir, options);
  await finishProbe();
  assert.equal((await instrumentPending(dir)).phase, "done");
  // Before the extension nothing can measure it.
  await assert.rejects(instrumentTasks(dir, { ...options, again: [CRITERIA.sending] }), /later bij de verklaring kwam \(writes --add-origin\)/);

  run.writes = await extendDeclaration(dir, ["https://api.example.nl"], "Iemand Anders, testcoordinator", { interactive: true, ask: async () => "https://api.example.nl" });
  await assert.rejects(instrumentTasks(dir, { ...options, again: [CRITERIA.passed] }), /--again: het eindoordeel van 1\.4\.11 staat niet open/);
  await instrumentTasks(dir, { ...options, again: [CRITERIA.sending] });
  const pending = await instrumentPending(dir);
  assert.deepEqual([pending.phase, pending.finishers.map((entry) => entry.criterion)], ["finishers", [CRITERIA.sending]]);
  const finish = (await task(CRITERIA.sending)).finish!;
  assert.equal(finish.extensions, 1);
  assert.match(taskFile(finish.prompt), /later uitgebreid met https:\/\/api\.example\.nl/);
  assert.match(taskFile(finish.prompt), /api\.example\.nl\/v1\/contact/);
});

test("a plain tasks does not take a finished run back to the judges: it refuses, says what would change and changes nothing", async () => {
  const { dir, run, dossier, options, task, toVerdicts, finishProbe, sessions, taskFile } = await newRun();
  await toVerdicts();
  await finishProbe();
  const before = { index: taskFile(join("tasks", "index.json")), dossier: taskFile((await task(CRITERIA.passed)).dossier), sessions: await sessions() };

  // A new sweep changed what the dossiers hold.
  dossier.value = { ...dossier.value, evidence: { contrast: { changed: true } } };
  await assert.rejects(instrumentTasks(dir, options), /deze run is af, en dit zou 3 beoordelingen \(.*\) opnieuw openzetten: het dossier van 3 criteria veranderde \(.*\)\. Er is niets gewijzigd\. Een nieuwe afmaakronde \(tasks --again\) kan dan niet, want die rust op deze oordelen\. Verder gaan kan alleen met tasks --reopen: de werkstroom start dan voor elk van die criteria opnieuw een beoordelaar en een verifieerder$/);
  assert.equal(taskFile(join("tasks", "index.json")), before.index);
  assert.equal(taskFile((await task(CRITERIA.passed)).dossier), before.dossier);
  assert.equal((await instrumentPending(dir)).phase, "done");

  // An --again in that state does not go on either, and leaves the run as it was.
  // The same for a criterion that may have a new finishing round. It says why itself and names the one way on: the two refusals used to point at each other.
  run.writes = await raiseWrites(dir, "10", CONVERSATION);
  await assert.rejects(instrumentTasks(dir, { ...options, again: [CRITERIA.sending] }), /--again: de afmaakronde is niet aan de beurt, want 3 beoordelingen staan weer open: het dossier van 3 criteria veranderde \(.*\)\. Er is niets gewijzigd\. Een afmaakronde rust op die oordelen\. Verder gaan kan alleen met tasks --reopen/);
  await assert.rejects(instrumentTasks(dir, { ...options, again: [CRITERIA.sending] }), (error: Error) => !/zegt tasks zonder --again|gebruik dan tasks --again/.test(error.message));
  assert.equal(taskFile(join("tasks", "index.json")), before.index);
  assert.deepEqual(await sessions(), before.sessions);
  assert.ok(!existsSync(join(dir, "verdicts", CRITERIA.finished, "afmaak-1.json")));

  // Someone who means it, says so: then it is as before, with fresh sessions for what is done again.
  await instrumentTasks(dir, { ...options, reopen: true });
  const pending = await instrumentPending(dir);
  assert.equal(pending.phase, "judges");
  assert.deepEqual(pending.judges.map((entry) => entry.session).sort(), ["b-1411-2", "b-145-2", "b-243-2"]);
});

test("the permission after a number of raises reads as it did then, and a dossier names no raise", () => {
  const raised: WritePermission = { ...permission, maxWrites: 20, raised: [{ from: 5, to: 10, at: "2026-10-02T10:00:00.000Z", recordedVia: "terminal" }, { from: 10, to: 20, at: "2026-10-03T10:00:00.000Z", recordedVia: "terminal" }] };
  assert.deepEqual(writesAfterRaises(raised, 0), permission);
  assert.equal(writesAfterRaises(raised, 1).maxWrites, 10);
  assert.deepEqual(writesAfterRaises(raised, 1).raised, [raised.raised![0]]);
  assert.equal(writesAfterRaises(raised, 2), raised);
  assert.equal(writesAfterRaises(permission, 0), permission);
  assert.doesNotMatch(writesAllowedNl(writesAfterRaises(raised, 0)), /verhoogd/);
});

test("another word in the site model, another read request and a larger budget keep every verdict; changed evidence of one criterion opens only that one (#983)", async () => {
  const { dir, run, options, task, judge, toVerdicts, finishProbe, sessions, taskFile } = await newRun();
  const shared = { note: "Opgeschreven door de verkenner.", changed: "" };
  const buildDossier = (_run: RunData, procedure: { id: string }): Record<string, unknown> => ({
    legend: { P1: {} },
    ...(shared.note === "" ? {} : { reads: { requests: [shared.note], noteNl: shared.note } }),
    siteStates: { pageTypes: [{ id: "start", descriptionNl: shared.note }], notOpenedOrNotExaminedNl: [shared.note] },
    evidence: { contrast: procedure.id === shared.changed ? { changed: true } : {} },
  });
  Object.assign(options, { buildDossier });
  await toVerdicts();
  await finishProbe();
  const before = { sessions: await sessions(), judge: taskFile((await task(CRITERIA.passed)).judge.prompt), dossier: taskFile((await task(CRITERIA.passed)).dossier) };

  // The explorer ran again: other words, a component more (so a larger budget for every task), another read request.
  shared.note = "De verkenner zegt het nu anders.";
  run.siteModel!.pageTypes[0]!.descriptionNl = "De pagina waarop een bezoeker begint.";
  run.siteModel!.notesNl.push("Een nieuwe aantekening.");
  run.siteModel!.processes.push({ id: "nieuw", descriptionNl: "Een proces erbij.", recipe: "nieuw", postcondition: {} } as never);
  await instrumentTasks(dir, options);
  assert.equal((await instrumentPending(dir)).phase, "done");
  assert.deepEqual(await sessions(), before.sessions);
  assert.equal(taskFile((await task(CRITERIA.passed)).judge.prompt), before.judge);
  assert.equal(taskFile((await task(CRITERIA.passed)).dossier), before.dossier, "the dossier the verdict was made on stays next to it");
  assert.deepEqual((await instrumentTasks(dir, { ...options, reopen: true })).reopened, []);

  shared.changed = CRITERIA.passed;
  await assert.rejects(instrumentTasks(dir, options), /dit zou 1 beoordelingen \(1\.4\.11\).*het dossier van 1 criterium veranderde \(1\.4\.11\)/);
  assert.deepEqual((await instrumentTasks(dir, { ...options, reopen: true })).reopened, [CRITERIA.passed]);
  assert.deepEqual((await instrumentPending(dir)).judges.map((entry) => entry.criterion), [CRITERIA.passed]);

  // While that judge is at work, and tasks runs once more, the verifiers and finishers of the others wait with their verdicts.
  await instrumentTasks(dir, options);
  await judge(CRITERIA.passed, []);
  await instrumentTasks(dir, options);
  const open = await instrumentPending(dir);
  assert.deepEqual([open.phase, open.verifiers.map((entry) => entry.criterion)], ["verifiers", [CRITERIA.passed]], "only the criterion that was judged anew is verified anew");
  assert.equal((await task(CRITERIA.finished)).verify?.session, "v-145");
});

test("explore and check-site are refused on a run with verdicts, until explore was asked for on purpose (#983)", async () => {
  const { dir, toVerdicts, options } = await newRun();
  const steps = (...commands: string[]): void => writeFileSync(join(dir, "manifest.json"), JSON.stringify({ steps: commands.map((command) => ({ command })) }));
  assert.equal(await renewsEvidenceNl(dir, "explore"), null, "nothing was judged");
  await instrumentTasks(dir, options);
  assert.equal(await renewsEvidenceNl(dir, "explore"), null, "tasks were written, and nothing was judged yet");
  await toVerdicts();
  steps("explore", "check-site", "collect", "gate", "tasks");
  for (const step of ["explore", "check-site"] as const) assert.match((await renewsEvidenceNl(dir, step))!, new RegExp(`^deze run heeft al oordelen over 3 criteria\\. ${step} hoort bij een eerdere stap .* draai dan audit pending .* draai dan audit explore --run .* --reopen$`));
  steps("explore", "check-site", "collect", "gate", "tasks", "explore");
  assert.equal(await renewsEvidenceNl(dir, "check-site"), null, "the explorer that was asked for checks its model");
});

test("reopen asks for --reopen-all when more than ten verdicts lapse, and changes nothing until then (#983)", async () => {
  const { dir, options, dossier, judge, verify, taskFile } = await newRun();
  const many = ["1.3.4", "1.3.5", "1.4.4", "1.4.5", "1.4.10", "1.4.12", "2.4.2", "2.4.5", "2.4.7", "3.1.1", "3.2.3"];
  options.only = many;
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);
  for (const id of many) await judge(id, [PROBE]);
  await instrumentTasks(dir, options);
  for (const id of many) await verify(id, [PROBE]);
  await instrumentTasks(dir, options);
  assert.equal((await instrumentPending(dir)).phase, "finishers");
  const index = taskFile(join("tasks", "index.json"));
  dossier.value = { ...dossier.value, evidence: { contrast: { changed: true } } };
  await assert.rejects(instrumentTasks(dir, { ...options, reopen: true }), /dit gooit de oordelen over 11 van de 11 beoordeelde criteria weg \(1\.3\.4, .*\), want het dossier van 11 criteria veranderde.*Er is niets gewijzigd.*draai dan tasks --reopen-all$/);
  assert.equal(taskFile(join("tasks", "index.json")), index);
  assert.equal((await instrumentPending(dir)).phase, "finishers");
  assert.equal((await instrumentTasks(dir, { ...options, reopenAll: true })).reopened?.length, 11);
  assert.equal((await instrumentPending(dir)).judges.length, 11);
});
