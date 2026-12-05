import assert from "node:assert/strict";
import { test } from "node:test";
import { withStrandedFindings } from "../src/commands/evaluate.ts";
import { crossLoops, unruledCrossPoints, type MeasuredRecords } from "../src/commands/instrument-tasks.ts";
import { resolveCriterion, type CriterionInput, type CriterionResult, type Evaluation, type RoundVerdicts } from "../src/lib/evaluation.ts";
import { renderMarkdown } from "../src/lib/report-markdown.ts";
import { passedOnPlace, type CandidateRuling, type CrossCandidate, type Finding, type Verdict } from "../src/lib/verdict.ts";
import { criterionById } from "../src/lib/wcag.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";

// A finding the verifier of one criterion moves to another with "wrongCriterion" stays a finding
// until a round of that other criterion decides on it (#817). The case from a blind trial: the
// main menu comes after the footer on a narrow screen, found under 2.4.3 and moved to 2.1.1.
const HOME = "https://site.test/";
const FROM = "2.4.3";
const TO = "2.1.1";
const MENU = ["header", "nav.hoofdmenu"];
const records: MeasuredRecords = new Map([
  ["b-243-0001", { command: "taborder", target: { path: MENU }, page: { url: HOME } }],
  ["v-243-0001", { command: "taborder", target: { path: MENU }, page: { url: HOME } }],
  ["a-211-0001", { command: "taborder", target: { path: MENU }, page: { url: HOME } }],
  ["b-211-0001", { command: "look", target: null, page: { url: HOME } }],
  ["v-243-0002", { command: "look", target: null, page: { url: HOME } }],
  ["b-243-0002", { command: "look", target: null, page: { url: HOME } }],
]);

const menuFinding: Finding = { key: "F1", titleNl: "Hoofdmenu komt na de voettekst", observedNl: "Op een smal scherm komt het hoofdmenu in de tabvolgorde pas na de voettekst.", impactNl: "Wie met het toetsenbord werkt, moet eerst langs de hele pagina.", fixNl: "Zet het hoofdmenu in de code voor de inhoud.", severity: "hoog", owner: "techniek", component: "hoofdmenu", locations: [{ page: "P1", where: "hoofdmenu op een smal scherm" }], pagesAffected: "gemeten op P1", evidence: ["b-243-0001"] };
const ownFinding: Finding = { key: "F1", titleNl: "Zoekknop niet te bereiken", observedNl: "De zoekknop krijgt geen focus met Tab.", impactNl: "Wie met het toetsenbord werkt, kan niet zoeken.", fixNl: "Maak de zoekknop een knop.", severity: "hoog", owner: "techniek", component: "zoeken", locations: [{ page: "P1", where: "zoekknop in de kop" }], pagesAffected: "gemeten op P1", evidence: ["b-211-0001"] };
const REASON = "Het menu komt pas na de voettekst; de procedure zegt „een onderdeel dat met het toetsenbord niet op tijd te bereiken is, hoort bij 2.1.1”.";
const carrier: CrossCandidate = { criterion: TO, page: "P1", where: "hoofdmenu op een smal scherm", evidence: ["v-243-0001"], noteNl: "Het hoofdmenu komt op een smal scherm pas na de voettekst." };
const verdict = (criterion: string, outcome: Verdict["outcome"], findings: Finding[], extra: Partial<Verdict> = {}): Verdict => ({ criterion, outcome, rule: "R1", summaryNl: `Het oordeel over ${criterion}.`, observations: [], findings, ...extra });

/** 2.4.3: the judge found the menu, the verifier saw it again and moved it to 2.1.1. */
const fromRounds = (): RoundVerdicts => ({
  a: verdict(FROM, "failed", [menuFinding]),
  final: verdict(FROM, "passed", [], { crossCandidates: [carrier], verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: false, evidence: ["v-243-0001"], dropped: "wrongCriterion", belongsTo: TO, reasonNl: REASON }], attackNl: "Gezocht naar een andere fout in de volgorde; geen gevonden.", attackEvidence: ["v-243-0001"] } }),
});
/** 2.1.1: failed in every round on a defect of its own; the verifier ran while that of 2.4.3 did, so it never saw the menu. */
const failedTo = (finish?: Verdict): RoundVerdicts => ({
  a: verdict(TO, "failed", [ownFinding]),
  final: verdict(TO, "failed", [ownFinding], { verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: true, evidence: ["b-211-0001"] }] } }),
  ...(finish ? { finish } : {}),
});

