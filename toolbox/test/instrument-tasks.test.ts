import assert from "node:assert/strict";
import { coveredPage, coveredRun } from "./fixtures/covered-run.ts";
import { readDossierInFull } from "./fixtures/dossier-reads.ts";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { briefPending, checkInstrumentVerdict, checkWalk, instrumentPending, instrumentTasks, loadInstrumentIndex, PROCEDURE_HEADING, recordAttempts, skip, walkWidthFor } from "../src/commands/instrument-tasks.ts";
import { useFactor } from "../src/lib/budget.ts";
import { sha256 } from "../src/lib/canonical.ts";
import { resolveCriterion } from "../src/lib/evaluation.ts";
import type { RunData } from "../src/lib/rundata.ts";
import type { Verdict } from "../src/lib/verdict.ts";
import { criterionById } from "../src/lib/wcag.ts";
import { tempDir } from "./temp-dir.ts";

const dir = tempDir("loep-tasks-");
after(() => rmSync(dir, { recursive: true, force: true }));

const HOME = "https://site.test/";
const CONTACT = "https://site.test/contact/";
// The least of a run that task generation reads: two pages, a site model with a type for each.
const run = coveredRun([coveredPage("P1", HOME), coveredPage("P2", CONTACT)], {
  dir,
  inventory: { baseUrl: HOME } as unknown as RunData["inventory"],
  writes: null,
  siteModel: {
    version: 1,
    baseUrl: HOME,
    pageTypes: [
      { id: "start", descriptionNl: "De startpagina.", representative: HOME, pages: [HOME] },
      { id: "contact", descriptionNl: "De contactpagina.", representative: CONTACT, pages: [CONTACT] },
    ],
    blockers: [{ id: "cookies", kind: "cookie-banner", descriptionNl: "Cookiemelding onderaan.", recipe: "blocker-cookies", postcondition: { kind: "gone", selector: "#melding" } }],
    components: [{ id: "menu", type: "menu", descriptionNl: "Hoofdmenu achter een knop.", pageTypes: ["start"], viewport: { maxWidth: 767 }, recipe: "component-menu", postcondition: null }],
    processes: [{ id: "contact", descriptionNl: "Contactformulier ingevuld, niet verstuurd.", recipe: "process-contact", postcondition: { kind: "url-contains", text: "contact" } }],
    frames: [],
    notesNl: [],
  },
});
const options = { run, only: ["1.4.3", "1.4.11"], buildDossier: () => ({ legend: { P1: {}, P2: {} }, evidence: { contrast: {} } }) };

const write = (path: string, value: unknown): void => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), typeof value === "string" ? value : JSON.stringify(value));
};
let made = 0;
/** A recorded observation, as a session writes it. */
function observe(session: string, command: string): string {
  const id = `${session}-${String(++made).padStart(4, "0")}`;
  write(join("observations", session, `${String(made).padStart(4, "0")}.json`), { id, command, error: null, state: { id: "s1", start: { url: HOME }, steps: [] }, target: command === "contrast" ? { path: ["#kop > h1"] } : null, page: { url: HOME }, result: {} });
  return id;
}

write("sample.json", { items: [{ url: HOME }, { url: CONTACT }] });

/** A task names the work folder of its own session, and the command that wrote the task made it. */
function namesItsWorkDir(prompt: string, session: string): void {
  const workDir = join(dir, "werk", session);
  assert.ok(prompt.includes(`werkmap: \`${workDir}\``), `the task names ${workDir} as its work folder`);
  assert.ok(prompt.includes(`eigen sessienaam mee, \`--session ${session}\``), "the task says to give its own session in every command");
  assert.ok(prompt.includes(`\`<scratchpad>/${session}/\``), "outside the run, the folder carries the session too");
  assert.ok(existsSync(workDir), `${workDir} is there before the agent starts`);
}
write(join("recipes", "process-contact.json"), { start: { url: HOME }, steps: [{ command: "goto", args: [CONTACT] }] });

const finding = (key: string, evidence: string[]): Verdict["findings"][number] => ({ key, titleNl: "Kop te licht op de foto", observedNl: "Wit op lichtgroen, 1,2 op 1.", impactNl: "Slechtzienden lezen de kop niet.", fixNl: "Leg een donkere laag onder de tekst.", severity: "hoog", owner: "design", component: null, locations: [{ page: "P1", where: "#kop > h1", wholePage: true }], pagesAffected: "gemeten op P1", evidence });
const seen = (evidence: string[]): Verdict["observations"][number] => ({ checkedNl: "Tekst op de startpagina", howNl: "Contrast gemeten op de kop", observedNl: "1,2 op 1 bij een eis van 3", evidence, ruling: "noIssue" });

