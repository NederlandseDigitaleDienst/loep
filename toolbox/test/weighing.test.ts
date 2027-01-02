import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkMerge, merge } from "../src/commands/merge.ts";
import { checkWeigh, weigh, type WeighCheck, weighingLineNl } from "../src/commands/weigh.ts";
import { canonicalJson, readJson } from "../src/lib/canonical.ts";
import { mergeFindings } from "../src/lib/defects.ts";
import { summarise, type Evaluation, type ReportFinding } from "../src/lib/evaluation.ts";
import { EVERYONE, GROUP_IDS, GROUPS, groupLabelNl, groupsFor } from "../src/lib/groups.ts";
import { ON_THE_WAY, resolveSteps, validateCoreTasks, type CoreTasks } from "../src/lib/core-tasks.ts";
import { CASE_QUESTIONS, caseFrom, casesFor, FIRST_QUESTION, FIXED_CASES, questionsFor } from "../src/lib/weighing-cases.ts";
import { applyWeighing, clearWeighing, criterionGroups, MEASURED_LIMIT, partInput, PART_MAX, PARTS_PER_AGENT, severityOf, validateWeighing, weighingInput, weighingParts, type Affected, type Weighing, type WeighingProposal } from "../src/lib/weighing.ts";
import { renderHtml } from "../src/lib/report-html.ts";
import { renderMarkdown } from "../src/lib/report-markdown.ts";
import { CRITERIA } from "../src/lib/wcag.ts";
import { exampleEvaluation } from "./fixtures/example-evaluation.ts";
import { answersTo, answerParts, complete, coreTasksWith, weighAsAgent } from "./fixtures/weighed.ts";
import { tempDir } from "./temp-dir.ts";

type Draft = Partial<ReportFinding> & { where: string };

/** The example evaluation with exactly these findings, grouped into defects by the fixed rules. A finding is "T-<criterion>-<n>". */
function evaluationWith(byCriterion: Record<string, Draft[]>): Evaluation {
  const evaluation = exampleEvaluation();
  for (const criterion of evaluation.criteria) {
    const drafts = byCriterion[criterion.id] ?? [];
    criterion.outcome = drafts.length > 0 ? "failed" : criterion.outcome === "failed" ? "passed" : criterion.outcome;
    criterion.findings = drafts.map(({ where, ...rest }, index) => ({
      titleNl: `Probleem onder ${criterion.id}`,
      observedNl: "Wat er mis is.",
      impactNl: "Wie er last van heeft.",
      fixNl: "Wat er moet gebeuren.",
      severity: "midden",
      owner: "techniek",
      component: null,
      locations: [{ page: "P01", where }],
      pagesAffected: "P01",
      evidence: ["engine"],
      id: `T-${criterion.id}-${index + 1}`,
      criterion: criterion.id,
      ...rest,
    }));
  }
  evaluation.summary = summarise(evaluation.criteria);
  evaluation.defects = mergeFindings(evaluation);
  return evaluation;
}

/** A search window without a heading (1.3.1) and without a name (4.1.2) at one place, a pale link, and a link whose hidden name misses a letter. */
const weighCase = (): Evaluation =>
  evaluationWith({
    "1.3.1": [{ where: "#modalSearch > header > div", severity: "laag" }],
    "4.1.2": [{ where: "#modalSearch > header > div", severity: "midden" }],
    "1.4.3": [{ where: "#page > footer > a", severity: "midden" }],
    "2.5.3": [{ where: "#page > header > a.logo", severity: "laag" }],
  });

const TEXT = "Ze springen met de schermlezer van kop naar kop. Het venster heeft geen kop en geen naam.";
const affected = (group: Affected["group"], consequence: Affected["consequence"], rest: Partial<Affected> = {}): Affected => ({ group, consequence, textNl: TEXT, ...rest });

/** A weighing of the case that passes: the window needed to search, the link beside every task, the logo without a consequence. */
function weighingFor(): WeighingProposal {
  return {
    tasks: [
      { id: "zoeken", nameNl: "Iets opzoeken" },
      { id: "afspraak", nameNl: "Een afspraak maken" },
    ],
    findings: [
      { finding: "T-1.3.1-1", task: "zoeken", affected: [affected("no-vision", "effort"), affected("cognitive", "effort")] },
      { finding: "T-4.1.2-1", task: "zoeken", blocksNl: "Zonder naam weet de bezoeker niet dat dit het zoekvenster is, en zoeken is de enige weg naar het antwoord.", affected: [affected("no-vision", "cannot")] },
      { finding: "T-1.4.3-1", task: null, affected: [affected("low-vision", "effort")] },
      {
        finding: "T-2.5.3-1",
        task: null,
        affected: [],
        unaffected: [
          { group: "limited-manipulation", sameNl: "Zegt de tekst die op de link staat, en de link gaat open." },
          { group: "limited-reach", sameNl: "Tikt op de link zoals elke andere bezoeker dat doet." },
        ],
      },
    ],
  };
}

/** What check-weigh says of a weighing that is complete. */
const DONE = { problems: [], next: null };

/** The entries of a weighing by what they are about, so a test names the finding and not its place in the list. */
const WINDOW_HEADING = 0;
const WINDOW_NAME = 1;
const LINK = 2;
const LOGO = 3;

const refused = (evaluation: Evaluation, change: (proposal: WeighingProposal) => void): string => {
  const proposal = weighingFor();
  change(proposal);
  return validateWeighing(complete(proposal, evaluation), evaluation).join("\n");
};

test("every criterion loep evaluates names the groups it is essential for, and says where that comes from", () => {
  assert.deepEqual(GROUPS.map((group) => group.id), [...GROUP_IDS]);
  for (const group of GROUPS) assert.ok(/^4\.2\.\d+$/.test(group.clause) && group.labelNl.startsWith("mensen ") && group.howNl.length > 60, group.id);
  for (const criterion of CRITERIA) {
    const groups = groupsFor(criterion.id);
    assert.ok(groups && groups.primary.length > 0 && groups.source.length > 0, `${criterion.id} has no group`);
    for (const id of [...groups.primary, ...groups.secondary]) assert.ok((GROUP_IDS as readonly string[]).includes(id), `${criterion.id}: ${id}`);
    assert.equal(new Set([...groups.primary, ...groups.secondary]).size, groups.primary.length + groups.secondary.length, `${criterion.id} names a group twice`);
  }
  // Rows of table B.2 of EN 301 549, read from the standard.
  assert.deepEqual(groupsFor("1.3.1"), { primary: ["no-vision"], secondary: ["low-vision", "cognitive"], source: "EN 301 549 V3.2.1, tabel B.2" });
  assert.deepEqual(groupsFor("2.4.6")!.secondary, ["no-hearing", "no-speech"]);
  assert.deepEqual(groupsFor("2.5.4"), { primary: ["limited-manipulation", "limited-reach"], secondary: ["no-vision", "low-vision", "cognitive"], source: "EN 301 549 V3.2.1, tabel B.2" });
  assert.deepEqual(groupsFor("4.1.3")!.primary.length, 9);
  // The table names only limited vision for 1.3.5; the Understanding document names memory and motor too.
  assert.deepEqual(groupsFor("1.3.5")!.primary, ["low-vision", "limited-manipulation", "cognitive"]);
  // Not in the table: the criteria of WCAG 2.2 alone.
  for (const id of ["2.4.11", "2.5.7", "2.5.8", "3.2.6", "3.3.7", "3.3.8"]) assert.equal(groupsFor(id)!.source, "Understanding WCAG 2.2, Benefits", id);
  assert.deepEqual(criterionGroups("4.1.2"), ["no-vision", "low-vision", "limited-manipulation"]);
  assert.equal(groupLabelNl("no-vision"), "mensen die niet zien");
  assert.equal(groupLabelNl(EVERYONE), "alle bezoekers");
});

test("the severity follows from the heaviest consequence, and a core task makes what a group can not do blocking", () => {
  const of = (consequence: Affected["consequence"], task: string | null) => severityOf({ task, affected: [affected("cognitive", "effort"), affected("no-vision", consequence)] });
  assert.deepEqual([of("cannot", "t"), of("cannot", "all"), of("cannot", null)], ["blokkerend", "blokkerend", "hoog"]);
  // A detour and more effort weigh the same at a core task and beside it: the task then only orders the work list.
  assert.deepEqual([of("detour", "t"), of("detour", null), of("effort", "t"), of("effort", null)], ["midden", "midden", "laag", "laag"]);
  // The group that is hit hardest counts, wherever it stands in the list.
  assert.equal(severityOf({ task: null, affected: [affected("low-vision", "effort"), affected("no-vision", "cannot")] }), "hoog");
  // A finding without a consequence stays a finding, on the lowest step, also at a core task.
  assert.equal(severityOf({ task: "t", affected: [] }), "laag");
});

