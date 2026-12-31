import { withdrawnFindings } from "./adjustment.ts";
import type { Defect } from "./defects.ts";
import { pageIndex } from "./defects.ts";
import type { Evaluation, ReportFinding } from "./evaluation.ts";
import { EVERYONE, GROUPS, groupsFor, isGroupId, type AffectedGroup, type GroupId } from "./groups.ts";
import { stepsFor, type CoreTasks } from "./core-tasks.ts";
import { comparableText, quotedFragments, severityRank, type Severity } from "./verdict.ts";
import { criterionById } from "./wcag.ts";
import { caseFrom, casesFor, firstQuestion, questionsFor, type FixedCase, type GivenAnswer } from "./weighing-cases.ts";

/**
 * How heavy a finding is, and with it the defect it belongs to. The judgment per criterion says
 * that something fails the standard; that does not change here. This step records, per finding,
 * which groups of visitors it hinders, what happens to each of them, and whether they need the
 * part for a core task of the site. The severity follows from those facts by a fixed table, so
 * it can be checked and repeated. A defect has the highest severity among its findings.
 *
 * Of every group the standard names for the criterion something is said: what happens to it, or
 * how it gets the same along its own way. A group that is left out would otherwise pass for one
 * that is not hindered. Where a fixed case holds, the consequence is that of the case. Two things
 * can not be said here: that a group is small, because the heaviest group counts, and that a
 * group can not finish a core task, or can finish it without the part, without saying why.
 *
 * Next to the findings the step may say that a group can not finish a core task because of
 * several findings together, none of which stops it alone. That changes no severity: the report
 * names it with the task.
 */

/** What happens to a group, the worst first. */
export const CONSEQUENCES = ["cannot", "detour", "effort"] as const;
export type Consequence = (typeof CONSEQUENCES)[number];

/** As a table says it after the name of a group. */
export const CONSEQUENCE_NL: Record<Consequence, string> = { cannot: "kan dit niet", detour: "alleen met een omweg", effort: "kost extra moeite" };
/** As a sentence ends that starts with the names of the groups: "Mensen die niet zien kunnen dit niet gebruiken". */
export const CONSEQUENCE_CLAUSE_NL: Record<Consequence, string> = { cannot: "kunnen dit niet gebruiken", detour: "kunnen dit alleen met een omweg gebruiken", effort: "kunnen dit gebruiken, maar het kost extra moeite" };

export interface Affected {
  group: AffectedGroup;
  consequence: Consequence;
  /** How this group works at this place and what then happens, in a few sentences that follow on the report's own sentence about the group. */
  textNl: string;
  /** Why this group, when table B.2 does not name it for the criterion of the finding. */
  whyGroupNl?: string;
}

export interface Unaffected {
  group: GroupId;
  /** How this group gets the same along its own way. */
  sameNl: string;
}

/** For a part on every page that every core task needs or has to pass: the main menu, a panel that takes the focus. */
export const TASK_ALL = "all";

/** Something a visitor comes to the site to do, or to find. */
export interface SiteTask {
  id: string;
  nameNl: string;
}

/** What the step recorded for one finding. */
export interface Weighing {
  /** The core task a visitor needs this part for or has to pass it for, or `TASK_ALL`; null when the task can be done without the part. */
  task: string | null;
  /** The groups the finding hinders. Empty only with `unaffected`. */
  affected: Affected[];
  /** Only when a group can not do this and `task` names a core task: why the task can not be finished without the part. */
  blocksNl?: string;
  /** Only when a group can not do this and `task` is null: how the core tasks still work without the part. */
  withoutNl?: string;
  /** The groups the standard names for the criterion that are not hindered. In the evaluation only without `affected`. */
  unaffected?: Unaffected[];
  /** A fact the findings do not give and the choice depends on. */
  unsureNl?: string;
}

/** What a defect comes to from the weighings of its findings: per group the worst that happens to it, and the core task of the finding that gives the defect its severity. */
export interface DefectWeighing {
  task: string | null;
  affected: Affected[];
  /** Why the core task can not be finished, from the finding that makes the defect "blokkerend". */
  blocksNl?: string;
  /** How the core tasks still work without the part, from the finding that makes the defect "hoog". */
  withoutNl?: string;
}

/** Findings that stop a group at a core task together, while none of them does alone. */
export interface Together {
  /** The id of a core task, or `TASK_ALL`. */
  task: string;
  group: AffectedGroup;
  /** At least two findings, each with this task and a detour or more effort for this group. */
  findings: string[];
  /** Why the task can not be finished with these findings one after the other. */
  stopsNl: string;
}

export interface WeighingProposal {
  tasks: SiteTask[];
  findings: ({ finding: string } & Weighing & CaseChoice)[];
  together?: Together[];
}

