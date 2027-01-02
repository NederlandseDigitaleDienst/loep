import type { Evaluation, ReportFinding } from "./evaluation.ts";
import { clearlyElsewhere, joinDefects, mainCriterion, memberOf, pageIndex, relatedTargets, sameKind, sharesPage, type Defect, type Member } from "./defects.ts";

/**
 * The second step of the grouping. The fixed rules join findings that name the same element in the same
 * words. Two judges often describe one defect in other words, and then it stands in the report twice. Which
 * pairs could be one defect follows here from the findings; for each of them an agent says what is left of
 * the one finding after the repair the other describes; and what may be joined follows from those answers.
 * The agent groups nothing itself: two defects wrongly joined hide one, which is worse than one too many.
 */

/** From this likeness on two findings are asked about, and with an element in common from the lower one. */
const ALIKE = 0.15;
const ALIKE_AT_ELEMENT = 0.1;
/** At most so many pairs at once: what a model has in front of it, it thinks about in one turn (see weigh.ts). */
export const PAIRS_PER_PART = 4;
/** The word an answer says when the repair leaves nothing. */
export const NOTHING = "niets";
export const LEFT_WORDS_MIN = 3;
export const LEFT_WORDS_MAX = 30;
export const QUOTE_WORDS_MIN = 3;

/** Two findings of different defects that may be one. The identifier is the two findings, so an answer can only be about them. */
export interface Pair {
  id: string;
  first: string;
  second: string;
  /** How much of what makes both findings special they have in common, from 0 to 1. */
  alike: number;
}

/** What is left of the other finding after exactly the repair this one describes. */
export interface After {
  leftNl: string;
  /** The words of the repair that leave nothing, literally. */
  quoteNl?: string;
}

export interface PairAnswer {
  pair: string;
  afterFirst: After;
  afterSecond: After;
}

/** The first six letters, so "kruimelpad" and "kruimelpadlink" count as one word. */
function wordsOf(finding: ReportFinding): Set<string> {
  const text = [finding.titleNl, finding.component ?? "", finding.observedNl, finding.fixNl, ...finding.locations.map((location) => location.where)].join(" ");
  return new Set(text.toLowerCase().split(/[^a-zà-ÿ]+/).filter((word) => word.length >= 4).map((word) => word.slice(0, 6)));
}

/** Likeness by words, each weighing more as fewer findings of this evaluation use it: "naam" says little, "kruimelpad" a lot. */
function likeness(findings: ReportFinding[]): (a: number, b: number) => number {
  const words = findings.map(wordsOf);
  const used = new Map<string, number>();
  for (const set of words) for (const word of set) used.set(word, (used.get(word) ?? 0) + 1);
  // One more than there are: with two findings in all, a word they share still counts for something.
  const weight = (word: string): number => Math.log((findings.length + 1) / used.get(word)!) ** 2;
  const sum = (list: Iterable<string>): number => [...list].reduce((total, word) => total + weight(word), 0);
  const size = words.map((set) => Math.sqrt(sum(set)));
  return (a, b) => (size[a]! * size[b]! === 0 ? 0 : sum([...words[a]!].filter((word) => words[b]!.has(word))) / (size[a]! * size[b]!));
}

/**
 * The pairs to ask about, the most alike first. Never two findings of one criterion: the same judge wrote both
 * and kept them apart. Never one about colour with one that is not, as in the fixed rules. And never two that
 * share no page, or that point with ids at different places.
 */
