import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { merge, mergeInto } from "../src/commands/merge.ts";
import { weigh } from "../src/commands/weigh.ts";
import { writeEvaluation } from "../src/commands/sign.ts";
import { findingFingerprint, NOTHING_LEFT_NL, standingAdjustments, withWithdrawn, type AdjustedBy, type Adjustments, type StoredAdjustment } from "../src/lib/adjustment.ts";
import { criterionBasis } from "../src/lib/basis.ts";
import { compareEvaluations } from "../src/lib/difference.ts";
import { renderHtml } from "../src/lib/report-html.ts";
import { renderMarkdown } from "../src/lib/report-markdown.ts";
import { resolveCriterion, summarise, type CriterionInput, type CriterionResult, type Evaluation } from "../src/lib/evaluation.ts";
import type { Finding, Outcome, Verdict } from "../src/lib/verdict.ts";
import { criterionById } from "../src/lib/wcag.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { mergeAsAgent } from "./fixtures/merged.ts";
import { weighAsAgent, weighed } from "./fixtures/weighed.ts";
import { tempDir } from "./temp-dir.ts";

// What a withdrawn finding and an adjusted outcome do to a criterion, and to the grouping and the
// weighing that were made with the finding still there (#339). The command itself is in finish.test.ts.
const dirs: string[] = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const BY: AdjustedBy = { reasonNl: "De knop heeft wel een naam: die staat in aria-labelledby.", didNl: "Met NVDA op de startpagina de knop voorgelezen; de naam klinkt.", role: "Toetser", party: "other", adjustedAt: "2026-12-25T10:00:00.000Z", recordedVia: "terminal" };
const finding = (key: string, titleNl: string, where: string, page = "P01"): Finding => ({ key, titleNl, observedNl: `${titleNl}, gemeten op de pagina.`, impactNl: "Wie een schermlezer gebruikt, mist dit.", fixNl: "Geef het onderdeel een naam.", severity: "hoog", owner: "techniek", component: null, locations: [{ page, where }], pagesAffected: page, evidence: [`v-412-${key}`] });
const [MENU, SEARCH] = [finding("F1", "Menuknop zonder naam", "header > button.menu"), finding("F2", "Zoekveld zonder naam", "header > input.zoek")];
const verdict = (outcome: Outcome, findings: Finding[] = [], missingNl?: string[]): Verdict => ({ criterion: "4.1.2", outcome, rule: "R1", summaryNl: "Wat de verifieerder schreef.", observations: findings.map((entry) => ({ checkedNl: "Het onderdeel", howNl: "Gemeten", observedNl: "Geen naam", evidence: entry.evidence, ruling: "finding", finding: entry.key! })), findings, ...(missingNl ? { missingNl } : {}) });
const input = (final: Verdict, adjustments?: Adjustments, rest: Partial<CriterionInput> = {}): CriterionInput => ({ criterion: criterionById("4.1.2")!, verdicts: { a: final, final }, procedure: null, provenance: { dossierSha256: null, verdictSha256: {} }, ...(adjustments ? { adjustments } : {}), ...rest });
const without = (...gone: Finding[]): Adjustments => ({ withdrawals: new Map(gone.map((entry) => [findingFingerprint(entry), BY])), outcome: null });

test("a withdrawn finding no longer counts and stays with its criterion; the other finding keeps its identifier and fails it", () => {
  const before = resolveCriterion(input(verdict("failed", [MENU, SEARCH])), "SITE");
  const now = resolveCriterion(input(verdict("failed", [MENU, SEARCH]), without(MENU)), "SITE");
  assert.deepEqual([now.outcome, now.rule], ["failed", "R1"]);
  assert.deepEqual(now.findings, [before.findings[1]]);
  assert.deepEqual(now.withdrawnFindings, [{ ...before.findings[0], withdrawn: { position: 0, ...BY } }]);
  assert.match(now.summaryNl, /^Een persoon liet één bevinding bij dit criterium vervallen; één bevinding blijft staan\. De reden staat in bijlage A\./);
  assert.equal(before.withdrawnFindings, undefined);
  assert.equal(before.adjustment, undefined);
});

