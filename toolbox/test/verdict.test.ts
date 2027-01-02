import { engineRulesNl } from "../src/commands/instrument-tasks.ts";
import { readTemplate } from "../src/lib/templates.ts";
import { loadProcedure } from "../src/lib/procedures.ts";
import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionRuleProblems,
  leftOutParts,
  citedObservations,
  failedEngineRules,
  frameFocusProblems,
  notLoadedProblems,
  KINDS_AFTER_FINISH,
  NOT_SENT,
  notSentOrigins,
  notSentPointProblems,
  outsideScopePointProblems,
  OPEN_POINT_KINDS,
  openPoint,
  OUTSIDE_SCOPE,
  UNREACHABLE,
  waitsOnlyOnSending,
  indexObservations,
  validateCandidates,
  validateJudgeVerdict,
  quotedFragments,
  rowsToExplain,
  placesToMeasure,
  searchableText,
  validateVerification,
  pagesOfObservation,
  addressedPages,
  type CandidateList,
  type Finding,
  type JudgeContext,
  type ObservationRecordLike,
  type UncheckedFinding,
  type Verdict,
  type VerificationContext,
} from "../src/lib/verdict.ts";

const record = (id: string, command: string, extra: Partial<ObservationRecordLike> = {}): ObservationRecordLike => ({ id, command, error: null, state: { start: { url: "http://127.0.0.1:4710/" } }, result: {}, ...extra });

const observations = indexObservations([
  record("j143-0001", "open"),
  record("j143-0002", "look"),
  record("j143-0003", "contrast", { result: { agreement: "agree", differences: [] } }),
  record("j143-0004", "contrast", { result: { agreement: "disagree", differences: ["pixel-screenshot 3.9, axe-core 4.6"] } }),
  record("j143-0005", "crop"),
  record("j143-0006", "click"),
  record("j143-0007", "contrast", { error: "het element is van de pagina verdwenen" }),
  record("j143-0008", "look", { state: null }),
  record("j143-0009", "engines", { result: { agreement: "disagree", differences: ["1.3.1: axe-core passed, alfa failed"] } }),
  record("j143-0010", "contrast", { result: { agreement: "single", differences: [], methods: [{ method: "pixel-screenshot", knownUnreliable: "op een achtergrondafbeelding geeft de pixelmeting niet het slechtste geval" }] } }),
  record("v143-0001", "open"),
  record("v143-0002", "contrast", { result: { agreement: "agree", differences: [] } }),
  record("v143-0003", "look"),
]);

const context: JudgeContext = { criterion: "1.4.3", evidenceNames: ["contrast"], pageLabels: ["P01", "P02"], observations, candidateIds: [], passCommands: ["contrast"], decisiveCommands: ["contrast"] };
const seen = { checkedNl: "Tekst op de startpagina", howNl: "Contrast gemeten op de knop", observedNl: "9,1 op 1 bij een eis van 4,5", evidence: ["contrast", "j143-0003"], ruling: "noIssue" as const };
const finding: Finding = { key: "F1", titleNl: "Datum te licht", observedNl: "Grijs op wit, 3,9 op 1.", impactNl: "Slechtzienden lezen de datum niet.", fixNl: "Maak de tekst donkerder.", severity: "midden", owner: "design", component: null, locations: [{ page: "P01", where: ".datum", heading: "Nieuws" }], pagesAffected: "P01", evidence: ["j143-0003"] };
const passed: Verdict = { criterion: "1.4.3", outcome: "passed", rule: "R2", summaryNl: "Alle gemeten tekst haalt de eis, ook in het geopende menu.", observations: [seen], findings: [] };
const failed: Verdict = { ...passed, outcome: "failed", rule: "R1", findings: [finding] };

test("the index reads what a verdict may lean on from the observation records", () => {
  assert.deepEqual(observations.get("j143-0004"), { command: "contrast", failed: false, replayable: true, agreement: "disagree", differences: ["pixel-screenshot 3.9, axe-core 4.6"], unreliable: false });
  assert.equal(observations.get("j143-0009")!.command, "rules", "an older command name is read as the current one");
  assert.equal(observations.get("j143-0010")!.unreliable, true);
  assert.equal(observations.get("j143-0007")!.failed, true);
  assert.equal(observations.get("j143-0008")!.replayable, false);
  assert.equal(observations.get("j143-0002")!.agreement, null);
});

test("an observation of source counts as one of parse, its new name (#327)", () => {
  const parsed = indexObservations([record("j411-0001", "open"), record("j411-0002", "source", { result: { agreement: "agree", differences: [] } })]);
  assert.equal(parsed.get("j411-0002")!.command, "parse");
  const seenParse = { ...seen, evidence: ["j411-0002"] };
  const parseContext: JudgeContext = { ...context, criterion: "4.1.1", evidenceNames: [], observations: parsed, passCommands: ["parse"], decisiveCommands: [] };
  assert.deepEqual(validateJudgeVerdict({ ...passed, criterion: "4.1.1", observations: [seenParse] }, parseContext).filter((problem) => problem.includes("parse")), []);
});

test("2.5.7 is failed only with a carry on the record, and then it is", () => {
  const procedure = loadProcedure("2.5.7");
  const log = indexObservations([record("j257-0001", "open"), record("j257-0002", "drag"), record("j257-0003", "click"), record("j257-0004", "carry")]);
  const dragging: JudgeContext = { ...context, criterion: "2.5.7", session: "j257", evidenceNames: [], observations: log, passCommands: procedure.passCommands, decisiveCommands: [], failCommands: procedure.failCommands };
  const needs = (evidence: string[]): string[] => validateJudgeVerdict({ ...failed, criterion: "2.5.7", findings: [{ ...finding, evidence }] }, dragging).filter((problem) => problem.includes("fail_observations"));
  assert.match(needs(["j257-0002", "j257-0003"]).join(), /observation of your own session of "carry"/, "a drag that works and a click that shows nothing do not settle it");
  assert.deepEqual(needs(["j257-0002", "j257-0004"]), [], "a window that two clicks do not move either stays a failure");
});

test("a failure on a rule with fail_observations cites that instrument (#318)", () => {
  const zoomed = indexObservations([record("j144-0001", "open"), record("j144-0002", "look"), record("j144-0003", "zoom")]);
  const zoomContext: JudgeContext = { ...context, criterion: "1.4.4", evidenceNames: [], observations: zoomed, passCommands: ["zoom", "look"], decisiveCommands: [], failCommands: { R2: ["zoom"], R4: ["zoom"] } };
  const lost = { ...finding, evidence: ["j144-0002"] };
  const onLook: Verdict = { ...failed, criterion: "1.4.4", rule: "R4", findings: [lost], observations: [{ ...seen, evidence: ["j144-0002"] }] };
  assert.match(validateJudgeVerdict(onLook, zoomContext).join(), /findings\[0\]: a "failed" outcome on R4 for this criterion needs, in the evidence of every finding, an observation of your own session of "zoom"/);
  const judging: JudgeContext = { ...zoomContext, session: "j144" };
  assert.equal(validateJudgeVerdict({ ...onLook, findings: [{ ...lost, evidence: ["j144-0002", "j144-0003"] }] }, judging).filter((problem) => problem.includes("fail_observations")).length, 0, "a finding that cites a zoom of one's own will do");
  // A zoom elsewhere in the verdict, or of another session, does not carry the finding (#361).
  assert.match(validateJudgeVerdict({ ...onLook, observations: [{ ...seen, evidence: ["j144-0003"] }] }, judging).join(), /fail_observations/);
  const otherSession = indexObservations([record("j144-0001", "open"), record("j144-0002", "look"), record("v144-0001", "zoom")]);
  assert.match(validateJudgeVerdict({ ...onLook, findings: [{ ...lost, evidence: ["j144-0002", "v144-0001"] }] }, { ...judging, observations: otherSession }).join(), /fail_observations/);
  assert.equal(validateJudgeVerdict({ ...onLook, rule: "R1" }, zoomContext).filter((problem) => problem.includes("fail_observations")).length, 0, "a rule without it asks nothing");
});

test("a judge verdict that points at recorded observations is accepted", () => {
  assert.deepEqual(validateJudgeVerdict(passed, context), []);
  assert.deepEqual(validateJudgeVerdict(failed, context), []);
  // Without a dossier every reference is an observation.
  assert.deepEqual(validateJudgeVerdict({ ...passed, observations: [{ ...seen, evidence: ["j143-0003"] }] }, { ...context, evidenceNames: [] }), []);
});

test("a verdict cannot pass without observations or fail without a finding", () => {
  assert.match(validateJudgeVerdict({ ...passed, observations: [] }, context).join(), /observations: at least one is required/);
  assert.match(validateJudgeVerdict({ ...passed, outcome: "failed" }, context).join(), /needs at least one finding/);
  assert.match(validateJudgeVerdict({ ...passed, findings: [finding] }, context).join(), /cannot carry findings/);
  assert.match(validateJudgeVerdict({ ...passed, outcome: "cantTell" }, context).join(), /must say in missingNl/);
  const elsewhere = { ...finding, locations: [{ ...finding.locations[0]!, page: "P99" }] };
  assert.match(validateJudgeVerdict({ ...failed, findings: [elsewhere] }, context).join(), /page "P99" is not in the legend/);
});

test("evidence is an observation, a part of the dossier or an existing file", () => {
  assert.match(validateJudgeVerdict({ ...passed, observations: [{ ...seen, evidence: ["j143-0099"] }] }, context).join(), /"j143-0099" is not in the observation log/);
  assert.match(validateJudgeVerdict({ ...passed, observations: [{ ...seen, evidence: ["j143-0003", "pages/x.png"] }] }, context).join(), /not an existing file/);
  assert.deepEqual(validateJudgeVerdict({ ...passed, observations: [{ ...seen, evidence: ["j143-0003", "pages/x.png"] }] }, { ...context, fileExists: (ref) => ref === "pages/x.png" }), []);
  // A path inside a part is refused as before, with the name to give instead.
  assert.match(validateJudgeVerdict({ ...passed, observations: [{ ...seen, evidence: ["j143-0003", "contrast.failed"] }] }, context).join(), /evidence "contrast\.failed" points inside the dossier part "contrast"; name the part itself: "contrast"/);
});

test("a finding needs a look or measure observation that succeeded in a replayable state", () => {
  const withEvidence = (evidence: string[]): Verdict => ({ ...failed, findings: [{ ...finding, evidence }] });
  assert.match(validateJudgeVerdict(withEvidence(["contrast"]), context).join(), /a finding needs at least one observation/);
  assert.match(validateJudgeVerdict(withEvidence(["j143-0006"]), context).join(), /a finding needs at least one observation/, "an action is not a look");
  assert.match(validateJudgeVerdict(withEvidence(["j143-0007"]), context).join(), /a finding needs at least one observation/, "a failed command shows nothing");
  assert.match(validateJudgeVerdict(withEvidence(["j143-0008"]), context).join(), /a finding needs at least one observation/, "no start page, no replay");
  assert.deepEqual(validateJudgeVerdict(withEvidence(["j143-0010"]), context), [], "a flag names one known failure; it does not disqualify the measurement");
  assert.deepEqual(validateJudgeVerdict(withEvidence(["j143-0006", "j143-0005"]), context), []);
  assert.match(validateJudgeVerdict({ ...failed, findings: [{ ...finding, key: undefined }] }, context).join(), /key must be/);
  assert.match(validateJudgeVerdict({ ...failed, findings: [finding, finding] }, context).join(), /used twice/);
});

test("a pass needs observations, and the ones the procedure names", () => {
  assert.match(validateJudgeVerdict({ ...passed, observations: [{ ...seen, evidence: ["contrast"] }] }, context).join(), /needs at least one observation of a look or measure command/);
  assert.match(validateJudgeVerdict({ ...passed, observations: [{ ...seen, evidence: ["j143-0002"] }] }, context).join(), /must cite an observation of "contrast"/);
  assert.deepEqual(validateJudgeVerdict({ ...passed, observations: [{ ...seen, evidence: ["j143-0002"] }] }, { ...context, passCommands: [] }), []);
});

test("a pass may not lean on a measurement whose methods disagree, unless a closer look settled it", () => {
  const leaning: Verdict = { ...passed, observations: [{ ...seen, evidence: ["j143-0003", "j143-0004"] }] };
  assert.match(validateJudgeVerdict(leaning, context).join(), /methods that disagree/);
  assert.match(validateJudgeVerdict({ ...leaning, resolved: [{ observations: ["j143-0004"], by: ["j143-0004"], howNl: "Nog eens gekeken naar de uitsnede." }] }, context).join(), /methods that disagree/);
  assert.match(validateJudgeVerdict({ ...leaning, resolved: [{ observations: ["j143-0004"], by: ["j143-0006"], howNl: "Nog eens gekeken naar de uitsnede." }] }, context).join(), /methods that disagree/, "an action settles nothing");
  assert.deepEqual(validateJudgeVerdict({ ...leaning, resolved: [{ observations: ["j143-0004"], by: ["j143-0005"], howNl: "Op de uitsnede staat de tekst op een egaal wit vlak." }] }, context), []);
  // The disagreement stays visible in a failure or an open question without further ceremony.
  assert.deepEqual(validateJudgeVerdict({ ...leaning, outcome: "cantTell", missingNl: ["mens nodig: de twee methoden geven 3,9 en 4,6 voor de datum op P01."] }, context), []);
  // Engines that disagree about another criterion do not stand in the way.
  assert.deepEqual(validateJudgeVerdict({ ...passed, observations: [{ ...seen, evidence: ["j143-0003", "j143-0009"] }] }, context), []);
  assert.match(validateJudgeVerdict({ ...passed, criterion: "1.3.1", observations: [{ ...seen, evidence: ["j143-0003", "j143-0009"] }] }, { ...context, criterion: "1.3.1", decisiveCommands: ["rules"] }).join(), /methods that disagree/);
});

