import assert from "node:assert/strict";
import { test } from "node:test";
import { dossierCandidates, POINTING_LISTS, RULED_ELSEWHERE } from "../src/lib/dossier-candidates.ts";
import { ROW_NATURE_PATHS } from "../src/lib/row-nature.ts";
import type { RunData } from "../src/lib/rundata.ts";
import { indexObservations, validateJudgeVerdict, type JudgeContext, type ObservationRecordLike } from "../src/lib/verdict.ts";

/** Every list of the dossier that points at a defect is a candidate for the judge of that dossier, and every row gets a ruling. */

const page = (label: string) => ({ label, dir: `pages/${label}`, item: { url: `http://site.test/${label}` } });
const run = { pages: [page("P01"), page("P02")], siteStates: { states: [{ id: "component-menu", url: "http://site.test/P02", reached: true }] } } as unknown as RunData;
const target = (name: string, firstPage: string) => ({ tag: "a", name, size: "18x18", spacing: 'te dicht bij a "B"', pages: firstPage, firstPage, aard: "meting" });

test("a list with measured rows is one candidate, with every row", () => {
  const [candidate, ...rest] = dossierCandidates(run, "2.5.8", { targetSize: { smallerThanMinimum: [target("Vorige", "P01"), target("Volgende", "P02")], at320: { smallerThanMinimum: [] } } });
  assert.deepEqual(rest, []);
  assert.equal(candidate!.id, "S-R05");
  assert.equal(candidate!.page, "P01");
  assert.deepEqual(candidate!.rows, [
    { nr: 1, where: "P01: Vorige", pages: ["P01"] },
    { nr: 2, where: "P02: Volgende", pages: ["P02"] },
  ]);
  assert.equal(candidate!.support, "gemeten");
  assert.deepEqual(candidate!.evidence, ["pages/P01/screenshot-light.png"]);
});

test("a row of a state is at the page the state was opened on, and says which state", () => {
  const [candidate] = dossierCandidates(run, "2.5.8", { targetSize: { smallerThanMinimum: [], states: [{ state: "component-menu", smallerThanMinimum: [{ tag: "a", name: "Sluiten" }] }] } });
  assert.equal(candidate!.id, "S-R07", "the number belongs to the list, whatever the other lists hold");
  assert.equal(candidate!.page, "P02");
  assert.equal(candidate!.where, "component-menu: Sluiten");
});

test("a row that stands on every page is at the first", () => {
  const [candidate] = dossierCandidates(run, "1.4.11", { uiContrast: { focusIndicators: { below3to1: [{ tag: "a", name: "Home", ratio: 1.8, pages: "alle 2 pagina's" }] } } });
  assert.equal(candidate!.page, "P01");
});

test("a row goes to its own criterion only, and a dossier without the list has none", () => {
  assert.deepEqual(dossierCandidates(run, "2.4.7", { uiContrast: { focusIndicators: { below3to1: [{ tag: "a", name: "Home", ratio: 1.8, pages: "P01" }] } } }), []);
  assert.deepEqual(dossierCandidates(run, "2.5.8", {}), []);
  assert.deepEqual(dossierCandidates(run, "1.4.3", { contrast: { examined: false, note: "niet gemeten" } }), []);
});

