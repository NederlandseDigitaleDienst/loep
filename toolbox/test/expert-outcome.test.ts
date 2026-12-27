import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { studySites } from "../scripts/expert-comparison.ts";
import type { FindingsSummary } from "../src/commands/compare-findings.ts";
import { conclusionNl, expertMarkdown, expertOutcome, leftOutCriteria, judgedItems, largestAllowed, MEASURES, shareOver, wilson, type Part, type Thresholds } from "../src/lib/expert-outcome.ts";
import { random } from "../src/lib/random.ts";
import { EXAMPLE_NOTE, exampleStudy, madeUpJudgement, madeUpSummary } from "./fixtures/expert-study.ts";
import { tempDir } from "./temp-dir.ts";

const VALIDATION = fileURLToPath(new URL("../../validatie/", import.meta.url));
const EXPERTS = join(VALIDATION, "deskundigen");
const THRESHOLDS = JSON.parse(readFileSync(join(EXPERTS, "drempels.json"), "utf8")) as Thresholds;
const near = (actual: number | null, expected: number, margin = 0.0005): void => assert.ok(actual !== null && Math.abs(actual - expected) <= margin, `${actual} is not ${expected}`);
const part = (hits: number, units: number, weight = 1): Part => ({ label: `${hits}/${units}`, hits, units, weight });

test("the interval of a share is that of Wilson, with a width at 0 and at 1", () => {
  // Newcombe 1998, table I: 81 of 263 and 0 of 20.
  near(wilson(81 / 263, 263).low, 0.2553);
  near(wilson(81 / 263, 263).high, 0.3662);
  near(wilson(0, 20).high, 0.1611);
  assert.equal(wilson(0, 20).low, 0);
  assert.equal(wilson(1, 20).high, 1);
});

test("sites that differ make the interval wider, sites that are alike never make it narrower", () => {
  const alike = shareOver([part(2, 20), part(2, 20), part(2, 20)]);
  const differ = shareOver([part(0, 20), part(0, 20), part(6, 20)]);
  assert.equal(alike.value, differ.value);
  assert.equal(alike.effective, 60);
  assert.ok(differ.effective < 15 && differ.high! > alike.high!);
});

test("a sample weighs as many findings as it stands for", () => {
  const share = shareOver([part(10, 40, 3), part(0, 40)]);
  near(share.value, 30 / 160);
  assert.ok(share.effective < 80);
});

test("the interval holds the true share in at least nine of ten draws, also when sites differ", () => {
  const next = random(185);
  const normal = (): number => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  for (const [sites, units, centre, between] of [[5, 16, 0.06, 0], [5, 16, 0.06, 1], [5, 40, 0.2, 1], [5, 20, 0.6, 1], [8, 40, 0.2, 1], [3, 55, 0.95, 0.6], [3, 55, 0.9, 0.6]] as const) {
    const siteShare = (): number => 1 / (1 + Math.exp(-(Math.log(centre / (1 - centre)) + between * normal())));
    const truth = Array.from({ length: 50_000 }, siteShare).reduce((total, value) => total + value, 0) / 50_000;
    let covered = 0;
    for (let draw = 0; draw < 4_000; draw++) {
      const share = shareOver(Array.from({ length: sites }, () => {
        const p = siteShare();
        return part(Array.from({ length: units }, () => next() < p).filter(Boolean).length, units);
      }));
      if (share.low! <= truth && truth <= share.high!) covered++;
    }
    assert.ok(covered / 4_000 >= 0.9, `${sites} sites, ${centre}: ${covered / 4_000}`);
  }
});