test("a weighing names every finding once, with groups that exist and what happens to them", () => {
  const evaluation = weighCase();
  assert.equal(evaluation.defects!.length, 3, "the window is one defect under two criteria");
  assert.deepEqual(validateWeighing(complete(weighingFor(), evaluation), evaluation), []);
  assert.deepEqual(validateWeighing({ findings: [] }, evaluation), ['the weighing must be a JSON object with a list "tasks" and a list "findings"']);

  assert.match(refused(evaluation, (proposal) => proposal.findings.pop()), /finding T-2\.5\.3-1 is not weighed; every finding must be named exactly once/);
  assert.match(refused(evaluation, (proposal) => proposal.findings.push(proposal.findings[0]!)), /is already in findings\[0\]; a finding is weighed once/);
  assert.match(refused(evaluation, (proposal) => (proposal.findings[0]!.finding = "T-9.9.9-1")), /"T-9\.9\.9-1" is not a finding of this evaluation/);
  assert.match(refused(evaluation, (proposal) => (proposal.findings[0]!.task = "betalen")), /task must be the id of one of the tasks, "all" for every core task, or null/);
  assert.equal(refused(evaluation, (proposal) => (proposal.findings[0]!.task = "all")), "", "a part on every page belongs to every core task");
  assert.match(refused(evaluation, (proposal) => (proposal.findings[0]!.affected[0]!.group = "blind" as never)), /group must be one of no-vision, .* or everyone/);
  assert.match(refused(evaluation, (proposal) => (proposal.findings[0]!.affected[0]!.consequence = "none" as never)), /consequence must be one of cannot, detour, effort/);
  assert.match(refused(evaluation, (proposal) => proposal.findings[0]!.affected.push(affected("no-vision", "detour"))), /group "no-vision" is named twice/);
  assert.match(refused(evaluation, (proposal) => (proposal.findings[0]!.affected[0]!.textNl = "Ze lezen.")), /textNl is missing or shorter than 4 words/);
  // The account per group is a few sentences; the other sentences are one or two.
  assert.equal(refused(evaluation, (proposal) => (proposal.findings[0]!.affected[0]!.textNl = Array(60).fill("woord").join(" "))), "");
  assert.match(refused(evaluation, (proposal) => (proposal.findings[0]!.affected[0]!.textNl = Array(61).fill("woord").join(" "))), /textNl is longer than 60 words/);
  assert.match(refused(evaluation, (proposal) => (proposal.findings[0]!.unsureNl = Array(41).fill("woord").join(" "))), /unsureNl is longer than 40 words/);
  assert.match(refused(evaluation, (proposal) => (proposal.findings[0]!.unsureNl = "Kort.")), /unsureNl is missing or shorter than 4 words/);
});

test("a group the criterion of a finding does not name needs a reason, and everyone needs none", () => {
  const evaluation = weighCase();
  assert.match(refused(evaluation, (proposal) => proposal.findings[LINK]!.affected.push(affected("no-hearing", "effort"))), /whyGroupNl \(1\.4\.3 does not name "no-hearing"; say why it is hindered\) is missing/);
  assert.equal(refused(evaluation, (proposal) => proposal.findings[LINK]!.affected.push(affected("no-hearing", "effort", { whyGroupNl: "De link opent een video zonder ondertiteling." }))), "");
  assert.equal(refused(evaluation, (proposal) => (proposal.findings[LINK]!.affected = [affected(EVERYONE, "detour")])), "");
  assert.match(refused(evaluation, (proposal) => (proposal.findings[LINK]!.affected[0]!.whyGroupNl = "De norm noemt deze groep bij het criterium.")), /whyGroupNl is only for a group the criterion of the finding does not name/);
  // The groups are those of the finding's own criterion, not of the other findings at the same place.
  assert.match(refused(evaluation, (proposal) => proposal.findings[WINDOW_HEADING]!.affected.push(affected("limited-manipulation", "effort"))), /1\.3\.1 does not name "limited-manipulation"/);
  assert.equal(refused(evaluation, (proposal) => proposal.findings[WINDOW_NAME]!.affected.push(affected("limited-manipulation", "effort"))), "");
});

test("next to everyone a group stands only when it is hit harder", () => {
  const evaluation = weighCase();
  // What goes wrong for everyone goes wrong for each group: the same or a lighter consequence says nothing more.
  assert.match(refused(evaluation, (proposal) => proposal.findings[LINK]!.affected.push(affected(EVERYONE, "detour"))), /"low-vision" stands next to "everyone" with the same or a lighter consequence/);
  assert.match(refused(evaluation, (proposal) => (proposal.findings[LINK]!.affected = [affected(EVERYONE, "detour"), affected("low-vision", "detour")])), /"low-vision" stands next to "everyone"/);
  assert.equal(refused(evaluation, (proposal) => (proposal.findings[LINK]!.affected = [affected(EVERYONE, "effort"), affected("low-vision", "detour")])), "");
});

test("a sentence that weighs a group away is refused", () => {
  const evaluation = weighCase();
  for (const [sentence, word] of [
    ["De venstertitel is gewoon te lezen, dit hindert vrijwel niemand.", "niemand"],
    ["Wie de schaaltekst uitspreekt is een randgeval voor deze site.", "randgeval"],
    ["Het gekozen aantal per pagina horen is bijzaak.", "bijzaak"],
    ["Het contrast is lager, maar dat valt wel mee.", "valt mee"],
    ["Een telefoonnummer van meer dan twintig tekens is zeldzaam.", "zeldzaam"],
    ["Dit raakt maar een kleine groep van de bezoekers.", "kleine groep"],
    ["Weinig mensen gebruiken deze knop op de pagina.", "weinig mensen"],
    ["De meeste bezoekers merken hier helemaal niets van.", "de meeste mensen"],
    // Other forms of the same words.
    ["Dit is een zeldzame situatie op deze pagina.", "zeldzaam"],
    ["Zulke knoppen zijn bijzaken naast de tekst zelf.", "bijzaak"],
    ["Dit raakt alleen kleine groepen bezoekers van de site.", "kleine groep"],
    ["Voor de meesten is dit gewoon te lezen.", "de meeste mensen"],
    ["Het contrast valt in de praktijk best wel mee.", "valt mee"],
    ["De tekst is lichter, maar dat zal wel meevallen.", "valt mee"],
  ] as const) {
    assert.match(refused(evaluation, (proposal) => (proposal.findings[0]!.affected[0]!.textNl = sentence)), new RegExp(`textNl says "${word}": write what happens to this group`), sentence);
  }
  assert.match(refused(evaluation, (proposal) => (proposal.findings[LOGO]!.unaffected![0]!.sameNl = "Dit is een randgeval dat bijna nooit voorkomt.")), /sameNl says "randgeval"/);
  // A word the finding itself uses, quoted from it, is not the step weighing a group away.
  evaluation.criteria.find((criterion) => criterion.id === "1.3.1")!.findings[0]!.observedNl = 'Op de knop staat "Niemand thuis? Bel ons".';
  assert.equal(refused(evaluation, (proposal) => (proposal.findings[WINDOW_HEADING]!.affected[0]!.textNl = 'Ze horen de knop "Niemand thuis? Bel ons" zonder dat er een kop boven staat.')), "");
});

test("that a group can not finish a core task is said in so many words, and only then", () => {
  const evaluation = weighCase();
  // The highest step is a claim about the task: without the sentence it is refused.
  assert.match(refused(evaluation, (proposal) => delete proposal.findings[WINDOW_NAME]!.blocksNl), /blocksNl \(a group can not do this and the finding is in a step: say why that task can not be finished without this part\) is missing/);
  // Beside the tasks the group still can not use the part. That the tasks work without it is a claim too, and is said.
  const beside = (proposal: WeighingProposal): void => {
    proposal.findings[WINDOW_NAME]!.task = null;
    delete proposal.findings[WINDOW_NAME]!.blocksNl;
  };
  assert.match(refused(evaluation, beside), /withoutNl \(a group can not do this and the finding stops no step: say how the core tasks still work without this part\) is missing/);
  assert.equal(
    refused(evaluation, (proposal) => {
      beside(proposal);
      proposal.findings[WINDOW_NAME]!.withoutNl = "Zonder het zoekvenster is het antwoord ook via het menu te vinden.";
    }),
    "",
  );
  assert.match(refused(evaluation, (proposal) => (proposal.findings[WINDOW_HEADING]!.withoutNl = "Zonder de kop is het venster nog te gebruiken voor het zoeken.")), /withoutNl is only for a finding where a group can not do something \(cannot\) and that stops no step/);
  assert.match(refused(evaluation, (proposal) => (proposal.findings[WINDOW_NAME]!.task = null)), /blocksNl is only for a finding where a group can not do something \(cannot\) and that is in a step/);
  // A detour at a core task stops nobody.
  assert.match(refused(evaluation, (proposal) => (proposal.findings[WINDOW_HEADING]!.blocksNl = "Zonder kop is het venster niet te vinden voor deze bezoeker.")), /blocksNl is only for a finding where a group can not do something/);
  // The sentence is held to the same rules as the others.
  assert.match(refused(evaluation, (proposal) => (proposal.findings[WINDOW_NAME]!.blocksNl = "Dit hindert vrijwel niemand bij het zoeken.")), /blocksNl .*says "niemand"/);
  applyWeighing(evaluation, weighingFor());
  const window = evaluation.defects!.find((defect) => defect.findingIds.includes("T-4.1.2-1"))!;
  assert.equal(window.weighing!.blocksNl, "Zonder naam weet de bezoeker niet dat dit het zoekvenster is, en zoeken is de enige weg naar het antwoord.");
});

test("a quotation in a sentence has to stand in the finding: the step sees no page", () => {
  const evaluation = weighCase();
  const window = evaluation.criteria.find((criterion) => criterion.id === "4.1.2")!.findings[0]!;
  window.observedNl = 'Het venster heeft geen naam. De titel "Zoeken" is een `div`.';
  assert.equal(refused(evaluation, (proposal) => (proposal.findings[WINDOW_NAME]!.affected[0]!.textNl = 'Boven het venster staat "Zoeken", maar dat is geen naam.')), "");
  assert.match(
    refused(evaluation, (proposal) => (proposal.findings[WINDOW_NAME]!.affected[0]!.textNl = 'De schermlezer zegt alleen "dialoogvenster" en verder niets.')),
    /textNl: the quoted text "dialoogvenster" is not found literally in the input for this finding; quote only what the input says/,
  );
  // What the step read next to the finding may be quoted as well: the other finding at the same place, and the title of the page.
  evaluation.criteria.find((criterion) => criterion.id === "1.3.1")!.findings[0]!.observedNl = 'De titel "Zoek op deze site" is geen kop.';
  assert.equal(refused(evaluation, (proposal) => (proposal.findings[WINDOW_NAME]!.affected[0]!.textNl = 'Boven het venster staat "Zoek op deze site", maar dat is geen naam.')), "");
  const pageTitle = evaluation.sample.items[0]!.title;
  assert.ok(pageTitle.length > 0);
  assert.equal(refused(evaluation, (proposal) => (proposal.findings[WINDOW_NAME]!.affected[0]!.textNl = `Op de pagina "${pageTitle}" opent het venster zonder dat het een naam heeft.`)), "");
  // A finding at another place is not what the step read here.
  assert.match(refused(evaluation, (proposal) => (proposal.findings[LINK]!.affected[0]!.textNl = 'De link staat onder "Zoek op deze site" en is te licht om te lezen.')), /the quoted text "zoek op deze site" is not found literally/i);
  // An apostrophe inside a word is no quotation.
  assert.equal(refused(evaluation, (proposal) => (proposal.findings[WINDOW_NAME]!.affected[0]!.textNl = "Zo'n venster zonder naam is op alle pagina's hetzelfde.")), "");
});