test("every candidate of the walk-through gets a ruling", () => {
  const withCandidates = { ...context, candidateIds: ["P01-K01", "P01-K02"] };
  assert.match(validateJudgeVerdict(failed, withCandidates).join(), /candidate "P01-K01" has no ruling/);
  const border = { criterion: "1.4.11", page: "P01", where: "rand van het zoekveld", evidence: ["j143-0005"], noteNl: "De rand van het zoekveld is lichtgrijs op wit." };
  const ruled: Verdict = { ...failed, candidates: [{ id: "P01-K01", ruling: "finding", finding: "F1", reasonNl: "Gemeten: 3,9 op 1." }, { id: "P01-K02", ruling: "otherCriterion", criterion: "1.4.11", reasonNl: "Het gaat om de rand van een veld." }], crossCandidates: [border] };
  assert.deepEqual(validateJudgeVerdict(ruled, withCandidates), []);
  // A ruling alone reaches nobody: the criterion it names is given only what crossCandidates passes on.
  assert.match(validateJudgeVerdict({ ...ruled, crossCandidates: undefined }, withCandidates).join(), /candidates\[1\]: a candidate for criterion 1\.4\.11 reaches that criterion only through an entry for it in crossCandidates/);
  assert.match(validateJudgeVerdict({ ...ruled, crossCandidates: [{ ...border, criterion: "1.3.1" }] }, withCandidates).join(), /for criterion 1\.4\.11 reaches that criterion only/);
  assert.match(validateJudgeVerdict({ ...ruled, candidates: [{ ...ruled.candidates![0]!, finding: "F9" }, ruled.candidates![1]!] }, withCandidates).join(), /names the key of that finding/);
  assert.match(validateJudgeVerdict({ ...ruled, candidates: [ruled.candidates![0]!, { ...ruled.candidates![1]!, criterion: "1.4.3" }] }, withCandidates).join(), /names that criterion/);
  assert.match(validateJudgeVerdict({ ...ruled, candidates: [...ruled.candidates!, { id: "P09-K01", ruling: "noIssue", reasonNl: "Niets aan de hand hier." }] }, withCandidates).join(), /is not a candidate for this criterion/);
  assert.match(validateJudgeVerdict({ ...passed, candidates: [{ id: "P01-K01", ruling: "open", reasonNl: "Niet kunnen openen." }, { id: "P01-K02", ruling: "noIssue", reasonNl: "Gemeten en in orde." }] }, withCandidates).join(), /cannot leave a candidate open/);
});

const verifierContext: VerificationContext = { ...context, session: "v143", judge: failed };
const reproduced: Verdict = {
  ...failed,
  findings: [{ ...finding, evidence: ["j143-0003", "v143-0002"] }],
  observations: [{ ...seen, evidence: ["v143-0002"] }],
  verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: true, evidence: ["v143-0002"] }] },
};

test("the verifier reproduces a finding with its own observations", () => {
  assert.deepEqual(validateVerification(reproduced, verifierContext), []);
  const borrowed = { ...reproduced, findings: [finding], verification: { ...reproduced.verification!, findings: [{ key: "F1", reproduced: true, evidence: ["j143-0003"] }] } };
  const problems = validateVerification(borrowed, verifierContext).join("\n");
  assert.match(problems, /reproduced needs at least one look or measure observation of session "v143"/);
  assert.match(problems, /a finding needs at least one observation of session "v143"/);
  assert.match(validateVerification({ ...reproduced, verification: undefined }, verifierContext).join(), /verification: the final verdict must say/);
  assert.match(validateVerification({ ...reproduced, verification: { ...reproduced.verification!, findings: [] } }, verifierContext).join(), /every finding of the judge needs exactly one entry/);
});

test("a reproduced finding does not lose an element or a place of the judge without a reason", () => {
  const place = finding.locations[0]!;
  const wide = { ...finding, locations: [{ ...place, where: "venster `div.venster` met kruisje `div.venster-sluit`" }, { ...place, where: "tekst uit beeld/bord.png" }] };
  const narrow = { ...finding, locations: [{ ...place, where: "kruisje `div.venster-sluit` in het venster" }] };
  assert.deepEqual(leftOutParts(wide, wide), []);
  // The longer selector does not stand in for the shorter one, and a file name is no selector.
  assert.deepEqual(leftOutParts(wide, narrow), ['"div.venster"', `1 of the 2 places on ${place.page}`]);
  const context = { ...verifierContext, judge: { ...failed, findings: [wide] } };
  const shrunk = { ...reproduced, findings: [{ ...narrow, evidence: reproduced.findings[0]!.evidence }] };
  assert.match(validateVerification(shrunk, context).join(), /no longer names "div\.venster".*say in leftOutNl why/);
  const explained = { ...shrunk, verification: { ...shrunk.verification!, findings: [{ ...shrunk.verification!.findings[0]!, leftOutNl: "Het venster zelf heeft op een verse pagina wel een rol en een naam." }] } };
  assert.doesNotMatch(validateVerification(explained, context).join(), /no longer names/);
});

test("a finding that is not reproduced is dropped with a reason, and never becomes a pass", () => {
  const dropped: Verdict = {
    ...passed,
    outcome: "cantTell",
    rule: "R3",
    missingNl: ["proef werkte niet: de datum op P01 gaf bij een nieuwe meting 4,6 op 1; de bevinding is niet gereproduceerd."],
    attempts: [{ missing: 1, triedNl: "De datum op P01 twee keer gemeten op een verse pagina, met contrast en met een uitsnede.", evidence: ["v143-0002", "v143-0003"] }],
    observations: [{ ...seen, evidence: ["v143-0002"] }],
    verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: false, evidence: ["v143-0002"], dropped: "notReproduced", reasonNl: "Op een verse pagina meet de datum 4,6 op 1." }] },
  };
  assert.deepEqual(validateVerification(dropped, verifierContext), []);
  assert.match(validateVerification({ ...dropped, outcome: "passed", missingNl: undefined }, verifierContext).join(), /the final outcome can only be failed, cantTell/);
  assert.match(validateVerification({ ...dropped, verification: { ...dropped.verification!, findings: [{ key: "F1", reproduced: false, evidence: [] }] } }, verifierContext).join(), /dropped must be one of/);
  assert.match(validateVerification({ ...dropped, verification: { ...dropped.verification!, findings: [{ key: "F1", reproduced: false, evidence: [], dropped: "wrongCriterion", reasonNl: "Dit gaat over de rand van het veld." }] } }, verifierContext).join(), /belongsTo/);
  // Dropped because it belongs elsewhere: it is passed on there, with an observation of the verifier's own.
  const elsewhere = { ...dropped.verification!, findings: [{ key: "F1", reproduced: false, evidence: ["v143-0003"], dropped: "wrongCriterion" as const, belongsTo: "1.4.11", reasonNl: "Dit gaat over de rand van het veld, niet over tekst." }] };
  assert.match(validateVerification({ ...dropped, verification: elsewhere }, verifierContext).join(), /belongs to criterion 1\.4\.11 reaches that criterion only through an entry for it in crossCandidates/);
  assert.deepEqual(validateVerification({ ...dropped, verification: elsewhere, crossCandidates: [{ criterion: "1.4.11", page: "P01", where: "rand van het zoekveld", evidence: ["v143-0003"], noteNl: "De rand van het zoekveld is lichtgrijs op wit." }] }, verifierContext), []);
  assert.match(validateVerification({ ...reproduced, verification: { ...reproduced.verification!, findings: dropped.verification!.findings } }, verifierContext).join(), /a dropped finding cannot stay/);
  assert.match(validateVerification({ ...dropped, verification: { ...dropped.verification!, findings: [{ key: "F1", reproduced: true, evidence: ["v143-0002"] }] } }, verifierContext).join(), /a reproduced finding makes the outcome "failed"/);
});

test("how to read the norm is the verifier's own judgment, never a choice handed to the owner", () => {
  const choice = "keuze nodig: wie het rapport tekent, beslist of de datum op P01 te licht is.";
  const notSupported = { key: "F1", reproduced: false, evidence: ["v143-0002"], dropped: "notSupported" as const, reasonNl: "De datum is een logo; 1.4.3 zondert tekst in een logo uit." };
  const handedOn: Verdict = {
    ...passed,
    outcome: "cantTell",
    rule: "R3",
    missingNl: [choice],
    observations: [{ ...seen, evidence: ["v143-0002"], ruling: "open" }],
    verification: { judgeOutcome: "failed", findings: [notSupported] },
  };
  // A finding the verifier saw again keeps the criterion failed, whatever point stands next to it.
  assert.match(validateVerification({ ...handedOn, verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: true, evidence: ["v143-0002"] }] } }, verifierContext).join(), /a reproduced finding makes the outcome "failed"/);
  // Dropped as not covered by the norm, and then handed to whoever signs as a choice.
  assert.match(validateVerification(handedOn, verifierContext).join(), /a new "keuze nodig:" point next to it hands that reading to whoever signs/);
  // Every finding dropped with a reason, and what stays open is not a choice: accepted.
  const decided: Verdict = { ...handedOn, missingNl: ["mens nodig: wat een schermlezer voorleest bij de datum op P01."] };
  assert.deepEqual(validateVerification(decided, verifierContext), []);
  // A choice the judge already left to the owner may stay.
  const judgeChose: VerificationContext = { ...verifierContext, judge: { ...failed, missingNl: ["keuze nodig: of de tekst in de kop een logo is, bepaalt de eigenaar."] } };
  assert.deepEqual(validateVerification(handedOn, judgeChose), []);
  // A finding that was not reproduced is not a reading of the norm; the rule does not reach it.
  assert.deepEqual(validateVerification({ ...handedOn, verification: { judgeOutcome: "failed", findings: [{ ...notSupported, dropped: "notReproduced", reasonNl: "Op een verse pagina meet de datum 4,6 op 1." }] } }, verifierContext), []);
});

test("a dropped finding rests on an observation of the verifier's own, not on reading the verdict", () => {
  // As a verifier of 2.4.3 did in a blind test: the menu after the footer, dropped on a reading, citing nothing of its own.
  const read: Verdict = {
    ...passed,
    outcome: "cantTell",
    rule: "R5",
    missingNl: ["mens nodig: of de volgorde in het menu op een smal scherm de betekenis behoudt."],
    observations: [{ ...seen, evidence: ["v143-0002"], ruling: "open" }],
    verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: false, evidence: [], dropped: "notReproduced", reasonNl: "Het menu staat op het scherm ook onderaan, dus de volgorde volgt de leesvolgorde." }] },
  };
  const needsOwn = /a dropped finding needs in evidence at least one look or measure observation of session "v143"/;
  assert.match(validateVerification(read, verifierContext).join(), needsOwn);
  // The judge's own observation, or an action of the verifier's, shows nothing new.
  assert.match(validateVerification({ ...read, verification: { judgeOutcome: "failed", findings: [{ ...read.verification!.findings[0]!, evidence: ["j143-0003", "v143-0001"] }] } }, verifierContext).join(), needsOwn);
  // Where the verifier looked itself and did not see the defect: the drop stands.
  assert.deepEqual(validateVerification({ ...read, verification: { judgeOutcome: "failed", findings: [{ ...read.verification!.findings[0]!, evidence: ["v143-0003"] }] } }, verifierContext), []);
  // A session that ran out of budget leaves a finding it did not get to with a point that says so.
  const ranOut: Verdict = { ...read, missingNl: ["budget op: bevinding F1 op P01 is niet nagemaakt; de sessie is twee keer verlengd."] };
  assert.deepEqual(validateVerification(ranOut, verifierContext), []);
  // That is no way out for a reading: notSupported and wrongCriterion say the defect is there, so the verifier saw it.
  assert.match(validateVerification({ ...ranOut, verification: { judgeOutcome: "failed", findings: [{ ...read.verification!.findings[0]!, dropped: "notSupported" }] } }, verifierContext).join(), needsOwn);
});

test("a drop on the norm quotes the procedure, and a drop it does quote stays possible", () => {
  const procedureText = "## Wat het criterium vraagt\n\nTekst heeft een contrast van 4,5 op 1. **Tekst die deel uitmaakt van een logo of merknaam** heeft geen eis voor contrast.\n\n## Beslisregels\n\n- R1. Een kleur in `contrast` onder de eis: `failed`. De rand van een invoerveld is geen tekst: die hoort bij 1.4.11.";
  const quoting: VerificationContext = { ...verifierContext, procedureText };
  const drop = (dropped: "notSupported" | "wrongCriterion", reasonNl: string) => ({ key: "F1", reproduced: false, evidence: ["v143-0002"], dropped, reasonNl, ...(dropped === "wrongCriterion" ? { belongsTo: "1.4.11" } : {}) });
  const base: Verdict = { ...passed, outcome: "cantTell", rule: "R3", missingNl: ["mens nodig: wat een schermlezer voorleest bij de datum op P01."], observations: [{ ...seen, evidence: ["v143-0002"], ruling: "open" }] };
  const own = { ...base, verification: { judgeOutcome: "failed" as const, findings: [drop("notSupported", "De datum staat in het logo, dus het geeft niet dat de kleur licht is.")] } };
  assert.match(validateVerification(own, quoting).join(), /a finding dropped as notSupported rests on the procedure, not on your own reading/);
  // A quotation that is not in the procedure, or a word of it, does not carry the drop.
  assert.match(validateVerification({ ...own, verification: { judgeOutcome: "failed", findings: [drop("notSupported", "De procedure zegt \u201etekst in een logo hoeft nooit contrast te hebben\u201d, en de datum staat in het logo.")] } }, quoting).join(), /rests on the procedure/);
  assert.match(validateVerification({ ...own, verification: { judgeOutcome: "failed", findings: [drop("notSupported", "De procedure noemt een \u201elogo\u201d, en de datum staat in het logo van de kop.")] } }, quoting).join(), /rests on the procedure/);
  // Word for word, markdown and capitals aside: the drop stands.
  const quoted = drop("notSupported", "De datum staat in het beeldmerk; de procedure zegt: \u201etekst die deel uitmaakt van een logo of merknaam heeft geen eis voor contrast\u201d.");
  assert.deepEqual(validateVerification({ ...own, verification: { judgeOutcome: "failed", findings: [quoted] } }, quoting), []);
  // The same for a finding that belongs elsewhere: a passage, and the finding passed on to that criterion.
  const cross = { criterion: "1.4.11", page: "P01", where: "rand van het zoekveld", evidence: ["v143-0003"], noteNl: "De rand van het zoekveld is lichtgrijs op wit." };
  const moved = { ...base, crossCandidates: [cross], verification: { judgeOutcome: "failed" as const, findings: [drop("wrongCriterion", "Het gaat om de rand van het veld; dat is geen tekst.")] } };
  assert.match(validateVerification(moved, quoting).join(), /a finding dropped as wrongCriterion rests on the procedure/);
  // A sentence about what this criterion asks does not place anything elsewhere: the passage names the other criterion.
  assert.match(validateVerification({ ...moved, verification: { judgeOutcome: "failed", findings: [drop("wrongCriterion", "Het gaat om de rand van het veld; de procedure vraagt alleen dat \u201eTekst heeft een contrast van 4,5 op 1\u201d.")] } }, quoting).join(), /places this defect under 1\.4\.11 and names it/);
  assert.deepEqual(validateVerification({ ...moved, verification: { judgeOutcome: "failed", findings: [drop("wrongCriterion", "Het gaat om de rand van het veld; de procedure zegt \u201ede rand van een invoerveld is geen tekst: die hoort bij 1.4.11\u201d.")] } }, quoting), []);
  // A typographic apostrophe or dash in the quotation is the same mark as in the procedure.
  const marks: VerificationContext = { ...verifierContext, procedureText: "Een logo's tekst - ook in een merknaam - heeft geen eis." };
  assert.deepEqual(validateVerification({ ...own, verification: { judgeOutcome: "failed", findings: [drop("notSupported", "De datum hoort bij het logo: \u201eeen logo\u2019s tekst \u2013 ook in een merknaam \u2013 heeft geen eis\u201d.")] } }, marks), []);
  // A notReproduced drop is no reading: it needs no passage.
  assert.deepEqual(validateVerification({ ...own, verification: { judgeOutcome: "failed", findings: [{ ...drop("notSupported", "Op een verse pagina meet de datum 4,6 op 1."), dropped: "notReproduced" as const }] } }, quoting), []);
});