test("a criterion that loses its last finding does not pass: it stays open until a person says what is left", () => {
  const failed = verdict("failed", [MENU], ["proef werkte niet: de tweede browser gaf geen antwoord."]);
  const emptied = resolveCriterion(input(failed, without(MENU)), "SITE");
  assert.deepEqual([emptied.outcome, emptied.rule, emptied.findings, emptied.withdrawnFindings?.length], ["cantTell", null, [], 1]);
  assert.deepEqual(emptied.missingNl, [...failed.missingNl!, NOTHING_LEFT_NL]);
  assert.match(emptied.established!.noteNl, /^Niet meer vastgesteld: een persoon liet elke bevinding bij dit criterium vervallen\./);
  assert.deepEqual([emptied.established!.by, emptied.established!.before?.outcome, emptied.rounds.final], ["verification", "failed", "failed"], "what the agents concluded stays");
  assert.equal(criterionBasis(emptied, new Map()), "open");

  const answers = [failed.missingNl![0]!, NOTHING_LEFT_NL].map((pointNl) => ({ pointNl, didNl: "Elke pagina van de steekproef met NVDA nagelopen; alles heeft een naam.", outcome: "passed" as const, role: "Toetser", answeredAt: BY.adjustedAt }));
  const closed = resolveCriterion(input(failed, without(MENU), { answers }), "SITE");
  assert.deepEqual([closed.outcome, closed.established!.by, closed.established!.before?.outcome, closed.missingNl], ["passed", "person", "failed", []]);
  assert.match(closed.established!.noteNl, /Een persoon liet eerder elke bevinding bij dit criterium vervallen/);
  // Without the withdrawal the answer closes nothing: the verdict fails again.
  assert.equal(resolveCriterion(input(failed, undefined, { answers }), "SITE").outcome, "failed");
});

test("a withdrawal belongs to what the finding says: a finding on other observations counts", () => {
  const again = { ...MENU, evidence: ["v-412-0099"] };
  const now = resolveCriterion(input(verdict("failed", [again]), without(MENU)), "SITE");
  assert.deepEqual([now.outcome, now.findings.length, now.withdrawnFindings], ["failed", 1, undefined]);
});

test("a finding that was moved here can be withdrawn, and the criterion then has the outcome of its own verdict", () => {
  const stranded = [{ finding: MENU, move: { from: "1.1.1", to: "4.1.2", key: "F1", how: "passedBack" as const, reasonNl: "Hoort bij 4.1.2.", evidence: [] } }];
  assert.equal(resolveCriterion(input(verdict("passed"), undefined, { stranded }), "SITE").outcome, "failed");
  const now = resolveCriterion(input(verdict("passed"), without(MENU), { stranded }), "SITE");
  assert.deepEqual([now.outcome, now.withdrawnFindings?.map((entry) => entry.key)], ["passed", ["1.1.1/F1"]]);
});

test("a finding under the exemption for old documents is not withdrawn but exempt, and a withdrawal next to it leaves the criterion open", () => {
  const old = finding("F3", "Pdf zonder koppen", "blz. 1", "D01");
  const exemptDocuments = new Map([["D01", "2010-01-01T00:00:00.000Z"]]);
  const now = resolveCriterion(input(verdict("failed", [MENU, old]), without(MENU, old), { exemptDocuments }), "SITE");
  assert.deepEqual([now.outcome, now.withdrawnFindings?.map((entry) => entry.key), now.exemptFindings?.map((entry) => entry.key)], ["cantTell", ["F1"], ["F3"]]);
});