export function pairsToAsk(evaluation: Evaluation, byRules: Defect[]): Pair[] {
  const index = pageIndex(evaluation);
  const members = evaluation.criteria.flatMap((criterion) => criterion.findings).map((finding) => memberOf(finding, index));
  const alike = likeness(members.map((entry) => entry.finding));
  const defectOf = new Map(byRules.flatMap((defect) => defect.findingIds.map((id) => [id, defect] as const)));
  const pairs: Pair[] = [];
  for (const [a, left] of members.entries()) {
    for (const [offset, right] of members.slice(a + 1).entries()) {
      const [first, second] = [left.finding.id, right.finding.id];
      if (left.finding.criterion === right.finding.criterion || defectOf.get(first) === defectOf.get(second)) continue;
      if (!sameKind(left, right) || !sharesPage(left, right) || clearlyElsewhere(left, right)) continue;
      const score = Math.round(alike(a, a + 1 + offset) * 1000) / 1000;
      if (score >= ALIKE || (score >= ALIKE_AT_ELEMENT && relatedTargets(left, right))) pairs.push({ id: `${first}+${second}`, first, second, alike: score });
    }
  }
  return pairs.sort((x, y) => y.alike - x.alike || x.id.localeCompare(y.id));
}

export function pairParts(pairs: Pair[]): Pair[][] {
  return Array.from({ length: Math.ceil(pairs.length / PAIRS_PER_PART) }, (_unused, index) => pairs.slice(index * PAIRS_PER_PART, (index + 1) * PAIRS_PER_PART));
}

/** What the agent reads of a part: both findings of each pair, with the repair their judge wrote, and no likeness that could steer it. */
export function pairsInput(evaluation: Evaluation, pairs: Pair[]): Record<string, unknown> {
  const findings = new Map(evaluation.criteria.flatMap((criterion) => criterion.findings).map((finding) => [finding.id, finding]));
  const shown = (id: string): Record<string, unknown> => {
    const { criterion, titleNl, observedNl, fixNl, component, pagesAffected, locations } = findings.get(id)!;
    return { id, criterion, titleNl, observedNl, fixNl, component, pagesAffected, where: locations.map((location) => `${location.page}: ${location.where}`) };
  };
  return { pairs: pairs.map((pair) => ({ pair: pair.id, first: shown(pair.first), second: shown(pair.second) })) };
}