/** What `evaluate` makes of both criteria. */
function evaluateBoth(to: RoundVerdicts, from: RoundVerdicts = fromRounds()): Record<string, CriterionResult> {
  const passing = new Map<string, RoundVerdicts>([[FROM, from], [TO, to]]);
  const inputs: CriterionInput[] = [FROM, TO].map((id) => {
    const verdicts = passing.get(id)!;
    return { criterion: criterionById(id)!, verdicts, procedure: null, provenance: { dossierSha256: null, verdictSha256: {} }, unruledNl: unruledCrossPoints(passing, id, [verdicts.final, verdicts.finish], records), loops: crossLoops(passing, id, records).loops };
  });
  const placed = withStrandedFindings(inputs, passing, records, "SITE");
  return Object.fromEntries(placed.map((input) => [input.criterion.id, resolveCriterion(input, "SITE")]));
}

test("a finding moved to a criterion that failed stays a finding there, not a limit, when no round of it decided on it", () => {
  const { [TO]: to, [FROM]: from } = evaluateBoth(failedTo());
  assert.equal(to!.outcome, "failed");
  assert.deepEqual(to!.findings.map((finding) => finding.titleNl), ["Zoekknop niet te bereiken", "Hoofdmenu komt na de voettekst"]);
  const moved = to!.findings[1]!;
  assert.deepEqual(moved.moved, { from: FROM, to: TO, key: "F1", how: "notTaken", reasonNl: REASON, evidence: ["v-243-0001"] });
  assert.equal(moved.criterion, TO);
  assert.equal(moved.key, `${FROM}/F1`, "the key cannot pass for one of this verdict");
  assert.notEqual(moved.id, to!.findings[0]!.id);
  // It stands once as a finding, not also as a place to check among the limits.
  assert.deepEqual((to!.limitsNl ?? []).map(passedOnPlace).filter((place) => place !== null), []);
  // At 2.4.3 it stays dropped, with where it went: the same defect is not a finding twice.
  assert.deepEqual([from!.outcome, from!.findings.length, from!.dropped?.map((entry) => entry.belongsTo)], ["passed", 0, [TO]]);
  // The report says where it came from.
  const evaluation = { ...exampleEvaluation(), criteria: [from!, to!] } as Evaluation;
  assert.match(renderMarkdown(evaluation), /Gevonden bij 2\.4\.3\. De controle daar plaatste dit gebrek bij dit criterium, en geen ronde van dit criterium heeft erover beslist\. Het staat hier daarom als bevinding\./);
});

test("a round of the criterion a finding was moved to decides on it: a finding there, no issue there, or the same finding of its own", () => {
  const ruling = (ruled: CandidateRuling["ruling"]): Verdict => verdict(TO, "failed", [ownFinding], { candidates: [{ id: "XV243-01", ruling: ruled, reasonNl: "Gemeten in de tabvolgorde op een smal scherm.", evidence: ["a-211-0001"], ...(ruled === "finding" ? { finding: "F2" } : {}) }], ...(ruled === "finding" ? { findings: [ownFinding, { ...menuFinding, key: "F2", evidence: ["a-211-0001"] }] } : {}) });
  // Taken over as a finding by the finishing round: it stands once, as that round wrote it.
  const taken = evaluateBoth(failedTo(ruling("finding")))[TO]!;
  assert.deepEqual([taken.findings.length, taken.findings.some((finding) => finding.moved)], [2, false]);
  // Ruled no issue there: that is a decision, and the finding is gone.
  assert.deepEqual(evaluateBoth(failedTo(ruling("noIssue")))[TO]!.findings.map((finding) => finding.titleNl), ["Zoekknop niet te bereiken"]);
  // Left open there is no decision: it stays a finding.
  assert.ok(evaluateBoth(failedTo(ruling("open")))[TO]!.findings.some((finding) => finding.moved?.how === "notTaken"));
  // The verifier of 2.1.1 found the same defect on its own: the same element measured the same way. It is not counted twice.
  const own = failedTo();
  own.final = { ...own.final!, findings: [ownFinding, { ...menuFinding, key: "V1", evidence: ["a-211-0001"] }] };
  assert.deepEqual(evaluateBoth(own)[TO]!.findings.map((finding) => finding.key), ["F1", "V1"]);
});

