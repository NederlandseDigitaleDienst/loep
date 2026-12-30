import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AffectedGroup } from "./groups.ts";
import type { Consequence } from "./weighing.ts";

/**
 * Defects that come back often, with what happens to a group. No agent picks a case: two agents that did, took another
 * one for the same finding, mostly where only one of the two fitted. An agent answers questions about what the finding
 * says, and the answers lead to one case or to none.
 */
export interface FixedCase {
  id: string;
  /** What happens to these groups. Empty: the deviation hinders no group. Another group is never hit harder than the hardest of these. */
  groups: Partial<Record<AffectedGroup, Consequence>>;
  whyNl?: string;
}

export interface CaseAnswer {
  id: string;
  /** When this is the answer. The first one that holds counts. */
  whenNl: string;
  /** The question that comes after it. */
  next?: string;
  /** Without a next question: the case it comes to, or null when no case is this finding. */
  case?: string | null;
  /** This answer holds only with the words of the finding that show it. */
  quote?: true;
}

export interface CaseQuestion {
  id: string;
  askNl: string;
  answers: CaseAnswer[];
}

/** One answer of the agent. */
export interface GivenAnswer {
  question: string;
  answer: string;
  quote?: string;
}

const data = JSON.parse(readFileSync(fileURLToPath(new URL("../../data/weighing-cases.json", import.meta.url)), "utf8")) as { sourceNl: string; start: Record<string, string>; questions: CaseQuestion[]; cases: FixedCase[] };

export const FIXED_CASES: FixedCase[] = data.cases;
export const CASE_QUESTIONS: CaseQuestion[] = data.questions;
/** Per criterion the first question. A criterion that is not here has no fixed cases. */
export const FIRST_QUESTION: Record<string, string> = data.start;

const questionById = new Map(CASE_QUESTIONS.map((question) => [question.id, question]));

export const firstQuestion = (criterionId: string): CaseQuestion | undefined => questionById.get(FIRST_QUESTION[criterionId] ?? "");

/** Every question the answers for a criterion can lead to, the first one first. */
export function questionsFor(criterionId: string): CaseQuestion[] {
  const found: CaseQuestion[] = [];
  const add = (question: CaseQuestion | undefined): void => {
    if (question === undefined || found.includes(question)) return;
    found.push(question);
    for (const answer of question.answers) add(questionById.get(answer.next ?? ""));
  };
  add(firstQuestion(criterionId));
  return found;
}

/** The cases a finding of this criterion can come to. */
export function casesFor(criterionId: string): FixedCase[] {
  const ids = new Set(questionsFor(criterionId).flatMap((question) => question.answers.map((answer) => answer.case)));
  return FIXED_CASES.filter((known) => ids.has(known.id));
}

/**
 * The case the answers lead to: null when they lead to none, undefined when they do not lead anywhere yet, and then
 * `problems` says what is wrong. `says` tells whether the finding holds these words.
 */
export function caseFrom(criterionId: string, given: unknown, says: (quote: string) => boolean): { fixed: FixedCase | null | undefined; problems: string[] } {
  const problems: string[] = [];
  const stop = (problem: string): { fixed: undefined; problems: string[] } => ({ fixed: undefined, problems: [...problems, problem] });
  const answers = given === undefined ? [] : given;
  if (!Array.isArray(answers)) return stop("answers must be a list");
  let question = firstQuestion(criterionId)!;
  for (let at = 0; ; at += 1) {
    const choice = `one of ${question.answers.map((answer) => answer.id).join(", ")}`;
    const entry = (answers[at] ?? null) as Partial<Record<keyof GivenAnswer, unknown>> | null;
    if (entry === null || typeof entry !== "object") return stop(`answers[${at}] is missing: answer the question "${question.id}" with ${choice}`);
    if (entry.question !== question.id) return stop(`answers[${at}]: here the question is "${question.id}", not "${String(entry.question)}"; answer it with ${choice}`);
    const answer = question.answers.find((known) => known.id === entry.answer);
    if (!answer) return stop(`answers[${at}]: the answer to "${question.id}" must be ${choice}`);
    if (answer.quote) {
      if (typeof entry.quote !== "string" || entry.quote.trim().split(/\s+/).length < 2) problems.push(`answers[${at}]: "${answer.id}" holds only when the finding itself says so; copy the words into quote, at least two, or take the next answer that holds`);
      else if (!says(entry.quote)) problems.push(`answers[${at}]: the quote "${entry.quote}" is not found literally in titleNl, observedNl or impactNl of this finding; copy its own words, or take the next answer that holds`);
    } else if (entry.quote !== undefined) problems.push(`answers[${at}]: "${answer.id}" takes no quote`);
    if (answer.next === undefined) {
      if (answers.length > at + 1) problems.push(`answers[${at + 1}]: there is no question after "${answer.id}"; leave it out`);
      return { fixed: FIXED_CASES.find((known) => known.id === answer.case) ?? null, problems };
    }
    question = questionById.get(answer.next)!;
  }
}