test("a point budget op: excuses only the finding it names", () => {
  // The finding the session did not get to, named by its key or a page of its places, may go without an observation.
  const two: VerificationContext = { ...verifierContext, judge: { ...failed, findings: [finding, { ...finding, key: "F2", locations: [{ page: "P02", where: ".datum", heading: "Nieuws" }] }] } };
  const notReached = (key: string) => ({ key, reproduced: false, evidence: [] as string[], dropped: "notReproduced" as const, reasonNl: "Niet aan toegekomen, zie het punt budget op." });
  const base: Verdict = { ...passed, outcome: "cantTell", rule: "R3", observations: [{ ...seen, evidence: ["v143-0002"], ruling: "open" }], verification: { judgeOutcome: "failed", findings: [notReached("F1"), notReached("F2")] } };
  const aboutP02 = { ...base, missingNl: ["budget op: de tweede pagina P02 is niet meer bekeken; de sessie is twee keer verlengd."] };
  const problems = validateVerification(aboutP02, two);
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0]!, /findings "F1": a dropped finding needs in evidence .* a point "budget op:" that names it \(F1 or P01\)/);
  assert.deepEqual(validateVerification({ ...aboutP02, missingNl: [...aboutP02.missingNl, "budget op: bevinding F1 is niet nagemaakt."] }, two), []);
  // A key that only begins the same way names another finding.
  assert.equal(validateVerification({ ...aboutP02, missingNl: [...aboutP02.missingNl, "budget op: bevinding F12 is niet nagemaakt."] }, two).length, 1);
});

test("a dropped finding is looked at on a page of the finding", () => {
  // v143-0003 was made on P02, v143-0002 on P01, where the finding is.
  const pages: Record<string, string[]> = { "v143-0002": ["P01"], "v143-0003": ["P02"] };
  const onPages: VerificationContext = { ...verifierContext, pagesOf: (ref) => pages[ref] ?? [], addressedPages: ["P01", "P02"] };
  const dropOn = (ref: string): Verdict => ({ ...passed, outcome: "cantTell", rule: "R3", missingNl: ["mens nodig: wat een schermlezer voorleest bij de datum op P01."], observations: [{ ...seen, evidence: ["v143-0002"], ruling: "open" }], verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: false, evidence: [ref], dropped: "notReproduced", reasonNl: "Op een verse pagina meet de datum 4,6 op 1." }] } });
  assert.match(validateVerification(dropOn("v143-0003"), onPages).join(), /cite an observation of your own made on P01, a page of its places/);
  assert.deepEqual(validateVerification(dropOn("v143-0002"), onPages), []);
  // A legend without addresses cannot say where an observation was made: then it is not checked.
  assert.deepEqual(validateVerification(dropOn("v143-0003"), { ...onPages, addressedPages: [] }), []);
});

test("an observation belongs to the page it was given, the page it was made on, or the window its element sits in", () => {
  // The shape of real records of a run, with the addresses of the test site.
  const legend: Record<string, unknown> = {
    P01: { url: "http://127.0.0.1:4710/" },
    P05: { url: "http://127.0.0.1:4710/zoek" },
    P06: { url: "http://127.0.0.1:4710/nieuws?pagina=2" },
    P18: { url: "http://127.0.0.1:4710/ondersteuning/faq" },
    D05: { document: "pdf", url: "http://127.0.0.1:4710/documenten/handreiking.pdf", measured: "read" },
    E01: { url: "http://kaart.example.net/embed/1", embedded: "iframe" },
  };
  const state = (url: string) => ({ id: "dd5a8b5c9ea5", start: { height: 800, scheme: "light", url, width: 360 }, steps: [] });
  const page = (url: string) => ({ url, title: "Veelgestelde vragen", viewport: { width: 360, height: 800 } });
  // loep document D05, typed while the browser showed the FAQ page.
  const document = { command: "document", args: ["D05"], state: state("http://127.0.0.1:4710/ondersteuning/faq"), page: page("http://127.0.0.1:4710/ondersteuning/faq"), target: null };
  assert.deepEqual(pagesOfObservation(document, legend).sort(), ["D05", "P18"]);
  // A search on a page is that page; a page with a query of its own is only that page.
  assert.deepEqual(pagesOfObservation({ command: "look", args: [], state: state("http://127.0.0.1:4710/zoek?search=fietsenstalling#resultaten"), page: page("http://127.0.0.1:4710/zoek/?search=fietsenstalling") }, legend), ["P05"]);
  assert.deepEqual(pagesOfObservation({ command: "look", args: [], state: state("http://127.0.0.1:4710/nieuws"), page: page("http://127.0.0.1:4710/nieuws") }, legend), []);
  assert.deepEqual(pagesOfObservation({ command: "look", args: [], state: state("http://127.0.0.1:4710/nieuws?pagina=2&sorteer=datum"), page: null }, legend), ["P06"]);
  assert.deepEqual(pagesOfObservation({ command: "look", args: [], state: state("http://127.0.0.1:4711/zoek"), page: null }, legend), [], "another origin is another site");
  // An element in an embedded window, measured on the page the window stands on.
  const inWindow = { command: "name", args: ["12"], state: state("http://127.0.0.1:4710/"), page: page("http://127.0.0.1:4710/"), target: { ref: 12, path: ["iframe", "button"], tag: "button", role: "button", text: "", frame: { url: "http://kaart.example.net/embed/1", origin: "http://kaart.example.net", title: "Kaart", path: ["iframe"] } } };
  assert.deepEqual(pagesOfObservation(inWindow, legend).sort(), ["E01", "P01"]);
  assert.deepEqual(pagesOfObservation({ command: "open", args: ["E01"], state: state("http://kaart.example.net/embed/1"), page: null }, legend), ["E01"]);
  assert.deepEqual(addressedPages({ ...legend, X: { title: "zonder adres" } }), Object.keys(legend));

  // A finding about a document can be dropped with a reading of that document.
  const records = indexObservations([record("v111-0001", "open"), { ...record("v111-0047", "document"), ...document, id: "v111-0047", error: null, result: {} }]);
  const docFinding: Finding = { ...finding, key: "F4", titleNl: "Afbeelding zonder tekst in de handreiking", locations: [{ page: "D05", where: "pagina 4, figuur", heading: "Inleiding" }] };
  const reading: VerificationContext = {
    ...verifierContext,
    criterion: "1.1.1",
    session: "v111",
    observations: records,
    pageLabels: Object.keys(legend),
    judge: { ...failed, criterion: "1.1.1", findings: [docFinding] },
    pagesOf: (ref) => pagesOfObservation(ref === "v111-0047" ? document : undefined, legend),
    addressedPages: addressedPages(legend),
  };
  const dropped: Verdict = { ...passed, criterion: "1.1.1", outcome: "cantTell", rule: "R3", missingNl: ["mens nodig: of de figuur op pagina 4 van D05 iets uitbeeldt."], observations: [{ ...seen, evidence: ["v111-0047"], ruling: "open" }], verification: { judgeOutcome: "failed", findings: [{ key: "F4", reproduced: false, evidence: ["v111-0047"], dropped: "notReproduced", reasonNl: "In D05 heeft de figuur op pagina 4 wel een alternatieve tekst." }] } };
  assert.deepEqual(validateVerification(dropped, reading).filter((problem) => problem.includes("F4")), []);
});

test("a finding does not move to a criterion where it would be a finding nowhere (#811)", () => {
  const cross = { criterion: "2.1.1", page: "P01", where: "menu in de kop", evidence: ["v143-0003"], noteNl: "De menulinks komen na de voettekst en zijn niet met Tab te bereiken." };
  const moved: Verdict = { ...passed, outcome: "cantTell", rule: "R3", missingNl: ["mens nodig: wat een schermlezer voorleest bij de datum op P01."], observations: [{ ...seen, evidence: ["v143-0002"], ruling: "open" }], crossCandidates: [cross], verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: false, evidence: ["v143-0002"], dropped: "wrongCriterion", belongsTo: "2.1.1", reasonNl: "De menulinks zijn niet te bereiken; dat is een fout bij 2.1.1." }] } };
  const failedThere: VerificationContext = { ...verifierContext, cannotReceive: (criterion) => (criterion === "2.1.1" ? "criterion 2.1.1 is not in this run" : null) };
  assert.match(validateVerification(moved, failedThere).join(), /criterion 2\.1\.1 is not in this run; passed on there it is a finding nowhere\. Keep the finding under this criterion/);
  assert.deepEqual(validateVerification(moved, { ...failedThere, cannotReceive: () => null }), []);
});

test("a pass survives only an attack that used instruments, and a counterexample fails it", () => {
  const afterPass: VerificationContext = { ...verifierContext, judge: passed };
  const upheld: Verdict = { ...passed, observations: [{ ...seen, evidence: ["j143-0003", "v143-0002"] }], verification: { judgeOutcome: "passed", findings: [], attackNl: "Het menu geopend en de lichtste tekst daarin gemeten: 7,2 op 1.", attackEvidence: ["v143-0002"] } };
  assert.deepEqual(validateVerification(upheld, afterPass), []);
  assert.match(validateVerification({ ...upheld, verification: { ...upheld.verification!, attackEvidence: ["j143-0003"] } }, afterPass).join(), /attacking "passed" needs at least one look or measure observation of session "v143"/);
  assert.match(validateVerification({ ...upheld, verification: { ...upheld.verification!, attackNl: "Niets." } }, afterPass).join(), /attackNl/);
  const counter: Verdict = { ...upheld, outcome: "failed", rule: "R1", findings: [{ ...finding, key: "V1", evidence: ["v143-0002"] }] };
  // Nobody checks a finding the verifier adds: it is seen twice, rests on the procedure and answers the pass it turns.
  const twice = indexObservations([record("v143-0001", "open"), record("v143-0002", "contrast"), record("v143-0010", "open"), record("v143-0011", "contrast"), record("j143-0003", "contrast")]);
  const procedureText = "- R1. Tekst heeft een contrast onder de 4,5 op 1: `failed`. Tekst in een logo heeft geen eis.";
  const attacked: VerificationContext = { ...afterPass, observations: twice, procedureText };
  const entry: UncheckedFinding = { key: "V1", first: ["v143-0002"], repeated: ["v143-0011"], ruleNl: "De procedure zegt \u201eTekst heeft een contrast onder de 4,5 op 1\u201d, en de datum meet 3,1.", answersNl: "De beoordelaar mat alleen de kop; v143-0002 meet de datum eronder: 3,1 op 1." };
  const turned = (change: Partial<UncheckedFinding>): string => validateVerification({ ...counter, verification: { ...counter.verification!, added: [{ ...entry, ...change }] } }, attacked).join("\n");
  assert.equal(turned({}), "");
  assert.match(validateVerification(counter, attacked).join(), /verification\.added "V1": every finding needs exactly one entry/);
  assert.match(turned({ repeated: ["v143-0002"] }), /has to be seen again from a fresh page/);
  assert.match(turned({ repeated: ["j143-0003"] }), /repeated needs a look or measure observation of session "v143"/);
  assert.match(turned({ ruleNl: "Lichte tekst is slecht te lezen, dus dit is een fout." }), /ruleNl quotes, between quotation marks and word for word/);
  assert.match(turned({ answersNl: "Niet gezien." }), /the verdict before yours was "passed"\. answersNl says/);
  assert.match(turned({ key: "V2" }), /verification\.added "V2": there is no finding with this key/);
  // After an open or failed verdict there is no pass to answer; the rest stays asked.
  const open: VerificationContext = { ...attacked, judge: { ...passed, outcome: "cantTell", missingNl: ["Het menu ging niet open op P01."] } };
  const { answersNl: _answer, ...unanswered } = entry;
  assert.deepEqual(validateVerification({ ...counter, verification: { ...counter.verification!, judgeOutcome: "cantTell", added: [unanswered] } }, open), []);
  assert.match(validateVerification({ ...counter, findings: [{ ...finding, key: "F1", evidence: ["v143-0002"] }] }, afterPass).join(), /is not a finding of the judge/);
  assert.match(validateVerification({ ...upheld, outcome: "inapplicable" }, afterPass).join(), /the final outcome can only be passed, failed, cantTell/);
  // An open question may be settled either way, but only with an attempt of the verifier's own.
  const afterOpen: VerificationContext = { ...afterPass, judge: { ...passed, outcome: "cantTell", missingNl: ["Het menu ging niet open op P01."] } };
  const settled: Verdict = { ...upheld, verification: { ...upheld.verification!, judgeOutcome: "cantTell" } };
  assert.deepEqual(validateVerification(settled, afterOpen), []);
  assert.match(validateVerification({ ...settled, outcome: "inapplicable" }, afterOpen).join(), /the final outcome can only be cantTell, failed, passed/);
  assert.match(validateVerification({ ...settled, verification: { ...settled.verification!, attackNl: "", attackEvidence: [] } }, afterOpen).join(), /settle what the judge left open/);
});

const walk: CandidateList = {
  pageType: "nieuws",
  page: "P02",
  states: [{ nameNl: "Breed, cookiemelding gesloten", evidence: ["j143-0002"] }],
  candidates: [{ id: "P02-K01", criterion: "1.1.1", page: "P02", where: "foto boven het bericht", evidence: ["j143-0005"], noteNl: "De alt-tekst noemt een fiets, op de foto staat een stationsgebouw.", support: "bekeken" }],
  notWalkedNl: [],
};
const walkContext = { pageType: "nieuws", pageLabels: ["P01", "P02"], criteria: ["1.1.1", "1.4.3"], idPrefix: "P02", observations };