test("something is said about every group the standard names for the criterion", () => {
  const evaluation = weighCase();
  const raw = (change: (proposal: WeighingProposal) => void): string => {
    const proposal = complete(weighingFor(), evaluation);
    change(proposal);
    return validateWeighing(proposal, evaluation).join("\n");
  };
  assert.equal(raw(() => {}), "");
  // A group that is left out is a fault, whether another group is hindered or none.
  assert.match(raw((proposal) => delete proposal.findings[WINDOW_NAME]!.unaffected), /\(T-4\.1\.2-1\): nothing is said about "low-vision", "limited-manipulation"; the standard names these groups for 4\.1\.2/);
  assert.match(raw((proposal) => proposal.findings[LOGO]!.unaffected!.pop()), /nothing is said about "cognitive"; the standard names this group for 2\.5\.3/);
  // Each group stands in one of the two lists, once.
  assert.match(raw((proposal) => proposal.findings[WINDOW_NAME]!.unaffected!.push({ group: "no-vision", sameNl: "Hoort de titel van het venster gewoon voorlezen." })), /group "no-vision" is under affected as well/);
  assert.match(raw((proposal) => proposal.findings[LOGO]!.unaffected!.push({ ...proposal.findings[LOGO]!.unaffected![0]! })), /unaffected\[3\]: group "limited-manipulation" is named twice/);
  // What goes wrong for everyone says something about each of them.
  assert.equal(raw((proposal) => { proposal.findings[LINK]!.affected = [affected(EVERYONE, "effort")]; delete proposal.findings[LINK]!.unaffected; }), "");
  assert.match(raw((proposal) => (proposal.findings[LINK]!.affected = [affected(EVERYONE, "effort")])), /unaffected can not stand next to "everyone"/);
  // Contrast below the limit hinders by the standard's own measure.
  assert.match(refused(evaluation, (proposal) => (proposal.findings[LINK]!.affected = [])), /affected is empty, but 1\.4\.3 sets a measured limit; name the group and what happens to it/);
});

test("every question leads to a fixed case or to none, and every criterion can end without one", () => {
  const unique = (ids: string[]): void => assert.equal(new Set(ids).size, ids.length);
  unique(FIXED_CASES.map((known) => known.id));
  unique(CASE_QUESTIONS.map((question) => question.id));
  const criteria = new Set(CRITERIA.map((criterion) => criterion.id));
  const asked = new Set<string>();
  const reached = new Set<string>();
  for (const criterion of Object.keys(FIRST_QUESTION)) {
    assert.ok(criteria.has(criterion), criterion);
    for (const question of questionsFor(criterion)) asked.add(question.id);
    for (const known of casesFor(criterion)) {
      reached.add(known.id);
      const { fixed, problems } = caseFrom(criterion, answersTo(criterion, known.id), () => true);
      assert.deepEqual([fixed?.id, problems], [known.id, []]);
      // A limit the standard measured hinders some group.
      if (MEASURED_LIMIT.has(criterion)) assert.ok(Object.keys(known.groups).length > 0, known.id);
    }
    assert.deepEqual(caseFrom(criterion, answersTo(criterion, null), () => true), { fixed: null, problems: [] });
  }
  assert.deepEqual([asked.size, reached.size], [CASE_QUESTIONS.length, FIXED_CASES.length], "no question and no case that nothing leads to");
  for (const question of CASE_QUESTIONS) {
    unique(question.answers.map((answer) => answer.id));
    for (const answer of question.answers) {
      const at = `${question.id}/${answer.id}`;
      assert.equal((answer.next === undefined) !== (answer.case === undefined), true, `${at} has a next question or a case, and not both`);
      if (answer.next !== undefined) assert.ok(CASE_QUESTIONS.some((known) => known.id === answer.next), at);
      if (typeof answer.case === "string") assert.ok(FIXED_CASES.some((known) => known.id === answer.case), at);
    }
    // Whoever finds no words to quote has to be able to answer.
    assert.equal(question.answers.at(-1)!.quote, undefined, question.id);
    assert.doesNotMatch(`${question.askNl} ${question.answers.map((answer) => answer.whenNl).join(" ")}`, /\b(?:hij|hem|zijn eigen|haar eigen)\b/, question.id);
  }
  for (const known of FIXED_CASES) for (const [group, consequence] of Object.entries(known.groups)) assert.ok(([...GROUP_IDS, EVERYONE] as string[]).includes(group) && ["cannot", "detour", "effort"].includes(consequence), known.id);
  assert.ok(!casesFor("1.4.13").some((known) => casesFor("1.4.10").includes(known)), "text that falls away when zoomed says nothing about a hint that covers the page");
});

test("the answers are held to the questions, and a claim about the finding to its own words", () => {
  const says = (quote: string): boolean => "De knop is niet te bereiken met Tab.".includes(quote);
  const wrong = (criterion: string, given: unknown): string => {
    const { fixed, problems } = caseFrom(criterion, given, says);
    return `${String(fixed?.id)}: ${problems.join("; ")}`;
  };
  assert.match(wrong("4.1.2", undefined), /^undefined: answers\[0\] is missing: answer the question "naam-rol-waarde" with one of onbruikbaar, /);
  assert.match(wrong("4.1.2", "veld"), /answers must be a list/);
  assert.match(wrong("4.1.2", [{ question: "toetsenbord", answer: "ja" }]), /here the question is "naam-rol-waarde", not "toetsenbord"/);
  assert.match(wrong("4.1.2", [{ question: "naam-rol-waarde", answer: "misschien" }]), /the answer to "naam-rol-waarde" must be one of/);
  assert.match(wrong("4.1.2", [{ question: "naam-rol-waarde", answer: "veld" }]), /^undefined: answers\[1\] is missing: answer the question "veld-voorgelezen"/);
  assert.match(wrong("4.1.2", [{ question: "naam-rol-waarde", answer: "knop" }, { question: "veld-voorgelezen", answer: "niet" }]), /^knop-zonder-naam: answers\[1\]: there is no question after "knop"/);
  const unusable = (quote?: string): string => wrong("2.1.1", [{ question: "toetsenbord", answer: "ja", ...(quote === undefined ? {} : { quote }) }]);
  assert.equal(unusable("niet te bereiken"), "niet-te-bedienen-met-toetsenbord: ");
  assert.match(unusable(), /holds only when the finding itself says so/);
  assert.match(unusable("niet"), /at least two/);
  assert.match(unusable("niet te sluiten"), /the quote "niet te sluiten" is not found literally/);
  assert.match(wrong("2.1.1", [{ question: "toetsenbord", answer: "anders", quote: "niet te bereiken" }]), /"anders" takes no quote/);
});

test("what a group still gets another way, or only misses for a moment, does not come out as something it can not do", () => {
  const evaluation = weighCase();
  /** The severity of a finding whose answers lead here, also when it is in a step of a core task. */
  const severity = (criterion: string, text: string, steps: [string, string, string?][]): string => {
    const answers = steps.map(([question, answer, quote]) => ({ question, answer, ...(quote === undefined ? {} : { quote }) }));
    const { fixed, problems } = caseFrom(criterion, answers, (quote) => text.includes(quote));
    assert.deepEqual(problems, [], text);
    return severityOf({ task: "zoeken", affected: Object.entries(fixed!.groups).map(([group, consequence]) => affected(group as Affected["group"], consequence)) });
  };
  // Each pair: the light defect, and the heavy one next to it that has to stay where it was.
  const step = "Het huidige stapje onder de beelden heeft alleen een andere kleur.";
  assert.equal(severity("1.4.1", step, [["kleur", "plek", "huidige stapje"]]), "laag");
  assert.equal(severity("1.4.1", "In welke bak iets hoort, blijkt alleen uit de kleur.", [["kleur", "informatie"], ["kleur-andere-weg", "nergens"]]), "blokkerend");
  assert.equal(severity("1.1.1", "Het logo van de gemeente heet alleen logo.", [["mist-tekst", "beeld"], ["beeld-informatie", "eigen-logo", "logo van de gemeente"]]), "laag");
  assert.equal(severity("1.1.1", "De plattegrond heeft geen tekst.", [["mist-tekst", "beeld"], ["beeld-informatie", "nergens"]]), "blokkerend");
  const label = "Het label boven de controle tegen robots is niet aan het ingesloten venster gekoppeld.";
  assert.equal(severity("1.3.1", label, [["structuur", "veld"], ["veld-voorgelezen", "ingesloten", "het ingesloten venster"]]), "laag");
  assert.equal(severity("1.3.1", "Het label is niet aan het veld gekoppeld.", [["structuur", "veld"], ["veld-voorgelezen", "niet"]]), "blokkerend");
  assert.equal(severity("4.1.2", "Een klikbaar blok zonder rol. De echte link staat ernaast.", [["naam-rol-waarde", "rol"], ["rol-ernaast", "ja", "echte link staat ernaast"]]), "laag");
  assert.equal(severity("4.1.2", "De schuif heeft geen rol.", [["naam-rol-waarde", "rol"], ["rol-ernaast", "nee"]]), "midden");
  assert.equal(severity("4.1.2", "De eerste suggestie heet 0 van 4.", [["naam-rol-waarde", "toestand"], ["toestand", "volgnummer", "0 van 4"]]), "laag");
  assert.equal(severity("4.1.2", "Het menu heet dicht terwijl het open is.", [["naam-rol-waarde", "toestand"], ["toestand", "verkeerd"]]), "midden");
  assert.equal(severity("3.3.1", "Het lege veld heet al ongeldig bij het openen.", [["foutmelding", "te-vroeg", "al ongeldig bij het openen"]]), "laag");
  assert.equal(severity("3.3.1", "Een fout veld krijgt alleen een rode rand.", [["foutmelding", "alleen-te-zien"]]), "blokkerend");
  assert.equal(severity("1.4.3", "De tekst van de knop verdwijnt bij focus.", [["contrast-van-tekst", "weg-bij-focus", "verdwijnt bij focus"]]), "midden");
  assert.equal(severity("1.4.3", "De witte tekst valt weg op de foto.", [["contrast-van-tekst", "onder-1-5"]]), "blokkerend");
  // What makes it lighter has to stand in the finding, and the case holds the agent to it.
  for (const [criterion, known] of [["1.4.1", "huidige-plek-alleen-in-kleur"], ["1.1.1", "logo-van-de-organisatie-zelf"], ["1.3.1", "zelfde-functie-ernaast"], ["3.3.1", "melding-klopt-niet-bediening-wel"], ["1.4.3", "tekst-weg-bij-focus"]] as const) {
    assert.match(caseFrom(criterion, answersTo(criterion, known), () => false).problems.join(), /is not found literally/, known);
  }
  assert.match(refused(evaluation, (proposal) => {
    const entry = proposal.findings[WINDOW_NAME]!;
    entry.answers = answersTo("4.1.2", "melding-klopt-niet-bediening-wel", evaluation.criteria.flatMap((criterion) => criterion.findings).find((finding) => finding.id === "T-4.1.2-1")!.titleNl);
  }), /"no-vision" the consequence effort, and here it is cannot/);
});

