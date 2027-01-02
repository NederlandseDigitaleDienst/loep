import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { briefPending, checkInstrumentVerdict, instrumentPending, instrumentTasks, loadInstrumentIndex, longestFirst, recordAttempts, siteSeen, skip, unskip } from "../src/commands/instrument-tasks.ts";
import { BLOCKADES_FILE } from "../src/session/blockade.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import type { Verdict } from "../src/lib/verdict.ts";
import { tempDir } from "./temp-dir.ts";
import { ruleFor } from "./rule-for.ts";

test("longestFirst puts the heaviest first and keeps the given order for equal weights", () => {
  assert.deepEqual(longestFirst(["a", "bbb", "cc", "ddd", "e"], (item) => item.length), ["bbb", "ddd", "cc", "a", "e"]);
  assert.deepEqual(longestFirst(["x", "y", "z"], () => 0), ["x", "y", "z"]);
  assert.deepEqual(longestFirst([], () => 1), []);
});

test("pending lists the judges by the size of their candidates file, a missing file weighing nothing", async () => {
  const dir = tempDir("loep-order-");
  after(() => rmSync(dir, { recursive: true, force: true }));
  const home = "https://www.example.nl/";
  const run = coveredRun([coveredPage("P1", home)], {
    dir,
    inventory: { baseUrl: home } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: home, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: home, pages: [home] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const options = { run, only: ["1.4.11", "2.4.3", "1.4.5", "3.3.1"], buildDossier: () => ({ legend: { P1: {} }, evidence: { contrast: {} } }) };
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);
  const index = await loadInstrumentIndex(dir);
  const sizes: Record<string, number> = { "1.4.11": 50, "2.4.3": 900, "1.4.5": 50, "3.3.1": 0 };
  for (const task of index.tasks) {
    if (sizes[task.criterion] === 0) rmSync(join(dir, task.judge.candidates), { force: true });
    else writeFileSync(join(dir, task.judge.candidates), "x".repeat(sizes[task.criterion]!));
  }
  assert.ok(!existsSync(join(dir, index.tasks.find((task) => task.criterion === "3.3.1")!.judge.candidates)), "the candidates file of 3.3.1 is not there");
  const pending = await instrumentPending(dir);
  assert.equal(pending.phase, "judges");
  const order = pending.judges.map((entry) => entry.criterion);
  assert.equal(order[0], "2.4.3");
  assert.equal(order.at(-1), "3.3.1");
  // 1.4.11 and 1.4.5 weigh the same: they keep the order of the index.
  const inIndex = index.tasks.map((task) => task.criterion);
  assert.deepEqual(order, longestFirst(inIndex, (id) => sizes[id]!));
  assert.equal(order.indexOf("1.4.11") < order.indexOf("1.4.5"), inIndex.indexOf("1.4.11") < inIndex.indexOf("1.4.5"));
  assert.equal(pending.siteOutage, undefined);
  assert.equal(briefPending(pending).siteOutage, undefined);

  // The session process noted an outage of the site: pending says so, also to the workflow, and no agent should start.
  const at = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(join(dir, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://www.example.nl", reason: "outage", at, until: new Date(Date.now() + 240_000).toISOString(), url: home }] }));
  const down = await instrumentPending(dir);
  assert.match(down.siteOutage!, /^storing van de site: https:\/\/www\.example\.nl antwoordt sinds \d{4}-\d\d-\d\d \d\d:\d\d niet \(geen antwoord of geen verbinding\)\. loep vraagt de site niets tot \d\d:\d\d:\d\d en kijkt dan met één bezoek in de browser of ze terug is\. Start geen agents en draai pending na die tijd opnieuw$/);
  assert.ok(down.noteNl.startsWith(`${down.siteOutage}. `));
  assert.equal(briefPending(down).siteOutage, down.siteOutage);
  assert.equal(down.phase, "judges", "the work that is open stays open");

  // The site answered 429 and asked for less traffic: pending says how long the pause lasts, and no agent starts either.
  writeFileSync(join(dir, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://www.example.nl", reason: "429", at: new Date().toISOString(), until: new Date(Date.now() + 240_000).toISOString(), url: home }] }));
  const paused = await instrumentPending(dir);
  assert.match(paused.sitePause!, /^de site vroeg om minder verkeer: https:\/\/www\.example\.nl antwoordde met 429 \(te veel verzoeken\)\. loep vraagt de site niets tot \d\d:\d\d:\d\d en gaat daarna weer verder\. Start geen agents en draai pending na die tijd opnieuw$/);
  assert.equal(paused.siteOutage, undefined, "a pause is no outage");
  assert.ok(paused.noteNl.startsWith(`${paused.sitePause}. `));
  assert.equal(briefPending(paused).sitePause, paused.sitePause);
  // A 429 of an embedded window of another party pauses that window, not the run.
  writeFileSync(join(dir, "inventory.json"), JSON.stringify({ origin: "https://www.example.nl", baseUrl: home, pages: [] }));
  writeFileSync(join(dir, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://player.example.com", reason: "429", at: new Date().toISOString(), until: new Date(Date.now() + 240_000).toISOString(), url: "https://player.example.com/x" }] }));
  const frame = await instrumentPending(dir);
  assert.equal(frame.sitePause, undefined, "another party asking for less traffic stops nothing");
  // A pause that is over is no pause: the next question is the one request that asks the site again.
  writeFileSync(join(dir, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://www.example.nl", reason: "429", at: new Date(Date.now() - 600_000).toISOString(), until: new Date(Date.now() - 300_000).toISOString(), url: home }] }));
  const over = await instrumentPending(dir);
  assert.equal(over.sitePause, undefined);
  assert.equal(briefPending(over).sitePause, undefined);

  // A firewall refused navigations of the site with 401 or 403 after it served pages: pending says the site refuses the run.
  const refusedAt = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(join(dir, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://www.example.nl", reason: "refused", at: refusedAt, until: new Date(Date.now() + 240_000).toISOString(), url: `${home}verboden`, status: 403 }] }));
  const refusing = await instrumentPending(dir);
  assert.match(refusing.siteRefusal!, /^de site weigert deze run: https:\/\/www\.example\.nl weigert sinds \d{4}-\d\d-\d\d \d\d:\d\d de verzoeken van het onderzoek met 403 \(een firewall of botfilter\)\. loep vraagt de site niets tot \d\d:\d\d:\d\d en kijkt dan met één bezoek in de browser of ze terug is\. Start geen agents en draai pending na die tijd opnieuw$/);
  assert.equal(refusing.siteOutage, undefined, "a refusal is no outage");
  assert.equal(refusing.sitePause, undefined, "a refusal is no 429 pause");
  assert.ok(refusing.noteNl.startsWith(`${refusing.siteRefusal}. `));
  assert.equal(briefPending(refusing).siteRefusal, refusing.siteRefusal);
  // A refusal loep gave up on is no pause to wait for: pending says so apart, so the workflow can end the run.
  writeFileSync(join(dir, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://www.example.nl", reason: "refused", at: refusedAt, until: null, url: `${home}verboden`, status: 403 }] }));
  const lasting = await instrumentPending(dir);
  assert.equal(lasting.siteRefusal, undefined, "a site loep gave up on is no pause to wait for");
  assert.match(lasting.siteGivenUp!, /^de site weigert deze run: https:\/\/www\.example\.nl weigert sinds \d{4}-\d\d-\d\d \d\d:\d\d de verzoeken van het onderzoek met 403 \(een firewall of botfilter\)\. loep heeft na 4 pauzes opgegeven: .* de run kan hier niet verder$/);
  assert.ok(lasting.noteNl.startsWith(`${lasting.siteGivenUp}. `));
  assert.equal(briefPending(lasting).siteGivenUp, lasting.siteGivenUp);
  assert.equal(briefPending(lasting).siteRefusal, undefined);
  // A refusal of an embedded window of another party refuses that window, not the run.
  writeFileSync(join(dir, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://player.example.com", reason: "refused", at: refusedAt, until: new Date(Date.now() + 240_000).toISOString(), url: "https://player.example.com/x", status: 403 }] }));
  const refusedFrame = await instrumentPending(dir);
  assert.equal(refusedFrame.siteRefusal, undefined, "another party refusing stops nothing");
});

test("pending lists the verifiers and the finishers by the size of their candidates file", async () => {
  const dir = tempDir("loep-order-");
  after(() => rmSync(dir, { recursive: true, force: true }));
  const home = "https://www.example.nl/";
  const point = "niet bereikbaar: het chatvenster op P1 (https://chat.example.nl/widget) laadde niet, ook los geopend, tussen 14:05 en 14:40; de andere pagina's laadden wel.";
  const run = coveredRun([coveredPage("P1", home)], {
    dir,
    inventory: { baseUrl: home } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: home, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: home, pages: [home] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const ids = ["1.4.5", "1.4.11", "2.4.3"];
  const options = { run, only: ids, buildDossier: () => ({ legend: { P1: {} }, evidence: { contrast: {} } }) };
  const write = (path: string, value: unknown): void => {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(value));
  };
  let made = 0;
  const observe = (session: string, error: string | null = null): string => {
    const id = `${session}-${String(++made).padStart(4, "0")}`;
    write(join("observations", session, `${String(made).padStart(4, "0")}.json`), { id, command: error ? "open" : "look", error, state: { id: "s1", start: { url: home }, steps: [] }, target: null, page: { url: home }, result: {} });
    return id;
  };
  const open = (id: string, session: string): Verdict => ({
    criterion: id,
    outcome: "cantTell",
    rule: ruleFor(id, "cantTell"),
    summaryNl: "Wat de beoordeling vaststelde op de bekeken pagina's.",
    observations: [{ checkedNl: "De pagina's van de steekproef", howNl: "Bekeken en gemeten in de sessie", observedNl: "Wat er op de pagina staat, zoals gemeten", evidence: [observe(session)], ruling: "open" }],
    findings: [],
    missingNl: [point],
    // A part that did not load stays open only after a real attempt, in every round (#318).
    attempts: [{ missing: 1, triedNl: "Het deel twee keer opnieuw geopend, met tijd ertussen, en het venster bekeken.", evidence: [observe(session, "page.goto: Timeout 45000ms exceeded"), observe(session)] }],
  });
  // Descending size is not the order of the index.
  const sizes: Record<string, number> = { "1.4.5": 10, "1.4.11": 900, "2.4.3": 500 };
  const expected = ["1.4.11", "2.4.3", "1.4.5"];
  const resize = async (part: "verify" | "finish"): Promise<void> => {
    for (const task of (await loadInstrumentIndex(dir)).tasks) writeFileSync(join(dir, task[part]!.candidates), `[${" ".repeat(sizes[task.criterion]!)}]`);
  };

  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);
  for (const id of ids) {
    write(join("verdicts", id, "oordeel.json"), open(id, `b-${id.replaceAll(".", "")}`));
    assert.deepEqual(await checkInstrumentVerdict(dir, id, "judge"), [], `judge ${id}`);
  }
  assert.equal((await instrumentTasks(dir, options)).verifiers, 3);
  const inIndex = (await loadInstrumentIndex(dir)).tasks.map((task) => task.criterion);
  assert.notDeepEqual(inIndex, expected, "the sizes must reorder the index for this test to prove anything");
  await resize("verify");
  const verifiers = await instrumentPending(dir);
  assert.equal(verifiers.phase, "verifiers");
  assert.deepEqual(verifiers.verifiers.map((entry) => entry.criterion), expected);

  // The tasks write their candidates files anew, which the verdicts below are stamped with.
  await instrumentTasks(dir, options);
  for (const id of ids) {
    const session = `v-${id.replaceAll(".", "")}`;
    const evidence = [observe(session)];
    write(join("verdicts", id, "final.json"), { ...open(id, session), observations: [{ ...open(id, session).observations[0]!, evidence }], verification: { judgeOutcome: "cantTell", findings: [], attackNl: "Geprobeerd het oordeel onderuit te halen met een tweede blik op de pagina.", attackEvidence: evidence } } satisfies Verdict);
    assert.deepEqual(await checkInstrumentVerdict(dir, id, "final"), [], `final ${id}`);
  }
  assert.equal((await instrumentTasks(dir, options)).finishers, 3);
  await resize("finish");
  const finishers = await instrumentPending(dir);
  assert.equal(finishers.phase, "finishers");
  assert.deepEqual(finishers.finishers.map((entry) => entry.criterion), expected);
});

test("after a pause of the workflow a task whose session has no time left gets a fresh one, without an attempt, and pending says so (#359)", async () => {
  const dir = tempDir("loep-pause-");
  after(() => rmSync(dir, { recursive: true, force: true }));
  const home = "https://www.example.nl/";
  const run = coveredRun([coveredPage("P1", home)], {
    dir,
    inventory: { baseUrl: home } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: home, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: home, pages: [home] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const options = { run, only: ["1.4.11", "2.4.3", "1.4.5"], buildDossier: () => ({ legend: { P1: {} }, evidence: { contrast: {} } }) };
  /** A session as the session process leaves it: its file, with the limit its extensions raised, and the one observation it made. */
  const started = (session: string, minutesAgo: number, maxMinutes: number, extensions: unknown[] = []): void => {
    mkdirSync(join(dir, "observations", session), { recursive: true });
    writeFileSync(join(dir, "observations", session, "session.json"), JSON.stringify({ session, startedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), commands: 9, limits: { maxCommands: 120, maxMinutes }, ...(extensions.length > 0 ? { extensions } : {}) }));
    writeFileSync(join(dir, "observations", session, "0001.json"), JSON.stringify({ id: `${session}-0001`, command: "look", error: null, state: { id: "s1", start: { url: home }, steps: [] }, target: null, page: { url: home }, result: {} }));
  };
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);

  // Three judges began; the weekly limit stopped all three, and the workflow paused for four days.
  // 1.4.11 ran out of time over the pause, extensions included; 2.4.3 still has time; 1.4.5 ran out during a real attempt.
  started("b-1411", 4 * 24 * 60, 130, [{ commands: 30, minutes: 25 }, { commands: 30, minutes: 25 }]);
  started("b-243", 10, 80);
  started("b-145", 200, 80);
  // The workflow counted the agent of 1.4.5, which came back, as an attempt; the others stopped with an error of the model.
  await recordAttempts(dir, ["judges:1.4.5"]);
  // The new start of the workflow runs tasks first.
  await instrumentTasks(dir, options);

  const pending = await instrumentPending(dir);
  const judge = (id: string): (typeof pending.judges)[number] => pending.judges.find((entry) => entry.criterion === id)!;
  // A session that gave no result is never handed out again: each task gets a fresh one with a clock of its own.
  assert.deepEqual([judge("1.4.11").session, judge("1.4.11").attempts], ["b-1411-2", 0]);
  assert.deepEqual([judge("2.4.3").session, judge("2.4.3").attempts], ["b-243-2", 0]);
  assert.deepEqual([judge("1.4.5").session, judge("1.4.5").attempts], ["b-145-2", 1], "a real attempt still counts");
  assert.match(readFileSync(join(dir, (await loadInstrumentIndex(dir)).tasks.find((task) => task.criterion === "1.4.11")!.judge.prompt), "utf8"), /--session b-1411-2 /);
  // The old session stays where it was, readable.
  assert.ok(existsSync(join(dir, "observations", "b-1411", "0001.json")));
  // pending says it for the session that has no time left, with its own maximum and the extensions in it.
  assert.match(judge("1.4.11").sessionNl ?? "", /^de sessie b-1411 gaf geen resultaat dat telt en heeft geen tijd meer: 5760 van 130 minuten .* verse sessie, b-1411-2, .* observations\/b-1411$/);
  assert.equal(judge("2.4.3").sessionNl, undefined, "a session with time left is not worth a word");
  assert.match(judge("1.4.5").sessionNl ?? "", /^de sessie b-145 /);
  // One session that worked and stopped is still free (#751), and pending says it.
  assert.equal(judge("1.4.11").stalled, undefined);
  assert.equal(judge("1.4.11").stalledNl, "deze opdracht kreeg 1 verse sessie die werk deed maar zonder resultaat stopte; 2 van zulke sessies zijn gratis");
  assert.equal(judge("1.4.5").stalledNl, undefined, "the session that came back is an attempt already");
  // The workflow reads only id, attempts and stalled.
  assert.ok(!JSON.stringify(briefPending(pending)).includes("sessionNl"));
  assert.ok(!JSON.stringify(briefPending(pending)).includes("stalledNl"));
});

test("a task whose sessions did work and stopped without a result is given up on after a few of them (#751)", async () => {
  const dir = tempDir("loep-stalled-");
  after(() => rmSync(dir, { recursive: true, force: true }));
  const home = "https://www.example.nl/";
  const run = coveredRun([coveredPage("P1", home)], {
    dir,
    inventory: { baseUrl: home } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: home, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: home, pages: [home] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const options = { run, only: ["1.4.11"], buildDossier: () => ({ legend: { P1: {} }, evidence: { contrast: {} } }) };
  /** A session as the session process leaves it: its file, with the commands it measured, and the last observation. */
  const started = (session: string, commands: number = 9, modelOutage = false): void => {
    mkdirSync(join(dir, "observations", session), { recursive: true });
    writeFileSync(join(dir, "observations", session, "session.json"), JSON.stringify({ session, startedAt: new Date().toISOString(), ...(modelOutage ? { modelOutage } : {}), commands, limits: { maxCommands: 120, maxMinutes: 80 } }));
    if (commands > 0) writeFileSync(join(dir, "observations", session, "0001.json"), JSON.stringify({ id: `${session}-0001`, command: "look", error: null, state: { id: "s1", start: { url: home }, steps: [] }, target: null, page: { url: home }, result: {} }));
  };
  const judge = async (): Promise<NonNullable<Awaited<ReturnType<typeof instrumentPending>>["judges"][number]>> => (await instrumentPending(dir)).judges.find((entry) => entry.criterion === "1.4.11")!;
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);

  // Three sessions measured and stopped without an answer, as the backend of opencode did on 28 November.
  for (const name of ["b-1411", "b-1411-2", "b-1411-3"]) started(name);
  await instrumentTasks(dir, options);
  const three = await judge();
  assert.deepEqual([three.session, three.attempts, three.stalled], ["b-1411-4", 0, 1], "the third session counts as an attempt");
  assert.equal(three.stalledNl, "deze opdracht kreeg 3 verse sessies die werk deden maar zonder resultaat stopten; na 2 van zulke sessies telt elke volgende als poging, en dat is er nu één");
  assert.deepEqual(briefPending(await instrumentPending(dir)).judges, [{ id: "1.4.11", attempts: 0, stalled: 1 }]);

  // A session that did nothing worth counting, and one more that measured: only the one that measured counts.
  started("b-1411-4", 0);
  started("b-1411-5");
  await instrumentTasks(dir, options);
  const five = await judge();
  assert.deepEqual([five.session, five.attempts, five.stalled], ["b-1411-6", 0, 2], "two counted attempts are enough to give up on it");
  assert.match(five.stalledNl ?? "", /kreeg 4 verse sessies die werk deden .*; na 2 van zulke sessies telt elke volgende als poging, en dat zijn er nu 2$/);

  // A session whose agent lost its model in an outage counts nothing.
  started("b-1411-6", 9, true);
  await instrumentTasks(dir, options);
  const six = await judge();
  assert.deepEqual([six.session, six.attempts, six.stalled], ["b-1411-7", 0, 2], "an outage says nothing about the task");

  // Attempts the workflow recorded count for the same rule: the sessions that came back are not stalled again.
  await recordAttempts(dir, ["judges:1.4.11", "judges:1.4.11"]);
  const counted = await judge();
  assert.deepEqual([counted.attempts, counted.stalled], [2, undefined], "a task that came back twice is given up on by its attempts alone");

  // A task taken back with `unskip` starts counting anew, also when its old sessions are still in the run.
  await skip(dir, { criterion: "1.4.11" }, "Voor deze test wordt het criterium overgeslagen.");
  await unskip(dir, { criterion: "1.4.11" });
  await instrumentTasks(dir, options);
  const back = await judge();
  assert.deepEqual([back.attempts, back.stalled, back.stalledNl], [0, undefined, undefined], "the sessions from before the unskip count nothing");
});

test("sessions of agents that could not see the images count as no attempt, also once a person took their answers away (#800, #751)", async () => {
  const dir = tempDir("loep-blind-");
  after(() => rmSync(dir, { recursive: true, force: true }));
  const home = "https://www.example.nl/";
  const run = coveredRun([coveredPage("P1", home)], {
    dir,
    inventory: { baseUrl: home } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: home, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: home, pages: [home] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const options = { run, only: ["1.4.11"], buildDossier: () => ({ legend: { P1: {} }, evidence: { contrast: {} } }) };
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);
  const output = (await loadInstrumentIndex(dir)).tasks.find((task) => task.criterion === "1.4.11")!.judge.output;
  // Three models in a row did not get to see the screenshots: each session measured, wrote so, came back, and a person removed the answer.
  for (const name of ["b-1411", "b-1411-2", "b-1411-3"]) {
    mkdirSync(join(dir, "observations", name), { recursive: true });
    writeFileSync(join(dir, "observations", name, "session.json"), JSON.stringify({ session: name, startedAt: new Date(Date.now() - 1000).toISOString(), commands: 9, limits: { maxCommands: 120, maxMinutes: 80 } }));
    writeFileSync(join(dir, "observations", name, "0001.json"), JSON.stringify({ id: `${name}-0001`, command: "look", error: null, state: { id: "s1", start: { url: home }, steps: [] }, target: null, page: { url: home }, result: {} }));
    mkdirSync(join(dir, "verdicts", "1.4.11"), { recursive: true });
    writeFileSync(join(dir, output), JSON.stringify({ imagesNotSeenNl: "De schermafbeelding kwam als tekst binnen." }));
    await recordAttempts(dir, ["judges:1.4.11"]);
    rmSync(join(dir, output));
    await instrumentTasks(dir, options);
  }
  const judge = (await instrumentPending(dir)).judges.find((entry) => entry.criterion === "1.4.11")!;
  assert.deepEqual([judge.session, judge.attempts, judge.stalled, judge.stalledNl], ["b-1411-4", 0, undefined, undefined], "a model that could not see did not get to try");
});

test("a session that stopped at a blockade of the site counts no attempt, and neither does one that only asked where things stand (#751, review)", async () => {
  const dir = tempDir("loep-blocked-");
  after(() => rmSync(dir, { recursive: true, force: true }));
  const home = "https://www.example.nl/";
  const run = coveredRun([coveredPage("P1", home)], {
    dir,
    inventory: { baseUrl: home } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: home, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: home, pages: [home] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const options = { run, only: ["1.4.11"], buildDossier: () => ({ legend: { P1: {} }, evidence: { contrast: {} } }) };
  /** A session file, unless `commands` is null: a session that left only records behind. */
  const session = (name: string, commands: number | null): void => {
    mkdirSync(join(dir, "observations", name), { recursive: true });
    if (commands !== null) writeFileSync(join(dir, "observations", name, "session.json"), JSON.stringify({ session: name, startedAt: new Date().toISOString(), commands, limits: { maxCommands: 120, maxMinutes: 80 } }));
  };
  /** One record of a command, with what the run paused or held back during it. */
  let nr = 0;
  const record = (name: string, entry: Record<string, unknown>): void => {
    const file = `${String(++nr).padStart(4, "0")}.json`;
    writeFileSync(join(dir, "observations", name, file), JSON.stringify({ id: `${name}-${nr}`, command: "look", error: null, state: { id: "s1", start: { url: home }, steps: [] }, target: null, page: { url: home }, result: {}, blocked: [], ...entry }));
  };
  const judge = async (): Promise<NonNullable<Awaited<ReturnType<typeof instrumentPending>>["judges"][number]>> => (await instrumentPending(dir)).judges.find((entry) => entry.criterion === "1.4.11")!;
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);

  // b-1411 measured and its last command ran into an outage of the site: it stopped for the site, not for its task.
  session("b-1411", 6);
  record("b-1411", { blockades: [{ origin: home, reason: "outage", at: new Date().toISOString(), until: new Date(Date.now() + 60_000).toISOString(), url: home }] });
  // b-1411-2 was started and only ran a free command: it measured nothing.
  session("b-1411-2", 0);
  record("b-1411-2", { command: "state" });
  // b-1411-3 left no session file behind, only a free command and then one that measured.
  session("b-1411-3", null);
  record("b-1411-3", { command: "status" });
  record("b-1411-3", { command: "look" });

  await instrumentTasks(dir, options);
  const pending = await judge();
  // Only the session that measured and stopped by itself counts; the other two are no attempt of this task.
  assert.deepEqual([pending.session, pending.attempts, pending.stalled], ["b-1411-4", 0, undefined]);
  assert.equal(pending.stalledNl, "deze opdracht kreeg 1 verse sessie die werk deed maar zonder resultaat stopte; 2 van zulke sessies zijn gratis");
  assert.deepEqual(briefPending(await instrumentPending(dir)).judges, [{ id: "1.4.11", attempts: 0 }]);
});

test("pending --site-said confirms an agent that says the site is down only when its session ran into a blockade (#912)", async () => {
  const dir = tempDir("loep-seen-");
  after(() => rmSync(dir, { recursive: true, force: true }));
  const home = "https://www.example.nl/";
  const run = coveredRun([coveredPage("P1", home)], {
    dir,
    inventory: { baseUrl: home } as unknown as RunData["inventory"],
    writes: null,
    siteModel: { version: 1, baseUrl: home, pageTypes: [{ id: "start", descriptionNl: "De startpagina.", representative: home, pages: [home] }], blockers: [], components: [], processes: [], frames: [], notesNl: [] },
  });
  const options = { run, only: ["1.4.11", "2.4.3"], buildDossier: () => ({ legend: { P1: {} }, evidence: { contrast: {} } }) };
  await instrumentTasks(dir, options);
  await skip(dir, { pageType: "start" }, "Voor deze test is geen rondgang nodig.");
  await instrumentTasks(dir, options);
  let nr = 0;
  const record = (name: string, entry: Record<string, unknown>): void => {
    mkdirSync(join(dir, "observations", name), { recursive: true });
    const file = `${String(++nr).padStart(4, "0")}.json`;
    writeFileSync(join(dir, "observations", name, file), JSON.stringify({ id: `${name}-${nr}`, command: "look", error: null, state: { id: "s1", start: { url: home }, steps: [] }, target: null, page: { url: home }, result: {}, blocked: [], ...entry }));
  };
  // Another session noted an outage of the site, and a 429 of an embedded window of another party: blockades.json says so.
  const earlier = new Date(Date.now() - 1000).toISOString();
  const embed = "https://embed.example.com";
  const later = new Date(Date.now() + 600_000).toISOString();
  writeFileSync(join(dir, BLOCKADES_FILE), JSON.stringify({ origins: [{ origin: "https://www.example.nl", reason: "outage", at: earlier, until: later, url: home }, { origin: embed, reason: "429", at: earlier, until: later, url: `${embed}/x` }] }));
  // Both agents said "storing van de site". Only the session of 1.4.11 ran into the outage, and asked where things stand after it.
  record("b-1411", {});
  record("b-1411", { blocked: [{ at: new Date().toISOString(), kind: "blockade", method: "GET", url: home, resourceType: "document", reasonNl: "storing van de site: ..." }] });
  // The session of 2.4.3 only had a request to the embedded window held back for its 429: loep tells no agent to stop for that.
  record("b-243", { blocked: [{ at: new Date().toISOString(), kind: "blockade", method: "GET", url: `${embed}/x`, resourceType: "subdocument", reasonNl: "..." }] });
  assert.deepEqual(await siteSeen(dir, ["judges:2.4.3"]), []);
  record("b-243", { blockades: [{ origin: embed, reason: "429", at: new Date().toISOString(), until: later, url: `${embed}/x` }] });
  assert.deepEqual(await siteSeen(dir, ["judges:2.4.3"]), []);
  record("b-1411", { command: "status" });
  // The session of 2.4.3 loaded a page that says there is an outage: a page, and no blockade of the run.
  record("b-243", {});
  assert.deepEqual(await siteSeen(dir, ["judges:1.4.11", "judges:2.4.3", "judges:9.9.9", "walks:start", "nonsense"]), ["judges:1.4.11"]);
  // A blockade the session process noted on the record counts the same.
  record("b-243", { blockades: [{ origin: "https://www.example.nl", reason: "refused", at: new Date().toISOString(), until: null, url: home, status: 403 }] });
  assert.deepEqual(await siteSeen(dir, ["judges:2.4.3"]), ["judges:2.4.3"]);
  // A command that measured after the blockade went through: the site answers, and the earlier blockade says nothing about the end of it.
  record("b-1411", {});
  assert.deepEqual(await siteSeen(dir, ["judges:1.4.11"]), []);
});
