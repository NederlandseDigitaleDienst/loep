import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { contribute } from "../src/commands/contribute.ts";
import { sha256 } from "../src/lib/canonical.ts";
import type { ReferenceAudit } from "../src/lib/compare.ts";
import type { Evaluation } from "../src/lib/evaluation.ts";
import { sheetLeaks } from "../src/lib/run-sheet.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { tempDir } from "./temp-dir.ts";

/*
 * The sheet of a run on a test site says per built-in defect, by its name in the key, whether the run found it. Any
 * other site has no key, and its sheet no names.
 */

const KEY = "een-sleutel";
const keyText = readFileSync("fixtures/reference-lindewaard.json", "utf8");
const key = JSON.parse(keyText) as ReferenceAudit;
const artikelfoto = key.findings!.find((entry) => entry.id === "1.1.1-artikelfoto")!;

/** A run on a test site with one finding, on the page of the photo without an alternative. */
function runOn(dir: string, baseUrl: string, keySha256 = sha256(keyText)): string {
  const evaluation = exampleEvaluation();
  evaluation.site.baseUrl = baseUrl;
  evaluation.sample.items[0]!.url = new URL(artikelfoto.page, baseUrl).href;
  const finding = evaluation.criteria.flatMap((criterion) => criterion.findings)[0]!;
  const label = `P${"1".padStart(finding.locations[0]!.page.length - 1, "0")}`;
  for (const criterion of evaluation.criteria) criterion.findings = criterion.id === "1.1.1" ? [{ ...finding, criterion: "1.1.1", locations: [{ ...finding.locations[0]!, page: label }] }] : [];
  (evaluation as Evaluation).keyCheck = { site: "", wcagVersion: "2.2", criteria: 1, bothFailed: [], missed: [], onlyOurs: [], neitherFailed: {}, recall: null, falsePassRate: null, undecidedRate: null, referenceNl: "", referenceSha256: keySha256 };
  mkdirSync(dir, { recursive: true });
  const text = JSON.stringify(evaluation);
  writeFileSync(join(dir, "evaluation.json"), text);
  return text;
}

function compared(dir: string, evaluationText: string): void {
  mkdirSync(join(dir, "compare"));
  const input = JSON.stringify({ evaluationSha256: sha256(evaluationText), audit: { kind: "answer-key" }, reference: [{ id: "1.1.1-artikelfoto" }, { id: "1.1.1-logo-melding" }] });
  writeFileSync(join(dir, "compare", "invoer.json"), input);
  for (const [round, second] of [["a", "gemist-geen-bewijs"], ["b", "deels"]]) {
    const ruling = JSON.stringify({ reference: [{ id: "1.1.1-artikelfoto", class: "gevonden", reasonNl: "Een zin over de site." }, { id: "1.1.1-logo-melding", class: second }], ours: [{ id: "x", class: "onterecht", reasonNl: "Nog een zin." }] });
    writeFileSync(join(dir, "compare", `${round}.json`), ruling);
    writeFileSync(join(dir, "compare", `${round}.stamp.json`), JSON.stringify({ inputSha256: sha256(input), classificationSha256: sha256(ruling) }));
  }
}