test("a criterion counts as wrongly passed when loep passed it or called it not applicable, not when it left it open", () => {
  const summary = madeUpSummary({ label: "S1", bothFailed: ["1.1.1"], missed: [{ id: "1.3.1", ours: "passed" }, { id: "1.4.3", ours: "inapplicable" }, { id: "2.4.3", ours: "cantTell" }, { id: "2.4.7", ours: "cantTell" }], onlyOurs: ["2.5.8"], neitherFailed: { passed: 10, inapplicable: 5, cantTell: 34 }, findings: [] });
  const { measures, table, criteria } = expertOutcome([{ label: "S1", summary }], THRESHOLDS, "");
  assert.deepEqual([measures.falsePass.hits, measures.falsePass.units], [2, 5]);
  assert.deepEqual([measures.undecided.hits, measures.undecided.units], [2, 5]);
  assert.deepEqual([measures.passWrong.hits, measures.passWrong.units], [2, 17]);
  assert.deepEqual(table, { failed: { failed: 1, notFailed: 1 }, passed: { failed: 1, notFailed: 10 }, inapplicable: { failed: 1, notFailed: 5 }, open: { failed: 2, notFailed: 34 } });
  assert.deepEqual(criteria.find((row) => row.criterion === "1.4.3"), { criterion: "1.4.3", bothFailed: 0, falsePass: 1, undecided: 0, onlyLoep: 0 });
});

test("a criterion whose defects are all gone or out of reach counts nowhere, whatever loep concluded", () => {
  const summary = madeUpSummary({
    label: "S1",
    bothFailed: ["1.1.1", "1.4.3"],
    missed: [{ id: "1.3.1", ours: "passed" }, { id: "2.4.3", ours: "passed" }],
    findings: [["R1", "1.1.1", "niet-meer-aanwezig"], ["R2", "1.3.1", "buiten-bereik"], ["R3", "2.4.3", "niet-meer-aanwezig"], ["R4", "2.4.3", null], ["R5", "1.4.3", "gevonden"]],
  });
  assert.deepEqual([...leftOutCriteria(summary)], ["1.1.1", "1.3.1"]);
  const { measures, sites } = expertOutcome([{ label: "S1", summary }], THRESHOLDS, "");
  assert.deepEqual([measures.falsePass.hits, measures.falsePass.units], [1, 2]);
  assert.deepEqual(sites[0]!.leftOut, ["1.1.1", "1.3.1"]);
});

test("where two judges differ the answer least favourable to loep counts, and what nobody could check is left out", () => {
  const judged = madeUpJudgement("S1", [
    { origin: "loep", one: "terecht", two: "onterecht", guess: "programma" },
    { origin: "loep", one: "niet-na-te-gaan", two: "terecht", guess: "mens" },
    { origin: "loep", one: "niet-na-te-gaan", two: "niet-na-te-gaan" },
    { origin: "deskundige", one: "discutabel", two: "terecht", guess: "mens" },
  ]);
  assert.deepEqual(judgedItems(judged.key, judged.answers).map((item) => item.class), ["onterecht", "terecht", null, "terecht"]);
  const outcome = expertOutcome([{ label: "S1", summary: madeUpSummary({ label: "S1", bothFailed: ["1.1.1"], findings: [] }), judged }], THRESHOLDS, "");
  assert.deepEqual([outcome.measures.unjustified.hits, outcome.measures.unjustified.units], [1, 2]);
  assert.deepEqual([outcome.measures.missedReal.hits, outcome.measures.missedReal.units], [1, 1]);
  assert.deepEqual(outcome.judges, { compared: 4, same: 1 });
  assert.deepEqual(outcome.blinding, { right: 4, wrong: 2, noIdea: 2, aboutLoep: 4 });
});

test("two runs are compared on the same conclusion per criterion and on the findings both found", () => {
  const first = madeUpSummary({ label: "S1", bothFailed: ["1.1.1", "1.3.1"], missed: [{ id: "1.4.3", ours: "cantTell" }], findings: [["R1", "1.1.1", "gevonden"], ["R2", "1.3.1", "gevonden"], ["R3", "1.4.3", "gemist-geen-bewijs"]] });
  const again = madeUpSummary({ label: "S1", bothFailed: ["1.1.1", "1.4.3"], missed: [{ id: "1.3.1", ours: "passed" }], findings: [["R1", "1.1.1", "gevonden"], ["R2", "1.3.1", "gemist-geen-bewijs"], ["R3", "1.4.3", "gevonden"]] }, "2");
  const { measures, sites } = expertOutcome([{ label: "S1", summary: first, again }], THRESHOLDS, "");
  assert.deepEqual(sites[0]!.turned, ["1.3.1", "1.4.3"]);
  assert.deepEqual([measures.sameOutcome.hits, measures.sameOutcome.units], [53, 55]);
  assert.deepEqual([measures.foundTwice.hits, measures.foundTwice.units], [1, 3]);
});