test("a weighing that contradicts the case its answers lead to is refused, and none of the cases is said with a reason", () => {
  const evaluation = weighCase();
  const name = (change: (entry: WeighingProposal["findings"][number]) => void): string => refused(evaluation, (proposal) => {
    const entry = proposal.findings[WINDOW_NAME]!;
    entry.task = null;
    delete entry.blocksNl;
    entry.answers = answersTo("4.1.2", "venster-of-frame-zonder-naam");
    entry.affected = [affected("no-vision", "detour")];
    change(entry);
  });
  assert.equal(name(() => {}), "");
  assert.match(name((entry) => (entry.affected[0]!.consequence = "effort")), /lead to the case "venster-of-frame-zonder-naam", which gives "no-vision" the consequence detour, and here it is effort/);
  assert.match(name((entry) => (entry.affected = [affected("low-vision", "effort")])), /gives "no-vision" the consequence detour, and this group is not under affected/);
  // Another group may be hindered as well, but the finding is never heavier than its case.
  assert.equal(name((entry) => entry.affected.push(affected("low-vision", "detour"))), "");
  assert.match(name((entry) => { entry.affected.push(affected("low-vision", "cannot")); entry.withoutNl = "Zonder het venster is alles nog via het menu te vinden."; }), /"low-vision" is hit harder \(cannot\) than the case "venster-of-frame-zonder-naam" allows \(detour at most\)/);
  // The questions of another criterion do not count here, the case is not for the agent to name, and leaving the answers out is none.
  assert.match(name((entry) => (entry.answers = answersTo("1.4.3", "contrast-onder-3"))), /here the question is "naam-rol-waarde", not "contrast-van-tekst"/);
  assert.match(name((entry) => ((entry as { case?: string }).case = "venster-of-frame-zonder-naam")), /leave case out; the answers lead to the case/);
  assert.match(validateWeighing({ ...weighingFor() }, evaluation).join("\n"), /\(T-4\.1\.2-1\): answers\[0\] is missing/);
  assert.match(name((entry) => { entry.answers = answersTo("4.1.2", null); entry.whyNoCaseNl = "Anders."; }), /whyNoCaseNl .* is missing or shorter than 4 words/);
  assert.match(name((entry) => (entry.whyNoCaseNl = "Geen van de gevallen beschrijft dit venster.")), /whyNoCaseNl is only for a finding whose answers lead to no fixed case/);
  // The words have to be of this finding, and not of the one next to it.
  const { titleNl, fixNl } = evaluation.criteria.flatMap((criterion) => criterion.findings).find((finding) => finding.id === "T-4.1.2-1")!;
  const cannotUse = (quote: string): string => name((entry) => { entry.answers = answersTo("4.1.2", "niet-te-bedienen-met-toetsenbord", quote); entry.affected = [affected("no-vision", "cannot"), affected("limited-manipulation", "cannot")]; entry.withoutNl = "Zonder het venster is alles nog via het menu te vinden."; });
  assert.equal(cannotUse(titleNl), "");
  assert.match(cannotUse(fixNl), /is not found literally in titleNl, observedNl or impactNl of this finding/);
  // A case without a group: the deviation hinders none, and then no group is named.
  const almost = answersTo("2.5.3", "naam-bijna-gelijk");
  assert.equal(refused(evaluation, (proposal) => { proposal.findings[LOGO]!.answers = almost; }), "");
  assert.match(refused(evaluation, (proposal) => { proposal.findings[LOGO]!.answers = almost; proposal.findings[LOGO]!.affected = [affected("cognitive", "effort")]; }), /"cognitive" is hit harder \(effort\) than the case "naam-bijna-gelijk" allows; it hinders no group/);
  // A group of the case that the standard does not name for this criterion counts, without a reason of its own.
  const heading = (groups: Affected[]): string => refused(evaluation, (proposal) => { const entry = proposal.findings[WINDOW_HEADING]!; entry.task = null; entry.answers = answersTo("1.3.1", "naam-vraagt-iets-anders"); entry.affected = groups; });
  assert.equal(heading([affected("no-vision", "detour"), affected("limited-manipulation", "detour")]), "");
  assert.match(heading([affected("no-vision", "detour")]), /gives "limited-manipulation" the consequence detour, and this group is not under affected/);
});

test("the core tasks name steps with parts, and every page and document stands in a step or aside", () => {
  const evaluation = weighCase();
  const tasks = weighingFor().tasks;
  const wrong = (change: (core: CoreTasks) => void): string => {
    const core = coreTasksWith(tasks, evaluation);
    change(core);
    return validateCoreTasks(core, evaluation).join("\n");
  };
  assert.equal(wrong(() => {}), "");
  assert.match(validateCoreTasks({ tasks: [] }, evaluation).join("\n"), /must be a JSON object with the lists/);
  assert.match(wrong((core) => (core.tasks = [])), /tasks must name 1 to 8 core tasks/);
  assert.match(wrong((core) => (core.tasks[1]!.id = "zoeken")), /id "zoeken" is used twice/);
  assert.match(wrong((core) => (core.tasks[0]!.id = "Iets Zoeken")), /tasks\[0\]: id must be a short name/);
  assert.match(wrong((core) => (core.tasks[0]!.id = "all")), /id "all" is the name for every core task together/);
  assert.match(wrong((core) => (core.tasks[0]!.steps = [])), /tasks\[0\]: steps must be a list of 1 to 6 steps/);
  assert.match(wrong((core) => (core.tasks[0]!.steps[0]!.partsNl = [])), /tasks\[0\]\.steps\[0\]\.partsNl is empty/);
  assert.match(wrong((core) => (core.tasks[0]!.steps[0]!.pages = ["P99"])), /"P99" is not a page or document of this run/);
  // A page nobody thought of is a fault; set aside with a reason it is none.
  const without = (core: CoreTasks): void => core.tasks.forEach((task) => (task.steps[0]!.pages = task.steps[0]!.pages.filter((page) => page !== "P02")));
  assert.match(wrong(without), /P02: in no step and not under outside/);
  assert.equal(wrong((core) => { without(core); core.outside = [{ pages: ["P02"], whyNl: "Voor geen taak nodig." }]; }), "");
  assert.match(wrong((core) => { without(core); core.outside = [{ pages: ["P02"], whyNl: "" }]; }), /outside\[0\]: whyNl must say why/);
  assert.match(wrong((core) => (core.outside = [{ pages: ["P02"], whyNl: "Voor geen taak nodig." }])), /P02 is in a step as well/);
});