test("an adjusted outcome is the person's, and an adjustment to cantTell leaves the reason as a point", () => {
  const to = (outcome: Outcome): Adjustments => ({ withdrawals: new Map(), outcome: { ...BY, party: "owner", from: "passed", to: outcome } });
  const failed = resolveCriterion(input(verdict("passed"), to("failed")), "SITE");
  assert.deepEqual([failed.outcome, failed.rule, failed.established!.by, failed.established!.before?.outcome, failed.adjustment?.from, criterionBasis(failed, new Map())], ["failed", null, "person", "passed", "passed", "person"]);
  assert.match(failed.established!.noteNl, /^Bijgesteld door een persoon, niet door een instrument \(functie: Toetser; hoort bij de eigenaar van de site\)\./);
  assert.match(failed.summaryNl, /^Een persoon heeft het oordeel bijgesteld van voldoet naar voldoet niet\./);
  const open = resolveCriterion(input(verdict("passed"), to("cantTell")), "SITE");
  assert.deepEqual([open.outcome, open.missingNl], ["cantTell", [`mens nodig: ${BY.reasonNl}`]]);
});

test("the last step about a finding or an outcome holds, and an outcome only for the verdict it was given to", () => {
  const base = { ...BY, name: "Een Toetser" };
  const step = (state: "withdrawn" | "restored"): StoredAdjustment => ({ ...base, kind: "finding", state, finding: { id: "SITE-4.1.2-0001", titleNl: MENU.titleNl, sha256: findingFingerprint(MENU) } });
  assert.equal(standingAdjustments([step("withdrawn")], null).withdrawals.size, 1);
  assert.equal(standingAdjustments([step("withdrawn"), step("restored")], null).withdrawals.size, 0);
  assert.ok(!JSON.stringify([...standingAdjustments([step("withdrawn")], null).withdrawals]).includes("Een Toetser"), "the name stays in the file of the run");
  const outcome = (state: "adjusted" | "restored"): StoredAdjustment => ({ ...base, kind: "outcome", state, from: "passed", to: "failed", verdictSha256: "a" });
  assert.equal(standingAdjustments([outcome("adjusted")], "a").outcome?.to, "failed");
  assert.deepEqual([standingAdjustments([outcome("adjusted")], "b").outcome, standingAdjustments([outcome("adjusted")], "b").staleOutcome], [null, true]);
  assert.equal(standingAdjustments([outcome("adjusted"), outcome("restored")], "a").outcome, null);
});

/** The evaluation after a person withdrew these findings, as `evaluate` leaves it before it groups and weighs. */
function withdraw(evaluation: Evaluation, ids: string[]): Evaluation {
  const criteria = evaluation.criteria.map((criterion): CriterionResult => {
    const gone = criterion.findings.filter((entry) => ids.includes(entry.id));
    if (gone.length === 0) return criterion;
    const findings = criterion.findings.filter((entry) => !ids.includes(entry.id));
    return { ...criterion, outcome: findings.length > 0 ? "failed" : "cantTell", findings, withdrawnFindings: gone.map((entry) => ({ ...entry, withdrawn: { position: criterion.findings.indexOf(entry), ...BY } })) };
  });
  return { ...evaluation, criteria, summary: summarise(criteria) };
}