test("what the norm allows is no candidate", () => {
  const none = (criterion: string, evidence: Record<string, unknown>, message: string): void => assert.deepEqual(dossierCandidates(run, criterion, evidence), [], message);
  const reflow = (scrollWidth: number, ...tags: string[]) => ({ reflow: { pagesWithHorizontalScroll: [{ page: "P01", scrollWidth, viewportWidth: 320, pastEdge: tags.map((tag) => ({ tag, text: "x", where: tag })) }] } });
  none("1.4.10", reflow(363, "caption", "th", "td"), "a table may scroll in two directions");
  none("1.4.10", reflow(325, "h1"), "a few pixels are for the judge");
  assert.equal(dossierCandidates(run, "1.4.10", reflow(746, "td", "h2")).length, 1);
  assert.equal(dossierCandidates(run, "1.4.10", reflow(746)).length, 1, "nothing known past the edge is not a table");
  const press = (extra: object) => ({ pointer: { downEventProbe: { actedOnDown: [{ page: "P01", kind: "button", control: "Verwijderen", changeOnDown: "tekst weg", ...extra }] } } });
  none("2.5.2", press({ undoneByReleasingElsewhere: true }), "letting go elsewhere undid it");
  none("2.5.2", press({ kind: "select" }), "a list of the browser opens on pressing");
  assert.equal(dossierCandidates(run, "2.5.2", press({ undoneByReleasingElsewhere: false })).length, 1);
  const presses = (...rows: object[]) => ({ pointer: { downEventProbe: { actedOnDown: rows } } });
  const closes = { page: "P01", state: "component-menu", kind: "a", changeOnDown: "tekst verdwenen: \"Uitleg\"", details: { onDown: { appeared: [], dialogs: null, navigated: false, url: null } } };
  const alike = (...controls: string[]) => presses(...controls.map((control) => ({ page: "P01", kind: "a", control, changeOnDown: "tekst verschenen: \"Nieuws\"" })));
  none("2.5.2", alike("Home", "Routes", "Contact"), "the page moved on by itself");
  assert.equal(dossierCandidates(run, "2.5.2", alike("Ja", "Nee"))[0]!.rows!.length, 2, "two buttons may give the same answer");
  none("2.5.2", presses({ ...closes, control: "Home" }), "a press beside what was open closed it");
  assert.equal(dossierCandidates(run, "2.5.2", presses({ ...closes, state: undefined, control: "Home" })).length, 1);
  const focus = (extra: object) => ({ uiContrast: { focusIndicators: { below3to1: [{ tag: "a", name: "Home", pages: "P01", ...extra }] } } });
  none("1.4.11", focus({ ratio: null }), "no indicator at all is 2.4.7");
  none("1.4.11", focus({ ratio: 1.4, tag: "iframe" }), "an embedded window has no fixed background");
  assert.equal(dossierCandidates(run, "1.4.11", focus({ ratio: 1.8 })).length, 1);
  const clipped = (alsoClippedAt200PercentZoom: unknown) => ({ zoom: { textScaling: { newlyClippedText: [{ tag: "p", text: "Tekst", pages: "P01", textLost: true, alsoClippedAt200PercentZoom }] } } });
  none("1.4.4", clipped(false), "zoom shows it");
  assert.equal(dossierCandidates(run, "1.4.4", clipped(true)).length, 1);
});

test("a key that works in an embedded window is no candidate, on a page it is", () => {
  const player = { ...page("P03"), item: { url: "http://video.test/speler", kind: "embedded" } };
  const withPlayer = { ...run, pages: [...run.pages, player] } as unknown as RunData;
  const reactions = (...pages: string[]) => ({ singleKeys: { reactions: pages.map((label) => ({ page: label, key: "k", change: "dialoog geopend" })) } });
  assert.deepEqual(dossierCandidates(withPlayer, "2.1.4", reactions("P03")), []);
  assert.equal(dossierCandidates(withPlayer, "2.1.4", reactions("P03", "P02"))[0]!.where, "P02: k");
});

test("a pass without a look at what was measured is refused", () => {
  const candidates = dossierCandidates(run, "2.5.8", { targetSize: { smallerThanMinimum: [target("Vorige", "P01")] } });
  const record = (id: string): ObservationRecordLike => ({ id, command: "crop", error: null, state: null, result: {} });
  const observations = indexObservations(["b-258-0001", "verkenner-0001"].map(record));
  const context = { criterion: "2.5.8", ruleIds: ["R1", "R2", "R3"], evidenceNames: ["targetSize"], pageLabels: ["P01", "P02"], observations, candidateIds: candidates.map((candidate) => candidate.id), candidates, passCommands: [], decisiveCommands: [], session: "b-258" } as unknown as JudgeContext;
  const problems = (evidence: string[]) =>
    validateJudgeVerdict({ criterion: "2.5.8", outcome: "passed", candidates: [{ id: "S-R05", ruling: "noIssue", noteNl: "Het doel staat in een zin en valt onder de uitzondering.", evidence }] } as never, context).filter((problem) => problem.includes("S-R05"));
  assert.notDeepEqual(problems([]), []);
  assert.notDeepEqual(problems(["verkenner-0001"]), [], "somebody else's look");
  assert.deepEqual(problems(["b-258-0001"]), []);
});

const bold = (text: string, page: string): object => ({ tag: "p", boldText: text, followedBy: "Een stuk uitleg.", pages: page });
const leads = (rows: object[]): Record<string, unknown> => ({ headings: { candidates: { boldLeads: rows } } });

test("a list that only points at a place to look is a candidate too", () => {
  const [candidate] = dossierCandidates(run, "1.3.1", leads([bold("Kosten", "P01")]));
  assert.equal(candidate!.support, "afgeleid");
  assert.equal(candidate!.where, "P01: Kosten");
  assert.equal(candidate!.rows, undefined, "one row needs no numbers");
});

test("a row that only opened states showed names the first state and its page, and a row that names no page is kept", () => {
  const inState = { headings: { inStates: { candidates: { boldLeads: [{ ...bold("Kosten", ""), pages: undefined, states: ["component-menu"], capturedOn: ["P02"] }] } } } };
  const [candidate] = dossierCandidates(run, "1.3.1", inState);
  assert.equal(candidate!.page, "P02");
  assert.equal(candidate!.where, "component-menu: Kosten");
  assert.equal(dossierCandidates(run, "1.3.1", leads([{ tag: "p", boldText: "Kosten" }])).length, 1);
});