test("the core task of a finding follows from where it is in each step on its pages", () => {
  const evaluation = weighCase();
  const core = coreTasksWith(weighingFor().tasks, evaluation);
  core.tasks[1]!.steps[0]!.pages = ["P02"];
  const one = (steps: unknown, more: Record<string, unknown> = {}): { problems: string; task: unknown } => {
    const { problems, findings } = resolveSteps([{ finding: "T-1.4.3-1", steps, ...more }], evaluation, core);
    return { problems: problems.join("\n"), task: (findings[0] as { task?: unknown }).task };
  };
  const part = "het onderdeel";
  assert.deepEqual(one({ all: "ernaast", "zoeken/stap": "deel" }, { part }), { problems: "", task: "zoeken" });
  assert.deepEqual(one({ all: "ernaast", "zoeken/stap": "onderweg" }), { problems: "", task: "zoeken" });
  assert.deepEqual(one({ all: "deel" }, { part: "het hoofdmenu" }), { problems: "", task: "all" });
  // One piece of a part stops nobody, no more than something beside it.
  assert.deepEqual(one({ all: "ernaast", "zoeken/stap": "stuk" }), { problems: "", task: null });
  assert.deepEqual(one({ all: "ernaast", "zoeken/stap": "ernaast" }), { problems: "", task: null });
  // No step is passed over: not one before the step that counts, and none when no step counts.
  assert.match(one({ "zoeken/stap": "deel" }, { part }).problems, /steps must say of "all" where the finding is: one of deel, onderweg, stuk, ernaast/);
  assert.match(one({ all: "ernaast" }).problems, /steps must say of "zoeken\/stap"/);
  assert.match(one({ all: "ernaast", "zoeken/stap": "misschien" }).problems, /steps must say of "zoeken\/stap"/);
  assert.match(one(undefined).problems, /steps must say of "all"/);
  // A part of one's own, a step on another page and a step or task the agent picks itself are refused.
  assert.match(one({ all: "ernaast", "zoeken/stap": "deel" }, { part: "de voet" }).problems, /part must be, word for word, one of "het onderdeel"/);
  assert.match(one({ all: "ernaast", "zoeken/stap": "deel" }).problems, /part must be, word for word/);
  assert.match(one({ all: "ernaast", "zoeken/stap": "stuk" }, { part }).problems, /part is only for a finding whose first step that counts says deel/);
  assert.match(one({ all: "ernaast", "zoeken/stap": "ernaast", "afspraak/stap": "deel" }).problems, /steps names afspraak\/stap; on the pages of this finding are all, zoeken\/stap/);
  for (const name of ["task", "step"]) assert.match(one({ all: "ernaast", "zoeken/stap": "ernaast" }, { [name]: "zoeken" }).problems, new RegExp(`${name} is not asked for`));
  // The judge may name more pages than the places it points at.
  evaluation.criteria.find((criterion) => criterion.id === "1.4.3")!.findings[0]!.pagesAffected = "gemeten op P01, ook op P02";
  assert.deepEqual(one({ all: "ernaast", "zoeken/stap": "stuk", "afspraak/stap": "deel" }, { part }), { problems: "", task: "afspraak" });
  core.everywhereNl = [];
  assert.match(one({ all: "deel" }, { part }).problems, /"all" has no parts, so the finding can not be in one/);
});

test("a part holds only the steps its findings are asked about", () => {
  const evaluation = weighCase();
  const core = coreTasksWith(weighingFor().tasks, evaluation);
  core.tasks[1]!.steps[0]!.pages = ["P99"];
  const { coreTasks } = partInput(evaluation, core, 0) as { coreTasks: { tasks: { id: string; steps: unknown[] }[] } };
  assert.deepEqual(coreTasks.tasks.map((task) => [task.id, task.steps]), [["zoeken", [{ id: "stap", nameNl: core.tasks[0]!.nameNl, partsNl: ["het onderdeel"] }]], [core.tasks[1]!.id, []]]);
});

test("the core tasks are recorded once, before any finding is given, and stay when the findings change", async () => {
  const dir = tempDir("weigh-core-tasks-");
  writeFileSync(join(dir, "evaluation.json"), paragraphs(8));
  await weigh(dir);
  const given = (): string[] => readdirSync(join(dir, "tasks", "weeg")).filter((name) => name !== "taak.md" && name !== "verdeling.json").sort();
  assert.deepEqual(given(), ["kerntaken.json"]);
  assert.ok(!readFileSync(join(dir, "tasks", "weeg", "kerntaken.json"), "utf8").includes("T-1.4.3"), "no finding pulls a task towards it");
  const answer = join(dir, "verdicts", "weging", "kerntaken.json");
  const asked = await checkWeigh(dir);
  assert.deepEqual([asked.problems, asked.next!.number, asked.next!.output], [[], 0, answer]);
  writeFileSync(answer, JSON.stringify({ tasks: [], outside: [], everywhereNl: [] }));
  assert.match((await checkWeigh(dir)).problems[0]!, /kerntaken\.json tasks must name 1 to 8 core tasks/);
  assert.deepEqual(given(), ["kerntaken.json"]);
  assert.deepEqual(await weighAsAgent(dir, weighingOf(8)), DONE);
  assert.equal((await weigh(dir)).weighing, "applied");
  const recorded = readFileSync(join(dir, "verdicts", "kerntaken.json"), "utf8");
  // What the agent wrote is no longer looked at: the record is what counts.
  writeFileSync(answer, "weg");
  assert.deepEqual(await checkWeigh(dir), DONE);

  // Other findings: the parts start again, with the tasks of before.
  writeFileSync(join(dir, "evaluation.json"), paragraphs(7));
  await weigh(dir);
  assert.deepEqual(given(), ["deel-01.json"]);
  const first = JSON.parse(readFileSync(join(dir, "tasks", "weeg", "deel-01.json"), "utf8"));
  assert.deepEqual(first.coreTasks.tasks, (JSON.parse(recorded) as CoreTasks).tasks.map(({ id, nameNl, steps }) => ({ id, nameNl, steps: steps.map(({ id, nameNl, partsNl }) => ({ id, nameNl, partsNl })) })));
  assert.deepEqual(first.places[0].findings[0].steps, ["all", "lezen/stap"]);
  assert.equal(first.places[0].findings[0].firstQuestion, first.questions[0].id);
  assert.deepEqual(first.cases, casesFor(first.places[0].findings[0].criterion.id));
  assert.deepEqual(await weighAsAgent(dir, weighingOf(7)), DONE);
  assert.equal((await weigh(dir)).weighing, "applied");
  assert.equal(readFileSync(join(dir, "verdicts", "kerntaken.json"), "utf8"), recorded);

  // Other core tasks: the weighing was made with the ones before.
  const changed = JSON.parse(recorded) as CoreTasks;
  changed.tasks[0]!.nameNl = "Iets anders";
  writeFileSync(join(dir, "verdicts", "kerntaken.json"), JSON.stringify(changed));
  assert.match((await checkWeigh(dir)).problems[0]!, /kerntaken\.json is not the one the parts were given with; run "weigh"/);
  assert.deepEqual(await weighAsAgent(dir, weighingOf(7)).then((check) => check.problems.length), 1);
  assert.equal((await weigh(dir)).weighing, "not-run");
  // Taken away, they are asked for again.
  rmSync(join(dir, "verdicts", "kerntaken.json"));
  await weigh(dir);
  assert.deepEqual(given(), ["kerntaken.json"]);
});

test("the examples in the task pass the check it describes", () => {
  const text = readFileSync(new URL("../../templates/weeg.md", import.meta.url), "utf8").replaceAll("{{onTheWay}}", ON_THE_WAY);
  const [core, answer] = [...text.matchAll(/^```json\n([\s\S]*?)^```/gm)].map((found) => JSON.parse(found[1]!)) as [CoreTasks, { findings: Record<string, unknown>[] }];
  const evaluation = evaluationWith({ "1.4.10": [{ where: "a" }], "4.1.2": [{ where: "b" }], "2.1.1": [{ where: "c" }], "2.5.3": [{ where: "d" }] });
  // What the example quotes stands in the findings it is about.
  for (const entry of answer.findings) {
    const finding = evaluation.criteria.flatMap((criterion) => criterion.findings).find(({ criterion }) => String(entry["finding"]).includes(`-${criterion}-`))!;
    finding.observedNl += ` ${(entry["answers"] as { quote?: string }[]).map(({ quote }) => quote ?? "").join(" ")}`;
  }
  const findings = answer.findings.map((entry) => {
    const criterion = /-(\d+\.\d+\.\d+)-/.exec(String(entry["finding"]))![1]!;
    // The page of the finding is that of the last step the example answers for.
    const last = Object.keys(entry["steps"] as object).at(-1);
    const page = core.tasks.flatMap((task) => task.steps.map((step) => ({ ref: `${task.id}/${step.id}`, page: step.pages[0]! }))).find((step) => step.ref === last)!.page;
    const finding = evaluation.criteria.flatMap((known) => known.findings).find((known) => known.criterion === criterion)!;
    finding.locations.forEach((location) => (location.page = page));
    finding.pagesAffected = page;
    return { ...entry, finding: `T-${criterion}-1` };
  });
  const resolved = resolveSteps(findings, evaluation, core);
  assert.deepEqual(resolved.problems, []);
  assert.deepEqual(validateWeighing({ tasks: core.tasks, findings: resolved.findings }, evaluation), []);
});

test("a weighing sets the severity of each finding, a defect takes the heaviest, and it can be taken back", () => {
  const evaluation = weighCase();
  const before = canonicalJson(evaluation);
  const input = canonicalJson(weighingInput(evaluation));
  assert.ok(!input.includes('"severity"'), "the step does not read the severity the judges gave");
  assert.deepEqual(applyWeighing(evaluation, weighingFor()), { raised: 1, lowered: 1, same: 2, noEffect: 1, unsure: 0 });

  const finding = (id: string): ReportFinding => evaluation.criteria.flatMap((criterion) => criterion.findings).find((entry) => entry.id === id)!;
  // Each finding is weighed on what it describes: the missing heading costs effort, the missing name stops a group at a core task.
  assert.deepEqual([finding("T-1.3.1-1").severity, finding("T-1.3.1-1").judgedSeverity, finding("T-4.1.2-1").severity, finding("T-4.1.2-1").judgedSeverity], ["laag", "laag", "blokkerend", "midden"]);
  assert.deepEqual([finding("T-1.4.3-1").severity, finding("T-1.4.3-1").judgedSeverity], ["laag", "midden"]);
  assert.deepEqual([finding("T-2.5.3-1").severity, finding("T-2.5.3-1").weighing!.affected, finding("T-2.5.3-1").weighing!.unaffected!.length], ["laag", [], 2]);

  // The defect: the highest severity among its findings, the task of the finding that gives it, and per group the worst that happens.
  const window = evaluation.defects!.find((defect) => defect.findingIds.includes("T-1.3.1-1"))!;
  assert.deepEqual([window.severity, window.judgedSeverity, window.weighing!.task], ["blokkerend", "midden", "zoeken"]);
  assert.deepEqual(window.weighing!.affected.map((entry) => [entry.group, entry.consequence]), [["no-vision", "cannot"], ["cognitive", "effort"]]);
  const logo = evaluation.defects!.find((defect) => defect.findingIds.includes("T-2.5.3-1"))!;
  assert.deepEqual([logo.severity, logo.weighing], ["laag", { task: null, affected: [] }]);

  // The input is the same after weighing, so the stamp of a weighing keeps counting.
  assert.equal(canonicalJson(weighingInput(evaluation)), input);
  // Weighing twice starts from the judges again, not from the first weighing.
  applyWeighing(evaluation, weighingFor());
  assert.deepEqual([finding("T-4.1.2-1").severity, finding("T-4.1.2-1").judgedSeverity, window.judgedSeverity], ["blokkerend", "midden", "midden"]);

  clearWeighing(evaluation);
  assert.deepEqual(evaluation.weighing, { status: "not-run" });
  delete evaluation.weighing;
  assert.equal(canonicalJson(evaluation), before, "taken back, the evaluation is what it was");
});