test("the grouping and the weighing hold after a withdrawal, without an agent doing either again", async () => {
  const dir = tempDir("loep-adjust-");
  dirs.push(dir);
  mkdirSync(join(dir, "verdicts"), { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ steps: [] }));
  const path = join(dir, "evaluation.json");
  const read = (): Evaluation => ({ ...(JSON.parse(readFileSync(path, "utf8")) as Evaluation), signature: null });
  // Another judge reported the search field without a name too, in other words.
  const example = exampleEvaluation();
  const named = example.criteria.find((criterion) => criterion.id === "4.1.2")!.findings;
  const labels = example.criteria.find((criterion) => criterion.id === "3.3.2")!;
  labels.outcome = "failed";
  labels.findings = [{ ...named[1]!, id: "VRB-3.3.2-aaaa", criterion: "3.3.2", titleNl: "Zoekveld zonder label", fixNl: "Zet een label bij het zoekveld en koppel het.", component: null, locations: [{ page: "P01", where: "het zoekveld in de kop" }] }];
  example.summary = summarise(example.criteria);
  await writeEvaluation(path, example);
  const grouped = await merge(dir);
  assert.deepEqual([grouped.proposal, grouped.pairs], ["not-run", 1]);
  // The second step joins them; and the weighing of what came out.
  const names = ["VRB-3.3.2-aaaa", named[1]!.id];
  const single = read().defects!.filter((defect) => !defect.findingIds.some((id) => names.includes(id)));
  assert.deepEqual(await mergeAsAgent(dir, () => "both"), { problems: [], next: null });
  await merge(dir);
  const whole = weighed(read());
  const entries = whole.criteria.flatMap((criterion) => criterion.findings).map((entry) => ({ finding: entry.id, ...entry.weighing! }));
  await weigh(dir);
  assert.deepEqual(await weighAsAgent(dir, { tasks: whole.weighing!.tasks!, findings: entries, together: whole.weighing!.together! }), { problems: [], next: null });
  assert.equal((await weigh(dir)).weighing, "applied");
  const before = read();
  assert.equal(before.merge!.proposal.status, "applied");

  const [gone, left] = names as [string, string];
  await writeEvaluation(path, withdraw(before, [gone]));
  const result = await merge(dir);
  const now = read();
  assert.deepEqual([now.merge!.proposal.status, now.weighing!.status, result.weighed!.weighing], ["applied", "applied", "applied"], "neither step has to be done again");
  const joined = before.defects!.find((defect) => defect.findingIds.includes(gone))!;
  const narrowed = now.defects!.find((defect) => defect.id === joined.id)!;
  assert.deepEqual([narrowed.findingIds, narrowed.mainFindingId, narrowed.mergedBy], [[left], left, []]);
  assert.equal(narrowed.titleNl, now.criteria.flatMap((criterion) => criterion.findings).find((entry) => entry.id === left)!.titleNl);
  // What was weighed of the others did not move, and the numbers of the other defects did not either.
  const others = (evaluation: Evaluation) => evaluation.criteria.flatMap((criterion) => criterion.findings).filter((entry) => entry.id !== gone).map((entry) => [entry.id, entry.severity, entry.weighing]);
  assert.deepEqual(others(now), others(before));
  assert.deepEqual(now.defects!.filter((defect) => defect.id !== joined.id), before.defects!.filter((defect) => defect.id !== joined.id));
  assert.ok(!now.weighing!.together!.some((entry) => entry.findings.includes(gone)));
  assert.ok(!now.defects!.some((defect) => defect.findingIds.includes(gone)));
  assert.deepEqual(withWithdrawn(now).criteria.find((criterion) => criterion.id === "3.3.2")!.findings.map((entry) => entry.id), [gone], "put back in its place");

  // A defect that loses its only finding is gone.
  const lone = single[0]!;
  await writeEvaluation(path, withdraw(before, lone.findingIds));
  await merge(dir);
  assert.ok(!read().defects!.some((defect) => defect.id === lone.id));
  assert.equal(read().defects!.length, before.defects!.length - 1);
  assert.equal(read().weighing!.status, "applied");
  // And counting again, everything is as it was.
  await writeEvaluation(path, before);
  await merge(dir);
  assert.deepEqual([read().defects, read().merge], [before.defects, before.merge]);
});

test("a comparison says that a person withdrew the finding, not that it was repaired", async () => {
  const dir = tempDir("loep-adjust-");
  dirs.push(dir);
  const [then, now] = [exampleEvaluation(), exampleEvaluation()];
  await mergeInto(dir, then);
  const gone = then.criteria.find((criterion) => criterion.id === "1.4.3")!.findings[0]!;
  const after = withdraw(now, [gone.id]);
  const resolved = compareEvaluations(then, after).resolved;
  assert.deepEqual(resolved.map((entry) => entry.id), [gone.id]);
  assert.match(resolved[0]!.examinedNl!, /een persoon liet dezelfde bevinding nu vervallen/);
  assert.match(compareEvaluations(after, then).fresh[0]!.examinedNl!, /een persoon liet dezelfde bevinding toen vervallen/);
});