test("the same words on more pages are one row, and a long list becomes more candidates with what is left at the end", () => {
  const [same] = dossierCandidates(run, "1.3.1", leads([bold("Kosten", "P01"), bold("Kosten", "P02"), bold("Tijden", "P02")]));
  assert.deepEqual(same!.rows!.map((row) => row.where), ["P01: Kosten (ook op andere pagina's)", "P02: Tijden"]);
  assert.deepEqual(same!.rows![0]!.pages, ["P01", "P02"]);
  const [everywhere] = dossierCandidates(run, "1.3.1", leads([bold("Kosten", "P01,P02 +8"), bold("Tijden", "P02")]));
  assert.deepEqual(everywhere!.rows![0]!.pages, [], "on more pages than the dossier names: a look anywhere counts");
  const many = dossierCandidates(run, "1.3.1", leads(Array.from({ length: 40 }, (_, index) => bold(`Regel ${index}`, "P01"))));
  assert.deepEqual(many.map((candidate) => candidate.rows!.length), [8, 8]);
  assert.equal(many[1]!.id, `${many[0]!.id}b`);
  assert.equal(many[1]!.rows!.at(-1)!.where, "en 25 andere, zie headings.candidates.boldLeads");
});

test("every list that can point at a defect is ruled on, here or where RULED_ELSEWHERE says", () => {
  const here = new Set(POINTING_LISTS.map((list) => list.path));
  for (const path of Object.keys(ROW_NATURE_PATHS)) assert.ok(here.has(path) !== path in RULED_ELSEWHERE, `${path}: a candidate here or ruled on elsewhere, and not both`);
  assert.equal(new Set(POINTING_LISTS.map((list) => `${list.criterion} ${list.path}`)).size, POINTING_LISTS.length);
});

test("a flag goes to the criterion it is about", () => {
  const flagged = (...flags: string[]) => ({ controls: { flagged: [{ tag: "input", accessibleName: "Naam", flags, pages: "P01" }] } });
  const reach = (flag: string) => ["1.3.5", "4.1.2"].filter((criterion) => dossierCandidates(run, criterion, flagged(flag)).length > 0);
  assert.deepEqual(reach("persoonsgegeven zonder autocomplete"), ["1.3.5"]);
  assert.deepEqual(reach("geen toegankelijke naam"), ["4.1.2"]);
  assert.deepEqual(reach("zichtbare tekst zit niet in toegankelijke naam"), [], "2.5.3 has it from labelInName");
});

test("a verdict rules on every row once, and looks where the rows are", () => {
  const candidates = dossierCandidates(run, "1.3.1", leads([bold("Kosten", "P01"), bold("Tijden", "P01"), bold("Let op", "P02")]));
  const id = candidates[0]!.id;
  const observations = indexObservations([{ id: "b-131-0001", command: "crop", error: null, state: null, result: {} }] as ObservationRecordLike[]);
  const context = { criterion: "1.3.1", ruleIds: ["R1"], evidenceNames: ["headings"], pageLabels: ["P01", "P02"], observations, candidateIds: [id], candidates, passCommands: [], decisiveCommands: [], session: "b-131", pagesOf: () => ["P01"] } as unknown as JudgeContext;
  const evidence = ["b-131-0001"];
  const reasonNl = "Dit is een label bij de waarde ernaast.";
  const problems = (...rulings: object[]) =>
    validateJudgeVerdict({ criterion: "1.3.1", outcome: "failed", findings: [{ key: "F1" }], candidates: rulings.map((ruling) => ({ id, reasonNl, evidence, ...ruling })) } as never, context).filter((problem) => problem.includes(id));
  assert.deepEqual(problems({ ruling: "finding", finding: "F1", rows: [1, 3] }, { ruling: "noIssue", rows: [2] }), []);
  assert.deepEqual(problems({ ruling: "noIssue" }), [], "one ruling for all the rows");
  assert.match(problems({ ruling: "finding", finding: "F1" }).join(), /says in "rows" which of them/);
  assert.match(problems({ ruling: "finding", finding: "F1", rows: [1] }).join(), /no ruling on rows 2, 3/);
  assert.match(problems({ ruling: "finding", finding: "F1", rows: [1, 2, 3] }, { ruling: "noIssue", rows: [2] }).join(), /row 2 .* has two rulings/);
  assert.match(problems({ ruling: "noIssue", rows: [1, 2, 9] }).join(), /list of its row numbers \(1 to 3\)/);
  assert.match(problems({ ruling: "finding", finding: "F1", rows: [1, 2] }, { ruling: "noIssue", rows: [3] }).join(), /where one of these rows is: P02/);
  assert.match(problems({ ruling: "noIssue", evidence: [] }).join(), /not set aside on reasoning alone/);
  assert.match(problems().join(), /has no ruling/);
});
