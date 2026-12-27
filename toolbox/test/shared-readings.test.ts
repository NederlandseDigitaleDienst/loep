import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { render } from "../src/commands/render.ts";
import { canonicalJson } from "../src/lib/canonical.ts";
import { resolveCriterion } from "../src/lib/evaluation.ts";
import { loadAllProcedures } from "../src/lib/procedures.ts";
import { deriveReport, renderMarkdown } from "../src/lib/report-markdown.ts";
import { renderHtml } from "../src/lib/report-html.ts";
import { disputedReadingsOf, readingDifferences, readingName, readingsNamedIn, SHARED_READINGS, sharedReadingProblems, statusLabelOf, type SharedReadings, type SharedRepository } from "../src/lib/shared-readings.ts";
import { tool } from "../src/lib/typst.ts";
import type { Verdict } from "../src/lib/verdict.ts";
import { criterionById } from "../src/lib/wcag.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { tempDir } from "./temp-dir.ts";

const finding = (criterion: string, observedNl: string) => ({ criterion, titleNl: "Titel", observedNl, impactNl: "Gevolg", fixNl: "Herstel" });

test("every procedure names the shared readings of its criterion with the status in the list, and no other", () => {
  const problems = loadAllProcedures().procedures.flatMap((procedure) => sharedReadingProblems(procedure).map((problem) => `${procedure.id}: ${problem}`));
  assert.deepEqual(problems, []);
});

test("a procedure with another status, or an issue that is not in the list, is a problem", () => {
  const only39 = { ...SHARED_READINGS, readings: SHARED_READINGS.readings.filter((reading) => reading.criterion === "2.5.3" && reading.number === 39) };
  assert.deepEqual(sharedReadingProblems({ id: "2.5.3", body: "## Gedeelde lezing\n\n- NL-BE #39 (consensus): ...\n" }, only39), ['the section "## Gedeelde lezing" has no line "- NL-BE #39 (consensus onduidelijk): ..."']);
  assert.deepEqual(sharedReadingProblems({ id: "1.1.1", body: "Zie NL-BE #39.\n" }, only39), ["NL-BE #39 is not in toolbox/data/shared-readings.json for 1.1.1"]);
});

test("issues are read in each way a procedure or finding writes them", () => {
  const names = (text: string) => readingsNamedIn(text).map(readingName);
  assert.deepEqual(names("verschillend (NL-BE #39)."), ["NL-BE #39"]);
  assert.deepEqual(names("(wcag-audit-discussions, NL-BE, issues 23 en 24) vindt"), ["NL-BE #23", "NL-BE #24"]);
  assert.deepEqual(names("NL-BE #5, #14 en #34, en notulen-obnl #16"), ["NL-BE #5", "NL-BE #14", "NL-BE #34", "notulen-obnl #16"]);
  assert.deepEqual(names("op 39 pagina's in NL-BE"), []);
});

test("only a disputed reading of its own criterion marks a finding", () => {
  const marked = (criterion: string, text: string) => disputedReadingsOf(finding(criterion, text)).map(readingName);
  assert.deepEqual(marked("2.5.3", "Bureaus oordelen hier verschillend over (NL-BE #39)."), ["NL-BE #39"]);
  assert.deepEqual(marked("2.5.3", "De naam wijkt af."), []);
  assert.deepEqual(marked("1.4.3", "Zie ook NL-BE #39."), [], "the reading of another criterion");
  assert.deepEqual(marked("1.3.1", "Geen lijst (NL-BE #5)."), [], "the firms agree");
});

test("a changed label, a missing issue and a new one are each named; the rest is not", () => {
  const list: SharedReadings = {
    ...SHARED_READINGS,
    readings: [
      { repository: "NL-BE", number: 1, criterion: "1.3.1", label: "Consensus", disputed: false, statusNl: "consensus" },
      { repository: "NL-BE", number: 2, criterion: "1.4.10", label: "Feedback gevraagd", disputed: true, statusNl: "feedback gevraagd" },
      { repository: "NL-BE", number: 2, criterion: "2.4.8", label: "Feedback gevraagd", disputed: true, statusNl: "feedback gevraagd" },
      { repository: "NL-BE", number: 3, criterion: "2.5.3", label: "Consensus onduidelijk", disputed: true, statusNl: "consensus onduidelijk" },
    ],
    elsewhere: { "NL-BE": { "4": "gaat over de werkwijze" }, "notulen-obnl": {} },
  };
  const { changed, unknown } = readingDifferences(
    "NL-BE",
    [
      { number: 5, title: "SC 1.4.13: tooltip", labels: ["consensus"] },
      { number: 4, title: "Afspraken", labels: [] },
      { number: 2, title: "Kruimelpad", labels: ["Consensus", "1.4.10"] },
      { number: 1, title: "Lijst", labels: ["Consensus"] },
    ],
    list,
  );
  assert.deepEqual(changed.map(({ reading, criteria, now, gone }) => [reading.number, criteria, now, gone]), [[2, ["1.4.10", "2.4.8"], "Consensus", false], [3, ["2.5.3"], null, true]]);
  assert.deepEqual(unknown.map(({ issue, label, criteria }) => [issue.number, label, criteria]), [[5, "Consensus", ["1.4.13"]]]);
});