test("a candidate names a criterion, a place and an observation that shows it", () => {
  assert.deepEqual(validateCandidates(walk, walkContext), []);
  assert.deepEqual(validateCandidates({ ...walk, candidates: [] }, walkContext), [], "a walk may find nothing");
  const one = walk.candidates[0]!;
  const withCandidate = (candidate: Partial<typeof one>): CandidateList => ({ ...walk, candidates: [{ ...one, ...candidate }] });
  assert.match(validateCandidates(withCandidate({ criterion: "9.9.9" }), walkContext).join(), /not a criterion with a procedure/);
  assert.match(validateCandidates(withCandidate({ evidence: ["j143-0006"] }), walkContext).join(), /needs at least one observation of a look or measure command/);
  assert.match(validateCandidates(withCandidate({ evidence: ["j143-0005", "j143-0100"] }), walkContext).join(), /"j143-0100" is not in the observation log/);
  assert.match(validateCandidates(withCandidate({ id: "K1" }), walkContext).join(), /id must look like "P02-K01"/);
  assert.match(validateCandidates(withCandidate({ support: "zeker" as never }), walkContext).join(), /support must be one of/);
  assert.match(validateCandidates(withCandidate({ noteNl: Array(60).fill("woord").join(" ") }), walkContext).join(), /one sentence of at most 40 words/);
  assert.match(validateCandidates({ ...walk, candidates: [one, one] }, walkContext).join(), /used twice/);
  assert.match(validateCandidates({ ...walk, states: [] }, walkContext).join(), /states: name at least/);
});