test("files that do not belong together are refused", () => {
  const summary = madeUpSummary({ label: "S1", bothFailed: ["1.1.1"], findings: [["R1", "1.1.1", "gevonden"]] });
  const other = madeUpSummary({ label: "S2", bothFailed: ["1.1.1"], findings: [["R1", "1.1.1", "gevonden"]] });
  const judged = madeUpJudgement("S1", [{ origin: "loep", one: "terecht", two: "terecht" }]);
  const outcome = (...sites: Parameters<typeof expertOutcome>[0]): unknown => expertOutcome(sites, THRESHOLDS, "");
  assert.throws(() => outcome(), /geen sites/);
  assert.throws(() => outcome({ label: "S1", summary }, { label: "S1", summary: other }), /twee keer/);
  assert.throws(() => outcome({ label: "S1", summary, again: summary }), /dezelfde run/);
  assert.throws(() => outcome({ label: "S1", summary, again: other }), /niet van dezelfde site/);
  assert.throws(() => outcome({ label: "S2", summary: other, judged }), /andere run/);
  assert.throws(() => outcome({ label: "S1", summary, judged: { key: judged.key, answers: [judged.answers[0]!, judged.answers[0]!] } }), /dezelfde beoordelaar/);
  const changed = (change: (of: FindingsSummary) => void): FindingsSummary => {
    const copy = madeUpSummary({ label: "S1", bothFailed: ["1.1.1"], findings: [["R1", "1.1.1", "gevonden"]] }, "2");
    change(copy);
    return copy;
  };
  // A second run counts too: another version there would pass for a run that turned.
  assert.throws(() => outcome({ label: "S1", summary, again: changed((copy) => (copy.provenance.madeWith!.commit = "1111111")) }), /niet met dezelfde code/);
  assert.throws(() => outcome({ label: "S1", summary: changed((copy) => delete copy.provenance.madeWith) }), /met welke versie/);
  assert.throws(() => outcome({ label: "S1", summary: changed((copy) => (copy.criteria.neitherFailed = { passed: 1, untested: 53 })) }), /niet alle criteria/);
  const dirty = changed((copy) => (copy.provenance.madeWith!.dirty = true));
  assert.throws(() => expertOutcome([{ label: "S1", summary: dirty }], { ...THRESHOLDS, status: "vastgesteld", decidedOn: "2027-01-15" }, ""), /op een tag/);
});

test("a threshold needs enough sites, and a proposal never counts for 1.0.0", () => {
  const study = exampleStudy();
  const results = (count: number, thresholds = THRESHOLDS): string[] => expertOutcome(study.slice(0, count), thresholds, "").thresholds.rows.map((row) => row.result);
  assert.deepEqual(results(2), THRESHOLDS.thresholds.map(() => "te weinig gegevens"));
  assert.deepEqual(results(6), ["niet gehaald", "gehaald", "gehaald", "gehaald", "gehaald"]);
  const decided: Thresholds = { ...THRESHOLDS, status: "vastgesteld", decidedOn: "2027-01-15" };
  assert.match(conclusionNl(expertOutcome(study, THRESHOLDS, "")), /voorstel.*Voor 1\.0\.0 telt dit niet mee/);
  assert.equal(conclusionNl(expertOutcome(study, decided, "")), "Uitkomst tegen de drempels, vastgesteld op 2027-01-15: 1 van de 5 drempels niet gehaald.");
  study[0]!.judged!.answers.pop();
  assert.equal(results(6)[THRESHOLDS.thresholds.findIndex((threshold) => threshold.measure === "unjustified")], "te weinig gegevens");
  study[0]!.summary.referenceKind = "answer-key";
  assert.match(conclusionNl(expertOutcome(study, decided, "")), /zegt niets over de drempels/);
});