test("an issue with two status labels has the one that says most", () => {
  const status = (...labels: string[]) => statusLabelOf({ number: 1, title: "", labels });
  assert.equal(status("Feedback gevraagd", "Consensus"), "Consensus");
  assert.equal(status("Feedback gevraagd", "Consensus onduidelijk"), "Consensus onduidelijk");
  assert.equal(status("1.4.10"), null);
});

test("the list has an issue once per criterion, and an issue without a criterion only with a reason", () => {
  const names = SHARED_READINGS.readings.map((reading) => `${readingName(reading)} ${reading.criterion}`);
  assert.deepEqual(names.filter((name, index) => names.indexOf(name) !== index), []);
  for (const [repository, reasons] of Object.entries(SHARED_READINGS.elsewhere) as [SharedRepository, Record<string, string>][])
    for (const [number, reason] of Object.entries(reasons)) {
      assert.ok(reason.length > 0, `${repository} #${number}`);
      assert.ok(!SHARED_READINGS.readings.some((reading) => reading.repository === repository && reading.number === Number(number)), `${repository} #${number} is in the list too`);
    }
});

test("the report lists the findings on a disputed reading apart, after the defects, and changes nothing else", () => {
  const plain = exampleEvaluation();
  assert.deepEqual(deriveReport(plain).disputed, []);
  assert.ok(!renderMarkdown(plain).includes("betwiste lezing"));

  const evaluation = exampleEvaluation();
  const criterion = evaluation.criteria.find((entry) => entry.findings.length > 0)!;
  const [first] = criterion.findings;
  first!.disputedReadings = [{ nameNl: "NL-BE #39", statusNl: "consensus onduidelijk", url: "https://github.com/WCAG-Audit-Discussions/NL-BE/issues/39" }];
  const derived = deriveReport(evaluation);
  assert.deepEqual(derived.disputed.map((item) => [item.criterion, item.findingId]), [[criterion.id, first!.id]]);
  assert.deepEqual(derived.status, deriveReport(plain).status);
  const markdown = renderMarkdown(evaluation);
  const at = markdown.indexOf("Bevindingen op een betwiste lezing");
  assert.ok(at > 0 && at < markdown.indexOf("## Nog uitzoeken"));
  assert.ok(markdown.includes("[NL-BE #39](https://github.com/WCAG-Audit-Discussions/NL-BE/issues/39), consensus onduidelijk"));
  assert.ok(renderHtml(evaluation).includes("Bevindingen op een betwiste lezing"));
});

test("the PDF lists the findings on a disputed reading too", async (context) => {
  const evaluation = exampleEvaluation();
  const first = evaluation.criteria.flatMap((entry) => entry.findings)[0]!;
  first.disputedReadings = [{ nameNl: "NL-BE #39", statusNl: "consensus onduidelijk", url: "https://github.com/WCAG-Audit-Discussions/NL-BE/issues/39" }];
  const dir = tempDir("render-disputed-");
  writeFileSync(join(dir, "evaluation.json"), canonicalJson(evaluation));
  const result = await render(dir);
  if (result.pdf === null) return context.skip("Typst is not installed");
  const text = await tool("pdftotext", [result.pdf, "-"]);
  if (!text.found) return context.skip("pdftotext is not installed");
  const flat = text.stdout.replace(/\s+/g, " ");
  assert.ok(flat.includes("Bevindingen op een betwiste lezing"));
  assert.ok(flat.includes("NL-BE #39, consensus onduidelijk"));
});

test("an evaluation keeps with a finding which disputed reading it names", () => {
  const evaluated = (observedNl: string) => {
    const criterion = criterionById("2.5.3")!;
    const text = { ...finding("2.5.3", observedNl), severity: "laag", owner: "content", component: null, locations: [{ page: "P01", where: ".knop", text: "Zoeken" }], pagesAffected: "P01", evidence: [], key: "F1" };
    const verdict = { schema: "loep/verdict/2", criterion: "2.5.3", outcome: "failed", rule: "R1", summaryNl: "Voldoet niet.", observations: [], findings: [text], missingNl: [], confidence: "high" } as unknown as Verdict;
    return resolveCriterion({ criterion, procedure: null, provenance: { dossierSha256: null, verdictSha256: {} }, verdicts: { a: verdict, final: verdict } }, "X").findings[0]!;
  };
  assert.deepEqual(evaluated("Bureaus oordelen hier verschillend over (NL-BE #39).").disputedReadings, [{ nameNl: "NL-BE #39", statusNl: "consensus onduidelijk", url: "https://github.com/WCAG-Audit-Discussions/NL-BE/issues/39" }]);
  assert.equal(evaluated("De naam wijkt af.").disputedReadings, undefined);
});