test("check-walk says per problem which candidate, what is wrong and what to give instead, all problems at once", () => {
  const one = walk.candidates[0]!;
  const withCandidate = (candidate: Partial<typeof one>): string[] => validateCandidates({ ...walk, candidates: [{ ...one, ...candidate }] }, walkContext);
  // The most frequent rejection: evidence that only acts. Each observation given is named, with the first look or measure after it.
  const acting = withCandidate({ evidence: ["j143-0006", "j143-0007"] });
  assert.equal(acting.length, 1);
  assert.match(acting[0]!, /^candidates\[0\] \(P02-K01\): /);
  assert.match(acting[0]!, /"j143-0006" \(click\) acts and shows nothing \(the first look or measure after it is "j143-0008" \(look\); cite it only if it shows what you mean\)/);
  assert.match(acting[0]!, /"j143-0007" \(contrast\) failed, so it shows nothing/);
  assert.match(acting[0]!, /Commands that show: look, crop/);
  assert.match(withCandidate({ evidence: [] }).join(), /evidence is empty: give the number of the look or measure observation/);
  assert.match(withCandidate({ evidence: ["j143-0100"] }).join("\n"), /observation "j143-0100" is not in the observation log; give a number exactly as/);
  assert.match(validateCandidates({ ...walk, states: [{ nameNl: "Smal", evidence: ["j143-0001"] }] }, walkContext).join(), /states\[0\] \("Smal"\): a walked state needs .*"j143-0001" \(open\) acts and shows nothing \(the first look or measure after it is "j143-0002"/);
  assert.match(withCandidate({ noteNl: Array(60).fill("woord").join(" ") }).join(), /at most 40 words; this one has 60/);
  assert.match(withCandidate({ id: "K1" }).join(), /not "K1"; the first free one is "P02-K01"/);
  assert.match(validateCandidates({ ...walk, candidates: [one, one] }, walkContext).join(), /candidates\[1\] \(P02-K01\): id "P02-K01" is used twice; give this one "P02-K02"/);
  assert.match(withCandidate({ support: "zeker" as never }).join(), /support must be one of "gemeten", "bekeken", "afgeleid", "alleen beeld", not "zeker"/);
  assert.match(withCandidate({ page: "P9" }).join(), /page "P9" is not in the legend; this walk is on "P02"/);
  assert.match(withCandidate({ criterion: "1.4" }).join(), /"1\.4" is not a criterion with a procedure; take one from the list under "De criteria"/);
  assert.match(validateCandidates({ ...walk, pageType: "start" }, walkContext).join(), /pageType must be "nieuws", not "start"/);
  // Several faults in several candidates come back together, so one round of fixes is enough.
  const many = validateCandidates({ ...walk, candidates: [{ ...one, evidence: ["j143-0006"] }, { ...one, id: "P02-K02", support: "zeker" as never, where: "" }] }, walkContext);
  assert.equal(many.length, 3);
  assert.deepEqual(validateCandidates([], walkContext).length, 1, "an array is not the list");
});

test("the stamp of a verdict can bind it to the observations it cites", () => {
  assert.deepEqual(citedObservations(reproduced, observations), ["j143-0003", "v143-0002"]);
  // The observations of an attempt are bound too (#361).
  assert.deepEqual(citedObservations({ ...reproduced, attempts: [{ missing: 1, triedNl: "Twee keer opnieuw geopend.", evidence: ["v143-0001", "v143-0003"] }] }, observations), ["j143-0003", "v143-0001", "v143-0002", "v143-0003"]);
});

test("1.4.4: a pass needs a zoom of one's own on every page and state where the sweep did not measure only the text larger", () => {
  const evidence = {
    zoom: {
      textScaling: {
        notMeasured: [{ page: "P02", reasonNl: "alleen de tekst vergroten lukte niet" }],
        statesNotMeasured: [{ state: "component-menu", reasonNl: "alleen de tekst vergroten lukte niet: frame weg" }],
        // Never measured this way: a gap the gate reports for the sweep, not a place for the judge.
        statesWithoutMeasurement: ["component-oud", "component-ouder"],
        notComparedWithZoom: ["P03"],
        states: [{ state: "component-dialoog", notComparedWithZoom: true }, { state: "component-zoek", notComparedWithZoom: false }],
      },
    },
  };
  const places = placesToMeasure(evidence, "1.4.4");
  assert.deepEqual(places.map((entry) => entry.place), ["P02", "component-menu", "P03", "component-dialoog"]);
  assert.deepEqual(placesToMeasure(evidence, "1.4.10"), [], "only 1.4.4 rests on this measurement");
  const zoomed = indexObservations([...["0011", "0012", "0013", "0014"].map((nr) => record(`j144-${nr}`, "zoom")), record("j144-0015", "look")]);
  const at = (place: string, ref: string) => ({ checkedNl: `Alleen de tekst groter op ${place}`, howNl: "loep zoom", observedNl: "Niets afgekapt.", evidence: [ref], ruling: "noIssue" as const });
  const zoomContext: JudgeContext = { ...context, criterion: "1.4.4", observations: zoomed, passCommands: ["zoom"], decisiveCommands: ["zoom"], measureOnPass: places };
  const pass: Verdict = { ...passed, criterion: "1.4.4", observations: [at("P02", "j144-0011"), at("component-menu", "j144-0012"), at("P03", "j144-0013"), at("component-dialoog", "j144-0014")] };
  assert.deepEqual(validateJudgeVerdict(pass, zoomContext), []);
  // One place left out, and one named with only a look: both are refused.
  const short = validateJudgeVerdict({ ...pass, observations: [at("P02", "j144-0011"), at("component-menu", "j144-0012"), at("P03", "j144-0015")] }, zoomContext).join("\n");
  assert.match(short, /zoom\.textScaling\.notComparedWithZoom names "P03"/);
  assert.match(short, /zoom\.textScaling\.states names "component-dialoog"/);
  assert.doesNotMatch(short, /"P02"/);
  // Only an observation that rules the place free of loss counts, as for the rows of the dossier.
  assert.match(validateJudgeVerdict({ ...pass, observations: [{ ...at("P02", "j144-0011"), ruling: "open" as const }, ...pass.observations!.slice(1)] }, { ...zoomContext }).join(), /names "P02"/);
  // A label is a word of its own: P0 does not stand for P02.
  assert.match(validateJudgeVerdict({ ...pass, observations: [at("P0", "j144-0011"), ...pass.observations!.slice(1)] }, zoomContext).join(), /names "P02"/);
  // A failure needs none of it.
  assert.deepEqual(validateJudgeVerdict({ ...pass, outcome: "failed", rule: "R1", findings: [{ ...finding, fixNl: "Laat de alinea meegroeien en meet opnieuw op 320 pixels en op een breedte daartussen.", evidence: ["j144-0011"] }] }, { ...zoomContext, failCommands: {} }), []);
});

test("a disagreement only needs settling for the command that decides the criterion", () => {
  const leaning: Verdict = { ...passed, observations: [{ ...seen, evidence: ["j143-0003", "j143-0004"] }] };
  assert.deepEqual(validateJudgeVerdict(leaning, { ...context, decisiveCommands: ["focus"] }), []);
  assert.match(validateJudgeVerdict(leaning, context).join(), /methods that disagree/);
});

test("rows of the dossier that measure a loss are each explained by a look of one's own before a pass", () => {
  const evidence = {
    textSpacing: {
      newlyClippedText: [{ text: "Paspoort of rijbewijs", textLost: true }, { text: "Zoeken", textLost: false }],
      at320: { newlyClippedText: [{ text: "Paspoort  of rijbewijs", textLost: true }] },
      states: [{ state: "menu", newlyClippedText: [{ text: "Afval en grofvuil" }] }, { state: "chat", examined: false }],
    },
  };
  const paths = ["textSpacing.newlyClippedText:textLost", "textSpacing.at320.newlyClippedText:textLost", "textSpacing.states.newlyClippedText:textLost"];
  // A row measured as no loss needs nothing, the same text counts once, and a row of an older run without the field counts.
  assert.deepEqual(rowsToExplain(evidence, paths), [
    { part: "textSpacing.newlyClippedText", text: "Paspoort of rijbewijs" },
    { part: "textSpacing.states.newlyClippedText", text: "Afval en grofvuil" },
  ]);
  const rows = rowsToExplain(evidence, paths);
  const tile = { ...seen, observedNl: "De tegel Paspoort of rijbewijs scrolt: de hele tekst is te bereiken.", evidence: ["j143-0005"] };
  const menu = { ...seen, observedNl: "In het menu klapt Afval en grofvuil open bij focus.", evidence: ["j143-0002"] };
  assert.deepEqual(validateJudgeVerdict({ ...passed, observations: [seen, tile, menu] }, { ...context, explainOnPass: rows }), []);
  const problems = validateJudgeVerdict({ ...passed, observations: [seen, tile] }, { ...context, explainOnPass: rows }).join("\n");
  assert.match(problems, /textSpacing\.states\.newlyClippedText measures a loss at "Afval en grofvuil"/);
  assert.doesNotMatch(problems, /Paspoort/);
  // Naming it in an observation that only points at the dossier is no look at the place.
  assert.match(validateJudgeVerdict({ ...passed, observations: [seen, { ...tile, evidence: ["contrast"] }, menu] }, { ...context, explainOnPass: rows }).join(), /loss at "Paspoort of rijbewijs"/);
  // A failure needs no explanation of what it found.
  assert.deepEqual(validateJudgeVerdict(failed, { ...context, explainOnPass: rows }), []);
});

test("what belongs to another criterion is handed on with an observation", () => {
  const cross = { criterion: "1.4.11", page: "P01", where: "rand van het zoekveld", evidence: ["j143-0005"], noteNl: "De rand van het zoekveld is lichtgrijs op wit." };
  assert.deepEqual(validateJudgeVerdict({ ...passed, crossCandidates: [cross] }, context), []);
  assert.match(validateJudgeVerdict({ ...passed, crossCandidates: [{ ...cross, criterion: "1.4.3" }] }, context).join(), /another criterion than this one/);
  assert.match(validateJudgeVerdict({ ...passed, crossCandidates: [{ ...cross, evidence: ["contrast"] }] }, context).join(), /needs at least one look or measure observation/);
  assert.match(validateVerification({ ...reproduced, crossCandidates: [cross] }, verifierContext).join(), /observation of session "v143"/);
  // What may belong here after all but cannot be decided goes to a person, and the criterion does not pass with it (#302).
  const undecided = { ...cross, undecidedNl: "De rand kan ook als grens van het veld bedoeld zijn; dat beslist geen instrument." };
  assert.match(validateJudgeVerdict({ ...passed, crossCandidates: [undecided] }, context).join(), /is for a person: a point "mens nodig:" in missingNl, and no "passed"/);
  const person = "mens nodig: of de rand van het zoekveld bij dit criterium hoort, beslist een persoon op de startpagina.";
  assert.deepEqual(validateJudgeVerdict({ ...passed, outcome: "cantTell", missingNl: [person], crossCandidates: [undecided] }, context).filter((problem) => problem.includes("undecided") || problem.includes("crossCandidates")), []);
});

test("the verifier dismisses a candidate only with a measurement of its own, and attacks only a pass", () => {
  const withCandidate: VerificationContext = { ...verifierContext, candidateIds: ["P01-K01"] };
  const ruling = { id: "P01-K01", ruling: "noIssue" as const, reasonNl: "Gemeten: 7,2 op 1, ruim voldoende." };
  assert.match(validateVerification({ ...reproduced, candidates: [ruling] }, withCandidate).join(), /dismissing a candidate is a small pass/);
  assert.match(validateVerification({ ...reproduced, candidates: [{ ...ruling, evidence: ["j143-0003"] }] }, withCandidate).join(), /dismissing a candidate is a small pass/);
  assert.deepEqual(validateVerification({ ...reproduced, candidates: [{ ...ruling, evidence: ["v143-0002"] }] }, withCandidate), []);
  assert.deepEqual(validateVerification({ ...reproduced, candidates: [{ ...ruling, ruling: "open" }] }, withCandidate), []);
  assert.deepEqual(validateJudgeVerdict({ ...failed, candidates: [ruling] }, { ...context, candidateIds: ["P01-K01"] }), [], "the judge needs no evidence field");
  assert.match(validateVerification({ ...reproduced, verification: { ...reproduced.verification!, attackNl: "Ook het donkere schema bekeken, zonder nieuwe bevinding." } }, verifierContext).join(), /belong to a verdict the judge passed/);
});

test("quotations are found between quotation marks, not in code or inside a word", () => {
  assert.deepEqual(quotedFragments('De link "Lees meer over afval" en de kop \u201cFoto\'s van de stalling\u201d.'), ["Lees meer over afval", "Foto's van de stalling"]);
  assert.deepEqual(quotedFragments("Alt-tekst 'Keurmerk van NeRDS ... Volg de link' op de foto's."), ["Keurmerk van NeRDS", "Volg de link"]);
  assert.deepEqual(quotedFragments('De lijst heeft role="group" en `aria-label="Menu"` in de code.'), []);
  assert.deepEqual(quotedFragments('Titel "Service Manual \'Making source code open\'" staat erboven.'), ["Service Manual 'Making source code open'"]);
});

test("a quotation in a finding must be literally in a source the finding cites", () => {
  const texts: Record<string, string> = {
    "j143-0003": searchableText({ items: [{ name: "Service Manual 'Making source code open'", html: "<a>Lees&nbsp;<b>meer</b> over afval &amp; grofvuil</a>" }] }),
    P01: searchableText("<h2>Volg ons</h2><h2>Nieuws</h2><p>Geplaatst op 21 juni door de redactie</p>"),
  };
  const quoting = (observedNl: string, where = ".datum"): string[] => validateJudgeVerdict({ ...failed, findings: [{ ...finding, observedNl, locations: [{ page: "P01", where, heading: "Nieuws" }] }] }, { ...context, sourceText: (ref) => texts[ref] ?? null });
  assert.deepEqual(quoting("De titel \"Service Manual 'Making source code open'\" is te licht."), []);
  assert.deepEqual(quoting('De link "Lees meer over afval & grofvuil" is te licht.'), [], "tags and entities are read as the page shows them");
  assert.deepEqual(quoting("Grijs op wit.", 'onder de kop "Volg ons"'), [], "the saved copy of the page a finding names counts");
  assert.match(quoting('De titel "Service Manual "Making source code open"" is te licht.').join(), /is not found literally/, "other quotation marks than the page has");
  assert.match(quoting('De link "Lees meer over Afval" is te licht.').join(), /findings\[0\]\.observedNl: the quoted text "Lees meer over Afval"/);
  assert.match(quoting("Grijs op wit.", 'onder de kop "Volg ons nu"').join(), /locations\[0\]\.where/);
  assert.deepEqual(validateJudgeVerdict({ ...failed, findings: [{ ...finding, observedNl: 'De link "bestaat niet" is te licht.' }] }, context), [], "without a source to look in, quotations are not checked");
});

test("a location carries words of the page a reader can search for", () => {
  const texts: Record<string, string> = { "j143-0003": "", P01: searchableText("<h2>Nieuws</h2><p>Geplaatst op 21 juni door de redactie</p>") };
  const at = (location: object): string[] => validateJudgeVerdict({ ...failed, findings: [{ ...finding, locations: [{ page: "P01", where: "#content > p:nth-of-type(8) > a", ...location }] }] }, { ...context, sourceText: (ref) => texts[ref] ?? null });
  assert.match(at({}).join(), /locations\[0\]: a reader must be able to find the place without the selector/);
  assert.deepEqual(at({ heading: "Nieuws" }), []);
  assert.deepEqual(at({ text: "Geplaatst op ... door de redactie" }), [], "what is left out is marked");
  assert.deepEqual(at({ wholePage: true }), []);
  assert.match(at({ heading: "Laatste nieuws" }).join(), /locations\[0\]\.heading: the quoted text "Laatste nieuws" is not found literally/);
  assert.match(at({ text: "Geplaatst op 21 juni door de Redactie" }).join(), /locations\[0\]\.text/);
});

test("an advice that would do harm when carried out to the letter is refused", () => {
  const advising = (fixNl: string, extra: Partial<JudgeContext> = {}): string[] => validateJudgeVerdict({ ...failed, findings: [{ ...finding, fixNl }] }, { ...context, siteHosts: ["www.voorbeeldgemeente.nl"], ...extra });
  assert.deepEqual(advising("Geef de lijst een naam met aria-labelledby naar de kop."), []);
  assert.match(advising('Maak er <ul role="group"> van.').join(), /puts a role on <ul>/);
  assert.match(advising('Gebruik <h2 class="titel" role="presentation">.').join(), /puts a role on <h2>/);
  assert.deepEqual(advising('Zet om de lijst een <div role="group">.'), []);
  assert.match(advising("Toon als voorbeeld https://nerds.nl/pagina in het veld.").join(), /"nerds.nl" is not an address of this site/);
  assert.deepEqual(advising("Toon https://www.voorbeeldgemeente.nl/pagina; zie https://www.w3.org/WAI/WCAG22/Techniques/html/H90."), []);
  assert.deepEqual(advising("Toon als voorbeeld https://nerds.nl/pagina in het veld.", { siteHosts: undefined }), [], "without a site, addresses are not checked");
  // A site on two origins: an address on either is one of the site, another subdomain is not.
  const twoOrigins = { siteHosts: ["example.nl", "docs.example.nl"] };
  assert.deepEqual(advising("Zie https://docs.example.nl/handleiding en https://example.nl/contact.", twoOrigins), []);
  assert.match(advising("Zie https://blog.example.nl/bericht.", twoOrigins).join(), /"blog.example.nl" is not an address of this site; an example uses the site itself \(example.nl or docs.example.nl\)/);
  // A site on this machine has a port in its host: the address with that port is the site's, another port is not.
  assert.deepEqual(advising("Zie http://127.0.0.1:4710/contact.html.", { siteHosts: ["127.0.0.1:4710", "127.0.0.1:4711"] }), []);
  assert.match(advising("Zie http://127.0.0.1:4712/speler.html.", { siteHosts: ["127.0.0.1:4710", "127.0.0.1:4711"] }).join(), /"127.0.0.1:4712" is not an address of this site/);
  assert.match(advising("Laat het label zichtbaar bij 640 pixels.", { criterion: "1.4.4" }).join(), /measured at 320 pixels/);
});

test("an advice inside the shadow tree of a vendor's element is for the vendor, or also says what the site can do", () => {
  const advising = (fixNl: string, extra: Partial<Finding> = {}, vendorPrefixes: string[] | null = ["nldd-"]): string[] =>
    validateJudgeVerdict({ ...failed, findings: [{ ...finding, owner: "techniek", ...extra, fixNl }] }, { ...context, ...(vendorPrefixes ? { vendorPrefixes } : {}) });
  const announcer = "Vul na elke zoekactie de bestaande `div.list__polite-announcer` van `nldd-list#search-results` met de uitkomst.";
  assert.match(advising(announcer).join(), /findings\[0\]\.fixNl: the advice names "\.list__polite-announcer", which lies inside the shadow tree of nldd-list\..*"Binnen eigen bereik:"/);
  assert.match(advising("Zet `aria-current` op `nldd-list-item >>> a`.").join(), /the advice names "nldd-list-item >>> a"/);
  // For the vendor it is an advice that can be carried out, and so it is with what the site can do next to it.
  assert.deepEqual(advising(announcer, { owner: "leverancier" }), []);
  assert.deepEqual(advising(`${announcer} Binnen eigen bereik: zet een eigen element met \`role="status"\` naast de lijst en schrijf de uitkomst daarin.`), []);
  // The class is the vendor's when the place names the element, also when the advice does not.
  assert.match(advising("Vul `div.list__polite-announcer` met de uitkomst.", { locations: [{ ...finding.locations[0]!, where: "zoekvenster, nldd-list#search-results" }] }).join(), /inside the shadow tree of nldd-list/);
  // Narrow: using a component, setting an attribute on it, a class of the site itself and a shadow root of the site's own element are within reach.
  assert.deepEqual(advising("Toon de fout met `nldd-validation-list` en zet `selected` op het `nldd-list-item` van de huidige pagina."), []);
  assert.deepEqual(advising("Geef `ul.list` en `a.list-item` in de voettekst een naam."), []);
  assert.deepEqual(advising("Zet de tekst in `site-kaart >>> div.titel`."), []);
  assert.deepEqual(advising("Vul `div.list__polite-announcer` met de uitkomst."), [], "no element of the vendor named: not known to be theirs");
  // Without the vendor's elements nothing is known to be someone else's.
  assert.deepEqual(advising(announcer, {}, null), []);
});

test("a finding about input names the value that was typed, to the letter", () => {
  const long = "Testbericht van loep (toegankelijkheidsonderzoek), niet beantwoorden. Dit is een lange testwaarde.";
  const typing = new Map([
    ...observations,
    ...indexObservations([
      record("j143-0020", "type", { result: { kind: "name", entered: "Loep Testpersoon" } }),
      record("j143-0021", "type", { result: { kind: "empty", entered: "" } }),
      record("j143-0022", "type", { result: { kind: "long", entered: long } }),
      record("j143-0023", "type", { error: "het element is van de pagina verdwenen", result: { kind: "email", entered: "loep-test@example.com" } }),
    ]),
  ]);
  assert.deepEqual([typing.get("j143-0020")!.entered, typing.get("j143-0021")!.entered, typing.get("j143-0023")!.entered, typing.get("j143-0003")!.entered], ["Loep Testpersoon", undefined, undefined, undefined]);
  const about = (observedNl: string, evidence: string[], criterion = "3.3.3"): string[] =>
    validateJudgeVerdict({ ...failed, criterion, findings: [{ ...finding, observedNl, evidence: ["j143-0003", ...evidence] }] }, { ...context, criterion, observations: typing });
  assert.match(about("Een tekst met spaties in het linkveld krijgt geen melding.", ["j143-0020"]).join(), /findings\[0\]\.observedNl: observation j143-0020 typed "Loep Testpersoon" into a field, and the finding does not say so/);
  assert.deepEqual(about("Met `Loep Testpersoon` in het linkveld krijgt het formulier geen melding.", ["j143-0020"]), []);
  // An emptied field and a failed command typed nothing that has to be named; of a long value the beginning is enough.
  assert.deepEqual(about("Met een leeg linkveld verstuurt het formulier niet.", ["j143-0021", "j143-0023"]), []);
  assert.match(about("Een lange tekst loopt uit het veld.", ["j143-0022"]).join(), /typed "Testbericht van loep \(toegankelijkheidso"/);
  assert.deepEqual(about("Met \u201cTestbericht van loep (toegankelijkheidso...\u201d loopt de tekst uit het veld.", ["j143-0022"]), []);
  // Each value once, and only under the criteria about input.
  assert.equal(about("Geen melding.", ["j143-0020", "j143-0020"]).length, 1);
  assert.deepEqual(about("Grijs op wit, 3,9 op 1.", ["j143-0020"], "1.4.3"), []);
});

test("a finding under 2.5.3 says where the name comes from and quotes the code", () => {
  const about = (titleNl: string, observedNl: string, criterion = "2.5.3"): string[] =>
    validateJudgeVerdict({ ...failed, criterion, findings: [{ ...finding, titleNl, observedNl }] }, { ...context, criterion }).filter((problem) => /titleNl: say in the title|observedNl: quote the code/.test(problem));
  const code = "De naam komt uit `<span class=\"visually-hidden\">Logo Ministerie</span>`.";
  assert.match(about("Naam van de logolink mist een letter van de tekst in het logo", code).join(), /findings\[0\]\.titleNl: say in the title where the name comes from/);
  assert.deepEqual(about("Verborgen tekst van de logolink mist een letter uit het logo", code), []);
  assert.deepEqual(about("aria-label van de zoekknop zegt Zoeken op de site, de knop toont Vind", "Op de knop staat Vind, de naam komt uit `aria-label=\"Zoeken op de site\"`."), []);
  assert.match(about("Verborgen tekst van de logolink mist een letter", "De naam mist een letter.").join(), /observedNl: quote the code/);
  // Only under 2.5.3.
  assert.deepEqual(about("Naam van de logolink mist een letter", "De naam mist een letter.", "4.1.2"), []);
});

test("every observation says what follows from it, so nothing that is wrong stays a remark", () => {
  const ruled = (observation: object, extra: Partial<Verdict> = {}): string[] => validateJudgeVerdict({ ...failed, ...extra, observations: [{ ...seen, ...observation }] }, context);
  assert.match(ruled({ ruling: undefined }).join(), /observations\[0\]: ruling says what follows/);
  assert.deepEqual(ruled({ ruling: "finding", finding: "F1" }), []);
  assert.match(ruled({ ruling: "finding", finding: "F9" }).join(), /names the key of a finding in this verdict/);
  assert.match(ruled({ ruling: "open" }).join(), /needs the point in missingNl/);
  assert.deepEqual(ruled({ ruling: "open" }, { missingNl: ["budget op: op 11 pagina's is een kopniveau overgeslagen; niet nagekeken welke."] }), []);
  assert.match(ruled({ ruling: "otherCriterion" }).join(), /needs an entry in crossCandidates/);
});

test("an open point names its kind and is written for a reader who does not know the toolbox", () => {
  const open = (missingNl: string[]): string => validateJudgeVerdict({ ...passed, outcome: "cantTell", missingNl }, context).join("\n");
  assert.match(open(["Het contrast op 320 pixels breed is niet gemeten."]), /missingNl\[0\]: an open point starts with its kind and a colon: "mens nodig:"/);
  // A point "niet bereikbaar" also says when: a time of day.
  for (const kind of OPEN_POINT_KINDS.filter((entry) => entry.prefix !== "geen geldig resultaat" && entry.prefix !== OUTSIDE_SCOPE)) assert.equal(open([`${kind.prefix}: het contrast op 320 pixels breed is niet gemeten op P01${kind.prefix === UNREACHABLE ? ", tussen 14:05 en 14:40" : ""}.`]), "");
  // Only loep writes that no valid verdict came (#361).
  assert.match(open(["geen geldig resultaat: de beoordeling gaf geen oordeel."]), /is written by loep when an agent gave no valid verdict twice, not by an agent/);
  // A point "buiten de afbakening" names the address outside the run, and is the owner's: a choice of the scope.
  assert.match(open(["buiten de afbakening: het blok met openingstijden op P02 bleef leeg."]), /names the address outside the run/);
  assert.equal(openPoint("buiten de afbakening: https://data.example.nl").kind?.reader, "owner");
  // It holds nothing open (#965): the criterion is judged on what lies within the scope, and the point stands next to that outcome.
  const outside = "buiten de afbakening: de inlogknop gaat naar https://inloggen.example.nl, en dat adres is niet onderzocht.";
  assert.match(open([outside]), /holds no outcome open: judge the criterion on what lies within the scope/);
  assert.equal(open([outside, "mens nodig: of het logo een naam nodig heeft, bepaalt de eigenaar."]), "");
  assert.deepEqual(validateJudgeVerdict({ ...passed, missingNl: [outside] }, context), []);
  assert.match(validateJudgeVerdict({ ...passed, outcome: "cantTell", missingNl: [outside], observations: [{ ...passed.observations[0]!, ruling: "open" }] }, context).join(), /leaves nothing open and needs no such observation/);
  assert.ok((KINDS_AFTER_FINISH as readonly string[]).includes(OUTSIDE_SCOPE));
  assert.match(open(["budget op: kort"]), /say after "budget op:" what is open and where/);
  // The words of the toolbox stay out of the text: the owner of the site reads it.
  const refs = [...context.observations.keys()];
  assert.match(open([`mens nodig: de melding op P01 was niet te zien (${refs[0]}).`]), /leave out the number of an observation/);
  assert.match(open(["proef werkte niet: loep contrast gaf geen verhouding voor de datum op P01."]), /leave out the name of a command/);
  // The name of the toolbox is an ordinary word too: only a command behind it is toolbox language.
  assert.equal(open(["mens nodig: de kleine letters op P01 zijn alleen met een loep te lezen."]), "");
  assert.match(open(["budget op: ik heb het menu op P01 niet geopend."]), /leave out "ik" or "wij"/);
  assert.match(open(["veegronde mist: de dekking die R3 en R4 vragen ontbreekt op P01."]), /leave out the number of a decision rule/);
  // A point from before the kinds existed can still be read: it has no kind.
  assert.deepEqual(openPoint("Het menu ging niet open op P01."), { kind: null, textNl: "Het menu ging niet open op P01." });
  assert.equal(openPoint("Veegronde mist:  contrast op 320 pixels.").kind!.reader, "toolbox");
  assert.equal(openPoint("keuze nodig: is het label een logo?").textNl, "Is het label een logo?");
});

test("a point that stays open only because the run may not send is the owner's choice, not work for a person", () => {
  const point = "versturen niet toegestaan: wat de chat in het venster van https://chat.voorbeeld.nl/widget?id=3 op P02 antwoordt na een bericht.";
  const kind = openPoint(point).kind!;
  assert.equal(kind.prefix, NOT_SENT);
  assert.equal(kind.reader, "owner");
  assert.equal(validateJudgeVerdict({ ...passed, outcome: "cantTell", missingNl: [point] }, context).join("\n"), "");
  // It is never "no deviation found, not fully measured": that is for limits of the evaluation alone.
  const partly: Verdict = { ...passed, outcome: "cantTell", missingNl: [point], nothingFound: { coverageNl: "gemeten op 9 van 29 pagina's en in 4 van 12 toestanden; geen verschil gevonden" } };
  assert.match(validateJudgeVerdict(partly, context).join(), /the outcome is a plain "cantTell"/);
  // The finishing round may leave it: it may not send either.
  assert.ok((KINDS_AFTER_FINISH as readonly string[]).includes(NOT_SENT));

  assert.equal(waitsOnlyOnSending([point]), true);
  assert.equal(waitsOnlyOnSending([point, "mens nodig: wat NVDA voorleest bij het menu op P01."]), false);
  assert.equal(waitsOnlyOnSending([]), false);
  // The report names the origin the points name, once each, and only from points of this kind.
  assert.deepEqual(notSentOrigins([point, `${point} Ook https://chat.voorbeeld.nl/send.`, "mens nodig: zie https://www.voorbeeld.nl/contact.", "versturen niet toegestaan: het formulier naar https://api.voorbeeld.nl:8443/v1, dan het antwoord."]), ["https://chat.voorbeeld.nl", "https://api.voorbeeld.nl:8443"]);
  assert.deepEqual(notSentOrigins(["versturen niet toegestaan: het antwoord van de chat op P02, zonder adres."]), []);

  // A run that may send to an origin has no such point about that origin; elsewhere it may stand, with the address.
  assert.deepEqual(notSentPointProblems([point], null), []);
  assert.deepEqual(notSentPointProblems([point], { origin: "https://www.voorbeeld.nl" }), []);
  assert.match(notSentPointProblems([point], { origin: "https://chat.voorbeeld.nl" }).join(), /missingNl\[0\]: this run may send to https:\/\/chat\.voorbeeld\.nl/);
  assert.match(notSentPointProblems(["versturen niet toegestaan: het antwoord van de chat op P02, zonder adres."], { origin: "https://www.voorbeeld.nl" }).join(), /name in the point the address it goes to/);
  // Once the budget for sending of the run is used up, the point may stand about that origin too, when it says so.
  const budgetOut = "versturen niet toegestaan: het budget voor versturen van deze run is op (5 van 5 verstuurd): wat de chat op P02 antwoordt.";
  assert.deepEqual(notSentPointProblems([budgetOut], { origin: "https://chat.voorbeeld.nl" }, { sent: 5, max: 5, left: 0 }), []);
  assert.match(notSentPointProblems([budgetOut], { origin: "https://chat.voorbeeld.nl" }, { sent: 2, max: 5, left: 3 }).join(), /not used up \(2 of 5 sent\)/);
  assert.match(notSentPointProblems([point], { origin: "https://chat.voorbeeld.nl" }, { sent: 5, max: 5, left: 0 }).join(), /het budget voor versturen van deze run is op \(5 van 5 verstuurd\)/);
  // A criterion that sent before and finds only the writes kept for others has used up its share: the point may stand too, and says so.
  const shareOut = "versturen niet toegestaan: het budget voor versturen van deze run is op voor dit criterium (3 van 5 verstuurd; de rest is voor criteria die nog niets verstuurden, en daarna voor de afmaakronde): wat de chat op P02 antwoordt.";
  assert.deepEqual(notSentPointProblems([shareOut], { origin: "https://chat.voorbeeld.nl" }, { sent: 3, max: 5, left: 0 }), []);
  assert.match(notSentPointProblems([point], { origin: "https://chat.voorbeeld.nl" }, { sent: 3, max: 5, left: 0 }).join(), /used up for this criterion: then the point says "het budget voor versturen van deze run is op voor dit criterium \(3 van 5 verstuurd; de rest is voor criteria die nog niets verstuurden, en daarna voor de afmaakronde\)"/);
});

test("a part of the site that did not load is its own kind: not the owner's, not loep's, and it says what and when", () => {
  const point = "niet bereikbaar: het chatvenster op P02 (https://chat.example.nl/widget) laadde niet, ook los geopend, tussen 14:05 en 14:40; de andere pagina's laadden wel.";
  const kind = openPoint(point).kind!;
  assert.equal(kind.prefix, UNREACHABLE);
  assert.equal(kind.reader, "site", "no work for the owner and no fault of loep");
  // check-verdict accepts it, for the judge and for the verifier.
  assert.equal(validateJudgeVerdict({ ...passed, outcome: "cantTell", missingNl: [point] }, context).join("\n"), "");
  const verification = { judgeOutcome: "cantTell" as const, findings: [], attackNl: "Het chatvenster op P02 twee keer opnieuw geopend; het laadde niet.", attackEvidence: ["v143-0002"] };
  // The session saw the window fail: an open with a time-out, and one with a server error.
  const tried = indexObservations([
    ...[...observations.keys()].map((id) => record(id, observations.get(id)!.command, id === "v143-0002" ? { result: { agreement: "agree", differences: [] } } : {})),
    record("v143-0011", "open", { error: "page.goto: Timeout 30000ms exceeded", result: null }),
    record("v143-0012", "open", { result: { status: 503, url: "https://chat.example.nl/widget" } }),
  ]);
  const afterOpen: VerificationContext = { ...context, observations: tried, session: "v143", judge: { ...passed, outcome: "cantTell", missingNl: [point] } };
  const attempt = { missing: 1, triedNl: "Het chatvenster op P02 twee keer los geopend, om 14:05 en om 14:40; het gaf een time-out en daarna 503.", evidence: ["v143-0011", "v143-0012"] };
  assert.deepEqual(validateVerification({ ...passed, outcome: "cantTell", missingNl: [point], observations: [{ ...seen, evidence: ["v143-0002"] }], verification, attempts: [attempt] }, afterOpen), []);
  // Without the attempt the verifier may not leave it (#318).
  assert.match(validateVerification({ ...passed, outcome: "cantTell", missingNl: [point], observations: [{ ...seen, evidence: ["v143-0002"] }], verification }, afterOpen).join(), /stays open only after a real attempt: give one entry in attempts with "missing": 1/);
  // The observations of the attempt are pages that loaded: nothing shows that the site did not answer (#916).
  const loaded = validateVerification({ ...passed, outcome: "cantTell", missingNl: [point], observations: [{ ...seen, evidence: ["v143-0002"] }], verification, attempts: [{ ...attempt, evidence: ["v143-0001", "v143-0003"] }] }, afterOpen).join();
  assert.match(loaded, /"niet bereikbaar:" stands only when the session saw the site not answer: cite among the attempts an observation of session "v143" in which loading failed/);
  // A try in the page, where the window stayed empty, and one of the window's own address that failed: that is the attempt the round asks for.
  assert.deepEqual(validateVerification({ ...passed, outcome: "cantTell", missingNl: [point], observations: [{ ...seen, evidence: ["v143-0002"] }], verification, attempts: [{ ...attempt, evidence: ["v143-0003", "v143-0011"] }] }, afterOpen), []);
  // A failed open of another session is no try of this one.
  const elsewhere = indexObservations([...[...tried.keys()].map((id) => record(id, tried.get(id)!.command)), record("j143-0011", "open", { error: "page.goto: Timeout 30000ms exceeded", result: null })]);
  assert.match(validateVerification({ ...passed, outcome: "cantTell", missingNl: [point], observations: [{ ...seen, evidence: ["v143-0002"] }], verification, attempts: [{ ...attempt, evidence: ["v143-0001", "v143-0003", "j143-0011"] }] }, { ...afterOpen, observations: elsewhere }).join(), /stands only when the session saw the site not answer/);
  // What did not load, and when: both are needed, so the report can say it and a later round knows what to try.
  const open = (text: string): string => validateJudgeVerdict({ ...passed, outcome: "cantTell", missingNl: [text] }, context).join("\n");
  assert.match(open("niet bereikbaar: het chatvenster laadde niet, tussen 14:05 en 14:40."), /names what did not load/);
  assert.match(open("niet bereikbaar: het chatvenster op P02 laadde bij herhaalde pogingen niet."), /says when it did not load/);
  assert.equal(open("niet bereikbaar: https://www.example.nl/contact/ gaf om 09.12 en om 09.50 een time-out."), "");
  // A limit of the evaluation: it may stand next to "no deviation found", and the finishing round may leave it after a real attempt.
  assert.deepEqual(validateJudgeVerdict({ ...passed, outcome: "cantTell", missingNl: [point], nothingFound: { coverageNl: "gemeten op 9 van 29 pagina's en in 4 van 12 toestanden; geen verschil gevonden" } }, context), []);
  assert.ok((KINDS_AFTER_FINISH as readonly string[]).includes(UNREACHABLE));
});

test("a judge leaves a probe that did not work only after a real attempt in its own session (#318)", () => {
  const judging: JudgeContext = { ...context, session: "j143" };
  const probe: Verdict = { ...passed, outcome: "cantTell", missingNl: ["proef werkte niet: het contrast van de lijnen in het diagram op P01 gaf geen verhouding."] };
  assert.match(validateJudgeVerdict(probe, judging).join(), /stays open only after a real attempt/);
  const tried = { missing: 1, triedNl: "Het diagram op P01 gemeten met contrast op de lijn en met een uitsnede ervan.", evidence: ["j143-0003", "j143-0005"] };
  assert.deepEqual(validateJudgeVerdict({ ...probe, attempts: [tried] }, judging), []);
  assert.match(validateJudgeVerdict({ ...probe, attempts: [{ ...tried, evidence: ["j143-0003"] }] }, judging).join(), /cite at least 2 observations of session "j143"/);
  assert.match(validateJudgeVerdict({ ...probe, attempts: [{ ...tried, evidence: ["v143-0002", "v143-0003"] }] }, judging).join(), /cite at least 2 observations of session "j143"/, "observations of another session are no attempt of this one");
  // A point for a person needs no attempt.
  assert.deepEqual(validateJudgeVerdict({ ...probe, missingNl: ["mens nodig: wat een schermlezer bij het diagram op P01 voorleest."] }, judging), []);
});

test("a point that only shows after sending stands only when a press had a request held back (#371)", () => {
  const blocked = (kind: string, method: string, url: string) => ({ at: "2026-10-29T10:00:00.000Z", kind, method, url, resourceType: kind === "socket" ? "websocket" : "document" });
  const withBlocked = (id: string, command: string, entries: ReturnType<typeof blocked>[]): ObservationRecordLike => ({ ...record(id, command), blocked: entries }) as ObservationRecordLike;
  const sending = indexObservations([
    ...[...observations.keys()].map((id) => record(id, observations.get(id)!.command)),
    // A form that sends with POST: the guard held it back.
    withBlocked("j143-0011", "click", [blocked("method", "POST", "http://127.0.0.1:4710/submit")]),
    // A form that checks itself in the browser, a mailto: button, a page of another site: nothing that could change something.
    withBlocked("j143-0012", "click", []),
    withBlocked("j143-0013", "click", [blocked("scope", "GET", "https://elders.voorbeeld.nl/melden")]),
    // A page that posts by itself while it loads.
    withBlocked("j143-0014", "open", [blocked("method", "POST", "http://127.0.0.1:4710/collect")]),
    withBlocked("j143-0015", "key", [blocked("socket", "SEND", "ws://127.0.0.1:4710/chat")]),
    withBlocked("v143-0004", "click", [blocked("method", "POST", "http://127.0.0.1:4710/submit")]),
  ]);
  assert.equal(sending.get("j143-0011")!.writesHeldBack, 1);
  assert.equal(sending.get("j143-0012")!.writesHeldBack, undefined);
  assert.equal(sending.get("j143-0013")!.writesHeldBack, undefined, "a navigation to another site is held back, but it sends nothing");
  assert.equal(sending.get("j143-0015")!.writesHeldBack, 1);
  const judging: JudgeContext = { ...context, observations: sending, session: "j143" };
  const point = "versturen niet toegestaan: welke melding het contactformulier op P02 toont na het versturen met geldige testwaarden.";
  const open: Verdict = { ...passed, outcome: "cantTell", missingNl: [point] };
  assert.match(validateJudgeVerdict(open, judging).join(), /"versturen niet toegestaan:" stands only when a request that could change something was held back/);
  const tried = { missing: 1, triedNl: "Op Verstuur gedrukt met geldige testwaarden; het verzoek POST /submit is tegengehouden.", evidence: ["j143-0011"] };
  assert.deepEqual(validateJudgeVerdict({ ...open, attempts: [tried] }, judging), []);
  assert.deepEqual(validateJudgeVerdict({ ...open, attempts: [{ ...tried, evidence: ["j143-0015"] }] }, judging), [], "a message in a chat that was held back counts too");
  // Nothing held back: nothing was sent, so what the page shows is an ordinary observation.
  for (const evidence of [["j143-0012"], ["j143-0013"], ["j143-0014"], ["v143-0004"]]) {
    assert.match(validateJudgeVerdict({ ...open, attempts: [{ ...tried, evidence }] }, judging).join(), /cite the observation of session "j143" in which a request that could change something was held back/, evidence.join());
  }
  // The verifier presses in its own session.
  const verification = { judgeOutcome: "cantTell" as const, findings: [], attackNl: "Het formulier op P02 opnieuw verstuurd met geldige testwaarden.", attackEvidence: ["v143-0002"] };
  const verifying: VerificationContext = { ...context, observations: sending, session: "v143", judge: { ...open, attempts: [tried] } };
  const verified: Verdict = { ...open, observations: [{ ...seen, evidence: ["v143-0002"] }], verification };
  assert.match(validateVerification({ ...verified, attempts: [tried] }, verifying).join(), /cite the observation of session "v143"/);
  assert.deepEqual(validateVerification({ ...verified, attempts: [{ ...tried, evidence: ["v143-0004"] }] }, verifying), []);
});

test("no deviation found but not fully measured stays cantTell, and only when every open point is a limit of the evaluation", () => {
  const partly: Verdict = { ...passed, outcome: "cantTell", missingNl: ["veegronde mist: het contrast op 320 pixels breed is op geen pagina gemeten."], nothingFound: { coverageNl: "gemeten op 9 van 29 pagina's en in 4 van 12 toestanden; geen verschil gevonden" } };
  assert.deepEqual(validateJudgeVerdict(partly, context), []);
  // Without the field it is a plain "cantTell", as before.
  assert.deepEqual(validateJudgeVerdict({ ...partly, nothingFound: undefined }, context), []);
  assert.match(validateJudgeVerdict({ ...passed, nothingFound: partly.nothingFound }, context).join(), /nothingFound belongs to a "cantTell" outcome only/);
  assert.match(validateJudgeVerdict({ ...partly, nothingFound: { coverageNl: "weinig" } }, context).join(), /nothingFound\.coverageNl: say what was measured/);
  // One point a person has to look into makes the question really open.
  assert.match(validateJudgeVerdict({ ...partly, missingNl: [...partly.missingNl!, "mens nodig: wat een schermlezer voorleest in het menu op P01."] }, context).join(), /the outcome is a plain "cantTell"/);
  // Nothing was found only where somebody looked: the dossier alone is not enough.
  assert.match(validateJudgeVerdict({ ...partly, observations: [{ ...seen, evidence: ["contrast"] }] }, context).join(), /nothingFound needs at least one observation of a look or measure command/);
  const withCandidate = { ...context, candidateIds: ["P01-K01"] };
  assert.match(validateJudgeVerdict({ ...partly, candidates: [{ id: "P01-K01", ruling: "open", reasonNl: "Het menu ging niet open." }] }, withCandidate).join(), /cannot stand next to a candidate that is left open/);

  // The verifier decides for itself: it may give it where the judge did not, and take it away.
  const afterOpen: VerificationContext = { ...context, session: "v143", judge: { ...partly, nothingFound: undefined } };
  const verification = { judgeOutcome: "cantTell" as const, findings: [], attackNl: "De lichtste tekst in het geopende menu gemeten: 7,2 op 1.", attackEvidence: ["v143-0002"] };
  const given: Verdict = { ...partly, observations: [{ ...seen, evidence: ["v143-0002"] }], verification };
  assert.deepEqual(validateVerification(given, afterOpen), []);
  assert.deepEqual(validateVerification({ ...given, nothingFound: undefined }, { ...afterOpen, judge: partly }), []);
});

test("severity has four steps, the highest for a function that works for nobody", () => {
  for (const severity of ["blokkerend", "hoog", "midden", "laag"] as const) assert.deepEqual(validateJudgeVerdict({ ...failed, findings: [{ ...finding, severity }] }, context), []);
  assert.match(validateJudgeVerdict({ ...failed, findings: [{ ...finding, severity: "kritiek" as "hoog" }] }, context).join(), /severity must be one of blokkerend, hoog, midden, laag/);
});

const recommendation = { rule: "A1", titleNl: "Datum na de titel zetten", observedNl: "Bij elk nieuwsbericht staat de datum in de code vóór de titel.", recommendationNl: "Zet de datum in de code na de titel, of neem haar op in de kop.", component: null, locations: [{ page: "P02", where: ".nieuws .kaart", heading: "Nieuws" }], evidence: ["j143-0002"] };
const recommending: JudgeContext = { ...context, recommendationRules: ["A1"] };

test("a recommendation rests on a rule of the procedure, never changes the outcome and is not given where something is wrong", () => {
  // Next to a pass and next to a failure elsewhere: accepted.
  assert.deepEqual(validateJudgeVerdict({ ...passed, recommendations: [recommendation] }, recommending), []);
  assert.deepEqual(validateJudgeVerdict({ ...failed, recommendations: [recommendation] }, recommending), []);
  // A procedure without a section "Aanbevelingen" gives none, and a rule it does not have gives none.
  assert.match(validateJudgeVerdict({ ...passed, recommendations: [recommendation] }, context).join(), /has no section "Aanbevelingen"/);
  assert.match(validateJudgeVerdict({ ...passed, recommendations: [{ ...recommendation, rule: "A2" }] }, recommending).join(), /must be a recommendation rule of the procedure \(A1\)/);
  // Without an observation that shows it, or without words of the page for the place: refused.
  assert.match(validateJudgeVerdict({ ...passed, recommendations: [{ ...recommendation, evidence: ["contrast"] }] }, recommending).join(), /a recommendation needs at least one observation of a look or measure command/);
  assert.match(validateJudgeVerdict({ ...passed, recommendations: [{ ...recommendation, locations: [{ page: "P02", where: ".kaart" }] }] }, recommending).join(), /give "heading" or "text"/);
  // One place is wrong or open to improvement, not both.
  assert.match(validateJudgeVerdict({ ...failed, recommendations: [{ ...recommendation, locations: finding.locations }] }, recommending).join(), /has a finding at the same place/);
});

test("a finding the verifier drops does not come back as a recommendation at its place", () => {
  const notSeenAgain: Verdict = {
    ...passed,
    outcome: "cantTell",
    rule: "R3",
    missingNl: ["proef werkte niet: de datum op P01 gaf bij een nieuwe meting 4,6 op 1; de bevinding is niet gereproduceerd."],
    attempts: [{ missing: 1, triedNl: "De datum op P01 twee keer gemeten op een verse pagina, met contrast en met een uitsnede.", evidence: ["v143-0002", "v143-0003"] }],
    observations: [{ ...seen, evidence: ["v143-0002"] }],
    recommendations: [{ ...recommendation, locations: finding.locations, evidence: ["v143-0003"] }],
    verification: { judgeOutcome: "failed", findings: [{ key: "F1", reproduced: false, evidence: ["v143-0002"], dropped: "notReproduced", reasonNl: "Op een verse pagina meet de datum 4,6 op 1." }] },
  };
  const recommendingVerifier: VerificationContext = { ...verifierContext, recommendationRules: ["A1"] };
  assert.match(validateVerification(notSeenAgain, recommendingVerifier).join(), /finding F1 of the judge at this place .* was dropped; it does not come back as a recommendation/);
  // Elsewhere on the site, and seen by the verifier itself: accepted.
  assert.deepEqual(validateVerification({ ...notSeenAgain, recommendations: [{ ...recommendation, evidence: ["v143-0003"] }] }, recommendingVerifier), []);
  // The verifier shows a recommendation with its own observation, like a finding.
  assert.match(validateVerification({ ...notSeenAgain, recommendations: [recommendation] }, recommendingVerifier).join(), /a recommendation needs at least one observation of session "v143"/);
});

test("2.1.4: a finding on an embedded window needs a key pressed with the focus on the page outside the window", () => {
  const legend = { P01: { url: "http://127.0.0.1:4710/media.html" }, P15: { url: "http://127.0.0.1:4710/speler.html", embedded: "ingesloten venster op P01" } };
  const inWindow = { ref: 4, tag: "button", text: "Geluid", frame: { url: "http://127.0.0.1:4710/speler.html", origin: "http://127.0.0.1:4710", title: "Speler", path: ["iframe"] } };
  const records = new Map([
    // The key pressed with the focus on another button in the player: still in the window.
    ["j1-0001", { command: "key", error: null, result: { focus: inWindow }, page: { url: "http://127.0.0.1:4710/media.html" } }],
    // The window opened on its own: no frame around the focus, but no page around the window either.
    ["j1-0002", { command: "key", error: null, result: { focus: { ref: 2, tag: "button", text: "Geluid" } }, page: { url: "http://127.0.0.1:4710/speler.html" } }],
    // The key pressed with the focus on a link of the page that embeds the window.
    ["j1-0003", { command: "key", error: null, result: { focus: { ref: 9, tag: "a", text: "Terug naar nieuws" } }, page: { url: "http://127.0.0.1:4710/media.html#speler" } }],
  ]);
  const onWindow: Finding = { ...finding, titleNl: "Sneltoetsen k en m in de speler", locations: [{ page: "P15", where: "speler" }], pagesAffected: "P15" };
  const failed = (evidence: string[], findings: Finding[] = [{ ...onWindow, evidence }]): Verdict => ({ criterion: "2.1.4", outcome: "failed", rule: "R1", summaryNl: "", observations: [], findings });
  assert.equal(frameFocusProblems(failed(["j1-0001"]), legend, records).length, 1, "focus on another button in the same window is focus in the component");
  assert.equal(frameFocusProblems(failed(["j1-0002"]), legend, records).length, 1, "the window opened on its own shows no page around it");
  assert.deepEqual(frameFocusProblems(failed(["j1-0001", "j1-0003"]), legend, records), []);
  // A finding on a page of the site itself, another criterion, or another outcome: not checked here.
  assert.deepEqual(frameFocusProblems(failed([], [{ ...finding, evidence: ["j1-0001"] }]), legend, records), []);
  assert.deepEqual(frameFocusProblems({ ...failed(["j1-0001"]), criterion: "2.1.1" }, legend, records), []);
  assert.deepEqual(frameFocusProblems({ ...failed(["j1-0001"]), outcome: "cantTell" }, legend, records), []);
});

test("every rule an engine failed in the dossier is settled in an observation, per rule and kind of element (#239)", () => {
  const evidence = { engine: { results: [
    { engine: "axe-core", rule: "aria-roles", outcome: "failed" },
    { engine: "axe-core", rule: "aria-roles", outcome: "passed" },
    { engine: "axe-core", rule: "link-name", outcome: "failed" },
    { engine: "alfa", rule: "sia-r11", outcome: "failed" },
    { engine: "axe-core", rule: "label", outcome: "cantTell" },
  ] } };
  assert.deepEqual(failedEngineRules(evidence), ["aria-roles", "link-name", "sia-r11"]);
  assert.deepEqual(failedEngineRules({}), []);
  assert.deepEqual(failedEngineRules({ engine: { ...evidence.engine, inDialogs: { rows: [{ rule: "aria-dialog-name", outcome: "failed" }, { rule: "region", outcome: "cantTell" }] } } }), ["aria-dialog-name", "aria-roles", "link-name", "sia-r11"], "a rule failed only inside a probed window");

  const engineContext: JudgeContext = { ...context, evidenceNames: ["contrast", "engine"], engineFailures: ["aria-roles", "link-name", "sia-r11"] };
  const links = { checkedNl: "Pictogramlinks in de voettekst", howNl: "Naam gemeten op P01", observedNl: "Twee links hebben bij alle methoden geen naam.", evidence: ["engine", "j143-0003"], ruling: "finding" as const, finding: "F1", engineRules: ["link-name", "sia-r11"] };
  const logo = { checkedNl: "Wapen met role logo in de voettekst", howNl: "Code en rol gelezen op P01", observedNl: "De afbeelding heeft role logo, een rol die niet bestaat.", evidence: ["engine", "j143-0002"], engineRules: ["aria-roles"] };

  // Ignored: the verdict says nothing about a rule the engine failed.
  const ignored = validateJudgeVerdict({ ...failed, observations: [seen, links] }, engineContext).join("\n");
  assert.match(ignored, /engine rule "aria-roles" failed in the dossier part engine and no observation settles it/);
  assert.doesNotMatch(ignored, /"link-name"|"sia-r11"/, "one observation settles two rules on the same elements");
  // A finding, a candidate passed on, or an open point settles it.
  assert.deepEqual(validateJudgeVerdict({ ...failed, observations: [seen, links, { ...logo, ruling: "finding", finding: "F1" }] }, engineContext), []);
  const cross = { criterion: "1.3.1", page: "P01", where: "wapen in de voettekst", evidence: ["j143-0002"], noteNl: "De afbeelding heeft role logo, een rol die niet bestaat." };
  assert.deepEqual(validateJudgeVerdict({ ...failed, observations: [seen, links, { ...logo, ruling: "otherCriterion" }], crossCandidates: [cross] }, engineContext), []);
  const open = "veegronde mist: de rol van het wapen in de voettekst is niet in een tweede browser gelezen.";
  assert.deepEqual(validateJudgeVerdict({ ...failed, missingNl: [open], observations: [seen, links, { ...logo, ruling: "open" }] }, engineContext), []);
  // Set aside with a reason that points at a look of one's own; a reason without one is refused.
  assert.deepEqual(validateJudgeVerdict({ ...failed, observations: [seen, links, { ...logo, ruling: "noIssue" }] }, engineContext), []);
  assert.match(validateJudgeVerdict({ ...failed, observations: [seen, links, { ...logo, ruling: "noIssue", evidence: ["engine"] }] }, engineContext).join(), /"noIssue" next to engineRules needs a look or measure observation/);
  assert.match(validateJudgeVerdict({ ...failed, observations: [seen, links, { ...logo, ruling: "finding", finding: "F1", engineRules: ["aria-role"] }] }, engineContext).join(), /"aria-role" is not a rule an engine failed/);

  // The verifier sets a failed rule aside only with an observation of its own session.
  const verifier: VerificationContext = { ...verifierContext, evidenceNames: engineContext.evidenceNames, engineFailures: ["aria-roles"] };
  assert.match(validateVerification(reproduced, verifier).join(), /engine rule "aria-roles"/);
  assert.match(validateVerification({ ...reproduced, observations: [...reproduced.observations, { ...logo, ruling: "noIssue" }] }, verifier).join(), /of session "v143" in evidence/);
  assert.deepEqual(validateVerification({ ...reproduced, observations: [...reproduced.observations, { ...logo, ruling: "noIssue", evidence: ["v143-0003"] }] }, verifier), []);
  // Without the dossier part nothing is asked.
  assert.deepEqual(validateJudgeVerdict(failed, context), []);
});

test("a task names the rules an observation may settle, the same ones check-verdict accepts", () => {
  const some = { evidence: { engine: { results: [{ rule: "video-caption", outcome: "cantTell" }, { rule: "aria-roles", outcome: "failed" }, { rule: "bypass", outcome: "passed" }], inDialogs: { rows: [{ rule: "sia-r11", outcome: "failed" }] } } } };
  assert.match(engineRulesNl(some), /^In dit dossier zijn dat alleen `aria-roles`, `sia-r11`\. /);
  assert.doesNotMatch(engineRulesNl(some), /video-caption|bypass/);
  assert.match(engineRulesNl({ evidence: { engine: { results: [{ rule: "video-caption", outcome: "cantTell" }] } } }), /^In dit dossier heeft geen regel `failed`: laat `engineRules` in elke waarneming weg\. /);
  assert.match(engineRulesNl({}), /geen regel `failed`/);
  for (const name of ["beoordeel", "verifieer", "afmaak"] as const) assert.ok(readTemplate(name).includes("{{engineRules}}"), `${name}.md names them`);
});

test("an address in the scope of the run is never outside the scope, and an address outside it stays so", () => {
  const inScope = (url: string): boolean => new URL(url).hostname === "chat.example.nl";
  const point = (address: string): string => `buiten de afbakening: de chat op P03 haalt haar inhoud op van ${address}.`;
  const problems = outsideScopePointProblems([point("https://chat.example.nl/nldd"), "mens nodig: iets anders."], inScope);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /^missingNl\[0\]: https:\/\/chat\.example\.nl\/nldd is in the scope of this run.*"proef werkte niet:".*"niet bereikbaar:"/);
  assert.deepEqual(outsideScopePointProblems([point("https://data.example.nl/x")], inScope), []);
  // One point for an address inside and one outside would take the gap inside the scope off the list.
  assert.match(outsideScopePointProblems([`${point("https://chat.example.nl/nldd")} En ook https://data.example.nl/x`], inScope).join(), /chat\.example\.nl\/nldd is in the scope of this run and https:\/\/data\.example\.nl\/x is not.*a point of its own/);
  assert.deepEqual(outsideScopePointProblems("geen lijst", inScope), []);
  // The chat of a vendor on a host of its own loads and connects: what loep held back there is sending, whatever scheme the point names (#965).
  const held = new Set(["https://webchat-api.example.nl"]);
  for (const address of ["https://webchat-api.example.nl/v1/start", "wss://webchat-api.example.nl/socket"]) assert.match(outsideScopePointProblems([point(address)], inScope, held).join(), /waits for sending, not for another scope.*"versturen niet toegestaan:".*"proef werkte niet:"/);
  assert.deepEqual(outsideScopePointProblems([point("https://data.example.nl/x")], inScope, held), []);
  // What a page loaded from a host is part of that page, unless loep refused something there.
  const loaded = new Set(["cdn.example.org"]);
  assert.match(outsideScopePointProblems([point("https://cdn.example.org/menu.js")], inScope, held, loaded).join(), /that is part of the page/);
  assert.match(outsideScopePointProblems([`${point("https://cdn.example.org/menu.js")} En https://data.example.nl/x`], inScope, held, loaded).join(), /that is part of the page/);
  assert.deepEqual(outsideScopePointProblems([point("https://cdn.example.org/menu.js")], inScope, held, loaded, new Set(["https://cdn.example.org"])), []);
  assert.deepEqual(notSentOrigins(["versturen niet toegestaan: het bericht gaat naar wss://webchat-api.example.nl/socket."]), ["https://webchat-api.example.nl"], "a test environment is declared by the origin of the socket");
});