test("the step writes its task, applies a weighing that was checked, and drops it when the findings change", async () => {
  const dir = tempDir("weigh-");
  const path = join(dir, "evaluation.json");
  const evaluation = weighCase();
  writeFileSync(path, canonicalJson(evaluation));

  const first = await weigh(dir);
  assert.deepEqual({ findings: first.findings, weighing: first.weighing }, { findings: 4, weighing: "not-run" });
  const written = await readJson<Evaluation>(path);
  assert.deepEqual(written.weighing, { status: "not-run" });
  assert.equal(canonicalJson(written.criteria), canonicalJson(JSON.parse(canonicalJson(evaluation)).criteria), "the findings are untouched");
  // The core tasks first; then the findings about one place stand together in the input.
  answerParts(dir, weighingFor());
  await checkWeigh(dir);
  assert.ok(existsSync(join(dir, "tasks", "weeg", "deel-01.json")));
  const places = weighingParts(written).flatMap((part) => part.input["places"] as { findings: { finding: string }[] }[]);
  // The main finding of the defect first: 4.1.2 comes before 1.3.1 in the fixed order of causes.
  assert.deepEqual(places.map((place) => place.findings.map((entry) => entry.finding)).sort(), [["T-1.4.3-1"], ["T-2.5.3-1"], ["T-4.1.2-1", "T-1.3.1-1"]]);

  // A weighing that breaks the rules is not stamped and therefore not applied.
  mkdirSync(join(dir, "verdicts"), { recursive: true });
  const wrong = weighingFor();
  wrong.findings[0]!.affected[0]!.textNl = "Dit hindert vrijwel niemand op deze site.";
  assert.equal((await weighAsAgent(dir, wrong)).problems.length, 1);
  assert.equal((await weigh(dir)).weighing, "not-run");

  assert.deepEqual(await weighAsAgent(dir, weighingFor()), DONE);
  const second = await weigh(dir);
  assert.deepEqual({ weighing: second.weighing, raised: second.raised, lowered: second.lowered, same: second.same, noEffect: second.noEffect }, { weighing: "applied", raised: 1, lowered: 1, same: 2, noEffect: 1 });
  const applied = await readJson<Evaluation>(path);
  assert.equal(applied.weighing!.status, "applied");
  assert.deepEqual(applied.weighing!.tasks, [
    { id: "zoeken", nameNl: "Iets opzoeken" },
    { id: "afspraak", nameNl: "Een afspraak maken" },
  ]);
  // The outcome per criterion and the findings are what they were, apart from the severity and what the step recorded.
  const bare = (value: Evaluation): string => canonicalJson(value.criteria.map((criterion) => ({ ...criterion, findings: criterion.findings.map(({ severity: _severity, judgedSeverity: _judged, weighing: _weighing, ...rest }) => rest) })));
  assert.equal(bare(applied), bare(written));

  // Checked and applied again on the weighed evaluation: the same answer.
  assert.deepEqual(await checkWeigh(dir), DONE);
  assert.equal((await weigh(dir)).weighing, "applied");
  // Grouping again starts from what the judges gave, finds the same defects, and the weighing still counts.
  await merge(dir);
  assert.deepEqual(await checkMerge(dir).catch((error: Error) => [error.message]), ["cannot read verdicts/samenvoeg.json: ENOENT: no such file or directory, open '" + join(dir, "verdicts", "samenvoeg.json") + "'"]);
  const regrouped = await readJson<Evaluation>(path);
  assert.equal(regrouped.weighing!.status, "applied");
  assert.equal(canonicalJson(regrouped.defects), canonicalJson(applied.defects));

  // Other findings: the weighing was made for something else and no longer counts.
  const changed = weighCase();
  changed.criteria.find((criterion) => criterion.id === "1.4.3")!.findings[0]!.observedNl = "De link in de voet is lichter dan gemeten.";
  writeFileSync(path, canonicalJson(changed));
  const third = await weigh(dir);
  assert.equal(third.weighing, "stale");
  const dropped = await readJson<Evaluation>(path);
  assert.deepEqual(dropped.weighing, { status: "stale", reason: "findings" });
  assert.match(weighingLineNl(third), /^De weging is gemaakt voor andere bevindingen dan deze\. Ze is niet toegepast: de ernst is die van de beoordelaars\. Weeg opnieuw; de opdracht staat in /);
  assert.ok(dropped.defects!.every((defect) => defect.weighing === undefined && defect.judgedSeverity === undefined));
  assert.ok(dropped.criteria.every((criterion) => criterion.findings.every((entry) => entry.weighing === undefined && entry.judgedSeverity === undefined)));
});

test("an evaluation from before the grouping is not weighed: the step reads the findings under their defect", async () => {
  const dir = tempDir("weigh-old-");
  const evaluation = weighCase();
  delete evaluation.defects;
  writeFileSync(join(dir, "evaluation.json"), canonicalJson(evaluation));
  await assert.rejects(weigh(dir), /the evaluation has no defects yet; run "evaluate" on this run first/);
});

test("grouping again with other defects leaves the weighing behind, and the command says so", async () => {
  const dir = tempDir("weigh-merge-");
  const path = join(dir, "evaluation.json");
  writeFileSync(path, canonicalJson(weighCase()));
  await weigh(dir);
  mkdirSync(join(dir, "verdicts"), { recursive: true });
  assert.deepEqual(await weighAsAgent(dir, weighingFor()), DONE);
  assert.equal((await weigh(dir)).weighing, "applied");
  // The same findings grouped the same way: the weighing still counts, and `merge` reports it.
  assert.equal((await merge(dir)).weighed!.weighing, "applied");
  // One finding moves to another place, so the defects differ: the weighing was made for other input.
  const moved = await readJson<Evaluation>(path);
  moved.criteria.find((criterion) => criterion.id === "1.3.1")!.findings[0]!.locations[0]!.where = "#page > main > h2";
  writeFileSync(path, canonicalJson(moved));
  const regrouped = await merge(dir);
  assert.equal(regrouped.weighed!.weighing, "stale");
  const after = await readJson<Evaluation>(path);
  assert.deepEqual(after.weighing, { status: "stale", reason: "findings" });
  assert.ok(after.criteria.every((criterion) => criterion.findings.every((entry) => entry.weighing === undefined && entry.judgedSeverity === undefined)));
});

test("findings that stop a group together are named with their task, and only when none of them does alone", () => {
  // Two findings on the way to one task that each give people with low vision a detour.
  const evaluation = evaluationWith({
    "1.4.10": [{ where: "#page > header > a.login", severity: "midden" }],
    "1.4.3": [{ where: "#page > main > button", severity: "midden" }],
    "4.1.2": [{ where: "#modalSearch > header > div", severity: "midden" }],
  });
  const STOPS = "Na de omweg naar de inlogpagina vinden ze de lichte knop Verder niet terug, en zonder die knop is er geen afspraak.";
  const proposal = (): WeighingProposal => ({
    tasks: [
      { id: "afspraak", nameNl: "Een afspraak maken" },
      { id: "zoeken", nameNl: "Iets opzoeken" },
    ],
    findings: [
      { finding: "T-1.4.10-1", task: "afspraak", affected: [affected("low-vision", "detour")] },
      { finding: "T-1.4.3-1", task: "all", affected: [affected("low-vision", "detour")] },
      { finding: "T-4.1.2-1", task: "zoeken", blocksNl: "Zonder naam weet de bezoeker niet dat dit het zoekvenster is, en zoeken is de enige weg naar het antwoord.", affected: [affected("no-vision", "cannot"), affected("low-vision", "effort")] },
    ],
    together: [{ task: "afspraak", group: "low-vision", findings: ["T-1.4.10-1", "T-1.4.3-1"], stopsNl: STOPS }],
  });
  const problems = (change: (value: WeighingProposal) => void): string => {
    const value = proposal();
    change(value);
    return validateWeighing(complete(value, evaluation), evaluation).join("\n");
  };
  assert.equal(problems(() => {}), "");
  // Without the list, and with an empty one, nothing is claimed.
  assert.equal(problems((value) => delete value.together), "");
  assert.equal(problems((value) => (value.together = [])), "");
  assert.match(problems((value) => (value.together![0]!.findings = ["T-1.4.10-1"])), /together\[0\]: findings must name at least two different findings/);
  assert.match(problems((value) => (value.together![0]!.findings = ["T-1.4.10-1", "T-1.4.10-1"])), /at least two different findings/);
  assert.match(problems((value) => value.together![0]!.findings.push("T-9.9.9-1")), /"T-9\.9\.9-1" is not a finding weighed here/);
  // A finding of another task is not on the way to this one.
  assert.match(problems((value) => value.together![0]!.findings.push("T-4.1.2-1")), /T-4\.1\.2-1 does not have task "afspraak" or "all"/);
  // The group has to be hindered by each finding, with a detour or more effort.
  assert.match(problems((value) => (value.together![0]!.group = "cognitive")), /T-1\.4\.10-1 does not give "cognitive" a detour or more effort/);
  // A group one finding stops already is in the report with that finding.
  assert.match(problems((value) => (value.together = [{ task: "zoeken", group: "no-vision", findings: ["T-4.1.2-1", "T-1.4.3-1"], stopsNl: STOPS }])), /T-4\.1\.2-1 already stops "no-vision" at this task by itself/);
  assert.match(problems((value) => (value.together![0]!.task = "betalen")), /needs task \(the id of one of the tasks, or "all"\), group and a list findings/);
  assert.match(problems((value) => value.together!.push({ ...value.together![0]! })), /task "afspraak" and group "low-vision" are named twice/);
  // The reason is a sentence like the others: present, and without a word that weighs the group away.
  assert.match(problems((value) => (value.together![0]!.stopsNl = "Kort.")), /stopsNl .* is missing or shorter than 4 words/);
  assert.match(problems((value) => (value.together![0]!.stopsNl = "Dit hindert vrijwel niemand bij het maken van een afspraak.")), /stopsNl .*says "niemand"/);
  // It changes no severity: both findings stay what the table gives.
  applyWeighing(evaluation, proposal());
  assert.deepEqual(evaluation.criteria.flatMap((criterion) => criterion.findings).map((finding) => finding.severity).sort(), ["blokkerend", "midden", "midden"]);
});