/** What leads to the fixed case of a finding. Only for a criterion that has cases. */
export interface CaseChoice {
  /** The questions of the criterion with their answers, in the order in which they come (`caseFrom`). */
  answers?: GivenAnswer[];
  /** When the answers lead to no case: what is different here. */
  whyNoCaseNl?: string;
}

/** Why a weighing that is there does not count: not validated (or changed since), made for other findings, with another task text, or with other core tasks. */
export type StaleReason = "unchecked" | "findings" | "task" | "core-tasks";

export interface WeighingRecord {
  /** "stale": there is a weighing, but it is not applied; `reason` says why. */
  status: "not-run" | "stale" | "applied";
  reason?: StaleReason;
  templateSha256?: string;
  proposalSha256?: string;
  /** The core tasks of the site, as the step named them. */
  tasks?: SiteTask[];
  /** Per core task and group, the findings that stop the group together. */
  together?: Together[];
  /** Findings whose severity came out higher, lower or the same as the judge gave it. */
  raised?: number;
  lowered?: number;
  same?: number;
  /** Findings that show no consequence for any group. */
  noEffect?: number;
  unsure?: number;
  /** Only with "not-run": how many agents began on the task, and how many of its parts they finished. */
  attempts?: number;
  partsDone?: number;
  parts?: number;
}

/**
 * The severity of a finding, from what happens to the group it hits hardest. A group that can
 * not do something it needs for a core task: "blokkerend". A group that can not do something
 * else: "hoog". Only by a detour: "midden". With more effort: "laag". A finding without a
 * consequence stays a finding, on the lowest step.
 *
 * The core task decides only between the two highest steps. Measured on three weighings of one
 * evaluation, whether a part is needed for a core task was the least repeatable of the three
 * facts; a table in which it raised every step gave the same severity twice for 77 to 85 percent
 * of the defects, this one for 90 percent or more (validatie/weging/README.md).
 */
export function severityOf(weighing: Pick<Weighing, "task" | "affected">): Severity {
  const worst = CONSEQUENCES.find((consequence) => weighing.affected.some((entry) => entry.consequence === consequence));
  if (worst === "cannot") return weighing.task !== null ? "blokkerend" : "hoog";
  return worst === "detour" ? "midden" : "laag";
}

/**
 * Criteria with a limit that is measured: the standard itself says where the hindrance starts.
 * A contrast of 4.4 to 1 or a target of 20 pixels can not be argued to hinder no group.
 */
export const MEASURED_LIMIT = new Set(["1.4.3", "1.4.11", "2.3.1", "2.5.8"]);