test("the index marks an observation in which the site did not answer: a failed navigation, an error status or a blockade (#916)", () => {
  const blockade = { at: "2026-12-04T10:00:00.000Z", kind: "blockade", method: "GET", url: "https://www.example.nl/", resourceType: "document", reasonNl: "storing van de site: ..." };
  const index = indexObservations([
    record("j1-0001", "open", { error: "page.goto: net::ERR_CONNECTION_REFUSED", result: null }),
    record("j1-0002", "open", { result: { status: 404 } }),
    record("j1-0003", "replay", { error: "te laat geladen", result: null }),
    record("j1-0004", "look", { blocked: [blockade] } as Partial<ObservationRecordLike>),
    record("j1-0005", "look", { blockades: [{ origin: "https://www.example.nl", reason: "outage" }] } as Partial<ObservationRecordLike>),
    record("j1-0006", "open", { result: { status: 200 } }),
    record("j1-0007", "look", { error: "geen element met nummer 12" }),
    record("j1-0008", "open", { error: "https://chat.example.org/ ligt buiten de scope van deze run (www.example.nl); er is niets opgevraagd", result: null, blocked: [{ ...blockade, kind: "scope" }] } as Partial<ObservationRecordLike>),
    record("j1-0009", "open", { error: "page.goto: net::ERR_BLOCKED_BY_CLIENT at https://www.example.nl/uit (geweigerd: GET https://elders.example.org/)", result: null, blocked: [{ ...blockade, kind: "scope" }] } as Partial<ObservationRecordLike>),
    record("j1-0010", "open", { error: "page.goto: Download is starting", result: null }),
    record("j1-0011", "open", { error: 'toestand "component-chat" is niet te bereiken: stap 1 (click) vond het element niet', result: null }),
    record("j1-0012", "open", { error: "de steekproef heeft geen pagina P99", result: null }),
    record("j1-0013", "open", { error: "page.goto: net::ERR_TOO_MANY_REDIRECTS at https://www.example.nl/inloggen", result: null }),
    record("j1-0014", "open", { error: "geen antwoord binnen 90 seconden; de pagina is gesloten, begin opnieuw met open", result: null }),
    record("j1-0015", "open", { error: "page.goto: net::ERR_TIMED_OUT at https://www.example.nl/ (geweigerd: GET https://elders.example.org/)", result: null, blocked: [{ ...blockade, kind: "left-scope" }] } as Partial<ObservationRecordLike>),
  ]);
  const unanswered = [...index].filter(([, entry]) => entry.unanswered).map(([id]) => id);
  assert.deepEqual(unanswered, ["j1-0001", "j1-0002", "j1-0003", "j1-0004", "j1-0005", "j1-0013", "j1-0014"], "a page that loaded, a command on a missing element, a navigation loep refused by its own rules, a download, a recipe that did not play and a wrong label are no site that did not answer");
});