test("op het meetblad van een testsite staat per gebrek of er een bevinding op zijn plek staat, en wat de vergelijkers zeiden", () => {
  const home = tempDir("built-in-");
  try {
    const dir = join(home, "run");
    const text = runOn(dir, "http://127.0.0.1:4710/");
    const before = contribute(dir, { key: KEY });
    assert.deepEqual(before.leaks, []);
    assert.equal(before.sheet.runKind, "testsite");
    const builtIn = before.sheet.builtIn!;
    assert.equal(builtIn.site, "lindewaard");
    assert.deepEqual(builtIn.defects.map((defect) => defect.id), key.findings!.map((entry) => entry.id));
    assert.deepEqual(builtIn.defects.find((defect) => defect.id === "1.1.1-artikelfoto"), { id: "1.1.1-artikelfoto", onPlace: true, a: null, b: null });
    assert.equal(builtIn.defects.find((defect) => defect.id.startsWith("1.4.3"))!.onPlace, false);
    assert.deepEqual([builtIn.findings, builtIn.withoutCounterpart], [{ total: 1, outsideKey: 0 }, null]);

    compared(dir, text);
    const after = contribute(dir, { key: KEY });
    assert.deepEqual(after.leaks, []);
    assert.equal(after.sheet.id, before.sheet.id, "de vergelijking werkt hetzelfde meetblad bij");
    assert.deepEqual(after.sheet.builtIn!.defects.map(({ id, a, b }) => [id, a, b]), [["1.1.1-artikelfoto", "found", "found"], ["1.1.1-logo-melding", "missed", "partly"]]);
    assert.deepEqual(after.sheet.builtIn!.withoutCounterpart, { a: { right: 0, debatable: 0, wrong: 1 }, b: { right: 0, debatable: 0, wrong: 1 } });
    assert.doesNotMatch(JSON.stringify(after.sheet), /zin|127\.0|artikel-foto|fietsenstalling/);

    // Een oordeel dat na de controle is gewijzigd, telt niet.
    writeFileSync(join(dir, "compare", "b.json"), "{}");
    assert.equal(contribute(dir, { key: KEY }).sheet.builtIn!.withoutCounterpart, null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("een schone site heeft een lege lijst en wel de uitkomst per criterium, een andere sleutel geeft geen gokwerk, en een echte site heeft geen lijst", () => {
  const home = tempDir("built-in-");
  try {
    runOn(join(home, "schoon"), "http://127.0.0.1:4711/", sha256(readFileSync("fixtures/reference-berkenveen.json", "utf8")));
    const clean = contribute(join(home, "schoon"), { key: KEY }).sheet;
    assert.deepEqual(clean.builtIn, { site: "berkenveen", measuredAt: exampleEvaluation().evaluatedAt, defects: [], findings: { total: 1, outsideKey: 1 }, withoutCounterpart: null });
    assert.ok(clean.criteria.length > 0);

    runOn(join(home, "oud"), "http://127.0.0.1:4710/", "een-andere-sleutel");
    assert.deepEqual(contribute(join(home, "oud"), { key: KEY }).sheet.builtIn, { site: "lindewaard", measuredAt: exampleEvaluation().evaluatedAt, defects: [], findings: { total: 1, outsideKey: null }, withoutCounterpart: null });

    const text = runOn(join(home, "echt"), "https://www.voorbeeldstad.nl/");
    compared(join(home, "echt"), text);
    assert.equal(contribute(join(home, "echt"), { key: KEY }).sheet.builtIn, null);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("de controle weigert een sleutel bij een echte site, en een naam of oordeel dat niet van loep is", () => {
  const home = tempDir("built-in-");
  try {
    runOn(join(home, "run"), "http://127.0.0.1:4710/");
    const { sheet } = contribute(join(home, "run"), { key: KEY });
    const builtIn = sheet.builtIn!;
    const defect = builtIn.defects[0]!;
    assert.deepEqual(sheetLeaks({ ...sheet, runKind: "audit" }, {}), ["een sleutel bij de site van een eigenaar, in builtIn"]);
    assert.deepEqual(sheetLeaks({ ...sheet, builtIn: { ...builtIn, site: "voorbeeldstad" } }, {}), ["een testsite die loep niet kent, in builtIn"]);
    assert.deepEqual(sheetLeaks({ ...sheet, builtIn: { ...builtIn, defects: [{ ...defect, id: "foto van de wethouder" }] } }, {}), ["een naam die geen ingebouwd gebrek is, in builtIn"]);
    assert.deepEqual(sheetLeaks({ ...sheet, builtIn: { ...builtIn, defects: [{ ...defect, a: "gezien" }] } }, {}), ["een oordeel dat loep niet kent, in builtIn"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
