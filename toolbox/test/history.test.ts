import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readEvaluation } from "../src/commands/sign.ts";
import { SIGNATURE_FILE } from "../src/commands/verify.ts";
import { canonicalJson } from "../src/lib/canonical.ts";
import type { DecisionFile, DecisionKind } from "../src/lib/decisions.ts";
import { mergeFindings } from "../src/lib/defects.ts";
import { evaluationHash, summarise, type Evaluation, type ReportFinding } from "../src/lib/evaluation.ts";
import { historyOf, keepEarlierRound } from "../src/lib/follow-up.ts";
import { renderHtml } from "../src/lib/report-html.ts";
import { deriveReport, renderMarkdown, summarySourceText } from "../src/lib/report-markdown.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { tempDir } from "./temp-dir.ts";

const findingsOf = (evaluation: Evaluation): ReportFinding[] => evaluation.criteria.flatMap((criterion) => criterion.findings);

/** The example with a defect per finding, after `change`. */
function round(evaluatedAt: string, change: (evaluation: Evaluation) => void = () => undefined): Evaluation {
  const evaluation = exampleEvaluation();
  evaluation.evaluatedAt = evaluatedAt;
  // On which element each finding was measured: without it a comparison cannot say whether the other round looked there.
  for (const finding of findingsOf(evaluation)) finding.targets = finding.locations.map((location) => ({ page: location.page, path: [location.where], state: null }));
  change(evaluation);
  for (const criterion of evaluation.criteria) if (criterion.outcome === "failed" && criterion.findings.length === 0) criterion.outcome = "passed";
  evaluation.summary = summarise(evaluation.criteria);
  evaluation.defects = mergeFindings(evaluation);
  return evaluation;
}

const decided = (evaluation: Evaluation, defectId: string, decision: DecisionKind, date: string | null = null): DecisionFile => {
  const defect = evaluation.defects!.find((entry) => entry.id === defectId)!;
  return { defect: { id: defect.id, titleNl: defect.titleNl, mainCriterion: defect.mainCriterion }, decision, whatNl: null, date, alternativeNl: null, name: "Een Beslisser", role: "Eigenaar", decidedAt: "2026-05-01T09:00:00.000Z", sealSha256: "a", previous: [] };
};

/** `current` as `evaluate --previous` leaves it: with the history, before its findings are merged and weighed again. */
function following(current: Evaluation, earlier: Evaluation, decisions: DecisionFile[] = []): Evaluation {
  current.followsUp = { evaluatedAt: earlier.evaluatedAt, sha256: evaluationHash(earlier), signedAt: earlier.evaluatedAt };
  current.history = historyOf(current, earlier, decisions);
  return current;
}

const drop = (evaluation: Evaluation, id: string): void => evaluation.criteria.forEach((criterion) => (criterion.findings = criterion.findings.filter((finding) => finding.id !== id)));

test("a follow-up says per defect when it was found, what was decided and whether it is still there", () => {
  const first = round("2026-04-02T09:00:00.000Z");
  const [solvedThen, planned, gone] = findingsOf(first).map((finding) => first.defects!.find((defect) => defect.findingIds.includes(finding.id))!);
  const now = round("2026-10-02T09:00:00.000Z", (evaluation) => {
    drop(evaluation, gone!.findingIds[0]!);
    const known = findingsOf(evaluation)[0]!;
    evaluation.criteria.find((criterion) => criterion.id === known.criterion)!.findings.push({ ...known, id: "VRB-nieuw", titleNl: "Kaart zonder naam", component: "plattegrond", locations: [{ page: "P02", where: "#plattegrond > iframe" }], targets: [{ page: "P02", path: ["#plattegrond > iframe"], state: null }] });
  });
  following(now, first, [decided(first, solvedThen!.id, "opgelost", "2026-05-01"), decided(first, planned!.id, "gepland", "2026-12-31")]);
  const { history, cards } = deriveReport(now);
  const of = (findingId: string): { textNl: string; returned: boolean } => history!.ofCard[cards.find((card) => card.findingId === findingId || card.others.some((other) => other.id === findingId))!.id]!;
  assert.deepEqual(of(solvedThen!.findingIds[0]!), { textNl: "Gevonden in de ronde van 2 april 2026, en nu nog aanwezig. Besluit na de ronde van 2 april 2026: opgelost volgens de organisatie (1 mei 2026).", returned: true });
  assert.deepEqual(of(planned!.findingIds[0]!), { textNl: "Gevonden in de ronde van 2 april 2026, en nu nog aanwezig. Besluit na de ronde van 2 april 2026: herstel gepland (31 december 2026).", returned: false });
  assert.match(of("VRB-nieuw").textNl, /^Nieuw sinds de ronde van 2 april 2026: de pagina is toen ook onderzocht en het criterium is toen beoordeeld\.$/);
  assert.deepEqual(history!.returned.map((entry) => entry.cardId), [solvedThen!.id]);
  assert.deepEqual(history!.gone.map((entry) => entry.titleNl), [gone!.titleNl]);
  assert.match(history!.gone[0]!.textNl, /^De pagina is nu ook onderzocht en het criterium is nu beoordeeld\.$/);
  const count = first.defects!.length;
  assert.equal(history!.countsNl, `De ronde van 2 april 2026 vond ${count} gebreken. Daarvan zijn er ${count - 1} opnieuw gevonden en 1 niet meer. Nieuw in deze ronde: 1 gebrek.`);
  assert.deepEqual(history!.rows.map((row) => [row.dateNl, row.failed, row.defects]), [["2 april 2026", first.summary["2.2"].failed, count], ["2 oktober 2026", now.summary["2.2"].failed, count]]);
  assert.deepEqual(history!.cautionsNl, []);

  // Every form of the report says it, and the one who decided is in none.
  const markdown = renderMarkdown(now);
  const html = renderHtml(now);
  for (const text of [markdown, html]) {
    assert.ok(text.includes("Teruggekomen na het besluit opgelost") && text.includes("Niet meer gevonden") && text.includes(history!.countsNl));
    assert.ok(!text.includes("Een Beslisser"));
  }
  assert.equal(markdown.match(/^\*\*Teruggekomen\. Geschiedenis\.\*\* /gm)?.length, 1);
  assert.equal(html.match(/<nldd-tag [^>]*text="Teruggekomen"/g)?.length, 1);
  assert.ok(markdown.indexOf("## Rondes") > markdown.indexOf("## Samenvatting") && markdown.indexOf("## Rondes") < markdown.indexOf("## Gebreken"));
  // The writer of the summary does not see the counts of another round.
  assert.ok(!summarySourceText(now).includes("## Rondes"));
});