test("a defect stands with the core task of a finding that gives it its severity", () => {
  // Two findings at one place, both a detour: the main one beside the tasks, the other at a task.
  const evaluation = evaluationWith({
    "1.3.1": [{ where: "#modalSearch > header > div", severity: "laag" }],
    "4.1.2": [{ where: "#modalSearch > header > div", severity: "midden" }],
  });
  applyWeighing(evaluation, {
    tasks: [{ id: "zoeken", nameNl: "Iets opzoeken" }],
    findings: [
      { finding: "T-4.1.2-1", task: null, affected: [affected("no-vision", "detour")] },
      { finding: "T-1.3.1-1", task: "zoeken", affected: [affected("no-vision", "detour")] },
    ],
  });
  const [defect] = evaluation.defects!;
  assert.deepEqual([defect!.mainFindingId, defect!.severity, defect!.weighing!.task], ["T-4.1.2-1", "midden", "zoeken"]);
});

test("a weighing that is not applied says why, and a run that was moved keeps its weighing", async () => {
  const dir = tempDir("weigh-why-");
  const path = join(dir, "evaluation.json");
  writeFileSync(path, canonicalJson(weighCase()));
  await weigh(dir);
  mkdirSync(join(dir, "verdicts"), { recursive: true });
  const proposal = join(dir, "verdicts", "weging.json");
  assert.deepEqual(await weighAsAgent(dir, weighingFor()), DONE);
  assert.equal((await weigh(dir)).weighing, "applied");
  // A person changed the whole by hand: it has to go through the check again.
  writeFileSync(proposal, JSON.stringify(weighingFor(), null, 1));
  const unchecked = await weigh(dir);
  assert.deepEqual([unchecked.weighing, unchecked.reason], ["stale", "unchecked"]);
  assert.match(weighingLineNl(unchecked), /^Er staat een weging die check-weigh niet heeft goedgekeurd, of die daarna is gewijzigd\. Ze is niet toegepast: de ernst is die van de beoordelaars\. Draai check-weigh$/);
  assert.deepEqual(await checkWeigh(dir), DONE);
  assert.equal((await weigh(dir)).weighing, "applied");
  // Changed after the check: the stamp is for another answer.
  const changed = weighingFor();
  changed.findings[0]!.affected[0]!.textNl = "Ze lezen de pagina met de schermlezer. Het venster heeft geen kop.";
  writeFileSync(proposal, JSON.stringify(changed));
  assert.equal((await weigh(dir)).reason, "unchecked");
  assert.deepEqual(await checkWeigh(dir), DONE);
  assert.equal((await weigh(dir)).weighing, "applied");
  // The run copied to another place: the task names other paths, and is the same task.
  const moved = tempDir("weigh-moved-");
  cpSync(dir, moved, { recursive: true });
  assert.notEqual(readFileSync(join(moved, "tasks", "weeg", "taak.md"), "utf8"), "");
  const there = await weigh(moved);
  assert.equal(there.weighing, "applied");
  assert.ok(readFileSync(join(moved, "tasks", "weeg", "taak.md"), "utf8").includes(moved), "the task was written again for the new place");
  // Another installation wrote the task, and check-weigh stamped that text: the same task.
  const task = join(moved, "tasks", "weeg", "taak.md");
  const elsewhere = readFileSync(task, "utf8").replace(/node \S+?[\\/]src[\\/]cli\.ts/, "node /opt/other install/loep/toolbox/src/cli.ts");
  assert.match(elsewhere, /node \/opt\/other install\/loep\/toolbox\/src\/cli\.ts audit check-weigh/);
  writeFileSync(task, elsewhere);
  assert.deepEqual(await checkWeigh(moved), DONE);
  assert.equal((await weigh(moved)).weighing, "applied", "a task from another installation still counts");
  // Another task text: the weighing was made with other instructions.
  const stamp = join(moved, "verdicts", "weging.stamp.json");
  writeFileSync(stamp, JSON.stringify({ ...JSON.parse(readFileSync(stamp, "utf8")), promptSha256: "0".repeat(64) }));
  const other = await weigh(moved);
  assert.deepEqual([other.weighing, other.reason], ["stale", "task"]);
  assert.match(weighingLineNl(other), /^De weging is gemaakt met een andere versie van de opdracht\. /);
});

const paragraphs = (count: number): string => canonicalJson(evaluationWith({ "1.4.3": Array.from({ length: count }, (_, index) => ({ where: `#page > main > p:nth-child(${index + 1}) > a` })) }));
const weighingOf = (count: number): WeighingProposal => ({ tasks: [{ id: "lezen", nameNl: "Iets lezen" }], findings: Array.from({ length: count }, (_, index) => ({ finding: `T-1.4.3-${index + 1}`, task: null, affected: [affected("low-vision", "effort")] })) });

test("the findings come in parts, and a next part only when the ones before it pass", async () => {
  const dir = tempDir("weigh-parts-");
  writeFileSync(join(dir, "evaluation.json"), paragraphs(25));
  await weigh(dir);
  const given = (): string[] => readdirSync(join(dir, "tasks", "weeg")).filter((name) => name.startsWith("deel-"));
  const parts = join(dir, "verdicts", "weging");
  answerParts(dir, weighingOf(25));
  await checkWeigh(dir);
  assert.deepEqual(given(), ["deel-01.json"]);
  // The task folder holds nothing that shows all findings at once, or an agent reads them all and thinks about all of them.
  for (const name of readdirSync(join(dir, "tasks", "weeg"))) assert.ok(!readFileSync(join(dir, "tasks", "weeg", name), "utf8").includes("nth-child(25)"), name);
  // Nothing written yet is no fault: the check says which part is next, also to who leads the run.
  assert.deepEqual(await checkWeigh(dir), { problems: [], next: { input: join(dir, "tasks", "weeg", "deel-01.json"), output: join(parts, "deel-01.json"), number: 1, of: 9, handOver: false } });
  assert.deepEqual(given(), ["deel-01.json"]);

  answerParts(dir, weighingOf(25));
  assert.deepEqual(await checkWeigh(dir), { problems: [], next: { input: join(dir, "tasks", "weeg", "deel-02.json"), output: join(parts, "deel-02.json"), number: 2, of: 9, handOver: false } });
  assert.deepEqual(given(), ["deel-01.json", "deel-02.json"]);
  assert.ok(!existsSync(join(dir, "verdicts", "weging.json")), "half a weighing is no weighing");

  // The agent stops here. Another "weigh" leaves its part, and the next agent goes on from there.
  assert.equal((await weigh(dir)).partsDone, 1);
  assert.deepEqual([given(), readdirSync(parts)], [["deel-01.json", "deel-02.json"], ["deel-01.json", "kerntaken.json"]]);
  assert.deepEqual(await weighAsAgent(dir, weighingOf(25)), DONE);
  assert.deepEqual({ ...(await weigh(dir)), task: "" }.weighing, "applied");
  assert.equal((await readJson<WeighingProposal>(join(dir, "verdicts", "weging.json"))).findings.length, 25);

  // An answer that went missing in the middle is a fault.
  const third = readFileSync(join(parts, "deel-03.json"), "utf8");
  rmSync(join(parts, "deel-03.json"));
  assert.match((await checkWeigh(dir)).problems.join("\n"), /^verdicts[\\/]weging[\\/]deel-03\.json is not there; weigh the findings of tasks[\\/]weeg[\\/]deel-03\.json/);
  writeFileSync(join(parts, "deel-03.json"), third);

  // A fault is named in the part that holds it, and what stood before does not count until it is repaired.
  const second = join(parts, "deel-02.json");
  const good = readFileSync(second, "utf8");
  const broken = JSON.parse(good) as WeighingProposal;
  broken.findings[1]!.affected[0]!.textNl = "Dit hindert vrijwel niemand op deze site.";
  writeFileSync(second, JSON.stringify(broken));
  const { problems } = await checkWeigh(dir);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /^verdicts[\\/]weging[\\/]deel-02\.json findings\[1\] \(T-1\.4\.3-\d+\)/);
  assert.equal((await weigh(dir)).reason, "unchecked");
  for (const [text, fault] of [
    ['{ "findings": [', /^cannot read verdicts[\\/]weging[\\/]deel-02\.json/],
    [JSON.stringify({ ...JSON.parse(good), extra: [] }), /deel-02\.json has "extra"/],
    [JSON.stringify({ ...JSON.parse(good), tasks: [{ id: "meer", nameNl: "Meer" }] }), /deel-02\.json: the core tasks are recorded in verdicts[\\/]kerntaken\.json/],
    [JSON.stringify({ ...JSON.parse(good), together: [{}] }), /deel-02\.json: together belongs in the last part/],
    [readFileSync(join(parts, "deel-01.json"), "utf8"), /deel-02\.json: "T-1\.4\.3-\d+" is not a finding of tasks[\\/]weeg[\\/]deel-02\.json/],
  ] as const) {
    writeFileSync(second, text);
    assert.match((await checkWeigh(dir)).problems.join("\n"), fault);
  }
  writeFileSync(second, good);
  assert.deepEqual(await checkWeigh(dir), DONE);
  assert.equal((await weigh(dir)).weighing, "applied");
});