test("a run with a site model starts with a walk per page type and a judge task per criterion", async () => {
  assert.deepEqual(await instrumentTasks(dir, options), { walks: 2, judges: 2, verifiers: 0, finishers: 0 });
  const index = await loadInstrumentIndex(dir);
  assert.deepEqual(index.walks.map((walk) => [walk.pageType, walk.page, walk.session]), [["start", "P1", "r-start"], ["contact", "P2", "r-contact"]]);
  const start = readFileSync(join(dir, "rondgang", "start.md"), "utf8");
  const contact = readFileSync(join(dir, "rondgang", "contact.md"), "utf8");
  assert.doesNotMatch(start + contact, /\{\{\w+\}\}/, "no placeholder is left");
  assert.match(start, /Over de pagina ligt: Cookiemelding onderaan/);
  assert.match(start, /`component-menu`.*--width 360/);
  assert.doesNotMatch(start, /process-contact/, "a process belongs to the walk of the page type it goes to");
  assert.match(contact, /`process-contact`/);
  namesItsWorkDir(start, "r-start");
  namesItsWorkDir(contact, "r-contact");
  const judge = readFileSync(join(dir, "tasks", "1.4.3", "beoordeel.md"), "utf8");
  assert.doesNotMatch(judge, /\{\{\w+\}\}/);
  namesItsWorkDir(judge, "b-143");
  // 1.4.3 is a criterion whose judges ended on their budget in every measured run: it gets twice the floor.
  assert.equal(useFactor("judge", "1.4.3"), 2);
  assert.match(judge, /session start --run \S+ --session b-143 --max-commands 160 --max-minutes 60 /, "the budget in the prompt is the computed one, and the one the session is started with");
  assert.match(judge, /session extend --run \S+ --session b-143 --reason /, "the task says how to extend");
  assert.deepEqual([index.tasks.find((task) => task.criterion === "1.4.3")!.judge.maxCommands, index.tasks.find((task) => task.criterion === "1.4.3")!.judge.maxMinutes], [160, 60]);
  assert.match(judge, /check-verdict --run \S+ --criterion 1\.4\.3 --round judge/);
  assert.equal(index.tasks.every((task) => task.verify === null), true);
  const pending = await instrumentPending(dir);
  assert.equal(pending.phase, "walks");
  assert.deepEqual(pending.walks.map((walk) => walk.pageType).sort(), ["contact", "start"]);
  const taskSizes = pending.walks.map((walk) => statSync(walk.task).size);
  assert.deepEqual(taskSizes, [...taskSizes].sort((a, b) => b - a), "the walks come longest first");
  assert.deepEqual(pending.judges, [], "judges wait for the walks");
});

test("654: a walk opens a component at the width its recipe was recorded at, and says so when the recipe starts on another page type", async () => {
  const narrowRun = tempDir("loep-tasks-narrow-");
  try {
    writeFileSync(join(narrowRun, "sample.json"), JSON.stringify({ items: [{ url: HOME }, { url: CONTACT }] }));
    mkdirSync(join(narrowRun, "recipes"));
    writeFileSync(join(narrowRun, "recipes", "process-contact.json"), JSON.stringify({ start: { url: HOME }, steps: [{ command: "goto", args: [CONTACT] }] }));
    // A button that is only there below 340 pixels, on both page types, recorded on the start page at 320.
    writeFileSync(join(narrowRun, "recipes", "component-more.json"), JSON.stringify({ start: { url: HOME, width: 320, height: 740 }, steps: [{ command: "click", args: [] }] }));
    const more = { id: "more", type: "menu", descriptionNl: "Knop met drie puntjes.", pageTypes: ["start", "contact"], viewport: { maxWidth: 339 }, recipe: "component-more", postcondition: null };
    await instrumentTasks(narrowRun, { ...options, run: { ...run, dir: narrowRun, siteModel: { ...run.siteModel!, components: [more] } } as unknown as RunData });
    const line = (type: string): string => readFileSync(join(narrowRun, "rondgang", `${type}.md`), "utf8").split("\n").find((entry) => entry.startsWith("- `component-more`"))!;
    assert.match(line("start"), /tot 339 pixels breed: open met `--width 320`\.$/, "the width of the recording, and nothing about another page type");
    assert.match(line("contact"), /open met `--width 320`\. Het recept is opgenomen op een pagina van een ander paginatype\. .*zelf op 320 pixels breed.*`state save rondgang-<naam>`/);
    assert.doesNotMatch(line("start") + line("contact"), /--width 360/);
  } finally {
    rmSync(narrowRun, { recursive: true, force: true });
  }
  assert.equal(walkWidthFor({ maxWidth: 339 }, undefined), 339, "without a recording: a width at which the component exists");
  assert.equal(walkWidthFor({ maxWidth: 767 }, undefined), 360);
  assert.equal(walkWidthFor({ maxWidth: 339 }, 360), 339, "a recording outside the limits is not followed");
  assert.equal(walkWidthFor({ minWidth: 400, maxWidth: 600 }, undefined), 400);
});