test("the report shows a withdrawn finding as withdrawn, with why and by whom, and leaves it out of the defects", () => {
  const evaluation = exampleEvaluation();
  const old = evaluation.criteria.find((criterion) => criterion.id === "1.4.3")!;
  const { id: _id, criterion: _criterion, ...raw } = old.findings[0]!;
  const again = (criterion: string, given: Verdict, adjustments: Adjustments): CriterionResult => ({ ...resolveCriterion({ ...input(given, adjustments), criterion: criterionById(criterion)! }, "VRB"), challengeNl: null });
  const emptied = again("1.4.3", { ...verdict("failed", [raw as Finding]), criterion: "1.4.3" }, without(raw as Finding));
  const adjusted = again("1.4.1", { ...verdict("passed"), criterion: "1.4.1" }, { withdrawals: new Map(), outcome: { ...BY, party: "owner", reasonNl: "Een link in de tekst is alleen aan de kleur te herkennen.", from: "passed", to: "failed" } });
  const criteria = evaluation.criteria.map((criterion) => (criterion.id === "1.4.3" ? emptied : criterion.id === "1.4.1" ? adjusted : criterion));
  const now: Evaluation = { ...evaluation, criteria, summary: summarise(criteria) };
  const markdown = renderMarkdown(now);
  assert.match(markdown, /^\| <a id="sc-1\.4\.3"><\/a>\[1\.4\.3 [^|]+\| AA \| \? Kan niet bepalen \| \[1 bevinding vervallen door een persoon\]\(#bijlage-1\.4\.3\)<br>\[Open: 1 punt/m);
  const entry = markdown.split('<a id="bijlage-1.4.3"></a>')[1]!.split('<a id="bijlage-')[0]!;
  assert.match(entry, /\*\*Vervallen bevinding VRB-1\.4\.3-\w+: Grijze hulptekst heeft te weinig contrast\*\*\n\n- Reden: De knop heeft wel een naam[^\n]+\n- Nagegaan: Met NVDA[^\n]+\n- Door een persoon \(functie: Toetser; hoort niet bij de eigenaar van de site\), bevestigd in een terminal op 25 december 2026 om 11:00\n- Wat het onderzoek schreef: De hulptekst/);
  assert.match(entry, /Controle, met de vervallen bevindingen erbij: Voldoet niet\. Zonder wat een persoon liet vervallen: Kan niet bepalen\./);
  assert.match(entry, /Zekerheid: Niet meer vastgesteld: een persoon liet elke bevinding bij dit criterium vervallen\./);
  assert.match(markdown, /^\| <a id="sc-1\.4\.1">[^\n]+\| ✕ Voldoet niet \| Bijgesteld door een persoon \|$/m);
  assert.match(markdown, /### Door een persoon vastgesteld\n\n[^\n]+\n\n- \[1\.4\.1 [^\]]+\]\(#sc-1\.4\.1\): Een link in de tekst is alleen aan de kleur te herkennen \(functie: Toetser\)/);
  assert.match(markdown, /Een persoon liet 1 bevinding vervallen; die telt niet mee en staat met de reden in bijlage A\./);
  const html = renderHtml(now);
  assert.match(html, /Vervallen bevinding VRB-1\.4\.3-\w+: Grijze hulptekst/);
  assert.match(html, /1 bevinding vervallen door een persoon/);
  assert.match(html, /Bijgesteld door een persoon/);
  // Without any of it the report has none of these words.
  assert.doesNotMatch(renderMarkdown(evaluation), /vervallen door een persoon|Bijstellen door een persoon|Bijgesteld/);
});