test("on every measurement of the testsite the outcome gives the numbers of that measurement", () => {
  const root = join(VALIDATION, "testsite");
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith("bevindingen.json")).map((path) => join(root, path));
  let checked = 0;
  let partial = 0;
  let wrongPasses = 0;
  for (const path of files) {
    const summary = JSON.parse(readFileSync(path, "utf8")) as FindingsSummary;
    if (summary.schema !== "loep/compare-findings-summary/2") continue;
    // The variants of 0.11.0 judged nine criteria: no complete run, so no part of a comparison.
    if (summary.criteria.neitherFailed.untested) {
      assert.throws(() => expertOutcome([{ label: "T1", summary }], THRESHOLDS, ""), /niet alle criteria/);
      partial++;
      continue;
    }
    const { measures, table } = expertOutcome([{ label: "T1", summary }], THRESHOLDS, "");
    const rounded = (value: number | null, digits: number): number | null => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);
    assert.equal(rounded(measures.falsePass.value, 2), summary.criteria.falsePassRate, path);
    assert.equal(rounded(measures.undecided.value, 2), summary.criteria.undecidedRate, path);
    assert.equal(rounded(measures.found.value, 3), summary.reference.foundShare.agreed.ofStillPresent, path);
    assert.equal(Object.values(table).reduce((total, row) => total + row.failed + row.notFailed, 0), summary.criteria.criteria, path);
    wrongPasses += measures.falsePass.hits;
    checked++;
  }
  assert.ok(checked >= 10 && partial >= 1, `${checked} measurements, ${partial} partial`);
  // 0.11.0 passed 1.4.12 against the key in both runs: the measure has to see it.
  assert.ok(wrongPasses >= 2);
});

/** The outcomes in the repository are written by the code of now; `UPDATE_EXPERTS=1` writes them again. */
async function sameAsFile(name: string, text: string): Promise<void> {
  const path = join(EXPERTS, name);
  if (process.env.UPDATE_EXPERTS) writeFileSync(path, text);
  assert.equal(readFileSync(path, "utf8"), text, `${name} is van andere code: draai de test met UPDATE_EXPERTS=1`);
}

test("the example and the trial on the testsite in validatie/deskundigen are what the code gives now", async () => {
  await sameAsFile("voorbeeld-uitkomst.md", expertMarkdown(expertOutcome(exampleStudy(), THRESHOLDS, EXAMPLE_NOTE)));
  const { sites, noteNl } = await studySites(join(EXPERTS, "testsite.json"));
  await sameAsFile("testsite-uitkomst.md", expertMarkdown(expertOutcome(sites, THRESHOLDS, noteNl)));
});

test("the protocol names every threshold and every number of its table as the code has them", () => {
  const protocol = readFileSync(join(EXPERTS, "protocol.md"), "utf8");
  for (const threshold of THRESHOLDS.thresholds) {
    const row = protocol.split("\n").find((line) => line.startsWith(`| ${MEASURES[threshold.measure]} |`));
    assert.ok(row, threshold.measure);
    assert.ok(row.includes(` ${threshold.value * 100}% `) && row.includes(` ${threshold.minSites} sites`) && row.includes(` ${threshold.minUnits} `), row);
  }
  const rows = [...protocol.matchAll(/^\| (\d+) sites, (\d+) criteria \| (geen enkele|\d+) \| (\d+(?:,\d)?)% \|$/gm)];
  assert.ok(rows.length >= 4);
  for (const [line, , units, allowed, high] of rows) {
    assert.equal(allowed, String(largestAllowed(Number(units), 0.1) ?? "geen enkele"), line);
    near(wilson(0, Number(units)).high * 100, Number(high!.replace(",", ".")), 0.051);
  }
});

test("a study with a key and no forms, or an older comparison, is refused", async () => {
  const dir = tempDir("expert-study-");
  const old = join(VALIDATION, "testsite", "2026-10-10-nulmeting-v1", "bevindingen.json");
  assert.ok(existsSync(old));
  const write = (site: object): string => {
    writeFileSync(join(dir, "studie.json"), JSON.stringify({ schema: "loep/expert-study/1", noteNl: "", sites: [site] }));
    return join(dir, "studie.json");
  };
  await assert.rejects(studySites(write({ label: "S1", findings: old, key: "sleutel.json" })), /horen bij elkaar/);
  await assert.rejects(studySites(write({ label: "S1", findings: old })), /geen uitkomst van compare/);
});