test("a finding moved to a criterion that did not fail stays an open point there until a round decides, and is no finding twice", () => {
  const passed: RoundVerdicts = { a: verdict(TO, "passed", []), final: verdict(TO, "passed", [], { verification: { judgeOutcome: "passed", findings: [], attackNl: "Gezocht naar een onderdeel dat met Tab niet te bereiken is.", attackEvidence: ["b-211-0001"] } }) };
  const { [TO]: to, [FROM]: from } = evaluateBoth(passed);
  assert.equal(to!.outcome, "cantTell", "a criterion cannot pass before a round looked at what was passed on");
  assert.deepEqual(to!.missingNl.map((point) => passedOnPlace(point)?.id), ["XV243-01"]);
  assert.deepEqual([to!.findings.length, from!.findings.length, from!.outcome], [0, 0, "passed"]);
});

test("a loop lets no finding vanish: passed back by the criterion it was moved to, it stays a finding where it was found", () => {
  // The finishing round of 2.1.1 measured the same order of the same menu and passed it back: a matter of 2.4.3.
  const back: Verdict = verdict(TO, "passed", [], { candidates: [{ id: "XV243-01", ruling: "otherCriterion", criterion: FROM, reasonNl: "Het menu is met Tab te bereiken; de volgorde hoort bij 2.4.3.", evidence: ["a-211-0001"] }], crossCandidates: [{ criterion: FROM, page: "P1", where: "hoofdmenu", evidence: ["a-211-0001"], noteNl: "Het menu is te bereiken, alleen laat; dat is de volgorde van 2.4.3." }] });
  const to: RoundVerdicts = { a: verdict(TO, "passed", []), final: verdict(TO, "passed", []), finish: back };
  const results = evaluateBoth(to);
  const [from, there] = [results[FROM]!, results[TO]!];
  // Before #817 both passed: the loop closed, and the report named it at both, as a finding at neither.
  assert.deepEqual([there.outcome, there.findings.length, there.missingNl], ["passed", 0, []]);
  assert.equal(from.outcome, "failed");
  assert.deepEqual(from.findings.map((finding) => [finding.titleNl, finding.moved?.how]), [["Hoofdmenu komt na de voettekst", "passedBack"]]);
  assert.match(from.summaryNl, /^Voldoet niet: de controle plaatste een bevinding bij 2\.1\.1, en een ronde van 2\.1\.1 gaf die terug\. Ze blijft daarom een bevinding bij dit criterium\. Het oordeel zonder die bevinding was voldoet: /);
  assert.deepEqual(from.dropped, [], "it is no dropped finding where it stays");
  assert.equal(from.crossLoops?.length, 1, "the loop is still named");
  // Where the criterion it was found at failed anyway, it is one finding more there.
  const failedFrom = fromRounds();
  failedFrom.final = { ...failedFrom.final!, outcome: "failed", findings: [{ ...ownFinding, key: "V1", evidence: ["v-243-0002"] }] };
  assert.deepEqual(evaluateBoth(to, failedFrom)[FROM]!.findings.map((finding) => finding.key), ["V1", `${FROM}/F1`]);
});

test("the same evaluation twice gives the same findings, and an evaluation without moves is untouched", () => {
  assert.deepEqual(evaluateBoth(failedTo()), evaluateBoth(failedTo()));
  const plain = fromRounds();
  plain.final = { ...plain.final!, crossCandidates: [], verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: false, evidence: ["v-243-0001"], dropped: "notReproduced", reasonNl: "Op een verse pagina staat het menu voor de voettekst." }] } };
  const results = evaluateBoth(failedTo(), plain);
  assert.deepEqual([results[TO]!.findings.length, results[FROM]!.outcome], [1, "passed"]);
  // A verifier that moved a finding and kept the same one under its own key: it is a finding here already, and not twice.
  const kept = fromRounds();
  kept.final = { ...kept.final!, outcome: "failed", findings: [{ ...menuFinding, key: "V1", evidence: ["v-243-0001"] }] };
  const twice = evaluateBoth(failedTo(), kept);
  assert.deepEqual([twice[FROM]!.findings.map((finding) => finding.key), twice[TO]!.findings.length], [["V1"], 1]);
});