test("after a number of parts a new agent goes on, and the last one gets what the others left on the way to each task", async () => {
  const dir = tempDir("weigh-hand-over-");
  const count = PART_MAX * PARTS_PER_AGENT + 1;
  writeFileSync(join(dir, "evaluation.json"), paragraphs(count));
  await weigh(dir);
  const proposal = weighingOf(count);
  proposal.tasks.push({ id: "zoeken", nameNl: "Iets zoeken" });
  const at = (index: number): Weighing => proposal.findings[index]!;
  const [first, second, third, fourth] = [at(0), at(1), at(2), at(3)] as const;
  first.task = "lezen";
  second.task = "all";
  second.affected = [affected("low-vision", "detour")];
  third.task = "zoeken";
  third.blocksNl = "Zonder dit onderdeel is er op de site niets te vinden.";
  third.affected = [affected("low-vision", "cannot")];
  fourth.task = null;
  answerParts(dir, proposal);
  await checkWeigh(dir);
  let steps = 0;
  let check: WeighCheck;
  do {
    answerParts(dir, proposal);
    check = await checkWeigh(dir);
    assert.deepEqual(check.problems, []);
    steps++;
    assert.equal(check.next?.handOver, steps === PARTS_PER_AGENT, `after part ${steps}`);
  } while (!check.next!.handOver);
  assert.ok(!existsSync(check.next!.input), "the next part is not there for the agent that has to stop");
  assert.equal((await weigh(dir)).partsDone, PARTS_PER_AGENT);
  // Without a log of any agent nobody can see a new one start: the stop is asked for once, and the weighing goes on.
  assert.deepEqual(await checkWeigh(dir), { problems: [], next: { ...check.next!, handOver: false } });
  const last = JSON.parse(readFileSync(check.next!.input, "utf8"));
  assert.equal(last.part, last.of);
  assert.deepEqual(last.soFar.hindrances, [{ task: "lezen", group: "low-vision", findings: { "T-1.4.3-1": "effort", "T-1.4.3-2": "detour" } }], "not the group that one finding stops at the other task, nor a finding no task needs");
  assert.deepEqual(Object.keys(last.soFar.titles), ["T-1.4.3-1", "T-1.4.3-2"]);
  assert.equal(JSON.parse(readFileSync(join(dir, "tasks", "weeg", "deel-02.json"), "utf8")).soFar, undefined);
  assert.deepEqual(await weighAsAgent(dir, proposal), DONE);
});

test("an agent that goes on after it was told to stop gets no part until a new agent has started", async () => {
  const dir = tempDir("weigh-stop-");
  const proposal = weighingOf(PART_MAX * PARTS_PER_AGENT * 2 + 1);
  writeFileSync(join(dir, "evaluation.json"), paragraphs(proposal.findings.length));
  await weigh(dir);
  mkdirSync(join(dir, "agent-logs"), { recursive: true });
  const startAgent = (n: number): void => writeFileSync(join(dir, "agent-logs", `2999010${n}T000000Z-tasks-weeg-taak.log`), "");
  /** What one agent does that never stops by itself. */
  const goOn = async (): Promise<WeighCheck> => {
    for (;;) {
      answerParts(dir, proposal);
      const check = await checkWeigh(dir);
      if (check.next === null || check.next.handOver) return check;
    }
  };
  for (const agent of [1, 2]) {
    startAgent(agent);
    const stopped = await goOn();
    assert.equal(stopped.next?.number, agent * PARTS_PER_AGENT + 1);
    // The agent asks again, and so does who leads the run: the same answer, and no part.
    for (let again = 0; again < 3; again++) assert.deepEqual(await goOn(), stopped);
    assert.ok(!existsSync(stopped.next!.input));
    // Another "weigh" does not open the way either.
    assert.equal((await weigh(dir)).partsDone, agent * PARTS_PER_AGENT);
    assert.deepEqual(await checkWeigh(dir), stopped);
  }
  startAgent(3);
  assert.deepEqual(await goOn(), DONE);
});

test("other findings start the parts again, and nothing of the earlier attempt is left", async () => {
  const dir = tempDir("weigh-parts-again-");
  writeFileSync(join(dir, "evaluation.json"), paragraphs(50));
  await weigh(dir);
  assert.deepEqual(await weighAsAgent(dir, weighingOf(50)), DONE);
  writeFileSync(join(dir, "evaluation.json"), paragraphs(30));
  assert.equal((await weigh(dir)).reason, "findings");
  assert.deepEqual(readdirSync(join(dir, "verdicts", "weging")), []);
  assert.ok(existsSync(join(dir, "verdicts", "weging.json")), "the weighing itself stays");
  assert.deepEqual(await weighAsAgent(dir, weighingOf(30)), DONE);
  assert.equal((await weigh(dir)).weighing, "applied");
});

test("a defect stays in one part unless it alone is too large, and every finding is in exactly one", () => {
  const evaluation = evaluationWith({
    "1.4.3": Array.from({ length: 8 }, (_, index) => ({ where: `#a > p:nth-child(${index + 1}) > a` })),
    "1.3.1": Array.from({ length: 1 }, () => ({ where: "#modalSearch > header > div" })),
  });
  const ids = evaluation.criteria.flatMap((criterion) => criterion.findings.map((finding) => finding.id));
  const group = (count: number, from: number) => ({ ...evaluation.defects![0]!, id: `D${from}`, findingIds: ids.slice(from, from + count) });
  evaluation.defects = [group(2, 0), group(1, 2)];
  assert.deepEqual(weighingParts(evaluation).map((part) => part.findings.length), [3]);
  const many = evaluationWith({ "1.4.3": Array.from({ length: 23 }, (_, index) => ({ where: `#a > p:nth-child(${index + 1}) > a` })) });
  const all = many.criteria.flatMap((criterion) => criterion.findings.map((finding) => finding.id));
  many.defects = [{ ...many.defects![0]!, findingIds: all.slice(0, 2) }, { ...many.defects![0]!, findingIds: all.slice(2, 4) }, { ...many.defects![0]!, findingIds: all.slice(4) }];
  const parts = weighingParts(many);
  assert.deepEqual(parts.map((part) => part.findings.length), [2, 2, 3, 3, 3, 3, 3, 3, 1]);
  assert.deepEqual(parts.flatMap((part) => part.findings), all);
  assert.deepEqual(parts.map((part) => [part.input["part"], part.input["of"]]), parts.map((_, index) => [index + 1, 9]));
  // A part names the pages its findings are on; all of them the agent saw with the core tasks.
  assert.deepEqual(parts.map((part) => Object.keys(part.input["pages"] as object)), parts.map(() => ["P01"]));
});

test("a weighing that agents tried and did not finish is said to have failed, in the evaluation, the command and the report", async () => {
  const dir = tempDir("weigh-failed-");
  const path = join(dir, "evaluation.json");
  writeFileSync(path, paragraphs(15));
  mkdirSync(join(dir, "agent-logs"), { recursive: true });
  const log = (stamp: string, name = "tasks-weeg-taak"): void => writeFileSync(join(dir, "agent-logs", `${stamp}-${name}.log`), "");
  // Before the task stood, and of another agent: neither counts.
  log("20200101T000000Z");
  log("29990101T000000Z", "tasks-samenvatting-taak");
  const before = await weigh(dir);
  assert.equal(before.attempts, 0);
  assert.match(weighingLineNl(before), /^weging niet uitgevoerd/);
  assert.match(renderMarkdown(await readJson<Evaluation>(path)), /Let op: de weging van de bevindingen is niet uitgevoerd\./);
  answerParts(dir, weighingOf(15));
  await checkWeigh(dir);
  answerParts(dir, weighingOf(15));
  await checkWeigh(dir);
  log("29990101T000000Z");
  log("29990101T000000Z", "tasks-weeg-taak-2");
  const failed = await weigh(dir);
  assert.match(weighingLineNl(failed), /^LET OP: weging mislukt: 2 agents begonnen eraan en 1 van de 5 delen is klaar\. /);
  const evaluation = await readJson<Evaluation>(path);
  assert.deepEqual(evaluation.weighing, { status: "not-run", attempts: 2, partsDone: 1, parts: 5 });
  const markdown = renderMarkdown(evaluation);
  const list = markdown.indexOf("Let op: de weging van de bevindingen is mislukt.");
  assert.ok(list !== -1 && list < markdown.indexOf("Bijlage A"), "with the defects, not only in an appendix");
  assert.match(markdown, /is mislukt: 2 agents begonnen eraan, en 1 van de 5 delen is klaar\./);
  assert.match(renderHtml(evaluation), /Let op: de weging van de bevindingen is mislukt\./);
  // Finished after all: nothing of it is left.
  assert.deepEqual(await weighAsAgent(dir, weighingOf(15)), DONE);
  await weigh(dir);
  assert.doesNotMatch(renderMarkdown(await readJson<Evaluation>(path)), /Let op: de weging/);
});