test("the history goes back as far as the rounds follow each other up", () => {
  const first = round("2025-04-02T09:00:00.000Z");
  const second = following(round("2026-04-02T09:00:00.000Z", (evaluation) => (evaluation.toolchain.toolbox.version = "0.0.2")), first);
  const third = following(round("2026-10-02T09:00:00.000Z", (evaluation) => (evaluation.toolchain.toolbox.version = "0.0.2")), second);
  const { history } = deriveReport(third);
  assert.deepEqual(history!.rows.map((row) => row.dateNl), ["2 april 2025", "2 april 2026", "2 oktober 2026"]);
  for (const entry of Object.values(history!.ofCard)) assert.match(entry.textNl, /^Gevonden in de ronde van 2 april 2025, en nu nog aanwezig\.$/);
  // Why the second round is not the same measurement as the first stays with the second round.
  assert.equal(history!.cautionsNl.length, 1);
  assert.match(history!.cautionsNl[0]!, /^2 april 2026: Een andere versie van loep: toen loep 0\.0\.1, nu loep 0\.0\.2\./);
  assert.ok(renderMarkdown(third).includes("Deze rondes zijn niet op dezelfde manier gemeten."));
});

test("the history follows from the findings, so merging and weighing again after evaluate keeps it right", () => {
  const first = round("2026-04-02T09:00:00.000Z");
  const now = following(round("2026-10-02T09:00:00.000Z"), first);
  const [one, two] = now.defects!;
  // Two defects of then are one now: it keeps both, and a severity from another scale is not called a change.
  now.defects = [{ ...one!, id: "VRB-G-samen", findingIds: [...one!.findingIds, ...two!.findingIds], alsoCriteria: [two!.mainCriterion] }, ...now.defects!.slice(2)];
  const { history } = deriveReport(now);
  assert.equal(history!.ofCard["VRB-G-samen"]!.textNl, "Gevonden in de ronde van 2 april 2026, en nu nog aanwezig.");
  assert.equal(history!.gone.length, 0);
  const lighter = now.defects!.find((defect) => defect.id !== "VRB-G-samen")!;
  const then = lighter.severity;
  lighter.severity = then === "laag" ? "hoog" : "laag";
  assert.ok(deriveReport(now).history!.ofCard[lighter.id]!.textNl.includes(`De ernst was toen ${then}.`));
  now.history!.weighed = true;
  assert.ok(!deriveReport(now).history!.ofCard[lighter.id]!.textNl.includes("De ernst was toen"));
});

test("a report that follows up nothing has no chapter about rounds and no history on its cards", () => {
  const plain = round("2026-10-02T09:00:00.000Z");
  assert.equal(deriveReport(plain).history, null);
  assert.doesNotMatch(renderMarkdown(plain), /## Rondes|Geschiedenis/);
  assert.doesNotMatch(renderHtml(plain), /id="rondes"|Geschiedenis/);
});

test("only a signed round is kept, with the decisions from its run and without the name of who decided", async () => {
  const run = tempDir("history-run-");
  const first = round("2026-04-02T09:00:00.000Z");
  writeFileSync(join(run, "evaluation.json"), canonicalJson(first));
  const defect = first.defects![0]!;
  mkdirSync(join(run, "besluiten"));
  writeFileSync(join(run, "besluiten", `${defect.id}.json`), JSON.stringify(decided(first, defect.id, "opgelost", "2026-05-01")));
  const concept = round("2026-10-02T09:00:00.000Z");
  await keepEarlierRound(concept, await readEvaluation(join(run, "evaluation.json")), run);
  assert.deepEqual([concept.followsUp, concept.history], [undefined, undefined]);

  mkdirSync(join(run, "signed"));
  const hash = evaluationHash(await readEvaluation(join(run, "evaluation.json")));
  writeFileSync(join(run, SIGNATURE_FILE), JSON.stringify({ name: "Een Ondertekenaar", role: "Directeur", organisation: "Gemeente Voorbeeld", signedAt: "2026-04-12T09:00:00.000Z", statementNl: "Gelezen.", evaluationSha256: hash, sealSha256: "5ea1".repeat(16) }));
  const now = round("2026-10-02T09:00:00.000Z");
  await keepEarlierRound(now, await readEvaluation(join(run, "evaluation.json")), run);
  assert.deepEqual([now.followsUp?.sha256, now.history?.rounds.map((entry) => entry.sha256)], [hash, [hash]]);
  assert.deepEqual(now.history!.defects.filter((entry) => entry.decision).map((entry) => [entry.id, entry.decision]), [[defect.id, { kind: "opgelost", date: "2026-05-01" }]]);
  assert.doesNotMatch(JSON.stringify(now), /Een Beslisser|Een Ondertekenaar/);
});