test("tasks refuses to write judgments while the sweep of the round is not complete (#765)", async () => {
  const sweepDir = tempDir("loep-tasks-sweep-");
  try {
    const siteModel = { ...run.siteModel!, pageTypes: run.siteModel!.pageTypes.filter((type) => type.id === "start") };
    const covered = (extra: Record<string, unknown> = {}): RunData => coveredRun([coveredPage("P1", HOME, extra)], { dir: sweepDir, inventory: { baseUrl: HOME } as unknown as RunData["inventory"], writes: null, siteModel });
    const buildDossier = (): { legend: Record<string, unknown>; evidence: Record<string, unknown> } => ({ legend: { P1: {} }, evidence: { contrast: {} } });
    // A complete sweep: the judgment tasks are written.
    assert.deepEqual(await instrumentTasks(sweepDir, { run: covered(), only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
    const before = readFileSync(join(sweepDir, "tasks", "index.json"), "utf8");
    // A page without the order measured wide and at 320 pixels: the sweep of this round is not complete.
    const incomplete = covered({ order: undefined, order320: undefined });
    const pending = await instrumentPending(sweepDir, { run: incomplete });
    assert.match(pending.sweepIncomplete ?? "", /^de veegronde van deze ronde is nog niet af: op 1 pagina ontbreken metingen \(P1\)\. Draai sweep opnieuw en daarna tasks$/);
    assert.deepEqual([pending.walks, pending.judges, pending.verifiers, pending.finishers], [[], [], [], []], "no agent is offered work on an unfinished sweep");
    await assert.rejects(instrumentTasks(sweepDir, { run: incomplete, only: ["1.4.3"], buildDossier }), (error: Error) => error.message.startsWith("de veegronde van deze ronde is nog niet af: op 1 pagina ontbreken metingen (P1). Draai sweep opnieuw en daarna tasks. Een beoordeling op de metingen van nu zou vervallen zodra de veegronde iets schrijft"));
    assert.equal(readFileSync(join(sweepDir, "tasks", "index.json"), "utf8"), before, "the refusal writes no task and leaves the earlier index as it was");
    // The same run with the measurement there: the tasks are written again.
    assert.deepEqual(await instrumentTasks(sweepDir, { run: covered(), only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
  } finally {
    rmSync(sweepDir, { recursive: true, force: true });
  }
});

test("tasks writes when the gate turned the missing measurement into a limitation (#765)", async () => {
  const gateDir = tempDir("loep-tasks-gate-");
  try {
    const siteModel = { ...run.siteModel!, pageTypes: run.siteModel!.pageTypes.filter((type) => type.id === "start") };
    const covered = (extra: Record<string, unknown> = {}): RunData => coveredRun([coveredPage("P1", HOME, extra)], { dir: gateDir, inventory: { baseUrl: HOME } as unknown as RunData["inventory"], writes: null, siteModel });
    const buildDossier = (): { legend: Record<string, unknown>; evidence: Record<string, unknown> } => ({ legend: { P1: {} }, evidence: { contrast: {} } });
    assert.deepEqual(await instrumentTasks(gateDir, { run: covered(), only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
    const incomplete = covered({ order: undefined, order320: undefined });
    await assert.rejects(instrumentTasks(gateDir, { run: incomplete, only: ["1.4.3"], buildDossier }), /de veegronde van deze ronde is nog niet af/);
    // The gate gave up on this gap after every return and named it in gate.json: the run goes on with it, so tasks does too.
    writeFileSync(join(gateDir, "gate.json"), JSON.stringify({ limitations: [{ check: "coverage", page: "P1", url: HOME, state: "default", measured: { missing: ["orderComparedWide", "orderCompared320"] }, missingNl: "De veegronde mat dit na de laatste verkenning nog steeds niet." }] }));
    assert.equal((await instrumentPending(gateDir, { run: incomplete })).sweepIncomplete, undefined);
    assert.deepEqual(await instrumentTasks(gateDir, { run: incomplete, only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
  } finally {
    rmSync(gateDir, { recursive: true, force: true });
  }
});

test("a gate limitation covers only the measurement it gave up on (#765)", async () => {
  const limitDir = tempDir("loep-tasks-limit-");
  try {
    const siteModel = { ...run.siteModel!, pageTypes: run.siteModel!.pageTypes.filter((type) => type.id === "start") };
    const covered = (pageExtra: Record<string, unknown> = {}, runExtra: Partial<RunData> = {}): RunData => coveredRun([coveredPage("P1", HOME, pageExtra)], { dir: limitDir, inventory: { baseUrl: HOME } as unknown as RunData["inventory"], writes: null, siteModel, ...runExtra });
    const buildDossier = (): { legend: Record<string, unknown>; evidence: Record<string, unknown> } => ({ legend: { P1: {} }, evidence: { contrast: {} } });
    const limit = (entry: Record<string, unknown>): void => writeFileSync(join(limitDir, "gate.json"), JSON.stringify({ limitations: [entry] }));
    // The gate gave up on the order measurement of this page, not on every measurement of it: the text spacing still misses.
    limit({ check: "coverage", page: "P1", url: HOME, state: "default", measured: { missing: ["orderComparedWide", "orderCompared320"] }, missingNl: "De orde is niet vergeleken." });
    await assert.rejects(instrumentTasks(limitDir, { run: covered({ spacedText: undefined }), only: ["1.4.3"], buildDossier }), /de veegronde van deze ronde is nog niet af/);
    // The measurement it does name passes.
    assert.deepEqual(await instrumentTasks(limitDir, { run: covered({ order: undefined, order320: undefined }), only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
    // A stage the gate gave up on does not exempt another stage: contrast missing is no reason to accept states missing.
    limit({ check: "sweep-complete", page: null, url: null, state: "default", measured: { stage: "contrast" }, missingNl: "De contrastmeting heeft niet gedraaid." });
    await assert.rejects(instrumentTasks(limitDir, { run: covered({}, { states: null }), only: ["1.4.3"], buildDossier }), /de interactieproef \(states\) heeft niet gedraaid/);
    assert.deepEqual(await instrumentTasks(limitDir, { run: covered({}, { contrast: null }), only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
    // A limitation written by the previous release has no measured on it. It still lets the run it approved through,
    // or an upgrade would pause a run that the gate already finished (#765, review).
    limit({ check: "sweep-complete", page: null, url: null, state: "default", missingNl: "Na 2 keer terug naar de verkenner nog open: De contrastmeting heeft niet gedraaid." });
    assert.deepEqual(await instrumentTasks(limitDir, { run: covered({}, { contrast: null }), only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
    // Two probes without another field are still two measurements: one limitation does not cover the other.
    const base = covered();
    const pointerKinds = { ...base, states: { ...base.states!, hoverCoverage: { ...base.states!.hoverCoverage!, kinds: undefined } } } as RunData;
    limit({ check: "coverage", page: null, url: null, state: "default", measured: { probe: "pointerKinds" }, missingNl: "De proef per soort is niet gedaan." });
    assert.deepEqual(await instrumentTasks(limitDir, { run: pointerKinds, only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
    const noSingleKeys = { ...base, states: { ...base.states!, singleKeys: undefined } } as unknown as RunData;
    await assert.rejects(instrumentTasks(limitDir, { run: noSingleKeys, only: ["1.4.3"], buildDossier }), /de veegronde van deze ronde is nog niet af/);
  } finally {
    rmSync(limitDir, { recursive: true, force: true });
  }
});

test("an accepted gap matches the address of the page, as the gate matches it (#765)", async () => {
  const acceptedDir = tempDir("loep-tasks-accepted-");
  try {
    const siteModel = {
      ...run.siteModel!,
      pageTypes: run.siteModel!.pageTypes.filter((type) => type.id === "start"),
      acceptedGaps: [{ check: "coverage", page: HOME, reasonNl: "Deze meting lukt op deze pagina niet.", observation: "r-0001", decidedBy: "persoon" }],
    };
    const covered = (extra: Record<string, unknown> = {}): RunData => coveredRun([coveredPage("P1", HOME, extra)], { dir: acceptedDir, inventory: { baseUrl: HOME } as unknown as RunData["inventory"], writes: null, siteModel: siteModel as unknown as RunData["siteModel"] });
    const buildDossier = (): { legend: Record<string, unknown>; evidence: Record<string, unknown> } => ({ legend: { P1: {} }, evidence: { contrast: {} } });
    // The gap names the page as P1; the accepted gap and the gate name its address. The address decides.
    assert.deepEqual(await instrumentTasks(acceptedDir, { run: covered({ order: undefined, order320: undefined }), only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
  } finally {
    rmSync(acceptedDir, { recursive: true, force: true });
  }
});

test("tasks refuses when a stage of the sweep did not run or a page was not measured (#765)", async () => {
  const stageDir = tempDir("loep-tasks-stage-");
  try {
    const siteModel = { ...run.siteModel!, pageTypes: run.siteModel!.pageTypes.filter((type) => type.id === "start") };
    const covered = (extra: Partial<RunData> = {}): RunData => coveredRun([coveredPage("P1", HOME)], { dir: stageDir, inventory: { baseUrl: HOME } as unknown as RunData["inventory"], writes: null, siteModel, ...extra });
    const buildDossier = (): { legend: Record<string, unknown>; evidence: Record<string, unknown> } => ({ legend: { P1: {} }, evidence: { contrast: {} } });
    assert.deepEqual(await instrumentTasks(stageDir, { run: covered(), only: ["1.4.3"], buildDossier }), { walks: 1, judges: 1, verifiers: 0, finishers: 0 });
    const refuse = (run: RunData, said: RegExp): Promise<void> => assert.rejects(instrumentTasks(stageDir, { run, only: ["1.4.3"], buildDossier }), (error: Error) => said.test(error.message));
    // A stage that never ran leaves nothing to judge on, even when every page has its measurements.
    await refuse(covered({ contrast: null }), /de contrastmeting \(contrast\) heeft niet gedraaid/);
    await refuse(covered({ states: null }), /de interactieproef \(states\) heeft niet gedraaid/);
    await refuse(covered({ siteStates: null }), /de toestanden daaruit zijn niet vastgelegd/);
    // A page collect could not measure is not in the run at all, so its absence has to be named.
    await refuse(
      covered({ collectFailed: [{ label: "P2", item: { url: CONTACT, kind: "structured", status: null, slug: "P2" }, error: "geen antwoord binnen 30 seconden" }] as NonNullable<RunData["collectFailed"]> }),
      /1 pagina is niet gemeten \(P2\)/,
    );
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
});

test("pending names an unfinished sweep on a run that collect left half-written (#765)", async () => {
  const halfDir = tempDir("loep-tasks-half-");
  try {
    mkdirSync(join(halfDir, "pages", "home"), { recursive: true });
    mkdirSync(join(halfDir, "tasks"), { recursive: true });
    writeFileSync(join(halfDir, "tasks", "index.json"), JSON.stringify({ flow: "instrumenten", templates: {}, withoutProcedure: [], only: [], walks: [], tasks: [] }));
    // Inventory and sample are there, but collect stopped before the first probe: loadRun cannot read the page.
    writeFileSync(join(halfDir, "inventory.json"), JSON.stringify({ baseUrl: HOME }));
    writeFileSync(join(halfDir, "sample.json"), JSON.stringify({ items: [{ url: HOME, slug: "home", kind: "structured", status: 200 }] }));
    const pending = await instrumentPending(halfDir);
    assert.match(pending.sweepIncomplete ?? "", /^de veegronde van deze ronde is nog niet af: de metingen zijn nog niet te lezen\. Draai sweep opnieuw en daarna tasks$/);
    assert.deepEqual([pending.walks, pending.judges, pending.verifiers, pending.finishers], [[], [], [], []]);
    await assert.rejects(instrumentTasks(halfDir, { only: ["1.4.3"] }), (error: Error) => error.message === "de veegronde van deze ronde is nog niet af: de metingen zijn nog niet te lezen. Draai sweep opnieuw en daarna tasks");
  } finally {
    rmSync(halfDir, { recursive: true, force: true });
  }
});

test("a corrupt inventory is not reported as an unfinished sweep (#765)", async () => {
  const corruptDir = tempDir("loep-tasks-corrupt-");
  try {
    mkdirSync(join(corruptDir, "pages", "home"), { recursive: true });
    mkdirSync(join(corruptDir, "tasks"), { recursive: true });
    writeFileSync(join(corruptDir, "tasks", "index.json"), JSON.stringify({ flow: "instrumenten", templates: {}, withoutProcedure: [], only: [], walks: [], tasks: [] }));
    writeFileSync(join(corruptDir, "inventory.json"), "{ this is not json");
    writeFileSync(join(corruptDir, "sample.json"), JSON.stringify({ items: [] }));
    // The run cannot be read, but not because the sweep is still writing: the broken file itself is the message.
    await assert.rejects(instrumentPending(corruptDir), (error: Error) => /JSON/.test(error.message) && !/de veegronde/.test(error.message));
    await assert.rejects(instrumentTasks(corruptDir, { only: ["1.4.3"] }), (error: Error) => /JSON/.test(error.message) && !/de veegronde/.test(error.message));
  } finally {
    rmSync(corruptDir, { recursive: true, force: true });
  }
});

test("10: a mail that comes in changes no task, so a verdict on that task stays valid, and the links are not in it", async () => {
  const mailRun = tempDir("loep-tasks-mail-");
  const prompts = ["rondgang/start.md", "rondgang/contact.md", "tasks/1.4.3/beoordeel.md", "tasks/1.4.11/beoordeel.md"];
  const link = (id: string): { id: string; url: string; kind: string } => ({ id, url: `https://site.test/voorkeuren/?token=loepsecret${id}`, kind: "voorkeuren" });
  const state = (links: unknown[]): string => JSON.stringify({ kind: "mailpit", local: true, since: "2026-10-30T09:00:00.000Z", messages: [], links, refusedOrigins: [] });
  try {
    writeFileSync(join(mailRun, "sample.json"), JSON.stringify({ items: [{ url: HOME }, { url: CONTACT }] }));
    writeFileSync(join(mailRun, "manifest.json"), JSON.stringify({ mailbox: { kind: "mailpit", local: true, declaredAt: "2026-10-30T09:00:00.000Z" } }));
    mkdirSync(join(mailRun, "recipes"));
    writeFileSync(join(mailRun, "recipes", "process-contact.json"), JSON.stringify({ start: { url: HOME }, steps: [{ command: "goto", args: [CONTACT] }] }));
    const mailOptions = { ...options, run: { ...run, dir: mailRun } as unknown as RunData };
    const hashes = (): string[] => prompts.map((path) => sha256(readFileSync(join(mailRun, path))));

    writeFileSync(join(mailRun, "mailbox.json"), state([]));
    await instrumentTasks(mailRun, mailOptions);
    const before = hashes();
    const text = readFileSync(join(mailRun, prompts[0]!), "utf8");
    assert.match(text, /persoonlijke link uit een e-mail/);
    assert.match(text, /mail links --run \S+/, "the task says where to ask");

    writeFileSync(join(mailRun, "mailbox.json"), state([link("L1")]));
    await instrumentTasks(mailRun, mailOptions);
    assert.deepEqual(hashes(), before, "the first link changes nothing");
    writeFileSync(join(mailRun, "mailbox.json"), state([link("L1"), link("L2")]));
    await instrumentTasks(mailRun, mailOptions);
    assert.deepEqual(hashes(), before, "nor does the next");
    for (const path of prompts) assert.ok(!readFileSync(join(mailRun, path), "utf8").includes("loepsecret"), path);
  } finally {
    rmSync(mailRun, { recursive: true, force: true });
  }
});

test("candidates of a checked walk reach their criterion, by code", async () => {
  const look = observe("r-start", "look");
  write(join("rondgang", "start.json"), { pageType: "start", page: "P1", states: [{ nameNl: "Breed, melding gesloten", evidence: [look] }], candidates: [{ id: "P1-K01", criterion: "1.4.3", page: "P1", where: "kop op de foto", evidence: [look], noteNl: "Witte kop op een lichte foto, moeilijk te lezen.", support: "alleen beeld" }], notWalkedNl: [] });
  assert.deepEqual(await checkWalk(dir, "start"), []);
  // A list that is not there: most often its write was refused in the same batch as the check. The message says where, and to check that write.
  assert.match((await checkWalk(dir, "contact")).join(), /there is no list at \/.*rondgang\/contact\.json: nothing was written there\. Look at what the command or tool that should have written it answered/);
  assert.match((await checkWalk(dir, "nergens")).join(), /no walk for page type "nergens"; this run has walks for "start", "contact"/);
  await skip(dir, { pageType: "contact" }, "De agent leverde twee keer geen geldige lijst.");
  await instrumentTasks(dir, options);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "tasks", "1.4.3", "kandidaten.json"), "utf8")).map((candidate: { id: string }) => candidate.id), ["P1-K01"]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "tasks", "1.4.11", "kandidaten.json"), "utf8")), []);
  const pending = await instrumentPending(dir);
  assert.equal(pending.phase, "judges");
  assert.deepEqual(pending.judges.map((judge) => judge.criterion), ["1.4.3", "1.4.11"]);
  assert.deepEqual(pending.skipped, ["rondgang contact"]);
});

let contrast = "";
test("verifier tasks come when every judge is in, with what other judges handed over", async () => {
  contrast = observe("b-143", "contrast");
  const crop = observe("b-143", "crop");
  const judged: Verdict = {
    criterion: "1.4.3",
    outcome: "failed",
    rule: "R1",
    summaryNl: "De kop op de foto van de startpagina is te licht.",
    observations: [seen(["contrast", contrast])],
    findings: [finding("F1", [contrast]), { ...finding("F2", [crop]), titleNl: "Datum te licht" }],
    candidates: [{ id: "P1-K01", ruling: "finding", finding: "F1", reasonNl: "Gemeten: 1,2 op 1." }],
    crossCandidates: [{ criterion: "1.4.11", page: "P1", where: "rand van het zoekveld", evidence: [crop], noteNl: "De rand van het zoekveld is lichtgrijs op wit." }],
  };
  write(join("verdicts", "1.4.3", "oordeel.json"), judged);
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.3", "judge"), []);
  assert.match((await checkInstrumentVerdict(dir, "1.4.3", "final")).join(), /not written yet/);
  assert.deepEqual(await instrumentTasks(dir, options), { walks: 2, judges: 2, verifiers: 0, finishers: 0 }, "one judge is still out");
  await skip(dir, { criterion: "1.4.11" }, "De agent leverde twee keer geen geldig oordeel.");
  assert.deepEqual(await instrumentTasks(dir, options), { walks: 2, judges: 2, verifiers: 1, finishers: 0 });
  const index = await loadInstrumentIndex(dir);
  const verify = index.tasks.find((task) => task.criterion === "1.4.3")!.verify!;
  assert.equal(verify.maxCommands, (20 + 2 * 5) * useFactor("verify", "1.4.3"), "twenty, and five for each finding to reproduce, times what the verifiers of this criterion used before");
  assert.match(readFileSync(join(dir, verify.prompt), "utf8"), /--session v-143 --max-commands 60 /);
  namesItsWorkDir(readFileSync(join(dir, verify.prompt), "utf8"), "v-143");
  const pending = await instrumentPending(dir);
  assert.equal(pending.phase, "verifiers");
  assert.deepEqual(pending.verifiers.map((entry) => entry.criterion), ["1.4.3"]);
});

test("a cross-candidate is routed to the verifier of the criterion it names", async () => {
  // Now with both judges in: 1.4.11 passes, and its verifier gets what the judge of 1.4.3 saw.
  rmSync(join(dir, "verdicts", "1.4.11", "oordeel.overgeslagen.json"));
  const look = observe("b-1411", "look");
  const measured = observe("b-1411", "contrast");
  const focus = observe("b-1411", "focus");
  write(join("verdicts", "1.4.11", "oordeel.json"), { criterion: "1.4.11", outcome: "passed", rule: "R6", summaryNl: "Randen en pictogrammen steken genoeg af op de bekeken pagina's.", observations: [seen([look, measured, focus])], findings: [] });
  // A pass rests on the dossier: the judge reads the parts the criterion counts on in full, with dossier, in its own session.
  assert.match((await checkInstrumentVerdict(dir, "1.4.11", "judge")).join(), /needs every part of the dossier this criterion counts on read in full with the command dossier in session "b-1411"; not read in full: contrast/);
  readDossierInFull(dir, "v-1411", "1.4.11");
  assert.match((await checkInstrumentVerdict(dir, "1.4.11", "judge")).join(), /not read in full: contrast/, "what another session read does not count");
  readDossierInFull(dir, "b-1411", "1.4.11");
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.11", "judge"), []);
  assert.deepEqual(await instrumentTasks(dir, options), { walks: 2, judges: 2, verifiers: 2, finishers: 0 });
  const index = await loadInstrumentIndex(dir);
  const verify = index.tasks.find((task) => task.criterion === "1.4.11")!.verify!;
  const candidates = JSON.parse(readFileSync(join(dir, verify.candidates), "utf8")) as { id: string; where: string }[];
  assert.deepEqual(candidates.map((candidate) => [candidate.id, candidate.where]), [["X143-01", "rand van het zoekveld"]]);
  assert.equal(verify.maxCommands, (20 + 3 + 30) * useFactor("verify", "1.4.11"), "three for the candidate to rule on, thirty to attack a pass, times what the verifiers of this criterion used before");
});

test("a final verdict is checked against the judge, and a changed observation makes both stale", async () => {
  const again = observe("v-143", "contrast");
  const final: Verdict = {
    criterion: "1.4.3",
    outcome: "failed",
    rule: "R1",
    summaryNl: "De kop op de foto is opnieuw gemeten en blijft te licht.",
    observations: [seen([again])],
    findings: [finding("F1", [again])],
    candidates: [{ id: "P1-K01", ruling: "finding", finding: "F1", reasonNl: "Opnieuw gemeten: 1,2 op 1." }],
    verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: true, evidence: [again] }, { key: "F2", reproduced: false, evidence: [again], dropped: "notReproduced", reasonNl: "Op een verse pagina meet de datum 4,6 op 1." }] },
  };
  write(join("verdicts", "1.4.3", "final.json"), final);
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.3", "final"), []);
  assert.deepEqual((await instrumentPending(dir)).verifiers.map((entry) => entry.criterion), ["1.4.11"]);

  // What a verdict cites is part of what it was reached with.
  const [, nr] = /-(\d+)$/.exec(contrast)!;
  const path = join("observations", "b-143", `${nr}.json`);
  const original = readFileSync(join(dir, path), "utf8");
  write(path, original.replace('"result":{}', '"result":{"changed":true}'));
  const stale = await instrumentPending(dir);
  assert.equal(stale.phase, "judges");
  assert.deepEqual(stale.judges.map((judge) => judge.criterion), ["1.4.3"]);
  write(path, original);
  assert.equal((await instrumentPending(dir)).phase, "verifiers");

  // The evaluation keeps the finding that was dropped, with its reason.
  const judge = JSON.parse(readFileSync(join(dir, "verdicts", "1.4.3", "oordeel.json"), "utf8")) as Verdict;
  const result = resolveCriterion({ criterion: criterionById("1.4.3")!, verdicts: { a: judge, final }, procedure: null, provenance: { dossierSha256: null, verdictSha256: {} } }, "SITE");
  assert.equal(result.outcome, "failed");
  assert.deepEqual(result.findings.map((entry) => entry.titleNl), ["Kop te licht op de foto"]);
  assert.deepEqual(result.dropped, [{ key: "F2", titleNl: "Datum te licht", locations: [{ page: "P1", where: "#kop > h1", wholePage: true }], reason: "notReproduced", reasonNl: "Op een verse pagina meet de datum 4,6 op 1.", belongsTo: null }]);
  assert.deepEqual(result.droppedNl, ["Datum te licht (P1): niet bevestigd. Op een verse pagina meet de datum 4,6 op 1."]);
});

test("a drop on the norm is checked against the procedure the verifier's task gave", async () => {
  const index = await loadInstrumentIndex(dir);
  const verify = index.tasks.find((task) => task.criterion === "1.4.3")!.verify!;
  const prompt = readFileSync(join(dir, verify.prompt), "utf8");
  assert.ok(prompt.includes(PROCEDURE_HEADING), "the template gives the procedure under the heading the check looks for");
  const final = JSON.parse(readFileSync(join(dir, verify.output), "utf8")) as Verdict;
  const again = final.verification!.findings[0]!.evidence[0]!;
  const dropAs = (reasonNl: string): Verdict => ({ ...final, verification: { judgeOutcome: "failed", findings: [final.verification!.findings[0]!, { key: "F2", reproduced: false, evidence: [again], dropped: "notSupported", reasonNl }] } });
  write(verify.output, dropAs("De datum hoort bij de merknaam in de kop, dus het lichte grijs mag."));
  assert.match((await checkInstrumentVerdict(dir, "1.4.3", "final")).join(), /a finding dropped as notSupported rests on the procedure/);
  write(verify.output, dropAs("De datum hoort bij de merknaam in de kop; de procedure zegt: \u201eUitgezonderd zijn tekst in een uitgeschakeld bedieningselement\u201d en \u201etekst in een logo of merknaam\u201d."));
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.3", "final"), []);

  // The rule named has to give the outcome, by the same procedure text.
  write(verify.output, { ...final, rule: "R99" });
  assert.match((await checkInstrumentVerdict(dir, "1.4.3", "final")).join(), /the procedure has no decision rule R99/);

  // Moved to another criterion with the passage that places it there: only to a criterion in the run (#811). One its judge failed
  // takes it too: no round there may decide on it, but the evaluation then keeps it there as a finding (#817).
  const cross = { criterion: "1.4.11", page: "P1", where: "rand om de kop", evidence: [again], noteNl: "De rand om de kop is lichtgrijs op wit." };
  const moveTo = (belongsTo: string): Verdict => ({ ...final, crossCandidates: [{ ...cross, criterion: belongsTo }], verification: { judgeOutcome: "failed", findings: [final.verification!.findings[0]!, { key: "F2", reproduced: false, evidence: [again], dropped: "wrongCriterion", belongsTo, reasonNl: "Het gaat om de rand; de procedure zegt \u201eContrast van randen, pictogrammen en de focusaanduiding hoort bij 1.4.11\u201d." }] } });
  write(verify.output, moveTo("1.4.11"));
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.3", "final"), [], "the judge of 1.4.11 passed: its verifier rules on what is passed on");
  write(verify.output, moveTo("1.4.5"));
  assert.match((await checkInstrumentVerdict(dir, "1.4.3", "final")).join(), /criterion 1\.4\.5 is not in this run/);
  const judgePath = join(dir, "verdicts", "1.4.11", "oordeel.json");
  const passedJudge = readFileSync(judgePath, "utf8");
  const shown = observe("b-1411", "contrast");
  write(join("verdicts", "1.4.11", "oordeel.json"), { criterion: "1.4.11", outcome: "failed", rule: "R1", summaryNl: "De rand van het zoekveld steekt te weinig af op de startpagina.", observations: [seen([shown])], findings: [finding("F1", [shown])] });
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.11", "judge"), []);
  write(verify.output, moveTo("1.4.11"));
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.3", "final"), [], "the judge of 1.4.11 failed: the finding still stays one");
  writeFileSync(judgePath, passedJudge);
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.11", "judge"), []);
  write(verify.output, final);
  assert.deepEqual(await checkInstrumentVerdict(dir, "1.4.3", "final"), []);
});

test("a task that has to be done again gets a session of its own", async () => {
  // Other evidence: every verdict is stale. The sessions that judged and verified have used their budget.
  await instrumentTasks(dir, { ...options, buildDossier: () => ({ legend: { P1: {}, P2: {} }, evidence: { contrast: { remeasured: true } } }) });
  const index = await loadInstrumentIndex(dir);
  const task = index.tasks.find((entry) => entry.criterion === "1.4.3")!;
  assert.equal(task.judge.session, "b-143-2");
  assert.match(readFileSync(join(dir, task.judge.prompt), "utf8"), /--session b-143-2 /);
  namesItsWorkDir(readFileSync(join(dir, task.judge.prompt), "utf8"), "b-143-2");
  assert.equal(index.walks.find((walk) => walk.pageType === "start")!.session, "r-start", "a walk that still stands keeps its session");
  assert.equal(index.tasks.find((entry) => entry.criterion === "1.4.11")!.judge.session, "b-1411-2");
  // The old verdict cannot be passed off as the new attempt: its findings rest on the old session.
  assert.match((await checkInstrumentVerdict(dir, "1.4.3", "judge")).join(), /a finding needs at least one observation of session "b-143-2"/);
  // Asking again before anyone started changes nothing.
  await instrumentTasks(dir, { ...options, buildDossier: () => ({ legend: { P1: {}, P2: {} }, evidence: { contrast: { remeasured: true } } }) });
  assert.equal((await loadInstrumentIndex(dir)).tasks.find((entry) => entry.criterion === "1.4.3")!.judge.session, "b-143-2");
});

test("an agent that could not see the images writes so in a fixed field: the check refuses it, the task stays open and pending says why (#800)", async () => {
  const notSeen = { imagesNotSeenNl: "De schermafbeelding pages/P1/screenshot-light.png kwam binnen als tekst, niet als beeld." };
  const index = await loadInstrumentIndex(dir);
  const judge = index.tasks.find((entry) => entry.criterion === "1.4.3")!.judge;
  // A failure counts no more than a pass: the agent did not look.
  const look = observe(judge.session, "look");
  write(judge.output, { criterion: "1.4.3", outcome: "failed", rule: "R1", summaryNl: "Te licht.", observations: [seen([look])], findings: [finding("F1", [look])], ...notSeen });
  const problems = await checkInstrumentVerdict(dir, "1.4.3", "judge");
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /^je schreef in imagesNotSeenNl dat je een afbeelding niet kon zien\. Dit antwoord telt daarom niet/);
  // An empty field is no claim.
  write(judge.output, { criterion: "1.4.3", outcome: "failed", rule: "R1", summaryNl: "Te licht.", observations: [seen([look])], findings: [finding("F1", [look])], imagesNotSeenNl: "" });
  assert.ok(!(await checkInstrumentVerdict(dir, "1.4.3", "judge")).some((problem) => /imagesNotSeenNl/.test(problem)));
  write(judge.output, notSeen);
  const pending = await instrumentPending(dir);
  assert.ok(pending.judges.some((entry) => entry.criterion === "1.4.3"), "the task stays open");
  assert.match(pending.imagesNotSeen!, /^een agent kon de afbeeldingen niet zien: beoordeling 1\.4\.3 \("De schermafbeelding pages\/P1\/screenshot-light\.png kwam binnen als tekst, niet als beeld\."\)\. Zet een model in dat afbeeldingen ziet, verwijder dat antwoord \(.*verdicts\/1\.4\.3\/oordeel\.json\) en start de werkstroom opnieuw$/);
  assert.equal(briefPending(pending).imagesNotSeen, pending.imagesNotSeen, "the workflow gets it from the brief form");
  assert.ok(pending.noteNl.startsWith(pending.imagesNotSeen!));
  // The agent came back, but it did not get to try: no attempt.
  const before = (await loadInstrumentIndex(dir)).attempts?.["judges:1.4.3"] ?? 0;
  await recordAttempts(dir, ["judges:1.4.3"]);
  assert.equal((await loadInstrumentIndex(dir)).attempts?.["judges:1.4.3"] ?? 0, before);
  rmSync(join(dir, judge.output));
  assert.equal((await instrumentPending(dir)).imagesNotSeen, undefined, "gone once a person took the answer away");
  await recordAttempts(dir, ["judges:1.4.3"]);
  assert.equal((await loadInstrumentIndex(dir)).attempts?.["judges:1.4.3"], before + 1, "an agent that came back without the field is an attempt as before");

  // A walk the same way.
  const walk = index.walks.find((entry) => entry.pageType === "start")!;
  write(walk.output, { pageType: "start", page: "P1", states: [], candidates: [], notWalkedNl: [], ...notSeen });
  assert.match((await checkWalk(dir, "start")).join(), /^je schreef in imagesNotSeenNl/);
  assert.match((await instrumentPending(dir)).imagesNotSeen!, /^een agent kon de afbeeldingen niet zien: rondgang start /);
});