/** Words that weigh a group by its size or call a consequence unimportant instead of saying what happens. */
const DISMISSALS: [RegExp, string][] = [
  [/\bniemand\b/i, "niemand"],
  [/\brandgeval/i, "randgeval"],
  [/\bbijza(?:ak|ken)/i, "bijzaak"],
  [/\bvalt (?:\S+ ){0,5}mee\b/i, "valt mee"],
  [/\bmeeval/i, "valt mee"],
  [/\bzeldza/i, "zeldzaam"],
  [/\bkleine(?:re)? groep/i, "kleine groep"],
  [/\bweinig (?:mensen|bezoekers|gebruikers)\b/i, "weinig mensen"],
  [/\bmeeste(?:n\b| (?:mensen|bezoekers|gebruikers)\b)/i, "de meeste mensen"],
];
/** What stands between double quotation marks is what the finding says, not what the step says about a group. */
const withoutQuotations = (text: string): string => text.replace(/["\u201c\u201e][^"\u201c\u201d\u201e]*["\u201d]/g, " ");

export const WORDS_MIN = 4;
export const WORDS_MAX = 40;
/** The account per group is a few sentences, not one. */
export const TEXT_WORDS_MAX = 60;

const words = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Everything a finding says. The judges' own quotations were checked against the observations. */
const findingText = (finding: ReportFinding): string =>
  [finding.titleNl, finding.observedNl, finding.impactNl, finding.fixNl, finding.component ?? "", finding.pagesAffected, ...finding.locations.flatMap((location) => [location.where, location.heading ?? "", location.text ?? ""])].join("\n");

/**
 * Per finding, the text a quotation may come from: what the step read about that finding. That
 * is the finding itself, the other findings of its defect (the input puts them next to it), the
 * title of the defect and of the criterion, the titles of the pages and documents they name, and
 * what the site is.
 */
function quotationSources(evaluation: Evaluation): Map<string, string> {
  const findings = findingsOf(evaluation);
  const { labels } = pageIndex(evaluation);
  const titles = new Map<string, string>([
    ...labels.map((label, index): [string, string] => [label, evaluation.sample.items[index]!.title ?? ""]),
    ...(evaluation.documents?.items ?? []).map((document): [string, string] => [document.label, document.title ?? ""]),
  ]);
  const site = [evaluation.site.name, evaluation.site.descriptionNl ?? ""];
  const byId = new Map(findings.map((finding) => [finding.id, finding]));
  const places = evaluation.defects ? evaluation.defects.map((defect) => ({ titleNl: defect.titleNl, members: defect.findingIds.map((id) => byId.get(id)!) })) : findings.map((finding) => ({ titleNl: finding.titleNl, members: [finding] }));
  const sources = new Map<string, string>();
  for (const place of places) {
    const named = [...new Set(place.members.flatMap((finding) => finding.locations.map((location) => location.page)))].map((label) => titles.get(label) ?? "");
    const shared = [place.titleNl, ...place.members.map(findingText), ...named, ...site];
    for (const finding of place.members) sources.set(finding.id, comparableText([...shared, criterionById(finding.criterion)?.titleNl ?? ""].join("\n")));
  }
  return sources;
}

/**
 * A sentence for a reader: present, of a length a report can print, without a word that weighs
 * a group away, and with nothing between quotation marks that the finding does not say. The
 * step sees no page: what it quotes can only come from the finding.
 */
function sentenceProblems(value: unknown, at: string, source: string, longest = WORDS_MAX): string[] {
  if (typeof value !== "string" || words(value) < WORDS_MIN) return [`${at} is missing or shorter than ${WORDS_MIN} words`];
  const problems: string[] = [];
  if (words(value) > longest) problems.push(`${at} is longer than ${longest} words`);
  const said = withoutQuotations(value);
  for (const [pattern, word] of DISMISSALS) {
    if (pattern.test(said)) problems.push(`${at} says "${word}": write what happens to this group, not how many people it is or how little it matters; for something that works for no visitor use the group "${EVERYONE}"`);
  }
  for (const fragment of quotedFragments(value)) {
    if (!source.includes(fragment)) problems.push(`${at}: the quoted text "${fragment}" is not found literally in the input for this finding; quote only what the input says, or write it in your own words without quotation marks`);
  }
  return problems;
}

/** The groups table B.2 names for a criterion, those it is essential for first. */
export function criterionGroups(criterionId: string): GroupId[] {
  return [...(groupsFor(criterionId)?.primary ?? []), ...(groupsFor(criterionId)?.secondary ?? [])];
}

const findingsOf = (evaluation: Evaluation): ReportFinding[] => evaluation.criteria.flatMap((criterion) => criterion.findings);

/**
 * Check what the language model wrote down. It may name, per finding, the groups, what happens to
 * them and the core task. It decides nothing about a criterion
 * and no finding leaves the list. Refused: a finding left out or named twice, a group or a
 * consequence that does not exist, a group of the criterion about which nothing is said, a
 * consequence that differs from the fixed case, and a sentence that weighs a group away. With `only` the answer is about
 * those findings alone: the parts of the input the agent has been given so far.
 */
export function validateWeighing(input: unknown, evaluation: Evaluation, only?: ReadonlySet<string>): string[] {
  if (!isObject(input) || !Array.isArray(input.tasks) || !Array.isArray(input.findings)) return ['the weighing must be a JSON object with a list "tasks" and a list "findings"'];
  const problems: string[] = [];
  // The core tasks were checked when they were recorded (`validateCoreTasks`).
  const tasks = new Set(input.tasks.map((task: unknown) => (isObject(task) ? String(task.id) : "")));
  const findings = new Map(findingsOf(evaluation).filter((finding) => only?.has(finding.id) ?? true).map((finding) => [finding.id, finding]));
  const sources = quotationSources(evaluation);
  const seen = new Map<string, number>();
  /** What each finding came to, for the check on what stops a group together. */
  const weighed = new Map<string, { task: unknown; affected: Map<string, unknown> }>();
  for (const [index, entry] of input.findings.entries()) {
    const at = `findings[${index}]`;
    if (!isObject(entry) || typeof entry.finding !== "string") {
      problems.push(`${at}: finding must be the id of a finding`);
      continue;
    }
    const finding = findings.get(entry.finding);
    if (!finding) {
      problems.push(`${at}: "${entry.finding}" is not a finding of this evaluation`);
      continue;
    }
    const name = `${at} (${finding.id})`;
    const source = sources.get(finding.id)!;
    if (seen.has(finding.id)) problems.push(`${name}: is already in findings[${seen.get(finding.id)}]; a finding is weighed once`);
    else seen.set(finding.id, index);
    if (entry.task !== null && entry.task !== TASK_ALL && !(typeof entry.task === "string" && tasks.has(entry.task))) problems.push(`${name}: task must be the id of one of the tasks, "${TASK_ALL}" for every core task, or null when the tasks can be done without this part`);
    if (entry.unsureNl !== undefined) problems.push(...sentenceProblems(entry.unsureNl, `${name}: unsureNl`, source));
    if (!Array.isArray(entry.affected)) {
      problems.push(`${name}: affected must be a list`);
      continue;
    }
    // The highest severity is a claim about the task, not about the part: it has to be made in so many words.
    const stops = entry.task !== null && entry.affected.some((affected) => isObject(affected) && affected.consequence === "cannot");
    if (stops) problems.push(...sentenceProblems(entry.blocksNl, `${name}: blocksNl (a group can not do this and the finding is in a step: say why that task can not be finished without this part)`, source));
    else if (entry.blocksNl !== undefined) problems.push(`${name}: blocksNl is only for a finding where a group can not do something (cannot) and that is in a step`);
    // The step below the highest is a claim about the task as well: that it can be finished without the part.
    const beside = entry.task === null && entry.affected.some((affected) => isObject(affected) && affected.consequence === "cannot");
    if (beside) problems.push(...sentenceProblems(entry.withoutNl, `${name}: withoutNl (a group can not do this and the finding stops no step: say how the core tasks still work without this part)`, source));
    else if (entry.withoutNl !== undefined) problems.push(`${name}: withoutNl is only for a finding where a group can not do something (cannot) and that stops no step`);
    const allowed = new Set<string>([...criterionGroups(finding.criterion), EVERYONE]);
    const asks = firstQuestion(finding.criterion) !== undefined;
    const own = comparableText([finding.titleNl, finding.observedNl, finding.impactNl].join("\n"));
    const { fixed, problems: unanswered } = asks ? caseFrom(finding.criterion, entry.answers, (quote) => own.includes(comparableText(quote))) : { fixed: undefined, problems: [] };
    problems.push(...unanswered.map((problem) => `${name}: ${problem}`));
    const groups = new Set<string>();
    for (const [position, affected] of entry.affected.entries()) {
      const here = `${name}: affected[${position}]`;
      if (!isObject(affected) || !(isGroupId(affected.group) || affected.group === EVERYONE)) {
        problems.push(`${here}: group must be one of ${GROUPS.map((group) => group.id).join(", ")} or ${EVERYONE}`);
        continue;
      }
      if (groups.has(affected.group)) problems.push(`${here}: group "${affected.group}" is named twice; give a group its worst consequence once`);
      groups.add(affected.group);
      if (!(CONSEQUENCES as readonly unknown[]).includes(affected.consequence)) problems.push(`${here}: consequence must be one of ${CONSEQUENCES.join(", ")}`);
      problems.push(...sentenceProblems(affected.textNl, `${here}: textNl`, source, TEXT_WORDS_MAX));
      if (!allowed.has(affected.group) && !(fixed && affected.group in fixed.groups && affected.whyGroupNl === undefined)) problems.push(...sentenceProblems(affected.whyGroupNl, `${here}: whyGroupNl (${finding.criterion} does not name "${affected.group}"; say why it is hindered)`, source));
      else if (affected.whyGroupNl !== undefined) problems.push(`${here}: whyGroupNl is only for a group the criterion of the finding does not name`);
    }
    const consequenceOf = new Map<string, unknown>(entry.affected.filter(isObject).map((affected) => [String(affected.group), affected.consequence]));
    weighed.set(finding.id, { task: entry.task, affected: consequenceOf });
    // What goes wrong for everyone goes wrong for each group: a group stands next to it only when it is hit harder.
    if (consequenceOf.has(EVERYONE)) {
      const general = CONSEQUENCES.indexOf(consequenceOf.get(EVERYONE) as Consequence);
      for (const [group, consequence] of consequenceOf) {
        if (group !== EVERYONE && general !== -1 && CONSEQUENCES.indexOf(consequence as Consequence) >= general) problems.push(`${name}: "${group}" stands next to "${EVERYONE}" with the same or a lighter consequence; name a group next to "${EVERYONE}" only when it is hit harder`);
      }
    }
    if (fixed) problems.push(...caseProblems(fixed, consequenceOf, name));
    if (!asks && entry.answers !== undefined) problems.push(`${name}: ${finding.criterion} has no questions; leave answers out`);
    if (entry.case !== undefined) problems.push(`${name}: leave case out; the answers lead to the case`);
    if (fixed === null) problems.push(...sentenceProblems(entry.whyNoCaseNl, `${name}: whyNoCaseNl (the answers lead to no fixed case: say what this finding is about)`, source));
    else if (entry.whyNoCaseNl !== undefined && (fixed || !asks)) problems.push(`${name}: whyNoCaseNl is only for a finding whose answers lead to no fixed case`);
    // Where the standard set a measured limit, some group is hindered.
    if (entry.affected.length === 0 && MEASURED_LIMIT.has(finding.criterion)) problems.push(`${name}: affected is empty, but ${finding.criterion} sets a measured limit; name the group and what happens to it`);
    const unaffected = entry.unaffected ?? [];
    if (!Array.isArray(unaffected)) {
      problems.push(`${name}: unaffected must be a list`);
      continue;
    }
    if (consequenceOf.has(EVERYONE) && unaffected.length > 0) problems.push(`${name}: unaffected can not stand next to "${EVERYONE}": what goes wrong for everyone goes wrong for each group`);
    const spared = new Set<string>();
    for (const [position, same] of unaffected.entries()) {
      const here = `${name}: unaffected[${position}]`;
      if (!isObject(same) || !isGroupId(same.group)) {
        problems.push(`${here}: group must be one of ${GROUPS.map((group) => group.id).join(", ")}`);
        continue;
      }
      if (spared.has(same.group)) problems.push(`${here}: group "${same.group}" is named twice`);
      if (groups.has(same.group)) problems.push(`${here}: group "${same.group}" is under affected as well; it stands in one of the two`);
      spared.add(same.group);
      problems.push(...sentenceProblems(same.sameNl, `${here}: sameNl`, source));
    }
    const forgotten = groups.has(EVERYONE) ? [] : criterionGroups(finding.criterion).filter((group) => !groups.has(group) && !spared.has(group));
    if (forgotten.length > 0) problems.push(`${name}: nothing is said about ${forgotten.map((group) => `"${group}"`).join(", ")}; the standard names ${forgotten.length === 1 ? "this group" : "these groups"} for ${finding.criterion}. Put each under affected with what happens to it, or under unaffected with how it gets the same along its own way`);
  }
  for (const id of findings.keys()) if (!seen.has(id)) problems.push(`finding ${id} is not weighed; every finding must be named exactly once`);
  problems.push(...togetherProblems(input.together, tasks, weighed, sources));
  return problems;
}

/** A fixed case settles what happens to the groups it names, and that no other group is hit harder than the hardest of those. */
function caseProblems(fixed: FixedCase, consequenceOf: Map<string, unknown>, name: string): string[] {
  const problems: string[] = [];
  const settled = Object.entries(fixed.groups);
  for (const [group, consequence] of settled) {
    const given = consequenceOf.get(group) ?? consequenceOf.get(EVERYONE);
    if (given !== consequence) problems.push(`${name}: the answers lead to the case "${fixed.id}", which gives "${group}" the consequence ${consequence}, and ${given === undefined ? "this group is not under affected" : `here it is ${String(given)}`}; take over what the case gives`);
  }
  const hardest = Math.min(CONSEQUENCES.length, ...settled.map(([, consequence]) => CONSEQUENCES.indexOf(consequence)));
  for (const [group, consequence] of consequenceOf) {
    const at = CONSEQUENCES.indexOf(consequence as Consequence);
    if (at !== -1 && at < hardest && !(group in fixed.groups)) problems.push(`${name}: "${group}" is hit harder (${String(consequence)}) than the case "${fixed.id}" allows${settled.length === 0 ? "; it hinders no group" : ` (${CONSEQUENCES[hardest]} at most)`}`);
  }
  return problems;
}

/**
 * Check what the step says stops a group together. Each finding named has to be on the way to
 * that task and has to give that group a detour or more effort; a group that one finding stops
 * there already is in the report with that finding.
 */
function togetherProblems(input: unknown, tasks: Set<string>, weighed: Map<string, { task: unknown; affected: Map<string, unknown> }>, sources: Map<string, string>): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return ["together must be a list; leave it empty when no findings stop a group together"];
  const problems: string[] = [];
  const named = new Set<string>();
  const onTheWay = (task: unknown, to: string): boolean => task === to || task === TASK_ALL;
  const hits = (affected: Map<string, unknown>, group: string): unknown => affected.get(group) ?? affected.get(EVERYONE);
  for (const [index, entry] of input.entries()) {
    const at = `together[${index}]`;
    if (!isObject(entry) || !(typeof entry.task === "string" && (tasks.has(entry.task) || entry.task === TASK_ALL)) || !(isGroupId(entry.group) || entry.group === EVERYONE) || !Array.isArray(entry.findings)) {
      problems.push(`${at}: needs task (the id of one of the tasks, or "${TASK_ALL}"), group and a list findings`);
      continue;
    }
    const { task, group } = entry as { task: string; group: string };
    if (named.has(`${task} ${group}`)) problems.push(`${at}: task "${task}" and group "${group}" are named twice; put their findings in one entry`);
    named.add(`${task} ${group}`);
    const ids = [...new Set(entry.findings.filter((id): id is string => typeof id === "string"))];
    if (ids.length < 2 || ids.length !== entry.findings.length) problems.push(`${at}: findings must name at least two different findings`);
    for (const id of ids) {
      const finding = weighed.get(id);
      if (!finding) problems.push(`${at}: "${id}" is not a finding weighed here`);
      else if (!onTheWay(finding.task, task)) problems.push(`${at}: ${id} does not have task "${task}" or "${TASK_ALL}"; only findings on the way to this task count`);
      else if (hits(finding.affected, group) !== "detour" && hits(finding.affected, group) !== "effort") problems.push(`${at}: ${id} does not give "${group}" a detour or more effort`);
    }
    const stopped = [...weighed].find(([, finding]) => onTheWay(finding.task, task) && finding.task !== null && hits(finding.affected, group) === "cannot");
    if (stopped) problems.push(`${at}: ${stopped[0]} already stops "${group}" at this task by itself; the report says so there`);
    problems.push(...sentenceProblems(entry.stopsNl, `${at}: stopsNl (say why the task can not be finished with these findings one after the other)`, comparableText(ids.map((id) => sources.get(id) ?? "").join("\n"))));
  }
  return problems;
}

const heaviest = (severities: Severity[]): Severity => [...severities].sort((a, b) => severityRank(a) - severityRank(b))[0]!;

/** Put back what the judges gave, so grouping and weighing always start from their severities. */
export function clearWeighing(evaluation: Evaluation): void {
  // A withdrawn finding too: the grouping still reads it (#339).
  const items = [...(evaluation.defects ?? []), ...findingsOf(evaluation), ...withdrawnFindings(evaluation)];
  for (const item of items) {
    if (item.judgedSeverity !== undefined) item.severity = item.judgedSeverity;
    delete item.judgedSeverity;
    delete item.weighing;
  }
  evaluation.weighing = { status: "not-run" };
}

/**
 * Record a weighing that passed validation. A finding gets the severity of the table and keeps
 * what the judge gave next to it. A defect has the highest severity among its findings, as it
 * always had; the findings and the grouping stay what they were.
 */
export function applyWeighing(evaluation: Evaluation, proposal: WeighingProposal): Required<Pick<WeighingRecord, "raised" | "lowered" | "same" | "noEffect" | "unsure">> {
  clearWeighing(evaluation);
  const findings = new Map(findingsOf(evaluation).map((finding) => [finding.id, finding]));
  const counts = { raised: 0, lowered: 0, same: 0, noEffect: 0, unsure: 0 };
  for (const entry of proposal.findings) {
    const finding = findings.get(entry.finding);
    // Weighed with the others and withdrawn by a person since (#339): it stands in no defect.
    if (!finding) continue;
    const weighing: Weighing = {
      task: entry.task,
      affected: entry.affected.map((affected) => ({ group: affected.group, consequence: affected.consequence, textNl: affected.textNl.trim(), ...(affected.whyGroupNl ? { whyGroupNl: affected.whyGroupNl.trim() } : {}) })),
      ...(entry.blocksNl ? { blocksNl: entry.blocksNl.trim() } : {}),
      ...(entry.withoutNl ? { withoutNl: entry.withoutNl.trim() } : {}),
      ...(entry.affected.length === 0 ? { unaffected: entry.unaffected!.map((unaffected) => ({ group: unaffected.group, sameNl: unaffected.sameNl.trim() })) } : {}),
      ...(entry.unsureNl ? { unsureNl: entry.unsureNl.trim() } : {}),
    };
    const severity = severityOf(weighing);
    counts[severityRank(severity) < severityRank(finding.severity) ? "raised" : severityRank(severity) > severityRank(finding.severity) ? "lowered" : "same"]++;
    if (weighing.affected.length === 0) counts.noEffect++;
    if (weighing.unsureNl) counts.unsure++;
    finding.judgedSeverity = finding.severity;
    finding.severity = severity;
    finding.weighing = weighing;
  }
  for (const defect of evaluation.defects ?? []) {
    defect.judgedSeverity = defect.severity;
    defect.severity = heaviest(defect.findingIds.map((id) => findings.get(id)!.severity));
    defect.weighing = defectWeighing(defect, findings);
  }
  return counts;
}

/** The weighing of a defect: its findings together. The main finding goes first, so at the same severity the defect is described in its words. */
function defectWeighing(defect: Pick<Defect, "findingIds" | "mainFindingId" | "severity">, findings: Map<string, ReportFinding>): DefectWeighing {
  const members = [defect.mainFindingId, ...defect.findingIds.filter((id) => id !== defect.mainFindingId)].map((id) => findings.get(id)!);
  const order: string[] = [EVERYONE, ...GROUPS.map((group) => group.id)];
  const worst = new Map<string, Affected>();
  for (const finding of members) {
    for (const affected of finding.weighing!.affected) {
      const earlier = worst.get(affected.group);
      if (!earlier || CONSEQUENCES.indexOf(affected.consequence) < CONSEQUENCES.indexOf(earlier.consequence)) worst.set(affected.group, affected);
    }
  }
  // Among the findings that give the defect its severity, one that names a core task decides: the defect then stands with that task.
  const heaviestMembers = members.filter((finding) => finding.severity === defect.severity);
  const deciding = (heaviestMembers.find((finding) => finding.weighing!.task !== null) ?? heaviestMembers[0]!).weighing!;
  return {
    task: deciding.task,
    affected: [...worst.values()].sort((a, b) => CONSEQUENCES.indexOf(a.consequence) - CONSEQUENCES.indexOf(b.consequence) || order.indexOf(a.group) - order.indexOf(b.group)),
    ...(deciding.blocksNl ? { blocksNl: deciding.blocksNl } : {}),
    ...(deciding.withoutNl ? { withoutNl: deciding.withoutNl } : {}),
  };
}

/**
 * What the step gets to read: every finding in full, under the defect it belongs to so the
 * other findings about the same place stand next to it, with the groups its criterion names and
 * what the site is for. Not the severity the judges gave: the step does not start from an
 * earlier weight. What the judge wrote about who is hindered (`impactNl`) is part of the finding
 * and is read, so the weighing is not independent of the judge.
 */
export function weighingInput(evaluation: Evaluation): Record<string, unknown> {
  const findings = new Map(findingsOf(evaluation).map((finding) => [finding.id, finding]));
  const { labels } = pageIndex(evaluation);
  const entry = (finding: ReportFinding): Record<string, unknown> => ({
    finding: finding.id,
    criterion: { id: finding.criterion, titleNl: criterionById(finding.criterion)?.titleNl ?? null, groups: criterionGroups(finding.criterion) },
    titleNl: finding.titleNl,
    observedNl: finding.observedNl,
    impactNl: finding.impactNl,
    fixNl: finding.fixNl,
    component: finding.component,
    pagesAffected: finding.pagesAffected,
    where: finding.locations.map((location) => [location.page, location.where, location.heading ? `onder de kop "${location.heading}"` : null, location.text ? `tekst "${location.text}"` : null].filter(Boolean).join(", ")),
  });
  // An evaluation from before findings were grouped: every finding is a place of its own.
  const places = evaluation.defects ? evaluation.defects.map((defect) => ({ titleNl: defect.titleNl, pages: defect.pages, morePages: defect.morePages, findings: defect.findingIds.map((id) => entry(findings.get(id)!)) })) : [...findings.values()].map((finding) => ({ titleNl: finding.titleNl, pages: [...new Set(finding.locations.map((location) => location.page))], morePages: false, findings: [entry(finding)] }));
  return {
    site: { name: evaluation.site.name, descriptionNl: evaluation.site.descriptionNl ?? null },
    pages: Object.fromEntries(labels.map((label, index) => [label, { title: evaluation.sample.items[index]!.title || null, url: evaluation.sample.items[index]!.url }])),
    // A finding names a document by its label; what the document is, says its title or its address.
    documents: Object.fromEntries((evaluation.documents?.items ?? []).map((document) => [document.label, { kind: document.kind, title: document.title, url: document.url }])),
    places,
  };
}

/**
 * How many findings the step gets at a time. The answer of vlam-code-vast ends at 32,000 tokens, thinking included.
 * With six findings and the questions to a fixed case it spent about 28,000 of them on the first part of an agent
 * (the median) and 10,000 to 18,000 on the parts after it, and 13 of 37 agents ran out before they had answered.
 * With three it was 1 of 35.
 */
export const PART_MAX = 3;
/**
 * After how many parts a new agent goes on. Everything an agent read and wrote stays in its conversation: 56 to 117
 * findings took one agent to 183,000 and 200,000 of the 240,000 tokens that fit. With twelve parts of three, opencode cut the conversation
 * short at about 208,000 in four of twelve agents, after nine to eleven parts, and the task itself is in what it cuts.
 */
export const PARTS_PER_AGENT = 6;

/**
 * The input in parts of at most PART_MAX findings, in the order of the defects. A defect stays in one part, unless
 * it alone has more findings than fit. A part names the pages and documents its own findings name. The core tasks and
 * the fixed cases of its criteria come with it when it is handed out (`partInput`).
 */
export function weighingParts(evaluation: Evaluation): { findings: string[]; input: Record<string, unknown> }[] {
  type Place = { findings: { finding: string; pagesAffected: string; where: string[] }[] };
  const { site, pages, documents, places } = weighingInput(evaluation) as { site: unknown; pages: Record<string, unknown>; documents: Record<string, unknown>; places: Place[] };
  const parts: Place[][] = [];
  let room = 0;
  for (const place of places) {
    for (let at = 0; at < place.findings.length; at += PART_MAX) {
      const piece = { ...place, findings: place.findings.slice(at, at + PART_MAX) };
      if (piece.findings.length > room) {
        parts.push([]);
        room = PART_MAX;
      }
      parts.at(-1)!.push(piece);
      room -= piece.findings.length;
    }
  }
  return parts.map((own, index) => {
    const findings = own.flatMap((place) => place.findings);
    const text = JSON.stringify(own);
    const named = (legend: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(legend).filter(([label]) => new RegExp(`\\b${label}\\b`).test(text)));
    return { findings: findings.map((entry) => entry.finding), input: { part: index + 1, of: parts.length, site, pages: named(pages), documents: named(documents), places: own } };
  });
}

/** A part as the agent gets it: with the core tasks, per finding the steps on its pages and its first question, and the questions and fixed cases of the criteria in it. */
export function partInput(evaluation: Evaluation, core: CoreTasks, index: number): Record<string, unknown> {
  const part = weighingParts(evaluation)[index]!;
  const findings = new Map(findingsOf(evaluation).map((finding) => [finding.id, finding]));
  const own = part.findings.map((id) => findings.get(id)!);
  const places = (part.input["places"] as { findings: { finding: string }[] }[]).map((place) => ({
    ...place,
    findings: place.findings.map((entry) => {
      const finding = findings.get(entry.finding)!;
      return { ...entry, steps: stepsFor(finding, core), ...(firstQuestion(finding.criterion) ? { firstQuestion: firstQuestion(finding.criterion)!.id } : {}) };
    }),
  }));
  const questions = [...new Set(own.flatMap((finding) => questionsFor(finding.criterion)))];
  const cases = [...new Set(own.flatMap((finding) => casesFor(finding.criterion)))];
  // Only what this part asks about: the steps on the pages of its findings, with their parts.
  const asked = new Set(own.flatMap((finding) => stepsFor(finding, core)));
  const tasks = core.tasks.map(({ id, nameNl, steps }) => ({ id, nameNl, steps: steps.filter((step) => asked.has(`${id}/${step.id}`)).map(({ pages: _pages, ...step }) => step) }));
  return { ...part.input, coreTasks: { tasks, everywhereNl: core.everywhereNl }, questions, cases, places };
}

/**
 * What the findings weighed so far leave on the way to each core task: per group the findings that give it a detour or
 * more effort there, without the groups that one finding already stops. The agent of the last part looks for what stops
 * a group together, and did not weigh most of these itself.
 */
export function onTheWaySoFar(evaluation: Evaluation, proposal: WeighingProposal): { hindrances: { task: string; group: AffectedGroup; findings: Record<string, Consequence> }[]; titles: Record<string, string> } {
  const titleOf = new Map(findingsOf(evaluation).map((finding) => [finding.id, finding.titleNl]));
  const hindrances: { task: string; group: AffectedGroup; findings: Record<string, Consequence> }[] = [];
  for (const { id: task } of proposal.tasks) {
    const onTheWay = proposal.findings.filter((entry) => entry.task === task || entry.task === TASK_ALL);
    for (const group of new Set(onTheWay.flatMap((entry) => entry.affected.map((affected) => affected.group)))) {
      const hits = onTheWay.flatMap((entry): [string, Consequence][] => {
        const hit = entry.affected.find((affected) => affected.group === group) ?? entry.affected.find((affected) => affected.group === EVERYONE);
        return hit ? [[entry.finding, hit.consequence]] : [];
      });
      if (!hits.some(([, consequence]) => consequence === "cannot")) hindrances.push({ task, group, findings: Object.fromEntries(hits) });
    }
  }
  const named = new Set(hindrances.flatMap((entry) => Object.keys(entry.findings)));
  return { hindrances, titles: Object.fromEntries([...named].map((id) => [id, titleOf.get(id) ?? ""])) };
}

/**
 * That no weighing counts, for the list of defects in the report, `render` and `loep status`: the severities are
 * then those of the judges. Null when one counts, without findings, and for an evaluation from before the step.
 */
export function notWeighedNl(evaluation: Pick<Evaluation, "weighing" | "criteria">): string | null {
  const { weighing } = evaluation;
  if (!weighing || weighing.status === "applied" || evaluation.criteria.every((criterion) => criterion.findings.length === 0)) return null;
  const what = weighing.status === "stale" ? "niet toegepast" : weighing.attempts ? "mislukt" : "niet uitgevoerd";
  return `Let op: de weging van de bevindingen is ${what}. De ernst in het rapport is die van de beoordelaars. Welke bezoekers bij welke kerntaak vastlopen, staat daarom niet in het rapport.`;
}