test("a finding does not rest on instruments that found nothing (#967)", () => {
  const ocr = (hasText: boolean, words: number, text = "") => ({ agreement: "single", methods: [{ method: "ocr", implementation: "tesseract", version: "5", result: { hasText, words, text, confidence: words > 0 ? 41 : null } }] });
  const walk = (outcome: string, stops: number) => ({ agreement: "agree", methods: [{ method: "keyboard-walk", implementation: "chromium", version: "1", result: { outcome, stops: Array.from({ length: stops }, () => ({})) } }] });
  const media = (cues: unknown[] | null, text: string | null) => ({ agreement: "single", methods: [], tracks: cues === null ? [] : [{ cues }], stills: [{ text }, { text: null }] });
  const seenHere = indexObservations([
    record("j122-0001", "open"),
    record("j122-0002", "ocr", { result: ocr(false, 1, "Titel") }),
    record("j122-0003", "find", { result: { total: 0, items: [], hidden: 0 } }),
    record("j122-0004", "crop"),
    record("j122-0005", "ocr", { result: ocr(true, 6, "Welkom bij de gemeente") }),
    record("j122-0006", "motion", { result: { agreement: "agree", seconds: 6, methods: [{ result: { moves: false } }, { result: { moves: false } }] } }),
    record("j122-0007", "contrast", { result: { agreement: "none", methods: [], differences: [] } }),
    record("j122-0008", "media", { result: media(null, null) }),
    record("j122-0009", "media", { result: media(null, "Goedemiddag allemaal") }),
    record("j122-0010", "taborder", { result: walk("limit-reached", 5) }),
    record("j122-0011", "taborder", { result: walk("completed", 40) }),
    record("j122-0012", "look"),
    record("j122-0013", "find", { result: { total: 2, items: [{}, {}], hidden: 0 } }),
  ]);
  const problems = (criterion: string, ...evidence: string[]): string => validateJudgeVerdict({ ...failed, criterion, findings: [{ ...finding, evidence }], observations: [{ ...seen, evidence }] }, { ...context, criterion, evidenceNames: [], observations: seenHere, passCommands: [], decisiveCommands: [] }).join("\n");
  const nothing = /rests only on instruments that found nothing/;

  const refused = problems("1.2.2", "j122-0002", "j122-0003");
  assert.match(refused, nothing);
  assert.match(refused, /j122-0002: tesseract herkende op dit beeld 1 woord \("Titel"\), zekerheid 41 van 100; j122-0003: find vond niets/, "it says what the instrument did see");
  assert.match(problems("2.2.2", "j122-0006"), /motion zag geen beweging in 6 s/);
  assert.match(problems("1.4.3", "j122-0007"), /geen methode van contrast gaf een uitslag/);
  assert.equal(problems("1.2.2", "j122-0002", "j122-0004"), "", "one's own look at the picture counts");
  assert.equal(problems("1.4.5", "j122-0005"), "", "an instrument that did read something shows it");

  // Captions in the picture itself are in no track: what media did not read says nothing about them.
  assert.match(problems("1.2.2", "j122-0008"), /media las geen ondertitelspoor, en tesseract herkende geen tekst op 2 stilstaande beelden/);
  assert.equal(problems("1.2.2", "j122-0009"), "");
  assert.equal(problems("1.4.2", "j122-0008"), "", "for the sound it plays the same outcome is not empty");

  // The skip link that came after six stops.
  const skip = /nothing cited here can show whether the page has a skip link/;
  assert.match(problems("2.4.1", "j122-0010", "j122-0012"), /j122-0010 stopped after 5 stops/);
  assert.match(problems("2.4.1", "j122-0012"), skip, "a look does not show a link that is visible only on focus");
  assert.equal(problems("2.4.1", "j122-0011"), "");
  assert.equal(problems("2.4.1", "j122-0010", "j122-0013"), "");
  assert.equal(problems("2.4.3", "j122-0010"), "", "for another criterion a walk cut short shows what it walked");
});