test("a ruling on another candidate is no decision on the moved finding, also when the verifier described its place in other words", () => {
  // The judge of 2.4.3 passed two other places on to 2.1.1, and the verifier of 2.1.1 ruled on both. The verifier of
  // 2.4.3 passed the menu on in words of its own, on a look: only its observation ties that entry to the move.
  const otherPlaces: CrossCandidate[] = [
    { criterion: TO, page: "P2", where: "zoekveld in de kop", evidence: ["b-243-0002"], noteNl: "Het zoekveld krijgt geen focus." },
    { criterion: TO, page: "P3", where: "tabel met datums", evidence: ["b-243-0002"], noteNl: "Een tabel zonder koppen." },
  ];
  const from = fromRounds();
  from.a = { ...from.a!, crossCandidates: otherPlaces };
  from.final = { ...from.final!, crossCandidates: [{ ...carrier, where: "hoofdmenu op een smal scherm, ook op P2", evidence: ["v-243-0002"] }], verification: { ...from.final!.verification!, findings: [{ ...from.final!.verification!.findings[0]!, evidence: ["v-243-0002"] }] } };
  const ruled = failedTo();
  ruled.final = { ...ruled.final!, candidates: [{ id: "X243-01", ruling: "noIssue", reasonNl: "Het zoekveld krijgt wel focus.", evidence: ["b-211-0001"] }, { id: "X243-02", ruling: "finding", finding: "F1", reasonNl: "Hoort bij de zoekknop.", evidence: ["b-211-0001"] }] };
  const to = evaluateBoth(ruled, from)[TO]!;
  assert.ok(to.findings.some((finding) => finding.moved?.how === "notTaken"), "the menu is still a finding at 2.1.1");
  assert.deepEqual((to.limitsNl ?? []).map((point) => passedOnPlace(point)?.id).filter(Boolean), [], "and not also a place to check");
});

test("passed on to a third criterion, or ruled no issue where it was found, a moved finding does not fail the criterion it was found at", () => {
  const passedTo = (finish: Verdict): RoundVerdicts => ({ a: verdict(TO, "passed", []), final: verdict(TO, "passed", []), finish });
  // The finishing round of 2.1.1 placed it under 1.3.2: that is no passing back to 2.4.3.
  const onward = verdict(TO, "passed", [], { candidates: [{ id: "XV243-01", ruling: "otherCriterion", criterion: "1.3.2", reasonNl: "Een kwestie van de betekenisvolle volgorde.", evidence: ["a-211-0001"] }], crossCandidates: [{ criterion: "1.3.2", page: "P1", where: "hoofdmenu", evidence: ["a-211-0001"], noteNl: "De volgorde in de code." }] });
  assert.equal(evaluateBoth(passedTo(onward))[FROM]!.outcome, "passed");
  // The judge of 2.1.1 handed the same menu back to 2.4.3, and the finishing round of 2.4.3 ruled no issue on it: 2.4.3 decided.
  const back = verdict(TO, "passed", [], { candidates: [{ id: "XV243-01", ruling: "otherCriterion", criterion: FROM, reasonNl: "De volgorde hoort bij 2.4.3.", evidence: ["a-211-0001"] }] });
  const to = passedTo(back);
  to.a = { ...to.a!, crossCandidates: [{ criterion: FROM, page: "P1", where: "hoofdmenu", evidence: ["a-211-0001"], noteNl: "De volgorde hoort bij 2.4.3." }] };
  const from = fromRounds();
  from.finish = verdict(FROM, "passed", [], { candidates: [{ id: "X211-01", ruling: "noIssue", reasonNl: "De volgorde blijft begrijpelijk.", evidence: ["v-243-0001"] }] });
  assert.equal(evaluateBoth(to, from)[FROM]!.outcome, "passed");
});
