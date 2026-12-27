/** The check on the hard pages without a browser: the table of facts covers the key, and the check fails where it should. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CASES } from "../fixtures/lastig/cases.ts";
import { FALSE_FACTS, HARD_EVIDENCE, type HardEvidence, type Look } from "../fixtures/lastig/evidence.ts";
import { judge, judgeFalseFact, reportMarkdown, strayPages } from "../scripts/lastig-check.ts";

const look = (facts: Record<string, unknown>): Look => ({ dossier: () => facts, page: () => "P01" });
const entry: HardEvidence = { case: "x", whereNl: "ergens", right: (at) => at.dossier("1.1.1").good === true, seen: (at) => at.dossier("1.1.1").bad.deep === true };
const GOOD = look({ good: true, bad: {} });
const BAD = look({ bad: { deep: true } });
const gap = (side: "right" | "seen" | "both"): HardEvidence => ({ ...entry, gap: { side, reasonNl: "omdat" } });

test("every case of the key says where its deciding fact is, and only a case without a counterpart lacks the second", () => {
  assert.deepEqual(HARD_EVIDENCE.map((row) => row.case).sort(), CASES.map((row) => row.id).sort());
  const wrong = new Map(CASES.map((row) => [row.id, row.wrong !== null]));
  assert.deepEqual(HARD_EVIDENCE.filter((row) => (row.seen !== undefined) !== wrong.get(row.case)).map((row) => row.case), []);
  assert.deepEqual(HARD_EVIDENCE.filter((row) => row.gap && row.gap.reasonNl.length < 40).map((row) => row.case), []);
});

test("no fact is found in an empty dossier, so a measurement that is gone cannot pass for a good place", () => {
  // An empty object for every step of the path, so a test meets no list and no value anywhere.
  const nothing: Look = { dossier: () => ({ evidence: new Proxy({}, { get: () => ({}) }), siteStates: {}, legend: {} }), page: () => "?" };
  const rows = HARD_EVIDENCE.map((row) => judge({ ...row, gap: undefined }, { clean: nothing, defect: nothing }));
  assert.deepEqual(rows.filter((row) => row.right).map((row) => row.case), []);
  assert.deepEqual(rows.filter((row) => row.seen).map((row) => row.case), []);
});

test("a fact that is missing fails, also when the test trips over what is not there", () => {
  assert.deepEqual(judge(entry, { clean: GOOD, defect: BAD }).problemsNl, []);
  assert.match(judge(entry, { clean: look({}), defect: BAD }).problemsNl.join(), /goede oordeel staat niet meer/);
  assert.match(judge(entry, { clean: GOOD, defect: look({}) }).problemsNl.join(), /gebrek staat niet meer/);
});

test("a fact that is there on both sites decides nothing and fails", () => {
  assert.match(judge(entry, { clean: GOOD, defect: look({ good: true, bad: { deep: true } }) }).problemsNl.join(), /ook in het dossier van Hollerwoude/);
  assert.match(judge(entry, { clean: look({ good: true, bad: { deep: true } }), defect: BAD }).problemsNl.join(), /ook in het dossier van Vennewaard/);
});

test("a known gap passes as long as it is there, and fails once the fact has arrived", () => {
  assert.deepEqual(judge(gap("right"), { clean: look({}), defect: BAD }).problemsNl, []);
  assert.deepEqual(judge(gap("both"), { clean: look({}), defect: look({}) }).problemsNl, []);
  assert.match(judge(gap("right"), { clean: GOOD, defect: BAD }).problemsNl.join(), /haal het gat weg/);
  assert.match(judge(gap("seen"), { clean: GOOD, defect: BAD }).problemsNl.join(), /haal het gat weg/);
});

test("one site alone is judged on its own half", () => {
  const row = judge(entry, { defect: BAD });
  assert.equal(row.right, null);
  assert.equal(row.seen, true);
  assert.deepEqual(row.problemsNl, []);
});

test("a false statement of the sweep fails unless it is known, and a known one fails once it is gone", () => {
  const claim = { id: "x", site: "defect" as const, claimNl: "Iets onwaars.", stated: (at: Look) => at.dossier("1.1.1").claimed === true };
  const stated = { defect: look({ claimed: true }) };
  assert.match(judgeFalseFact(claim, stated).problemNl!, /ten onrechte/);
  assert.equal(judgeFalseFact({ ...claim, gapNl: "bekend" }, stated).problemNl, null);
  assert.match(judgeFalseFact({ ...claim, gapNl: "bekend" }, { defect: look({}) }).problemNl!, /niet meer/);
  assert.equal(judgeFalseFact(claim, { clean: look({ claimed: true }) }).stated, null);
  assert.ok(FALSE_FACTS.every((row) => row.claimNl.endsWith(".")));
});

test("a page no visitor is meant to open is noticed in the sample, and a page of the player is not", () => {
  const site = "http://127.0.0.1:4720/";
  assert.deepEqual(strayPages([site, `${site}kaart.html`, `${site}deze-pagina-bestaat-niet-toegankelijkheidsonderzoek`, "http://localhost:4722/speler.html", `${site}cms/`, `${site}nieuws.xml`], site), [`${site}cms/`, `${site}nieuws.xml`]);
});

test("the report counts what can be told apart and names what is missing", () => {
  const rows = [judge(entry, { clean: GOOD, defect: BAD }), judge(gap("right"), { clean: look({}), defect: BAD })];
  const report = reportMarkdown(rows, [], []);
  assert.match(report, /goede geval[^\n]*1 van de 2/);
  assert.match(report, /echte gebrek[^\n]*2 van de 2/);
  assert.match(report, /- x: omdat/);
});