const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;
/** Case, quotation marks and code marks aside: a model copies a sentence without its backticks. */
const plain = (text: string): string => text.toLowerCase().replace(/[`"'‘’“”]/g, "").replace(/\s+/g, " ").trim();
const leavesNothing = (after: After): boolean => plain(after.leftNl).replace(/\.$/, "") === NOTHING;

/** Problems with the answers to these pairs; empty when they hold. */
export function validatePairAnswers(answers: unknown, pairs: Pair[], evaluation: Evaluation): string[] {
  if (!Array.isArray(answers)) return ['the answer must be a JSON object with a list "pairs"'];
  const fixes = new Map(evaluation.criteria.flatMap((criterion) => criterion.findings).map((finding) => [finding.id, finding.fixNl]));
  const byId = new Map(pairs.map((pair) => [pair.id, pair]));
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const [index, answer] of (answers as Partial<PairAnswer>[]).entries()) {
    const pair = byId.get(answer?.pair ?? "");
    if (!pair) {
      problems.push(`pairs[${index}]: "${String(answer?.pair)}" is not a pair of this part; copy "pair" from the input`);
      continue;
    }
    if (seen.has(pair.id)) problems.push(`pairs[${index}]: ${pair.id} is answered twice`);
    seen.add(pair.id);
    for (const [key, id] of [["afterFirst", pair.first], ["afterSecond", pair.second]] as const) {
      const after = answer![key];
      const at = `${pair.id} ${key}`;
      if (after === null || typeof after !== "object" || typeof after.leftNl !== "string" || after.leftNl.trim() === "") {
        problems.push(`${at}: leftNl must say what is left after the repair of ${id}, or "${NOTHING}"`);
        continue;
      }
      if (leavesNothing(after)) {
        const quote = typeof after.quoteNl === "string" ? after.quoteNl : "";
        if (wordCount(quote) < QUOTE_WORDS_MIN || !plain(fixes.get(id)!).includes(plain(quote).replace(/\.$/, ""))) problems.push(`${at}: with "${NOTHING}" quoteNl must copy the words of fixNl of ${id} that repair the other finding too, at least ${QUOTE_WORDS_MIN} words, literally and without leaving anything out`);
      } else if (new RegExp(`^(?:er (?:is|blijft) )?${NOTHING}\\b`).test(plain(after.leftNl))) problems.push(`${at}: leftNl is either exactly "${NOTHING}", or what still has to be repaired`);
      else if (wordCount(after.leftNl) < LEFT_WORDS_MIN || wordCount(after.leftNl) > LEFT_WORDS_MAX) problems.push(`${at}: leftNl must say in ${LEFT_WORDS_MIN} to ${LEFT_WORDS_MAX} words what still has to be repaired`);
    }
  }
  for (const pair of pairs) if (!seen.has(pair.id)) problems.push(`${pair.id} has no answer`);
  return problems;
}

const MAIN_REASON_NL = "Wie dit herstelt zoals beschreven, lost de andere bevindingen van dit gebrek ook op; andersom niet.";

/**
 * The defects after the answers. Two defects are one when the repair of a finding of the one leaves nothing of a
 * finding of the other. Of more than two, one has to repair all the others: a chain in which each only repairs the
 * next is not one defect. And no two defects are joined that the agent was asked about and kept apart.
 * The main finding is one whose repair covers the rest, because its repair is the one the report shows first.
 */
export function joinPairs(evaluation: Evaluation, byRules: Defect[], pairs: Pair[], answers: PairAnswer[]): { defects: Defect[]; joined: number; mainOverridden: number } {
  const nodeOf = new Map(byRules.flatMap((defect, node) => defect.findingIds.map((id) => [id, node] as const)));
  const given = new Map(answers.map((answer) => [answer.pair, answer]));
  /** "a>b": the finding of defect a whose repair leaves nothing of a finding of defect b. */
  const repairs = new Map<string, string>();
  const asked = new Set<string>();
  const edges: [number, number][] = [];
  for (const pair of pairs) {
    const answer = given.get(pair.id)!;
    const [a, b] = [nodeOf.get(pair.first)!, nodeOf.get(pair.second)!];
    asked.add(`${a}>${b}`).add(`${b}>${a}`);
    const [forward, backward] = [leavesNothing(answer.afterFirst), leavesNothing(answer.afterSecond)];
    if (forward && !repairs.has(`${a}>${b}`)) repairs.set(`${a}>${b}`, pair.first);
    if (backward && !repairs.has(`${b}>${a}`)) repairs.set(`${b}>${a}`, pair.second);
    if (forward || backward) edges.push([a, b]);
  }
  const hubsOf = (group: number[]): number[] => group.filter((hub) => group.every((other) => other === hub || repairs.has(`${hub}>${other}`)));
  const keptApart = (group: number[]): boolean => group.some((a) => group.some((b) => a < b && asked.has(`${a}>${b}`) && !repairs.has(`${a}>${b}`) && !repairs.has(`${b}>${a}`)));
  let groups = byRules.map((_defect, node) => [node]);
  for (const [a, b] of edges) {
    const [left, right] = [groups.find((group) => group.includes(a))!, groups.find((group) => group.includes(b))!];
    if (left === right) continue;
    const both = [...left, ...right].sort((x, y) => x - y);
    if (hubsOf(both).length === 0 || keptApart(both)) continue;
    groups = groups.filter((group) => group !== left && group !== right).concat([both]);
  }
  let mainOverridden = 0;
  const joins = groups.filter((group) => group.length > 1).map((group) => {
    const parts = group.map((node) => byRules[node]!);
    const hubs = hubsOf(group);
    const criterion = mainCriterion(parts.map((defect) => defect.mainCriterion));
    if (hubs.some((hub) => byRules[hub]!.mainCriterion === criterion)) return { parts };
    mainOverridden++;
    const best = mainCriterion(hubs.map((hub) => byRules[hub]!.mainCriterion));
    const hub = hubs.find((node) => byRules[node]!.mainCriterion === best)!;
    // The finding whose repair the agent quoted: in a defect of several findings that need not be its main one.
    const findingId = repairs.get(`${hub}>${group.find((other) => other !== hub)!}`)!;
    return { parts, main: { findingId, reasonNl: MAIN_REASON_NL } };
  });
  return { defects: joinDefects(evaluation, byRules, joins), joined: joins.length, mainOverridden };
}