test("a finding on what stands on a page only because a request failed in this run is refused, at every criterion", () => {
  const url = "https://site.test/nieuws/";
  const legend = {
    P05: { url, partsNotLoaded: { rows: [{ party: "voorlezen.test", reasonNl: "POST voorlezen.test/taal is mislukt.", texts: [{ text: "An error has occurred, try again", where: "#main > div > p" }, { text: "[?]", where: "#main > div > p > a" }] }] } },
    P06: { url: "https://site.test/anders/" },
  };
  const at = (path: string[] | null) => ({ page: { url }, target: path ? { path } : null, state: null, result: {} });
  const records = new Map<string, object>([["a-1", at(null)], ["a-2", at(["#main > div > p > a"])], ["a-3", at(["#main > h1"])]]) as unknown as Parameters<typeof notLoadedProblems>[2];
  const verdict = (location: object, evidence: string[], criterion = "2.4.4"): Verdict => ({ criterion, outcome: "failed", rule: "R2", summaryNl: "", observations: [], findings: [{ key: "F1", locations: [{ page: "P05", where: "voorleesblok", ...location }], evidence }] }) as unknown as Verdict;
  for (const criterion of ["2.4.4", "3.1.2", "1.4.3"]) assert.match(notLoadedProblems(verdict({ text: "An error has occurred, try again [?]" }, ["a-1"], criterion), legend, records).join(), /did not load in this run.*no finding at any criterion/, criterion);
  assert.equal(notLoadedProblems(verdict({ text: "[?]" }, ["a-1"]), legend, records).length, 1);
  assert.equal(notLoadedProblems(verdict({}, ["a-1", "a-2"]), legend, records).length, 1, "measured only at an element of that part");
  // What a visitor sees as well stays a finding: another element, another page, and a text that only holds the same few characters.
  assert.deepEqual(notLoadedProblems(verdict({}, ["a-2", "a-3"]), legend, records), []);
  assert.deepEqual(notLoadedProblems(verdict({ text: "Meer plek voor de fiets [?]" }, ["a-3"]), legend, records), []);
  assert.deepEqual(notLoadedProblems(verdict({ page: "P06", text: "An error has occurred, try again" }, ["a-1"]), legend, records), []);
});

test("a verdict rests on a decision rule that gives its outcome", () => {
  const procedure = "## Werkwijze\n\n- R9. Geen beslisregel: `failed`.\n\n## Beslisregels\n\n- R1. Geen zoekveld en geen sitemap: `failed`.\n- R2. Twee manieren per pagina: `passed`.\n- R3. Beperkingen:\n  - op alle plekken: `failed`;\n  - op geen plek: `passed`.\n\n## Valkuilen\n\n- R8. Ook geen regel: `failed`.\n";
  const says = (rule: string, outcome: Verdict["outcome"], text = procedure): string => decisionRuleProblems({ rule, outcome }, text).join();
  assert.match(says("R2", "failed"), /R2 gives "passed", not "failed".*Lay every condition of R1, R3 next to what you saw/);
  assert.equal(says("R1", "failed"), "");
  assert.equal(says("R2", "passed"), "");
  assert.equal(says("R3", "failed") + says("R3", "passed"), "", "a rule may give more than one outcome, also in the lines under it");
  assert.match(says("R8", "failed"), /has no decision rule R8 \(it has R1, R2, R3\)/);
  assert.match(says("R9", "failed"), /has no decision rule R9/);
  assert.match(says("R1", "cantTell"), /not "cantTell".*Name the rule that holds; when none of them holds/);
  assert.deepEqual(decisionRuleProblems({ rule: "R2", outcome: "failed" }, undefined), [], "nor is an older run without the text");
  assert.equal(says("R2", "failed", "Een procedure zonder beslisregels."), "", "a text without decision rules is not checked");
});

test("every decision rule of every procedure names an outcome, so the check on it never passes over one", () => {
  for (const name of readdirSync(new URL("../../procedures/", import.meta.url)).filter((entry) => /^\d.*\.md$/.test(entry))) {
    const text = readFileSync(new URL(`../../procedures/${name}`, import.meta.url), "utf8");
    for (const rule of text.split("## Beslisregels")[1]!.split("\n## ")[0]!.split(/^(?=- R\d+\. )/m).slice(1)) {
      assert.match(rule, /`(passed|failed|inapplicable|cantTell)`/, `${name}: ${rule.slice(0, 60)}`);
    }
  }
});

test("what only QualWeb fails is a lead: it carries no finding by itself, and a look on the place does", () => {
  const log = indexObservations([
    record("j143-0001", "look"),
    record("j143-0002", "rules", { result: { agreement: "agree", differences: [], leadFor: ["1.4.3"] } }),
    record("j143-0003", "rules", { result: { agreement: "agree", differences: [], leadFor: ["4.1.2"] } }),
  ]);
  assert.deepEqual(log.get("j143-0002")!.leadFor, ["1.4.3"]);
  const said = (evidence: string[]): string[] => validateJudgeVerdict({ ...failed, findings: [{ ...finding, evidence }] }, { ...context, observations: log }).filter((problem) => problem.includes("only QualWeb"));
  assert.equal(said(["j143-0002"]).length, 1);
  assert.deepEqual(said(["j143-0002", "j143-0001"]), []);
  assert.deepEqual(said(["j143-0003"]), [], "a lead under another criterion says nothing about this one");
});
